import type { Client } from "ssh2";
import net from "node:net";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type {
  RemoteRuntimeConnectResult,
  RemoteRuntimeTarget,
} from "../../../shared/types/remoteRuntime";
import type { RuntimeRpcClient } from "./runtimeRpcClient";
import type { RemoteTargetRegistry } from "./remoteTargetRegistry";

const bootstrapRemoteRuntimeMock = vi.hoisted(() => vi.fn());
const bootstrapPairedRuntimeMock = vi.hoisted(() => vi.fn());
const ensureRemoteProjectMock = vi.hoisted(() => vi.fn());
const getSshHostKeyTrustForTargetMock = vi.hoisted(() => vi.fn());

vi.mock("electron", () => ({
  app: {
    getAppPath: () => "/mock/app",
  },
}));

vi.mock("./remoteBootstrap", () => ({
  bootstrapRemoteRuntime: bootstrapRemoteRuntimeMock,
  ensureRemoteProject: ensureRemoteProjectMock,
}));

vi.mock("./pairedRuntimeBootstrap", () => ({
  bootstrapPairedRuntime: bootstrapPairedRuntimeMock,
}));

vi.mock("./sshTransport", () => ({
  getSshHostKeyTrustForTarget: getSshHostKeyTrustForTargetMock,
}));

import { RemoteConnectionPool } from "./remoteConnectionPool";
import { REMOTE_RUNTIME_STREAM_EVENTS_TIMEOUT_MS } from "./pairedRuntimeRoutes";
import { RemoteLinkSilentError } from "./remoteLinkLiveness";
import { RemoteConnectionService } from "./remoteConnectionService";
import { RemoteRuntimeConnectError } from "../../../shared/types/remoteRuntime";
import {
  PairedRuntimeCompatibilityError,
  PairedRuntimeRelayAuthRequiredError,
  PairedRuntimeTransportUnavailableError,
  RemoteActionOutcomeUnknownError,
} from "./pairedRuntimeErrors";
import { LEDGER_WORKER_TIMEOUT_MS } from "../usage/usageLedgerWorkerClient";
import {
  IOS_SIMULATOR_LAUNCH_TIMEOUT_MS,
  IOS_SIMULATOR_PREVIEW_TIMEOUT_MS,
  USAGE_REFRESH_HISTORY_TIMEOUT_MS,
} from "../localRuntime/localRuntimeTimeoutPolicy";
import { ipcInvokeTimeoutMs } from "../ipc/ipcTimeouts";
import { IPC } from "../../../shared/ipc";
import { conditionalActionResult } from "../../../../../ade-cli/src/conditionalActionResult";
import { LANE_GIT_WRITE_ACTION_TIMEOUT_MS } from "../git/gitTimeouts";
import {
  attachRemotePtyDataFilter,
  openRemotePtyDataFilter,
  setPtyDataSubscriptionsForSender,
  type RemotePtyDataFilter,
} from "../pty/ptyDataSubscriptions";

type DisconnectListener = (error: Error) => void;

type FakeRuntimeRpcClient = RuntimeRpcClient & {
  call: ReturnType<typeof vi.fn>;
  close: ReturnType<typeof vi.fn>;
  lastInboundAt: ReturnType<typeof vi.fn>;
  onQuietWhileWaiting: ReturnType<typeof vi.fn>;
  emitDisconnect(error?: Error): void;
  emitNotification(method: string, params: unknown): void;
  onDisconnect: ReturnType<typeof vi.fn>;
  onNotification: ReturnType<typeof vi.fn>;
};

type SshListener = (...args: unknown[]) => void;

type FakeSshClient = Client & {
  emitOnce(event: "close" | "error", ...args: unknown[]): void;
  destroy: ReturnType<typeof vi.fn>;
  end: ReturnType<typeof vi.fn>;
  forwardOut: ReturnType<typeof vi.fn>;
  once: ReturnType<typeof vi.fn>;
};

const target: RemoteRuntimeTarget = {
  id: "target-1",
  name: "Remote",
  hostname: "remote.example.test",
  sshUser: "ade",
  port: 22,
  sshKeyPath: null,
  lastSeenArch: null,
  runtimeBinaryVersion: null,
  lastConnectedAt: null,
};

const pairedTarget: RemoteRuntimeTarget = {
  ...target,
  id: "paired-target-1",
  transport: "paired",
  pairedMachine: {
    hostIdentity: "host-1",
    machineKey: "machine-1",
  },
  sshUser: null,
  routes: [{
    hostname: "studio.local",
    port: 22,
    source: "manual",
    lastSucceededAt: null,
  }],
};

function connectResult(version: string): RemoteRuntimeConnectResult {
  return {
    target,
    arch: "linux-x64",
    version,
    capabilities: {
      projects: true,
      machineProjects: {
        browseDirectories: true,
        getDetail: true,
        getWorkSummary: true,
        getDefaultParentDir: true,
        create: true,
        clone: true,
        listMyGitHubRepos: true,
      },
    },
    projects: [],
  };
}

function createClient(): FakeRuntimeRpcClient {
  const listeners = new Set<DisconnectListener>();
  const notificationListeners = new Map<
    string,
    Set<(params: unknown) => void>
  >();
  const client = {
    call: vi.fn(),
    isClosed: vi.fn(() => false),
    lastInboundAt: vi.fn((): number | null => null),
    onQuietWhileWaiting: vi.fn((_quietMs: number, _callback: () => void) => () => {}),
    close: vi.fn(() => {
      for (const listener of [...listeners]) {
        listener(new Error("closed"));
      }
    }),
    onDisconnect: vi.fn((callback: DisconnectListener) => {
      listeners.add(callback);
      return () => {
        listeners.delete(callback);
      };
    }),
    onNotification: vi.fn(
      (method: string, callback: (params: unknown) => void) => {
        const existing =
          notificationListeners.get(method) ??
          new Set<(params: unknown) => void>();
        existing.add(callback);
        notificationListeners.set(method, existing);
        return () => {
          existing.delete(callback);
          if (existing.size === 0) {
            notificationListeners.delete(method);
          }
        };
      },
    ),
    emitDisconnect(error = new Error("lost")) {
      for (const listener of [...listeners]) {
        listener(error);
      }
    },
    emitNotification(method: string, params: unknown) {
      for (const listener of [...(notificationListeners.get(method) ?? [])]) {
        listener(params);
      }
    },
  };
  return client as unknown as FakeRuntimeRpcClient;
}

function createSsh(): FakeSshClient {
  const listeners = new Map<string, SshListener[]>();
  const fake = {} as {
    emitOnce?: FakeSshClient["emitOnce"];
    destroy?: ReturnType<typeof vi.fn>;
    end?: ReturnType<typeof vi.fn>;
    forwardOut?: ReturnType<typeof vi.fn>;
    once?: ReturnType<typeof vi.fn>;
  };
  fake.destroy = vi.fn();
  fake.end = vi.fn();
  fake.forwardOut = vi.fn((
    _sourceHost: string,
    _sourcePort: number,
    destinationHost: string,
    destinationPort: number,
    callback: (error: Error | undefined, stream?: net.Socket) => void,
  ) => {
    const stream = net.createConnection({ host: destinationHost, port: destinationPort });
    stream.once("connect", () => callback(undefined, stream));
    stream.once("error", (error) => callback(error));
  });
  fake.once = vi.fn((event: string, callback: SshListener): FakeSshClient => {
    const existing = listeners.get(event) ?? [];
    existing.push(callback);
    listeners.set(event, existing);
    return fake as unknown as FakeSshClient;
  });
  fake.emitOnce = (event: "close" | "error", ...args: unknown[]): void => {
    const callbacks = listeners.get(event) ?? [];
    listeners.delete(event);
    for (const callback of callbacks) {
      callback(...args);
    }
  };
  return fake as unknown as FakeSshClient;
}

function listen(server: net.Server): Promise<number> {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", reject);
      const address = server.address();
      if (!address || typeof address === "string") {
        reject(new Error("server did not bind to a TCP port"));
        return;
      }
      resolve(address.port);
    });
  });
}

function closeServer(server: net.Server): Promise<void> {
  return new Promise((resolve) => {
    if (!server.listening) {
      resolve();
      return;
    }
    server.close(() => resolve());
  });
}

describe("RemoteConnectionPool", () => {
  beforeEach(() => {
    bootstrapRemoteRuntimeMock.mockReset();
    bootstrapPairedRuntimeMock.mockReset();
    ensureRemoteProjectMock.mockReset();
    getSshHostKeyTrustForTargetMock.mockReset();
    getSshHostKeyTrustForTargetMock.mockResolvedValue({ state: "trusted" });
  });

  it("uses and disposes a port-forward client on the paired transport connection", async () => {
    const client = createClient();
    const ensureForward = vi.fn(async () => ({
      remoteHost: "127.0.0.1",
      remotePort: 4173,
      localHost: "127.0.0.1" as const,
      localPort: 43111,
      localUrl: "http://127.0.0.1:43111",
      createdAt: 10,
      lastUsedAt: 11,
    }));
    const dispose = vi.fn();
    bootstrapPairedRuntimeMock.mockResolvedValueOnce({
      client,
      transport: { connection: { endpoint: "ws://studio.local:8787/", onEnvelope: () => () => {} } },
      portForwardClient: { ensureForward, dispose },
      result: {
        ...connectResult("1.0.0"),
        target: pairedTarget,
        route: {
          kind: "lan",
          endpoint: "ws://studio.local:8787/",
          latencyMs: 2,
        },
      },
    });

    const pool = new RemoteConnectionPool({} as RemoteTargetRegistry, "1.0.0");
    await pool.connect(pairedTarget, { initiatedBy: "user" });
    await expect(pool.ensureLocalPortForward(pairedTarget.id, {
      remotePort: 4173,
      label: "Preview",
    })).resolves.toEqual({
      targetId: pairedTarget.id,
      remoteHost: "127.0.0.1",
      remotePort: 4173,
      localHost: "127.0.0.1",
      localPort: 43111,
      localUrl: "http://127.0.0.1:43111",
      label: "Preview",
      createdAt: 10,
      lastUsedAt: 11,
    });

    await pool.disconnect(pairedTarget.id);
    expect(ensureForward).toHaveBeenCalledWith("127.0.0.1", 4173);
    expect(dispose).toHaveBeenCalledWith(false);
  });

  it("reports a paired machine's folder wait live, including the all-clear for a wait its handshake showed", async () => {
    let deliver: (envelope: { type: string; payload: unknown }) => void = () => {};
    const waitAtConnect = { path: "/Volumes/Dev/Projects/ADE", reason: "not_answering" as const, since: 1, platform: "darwin" };
    bootstrapPairedRuntimeMock.mockResolvedValueOnce({
      client: createClient(),
      transport: {
        connection: {
          endpoint: "ws://studio.local:8787/",
          onEnvelope: (listener: typeof deliver) => {
            deliver = listener;
            return () => {};
          },
        },
      },
      portForwardClient: { ensureForward: vi.fn(), dispose: vi.fn() },
      result: { ...connectResult("1.0.0"), target: pairedTarget, hostStorageWait: waitAtConnect },
    });
    const pool = new RemoteConnectionPool({} as RemoteTargetRegistry, "1.0.0");
    const heard: Array<{ targetId: string; wait: { path: string; reason: string } | null }> = [];
    pool.onHostStorageWait((targetId, wait) => heard.push({ targetId, wait }));
    await pool.connect(pairedTarget, { initiatedBy: "user" });

    // The same wait again is not news; the all-clear for the handshake's wait is.
    deliver({ type: "host_health", payload: { storageWait: { path: waitAtConnect.path, reason: "not_answering", sinceAgoMs: 5 } } });
    deliver({ type: "host_health", payload: { storageWait: null } });
    deliver({ type: "brain_status", payload: { storageWait: { path: "/x", reason: "denied", sinceAgoMs: 0 } } });
    deliver({ type: "host_health", payload: { storageWait: { path: "/Volumes/Dev/Projects/ADE", reason: "denied", sinceAgoMs: 0, platform: "darwin" } } });

    expect(heard.map((entry) => entry.targetId)).toEqual([pairedTarget.id, pairedTarget.id]);
    expect(heard[0]!.wait).toBeNull();
    expect(heard[1]!.wait).toMatchObject({ path: "/Volumes/Dev/Projects/ADE", reason: "denied" });
    await pool.disconnect(pairedTarget.id);
  });

  it("reports a paired machine's update install live, ignoring pushes that do not carry it", async () => {
    let deliver: (envelope: { type: string; payload: unknown }) => void = () => {};
    bootstrapPairedRuntimeMock.mockResolvedValueOnce({
      client: createClient(),
      transport: {
        connection: {
          endpoint: "ws://studio.local:8787/",
          onEnvelope: (listener: typeof deliver) => {
            deliver = listener;
            return () => {};
          },
        },
      },
      portForwardClient: { ensureForward: vi.fn(), dispose: vi.fn() },
      result: { ...connectResult("1.0.0"), target: pairedTarget },
    });
    const pool = new RemoteConnectionPool({} as RemoteTargetRegistry, "1.0.0");
    const heard: Array<{ targetVersion: string | null; platform?: string | null } | null> = [];
    pool.onHostUpdatingChange((_targetId, updating) => heard.push(updating));
    await pool.connect(pairedTarget, { initiatedBy: "user" });

    const updating = { targetVersion: "2.0.0", startedAgoMs: 10, platform: "win32" };
    deliver({ type: "host_health", payload: { storageWait: null, updating } });
    // The same install again is not news.
    deliver({ type: "host_health", payload: { storageWait: null, updating: { ...updating, startedAgoMs: 900 } } });
    // An older host's push says nothing about updates: it must not end one.
    deliver({ type: "host_health", payload: { storageWait: null } });
    // The install was called off.
    deliver({ type: "host_health", payload: { storageWait: null, updating: null } });

    expect(heard).toEqual([
      expect.objectContaining({ targetVersion: "2.0.0", platform: "win32" }),
      null,
    ]);
    await pool.disconnect(pairedTarget.id);
  });

  it("forwards a loopback stream port through a paired relay connection", async () => {
    // Mac Desktop's live view hands back an `http://127.0.0.1:<port>` URL on
    // the machine that owns the display. A paired target reached over the
    // account relay must still turn that port into a local listener — the
    // forward client is created from the authenticated sync channel regardless
    // of which route carried it.
    const client = createClient();
    const streamPort = 62_114;
    const ensureForward = vi.fn(async () => ({
      remoteHost: "127.0.0.1",
      remotePort: streamPort,
      localHost: "127.0.0.1" as const,
      localPort: 43112,
      localUrl: "http://127.0.0.1:43112",
      createdAt: 20,
      lastUsedAt: 21,
    }));
    const dispose = vi.fn();
    bootstrapPairedRuntimeMock.mockResolvedValueOnce({
      client,
      transport: { connection: { endpoint: "wss://relay.example/connect/machine-1", onEnvelope: () => () => {} } },
      portForwardClient: { ensureForward, dispose },
      relayAccountOwnerUserId: "account-a",
      result: {
        ...connectResult("1.0.0"),
        target: pairedTarget,
        route: {
          kind: "relay",
          endpoint: "wss://relay.example/connect/machine-1",
          latencyMs: 3,
        },
      },
    });

    const pool = new RemoteConnectionPool(
      {} as RemoteTargetRegistry,
      "1.0.0",
      undefined,
      {
        getAccountRelayProof: async () => ({ userId: "account-a", token: "account-token" }),
      },
    );
    const connection = await pool.connect(pairedTarget, { initiatedBy: "user" });
    expect(connection.route?.kind).toBe("relay");

    await expect(pool.ensureLocalPortForward(pairedTarget.id, {
      remoteHost: "127.0.0.1",
      remotePort: streamPort,
      label: "Mac Studio:mac-desktop:62114",
    })).resolves.toMatchObject({
      targetId: pairedTarget.id,
      remoteHost: "127.0.0.1",
      remotePort: streamPort,
      localUrl: "http://127.0.0.1:43112",
      label: "Mac Studio:mac-desktop:62114",
    });
    expect(ensureForward).toHaveBeenCalledWith("127.0.0.1", streamPort);

    await pool.disconnect(pairedTarget.id);
    expect(dispose).toHaveBeenCalledWith(false);
  });

  it("closes a manual Relay connection on sign-out and keeps direct reconnect eligible", async () => {
    const relayClient = createClient();
    const relayDispose = vi.fn();
    const directClient = createClient();
    const directDispose = vi.fn();
    bootstrapPairedRuntimeMock
      .mockResolvedValueOnce({
        client: relayClient,
        transport: { connection: { endpoint: "wss://relay.example/connect/machine-1", onEnvelope: () => () => {} } },
        portForwardClient: { ensureForward: vi.fn(), dispose: relayDispose },
        relayAccountOwnerUserId: "account-a",
        result: {
          ...connectResult("1.0.0"),
          target: pairedTarget,
          route: {
            kind: "relay",
            endpoint: "wss://relay.example/connect/machine-1",
            latencyMs: 2,
          },
        },
      })
      .mockResolvedValueOnce({
        client: directClient,
        transport: { connection: { endpoint: "ws://studio.local:8787/", onEnvelope: () => () => {} } },
        portForwardClient: { ensureForward: vi.fn(), dispose: directDispose },
        relayAccountOwnerUserId: null,
        result: {
          ...connectResult("1.0.0"),
          target: pairedTarget,
          route: {
            kind: "lan",
            endpoint: "ws://studio.local:8787/",
            latencyMs: 2,
          },
        },
      });

    let accountOwnerUserId: string | null = "account-a";
    const pool = new RemoteConnectionPool(
      {} as RemoteTargetRegistry,
      "1.0.0",
      undefined,
      {
        getAccountRelayProof: async () => accountOwnerUserId
          ? { userId: accountOwnerUserId, token: "account-token" }
          : null,
      },
    );
    await expect(pool.connect(pairedTarget, { initiatedBy: "user" })).resolves.toMatchObject({
      route: { kind: "relay" },
    });
    expect(pool.reconcileAccountRelayOwner("account-a")).toEqual([]);
    expect(relayClient.close).not.toHaveBeenCalled();

    accountOwnerUserId = null;
    expect(pool.reconcileAccountRelayOwner(null)).toEqual([pairedTarget.id]);
    await vi.waitFor(() => {
      expect(relayClient.close).toHaveBeenCalledTimes(1);
      expect(relayDispose).toHaveBeenCalledWith(false);
    });

    await expect(pool.connect(pairedTarget, { initiatedBy: "user" })).resolves.toMatchObject({
      route: { kind: "lan" },
    });
    expect(bootstrapPairedRuntimeMock).toHaveBeenCalledTimes(2);
    expect(directClient.close).not.toHaveBeenCalled();
  });

  it("closes a paired RPC transport exactly once when client failure evicts it", async () => {
    const client = createClient();
    const dispose = vi.fn();
    bootstrapPairedRuntimeMock.mockResolvedValueOnce({
      client,
      transport: { connection: { endpoint: "ws://studio.local:8787/", onEnvelope: () => () => {} } },
      portForwardClient: { ensureForward: vi.fn(), dispose },
      result: {
        ...connectResult("1.0.0"),
        target: pairedTarget,
        route: {
          kind: "lan",
          endpoint: "ws://studio.local:8787/",
          latencyMs: 2,
        },
      },
    });

    const pool = new RemoteConnectionPool({} as RemoteTargetRegistry, "1.0.0");
    const onEvicted = vi.fn();
    pool.onEntryEvicted(onEvicted);
    await pool.connect(pairedTarget, { initiatedBy: "user" });

    client.emitDisconnect(new Error("Remote ADE service connection failed: ECONNRESET"));
    await Promise.resolve();

    expect(client.close).toHaveBeenCalledTimes(1);
    expect(dispose).toHaveBeenCalledTimes(1);
    expect(dispose).toHaveBeenCalledWith(false);
    expect(onEvicted).toHaveBeenCalledTimes(1);

    await pool.disconnect(pairedTarget.id);
    expect(client.close).toHaveBeenCalledTimes(1);
    expect(dispose).toHaveBeenCalledTimes(1);
  });

  it("falls back to SSH when the paired host lacks rpcChannel support", async () => {
    bootstrapPairedRuntimeMock.mockRejectedValueOnce(
      new PairedRuntimeTransportUnavailableError(
        "The paired machine does not advertise runtime RPC support.",
      ),
    );
    const client = createClient();
    bootstrapRemoteRuntimeMock.mockResolvedValueOnce({
      client,
      ssh: createSsh(),
      result: { ...connectResult("1.0.0"), target: pairedTarget },
    });

    const pool = new RemoteConnectionPool({} as RemoteTargetRegistry, "1.0.0");
    await expect(pool.connect(pairedTarget, { initiatedBy: "user" })).resolves.toMatchObject({
      target: { id: pairedTarget.id },
      version: "1.0.0",
    });
    expect(bootstrapPairedRuntimeMock).toHaveBeenCalledTimes(1);
    expect(bootstrapRemoteRuntimeMock).toHaveBeenCalledTimes(1);
  });

  it("re-throws a paired compatibility error when the target has no SSH routes", async () => {
    const pairedWithoutSshRoutes = { ...pairedTarget, routes: [] };
    bootstrapPairedRuntimeMock.mockRejectedValueOnce(
      new PairedRuntimeCompatibilityError(
        "The paired machine runs an older ADE runtime.",
      ),
    );

    const pool = new RemoteConnectionPool({} as RemoteTargetRegistry, "1.0.0");
    await expect(pool.connect(pairedWithoutSshRoutes, { initiatedBy: "user" })).rejects.toBeInstanceOf(
      PairedRuntimeCompatibilityError,
    );
    expect(bootstrapPairedRuntimeMock).toHaveBeenCalledTimes(1);
    expect(bootstrapRemoteRuntimeMock).not.toHaveBeenCalled();
  });

  it("uses preserved paired-target SSH credentials during compatibility fallback", async () => {
    const pairedWithSshRoutes: RemoteRuntimeTarget = {
      ...pairedTarget,
      id: "paired-ssh-target-1",
      sshUser: "fallback-user",
      port: 2201,
      sshKeyPath: "/keys/fallback_ed25519",
      routes: [
        {
          hostname: "studio.local",
          port: 2201,
          source: "manual",
          lastSucceededAt: null,
        },
      ],
    };
    bootstrapPairedRuntimeMock.mockRejectedValueOnce(
      new PairedRuntimeCompatibilityError(
        "The paired machine runs an older ADE runtime.",
      ),
    );
    bootstrapRemoteRuntimeMock.mockResolvedValueOnce({
      client: createClient(),
      ssh: createSsh(),
      result: { ...connectResult("1.0.0"), target: pairedWithSshRoutes },
    });

    const pool = new RemoteConnectionPool({} as RemoteTargetRegistry, "1.0.0");
    await expect(pool.connect(pairedWithSshRoutes, { initiatedBy: "user" })).resolves.toMatchObject({
      target: { id: pairedWithSshRoutes.id },
    });
    expect(bootstrapPairedRuntimeMock).toHaveBeenCalledTimes(1);
    expect(bootstrapRemoteRuntimeMock).toHaveBeenCalledWith(
      expect.objectContaining({
        target: expect.objectContaining({
          id: pairedWithSshRoutes.id,
          hostname: "studio.local",
          sshUser: "fallback-user",
          port: 2201,
          sshKeyPath: "/keys/fallback_ed25519",
        }),
      }),
    );
  });

  it("falls back to SSH when every paired WebSocket dial fails", async () => {
    bootstrapPairedRuntimeMock.mockRejectedValueOnce(
      new PairedRuntimeTransportUnavailableError(
        "Failed to connect to sync endpoint: ECONNREFUSED.",
      ),
    );
    bootstrapRemoteRuntimeMock.mockResolvedValueOnce({
      client: createClient(),
      ssh: createSsh(),
      result: { ...connectResult("1.0.0"), target: pairedTarget },
    });

    const pool = new RemoteConnectionPool({} as RemoteTargetRegistry, "1.0.0");
    await expect(pool.connect(pairedTarget, { initiatedBy: "user" })).resolves.toMatchObject({
      target: { id: pairedTarget.id },
    });
    expect(bootstrapRemoteRuntimeMock).toHaveBeenCalledWith(
      expect.objectContaining({
        target: expect.objectContaining({
          id: pairedTarget.id,
          hostname: "studio.local",
        }),
      }),
    );
  });

  it("surfaces SSH trust required only after the paired route fails", async () => {
    const trustStatus = {
      state: "needs_trust" as const,
      targetId: pairedTarget.id,
      host: "studio.local",
      port: 22,
      route: pairedTarget.routes![0]!,
      keyType: "ssh-ed25519",
      fingerprintSha256: "SHA256:paired-fallback",
      knownHostsPath: "/home/test/.ssh/known_hosts",
    };
    bootstrapPairedRuntimeMock.mockRejectedValueOnce(
      new PairedRuntimeTransportUnavailableError("Paired route is offline."),
    );
    getSshHostKeyTrustForTargetMock.mockResolvedValueOnce(trustStatus);

    const pool = new RemoteConnectionPool({} as RemoteTargetRegistry, "1.0.0");
    await expect(pool.connect(pairedTarget, { initiatedBy: "user" })).rejects.toMatchObject({
      name: "PairedRuntimeSshTrustRequiredError",
      trustStatus,
    });

    expect(getSshHostKeyTrustForTargetMock).toHaveBeenCalledTimes(1);
    expect(bootstrapRemoteRuntimeMock).not.toHaveBeenCalled();
  });

  it("does not treat a relay-only paired target as SSH-capable", async () => {
    const relayOnlyTarget: RemoteRuntimeTarget = {
      ...pairedTarget,
      id: "relay-only-target",
      hostname: "relay.example.test",
      routes: [{
        hostname: "relay.example.test",
        port: null,
        source: "manual",
        lastSucceededAt: null,
      }],
    };
    const pairedError = new PairedRuntimeTransportUnavailableError(
      "Relay route is offline.",
    );
    bootstrapPairedRuntimeMock.mockRejectedValueOnce(pairedError);
    const pairedStore = {
      getForReference: vi.fn(() => ({
        endpoints: ["wss://relay.example.test/connect/machine-1"],
        relayUrl: "wss://relay.example.test/connect/machine-1",
      })),
    };

    const pool = new RemoteConnectionPool(
      {} as RemoteTargetRegistry,
      "1.0.0",
      pairedStore as any,
    );
    await expect(pool.connect(relayOnlyTarget, { initiatedBy: "user" })).rejects.toBe(pairedError);

    expect(getSshHostKeyTrustForTargetMock).not.toHaveBeenCalled();
    expect(bootstrapRemoteRuntimeMock).not.toHaveBeenCalled();
  });

  it("does not infer SSH fallback from discovery routes", async () => {
    const discoveredTarget: RemoteRuntimeTarget = {
      ...pairedTarget,
      id: "discovered-paired-target",
      routes: [{
        hostname: "studio.local",
        port: 22,
        source: "bonjour",
        lastSucceededAt: null,
      }],
    };
    const pairedError = new PairedRuntimeTransportUnavailableError(
      "Paired routes are offline.",
    );
    bootstrapPairedRuntimeMock.mockRejectedValueOnce(pairedError);

    const pool = new RemoteConnectionPool({} as RemoteTargetRegistry, "1.0.0");
    await expect(pool.connect(discoveredTarget, { initiatedBy: "user" })).rejects.toBe(pairedError);

    expect(getSshHostKeyTrustForTargetMock).not.toHaveBeenCalled();
    expect(bootstrapRemoteRuntimeMock).not.toHaveBeenCalled();
  });

  it("does not back off a relay sign-in requirement", async () => {
    const noSshTarget: RemoteRuntimeTarget = {
      ...pairedTarget,
      id: "relay-auth-no-ssh-target",
      routes: [{
        hostname: "studio.local",
        port: 22,
        source: "bonjour",
        lastSucceededAt: null,
      }],
    };
    bootstrapPairedRuntimeMock.mockRejectedValue(
      new PairedRuntimeRelayAuthRequiredError(),
    );
    const pool = new RemoteConnectionPool({} as RemoteTargetRegistry, "1.0.0");

    await expect(pool.connect(noSshTarget, { initiatedBy: "user" })).rejects.toBeInstanceOf(
      PairedRuntimeRelayAuthRequiredError,
    );
    await expect(pool.connect(noSshTarget, { initiatedBy: "user" })).rejects.toBeInstanceOf(
      PairedRuntimeRelayAuthRequiredError,
    );

    expect(bootstrapPairedRuntimeMock).toHaveBeenCalledTimes(2);
  });

  it("uses explicitly configured SSH when relay needs sign-in", async () => {
    bootstrapPairedRuntimeMock.mockRejectedValueOnce(
      new PairedRuntimeRelayAuthRequiredError(),
    );
    getSshHostKeyTrustForTargetMock.mockResolvedValueOnce({ state: "trusted" });
    bootstrapRemoteRuntimeMock.mockResolvedValueOnce({
      client: createClient(),
      ssh: createSsh(),
      result: { ...connectResult("1.0.0"), target: pairedTarget },
    });
    const pool = new RemoteConnectionPool({} as RemoteTargetRegistry, "1.0.0");

    await expect(pool.connect(pairedTarget, { initiatedBy: "user" })).resolves.toMatchObject({
      target: { id: pairedTarget.id },
    });
    expect(bootstrapRemoteRuntimeMock).toHaveBeenCalledTimes(1);
  });

  it("evicts cached entries after the RPC client disconnects", async () => {
    const firstClient = createClient();
    const firstSsh = createSsh();
    bootstrapRemoteRuntimeMock.mockResolvedValueOnce({
      client: firstClient,
      ssh: firstSsh,
      result: connectResult("1.0.0"),
    });
    const pool = new RemoteConnectionPool({} as RemoteTargetRegistry, "1.0.0");
    const onEvicted = vi.fn();
    pool.onEntryEvicted(onEvicted);

    await expect(pool.connect(target, { initiatedBy: "user" })).resolves.toMatchObject({
      version: "1.0.0",
    });
    firstClient.emitDisconnect(new Error("stream closed"));

    expect(firstSsh.end).toHaveBeenCalledTimes(1);
    expect(onEvicted).toHaveBeenCalledWith(target.id, expect.objectContaining({
      message: "stream closed",
    }));

    const secondClient = createClient();
    const secondSsh = createSsh();
    bootstrapRemoteRuntimeMock.mockResolvedValueOnce({
      client: secondClient,
      ssh: secondSsh,
      result: connectResult("1.0.1"),
    });

    await expect(pool.connect(target, { initiatedBy: "user" })).resolves.toMatchObject({
      version: "1.0.1",
    });
    expect(bootstrapRemoteRuntimeMock).toHaveBeenCalledTimes(2);
  });

  it("announces that a target's port forwards are gone on both teardown paths", async () => {
    // The browser's remote-origin registry and the preload's forward de-dupe
    // both key on a local port that dies with the transport, and the OS hands
    // that port straight back out. An explicit disconnect never notified
    // `onEntryEvicted`, so the notification cannot ride that hook — a
    // reconnected machine kept navigating to a port that had already moved.
    const firstClient = createClient();
    bootstrapRemoteRuntimeMock.mockResolvedValueOnce({
      client: firstClient,
      ssh: createSsh(),
      result: connectResult("1.0.0"),
    });
    const pool = new RemoteConnectionPool({} as RemoteTargetRegistry, "1.0.0");
    const onInvalidated = vi.fn();
    pool.onPortForwardsInvalidated(onInvalidated);

    await pool.connect(target, { initiatedBy: "user" });
    await pool.disconnect(target.id);
    expect(onInvalidated).toHaveBeenCalledWith(target.id);

    onInvalidated.mockClear();
    const secondClient = createClient();
    bootstrapRemoteRuntimeMock.mockResolvedValueOnce({
      client: secondClient,
      ssh: createSsh(),
      result: connectResult("1.0.0"),
    });
    await pool.connect(target, { initiatedBy: "user" });
    secondClient.emitDisconnect(new Error("stream closed"));
    await Promise.resolve();
    expect(onInvalidated).toHaveBeenCalledWith(target.id);
  });

  it("does not emit an eviction notification for intentional disconnects", async () => {
    const client = createClient();
    const ssh = createSsh();
    bootstrapRemoteRuntimeMock.mockResolvedValueOnce({
      client,
      ssh,
      result: connectResult("1.0.0"),
    });
    const pool = new RemoteConnectionPool({} as RemoteTargetRegistry, "1.0.0");
    const onEvicted = vi.fn();
    pool.onEntryEvicted(onEvicted);

    await pool.connect(target, { initiatedBy: "user" });
    pool.disconnect(target.id);
    await Promise.resolve();

    expect(client.close).toHaveBeenCalledTimes(1);
    expect(ssh.end).toHaveBeenCalledTimes(1);
    expect(ssh.destroy).toHaveBeenCalledTimes(1);
    expect(onEvicted).not.toHaveBeenCalled();
  });

  it("reuses an in-flight bootstrap when reconnect follows disconnect", async () => {
    const client = createClient();
    const ssh = createSsh();
    type BootstrapResolve = (value: {
      client: RuntimeRpcClient;
      ssh: Client;
      result: RemoteRuntimeConnectResult;
    }) => void;
    let resolveBootstrap: BootstrapResolve | undefined;
    bootstrapRemoteRuntimeMock.mockReturnValueOnce(new Promise((resolve) => {
      resolveBootstrap = resolve;
    }));
    const pool = new RemoteConnectionPool({} as RemoteTargetRegistry, "1.0.0");

    const firstConnect = pool.connect(target, { initiatedBy: "user" });
    pool.disconnect(target.id);
    const secondConnect = pool.connect(target, { initiatedBy: "user" });

    expect(bootstrapRemoteRuntimeMock).toHaveBeenCalledTimes(1);
    const resolveBootstrapNow = resolveBootstrap as BootstrapResolve;
    resolveBootstrapNow({
      client,
      ssh,
      result: connectResult("1.0.0"),
    });

    await expect(firstConnect).resolves.toMatchObject({ version: "1.0.0" });
    await expect(secondConnect).resolves.toMatchObject({ version: "1.0.0" });
    expect(client.close).not.toHaveBeenCalled();
    expect(ssh.end).not.toHaveBeenCalled();
  });

  it("evicts cached entries and closes the RPC client after SSH closes", async () => {
    const firstClient = createClient();
    const firstSsh = createSsh();
    bootstrapRemoteRuntimeMock.mockResolvedValueOnce({
      client: firstClient,
      ssh: firstSsh,
      result: connectResult("1.0.0"),
    });
    const pool = new RemoteConnectionPool({} as RemoteTargetRegistry, "1.0.0");

    await pool.connect(target, { initiatedBy: "user" });
    firstSsh.emitOnce("close");

    expect(firstClient.close).toHaveBeenCalledTimes(1);
    expect(firstSsh.end).toHaveBeenCalledTimes(1);
    expect(firstSsh.destroy).toHaveBeenCalledTimes(1);

    bootstrapRemoteRuntimeMock.mockResolvedValueOnce({
      client: createClient(),
      ssh: createSsh(),
      result: connectResult("1.0.1"),
    });

    await expect(pool.connect(target, { initiatedBy: "user" })).resolves.toMatchObject({
      version: "1.0.1",
    });
    expect(bootstrapRemoteRuntimeMock).toHaveBeenCalledTimes(2);
  });

  it("opens a reusable local SSH forward and closes it on disconnect", async () => {
    const upstream = net.createServer((socket) => {
      socket.once("data", (chunk) => {
        socket.end(`remote:${chunk.toString("utf8")}`);
      });
    });
    const upstreamPort = await listen(upstream);
    const client = createClient();
    const ssh = createSsh();
    bootstrapRemoteRuntimeMock.mockResolvedValueOnce({
      client,
      ssh,
      result: connectResult("1.0.0"),
    });
    const pool = new RemoteConnectionPool({} as RemoteTargetRegistry, "1.0.0");

    try {
      await pool.connect(target, { initiatedBy: "user" });
      const [firstForward, secondForward] = await Promise.all([
        pool.ensureLocalPortForward(target.id, {
          remotePort: upstreamPort,
          label: "preview",
        }),
        pool.ensureLocalPortForward(target.id, {
          remotePort: upstreamPort,
          label: "preview",
        }),
      ]);

      expect(secondForward.localPort).toBe(firstForward.localPort);
      expect(ssh.forwardOut).not.toHaveBeenCalled();

      const response = await new Promise<string>((resolve, reject) => {
        const socket = net.createConnection({
          host: firstForward.localHost,
          port: firstForward.localPort,
        });
        socket.once("connect", () => socket.write("ok"));
        socket.once("data", (chunk) => {
          resolve(chunk.toString("utf8"));
          socket.end();
        });
        socket.once("error", reject);
      });

      expect(response).toBe("remote:ok");
      expect(ssh.forwardOut).toHaveBeenCalledWith(
        "127.0.0.1",
        0,
        "127.0.0.1",
        upstreamPort,
        expect.any(Function),
      );

      await pool.disconnect(target.id);
      await expect(pool.ensureLocalPortForward(target.id, {
        remotePort: upstreamPort,
        label: "preview",
      })).rejects.toThrow(/not connected/i);
      expect(ssh.forwardOut).toHaveBeenCalledTimes(1);
    } finally {
      await pool.dispose();
      await closeServer(upstream);
    }
  });

  it("uses the live SSH entry when a local SSH forward accepts connections", async () => {
    const upstream = net.createServer((socket) => {
      socket.once("data", (chunk) => {
        socket.end(`remote:${chunk.toString("utf8")}`);
      });
    });
    const upstreamPort = await listen(upstream);
    const firstClient = createClient();
    const firstSsh = createSsh();
    bootstrapRemoteRuntimeMock.mockResolvedValueOnce({
      client: firstClient,
      ssh: firstSsh,
      result: connectResult("1.0.0"),
    });
    const pool = new RemoteConnectionPool({} as RemoteTargetRegistry, "1.0.0");

    try {
      await pool.connect(target, { initiatedBy: "user" });
      const forward = await pool.ensureLocalPortForward(target.id, {
        remotePort: upstreamPort,
        label: "preview",
      });
      const secondClient = createClient();
      const secondSsh = createSsh();
      (
        pool as unknown as {
          entries: Map<string, Promise<{
            client: FakeRuntimeRpcClient;
            transport: "ssh";
            ssh: FakeSshClient;
            result: RemoteRuntimeConnectResult;
          }>>;
        }
      ).entries.set(target.id, Promise.resolve({
        client: secondClient,
        transport: "ssh",
        ssh: secondSsh,
        result: connectResult("1.0.1"),
      }));

      const response = await new Promise<string>((resolve, reject) => {
        const socket = net.createConnection({
          host: forward.localHost,
          port: forward.localPort,
        });
        socket.once("connect", () => socket.write("ok"));
        socket.once("data", (chunk) => {
          resolve(chunk.toString("utf8"));
          socket.end();
        });
        socket.once("error", reject);
      });

      expect(response).toBe("remote:ok");
      expect(firstSsh.forwardOut).not.toHaveBeenCalled();
      expect(secondSsh.forwardOut).toHaveBeenCalledWith(
        "127.0.0.1",
        0,
        "127.0.0.1",
        upstreamPort,
        expect.any(Function),
      );
    } finally {
      pool.dispose();
      await closeServer(upstream);
    }
  });

  it("connects before streaming events and reconnects after disconnect", async () => {
    const firstClient = createClient();
    firstClient.call.mockResolvedValueOnce({
      ok: true,
      events: [
        {
          id: 1,
          timestamp: "2026-05-10T00:00:00.000Z",
          category: "runtime",
          payload: {},
        },
      ],
      nextCursor: 2,
      hasMore: false,
    });
    bootstrapRemoteRuntimeMock.mockResolvedValueOnce({
      client: firstClient,
      ssh: createSsh(),
      result: connectResult("1.0.0"),
    });
    const pool = new RemoteConnectionPool({} as RemoteTargetRegistry, "1.0.0");

    await expect(
      pool.streamEventsForTarget(target, "project-1", { cursor: 1, limit: 10 }),
    ).resolves.toMatchObject({
      nextCursor: 2,
      events: [{ id: 1, category: "runtime" }],
    });
    expect(firstClient.call).toHaveBeenCalledWith("ade/actions/call", expect.objectContaining({
      projectId: "project-1",
      name: "stream_events",
      arguments: {
        cursor: 1,
        limit: 10,
      },
    }), { timeoutMs: REMOTE_RUNTIME_STREAM_EVENTS_TIMEOUT_MS });

    firstClient.emitDisconnect(new Error("lost"));

    const secondClient = createClient();
    secondClient.call.mockResolvedValueOnce({
      ok: true,
      events: [],
      nextCursor: 2,
      hasMore: false,
    });
    bootstrapRemoteRuntimeMock.mockResolvedValueOnce({
      client: secondClient,
      ssh: createSsh(),
      result: connectResult("1.0.1"),
    });

    await expect(
      pool.streamEventsForTarget(target, "project-1", { cursor: 2 }),
    ).resolves.toMatchObject({
      nextCursor: 2,
      events: [],
    });
    expect(bootstrapRemoteRuntimeMock).toHaveBeenCalledTimes(2);
  });

  // Only a frame that arrives while the check runs proves the link: one from
  // before the fault (the old 12 s "recent traffic" shortcut) passed a link
  // that had gone silent.
  it.each([
    { name: "reconnects when the machine does not answer a ping", ping: "silent", trafficDuringCheck: false, reconnects: true },
    { name: "keeps the connection when the machine answers a ping", ping: "answers", trafficDuringCheck: false, reconnects: false },
    { name: "keeps the connection when data arrives while it checks", ping: "silent", trafficDuringCheck: true, reconnects: false },
  ] as const)("after a stream read times out, $name", async ({ ping, trafficDuringCheck, reconnects }) => {
    const streamTimeout = new Error(
      `Remote ADE service timed out waiting for method ade/actions/call (${REMOTE_RUNTIME_STREAM_EVENTS_TIMEOUT_MS}ms).`,
    );
    const firstClient = createClient();
    let pings = 0;
    // A frame that came before the check: it must not count.
    const before = Date.now() - 1_000;
    firstClient.lastInboundAt.mockImplementation(() => (trafficDuringCheck && pings > 0 ? Date.now() : before));
    firstClient.call.mockImplementation(async (method: string) => {
      if (method !== "ping") throw streamTimeout;
      pings += 1;
      if (ping === "answers") return { pong: true };
      throw new Error("Remote ADE service timed out waiting for method ping (8000ms).");
    });
    bootstrapRemoteRuntimeMock.mockResolvedValueOnce({
      client: firstClient,
      ssh: createSsh(),
      result: connectResult("1.0.0"),
    });

    const secondClient = createClient();
    secondClient.call.mockResolvedValueOnce({
      ok: true,
      events: [],
      nextCursor: 4,
      hasMore: false,
    });
    bootstrapRemoteRuntimeMock.mockResolvedValueOnce({
      client: secondClient,
      ssh: createSsh(),
      result: connectResult("1.0.1"),
    });

    const pool = new RemoteConnectionPool({ get: () => null } as unknown as RemoteTargetRegistry, "1.0.0");
    const onEvicted = vi.fn();
    pool.onEntryEvicted(onEvicted);
    const read = pool.streamEventsForTarget(target, "project-1", { cursor: 3 });

    if (reconnects) {
      await expect(read).resolves.toMatchObject({ nextCursor: 4, events: [] });
      expect(bootstrapRemoteRuntimeMock).toHaveBeenCalledTimes(2);
      expect(firstClient.close).toHaveBeenCalled();
      // The pool's own disconnect closes no socket the service hears about:
      // the silent link is reported, so the machine shows as reconnecting.
      expect(onEvicted).toHaveBeenCalledTimes(1);
      expect(onEvicted).toHaveBeenCalledWith(target.id, expect.any(RemoteLinkSilentError));
    } else {
      await expect(read).rejects.toBe(streamTimeout);
      expect(bootstrapRemoteRuntimeMock).toHaveBeenCalledTimes(1);
      expect(firstClient.close).not.toHaveBeenCalled();
      expect(onEvicted).not.toHaveBeenCalled();
    }
    expect(firstClient.call).toHaveBeenCalledWith(
      "ade/actions/call",
      expect.objectContaining({ name: "stream_events" }),
      { timeoutMs: REMOTE_RUNTIME_STREAM_EVENTS_TIMEOUT_MS },
    );
  });

  // A liveness ping uses the open connection only. With none (closed between a
  // check's two pings, or never opened) it fails as a closed connection and
  // dials nothing: a dial to a sleeping ADE Cloud computer would be a use of it.
  it("pings only an open connection and never dials for it", async () => {
    const client = createClient();
    client.call.mockResolvedValue({ pong: true });
    bootstrapRemoteRuntimeMock.mockResolvedValueOnce({ client, ssh: createSsh(), result: connectResult("1.0.0") });
    const pool = new RemoteConnectionPool({ get: () => null } as unknown as RemoteTargetRegistry, "1.0.0");

    await expect(pool.pingOpenLink(target.id, {}, { timeoutMs: 8_000 })).rejects.toThrow(/connection closed/);
    await pool.connect(target, { initiatedBy: "user" });
    await expect(pool.pingOpenLink(target.id, { link: {} }, { timeoutMs: 8_000 })).resolves.toEqual({ pong: true });
    expect(client.call).toHaveBeenCalledWith("ping", { link: {} }, { timeoutMs: 8_000 });
    client.emitDisconnect(new Error("Remote ADE service connection closed."));
    await expect(pool.pingOpenLink(target.id, {}, { timeoutMs: 8_000 })).rejects.toThrow(/connection closed/);
    expect(bootstrapRemoteRuntimeMock).toHaveBeenCalledTimes(1);
  });

  // A read waiting on a link where nothing arrives: the link is checked while
  // it waits, not after its 25 s budget. Down: the connection closes as a
  // closed socket does, the read goes out again on the redial, and the
  // service hears of the silent link. Answered: the read keeps waiting.
  it.each([
    { name: "a machine that answers nothing", answers: false },
    { name: "a machine that answers the ping", answers: true },
  ])("a read waiting on a silent link, $name", async ({ answers }) => {
    const firstClient = createClient();
    const watch: { quiet?: () => void } = {};
    firstClient.onQuietWhileWaiting.mockImplementation((_quietMs: number, callback: () => void) => {
      watch.quiet = callback;
      return () => {};
    });
    let failRead: (error: Error) => void = () => {};
    firstClient.call.mockImplementation((method: string) => {
      if (method === "ping") {
        return answers
          ? Promise.resolve({ pong: true })
          : Promise.reject(new Error("Remote ADE service timed out waiting for method ping (8000ms)."));
      }
      return new Promise((_, reject) => {
        failRead = reject;
      });
    });
    firstClient.close.mockImplementation((error: Error = new Error("Remote ADE service connection closed.")) => {
      failRead(error);
      firstClient.emitDisconnect(error);
    });
    bootstrapRemoteRuntimeMock.mockResolvedValueOnce({ client: firstClient, ssh: createSsh(), result: connectResult("1.0.0") });
    const secondClient = createClient();
    secondClient.call.mockResolvedValue({ ok: true });
    bootstrapRemoteRuntimeMock.mockResolvedValueOnce({ client: secondClient, ssh: createSsh(), result: connectResult("1.0.1") });
    const pool = new RemoteConnectionPool({ get: () => null } as unknown as RemoteTargetRegistry, "1.0.0");
    const onEvicted = vi.fn();
    pool.onEntryEvicted(onEvicted);

    const request = { domain: "computer_use_artifacts", action: "getOwnerSnapshot", args: {} };
    let settled = false;
    const read = pool.callActionForTarget(target, "project-1", request).finally(() => { settled = true; });
    await vi.waitFor(() => expect(firstClient.call).toHaveBeenCalledWith("ade/actions/call", expect.anything(), expect.anything()));
    expect(watch.quiet).toBeTypeOf("function");
    watch.quiet!();

    if (answers) {
      await new Promise((resolve) => setImmediate(resolve));
      expect(settled).toBe(false);
      expect(firstClient.close).not.toHaveBeenCalled();
      expect(onEvicted).not.toHaveBeenCalled();
      failRead(new Error("done"));
      await read.catch(() => {});
      return;
    }
    await expect(read).resolves.toMatchObject({ domain: request.domain, action: request.action });
    expect(bootstrapRemoteRuntimeMock).toHaveBeenCalledTimes(2);
    expect(onEvicted).toHaveBeenCalledTimes(1);
    expect(onEvicted).toHaveBeenCalledWith(target.id, expect.any(RemoteLinkSilentError));
  });

  it.each([
    { name: "reports an unknown outcome to a write", domain: "lane", action: "delete", retried: false },
    { name: "sends a read again on the new connection", domain: "computer_use_artifacts", action: "getOwnerSnapshot", retried: true },
  ])("when another call dropped the connection, $name", async ({ domain, action, retried }) => {
    const firstClient = createClient();
    let failDelete: (error: Error) => void = () => {};
    firstClient.call.mockImplementation((method: string, params: { name?: string }) => {
      if (method === "ping") return Promise.reject(new Error("Remote ADE service timed out waiting for method ping (15000ms)."));
      if (params?.name === "stream_events") {
        return Promise.reject(new Error(
          `Remote ADE service timed out waiting for method ade/actions/call (${REMOTE_RUNTIME_STREAM_EVENTS_TIMEOUT_MS}ms).`,
        ));
      }
      return new Promise((_, reject) => {
        failDelete = reject;
      });
    });
    firstClient.close.mockImplementation(() => failDelete(new Error("Remote ADE service connection closed.")));
    bootstrapRemoteRuntimeMock.mockResolvedValueOnce({
      client: firstClient,
      ssh: createSsh(),
      result: connectResult("1.0.0"),
    });
    const secondClient = createClient();
    secondClient.call.mockResolvedValue({ ok: true, events: [], nextCursor: 4, hasMore: false });
    bootstrapRemoteRuntimeMock.mockResolvedValueOnce({
      client: secondClient,
      ssh: createSsh(),
      result: connectResult("1.0.1"),
    });
    const pool = new RemoteConnectionPool({ get: () => null } as unknown as RemoteTargetRegistry, "1.0.0");

    const call = pool.callActionForTarget(target, "project-1", { domain, action, args: { laneId: "lane-1" } });
    await pool.streamEventsForTarget(target, "project-1", { cursor: 3 });

    if (retried) {
      await expect(call).resolves.toMatchObject({ domain, action });
      expect(bootstrapRemoteRuntimeMock).toHaveBeenCalledTimes(2);
    } else {
      await expect(call).rejects.toBeInstanceOf(RemoteActionOutcomeUnknownError);
    }
  });

  it("retries idempotent reads once when the connection closes during the request", async () => {
    const firstClient = createClient();
    const firstSsh = createSsh();
    firstClient.call.mockRejectedValueOnce(
      new Error("Remote runtime connection closed."),
    );
    bootstrapRemoteRuntimeMock.mockResolvedValueOnce({
      client: firstClient,
      ssh: firstSsh,
      result: connectResult("1.0.0"),
    });
    const secondClient = createClient();
    secondClient.call.mockResolvedValueOnce([
      {
        projectId: "project-1",
        rootPath: "/srv/app",
        displayName: "app",
        addedAt: 1,
        lastOpenedAt: 2,
        gitOriginUrl: null,
      },
    ]);
    bootstrapRemoteRuntimeMock.mockResolvedValueOnce({
      client: secondClient,
      ssh: createSsh(),
      result: connectResult("1.0.1"),
    });
    const pool = new RemoteConnectionPool({ get: () => null } as unknown as RemoteTargetRegistry, "1.0.0");

    await expect(pool.projectsForTarget(target)).resolves.toEqual([
      {
        projectId: "project-1",
        rootPath: "/srv/app",
        displayName: "app",
        addedAt: 1,
        lastOpenedAt: 2,
        gitOriginUrl: null,
      },
    ]);

    expect(firstSsh.end).toHaveBeenCalledTimes(1);
    expect(bootstrapRemoteRuntimeMock).toHaveBeenCalledTimes(2);
    // The same read, once on each connection.
    expect(firstClient.call.mock.calls.map(([method]) => method)).toEqual(["projects.list"]);
    expect(secondClient.call.mock.calls.map(([method]) => method)).toEqual(["projects.list"]);
  });

  it("propagates request timeouts without reconnecting or replaying retryable reads", async () => {
    const client = createClient();
    const ssh = createSsh();
    const timeout = new Error(
      "Remote ADE service timed out waiting for method projects.list (5000ms).",
    );
    client.call.mockRejectedValueOnce(timeout);
    bootstrapRemoteRuntimeMock.mockResolvedValueOnce({
      client,
      ssh,
      result: connectResult("1.0.0"),
    });
    const pool = new RemoteConnectionPool({ get: () => null } as unknown as RemoteTargetRegistry, "1.0.0");

    await expect(pool.projectsForTarget(target)).rejects.toThrow(timeout.message);

    expect(bootstrapRemoteRuntimeMock).toHaveBeenCalledTimes(1);
    expect(client.call.mock.calls.map(([method]) => method)).toEqual(["projects.list"]);
    expect(client.close).not.toHaveBeenCalled();
    expect(ssh.end).not.toHaveBeenCalled();
  });

  it("backs off new SSH bootstraps after a connect failure", async () => {
    bootstrapRemoteRuntimeMock.mockRejectedValueOnce(
      new Error("kex_exchange_identification: read: Connection reset by peer"),
    );
    const pool = new RemoteConnectionPool({} as RemoteTargetRegistry, "1.0.0");

    await expect(pool.connect(target, { initiatedBy: "user" })).rejects.toThrow(
      /kex_exchange_identification/i,
    );
    await expect(pool.connect(target, { initiatedBy: "user" })).rejects.toThrow(/Retrying in \d+s/i);
    expect(bootstrapRemoteRuntimeMock).toHaveBeenCalledTimes(1);
  });

  it("lets an explicit connect bypass a stale bootstrap backoff", async () => {
    bootstrapRemoteRuntimeMock.mockRejectedValueOnce(
      new Error("kex_exchange_identification: read: Connection reset by peer"),
    );
    const pool = new RemoteConnectionPool({} as RemoteTargetRegistry, "1.0.0");

    await expect(pool.connect(target, { initiatedBy: "user" })).rejects.toThrow(
      /kex_exchange_identification/i,
    );
    await expect(pool.connect(target, { initiatedBy: "user" })).rejects.toThrow(/Retrying in \d+s/i);

    bootstrapRemoteRuntimeMock.mockResolvedValueOnce({
      client: createClient(),
      ssh: createSsh(),
      result: connectResult("1.0.1"),
    });

    await expect(
      pool.connect(target, { bypassFailureBackoff: true, initiatedBy: "user" }),
    ).resolves.toMatchObject({ version: "1.0.1" });
    expect(bootstrapRemoteRuntimeMock).toHaveBeenCalledTimes(2);
  });

  // A cloud computer dialed while it slept: the wake must not wait out that dial's backoff.
  it("ends a timed dial backoff when the machine wakes, but keeps a stop only the person can fix", async () => {
    bootstrapRemoteRuntimeMock.mockRejectedValueOnce(
      new Error("kex_exchange_identification: read: Connection reset by peer"),
    );
    const pool = new RemoteConnectionPool({} as RemoteTargetRegistry, "1.0.0");
    await expect(pool.connect(target, { initiatedBy: "background" })).rejects.toThrow(/kex_exchange_identification/i);
    await expect(pool.connect(target, { initiatedBy: "background" })).rejects.toThrow(/Retrying in \d+s/i);
    pool.clearRetryConnectFailure(target.id);
    bootstrapRemoteRuntimeMock.mockResolvedValueOnce({
      client: createClient(),
      ssh: createSsh(),
      result: connectResult("1.0.1"),
    });
    await expect(pool.connect(target, { initiatedBy: "background" })).resolves.toMatchObject({ version: "1.0.1" });

    bootstrapRemoteRuntimeMock.mockRejectedValueOnce(
      new RemoteRuntimeConnectError({ kind: "ssh_auth", message: "refused (ssh_auth)" }),
    );
    const stopped = new RemoteConnectionPool({} as RemoteTargetRegistry, "1.0.0");
    await expect(stopped.connect(target, { initiatedBy: "background" })).rejects.toThrow(/refused \(ssh_auth\)/);
    stopped.clearRetryConnectFailure(target.id);
    expect(stopped.needsUserAction(target.id)).toBe(true);
    await expect(stopped.connect(target, { initiatedBy: "background" })).rejects.toThrow(/failed recently/);
    expect(bootstrapRemoteRuntimeMock).toHaveBeenCalledTimes(3);
  });

  it.each(["ssh_auth", "host_key"] as const)(
    "stops dialing an SSH machine after a %s refusal until Try again or an edit",
    async (kind) => {
      bootstrapRemoteRuntimeMock.mockRejectedValue(
        new RemoteRuntimeConnectError({ kind, message: `refused (${kind})` }),
      );
      let saved = target;
      const registry = {
        get: (id: string) => (id === saved.id ? saved : null),
        list: () => [saved],
        save: (input: RemoteRuntimeTarget) => (saved = { ...saved, ...input }),
      } as unknown as RemoteTargetRegistry;
      const pool = new RemoteConnectionPool(registry, "1.0.0");
      const service = new RemoteConnectionService(registry, pool, {}, {} as never);
      const poll = () => service.callAction(target.id, "project-1", { domain: "ai", action: "getStatus" });

      await expect(poll()).rejects.toThrow(`refused (${kind})`);
      // Twenty more polls: none of them dials again.
      for (let index = 0; index < 20; index += 1) {
        await expect(poll()).rejects.toThrow(/won't retry on its own/);
      }
      expect(bootstrapRemoteRuntimeMock).toHaveBeenCalledTimes(1);
      expect(service.snapshot().connections[0]?.lastError).toMatch(/won't retry on its own/);
      expect(service.snapshot().connections[0]?.lastErrorInfo?.kind).toBe(kind);

      // Try again dials once.
      await expect(service.connect(target.id, { explicit: true })).rejects.toThrow(`refused (${kind})`);
      expect(bootstrapRemoteRuntimeMock).toHaveBeenCalledTimes(2);
      await expect(poll()).rejects.toThrow(/won't retry on its own/);
      expect(bootstrapRemoteRuntimeMock).toHaveBeenCalledTimes(2);

      // An edit (a new user or key) lets the next poll dial.
      service.saveTarget({ ...target, sshUser: "agent2" });
      await expect(poll()).rejects.toThrow(`refused (${kind})`);
      expect(bootstrapRemoteRuntimeMock).toHaveBeenCalledTimes(3);
      bootstrapRemoteRuntimeMock.mockReset();
    },
  );

  it("does not reconnect a retryable request after an explicit disconnect during the request", async () => {
    const firstClient = createClient();
    const firstSsh = createSsh();
    let rejectCall!: (error: Error) => void;
    firstClient.call.mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          rejectCall = reject;
        }),
    );
    bootstrapRemoteRuntimeMock.mockResolvedValueOnce({
      client: firstClient,
      ssh: firstSsh,
      result: connectResult("1.0.0"),
    });
    const pool = new RemoteConnectionPool(
      { get: () => null } as unknown as RemoteTargetRegistry,
      "1.0.0",
    );

    const pending = pool.callActionForTarget(target, "project-1", {
      domain: "lane",
      action: "list",
    });
    while (firstClient.call.mock.calls.length === 0) {
      await Promise.resolve();
    }
    pool.disconnect(target.id);
    rejectCall(new Error("Remote runtime connection closed."));

    await expect(pending).rejects.toThrow(/connection closed/i);
    expect(firstSsh.end).toHaveBeenCalledTimes(1);
    expect(bootstrapRemoteRuntimeMock).toHaveBeenCalledTimes(1);
  });

  it("does not replay non-idempotent machine calls after a connection interruption", async () => {
    const firstClient = createClient();
    firstClient.call.mockRejectedValueOnce(
      new Error("Remote ADE service connection closed."),
    );
    bootstrapRemoteRuntimeMock.mockResolvedValueOnce({
      client: firstClient,
      ssh: createSsh(),
      result: connectResult("1.0.0"),
    });
    const secondClient = createClient();
    bootstrapRemoteRuntimeMock.mockResolvedValueOnce({
      client: secondClient,
      ssh: createSsh(),
      result: connectResult("1.0.1"),
    });
    const pool = new RemoteConnectionPool({ get: () => null } as unknown as RemoteTargetRegistry, "1.0.0");

    await expect(
      pool.callMachineForTarget(
        target,
        "projects.clone",
        { url: "https://github.com/acme/app", parentDir: "/srv" },
        { retryOnConnectionError: false },
      ),
    ).rejects.toThrow(/retry the action/i);

    expect(bootstrapRemoteRuntimeMock).toHaveBeenCalledTimes(2);
    expect(firstClient.call).toHaveBeenCalledWith("projects.clone", {
      url: "https://github.com/acme/app",
      parentDir: "/srv",
    });
    expect(secondClient.call).not.toHaveBeenCalled();
  });

  it("fails machine project actions with a specific compatibility message when the remote lacks the capability", async () => {
    const client = createClient();
    bootstrapRemoteRuntimeMock.mockResolvedValueOnce({
      client,
      ssh: createSsh(),
      result: {
        ...connectResult("0.9.0"),
        capabilities: {
          projects: true,
          machineProjects: {
            browseDirectories: false,
          },
        },
      },
    });
    const pool = new RemoteConnectionPool({} as RemoteTargetRegistry, "1.0.0");

    await expect(
      pool.callMachineForTarget(target, "projects.browseDirectories", {}),
    ).rejects.toThrow(
      /Remote DAEX service 0\.9\.0 does not support browsing remote directories/i,
    );
    expect(client.call.mock.calls.some(([method]) => method === "ade/actions/call")).toBe(false);
  });

  it("reconnects after interrupted mutating actions and asks the caller to retry", async () => {
    const firstClient = createClient();
    firstClient.call.mockRejectedValueOnce(
      new Error("Remote runtime connection failed: channel closed"),
    );
    bootstrapRemoteRuntimeMock.mockResolvedValueOnce({
      client: firstClient,
      ssh: createSsh(),
      result: connectResult("1.0.0"),
    });
    const secondClient = createClient();
    bootstrapRemoteRuntimeMock.mockResolvedValueOnce({
      client: secondClient,
      ssh: createSsh(),
      result: connectResult("1.0.1"),
    });
    const pool = new RemoteConnectionPool({ get: () => null } as unknown as RemoteTargetRegistry, "1.0.0");

    await expect(
      pool.callActionForTarget(target, "project-1", {
        domain: "lane",
        action: "create",
        args: { name: "work" },
      }),
    ).rejects.toThrow(/retry the action/i);

    expect(bootstrapRemoteRuntimeMock).toHaveBeenCalledTimes(2);
    expect(firstClient.call).toHaveBeenCalledTimes(1);
    expect(firstClient.call).toHaveBeenCalledWith("ade/actions/call", expect.objectContaining({
      projectId: "project-1",
      name: "run_ade_action",
      arguments: {
        domain: "lane",
        action: "create",
        args: { name: "work" },
      },
    }), { timeoutMs: LANE_GIT_WRITE_ACTION_TIMEOUT_MS, waitWhileRunning: true });
    expect(secondClient.call).not.toHaveBeenCalled();
  });

  it.each([
    { name: "a send with an id, to a brain that drops repeats", action: "sendMessage", capability: "clientSendDedupe", dedupes: true, args: { sessionId: "chat-1", text: "hello", clientSendId: "send-1" }, resent: true },
    { name: "a send with an id, to an older brain", action: "sendMessage", capability: "clientSendDedupe", dedupes: false, args: { sessionId: "chat-1", text: "hello", clientSendId: "send-1" }, resent: false },
    { name: "a send with no id", action: "sendMessage", capability: "clientSendDedupe", dedupes: true, args: { sessionId: "chat-1", text: "hello" }, resent: false },
    { name: "a thread comment with a clientId, to a brain that drops repeats", action: "createThreadComment", capability: "threadCommentClientDedupe", dedupes: true, args: { sessionId: "chat-1", clientId: "tc-1", body: "Please fix" }, resent: true },
    { name: "a thread comment with a clientId, to an older brain without threadCommentClientDedupe", action: "createThreadComment", capability: "threadCommentClientDedupe", dedupes: false, args: { sessionId: "chat-1", clientId: "tc-1", body: "Please fix" }, resent: false },
    { name: "a thread comment with no clientId", action: "createThreadComment", capability: "threadCommentClientDedupe", dedupes: true, args: { sessionId: "chat-1", body: "Please fix" }, resent: false },
  ] as const)("sends a chat message again after a drop only when a repeat is safe: $name", async ({ action, capability, dedupes, args, resent }) => {
    const withDedupe = (version: string): RemoteRuntimeConnectResult => {
      const result = connectResult(version);
      if (dedupes) result.capabilities![capability] = true;
      return result;
    };
    const firstClient = createClient();
    firstClient.call.mockRejectedValueOnce(new Error("Remote runtime connection failed: channel closed"));
    bootstrapRemoteRuntimeMock.mockResolvedValueOnce({ client: firstClient, ssh: createSsh(), result: withDedupe("1.0.0") });
    const secondClient = createClient();
    secondClient.call.mockResolvedValue({ ok: true, result: { accepted: true } });
    bootstrapRemoteRuntimeMock.mockResolvedValueOnce({ client: secondClient, ssh: createSsh(), result: withDedupe("1.0.1") });
    const pool = new RemoteConnectionPool({ get: () => null } as unknown as RemoteTargetRegistry, "1.0.0");

    const sent = pool.callActionForTarget(target, "project-1", { domain: "chat", action, args });

    if (resent) {
      await expect(sent).resolves.toMatchObject({ domain: "chat", action });
      // The same send, with the same id, on the new connection.
      expect(secondClient.call).toHaveBeenCalledTimes(1);
      const [method, params] = secondClient.call.mock.calls[0]!;
      expect(method).toBe("ade/actions/call");
      expect(params).toMatchObject({ arguments: { domain: "chat", action, args } });
    } else {
      await expect(sent).rejects.toBeInstanceOf(RemoteActionOutcomeUnknownError);
      expect(secondClient.call).not.toHaveBeenCalled();
    }
  });

  it("does not reconnect or replay a timed-out mutation", async () => {
    const client = createClient();
    const ssh = createSsh();
    const timeout = new Error(
      "Remote ADE service timed out waiting for method ade/actions/call (600000ms).",
    );
    client.call.mockRejectedValueOnce(timeout);
    bootstrapRemoteRuntimeMock.mockResolvedValueOnce({
      client,
      ssh,
      result: connectResult("1.0.0"),
    });
    const pool = new RemoteConnectionPool(
      { get: () => null } as unknown as RemoteTargetRegistry,
      "1.0.0",
    );

    await expect(pool.callActionForTarget(target, "project-1", {
      domain: "lane",
      action: "create",
      args: { name: "work" },
    })).rejects.toThrow(timeout.message);

    expect(bootstrapRemoteRuntimeMock).toHaveBeenCalledTimes(1);
    expect(client.call).toHaveBeenCalledTimes(1);
    expect(client.call).toHaveBeenCalledWith("ade/actions/call", expect.objectContaining({
      projectId: "project-1",
      name: "run_ade_action",
      arguments: {
        domain: "lane",
        action: "create",
        args: { name: "work" },
      },
    }), { timeoutMs: LANE_GIT_WRITE_ACTION_TIMEOUT_MS, waitWhileRunning: true });
    expect(client.close).not.toHaveBeenCalled();
    expect(ssh.end).not.toHaveBeenCalled();
  });

  it("blocks a handoff when the active transport differs from the route the user reviewed", async () => {
    const client = createClient();
    bootstrapRemoteRuntimeMock.mockResolvedValueOnce({
      client,
      ssh: createSsh(),
      result: {
        ...connectResult("1.0.0"),
        route: { kind: "lan", endpoint: "studio.local:48888" },
      },
    });
    const pool = new RemoteConnectionPool({} as RemoteTargetRegistry, "1.0.0");

    await expect(pool.callActionForTarget(target, "project-1", {
      domain: "chat",
      action: "acceptCrossMachineHandoff",
      args: { capsule: {}, capsuleFingerprint: "a".repeat(64) },
      requiredRouteKind: "tailnet",
    })).rejects.toThrow(/route changed from 'tailnet' to 'lan'/i);

    expect(client.call.mock.calls.some(([method]) => method === "ade/actions/call")).toBe(false);
  });

  it("does not automatically replay destination acceptance after an interrupted connection", async () => {
    const firstClient = createClient();
    firstClient.call.mockRejectedValueOnce(new Error("Remote runtime connection failed: channel closed"));
    bootstrapRemoteRuntimeMock.mockResolvedValueOnce({
      client: firstClient,
      ssh: createSsh(),
      result: {
        ...connectResult("1.0.0"),
        route: { kind: "tailnet", endpoint: "100.64.0.2", latencyMs: 1 },
      },
    });
    const secondClient = createClient();
    bootstrapRemoteRuntimeMock.mockResolvedValueOnce({
      client: secondClient,
      ssh: createSsh(),
      result: {
        ...connectResult("1.0.1"),
        route: { kind: "relay", endpoint: "relay.example.test", latencyMs: 1 },
      },
    });
    const pool = new RemoteConnectionPool(
      { get: () => null } as unknown as RemoteTargetRegistry,
      "1.0.0",
    );

    await expect(pool.callActionForTarget(target, "project-1", {
      domain: "chat",
      action: "acceptCrossMachineHandoff",
      args: { capsule: {}, capsuleFingerprint: "a".repeat(64) },
      requiredRouteKind: "tailnet",
    })).rejects.toThrow(/retry the action/i);

    expect(firstClient.call.mock.calls.some(([method]) => method === "ade/actions/call")).toBe(true);
    expect(secondClient.call.mock.calls.some(([method]) => method === "ade/actions/call")).toBe(false);
  });

  it("preserves the unknown destination outcome when reconnecting also fails", async () => {
    const firstClient = createClient();
    firstClient.call.mockRejectedValueOnce(new Error("Remote runtime connection failed: channel closed"));
    bootstrapRemoteRuntimeMock.mockResolvedValueOnce({
      client: firstClient,
      ssh: createSsh(),
      result: {
        ...connectResult("1.0.0"),
        route: { kind: "tailnet", endpoint: "100.64.0.2", latencyMs: 1 },
      },
    });
    bootstrapRemoteRuntimeMock.mockRejectedValueOnce(
      new Error("Could not reach the paired ADE runtime over LAN, tailnet, or relay."),
    );
    const pool = new RemoteConnectionPool(
      { get: () => null } as unknown as RemoteTargetRegistry,
      "1.0.0",
    );

    await expect(pool.callActionForTarget(target, "project-1", {
      domain: "chat",
      action: "acceptCrossMachineHandoff",
      args: { capsule: {}, capsuleFingerprint: "a".repeat(64) },
      requiredRouteKind: "tailnet",
    })).rejects.toThrow(/could not reconnect.*check the destination/i);

    expect(firstClient.call.mock.calls.filter(([method]) => method === "ade/actions/call")).toHaveLength(1);
    expect(bootstrapRemoteRuntimeMock).toHaveBeenCalledTimes(2);
  });

  it("extends remote lane naming actions, and asks early about any other action while it still runs", async () => {
    const client = createClient();
    client.call.mockResolvedValue({
      ok: true,
      domain: "chat",
      action: "suggestLaneNameFromPrompt",
      result: { name: "update-modal-flow" },
      statusHints: {},
    });
    bootstrapRemoteRuntimeMock.mockResolvedValueOnce({
      client,
      ssh: createSsh(),
      result: connectResult("1.0.0"),
    });
    const pool = new RemoteConnectionPool({} as RemoteTargetRegistry, "1.0.0");

    await pool.callActionForTarget(target, "project-1", {
      domain: "chat",
      action: "suggestLaneNameFromPrompt",
      args: { prompt: "Fix update modal flow" },
    });
    await pool.callActionForTarget(target, "project-1", {
      domain: "chat",
      action: "deleteSession",
      args: { sessionId: "chat-1" },
    });

    expect(client.call).toHaveBeenNthCalledWith(
      1,
      "ade/actions/call",
      expect.objectContaining({
        arguments: expect.objectContaining({
          domain: "chat",
          action: "suggestLaneNameFromPrompt",
        }),
      }),
      { timeoutMs: 120_000, waitWhileRunning: true },
    );
    expect(client.call).toHaveBeenNthCalledWith(
      2,
      "ade/actions/call",
      expect.objectContaining({
        arguments: expect.objectContaining({
          domain: "chat",
          action: "deleteSession",
        }),
      }),
      // No budget of its own: checked at 25 s, so a sleeping machine fails as
      // fast as the renderer's old 30 s timer did, and real work goes on. An
      // older machine without the check keeps the old 10 minutes.
      { timeoutMs: 25_000, waitWhileRunning: true, timeoutWithoutCheckMs: 600_000 },
    );
  });

  it("gives a remote usage.refreshHistory a transport budget that outlives the ledger worker", async () => {
    const client = createClient();
    client.call.mockResolvedValue({
      ok: true,
      domain: "usage",
      action: "refreshHistory",
      result: null,
      statusHints: {},
    });
    bootstrapRemoteRuntimeMock.mockResolvedValueOnce({
      client,
      ssh: createSsh(),
      result: connectResult("1.0.0"),
    });
    const pool = new RemoteConnectionPool({} as RemoteTargetRegistry, "1.0.0");

    await pool.callActionForTarget(target, "project-1", {
      domain: "usage",
      action: "refreshHistory",
      args: {},
    });

    const callOptions = client.call.mock.calls[0]?.[2] as { timeoutMs?: number } | undefined;
    // Innermost budget on the remote path. Below the worker's own ceiling the
    // transport reports failure for a scan the remote daemon is still running;
    // at or above the renderer's IPC budget the two race and the user sees an
    // opaque IPC timeout instead.
    expect(callOptions?.timeoutMs).toBeGreaterThanOrEqual(LEDGER_WORKER_TIMEOUT_MS);
    expect(callOptions?.timeoutMs).toBeLessThan(USAGE_REFRESH_HISTORY_TIMEOUT_MS);
    expect(ipcInvokeTimeoutMs(IPC.remoteRuntimeCallAction, [{
      request: { domain: "usage", action: "refreshHistory" },
    }])).toBeGreaterThan(callOptions?.timeoutMs ?? 0);
  });

  // The remote daemon runs the same async Stack merge the local one does, so a
  // remote pr.land needs the long-running transport budget instead of the
  // client default while GitHub keeps polling the merge.
  it("gives a remote stack merge the long-running transport budget", async () => {
    const client = createClient();
    client.call.mockResolvedValue({
      ok: true,
      domain: "pr",
      action: "land",
      result: null,
      statusHints: {},
    });
    bootstrapRemoteRuntimeMock.mockResolvedValueOnce({
      client,
      ssh: createSsh(),
      result: connectResult("1.0.0"),
    });
    const pool = new RemoteConnectionPool({} as RemoteTargetRegistry, "1.0.0");

    await pool.callActionForTarget(target, "project-1", {
      domain: "pr",
      action: "land",
      args: { prId: "pr-1", method: "squash" },
    });

    const callOptions = client.call.mock.calls[0]?.[2] as { timeoutMs?: number } | undefined;
    expect(callOptions?.timeoutMs).toBe(120_000);
  });

  // A remote Mac runtime runs the same xcodebuild a local one does, and
  // xcodebuild alone is allowed 600s. Without a transport budget these actions
  // fell back to RuntimeRpcClient's 600s default and reported "Remote ADE
  // service timed out" while the remote build was still compiling.
  it("gives remote iOS builds a transport budget that outlives xcodebuild", async () => {
    const client = createClient();
    client.call.mockResolvedValue({
      ok: true,
      domain: "ios_simulator",
      action: "launch",
      result: null,
      statusHints: {},
    });
    bootstrapRemoteRuntimeMock.mockResolvedValue({
      client,
      ssh: createSsh(),
      result: connectResult("1.0.0"),
    });
    const pool = new RemoteConnectionPool({} as RemoteTargetRegistry, "1.0.0");

    // `serviceCeilingMs` is what the remote daemon's own action can legitimately
    // consume: for a launch, boot + xcodebuild + install + launch (930s); for a
    // preview, the Xcode MCP approval wait plus the render call (~360s).
    const budgets = [
      { action: "launch", ipcBudgetMs: IOS_SIMULATOR_LAUNCH_TIMEOUT_MS, serviceCeilingMs: 930_000 },
      { action: "renderPreview", ipcBudgetMs: IOS_SIMULATOR_PREVIEW_TIMEOUT_MS, serviceCeilingMs: 360_000 },
      { action: "renderCurrentPreview", ipcBudgetMs: IOS_SIMULATOR_PREVIEW_TIMEOUT_MS, serviceCeilingMs: 360_000 },
      { action: "ensurePreviewWorkspace", ipcBudgetMs: IOS_SIMULATOR_PREVIEW_TIMEOUT_MS, serviceCeilingMs: 360_000 },
    ];
    for (const { action, ipcBudgetMs, serviceCeilingMs } of budgets) {
      client.call.mockClear();
      await pool.callActionForTarget(target, "project-1", {
        domain: "ios_simulator",
        action,
        args: {},
      });
      const callOptions = client.call.mock.calls[0]?.[2] as { timeoutMs?: number } | undefined;
      // Above what the remote daemon's own action can spend, below the
      // renderer's IPC budget: the chain has to expire monotonically outward
      // rather than race and surface an opaque IPC timeout.
      expect(callOptions?.timeoutMs).toBeGreaterThan(serviceCeilingMs);
      expect(callOptions?.timeoutMs).toBeLessThan(ipcBudgetMs);
      expect(ipcInvokeTimeoutMs(IPC.remoteRuntimeCallAction, [{
        request: { domain: "ios_simulator", action },
      }])).toBeGreaterThan(callOptions?.timeoutMs ?? 0);
    }
  });

  describe("conditional reads", () => {
    // The host side is the real one: it hashes a large result and answers
    // "not modified" when the caller already holds the same bytes.
    const hostReply = (payload: unknown, params: Record<string, unknown>, action: { domain: string; action: string }) => {
      const reply = { ok: true, domain: action.domain, action: action.action, result: payload, statusHints: {} };
      return params.conditional === true ? conditionalActionResult(reply, params.ifNoneMatch) : reply;
    };
    const bigList = (tag: string) => Array.from({ length: 400 }, (_, index) => ({ id: `lane-${index}`, tag }));

    it("reuses its copy of an unchanged read, and takes a changed one in full", async () => {
      const client = createClient();
      let payload: unknown = bigList("v1");
      const replies: Array<Record<string, unknown>> = [];
      client.call.mockImplementation(async (_method: string, params: Record<string, unknown>) => {
        const reply = hostReply(payload, params, { domain: "lane", action: "list" }) as Record<string, unknown>;
        replies.push(reply);
        return reply;
      });
      bootstrapRemoteRuntimeMock.mockResolvedValueOnce({ client, ssh: createSsh(), result: connectResult("1.0.0") });
      const pool = new RemoteConnectionPool({ get: () => null } as unknown as RemoteTargetRegistry, "1.0.0");
      const read = () => pool.callActionForTarget(target, "project-1", { domain: "lane", action: "list" });

      expect((await read()).result).toEqual(bigList("v1"));
      expect((await read()).result).toEqual(bigList("v1"));
      expect(replies[1]).toMatchObject({ notModified: true });
      expect(replies[1]).not.toHaveProperty("result");
      // The kept copy answered: no second, full request.
      expect(client.call).toHaveBeenCalledTimes(2);

      payload = bigList("v2");
      expect((await read()).result).toEqual(bigList("v2"));
      expect(replies[2]).not.toHaveProperty("notModified");
    });

    it("asks again in full when the host says not modified for a copy it no longer has", async () => {
      const client = createClient();
      const payload = bigList("v1");
      client.call
        .mockResolvedValueOnce({ ok: true, domain: "lane", action: "list", notModified: true, etag: "unknown", statusHints: {} })
        .mockImplementation(async (_method: string, params: Record<string, unknown>) => hostReply(payload, params, { domain: "lane", action: "list" }));
      bootstrapRemoteRuntimeMock.mockResolvedValueOnce({ client, ssh: createSsh(), result: connectResult("1.0.0") });
      const pool = new RemoteConnectionPool({ get: () => null } as unknown as RemoteTargetRegistry, "1.0.0");

      const reply = await pool.callActionForTarget(target, "project-1", { domain: "lane", action: "list" });

      expect(reply.result).toEqual(payload);
      expect(client.call).toHaveBeenCalledTimes(2);
      expect(client.call.mock.calls[1]?.[1]).not.toHaveProperty("ifNoneMatch");
    });

    // A drop keeps the kept copies (the host still vouches for each one), so
    // the first reads after a redial come back "not modified". A copy never
    // answers for another machine or account: forgetting the target, or the
    // same target id now naming another account, asks in full.
    it.each([
      { name: "kept across a drop and redial", between: (_pool: RemoteConnectionPool) => {}, owner: null, revalidates: true },
      { name: "forgotten with the target", between: (pool: RemoteConnectionPool) => pool.forgetResults(target.id), owner: null, revalidates: false },
      { name: "not used for another account under the same target id", between: (_pool: RemoteConnectionPool) => {}, owner: "another-account", revalidates: false },
    ])("a kept read result is $name", async ({ between, owner, revalidates }) => {
      const payload = bigList("v1");
      const answer = async (_method: string, params: Record<string, unknown>) => hostReply(payload, params, { domain: "lane", action: "list" });
      const first = createClient();
      const second = createClient();
      first.call.mockImplementation(answer);
      second.call.mockImplementation(answer);
      const nextTarget = owner ? { ...target, accountOwnerUserId: owner } : target;
      bootstrapRemoteRuntimeMock
        .mockResolvedValueOnce({ client: first, ssh: createSsh(), result: connectResult("1.0.0") })
        .mockResolvedValueOnce({ client: second, ssh: createSsh(), result: { ...connectResult("1.0.0"), target: nextTarget } });
      const pool = new RemoteConnectionPool({ get: () => null } as unknown as RemoteTargetRegistry, "1.0.0");

      await pool.callActionForTarget(target, "project-1", { domain: "lane", action: "list" });
      await pool.disconnect(target.id);
      between(pool);
      const reply = await pool.callActionForTarget(nextTarget, "project-1", { domain: "lane", action: "list" });

      expect(reply.result).toEqual(payload);
      const sent = second.call.mock.calls[0]?.[1] as Record<string, unknown>;
      if (revalidates) expect(sent).toHaveProperty("ifNoneMatch");
      else expect(sent).not.toHaveProperty("ifNoneMatch");
    });

    it("never makes a write conditional, so a write is never asked twice", async () => {
      const client = createClient();
      client.call.mockImplementation(async (_method: string, params: Record<string, unknown>) =>
        hostReply(bigList("draft"), params, { domain: "chat", action: "updateDraft" }));
      bootstrapRemoteRuntimeMock.mockResolvedValueOnce({ client, ssh: createSsh(), result: connectResult("1.0.0") });
      const pool = new RemoteConnectionPool({ get: () => null } as unknown as RemoteTargetRegistry, "1.0.0");

      for (let i = 0; i < 2; i += 1) {
        expect((await pool.callActionForTarget(target, "project-1", { domain: "chat", action: "updateDraft", args: {} })).result)
          .toEqual(bigList("draft"));
      }
      expect(client.call).toHaveBeenCalledTimes(2);
      for (const [, params] of client.call.mock.calls) {
        expect(params).not.toHaveProperty("conditional");
        expect(params).not.toHaveProperty("ifNoneMatch");
      }
    });
  });

  it("retries read-only project actions once after ECONNRESET", async () => {
    const firstClient = createClient();
    const firstSsh = createSsh();
    firstClient.call.mockRejectedValueOnce(
      new Error("read ECONNRESET"),
    );
    bootstrapRemoteRuntimeMock.mockResolvedValueOnce({
      client: firstClient,
      ssh: firstSsh,
      result: connectResult("1.0.0"),
    });
    const secondClient = createClient();
    secondClient.call.mockResolvedValueOnce({
      ok: true,
      domain: "lane",
      action: "list",
      result: [{ id: "lane-main" }],
      statusHints: { reconnected: true },
    });
    bootstrapRemoteRuntimeMock.mockResolvedValueOnce({
      client: secondClient,
      ssh: createSsh(),
      result: connectResult("1.0.1"),
    });
    const pool = new RemoteConnectionPool({ get: () => null } as unknown as RemoteTargetRegistry, "1.0.0");

    await expect(
      pool.callActionForTarget(target, "project-1", {
        domain: "lane",
        action: "list",
      }),
    ).resolves.toEqual({
      domain: "lane",
      action: "list",
      result: [{ id: "lane-main" }],
      statusHints: { reconnected: true },
    });

    expect(firstSsh.end).toHaveBeenCalledTimes(1);
    expect(bootstrapRemoteRuntimeMock).toHaveBeenCalledTimes(2);
    expect(firstClient.call).toHaveBeenCalledTimes(1);
    expect(firstClient.call).toHaveBeenCalledWith("ade/actions/call", expect.objectContaining({
      projectId: "project-1",
      name: "run_ade_action",
      arguments: {
        domain: "lane",
        action: "list",
      },
    }), { timeoutMs: 25_000 });
    expect(secondClient.call).toHaveBeenCalledTimes(1);
    expect(secondClient.call).toHaveBeenCalledWith("ade/actions/call", expect.objectContaining({
      projectId: "project-1",
      name: "run_ade_action",
      arguments: {
        domain: "lane",
        action: "list",
      },
    }), { timeoutMs: 25_000 });
  });

  it("retries file git decoration refresh once after ECONNRESET", async () => {
    const firstClient = createClient();
    const firstSsh = createSsh();
    firstClient.call.mockRejectedValueOnce(new Error("read ECONNRESET"));
    bootstrapRemoteRuntimeMock.mockResolvedValueOnce({
      client: firstClient,
      ssh: firstSsh,
      result: connectResult("1.0.0"),
    });
    const secondClient = createClient();
    secondClient.call.mockResolvedValueOnce({
      ok: true,
      domain: "file",
      action: "refreshGitDecorations",
      result: { workspaceId: "primary", files: [], directories: [] },
      statusHints: { reconnected: true },
    });
    bootstrapRemoteRuntimeMock.mockResolvedValueOnce({
      client: secondClient,
      ssh: createSsh(),
      result: connectResult("1.0.1"),
    });
    const pool = new RemoteConnectionPool({ get: () => null } as unknown as RemoteTargetRegistry, "1.0.0");

    await expect(
      pool.callActionForTarget(target, "project-1", {
        domain: "file",
        action: "refreshGitDecorations",
        args: { workspaceId: "primary", forceFresh: true },
      }),
    ).resolves.toEqual({
      domain: "file",
      action: "refreshGitDecorations",
      result: { workspaceId: "primary", files: [], directories: [] },
      statusHints: { reconnected: true },
    });

    expect(firstSsh.end).toHaveBeenCalledTimes(1);
    expect(bootstrapRemoteRuntimeMock).toHaveBeenCalledTimes(2);
    expect(secondClient.call).toHaveBeenCalledWith("ade/actions/call", expect.objectContaining({
      projectId: "project-1",
      name: "run_ade_action",
      arguments: {
        domain: "file",
        action: "refreshGitDecorations",
        args: { workspaceId: "primary", forceFresh: true },
      },
    }), { timeoutMs: 25_000 });
  });

  it("falls back to empty git decorations when an older runtime lacks that optional action", async () => {
    const client = createClient();
    client.call.mockRejectedValueOnce(new Error("Action 'file.refreshGitDecorations' is not callable."));
    bootstrapRemoteRuntimeMock.mockResolvedValueOnce({
      client,
      ssh: createSsh(),
      result: connectResult("0.9.0"),
    });
    const pool = new RemoteConnectionPool({ get: () => null } as unknown as RemoteTargetRegistry, "1.0.0");

    await expect(
      pool.callActionForTarget(target, "project-1", {
        domain: "file",
        action: "refreshGitDecorations",
        args: { workspaceId: "primary", forceFresh: true },
      }),
    ).resolves.toEqual({
      domain: "file",
      action: "refreshGitDecorations",
      result: { workspaceId: "primary", files: [], directories: [] },
      statusHints: { optionalActionMissing: true },
    });

    await expect(
      pool.callActionForTarget(target, "project-1", {
        domain: "file",
        action: "refreshGitDecorations",
        args: { workspaceId: "primary", forceFresh: true },
      }),
    ).resolves.toEqual({
      domain: "file",
      action: "refreshGitDecorations",
      result: { workspaceId: "primary", files: [], directories: [] },
      statusHints: { optionalActionMissing: true },
    });

    expect(client.call).toHaveBeenCalledTimes(1);
    expect(client.call).toHaveBeenCalledWith("ade/actions/call", expect.objectContaining({
      projectId: "project-1",
      name: "run_ade_action",
      arguments: {
        domain: "file",
        action: "refreshGitDecorations",
        args: { workspaceId: "primary", forceFresh: true },
      },
    }), { timeoutMs: 25_000 });
  });

  it("lists remote ADE actions as grouped registry entries", async () => {
    const client = createClient();
    client.call.mockResolvedValueOnce({
      count: 3,
      actions: [
        {
          domain: "git",
          action: "push",
          name: "git.push",
          usage: "ade actions run git.push",
        },
        {
          domain: "chat",
          action: "launchCli",
          name: "chat.launchCli",
          usage: "ade actions run chat.launchCli",
        },
        {
          domain: "git",
          action: "status",
          name: "git.status",
          usage: "ade actions run git.status",
        },
      ],
    });
    bootstrapRemoteRuntimeMock.mockResolvedValueOnce({
      client,
      ssh: createSsh(),
      result: connectResult("1.0.0"),
    });
    const pool = new RemoteConnectionPool({} as RemoteTargetRegistry, "1.0.0");

    await expect(
      pool.listActionRegistryForTarget(target, "project-1"),
    ).resolves.toEqual([
      {
        domain: "chat",
        actions: [{ name: "launchCli" }],
      },
      {
        domain: "git",
        actions: [{ name: "push" }, { name: "status" }],
      },
    ]);

    expect(client.call).toHaveBeenCalledWith("ade/actions/call", expect.objectContaining({
      projectId: "project-1",
      name: "list_ade_actions",
      arguments: { domain: "all" },
    }));
  });

  it("reconnects before running a target-scoped action after the cached SSH session drops", async () => {
    const firstClient = createClient();
    bootstrapRemoteRuntimeMock.mockResolvedValueOnce({
      client: firstClient,
      ssh: createSsh(),
      result: connectResult("1.0.0"),
    });
    const pool = new RemoteConnectionPool({} as RemoteTargetRegistry, "1.0.0");

    await expect(pool.connect(target, { initiatedBy: "user" })).resolves.toMatchObject({
      version: "1.0.0",
    });
    firstClient.emitDisconnect(new Error("lost"));

    const secondClient = createClient();
    secondClient.call.mockResolvedValueOnce({
      ok: true,
      domain: "lane",
      action: "list",
      result: [{ id: "lane-main" }],
      statusHints: { reconnected: true },
    });
    bootstrapRemoteRuntimeMock.mockResolvedValueOnce({
      client: secondClient,
      ssh: createSsh(),
      result: connectResult("1.0.1"),
    });

    await expect(
      pool.callActionForTarget(target, "project-1", {
        domain: "lane",
        action: "list",
      }),
    ).resolves.toEqual({
      domain: "lane",
      action: "list",
      result: [{ id: "lane-main" }],
      statusHints: { reconnected: true },
    });

    expect(bootstrapRemoteRuntimeMock).toHaveBeenCalledTimes(2);
    expect(firstClient.call).not.toHaveBeenCalled();
    expect(secondClient.call).toHaveBeenCalledWith("ade/actions/call", expect.objectContaining({
      projectId: "project-1",
      name: "run_ade_action",
      arguments: {
        domain: "lane",
        action: "list",
      },
    }), { timeoutMs: 25_000 });
  });

  it("calls project-scoped sync methods on the connected runtime", async () => {
    const client = createClient();
    client.call.mockResolvedValueOnce({
      pairingPin: "123456",
      connectedPeers: [],
    });
    bootstrapRemoteRuntimeMock.mockResolvedValueOnce({
      client,
      ssh: createSsh(),
      result: connectResult("1.0.0"),
    });
    const pool = new RemoteConnectionPool({} as RemoteTargetRegistry, "1.0.0");

    await expect(
      pool.callSyncForTarget(target, "project-1", "sync.getStatus", {
        includeTransferReadiness: true,
      }),
    ).resolves.toEqual({ pairingPin: "123456", connectedPeers: [] });

    expect(client.call).toHaveBeenCalledWith("sync.getStatus", {
      projectId: "project-1",
      includeTransferReadiness: true,
    }, { timeoutMs: 30_000 });
  });

  it("retries project-scoped sync reads once when the connection closes during the request", async () => {
    const firstClient = createClient();
    const firstSsh = createSsh();
    firstClient.call.mockRejectedValueOnce(
      new Error("Remote ADE service connection closed."),
    );
    bootstrapRemoteRuntimeMock.mockResolvedValueOnce({
      client: firstClient,
      ssh: firstSsh,
      result: connectResult("1.0.0"),
    });
    const secondClient = createClient();
    secondClient.call.mockResolvedValueOnce({
      pairingPin: "654321",
      connectedPeers: [{ id: "phone-1" }],
    });
    bootstrapRemoteRuntimeMock.mockResolvedValueOnce({
      client: secondClient,
      ssh: createSsh(),
      result: connectResult("1.0.1"),
    });
    const pool = new RemoteConnectionPool({ get: () => null } as unknown as RemoteTargetRegistry, "1.0.0");

    await expect(
      pool.callSyncForTarget(target, "project-1", "sync.getStatus", {
        includeTransferReadiness: true,
      }),
    ).resolves.toEqual({
      pairingPin: "654321",
      connectedPeers: [{ id: "phone-1" }],
    });

    expect(firstSsh.end).toHaveBeenCalledTimes(1);
    expect(bootstrapRemoteRuntimeMock).toHaveBeenCalledTimes(2);
    expect(firstClient.call).toHaveBeenCalledWith("sync.getStatus", {
      projectId: "project-1",
      includeTransferReadiness: true,
    }, { timeoutMs: 30_000 });
    expect(secondClient.call).toHaveBeenCalledWith("sync.getStatus", {
      projectId: "project-1",
      includeTransferReadiness: true,
    }, { timeoutMs: 30_000 });
  });

  it("does not retry mutating sync RPCs after a connection drop", async () => {
    const firstClient = createClient();
    const firstSsh = createSsh();
    firstClient.call.mockRejectedValueOnce(
      new Error("Remote ADE service connection closed."),
    );
    bootstrapRemoteRuntimeMock.mockResolvedValueOnce({
      client: firstClient,
      ssh: firstSsh,
      result: connectResult("1.0.0"),
    });
    bootstrapRemoteRuntimeMock.mockResolvedValueOnce({
      client: createClient(),
      ssh: createSsh(),
      result: connectResult("1.0.1"),
    });
    const pool = new RemoteConnectionPool({ get: () => null } as unknown as RemoteTargetRegistry, "1.0.0");

    await expect(
      pool.callSyncForTarget(target, "project-1", "sync.connectToBrain", {
        host: "brain.local",
        port: 8765,
      }),
    ).rejects.toThrow(/connection was interrupted before DAEX could confirm the action result/i);

    expect(firstSsh.end).toHaveBeenCalledTimes(1);
    expect(bootstrapRemoteRuntimeMock).toHaveBeenCalledTimes(2);
    expect(firstClient.call).toHaveBeenCalledTimes(1);
    expect(firstClient.call).toHaveBeenCalledWith("sync.connectToBrain", {
      projectId: "project-1",
      host: "brain.local",
      port: 8765,
    }, { timeoutMs: 30_000 });
  });

  it("subscribes to runtime event notifications and unsubscribes on cleanup", async () => {
    const client = createClient();
    client.call.mockImplementation(async (method: string) => {
      if (method === "runtimeEvents.subscribe") {
        client.emitNotification("runtime/event", {
          subscriptionId: "runtime-events-7",
          projectId: "project-1",
          event: {
            id: 12,
            timestamp: "2026-05-10T12:00:00.000Z",
            category: "pty",
            payload: { type: "pty_data" },
          },
          eventEpoch: "epoch-remote-1",
        });
        client.emitNotification("runtime/event", {
          subscriptionId: "runtime-events-8",
          projectId: "project-1",
          event: {
            id: 13,
            timestamp: "2026-05-10T12:00:01.000Z",
            category: "runtime",
            payload: { type: "other_subscription" },
          },
          eventEpoch: "epoch-remote-1",
        });
        return {
          subscriptionId: "runtime-events-7",
          nextCursor: 13,
          hasMore: false,
          eventEpoch: "epoch-remote-1",
        };
      }
      if (method === "runtimeEvents.unsubscribe") {
        return { removed: true };
      }
      return null;
    });
    bootstrapRemoteRuntimeMock.mockResolvedValueOnce({
      client,
      ssh: createSsh(),
      result: connectResult("1.0.0"),
    });
    const pool = new RemoteConnectionPool({} as RemoteTargetRegistry, "1.0.0");
    const onEvent = vi.fn();

    const cleanup = await pool.subscribeEventsForTarget(
      target,
      "project-1",
      {
        cursor: 5,
        limit: 10,
        category: "pty",
        replay: false,
      },
      onEvent,
    );

    expect(client.call).toHaveBeenCalledWith("runtimeEvents.subscribe", {
      projectId: "project-1",
      cursor: 5,
      limit: 10,
      category: "pty",
      replay: false,
    }, { timeoutMs: REMOTE_RUNTIME_STREAM_EVENTS_TIMEOUT_MS });
    expect(onEvent).toHaveBeenCalledTimes(1);
    expect(onEvent).toHaveBeenCalledWith({
      id: 12,
      timestamp: "2026-05-10T12:00:00.000Z",
      category: "pty",
      payload: { type: "pty_data" },
    }, "epoch-remote-1");

    client.emitNotification("runtime/event", {
      subscriptionId: "runtime-events-7",
      projectId: "project-1",
      event: {
        id: 14,
        timestamp: "2026-05-10T12:00:02.000Z",
        category: "runtime",
        payload: { type: "live" },
      },
      eventEpoch: "epoch-remote-1",
    });
    expect(onEvent).toHaveBeenCalledTimes(2);

    cleanup();
    expect(client.call).toHaveBeenCalledWith("runtimeEvents.unsubscribe", {
      subscriptionId: "runtime-events-7",
    });
    client.emitNotification("runtime/event", {
      subscriptionId: "runtime-events-7",
      projectId: "project-1",
      event: {
        id: 15,
        timestamp: "2026-05-10T12:00:03.000Z",
        category: "runtime",
        payload: { type: "after_cleanup" },
      },
    });
    expect(onEvent).toHaveBeenCalledTimes(2);
  });

  it.each([
    { brainTakesList: true },
    { brainTakesList: false },
  ])("sends a window's terminal list only to a brain that takes one ($brainTakesList)", async ({ brainTakesList }) => {
    const client = createClient();
    client.call.mockImplementation(async (method: string) => {
      if (method === "runtimeEvents.subscribe") return { subscriptionId: "runtime-events-9", nextCursor: 0, hasMore: false };
      if (method === "ade/actions/call") return { events: [], nextCursor: 0, hasMore: false };
      return { applied: true };
    });
    const result = connectResult("1.0.0");
    if (brainTakesList && result.capabilities) result.capabilities = { ...result.capabilities, ptyDataFilter: true };
    bootstrapRemoteRuntimeMock.mockResolvedValueOnce({ client, ssh: createSsh(), result });
    const pool = new RemoteConnectionPool({} as RemoteTargetRegistry, "1.0.0");
    let shown: string[] | null = ["pty-a"];
    let ready = false;
    const filter: RemotePtyDataFilter = {
      current: () => shown,
      onChange: null,
      ready: Promise.resolve(),
      markReady: () => { ready = true; },
    };

    const cleanup = await pool.subscribeEventsForTarget(
      target, "project-1", { replay: false }, vi.fn(), undefined, undefined, { ptyDataFilter: filter },
    );
    shown = ["pty-a", "pty-b"];
    await filter.onChange?.(shown);
    await pool.streamEventsForTarget(target, "project-1", { cursor: 3, ptyDataIds: ["pty-a"] });

    const subscribeParams = client.call.mock.calls.find(([method]) => method === "runtimeEvents.subscribe")?.[1];
    const pollArgs = (client.call.mock.calls.find(([method]) => method === "ade/actions/call")?.[1] as { arguments: Record<string, unknown> }).arguments;
    const listChanges = client.call.mock.calls.filter(([method]) => method === "runtimeEvents.setPtyDataFilter");
    if (brainTakesList) {
      expect(subscribeParams).toMatchObject({ ptyDataIds: ["pty-a"] });
      expect(listChanges.map(([, params]) => params)).toEqual([
        { subscriptionId: "runtime-events-9", ptyDataIds: ["pty-a", "pty-b"] },
      ]);
      expect(pollArgs.ptyDataIds).toEqual(["pty-a"]);
      // A list change pushed while the subscription opened waits on `ready`.
      expect(ready).toBe(true);
    } else {
      // An older brain checks its params strictly in places: it gets none.
      expect(subscribeParams).not.toHaveProperty("ptyDataIds");
      expect(filter.onChange).toBeNull();
      expect(listChanges).toHaveLength(0);
      expect(pollArgs).not.toHaveProperty("ptyDataIds");
      // Nothing is filtered, so a waiting list push does not wait.
      expect(ready).toBe(true);
    }
    cleanup();
    expect(filter.onChange).toBeNull();
  });

  it("captures sender id before window destroy and invalidates filter signature after timeout/failure", async () => {
    let destroyed = false;
    const destroyListeners: Array<() => void> = [];
    const sender = {
      get id() {
        if (destroyed) throw new Error("Object has been destroyed");
        return 707;
      },
      once: (_event: string, listener: () => void) => {
        destroyListeners.push(listener);
      },
    } as unknown as import("electron").WebContents;
    setPtyDataSubscriptionsForSender(sender, new Set(["pty-a"]));
    const opened = openRemotePtyDataFilter(sender, "local:/repo");
    const sentLists: Array<string[] | null> = [];
    let failNext = true;
    attachRemotePtyDataFilter(opened.filter, {
      initialPtyDataIds: ["pty-a"],
      isClosed: () => false,
      apply: async (ptyIds) => {
        sentLists.push(ptyIds);
        if (failNext) {
          failNext = false;
          throw new Error("RPC timeout");
        }
      },
    });
    await opened.filter.ready;
    // Failed/timed-out push of `[]` must invalidate the known server signature so
    // returning to `["pty-a"]` still sends the update rather than assuming the
    // brain never applied `[]`.
    await expect(opened.filter.onChange?.([])).rejects.toThrow("RPC timeout");
    await opened.filter.onChange?.(["pty-a"]);
    expect(sentLists).toEqual([[], ["pty-a"]]);

    // Window close destroys WebContents before cleanup runs; release() and
    // current() must never read `sender.id` lazily or throw.
    destroyed = true;
    for (const listener of destroyListeners) listener();
    expect(() => opened.filter.current()).not.toThrow();
    expect(() => opened.release()).not.toThrow();
  });
});
