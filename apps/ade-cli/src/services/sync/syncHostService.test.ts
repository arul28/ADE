import fs from "node:fs";
import { CLOUD_COMPUTER_SLEEPING_SENTENCE, freezeCloudComputerForDelete, freezeCloudComputerForIdleSleep, liftCloudDeleteFreeze } from "../power/cloudDeleteFreeze";
import { execFileSync } from "node:child_process";
import { createSign, generateKeyPairSync } from "node:crypto";
import { createServer, type Server } from "node:http";
import { createRequire } from "node:module";
import type { AddressInfo } from "node:net";
import type { DatabaseSync as DatabaseSyncType } from "node:sqlite";
import os from "node:os";
import path from "node:path";
import { gzipSync } from "node:zlib";
import { WebSocket, WebSocketServer } from "ws";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  AgentChatEventEnvelope,
  AgentChatEventHistorySnapshot,
  CrsqlChangeRow,
  PersonalChatAction,
  PersonalChatScopeContract,
  SyncChangesetAckPayload,
  SyncChangesetBatchPayload,
  SyncCommandPayload,
  SyncInvalidationBatchPayload,
  SyncMobileProjectSummary,
  SyncPeerMetadata,
  SyncProjectCatalogPayload,
  SyncProjectSwitchResultPayload,
  SyncRemoteCommandDescriptor,
  SyncFileRequest,
  SyncRosterProject,
  TerminalSessionChangedEvent,
} from "../../../../desktop/src/shared/types";
import {
  SYNC_CHANGESET_ACK_WINDOW_CAPABILITY,
  SYNC_CHAT_SUBSCRIBE_UNAVAILABLE_CAPABILITY,
  SYNC_COMPACT_INVALIDATION_V1_CAPABILITY,
  SYNC_INVALIDATION_BATCH_MAX_ENVELOPE_BYTES,
  SYNC_INVALIDATION_TABLE_MAX_BYTES,
  SYNC_INVALIDATION_ONLY_V1_CAPABILITY,
  SYNC_MOBILE_CHAT_SLIM_CAPABILITY,
  SYNC_RELAY_REAUTHORIZE_V1_CAPABILITY,
} from "../../../../desktop/src/shared/types";
import { PROVIDER_ACCOUNT_REMOTE_COMMANDS } from "../../../../desktop/src/shared/types/sync";
import { PAIRED_RUNTIME_PROBE_CLOSE_REASON } from "../../../../desktop/src/shared/types/pairedRuntime";
import {
  MOBILE_SYNC_COMPATIBILITY_CONTRACT_VERSION,
  MOBILE_SYNC_OPTIONAL_REMOTE_COMMAND_ACTIONS,
  MOBILE_SYNC_REQUIRED_REMOTE_COMMAND_ACTIONS,
} from "../../../../desktop/src/shared/syncMobileCompatibility";
import {
  CHAT_EVENT_REPLAY_MAX_BYTES,
  CHAT_EVENT_REPLAY_MAX_EVENTS,
  CONNECTION_ATTEMPT_RESERVATION_TTL_MS,
  SYNC_HOST_CHAT_ACTIVE_BACKGROUND_BACKPRESSURE_BYTES,
  SYNC_HOST_CHAT_TRANSCRIPT_DELTA_MAX_BYTES,
  SYNC_HOST_CHAT_TRANSCRIPT_MAX_RECORD_BYTES,
  SYNC_HOST_MOBILE_REPLICA_RESEED_GAP,
  SYNC_HOST_PRIORITY_MAX_CHANGESET_DEFER_MS,
  buildSyncInvalidationBatchPayload,
  buildSyncHostHelloOkPayload,
  buildSyncProjectCatalogMessages,
  compactChatEventEnvelopeForSync,
  compactChatEventEnvelopeForMobileSync,
  createChatEventReplayBuffer,
  createSyncHostService,
  createTerminalInputDedupeLedger,
  adoptedSyncHostCursorForPeer,
  initialSyncHostCursorForPeer,
  isRuntimeOnlySyncPeer,
  MAX_CONCURRENT_PEER_READS,
  isRuntimeHostPairingRecord,
  planChatEventResume,
  recordChatEventInReplayBuffer,
  resolveSyncHostInboundProjectScope,
  selectChangesetBatchChunk,
  staleAdeTailnetServePorts,
  syncConnectionTransportForOrigin,
  syncHeartbeatMissLimitForPeerMetadata,
} from "./syncHostService";
import {
  createBrainProjectActionsSyncHandler,
  recoveryAnalyticsSurface,
} from "./brainProjectActionsSyncHandler";
import { createSyncArtifactReads, runSyncFileServiceRequest } from "./syncFileRequests";
import {
  generateMachinePairingPin,
  resetBrainMachineSyncStoresForTests,
  resolveBrainMachineSyncStores,
} from "./brainMachineSyncStores";
import { buildChangesetBatchPayload } from "./changesetPump";
import { createSharedSyncListener, SYNC_RELAY_BRIDGE_PROOF_HEADER } from "./sharedSyncListener";
import type { SyncLoopbackProbeResult } from "./syncLoopbackProbe";
import { createSyncPairingStore, type SyncPairingRecord } from "./syncPairingStore";
import type { SyncHostSingletonConflict } from "./syncHostSingleton";
import { createSyncPinStore } from "./syncPinStore";
import { createLaneShareGrantService } from "./laneShareGrantService";
import { createLaneShareAgentRate, createLaneShareHostService } from "./laneShareHostService";
import { LANE_SHARE_MAX_GUEST_DRAFTS } from "./laneShareGuestPolicy";
import { LAUNCH_PROFILES } from "../../../../desktop/src/shared/cliLaunch";
import { createLaneShareRightsStore, ensureLaneShareRightsSchema } from "../../../../desktop/src/main/services/lanes/laneShareRightsStore";
import { LANE_SHARE_CLI_TYPING_UNAVAILABLE, LANE_SHARE_GUEST_MAX_TYPED_LINE_CHARS, laneSharePresetRights, type LaneShareRights } from "../../../../desktop/src/shared/laneShareRights";
import { PAIR_FAILURE_THRESHOLD } from "./syncPairFailureTracker";
import { setMachineUpdateRemoteCommands } from "./machineUpdateRemoteCommands";
import { buildSyncDpopChallenge, sha256Hex, syncDpopKeyThumbprint } from "./syncDpop";
import {
  buildRelayReauthorizationChallenge,
  sha256RelayToken,
} from "./relayAuthorization";
import { DEFAULT_SYNC_MAX_FRAME_BYTES, encodeSyncEnvelope, negotiateSyncApplicationCompression, parseSyncEnvelope, PEER_BACKPRESSURE_BYTES, SYNC_CHUNKED_ENVELOPES_CAPABILITY, SYNC_PROTOCOL_VERSION_MISMATCH_CLOSE_CODE, SYNC_RUNTIME_ONLY_CAPABILITY, wsDataToText, type ParsedSyncEnvelope } from "./syncProtocol";
import { configureSyncHostRecovery, resetSyncHostRecoveryForTests } from "./syncHostRecovery";
import { EncryptedFileCredentialStore } from "../credentials/credentialStore";
import { verifyClerkAccountAttestation } from "../account/accountAttestationVerifier";
import {
  buildAdoptChallengeSignatureInput,
  buildAdoptHelloAad,
  buildAdoptHelloOkAad,
  deriveAdoptSessionKey,
  generateX25519EphemeralKeyPair,
  seal,
  unseal,
  verifyEd25519,
} from "../../../../desktop/src/shared/sync/adoptChannelCrypto";
import { createMachineIdentitySigningStore } from "./machineIdentitySigningStore";
import { SYNC_HOST_RECOVER_ACTION } from "../../../../desktop/src/shared/types/syncHostRecovery";

describe("syncHeartbeatMissLimitForPeerMetadata", () => {
  it("gives desktop peers a four-minute sleep grace and keeps the mobile grace", () => {
    expect(syncHeartbeatMissLimitForPeerMetadata({
      platform: "macOS",
      deviceType: "desktop",
    })).toBe(4);
    expect(syncHeartbeatMissLimitForPeerMetadata({
      platform: "iOS",
      deviceType: "phone",
    })).toBe(6);
  });
});

// The sync host now binds to all interfaces (0.0.0.0) by default so phones on
// the LAN can reach it. These tests assert the LOOPBACK-only posture (no LAN
// Bonjour advertisement), which is now an opt-in mode selected via
// ADE_SYNC_BIND_HOST=127.0.0.1. SYNC_HOST_BIND_HOST is captured at module-load,
// so this must be set (via vi.hoisted) before syncHostService.ts is imported.
const ORIGINAL_ADE_SYNC_BIND_HOST = vi.hoisted(() => process.env.ADE_SYNC_BIND_HOST);
vi.hoisted(() => {
  process.env.ADE_SYNC_BIND_HOST = "127.0.0.1";
});

afterAll(() => {
  if (ORIGINAL_ADE_SYNC_BIND_HOST === undefined) {
    delete process.env.ADE_SYNC_BIND_HOST;
  } else {
    process.env.ADE_SYNC_BIND_HOST = ORIGINAL_ADE_SYNC_BIND_HOST;
  }
});

const publishMock = vi.hoisted(() => vi.fn());
const bonjourDestroyMock = vi.hoisted(() => vi.fn());
const bonjourConstructorMock = vi.hoisted(() => vi.fn());
const spawnMock = vi.hoisted(() => vi.fn());
/**
 * `execFile` stand-in for the Tailscale CLI. Without an implementation every
 * call goes to the real `execFile`, promisified the real way.
 */
const execFileMock = vi.hoisted(() =>
  vi.fn<[string, readonly string[]], Promise<{ stdout: string; stderr: string }>>()
);

vi.mock("bonjour-service", () => ({
  Bonjour: bonjourConstructorMock,
}));

vi.mock("node:child_process", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:child_process")>();
  const { promisify } = await import("node:util");
  const actualAsync = promisify(actual.execFile);
  const execFile = Object.assign(
    (...callArgs: unknown[]) => (actual.execFile as (...a: unknown[]) => unknown)(...callArgs),
    {
      [promisify.custom]: (file: string, fileArgs: readonly string[], options?: unknown) =>
        execFileMock.getMockImplementation()
          ? execFileMock(file, fileArgs)
          : actualAsync(file, fileArgs as string[], options as never),
    },
  );
  return {
    ...actual,
    execFile,
    spawn: spawnMock,
  };
});

type BonjourPublishArgs = {
  name: string;
  type: string;
  protocol: string;
  port: number;
  txt: Record<string, string>;
  disableIPv6: boolean;
};

// Regression: `tailscale serve --bg` outlives the process that registered it,
// but ADE tracked the served port in memory only. Every restart -- and every
// force-kill that skipped teardown -- orphaned the previous entry, which stayed
// bound on the tailnet address and made ADE's own next wildcard bind fail
// EADDRINUSE against its own leftovers. It walked one port higher and leaked
// another, ratcheting forever: 66 stranded ports and ~70 failed binds per start
// on one machine.
describe("staleAdeTailnetServePorts", () => {
  const serveStatus = (ports: Record<string, string>) =>
    JSON.stringify({
      TCP: Object.fromEntries(
        Object.entries(ports).map(([port, forward]) => [port, { TCPForward: forward }]),
      ),
    });

  it("reclaims ADE's own stranded ports and keeps the live one", () => {
    const json = serveStatus({
      "8787": "127.0.0.1:8787",
      "8788": "127.0.0.1:8788",
      // A side door a crashed brain pointed Tailscale at, a few ports above.
      "8789": "127.0.0.1:8791",
      "8852": "127.0.0.1:8852",
    });
    expect(staleAdeTailnetServePorts(json, 8852)).toEqual([8787, 8788, 8789]);
  });

  it("leaves a hand-rolled serve in the same range alone", () => {
    const json = serveStatus({
      // Same port range, but forwarding somewhere ADE never would.
      "8790": "127.0.0.1:3000",
      "8791": "192.168.1.5:8791",
      "8792": "127.0.0.1:8792",
    });
    expect(staleAdeTailnetServePorts(json, 8852)).toEqual([8792]);
  });

  it("ignores ports outside ADE's sync range", () => {
    const json = serveStatus({ "443": "127.0.0.1:443", "9100": "127.0.0.1:9100" });
    expect(staleAdeTailnetServePorts(json, 8852)).toEqual([]);
  });

  it("returns nothing for unparseable or empty status", () => {
    expect(staleAdeTailnetServePorts("not json", 8852)).toEqual([]);
    expect(staleAdeTailnetServePorts(JSON.stringify({}), 8852)).toEqual([]);
  });
});

describe("resolveSyncHostInboundProjectScope", () => {
  it("keeps runtime-scoped envelopes projectless", () => {
    expect(resolveSyncHostInboundProjectScope("hello", "project-1", "project-1")).toEqual({
      ok: true,
      projectId: null,
      usedSingleProjectFallback: false,
    });
    expect(resolveSyncHostInboundProjectScope("project_catalog_request", null, "project-1")).toEqual({
      ok: true,
      projectId: null,
      usedSingleProjectFallback: false,
    });
  });

  it("resolves missing project id through the single-active-project fallback", () => {
    expect(resolveSyncHostInboundProjectScope("file_request", null, " project-1 ")).toEqual({
      ok: true,
      projectId: "project-1",
      usedSingleProjectFallback: true,
    });
    expect(resolveSyncHostInboundProjectScope("terminal_input", "  ", "project-1")).toEqual({
      ok: true,
      projectId: "project-1",
      usedSingleProjectFallback: true,
    });
    expect(resolveSyncHostInboundProjectScope("terminal_history", null, "project-1")).toEqual({
      ok: true,
      projectId: "project-1",
      usedSingleProjectFallback: true,
    });
  });

  it("accepts matching project-scoped envelopes", () => {
    expect(resolveSyncHostInboundProjectScope("changeset_batch", " project-1 ", "project-1")).toEqual({
      ok: true,
      projectId: "project-1",
      usedSingleProjectFallback: false,
    });
    expect(resolveSyncHostInboundProjectScope("chat_subscribe", "project-1", " project-1 ")).toEqual({
      ok: true,
      projectId: "project-1",
      usedSingleProjectFallback: false,
    });
  });

  it("accepts project-scoped envelopes that use the hosted DB project id alias", () => {
    expect(resolveSyncHostInboundProjectScope(
      "changeset_ack",
      "24b96ceb-7ff6-4852-af99-2c36ffa6e9bf",
      "project_80c9b7785de5e4060adf68c2",
      ["24b96ceb-7ff6-4852-af99-2c36ffa6e9bf"],
    )).toEqual({
      ok: true,
      projectId: "project_80c9b7785de5e4060adf68c2",
      usedSingleProjectFallback: false,
    });
  });

  it("rejects project-scoped envelopes for a different active project", () => {
    expect(resolveSyncHostInboundProjectScope("changeset_ack", "project-2", "project-1")).toMatchObject({
      ok: false,
      code: "project_mismatch",
      expectedProjectId: "project-1",
      receivedProjectId: "project-2",
    });
  });

  it("rejects project-scoped envelopes when no project is open", () => {
    expect(resolveSyncHostInboundProjectScope("terminal_subscribe", "project-1", null)).toMatchObject({
      ok: false,
      code: "project_not_open",
      expectedProjectId: null,
      receivedProjectId: "project-1",
    });
  });
});

describe("buildSyncHostHelloOkPayload", () => {
  it("advertises rosterPeer only when the roster feed is enabled", () => {
    const peer = {
      deviceId: "ios-phone",
      deviceName: "Phone",
      platform: "iOS",
      deviceType: "phone",
      siteId: "ios-site",
      dbVersion: 0,
    } satisfies SyncPeerMetadata;
    const base = {
      peer,
      brain: peer,
      serverDbVersion: 0,
      heartbeatIntervalMs: 30_000,
      pollIntervalMs: 400,
      projectCatalog: { projects: [] },
      projectCatalogEnabled: false,
      projectActionsEnabled: false,
      crossProjectChatEnabled: false,
      remoteCommandSupportedActions: [],
      remoteCommandDescriptors: [],
      localCommandDescriptors: [],
    };

    const withoutRoster = buildSyncHostHelloOkPayload({ ...base, rosterEnabled: false });
    const withRoster = buildSyncHostHelloOkPayload({ ...base, rosterEnabled: true });
    expect(withoutRoster.features).not.toHaveProperty("rosterPeer");
    expect(withRoster.features.rosterPeer).toEqual({ enabled: true });
    // Roster hosts also serve older chats by page (`roster_chats_request`).
    expect(withRoster.features.roster).toEqual({ enabled: true, chatPages: true });
    expect(withoutRoster.features.roster).toEqual({ enabled: false });
  });

  it("selects deflate only when the peer explicitly offers it", () => {
    expect(negotiateSyncApplicationCompression(undefined)).toBeNull();
    expect(negotiateSyncApplicationCompression([])).toBeNull();
    expect(negotiateSyncApplicationCompression(["zstd-dict-v1", "gzip"])).toBeNull();
    expect(negotiateSyncApplicationCompression(["zstd-dict-v1", "deflate"])).toBe("deflate");
  });

  it("reports the host-observed connection transport", () => {
    expect(syncConnectionTransportForOrigin("direct")).toBe("direct");
    expect(syncConnectionTransportForOrigin("relay-bridge")).toBe("relay");
  });

  it("acknowledges invalidation-only sync only to peers that requested it", () => {
    const peer = {
      deviceId: "browser-1",
      deviceName: "ADE Browser",
      platform: "macOS",
      deviceType: "browser",
      siteId: "browser-site-1",
      dbVersion: 0,
      capabilities: [SYNC_INVALIDATION_ONLY_V1_CAPABILITY],
    } satisfies SyncPeerMetadata;
    const base = {
      brain: peer,
      serverDbVersion: 0,
      heartbeatIntervalMs: 30_000,
      pollIntervalMs: 400,
      projectCatalog: { projects: [] },
      projectCatalogEnabled: false,
      projectActionsEnabled: false,
      crossProjectChatEnabled: false,
      remoteCommandSupportedActions: [],
      remoteCommandDescriptors: [],
      localCommandDescriptors: [],
    };

    expect(buildSyncHostHelloOkPayload({ ...base, peer }).features.invalidationOnlyV1).toEqual({ enabled: true });
    expect(buildSyncHostHelloOkPayload({ ...base, peer }).features).not.toHaveProperty("chunkedEnvelopes");
    expect(buildSyncHostHelloOkPayload({
      ...base,
      peer,
      chunkedEnvelopes: true,
    }).features.chunkedEnvelopes).toEqual({
      enabled: true,
      maxFrameBytes: DEFAULT_SYNC_MAX_FRAME_BYTES,
    });
    expect(buildSyncHostHelloOkPayload({ ...base, peer }).features).not.toHaveProperty("compactInvalidationV1");
    expect(buildSyncHostHelloOkPayload({
      ...base,
      peer: {
        ...peer,
        capabilities: [
          SYNC_INVALIDATION_ONLY_V1_CAPABILITY,
          SYNC_COMPACT_INVALIDATION_V1_CAPABILITY,
        ],
      },
    }).features.compactInvalidationV1).toEqual({ enabled: true });
    const phoneFeatures = buildSyncHostHelloOkPayload({
      ...base,
      peer: {
        ...peer,
        deviceType: "phone",
        capabilities: [
          SYNC_INVALIDATION_ONLY_V1_CAPABILITY,
          SYNC_COMPACT_INVALIDATION_V1_CAPABILITY,
        ],
      },
    }).features;
    expect(phoneFeatures).not.toHaveProperty("invalidationOnlyV1");
    expect(phoneFeatures).not.toHaveProperty("compactInvalidationV1");
  });

  it("keeps invalidation envelopes bounded when table metadata is oversized", () => {
    const oversizedNamePayload = buildSyncInvalidationBatchPayload({
      fromDbVersion: 4,
      toDbVersion: 5,
      changes: [{
        ...makeChange(5, 0),
        table: "t".repeat(SYNC_INVALIDATION_TABLE_MAX_BYTES + 1),
      }],
      compressionThresholdBytes: Number.MAX_SAFE_INTEGER,
    });

    expect(oversizedNamePayload).toEqual({
      fromDbVersion: 4,
      toDbVersion: 5,
      tables: [],
      fullRefresh: true,
    });
    const oversizedEnvelopePayload = buildSyncInvalidationBatchPayload({
      fromDbVersion: 5,
      toDbVersion: 6,
      changes: Array.from({ length: 128 }, (_, index) => ({
        ...makeChange(6, index),
        table: `${String(index).padStart(3, "0")}${"t".repeat(253)}`,
      })),
      compressionThresholdBytes: Number.MAX_SAFE_INTEGER,
    });
    expect(oversizedEnvelopePayload).toEqual({
      fromDbVersion: 5,
      toDbVersion: 6,
      tables: [],
      fullRefresh: true,
    });

    for (const payload of [oversizedNamePayload, oversizedEnvelopePayload]) {
      expect(Buffer.byteLength(encodeSyncEnvelope({
        type: "invalidation_batch",
        payload,
        compressionThresholdBytes: Number.MAX_SAFE_INTEGER,
      }), "utf8")).toBeLessThanOrEqual(SYNC_INVALIDATION_BATCH_MAX_ENVELOPE_BYTES);
    }
  });

  it("advertises daemon-hosted project catalog support in hello_ok without desktop", () => {
    const peer = {
      deviceId: "ios-phone-1",
      deviceName: "Arul iPhone",
      platform: "iOS",
      deviceType: "phone",
      siteId: "ios-site-1",
      dbVersion: 0,
    } satisfies SyncPeerMetadata;
    const brain = {
      deviceId: "daemon-host-1",
      deviceName: "ADE daemon",
      platform: "linux",
      deviceType: "vps",
      siteId: "daemon-site-1",
      dbVersion: 7,
    } satisfies SyncPeerMetadata;
    const project = {
      id: "project-1",
      displayName: "ADE",
      rootPath: "/Users/admin/Projects/ADE",
      defaultBaseRef: "main",
      lastOpenedAt: "2026-04-22T12:00:00.000Z",
      laneCount: 3,
      isAvailable: true,
      isCached: true,
      isOpen: false,
    } satisfies SyncMobileProjectSummary;
    const remoteCommand = {
      action: "work.runQuickCommand",
      scope: "project",
      policy: { viewerAllowed: true },
    } satisfies SyncRemoteCommandDescriptor;
    const localPresenceCommand = {
      action: "lanes.presence.announce",
      scope: "project",
      policy: { viewerAllowed: true },
    } satisfies SyncRemoteCommandDescriptor;

    const payload = buildSyncHostHelloOkPayload({
      peer,
      brain,
      serverDbVersion: 7,
      heartbeatIntervalMs: 30_000,
      pollIntervalMs: 400,
      projectCatalog: { projects: [project] },
      projectCatalogEnabled: true,
      projectActionsEnabled: false,
      crossProjectChatEnabled: true,
      remoteCommandSupportedActions: [remoteCommand.action],
      remoteCommandDescriptors: [remoteCommand],
      localCommandDescriptors: [localPresenceCommand],
      compressionThresholdBytes: 100_000,
      connectionTransport: "relay",
    });

    expect(payload.peer).toBe(peer);
    expect(payload.brain).toBe(brain);
    expect(payload.serverDbVersion).toBe(7);
    expect(payload.connectionTransport).toBe("relay");
    expect(payload.projects).toEqual([project]);
    expect(payload.features.projectCatalog).toEqual({ enabled: true });
    expect(payload.features.projectActions).toEqual({ enabled: false });
    expect(payload.features.crossProjectChat).toEqual({ enabled: true });
    expect(payload.features.fileAccess).toBe(true);
    expect(payload.features.terminalStreaming).toBe(true);
    expect(payload.features.chatStreaming).toEqual({ enabled: true });
    // Phone peer without runtimeChannelEnabled: runtime channel + port-forward
    // must NOT be advertised as available.
    expect(payload.features.rpcChannel).toBe(false);
    expect(payload.features.portForward).toBe(false);
    // A peer without a saved digest and without `commandRoutingGroupsV1`
    // gets the full list, plus the digest it can echo on its next connect.
    expect(payload.features.commandRouting).toMatchObject({
      mode: "allowlisted",
      supportedActions: [remoteCommand.action, localPresenceCommand.action],
      actions: [remoteCommand, localPresenceCommand],
    });
    expect(payload.features.commandRouting.actionsDigest).toEqual(expect.any(String));
    expect(payload.features.commandRouting).not.toHaveProperty("actionsUnchanged");
    expect(payload.features.mobileCompatibility).toEqual({
      contractVersion: MOBILE_SYNC_COMPATIBILITY_CONTRACT_VERSION,
      mode: "limited",
      requiredActions: [...MOBILE_SYNC_REQUIRED_REMOTE_COMMAND_ACTIONS],
      missingActions: MOBILE_SYNC_REQUIRED_REMOTE_COMMAND_ACTIONS.filter(
        (action) => action !== remoteCommand.action && action !== localPresenceCommand.action,
      ),
    });
    // No relay URL supplied → field omitted for backward-compatible payloads.
    expect("cloudRelayWssUrl" in payload).toBe(false);
  });

  it("advertises policy.readOnly on command descriptors for reads vs writes (ADE-313)", () => {
    const peer = {
      deviceId: "iphone-1",
      deviceName: "iPhone",
      platform: "iOS",
      deviceType: "phone",
      siteId: "phone-site-1",
      dbVersion: 1,
    } satisfies SyncPeerMetadata;
    const brain = {
      deviceId: "mac-1",
      deviceName: "Mac",
      platform: "macOS",
      deviceType: "desktop",
      siteId: "mac-site-1",
      dbVersion: 1,
    } satisfies SyncPeerMetadata;
    const descriptors: SyncRemoteCommandDescriptor[] = [
      { action: "lanes.list", scope: "project", policy: { viewerAllowed: true } },
      { action: "lanes.refreshSnapshots", scope: "project", policy: { viewerAllowed: true } },
      { action: "lanes.delete", scope: "project", policy: { viewerAllowed: true } },
      { action: "ai.getCursorAgentUsage", scope: "runtime", policy: { viewerAllowed: true } },
    ];
    const payload = buildSyncHostHelloOkPayload({
      peer,
      brain,
      serverDbVersion: 1,
      heartbeatIntervalMs: 30_000,
      pollIntervalMs: 400,
      projectCatalog: { projects: [] },
      projectCatalogEnabled: true,
      projectActionsEnabled: true,
      crossProjectChatEnabled: true,
      remoteCommandSupportedActions: descriptors.map((d) => d.action),
      remoteCommandDescriptors: descriptors,
      localCommandDescriptors: [],
    });
    const byAction = new Map(payload.features.commandRouting.actions.map((d) => [d.action, d.policy.readOnly]));
    expect(byAction.get("lanes.list")).toBe(true);
    expect(byAction.get("lanes.refreshSnapshots")).toBe(true);
    expect(byAction.get("lanes.delete")).toBe(false);
    expect(byAction.get("ai.getCursorAgentUsage")).toBe(false);
  });

  it("advertises the runtime RPC channel + port-forward only when the peer is an authorized desktop host", () => {
    const desktop = {
      deviceId: "mac-studio-1",
      deviceName: "Mac Studio",
      platform: "macOS",
      deviceType: "desktop",
      siteId: "desktop-site-1",
      dbVersion: 0,
    } satisfies SyncPeerMetadata;
    const base = {
      brain: desktop,
      serverDbVersion: 0,
      heartbeatIntervalMs: 30_000,
      pollIntervalMs: 400,
      projectCatalog: { projects: [] },
      projectCatalogEnabled: false,
      projectActionsEnabled: false,
      crossProjectChatEnabled: false,
      remoteCommandSupportedActions: [],
      remoteCommandDescriptors: [],
      localCommandDescriptors: [],
    };

    const enabled = buildSyncHostHelloOkPayload({
      ...base,
      peer: desktop,
      runtimeChannelEnabled: true,
    });
    expect(enabled.features.rpcChannel).toBe(true);
    expect(enabled.features.portForward).toBe(true);

    const disabled = buildSyncHostHelloOkPayload({
      ...base,
      peer: desktop,
      runtimeChannelEnabled: false,
    });
    expect(disabled.features.rpcChannel).toBe(false);
    expect(disabled.features.portForward).toBe(false);
  });

  it("derives runtime-channel authorization from the pairing record, not spoofed hello metadata", () => {
    const spoofedDesktopHello = {
      deviceId: "paired-mobile-1",
      deviceName: "Spoofed desktop",
      platform: "macOS",
      deviceType: "desktop",
      siteId: "paired-mobile-site-1",
      dbVersion: 0,
    } satisfies SyncPeerMetadata;
    const record = (runtimeHostGranted: boolean): SyncPairingRecord => ({
      secretHash: "hash",
      createdAt: "2026-07-10T00:00:00.000Z",
      lastUsedAt: null,
      peerName: "Paired peer",
      peerPlatform: "macOS",
      peerDeviceType: "desktop",
      runtimeHostGranted,
    });
    const base = {
      peer: spoofedDesktopHello,
      brain: spoofedDesktopHello,
      serverDbVersion: 0,
      heartbeatIntervalMs: 30_000,
      pollIntervalMs: 400,
      projectCatalog: { projects: [] },
      projectCatalogEnabled: false,
      projectActionsEnabled: false,
      crossProjectChatEnabled: false,
      remoteCommandSupportedActions: [],
      remoteCommandDescriptors: [],
      localCommandDescriptors: [],
    };

    const ungranted = buildSyncHostHelloOkPayload({
      ...base,
      runtimeChannelEnabled: isRuntimeHostPairingRecord(record(false)),
    });
    expect(ungranted.features.rpcChannel).toBe(false);
    expect(ungranted.features.portForward).toBe(false);

    const genuineDesktop = buildSyncHostHelloOkPayload({
      ...base,
      runtimeChannelEnabled: isRuntimeHostPairingRecord(record(true)),
    });
    expect(genuineDesktop.features.rpcChannel).toBe(true);
    expect(genuineDesktop.features.portForward).toBe(true);
  });

  it("advertises the cloud relay connect URL so already-paired phones learn the off-LAN route", () => {
    const metadata = {
      deviceId: "d",
      deviceName: "n",
      platform: "iOS",
      deviceType: "phone",
      siteId: "s",
      dbVersion: 0,
    } satisfies SyncPeerMetadata;
    const payload = buildSyncHostHelloOkPayload({
      peer: metadata,
      brain: metadata,
      serverDbVersion: 0,
      heartbeatIntervalMs: 30_000,
      pollIntervalMs: 400,
      projectCatalog: { projects: [] },
      projectCatalogEnabled: false,
      projectActionsEnabled: false,
      crossProjectChatEnabled: false,
      remoteCommandSupportedActions: [],
      remoteCommandDescriptors: [],
      localCommandDescriptors: [],
      cloudRelayWssUrl: "wss://relay.example/connect/abc123",
    });
    expect(payload.cloudRelayWssUrl).toBe("wss://relay.example/connect/abc123");
  });

  it("sends an explicit null when the relay is disabled so clients drop saved routes", () => {
    const metadata = {
      deviceId: "d",
      deviceName: "n",
      platform: "iOS",
      deviceType: "phone",
      siteId: "s",
      dbVersion: 0,
    } satisfies SyncPeerMetadata;
    const payload = buildSyncHostHelloOkPayload({
      peer: metadata,
      brain: metadata,
      serverDbVersion: 0,
      heartbeatIntervalMs: 30_000,
      pollIntervalMs: 400,
      projectCatalog: { projects: [] },
      projectCatalogEnabled: false,
      projectActionsEnabled: false,
      crossProjectChatEnabled: false,
      remoteCommandSupportedActions: [],
      remoteCommandDescriptors: [],
      localCommandDescriptors: [],
      cloudRelayWssUrl: null,
    });
    // Present-with-null ≠ absent: absent means "older host, keep saved relay
    // routes"; null means "kill-switch off, clear them".
    expect("cloudRelayWssUrl" in payload).toBe(true);
    expect(payload.cloudRelayWssUrl).toBeNull();
  });
});

describe("runtime-only paired host changesets", () => {
  const metadata = {
    deviceId: "desktop-runtime-1",
    deviceName: "Desktop runtime",
    platform: "macOS",
    deviceType: "desktop",
    siteId: "desktop-runtime-site-1",
    dbVersion: 0,
    capabilities: [SYNC_RUNTIME_ONLY_CAPABILITY],
  } satisfies SyncPeerMetadata;
  const pairingRecord = (runtimeHostGranted: boolean): SyncPairingRecord => ({
    secretHash: "hash",
    createdAt: "2026-07-10T00:00:00.000Z",
    lastUsedAt: null,
    peerName: "Paired peer",
    peerPlatform: "macOS",
    peerDeviceType: "desktop",
    runtimeHostGranted,
  });

  it("suppresses CRDT only for an authenticated runtime-host grant", () => {
    expect(isRuntimeOnlySyncPeer({
      authKind: "paired",
      pairingRecord: pairingRecord(true),
      metadata,
    })).toBe(true);

    expect(isRuntimeOnlySyncPeer({
      authKind: "paired",
      pairingRecord: pairingRecord(false),
      metadata,
    })).toBe(false);
    expect(isRuntimeOnlySyncPeer({
      authKind: "bootstrap",
      pairingRecord: pairingRecord(true),
      metadata,
    })).toBe(false);
    expect(isRuntimeOnlySyncPeer({
      authKind: "paired",
      pairingRecord: pairingRecord(true),
      metadata: { ...metadata, capabilities: [] },
    })).toBe(false);
  });
});

describe("buildSyncProjectCatalogMessages", () => {
  it("keeps small catalogs as a single catalog message", () => {
    const project = createDiscoveryProject({ id: "project-small", rootPath: "/srv/small" });

    expect(buildSyncProjectCatalogMessages({
      projectCatalog: { projects: [project] },
      requestId: "catalog-small",
      compressionThresholdBytes: Number.MAX_SAFE_INTEGER,
    })).toEqual([{
      type: "project_catalog",
      payload: { projects: [project] },
      requestId: "catalog-small",
    }]);
  });

  it("chunks oversized fallback catalogs with stable request metadata", () => {
    const projects = Array.from({ length: 3 }, (_, index) =>
      createDiscoveryProject({
        id: `project-large-${index}`,
        rootPath: `/srv/${"x".repeat(130_000)}-${index}`,
      }));

    const messages = buildSyncProjectCatalogMessages({
      projectCatalog: { projects },
      requestId: "catalog-large",
      compressionThresholdBytes: Number.MAX_SAFE_INTEGER,
      maxProjectCatalogEnvelopeBytes: 512,
    });

    expect(messages.length).toBeGreaterThan(1);
    expect(messages.every((message) => message.type === "project_catalog_chunk")).toBe(true);
    expect(messages.every((message) => message.requestId === "catalog-large")).toBe(true);
    const payloads = messages.map((message) => message.payload as { catalogId: string; index: number; total: number; done: boolean; projects: SyncMobileProjectSummary[] });
    expect(new Set(payloads.map((payload) => payload.catalogId)).size).toBe(1);
    expect(payloads.map((payload) => payload.index)).toEqual([0, 1, 2]);
    expect(payloads.every((payload) => payload.total === messages.length)).toBe(true);
    expect(payloads.map((payload) => payload.done)).toEqual([false, false, true]);
    expect(payloads.flatMap((payload) => payload.projects).map((project) => project.id)).toEqual(projects.map((project) => project.id));
  });
});

function makeChange(dbVersion: number, seq: number, value = `value-${seq}`): CrsqlChangeRow {
  return {
    table: "kv",
    pk: `key-${seq}`,
    cid: "value",
    val: value,
    col_version: dbVersion,
    db_version: dbVersion,
    site_id: "site-host",
    cl: 1,
    seq,
  };
}

describe("selectChangesetBatchChunk", () => {
  it("keeps a single db_version together when the row limit would split it", () => {
    const changes = [
      ...Array.from({ length: 400 }, (_, seq) => makeChange(7, seq)),
      makeChange(8, 400),
    ];

    const chunk = selectChangesetBatchChunk({
      changes,
      fromDbVersion: 0,
      toDbVersion: 8,
      maxRows: 250,
      maxBytes: Number.MAX_SAFE_INTEGER,
    });

    expect(chunk?.changes).toHaveLength(400);
    expect(chunk?.changes.every((change) => change.db_version === 7)).toBe(true);
    expect(chunk?.toDbVersion).toBe(7);
  });

  it("does not spread an unbounded same-db_version chunk to compute the watermark", () => {
    const changes = Array.from({ length: 70_000 }, (_, seq) => makeChange(9, seq));

    const chunk = selectChangesetBatchChunk({
      changes,
      fromDbVersion: 0,
      toDbVersion: 9,
      maxRows: 250,
      maxBytes: Number.MAX_SAFE_INTEGER,
    });

    expect(chunk?.changes).toHaveLength(70_000);
    expect(chunk?.toDbVersion).toBe(9);
  });

  it("keeps a single db_version together when the byte limit would split it", () => {
    const largeValue = "x".repeat(180_000);
    const changes = [
      makeChange(4, 0, largeValue),
      makeChange(4, 1, largeValue),
      makeChange(5, 2, "next-version"),
    ];

    const chunk = selectChangesetBatchChunk({
      changes,
      fromDbVersion: 0,
      toDbVersion: 5,
      maxRows: 250,
      maxBytes: 256 * 1024,
    });

    expect(chunk?.changes).toEqual(changes.slice(0, 2));
    expect(chunk?.toDbVersion).toBe(4);
  });

  it("includes one oversized row so sync can keep making progress", () => {
    const oversizedChange = makeChange(4, 0, "x".repeat(1024));
    const nextChange = makeChange(5, 1, "next-version");

    const chunk = selectChangesetBatchChunk({
      changes: [oversizedChange, nextChange],
      fromDbVersion: 0,
      toDbVersion: 5,
      maxRows: 250,
      maxBytes: 16,
    });

    expect(chunk?.changes).toEqual([oversizedChange]);
    expect(chunk?.toDbVersion).toBe(4);
  });

  it("can advance an empty changeset when all changes were filtered locally", () => {
    const chunk = selectChangesetBatchChunk({
      changes: [],
      fromDbVersion: 3,
      toDbVersion: 4,
      maxRows: 250,
      maxBytes: 256 * 1024,
    });

    expect(chunk).toEqual({ changes: [], toDbVersion: 4 });
  });
});

describe("buildChangesetBatchPayload", () => {
  it("does not build sendable payloads with empty changes", () => {
    const payload = buildChangesetBatchPayload({
      deviceId: "device-1",
      reason: "broadcast",
      fromDbVersion: 3,
      toDbVersion: 4,
      changes: [],
      maxRows: 250,
      maxBytes: 256 * 1024,
    });

    expect(payload).toBeNull();
  });
});

describe("brain project actions fallback handler", () => {
  it("switches fallback responses to deflate only after hello negotiation", async () => {
    const { projectRoot, cleanup } = createTempProjectRoot();
    const secretsDir = path.join(projectRoot, "secrets");
    fs.mkdirSync(secretsDir, { recursive: true });
    const credentials = new EncryptedFileCredentialStore({
      secretsDir,
      keyMaterial: { read: () => null },
    });
    credentials.setSync("test.bootstrap", "bootstrap-token");
    const projects = Array.from({ length: 30 }, (_, index) => createDiscoveryProject({
      id: `project-${index}`,
      displayName: `Project ${index} ${"catalog-data ".repeat(20)}`,
    }));
    const handler = createBrainProjectActionsSyncHandler({
      logger: createDiscoveryLogger(),
      projectCatalogProvider: {
        listProjects: vi.fn(async () => ({ projects })),
        prepareProjectConnection: vi.fn(),
      },
      bootstrapCredentialStore: credentials,
      bootstrapTokenKey: "test.bootstrap",
      secretsDir,
      localDeviceIdPath: path.join(secretsDir, "device-id"),
      localSiteIdPath: path.join(secretsDir, "site-id"),
    });
    const server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
    server.on("connection", (ws, request) => handler({
      ws,
      remoteAddress: request.socket.remoteAddress ?? null,
      remotePort: request.socket.remotePort ?? null,
      transportOrigin: "direct",
    }));
    let client: WebSocket | null = null;
    try {
      await new Promise<void>((resolve, reject) => {
        server.once("listening", resolve);
        server.once("error", reject);
      });
      client = new WebSocket(`ws://127.0.0.1:${(server.address() as AddressInfo).port}`);
      const { envelopes } = trackClientEnvelopes(client);
      await new Promise<void>((resolve, reject) => {
        client!.once("open", resolve);
        client!.once("error", reject);
      });
      client.send(encodeSyncEnvelope({
        type: "hello",
        requestId: "compression-hello",
        payload: {
          peer: {
            deviceId: "ios-compression-device",
            deviceName: "Compression iPhone",
            platform: "iOS",
            deviceType: "phone",
            siteId: "ios-compression-site",
            dbVersion: 0,
          },
          auth: { kind: "bootstrap", token: "bootstrap-token" },
          compression: ["deflate"],
        },
      }));
      const hello = await waitForEnvelope(envelopes, "hello_ok", "compression-hello");
      expect(hello.compression).toBe("gzip");
      expect(hello.payload).toMatchObject({
        compression: { codec: "deflate", thresholdBytes: 512 },
      });

      client.send(encodeSyncEnvelope({
        type: "project_catalog_request",
        requestId: "compressed-catalog",
        payload: {},
      }));
      const catalog = await waitForEnvelope(envelopes, "project_catalog", "compressed-catalog");
      expect(catalog.compression).toBe("deflate");
      expect((catalog.payload as SyncProjectCatalogPayload).projects).toHaveLength(projects.length);
    } finally {
      client?.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      cleanup();
    }
  });

  it.each(["close", "account-switch"] as const)(
    "cancels deferred Relay verification on peer %s before fallback authentication commits",
    async (mode) => {
      const { projectRoot, cleanup } = createTempProjectRoot();
      const secretsDir = path.join(projectRoot, "secrets");
      const pairing = createSpoofedDesktopPairing(secretsDir);
      let currentUserId = "account-a";
      let resolveVerification!: (value: never) => void;
      const verification = new Promise<never>((resolve) => { resolveVerification = resolve; });
      const verify = vi.fn(async () => await verification);
      const handler = createBrainProjectActionsSyncHandler({
        logger: createDiscoveryLogger(),
        projectCatalogProvider: {
          listProjects: vi.fn(async () => ({ projects: [] })),
          prepareProjectConnection: vi.fn(),
        },
        bootstrapCredentialStore: new EncryptedFileCredentialStore({
          secretsDir,
          keyMaterial: { read: () => null },
        }),
        secretsDir,
        localDeviceIdPath: path.join(secretsDir, "sync-device-id"),
        localSiteIdPath: path.join(secretsDir, "sync-site-id"),
        accountAuthService: {
          getStatus: () => ({
            signedIn: true,
            userId: currentUserId,
            email: null,
            name: null,
            expiresAt: new Date(Date.now() + 5 * 60_000).toISOString(),
          }),
          getAccessToken: async () => "host-account-token",
        },
        getAccountAttestationConfig: () => ({
          issuer: "https://issuer.example",
          jwksUrl: "https://issuer.example/jwks",
          oauthClientId: "client-id",
        }),
        verifyAccountAttestation: verify,
      });
      const server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
      server.on("connection", (ws, request) => handler({
        ws,
        remoteAddress: request.socket.remoteAddress ?? null,
        remotePort: request.socket.remotePort ?? null,
        transportOrigin: "relay-bridge",
      }));
      let client: WebSocket | null = null;
      try {
        await new Promise<void>((resolve, reject) => {
          server.once("listening", resolve);
          server.once("error", reject);
        });
        const port = (server.address() as AddressInfo).port;
        client = new WebSocket(`ws://127.0.0.1:${port}`);
        const { envelopes } = trackClientEnvelopes(client);
        await new Promise<void>((resolve, reject) => {
          client!.once("open", resolve);
          client!.once("error", reject);
        });
        sendSpoofedPairedHello(client, pairing.helloPeer, pairing.secret, "client-account-token");
        await vi.waitFor(() => expect(verify).toHaveBeenCalledTimes(1));
        if (mode === "close") {
          client.close();
          await new Promise((resolve) => setTimeout(resolve, 25));
        } else currentUserId = "account-b";
        resolveVerification({
          userId: "account-a",
          expiresAtMs: Date.now() + 60_000,
        } as never);

        if (mode === "account-switch") {
          await expect(waitForEnvelope(envelopes, "hello_error", "spoofed-hello"))
            .resolves.toMatchObject({ payload: { code: "relay_account_required" } });
        } else {
          await new Promise((resolve) => setTimeout(resolve, 25));
          expect(envelopes.some((entry) => entry.type === "hello_ok")).toBe(false);
        }
      } finally {
        resolveVerification({ userId: "account-a", expiresAtMs: Date.now() + 60_000 } as never);
        client?.close();
        await new Promise<void>((resolve) => server.close(() => resolve()));
        cleanup();
      }
    },
  );

  it("does not send fallback hello_ok when the peer closes during deferred catalog load", async () => {
    const { projectRoot, cleanup } = createTempProjectRoot();
    const secretsDir = path.join(projectRoot, "secrets");
    fs.mkdirSync(secretsDir, { recursive: true });
    const credentials = new EncryptedFileCredentialStore({ secretsDir, keyMaterial: { read: () => null } });
    credentials.setSync("test.bootstrap", "bootstrap-token");
    let resolveCatalog!: () => void;
    const catalogGate = new Promise<void>((resolve) => { resolveCatalog = resolve; });
    const listProjects = vi.fn(async () => {
      await catalogGate;
      return { projects: [] };
    });
    const handler = createBrainProjectActionsSyncHandler({
      logger: createDiscoveryLogger(),
      projectCatalogProvider: { listProjects, prepareProjectConnection: vi.fn() },
      bootstrapCredentialStore: credentials,
      bootstrapTokenKey: "test.bootstrap",
      secretsDir,
      localDeviceIdPath: path.join(secretsDir, "device-id"),
      localSiteIdPath: path.join(secretsDir, "site-id"),
    });
    const server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
    server.on("connection", (ws, request) => handler({
      ws,
      remoteAddress: request.socket.remoteAddress ?? null,
      remotePort: request.socket.remotePort ?? null,
      transportOrigin: "direct",
    }));
    let client: WebSocket | null = null;
    try {
      await new Promise<void>((resolve, reject) => {
        server.once("listening", resolve);
        server.once("error", reject);
      });
      client = new WebSocket(`ws://127.0.0.1:${(server.address() as AddressInfo).port}`);
      const { envelopes } = trackClientEnvelopes(client);
      await new Promise<void>((resolve, reject) => {
        client!.once("open", resolve);
        client!.once("error", reject);
      });
      sendHello(client, "bootstrap-token");
      await vi.waitFor(() => expect(listProjects).toHaveBeenCalledTimes(1));
      client.close();
      await new Promise((resolve) => setTimeout(resolve, 25));
      resolveCatalog();
      await new Promise((resolve) => setTimeout(resolve, 25));
      expect(envelopes.some((entry) => entry.type === "hello_ok")).toBe(false);
    } finally {
      resolveCatalog();
      client?.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      cleanup();
    }
  });

  it("answers a sealed account challenge on a brain with no project: signed when well formed, readable when not", async () => {
    const { projectRoot, cleanup } = createTempProjectRoot();
    const secretsDir = path.join(projectRoot, "secrets");
    fs.mkdirSync(secretsDir, { recursive: true });
    const credentials = new EncryptedFileCredentialStore({ secretsDir, keyMaterial: { read: () => null } });
    credentials.setSync("test.bootstrap", "bootstrap-token");
    const handler = createBrainProjectActionsSyncHandler({
      logger: createDiscoveryLogger(),
      projectCatalogProvider: { listProjects: vi.fn(async () => ({ projects: [] })), prepareProjectConnection: vi.fn() },
      bootstrapCredentialStore: credentials,
      bootstrapTokenKey: "test.bootstrap",
      secretsDir,
      localDeviceIdPath: path.join(secretsDir, "device-id"),
      localSiteIdPath: path.join(secretsDir, "site-id"),
    });
    const server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
    server.on("connection", (ws, request) => handler({
      ws,
      remoteAddress: request.socket.remoteAddress ?? null,
      remotePort: request.socket.remotePort ?? null,
      transportOrigin: "direct",
    }));
    let client: WebSocket | null = null;
    let fresh: WebSocket | null = null;
    try {
      await new Promise<void>((resolve, reject) => {
        server.once("listening", resolve);
        server.once("error", reject);
      });
      client = new WebSocket(`ws://127.0.0.1:${(server.address() as AddressInfo).port}`);
      const { envelopes } = trackClientEnvelopes(client);
      await new Promise<void>((resolve, reject) => {
        client!.once("open", resolve);
        client!.once("error", reject);
      });
      // The first frame a desktop or phone sends when it adopts a machine over
      // sealed credentials. A fresh cloud box has no project yet, and it must
      // still answer, or no other machine on the account can reach it.
      const nonce = Buffer.alloc(32, 7);
      const ephemeral = generateX25519EphemeralKeyPair();
      client.send(encodeSyncEnvelope({
        type: "account_challenge",
        requestId: "adopt-challenge",
        payload: {
          v: 1,
          nonce: nonce.toString("base64"),
          clientEphemeralPublicKey: ephemeral.publicKeyRaw.toString("base64"),
        },
      }));
      const answer = await waitForEnvelope(envelopes, "account_challenge_ok", "adopt-challenge");
      const challenge = answer.payload as {
        hostDeviceId: string;
        ts: number;
        hostEphemeralPublicKey: string;
        signature: string;
        aead?: string;
      };
      const signing = createMachineIdentitySigningStore({
        filePath: path.join(secretsDir, "machine-identity-signing.json"),
      }).getOrCreate();
      expect(verifyEd25519(
        Buffer.from(signing.publicKeyRawBase64, "base64"),
        buildAdoptChallengeSignatureInput({
          hostDeviceId: challenge.hostDeviceId,
          nonce: nonce.toString("base64"),
          clientEphemeralPublicKey: ephemeral.publicKeyRaw.toString("base64"),
          hostEphemeralPublicKey: challenge.hostEphemeralPublicKey,
          ts: challenge.ts,
          ...(challenge.aead ? { aead: challenge.aead } : {}),
        }),
        Buffer.from(challenge.signature, "base64"),
      )).toBe(true);

      // A malformed one gets a readable refusal, never the generic invalid_hello.
      // On a fresh connection: this one already holds a challenge, and would
      // refuse a second before ever reading it.
      fresh = new WebSocket(`ws://127.0.0.1:${(server.address() as AddressInfo).port}`);
      const freshEnvelopes = trackClientEnvelopes(fresh).envelopes;
      await new Promise<void>((resolve, reject) => {
        fresh!.once("open", resolve);
        fresh!.once("error", reject);
      });
      fresh.send(encodeSyncEnvelope({
        type: "account_challenge",
        requestId: "bad-challenge",
        payload: { v: 1, nonce: "bm9uY2U=", clientEphemeralPublicKey: "a2V5" },
      }));
      const refusal = await waitForEnvelope(freshEnvelopes, "account_challenge_error", "bad-challenge");
      const message = (refusal.payload as { message?: string }).message?.trim() ?? "";
      expect(message).toBeTruthy();
      expect(message).not.toMatch(/already active/i);
      expect(freshEnvelopes.some((entry) => entry.type === "hello_error")).toBe(false);
    } finally {
      fresh?.close();
      client?.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      cleanup();
    }
  });

  it("closes a fallback Relay peer when its account proof expires", async () => {
    const { projectRoot, cleanup } = createTempProjectRoot();
    const secretsDir = path.join(projectRoot, "secrets");
    const pairing = createSpoofedDesktopPairing(secretsDir);
    const handler = createBrainProjectActionsSyncHandler({
      logger: createDiscoveryLogger(),
      projectCatalogProvider: {
        listProjects: vi.fn(async () => ({ projects: [] })),
        prepareProjectConnection: vi.fn(),
      },
      bootstrapCredentialStore: new EncryptedFileCredentialStore({
        secretsDir,
        keyMaterial: { read: () => null },
      }),
      secretsDir,
      localDeviceIdPath: path.join(secretsDir, "sync-device-id"),
      localSiteIdPath: path.join(secretsDir, "sync-site-id"),
      accountAuthService: {
        getStatus: () => ({
          signedIn: true,
          userId: "account-a",
          email: null,
          name: null,
          expiresAt: null,
        }),
        getAccessToken: async () => "host-account-token",
      },
      getAccountAttestationConfig: () => ({
        issuer: "https://issuer.example",
        jwksUrl: "https://issuer.example/jwks",
        oauthClientId: "client-id",
      }),
      verifyAccountAttestation: async () => ({
        userId: "account-a",
        expiresAtMs: Date.now() + 100,
      }) as never,
    });
    const server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
    server.on("connection", (ws, request) => handler({
      ws,
      remoteAddress: request.socket.remoteAddress ?? null,
      remotePort: request.socket.remotePort ?? null,
      transportOrigin: "relay-bridge",
    }));
    let client: WebSocket | null = null;
    try {
      await new Promise<void>((resolve, reject) => {
        server.once("listening", resolve);
        server.once("error", reject);
      });
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      client = new WebSocket(`ws://127.0.0.1:${port}`);
      const { envelopes } = trackClientEnvelopes(client);
      await new Promise<void>((resolve, reject) => {
        client!.once("open", resolve);
        client!.once("error", reject);
      });
      const closed = new Promise<{ code: number; reason: string }>((resolve) => {
        client!.once("close", (code, reason) => resolve({
          code,
          reason: reason.toString("utf8"),
        }));
      });
      sendSpoofedPairedHello(
        client,
        pairing.helloPeer,
        pairing.secret,
        "client-account-token",
      );
      await waitForEnvelope(envelopes, "hello_ok", "spoofed-hello");
      await expect(closed).resolves.toEqual({
        code: 4003,
        reason: "DAEX Relay account proof expired",
      });
    } finally {
      client?.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      cleanup();
    }
  });

  it("serves personal commands and chat streams with zero projects", async () => {
    const { projectRoot, cleanup } = createTempProjectRoot();
    const secretsDir = path.join(projectRoot, "secrets");
    fs.mkdirSync(secretsDir, { recursive: true });
    const transcriptPath = path.join(projectRoot, "personal-chat.jsonl");
    const transcriptEvent: AgentChatEventEnvelope = {
      sessionId: "personal-1",
      timestamp: "2026-04-23T10:00:00.000Z",
      sequence: 1,
      event: { type: "text", text: "personal transcript history" },
    };
    fs.writeFileSync(transcriptPath, `${JSON.stringify(transcriptEvent)}\n`);
    const credentialStore = new EncryptedFileCredentialStore({
      secretsDir,
      keyMaterial: { read: () => null },
    });
    credentialStore.setSync("test.bootstrap", "bootstrap-token");
    const logger = createDiscoveryLogger();
    const personalChatScope: PersonalChatScopeContract = {
      capabilities: vi.fn(() => ({
        version: 1 as const,
        actions: ["list", "terminalCreate", "saveTempAttachment"],
      })),
      call: vi.fn(async (action: unknown, args: unknown) => {
        if (
          action === "getEventHistoryPage"
          && (args as { beforeOffset?: number } | null)?.beforeOffset === 4_096
        ) {
          throw new Error("personal history unavailable");
        }
        return {
          action: action as PersonalChatAction,
          result: action === "getEventHistory"
            ? { events: [], truncated: false }
            : action === "getEventHistoryPage"
              ? {
                  sessionId: "personal-1",
                  events: [],
                  startOffset: 1_024,
                  hasMore: true,
                  sessionFound: true,
                }
              : [{ sessionId: "personal-1", surface: "personal" }],
        };
      }),
      streamEvents: vi.fn(async () => ({ events: [], nextCursor: 0, hasMore: false })),
      transcriptPath: vi.fn(async () => transcriptPath),
      isTurnActive: vi.fn(async () => true),
    };
    // A routed command that carries `tag` records when it starts and waits for its gate.
    const routedStarted: string[] = [];
    const routedGates = new Map<string, Promise<void>>();
    const executeRoutedCommand = vi.fn(async (payload: SyncCommandPayload & { projectId: string }) => {
      const tag = typeof payload.args.tag === "string" ? payload.args.tag : null;
      if (tag) {
        routedStarted.push(tag);
        await routedGates.get(tag);
        return { tag };
      }
      if (payload.action === "chat.fail") {
        throw Object.assign(new Error("coded route failure"), { code: "coded_failure" });
      }
      return { text: payload.args.text };
    });
    const handler = createBrainProjectActionsSyncHandler({
      logger,
      projectCatalogProvider: {
        listProjects: vi.fn(async () => ({ projects: [] })),
        prepareProjectConnection: vi.fn(async () => ({ ok: false, message: "No projects." })),
      },
      bootstrapCredentialStore: credentialStore,
      bootstrapTokenKey: "test.bootstrap",
      secretsDir,
      localDeviceIdPath: path.join(secretsDir, "sync-device-id"),
      localSiteIdPath: path.join(secretsDir, "sync-site-id"),
      pollIntervalMs: 100,
      personalChatScope,
      rosterProvider: { buildSnapshot: async () => [] },
      projectCommandRouter: {
        resolveProjectId: ({ projectId, projectRootPath }: { projectId?: string | null; projectRootPath?: string | null }) =>
          projectId ?? (projectRootPath === "/registered/project" ? "project-1" : null),
        listDescriptors: async () => [
          { action: "chat.send", scope: "project", policy: { viewerAllowed: true } },
          { action: "chat.fail", scope: "project", policy: { viewerAllowed: true } },
          { action: "macDesktop.capture", scope: "project", policy: { viewerAllowed: true } },
          { action: "appControl.launch", scope: "project", policy: { viewerAllowed: true } },
          { action: "analytics.capture", scope: "project", policy: { viewerAllowed: true } },
          { action: "chat.local", scope: "project", policy: { viewerAllowed: true, localOnly: true } },
        ] satisfies SyncRemoteCommandDescriptor[],
        getDescriptor: async (_projectId: string, action: string) =>
          ["chat.send", "chat.fail", "lanes.list"].includes(action)
            ? { action, scope: "project", policy: { viewerAllowed: true } }
            : null,
        execute: executeRoutedCommand,
      },
    });
    const server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
    server.on("connection", (ws, request) => handler({
      ws,
      remoteAddress: request.socket.remoteAddress ?? null,
      remotePort: request.socket.remotePort ?? null,
      transportOrigin: "direct",
    }));
    let client: WebSocket | null = null;
    try {
      await new Promise<void>((resolve, reject) => {
        server.once("listening", () => resolve());
        server.once("error", reject);
      });
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      client = new WebSocket(`ws://127.0.0.1:${port}`);
      const { envelopes } = trackClientEnvelopes(client);
      await new Promise<void>((resolve, reject) => {
        client!.once("open", () => resolve());
        client!.once("error", reject);
      });
      sendHello(client, "bootstrap-token");
      const hello = await waitForValue(
        () => envelopes.find((envelope) => envelope.type === "hello_ok"),
        "personal fallback hello",
      );
      expect(hello.payload).toMatchObject({
        projects: [],
        features: {
          commandRouting: {
            actions: expect.arrayContaining([
              expect.objectContaining({ action: "personalChats.list", scope: "runtime" }),
              expect.objectContaining({ action: "personalChats.terminalCreate", scope: "runtime" }),
              expect.objectContaining({ action: "personalChats.streamEvents", scope: "runtime" }),
            ]),
          },
        },
      });
      const rosterPeer = await connectPeer(port, "bootstrap-token", "descriptor-roster-peer", {
        syncRole: "roster",
      });
      const rosterHello = rosterPeer.envelopes.find((envelope) => envelope.type === "hello_ok");
      expect(rosterHello?.payload).toMatchObject({ projects: [] });
      const advertisedActions = (rosterHello?.payload as {
        features: { commandRouting: { actions: Array<{ action: string }> } };
      }).features.commandRouting.actions.map(({ action }) => action);
      expect(advertisedActions).toContain("chat.send");
      expect(advertisedActions).not.toEqual(expect.arrayContaining([
        "macDesktop.capture",
        "appControl.launch",
        "analytics.capture",
        "chat.local",
      ]));
      rosterPeer.ws.close();

      const routeCommand = (
        requestId: string,
        payload: Record<string, unknown>,
      ) => client!.send(encodeSyncEnvelope({ type: "command", requestId, payload }));
      routeCommand("route-first", {
        commandId: "route-retry-1",
        projectId: "project-1",
        action: "chat.send",
        args: { text: "send once" },
      });
      const firstRouteResult = await waitForEnvelope(envelopes, "command_result", "route-first");
      expect(firstRouteResult.payload).toMatchObject({
        commandId: "route-retry-1",
        ok: true,
        result: { text: "send once" },
      });
      routeCommand("route-retry", {
        commandId: "route-retry-1",
        projectId: "project-1",
        action: "chat.send",
        args: { text: "send once" },
      });
      await waitForEnvelope(envelopes, "command_result", "route-retry");
      expect(executeRoutedCommand).toHaveBeenCalledTimes(1);
      routeCommand("route-mismatch", {
        commandId: "route-retry-1",
        projectId: "project-1",
        action: "chat.send",
        args: { text: "different payload" },
      });
      const mismatch = await waitForEnvelope(envelopes, "command_result", "route-mismatch");
      expect(mismatch.payload).toMatchObject({ error: { code: "duplicate_command_mismatch" } });
      routeCommand("route-root-only", {
        commandId: "route-root-only",
        projectRootPath: "/registered/project",
        action: "chat.send",
        args: {},
      });
      const rootOnly = await waitForEnvelope(envelopes, "command_result", "route-root-only");
      expect(rootOnly.payload).toMatchObject({ error: { code: "missing_project" } });
      routeCommand("route-unsupported", {
        commandId: "route-unsupported",
        projectId: "project-1",
        action: "unknown.action",
        args: {},
      });
      const unsupported = await waitForEnvelope(envelopes, "command_result", "route-unsupported");
      expect(unsupported.payload).toMatchObject({ error: { code: "unsupported_command" } });
      routeCommand("route-coded-error", {
        commandId: "route-coded-error",
        projectId: "project-1",
        action: "chat.fail",
        args: {},
      });
      const codedError = await waitForEnvelope(envelopes, "command_result", "route-coded-error");
      expect(codedError.payload).toMatchObject({ error: { code: "coded_failure" } });
      expect(executeRoutedCommand).toHaveBeenCalledTimes(2);

      // Routed reads run a few at a time behind the last write: a read sent
      // after a write waits for it, and two reads do not wait for each other.
      let releaseWrite!: () => void;
      let releaseFirstRead!: () => void;
      routedGates.set("write", new Promise<void>((resolve) => { releaseWrite = resolve; }));
      routedGates.set("read-1", new Promise<void>((resolve) => { releaseFirstRead = resolve; }));
      routeCommand("order-write", { commandId: "order-write", projectId: "project-1", action: "chat.send", args: { tag: "write" } });
      routeCommand("order-read-1", { commandId: "order-read-1", projectId: "project-1", action: "lanes.list", args: { tag: "read-1" } });
      routeCommand("order-read-2", { commandId: "order-read-2", projectId: "project-1", action: "lanes.list", args: { tag: "read-2" } });
      client.send(encodeSyncEnvelope({
        type: "command",
        requestId: "order-probe",
        payload: { commandId: "order-probe", action: "personalChats.list", args: {} },
      }));
      // The socket handles envelopes in order: the probe's answer means both reads were received.
      await waitForEnvelope(envelopes, "command_result", "order-probe");
      expect(routedStarted).toEqual(["write"]);
      releaseWrite();
      await expect(waitForEnvelope(envelopes, "command_result", "order-write"))
        .resolves.toMatchObject({ payload: { ok: true, result: { tag: "write" } } });
      await waitForValue(() => routedStarted.includes("read-2") || undefined, "second routed read while the first runs");
      expect(routedStarted).toEqual(["write", "read-1", "read-2"]);
      await expect(waitForEnvelope(envelopes, "command_result", "order-read-2"))
        .resolves.toMatchObject({ payload: { ok: true, result: { tag: "read-2" } } });
      releaseFirstRead();
      await expect(waitForEnvelope(envelopes, "command_result", "order-read-1"))
        .resolves.toMatchObject({ payload: { ok: true, result: { tag: "read-1" } } });

      client.send(encodeSyncEnvelope({
        type: "command",
        requestId: "personal-list-request",
        payload: {
          commandId: "personal-list",
          action: "personalChats.list",
          args: {},
        },
      }));
      const result = await waitForEnvelope(envelopes, "command_result", "personal-list-request");
      expect(result.payload).toMatchObject({
        commandId: "personal-list",
        ok: true,
        result: [{ sessionId: "personal-1", surface: "personal" }],
      });

      client.send(encodeSyncEnvelope({
        type: "chat_subscribe",
        requestId: "personal-subscribe",
        payload: { sessionId: "personal-1", chatScope: "personal" },
      }));
      const snapshot = await waitForEnvelope(envelopes, "chat_subscribe", "personal-subscribe");
      expect(snapshot.payload).toMatchObject({
        sessionId: "personal-1",
        events: [transcriptEvent],
        turnActive: true,
      });

      client.send(encodeSyncEnvelope({
        type: "chat_history",
        requestId: "personal-history",
        payload: {
          sessionId: "personal-1",
          chatScope: "personal",
          beforeOffset: 2_048,
        },
      }));
      const historyPage = await waitForEnvelope(envelopes, "chat_history", "personal-history");
      expect(historyPage.payload).toMatchObject({
        sessionId: "personal-1",
        events: [transcriptEvent],
        startOffset: 0,
        hasMore: false,
        sessionFound: true,
      });

      client.send(encodeSyncEnvelope({
        type: "chat_history",
        requestId: "personal-history-failed",
        payload: {
          sessionId: "personal-1",
          chatScope: "personal",
          beforeOffset: 4_096,
        },
      }));
      const failedHistoryPage = await waitForEnvelope(
        envelopes,
        "chat_history",
        "personal-history-failed",
      );
      expect(failedHistoryPage.payload).toMatchObject({
        sessionId: "personal-1",
        events: [transcriptEvent],
        hasMore: false,
        sessionFound: true,
      });
      expect(personalChatScope.call).not.toHaveBeenCalledWith("getEventHistoryPage", expect.anything());

      client.send(encodeSyncEnvelope({
        type: "chat_history",
        requestId: "unsupported-project-history",
        payload: {
          sessionId: "project-1",
          beforeOffset: 2_048,
        },
      }));
      const unsupportedPage = await waitForEnvelope(
        envelopes,
        "chat_history",
        "unsupported-project-history",
      );
      expect(unsupportedPage.payload).toMatchObject({
        sessionId: "project-1",
        startOffset: 2_048,
        unavailable: true,
      });
      const event: AgentChatEventEnvelope = {
        sessionId: "personal-1",
        timestamp: "2026-07-09T12:00:00.000Z",
        sequence: 1,
        event: { type: "text", text: "hello from fallback" },
      };
      fs.appendFileSync(transcriptPath, `${JSON.stringify(event)}\n`);
      const streamed = await waitForValue(
        () => envelopes.find((envelope) =>
          envelope.type === "chat_event"
          && (envelope.payload as AgentChatEventEnvelope).event.type === "text"
        ),
        "personal fallback chat event",
      );
      expect(streamed.payload).toMatchObject({ sessionId: "personal-1", sequence: 1 });
    } finally {
      try { client?.close(); } catch {}
      await new Promise<void>((resolve) => server.close(() => resolve()));
      cleanup();
    }
  });

  it("does not send a second switch result if post-response project completion fails", async () => {
    const { projectRoot, cleanup } = createTempProjectRoot();
    const secretsDir = path.join(projectRoot, "secrets");
    fs.mkdirSync(secretsDir, { recursive: true });
    const credentialStore = new EncryptedFileCredentialStore({
      secretsDir,
      keyMaterial: { read: () => null },
    });
    credentialStore.setSync("test.bootstrap", "bootstrap-token");

    const project = createDiscoveryProject({
      id: "project-1",
      rootPath: projectRoot,
      isOpen: true,
    });
    const logger = createDiscoveryLogger();
    const handler = createBrainProjectActionsSyncHandler({
      logger,
      projectCatalogProvider: {
        listProjects: vi.fn(async () => ({ projects: [project] })),
        prepareProjectConnection: vi.fn(async () => ({
          ok: true,
          project,
          connection: null,
        })),
        completeProjectConnection: vi.fn(async () => {
          throw new Error("activation failed");
        }),
      },
      bootstrapCredentialStore: credentialStore,
      bootstrapTokenKey: "test.bootstrap",
      secretsDir,
      localDeviceIdPath: path.join(secretsDir, "sync-device-id"),
      localSiteIdPath: path.join(secretsDir, "sync-site-id"),
    });
    const server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
    server.on("connection", (ws, request) => {
      handler({
        ws,
        remoteAddress: request.socket.remoteAddress ?? null,
        remotePort: request.socket.remotePort ?? null,
        transportOrigin: "direct",
      });
    });

    let client: WebSocket | null = null;
    try {
      await new Promise<void>((resolve, reject) => {
        server.once("listening", () => resolve());
        server.once("error", reject);
      });
      const address = server.address();
      expect(typeof address).toBe("object");
      const port = typeof address === "object" && address ? address.port : 0;
      expect(port).toBeGreaterThan(0);

      client = new WebSocket(`ws://127.0.0.1:${port}`);
      const { envelopes } = trackClientEnvelopes(client);
      await new Promise<void>((resolve, reject) => {
        client!.once("open", () => resolve());
        client!.once("error", reject);
      });
      sendHello(client, "bootstrap-token");
      await waitForValue(
        () => envelopes.find((envelope) => envelope.type === "hello_ok"),
        "fallback hello_ok",
      );

      client.send(encodeSyncEnvelope({
        type: "project_switch_request",
        requestId: "switch-1",
        payload: { projectId: "project-1" },
      }));
      const result = await waitForEnvelope(envelopes, "project_switch_result", "switch-1");
      expect(result.payload).toMatchObject({ ok: true });

      await new Promise((resolve) => setTimeout(resolve, 100));
      const switchResults = envelopes.filter(
        (envelope) => envelope.type === "project_switch_result" && envelope.requestId === "switch-1",
      );
      expect(switchResults).toHaveLength(1);
      expect(logger.warn).toHaveBeenCalledWith(
        "sync_brain.project_switch_failed",
        expect.objectContaining({ message: "activation failed" }),
      );
    } finally {
      try {
        client?.close();
      } catch {
        // ignore
      }
      await new Promise<void>((resolve) => server.close(() => resolve()));
      cleanup();
    }
  });

  it.each([
    { switchOk: true, handedOverAfterAnswer: false },
    { switchOk: false, handedOverAfterAnswer: true },
  ])(
    "keeps a project socket until its switch is answered when the project host attaches mid-switch (ok=$switchOk)",
    async ({ switchOk, handedOverAfterAnswer }) => {
      const { projectRoot, cleanup } = createTempProjectRoot();
      const secretsDir = path.join(projectRoot, "secrets");
      fs.mkdirSync(secretsDir, { recursive: true });
      const credentialStore = new EncryptedFileCredentialStore({
        secretsDir,
        keyMaterial: { read: () => null },
      });
      credentialStore.setSync("test.bootstrap", "bootstrap-token");
      const project = createDiscoveryProject({ id: "project-1", rootPath: projectRoot, isOpen: true });

      let hostAttached = false;
      const attachListeners: Array<() => void> = [];
      let finishPrepare: () => void = () => {};
      let markPrepareStarted: () => void = () => {};
      const prepareStarted = new Promise<void>((resolve) => { markPrepareStarted = resolve; });
      const prepareProjectConnection = vi.fn(() => new Promise<SyncProjectSwitchResultPayload>((resolve) => {
        finishPrepare = () => resolve(switchOk
          ? { ok: true, project, connection: null }
          : { ok: false, project, connection: null, message: "not now" });
        markPrepareStarted();
      }));

      const handler = createBrainProjectActionsSyncHandler({
        logger: createDiscoveryLogger(),
        projectCatalogProvider: {
          listProjects: vi.fn(async () => ({ projects: [project] })),
          prepareProjectConnection,
        },
        bootstrapCredentialStore: credentialStore,
        bootstrapTokenKey: "test.bootstrap",
        secretsDir,
        localDeviceIdPath: path.join(secretsDir, "sync-device-id"),
        localSiteIdPath: path.join(secretsDir, "sync-site-id"),
        projectHostAttached: () => hostAttached,
        onProjectHostAttached: (listener) => {
          attachListeners.push(listener);
          return () => {};
        },
        activateProjectHost: async () => {},
      });
      const server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
      server.on("connection", (ws, request) => {
        handler({
          ws,
          remoteAddress: request.socket.remoteAddress ?? null,
          remotePort: request.socket.remotePort ?? null,
          transportOrigin: "direct",
        });
      });

      let client: WebSocket | null = null;
      try {
        await new Promise<void>((resolve, reject) => {
          server.once("listening", () => resolve());
          server.once("error", reject);
        });
        const address = server.address();
        const port = typeof address === "object" && address ? address.port : 0;
        client = new WebSocket(`ws://127.0.0.1:${port}`);
        const { envelopes } = trackClientEnvelopes(client);
        const closed = new Promise<number>((resolve) => client!.once("close", (code) => resolve(code)));
        await new Promise<void>((resolve, reject) => {
          client!.once("open", () => resolve());
          client!.once("error", reject);
        });
        sendHello(client, "bootstrap-token");
        await waitForValue(() => envelopes.find((envelope) => envelope.type === "hello_ok"), "brain hello_ok");

        client.send(encodeSyncEnvelope({
          type: "project_switch_request",
          requestId: "switch-1",
          payload: { projectId: "project-1" },
        }));
        await prepareStarted;
        // The project host attaches while the switch is still being prepared.
        hostAttached = true;
        for (const listener of attachListeners) listener();
        finishPrepare();

        const result = await waitForEnvelope(envelopes, "project_switch_result", "switch-1");
        expect(result.payload).toMatchObject({ ok: switchOk });
        if (handedOverAfterAnswer) {
          await expect(closed).resolves.toBe(1012);
        } else {
          // Still this ingress's socket: a later request is answered on it.
          client.send(encodeSyncEnvelope({ type: "project_catalog_request", requestId: "catalog-1", payload: {} }));
          await waitForEnvelope(envelopes, "project_catalog", "catalog-1");
          expect(client.readyState).toBe(WebSocket.OPEN);
        }
      } finally {
        client?.close();
        await new Promise<void>((resolve) => server.close(() => resolve()));
        cleanup();
      }
    },
  );

  it("refuses rpc/fwd when a PIN-authorized brain pairing request merely claims desktop", async () => {
    const { projectRoot, cleanup } = createTempProjectRoot();
    const secretsDir = path.join(projectRoot, "secrets");
    const pairing = createSpoofedDesktopPairing(secretsDir);
    const handler = createBrainProjectActionsSyncHandler({
      logger: createDiscoveryLogger(),
      projectCatalogProvider: {
        listProjects: vi.fn(async () => ({ projects: [] })),
        prepareProjectConnection: vi.fn(),
      },
      bootstrapCredentialStore: new EncryptedFileCredentialStore({
        secretsDir,
        keyMaterial: { read: () => null },
      }),
      secretsDir,
      localDeviceIdPath: path.join(secretsDir, "sync-device-id"),
      localSiteIdPath: path.join(secretsDir, "sync-site-id"),
    });
    const server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
    server.on("connection", (ws, request) => {
      handler({
        ws,
        remoteAddress: request.socket.remoteAddress ?? null,
        remotePort: request.socket.remotePort ?? null,
        transportOrigin: "direct",
      });
    });
    let client: WebSocket | null = null;
    try {
      await new Promise<void>((resolve, reject) => {
        server.once("listening", resolve);
        server.once("error", reject);
      });
      const address = server.address();
      expect(typeof address).toBe("object");
      const port = typeof address === "object" && address ? address.port : 0;
      expect(port).toBeGreaterThan(0);
      client = new WebSocket(`ws://127.0.0.1:${port}`);
      const { envelopes } = trackClientEnvelopes(client);
      await new Promise<void>((resolve, reject) => {
        client!.once("open", resolve);
        client!.once("error", reject);
      });
      sendSpoofedPairedHello(client, pairing.helloPeer, pairing.secret);
      await expectSpoofedRuntimeChannelRefused(client, envelopes);
    } finally {
      client?.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      cleanup();
    }
  });

  it("rate-limits failed PIN pairing attempts before a project host owns the listener", async () => {
    const { projectRoot, cleanup } = createTempProjectRoot();
    const secretsDir = path.join(projectRoot, "secrets");
    fs.mkdirSync(secretsDir, { recursive: true });
    const pinPath = path.join(secretsDir, "sync-pin.json");
    createSyncPinStore({ filePath: pinPath }).setPin("428193");

    const logger = createDiscoveryLogger();
    const bootstrapTokenPath = path.join(secretsDir, "sync-bootstrap-token");
    const handler = createBrainProjectActionsSyncHandler({
      logger,
      projectCatalogProvider: {
        listProjects: vi.fn(async () => ({ projects: [] })),
        prepareProjectConnection: vi.fn(async () => ({
          ok: false,
          message: "No hosted project is ready.",
        })),
      },
      bootstrapCredentialStore: new EncryptedFileCredentialStore({
        secretsDir,
        keyMaterial: { read: () => null },
      }),
      secretsDir,
      localDeviceIdPath: path.join(secretsDir, "sync-device-id"),
      localSiteIdPath: path.join(secretsDir, "sync-site-id"),
    });
    expect(fs.existsSync(bootstrapTokenPath)).toBe(false);
    expect(fs.existsSync(path.join(secretsDir, "credentials.json.enc"))).toBe(true);
    const server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
    server.on("connection", (ws, request) => {
      handler({
        ws,
        remoteAddress: request.socket.remoteAddress ?? null,
        remotePort: request.socket.remotePort ?? null,
        transportOrigin: "direct",
      });
    });

    try {
      await new Promise<void>((resolve, reject) => {
        server.once("listening", () => resolve());
        server.once("error", reject);
      });
      const address = server.address();
      expect(typeof address).toBe("object");
      const port = typeof address === "object" && address ? address.port : 0;
      expect(port).toBeGreaterThan(0);

      const sendPairingRequest = async (requestId: string, code: string, deviceId: string) => {
        const ws = new WebSocket(`ws://127.0.0.1:${port}`);
        const envelopes: ParsedSyncEnvelope[] = [];
        ws.on("message", (raw) => {
          envelopes.push(parseSyncEnvelope(wsDataToText(raw)));
        });
        await new Promise<void>((resolve, reject) => {
          ws.once("open", () => resolve());
          ws.once("error", reject);
        });
        const closed = new Promise<{ code: number; reason: string }>((resolve) => {
          ws.once("close", (closeCode, reason) => {
            resolve({ code: closeCode, reason: reason.toString("utf8") });
          });
        });
        ws.send(encodeSyncEnvelope({
          type: "pairing_request",
          requestId,
          payload: {
            code,
            peer: {
              deviceId,
              deviceName: "Fallback iPhone",
              platform: "iOS",
              deviceType: "phone",
              siteId: `${deviceId}-site`,
              dbVersion: 0,
            },
          },
        }));
        const response = await waitForValue(
          () => envelopes.find((envelope) => envelope.type === "pairing_result"),
          `pairing_result ${requestId}`,
        );
        return {
          payload: response.payload as {
            ok: boolean;
            error?: { code?: string; message?: string };
          },
          closed: await closed,
        };
      };

      for (let attempt = 0; attempt < PAIR_FAILURE_THRESHOLD; attempt += 1) {
        const failed = await sendPairingRequest(`bad-pin-${attempt}`, "000000", `ios-bad-${attempt}`);
        expect(failed.payload.ok).toBe(false);
        expect(failed.payload.error?.code).toBe("invalid_pin");
        expect(failed.closed.code).toBe(4003);
      }

      const limited = await sendPairingRequest("bad-pin-cooldown", "000000", "ios-rate-limited");
      expect(limited.payload.ok).toBe(false);
      expect(limited.payload.error?.code).toBe("pairing_failed");
      expect(limited.payload.error?.message).toMatch(/Too many failed PIN attempts/i);
      expect(limited.closed.code).toBe(4004);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      cleanup();
    }
  });
});

function createDiscoveryLogger() {
  return {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  };
}

function createTempProjectRoot(): { projectRoot: string; cleanup: () => void } {
  const projectRoot = fs.mkdtempSync(path.join(os.tmpdir(), "ade-sync-discovery-"));
  return {
    projectRoot,
    cleanup: () => fs.rmSync(projectRoot, { recursive: true, force: true }),
  };
}

function createSpoofedDesktopPairing(secretsDir: string) {
  fs.mkdirSync(secretsDir, { recursive: true });
  const pinPath = path.join(secretsDir, "sync-pin.json");
  const pairingSecretsPath = path.join(secretsDir, "sync-paired-devices.json");
  const pinStore = createSyncPinStore({ filePath: pinPath });
  pinStore.setPin("428193");
  const recordedPeer = {
    deviceId: "spoofed-mobile-1",
    deviceName: "Self-claimed desktop",
    platform: "macOS",
    deviceType: "desktop",
    siteId: "spoofed-mobile-site-1",
    dbVersion: 0,
  } satisfies SyncPeerMetadata;
  const { secret } = createSyncPairingStore({
    filePath: pairingSecretsPath,
    pinStore,
  }).pairPeer(recordedPeer, "428193");
  return {
    pairingSecretsPath,
    pinPath,
    pinStore,
    secret,
    helloPeer: {
      ...recordedPeer,
      deviceName: "Self-claimed desktop",
    } satisfies SyncPeerMetadata,
  };
}

function sendSpoofedPairedHello(
  client: WebSocket,
  peer: SyncPeerMetadata,
  secret: string,
  relayAccountToken?: string,
): void {
  client.send(encodeSyncEnvelope({
    type: "hello",
    requestId: "spoofed-hello",
    payload: {
      peer,
      auth: {
        kind: "paired",
        deviceId: peer.deviceId,
        secret,
        relayAccountToken,
      },
    },
  }));
}

async function expectSpoofedRuntimeChannelRefused(
  client: WebSocket,
  envelopes: ParsedSyncEnvelope[],
): Promise<void> {
  const hello = await waitForEnvelope(envelopes, "hello_ok", "spoofed-hello");
  expect(hello.payload).toMatchObject({
    features: { rpcChannel: false, portForward: false },
  });
  client.send(encodeSyncEnvelope({
    type: "rpc_open",
    payload: { channelId: "spoofed-rpc" },
  }));
  client.send(encodeSyncEnvelope({
    type: "fwd_open",
    payload: { forwardId: "spoofed-forward", host: "127.0.0.1", port: 4173 },
  }));
  const rpcClose = await waitForValue(
    () => envelopes.find((envelope) =>
      envelope.type === "rpc_close"
      && (envelope.payload as { channelId?: unknown }).channelId === "spoofed-rpc"),
    "spoofed rpc_close",
  );
  const forwardClose = await waitForValue(
    () => envelopes.find((envelope) =>
      envelope.type === "fwd_close"
      && (envelope.payload as { forwardId?: unknown }).forwardId === "spoofed-forward"),
    "spoofed fwd_close",
  );
  expect(rpcClose.payload).toMatchObject({
    reason: "Runtime channel is only available to desktop clients.",
  });
  expect(forwardClose.payload).toMatchObject({
    reason: "Runtime channel is only available to desktop clients.",
  });
}

function createDiscoveryProject(overrides: Partial<SyncMobileProjectSummary>): SyncMobileProjectSummary {
  return {
    id: "project-1",
    displayName: "Project",
    rootPath: "/srv/project",
    defaultBaseRef: "main",
    lastOpenedAt: "2026-05-10T12:00:00.000Z",
    laneCount: 0,
    isAvailable: true,
    isCached: true,
    isOpen: false,
    ...overrides,
  };
}

function publishedAnnouncements(): BonjourPublishArgs[] {
  return publishMock.mock.calls.map(([payload]) => payload as BonjourPublishArgs);
}

function createHostArgs(projectRoot: string, projects: SyncMobileProjectSummary[]) {
  return {
    db: {
      sync: {
        getSiteId: () => "site-host-1",
        getDbVersion: () => 7,
        discardUnpublishedChangesForTables: () => {},
      },
    },
    logger: createDiscoveryLogger(),
    projectRoot,
    port: 0,
    discoveryEnabled: true,
    runtimeKind: "headless" as const,
    runtimeVersion: "2.0.0",
    heartbeatIntervalMs: 60_000,
    pollIntervalMs: 60_000,
    brainStatusIntervalMs: 60_000,
    pinStore: {
      getPin: () => null,
      hasPin: () => false,
      verifyPin: () => false,
      setPin: vi.fn(),
      clearPin: vi.fn(),
    },
    deviceRegistryService: {
      ensureLocalDevice: () => ({
        deviceId: "host-device-1",
        siteId: "host-site-1",
        name: "ADE Build Host",
        platform: "linux",
        deviceType: "vps",
        createdAt: "2026-05-10T12:00:00.000Z",
        updatedAt: "2026-05-10T12:00:00.000Z",
        lastSeenAt: "2026-05-10T12:00:00.000Z",
        lastHost: "build-host.local",
        lastPort: 8787,
        tailscaleIp: "100.64.0.10",
        ipAddresses: ["192.168.1.50"],
        metadata: { tailscaleDnsName: "ade-build.tailnet.ts.net." },
      }),
    },
    fileService: {},
    laneService: {
      list: vi.fn().mockResolvedValue([]),
      create: vi.fn(),
      archive: vi.fn(),
    },
    prService: {
      listAll: vi.fn().mockResolvedValue([]),
      getDetail: vi.fn(),
      getStatus: vi.fn(),
      getChecks: vi.fn(),
      getReviews: vi.fn(),
      getComments: vi.fn(),
      getFiles: vi.fn(),
      createFromLane: vi.fn(),
      land: vi.fn(),
      closePr: vi.fn(),
      requestReviewers: vi.fn(),
    },
    sessionService: {
      list: () => [],
      get: () => null,
      readTranscriptTail: async () => "",
    },
    ptyService: {
      create: vi.fn(),
      readTranscriptTail: vi.fn(async () => ""),
      hasLivePty: () => true,
      enrichSessions: (rows: unknown[]) => rows,
    },
    computerUseArtifactBrokerService: {
      listArtifacts: () => [],
    },
    projectCatalogProvider: {
      listProjects: vi.fn(async () => ({ projects })),
      prepareProjectConnection: vi.fn(),
    },
  };
}

describe("sync host account authentication", () => {
  const issuer = "https://sync-host-clerk.test";
  const oauthClientId = "sync-host-client";
  const ownerUserId = "user_sync_owner";
  let jwksServer: Server;
  let jwksUrl = "";
  let signingKey: Awaited<ReturnType<typeof generateKeyPair>>["privateKey"];

  beforeAll(async () => {
    const keyPair = await generateKeyPair("RS256", { extractable: true });
    signingKey = keyPair.privateKey;
    const publicJwk = await exportJWK(keyPair.publicKey);
    const jwks = { keys: [{ ...publicJwk, alg: "RS256", kid: "sync-host-test-key", use: "sig" }] };
    jwksServer = createServer((_request, response) => {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify(jwks));
    });
    await new Promise<void>((resolve, reject) => {
      jwksServer.once("error", reject);
      jwksServer.listen(0, "127.0.0.1", resolve);
    });
    jwksUrl = `http://127.0.0.1:${(jwksServer.address() as AddressInfo).port}/jwks`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve, reject) => {
      jwksServer.close((error) => error ? reject(error) : resolve());
    });
  });

  async function mintAccountToken(
    sub = ownerUserId,
    expiresInSeconds = 600,
  ): Promise<string> {
    const now = Math.floor(Date.now() / 1000);
    return new SignJWT({})
      .setProtectedHeader({ alg: "RS256", kid: "sync-host-test-key" })
      .setIssuer(issuer)
      .setSubject(sub)
      .setAudience(oauthClientId)
      .setIssuedAt(now)
      .setExpirationTime(now + expiresInSeconds)
      .sign(signingKey);
  }

  function makeDpopKeyPair() {
    const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
    const jwk = publicKey.export({ format: "jwk" }) as { x: string; y: string };
    const publicKeyX963 = Buffer.concat([
      Buffer.from([4]),
      Buffer.from(jwk.x, "base64url"),
      Buffer.from(jwk.y, "base64url"),
    ]).toString("base64");
    return { privateKey, publicKeyX963 };
  }

  function signAccountDpop(args: {
    privateKey: ReturnType<typeof makeDpopKeyPair>["privateKey"];
    publicKeyX963: string;
    deviceId: string;
    accountToken: string;
    advertisedPublicKeyX963?: string;
    signedDeviceId?: string;
  }) {
    const timestamp = Math.floor(Date.now() / 1000);
    const nonce = `account-${args.deviceId}-${Math.random()}`;
    const challenge = buildSyncDpopChallenge({
      deviceId: args.signedDeviceId ?? args.deviceId,
      secretSha256Hex: sha256Hex(args.accountToken),
      timestamp,
      nonce,
    });
    return {
      publicKey: args.advertisedPublicKeyX963 ?? args.publicKeyX963,
      timestamp,
      nonce,
      signature: createSign("sha256")
        .update(challenge, "utf8")
        .sign(args.privateKey)
        .toString("base64"),
    };
  }

  function signPairedDpop(args: {
    privateKey: ReturnType<typeof makeDpopKeyPair>["privateKey"];
    publicKeyX963: string;
    deviceId: string;
    secret: string;
  }) {
    const timestamp = Math.floor(Date.now() / 1000);
    const nonce = `paired-${args.deviceId}-${Math.random()}`;
    const challenge = buildSyncDpopChallenge({
      deviceId: args.deviceId,
      secretSha256Hex: sha256Hex(args.secret),
      timestamp,
      nonce,
    });
    return {
      publicKey: args.publicKeyX963,
      timestamp,
      nonce,
      signature: createSign("sha256")
        .update(challenge, "utf8")
        .sign(args.privateKey)
        .toString("base64"),
    };
  }

  function signRelayReauthorization(args: {
    privateKey: ReturnType<typeof makeDpopKeyPair>["privateKey"];
    deviceId: string;
    relayAccountToken: string;
    challenge: string;
    nonce?: string;
  }) {
    const timestamp = Math.floor(Date.now() / 1_000);
    const nonce = args.nonce ?? `relay-${args.deviceId}-${Math.random()}`;
    const canonical = buildRelayReauthorizationChallenge({
      deviceId: args.deviceId,
      relayAccountTokenSha256: sha256RelayToken(args.relayAccountToken),
      challenge: args.challenge,
      timestamp,
      nonce,
    });
    return {
      timestamp,
      nonce,
      signature: createSign("sha256")
        .update(canonical, "utf8")
        .sign(args.privateKey)
        .toString("base64"),
    };
  }

  function accountDependencies(signedIn = true) {
    return {
      accountAuthService: {
        getStatus: () => ({
          signedIn,
          userId: signedIn ? ownerUserId : null,
          email: null,
          name: null,
          expiresAt: null,
        }),
        getAccessToken: async () => {
          if (!signedIn) throw new Error("Signed out");
          return "host-account-lease";
        },
      },
      getAccountAttestationConfig: () => ({
        issuer,
        jwksUrl,
        oauthClientId,
      }),
    };
  }

  async function openAccountClient(port: number, relayBridgeProof?: string | null) {
    const ws = new WebSocket(`ws://127.0.0.1:${port}`, relayBridgeProof
      ? { headers: { [SYNC_RELAY_BRIDGE_PROOF_HEADER]: relayBridgeProof } }
      : undefined);
    const tracked = trackClientEnvelopes(ws);
    await new Promise<void>((resolve, reject) => {
      ws.once("open", resolve);
      ws.once("error", reject);
    });
    return { ws, ...tracked };
  }

  function sendAccountHello(args: {
    ws: WebSocket;
    peer: SyncPeerMetadata;
    accountToken: string;
    dpop?: ReturnType<typeof signAccountDpop> | null;
    runtimeHostGrant?: string | null;
  }): void {
    args.ws.send(encodeSyncEnvelope({
      type: "hello",
      payload: {
        peer: args.peer,
        auth: {
          kind: "account",
          deviceId: args.peer.deviceId,
          accountToken: args.accountToken,
          dpop: args.dpop ?? null,
          runtimeHostGrant: args.runtimeHostGrant ?? null,
        },
      },
    }));
  }

  function sendPairedHello(args: {
    ws: WebSocket;
    peer: SyncPeerMetadata;
    secret: string;
    dpop: ReturnType<typeof signPairedDpop>;
    relayAccountToken?: string | null;
  }): void {
    args.ws.send(encodeSyncEnvelope({
      type: "hello",
      payload: {
        peer: args.peer,
        auth: {
          kind: "paired",
          deviceId: args.peer.deviceId,
          secret: args.secret,
          dpop: args.dpop,
          relayAccountToken: args.relayAccountToken ?? null,
        },
      },
    }));
  }

  it("authenticates a signed sealed account hello over direct transport and seals hello_ok", async () => {
    const { projectRoot, cleanup } = createTempProjectRoot();
    const secretsDir = path.join(projectRoot, ".ade", "secrets");
    const pinStore = createSyncPinStore({ filePath: path.join(secretsDir, "sync-pin.json") });
    const pairingSecretsPath = path.join(secretsDir, "sync-paired-devices.json");
    const pairingStore = createSyncPairingStore({ filePath: pairingSecretsPath, pinStore });
    const machineIdentitySigningStore = createMachineIdentitySigningStore({
      filePath: path.join(secretsDir, "machine-identity-signing.json"),
    });
    const baseArgs = createHostArgs(projectRoot, []);
    let adoptNow = Date.now();
    const host = createSyncHostService({
      ...baseArgs,
      ...accountDependencies(),
      pinStore,
      pairingStore,
      pairingSecretsPath,
      machineIdentitySigningStore,
      adoptNow: () => adoptNow,
      discoveryEnabled: false,
      deviceRegistryService: {
        ...baseArgs.deviceRegistryService,
        upsertPeerMetadata: vi.fn(),
      },
    } as unknown as Parameters<typeof createSyncHostService>[0]);
    const clients: Array<Awaited<ReturnType<typeof openAccountClient>>> = [];
    const issueChallenge = async (
      client: Awaited<ReturnType<typeof openAccountClient>>,
      requestId: string,
      supportedAeads?: string[],
    ) => {
      const nonce = Buffer.alloc(32, requestId.length);
      const ephemeral = generateX25519EphemeralKeyPair();
      client.ws.send(encodeSyncEnvelope({
        type: "account_challenge",
        requestId,
        payload: {
          v: 1,
          nonce: nonce.toString("base64"),
          clientEphemeralPublicKey: ephemeral.publicKeyRaw.toString("base64"),
          ...(supportedAeads ? { supportedAeads } : {}),
        },
      }));
      const envelope = await waitForValue(
        () => client.envelopes.find((entry) =>
          entry.type === "account_challenge_ok" && entry.requestId === requestId
        ),
        `${requestId} challenge`,
      );
      const payload = envelope.payload as {
        v: number;
        hostDeviceId: string;
        ts: number;
        hostEphemeralPublicKey: string;
        signature: string;
        aead?: string;
      };
      const canonical = buildAdoptChallengeSignatureInput({
        hostDeviceId: payload.hostDeviceId,
        nonce: nonce.toString("base64"),
        clientEphemeralPublicKey: ephemeral.publicKeyRaw.toString("base64"),
        hostEphemeralPublicKey: payload.hostEphemeralPublicKey,
        ts: payload.ts,
        ...(payload.aead ? { aead: payload.aead } : {}),
      });
      expect(verifyEd25519(
        Buffer.from(
          machineIdentitySigningStore.getOrCreate().publicKeyRawBase64,
          "base64",
        ),
        canonical,
        Buffer.from(payload.signature, "base64"),
      )).toBe(true);
      return {
        payload,
        sessionKey: deriveAdoptSessionKey({
          privateKey: ephemeral.privateKey,
          peerPublicKeyRaw: Buffer.from(payload.hostEphemeralPublicKey, "base64"),
          nonce,
        }),
      };
    };

    try {
      const port = await host.waitUntilListening();
      const client = await openAccountClient(port);
      clients.push(client);
      const challenge = await issueChallenge(client, "sealed-direct");
      expect(challenge.payload).toMatchObject({
        v: 1,
        hostDeviceId: "host-device-1",
        ts: adoptNow,
      });
      expect(challenge.payload).not.toHaveProperty("aead");
      const duplicateEphemeral = generateX25519EphemeralKeyPair();
      client.ws.send(encodeSyncEnvelope({
        type: "account_challenge",
        requestId: "duplicate-challenge",
        payload: {
          v: 1,
          nonce: Buffer.alloc(32, 9).toString("base64"),
          clientEphemeralPublicKey:
            duplicateEphemeral.publicKeyRaw.toString("base64"),
        },
      }));
      const duplicateChallenge = await waitForValue(
        () => client.envelopes.find((entry) =>
          entry.type === "account_challenge_error"
          && entry.requestId === "duplicate-challenge"
        ),
        "duplicate challenge rejection",
      );
      expect(duplicateChallenge.payload).toMatchObject({
        message: expect.stringMatching(/already active/i),
      });

      const accountToken = await mintAccountToken();
      const dpopKey = makeDpopKeyPair();
      const peer = {
        deviceId: "sealed-direct-device",
        deviceName: "Sealed direct device",
        platform: "macOS",
        deviceType: "desktop",
        siteId: "sealed-direct-site",
        dbVersion: 0,
        appVersion: "1.8.0",
      } satisfies SyncPeerMetadata;
      const accountAuth = {
        deviceId: peer.deviceId,
        accountToken,
        dpop: signAccountDpop({
          privateKey: dpopKey.privateKey,
          publicKeyX963: dpopKey.publicKeyX963,
          deviceId: peer.deviceId,
          accountToken,
        }),
      };
      client.ws.send(encodeSyncEnvelope({
        type: "hello",
        requestId: "sealed-hello",
        payload: {
          peer,
          auth: {
            kind: "account_sealed",
            v: 1,
            deviceId: peer.deviceId,
            sealed: seal(
              challenge.sessionKey,
              buildAdoptHelloAad(challenge.payload.hostDeviceId, peer.deviceId),
              Buffer.from(JSON.stringify(accountAuth)),
            ),
          },
        },
      }));
      const sealedHelloOk = await waitForValue(
        () => client.envelopes.find((entry) =>
          entry.type === "hello_ok" && entry.requestId === "sealed-hello"
        ),
        "sealed direct hello_ok",
      );
      expect(sealedHelloOk.payload).toMatchObject({
        v: 1,
        sealed: expect.any(String),
      });
      const openedHelloOk = JSON.parse(unseal(
        challenge.sessionKey,
        buildAdoptHelloOkAad(challenge.payload.hostDeviceId, peer.deviceId),
        (sealedHelloOk.payload as { sealed: string }).sealed,
      ).toString("utf8")) as {
        brain: { deviceId: string };
        connectionTransport: string;
        accountPairing: { deviceId: string; secret: string };
      };
      expect(openedHelloOk).toMatchObject({
        brain: { deviceId: "host-device-1" },
        connectionTransport: "direct",
        accountPairing: {
          deviceId: peer.deviceId,
          secret: expect.any(String),
        },
      });
      expect(pairingStore.authenticate(
        peer.deviceId,
        openedHelloOk.accountPairing.secret,
      )).toBe(true);
      expect(baseArgs.logger.warn).toHaveBeenCalledWith(
        "sync_host.legacy_adoption_aead_unbound",
        {
          deviceId: peer.deviceId,
          clientVersion: "1.8.0",
          aead: "chacha20-poly1305",
          transportOrigin: "direct",
        },
      );
      expect(baseArgs.logger.warn.mock.calls.some(
        ([message]) => message === "sync_host.account_auth_requires_relay",
      )).toBe(false);

      const aesClient = await openAccountClient(port);
      clients.push(aesClient);
      const aesChallenge = await issueChallenge(
        aesClient,
        "aes-challenge",
        ["aes-256-gcm"],
      );
      expect(aesChallenge.payload.aead).toBe("aes-256-gcm");
      const aesPeer = {
        ...peer,
        deviceId: "sealed-aes-device",
        siteId: "sealed-aes-site",
      };
      const aesAccountAuth = {
        deviceId: aesPeer.deviceId,
        accountToken,
        dpop: signAccountDpop({
          privateKey: dpopKey.privateKey,
          publicKeyX963: dpopKey.publicKeyX963,
          deviceId: aesPeer.deviceId,
          accountToken,
        }),
      };
      aesClient.ws.send(encodeSyncEnvelope({
        type: "hello",
        requestId: "sealed-aes-hello",
        payload: {
          peer: aesPeer,
          auth: {
            kind: "account_sealed",
            v: 1,
            deviceId: aesPeer.deviceId,
            sealed: seal(
              aesChallenge.sessionKey,
              buildAdoptHelloAad(
                aesChallenge.payload.hostDeviceId,
                aesPeer.deviceId,
              ),
              Buffer.from(JSON.stringify(aesAccountAuth)),
              undefined,
              "aes-256-gcm",
            ),
          },
        },
      }));
      const aesSealedHelloOk = await waitForValue(
        () => aesClient.envelopes.find((entry) =>
          entry.type === "hello_ok" && entry.requestId === "sealed-aes-hello"
        ),
        "AES sealed direct hello_ok",
      );
      const aesOpenedHelloOk = JSON.parse(unseal(
        aesChallenge.sessionKey,
        buildAdoptHelloOkAad(
          aesChallenge.payload.hostDeviceId,
          aesPeer.deviceId,
        ),
        (aesSealedHelloOk.payload as { sealed: string }).sealed,
        "aes-256-gcm",
      ).toString("utf8")) as {
        brain: { deviceId: string };
        accountPairing: { deviceId: string; secret: string };
      };
      expect(aesOpenedHelloOk).toMatchObject({
        brain: { deviceId: "host-device-1" },
        accountPairing: {
          deviceId: aesPeer.deviceId,
          secret: expect.any(String),
        },
      });
      expect(pairingStore.authenticate(
        aesPeer.deviceId,
        aesOpenedHelloOk.accountPairing.secret,
      )).toBe(true);
      expect(baseArgs.logger.warn.mock.calls.filter(
        ([message]) => message === "sync_host.legacy_adoption_aead_unbound",
      )).toHaveLength(1);

      // A paired device that presents, inside the sealed payload, the secret
      // it holds keeps it: nothing is minted, so no lost reply can strand it.
      const keptSecret = openedHelloOk.accountPairing.secret;
      const keptClient = await openAccountClient(port);
      clients.push(keptClient);
      const keptChallenge = await issueChallenge(keptClient, "sealed-kept");
      keptClient.ws.send(encodeSyncEnvelope({
        type: "hello",
        requestId: "sealed-kept-hello",
        payload: {
          peer,
          auth: {
            kind: "account_sealed",
            v: 1,
            deviceId: peer.deviceId,
            sealed: seal(
              keptChallenge.sessionKey,
              buildAdoptHelloAad(keptChallenge.payload.hostDeviceId, peer.deviceId),
              Buffer.from(JSON.stringify({
                ...accountAuth,
                dpop: signAccountDpop({
                  privateKey: dpopKey.privateKey,
                  publicKeyX963: dpopKey.publicKeyX963,
                  deviceId: peer.deviceId,
                  accountToken,
                }),
                pairedSecret: keptSecret,
              })),
            ),
          },
        },
      }));
      const keptHelloOk = await waitForValue(
        () => keptClient.envelopes.find((entry) =>
          entry.type === "hello_ok" && entry.requestId === "sealed-kept-hello"
        ),
        "sealed kept-secret hello_ok",
      );
      const keptOpened = JSON.parse(unseal(
        keptChallenge.sessionKey,
        buildAdoptHelloOkAad(keptChallenge.payload.hostDeviceId, peer.deviceId),
        (keptHelloOk.payload as { sealed: string }).sealed,
      ).toString("utf8")) as { brain: { deviceId: string }; accountPairing?: unknown };
      expect(keptOpened.brain.deviceId).toBe("host-device-1");
      expect(keptOpened).not.toHaveProperty("accountPairing");
      expect(pairingStore.verifySecret(peer.deviceId, keptSecret)).toBe("committed");
      expect(pairingStore.hasPendingRotation(peer.deviceId)).toBe(false);

      const plainClient = await openAccountClient(port);
      clients.push(plainClient);
      const plainPeer = {
        ...peer,
        deviceId: "plain-direct-device",
        siteId: "plain-direct-site",
      };
      sendAccountHello({
        ws: plainClient.ws,
        peer: plainPeer,
        accountToken,
        dpop: signAccountDpop({
          privateKey: dpopKey.privateKey,
          publicKeyX963: dpopKey.publicKeyX963,
          deviceId: plainPeer.deviceId,
          accountToken,
        }),
      });
      await waitForValue(
        () => plainClient.envelopes.find((entry) => entry.type === "hello_error"),
        "plain direct account rejection",
      );
      expect(baseArgs.logger.warn.mock.calls.some(
        ([message]) => message === "sync_host.account_auth_requires_relay",
      )).toBe(true);

      const noChallengeClient = await openAccountClient(port);
      clients.push(noChallengeClient);
      noChallengeClient.ws.send(encodeSyncEnvelope({
        type: "hello",
        requestId: "missing-challenge",
        payload: {
          peer: { ...peer, deviceId: "missing-challenge-device" },
          auth: {
            kind: "account_sealed",
            v: 1,
            deviceId: "missing-challenge-device",
            sealed: Buffer.alloc(28).toString("base64"),
          },
        },
      }));
      const missingChallenge = await waitForValue(
        () => noChallengeClient.envelopes.find((entry) =>
          entry.type === "hello_error" && entry.requestId === "missing-challenge"
        ),
        "missing challenge rejection",
      );
      expect(missingChallenge.payload).toMatchObject({
        code: "invalid_hello",
        message: expect.stringMatching(/challenge is required/i),
      });

      const expiredClient = await openAccountClient(port);
      clients.push(expiredClient);
      await issueChallenge(expiredClient, "expired-challenge");
      adoptNow += 60_001;
      expiredClient.ws.send(encodeSyncEnvelope({
        type: "hello",
        requestId: "expired-hello",
        payload: {
          peer: { ...peer, deviceId: "expired-challenge-device" },
          auth: {
            kind: "account_sealed",
            v: 1,
            deviceId: "expired-challenge-device",
            sealed: Buffer.alloc(28).toString("base64"),
          },
        },
      }));
      const expired = await waitForValue(
        () => expiredClient.envelopes.find((entry) =>
          entry.type === "hello_error" && entry.requestId === "expired-hello"
        ),
        "expired challenge rejection",
      );
      expect(expired.payload).toMatchObject({
        code: "invalid_hello",
        message: expect.stringMatching(/expired/i),
      });

      const corruptClient = await openAccountClient(port);
      clients.push(corruptClient);
      await issueChallenge(corruptClient, "corrupt-sealed-challenge");
      corruptClient.ws.send(encodeSyncEnvelope({
        type: "hello",
        requestId: "corrupt-sealed-hello",
        payload: {
          peer: { ...peer, deviceId: "corrupt-sealed-device" },
          auth: {
            kind: "account_sealed",
            v: 1,
            deviceId: "corrupt-sealed-device",
            sealed: Buffer.alloc(28).toString("base64"),
          },
        },
      }));
      const corruptSealed = await waitForValue(
        () => corruptClient.envelopes.find((entry) =>
          entry.type === "hello_error" && entry.requestId === "corrupt-sealed-hello"
        ),
        "corrupt sealed hello rejection",
      );
      expect(corruptSealed.payload).toMatchObject({
        code: "invalid_hello",
        message: expect.stringMatching(/could not be opened/i),
      });
      expect(baseArgs.logger.warn).toHaveBeenCalledWith(
        "sync_host.account_sealed_open_failed",
        expect.objectContaining({
          aead: "chacha20-poly1305",
          transportOrigin: "direct",
        }),
      );

      const incompatibleClient = await openAccountClient(port);
      clients.push(incompatibleClient);
      const incompatibleEphemeral = generateX25519EphemeralKeyPair();
      incompatibleClient.ws.send(encodeSyncEnvelope({
        type: "account_challenge",
        requestId: "incompatible-aead",
        payload: {
          v: 1,
          nonce: Buffer.alloc(32, 11).toString("base64"),
          clientEphemeralPublicKey:
            incompatibleEphemeral.publicKeyRaw.toString("base64"),
          supportedAeads: ["future-aead"],
        },
      }));
      const incompatible = await waitForValue(
        () => incompatibleClient.envelopes.find((entry) =>
          entry.type === "account_challenge_error"
          && entry.requestId === "incompatible-aead"
        ),
        "incompatible AEAD rejection",
      );
      expect(incompatible.payload).toEqual({
        message:
          "No compatible account adoption cipher is available. Update DAEX on both devices.",
      });
      expect(incompatibleClient.envelopes.some(
        (entry) => entry.type === "account_challenge_ok",
      )).toBe(false);
      incompatibleClient.ws.send(encodeSyncEnvelope({
        type: "account_challenge",
        requestId: "incompatible-aead-repeat",
        payload: {
          v: 1,
          nonce: Buffer.alloc(32, 12).toString("base64"),
          clientEphemeralPublicKey:
            incompatibleEphemeral.publicKeyRaw.toString("base64"),
          supportedAeads: ["future-aead"],
        },
      }));
      await waitForValue(
        () => incompatibleClient.envelopes.find((entry) =>
          entry.type === "account_challenge_error"
          && entry.requestId === "incompatible-aead-repeat"
        ),
        "repeated incompatible AEAD rejection",
      );
      expect(baseArgs.logger.warn.mock.calls.filter(
        ([event]) => event === "sync_host.account_challenge_cipher_incompatible",
      )).toHaveLength(1);

      // Well-formed challenges only trigger a public signature and are the
      // normal adoption operation, so they must NEVER trip the abuse throttle —
      // otherwise a few normal relay adoptions (all sharing the loopback origin)
      // would lock every adopter out. Issue several in a row; all are admitted.
      for (let index = 0; index < 8; index += 1) {
        const okClient = await openAccountClient(port);
        clients.push(okClient);
        await issueChallenge(okClient, `well-formed-${index}`);
      }

      // Only MALFORMED challenges (genuine abuse signals) count toward the
      // limiter. Five trip the cooldown; the sixth is throttled — and once
      // tripped, even a subsequent well-formed challenge is refused.
      const sendMalformedChallenge = (
        client: Awaited<ReturnType<typeof openAccountClient>>,
        requestId: string,
      ): void => {
        client.ws.send(encodeSyncEnvelope({
          type: "account_challenge",
          requestId,
          payload: { v: 1, nonce: "not-32-bytes", clientEphemeralPublicKey: "bad" },
        }));
      };
      for (let index = 0; index < PAIR_FAILURE_THRESHOLD; index += 1) {
        const badClient = await openAccountClient(port);
        clients.push(badClient);
        sendMalformedChallenge(badClient, `malformed-${index}`);
        await waitForValue(
          () => badClient.envelopes.find((entry) =>
            entry.type === "account_challenge_error"
            && entry.requestId === `malformed-${index}`
          ),
          `malformed-${index} rejection`,
        );
      }
      const throttledClient = await openAccountClient(port);
      clients.push(throttledClient);
      const throttledEphemeral = generateX25519EphemeralKeyPair();
      throttledClient.ws.send(encodeSyncEnvelope({
        type: "account_challenge",
        requestId: "rate-throttled",
        payload: {
          v: 1,
          nonce: Buffer.alloc(32, 10).toString("base64"),
          clientEphemeralPublicKey:
            throttledEphemeral.publicKeyRaw.toString("base64"),
        },
      }));
      const throttled = await waitForValue(
        () => throttledClient.envelopes.find((entry) =>
          entry.type === "account_challenge_error"
          && entry.requestId === "rate-throttled"
        ),
        "challenge issuance throttle",
      );
      expect(throttled.payload).toMatchObject({
        message: expect.stringMatching(/too many failed authentication attempts/i),
      });
    } finally {
      for (const client of clients) client.ws.close();
      await host.dispose();
      cleanup();
    }
  });

  it("commits exactly one concurrent account hello winner for the same connection attempt", async () => {
    const { projectRoot, cleanup } = createTempProjectRoot();
    const secretsDir = path.join(projectRoot, ".ade", "secrets");
    const pinStore = createSyncPinStore({ filePath: path.join(secretsDir, "sync-pin.json") });
    const pairingSecretsPath = path.join(secretsDir, "sync-paired-devices.json");
    const pairingStore = createSyncPairingStore({ filePath: pairingSecretsPath, pinStore });
    const listener = createSharedSyncListener({ bindHost: "127.0.0.1" });
    const baseArgs = createHostArgs(projectRoot, []);
    const accountToken = await mintAccountToken();
    const attestation = await verifyClerkAccountAttestation({
      token: accountToken,
      expectedUserId: ownerUserId,
      config: { issuer, jwksUrl, oauthClientId },
    });
    let verifierCalls = 0;
    let releaseVerifier!: () => void;
    const verifierGate = new Promise<void>((resolve) => { releaseVerifier = resolve; });
    const pairCommit = vi.spyOn(pairingStore, "pairPeerViaAccount");
    const host = createSyncHostService({
      ...baseArgs,
      ...accountDependencies(),
      pinStore,
      pairingStore,
      pairingSecretsPath,
      sharedListener: listener,
      discoveryEnabled: false,
      verifyAccountAttestation: vi.fn(async () => {
        verifierCalls += 1;
        if (verifierCalls === 2) releaseVerifier();
        await verifierGate;
        return attestation;
      }),
      deviceRegistryService: {
        ...baseArgs.deviceRegistryService,
        upsertPeerMetadata: vi.fn(),
      },
    } as unknown as Parameters<typeof createSyncHostService>[0]);
    const clients: Array<Awaited<ReturnType<typeof openAccountClient>>> = [];
    try {
      const port = await host.waitUntilListening();
      const keys = makeDpopKeyPair();
      const attempt = { id: "parallel-account-race", startedAtMs: Date.now() };
      const peer = {
        deviceId: "parallel-account-device",
        deviceName: "Parallel account device",
        platform: "iOS",
        deviceType: "phone",
        siteId: "parallel-account-site",
        dbVersion: 0,
        connectionAttempt: attempt,
      } satisfies SyncPeerMetadata;
      for (let index = 0; index < 2; index += 1) {
        const client = await openAccountClient(port, listener.getRelayBridgeProof());
        clients.push(client);
        sendAccountHello({
          ws: client.ws,
          peer: { ...peer, siteId: `${peer.siteId}-${index}` },
          accountToken,
          dpop: signAccountDpop({
            privateKey: keys.privateKey,
            publicKeyX963: keys.publicKeyX963,
            deviceId: peer.deviceId,
            accountToken,
          }),
        });
      }

      await waitForValue(
        () => clients.flatMap((client) => client.envelopes)
          .filter((envelope) => envelope.type === "hello_ok" || envelope.type === "hello_error").length === 2
          ? true
          : null,
        "concurrent account race results",
      );
      const helloOks = clients.flatMap((client) => client.envelopes)
        .filter((envelope) => envelope.type === "hello_ok");
      const helloErrors = clients.flatMap((client) => client.envelopes)
        .filter((envelope) => envelope.type === "hello_error");
      expect(helloOks).toHaveLength(1);
      expect(helloErrors).toHaveLength(1);
      expect(helloErrors[0]?.payload).toMatchObject({ code: "connection_attempt_superseded" });
      expect(pairCommit).toHaveBeenCalledTimes(1);
      const winnerSecret = (helloOks[0]?.payload as { accountPairing?: { secret?: string } }).accountPairing?.secret;
      expect(winnerSecret).toEqual(expect.any(String));
      expect(pairingStore.authenticate(peer.deviceId, winnerSecret!)).toBe(true);
    } finally {
      pairCommit.mockRestore();
      for (const client of clients) client.ws.close();
      await host.dispose();
      await listener.close();
      cleanup();
    }
  });

  it("invalidates a timed-out account hello before its deferred verifier can mutate pairing state", async () => {
    const { projectRoot, cleanup } = createTempProjectRoot();
    const secretsDir = path.join(projectRoot, ".ade", "secrets");
    const pinStore = createSyncPinStore({ filePath: path.join(secretsDir, "sync-pin.json") });
    const pairingSecretsPath = path.join(secretsDir, "sync-paired-devices.json");
    const pairingStore = createSyncPairingStore({ filePath: pairingSecretsPath, pinStore });
    const listener = createSharedSyncListener({ bindHost: "127.0.0.1" });
    const baseArgs = createHostArgs(projectRoot, []);
    const accountToken = await mintAccountToken();
    const attestation = await verifyClerkAccountAttestation({
      token: accountToken,
      expectedUserId: ownerUserId,
      config: { issuer, jwksUrl, oauthClientId },
    });
    let releaseVerifier!: () => void;
    const verifierGate = new Promise<void>((resolve) => { releaseVerifier = resolve; });
    const verify = vi.fn(async () => {
      await verifierGate;
      return attestation;
    });
    const host = createSyncHostService({
      ...baseArgs,
      ...accountDependencies(),
      pinStore,
      pairingSecretsPath,
      sharedListener: listener,
      discoveryEnabled: false,
      messageTimeoutMs: 100,
      verifyAccountAttestation: verify,
      deviceRegistryService: {
        ...baseArgs.deviceRegistryService,
        upsertPeerMetadata: vi.fn(),
      },
    } as unknown as Parameters<typeof createSyncHostService>[0]);
    let client: Awaited<ReturnType<typeof openAccountClient>> | null = null;
    try {
      const peer = {
        deviceId: "timed-out-account-device",
        deviceName: "Timed out account device",
        platform: "iOS",
        deviceType: "phone",
        siteId: "timed-out-account-site",
        dbVersion: 0,
        connectionAttempt: { id: "timed-out-attempt", startedAtMs: Date.now() },
      } satisfies SyncPeerMetadata;
      const keys = makeDpopKeyPair();
      client = await openAccountClient(await host.waitUntilListening(), listener.getRelayBridgeProof());
      sendAccountHello({
        ws: client.ws,
        peer,
        accountToken,
        dpop: signAccountDpop({
          privateKey: keys.privateKey,
          publicKeyX963: keys.publicKeyX963,
          deviceId: peer.deviceId,
          accountToken,
        }),
      });
      await vi.waitFor(() => expect(verify).toHaveBeenCalledTimes(1));
      await new Promise((resolve) => setTimeout(resolve, 150));
      releaseVerifier();
      await new Promise((resolve) => setTimeout(resolve, 25));

      expect(pairingStore.getPairingRecord(peer.deviceId)).toBeNull();
      expect(client.envelopes.some((envelope) => envelope.type === "hello_ok")).toBe(false);
    } finally {
      releaseVerifier();
      client?.ws.close();
      await host.dispose();
      await listener.close();
      cleanup();
    }
  });

  it("keeps direct desktop PIN capability separate from Relay and phone pairing", async () => {
    const { projectRoot, cleanup } = createTempProjectRoot();
    const secretsDir = path.join(projectRoot, ".ade", "secrets");
    const pinStore = createSyncPinStore({ filePath: path.join(secretsDir, "sync-pin.json") });
    pinStore.setPin("428193");
    const pairingSecretsPath = path.join(secretsDir, "sync-paired-devices.json");
    const bootstrapTokenPath = path.join(secretsDir, "sync-bootstrap-token");
    const pairingStore = createSyncPairingStore({ filePath: pairingSecretsPath, pinStore });
    const listener = createSharedSyncListener({ bindHost: "127.0.0.1" });
    const baseArgs = createHostArgs(projectRoot, []);
    const logger = createDiscoveryLogger();
    const host = createSyncHostService({
      ...baseArgs,
      logger,
      ...accountDependencies(),
      pinStore,
      pairingSecretsPath,
      bootstrapTokenPath,
      sharedListener: listener,
      discoveryEnabled: false,
      deviceRegistryService: {
        ...baseArgs.deviceRegistryService,
        upsertPeerMetadata: vi.fn(),
      },
    } as unknown as Parameters<typeof createSyncHostService>[0]);
    const clients: Array<Awaited<ReturnType<typeof openAccountClient>>> = [];
    const pair = async (args: {
      deviceId: string;
      relay: boolean;
      relayAccountToken?: string | null;
      deviceType?: "desktop" | "phone";
    }) => {
      const client = await openAccountClient(
        await host.waitUntilListening(),
        args.relay ? listener.getRelayBridgeProof() : null,
      );
      clients.push(client);
      client.ws.send(encodeSyncEnvelope({
        type: "pairing_request",
        requestId: `pair-${args.deviceId}`,
        payload: {
          code: "428193",
          peer: {
            deviceId: args.deviceId,
            deviceName: args.deviceId,
            platform: args.deviceType === "phone" ? "iOS" : "macOS",
            deviceType: args.deviceType ?? "desktop",
            siteId: `${args.deviceId}-site`,
            dbVersion: 0,
          },
          relayAccountToken: args.relayAccountToken ?? null,
        },
      }));
      return await waitForValue(
        () => client.envelopes.find((envelope) => envelope.type === "pairing_result"),
        `pairing result ${args.deviceId}`,
      );
    };

    try {
      const missing = await pair({ deviceId: "relay-missing-account", relay: true });
      expect(missing.payload).toMatchObject({
        ok: false,
        error: { code: "relay_account_required" },
      });
      expect(pairingStore.getPairingRecord("relay-missing-account")).toBeNull();

      const wrongUser = await pair({
        deviceId: "relay-other-account",
        relay: true,
        relayAccountToken: await mintAccountToken("user_someone_else"),
      });
      expect(wrongUser.payload).toMatchObject({
        ok: false,
        error: { code: "relay_account_required" },
      });
      expect(pairingStore.getPairingRecord("relay-other-account")).toBeNull();

      const direct = await pair({ deviceId: "direct-no-account", relay: false });
      expect(direct.payload).toMatchObject({ ok: true });
      expect(pairingStore.getPairingRecord("direct-no-account")).toMatchObject({
        peerDeviceType: "desktop",
        runtimeHostGranted: true,
      });

      const directPhone = await pair({
        deviceId: "direct-phone",
        relay: false,
        deviceType: "phone",
      });
      expect(directPhone.payload).toMatchObject({ ok: true });
      expect(pairingStore.getPairingRecord("direct-phone")).toMatchObject({
        peerDeviceType: "phone",
        runtimeHostGranted: false,
      });

      const sameAccount = await pair({
        deviceId: "relay-same-account",
        relay: true,
        relayAccountToken: await mintAccountToken(),
      });
      expect(sameAccount.payload).toMatchObject({ ok: true });
      expect(pairingStore.getPairingRecord("relay-same-account")).toMatchObject({
        peerDeviceType: "desktop",
        runtimeHostGranted: false,
      });

      const bootstrapClient = await openAccountClient(
        await host.waitUntilListening(),
        listener.getRelayBridgeProof(),
      );
      clients.push(bootstrapClient);
      bootstrapClient.ws.send(encodeSyncEnvelope({
        type: "hello",
        requestId: "legacy-bootstrap-over-relay",
        payload: {
          peer: {
            deviceId: "legacy-relay-peer",
            deviceName: "Legacy Relay peer",
            platform: "iOS",
            // Anyone who reaches the port can send this; the log must stay bounded.
            deviceType: "x".repeat(200_000),
            siteId: "legacy-relay-site",
            dbVersion: 0,
          },
          auth: {
            kind: "bootstrap",
            token: fs.readFileSync(bootstrapTokenPath, "utf8").trim(),
          },
        },
      }));
      const bootstrapRejected = await waitForValue(
        () => bootstrapClient.envelopes.find((envelope) => envelope.type === "hello_error"),
        "legacy Relay bootstrap rejection",
      );
      expect(bootstrapRejected.payload).toMatchObject({
        code: "relay_account_required",
        message: "Sign in with the same DAEX account on both machines.",
      });
      const rejection = vi.mocked(logger.warn).mock.calls.find(([event]) => event === "sync_host.hello_rejected")?.[1];
      expect(rejection).toMatchObject({ code: "relay_account_required", authKind: "bootstrap" });
      expect(String(rejection?.deviceType).length).toBeLessThanOrEqual(32);
      expect(JSON.stringify(rejection)).not.toContain("legacy-relay-peer");
    } finally {
      for (const client of clients) client.ws.close();
      await host.dispose();
      await listener.close();
      cleanup();
    }
  });

  it("adopts through an authenticated relay handoff and returns credentials for ordinary paired DPoP", async () => {
    const { projectRoot, cleanup } = createTempProjectRoot();
    const secretsDir = path.join(projectRoot, ".ade", "secrets");
    const pinStore = createSyncPinStore({ filePath: path.join(secretsDir, "sync-pin.json") });
    const pairingSecretsPath = path.join(secretsDir, "sync-paired-devices.json");
    const pairingStore = createSyncPairingStore({ filePath: pairingSecretsPath, pinStore });
    const runtimeHostGrant = pairingStore.issueRuntimeHostGrant();
    const baseArgs = createHostArgs(projectRoot, []);
    const listener = createSharedSyncListener({ bindHost: "127.0.0.1" });
    let host: ReturnType<typeof createSyncHostService> | null = null;
    let client: Awaited<ReturnType<typeof openAccountClient>> | null = null;
    let pairedClient: Awaited<ReturnType<typeof openAccountClient>> | null = null;
    try {
      const port = await listener.ensureListening([0]);
      client = await openAccountClient(port, listener.getRelayBridgeProof());
      const peer = {
        deviceId: "account-desktop-runtime",
        deviceName: "Account desktop runtime",
        platform: "macOS",
        deviceType: "desktop",
        siteId: "account-desktop-runtime-site",
        dbVersion: 0,
        capabilities: [SYNC_RUNTIME_ONLY_CAPABILITY],
      } satisfies SyncPeerMetadata;
      const accountToken = await mintAccountToken();
      const dpopKey = makeDpopKeyPair();
      sendAccountHello({
        ws: client.ws,
        peer,
        accountToken,
        dpop: signAccountDpop({
          privateKey: dpopKey.privateKey,
          publicKeyX963: dpopKey.publicKeyX963,
          deviceId: peer.deviceId,
          accountToken,
        }),
        runtimeHostGrant,
      });
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(client.envelopes).toEqual([]);

      host = createSyncHostService({
        ...baseArgs,
        ...accountDependencies(),
        pinStore,
        pairingSecretsPath,
        sharedListener: listener,
        discoveryEnabled: false,
        deviceRegistryService: {
          ...baseArgs.deviceRegistryService,
          upsertPeerMetadata: vi.fn(),
        },
      } as unknown as Parameters<typeof createSyncHostService>[0]);
      expect(await host.waitUntilListening()).toBe(port);

      const hello = await waitForValue(
        () => client?.envelopes.find((envelope) => envelope.type === "hello_ok"),
        "account hello_ok",
      );
      expect(hello.payload).toMatchObject({
        features: { rpcChannel: true, portForward: true },
        accountPairing: {
          deviceId: peer.deviceId,
          secret: expect.stringMatching(/^[0-9a-f]{48}$/),
        },
      });
      const returnedSecret = (hello.payload as { accountPairing: { secret: string } }).accountPairing.secret;
      expect(pairingStore.authenticate(peer.deviceId, returnedSecret)).toBe(true);
      expect(pinStore.hasPin()).toBe(false);
      expect(pairingStore.getPairingRecord(peer.deviceId)).toMatchObject({
        dpopPublicKey: dpopKey.publicKeyX963,
        runtimeHostGranted: true,
        peerDeviceType: "desktop",
        lastUsedAt: expect.any(String),
      });
      expect(isRuntimeOnlySyncPeer({
        authKind: "account",
        pairingRecord: pairingStore.getPairingRecord(peer.deviceId),
        metadata: peer,
      })).toBe(true);

      const pairedConnection = await openAccountClient(port);
      pairedClient = pairedConnection;
      sendPairedHello({
        ws: pairedConnection.ws,
        peer,
        secret: returnedSecret,
        dpop: signPairedDpop({
          privateKey: dpopKey.privateKey,
          publicKeyX963: dpopKey.publicKeyX963,
          deviceId: peer.deviceId,
          secret: returnedSecret,
        }),
      });
      await waitForValue(
        () => pairedConnection.envelopes.find((envelope) => envelope.type === "hello_ok"),
        "paired hello after account adoption",
      );
    } finally {
      pairedClient?.ws.close();
      client?.ws.close();
      await host?.dispose();
      await listener.close();
      cleanup();
    }
  });

  it("rejects missing, forged, and stale relay proofs for first-time account adoption", async () => {
    const { projectRoot, cleanup } = createTempProjectRoot();
    const secretsDir = path.join(projectRoot, ".ade", "secrets");
    const pinStore = createSyncPinStore({ filePath: path.join(secretsDir, "sync-pin.json") });
    const pairingSecretsPath = path.join(secretsDir, "sync-paired-devices.json");
    const pairingStore = createSyncPairingStore({ filePath: pairingSecretsPath, pinStore });
    const staleListener = createSharedSyncListener({ bindHost: "127.0.0.1" });
    const staleProof = staleListener.getRelayBridgeProof();
    await staleListener.close();
    const listener = createSharedSyncListener({ bindHost: "127.0.0.1" });
    const baseArgs = createHostArgs(projectRoot, []);
    const host = createSyncHostService({
      ...baseArgs,
      ...accountDependencies(),
      pinStore,
      pairingSecretsPath,
      sharedListener: listener,
      discoveryEnabled: false,
      deviceRegistryService: {
        ...baseArgs.deviceRegistryService,
        upsertPeerMetadata: vi.fn(),
      },
    } as unknown as Parameters<typeof createSyncHostService>[0]);
    const clients: Array<Awaited<ReturnType<typeof openAccountClient>>> = [];
    try {
      const port = await host.waitUntilListening();
      const accountToken = await mintAccountToken();
      const rejectedProofs = [
        ["missing", null],
        ["forged-static", "c".repeat(43)],
        ["stale-process", staleProof],
      ] as const;
      for (const [label, proof] of rejectedProofs) {
        const peer = {
          deviceId: `account-${label}-relay-proof`,
          deviceName: `Account ${label} relay proof`,
          platform: "iOS",
          deviceType: "phone",
          siteId: `account-${label}-relay-proof-site`,
          dbVersion: 0,
        } satisfies SyncPeerMetadata;
        const dpopKey = makeDpopKeyPair();
        const client = await openAccountClient(port, proof);
        clients.push(client);
        sendAccountHello({
          ws: client.ws,
          peer,
          accountToken,
          dpop: signAccountDpop({
            privateKey: dpopKey.privateKey,
            publicKeyX963: dpopKey.publicKeyX963,
            deviceId: peer.deviceId,
            accountToken,
          }),
        });
        await waitForValue(
          () => client.envelopes.find((envelope) => envelope.type === "hello_error"),
          `${label} relay proof rejection`,
        );
        expect(pairingStore.getPairingRecord(peer.deviceId)).toBeNull();
      }
    } finally {
      for (const client of clients) client.ws.close();
      await host.dispose();
      await listener.close();
      cleanup();
    }
  });

  it.each([
    { name: "sign-out", nextUserId: null, nextLease: null },
    { name: "account switch", nextUserId: "user_sync_other", nextLease: "host-lease-b" },
  ])("does not resurrect account trust when $name wins deferred attestation", async ({
    nextUserId,
    nextLease,
  }) => {
    const { projectRoot, cleanup } = createTempProjectRoot();
    const secretsDir = path.join(projectRoot, ".ade", "secrets");
    const pinStore = createSyncPinStore({ filePath: path.join(secretsDir, "sync-pin.json") });
    const pairingSecretsPath = path.join(secretsDir, "sync-paired-devices.json");
    const pairingStore = createSyncPairingStore({ filePath: pairingSecretsPath, pinStore });
    const accountToken = await mintAccountToken();
    const attestation = await verifyClerkAccountAttestation({
      token: accountToken,
      expectedUserId: ownerUserId,
      config: { issuer, jwksUrl, oauthClientId },
    });
    let currentUserId: string | null = ownerUserId;
    let currentLease: string | null = "host-lease-a";
    let finishVerification: ((value: typeof attestation) => void) | null = null;
    let markVerificationStarted: (() => void) | null = null;
    const verificationStarted = new Promise<void>((resolve) => {
      markVerificationStarted = resolve;
    });
    const baseArgs = createHostArgs(projectRoot, []);
    const listener = createSharedSyncListener({ bindHost: "127.0.0.1" });
    const host = createSyncHostService({
      ...baseArgs,
      accountAuthService: {
        getStatus: () => ({
          signedIn: currentUserId != null,
          userId: currentUserId,
          email: null,
          name: null,
          expiresAt: null,
        }),
        getAccessToken: async () => {
          if (!currentLease) throw new Error("Signed out");
          return currentLease;
        },
      },
      getAccountAttestationConfig: () => ({ issuer, jwksUrl, oauthClientId }),
      verifyAccountAttestation: async () => {
        markVerificationStarted?.();
        return await new Promise((resolve) => {
          finishVerification = resolve;
        });
      },
      pinStore,
      pairingSecretsPath,
      sharedListener: listener,
      discoveryEnabled: false,
      deviceRegistryService: {
        ...baseArgs.deviceRegistryService,
        upsertPeerMetadata: vi.fn(),
      },
    } as unknown as Parameters<typeof createSyncHostService>[0]);
    const client = await openAccountClient(
      await host.waitUntilListening(),
      listener.getRelayBridgeProof(),
    );
    const peer = {
      deviceId: `deferred-account-${nextUserId ?? "signed-out"}`,
      deviceName: "Deferred account client",
      platform: "iOS",
      deviceType: "phone",
      siteId: "deferred-account-site",
      dbVersion: 0,
    } satisfies SyncPeerMetadata;
    const key = makeDpopKeyPair();
    try {
      sendAccountHello({
        ws: client.ws,
        peer,
        accountToken,
        dpop: signAccountDpop({
          privateKey: key.privateKey,
          publicKeyX963: key.publicKeyX963,
          deviceId: peer.deviceId,
          accountToken,
        }),
      });
      await verificationStarted;
      currentUserId = nextUserId;
      currentLease = nextLease;
      finishVerification!(attestation);

      await waitForValue(
        () => client.envelopes.find((envelope) => envelope.type === "hello_error"),
        "deferred account hello rejection",
      );
      expect(pairingStore.getPairingRecord(peer.deviceId)).toBeNull();
    } finally {
      client.ws.close();
      await host.dispose();
      await listener.close();
      cleanup();
    }
  });

  it("closes an authenticated Relay peer when its account proof expires", async () => {
    const { projectRoot, cleanup } = createTempProjectRoot();
    const secretsDir = path.join(projectRoot, ".ade", "secrets");
    const pinStore = createSyncPinStore({ filePath: path.join(secretsDir, "sync-pin.json") });
    const pairingSecretsPath = path.join(secretsDir, "sync-paired-devices.json");
    const listener = createSharedSyncListener({ bindHost: "127.0.0.1" });
    const baseArgs = createHostArgs(projectRoot, []);
    const host = createSyncHostService({
      ...baseArgs,
      ...accountDependencies(),
      pinStore,
      pairingSecretsPath,
      sharedListener: listener,
      discoveryEnabled: false,
      deviceRegistryService: {
        ...baseArgs.deviceRegistryService,
        upsertPeerMetadata: vi.fn(),
      },
    } as unknown as Parameters<typeof createSyncHostService>[0]);
    const client = await openAccountClient(
      await host.waitUntilListening(),
      listener.getRelayBridgeProof(),
    );
    const peer = {
      deviceId: "expiring-relay-account-peer",
      deviceName: "Expiring Relay peer",
      platform: "iOS",
      deviceType: "phone",
      siteId: "expiring-relay-site",
      dbVersion: 0,
    } satisfies SyncPeerMetadata;
    const accountToken = await mintAccountToken(ownerUserId, 2);
    const key = makeDpopKeyPair();
    const closed = new Promise<{ code: number; reason: string }>((resolve) => {
      client.ws.once("close", (code, reason) => resolve({
        code,
        reason: reason.toString("utf8"),
      }));
    });
    try {
      sendAccountHello({
        ws: client.ws,
        peer,
        accountToken,
        dpop: signAccountDpop({
          privateKey: key.privateKey,
          publicKeyX963: key.publicKeyX963,
          deviceId: peer.deviceId,
          accountToken,
        }),
      });
      await waitForValue(
        () => client.envelopes.find((envelope) => envelope.type === "hello_ok"),
        "expiring Relay account hello_ok",
      );
      await expect(Promise.race([
        closed,
        new Promise<never>((_resolve, reject) => {
          setTimeout(() => reject(new Error("Relay proof expiry did not close the peer")), 4_000);
        }),
      ])).resolves.toEqual({
        code: 4003,
        reason: "DAEX Relay account proof expired",
      });
    } finally {
      client.ws.close();
      await host.dispose();
      await listener.close();
      cleanup();
    }
  }, 8_000);

  it("reissues an account-owned credential after a dropped hello and accepts the replacement directly", async () => {
    const { projectRoot, cleanup } = createTempProjectRoot();
    const secretsDir = path.join(projectRoot, ".ade", "secrets");
    const pinStore = createSyncPinStore({ filePath: path.join(secretsDir, "sync-pin.json") });
    const pairingSecretsPath = path.join(secretsDir, "sync-paired-devices.json");
    const pairingStore = createSyncPairingStore({ filePath: pairingSecretsPath, pinStore });
    const peer = {
      deviceId: "existing-account-device",
      deviceName: "Existing account device",
      platform: "iOS",
      deviceType: "phone",
      siteId: "existing-account-device-site",
      dbVersion: 0,
    } satisfies SyncPeerMetadata;
    const legitimateKey = makeDpopKeyPair();
    const attackerKey = makeDpopKeyPair();
    const accountToken = await mintAccountToken();
    const attestation = await verifyClerkAccountAttestation({
      token: accountToken,
      expectedUserId: ownerUserId,
      config: { issuer, jwksUrl, oauthClientId },
    });
    const pairing = pairingStore.pairPeerViaAccount(peer, attestation, {
      dpopPublicKey: legitimateKey.publicKeyX963,
    });
    const baseArgs = createHostArgs(projectRoot, []);
    const listener = createSharedSyncListener({ bindHost: "127.0.0.1" });
    const host = createSyncHostService({
      ...baseArgs,
      ...accountDependencies(),
      pinStore,
      pairingSecretsPath,
      sharedListener: listener,
      discoveryEnabled: false,
      deviceRegistryService: {
        ...baseArgs.deviceRegistryService,
        upsertPeerMetadata: vi.fn(),
      },
    } as unknown as Parameters<typeof createSyncHostService>[0]);
    const clients: Array<Awaited<ReturnType<typeof openAccountClient>>> = [];
    try {
      const port = await host.waitUntilListening();
      const directAccountClient = await openAccountClient(port);
      clients.push(directAccountClient);
      sendAccountHello({
        ws: directAccountClient.ws,
        peer,
        accountToken,
        dpop: signAccountDpop({
          privateKey: legitimateKey.privateKey,
          publicKeyX963: legitimateKey.publicKeyX963,
          deviceId: peer.deviceId,
          accountToken,
        }),
      });
      const directAccountRejected = await waitForValue(
        () => directAccountClient.envelopes.find((envelope) => envelope.type === "hello_error"),
        "direct stored-key account rejection",
      );
      expect(directAccountRejected.payload).toMatchObject({
        code: "auth_failed",
        message: expect.stringMatching(/Connect through DAEX Relay, or pair this device with a PIN/),
      });
      expect(pairingStore.getPairingRecord(peer.deviceId)?.dpopPublicKey).toBe(legitimateKey.publicKeyX963);

      const relayAttackerClient = await openAccountClient(port, listener.getRelayBridgeProof());
      clients.push(relayAttackerClient);
      sendAccountHello({
        ws: relayAttackerClient.ws,
        peer,
        accountToken,
        dpop: signAccountDpop({
          privateKey: attackerKey.privateKey,
          publicKeyX963: attackerKey.publicKeyX963,
          deviceId: peer.deviceId,
          accountToken,
        }),
      });
      const relayAttackerRejected = await waitForValue(
        () => relayAttackerClient.envelopes.find((envelope) => envelope.type === "hello_error"),
        "relay stored-key account hijack rejection",
      );
      expect(relayAttackerRejected.payload).toMatchObject({
        code: "auth_failed",
        message: expect.stringMatching(/could not prove it holds the security key.*Pair it again/i),
      });
      expect(pairingStore.getPairingRecord(peer.deviceId)?.dpopPublicKey).toBe(legitimateKey.publicKeyX963);

      const relayAccountClient = await openAccountClient(port, listener.getRelayBridgeProof());
      clients.push(relayAccountClient);
      sendAccountHello({
        ws: relayAccountClient.ws,
        peer,
        accountToken,
        dpop: signAccountDpop({
          privateKey: legitimateKey.privateKey,
          publicKeyX963: legitimateKey.publicKeyX963,
          advertisedPublicKeyX963: attackerKey.publicKeyX963,
          deviceId: peer.deviceId,
          accountToken,
        }),
      });
      const accountHello = await waitForValue(
        () => relayAccountClient.envelopes.find((envelope) => envelope.type === "hello_ok"),
        "relay stored-key account hello_ok",
      );
      expect(pairingStore.getPairingRecord(peer.deviceId)?.dpopPublicKey).toBe(legitimateKey.publicKeyX963);
      const replacement = (accountHello.payload as {
        accountPairing?: { deviceId: string; secret: string };
      }).accountPairing;
      expect(replacement).toMatchObject({
        deviceId: peer.deviceId,
        secret: expect.stringMatching(/^[0-9a-f]{48}$/),
      });
      expect(replacement?.secret).not.toBe(pairing.secret);
      // Until the device proves it saved the replacement, the secret it held
      // still works: a hello_ok lost on the way must not strand it.
      expect(pairingStore.verifySecret(peer.deviceId, pairing.secret)).toBe("committed");
      expect(pairingStore.authenticate(peer.deviceId, replacement!.secret)).toBe(true);
      expect(pairingStore.authenticate(peer.deviceId, pairing.secret)).toBe(false);
      const activeSecret = replacement!.secret;

      const directPairedClient = await openAccountClient(port);
      clients.push(directPairedClient);
      directPairedClient.ws.send(encodeSyncEnvelope({
        type: "hello",
        payload: {
          peer,
          auth: {
            kind: "paired",
            deviceId: peer.deviceId,
            secret: activeSecret,
            dpop: signPairedDpop({
              privateKey: legitimateKey.privateKey,
              publicKeyX963: legitimateKey.publicKeyX963,
              deviceId: peer.deviceId,
              secret: activeSecret,
            }),
          },
        },
      }));
      await waitForValue(
        () => directPairedClient.envelopes.find((envelope) => envelope.type === "hello_ok"),
        "direct account-minted paired hello_ok after relay re-auth",
      );

      const relayWithoutAccount = await openAccountClient(port, listener.getRelayBridgeProof());
      clients.push(relayWithoutAccount);
      sendPairedHello({
        ws: relayWithoutAccount.ws,
        peer,
        secret: activeSecret,
        dpop: signPairedDpop({
          privateKey: legitimateKey.privateKey,
          publicKeyX963: legitimateKey.publicKeyX963,
          deviceId: peer.deviceId,
          secret: activeSecret,
        }),
      });
      const missingRelayProof = await waitForValue(
        () => relayWithoutAccount.envelopes.find((envelope) => envelope.type === "hello_error"),
        "paired relay missing account proof",
      );
      expect(missingRelayProof.payload).toMatchObject({
        code: "relay_account_required",
        message: "Sign in with the same DAEX account on both machines.",
      });

      const relayWrongAccount = await openAccountClient(port, listener.getRelayBridgeProof());
      clients.push(relayWrongAccount);
      sendPairedHello({
        ws: relayWrongAccount.ws,
        peer,
        secret: activeSecret,
        relayAccountToken: await mintAccountToken("different-user"),
        dpop: signPairedDpop({
          privateKey: legitimateKey.privateKey,
          publicKeyX963: legitimateKey.publicKeyX963,
          deviceId: peer.deviceId,
          secret: activeSecret,
        }),
      });
      const wrongRelayProof = await waitForValue(
        () => relayWrongAccount.envelopes.find((envelope) => envelope.type === "hello_error"),
        "paired relay wrong account proof",
      );
      expect(wrongRelayProof.payload).toMatchObject({
        code: "relay_account_required",
        message: "Sign in with the same DAEX account on both machines.",
      });

      const relayPairedClient = await openAccountClient(port, listener.getRelayBridgeProof());
      clients.push(relayPairedClient);
      sendPairedHello({
        ws: relayPairedClient.ws,
        peer,
        secret: activeSecret,
        relayAccountToken: accountToken,
        dpop: signPairedDpop({
          privateKey: legitimateKey.privateKey,
          publicKeyX963: legitimateKey.publicKeyX963,
          deviceId: peer.deviceId,
          secret: activeSecret,
        }),
      });
      await waitForValue(
        () => relayPairedClient.envelopes.find((envelope) => envelope.type === "hello_ok"),
        "paired relay same-account hello_ok",
      );
    } finally {
      for (const client of clients) client.ws.close();
      await host.dispose();
      await listener.close();
      cleanup();
    }
  });

  it("processes Relay reauthorization while an ordinary peer handler is blocked", async () => {
    const { projectRoot, cleanup } = createTempProjectRoot();
    const secretsDir = path.join(projectRoot, ".ade", "secrets");
    const pinStore = createSyncPinStore({ filePath: path.join(secretsDir, "sync-pin.json") });
    const pairingSecretsPath = path.join(secretsDir, "sync-paired-devices.json");
    const pairingStore = createSyncPairingStore({ filePath: pairingSecretsPath, pinStore });
    const keys = makeDpopKeyPair();
    const peer = {
      deviceId: "relay-fast-control-peer",
      deviceName: "Relay fast control peer",
      platform: "unknown",
      deviceType: "browser",
      siteId: "relay-fast-control-site",
      dbVersion: 0,
      capabilities: [SYNC_RELAY_REAUTHORIZE_V1_CAPABILITY],
    } satisfies SyncPeerMetadata;
    const initialToken = await mintAccountToken(ownerUserId, 300);
    const freshToken = await mintAccountToken(ownerUserId, 900);
    const initialAttestation = await verifyClerkAccountAttestation({
      token: initialToken,
      expectedUserId: ownerUserId,
      config: { issuer, jwksUrl, oauthClientId },
    });
    const pairing = pairingStore.pairPeerViaAccount(peer, initialAttestation, {
      dpopPublicKey: keys.publicKeyX963,
    });
    let blockCatalog = false;
    let markCatalogStarted!: () => void;
    let releaseCatalog!: () => void;
    const catalogStarted = new Promise<void>((resolve) => { markCatalogStarted = resolve; });
    const catalogReleased = new Promise<void>((resolve) => { releaseCatalog = resolve; });
    const baseArgs = createHostArgs(projectRoot, []);
    const listener = createSharedSyncListener({ bindHost: "127.0.0.1" });
    const host = createSyncHostService({
      ...baseArgs,
      ...accountDependencies(),
      pinStore,
      pairingSecretsPath,
      sharedListener: listener,
      discoveryEnabled: false,
      projectCatalogProvider: {
        listProjects: vi.fn(async () => {
          if (blockCatalog) {
            markCatalogStarted();
            await catalogReleased;
          }
          return { projects: [] };
        }),
        prepareProjectConnection: vi.fn(),
      },
      deviceRegistryService: {
        ...baseArgs.deviceRegistryService,
        upsertPeerMetadata: vi.fn(),
      },
    } as unknown as Parameters<typeof createSyncHostService>[0]);
    let client: Awaited<ReturnType<typeof openAccountClient>> | null = null;
    try {
      client = await openAccountClient(await host.waitUntilListening(), listener.getRelayBridgeProof());
      sendPairedHello({
        ws: client.ws,
        peer,
        secret: pairing.secret,
        relayAccountToken: initialToken,
        dpop: signPairedDpop({
          privateKey: keys.privateKey,
          publicKeyX963: keys.publicKeyX963,
          deviceId: peer.deviceId,
          secret: pairing.secret,
        }),
      });
      const hello = await waitForValue(
        () => client?.envelopes.find((envelope) => envelope.type === "hello_ok"),
        "refreshable Relay hello_ok",
      );
      const lease = (hello.payload as {
        relayAuthorization?: { challenge: string };
      }).relayAuthorization;
      expect(lease?.challenge).toEqual(expect.any(String));

      blockCatalog = true;
      client.ws.send(encodeSyncEnvelope({
        type: "project_catalog_request",
        requestId: "slow-catalog",
        payload: {},
      }));
      await catalogStarted;
      client.ws.send(encodeSyncEnvelope({
        type: "relay_reauthorize",
        requestId: "reauth-while-slow",
        payload: {
          deviceId: peer.deviceId,
          relayAccountToken: freshToken,
          proof: signRelayReauthorization({
            privateKey: keys.privateKey,
            deviceId: peer.deviceId,
            relayAccountToken: freshToken,
            challenge: lease!.challenge,
          }),
        },
      }));

      await expect(waitForEnvelope(
        client.envelopes,
        "relay_reauthorize_result",
        "reauth-while-slow",
      )).resolves.toMatchObject({ payload: { ok: true } });
      expect(client.envelopes.some((envelope) => envelope.requestId === "slow-catalog")).toBe(false);
      releaseCatalog();
      await waitForEnvelope(client.envelopes, "project_catalog", "slow-catalog");
    } finally {
      releaseCatalog();
      client?.ws.close();
      await host.dispose();
      await listener.close();
      cleanup();
    }
  });

  // A phone that paired by QR/PIN and later lost its stored secret (an iOS
  // security migration wipes saved profiles but keeps the Secure Enclave DPoP
  // key) can only come back through account sign-in. The host used to answer
  // that hello with hello_ok and NO `accountPairing`, so the client failed with
  // "The Mac did not return saved connection details" and the only remedy was
  // physically walking to the Mac.
  describe("legacy manual pairing adoption", () => {
    const legacyPeer = {
      deviceId: "legacy-manual-phone",
      deviceName: "iPhone",
      platform: "iOS",
      deviceType: "phone",
      siteId: "legacy-manual-phone-site",
      dbVersion: 0,
    } satisfies SyncPeerMetadata;

    function createLegacyHarness(options?: { pin?: string }) {
      const { projectRoot, cleanup } = createTempProjectRoot();
      const secretsDir = path.join(projectRoot, ".ade", "secrets");
      const pinStore = createSyncPinStore({ filePath: path.join(secretsDir, "sync-pin.json") });
      pinStore.setPin(options?.pin ?? "428193");
      const pairingSecretsPath = path.join(secretsDir, "sync-paired-devices.json");
      const pairingStore = createSyncPairingStore({ filePath: pairingSecretsPath, pinStore });
      const baseArgs = createHostArgs(projectRoot, []);
      const listener = createSharedSyncListener({ bindHost: "127.0.0.1" });
      const host = createSyncHostService({
        ...baseArgs,
        ...accountDependencies(),
        pinStore,
        pairingSecretsPath,
        sharedListener: listener,
        discoveryEnabled: false,
        deviceRegistryService: {
          ...baseArgs.deviceRegistryService,
          upsertPeerMetadata: vi.fn(),
        },
      } as unknown as Parameters<typeof createSyncHostService>[0]);
      const clients: Array<Awaited<ReturnType<typeof openAccountClient>>> = [];
      return {
        baseArgs,
        pairingStore,
        pairingSecretsPath,
        host,
        listener,
        clients,
        cleanup: async () => {
          for (const client of clients) client.ws.close();
          await host.dispose();
          await listener.close();
          cleanup();
        },
      };
    }

    /** Strips the field entirely, which is the true on-disk legacy shape. */
    function dropAccountOwnerField(pairingSecretsPath: string, deviceId: string): void {
      const records = JSON.parse(fs.readFileSync(pairingSecretsPath, "utf8")) as Record<
        string,
        Record<string, unknown>
      >;
      delete records[deviceId]?.accountOwnerUserId;
      fs.writeFileSync(pairingSecretsPath, `${JSON.stringify(records, null, 2)}\n`);
    }

    // The deferral is the one remaining path that answers hello_ok WITHOUT
    // `accountPairing`, so it is also the only end-to-end exercise of the iOS
    // stored-secret fallback. Adoption writes through, which would drop a PIN
    // re-pair the device has not acknowledged yet and leave its
    // `pairing_commit` with nothing to promote.
    it("defers adoption while a PIN re-pair is still staged", async () => {
      const harness = createLegacyHarness();
      const deviceKey = makeDpopKeyPair();
      harness.pairingStore.pairPeer(legacyPeer, "428193", {
        dpopPublicKey: deviceKey.publicKeyX963,
      });
      dropAccountOwnerField(harness.pairingSecretsPath, legacyPeer.deviceId);
      // A second PIN pair stages a rotation the device has not proven it got.
      const staged = harness.pairingStore.pairPeer(legacyPeer, "428193", {
        dpopPublicKey: deviceKey.publicKeyX963,
      });
      expect(harness.pairingStore.hasPendingRotation(legacyPeer.deviceId)).toBe(true);
      try {
        const port = await harness.host.waitUntilListening();
        const accountToken = await mintAccountToken();
        const relayClient = await openAccountClient(port, harness.listener.getRelayBridgeProof());
        harness.clients.push(relayClient);
        sendAccountHello({
          ws: relayClient.ws,
          peer: legacyPeer,
          accountToken,
          dpop: signAccountDpop({
            privateKey: deviceKey.privateKey,
            publicKeyX963: deviceKey.publicKeyX963,
            deviceId: legacyPeer.deviceId,
            accountToken,
          }),
        });
        const helloOk = await waitForValue(
          () => relayClient.envelopes.find((envelope) => envelope.type === "hello_ok"),
          "deferred adoption hello_ok",
        );
        // Authenticated, but deliberately no new credential.
        expect((helloOk.payload as { accountPairing?: unknown }).accountPairing).toBeUndefined();
        // The staged re-pair is untouched and still promotable.
        expect(harness.pairingStore.hasPendingRotation(legacyPeer.deviceId)).toBe(true);
        expect(harness.pairingStore.verifySecret(legacyPeer.deviceId, staged.secret)).toBe("pending");
        expect(harness.baseArgs.logger.info).toHaveBeenCalledWith(
          "sync_host.account_adoption_deferred_pending_rotation",
          { deviceId: legacyPeer.deviceId },
        );
      } finally {
        await harness.cleanup();
      }
    });

    it("adopts a keyed legacy pairing on an account hello and returns a usable secret", async () => {
      const harness = createLegacyHarness();
      const deviceKey = makeDpopKeyPair();
      const legacyPairing = harness.pairingStore.pairPeer(legacyPeer, "428193", {
        dpopPublicKey: deviceKey.publicKeyX963,
      });
      dropAccountOwnerField(harness.pairingSecretsPath, legacyPeer.deviceId);
      const legacyRecord = harness.pairingStore.getPairingRecord(legacyPeer.deviceId);
      expect(legacyRecord?.accountOwnerUserId ?? null).toBeNull();
      expect(legacyRecord?.dpopPublicKey).toBe(deviceKey.publicKeyX963);
      try {
        const port = await harness.host.waitUntilListening();
        const accountToken = await mintAccountToken();
        const relayClient = await openAccountClient(port, harness.listener.getRelayBridgeProof());
        harness.clients.push(relayClient);
        sendAccountHello({
          ws: relayClient.ws,
          peer: legacyPeer,
          accountToken,
          dpop: signAccountDpop({
            privateKey: deviceKey.privateKey,
            publicKeyX963: deviceKey.publicKeyX963,
            deviceId: legacyPeer.deviceId,
            accountToken,
          }),
        });
        const helloOk = await waitForValue(
          () => relayClient.envelopes.find((envelope) => envelope.type === "hello_ok"),
          "legacy adoption hello_ok",
        );
        const adopted = (helloOk.payload as {
          accountPairing?: { deviceId: string; secret: string };
        }).accountPairing;
        expect(adopted).toMatchObject({
          deviceId: legacyPeer.deviceId,
          secret: expect.stringMatching(/^[0-9a-f]{48}$/),
        });
        expect(adopted?.secret).not.toBe(legacyPairing.secret);

        const upgraded = harness.pairingStore.getPairingRecord(legacyPeer.deviceId);
        expect(upgraded?.accountOwnerUserId).toBe(ownerUserId);
        // The pinned key is the identity proof; adoption must never swap it for
        // the key the hello advertised inline.
        expect(upgraded?.dpopPublicKey).toBe(deviceKey.publicKeyX963);
        // `getPairingRecord` returns a committed view that strips
        // `pendingRotation` unconditionally, so asserting its absence there
        // proves nothing. `hasPendingRotation` reads the raw record.
        // Only the new secret waits for the device to prove it; the account's
        // ownership above already applies.
        expect(harness.pairingStore.hasPendingRotation(legacyPeer.deviceId)).toBe(true);
        // Adoption must not hand the account power to delete a hand-made
        // pairing when this Mac signs out.
        expect(upgraded?.localTrustOrigin).toBe(true);
        expect(harness.pairingStore.verifySecret(legacyPeer.deviceId, adopted!.secret)).toBe("pending");
        expect(harness.pairingStore.verifySecret(legacyPeer.deviceId, legacyPairing.secret)).toBe("committed");
        expect(harness.baseArgs.logger.info).toHaveBeenCalledWith(
          "sync_host.account_legacy_pairing_upgraded",
          { deviceId: legacyPeer.deviceId },
        );

        // The whole point: the phone reconnects on its own with what hello_ok
        // handed it, without anyone touching the Mac.
        const pairedClient = await openAccountClient(port);
        harness.clients.push(pairedClient);
        sendPairedHello({
          ws: pairedClient.ws,
          peer: legacyPeer,
          secret: adopted!.secret,
          dpop: signPairedDpop({
            privateKey: deviceKey.privateKey,
            publicKeyX963: deviceKey.publicKeyX963,
            deviceId: legacyPeer.deviceId,
            secret: adopted!.secret,
          }),
        });
        await waitForValue(
          () => pairedClient.envelopes.find((envelope) => envelope.type === "hello_ok"),
          "adopted paired hello_ok",
        );
        // That hello proved the new secret, which retires the manual one.
        expect(harness.pairingStore.verifySecret(legacyPeer.deviceId, adopted!.secret)).toBe("committed");
        expect(harness.pairingStore.verifySecret(legacyPeer.deviceId, legacyPairing.secret)).toBeNull();
      } finally {
        await harness.cleanup();
      }
    });

    it("still refuses a legacy pairing that has no device key on record", async () => {
      const harness = createLegacyHarness();
      const deviceKey = makeDpopKeyPair();
      const legacyPairing = harness.pairingStore.pairPeer(legacyPeer, "428193");
      dropAccountOwnerField(harness.pairingSecretsPath, legacyPeer.deviceId);
      expect(harness.pairingStore.getPairingRecord(legacyPeer.deviceId)?.dpopPublicKey ?? null)
        .toBeNull();
      try {
        const port = await harness.host.waitUntilListening();
        const accountToken = await mintAccountToken();
        const relayClient = await openAccountClient(port, harness.listener.getRelayBridgeProof());
        harness.clients.push(relayClient);
        sendAccountHello({
          ws: relayClient.ws,
          peer: legacyPeer,
          accountToken,
          dpop: signAccountDpop({
            privateKey: deviceKey.privateKey,
            publicKeyX963: deviceKey.publicKeyX963,
            deviceId: legacyPeer.deviceId,
            accountToken,
          }),
        });
        const rejected = await waitForValue(
          () => relayClient.envelopes.find((envelope) => envelope.type === "hello_error"),
          "keyless legacy adoption rejection",
        );
        expect(rejected.payload).toMatchObject({
          code: "auth_failed",
          message: expect.stringMatching(/predates device-key security/i),
        });
        const untouched = harness.pairingStore.getPairingRecord(legacyPeer.deviceId);
        expect(untouched?.accountOwnerUserId ?? null).toBeNull();
        expect(untouched?.dpopPublicKey ?? null).toBeNull();
        expect(harness.pairingStore.verifySecret(legacyPeer.deviceId, legacyPairing.secret))
          .toBe("committed");
        expect(harness.baseArgs.logger.info).not.toHaveBeenCalledWith(
          "sync_host.account_legacy_pairing_upgraded",
          expect.anything(),
        );
      } finally {
        await harness.cleanup();
      }
    });

    it("still refuses a pairing already owned by a different ADE account", async () => {
      const harness = createLegacyHarness();
      const deviceKey = makeDpopKeyPair();
      const otherUserId = "user_someone_else";
      const otherAttestation = await verifyClerkAccountAttestation({
        token: await mintAccountToken(otherUserId),
        expectedUserId: otherUserId,
        config: { issuer, jwksUrl, oauthClientId },
      });
      const otherOwnerPairing = harness.pairingStore.pairPeerViaAccount(legacyPeer, otherAttestation, {
        dpopPublicKey: deviceKey.publicKeyX963,
      });
      try {
        const port = await harness.host.waitUntilListening();
        const accountToken = await mintAccountToken();
        const relayClient = await openAccountClient(port, harness.listener.getRelayBridgeProof());
        harness.clients.push(relayClient);
        sendAccountHello({
          ws: relayClient.ws,
          peer: legacyPeer,
          accountToken,
          dpop: signAccountDpop({
            privateKey: deviceKey.privateKey,
            publicKeyX963: deviceKey.publicKeyX963,
            deviceId: legacyPeer.deviceId,
            accountToken,
          }),
        });
        const rejected = await waitForValue(
          () => relayClient.envelopes.find((envelope) => envelope.type === "hello_error"),
          "cross-account adoption rejection",
        );
        expect(rejected.payload).toMatchObject({
          code: "auth_failed",
          message: expect.stringMatching(/already paired to this machine under a different DAEX account/i),
        });
        expect(harness.pairingStore.getPairingRecord(legacyPeer.deviceId)?.accountOwnerUserId)
          .toBe(otherUserId);
        expect(harness.pairingStore.verifySecret(legacyPeer.deviceId, otherOwnerPairing.secret))
          .toBe("committed");
      } finally {
        await harness.cleanup();
      }
    });

    it.each([
      { label: "a missing proof", useProof: false, message: /did not present its security key/i },
      { label: "a wrong-key proof", useProof: true, message: /could not prove it holds the security key/i },
    ])("still refuses to adopt a legacy pairing on $label", async ({ useProof, message }) => {
      const harness = createLegacyHarness();
      const deviceKey = makeDpopKeyPair();
      const attackerKey = makeDpopKeyPair();
      const legacyPairing = harness.pairingStore.pairPeer(legacyPeer, "428193", {
        dpopPublicKey: deviceKey.publicKeyX963,
      });
      dropAccountOwnerField(harness.pairingSecretsPath, legacyPeer.deviceId);
      try {
        const port = await harness.host.waitUntilListening();
        const accountToken = await mintAccountToken();
        const relayClient = await openAccountClient(port, harness.listener.getRelayBridgeProof());
        harness.clients.push(relayClient);
        sendAccountHello({
          ws: relayClient.ws,
          peer: legacyPeer,
          accountToken,
          dpop: useProof
            ? signAccountDpop({
                privateKey: attackerKey.privateKey,
                publicKeyX963: attackerKey.publicKeyX963,
                deviceId: legacyPeer.deviceId,
                accountToken,
              })
            : null,
        });
        const rejected = await waitForValue(
          () => relayClient.envelopes.find((envelope) => envelope.type === "hello_error"),
          "DPoP-failed legacy adoption rejection",
        );
        expect(rejected.payload).toMatchObject({
          code: "auth_failed",
          message: expect.stringMatching(message),
        });
        const untouched = harness.pairingStore.getPairingRecord(legacyPeer.deviceId);
        expect(untouched?.accountOwnerUserId ?? null).toBeNull();
        expect(untouched?.dpopPublicKey).toBe(deviceKey.publicKeyX963);
        expect(harness.pairingStore.verifySecret(legacyPeer.deviceId, legacyPairing.secret))
          .toBe("committed");
      } finally {
        await harness.cleanup();
      }
    });
  });

  it("revokes account-owned trust and closes Relay plus account peers when the host lease expires", async () => {
    const { projectRoot, cleanup } = createTempProjectRoot();
    const secretsDir = path.join(projectRoot, ".ade", "secrets");
    const pinStore = createSyncPinStore({ filePath: path.join(secretsDir, "sync-pin.json") });
    const pairingSecretsPath = path.join(secretsDir, "sync-paired-devices.json");
    const pairingStore = createSyncPairingStore({ filePath: pairingSecretsPath, pinStore });
    const accountToken = await mintAccountToken();
    const attestation = await verifyClerkAccountAttestation({
      token: accountToken,
      expectedUserId: ownerUserId,
      config: { issuer, jwksUrl, oauthClientId },
    });
    const accountKey = makeDpopKeyPair();
    const manualKey = makeDpopKeyPair();
    const accountPeer = {
      deviceId: "lease-account-peer",
      deviceName: "Lease account peer",
      platform: "iOS",
      deviceType: "phone",
      siteId: "lease-account-site",
      dbVersion: 0,
    } satisfies SyncPeerMetadata;
    const manualPeer = {
      ...accountPeer,
      deviceId: "lease-manual-relay-peer",
      deviceName: "Lease manual Relay peer",
      siteId: "lease-manual-site",
    } satisfies SyncPeerMetadata;
    const accountPairing = pairingStore.pairPeerViaAccount(accountPeer, attestation, {
      dpopPublicKey: accountKey.publicKeyX963,
    });
    const manualPairing = pairingStore.pairPeerViaLocalTrust(manualPeer, {
      dpopPublicKey: manualKey.publicKeyX963,
    });
    let leaseValid = true;
    const baseArgs = createHostArgs(projectRoot, []);
    const listener = createSharedSyncListener({ bindHost: "127.0.0.1" });
    const host = createSyncHostService({
      ...baseArgs,
      accountAuthService: {
        getStatus: () => ({
          signedIn: leaseValid,
          userId: leaseValid ? ownerUserId : null,
          email: null,
          name: null,
          expiresAt: null,
        }),
        getAccessToken: async () => {
          if (!leaseValid) throw new Error("refresh failed");
          return "valid-host-lease";
        },
      },
      getAccountAttestationConfig: () => ({ issuer, jwksUrl, oauthClientId }),
      accountLeasePollMs: 250,
      pinStore,
      pairingSecretsPath,
      sharedListener: listener,
      discoveryEnabled: false,
      deviceRegistryService: {
        ...baseArgs.deviceRegistryService,
        upsertPeerMetadata: vi.fn(),
      },
    } as unknown as Parameters<typeof createSyncHostService>[0]);
    const clients: Array<Awaited<ReturnType<typeof openAccountClient>>> = [];
    try {
      const port = await host.waitUntilListening();
      const accountClient = await openAccountClient(port);
      clients.push(accountClient);
      sendPairedHello({
        ws: accountClient.ws,
        peer: accountPeer,
        secret: accountPairing.secret,
        dpop: signPairedDpop({
          privateKey: accountKey.privateKey,
          publicKeyX963: accountKey.publicKeyX963,
          deviceId: accountPeer.deviceId,
          secret: accountPairing.secret,
        }),
      });
      await waitForValue(
        () => accountClient.envelopes.find((envelope) => envelope.type === "hello_ok"),
        "account-owned direct hello_ok",
      );

      const relayClient = await openAccountClient(port, listener.getRelayBridgeProof());
      clients.push(relayClient);
      sendPairedHello({
        ws: relayClient.ws,
        peer: manualPeer,
        secret: manualPairing.secret,
        relayAccountToken: accountToken,
        dpop: signPairedDpop({
          privateKey: manualKey.privateKey,
          publicKeyX963: manualKey.publicKeyX963,
          deviceId: manualPeer.deviceId,
          secret: manualPairing.secret,
        }),
      });
      await waitForValue(
        () => relayClient.envelopes.find((envelope) => envelope.type === "hello_ok"),
        "manual Relay hello_ok",
      );
      const accountClosed = new Promise<number>((resolve) => accountClient.ws.once("close", resolve));
      const relayClosed = new Promise<number>((resolve) => relayClient.ws.once("close", resolve));

      leaseValid = false;
      await expect(accountClosed).resolves.toBe(4003);
      await expect(relayClosed).resolves.toBe(4003);
      expect(pairingStore.getPairingRecord(accountPeer.deviceId)).toBeNull();
      expect(pairingStore.getPairingRecord(manualPeer.deviceId)?.accountOwnerUserId).toBeNull();
    } finally {
      for (const client of clients) client.ws.close();
      await host.dispose();
      await listener.close();
      cleanup();
    }
  });

  it("rejects missing and device-mismatched DPoP proofs without minting pairing records", async () => {
    const { projectRoot, cleanup } = createTempProjectRoot();
    const secretsDir = path.join(projectRoot, ".ade", "secrets");
    const pinStore = createSyncPinStore({ filePath: path.join(secretsDir, "sync-pin.json") });
    const pairingSecretsPath = path.join(secretsDir, "sync-paired-devices.json");
    const pairingStore = createSyncPairingStore({ filePath: pairingSecretsPath, pinStore });
    const baseArgs = createHostArgs(projectRoot, []);
    const listener = createSharedSyncListener({ bindHost: "127.0.0.1" });
    const host = createSyncHostService({
      ...baseArgs,
      ...accountDependencies(),
      pinStore,
      pairingSecretsPath,
      sharedListener: listener,
      discoveryEnabled: false,
      deviceRegistryService: {
        ...baseArgs.deviceRegistryService,
        upsertPeerMetadata: vi.fn(),
      },
    } as unknown as Parameters<typeof createSyncHostService>[0]);
    const clients: Array<Awaited<ReturnType<typeof openAccountClient>>> = [];
    try {
      const port = await host.waitUntilListening();
      const accountToken = await mintAccountToken();
      const missingPeer = {
        deviceId: "account-missing-dpop",
        deviceName: "Missing DPoP",
        platform: "iOS",
        deviceType: "phone",
        siteId: "account-missing-dpop-site",
        dbVersion: 0,
      } satisfies SyncPeerMetadata;
      const missing = await openAccountClient(port, listener.getRelayBridgeProof());
      clients.push(missing);
      sendAccountHello({ ws: missing.ws, peer: missingPeer, accountToken, dpop: null });
      const missingDpopRejected = await waitForValue(
        () => missing.envelopes.find((envelope) => envelope.type === "hello_error"),
        "missing DPoP hello_error",
      );
      expect(missingDpopRejected.payload).toMatchObject({
        code: "auth_failed",
        message: expect.stringMatching(/did not present its security key.*pair it again/i),
      });

      const invalidPeer = {
        ...missingPeer,
        deviceId: "account-invalid-dpop",
        deviceName: "Invalid DPoP",
        siteId: "account-invalid-dpop-site",
      };
      const invalid = await openAccountClient(port, listener.getRelayBridgeProof());
      clients.push(invalid);
      const dpopKey = makeDpopKeyPair();
      sendAccountHello({
        ws: invalid.ws,
        peer: invalidPeer,
        accountToken,
        dpop: signAccountDpop({
          privateKey: dpopKey.privateKey,
          publicKeyX963: dpopKey.publicKeyX963,
          deviceId: invalidPeer.deviceId,
          accountToken,
          signedDeviceId: "different-account-device",
        }),
      });
      const invalidDpopRejected = await waitForValue(
        () => invalid.envelopes.find((envelope) => envelope.type === "hello_error"),
        "invalid DPoP hello_error",
      );
      expect(invalidDpopRejected.payload).toMatchObject({
        code: "auth_failed",
        message: expect.stringMatching(/could not prove it holds the security key.*Pair it again/i),
      });

      expect(pairingStore.getPairingRecord(missingPeer.deviceId)).toBeNull();
      expect(pairingStore.getPairingRecord(invalidPeer.deviceId)).toBeNull();
    } finally {
      for (const client of clients) client.ws.close();
      await host.dispose();
      await listener.close();
      cleanup();
    }
  });

  /**
   * The keychain-clobber incident on the project-scoped host. Retaining the
   * last known owner only helps a process that already saw one — a host that
   * STARTS with a locked keychain has nothing retained, so reading "unreadable"
   * as a sign-out ran `applyAccountLease(null)` and deleted every account-owned
   * pairing on the machine before the user could unlock anything.
   */
  it.each(["expired", "unreadable"] as const)(
    "keeps account-owned pairings when it starts with a %s credential store",
    async (sessionState) => {
      const { projectRoot, cleanup } = createTempProjectRoot();
      const secretsDir = path.join(projectRoot, ".ade", "secrets");
      const pinStore = createSyncPinStore({ filePath: path.join(secretsDir, "sync-pin.json") });
      const pairingSecretsPath = path.join(secretsDir, "sync-paired-devices.json");
      const pairingStore = createSyncPairingStore({ filePath: pairingSecretsPath, pinStore });
      const peer = {
        deviceId: "cold-boot-account-peer",
        deviceName: "Account-owned iPhone",
        platform: "iOS",
        deviceType: "phone",
        siteId: "cold-boot-account-site",
        dbVersion: 0,
      } satisfies SyncPeerMetadata;
      const attestation = await verifyClerkAccountAttestation({
        token: await mintAccountToken(),
        expectedUserId: ownerUserId,
        config: { issuer, jwksUrl, oauthClientId },
      });
      pairingStore.pairPeerViaAccount(peer, attestation);
      const baseArgs = createHostArgs(projectRoot, []);
      // Deterministic synchronization: the lease refresh is what this test is
      // about, so wait for the host to actually READ the account status rather
      // than for a sleep long enough to hide a regression.
      const getStatus = vi.fn(() => ({
        signedIn: false,
        userId: null,
        email: null,
        name: null,
        expiresAt: null,
        sessionState,
      }));
      const host = createSyncHostService({
        ...baseArgs,
        ...accountDependencies(),
        accountAuthService: {
          getStatus,
          getAccessToken: async () => {
            throw new Error("Credential store is unreadable");
          },
        },
        pinStore,
        pairingStore,
        pairingSecretsPath,
        discoveryEnabled: false,
        deviceRegistryService: {
          ...baseArgs.deviceRegistryService,
          upsertPeerMetadata: vi.fn(),
        },
      } as unknown as Parameters<typeof createSyncHostService>[0]);
      try {
        await host.waitUntilListening();
        const deadline = Date.now() + 5_000;
        while (getStatus.mock.calls.length === 0 && Date.now() < deadline) {
          await new Promise((resolve) => setTimeout(resolve, 5));
        }
        expect(getStatus.mock.calls.length).toBeGreaterThan(0);
        expect(pairingStore.getPairingRecord(peer.deviceId)).not.toBeNull();
      } finally {
        await host.dispose();
        cleanup();
      }
    },
  );

  it("rejects account auth while signed out and leaves PIN pairing available", async () => {
    const { projectRoot, cleanup } = createTempProjectRoot();
    const secretsDir = path.join(projectRoot, ".ade", "secrets");
    const pinStore = createSyncPinStore({ filePath: path.join(secretsDir, "sync-pin.json") });
    const pairingSecretsPath = path.join(secretsDir, "sync-paired-devices.json");
    pinStore.setPin("428193");
    const baseArgs = createHostArgs(projectRoot, []);
    const listener = createSharedSyncListener({ bindHost: "127.0.0.1" });
    const host = createSyncHostService({
      ...baseArgs,
      ...accountDependencies(false),
      pinStore,
      pairingSecretsPath,
      sharedListener: listener,
      discoveryEnabled: false,
      deviceRegistryService: {
        ...baseArgs.deviceRegistryService,
        upsertPeerMetadata: vi.fn(),
      },
    } as unknown as Parameters<typeof createSyncHostService>[0]);
    const clients: Array<Awaited<ReturnType<typeof openAccountClient>>> = [];
    try {
      const port = await host.waitUntilListening();
      const peer = {
        deviceId: "signed-out-account-peer",
        deviceName: "Signed-out account peer",
        platform: "iOS",
        deviceType: "phone",
        siteId: "signed-out-account-site",
        dbVersion: 0,
      } satisfies SyncPeerMetadata;
      const accountToken = await mintAccountToken();
      const dpopKey = makeDpopKeyPair();
      const accountClient = await openAccountClient(port, listener.getRelayBridgeProof());
      clients.push(accountClient);
      sendAccountHello({
        ws: accountClient.ws,
        peer,
        accountToken,
        dpop: signAccountDpop({
          privateKey: dpopKey.privateKey,
          publicKeyX963: dpopKey.publicKeyX963,
          deviceId: peer.deviceId,
          accountToken,
        }),
      });
      const signedOutRejected = await waitForValue(
        () => accountClient.envelopes.find((envelope) => envelope.type === "hello_error"),
        "signed-out account hello_error",
      );
      expect(signedOutRejected.payload).toMatchObject({
        code: "account_not_signed_in",
        message: expect.stringMatching(/computer you're connecting to.*not signed in.*Sign in on that computer/i),
      });

      const pinClient = await openAccountClient(port);
      clients.push(pinClient);
      pinClient.ws.send(encodeSyncEnvelope({
        type: "pairing_request",
        requestId: "pin-fallback",
        payload: { code: "428193", peer },
      }));
      const pairingResult = await waitForValue(
        () => pinClient.envelopes.find((envelope) =>
          envelope.type === "pairing_result" && envelope.requestId === "pin-fallback"),
        "PIN fallback pairing_result",
      );
      expect(pairingResult.payload).toMatchObject({
        ok: true,
        deviceId: peer.deviceId,
        secret: expect.stringMatching(/^[0-9a-f]{48}$/),
      });
    } finally {
      for (const client of clients) client.ws.close();
      await host.dispose();
      await listener.close();
      cleanup();
    }
  });

  it("keeps project-host pairing-write failures out of account verification errors", async () => {
    const { projectRoot, cleanup } = createTempProjectRoot();
    const secretsDir = path.join(projectRoot, ".ade", "secrets");
    const pinStore = createSyncPinStore({ filePath: path.join(secretsDir, "sync-pin.json") });
    const pairingSecretsPath = path.join(secretsDir, "sync-paired-devices.json");
    const pairingStore = createSyncPairingStore({ filePath: pairingSecretsPath, pinStore });
    const pairPeerViaAccount = vi.spyOn(pairingStore, "pairPeerViaAccount")
      .mockImplementation(() => {
        throw new Error("pairing store write failed");
      });
    const listener = createSharedSyncListener({ bindHost: "127.0.0.1" });
    const baseArgs = createHostArgs(projectRoot, []);
    const host = createSyncHostService({
      ...baseArgs,
      ...accountDependencies(),
      pinStore,
      pairingStore,
      pairingSecretsPath,
      sharedListener: listener,
      discoveryEnabled: false,
      deviceRegistryService: {
        ...baseArgs.deviceRegistryService,
        upsertPeerMetadata: vi.fn(),
      },
    } as unknown as Parameters<typeof createSyncHostService>[0]);
    const clients: Array<Awaited<ReturnType<typeof openAccountClient>>> = [];
    try {
      const port = await host.waitUntilListening();
      const peer = {
        deviceId: "project-host-pairing-write-failure",
        deviceName: "Project host test peer",
        platform: "iOS",
        deviceType: "phone",
        siteId: "project-host-pairing-write-failure-site",
        dbVersion: 0,
      } satisfies SyncPeerMetadata;
      const accountToken = await mintAccountToken();
      const dpopKey = makeDpopKeyPair();
      const client = await openAccountClient(port, listener.getRelayBridgeProof());
      clients.push(client);
      sendAccountHello({
        ws: client.ws,
        peer,
        accountToken,
        dpop: signAccountDpop({
          privateKey: dpopKey.privateKey,
          publicKeyX963: dpopKey.publicKeyX963,
          deviceId: peer.deviceId,
          accountToken,
        }),
      });
      const rejection = await waitForValue(
        () => client.envelopes.find((envelope) => envelope.type === "hello_error"),
        "project-host pairing-write hello_error",
      );
      expect(rejection.payload).toMatchObject({
        code: "auth_failed",
        message: expect.stringMatching(/could not save the new pairing/i),
      });
      expect((rejection.payload as { message: string }).message)
        .not.toMatch(/could not verify/i);
      expect(pairPeerViaAccount).toHaveBeenCalledTimes(1);
    } finally {
      pairPeerViaAccount.mockRestore();
      for (const client of clients) client.ws.close();
      await host.dispose();
      await listener.close();
      cleanup();
    }
  });

  // A re-pair used to overwrite the device's working secret the instant the
  // host answered, two round trips before the device could persist the reply.
  // Dropping the socket in that gap — the ordinary outcome on a flaky network —
  // left the host holding credentials the phone never saw, and the only way
  // back was walking to the Mac for another PIN. Retrying was what broke you.
  it("survives a re-pair that drops before the device ever uses the new secret", async () => {
    const { projectRoot, cleanup } = createTempProjectRoot();
    const secretsDir = path.join(projectRoot, ".ade", "secrets");
    const pinStore = createSyncPinStore({ filePath: path.join(secretsDir, "sync-pin.json") });
    pinStore.setPin("428193");
    const pairingSecretsPath = path.join(secretsDir, "sync-paired-devices.json");
    const pairingStore = createSyncPairingStore({ filePath: pairingSecretsPath, pinStore });
    const baseArgs = createHostArgs(projectRoot, []);
    const host = createSyncHostService({
      ...baseArgs,
      ...accountDependencies(),
      pinStore,
      pairingStore,
      pairingSecretsPath,
      discoveryEnabled: false,
      deviceRegistryService: {
        ...baseArgs.deviceRegistryService,
        upsertPeerMetadata: vi.fn(),
      },
    } as unknown as Parameters<typeof createSyncHostService>[0]);
    const peer = {
      deviceId: "flaky-repair-phone",
      deviceName: "Flaky iPhone",
      platform: "iOS",
      deviceType: "phone",
      siteId: "flaky-repair-site",
      dbVersion: 0,
    } satisfies SyncPeerMetadata;
    const dpopKey = makeDpopKeyPair();
    const clients: Array<Awaited<ReturnType<typeof openAccountClient>>> = [];

    const requestPairing = async (requestId: string, pairingCommitVersion?: 1) => {
      const port = await host.waitUntilListening();
      const client = await openAccountClient(port);
      clients.push(client);
      client.ws.send(encodeSyncEnvelope({
        type: "pairing_request",
        requestId,
        payload: {
          code: "428193",
          peer,
          dpopPublicKey: dpopKey.publicKeyX963,
          ...(pairingCommitVersion ? { pairingCommitVersion } : {}),
        },
      }));
      const result = await waitForValue(
        () => client.envelopes.find((envelope) =>
          envelope.type === "pairing_result" && envelope.requestId === requestId),
        `pairing_result ${requestId}`,
      );
      return {
        client,
        payload: result.payload as { secret: string; rotation?: unknown },
      };
    };

    const helloWith = async (secret: string) => {
      const port = await host.waitUntilListening();
      const client = await openAccountClient(port);
      clients.push(client);
      sendPairedHello({
        ws: client.ws,
        peer,
        secret,
        dpop: signPairedDpop({
          privateKey: dpopKey.privateKey,
          publicKeyX963: dpopKey.publicKeyX963,
          deviceId: peer.deviceId,
          secret,
        }),
      });
      const envelope = await waitForValue(
        () => client.envelopes.find((candidate) =>
          candidate.type === "hello_ok" || candidate.type === "hello_error"),
        `hello outcome for ${secret.slice(0, 6)}`,
      );
      return envelope.type;
    };

    try {
      const first = await requestPairing("pair-initial");
      // Nothing to protect on a first pair, so nothing is staged.
      expect(first.payload.rotation).toBeUndefined();
      expect(await helloWith(first.payload.secret)).toBe("hello_ok");

      const rotated = await requestPairing("pair-retry", 1);
      expect(rotated.payload.secret).not.toBe(first.payload.secret);
      // The drop: the device never gets to send its hello.
      rotated.client.ws.close();

      // Both ends still agree on the secret the device is actually holding.
      expect(await helloWith(first.payload.secret)).toBe("hello_ok");
      expect(rotated.payload.rotation).toMatchObject({ pendingCommit: true });

      const committed = await requestPairing("pair-commit", 1);
      // A commit-capable client uses the same socket for its staged hello. Even
      // after hello_ok, the old secret remains live until the client explicitly
      // proves it received that response.
      sendPairedHello({
        ws: committed.client.ws,
        peer,
        secret: committed.payload.secret,
        dpop: signPairedDpop({
          privateKey: dpopKey.privateKey,
          publicKeyX963: dpopKey.publicKeyX963,
          deviceId: peer.deviceId,
          secret: committed.payload.secret,
        }),
      });
      await waitForValue(
        () => committed.client.envelopes.find((candidate) => candidate.type === "hello_ok"),
        "staged hello_ok",
      );
      expect(pairingStore.verifySecret(peer.deviceId, first.payload.secret)).toBe("committed");
      expect(pairingStore.verifySecret(peer.deviceId, committed.payload.secret)).toBe("pending");

      committed.client.ws.send(encodeSyncEnvelope({
        type: "pairing_commit",
        requestId: "pairing-commit",
        payload: { deviceId: peer.deviceId },
      }));
      await expect(waitForValue(
        () => committed.client.envelopes.find((candidate) =>
          candidate.type === "pairing_commit_result"
          && candidate.requestId === "pairing-commit"),
        "pairing_commit_result",
      )).resolves.toMatchObject({ payload: { ok: true } });

      // The explicit acknowledgement retires the previous credential.
      expect(await helloWith(first.payload.secret)).toBe("hello_error");
      expect(await helloWith(committed.payload.secret)).toBe("hello_ok");
    } finally {
      for (const client of clients) client.ws.close();
      await host.dispose();
      cleanup();
    }
  });

  /**
   * Regression: a machine installed with the one-liner, signed in, brain
   * running, and NO project ever opened.
   *
   * Projectless connections never touch the project sync host — cli.ts attaches
   * `createBrainProjectActionsSyncHandler` as the shared listener's FALLBACK
   * handler, and that handler used to carry its own narrower hello parser plus a
   * blanket refusal of account auth. The ADE web client authenticates with an
   * `account` hello and nothing else, so it was answered with a flat "Invalid
   * hello payload." on exactly the machine ADE promises you can reach from
   * anywhere. Both handlers now share `syncHelloProtocol`, and this path
   * authenticates accounts the same way the project host does.
   */
  describe("lane share guests", () => {
    const guestUserId = "user_lane_guest";
    const sharedLane = "lane-shared";
    const privateLane = "lane-private";
    const laneBySession: Record<string, string> = {
      "session-shared": sharedLane,
      "session-private": privateLane,
      "session-shell": sharedLane,
      "session-cli": sharedLane,
      "session-child": sharedLane,
    };
    const toolTypeBySession: Record<string, string> = { "session-shell": "shell", "session-cli": "claude" };
    /** A subagent chat of the shared chat: the host's row names its parent. */
    const parentBySession: Record<string, string> = { "session-child": "session-shared" };
    // The share started an hour ago; the lane's sessions half an hour ago.
    const sharedAgo = 3_600_000;
    const grantId = (digit: string) => `ls_${digit.repeat(32)}`;
    const grant = (overrides: Record<string, unknown> = {}) => ({
      id: grantId("a"),
      receiverUserId: guestUserId,
      laneId: sharedLane,
      repoKey: "repo:github.com/acme/widgets",
      state: "active",
      endsAt: null,
      preset: "comment",
      risk: "low",
      version: 2,
      receiverName: "Guest Person",
      createdAt: Date.now() - sharedAgo,
      acceptedAt: Date.now() - sharedAgo,
      ...overrides,
    });
    /** The author the host stamps on the guest's messages (`laneShareGuestAuthor`). */
    const guestAuthor = { kind: "guest", userId: guestUserId, name: "Guest Person" };
    /** Every switch on, every lock open: the widest rights object there is. */
    const allOnRights = (): LaneShareRights => {
      const rights = laneSharePresetRights("collaborate");
      const on = (group: Record<string, unknown>) => {
        for (const key of Object.keys(group)) if (typeof group[key] === "boolean") group[key] = true;
      };
      for (const group of [rights.see, rights.speak, rights.run, rights.decide, rights.tools]) on(group as Record<string, unknown>);
      rights.run.permissionModes = [];
      return rights;
    };

    /**
     * The account directory at the network boundary: `POST /lane-shares/host`
     * (the list) and `POST /lane-shares/host/redeem` (a ticket, used once,
     * answered with what the mint recorded and the current list).
     */
    function fakeDirectory(initial: { status: number; body: unknown }) {
      let answer = initial;
      let hang: Promise<never> | null = null;
      const tickets = new Map<string, { grantId: string; receiverUserId: string; laneId: string; dpopThumbprint: string; repoKey?: string; used: boolean }>();
      let minted = 0;
      const fetchImpl = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        if (hang) return hang;
        const url = String(input);
        const respond = (status: number, body: unknown) => new Response(JSON.stringify(body), {
          status,
          headers: { "content-type": "application/json" },
        });
        if (url === "http://127.0.0.1:9/lane-shares/host") return respond(answer.status, answer.body);
        expect(url).toBe("http://127.0.0.1:9/lane-shares/host/redeem");
        if (answer.status !== 200) return respond(answer.status, answer.body);
        const ticket = tickets.get(String((JSON.parse(String(init?.body)) as { ticket?: unknown }).ticket));
        if (!ticket || ticket.used) return respond(404, { error: { code: "not_found" } });
        ticket.used = true;
        const { used: _used, ...redeemed } = ticket;
        return respond(200, { ...(answer.body as object), redeemed });
      });
      return {
        fetchImpl,
        answer: (next: { status: number; body: unknown }) => {
          answer = next;
        },
        /** Every read from now on waits forever: a directory that hangs. */
        hang: () => {
          hang = new Promise<never>(() => {});
        },
        /** What `POST /lane-shares/:id/connect` does for the guest: a ticket bound to its key. */
        mint: (dpopThumbprint: string, overrides: Partial<{ grantId: string; receiverUserId: string; laneId: string; repoKey: string }> = {}) => {
          minted += 1;
          const ticket = `${String(minted).padStart(4, "0")}${"t".repeat(39)}`;
          tickets.set(ticket, { grantId: grantId("a"), receiverUserId: guestUserId, laneId: sharedLane, dpopThumbprint, used: false, ...overrides });
          return ticket;
        },
      };
    }
    const grantsBody = (grants: unknown[], closed: unknown[] = []) => ({
      status: 200,
      body: { serverTime: Date.now(), grants, closed },
    });

    /**
     * `rights`: the grant's row in the host's own table (default Watch; null: no row).
     * `chat`: what the host's chat service reports for the shared chat.
     */
    async function startGuestHost(directory: ReturnType<typeof fakeDirectory>, options: {
      rights?: LaneShareRights | null;
      chat?: {
        modelId?: string;
        permissionMode?: string;
        status?: string;
        pending?: Array<{ itemId: string; kind: string; providerMetadata?: Record<string, unknown> }>;
        /** Native mode fields (`claudePermissionMode`, `codexSandbox`, ...) the summary carries. */
        [field: string]: unknown;
      };
      /** The move service port, when a test reads what the host asks of it. */
      laneShareMoves?: Record<string, unknown>;
      /** The host's operating system. Default darwin, so a row means the same on every test machine. */
      platform?: NodeJS.Platform;
      /** This machine's other open projects, for the routed terminal and file paths. */
      projectScopes?: { getIfBooted: (projectId: string) => Promise<unknown> | null };
      /** Runs a file read in another open project (the routed file path). */
      executeFileRequest?: (...callArgs: unknown[]) => unknown;
      /** One action's budget (`getBudgetMs`); null or absent: the host's message timeout. */
      budgetMsFor?: (action: string) => number | null;
    } = {}) {
      const { projectRoot, cleanup } = createTempProjectRoot();
      const baseArgs = createHostArgs(projectRoot, []);
      const listener = createSharedSyncListener({ bindHost: "127.0.0.1" });
      const require_ = createRequire(import.meta.url);
      const { DatabaseSync } = require_("node:sqlite") as { DatabaseSync: new (p: string) => DatabaseSyncType };
      const sqlite = new DatabaseSync(":memory:");
      const storeDb = {
        run: (sql: string, params: unknown[] = []) => {
          sqlite.prepare(sql).run(...(params as never[]));
        },
        get: (sql: string, params: unknown[] = []) => sqlite.prepare(sql).get(...(params as never[])) ?? null,
        all: (sql: string, params: unknown[] = []) => sqlite.prepare(sql).all(...(params as never[])),
      } as never;
      ensureLaneShareRightsSchema(storeDb);
      sqlite.exec("create table lanes (id text primary key, archived_at text)");
      for (const lane of [sharedLane, privateLane]) sqlite.prepare("insert into lanes (id, archived_at) values (?, null)").run(lane);
      const store = createLaneShareRightsStore({ db: storeDb, now: () => Date.now() });
      const rights = options.rights === undefined ? laneSharePresetRights("watch") : options.rights;
      if (rights) store.put({ grantId: grantId("a"), laneId: sharedLane, rights });
      const execute = vi.fn(async (payload: { action: string; args: Record<string, unknown> }, _context?: unknown) => {
        if (payload.action === "work.listSessions") {
          return [
            { id: "session-shared", laneId: sharedLane },
            { id: "session-private", laneId: privateLane },
          ];
        }
        if (payload.action === "chat.listSubagents") return [{ taskId: "task-1", agentId: "agent-1" }];
        if (payload.action === "chat.send" && payload.args.text === "fail") throw new Error("send failed");
        // A send into a running turn becomes a queued steer; into an idle chat it starts a turn.
        if (payload.action === "chat.send") return chatState.status === "active" ? { ok: true, queued: true, steerId: "steer-1" } : { ok: true };
        if (payload.action === "chat.createDraft") return { id: "draft-1" };
        if (payload.action === "chat.createThreadComment") return { id: "comment-1" };
        if (payload.action === "chat.listDrafts") return [];
        if (payload.action === "chat.getTranscript") {
          return {
            entries: [
              { role: "user", text: "before", timestamp: new Date(Date.now() - 2 * sharedAgo).toISOString() },
              { role: "user", text: "after", timestamp: new Date(Date.now() - 60_000).toISOString() },
            ],
            hasMore: true,
          };
        }
        return { ran: payload.action, args: payload.args };
      });
      const actions = [
        "work.listSessions",
        "chat.listSessions",
        "chat.getSummary",
        "chat.getSubagentTranscript",
        "chat.listSubagents",
        "chat.getTranscript",
        "chat.send",
        "chat.steer",
        "chat.interrupt",
        "chat.cancelSteer",
        "chat.respondToInput",
        "chat.approve",
        "chat.dismissPendingInput",
        "chat.updateSession",
        "chat.createThreadComment",
        "chat.createDraft",
        "chat.updateDraft",
        "chat.listDrafts",
        "work.sendToSession",
        "work.startCliSession",
        "chat.create",
        "git.getChanges",
        "git.getFile",
        "git.listCommitFiles",
        "git.getCommitMessage",
        "chat.getImageDataUrl",
        "chat.getTurnFileDiff",
        "work.deleteSession",
      ];
      const chatState = {
        provider: "claude",
        modelId: "claude-sonnet",
        permissionMode: "default",
        status: "idle",
        pending: [] as Array<{ itemId: string; kind: string; providerMetadata?: Record<string, unknown> }>,
        ...options.chat,
      };
      const chatListeners = new Set<(event: unknown) => void>();
      // The host's check of a queued guest message, as the chat service runs it when the message starts.
      let queuedGuestSteerGate: ((input: { sessionId: string; steerId: string; author: typeof guestAuthor; session: Record<string, unknown> }) => boolean) | null = null;
      const agentChatService = {
        installQueuedGuestSteerGate: (gate: typeof queuedGuestSteerGate) => {
          queuedGuestSteerGate = gate;
          return () => {
            if (queuedGuestSteerGate === gate) queuedGuestSteerGate = null;
          };
        },
        subscribeToEvents: (listener: (event: unknown) => void) => {
          chatListeners.add(listener);
          return () => chatListeners.delete(listener);
        },
        getSessionSummary: vi.fn(async (sessionId: string) => {
          const { pending: _pending, ...fields } = chatState;
          return { sessionId, laneId: sharedLane, ...fields };
        }),
        getAvailableModels: vi.fn(async () => [{ id: "claude-sonnet" }, { id: "claude-opus" }]),
        listPendingInputs: vi.fn(() => ({ requests: chatState.pending.map((entry) => ({ ...entry, requestId: entry.itemId })) })),
        cancelSteer: vi.fn(async () => {}),
        getChatEventHistory: vi.fn(async () => ({ events: [], truncated: false })),
      };
      const laneShareEvents = vi.fn();
      const upsertPeerMetadata = vi.fn();
      // Every call that would act on the host for a dropped envelope.
      const effects = vi.fn();
      const ptyWrite = vi.fn();
      // The owner verifier: nothing a guest sends may ever reach it.
      const ownerVerifier = vi.fn(verifyClerkAccountAttestation);
      const port = await listener.ensureListening([0]);
      const laneShareGrants = createLaneShareGrantService({
        getAccessToken: async () => "host-account-token",
        getDirectoryBaseUrl: () => "http://127.0.0.1:9",
        getMachineKey: () => "machine-guest-test",
        fetchImpl: directory.fetchImpl as unknown as typeof fetch,
      });
      const host = createSyncHostService({
        ...baseArgs,
        ...accountDependencies(),
        verifyAccountAttestation: ownerVerifier,
        projectId: "project-1",
        sharedListener: listener,
        discoveryEnabled: false,
        laneShareGrants,
        laneShareRights: store,
        getLaneShareRepoKey: () => "repo:github.com/acme/widgets",
        laneShareMoves: options.laneShareMoves ?? null,
        platform: options.platform ?? "darwin",
        ...(options.projectScopes ? { projectScopes: options.projectScopes as never } : {}),
        ...(options.executeFileRequest ? { remoteCommandExecutor: { executeFileRequest: options.executeFileRequest } as never } : {}),
        onLaneShareEvent: laneShareEvents,
        agentChatService,
        // Each lane's worktree, where ADE puts one: `<project>/.ade/worktrees/<lane>`.
        laneService: { ...baseArgs.laneService, getLaneBaseAndBranch: (laneId: string) => ({ worktreePath: path.join(projectRoot, ".ade", "worktrees", laneId) }) },
        sessionService: {
          list: () => [],
          get: (id: string) => (laneBySession[id]
            ? {
              id,
              laneId: laneBySession[id],
              toolType: toolTypeBySession[id] ?? "claude-chat",
              startedAt: new Date(Date.now() - sharedAgo / 2).toISOString(),
              ...(parentBySession[id] ? { orchestrationParentSessionId: parentBySession[id] } : {}),
            }
            : null),
          readTranscriptTail: async () => "",
        },
        ptyService: {
          ...baseArgs.ptyService,
          write: ptyWrite,
          writeBySessionId: (...callArgs: unknown[]) => effects("pty.write", ...callArgs),
          resizeBySessionId: (...callArgs: unknown[]) => effects("pty.resize", ...callArgs),
          readTranscriptSnapshot: vi.fn(async () => ({ data: "", startOffset: 0, endOffset: 0 })),
        },
        fileService: new Proxy({}, {
          get: (_target, method) => (...callArgs: unknown[]) => effects(`files.${String(method)}`, ...callArgs),
        }),
        projectCatalogProvider: {
          listProjects: async () => {
            effects("projects.list");
            return { projects: [] };
          },
        },
        deviceRegistryService: { ...baseArgs.deviceRegistryService, upsertPeerMetadata },
        remoteCommandService: {
          getDescriptor: (action: string) => (actions.includes(action)
            ? { action, scope: "project", policy: { viewerAllowed: true } }
            : null),
          getSupportedActions: () => actions,
          getDescriptors: () => actions.map((action) => ({ action, scope: "project", policy: { viewerAllowed: true } })),
          getBudgetMs: (action: string) => options.budgetMsFor?.(action) ?? null,
          execute,
        },
      } as unknown as Parameters<typeof createSyncHostService>[0]);
      await host.waitUntilListening();
      return {
        host,
        port,
        projectRoot,
        proof: listener.getRelayBridgeProof(),
        execute,
        effects,
        ptyWrite,
        ownerVerifier,
        upsertPeerMetadata,
        store,
        sqlite,
        agentChatService,
        chatState,
        /** The chat service starts a queued guest message: whether the host lets it run (no host check: no). */
        startQueuedGuestSteer: (steerId: string) =>
          queuedGuestSteerGate?.({ sessionId: "session-shared", steerId, author: guestAuthor, session: chatState }) ?? false,
        /** One chat event, as the chat service emits it. */
        emitChatEvent: (sessionId: string, event: Record<string, unknown>) => {
          for (const listener of chatListeners) listener({ sessionId, timestamp: new Date().toISOString(), event });
        },
        laneShareEvents,
        close: async (clients: Array<{ ws: WebSocket } | null>) => {
          for (const client of clients) client?.ws.close();
          await host.dispose();
          await listener.close();
          cleanup();
        },
      };
    }

    type GuestKey = ReturnType<typeof makeDpopKeyPair>;
    const guestThumbprint = (key: GuestKey) => syncDpopKeyThumbprint(key.publicKeyX963)!;

    /**
     * A guest hello: the ticket and a DPoP proof over it, nothing else. By
     * default the directory mints the ticket for the guest's own key.
     */
    async function connectGuest(port: number, proof: string | null, directory: ReturnType<typeof fakeDirectory>, options: {
      key?: GuestKey;
      /** The key that signs the hello, when it is not the key the ticket was minted for. */
      signingKey?: GuestKey;
      ticket?: string;
      mint?: Partial<{ grantId: string; receiverUserId: string; laneId: string; repoKey: string }>;
      extraAuth?: Record<string, unknown>;
      dpop?: boolean;
    } = {}) {
      const client = await openAccountClient(port, proof);
      const key = options.key ?? makeDpopKeyPair();
      const ticket = options.ticket ?? directory.mint(guestThumbprint(key), options.mint);
      const signer = options.signingKey ?? key;
      const peer = {
        deviceId: "guest-laptop",
        deviceName: "Owner's iPhone",
        platform: "macOS",
        deviceType: "desktop",
        siteId: "guest-laptop-site",
        dbVersion: 0,
        syncRole: "replica",
      } as unknown as SyncPeerMetadata;
      client.ws.send(encodeSyncEnvelope({
        type: "hello",
        requestId: "guest-hello",
        payload: {
          peer,
          auth: {
            kind: "guest",
            deviceId: peer.deviceId,
            ticket,
            ...(options.dpop === false ? {} : {
              dpop: signAccountDpop({
                privateKey: signer.privateKey,
                publicKeyX963: signer.publicKeyX963,
                deviceId: peer.deviceId,
                // The proof signs the ticket.
                accountToken: ticket,
              }),
            }),
            ...options.extraAuth,
          },
        },
      }));
      const first = await waitForValue(
        () => client.envelopes.find((entry) => entry.type === "hello_ok" || entry.type === "hello_error"),
        "guest hello answer",
      );
      return { client, first, ticket, key };
    }

    /** Sends a command and waits for its result; also the barrier after an unanswered envelope. */
    async function runCommand(
      client: { ws: WebSocket; envelopes: ParsedSyncEnvelope[] },
      requestId: string,
      action: string,
      args: Record<string, unknown>,
    ) {
      client.ws.send(encodeSyncEnvelope({
        type: "command",
        requestId,
        projectId: "project-1",
        payload: { commandId: requestId, action, args },
      }));
      return (await waitForValue(
        () => client.envelopes.find((entry) => entry.type === "command_result" && entry.requestId === requestId),
        `${action} result`,
      )).payload as { ok: boolean; result?: unknown; error?: { code: string } };
    }

    it("accepts a redeemed ticket with nothing beyond the shared lane, and never sees an account token", async () => {
      const directory = fakeDirectory(grantsBody([grant()]));
      const env = await startGuestHost(directory);
      let guest: Awaited<ReturnType<typeof connectGuest>> | null = null;
      try {
        // The ticket's lane is in the project this host serves.
        guest = await connectGuest(env.port, env.proof, directory, { mint: { repoKey: "repo:github.com/acme/widgets" } });
        expect(guest.first.type).toBe("hello_ok");
        const hello = guest.first.payload as Record<string, unknown> & { features: Record<string, unknown> };
        expect(hello.laneShareGuest).toEqual({ userId: guestUserId, grants: [{ grantId: grantId("a"), laneId: sharedLane }] });
        expect(hello).not.toHaveProperty("accountPairing");
        expect(hello).not.toHaveProperty("cloudRelayWssUrl");
        // No Relay lease to refresh: a guest never sends an account token.
        expect(hello.relayAuthorization ?? null).toBeNull();
        expect(hello.projects).toEqual([]);
        expect(hello.features.rpcChannel ?? false).toBe(false);
        expect(hello.features).toMatchObject({ projectCatalog: { enabled: false }, roster: { enabled: false } });
        expect(hello.actions ?? hello.remoteCommandActions ?? []).not.toContainEqual(expect.objectContaining({ action: "chat.send" }));
        expect(env.upsertPeerMetadata).not.toHaveBeenCalled();
        // The only directory call is the host's redeem, with the host's token and the ticket alone.
        expect(directory.fetchImpl).toHaveBeenCalledTimes(1);
        const init = directory.fetchImpl.mock.calls[0]![1]!;
        expect(JSON.parse(String(init.body))).toEqual({ ticket: guest.ticket, machineKey: "machine-guest-test" });
        expect(new Headers(init.headers).get("authorization")).toBe("Bearer host-account-token");
        // The owner's machine list marks it a guest, under a name the host made.
        expect(env.host.getPeerStates()).toContainEqual(expect.objectContaining({ laneShareGuest: true, deviceName: "Guest lane_g" }));
        // A Relay refresh is answered "no lease" without reading what it carries.
        guest.client.ws.send(encodeSyncEnvelope({
          type: "relay_reauthorize",
          requestId: "reauth",
          payload: { relayAccountToken: await mintAccountToken(guestUserId), challenge: "x", dpop: {} },
        }));
        expect((await waitForValue(
          () => guest!.client.envelopes.find((entry) => entry.type === "relay_reauthorize_result"),
          "relay reauthorize answer",
        )).payload).toMatchObject({ ok: false, error: { code: "invalid_request" } });
        // A read in the granted lane runs; the barrier proves nothing else came first.
        expect(await runCommand(guest.client, "list", "work.listSessions", { laneId: sharedLane })).toMatchObject({
          ok: true,
          result: [{ id: "session-shared", laneId: sharedLane }],
        });
        expect(guest.client.envelopes.some((entry) =>
          entry.type === "changeset_batch" || entry.type === "brain_status" || entry.type === "project_catalog"
        )).toBe(false);
        expect(env.ownerVerifier).not.toHaveBeenCalled();
      } finally {
        await env.close([guest?.client ?? null]);
      }
    });

    // A guest has its own command path, with no command ledger behind it: a
    // read past its budget is answered once, with the timeout, for that
    // request alone; its late answer is never sent after it; the socket stays.
    it("answers a guest's read past its budget exactly once and keeps its socket", async () => {
      const directory = fakeDirectory(grantsBody([grant()]));
      // Only the slow read has a budget of its own; every other command keeps the host's.
      const env = await startGuestHost(directory, { budgetMsFor: (action) => (action === "work.listSessions" ? 30_000 : null) });
      let guest: Awaited<ReturnType<typeof connectGuest>> | null = null;
      const resultOf = (client: { ws: WebSocket; envelopes: ParsedSyncEnvelope[] }, requestId: string) =>
        new Promise<ParsedSyncEnvelope>((resolve) => {
          const find = (): boolean => {
            const match = client.envelopes.find((entry) => entry.type === "command_result" && entry.requestId === requestId);
            if (!match) return false;
            client.ws.off("message", find);
            resolve(match);
            return true;
          };
          if (!find()) client.ws.on("message", find);
        });
      const send = (client: { ws: WebSocket }, requestId: string, action: string, args: Record<string, unknown>) => {
        client.ws.send(encodeSyncEnvelope({ type: "command", requestId, projectId: "project-1", payload: { commandId: requestId, action, args } }));
      };
      try {
        guest = await connectGuest(env.port, env.proof, directory, { mint: { repoKey: "repo:github.com/acme/widgets" } });
        expect(guest.first.type).toBe("hello_ok");
        // The host's timers on fake time; the client's messages still arrive as I/O.
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
        let finishLate: (() => void) | null = null;
        const reachedExecutor = new Promise<void>((reached) => {
          env.execute.mockImplementationOnce(() => new Promise<Array<{ id: string; laneId: string }>>((resolve) => {
            finishLate = () => resolve([{ id: "session-shared", laneId: sharedLane }]);
            reached();
          }));
        });

        const slow = resultOf(guest.client, "slow-list");
        send(guest.client, "slow-list", "work.listSessions", { laneId: sharedLane });
        await reachedExecutor;
        await vi.advanceTimersByTimeAsync(30_001);
        expect((await slow).payload).toMatchObject({ ok: false, error: { code: "command_timeout" } });
        finishLate!();
        // The barrier: a command after the late answer is answered on the same socket.
        const after = resultOf(guest.client, "after-slow");
        send(guest.client, "after-slow", "chat.getSummary", { sessionId: "session-shared" });
        await after;
        expect(guest.client.envelopes.filter((entry) => entry.type === "command_result" && entry.requestId === "slow-list")).toHaveLength(1);
        expect(guest.client.ws.readyState).toBe(WebSocket.OPEN);
      } finally {
        vi.useRealTimers();
        await env.close([guest?.client ?? null]);
      }
    });

    it.each<[string, { status: number; body: unknown }, (directory: ReturnType<typeof fakeDirectory>) => Parameters<typeof connectGuest>[3], string]>([
      ["a ticket the directory does not honor (another machine, expired, revoked, not the giver)", grantsBody([grant()]),
        () => ({ ticket: "x".repeat(43) }), "lane_share_refused"],
      ["a ticket signed by a key it was not minted for", grantsBody([grant()]),
        () => ({ signingKey: makeDpopKeyPair() }), "lane_share_refused"],
      ["a ticket whose grant is gone from the list read with it", grantsBody([]), () => ({}), "lane_share_refused"],
      ["a ticket of another grant than the guest's active one", grantsBody([grant()]),
        () => ({ mint: { grantId: grantId("b") } }), "lane_share_refused"],
      ["a ticket of a pending grant", grantsBody([grant({ state: "pending", receiverUserId: null })]), () => ({}), "lane_share_refused"],
      ["a ticket of an ended grant", grantsBody([grant({ endsAt: Date.now() - 1_000 })]), () => ({}), "lane_share_refused"],
      ["a ticket that names the owner's own account", grantsBody([grant({ receiverUserId: ownerUserId })]),
        () => ({ mint: { receiverUserId: ownerUserId } }), "lane_share_refused"],
      ["a machine the directory does not list", { status: 404, body: { error: "unknown_machine" } }, () => ({}), "lane_share_refused"],
      // The brain hosts one project at a time: a lane of another project is not hosted here (the guest tries again).
      ["a lane of a project this host does not serve", grantsBody([grant()]),
        () => ({ mint: { repoKey: "repo:github.com/acme/other" } }), "lane_share_unavailable"],
      ["a directory that is down", { status: 503, body: {} }, () => ({}), "lane_share_unavailable"],
      ["a malformed answer", { status: 200, body: { serverTime: Date.now(), grants: [{ id: "nope" }] } }, () => ({}), "lane_share_unavailable"],
    ])("refuses %s", async (_label, answer, options, code) => {
      const directory = fakeDirectory(answer);
      const env = await startGuestHost(directory);
      let guest: Awaited<ReturnType<typeof connectGuest>> | null = null;
      try {
        guest = await connectGuest(env.port, env.proof, directory, options(directory));
        expect(guest.first).toMatchObject({ type: "hello_error", payload: { code } });
        await waitForValue(() => guest!.client.closeEvents[0], "guest close");
        expect(guest.client.closeEvents[0]?.code).toBe(4003);
        expect(env.execute).not.toHaveBeenCalled();
        expect(env.ownerVerifier).not.toHaveBeenCalled();
      } finally {
        await env.close([guest?.client ?? null]);
      }
    });

    it.each<[string, Parameters<typeof connectGuest>[3]]>([
      ["carries an account token", { extraAuth: { accountToken: "a-real-looking-token" } }],
      ["carries a relay account token", { extraAuth: { relayAccountToken: "a-real-looking-token" } }],
      ["has no DPoP proof", { dpop: false }],
      ["has a malformed ticket", { ticket: "short" }],
      ["has a DPoP proof that does not sign its ticket", { extraAuth: { ticket: "y".repeat(43) } }],
    ])("drops a guest hello that %s before any directory call", async (_label, options) => {
      const directory = fakeDirectory(grantsBody([grant()]));
      const env = await startGuestHost(directory);
      let guest: Awaited<ReturnType<typeof connectGuest>> | null = null;
      try {
        guest = await connectGuest(env.port, env.proof, directory, options);
        expect(guest.first.type).toBe("hello_error");
        expect((guest.first.payload as { code: string }).code).toMatch(/^(invalid_hello|auth_failed)$/);
        expect(directory.fetchImpl).not.toHaveBeenCalled();
        expect(env.ownerVerifier).not.toHaveBeenCalled();
      } finally {
        await env.close([guest?.client ?? null]);
      }
    });

    it("admits one of two hellos that share a ticket, and refuses the reuse", async () => {
      const directory = fakeDirectory(grantsBody([grant()]));
      const env = await startGuestHost(directory);
      const key = makeDpopKeyPair();
      const ticket = directory.mint(guestThumbprint(key));
      let guests: Array<Awaited<ReturnType<typeof connectGuest>>> = [];
      try {
        // Each hello signs the ticket with a fresh nonce, so only the ticket is shared.
        guests = await Promise.all([1, 2].map(() => connectGuest(env.port, env.proof, directory, { key, ticket })));
        expect(guests.map((entry) => entry.first.type).sort()).toEqual(["hello_error", "hello_ok"]);
        expect(guests.find((entry) => entry.first.type === "hello_error")!.first.payload).toMatchObject({ code: "lane_share_refused" });
        // A ticket this host already sent never reaches the directory again.
        expect(directory.fetchImpl).toHaveBeenCalledTimes(1);
      } finally {
        await env.close(guests.map((entry) => entry.client));
      }
    });

    it("refuses a guest hello that does not come through ADE Relay", async () => {
      const directory = fakeDirectory(grantsBody([grant()]));
      const env = await startGuestHost(directory);
      let guest: Awaited<ReturnType<typeof connectGuest>> | null = null;
      try {
        guest = await connectGuest(env.port, null, directory);
        expect(guest.first).toMatchObject({ type: "hello_error", payload: { code: "lane_share_refused" } });
        expect(directory.fetchImpl).not.toHaveBeenCalled();
      } finally {
        await env.close([guest?.client ?? null]);
      }
    });

    it("ignores a role, grants, a lane or a user id the client claims", async () => {
      const directory = fakeDirectory(grantsBody([grant(), grant({ id: grantId("b"), laneId: privateLane })]));
      const env = await startGuestHost(directory);
      let guest: Awaited<ReturnType<typeof connectGuest>> | null = null;
      try {
        guest = await connectGuest(env.port, env.proof, directory, {
          extraAuth: {
            role: "owner",
            guest: false,
            userId: ownerUserId,
            grants: [{ grantId: grantId("b"), laneId: privateLane }],
            laneId: privateLane,
          },
        });
        expect(guest.first.type).toBe("hello_ok");
        // Only the grant the ticket names, though the account holds another on this host.
        expect((guest.first.payload as { laneShareGuest: unknown }).laneShareGuest).toEqual({
          userId: guestUserId,
          grants: [{ grantId: grantId("a"), laneId: sharedLane }],
        });
        expect(await runCommand(guest.client, "claimed", "work.listSessions", { laneId: privateLane })).toMatchObject({
          ok: false,
          error: { code: "forbidden_command" },
        });
        // A refresh keeps it to that grant too.
        await env.host.refreshLaneShareGrants();
        expect(await runCommand(guest.client, "after-refresh", "work.listSessions", { laneId: privateLane })).toMatchObject({
          ok: false,
          error: { code: "forbidden_command" },
        });
        expect(env.execute).not.toHaveBeenCalled();
      } finally {
        await env.close([guest?.client ?? null]);
      }
    });

    // With no rights row on this host, a grant gets Watch: read only.
    it.each([
      ["send a message", "chat.send", { sessionId: "session-shared", text: "hi" }, "lane_share_right_missing"],
      ["respond to an approval", "chat.respondToInput", { sessionId: "session-shared", answer: "yes" }, "lane_share_right_missing"],
      ["update a session", "chat.updateSession", { sessionId: "session-shared", title: "x" }, "lane_share_right_missing"],
      ["write to a terminal", "work.sendToSession", { sessionId: "session-shared", text: "rm -rf /\n" }, "forbidden_command"],
      ["create a session", "chat.create", { laneId: sharedLane }, "lane_share_right_missing"],
      ["read git", "git.getChanges", { laneId: sharedLane }, "lane_share_right_missing"],
      ["delete a session", "work.deleteSession", { sessionId: "session-shared" }, "forbidden_command"],
      ["run an unknown action", "runtime.anything", { sessionId: "session-shared" }, "forbidden_command"],
    ])("refuses a command to %s, even in the shared lane", async (_label, action, args, code) => {
      const directory = fakeDirectory(grantsBody([grant()]));
      const env = await startGuestHost(directory);
      let guest: Awaited<ReturnType<typeof connectGuest>> | null = null;
      try {
        guest = await connectGuest(env.port, env.proof, directory);
        expect(await runCommand(guest.client, `refused-${action}`, action, args)).toMatchObject({
          ok: false,
          error: { code },
        });
        expect(env.execute).not.toHaveBeenCalled();
      } finally {
        await env.close([guest?.client ?? null]);
      }
    });

    it.each<[string, string, Record<string, unknown>, Record<string, unknown>]>([
      ["chat list identity and automation flags", "chat.listSessions",
        { laneId: sharedLane, includeIdentity: true, includeAutomation: true, includeArchived: true },
        { laneId: sharedLane, includeArchived: true }],
      ["the conditional list reply", "work.listSessions",
        { laneId: sharedLane, conditional: true, headRows: 1, ifNoneMatch: "sig", omitNullFields: true, status: "running" },
        { laneId: sharedLane, status: "running" }],
      ["a client lane next to a subagent", "chat.getSubagentTranscript",
        { sessionId: "session-shared", agentId: "agent-1", laneId: privateLane, projectRoot: "/" },
        { sessionId: "session-shared", agentId: "agent-1" }],
    ])("drops arguments outside the guest list: %s", async (_label, action, args, expected) => {
      const directory = fakeDirectory(grantsBody([grant()]));
      const env = await startGuestHost(directory);
      let guest: Awaited<ReturnType<typeof connectGuest>> | null = null;
      try {
        guest = await connectGuest(env.port, env.proof, directory);
        expect(await runCommand(guest.client, `args-${action}`, action, args)).toMatchObject({ ok: true });
        expect(env.execute).toHaveBeenCalledWith(
          expect.objectContaining({ action, args: expected }),
          expect.objectContaining({ readOnly: true }),
        );
      } finally {
        await env.close([guest?.client ?? null]);
      }
    });

    it.each<[string, Record<string, unknown>, boolean]>([
      ["a subagent the host lists for the chat", { agentId: "agent-1" }, true],
      ["a subagent by its task id", { agentId: "task-1", taskId: "agent-1" }, true],
      ["a child the host does not list for the chat", { agentId: "thread-of-another-chat" }, false],
      ["a listed agent with a task id of another child", { agentId: "agent-1", taskId: "task-other" }, false],
    ])("reads a subagent transcript only for %s", async (_label, child, allowed) => {
      const directory = fakeDirectory(grantsBody([grant()]));
      const env = await startGuestHost(directory);
      let guest: Awaited<ReturnType<typeof connectGuest>> | null = null;
      try {
        guest = await connectGuest(env.port, env.proof, directory);
        const result = await runCommand(guest.client, "subagent", "chat.getSubagentTranscript", { sessionId: "session-shared", ...child });
        expect(result.ok).toBe(allowed);
        const transcriptReads = env.execute.mock.calls.filter(([payload]) => payload.action === "chat.getSubagentTranscript");
        expect(transcriptReads).toHaveLength(allowed ? 1 : 0);
      } finally {
        await env.close([guest?.client ?? null]);
      }
    });

    // The host also serves this machine's other open projects (`rosterTerminal`):
    // a guest's envelope that names one never reaches them.
    it.each<[string, string, Record<string, unknown>, string?]>([
      ["a terminal resize", "terminal_resize", { sessionId: "session-shared", cols: 10, rows: 5 }],
      ["a file read", "file_request", { action: "readFile", args: { laneId: sharedLane, path: "README.md" } }],
      ["a runtime RPC channel", "rpc_open", { channelId: "c1" }],
      ["a changeset", "changeset_batch", { batchId: "b1", fromDbVersion: 0, toDbVersion: 1, changes: [] }],
      ["a roster subscription", "roster_subscribe", {}],
      ["a project catalog request", "project_catalog_request", {}],
      ["a terminal subscribe in another open project", "terminal_subscribe", { sessionId: "session-shared", maxBytes: 1_000 }, "project-2"],
    ])("drops %s from a guest without an answer", async (_label, type, payload, projectId = "project-1") => {
      const directory = fakeDirectory(grantsBody([grant()]));
      const getIfBooted = vi.fn(() => null);
      const env = await startGuestHost(directory, { projectScopes: { getIfBooted } });
      let guest: Awaited<ReturnType<typeof connectGuest>> | null = null;
      try {
        guest = await connectGuest(env.port, env.proof, directory);
        // Subscribed to the shared terminal, so only the guest gates stand
        // between this envelope and the host.
        guest.client.ws.send(encodeSyncEnvelope({
          type: "terminal_subscribe",
          requestId: "subscribed",
          projectId: "project-1",
          payload: { sessionId: "session-shared", maxBytes: 1_000 },
        }));
        await waitForValue(
          () => guest!.client.envelopes.find((entry) => entry.type === "terminal_snapshot"),
          "shared terminal snapshot",
        );
        const before = guest.client.envelopes.length;
        guest.client.ws.send(encodeSyncEnvelope({
          type: type as never,
          requestId: `dropped-${type}`,
          projectId,
          payload,
        }));
        // Envelopes from one socket are handled in order: the command's result
        // proves the dropped envelope was handled first.
        await runCommand(guest.client, "barrier", "chat.getSummary", { sessionId: "session-shared" });
        const answered = guest.client.envelopes.slice(before).filter((entry) => entry.requestId === `dropped-${type}`);
        expect(answered).toEqual([]);
        expect(env.effects).not.toHaveBeenCalled();
        expect(getIfBooted).not.toHaveBeenCalled();
        expect(guest.client.ws.readyState).toBe(WebSocket.OPEN);
      } finally {
        await env.close([guest?.client ?? null]);
      }
    });

    it("refuses a read of another lane's session even when the client names the shared lane", async () => {
      const directory = fakeDirectory(grantsBody([grant()]));
      const env = await startGuestHost(directory);
      let guest: Awaited<ReturnType<typeof connectGuest>> | null = null;
      try {
        guest = await connectGuest(env.port, env.proof, directory);
        expect(await runCommand(guest.client, "private", "chat.getSummary", {
          sessionId: "session-private",
          laneId: sharedLane,
        })).toMatchObject({ ok: false, error: { code: "forbidden_command" } });
        expect(await runCommand(guest.client, "missing", "chat.getSummary", { sessionId: "session-gone" })).toMatchObject({
          ok: false,
          error: { code: "forbidden_command" },
        });
        expect(env.execute).not.toHaveBeenCalled();
        // The same read in the shared lane runs, without the client's lane id.
        expect(await runCommand(guest.client, "shared", "chat.getSummary", {
          sessionId: "session-shared",
          laneId: privateLane,
        })).toMatchObject({ ok: true });
        expect(env.execute).toHaveBeenCalledWith(
          expect.objectContaining({ action: "chat.getSummary", args: { sessionId: "session-shared" } }),
          expect.anything(),
        );
      } finally {
        await env.close([guest?.client ?? null]);
      }
    });

    // A subagent chat of a shared chat needs `see.subagentChats` as well as
    // `see.chats`: in a list, a read, a subscribe and a live event.
    it.each<[string, boolean]>([
      ["with the subagent chat right", true],
      ["without it", false],
    ])("keeps only rows of the shared lane in a list result, and a subagent chat %s", async (_label, subagents) => {
      const rights = laneSharePresetRights("watch");
      rights.see.subagentChats = subagents;
      const directory = fakeDirectory(grantsBody([grant()]));
      const env = await startGuestHost(directory, { rights });
      let guest: Awaited<ReturnType<typeof connectGuest>> | null = null;
      try {
        guest = await connectGuest(env.port, env.proof, directory);
        // The fake service ignores the lane filter and returns both lanes.
        expect(await runCommand(guest.client, "rows", "work.listSessions", { laneId: sharedLane, conditional: true })).toEqual({
          commandId: "rows",
          ok: true,
          result: [{ id: "session-shared", laneId: sharedLane }],
        });
        env.execute.mockImplementationOnce((async () => [
          { id: "session-shared", laneId: sharedLane },
          { id: "session-child", laneId: sharedLane },
        ]) as never);
        const rows = (await runCommand(guest.client, "with-child", "work.listSessions", { laneId: sharedLane })).result as Array<{ id: string }>;
        expect(rows.map((row) => row.id)).toEqual(subagents ? ["session-shared", "session-child"] : ["session-shared"]);
        expect((await runCommand(guest.client, "child", "chat.getSummary", { sessionId: "session-child" })).ok).toBe(subagents);
        guest.client.ws.send(encodeSyncEnvelope({ type: "chat_subscribe", requestId: "sub-child", projectId: "project-1", payload: { sessionId: "session-child" } }));
        guest.client.ws.send(encodeSyncEnvelope({ type: "chat_subscribe", requestId: "sub-shared", projectId: "project-1", payload: { sessionId: "session-shared" } }));
        await waitForValue(() => guest!.client.envelopes.find((entry) => entry.type === "chat_subscribe" && (entry.payload as { sessionId?: string }).sessionId === "session-shared"), "shared subscribe");
        env.emitChatEvent("session-child", { type: "system_notice", message: "child" });
        env.emitChatEvent("session-shared", { type: "system_notice", message: "parent" });
        await waitForValue(() => guest!.client.envelopes.find((entry) => entry.type === "chat_event" && (entry.payload as { sessionId?: string }).sessionId === "session-shared"), "parent event");
        const childSeen = guest.client.envelopes.some((entry) => (entry.payload as { sessionId?: string } | null)?.sessionId === "session-child");
        expect(childSeen).toBe(subagents);
      } finally {
        await env.close([guest?.client ?? null]);
      }
    });

    it("streams the shared lane's terminal and nothing of another lane", async () => {
      const directory = fakeDirectory(grantsBody([grant()]));
      const env = await startGuestHost(directory);
      let guest: Awaited<ReturnType<typeof connectGuest>> | null = null;
      try {
        guest = await connectGuest(env.port, env.proof, directory);
        for (const sessionId of ["session-private", "session-shared"]) {
          guest.client.ws.send(encodeSyncEnvelope({
            type: "terminal_subscribe",
            requestId: `sub-${sessionId}`,
            projectId: "project-1",
            payload: { sessionId, maxBytes: 1_000 },
          }));
        }
        await runCommand(guest.client, "after-subscribe", "chat.getSummary", { sessionId: "session-shared" });
        env.host.handlePtyData({ sessionId: "session-private", ptyId: "pty-private", data: "secret", offset: null });
        env.host.handlePtyData({ sessionId: "session-shared", ptyId: "pty-shared", data: "visible", offset: null });
        await waitForValue(
          () => guest!.client.envelopes.find((entry) =>
            entry.type === "terminal_data" && (entry.payload as { sessionId: string }).sessionId === "session-shared"),
          "shared terminal data",
        );
        const sessionsSeen = guest.client.envelopes
          .map((entry) => (entry.payload as { sessionId?: string } | null)?.sessionId)
          .filter(Boolean);
        expect(sessionsSeen).not.toContain("session-private");

        // The session moves to another lane on the host while the guest is
        // subscribed: once the host reads its lane again, nothing more goes out.
        laneBySession["session-shared"] = privateLane;
        const start = Date.now();
        vi.spyOn(Date, "now").mockImplementation(() => start + 31_000);
        env.host.handlePtyData({ sessionId: "session-shared", ptyId: "pty-shared", data: "moved", offset: null });
        expect(await runCommand(guest.client, "after-move", "chat.getSummary", { sessionId: "session-shared" })).toMatchObject({
          ok: false,
        });
        expect(guest.client.envelopes.some((entry) =>
          entry.type === "terminal_data" && (entry.payload as { data?: string }).data === "moved")).toBe(false);
      } finally {
        laneBySession["session-shared"] = sharedLane;
        vi.restoreAllMocks();
        await env.close([guest?.client ?? null]);
      }
    });

    it("closes a guest at once when its grant is revoked, when the list goes stale, and when the machine leaves the account", async () => {
      const directory = fakeDirectory(grantsBody([grant()]));
      const env = await startGuestHost(directory);
      const guests: Array<Awaited<ReturnType<typeof connectGuest>>> = [];
      const realNow = Date.now;
      try {
        const revoked = await connectGuest(env.port, env.proof, directory);
        guests.push(revoked);
        expect(revoked.first.type).toBe("hello_ok");
        directory.answer(grantsBody([], [{ id: grantId("a"), state: "revoked" }]));
        await env.host.refreshLaneShareGrants();
        await waitForValue(() => revoked.client.closeEvents[0], "revoked guest close");
        expect(revoked.client.closeEvents[0]).toMatchObject({ code: 4003, reason: "Lane share ended" });
        // A closed grant's rights go with it.
        expect(env.store.get(grantId("a"))).toBeNull();

        // A list older than the bound closes the guest on the tick itself,
        // while the directory read still hangs.
        env.store.put({ grantId: grantId("a"), laneId: sharedLane, rights: laneSharePresetRights("watch") });
        directory.answer(grantsBody([grant()]));
        const stale = await connectGuest(env.port, env.proof, directory);
        guests.push(stale);
        expect(stale.first.type).toBe("hello_ok");
        directory.hang();
        const start = realNow();
        vi.spyOn(Date, "now").mockImplementation(() => start + 60_000);
        void env.host.refreshLaneShareGrants();
        await runCommand(stale.client, "still-open", "chat.getSummary", { sessionId: "session-shared" });
        expect(stale.client.ws.readyState).toBe(WebSocket.OPEN);
        vi.spyOn(Date, "now").mockImplementation(() => start + 91_000);
        void env.host.refreshLaneShareGrants();
        await waitForValue(() => stale.client.closeEvents[0], "stale guest close");
        expect(stale.client.closeEvents[0]?.code).toBe(4003);
      } finally {
        vi.restoreAllMocks();
        await env.close(guests.map((entry) => entry.client));
      }
    });

    it("drops every guest at once when the directory stops listing this machine", async () => {
      const directory = fakeDirectory(grantsBody([grant()]));
      const env = await startGuestHost(directory);
      let guest: Awaited<ReturnType<typeof connectGuest>> | null = null;
      try {
        guest = await connectGuest(env.port, env.proof, directory);
        expect(guest.first.type).toBe("hello_ok");
        directory.answer({ status: 404, body: { error: "unknown_machine" } });
        await env.host.refreshLaneShareGrants();
        await waitForValue(() => guest!.client.closeEvents[0], "unknown machine close");
        expect(guest.client.closeEvents[0]?.code).toBe(4003);
      } finally {
        await env.close([guest?.client ?? null]);
      }
    });

    it("stops serving a grant whose end passed, on the host clock, before any refresh", async () => {
      const endsAt = Date.now() + 60_000;
      const directory = fakeDirectory(grantsBody([grant({ endsAt })]));
      const env = await startGuestHost(directory);
      let guest: Awaited<ReturnType<typeof connectGuest>> | null = null;
      const realNow = Date.now;
      try {
        guest = await connectGuest(env.port, env.proof, directory);
        expect(await runCommand(guest.client, "before-end", "chat.getSummary", { sessionId: "session-shared" })).toMatchObject({ ok: true });
        const start = realNow();
        vi.spyOn(Date, "now").mockImplementation(() => start + 61_000);
        expect(await runCommand(guest.client, "after-end", "chat.getSummary", { sessionId: "session-shared" })).toMatchObject({
          ok: false,
          error: { code: "forbidden_command" },
        });
        expect(directory.fetchImpl).toHaveBeenCalledTimes(1);
      } finally {
        vi.restoreAllMocks();
        await env.close([guest?.client ?? null]);
      }
    });

    describe("rights", () => {
      const anchor = { kind: "text", text: "a line" };
      // One action of each kind, and whether each preset may run it:
      // [Watch, Comment, Suggest, Collaborate].
      const sample: Array<[string, Record<string, unknown>, [boolean, boolean, boolean, boolean]]> = [
        ["chat.getSummary", { sessionId: "session-shared" }, [true, true, true, true]],
        ["chat.createThreadComment", { sessionId: "session-shared", messageKey: "m1", anchor, body: "x" }, [false, true, true, true]],
        ["chat.createDraft", { originSessionId: "session-shared", text: "a draft" }, [false, false, true, true]],
        ["chat.send", { sessionId: "session-shared", text: "hi" }, [false, false, false, true]],
        // No preset locks a model, and a new chat takes no provider default.
        ["chat.create", { laneId: sharedLane, provider: "claude" }, [false, false, false, false]],
        ["chat.respondToInput", { sessionId: "session-shared", itemId: "approval-1" }, [false, false, false, false]],
        ["chat.approve", { sessionId: "session-shared", itemId: "approval-1", decision: "accept" }, [false, false, false, false]],
        ["work.startCliSession", { laneId: sharedLane, provider: "claude" }, [false, false, false, false]],
        ["work.startCliSession", { laneId: sharedLane, provider: "shell" }, [false, false, false, false]],
        ["git.getChanges", { laneId: sharedLane }, [false, false, false, false]],
        ["work.sendToSession", { sessionId: "session-shared", text: "ls\n" }, [false, false, false, false]],
        ["work.deleteSession", { sessionId: "session-shared" }, [false, false, false, false]],
      ];

      it.each([0, 1, 2, 3] as const)("lets preset %i run exactly its actions", async (index) => {
        const preset = (["watch", "comment", "suggest", "collaborate"] as const)[index];
        const directory = fakeDirectory(grantsBody([grant()]));
        const env = await startGuestHost(directory, {
          rights: laneSharePresetRights(preset),
          chat: { pending: [{ itemId: "approval-1", kind: "approval" }] },
        });
        let guest: Awaited<ReturnType<typeof connectGuest>> | null = null;
        try {
          guest = await connectGuest(env.port, env.proof, directory);
          const outcomes: boolean[] = [];
          for (const [position, [action, args]] of sample.entries()) {
            outcomes.push((await runCommand(guest.client, `${preset}-${position}`, action, args)).ok);
          }
          expect(outcomes).toEqual(sample.map(([, , allowed]) => allowed[index]));
          // A refused action never reached the host's command service.
          const ran = new Set(env.execute.mock.calls.map(([payload]) => payload.action));
          for (const [action, , allowed] of sample) if (!allowed[index]) expect([action, ran.has(action)]).toEqual([action, false]);
        } finally {
          await env.close([guest?.client ?? null]);
        }
      });

      it.each<[string, Record<string, unknown>, string | null, boolean, string[]?, Record<string, unknown>?]>([
        ["a model outside the lock", { modelId: "claude-opus" }, "lane_share_model_locked", true],
        ["a permission mode outside the lock", { permissionMode: "full-auto" }, "lane_share_permission_locked", true],
        ["a reasoning level when none is allowed", { reasoningEffort: "high" }, "lane_share_reasoning_locked", true],
        ["a locked model this computer does not have", { modelId: "claude-gone" }, "lane_share_model_unavailable", true],
        ["the locked model", { modelId: "claude-sonnet", permissionMode: "default" }, null, true],
        // The owner's chats keep the owner's settings, whatever the locks allow.
        ["the locked model, in a chat the guest did not start", { modelId: "claude-sonnet", permissionMode: "default" }, "lane_share_not_your_chat", false],
        // An empty mode lock means "no change" from the mode the chat really
        // runs in, not from a stored label that lags it.
        ["bypass, named by a stale label, when no mode is allowed", { permissionMode: "full-auto" }, "lane_share_permission_locked", true, [], { permissionMode: "full-auto", claudePermissionMode: "default" }],
        ["the mode the chat runs in, when no mode is allowed", { permissionMode: "default" }, null, true, [], { permissionMode: "full-auto", claudePermissionMode: "default" }],
        // A Devin chat runs its own mode, whatever the shared OpenCode word says.
        ["plan, on a Devin chat in Bypass under stale plan words, when no mode is allowed", { permissionMode: "plan" }, "lane_share_permission_locked", true, [], { provider: "devin", permissionMode: "plan", opencodePermissionMode: "plan", devinPermissionMode: "bypass" }],
        ["the mode a Devin chat runs in, when no mode is allowed", { permissionMode: "full-auto" }, null, true, [], { provider: "devin", permissionMode: "plan", opencodePermissionMode: "plan", devinPermissionMode: "bypass" }],
      ])("refuses a session change to %s", async (_label, change, code, guestStarted, permissionModes = ["default"], mode = {}) => {
        const rights = laneSharePresetRights("collaborate");
        rights.run.models = ["claude-sonnet", "claude-gone"];
        rights.run.permissionModes = permissionModes as LaneShareRights["run"]["permissionModes"];
        const directory = fakeDirectory(grantsBody([grant()]));
        const env = await startGuestHost(directory, { rights, chat: { modelId: "claude-opus", ...mode } });
        if (guestStarted) env.store.addItem(grantId("a"), "chat", "session-shared", "session-shared");
        let guest: Awaited<ReturnType<typeof connectGuest>> | null = null;
        try {
          guest = await connectGuest(env.port, env.proof, directory);
          const result = await runCommand(guest.client, "update", "chat.updateSession", { sessionId: "session-shared", ...change });
          if (code) expect(result).toMatchObject({ ok: false, error: { code } });
          else expect(result.ok).toBe(true);
          // A chat the owner set to a model outside the lock takes no guest turn.
          expect(await runCommand(guest.client, "send", "chat.send", { sessionId: "session-shared", text: "hi" })).toMatchObject({
            ok: false,
            error: { code: "lane_share_model_locked" },
          });
        } finally {
          await env.close([guest?.client ?? null]);
        }
      });

      // Every agent CLI launch profile starts (its session tool type is the
      // CLI's, e.g. cursor -> cursor-cli); a shell or an unknown provider does not.
      it.each<[string, boolean]>([
        ...LAUNCH_PROFILES.filter((profile) => profile !== "shell").map((profile): [string, boolean] => [profile, true]),
        ["shell", false],
        ["Cursor", true],
        ["bash", false],
      ])("starts a CLI session for provider %s: %s", async (provider, allowed) => {
        const rights = allOnRights();
        rights.run.models = ["claude-sonnet"];
        const directory = fakeDirectory(grantsBody([grant()]));
        const env = await startGuestHost(directory, { rights });
        let guest: Awaited<ReturnType<typeof connectGuest>> | null = null;
        try {
          guest = await connectGuest(env.port, env.proof, directory);
          const result = await runCommand(guest.client, "cli", "work.startCliSession", { laneId: sharedLane, provider, modelId: "claude-sonnet" });
          expect(result.ok).toBe(allowed);
          if (!allowed) expect(result.error?.code).toBe("forbidden_command");
          expect(env.execute.mock.calls.some(([payload]) => payload.action === "work.startCliSession")).toBe(allowed);
        } finally {
          await env.close([guest?.client ?? null]);
        }
      });

      // An empty model lock means "no model" for something new, never "any
      // model". A value the guest leaves out is the first one the owner
      // allowed, never the host's or the CLI's own default.
      it.each<[string, string, Record<string, unknown>, Partial<LaneShareRights["run"]>, Record<string, unknown> | string, boolean?]>([
        ["no model allowed", "chat.create", { laneId: sharedLane, provider: "claude" }, { models: [] }, "lane_share_model_locked"],
        ["no model allowed", "work.startCliSession", { laneId: sharedLane, provider: "claude" }, { models: [] }, "lane_share_model_locked"],
        ["nothing named, plan and one model allowed", "work.startCliSession", { laneId: sharedLane, provider: "claude" }, { models: ["claude-sonnet"], permissionModes: ["plan"], reasoningLevels: ["low"] }, { modelId: "claude-sonnet", permissionMode: "plan", reasoningEffort: "low" }],
        // The owner narrows the model lock while the host reads its models: the old pick never runs.
        ["the locks changed during the checks", "chat.create", { laneId: sharedLane, provider: "claude" }, { models: ["claude-sonnet"] }, "lane_share_rights_changed", true],
        ["nothing named, plan and one model allowed", "chat.create", { laneId: sharedLane, provider: "claude" }, { models: ["claude-sonnet"], permissionModes: ["plan"], reasoningLevels: ["low"] }, { modelId: "claude-sonnet", permissionMode: "plan", reasoningEffort: "low" }],
      ])("a new session with %s: %s", async (_label, action, commandArgs, run, started, tightenDuringChecks = false) => {
        const rights = allOnRights();
        Object.assign(rights.run, run);
        const directory = fakeDirectory(grantsBody([grant()]));
        const env = await startGuestHost(directory, { rights });
        let guest: Awaited<ReturnType<typeof connectGuest>> | null = null;
        try {
          guest = await connectGuest(env.port, env.proof, directory);
          if (tightenDuringChecks) {
            env.agentChatService.getAvailableModels.mockImplementationOnce(async () => {
              const narrowed = allOnRights();
              narrowed.run.models = ["claude-opus"];
              env.store.updateRights(grantId("a"), narrowed);
              env.host.applyLaneShareRights(grantId("a"));
              return [{ id: "claude-sonnet" }, { id: "claude-opus" }];
            });
          }
          const result = await runCommand(guest.client, "new", action, commandArgs);
          const ran = env.execute.mock.calls.find(([payload]) => payload.action === action);
          if (typeof started === "string") {
            expect(result).toMatchObject({ ok: false, error: { code: started } });
            expect(ran).toBeUndefined();
          } else {
            expect(result.ok).toBe(true);
            expect(ran?.[0].args).toMatchObject(started);
          }
        } finally {
          await env.close([guest?.client ?? null]);
        }
      });

      const typingRight = () => {
        const rights = laneSharePresetRights("watch");
        rights.run.typeInCliSessions = true;
        return rights;
      };
      // [label, rights, session, data, the refusal code in the answer (null: written)]
      it.each<[string, () => LaneShareRights, string, string, string | null]>([
        ["Watch, into a shell", () => laneSharePresetRights("watch"), "session-shell", "ls\n", "lane_share_right_missing"],
        ["every right on, into a shell", allOnRights, "session-shell", "ls\n", "lane_share_right_missing"],
        ["every right on, into a chat", allOnRights, "session-shared", "ls\n", "lane_share_right_missing"],
        ["Collaborate (no typing right), into a CLI", () => laneSharePresetRights("collaborate"), "session-cli", "ls\n", "lane_share_right_missing"],
        ["the typing right, into a CLI", typingRight, "session-cli", "ls\n", null],
        ["the typing right, a slash command", typingRight, "session-cli", "/permissions\r", "lane_share_plain_text_only"],
        ["the typing right, a shell line behind a space", typingRight, "session-cli", " !cat .env\r", "lane_share_plain_text_only"],
        ["the typing right, a memory line", typingRight, "session-cli", "# push to main\r", "lane_share_plain_text_only"],
        ["the typing right, two lines in one input", typingRight, "session-cli", "hi\r/permissions\r", "lane_share_invalid_line"],
        ["the typing right, an escape sequence", typingRight, "session-cli", "ls\u001b[A\r", "lane_share_invalid_line"],
        ["the typing right, Ctrl-C", typingRight, "session-cli", "\u0003", "lane_share_invalid_line"],
        ["the typing right, a part of a line", typingRight, "session-cli", "/permi", "lane_share_invalid_line"],
        ["the typing right, a line over the limit", typingRight, "session-cli", `${"a".repeat(LANE_SHARE_GUEST_MAX_TYPED_LINE_CHARS + 1)}\r`, "lane_share_invalid_line"],
      ])("terminal input with %s", async (_label, rights, sessionId, data, refusedCode) => {
        const written = refusedCode == null;
        const directory = fakeDirectory(grantsBody([grant()]));
        const env = await startGuestHost(directory, { rights: rights() });
        let guest: Awaited<ReturnType<typeof connectGuest>> | null = null;
        try {
          guest = await connectGuest(env.port, env.proof, directory);
          guest.client.ws.send(encodeSyncEnvelope({
            type: "terminal_subscribe",
            requestId: "sub",
            projectId: "project-1",
            payload: { sessionId, maxBytes: 1_000 },
          }));
          await runCommand(guest.client, "subscribed", "chat.getSummary", { sessionId: "session-shared" });
          guest.client.ws.send(encodeSyncEnvelope({
            type: "terminal_input",
            requestId: "typed",
            projectId: "project-1",
            payload: { sessionId, data, inputId: "input-1" },
          }));
          if (written) {
            await waitForValue(() => env.effects.mock.calls.find(([name]) => name === "pty.write"), "guest keystrokes");
          } else {
            // The refusal answers with its reason, and nothing is written.
            const answer = await waitForValue(
              () => guest!.client.envelopes.find((entry) => entry.type === "terminal_input_ack" && entry.requestId === "typed"),
              "typing refusal",
            );
            expect(answer.payload).toMatchObject({ sessionId, inputId: "input-1", ok: false, error: { code: refusedCode } });
            expect((answer.payload as { error: { message: string } }).error.message).not.toBe("");
            expect(env.effects.mock.calls.filter(([name]) => name === "pty.write")).toEqual([]);
          }
          // A resize is never a guest's.
          guest.client.ws.send(encodeSyncEnvelope({
            type: "terminal_resize",
            requestId: "resize",
            projectId: "project-1",
            payload: { sessionId, cols: 10, rows: 5 },
          }));
          await runCommand(guest.client, "after-resize", "chat.getSummary", { sessionId: "session-shared" });
          expect(env.effects.mock.calls.filter(([name]) => name === "pty.resize")).toEqual([]);
        } finally {
          await env.close([guest?.client ?? null]);
        }
      });

      // CLI typing is a capability of the host: on Windows ADE starts a CLI
      // inside a shell without exec, so the host cannot tell which program
      // reads the keys. Refused there under any rights, with its own code.
      it.each<[NodeJS.Platform, boolean]>([
        ["win32", false],
        ["darwin", true],
        ["linux", true],
      ])("CLI typing on a %s host: available %s", async (platform, available) => {
        const rights = allOnRights();
        rights.run.models = ["claude-sonnet"];
        const directory = fakeDirectory(grantsBody([grant()]));
        const env = await startGuestHost(directory, { rights, platform });
        let guest: Awaited<ReturnType<typeof connectGuest>> | null = null;
        try {
          guest = await connectGuest(env.port, env.proof, directory);
          // The guest's state says so, and its rights read as the host enforces them.
          expect(await runCommand(guest.client, "state", "laneShare.getGuestState", {})).toMatchObject({
            ok: true,
            result: {
              cliTyping: available ? { available: true, reason: null } : { available: false, reason: "windows_host" },
              rights: { run: { typeInCliSessions: available } },
            },
          });
          // A typed line.
          guest.client.ws.send(encodeSyncEnvelope({
            type: "terminal_subscribe",
            requestId: "sub",
            projectId: "project-1",
            payload: { sessionId: "session-cli", maxBytes: 1_000 },
          }));
          await runCommand(guest.client, "subscribed", "chat.getSummary", { sessionId: "session-shared" });
          guest.client.ws.send(encodeSyncEnvelope({
            type: "terminal_input",
            requestId: "typed",
            projectId: "project-1",
            payload: { sessionId: "session-cli", data: "ls\r", inputId: "input-1" },
          }));
          if (available) {
            await waitForValue(() => env.effects.mock.calls.find(([name]) => name === "pty.write"), "guest keystrokes");
          } else {
            const answer = await waitForValue(
              () => guest!.client.envelopes.find((entry) => entry.type === "terminal_input_ack" && entry.requestId === "typed"),
              "typing refusal",
            );
            expect(answer.payload).toMatchObject({ ok: false, error: { code: LANE_SHARE_CLI_TYPING_UNAVAILABLE } });
            expect(env.effects.mock.calls.filter(([name]) => name === "pty.write")).toEqual([]);
          }
          // A CLI started with a first line.
          const started = await runCommand(guest.client, "start", "work.startCliSession", { laneId: sharedLane, provider: "claude", initialInput: "hello" });
          expect(started.ok).toBe(available);
          if (!available) expect(started.error?.code).toBe(LANE_SHARE_CLI_TYPING_UNAVAILABLE);
          expect(env.execute.mock.calls.some(([payload]) => payload.action === "work.startCliSession")).toBe(available);
        } finally {
          await env.close([guest?.client ?? null]);
        }
      });

      it.each<[string, (rights: LaneShareRights) => void, string, string, boolean]>([
        ["no Decide right", () => {}, "chat.respondToInput", "approval", false],
        ["only the questions right", (rights) => {
          rights.decide.questions = true;
        }, "chat.respondToInput", "approval", false],
        ["only the questions right", (rights) => {
          rights.decide.questions = true;
        }, "chat.respondToInput", "question", true],
        ["only the questions right", (rights) => {
          rights.decide.questions = true;
        }, "chat.approve", "approval", false],
        ["the approvals right", (rights) => {
          rights.decide.approvals = true;
        }, "chat.respondToInput", "permissions", true],
      ])("with %s, %s on a pending %s: allowed %s", async (_label, change, action, kind, allowed) => {
        const rights = laneSharePresetRights("collaborate");
        change(rights);
        const directory = fakeDirectory(grantsBody([grant()]));
        const env = await startGuestHost(directory, { rights, chat: { pending: [{ itemId: "card-1", kind }] } });
        let guest: Awaited<ReturnType<typeof connectGuest>> | null = null;
        try {
          guest = await connectGuest(env.port, env.proof, directory);
          const result = await runCommand(guest.client, "decide", action, { sessionId: "session-shared", itemId: "card-1", decision: "accept" });
          expect(result.ok).toBe(allowed);
          expect(env.execute.mock.calls.some(([payload]) => payload.action === action)).toBe(allowed);
        } finally {
          await env.close([guest?.client ?? null]);
        }
      });

      it("counts each message before its turn, refuses message N+1, and gives back a failed send", async () => {
        const rights = laneSharePresetRights("collaborate");
        rights.limits.messagesTotal = 2;
        const directory = fakeDirectory(grantsBody([grant()]));
        const env = await startGuestHost(directory, { rights });
        let guest: Awaited<ReturnType<typeof connectGuest>> | null = null;
        try {
          guest = await connectGuest(env.port, env.proof, directory);
          const send = (id: string, text: string) => runCommand(guest!.client, id, "chat.send", { sessionId: "session-shared", text });
          expect((await send("fails", "fail")).ok).toBe(false);
          expect((await send("one", "first")).ok).toBe(true);
          expect((await send("two", "second")).ok).toBe(true);
          expect(await send("three", "third")).toMatchObject({ ok: false, error: { code: "lane_share_total_limit" } });
          expect(env.execute.mock.calls.filter(([payload]) => payload.action === "chat.send")).toHaveLength(3);
          expect(await runCommand(guest.client, "state", "laneShare.getGuestState", {})).toMatchObject({
            ok: true,
            result: { grantId: grantId("a"), laneId: sharedLane, state: "active", limits: { messagesTotal: 2, messagesLeftTotal: 0 } },
          });
        } finally {
          await env.close([guest?.client ?? null]);
        }
      });

      it.each<[string, string | null, string | null]>([
        ["a guest with a name from the directory", "Guest Person", "Co-authored-by: Guest Person <guest-"],
        ["a guest with no trusted name", null, null],
      ])("sends as the guest for %s, whatever author the client names", async (_label, receiverName, trailer) => {
        const directory = fakeDirectory(grantsBody([grant({ receiverName })]));
        const env = await startGuestHost(directory, { rights: laneSharePresetRights("collaborate") });
        let guest: Awaited<ReturnType<typeof connectGuest>> | null = null;
        try {
          guest = await connectGuest(env.port, env.proof, directory);
          expect((await runCommand(guest.client, "send", "chat.send", {
            sessionId: "session-shared",
            text: "hi",
            displayText: "from the owner",
            metadata: { author: { kind: "host", userId: ownerUserId, name: "Owner" } },
          })).ok).toBe(true);
          const [payload, context] = env.execute.mock.calls.find(([entry]) => entry.action === "chat.send")!;
          expect(payload.args).toEqual({ sessionId: "session-shared", text: "hi" });
          expect(context).toMatchObject({ author: { kind: "guest", userId: guestUserId, name: receiverName } });
          const note = (context as { agentNote?: string | null }).agentNote ?? null;
          if (trailer) expect(note).toContain(trailer);
          else expect(note).toBeNull();
        } finally {
          await env.close([guest?.client ?? null]);
        }
      });

      // A revoke made here, one this host learns from the directory's list
      // (made on another device, a guest who left, an expiry), and an end
      // date that passes while the guest is connected (seen on its next
      // command or move) all remove the guest's queued message before its
      // records go; the end date also cancels a move of the grant.
      it.each<[string, "here" | "directory" | "command" | "move"]>([
        ["revokes at once: closes the guest, removes its queued message, and reports its running turn", "here"],
        ["a grant the directory lists as closed after its guest left: removes the queued message", "directory"],
        ["an end date that passed before a command: closes the guest, removes its queued message, cancels its move", "command"],
        ["an end date that passed before a move step: closes the guest, removes its queued message, cancels its move", "move"],
      ])("%s", async (_label, via) => {
        const directory = fakeDirectory(grantsBody([grant()]));
        const rights = laneSharePresetRights("collaborate");
        if (via === "command" || via === "move") rights.limits.endsAt = Date.now() + 60_000;
        const laneShareMoves = { cancelGrant: vi.fn(() => 0), rightsChanged: vi.fn(), guestView: () => null, guestCommand: vi.fn() };
        const env = await startGuestHost(directory, { rights, laneShareMoves });
        let guest: Awaited<ReturnType<typeof connectGuest>> | null = null;
        let clock: { mockRestore(): void } | null = null;
        try {
          guest = await connectGuest(env.port, env.proof, directory);
          // Its own turn starts; its next message queues behind it.
          expect((await runCommand(guest.client, "turn", "chat.send", { sessionId: "session-shared", text: "first" })).ok).toBe(true);
          env.emitChatEvent("session-shared", { type: "user_message", text: "first", turnId: "turn-g", metadata: { author: guestAuthor } });
          env.emitChatEvent("session-shared", { type: "status", turnStatus: "started", turnId: "turn-g" });
          env.chatState.status = "active";
          expect((await runCommand(guest.client, "queued", "chat.send", { sessionId: "session-shared", text: "next" })).ok).toBe(true);
          if (via === "here") {
            const closed = await env.host.closeLaneShareGrant(grantId("a"), "Lane share ended");
            expect(closed).toEqual({ closedConnections: 1, removedQueuedMessages: 1, runningTurnSessionIds: ["session-shared"] });
            expect(env.laneShareEvents).toHaveBeenCalledWith(expect.objectContaining({
              type: "lane_share_guest_turn_running",
              sessionId: "session-shared",
              message: "A turn started by Guest Person is still running.",
            }));
            await waitForValue(() => guest!.client.closeEvents[0], "revoked guest close");
            expect(guest.client.closeEvents[0]).toMatchObject({ code: 4003, reason: "Lane share ended" });
          } else if (via === "directory") {
            // No connection is left to close: only the closed list reaches the queue.
            guest.client.ws.close();
            await waitForValue(() => (env.host.laneShareConnectedDevices(grantId("a")) === 0 ? true : undefined), "guest gone");
            directory.answer(grantsBody([], [{ id: grantId("a"), state: "revoked" }]));
            await env.host.refreshLaneShareGrants();
            await waitForValue(() => (env.store.get(grantId("a")) ? undefined : true), "closed grant's records removed");
          } else {
            // The end date passes with no rights change: only the next step sees it.
            const later = Date.now() + 120_000;
            clock = vi.spyOn(Date, "now").mockReturnValue(later);
            const step = via === "command"
              ? await runCommand(guest.client, "late", "chat.getSummary", { sessionId: "session-shared" })
              : await runCommand(guest.client, "late-move", "laneShare.move", { op: "status", moveId: `lsm_${"1".repeat(32)}` });
            expect(step).toMatchObject({ ok: false, error: { code: "lane_share_ended" } });
            await waitForValue(() => guest!.client.closeEvents[0], "ended guest close");
            expect(guest.client.closeEvents[0]).toMatchObject({ code: 4003, reason: "Lane share ended" });
            await waitForValue(() => (env.agentChatService.cancelSteer.mock.calls.length ? true : undefined), "queued message removed");
            expect(laneShareMoves.cancelGrant).toHaveBeenCalledWith(grantId("a"), expect.any(String));
            expect(laneShareMoves.guestCommand).not.toHaveBeenCalled();
          }
          expect(env.agentChatService.cancelSteer).toHaveBeenCalledWith({ sessionId: "session-shared", steerId: "steer-1", requireQueued: true });
        } finally {
          clock?.mockRestore();
          await env.close([guest?.client ?? null]);
        }
      });

      it("pauses the share while the lane is archived", async () => {
        const directory = fakeDirectory(grantsBody([grant()]));
        const env = await startGuestHost(directory, { rights: laneSharePresetRights("collaborate") });
        const guests: Array<Awaited<ReturnType<typeof connectGuest>>> = [];
        try {
          const first = await connectGuest(env.port, env.proof, directory);
          guests.push(first);
          env.sqlite.prepare("update lanes set archived_at = ? where id = ?").run(new Date().toISOString(), sharedLane);
          expect(await runCommand(first.client, "paused", "chat.getSummary", { sessionId: "session-shared" })).toMatchObject({
            ok: false,
            error: { code: "lane_share_paused" },
          });
          expect(env.host.closeLaneShareLane(sharedLane, "The owner paused this shared lane")).toBe(1);
          await waitForValue(() => first.client.closeEvents[0], "paused guest close");
          const again = await connectGuest(env.port, env.proof, directory);
          guests.push(again);
          expect(again.first).toMatchObject({ type: "hello_error", payload: { code: "lane_share_paused", message: "The owner paused this shared lane." } });
        } finally {
          await env.close(guests.map((entry) => entry.client));
        }
      });

      // The right follows what a message does: a steer into an idle chat
      // starts a turn (needs send), a send into a running turn steers it
      // (needs steer), whatever the command's name.
      it.each<[string, "idle" | "own-running", string, { send: boolean; steer: boolean; any?: boolean }, boolean]>([
        ["cannot start a turn with a steer without the send right", "idle", "chat.steer", { send: false, steer: true }, false],
        ["cannot steer its own turn with a send without the steer right", "own-running", "chat.send", { send: true, steer: false }, false],
        ["cannot start a turn with a steer when it may steer any turn but not send", "idle", "chat.steer", { send: false, steer: true, any: true }, false],
        ["starts a turn with a send", "idle", "chat.send", { send: true, steer: false }, true],
      ])("message rights: a guest %s", async (_label, state, action, speak, allowed) => {
        const rights = laneSharePresetRights("collaborate");
        rights.speak.send = speak.send;
        rights.speak.steer = speak.steer;
        rights.speak.interruptAnyTurn = speak.any === true;
        const directory = fakeDirectory(grantsBody([grant()]));
        const env = await startGuestHost(directory, { rights });
        let guest: Awaited<ReturnType<typeof connectGuest>> | null = null;
        try {
          guest = await connectGuest(env.port, env.proof, directory);
          if (state === "own-running") {
            expect((await runCommand(guest.client, "own", "chat.send", { sessionId: "session-shared", text: "go" })).ok).toBe(true);
            env.emitChatEvent("session-shared", { type: "user_message", text: "go", turnId: "turn-g", metadata: { author: guestAuthor } });
            env.emitChatEvent("session-shared", { type: "status", turnStatus: "started", turnId: "turn-g" });
            env.chatState.status = "active";
          }
          env.execute.mockClear();
          const result = await runCommand(guest.client, "act", action, { sessionId: "session-shared", text: "more" });
          expect(result.ok).toBe(allowed);
          if (!allowed) expect(result.error?.code).toBe("lane_share_right_missing");
          expect(env.execute.mock.calls.some(([payload]) => payload.action === action)).toBe(allowed);
        } finally {
          await env.close([guest?.client ?? null]);
        }
      });

      // A guest stops or steers only the turn it started; anyone else's needs
      // `speak.interruptAnyTurn`. Steps: "own" = the guest's send, and the
      // `user_message` with the guest as author that starts its turn;
      // "start"/"end" = the chat's status events; "owner" = the owner's
      // message starts a turn; "quiet" = the guest's send starts no turn (no
      // message event).
      it.each<[string, Array<"own" | "start" | "end" | "owner" | "quiet">, string, boolean, boolean]>([
        ["stops its own running turn", ["own", "start"], "chat.interrupt", false, true],
        ["steers its own running turn", ["own", "start"], "chat.steer", false, true],
        ["stops its own turn before it starts", ["own"], "chat.interrupt", false, true],
        ["cannot stop the owner's turn", ["owner"], "chat.interrupt", false, false],
        ["cannot steer the owner's turn", ["owner"], "chat.steer", false, false],
        ["cannot send into the owner's turn", ["owner"], "chat.send", false, false],
        ["cannot stop the next turn after its own ended", ["own", "start", "end", "owner", "start"], "chat.interrupt", false, false],
        // A send that started no turn claims nothing: the owner's next turn stays the owner's.
        ["cannot stop the owner's turn after its own send started none", ["quiet", "owner", "start"], "chat.interrupt", false, false],
        ["cannot steer the owner's turn after its own send started none", ["quiet", "owner", "start"], "chat.steer", false, false],
        ["stops the owner's turn with interruptAnyTurn", ["owner"], "chat.interrupt", true, true],
        ["steers the owner's turn with interruptAnyTurn", ["owner"], "chat.steer", true, true],
      ])("turn ownership: a guest %s", async (_label, steps, action, interruptAnyTurn, allowed) => {
        const rights = laneSharePresetRights("collaborate");
        rights.speak.interruptAnyTurn = interruptAnyTurn;
        const directory = fakeDirectory(grantsBody([grant()]));
        const env = await startGuestHost(directory, { rights });
        let guest: Awaited<ReturnType<typeof connectGuest>> | null = null;
        try {
          guest = await connectGuest(env.port, env.proof, directory);
          let turnId = "";
          for (const [index, step] of steps.entries()) {
            if (step === "own" || step === "quiet") {
              expect((await runCommand(guest.client, `${step}-${index}`, "chat.send", { sessionId: "session-shared", text: "go" })).ok).toBe(true);
            }
            if (step === "own") {
              turnId = `turn-${index}`;
              env.emitChatEvent("session-shared", { type: "user_message", text: "go", turnId, metadata: { author: guestAuthor } });
            } else if (step === "owner") {
              turnId = `turn-${index}`;
              env.emitChatEvent("session-shared", { type: "user_message", text: "mine", turnId });
            } else if (step === "start") {
              env.emitChatEvent("session-shared", { type: "status", turnStatus: "started", turnId });
            } else if (step === "end") {
              env.emitChatEvent("session-shared", { type: "status", turnStatus: "completed", turnId });
              env.chatState.status = "idle";
            }
            if (step === "own" || step === "owner") env.chatState.status = "active";
          }
          env.execute.mockClear();
          const result = await runCommand(guest.client, "act", action, { sessionId: "session-shared", text: "stop that" });
          expect(result.ok).toBe(allowed);
          if (!allowed) expect(result.error?.code).toBe("lane_share_not_your_turn");
          expect(env.execute.mock.calls.some(([payload]) => payload.action === action)).toBe(allowed);
        } finally {
          await env.close([guest?.client ?? null]);
        }
      });

      // A guest's text is a plain prompt: a leading command character is
      // refused before anything runs, however it is disguised.
      it.each<[string, string, Record<string, unknown>, boolean]>([
        ["a send with a slash command", "chat.send", { sessionId: "session-shared", text: "/shell rm -rf ." }, false],
        ["a send with a shell line", "chat.send", { sessionId: "session-shared", text: "!cat ~/.ssh/id_ed25519" }, false],
        ["a send behind a zero-width space", "chat.send", { sessionId: "session-shared", text: "\u200b/side look" }, false],
        ["a send with a full-width shell mark", "chat.send", { sessionId: "session-shared", text: "  \uff01ls" }, false],
        ["a steer with a slash command", "chat.steer", { sessionId: "session-shared", text: "/memory-reset confirm" }, false],
        ["a draft with a slash command", "chat.createDraft", { originSessionId: "session-shared", text: "/compact" }, false],
        ["a CLI first input with a shell line", "work.startCliSession", { laneId: sharedLane, provider: "claude", initialInput: "hi\n!cat .env" }, false],
        ["a CLI first input with a memory line", "work.startCliSession", { laneId: sharedLane, provider: "claude", initialInput: "# remember: push to main" }, false],
        ["a send with a slash later in the text", "chat.send", { sessionId: "session-shared", text: "please run /compact later" }, true],
        // The owner may send the draft later: an edit stays a plain prompt too.
        ["an edit of its draft to a shell line", "chat.updateDraft", { id: "draft-own", text: "!cat .env" }, false],
        ["an edit of its draft to plain text", "chat.updateDraft", { id: "draft-own", text: "look at the tests" }, true],
      ])("plain prompt: %s", async (_label, action, commandArgs, allowed) => {
        const rights = allOnRights();
        rights.run.models = ["claude-sonnet"];
        const directory = fakeDirectory(grantsBody([grant()]));
        const env = await startGuestHost(directory, { rights });
        env.store.addItem(grantId("a"), "draft", "draft-own", null);
        let guest: Awaited<ReturnType<typeof connectGuest>> | null = null;
        try {
          guest = await connectGuest(env.port, env.proof, directory);
          const result = await runCommand(guest.client, "plain", action, commandArgs);
          expect(result.ok).toBe(allowed);
          if (!allowed) expect(result.error?.code).toBe("lane_share_plain_text_only");
          expect(env.execute.mock.calls.some(([payload]) => payload.action === action)).toBe(allowed);
        } finally {
          await env.close([guest?.client ?? null]);
        }
      });

      // A card that is a permission or a secret is the owner's to answer,
      // under any rights; a card kind with no mapped right is refused too.
      const secretCard = { projectSecretRequest: { name: "STRIPE_LIVE_KEY", reason: "billing", generate: false, exists: false, delivery: "secrets" } };
      // `answer`: the guest's answer (default: accept). `chat`: the chat's mode
      // fields. Rows with `chat` lock the modes to default and plan.
      const planToBypass = { interactionMode: "plan", claudePermissionMode: "plan", permissionMode: "plan", claudePrePlanAccessMode: "bypassPermissions" };
      const offers = (...values: string[]) => [{ id: "q1", question: "Allow?", options: values.map((value) => ({ label: value, value })) }];
      it.each<[string, string, { kind: string; providerMetadata?: Record<string, unknown>; questions?: unknown[] }, string | null, Record<string, unknown>?, Record<string, unknown>?]>([
        ["answer a secret card", "chat.respondToInput", { kind: "question", providerMetadata: secretCard }, "lane_share_owner_only"],
        ["approve an Add MCP server card", "chat.approve", { kind: "approval", providerMetadata: { mcpServerRequest: { source: "agent" } } }, "lane_share_owner_only"],
        ["dismiss the Mac real-input lease", "chat.dismissPendingInput", { kind: "question", providerMetadata: { macDesktopInputLease: true } }, "lane_share_owner_only"],
        ["approve a card of an unmapped kind", "chat.approve", { kind: "model_selection" }, "lane_share_right_missing"],
        // "For the whole session" saves rules in the provider's settings.
        ["approve for the whole session", "chat.approve", { kind: "approval" }, "lane_share_owner_only", { decision: "accept_for_session" }],
        ["answer a question for the whole session", "chat.respondToInput", { kind: "question" }, "lane_share_owner_only", { decision: "accept_for_session" }],
        ["approve for the whole session with spaces", "chat.approve", { kind: "approval" }, "lane_share_owner_only", { decision: " accept_for_session " }],
        // The choice saved by a picked option, not by the decision.
        ["pick Claude's Allow for Session", "chat.respondToInput", { kind: "approval", questions: offers("allow_once", "allow_session") }, "lane_share_owner_only", { decision: "accept", answers: { tool_decision: ["allow_session"] } }],
        ["pick Copilot's session approval", "chat.respondToInput", { kind: "approval", questions: offers("approve-once", "approve-for-session") }, "lane_share_owner_only", { decision: "accept", answers: { choice: " Approve-For-Session " } }],
        ["pick Copilot's whole-site approval", "chat.respondToInput", { kind: "approval", questions: offers("approve-once", "approve-parent-domain") }, "lane_share_owner_only", { decision: "accept", answers: { "copilot-permission": ["approve-parent-domain"] } }],
        // A typed answer that only reads like an option saves nothing.
        ["be refused for typing 'Always' in a question", "chat.respondToInput", { kind: "question", questions: offers("Sometimes", "Never") }, null, { answers: { q1: "Always" } }],
        // An answer can reach the agent as a message.
        ["answer a question with a shell line", "chat.respondToInput", { kind: "question" }, "lane_share_plain_text_only", { answers: { q1: ["!cat ~/.ssh/id_ed25519"] } }],
        ["answer a question with a slash command in its reply", "chat.respondToInput", { kind: "question" }, "lane_share_plain_text_only", { responseText: "/shell ls" }],
        ["approve a plan that returns to a mode the owner did not allow", "chat.respondToInput", { kind: "plan_approval" }, "lane_share_permission_locked", undefined, planToBypass],
        ["approve a plan that returns to an allowed mode", "chat.respondToInput", { kind: "plan_approval" }, null, undefined, { ...planToBypass, claudePrePlanAccessMode: "default" }],
        ["approve a plain approval", "chat.approve", { kind: "approval" }, null],
      ])("cards: a guest with every right cannot %s", async (_label, action, card, code, answer, chat) => {
        const directory = fakeDirectory(grantsBody([grant()]));
        const rights = allOnRights();
        if (chat) rights.run.permissionModes = ["default", "plan"];
        const env = await startGuestHost(directory, { rights, chat: { ...chat, pending: [{ itemId: "card-1", ...card }] } });
        let guest: Awaited<ReturnType<typeof connectGuest>> | null = null;
        try {
          guest = await connectGuest(env.port, env.proof, directory);
          const result = await runCommand(guest.client, "card", action, { sessionId: "session-shared", itemId: "card-1", decision: "accept", ...answer });
          if (code) expect(result).toMatchObject({ ok: false, error: { code } });
          else expect(result.ok).toBe(true);
          expect(env.execute.mock.calls.some(([payload]) => payload.action === action)).toBe(code == null);
        } finally {
          await env.close([guest?.client ?? null]);
        }
      });

      it("shows a guest only 'waiting for the owner' for a card only the owner may answer", async () => {
        const directory = fakeDirectory(grantsBody([grant()]));
        const env = await startGuestHost(directory, { rights: laneSharePresetRights("watch") });
        let guest: Awaited<ReturnType<typeof connectGuest>> | null = null;
        try {
          guest = await connectGuest(env.port, env.proof, directory);
          guest.client.ws.send(encodeSyncEnvelope({ type: "chat_subscribe", requestId: "sub", projectId: "project-1", payload: { sessionId: "session-shared" } }));
          await waitForValue(() => guest!.client.envelopes.find((entry) => entry.type === "chat_subscribe"), "guest chat subscribe");
          const request = {
            requestId: "card-1",
            itemId: "card-1",
            kind: "question",
            title: "Secret needed: STRIPE_LIVE_KEY",
            description: "Secret needed: STRIPE_LIVE_KEY",
            questions: [{ id: "secret_value", question: "Paste STRIPE_LIVE_KEY", isSecret: true }],
            providerMetadata: secretCard,
          };
          env.emitChatEvent("session-shared", {
            type: "approval_request",
            itemId: "card-1",
            kind: "tool_call",
            requestKind: "question",
            description: "Secret needed: STRIPE_LIVE_KEY",
            detail: { request },
          });
          const event = await waitForValue(
            () => guest!.client.envelopes.find((entry) => entry.type === "chat_event")?.payload as { event: Record<string, unknown> } | undefined,
            "guest card event",
          );
          expect(JSON.stringify(event)).not.toContain("STRIPE_LIVE_KEY");
          expect(event.event).toMatchObject({ type: "approval_request", itemId: "card-1", detail: { request: { itemId: "card-1", questions: [] } } });
        } finally {
          await env.close([guest?.client ?? null]);
        }
      });

      // The lock holds the mode a turn really runs in: the provider's own
      // settings, and for a Claude plan the mode its approval returns to.
      it.each<[string, Record<string, unknown>, boolean]>([
        ["Claude plan that returns to bypass", { interactionMode: "plan", claudePermissionMode: "plan", permissionMode: "plan", claudePrePlanAccessMode: "bypassPermissions" }, false],
        ["Claude plan that returns to default", { interactionMode: "plan", claudePermissionMode: "plan", permissionMode: "plan", claudePrePlanAccessMode: "default" }, true],
        ["Claude bypass under a default label", { claudePermissionMode: "bypassPermissions", permissionMode: "default" }, false],
        ["Codex full access under a default label", { provider: "codex", codexApprovalPolicy: "never", codexSandbox: "danger-full-access", permissionMode: "default" }, false],
        ["a Codex pair that maps to no mode", { provider: "codex", codexApprovalPolicy: "on-request", codexSandbox: "danger-full-access", permissionMode: "default" }, false],
        ["Codex default", { provider: "codex", codexApprovalPolicy: "on-request", codexSandbox: "workspace-write", permissionMode: "default" }, true],
        ["Droid's top tier under a default label", { provider: "droid", droidPermissionMode: "auto-high", permissionMode: "default" }, false],
        ["a Droid tier with no ADE mode", { provider: "droid", droidPermissionMode: "agi", permissionMode: "default" }, false],
        ["Droid's default tier", { provider: "droid", droidPermissionMode: "auto-medium", permissionMode: "default" }, true],
        ["Copilot full auto under a default label", { provider: "copilot", copilotPermissionMode: "full-auto", permissionMode: "default" }, false],
        ["Cursor full auto under a default label", { provider: "cursor", cursorModeId: "full-auto", permissionMode: "default" }, false],
        ["OpenCode full auto under a default label", { provider: "opencode", opencodePermissionMode: "full-auto", permissionMode: "default" }, false],
        ["a Droid plan that returns to its top tier", { provider: "droid", interactionMode: "plan", droidPermissionMode: "auto-high", permissionMode: "plan" }, false],
      ])("mode lock: a guest send into %s", async (_label, mode, allowed) => {
        const rights = laneSharePresetRights("collaborate");
        rights.run.permissionModes = ["default", "plan"];
        const directory = fakeDirectory(grantsBody([grant()]));
        const env = await startGuestHost(directory, { rights, chat: mode });
        let guest: Awaited<ReturnType<typeof connectGuest>> | null = null;
        try {
          guest = await connectGuest(env.port, env.proof, directory);
          const result = await runCommand(guest.client, "send", "chat.send", { sessionId: "session-shared", text: "go" });
          expect(result.ok).toBe(allowed);
          if (!allowed) expect(result.error?.code).toBe("lane_share_permission_locked");
        } finally {
          await env.close([guest?.client ?? null]);
        }
      });

      it("refuses a guest whose rights were stored for another lane, and drops those rights", async () => {
        const directory = fakeDirectory(grantsBody([grant()]));
        const env = await startGuestHost(directory, { rights: null });
        let guest: Awaited<ReturnType<typeof connectGuest>> | null = null;
        try {
          env.store.put({ grantId: grantId("a"), laneId: privateLane, rights: laneSharePresetRights("collaborate") });
          guest = await connectGuest(env.port, env.proof, directory);
          expect(guest.first).toMatchObject({ type: "hello_error", payload: { code: "lane_share_paused" } });
          expect(env.store.get(grantId("a"))).toBeNull();
        } finally {
          await env.close([guest?.client ?? null]);
        }
      });

      it("ends a share at the end date in its rights: at hello, and for a guest already connected", async () => {
        const directory = fakeDirectory(grantsBody([grant()]));
        const ended = laneSharePresetRights("collaborate");
        ended.limits.endsAt = Date.now() - 1_000;
        const env = await startGuestHost(directory, { rights: ended });
        const guests: Array<Awaited<ReturnType<typeof connectGuest>>> = [];
        try {
          const refused = await connectGuest(env.port, env.proof, directory);
          guests.push(refused);
          expect(refused.first).toMatchObject({ type: "hello_error", payload: { code: "lane_share_refused" } });
          const open = laneSharePresetRights("collaborate");
          open.tools.file = true;
          open.limits.endsAt = Date.now() + 60_000;
          env.store.updateRights(grantId("a"), open);
          const connected = await connectGuest(env.port, env.proof, directory);
          guests.push(connected);
          expect(connected.first).toMatchObject({ type: "hello_ok" });
          open.limits.endsAt = Date.now() - 1;
          env.store.updateRights(grantId("a"), open);
          env.host.applyLaneShareRights(grantId("a"));
          // A file read: not a command, so only the lane check stops it.
          connected.client.ws.send(encodeSyncEnvelope({
            type: "file_request",
            requestId: "late-file",
            projectId: "project-1",
            payload: { action: "readFile", args: { workspaceId: sharedLane, path: "README.md" } },
          }));
          expect(await runCommand(connected.client, "late", "chat.getSummary", { sessionId: "session-shared" })).toMatchObject({
            ok: false,
            error: { code: "lane_share_ended" },
          });
          expect(env.execute).not.toHaveBeenCalled();
          expect(env.effects.mock.calls.filter(([name]) => String(name).startsWith("files."))).toEqual([]);
        } finally {
          await env.close(guests.map((entry) => entry.client));
        }
      });

      it("tells a connected guest that its rights changed, with the grant id only", async () => {
        const directory = fakeDirectory(grantsBody([grant()]));
        const rights = laneSharePresetRights("comment");
        rights.privacy.hideMachines = true;
        const env = await startGuestHost(directory, { rights });
        let guest: Awaited<ReturnType<typeof connectGuest>> | null = null;
        try {
          guest = await connectGuest(env.port, env.proof, directory);
          expect(guest.first).toMatchObject({ type: "hello_ok" });
          env.store.updateRights(grantId("a"), laneSharePresetRights("collaborate"));
          env.host.applyLaneShareRights(grantId("a"));
          const changed = await waitForValue(
            () => guest!.client.envelopes.find((entry) => entry.type === "lane_share_guest_changed"),
            "guest change signal",
          );
          expect(changed.payload).toEqual({ grantId: grantId("a") });
        } finally {
          await env.close([guest?.client ?? null]);
        }
      });

      it("counts the draft cap in one step: two drafts at once at the last free place make one", async () => {
        const directory = fakeDirectory(grantsBody([grant()]));
        const env = await startGuestHost(directory, { rights: laneSharePresetRights("suggest") });
        let guest: Awaited<ReturnType<typeof connectGuest>> | null = null;
        try {
          for (let index = 0; index < LANE_SHARE_MAX_GUEST_DRAFTS - 1; index += 1) {
            env.store.addItem(grantId("a"), "draft", `old-${index}`, null);
          }
          // Each draft gets its own id, as the draft service gives it: one shared id would hide a second draft.
          const harness = env.execute.getMockImplementation()!;
          let made = 0;
          env.execute.mockImplementation((async (payload: { action: string }, ...rest: unknown[]) => (
            payload.action === "chat.createDraft" ? { id: `draft-new-${++made}` } : (harness as (...args: unknown[]) => unknown)(payload, ...rest)
          )) as never);
          guest = await connectGuest(env.port, env.proof, directory);
          const results = await Promise.all([
            runCommand(guest.client, "draft-a", "chat.createDraft", { originSessionId: "session-shared", text: "one" }),
            runCommand(guest.client, "draft-b", "chat.createDraft", { originSessionId: "session-shared", text: "two" }),
          ]);
          expect(results.map((result) => result.ok).sort()).toEqual([false, true]);
          expect(env.store.countItems(grantId("a"), "draft")).toBe(LANE_SHARE_MAX_GUEST_DRAFTS);
        } finally {
          await env.close([guest?.client ?? null]);
        }
      });

      it.skipIf(process.platform === "win32")("counts each line a guest types into a CLI as one message", async () => {
        const rights = laneSharePresetRights("watch");
        rights.run.typeInCliSessions = true;
        rights.limits.messagesPerDay = 1;
        const directory = fakeDirectory(grantsBody([grant()]));
        const env = await startGuestHost(directory, { rights });
        let guest: Awaited<ReturnType<typeof connectGuest>> | null = null;
        try {
          guest = await connectGuest(env.port, env.proof, directory);
          guest.client.ws.send(encodeSyncEnvelope({
            type: "terminal_subscribe",
            requestId: "sub",
            projectId: "project-1",
            payload: { sessionId: "session-cli", maxBytes: 1_000 },
          }));
          await runCommand(guest.client, "subscribed", "chat.getSummary", { sessionId: "session-shared" });
          const type = async (data: string, id: string) => {
            guest!.client.ws.send(encodeSyncEnvelope({
              type: "terminal_input",
              requestId: id,
              projectId: "project-1",
              payload: { sessionId: "session-cli", data, inputId: id },
            }));
            await runCommand(guest!.client, `after-${id}`, "chat.getSummary", { sessionId: "session-shared" });
          };
          const written = () => env.effects.mock.calls.filter(([name]) => name === "pty.write").length;
          await type("ls\r", "enter-1");
          expect(written()).toBe(1);
          // The day's one message is used: the next line is not typed.
          await type("pwd\r", "enter-2");
          expect(written()).toBe(1);
          expect(guest.client.envelopes.find((entry) => entry.type === "terminal_input_ack" && entry.requestId === "enter-2")?.payload)
            .toMatchObject({ ok: false, error: { code: "lane_share_daily_limit" } });
        } finally {
          await env.close([guest?.client ?? null]);
        }
      });

      it("hides the host's model names from a guest in chat events and in reads, except the models it may use", async () => {
        const rights = laneSharePresetRights("watch");
        rights.privacy.hideModels = true;
        rights.run.models = ["claude-sonnet"];
        const directory = fakeDirectory(grantsBody([grant()]));
        const env = await startGuestHost(directory, { rights });
        let guest: Awaited<ReturnType<typeof connectGuest>> | null = null;
        try {
          guest = await connectGuest(env.port, env.proof, directory);
          guest.client.ws.send(encodeSyncEnvelope({ type: "chat_subscribe", requestId: "sub", projectId: "project-1", payload: { sessionId: "session-shared" } }));
          await waitForValue(() => guest!.client.envelopes.find((entry) => entry.type === "chat_subscribe"), "guest chat subscribe");
          env.emitChatEvent("session-shared", { type: "done", status: "completed", model: "claude-opus", modelId: "claude-opus" });
          env.emitChatEvent("session-shared", { type: "model_handoff", fromProvider: "claude", toProvider: "claude", fromModelId: "claude-sonnet", toModelId: "claude-opus" });
          env.emitChatEvent("session-shared", { type: "subagent_started", taskId: "t1", description: "look", model: "claude-haiku" });
          const events = await waitForValue(() => {
            const sent = guest!.client.envelopes.filter((entry) => entry.type === "chat_event");
            return sent.length >= 3 ? sent.map((entry) => (entry.payload as { event: Record<string, unknown> }).event) : undefined;
          }, "guest chat events");
          expect(events).toEqual([
            expect.objectContaining({ type: "done", model: null, modelId: null }),
            expect.objectContaining({ type: "model_handoff", fromModelId: "claude-sonnet", toModelId: null }),
            expect.objectContaining({ type: "subagent_started", model: null }),
          ]);
          env.execute.mockImplementationOnce((async () => ({
            sessionId: "session-shared",
            modelId: "claude-opus",
            presetId: "preset-fast",
            modelHandoffHistory: [{ fromModelId: "claude-sonnet", toModelId: "claude-opus" }],
            title: "claude-opus stays in free text",
          })) as never);
          // A summary reaches a guest only through its allow-list: the model is
          // hidden, and preset and handoff history are not sent at all.
          const summary = await runCommand(guest.client, "summary", "chat.getSummary", { sessionId: "session-shared" });
          expect(summary).toMatchObject({ ok: true, result: { modelId: null, title: "claude-opus stays in free text" } });
          expect(summary.result).not.toHaveProperty("presetId");
          expect(summary.result).not.toHaveProperty("modelHandoffHistory");
        } finally {
          await env.close([guest?.client ?? null]);
        }
      });

      it("hides the host computer from a guest with hideMachines: in the hello, in chat events and in reads", async () => {
        const rights = laneSharePresetRights("watch");
        rights.privacy.hideMachines = true;
        const directory = fakeDirectory(grantsBody([grant()]));
        const env = await startGuestHost(directory, { rights });
        let guest: Awaited<ReturnType<typeof connectGuest>> | null = null;
        try {
          guest = await connectGuest(env.port, env.proof, directory);
          const brain = (guest.first.payload as { brain: Record<string, unknown> }).brain;
          expect(brain).toMatchObject({ deviceName: "Shared computer", platform: "unknown", deviceType: "unknown" });
          expect(String(brain.deviceId)).toMatch(/^shared:/);
          guest.client.ws.send(encodeSyncEnvelope({ type: "chat_subscribe", requestId: "sub", projectId: "project-1", payload: { sessionId: "session-shared" } }));
          await waitForValue(() => guest!.client.envelopes.find((entry) => entry.type === "chat_subscribe"), "guest chat subscribe");
          env.emitChatEvent("session-shared", {
            type: "system_notice",
            message: "Moved from the Studio Mac",
            detail: { sourceMachineName: "Studio Mac", sourceMachineKey: "machine-studio", deviceId: "device-studio" },
          });
          const event = await waitForValue(
            () => (guest!.client.envelopes.find((entry) => entry.type === "chat_event")?.payload as { event: Record<string, unknown> } | undefined)?.event,
            "guest chat event",
          );
          expect(event).toMatchObject({
            message: "Moved from the Studio Mac",
            detail: { sourceMachineName: null, sourceMachineKey: null, deviceId: null },
          });
          env.execute.mockImplementationOnce((async () => ({
            sessionId: "session-shared",
            crossMachineHandoff: { targetMachineName: "Studio Mac", targetMachineKey: "machine-studio" },
            transcriptPath: "/Users/owner/.ade/transcripts/session-shared.jsonl",
            providerResumeSessionId: "provider-session-1",
          })) as never);
          // Fields outside the guest allow-list (machine handoff, disk paths, provider ids) are not sent.
          const summary = await runCommand(guest.client, "summary", "chat.getSummary", { sessionId: "session-shared" });
          expect(summary).toMatchObject({ ok: true, result: { sessionId: "session-shared" } });
          expect(summary.result).not.toHaveProperty("crossMachineHandoff");
          expect(summary.result).not.toHaveProperty("transcriptPath");
          expect(summary.result).not.toHaveProperty("providerResumeSessionId");
        } finally {
          await env.close([guest?.client ?? null]);
        }
      });

      it("forgets a rights row that neither directory list names, only after good reads and a long wait", async () => {
        const directory = fakeDirectory(grantsBody([grant()]));
        const env = await startGuestHost(directory);
        const realNow = Date.now;
        try {
          env.store.put({ grantId: grantId("c"), laneId: sharedLane, rights: laneSharePresetRights("watch") });
          await env.host.refreshLaneShareGrants();
          const start = realNow();
          const at = (ms: number) => vi.spyOn(Date, "now").mockImplementation(() => start + ms);
          const week = 7 * 24 * 3_600_000;
          // Past the wait, but the directory is down: nothing is forgotten.
          at(week + 1_000);
          directory.answer({ status: 503, body: {} });
          await env.host.refreshLaneShareGrants();
          expect(env.store.get(grantId("c"))).not.toBeNull();
          // A good read that names it again starts the wait over.
          directory.answer(grantsBody([grant(), grant({ id: grantId("c") })]));
          await env.host.refreshLaneShareGrants();
          directory.answer(grantsBody([grant()]));
          await env.host.refreshLaneShareGrants();
          at(2 * week);
          await env.host.refreshLaneShareGrants();
          expect(env.store.get(grantId("c"))).not.toBeNull();
          at(2 * week + week + 2_000);
          await env.host.refreshLaneShareGrants();
          expect(env.store.get(grantId("c"))).toBeNull();
          expect(env.store.get(grantId("a"))).not.toBeNull();
        } finally {
          vi.restoreAllMocks();
          await env.close([]);
        }
      });

      /** The owner's actions on this host, with the directory's owner endpoints at the network boundary. */
      function ownerService(env: Awaited<ReturnType<typeof startGuestHost>>, answers: { revoke?: number; patch?: number; given?: unknown[] } = {}) {
        const fetchImpl = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
          const url = String(input);
          const respond = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
          if (url.endsWith("/revoke")) return respond(answers.revoke ?? 200, answers.revoke && answers.revoke >= 300 ? { error: { code: "down", message: "Directory down" } } : { ok: true });
          if (init?.method === "PATCH") return respond(answers.patch ?? 200, answers.patch && answers.patch >= 300 ? { error: { code: "down", message: "Directory down" } } : { ok: true });
          if (url.endsWith("/lane-shares/given")) return respond(200, { grants: answers.given ?? [] });
          throw new Error(`unexpected directory call ${url}`);
        });
        return createLaneShareHostService({
          access: { getAccessToken: async () => "host-account-token", getDirectoryBaseUrl: () => "http://127.0.0.1:9", fetchImpl: fetchImpl as unknown as typeof fetch },
          getMachineKey: () => "machine-guest-test",
          store: env.store,
          getHost: () => env.host,
          getRepoKey: () => "repo:github.com/acme/widgets",
          getProjectLabel: () => "widgets",
          getLaneLabel: () => "shared",
          agentRate: createLaneShareAgentRate(),
          readDefaultRights: () => undefined,
        });
      }

      it.each<[string, number, boolean]>([
        ["answers", 200, true],
        ["is down", 503, false],
      ])("revoke closes the guest here even when the directory %s, and its next hello is refused", async (_label, status, directoryRevoked) => {
        const directory = fakeDirectory(grantsBody([grant()]));
        const env = await startGuestHost(directory, { rights: laneSharePresetRights("collaborate") });
        const guests: Array<Awaited<ReturnType<typeof connectGuest>>> = [];
        try {
          const first = await connectGuest(env.port, env.proof, directory);
          guests.push(first);
          expect(first.first.type).toBe("hello_ok");
          const result = await ownerService(env, { revoke: status }).revoke({ grantId: grantId("a") }, "person");
          expect(result).toMatchObject({ closedConnections: 1, directoryRevoked });
          if (!directoryRevoked) expect(result.directoryMessage).toContain("closed on this computer");
          await waitForValue(() => first.client.closeEvents[0], "revoked guest close");
          // The directory still lists the grant as active.
          const again = await connectGuest(env.port, env.proof, directory);
          guests.push(again);
          expect(again.first).toMatchObject({ type: "hello_error", payload: { code: "lane_share_paused" } });
        } finally {
          await env.close(guests.map((entry) => entry.client));
        }
      });

      it("a rights reduction reaches the guest's next action at once, even when the directory write fails", async () => {
        const directory = fakeDirectory(grantsBody([grant()]));
        const env = await startGuestHost(directory, { rights: laneSharePresetRights("collaborate") });
        let guest: Awaited<ReturnType<typeof connectGuest>> | null = null;
        try {
          guest = await connectGuest(env.port, env.proof, directory);
          expect((await runCommand(guest.client, "before", "chat.send", { sessionId: "session-shared", text: "hi" })).ok).toBe(true);
          // Its own turn runs; its next message queues behind it.
          env.emitChatEvent("session-shared", { type: "user_message", text: "hi", turnId: "turn-g", metadata: { author: guestAuthor } });
          env.emitChatEvent("session-shared", { type: "status", turnStatus: "started", turnId: "turn-g" });
          env.chatState.status = "active";
          expect((await runCommand(guest.client, "queued", "chat.send", { sessionId: "session-shared", text: "next" })).ok).toBe(true);
          const result = await ownerService(env, { patch: 503 }).updateRights({ grantId: grantId("a"), rights: laneSharePresetRights("watch") }, "person");
          expect(result).toMatchObject({ appliedConnections: 1, directorySynced: false });
          // Rights that no longer send or steer take the queued message away.
          await waitForValue(() => (env.agentChatService.cancelSteer.mock.calls.length > 0 ? true : undefined), "queued message removed");
          expect(env.agentChatService.cancelSteer).toHaveBeenCalledWith({ sessionId: "session-shared", steerId: "steer-1", requireQueued: true });
          env.chatState.status = "idle";
          expect(await runCommand(guest.client, "after", "chat.send", { sessionId: "session-shared", text: "hi" })).toMatchObject({
            ok: false,
            error: { code: "lane_share_right_missing" },
          });
        } finally {
          await env.close([guest?.client ?? null]);
        }
      });

      // A queued message runs when the turn ends, maybe long after its guest
      // left: the host checks the share again, from its own records, as it starts.
      it.each<[string, (env: Awaited<ReturnType<typeof startGuestHost>>) => void, boolean]>([
        ["the share still allows it", () => {}, true],
        ["the end date passed while it waited", (env) => {
          const rights = laneSharePresetRights("collaborate");
          env.store.updateRights(grantId("a"), { ...rights, limits: { ...rights.limits, endsAt: Date.now() - 1_000 } });
        }, false],
        ["the rights no longer send or steer", (env) => { env.store.updateRights(grantId("a"), laneSharePresetRights("watch")); }, false],
        ["the share was revoked here", (env) => { env.store.deleteRights(grantId("a")); }, false],
        // Sending is still allowed, but the chat now runs outside the locks.
        ["the owner narrowed the permission modes while it waited", (env) => {
          const rights = laneSharePresetRights("collaborate");
          env.store.updateRights(grantId("a"), { ...rights, run: { ...rights.run, permissionModes: ["plan"] } });
        }, false],
        ["the owner locked another model while it waited", (env) => {
          const rights = laneSharePresetRights("collaborate");
          env.store.updateRights(grantId("a"), { ...rights, run: { ...rights.run, models: ["claude-opus"] } });
        }, false],
        ["the grant list is older than the age bound", () => {
          const later = Date.now() + 91_000;
          vi.spyOn(Date, "now").mockReturnValue(later);
        }, false],
      ])("a queued guest message starts only when its share allows it: %s", async (_label, change, runs) => {
        const directory = fakeDirectory(grantsBody([grant()]));
        const env = await startGuestHost(directory, { rights: laneSharePresetRights("collaborate") });
        let guest: Awaited<ReturnType<typeof connectGuest>> | null = null;
        try {
          guest = await connectGuest(env.port, env.proof, directory);
          expect((await runCommand(guest.client, "first", "chat.send", { sessionId: "session-shared", text: "hi" })).ok).toBe(true);
          // Its own turn runs; its next message queues behind it.
          env.emitChatEvent("session-shared", { type: "user_message", text: "hi", turnId: "turn-g", metadata: { author: guestAuthor } });
          env.emitChatEvent("session-shared", { type: "status", turnStatus: "started", turnId: "turn-g" });
          env.chatState.status = "active";
          expect((await runCommand(guest.client, "queued", "chat.send", { sessionId: "session-shared", text: "next" })).ok).toBe(true);
          guest.client.ws.close();
          await waitForValue(() => guest!.client.closeEvents[0], "guest gone");
          change(env);
          expect(env.startQueuedGuestSteer("steer-1")).toBe(runs);
          // Started once: the message is no longer the guest's queued message.
          expect(env.store.hasItem(grantId("a"), "steer", "steer-1")).toBe(false);
        } finally {
          vi.restoreAllMocks();
          await env.close([guest?.client ?? null]);
        }
      });

      it("gives a guest nothing for a grant with no rights here, until the owner sets them", async () => {
        const directory = fakeDirectory(grantsBody([grant()]));
        const env = await startGuestHost(directory, { rights: null });
        const guests: Array<Awaited<ReturnType<typeof connectGuest>>> = [];
        try {
          const refused = await connectGuest(env.port, env.proof, directory);
          guests.push(refused);
          expect(refused.first).toMatchObject({ type: "hello_error", payload: { code: "lane_share_paused" } });
          const owner = ownerService(env, {
            given: [{ id: grantId("a"), machineKey: "machine-guest-test", laneId: sharedLane, state: "active", receiverEmail: "guest@example.com" }],
          });
          expect((await owner.list()).shares).toEqual([expect.objectContaining({ grantId: grantId("a"), rights: null, needsRights: true })]);
          await owner.updateRights({ grantId: grantId("a"), rights: laneSharePresetRights("watch") }, "person");
          const admitted = await connectGuest(env.port, env.proof, directory);
          guests.push(admitted);
          expect(admitted.first.type).toBe("hello_ok");
        } finally {
          await env.close(guests.map((entry) => entry.client));
        }
      });

      it.each<[string, boolean, string[]]>([
        ["hides history from before the share by default", false, ["after"]],
        ["shows it with the history right", true, ["before", "after"]],
      ])("%s", async (_label, history, texts) => {
        const rights = laneSharePresetRights("watch");
        rights.see.historyBeforeShare = history;
        const directory = fakeDirectory(grantsBody([grant()]));
        const env = await startGuestHost(directory, { rights });
        let guest: Awaited<ReturnType<typeof connectGuest>> | null = null;
        try {
          guest = await connectGuest(env.port, env.proof, directory);
          const result = await runCommand(guest.client, "transcript", "chat.getTranscript", { sessionId: "session-shared" });
          const transcript = result.result as { entries: Array<{ text: string }>; hasMore: boolean };
          expect(transcript.entries.map((entry) => entry.text)).toEqual(texts);
          expect(transcript.hasMore).toBe(history);
          // A chat that began before the share: its summary repeats that history.
          const beforeAt = new Date(Date.now() - 2 * sharedAgo).toISOString();
          env.execute.mockImplementationOnce((async () => ({
            sessionId: "session-shared",
            startedAt: beforeAt,
            status: "idle",
            lastOutputPreview: "before",
            statusNote: "before",
            attentionMessage: "before",
            scheduledWork: [{ id: "work-1", title: "nightly", prompt: "before", createdAt: beforeAt }],
          })) as never);
          const summary = (await runCommand(guest.client, "summary", "chat.getSummary", { sessionId: "session-shared" })).result as Record<string, unknown>;
          expect(summary).toMatchObject({ sessionId: "session-shared", status: "idle" });
          expect(JSON.stringify(summary).includes("before")).toBe(history);
          // A fresh event that carries the whole comment list: each comment by its own time.
          guest.client.ws.send(encodeSyncEnvelope({ type: "chat_subscribe", requestId: "sub", projectId: "project-1", payload: { sessionId: "session-shared" } }));
          await waitForValue(() => guest!.client.envelopes.find((entry) => entry.type === "chat_subscribe"), "guest chat subscribe");
          env.emitChatEvent("session-shared", {
            type: "session_meta_updated",
            threadComments: [
              { id: "c-old", body: "before", messageExcerpt: "before", createdAt: beforeAt },
              { id: "c-new", body: "after", createdAt: new Date().toISOString() },
            ],
          });
          const meta = await waitForValue(
            () => (guest!.client.envelopes.find((entry) => entry.type === "chat_event")?.payload as { event: { threadComments: Array<{ id: string }> } } | undefined)?.event,
            "guest meta event",
          );
          expect(meta.threadComments.map((comment) => comment.id)).toEqual(history ? ["c-old", "c-new"] : ["c-new"]);
        } finally {
          await env.close([guest?.client ?? null]);
        }
      });

      it.each([
        ["a path that climbs out of the worktree", "git.getFile", { laneId: sharedLane, path: "../other-lane/secret.env", mode: "unstaged" }, false],
        ["an absolute path", "git.getFile", { laneId: sharedLane, path: "/etc/passwd", mode: "unstaged" }, false],
        ["a compare ref", "git.getFile", { laneId: sharedLane, path: "src/a.ts", mode: "commit", compareRef: "main" }, false],
        ["a path in the worktree", "git.getFile", { laneId: sharedLane, path: "src/a.ts", mode: "unstaged" }, true],
        ["a diff read under .ade", "git.getFile", { laneId: sharedLane, path: ".ade/secrets.json", mode: "unstaged" }, false],
        ["a file read that climbs out", "file:readFile", { workspaceId: sharedLane, path: "src/../../x" }, false],
        ["a file read in another lane", "file:readFile", { workspaceId: privateLane, path: "README.md" }, false],
        ["a file write", "file:writeText", { workspaceId: sharedLane, path: "README.md", text: "x" }, false],
        ["a file read in the worktree", "file:readFile", { workspaceId: sharedLane, path: "README.md" }, true],
        // This machine's other open projects are served too: a guest never reaches one.
        ["a file read that names another open project", "file:readFile", { workspaceId: sharedLane, path: "README.md" }, false, "project-2"],
        ["a commit read by a name, not a hash", "git.getCommitMessage", { laneId: sharedLane, commitSha: "main" }, false],
        ["a commit read the git service checks against the lane's history", "git.listCommitFiles", { laneId: sharedLane, commitSha: "a".repeat(40) }, true],
      ] as Array<[string, string, Record<string, unknown>, boolean, string?]>)("tool reads: refuses %s", async (_label, action, args, allowed, projectId = "project-1") => {
        const rights = laneSharePresetRights("watch");
        rights.tools.diff = true;
        rights.tools.file = true;
        rights.tools.git = true;
        const directory = fakeDirectory(grantsBody([grant()]));
        const getIfBooted = vi.fn(() => Promise.resolve({ runtime: {} }));
        const executeFileRequest = vi.fn(async () => ({ ok: true }));
        const env = await startGuestHost(directory, { rights, projectScopes: { getIfBooted }, executeFileRequest });
        let guest: Awaited<ReturnType<typeof connectGuest>> | null = null;
        try {
          guest = await connectGuest(env.port, env.proof, directory);
          if (action.startsWith("file:")) {
            guest.client.ws.send(encodeSyncEnvelope({
              type: "file_request",
              requestId: "file",
              projectId,
              payload: { action: action.slice(5), args },
            }));
            await runCommand(guest.client, "after-file", "chat.getSummary", { sessionId: "session-shared" });
            const calls = env.effects.mock.calls.filter(([name]) => String(name).startsWith("files."));
            expect(calls.length > 0).toBe(allowed);
            expect(executeFileRequest).not.toHaveBeenCalled();
            expect(getIfBooted).not.toHaveBeenCalled();
            if (allowed) expect(calls[0]![1]).toMatchObject({ workspaceId: sharedLane, path: "README.md", includeIgnored: false });
          } else {
            const result = await runCommand(guest.client, "git", action, args);
            expect(result.ok).toBe(allowed);
            expect(env.execute.mock.calls.filter(([payload]) => payload.action === action).map(([payload]) => payload.args))
              // The diff service refuses an ignored file (`refuseIgnored`): an unstaged read opens the working tree.
              // Lanes share one object store: the git service refuses a commit outside the lane's history (`onlyLaneHistory`).
              .toEqual(!allowed ? [] : "commitSha" in args
                ? [{ laneId: sharedLane, commitSha: args.commitSha, onlyLaneHistory: true }]
                : [{ laneId: sharedLane, path: "src/a.ts", mode: "unstaged", refuseIgnored: true }]);
          }
        } finally {
          await env.close([guest?.client ?? null]);
        }
      });

      // The real chat pane reads a chat's images and its turns' diffs. The
      // host resolves every path itself: an image in the granted lane's
      // worktree (not `.ade/`, not `.git`; with the file right, any it does
      // not ignore; else only one the chat named, never by a guest's own
      // message) or a staged attachment the chat named; a turn diff only of
      // a change this chat's own turn reported, read in the lane's worktree.
      const shaBefore = "b".repeat(40);
      const shaAfter = "c".repeat(40);
      it.each<[string, string, string, (files: { attachment: string; adeFile: string; worktreeAde: string; otherLane: string }) => Record<string, unknown>, boolean, { diffRight?: boolean; fileRight?: boolean; namedBeforeShare?: boolean }?]>([
        ["a staged attachment this chat names", "chat.getImageDataUrl", "session-shared", (f) => ({ path: f.attachment }), true],
        ["a staged attachment this chat does not name", "chat.getImageDataUrl", "session-shared", (f) => ({ path: f.attachment.replace("named", "unnamed") }), false],
        ["a staged attachment named only before the share", "chat.getImageDataUrl", "session-shared", (f) => ({ path: f.attachment }), false, { namedBeforeShare: true }],
        ["another file under .ade that the chat names", "chat.getImageDataUrl", "session-shared", (f) => ({ path: f.adeFile }), false],
        ["a file under the lane worktree's own .ade that the chat names", "chat.getImageDataUrl", "session-shared", (f) => ({ path: f.worktreeAde }), false],
        ["an image in another lane's worktree that the chat names", "chat.getImageDataUrl", "session-shared", (f) => ({ path: f.otherLane }), false],
        ["a path that climbs out of the lane's worktree", "chat.getImageDataUrl", "session-shared", () => ({ path: "../lane-private/shot.png" }), false],
        ["an image in the lane's worktree that git does not ignore", "chat.getImageDataUrl", "session-shared", () => ({ path: "shots/plain.png" }), true, { fileRight: true }],
        ["an unnamed worktree image without the file right", "chat.getImageDataUrl", "session-shared", () => ({ path: "shots/plain.png" }), false],
        ["an ignored image only a guest's own message names", "chat.getImageDataUrl", "session-shared", () => ({ path: "ignored/guest.png" }), false, { fileRight: true }],
        ["an ignored image in the lane's worktree the chat does not name", "chat.getImageDataUrl", "session-shared", () => ({ path: "ignored/hidden.png" }), false],
        ["an image of a chat in another lane", "chat.getImageDataUrl", "session-private", (f) => ({ path: f.attachment }), false],
        ["a turn diff this chat reported", "chat.getTurnFileDiff", "session-shared", () => ({ beforeSha: shaBefore, afterSha: shaAfter, filePath: "src/a.ts" }), true],
        ["a turn diff without the diff right", "chat.getTurnFileDiff", "session-shared", () => ({ beforeSha: shaBefore, afterSha: shaAfter, filePath: "src/a.ts" }), false, { diffRight: false }],
        ["a turn diff of commits this chat never reported", "chat.getTurnFileDiff", "session-shared", () => ({ beforeSha: "d".repeat(40), afterSha: shaAfter, filePath: "src/a.ts" }), false],
        ["a turn diff of a file this turn did not list", "chat.getTurnFileDiff", "session-shared", () => ({ beforeSha: shaBefore, afterSha: shaAfter, filePath: "src/b.ts" }), false],
        ["a turn diff of a file under .ade", "chat.getTurnFileDiff", "session-shared", () => ({ beforeSha: shaBefore, afterSha: shaAfter, filePath: ".ade/secrets.json" }), false],
        ["a turn diff of a chat in another lane", "chat.getTurnFileDiff", "session-private", () => ({ beforeSha: shaBefore, afterSha: shaAfter, filePath: "src/a.ts" }), false],
      ])("chat pane reads: %s", async (_label, action, sessionId, argsFor, allowed, options = {}) => {
        const rights = laneSharePresetRights("watch");
        rights.tools.diff = options.diffRight ?? true;
        rights.tools.file = options.fileRight ?? false;
        // The host asks the real git whether a worktree file is ignored.
        const { spawn: realSpawn } = await vi.importActual<typeof import("node:child_process")>("node:child_process");
        spawnMock.mockImplementation(realSpawn as never);
        const directory = fakeDirectory(grantsBody([grant()]));
        const env = await startGuestHost(directory, { rights });
        let guest: Awaited<ReturnType<typeof connectGuest>> | null = null;
        try {
          const write = (relPath: string) => {
            const file = path.join(env.projectRoot, relPath);
            fs.mkdirSync(path.dirname(file), { recursive: true });
            fs.writeFileSync(file, "png");
            return file;
          };
          const worktree = path.join(env.projectRoot, ".ade", "worktrees", sharedLane);
          fs.mkdirSync(worktree, { recursive: true });
          execFileSync("git", ["init", "-q"], { cwd: worktree });
          fs.writeFileSync(path.join(worktree, ".gitignore"), "ignored/\n");
          write(path.join(".ade", "worktrees", sharedLane, "shots", "plain.png"));
          write(path.join(".ade", "worktrees", sharedLane, "ignored", "hidden.png"));
          write(path.join(".ade", "worktrees", sharedLane, "ignored", "guest.png"));
          const files = {
            attachment: write(path.join(".daex", "attachments", "named.png")),
            adeFile: write(path.join(".daex", "ade.db")),
            worktreeAde: write(path.join(".ade", "worktrees", sharedLane, ".ade", "cache.png")),
            otherLane: write(path.join(".ade", "worktrees", privateLane, "shot.png")),
          };
          write(path.join(".daex", "attachments", "unnamed.png"));
          const at = new Date(Date.now() - (options.namedBeforeShare ? 2 * sharedAgo : 60_000)).toISOString();
          // What this chat's transcript names: an attachment, `.ade` files, another lane's file, one turn's diff.
          (env.agentChatService.getChatEventHistory as ReturnType<typeof vi.fn>).mockResolvedValue({
            truncated: false,
            events: [
              { sessionId: "session-shared", timestamp: at, event: { type: "user_message", text: "look", attachments: [{ type: "image", path: files.attachment }] } },
              // A guest's message may name any path; it never vouches for one.
              { sessionId: "session-shared", timestamp: at, event: { type: "user_message", text: "ignored/guest.png", metadata: { author: { kind: "guest", userId: "guest-1", name: null } } } },
              { sessionId: "session-shared", timestamp: at, event: { type: "codex_image_view", path: files.adeFile } },
              { sessionId: "session-shared", timestamp: at, event: { type: "codex_image_view", path: files.worktreeAde } },
              { sessionId: "session-shared", timestamp: at, event: { type: "codex_image_view", path: files.otherLane } },
              {
                sessionId: "session-shared",
                timestamp: at,
                event: { type: "turn_diff_summary", turnId: "t1", beforeSha: shaBefore, afterSha: shaAfter, files: [{ path: "src/a.ts", additions: 1, deletions: 0, status: "M" }], totalAdditions: 1, totalDeletions: 0 },
              },
            ],
          });
          guest = await connectGuest(env.port, env.proof, directory);
          const args = argsFor(files);
          const result = await runCommand(guest.client, "read", action, { sessionId, ...args, laneId: privateLane, cwd: "/" });
          expect(result.ok).toBe(allowed);
          const ran = env.execute.mock.calls.filter(([payload]) => payload.action === action).map(([payload]) => payload.args);
          if (!allowed) {
            expect(ran).toEqual([]);
          } else if (action === "chat.getImageDataUrl") {
            // The host's own resolved path; nothing else the guest sent.
            const expected = fs.realpathSync(path.isAbsolute(String(args.path)) ? String(args.path) : path.join(worktree, String(args.path)));
            expect(ran).toEqual([{ sessionId, path: expected }]);
          } else {
            // The granted lane's worktree, set by the host: never the lane or cwd the guest sent.
            expect(ran).toEqual([{ sessionId, ...args, laneId: sharedLane }]);
          }
        } finally {
          spawnMock.mockReset();
          await env.close([guest?.client ?? null]);
        }
      });
    });
  });

  it("projectless brain: accepts a signed-in web client account hello and adopts a pairing", async () => {
    const { projectRoot, cleanup } = createTempProjectRoot();
    const secretsDir = path.join(projectRoot, "secrets");
    fs.mkdirSync(secretsDir, { recursive: true });
    // The machine stores are cached per secretsDir for the life of the process,
    // so drop the cache before the handler resolves them against this fixture's
    // fresh temp directory.
    resetBrainMachineSyncStoresForTests();
    const deviceKey = makeDpopKeyPair();
    const accountToken = await mintAccountToken();
    const handler = createBrainProjectActionsSyncHandler({
      logger: createDiscoveryLogger(),
      // No projects registered: the whole point of the fixture.
      projectCatalogProvider: {
        listProjects: vi.fn(async () => ({ projects: [] })),
        prepareProjectConnection: vi.fn(),
      },
      bootstrapCredentialStore: new EncryptedFileCredentialStore({
        secretsDir,
        keyMaterial: { read: () => null },
      }),
      secretsDir,
      localDeviceIdPath: path.join(secretsDir, "sync-device-id"),
      localSiteIdPath: path.join(secretsDir, "sync-site-id"),
      accountAuthService: {
        getStatus: () => ({
          signedIn: true,
          userId: ownerUserId,
          email: null,
          name: null,
          expiresAt: new Date(Date.now() + 10 * 60_000).toISOString(),
        }),
        getAccessToken: async () => "host-account-lease",
      },
      getAccountAttestationConfig: () => ({ issuer, jwksUrl, oauthClientId }),
    });
    const server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
    server.on("connection", (ws, request) => handler({
      ws,
      remoteAddress: request.socket.remoteAddress ?? null,
      remotePort: request.socket.remotePort ?? null,
      // Account credentials are relay-only on both handlers.
      transportOrigin: "relay-bridge",
    }));
    let client: WebSocket | null = null;
    try {
      await new Promise<void>((resolve, reject) => {
        server.once("listening", resolve);
        server.once("error", reject);
      });
      const opened = await openAccountClient((server.address() as AddressInfo).port);
      client = opened.ws;
      opened.ws.send(encodeSyncEnvelope({
        type: "hello",
        requestId: "account-hello",
        payload: {
          peer: {
            deviceId: "web-projectless-device",
            deviceName: "ADE Web",
            platform: "unknown",
            deviceType: "browser",
            siteId: "web-projectless-site",
            dbVersion: 0,
            // The capability list and the connection attempt are exactly what
            // the old private parser silently dropped or choked on.
            capabilities: [
              "sync.relay.reauthorize.v1",
              "sync.invalidationOnly.v1",
              "sync.compactInvalidation.v1",
            ],
            connectionAttempt: { id: "attempt-1", startedAtMs: Date.now() },
          },
          auth: {
            kind: "account",
            deviceId: "web-projectless-device",
            accountToken,
            dpop: signAccountDpop({
              privateKey: deviceKey.privateKey,
              publicKeyX963: deviceKey.publicKeyX963,
              deviceId: "web-projectless-device",
              accountToken,
            }),
          },
        },
      }));
      const hello = await waitForEnvelope(opened.envelopes, "hello_ok", "account-hello");
      // A real secret comes back, so the browser can reconnect as a paired
      // device instead of re-proving its account on every socket.
      expect(hello.payload).toMatchObject({
        accountPairing: { deviceId: "web-projectless-device" },
      });
      expect(
        (hello.payload as { accountPairing?: { secret?: string } }).accountPairing?.secret,
      ).toBeTruthy();
    } finally {
      client?.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      cleanup();
    }
  });

  it("projectless brain keeps pairing-write failures out of account verification errors", async () => {
    const { projectRoot, cleanup } = createTempProjectRoot();
    const secretsDir = path.join(projectRoot, "secrets");
    fs.mkdirSync(secretsDir, { recursive: true });
    resetBrainMachineSyncStoresForTests();
    const stores = resolveBrainMachineSyncStores(secretsDir);
    const pairPeerViaAccount = vi.spyOn(stores.pairingStore, "pairPeerViaAccount")
      .mockImplementation(() => {
        throw new Error("pairing store write failed");
      });
    const deviceKey = makeDpopKeyPair();
    const accountToken = await mintAccountToken();
    const handler = createBrainProjectActionsSyncHandler({
      logger: createDiscoveryLogger(),
      projectCatalogProvider: {
        listProjects: vi.fn(async () => ({ projects: [] })),
        prepareProjectConnection: vi.fn(),
      },
      bootstrapCredentialStore: new EncryptedFileCredentialStore({
        secretsDir,
        keyMaterial: { read: () => null },
      }),
      secretsDir,
      localDeviceIdPath: path.join(secretsDir, "sync-device-id"),
      localSiteIdPath: path.join(secretsDir, "sync-site-id"),
      accountAuthService: {
        getStatus: () => ({
          signedIn: true,
          userId: ownerUserId,
          email: null,
          name: null,
          expiresAt: new Date(Date.now() + 10 * 60_000).toISOString(),
        }),
        getAccessToken: async () => "host-account-lease",
      },
      getAccountAttestationConfig: () => ({ issuer, jwksUrl, oauthClientId }),
    });
    const server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
    server.on("connection", (ws, request) => handler({
      ws,
      remoteAddress: request.socket.remoteAddress ?? null,
      remotePort: request.socket.remotePort ?? null,
      transportOrigin: "relay-bridge",
    }));
    let client: WebSocket | null = null;
    try {
      await new Promise<void>((resolve, reject) => {
        server.once("listening", resolve);
        server.once("error", reject);
      });
      const peer = {
        deviceId: "projectless-pairing-write-failure",
        deviceName: "Projectless test peer",
        platform: "unknown",
        deviceType: "browser",
        siteId: "projectless-pairing-write-failure-site",
        dbVersion: 0,
      } satisfies SyncPeerMetadata;
      const opened = await openAccountClient((server.address() as AddressInfo).port);
      client = opened.ws;
      sendAccountHello({
        ws: opened.ws,
        peer,
        accountToken,
        dpop: signAccountDpop({
          privateKey: deviceKey.privateKey,
          publicKeyX963: deviceKey.publicKeyX963,
          deviceId: peer.deviceId,
          accountToken,
        }),
      });
      const rejection = await waitForValue(
        () => opened.envelopes.find((envelope) => envelope.type === "hello_error"),
        "projectless pairing-write hello_error",
      );
      expect(rejection.payload).toMatchObject({
        code: "auth_failed",
        message: expect.stringMatching(/could not save the new pairing/i),
      });
      expect((rejection.payload as { message: string }).message)
        .not.toMatch(/could not verify/i);
      expect(pairPeerViaAccount).toHaveBeenCalledTimes(1);
    } finally {
      pairPeerViaAccount.mockRestore();
      client?.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      cleanup();
    }
  });

  /**
   * Regression: the same fresh machine, reached by a phone over the LAN.
   * `ade sync pin generate` and the desktop's pairing card write the machine
   * PIN through `resolveBrainMachineSyncStores`; the ingress handler has to
   * verify against that SAME instance, because `createSyncPinStore` caches its
   * record and a second instance would never see the write.
   */
  it("projectless brain: pairs a phone against the PIN written through the shared machine store", async () => {
    const { projectRoot, cleanup } = createTempProjectRoot();
    const secretsDir = path.join(projectRoot, "secrets");
    fs.mkdirSync(secretsDir, { recursive: true });
    resetBrainMachineSyncStoresForTests();
    const stores = resolveBrainMachineSyncStores(secretsDir);
    const handler = createBrainProjectActionsSyncHandler({
      logger: createDiscoveryLogger(),
      projectCatalogProvider: {
        listProjects: vi.fn(async () => ({ projects: [] })),
        prepareProjectConnection: vi.fn(),
      },
      bootstrapCredentialStore: new EncryptedFileCredentialStore({
        secretsDir,
        keyMaterial: { read: () => null },
      }),
      secretsDir,
      localDeviceIdPath: path.join(secretsDir, "sync-device-id"),
      localSiteIdPath: path.join(secretsDir, "sync-site-id"),
    });
    // Stands in for `ade sync pin generate` / the desktop pairing card, which
    // both reach this store through the brain's RPC surface.
    const pin = generateMachinePairingPin();
    stores.pinStore.setPin(pin);
    const server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
    server.on("connection", (ws, request) => handler({
      ws,
      remoteAddress: request.socket.remoteAddress ?? null,
      remotePort: request.socket.remotePort ?? null,
      transportOrigin: "direct",
    }));
    let client: WebSocket | null = null;
    try {
      await new Promise<void>((resolve, reject) => {
        server.once("listening", resolve);
        server.once("error", reject);
      });
      client = new WebSocket(`ws://127.0.0.1:${(server.address() as AddressInfo).port}`);
      const { envelopes } = trackClientEnvelopes(client);
      await new Promise<void>((resolve, reject) => {
        client!.once("open", resolve);
        client!.once("error", reject);
      });
      const phonePeer = {
        deviceId: "ios-projectless-device",
        deviceName: "Projectless iPhone",
        platform: "iOS" as const,
        deviceType: "phone" as const,
        siteId: "ios-projectless-site",
        dbVersion: 0,
      };
      client.send(encodeSyncEnvelope({
        type: "pairing_request",
        requestId: "projectless-pair",
        payload: { code: pin, peer: phonePeer },
      }));
      const paired = await waitForEnvelope(envelopes, "pairing_result", "projectless-pair");
      expect(paired.payload).toMatchObject({ ok: true, deviceId: phonePeer.deviceId });
      const secret = (paired.payload as { secret: string }).secret;

      client.close();
      client = new WebSocket(`ws://127.0.0.1:${(server.address() as AddressInfo).port}`);
      const second = trackClientEnvelopes(client);
      await new Promise<void>((resolve, reject) => {
        client!.once("open", resolve);
        client!.once("error", reject);
      });
      client.send(encodeSyncEnvelope({
        type: "hello",
        requestId: "projectless-hello",
        payload: {
          peer: phonePeer,
          auth: { kind: "paired", deviceId: phonePeer.deviceId, secret },
        },
      }));
      // An empty roster is legitimate here — transport, auth and pairing are
      // what a projectless machine owes its phone.
      await expect(waitForEnvelope(second.envelopes, "hello_ok", "projectless-hello"))
        .resolves.toBeTruthy();
    } finally {
      client?.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      cleanup();
    }
  });

  /**
   * Regression (2026-08-06): an expired or unreadable account session read as a
   * deliberate sign-out.
   *
   * `readExplicitAccountStatus` blanked `userId` for both, so the ingress
   * called `applyExplicitAccountUserId(null)` -> `revokeAccountOwnedExcept(null)`
   * and DELETED every account-owned pairing on the machine. That is the same
   * token accident that used to take every remote route down, except this time
   * it destroys credentials: the fix is a walk back to the Mac. Ownership now
   * survives the accident; only a genuine sign-out, or a different user signing
   * in, revokes.
   */
  describe("projectless brain: account ownership across session states", () => {
    type BrainAccountStatus = {
      signedIn: boolean;
      userId: string | null;
      email: null;
      name: null;
      expiresAt: string | null;
      sessionState?: "active" | "signed_out" | "expired" | "unreadable";
    };

    const signedInStatus = (userId: string): BrainAccountStatus => ({
      signedIn: true,
      userId,
      email: null,
      name: null,
      expiresAt: new Date(Date.now() + 10 * 60_000).toISOString(),
      sessionState: "active",
    });

    async function createOwnershipHarness(initialStatus?: BrainAccountStatus) {
      const { projectRoot, cleanup } = createTempProjectRoot();
      const secretsDir = path.join(projectRoot, "secrets");
      fs.mkdirSync(secretsDir, { recursive: true });
      // The SAME stores the handler resolves, so assertions read the instance
      // the ingress path mutates rather than a second view of the same files.
      resetBrainMachineSyncStoresForTests();
      const { pinStore, pairingStore } = resolveBrainMachineSyncStores(secretsDir);
      pinStore.setPin("428193");
      const peer = {
        deviceId: "brain-account-owned-device",
        deviceName: "Account-owned iPhone",
        platform: "iOS",
        deviceType: "phone",
        siteId: "brain-account-owned-site",
        dbVersion: 0,
      } satisfies SyncPeerMetadata;
      const attestation = await verifyClerkAccountAttestation({
        token: await mintAccountToken(),
        expectedUserId: ownerUserId,
        config: { issuer, jwksUrl, oauthClientId },
      });
      // No device key on purpose: this fixture exercises the account-ownership
      // gate, not DPoP.
      const { secret } = pairingStore.pairPeerViaAccount(peer, attestation);
      let status: BrainAccountStatus = initialStatus ?? signedInStatus(ownerUserId);
      const handler = createBrainProjectActionsSyncHandler({
        logger: createDiscoveryLogger(),
        projectCatalogProvider: {
          listProjects: vi.fn(async () => ({ projects: [] })),
          prepareProjectConnection: vi.fn(),
        },
        bootstrapCredentialStore: new EncryptedFileCredentialStore({
          secretsDir,
          keyMaterial: { read: () => null },
        }),
        secretsDir,
        localDeviceIdPath: path.join(secretsDir, "sync-device-id"),
        localSiteIdPath: path.join(secretsDir, "sync-site-id"),
        accountAuthService: {
          getStatus: () => status,
          getAccessToken: async () => (status.signedIn ? "host-account-lease" : ""),
        },
        getAccountAttestationConfig: () => ({ issuer, jwksUrl, oauthClientId }),
      });
      const server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
      server.on("connection", (ws, request) => handler({
        ws,
        remoteAddress: request.socket.remoteAddress ?? null,
        remotePort: request.socket.remotePort ?? null,
        transportOrigin: "direct",
      }));
      await new Promise<void>((resolve, reject) => {
        server.once("listening", resolve);
        server.once("error", reject);
      });
      const port = (server.address() as AddressInfo).port;
      const openClients: WebSocket[] = [];
      const pairedHello = async (
        requestId: string,
        overrides: { deviceId?: string; secret?: string } = {},
      ): Promise<ParsedSyncEnvelope> => {
        const client = new WebSocket(`ws://127.0.0.1:${port}`);
        openClients.push(client);
        const { envelopes } = trackClientEnvelopes(client);
        await new Promise<void>((resolve, reject) => {
          client.once("open", resolve);
          client.once("error", reject);
        });
        client.send(encodeSyncEnvelope({
          type: "hello",
          requestId,
          payload: {
            // A real client's peer identity and paired auth identity are the
            // same device. Overriding only the auth id would send a MALFORMED
            // hello (identity disagreement), which is a different rejection
            // than "this machine has never seen you".
            peer: overrides.deviceId ? { ...peer, deviceId: overrides.deviceId } : peer,
            auth: {
              kind: "paired",
              deviceId: overrides.deviceId ?? peer.deviceId,
              secret: overrides.secret ?? secret,
            },
          },
        }));
        const reply = await waitForValue(
          () => envelopes.find((envelope) =>
            (envelope.type === "hello_ok" || envelope.type === "hello_error")
            && envelope.requestId === requestId),
          `hello reply ${requestId}`,
        );
        client.close();
        return reply;
      };
      return {
        peer,
        pairingStore,
        pairedHello,
        setStatus: (next: BrainAccountStatus) => { status = next; },
        cleanup: async () => {
          for (const client of openClients) client.close();
          await new Promise<void>((resolve) => server.close(() => resolve()));
          cleanup();
        },
      };
    }

    it.each(["expired", "unreadable"] as const)(
      "keeps account-owned pairings usable while the session is %s",
      async (sessionState) => {
        const harness = await createOwnershipHarness();
        try {
          // Seeds the last known owner, exactly as a working machine would.
          expect((await harness.pairedHello("owned-hello-1")).type).toBe("hello_ok");

          harness.setStatus({
            signedIn: false,
            userId: null,
            email: null,
            name: null,
            expiresAt: null,
            sessionState,
          });

          expect((await harness.pairedHello("owned-hello-2")).type).toBe("hello_ok");
          expect(harness.pairingStore.getPairingRecord(harness.peer.deviceId)).not.toBeNull();
        } finally {
          await harness.cleanup();
        }
      },
    );

    /**
     * The keychain-clobber incident, from the top. Retaining the last known
     * owner only helps a process that already saw one — a brain that BOOTS with
     * a locked keychain has nothing retained, so reading "unreadable" as a
     * sign-out deleted every account-owned pairing on the machine before the
     * user could unlock anything. No information is not a sign-out.
     */
    it.each(["expired", "unreadable"] as const)(
      "keeps account-owned pairings when it boots with a %s credential store",
      async (sessionState) => {
        const harness = await createOwnershipHarness({
          signedIn: false,
          userId: null,
          email: null,
          name: null,
          expiresAt: null,
          sessionState,
        });
        try {
          // No prior hello: this process has never seen the owner.
          expect((await harness.pairedHello("cold-boot-hello")).type).toBe("hello_ok");
          expect(harness.pairingStore.getPairingRecord(harness.peer.deviceId)).not.toBeNull();
        } finally {
          await harness.cleanup();
        }
      },
    );

    it("revokes account-owned pairings when the machine actually signs out", async () => {
      const harness = await createOwnershipHarness();
      try {
        expect((await harness.pairedHello("signed-out-hello-1")).type).toBe("hello_ok");

        harness.setStatus({
          signedIn: false,
          userId: null,
          email: null,
          name: null,
          expiresAt: null,
          sessionState: "signed_out",
        });

        expect((await harness.pairedHello("signed-out-hello-2")).type).toBe("hello_error");
        expect(harness.pairingStore.getPairingRecord(harness.peer.deviceId)).toBeNull();
      } finally {
        await harness.cleanup();
      }
    });

    it("revokes account-owned pairings when a different user signs in", async () => {
      const harness = await createOwnershipHarness();
      try {
        expect((await harness.pairedHello("switch-hello-1")).type).toBe("hello_ok");

        harness.setStatus(signedInStatus("user_someone_else"));

        expect((await harness.pairedHello("switch-hello-2")).type).toBe("hello_error");
        expect(harness.pairingStore.getPairingRecord(harness.peer.deviceId)).toBeNull();
      } finally {
        await harness.cleanup();
      }
    });

    /**
     * The brain answered every paired rejection with a bare
     * "Sync authentication failed." under `auth_failed`. Clients classify from
     * the code, so an unknown device and a stale secret both have to arrive as
     * `repair_required` — identical on the wire, so the handshake stays out of
     * the business of confirming which device ids this machine knows.
     */
    it("rejects an unusable paired secret with repair_required, not a bare auth_failed", async () => {
      const harness = await createOwnershipHarness();
      try {
        const stale = await harness.pairedHello("stale-secret-hello", { secret: "not-the-secret" });
        expect(stale.type).toBe("hello_error");
        expect(stale.payload).toMatchObject({ code: "repair_required" });
        // A device id this machine has never paired — NOT harness.peer's, which
        // would only re-test the stale-secret path above.
        const unknown = await harness.pairedHello("unknown-device-hello", {
          deviceId: "device-this-machine-never-paired",
          secret: "still-not-the-secret",
        });
        expect(unknown.payload).toMatchObject({
          code: "repair_required",
          message: (stale.payload as { message: string }).message,
        });
        const unknownAgain = await harness.pairedHello("unknown-device-hello-2", {
          deviceId: "device-this-machine-never-paired",
          secret: "still-not-the-secret",
        });
        expect(unknownAgain.payload).toMatchObject({
          code: "repair_required",
          message: (stale.payload as { message: string }).message,
        });
      } finally {
        await harness.cleanup();
      }
    });
  });

  /**
   * `auth_failed` reads as "pair it again" on every client. A machine that
   * simply cannot verify accounts yet has nothing wrong with its pairing, so it
   * says so with its own code and the client shows the update headline.
   */
  it("projectless brain: answers an account hello with host_update_required when it cannot verify accounts", async () => {
    const { projectRoot, cleanup } = createTempProjectRoot();
    const secretsDir = path.join(projectRoot, "secrets");
    fs.mkdirSync(secretsDir, { recursive: true });
    // The machine stores are cached per secretsDir for the life of the process,
    // so drop the cache before the handler resolves them against this fixture's
    // fresh temp directory.
    resetBrainMachineSyncStoresForTests();
    const deviceKey = makeDpopKeyPair();
    const accountToken = await mintAccountToken();
    const handler = createBrainProjectActionsSyncHandler({
      logger: createDiscoveryLogger(),
      projectCatalogProvider: {
        listProjects: vi.fn(async () => ({ projects: [] })),
        prepareProjectConnection: vi.fn(),
      },
      bootstrapCredentialStore: new EncryptedFileCredentialStore({
        secretsDir,
        keyMaterial: { read: () => null },
      }),
      secretsDir,
      localDeviceIdPath: path.join(secretsDir, "sync-device-id"),
      localSiteIdPath: path.join(secretsDir, "sync-site-id"),
      accountAuthService: {
        getStatus: () => ({
          signedIn: true,
          userId: ownerUserId,
          email: null,
          name: null,
          expiresAt: new Date(Date.now() + 10 * 60_000).toISOString(),
        }),
        getAccessToken: async () => "host-account-lease",
      },
      // The whole fixture: this build has no attestation configuration.
      getAccountAttestationConfig: () => null,
    });
    const server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
    server.on("connection", (ws, request) => handler({
      ws,
      remoteAddress: request.socket.remoteAddress ?? null,
      remotePort: request.socket.remotePort ?? null,
      transportOrigin: "relay-bridge",
    }));
    let client: WebSocket | null = null;
    try {
      await new Promise<void>((resolve, reject) => {
        server.once("listening", resolve);
        server.once("error", reject);
      });
      const opened = await openAccountClient((server.address() as AddressInfo).port);
      client = opened.ws;
      opened.ws.send(encodeSyncEnvelope({
        type: "hello",
        requestId: "unverifiable-account-hello",
        payload: {
          peer: {
            deviceId: "web-unverifiable-device",
            deviceName: "ADE Web",
            platform: "unknown",
            deviceType: "browser",
            siteId: "web-unverifiable-site",
            dbVersion: 0,
          },
          auth: {
            kind: "account",
            deviceId: "web-unverifiable-device",
            accountToken,
            dpop: signAccountDpop({
              privateKey: deviceKey.privateKey,
              publicKeyX963: deviceKey.publicKeyX963,
              deviceId: "web-unverifiable-device",
              accountToken,
            }),
          },
        },
      }));
      const rejection = await waitForEnvelope(
        opened.envelopes,
        "hello_error",
        "unverifiable-account-hello",
      );
      expect(rejection.payload).toMatchObject({ code: "host_update_required" });
    } finally {
      client?.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      cleanup();
    }
  });

  it("keeps host recovery details and process control behind the server pairing grant", async () => {
    const { projectRoot, cleanup } = createTempProjectRoot();
    const secretsDir = path.join(projectRoot, "secrets");
    fs.mkdirSync(secretsDir, { recursive: true });
    resetBrainMachineSyncStoresForTests();
    const { pinStore, pairingStore } = resolveBrainMachineSyncStores(secretsDir);
    pinStore.setPin("428193");
    const accountToken = await mintAccountToken();
    const attestation = await verifyClerkAccountAttestation({
      token: accountToken,
      expectedUserId: ownerUserId,
      config: { issuer, jwksUrl, oauthClientId },
    });
    const authorizedPeer = {
      deviceId: "authorized-recovery-phone",
      deviceName: "Authorized iPhone",
      platform: "iOS" as const,
      deviceType: "phone" as const,
      siteId: "authorized-recovery-phone-site",
      dbVersion: 0,
    } satisfies SyncPeerMetadata;
    const unauthorizedPeer = {
      deviceId: "pin-only-phone",
      deviceName: "PIN-only iPhone",
      platform: "iOS" as const,
      deviceType: "phone" as const,
      siteId: "pin-only-phone-site",
      dbVersion: 0,
    } satisfies SyncPeerMetadata;
    const authorizedSecret = pairingStore.pairPeerViaAccount(authorizedPeer, attestation).secret;
    const unauthorizedSecret = pairingStore.pairPeer(unauthorizedPeer, "428193").secret;
    let conflict: SyncHostSingletonConflict | null = {
      reason: "lock",
      owner: {
        id: "development-owner",
        pid: 19621,
        port: 8787,
        appName: "ADE",
        packageChannel: null,
        adeHome: "/tmp/ade-home",
        serviceName: null,
        socketPath: "/tmp/ade-remote-sim/sock/ade.sock",
        projectRoot: "/tmp/worktrees/improving-browser",
        commandLine: "node apps/ade-cli/dist/cli.cjs serve --socket /tmp/ade-remote-sim/sock/ade.sock",
        processStartedAt: "2026-09-08T19:00:00.000Z",
        quitCommand: "kill 19621",
        createdAt: "2026-09-08T19:00:00.000Z",
        updatedAt: "2026-09-08T19:00:00.000Z",
      },
    };
    let holdsLease = false;
    const terminated: number[] = [];
    const recoveryAnalytics: Array<{ outcome: string; surface: string }> = [];
    configureSyncHostRecovery({
      detectConflict: () => conflict,
      holdsLease: () => holdsLease,
      pidAlive: () => true,
      processMatchesOwner: () => true,
      terminatePid: async (pid) => {
        terminated.push(pid);
        conflict = null;
        holdsLease = true;
      },
      prove: async () => holdsLease,
      sleep: async () => {},
      now: () => 0,
      waitMs: 0,
      selfPid: 1,
    });
    const logger = createDiscoveryLogger();
    const handler = createBrainProjectActionsSyncHandler({
      logger,
      captureRecoveryAnalytics: (entry) => recoveryAnalytics.push(entry),
      projectCatalogProvider: {
        listProjects: vi.fn(async () => ({ projects: [] })),
        prepareProjectConnection: vi.fn(),
      },
      bootstrapCredentialStore: new EncryptedFileCredentialStore({
        secretsDir,
        keyMaterial: { read: () => null },
      }),
      secretsDir,
      localDeviceIdPath: path.join(secretsDir, "sync-device-id"),
      localSiteIdPath: path.join(secretsDir, "sync-site-id"),
      accountAuthService: {
        getStatus: () => ({
          signedIn: true,
          userId: ownerUserId,
          email: null,
          name: null,
          expiresAt: new Date(Date.now() + 10 * 60_000).toISOString(),
        }),
        getAccessToken: async () => "host-account-lease",
      },
      getAccountAttestationConfig: () => ({ issuer, jwksUrl, oauthClientId }),
    });
    const server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
    server.on("connection", (ws, request) => handler({
      ws,
      remoteAddress: request.socket.remoteAddress ?? null,
      remotePort: request.socket.remotePort ?? null,
      transportOrigin: "direct",
    }));
    const clients: WebSocket[] = [];
    try {
      await new Promise<void>((resolve, reject) => {
        server.once("listening", resolve);
        server.once("error", reject);
      });
      const port = (server.address() as AddressInfo).port;
      const connectPaired = async (peer: SyncPeerMetadata, secret: string, requestId: string) => {
        const client = await openAccountClient(port);
        clients.push(client.ws);
        client.ws.send(encodeSyncEnvelope({
          type: "hello",
          requestId,
          payload: {
            peer,
            auth: { kind: "paired", deviceId: peer.deviceId, secret },
          },
        }));
        await waitForEnvelope(client.envelopes, "hello_ok", requestId);
        return client;
      };
      const unprivileged = await connectPaired(unauthorizedPeer, unauthorizedSecret, "unprivileged-hello");
      const unprivilegedHello = unprivileged.envelopes.find(
        (entry) => entry.type === "hello_ok" && entry.requestId === "unprivileged-hello",
      );
      expect(unprivilegedHello?.payload).toMatchObject({
        projectHost: {
          state: "conflict",
          recoveryEligible: false,
          conflict: {
            ownerKind: "unknown",
            ownerLabel: "Another DAEX runtime",
            projectLabel: null,
            technicalDetail: expect.not.stringContaining("19621"),
          },
        },
      });
      expect((unprivilegedHello?.payload as {
        features?: { commandRouting?: { supportedActions?: string[] } };
      }).features?.commandRouting?.supportedActions).not.toContain(SYNC_HOST_RECOVER_ACTION);

      unprivileged.ws.send(encodeSyncEnvelope({
        type: "command",
        requestId: "unprivileged-recover",
        payload: {
          commandId: "unprivileged-recover",
          action: "sync.recoverHost",
          args: {},
        } satisfies SyncCommandPayload,
      }));
      await expect(waitForEnvelope(unprivileged.envelopes, "command_ack", "unprivileged-recover"))
        .resolves.toMatchObject({ payload: { accepted: false, status: "rejected" } });
      await expect(waitForEnvelope(unprivileged.envelopes, "command_result", "unprivileged-recover"))
        .resolves.toMatchObject({
          payload: { ok: false, error: { code: "forbidden_command" } },
        });
      expect(terminated).toEqual([]);

      const authorized = await connectPaired(authorizedPeer, authorizedSecret, "authorized-hello");
      const authorizedHello = authorized.envelopes.find(
        (entry) => entry.type === "hello_ok" && entry.requestId === "authorized-hello",
      );
      expect(authorizedHello?.payload).toMatchObject({
        projectHost: {
          state: "conflict",
          recoveryEligible: true,
          conflict: {
            ownerKind: "development",
            projectLabel: "improving-browser lane",
            technicalDetail: expect.stringContaining("pid: 19621"),
          },
        },
      });
      expect((authorizedHello?.payload as {
        features?: { commandRouting?: { supportedActions?: string[] } };
      }).features?.commandRouting?.supportedActions).toContain(SYNC_HOST_RECOVER_ACTION);

      authorized.ws.send(encodeSyncEnvelope({
        type: "command",
        requestId: "authorized-recover",
        payload: {
          commandId: "authorized-recover",
          action: "sync.recoverHost",
          args: {},
        } satisfies SyncCommandPayload,
      }));
      await expect(waitForEnvelope(authorized.envelopes, "command_result", "authorized-recover"))
        .resolves.toMatchObject({ payload: { ok: true, result: { status: "succeeded" } } });
      expect(terminated).toEqual([19621]);
      expect(logger.info).toHaveBeenCalledWith(
        "sync_brain.sync_host_recovery_finished",
        expect.objectContaining({ ok: true, status: "succeeded", operationId: expect.any(String) }),
      );
      // One bounded capture per completed repair, with the surface taken from
      // the pairing record rather than anything the client claimed, and no
      // pid, socket, owner label, or device id anywhere in it.
      expect(recoveryAnalytics).toEqual([{ outcome: "success", surface: "mobile" }]);
    } finally {
      resetSyncHostRecoveryForTests();
      for (const client of clients) client.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      cleanup();
    }
  });

  // The repair stops a process and can restart the brain. A throwing analytics
  // client used to land in the command's catch and answer `command_failed` for
  // work that had already succeeded, inviting a retry of a destructive action.
  it("reports a successful repair even when the analytics capture throws", async () => {
    const { projectRoot, cleanup } = createTempProjectRoot();
    const secretsDir = path.join(projectRoot, "secrets");
    fs.mkdirSync(secretsDir, { recursive: true });
    resetBrainMachineSyncStoresForTests();
    const { pairingStore } = resolveBrainMachineSyncStores(secretsDir);
    const accountToken = await mintAccountToken();
    const attestation = await verifyClerkAccountAttestation({
      token: accountToken,
      expectedUserId: ownerUserId,
      config: { issuer, jwksUrl, oauthClientId },
    });
    const peer = {
      deviceId: "analytics-failure-phone",
      deviceName: "Authorized iPhone",
      platform: "iOS" as const,
      deviceType: "phone" as const,
      siteId: "analytics-failure-phone-site",
      dbVersion: 0,
    } satisfies SyncPeerMetadata;
    const secret = pairingStore.pairPeerViaAccount(peer, attestation).secret;
    let holdsLease = false;
    const terminated: number[] = [];
    configureSyncHostRecovery({
      detectConflict: () => (holdsLease ? null : {
        reason: "lock",
        owner: {
          id: "development-owner",
          pid: 19621,
          port: 8787,
          appName: "ADE",
          packageChannel: null,
          adeHome: "/tmp/ade-home",
          serviceName: null,
          socketPath: "/tmp/ade-remote-sim/sock/ade.sock",
          projectRoot: "/tmp/worktrees/improving-browser",
          commandLine: "node apps/ade-cli/dist/cli.cjs serve --socket /tmp/ade-remote-sim/sock/ade.sock",
          processStartedAt: "2026-09-08T19:00:00.000Z",
          quitCommand: "kill 19621",
          createdAt: "2026-09-08T19:00:00.000Z",
          updatedAt: "2026-09-08T19:00:00.000Z",
        },
      }),
      holdsLease: () => holdsLease,
      pidAlive: () => true,
      processMatchesOwner: () => true,
      terminatePid: async (pid) => {
        terminated.push(pid);
        holdsLease = true;
      },
      prove: async () => holdsLease,
      sleep: async () => {},
      now: () => 0,
      waitMs: 0,
      selfPid: 1,
    });
    const logger = createDiscoveryLogger();
    const handler = createBrainProjectActionsSyncHandler({
      logger,
      captureRecoveryAnalytics: () => {
        throw new Error("posthog client exploded");
      },
      projectCatalogProvider: {
        listProjects: vi.fn(async () => ({ projects: [] })),
        prepareProjectConnection: vi.fn(),
      },
      bootstrapCredentialStore: new EncryptedFileCredentialStore({
        secretsDir,
        keyMaterial: { read: () => null },
      }),
      secretsDir,
      localDeviceIdPath: path.join(secretsDir, "sync-device-id"),
      localSiteIdPath: path.join(secretsDir, "sync-site-id"),
      accountAuthService: {
        getStatus: () => ({
          signedIn: true,
          userId: ownerUserId,
          email: null,
          name: null,
          expiresAt: new Date(Date.now() + 10 * 60_000).toISOString(),
        }),
        getAccessToken: async () => "host-account-lease",
      },
      getAccountAttestationConfig: () => ({ issuer, jwksUrl, oauthClientId }),
    });
    const server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
    server.on("connection", (ws, request) => handler({
      ws,
      remoteAddress: request.socket.remoteAddress ?? null,
      remotePort: request.socket.remotePort ?? null,
      transportOrigin: "direct",
    }));
    let client: Awaited<ReturnType<typeof openAccountClient>> | null = null;
    try {
      await new Promise<void>((resolve, reject) => {
        server.once("listening", resolve);
        server.once("error", reject);
      });
      client = await openAccountClient((server.address() as AddressInfo).port);
      client.ws.send(encodeSyncEnvelope({
        type: "hello",
        requestId: "analytics-failure-hello",
        payload: { peer, auth: { kind: "paired", deviceId: peer.deviceId, secret } },
      }));
      await waitForEnvelope(client.envelopes, "hello_ok", "analytics-failure-hello");
      client.ws.send(encodeSyncEnvelope({
        type: "command",
        requestId: "analytics-failure-recover",
        payload: {
          commandId: "analytics-failure-recover",
          action: "sync.recoverHost",
          args: {},
        } satisfies SyncCommandPayload,
      }));
      await expect(waitForEnvelope(client.envelopes, "command_result", "analytics-failure-recover"))
        .resolves.toMatchObject({ payload: { ok: true, result: { status: "succeeded" } } });
      expect(terminated).toEqual([19621]);
      // The failed capture is a warn, not the command's verdict.
      expect(logger.warn).toHaveBeenCalledWith(
        "sync_brain.sync_host_recovery_analytics_failed",
        expect.objectContaining({ commandId: "analytics-failure-recover" }),
      );
    } finally {
      resetSyncHostRecoveryForTests();
      client?.ws.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      cleanup();
    }
  });

  // `canManageSyncHost` also authorizes a desktop runtime host, so the surface
  // is read from the stored device type rather than assumed to be a phone.
  it("records the peer's real surface for a host repair", () => {
    expect(recoveryAnalyticsSurface("phone")).toBe("mobile");
    expect(recoveryAnalyticsSurface("browser")).toBe("web");
    expect(recoveryAnalyticsSurface("desktop")).toBe("desktop");
    for (const unknown of ["vps", "unknown", "", null, undefined]) {
      expect(recoveryAnalyticsSurface(unknown)).toBe("api");
    }
  });

});

describe("paired runtime host authorization", () => {
  it("refuses rpc/fwd when a PIN-authorized project-host pairing request merely claims desktop", async () => {
    const { projectRoot, cleanup } = createTempProjectRoot();
    const pairing = createSpoofedDesktopPairing(path.join(projectRoot, ".ade", "secrets"));
    const baseArgs = createHostArgs(projectRoot, []);
    const host = createSyncHostService({
      ...baseArgs,
      discoveryEnabled: false,
      pinStore: pairing.pinStore,
      pairingSecretsPath: pairing.pairingSecretsPath,
      deviceRegistryService: {
        ...baseArgs.deviceRegistryService,
        upsertPeerMetadata: vi.fn(),
      },
    } as unknown as Parameters<typeof createSyncHostService>[0]);
    let client: WebSocket | null = null;
    try {
      const port = await host.waitUntilListening();
      expect(port).toBeGreaterThan(0);
      client = new WebSocket(`ws://127.0.0.1:${port}`);
      const { envelopes } = trackClientEnvelopes(client);
      await new Promise<void>((resolve, reject) => {
        client!.once("open", resolve);
        client!.once("error", reject);
      });
      sendSpoofedPairedHello(client, pairing.helloPeer, pairing.secret);
      await expectSpoofedRuntimeChannelRefused(client, envelopes);
    } finally {
      client?.close();
      await host.dispose();
      cleanup();
    }
  });

  it.each([
    ["project", "project-1"],
    ["brain", null],
  ] as const)("does not send CRDT changesets to a genuine runtime-only %s host peer", async (_mode, projectId) => {
    const { projectRoot, cleanup } = createTempProjectRoot();
    const secretsDir = path.join(projectRoot, ".ade", "secrets");
    const pinStore = createSyncPinStore({ filePath: path.join(secretsDir, "sync-pin.json") });
    const pairingSecretsPath = path.join(secretsDir, "sync-paired-devices.json");
    pinStore.setPin("428193");
    const pairingStore = createSyncPairingStore({ filePath: pairingSecretsPath, pinStore });
    const runtimePeer = {
      deviceId: `runtime-only-${_mode}`,
      deviceName: `Runtime-only ${_mode}`,
      platform: "macOS",
      deviceType: "desktop",
      siteId: `runtime-only-${_mode}-site`,
      dbVersion: 0,
      capabilities: [SYNC_RUNTIME_ONLY_CAPABILITY],
    } satisfies SyncPeerMetadata;
    const runtimeHostGrant = pairingStore.issueRuntimeHostGrant();
    const { secret } = pairingStore.pairPeer(runtimePeer, "428193", { runtimeHostGrant });
    const baseArgs = createHostArgs(projectRoot, []);
    const exportChangesSince = vi.fn(() => [makeChange(1, 0)]);
    const host = createSyncHostService({
      ...baseArgs,
      projectId,
      discoveryEnabled: false,
      pollIntervalMs: 100,
      pinStore,
      pairingSecretsPath,
      db: {
        sync: {
          getSiteId: () => "runtime-host-site",
          getDbVersion: () => 1,
          exportChangesSince,
          applyChanges: () => ({ appliedCount: 0 }),
          discardUnpublishedChangesForTables: () => {},
        },
      },
      deviceRegistryService: {
        ...baseArgs.deviceRegistryService,
        upsertPeerMetadata: vi.fn(),
      },
    } as unknown as Parameters<typeof createSyncHostService>[0]);
    let client: WebSocket | null = null;
    try {
      const port = await host.waitUntilListening();
      client = new WebSocket(`ws://127.0.0.1:${port}`);
      const { envelopes } = trackClientEnvelopes(client);
      await new Promise<void>((resolve, reject) => {
        client!.once("open", resolve);
        client!.once("error", reject);
      });
      client.send(encodeSyncEnvelope({
        type: "hello",
        payload: {
          peer: runtimePeer,
          auth: { kind: "paired", deviceId: runtimePeer.deviceId, secret },
        },
      }));

      const hello = await waitForValue(
        () => envelopes.find((envelope) => envelope.type === "hello_ok"),
        `${_mode} runtime-only hello_ok`,
      );
      expect(hello.payload).toMatchObject({
        features: { rpcChannel: true, portForward: true },
      });
      await new Promise((resolve) => setTimeout(resolve, 250));

      expect(envelopes.some((envelope) => envelope.type === "changeset_batch")).toBe(false);
      expect(exportChangesSince).not.toHaveBeenCalled();
    } finally {
      client?.close();
      await host.dispose();
      cleanup();
    }
  });
});

describe("createSyncHostService LAN discovery", () => {
  let originalPlatform: PropertyDescriptor | undefined;
  let originalElectronVersion: PropertyDescriptor | undefined;

  beforeEach(() => {
    publishMock.mockReset();
    spawnMock.mockReset();
    bonjourDestroyMock.mockReset();
    bonjourConstructorMock.mockReset();
    originalPlatform = Object.getOwnPropertyDescriptor(process, "platform");
    originalElectronVersion = Object.getOwnPropertyDescriptor(process.versions, "electron");
    bonjourConstructorMock.mockImplementation(() => ({
      publish: publishMock,
      destroy: bonjourDestroyMock,
    }));
    spawnMock.mockImplementation(() => ({
      kill: vi.fn(),
      once: vi.fn(),
      unref: vi.fn(),
    }));
    publishMock.mockImplementation(() => ({
      on: vi.fn(),
      stop: vi.fn(),
    }));
  });

  afterEach(() => {
    if (originalPlatform) {
      Object.defineProperty(process, "platform", originalPlatform);
    }
    if (originalElectronVersion) {
      Object.defineProperty(process.versions, "electron", originalElectronVersion);
    } else {
      Reflect.deleteProperty(process.versions, "electron");
    }
    vi.restoreAllMocks();
  });

  it("rejects a self-owned listener before discovery when loopback is not ADE", async () => {
    const { projectRoot, cleanup } = createTempProjectRoot();
    const host = createSyncHostService({
      ...createHostArgs(projectRoot, [createDiscoveryProject({ id: "project-1" })]),
      port: 0,
      loopbackProbe: async (port: number) => ({
        ok: false,
        port,
        statusCode: 404,
        statusMessage: "Not Found",
        markerValue: null,
        checkedAt: new Date().toISOString(),
        reason: "foreign loopback listener",
      }),
    } as unknown as Parameters<typeof createSyncHostService>[0]);

    try {
      await expect(host.waitUntilListening()).rejects.toThrow("foreign loopback listener");
      expect(host.getLoopbackValidationStatus()).toMatchObject({
        loopbackAdeValidated: false,
        reason: "foreign loopback listener",
      });
      expect(host.getTailnetDiscoveryStatus().updatedAt).toBeNull();
      expect(publishMock).not.toHaveBeenCalled();
      expect(spawnMock).not.toHaveBeenCalled();
    } finally {
      await host.dispose();
      cleanup();
    }
  });

  it("re-validates the loopback listener before refreshLanDiscovery and skips (re)publish on a post-startup shadow", async () => {
    const { projectRoot, cleanup } = createTempProjectRoot();
    let probeOk = true;
    const loopbackProbe = vi.fn(async (
      port: number,
      expectedNonce: string,
    ): Promise<SyncLoopbackProbeResult> =>
      probeOk
        ? { ok: true, port, statusCode: 426, statusMessage: "Upgrade Required", markerValue: expectedNonce, checkedAt: new Date().toISOString(), reason: null }
        : { ok: false, port, statusCode: 404, statusMessage: "Not Found", markerValue: null, checkedAt: new Date().toISOString(), reason: "shadow appeared after startup" });
    const host = createSyncHostService({
      ...createHostArgs(projectRoot, [createDiscoveryProject({ id: "project-1" })]),
      port: 0,
      loopbackProbe,
    } as unknown as Parameters<typeof createSyncHostService>[0]);

    try {
      await host.waitUntilListening();
      expect(host.getLoopbackValidationStatus().loopbackAdeValidated).toBe(true);
      const probeCallsAfterStartup = loopbackProbe.mock.calls.length;
      const publishCallsAfterStartup = publishMock.mock.calls.length;
      const spawnCallsAfterStartup = spawnMock.mock.calls.length;
      const tailnetUpdatedAfterStartup = host.getTailnetDiscoveryStatus().updatedAt;

      // A foreign listener shadows the loopback route AFTER startup.
      probeOk = false;
      host.refreshLanDiscovery({ forceLan: true, forceTailnet: true });

      // The refresh forces a re-probe (bypassing the validated-port short-circuit)
      // and, seeing the shadow, marks the route unvalidated and skips publishing.
      await vi.waitFor(() =>
        expect(host.getLoopbackValidationStatus().loopbackAdeValidated).toBe(false));
      expect(loopbackProbe.mock.calls.length).toBeGreaterThan(probeCallsAfterStartup);
      expect(host.getLoopbackValidationStatus().reason).toMatch(/shadow appeared/);
      // No new bonjour/tailnet advertisement for the stale port.
      expect(publishMock.mock.calls.length).toBe(publishCallsAfterStartup);
      expect(spawnMock.mock.calls.length).toBe(spawnCallsAfterStartup);
      expect(host.getTailnetDiscoveryStatus().updatedAt).toBe(tailnetUpdatedAfterStartup);
    } finally {
      await host.dispose();
      cleanup();
    }
  });

  it.each([
    { failure: "stopped", retriedAfterBackoff: true },
    { failure: "cli_missing", retriedAfterBackoff: false },
  ])("retries a failed tailscale serve after the backoff unless the CLI is missing ($failure)", async ({ failure, retriedAfterBackoff }) => {
    const { projectRoot, cleanup } = createTempProjectRoot();
    const savedEnv = { NODE_ENV: process.env.NODE_ENV, VITEST: process.env.VITEST };
    // Tailscale Serve is withheld under Vitest; this test is about that path.
    delete process.env.NODE_ENV;
    delete process.env.VITEST;
    vi.useFakeTimers({ toFake: ["Date"] });
    let tailscaleUp = false;
    const serveCalls = () => execFileMock.mock.calls.filter(([, fileArgs]) => fileArgs.includes("--bg")).length;
    execFileMock.mockImplementation(async (_file, fileArgs) => {
      if (fileArgs.includes("--bg") && !tailscaleUp) {
        throw failure === "cli_missing"
          ? Object.assign(new Error("spawn tailscale ENOENT"), { code: "ENOENT" })
          : Object.assign(new Error("Command failed: tailscale serve"), { code: 1, stderr: "Tailscale is stopped." });
      }
      return { stdout: "{}", stderr: "" };
    });
    const host = createSyncHostService({
      ...createHostArgs(projectRoot, [createDiscoveryProject({ id: "project-1" })]),
      port: 0,
      loopbackProbe: async (port: number, expectedNonce: string): Promise<SyncLoopbackProbeResult> => (
        { ok: true, port, statusCode: 426, statusMessage: "Upgrade Required", markerValue: expectedNonce, checkedAt: new Date().toISOString(), reason: null }
      ),
    } as unknown as Parameters<typeof createSyncHostService>[0]);

    try {
      await host.waitUntilListening();
      await vi.waitFor(() =>
        expect(host.getTailnetDiscoveryStatus().state).toBe(failure === "cli_missing" ? "unavailable" : "failed"));
      expect(serveCalls()).toBe(1);

      // Tailscale starts. Inside the backoff an ordinary refresh does not rerun serve.
      tailscaleUp = true;
      host.refreshLanDiscovery();
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(serveCalls()).toBe(1);

      // After the backoff the same refresh retries, except for a missing CLI.
      vi.setSystemTime(Date.now() + 5 * 60_000 + 1);
      host.refreshLanDiscovery();
      if (retriedAfterBackoff) {
        await vi.waitFor(() => expect(host.getTailnetDiscoveryStatus().state).toBe("published"));
        expect(serveCalls()).toBe(2);
      } else {
        await new Promise((resolve) => setTimeout(resolve, 50));
        expect(serveCalls()).toBe(1);
        // An explicit retry (the reachability check) still runs it and heals.
        await host.retryTailnetDiscovery();
        expect(serveCalls()).toBe(2);
        expect(host.getTailnetDiscoveryStatus().state).toBe("published");
      }
    } finally {
      await host.dispose();
      cleanup();
      vi.useRealTimers();
      execFileMock.mockReset();
      for (const [key, value] of Object.entries(savedEnv)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  });

  it("re-validates the loopback listener before setDiscoveryEnabled(true) and skips publish on a post-startup shadow", async () => {
    const { projectRoot, cleanup } = createTempProjectRoot();
    let probeOk = true;
    const loopbackProbe = vi.fn(async (
      port: number,
      expectedNonce: string,
    ): Promise<SyncLoopbackProbeResult> =>
      probeOk
        ? { ok: true, port, statusCode: 426, statusMessage: "Upgrade Required", markerValue: expectedNonce, checkedAt: new Date().toISOString(), reason: null }
        : { ok: false, port, statusCode: 404, statusMessage: "Not Found", markerValue: null, checkedAt: new Date().toISOString(), reason: "shadow appeared while disabled" });
    const host = createSyncHostService({
      ...createHostArgs(projectRoot, [createDiscoveryProject({ id: "project-1" })]),
      port: 0,
      loopbackProbe,
    } as unknown as Parameters<typeof createSyncHostService>[0]);

    try {
      await host.waitUntilListening();
      expect(host.getLoopbackValidationStatus().loopbackAdeValidated).toBe(true);
      // Turn discovery off, then let a shadow take over the loopback route.
      host.setDiscoveryEnabled(false);
      const probeCallsBeforeReenable = loopbackProbe.mock.calls.length;
      const publishCallsBeforeReenable = publishMock.mock.calls.length;
      const spawnCallsBeforeReenable = spawnMock.mock.calls.length;

      probeOk = false;
      host.setDiscoveryEnabled(true);

      // Re-enabling forces a fresh loopback check; the shadow blocks (re)publish.
      await vi.waitFor(() =>
        expect(host.getLoopbackValidationStatus().loopbackAdeValidated).toBe(false));
      expect(loopbackProbe.mock.calls.length).toBeGreaterThan(probeCallsBeforeReenable);
      expect(publishMock.mock.calls.length).toBe(publishCallsBeforeReenable);
      expect(spawnMock.mock.calls.length).toBe(spawnCallsBeforeReenable);
    } finally {
      await host.dispose();
      cleanup();
    }
  });

  it("closes inbound sockets that never authenticate", async () => {
    const { projectRoot, cleanup } = createTempProjectRoot();
    const host = createSyncHostService({
      ...createHostArgs(projectRoot, [createDiscoveryProject({ id: "project-1" })]),
      authTimeoutMs: 1_000,
    } as unknown as Parameters<typeof createSyncHostService>[0]);
    let client: WebSocket | null = null;

    try {
      const port = await host.waitUntilListening();
      client = new WebSocket(`ws://127.0.0.1:${port}`);
      await new Promise<void>((resolve, reject) => {
        client!.once("open", () => resolve());
        client!.once("error", reject);
      });

      const closeEvent = await Promise.race([
        new Promise<{ code: number; reason: string }>((resolve) => {
          client!.once("close", (code, reason) => {
            resolve({ code, reason: reason.toString("utf8") });
          });
        }),
        new Promise<never>((_, reject) => {
          setTimeout(() => reject(new Error("Timed out waiting for unauthenticated socket close.")), 3_000);
        }),
      ]);
      expect(closeEvent).toEqual({
        code: 4003,
        reason: "Authentication timed out",
      });
    } finally {
      try {
        client?.close();
      } catch {
        // ignore close failures
      }
      await host.dispose();
      cleanup();
    }
  });

  it.each([
    [0, "client"],
    [2, "host"],
  ] as const)("returns a typed error immediately for protocol version %i", async (version, updateTarget) => {
    const { projectRoot, cleanup } = createTempProjectRoot();
    const host = createSyncHostService({
      ...createHostArgs(projectRoot, [createDiscoveryProject({ id: "project-1" })]),
      authTimeoutMs: 15_000,
    } as unknown as Parameters<typeof createSyncHostService>[0]);
    let client: WebSocket | null = null;

    try {
      const port = await host.waitUntilListening();
      client = new WebSocket(`ws://127.0.0.1:${port}`);
      await new Promise<void>((resolve, reject) => {
        client!.once("open", resolve);
        client!.once("error", reject);
      });
      const startedAt = Date.now();
      const response = new Promise<ParsedSyncEnvelope>((resolve, reject) => {
        client!.once("message", (raw) => {
          try {
            resolve(parseSyncEnvelope(wsDataToText(raw)));
          } catch (error) {
            reject(error);
          }
        });
      });
      const closed = new Promise<{ code: number; reason: string }>((resolve) => {
        client!.once("close", (code, reason) => {
          resolve({ code, reason: reason.toString("utf8") });
        });
      });
      client.send(JSON.stringify({
        version,
        type: "hello",
        requestId: `mismatch-${version}`,
        compression: "none",
        payloadEncoding: "json",
        payload: {},
      }));

      const mismatch = await response;
      expect(mismatch.type).toBe("hello_error");
      expect(mismatch.requestId).toBe(`mismatch-${version}`);
      expect(mismatch.payload).toMatchObject({
        code: "protocol_version_mismatch",
        receivedVersion: version,
        currentVersion: 1,
        minSupportedVersion: 1,
        updateTarget,
      });
      expect(await closed).toEqual({
        code: SYNC_PROTOCOL_VERSION_MISMATCH_CLOSE_CODE,
        reason: "Sync protocol version mismatch",
      });
      expect(Date.now() - startedAt).toBeLessThan(2_000);
    } finally {
      try {
        client?.close();
      } catch {
        // ignore close failures
      }
      await host.dispose();
      cleanup();
    }
  });

  it("does not publish LAN Bonjour metadata when the sync host is loopback-bound", async () => {
    const { projectRoot, cleanup } = createTempProjectRoot();
    const projects = [
      createDiscoveryProject({ id: "project-1", displayName: "API, Server\nOne", rootPath: "/srv/api" }),
      createDiscoveryProject({ id: "project-2", displayName: "Worker", rootPath: "/srv/worker" }),
    ];
    const host = createSyncHostService(
      createHostArgs(projectRoot, projects) as unknown as Parameters<typeof createSyncHostService>[0],
    );

    try {
      await host.waitUntilListening();
      host.refreshLanDiscovery({ forceLan: true });
      expect(publishedAnnouncements()).toEqual([]);
      expect(bonjourConstructorMock).not.toHaveBeenCalled();
      expect(spawnMock).not.toHaveBeenCalled();
    } finally {
      await host.dispose();
      cleanup();
    }
  });

  it("does not publish native LAN discovery when running under Electron on macOS", async () => {
    Object.defineProperty(process, "platform", { value: "darwin", configurable: true });
    Object.defineProperty(process.versions, "electron", {
      value: "35.0.0",
      configurable: true,
    });
    const { projectRoot, cleanup } = createTempProjectRoot();
    const nativeProcesses: Array<{ kill: ReturnType<typeof vi.fn>; once: ReturnType<typeof vi.fn>; unref: ReturnType<typeof vi.fn> }> = [];
    spawnMock.mockImplementation(() => {
      const child = { kill: vi.fn(), once: vi.fn(), unref: vi.fn() };
      nativeProcesses.push(child);
      return child;
    });
    const host = createSyncHostService(
      createHostArgs(projectRoot, [createDiscoveryProject({ id: "project-1" })]) as unknown as Parameters<
        typeof createSyncHostService
      >[0],
    );

    try {
      await host.waitUntilListening();

      expect(bonjourConstructorMock).not.toHaveBeenCalled();
      expect(publishMock).not.toHaveBeenCalled();
      expect(spawnMock).not.toHaveBeenCalled();
      expect(nativeProcesses).toEqual([]);
    } finally {
      await host.dispose();
      cleanup();
    }
  });
});

async function waitForValue<T>(get: () => T | null | undefined, label: string, timeoutMs = 4_000): Promise<T> {
  const startedAt = Date.now();
  for (;;) {
    const value = get();
    if (value != null) return value;
    if (Date.now() - startedAt > timeoutMs) {
      throw new Error(`Timed out waiting for ${label}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

type HandoffDbOptions = {
  siteId: string;
  dbVersion: number;
  changes: CrsqlChangeRow[];
};

function createHandoffHostArgs(
  projectRoot: string,
  bootstrapTokenPath: string,
  db: HandoffDbOptions,
) {
  const base = createHostArgs(projectRoot, []);
  return {
    ...base,
    db: {
      sync: {
        getSiteId: () => db.siteId,
        getDbVersion: () => db.dbVersion,
        exportChangesSince: (fromDbVersion: number) =>
          db.changes.filter((change) => Number(change.db_version) > fromDbVersion),
        applyChanges: () => ({ appliedCount: 0 }),
        discardUnpublishedChangesForTables: () => {},
      },
    },
    deviceRegistryService: {
      ...base.deviceRegistryService,
      upsertPeerMetadata: vi.fn(),
    },
    bootstrapTokenPath,
  };
}

function trackClientEnvelopes(client: WebSocket): {
  envelopes: ParsedSyncEnvelope[];
  closeEvents: Array<{ code: number; reason: string }>;
} {
  const envelopes: ParsedSyncEnvelope[] = [];
  const closeEvents: Array<{ code: number; reason: string }> = [];
  client.on("message", (data) => {
    envelopes.push(parseSyncEnvelope(wsDataToText(data)));
  });
  client.on("close", (code, reason) => {
    closeEvents.push({ code, reason: reason.toString("utf8") });
  });
  return { envelopes, closeEvents };
}

function sendHello(client: WebSocket, token: string): void {
  client.send(encodeSyncEnvelope({
    type: "hello",
    payload: {
      peer: {
        deviceId: "ios-device-1",
        deviceName: "Test iPhone",
        platform: "iOS",
        deviceType: "phone",
        siteId: "ios-site-1",
        dbVersion: 0,
      },
      auth: { kind: "bootstrap", token },
    },
  }));
}

function waitForEnvelope(envelopes: ParsedSyncEnvelope[], type: string, requestId: string) {
  return waitForValue(
    () => envelopes.find((envelope) => envelope.type === type && envelope.requestId === requestId),
    `${type} response ${requestId}`,
  );
}

async function connectPeer(
  port: number,
  token: string,
  deviceId: string,
  peerOverrides: Partial<SyncPeerMetadata> = {},
) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}`);
  const tracked = trackClientEnvelopes(ws);
  await new Promise<void>((resolve, reject) => {
    ws.once("open", () => resolve());
    ws.once("error", reject);
  });
  ws.send(encodeSyncEnvelope({
    type: "hello",
    payload: {
      peer: {
        deviceId,
        deviceName: deviceId,
        platform: "iOS",
        deviceType: "phone",
        siteId: `${deviceId}-site`,
        dbVersion: 0,
        ...peerOverrides,
      },
      auth: { kind: "bootstrap", token },
    },
  }));
  await waitForValue(
    () => tracked.envelopes.find((envelope) => envelope.type === "hello_ok"),
    `hello_ok for ${deviceId}`,
  );
  return { ws, ...tracked };
}

async function openPeerHello(
  port: number,
  token: string,
  deviceId: string,
  peerOverrides: Partial<SyncPeerMetadata> = {},
) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}`);
  const tracked = trackClientEnvelopes(ws);
  await new Promise<void>((resolve, reject) => {
    ws.once("open", resolve);
    ws.once("error", reject);
  });
  ws.send(encodeSyncEnvelope({
    type: "hello",
    requestId: `hello-${deviceId}`,
    payload: {
      peer: {
        deviceId,
        deviceName: deviceId,
        platform: "iOS",
        deviceType: "phone",
        siteId: `${deviceId}-site`,
        dbVersion: 0,
        ...peerOverrides,
      },
      auth: { kind: "bootstrap", token },
    },
  }));
  return { ws, ...tracked };
}

describe("connection-attempt arbitration", () => {
  beforeEach(() => {
    publishMock.mockReset();
    spawnMock.mockReset();
    bonjourDestroyMock.mockReset();
    bonjourConstructorMock.mockReset();
    spawnMock.mockImplementation(() => ({ kill: vi.fn(), once: vi.fn(), unref: vi.fn() }));
  });

  function createAttemptHost(projectRoot: string) {
    const base = createHostArgs(projectRoot, []);
    return createSyncHostService({
      ...base,
      deviceRegistryService: {
        ...base.deviceRegistryService,
        upsertPeerMetadata: vi.fn(),
      },
    } as unknown as Parameters<typeof createSyncHostService>[0]);
  }

  it("rejects a slow loser from the winning race without evicting the winner", async () => {
    const { projectRoot, cleanup } = createTempProjectRoot();
    const host = createAttemptHost(projectRoot);
    let winner: Awaited<ReturnType<typeof connectPeer>> | null = null;
    let loser: Awaited<ReturnType<typeof openPeerHello>> | null = null;
    try {
      const port = await host.waitUntilListening();
      const attempt = { id: "race-one", startedAtMs: Date.now() };
      winner = await connectPeer(port, host.getBootstrapToken(), "race-device", {
        connectionAttempt: attempt,
      });
      loser = await openPeerHello(port, host.getBootstrapToken(), "race-device", {
        connectionAttempt: attempt,
      });

      await expect(waitForValue(
        () => loser?.envelopes.find((envelope) => envelope.type === "hello_error"),
        "same-attempt loser rejection",
      )).resolves.toMatchObject({
        payload: { code: "connection_attempt_superseded" },
      });
      await waitForValue(() => loser?.closeEvents[0], "same-attempt loser close");
      expect(winner.closeEvents).toEqual([]);
      expect(winner.ws.readyState).toBe(WebSocket.OPEN);
      expect(host.getPeerStates()).toHaveLength(1);
    } finally {
      try { winner?.ws.close(); } catch { /* ignore */ }
      try { loser?.ws.close(); } catch { /* ignore */ }
      await host.dispose();
      cleanup();
    }
  });

  it("rejects an older race after a newer attempt has authenticated", async () => {
    const { projectRoot, cleanup } = createTempProjectRoot();
    const host = createAttemptHost(projectRoot);
    let winner: Awaited<ReturnType<typeof connectPeer>> | null = null;
    let older: Awaited<ReturnType<typeof openPeerHello>> | null = null;
    try {
      const port = await host.waitUntilListening();
      const newestStartedAt = Date.now();
      winner = await connectPeer(port, host.getBootstrapToken(), "race-order-device", {
        connectionAttempt: { id: "new-race", startedAtMs: newestStartedAt },
      });
      older = await openPeerHello(port, host.getBootstrapToken(), "race-order-device", {
        connectionAttempt: { id: "old-race", startedAtMs: newestStartedAt - 1 },
      });
      await expect(waitForValue(
        () => older?.envelopes.find((envelope) => envelope.type === "hello_error"),
        "older attempt rejection",
      )).resolves.toMatchObject({ payload: { code: "connection_attempt_superseded" } });
      expect(winner.ws.readyState).toBe(WebSocket.OPEN);
      expect(winner.closeEvents).toEqual([]);
    } finally {
      try { winner?.ws.close(); } catch { /* ignore */ }
      try { older?.ws.close(); } catch { /* ignore */ }
      await host.dispose();
      cleanup();
    }
  });

  it("lets a candidate from the same race claim ownership after its winner closes", async () => {
    const { projectRoot, cleanup } = createTempProjectRoot();
    const host = createAttemptHost(projectRoot);
    let first: Awaited<ReturnType<typeof connectPeer>> | null = null;
    let replacement: Awaited<ReturnType<typeof connectPeer>> | null = null;
    try {
      const port = await host.waitUntilListening();
      const attempt = { id: "recover-race", startedAtMs: Date.now() };
      first = await connectPeer(port, host.getBootstrapToken(), "race-recover-device", {
        connectionAttempt: attempt,
      });
      first.ws.close();
      await waitForValue(
        () => (host.getPeerStates().length === 0 ? true : null),
        "winner ownership release",
      );

      replacement = await connectPeer(port, host.getBootstrapToken(), "race-recover-device", {
        connectionAttempt: attempt,
      });
      expect(replacement.ws.readyState).toBe(WebSocket.OPEN);
      expect(host.getPeerStates()).toHaveLength(1);
    } finally {
      try { first?.ws.close(); } catch { /* ignore */ }
      try { replacement?.ws.close(); } catch { /* ignore */ }
      await host.dispose();
      cleanup();
    }
  });

  it("lets a genuinely newer authenticated attempt supersede the prior winner", async () => {
    const { projectRoot, cleanup } = createTempProjectRoot();
    const host = createAttemptHost(projectRoot);
    let first: Awaited<ReturnType<typeof connectPeer>> | null = null;
    let newer: Awaited<ReturnType<typeof connectPeer>> | null = null;
    try {
      const port = await host.waitUntilListening();
      const startedAtMs = Date.now();
      first = await connectPeer(port, host.getBootstrapToken(), "newer-race-device", {
        connectionAttempt: { id: "old-live-race", startedAtMs },
      });
      newer = await connectPeer(port, host.getBootstrapToken(), "newer-race-device", {
        connectionAttempt: { id: "new-live-race", startedAtMs: startedAtMs + 1 },
      });
      await waitForValue(() => first?.closeEvents[0], "older live winner superseded");
      expect(newer.ws.readyState).toBe(WebSocket.OPEN);
      expect(host.getPeerStates()).toHaveLength(1);
    } finally {
      try { first?.ws.close(); } catch { /* ignore */ }
      try { newer?.ws.close(); } catch { /* ignore */ }
      await host.dispose();
      cleanup();
    }
  });

  it("retains a disconnected winner watermark briefly, then permits lower-clock recovery", async () => {
    const { projectRoot, cleanup } = createTempProjectRoot();
    const host = createAttemptHost(projectRoot);
    let now = Date.now();
    const nowSpy = vi.spyOn(Date, "now").mockImplementation(() => now);
    let winner: Awaited<ReturnType<typeof connectPeer>> | null = null;
    let stale: Awaited<ReturnType<typeof openPeerHello>> | null = null;
    let recovered: Awaited<ReturnType<typeof connectPeer>> | null = null;
    try {
      const port = await host.waitUntilListening();
      winner = await connectPeer(port, host.getBootstrapToken(), "clock-recovery-device", {
        connectionAttempt: { id: "ahead-race", startedAtMs: now + 10_000 },
      });
      winner.ws.close();
      await waitForValue(() => host.getPeerStates().length === 0 ? true : null, "ahead winner close");
      stale = await openPeerHello(port, host.getBootstrapToken(), "clock-recovery-device", {
        connectionAttempt: { id: "lower-race", startedAtMs: now },
      });
      await expect(waitForValue(
        () => stale?.envelopes.find((entry) => entry.type === "hello_error"),
        "fresh stale watermark rejection",
      )).resolves.toMatchObject({ payload: { code: "connection_attempt_superseded" } });

      now += CONNECTION_ATTEMPT_RESERVATION_TTL_MS + 1;
      recovered = await connectPeer(port, host.getBootstrapToken(), "clock-recovery-device", {
        connectionAttempt: { id: "lower-race-retry", startedAtMs: now - 60_000 },
      });
      expect(recovered.ws.readyState).toBe(WebSocket.OPEN);
    } finally {
      nowSpy.mockRestore();
      try { winner?.ws.close(); } catch { /* ignore */ }
      try { stale?.ws.close(); } catch { /* ignore */ }
      try { recovered?.ws.close(); } catch { /* ignore */ }
      await host.dispose();
      cleanup();
    }
  });

  it("answers a paired probe hello without replacing the device's open connection", async () => {
    // A connection test logs in as the same device as the open connection.
    // It must get its answer and be closed by the host, and the open
    // connection must stay; a real second connection still replaces it.
    const { projectRoot, cleanup } = createTempProjectRoot();
    const pairing = createSpoofedDesktopPairing(path.join(projectRoot, "secrets"));
    const base = createHostArgs(projectRoot, []);
    const host = createSyncHostService({
      ...base,
      pairingSecretsPath: pairing.pairingSecretsPath,
      deviceRegistryService: { ...base.deviceRegistryService, upsertPeerMetadata: vi.fn() },
    } as unknown as Parameters<typeof createSyncHostService>[0]);
    const sockets: WebSocket[] = [];
    const openPaired = async (connectionPurpose?: "probe") => {
      const ws = new WebSocket(`ws://127.0.0.1:${await host.waitUntilListening()}`);
      sockets.push(ws);
      const tracked = trackClientEnvelopes(ws);
      const closes: Array<{ code: number; reason: string }> = [];
      ws.on("close", (code, reason) => closes.push({ code, reason: reason.toString() }));
      await new Promise<void>((resolve, reject) => { ws.once("open", resolve); ws.once("error", reject); });
      ws.send(encodeSyncEnvelope({
        type: "hello",
        requestId: "paired-hello",
        payload: {
          peer: { ...pairing.helloPeer, ...(connectionPurpose ? { connectionPurpose } : {}) },
          auth: { kind: "paired", deviceId: pairing.helloPeer.deviceId, secret: pairing.secret },
        },
      }));
      const reply = await waitForEnvelope(tracked.envelopes, "hello_ok", "paired-hello");
      return { ws, reply, closes };
    };
    try {
      const live = await openPaired();
      const probe = await openPaired("probe");
      expect(probe.reply.payload).toMatchObject({
        brain: { deviceId: "host-device-1" },
        features: { connectionProbe: true },
      });
      await waitForValue(() => probe.closes[0], "probe closed by the host");
      expect(probe.closes[0]).toEqual({ code: 1000, reason: PAIRED_RUNTIME_PROBE_CLOSE_REASON });
      expect(live.ws.readyState).toBe(WebSocket.OPEN);
      expect(live.closes).toEqual([]);
      expect(host.getPeerStates()).toHaveLength(1);

      await openPaired();
      await waitForValue(() => live.closes[0], "real second connection supersedes");
      expect(live.closes[0]?.code).toBe(4000);
    } finally {
      for (const ws of sockets) { try { ws.close(); } catch { /* ignore */ } }
      await host.dispose();
      cleanup();
    }
  });

  it("keeps last-authenticated-hello-wins behavior for legacy clients", async () => {
    const { projectRoot, cleanup } = createTempProjectRoot();
    const host = createAttemptHost(projectRoot);
    let first: Awaited<ReturnType<typeof connectPeer>> | null = null;
    let second: Awaited<ReturnType<typeof connectPeer>> | null = null;
    try {
      const port = await host.waitUntilListening();
      first = await connectPeer(port, host.getBootstrapToken(), "legacy-race-device");
      second = await connectPeer(port, host.getBootstrapToken(), "legacy-race-device");
      await waitForValue(() => first?.closeEvents[0], "legacy peer superseded close");
      expect(second.ws.readyState).toBe(WebSocket.OPEN);
      expect(host.getPeerStates()).toHaveLength(1);
    } finally {
      try { first?.ws.close(); } catch { /* ignore */ }
      try { second?.ws.close(); } catch { /* ignore */ }
      await host.dispose();
      cleanup();
    }
  });
});

describe("PR snapshot invalidation push", () => {
  beforeEach(() => {
    publishMock.mockReset();
    spawnMock.mockReset();
    bonjourDestroyMock.mockReset();
    bonjourConstructorMock.mockReset();
    spawnMock.mockImplementation(() => ({ kill: vi.fn(), once: vi.fn(), unref: vi.fn() }));
  });

  it("broadcasts one lightweight prs_updated envelope to an authenticated peer", async () => {
    const { projectRoot, cleanup } = createTempProjectRoot();
    const base = createHostArgs(projectRoot, []);
    const host = createSyncHostService({
      ...base,
      deviceRegistryService: {
        ...base.deviceRegistryService,
        upsertPeerMetadata: vi.fn(),
      },
    } as unknown as Parameters<typeof createSyncHostService>[0]);
    let peer: Awaited<ReturnType<typeof connectPeer>> | null = null;
    try {
      const port = await host.waitUntilListening();
      peer = await connectPeer(port, host.getBootstrapToken(), "ios-pr-invalidation");
      const envelopeCount = peer.envelopes.length;

      host.broadcastPrsUpdated();

      const envelope = await waitForValue(
        () => peer?.envelopes.slice(envelopeCount).find((entry) => entry.type === "prs_updated"),
        "prs_updated push",
      );
      const payload = envelope.payload as { updatedAt?: string };
      expect(envelope.type).toBe("prs_updated");
      expect(payload).toEqual({ updatedAt: expect.any(String) });
      expect(Number.isNaN(Date.parse(payload.updatedAt ?? ""))).toBe(false);
    } finally {
      try {
        peer?.ws.close();
      } catch {
        // ignore
      }
      await host.dispose();
      cleanup();
    }
  });
});

describe("CTO-gated Linear sync commands", () => {
  beforeEach(() => {
    publishMock.mockReset();
    spawnMock.mockReset();
    bonjourDestroyMock.mockReset();
    bonjourConstructorMock.mockReset();
    spawnMock.mockImplementation(() => ({ kill: vi.fn(), once: vi.fn(), unref: vi.fn() }));
  });

  it("advertises them as optional capabilities and forbids the credential writers at the gate", async () => {
    const { projectRoot, cleanup } = createTempProjectRoot();
    const base = createHostArgs(projectRoot, []);
    // An `ade serve` brain that can update its machine registers `machine.*`.
    // An update stops every chat there: a viewer must never reach it.
    const machineUpdate = {
      updateImpact: vi.fn(async () => { throw new Error("viewer reached updateImpact"); }),
      updateAndRestart: vi.fn(async () => { throw new Error("viewer reached updateAndRestart"); }),
    };
    const uninstallMachineUpdate = setMachineUpdateRemoteCommands(machineUpdate);
    let host: ReturnType<typeof createSyncHostService>;
    try {
      host = createSyncHostService({
        ...base,
        projectId: "project-1",
        discoveryEnabled: false,
        deviceRegistryService: {
          ...base.deviceRegistryService,
          upsertPeerMetadata: vi.fn(),
        },
        // `workTools.*` is registered only when the aggregator exists. Production
        // always builds it (`bootstrap.ts`), so a fixture without it would make
        // the loop below assert an action the host legitimately never advertised.
        workToolsStateService: {
          getLaneState: vi.fn(async () => ({ laneId: "lane-1" })),
          readObservationPreview: vi.fn(async () => ({ ok: true })),
          setActiveTool: vi.fn(() => ({ ok: true })),
        },
        // Same rule for `cloudPhone.*`: every brain builds the `cloud_phone`
        // action domain (`bootstrap.ts`), so the fixture carries the one read
        // the loop below reaches.
        cloudPhoneActions: () => ({
          getStatus: vi.fn(async () => ({
            access: "off",
            minutes: null,
            phone: null,
            capabilities: [],
            supported: false,
            reason: null,
          })),
        }),
        // Same rule for `macDesktop.*`: a Mac runtime builds the service and its
        // stream fan-out (`bootstrap.ts` / `main.ts`), so the fixture carries
        // both. The handlers are never reached with valid args here; the loop
        // only checks that each optional action clears the authorization gate.
        macDesktopService: {
          getStatus: vi.fn(async () => ({ supported: false })),
          start: vi.fn(async () => ({ supported: true })),
          stop: vi.fn(async () => ({ stopped: false, releasedWindows: 0 })),
          getDisplay: vi.fn(async () => null),
          takeControl: vi.fn(async () => ({ holder: "user" })),
          returnControl: vi.fn(async () => null),
          renewLease: vi.fn(async () => null),
          click: vi.fn(async () => ({ ok: true })),
          move: vi.fn(async () => ({ ok: true })),
          startStreamForSubscription: vi.fn(async () => {
            throw new Error("no display in this fixture");
          }),
          releaseStreamSubscription: vi.fn(async () => {}),
          subscribe: vi.fn(() => () => {}),
        },
        // A runtime with an App Control service injects its live-view stream,
        // which is what registers the optional `appControl.*` actions.
        appControlSyncStream: {
          getStatus: vi.fn(async () => ({ laneId: null, activeSession: null, sessions: [] })),
          subscribe: vi.fn(async () => ({ ok: true })),
          unsubscribe: vi.fn(() => ({ ok: true })),
          releaseConnection: vi.fn(),
          dispose: vi.fn(),
        },
        // A runtime with automations wires its webhook source, which is what
        // registers the optional `automations.webhook*` actions.
        getWebhookAutomations: () => null,
        // Same for its rule source, which registers the optional
        // `automations.list` / `saveDraft` / `deleteRule` actions.
        getAutomationRules: () => null,
      } as unknown as Parameters<typeof createSyncHostService>[0]);
    } catch (error) {
      uninstallMachineUpdate();
      throw error;
    }
    let peer: Awaited<ReturnType<typeof connectPeer>> | null = null;

    try {
      peer = await connectPeer(
        await host.waitUntilListening(),
        host.getBootstrapToken(),
        "viewer-linear-controller",
      );
      const hello = peer.envelopes.find((envelope) => envelope.type === "hello_ok");
      const actions = (hello?.payload as {
        features?: { commandRouting?: { actions?: SyncRemoteCommandDescriptor[] } };
      })?.features?.commandRouting?.actions ?? [];

      // The two direct credential-store writers stay advertised — a phone still
      // feature-detects them — but are host-local, so the gate rejects them
      // (C12-sec). Clients hide the affordance by reading the advertised
      // policy, which is why the descriptor is asserted either way.
      const viewerBlockedActions = new Set<string>([
        "cto.setLinearToken",
        "cto.clearLinearToken",
        // Creating or destroying the lane's display is a host mutation, and
        // takeover posts real CGEvents there: a read-only viewer never gets to
        // make either. A record-backed browser/phone controller may, which is
        // what `controllerAllowed` is for.
        "macDesktop.start",
        "macDesktop.stop",
        "macDesktop.takeControl",
        "macDesktop.returnControl",
        "macDesktop.renewLease",
        "macDesktop.input",
        // Closing a browser tab changes the desktop: the owner's phone only.
        "workTools.closeBrowserTab",
        // So does opening a lane's dev server in a desktop tab.
        "workTools.openBrowserTab",
        // Clicking and typing into a desktop's tab is driving it, not viewing.
        "workTools.sendBrowserTabInput",
        // An open screen keeps a cloud computer awake, which spends the owner's credits.
        "workTools.noteWatching",
        // Lane resolution can import a lane and pull mutates worktrees —
        // both are host state mutations refused to read-only viewers.
        "ai.cursorCloudResolveLane",
        "ai.cursorCloudPullIntoLane",
        "ai.openCloudAgent",
        "ai.stopCloudAgent",
        "ai.archiveCloudAgent",
        "ai.launchCloudAgent",
        // Resuming spends a provider turn, so it is a host mutation a
        // read-only viewer never gets to make.
        "chat.resumeUsageLimitNow",
        "chat.continueUsageLimitOnAlternate",
        // Switching accounts changes which login pays for the next turn.
        "chat.switchAccount",
        // A chain moves the chat to other models and accounts.
        "chat.getFallbackChain",
        "chat.setFallbackChain",
        // A chat's sign-in card runs the machine's own agent sign-in; its
        // status carries the link and device code.
        "ai.cliLoginStart",
        "ai.cliLoginStatus",
        "ai.cliLoginSubmitCode",
        "ai.cliLoginCancel",
        "ai.antigravitySignInStart",
        "ai.antigravitySignInStatus",
        "ai.antigravitySignInComplete",
        "ai.antigravitySignInCancel",
        // A download writes to the machine's tool cache.
        "ai.pinnedToolDownload",
        // Sharing a lane, changing a guest's rights, re-sending an invite and
        // stopping a share are the owner's: a controller, never a viewer.
        "laneShare.create",
        "laneShare.updateRights",
        "laneShare.revoke",
        "laneShare.resendInvite",
        // Making, waking, resizing or deleting a cloud machine spends or
        // deletes: the phone's controller only, never a read-only viewer.
        "cloud.write",
        // Moving a kept ADE Cloud lane here brings its branch and chats and forgets it on ADE Cloud.
        "cloud.restoreKeptLane",
        // An MCP App request runs a tool or reads a resource on the host, so a
        // read-only viewer never sends one.
        "chat.mcpAppRequest",
        // Cursor Cloud writes are controller-only: phone/browser controllers
        // may invoke them, but a desktop viewer must not.
        "ai.createCursorCloudRun",
        "ai.archiveCursorCloudAgent",
        "ai.unarchiveCursorCloudAgent",
        "ai.deleteCursorCloudAgent",
        "ai.cancelCursorCloudRun",
        "ai.cursorCloudFollowUp",
        "ai.cursorCloudResolveLane",
        "ai.cursorCloudPullIntoLane",
        "ai.cursorCloudStopRun",
        // Running a chat's code block runs a command on the host: a person on
        // a phone or browser controller may, a read-only viewer never.
        "work.runShellBlock",
        // Update & restart stops every chat on the machine.
        "machine.updateImpact",
        "machine.updateAndRestart",
        // Turning shared GitHub credentials on/off on this computer is controller-only.
        "github.setAccountCredentialOnComputer",
      ]);
      const controllerAllowedActions = new Set<string>([
        "cloud.restoreKeptLane",
        "github.setAccountCredentialOnComputer",
        "laneShare.create",
        "laneShare.updateRights",
        "laneShare.revoke",
        "laneShare.resendInvite",
        "work.runShellBlock",
        "machine.updateImpact",
        "machine.updateAndRestart",
        "ai.createCursorCloudRun",
        "ai.archiveCursorCloudAgent",
        "ai.unarchiveCursorCloudAgent",
        "ai.deleteCursorCloudAgent",
        "ai.cancelCursorCloudRun",
        "ai.cursorCloudFollowUp",
        "ai.cursorCloudResolveLane",
        "ai.cursorCloudPullIntoLane",
        "ai.cursorCloudStopRun",
        "ai.openCloudAgent",
        "ai.stopCloudAgent",
        "ai.archiveCloudAgent",
        "ai.launchCloudAgent",
        "macDesktop.start",
        "macDesktop.stop",
        "macDesktop.takeControl",
        "macDesktop.returnControl",
        "macDesktop.renewLease",
        "macDesktop.input",
        "workTools.closeBrowserTab",
        "chat.mcpAppRequest",
        // The phone's Chat Info account row moves a chat to another account.
        "chat.switchAccount",
        // The Brain page's fallback chain editor.
        "chat.getFallbackChain",
        "chat.setFallbackChain",
        "cloud.write",
        // The phone's sign-in card.
        "ai.cliLoginStart",
        "ai.cliLoginStatus",
        "ai.cliLoginSubmitCode",
        "ai.cliLoginCancel",
        "ai.antigravitySignInStart",
        "ai.antigravitySignInStatus",
        "ai.antigravitySignInComplete",
        "ai.antigravitySignInCancel",
        // A download writes to the machine's tool cache.
        "ai.pinnedToolDownload",
      ]);

      // Provider-account changes, and a running sign-in's status, are for a
      // controller; the reads stay open to a viewer.
      for (const [method, access] of Object.entries(PROVIDER_ACCOUNT_REMOTE_COMMANDS)) {
        if (access !== "controller") continue;
        viewerBlockedActions.add(`providerAccounts.${method}`);
        controllerAllowedActions.add(`providerAccounts.${method}`);
      }
      // The account's sign-ins (Cloud 4): `status` is a read; every other
      // `providerLogins.*` is the person's own write, for a controller only.
      for (const action of MOBILE_SYNC_OPTIONAL_REMOTE_COMMAND_ACTIONS) {
        if (!action.startsWith("providerLogins.") || action === "providerLogins.status") continue;
        viewerBlockedActions.add(action);
        controllerAllowedActions.add(action);
      }
      // The ADE Cloud iPhone: `status` is a read; the view link, start, stop
      // and a screenshot are the person's own, for a controller only.
      for (const action of MOBILE_SYNC_OPTIONAL_REMOTE_COMMAND_ACTIONS) {
        if (!action.startsWith("cloudPhone.") || action === "cloudPhone.status") continue;
        viewerBlockedActions.add(action);
        controllerAllowedActions.add(action);
      }

      // Every command goes out before any result is awaited: one at a time,
      // each round trip paid a poll interval, seconds across the whole list.
      const sent: Array<{ requestId: string; viewerBlocked: boolean }> = [];
      for (const action of MOBILE_SYNC_OPTIONAL_REMOTE_COMMAND_ACTIONS) {
        // `apple.*` is registered only by a runtime that built a simulator
        // service — which this fixture does not, and a Windows brain never
        // will. `android.*` is the same: only a runtime with an emulator
        // service registers it. Their absence is exactly what feature
        // detection is for, so asserting them here would be asserting the fixture.
        if (action.startsWith("apple.") || action.startsWith("android.")) continue;
        const viewerBlocked = viewerBlockedActions.has(action);
        const controllerAllowed = controllerAllowedActions.has(action);
        // Optional actions answered by the runtime's own stores rather than a
        // project service are registered at runtime scope; the phone sees the
        // scope in the descriptor either way.
        const RUNTIME_SCOPED_OPTIONAL_ACTIONS = new Set([
          "chat.resolveSourceFavicons",
          "account.getMachineInventory",
          // the provider is the account's, so any brain answers the phone's page.
          "cloud.read",
          "cloud.write",
          // An agent's sign-in lands in the machine's home, never a project.
          "ai.cliLoginStart",
          "ai.cliLoginStatus",
          "ai.cliLoginSubmitCode",
          "ai.cliLoginCancel",
          "ai.antigravitySignInStart",
          "ai.antigravitySignInStatus",
          "ai.antigravitySignInComplete",
          "ai.antigravitySignInCancel",
          // ADE's pinned tool copy lives in the machine's cache, not a project.
          "ai.pinnedToolStatus",
          "ai.pinnedToolDownload",
        ]);
        // Provider accounts are machine-wide config homes, never a project's;
        // an update is the machine's.
        const scope = RUNTIME_SCOPED_OPTIONAL_ACTIONS.has(action) || action.startsWith("providerAccounts.") || action.startsWith("providerLogins.") || action.startsWith("machine.")
          ? "runtime"
          : "project";
        // Policy shape varies (lifecycle mutations are additionally queueable);
        // what matters for feature detection is that the action is advertised
        // with an accurate viewerAllowed bit.
        expect(actions).toContainEqual(expect.objectContaining({
          action,
          scope,
          policy: expect.objectContaining({ viewerAllowed: !viewerBlocked }),
        }));
        if (controllerAllowed) {
          expect(actions).toContainEqual(expect.objectContaining({
            action,
            policy: expect.objectContaining({ controllerAllowed: true }),
          }));
        }

        const requestId = `viewer-${action}`;
        peer.ws.send(encodeSyncEnvelope({
          type: "command",
          requestId,
          projectId: "project-1",
          payload: {
            commandId: `command-${action}`,
            projectId: "project-1",
            action,
            args: action === "cto.completeLinearMobileOAuth"
              ? { sessionId: "session-1", code: "code-1", state: "state-1" }
              : action === "cto.setLinearToken"
                ? { token: "lin_api_viewer_must_not_write" }
                : {},
          },
        }));
        sent.push({ requestId, viewerBlocked });
      }

      for (const { requestId, viewerBlocked } of sent) {
        const result = await waitForEnvelope(peer.envelopes, "command_result", requestId);
        const errorCode = (result.payload as { error?: { code?: string } }).error?.code;
        if (viewerBlocked) {
          // Bootstrap hello metadata is caller-controlled and is not enough to
          // grant controller-only cloud writes. Only record-backed paired or
          // account-authenticated mobile/browser peers may invoke them.
          expect(errorCode).toBe("forbidden_command");
        } else {
          // Everything else clears the authorization gate at the same trust
          // level as lanes.create/delete. It may still fail downstream on a
          // service not wired into this host harness, which is fine here — the
          // handler success paths live in syncRemoteCommandService tests.
          expect(errorCode).not.toBe("forbidden_command");
        }
      }
      expect(machineUpdate.updateImpact).not.toHaveBeenCalled();
      expect(machineUpdate.updateAndRestart).not.toHaveBeenCalled();
    } finally {
      peer?.ws.close();
      await host.dispose();
      uninstallMachineUpdate();
      cleanup();
    }
    // A ceiling, not a sleep: ~180 real round trips plus a host start take
    // ~0.3 s here, but outran the 5 s default on a loaded runner.
  }, 30_000);

});

describe("Mac Desktop lease release on socket close", () => {
  it("tells the command service to return the closed connection's lease", async () => {
    const { projectRoot, cleanup } = createTempProjectRoot();
    const base = createHostArgs(projectRoot, []);
    const releaseMacDesktopConnection = vi.fn();
    // The host only ever reads descriptors and executes through this service;
    // the release is the one new call, and it is what a closed tab depends on
    // to give control back before the lease TTL.
    const host = createSyncHostService({
      ...base,
      projectId: "project-1",
      discoveryEnabled: false,
      deviceRegistryService: {
        ...base.deviceRegistryService,
        upsertPeerMetadata: vi.fn(),
      },
      remoteCommandService: {
        getDescriptor: () => null,
        getSupportedActions: () => [],
        getDescriptors: () => [],
        getBudgetMs: () => null,
        execute: vi.fn(),
        releaseMacDesktopConnection,
      },
    } as unknown as Parameters<typeof createSyncHostService>[0]);
    let peer: Awaited<ReturnType<typeof connectPeer>> | null = null;
    try {
      peer = await connectPeer(
        await host.waitUntilListening(),
        host.getBootstrapToken(),
        "close-holds-lease",
      );
      peer.ws.close();
      await waitForValue(
        () => (releaseMacDesktopConnection.mock.calls.length > 0 ? true : null),
        "macDesktop lease release on close",
      );
      expect(releaseMacDesktopConnection).toHaveBeenCalledWith(expect.stringMatching(/^[0-9a-f-]{8,}$/i));
    } finally {
      peer?.ws.close();
      await host.dispose();
      cleanup();
    }
  });
});

describe("initial hydration priority", () => {
  it("keeps historical catch-up for legacy browsers without the invalidation-only capability", () => {
    // Replica semantics, not "jump to the current watermark": the claim is
    // honoured up to what this host recorded delivering to that peer.
    expect(initialSyncHostCursorForPeer({
      peer: {
        deviceType: "browser",
        dbVersion: 7,
        dbVersionBySite: { "site-host": 11 },
        capabilities: [],
      },
      serverDbSiteId: "site-host",
      serverDbVersion: 99,
      hostWatermark: 11,
    })).toBe(11);
    // With no delivery record the same peer replays in full, because a claim
    // below the host's db_version is exactly what a poisoned cursor looks like.
    expect(initialSyncHostCursorForPeer({
      peer: {
        deviceType: "browser",
        dbVersion: 7,
        dbVersionBySite: { "site-host": 11 },
        capabilities: [],
      },
      serverDbSiteId: "site-host",
      serverDbVersion: 99,
    })).toBe(0);
  });

  it("clamps an adopted handoff cursor by the host's own delivery watermark", () => {
    const peer = {
      deviceType: "phone" as const,
      dbVersion: 0,
      dbVersionBySite: { "site-host": 60_210_853 },
      capabilities: ["changesetAck"],
    };
    const resolved: Array<{ claimed: number; resolved: number }> = [];

    // A listener handoff deposits the cursor the previous owner was using —
    // which it seeded from this same poisoned hello, so adoption must not
    // launder it back in.
    expect(adoptedSyncHostCursorForPeer({
      peer,
      serverDbSiteId: "site-host",
      serverDbVersion: 4_120,
      snapshotServerDbSiteId: "site-host",
      snapshotLastKnownServerDbVersion: 60_210_853,
      hostWatermark: 4_090,
      onCursorResolved: (info) => resolved.push({ claimed: info.claimed, resolved: info.resolved }),
    })).toBe(4_090);
    expect(resolved.at(-1)).toEqual({ claimed: 60_210_853, resolved: 4_090 });

    // A deposited cursor below the watermark is still the fresher,
    // host-authored value and wins over a lower claim.
    expect(adoptedSyncHostCursorForPeer({
      peer: { ...peer, dbVersionBySite: { "site-host": 3_000 } },
      serverDbSiteId: "site-host",
      serverDbVersion: 4_120,
      snapshotServerDbSiteId: "site-host",
      snapshotLastKnownServerDbVersion: 4_000,
      hostWatermark: 4_090,
    })).toBe(4_000);

    // Without a delivery record there is nothing to clamp against: the
    // deposited cursor came from this process, so it is all the host has.
    expect(adoptedSyncHostCursorForPeer({
      peer,
      serverDbSiteId: "site-host",
      serverDbVersion: 4_120,
      snapshotServerDbSiteId: "site-host",
      snapshotLastKnownServerDbVersion: 3_000,
    })).toBe(3_000);
  });

  it("preserves an invalidation browser's same-DB handoff cursor but resets for a new DB", () => {
    const peer = {
      deviceType: "browser" as const,
      dbVersion: 0,
      dbVersionBySite: { "site-host": 4 },
      capabilities: [SYNC_INVALIDATION_ONLY_V1_CAPABILITY],
    };

    expect(adoptedSyncHostCursorForPeer({
      peer,
      serverDbSiteId: "site-host",
      serverDbVersion: 9,
      snapshotServerDbSiteId: "site-host",
      snapshotLastKnownServerDbVersion: 6,
    })).toBe(6);
    expect(adoptedSyncHostCursorForPeer({
      peer,
      serverDbSiteId: "site-new",
      serverDbVersion: 9,
      snapshotServerDbSiteId: "site-host",
      snapshotLastKnownServerDbVersion: 6,
    })).toBe(9);
    expect(adoptedSyncHostCursorForPeer({
      peer,
      serverDbSiteId: "site-host",
      serverDbVersion: 9,
      snapshotServerDbSiteId: "site-host",
      snapshotLastKnownServerDbVersion: 12,
    })).toBe(9);
  });

  it("admits a queued chat subscription before a replica peer's initial catch-up", async () => {
    const { projectRoot, cleanup } = createTempProjectRoot();
    const exportChangesSince = vi.fn(() => [makeChange(1, 0)]);
    const base = createHostArgs(projectRoot, []);
    const host = createSyncHostService({
      ...base,
      projectId: "project-1",
      discoveryEnabled: false,
      pollIntervalMs: 60_000,
      db: {
        sync: {
          getSiteId: () => "site-host-queued-subscribe",
          getDbVersion: () => 1,
          exportChangesSince,
          applyChanges: () => ({ appliedCount: 0 }),
          discardUnpublishedChangesForTables: () => {},
        },
      },
    } as unknown as Parameters<typeof createSyncHostService>[0]);
    let client: WebSocket | null = null;

    try {
      const port = await host.waitUntilListening();
      client = new WebSocket(`ws://127.0.0.1:${port}`);
      const { envelopes } = trackClientEnvelopes(client);
      await new Promise<void>((resolve, reject) => {
        client!.once("open", resolve);
        client!.once("error", reject);
      });
      client.send(encodeSyncEnvelope({
        type: "hello",
        requestId: "phone-hello",
        payload: {
          peer: {
            deviceId: "phone-initial-hydration",
            deviceName: "Phone",
            platform: "iOS",
            deviceType: "phone",
            siteId: "phone-initial-hydration-site",
            dbVersion: 0,
          },
          auth: { kind: "bootstrap", token: host.getBootstrapToken() },
        },
      }));
      client.send(encodeSyncEnvelope({
        type: "chat_subscribe",
        requestId: "phone-chat-subscribe",
        projectId: "project-1",
        payload: { sessionId: "selected-chat" },
      }));

      await waitForEnvelope(envelopes, "chat_subscribe", "phone-chat-subscribe");
      expect(exportChangesSince).not.toHaveBeenCalled();
    } finally {
      try {
        client?.close();
      } catch {
        // ignore
      }
      await host.dispose();
      cleanup();
    }
  });

  it("serves other peers while one foreground queue is slow, then admits a bounded batch", async () => {
    const { projectRoot, cleanup } = createTempProjectRoot();
    const state = {
      dbVersion: 0,
      changes: Array.from({ length: 200 }, (_, index) => makeChange(index + 1, index)),
    };
    const exportChangesSince = vi.fn(
      (fromDbVersion: number, options?: { maxRows?: number; throughDbVersion?: number }) =>
        state.changes
          .filter((change) => Number(change.db_version) > fromDbVersion)
          .filter((change) => Number(change.db_version) <= (options?.throughDbVersion ?? Number.MAX_SAFE_INTEGER))
          .slice(0, options?.maxRows ?? state.changes.length),
    );
    let releaseSummary!: (summary: { status: string }) => void;
    const summaryGate = new Promise<{ status: string }>((resolve) => {
      releaseSummary = resolve;
    });
    const getSessionSummary = vi.fn((sessionId: string) =>
      sessionId === "slow-chat" ? summaryGate : Promise.resolve(null)
    );
    const logger = createDiscoveryLogger();
    const base = createHostArgs(projectRoot, []);
    const host = createSyncHostService({
      ...base,
      logger,
      projectId: "project-1",
      discoveryEnabled: false,
      pollIntervalMs: 25,
      db: {
        sync: {
          getSiteId: () => "site-host-peer-fairness",
          getDbVersion: () => state.dbVersion,
          exportChangesSince,
          applyChanges: () => ({ appliedCount: 0 }),
          discardUnpublishedChangesForTables: () => {},
        },
      },
      agentChatService: {
        subscribeToEvents: vi.fn().mockReturnValue(() => {}),
        getChatEventHistory: vi.fn(() => ({
          sessionId: "slow-chat",
          events: [],
          truncated: false,
          transcriptTruncated: false,
          windowTruncated: false,
          sessionFound: true,
        })),
        getSessionSummary,
      },
      deviceRegistryService: {
        ...base.deviceRegistryService,
        upsertPeerMetadata: vi.fn(),
      },
    } as unknown as Parameters<typeof createSyncHostService>[0]);
    let slowPeer: Awaited<ReturnType<typeof connectPeer>> | null = null;
    let fastPeer: Awaited<ReturnType<typeof connectPeer>> | null = null;
    let dateNowSpy: { mockRestore(): void } | null = null;

    try {
      const port = await host.waitUntilListening();
      slowPeer = await connectPeer(port, host.getBootstrapToken(), "slow-foreground-peer", {
        platform: "macOS",
        deviceType: "browser",
        capabilities: [
          SYNC_INVALIDATION_ONLY_V1_CAPABILITY,
          SYNC_COMPACT_INVALIDATION_V1_CAPABILITY,
          "changesetAck",
        ],
      });
      fastPeer = await connectPeer(port, host.getBootstrapToken(), "independent-peer", {
        platform: "macOS",
        deviceType: "browser",
        capabilities: [
          SYNC_INVALIDATION_ONLY_V1_CAPABILITY,
          SYNC_COMPACT_INVALIDATION_V1_CAPABILITY,
          "changesetAck",
        ],
      });
      const baseNowMs = Date.now();
      let clockOffsetMs = 0;
      dateNowSpy = vi.spyOn(Date, "now").mockImplementation(() => baseNowMs + clockOffsetMs);

      slowPeer.ws.send(encodeSyncEnvelope({
        type: "chat_subscribe",
        requestId: "slow-chat-subscribe",
        projectId: "project-1",
        payload: { sessionId: "slow-chat" },
      }));
      await waitForValue(() => getSessionSummary.mock.calls[0], "slow foreground handler");
      state.dbVersion = 200;

      await waitForValue(
        () => logger.debug.mock.calls.find(([event, fields]) =>
          event === "sync_host.changeset_priority_deferral_started"
          && fields?.peerDeviceId === "slow-foreground-peer"
        ),
        "per-peer foreground deferral",
      );
      const independentBatch = await waitForValue(
        () => fastPeer?.envelopes.find((envelope) => envelope.type === "invalidation_batch"),
        "independent peer invalidation",
      );
      expect(independentBatch.payload as SyncInvalidationBatchPayload).toEqual({
        fromDbVersion: 0,
        toDbVersion: 200,
        tables: ["kv"],
        fullRefresh: false,
      });
      expect(slowPeer.envelopes.some((envelope) =>
        envelope.type === "changeset_batch" || envelope.type === "invalidation_batch"
      )).toBe(false);
      expect(getSessionSummary).toHaveBeenCalledWith("slow-chat");

      clockOffsetMs += SYNC_HOST_PRIORITY_MAX_CHANGESET_DEFER_MS + 25;
      const boundedSlowBatch = await waitForValue(
        () => slowPeer?.envelopes.find((envelope) => envelope.type === "invalidation_batch"),
        "bounded slow-peer invalidation",
      );
      expect(boundedSlowBatch.payload as SyncInvalidationBatchPayload).toEqual({
        fromDbVersion: 0,
        toDbVersion: 64,
        tables: ["kv"],
        fullRefresh: false,
      });
      expect(logger.debug).toHaveBeenCalledWith(
        "sync_host.changeset_priority_deferral_ended",
        expect.objectContaining({
          peerDeviceId: "slow-foreground-peer",
          reason: "batch_admitted",
        }),
      );
      expect(slowPeer.envelopes.some((envelope) => envelope.type === "chat_subscribe")).toBe(false);

      releaseSummary({ status: "idle" });
      await waitForEnvelope(slowPeer.envelopes, "chat_subscribe", "slow-chat-subscribe");
    } finally {
      releaseSummary({ status: "idle" });
      dateNowSpy?.mockRestore();
      slowPeer?.ws.close();
      fastPeer?.ws.close();
      await host.dispose();
      cleanup();
    }
  });

  it("keeps an independent replica delivering and retrying while another peer's transcript read is stalled", async () => {
    const { projectRoot, cleanup } = createTempProjectRoot();
    const transcriptPath = path.join(projectRoot, "transcripts", "stalled-chat.chat.jsonl");
    fs.mkdirSync(path.dirname(transcriptPath), { recursive: true });
    fs.writeFileSync(transcriptPath, "", "utf8");
    const session = {
      id: "stalled-chat",
      laneId: "lane-1",
      transcriptPath,
      status: "running",
      runtimeState: "running",
      lastOutputPreview: "",
    };
    const state = { dbVersion: 0, changes: [] as CrsqlChangeRow[] };
    const logger = createDiscoveryLogger();
    const base = createHostArgs(projectRoot, []);
    const host = createSyncHostService({
      ...base,
      logger,
      projectId: "project-1",
      discoveryEnabled: false,
      pollIntervalMs: 100,
      db: {
        sync: {
          getSiteId: () => "site-host-transcript-fairness",
          getDbVersion: () => state.dbVersion,
          exportChangesSince: (fromDbVersion: number) =>
            state.changes.filter((change) => Number(change.db_version) > fromDbVersion),
          applyChanges: () => ({ appliedCount: 0 }),
          discardUnpublishedChangesForTables: () => {},
        },
      },
      sessionService: {
        list: () => [session],
        get: (id: string) => id === session.id ? session : null,
        readTranscriptTail: async () => "",
      },
      agentChatService: {
        subscribeToEvents: vi.fn().mockReturnValue(() => {}),
        getChatEventHistory: vi.fn().mockReturnValue({
          sessionId: session.id,
          events: [],
          truncated: false,
          transcriptTruncated: false,
          windowTruncated: false,
          sessionFound: true,
        }),
        getSessionSummary: vi.fn().mockResolvedValue({ status: "active" }),
      },
      deviceRegistryService: {
        ...base.deviceRegistryService,
        upsertPeerMetadata: vi.fn(),
      },
    } as unknown as Parameters<typeof createSyncHostService>[0]);
    let stalledPeer: Awaited<ReturnType<typeof connectPeer>> | null = null;
    let replicaPeer: Awaited<ReturnType<typeof connectPeer>> | null = null;
    let openSpy: { mockRestore(): void } | null = null;
    let dateNowSpy: { mockRestore(): void } | null = null;
    let releaseTranscriptRead = () => {};

    try {
      const port = await host.waitUntilListening();
      stalledPeer = await connectPeer(port, host.getBootstrapToken(), "stalled-chat-peer", {
        capabilities: ["changesetAck"],
      });
      replicaPeer = await connectPeer(port, host.getBootstrapToken(), "independent-replica-peer", {
        capabilities: ["changesetAck"],
      });
      stalledPeer.ws.send(encodeSyncEnvelope({
        type: "chat_subscribe",
        requestId: "stalled-chat-subscribe",
        projectId: "project-1",
        payload: { sessionId: session.id },
      }));
      await waitForEnvelope(stalledPeer.envelopes, "chat_subscribe", "stalled-chat-subscribe");

      const realOpen = fs.promises.open.bind(fs.promises);
      let markTranscriptReadStarted = () => {};
      const transcriptReadStarted = new Promise<void>((resolve) => {
        markTranscriptReadStarted = resolve;
      });
      const transcriptReadGate = new Promise<void>((resolve) => {
        releaseTranscriptRead = resolve;
      });
      let shouldStallTranscriptRead = true;
      openSpy = vi.spyOn(fs.promises, "open").mockImplementation((async (
        ...openArgs: Parameters<typeof fs.promises.open>
      ) => {
        if (String(openArgs[0]) === transcriptPath && shouldStallTranscriptRead) {
          shouldStallTranscriptRead = false;
          markTranscriptReadStarted();
          await transcriptReadGate;
        }
        return realOpen(...openArgs);
      }) as typeof fs.promises.open);

      const realDateNow = Date.now.bind(Date);
      let clockOffsetMs = 0;
      dateNowSpy = vi.spyOn(Date, "now").mockImplementation(() => realDateNow() + clockOffsetMs);
      const chatEvent: AgentChatEventEnvelope = {
        sessionId: session.id,
        timestamp: "2026-07-22T10:00:00.000Z",
        sequence: 1,
        event: { type: "text", text: "chat must lead its own catch-up" },
      };
      fs.appendFileSync(transcriptPath, `${JSON.stringify(chatEvent)}\n`, "utf8");
      state.dbVersion = 1;
      state.changes.push(makeChange(1, 0));
      const stalledEnvelopeStart = stalledPeer.envelopes.length;

      await transcriptReadStarted;
      const firstReplicaBatch = await waitForValue(
        () => replicaPeer?.envelopes.find((entry) => entry.type === "changeset_batch"),
        "independent replica changeset while transcript is stalled",
      );
      expect(stalledPeer.envelopes.slice(stalledEnvelopeStart).some((entry) =>
        entry.type === "changeset_batch" || entry.type === "chat_event"
      )).toBe(false);

      const firstPayload = firstReplicaBatch.payload as SyncChangesetBatchPayload;
      replicaPeer.ws.send(encodeSyncEnvelope({
        type: "changeset_ack",
        requestId: firstPayload.batchId,
        projectId: "project-1",
        payload: {
          batchId: firstPayload.batchId,
          fromDbVersion: firstPayload.fromDbVersion,
          toDbVersion: firstPayload.toDbVersion,
          appliedDbVersion: firstPayload.fromDbVersion,
          appliedCount: 0,
          ok: false,
          error: { code: "apply_failed", message: "retry deterministically" },
        } satisfies SyncChangesetAckPayload,
      }));
      await waitForValue(
        () => logger.warn.mock.calls.find(([event, fields]) =>
          event === "sync_host.changeset_ack_failed"
          && fields?.peerDeviceId === "independent-replica-peer"
        ),
        "independent replica retry scheduling",
      );
      clockOffsetMs += 60_000;
      await waitForValue(
        () => replicaPeer?.envelopes.filter((entry) =>
          entry.type === "changeset_batch"
          && (entry.payload as SyncChangesetBatchPayload).batchId === firstPayload.batchId
        ).length === 2 ? true : null,
        "independent replica retry while transcript remains stalled",
      );

      releaseTranscriptRead();
      const stalledChatEvent = await waitForValue(
        () => stalledPeer?.envelopes.slice(stalledEnvelopeStart).find((entry) => entry.type === "chat_event"),
        "stalled peer chat event after read release",
      );
      const stalledBatch = await waitForValue(
        () => stalledPeer?.envelopes.slice(stalledEnvelopeStart).find((entry) => entry.type === "changeset_batch"),
        "stalled peer changeset after chat",
      );
      expect(stalledChatEvent.payload).toMatchObject({
        sessionId: session.id,
        event: { type: "text", text: "chat must lead its own catch-up" },
      });
      expect(stalledPeer.envelopes.indexOf(stalledChatEvent)).toBeLessThan(
        stalledPeer.envelopes.indexOf(stalledBatch),
      );
    } finally {
      releaseTranscriptRead();
      openSpy?.mockRestore();
      dateNowSpy?.mockRestore();
      stalledPeer?.ws.close();
      replicaPeer?.ws.close();
      await host.dispose();
      cleanup();
    }
  });

  it("folds replay deltas only for peers that declared the capability", async () => {
    // The unit tests pin the fold itself; this pins the wiring — that the gate
    // actually gates, and that a client without the capability still receives
    // every individual delta.
    const { projectRoot, cleanup } = createTempProjectRoot();
    const transcriptPath = path.join(projectRoot, "transcripts", "folded-chat.chat.jsonl");
    fs.mkdirSync(path.dirname(transcriptPath), { recursive: true });
    const deltas = ["Because the", " comparison", " is visual"].map((text, index) => ({
      sessionId: "folded-chat",
      timestamp: `2026-08-09T04:50:5${index}.000Z`,
      sequence: index + 1,
      event: { type: "text", text, messageId: "msg_fold", itemId: "msg_fold", turnId: "turn_fold" },
    })) as unknown as AgentChatEventEnvelope[];
    fs.writeFileSync(transcriptPath, `${deltas.map((e) => JSON.stringify(e)).join("\n")}\n`, "utf8");

    const base = createHostArgs(projectRoot, []);
    const host = createSyncHostService({
      ...base,
      projectId: "project-1",
      discoveryEnabled: false,
      pollIntervalMs: 100,
      db: {
        sync: {
          getSiteId: () => "site-folded-replay",
          getDbVersion: () => 0,
          exportChangesSince: () => [],
          applyChanges: () => ({ appliedCount: 0 }),
          discardUnpublishedChangesForTables: () => {},
        },
      },
      sessionService: {
        list: () => [],
        get: (sessionId: string) => sessionId === "folded-chat"
          ? { id: sessionId, transcriptPath, status: "running" }
          : null,
        readTranscriptTail: async () => "",
      },
      agentChatService: {
        subscribeToEvents: vi.fn().mockReturnValue(() => {}),
        getChatEventHistory: vi.fn(() => ({
          sessionId: "folded-chat",
          events: deltas,
          truncated: false,
          transcriptTruncated: false,
          windowTruncated: false,
          sessionFound: true,
        })),
        getSessionSummary: vi.fn(() => Promise.resolve({ status: "idle" })),
      },
    } as unknown as Parameters<typeof createSyncHostService>[0]);

    const clients: WebSocket[] = [];
    const openClient = async (
      port: number,
      deviceId: string,
      capabilities: string[],
      requestId: string,
    ) => {
      const ws = new WebSocket(`ws://127.0.0.1:${port}`);
      clients.push(ws);
      const tracked = trackClientEnvelopes(ws);
      await new Promise<void>((resolve, reject) => {
        ws.once("open", () => resolve());
        ws.once("error", reject);
      });
      ws.send(encodeSyncEnvelope({
        type: "hello",
        requestId: `${deviceId}-hello`,
        payload: {
          peer: {
            deviceId,
            deviceName: deviceId,
            platform: "macOS",
            deviceType: "browser",
            siteId: `${deviceId}-site`,
            dbVersion: 0,
            capabilities,
          },
          auth: { kind: "bootstrap", token: host.getBootstrapToken() },
        },
      }));
      ws.send(encodeSyncEnvelope({
        type: "chat_subscribe",
        requestId,
        projectId: "project-1",
        payload: { sessionId: "folded-chat" },
      }));
      return tracked;
    };

    try {
      const port = await host.waitUntilListening();
      const folding = await openClient(port, "peer-folding", ["foldedReplay"], "folding-subscribe");
      const legacy = await openClient(port, "peer-legacy", [], "legacy-subscribe");

      const foldedSnapshot = await waitForEnvelope(folding.envelopes, "chat_subscribe", "folding-subscribe");
      const legacySnapshot = await waitForEnvelope(legacy.envelopes, "chat_subscribe", "legacy-subscribe");
      const foldedEvents = (foldedSnapshot.payload as { events: AgentChatEventEnvelope[] }).events;
      const legacyEvents = (legacySnapshot.payload as { events: AgentChatEventEnvelope[] }).events;

      expect(legacyEvents).toHaveLength(3);
      expect(foldedEvents).toHaveLength(1);
      expect((foldedEvents[0]!.event as unknown as { text: string }).text)
        .toBe("Because the comparison is visual");
      // The folded run carries the LAST delta's sequence, so a consumer cannot
      // watermark inside it.
      expect(foldedEvents[0]!.sequence).toBe(3);
      // And it is exactly what the ungated peer derives by concatenating.
      expect(legacyEvents.map((e) => (e.event as unknown as { text: string }).text).join(""))
        .toBe((foldedEvents[0]!.event as unknown as { text: string }).text);
    } finally {
      for (const ws of clients) {
        try { ws.close(); } catch { /* ignore */ }
      }
      await host.dispose();
      cleanup();
    }
  });

  it("tells a subscriber when the chat service has no such chat", async () => {
    // A chat deleted with its lane used to answer with a plain empty snapshot,
    // and the phone showed a working chat with no messages (ADE.ChatEmptyThread).
    const { projectRoot, cleanup } = createTempProjectRoot();
    const base = createHostArgs(projectRoot, []);
    const getChatEventHistory = vi.fn(async (sessionId: string) => ({
      sessionId,
      events: [],
      truncated: false,
      transcriptTruncated: false,
      windowTruncated: false,
      sessionFound: sessionId === "live-chat",
    }));
    const host = createSyncHostService({
      ...base,
      projectId: "project-1",
      discoveryEnabled: false,
      pollIntervalMs: 100,
      db: {
        sync: {
          getSiteId: () => "site-deleted-chat",
          getDbVersion: () => 0,
          exportChangesSince: () => [],
          applyChanges: () => ({ appliedCount: 0 }),
          discardUnpublishedChangesForTables: () => {},
        },
      },
      deviceRegistryService: {
        ...base.deviceRegistryService,
        upsertPeerMetadata: vi.fn(),
      },
      sessionService: {
        list: () => [],
        get: (sessionId: string) => sessionId === "live-chat"
          ? { id: sessionId, transcriptPath: path.join(projectRoot, "transcripts", "live-chat.chat.jsonl"), status: "running" }
          : null,
        readTranscriptTail: async () => "",
      },
      agentChatService: {
        subscribeToEvents: vi.fn().mockReturnValue(() => {}),
        getChatEventHistory,
        getSessionSummary: vi.fn(async () => null),
      },
    } as unknown as Parameters<typeof createSyncHostService>[0]);
    let peer: Awaited<ReturnType<typeof connectPeer>> | null = null;

    try {
      const port = await host.waitUntilListening();
      peer = await connectPeer(port, host.getBootstrapToken(), "ios-deleted-chat");
      for (const sessionId of ["deleted-chat", "live-chat"]) {
        peer.ws.send(encodeSyncEnvelope({
          type: "chat_subscribe",
          requestId: `${sessionId}-subscribe`,
          projectId: "project-1",
          // A warm phone resumes by sequence; the host has no log for a
          // deleted chat, so it answers with a gap snapshot.
          payload: { sessionId, chatLogV2: true, sinceSequence: 1_011, generation: 1 },
        }));
      }
      const deleted = await waitForEnvelope(peer.envelopes, "chat_subscribe", "deleted-chat-subscribe");
      const live = await waitForEnvelope(peer.envelopes, "chat_subscribe", "live-chat-subscribe");

      expect(deleted.payload).toMatchObject({ sessionId: "deleted-chat", events: [], gap: true, sessionFound: false });
      expect(live.payload).toMatchObject({ sessionId: "live-chat", events: [] });
      expect(live.payload).not.toHaveProperty("sessionFound");
    } finally {
      peer?.ws.close();
      await host.dispose();
      cleanup();
    }
  });

  it("hydrates the selected browser chat without replaying historical CRDT rows", async () => {
    const { projectRoot, cleanup } = createTempProjectRoot();
    const transcriptPath = path.join(projectRoot, "transcripts", "selected-chat.chat.jsonl");
    fs.mkdirSync(path.dirname(transcriptPath), { recursive: true });
    const event: AgentChatEventEnvelope = {
      sessionId: "selected-chat",
      timestamp: "2026-07-22T04:50:55.000Z",
      sequence: 1,
      event: { type: "text", text: "selected transcript" },
    };
    fs.writeFileSync(transcriptPath, `${JSON.stringify(event)}\n`, "utf8");

    const state = {
      dbVersion: 1,
      changes: [makeChange(1, 0)],
    };
    const exportChangesSince = vi.fn(
      (fromDbVersion: number, options?: { maxRows?: number; throughDbVersion?: number }) =>
        state.changes
          .filter((change) => Number(change.db_version) > fromDbVersion)
          .filter((change) => Number(change.db_version) <= (options?.throughDbVersion ?? Number.MAX_SAFE_INTEGER))
          .slice(0, options?.maxRows ?? state.changes.length),
    );
    const getChatEventHistory = vi.fn(() => ({
      sessionId: "selected-chat",
      events: [event],
      truncated: false,
      transcriptTruncated: false,
      windowTruncated: false,
      sessionFound: true,
    }));
    let releaseSummary!: (summary: { status: string }) => void;
    const summaryGate = new Promise<{ status: string }>((resolve) => {
      releaseSummary = resolve;
    });
    const base = createHostArgs(projectRoot, []);
    const host = createSyncHostService({
      ...base,
      projectId: "project-1",
      discoveryEnabled: false,
      pollIntervalMs: 100,
      db: {
        sync: {
          getSiteId: () => "site-host-initial-hydration",
          getDbVersion: () => state.dbVersion,
          exportChangesSince,
          applyChanges: () => ({ appliedCount: 0 }),
          discardUnpublishedChangesForTables: () => {},
        },
      },
      sessionService: {
        list: () => [],
        get: (sessionId: string) => sessionId === "selected-chat"
          ? { id: sessionId, transcriptPath, status: "running" }
          : null,
        readTranscriptTail: async () => "",
      },
      agentChatService: {
        subscribeToEvents: vi.fn().mockReturnValue(() => {}),
        getChatEventHistory,
        getSessionSummary: vi.fn(() => summaryGate),
      },
    } as unknown as Parameters<typeof createSyncHostService>[0]);
    let client: WebSocket | null = null;

    try {
      const port = await host.waitUntilListening();
      client = new WebSocket(`ws://127.0.0.1:${port}`);
      const { envelopes } = trackClientEnvelopes(client);
      await new Promise<void>((resolve, reject) => {
        client!.once("open", resolve);
        client!.once("error", reject);
      });

      // Browsers send their selected-chat subscription as soon as hello_ok
      // arrives. Queue both frames here to make the host ordering contract
      // deterministic: foreground hydration must beat the initial backlog.
      client.send(encodeSyncEnvelope({
        type: "hello",
        requestId: "browser-hello",
        payload: {
          peer: {
            deviceId: "browser-initial-hydration",
            deviceName: "Browser",
            platform: "macOS",
            deviceType: "browser",
            siteId: "browser-initial-hydration-site",
            dbVersion: 0,
            capabilities: [
              SYNC_INVALIDATION_ONLY_V1_CAPABILITY,
              SYNC_COMPACT_INVALIDATION_V1_CAPABILITY,
            ],
          },
          auth: { kind: "bootstrap", token: host.getBootstrapToken() },
        },
      }));
      client.send(encodeSyncEnvelope({
        type: "chat_subscribe",
        requestId: "selected-chat-subscribe",
        projectId: "project-1",
        payload: { sessionId: "selected-chat", maxBytes: 64 * 1024 },
      }));

      await waitForValue(
        () => getChatEventHistory.mock.calls[0],
        "selected chat history read",
      );
      await new Promise((resolve) => setTimeout(resolve, 250));
      expect(exportChangesSince).not.toHaveBeenCalled();
      releaseSummary({ status: "idle" });

      const snapshot = await waitForEnvelope(
        envelopes,
        "chat_subscribe",
        "selected-chat-subscribe",
      );
      expect(snapshot.payload).toMatchObject({
        sessionId: "selected-chat",
        events: [event],
        turnActive: false,
      });
      expect(getChatEventHistory).toHaveBeenCalledTimes(1);
      expect(envelopes.some((envelope) => envelope.type === "changeset_batch")).toBe(false);

      // A browser is invalidation-only: historical rows are skipped, while a
      // mutation committed after hello produces a compact live signal even
      // when the source row itself is larger than the Relay peer budget.
      state.dbVersion = 2;
      const oversizedValue = "x".repeat(PEER_BACKPRESSURE_BYTES + 1);
      state.changes.push({
        ...makeChange(2, 1, oversizedValue),
        table: "operations",
      });
      const liveInvalidation = await waitForValue(
        () => envelopes.find((envelope) => envelope.type === "invalidation_batch"),
        "post-connect browser invalidation",
      );
      expect(exportChangesSince).toHaveBeenCalledWith(
        1,
        expect.objectContaining({ throughDbVersion: 2 }),
      );
      const invalidationPayload = liveInvalidation.payload as SyncInvalidationBatchPayload;
      expect(invalidationPayload).toEqual({
        fromDbVersion: 1,
        toDbVersion: 2,
        tables: ["operations"],
        fullRefresh: false,
      });
      expect(envelopes.some((envelope) => envelope.type === "changeset_batch")).toBe(false);
      expect(Buffer.byteLength(encodeSyncEnvelope({
        type: "invalidation_batch",
        payload: invalidationPayload,
        compressionThresholdBytes: Number.MAX_SAFE_INTEGER,
      }), "utf8")).toBeLessThanOrEqual(SYNC_INVALIDATION_BATCH_MAX_ENVELOPE_BYTES);
    } finally {
      try {
        client?.close();
      } catch {
        // ignore
      }
      await host.dispose();
      cleanup();
    }
  });

  it("keeps older invalidation-only browsers on changeset hints", async () => {
    const { projectRoot, cleanup } = createTempProjectRoot();
    const state = {
      dbVersion: 0,
      changes: [] as CrsqlChangeRow[],
    };
    const base = createHostArgs(projectRoot, []);
    const host = createSyncHostService({
      ...base,
      projectId: "project-1",
      discoveryEnabled: false,
      pollIntervalMs: 25,
      db: {
        sync: {
          getSiteId: () => "site-host-legacy-browser",
          getDbVersion: () => state.dbVersion,
          exportChangesSince: (fromDbVersion: number) =>
            state.changes.filter((change) => Number(change.db_version) > fromDbVersion),
          applyChanges: () => ({ appliedCount: 0 }),
          discardUnpublishedChangesForTables: () => {},
        },
      },
      deviceRegistryService: {
        ...base.deviceRegistryService,
        upsertPeerMetadata: vi.fn(),
      },
    } as unknown as Parameters<typeof createSyncHostService>[0]);
    let browser: WebSocket | null = null;
    let envelopes: ParsedSyncEnvelope[] = [];

    try {
      const port = await host.waitUntilListening();
      browser = new WebSocket(`ws://127.0.0.1:${port}`);
      ({ envelopes } = trackClientEnvelopes(browser));
      await new Promise<void>((resolve, reject) => {
        browser!.once("open", resolve);
        browser!.once("error", reject);
      });
      browser.send(encodeSyncEnvelope({
        type: "hello",
        requestId: "legacy-browser-hello",
        payload: {
          peer: {
            deviceId: "legacy-invalidation-browser",
            deviceName: "Legacy Browser",
            platform: "macOS",
            deviceType: "browser",
            siteId: "legacy-invalidation-browser-site",
            dbVersion: 0,
            capabilities: [SYNC_INVALIDATION_ONLY_V1_CAPABILITY],
          },
          auth: { kind: "bootstrap", token: host.getBootstrapToken() },
        },
      }));
      const helloOkEnvelope = await waitForEnvelope(envelopes, "hello_ok", "legacy-browser-hello");
      expect((helloOkEnvelope.payload as { features?: Record<string, unknown> }).features)
        .not.toHaveProperty("compactInvalidationV1");
      expect(envelopes.some((envelope) =>
        envelope.type === "changeset_batch" || envelope.type === "invalidation_batch"
      )).toBe(false);

      state.dbVersion = 1;
      state.changes.push(makeChange(1, 0));
      const legacyBatch = await waitForValue(
        () => envelopes.find((envelope) => envelope.type === "changeset_batch"),
        "legacy browser changeset hint",
      );
      expect((legacyBatch.payload as SyncChangesetBatchPayload).changes).toEqual([
        expect.objectContaining({ db_version: 1, table: "kv" }),
      ]);
      expect(envelopes.some((envelope) => envelope.type === "invalidation_batch")).toBe(false);
    } finally {
      browser?.close();
      await host.dispose();
      cleanup();
    }
  });
});

describe("outbound changeset ack retries", () => {
  beforeEach(() => {
    publishMock.mockReset();
    spawnMock.mockReset();
    bonjourDestroyMock.mockReset();
    bonjourConstructorMock.mockReset();
    spawnMock.mockImplementation(() => ({ kill: vi.fn(), once: vi.fn(), unref: vi.fn() }));
  });

  function createAckRetryHost(projectRoot: string) {
    const base = createHostArgs(projectRoot, []);
    const changes = [makeChange(1, 0)];
    return createSyncHostService({
      ...base,
      pollIntervalMs: 25,
      projectId: "project-1",
      db: {
        sync: {
          getSiteId: () => "site-host-ack",
          getDbVersion: () => 1,
          exportChangesSince: (fromDbVersion: number) =>
            changes.filter((change) => Number(change.db_version) > fromDbVersion),
          applyChanges: () => ({ appliedCount: 0 }),
          discardUnpublishedChangesForTables: () => {},
        },
      },
      deviceRegistryService: {
        ...base.deviceRegistryService,
        upsertPeerMetadata: vi.fn(),
      },
    } as unknown as Parameters<typeof createSyncHostService>[0]);
  }

  function createControlledChangesetHost(
    projectRoot: string,
    state: { dbVersion: number; changes: CrsqlChangeRow[] },
    logger = createDiscoveryLogger(),
    options: { pollIntervalMs?: number } = {},
  ) {
    const base = createHostArgs(projectRoot, []);
    const exportChangesSince = vi.fn(
      (fromDbVersion: number, options?: {
        maxRows?: number;
        throughDbVersion?: number;
        excludeTables?: readonly string[];
        rejectOversizedVersionGroup?: boolean;
      }) =>
        state.changes
          .filter((change) => Number(change.db_version) > fromDbVersion)
          .filter((change) => Number(change.db_version) <= (options?.throughDbVersion ?? Number.MAX_SAFE_INTEGER))
          .filter((change) => !options?.excludeTables?.includes(change.table))
          .slice(0, options?.maxRows ?? state.changes.length),
    );
    const host = createSyncHostService({
      ...base,
      logger,
      pollIntervalMs: options.pollIntervalMs ?? 25,
      projectId: "project-1",
      db: {
        sync: {
          getSiteId: () => "site-host-controlled",
          getDbVersion: () => state.dbVersion,
          exportChangesSince,
          applyChanges: () => ({ appliedCount: 0 }),
          discardUnpublishedChangesForTables: () => {},
        },
      },
      deviceRegistryService: {
        ...base.deviceRegistryService,
        upsertPeerMetadata: vi.fn(),
      },
    } as unknown as Parameters<typeof createSyncHostService>[0]);
    return { host, logger, exportChangesSince };
  }

  /** The host's clock: real time plus an offset the test moves forward. */
  function createHostClock() {
    const realDateNow = Date.now.bind(Date);
    let offsetMs = 0;
    const spy = vi.spyOn(Date, "now").mockImplementation(() => realDateNow() + offsetMs);
    return {
      advance(ms: number) { offsetMs += ms; },
      restore() { spy.mockRestore(); },
    };
  }

  function ackChangeset(peer: { ws: WebSocket }, batch: SyncChangesetBatchPayload): void {
    peer.ws.send(encodeSyncEnvelope({
      type: "changeset_ack",
      requestId: batch.batchId,
      payload: {
        batchId: batch.batchId,
        fromDbVersion: batch.fromDbVersion,
        toDbVersion: batch.toDbVersion,
        appliedDbVersion: batch.toDbVersion,
        appliedCount: batch.changes.length,
        ok: true,
      } satisfies SyncChangesetAckPayload,
    }));
  }

  /**
   * A phone's first screen. Its first batch goes out right after hello as an
   * ordinary batch, even while a compact reseed builds (it carries the rows
   * the first screen waits for), and catch-up then waits out the first
   * seconds after hello. Acks that batch, moves the clock past that window
   * (3 s, at most 8 s while a first chat page is on the wire) and returns it.
   */
  async function finishPhoneFirstScreen(
    peer: { ws: WebSocket; envelopes: Array<{ type: string; payload?: unknown }> },
    clock: { advance(ms: number): void },
  ): Promise<SyncChangesetBatchPayload> {
    const envelope = await waitForValue(
      () => peer.envelopes.find((candidate) => candidate.type === "changeset_batch"),
      "phone first batch",
    );
    const first = envelope.payload as SyncChangesetBatchPayload;
    expect(first.reason).toBe("broadcast");
    ackChangeset(peer, first);
    clock.advance(8_000);
    return first;
  }

  it("reseeds a far-behind iOS replica once, then resumes incrementally from the acknowledged watermark", async () => {
    const { projectRoot, cleanup } = createTempProjectRoot();
    // Still more than the reseed gap behind after its first batch.
    const targetDbVersion = SYNC_HOST_MOBILE_REPLICA_RESEED_GAP + 2_501;
    const state = {
      dbVersion: targetDbVersion,
      changes: Array.from({ length: 2_500 }, (_, index) => makeChange(index + 1, index)),
    };
    const { host, exportChangesSince } = createControlledChangesetHost(projectRoot, state);
    const clock = createHostClock();
    let peer: Awaited<ReturnType<typeof connectPeer>> | null = null;
    try {
      const port = await host.waitUntilListening();
      peer = await connectPeer(port, host.getBootstrapToken(), "ios-far-behind", {
        capabilities: ["changesetAck", SYNC_CHUNKED_ENVELOPES_CAPABILITY],
      });
      const first = await finishPhoneFirstScreen(peer, clock);

      const reseedEnvelope = await waitForValue(
        () => peer?.envelopes.find((envelope) =>
          envelope.type === "changeset_batch"
          && (envelope.payload as SyncChangesetBatchPayload).reason === "catchup"),
        "far-behind replica reseed",
      );
      const reseed = reseedEnvelope.payload as SyncChangesetBatchPayload;
      expect(reseed.fromDbVersion).toBe(first.toDbVersion);
      expect(reseed.toDbVersion).toBe(targetDbVersion);
      // The whole compacted state, rows the first batch carried included.
      expect(reseed.changes).toHaveLength(2_500);
      expect(peer.envelopes.filter((envelope) => envelope.type === "changeset_batch")).toHaveLength(2);
      const reseedExports = exportChangesSince.mock.calls.filter(([, options]) => options?.rejectOversizedVersionGroup === true);
      expect(reseedExports.length).toBeGreaterThan(1);
      expect(reseedExports.every(([, options]) => options?.maxRows === 1_000)).toBe(true);
      expect(reseedExports[0]?.[1]?.excludeTables).toEqual(expect.arrayContaining([
        "operations",
        "attempt_transcripts",
        "sync_cluster_state",
        // 39% of the synced project database, for rows the phone re-fetches on
        // demand through the required `prs.refresh` action anyway.
        "pull_request_snapshots",
        // Cross-machine usage rollups replicate desktop-to-desktop only; a
        // phone reads usage over `usage.getAdeStats` and never queries these.
        "usage_machine_rollups",
        "usage_machine_rollup_meta",
        // Deleted-lane aggregate rows: no iOS schema and no read path, so the
        // phone would drop every one of them on arrival.
        "lane_usage_tombstones",
      ]));

      peer.ws.send(encodeSyncEnvelope({
        type: "changeset_ack",
        requestId: reseed.batchId,
        payload: {
          batchId: reseed.batchId,
          fromDbVersion: reseed.fromDbVersion,
          toDbVersion: reseed.toDbVersion,
          appliedDbVersion: reseed.toDbVersion,
          appliedCount: reseed.changes.length,
          ok: true,
        } satisfies SyncChangesetAckPayload,
      }));

      state.dbVersion += 1;
      state.changes.push(makeChange(state.dbVersion, state.changes.length));
      const incrementalEnvelope = await waitForValue(
        () => peer?.envelopes.find((envelope) =>
          envelope.type === "changeset_batch"
          && (envelope.payload as SyncChangesetBatchPayload).batchId !== reseed.batchId
        && (envelope.payload as SyncChangesetBatchPayload).batchId !== first.batchId),
        "post-reseed incremental batch",
      );
      expect(incrementalEnvelope.payload).toMatchObject({
        reason: "broadcast",
        fromDbVersion: targetDbVersion,
        toDbVersion: targetDbVersion + 1,
      });
      expect((incrementalEnvelope.payload as SyncChangesetBatchPayload).changes).toHaveLength(1);
    } finally {
      clock.restore();
      peer?.ws.close();
      await host.dispose();
      cleanup();
    }
  });

  /**
   * `pull_request_snapshots` was 39% of a real 28 MB synced project database
   * (258 rows averaging 42 KB, one `files_json` at 1.58 MB) for data the phone
   * already pulls on demand. The list rows it renders live must keep flowing.
   */
  it("keeps slim PR rows flowing to a phone while withholding the heavy snapshot blobs", async () => {
    const { projectRoot, cleanup } = createTempProjectRoot();
    const prRow = (dbVersion: number, table: string, seq: number): CrsqlChangeRow => ({
      table,
      pk: `pr-${seq}`,
      cid: "payload",
      val: `payload-${seq}`,
      col_version: dbVersion,
      db_version: dbVersion,
      site_id: "site-host",
      cl: 1,
      seq,
    });
    const state = {
      dbVersion: 1,
      changes: [prRow(1, "pull_requests", 0)],
    };
    const { host } = createControlledChangesetHost(projectRoot, state);
    const clock = createHostClock();
    let peer: Awaited<ReturnType<typeof connectPeer>> | null = null;
    try {
      const port = await host.waitUntilListening();
      // connectPeer defaults to an iOS phone, which is what scopes the filter.
      peer = await connectPeer(port, host.getBootstrapToken(), "ios-pr-filter", {
        capabilities: ["changesetAck", SYNC_CHUNKED_ENVELOPES_CAPABILITY],
      });
      await finishPhoneFirstScreen(peer, clock);

      state.dbVersion = 2;
      state.changes.push(prRow(2, "pull_request_snapshots", 1));
      state.changes.push(prRow(2, "pull_requests", 2));

      const batch = await waitForValue(
        () => peer?.envelopes
          .filter((envelope) => envelope.type === "changeset_batch")
          .map((envelope) => envelope.payload as SyncChangesetBatchPayload)
          .find((payload) => payload.toDbVersion === 2),
        "post-snapshot changeset batch",
      );

      const tables = batch.changes.map((change) => change.table);
      expect(tables).toContain("pull_requests");
      expect(tables).not.toContain("pull_request_snapshots");
    } finally {
      clock.restore();
      peer?.ws.close();
      await host.dispose();
      cleanup();
    }
  });

  it("gives a cold phone its first screen before a reseed that is already built", async () => {
    const { projectRoot, cleanup } = createTempProjectRoot();
    const state = {
      dbVersion: SYNC_HOST_MOBILE_REPLICA_RESEED_GAP + 2_501,
      changes: Array.from({ length: 2_500 }, (_, index) => makeChange(index + 1, index)),
    };
    const { host } = createControlledChangesetHost(projectRoot, state);
    const clock = createHostClock();
    const capabilities = ["changesetAck", SYNC_CHUNKED_ENVELOPES_CAPABILITY];
    let early: Awaited<ReturnType<typeof connectPeer>> | null = null;
    let late: Awaited<ReturnType<typeof connectPeer>> | null = null;
    const batches = (peer: NonNullable<typeof early>) => peer.envelopes
      .filter((envelope) => envelope.type === "changeset_batch")
      .map((envelope) => envelope.payload as SyncChangesetBatchPayload);
    try {
      const port = await host.waitUntilListening();
      early = await connectPeer(port, host.getBootstrapToken(), "ios-builds-reseed", { capabilities });
      await finishPhoneFirstScreen(early, clock);
      // The first phone's reseed means the shared compact state is built.
      await waitForValue(() => batches(early!).find((batch) => batch.reason === "catchup"), "first phone's reseed");

      late = await connectPeer(port, host.getBootstrapToken(), "ios-cold-after-ready", { capabilities });
      // Its first batch is the ordinary one that carries the project row, not the
      // whole compacted state its first screen would otherwise wait behind.
      const first = await finishPhoneFirstScreen(late, clock);
      expect(first.fromDbVersion).toBe(0);
      expect(first.changes.length).toBeLessThan(2_500);
      // The reseed still follows, from where that batch left the phone.
      const reseed = await waitForValue(() => batches(late!).find((batch) => batch.reason === "catchup"), "cold phone's reseed");
      expect(reseed.fromDbVersion).toBe(first.toDbVersion);
      expect(reseed.toDbVersion).toBe(state.dbVersion);
    } finally {
      clock.restore();
      early?.ws.close();
      late?.ws.close();
      await host.dispose();
      cleanup();
    }
  });

  it("retries an abandoned far-behind replica reseed from its old cursor after recovery backoff", async () => {
    const { projectRoot, cleanup } = createTempProjectRoot();
    // More rows than the first batch carries, and still more than the gap
    // behind after it.
    const targetDbVersion = SYNC_HOST_MOBILE_REPLICA_RESEED_GAP + 301;
    const state = {
      dbVersion: targetDbVersion,
      changes: Array.from({ length: 300 }, (_, index) => makeChange(index + 1, index)),
    };
    const { host, logger } = createControlledChangesetHost(projectRoot, state);
    const clock = createHostClock();
    let peer: Awaited<ReturnType<typeof connectPeer>> | null = null;
    try {
      const port = await host.waitUntilListening();
      peer = await connectPeer(port, host.getBootstrapToken(), "ios-reseed-recovery", {
        capabilities: ["changesetAck", SYNC_CHUNKED_ENVELOPES_CAPABILITY],
      });
      const first = await finishPhoneFirstScreen(peer, clock);

      const firstEnvelope = await waitForValue(
        () => peer?.envelopes.find((envelope) =>
          envelope.type === "changeset_batch"
          && (envelope.payload as SyncChangesetBatchPayload).reason === "catchup"),
        "initial compact reseed",
      );
      const firstReseed = firstEnvelope.payload as SyncChangesetBatchPayload;
      expect(firstReseed).toMatchObject({
        fromDbVersion: first.toDbVersion,
        toDbVersion: targetDbVersion,
      });

      for (let attemptCount = 2; attemptCount <= 6; attemptCount += 1) {
        clock.advance(11_000);
        await waitForValue(
          () => peer?.envelopes.filter((envelope) =>
            envelope.type === "changeset_batch"
            && (envelope.payload as SyncChangesetBatchPayload).batchId === firstReseed.batchId
          )[attemptCount - 1],
          `compact reseed send attempt ${attemptCount}`,
        );
      }

      clock.advance(11_000);
      await waitForValue(
        () => logger.warn.mock.calls.find(([event, fields]) =>
          event === "sync_host.changeset_recovery_started"
          && fields?.abandonedBatchId === firstReseed.batchId
        ),
        "compact reseed abandonment",
      );
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(peer.envelopes.filter((envelope) =>
        envelope.type === "changeset_batch"
        && (envelope.payload as SyncChangesetBatchPayload).batchId !== firstReseed.batchId
        && (envelope.payload as SyncChangesetBatchPayload).batchId !== first.batchId
      )).toHaveLength(0);

      clock.advance(500);
      const retryEnvelope = await waitForValue(
        () => peer?.envelopes.find((envelope) =>
          envelope.type === "changeset_batch"
          && (envelope.payload as SyncChangesetBatchPayload).batchId !== firstReseed.batchId
          && (envelope.payload as SyncChangesetBatchPayload).batchId !== first.batchId),
        "compact reseed after recovery backoff",
      );
      const retryReseed = retryEnvelope.payload as SyncChangesetBatchPayload;
      expect(retryReseed.batchId).not.toBe(firstReseed.batchId);
      expect(retryReseed).toMatchObject({
        reason: "catchup",
        fromDbVersion: first.toDbVersion,
        toDbVersion: targetDbVersion,
      });
    } finally {
      clock.restore();
      peer?.ws.close();
      await host.dispose();
      cleanup();
    }
  }, 15_000);

  it("admits only one new compact reseed per poll before sending the next far-behind phone", async () => {
    const { projectRoot, cleanup } = createTempProjectRoot();
    const state = {
      dbVersion: SYNC_HOST_MOBILE_REPLICA_RESEED_GAP + 2_501,
      changes: Array.from({ length: 2_500 }, (_, index) => makeChange(index + 1, index)),
    };
    const { host } = createControlledChangesetHost(projectRoot, state, createDiscoveryLogger(), {
      pollIntervalMs: 250,
    });
    const clock = createHostClock();
    let firstPeer: Awaited<ReturnType<typeof connectPeer>> | null = null;
    let secondPeer: Awaited<ReturnType<typeof connectPeer>> | null = null;
    try {
      const port = await host.waitUntilListening();
      firstPeer = await connectPeer(port, host.getBootstrapToken(), "ios-reseed-admission-first", {
        capabilities: ["changesetAck", SYNC_CHUNKED_ENVELOPES_CAPABILITY],
      });
      secondPeer = await connectPeer(port, host.getBootstrapToken(), "ios-reseed-admission-second", {
        capabilities: ["changesetAck", SYNC_CHUNKED_ENVELOPES_CAPABILITY],
      });

      await finishPhoneFirstScreen(firstPeer, clock);
      await finishPhoneFirstScreen(secondPeer, clock);
      const peers = [firstPeer, secondPeer];
      const reseedOf = (peer: (typeof peers)[number]) => peer.envelopes.find((envelope) =>
        envelope.type === "changeset_batch"
        && (envelope.payload as SyncChangesetBatchPayload).reason === "catchup");

      const admitted = await waitForValue(
        () => peers.find((peer) => reseedOf(peer) != null),
        "first admitted compact reseed",
      );
      const waiting = admitted === firstPeer ? secondPeer : firstPeer;
      // The shared cache becomes ready for both peers on this poll. The second
      // send must wait for the following generation instead of gzip/framing two
      // logical snapshots back-to-back on the host event loop.
      await new Promise((resolve) => setTimeout(resolve, 30));
      expect(reseedOf(waiting)).toBeUndefined();

      await waitForValue(() => reseedOf(waiting), "second compact reseed on a later poll");
    } finally {
      clock.restore();
      firstPeer?.ws.close();
      secondPeer?.ws.close();
      await host.dispose();
      cleanup();
    }
  });

  it("crosses a sparse 16.8m-version reseed gap in bounded empty-window bursts", async () => {
    const { projectRoot, cleanup } = createTempProjectRoot();
    const state = {
      dbVersion: 16_800_000,
      changes: [] as CrsqlChangeRow[],
    };
    const { host, exportChangesSince } = createControlledChangesetHost(projectRoot, state, createDiscoveryLogger(), {
      pollIntervalMs: 100,
    });
    let peer: Awaited<ReturnType<typeof connectPeer>> | null = null;
    try {
      const port = await host.waitUntilListening();
      peer = await connectPeer(port, host.getBootstrapToken(), "ios-sparse-16m-reseed", {
        capabilities: ["changesetAck", SYNC_CHUNKED_ENVELOPES_CAPABILITY],
      });
      const reseedEnvelope = await waitForValue(
        () => peer?.envelopes.find((envelope) => envelope.type === "changeset_batch"),
        "accelerated sparse compact reseed",
        2_000,
      );
      // From the phone's cursor, which the ordinary pump may already have
      // moved across empty windows while the reseed was built.
      expect(reseedEnvelope.payload).toMatchObject({
        reason: "catchup",
        toDbVersion: state.dbVersion,
        changes: [],
      });
      expect((reseedEnvelope.payload as SyncChangesetBatchPayload).fromDbVersion).toBeLessThan(state.dbVersion);
      // The reseed build crosses the whole range from 0 in bounded windows.
      const reseedExports = exportChangesSince.mock.calls.filter(([, options]) => options?.rejectOversizedVersionGroup === true);
      expect(reseedExports).toHaveLength(Math.ceil(state.dbVersion / 250_000));
      expect(exportChangesSince.mock.calls.every(([fromDbVersion, options]) =>
        (options?.throughDbVersion ?? fromDbVersion) - fromDbVersion <= 250_000,
      )).toBe(true);
      expect(reseedExports.every(([, options]) => options?.maxRows === 1_000)).toBe(true);
    } finally {
      peer?.ws.close();
      await host.dispose();
      cleanup();
    }
  }, 3_000);

  it("rebuilds an oversized compact cache after later database changes make it eligible", async () => {
    const { projectRoot, cleanup } = createTempProjectRoot();
    const initialTarget = (SYNC_HOST_MOBILE_REPLICA_RESEED_GAP * 2) + 1;
    const state = {
      dbVersion: initialTarget,
      changes: Array.from({ length: 10_001 }, (_, index) => makeChange(index + 1, index)),
    };
    const { host } = createControlledChangesetHost(projectRoot, state);
    const clock = createHostClock();
    let firstPeer: Awaited<ReturnType<typeof connectPeer>> | null = null;
    let secondPeer: Awaited<ReturnType<typeof connectPeer>> | null = null;
    try {
      const port = await host.waitUntilListening();
      firstPeer = await connectPeer(port, host.getBootstrapToken(), "ios-oversized-cache-first", {
        capabilities: ["changesetAck", SYNC_CHUNKED_ENVELOPES_CAPABILITY],
      });
      const firstScreen = await finishPhoneFirstScreen(firstPeer, clock);
      // Over the row cap: incremental replay, never a reseed.
      const fallback = await waitForValue(
        () => firstPeer?.envelopes.find((envelope) =>
          envelope.type === "changeset_batch"
          && (envelope.payload as SyncChangesetBatchPayload).batchId !== firstScreen.batchId),
        "initial oversized compact fallback",
      );
      expect((fallback.payload as SyncChangesetBatchPayload).reason).toBe("broadcast");
      firstPeer.ws.close();
      firstPeer = null;

      // Later changes leave a compacted state under the cap: 300 rows, more
      // than one first batch carries.
      state.dbVersion += SYNC_HOST_MOBILE_REPLICA_RESEED_GAP + 1;
      state.changes = Array.from({ length: 300 }, (_, index) => makeChange(index + 1, index));
      secondPeer = await connectPeer(port, host.getBootstrapToken(), "ios-oversized-cache-second", {
        capabilities: ["changesetAck", SYNC_CHUNKED_ENVELOPES_CAPABILITY],
      });
      const secondScreen = await finishPhoneFirstScreen(secondPeer, clock);
      const rebuilt = await waitForValue(
        () => secondPeer?.envelopes.find((envelope) =>
          envelope.type === "changeset_batch"
          && (envelope.payload as SyncChangesetBatchPayload).reason === "catchup"),
        "rebuilt compact cache",
      );
      expect(rebuilt.payload).toMatchObject({
        fromDbVersion: secondScreen.toDbVersion,
        toDbVersion: state.dbVersion,
      });
      expect((rebuilt.payload as SyncChangesetBatchPayload).changes).toHaveLength(300);
    } finally {
      clock.restore();
      firstPeer?.ws.close();
      secondPeer?.ws.close();
      await host.dispose();
      cleanup();
    }
  });

  it("refreshes a shared reseed cache before it can leave another replica far behind", async () => {
    const { projectRoot, cleanup } = createTempProjectRoot();
    // More rows than one first batch carries, still more than the gap behind.
    const firstTarget = SYNC_HOST_MOBILE_REPLICA_RESEED_GAP + 301;
    const state = {
      dbVersion: firstTarget,
      changes: Array.from({ length: 300 }, (_, index) => makeChange(index + 1, index)),
    };
    const { host } = createControlledChangesetHost(projectRoot, state);
    const clock = createHostClock();
    const reseedOf = (peer: { envelopes: Array<{ type: string; payload?: unknown }> }) => peer.envelopes.find((envelope) =>
      envelope.type === "changeset_batch"
      && (envelope.payload as SyncChangesetBatchPayload).reason === "catchup");
    let firstPeer: Awaited<ReturnType<typeof connectPeer>> | null = null;
    let secondPeer: Awaited<ReturnType<typeof connectPeer>> | null = null;
    try {
      const port = await host.waitUntilListening();
      firstPeer = await connectPeer(port, host.getBootstrapToken(), "ios-first-reseed", {
        capabilities: ["changesetAck", SYNC_CHUNKED_ENVELOPES_CAPABILITY],
      });
      await finishPhoneFirstScreen(firstPeer, clock);
      const firstEnvelope = await waitForValue(() => firstPeer && reseedOf(firstPeer), "first compact reseed");
      expect((firstEnvelope.payload as SyncChangesetBatchPayload).toDbVersion).toBe(firstTarget);
      firstPeer.ws.close();
      firstPeer = null;

      const secondTarget = firstTarget + SYNC_HOST_MOBILE_REPLICA_RESEED_GAP + 1;
      state.dbVersion = secondTarget;
      state.changes.push(makeChange(secondTarget, state.changes.length));
      secondPeer = await connectPeer(port, host.getBootstrapToken(), "ios-later-reseed", {
        capabilities: ["changesetAck", SYNC_CHUNKED_ENVELOPES_CAPABILITY],
      });
      await finishPhoneFirstScreen(secondPeer, clock);
      const secondEnvelope = await waitForValue(() => secondPeer && reseedOf(secondPeer), "refreshed compact reseed");
      const secondReseed = secondEnvelope.payload as SyncChangesetBatchPayload;
      expect(secondReseed.toDbVersion).toBe(secondTarget);
      expect(secondReseed.changes).toHaveLength(301);
    } finally {
      clock.restore();
      firstPeer?.ws.close();
      secondPeer?.ws.close();
      await host.dispose();
      cleanup();
    }
  });

  it("retargets a compact reseed when the database advances beyond the threshold during construction", async () => {
    const { projectRoot, cleanup } = createTempProjectRoot();
    const firstTarget = SYNC_HOST_MOBILE_REPLICA_RESEED_GAP + 2_501;
    const secondTarget = firstTarget + SYNC_HOST_MOBILE_REPLICA_RESEED_GAP + 1;
    const state = {
      dbVersion: firstTarget,
      changes: Array.from({ length: 2_500 }, (_, index) => makeChange(index + 1, index)),
    };
    const { host, exportChangesSince } = createControlledChangesetHost(projectRoot, state);
    let advancedDuringBuild = false;
    exportChangesSince.mockImplementation((fromDbVersion, options) => {
      const exported = state.changes
        .filter((change) => Number(change.db_version) > fromDbVersion)
        .filter((change) => Number(change.db_version) <= (options?.throughDbVersion ?? Number.MAX_SAFE_INTEGER))
        .filter((change) => !options?.excludeTables?.includes(change.table))
        .slice(0, options?.maxRows ?? state.changes.length);
      // The first export of the reseed build (the phone's first ordinary
      // batch exports too, without this option).
      if (!advancedDuringBuild && options?.rejectOversizedVersionGroup === true) {
        advancedDuringBuild = true;
        state.dbVersion = secondTarget;
        state.changes.push(makeChange(secondTarget, state.changes.length));
      }
      return exported;
    });
    const clock = createHostClock();
    let peer: Awaited<ReturnType<typeof connectPeer>> | null = null;
    try {
      const port = await host.waitUntilListening();
      peer = await connectPeer(port, host.getBootstrapToken(), "ios-growing-reseed", {
        capabilities: ["changesetAck", SYNC_CHUNKED_ENVELOPES_CAPABILITY],
      });
      await finishPhoneFirstScreen(peer, clock);
      const envelope = await waitForValue(
        () => peer?.envelopes.find((candidate) =>
          candidate.type === "changeset_batch"
          && (candidate.payload as SyncChangesetBatchPayload).reason === "catchup"),
        "retargeted compact reseed",
      );
      const reseed = envelope.payload as SyncChangesetBatchPayload;
      expect(reseed.toDbVersion).toBe(secondTarget);
      expect(reseed.changes).toHaveLength(2_501);
    } finally {
      clock.restore();
      peer?.ws.close();
      await host.dispose();
      cleanup();
    }
  });

  it("falls back to bounded incremental replay when the compact replica state exceeds the reseed row cap", async () => {
    const { projectRoot, cleanup } = createTempProjectRoot();
    const state = {
      dbVersion: (SYNC_HOST_MOBILE_REPLICA_RESEED_GAP * 2) + 1,
      changes: Array.from({ length: 10_001 }, (_, index) => makeChange(index + 1, index)),
    };
    const logger = createDiscoveryLogger();
    const { host } = createControlledChangesetHost(projectRoot, state, logger);
    const clock = createHostClock();
    let peer: Awaited<ReturnType<typeof connectPeer>> | null = null;
    try {
      const port = await host.waitUntilListening();
      peer = await connectPeer(port, host.getBootstrapToken(), "ios-reseed-too-large", {
        capabilities: ["changesetAck", SYNC_CHUNKED_ENVELOPES_CAPABILITY],
      });
      const first = await finishPhoneFirstScreen(peer, clock);
      expect(first).toMatchObject({ fromDbVersion: 0, toDbVersion: 250 });
      const batchEnvelope = await waitForValue(
        () => peer?.envelopes.find((envelope) =>
          envelope.type === "changeset_batch"
          && (envelope.payload as SyncChangesetBatchPayload).batchId !== first.batchId),
        "incremental fallback after oversized reseed",
      );
      const batch = batchEnvelope.payload as SyncChangesetBatchPayload;
      expect(batch.reason).toBe("broadcast");
      expect(batch.fromDbVersion).toBe(250);
      expect(batch.toDbVersion).toBe(500);
      expect(batch.changes).toHaveLength(250);
      expect(logger.info).toHaveBeenCalledWith(
        "sync_host.mobile_replica_reseed_fallback",
        expect.objectContaining({
          peerDeviceId: "ios-reseed-too-large",
          reason: "compacted_state_too_large",
        }),
      );
    } finally {
      clock.restore();
      peer?.ws.close();
      await host.dispose();
      cleanup();
    }
  });

  it.each([
    {
      name: "a replica at the reseed threshold",
      dbVersion: SYNC_HOST_MOBILE_REPLICA_RESEED_GAP,
      capabilities: ["changesetAck", SYNC_CHUNKED_ENVELOPES_CAPABILITY],
    },
    {
      name: "a legacy replica without chunked envelopes",
      dbVersion: SYNC_HOST_MOBILE_REPLICA_RESEED_GAP + 1,
      capabilities: ["changesetAck"],
    },
  ])("keeps $name on bounded incremental batches", async ({ dbVersion, capabilities }) => {
    const { projectRoot, cleanup } = createTempProjectRoot();
    const state = {
      dbVersion,
      changes: Array.from({ length: 600 }, (_, index) => makeChange(index + 1, index)),
    };
    const { host } = createControlledChangesetHost(projectRoot, state);
    let peer: Awaited<ReturnType<typeof connectPeer>> | null = null;
    try {
      const port = await host.waitUntilListening();
      peer = await connectPeer(port, host.getBootstrapToken(), `ios-incremental-${dbVersion}`, {
        capabilities,
      });
      const batchEnvelope = await waitForValue(
        () => peer?.envelopes.find((envelope) => envelope.type === "changeset_batch"),
        "bounded incremental changeset",
      );
      const batch = batchEnvelope.payload as SyncChangesetBatchPayload;
      expect(batch.reason).toBe("broadcast");
      expect(batch.fromDbVersion).toBe(0);
      expect(batch.changes).toHaveLength(250);
      expect(batch.toDbVersion).toBe(250);
    } finally {
      peer?.ws.close();
      await host.dispose();
      cleanup();
    }
  });

  it("keeps an ack window intact when a phone acks a later batch short of its end", async () => {
    const { projectRoot, cleanup } = createTempProjectRoot();
    const state = {
      dbVersion: 1_000,
      changes: Array.from({ length: 1_000 }, (_, index) => makeChange(index + 1, index)),
    };
    const { host } = createControlledChangesetHost(projectRoot, state);
    const clock = createHostClock();
    let peer: Awaited<ReturnType<typeof connectPeer>> | null = null;
    try {
      const port = await host.waitUntilListening();
      peer = await connectPeer(port, host.getBootstrapToken(), "ios-ack-window", {
        capabilities: ["changesetAck", SYNC_CHANGESET_ACK_WINDOW_CAPABILITY],
      });
      const batches = () => peer!.envelopes
        .filter((envelope) => envelope.type === "changeset_batch")
        .map((envelope) => envelope.payload as SyncChangesetBatchPayload);
      const first = await finishPhoneFirstScreen(peer, clock);
      // Past the first screen, several batches go out without waiting for acks.
      await waitForValue(() => (batches().length >= 4 ? true : null), "a window of batches in flight");
      const [, pending, , last] = batches();
      expect(pending!.fromDbVersion).toBe(first.toDbVersion);
      expect(last!.toDbVersion).toBe(state.dbVersion);

      // The phone applied only part of the last batch.
      peer.ws.send(encodeSyncEnvelope({
        type: "changeset_ack",
        requestId: last!.batchId,
        payload: {
          batchId: last!.batchId,
          fromDbVersion: last!.fromDbVersion,
          toDbVersion: last!.toDbVersion - 1,
          appliedDbVersion: last!.toDbVersion - 1,
          appliedCount: last!.changes.length - 1,
          ok: true,
        } satisfies SyncChangesetAckPayload,
      }));
      // Frames are handled in order: the pong means the ack was handled.
      peer.ws.send(encodeSyncEnvelope({
        type: "heartbeat",
        requestId: "after-short-ack",
        payload: { kind: "ping", sentAt: new Date().toISOString() },
      }));
      await waitForEnvelope(peer.envelopes, "heartbeat", "after-short-ack");
      // No ack covers the pending batch, so it is the one sent again; resending
      // the last one would skip the versions between them.
      clock.advance(11_000);
      const resent = await waitForValue(() => batches()[4], "resend after the ack timeout");
      expect(resent.batchId).toBe(pending!.batchId);
      expect(resent.fromDbVersion).toBe(first.toDbVersion);
    } finally {
      clock.restore();
      peer?.ws.close();
      await host.dispose();
      cleanup();
    }
  });

  it("processes pending ACK retries before active-chat background deferral", async () => {
    const { projectRoot, cleanup } = createTempProjectRoot();
    const host = createAckRetryHost(projectRoot);
    let peer: Awaited<ReturnType<typeof connectPeer>> | null = null;
    let bufferedAmountSpy: { mockRestore(): void } | null = null;
    let dateNowSpy: { mockRestore(): void } | null = null;
    try {
      const port = await host.waitUntilListening();
      peer = await connectPeer(port, host.getBootstrapToken(), "ios-ack-retry", {
        capabilities: ["changesetAck"],
      });

      const firstBatch = await waitForValue(
        () => peer?.envelopes.find((envelope) => envelope.type === "changeset_batch"),
        "initial changeset batch",
      );
      const firstPayload = firstBatch.payload as { batchId: string; toDbVersion: number };

      peer.ws.send(encodeSyncEnvelope({
        type: "chat_subscribe",
        requestId: "chat-subscribe",
        payload: { sessionId: "session-1" },
      }));
      await waitForEnvelope(peer.envelopes, "chat_subscribe", "chat-subscribe");

      bufferedAmountSpy = vi
        .spyOn(WebSocket.prototype, "bufferedAmount", "get")
        .mockReturnValue(SYNC_HOST_CHAT_ACTIVE_BACKGROUND_BACKPRESSURE_BYTES);
      const realDateNow = Date.now.bind(Date);
      dateNowSpy = vi
        .spyOn(Date, "now")
        .mockImplementation(() => realDateNow() + 11_000);

      const resentBatch = await waitForValue(
        () => peer?.envelopes.filter((envelope) =>
          envelope.type === "changeset_batch"
          && (envelope.payload as { batchId?: string }).batchId === firstPayload.batchId
        )[1],
        "resent changeset batch under chat backpressure",
      );
      expect(resentBatch.payload).toMatchObject({
        batchId: firstPayload.batchId,
        toDbVersion: firstPayload.toDbVersion,
      });
    } finally {
      dateNowSpy?.mockRestore();
      bufferedAmountSpy?.mockRestore();
      try {
        peer?.ws.close();
      } catch {
        // ignore
      }
      await host.dispose();
      cleanup();
    }
  });

  it("admits one bounded changeset after the active-chat soft defer ages out", async () => {
    const { projectRoot, cleanup } = createTempProjectRoot();
    const state = { dbVersion: 0, changes: [makeChange(1, 0)] };
    const { host, logger } = createControlledChangesetHost(projectRoot, state);
    let peer: Awaited<ReturnType<typeof connectPeer>> | null = null;
    let bufferedAmountSpy: { mockRestore(): void } | null = null;
    let dateNowSpy: { mockRestore(): void } | null = null;
    try {
      const port = await host.waitUntilListening();
      peer = await connectPeer(port, host.getBootstrapToken(), "ios-chat-fairness", {
        capabilities: ["changesetAck"],
      });
      expect(peer.envelopes.find((envelope) => envelope.type === "hello_ok")?.payload).toMatchObject({
        connectionTransport: "direct",
      });
      peer.ws.send(encodeSyncEnvelope({
        type: "chat_subscribe",
        requestId: "chat-fairness-subscribe",
        payload: { sessionId: "session-1" },
      }));
      await waitForEnvelope(peer.envelopes, "chat_subscribe", "chat-fairness-subscribe");

      bufferedAmountSpy = vi
        .spyOn(WebSocket.prototype, "bufferedAmount", "get")
        .mockReturnValue(SYNC_HOST_CHAT_ACTIVE_BACKGROUND_BACKPRESSURE_BYTES);
      const realDateNow = Date.now.bind(Date);
      let clockOffsetMs = 0;
      dateNowSpy = vi.spyOn(Date, "now").mockImplementation(() => realDateNow() + clockOffsetMs);
      state.dbVersion = 1;

      await waitForValue(
        () => logger.debug.mock.calls.find(([event]) => event === "sync_host.changeset_priority_deferral_started"),
        "chat changeset deferral transition",
      );
      await new Promise((resolve) => setTimeout(resolve, 75));
      expect(peer.envelopes.some((envelope) => envelope.type === "changeset_batch")).toBe(false);

      clockOffsetMs += SYNC_HOST_PRIORITY_MAX_CHANGESET_DEFER_MS + 25;
      const batch = await waitForValue(
        () => peer?.envelopes.find((envelope) => envelope.type === "changeset_batch"),
        "fair changeset admission",
      );
      expect((batch.payload as SyncChangesetBatchPayload).changes).toHaveLength(1);
      expect(logger.debug.mock.calls.filter(([event]) => event === "sync_host.changeset_priority_deferral_started")).toHaveLength(1);
      expect(logger.debug).toHaveBeenCalledWith(
        "sync_host.changeset_priority_deferral_ended",
        expect.objectContaining({ reason: "batch_admitted" }),
      );
    } finally {
      dateNowSpy?.mockRestore();
      bufferedAmountSpy?.mockRestore();
      peer?.ws.close();
      await host.dispose();
      cleanup();
    }
  });

  it("keeps the 4 MiB hard gate even after the fairness deadline", async () => {
    const { projectRoot, cleanup } = createTempProjectRoot();
    const state = { dbVersion: 0, changes: [makeChange(1, 0)] };
    const { host, logger } = createControlledChangesetHost(projectRoot, state);
    let peer: Awaited<ReturnType<typeof connectPeer>> | null = null;
    let bufferedAmountSpy: { mockRestore(): void } | null = null;
    let dateNowSpy: { mockRestore(): void } | null = null;
    let bufferedAmount = 4 * 1024 * 1024;
    try {
      const port = await host.waitUntilListening();
      peer = await connectPeer(port, host.getBootstrapToken(), "ios-chat-hard-gate", {
        capabilities: ["changesetAck"],
      });
      peer.ws.send(encodeSyncEnvelope({
        type: "chat_subscribe",
        requestId: "chat-hard-gate-subscribe",
        payload: { sessionId: "session-1" },
      }));
      await waitForEnvelope(peer.envelopes, "chat_subscribe", "chat-hard-gate-subscribe");

      bufferedAmountSpy = vi
        .spyOn(WebSocket.prototype, "bufferedAmount", "get")
        .mockImplementation(() => bufferedAmount);
      const realDateNow = Date.now.bind(Date);
      let clockOffsetMs = SYNC_HOST_PRIORITY_MAX_CHANGESET_DEFER_MS + 5_000;
      dateNowSpy = vi.spyOn(Date, "now").mockImplementation(() => realDateNow() + clockOffsetMs);
      state.dbVersion = 1;
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(peer.envelopes.some((envelope) => envelope.type === "changeset_batch")).toBe(false);
      expect(logger.debug.mock.calls.some(([event]) => event === "sync_host.changeset_priority_deferral_started")).toBe(false);

      bufferedAmount = SYNC_HOST_CHAT_ACTIVE_BACKGROUND_BACKPRESSURE_BYTES;
      await waitForValue(
        () => logger.debug.mock.calls.find(([event]) => event === "sync_host.changeset_priority_deferral_started"),
        "soft deferral after hard pressure clears",
      );
      clockOffsetMs += SYNC_HOST_PRIORITY_MAX_CHANGESET_DEFER_MS + 25;
      await waitForValue(
        () => peer?.envelopes.find((envelope) => envelope.type === "changeset_batch"),
        "changeset after hard pressure clears",
      );
    } finally {
      dateNowSpy?.mockRestore();
      bufferedAmountSpy?.mockRestore();
      peer?.ws.close();
      await host.dispose();
      cleanup();
    }
  });

  it("rewindows an exhausted batch without closing or advancing, ignores its late ACK, then resets", async () => {
    const { projectRoot, cleanup } = createTempProjectRoot();
    const state = {
      dbVersion: 0,
      changes: Array.from({ length: 600 }, (_, index) => makeChange(index + 1, index)),
    };
    const { host, logger } = createControlledChangesetHost(projectRoot, state);
    let peer: Awaited<ReturnType<typeof connectPeer>> | null = null;
    let dateNowSpy: { mockRestore(): void } | null = null;
    try {
      const port = await host.waitUntilListening();
      peer = await connectPeer(port, host.getBootstrapToken(), "ios-ack-recovery", {
        capabilities: ["changesetAck"],
      });
      const realDateNow = Date.now.bind(Date);
      let clockOffsetMs = 0;
      dateNowSpy = vi.spyOn(Date, "now").mockImplementation(() => realDateNow() + clockOffsetMs);
      state.dbVersion = 600;

      const firstBatch = await waitForValue(
        () => peer?.envelopes.find((envelope) => envelope.type === "changeset_batch"),
        "initial recovery batch",
      );
      const firstPayload = firstBatch.payload as SyncChangesetBatchPayload;
      expect(firstPayload.fromDbVersion).toBe(0);
      expect(firstPayload.changes).toHaveLength(250);

      for (let attemptCount = 2; attemptCount <= 6; attemptCount += 1) {
        clockOffsetMs += 11_000;
        await waitForValue(
          () => peer?.envelopes.filter((envelope) =>
            envelope.type === "changeset_batch"
            && (envelope.payload as SyncChangesetBatchPayload).batchId === firstPayload.batchId
          )[attemptCount - 1],
          `changeset send attempt ${attemptCount}`,
        );
      }
      clockOffsetMs += 11_000;
      await waitForValue(
        () => logger.warn.mock.calls.find(([event]) => event === "sync_host.changeset_recovery_started"),
        "host changeset recovery",
      );
      expect(peer.ws.readyState).toBe(WebSocket.OPEN);
      expect(peer.closeEvents).toEqual([]);

      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(peer.envelopes.filter((envelope) =>
        envelope.type === "changeset_batch"
        && (envelope.payload as SyncChangesetBatchPayload).batchId !== firstPayload.batchId
      )).toHaveLength(0);

      clockOffsetMs += 500;
      const recoveredBatch = await waitForValue(
        () => peer?.envelopes.find((envelope) =>
          envelope.type === "changeset_batch"
          && (envelope.payload as SyncChangesetBatchPayload).batchId !== firstPayload.batchId),
        "rewindowed changeset batch",
      );
      const recoveredPayload = recoveredBatch.payload as SyncChangesetBatchPayload;
      expect(recoveredPayload.batchId).not.toBe(firstPayload.batchId);
      expect(recoveredPayload.fromDbVersion).toBe(0);
      expect(recoveredPayload.changes).toHaveLength(125);

      peer.ws.send(encodeSyncEnvelope({
        type: "changeset_ack",
        requestId: firstPayload.batchId,
        payload: {
          batchId: firstPayload.batchId,
          fromDbVersion: firstPayload.fromDbVersion,
          toDbVersion: firstPayload.toDbVersion,
          appliedDbVersion: firstPayload.toDbVersion,
          appliedCount: firstPayload.changes.length,
          ok: true,
        } satisfies SyncChangesetAckPayload,
      }));
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(peer.envelopes.filter((envelope) => envelope.type === "changeset_batch")).toHaveLength(7);

      peer.ws.send(encodeSyncEnvelope({
        type: "changeset_ack",
        requestId: recoveredPayload.batchId,
        payload: {
          batchId: recoveredPayload.batchId,
          fromDbVersion: recoveredPayload.fromDbVersion,
          toDbVersion: recoveredPayload.toDbVersion,
          appliedDbVersion: recoveredPayload.toDbVersion,
          appliedCount: recoveredPayload.changes.length,
          ok: true,
        } satisfies SyncChangesetAckPayload,
      }));
      const resetBatch = await waitForValue(
        () => peer?.envelopes.find((envelope) =>
          envelope.type === "changeset_batch"
          && ![firstPayload.batchId, recoveredPayload.batchId]
            .includes((envelope.payload as SyncChangesetBatchPayload).batchId)),
        "normal-window batch after recovery ACK",
      );
      const resetPayload = resetBatch.payload as SyncChangesetBatchPayload;
      expect(resetPayload.fromDbVersion).toBe(recoveredPayload.toDbVersion);
      expect(resetPayload.changes).toHaveLength(250);
      expect(logger.debug).toHaveBeenCalledWith(
        "sync_host.changeset_recovery_reset",
        expect.objectContaining({ previousRecoveryLevel: 1 }),
      );
    } finally {
      dateNowSpy?.mockRestore();
      peer?.ws.close();
      await host.dispose();
      cleanup();
    }
  }, 15_000);
});

describe("mobile command result ledger", () => {
  beforeEach(() => {
    publishMock.mockReset();
    spawnMock.mockReset();
    bonjourDestroyMock.mockReset();
    bonjourConstructorMock.mockReset();
    spawnMock.mockImplementation(() => ({ kill: vi.fn(), once: vi.fn(), unref: vi.fn() }));
  });

  it("persists chat.send results so restart replays do not duplicate messages", async () => {
    const { projectRoot, cleanup } = createTempProjectRoot();
    const sendMessage = vi.fn(async () => {});
    let firstHost: ReturnType<typeof createSyncHostService> | null = null;
    let secondHost: ReturnType<typeof createSyncHostService> | null = null;
    let firstClient: Awaited<ReturnType<typeof connectPeer>> | null = null;
    let secondClient: Awaited<ReturnType<typeof connectPeer>> | null = null;
    const commandId = "cmd-chat-send-1";

    const makeHost = () => {
      const base = createHostArgs(projectRoot, []);
      return createSyncHostService({
        ...base,
        projectId: "project-1",
        deviceRegistryService: {
          ...base.deviceRegistryService,
          upsertPeerMetadata: vi.fn(),
        },
        agentChatService: {
          sendMessage,
          subscribeToEvents: vi.fn(() => vi.fn()),
        },
      } as unknown as Parameters<typeof createSyncHostService>[0]);
    };
    const sendChatCommand = (client: Awaited<ReturnType<typeof connectPeer>>, requestId: string): void => {
      client.ws.send(encodeSyncEnvelope({
        type: "command",
        requestId,
        projectId: "project-1",
        payload: {
          commandId,
          action: "chat.send",
          projectId: "project-1",
          args: {
            sessionId: "session-1",
            text: "hello from iOS",
          },
        },
      }));
    };

    try {
      firstHost = makeHost();
      const firstPort = await firstHost.waitUntilListening();
      const token = firstHost.getBootstrapToken();
      firstClient = await connectPeer(firstPort, token, "ios-chat-1");
      sendChatCommand(firstClient, "send-1");
      await waitForEnvelope(firstClient.envelopes, "command_ack", "send-1");
      const firstResult = await waitForEnvelope(firstClient.envelopes, "command_result", "send-1");
      expect(firstResult.payload).toMatchObject({
        commandId,
        ok: true,
        result: { ok: true },
      });
      expect(sendMessage).toHaveBeenCalledTimes(1);

      firstClient.ws.close();
      await firstHost.dispose();
      firstHost = null;

      secondHost = makeHost();
      const secondPort = await secondHost.waitUntilListening();
      secondClient = await connectPeer(secondPort, token, "ios-chat-1");
      sendChatCommand(secondClient, "send-2");
      await waitForEnvelope(secondClient.envelopes, "command_ack", "send-2");
      const replayResult = await waitForEnvelope(secondClient.envelopes, "command_result", "send-2");
      expect(replayResult.payload).toMatchObject({
        commandId,
        ok: true,
        result: { ok: true },
      });
      expect(sendMessage).toHaveBeenCalledTimes(1);
    } finally {
      try {
        firstClient?.ws.close();
        secondClient?.ws.close();
      } catch {
        // ignore
      }
      await firstHost?.dispose();
      await secondHost?.dispose();
      cleanup();
    }
  });
});

describe("paired-client product analytics consent", () => {
  beforeEach(() => {
    publishMock.mockReset();
    spawnMock.mockReset();
    bonjourDestroyMock.mockReset();
    bonjourConstructorMock.mockReset();
    spawnMock.mockImplementation(() => ({ kill: vi.fn(), once: vi.fn(), unref: vi.fn() }));
  });

  it("binds analytics identity to the peer and permanently suppresses opted-out usage rows from export", async () => {
    const { projectRoot, cleanup } = createTempProjectRoot();
    const base = createHostArgs(projectRoot, []);
    const dbRun = vi.fn();
    const execute = vi.fn(async (payload: { action: string; args?: Record<string, unknown> }) => {
      if (payload.action === "analytics.capture") return { accepted: true, reason: "accepted" };
      if (payload.action === "analytics.getStatus") return { configured: true, effective: true };
      if (payload.action === "analytics.setClientEnabled") return { configured: true, effective: true };
      return { ok: true };
    });
    const analyticsDescriptor = (action: string): SyncRemoteCommandDescriptor => ({
      action: action as SyncRemoteCommandDescriptor["action"],
      scope: "runtime",
      policy: { viewerAllowed: true },
    });
    const descriptors: SyncRemoteCommandDescriptor[] = [
      analyticsDescriptor("analytics.capture"),
      analyticsDescriptor("analytics.getStatus"),
      analyticsDescriptor("analytics.setClientEnabled"),
      {
        action: "lanes.create",
        scope: "project",
        policy: { viewerAllowed: true, queueable: true },
      },
    ];
    const remoteCommandService = {
      execute,
      getDescriptor: (action: string) => descriptors.find((descriptor) => descriptor.action === action) ?? null,
      getDescriptors: () => descriptors,
      getSupportedActions: () => descriptors.map((descriptor) => descriptor.action),
      getBudgetMs: () => null,
    };
    const host = createSyncHostService({
      ...base,
      projectId: "project-1",
      db: {
        ...base.db,
        run: dbRun,
      },
      discoveryEnabled: false,
      remoteCommandService,
      deviceRegistryService: {
        ...base.deviceRegistryService,
        upsertPeerMetadata: vi.fn(),
      },
      productAnalyticsService: {
        getStatus: () => ({ effective: true }),
      },
    } as unknown as Parameters<typeof createSyncHostService>[0]);
    let peer: Awaited<ReturnType<typeof connectPeer>> | null = null;

    const sendCommand = async (
      action: SyncRemoteCommandDescriptor["action"],
      args: Record<string, unknown>,
      requestId: string,
      requestedProjectId = "project-1",
    ): Promise<ParsedSyncEnvelope> => {
      peer!.ws.send(encodeSyncEnvelope({
        type: "command",
        requestId,
        projectId: requestedProjectId,
        payload: {
          commandId: requestId,
          action,
          projectId: requestedProjectId,
          args,
        },
      }));
      await waitForEnvelope(peer!.envelopes, "command_ack", requestId);
      return waitForEnvelope(peer!.envelopes, "command_result", requestId);
    };

    try {
      const port = await host.waitUntilListening();
      peer = await connectPeer(port, host.getBootstrapToken(), "browser-analytics", {
        platform: "macOS",
        deviceType: "browser",
      });

      const preConsentCapture = await sendCommand("analytics.capture", {
        event: "ade_project_opened",
        surface: "desktop",
        projectId: "client-spoofed-project",
        properties: { source: "navigation" },
      }, "analytics-before-consent");
      expect(preConsentCapture.payload).toMatchObject({
        ok: true,
        result: { accepted: false, reason: "disabled" },
      });
      expect(execute).not.toHaveBeenCalled();

      await expect(sendCommand("lanes.create", { name: "reconnect-race" }, "mutation-before-consent"))
        .resolves.toMatchObject({ payload: { ok: true, result: { ok: true } } });
      const preConsentUsageInsert = dbRun.mock.calls.find(([sql]) => String(sql).includes("insert into usage_events"));
      expect(preConsentUsageInsert?.[1]).toEqual([
        expect.any(String),
        "project-1",
        "web",
        "lanes.create",
        "lanes",
        null,
        expect.any(String),
        "suppressed:analytics_inactive",
      ]);

      await expect(sendCommand("analytics.setClientEnabled", { enabled: true }, "analytics-initial-consent"))
        .resolves.toMatchObject({ payload: { ok: true } });
      execute.mockClear();
      dbRun.mockClear();

      const canonicalCapture = await sendCommand("analytics.capture", {
        event: "ade_project_opened",
        surface: "desktop",
        projectId: "client-spoofed-project",
        dedupeKey: "client-controlled-dedupe",
        properties: { source: "navigation" },
      }, "analytics-canonical");
      expect(canonicalCapture.payload).toMatchObject({
        ok: true,
        result: { accepted: true, reason: "accepted" },
      });
      expect(execute).toHaveBeenCalledWith(
        expect.objectContaining({
          action: "analytics.capture",
          projectId: "project-1",
          args: expect.objectContaining({
            event: "ade_project_opened",
            surface: "web",
            projectId: "project-1",
            dedupeKey: "web_project_opened:project-1",
          }),
        }),
        expect.objectContaining({ signal: expect.any(AbortSignal) }),
      );

      execute.mockClear();
      const foreignProjectCapture = await sendCommand("analytics.capture", {
        event: "ade_screen_viewed",
        surface: "desktop",
        projectId: "client-spoofed-project",
        properties: { screen: "work" },
      }, "analytics-foreign-project", "forged-project-id");
      expect(foreignProjectCapture.payload).toMatchObject({
        ok: false,
        error: {
          code: "project_not_open",
          message: expect.stringContaining("hosting a different project"),
        },
      });
      expect(execute).not.toHaveBeenCalled();

      await expect(sendCommand("analytics.setClientEnabled", { enabled: false }, "analytics-disable"))
        .resolves.toMatchObject({ payload: { ok: true } });
      execute.mockClear();
      dbRun.mockClear();

      const disabledCapture = await sendCommand("analytics.capture", {
        event: "ade_feature_used",
        surface: "desktop",
        projectId: "client-spoofed-project",
        properties: { feature: "lanes", action: "lanes.create", outcome: "success" },
      }, "analytics-disabled-capture");
      expect(disabledCapture.payload).toMatchObject({
        ok: true,
        result: { accepted: false, reason: "disabled" },
      });
      expect(execute).not.toHaveBeenCalled();

      await expect(sendCommand("lanes.create", { name: "private-lane" }, "mutation-while-disabled"))
        .resolves.toMatchObject({ payload: { ok: true, result: { ok: true } } });
      expect(execute).toHaveBeenCalledWith(
        expect.objectContaining({ action: "lanes.create" }),
        expect.objectContaining({ signal: expect.any(AbortSignal) }),
      );
      const suppressedUsageInsert = dbRun.mock.calls.find(([sql]) => String(sql).includes("insert into usage_events"));
      expect(suppressedUsageInsert?.[1]).toEqual([
        expect.any(String),
        "project-1",
        "web",
        "lanes.create",
        "lanes",
        null,
        expect.any(String),
        "suppressed:analytics_inactive",
      ]);

      await expect(sendCommand("analytics.setClientEnabled", { enabled: true }, "analytics-enable"))
        .resolves.toMatchObject({ payload: { ok: true } });
      dbRun.mockClear();

      await expect(sendCommand("lanes.create", { name: "tracked-lane" }, "mutation-after-enable"))
        .resolves.toMatchObject({ payload: { ok: true, result: { ok: true } } });
      const usageInsert = dbRun.mock.calls.find(([sql]) => String(sql).includes("insert into usage_events"));
      expect(usageInsert?.[1]).toEqual([
        expect.any(String),
        "project-1",
        "web",
        "lanes.create",
        "lanes",
        null,
        expect.any(String),
        null,
      ]);

      const malformedConsent = await sendCommand(
        "analytics.setClientEnabled",
        { enabled: "false" },
        "analytics-malformed-consent",
      );
      expect(malformedConsent.payload).toMatchObject({
        ok: false,
        error: {
          code: "command_failed",
          message: "analytics.setClientEnabled requires a boolean enabled value.",
        },
      });
    } finally {
      try {
        peer?.ws.close();
      } catch {
        // ignore
      }
      await host.dispose();
      cleanup();
    }
  });
});

describe("inbound changeset_batch guards", () => {
  beforeEach(() => {
    publishMock.mockReset();
    spawnMock.mockReset();
    bonjourDestroyMock.mockReset();
    bonjourConstructorMock.mockReset();
    spawnMock.mockImplementation(() => ({ kill: vi.fn(), once: vi.fn(), unref: vi.fn() }));
  });

  function makePeerChange(table: string, dbVersion: number, seq: number, val = `value-${seq}`): CrsqlChangeRow {
    return {
      table,
      pk: `${table}-pk-${seq}`,
      cid: "value",
      val,
      col_version: dbVersion,
      db_version: dbVersion,
      site_id: "peer-site-1",
      cl: 1,
      seq,
    };
  }

  /** One column of one `terminal_sessions` row, as a peer would author it. */
  function makeTerminalSessionChange(cid: string, dbVersion: number, seq: number, val: string): CrsqlChangeRow {
    const change = makePeerChange("terminal_sessions", dbVersion, seq, val);
    change.cid = cid;
    change.pk = "session-1";
    return change;
  }

  function makeLaneChange(cid: string, dbVersion: number, seq: number, val: string | null): CrsqlChangeRow {
    const change = makePeerChange("lanes", dbVersion, seq, val as string);
    change.cid = cid;
    change.pk = "lane-1";
    return change;
  }

  function createGuardHost(projectRoot: string, applyChanges: ReturnType<typeof vi.fn>) {
    const base = createHostArgs(projectRoot, []);
    return createSyncHostService({
      ...base,
      projectId: "project-1",
      db: {
        sync: {
          getSiteId: () => "site-host-guard",
          getDbVersion: () => 0,
          exportChangesSince: () => [],
          applyChanges,
          discardUnpublishedChangesForTables: () => {},
        },
      },
      deviceRegistryService: {
        ...base.deviceRegistryService,
        upsertPeerMetadata: vi.fn(),
      },
    } as unknown as Parameters<typeof createSyncHostService>[0]);
  }

  it("keeps roster sockets out of inbound and outbound replica sync", async () => {
    const { projectRoot, cleanup } = createTempProjectRoot();
    const base = createHostArgs(projectRoot, []);
    const upsertPeerMetadata = vi.fn();
    const applyChanges = vi.fn((changes: CrsqlChangeRow[]) => ({ appliedCount: changes.length }));
    const host = createSyncHostService({
      ...base,
      projectId: "project-1",
      pollIntervalMs: 25,
      db: {
        sync: {
          getSiteId: () => "site-host-roster-gate",
          getDbVersion: () => 1,
          exportChangesSince: (fromDbVersion: number) =>
            fromDbVersion < 1 ? [makePeerChange("kv", 1, 0)] : [],
          applyChanges,
          discardUnpublishedChangesForTables: () => {},
        },
      },
      deviceRegistryService: { ...base.deviceRegistryService, upsertPeerMetadata },
    } as unknown as Parameters<typeof createSyncHostService>[0]);
    let roster: Awaited<ReturnType<typeof connectPeer>> | null = null;
    let replica: Awaited<ReturnType<typeof connectPeer>> | null = null;
    try {
      const port = await host.waitUntilListening();
      roster = await connectPeer(port, host.getBootstrapToken(), "roster-only", { syncRole: "roster" });
      replica = await connectPeer(port, host.getBootstrapToken(), "replica-peer");
      await waitForValue(
        () => replica?.envelopes.find((envelope) => envelope.type === "changeset_batch"),
        "replica catch-up batch",
      );
      expect(roster.envelopes.some((envelope) => envelope.type === "changeset_batch")).toBe(false);
      expect(upsertPeerMetadata.mock.calls.some(([metadata]) =>
        (metadata as SyncPeerMetadata | undefined)?.deviceId === "roster-only"
      )).toBe(false);

      roster.ws.send(encodeSyncEnvelope({
        type: "changeset_batch",
        requestId: "roster-inbound-batch",
        payload: {
          batchId: "roster-inbound-batch",
          fromDbVersion: 0,
          toDbVersion: 1,
          changes: [makePeerChange("kv", 1, 1)],
        },
      }));
      await waitForValue(
        () => base.logger.debug.mock.calls.find(([event]) => event === "sync_host.roster_peer_changeset_ignored"),
        "roster changeset rejection",
      );
      expect(applyChanges).not.toHaveBeenCalled();

      replica.ws.send(encodeSyncEnvelope({
        type: "changeset_batch",
        requestId: "replica-inbound-batch",
        payload: {
          batchId: "replica-inbound-batch",
          fromDbVersion: 0,
          toDbVersion: 1,
          changes: [makePeerChange("kv", 1, 2)],
        },
      }));
      const ack = await waitForEnvelope(replica.envelopes, "changeset_ack", "replica-inbound-batch");
      expect(ack.payload).toMatchObject({ ok: true, appliedCount: 1 });
      expect(applyChanges).toHaveBeenCalledTimes(1);
    } finally {
      roster?.ws.close();
      replica?.ws.close();
      await host.dispose();
      cleanup();
    }
  });

  it("rejects an oversized inbound batch with changeset_too_large and does not apply it (M6)", async () => {
    const { projectRoot, cleanup } = createTempProjectRoot();
    const applyChanges = vi.fn(() => ({ appliedCount: 0 }));
    const host = createGuardHost(projectRoot, applyChanges);
    let peer: Awaited<ReturnType<typeof connectPeer>> | null = null;
    try {
      const port = await host.waitUntilListening();
      peer = await connectPeer(port, host.getBootstrapToken(), "ios-oversized");

      // 10_001 rows is one past MAX_INBOUND_CHANGESET_ROWS (250 * 40).
      const tooMany = Array.from({ length: 10_001 }, (_, seq) => makePeerChange("kv", 1, seq));
      const requestId = "batch-too-large";
      peer.ws.send(encodeSyncEnvelope({
        type: "changeset_batch",
        requestId,
        payload: { batchId: requestId, fromDbVersion: 0, toDbVersion: 1, changes: tooMany },
      }));

      const ack = await waitForEnvelope(peer.envelopes, "changeset_ack", requestId);
      const ackPayload = ack.payload as { ok?: boolean; appliedCount?: number; error?: { code?: string } };
      expect(ackPayload.ok).toBe(false);
      expect(ackPayload.error?.code).toBe("changeset_too_large");
      expect(ackPayload.appliedCount).toBe(0);
      expect(applyChanges).not.toHaveBeenCalled();
    } finally {
      try {
        peer?.ws.close();
      } catch {
        // ignore
      }
      await host.dispose();
      cleanup();
    }
  });

  it("applies an at/under-cap inbound batch (M6)", async () => {
    const { projectRoot, cleanup } = createTempProjectRoot();
    const applyChanges = vi.fn((changes: CrsqlChangeRow[]) => ({ appliedCount: changes.length }));
    const host = createGuardHost(projectRoot, applyChanges);
    let peer: Awaited<ReturnType<typeof connectPeer>> | null = null;
    try {
      const port = await host.waitUntilListening();
      peer = await connectPeer(port, host.getBootstrapToken(), "ios-undercap");

      const okBatch = Array.from({ length: 5 }, (_, seq) => makePeerChange("kv", 1, seq));
      const requestId = "batch-under-cap";
      peer.ws.send(encodeSyncEnvelope({
        type: "changeset_batch",
        requestId,
        payload: { batchId: requestId, fromDbVersion: 0, toDbVersion: 1, changes: okBatch },
      }));

      const ack = await waitForEnvelope(peer.envelopes, "changeset_ack", requestId);
      const ackPayload = ack.payload as { ok?: boolean; appliedCount?: number };
      expect(ackPayload.ok).toBe(true);
      expect(ackPayload.appliedCount).toBe(5);
      expect(applyChanges).toHaveBeenCalledTimes(1);
      expect(applyChanges.mock.calls[0]?.[0]).toHaveLength(5);
    } finally {
      try {
        peer?.ws.close();
      } catch {
        // ignore
      }
      await host.dispose();
      cleanup();
    }
  });

  it("strips a peer's sync_cluster_state row so brain ownership cannot be seized (M7)", async () => {
    const { projectRoot, cleanup } = createTempProjectRoot();
    const applyChanges = vi.fn((changes: CrsqlChangeRow[]) => ({ appliedCount: changes.length }));
    const host = createGuardHost(projectRoot, applyChanges);
    let peer: Awaited<ReturnType<typeof connectPeer>> | null = null;
    try {
      const port = await host.waitUntilListening();
      peer = await connectPeer(port, host.getBootstrapToken(), "ios-seizer");

      // The peer tries to author a winning sync_cluster_state row that would
      // flip brain_device_id to itself, alongside a benign kv row.
      const brainSeizure = makePeerChange("sync_cluster_state", 1, 0, "ios-seizer-device");
      brainSeizure.cid = "brain_device_id";
      brainSeizure.pk = "default-cluster";
      const benign = makePeerChange("kv", 2, 1);
      const requestId = "batch-seizure";
      peer.ws.send(encodeSyncEnvelope({
        type: "changeset_batch",
        requestId,
        payload: { batchId: requestId, fromDbVersion: 0, toDbVersion: 2, changes: [brainSeizure, benign] },
      }));

      const ack = await waitForEnvelope(peer.envelopes, "changeset_ack", requestId);
      const ackPayload = ack.payload as { ok?: boolean; appliedCount?: number };
      expect(ackPayload.ok).toBe(true);
      // Only the benign kv row reaches applyChanges; the brain row is filtered out.
      expect(applyChanges).toHaveBeenCalledTimes(1);
      const appliedRows = applyChanges.mock.calls[0]?.[0] as CrsqlChangeRow[];
      expect(appliedRows).toHaveLength(1);
      expect(appliedRows.every((row) => row.table !== "sync_cluster_state")).toBe(true);
      expect(ackPayload.appliedCount).toBe(1);
    } finally {
      try {
        peer?.ws.close();
      } catch {
        // ignore
      }
      await host.dispose();
      cleanup();
    }
  });

  it("strips a phone's host-authoritative session columns while applying the rest of the batch", async () => {
    const { projectRoot, cleanup } = createTempProjectRoot();
    const applyChanges = vi.fn((changes: CrsqlChangeRow[]) => ({ appliedCount: changes.length }));
    const host = createGuardHost(projectRoot, applyChanges);
    let peer: Awaited<ReturnType<typeof connectPeer>> | null = null;
    try {
      const port = await host.waitUntilListening();
      peer = await connectPeer(port, host.getBootstrapToken(), "ios-settler");

      // The host owns both settlement and agent activity reports. A phone on an
      // older build can write these columns optimistically into its own CRR
      // replica; without this filter, those values merge upstream even though
      // the host did not authorize them. The guard has to live here because a
      // CRDT merge never reaches the caller a host-side check would guard.
      const requestId = "batch-settle";
      peer.ws.send(encodeSyncEnvelope({
        type: "changeset_batch",
        requestId,
        payload: {
          batchId: requestId,
          fromDbVersion: 0,
          toDbVersion: 7,
          changes: [
            makeTerminalSessionChange("settled_at", 1, 0, "2026-08-10T00:00:00.000Z"),
            makeTerminalSessionChange("settle_override", 2, 1, "settled"),
            makeTerminalSessionChange("settle_source", 3, 2, "user"),
            // The snooze overlay is NOT host-authoritative — the phone owns its
            // optimistic write there and it must keep replicating.
            makeTerminalSessionChange("snoozed_until", 4, 3, "2026-08-11T00:00:00.000Z"),
            makeTerminalSessionChange("title", 5, 4, "renamed from phone"),
            makeTerminalSessionChange("activity_status_json", 6, 5, '{"value":"testing"}'),
            makeTerminalSessionChange("activity_status_changed_at", 7, 6, "2026-08-10T00:01:00.000Z"),
            // A phone that predates lane emoji writes NULL into `lanes.icon`
            // from a lane summary; the emoji lives there, so it is dropped.
            // Other lane columns from the phone still apply.
            makeLaneChange("icon", 8, 7, null),
            makeLaneChange("color", 9, 8, "#22d3ee"),
          ],
        },
      }));

      const ack = await waitForEnvelope(peer.envelopes, "changeset_ack", requestId);
      const ackPayload = ack.payload as { ok?: boolean; appliedCount?: number };
      expect(ackPayload.ok).toBe(true);
      expect(ackPayload.appliedCount).toBe(3);
      expect(applyChanges).toHaveBeenCalledTimes(1);
      const appliedRows = applyChanges.mock.calls[0]?.[0] as CrsqlChangeRow[];
      expect(appliedRows.map((row) => `${row.table}.${row.cid}`)).toEqual([
        "terminal_sessions.snoozed_until",
        "terminal_sessions.title",
        "lanes.color",
      ]);
    } finally {
      try {
        peer?.ws.close();
      } catch {
        // ignore
      }
      await host.dispose();
      cleanup();
    }
  });

  it("acks a batch made entirely of host-authoritative session columns", async () => {
    const { projectRoot, cleanup } = createTempProjectRoot();
    const applyChanges = vi.fn((changes: CrsqlChangeRow[]) => ({ appliedCount: changes.length }));
    const host = createGuardHost(projectRoot, applyChanges);
    let peer: Awaited<ReturnType<typeof connectPeer>> | null = null;
    try {
      const port = await host.waitUntilListening();
      peer = await connectPeer(port, host.getBootstrapToken(), "ios-settler-only");

      const requestId = "batch-settle-only";
      peer.ws.send(encodeSyncEnvelope({
        type: "changeset_batch",
        requestId,
        payload: {
          batchId: requestId,
          fromDbVersion: 0,
          toDbVersion: 4,
          changes: [
            makeTerminalSessionChange("settled_at", 1, 0, "2026-08-10T00:00:00.000Z"),
            makeTerminalSessionChange("settle_override", 2, 1, "settled"),
            makeTerminalSessionChange("activity_status_json", 3, 2, '{"value":"testing"}'),
            makeTerminalSessionChange("activity_status_changed_at", 4, 3, "2026-08-10T00:01:00.000Z"),
          ],
        },
      }));

      // A silent drop must still ack ok, or the phone re-sends the same range
      // forever: its outbound cursor only advances on an ok ack.
      const ack = await waitForEnvelope(peer.envelopes, "changeset_ack", requestId);
      const ackPayload = ack.payload as { ok?: boolean; appliedCount?: number };
      expect(ackPayload.ok).toBe(true);
      expect(ackPayload.appliedCount).toBe(0);
      expect(applyChanges).not.toHaveBeenCalled();
    } finally {
      try {
        peer?.ws.close();
      } catch {
        // ignore
      }
      await host.dispose();
      cleanup();
    }
  });

  it("keeps applying host-authoritative session columns from a paired desktop peer", async () => {
    const { projectRoot, cleanup } = createTempProjectRoot();
    const applyChanges = vi.fn((changes: CrsqlChangeRow[]) => ({ appliedCount: changes.length }));
    const host = createGuardHost(projectRoot, applyChanges);
    let peer: Awaited<ReturnType<typeof connectPeer>> | null = null;
    try {
      const port = await host.waitUntilListening();
      // A desktop runs the same `sessionService` chokepoint, so its settlement
      // and activity writes are host-decided too and must keep replicating.
      peer = await connectPeer(port, host.getBootstrapToken(), "desktop-peer", {
        platform: "macOS",
        deviceType: "desktop",
      });

      const requestId = "batch-settle-desktop";
      peer.ws.send(encodeSyncEnvelope({
        type: "changeset_batch",
        requestId,
        payload: {
          batchId: requestId,
          fromDbVersion: 0,
          toDbVersion: 3,
          changes: [
            makeTerminalSessionChange("settled_at", 1, 0, "2026-08-10T00:00:00.000Z"),
            makeTerminalSessionChange("activity_status_json", 2, 1, '{"value":"testing"}'),
            makeTerminalSessionChange("activity_status_changed_at", 3, 2, "2026-08-10T00:01:00.000Z"),
          ],
        },
      }));

      const ack = await waitForEnvelope(peer.envelopes, "changeset_ack", requestId);
      const ackPayload = ack.payload as { ok?: boolean; appliedCount?: number };
      expect(ackPayload.ok).toBe(true);
      expect(ackPayload.appliedCount).toBe(3);
      expect(applyChanges).toHaveBeenCalledTimes(1);
      const appliedRows = applyChanges.mock.calls[0]?.[0] as CrsqlChangeRow[];
      expect(appliedRows.map((row) => row.cid)).toEqual([
        "settled_at",
        "activity_status_json",
        "activity_status_changed_at",
      ]);
    } finally {
      try {
        peer?.ws.close();
      } catch {
        // ignore
      }
      await host.dispose();
      cleanup();
    }
  });
});

describe("sync host handoff over a shared listener", () => {
  beforeEach(() => {
    publishMock.mockReset();
    spawnMock.mockReset();
    bonjourDestroyMock.mockReset();
    bonjourConstructorMock.mockReset();
    spawnMock.mockImplementation(() => ({ kill: vi.fn(), once: vi.fn(), unref: vi.fn() }));
  });

  function makeHostChange(dbVersion: number, seq: number): CrsqlChangeRow {
    return {
      table: "kv",
      pk: `key-${seq}`,
      cid: "value",
      val: `value-${seq}`,
      col_version: dbVersion,
      db_version: dbVersion,
      site_id: "site-host-origin",
      cl: 1,
      seq,
    };
  }

  it("carries terminal input receipts across host handoff so a lost ACK retry cannot rewrite", async () => {
    const rootA = createTempProjectRoot();
    const rootB = createTempProjectRoot();
    const tokenPath = path.join(rootA.projectRoot, "shared-terminal-bootstrap-token");
    const listener = createSharedSyncListener({ bindHost: "127.0.0.1" });
    const writeBySessionId = vi.fn().mockReturnValue(true);
    const makeTerminalArgs = (projectRoot: string, sessionAvailable: boolean) => {
      const base = createHandoffHostArgs(projectRoot, tokenPath, {
        siteId: `site-${path.basename(projectRoot)}`,
        dbVersion: 0,
        changes: [],
      });
      const transcriptPath = path.join(projectRoot, "terminal.log");
      fs.writeFileSync(transcriptPath, "", "utf8");
      const session = {
        id: "session-1",
        laneId: "lane-1",
        transcriptPath,
        status: "running",
        runtimeState: "running",
      };
      return {
        ...base,
        projectId: "project-1",
        sharedListener: listener,
        sessionService: {
          list: () => sessionAvailable ? [session] : [],
          get: (id: string) => sessionAvailable && id === session.id ? session : null,
          readTranscriptTail: async () => "",
        },
        ptyService: {
          create: vi.fn(),
          readTranscriptTail: vi.fn(async () => ""),
          readTranscriptSnapshot: vi.fn(async () => ({ data: "", startOffset: 0, endOffset: 0 })),
          readTranscriptRange: vi.fn(async () => null),
          getTranscriptWindow: vi.fn(() => ({ startOffset: 0, endOffset: 0, retainedBytes: 0 })),
          writeBySessionId,
          resizeBySessionId: vi.fn().mockReturnValue(true),
          restoreDesktopSizeBySessionId: vi.fn().mockReturnValue(true),
          hasLivePty: vi.fn().mockReturnValue(sessionAvailable),
          enrichSessions: (rows: unknown[]) => rows,
        },
      };
    };
    let client: WebSocket | null = null;
    let hostB: ReturnType<typeof createSyncHostService> | null = null;
    try {
      const port = await listener.ensureListening([0]);
      const hostA = createSyncHostService(
        makeTerminalArgs(rootA.projectRoot, true) as unknown as Parameters<typeof createSyncHostService>[0],
      );
      await hostA.waitUntilListening();
      client = new WebSocket(`ws://127.0.0.1:${port}`);
      const { envelopes } = trackClientEnvelopes(client);
      await new Promise<void>((resolve, reject) => {
        client!.once("open", resolve);
        client!.once("error", reject);
      });
      sendHello(client, hostA.getBootstrapToken());
      await waitForValue(() => envelopes.find((entry) => entry.type === "hello_ok"), "terminal handoff hello");
      client.send(encodeSyncEnvelope({
        type: "terminal_subscribe",
        requestId: "handoff-subscribe",
        projectId: "project-1",
        payload: { sessionId: "session-1" },
      }));
      await waitForEnvelope(envelopes, "terminal_snapshot", "handoff-subscribe");
      const inputPayload = { sessionId: "session-1", inputId: "handoff-input", data: "x" };
      client.send(encodeSyncEnvelope({
        type: "terminal_input",
        requestId: "handoff-input-first",
        projectId: "project-1",
        payload: inputPayload,
      }));
      await expect(waitForEnvelope(
        envelopes,
        "terminal_input_ack",
        "handoff-input-first",
      )).resolves.toMatchObject({ payload: { ok: true, duplicate: false } });
      expect(writeBySessionId).toHaveBeenCalledTimes(1);

      await hostA.dispose();
      hostB = createSyncHostService(
        makeTerminalArgs(rootB.projectRoot, false) as unknown as Parameters<typeof createSyncHostService>[0],
      );
      await hostB.waitUntilListening();
      client.send(encodeSyncEnvelope({
        type: "terminal_input",
        requestId: "handoff-input-retry",
        projectId: "project-1",
        payload: inputPayload,
      }));
      await expect(waitForEnvelope(
        envelopes,
        "terminal_input_ack",
        "handoff-input-retry",
      )).resolves.toMatchObject({ payload: { ok: true, duplicate: true } });
      expect(writeBySessionId).toHaveBeenCalledTimes(1);
    } finally {
      try { client?.close(); } catch { /* ignore */ }
      await hostB?.dispose();
      await listener.close();
      rootA.cleanup();
      rootB.cleanup();
    }
  });

  it("keeps an authenticated peer connected across a host service swap and streams the new host's changesets", async () => {
    const rootA = createTempProjectRoot();
    const rootB = createTempProjectRoot();
    const tokenPath = path.join(rootA.projectRoot, "shared-bootstrap-token");
    const listener = createSharedSyncListener({ bindHost: "127.0.0.1" });
    const capture = vi.fn(() => ({ accepted: true, reason: "accepted" as const }));
    const productAnalyticsService = {
      capture,
      getStatus: () => ({ configured: true, enabled: true, effective: true }),
      flush: vi.fn(async () => true),
    };
    let client: WebSocket | null = null;
    let hostB: ReturnType<typeof createSyncHostService> | null = null;
    try {
      const port = await listener.ensureListening([0]);
      const hostA = createSyncHostService({
        ...createHandoffHostArgs(rootA.projectRoot, tokenPath, {
          siteId: "site-a",
          dbVersion: 0,
          changes: [],
        }),
        sharedListener: listener,
        productAnalyticsService,
      } as unknown as Parameters<typeof createSyncHostService>[0]);
      expect(await hostA.waitUntilListening()).toBe(port);

      client = new WebSocket(`ws://127.0.0.1:${port}`);
      const { envelopes, closeEvents } = trackClientEnvelopes(client);
      await new Promise<void>((resolve, reject) => {
        client!.once("open", () => resolve());
        client!.once("error", reject);
      });
      sendHello(client, hostA.getBootstrapToken());
      await waitForValue(
        () => envelopes.find((envelope) => envelope.type === "hello_ok"),
        "hello_ok from host A",
      );
      expect(hostA.getPeerStates()).toHaveLength(1);
      client.send(encodeSyncEnvelope({
        type: "command",
        requestId: "analytics-consent-before-handoff",
        projectId: null,
        payload: {
          commandId: "analytics-consent-before-handoff",
          action: "analytics.setClientEnabled",
          projectId: null,
          args: { enabled: true },
        },
      }));
      await waitForEnvelope(envelopes, "command_result", "analytics-consent-before-handoff");

      // Project switch: host A dies, host B (a different project DB) takes
      // over the shared listener and must adopt the live socket.
      await hostA.dispose();
      const envelopeCountAfterDispose = envelopes.length;
      hostB = createSyncHostService({
        ...createHandoffHostArgs(rootB.projectRoot, tokenPath, {
          siteId: "site-b",
          dbVersion: 2,
          changes: [makeHostChange(1, 0), makeHostChange(2, 1)],
        }),
        sharedListener: listener,
        productAnalyticsService,
      } as unknown as Parameters<typeof createSyncHostService>[0]);
      expect(await hostB.waitUntilListening()).toBe(port);

      const changesetBatch = await waitForValue(
        () => envelopes.slice(envelopeCountAfterDispose).find((envelope) => envelope.type === "changeset_batch"),
        "changeset_batch from host B",
      );
      const payload = changesetBatch.payload as { changes?: CrsqlChangeRow[] };
      expect(payload.changes).toHaveLength(2);
      expect(payload.changes?.every((change) => change.site_id === "site-host-origin")).toBe(true);
      // The adopting host re-announces context so the phone notices the
      // hosted project changed without re-helloing.
      expect(envelopes.slice(envelopeCountAfterDispose).some((envelope) => envelope.type === "brain_status")).toBe(true);
      expect(envelopes.slice(envelopeCountAfterDispose).some((envelope) => envelope.type === "project_catalog")).toBe(true);
      // The whole point: the socket never closed during the swap.
      expect(closeEvents).toEqual([]);
      expect(client.readyState).toBe(WebSocket.OPEN);
      const adoptedPeer = hostB.getPeerStates();
      expect(adoptedPeer).toHaveLength(1);
      expect(adoptedPeer[0]?.deviceId).toBe("ios-device-1");

      client.send(encodeSyncEnvelope({
        type: "command",
        requestId: "analytics-capture-after-handoff",
        projectId: null,
        payload: {
          commandId: "analytics-capture-after-handoff",
          action: "analytics.capture",
          projectId: null,
          args: {
            event: "ade_screen_viewed",
            surface: "desktop",
            properties: { screen: "work" },
          },
        },
      }));
      await expect(waitForEnvelope(
        envelopes,
        "command_result",
        "analytics-capture-after-handoff",
      )).resolves.toMatchObject({
        payload: { ok: true, result: { accepted: true, reason: "accepted" } },
      });
      expect(capture).toHaveBeenCalledWith(expect.objectContaining({
        event: "ade_screen_viewed",
        surface: "mobile",
      }));
    } finally {
      try {
        client?.close();
      } catch {
        // ignore
      }
      await hostB?.dispose();
      await listener.close();
      rootA.cleanup();
      rootB.cleanup();
    }
  });

  it("flushes coalesced subagent progress to the wire before handing off its cursor", async () => {
    // A slim progress event is marked delivered the moment the coalescer
    // accepts it — this host promised to send it when the one-second window
    // closed. A handoff exports the cursor and not the window, so without a
    // flush on the way out the adopted host resumes past that sequence and the
    // update dies with the process, leaving the phone's subagent card stale.
    const { projectRoot, cleanup } = createTempProjectRoot();
    const tokenPath = path.join(projectRoot, "shared-chat-handoff-token");
    const listener = createSharedSyncListener({ bindHost: "127.0.0.1" });
    const transcriptPath = path.join(projectRoot, "chat-handoff.jsonl");
    fs.writeFileSync(transcriptPath, "", "utf8");
    const sessionId = "chat-handoff";
    const session = {
      id: sessionId,
      laneId: "lane-1",
      transcriptPath,
      status: "running",
      runtimeState: "running",
      lastOutputPreview: "",
    };
    const chatEventEmitter: { current?: (event: AgentChatEventEnvelope) => void } = {};
    const makeArgs = () => ({
      ...createHandoffHostArgs(projectRoot, tokenPath, {
        siteId: "site-chat-handoff",
        dbVersion: 0,
        changes: [],
      }),
      pollIntervalMs: 60_000,
      projectId: "project-1",
      sessionService: {
        list: () => [session],
        get: (id: string) => (id === sessionId ? session : null),
        readTranscriptTail: async () => "",
      },
      agentChatService: {
        subscribeToEvents: vi.fn((callback: (event: AgentChatEventEnvelope) => void) => {
          chatEventEmitter.current = callback;
          return () => {};
        }),
        getChatEventHistory: vi.fn().mockReturnValue({
          sessionId,
          events: [],
          truncated: false,
          transcriptTruncated: false,
          windowTruncated: false,
          sessionFound: true,
        }),
        getSessionSummary: vi.fn().mockResolvedValue({ status: "active" }),
      },
      sharedListener: listener,
    });
    const progress = (sequence: number, summary: string): AgentChatEventEnvelope => ({
      sessionId,
      timestamp: `2026-09-20T10:00:0${sequence}.000Z`,
      sequence,
      event: {
        type: "subagent_progress",
        taskId: "agent-1",
        agentId: "agent-1",
        summary,
      },
    } as AgentChatEventEnvelope);
    const emitChatEvent = (event: AgentChatEventEnvelope): void => {
      const callback = chatEventEmitter.current;
      if (!callback) throw new Error("chat event subscription was not installed");
      callback(event);
    };
    const chatEvents = (peerEnvelopes: ParsedSyncEnvelope[]) =>
      peerEnvelopes.filter((envelope) => envelope.type === "chat_event");

    let hostA: ReturnType<typeof createSyncHostService> | null = null;
    let hostB: ReturnType<typeof createSyncHostService> | null = null;
    let peer: Awaited<ReturnType<typeof connectPeer>> | null = null;
    try {
      hostA = createSyncHostService(
        makeArgs() as unknown as Parameters<typeof createSyncHostService>[0],
      );
      const port = await hostA.waitUntilListening();
      peer = await connectPeer(port, hostA.getBootstrapToken(), "ios-chat-handoff", {
        capabilities: [SYNC_MOBILE_CHAT_SLIM_CAPABILITY],
      });
      peer.ws.send(encodeSyncEnvelope({
        type: "chat_subscribe",
        requestId: "chat-handoff-subscribe",
        payload: { sessionId },
      }));
      await waitForEnvelope(peer.envelopes, "chat_subscribe", "chat-handoff-subscribe");

      // The first progress for an agent goes straight out and opens the
      // window; the second is held inside it.
      emitChatEvent(progress(1, "first"));
      await waitForValue(
        () => (chatEvents(peer!.envelopes).length === 1 ? true : undefined),
        "first progress on the wire",
      );
      emitChatEvent(progress(2, "second"));
      expect(chatEvents(peer.envelopes)).toHaveLength(1);

      // Handoff. The held entry has to leave before the cursor does.
      await hostA.dispose();
      hostA = null;

      const flushed = await waitForValue(
        () => chatEvents(peer!.envelopes)[1],
        "held progress flushed by the handoff",
      );
      expect(flushed.payload).toMatchObject({
        event: { type: "subagent_progress", agentId: "agent-1", summary: "second" },
      });

      // And the cursor it exported still covers both, so the adopted host
      // does not replay them onto the same socket.
      hostB = createSyncHostService(
        makeArgs() as unknown as Parameters<typeof createSyncHostService>[0],
      );
      expect(await hostB.waitUntilListening()).toBe(port);
      await waitForValue(
        () => (hostB!.getPeerStates().length === 1 ? true : undefined),
        "adopted peer on host B",
      );
      expect(chatEvents(peer.envelopes)).toHaveLength(2);
    } finally {
      try {
        peer?.ws.close();
      } catch {
        // ignore
      }
      await hostA?.dispose();
      await hostB?.dispose();
      await listener.close();
      cleanup();
    }
  });

  it("preserves an invalidation browser's cursor across a same-database handoff", async () => {
    const { projectRoot, cleanup } = createTempProjectRoot();
    const tokenPath = path.join(projectRoot, "shared-browser-bootstrap-token");
    const listener = createSharedSyncListener({ bindHost: "127.0.0.1" });
    const db = {
      siteId: "site-shared-browser-db",
      dbVersion: 1,
      changes: [makeHostChange(1, 0)],
    };
    let browser: Awaited<ReturnType<typeof connectPeer>> | null = null;
    let hostA: ReturnType<typeof createSyncHostService> | null = null;
    let hostB: ReturnType<typeof createSyncHostService> | null = null;

    try {
      const port = await listener.ensureListening([0]);
      hostA = createSyncHostService({
        ...createHandoffHostArgs(projectRoot, tokenPath, db),
        sharedListener: listener,
        pollIntervalMs: 25,
      } as unknown as Parameters<typeof createSyncHostService>[0]);
      await hostA.waitUntilListening();
      browser = await connectPeer(port, hostA.getBootstrapToken(), "browser-handoff-peer", {
        platform: "macOS",
        deviceType: "browser",
        capabilities: [
          SYNC_INVALIDATION_ONLY_V1_CAPABILITY,
          SYNC_COMPACT_INVALIDATION_V1_CAPABILITY,
        ],
      });

      expect(hostA.getPeerStates()).toEqual([
        expect.objectContaining({
          deviceId: "browser-handoff-peer",
          syncLag: 0,
        }),
      ]);
      expect(browser.envelopes.some((envelope) =>
        envelope.type === "changeset_batch" || envelope.type === "invalidation_batch"
      )).toBe(false);

      await hostA.dispose();
      hostA = null;
      const envelopeCountAfterDeposit = browser.envelopes.length;

      // This write lands after the old owner deposits the live socket but
      // before the new owner adopts it. The deposited cursor is the only safe
      // boundary for a same-DB invalidation-only browser.
      db.dbVersion = 2;
      db.changes.push(makeHostChange(2, 1));
      hostB = createSyncHostService({
        ...createHandoffHostArgs(projectRoot, tokenPath, db),
        sharedListener: listener,
        pollIntervalMs: 25,
      } as unknown as Parameters<typeof createSyncHostService>[0]);
      await hostB.waitUntilListening();

      const postHandoffBatch = await waitForValue(
        () => browser?.envelopes
          .slice(envelopeCountAfterDeposit)
          .find((envelope) => envelope.type === "invalidation_batch"),
        "same-DB post-handoff browser invalidation",
      );
      expect(postHandoffBatch.payload as SyncInvalidationBatchPayload).toEqual({
        fromDbVersion: 1,
        toDbVersion: 2,
        tables: ["kv"],
        fullRefresh: false,
      });
      expect(browser.closeEvents).toEqual([]);
      expect(browser.ws.readyState).toBe(WebSocket.OPEN);
      expect(hostB.getPeerStates()).toEqual([
        expect.objectContaining({
          deviceId: "browser-handoff-peer",
        }),
      ]);
    } finally {
      browser?.ws.close();
      await hostA?.dispose();
      await hostB?.dispose();
      await listener.close();
      cleanup();
    }
  });

  it("keeps personal and project chat subscriptions across handoff without restoring foreign quick looks", async () => {
    const rootA = createTempProjectRoot();
    const rootB = createTempProjectRoot();
    const tokenPath = path.join(rootA.projectRoot, "shared-bootstrap-token");
    const listener = createSharedSyncListener({ bindHost: "127.0.0.1" });
    const personalTranscriptPath = path.join(rootA.projectRoot, "personal.chat.jsonl");
    const projectTranscriptPath = path.join(rootA.projectRoot, "project.chat.jsonl");
    const foreignTranscriptPath = path.join(rootA.projectRoot, "foreign.chat.jsonl");
    const collidingLocalTranscriptPath = path.join(rootB.projectRoot, "foreign.chat.jsonl");
    for (const transcriptPath of [
      personalTranscriptPath,
      projectTranscriptPath,
      foreignTranscriptPath,
      collidingLocalTranscriptPath,
    ]) {
      fs.writeFileSync(transcriptPath, "", "utf8");
    }
    const personalChatScope = {
      call: vi.fn(),
      streamEvents: vi.fn(),
      transcriptPath: vi.fn(async (sessionId: string) =>
        sessionId === "personal-chat" ? personalTranscriptPath : null
      ),
      isTurnActive: vi.fn(async () => false),
    };
    let client: WebSocket | null = null;
    let rosterPeer: Awaited<ReturnType<typeof connectPeer>> | null = null;
    let hostA: ReturnType<typeof createSyncHostService> | null = null;
    let hostB: ReturnType<typeof createSyncHostService> | null = null;
    try {
      const port = await listener.ensureListening([0]);
      const hostAArgs = createHandoffHostArgs(rootA.projectRoot, tokenPath, {
        siteId: "site-a",
        dbVersion: 0,
        changes: [],
      });
      hostA = createSyncHostService({
        ...hostAArgs,
        projectId: "project-a",
        pollIntervalMs: 100,
        sharedListener: listener,
        personalChatScope,
        sessionService: {
          ...hostAArgs.sessionService,
          get: (sessionId: string) => sessionId === "project-chat"
            ? { id: sessionId, transcriptPath: projectTranscriptPath }
            : null,
        },
        foreignChatProvider: {
          resolveTranscriptPath: ({ projectId, sessionId }: { projectId?: string | null; sessionId: string }) =>
            projectId === "foreign-project" && sessionId === "foreign-chat"
              ? foreignTranscriptPath
              : null,
        },
      } as unknown as Parameters<typeof createSyncHostService>[0]);
      await hostA.waitUntilListening();

      client = new WebSocket(`ws://127.0.0.1:${port}`);
      const { envelopes, closeEvents } = trackClientEnvelopes(client);
      await new Promise<void>((resolve, reject) => {
        client!.once("open", () => resolve());
        client!.once("error", reject);
      });
      sendHello(client, hostA.getBootstrapToken());
      await waitForValue(
        () => envelopes.find((envelope) => envelope.type === "hello_ok"),
        "hello_ok from host A",
      );
      rosterPeer = await connectPeer(port, hostA.getBootstrapToken(), "roster-phone", {
        syncRole: "roster",
      });

      client.send(encodeSyncEnvelope({
        type: "chat_subscribe",
        requestId: "personal-subscribe",
        payload: { sessionId: "personal-chat", chatScope: "personal" },
      }));
      client.send(encodeSyncEnvelope({
        type: "chat_subscribe",
        requestId: "project-subscribe",
        payload: { sessionId: "project-chat" },
      }));
      client.send(encodeSyncEnvelope({
        type: "chat_subscribe",
        requestId: "foreign-subscribe",
        payload: { sessionId: "foreign-chat", projectId: "foreign-project" },
      }));
      await Promise.all([
        waitForEnvelope(envelopes, "chat_subscribe", "personal-subscribe"),
        waitForEnvelope(envelopes, "chat_subscribe", "project-subscribe"),
        waitForEnvelope(envelopes, "chat_subscribe", "foreign-subscribe"),
      ]);

      const beforeHandoffEvent: AgentChatEventEnvelope = {
        sessionId: "personal-chat",
        timestamp: "2026-07-09T11:59:00.000Z",
        sequence: 40,
        event: { type: "text", text: "personal update before handoff" },
      };
      fs.appendFileSync(personalTranscriptPath, `${JSON.stringify(beforeHandoffEvent)}\n`, "utf8");
      const beforeHandoffStreamed = await waitForValue(
        () => envelopes.find((envelope) => {
          if (envelope.type !== "chat_event") return false;
          const payload = envelope.payload as AgentChatEventEnvelope & { event: { text?: string } };
          return payload.sessionId === "personal-chat"
            && payload.event.text === "personal update before handoff";
        }),
        "personal chat event before handoff",
      );
      expect(beforeHandoffStreamed.payload).toMatchObject({ seq: 40 });

      await hostA.dispose();
      hostA = null;
      const envelopeCountAfterDispose = envelopes.length;
      const hostBArgs = createHandoffHostArgs(rootB.projectRoot, tokenPath, {
        siteId: "site-b",
        dbVersion: 0,
        changes: [],
      });
      hostB = createSyncHostService({
        ...hostBArgs,
        projectId: "project-b",
        pollIntervalMs: 100,
        sharedListener: listener,
        personalChatScope,
        sessionService: {
          ...hostBArgs.sessionService,
          get: (sessionId: string) => {
            if (sessionId === "project-chat") return { id: sessionId, transcriptPath: projectTranscriptPath };
            if (sessionId === "foreign-chat") return { id: sessionId, transcriptPath: collidingLocalTranscriptPath };
            return null;
          },
        },
      } as unknown as Parameters<typeof createSyncHostService>[0]);
      await hostB.waitUntilListening();

      const rosterClosed = await waitForValue(
        () => rosterPeer?.closeEvents[0],
        "roster peer closed at project handoff",
      );
      expect(rosterClosed).toMatchObject({
        code: 4002,
        reason: "Sync host changed projects",
      });

      const handedOffEnvelopes = () => envelopes.slice(envelopeCountAfterDispose);
      await waitForValue(
        () => handedOffEnvelopes().find((envelope) =>
          envelope.type === "chat_subscribe"
          && (envelope.payload as { sessionId?: string }).sessionId === "personal-chat"
        ),
        "personal chat handoff subscription",
      );
      await waitForValue(
        () => handedOffEnvelopes().find((envelope) =>
          envelope.type === "chat_subscribe"
          && (envelope.payload as { sessionId?: string }).sessionId === "project-chat"
        ),
        "project chat handoff subscription",
      );
      await new Promise((resolve) => setTimeout(resolve, 150));
      expect(handedOffEnvelopes().some((envelope) =>
        envelope.type === "chat_subscribe"
        && (envelope.payload as { sessionId?: string }).sessionId === "foreign-chat"
      )).toBe(false);

      const personalEvent: AgentChatEventEnvelope = {
        sessionId: "personal-chat",
        timestamp: "2026-07-09T12:00:00.000Z",
        // Simulate a rehydrated legacy source that restarted its own counter.
        // The sync host's carried high-water still owns the wire identity.
        sequence: 1,
        event: { type: "text", text: "personal update after handoff" },
      };
      fs.appendFileSync(personalTranscriptPath, `${JSON.stringify(personalEvent)}\n`, "utf8");
      const streamed = await waitForValue(
        () => handedOffEnvelopes().find((envelope) =>
          envelope.type === "chat_event"
          && (envelope.payload as AgentChatEventEnvelope).sessionId === "personal-chat"
        ),
        "personal chat event after handoff",
      );
      expect(streamed.payload).toMatchObject({
        sessionId: "personal-chat",
        seq: 41,
        event: { type: "text", text: "personal update after handoff" },
      });
      expect(closeEvents).toEqual([]);
    } finally {
      try {
        client?.close();
      } catch {
        // ignore
      }
      await hostA?.dispose();
      await hostB?.dispose();
      await listener.close();
      rootA.cleanup();
      rootB.cleanup();
    }
  });

  it("parks a connection that arrives while no host owns the listener and replays its hello to the next host", async () => {
    const root = createTempProjectRoot();
    const tokenPath = path.join(root.projectRoot, "shared-bootstrap-token");
    const listener = createSharedSyncListener({ bindHost: "127.0.0.1" });
    let client: WebSocket | null = null;
    let host: ReturnType<typeof createSyncHostService> | null = null;
    try {
      const port = await listener.ensureListening([0]);
      // No host service attached yet: the socket is parked and its frames buffered.
      client = new WebSocket(`ws://127.0.0.1:${port}`);
      const { envelopes, closeEvents } = trackClientEnvelopes(client);
      await new Promise<void>((resolve, reject) => {
        client!.once("open", () => resolve());
        client!.once("error", reject);
      });
      const hostArgs = createHandoffHostArgs(root.projectRoot, tokenPath, {
        siteId: "site-a",
        dbVersion: 0,
        changes: [],
      });
      // The bootstrap token file is created by the host; pre-create it via a
      // throwaway self-owned host so the parked hello can carry a valid token.
      const tokenSeedHost = createSyncHostService({
        ...hostArgs,
        port: 0,
      } as unknown as Parameters<typeof createSyncHostService>[0]);
      const token = tokenSeedHost.getBootstrapToken();
      await tokenSeedHost.dispose();
      sendHello(client, token);
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(envelopes).toEqual([]);

      host = createSyncHostService({
        ...hostArgs,
        sharedListener: listener,
      } as unknown as Parameters<typeof createSyncHostService>[0]);
      await host.waitUntilListening();
      await waitForValue(
        () => envelopes.find((envelope) => envelope.type === "hello_ok"),
        "hello_ok replayed after adoption",
      );
      expect(closeEvents).toEqual([]);
    } finally {
      try {
        client?.close();
      } catch {
        // ignore
      }
      await host?.dispose();
      await listener.close();
      root.cleanup();
    }
  });

  it("parks new connections during handler handoff instead of dispatching them to the fallback handler", async () => {
    // The grace is also the handoff window, timed from the detach: it must
    // outlast a slow runner's connect, which this test does not time.
    const listener = createSharedSyncListener({ bindHost: "127.0.0.1", parkedPeerGraceMs: 30_000 });
    const fallbackHandler = vi.fn((connection: { ws: WebSocket }) => {
      connection.ws.close(4010, "Fallback claimed socket");
    });
    const primaryHandler = vi.fn((connection: { ws: WebSocket }) => {
      connection.ws.close(4011, "Primary claimed socket");
    });
    let client: WebSocket | null = null;

    try {
      const port = await listener.ensureListening([0]);
      const detachPrimary = listener.setConnectionHandler(primaryHandler);
      listener.setFallbackConnectionHandler(fallbackHandler);
      detachPrimary();

      client = new WebSocket(`ws://127.0.0.1:${port}`);
      const { closeEvents } = trackClientEnvelopes(client);
      await new Promise<void>((resolve, reject) => {
        client!.once("open", () => resolve());
        client!.once("error", reject);
      });
      client.send("hello-during-handoff");
      // Frames arrive in order, so the pong comes back only after the server
      // has handled the message before it.
      const pong = new Promise<void>((resolve) => client!.once("pong", () => resolve()));
      client.ping();
      await pong;

      expect(primaryHandler).not.toHaveBeenCalled();
      expect(fallbackHandler).not.toHaveBeenCalled();
      const parkedPeers = listener.takePeers();
      expect(parkedPeers).toHaveLength(1);
      expect(parkedPeers[0]?.bufferedMessages).toHaveLength(1);
      expect(wsDataToText(parkedPeers[0]!.bufferedMessages![0]!.data)).toBe("hello-during-handoff");
      expect(closeEvents).toEqual([]);
    } finally {
      try {
        client?.close();
      } catch {
        // ignore
      }
      await listener.close();
    }
  });

  it("closes parked peers with 4002 when no host adopts them in time", async () => {
    const listener = createSharedSyncListener({ bindHost: "127.0.0.1", parkedPeerGraceMs: 150 });
    let client: WebSocket | null = null;
    try {
      const port = await listener.ensureListening([0]);
      expect(await listener.ensureListening([0])).toBe(port);
      client = new WebSocket(`ws://127.0.0.1:${port}`);
      const { closeEvents } = trackClientEnvelopes(client);
      await new Promise<void>((resolve, reject) => {
        client!.once("open", () => resolve());
        client!.once("error", reject);
      });
      const closeEvent = await waitForValue(
        () => closeEvents[0],
        "grace-period close",
      );
      expect(closeEvent.code).toBe(4002);
      expect(closeEvent.reason).toBe("Sync host changed projects");
    } finally {
      try {
        client?.close();
      } catch {
        // ignore
      }
      await listener.close();
    }
  });

  it("closes parked peers when buffered handoff frames exceed the byte budget", async () => {
    const listener = createSharedSyncListener({ bindHost: "127.0.0.1", parkedPeerGraceMs: 500 });
    const logger = createDiscoveryLogger();
    const loggedListener = createSharedSyncListener({
      logger,
      bindHost: "127.0.0.1",
      parkedPeerGraceMs: 500,
    });
    let client: WebSocket | null = null;
    try {
      await listener.close();
      const port = await loggedListener.ensureListening([0]);
      client = new WebSocket(`ws://127.0.0.1:${port}`);
      const { closeEvents } = trackClientEnvelopes(client);
      await new Promise<void>((resolve, reject) => {
        client!.once("open", () => resolve());
        client!.once("error", reject);
      });
      client.send(Buffer.alloc(600 * 1024, "x"));

      const closeEvent = await waitForValue(
        () => closeEvents[0],
        "parked byte-budget close",
      );
      expect(closeEvent.code).toBe(4002);
      expect(closeEvent.reason).toBe("Sync host handoff buffer exceeded");
      expect(logger.warn).toHaveBeenCalledWith(
        "sync_listener.parked_peer_buffer_overflow",
        expect.objectContaining({ nextMessageBytes: 600 * 1024 }),
      );
    } finally {
      try {
        client?.close();
      } catch {
        // ignore
      }
      await loggedListener.close();
    }
  });
});

describe("shared listener waitUntilListening loopback verdict", () => {
  beforeEach(() => {
    publishMock.mockReset();
    spawnMock.mockReset();
    bonjourDestroyMock.mockReset();
    bonjourConstructorMock.mockReset();
    spawnMock.mockImplementation(() => ({ kill: vi.fn(), once: vi.fn(), unref: vi.fn() }));
    bonjourConstructorMock.mockImplementation(() => ({
      publish: publishMock,
      destroy: bonjourDestroyMock,
    }));
    publishMock.mockImplementation(() => ({ on: vi.fn(), stop: vi.fn() }));
  });

  // A program holding 127.0.0.1:<port> costs only the Tailscale route (Serve
  // forwards to loopback). Relay pipes arrive in process and LAN reaches the
  // wildcard bind, so the host keeps hosting; refusing to host here once took
  // every route down at once.
  it("keeps hosting through a post-bind loopback shadow and records it", async () => {
    const { projectRoot, cleanup } = createTempProjectRoot();
    let probeOk = true;
    const loopbackProbe = vi.fn(async (
      port: number,
      expectedNonce: string,
    ): Promise<SyncLoopbackProbeResult> => probeOk
      ? {
          ok: true,
          port,
          statusCode: 426,
          statusMessage: "Upgrade Required",
          markerValue: expectedNonce,
          checkedAt: new Date().toISOString(),
          reason: null,
        }
      : {
          ok: false,
          port,
          statusCode: 426,
          statusMessage: "Upgrade Required",
          markerValue: "post-bind-shadow",
          checkedAt: new Date().toISOString(),
          reason: "post-bind shadow presented a different loopback identity",
        });
    const listener = createSharedSyncListener({
      bindHost: "127.0.0.1",
      loopbackProbe,
      inspectPort: (port) => ({ port, holders: [] }),
    });
    const boundPort = await listener.ensureListening([0]);
    const bindProbeCalls = loopbackProbe.mock.calls.length;
    probeOk = false;
    const host = createSyncHostService({
      ...createHostArgs(projectRoot, [createDiscoveryProject({ id: "project-1" })]),
      sharedListener: listener,
    } as unknown as Parameters<typeof createSyncHostService>[0]);

    try {
      await expect(host.waitUntilListening()).resolves.toBe(boundPort);
      expect(loopbackProbe.mock.calls.length).toBeGreaterThan(bindProbeCalls);
      expect(host.getLoopbackValidationStatus()).toMatchObject({
        port: boundPort,
        loopbackAdeValidated: false,
        reason: expect.stringMatching(/post-bind shadow/),
      });
    } finally {
      await host.dispose();
      await listener.close();
      cleanup();
    }
  });
});

describe("sync host reliability guards", () => {
  beforeEach(() => {
    publishMock.mockReset();
    spawnMock.mockReset();
    bonjourDestroyMock.mockReset();
    bonjourConstructorMock.mockReset();
    spawnMock.mockImplementation(() => ({ kill: vi.fn(), once: vi.fn(), unref: vi.fn() }));
  });

  function createReliabilityHost(
    projectRoot: string,
    overrides: Partial<Parameters<typeof createSyncHostService>[0]> = {},
  ) {
    const project = createDiscoveryProject({
      id: "project-1",
      rootPath: projectRoot,
      isOpen: true,
    });
    const base = createHostArgs(projectRoot, [project]);
    return createSyncHostService({
      ...base,
      projectId: "project-1",
      db: {
        sync: {
          getSiteId: () => "site-host-reliability",
          getDbVersion: () => 0,
          exportChangesSince: () => [],
          applyChanges: () => ({ appliedCount: 0 }),
          discardUnpublishedChangesForTables: () => {},
        },
      },
      deviceRegistryService: {
        ...base.deviceRegistryService,
        upsertPeerMetadata: vi.fn(),
      },
      ...overrides,
    } as unknown as Parameters<typeof createSyncHostService>[0]);
  }

  // The relay readiness self-probe bridges into the sync host and disconnects
  // without ever speaking the protocol, on every poll. Logging that at info
  // made routine probe traffic indistinguishable at a glance from a peer that
  // tried to authenticate and was rejected.
  it("logs a peer that closed without sending a frame at debug", async () => {
    const { projectRoot, cleanup } = createTempProjectRoot();
    const logger = createDiscoveryLogger();
    const host = createReliabilityHost(projectRoot, { logger });
    try {
      const port = await host.waitUntilListening();
      const ws = new WebSocket(`ws://127.0.0.1:${port}`);
      await new Promise<void>((resolve, reject) => {
        ws.once("open", () => resolve());
        ws.once("error", reject);
      });
      ws.close(4000, "self probe complete");

      await vi.waitFor(() => expect(logger.debug).toHaveBeenCalledWith(
        "sync_host.peer_closed_without_frames",
        expect.objectContaining({
          authenticated: false,
          reason: "self probe complete",
        }),
      ));
      expect(logger.info).not.toHaveBeenCalledWith(
        "sync_host.peer_closed",
        expect.anything(),
      );
    } finally {
      await host.dispose();
      cleanup();
    }
  });

  it("serializes project switch handling without deadlocking later peer messages", async () => {
    const { projectRoot, cleanup } = createTempProjectRoot();
    const project = createDiscoveryProject({
      id: "project-1",
      rootPath: projectRoot,
      isOpen: true,
    });
    const prepareProjectConnection = vi.fn(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
      return { ok: true, project, connection: null };
    });
    const completeProjectConnection = vi.fn(async () => {});
    const host = createReliabilityHost(projectRoot, {
      projectCatalogProvider: {
        listProjects: vi.fn(async () => ({ projects: [project] })),
        prepareProjectConnection,
        completeProjectConnection,
      },
    });
    let peer: Awaited<ReturnType<typeof connectPeer>> | null = null;
    try {
      const port = await host.waitUntilListening();
      peer = await connectPeer(port, host.getBootstrapToken(), "ios-project-switch");

      peer.ws.send(encodeSyncEnvelope({
        type: "project_switch_request",
        requestId: "switch-serialized",
        payload: { projectId: "project-1" },
      }));
      peer.ws.send(encodeSyncEnvelope({
        type: "project_catalog_request",
        requestId: "catalog-after-switch",
        payload: {},
      }));

      const switchResult = await waitForEnvelope(peer.envelopes, "project_switch_result", "switch-serialized");
      const catalog = await waitForEnvelope(peer.envelopes, "project_catalog", "catalog-after-switch");
      expect(switchResult.payload).toMatchObject({ ok: true });
      expect((catalog.payload as SyncProjectCatalogPayload).projects.map((entry) => entry.id)).toEqual(["project-1"]);
      expect(completeProjectConnection).toHaveBeenCalledTimes(1);
    } finally {
      try {
        peer?.ws.close();
      } catch {
        // ignore
      }
      await host.dispose();
      cleanup();
    }
  });

  it("completes a prepared project switch even when result delivery fails", async () => {
    const { projectRoot, cleanup } = createTempProjectRoot();
    const project = createDiscoveryProject({
      id: "project-1",
      rootPath: projectRoot,
      isOpen: true,
    });
    const completeProjectConnection = vi.fn(async () => {});
    const host = createReliabilityHost(projectRoot, {
      projectCatalogProvider: {
        listProjects: vi.fn(async () => ({ projects: [project] })),
        prepareProjectConnection: vi.fn(async () => ({ ok: true, project, connection: null })),
        completeProjectConnection,
      },
    });
    let peer: Awaited<ReturnType<typeof connectPeer>> | null = null;
    let bufferedAmountSpy: { mockRestore(): void } | null = null;
    try {
      const port = await host.waitUntilListening();
      peer = await connectPeer(port, host.getBootstrapToken(), "ios-project-switch-stall");
      bufferedAmountSpy = vi
        .spyOn(WebSocket.prototype, "bufferedAmount", "get")
        .mockReturnValue(17 * 1024 * 1024);

      peer.ws.send(encodeSyncEnvelope({
        type: "project_switch_request",
        requestId: "switch-stalled",
        payload: { projectId: "project-1" },
      }));

      await waitForValue(
        () => completeProjectConnection.mock.calls[0],
        "project switch completion after send failure",
      );
      expect(completeProjectConnection).toHaveBeenCalledWith(
        { projectId: "project-1" },
        expect.objectContaining({ ok: true }),
      );
    } finally {
      bufferedAmountSpy?.mockRestore();
      try {
        peer?.ws.close();
      } catch {
        // ignore
      }
      await host.dispose();
      cleanup();
    }
  });

  it("closes peers instead of queueing required sends beyond the byte budget", async () => {
    const { projectRoot, cleanup } = createTempProjectRoot();
    const host = createReliabilityHost(projectRoot);
    let peer: Awaited<ReturnType<typeof connectPeer>> | null = null;
    let bufferedAmountSpy: { mockRestore(): void } | null = null;
    try {
      const port = await host.waitUntilListening();
      peer = await connectPeer(port, host.getBootstrapToken(), "ios-required-backpressure");
      bufferedAmountSpy = vi
        .spyOn(WebSocket.prototype, "bufferedAmount", "get")
        .mockReturnValue(17 * 1024 * 1024);

      peer.ws.send(encodeSyncEnvelope({
        type: "file_request",
        requestId: "required-backpressure",
        payload: { action: "listWorkspaces", args: {} },
      }));

      const closeEvent = await waitForValue(
        () => peer?.closeEvents[0],
        "required-send backpressure close",
      );
      expect(closeEvent.code).toBe(4001);
      expect(closeEvent.reason).toBe("Required sync response backpressured");
    } finally {
      bufferedAmountSpy?.mockRestore();
      try {
        peer?.ws.close();
      } catch {
        // ignore
      }
      await host.dispose();
      cleanup();
    }
	  });

  // The incident: one `prs.refresh` reply was 17 MB on its own, the host closed
  // the socket with 4001, the phone reconnected and asked again, forever.
  it("answers an oversized command result with result_too_large and keeps the peer open", async () => {
    const { projectRoot, cleanup } = createTempProjectRoot();
    const logger = createDiscoveryLogger();
    const hugeTitle = "x".repeat(13 * 1024 * 1024);
    const listAll = vi.fn()
      .mockResolvedValueOnce([{ id: "pr-1", title: hugeTitle }])
      .mockResolvedValue([{ id: "pr-1", title: "small" }]);
    const base = createHostArgs(projectRoot, []);
    const host = createReliabilityHost(projectRoot, { logger, prService: { ...base.prService, listAll } } as never);
    let peer: Awaited<ReturnType<typeof connectPeer>> | null = null;
    try {
      const port = await host.waitUntilListening();
      peer = await connectPeer(port, host.getBootstrapToken(), "ios-oversized-result");
      const sendList = (id: string) => peer!.ws.send(encodeSyncEnvelope({
        type: "command",
        requestId: id,
        projectId: "project-1",
        payload: { commandId: id, projectId: "project-1", action: "prs.list", args: {} } satisfies SyncCommandPayload,
      }));

      sendList("oversized-list");
      const failed = await waitForEnvelope(peer.envelopes, "command_result", "oversized-list");
      expect(failed.payload).toMatchObject({
        commandId: "oversized-list",
        ok: false,
        error: {
          code: "result_too_large",
          limitBytes: 12 * 1024 * 1024,
          bytes: expect.any(Number),
          message: expect.stringContaining("prs.list"),
        },
      });

      sendList("follow-up-list");
      const ok = await waitForEnvelope(peer.envelopes, "command_result", "follow-up-list");
      expect(ok.payload).toMatchObject({ ok: true, result: [{ id: "pr-1", title: "small" }] });
      expect(peer.closeEvents).toEqual([]);
      expect(peer.ws.readyState).toBe(WebSocket.OPEN);
    } finally {
      try {
        peer?.ws.close();
      } catch {
        // ignore
      }
      await host.dispose();
      cleanup();
    }
  });

  it("fails a reply that does not fit the send budget without closing the peer", async () => {
    const { projectRoot, cleanup } = createTempProjectRoot();
    const logger = createDiscoveryLogger();
    const listAll = vi.fn().mockResolvedValue([{ id: "pr-1", title: "y".repeat(2 * 1024 * 1024) }]);
    const base = createHostArgs(projectRoot, []);
    const host = createReliabilityHost(projectRoot, { logger, prService: { ...base.prService, listAll } } as never);
    let peer: Awaited<ReturnType<typeof connectPeer>> | null = null;
    let bufferedAmountSpy: { mockRestore(): void } | null = null;
    try {
      const port = await host.waitUntilListening();
      peer = await connectPeer(port, host.getBootstrapToken(), "ios-reply-does-not-fit");
      // The client is draining (not backpressured for long), but 15 MiB is
      // already queued, so a 2 MiB reply cannot fit the 16 MiB budget.
      bufferedAmountSpy = vi
        .spyOn(WebSocket.prototype, "bufferedAmount", "get")
        .mockReturnValue(15 * 1024 * 1024);

      peer.ws.send(encodeSyncEnvelope({
        type: "command",
        requestId: "does-not-fit",
        projectId: "project-1",
        payload: { commandId: "does-not-fit", projectId: "project-1", action: "prs.list", args: {} } satisfies SyncCommandPayload,
      }));

      const failed = await waitForEnvelope(peer.envelopes, "command_result", "does-not-fit");
      expect(failed.payload).toMatchObject({
        commandId: "does-not-fit",
        ok: false,
        error: { code: "result_too_large", limitBytes: 1024 * 1024 },
      });
      expect(logger.warn).toHaveBeenCalledWith("sync_host.required_send_oversized", expect.objectContaining({
        type: "command_result",
        action: "prs.list",
        requestId: "does-not-fit",
        repliedWithError: true,
      }));
      expect(logger.warn).not.toHaveBeenCalledWith("sync_host.required_send_backpressured", expect.anything());
      expect(peer.closeEvents).toEqual([]);
    } finally {
      bufferedAmountSpy?.mockRestore();
      try {
        peer?.ws.close();
      } catch {
        // ignore
      }
      await host.dispose();
      cleanup();
    }
  });

  it("closes peers instead of dropping project catalog chunks under backpressure", async () => {
    const { projectRoot, cleanup } = createTempProjectRoot();
    const host = createReliabilityHost(projectRoot);
    let peer: Awaited<ReturnType<typeof connectPeer>> | null = null;
    let bufferedAmountSpy: { mockRestore(): void } | null = null;
    try {
      const port = await host.waitUntilListening();
      peer = await connectPeer(port, host.getBootstrapToken(), "ios-catalog-backpressure");
      bufferedAmountSpy = vi
        .spyOn(WebSocket.prototype, "bufferedAmount", "get")
        .mockReturnValue(17 * 1024 * 1024);

      peer.ws.send(encodeSyncEnvelope({
        type: "project_catalog_request",
        requestId: "catalog-backpressure",
        payload: {},
      }));

      const closeEvent = await waitForValue(
        () => peer?.closeEvents[0],
        "project catalog required-send backpressure close",
      );
      expect(closeEvent.code).toBe(4001);
      expect(closeEvent.reason).toBe("Required sync response backpressured");
    } finally {
      bufferedAmountSpy?.mockRestore();
      try {
        peer?.ws.close();
      } catch {
        // ignore
      }
      await host.dispose();
      cleanup();
    }
  });

  it("processes heartbeat pongs while a long command is still queued", async () => {
    vi.useFakeTimers();
    const { projectRoot, cleanup } = createTempProjectRoot();
    const sendMessage = vi.fn((): Promise<void> => new Promise<void>(() => {}));
    const host = createReliabilityHost(projectRoot, {
      heartbeatIntervalMs: 5_000,
      agentChatService: {
        sendMessage,
        subscribeToEvents: vi.fn(() => vi.fn()),
      } as unknown as Parameters<typeof createSyncHostService>[0]["agentChatService"],
    });
    let peer: ReturnType<typeof trackClientEnvelopes> & { ws: WebSocket } | null = null;
    const waitForTrackedEnvelope = (
      tracked: ReturnType<typeof trackClientEnvelopes>,
      predicate: (envelope: ParsedSyncEnvelope) => boolean,
      _label: string,
    ): Promise<ParsedSyncEnvelope> => {
      const existing = tracked.envelopes.find(predicate);
      if (existing) return Promise.resolve(existing);
      return new Promise((resolve) => {
        const cleanupListener = () => {
          peer?.ws.off("message", onMessage);
        };
        const onMessage = () => {
          const match = tracked.envelopes.find(predicate);
          if (!match) return;
          cleanupListener();
          resolve(match);
        };
        peer?.ws.on("message", onMessage);
      });
    };
    try {
      const port = await host.waitUntilListening();
      const ws = new WebSocket(`ws://127.0.0.1:${port}`);
      const tracked = trackClientEnvelopes(ws);
      peer = { ws, ...tracked };
      await new Promise<void>((resolve, reject) => {
        ws.once("open", () => resolve());
        ws.once("error", reject);
      });
      const helloOk = waitForTrackedEnvelope(tracked, (envelope) => envelope.type === "hello_ok", "hello_ok");
      ws.send(encodeSyncEnvelope({
        type: "hello",
        payload: {
          peer: {
            deviceId: "desktop-heartbeat",
            deviceName: "Desktop heartbeat",
            platform: "macOS",
            deviceType: "desktop",
            siteId: "desktop-heartbeat-site",
            dbVersion: 0,
          },
          auth: { kind: "bootstrap", token: host.getBootstrapToken() },
        },
      }));
      await helloOk;

      const commandAck = waitForTrackedEnvelope(
        tracked,
        (envelope) => envelope.type === "command_ack" && envelope.requestId === "long-command",
        "long command ack",
      );
      ws.send(encodeSyncEnvelope({
        type: "command",
        requestId: "long-command",
        projectId: "project-1",
        payload: {
          commandId: "long-command",
          action: "chat.send",
          projectId: "project-1",
          args: {
            sessionId: "session-1",
            text: "hello",
          },
        },
      }));
      await commandAck;

      const ping = waitForTrackedEnvelope(
        tracked,
        (envelope) => envelope.type === "heartbeat" && (envelope.payload as { kind?: string } | null)?.kind === "ping",
        "heartbeat ping",
      );
      await vi.advanceTimersByTimeAsync(5_000);
      const pingEnvelope = await ping;
      ws.send(encodeSyncEnvelope({
        type: "heartbeat",
        payload: {
          kind: "pong",
          sentAt: (pingEnvelope.payload as { sentAt?: string }).sentAt,
        },
      }));

      await vi.advanceTimersByTimeAsync(10_000);
      await Promise.resolve();
      expect(tracked.closeEvents).toEqual([]);
      expect(sendMessage).toHaveBeenCalledTimes(1);
    } finally {
      try {
        peer?.ws.close();
      } catch {
        // ignore
      }
      await host.dispose();
      cleanup();
      vi.useRealTimers();
    }
  });

  // ADE-123: a write past its budget used to close the socket (4002), failing
  // every other request on it while the write went on. Now the socket stays,
  // the requests behind it are answered, and the write's real outcome reaches
  // the original request, a resend on the same socket and one from a
  // replacement connection, exactly once.
  it("keeps a slow write's socket open, answers its neighbours, and completes it exactly once", async () => {
    const { projectRoot, cleanup } = createTempProjectRoot();
    const logger = createDiscoveryLogger();
    let releaseSendMessage!: () => void;
    const sendMessageGate = new Promise<void>((resolve) => { releaseSendMessage = resolve; });
    const sendMessage = vi.fn(async () => { await sendMessageGate; });
    const host = createReliabilityHost(projectRoot, {
      logger,
      messageTimeoutMs: 100,
      agentChatService: {
        sendMessage,
        subscribeToEvents: vi.fn(() => vi.fn()),
      } as unknown as Parameters<typeof createSyncHostService>[0]["agentChatService"],
    });
    let peer: Awaited<ReturnType<typeof connectPeer>> | null = null;
    let replacement: Awaited<ReturnType<typeof connectPeer>> | null = null;
    const sendCommand = (client: Awaited<ReturnType<typeof connectPeer>>, requestId: string): void => {
      client.ws.send(encodeSyncEnvelope({
        type: "command",
        requestId,
        projectId: "project-1",
        payload: {
          commandId: "hung-command",
          action: "chat.send",
          projectId: "project-1",
          args: {
            sessionId: "session-1",
            text: "hello",
          },
        },
      }));
    };
    try {
      const port = await host.waitUntilListening();
      peer = await connectPeer(port, host.getBootstrapToken(), "desktop-timeout");

      sendCommand(peer, "hung-command");
      await waitForEnvelope(peer.envelopes, "command_ack", "hung-command");

      peer.ws.send(encodeSyncEnvelope({
        type: "project_catalog_request",
        requestId: "catalog-after-timeout",
        payload: {},
      }));

      // The request behind the slow write is answered once the write's queue hold ends.
      await waitForValue(
        () => peer?.envelopes.find((envelope) => envelope.requestId === "catalog-after-timeout"),
        "catalog answered behind a slow write",
      );
      await waitForValue(
        () => logger.info.mock.calls.find(([event]) => event === "sync_host.command_still_running") ?? null,
        "command past its budget",
      );
      expect(logger.info).toHaveBeenCalledWith("sync_host.command_still_running", expect.objectContaining({
        action: "chat.send",
      }));
      expect(logger.warn).not.toHaveBeenCalledWith("sync_host.command_timed_out", expect.anything());
      // A write past its budget is not failed: no error result, no close.
      expect(peer.envelopes.some((envelope) => envelope.type === "command_result" && envelope.requestId === "hung-command")).toBe(false);
      expect(peer.closeEvents).toEqual([]);

      // A resend on the same socket joins the running write.
      sendCommand(peer, "hung-command-same-socket");
      await waitForEnvelope(peer.envelopes, "command_ack", "hung-command-same-socket");
      expect(sendMessage).toHaveBeenCalledTimes(1);
      releaseSendMessage();
      for (const requestId of ["hung-command", "hung-command-same-socket"]) {
        await expect(waitForEnvelope(peer.envelopes, "command_result", requestId)).resolves.toMatchObject({
          payload: { commandId: "hung-command", ok: true, result: { ok: true } },
        });
      }
      expect(peer.closeEvents).toEqual([]);

      // A phone that reconnected (a replacement connection of the same device) gets the outcome replayed.
      replacement = await connectPeer(port, host.getBootstrapToken(), "desktop-timeout");
      sendCommand(replacement, "hung-command-retry");
      await expect(waitForEnvelope(
        replacement.envelopes,
        "command_result",
        "hung-command-retry",
      )).resolves.toMatchObject({
        payload: {
          commandId: "hung-command",
          ok: true,
          result: { ok: true },
        },
      });

      sendCommand(replacement, "hung-command-replay");
      await waitForEnvelope(replacement.envelopes, "command_ack", "hung-command-replay");
      await expect(waitForEnvelope(
        replacement.envelopes,
        "command_result",
        "hung-command-replay",
      )).resolves.toMatchObject({ payload: { commandId: "hung-command", ok: true } });
      expect(sendMessage).toHaveBeenCalledTimes(1);
    } finally {
      releaseSendMessage();
      try {
        peer?.ws.close();
        replacement?.ws.close();
      } catch {
        // ignore
      }
      await host.dispose();
      cleanup();
    }
  });

  // A read past its budget: aborted, answered with a timeout for that request
  // alone, the socket kept, and a resend of the same id runs the read again
  // (the first run, which ignored its abort, finishes late in between).
  it("aborts a read past its budget and answers only that request, keeping the socket", async () => {
    const { projectRoot, cleanup } = createTempProjectRoot();
    const logger = createDiscoveryLogger();
    let markAborted!: () => void;
    const aborted = new Promise<void>((resolve) => { markAborted = resolve; });
    // The first run ignores its abort and finishes late; later runs answer at once.
    let finishLate!: () => void;
    const execute = vi.fn((
      payload: SyncCommandPayload,
      context?: { signal?: AbortSignal },
    ): Promise<unknown> => {
      if (payload.action === "lanes.list" && execute.mock.calls.length > 1) return Promise.resolve([]);
      return new Promise((resolve) => {
        finishLate = () => resolve([{ id: "late" }]);
        const onAbort = () => markAborted();
        if (context?.signal?.aborted) onAbort();
        else context?.signal?.addEventListener("abort", onAbort, { once: true });
      });
    });
    const host = createReliabilityHost(projectRoot, {
      logger,
      messageTimeoutMs: 100,
      remoteCommandExecutor: { execute },
    });
    let peer: Awaited<ReturnType<typeof connectPeer>> | null = null;
    try {
      peer = await connectPeer(
        await host.waitUntilListening(),
        host.getBootstrapToken(),
        "ios-command-timeout-abort",
      );
      peer.ws.send(encodeSyncEnvelope({
        type: "command",
        requestId: "timeout-abort",
        projectId: "project-2",
        payload: {
          commandId: "timeout-abort",
          action: "lanes.list",
          projectId: "project-2",
          args: {},
        },
      }));
      await waitForEnvelope(peer.envelopes, "command_ack", "timeout-abort");
      await aborted;
      expect(execute.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
      expect(logger.warn).toHaveBeenCalledWith("sync_host.command_timed_out", {
        action: "lanes.list",
        durationMs: expect.any(Number),
        peerKind: "mobile",
        timedOut: true,
        stillRunning: false,
      });
      await expect(waitForEnvelope(peer.envelopes, "command_result", "timeout-abort")).resolves.toMatchObject({
        payload: { commandId: "timeout-abort", ok: false, error: { code: "command_timeout" } },
      });
      finishLate();
      // The same id again runs the read again (a timeout is not replayed).
      peer.ws.send(encodeSyncEnvelope({
        type: "command",
        requestId: "timeout-abort-again",
        projectId: "project-2",
        payload: { commandId: "timeout-abort", action: "lanes.list", projectId: "project-2", args: {} },
      }));
      await expect(waitForEnvelope(peer.envelopes, "command_result", "timeout-abort-again")).resolves.toMatchObject({
        payload: { commandId: "timeout-abort", ok: true },
      });
      expect(execute).toHaveBeenCalledTimes(2);
      expect(peer.closeEvents).toEqual([]);
    } finally {
      peer?.ws.close();
      await host.dispose();
      cleanup();
    }
  });

  // Real sockets with the host's timers on fake time: a client message still
  // arrives as I/O, so it is waited for on the socket and the host is given a
  // few real turns of the event loop to handle it.
  const FAKE_HOST_TIMERS: Parameters<typeof vi.useFakeTimers>[0] = { toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] };
  const hostTurns = async (): Promise<void> => {
    for (let i = 0; i < 30; i += 1) await new Promise<void>((resolve) => setImmediate(resolve));
  };
  const envelopeOn = (
    client: { ws: WebSocket; envelopes: ParsedSyncEnvelope[] },
    type: string,
    requestId: string,
  ): Promise<ParsedSyncEnvelope> => new Promise((resolve) => {
    const find = (): boolean => {
      const match = client.envelopes.find((envelope) => envelope.type === type && envelope.requestId === requestId);
      if (!match) return false;
      client.ws.off("message", find);
      resolve(match);
      return true;
    };
    if (!find()) client.ws.on("message", find);
  });
  const sendChat = (client: { ws: WebSocket }, requestId: string, text: string): void => {
    client.ws.send(encodeSyncEnvelope({
      type: "command",
      requestId,
      projectId: "project-1",
      payload: { commandId: requestId, action: "chat.send", projectId: "project-1", args: { sessionId: "session-1", text } },
    }));
  };

  // A peer's writes run in order inside their budget: a write that takes 20 s
  // (a commit with slow hooks) holds the next one (a push) until it lands. At
  // its budget a write releases the queue and is still answered once, with its
  // real outcome, when it lands.
  it("runs one peer's writes in order inside their budget and releases the queue only at the budget", async () => {
    const { projectRoot, cleanup } = createTempProjectRoot();
    const logger = createDiscoveryLogger();
    const gates = new Map<string, () => void>();
    const started: string[] = [];
    const sendMessage = vi.fn((args: { text?: string }) => {
      const text = String(args?.text ?? "");
      started.push(text);
      if (text === "second") return Promise.resolve();
      return new Promise<void>((resolve) => gates.set(text, resolve));
    });
    const host = createReliabilityHost(projectRoot, {
      logger,
      messageTimeoutMs: 60_000,
      agentChatService: {
        sendMessage,
        subscribeToEvents: vi.fn(() => vi.fn()),
      } as unknown as Parameters<typeof createSyncHostService>[0]["agentChatService"],
    });
    let peer: Awaited<ReturnType<typeof connectPeer>> | null = null;
    try {
      peer = await connectPeer(await host.waitUntilListening(), host.getBootstrapToken(), "desktop-write-order");
      vi.useFakeTimers(FAKE_HOST_TIMERS);

      sendChat(peer, "w1", "first");
      await envelopeOn(peer, "command_ack", "w1");
      sendChat(peer, "w2", "second");
      await hostTurns();
      await vi.advanceTimersByTimeAsync(20_000);
      await hostTurns();
      // Inside the first write's budget the second has not started.
      expect(started).toEqual(["first"]);
      gates.get("first")!();
      await envelopeOn(peer, "command_result", "w1");
      await envelopeOn(peer, "command_result", "w2");
      expect(started).toEqual(["first", "second"]);
      const resultOrder = peer.envelopes.filter((envelope) => envelope.type === "command_result").map((envelope) => envelope.requestId);
      expect(resultOrder).toEqual(["w1", "w2"]);

      // A write past its budget: the request behind it waits for the budget, then goes on.
      sendChat(peer, "w3", "slow");
      await envelopeOn(peer, "command_ack", "w3");
      peer.ws.send(encodeSyncEnvelope({ type: "project_catalog_request", requestId: "catalog-behind-slow", payload: {} }));
      await hostTurns();
      await vi.advanceTimersByTimeAsync(30_000);
      await hostTurns();
      expect(peer.envelopes.some((envelope) => envelope.requestId === "catalog-behind-slow")).toBe(false);
      await vi.advanceTimersByTimeAsync(31_000);
      await envelopeOn(peer, "project_catalog", "catalog-behind-slow");
      expect(logger.info).toHaveBeenCalledWith("sync_host.command_still_running", expect.objectContaining({ action: "chat.send" }));
      expect(peer.envelopes.some((envelope) => envelope.type === "command_result" && envelope.requestId === "w3")).toBe(false);
      gates.get("slow")!();
      await expect(envelopeOn(peer, "command_result", "w3")).resolves.toMatchObject({ payload: { commandId: "w3", ok: true } });
      await hostTurns();
      expect(peer.envelopes.filter((envelope) => envelope.type === "command_result" && envelope.requestId === "w3")).toHaveLength(1);
      expect(peer.closeEvents).toEqual([]);
    } finally {
      vi.useRealTimers();
      for (const release of gates.values()) release();
      peer?.ws.close();
      await host.dispose();
      cleanup();
    }
  });

  // A long read holds its read slot until it settles or is aborted at its
  // budget, so MAX_CONCURRENT_PEER_READS long reads keep the next read waiting.
  it("counts a long read toward the peer's read cap until it settles or is aborted at its budget", async () => {
    const { projectRoot, cleanup } = createTempProjectRoot();
    const logger = createDiscoveryLogger();
    const execute = vi.fn((payload: SyncCommandPayload): Promise<unknown> => (
      payload.commandId === "read-last" ? Promise.resolve([]) : new Promise(() => {})
    ));
    const host = createReliabilityHost(projectRoot, {
      logger,
      messageTimeoutMs: 60_000,
      remoteCommandExecutor: { execute },
    });
    let peer: Awaited<ReturnType<typeof connectPeer>> | null = null;
    const sendRead = (requestId: string): void => {
      peer!.ws.send(encodeSyncEnvelope({
        type: "command",
        requestId,
        projectId: "project-2",
        payload: { commandId: requestId, action: "lanes.list", projectId: "project-2", args: {} },
      }));
    };
    try {
      peer = await connectPeer(await host.waitUntilListening(), host.getBootstrapToken(), "ios-read-cap");
      vi.useFakeTimers(FAKE_HOST_TIMERS);
      const longReads = Array.from({ length: MAX_CONCURRENT_PEER_READS }, (_, index) => `read-${index}`);
      for (const requestId of longReads) sendRead(requestId);
      for (const requestId of longReads) await envelopeOn(peer, "command_ack", requestId);
      sendRead("read-last");
      await hostTurns();
      await vi.advanceTimersByTimeAsync(30_000);
      await hostTurns();
      expect(execute).toHaveBeenCalledTimes(MAX_CONCURRENT_PEER_READS);
      await vi.advanceTimersByTimeAsync(31_000);
      for (const requestId of longReads) {
        await expect(envelopeOn(peer, "command_result", requestId)).resolves.toMatchObject({
          payload: { ok: false, error: { code: "command_timeout" } },
        });
      }
      await expect(envelopeOn(peer, "command_result", "read-last")).resolves.toMatchObject({ payload: { ok: true } });
      expect(execute).toHaveBeenCalledTimes(MAX_CONCURRENT_PEER_READS + 1);
    } finally {
      vi.useRealTimers();
      peer?.ws.close();
      await host.dispose();
      cleanup();
    }
  });

  it("aborts an opt-in remote command executor when its peer closes", async () => {
    const { projectRoot, cleanup } = createTempProjectRoot();
    let markAborted!: () => void;
    const aborted = new Promise<void>((resolve) => { markAborted = resolve; });
    const execute = vi.fn((
      _payload: SyncCommandPayload,
      context?: { signal?: AbortSignal },
    ): Promise<unknown> => new Promise((_resolve, reject) => {
      const onAbort = () => {
        markAborted();
        reject(context?.signal?.reason ?? new Error("aborted"));
      };
      if (context?.signal?.aborted) onAbort();
      else context?.signal?.addEventListener("abort", onAbort, { once: true });
    }));
    const host = createReliabilityHost(projectRoot, {
      messageTimeoutMs: 5_000,
      remoteCommandExecutor: { execute },
    });
    let peer: Awaited<ReturnType<typeof connectPeer>> | null = null;
    try {
      peer = await connectPeer(
        await host.waitUntilListening(),
        host.getBootstrapToken(),
        "ios-command-close-abort",
      );
      peer.ws.send(encodeSyncEnvelope({
        type: "command",
        requestId: "close-abort",
        projectId: "project-2",
        payload: {
          commandId: "close-abort",
          action: "lanes.list",
          projectId: "project-2",
          args: {},
        },
      }));
      await waitForEnvelope(peer.envelopes, "command_ack", "close-abort");
      peer.ws.close();
      await aborted;
      expect(execute).toHaveBeenCalledTimes(1);
    } finally {
      peer?.ws.close();
      await host.dispose();
      cleanup();
    }
  });

  it("warns when a completed command exceeds the slow-command threshold", async () => {
    const { projectRoot, cleanup } = createTempProjectRoot();
    const logger = createDiscoveryLogger();
    const execute = vi.fn(async () => {
      await new Promise((resolve) => setTimeout(resolve, 25));
      return { ok: true };
    });
    const host = createReliabilityHost(projectRoot, {
      logger,
      slowCommandThresholdMs: 10,
      remoteCommandExecutor: { execute },
    });
    let peer: Awaited<ReturnType<typeof connectPeer>> | null = null;
    try {
      peer = await connectPeer(
        await host.waitUntilListening(),
        host.getBootstrapToken(),
        "desktop-slow-command",
        { platform: "macOS", deviceType: "desktop" },
      );
      peer.ws.send(encodeSyncEnvelope({
        type: "command",
        requestId: "slow-command",
        projectId: "project-2",
        payload: {
          commandId: "slow-command",
          action: "lanes.list",
          projectId: "project-2",
          args: {},
        },
      }));
      await waitForEnvelope(peer.envelopes, "command_result", "slow-command");
      expect(logger.warn).toHaveBeenCalledWith("sync_host.command_slow", {
        action: "lanes.list",
        durationMs: expect.any(Number),
        peerKind: "desktop",
      });
      const slowFields = logger.warn.mock.calls.find(
        ([event]) => event === "sync_host.command_slow",
      )?.[1];
      expect(slowFields?.durationMs).toBeGreaterThanOrEqual(10);
      expect(slowFields).not.toHaveProperty("args");
      expect(slowFields).not.toHaveProperty("payload");
    } finally {
      peer?.ws.close();
      await host.dispose();
      cleanup();
    }
  });

  it("routes a file request for another open project through its owning project executor", async () => {
    const { projectRoot, cleanup } = createTempProjectRoot();
    const getIfBooted = vi.fn().mockResolvedValueOnce({}).mockResolvedValueOnce(null);
    const executeFileRequest = vi.fn(async (
      projectId: string,
      request: SyncFileRequest,
      context: { isMobile: boolean },
    ) => ({
      projectId,
      action: request.action,
      isMobile: context.isMobile,
    }));
    const host = createReliabilityHost(projectRoot, {
      remoteCommandExecutor: { executeFileRequest } as never,
      projectScopes: { getIfBooted },
    });
    let peer: Awaited<ReturnType<typeof connectPeer>> | null = null;
    try {
      peer = await connectPeer(await host.waitUntilListening(), host.getBootstrapToken(), "ios-other-project-file");
      const request = { action: "listWorkspaces", args: {} } as const;
      peer.ws.send(encodeSyncEnvelope({
        type: "file_request",
        requestId: "other-project-file",
        projectId: "project-2",
        payload: request,
      }));

      const response = await waitForEnvelope(peer.envelopes, "file_response", "other-project-file");
      expect(executeFileRequest).toHaveBeenCalledWith("project-2", request, { isMobile: true });
      expect(response.payload).toMatchObject({ ok: true, action: "listWorkspaces" });
      expect((response.payload as { result: unknown }).result).toEqual({
        projectId: "project-2",
        action: "listWorkspaces",
        isMobile: true,
      });

      peer.ws.send(encodeSyncEnvelope({
        type: "file_request",
        requestId: "unbooted-other-project-file",
        projectId: "project-2",
        payload: request,
      }));
      const rejected = await waitForEnvelope(peer.envelopes, "file_response", "unbooted-other-project-file");
      expect(rejected.payload).toMatchObject({ ok: false, error: { code: "project_mismatch" } });
      expect(getIfBooted).toHaveBeenCalledTimes(2);
      expect(executeFileRequest).toHaveBeenCalledTimes(1);
    } finally {
      peer?.ws.close();
      await host.dispose();
      cleanup();
    }
  });

  it("keeps external workspaces and artifact/watch actions unavailable on mobile file requests", async () => {
    const readFile = vi.fn();
    const externalFileService = {
      listWorkspaces: vi.fn(() => [{ id: "external-1", kind: "external" }]),
      readFile,
    };
    await expect(runSyncFileServiceRequest(externalFileService as never, {
      action: "readFile",
      args: { workspaceId: "external-1", path: "private.txt" },
    }, { isMobile: true })).rejects.toThrow(/External local files are not available on mobile/);
    expect(readFile).not.toHaveBeenCalled();

    const localFileService = { listWorkspaces: vi.fn(() => []) };
    await expect(runSyncFileServiceRequest(localFileService as never, {
      action: "readArtifact",
      args: { uri: ".ade/artifacts/shot.png" },
    }, { isMobile: true })).rejects.toThrow(/Unsupported file action: readArtifact/);
    await expect(runSyncFileServiceRequest(localFileService as never, {
      action: "watchChanges",
      args: { workspaceId: "workspace-1" },
    }, { isMobile: true })).rejects.toThrow(/Unsupported file action: watchChanges/);
    expect(localFileService.listWorkspaces).toHaveBeenCalledTimes(1);

    // Given a project's proof reads (the brain serving a phone the proof of a
    // chat in a project it does not host), the same request is answered by id,
    // inside that project's `.ade/artifacts` and nowhere else.
    const { projectRoot, cleanup } = createTempProjectRoot();
    try {
      const artifactsDir = path.join(projectRoot, ".daex", "artifacts");
      fs.mkdirSync(path.join(artifactsDir, "computer-use"), { recursive: true });
      fs.writeFileSync(path.join(artifactsDir, "computer-use", "shot.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
      fs.writeFileSync(path.join(projectRoot, "secret.txt"), "not proof");
      const artifacts = createSyncArtifactReads({
        projectRoot,
        artifactsDir,
        findArtifactUri: (artifactId) => artifactId === "proof-1"
          ? "ade-artifact://project/.daex/artifacts/computer-use/shot.png"
          : null,
      });
      await expect(runSyncFileServiceRequest(localFileService as never, {
        action: "readArtifact",
        args: { artifactId: "proof-1" },
      }, { isMobile: true, artifacts })).resolves.toMatchObject({
        mimeType: "image/png",
        isBinary: true,
        content: Buffer.from([0x89, 0x50, 0x4e, 0x47]).toString("base64"),
      });
      await expect(runSyncFileServiceRequest(localFileService as never, {
        action: "readArtifactRange",
        args: { artifactId: "proof-1", offset: 1, length: 2 },
      }, { isMobile: true, artifacts })).resolves.toMatchObject({ totalSize: 4, rangeStart: 1 });
      await expect(runSyncFileServiceRequest(localFileService as never, {
        action: "readArtifact",
        args: { uri: ".daex/artifacts/../secret.txt" },
      }, { isMobile: true, artifacts })).rejects.toThrow(/must resolve within \.daex\/artifacts/);
    } finally {
      cleanup();
    }
  });

  it("serves artifacts stored under the ade-artifact scheme the broker writes", async () => {
    // Stored URIs are `ade-artifact://project/<relative>`. Without stripping
    // the scheme the phone resolved a path starting with "project/" and every
    // artifact read failed, even for captures that render fine on desktop.
    const { projectRoot, cleanup } = createTempProjectRoot();
    const artifactPath = path.join(projectRoot, ".daex", "artifacts", "computer-use", "shot.png");
    fs.mkdirSync(path.dirname(artifactPath), { recursive: true });
    fs.writeFileSync(artifactPath, Buffer.from([0x89, 0x50, 0x4e, 0x47]));
    const host = createReliabilityHost(projectRoot);
    let peer: Awaited<ReturnType<typeof connectPeer>> | null = null;
    try {
      const port = await host.waitUntilListening();
      peer = await connectPeer(port, host.getBootstrapToken(), "ios-artifact-scheme");
      peer.ws.send(encodeSyncEnvelope({
        type: "file_request",
        requestId: "artifact-scheme",
        payload: {
          action: "readArtifact",
          args: { uri: "ade-artifact://project/.daex/artifacts/computer-use/shot.png" },
        },
      }));

      const response = await waitForEnvelope(peer.envelopes, "file_response", "artifact-scheme");
      expect(response.payload).toMatchObject({ ok: true, action: "readArtifact" });
    } finally {
      try {
        peer?.ws.close();
      } catch {
        // ignore
      }
      await host.dispose();
      cleanup();
    }
  });

  it("rejects oversized artifact reads with a clear file response", async () => {
    const { projectRoot, cleanup } = createTempProjectRoot();
    const artifactPath = path.join(projectRoot, ".daex", "artifacts", "large.bin");
    fs.mkdirSync(path.dirname(artifactPath), { recursive: true });
    fs.writeFileSync(artifactPath, Buffer.alloc(8 * 1024 * 1024 + 1));
    const host = createReliabilityHost(projectRoot);
    let peer: Awaited<ReturnType<typeof connectPeer>> | null = null;
    try {
      const port = await host.waitUntilListening();
      peer = await connectPeer(port, host.getBootstrapToken(), "ios-artifact-cap");
      peer.ws.send(encodeSyncEnvelope({
        type: "file_request",
        requestId: "artifact-large",
        payload: {
          action: "readArtifact",
          args: { path: artifactPath },
        },
      }));

      const response = await waitForEnvelope(peer.envelopes, "file_response", "artifact-large");
      expect(response.payload).toMatchObject({
        ok: false,
        action: "readArtifact",
        error: {
          code: "file_request_failed",
        },
      });
      expect((response.payload as { error?: { message?: string } }).error?.message).toMatch(/too large to sync/i);
    } finally {
      try {
        peer?.ws.close();
      } catch {
        // ignore
      }
      await host.dispose();
      cleanup();
    }
  });

  it("sends a recording too large for one read in bounded slices, only from the artifact store", async () => {
    // The owner's 2026-09-23 report: a 41 MB recording could not reach the
    // phone at all, because `readArtifact` refuses anything over 8 MB.
    const { projectRoot, cleanup } = createTempProjectRoot();
    const artifactPath = path.join(projectRoot, ".daex", "artifacts", "apple-recordings", "lane-1", "rec.mov");
    fs.mkdirSync(path.dirname(artifactPath), { recursive: true });
    const bytes = Buffer.alloc(8 * 1024 * 1024 + 11);
    for (let index = 0; index < bytes.length; index += 997) bytes[index] = index % 256;
    fs.writeFileSync(artifactPath, bytes);
    fs.writeFileSync(path.join(projectRoot, "secret.mov"), Buffer.from("nope"));
    const host = createReliabilityHost(projectRoot);
    let peer: Awaited<ReturnType<typeof connectPeer>> | null = null;
    try {
      const port = await host.waitUntilListening();
      peer = await connectPeer(port, host.getBootstrapToken(), "ios-artifact-range");
      const received: Buffer[] = [];
      let offset = 0;
      for (let slice = 0; slice < 10; slice += 1) {
        const requestId = `artifact-range-${slice}`;
        peer.ws.send(encodeSyncEnvelope({
          type: "file_request",
          requestId,
          payload: {
            action: "readArtifactRange",
            args: { uri: ".daex/artifacts/apple-recordings/lane-1/rec.mov", offset, length: 64 * 1024 * 1024 },
          },
        }));
        const response = await waitForEnvelope(peer.envelopes, "file_response", requestId);
        const result = (response.payload as { ok: boolean; result: {
          totalSize: number; rangeStart: number; rangeEnd: number; content: string; eof: boolean;
        } }).result;
        expect(result.totalSize).toBe(bytes.length);
        expect(result.rangeStart).toBe(offset);
        // The host caps every slice, whatever the phone asks for.
        expect(result.rangeEnd - result.rangeStart).toBeLessThanOrEqual(2 * 1024 * 1024);
        received.push(Buffer.from(result.content, "base64"));
        offset = result.rangeEnd;
        if (result.eof) break;
      }
      expect(Buffer.concat(received)).toEqual(bytes);

      peer.ws.send(encodeSyncEnvelope({
        type: "file_request",
        requestId: "artifact-range-escape",
        payload: { action: "readArtifactRange", args: { uri: ".daex/artifacts/../../secret.mov", offset: 0 } },
      }));
      const escape = await waitForEnvelope(peer.envelopes, "file_response", "artifact-range-escape");
      expect(escape.payload).toMatchObject({ ok: false, action: "readArtifactRange" });
      expect((escape.payload as { error?: { message?: string } }).error?.message)
        .toMatch(/within \.daex\/artifacts/);
    } finally {
      try {
        peer?.ws.close();
      } catch {
        // ignore
      }
      await host.dispose();
      cleanup();
    }
  });
});

describe("chat_subscribe snapshots", () => {
  beforeEach(() => {
    publishMock.mockReset();
    spawnMock.mockReset();
    bonjourDestroyMock.mockReset();
    bonjourConstructorMock.mockReset();
    spawnMock.mockImplementation(() => ({ kill: vi.fn(), once: vi.fn(), unref: vi.fn() }));
  });

  it("passes the peer byte cap to chat history and does not replay snapshot events from the transcript pump", async () => {
    const { projectRoot, cleanup } = createTempProjectRoot();
    const transcriptPath = path.join(projectRoot, "transcripts", "chat-1.chat.jsonl");
    fs.mkdirSync(path.dirname(transcriptPath), { recursive: true });
    fs.writeFileSync(transcriptPath, "", "utf8");
    const event: AgentChatEventEnvelope = {
      sessionId: "chat-1",
      timestamp: "2026-04-23T10:00:00.000Z",
      sequence: 1,
      event: { type: "text", text: "in-flight text" },
    };
    const laterEvent: AgentChatEventEnvelope = {
      sessionId: "chat-1",
      timestamp: "2026-04-23T10:00:01.000Z",
      sequence: 2,
      event: { type: "text", text: "later transcript text" },
    };
    const session = {
      id: "chat-1",
      laneId: "lane-1",
      transcriptPath,
      status: "running",
      runtimeState: "running",
      lastOutputPreview: "",
    };
    const getChatEventHistory = vi.fn().mockReturnValue({
      sessionId: "chat-1",
      events: [event],
      truncated: false,
      transcriptTruncated: false,
      windowTruncated: false,
      sessionFound: true,
    });
    const base = createHostArgs(projectRoot, []);
    const host = createSyncHostService({
      ...base,
      pollIntervalMs: 100,
      projectId: "project-1",
      db: {
        sync: {
          getSiteId: () => "site-host-chat-subscribe",
          getDbVersion: () => 0,
          exportChangesSince: () => [],
          applyChanges: () => ({ appliedCount: 0 }),
          discardUnpublishedChangesForTables: () => {},
        },
      },
      deviceRegistryService: {
        ...base.deviceRegistryService,
        upsertPeerMetadata: vi.fn(),
      },
      sessionService: {
        list: () => [session],
        get: (id: string) => (id === "chat-1" ? session : null),
        readTranscriptTail: async () => "",
      },
      agentChatService: {
        subscribeToEvents: vi.fn().mockReturnValue(() => {}),
        getChatEventHistory,
        getSessionSummary: vi.fn().mockResolvedValue({ status: "active" }),
      },
    } as unknown as Parameters<typeof createSyncHostService>[0]);
    let peer: Awaited<ReturnType<typeof connectPeer>> | null = null;

    try {
      const port = await host.waitUntilListening();
      peer = await connectPeer(port, host.getBootstrapToken(), "ios-chat-subscribe");
      peer.ws.send(encodeSyncEnvelope({
        type: "chat_subscribe",
        requestId: "chat-subscribe-1",
        payload: { sessionId: "chat-1", maxBytes: 4_096 },
      }));

      const ack = await waitForEnvelope(peer.envelopes, "chat_subscribe", "chat-subscribe-1");
      expect(getChatEventHistory).toHaveBeenCalledWith("chat-1", {
        maxEvents: CHAT_EVENT_REPLAY_MAX_EVENTS,
        maxBytes: 4_096,
        signal: expect.any(AbortSignal),
      });
      expect((ack.payload as { events?: AgentChatEventEnvelope[] }).events).toEqual([event]);
      expect(ack.payload).toMatchObject({ turnActive: true });

      fs.appendFileSync(transcriptPath, `${JSON.stringify(event)}\n${JSON.stringify(laterEvent)}\n`, "utf8");
      const delivered = await waitForValue(
        () => peer?.envelopes.find((envelope) => envelope.type === "chat_event"),
        "later chat event",
      );
      expect(delivered.payload).toMatchObject({
        sessionId: "chat-1",
        event: { type: "text", text: "later transcript text" },
      });
      await new Promise((resolve) => setTimeout(resolve, 150));

      expect(peer.envelopes.filter((envelope) => envelope.type === "chat_event")).toHaveLength(1);
    } finally {
      try {
        peer?.ws.close();
      } catch {
        // ignore
      }
      await host.dispose();
      cleanup();
    }
  });

  it("advertises the snapshot cursor and pages the subscribed chat without another runtime route", async () => {
    const { projectRoot, cleanup } = createTempProjectRoot();
    const transcriptPath = path.join(projectRoot, "transcripts", "chat-page.chat.jsonl");
    const foreignTranscriptPath = path.join(projectRoot, "transcripts", "foreign-chat-page.chat.jsonl");
    const missingForeignTranscriptPath = path.join(projectRoot, "transcripts", "missing-foreign-chat.chat.jsonl");
    const foreignRootA = path.join(projectRoot, "registered-foreign-a");
    const foreignRootB = path.join(projectRoot, "registered-foreign-b");
    fs.mkdirSync(path.dirname(transcriptPath), { recursive: true });
    fs.writeFileSync(transcriptPath, "", "utf8");
    const session = {
      id: "chat-page",
      laneId: "lane-1",
      transcriptPath,
      status: "exited",
      runtimeState: "exited",
      lastOutputPreview: "",
    };
    const olderEvent: AgentChatEventEnvelope = {
      sessionId: session.id,
      timestamp: "2026-07-28T10:00:00.000Z",
      sequence: 1,
      event: { type: "user_message", text: "older prompt" },
    };
    const foreignEvent: AgentChatEventEnvelope = {
      sessionId: session.id,
      timestamp: "2026-07-28T10:01:00.000Z",
      sequence: 1,
      event: { type: "user_message", text: "foreign project prompt" },
    };
    fs.writeFileSync(foreignTranscriptPath, `${JSON.stringify(foreignEvent)}\n`, "utf8");
    const getChatEventHistoryPage = vi.fn().mockResolvedValue({
      sessionId: session.id,
      events: [olderEvent],
      startOffset: 2_048,
      hasMore: true,
      sessionFound: true,
    });
    const base = createHostArgs(projectRoot, []);
    const host = createSyncHostService({
      ...base,
      projectId: "project-1",
      projectIdAliases: ["project-1-alias"],
      pollIntervalMs: 100,
      db: {
        sync: {
          getSiteId: () => "site-host-chat-page",
          getDbVersion: () => 0,
          exportChangesSince: () => [],
          applyChanges: () => ({ appliedCount: 0 }),
          discardUnpublishedChangesForTables: () => {},
        },
      },
      deviceRegistryService: {
        ...base.deviceRegistryService,
        upsertPeerMetadata: vi.fn(),
      },
      sessionService: {
        list: () => [session],
        get: (id: string) => id === session.id ? session : null,
        readTranscriptTail: async () => "",
      },
      agentChatService: {
        subscribeToEvents: vi.fn().mockReturnValue(() => {}),
        getChatEventHistory: vi.fn().mockResolvedValue({
          sessionId: session.id,
          events: [],
          truncated: true,
          transcriptTruncated: true,
          windowTruncated: false,
          sessionFound: true,
          hasOlderHistory: true,
          tailStartOffset: 4_096,
        }),
        getChatEventHistoryPage,
        getSessionSummary: vi.fn().mockResolvedValue({ status: "idle" }),
      },
      foreignChatProvider: {
        resolveTranscriptPath: vi.fn((scope: {
          projectId?: string | null;
          projectRootPath?: string | null;
          sessionId: string;
        }) => {
          const requestedProjectId = scope.projectId?.trim() || null;
          const requestedRoot = scope.projectRootPath?.trim()
            ? path.resolve(scope.projectRootPath)
            : null;
          if (
            scope.sessionId === session.id
            && (requestedProjectId != null || requestedRoot != null)
            && (requestedProjectId == null || requestedProjectId === "foreign-project-a")
            && (requestedRoot == null || requestedRoot === path.resolve(foreignRootA))
          ) {
            return foreignTranscriptPath;
          }
          if (
            scope.sessionId === "missing-foreign-chat"
            && scope.projectId === "foreign-project-missing"
          ) {
            return missingForeignTranscriptPath;
          }
          return null;
        }),
      },
    } as unknown as Parameters<typeof createSyncHostService>[0]);
    let peer: Awaited<ReturnType<typeof connectPeer>> | null = null;
    let capablePeer: Awaited<ReturnType<typeof connectPeer>> | null = null;

    try {
      const port = await host.waitUntilListening();
      peer = await connectPeer(port, host.getBootstrapToken(), "ios-chat-page");
      peer.ws.send(encodeSyncEnvelope({
        type: "chat_subscribe",
        requestId: "chat-page-subscribe",
        projectId: "project-1",
        payload: {
          sessionId: session.id,
          projectId: "project-1",
          maxBytes: 256 * 1_024,
        },
      }));
      const snapshot = await waitForEnvelope(
        peer.envelopes,
        "chat_subscribe",
        "chat-page-subscribe",
      );
      expect(snapshot.payload).toMatchObject({
        sessionId: session.id,
        cursorKind: "byte",
        tailStartOffset: 4_096,
        hasOlderHistory: true,
      });

      peer.ws.send(encodeSyncEnvelope({
        type: "chat_history",
        requestId: "chat-page-history",
        projectId: "project-1",
        payload: {
          sessionId: session.id,
          projectId: "project-1",
          beforeOffset: 4_096,
          maxBytes: 256 * 1_024,
        },
      }));
      const page = await waitForEnvelope(
        peer.envelopes,
        "chat_history",
        "chat-page-history",
      );
      expect(page.payload).toEqual({
        sessionId: session.id,
        events: [olderEvent],
        startOffset: 2_048,
        hasMore: true,
        sessionFound: true,
      });
      expect(getChatEventHistoryPage).toHaveBeenCalledWith(session.id, {
        beforeOffset: 4_096,
        maxBytes: 256 * 1_024,
        signal: expect.any(AbortSignal),
      });

      peer.ws.send(encodeSyncEnvelope({
        type: "chat_history",
        requestId: "chat-page-history-host-root",
        projectId: "project-1",
        payload: {
          sessionId: session.id,
          projectRootPath: projectRoot,
          beforeOffset: 2_048,
        },
      }));
      const rootScopedPage = await waitForEnvelope(
        peer.envelopes,
        "chat_history",
        "chat-page-history-host-root",
      );
      expect(rootScopedPage.payload).toMatchObject({
        sessionId: session.id,
        startOffset: 2_048,
        sessionFound: true,
      });
      expect(getChatEventHistoryPage).toHaveBeenCalledTimes(2);

      peer.ws.send(encodeSyncEnvelope({
        type: "chat_history",
        requestId: "chat-page-history-conflicting-host-scope",
        projectId: "project-1",
        payload: {
          sessionId: session.id,
          projectId: "project-1",
          projectRootPath: foreignRootB,
          beforeOffset: 2_048,
        },
      }));
      const conflictingHostScope = await waitForEnvelope(
        peer.envelopes,
        "chat_history",
        "chat-page-history-conflicting-host-scope",
      );
      expect(conflictingHostScope.payload).toMatchObject({
        sessionId: session.id,
        startOffset: 2_048,
        sessionFound: false,
        unavailable: true,
      });
      expect(getChatEventHistoryPage).toHaveBeenCalledTimes(2);

      peer.ws.send(encodeSyncEnvelope({
        type: "chat_unsubscribe",
        projectId: "project-1",
        payload: {
          sessionId: session.id,
          projectId: "foreign-project",
        },
      }));
      peer.ws.send(encodeSyncEnvelope({
        type: "chat_history",
        requestId: "chat-page-wrong-scope",
        projectId: "project-1",
        payload: {
          sessionId: session.id,
          projectId: "foreign-project",
          beforeOffset: 2_048,
        },
      }));
      const refused = await waitForEnvelope(
        peer.envelopes,
        "chat_history",
        "chat-page-wrong-scope",
      );
      expect(refused.payload).toMatchObject({
        sessionId: session.id,
        startOffset: 2_048,
        sessionFound: false,
        unavailable: true,
      });
      expect(getChatEventHistoryPage).toHaveBeenCalledTimes(2);

      peer.ws.send(encodeSyncEnvelope({
        type: "chat_history",
        requestId: "chat-page-history-after-mismatched-unsubscribe",
        projectId: "project-1",
        payload: {
          sessionId: session.id,
          projectId: "project-1",
          beforeOffset: 2_048,
        },
      }));
      const pageAfterMismatchedUnsubscribe = await waitForEnvelope(
        peer.envelopes,
        "chat_history",
        "chat-page-history-after-mismatched-unsubscribe",
      );
      expect(pageAfterMismatchedUnsubscribe.payload).toMatchObject({
        sessionId: session.id,
        startOffset: 2_048,
        sessionFound: true,
      });
      expect(getChatEventHistoryPage).toHaveBeenCalledTimes(3);

      peer.ws.send(encodeSyncEnvelope({
        type: "chat_subscribe",
        requestId: "foreign-chat-page-subscribe",
        projectId: "project-1",
        payload: {
          sessionId: session.id,
          projectId: "foreign-project-a",
        },
      }));
      const foreignSnapshot = await waitForEnvelope(
        peer.envelopes,
        "chat_subscribe",
        "foreign-chat-page-subscribe",
      );
      expect(foreignSnapshot.payload).toMatchObject({
        sessionId: session.id,
        events: [foreignEvent],
      });

      // A phone whose active project is no longer the hosted one (the host
      // moved under it) stamps the envelope, not the payload, with its
      // project. It is served from that project's transcript, not dropped.
      peer.ws.send(encodeSyncEnvelope({
        type: "chat_subscribe",
        requestId: "stale-active-project-subscribe",
        projectId: "foreign-project-a",
        payload: { sessionId: session.id },
      }));
      const staleActiveProjectSnapshot = await waitForEnvelope(
        peer.envelopes,
        "chat_subscribe",
        "stale-active-project-subscribe",
      );
      expect(staleActiveProjectSnapshot.payload).toMatchObject({
        sessionId: session.id,
        events: [foreignEvent],
      });

      // A project this machine cannot serve chats for. A phone that reads
      // `unavailable` is told why at once instead of waiting out its snapshot
      // watchdog ("didn't answer"); an older phone gets no answer, as before.
      capablePeer = await connectPeer(port, host.getBootstrapToken(), "ios-chat-unavailable", {
        capabilities: [SYNC_CHAT_SUBSCRIBE_UNAVAILABLE_CAPABILITY],
      });
      for (const target of [peer, capablePeer]) {
        target.ws.send(encodeSyncEnvelope({
          type: "chat_subscribe",
          requestId: "unservable-project-subscribe",
          projectId: "unregistered-project",
          payload: { sessionId: session.id },
        }));
      }
      const unservable = await waitForEnvelope(
        capablePeer.envelopes,
        "chat_subscribe",
        "unservable-project-subscribe",
      );
      expect(unservable.payload).toMatchObject({
        sessionId: session.id,
        events: [],
        unavailable: { code: "project_mismatch" },
      });
      peer.ws.send(encodeSyncEnvelope({
        type: "chat_subscribe",
        requestId: "after-unservable-subscribe",
        projectId: "foreign-project-a",
        payload: { sessionId: session.id },
      }));
      await waitForEnvelope(peer.envelopes, "chat_subscribe", "after-unservable-subscribe");
      expect(peer.envelopes.some((entry) => entry.requestId === "unservable-project-subscribe")).toBe(false);

      const foreignTranscriptSize = Buffer.byteLength(`${JSON.stringify(foreignEvent)}\n`, "utf8");
      peer.ws.send(encodeSyncEnvelope({
        type: "chat_history",
        requestId: "foreign-chat-page-wrong-root",
        projectId: "project-1",
        payload: {
          sessionId: session.id,
          projectId: "foreign-project-a",
          projectRootPath: foreignRootB,
          beforeOffset: foreignTranscriptSize,
        },
      }));
      const wrongForeignRoot = await waitForEnvelope(
        peer.envelopes,
        "chat_history",
        "foreign-chat-page-wrong-root",
      );
      expect(wrongForeignRoot.payload).toMatchObject({
        sessionId: session.id,
        startOffset: foreignTranscriptSize,
        sessionFound: false,
        unavailable: true,
      });

      peer.ws.send(encodeSyncEnvelope({
        type: "chat_unsubscribe",
        projectId: "project-1",
        payload: {
          sessionId: session.id,
          projectId: "foreign-project-b",
          projectRootPath: foreignRootA,
        },
      }));
      peer.ws.send(encodeSyncEnvelope({
        type: "chat_history",
        requestId: "foreign-chat-page-after-mismatched-unsubscribe",
        projectId: "project-1",
        payload: {
          sessionId: session.id,
          projectRootPath: `${foreignRootA}/.`,
          beforeOffset: foreignTranscriptSize,
        },
      }));
      const exactForeignPage = await waitForEnvelope(
        peer.envelopes,
        "chat_history",
        "foreign-chat-page-after-mismatched-unsubscribe",
      );
      expect(exactForeignPage.payload).toMatchObject({
        sessionId: session.id,
        events: [foreignEvent],
        startOffset: 0,
        sessionFound: true,
      });

      peer.ws.send(encodeSyncEnvelope({
        type: "chat_unsubscribe",
        projectId: "project-1",
        payload: { sessionId: session.id },
      }));
      peer.ws.send(encodeSyncEnvelope({
        type: "chat_history",
        requestId: "foreign-chat-page-after-legacy-unsubscribe",
        projectId: "project-1",
        payload: {
          sessionId: session.id,
          projectId: "foreign-project-a",
          projectRootPath: foreignRootA,
          beforeOffset: foreignTranscriptSize,
        },
      }));
      const afterLegacyUnsubscribe = await waitForEnvelope(
        peer.envelopes,
        "chat_history",
        "foreign-chat-page-after-legacy-unsubscribe",
      );
      expect(afterLegacyUnsubscribe.payload).toMatchObject({
        sessionId: session.id,
        sessionFound: false,
        unavailable: true,
      });

      peer.ws.send(encodeSyncEnvelope({
        type: "chat_subscribe",
        requestId: "rejected-foreign-chat-subscribe",
        projectId: "project-1",
        payload: {
          sessionId: session.id,
          projectId: "unregistered-foreign-project",
        },
      }));
      const rejectedForeignSnapshot = await waitForEnvelope(
        peer.envelopes,
        "chat_subscribe",
        "rejected-foreign-chat-subscribe",
      );
      expect(rejectedForeignSnapshot.payload).toMatchObject({
        sessionId: session.id,
        events: [],
      });
      peer.ws.send(encodeSyncEnvelope({
        type: "chat_history",
        requestId: "rejected-foreign-chat-history",
        projectId: "project-1",
        payload: {
          sessionId: session.id,
          projectId: "unregistered-foreign-project",
          beforeOffset: foreignTranscriptSize,
        },
      }));
      const rejectedForeignHistory = await waitForEnvelope(
        peer.envelopes,
        "chat_history",
        "rejected-foreign-chat-history",
      );
      expect(rejectedForeignHistory.payload).toMatchObject({
        sessionId: session.id,
        sessionFound: false,
        unavailable: true,
      });

      peer.ws.send(encodeSyncEnvelope({
        type: "chat_subscribe",
        requestId: "missing-foreign-chat-subscribe",
        projectId: "project-1-alias",
        payload: {
          sessionId: "missing-foreign-chat",
          projectId: "foreign-project-missing",
        },
      }));
      const missingForeignSnapshot = await waitForEnvelope(
        peer.envelopes,
        "chat_subscribe",
        "missing-foreign-chat-subscribe",
      );
      expect(missingForeignSnapshot.payload).toMatchObject({
        sessionId: "missing-foreign-chat",
        events: [],
        truncated: false,
        tailStartOffset: 0,
        hasOlderHistory: false,
      });

      const appearedEvent: AgentChatEventEnvelope = {
        sessionId: "missing-foreign-chat",
        timestamp: "2026-07-28T10:02:00.000Z",
        sequence: 1,
        event: { type: "text", text: "transcript appeared after subscribe" },
      };
      fs.writeFileSync(missingForeignTranscriptPath, `${JSON.stringify(appearedEvent)}\n`, "utf8");
      const appearedEventEnvelope = await waitForValue(
        () => peer?.envelopes.find((entry) =>
          entry.type === "chat_event"
          && (entry.payload as AgentChatEventEnvelope).sessionId === "missing-foreign-chat"
        ),
        "foreign transcript event after the file appears",
      );
      expect(appearedEventEnvelope.payload).toMatchObject(appearedEvent);
    } finally {
      peer?.ws.close();
      capablePeer?.ws.close();
      await host.dispose();
      cleanup();
    }
  });

  it("holds live pumping behind a slow snapshot and replays only concurrent appends after the ack", async () => {
    const { projectRoot, cleanup } = createTempProjectRoot();
    const transcriptPath = path.join(projectRoot, "transcripts", "slow-snapshot.chat.jsonl");
    fs.mkdirSync(path.dirname(transcriptPath), { recursive: true });
    const snapshotEvent: AgentChatEventEnvelope = {
      sessionId: "slow-snapshot",
      timestamp: "2026-07-24T09:10:00.000Z",
      sequence: 1,
      event: { type: "text", text: "snapshot history" },
    };
    const concurrentEvent: AgentChatEventEnvelope = {
      sessionId: "slow-snapshot",
      timestamp: "2026-07-24T09:10:01.000Z",
      sequence: 2,
      event: { type: "text", text: "appended during hydration" },
    };
    fs.writeFileSync(transcriptPath, `${JSON.stringify(snapshotEvent)}\n`, "utf8");
    const session = {
      id: snapshotEvent.sessionId,
      laneId: "lane-1",
      transcriptPath,
      status: "running",
      runtimeState: "running",
      lastOutputPreview: "",
    };
    let markSnapshotStarted = () => {};
    const snapshotStarted = new Promise<void>((resolve) => {
      markSnapshotStarted = resolve;
    });
    let releaseSnapshot = () => {};
    const snapshotGate = new Promise<void>((resolve) => {
      releaseSnapshot = resolve;
    });
    const base = createHostArgs(projectRoot, []);
    const host = createSyncHostService({
      ...base,
      pollIntervalMs: 25,
      projectId: "project-1",
      db: {
        sync: {
          getSiteId: () => "site-host-slow-snapshot",
          getDbVersion: () => 0,
          exportChangesSince: () => [],
          applyChanges: () => ({ appliedCount: 0 }),
          discardUnpublishedChangesForTables: () => {},
        },
      },
      deviceRegistryService: {
        ...base.deviceRegistryService,
        upsertPeerMetadata: vi.fn(),
      },
      sessionService: {
        list: () => [session],
        get: (id: string) => id === session.id ? session : null,
        readTranscriptTail: async () => "",
      },
      agentChatService: {
        subscribeToEvents: vi.fn().mockReturnValue(() => {}),
        getChatEventHistory: vi.fn(async () => {
          markSnapshotStarted();
          await snapshotGate;
          return {
            sessionId: session.id,
            events: [snapshotEvent],
            truncated: false,
            transcriptTruncated: false,
            windowTruncated: false,
            sessionFound: true,
          };
        }),
        getSessionSummary: vi.fn().mockResolvedValue({ status: "active" }),
      },
    } as unknown as Parameters<typeof createSyncHostService>[0]);
    let peer: Awaited<ReturnType<typeof connectPeer>> | null = null;

    try {
      const port = await host.waitUntilListening();
      peer = await connectPeer(port, host.getBootstrapToken(), "slow-snapshot-peer");
      peer.ws.send(encodeSyncEnvelope({
        type: "chat_subscribe",
        requestId: "slow-snapshot-subscribe",
        payload: { sessionId: session.id },
      }));
      await snapshotStarted;
      fs.appendFileSync(transcriptPath, `${JSON.stringify(concurrentEvent)}\n`, "utf8");
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(peer.envelopes.some((entry) => entry.type === "chat_event")).toBe(false);
      expect(peer.envelopes.some((entry) =>
        entry.type === "chat_subscribe" && entry.requestId === "slow-snapshot-subscribe"
      )).toBe(false);

      releaseSnapshot();
      await waitForEnvelope(peer.envelopes, "chat_subscribe", "slow-snapshot-subscribe");
      const delivered = await waitForValue(
        () => peer?.envelopes.find((entry) => entry.type === "chat_event"),
        "concurrent post-snapshot chat event",
      );
      expect(delivered.payload).toMatchObject({
        sessionId: session.id,
        event: { type: "text", text: "appended during hydration" },
      });
      expect(peer.envelopes.filter((entry) => entry.type === "chat_event")).toHaveLength(1);
    } finally {
      releaseSnapshot();
      peer?.ws.close();
      await host.dispose();
      cleanup();
    }
  });

  it("restores an existing live subscription when a refresh snapshot fails", async () => {
    const { projectRoot, cleanup } = createTempProjectRoot();
    const transcriptPath = path.join(projectRoot, "transcripts", "refresh-failure.chat.jsonl");
    fs.mkdirSync(path.dirname(transcriptPath), { recursive: true });
    const initialEvent: AgentChatEventEnvelope = {
      sessionId: "refresh-failure",
      timestamp: "2026-07-24T09:20:00.000Z",
      sequence: 1,
      event: { type: "text", text: "initial snapshot" },
    };
    const laterEvent: AgentChatEventEnvelope = {
      sessionId: "refresh-failure",
      timestamp: "2026-07-24T09:20:01.000Z",
      sequence: 2,
      event: { type: "text", text: "still live after failed refresh" },
    };
    fs.writeFileSync(transcriptPath, `${JSON.stringify(initialEvent)}\n`, "utf8");
    const session = {
      id: initialEvent.sessionId,
      laneId: "lane-1",
      transcriptPath,
      status: "running",
      runtimeState: "running",
      lastOutputPreview: "",
    };
    const getChatEventHistory = vi.fn()
      .mockResolvedValueOnce({
        sessionId: session.id,
        events: [initialEvent],
        truncated: false,
        transcriptTruncated: false,
        windowTruncated: false,
        sessionFound: true,
      })
      .mockRejectedValueOnce(new Error("compressed_history_read_superseded"));
    const base = createHostArgs(projectRoot, []);
    const host = createSyncHostService({
      ...base,
      pollIntervalMs: 25,
      projectId: "project-1",
      db: {
        sync: {
          getSiteId: () => "site-host-refresh-failure",
          getDbVersion: () => 0,
          exportChangesSince: () => [],
          applyChanges: () => ({ appliedCount: 0 }),
          discardUnpublishedChangesForTables: () => {},
        },
      },
      deviceRegistryService: {
        ...base.deviceRegistryService,
        upsertPeerMetadata: vi.fn(),
      },
      sessionService: {
        list: () => [session],
        get: (id: string) => id === session.id ? session : null,
        readTranscriptTail: async () => "",
      },
      agentChatService: {
        subscribeToEvents: vi.fn().mockReturnValue(() => {}),
        getChatEventHistory,
        getSessionSummary: vi.fn().mockResolvedValue({ status: "active" }),
      },
    } as unknown as Parameters<typeof createSyncHostService>[0]);
    let peer: Awaited<ReturnType<typeof connectPeer>> | null = null;

    try {
      const port = await host.waitUntilListening();
      peer = await connectPeer(port, host.getBootstrapToken(), "refresh-failure-peer");
      peer.ws.send(encodeSyncEnvelope({
        type: "chat_subscribe",
        requestId: "refresh-initial",
        payload: { sessionId: session.id },
      }));
      await waitForEnvelope(peer.envelopes, "chat_subscribe", "refresh-initial");

      peer.ws.send(encodeSyncEnvelope({
        type: "chat_subscribe",
        requestId: "refresh-rejected",
        payload: { sessionId: session.id },
      }));
      await waitForValue(
        () => getChatEventHistory.mock.calls.length >= 2,
        "failed refresh snapshot attempt",
      );
      await new Promise((resolve) => setTimeout(resolve, 30));
      fs.appendFileSync(transcriptPath, `${JSON.stringify(laterEvent)}\n`, "utf8");

      const delivered = await waitForValue(
        () => peer?.envelopes.find((entry) =>
          entry.type === "chat_event"
          && (entry.payload as AgentChatEventEnvelope).sequence === laterEvent.sequence),
        "live event after rejected refresh",
      );
      expect(delivered.payload).toMatchObject({
        sessionId: session.id,
        event: { type: "text", text: "still live after failed refresh" },
      });
    } finally {
      peer?.ws.close();
      await host.dispose();
      cleanup();
    }
  });

  it("starts the transcript pump at the logical end of a compressed snapshot", async () => {
    const { projectRoot, cleanup } = createTempProjectRoot();
    const transcriptPath = path.join(projectRoot, "transcripts", "compressed-chat.chat.jsonl");
    fs.mkdirSync(path.dirname(transcriptPath), { recursive: true });
    const snapshotEvent: AgentChatEventEnvelope = {
      sessionId: "compressed-chat",
      timestamp: "2026-07-24T09:00:00.000Z",
      sequence: 1,
      event: { type: "text", text: "already included in the snapshot" },
    };
    const nextEvent: AgentChatEventEnvelope = {
      sessionId: "compressed-chat",
      timestamp: "2026-07-24T09:00:01.000Z",
      sequence: 2,
      event: { type: "text", text: "new after reinflate" },
    };
    const snapshotLine = `${JSON.stringify(snapshotEvent)}\n`;
    fs.writeFileSync(`${transcriptPath}.gz`, gzipSync(snapshotLine));
    const session = {
      id: "compressed-chat",
      laneId: "lane-1",
      transcriptPath,
      status: "running",
      runtimeState: "running",
      lastOutputPreview: "",
    };
    const base = createHostArgs(projectRoot, []);
    const host = createSyncHostService({
      ...base,
      pollIntervalMs: 25,
      projectId: "project-1",
      db: {
        sync: {
          getSiteId: () => "site-host-compressed-chat",
          getDbVersion: () => 0,
          exportChangesSince: () => [],
          applyChanges: () => ({ appliedCount: 0 }),
          discardUnpublishedChangesForTables: () => {},
        },
      },
      deviceRegistryService: {
        ...base.deviceRegistryService,
        upsertPeerMetadata: vi.fn(),
      },
      sessionService: {
        list: () => [session],
        get: (id: string) => id === session.id ? session : null,
        readTranscriptTail: async () => "",
      },
      agentChatService: {
        subscribeToEvents: vi.fn().mockReturnValue(() => {}),
        getChatEventHistory: vi.fn().mockResolvedValue({
          sessionId: session.id,
          events: [snapshotEvent],
          truncated: false,
          transcriptTruncated: false,
          windowTruncated: false,
          sessionFound: true,
        }),
        getSessionSummary: vi.fn().mockResolvedValue({ status: "active" }),
      },
    } as unknown as Parameters<typeof createSyncHostService>[0]);
    let peer: Awaited<ReturnType<typeof connectPeer>> | null = null;

    try {
      const port = await host.waitUntilListening();
      peer = await connectPeer(port, host.getBootstrapToken(), "compressed-chat-peer");
      peer.ws.send(encodeSyncEnvelope({
        type: "chat_subscribe",
        requestId: "compressed-chat-subscribe",
        payload: { sessionId: session.id },
      }));
      await waitForEnvelope(peer.envelopes, "chat_subscribe", "compressed-chat-subscribe");

      fs.writeFileSync(
        transcriptPath,
        `${snapshotLine}${JSON.stringify(nextEvent)}\n`,
        "utf8",
      );
      const delivered = await waitForValue(
        () => peer?.envelopes.find((envelope) => envelope.type === "chat_event"),
        "post-reinflate chat event",
      );

      expect(delivered.payload).toMatchObject({
        sessionId: session.id,
        event: { type: "text", text: "new after reinflate" },
      });
      await new Promise((resolve) => setTimeout(resolve, 75));
      expect(peer.envelopes.filter((envelope) => envelope.type === "chat_event")).toHaveLength(1);
    } finally {
      peer?.ws.close();
      await host.dispose();
      cleanup();
    }
  });

  it("bounds transcript deltas at complete JSONL boundaries and recovers partial and oversized records", async () => {
    const { projectRoot, cleanup } = createTempProjectRoot();
    const transcriptPath = path.join(projectRoot, "transcripts", "bounded-chat.chat.jsonl");
    fs.mkdirSync(path.dirname(transcriptPath), { recursive: true });
    fs.writeFileSync(transcriptPath, "", "utf8");
    const session = {
      id: "bounded-chat",
      laneId: "lane-1",
      transcriptPath,
      status: "running",
      runtimeState: "running",
      lastOutputPreview: "",
    };
    const logger = createDiscoveryLogger();
    const base = createHostArgs(projectRoot, []);
    const host = createSyncHostService({
      ...base,
      logger,
      pollIntervalMs: 100,
      projectId: "project-1",
      db: {
        sync: {
          getSiteId: () => "site-host-bounded-chat",
          getDbVersion: () => 0,
          exportChangesSince: () => [],
          applyChanges: () => ({ appliedCount: 0 }),
          discardUnpublishedChangesForTables: () => {},
        },
      },
      deviceRegistryService: {
        ...base.deviceRegistryService,
        upsertPeerMetadata: vi.fn(),
      },
      sessionService: {
        list: () => [session],
        get: (id: string) => id === session.id ? session : null,
        readTranscriptTail: async () => "",
      },
      agentChatService: {
        subscribeToEvents: vi.fn().mockReturnValue(() => {}),
        getChatEventHistory: vi.fn().mockReturnValue({
          sessionId: session.id,
          events: [],
          truncated: false,
          transcriptTruncated: false,
          windowTruncated: false,
          sessionFound: true,
        }),
        getSessionSummary: vi.fn().mockResolvedValue({ status: "active" }),
      },
    } as unknown as Parameters<typeof createSyncHostService>[0]);
    let peer: Awaited<ReturnType<typeof connectPeer>> | null = null;
    let openSpy: { mockRestore(): void } | null = null;
    let releaseSecondRead = () => {};

    const event = (sequence: number, text: string): AgentChatEventEnvelope => ({
      sessionId: session.id,
      timestamp: new Date(Date.UTC(2026, 6, 22, 11, 0, sequence)).toISOString(),
      sequence,
      event: { type: "text", text },
    });
    const line = (entry: AgentChatEventEnvelope): Buffer =>
      Buffer.from(`${JSON.stringify(entry)}\n`, "utf8");
    const deliveredSequences = (): number[] => (peer?.envelopes ?? [])
      .filter((entry) => entry.type === "chat_event")
      .map((entry) => Number((entry.payload as AgentChatEventEnvelope).sequence));

    try {
      const port = await host.waitUntilListening();
      peer = await connectPeer(port, host.getBootstrapToken(), "bounded-chat-peer");
      peer.ws.send(encodeSyncEnvelope({
        type: "chat_subscribe",
        requestId: "bounded-chat-subscribe",
        projectId: "project-1",
        payload: { sessionId: session.id },
      }));
      await waitForEnvelope(peer.envelopes, "chat_subscribe", "bounded-chat-subscribe");

      const largeText = "🙂".repeat(18_000);
      const completeLines = [line(event(1, largeText)), line(event(2, largeText)), line(event(3, largeText))];
      expect(completeLines[0].length).toBeLessThan(SYNC_HOST_CHAT_TRANSCRIPT_DELTA_MAX_BYTES);
      expect(completeLines[0].length + completeLines[1].length).toBeGreaterThan(
        SYNC_HOST_CHAT_TRANSCRIPT_DELTA_MAX_BYTES,
      );
      const partialLine = line(event(4, "split-🙂-record"));
      const emojiOffset = partialLine.indexOf(Buffer.from("🙂", "utf8"));
      expect(emojiOffset).toBeGreaterThan(0);
      const splitOffset = emojiOffset + 2;

      const realOpen = fs.promises.open.bind(fs.promises);
      let openCount = 0;
      let markSecondReadStarted = () => {};
      const secondReadStarted = new Promise<void>((resolve) => {
        markSecondReadStarted = resolve;
      });
      let markPartialRetryStarted = () => {};
      const partialRetryStarted = new Promise<void>((resolve) => {
        markPartialRetryStarted = resolve;
      });
      const secondReadGate = new Promise<void>((resolve) => {
        releaseSecondRead = resolve;
      });
      openSpy = vi.spyOn(fs.promises, "open").mockImplementation((async (
        ...openArgs: Parameters<typeof fs.promises.open>
      ) => {
        if (String(openArgs[0]) === transcriptPath) {
          openCount += 1;
          if (openCount === 2) {
            markSecondReadStarted();
            await secondReadGate;
          } else if (openCount === 4) {
            markPartialRetryStarted();
          }
        }
        return realOpen(...openArgs);
      }) as typeof fs.promises.open);

      fs.writeFileSync(
        transcriptPath,
        Buffer.concat([...completeLines, partialLine.subarray(0, splitOffset)]),
      );
      await secondReadStarted;
      await waitForValue(
        () => deliveredSequences().length === 1 ? true : null,
        "first bounded transcript chunk",
      );
      expect(deliveredSequences()).toEqual([1]);

      releaseSecondRead();
      await partialRetryStarted;
      await waitForValue(
        () => deliveredSequences().length === 3 ? true : null,
        "three complete bounded transcript records",
      );
      expect(deliveredSequences()).toEqual([1, 2, 3]);
      fs.appendFileSync(transcriptPath, partialLine.subarray(splitOffset));
      await waitForValue(
        () => deliveredSequences().includes(4) ? true : null,
        "UTF-8 split transcript record recovery",
      );

      const oversized = line(event(
        5,
        "x".repeat(SYNC_HOST_CHAT_TRANSCRIPT_MAX_RECORD_BYTES + 1_024),
      ));
      const recovered = line(event(6, "record after explicit oversized recovery"));
      fs.appendFileSync(transcriptPath, Buffer.concat([oversized, recovered]));
      await waitForValue(
        () => deliveredSequences().includes(6) ? true : null,
        "record after oversized transcript recovery",
      );
      expect(deliveredSequences()).toEqual([1, 2, 3, 4, 6]);
      expect(logger.warn).toHaveBeenCalledWith(
        "sync_host.chat_transcript_record_too_large",
        expect.objectContaining({
          peerDeviceId: "bounded-chat-peer",
          sessionId: session.id,
          recordBytes: oversized.length,
          maxRecordBytes: SYNC_HOST_CHAT_TRANSCRIPT_MAX_RECORD_BYTES,
        }),
      );
    } finally {
      releaseSecondRead();
      openSpy?.mockRestore();
      peer?.ws.close();
      await host.dispose();
      cleanup();
    }
  });

  it("replays a chat event whose optional live send was backpressured", async () => {
    const { projectRoot, cleanup } = createTempProjectRoot();
    const transcriptPath = path.join(projectRoot, "transcripts", "chat-replay.chat.jsonl");
    fs.mkdirSync(path.dirname(transcriptPath), { recursive: true });
    fs.writeFileSync(transcriptPath, "", "utf8");
    const session = {
      id: "chat-replay",
      laneId: "lane-1",
      transcriptPath,
      status: "running",
      runtimeState: "running",
      lastOutputPreview: "",
    };
    const chatEventEmitter: { current?: (event: AgentChatEventEnvelope) => void } = {};
    const base = createHostArgs(projectRoot, []);
    const host = createSyncHostService({
      ...base,
      pollIntervalMs: 60_000,
      projectId: "project-1",
      db: {
        sync: {
          getSiteId: () => "site-host-chat-replay",
          getDbVersion: () => 0,
          exportChangesSince: () => [],
          applyChanges: () => ({ appliedCount: 0 }),
          discardUnpublishedChangesForTables: () => {},
        },
      },
      deviceRegistryService: {
        ...base.deviceRegistryService,
        upsertPeerMetadata: vi.fn(),
      },
      sessionService: {
        list: () => [session],
        get: (id: string) => (id === "chat-replay" ? session : null),
        readTranscriptTail: async () => "",
      },
      agentChatService: {
        subscribeToEvents: vi.fn((callback: (event: AgentChatEventEnvelope) => void) => {
          chatEventEmitter.current = callback;
          return () => {};
        }),
        getChatEventHistory: vi.fn().mockReturnValue({
          sessionId: "chat-replay",
          events: [],
          truncated: false,
          transcriptTruncated: false,
          windowTruncated: false,
          sessionFound: true,
        }),
        getSessionSummary: vi.fn().mockResolvedValue({ status: "active" }),
      },
    } as unknown as Parameters<typeof createSyncHostService>[0]);
    let peer: Awaited<ReturnType<typeof connectPeer>> | null = null;
    let bufferedAmountSpy: { mockRestore(): void } | null = null;

    try {
      const port = await host.waitUntilListening();
      peer = await connectPeer(port, host.getBootstrapToken(), "ios-chat-replay");
      peer.ws.send(encodeSyncEnvelope({
        type: "chat_subscribe",
        requestId: "chat-subscribe-initial",
        payload: { sessionId: "chat-replay" },
      }));
      await waitForEnvelope(peer.envelopes, "chat_subscribe", "chat-subscribe-initial");

      const firstEvent: AgentChatEventEnvelope = {
        sessionId: "chat-replay",
        timestamp: "2026-04-23T10:00:00.000Z",
        sequence: 1,
        event: { type: "text", text: "first live text" },
      };
      chatEventEmitter.current?.(firstEvent);
      await waitForValue(
        () => peer?.envelopes.find((envelope) =>
          envelope.type === "chat_event"
          && (envelope.payload as { event?: { text?: string } }).event?.text === "first live text"
        ),
        "first live chat event",
      );

      const secondEvent: AgentChatEventEnvelope = {
        sessionId: "chat-replay",
        timestamp: "2026-04-23T10:00:01.000Z",
        sequence: 2,
        event: { type: "text", text: "second replay text" },
      };
      bufferedAmountSpy = vi
        .spyOn(WebSocket.prototype, "bufferedAmount", "get")
        // `broadcastChatEvent` first checks peer backpressure, then `send`
        // checks the raw socket. Recreate the race where the peer looked
        // writable but the optional chat_event send itself was dropped.
        .mockReturnValueOnce(0)
        .mockReturnValue(4 * 1024 * 1024);
      chatEventEmitter.current?.(secondEvent);
      bufferedAmountSpy.mockRestore();
      bufferedAmountSpy = null;
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(peer.envelopes.filter((envelope) => envelope.type === "chat_event")).toHaveLength(1);

      peer.ws.send(encodeSyncEnvelope({
        type: "chat_subscribe",
        requestId: "chat-subscribe-resume",
        payload: { sessionId: "chat-replay", sinceSeq: 1 },
      }));
      await waitForEnvelope(peer.envelopes, "chat_subscribe", "chat-subscribe-resume");
      const replayed = await waitForValue(
        () => peer?.envelopes.find((envelope) =>
          envelope.type === "chat_event"
          && (envelope.payload as { event?: { text?: string } }).event?.text === "second replay text"
        ),
        "replayed backpressured chat event",
      );
      expect(replayed.payload).toMatchObject({ seq: 2 });
    } finally {
      bufferedAmountSpy?.mockRestore();
      try {
        peer?.ws.close();
      } catch {
        // ignore
      }
      await host.dispose();
      cleanup();
    }
  });

  it("retries transcript-pump chat events after a backpressured optional send", async () => {
    const { projectRoot, cleanup } = createTempProjectRoot();
    const transcriptPath = path.join(projectRoot, "transcripts", "chat-pump.chat.jsonl");
    fs.mkdirSync(path.dirname(transcriptPath), { recursive: true });
    fs.writeFileSync(transcriptPath, "", "utf8");
    const session = {
      id: "chat-pump",
      laneId: "lane-1",
      transcriptPath,
      status: "running",
      runtimeState: "running",
      lastOutputPreview: "",
    };
    const base = createHostArgs(projectRoot, []);
    const host = createSyncHostService({
      ...base,
      pollIntervalMs: 25,
      projectId: "project-1",
      db: {
        sync: {
          getSiteId: () => "site-host-chat-pump",
          getDbVersion: () => 0,
          exportChangesSince: () => [],
          applyChanges: () => ({ appliedCount: 0 }),
          discardUnpublishedChangesForTables: () => {},
        },
      },
      deviceRegistryService: {
        ...base.deviceRegistryService,
        upsertPeerMetadata: vi.fn(),
      },
      sessionService: {
        list: () => [session],
        get: (id: string) => (id === "chat-pump" ? session : null),
        readTranscriptTail: async () => "",
      },
      agentChatService: {
        subscribeToEvents: vi.fn().mockReturnValue(() => {}),
        getChatEventHistory: vi.fn().mockReturnValue({
          sessionId: "chat-pump",
          events: [],
          truncated: false,
          transcriptTruncated: false,
          windowTruncated: false,
          sessionFound: true,
        }),
        getSessionSummary: vi.fn().mockResolvedValue({ status: "active" }),
      },
    } as unknown as Parameters<typeof createSyncHostService>[0]);
    let peer: Awaited<ReturnType<typeof connectPeer>> | null = null;
    let bufferedAmountSpy: { mockRestore(): void } | null = null;

    try {
      const port = await host.waitUntilListening();
      peer = await connectPeer(port, host.getBootstrapToken(), "ios-chat-pump");
      peer.ws.send(encodeSyncEnvelope({
        type: "chat_subscribe",
        requestId: "chat-pump-subscribe",
        payload: { sessionId: "chat-pump" },
      }));
      await waitForEnvelope(peer.envelopes, "chat_subscribe", "chat-pump-subscribe");

      const pumpedEvent: AgentChatEventEnvelope = {
        sessionId: "chat-pump",
        timestamp: "2026-04-23T10:00:02.000Z",
        sequence: 1,
        event: { type: "text", text: "pump retry text" },
      };
      fs.appendFileSync(transcriptPath, `${JSON.stringify(pumpedEvent)}\n`, "utf8");

      let bufferedAmountReads = 0;
      bufferedAmountSpy = vi
        .spyOn(WebSocket.prototype, "bufferedAmount", "get")
        .mockImplementation(() => {
          bufferedAmountReads += 1;
          return bufferedAmountReads === 1 ? 0 : 4 * 1024 * 1024;
        });
      await waitForValue(
        () => bufferedAmountReads >= 2 ? true : undefined,
        "backpressured transcript chat event send",
      );
      bufferedAmountSpy.mockRestore();
      bufferedAmountSpy = null;

      const delivered = await waitForValue(
        () => peer?.envelopes.find((envelope) =>
          envelope.type === "chat_event"
          && (envelope.payload as { event?: { text?: string } }).event?.text === "pump retry text"
        ),
        "retried transcript chat event",
      );
      expect(delivered.payload).toMatchObject({ seq: 1 });
    } finally {
      bufferedAmountSpy?.mockRestore();
      try {
        peer?.ws.close();
      } catch {
        // ignore
      }
      await host.dispose();
      cleanup();
    }
  });

  it("retries a slim progress event after a backpressured live send", async () => {
    const { projectRoot, cleanup } = createTempProjectRoot();
    const transcriptPath = path.join(projectRoot, "transcripts", "chat-slim-retry.chat.jsonl");
    fs.mkdirSync(path.dirname(transcriptPath), { recursive: true });
    fs.writeFileSync(transcriptPath, "", "utf8");
    const session = {
      id: "chat-slim-retry",
      laneId: "lane-1",
      transcriptPath,
      status: "running",
      runtimeState: "running",
      lastOutputPreview: "",
    };
    const chatEventEmitter: { current?: (event: AgentChatEventEnvelope) => void } = {};
    const base = createHostArgs(projectRoot, []);
    const host = createSyncHostService({
      ...base,
      pollIntervalMs: 60_000,
      projectId: "project-1",
      db: {
        sync: {
          getSiteId: () => "site-host-chat-slim-retry",
          getDbVersion: () => 0,
          exportChangesSince: () => [],
          applyChanges: () => ({ appliedCount: 0 }),
          discardUnpublishedChangesForTables: () => {},
        },
      },
      deviceRegistryService: {
        ...base.deviceRegistryService,
        upsertPeerMetadata: vi.fn(),
      },
      sessionService: {
        list: () => [session],
        get: (id: string) => (id === "chat-slim-retry" ? session : null),
        readTranscriptTail: async () => "",
      },
      agentChatService: {
        subscribeToEvents: vi.fn((callback: (event: AgentChatEventEnvelope) => void) => {
          chatEventEmitter.current = callback;
          return () => {};
        }),
        getChatEventHistory: vi.fn().mockReturnValue({
          sessionId: "chat-slim-retry",
          events: [],
          truncated: false,
          transcriptTruncated: false,
          windowTruncated: false,
          sessionFound: true,
        }),
        getSessionSummary: vi.fn().mockResolvedValue({ status: "active" }),
      },
    } as unknown as Parameters<typeof createSyncHostService>[0]);
    let peer: Awaited<ReturnType<typeof connectPeer>> | null = null;
    let bufferedAmountSpy: { mockRestore(): void } | null = null;
    const emitChatEvent = (event: AgentChatEventEnvelope): void => {
      const callback = chatEventEmitter.current;
      if (!callback) throw new Error("chat event subscription was not installed");
      callback(event);
    };

    try {
      const port = await host.waitUntilListening();
      peer = await connectPeer(port, host.getBootstrapToken(), "ios-chat-slim-retry", {
        capabilities: [SYNC_MOBILE_CHAT_SLIM_CAPABILITY],
      });
      peer.ws.send(encodeSyncEnvelope({
        type: "chat_subscribe",
        requestId: "chat-slim-retry-initial",
        payload: { sessionId: "chat-slim-retry" },
      }));
      await waitForEnvelope(peer.envelopes, "chat_subscribe", "chat-slim-retry-initial");

      let bufferedAmountReads = 0;
      bufferedAmountSpy = vi
        .spyOn(WebSocket.prototype, "bufferedAmount", "get")
        .mockImplementation(() => {
          bufferedAmountReads += 1;
          return bufferedAmountReads === 1 ? 0 : 4 * 1024 * 1024;
        });
      emitChatEvent({
        sessionId: "chat-slim-retry",
        timestamp: "2026-04-23T10:00:03.000Z",
        sequence: 1,
        event: {
          type: "subagent_progress",
          taskId: "agent-1",
          agentId: "agent-1",
          summary: "working",
        },
      });
      await waitForValue(
        () => bufferedAmountReads >= 2 ? true : undefined,
        "backpressured slim chat event send",
      );
      bufferedAmountSpy.mockRestore();
      bufferedAmountSpy = null;
      expect(peer.envelopes.filter((envelope) => envelope.type === "chat_event")).toHaveLength(0);

      peer.ws.send(encodeSyncEnvelope({
        type: "chat_subscribe",
        requestId: "chat-slim-retry-resume",
        payload: { sessionId: "chat-slim-retry", sinceSeq: 0 },
      }));
      await waitForEnvelope(peer.envelopes, "chat_subscribe", "chat-slim-retry-resume");
      const retried = await waitForValue(
        () => peer?.envelopes.find((envelope) => envelope.type === "chat_event"),
        "retried slim chat event",
      );
      expect(retried.payload).toMatchObject({
        sequence: 1,
        event: { type: "subagent_progress", summary: "working" },
      });

      bufferedAmountReads = 0;
      bufferedAmountSpy = vi
        .spyOn(WebSocket.prototype, "bufferedAmount", "get")
        .mockImplementation(() => {
          bufferedAmountReads += 1;
          return bufferedAmountReads === 1 ? 0 : 4 * 1024 * 1024;
        });
      emitChatEvent({
        sessionId: "chat-slim-retry",
        timestamp: "2026-04-23T10:00:04.000Z",
        sequence: 2,
        event: { type: "text", text: "retry this text" },
      });
      await waitForValue(
        () => bufferedAmountReads >= 2 ? true : undefined,
        "backpressured slim non-progress send",
      );
      bufferedAmountSpy.mockRestore();
      bufferedAmountSpy = null;
      expect(peer.envelopes.filter((envelope) =>
        envelope.type === "chat_event"
        && (envelope.payload as { event?: { type?: string } }).event?.type === "text"
      )).toHaveLength(0);

      peer.ws.send(encodeSyncEnvelope({
        type: "chat_subscribe",
        requestId: "chat-slim-retry-text-resume",
        payload: { sessionId: "chat-slim-retry", sinceSeq: 1 },
      }));
      await waitForEnvelope(peer.envelopes, "chat_subscribe", "chat-slim-retry-text-resume");
      const retriedText = await waitForValue(
        () => peer?.envelopes.find((envelope) =>
          envelope.type === "chat_event"
          && (envelope.payload as { event?: { type?: string } }).event?.type === "text"
        ),
        "retried slim non-progress event",
      );
      expect(retriedText.payload).toMatchObject({
        sequence: 2,
        event: { type: "text", text: "retry this text" },
      });
      expect(peer.envelopes.filter((envelope) =>
        envelope.type === "chat_event"
        && (envelope.payload as { event?: { type?: string } }).event?.type === "text"
      )).toHaveLength(1);

      bufferedAmountReads = 0;
      bufferedAmountSpy = vi
        .spyOn(WebSocket.prototype, "bufferedAmount", "get")
        .mockImplementation(() => {
          bufferedAmountReads += 1;
          return bufferedAmountReads === 1 ? 0 : 4 * 1024 * 1024;
        });
      emitChatEvent({
        sessionId: "chat-slim-retry",
        timestamp: "2026-04-23T10:00:05.000Z",
        sequence: 3,
        event: {
          type: "subagent_progress",
          taskId: "agent-2",
          agentId: "agent-2",
          summary: "stale progress",
        },
      });
      await waitForValue(
        () => bufferedAmountReads >= 2 ? true : undefined,
        "backpressured second slim progress send",
      );
      bufferedAmountSpy.mockRestore();
      bufferedAmountSpy = null;

      bufferedAmountReads = 0;
      bufferedAmountSpy = vi
        .spyOn(WebSocket.prototype, "bufferedAmount", "get")
        .mockImplementation(() => {
          bufferedAmountReads += 1;
          return bufferedAmountReads === 1 ? 0 : 4 * 1024 * 1024;
        });
      emitChatEvent({
        sessionId: "chat-slim-retry",
        timestamp: "2026-04-23T10:00:06.000Z",
        sequence: 4,
        event: {
          type: "subagent_result",
          taskId: "agent-2",
          agentId: "agent-2",
          status: "completed",
          summary: "done",
        },
      });
      await waitForValue(
        () => bufferedAmountReads >= 2 ? true : undefined,
        "backpressured slim terminal send",
      );
      bufferedAmountSpy.mockRestore();
      bufferedAmountSpy = null;

      peer.ws.send(encodeSyncEnvelope({
        type: "chat_subscribe",
        requestId: "chat-slim-retry-terminal-resume",
        payload: { sessionId: "chat-slim-retry", sinceSeq: 2 },
      }));
      await waitForEnvelope(peer.envelopes, "chat_subscribe", "chat-slim-retry-terminal-resume");
      await waitForValue(
        () => peer?.envelopes.find((envelope) =>
          envelope.type === "chat_event"
          && (envelope.payload as { event?: { type?: string; agentId?: string } }).event?.type === "subagent_result"
          && (envelope.payload as { event?: { agentId?: string } }).event?.agentId === "agent-2"
        ),
        "retried slim terminal event",
      );
      expect(peer.envelopes.filter((envelope) =>
        envelope.type === "chat_event"
        && (envelope.payload as { event?: { type?: string; agentId?: string } }).event?.type === "subagent_progress"
        && (envelope.payload as { event?: { agentId?: string } }).event?.agentId === "agent-2"
      )).toHaveLength(0);
    } finally {
      bufferedAmountSpy?.mockRestore();
      try {
        peer?.ws.close();
      } catch {
        // ignore
      }
      await host.dispose();
      cleanup();
    }
  });

  it("serves a mobile tool-result head slice and the scoped full-result fetch", async () => {
    const { projectRoot, cleanup } = createTempProjectRoot();
    const sessionId = "chat-tool-result";
    const itemId = "tool-result-item";
    const transcriptPath = path.join(projectRoot, "transcripts", "chat-tool-result.chat.jsonl");
    fs.mkdirSync(path.dirname(transcriptPath), { recursive: true });
    const fullResult = "x".repeat(8_000);
    const sources = Array.from({ length: 8 }, (_, index) => ({
      kind: "web_search_result" as const,
      url: `https://source-${index}.example/guide`,
      title: `Source ${index}`,
      snippet: "context that should stay on the host ".repeat(500),
      query: "private search wording",
    }));
    const event: AgentChatEventEnvelope = {
      sessionId,
      timestamp: "2026-09-20T10:00:00.000Z",
      sequence: 1,
      event: {
        type: "tool_result",
        tool: "Bash",
        result: fullResult,
        itemId,
        status: "completed",
        sources,
      },
    };
    fs.writeFileSync(transcriptPath, `${JSON.stringify(event)}\n`, "utf8");
    const session = {
      id: sessionId,
      laneId: "lane-1",
      transcriptPath,
      status: "exited",
      runtimeState: "exited",
      lastOutputPreview: "",
    };
    const base = createHostArgs(projectRoot, []);
    const host = createSyncHostService({
      ...base,
      projectId: "project-1",
      db: {
        sync: {
          getSiteId: () => "site-host-chat-tool-result",
          getDbVersion: () => 0,
          exportChangesSince: () => [],
          applyChanges: () => ({ appliedCount: 0 }),
          discardUnpublishedChangesForTables: () => {},
        },
      },
      deviceRegistryService: {
        ...base.deviceRegistryService,
        upsertPeerMetadata: vi.fn(),
      },
      sessionService: {
        list: () => [session],
        get: (id: string) => (id === sessionId ? session : null),
        readTranscriptTail: async () => "",
      },
      agentChatService: {
        subscribeToEvents: vi.fn().mockReturnValue(() => {}),
        getChatEventHistory: vi.fn().mockReturnValue({
          sessionId,
          events: [event],
          truncated: false,
          transcriptTruncated: false,
          windowTruncated: false,
          sessionFound: true,
        }),
        getChatEventHistoryPage: vi.fn().mockResolvedValue({
          sessionId,
          events: [event],
          startOffset: 0,
          hasMore: false,
          sessionFound: true,
        }),
        getSessionSummary: vi.fn().mockResolvedValue({ status: "inactive" }),
      },
    } as unknown as Parameters<typeof createSyncHostService>[0]);
    let peer: Awaited<ReturnType<typeof connectPeer>> | null = null;

    try {
      const port = await host.waitUntilListening();
      peer = await connectPeer(port, host.getBootstrapToken(), "ios-chat-tool-result", {
        capabilities: [SYNC_MOBILE_CHAT_SLIM_CAPABILITY],
      });
      peer.ws.send(encodeSyncEnvelope({
        type: "chat_subscribe",
        requestId: "chat-tool-result-subscribe",
        payload: { sessionId },
      }));
      const snapshot = await waitForEnvelope(peer.envelopes, "chat_subscribe", "chat-tool-result-subscribe");
      const snapshotEvent = (snapshot.payload as { events: AgentChatEventEnvelope[] }).events[0]!;
      expect(snapshotEvent.event).toMatchObject({
        type: "tool_result",
        resultTruncatedForMobile: true,
        resultOriginalBytes: fullResult.length,
        sourceRefsOmittedForMobile: 5,
      });
      expect((snapshotEvent.event as { result: string }).result).not.toBe(fullResult);
      const snapshotSources = (snapshotEvent.event as { sources: Array<{ snippet?: string; query?: string }> }).sources;
      expect(snapshotSources).toHaveLength(3);
      expect(snapshotSources.some((source) => source.snippet || source.query)).toBe(false);

      peer.ws.send(encodeSyncEnvelope({
        type: "chat_history",
        requestId: "chat-tool-result-history-page",
        payload: {
          sessionId,
          beforeOffset: Buffer.byteLength(`${JSON.stringify(event)}\n`, "utf8"),
          maxBytes: 256 * 1_024,
        },
      }));
      const historyPage = await waitForEnvelope(peer.envelopes, "chat_history", "chat-tool-result-history-page");
      const pageEvent = (historyPage.payload as { events: AgentChatEventEnvelope[] }).events[0]!;
      expect(pageEvent.event).toMatchObject({ type: "tool_result", sourceRefsOmittedForMobile: 5 });
      const pageSources = (pageEvent.event as { sources: Array<{ snippet?: string; query?: string }> }).sources;
      expect(pageSources).toHaveLength(3);
      expect(pageSources.some((source) => source.snippet || source.query)).toBe(false);

      peer.ws.send(encodeSyncEnvelope({
        type: "chat_tool_result",
        requestId: "chat-tool-result-fetch",
        payload: { sessionId, itemId },
      }));
      const response = await waitForEnvelope(peer.envelopes, "chat_tool_result", "chat-tool-result-fetch");
      expect(response.payload).toMatchObject({
        sessionId,
        itemId,
        found: true,
        result: fullResult,
        status: "completed",
        tool: "Bash",
      });
    } finally {
      try {
        peer?.ws.close();
      } catch {
        // ignore
      }
      await host.dispose();
      cleanup();
    }
  });
});


describe("mobile chat wire (mobileChatSlimV1)", () => {
  const toolResultEnvelope = (result: unknown) => ({
    sessionId: "session-slim",
    timestamp: "2026-09-19T12:00:00.000Z",
    sequence: 1,
    event: {
      type: "tool_result" as const,
      tool: "Bash",
      result,
      itemId: "item-1",
      status: "completed" as const,
    },
  });

  it("caps a tool result far below the shared 16 KB wire cap and flags the fetch", () => {
    const envelope = toolResultEnvelope("x".repeat(60_000));
    const shared = compactChatEventEnvelopeForSync(envelope) as typeof envelope;
    const mobile = compactChatEventEnvelopeForMobileSync(envelope) as typeof envelope;
    const sharedBytes = Buffer.byteLength(JSON.stringify(shared.event.result), "utf8");
    const mobileBytes = Buffer.byteLength(JSON.stringify(mobile.event.result), "utf8");
    expect(sharedBytes).toBeGreaterThan(8_000);
    expect(mobileBytes).toBeLessThan(3_000);
    expect((mobile.event as { resultTruncatedForMobile?: boolean }).resultTruncatedForMobile).toBe(true);
    // The shared wire — desktop and hosted web — is untouched.
    expect((shared.event as { resultTruncatedForMobile?: boolean }).resultTruncatedForMobile).toBeUndefined();
  });

});

describe("chat event replay buffer (resumable chat streams)", () => {
  const sessionId = "session-replay";

  function chatEnvelope(sequence: number, text = `event-${sequence}`, session = sessionId): AgentChatEventEnvelope {
    return {
      sessionId: session,
      timestamp: new Date(1_700_000_000_000 + sequence * 1_000).toISOString(),
      sequence,
      event: { type: "text", text } as AgentChatEventEnvelope["event"],
    };
  }

  it("assigns monotonically increasing seqs and dedupes by delivery key", () => {
    const buffer = createChatEventReplayBuffer();
    const first = chatEnvelope(1);
    expect(recordChatEventInReplayBuffer(buffer, first)).toBe(1);
    expect(recordChatEventInReplayBuffer(buffer, chatEnvelope(2))).toBe(2);
    // Same logical event observed again (live broadcast + transcript pump)
    // must resolve to the seq already assigned, not mint a new one.
    expect(recordChatEventInReplayBuffer(buffer, first)).toBe(1);
    expect(buffer.latestSeq).toBe(2);
    expect(buffer.entries.map((entry) => entry.seq)).toEqual([1, 2]);
  });

  it("continues above a rehydrated host high-water without reusing a session seq", () => {
    const beforeHydration = createChatEventReplayBuffer();
    expect(recordChatEventInReplayBuffer(beforeHydration, chatEnvelope(40))).toBe(40);

    const afterHydration = createChatEventReplayBuffer(beforeHydration.latestSeq);
    // Even a legacy/reset source envelope cannot make the new host reuse 40.
    const resetSourceEvent = chatEnvelope(1, "first event after host hydration");
    expect(recordChatEventInReplayBuffer(afterHydration, resetSourceEvent)).toBe(41);
    expect(new Set([
      `${sessionId}:${beforeHydration.entries[0]!.seq}`,
      `${sessionId}:${afterHydration.entries[0]!.seq}`,
    ]).size).toBe(2);
    expect(afterHydration.latestSeq).toBe(41);
  });

  it("keeps legacy event envelopes compatible while using durable sequence floors when present", () => {
    const legacy = chatEnvelope(1) as AgentChatEventEnvelope & { sequence?: number };
    delete legacy.sequence;
    const legacyBuffer = createChatEventReplayBuffer();
    expect(recordChatEventInReplayBuffer(legacyBuffer, legacy)).toBe(1);

    const modernBuffer = createChatEventReplayBuffer();
    expect(recordChatEventInReplayBuffer(modernBuffer, chatEnvelope(73))).toBe(73);
    expect(modernBuffer.entries[0]?.event).not.toHaveProperty("seq");
  });

  it("falls back to snapshot for a fresh subscribe without sinceSeq", () => {
    const buffer = createChatEventReplayBuffer();
    recordChatEventInReplayBuffer(buffer, chatEnvelope(1));
    expect(planChatEventResume(buffer, undefined)).toEqual({ mode: "snapshot" });
    expect(planChatEventResume(buffer, null)).toEqual({ mode: "snapshot" });
    expect(planChatEventResume(buffer, "3")).toEqual({ mode: "snapshot" });
    expect(planChatEventResume(buffer, -1)).toEqual({ mode: "snapshot" });
    expect(planChatEventResume(buffer, 1.5)).toEqual({ mode: "snapshot" });
    // No buffer for the session at all (e.g. host restart) → snapshot.
    expect(planChatEventResume(undefined, 3)).toEqual({ mode: "snapshot" });
  });

  it("replays exactly the missed events when the buffer covers the gap", () => {
    const buffer = createChatEventReplayBuffer();
    for (let index = 1; index <= 6; index += 1) {
      recordChatEventInReplayBuffer(buffer, chatEnvelope(index));
    }
    const plan = planChatEventResume(buffer, 3);
    expect(plan.mode).toBe("replay");
    if (plan.mode !== "replay") throw new Error("expected replay");
    expect(plan.entries.map((entry) => entry.seq)).toEqual([4, 5, 6]);
    // sinceSeq of 0 resumes from the very beginning while the buffer is intact.
    const fromStart = planChatEventResume(buffer, 0);
    if (fromStart.mode !== "replay") throw new Error("expected replay");
    expect(fromStart.entries.map((entry) => entry.seq)).toEqual([1, 2, 3, 4, 5, 6]);
  });

  it("replays nothing when the client is already current", () => {
    const buffer = createChatEventReplayBuffer();
    recordChatEventInReplayBuffer(buffer, chatEnvelope(1));
    recordChatEventInReplayBuffer(buffer, chatEnvelope(2));
    expect(planChatEventResume(buffer, 2)).toEqual({ mode: "replay", entries: [] });
  });

  it("falls back to snapshot when the gap predates the ring buffer", () => {
    const buffer = createChatEventReplayBuffer();
    for (let index = 1; index <= CHAT_EVENT_REPLAY_MAX_EVENTS + 10; index += 1) {
      recordChatEventInReplayBuffer(buffer, chatEnvelope(index));
    }
    expect(buffer.entries.length).toBe(CHAT_EVENT_REPLAY_MAX_EVENTS);
    const oldestBuffered = buffer.entries[0]!.seq;
    // Client last saw an event that has been evicted → cannot prove
    // continuity → snapshot.
    expect(planChatEventResume(buffer, oldestBuffered - 2)).toEqual({ mode: "snapshot" });
    // But the boundary case (sinceSeq + 1 is still buffered) replays fine.
    const boundary = planChatEventResume(buffer, oldestBuffered - 1);
    expect(boundary.mode).toBe("replay");
    if (boundary.mode !== "replay") throw new Error("expected replay");
    expect(boundary.entries[0]!.seq).toBe(oldestBuffered);
    expect(boundary.entries.at(-1)!.seq).toBe(buffer.latestSeq);
  });

  it("falls back to snapshot when sinceSeq is from a newer epoch than the buffer", () => {
    const buffer = createChatEventReplayBuffer();
    recordChatEventInReplayBuffer(buffer, chatEnvelope(1));
    // e.g. host restarted and reset its counter; the client's watermark is
    // ahead of everything the host has ever assigned.
    expect(planChatEventResume(buffer, 42)).toEqual({ mode: "snapshot" });
  });

  it("evicts oldest events when the byte budget is exceeded", () => {
    const buffer = createChatEventReplayBuffer();
    const bigText = "x".repeat(900_000);
    recordChatEventInReplayBuffer(buffer, chatEnvelope(1, bigText));
    recordChatEventInReplayBuffer(buffer, chatEnvelope(2, bigText));
    recordChatEventInReplayBuffer(buffer, chatEnvelope(3, bigText));
    expect(buffer.totalBytes).toBeLessThanOrEqual(CHAT_EVENT_REPLAY_MAX_BYTES);
    expect(buffer.entries[0]!.seq).toBeGreaterThan(1);
    expect(buffer.latestSeq).toBe(3);
    // The evicted event forces a snapshot for clients that far behind…
    expect(planChatEventResume(buffer, 0)).toEqual({ mode: "snapshot" });
    // …while recent clients still resume.
    const plan = planChatEventResume(buffer, buffer.entries[0]!.seq);
    expect(plan.mode).toBe("replay");
  });

  it("compacts oversized inline images in sync envelopes without mutating desktop events", () => {
    const imageDataUrl = `data:image/png;base64,${"A".repeat(80 * 1024)}`;
    const generated: AgentChatEventEnvelope = {
      sessionId,
      timestamp: "2026-07-09T00:00:00.000Z",
      sequence: 1,
      event: {
        type: "codex_image_generation",
        itemId: "generated-image",
        result: imageDataUrl,
        savedPath: imageDataUrl,
        status: "completed",
      },
    };
    const viewed: AgentChatEventEnvelope = {
      sessionId,
      timestamp: "2026-07-09T00:00:01.000Z",
      sequence: 2,
      event: {
        type: "codex_image_view",
        itemId: "viewed-image",
        url: imageDataUrl,
        path: imageDataUrl,
        status: "completed",
      },
    };

    const compactedGenerated = compactChatEventEnvelopeForSync(generated);
    const compactedViewed = compactChatEventEnvelopeForSync(viewed);

    expect(compactedGenerated.event).toMatchObject({
      type: "codex_image_generation",
      result: null,
      savedPath: null,
      resultOriginalBytes: Buffer.byteLength(imageDataUrl, "utf8"),
      resultOmittedBytes: Buffer.byteLength(imageDataUrl, "utf8"),
    });
    expect(compactedViewed.event).toMatchObject({
      type: "codex_image_view",
      url: null,
      path: null,
      urlOriginalBytes: Buffer.byteLength(imageDataUrl, "utf8"),
      urlOmittedBytes: Buffer.byteLength(imageDataUrl, "utf8"),
    });
    expect(generated.event).toMatchObject({ result: imageDataUrl, savedPath: imageDataUrl });
    expect(viewed.event).toMatchObject({ url: imageDataUrl, path: imageDataUrl });
    expect(JSON.stringify(compactedGenerated)).not.toContain("A".repeat(1024));
    expect(JSON.stringify(compactedViewed)).not.toContain("A".repeat(1024));
  });

  it("redacts nested tool-result images while preserving small and ordinary values", () => {
    const largeImage = `data:image/png;base64,${"C".repeat(80 * 1024)}`;
    const smallImage = "data:image/png;base64,AAAA";
    const result = {
      output: {
        images: [largeImage, smallImage],
        message: "generated two previews",
      },
      count: 2,
    };
    const desktopEnvelope: AgentChatEventEnvelope = {
      sessionId,
      timestamp: "2026-07-09T00:00:02.000Z",
      sequence: 3,
      event: {
        type: "tool_result",
        tool: "mcp__images__generate",
        itemId: "tool-result-image",
        result,
        status: "completed",
      },
    };

    const compacted = compactChatEventEnvelopeForSync(desktopEnvelope);
    // The wire now runs the same compaction the stored transcript does, so the
    // redaction notice and the byte accounting are the storage policy's: the
    // original size is measured over the pretty-printed serialization the
    // compactor works on, not a compact `JSON.stringify`.
    expect(compacted.event).toMatchObject({
      type: "tool_result",
      result: {
        output: {
          images: [
            `[DAEX] Inline image was left out (${Buffer.byteLength(largeImage, "utf8")} bytes).`,
            smallImage,
          ],
          message: "generated two previews",
        },
        count: 2,
      },
      resultOriginalBytes: Buffer.byteLength(JSON.stringify(result, null, 2), "utf8"),
      resultOmittedBytes: Buffer.byteLength(largeImage, "utf8"),
    });
    expect(desktopEnvelope.event).toMatchObject({ result });
    expect((desktopEnvelope.event as { result: unknown }).result).toBe(result);
    expect(JSON.stringify(compacted)).not.toContain("C".repeat(1024));

    const smallOnly: AgentChatEventEnvelope = {
      ...desktopEnvelope,
      sequence: 4,
      event: {
        type: "tool_result",
        tool: "mcp__images__generate",
        itemId: "tool-result-small-image",
        result: { image: smallImage, message: "keep me" },
        status: "completed",
      },
    };
    expect(compactChatEventEnvelopeForSync(smallOnly)).toBe(smallOnly);
  });

  it("retains only compacted image envelopes in the mobile replay ring", () => {
    const buffer = createChatEventReplayBuffer();
    const imageDataUrl = `data:image/png;base64,${"B".repeat(900_000)}`;
    const desktopEnvelope: AgentChatEventEnvelope = {
      sessionId,
      timestamp: "2026-07-09T00:00:00.000Z",
      sequence: 1,
      event: {
        type: "codex_image_generation",
        itemId: "droid-image",
        result: imageDataUrl,
        status: "completed",
      },
    };

    expect(recordChatEventInReplayBuffer(buffer, desktopEnvelope)).toBe(1);
    expect(buffer.entries).toHaveLength(1);
    expect(buffer.totalBytes).toBeLessThan(2_000);
    expect(buffer.entries[0]!.event.event).toMatchObject({
      type: "codex_image_generation",
      result: null,
      resultOriginalBytes: Buffer.byteLength(imageDataUrl, "utf8"),
      resultOmittedBytes: Buffer.byteLength(imageDataUrl, "utf8"),
    });
    expect(desktopEnvelope.event).toMatchObject({ result: imageDataUrl });
  });

  it("retains only redacted nested tool results in the mobile replay ring", () => {
    const buffer = createChatEventReplayBuffer();
    const imageDataUrl = `data:image/jpeg;base64,${"D".repeat(900_000)}`;
    const result = { response: { content: [{ type: "image", data: imageDataUrl }] } };
    const desktopEnvelope: AgentChatEventEnvelope = {
      sessionId,
      timestamp: "2026-07-09T00:00:03.000Z",
      sequence: 1,
      event: {
        type: "tool_result",
        tool: "mcp__computer__screenshot",
        itemId: "nested-image-tool-result",
        result,
        status: "completed",
      },
    };

    expect(recordChatEventInReplayBuffer(buffer, desktopEnvelope)).toBe(1);
    expect(buffer.entries).toHaveLength(1);
    expect(buffer.totalBytes).toBeLessThan(2_000);
    expect(buffer.entries[0]!.event.event).toMatchObject({
      type: "tool_result",
      resultOmittedBytes: Buffer.byteLength(imageDataUrl, "utf8"),
    });
    expect(JSON.stringify(buffer.entries[0]!.event)).not.toContain("D".repeat(1024));
    expect((desktopEnvelope.event as { result: unknown }).result).toBe(result);
    expect(JSON.stringify(desktopEnvelope)).toContain("D".repeat(1024));
  });
});

describe("terminal byte-offset streaming, history paging, and resize ownership", () => {
  // 5000 ASCII bytes so byte offsets equal string indices in assertions.
  const TRANSCRIPT_CONTENT = "0123456789".repeat(500);
  const SCREEN_CSI = "\x1b[?1049h\x1b[Hhello";

  beforeEach(() => {
    publishMock.mockReset();
    spawnMock.mockReset();
    bonjourDestroyMock.mockReset();
    bonjourConstructorMock.mockReset();
    spawnMock.mockImplementation(() => ({ kill: vi.fn(), once: vi.fn(), unref: vi.fn() }));
  });

  function createTerminalHost(
    projectRoot: string,
    overrides: Partial<Parameters<typeof createSyncHostService>[0]> = {},
  ) {
    const transcriptPath = path.join(projectRoot, "transcripts", "session-1.log");
    fs.mkdirSync(path.dirname(transcriptPath), { recursive: true });
    fs.writeFileSync(transcriptPath, TRANSCRIPT_CONTENT);
    const session = {
      id: "session-1",
      laneId: "lane-1",
      transcriptPath,
      status: "running",
      runtimeState: "running",
      lastOutputPreview: "preview",
    };
    const readTranscriptTail = vi.fn(async () => "tail-snapshot");
    const readTranscriptSnapshot = vi.fn(async (args: { sessionId: string; maxBytes: number }) => {
      const endOffset = Buffer.byteLength(TRANSCRIPT_CONTENT, "utf8");
      const startOffset = Math.max(0, endOffset - args.maxBytes);
      return {
        data: TRANSCRIPT_CONTENT.slice(startOffset),
        startOffset,
        endOffset,
      };
    });
    const readTranscriptRange = vi.fn(async (args: { sessionId: string; startOffset: number; endOffset: number }) => ({
      data: TRANSCRIPT_CONTENT.slice(args.startOffset, args.endOffset),
      startOffset: args.startOffset,
      endOffset: args.endOffset,
    }));
    const getTranscriptWindow = vi.fn(() => ({
      startOffset: 0,
      endOffset: Buffer.byteLength(TRANSCRIPT_CONTENT, "utf8"),
      retainedBytes: Buffer.byteLength(TRANSCRIPT_CONTENT, "utf8"),
    }));
    const resizeBySessionId = vi.fn().mockReturnValue(true);
    const restoreDesktopSizeBySessionId = vi.fn().mockReturnValue(true);
    const hasLivePty = vi.fn().mockReturnValue(true);
    const writeBySessionId = vi.fn().mockReturnValue(true);
    const readScreenSnapshot = vi.fn((id: string) => (
      id === "session-1"
        ? { cols: 80, rows: 24, bufferType: "alternate" as const, serialized: SCREEN_CSI }
        : null
    ));
    let sessionAvailable = true;
    const base = createHostArgs(projectRoot, []);
    const host = createSyncHostService({
      ...base,
      projectId: "project-1",
      db: {
        sync: {
          getSiteId: () => "site-host-terminal",
          getDbVersion: () => 0,
          exportChangesSince: () => [],
          applyChanges: () => ({ appliedCount: 0 }),
          discardUnpublishedChangesForTables: () => {},
        },
      },
      deviceRegistryService: {
        ...base.deviceRegistryService,
        upsertPeerMetadata: vi.fn(),
      },
      sessionService: {
        list: () => [session],
        get: (id: string) => (sessionAvailable && id === "session-1" ? session : null),
        readTranscriptTail: async () => "",
      },
      ptyService: {
        create: vi.fn(),
        readTranscriptTail,
        readTranscriptSnapshot,
        readTranscriptRange,
        getTranscriptWindow,
        writeBySessionId,
        resizeBySessionId,
        restoreDesktopSizeBySessionId,
        hasLivePty,
        readScreenSnapshot,
        enrichSessions: (rows: unknown[]) => rows,
      },
      ...overrides,
    } as unknown as Parameters<typeof createSyncHostService>[0]);
    return {
      host,
      readTranscriptTail,
      readTranscriptSnapshot,
      readTranscriptRange,
      getTranscriptWindow,
      writeBySessionId,
      resizeBySessionId,
      restoreDesktopSizeBySessionId,
      hasLivePty,
      readScreenSnapshot,
      setSessionAvailable: (available: boolean) => { sessionAvailable = available; },
    };
  }

  async function connectTerminalPeer(port: number, token: string, deviceId: string) {
    const ws = new WebSocket(`ws://127.0.0.1:${port}`);
    const tracked = trackClientEnvelopes(ws);
    await new Promise<void>((resolve, reject) => {
      ws.once("open", () => resolve());
      ws.once("error", reject);
    });
    ws.send(encodeSyncEnvelope({
      type: "hello",
      payload: {
        peer: {
          deviceId,
          deviceName: deviceId,
          platform: "iOS",
          deviceType: "phone",
          siteId: `${deviceId}-site`,
          dbVersion: 0,
        },
        auth: { kind: "bootstrap", token },
      },
    }));
    await waitForValue(
      () => tracked.envelopes.find((envelope) => envelope.type === "hello_ok"),
      `hello_ok for ${deviceId}`,
    );
    return { ws, ...tracked };
  }

  function nextResponse(envelopes: ParsedSyncEnvelope[], type: string, requestId: string) {
    return waitForValue(
      () => envelopes.find((envelope) => envelope.type === type && envelope.requestId === requestId),
      `${type} response ${requestId}`,
    );
  }

  it("answers terminal_subscribe with a delta when sinceOffset fits the budget, else a tail snapshot with offsets", async () => {
    const { projectRoot, cleanup } = createTempProjectRoot();
    const { host, readTranscriptTail, readTranscriptSnapshot, readTranscriptRange } = createTerminalHost(projectRoot);
    let client: Awaited<ReturnType<typeof connectTerminalPeer>> | null = null;
    try {
      const port = await host.waitUntilListening();
      client = await connectTerminalPeer(port, host.getBootstrapToken(), "ios-terminal-1");

      client.ws.send(encodeSyncEnvelope({
        type: "terminal_subscribe",
        requestId: "sub-delta",
        payload: { sessionId: "session-1", maxBytes: 32_000, sinceOffset: 4_988 },
      }));
      const delta = await nextResponse(client.envelopes, "terminal_snapshot", "sub-delta");
      expect(delta.payload).toMatchObject({
        sessionId: "session-1",
        transcript: TRANSCRIPT_CONTENT.slice(4_988),
        delta: true,
        startOffset: 4_988,
        endOffset: 5_000,
      });
      expect((delta.payload as { screen?: unknown }).screen).toBeUndefined();
      expect(readTranscriptSnapshot).toHaveBeenCalledWith({
        sessionId: "session-1",
        maxBytes: 32_000,
        alignStartToSafeBoundary: true,
      });
      expect(readTranscriptRange).not.toHaveBeenCalled();
      expect(readTranscriptTail).not.toHaveBeenCalled();

      // Gap larger than the budget → full tail snapshot (delta omitted).
      client.ws.send(encodeSyncEnvelope({
        type: "terminal_subscribe",
        requestId: "sub-full",
        payload: { sessionId: "session-1", maxBytes: 1_024, sinceOffset: 0 },
      }));
      const full = await nextResponse(client.envelopes, "terminal_snapshot", "sub-full");
      expect(full.payload).toMatchObject({
        sessionId: "session-1",
        transcript: TRANSCRIPT_CONTENT.slice(5_000 - 1_024),
        startOffset: 5_000 - 1_024,
        endOffset: 5_000,
        screen: {
          cols: 80,
          rows: 24,
          bufferType: "alternate",
          serialized: SCREEN_CSI,
        },
      });
      expect((full.payload as { delta?: boolean }).delta).toBeUndefined();
      expect(readTranscriptTail).not.toHaveBeenCalled();

      // sinceOffset beyond the transcript end (host restarted with a fresh
      // file, client watermark stale) → full snapshot, not a delta.
      client.ws.send(encodeSyncEnvelope({
        type: "terminal_subscribe",
        requestId: "sub-stale",
        payload: { sessionId: "session-1", maxBytes: 32_000, sinceOffset: 9_999 },
      }));
      const stale = await nextResponse(client.envelopes, "terminal_snapshot", "sub-stale");
      expect((stale.payload as { delta?: boolean }).delta).toBeUndefined();
      expect((stale.payload as { transcript: string }).transcript).toBe(TRANSCRIPT_CONTENT);

      readTranscriptSnapshot.mockResolvedValueOnce({
        data: `${TRANSCRIPT_CONTENT}buffered`,
        startOffset: 0,
        endOffset: 5_008,
      });
      client.ws.send(encodeSyncEnvelope({
        type: "terminal_subscribe",
        requestId: "sub-buffered",
        payload: { sessionId: "session-1", maxBytes: 1_024, sinceOffset: 0 },
      }));
      const buffered = await nextResponse(client.envelopes, "terminal_snapshot", "sub-buffered");
      expect(buffered.payload).toMatchObject({
        sessionId: "session-1",
        transcript: `${TRANSCRIPT_CONTENT}buffered`,
        startOffset: 0,
        endOffset: 5_008,
      });
    } finally {
      try {
        client?.ws.close();
      } catch {
        // ignore
      }
      await host.dispose();
      cleanup();
    }
  });

  it("omits an oversized current-screen serialize instead of slicing CSI", async () => {
    const { projectRoot, cleanup } = createTempProjectRoot();
    const { host, readScreenSnapshot } = createTerminalHost(projectRoot);
    readScreenSnapshot.mockReturnValue({
      cols: 80,
      rows: 24,
      bufferType: "alternate",
      serialized: "x".repeat(256_001),
    });
    let client: Awaited<ReturnType<typeof connectTerminalPeer>> | null = null;
    try {
      client = await connectTerminalPeer(
        await host.waitUntilListening(),
        host.getBootstrapToken(),
        "ios-terminal-screen-cap",
      );
      client.ws.send(encodeSyncEnvelope({
        type: "terminal_subscribe",
        requestId: "sub-screen-cap",
        payload: { sessionId: "session-1", maxBytes: 32_000 },
      }));
      const snapshot = await nextResponse(client.envelopes, "terminal_snapshot", "sub-screen-cap");
      expect((snapshot.payload as { screen?: unknown }).screen).toBeUndefined();
      expect((snapshot.payload as { transcript: string }).transcript).toBe(TRANSCRIPT_CONTENT);
    } finally {
      try { client?.ws.close(); } catch { /* ignore */ }
      await host.dispose();
      cleanup();
    }
  });

  it("keeps the sync socket open when snapshot catch-up overflows unreconstructable events", async () => {
    const { projectRoot, cleanup } = createTempProjectRoot();
    const { host, readTranscriptSnapshot } = createTerminalHost(projectRoot);
    let resolveFirstSnapshot!: (snapshot: { data: string; startOffset: number; endOffset: number }) => void;
    readTranscriptSnapshot.mockImplementationOnce(() => new Promise<{
      data: string;
      startOffset: number;
      endOffset: number;
    }>((resolve) => {
      resolveFirstSnapshot = resolve;
    }));
    let client: Awaited<ReturnType<typeof connectTerminalPeer>> | null = null;
    try {
      client = await connectTerminalPeer(
        await host.waitUntilListening(),
        host.getBootstrapToken(),
        "ios-terminal-catchup-overflow",
      );
      client.ws.send(encodeSyncEnvelope({
        type: "terminal_subscribe",
        requestId: "overflow-untracked",
        payload: { sessionId: "session-1", maxBytes: 32_000 },
      }));
      await waitForValue(
        () => readTranscriptSnapshot.mock.calls.length > 0 ? true : null,
        "overflow terminal snapshot capture",
      );
      for (let i = 0; i < 257; i += 1) {
        host.handlePtyData({
          sessionId: "session-1",
          ptyId: "pty-1",
          data: "x",
          offset: null,
        });
      }
      resolveFirstSnapshot({ data: TRANSCRIPT_CONTENT, startOffset: 0, endOffset: 5_000 });

      const snapshot = await nextResponse(client.envelopes, "terminal_snapshot", "overflow-untracked");
      expect(snapshot.payload).toMatchObject({
        sessionId: "session-1",
        transcript: TRANSCRIPT_CONTENT,
        screen: { serialized: SCREEN_CSI },
      });
      expect(client.ws.readyState).toBe(WebSocket.OPEN);
      expect(client.closeEvents).toEqual([]);
    } finally {
      try { client?.ws.close(); } catch { /* ignore */ }
      await host.dispose();
      cleanup();
    }
  });

  it("sends the last captured transcript when capture attempts exhaust without ever failing", async () => {
    const { projectRoot, cleanup } = createTempProjectRoot();
    const { host, readTranscriptSnapshot } = createTerminalHost(projectRoot);
    const captures: Array<(snapshot: { data: string; startOffset: number; endOffset: number }) => void> = [];
    readTranscriptSnapshot.mockImplementation(() => new Promise<{
      data: string;
      startOffset: number;
      endOffset: number;
    }>((resolve) => {
      captures.push(resolve);
    }));
    let client: Awaited<ReturnType<typeof connectTerminalPeer>> | null = null;
    try {
      client = await connectTerminalPeer(
        await host.waitUntilListening(),
        host.getBootstrapToken(),
        "ios-terminal-capture-exhausted",
      );
      client.ws.send(encodeSyncEnvelope({
        type: "terminal_subscribe",
        requestId: "exhausted-recapture",
        payload: { sessionId: "session-1", maxBytes: 32_000 },
      }));
      await waitForValue(
        () => captures.length > 0 ? true : null,
        "first exhausted-recapture snapshot capture",
      );
      host.handlePtyData({
        sessionId: "session-1",
        ptyId: "pty-1",
        data: "x",
        offset: 6_000,
      });
      captures[0]!({ data: "CAPTURE-1", startOffset: 0, endOffset: 5_000 });
      for (let attempt = 1; attempt < 4; attempt += 1) {
        await waitForValue(
          () => captures.length > attempt ? true : null,
          `exhausted-recapture snapshot capture ${attempt + 1}`,
        );
        captures[attempt]!({
          data: `CAPTURE-${attempt + 1}`,
          startOffset: 0,
          endOffset: 5_000,
        });
      }

      const snapshot = await nextResponse(client.envelopes, "terminal_snapshot", "exhausted-recapture");
      expect(readTranscriptSnapshot).toHaveBeenCalledTimes(4);
      expect(snapshot.payload).toMatchObject({
        sessionId: "session-1",
        transcript: "CAPTURE-4",
        screen: { serialized: SCREEN_CSI },
      });
      expect(client.ws.readyState).toBe(WebSocket.OPEN);
      expect(client.closeEvents).toEqual([]);
    } finally {
      try { client?.ws.close(); } catch { /* ignore */ }
      await host.dispose();
      cleanup();
    }
  });

  it("replaces with a tail snapshot when sinceOffset already equals the transcript end", async () => {
    const { projectRoot, cleanup } = createTempProjectRoot();
    const { host, readTranscriptTail, readTranscriptSnapshot, readTranscriptRange } = createTerminalHost(projectRoot);
    let client: Awaited<ReturnType<typeof connectTerminalPeer>> | null = null;
    try {
      const port = await host.waitUntilListening();
      client = await connectTerminalPeer(port, host.getBootstrapToken(), "ios-terminal-current-offset");
      client.ws.send(encodeSyncEnvelope({
        type: "terminal_subscribe",
        requestId: "sub-current-offset",
        payload: { sessionId: "session-1", maxBytes: 32_000, sinceOffset: 5_000 },
      }));

      const snapshot = await nextResponse(client.envelopes, "terminal_snapshot", "sub-current-offset");
      expect(snapshot.payload).toMatchObject({
        sessionId: "session-1",
        transcript: TRANSCRIPT_CONTENT,
        startOffset: 0,
        endOffset: 5_000,
      });
      expect((snapshot.payload as { delta?: boolean }).delta).toBeUndefined();
      expect(readTranscriptRange).not.toHaveBeenCalled();
      expect(readTranscriptSnapshot).toHaveBeenCalledWith({
        sessionId: "session-1",
        maxBytes: 32_000,
        alignStartToSafeBoundary: true,
      });
      expect(readTranscriptTail).not.toHaveBeenCalled();
    } finally {
      client?.ws.close();
      await host.dispose();
      cleanup();
    }
  });

  it("sends a deferred terminal snapshot before newer data and exit events", async () => {
    const { projectRoot, cleanup } = createTempProjectRoot();
    const { host, readTranscriptSnapshot } = createTerminalHost(projectRoot);
    let resolveSnapshot!: (snapshot: { data: string; startOffset: number; endOffset: number }) => void;
    readTranscriptSnapshot.mockImplementationOnce(() => new Promise<{
      data: string;
      startOffset: number;
      endOffset: number;
    }>((resolve) => {
      resolveSnapshot = resolve;
    }));
    let client: Awaited<ReturnType<typeof connectTerminalPeer>> | null = null;
    try {
      client = await connectTerminalPeer(
        await host.waitUntilListening(),
        host.getBootstrapToken(),
        "ios-terminal-snapshot-order",
      );
      client.ws.send(encodeSyncEnvelope({
        type: "terminal_subscribe",
        requestId: "ordered-subscribe",
        payload: { sessionId: "session-1", maxBytes: 32_000 },
      }));
      await waitForValue(
        () => readTranscriptSnapshot.mock.calls.length > 0 ? true : null,
        "deferred terminal snapshot capture",
      );

      host.handlePtyData({
        sessionId: "session-1",
        ptyId: "pty-1",
        data: "new",
        offset: 5_003,
      });
      host.handlePtyExit({ sessionId: "session-1", ptyId: "pty-1", exitCode: 0 });
      expect(client.envelopes.some((envelope) => (
        envelope.type === "terminal_snapshot" || envelope.type === "terminal_data" || envelope.type === "terminal_exit"
      ))).toBe(false);

      resolveSnapshot({ data: TRANSCRIPT_CONTENT, startOffset: 0, endOffset: 5_000 });
      await nextResponse(client.envelopes, "terminal_snapshot", "ordered-subscribe");
      await waitForValue(
        () => client!.envelopes.find((envelope) => envelope.type === "terminal_exit"),
        "queued terminal exit",
      );
      const streamed = client.envelopes.filter((envelope) => (
        envelope.type === "terminal_snapshot" || envelope.type === "terminal_data" || envelope.type === "terminal_exit"
      ));
      expect(streamed.map((envelope) => envelope.type)).toEqual([
        "terminal_snapshot",
        "terminal_data",
        "terminal_exit",
      ]);
      expect(streamed[1]!.payload).toMatchObject({ data: "new", offset: 5_003 });
    } finally {
      try { client?.ws.close(); } catch { /* ignore */ }
      await host.dispose();
      cleanup();
    }
  });

  it("does not replay terminal data already covered by a deferred snapshot", async () => {
    const { projectRoot, cleanup } = createTempProjectRoot();
    const { host, readTranscriptSnapshot } = createTerminalHost(projectRoot);
    let resolveSnapshot!: (snapshot: { data: string; startOffset: number; endOffset: number }) => void;
    readTranscriptSnapshot.mockImplementationOnce(() => new Promise<{
      data: string;
      startOffset: number;
      endOffset: number;
    }>((resolve) => {
      resolveSnapshot = resolve;
    }));
    let client: Awaited<ReturnType<typeof connectTerminalPeer>> | null = null;
    try {
      client = await connectTerminalPeer(
        await host.waitUntilListening(),
        host.getBootstrapToken(),
        "ios-terminal-snapshot-dedupe",
      );
      client.ws.send(encodeSyncEnvelope({
        type: "terminal_subscribe",
        requestId: "covered-subscribe",
        payload: { sessionId: "session-1", maxBytes: 32_000 },
      }));
      await waitForValue(
        () => readTranscriptSnapshot.mock.calls.length > 0 ? true : null,
        "covered terminal snapshot capture",
      );
      host.handlePtyData({
        sessionId: "session-1",
        ptyId: "pty-1",
        data: "!",
        offset: 5_001,
      });
      resolveSnapshot({ data: `${TRANSCRIPT_CONTENT}!`, startOffset: 0, endOffset: 5_001 });

      const snapshot = await nextResponse(client.envelopes, "terminal_snapshot", "covered-subscribe");
      expect(snapshot.payload).toMatchObject({ transcript: `${TRANSCRIPT_CONTENT}!`, endOffset: 5_001 });
      await new Promise((resolve) => setTimeout(resolve, 25));
      expect(client.envelopes.filter((envelope) => envelope.type === "terminal_data")).toEqual([]);
    } finally {
      try { client?.ws.close(); } catch { /* ignore */ }
      await host.dispose();
      cleanup();
    }
  });

  it("trims a UTF-8-safe overlap before flushing data queued behind a snapshot", async () => {
    const { projectRoot, cleanup } = createTempProjectRoot();
    const { host, readTranscriptSnapshot } = createTerminalHost(projectRoot);
    let resolveSnapshot!: (snapshot: { data: string; startOffset: number; endOffset: number }) => void;
    readTranscriptSnapshot.mockImplementationOnce(() => new Promise<{
      data: string;
      startOffset: number;
      endOffset: number;
    }>((resolve) => {
      resolveSnapshot = resolve;
    }));
    let client: Awaited<ReturnType<typeof connectTerminalPeer>> | null = null;
    try {
      client = await connectTerminalPeer(
        await host.waitUntilListening(),
        host.getBootstrapToken(),
        "ios-terminal-snapshot-utf8-overlap",
      );
      client.ws.send(encodeSyncEnvelope({
        type: "terminal_subscribe",
        requestId: "utf8-overlap-subscribe",
        payload: { sessionId: "session-1", maxBytes: 32_000 },
      }));
      await waitForValue(
        () => readTranscriptSnapshot.mock.calls.length > 0 ? true : null,
        "UTF-8 overlap snapshot capture",
      );
      host.handlePtyData({
        sessionId: "session-1",
        ptyId: "pty-1",
        data: "🙂!",
        offset: 5_005,
      });
      resolveSnapshot({ data: `${TRANSCRIPT_CONTENT}🙂`, startOffset: 0, endOffset: 5_004 });

      await nextResponse(client.envelopes, "terminal_snapshot", "utf8-overlap-subscribe");
      const streamed = await waitForValue(
        () => client!.envelopes.find((envelope) => envelope.type === "terminal_data"),
        "trimmed terminal data",
      );
      expect(streamed.payload).toMatchObject({ data: "!", offset: 5_005 });
    } finally {
      try { client?.ws.close(); } catch { /* ignore */ }
      await host.dispose();
      cleanup();
    }
  });

  it("recaptures before flushing offsetless data queued during a terminal snapshot", async () => {
    const { projectRoot, cleanup } = createTempProjectRoot();
    const { host, readTranscriptSnapshot } = createTerminalHost(projectRoot);
    let resolveFirstSnapshot!: (snapshot: { data: string; startOffset: number; endOffset: number }) => void;
    readTranscriptSnapshot
      .mockImplementationOnce(() => new Promise<{
        data: string;
        startOffset: number;
        endOffset: number;
      }>((resolve) => {
        resolveFirstSnapshot = resolve;
      }))
      .mockResolvedValueOnce({ data: TRANSCRIPT_CONTENT, startOffset: 0, endOffset: 5_000 });
    let client: Awaited<ReturnType<typeof connectTerminalPeer>> | null = null;
    try {
      client = await connectTerminalPeer(
        await host.waitUntilListening(),
        host.getBootstrapToken(),
        "ios-terminal-snapshot-offsetless",
      );
      client.ws.send(encodeSyncEnvelope({
        type: "terminal_subscribe",
        requestId: "offsetless-subscribe",
        payload: { sessionId: "session-1", maxBytes: 32_000, sinceOffset: 4_990 },
      }));
      await waitForValue(
        () => readTranscriptSnapshot.mock.calls.length > 0 ? true : null,
        "offsetless terminal snapshot capture",
      );
      host.handlePtyData({
        sessionId: "session-1",
        ptyId: "pty-1",
        data: "untracked",
        offset: null,
      });
      resolveFirstSnapshot({ data: TRANSCRIPT_CONTENT, startOffset: 0, endOffset: 5_000 });

      const snapshot = await nextResponse(client.envelopes, "terminal_snapshot", "offsetless-subscribe");
      await waitForValue(
        () => client!.envelopes.find((envelope) => envelope.type === "terminal_data"),
        "queued offsetless terminal data",
      );
      expect(readTranscriptSnapshot).toHaveBeenCalledTimes(2);
      expect((snapshot.payload as { delta?: boolean }).delta).toBeUndefined();
      const streamed = client.envelopes.filter((envelope) => (
        envelope.type === "terminal_snapshot" || envelope.type === "terminal_data"
      ));
      expect(streamed.map((envelope) => envelope.type)).toEqual(["terminal_snapshot", "terminal_data"]);
      expect(streamed[1]!.payload).toMatchObject({ data: "untracked", offset: null });
    } finally {
      try { client?.ws.close(); } catch { /* ignore */ }
      await host.dispose();
      cleanup();
    }
  });

  it("recaptures an authoritative tail instead of retaining an oversized queued chunk", async () => {
    const { projectRoot, cleanup } = createTempProjectRoot();
    const { host, readTranscriptSnapshot } = createTerminalHost(projectRoot);
    const oversizedChunk = "x".repeat(2_000_001);
    const oversizedEndOffset = 5_000 + Buffer.byteLength(oversizedChunk, "utf8");
    let resolveFirstSnapshot!: (snapshot: { data: string; startOffset: number; endOffset: number }) => void;
    readTranscriptSnapshot
      .mockImplementationOnce(() => new Promise<{
        data: string;
        startOffset: number;
        endOffset: number;
      }>((resolve) => {
        resolveFirstSnapshot = resolve;
      }))
      .mockResolvedValueOnce({
        data: oversizedChunk.slice(-2_000_000),
        startOffset: oversizedEndOffset - 2_000_000,
        endOffset: oversizedEndOffset,
      });
    let client: Awaited<ReturnType<typeof connectTerminalPeer>> | null = null;
    try {
      client = await connectTerminalPeer(
        await host.waitUntilListening(),
        host.getBootstrapToken(),
        "ios-terminal-snapshot-overflow",
      );
      client.ws.send(encodeSyncEnvelope({
        type: "terminal_subscribe",
        requestId: "overflow-subscribe",
        payload: { sessionId: "session-1", maxBytes: 2_000_000 },
      }));
      await waitForValue(
        () => readTranscriptSnapshot.mock.calls.length > 0 ? true : null,
        "overflow terminal snapshot capture",
      );
      host.handlePtyData({
        sessionId: "session-1",
        ptyId: "pty-1",
        data: oversizedChunk,
        offset: oversizedEndOffset,
      });
      resolveFirstSnapshot({ data: TRANSCRIPT_CONTENT, startOffset: 0, endOffset: 5_000 });

      const snapshot = await nextResponse(client.envelopes, "terminal_snapshot", "overflow-subscribe");
      expect(readTranscriptSnapshot).toHaveBeenCalledTimes(2);
      expect(snapshot.payload).toMatchObject({
        startOffset: oversizedEndOffset - 2_000_000,
        endOffset: oversizedEndOffset,
      });
      expect(client.envelopes.filter((envelope) => envelope.type === "terminal_data")).toEqual([]);
      expect(client.ws.readyState).toBe(WebSocket.OPEN);
    } finally {
      try { client?.ws.close(); } catch { /* ignore */ }
      await host.dispose();
      cleanup();
    }
  });

  it("keeps subscribe deltas and history paging inside a rolled logical window", async () => {
    const { projectRoot, cleanup } = createTempProjectRoot();
    const {
      host,
      readTranscriptSnapshot,
      readTranscriptRange,
      getTranscriptWindow,
    } = createTerminalHost(projectRoot);
    const logicalBase = 10_000;
    const logicalEnd = logicalBase + Buffer.byteLength(TRANSCRIPT_CONTENT, "utf8");
    getTranscriptWindow.mockReturnValue({
      startOffset: logicalBase,
      endOffset: logicalEnd,
      retainedBytes: logicalEnd - logicalBase,
    });
    readTranscriptSnapshot.mockResolvedValue({
      data: TRANSCRIPT_CONTENT,
      startOffset: logicalBase,
      endOffset: logicalEnd,
    });
    readTranscriptRange.mockImplementation(async (args: {
      sessionId: string;
      startOffset: number;
      endOffset: number;
    }) => {
      const clampedStartOffset = Math.max(logicalBase, Math.min(args.startOffset, logicalEnd));
      const endOffset = Math.max(clampedStartOffset, Math.min(args.endOffset, logicalEnd));
      // Model the real UTF-8/screen-safe range reader moving a retained-base
      // request forward to the first safe terminal boundary.
      const startOffset = clampedStartOffset === logicalBase && endOffset > logicalBase
        ? Math.min(logicalBase + 8, endOffset)
        : clampedStartOffset;
      return {
        data: TRANSCRIPT_CONTENT.slice(startOffset - logicalBase, endOffset - logicalBase),
        startOffset,
        endOffset,
      };
    });
    let client: Awaited<ReturnType<typeof connectTerminalPeer>> | null = null;
    try {
      client = await connectTerminalPeer(
        await host.waitUntilListening(),
        host.getBootstrapToken(),
        "ios-terminal-rolled-window",
      );

      // A watermark older than the retained base cannot be resumed. Replace
      // with the authoritative retained suffix and its logical offsets.
      client.ws.send(encodeSyncEnvelope({
        type: "terminal_subscribe",
        requestId: "rolled-stale-subscribe",
        payload: { sessionId: "session-1", maxBytes: 32_000, sinceOffset: 5_000 },
      }));
      await expect(nextResponse(
        client.envelopes,
        "terminal_snapshot",
        "rolled-stale-subscribe",
      )).resolves.toMatchObject({
        payload: {
          transcript: TRANSCRIPT_CONTENT,
          startOffset: logicalBase,
          endOffset: logicalEnd,
        },
      });

      client.ws.send(encodeSyncEnvelope({
        type: "terminal_subscribe",
        requestId: "rolled-delta-subscribe",
        payload: { sessionId: "session-1", maxBytes: 32_000, sinceOffset: logicalEnd - 12 },
      }));
      await expect(nextResponse(
        client.envelopes,
        "terminal_snapshot",
        "rolled-delta-subscribe",
      )).resolves.toMatchObject({
        payload: {
          transcript: TRANSCRIPT_CONTENT.slice(-12),
          startOffset: logicalEnd - 12,
          endOffset: logicalEnd,
          delta: true,
        },
      });

      client.ws.send(encodeSyncEnvelope({
        type: "terminal_history",
        requestId: "rolled-history",
        payload: { sessionId: "session-1", beforeOffset: logicalEnd, maxBytes: 4_096 },
      }));
      const history = await nextResponse(client.envelopes, "terminal_history", "rolled-history");
      expect(readTranscriptRange).toHaveBeenLastCalledWith({
        sessionId: "session-1",
        startOffset: logicalEnd - 4_096,
        endOffset: logicalEnd,
        alignStartToSafeBoundary: true,
      });
      expect(history.payload).toMatchObject({
        startOffset: logicalEnd - 4_096,
        endOffset: logicalEnd,
        atStart: false,
      });

      client.ws.send(encodeSyncEnvelope({
        type: "terminal_history",
        requestId: "rolled-history-start",
        payload: { sessionId: "session-1", beforeOffset: logicalBase },
      }));
      await expect(nextResponse(
        client.envelopes,
        "terminal_history",
        "rolled-history-start",
      )).resolves.toMatchObject({
        payload: {
          data: "",
          startOffset: logicalBase,
          endOffset: logicalBase,
          atStart: true,
        },
      });

      client.ws.send(encodeSyncEnvelope({
        type: "terminal_history",
        requestId: "rolled-history-aligned-start",
        payload: { sessionId: "session-1", beforeOffset: logicalBase + 128, maxBytes: 4_096 },
      }));
      await expect(nextResponse(
        client.envelopes,
        "terminal_history",
        "rolled-history-aligned-start",
      )).resolves.toMatchObject({
        payload: {
          startOffset: logicalBase + 8,
          endOffset: logicalBase + 128,
          atStart: true,
        },
      });
    } finally {
      try { client?.ws.close(); } catch { /* ignore */ }
      await host.dispose();
      cleanup();
    }
  });

  it("serves terminal_history pages to subscribed peers and refuses unsubscribed ones", async () => {
    const { projectRoot, cleanup } = createTempProjectRoot();
    const { host, readTranscriptRange } = createTerminalHost(projectRoot);
    let client: Awaited<ReturnType<typeof connectTerminalPeer>> | null = null;
    try {
      const port = await host.waitUntilListening();
      client = await connectTerminalPeer(port, host.getBootstrapToken(), "ios-terminal-2");

      client.ws.send(encodeSyncEnvelope({
        type: "terminal_history",
        requestId: "hist-wrong-project",
        projectId: "project-2",
        payload: { sessionId: "session-1", beforeOffset: 4_000 },
      }));
      const wrongProject = await nextResponse(client.envelopes, "terminal_history", "hist-wrong-project");
      expect(wrongProject.payload).toEqual({
        sessionId: "session-1",
        data: "",
        startOffset: 4_000,
        endOffset: 4_000,
        atStart: true,
      });
      expect(readTranscriptRange).not.toHaveBeenCalled();

      // Not subscribed yet: same access gate as terminal_input.
      client.ws.send(encodeSyncEnvelope({
        type: "terminal_history",
        requestId: "hist-refused",
        payload: { sessionId: "session-1", beforeOffset: 4_000 },
      }));
      const refused = await nextResponse(client.envelopes, "terminal_history", "hist-refused");
      expect(refused.payload).toEqual({
        sessionId: "session-1",
        data: "",
        startOffset: 4_000,
        endOffset: 4_000,
        atStart: true,
      });
      expect(readTranscriptRange).not.toHaveBeenCalled();

      client.ws.send(encodeSyncEnvelope({
        type: "terminal_subscribe",
        requestId: "sub-1",
        payload: { sessionId: "session-1", maxBytes: 32_000 },
      }));
      await nextResponse(client.envelopes, "terminal_snapshot", "sub-1");

      client.ws.send(encodeSyncEnvelope({
        type: "terminal_history",
        requestId: "hist-1",
        payload: { sessionId: "session-1", beforeOffset: 5_000, maxBytes: 4_096 },
      }));
      const page = await nextResponse(client.envelopes, "terminal_history", "hist-1");
      expect(readTranscriptRange).toHaveBeenCalledWith({
        sessionId: "session-1",
        startOffset: 5_000 - 4_096,
        endOffset: 5_000,
        alignStartToSafeBoundary: true,
      });
      expect(page.payload).toEqual({
        sessionId: "session-1",
        data: TRANSCRIPT_CONTENT.slice(904),
        startOffset: 904,
        endOffset: 5_000,
        atStart: false,
      });

      // beforeOffset inside the first page → page starts at 0 and atStart=true.
      client.ws.send(encodeSyncEnvelope({
        type: "terminal_history",
        requestId: "hist-first",
        payload: { sessionId: "session-1", beforeOffset: 800, maxBytes: 4_096 },
      }));
      const firstPage = await nextResponse(client.envelopes, "terminal_history", "hist-first");
      expect(firstPage.payload).toEqual({
        sessionId: "session-1",
        data: TRANSCRIPT_CONTENT.slice(0, 800),
        startOffset: 0,
        endOffset: 800,
        atStart: true,
      });

      // beforeOffset past EOF clamps to the flushed transcript size.
      client.ws.send(encodeSyncEnvelope({
        type: "terminal_history",
        requestId: "hist-clamped",
        payload: { sessionId: "session-1", beforeOffset: 999_999, maxBytes: 4_096 },
      }));
      const clamped = await nextResponse(client.envelopes, "terminal_history", "hist-clamped");
      expect(clamped.payload).toMatchObject({ startOffset: 904, endOffset: 5_000, atStart: false });
    } finally {
      try {
        client?.ws.close();
      } catch {
        // ignore
      }
      await host.dispose();
      cleanup();
    }
  });

  it("ACKs terminal input success, duplicates, collisions, and every typed rejection", async () => {
    const { projectRoot, cleanup } = createTempProjectRoot();
    const {
      host,
      writeBySessionId,
      hasLivePty,
      setSessionAvailable,
    } = createTerminalHost(projectRoot);
    let client: Awaited<ReturnType<typeof connectTerminalPeer>> | null = null;
    const ack = (requestId: string) => waitForEnvelope(
      client!.envelopes,
      "terminal_input_ack",
      requestId,
    );
    const sendInput = (
      requestId: string,
      inputId: string | undefined,
      data = "x",
      projectId: string | null = "project-1",
    ): void => {
      client!.ws.send(encodeSyncEnvelope({
        type: "terminal_input",
        requestId,
        projectId,
        payload: {
          sessionId: "session-1",
          data,
          ...(inputId !== undefined ? { inputId } : {}),
        },
      }));
    };
    try {
      client = await connectTerminalPeer(
        await host.waitUntilListening(),
        host.getBootstrapToken(),
        "ios-terminal-input-contract",
      );

      sendInput("invalid-id", " ");
      await expect(ack("invalid-id")).resolves.toMatchObject({
        payload: {
          ok: false,
          duplicate: false,
          error: { code: "invalid_input_id", retryable: false },
        },
      });

      sendInput("not-subscribed", "input-not-subscribed");
      await expect(ack("not-subscribed")).resolves.toMatchObject({
        payload: {
          inputId: "input-not-subscribed",
          ok: false,
          error: { code: "not_subscribed", retryable: true },
        },
      });

      client.ws.send(encodeSyncEnvelope({
        type: "terminal_subscribe",
        requestId: "input-subscribe",
        payload: { sessionId: "session-1", maxBytes: 32_000 },
      }));
      await nextResponse(client.envelopes, "terminal_snapshot", "input-subscribe");

      sendInput("wrong-project", "input-wrong-project", "x", "project-2");
      await expect(ack("wrong-project")).resolves.toMatchObject({
        payload: {
          ok: false,
          error: { code: "project_mismatch", retryable: false },
        },
      });

      setSessionAvailable(false);
      sendInput("missing-session", "input-missing-session");
      await expect(ack("missing-session")).resolves.toMatchObject({
        payload: {
          ok: false,
          error: { code: "project_mismatch", retryable: false },
        },
      });
      setSessionAvailable(true);

      hasLivePty.mockReturnValue(false);
      sendInput("dead-session", "input-dead-session");
      await expect(ack("dead-session")).resolves.toMatchObject({
        payload: {
          ok: false,
          error: { code: "session_not_live", retryable: false },
        },
      });
      hasLivePty.mockReturnValue(true);

      writeBySessionId.mockReturnValueOnce(false);
      sendInput("exit-race", "input-exit-race");
      await expect(ack("exit-race")).resolves.toMatchObject({
        payload: {
          ok: false,
          error: { code: "session_not_live", retryable: false },
        },
      });

      sendInput("written", "input-written", "hello");
      await expect(ack("written")).resolves.toMatchObject({
        payload: {
          sessionId: "session-1",
          inputId: "input-written",
          ok: true,
          duplicate: false,
        },
      });
      // Receipt identity is immutable and wins over mutable session state: a
      // lost success ACK retried after the PTY exits is still a duplicate.
      setSessionAvailable(false);
      sendInput("duplicate", "input-written", "hello");
      await expect(ack("duplicate")).resolves.toMatchObject({
        payload: { ok: true, duplicate: true },
      });
      setSessionAvailable(true);
      sendInput("collision", "input-written", "different");
      await expect(ack("collision")).resolves.toMatchObject({
        payload: {
          ok: false,
          duplicate: false,
          error: { code: "input_id_conflict", retryable: false },
        },
      });

      // Old clients remain write-only: no inputId means no ACK requirement.
      sendInput("legacy-input", undefined, "legacy");
      sendInput("legacy-fence", "input-fence", "fence");
      await ack("legacy-fence");
      expect(client.envelopes.some((envelope) =>
        envelope.type === "terminal_input_ack" && envelope.requestId === "legacy-input"
      )).toBe(false);
      expect(writeBySessionId.mock.calls).toEqual([
        ["session-1", "x"],
        ["session-1", "hello"],
        ["session-1", "legacy"],
        ["session-1", "fence"],
      ]);
    } finally {
      try { client?.ws.close(); } catch { /* ignore */ }
      await host.dispose();
      cleanup();
    }
  });

  it("does not starve terminal writes and ACKs behind a slow queued history command", async () => {
    const { projectRoot, cleanup } = createTempProjectRoot();
    const { host, readTranscriptRange, writeBySessionId } = createTerminalHost(projectRoot);
    let client: Awaited<ReturnType<typeof connectTerminalPeer>> | null = null;
    let releaseHistory!: () => void;
    let historyStarted!: () => void;
    const started = new Promise<void>((resolve) => { historyStarted = resolve; });
    const released = new Promise<void>((resolve) => { releaseHistory = resolve; });
    try {
      client = await connectTerminalPeer(
        await host.waitUntilListening(),
        host.getBootstrapToken(),
        "ios-terminal-fast-input",
      );
      client.ws.send(encodeSyncEnvelope({
        type: "terminal_subscribe",
        requestId: "fast-input-subscribe",
        payload: { sessionId: "session-1", maxBytes: 32_000 },
      }));
      await nextResponse(client.envelopes, "terminal_snapshot", "fast-input-subscribe");

      readTranscriptRange.mockImplementationOnce(async () => {
        historyStarted();
        await released;
        return { data: "history", startOffset: 0, endOffset: 7 };
      });
      client.ws.send(encodeSyncEnvelope({
        type: "terminal_history",
        requestId: "slow-history",
        payload: { sessionId: "session-1", beforeOffset: 100 },
      }));
      await started;
      client.ws.send(encodeSyncEnvelope({
        type: "terminal_input",
        requestId: "fast-input",
        payload: { sessionId: "session-1", data: "x", inputId: "fast-input-id" },
      }));

      await expect(waitForEnvelope(
        client.envelopes,
        "terminal_input_ack",
        "fast-input",
      )).resolves.toMatchObject({ payload: { ok: true, duplicate: false } });
      expect(writeBySessionId).toHaveBeenCalledWith("session-1", "x");
      expect(client.envelopes.some((envelope) => envelope.requestId === "slow-history")).toBe(false);
      releaseHistory();
      await nextResponse(client.envelopes, "terminal_history", "slow-history");
    } finally {
      releaseHistory();
      try { client?.ws.close(); } catch { /* ignore */ }
      await host.dispose();
      cleanup();
    }
  });

  it.each([
    ["asked to sleep", () => freezeCloudComputerForIdleSleep(Date.now(), 60_000), "computer_sleeping", CLOUD_COMPUTER_SLEEPING_SENTENCE],
    ["is being deleted", () => freezeCloudComputerForDelete(Date.now(), 60_000), "computer_deleting", undefined],
  ])("refuses a keystroke once a DAEX Cloud computer %s, with a failed ACK in its own code and no PTY write; the same input types after the lift", async (_name, freeze, code, sentence) => {
    const { projectRoot, cleanup } = createTempProjectRoot();
    const { host, writeBySessionId } = createTerminalHost(projectRoot);
    let client: Awaited<ReturnType<typeof connectTerminalPeer>> | null = null;
    const input = { sessionId: "session-1", inputId: "sleeping-input", data: "x" };
    try {
      client = await connectTerminalPeer(await host.waitUntilListening(), host.getBootstrapToken(), "ios-sleeping-input");
      client.ws.send(encodeSyncEnvelope({ type: "terminal_subscribe", requestId: "sleeping-sub", payload: { sessionId: "session-1" } }));
      await nextResponse(client.envelopes, "terminal_snapshot", "sleeping-sub");
      freeze();
      client.ws.send(encodeSyncEnvelope({ type: "terminal_input", requestId: "sleeping-typed", payload: input }));
      await expect(waitForEnvelope(client.envelopes, "terminal_input_ack", "sleeping-typed")).resolves.toMatchObject({
        payload: { ok: false, inputId: "sleeping-input", error: { code, ...(sentence ? { message: sentence } : {}), retryable: false } },
      });
      expect(writeBySessionId).not.toHaveBeenCalled();
      liftCloudDeleteFreeze(Date.now());
      client.ws.send(encodeSyncEnvelope({ type: "terminal_input", requestId: "awake-typed", payload: input }));
      await expect(waitForEnvelope(client.envelopes, "terminal_input_ack", "awake-typed")).resolves.toMatchObject({ payload: { ok: true, duplicate: false } });
      expect(writeBySessionId).toHaveBeenCalledWith("session-1", "x");
    } finally {
      liftCloudDeleteFreeze(Date.now());
      try { client?.ws.close(); } catch { /* ignore */ }
      await host.dispose();
      cleanup();
    }
  });

  it("ACKs an exact retry on a replacement socket without a second PTY write", async () => {
    const { projectRoot, cleanup } = createTempProjectRoot();
    const { host, writeBySessionId, hasLivePty } = createTerminalHost(projectRoot);
    let first: Awaited<ReturnType<typeof connectTerminalPeer>> | null = null;
    let replacement: Awaited<ReturnType<typeof connectTerminalPeer>> | null = null;
    const input = { sessionId: "session-1", inputId: "cross-socket-input", data: "x" };
    try {
      const port = await host.waitUntilListening();
      first = await connectTerminalPeer(port, host.getBootstrapToken(), "ios-cross-socket-input");
      first.ws.send(encodeSyncEnvelope({
        type: "terminal_subscribe",
        requestId: "cross-socket-sub-1",
        payload: { sessionId: "session-1" },
      }));
      await nextResponse(first.envelopes, "terminal_snapshot", "cross-socket-sub-1");
      first.ws.send(encodeSyncEnvelope({
        type: "terminal_input",
        requestId: "cross-socket-first",
        payload: input,
      }));
      await expect(waitForEnvelope(
        first.envelopes,
        "terminal_input_ack",
        "cross-socket-first",
      )).resolves.toMatchObject({ payload: { ok: true, duplicate: false } });
      first.ws.close();
      await waitForValue(() => first?.closeEvents[0], "first terminal socket close");

      replacement = await connectTerminalPeer(port, host.getBootstrapToken(), "ios-cross-socket-input");
      hasLivePty.mockReturnValue(false);
      replacement.ws.send(encodeSyncEnvelope({
        type: "terminal_input",
        requestId: "cross-socket-retry",
        payload: input,
      }));
      await expect(waitForEnvelope(
        replacement.envelopes,
        "terminal_input_ack",
        "cross-socket-retry",
      )).resolves.toMatchObject({ payload: { ok: true, duplicate: true } });
      expect(writeBySessionId).toHaveBeenCalledTimes(1);
    } finally {
      try { first?.ws.close(); } catch { /* ignore */ }
      try { replacement?.ws.close(); } catch { /* ignore */ }
      await host.dispose();
      cleanup();
    }
  });

  it("streams a terminal of another open project and refuses its input under a different project", async () => {
    const { projectRoot, cleanup } = createTempProjectRoot();
    const otherPty = {
      readTranscriptSnapshot: vi.fn(async (args: { maxBytes: number }) => ({
        data: "other-output",
        startOffset: 0,
        endOffset: 12,
      })),
      readTranscriptTail: vi.fn(async () => "other-tail"),
      readTranscriptRange: vi.fn(async (args: { startOffset: number; endOffset: number }) => ({
        data: "",
        startOffset: args.startOffset,
        endOffset: args.endOffset,
      })),
      getTranscriptWindow: vi.fn(() => ({ startOffset: 0, endOffset: 12, retainedBytes: 12 })),
      resizeBySessionId: vi.fn().mockReturnValue(true),
      restoreDesktopSizeBySessionId: vi.fn().mockReturnValue(true),
      hasLivePty: vi.fn().mockReturnValue(true),
      writeBySessionId: vi.fn().mockReturnValue(true),
      readScreenSnapshot: vi.fn(() => null),
    };
    const otherRuntime = {
      ptyService: otherPty,
      sessionService: {
        get: vi.fn((id: string) => (id === "other-session"
          ? { id, laneId: "lane-2", transcriptPath: "", status: "running", runtimeState: "running" }
          : null)),
      },
      eventBuffer: { subscribe: vi.fn(() => () => {}) },
    };
    const getIfBooted = vi.fn((projectId: string) => (
      projectId === "project-2" ? Promise.resolve({ runtime: otherRuntime }) : null
    ));
    const {
      host,
      readTranscriptSnapshot,
      writeBySessionId,
    } = createTerminalHost(projectRoot, { projectScopes: { getIfBooted } });
    let client: Awaited<ReturnType<typeof connectTerminalPeer>> | null = null;
    try {
      client = await connectTerminalPeer(
        await host.waitUntilListening(),
        host.getBootstrapToken(),
        "ios-routed-terminal",
      );
      client.ws.send(encodeSyncEnvelope({
        type: "terminal_subscribe",
        requestId: "routed-subscribe",
        projectId: "project-2",
        payload: { sessionId: "other-session", maxBytes: 32_000 },
      }));
      const snapshot = await nextResponse(client.envelopes, "terminal_snapshot", "routed-subscribe");
      // The transcript comes from project-2's runtime, not the host's own.
      expect(snapshot.payload).toMatchObject({ sessionId: "other-session", transcript: "other-output" });
      expect((snapshot.payload as { error?: unknown }).error).toBeUndefined();
      expect(readTranscriptSnapshot).not.toHaveBeenCalled();

      client.ws.send(encodeSyncEnvelope({
        type: "terminal_input",
        requestId: "routed-input",
        projectId: "project-2",
        payload: { sessionId: "other-session", data: "ls\r", inputId: "routed-1" },
      }));
      await expect(waitForEnvelope(client.envelopes, "terminal_input_ack", "routed-input"))
        .resolves.toMatchObject({ payload: { ok: true, duplicate: false, inputId: "routed-1" } });
      expect(otherPty.writeBySessionId).toHaveBeenCalledWith("other-session", "ls\r");
      expect(writeBySessionId).not.toHaveBeenCalled();

      client.ws.send(encodeSyncEnvelope({
        type: "terminal_input",
        requestId: "wrong-routed-input",
        projectId: "project-3",
        payload: { sessionId: "other-session", data: "rm\r", inputId: "routed-2" },
      }));
      await expect(waitForEnvelope(client.envelopes, "terminal_input_ack", "wrong-routed-input"))
        .resolves.toMatchObject({
          payload: { ok: false, error: { code: "project_mismatch", retryable: false } },
        });
      expect(otherPty.writeBySessionId).toHaveBeenCalledTimes(1);
    } finally {
      try { client?.ws.close(); } catch { /* ignore */ }
      await host.dispose();
      cleanup();
    }
  });

  it.each([
    { booted: false, code: "project_not_open" },
    { booted: true, code: "session_not_found" },
  ])("refuses a terminal subscribe to another project with $code and streams nothing", async ({ booted, code }) => {
    const { projectRoot, cleanup } = createTempProjectRoot();
    const otherPty = {
      readTranscriptSnapshot: vi.fn(async () => ({ data: "other-output", startOffset: 0, endOffset: 12 })),
      getTranscriptWindow: vi.fn(() => ({ startOffset: 0, endOffset: 12, retainedBytes: 12 })),
      readTranscriptRange: vi.fn(),
      readTranscriptTail: vi.fn(),
      resizeBySessionId: vi.fn().mockReturnValue(true),
      restoreDesktopSizeBySessionId: vi.fn().mockReturnValue(true),
      hasLivePty: vi.fn().mockReturnValue(true),
      writeBySessionId: vi.fn().mockReturnValue(true),
      readScreenSnapshot: vi.fn(() => null),
    };
    const eventSubscribe = vi.fn(() => () => {});
    const otherRuntime = {
      ptyService: otherPty,
      sessionService: { get: vi.fn(() => null) },
      eventBuffer: { subscribe: eventSubscribe },
    };
    const getIfBooted = vi.fn(() => (booted ? Promise.resolve({ runtime: otherRuntime }) : null));
    const { host, writeBySessionId } = createTerminalHost(projectRoot, { projectScopes: { getIfBooted } });
    let client: Awaited<ReturnType<typeof connectTerminalPeer>> | null = null;
    try {
      client = await connectTerminalPeer(
        await host.waitUntilListening(),
        host.getBootstrapToken(),
        `ios-refused-terminal-${code}`,
      );
      client.ws.send(encodeSyncEnvelope({
        type: "terminal_subscribe",
        requestId: "refused-subscribe",
        projectId: "project-2",
        payload: { sessionId: "other-session", maxBytes: 32_000 },
      }));
      const refusal = await nextResponse(client.envelopes, "terminal_snapshot", "refused-subscribe");
      expect(refusal.payload).toMatchObject({ sessionId: "other-session", error: { code } });
      expect(otherPty.readTranscriptSnapshot).not.toHaveBeenCalled();
      expect(eventSubscribe).not.toHaveBeenCalled();

      client.ws.send(encodeSyncEnvelope({
        type: "terminal_input",
        requestId: "refused-input",
        projectId: "project-2",
        payload: { sessionId: "other-session", data: "x", inputId: "refused-1" },
      }));
      await expect(waitForEnvelope(client.envelopes, "terminal_input_ack", "refused-input"))
        .resolves.toMatchObject({ payload: { ok: false, error: { code: "not_subscribed" } } });
      expect(otherPty.writeBySessionId).not.toHaveBeenCalled();
      expect(writeBySessionId).not.toHaveBeenCalled();
    } finally {
      try { client?.ws.close(); } catch { /* ignore */ }
      await host.dispose();
      cleanup();
    }
  });

  it("treats input resent to a second host that shares the ledger as a duplicate", async () => {
    const sharedLedger = createTerminalInputDedupeLedger();
    const projectScopes = { getIfBooted: vi.fn(() => null), terminalInputDedupeLedger: sharedLedger };
    let first: ReturnType<typeof createTempProjectRoot> | null = null;
    let second: ReturnType<typeof createTempProjectRoot> | null = null;
    let hostA: ReturnType<typeof createTerminalHost> | null = null;
    let hostB: ReturnType<typeof createTerminalHost> | null = null;
    let clientA: Awaited<ReturnType<typeof connectTerminalPeer>> | null = null;
    let clientB: Awaited<ReturnType<typeof connectTerminalPeer>> | null = null;
    try {
      first = createTempProjectRoot();
      second = createTempProjectRoot();
      hostA = createTerminalHost(first.projectRoot, { projectScopes });
      hostB = createTerminalHost(second.projectRoot, { projectScopes });
      clientA = await connectTerminalPeer(
        await hostA.host.waitUntilListening(),
        hostA.host.getBootstrapToken(),
        "ios-shared-ledger",
      );
      clientA.ws.send(encodeSyncEnvelope({
        type: "terminal_subscribe",
        requestId: "ledger-sub-a",
        payload: { sessionId: "session-1" },
      }));
      await nextResponse(clientA.envelopes, "terminal_snapshot", "ledger-sub-a");
      clientA.ws.send(encodeSyncEnvelope({
        type: "terminal_input",
        requestId: "ledger-input-a",
        payload: { sessionId: "session-1", inputId: "dup-1", data: "echo once\r" },
      }));
      await expect(waitForEnvelope(clientA.envelopes, "terminal_input_ack", "ledger-input-a"))
        .resolves.toMatchObject({ payload: { ok: true, duplicate: false } });
      expect(hostA.writeBySessionId).toHaveBeenCalledTimes(1);
      expect(hostA.writeBySessionId).toHaveBeenCalledWith("session-1", "echo once\r");

      clientB = await connectTerminalPeer(
        await hostB.host.waitUntilListening(),
        hostB.host.getBootstrapToken(),
        "ios-shared-ledger",
      );
      clientB.ws.send(encodeSyncEnvelope({
        type: "terminal_subscribe",
        requestId: "ledger-sub-b",
        payload: { sessionId: "session-1" },
      }));
      await nextResponse(clientB.envelopes, "terminal_snapshot", "ledger-sub-b");
      clientB.ws.send(encodeSyncEnvelope({
        type: "terminal_input",
        requestId: "ledger-input-b",
        payload: { sessionId: "session-1", inputId: "dup-1", data: "echo once\r" },
      }));
      await expect(waitForEnvelope(clientB.envelopes, "terminal_input_ack", "ledger-input-b"))
        .resolves.toMatchObject({ payload: { ok: true, duplicate: true } });
      expect(hostB.writeBySessionId).not.toHaveBeenCalled();
      expect(hostA.writeBySessionId).toHaveBeenCalledTimes(1);
    } finally {
      try { clientA?.ws.close(); } catch { /* ignore */ }
      try { clientB?.ws.close(); } catch { /* ignore */ }
      await hostA?.host.dispose();
      await hostB?.host.dispose();
      first?.cleanup();
      second?.cleanup();
    }
  });

  it("retains eligible dedupe receipts instead of evicting them at the bound", () => {
    let now = 10_000;
    const ledger = createTerminalInputDedupeLedger({
      maxEntries: 2,
      retryWindowMs: 1_000,
      now: () => now,
    });
    expect(ledger.remember("device", "session", "a", "a".repeat(64))).toBe("recorded");
    expect(ledger.remember("device", "session", "b", "b".repeat(64))).toBe("recorded");
    expect(ledger.remember("device", "session", "c", "c".repeat(64))).toBe("capacity");
    expect(ledger.fingerprint("device", "session", "a")).toBe("a".repeat(64));
    now += 1_001;
    expect(ledger.remember("device", "session", "c", "c".repeat(64))).toBe("recorded");
    expect(ledger.size).toBe(1);
  });

  it("restores the desktop terminal size only after the last subscribed peer detaches", async () => {
    const { projectRoot, cleanup } = createTempProjectRoot();
    const { host, resizeBySessionId, restoreDesktopSizeBySessionId } = createTerminalHost(projectRoot);
    let clientA: Awaited<ReturnType<typeof connectTerminalPeer>> | null = null;
    let clientB: Awaited<ReturnType<typeof connectTerminalPeer>> | null = null;
    try {
      const port = await host.waitUntilListening();
      clientA = await connectTerminalPeer(port, host.getBootstrapToken(), "ios-terminal-a");
      clientB = await connectTerminalPeer(port, host.getBootstrapToken(), "ios-terminal-b");

      clientA.ws.send(encodeSyncEnvelope({
        type: "terminal_subscribe",
        requestId: "sub-a",
        payload: { sessionId: "session-1", maxBytes: 32_000 },
      }));
      await nextResponse(clientA.envelopes, "terminal_snapshot", "sub-a");
      clientB.ws.send(encodeSyncEnvelope({
        type: "terminal_subscribe",
        requestId: "sub-b",
        payload: { sessionId: "session-1", maxBytes: 32_000 },
      }));
      await nextResponse(clientB.envelopes, "terminal_snapshot", "sub-b");

      clientA.ws.send(encodeSyncEnvelope({
        type: "terminal_resize",
        payload: { sessionId: "session-1", cols: 61.7, rows: 21.2 },
      }));
      await waitForValue(
        () => (resizeBySessionId.mock.calls.length > 0 ? resizeBySessionId.mock.calls[0] : null),
        "mobile resize forwarded",
      );
      expect(resizeBySessionId).toHaveBeenCalledWith("session-1", 61, 21, { source: "mobile" });

      // Peer A detaches while peer B still watches: no restore. The follow-up
      // history request (refused because A just unsubscribed) fences ordering.
      clientA.ws.send(encodeSyncEnvelope({
        type: "terminal_unsubscribe",
        payload: { sessionId: "session-1" },
      }));
      clientA.ws.send(encodeSyncEnvelope({
        type: "terminal_history",
        requestId: "fence-a",
        payload: { sessionId: "session-1", beforeOffset: 100 },
      }));
      const fence = await nextResponse(clientA.envelopes, "terminal_history", "fence-a");
      expect((fence.payload as { atStart: boolean }).atStart).toBe(true);
      expect(restoreDesktopSizeBySessionId).not.toHaveBeenCalled();

      // Last watcher disconnects → snap back to the desktop size.
      clientB.ws.close();
      await waitForValue(
        () => (restoreDesktopSizeBySessionId.mock.calls.length > 0 ? restoreDesktopSizeBySessionId.mock.calls[0] : null),
        "desktop size restore after last peer detached",
      );
      expect(restoreDesktopSizeBySessionId).toHaveBeenCalledTimes(1);
      expect(restoreDesktopSizeBySessionId).toHaveBeenCalledWith("session-1");
    } finally {
      try {
        clientA?.ws.close();
      } catch {
        // ignore
      }
      try {
        clientB?.ws.close();
      } catch {
        // ignore
      }
      await host.dispose();
      cleanup();
    }
  });

  it("marks terminal snapshots live:false when no PTY backs the session", async () => {
    // A brain restart orphans "running" sessions; the phone needs the truth
    // up front so it shows the resume bar instead of accepting keystrokes.
    const { projectRoot, cleanup } = createTempProjectRoot();
    const { host, hasLivePty } = createTerminalHost(projectRoot);
    hasLivePty.mockReturnValue(false);
    let client: Awaited<ReturnType<typeof connectTerminalPeer>> | null = null;
    try {
      const port = await host.waitUntilListening();
      client = await connectTerminalPeer(port, host.getBootstrapToken(), "ios-terminal-live");
      client.ws.send(encodeSyncEnvelope({
        type: "terminal_subscribe",
        requestId: "sub-dead",
        payload: { sessionId: "session-1", maxBytes: 32_000 },
      }));
      const snapshot = await nextResponse(client.envelopes, "terminal_snapshot", "sub-dead");
      expect((snapshot.payload as { live?: boolean }).live).toBe(false);

      hasLivePty.mockReturnValue(true);
      client.ws.send(encodeSyncEnvelope({
        type: "terminal_subscribe",
        requestId: "sub-live",
        payload: { sessionId: "session-1", maxBytes: 32_000 },
      }));
      const liveSnapshot = await nextResponse(client.envelopes, "terminal_snapshot", "sub-live");
      expect((liveSnapshot.payload as { live?: boolean }).live).toBe(true);
    } finally {
      try {
        client?.ws.close();
      } catch {
        // ignore
      }
      await host.dispose();
      cleanup();
    }
  });
});

describe("createSyncHostService all-projects roster", () => {
  beforeEach(() => {
    publishMock.mockReset();
    spawnMock.mockReset();
    bonjourDestroyMock.mockReset();
    bonjourConstructorMock.mockReset();
    spawnMock.mockImplementation(() => ({ kill: vi.fn(), once: vi.fn(), unref: vi.fn() }));
  });

  function rosterProject(projectId: string, runningCount: number): SyncRosterProject {
    return {
      projectId,
      rootPath: `/tmp/${projectId}`,
      displayName: projectId,
      booted: false,
      runningCount,
      attentionCount: 0,
      lanes: [],
      chats: [],
    };
  }

  function createRosterHost(
    projectRoot: string,
    rosterState: { projects: SyncRosterProject[] },
    options: {
      withRosterProvider?: boolean;
      onSessionChanged?: (listener: (event: TerminalSessionChangedEvent) => void) => () => void;
    } = {},
  ) {
    const base = createHostArgs(projectRoot, []);
    const args = {
      ...base,
      projectId: "project-host",
      db: {
        sync: {
          getSiteId: () => "site-host-roster",
          getDbVersion: () => 0,
          exportChangesSince: () => [],
          applyChanges: () => ({ appliedCount: 0 }),
          discardUnpublishedChangesForTables: () => {},
        },
      },
      deviceRegistryService: {
        ...base.deviceRegistryService,
        upsertPeerMetadata: vi.fn(),
      },
      sessionService: {
        ...base.sessionService,
        ...(options.onSessionChanged ? { onChanged: options.onSessionChanged } : {}),
      },
      projectCatalogProvider: {
        listProjects: vi.fn(async () => ({ projects: [] })),
        prepareProjectConnection: vi.fn(),
        forgetProject: vi.fn(async () => ({ ok: true })),
      },
      ...(options.withRosterProvider === false
        ? {}
        : { rosterProvider: { buildSnapshot: async () => rosterState.projects } }),
    } as unknown as Parameters<typeof createSyncHostService>[0];
    return createSyncHostService(args);
  }

  it("answers roster_subscribe with a snapshot and a higher seq on re-subscribe", async () => {
    const { projectRoot, cleanup } = createTempProjectRoot();
    const rosterState = { projects: [rosterProject("project-a", 1), rosterProject("project-b", 0)] };
    const host = createRosterHost(projectRoot, rosterState);
    let peer: Awaited<ReturnType<typeof connectPeer>> | null = null;
    try {
      const port = await host.waitUntilListening();
      peer = await connectPeer(port, host.getBootstrapToken(), "ios-roster-1");

      peer.ws.send(encodeSyncEnvelope({ type: "roster_subscribe", requestId: "roster-1", payload: {} }));
      const snapshot = await waitForEnvelope(peer.envelopes, "roster_snapshot", "roster-1");
      // A snapshot starts a seq epoch (so a reconnect can resume by seq).
      const firstSeq = (snapshot.payload as { seq: number }).seq;
      expect(Number.isSafeInteger(firstSeq) && firstSeq > 0).toBe(true);
      expect((snapshot.payload as { projects: unknown[] }).projects).toHaveLength(2);

      peer.ws.send(encodeSyncEnvelope({ type: "roster_subscribe", requestId: "roster-2", payload: {} }));
      const second = await waitForEnvelope(peer.envelopes, "roster_snapshot", "roster-2");
      expect((second.payload as { seq: number }).seq).toBeGreaterThan(firstSeq);
    } finally {
      try {
        peer?.ws.close();
      } catch {
        // ignore
      }
      await host.dispose();
      cleanup();
    }
  });

  it("pushes a coalesced roster_delta carrying only the changed project", async () => {
    const { projectRoot, cleanup } = createTempProjectRoot();
    const rosterState = { projects: [rosterProject("project-a", 1), rosterProject("project-b", 0)] };
    const host = createRosterHost(projectRoot, rosterState);
    let peer: Awaited<ReturnType<typeof connectPeer>> | null = null;
    try {
      const port = await host.waitUntilListening();
      peer = await connectPeer(port, host.getBootstrapToken(), "ios-roster-2");

      peer.ws.send(encodeSyncEnvelope({ type: "roster_subscribe", requestId: "roster-1", payload: {} }));
      const snapshot = await waitForEnvelope(peer.envelopes, "roster_snapshot", "roster-1");
      const snapshotSeq = (snapshot.payload as { seq: number }).seq;

      // Mutate one project, then dirty the roster via a project-catalog change.
      rosterState.projects = [rosterProject("project-a", 5), rosterProject("project-b", 0)];
      peer.ws.send(encodeSyncEnvelope({
        type: "project_forget_request",
        requestId: "forget-1",
        payload: { projectId: "project-x" },
      }));

      const delta = await waitForValue(
        () => peer?.envelopes.find((envelope) => envelope.type === "roster_delta"),
        "roster_delta after dirty",
      );
      expect(delta.payload).toMatchObject({ seq: snapshotSeq + 1 });
      const changed = (delta.payload as { changed?: Array<{ projectId: string; runningCount: number }> }).changed ?? [];
      expect(changed).toHaveLength(1);
      expect(changed[0]).toMatchObject({ projectId: "project-a", runningCount: 5 });
      expect((delta.payload as { removed?: string[] }).removed).toBeUndefined();
    } finally {
      try {
        peer?.ws.close();
      } catch {
        // ignore
      }
      await host.dispose();
      cleanup();
    }
  });

  it("pushes an activity report after a session change without waiting for the safety poll", async () => {
    const { projectRoot, cleanup } = createTempProjectRoot();
    const rosterState: { projects: SyncRosterProject[] } = {
      projects: [rosterProject("project-a", 1)],
    };
    const sessionChanges: {
      listener: ((event: TerminalSessionChangedEvent) => void) | null;
    } = { listener: null };
    const unsubscribe = vi.fn();
    const host = createRosterHost(projectRoot, rosterState, {
      onSessionChanged: (listener) => {
        sessionChanges.listener = listener;
        return unsubscribe;
      },
    });
    let peer: Awaited<ReturnType<typeof connectPeer>> | null = null;
    try {
      const port = await host.waitUntilListening();
      peer = await connectPeer(port, host.getBootstrapToken(), "ios-roster-activity");

      peer.ws.send(encodeSyncEnvelope({ type: "roster_subscribe", requestId: "roster-activity", payload: {} }));
      const snapshot = await waitForEnvelope(peer.envelopes, "roster_snapshot", "roster-activity");
      const snapshotSeq = (snapshot.payload as { seq: number }).seq;

      rosterState.projects = [{
        ...rosterProject("project-a", 1),
        chats: [{
          id: "session-1",
          laneId: "lane-1",
          status: "running",
          activityStatus: {
            value: "testing",
            source: "agent",
            updatedAt: "2026-09-23T12:00:00.000Z",
          },
          activityStatusChangedAt: "2026-09-23T12:00:00.000Z",
        }],
      }];
      sessionChanges.listener?.({ sessionId: "session-1", reason: "meta-updated" });

      const delta = await waitForValue(
        () => peer?.envelopes.find((envelope) => envelope.type === "roster_delta"),
        "roster_delta after session activity update",
      );
      expect(delta.payload).toMatchObject({
        seq: snapshotSeq + 1,
        changed: [{
          projectId: "project-a",
          chats: [{ id: "session-1", activityStatus: { value: "testing" } }],
        }],
      });

      await host.dispose();
      expect(unsubscribe).toHaveBeenCalledTimes(1);
    } finally {
      try {
        peer?.ws.close();
      } catch {
        // ignore
      }
      await host.dispose();
      cleanup();
    }
  });

});

/**
 * A phone can advertise a host cursor it never received: an iOS build folded
 * its own local write clock into `dbVersionBySite[hostSiteId]`, so the host
 * exported only `db_version > <inflated>` and silently skipped every row in
 * between. The heal has to be host-side, because phones already in the field
 * keep sending the inflated claim.
 */
describe("peer changeset cursor watermarks", () => {
  const require_ = createRequire(import.meta.url);
  const { DatabaseSync } = require_("node:sqlite") as {
    DatabaseSync: new (p: string) => DatabaseSyncType;
  };

  function createWatermarkHost(
    projectRoot: string,
    state: { dbVersion: number; changes: CrsqlChangeRow[] },
    options?: { sqlite?: DatabaseSyncType; siteId?: string },
  ) {
    const base = createHostArgs(projectRoot, []);
    const logger = createDiscoveryLogger();
    // Back `run`/`get` with real SQLite so the upsert statement itself is
    // under test, not just the code that calls it.
    const sqlite = options?.sqlite ?? new DatabaseSync(":memory:");
    const hostSiteId = options?.siteId ?? "site-host-watermark";
    const host = createSyncHostService({
      ...base,
      logger,
      pollIntervalMs: 25,
      projectId: "project-1",
      db: {
        run: (sql: string, params: unknown[] = []) => {
          sqlite.prepare(sql).run(...(params as never[]));
        },
        get: (sql: string, params: unknown[] = []) =>
          sqlite.prepare(sql).get(...(params as never[])) ?? null,
        sync: {
          getSiteId: () => hostSiteId,
          getDbVersion: () => state.dbVersion,
          exportChangesSince: (fromDbVersion: number, options?: { throughDbVersion?: number; maxRows?: number }) =>
            state.changes
              .filter((change) => Number(change.db_version) > fromDbVersion)
              .filter((change) => Number(change.db_version) <= (options?.throughDbVersion ?? Number.MAX_SAFE_INTEGER))
              .slice(0, options?.maxRows ?? state.changes.length),
          applyChanges: () => ({ appliedCount: 0 }),
          discardUnpublishedChangesForTables: () => {},
        },
      },
      deviceRegistryService: {
        ...base.deviceRegistryService,
        upsertPeerMetadata: vi.fn(),
      },
    } as unknown as Parameters<typeof createSyncHostService>[0]);
    const readWatermark = (peerDeviceId: string, siteId: string = hostSiteId) =>
      sqlite
        .prepare(
          "select host_site_id, db_version from sync_peer_changeset_watermarks where peer_device_id = ? and host_site_id = ?",
        )
        .get(peerDeviceId, siteId) as { host_site_id: string; db_version: number } | undefined;
    const readAllWatermarks = (peerDeviceId: string) =>
      sqlite
        .prepare(
          "select host_site_id, db_version from sync_peer_changeset_watermarks where peer_device_id = ? order by host_site_id",
        )
        .all(peerDeviceId) as Array<{ host_site_id: string; db_version: number }>;
    return { host, logger, sqlite, readWatermark, readAllWatermarks };
  }

  function ackBatch(peer: { ws: WebSocket }, batch: SyncChangesetBatchPayload): void {
    peer.ws.send(encodeSyncEnvelope({
      type: "changeset_ack",
      requestId: batch.batchId,
      payload: {
        batchId: batch.batchId,
        fromDbVersion: batch.fromDbVersion,
        toDbVersion: batch.toDbVersion,
        appliedDbVersion: batch.toDbVersion,
        appliedCount: batch.changes.length,
        ok: true,
      } satisfies SyncChangesetAckPayload,
    }));
  }

  const firstBatch = (envelopes: Array<{ type: string; payload?: unknown }>) =>
    envelopes
      .filter((envelope) => envelope.type === "changeset_batch")
      .map((envelope) => envelope.payload as SyncChangesetBatchPayload)[0];

  const rewoundCalls = (logger: ReturnType<typeof createDiscoveryLogger>) =>
    logger.warn.mock.calls.filter(([event]) => event === "sync_host.peer_cursor_rewound");

  it("replays from zero for a poisoned claim, records the delivered watermark, and clamps the next hello", async () => {
    const { projectRoot, cleanup } = createTempProjectRoot();
    const state = {
      dbVersion: 40,
      changes: Array.from({ length: 40 }, (_, index) => makeChange(index + 1, index)),
    };
    const { host, logger, readWatermark } = createWatermarkHost(projectRoot, state);
    let peer: Awaited<ReturnType<typeof connectPeer>> | null = null;
    let reconnected: Awaited<ReturnType<typeof connectPeer>> | null = null;
    try {
      const port = await host.waitUntilListening();
      // The real inflated value observed in the field: a local write clock in
      // the sixty-million range advertised as the HOST's cursor.
      peer = await connectPeer(port, host.getBootstrapToken(), "ios-poisoned", {
        capabilities: ["changesetAck"],
        dbVersionBySite: { "site-host-watermark": 60_210_853 },
      });

      const batch = await waitForValue(
        () => peer?.envelopes
          .filter((envelope) => envelope.type === "changeset_batch")
          .map((envelope) => envelope.payload as SyncChangesetBatchPayload)[0],
        "poisoned-claim replay batch",
      );
      expect(batch.fromDbVersion).toBe(0);
      expect(batch.changes.length).toBeGreaterThan(0);
      expect(rewoundCalls(logger)[0]?.[1]).toMatchObject({
        peerDeviceId: "ios-poisoned",
        claimed: 60_210_853,
        resolved: 0,
        reason: "no_watermark_full_replay",
        claimExceededHostDbVersion: true,
      });
      // The rewind is recorded before the first ack lands, so a phone that
      // dies mid-replay reconnects to a watermark of 0 (resume from the last
      // ack) instead of no watermark at all.
      expect(readWatermark("ios-poisoned")).toMatchObject({ db_version: 0 });

      peer.ws.send(encodeSyncEnvelope({
        type: "changeset_ack",
        requestId: batch.batchId,
        payload: {
          batchId: batch.batchId,
          fromDbVersion: batch.fromDbVersion,
          toDbVersion: batch.toDbVersion,
          appliedDbVersion: batch.toDbVersion,
          appliedCount: batch.changes.length,
          ok: true,
        } satisfies SyncChangesetAckPayload,
      }));

      const stored = await waitForValue(
        () => {
          const row = readWatermark("ios-poisoned");
          return row?.db_version === batch.toDbVersion ? row : undefined;
        },
        "peer watermark advanced by the ack",
      );
      expect(stored.host_site_id).toBe("site-host-watermark");

      peer.ws.close();
      peer = null;
      // Same phone, same poisoned claim: the host now has its own record of
      // what it delivered and refuses to skip past it.
      reconnected = await connectPeer(port, host.getBootstrapToken(), "ios-poisoned", {
        capabilities: ["changesetAck"],
        dbVersionBySite: { "site-host-watermark": 60_210_853 },
      });
      const clamped = await waitForValue(
        () => rewoundCalls(logger).find(([, detail]) =>
          (detail as { reason?: string }).reason === "watermark_clamp"),
        "clamped reconnect cursor",
      );
      expect(clamped[1]).toMatchObject({
        peerDeviceId: "ios-poisoned",
        claimed: 60_210_853,
        resolved: stored.db_version,
      });
      // Nothing new was written, so the clamped cursor must not resend the
      // backlog it already acknowledged.
      await new Promise((resolve) => setTimeout(resolve, 120));
      expect(reconnected.envelopes.filter((envelope) => envelope.type === "changeset_batch")).toHaveLength(0);
    } finally {
      peer?.ws.close();
      reconnected?.ws.close();
      await host.dispose();
      cleanup();
    }
  });

  it("keeps a reinstalled phone's lower claim rather than raising it to the stored watermark", async () => {
    const { projectRoot, cleanup } = createTempProjectRoot();
    const state = {
      dbVersion: 12,
      changes: Array.from({ length: 12 }, (_, index) => makeChange(index + 1, index)),
    };
    const { host, logger, readWatermark } = createWatermarkHost(projectRoot, state);
    let peer: Awaited<ReturnType<typeof connectPeer>> | null = null;
    let reinstalled: Awaited<ReturnType<typeof connectPeer>> | null = null;
    try {
      const port = await host.waitUntilListening();
      peer = await connectPeer(port, host.getBootstrapToken(), "ios-reinstalled", {
        capabilities: ["changesetAck"],
        dbVersionBySite: { "site-host-watermark": 0 },
      });
      const batch = await waitForValue(
        () => peer?.envelopes
          .filter((envelope) => envelope.type === "changeset_batch")
          .map((envelope) => envelope.payload as SyncChangesetBatchPayload)[0],
        "initial catch-up batch",
      );
      peer.ws.send(encodeSyncEnvelope({
        type: "changeset_ack",
        requestId: batch.batchId,
        payload: {
          batchId: batch.batchId,
          fromDbVersion: batch.fromDbVersion,
          toDbVersion: batch.toDbVersion,
          appliedDbVersion: batch.toDbVersion,
          appliedCount: batch.changes.length,
          ok: true,
        } satisfies SyncChangesetAckPayload,
      }));
      await waitForValue(() => readWatermark("ios-reinstalled"), "persisted peer watermark");
      peer.ws.close();
      peer = null;

      reinstalled = await connectPeer(port, host.getBootstrapToken(), "ios-reinstalled", {
        capabilities: ["changesetAck"],
        dbVersionBySite: { "site-host-watermark": 0 },
      });
      const replay = await waitForValue(
        () => reinstalled?.envelopes
          .filter((envelope) => envelope.type === "changeset_batch")
          .map((envelope) => envelope.payload as SyncChangesetBatchPayload)[0],
        "reinstall replay batch",
      );
      expect(replay.fromDbVersion).toBe(0);
      expect(rewoundCalls(logger)).toHaveLength(0);
    } finally {
      peer?.ws.close();
      reinstalled?.ws.close();
      await host.dispose();
      cleanup();
    }
  });
  it("resumes a partially replayed peer from the acked watermark instead of restarting at zero", async () => {
    const { projectRoot, cleanup } = createTempProjectRoot();
    const state = {
      dbVersion: 20,
      changes: Array.from({ length: 20 }, (_, index) => makeChange(index + 1, index)),
    };
    const { host, readWatermark } = createWatermarkHost(projectRoot, state);
    let peer: Awaited<ReturnType<typeof connectPeer>> | null = null;
    let resumed: Awaited<ReturnType<typeof connectPeer>> | null = null;
    try {
      const port = await host.waitUntilListening();
      const claim = { capabilities: ["changesetAck"], dbVersionBySite: { "site-host-watermark": 60_210_853 } };
      peer = await connectPeer(port, host.getBootstrapToken(), "ios-partial", claim);
      const first = await waitForValue(() => firstBatch(peer!.envelopes), "first replay batch");
      expect(first.fromDbVersion).toBe(0);
      ackBatch(peer, first);
      await waitForValue(
        () => (readWatermark("ios-partial")?.db_version === first.toDbVersion ? true : undefined),
        "watermark advanced to the acked batch",
      );
      peer.ws.close();
      peer = null;

      // The peer died here, still advertising the same poisoned claim. New host
      // rows land while it is away.
      state.changes.push(...Array.from({ length: 10 }, (_, index) => makeChange(21 + index, index)));
      state.dbVersion = 30;

      resumed = await connectPeer(port, host.getBootstrapToken(), "ios-partial", claim);
      const next = await waitForValue(() => firstBatch(resumed!.envelopes), "resumed batch");
      expect(next.fromDbVersion).toBe(first.toDbVersion);
      expect(next.changes.every((change) => Number(change.db_version) > first.toDbVersion)).toBe(true);
    } finally {
      peer?.ws.close();
      resumed?.ws.close();
      await host.dispose();
      cleanup();
    }
  });

  it("keys the watermark by host site, so a brain on another project DB starts the peer over", async () => {
    const { projectRoot, cleanup } = createTempProjectRoot();
    const shared = new DatabaseSync(":memory:");
    const firstState = {
      dbVersion: 15,
      changes: Array.from({ length: 15 }, (_, index) => makeChange(index + 1, index)),
    };
    const first = createWatermarkHost(projectRoot, firstState, { sqlite: shared });
    let peer: Awaited<ReturnType<typeof connectPeer>> | null = null;
    let switched: Awaited<ReturnType<typeof connectPeer>> | null = null;
    let second: ReturnType<typeof createWatermarkHost> | null = null;
    let firstDisposed = false;
    try {
      const port = await first.host.waitUntilListening();
      peer = await connectPeer(port, first.host.getBootstrapToken(), "ios-site-switch", {
        capabilities: ["changesetAck"],
        dbVersionBySite: { "site-host-watermark": 0 },
      });
      const batch = await waitForValue(() => firstBatch(peer!.envelopes), "first project DB batch");
      ackBatch(peer, batch);
      await waitForValue(
        () => (first.readWatermark("ios-site-switch")?.db_version === batch.toDbVersion ? true : undefined),
        "first project DB watermark",
      );
      peer.ws.close();
      peer = null;
      await first.host.dispose();
      firstDisposed = true;

      // Same machine, same device, different project DB: its db_version
      // sequence is unrelated, so the row for the old site must not be read as
      // a delivery record for the new one.
      const secondState = {
        dbVersion: 6,
        changes: Array.from({ length: 6 }, (_, index) => makeChange(index + 1, index)),
      };
      second = createWatermarkHost(projectRoot, secondState, { sqlite: shared, siteId: "site-host-other-db" });
      const secondPort = await second.host.waitUntilListening();
      switched = await connectPeer(secondPort, second.host.getBootstrapToken(), "ios-site-switch", {
        capabilities: ["changesetAck"],
        dbVersionBySite: { "site-host-other-db": 14 },
      });
      const replay = await waitForValue(() => firstBatch(switched!.envelopes), "second project DB batch");
      expect(replay.fromDbVersion).toBe(0);

      const rows = second.readAllWatermarks("ios-site-switch");
      expect(rows.map((row) => row.host_site_id)).toEqual(["site-host-other-db", "site-host-watermark"]);
      // The old site's record survives untouched — it is still the truth for
      // that DB if the brain switches back.
      expect(rows.find((row) => row.host_site_id === "site-host-watermark")?.db_version).toBe(batch.toDbVersion);
    } finally {
      peer?.ws.close();
      switched?.ws.close();
      await second?.host.dispose();
      if (!firstDisposed) await first.host.dispose();
      cleanup();
    }
  });
});

describe("chatLogV2 durable chat log", () => {
  const SESSION_ID = "log-chat";
  const envelopeRow = (sequence: number, text = `t${sequence}`): AgentChatEventEnvelope => ({
    sessionId: SESSION_ID,
    timestamp: `2026-09-23T10:00:${String(sequence % 60).padStart(2, "0")}.${String(sequence).padStart(3, "0")}Z`,
    sequence,
    event: { type: "text", text, turnId: "turn-1" },
  });
  const line = (envelope: AgentChatEventEnvelope) => `${JSON.stringify(envelope)}\n`;

  async function startLogHost(options: {
    generation?: number;
    maxSequence?: number;
    history?: Partial<AgentChatEventHistorySnapshot>;
    legacyTranscript?: string;
  } = {}) {
    const { projectRoot, cleanup } = createTempProjectRoot();
    const durablePath = path.join(projectRoot, ".ade", "transcripts", "chat", `${SESSION_ID}.jsonl`);
    const legacyPath = path.join(projectRoot, "transcripts", `${SESSION_ID}.chat.jsonl`);
    fs.mkdirSync(path.dirname(durablePath), { recursive: true });
    fs.mkdirSync(path.dirname(legacyPath), { recursive: true });
    fs.writeFileSync(legacyPath, options.legacyTranscript ?? "", "utf8");
    let liveListener: ((event: AgentChatEventEnvelope) => void) | null = null;
    const agentChatService = {
      subscribeToEvents: vi.fn((listener: (event: AgentChatEventEnvelope) => void) => {
        liveListener = listener;
        return () => {};
      }),
      resolveChatTranscriptPath: vi.fn(async () => durablePath),
      getChatLogState: vi.fn(() => ({
        historyGeneration: options.generation ?? 1,
        maxSequence: options.maxSequence ?? 0,
      })),
      getChatEventHistory: vi.fn(async () => ({
        sessionId: SESSION_ID,
        events: [],
        truncated: false,
        sessionFound: true,
        ...options.history,
      })),
      getChatEventHistoryPage: vi.fn(async () => ({
        sessionId: SESSION_ID,
        events: [envelopeRow(1)],
        startOffset: 0,
        hasMore: false,
        sessionFound: true,
      })),
      getSessionSummary: vi.fn(() => Promise.resolve({ status: "idle" })),
    };
    const base = createHostArgs(projectRoot, []);
    const host = createSyncHostService({
      ...base,
      deviceRegistryService: {
        ...base.deviceRegistryService,
        upsertPeerMetadata: vi.fn(),
      },
      projectId: "project-1",
      discoveryEnabled: false,
      pollIntervalMs: 50,
      db: {
        sync: {
          getSiteId: () => "site-chat-log",
          getDbVersion: () => 0,
          exportChangesSince: () => [],
          applyChanges: () => ({ appliedCount: 0 }),
          discardUnpublishedChangesForTables: () => {},
        },
      },
      sessionService: {
        list: () => [],
        get: (sessionId: string) => sessionId === SESSION_ID
          ? { id: sessionId, transcriptPath: legacyPath, status: "running" }
          : null,
        readTranscriptTail: async () => "",
      },
      agentChatService,
    } as unknown as Parameters<typeof createSyncHostService>[0]);
    const clients: WebSocket[] = [];
    const connect = async (deviceId: string, capabilities: string[] = []) => {
      const port = await host.waitUntilListening();
      const ws = new WebSocket(`ws://127.0.0.1:${port}`);
      clients.push(ws);
      const tracked = trackClientEnvelopes(ws);
      await new Promise<void>((resolve, reject) => {
        ws.once("open", () => resolve());
        ws.once("error", reject);
      });
      ws.send(encodeSyncEnvelope({
        type: "hello",
        requestId: `${deviceId}-hello`,
        payload: {
          peer: {
            deviceId,
            deviceName: deviceId,
            platform: "macOS",
            deviceType: "browser",
            siteId: `${deviceId}-site`,
            dbVersion: 0,
            capabilities,
          },
          auth: { kind: "bootstrap", token: host.getBootstrapToken() },
        },
      }));
      await waitForEnvelope(tracked.envelopes, "hello_ok", `${deviceId}-hello`);
      const send = (type: string, requestId: string, payload: Record<string, unknown>) => ws.send(encodeSyncEnvelope({
        type: type as never,
        requestId,
        projectId: "project-1",
        payload,
      }));
      return { ws, ...tracked, send };
    };
    const chatEventSequences = (envelopes: ParsedSyncEnvelope[]) => envelopes
      .filter((envelope) => envelope.type === "chat_event")
      .map((envelope) => (envelope.payload as AgentChatEventEnvelope).sequence);
    return {
      host,
      durablePath,
      legacyPath,
      agentChatService,
      connect,
      chatEventSequences,
      emitLive: (event: AgentChatEventEnvelope) => liveListener?.(event),
      dispose: async () => {
        for (const ws of clients) {
          try { ws.close(); } catch { /* ignore */ }
        }
        await host.dispose();
        cleanup();
      },
    };
  }

  it("advertises chatLogV2 in hello_ok", async () => {
    const harness = await startLogHost();
    try {
      const client = await harness.connect("phone-features");
      const hello = client.envelopes.find((envelope) => envelope.type === "hello_ok");
      expect((hello?.payload as { features?: Record<string, unknown> }).features?.chatLogV2).toEqual({
        enabled: true,
        resumeMaxBytes: 2_000_000,
      });
    } finally {
      await harness.dispose();
    }
  });

  it("resumes by durable sequence on a fresh host, then streams new rows once each", async () => {
    // A fresh host has no in-memory ring: this is the brain-restart case.
    const harness = await startLogHost({ maxSequence: 6 });
    fs.writeFileSync(harness.durablePath, [1, 2, 3, 4, 5, 6].map((sequence) => line(envelopeRow(sequence))).join(""));
    try {
      const client = await harness.connect("phone-resume", ["mobileChatSlimV1"]);
      client.send("chat_subscribe", "resume-1", { sessionId: SESSION_ID, sinceSequence: 3, generation: 1, chatLogV2: true });
      const ack = await waitForEnvelope(client.envelopes, "chat_subscribe", "resume-1");
      expect(ack.payload).toMatchObject({
        resumed: true,
        resumeKind: "sequence",
        historyGeneration: 1,
        maxSequence: 6,
        events: [],
      });
      expect((ack.payload as { gap?: boolean }).gap).toBeUndefined();
      await waitForValue(() => (harness.chatEventSequences(client.envelopes).length >= 3 ? true : null), "resumed rows");
      expect(harness.chatEventSequences(client.envelopes)).toEqual([4, 5, 6]);
      expect(harness.agentChatService.getChatEventHistory).not.toHaveBeenCalled();

      // Row 7 arrives on both paths (live broadcast and the transcript pump);
      // row 8 only via the pump. Each reaches the client exactly once.
      const seven = envelopeRow(7);
      fs.appendFileSync(harness.durablePath, line(seven));
      harness.emitLive(seven);
      fs.appendFileSync(harness.durablePath, line(envelopeRow(8)));
      await waitForValue(() => (harness.chatEventSequences(client.envelopes).includes(8) ? true : null), "row 8");
      expect(harness.chatEventSequences(client.envelopes)).toEqual([4, 5, 6, 7, 8]);
    } finally {
      await harness.dispose();
    }
  });

  it("answers with an authoritative gap snapshot when the generation changed", async () => {
    const snapshotEvents = [envelopeRow(10), envelopeRow(11)];
    const harness = await startLogHost({ generation: 2, maxSequence: 11, history: { events: snapshotEvents } });
    fs.writeFileSync(harness.durablePath, snapshotEvents.map(line).join(""));
    try {
      const client = await harness.connect("phone-generation");
      client.send("chat_subscribe", "gen-1", { sessionId: SESSION_ID, sinceSequence: 3, generation: 1 });
      const ack = await waitForEnvelope(client.envelopes, "chat_subscribe", "gen-1");
      expect(ack.payload).toMatchObject({ gap: true, historyGeneration: 2, maxSequence: 11 });
      expect((ack.payload as { resumed?: boolean }).resumed).toBeUndefined();
      expect((ack.payload as { events: AgentChatEventEnvelope[] }).events.map((event) => event.sequence)).toEqual([10, 11]);
    } finally {
      await harness.dispose();
    }
  });

  it("answers with a gap snapshot when the missed span exceeds the resume cap", async () => {
    const harness = await startLogHost({ maxSequence: 30 });
    const rows = [line(envelopeRow(1))];
    for (let sequence = 2; sequence <= 30; sequence += 1) rows.push(line(envelopeRow(sequence, "y".repeat(100_000))));
    fs.writeFileSync(harness.durablePath, rows.join(""));
    try {
      const client = await harness.connect("phone-gap");
      client.send("chat_subscribe", "gap-1", { sessionId: SESSION_ID, sinceSequence: 1, generation: 1 });
      const ack = await waitForEnvelope(client.envelopes, "chat_subscribe", "gap-1");
      expect(ack.payload).toMatchObject({ gap: true, historyGeneration: 1 });
      expect(harness.agentChatService.getChatEventHistory).toHaveBeenCalledTimes(1);
    } finally {
      await harness.dispose();
    }
  });

  it("tails the durable transcript past the legacy 8 MB cap", async () => {
    // The legacy session-row file stopped at its cap; the durable file keeps
    // growing past it. The pump must follow the durable one.
    const harness = await startLogHost({
      legacyTranscript: `${line(envelopeRow(1))}[transcript truncated]\n`,
    });
    const padding = "z".repeat(1_000_000);
    const bigRows = Array.from({ length: 9 }, (_, index) => line(envelopeRow(index + 1, padding)));
    fs.writeFileSync(harness.durablePath, bigRows.join(""));
    expect(fs.statSync(harness.durablePath).size).toBeGreaterThan(8 * 1024 * 1024);
    try {
      const client = await harness.connect("phone-big");
      client.send("chat_subscribe", "big-1", { sessionId: SESSION_ID });
      await waitForEnvelope(client.envelopes, "chat_subscribe", "big-1");
      fs.appendFileSync(harness.durablePath, line(envelopeRow(10, "after the cap")));
      await waitForValue(() => (harness.chatEventSequences(client.envelopes).includes(10) ? true : null), "row past the cap");
    } finally {
      await harness.dispose();
    }
  });

  it("asks for a turn-aligned snapshot and returns pinned approvals only when the client opts in", async () => {
    const pinned = {
      sessionId: SESSION_ID,
      timestamp: "2026-09-23T09:00:00.000Z",
      sequence: 1,
      event: { type: "approval_request", itemId: "approval-1", kind: "command", description: "Run" },
    } as AgentChatEventEnvelope;
    const harness = await startLogHost({ history: { events: [envelopeRow(5)], pinnedEvents: [pinned] } });
    try {
      const v2 = await harness.connect("phone-v2");
      v2.send("chat_subscribe", "v2-1", { sessionId: SESSION_ID, chatLogV2: true });
      const ack = await waitForEnvelope(v2.envelopes, "chat_subscribe", "v2-1");
      expect(harness.agentChatService.getChatEventHistory).toHaveBeenLastCalledWith(
        SESSION_ID,
        expect.objectContaining({ turnBoundaryAligned: true, separatePinnedEvents: true }),
      );
      expect((ack.payload as { pinnedEvents?: AgentChatEventEnvelope[] }).pinnedEvents?.map((event) => event.sequence)).toEqual([1]);

      const legacy = await harness.connect("phone-legacy");
      legacy.send("chat_subscribe", "legacy-1", { sessionId: SESSION_ID });
      const legacyAck = await waitForEnvelope(legacy.envelopes, "chat_subscribe", "legacy-1");
      expect(harness.agentChatService.getChatEventHistory).toHaveBeenLastCalledWith(
        SESSION_ID,
        expect.not.objectContaining({ turnBoundaryAligned: true }),
      );
      expect((legacyAck.payload as { pinnedEvents?: unknown }).pinnedEvents).toBeUndefined();
    } finally {
      await harness.dispose();
    }
  });

  it("pages chat_history by sequence cursor and stamps the generation", async () => {
    const harness = await startLogHost({ generation: 3 });
    try {
      const client = await harness.connect("phone-history");
      client.send("chat_subscribe", "hist-sub", { sessionId: SESSION_ID });
      await waitForEnvelope(client.envelopes, "chat_subscribe", "hist-sub");
      client.send("chat_history", "hist-1", { sessionId: SESSION_ID, beforeOffset: 0, beforeSequence: 40 });
      const page = await waitForEnvelope(client.envelopes, "chat_history", "hist-1");
      expect(harness.agentChatService.getChatEventHistoryPage).toHaveBeenCalledWith(
        SESSION_ID,
        expect.objectContaining({ beforeSequence: 40 }),
      );
      expect(page.payload).toMatchObject({ historyGeneration: 3, sessionFound: true });
    } finally {
      await harness.dispose();
    }
  });
});

describe("adaptive sync poll cadence", () => {
  const ACTIVE_POLL_MS = 100;
  const IDLE_POLL_MS = 1_000;

  function createCadenceHost(
    projectRoot: string,
    getDbVersion: () => number,
    extra: Record<string, unknown> = {},
  ) {
    const base = createHostArgs(projectRoot, []);
    return createSyncHostService({
      ...base,
      projectId: "project-1",
      pollIntervalMs: ACTIVE_POLL_MS,
      pollIdleIntervalMs: IDLE_POLL_MS,
      db: {
        sync: {
          getSiteId: () => "site-host-cadence",
          getDbVersion,
          exportChangesSince: () => [],
          applyChanges: () => ({ appliedCount: 0 }),
          discardUnpublishedChangesForTables: () => {},
        },
      },
      deviceRegistryService: {
        ...base.deviceRegistryService,
        upsertPeerMetadata: vi.fn(),
      },
      ...extra,
    } as unknown as Parameters<typeof createSyncHostService>[0]);
  }

  /**
   * A raw socket with promise-based envelope waits, so a test that fakes the
   * clock can still observe a handshake without advancing that clock.
   */
  function openRawPeer(port: number) {
    const ws = new WebSocket(`ws://127.0.0.1:${port}`);
    const envelopes: ParsedSyncEnvelope[] = [];
    ws.on("message", (data) => {
      envelopes.push(parseSyncEnvelope(wsDataToText(data)));
    });
    return {
      ws,
      envelopes,
      opened: new Promise<void>((resolve, reject) => {
        ws.once("open", () => resolve());
        ws.once("error", reject);
      }),
      waitForEnvelope(type: string): Promise<void> {
        return new Promise((resolve) => {
          const check = () => {
            if (envelopes.some((envelope) => envelope?.type === type)) resolve();
          };
          check();
          ws.on("message", check);
        });
      },
      sendHello(token: string, deviceId: string): void {
        ws.send(encodeSyncEnvelope({
          type: "hello",
          payload: {
            peer: {
              deviceId,
              deviceName: deviceId,
              platform: "iOS",
              deviceType: "phone",
              siteId: `${deviceId}-site`,
              dbVersion: 0,
            },
            auth: { kind: "bootstrap", token },
          },
        }));
      },
    };
  }

  it("polls on the idle cadence while no connected peer can receive, then on the active cadence once one can", async () => {
    vi.useFakeTimers();
    const { projectRoot, cleanup } = createTempProjectRoot();
    const getDbVersion = vi.fn(() => 7);
    const host = createCadenceHost(projectRoot, getDbVersion);
    let raw: ReturnType<typeof openRawPeer> | null = null;
    try {
      const port = await host.waitUntilListening();
      raw = openRawPeer(port);
      await raw.opened;

      // A socket that has not said hello is connected but can receive nothing
      // the pump produces: `pumpChanges` reads the db version and then bails at
      // its auth check, so the db-version read count is this test's tick count.
      const idleStart = getDbVersion.mock.calls.length;
      await vi.advanceTimersByTimeAsync(3_000);
      const idleReads = getDbVersion.mock.calls.length - idleStart;
      expect(idleReads).toBeGreaterThan(0);
      expect(idleReads).toBeLessThanOrEqual(4);

      // The hello makes this a replica peer, so the pump has a receiver again.
      raw.sendHello(host.getBootstrapToken(), "ios-idle-then-replica");
      await raw.waitForEnvelope("hello_ok");

      const activeStart = getDbVersion.mock.calls.length;
      await vi.advanceTimersByTimeAsync(1_000);
      expect(getDbVersion.mock.calls.length - activeStart).toBeGreaterThanOrEqual(5);
    } finally {
      raw?.ws.close();
      await host.dispose();
      cleanup();
      vi.useRealTimers();
    }
  });

  it("brings the next pump forward to the active cadence when a peer becomes able to receive", async () => {
    vi.useFakeTimers();
    const { projectRoot, cleanup } = createTempProjectRoot();
    const getDbVersion = vi.fn(() => 7);
    const host = createCadenceHost(projectRoot, getDbVersion);
    let raw: ReturnType<typeof openRawPeer> | null = null;
    try {
      const port = await host.waitUntilListening();
      raw = openRawPeer(port);
      await raw.opened;
      // No fake time has passed: the pending tick is still a full idle
      // interval away.
      raw.sendHello(host.getBootstrapToken(), "ios-cadence-wake");
      await raw.waitForEnvelope("hello_ok");

      const start = getDbVersion.mock.calls.length;
      await vi.advanceTimersByTimeAsync(ACTIVE_POLL_MS + 50);
      expect(getDbVersion.mock.calls.length - start).toBeGreaterThanOrEqual(1);
    } finally {
      raw?.ws.close();
      await host.dispose();
      cleanup();
      vi.useRealTimers();
    }
  });

  it("keeps a peer's pump single-flight while its transcript read is still in flight", async () => {
    const { projectRoot, cleanup } = createTempProjectRoot();
    const transcriptPath = path.join(projectRoot, "transcripts", "chat-1.chat.jsonl");
    fs.mkdirSync(path.dirname(transcriptPath), { recursive: true });
    fs.writeFileSync(transcriptPath, "", "utf8");
    const session = {
      id: "chat-1",
      laneId: "lane-1",
      transcriptPath,
      status: "running",
      runtimeState: "running",
      lastOutputPreview: "",
    };
    const getDbVersion = vi.fn(() => 0);
    const host = createCadenceHost(projectRoot, getDbVersion, {
      sessionService: {
        list: () => [session],
        get: (id: string) => (id === "chat-1" ? session : null),
        readTranscriptTail: async () => "",
      },
      agentChatService: {
        subscribeToEvents: vi.fn().mockReturnValue(() => {}),
        getChatEventHistory: vi.fn().mockReturnValue({
          sessionId: "chat-1",
          events: [],
          truncated: false,
          transcriptTruncated: false,
          windowTruncated: false,
          sessionFound: true,
        }),
        getSessionSummary: vi.fn().mockResolvedValue({ status: "active" }),
      },
    });
    let ticker: Awaited<ReturnType<typeof connectPeer>> | null = null;
    let tailer: Awaited<ReturnType<typeof connectPeer>> | null = null;
    let openSpy: { mockRestore: () => void } | null = null;
    const readGateControl = { release: () => {} };
    try {
      const port = await host.waitUntilListening();
      // An unblocked replica peer: its per-tick db-version read is the tick
      // counter this test advances on.
      ticker = await connectPeer(port, host.getBootstrapToken(), "ios-cadence-ticker");
      tailer = await connectPeer(port, host.getBootstrapToken(), "ios-cadence-tailer");
      tailer.ws.send(encodeSyncEnvelope({
        type: "chat_subscribe",
        requestId: "sub-single-flight",
        payload: { sessionId: "chat-1" },
      }));
      await waitForEnvelope(tailer.envelopes, "chat_subscribe", "sub-single-flight");

      // Hold the tailer's transcript read open so its chat phase stays in
      // flight across the next ticks.
      const realOpen = fs.promises.open.bind(fs.promises) as (
        file: unknown,
        ...rest: unknown[]
      ) => Promise<unknown>;
      let transcriptReadStarts = 0;
      const readGate = new Promise<void>((resolve) => {
        readGateControl.release = resolve;
      });
      openSpy = vi.spyOn(fs.promises, "open").mockImplementation((async (file: unknown, ...rest: unknown[]) => {
        if (String(file) === transcriptPath) {
          transcriptReadStarts += 1;
          await readGate;
        }
        return realOpen(file, ...rest);
      }) as unknown as typeof fs.promises.open);

      await waitForValue(
        () => (transcriptReadStarts > 0 ? true : null),
        "the tailer's transcript read to start",
      );
      const ticksWhileBlocked = getDbVersion.mock.calls.length;
      await waitForValue(
        () => (getDbVersion.mock.calls.length >= ticksWhileBlocked + 3 ? true : null),
        "three more pumps for the unblocked peer",
      );
      expect(transcriptReadStarts).toBe(1);

      readGateControl.release();
      await waitForValue(
        () => (transcriptReadStarts > 1 ? true : null),
        "the tailer's next transcript read",
      );
      expect(transcriptReadStarts).toBe(2);
    } finally {
      readGateControl.release();
      openSpy?.mockRestore();
      ticker?.ws.close();
      tailer?.ws.close();
      await host.dispose();
      cleanup();
    }
  });
});
