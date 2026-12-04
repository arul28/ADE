import fs from "node:fs";
import {
  BOTS_EVENT_ENVELOPE,
  botChatPayload,
  botsRemoteCommandDescriptors,
  isBotChatPayload,
  isBotScreenStreamAction,
  isBotsSyncAction,
  runBotsRemoteCommand,
  type BotsSyncHost,
} from "./botRemoteCommands";
import path from "node:path";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { LANE_SHARE_PROJECT_NOT_OPEN, type LaneShareGuestHandoff } from "./laneShareGuestTypes";
import type { RawData, WebSocket } from "ws";
import type {
  CloneProjectInput,
  CreateProjectInput,
  ListMyGitHubReposInput,
  ProjectBrowseInput,
  PersonalChatScopeContract,
  SyncChatSubscribePayload,
  SyncChatHistoryRequestPayload,
  SyncChatToolResultRequestPayload,
  SyncChatUnsubscribePayload,
  SyncCommandPayload,
  SyncApplicationCompressionCodec,
  SyncRemoteCommandDescriptor,
  SyncEnvelope,
  SyncHelloErrorPayload,
  SyncMobileProjectSummary,
  SyncPairingRequestPayload,
  SyncPairingResultPayload,
  SyncPeerMetadata,
  SyncProjectForgetRequestPayload,
  SyncProjectForgetResultPayload,
  SyncProjectSetIconRequestPayload,
  SyncProjectSetIconResultPayload,
  SyncProjectCatalogPayload,
  SyncProjectOpenRequestPayload,
  SyncProjectSwitchRequestPayload,
  SyncRosterSubscribePayload,
} from "../../../../desktop/src/shared/types";
import {
  SYNC_APPLICATION_COMPRESSION_THRESHOLD_BYTES,
  SYNC_RELAY_REAUTHORIZE_V1_CAPABILITY,
  SYNC_ROSTER_CHAT_DELTA_CAPABILITY,
  SYNC_ROSTER_CHAT_PAGES_CAPABILITY,
  SYNC_ROSTER_PRIORITY_SNAPSHOT_CAPABILITY,
} from "../../../../desktop/src/shared/types";
import { isPersonalChatActionQueueable } from "../../../../desktop/src/shared/types/personalChats";
import type { Logger } from "../../../../desktop/src/main/services/logging/logger";
import { reportHelloRejected, reportPeerAccepted } from "./syncHelloTelemetry";
import { nowIso } from "../../../../desktop/src/main/services/shared/utils";
import type { SharedSyncListenerConnectionHandler } from "./sharedSyncListener";
import { detachSocketForHandoff, SYNC_HOST_BIND_LOOPBACK_ONLY, syncUpgradeHelloEnvelope } from "./sharedSyncListener";
import type { SyncCredentialStore } from "../credentials/credentialStore";
import { isValidDpopPublicKey, type SyncPairingRecord } from "./syncPairingStore";
import { resolveBrainMachineSyncStores } from "./brainMachineSyncStores";
import { readOrCreateLocalDeviceId } from "./deviceRegistryService";
import { createSyncDpopNonceCache, evaluatePairedHelloDpop, syncDpopFailureMessage } from "./syncDpop";
import {
  authenticateSyncAccountHello,
  SYNC_REPAIR_REQUIRED_MESSAGE,
  type SyncAccountHelloAuth,
} from "./syncAccountHelloAuth";
import {
  createPairFailureTracker,
  type PairFailureSubject,
} from "./syncPairFailureTracker";
import {
  applyPairedDeviceRejectionThrottle,
  createPairedDeviceRejectionLimiter,
} from "./pairedDeviceRejectionLimiter";
import {
  createRelayAuthorizationLifecycle,
  SYNC_RELAY_AUTHORIZATION_CLOSE_CODE,
  type RelayAuthorizationLifecycle,
} from "./relayAuthorization";
import {
  createSyncPairedChannelService,
  isPairedRuntimeEnvelopeType,
} from "./syncPairedChannelService";
import {
  createSyncEnvelopeChunkAssembler,
  DEFAULT_SYNC_COMPRESSION_THRESHOLD_BYTES,
  DEFAULT_SYNC_MAX_FRAME_BYTES,
  encodeSyncEnvelopeFrames,
  mapPlatform,
  negotiateSyncApplicationCompression,
  parseSyncEnvelope,
  parseSyncEnvelopeChunkPayload,
  parseSyncEnvelopeFrame,
  PEER_BACKPRESSURE_BYTES,
  mobileAppTooOldHelloError,
  sendSyncProtocolVersionMismatchAndClose,
  shouldSkipApplicationCompression,
  SYNC_CHUNKED_ENVELOPES_CAPABILITY,
  SYNC_RUNTIME_ONLY_CAPABILITY,
  SyncProtocolVersionMismatchError,
} from "./syncProtocol";
import { isMobileAppBuildTooOld } from "../../../../desktop/src/shared/syncMobileCompatibility";
import {
  createBrainChatSubscriptions,
  type BrainChatSubscription,
} from "./brainChatSubscriptions";
import {
  createBrainRoutedCommandHandler,
  type BrainProjectCommandRouter,
} from "./brainRoutedCommands";
import {
  createSyncRosterFanout,
  rosterResumeIdentity,
  createSyncRosterPeerState,
  type SyncRosterPeerState,
  type SyncRosterProvider,
} from "./syncRosterFanout";
import {
  diagnoseSyncHostReadinessAsync,
  hostUnavailableErrorPayload,
  redactSyncHostReadinessSnapshot,
  recoverSyncHostConnection,
} from "./syncHostRecovery";
import {
  SYNC_HOST_DIAGNOSE_ACTION,
  SYNC_HOST_RECOVER_ACTION,
} from "../../../../desktop/src/shared/types/syncHostRecovery";
import type { AdeUsageClientSurface } from "../../../../desktop/src/shared/types/usage";
// The SAME parser the project sync host uses. This handler used to carry a
// narrower private copy that only understood `bootstrap` and `paired` auth, so
// a signed-in web client's `account` hello was rejected as "Invalid hello
// payload." on exactly the machines this handler exists to serve.
import {
  isRosterSyncPeer,
  parseHelloPayload,
  parsePairingRequestPayload,
} from "./syncHelloProtocol";
import { evaluateRemoteCommandPolicy, isInteractiveControllerPeer } from "./syncRemoteCommandService";
import {
  isMachineStatsRemoteCommandAction,
  machineStatsRemoteCommandDescriptors,
  runMachineStatsRemoteCommand,
} from "./machineStatsRemoteCommands";
import {
  isMachineUpdateRemoteCommandAction,
  MACHINE_UPDATE_AND_RESTART_ACTION,
  machineUpdateRemoteCommandDescriptors,
  runMachineUpdateRemoteCommand,
} from "./machineUpdateRemoteCommands";
import {
  ACCOUNT_AUTH_TRANSIENT_IDENTITY_GRACE_MS,
  buildSyncHostHelloOkPayload,
  buildSyncProjectCatalogMessages,
  createTerminalInputDedupeLedger,
  isRuntimeHostPairingRecord,
  isConcurrentReadEnvelope,
  isSyncHostRecoveryPairingRecord,
  MAX_CONCURRENT_PEER_READS,
  REQUIRED_SEND_MAX_BUFFERED_BYTES,
  type SyncForeignChatTranscriptResolver,
  type SyncProjectCatalogProvider,
  type TerminalInputDedupeLedger,
} from "./syncHostService";
import { resolveDeviceDisplayName } from "./deviceRegistryService";
import {
  closeSocketQuietly,
  createSyncTerminalStreams,
  type SyncTerminalProjectResolver,
  type SyncTerminalTarget,
} from "./syncTerminalStreams";
import type { PendingTerminalSnapshotBarrier } from "./syncTerminalSnapshotBarrier";
import { syncTerminalProjectTarget } from "./syncTerminalTargets";
import { supportedAdoptChannelAeads } from "../../../../desktop/src/shared/sync/adoptChannelCrypto";
import {
  issueAdoptChallenge,
  openSealedAccountHello,
  sealAdoptHelloOk,
  validateAccountChallenge,
  type AdoptChallengeState,
  type SealedAdoption,
} from "./adoptChannelHandshake";
import {
  createMachineIdentitySigningStore,
  MACHINE_IDENTITY_SIGNING_FILE_NAME,
  type MachineIdentitySigningStore,
} from "./machineIdentitySigningStore";
import type { AccountAuthService } from "../account/accountAuthService";
import {
  getSharedAccountAttestationConfig,
  getSharedAccountAuthService,
  type AccountAttestationConfig,
} from "../account/sharedAccountAuthService";
import {
  verifyClerkAccountAttestation,
  type VerifiedAccountAttestation,
} from "../account/accountAttestationVerifier";
import { hostUpdateFacts } from "../../lib/hostUpdateFacts";
import { BRAND } from "../../../../desktop/src/shared/brand";
import { cloudFreezeRefusal } from "../power/cloudDeleteFreeze";
import { isSyncMachineWork } from "../power/cloudMoveMark";

/** The account server lists at most 50 wiped device ids; keep a few heartbeats' worth. */
const MAX_DROPPED_DEVICE_IDS = 200;

type BrainProjectActionsSyncHandlerArgs = {
  logger: Logger;
  /**
   * Device ids whose pairing this brain dropped (a computer the account signed
   * out and wiped). Each one's live socket here closes at once: a socket
   * authenticates at its hello and never rereads the pairing store.
   */
  subscribeDroppedDevices?: (listener: (deviceId: string) => void) => () => void;
  /** A phone typed into a terminal here: use that keeps an ADE Cloud computer awake. */
  onRemoteUse?: (use: { action: string; args: unknown } | "terminal_input") => void;
  /**
   * Lane sharing: gives a guest's socket to an open project's host (the
   * shared listener's router). Absent: a guest is refused here, as before.
   */
  routeLaneShareGuest?: (handoff: LaneShareGuestHandoff) => Promise<boolean>;
  projectCatalogProvider: SyncProjectCatalogProvider;
  bootstrapCredentialStore: SyncCredentialStore;
  bootstrapTokenKey?: string;
  legacyBootstrapTokenPath?: string | null;
  /**
   * Machine-level `~/.ade/secrets`. The pairing, PIN, and security stores are
   * resolved from it through `resolveBrainMachineSyncStores`, so this ingress
   * path and the brain's RPC surface mutate the SAME instances — a private
   * second set would write the right files and still be invisible here.
   */
  secretsDir: string;
  localDeviceIdPath: string;
  localSiteIdPath: string;
  /** The brain's ADE version, sent as `brain.appVersion` in the hello reply. */
  appVersion?: string;
  heartbeatIntervalMs?: number;
  pollIntervalMs?: number;
  authTimeoutMs?: number;
  /** Mirrors SyncHostServiceArgs.getCloudRelayWssUrl for the fallback hello_ok. */
  getCloudRelayWssUrl?: () => string | null;
  accountAuthService?: Pick<AccountAuthService, "getStatus" | "getAccessToken">;
  /** `null` when this build cannot verify accounts at all — a distinct rejection. */
  getAccountAttestationConfig?: () => AccountAttestationConfig | null;
  verifyAccountAttestation?: typeof verifyClerkAccountAttestation;
  /**
   * The key whose public half this machine publishes to the account
   * directory. Defaults to the one under `secretsDir`, the same file the
   * account publisher reads.
   */
  machineIdentitySigningStore?: MachineIdentitySigningStore;
  personalChatScope?: PersonalChatScopeContract;
  /** DAEX Scouts over sync (`botRemoteCommands.ts`), read at each call; runtime-scoped. */
  bots?: (() => BotsSyncHost | null) | null;
  /**
   * Machine-wide roster (the same provider the project host uses). With it,
   * a phone's roster socket parked here gets `roster_snapshot`/`roster_delta`
   * exactly as it would from a project host.
   */
  rosterProvider?: SyncRosterProvider;
  /**
   * Cross-project chat transcripts (the same resolver the project host uses —
   * the security boundary for which files may be served). With no project
   * host attached, every project-scoped chat is "foreign" here.
   */
  foreignChatProvider?: SyncForeignChatTranscriptResolver;
  /** Runs `command` envelopes that name a registered project in that project. */
  projectCommandRouter?: BrainProjectCommandRouter;
  /**
   * Open projects of this machine, for `terminal_*` envelopes that name one.
   * With it, a socket parked here streams any open project's terminals.
   */
  terminalProjects?: SyncTerminalProjectResolver;
  /**
   * The input ledger this brain shares with its project sync hosts, so a phone
   * that resends input after it moves between them cannot apply it twice.
   */
  terminalInputDedupeLedger?: TerminalInputDedupeLedger;
  /** True while a project sync host owns new sockets on the shared listener. */
  projectHostAttached?: () => boolean;
  /** Subscribe to a project sync host attaching to the shared listener. */
  onProjectHostAttached?: (listener: () => void) => () => void;
  /**
   * Start the sync host for the project this machine's catalog names as open.
   * A browser's first connection takes that project from the catalog without
   * switching to it, so nothing else would start its host.
   */
  activateProjectHost?: () => Promise<void>;
  /**
   * One bounded product-analytics capture per completed host repair. The brain
   * is the durable owner boundary here: the tap happens on a phone or a
   * browser, but only this side knows whether the repair actually worked, and
   * capturing once here covers every client instead of once per client.
   */
  captureRecoveryAnalytics?: (args: {
    outcome: "success" | "partial" | "failed";
    surface: AdeUsageClientSurface;
  }) => void;
};

export type { BrainProjectCommandRouter };

type BrainPeerState = SyncRosterPeerState & {
  ws: WebSocket;
  /** This socket's id for the scouts' screen streams it holds (`bots.screenSubscribe`); never off the wire. */
  screenConnectionId: string;
  lifecycleGeneration: number;
  authenticated: boolean;
  /** Its `hello_ok` went out, so a close now is a reconnect and not a failed connect. */
  helloAnswered: boolean;
  /**
   * A project switch this ingress has not answered yet. The socket is not
   * handed to the project host until it is answered: the close would fail the
   * switch, and the client reconnects by itself after a successful one.
   */
  projectSwitchInFlight: boolean;
  authKind: "bootstrap" | "paired" | null;
  authTimeout: ReturnType<typeof setTimeout> | null;
  metadata: SyncPeerMetadata | null;
  chatSubscriptions: Map<string, BrainChatSubscription>;
  pairingRecord: SyncPairingRecord | null;
  relayAuthorization: RelayAuthorizationLifecycle | null;
  messageQueue: Promise<void>;
  /**
   * Routed project commands run here, off the message queue — the project
   * host's write-queue split: a slow command (one that boots its project)
   * must not stall this socket's chat and roster reads. Settles when every
   * routed command sent so far has settled.
   */
  commandChain: Promise<void>;
  /** The last routed write; later routed reads wait for it, not for each other. */
  commandWriteBarrier: Promise<void>;
  /** Routed reads running now, at most MAX_CONCURRENT_PEER_READS. */
  routedReadCount: number;
  /** Routed reads waiting for a slot, oldest first. */
  routedReadWaiters: Array<() => void>;
  envelopeChunks: ReturnType<typeof createSyncEnvelopeChunkAssembler>;
  /** The sealed-adoption challenge this socket was issued, single use. */
  adoptChallenge: AdoptChallengeState | null;
  /** Terminal streams (see `syncTerminalStreams.ts`). */
  subscribedSessionIds: Set<string>;
  pendingTerminalSnapshots: Map<string, PendingTerminalSnapshotBarrier>;
  nextTerminalSnapshotGeneration: number;
  /** Terminal input runs here, beside the message queue (as on the project host). */
  terminalInputQueue: Promise<void>;
  /** Subscribe and unsubscribe envelopes queued on `messageQueue` and not finished. */
  pendingTerminalOwnershipChanges: number;
};

const WS_OPEN = 1;

function acquireRoutedReadSlot(peer: BrainPeerState): Promise<void> {
  if (peer.routedReadCount < MAX_CONCURRENT_PEER_READS) {
    peer.routedReadCount += 1;
    return Promise.resolve();
  }
  return new Promise<void>((resolve) => {
    peer.routedReadWaiters.push(resolve);
  });
}

function releaseRoutedReadSlot(peer: BrainPeerState): void {
  // The slot goes straight to the oldest waiting read, so queued reads keep
  // their order (same as the project host's releasePeerReadSlot).
  const next = peer.routedReadWaiters.shift();
  if (next) {
    next();
    return;
  }
  peer.routedReadCount = Math.max(0, peer.routedReadCount - 1);
}

/**
 * `canManageSyncHost` authorizes two different peers: a desktop runtime-host
 * pairing record and the narrower phone/browser recovery grant. Read the
 * surface from the stored device type instead of assuming the phone, and send
 * an unrecognized type to the neutral `api` bucket — an unattributed repair is
 * worth more than one filed under a surface the user never touched.
 */
export function recoveryAnalyticsSurface(
  peerDeviceType: string | null | undefined,
): AdeUsageClientSurface {
  switch (peerDeviceType) {
    case "phone":
      return "mobile";
    case "browser":
      return "web";
    case "desktop":
      return "desktop";
    default:
      return "api";
  }
}

function canManageSyncHost(peer: BrainPeerState): boolean {
  return peer.authKind === "paired"
    && (isRuntimeHostPairingRecord(peer.pairingRecord)
      || isSyncHostRecoveryPairingRecord(peer.pairingRecord));
}

/**
 * Exported so the credential store's migration-exclusion list can be asserted
 * against the real key instead of a bare literal: this token is read by the
 * brain straight from the shared file store, and a silent rename would move it
 * into the Electron-only safeStorage file.
 */
export const BOOTSTRAP_TOKEN_KEY = "sync.bootstrapToken.v1";
const BRAIN_SYNC_AUTH_TIMEOUT_MS = 15_000;
const brainPeerCompressionBySocket = new WeakMap<WebSocket, SyncApplicationCompressionCodec>();
// Peers that declared `chunkedEnvelopes` get oversized envelopes split, like
// the project host does, so a large roster snapshot never exceeds the phone's
// ~1 MiB websocket receive limit.
const brainPeerChunkedSockets = new WeakSet<WebSocket>();

function ensureSecretFile(filePath: string, bytes: number): string {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  if (!fs.existsSync(filePath)) {
    fs.writeFileSync(filePath, `${randomBytes(bytes).toString("hex")}\n`, {
      encoding: "utf8",
      mode: 0o600,
    });
  }
  try {
    fs.chmodSync(filePath, 0o600);
  } catch {
    // ignore chmod failures on platforms that do not support it
  }
  return fs.readFileSync(filePath, "utf8").trim();
}

function readLegacySecretFile(filePath: string | null | undefined): string | null {
  if (!filePath) return null;
  try {
    const value = fs.readFileSync(filePath, "utf8").trim();
    return value.length > 0 ? value : null;
  } catch {
    return null;
  }
}

function ensureCredentialSecret(
  store: SyncCredentialStore,
  key: string,
  bytes: number,
  legacyPath?: string | null,
): string {
  const existing = store.getSync(key)?.trim();
  if (existing) return existing;
  const next = readLegacySecretFile(legacyPath) ?? randomBytes(bytes).toString("hex");
  store.setSync(key, next);
  return next;
}

function safeStringEquals(expected: string, actual: string): boolean {
  const expectedBuffer = Buffer.from(expected, "utf8");
  const actualBuffer = Buffer.from(actual, "utf8");
  if (expectedBuffer.length !== actualBuffer.length) {
    timingSafeEqual(expectedBuffer, Buffer.alloc(expectedBuffer.length));
    return false;
  }
  return timingSafeEqual(expectedBuffer, actualBuffer);
}

function optionalString(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function isPeerBackpressured(ws: WebSocket): boolean {
  return ws.bufferedAmount >= PEER_BACKPRESSURE_BYTES;
}

function send(
  ws: WebSocket,
  type: SyncEnvelope["type"],
  payload: unknown,
  requestId?: string | null,
): boolean {
  if (ws.readyState !== WS_OPEN) return false;
  try {
    const transportCompresses = shouldSkipApplicationCompression(ws.extensions);
    const compressionCodec = transportCompresses ? "none" : (brainPeerCompressionBySocket.get(ws) ?? null);
    for (const frame of encodeSyncEnvelopeFrames({
      type,
      requestId,
      payload,
      compressionThresholdBytes: compressionCodec && compressionCodec !== "none"
        ? SYNC_APPLICATION_COMPRESSION_THRESHOLD_BYTES
        : DEFAULT_SYNC_COMPRESSION_THRESHOLD_BYTES,
      compressionCodec: compressionCodec ?? "gzip",
      maxFrameBytes: brainPeerChunkedSockets.has(ws) ? DEFAULT_SYNC_MAX_FRAME_BYTES : null,
    })) {
      ws.send(frame);
    }
    return true;
  } catch {
    return false;
  }
}

function sendProjectCatalog(
  ws: WebSocket,
  catalog: SyncProjectCatalogPayload,
  requestId?: string | null,
): void {
  for (const message of buildSyncProjectCatalogMessages({
    projectCatalog: catalog,
    requestId,
    compressionThresholdBytes: DEFAULT_SYNC_COMPRESSION_THRESHOLD_BYTES,
  })) {
    send(ws, message.type, message.payload, message.requestId);
  }
}

function projectActionsEnabled(provider: SyncProjectCatalogProvider): boolean {
  return Boolean(
    provider.browseDirectories
      && provider.getDefaultParentDir
      && provider.openProject
      && provider.createProject
      && provider.cloneProject
      && provider.listMyGitHubRepos,
  );
}

async function projectCatalog(provider: SyncProjectCatalogProvider, logger: Logger): Promise<SyncProjectCatalogPayload> {
  try {
    return await provider.listProjects();
  } catch (error) {
    logger.warn("sync_brain.project_catalog_failed", {
      error: error instanceof Error ? error.message : String(error),
    });
    return { projects: [] };
  }
}

function personalChatCommandDescriptors(
  scope: BrainProjectActionsSyncHandlerArgs["personalChatScope"],
): SyncRemoteCommandDescriptor[] {
  if (!scope) return [];
  const descriptors = scope.capabilities().actions.map((action) => ({
    action: `personalChats.${action}`,
    scope: "runtime" as const,
    policy: {
      viewerAllowed: true,
      queueable: isPersonalChatActionQueueable(action),
    },
  }));
  descriptors.push({
    action: "personalChats.streamEvents",
    scope: "runtime",
    policy: { viewerAllowed: true, queueable: false },
  });
  return descriptors;
}

export function createBrainProjectActionsSyncHandler(
  args: BrainProjectActionsSyncHandlerArgs,
): SharedSyncListenerConnectionHandler {
  const bootstrapToken = ensureCredentialSecret(
    args.bootstrapCredentialStore,
    args.bootstrapTokenKey ?? BOOTSTRAP_TOKEN_KEY,
    24,
    args.legacyBootstrapTokenPath,
  );
  // Shared with the brain's RPC surface, so `ade brain pin generate` and the
  // desktop's `ade.sync.setPin` mutate the SAME store this ingress path
  // verifies against — `createSyncPinStore` only shows a plaintext code the
  // instance itself set.
  const { pinStore, pairingStore, securityStore } =
    resolveBrainMachineSyncStores(args.secretsDir);
  const dpopNonceCache = createSyncDpopNonceCache();
  const pairedDeviceRejectionLimiter = createPairedDeviceRejectionLimiter();
  // One in-flight account-hello commit per device, so two routes arriving
  // together cannot both write a pairing record for it.
  const accountHelloCommitLocks = new Map<string, Promise<unknown>>();
  const withAccountHelloCommitLock = async <T>(
    deviceId: string,
    run: () => Promise<T>,
  ): Promise<T> => {
    const previous = accountHelloCommitLocks.get(deviceId) ?? Promise.resolve();
    const next = previous.catch(() => {}).then(run);
    // Stored settled-only so one rejected commit cannot reject every later
    // waiter chained behind it.
    const guarded = next.catch(() => {});
    accountHelloCommitLocks.set(deviceId, guarded);
    try {
      return await next;
    } finally {
      if (accountHelloCommitLocks.get(deviceId) === guarded) {
        accountHelloCommitLocks.delete(deviceId);
      }
    }
  };
  const accountSecretsDir = args.secretsDir;
  const accountAuthService = args.accountAuthService ?? getSharedAccountAuthService({
    secretsDir: accountSecretsDir,
    projectRoots: () => [],
    logger: args.logger,
  });
  const getAccountAttestationConfig = args.getAccountAttestationConfig ?? (() =>
    getSharedAccountAttestationConfig({ secretsDir: accountSecretsDir }));
  const verifyAccountAttestation = args.verifyAccountAttestation
    ?? verifyClerkAccountAttestation;
  let accountAuthorizationUserId: string | null = null;
  let accountAuthorizationGeneration = 0;
  let accountAuthorizationInitialized = false;
  let accountAuthorizationContinuityUserId: string | null = null;
  let accountAuthorizationContinuityUntilMs = 0;
  let accountAuthorizationRetainedOwnerId: string | null = null;
  /**
   * Ownership, not usability. `signedIn` answers "can this machine call the
   * account API right now"; this answers "is this still the same person's
   * machine". They differ for everything except a deliberate sign-out: an
   * expired grant or an unreadable credential store is an accident, and
   * reading one as a sign-out is what made `applyExplicitAccountUserId(null)`
   * delete every account-owned pairing on the box over a token problem. Only a
   * genuine `signed_out` — or a different user signing in — drops ownership.
   * Anything that needs a live token still gates on `signedIn` via
   * `getAccountLeaseUserId`'s token round trip.
   *
   * `ownerUnknown` covers the case retention alone cannot: a brain that BOOTS
   * with a locked keychain has never seen an owner to retain, so it knows
   * nothing rather than knowing the machine is signed out. Applying null there
   * would delete every account-owned pairing on the box because a credential
   * store was briefly unreadable.
   */
  const readExplicitAccountStatus = (): {
    userId: string | null;
    expiresAtMs: number | null;
    retained: boolean;
    ownerUnknown: boolean;
  } => {
    const status = accountAuthService.getStatus();
    const userId = status.signedIn ? status.userId?.trim() || null : null;
    const expiresAtMs = status.expiresAt ? Date.parse(status.expiresAt) : Number.NaN;
    if (userId) {
      accountAuthorizationRetainedOwnerId = userId;
      return {
        userId,
        expiresAtMs: Number.isFinite(expiresAtMs) ? expiresAtMs : null,
        retained: false,
        ownerUnknown: false,
      };
    }
    const sessionState = status.sessionState;
    if (sessionState === "expired" || sessionState === "unreadable") {
      return {
        userId: accountAuthorizationRetainedOwnerId,
        expiresAtMs: null,
        retained: accountAuthorizationRetainedOwnerId != null,
        ownerUnknown: accountAuthorizationRetainedOwnerId == null,
      };
    }
    accountAuthorizationRetainedOwnerId = null;
    return { userId: null, expiresAtMs: null, retained: false, ownerUnknown: false };
  };
  // Share periodic account-lease checks across sockets within one poll window
  // so N connected peers do not invoke `getAccessToken()` N times per beat.
  // Keyed on `accountAuthorizationGeneration` so a freshly authorized peer
  // account can never read a stale lease from before the account change.
  let cachedPeriodicLease: {
    atMs: number;
    generation: number;
    value: { userId: string | null; ownerUnknown: boolean };
  } | null = null;
  let periodicLeaseInFlight: {
    generation: number;
    promise: Promise<{ userId: string | null; ownerUnknown: boolean }>;
  } | null = null;
  const applyExplicitAccountUserId = (userId: string | null): void => {
    if (accountAuthorizationInitialized && accountAuthorizationUserId === userId) return;
    accountAuthorizationInitialized = true;
    accountAuthorizationUserId = userId;
    accountAuthorizationGeneration += 1;
    accountAuthorizationContinuityUserId = null;
    accountAuthorizationContinuityUntilMs = 0;
    cachedPeriodicLease = null;
    periodicLeaseInFlight = null;
    pairingStore.revokeAccountOwnedExcept(userId);
  };
  /**
   * Apply a lease read, unless the read said nothing. No information is not a
   * sign-out — only a real `signed_out` state revokes account-owned trust.
   */
  const applyExplicitAccountUserIdFromStatus = (
    status: { userId: string | null; ownerUnknown: boolean },
  ): void => {
    if (status.ownerUnknown) return;
    applyExplicitAccountUserId(status.userId);
  };
  const seedAccountContinuity = (userId: string, expiresAtMs: number | null): void => {
    const nowMs = Date.now();
    const localExpiry = expiresAtMs != null && expiresAtMs > nowMs
      ? expiresAtMs
      : nowMs + ACCOUNT_AUTH_TRANSIENT_IDENTITY_GRACE_MS;
    accountAuthorizationContinuityUserId = userId;
    accountAuthorizationContinuityUntilMs = Math.min(
      localExpiry,
      nowMs + ACCOUNT_AUTH_TRANSIENT_IDENTITY_GRACE_MS,
    );
  };
  /**
   * The verdict travels WITH the answer rather than in a shared flag: two
   * concurrent callers each await inside this function, and a module-level
   * "ownership is unknown" bit would be read by one caller after the other
   * caller's read overwrote it. `ownerUnknown` here is the verdict of the last
   * status read this call made, and nobody else's.
   */
  const getAccountLeaseUserId = async (): Promise<{
    userId: string | null;
    ownerUnknown: boolean;
  }> => {
    const initialStatus = readExplicitAccountStatus();
    const ownerUserId = initialStatus.userId;
    applyExplicitAccountUserIdFromStatus(initialStatus);
    if (!ownerUserId) return { userId: null, ownerUnknown: initialStatus.ownerUnknown };
    // Retained ownership has no live token to prove with, and asking for one
    // would only churn a grant this machine already knows is dead. The identity
    // is unchanged, so already-paired devices keep connecting.
    if (initialStatus.retained) {
      return { userId: ownerUserId, ownerUnknown: initialStatus.ownerUnknown };
    }
    if (accountAuthorizationContinuityUserId !== ownerUserId) {
      seedAccountContinuity(ownerUserId, initialStatus.expiresAtMs);
    }
    try {
      const hostToken = (await accountAuthService.getAccessToken()).trim();
      const refreshedStatus = readExplicitAccountStatus();
      const refreshedUserId = refreshedStatus.userId;
      if (refreshedUserId !== accountAuthorizationUserId) applyExplicitAccountUserIdFromStatus(refreshedStatus);
      const ownerUnknown = refreshedStatus.ownerUnknown;
      // The token round trip can itself be what marks the session expired.
      // Re-read ownership so that lands as retained, not as a lost lease.
      if (refreshedStatus.retained && refreshedUserId === ownerUserId) {
        return { userId: ownerUserId, ownerUnknown };
      }
      if (!hostToken || refreshedUserId !== ownerUserId) return { userId: null, ownerUnknown };
      seedAccountContinuity(ownerUserId, refreshedStatus.expiresAtMs);
      return { userId: ownerUserId, ownerUnknown };
    } catch {
      const refreshedStatus = readExplicitAccountStatus();
      const refreshedUserId = refreshedStatus.userId;
      if (refreshedUserId !== accountAuthorizationUserId) applyExplicitAccountUserIdFromStatus(refreshedStatus);
      const ownerUnknown = refreshedStatus.ownerUnknown;
      if (refreshedStatus.retained && refreshedUserId === ownerUserId) {
        return { userId: ownerUserId, ownerUnknown };
      }
      return refreshedUserId === ownerUserId
        && accountAuthorizationContinuityUserId === ownerUserId
        && Date.now() <= accountAuthorizationContinuityUntilMs
        ? { userId: ownerUserId, ownerUnknown }
        : { userId: null, ownerUnknown };
    }
  };
  const captureAccountAuthorization = async (): Promise<{
    userId: string;
    generation: number;
  } | null> => {
    const { userId } = await getAccountLeaseUserId();
    return userId ? { userId, generation: accountAuthorizationGeneration } : null;
  };
  const verifyRelayAccountProof = async (
    token: string | null | undefined,
  ): Promise<VerifiedAccountAttestation | null> => {
    const before = await captureAccountAuthorization();
    const relayAccountToken = token?.trim() ?? "";
    if (!before || !relayAccountToken) return null;
    // A build that cannot verify accounts at all cannot verify a relay proof
    // either. Same answer this used to reach by way of a thrown
    // `configuration_error`, without pretending the config exists.
    const config = getAccountAttestationConfig();
    if (!config) return null;
    try {
      const attestation = await verifyAccountAttestation({
        token: relayAccountToken,
        expectedUserId: before.userId,
        config,
      });
      const after = await captureAccountAuthorization();
      if (
        !after
        || after.userId !== before.userId
        || after.generation !== before.generation
        || attestation.userId !== before.userId
      ) return null;
      return attestation;
    } catch {
      return null;
    }
  };
  const localDeviceId = readOrCreateLocalDeviceId(args.localDeviceIdPath);
  const localSiteId = ensureSecretFile(args.localSiteIdPath, 16);
  // This fallback has no host-side heartbeat timeout; the value is advertised
  // to clients. A 5s default made an otherwise idle Relay tunnel wake its DO
  // for a ping/pong cycle twelve times per minute while no project host existed.
  const heartbeatIntervalMs = Math.max(5_000, Math.floor(args.heartbeatIntervalMs ?? 60_000));
  const pollIntervalMs = Math.max(100, Math.floor(args.pollIntervalMs ?? 1_500));
  const getPeriodicAccountLeaseUserId = async (): Promise<{
    userId: string | null;
    ownerUnknown: boolean;
  }> => {
    const nowMs = Date.now();
    const generation = accountAuthorizationGeneration;
    if (
      cachedPeriodicLease
      && cachedPeriodicLease.generation === generation
      && nowMs - cachedPeriodicLease.atMs < pollIntervalMs
    ) {
      return cachedPeriodicLease.value;
    }
    if (!periodicLeaseInFlight || periodicLeaseInFlight.generation !== generation) {
      const promise = getAccountLeaseUserId()
        .then((value) => {
          if (accountAuthorizationGeneration === generation) {
            cachedPeriodicLease = { atMs: Date.now(), generation, value };
          }
          return value;
        })
        .finally(() => {
          if (periodicLeaseInFlight?.promise === promise) {
            periodicLeaseInFlight = null;
          }
        });
      periodicLeaseInFlight = { generation, promise };
    }
    return await periodicLeaseInFlight.promise;
  };
  const authTimeoutMs = Math.max(1_000, Math.floor(args.authTimeoutMs ?? BRAIN_SYNC_AUTH_TIMEOUT_MS));
  const pairFailures = createPairFailureTracker();
  // Sealed account adoption, served exactly as the project host serves it.
  // A desktop adopting a machine whose directory entry carries a signing key
  // always opens with this challenge, on every route, so refusing it here
  // meant a computer with no project hosting sync (a fresh cloud box, or one
  // whose projects arrived after its brain started) could not be added from
  // another computer until its brain was restarted with a project.
  // Only malformed challenges feed this limiter, as on the project host.
  const adoptChallengeFailures = createPairFailureTracker();
  const machineIdentitySigningStore = args.machineIdentitySigningStore
    ?? createMachineIdentitySigningStore({
      filePath: path.join(args.secretsDir, MACHINE_IDENTITY_SIGNING_FILE_NAME),
      logger: args.logger,
    });
  const pairedChannelService = createSyncPairedChannelService<WebSocket>({
    logger: args.logger,
    getBufferedAmount: (ws) => ws.bufferedAmount,
    send: (ws, type, payload) => send(ws, type, payload),
  });

  const brainMetadata = (): SyncPeerMetadata => ({
    deviceId: localDeviceId,
    deviceName: resolveDeviceDisplayName(),
    platform: mapPlatform(process.platform),
    deviceType: "desktop",
    siteId: localSiteId,
    dbVersion: 0,
    ...(args.appVersion?.trim() ? { appVersion: args.appVersion.trim() } : {}),
    ...hostUpdateFacts(),
  });

  const sendActionResult = async <TPayload>(
    peer: BrainPeerState,
    requestId: string | null | undefined,
    resultType: "project_open_result" | "project_create_result" | "project_clone_result",
    unavailableMessage: string,
    payload: TPayload,
    action: ((payload: TPayload) => Promise<SyncMobileProjectSummary>) | undefined,
    isCurrent: () => boolean,
  ): Promise<void> => {
    if (!action) {
      send(peer.ws, resultType, { ok: false, message: unavailableMessage }, requestId);
      return;
    }
    try {
      const project = await action(payload);
      if (!isCurrent()) return;
      send(peer.ws, resultType, { ok: true, project }, requestId);
      const catalog = await projectCatalog(args.projectCatalogProvider, args.logger);
      if (!isCurrent()) return;
      sendProjectCatalog(peer.ws, catalog);
    } catch (error) {
      if (!isCurrent()) return;
      send(peer.ws, resultType, {
        ok: false,
        message: error instanceof Error ? error.message : String(error),
      }, requestId);
    }
  };

  // --- Roster, file-backed chats and routed commands -------------------------
  //
  // Parity with the project sync host for a phone's roster socket: the same
  // roster fan-out, the same transcript readers and response shapes, and the
  // same command policy gate. What this ingress does NOT have is a project
  // runtime of its own, so every project chat is served from its transcript
  // file (as a project host serves a cross-project chat), and every project
  // command is routed to its project's scope.

  const peers = new Set<BrainPeerState>();
  // DAEX Scouts: a scout's change goes to every authenticated peer (no lane
  // share guest lands on this ingress). Heard while a peer is authenticated:
  // subscribed at the first, stopped when the last one closes.
  let stopBotsEvents: (() => void) | null = null;
  const ensureBotsEvents = (): void => {
    if (stopBotsEvents) return;
    const host = args.bots?.() ?? null;
    if (!host?.subscribe) return;
    stopBotsEvents = host.subscribe((event) => {
      for (const peer of peers) {
        if (peer.authenticated) send(peer.ws, BOTS_EVENT_ENVELOPE, event);
      }
    });
  };
  const releaseBotsEvents = (): void => {
    if (!stopBotsEvents || [...peers].some((peer) => peer.authenticated)) return;
    stopBotsEvents();
    stopBotsEvents = null;
  };
  /**
   * Wiped device ids this brain heard of, newest last. An account hello that
   * was mid-flight when its pairing was dropped would pair it again; the
   * hello's last step checks here. Bounded like the server's list (50).
   */
  const droppedDeviceIds = new Set<string>();
  args.subscribeDroppedDevices?.((deviceId) => {
    droppedDeviceIds.delete(deviceId);
    droppedDeviceIds.add(deviceId);
    if (droppedDeviceIds.size > MAX_DROPPED_DEVICE_IDS) {
      const oldest = droppedDeviceIds.values().next().value;
      if (oldest !== undefined) droppedDeviceIds.delete(oldest);
    }
    for (const peer of peers) {
      if (!peer.authenticated || peer.metadata?.deviceId !== deviceId) continue;
      args.logger.warn("sync_brain.dropped_device_closed", { peerDeviceId: deviceId });
      pairedChannelService.closePeer(peer.ws, "Pairing revoked.", true);
      peer.authenticated = false;
      closeSocketQuietly(peer.ws, 4003, "Pairing revoked");
    }
  });
  const rosterFanout = createSyncRosterFanout<BrainPeerState>({
    provider: args.rosterProvider,
    subscribers: () => [...peers].filter((peer) =>
      peer.rosterSubscribed && peer.authenticated && peer.ws.readyState === WS_OPEN),
    // Same drop rule as the project host: a backpressured socket skips this
    // push and the fan-out re-snapshots it on the next flush.
    send: (peer, type, payload, requestId) =>
      !isPeerBackpressured(peer.ws) && send(peer.ws, type, payload, requestId),
    isDisposed: () => false,
    logger: args.logger,
    buildFailedLogEvent: "sync_brain.roster_build_failed",
    resumeIdentity: (peer) => rosterResumeIdentity(peer.authenticated, peer.metadata),
    acceptsChatPatches: (peer) => peer.metadata?.capabilities?.includes(SYNC_ROSTER_CHAT_DELTA_CAPABILITY) === true,
    acceptsPrioritySnapshot: (peer) =>
      peer.metadata?.capabilities?.includes(SYNC_ROSTER_PRIORITY_SNAPSHOT_CAPABILITY) === true,
    acceptsChatPages: (peer) =>
      peer.metadata?.capabilities?.includes(SYNC_ROSTER_CHAT_PAGES_CAPABILITY) === true,
  });
  const chatSubscriptions = createBrainChatSubscriptions({
    logger: args.logger,
    personalChatScope: args.personalChatScope,
    foreignChatProvider: args.foreignChatProvider,
    send,
    isPeerBackpressured,
  });
  // A project socket (a browser's or the phone's) is served here only until a
  // project host attaches; closing it then makes the client reconnect onto
  // that host. On a machine with no host yet (a new cloud machine) it otherwise
  // kept this ingress's reduced hello (no lanes, no files) until a reload. A
  // roster socket, and a desktop window's or another brain's runtime-only
  // connection, are this ingress's for good: closing one would drop its calls.
  const waitsForProjectHost = (metadata: SyncPeerMetadata | null | undefined): boolean =>
    metadata != null
    && !isRosterSyncPeer(metadata)
    && !(metadata.capabilities ?? []).includes(SYNC_RUNTIME_ONLY_CAPABILITY);
  const handOverToProjectHost = (peer: BrainPeerState): void => {
    try {
      peer.ws.close(1012, "This machine's project host is ready");
    } catch {
      // The socket is already going away.
    }
  };
  args.onProjectHostAttached?.(() => {
    for (const peer of [...peers]) {
      // Before its hello is answered a close would fail the connection (and
      // an account pairing) outright; the answer checks for the host instead.
      if (!peer.helloAnswered || !waitsForProjectHost(peer.metadata) || peer.ws.readyState !== WS_OPEN) continue;
      // The switch answer decides: the client reconnects after a successful
      // one, and a failed one hands the socket over then.
      if (peer.projectSwitchInFlight) continue;
      args.logger.info("sync_brain.project_socket_handed_to_host", {
        peerDeviceId: peer.metadata?.deviceId ?? null,
      });
      handOverToProjectHost(peer);
    }
  });
  // Terminals of every open project, routed by the project each envelope names.
  const terminalStreams = createSyncTerminalStreams<BrainPeerState>({
    logger: args.logger,
    peers: () => peers,
    isPeerReceiving: (peer) => peer.authenticated && peer.ws.readyState === WS_OPEN,
    isPeerSocketOpen: (peer) => peer.ws.readyState === WS_OPEN,
    isPeerLifecycleCurrent: (peer, generation) =>
      peers.has(peer) && peer.lifecycleGeneration === generation && peer.ws.readyState === WS_OPEN,
    isPeerConnected: (peer) => peers.has(peer) && peer.authenticated,
    isPeerBackpressured: (peer) => isPeerBackpressured(peer.ws),
    sendRequired: (peer, type, payload, requestId) => {
      if (peer.ws.readyState !== WS_OPEN) return false;
      // Same limit as the project host: a peer that does not drain is closed.
      if (peer.ws.bufferedAmount >= REQUIRED_SEND_MAX_BUFFERED_BYTES) {
        args.logger.warn("sync_brain.required_send_backpressured", {
          type,
          requestId: requestId ?? null,
          bufferedAmount: peer.ws.bufferedAmount,
        });
        closeSocketQuietly(peer.ws, 1013, "Required sync response backpressured");
        return false;
      }
      return send(peer.ws, type, payload, requestId);
    },
    send: (peer, type, payload) => {
      send(peer.ws, type, payload);
    },
    peerDeviceId: (peer) => optionalString(peer.metadata?.deviceId),
    closePeer: (peer, code, reason) => closeSocketQuietly(peer.ws, code, reason),
    hostedBackend: null,
    ...(args.terminalProjects ? { resolveProject: args.terminalProjects } : {}),
    dedupeLedger: args.terminalInputDedupeLedger ?? createTerminalInputDedupeLedger(),
    logPrefix: "sync_brain",
  });
  // This ingress has a terminal resolver only when it was given one.
  const terminalCapable = Boolean(args.terminalProjects);
  /** The project a `terminal_*` envelope names, or null when this ingress has no resolver. */
  const terminalTargetFor = (envelope: ReturnType<typeof parseSyncEnvelope>): SyncTerminalTarget | null =>
    terminalCapable ? syncTerminalProjectTarget(envelope) : null;
  /** As on the project host (`syncHostService.ts`): a keystroke refused while a DAEX Cloud computer goes to sleep. */
  const terminalInputFrozen = (peer: BrainPeerState, envelope: ReturnType<typeof parseSyncEnvelope>): boolean => {
    const frozen = cloudFreezeRefusal();
    if (!frozen) return false;
    const answered = terminalStreams.refuseInput(peer, envelope, frozen.code ? "computer_sleeping" : "computer_deleting", frozen.message);
    args.logger.info("sync_brain.terminal_input_frozen", { answered });
    return true;
  };
  const routedCommands = createBrainRoutedCommandHandler<BrainPeerState>({
    router: args.projectCommandRouter,
    send,
    onRosterDirty: () => rosterFanout.markDirty(),
    // Beside the brain's other sync stores (pairings, pin).
    ledgerPath: path.join(args.secretsDir, "sync-brain-command-ledger.json"),
    logger: args.logger,
  });

  const handleAuthenticatedEnvelope = async (
    peer: BrainPeerState,
    envelope: ReturnType<typeof parseSyncEnvelope>,
    isCurrent: () => boolean,
  ): Promise<void> => {
    if (
      envelope.type === "chat_subscribe"
      || envelope.type === "chat_unsubscribe"
      || envelope.type === "chat_history"
      || envelope.type === "chat_tool_result"
    ) {
      // A scout's chat (`chatScope: "bot"`), readdressed to where its scout
      // lives here; served from that chat's transcript like any other project's.
      const payload = envelope.payload && typeof envelope.payload === "object" ? envelope.payload as Record<string, unknown> : null;
      if (isBotChatPayload(payload)) envelope = { ...envelope, payload: botChatPayload(args.bots?.() ?? null, payload) };
    }
    if (isPairedRuntimeEnvelopeType(envelope.type)) {
      await pairedChannelService.handleEnvelope(
        peer.ws,
        envelope.type,
        envelope.payload,
        peer.authKind === "paired",
        // Runtime RPC channel + port-forward are desktop-runtime-host only.
        peer.authKind === "paired" && isRuntimeHostPairingRecord(peer.pairingRecord),
        // Paired auth looked the record up by this id and verified its secret.
        peer.authKind === "paired"
          ? { peerDeviceId: peer.metadata?.deviceId ?? null, peerDeviceName: peer.pairingRecord?.peerName ?? null }
          : { peerDeviceId: null },
      );
      return;
    }
    switch (envelope.type) {
      case "project_catalog_request": {
        const catalog = await projectCatalog(args.projectCatalogProvider, args.logger);
        if (!isCurrent()) return;
        sendProjectCatalog(peer.ws, catalog, envelope.requestId);
        break;
      }
      case "project_switch_request": {
        let result = null as Awaited<ReturnType<SyncProjectCatalogProvider["prepareProjectConnection"]>> | null;
        let completionAttempted = false;
        let resultSent = false;
        peer.projectSwitchInFlight = true;
        try {
          result = await args.projectCatalogProvider.prepareProjectConnection(
            (envelope.payload ?? {}) as SyncProjectSwitchRequestPayload,
          );
          if (!isCurrent()) return;
          send(peer.ws, "project_switch_result", result, envelope.requestId);
          resultSent = true;
          completionAttempted = true;
          await args.projectCatalogProvider.completeProjectConnection?.(
            (envelope.payload ?? {}) as SyncProjectSwitchRequestPayload,
            result,
          );
          if (!isCurrent()) return;
        } catch (error) {
          if (!isCurrent()) return;
          args.logger.warn("sync_brain.project_switch_failed", {
            message: error instanceof Error ? error.message : String(error),
          });
          if (result && !completionAttempted) {
            try {
              await args.projectCatalogProvider.completeProjectConnection?.(
                (envelope.payload ?? {}) as SyncProjectSwitchRequestPayload,
                result,
              );
              if (!isCurrent()) return;
            } catch {
              // Best effort; the peer will retry selection if handoff fails.
            }
          }
          if (!resultSent) {
            send(peer.ws, "project_switch_result", {
              ok: false,
              message: error instanceof Error ? error.message : String(error),
            }, envelope.requestId);
          }
        } finally {
          peer.projectSwitchInFlight = false;
          // A host that attached during a switch that did not succeed still
          // gets this socket; after a successful switch the client reconnects.
          if (
            result?.ok !== true
            && peer.helloAnswered
            && waitsForProjectHost(peer.metadata)
            && peer.ws.readyState === WS_OPEN
            && args.projectHostAttached?.()
          ) {
            args.logger.info("sync_brain.project_socket_handed_to_host", {
              peerDeviceId: peer.metadata?.deviceId ?? null,
            });
            handOverToProjectHost(peer);
          }
        }
        break;
      }
      case "project_forget_request": {
        if (!args.projectCatalogProvider.forgetProject) {
          send(peer.ws, "project_forget_result", {
            ok: false,
            message: "Removing projects is not available from this machine.",
          } satisfies SyncProjectForgetResultPayload, envelope.requestId);
          break;
        }
        try {
          const result = await args.projectCatalogProvider.forgetProject(
            (envelope.payload ?? {}) as SyncProjectForgetRequestPayload,
          );
          if (!isCurrent()) return;
          send(peer.ws, "project_forget_result", result, envelope.requestId);
          if (result.ok) {
            const catalog = await projectCatalog(args.projectCatalogProvider, args.logger);
            if (!isCurrent()) return;
            sendProjectCatalog(peer.ws, catalog);
          }
        } catch (error) {
          if (!isCurrent()) return;
          send(peer.ws, "project_forget_result", {
            ok: false,
            message: error instanceof Error ? error.message : String(error),
          } satisfies SyncProjectForgetResultPayload, envelope.requestId);
        }
        break;
      }
      case "project_set_icon_request": {
        if (!args.projectCatalogProvider.setProjectIcon) {
          send(peer.ws, "project_set_icon_result", {
            ok: false,
            message: "Changing project icons is not available from this machine.",
          } satisfies SyncProjectSetIconResultPayload, envelope.requestId);
          break;
        }
        try {
          const result = await args.projectCatalogProvider.setProjectIcon(
            (envelope.payload ?? {}) as SyncProjectSetIconRequestPayload,
          );
          if (!isCurrent()) return;
          send(peer.ws, "project_set_icon_result", result, envelope.requestId);
          if (result.ok) {
            const catalog = await projectCatalog(args.projectCatalogProvider, args.logger);
            if (!isCurrent()) return;
            sendProjectCatalog(peer.ws, catalog);
          }
        } catch (error) {
          if (!isCurrent()) return;
          send(peer.ws, "project_set_icon_result", {
            ok: false,
            message: error instanceof Error ? error.message : String(error),
          } satisfies SyncProjectSetIconResultPayload, envelope.requestId);
        }
        break;
      }
      case "project_browse_request": {
        try {
          const result = await args.projectCatalogProvider.browseDirectories?.(
            (envelope.payload ?? {}) as ProjectBrowseInput,
          );
          if (!isCurrent()) return;
          send(peer.ws, "project_browse_result", result
            ? { ok: true, result }
            : { ok: false, message: "Project browsing is not available from this machine." }, envelope.requestId);
        } catch (error) {
          if (!isCurrent()) return;
          send(peer.ws, "project_browse_result", {
            ok: false,
            message: error instanceof Error ? error.message : String(error),
          }, envelope.requestId);
        }
        break;
      }
      case "project_default_parent_dir_request": {
        try {
          const parentDir = await args.projectCatalogProvider.getDefaultParentDir?.();
          if (!isCurrent()) return;
          send(peer.ws, "project_default_parent_dir", parentDir
            ? { ok: true, parentDir }
            : { ok: false, message: "Default project directory is not available from this machine." }, envelope.requestId);
        } catch (error) {
          if (!isCurrent()) return;
          send(peer.ws, "project_default_parent_dir", {
            ok: false,
            message: error instanceof Error ? error.message : String(error),
          }, envelope.requestId);
        }
        break;
      }
      case "project_open_request": {
        await sendActionResult(
          peer,
          envelope.requestId,
          "project_open_result",
          "Opening projects is not available from this machine.",
          (envelope.payload ?? {}) as SyncProjectOpenRequestPayload,
          args.projectCatalogProvider.openProject,
          isCurrent,
        );
        break;
      }
      case "project_create_request": {
        await sendActionResult(
          peer,
          envelope.requestId,
          "project_create_result",
          "Creating projects is not available from this machine.",
          (envelope.payload ?? {}) as CreateProjectInput,
          args.projectCatalogProvider.createProject,
          isCurrent,
        );
        break;
      }
      case "project_clone_request": {
        await sendActionResult(
          peer,
          envelope.requestId,
          "project_clone_result",
          "Cloning projects is not available from this machine.",
          (envelope.payload ?? {}) as CloneProjectInput,
          args.projectCatalogProvider.cloneProject,
          isCurrent,
        );
        break;
      }
      case "project_list_my_github_repos_request": {
        try {
          const result = await args.projectCatalogProvider.listMyGitHubRepos?.(
            (envelope.payload ?? {}) as ListMyGitHubReposInput,
          );
          if (!isCurrent()) return;
          send(peer.ws, "project_list_my_github_repos_result", result
            ? { ok: true, result }
            : { ok: false, message: "GitHub repository listing is not available from this machine." }, envelope.requestId);
        } catch (error) {
          if (!isCurrent()) return;
          send(peer.ws, "project_list_my_github_repos_result", {
            ok: false,
            message: error instanceof Error ? error.message : String(error),
          }, envelope.requestId);
        }
        break;
      }
      case "chat_subscribe": {
        await chatSubscriptions.subscribe(
          peer,
          envelope.requestId,
          envelope.payload as SyncChatSubscribePayload | null,
          isCurrent,
        );
        break;
      }
      case "chat_history": {
        await chatSubscriptions.history(
          peer,
          envelope.requestId,
          envelope.payload as SyncChatHistoryRequestPayload | null,
          isCurrent,
        );
        break;
      }
      case "chat_tool_result": {
        await chatSubscriptions.toolResult(
          peer,
          envelope.requestId,
          envelope.payload as SyncChatToolResultRequestPayload | null,
          isCurrent,
        );
        break;
      }
      case "chat_unsubscribe": {
        chatSubscriptions.unsubscribe(peer, envelope.payload as SyncChatUnsubscribePayload | null);
        break;
      }
      case "roster_subscribe": {
        await rosterFanout.subscribe(
          peer,
          envelope.requestId,
          (envelope.payload as SyncRosterSubscribePayload | null)?.sinceSeq,
        );
        break;
      }
      case "roster_unsubscribe": {
        rosterFanout.unsubscribe(peer);
        break;
      }
      case "roster_chats_request": {
        if (!rosterFanout.enabled) break;
        send(peer.ws, "roster_chats", await rosterFanout.chatPage(envelope.payload), envelope.requestId);
        break;
      }
      case "heartbeat": {
        const payload = envelope.payload as { kind?: string; sentAt?: string } | null;
        if (payload?.kind === "ping") {
          send(peer.ws, "heartbeat", {
            kind: "pong",
            sentAt: payload.sentAt ?? nowIso(),
            dbVersion: 0,
          }, envelope.requestId);
        }
        break;
      }
      case "command": {
        // No project sync host owns this peer (it is parked on the brain-level
        // ingress — e.g. the host is restarting or was blocked by a conflicting
        // sync listener). Silently dropping the command leaves the phone
        // staring at a 30s timeout and a vague "took too long" banner for
        // EVERY surface; answer immediately with a self-describing failure so
        // the app can show what actually happened and retry.
        const payload = envelope.payload as SyncCommandPayload | null;
        const commandId = typeof payload?.commandId === "string" && payload.commandId
          ? payload.commandId
          : envelope.requestId ?? "";
        const action = typeof payload?.action === "string" ? payload.action : "";
        const commandArgs = payload?.args ?? {};
        // The answers every command handled here gives: a refusal, or an
        // acceptance followed by the result or the failure.
        const rejectCommand = (code: string, message: string): void => {
          send(peer.ws, "command_ack", { commandId, accepted: false, status: "rejected", message }, envelope.requestId);
          send(peer.ws, "command_result", { commandId, ok: false, error: { code, message } }, envelope.requestId);
        };
        const acceptCommand = (): void => {
          send(peer.ws, "command_ack", {
            commandId,
            accepted: true,
            status: "accepted",
            message: `Executing ${action}.`,
          }, envelope.requestId);
        };
        const failCommand = (error: unknown): void => {
          send(peer.ws, "command_result", {
            commandId,
            ok: false,
            error: { code: "command_failed", message: error instanceof Error ? error.message : String(error) },
          }, envelope.requestId);
        };
        const runAcceptedCommand = async (run: () => Promise<unknown>): Promise<void> => {
          acceptCommand();
          try {
            const result = await run();
            if (!isCurrent()) return;
            send(peer.ws, "command_result", { commandId, ok: true, result }, envelope.requestId);
          } catch (error) {
            args.logger.warn("sync_brain.command_failed", {
              action,
              commandId,
              errorType: error instanceof Error ? error.name : typeof error,
            });
            if (!isCurrent()) return;
            failCommand(error);
          }
        };
        if (action === SYNC_HOST_DIAGNOSE_ACTION || action === SYNC_HOST_RECOVER_ACTION) {
          const authorized = canManageSyncHost(peer);
          if (action === SYNC_HOST_RECOVER_ACTION && !authorized) {
            const message = "This device is not authorized to manage this machine's runtime.";
            args.logger.warn("sync_brain.sync_host_recovery_forbidden", {
              peerDeviceId: peer.metadata?.deviceId ?? null,
              peerDeviceType: peer.pairingRecord?.peerDeviceType ?? null,
            });
            rejectCommand("forbidden_command", message);
            break;
          }
          acceptCommand();
          try {
            if (action === SYNC_HOST_DIAGNOSE_ACTION) {
              // An explicit diagnose request is the one caller that pays for
              // the full listener scan.
              const snapshot = redactSyncHostReadinessSnapshot(
                await diagnoseSyncHostReadinessAsync(),
                authorized,
              );
              if (!isCurrent()) return;
              send(peer.ws, "command_result", {
                commandId,
                ok: true,
                result: snapshot,
              }, envelope.requestId);
              break;
            }
            const recovery = await recoverSyncHostConnection({
              operationId: typeof commandArgs.operationId === "string"
                ? commandArgs.operationId
                : undefined,
            });
            if (!isCurrent()) return;
            // Ids and enum statuses only. `steps[].detail` can carry raw
            // failure text, so it is mapped away rather than logged.
            args.logger.info("sync_brain.sync_host_recovery_finished", {
              peerDeviceId: peer.metadata?.deviceId ?? null,
              commandId,
              operationId: recovery.operationId,
              ok: recovery.ok,
              status: recovery.status,
              state: recovery.snapshot.state,
              conflictReason: recovery.snapshot.conflict?.reason ?? null,
              steps: recovery.steps.map((step) => ({ id: step.id, status: step.status })),
            });
            send(peer.ws, "command_result", {
              commandId,
              ok: true,
              result: recovery,
            }, envelope.requestId);
            // After the answer, and never able to change it. The repair has
            // already stopped a process and may have restarted the brain; a
            // throwing analytics client reaching the catch below would report
            // `command_failed` for work that succeeded, and invite the client
            // to retry a destructive operation.
            //
            // `partial` is the restart handing off: the repair ran, but the
            // client has to reconnect to learn the result. That is a different
            // product answer from "one tap finished it".
            try {
              args.captureRecoveryAnalytics?.({
                outcome: recovery.ok
                  ? "success"
                  : recovery.status === "restarting" ? "partial" : "failed",
                surface: recoveryAnalyticsSurface(peer.pairingRecord?.peerDeviceType),
              });
            } catch (error) {
              args.logger.warn("sync_brain.sync_host_recovery_analytics_failed", {
                commandId,
                errorType: error instanceof Error ? error.name : typeof error,
              });
            }
          } catch (error) {
            if (!isCurrent()) return;
            args.logger.warn("sync_brain.sync_host_recovery_failed", {
              peerDeviceId: peer.metadata?.deviceId ?? null,
              commandId,
              action,
              errorType: error instanceof Error ? error.name : typeof error,
            });
            failCommand(error);
          }
          break;
        }
        // Machine-wide memory pressure, top memory users, and confirmed Close
        // (`machine_stats.*`), served with or without an attached project host.
        if (isMachineStatsRemoteCommandAction(action)) {
          const descriptor = machineStatsRemoteCommandDescriptors().find((entry) => entry.action === action) ?? null;
          const rejection = evaluateRemoteCommandPolicy({
            action,
            descriptor,
            peer: { pairingRecord: peer.authKind === "paired" ? peer.pairingRecord : null },
            requestedProjectId: null,
            hostProjectId: null,
          });
          if (rejection) {
            args.logger.warn("sync_brain.machine_stats_refused", {
              action,
              code: rejection.code,
              peerDeviceId: peer.metadata?.deviceId ?? null,
              peerDeviceType: peer.pairingRecord?.peerDeviceType ?? null,
            });
            rejectCommand(rejection.code, rejection.message);
            break;
          }
          if (action === "machine_stats.stopProcessGroup") {
            args.onRemoteUse?.({ action, args: commandArgs });
          }
          await runAcceptedCommand(() => runMachineStatsRemoteCommand(
            action,
            commandArgs as Record<string, unknown>,
            args.logger,
          ));
          break;
        }
        // This machine's "Update & restart", from a paired phone or browser:
        // the same run the desktop's runtime RPC starts. Machine-wide, so it
        // works with or without a project host.
        if (isMachineUpdateRemoteCommandAction(action)) {
          const descriptor = machineUpdateRemoteCommandDescriptors().find((entry) => entry.action === action) ?? null;
          const rejection = evaluateRemoteCommandPolicy({
            action,
            descriptor,
            peer: { pairingRecord: peer.authKind === "paired" ? peer.pairingRecord : null },
            requestedProjectId: null,
            hostProjectId: null,
          });
          if (rejection) {
            args.logger.warn("sync_brain.machine_update_refused", {
              action,
              code: rejection.code,
              peerDeviceId: peer.metadata?.deviceId ?? null,
              peerDeviceType: peer.pairingRecord?.peerDeviceType ?? null,
            });
            rejectCommand(rejection.code, rejection.message);
            break;
          }
          const runUpdate = runAcceptedCommand(() => runMachineUpdateRemoteCommand(
            action,
            commandArgs as Record<string, unknown>,
            peer.pairingRecord,
          ));
          // An update runs for minutes: off this socket's queue, so its
          // heartbeats and reads keep flowing while it downloads.
          if (action === MACHINE_UPDATE_AND_RESTART_ACTION) {
            void runUpdate.catch((error) => {
              args.logger.warn("sync_brain.machine_update_detached_failed", {
                action,
                commandId,
                errorType: error instanceof Error ? error.name : typeof error,
              });
            });
          } else {
            await runUpdate;
          }
          break;
        }
        if (isBotsSyncAction(action) && args.bots) {
          // DAEX Scouts: runtime-scoped, the same gate and handler the project
          // host runs. Who is the person's own device is the pairing record's word.
          const pairedPeer = { pairingRecord: peer.authKind === "paired" ? peer.pairingRecord : null };
          const rejection = evaluateRemoteCommandPolicy({
            action,
            descriptor: botsRemoteCommandDescriptors().find((entry) => entry.action === action) ?? null,
            peer: pairedPeer,
            requestedProjectId: null,
            hostProjectId: null,
          });
          if (rejection) {
            args.logger.warn("sync_brain.bots_command_refused", {
              action,
              code: rejection.code,
              peerDeviceId: peer.metadata?.deviceId ?? null,
              peerDeviceType: peer.pairingRecord?.peerDeviceType ?? null,
            });
            rejectCommand(rejection.code, rejection.message);
            break;
          }
          args.onRemoteUse?.({ action, args: commandArgs });
          const botsHost = args.bots;
          const controller = isInteractiveControllerPeer(pairedPeer);
          // A scout's screen streams through this socket, as the project host's sink does.
          const macDesktopStream = isBotScreenStreamAction(action)
            ? {
                connectionId: peer.screenConnectionId,
                sendRecord: (record: unknown) => send(peer.ws, "macDesktop.streamRecord", record),
                sendEnded: (ended: unknown) => {
                  send(peer.ws, "macDesktop.streamEnded", ended);
                },
                pendingBytes: () => peer.ws.bufferedAmount,
              }
            : undefined;
          await runAcceptedCommand(async () => await runBotsRemoteCommand(
            botsHost(),
            action,
            (commandArgs ?? {}) as Record<string, unknown>,
            { ...(controller ? { controller: true } : {}), ...(macDesktopStream ? { macDesktopStream } : {}) },
          ));
          break;
        }
        const descriptor = action.startsWith("personalChats.")
          ? personalChatCommandDescriptors(args.personalChatScope).find((entry) => entry.action === action)
          : undefined;
        const personalChatScope = args.personalChatScope;
        if (action.startsWith("personalChats.") && personalChatScope && descriptor) {
          // Noted before the door, as on the project host: during a DAEX Cloud computer's
          // idle-sleep look the use ends the freeze, so the turn goes ahead.
          args.onRemoteUse?.({ action, args: commandArgs });
          // From the idle sleep's ask on (or a delete), a turn or a terminal is refused before it
          // starts (`cloudDeleteFreeze.ts`); a sleep's code lets the phone queue the send.
          const frozen = isSyncMachineWork(action, commandArgs) ? cloudFreezeRefusal() : null;
          if (frozen) {
            rejectCommand(frozen.code ?? "command_failed", frozen.message);
            break;
          }
          await runAcceptedCommand(async () => action === "personalChats.streamEvents"
            ? await personalChatScope.streamEvents(commandArgs)
            : (await personalChatScope.call(action.slice("personalChats.".length), commandArgs)).result);
          break;
        }
        const envelopeProjectId = optionalString(envelope.projectId);
        if (routedCommands.wantsCommand(payload, envelopeProjectId)) {
          // Noted before the project's own door (`syncRemoteCommandService.ts`), as on the project host.
          args.onRemoteUse?.({ action, args: commandArgs });
          const routedPayload = payload ?? { commandId, action, args: commandArgs };
          const requestId = envelope.requestId;
          const runRouted = async (): Promise<void> => {
            if (!isCurrent()) return;
            await routedCommands.handle(peer, requestId, routedPayload, envelopeProjectId, isCurrent);
          };
          const logRoutedFailure = (error: unknown): void => {
            args.logger.warn("sync_brain.routed_command_failed", {
              action,
              peerDeviceId: peer.metadata?.deviceId ?? null,
              error: error instanceof Error ? error.message : String(error),
            });
          };
          // The project host's peer-queue rule (`scheduleEnvelope`): reads
          // overlap, a few at a time, behind the last write; a write waits for
          // all earlier work. One serial chain made a client's chat history
          // wait behind every startup read before it: one slow read (a Cursor
          // repository list) held a browser's chat link for 14 s.
          if (isConcurrentReadEnvelope(envelope)) {
            const read = peer.commandWriteBarrier
              .catch(() => {})
              .then(async () => {
                await acquireRoutedReadSlot(peer);
                try {
                  await runRouted();
                } finally {
                  releaseRoutedReadSlot(peer);
                }
              })
              .catch(logRoutedFailure);
            peer.commandChain = Promise.all([peer.commandChain, read]).then(() => {});
          } else {
            peer.commandChain = peer.commandChain
              .catch(() => {})
              .then(runRouted)
              .catch(logRoutedFailure);
            peer.commandWriteBarrier = peer.commandChain;
          }
          break;
        }
        args.logger.warn("sync_brain.command_without_project_host", {
          action: typeof payload?.action === "string" ? payload.action : null,
          peerDeviceId: peer.metadata?.deviceId ?? null,
        });
        send(peer.ws, "command_result", {
          commandId,
          ok: false,
          error: hostUnavailableErrorPayload(
            redactSyncHostReadinessSnapshot(
              // Every failing command lands here while the host is down. A
              // synchronous listener scan per command would wedge the brain,
              // and on Windows so would the lock owner's PowerShell probe.
              await diagnoseSyncHostReadinessAsync({ skipListenerScan: true }),
              canManageSyncHost(peer),
            ),
          ),
        }, envelope.requestId);
        break;
      }
      case "terminal_subscribe":
      case "terminal_unsubscribe":
      case "terminal_history":
      case "terminal_resize": {
        // No project of its own: an envelope that names no project is refused.
        const target = terminalTargetFor(envelope);
        if (!target) {
          args.logger.warn("sync_brain.terminal_envelope_without_project", {
            type: envelope.type,
            peerDeviceId: peer.metadata?.deviceId ?? null,
          });
          break;
        }
        await terminalStreams.handleEnvelope(peer, envelope, target, peer.lifecycleGeneration);
        break;
      }
      case "terminal_input": {
        args.onRemoteUse?.("terminal_input");
        if (terminalInputFrozen(peer, envelope)) break;
        // A null target answers a missing project with a `project_mismatch` ack.
        await terminalStreams.handleInput(peer, envelope, terminalTargetFor(envelope));
        break;
      }
      case "changeset_batch":
      case "changeset_ack":
        // No project DB here: nothing to apply and nothing ever sent to ack.
        // (A roster socket never replicates; a replica socket parked here is
        // served by the project host once one attaches.)
        args.logger.debug("sync_brain.changeset_ignored", {
          type: envelope.type,
          peerDeviceId: peer.metadata?.deviceId ?? null,
        });
        break;
      default:
        args.logger.warn("sync_brain.unsupported_envelope", {
          type: envelope.type,
          peerDeviceId: peer.metadata?.deviceId ?? null,
        });
        break;
    }
  };

  return ({ ws, remoteAddress, remotePort, transportOrigin, upgradeHello: upgradeHelloHeader }) => {
    const peer: BrainPeerState = {
      ws,
      screenConnectionId: randomBytes(16).toString("hex"),
      lifecycleGeneration: 0,
      authenticated: false,
      helloAnswered: false,
      projectSwitchInFlight: false,
      authKind: null,
      authTimeout: null,
      metadata: null,
      chatSubscriptions: new Map(),
      pairingRecord: null,
      relayAuthorization: null,
      messageQueue: Promise.resolve(),
      commandChain: Promise.resolve(),
      commandWriteBarrier: Promise.resolve(),
      routedReadCount: 0,
      routedReadWaiters: [],
      envelopeChunks: createSyncEnvelopeChunkAssembler(),
      adoptChallenge: null,
      subscribedSessionIds: new Set(),
      pendingTerminalSnapshots: new Map(),
      nextTerminalSnapshotGeneration: 0,
      terminalInputQueue: Promise.resolve(),
      pendingTerminalOwnershipChanges: 0,
      ...createSyncRosterPeerState(),
    };
    peers.add(peer);
    const isPeerCurrent = (generation: number): boolean =>
      peer.lifecycleGeneration === generation && peer.ws.readyState === WS_OPEN;
    const installRelayAuthorization = (initial: {
      ownerUserId: string;
      expiresAtMs: number;
      challenge: string;
    } | null): void => {
      peer.relayAuthorization?.dispose();
      peer.relayAuthorization = null;
      if (!initial || transportOrigin !== "relay-bridge") return;
      const lifecycle = createRelayAuthorizationLifecycle({
        capable: Boolean(
          peer.metadata?.capabilities?.includes(SYNC_RELAY_REAUTHORIZE_V1_CAPABILITY),
        ),
        deviceId: () => peer.metadata?.deviceId ?? null,
        pinnedPublicKey: () => peer.pairingRecord?.dpopPublicKey ?? null,
        captureHostAuthorization: captureAccountAuthorization,
        verifyAccountToken: async (token, expectedUserId) => {
          const config = getAccountAttestationConfig();
          if (!config) {
            throw new Error(`This machine cannot verify ${BRAND.NAME} accounts.`);
          }
          return await verifyAccountAttestation({ token, expectedUserId, config });
        },
        sendResult: (payload, requestId) => {
          send(peer.ws, "relay_reauthorize_result", payload, requestId);
        },
        close: (reason) => {
          args.logger.warn("sync_brain.relay_authorization_closed", {
            reason,
            peerDeviceId: peer.metadata?.deviceId ?? null,
            peerDeviceName: peer.metadata?.deviceName ?? null,
            remoteAddress: remoteAddress ?? null,
          });
          pairedChannelService.closePeer(peer.ws, reason, true);
          peer.authenticated = false;
          try {
            peer.ws.close(SYNC_RELAY_AUTHORIZATION_CLOSE_CODE, reason);
          } catch {
            // ignore close failures
          }
        },
        logger: args.logger,
      });
      lifecycle.initialize(initial);
      peer.relayAuthorization = lifecycle;
    };
    // Tails every chat this socket subscribed to (personal and project), and
    // re-checks the account owner on the same beat.
    let chatSubscriptionPumpRunning = false;
    const chatSubscriptionPump = setInterval(() => {
      if (!peer.authenticated || peer.ws.readyState !== WS_OPEN || chatSubscriptionPumpRunning) return;
      const lifecycleGeneration = peer.lifecycleGeneration;
      chatSubscriptionPumpRunning = true;
      void (async () => {
        const expectedOwner = optionalString(peer.pairingRecord?.accountOwnerUserId)
          ?? peer.relayAuthorization?.snapshot()?.ownerUserId
          ?? null;
        if (!expectedOwner && peer.chatSubscriptions.size === 0) return;
        if (expectedOwner) {
          const { userId: currentOwner, ownerUnknown } = await getPeriodicAccountLeaseUserId();
          if (!isPeerCurrent(lifecycleGeneration)) return;
          // Unknown ownership is not a mismatch — `null` there means "no
          // answer", not "nobody".
          if (currentOwner !== expectedOwner && !ownerUnknown) {
            pairingStore.revokeAccountOwnedExcept(currentOwner);
            peer.authenticated = false;
            peer.metadata = null;
            peer.authKind = null;
            peer.pairingRecord = null;
            peer.relayAuthorization?.dispose();
            peer.relayAuthorization = null;
            try {
              peer.ws.close(SYNC_RELAY_AUTHORIZATION_CLOSE_CODE, `${BRAND.NAME} account session changed`);
            } catch {
              // ignore close failures
            }
            return;
          }
        }
        if (peer.chatSubscriptions.size > 0) {
          await chatSubscriptions.pump(peer, () => isPeerCurrent(lifecycleGeneration));
        }
      })().finally(() => {
        chatSubscriptionPumpRunning = false;
      });
    }, pollIntervalMs);
    chatSubscriptionPump.unref?.();
    const clearAuthTimeout = (): void => {
      if (!peer.authTimeout) return;
      clearTimeout(peer.authTimeout);
      peer.authTimeout = null;
    };
    peer.authTimeout = setTimeout(() => {
      if (peer.authenticated || peer.ws.readyState !== WS_OPEN) return;
      args.logger.warn("sync_brain.auth_timeout", {
        remoteAddress: remoteAddress ?? null,
      });
      try {
        peer.ws.close(4003, "Authentication timed out");
      } catch {
        // ignore close failures
      }
    }, authTimeoutMs);
    peer.authTimeout.unref?.();
    // One queue for every envelope this socket sends: frames, and a hello
    // that came with the upgrade request (`X-ADE-Hello`), which goes first.
    const enqueueEnvelope = (envelope: ReturnType<typeof parseSyncEnvelope>, lifecycleGeneration: number): void => {
      const changesTerminalOwnership = envelope.type === "terminal_subscribe"
        || envelope.type === "terminal_unsubscribe";
      if (changesTerminalOwnership) peer.pendingTerminalOwnershipChanges += 1;
      peer.messageQueue = peer.messageQueue.catch(() => {}).then(async () => {
        if (!isPeerCurrent(lifecycleGeneration)) return;

        if (!peer.authenticated) {
          if (envelope.type === "pairing_request") {
            const payload = parsePairingRequestPayload(envelope.payload);
            if (!payload) {
              send(ws, "pairing_result", {
                ok: false,
                error: { code: "pairing_failed", message: "Invalid pairing request." },
              }, envelope.requestId);
              try {
                ws.close(4003, "Pairing failed");
              } catch {
                // ignore close failures
              }
              return;
            }
            if (
              transportOrigin === "relay-bridge"
              && !await verifyRelayAccountProof(payload.relayAccountToken)
            ) {
              if (!isPeerCurrent(lifecycleGeneration)) return;
              send(ws, "pairing_result", {
                ok: false,
                error: {
                  code: "relay_account_required",
                  message: `Sign in with the same ${BRAND.NAME} account on both machines.`,
                },
              }, envelope.requestId);
              try {
                ws.close(4003, "Account sign-in required");
              } catch {
                // ignore close failures
              }
              return;
            }
            if (!isPeerCurrent(lifecycleGeneration)) return;
            const pairFailureSubject: PairFailureSubject = {
              ip: remoteAddress ?? null,
              deviceId: payload.peer.deviceId,
            };
            const cooldownMs = pairFailures.cooldownMsRemaining(pairFailureSubject);
            if (cooldownMs > 0) {
              const minutes = Math.ceil(cooldownMs / 60_000);
              send(ws, "pairing_result", {
                ok: false,
                error: {
                  code: "pairing_failed",
                  message: `Too many failed PIN attempts. Try again in ${minutes} minute${minutes === 1 ? "" : "s"}.`,
                },
              }, envelope.requestId);
              try {
                ws.close(4004, "Pairing cooldown");
              } catch {
                // ignore close failures
              }
              return;
            }
            try {
              const paired = pairingStore.pairPeer(payload.peer, payload.code, {
                dpopPublicKey: payload.dpopPublicKey ?? null,
                runtimeHostGrant: payload.runtimeHostGrant ?? null,
              });
              pairFailures.clearAfterSuccess(pairFailureSubject);
              send(ws, "pairing_result", {
                ok: true,
                deviceId: paired.deviceId,
                secret: paired.secret,
                ...(paired.pendingRotationExpiresAtMs != null
                  ? {
                      rotation: {
                        pendingCommit: true,
                        expiresInMs: Math.max(0, paired.pendingRotationExpiresAtMs - Date.now()),
                      },
                    }
                  : {}),
              } satisfies SyncPairingResultPayload, envelope.requestId);
            } catch (error) {
              const code = (error as { code?: string } | null)?.code === "pin_not_set"
                ? "pin_not_set"
                : (error as { code?: string } | null)?.code === "invalid_pin"
                ? "invalid_pin"
                : "pairing_failed";
              send(ws, "pairing_result", {
                ok: false,
                error: {
                  code,
                  message: error instanceof Error ? error.message : "Unable to pair this device.",
                },
              }, envelope.requestId);
              if (code === "invalid_pin" || code === "pairing_failed") {
                pairFailures.registerFailure(pairFailureSubject);
              }
              try {
                ws.close(4003, "Pairing failed");
              } catch {
                // ignore close failures
              }
            }
            return;
          }
          if (envelope.type === "account_challenge") {
            const cooldownMs = adoptChallengeFailures.cooldownMsRemaining({ ip: remoteAddress ?? null });
            if (cooldownMs > 0) {
              const minutes = Math.ceil(cooldownMs / 60_000);
              send(ws, "account_challenge_error", {
                message: `Too many failed authentication attempts. Try again in ${minutes} minute${minutes === 1 ? "" : "s"}.`,
              }, envelope.requestId);
              return;
            }
            if (peer.adoptChallenge) {
              adoptChallengeFailures.registerFailure({ ip: remoteAddress ?? null });
              send(ws, "account_challenge_error", {
                message: "An account adoption challenge is already active on this connection.",
              }, envelope.requestId);
              return;
            }
            const validated = validateAccountChallenge({
              requestId: envelope.requestId,
              payload: envelope.payload,
              hostSupportedAeads: supportedAdoptChannelAeads(),
            });
            if (!validated.ok) {
              if (validated.refusal.kind === "invalid") {
                adoptChallengeFailures.registerFailure({ ip: remoteAddress ?? null });
              }
              send(ws, "account_challenge_error", {
                message: validated.refusal.message,
              }, envelope.requestId);
              return;
            }
            try {
              const issued = issueAdoptChallenge({
                challenge: validated.challenge,
                aead: validated.aead,
                signingPrivateKey: () => machineIdentitySigningStore.getOrCreate().privateKey,
                hostDeviceId: () => brainMetadata().deviceId,
                now: Date.now,
              });
              peer.adoptChallenge = issued.state;
              send(ws, "account_challenge_ok", issued.reply, envelope.requestId);
            } catch (error) {
              peer.adoptChallenge = null;
              adoptChallengeFailures.registerFailure({ ip: remoteAddress ?? null });
              args.logger.warn("sync_ingress.account_challenge_failed", {
                remoteAddress: remoteAddress ?? null,
                reason: error instanceof Error ? error.message : String(error),
              });
              send(ws, "account_challenge_error", {
                message: "Host identity is unavailable.",
              }, envelope.requestId);
            }
            return;
          }
          if (envelope.type !== "hello") {
            send(ws, "hello_error", {
              code: "invalid_hello",
              message: "Authenticate with hello or pairing_request before sending other messages.",
            }, envelope.requestId);
            try {
              ws.close(4003, "Authentication required");
            } catch {
              // ignore close failures
            }
            return;
          }
          const hello = parseHelloPayload(envelope.payload);
          if (!hello) {
            send(ws, "hello_error", {
              code: "invalid_hello",
              message: "Invalid hello payload.",
            }, envelope.requestId);
            try {
              ws.close(4003, "Invalid hello");
            } catch {
              // ignore close failures
            }
            return;
          }
          if (isMobileAppBuildTooOld(hello.peer)) {
            sendSyncProtocolVersionMismatchAndClose(
              ws,
              { requestId: envelope.requestId, payload: mobileAppTooOldHelloError(Number(hello.peer.appBuild)) },
              () => clearAuthTimeout(),
            );
            args.logger.warn("sync.hello.mobile_too_old", {
              appVersion: hello.peer.appVersion ?? null,
              appBuild: hello.peer.appBuild ?? null,
              peerDeviceId: hello.peer.deviceId,
              remoteAddress: remoteAddress ?? null,
            });
            return;
          }
          // Lane sharing: this ingress serves no project, so a guest's socket
          // goes to an open project's host, which redeems its ticket and, when
          // the lane is in another project, routes it on. This side lets go of
          // the socket first: no listener of it stays.
          // Only what can be checked here before anything is routed: a guest
          // comes over ADE Relay, with the device id of its own hello. The
          // router then gives it only to a project that is already open.
          const refuseGuest = (code: "lane_share_refused" | "lane_share_unavailable" | "invalid_hello", message: string): void => {
            send(ws, "hello_error", { code, message }, envelope.requestId);
            try {
              ws.close(4003, "Authentication failed");
            } catch {
              // ignore close failures
            }
          };
          if (hello.auth?.kind === "guest" && transportOrigin !== "relay-bridge") {
            refuseGuest("lane_share_refused", `A shared lane is reachable only through ${BRAND.NAME} Relay.`);
            return;
          }
          if (hello.auth?.kind === "guest" && hello.auth.deviceId !== hello.peer.deviceId) {
            refuseGuest("invalid_hello", "Invalid hello payload.");
            return;
          }
          if (hello.auth?.kind === "guest" && args.routeLaneShareGuest) {
            const guestAuth = hello.auth;
            peer.lifecycleGeneration += 1;
            clearAuthTimeout();
            peer.relayAuthorization?.dispose();
            peer.relayAuthorization = null;
            peer.envelopeChunks.reset();
            detachSocketForHandoff(ws);
            clearInterval(chatSubscriptionPump);
            brainPeerCompressionBySocket.delete(ws);
            brainPeerChunkedSockets.delete(ws);
            peers.delete(peer);
            const routed = await args.routeLaneShareGuest({
              ws,
              remoteAddress: remoteAddress ?? null,
              remotePort: remotePort ?? null,
              transportOrigin: transportOrigin ?? "direct",
              requestId: envelope.requestId,
              hello,
              auth: guestAuth,
              redeemed: null,
            }).catch((error: unknown) => {
              args.logger.warn("sync_ingress.lane_share_guest_route_failed", { error: error instanceof Error ? error.message : String(error) });
              return false;
            });
            if (!routed) refuseGuest("lane_share_unavailable", LANE_SHARE_PROJECT_NOT_OPEN);
            return;
          }
          // A sealed hello carries the account credentials encrypted to the
          // challenge this socket was issued. Opened here, it continues as the
          // plain account hello it wraps, and its reply is sealed the same way.
          let sealedAdoption: SealedAdoption | null = null;
          let unsealedAuth: SyncAccountHelloAuth | null = null;
          if (hello.auth?.kind === "account_sealed") {
            const challenge = peer.adoptChallenge;
            peer.adoptChallenge = null;
            const opened = openSealedAccountHello({
              challenge,
              now: Date.now(),
              helloPeerDeviceId: hello.peer.deviceId,
              sealedAuth: hello.auth,
            });
            if (!opened.ok) {
              if (opened.openError !== undefined) {
                args.logger.warn("sync_ingress.account_sealed_open_failed", {
                  remoteAddress: remoteAddress ?? null,
                  transportOrigin: transportOrigin ?? null,
                  errorName: opened.openError instanceof Error ? opened.openError.name : "UnknownError",
                });
              }
              send(ws, "hello_error", { code: "invalid_hello", message: opened.message }, envelope.requestId);
              try {
                ws.close(4003, "Invalid sealed account hello");
              } catch {
                // ignore close failures
              }
              return;
            }
            unsealedAuth = opened.auth;
            sealedAdoption = opened.adoption;
          }
          const auth = unsealedAuth ?? hello.auth;
          let authenticatedPairingRecord: SyncPairingRecord | null = null;
          let relayAccountOwnerUserId: string | null = null;
          let relayAccountExpiresAtMs: number | null = null;
          // Fresh secret handed back only on first-time verified account
          // adoption, exactly as the project host does it.
          let accountPairing: { deviceId: string; secret: string } | null = null;
          const authFailure = {
            code: "auth_failed" as SyncHelloErrorPayload["code"],
            // A bare "Sync authentication failed." leaves the user with no idea
            // whether to re-pair, sign in, or update. Each branch that can fail
            // for a nameable reason overwrites this.
            message: null as string | null,
          };
          const authFail = (message: string, code?: SyncHelloErrorPayload["code"]): true => {
            authFailure.message = message;
            if (code) authFailure.code = code;
            return true;
          };
          /**
           * Account hellos on a machine with no project scope.
           *
           * These used to be refused here on the theory that only the project
           * sync host owns the account session and attestation config. It does
           * not: this handler already resolves both (see `accountAuthService`
           * and `getAccountAttestationConfig` above), and refusing them is what
           * made ADE's headline promise — install, sign in, connect from
           * anywhere — impossible until the user opened a project. The web
           * client authenticates this way and nothing else.
           *
           * The gates are the project host's, literally: `syncAccountHelloAuth`
           * is the one implementation both ingresses run. This side passes no
           * arbitration and no sealed adoption, because the brain serves
           * neither.
           */
          const authenticateAccountHello = async (
            accountAuth: SyncAccountHelloAuth,
          ): Promise<boolean> => {
            const result = await authenticateSyncAccountHello({
              auth: accountAuth,
              peer: hello.peer,
              transportOrigin,
              logger: args.logger,
              logPrefix: "sync_ingress",
              pairingStore,
              dpopNonceCache,
              captureAccountAuthorization,
              getAccountAttestationConfig,
              verifyAccountAttestation,
              withCommitLock: withAccountHelloCommitLock,
              isPeerCurrent: () => isPeerCurrent(lifecycleGeneration),
              sealedAdoption: Boolean(sealedAdoption),
              pairingCodeNoun: "code",
              // The brain's only account route is Relay, so a machine with no
              // session is a relay-account problem, not a pairing one.
              notSignedInCode: "relay_account_required",
            });
            // `superseded` cannot occur here: arbitration is host-only and this
            // side passes no arbiter. Treated as a non-committing failure.
            if (result.kind === "stale" || result.kind === "superseded") return true;
            if (result.kind === "rejected") return authFail(result.message, result.code);
            authenticatedPairingRecord = result.pairingRecord;
            accountPairing = result.accountPairing;
            relayAccountOwnerUserId = result.attestation.userId;
            relayAccountExpiresAtMs = result.attestation.expiresAtMs;
            return false;
          };
          const authFailed = await (async () => {
            if (auth?.kind === "paired") {
              if (auth.deviceId !== hello.peer.deviceId) return true;
              if (transportOrigin === "relay-bridge") {
                const attestation = await verifyRelayAccountProof(auth.relayAccountToken);
                if (!isPeerCurrent(lifecycleGeneration)) return true;
                if (!attestation) {
                  authFailure.code = "relay_account_required";
                  return true;
                }
                relayAccountOwnerUserId = attestation.userId;
                relayAccountExpiresAtMs = attestation.expiresAtMs;
              }
              const knownRecord = pairingStore.getPairingRecord(auth.deviceId);
              if (!pairingStore.authenticate(auth.deviceId, auth.secret)) {
                // Deliberately identical for both cases. This machine knows
                // which it is and logs it, but telling an UNAUTHENTICATED
                // caller whether a device id exists here turns the handshake
                // into an existence oracle — and the user's next step is the
                // same either way.
                // Throttle is keyed only by device id — never by reason — so
                // the delay and log cadence cannot leak existence either.
                const throttle = pairedDeviceRejectionLimiter.record(auth.deviceId);
                if (throttle.shouldLog) {
                  args.logger.warn("sync_ingress.paired_device_rejected", {
                    deviceId: auth.deviceId,
                    reason: knownRecord ? "secret_mismatch" : "unknown_device",
                    countInWindow: throttle.countInWindow,
                    delayMs: throttle.delayMs,
                  });
                }
                await applyPairedDeviceRejectionThrottle(throttle);
                if (!isPeerCurrent(lifecycleGeneration)) return true;
                return authFail(SYNC_REPAIR_REQUIRED_MESSAGE, "repair_required");
              }
              authenticatedPairingRecord = pairingStore.getPairingRecord(auth.deviceId);
              if (!authenticatedPairingRecord) {
                return authFail(SYNC_REPAIR_REQUIRED_MESSAGE, "repair_required");
              }
              const pairingOwner = optionalString(authenticatedPairingRecord.accountOwnerUserId);
              if (pairingOwner) {
                const { userId: currentOwner, ownerUnknown } = await getAccountLeaseUserId();
                if (!isPeerCurrent(lifecycleGeneration)) return true;
                // Unknown ownership is not a mismatch — `null` there means
                // "no answer", not "nobody".
                if (currentOwner !== pairingOwner && !ownerUnknown) {
                  // Reached only for a real owner change — an expired or
                  // unreadable session retains the last known owner, or reports
                  // no answer at all, and lands above still paired.
                  pairingStore.revokeAccountOwnedExcept(currentOwner);
                  args.logger.warn("sync_ingress.paired_account_owner_mismatch", {
                    deviceId: auth.deviceId,
                    hasCurrentOwner: Boolean(currentOwner),
                  });
                  return authFail(
                    `This machine is signed in to a different ${BRAND.NAME} account than the one that paired this device.`,
                  );
                }
              }
              const dpopFailure = evaluatePairedHelloDpop({
                storedPublicKey: authenticatedPairingRecord.dpopPublicKey,
                deviceId: auth.deviceId,
                secret: auth.secret,
                proof: auth.dpop ?? null,
                requireDpop: securityStore.getRequireDpop(),
                nonceCache: dpopNonceCache,
                adoptPublicKey: (publicKey) => {
                  pairingStore.adoptDpopPublicKey(auth.deviceId, publicKey);
                },
              });
              if (dpopFailure) {
                args.logger.warn("sync_ingress.dpop_rejected", { deviceId: auth.deviceId, reason: dpopFailure });
                return true;
              }
              return false;
            }
            if (auth?.kind === "account") {
              return await authenticateAccountHello(auth);
            }
            if (auth?.kind === "guest") {
              // Lane sharing is served only by a project sync host: a shared
              // lane lives in a project, and this ingress has none open.
              return authFail(
                "The computer that shared this lane has no project open right now. Try again later.",
                "lane_share_unavailable",
              );
            }
            if (!auth || auth.kind !== "bootstrap" || !safeStringEquals(bootstrapToken, auth.token)) return true;
            if (transportOrigin === "relay-bridge") {
              authFailure.code = "relay_account_required";
              return true;
            }
            // DPoP-upgraded devices must not enter through the shared
            // bootstrap token — that would bypass the enclave key binding.
            if (pairingStore.getPairingRecord(hello.peer.deviceId)?.dpopPublicKey) return true;
            // Strict posture mirrors the project host: with require-DPoP on,
            // the bootstrap token never satisfies a LAN hello.
            if (securityStore.getRequireDpop() && !SYNC_HOST_BIND_LOOPBACK_ONLY) {
              args.logger.warn("sync_ingress.dpop_required_bootstrap_rejected", {
                deviceId: hello.peer.deviceId,
              });
              return true;
            }
            return !SYNC_HOST_BIND_LOOPBACK_ONLY && !pairingStore.hasPairingRecord(hello.peer.deviceId);
          })();
          if (!isPeerCurrent(lifecycleGeneration)) return;
          if (authFailed) {
            // Same attribution as the project host's auth_failed: name the
            // rejecting machine so clients never drop a saved pairing over a
            // rejection they cannot attribute to the paired machine.
            const rejectingHost = brainMetadata();
            reportHelloRejected(
              { logger: args.logger, hello, transportOrigin, hostDeviceId: () => rejectingHost.deviceId },
              authFailure.code,
            );
            send(ws, "hello_error", {
              code: authFailure.code,
              // A named cause when a branch supplied one; the generic wording
              // survives only for the checks that genuinely cannot say more.
              message: authFailure.message
                ?? (authFailure.code === "relay_account_required"
                  ? `Sign in with the same ${BRAND.NAME} account on both machines.`
                  : "Sync authentication failed."),
              host: {
                deviceId: rejectingHost.deviceId,
                name: rejectingHost.deviceName,
              },
            }, envelope.requestId);
            try {
              ws.close(4003, "Authentication failed");
            } catch {
              // ignore close failures
            }
            return;
          }
          // A pairing dropped while this hello waited (on the account lease) must
          // not authenticate: the device was signed out and wiped meanwhile. An
          // account hello may have just paired a wiped device again: undo it.
          const droppedPaired = auth?.kind === "paired" && !pairingStore.hasPairingRecord(auth.deviceId);
          const droppedAccount = auth?.kind === "account" && droppedDeviceIds.has(hello.peer.deviceId);
          if (droppedPaired || droppedAccount) {
            if (droppedAccount && pairingStore.hasPairingRecord(hello.peer.deviceId)) pairingStore.revoke(hello.peer.deviceId);
            args.logger.warn("sync_brain.paired_hello_pairing_dropped", {
              peerDeviceId: hello.peer.deviceId,
              authKind: auth?.kind ?? null,
            });
            send(ws, "hello_error", { code: "auth_failed", message: "Pairing revoked." }, envelope.requestId);
            closeSocketQuietly(ws, 4003, "Pairing revoked");
            return;
          }
          peer.authenticated = true;
          ensureBotsEvents();
          if (sealedAdoption) adoptChallengeFailures.clearAfterSuccess({ ip: remoteAddress ?? null });
          peer.adoptChallenge = null;
          // `account` is record-backed exactly like `paired` once it commits:
          // the device now holds a real pairing record and must be treated as
          // paired for channel access and cleanup.
          const recordBackedAuth = auth?.kind === "paired" || auth?.kind === "account";
          peer.authKind = auth?.kind === "bootstrap" || recordBackedAuth
            ? (auth.kind === "account" ? "paired" : auth.kind)
            : null;
          clearAuthTimeout();
          peer.metadata = hello.peer;
          peer.pairingRecord = recordBackedAuth ? authenticatedPairingRecord : null;
          installRelayAuthorization(
            transportOrigin === "relay-bridge"
              && relayAccountOwnerUserId
              && relayAccountExpiresAtMs != null
              ? {
                  ownerUserId: relayAccountOwnerUserId,
                  expiresAtMs: relayAccountExpiresAtMs,
                  challenge: randomBytes(24).toString("base64url"),
                }
              : null,
          );
          const catalog = await projectCatalog(args.projectCatalogProvider, args.logger);
          if (!isPeerCurrent(lifecycleGeneration)) return;
          const brain = brainMetadata();
          const personalDescriptors = [
            ...personalChatCommandDescriptors(args.personalChatScope),
            ...(args.bots ? botsRemoteCommandDescriptors() : []),
          ];
          // Routed project actions are advertised only to roster sockets: the
          // phone's roster connection to a machine with no project host. A
          // replica socket parked here keeps today's limited hello.
          const routedDescriptors = isRosterSyncPeer(hello.peer) ? await routedCommands.advertisedDescriptors() : [];
          if (!isPeerCurrent(lifecycleGeneration)) return;
          const syncHostRecoveryAuthorized = canManageSyncHost(peer);
          // Offered only to a peer the policy would let run it (a paired
          // phone or browser), and only by a brain that can update itself.
          const machineUpdateDescriptors = machineUpdateRemoteCommandDescriptors().filter((descriptor) =>
            !evaluateRemoteCommandPolicy({
              action: descriptor.action,
              descriptor,
              peer: { pairingRecord: peer.authKind === "paired" ? peer.pairingRecord : null },
              requestedProjectId: null,
              hostProjectId: null,
            }));
          const machineStatsDescriptors = machineStatsRemoteCommandDescriptors().filter((descriptor) =>
            !evaluateRemoteCommandPolicy({
              action: descriptor.action,
              descriptor,
              peer: { pairingRecord: peer.authKind === "paired" ? peer.pairingRecord : null },
              requestedProjectId: null,
              hostProjectId: null,
            }));
          const negotiatedCompression = negotiateSyncApplicationCompression(hello.compression);
          const chunkedEnvelopes = hello.peer.capabilities?.includes(SYNC_CHUNKED_ENVELOPES_CAPABILITY) === true;
          const helloOkPayload = buildSyncHostHelloOkPayload({
            peer: hello.peer,
            brain,
            serverDbVersion: 0,
            heartbeatIntervalMs,
            pollIntervalMs,
            compression: negotiatedCompression,
            projectCatalog: catalog,
            projectCatalogEnabled: true,
            crossProjectChatEnabled: Boolean(args.foreignChatProvider),
            rosterEnabled: rosterFanout.enabled,
            chunkedEnvelopes,
            projectActionsEnabled: projectActionsEnabled(args.projectCatalogProvider),
            projectIconEnabled: Boolean(args.projectCatalogProvider.setProjectIcon),
            remoteCommandSupportedActions: [
              ...personalDescriptors.map((entry) => entry.action),
              ...routedDescriptors.map((entry) => entry.action),
              SYNC_HOST_DIAGNOSE_ACTION,
              ...(syncHostRecoveryAuthorized ? [SYNC_HOST_RECOVER_ACTION] : []),
              ...machineUpdateDescriptors.map((entry) => entry.action),
              ...machineStatsDescriptors.map((entry) => entry.action),
            ],
            remoteCommandDescriptors: [
              ...personalDescriptors,
              ...routedDescriptors,
              ...machineUpdateDescriptors,
              ...machineStatsDescriptors,
            ],
            localCommandDescriptors: [],
            compressionThresholdBytes: DEFAULT_SYNC_COMPRESSION_THRESHOLD_BYTES,
            cloudRelayWssUrl: accountAuthService.getStatus().signedIn
              ? args.getCloudRelayWssUrl?.() ?? null
              : null,
            relayAuthorization: peer.relayAuthorization?.metadata() ?? null,
            terminalInputAckEnabled: terminalCapable,
            rosterTerminalEnabled: terminalCapable,
            // Handed back only on first-time account adoption, so the device
            // can reconnect directly later with a real paired secret instead of
            // depending on the relay every time.
            accountPairing,
            // Advertise the runtime RPC channel + port-forward only to paired
            // desktop runtime-hosts (phones/browsers stay on the allowlist).
            runtimeChannelEnabled:
              recordBackedAuth && isRuntimeHostPairingRecord(authenticatedPairingRecord),
            projectHost: redactSyncHostReadinessSnapshot(
              // Hello runs for every reconnect, including the reconnect storm a
              // down host causes. Keep it off the synchronous scan.
              await diagnoseSyncHostReadinessAsync({ skipListenerScan: true }),
              syncHostRecoveryAuthorized,
            ),
            knownCommandRoutingDigest: hello.commandRoutingDigest ?? null,
            omitProjectCatalog: isRosterSyncPeer(hello.peer),
          });
          // Framing follows the peer's declared capability from hello_ok on,
          // exactly as on the project host.
          if (chunkedEnvelopes) brainPeerChunkedSockets.add(ws);
          else brainPeerChunkedSockets.delete(ws);
          // The selection frame itself must retain the legacy wire encoding.
          // Apply the selected codec only after it has been queued successfully.
          const helloOkSent = sealedAdoption
            ? send(ws, "hello_ok", sealAdoptHelloOk(sealedAdoption, helloOkPayload), envelope.requestId)
            : send(ws, "hello_ok", helloOkPayload, envelope.requestId);
          if (helloOkSent) {
            reportPeerAccepted({ logger: args.logger, hello, transportOrigin, hostDeviceId: () => brainMetadata().deviceId });
            if (negotiatedCompression) {
              brainPeerCompressionBySocket.set(ws, negotiatedCompression);
            } else {
              brainPeerCompressionBySocket.delete(ws);
            }
            peer.helloAnswered = true;
            if (waitsForProjectHost(hello.peer)) {
              if (args.projectHostAttached?.()) {
                // A host attached while this hello was being checked.
                handOverToProjectHost(peer);
              } else {
                // Handed over when the host attaches (onProjectHostAttached).
                void args.activateProjectHost?.().catch((error) => {
                  args.logger.warn("sync_brain.project_host_activation_failed", {
                    error: error instanceof Error ? error.message : String(error),
                  });
                });
              }
            }
          }
          return;
        }

        await handleAuthenticatedEnvelope(
          peer,
          envelope,
          () => isPeerCurrent(lifecycleGeneration),
        );
      }).catch((error) => {
        args.logger.warn("sync_brain.envelope_failed", {
          error: error instanceof Error ? error.message : String(error),
          peerDeviceId: peer.metadata?.deviceId ?? null,
        });
      }).finally(() => {
        if (changesTerminalOwnership) {
          peer.pendingTerminalOwnershipChanges = Math.max(0, peer.pendingTerminalOwnershipChanges - 1);
        }
      });
    };
    // Terminal input skips the message queue, as on the project host, so a slow
    // request cannot delay an attached shell. It waits for the queue only while a
    // subscribe or unsubscribe is pending on this socket.
    const runTerminalInput = (envelope: ReturnType<typeof parseSyncEnvelope>, lifecycleGeneration: number): void => {
      const priorInput = peer.terminalInputQueue.catch(() => {});
      const ownershipBarrier = peer.pendingTerminalOwnershipChanges > 0
        ? peer.messageQueue.catch(() => {})
        : Promise.resolve();
      const work = Promise.all([priorInput, ownershipBarrier]).then(async () => {
        if (!isPeerCurrent(lifecycleGeneration) || !peer.authenticated) return;
        // Typed into a terminal: work that keeps a cloud computer awake, like a desktop's pty write.
        args.onRemoteUse?.("terminal_input");
        if (terminalInputFrozen(peer, envelope)) return;
        await terminalStreams.handleInput(peer, envelope, terminalTargetFor(envelope));
      });
      peer.terminalInputQueue = work.catch((error) => {
        args.logger.warn("sync_brain.terminal_input_failed", {
          error: error instanceof Error ? error.message : String(error),
          peerDeviceId: peer.metadata?.deviceId ?? null,
          requestId: envelope.requestId,
        });
      });
    };
    // A hello sent with the upgrade request: queued before any frame, so it
    // takes the frame path and its hello_ok is the first frame after the 101.
    // The client also sends it as a frame for older hosts; that copy is
    // dropped by its request id.
    const upgradeHello = syncUpgradeHelloEnvelope(upgradeHelloHeader);
    const upgradeHelloRequestId = upgradeHello?.requestId ?? null;
    if (upgradeHello) enqueueEnvelope(upgradeHello, peer.lifecycleGeneration);
    ws.on("message", (data: RawData) => {
      const lifecycleGeneration = peer.lifecycleGeneration;
      let envelope: ReturnType<typeof parseSyncEnvelope>;
      try {
        envelope = parseSyncEnvelopeFrame(data);
        // Same inbound framing as the project host, for peers that declared it.
        if (
          envelope.type === "envelope_chunk"
          && peer.authenticated
          && peer.metadata?.capabilities?.includes(SYNC_CHUNKED_ENVELOPES_CAPABILITY)
        ) {
          const binaryChunk = envelope.binaryChunk;
          if (binaryChunk) {
            const reassembled = peer.envelopeChunks.addBinary(binaryChunk, binaryChunk.body);
            if (!reassembled) return;
            envelope = parseSyncEnvelopeFrame(reassembled);
          } else {
            const chunk = parseSyncEnvelopeChunkPayload(envelope.payload);
            if (!chunk) throw new Error("Invalid envelope_chunk payload.");
            const reassembled = peer.envelopeChunks.add(chunk);
            if (!reassembled) return;
            envelope = parseSyncEnvelope(reassembled);
          }
          if (envelope.type === "envelope_chunk") {
            throw new Error("Nested envelope_chunk frames are not allowed.");
          }
        }
      } catch (error) {
        if (error instanceof SyncProtocolVersionMismatchError) {
          const payload = sendSyncProtocolVersionMismatchAndClose(
            peer.ws,
            error,
            () => {
              clearAuthTimeout();
            },
          );
          args.logger.warn("sync_brain.protocol_version_mismatch", {
            receivedVersion: payload.receivedVersion,
            currentVersion: payload.currentVersion,
            minSupportedVersion: payload.minSupportedVersion,
            remoteAddress: remoteAddress ?? null,
          });
          return;
        }
        args.logger.warn("sync_brain.invalid_envelope", {
          error: error instanceof Error ? error.message : String(error),
          remoteAddress: remoteAddress ?? null,
        });
        return;
      }

      if (peer.authenticated && envelope.type === "relay_reauthorize") {
        if (!peer.relayAuthorization) {
          send(peer.ws, "relay_reauthorize_result", {
            ok: false,
            error: {
              code: "invalid_request",
              message: "This connection does not have a refreshable Relay authorization lease.",
              retryable: false,
            },
          }, envelope.requestId);
          return;
        }
        void peer.relayAuthorization.handle(envelope.payload, envelope.requestId).catch((error) => {
          args.logger.warn("sync_brain.relay_reauthorization_failed", {
            error: error instanceof Error ? error.message : String(error),
            peerDeviceId: peer.metadata?.deviceId ?? null,
            requestId: envelope.requestId,
          });
        });
        return;
      }

      // The frame copy of a hello this socket already sent with its upgrade.
      if (
        envelope.type === "hello"
        && upgradeHelloRequestId != null
        && envelope.requestId === upgradeHelloRequestId
      ) {
        return;
      }
      if (peer.authenticated && envelope.type === "terminal_input") {
        runTerminalInput(envelope, lifecycleGeneration);
        return;
      }
      enqueueEnvelope(envelope, lifecycleGeneration);
    });
    ws.on("error", (error) => {
      args.logger.warn("sync_brain.socket_error", {
        error: error instanceof Error ? error.message : String(error),
        peerDeviceId: peer.metadata?.deviceId ?? null,
      });
    });
    ws.on("close", (code, reason) => {
      const closedMetadata = peer.metadata;
      const wasAuthenticated = peer.authenticated;
      peer.lifecycleGeneration += 1;
      clearAuthTimeout();
      peer.relayAuthorization?.dispose();
      peer.relayAuthorization = null;
      brainPeerCompressionBySocket.delete(ws);
      brainPeerChunkedSockets.delete(ws);
      const wasRosterSubscribed = peer.rosterSubscribed;
      peers.delete(peer);
      peer.rosterSubscribed = false;
      if (wasRosterSubscribed) rosterFanout.peerRemoved();
      peer.envelopeChunks.reset();
      peer.authenticated = false;
      releaseBotsEvents();
      try {
        args.bots?.()?.releaseScreenConnection?.(peer.screenConnectionId);
      } catch (error) {
        args.logger.warn("sync_brain.bot_screen_release_failed", { error: error instanceof Error ? error.message : String(error) });
      }
      peer.authKind = null;
      peer.metadata = null;
      peer.pairingRecord = null;
      clearInterval(chatSubscriptionPump);
      peer.chatSubscriptions.clear();
      peer.pendingTerminalSnapshots.clear();
      terminalStreams.releasePeer(peer);
      pairedChannelService.closePeer(ws, "Sync socket closed.", false);
      args.logger.info("sync_brain.peer_closed", {
        code,
        reason: reason.toString("utf8") || null,
        peerDeviceId: closedMetadata?.deviceId ?? null,
        peerDeviceName: closedMetadata?.deviceName ?? null,
        remoteAddress: remoteAddress ?? null,
        authenticated: wasAuthenticated,
      });
    });
  };
}
