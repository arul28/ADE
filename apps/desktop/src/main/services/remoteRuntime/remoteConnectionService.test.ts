import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { syncDeviceTelemetryRef } from "../analytics/machineTelemetryId";
import { createAttachmentUploadRegistry } from "../../../../../ade-cli/src/services/sync/attachmentUploadService";
import { MAX_CHAT_ATTACHMENT_BYTES } from "../../../shared/chatAttachmentLimits";
import { projectAttachmentsDir } from "../../../shared/chatAttachmentStagingFs";
import {
  getAdeActionDomainServices,
  isAllowedAdeAction,
} from "../adeActions/registry";
import type {
  RemoteRuntimeConnectResult,
  RemoteRuntimeHostUpdating,
  RemoteRuntimeTarget,
} from "../../../shared/types/remoteRuntime";
import { RemoteRuntimeConnectError } from "../../../shared/types/remoteRuntime";
import {
  buildPairingQrPayload,
  encodePairingQrUrl,
} from "../../../shared/pairingQr";
import type { WokeForUse } from "../../../shared/wokenMachine";
import type { RemoteConnectionPool } from "./remoteConnectionPool";
import {
  automaticReconnectBackoffMs,
  RemoteConnectionService,
} from "./remoteConnectionService";
import type { RemoteTargetRegistry } from "./remoteTargetRegistry";
import { RemoteLinkSilentError } from "./remoteLinkLiveness";
import {
  PairedRuntimeRelayAuthRequiredError,
  PairedRuntimeRpcOverBudgetError,
  PairedRuntimeSshTrustRequiredError,
  PairedRuntimeTransportUnavailableError,
  PairedRuntimeSupersededError,
  RemoteActionOutcomeUnknownError,
  RemoteConnectBackoffError,
} from "./pairedRuntimeErrors";

const getSshHostKeyTrustForTargetMock = vi.hoisted(() => vi.fn());
const trustSshHostKeyForTargetMock = vi.hoisted(() => vi.fn());

const forwardSignalToSentryMock = vi.hoisted(() => vi.fn());
vi.mock("../../../shared/sentry/logBridge", async (actual) => ({
  ...(await actual<object>()),
  forwardSignalToSentry: forwardSignalToSentryMock,
}));

vi.mock("./sshTransport", () => ({
  getSshHostKeyTrustForTarget: getSshHostKeyTrustForTargetMock,
  trustSshHostKeyForTarget: trustSshHostKeyForTargetMock,
}));

function target(
  id: string,
  lastConnectedAt: number | null,
): RemoteRuntimeTarget {
  return {
    id,
    name: id,
    hostname: `${id}.example.test`,
    sshUser: "ade",
    port: 22,
    sshKeyPath: null,
    lastSeenArch: null,
    runtimeBinaryVersion: null,
    lastConnectedAt,
    autoConnect: lastConnectedAt != null,
  };
}

/** The pool's connect-state queries, for pool mocks that do not model them. */
/**
 * In-memory stand-in for the paired-machine store. Every service in this file
 * gets one: the default store is the developer's live
 * ~/.ade/secrets/desktop-paired-machines.json when ADE_HOME is unset (a run
 * from the repo root skips src/test/setup.ts), and pruneAccountOwned once
 * wiped real pairings that way.
 */
function pairedStoreStub() {
  return {
    get: vi.fn(() => null),
    getForReference: vi.fn(() => null),
    save: vi.fn((credentials: unknown) => credentials),
    remove: vi.fn(() => false),
    pruneAccountOwned: vi.fn(() => []),
    forgetEndpoint: vi.fn(() => false),
    markEndpointsDiscovered: vi.fn(() => null),
  } as never;
}

function poolConnectStateStubs() {
  return {
    hasEntry: () => false,
    forgetResults: () => {},
    lastInboundAt: () => null,
    // The pool runs one link check at a time; a fake runs each one it is given.
    shareLinkCheck: (_targetId: string, start: () => Promise<unknown>) => ({ check: start(), started: true }),
    pingOpenLink: async () => ({ pong: true }),
    needsUserAction: () => false,
    isLastConnectFailure: () => false,
    clearConnectFailure: () => {},
    clearRetryConnectFailure: () => {},
    assertConnectNotBackingOff: () => {},
  };
}

function connectResult(
  target: RemoteRuntimeTarget,
): RemoteRuntimeConnectResult {
  return {
    target,
    arch: "darwin-arm64",
    version: "1.0.0",
    projects: [],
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
  };
}

describe("RemoteConnectionService", () => {
  beforeEach(() => {
    getSshHostKeyTrustForTargetMock.mockReset();
    trustSshHostKeyForTargetMock.mockReset();
    forwardSignalToSentryMock.mockClear();
  });

  it("reports a failed dial once per outage, with no address, under refs the other machine also derives", async () => {
    vi.useFakeTimers();
    try {
      const remote = {
        id: "paired-1",
        pairedMachine: { deviceId: "studio-device" },
        lastConnectedAt: 1,
      } as unknown as RemoteRuntimeTarget;
      const registry = { list: () => [remote], get: () => remote } as unknown as RemoteTargetRegistry;
      let dialFailed!: (targetId: string, error: unknown) => void;
      let connected!: (targetId: string, result: RemoteRuntimeConnectResult) => void;
      const pool = {
        onHostStorageWait: vi.fn(() => () => {}),
        onHostUpdatingChange: vi.fn(() => () => {}),
        onEntryEvicted: vi.fn(() => () => {}),
        onDialFailed: (listener: typeof dialFailed) => {
          dialFailed = listener;
          return () => {};
        },
        onEntryConnected: (listener: typeof connected) => {
          connected = listener;
          return () => {};
        },
        ...poolConnectStateStubs(),
      } as unknown as RemoteConnectionPool;
      const pairedStore = {
        getForReference: () => ({ deviceId: "macbook-device", hostIdentity: { deviceId: "studio-device" } }),
      };
      const logger = { info: vi.fn() };
      const onDialOutcome = vi.fn();
      new RemoteConnectionService(registry, pool, { logger: logger as never, onDialOutcome }, pairedStore as never);
      const error = new PairedRuntimeTransportUnavailableError("Can't reach Studio.", undefined, {
        correlationId: "dial-1",
        failure: "timeout",
        attempts: [{ kind: "lan", host: "192.168.1.5:8787", startedAt: 0, durationMs: 3_003, outcome: "failed", failure: "timeout", errorCode: "timeout" }],
      });

      dialFailed(remote.id, error);
      vi.advanceTimersByTime(60_000);
      dialFailed(remote.id, error);
      expect(forwardSignalToSentryMock).toHaveBeenCalledTimes(1);
      // The failure's outcome waits for the asleep question a failed dial starts.
      await vi.advanceTimersByTimeAsync(0);
      const failed = ["failed", { failure: "timeout", mode: "own_machine" }];
      expect(onDialOutcome.mock.calls).toEqual([failed]);

      vi.advanceTimersByTime(60 * 60 * 1_000);
      dialFailed(remote.id, error);
      expect(forwardSignalToSentryMock).toHaveBeenCalledTimes(2);

      connected(remote.id, connectResult(remote));
      connected(remote.id, connectResult(remote));
      expect(onDialOutcome.mock.calls).toEqual([failed, ["recovered", { failure: null, mode: "own_machine" }]]);

      const [event, fields] = forwardSignalToSentryMock.mock.calls[0]!;
      expect(event).toBe("remote.connect_failed");
      expect(fields).toMatchObject({
        correlationId: "dial-1",
        device_ref: syncDeviceTelemetryRef("macbook-device"),
        peer_device_ref: syncDeviceTelemetryRef("studio-device"),
        routes: "lan:failed:timeout:timeout:3003",
      });
      expect(JSON.stringify(forwardSignalToSentryMock.mock.calls)).not.toContain("192.168.1.5");
      expect(JSON.stringify(logger.info.mock.calls[0])).toContain("192.168.1.5");
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not send a Relay PIN pairing request while signed out", async () => {
    const registry = {
      list: vi.fn(() => []),
      get: vi.fn(() => null),
      save: vi.fn(),
    } as unknown as RemoteTargetRegistry;
    const pool = {
      onHostStorageWait: vi.fn(() => () => {}),
      onHostUpdatingChange: vi.fn(() => () => {}),
      onEntryConnected: vi.fn(() => () => {}),
      onDialFailed: vi.fn(() => () => {}),
      onEntryEvicted: vi.fn(() => () => {}),
      ...poolConnectStateStubs(),
    } as unknown as RemoteConnectionPool;
    const pairedStore = {
      pairWithMachine: vi.fn(),
    };
    const service = new RemoteConnectionService(
      registry,
      pool,
      { getAccountRelayProof: vi.fn(async () => null) },
      pairedStore as any,
    );
    const input = encodePairingQrUrl(buildPairingQrPayload({
      connectInfo: {
        hostIdentity: {
          deviceId: "relay-host",
          siteId: "relay-host-site",
          name: "Relay host",
          platform: "macOS",
          deviceType: "desktop",
        },
        port: 8787,
        addressCandidates: [],
      },
      relayUrl: "wss://relay.example/connect/machine-1",
    }));

    await expect(service.pairWithMachine({
      input,
      pin: "123456",
      deviceName: "Laptop",
    })).rejects.toBeInstanceOf(PairedRuntimeRelayAuthRequiredError);
    expect(pairedStore.pairWithMachine).not.toHaveBeenCalled();
  });

  it("sends the ephemeral account proof for Relay PIN pairing and saves it as manual", async () => {
    const savedCredentials = {
      version: 1 as const,
      hostIdentity: {
        deviceId: "relay-host",
        siteId: "relay-host-site",
        name: "Relay host",
        platform: "macOS" as const,
        deviceType: "desktop" as const,
      },
      machineKey: "machine-1",
      accountOwnerUserId: null,
      deviceId: "desktop-device",
      siteId: "desktop-site",
      deviceName: "Laptop",
      secret: "secret",
      dpopPrivateKey: "private",
      dpopPublicKey: "public",
      endpoints: ["wss://relay.example/connect/machine-1"],
      relayUrl: "wss://relay.example/connect/machine-1",
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    };
    const registry = {
      list: vi.fn(() => []),
      get: vi.fn(() => null),
      save: vi.fn((input) => ({
        id: "relay-target",
        ...input,
        lastSeenArch: null,
        runtimeBinaryVersion: null,
        lastConnectedAt: null,
      })),
      removeAll: vi.fn(() => []),
    } as unknown as RemoteTargetRegistry;
    const pool = {
      disconnect: vi.fn(),
      onHostStorageWait: vi.fn(() => () => {}),
      onHostUpdatingChange: vi.fn(() => () => {}),
      onEntryConnected: vi.fn(() => () => {}),
      onDialFailed: vi.fn(() => () => {}),
      onEntryEvicted: vi.fn(() => () => {}),
      ...poolConnectStateStubs(),
    } as unknown as RemoteConnectionPool;
    const pairedStore = {
      pairWithMachine: vi.fn(async () => savedCredentials),
      save: vi.fn((value) => value),
      remove: vi.fn(),
      removeAll: vi.fn(() => []),
    };
    const service = new RemoteConnectionService(
      registry,
      pool,
      { getAccountRelayProof: vi.fn(async () => ({ userId: "user-1", token: "short-lived" })) },
      pairedStore as any,
    );
    const input = encodePairingQrUrl(buildPairingQrPayload({
      connectInfo: {
        hostIdentity: savedCredentials.hostIdentity,
        port: 8787,
        addressCandidates: [],
      },
      relayUrl: savedCredentials.relayUrl,
    }));

    await expect(service.pairWithMachine({
      input,
      pin: "123456",
      deviceName: "Laptop",
    })).resolves.toEqual({ targetId: "relay-target" });
    expect(pairedStore.pairWithMachine).toHaveBeenCalledWith(
      "wss://relay.example/connect/machine-1",
      "123456",
      "Laptop",
      expect.objectContaining({ relayAccountToken: "short-lived" }),
    );
    expect(registry.save).toHaveBeenCalledWith(expect.objectContaining({
      accountOwnerUserId: null,
    }));

    // A sign-out that lands while a pairing waits on the machine: the pairing
    // saves no machine and takes back the credentials the store just wrote.
    let finishPairing!: (value: typeof savedCredentials) => void;
    pairedStore.pairWithMachine.mockImplementationOnce(() => new Promise<typeof savedCredentials>((resolve) => { finishPairing = resolve; }));
    const pairing = service.pairWithMachine({ input, pin: "123456", deviceName: "Laptop" });
    await vi.waitFor(() => expect(pairedStore.pairWithMachine).toHaveBeenCalledTimes(2));
    service.reconcileAccountOwnership(null, { signedOut: true });
    finishPairing(savedCredentials);
    await expect(pairing).rejects.toThrow("signed out while pairing");
    expect(pairedStore.remove).toHaveBeenCalledWith("relay-host");
    expect(registry.save).toHaveBeenCalledTimes(1);
  });

  it("upgrades a discovered ADE sync machine to a paired-first target", () => {
    const savedCredentials = {
      version: 1 as const,
      hostIdentity: {
        deviceId: "host-1",
        siteId: "site-1",
        name: "Studio",
        platform: "macOS" as const,
        deviceType: "desktop" as const,
      },
      deviceId: "desktop-1",
      siteId: "desktop-site-1",
      deviceName: "Laptop",
      secret: "secret",
      dpopPrivateKey: "private",
      dpopPublicKey: "public",
      endpoints: ["wss://relay.example/connect/machine-1"],
      machineKey: "machine-1",
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    };
    const registry = {
      list: vi.fn(() => []),
      get: vi.fn(() => null),
      save: vi.fn((input) => ({
        id: "paired-target-1",
        ...input,
        sshUser: input.sshUser ?? null,
        port: input.port ?? null,
        sshKeyPath: input.sshKeyPath ?? null,
        lastSeenArch: null,
        runtimeBinaryVersion: null,
        lastConnectedAt: null,
      })),
    } as unknown as RemoteTargetRegistry;
    const pool = {
      onHostStorageWait: vi.fn(() => () => {}),
      onHostUpdatingChange: vi.fn(() => () => {}),
      onEntryConnected: vi.fn(() => () => {}),
      onDialFailed: vi.fn(() => () => {}),
      onEntryEvicted: vi.fn(() => () => {}),
      ...poolConnectStateStubs(),
    } as unknown as RemoteConnectionPool;
    const pairedStore = {
      get: vi.fn(() => savedCredentials),
      markEndpointsDiscovered: vi.fn((_hostId, endpoints) => ({
        ...savedCredentials,
        endpoints: [...endpoints, ...savedCredentials.endpoints],
      })),
    };
    const service = new RemoteConnectionService(
      registry,
      pool,
      {},
      pairedStore as any,
    );

    const target = service.saveTarget({
      name: "Studio",
      hostname: "studio.example.ts.net",
      sshUser: null,
      port: null,
      sshKeyPath: null,
      routes: [],
    }, {
      id: "host-1::service",
      serviceName: "ADE Sync Studio",
      machineName: "Studio",
      hostIdentity: "host-1",
      hostName: "studio.local",
      port: 8787,
      addresses: ["192.168.1.20", "100.70.0.2"],
      primaryRoute: "192.168.1.20",
      tailscaleAddress: "100.70.0.2",
      runtimeKind: "brain",
      runtimeVersion: "1.0.0",
      connectable: true,
      projectIds: [],
      projectCount: 0,
      lastSeenAt: 1,
    });

    expect(target).toMatchObject({
      transport: "paired",
      pairedMachine: {
        hostIdentity: "host-1",
        machineKey: "machine-1",
      },
    });
    expect(pairedStore.markEndpointsDiscovered).toHaveBeenCalledWith(
      "host-1",
      [
        "ws://192.168.1.20:8787/",
        "ws://100.70.0.2:8787/",
        "ws://studio.local:8787/",
      ],
    );
  });

  it.each([
    {
      name: "records a sighting taken after the route's last failure, even inside the refresh window",
      lastDiscoveredAgoMs: 40_000,
      lastFailedAgoMs: 20_000,
      recorded: true,
    },
    {
      name: "skips a sighting that already post-dates the failure and is inside the refresh window",
      lastDiscoveredAgoMs: 20_000,
      lastFailedAgoMs: 40_000,
      recorded: false,
    },
  ])("$name", ({ lastDiscoveredAgoMs, lastFailedAgoMs, recorded }) => {
    const now = Date.now();
    const endpoints = [
      "ws://192.168.1.20:8787/",
      "ws://100.70.0.2:8787/",
      "ws://studio.local:8787/",
    ];
    const markEndpointsDiscovered = vi.fn();
    const pairedStore = {
      get: vi.fn(() => ({
        hostIdentity: { deviceId: "host-1" },
        endpoints,
        endpointStates: endpoints.map((endpoint) => ({
          endpoint,
          lastSucceededAt: null,
          lastDiscoveredAt: now - lastDiscoveredAgoMs,
          lastFailedAt: now - lastFailedAgoMs,
          consecutiveFailures: 2,
        })),
      })),
      markEndpointsDiscovered,
    };
    const pool = {
      onHostStorageWait: vi.fn(() => () => {}),
      onHostUpdatingChange: vi.fn(() => () => {}),
      onEntryConnected: vi.fn(() => () => {}),
      onDialFailed: vi.fn(() => () => {}),
      onEntryEvicted: vi.fn(() => () => {}),
      ...poolConnectStateStubs(),
    } as unknown as RemoteConnectionPool;
    const service = new RemoteConnectionService(
      { list: vi.fn(() => []) } as unknown as RemoteTargetRegistry,
      pool,
      {},
      pairedStore as any,
    );

    service.rememberDiscoveredMachines([{
      id: "host-1::service",
      serviceName: "ADE Sync Studio",
      machineName: "Studio",
      hostIdentity: "host-1",
      hostName: "studio.local",
      port: 8787,
      addresses: ["192.168.1.20", "100.70.0.2"],
      primaryRoute: "192.168.1.20",
      tailscaleAddress: "100.70.0.2",
      runtimeKind: "brain",
      runtimeVersion: "1.0.0",
      connectable: true,
      projectIds: [],
      projectCount: 0,
      lastSeenAt: 1,
    }], now);

    if (recorded) {
      expect(markEndpointsDiscovered).toHaveBeenCalledWith("host-1", endpoints, now);
    } else {
      expect(markEndpointsDiscovered).not.toHaveBeenCalled();
    }
  });

  it("requires explicit reconnection after another client takes the machine", async () => {
    // Two ADEs sharing this computer's pairing each reconnected the moment the
    // host closed them with "Superseded by a newer connection", and took the
    // MacBook from each other every few seconds (2026-09-23).
    const remote = target("studio", 1);
    const registry = {
      list: vi.fn(() => [remote]),
      get: vi.fn((id: string) => id === remote.id ? remote : null),
      update: vi.fn((_id: string, patch: Partial<RemoteRuntimeTarget>) => ({ ...remote, ...patch })),
    } as unknown as RemoteTargetRegistry;
    let evicted: ((targetId: string, error: Error) => void) | null = null;
    const pool = {
      connect: vi.fn(async () => connectResult(remote)),
      disconnect: vi.fn(),
      onHostStorageWait: vi.fn(() => () => {}),
      onHostUpdatingChange: vi.fn(() => () => {}),
      onEntryConnected: vi.fn(() => () => {}),
      onDialFailed: vi.fn(() => () => {}),
      onEntryEvicted: vi.fn((listener: (targetId: string, error: Error) => void) => {
        evicted = listener;
        return () => {};
      }),
      ...poolConnectStateStubs(),
    } as unknown as RemoteConnectionPool;
    vi.useFakeTimers();
    try {
      const service = new RemoteConnectionService(registry, pool, {}, pairedStoreStub());
      await service.connect(remote.id, { explicit: true });

      evicted!(remote.id, new Error("Remote ADE service connection closed.", { cause: new PairedRuntimeSupersededError() }));

      const status = service.snapshot().connections[0]!;
      expect(status.state).toBe("error");
      expect(status.recovery).toBe("held_elsewhere");
      // The person has to know which machine is held elsewhere.
      expect(status.lastError).toContain(remote.name);
      // Well past every reconnect and host-return window: nothing reconnects on its own.
      await vi.advanceTimersByTimeAsync(30 * 60_000);
      expect(pool.connect).toHaveBeenCalledTimes(1);
      await expect(service.connect(remote.id)).rejects.toThrow(/manually disconnected/);
      expect(pool.connect).toHaveBeenCalledTimes(1);
      // Nothing was written to the saved machine: the hold lives in memory only.
      expect(registry.update).not.toHaveBeenCalledWith(remote.id, expect.objectContaining({ manuallyDisconnectedAt: expect.any(Number) }));

      await service.connect(remote.id, { explicit: true });
      expect(pool.connect).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("refreshes a machine's version and warnings when a background call reconnects it", async () => {
    // A call that finds the machine gone reconnects on its own, with no
    // connect(). The machine may have restarted on a new version (an update it
    // was just sent), so the panel must pick that up without a manual reconnect.
    const remote = target("studio", 1);
    const registry = {
      list: vi.fn(() => [remote]),
      get: vi.fn((id: string) => id === remote.id ? remote : null),
      update: vi.fn((_id: string, patch: Partial<RemoteRuntimeTarget>) => ({ ...remote, ...patch })),
    } as unknown as RemoteTargetRegistry;
    let connected: ((targetId: string, result: RemoteRuntimeConnectResult) => void) | null = null;
    const pool = {
      connect: vi.fn(async () => connectResult(remote)),
      disconnect: vi.fn(),
      onHostStorageWait: vi.fn(() => () => {}),
      onHostUpdatingChange: vi.fn(() => () => {}),
      onDialFailed: vi.fn(() => () => {}),
      onEntryConnected: vi.fn((listener: (targetId: string, result: RemoteRuntimeConnectResult) => void) => {
        connected = listener;
        return () => {};
      }),
      onEntryEvicted: vi.fn(() => () => {}),
      ...poolConnectStateStubs(),
    } as unknown as RemoteConnectionPool;
    const service = new RemoteConnectionService(registry, pool, {}, pairedStoreStub());
    await service.connect(remote.id, { explicit: true });
    expect(service.snapshot().connections[0]!.version).toBe("1.0.0");

    connected!(remote.id, {
      ...connectResult(remote),
      version: "1.2.9",
      compatibilityWarnings: ["Remote ADE service is on a different version."],
    });
    const refreshed = service.snapshot().connections[0]!;
    expect(refreshed.version).toBe("1.2.9");
    expect(refreshed.compatibilityWarnings).toContain("Remote ADE service is on a different version.");

    // A late reconnect must not write a machine back after the person
    // disconnected it by hand (CodeRabbit).
    service.disconnect(remote.id, { manual: true });
    connected!(remote.id, { ...connectResult(remote), version: "1.3.0" });
    expect(service.snapshot().connections[0]!.version).toBe("1.2.9");
  });

  it("stores structured connect errors with bounded detail and legacy text", async () => {
    const remote = target("disk-full", null);
    const registry = {
      list: vi.fn(() => [remote]),
      get: vi.fn((id: string) => id === remote.id ? remote : null),
      update: vi.fn((_id: string, patch: Partial<RemoteRuntimeTarget>) => ({ ...remote, ...patch })),
    } as unknown as RemoteTargetRegistry;
    const error = new RemoteRuntimeConnectError({
      kind: "disk_full",
      message: "The remote machine is out of disk space. Free up space and try again.",
      detail: `tar: No space left on device\n${"x".repeat(6_000)}TAIL`,
      freeBytes: 1024,
      requiredBytes: 2048,
    });
    const pool = {
      connect: vi.fn(async () => {
        throw error;
      }),
      disconnect: vi.fn(),
      onHostStorageWait: vi.fn(() => () => {}),
      onHostUpdatingChange: vi.fn(() => () => {}),
      onEntryConnected: vi.fn(() => () => {}),
      onDialFailed: vi.fn(() => () => {}),
      onEntryEvicted: vi.fn(() => () => {}),
      ...poolConnectStateStubs(),
    } as unknown as RemoteConnectionPool;

    const service = new RemoteConnectionService(registry, pool, {}, pairedStoreStub());
    await expect(service.connect(remote.id, { explicit: true })).rejects.toBe(error);

    const status = service.snapshot().connections[0]!;
    expect(status.lastError).toBe(error.message);
    expect(status.lastErrorInfo).toMatchObject({
      kind: "disk_full",
      message: error.message,
      freeBytes: 1024,
      requiredBytes: 2048,
    });
    expect(status.lastErrorInfo?.detail?.length).toBeLessThanOrEqual(4_000);
    expect(status.lastErrorInfo?.detail).toContain("truncated");
    expect(status.lastErrorInfo?.detail).toContain("TAIL");
  });

  it("publishes bounded privacy-safe route diagnostics for a failed paired connection", async () => {
    const remote = target("route-failed", null);
    const registry = {
      list: vi.fn(() => [remote]),
      get: vi.fn((id: string) => id === remote.id ? remote : null),
    } as unknown as RemoteTargetRegistry;
    const error = new PairedRuntimeTransportUnavailableError(
      "Could not reach the paired ADE runtime.",
      undefined,
      {
        correlationId: "route-correlation",
        attempts: [{
          kind: "lan",
          host: "studio.local:8805",
          startedAt: 100,
          durationMs: 50,
          outcome: "failed",
          failure: "unreachable",
        }],
        omittedAttemptCount: 3,
      },
    );
    const pool = {
      connect: vi.fn(async () => {
        throw error;
      }),
      disconnect: vi.fn(),
      onHostStorageWait: vi.fn(() => () => {}),
      onHostUpdatingChange: vi.fn(() => () => {}),
      onEntryConnected: vi.fn(() => () => {}),
      onDialFailed: vi.fn(() => () => {}),
      onEntryEvicted: vi.fn(() => () => {}),
      ...poolConnectStateStubs(),
    } as unknown as RemoteConnectionPool;
    const service = new RemoteConnectionService(registry, pool, {}, pairedStoreStub());

    await expect(service.connect(remote.id, { explicit: true })).rejects.toBe(error);
    expect(service.snapshot().connections[0]?.lastErrorInfo).toMatchObject({
      correlationId: "route-correlation",
      attempts: [{
        kind: "lan",
        host: "studio.local:8805",
        outcome: "failed",
        failure: "unreachable",
      }],
      omittedAttemptCount: 3,
    });
    expect(service.snapshot().connections[0]?.lastErrorInfo?.detail).toBeUndefined();
  });

  it("publishes the transport route and connect latency in connection status", async () => {
    const remote = target("route-status", null);
    const registry = {
      list: vi.fn(() => [remote]),
      get: vi.fn((id: string) => id === remote.id ? remote : null),
      update: vi.fn((_id: string, patch: Partial<RemoteRuntimeTarget>) => ({ ...remote, ...patch })),
    } as unknown as RemoteTargetRegistry;
    const pool = {
      connect: vi.fn(async () => ({
        ...connectResult(remote),
        route: {
          kind: "tailnet" as const,
          endpoint: "ws://100.70.0.2:8787/",
          latencyMs: 12,
        },
      })),
      disconnect: vi.fn(),
      onHostStorageWait: vi.fn(() => () => {}),
      onHostUpdatingChange: vi.fn(() => () => {}),
      onEntryConnected: vi.fn(() => () => {}),
      onDialFailed: vi.fn(() => () => {}),
      onEntryEvicted: vi.fn(() => () => {}),
      ...poolConnectStateStubs(),
    } as unknown as RemoteConnectionPool;

    const service = new RemoteConnectionService(registry, pool, {}, pairedStoreStub());
    await service.connect(remote.id, { explicit: true });

    expect(service.snapshot().connections[0]?.route).toEqual({
      kind: "tailnet",
      endpoint: "ws://100.70.0.2:8787/",
      latencyMs: 12,
    });
  });

  it("broadcasts connection changes, not every successful call, port forward or an unchanged project list", async () => {
    const remote = target("quiet-status", null);
    let open = false;
    const project = {
      projectId: "p1",
      rootPath: "/srv/repo",
      displayName: "repo",
      addedAt: 1,
      lastOpenedAt: 1,
      gitOriginUrl: null,
    };
    const registry = {
      list: vi.fn(() => [remote]),
      get: vi.fn((id: string) => id === remote.id ? remote : null),
      update: vi.fn((_id: string, patch: Partial<RemoteRuntimeTarget>) => ({ ...remote, ...patch })),
    } as unknown as RemoteTargetRegistry;
    const pool = {
      connect: vi.fn(async () => {
        open = true;
        return connectResult(remote);
      }),
      callActionForTarget: vi.fn(async () => ({ ok: true })),
      // A fresh decode each read, as a real round trip returns.
      projectsForTarget: vi.fn(async () => [{ ...project }]),
      ensureLocalPortForward: vi.fn(async (targetId: string, request: { remotePort: number }) => ({
        targetId,
        remoteHost: "127.0.0.1",
        remotePort: request.remotePort,
        localHost: "127.0.0.1",
        localPort: 50_000 + request.remotePort,
        localUrl: `http://127.0.0.1:${50_000 + request.remotePort}`,
        label: null,
        createdAt: 1,
      })),
      disconnect: vi.fn(),
      onHostStorageWait: vi.fn(() => () => {}),
      onHostUpdatingChange: vi.fn(() => () => {}),
      onEntryConnected: vi.fn(() => () => {}),
      onDialFailed: vi.fn(() => () => {}),
      onEntryEvicted: vi.fn(() => () => {}),
      ...poolConnectStateStubs(),
      hasEntry: () => open,
    } as unknown as RemoteConnectionPool;
    const service = new RemoteConnectionService(registry, pool, {}, pairedStoreStub());
    await service.connect(remote.id, { explicit: true });
    await service.projects(remote.id);
    const snapshots: unknown[] = [];
    service.onSnapshotChanged((snapshot) => snapshots.push(snapshot));

    // Each success re-stamps lastAttemptedAt; windows answered every broadcast
    // with reads of other machines, which were calls themselves.
    await service.callAction(remote.id, "p1", { domain: "lane", action: "list", args: {} });
    await service.callAction(remote.id, "p1", { domain: "lane", action: "list", args: {} });
    await service.projects(remote.id);
    // A live view asks for its forward on each start. A "connecting" flash
    // there made views keyed on the machine's state remount and start again.
    const forward = await service.ensurePortForward(remote.id, { remotePort: 7000 });
    await service.ensurePortForward(remote.id, { remotePort: 7000 });
    expect(forward.localPort).toBe(57_000);
    expect(pool.connect).toHaveBeenCalledTimes(1);
    expect(snapshots).toHaveLength(0);

    // Switching to a tab of this machine connects again (explicitly) on the open
    // link. The windows read "connecting" as offline: the tab's pin went null
    // and a warm tab's list went blank until its next read.
    await service.connect(remote.id, { explicit: true });
    const states = snapshots.map((snapshot) => (snapshot as { connections: Array<{ state: string }> }).connections[0]?.state);
    expect(states).not.toContain("connecting");
    expect(service.snapshot().connections[0]?.state).toBe("connected");
    snapshots.length = 0;

    (pool.callActionForTarget as ReturnType<typeof vi.fn>).mockRejectedValueOnce(
      new Error("Remote runtime connection was interrupted."),
    );
    await expect(service.callAction(remote.id, "p1", { domain: "lane", action: "list", args: {} })).rejects.toThrow();
    expect(snapshots).toHaveLength(1);
    expect(service.snapshot().connections[0]?.state).toBe("error");
  });

  it("caps legacy connection error text at 500 characters", async () => {
    const remote = target("verbose-error", null);
    const registry = {
      list: vi.fn(() => [remote]),
      get: vi.fn((id: string) => id === remote.id ? remote : null),
    } as unknown as RemoteTargetRegistry;
    const pool = {
      connect: vi.fn(async () => {
        throw new Error("x".repeat(1_000));
      }),
      disconnect: vi.fn(),
      onHostStorageWait: vi.fn(() => () => {}),
      onHostUpdatingChange: vi.fn(() => () => {}),
      onEntryConnected: vi.fn(() => () => {}),
      onDialFailed: vi.fn(() => () => {}),
      onEntryEvicted: vi.fn(() => () => {}),
      ...poolConnectStateStubs(),
    } as unknown as RemoteConnectionPool;

    const service = new RemoteConnectionService(registry, pool, {}, pairedStoreStub());
    await expect(service.connect(remote.id, { explicit: true })).rejects.toThrow();
    expect(service.snapshot().connections[0]?.lastError?.length).toBe(500);
  });

  it("exposes paired fallback SSH trust only after connect fails and clears it after trust", async () => {
    const remote: RemoteRuntimeTarget = {
      ...target("paired-trust", null),
      transport: "paired",
      pairedMachine: { hostIdentity: "host-1", machineKey: "machine-1" },
      routes: [{
        hostname: "studio.local",
        port: 22,
        source: "bonjour",
        lastSucceededAt: null,
      }],
    };
    const trustStatus = {
      state: "needs_trust" as const,
      targetId: remote.id,
      host: "studio.local",
      port: 22,
      route: remote.routes![0]!,
      keyType: "ssh-ed25519",
      fingerprintSha256: "SHA256:paired-fallback",
      knownHostsPath: "/home/test/.ssh/known_hosts",
    };
    const registry = {
      list: vi.fn(() => [remote]),
      get: vi.fn((id: string) => id === remote.id ? remote : null),
    } as unknown as RemoteTargetRegistry;
    const pool = {
      connect: vi.fn(async () => {
        throw new PairedRuntimeSshTrustRequiredError(trustStatus);
      }),
      disconnect: vi.fn(),
      onHostStorageWait: vi.fn(() => () => {}),
      onHostUpdatingChange: vi.fn(() => () => {}),
      onEntryConnected: vi.fn(() => () => {}),
      onDialFailed: vi.fn(() => () => {}),
      onEntryEvicted: vi.fn(() => () => {}),
      ...poolConnectStateStubs(),
    } as unknown as RemoteConnectionPool;
    const credentials = { hostIdentity: { deviceId: "host-1" } };
    const pairedStore = {
      get: vi.fn(() => credentials),
      getForReference: vi.fn(() => credentials),
    };
    trustSshHostKeyForTargetMock.mockResolvedValue({
      trusted: true,
      identity: trustStatus,
    });
    const service = new RemoteConnectionService(registry, pool, {}, pairedStore as any);

    await expect(service.getSshHostKeyTrust(remote.id)).resolves.toEqual({ state: "trusted" });
    expect(getSshHostKeyTrustForTargetMock).not.toHaveBeenCalled();

    await expect(service.connect(remote.id, { explicit: true })).rejects.toBeInstanceOf(
      PairedRuntimeSshTrustRequiredError,
    );
    await expect(service.getSshHostKeyTrust(remote.id)).resolves.toEqual(trustStatus);

    await service.trustSshHostKey(remote.id, trustStatus.fingerprintSha256);
    expect(trustSshHostKeyForTargetMock).toHaveBeenCalledWith(
      expect.objectContaining({
        hostname: "studio.local",
        routes: [trustStatus.route],
      }),
      trustStatus.fingerprintSha256,
    );
    await expect(service.getSshHostKeyTrust(remote.id)).resolves.toEqual({ state: "trusted" });
  });

  it("forgets paired credentials when removing a paired target", () => {
    const remote: RemoteRuntimeTarget = {
      ...target("paired-remove", null),
      transport: "paired",
      pairedMachine: { hostIdentity: "host-1", machineKey: "machine-1" },
    };
    const credentials = { hostIdentity: { deviceId: "host-1" } };
    const registry = {
      list: vi.fn(() => []),
      get: vi.fn((id: string) => id === remote.id ? remote : null),
      remove: vi.fn(() => true),
    } as unknown as RemoteTargetRegistry;
    const pool = {
      disconnect: vi.fn(),
      onHostStorageWait: vi.fn(() => () => {}),
      onHostUpdatingChange: vi.fn(() => () => {}),
      onEntryConnected: vi.fn(() => () => {}),
      onDialFailed: vi.fn(() => () => {}),
      onEntryEvicted: vi.fn(() => () => {}),
      ...poolConnectStateStubs(),
    } as unknown as RemoteConnectionPool;
    const pairedStore = {
      getForReference: vi.fn(() => credentials),
      remove: vi.fn(() => true),
    };
    const service = new RemoteConnectionService(registry, pool, {}, pairedStore as any);

    expect(service.removeTarget(remote.id)).toBe(true);
    expect(pairedStore.getForReference).toHaveBeenCalledWith(remote.pairedMachine);
    expect(pairedStore.remove).toHaveBeenCalledWith("host-1");
  });

  it("only autoconnects targets that have connected successfully before", async () => {
    const neverConnected = target("never-connected", null);
    const previouslyConnected = target("previously-connected", 1_700_000_000);
    const registry = {
      list: vi.fn(() => [neverConnected, previouslyConnected]),
      get: vi.fn((id: string) =>
        id === neverConnected.id
          ? neverConnected
          : id === previouslyConnected.id
            ? previouslyConnected
            : null,
      ),
    } as unknown as RemoteTargetRegistry;
    const pool = {
      connect: vi.fn(async (target: RemoteRuntimeTarget) =>
        connectResult(target),
      ),
      disconnect: vi.fn(),
      onHostStorageWait: vi.fn(() => () => {}),
      onHostUpdatingChange: vi.fn(() => () => {}),
      onEntryConnected: vi.fn(() => () => {}),
      onDialFailed: vi.fn(() => () => {}),
      onEntryEvicted: vi.fn(() => () => {}),
      ...poolConnectStateStubs(),
    } as unknown as RemoteConnectionPool;

    const service = new RemoteConnectionService(registry, pool, {}, pairedStoreStub());
    service.startAutoconnect();
    await Promise.resolve();
    service.stopAutoconnect();

    expect(pool.connect).toHaveBeenCalledTimes(1);
    expect(pool.connect).toHaveBeenCalledWith(previouslyConnected, { initiatedBy: "background" });
  });

  it("keeps redialing a machine nothing answered, and stops for a rejected pairing until the person connects", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const saved = target("saved-machine", 1_700_000_000);
    const registry = {
      list: vi.fn(() => [saved]),
      get: vi.fn((id: string) => (id === saved.id ? saved : null)),
    } as unknown as RemoteTargetRegistry;
    let failure: Error | null = new RemoteRuntimeConnectError({
      kind: "unreachable",
      failure: "unreachable",
      message: "Nothing answered at saved-machine.example.test.",
    });
    const pool = {
      connect: vi.fn(async (t: RemoteRuntimeTarget) => {
        if (failure) throw failure;
        return connectResult(t);
      }),
      disconnect: vi.fn(),
      onHostStorageWait: vi.fn(() => () => {}),
      onHostUpdatingChange: vi.fn(() => () => {}),
      onEntryConnected: vi.fn(() => () => {}),
      onDialFailed: vi.fn(() => () => {}),
      onEntryEvicted: vi.fn(() => () => {}),
      ...poolConnectStateStubs(),
    } as unknown as RemoteConnectionPool;
    const service = new RemoteConnectionService(registry, pool, {}, pairedStoreStub());
    const status = () => service.snapshot().connections[0];

    try {
      service.startAutoconnect();
      await vi.waitFor(() => expect(pool.connect).toHaveBeenCalledTimes(1));
      await vi.waitFor(() => expect(status()?.state).toBe("error"));
      // Nothing answered: no redial fixes it yet, but the person's link may,
      // so the automatic redials keep going and the windows say so.
      expect(status()?.recovery).toBe("reconnecting");

      // Its backoff comes due and the maintenance pass dials again.
      vi.setSystemTime(Date.now() + automaticReconnectBackoffMs(1));
      service.probeSavedConnections();
      await vi.waitFor(() => expect(vi.mocked(pool.connect).mock.calls.length).toBeGreaterThan(1));

      // The machine now rejects this device's pairing: no redial fixes that.
      failure = new RemoteRuntimeConnectError({
        kind: "generic",
        failure: "pairing",
        message: "This machine rejected this device's pairing.",
      });
      const beforeRejection = vi.mocked(pool.connect).mock.calls.length;
      vi.setSystemTime(Date.now() + automaticReconnectBackoffMs(9));
      service.probeSavedConnections();
      await vi.waitFor(() => expect(vi.mocked(pool.connect).mock.calls.length).toBe(beforeRejection + 1));
      await vi.waitFor(() => expect(status()?.recovery ?? null).toBeNull());
      expect(status()?.lastErrorInfo?.failure).toBe("pairing");

      // Twenty maintenance passes over ten minutes: nothing dials the machine.
      for (let pass = 0; pass < 20; pass += 1) {
        vi.setSystemTime(Date.now() + 30_000);
        service.probeSavedConnections();
        await new Promise((resolve) => setImmediate(resolve));
      }
      expect(vi.mocked(pool.connect).mock.calls.length).toBe(beforeRejection + 1);

      // Calls pinned to the machine, a window's background connect and an
      // implicit connect say why without dialing it either.
      const callMachineForTarget = vi.fn(async () => ({}));
      (pool as unknown as { callMachineForTarget: typeof callMachineForTarget }).callMachineForTarget = callMachineForTarget;
      for (const attempt of [
        () => service.callMachineMethod(saved.id, "ping"),
        () => service.connect(saved.id, { explicit: true, background: true }),
        () => service.connect(saved.id),
      ]) {
        await expect(attempt()).rejects.toBeInstanceOf(RemoteConnectBackoffError);
      }
      expect(callMachineForTarget).not.toHaveBeenCalled();
      expect(vi.mocked(pool.connect).mock.calls.length).toBe(beforeRejection + 1);
      expect(status()?.lastErrorInfo?.failure).toBe("pairing");

      // The person presses Connect: it dials now, and the machine answers.
      failure = null;
      await service.connect(saved.id, { explicit: true });
      expect(vi.mocked(pool.connect).mock.calls.length).toBe(beforeRejection + 2);
      expect(status()?.state).toBe("connected");
    } finally {
      service.stopAutoconnect();
      service.stopHostReturnWatches();
      vi.useRealTimers();
    }
  });

  it("ends a slow connect's \"connecting\" as still trying, for the newest attempt only, with one dial and a late success", async () => {
    vi.useFakeTimers();
    const computer = target("slow-computer", 1_700_000_000);
    const registry = {
      list: vi.fn(() => [computer]),
      get: vi.fn((id: string) => (id === computer.id ? computer : null)),
    } as unknown as RemoteTargetRegistry;
    const pool = {
      connect: vi.fn(async (t: RemoteRuntimeTarget) => connectResult(t)),
      disconnect: vi.fn(),
      onHostStorageWait: vi.fn(() => () => {}),
      onHostUpdatingChange: vi.fn(() => () => {}),
      onEntryConnected: vi.fn(() => () => {}),
      onDialFailed: vi.fn(() => () => {}),
      onEntryEvicted: vi.fn(() => () => {}),
      ...poolConnectStateStubs(),
    } as unknown as RemoteConnectionPool;
    // Each person's Connect waits on a cloud wake that answers only when the test says so.
    const wakes: Array<(woke: boolean) => void> = [];
    const wakeForUse = vi.fn(() => new Promise<boolean>((resolve) => wakes.push(resolve)));
    const service = new RemoteConnectionService(registry, pool, { wakeForUse }, pairedStoreStub());
    const status = () => service.snapshot().connections[0];

    try {
      const first = service.connect(computer.id, { explicit: true });
      await vi.advanceTimersByTimeAsync(100_000);
      // Connect pressed again: this attempt supersedes the first, whose deadline must not end it.
      const second = service.connect(computer.id, { explicit: true });
      await vi.advanceTimersByTimeAsync(100_000);
      expect(status()?.state).toBe("connecting");

      // The newest attempt's deadline: the windows stop reading "connecting", told the dial goes on.
      await vi.advanceTimersByTimeAsync(100_000);
      expect(status()?.state).toBe("error");
      expect(status()?.recovery ?? null).toBeNull();
      expect(status()?.lastError).toMatch(/taking longer than expected.*still trying/i);

      // The maintenance does not skip an errored machine: it joins the dial in flight.
      service.probeSavedConnections();
      await vi.advanceTimersByTimeAsync(0);
      expect(pool.connect).not.toHaveBeenCalled();
      expect(status()?.state).toBe("error");

      // The wakes land: the status turns connected with nobody pressing anything.
      for (const wake of wakes) wake(true);
      await Promise.all([first, second]);
      expect(status()?.state).toBe("connected");
      expect(status()?.lastError).toBeNull();
    } finally {
      vi.useRealTimers();
    }

    // A Mac this Connect starts: its start request alone can take minutes, and
    // "connecting" holds through that and the Mac's own wait. A Mac that never
    // answers still ends in its real failure, not in "still trying".
    vi.useFakeTimers();
    const mac = target("cloud-mac", 1_700_000_000);
    const macRegistry = {
      list: vi.fn(() => [mac]),
      get: vi.fn((id: string) => (id === mac.id ? mac : null)),
    } as unknown as RemoteTargetRegistry;
    let macUp = false;
    const macPool = {
      connect: vi.fn(async (t: RemoteRuntimeTarget) => {
        if (!macUp) throw new PairedRuntimeTransportUnavailableError("Can't reach cloud-mac.");
        return connectResult(t);
      }),
      disconnect: vi.fn(),
      onHostStorageWait: vi.fn(() => () => {}),
      onHostUpdatingChange: vi.fn(() => () => {}),
      onEntryConnected: vi.fn(() => () => {}),
      onDialFailed: vi.fn(() => () => {}),
      onEntryEvicted: vi.fn(() => () => {}),
      ...poolConnectStateStubs(),
    } as unknown as RemoteConnectionPool;
    // The start request goes out (the hook says it starts a Mac) and answers 160 s later.
    const macWake = vi.fn(async (_t: RemoteRuntimeTarget, use?: { onStarting?: (start: { mac: boolean }) => void }) => {
      use?.onStarting?.({ mac: true });
      await new Promise((resolve) => setTimeout(resolve, 160_000));
      return { mac: true } as const;
    });
    const macService = new RemoteConnectionService(macRegistry, macPool, { wakeForUse: macWake });
    const macStatus = () => macService.snapshot().connections[0];
    try {
      const up = macService.connect(mac.id, { explicit: true });
      await vi.advanceTimersByTimeAsync(160_000 + 3 * 60_000);
      expect(macStatus()?.state).toBe("connecting");
      expect(macStatus()?.lastError ?? null).toBeNull();
      macUp = true;
      await vi.advanceTimersByTimeAsync(2_000);
      await up;
      expect(macStatus()?.state).toBe("connected");

      macUp = false;
      const failed = expect(macService.connect(mac.id, { explicit: true })).rejects.toThrow(/didn't answer within 6 minutes/);
      await vi.advanceTimersByTimeAsync(160_000 + 6 * 60_000 + 5_000);
      await failed;
      expect(macStatus()?.state).toBe("error");
      expect(macStatus()?.lastError).toMatch(/didn't answer within 6 minutes/);
    } finally {
      vi.useRealTimers();
    }

    // A redial of a machine the maintenance brings back ("reconnecting") keeps saying so past the deadline.
    vi.useFakeTimers();
    const saved = target("redialed-machine", 1_700_000_000);
    const savedRegistry = {
      list: vi.fn(() => [saved]),
      get: vi.fn((id: string) => (id === saved.id ? saved : null)),
    } as unknown as RemoteTargetRegistry;
    let answer: ((result: RemoteRuntimeConnectResult) => void) | null = null;
    const redialPool = {
      connect: vi.fn(async (t: RemoteRuntimeTarget) => {
        if (vi.mocked(redialPool.connect).mock.calls.length === 1) {
          throw new RemoteRuntimeConnectError({ kind: "unreachable", failure: "unreachable", message: "Nothing answered." });
        }
        return await new Promise<RemoteRuntimeConnectResult>((resolve) => {
          answer = resolve;
        }).then(() => connectResult(t));
      }),
      disconnect: vi.fn(),
      onHostStorageWait: vi.fn(() => () => {}),
      onHostUpdatingChange: vi.fn(() => () => {}),
      onEntryConnected: vi.fn(() => () => {}),
      onDialFailed: vi.fn(() => () => {}),
      onEntryEvicted: vi.fn(() => () => {}),
      ...poolConnectStateStubs(),
    } as unknown as RemoteConnectionPool;
    const redialService = new RemoteConnectionService(savedRegistry, redialPool, {}, pairedStoreStub());
    const redialStatus = () => redialService.snapshot().connections[0];
    try {
      redialService.startAutoconnect();
      await vi.advanceTimersByTimeAsync(0);
      expect(redialStatus()?.recovery).toBe("reconnecting");
      // The maintenance redials once its backoff is due, and that dial hangs.
      for (let pass = 0; pass < 40 && vi.mocked(redialPool.connect).mock.calls.length < 2; pass += 1) {
        await vi.advanceTimersByTimeAsync(30_000);
      }
      expect(redialStatus()?.state).toBe("connecting");
      await vi.advanceTimersByTimeAsync(200_000);
      expect(redialStatus()?.state).toBe("error");
      expect(redialStatus()?.lastError).toMatch(/still trying/i);
      expect(redialStatus()?.recovery).toBe("reconnecting");
      expect(redialPool.connect).toHaveBeenCalledTimes(2);
      answer!(connectResult(saved));
      await vi.advanceTimersByTimeAsync(0);
      expect(redialStatus()?.state).toBe("connected");
    } finally {
      redialService.stopAutoconnect();
      redialService.stopHostReturnWatches();
      vi.useRealTimers();
    }
  });

  it("redials a machine whose sign-in failed once the signed-in account changes, through the call after the pass too", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const saved = target("signin-machine", 1_700_000_000);
    const registry = {
      list: vi.fn(() => [saved]),
      get: vi.fn((id: string) => (id === saved.id ? saved : null)),
      pruneAccountOwned: vi.fn(() => []),
      remove: vi.fn(() => false),
    } as unknown as RemoteTargetRegistry;
    const pool = {
      connect: vi.fn(async (_t: RemoteRuntimeTarget) => {
        throw new RemoteRuntimeConnectError({
          kind: "generic",
          failure: "authentication",
          message: "Sign in to ADE to reach this machine.",
        });
      }),
      disconnect: vi.fn(),
      onHostStorageWait: vi.fn(() => () => {}),
      onHostUpdatingChange: vi.fn(() => () => {}),
      onEntryConnected: vi.fn(() => () => {}),
      onDialFailed: vi.fn(() => () => {}),
      onEntryEvicted: vi.fn(() => () => {}),
      ...poolConnectStateStubs(),
    } as unknown as RemoteConnectionPool;
    let owner: string | null = null;
    const service = new RemoteConnectionService(registry, pool, {
      getAuthorizedAccountOwnerId: vi.fn(async () => owner),
    }, pairedStoreStub());
    const dials = () => vi.mocked(pool.connect).mock.calls.length;
    const pass = async () => {
      vi.setSystemTime(Date.now() + automaticReconnectBackoffMs(9));
      service.probeSavedConnections();
      for (let tick = 0; tick < 5; tick += 1) await new Promise((resolve) => setImmediate(resolve));
    };

    try {
      service.startAutoconnect();
      await vi.waitFor(() => expect(service.snapshot().connections[0]?.lastErrorInfo?.failure).toBe("authentication"));
      await pass();
      await pass();
      expect(dials(), "signed out: no redial").toBe(1);

      // The person signs in: the next pass dials, and so does the call after it.
      owner = "account-1";
      await pass();
      await vi.waitFor(() => expect(dials()).toBe(2));
    } finally {
      service.stopAutoconnect();
      service.stopHostReturnWatches();
      vi.useRealTimers();
    }
  });

  it("reconciles a different account's target, credentials, and live pool entry as one command", () => {
    const accountOwned = {
      ...target("account-owned", 1_700_000_000),
      transport: "paired" as const,
      pairedMachine: { hostIdentity: "owned-host", machineKey: "owned-key" },
      accountOwnerUserId: "account-a",
    };
    const localOwned = {
      ...target("local-owned", 1_700_000_000),
      transport: "paired" as const,
      pairedMachine: { hostIdentity: "local-host", machineKey: "local-key" },
      accountOwnerUserId: null,
    };
    let targets = [accountOwned, localOwned];
    const registry = {
      list: vi.fn(() => targets),
      get: vi.fn((id: string) => targets.find((entry) => entry.id === id) ?? null),
      pruneAccountOwned: vi.fn((owner: string | null) => {
        const removed = targets.filter((entry) => (
          entry.accountOwnerUserId != null && entry.accountOwnerUserId !== owner
        ));
        targets = targets.filter((entry) => !removed.includes(entry));
        return removed;
      }),
      remove: vi.fn((id: string) => {
        const before = targets.length;
        targets = targets.filter((entry) => entry.id !== id);
        return targets.length !== before;
      }),
    } as unknown as RemoteTargetRegistry;
    const pool = {
      disconnect: vi.fn(),
      onHostStorageWait: vi.fn(() => () => {}),
      onHostUpdatingChange: vi.fn(() => () => {}),
      onEntryConnected: vi.fn(() => () => {}),
      onDialFailed: vi.fn(() => () => {}),
      onEntryEvicted: vi.fn(() => () => {}),
      ...poolConnectStateStubs(),
    } as unknown as RemoteConnectionPool;
    const pairedStore = {
      pruneAccountOwned: vi.fn(() => [{
        hostIdentity: { deviceId: "owned-host", name: "Owned Host" },
        machineKey: "owned-key",
        accountOwnerUserId: "account-a",
      }]),
    };
    const service = new RemoteConnectionService(registry, pool, {}, pairedStore as any);
    const snapshots: unknown[] = [];
    service.onSnapshotChanged((snapshot) => snapshots.push(snapshot));

    expect(service.reconcileAccountOwnership("account-b")).toEqual({
      removedTargetIds: [accountOwned.id],
      removedCredentialHostIds: ["owned-host"],
      // Detail the prune log needs to name what trust it destroyed.
      removedCredentials: [{
        hostDeviceId: "owned-host",
        hostName: "Owned Host",
        previousOwnerUserId: "account-a",
      }],
      currentOwnerUserId: "account-b",
    });
    expect(pool.disconnect).toHaveBeenCalledWith(accountOwned.id);
    expect(pool.disconnect).not.toHaveBeenCalledWith(localOwned.id);
    expect(targets).toEqual([localOwned]);
    expect(snapshots).toHaveLength(1);
  });

  it("keeps account paired trust for a session that is only gone for now, and forgets it on a real sign-out", () => {
    const accountOwned = {
      ...target("account-owned", null),
      transport: "paired" as const,
      pairedMachine: { hostIdentity: "owned-host", machineKey: "owned-key" },
      accountOwnerUserId: "account-a",
    };
    const registry = {
      list: vi.fn(() => [accountOwned]),
      get: vi.fn(() => accountOwned),
      pruneAccountOwned: vi.fn(() => [accountOwned]),
      removeAll: vi.fn(() => [accountOwned]),
      remove: vi.fn(),
    } as unknown as RemoteTargetRegistry;
    const pool = {
      reconcileAccountRelayOwner: vi.fn(() => [accountOwned.id]),
      disconnect: vi.fn(),
      onHostStorageWait: vi.fn(() => () => {}),
      onHostUpdatingChange: vi.fn(() => () => {}),
      onEntryConnected: vi.fn(() => () => {}),
      onDialFailed: vi.fn(() => () => {}),
      onEntryEvicted: vi.fn(() => () => {}),
      ...poolConnectStateStubs(),
    } as unknown as RemoteConnectionPool;
    const pairedStore = { pruneAccountOwned: vi.fn(() => []), removeAll: vi.fn(() => []) };
    const service = new RemoteConnectionService(registry, pool, {}, pairedStore as any);

    expect(service.reconcileAccountOwnership(null)).toEqual({
      removedTargetIds: [],
      removedCredentialHostIds: [],
      removedCredentials: [],
      currentOwnerUserId: null,
    });
    expect(pool.reconcileAccountRelayOwner).toHaveBeenCalledWith(null);
    expect(registry.pruneAccountOwned).not.toHaveBeenCalled();
    expect(registry.removeAll).not.toHaveBeenCalled();
    expect(pairedStore.pruneAccountOwned).not.toHaveBeenCalled();
    expect(pairedStore.removeAll).not.toHaveBeenCalled();
    expect(registry.remove).not.toHaveBeenCalled();

    // A real sign-out leaves this computer no way into any saved machine,
    // however it was added.
    expect(service.reconcileAccountOwnership(null, { signedOut: true }).removedTargetIds)
      .toEqual([accountOwned.id]);
    expect(registry.removeAll).toHaveBeenCalledOnce();
    expect(pairedStore.removeAll).toHaveBeenCalledOnce();
    expect(pool.disconnect).toHaveBeenCalledWith(accountOwned.id);
  });

  it("closes every machine on a real sign-out even when the brain emptied the files first and a write fails", async () => {
    const live = { ...target("pin-paired", 1_700_000_000), transport: "paired" as const };
    let targets = [live];
    const registry = {
      list: vi.fn(() => targets),
      get: vi.fn((id: string) => targets.find((entry) => entry.id === id) ?? null),
      update: vi.fn((_id: string, patch: Partial<RemoteRuntimeTarget>) => ({ ...live, ...patch })),
      removeAll: vi.fn((): RemoteRuntimeTarget[] => { throw new Error("disk full"); }),
      remove: vi.fn(),
    } as unknown as RemoteTargetRegistry;
    const pool = {
      connect: vi.fn(async (entry: RemoteRuntimeTarget) => connectResult(entry)),
      reconcileAccountRelayOwner: vi.fn(() => []),
      disconnect: vi.fn(),
      onHostStorageWait: vi.fn(() => () => {}),
      onHostUpdatingChange: vi.fn(() => () => {}),
      onEntryConnected: vi.fn(() => () => {}),
      onDialFailed: vi.fn(() => () => {}),
      onEntryEvicted: vi.fn(() => () => {}),
      ...poolConnectStateStubs(),
    } as unknown as RemoteConnectionPool;
    const pairedStore = {
      pruneAccountOwned: vi.fn(() => []),
      removeAll: vi.fn(() => []),
    };
    const service = new RemoteConnectionService(registry, pool, {}, pairedStore as any);
    await service.connect(live.id, { explicit: true });
    expect(service.snapshot().connections.map((entry) => entry.target.id)).toEqual([live.id]);

    // The brain signed out first: the shared target file is already empty.
    targets = [];
    vi.mocked(pool.disconnect).mockClear();
    expect(() => service.reconcileAccountOwnership(null, { signedOut: true })).toThrow("disk full");

    expect(pool.disconnect).toHaveBeenCalledWith(live.id);
    // The target file's failed write never keeps the pairing secrets.
    expect(pairedStore.removeAll).toHaveBeenCalledOnce();
  });

  it("keeps snapshot pure when a target disappears outside a service command", async () => {
    const connectedTarget = target("externally-removed", 1_700_000_000);
    let targets = [connectedTarget];
    const registry = {
      list: vi.fn(() => targets),
      get: vi.fn((id: string) => targets.find((entry) => entry.id === id) ?? null),
      update: vi.fn((_id: string, patch: Partial<RemoteRuntimeTarget>) => ({
        ...connectedTarget,
        ...patch,
      })),
    } as unknown as RemoteTargetRegistry;
    const pool = {
      connect: vi.fn(async (entry: RemoteRuntimeTarget) => connectResult(entry)),
      disconnect: vi.fn(),
      onHostStorageWait: vi.fn(() => () => {}),
      onHostUpdatingChange: vi.fn(() => () => {}),
      onEntryConnected: vi.fn(() => () => {}),
      onDialFailed: vi.fn(() => () => {}),
      onEntryEvicted: vi.fn(() => () => {}),
      ...poolConnectStateStubs(),
    } as unknown as RemoteConnectionPool;
    const service = new RemoteConnectionService(registry, pool, {}, pairedStoreStub());

    await service.connect(connectedTarget.id, { explicit: true });
    targets = [];
    vi.mocked(pool.disconnect).mockClear();

    expect(service.snapshot().connections).toEqual([]);
    expect(pool.disconnect).not.toHaveBeenCalled();
  });

  it("stops a connect whose cancel lands during the account ownership check", async () => {
    const accountOwned = {
      ...target("account-owned-cancel", 1_700_000_000),
      accountOwnerUserId: "account-1",
    };
    const registry = {
      list: vi.fn(() => [accountOwned]),
      get: vi.fn((id: string) => (id === accountOwned.id ? accountOwned : null)),
      update: vi.fn((_id: string, patch: Partial<RemoteRuntimeTarget>) => ({
        ...accountOwned,
        ...patch,
      })),
    } as unknown as RemoteTargetRegistry;
    const pool = {
      connect: vi.fn(async (entry: RemoteRuntimeTarget) => connectResult(entry)),
      disconnect: vi.fn(),
      onHostStorageWait: vi.fn(() => () => {}),
      onHostUpdatingChange: vi.fn(() => () => {}),
      onEntryConnected: vi.fn(() => () => {}),
      onDialFailed: vi.fn(() => () => {}),
      onEntryEvicted: vi.fn(() => () => {}),
      ...poolConnectStateStubs(),
    } as unknown as RemoteConnectionPool;
    let answerOwnerCheck!: (owner: string) => void;
    const service = new RemoteConnectionService(registry, pool, {
      getAuthorizedAccountOwnerId: vi.fn(
        () => new Promise<string>((resolve) => { answerOwnerCheck = resolve; }),
      ),
    }, pairedStoreStub());

    const pendingConnect = service.connect(accountOwned.id, { explicit: true });
    // Cancel (a manual disconnect) while the ownership check is still out.
    service.disconnect(accountOwned.id, { manual: true });
    answerOwnerCheck("account-1");

    await expect(pendingConnect).rejects.toThrow(
      /disconnected before DAEX finished connecting/i,
    );
    expect(pool.connect).not.toHaveBeenCalled();
    expect(service.snapshot().connections[0]?.state).not.toBe("connecting");
    expect(service.snapshot().connectedCount).toBe(0);
  });

  it("stops a machine call whose machine is removed while the call waits", async () => {
    const accountOwned = {
      ...target("account-owned-call-cancel", 1_700_000_000),
      accountOwnerUserId: "account-1",
    };
    let targets = [accountOwned];
    const registry = {
      list: vi.fn(() => targets),
      get: vi.fn((id: string) => targets.find((entry) => entry.id === id) ?? null),
      update: vi.fn((_id: string, patch: Partial<RemoteRuntimeTarget>) => ({
        ...accountOwned,
        ...patch,
      })),
      remove: vi.fn(() => {
        targets = [];
        return true;
      }),
    } as unknown as RemoteTargetRegistry;
    const callMachineForTarget = vi.fn(async () => ({ entries: [] }));
    const pool = {
      connect: vi.fn(async (entry: RemoteRuntimeTarget) => connectResult(entry)),
      disconnect: vi.fn(),
      callMachineForTarget,
      onHostStorageWait: vi.fn(() => () => {}),
      onHostUpdatingChange: vi.fn(() => () => {}),
      onEntryConnected: vi.fn(() => () => {}),
      onDialFailed: vi.fn(() => () => {}),
      onEntryEvicted: vi.fn(() => () => {}),
      ...poolConnectStateStubs(),
    } as unknown as RemoteConnectionPool;
    let answerOwnerCheck!: (owner: string) => void;
    const service = new RemoteConnectionService(registry, pool, {
      getAuthorizedAccountOwnerId: vi.fn(
        () => new Promise<string>((resolve) => { answerOwnerCheck = resolve; }),
      ),
    }, pairedStoreStub());

    const pendingBrowse = service.browseDirectories(accountOwned.id, {});
    expect(service.removeTarget(accountOwned.id)).toBe(true);
    answerOwnerCheck("account-1");

    await expect(pendingBrowse).rejects.toThrow();
    expect(callMachineForTarget).not.toHaveBeenCalled();
  });

  it("never opens the pool for an unauthorized account-owned target but preserves local autoconnect", async () => {
    const accountOwned = {
      ...target("account-owned", 1_700_000_000),
      accountOwnerUserId: "expired-account",
    };
    const localOwned = {
      ...target("local-owned", 1_700_000_000),
      accountOwnerUserId: null,
    };
    let targets = [accountOwned, localOwned];
    const registry = {
      list: vi.fn(() => targets),
      get: vi.fn((id: string) => targets.find((entry) => entry.id === id) ?? null),
      pruneAccountOwned: vi.fn((owner: string | null) => {
        const removed = targets.filter((entry) => (
          entry.accountOwnerUserId != null && entry.accountOwnerUserId !== owner
        ));
        targets = targets.filter((entry) => !removed.includes(entry));
        return removed;
      }),
      remove: vi.fn(() => false),
    } as unknown as RemoteTargetRegistry;
    const pool = {
      connect: vi.fn(async (entry: RemoteRuntimeTarget) => connectResult(entry)),
      disconnect: vi.fn(),
      onHostStorageWait: vi.fn(() => () => {}),
      onHostUpdatingChange: vi.fn(() => () => {}),
      onEntryConnected: vi.fn(() => () => {}),
      onDialFailed: vi.fn(() => () => {}),
      onEntryEvicted: vi.fn(() => () => {}),
      ...poolConnectStateStubs(),
    } as unknown as RemoteConnectionPool;
    const pairedStore = { pruneAccountOwned: vi.fn(() => []) };
    const service = new RemoteConnectionService(
      registry,
      pool,
      { getAuthorizedAccountOwnerId: vi.fn(async () => "different-account") },
      pairedStore as any,
    );

    await expect(service.connect(accountOwned.id, { explicit: true })).rejects.toBeInstanceOf(
      PairedRuntimeRelayAuthRequiredError,
    );
    service.startAutoconnect();
    await Promise.resolve();
    service.stopAutoconnect();

    expect(pool.disconnect).toHaveBeenCalledWith(accountOwned.id);
    expect(pool.connect).toHaveBeenCalledTimes(1);
    expect(pool.connect).toHaveBeenCalledWith(localOwned, { initiatedBy: "background" });
  });

  it("allows a signed-out account-created target to reconnect over device-bound trust", async () => {
    const accountOwned = {
      ...target("account-owned", 1_700_000_000),
      transport: "paired" as const,
      pairedMachine: { hostIdentity: "owned-host", machineKey: "owned-key" },
      accountOwnerUserId: "expired-account",
    };
    const registry = {
      list: vi.fn(() => [accountOwned]),
      get: vi.fn(() => accountOwned),
    } as unknown as RemoteTargetRegistry;
    const pool = {
      connect: vi.fn(async () => ({
        ...connectResult(accountOwned),
        route: {
          kind: "lan" as const,
          endpoint: "ws://studio.local:8805/",
        },
      })),
      disconnect: vi.fn(),
      onHostStorageWait: vi.fn(() => () => {}),
      onHostUpdatingChange: vi.fn(() => () => {}),
      onEntryConnected: vi.fn(() => () => {}),
      onDialFailed: vi.fn(() => () => {}),
      onEntryEvicted: vi.fn(() => () => {}),
      ...poolConnectStateStubs(),
    } as unknown as RemoteConnectionPool;
    const service = new RemoteConnectionService(
      registry,
      pool,
      { getAuthorizedAccountOwnerId: vi.fn(async () => null) }, pairedStoreStub(),
    );

    await expect(service.connect(accountOwned.id)).resolves.toMatchObject({
      route: { kind: "lan" },
    });
    expect(pool.connect).toHaveBeenCalledWith(accountOwned, { initiatedBy: "background" });
  });

  it("does not autoconnect a manually disconnected saved target", async () => {
    const previouslyConnected = target("previously-connected", 1_700_000_000);
    const registry = {
      list: vi.fn(() => [previouslyConnected]),
      get: vi.fn((id: string) =>
        id === previouslyConnected.id ? previouslyConnected : null,
      ),
      update: vi.fn((_id: string, patch: Partial<RemoteRuntimeTarget>) => ({
        ...previouslyConnected,
        ...patch,
      })),
    } as unknown as RemoteTargetRegistry;
    const pool = {
      connect: vi.fn(async (target: RemoteRuntimeTarget) =>
        connectResult(target),
      ),
      disconnect: vi.fn(),
      onHostStorageWait: vi.fn(() => () => {}),
      onHostUpdatingChange: vi.fn(() => () => {}),
      onEntryConnected: vi.fn(() => () => {}),
      onDialFailed: vi.fn(() => () => {}),
      onEntryEvicted: vi.fn(() => () => {}),
      ...poolConnectStateStubs(),
    } as unknown as RemoteConnectionPool;

    const service = new RemoteConnectionService(registry, pool, {}, pairedStoreStub());
    service.disconnect(previouslyConnected.id, { manual: true });
    service.startAutoconnect();
    await Promise.resolve();
    service.stopAutoconnect();

    expect(pool.disconnect).toHaveBeenCalledWith(previouslyConnected.id);
    expect(pool.connect).not.toHaveBeenCalled();
  });

  it("persists the auto-connect preference without disconnecting an active target", () => {
    let persisted = { ...target("saved", 1_700_000_000), autoConnect: true };
    const registry = {
      list: vi.fn(() => [persisted]),
      get: vi.fn(() => persisted),
      update: vi.fn((_id: string, patch: Partial<RemoteRuntimeTarget>) => {
        persisted = { ...persisted, ...patch };
        return persisted;
      }),
    } as unknown as RemoteTargetRegistry;
    const pool = {
      disconnect: vi.fn(),
      onHostStorageWait: vi.fn(() => () => {}),
      onHostUpdatingChange: vi.fn(() => () => {}),
      onEntryConnected: vi.fn(() => () => {}),
      onDialFailed: vi.fn(() => () => {}),
      onEntryEvicted: vi.fn(() => () => {}),
      ...poolConnectStateStubs(),
    } as unknown as RemoteConnectionPool;
    const service = new RemoteConnectionService(registry, pool, {}, pairedStoreStub());

    expect(service.setAutoConnect(persisted.id, false).autoConnect).toBe(false);
    expect(pool.disconnect).not.toHaveBeenCalled();
    expect(service.setAutoConnect(persisted.id, true)).toMatchObject({
      autoConnect: true,
      manuallyDisconnectedAt: null,
    });
  });

  it("keeps auto-connect disabled after a manual Connect succeeds", async () => {
    let persisted = { ...target("saved", 1_700_000_000), autoConnect: false };
    const registry = {
      list: vi.fn(() => [persisted]),
      get: vi.fn(() => persisted),
      update: vi.fn((_id: string, patch: Partial<RemoteRuntimeTarget>) => {
        persisted = { ...persisted, ...patch };
        return persisted;
      }),
    } as unknown as RemoteTargetRegistry;
    const pool = {
      connect: vi.fn(async (savedTarget: RemoteRuntimeTarget) =>
        connectResult(savedTarget),
      ),
      disconnect: vi.fn(),
      onHostStorageWait: vi.fn(() => () => {}),
      onHostUpdatingChange: vi.fn(() => () => {}),
      onEntryConnected: vi.fn(() => () => {}),
      onDialFailed: vi.fn(() => () => {}),
      onEntryEvicted: vi.fn(() => () => {}),
      ...poolConnectStateStubs(),
    } as unknown as RemoteConnectionPool;
    const service = new RemoteConnectionService(registry, pool, {}, pairedStoreStub());

    await expect(
      service.connect(persisted.id, { explicit: true }),
    ).resolves.toMatchObject({ target: { autoConnect: false } });
    expect(persisted.autoConnect).toBe(false);
    expect(registry.update).not.toHaveBeenCalledWith(persisted.id, {
      autoConnect: true,
      manuallyDisconnectedAt: null,
    });
  });

  it("disconnects the pool even when persisting the manual marker fails", () => {
    const previouslyConnected = target("previously-connected", 1_700_000_000);
    const registry = {
      list: vi.fn(() => [previouslyConnected]),
      get: vi.fn((id: string) =>
        id === previouslyConnected.id ? previouslyConnected : null,
      ),
      update: vi.fn(() => {
        throw new Error("disk full");
      }),
    } as unknown as RemoteTargetRegistry;
    const pool = {
      disconnect: vi.fn(),
      onHostStorageWait: vi.fn(() => () => {}),
      onHostUpdatingChange: vi.fn(() => () => {}),
      onEntryConnected: vi.fn(() => () => {}),
      onDialFailed: vi.fn(() => () => {}),
      onEntryEvicted: vi.fn(() => () => {}),
      ...poolConnectStateStubs(),
    } as unknown as RemoteConnectionPool;

    const service = new RemoteConnectionService(registry, pool, {}, pairedStoreStub());

    expect(() => service.disconnect(previouslyConnected.id, { manual: true }))
      .toThrow(/disk full/i);
    expect(pool.disconnect).toHaveBeenCalledWith(previouslyConnected.id);
    expect(service.snapshot().connections[0]).toMatchObject({
      target: { id: previouslyConnected.id },
      state: "idle",
      lastError: null,
    });
  });

  it("blocks implicit RPC reconnect after manual disconnect until explicit connect", async () => {
    const previouslyConnected = target("previously-connected", 1_700_000_000);
    const registry = {
      list: vi.fn(() => [previouslyConnected]),
      get: vi.fn((id: string) =>
        id === previouslyConnected.id ? previouslyConnected : null,
      ),
      update: vi.fn((_id: string, patch: Partial<RemoteRuntimeTarget>) => ({
        ...previouslyConnected,
        ...patch,
      })),
    } as unknown as RemoteTargetRegistry;
    const actionResult = {
      domain: "file",
      action: "read",
      result: { ok: true },
      statusHints: {},
    };
    const pool = {
      connect: vi.fn(async (target: RemoteRuntimeTarget) =>
        connectResult(target),
      ),
      disconnect: vi.fn(),
      callActionForTarget: vi.fn(async () => actionResult),
      onHostStorageWait: vi.fn(() => () => {}),
      onHostUpdatingChange: vi.fn(() => () => {}),
      onEntryConnected: vi.fn(() => () => {}),
      onDialFailed: vi.fn(() => () => {}),
      onEntryEvicted: vi.fn(() => () => {}),
      ...poolConnectStateStubs(),
    } as unknown as RemoteConnectionPool;

    const service = new RemoteConnectionService(registry, pool, {}, pairedStoreStub());
    service.disconnect(previouslyConnected.id, { manual: true });

    await expect(
      service.callAction(previouslyConnected.id, "project-1", {
        domain: "file",
        action: "read",
      }),
    ).rejects.toThrow(/manually disconnected/i);
    expect(pool.callActionForTarget).not.toHaveBeenCalled();
    // A window's connect that no person asked for (a project tab joining every
    // computer with a copy) leaves the Disconnect standing.
    await expect(
      service.connect(previouslyConnected.id, { explicit: true, background: true }),
    ).rejects.toThrow(/manually disconnected/i);
    expect(pool.connect).not.toHaveBeenCalled();

    await service.connect(previouslyConnected.id, { explicit: true });
    await expect(
      service.callAction(previouslyConnected.id, "project-1", {
        domain: "file",
        action: "read",
      }),
    ).resolves.toEqual(actionResult);

    expect(pool.connect).toHaveBeenCalledWith(previouslyConnected, {
      bypassFailureBackoff: true,
      initiatedBy: "user",
    });
    expect(pool.callActionForTarget).toHaveBeenCalledTimes(1);
  });

  it("lets a development build dial in the background only a machine the person connected in it", async () => {
    const saved = target("saved-elsewhere", 1_700_000_000);
    const registry = {
      list: vi.fn(() => [saved]),
      get: vi.fn((id: string) => (id === saved.id ? saved : null)),
      update: vi.fn((_id: string, patch: Partial<RemoteRuntimeTarget>) => ({ ...saved, ...patch })),
    } as unknown as RemoteTargetRegistry;
    const pool = {
      connect: vi.fn(async (entry: RemoteRuntimeTarget) => connectResult(entry)),
      disconnect: vi.fn(),
      callActionForTarget: vi.fn(),
      onHostStorageWait: vi.fn(() => () => {}),
      onHostUpdatingChange: vi.fn(() => () => {}),
      onEntryConnected: vi.fn(() => () => {}),
      onDialFailed: vi.fn(() => () => {}),
      onEntryEvicted: vi.fn(() => () => {}),
      ...poolConnectStateStubs(),
    } as unknown as RemoteConnectionPool;
    const service = new RemoteConnectionService(registry, pool, { explicitConnectOnly: true }, pairedStoreStub());

    // A project tab joining every computer with a copy: the installed ADE on
    // this computer keeps its connection.
    await expect(service.connect(saved.id, { explicit: true, background: true }))
      .rejects.toThrow(/only when you press Connect/i);
    expect(pool.connect).not.toHaveBeenCalled();

    await service.connect(saved.id, { explicit: true });
    await service.connect(saved.id, { explicit: true, background: true });
    expect(pool.connect).toHaveBeenLastCalledWith(saved, { bypassFailureBackoff: true, initiatedBy: "background" });
  });

  it("does not publish connected after a manual disconnect during pending connect", async () => {
    const previouslyConnected = target("previously-connected", 1_700_000_000);
    const registry = {
      list: vi.fn(() => [previouslyConnected]),
      get: vi.fn((id: string) =>
        id === previouslyConnected.id ? previouslyConnected : null,
      ),
      update: vi.fn((_id: string, patch: Partial<RemoteRuntimeTarget>) => ({
        ...previouslyConnected,
        ...patch,
      })),
    } as unknown as RemoteTargetRegistry;
    let resolveConnect!: (result: RemoteRuntimeConnectResult) => void;
    const pool = {
      connect: vi.fn(
        () =>
          new Promise<RemoteRuntimeConnectResult>((resolve) => {
            resolveConnect = resolve;
          }),
      ),
      disconnect: vi.fn(),
      onHostStorageWait: vi.fn(() => () => {}),
      onHostUpdatingChange: vi.fn(() => () => {}),
      onEntryConnected: vi.fn(() => () => {}),
      onDialFailed: vi.fn(() => () => {}),
      onEntryEvicted: vi.fn(() => () => {}),
      ...poolConnectStateStubs(),
    } as unknown as RemoteConnectionPool;

    const service = new RemoteConnectionService(registry, pool, {}, pairedStoreStub());
    const pendingConnect = service.connect(previouslyConnected.id, {
      explicit: true,
    });
    await Promise.resolve();
    expect(service.snapshot().connections[0]?.state).toBe("connecting");

    service.disconnect(previouslyConnected.id, { manual: true });
    resolveConnect(connectResult(previouslyConnected));

    await expect(pendingConnect).rejects.toThrow(
      /disconnected before DAEX finished connecting/i,
    );
    expect(service.snapshot().connections[0]).toMatchObject({
      state: "idle",
      lastError: null,
    });
    expect(service.snapshot().connectedCount).toBe(0);
    expect(pool.disconnect).toHaveBeenCalledWith(previouslyConnected.id);
  });

  it("does not autoconnect a persisted manually disconnected target after restart", async () => {
    let persistedTarget: RemoteRuntimeTarget = {
      ...target("previously-connected", 1_700_000_000),
      manuallyDisconnectedAt: 1_700_000_100,
    };
    const registry = {
      list: vi.fn(() => [persistedTarget]),
      get: vi.fn((id: string) =>
        id === persistedTarget.id ? persistedTarget : null,
      ),
      update: vi.fn((_id: string, patch: Partial<RemoteRuntimeTarget>) => {
        persistedTarget = { ...persistedTarget, ...patch };
        return persistedTarget;
      }),
    } as unknown as RemoteTargetRegistry;
    const pool = {
      connect: vi.fn(async (target: RemoteRuntimeTarget) =>
        connectResult(target),
      ),
      disconnect: vi.fn(),
      callActionForTarget: vi.fn(),
      onHostStorageWait: vi.fn(() => () => {}),
      onHostUpdatingChange: vi.fn(() => () => {}),
      onEntryConnected: vi.fn(() => () => {}),
      onDialFailed: vi.fn(() => () => {}),
      onEntryEvicted: vi.fn(() => () => {}),
      ...poolConnectStateStubs(),
    } as unknown as RemoteConnectionPool;

    const service = new RemoteConnectionService(registry, pool, {}, pairedStoreStub());
    service.startAutoconnect();
    await Promise.resolve();
    service.stopAutoconnect();

    expect(pool.connect).not.toHaveBeenCalled();
    await expect(
      service.callAction(persistedTarget.id, "project-1", {
        domain: "file",
        action: "read",
      }),
    ).rejects.toThrow(/manually disconnected/i);

    await expect(
      service.connect(persistedTarget.id, { explicit: true }),
    ).resolves.toMatchObject({ target: { manuallyDisconnectedAt: null } });
    expect(registry.update).toHaveBeenCalledWith(persistedTarget.id, {
      autoConnect: true,
      manuallyDisconnectedAt: null,
    });
    expect(pool.connect).toHaveBeenCalledTimes(1);
  });

  it("keeps the persisted manual disconnect marker when explicit reconnect fails", async () => {
    let persistedTarget: RemoteRuntimeTarget = {
      ...target("previously-connected", 1_700_000_000),
      manuallyDisconnectedAt: 1_700_000_100,
    };
    const registry = {
      list: vi.fn(() => [persistedTarget]),
      get: vi.fn((id: string) =>
        id === persistedTarget.id ? persistedTarget : null,
      ),
      update: vi.fn((_id: string, patch: Partial<RemoteRuntimeTarget>) => {
        persistedTarget = { ...persistedTarget, ...patch };
        return persistedTarget;
      }),
    } as unknown as RemoteTargetRegistry;
    const pool = {
      connect: vi.fn(async () => {
        throw new Error("Remote ADE service connection failed.");
      }),
      disconnect: vi.fn(),
      onHostStorageWait: vi.fn(() => () => {}),
      onHostUpdatingChange: vi.fn(() => () => {}),
      onEntryConnected: vi.fn(() => () => {}),
      onDialFailed: vi.fn(() => () => {}),
      onEntryEvicted: vi.fn(() => () => {}),
      ...poolConnectStateStubs(),
    } as unknown as RemoteConnectionPool;

    const service = new RemoteConnectionService(registry, pool, {}, pairedStoreStub());

    await expect(
      service.connect(persistedTarget.id, { explicit: true }),
    ).rejects.toThrow(/connection failed/i);

    expect(persistedTarget.manuallyDisconnectedAt).toBe(1_700_000_100);
    expect(registry.update).not.toHaveBeenCalledWith(persistedTarget.id, {
      autoConnect: true,
      manuallyDisconnectedAt: null,
    });
    service.startAutoconnect();
    await Promise.resolve();
    service.stopAutoconnect();
    expect(pool.connect).toHaveBeenCalledTimes(1);
  });

  it("allows overlapping connect callers to share a successful pending connection", async () => {
    const previouslyConnected = target("previously-connected", 1_700_000_000);
    const registry = {
      list: vi.fn(() => [previouslyConnected]),
      get: vi.fn((id: string) =>
        id === previouslyConnected.id ? previouslyConnected : null,
      ),
    } as unknown as RemoteTargetRegistry;
    let resolveConnect!: (result: RemoteRuntimeConnectResult) => void;
    const connectPromise = new Promise<RemoteRuntimeConnectResult>((resolve) => {
      resolveConnect = resolve;
    });
    const pool = {
      connect: vi.fn(() => connectPromise),
      disconnect: vi.fn(),
      onHostStorageWait: vi.fn(() => () => {}),
      onHostUpdatingChange: vi.fn(() => () => {}),
      onEntryConnected: vi.fn(() => () => {}),
      onDialFailed: vi.fn(() => () => {}),
      onEntryEvicted: vi.fn(() => () => {}),
      ...poolConnectStateStubs(),
    } as unknown as RemoteConnectionPool;

    const service = new RemoteConnectionService(registry, pool, {}, pairedStoreStub());
    const implicitConnect = service.connect(previouslyConnected.id);
    const explicitConnect = service.connect(previouslyConnected.id, {
      explicit: true,
    });
    await Promise.resolve();
    resolveConnect(connectResult(previouslyConnected));

    await expect(
      Promise.all([implicitConnect, explicitConnect]),
    ).resolves.toHaveLength(2);
    expect(service.snapshot().connections[0]).toMatchObject({
      state: "connected",
      lastError: null,
    });
    expect(service.snapshot().connectedCount).toBe(1);
  });

  it.each([
    ["a failed connection", "Remote ADE service connection failed."],
    [
      "a normalized SSH handshake failure",
      "SSH server at studio.local:22 closed the connection before ADE could finish the SSH handshake.",
    ],
  ])("waits out the backoff after %s, then retries for good", async (_label, message) => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(1_800_000_000_000);
      const previouslyConnected = target("previously-connected", 1_700_000_000);
      const registry = {
        list: vi.fn(() => [previouslyConnected]),
        get: vi.fn((id: string) =>
          id === previouslyConnected.id ? previouslyConnected : null,
        ),
      } as unknown as RemoteTargetRegistry;
      let failConnect = true;
      const pool = {
        connect: vi.fn(async (target: RemoteRuntimeTarget) => {
          if (failConnect) throw new Error(message);
          return connectResult(target);
        }),
        disconnect: vi.fn(),
        callActionForTarget: vi.fn(),
        onHostStorageWait: vi.fn(() => () => {}),
        onHostUpdatingChange: vi.fn(() => () => {}),
        onEntryConnected: vi.fn(() => () => {}),
        onDialFailed: vi.fn(() => () => {}),
        onEntryEvicted: vi.fn(() => () => {}),
        ...poolConnectStateStubs(),
      } as unknown as RemoteConnectionPool;

      const service = new RemoteConnectionService(registry, pool, {}, pairedStoreStub());
      for (let attempt = 1; attempt <= 10; attempt += 1) {
        await expect(service.connect(previouslyConnected.id)).rejects.toThrow(message);
        expect(pool.connect).toHaveBeenCalledTimes(attempt);
        // Inside the wait an implicit attempt is refused without dialing, and
        // the status keeps the real failure.
        await expect(service.connect(previouslyConnected.id)).rejects.toThrow(
          /failed recently/i,
        );
        expect(pool.connect).toHaveBeenCalledTimes(attempt);
        expect(service.snapshot().connections[0]?.lastError).toBe(message);
        vi.setSystemTime(Date.now() + automaticReconnectBackoffMs(attempt));
      }

      // Explicit Connect never waits.
      await expect(service.connect(previouslyConnected.id)).rejects.toThrow(message);
      await expect(
        service.connect(previouslyConnected.id, { explicit: true }),
      ).rejects.toThrow(message);
      expect(pool.connect).toHaveBeenCalledTimes(12);
      failConnect = false;
      await expect(
        service.connect(previouslyConnected.id, { explicit: true }),
      ).resolves.toMatchObject({ target: previouslyConnected });
      expect(service.snapshot().connections[0]?.lastError).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("uses bounded exponential backoff for automatic reconnect attempts", () => {
    expect(automaticReconnectBackoffMs(1)).toBe(10_000);
    expect(automaticReconnectBackoffMs(2)).toBe(20_000);
    expect(automaticReconnectBackoffMs(3)).toBe(40_000);
    expect(automaticReconnectBackoffMs(10)).toBe(2 * 60_000);
    expect(automaticReconnectBackoffMs(100)).toBe(2 * 60_000);
  });

  it("does not change the backoff state on pool backoff throttle errors", async () => {
    const previouslyConnected = target("previously-connected", 1_700_000_000);
    const registry = {
      list: vi.fn(() => [previouslyConnected]),
      get: vi.fn((id: string) =>
        id === previouslyConnected.id ? previouslyConnected : null,
      ),
    } as unknown as RemoteTargetRegistry;
    const pool = {
      connect: vi.fn(async () => {
        throw new RemoteConnectBackoffError("ssh reset", Date.now() + 3_000);
      }),
      disconnect: vi.fn(),
      onHostStorageWait: vi.fn(() => () => {}),
      onHostUpdatingChange: vi.fn(() => () => {}),
      onEntryConnected: vi.fn(() => () => {}),
      onDialFailed: vi.fn(() => () => {}),
      onEntryEvicted: vi.fn(() => () => {}),
      ...poolConnectStateStubs(),
    } as unknown as RemoteConnectionPool;

    const service = new RemoteConnectionService(registry, pool, {}, pairedStoreStub());
    for (let attempt = 0; attempt < 10; attempt += 1) {
      await expect(service.connect(previouslyConnected.id)).rejects.toThrow(
        /Retrying in 3s/i,
      );
    }

    expect(service.snapshot().connections[0]?.lastError).toMatch(
      /Retrying in 3s/i,
    );
    await expect(service.connect(previouslyConnected.id)).rejects.toThrow(
      /Retrying in 3s/i,
    );
    expect(pool.connect).toHaveBeenCalledTimes(11);
  });

  it("does not change the backoff state when relay needs sign-in", async () => {
    const previouslyConnected = target("previously-connected", 1_700_000_000);
    const registry = {
      list: vi.fn(() => [previouslyConnected]),
      get: vi.fn((id: string) =>
        id === previouslyConnected.id ? previouslyConnected : null,
      ),
    } as unknown as RemoteTargetRegistry;
    const pool = {
      connect: vi.fn(async () => {
        throw new PairedRuntimeRelayAuthRequiredError();
      }),
      disconnect: vi.fn(),
      onHostStorageWait: vi.fn(() => () => {}),
      onHostUpdatingChange: vi.fn(() => () => {}),
      onEntryConnected: vi.fn(() => () => {}),
      onDialFailed: vi.fn(() => () => {}),
      onEntryEvicted: vi.fn(() => () => {}),
      ...poolConnectStateStubs(),
    } as unknown as RemoteConnectionPool;

    const service = new RemoteConnectionService(registry, pool, {}, pairedStoreStub());
    for (let attempt = 0; attempt < 11; attempt += 1) {
      await expect(service.connect(previouslyConnected.id)).rejects.toBeInstanceOf(
        PairedRuntimeRelayAuthRequiredError,
      );
    }

    expect(pool.connect).toHaveBeenCalledTimes(11);
    expect(service.snapshot().connections[0]?.lastErrorInfo).toMatchObject({
      kind: "auth_required",
    });
    expect(service.snapshot().connections[0]?.lastError).not.toMatch(
      /stopped automatic reconnecting/i,
    );
  });

  it("keeps the connection healthy and leaves backoff state unchanged on ordinary remote action errors", async () => {
    const previouslyConnected = target("previously-connected", 1_700_000_000);
    const registry = {
      list: vi.fn(() => [previouslyConnected]),
      get: vi.fn((id: string) =>
        id === previouslyConnected.id ? previouslyConnected : null,
      ),
    } as unknown as RemoteTargetRegistry;
    let succeed = true;
    const pool = {
      connect: vi.fn(async (target: RemoteRuntimeTarget) =>
        connectResult(target),
      ),
      disconnect: vi.fn(),
      callActionForTarget: vi.fn(async () => {
        if (succeed) {
          return { domain: "file", action: "read", result: { ok: true }, statusHints: {} };
        }
        throw new Error("Action 'pr.futureAction' is not callable.");
      }),
      onHostStorageWait: vi.fn(() => () => {}),
      onHostUpdatingChange: vi.fn(() => () => {}),
      onEntryConnected: vi.fn(() => () => {}),
      onDialFailed: vi.fn(() => () => {}),
      onEntryEvicted: vi.fn(() => () => {}),
      ...poolConnectStateStubs(),
    } as unknown as RemoteConnectionPool;

    const service = new RemoteConnectionService(registry, pool, {}, pairedStoreStub());
    // Establish a healthy connection via a successful call.
    await service.callAction(previouslyConnected.id, "project-1", {
      domain: "file",
      action: "read",
    });
    expect(service.snapshot().connections[0]?.state).toBe("connected");

    succeed = false;
    for (let attempt = 0; attempt < 10; attempt += 1) {
      await expect(
        service.callAction(previouslyConnected.id, "project-1", {
          domain: "pr",
          action: "futureAction",
        }),
      ).rejects.toThrow(/not callable/i);
    }

    // An application-level error came back over a live channel — the host is
    // reachable, so the connection must stay connected (no "unreachable" toast,
    // no reconnect loop) and the automatic reconnect backoff state is untouched.
    expect(pool.callActionForTarget).toHaveBeenCalledTimes(11);
    expect(service.snapshot().connections[0]?.state).toBe("connected");
    expect(service.snapshot().connections[0]?.lastError).toBeNull();
  });

  it("keeps the connection healthy when one remote request times out", async () => {
    const previouslyConnected = target("previously-connected", 1_700_000_000);
    const registry = {
      list: vi.fn(() => [previouslyConnected]),
      get: vi.fn((id: string) =>
        id === previouslyConnected.id ? previouslyConnected : null,
      ),
    } as unknown as RemoteTargetRegistry;
    let succeed = true;
    const pool = {
      connect: vi.fn(async (target: RemoteRuntimeTarget) =>
        connectResult(target),
      ),
      disconnect: vi.fn(),
      callActionForTarget: vi.fn(async () => {
        if (succeed) {
          return { domain: "file", action: "read", result: { ok: true }, statusHints: {} };
        }
        throw new Error(
          "Remote ADE service timed out waiting for method ade/actions/call (25000ms).",
        );
      }),
      onHostStorageWait: vi.fn(() => () => {}),
      onHostUpdatingChange: vi.fn(() => () => {}),
      onEntryConnected: vi.fn(() => () => {}),
      onDialFailed: vi.fn(() => () => {}),
      onEntryEvicted: vi.fn(() => () => {}),
      ...poolConnectStateStubs(),
    } as unknown as RemoteConnectionPool;

    const service = new RemoteConnectionService(registry, pool, {}, pairedStoreStub());
    await service.callAction(previouslyConnected.id, "project-1", {
      domain: "file",
      action: "read",
    });

    succeed = false;
    await expect(
      service.callAction(previouslyConnected.id, "project-1", {
        domain: "file",
        action: "read",
      }),
    ).rejects.toThrow(/timed out waiting for method ade\/actions\/call/i);

    expect(service.snapshot().connections[0]?.state).toBe("connected");
    expect(service.snapshot().connections[0]?.lastError).toBeNull();
  });

  it("rests a sleeping cloud computer quietly, sends it no read, and wakes it for a write", async () => {
    const computer = target("cloud-computer", 1_700_000_000);
    const registry = {
      list: vi.fn(() => [computer]),
      get: vi.fn((id: string) => (id === computer.id ? computer : null)),
    } as unknown as RemoteTargetRegistry;
    let frozen = false;
    // Up per the provider, but ADE there does not answer yet: one dial fails.
    let starting = false;
    const notUpYet = () => new PairedRuntimeTransportUnavailableError("Can't reach cloud-computer — it may be asleep or ADE may be stopped there.");
    // The next write goes out but its answer is lost; the wake after it
    // answers `retryWake`, and the computer then never comes back (`down`).
    let loseNextReply: WokeForUse | null = null;
    let retryWake: WokeForUse | null = null;
    let down = false;
    const pool = {
      connect: vi.fn(async (target: RemoteRuntimeTarget) => {
        if (down) throw notUpYet();
        if (starting) {
          starting = false;
          throw notUpYet();
        }
        return connectResult(target);
      }),
      disconnect: vi.fn(),
      callActionForTarget: vi.fn(async (_target: RemoteRuntimeTarget, _projectId: string, request: { domain: string; action: string }) => {
        if (frozen) throw new Error("Remote ADE service timed out waiting for method ade/actions/call (25000ms).");
        if (starting) throw notUpYet();
        if (loseNextReply !== null) {
          retryWake = loseNextReply;
          loseNextReply = null;
          down = true;
          throw new RemoteActionOutcomeUnknownError(false);
        }
        return { domain: request.domain, action: request.action, result: { ok: true }, statusHints: {} };
      }),
      onHostStorageWait: vi.fn(() => () => {}),
      onHostUpdatingChange: vi.fn(() => () => {}),
      onEntryConnected: vi.fn(() => () => {}),
      onDialFailed: vi.fn(() => () => {}),
      onEntryEvicted: vi.fn(() => () => {}),
      ...poolConnectStateStubs(),
    } as unknown as RemoteConnectionPool;
    let asleep = false;
    const asleepForUse = vi.fn(() => Promise.resolve(asleep));
    let wokenElsewhere = false;
    const wakeForUse = vi.fn(async (): Promise<WokeForUse> => {
      if (retryWake !== null) {
        const woke = retryWake;
        retryWake = null;
        return woke;
      }
      if (wokenElsewhere) return false;
      frozen = false;
      return true;
    });
    const service = new RemoteConnectionService(registry, pool, { asleepForUse, wakeForUse }, pairedStoreStub());
    const read = () => service.callAction(computer.id, "project-1", { domain: "lane", action: "list" });
    // Opening one of its projects is a person reading: that connect never asks for a wake.
    await service.connect(computer.id, { explicit: true, wake: false });
    expect(wakeForUse).not.toHaveBeenCalled();
    await read();

    // Awake and slow: one timed-out read leaves the connection as it was.
    frozen = true;
    await expect(read()).rejects.toThrow(/timed out/i);
    await vi.waitFor(() => expect(asleepForUse).toHaveBeenCalledTimes(1));
    await Promise.resolve();
    expect(service.snapshot().connections[0]?.state).toBe("connected");

    // Asleep: not an error, the link closes, and the next read never leaves this app.
    asleep = true;
    await expect(read()).rejects.toThrow(/timed out/i);
    await vi.waitFor(() => expect(service.snapshot().connections[0]?.state).toBe("idle"));
    expect(service.snapshot().connections[0]?.lastError).toBeNull();
    expect(pool.disconnect).toHaveBeenCalledWith(computer.id);
    const sent = vi.mocked(pool.callActionForTarget).mock.calls.length;
    await expect(read()).rejects.toThrow(/asleep/i);
    // Nor do the writes a composer or Settings sends on its own while a person types or looks.
    for (const [domain, action] of [["chat", "warmupModel"], ["chat", "prewarmDraft"], ["ai", "acpProviderDiagnostics"]] as const) {
      await expect(service.callAction(computer.id, "project-1", { domain, action })).rejects.toThrow(/asleep/i);
    }
    expect(vi.mocked(pool.callActionForTarget).mock.calls.length).toBe(sent);
    expect(wakeForUse).not.toHaveBeenCalled();

    // A person's write (from a window, `wakeCause: "user"`) wakes it and goes through.
    await service.callAction(computer.id, "project-1", { domain: "lane", action: "create" }, { wakeCause: "user" });
    expect(wakeForUse).toHaveBeenCalledTimes(1);
    expect(wakeForUse).toHaveBeenLastCalledWith(computer, { notConnected: true });
    expect(service.snapshot().connections[0]?.state).toBe("connected");
    await read();

    // Pricing v3: a person's message from this window (a new chat's first one
    // too) wakes it with that message as its ad proof; a send with no window
    // origin (an agent's, a CLI's) wakes it with none, and its start is logged
    // as a machine call, not a person's act.
    const sleepAgain = async () => {
      frozen = true;
      await expect(read()).rejects.toThrow(/timed out/i);
      await vi.waitFor(() => expect(service.snapshot().connections[0]?.state).toBe("idle"));
    };
    const message = { text: "hi", clientSendId: "send-1" };
    await sleepAgain();
    await service.callAction(computer.id, "project-1", {
      domain: "chat",
      action: "createSessionAndSend",
      args: { create: { sessionId: "chat-1" }, message, inputOrigin: { clientId: "window-1" } },
    });
    expect(wakeForUse).toHaveBeenLastCalledWith(computer, { adProof: { chatId: "chat-1", messageId: "send-1" }, notConnected: true });
    await sleepAgain();
    await service.callAction(computer.id, "project-1", { domain: "chat", action: "sendMessage", args: { sessionId: "chat-1", ...message, inputOrigin: { clientId: "window-1" } } });
    expect(wakeForUse).toHaveBeenLastCalledWith(computer, { adProof: { chatId: "chat-1", messageId: "send-1" }, notConnected: true });
    await sleepAgain();
    await service.callAction(computer.id, "project-1", { domain: "chat", action: "sendMessage", args: { sessionId: "chat-1", ...message } });
    expect(wakeForUse).toHaveBeenLastCalledWith(computer, { cause: "machine_call", notConnected: true });
    expect(wakeForUse).toHaveBeenCalledTimes(4);

    // Asleep again, then woken by another device: the write still goes through.
    frozen = true;
    await expect(read()).rejects.toThrow(/timed out/i);
    await vi.waitFor(() => expect(service.snapshot().connections[0]?.state).toBe("idle"));
    frozen = false;
    asleep = false;
    wokenElsewhere = true;
    await service.callAction(computer.id, "project-1", { domain: "lane", action: "create" });
    expect(service.snapshot().connections[0]?.state).toBe("connected");

    // Asleep again, then woken elsewhere and still starting: the write waits
    // for its link, as after its own wake, instead of failing on the first dial.
    asleep = true;
    frozen = true;
    await expect(read()).rejects.toThrow(/timed out/i);
    await vi.waitFor(() => expect(service.snapshot().connections[0]?.state).toBe("idle"));
    frozen = false;
    asleep = false;
    starting = true;
    vi.useFakeTimers();
    try {
      const settle = service.callAction(computer.id, "project-1", { domain: "session", action: "settleSession" });
      await vi.advanceTimersByTimeAsync(5_000);
      await expect(settle).resolves.toMatchObject({ action: "settleSession" });
    } finally {
      vi.useRealTimers();
    }
    expect(service.snapshot().connections[0]?.state).toBe("connected");

    // A write goes out and its answer is lost, so it may have run. The wake
    // after it works, but the reconnect runs out of time (a Linux computer's
    // wait, then a Mac's): the answer stays "outcome unknown", never "nothing
    // was run", and the write is not sent a second time.
    vi.useFakeTimers();
    try {
      for (const woke of [true, { mac: true }] as const) {
        loseNextReply = woke;
        const sent = vi.mocked(pool.callActionForTarget).mock.calls.length;
        const write = service.callAction(computer.id, "project-1", { domain: "lane", action: "create" }, { wakeCause: "user" });
        const settled = expect(write).rejects.toMatchObject({ code: "REMOTE_ACTION_OUTCOME_UNKNOWN", reconnected: false });
        await vi.advanceTimersByTimeAsync(7 * 60_000);
        await settled;
        expect(retryWake).toBeNull();
        expect(vi.mocked(pool.callActionForTarget).mock.calls.length).toBe(sent + 1);
        // Back up, and past the reconnect backoff that failure set.
        down = false;
        await vi.advanceTimersByTimeAsync(2 * 60_000);
      }
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([
    ["waits until the server refuses the sleep and the link comes back, then goes out once", "refused"],
    ["waits until the computer sleeps and the wake for use starts it, then goes out once", "slept"],
    ["fails at once when the machine is not a cloud computer", "not_cloud"],
  ] as const)("a person's write to a computer that stops answering as a cloud computer in its idle sleep's freeze does: %s", async (_name, ending) => {
    // The freeze pauses the brain's relay link while the provider still reads the computer running.
    const computer = target("cloud-computer", 1_700_000_000);
    const registry = {
      list: vi.fn(() => [computer]),
      get: vi.fn((id: string) => (id === computer.id ? computer : null)),
    } as unknown as RemoteTargetRegistry;
    let frozen = false;
    let woken = false;
    const unreachable = () => new PairedRuntimeTransportUnavailableError("Can't reach cloud-computer — it may be asleep or ADE may be stopped there.");
    const delivered: string[] = [];
    const pool = {
      connect: vi.fn(async (target: RemoteRuntimeTarget) => {
        if (frozen) throw unreachable();
        return connectResult(target);
      }),
      disconnect: vi.fn(),
      callActionForTarget: vi.fn(async (_target: RemoteRuntimeTarget, _projectId: string, request: { domain: string; action: string }) => {
        if (frozen) throw unreachable();
        delivered.push(`${request.domain}.${request.action}`);
        return { domain: request.domain, action: request.action, result: { ok: true }, statusHints: {} };
      }),
      onHostStorageWait: vi.fn(() => () => {}),
      onHostUpdatingChange: vi.fn(() => () => {}),
      onEntryConnected: vi.fn(() => () => {}),
      onDialFailed: vi.fn(() => () => {}),
      onEntryEvicted: vi.fn(() => () => {}),
      ...poolConnectStateStubs(),
    } as unknown as RemoteConnectionPool;
    const wakeForUse = vi.fn(async () => {
      if (!woken) return false;
      woken = false;
      frozen = false;
      return true;
    });
    const service = new RemoteConnectionService(registry, pool, {
      asleepForUse: () => Promise.resolve(ending === "not_cloud" ? null : false),
      wakeForUse,
    }, pairedStoreStub());
    await service.connect(computer.id, { explicit: true, wake: false });
    frozen = true;
    vi.useFakeTimers();
    try {
      const write = service.callAction(computer.id, "project-1", { domain: "lane", action: "create" });
      const settled = write.then(() => "sent", (error: unknown) => (error instanceof Error ? error.message : String(error)));
      if (ending === "not_cloud") {
        await vi.advanceTimersByTimeAsync(0);
        await expect(settled).resolves.toMatch(/Can't reach/);
        expect(delivered).toEqual([]);
        return;
      }
      // Half a minute frozen: the write waits, nothing is sent and nothing fails.
      await vi.advanceTimersByTimeAsync(30_000);
      expect(delivered).toEqual([]);
      if (ending === "refused") frozen = false;
      else woken = true;
      await vi.advanceTimersByTimeAsync(10_000);
      await expect(settled).resolves.toBe("sent");
      expect(delivered).toEqual(["lane.create"]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("sends a call from a saved chat's pin to the project the machine lists", async () => {
    // A saved chat can name its project by an id the machine never routed by.
    const listed = { projectId: "project_registry", rootPath: "/home/node/Projects/ade", displayName: "ade" };
    const other = { projectId: "project_other", rootPath: "/home/node/Projects/other", displayName: "other" };
    const send = { domain: "lane", action: "create" };
    const start = (woken: boolean) => {
      const computer = target("cloud-computer", 1_700_000_000);
      const registry = {
        list: vi.fn(() => [computer]),
        get: vi.fn((id: string) => (id === computer.id ? computer : null)),
      } as unknown as RemoteTargetRegistry;
      const pool = {
        connect: vi.fn(async (target: RemoteRuntimeTarget) => ({ ...connectResult(target), projects: [other, listed] })),
        disconnect: vi.fn(),
        projectsForTarget: vi.fn(async () => [other, listed]),
        callActionForTarget: vi.fn(async (_target: RemoteRuntimeTarget, _projectId: string, request: { domain: string; action: string }) =>
          ({ domain: request.domain, action: request.action, result: { ok: true }, statusHints: {} })),
        onHostStorageWait: vi.fn(() => () => {}),
        onHostUpdatingChange: vi.fn(() => () => {}),
        onEntryConnected: vi.fn(() => () => {}),
        onDialFailed: vi.fn(() => () => {}),
        onEntryEvicted: vi.fn(() => () => {}),
        ...poolConnectStateStubs(),
      } as unknown as RemoteConnectionPool;
      const service = new RemoteConnectionService(registry, pool, {
        asleepForUse: () => Promise.resolve(false),
        wakeForUse: async () => woken,
      }, pairedStoreStub());
      const sentTo = () => vi.mocked(pool.callActionForTarget).mock.calls.map((call) => call[1]);
      return { computer, pool, service, sentTo };
    };

    // The send wakes the computer: the woken computer's own list finds the folder.
    const asleep = start(true);
    await asleep.service.callAction(asleep.computer.id, "database-id", send, { projectRootPath: "/home/node/Projects/ade/" });
    expect(asleep.sentTo()).toEqual(["project_registry"]);
    expect(asleep.pool.projectsForTarget).not.toHaveBeenCalled();
    expect(asleep.service.snapshot().connections[0]?.projects).toEqual([other, listed]);

    // Awake, but this app holds no list for it yet: it is asked first, one time.
    const awake = start(false);
    await awake.service.callAction(awake.computer.id, "database-id", send, { projectRootPath: "/home/node/Projects/ade" });
    await awake.service.callAction(awake.computer.id, "database-id", send, { projectRootPath: "/home/node/Projects/ade" });
    expect(awake.sentTo()).toEqual(["project_registry", "project_registry"]);
    expect(awake.pool.projectsForTarget).toHaveBeenCalledTimes(1);

    // An id the machine lists wins over the folder; no match and no folder go as asked.
    await awake.service.callAction(awake.computer.id, "project_other", send, { projectRootPath: "/home/node/Projects/ade" });
    await awake.service.callAction(awake.computer.id, "database-id", send, { projectRootPath: "/home/node/Projects/gone" });
    await awake.service.callAction(awake.computer.id, "database-id", send);
    expect(awake.sentTo().slice(2)).toEqual(["project_other", "database-id", "database-id"]);
  });

  it("rests a cloud computer whose link drops before its status says asleep, and stops the redials", async () => {
    const computer = target("cloud-computer", 1_700_000_000);
    const registry = {
      list: vi.fn(() => [computer]),
      get: vi.fn((id: string) => (id === computer.id ? computer : null)),
    } as unknown as RemoteTargetRegistry;
    let evicted: ((targetId: string, error: Error) => void) | null = null;
    let reachable = true;
    const closed = () => new Error("Remote ADE service connection closed.");
    const pool = {
      connect: vi.fn(async (target: RemoteRuntimeTarget) => {
        if (!reachable) throw closed();
        return connectResult(target);
      }),
      disconnect: vi.fn(),
      onHostStorageWait: vi.fn(() => () => {}),
      onHostUpdatingChange: vi.fn(() => () => {}),
      onEntryConnected: vi.fn(() => () => {}),
      onDialFailed: vi.fn(() => () => {}),
      onEntryEvicted: vi.fn((listener: (targetId: string, error: Error) => void) => {
        evicted = listener;
        return () => {};
      }),
      ...poolConnectStateStubs(),
    } as unknown as RemoteConnectionPool;
    let asleep = false;
    const asleepForUse = vi.fn(() => Promise.resolve(asleep));
    const service = new RemoteConnectionService(registry, pool, { asleepForUse }, pairedStoreStub());
    await service.connect(computer.id, { explicit: true });
    vi.useFakeTimers();
    try {
      // The link closes while the provider still says "running": an error, with redials.
      reachable = false;
      evicted!(computer.id, closed());
      await vi.advanceTimersByTimeAsync(5_000);
      expect(asleepForUse).toHaveBeenCalled();
      expect(service.snapshot().connections[0]?.state).toBe("error");

      // The status catches up: the error goes, and nothing dials the computer again.
      asleep = true;
      await vi.advanceTimersByTimeAsync(3 * 60_000);
      expect(service.snapshot().connections[0]?.state).toBe("idle");
      expect(service.snapshot().connections[0]?.lastError).toBeNull();
      const dials = vi.mocked(pool.connect).mock.calls.length;
      await vi.advanceTimersByTimeAsync(4 * 60_000);
      expect(vi.mocked(pool.connect).mock.calls.length).toBe(dials);
      expect(service.snapshot().connections[0]?.state).toBe("idle");
    } finally {
      vi.useRealTimers();
      service.stopHostReturnWatches();
    }
  });

  it("shows a machine whose round trips are long in slow-connection mode, until the person turns it off", async () => {
    let saved = target("far-machine", 1_700_000_000);
    const registry = {
      list: vi.fn(() => [saved]),
      get: vi.fn((id: string) => (id === saved.id ? saved : null)),
      update: vi.fn((_id: string, patch: Partial<RemoteRuntimeTarget>) => {
        saved = { ...saved, ...patch };
        return saved;
      }),
    } as unknown as RemoteTargetRegistry;
    let pingMs = 700;
    const pool = {
      ...poolConnectStateStubs(),
      connect: vi.fn(async (t: RemoteRuntimeTarget) => connectResult(t)),
      disconnect: vi.fn(),
      // The round trip is the time the ping takes.
      pingOpenLink: vi.fn(async () => {
        vi.setSystemTime(Date.now() + pingMs);
        return { pong: true };
      }),
      connectionTraffic: vi.fn(() => null),
      onHostStorageWait: vi.fn(() => () => {}),
      onHostUpdatingChange: vi.fn(() => () => {}),
      onEntryConnected: vi.fn(() => () => {}),
      onDialFailed: vi.fn(() => () => {}),
      onEntryEvicted: vi.fn(() => () => {}),
    } as unknown as RemoteConnectionPool;
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const service = new RemoteConnectionService(registry, pool, { pingTimeoutMs: 5_000 }, pairedStoreStub());
      await service.connect(saved.id, { explicit: true });
      const probe = async () => {
        const calls = vi.mocked(pool.pingOpenLink).mock.calls.length;
        service.probeSavedConnections();
        await vi.waitFor(() => expect(vi.mocked(pool.pingOpenLink).mock.calls.length).toBe(calls + 1));
        await new Promise((resolve) => setImmediate(resolve));
      };
      const slowLink = () => service.snapshot().connections[0]?.slowLink;

      await probe();
      expect(slowLink()?.active ?? false).toBe(false);
      await probe();
      expect(slowLink()).toEqual({ active: true, reason: "latency", rttMs: 700, far: true });
      // The desktop tells the machine what it measured.
      expect(vi.mocked(pool.pingOpenLink).mock.calls[1]?.[1]).toMatchObject({ link: { rttP50Ms: 700 } });

      service.setSlowLinkMode(saved.id, "off");
      expect(slowLink()?.active).toBe(false);
      service.setSlowLinkMode(saved.id, "auto");
      expect(slowLink()?.active).toBe(true);

      // A good link again: it stays on until five good round trips in a row.
      pingMs = 30;
      for (let i = 0; i < 4; i += 1) await probe();
      expect(slowLink()?.active).toBe(true);
      await probe();
      expect(slowLink()?.active).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  // The maintenance ping decides when a link that went silent (the other
  // machine asleep, a Wi-Fi switch) is down: only when two pings in a row get
  // nothing back and nothing else arrived meanwhile. One slow round trip, or a
  // busy link whose ping waits behind other bytes, keeps the connection.
  const pingTimeout = () => new Error("Remote ADE service timed out waiting for method ping (5000ms).");
  // `joined`: a call waiting on the link already has its check out and found
  // the link down. The maintenance sends no ping of its own and leaves the
  // drop to that check (it closes the connection; the eviction listener takes it).
  it.each([
    { name: "a ping that times out, then one that answers", replies: ["timeout", "pong"], traffic: false, down: false, joined: false },
    { name: "two timed-out pings on a link still receiving other bytes", replies: ["timeout", "timeout"], traffic: true, down: false, joined: false },
    { name: "two timed-out pings on a silent link", replies: ["timeout", "timeout"], traffic: false, down: true, joined: false },
    { name: "a waiting call's check already out on a silent link", replies: [], traffic: false, down: false, joined: true },
  ])("maintenance ping: $name", async ({ replies, traffic, down, joined }) => {
    const previouslyConnected = target("previously-connected", 1_700_000_000);
    const registry = {
      list: vi.fn(() => [previouslyConnected]),
      get: vi.fn((id: string) =>
        id === previouslyConnected.id ? previouslyConnected : null,
      ),
    } as unknown as RemoteTargetRegistry;
    let calls = 0;
    const pool = {
      ...poolConnectStateStubs(),
      connect: vi.fn(async (target: RemoteRuntimeTarget) =>
        connectResult(target),
      ),
      disconnect: vi.fn(),
      pingOpenLink: vi.fn(async () => {
        const reply = replies[calls] ?? "timeout";
        calls += 1;
        if (reply === "timeout") throw pingTimeout();
        return { pong: true };
      }),
      // A busy link: something arrived after the first ping went out.
      lastInboundAt: vi.fn(() => (traffic && calls > 0 ? Date.now() : null)),
      // The pool's one check per link: the maintenance's own runs, or one already out.
      shareLinkCheck: vi.fn((_targetId: string, start: () => Promise<unknown>) => (joined
        ? { check: Promise.resolve({ alive: false, error: new RemoteLinkSilentError(14_000), pings: 2 }), started: false }
        : { check: start(), started: true })),
      onHostStorageWait: vi.fn(() => () => {}),
      onHostUpdatingChange: vi.fn(() => () => {}),
      onEntryConnected: vi.fn(() => () => {}),
      onDialFailed: vi.fn(() => () => {}),
      onEntryEvicted: vi.fn(() => () => {}),
    } as unknown as RemoteConnectionPool;

    const service = new RemoteConnectionService(registry, pool, {
      pingTimeoutMs: 5_000,
    }, pairedStoreStub());
    await service.connect(previouslyConnected.id, { explicit: true });

    service.probeSavedConnections();
    if (joined) {
      await vi.waitFor(() => expect(pool.shareLinkCheck).toHaveBeenCalled());
      await new Promise((resolve) => setImmediate(resolve));
      expect(pool.pingOpenLink).not.toHaveBeenCalled();
      expect(pool.disconnect).not.toHaveBeenCalled();
      service.stopHostReturnWatches();
      return;
    }
    await vi.waitFor(() => {
      expect(pool.pingOpenLink).toHaveBeenCalledWith(
        previouslyConnected.id,
        expect.any(Object),
        { timeoutMs: 5_000 },
      );
    });
    await vi.waitFor(() => expect(calls).toBeGreaterThanOrEqual(traffic ? 1 : 2));
    await new Promise((resolve) => setImmediate(resolve));

    if (down) {
      expect(pool.disconnect).toHaveBeenCalledWith(previouslyConnected.id);
      // Windows keep it for the reconnect hold while it redials.
      expect(typeof service.snapshot().connections[0]?.reconnectingSinceMs).toBe("number");
    } else {
      expect(pool.disconnect).not.toHaveBeenCalled();
      expect(service.snapshot().connections[0]?.state).toBe("connected");
      expect(service.snapshot().connections[0]?.lastError).toBeNull();
    }
    service.stopHostReturnWatches();
  });

  // The probe's ping shares the socket with every event pump. A host that
  // refused one oversized reply answered, so the probe must not disconnect it.
  it("keeps a machine connected when its latency probe hits an over-budget channel close", async () => {
    const previouslyConnected = target("previously-connected", 1_700_000_000);
    const registry = {
      list: vi.fn(() => [previouslyConnected]),
      get: vi.fn((id: string) =>
        id === previouslyConnected.id ? previouslyConnected : null,
      ),
    } as unknown as RemoteTargetRegistry;
    const pool = {
      ...poolConnectStateStubs(),
      connect: vi.fn(async (target: RemoteRuntimeTarget) =>
        connectResult(target),
      ),
      disconnect: vi.fn(),
      pingOpenLink: vi.fn(async () => {
        throw new Error(
          "Remote ADE service connection failed: Runtime RPC channel fell behind the sync connection.",
          { cause: new PairedRuntimeRpcOverBudgetError("Runtime RPC channel fell behind the sync connection.") },
        );
      }),
      onHostStorageWait: vi.fn(() => () => {}),
      onHostUpdatingChange: vi.fn(() => () => {}),
      onEntryConnected: vi.fn(() => () => {}),
      onDialFailed: vi.fn(() => () => {}),
      onEntryEvicted: vi.fn(() => () => {}),
    } as unknown as RemoteConnectionPool;

    const service = new RemoteConnectionService(registry, pool, {
      pingTimeoutMs: 5_000,
    }, pairedStoreStub());
    await service.connect(previouslyConnected.id, { explicit: true });

    service.probeSavedConnections();
    await vi.waitFor(() => {
      expect(pool.pingOpenLink).toHaveBeenCalledTimes(1);
    });
    await new Promise((resolve) => setImmediate(resolve));

    expect(pool.disconnect).not.toHaveBeenCalled();
    expect(service.snapshot().connections[0]?.state).toBe("connected");
    expect(service.snapshot().connections[0]?.lastError).toBeNull();
  });

  it("does not flag the remote unreachable when adding a project fails with a host-side error", async () => {
    const previouslyConnected = target("previously-connected", 1_700_000_000);
    const registry = {
      list: vi.fn(() => [previouslyConnected]),
      get: vi.fn((id: string) =>
        id === previouslyConnected.id ? previouslyConnected : null,
      ),
    } as unknown as RemoteTargetRegistry;
    const pool = {
      connect: vi.fn(async (target: RemoteRuntimeTarget) =>
        connectResult(target),
      ),
      disconnect: vi.fn(),
      addProjectForTarget: vi.fn(async () => {
        throw new Error(
          "no such function: crsql_internal_sync_bit [sql=delete from test_suites where project_id = ?]",
        );
      }),
      onHostStorageWait: vi.fn(() => () => {}),
      onHostUpdatingChange: vi.fn(() => () => {}),
      onEntryConnected: vi.fn(() => () => {}),
      onDialFailed: vi.fn(() => () => {}),
      onEntryEvicted: vi.fn(() => () => {}),
      ...poolConnectStateStubs(),
    } as unknown as RemoteConnectionPool;

    const service = new RemoteConnectionService(registry, pool, {}, pairedStoreStub());
    await service.connect(previouslyConnected.id, { explicit: true });
    expect(service.snapshot().connections[0]?.state).toBe("connected");

    await expect(
      service.addProject(previouslyConnected.id, "/repo/versic"),
    ).rejects.toThrow(/crsql_internal_sync_bit/i);

    expect(service.snapshot().connections[0]?.state).toBe("connected");
    expect(service.snapshot().connections[0]?.lastError).toBeNull();
  });

  it("flips to error when a remote call fails with a transport-level error", async () => {
    const previouslyConnected = target("previously-connected", 1_700_000_000);
    const registry = {
      list: vi.fn(() => [previouslyConnected]),
      get: vi.fn((id: string) =>
        id === previouslyConnected.id ? previouslyConnected : null,
      ),
    } as unknown as RemoteTargetRegistry;
    let succeed = true;
    const pool = {
      connect: vi.fn(async (target: RemoteRuntimeTarget) =>
        connectResult(target),
      ),
      disconnect: vi.fn(),
      callActionForTarget: vi.fn(async () => {
        if (succeed) {
          return { domain: "file", action: "read", result: { ok: true }, statusHints: {} };
        }
        throw new Error("remote ADE service connection closed");
      }),
      onHostStorageWait: vi.fn(() => () => {}),
      onHostUpdatingChange: vi.fn(() => () => {}),
      onEntryConnected: vi.fn(() => () => {}),
      onDialFailed: vi.fn(() => () => {}),
      onEntryEvicted: vi.fn(() => () => {}),
      ...poolConnectStateStubs(),
    } as unknown as RemoteConnectionPool;

    const service = new RemoteConnectionService(registry, pool, {}, pairedStoreStub());
    await service.callAction(previouslyConnected.id, "project-1", {
      domain: "file",
      action: "read",
    });

    succeed = false;
    await expect(
      service.callAction(previouslyConnected.id, "project-1", {
        domain: "file",
        action: "read",
      }),
    ).rejects.toThrow(/connection closed/i);
    expect(service.snapshot().connections[0]?.state).toBe("error");
    expect(service.snapshot().connections[0]?.lastError).toMatch(
      /connection closed/i,
    );
  });

  it("shares one host read between pumps that ask for the same event window at once", async () => {
    const previouslyConnected = target("previously-connected", 1_700_000_000);
    const registry = {
      list: vi.fn(() => [previouslyConnected]),
      get: vi.fn((id: string) =>
        id === previouslyConnected.id ? previouslyConnected : null,
      ),
    } as unknown as RemoteTargetRegistry;
    const pendingReads: Array<() => void> = [];
    const pool = {
      connect: vi.fn(async (target: RemoteRuntimeTarget) => connectResult(target)),
      disconnect: vi.fn(),
      streamEventsForTarget: vi.fn(async (_target: RemoteRuntimeTarget, _projectId: string, request: { cursor?: number }) => {
        await new Promise<void>((resolve) => pendingReads.push(resolve));
        return { events: [], nextCursor: request.cursor ?? 0, hasMore: false };
      }),
      onHostStorageWait: vi.fn(() => () => {}),
      onHostUpdatingChange: vi.fn(() => () => {}),
      onEntryConnected: vi.fn(() => () => {}),
      onDialFailed: vi.fn(() => () => {}),
      onEntryEvicted: vi.fn(() => () => {}),
      ...poolConnectStateStubs(),
    } as unknown as RemoteConnectionPool;
    const service = new RemoteConnectionService(registry, pool, {}, pairedStoreStub());
    await service.connect(previouslyConnected.id, { explicit: true });

    const first = service.streamEvents(previouslyConnected.id, "project-1", { cursor: 7, limit: 200 });
    const second = service.streamEvents(previouslyConnected.id, "project-1", { cursor: 7, limit: 200 });
    const otherCategory = service.streamEvents(previouslyConnected.id, "project-1", { cursor: 7, limit: 200, category: "pty" });
    await vi.waitFor(() => expect(pendingReads).toHaveLength(2));
    for (const resolve of pendingReads.splice(0)) resolve();
    await expect(Promise.all([first, second, otherCategory])).resolves.toHaveLength(3);
    expect(pool.streamEventsForTarget).toHaveBeenCalledTimes(2);

    // The shared read is gone once it settles; the next poll reads again.
    const later = service.streamEvents(previouslyConnected.id, "project-1", { cursor: 7, limit: 200 });
    await vi.waitFor(() => expect(pendingReads).toHaveLength(1));
    pendingReads.splice(0)[0]!();
    await later;
    expect(pool.streamEventsForTarget).toHaveBeenCalledTimes(3);
  });

  /**
   * About eight event pumps poll one host. When one reply passed the host's
   * send budget, the host closed that RPC channel, and each failed poll turned
   * the dot red while the next success turned it green again. The host was
   * alive the whole time.
   */
  it("keeps the connection green when the host closes one RPC channel for an oversized reply", async () => {
    const previouslyConnected = target("previously-connected", 1_700_000_000);
    const registry = {
      list: vi.fn(() => [previouslyConnected]),
      get: vi.fn((id: string) =>
        id === previouslyConnected.id ? previouslyConnected : null,
      ),
    } as unknown as RemoteTargetRegistry;
    let evicted: ((targetId: string, error: Error) => void) | null = null;
    const overBudget = () => new Error(
      "Remote ADE service connection failed: Runtime RPC channel fell behind the sync connection.",
      { cause: new PairedRuntimeRpcOverBudgetError("Runtime RPC channel fell behind the sync connection.") },
    );
    const pool = {
      connect: vi.fn(async (target: RemoteRuntimeTarget) =>
        connectResult(target),
      ),
      disconnect: vi.fn(),
      streamEventsForTarget: vi.fn(async () => {
        throw overBudget();
      }),
      onHostStorageWait: vi.fn(() => () => {}),
      onHostUpdatingChange: vi.fn(() => () => {}),
      onEntryConnected: vi.fn(() => () => {}),
      onDialFailed: vi.fn(() => () => {}),
      onEntryEvicted: vi.fn((listener: (targetId: string, error: Error) => void) => {
        evicted = listener;
        return () => {};
      }),
      ...poolConnectStateStubs(),
    } as unknown as RemoteConnectionPool;

    const service = new RemoteConnectionService(registry, pool, {}, pairedStoreStub());
    await service.connect(previouslyConnected.id, { explicit: true });

    evicted!(previouslyConnected.id, overBudget());
    await expect(
      service.streamEvents(previouslyConnected.id, "project-1", { cursor: 0, limit: 200 }),
    ).rejects.toThrow(/fell behind/i);

    expect(service.snapshot().connections[0]?.state).toBe("connected");
    expect(service.snapshot().connections[0]?.lastError).toBeNull();
  });

  /**
   * An event subscription whose dial hangs (a host that took the socket and
   * never answered the handshake) fails at its own ceiling naming the step,
   * and a subscription acknowledged after that is closed again instead of
   * streaming into a caller that gave up on it.
   */
  it("fails a hung event subscription at its ceiling naming the step, and closes one acknowledged late", async () => {
    const previouslyConnected = target("previously-connected", 1_700_000_000);
    const registry = {
      list: vi.fn(() => [previouslyConnected]),
      get: vi.fn((id: string) =>
        id === previouslyConnected.id ? previouslyConnected : null,
      ),
    } as unknown as RemoteTargetRegistry;
    let finishDial = null as (() => void) | null;
    let lateEvent = null as ((event: any) => void) | null;
    const lateCleanup = vi.fn();
    const pool = {
      connect: vi.fn(async (target: RemoteRuntimeTarget) => connectResult(target)),
      disconnect: vi.fn(),
      subscribeEventsForTarget: vi.fn(async (
        _target: RemoteRuntimeTarget,
        _projectId: string,
        _request: unknown,
        onEvent: (event: any) => void,
        _onEnded: () => void,
        _onSubscribed: unknown,
        options: { onPhase?: (phase: string) => void },
      ) => {
        options.onPhase?.("connect");
        await new Promise<void>((resolve) => { finishDial = resolve; });
        options.onPhase?.("subscribe");
        lateEvent = onEvent;
        return lateCleanup;
      }),
      onHostStorageWait: vi.fn(() => () => {}),
      onHostUpdatingChange: vi.fn(() => () => {}),
      onEntryConnected: vi.fn(() => () => {}),
      onDialFailed: vi.fn(() => () => {}),
      onEntryEvicted: vi.fn(() => () => {}),
      ...poolConnectStateStubs(),
    } as unknown as RemoteConnectionPool;
    const service = new RemoteConnectionService(registry, pool, {}, pairedStoreStub());
    await service.connect(previouslyConnected.id, { explicit: true });

    vi.useFakeTimers();
    try {
      const timersBefore = vi.getTimerCount();
      const onEvent = vi.fn();
      const onEnded = vi.fn();
      let failure: unknown = null;
      void service.subscribeEvents(previouslyConnected.id, "project-1", { replay: false }, onEvent, onEnded)
        .catch((error: unknown) => { failure = error; });

      await vi.advanceTimersByTimeAsync(119_000);
      expect(failure).toBeNull();
      await vi.advanceTimersByTimeAsync(2_000);
      expect(failure).toMatchObject({
        code: "REMOTE_EVENT_SETUP_TIMEOUT",
        phase: "connect",
      });
      expect(forwardSignalToSentryMock).toHaveBeenCalledWith(
        "remote.event_setup_timed_out",
        expect.objectContaining({ phase: "connect", kind: "subscribe" }),
        "remote.event_setup_timed_out:connect",
      );
      expect(vi.getTimerCount()).toBe(timersBefore);

      // The dial finishes after the caller gave up: its subscription is closed
      // and what it delivers goes nowhere.
      finishDial!();
      await vi.advanceTimersByTimeAsync(0);
      expect(lateCleanup).toHaveBeenCalledTimes(1);
      lateEvent!({ id: 1 });
      expect(onEvent).not.toHaveBeenCalled();
      expect(onEnded).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("RemoteConnectionService machine updating", () => {
  type UpdatingListener = (targetId: string, updating: RemoteRuntimeHostUpdating | null) => void;

  /** A connected machine that announced an install, then dropped its link. */
  async function droppedWhileUpdating(options: { platform?: string } = {}) {
    const remote = target("studio", 1);
    const registry = {
      list: vi.fn(() => [remote]),
      get: vi.fn((id: string) => (id === remote.id ? remote : null)),
      update: vi.fn((_id: string, patch: Partial<RemoteRuntimeTarget>) => ({ ...remote, ...patch })),
    } as unknown as RemoteTargetRegistry;
    let updatingListener!: UpdatingListener;
    let evicted!: (targetId: string, error: Error) => void;
    let connected!: (targetId: string, result: RemoteRuntimeConnectResult) => void;
    let dialFailed!: (targetId: string, error: unknown) => void;
    let connectFailure: Error | null = null;
    const pool = {
      connect: vi.fn(async (t: RemoteRuntimeTarget) => {
        if (connectFailure) throw connectFailure;
        return connectResult(t);
      }),
      disconnect: vi.fn(),
      onHostStorageWait: vi.fn(() => () => {}),
      onHostUpdatingChange: vi.fn((listener: UpdatingListener) => {
        updatingListener = listener;
        return () => {};
      }),
      onEntryConnected: vi.fn((listener: typeof connected) => {
        connected = listener;
        return () => {};
      }),
      onDialFailed: vi.fn((listener: typeof dialFailed) => {
        dialFailed = listener;
        return () => {};
      }),
      onEntryEvicted: vi.fn((listener: typeof evicted) => {
        evicted = listener;
        return () => {};
      }),
      ...poolConnectStateStubs(),
    } as unknown as RemoteConnectionPool;
    const service = new RemoteConnectionService(registry, pool, {}, pairedStoreStub());
    await service.connect(remote.id, { explicit: true });
    const startedAt = Date.now();
    updatingListener(remote.id, { targetVersion: "2.0.0", startedAt, platform: options.platform ?? "darwin" });
    evicted(remote.id, new Error("Remote ADE service connection closed."));
    return {
      remote,
      service,
      startedAt,
      updatingListener,
      connected,
      dialFailed,
      failNextConnect: (error: Error) => {
        connectFailure = error;
      },
      hostUpdating: () => service.snapshot().connections[0]!.hostUpdating ?? null,
    };
  }

  beforeEach(() => {
    vi.useFakeTimers();
    forwardSignalToSentryMock.mockClear();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("keeps the announcement through the drop it explains, without reporting an outage", async () => {
    const machine = await droppedWhileUpdating();
    expect(machine.hostUpdating()).toMatchObject({ targetVersion: "2.0.0", startedAt: machine.startedAt });

    machine.dialFailed(machine.remote.id, new Error("Nothing answered."));
    expect(forwardSignalToSentryMock).not.toHaveBeenCalledWith("remote.connect_failed", expect.anything(), expect.anything());
  });

  it.each<[string, (machine: Awaited<ReturnType<typeof droppedWhileUpdating>>) => Promise<void> | void]>([
    ["the platform limit passes", async () => {
      await vi.advanceTimersByTimeAsync(90_000);
    }],
    ["the machine calls the install off", (machine) => {
      machine.updatingListener(machine.remote.id, null);
    }],
    ["the person disconnects it", (machine) => {
      machine.service.disconnect(machine.remote.id, { manual: true });
    }],
    ["it comes back with a handshake that says nothing about an update", (machine) => {
      machine.connected(machine.remote.id, connectResult(machine.remote));
    }],
    ["it comes back on the target version", (machine) => {
      machine.connected(machine.remote.id, {
        ...connectResult(machine.remote),
        appVersion: "2.0.0",
        hostUpdating: { targetVersion: "2.0.0", startedAt: machine.startedAt, platform: "darwin" },
      });
    }],
    ["it comes back as a new process on the old version", (machine) => {
      machine.connected(machine.remote.id, {
        ...connectResult(machine.remote),
        appVersion: "1.0.0",
        hostStartedAt: machine.startedAt + 1_000,
        hostUpdating: { targetVersion: "2.0.0", startedAt: machine.startedAt, platform: "darwin" },
      });
    }],
    ["a redial is refused for its sign-in", async (machine) => {
      machine.failNextConnect(new RemoteRuntimeConnectError({
        kind: "generic",
        failure: "authentication",
        message: "The machine refused this device's sign-in.",
      }));
      await machine.service.connect(machine.remote.id, { explicit: true }).catch(() => {});
    }],
  ])("ends when %s", async (_label, act) => {
    const machine = await droppedWhileUpdating();
    await act(machine);
    expect(machine.hostUpdating()).toBeNull();
  });

  it.each<[string, (machine: Awaited<ReturnType<typeof droppedWhileUpdating>>) => Promise<void> | void]>([
    ["a Windows install inside its longer limit, with nothing answering the redials", async (machine) => {
      machine.failNextConnect(new RemoteRuntimeConnectError({
        kind: "unreachable",
        failure: "unreachable",
        message: "Nothing answered.",
      }));
      await vi.advanceTimersByTimeAsync(150_000);
    }],
    ["a redial nothing answered", async (machine) => {
      machine.failNextConnect(new RemoteRuntimeConnectError({
        kind: "unreachable",
        failure: "unreachable",
        message: "Nothing answered.",
      }));
      await machine.service.connect(machine.remote.id, { explicit: true }).catch(() => {});
    }],
    ["the same process answering again before it stops", (machine) => {
      machine.connected(machine.remote.id, {
        ...connectResult(machine.remote),
        appVersion: "1.0.0",
        hostStartedAt: machine.startedAt - 3_600_000,
        hostUpdating: { targetVersion: "2.0.0", startedAt: machine.startedAt, platform: "win32" },
      });
    }],
  ])("holds through %s", async (_label, act) => {
    const machine = await droppedWhileUpdating({ platform: "win32" });
    await act(machine);
    expect(machine.hostUpdating()).toMatchObject({ targetVersion: "2.0.0" });
  });
});

describe("uploadChatAttachment", () => {
  const servers: http.Server[] = [];
  const tempDirs: string[] = [];

  afterEach(async () => {
    await Promise.all(servers.splice(0).map((server) =>
      new Promise<void>((resolve) => server.close(() => resolve())),
    ));
    await Promise.all(tempDirs.splice(0).map((dir) =>
      fs.promises.rm(dir, { recursive: true, force: true }),
    ));
  });

  /**
   * The two gates `run_ade_action` applies to a chat action, in its order and
   * with its wording (adeRpcServer.ts). Deliberately NOT a stub of
   * `callAction`: the defect this covers was that the real registry had no
   * `createAttachmentUpload` and the real allowlist had no entry for it, so a
   * mocked action call would have proved nothing.
   */
  function dispatchRunAdeAction(
    runtime: unknown,
    request: { domain: string; action: string; args?: Record<string, unknown> },
  ): Promise<{ domain: string; action: string; result: unknown; statusHints: Record<string, unknown> }> {
    const services = getAdeActionDomainServices(runtime as never) as Record<
      string,
      Record<string, unknown> | null
    >;
    const service = services[request.domain];
    const callable = service?.[request.action];
    if (typeof callable !== "function") {
      throw new Error(`Action '${request.domain}.${request.action}' is not callable.`);
    }
    if (!isAllowedAdeAction(request.domain as never, request.action)) {
      throw new Error(
        `Action '${request.domain}.${request.action}' is not exposed through ADE actions.`,
      );
    }
    return Promise.resolve(callable(request.args ?? {})).then((result) => ({
      domain: request.domain,
      action: request.action,
      result,
      statusHints: {},
    }));
  }

  it("mints a ticket through the real action registry and streams the file to the host's route", async () => {
    // End to end across the whole two-leg design: the paired desktop asks the
    // host's ADE action registry for a ticket over `run_ade_action`, then POSTs
    // the body to the host's real upload route with that ticket as its only
    // authority. Before `chat.createAttachmentUpload` existed on the registry
    // and in the allowlist, the first leg failed and remote-paired attach was
    // dead on every machine.
    const projectRoot = await fs.promises.mkdtemp(path.join(os.tmpdir(), "ade-upload-project-"));
    const sourceDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "ade-upload-src-"));
    tempDirs.push(projectRoot, sourceDir);

    const uploads = createAttachmentUploadRegistry();
    const server = http.createServer((request, response) => {
      if (uploads.handleRequest(request, response)) return;
      response.writeHead(426);
      response.end();
    });
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    const port = typeof address === "object" && address ? address.port : 0;

    // The host-side runtime the registry builds its chat domain from. Only the
    // three fields this action reads are populated.
    const runtime = {
      projectRoot,
      agentChatService: {},
      syncHostService: {
        issueAttachmentUploadTicket: (args: {
          projectRoot: string;
          filename: string;
          deviceId?: string | null;
        }) => uploads.issue(args),
      },
    };

    const remote = target("paired-host", Date.now());
    const targetRegistry = {
      list: vi.fn(() => [remote]),
      get: vi.fn((id: string) => (id === remote.id ? remote : null)),
      update: vi.fn(),
    } as unknown as RemoteTargetRegistry;
    const pool = {
      onHostStorageWait: vi.fn(() => () => {}),
      onHostUpdatingChange: vi.fn(() => () => {}),
      onEntryConnected: vi.fn(() => () => {}),
      onDialFailed: vi.fn(() => () => {}),
      onEntryEvicted: vi.fn(() => () => {}),
      getAttachmentUploadRoute: vi.fn(async () => ({
        url: `http://127.0.0.1:${port}/ade-attachments/upload`,
        maxBytes: MAX_CHAT_ATTACHMENT_BYTES,
      })),
      callActionForTarget: vi.fn(
        async (
          _target: RemoteRuntimeTarget,
          _projectId: string,
          request: { domain: string; action: string; args?: Record<string, unknown> },
        ) => dispatchRunAdeAction(runtime, request),
      ),
      ...poolConnectStateStubs(),
    } as unknown as RemoteConnectionPool;

    const sourcePath = path.join(sourceDir, "design notes.pdf");
    const content = Buffer.from("%PDF-1.7 real bytes that must survive the wire");
    await fs.promises.writeFile(sourcePath, content);

    const service = new RemoteConnectionService(targetRegistry, pool, {}, pairedStoreStub());
    const staged = await service.uploadChatAttachment({
      targetId: remote.id,
      projectId: "project-1",
      sourcePath,
      filename: "design notes.pdf",
    });

    // Landed in the host project's attachments dir under a UUID basename that
    // carries only the validated extension.
    expect(path.dirname(staged.path)).toBe(projectAttachmentsDir(projectRoot));
    expect(path.basename(staged.path, ".pdf")).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
    );
    await expect(fs.promises.readFile(staged.path)).resolves.toEqual(content);
    // Single use: the ticket was consumed, and no `.part` file was left behind.
    expect(uploads.pendingCount()).toBe(0);
    await expect(fs.promises.readdir(projectAttachmentsDir(projectRoot)))
      .resolves.toHaveLength(1);
  });

  /** A real upload route plus a service whose ticket leg runs the real registry. */
  async function startPasteUploadHost(options: { failHttp?: boolean; maxBytes?: number } = {}): Promise<{
    projectRoot: string;
    service: RemoteConnectionService;
    remote: RemoteRuntimeTarget;
    callActionForTarget: ReturnType<typeof vi.fn>;
    httpRequests: { count: number };
  }> {
    const projectRoot = await fs.promises.mkdtemp(path.join(os.tmpdir(), "ade-upload-paste-project-"));
    tempDirs.push(projectRoot);
    const uploads = createAttachmentUploadRegistry({ maxBytes: options.maxBytes });
    const httpRequests = { count: 0 };
    const server = http.createServer((request, response) => {
      httpRequests.count += 1;
      if (options.failHttp) {
        request.resume();
        response.writeHead(502);
        response.end();
        return;
      }
      if (uploads.handleRequest(request, response)) return;
      response.writeHead(426);
      response.end();
    });
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    const port = typeof address === "object" && address ? address.port : 0;
    const runtime = {
      projectRoot,
      agentChatService: {},
      syncHostService: {
        issueAttachmentUploadTicket: (args: { projectRoot: string; filename: string; deviceId?: string | null }) =>
          uploads.issue(args),
      },
    };
    const remote = target("paired-host", Date.now());
    const callActionForTarget = vi.fn(
      async (
        _target: RemoteRuntimeTarget,
        _projectId: string,
        request: { domain: string; action: string; args?: Record<string, unknown> },
      ) => {
        if (_target.id !== remote.id || _projectId !== "project-1") throw new Error("Wrong attachment owner");
        return dispatchRunAdeAction(runtime, request);
      },
    );
    const service = new RemoteConnectionService({
      list: vi.fn(() => [remote]),
      get: vi.fn((id: string) => (id === remote.id ? remote : null)),
      update: vi.fn(),
    } as unknown as RemoteTargetRegistry, {
      onHostStorageWait: vi.fn(() => () => {}),
      onHostUpdatingChange: vi.fn(() => () => {}),
      onEntryConnected: vi.fn(() => () => {}),
      onDialFailed: vi.fn(() => () => {}),
      onEntryEvicted: vi.fn(() => () => {}),
      getAttachmentUploadRoute: vi.fn(async () => ({
        url: `http://127.0.0.1:${port}/ade-attachments/upload`,
        maxBytes: options.maxBytes ?? MAX_CHAT_ATTACHMENT_BYTES,
      })),
      callActionForTarget,
      ...poolConnectStateStubs(),
    } as unknown as RemoteConnectionPool, {}, pairedStoreStub());
    return { projectRoot, service, remote, callActionForTarget, httpRequests };
  }

  it.each([
    { filename: "clipboard.png", fromBytes: true, failHttp: false, size: 3, limit: MAX_CHAT_ATTACHMENT_BYTES, succeeds: true },
    { filename: "shot.png", fromBytes: false, failHttp: true, size: 3, limit: MAX_CHAT_ATTACHMENT_BYTES, succeeds: true },
    { filename: "pasted-1793742301439.txt", fromBytes: true, failHttp: true, size: 3, limit: MAX_CHAT_ATTACHMENT_BYTES, succeeds: true },
    { filename: "shot.png", fromBytes: false, failHttp: true, size: 3, limit: 3, succeeds: true },
    { filename: "shot.png", fromBytes: false, failHttp: true, size: 3, limit: 2, succeeds: false },
    { filename: "shot.png", fromBytes: false, failHttp: true, size: 10 * 1024 * 1024 + 1, limit: MAX_CHAT_ATTACHMENT_BYTES, succeeds: false },
  ])("stores original attachment bytes with at most one HTTP attempt: $filename / $fromBytes / $limit / $size", async ({ filename, fromBytes, failHttp, size, limit, succeeds }) => {
    // A terminal or composer paste holds bytes in memory. They go to a temp
    // file and through the same two-leg upload a picked file takes, so a paste
    // to a paired machine never rides one runtime command.
    const { projectRoot, service, remote, httpRequests } = await startPasteUploadHost({ failHttp, maxBytes: limit });
    const content = Buffer.alloc(size, 7);
    const sourcePath = path.join(projectRoot, filename);
    await fs.promises.writeFile(sourcePath, content);
    const owner = { targetId: remote.id, projectId: "project-1", filename };
    const pending = fromBytes
      ? service.uploadChatAttachmentBytes({ ...owner, data: content.toString("base64"), maxBytes: limit })
      : service.uploadChatAttachment({ ...owner, sourcePath });
    if (!succeeds) {
      await expect(pending).rejects.toThrow(size > limit ? /larger than the machine accepts/ : /HTTP 502/);
      await expect(fs.promises.readdir(projectAttachmentsDir(projectRoot))).rejects.toThrow();
      expect(httpRequests.count).toBe(size > limit ? 0 : 1);
      return;
    }
    const staged = await pending;

    expect(path.dirname(staged.path)).toBe(projectAttachmentsDir(projectRoot));
    expect(path.extname(staged.path)).toBe(path.extname(filename));
    await expect(fs.promises.readFile(staged.path)).resolves.toEqual(content);
    await expect(fs.promises.readdir(projectAttachmentsDir(projectRoot))).resolves.toHaveLength(1);
    expect(httpRequests.count).toBe(1);
  });

  it("refuses pasted bytes over the machine's advertised limit before minting a ticket", async () => {
    // The host knows its own route limit, so the smaller of it and the product
    // cap wins, and the refusal names the real limit.
    const { projectRoot, service, remote, callActionForTarget } = await startPasteUploadHost();
    const data = Buffer.alloc(2048, 1).toString("base64");

    await expect(service.uploadChatAttachmentBytes({
      targetId: remote.id,
      projectId: "project-1",
      data,
      filename: "clipboard-image.png",
      maxBytes: 1024,
    })).rejects.toThrow('File "clipboard-image.png" is too large (2.0 KB). Maximum allowed size is 1.0 KB.');
    expect(callActionForTarget).not.toHaveBeenCalled();
    await expect(fs.promises.readdir(projectAttachmentsDir(projectRoot))).rejects.toThrow();
  });

  it("reports the machine cannot accept uploads when it is not hosting sync", async () => {
    const projectRoot = await fs.promises.mkdtemp(path.join(os.tmpdir(), "ade-upload-nohost-"));
    tempDirs.push(projectRoot);

    const remote = target("paired-host", Date.now());
    const targetRegistry = {
      list: vi.fn(() => [remote]),
      get: vi.fn((id: string) => (id === remote.id ? remote : null)),
      update: vi.fn(),
    } as unknown as RemoteTargetRegistry;
    const pool = {
      onHostStorageWait: vi.fn(() => () => {}),
      onHostUpdatingChange: vi.fn(() => () => {}),
      onEntryConnected: vi.fn(() => () => {}),
      onDialFailed: vi.fn(() => () => {}),
      onEntryEvicted: vi.fn(() => () => {}),
      getAttachmentUploadRoute: vi.fn(async () => ({
        url: "http://127.0.0.1:1/ade-attachments/upload",
        maxBytes: MAX_CHAT_ATTACHMENT_BYTES,
      })),
      callActionForTarget: vi.fn(
        async (
          _target: RemoteRuntimeTarget,
          _projectId: string,
          request: { domain: string; action: string; args?: Record<string, unknown> },
        ) => dispatchRunAdeAction({ projectRoot, agentChatService: {} }, request),
      ),
      ...poolConnectStateStubs(),
    } as unknown as RemoteConnectionPool;

    const service = new RemoteConnectionService(targetRegistry, pool, {}, pairedStoreStub());
    await expect(service.uploadChatAttachment({
      targetId: remote.id,
      projectId: "project-1",
      sourcePath: path.join(projectRoot, "missing.png"),
      filename: "missing.png",
    })).rejects.toThrow(/not sharing this project/i);
  });

  it("retries idempotent chat.createThreadComment after waking a just-slept cloud computer instead of failing outcome unknown", async () => {
    const computer = target("cloud-comment-wake", 1_700_000_000);
    const registry = {
      list: vi.fn(() => [computer]),
      get: vi.fn((id: string) => (id === computer.id ? computer : null)),
    } as unknown as RemoteTargetRegistry;
    let attempts = 0;
    const pool = {
      onHostStorageWait: vi.fn(() => () => {}),
      onHostUpdatingChange: vi.fn(() => () => {}),
      onEntryConnected: vi.fn(() => () => {}),
      onDialFailed: vi.fn(() => () => {}),
      onEntryEvicted: vi.fn(() => () => {}),
      connect: vi.fn(async (entry: RemoteRuntimeTarget) => ({
        ...connectResult(entry),
        capabilities: { ...connectResult(entry).capabilities, threadCommentClientDedupe: true },
      })),
      disconnect: vi.fn(async () => undefined),
      callActionForTarget: vi.fn(async (
        _entry: RemoteRuntimeTarget,
        _projectId: string,
        request: { domain: string; action: string; args?: Record<string, unknown> },
      ) => {
        attempts += 1;
        if (attempts === 1) throw new RemoteActionOutcomeUnknownError(false);
        return { domain: request.domain, action: request.action, result: { id: "comment-1" } };
      }),
      ...poolConnectStateStubs(),
    } as unknown as RemoteConnectionPool;
    const wakeForUse = vi.fn(async () => true as const);
    const service = new RemoteConnectionService(registry, pool, { wakeForUse }, pairedStoreStub());
    await service.connect(computer.id);
    wakeForUse.mockClear();

    const answer = await service.callAction(
      computer.id,
      "project-1",
      {
        domain: "chat",
        action: "createThreadComment",
        args: { sessionId: "chat-1", clientId: "client-comment-1", body: "Please fix" },
      },
      { wakeCause: "user" },
    );

    expect(wakeForUse).toHaveBeenCalled();
    expect(attempts).toBe(2);
    expect(answer).toMatchObject({ action: "createThreadComment", result: { id: "comment-1" } });
  });
});
