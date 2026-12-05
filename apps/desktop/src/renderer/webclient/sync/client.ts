import type {
  SyncBrainStatusPayload,
  SyncChatEventPayload,
  SyncChatSubscribePayload,
  SyncChatSubscribeSnapshotPayload,
  SyncCommandAckPayload,
  SyncCommandResultPayload,
  SyncEnvelope,
  SyncFileRequest,
  SyncFileResponsePayload,
  SyncHelloOkPayload,
  SyncAppControlStreamEndedPayload,
  SyncAppControlStreamFramePayload,
  SyncMacDesktopStreamEndedPayload,
  SyncMacDesktopStreamRecordPayload,
  SyncMobileProjectSummary,
  SyncProjectCatalogPayload,
  SyncProjectSwitchResultPayload,
  SyncProjectActionResultPayload,
  SyncProjectCloneRequestEnvelope,
  SyncProjectDefaultParentDirPayload,
  SyncProjectDefaultParentDirRequestEnvelope,
  SyncRemoteCommandDescriptor,
  SyncRemoteCommandAction,
  SyncTerminalDataPayload,
  SyncTerminalHistoryRequestPayload,
  SyncTerminalHistoryResponsePayload,
  SyncTerminalInputAckPayload,
  SyncTerminalSnapshotPayload,
} from "../../../shared/types/sync";
import { hostStallFromHello, hostStorageWaitFromHealth } from "../../../shared/connectionDiagnosis";
import { hostUpdatingChangeKey, hostUpdatingFromHealth } from "../../../shared/machineUpdating";
import type { RemoteRuntimeHostUpdating } from "../../../shared/types/remoteRuntime";
import { announceHostStall, announceHostStorageWait } from "../../lib/hostStallToast";
import type { AdeAccountMachine } from "../../../shared/types/account";
import type { ChatLaunchEvent } from "../../../shared/types/chatLaunch";
import { isBotId, type BotEvent } from "../../../shared/types/bots";
import type { CloneProjectInput } from "../../../shared/types";
import { LANE_GIT_WRITE_ACTION_TIMEOUT_MS } from "../../../main/services/git/gitTimeouts";
import {
  ARCHIVE_DELETE_TIMEOUT_MS,
  ARCHIVE_RESTORE_TIMEOUT_MS,
  CHAT_CANCEL_LAUNCH_TIMEOUT_MS,
  LANE_ENV_SETUP_TIMEOUT_MS,
} from "../../../main/services/lanes/laneActionTimeouts";
import {
  accountMachineDisplayName,
  accountMachinePairedSyncEndpoints,
  accountMachineSecureSyncEndpoints,
} from "../../../shared/accountDirectory";
import { isTailnetHostname } from "../../../shared/tailnet";
import { exportPublicKeyX963Base64, generateDpopKeyPair, signDpopProof } from "./dpop";
import { deriveBrowserSyncEndpoints } from "./endpoints";
import {
  filterEnvironmentEndpoints,
  requireDialableAuthorizedEndpoint,
  SIGNED_OUT_RELAY_ACCESS,
  WebRelayAuthRequiredError,
  type WebRelayAccess,
} from "./relayPolicy";
import {
  platformFromNavigator,
  SyncConnection,
  SyncConnectionError,
  type SyncConnectionStatus,
  type WebSocketFactory,
} from "./connection";
import {
  sharedDefaultIndexedDbStorage,
  WebClientEnvStore,
  type WebClientEnvironmentRecord,
  type WebClientEnvironmentPruneResult,
  type WebClientStorage,
} from "./envStore";
import { randomHex, uuid } from "./ids";
import { forwardSignalToSentry } from "../../../shared/sentry/logBridge";
import { decodeChatLaunchEventPayload } from "./chatLaunchEvents";
import {
  applyProjectHostHello,
  bindProjectHostRecoverySend,
  noteProjectHostDisconnected,
  releaseProjectHostRecoveryClient,
} from "./projectHostRecoveryStore";
import { BRAND } from "../../../shared/brand";

export class AdeSyncError extends Error {
  constructor(message: string, readonly code: string, readonly details?: unknown) {
    super(message);
  }
}

export type AdeSyncClientStatus = SyncConnectionStatus & {
  activeProjectId: string | null;
  selectedEnvId: string | null;
  /** Application readiness, which intentionally lags the transport hello. */
  readiness: "disconnected" | "restoring" | "ready" | "failed";
};

export type AdeSyncActiveProjectChange = Readonly<{
  previousProjectId: string | null;
  project: SyncMobileProjectSummary;
  catalog: SyncProjectCatalogPayload;
}>;

export type WebAccountSessionLease = Readonly<{
  userId: string;
  generation: number;
}>;

export type SendCommandOptions = {
  projectId?: string | null;
  timeoutMs?: number;
  /** Called once when the machine accepts the command (its `command_ack`). */
  onAccepted?: () => void;
};

export type FileRequestOptions = {
  projectId?: string | null;
  timeoutMs?: number;
};

export type SupportedFileAction = Exclude<SyncFileRequest["action"], "watchChanges" | "stopWatching">;
export type FileArgsFor<TAction extends SupportedFileAction> =
  Extract<SyncFileRequest, { action: TAction }> extends { args?: infer TArgs } ? TArgs : never;

export type ChatHandlers = {
  snapshot?: (payload: SyncChatSubscribeSnapshotPayload) => void;
  event?: (payload: SyncChatEventPayload) => void;
  error?: (error: Error) => void;
};

export type TerminalHandlers = {
  snapshot?: (payload: SyncTerminalSnapshotPayload) => void;
  data?: (payload: SyncTerminalDataPayload) => void;
  exit?: (payload: unknown) => void;
  error?: (error: Error) => void;
};

type PendingRequest<T> = {
  resolve: (value: T) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
  generation: number;
};

type PendingCommand = PendingRequest<unknown> & {
  commandId: string;
  acked: boolean;
  onAccepted?: () => void;
};

type ChatSubscription = {
  payload: SyncChatSubscribePayload;
  handlers: ChatHandlers;
  sinceSeq: number | null;
  bindsActiveProject: boolean;
};

type TerminalSubscription = {
  sessionId: string;
  maxBytes?: number;
  handlers: TerminalHandlers;
  sinceOffset: number | null;
  recoveryInFlight: boolean;
};

type TerminalInputOperation = {
  inputId: string;
  sessionId: string;
  data: string;
  byteLength: number;
  attempts: number;
  attemptGeneration: number;
  firstSentAtMs: number | null;
  retryWindowMs: number;
  timer: ReturnType<typeof setTimeout> | null;
  deadlineTimer: ReturnType<typeof setTimeout> | null;
  resolve: () => void;
  reject: (error: Error) => void;
};

type ClientEvents = {
  status: AdeSyncClientStatus;
  brainStatus: SyncBrainStatusPayload;
  tablesChanged: Set<string>;
  chatEvent: SyncChatEventPayload;
  macDesktopStreamRecord: SyncMacDesktopStreamRecordPayload;
  macDesktopStreamEnded: SyncMacDesktopStreamEndedPayload;
  appControlStreamFrame: SyncAppControlStreamFramePayload;
  appControlStreamEnded: SyncAppControlStreamEndedPayload;
  chatLaunchEvent: ChatLaunchEvent;
  botsEvent: BotEvent;
  providerLoginsChanged: null;
  accountProjectsChanged: null;
  projectCatalog: SyncProjectCatalogPayload;
  activeProjectChanged: AdeSyncActiveProjectChange;
};

type ListenerMap = {
  [K in keyof ClientEvents]: Set<(payload: ClientEvents[K]) => void>;
};

const DEFAULT_REQUEST_TIMEOUT_MS = 65_000;
/**
 * Commands that run long on the machine, with the budget the desktop app gives
 * the same action. On the 65 s default, a lane delete that removed a large
 * checkout, or a lane made from a slow fetch, reported a failure while it was
 * still running there. A machine that stops answering still fails sooner: the
 * connection closes after 75 s of silence and fails every pending command.
 */
const LONG_RUNNING_COMMAND_TIMEOUT_MS: ReadonlyMap<string, number> = new Map([
  ...[
    "lanes.create",
    "lanes.importBranch",
    "lanes.unarchive",
    "lanes.archiveAndReclaim",
    "lanes.delete",
    "prs.createLaneFromPrBranch",
    "git.checkoutBranch",
  ].map((action) => [action, LANE_GIT_WRITE_ACTION_TIMEOUT_MS] as const),
  // The machine gives the setup its full budget. Wait a minute past it, so
  // its own result (its timeout included) arrives before this gives up.
  ["lanes.initEnv", LANE_ENV_SETUP_TIMEOUT_MS + 60_000],
  ["lanes.applyTemplate", LANE_ENV_SETUP_TIMEOUT_MS + 60_000],
  ["chat.cancelLaunch", CHAT_CANCEL_LAUNCH_TIMEOUT_MS],
  ["archive.restore", ARCHIVE_RESTORE_TIMEOUT_MS],
  ["archive.delete", ARCHIVE_DELETE_TIMEOUT_MS],
  // A `needsTools` branch variable runs a read-only agent task (3 min on the machine).
  ["chat.resolveBranchVars", 200_000],
  // A model call, a provider fork, or a merge that polls GitHub.
  ...[
    "chat.generateAutoLaneIdentity",
    "chat.prepareCrossMachineHandoff",
    "chat.startSideChat",
    "prs.land",
  ].map((action) => [action, 120_000] as const),
]);
/**
 * `apple.invoke` methods that walk tens of GB on the Mac (Settings' disk
 * sizes and cleanups). The brain gives them 15 minutes; wait a minute past it.
 */
const LONG_RUNNING_APPLE_INVOKE_METHODS: ReadonlySet<string> = new Set(["derivedDataList", "derivedDataDelete", "deviceList", "deviceCleanup", "runtimePrune", "runtimeDelete"]);
const LONG_RUNNING_APPLE_INVOKE_TIMEOUT_MS = 16 * 60_000;

function longRunningCommandTimeout(action: string, args: Record<string, unknown>): number | undefined {
  if (action === "apple.invoke" && typeof args.method === "string" && LONG_RUNNING_APPLE_INVOKE_METHODS.has(args.method)) {
    return LONG_RUNNING_APPLE_INVOKE_TIMEOUT_MS;
  }
  return LONG_RUNNING_COMMAND_TIMEOUT_MS.get(action);
}
const DEFAULT_RESTORATION_TIMEOUT_MS = 15_000;
const DEFAULT_TERMINAL_INPUT_ACK_TIMEOUT_MS = 2_000;
const DEFAULT_TERMINAL_INPUT_MAX_ATTEMPTS = 4;
const DEFAULT_TERMINAL_INPUT_RETRY_WINDOW_MS = 30_000;
const MAX_QUEUED_TERMINAL_INPUTS = 128;
const MAX_QUEUED_TERMINAL_INPUT_BYTES = 512 * 1024;
/**
 * The most keystrokes that ride one terminal_input frame. Input waits for each
 * frame's ACK, so without joining, every key typed while one frame is in
 * flight waits a full round trip of its own and typing falls behind.
 */
const MAX_COALESCED_TERMINAL_INPUT_BYTES = 16 * 1024;

function nowIso(): string {
  return new Date().toISOString();
}

const terminalTextEncoder = new TextEncoder();
const terminalTextDecoder = new TextDecoder();

function terminalUtf8Bytes(value: string): Uint8Array {
  return terminalTextEncoder.encode(value);
}

function trimTerminalUtf8Prefix(value: string, byteCount: number): { value: string; trimmedBytes: number } {
  const bytes = terminalUtf8Bytes(value);
  let start = Math.max(0, Math.min(bytes.byteLength, Math.floor(byteCount)));
  while (start < bytes.byteLength && (bytes[start]! & 0b1100_0000) === 0b1000_0000) start += 1;
  return {
    value: terminalTextDecoder.decode(bytes.subarray(start)),
    trimmedBytes: start,
  };
}

function terminalPayloadRange(
  data: string,
  startOffset: number | null | undefined,
  endOffset: number | null | undefined,
): { startOffset: number; endOffset: number } | null {
  if (!Number.isSafeInteger(endOffset) || (endOffset as number) < 0) return null;
  const byteLength = terminalUtf8Bytes(data).byteLength;
  const inferredStart = (endOffset as number) - byteLength;
  if (inferredStart < 0) return null;
  if (Number.isSafeInteger(startOffset) && startOffset === inferredStart) {
    return { startOffset, endOffset: endOffset as number };
  }
  return { startOffset: inferredStart, endOffset: endOffset as number };
}

/** The shortest gap between two of this client's requests to host its own project again. */
const OWN_PROJECT_REASSERT_MIN_MS = 15_000;

function openProjectFromCatalog(projects: SyncMobileProjectSummary[] | undefined): string | null {
  return projects?.find((project) => project.isOpen)?.id ?? projects?.[0]?.id ?? null;
}

function commandError(payload: SyncCommandResultPayload): AdeSyncError {
  const code = payload.error?.code ?? "command_failed";
  return new AdeSyncError(payload.error?.message ?? "Remote command failed.", code, payload.error ?? payload);
}

function mapRelayAuthError(error: unknown): never {
  if (error instanceof SyncConnectionError && error.code === "relay_account_required") {
    throw new WebRelayAuthRequiredError(error.message);
  }
  throw error;
}

function timeout<T>(pending: PendingRequest<T>, requests: Map<string, PendingRequest<T>>, requestId: string): void {
  requests.delete(requestId);
  pending.reject(new AdeSyncError(`Timed out waiting for ${BRAND.NAME} machine response.`, "timeout"));
}

export class AdeSyncClient {
  private readonly envStore: WebClientEnvStore;
  private readonly connection: SyncConnection;
  private selectedEnvId: string | null = null;
  private activeProjectId: string | null = null;
  /** When this client last asked the brain to host its own project again (`ensureHostOnOwnProject`). */
  private ownProjectReassertedAtMs = 0;
  /** A request that came inside the 15 s gap, run when the gap ends with the catalog of that time. */
  private ownProjectReassertTimer: ReturnType<typeof setTimeout> | null = null;
  /**
   * This connection's catalog showed this browser's project open after a
   * reassert. A move away on the same live connection is then another client
   * that wants the brain on its project, not a restart (a restart closes the
   * connection first and clears this).
   */
  private ownProjectHeldAfterReassert = false;
  /** The reassert in flight, if any: a person's switch waits for it (`switchProject`). */
  private ownProjectReassert: Promise<void> | null = null;
  private currentCatalog: SyncProjectCatalogPayload | null = null;
  private latestHello: SyncHelloOkPayload | null = null;
  private readiness: AdeSyncClientStatus["readiness"] = "disconnected";
  private readinessError: Error | null = null;
  private clientGeneration = 0;
  private restorationPromise: Promise<void> | null = null;
  private lastTransportState: SyncConnectionStatus["state"] = "idle";
  /** The host this connection reached, for naming it in a live `host_health` notice. */
  private hostIdentity: { deviceId?: string; deviceName?: string } | null = null;
  /**
   * The install the machine announced (the hello's `hostHealth.updating` or a
   * live `host_health`), kept through the drop it causes so the restart reads
   * "Updating…". Replaced by every hello; read through
   * `resolveMachineUpdatingState`, which bounds it by time.
   */
  private hostUpdating: RemoteRuntimeHostUpdating | null = null;
  private relayAccess: WebRelayAccess = SIGNED_OUT_RELAY_ACCESS;
  private readonly pendingCommands = new Map<string, PendingCommand>();
  private readonly pendingFiles = new Map<string, PendingRequest<unknown>>();
  private readonly pendingTerminalHistory = new Map<string, PendingRequest<SyncTerminalHistoryResponsePayload>>();
  private readonly pendingProjectCatalog: PendingRequest<SyncProjectCatalogPayload>[] = [];
  private readonly pendingProjectSwitches = new Map<string, PendingRequest<SyncProjectSwitchResultPayload>>();
  private readonly chatSubscriptions = new Map<string, ChatSubscription>();
  private readonly terminalSubscriptions = new Map<string, TerminalSubscription>();
  private readonly terminalInputQueue: TerminalInputOperation[] = [];
  private terminalInputQueueBytes = 0;
  private streamSubscriptionsPaused = false;
  private environmentPersistenceTail: Promise<void> = Promise.resolve();
  private readonly restorationTimeoutMs: number;
  private readonly terminalInputAckTimeoutMs: number;
  private readonly terminalInputMaxAttempts: number;
  private readonly listeners: ListenerMap = {
    status: new Set(),
    brainStatus: new Set(),
    tablesChanged: new Set(),
    chatEvent: new Set(),
    macDesktopStreamRecord: new Set(),
    macDesktopStreamEnded: new Set(),
    appControlStreamFrame: new Set(),
    appControlStreamEnded: new Set(),
    chatLaunchEvent: new Set(),
    botsEvent: new Set(),
    providerLoginsChanged: new Set(),
    accountProjectsChanged: new Set(),
    projectCatalog: new Set(),
    activeProjectChanged: new Set(),
  };

  constructor(options: {
    storage?: WebClientStorage;
    socketFactory?: WebSocketFactory;
    connection?: SyncConnection;
    transportOpenTimeoutMs?: number;
    authenticatedHelloTimeoutMs?: number;
    restorationTimeoutMs?: number;
    terminalInputAckTimeoutMs?: number;
    terminalInputMaxAttempts?: number;
    document?: Document | null;
  } = {}) {
    this.envStore = new WebClientEnvStore(options.storage ?? sharedDefaultIndexedDbStorage());
    this.connection = options.connection ?? new SyncConnection({
      socketFactory: options.socketFactory,
      transportOpenTimeoutMs: options.transportOpenTimeoutMs,
      authenticatedHelloTimeoutMs: options.authenticatedHelloTimeoutMs,
      document: options.document,
    });
    this.restorationTimeoutMs = Math.max(
      250,
      Math.floor(options.restorationTimeoutMs ?? DEFAULT_RESTORATION_TIMEOUT_MS),
    );
    this.terminalInputAckTimeoutMs = Math.max(
      50,
      Math.floor(options.terminalInputAckTimeoutMs ?? DEFAULT_TERMINAL_INPUT_ACK_TIMEOUT_MS),
    );
    this.terminalInputMaxAttempts = Math.max(
      1,
      Math.floor(options.terminalInputMaxAttempts ?? DEFAULT_TERMINAL_INPUT_MAX_ATTEMPTS),
    );
    this.lastTransportState = this.connection.getStatus().state;
    this.connection.on("statusChanged", (transportStatus) => {
      if (transportStatus.state === "connected" && this.lastTransportState !== "connected") {
        // A successful WebSocket hello only makes the restoration protocol
        // available. Cached app state remains mounted, but commands are held
        // until the catalog and stream registrations are restored below.
        this.readiness = "restoring";
        this.readinessError = null;
      } else if (transportStatus.state !== "connected" && this.lastTransportState === "connected") {
        this.readiness = "disconnected";
        noteProjectHostDisconnected(this);
      }
      this.lastTransportState = transportStatus.state;
      this.emitStatus();
    });
    this.connection.on("envelope", (envelope) => this.handleEnvelope(envelope));
    this.connection.on("helloOk", (payload) => {
      this.hostIdentity = { deviceId: payload.brain?.deviceId, deviceName: payload.brain?.deviceName };
      // A brain that answers a hello is back: only an install it still reports stays.
      this.setHostUpdating(hostUpdatingFromHealth(payload.hostHealth, Date.now()));
      applyProjectHostHello(payload.projectHost ?? null, this);
      // The host froze just before this reconnect: say so, or the drop reads
      // as this browser's network.
      announceHostStall({
        stall: hostStallFromHello(payload, Date.now()),
        machineKey: payload.brain?.deviceId,
        machineName: payload.brain?.deviceName,
      });
      // A project folder there is waiting on a permission prompt: say where.
      announceHostStorageWait({
        wait: hostStorageWaitFromHealth(payload.hostHealth, Date.now()),
        machineKey: payload.brain?.deviceId,
        machineName: payload.brain?.deviceName,
      });
      this.beginRestoration(payload);
    });
    this.connection.on("pairingRejected", ({ envId }) => {
      void this.removeEnvironment(envId);
    });
    this.connection.on("close", ({ code, reason }) => {
      this.ownProjectHeldAfterReassert = false;
      this.invalidateGeneration(new AdeSyncError(
        "Connection lost — outcome unknown. Check the current state before retrying.",
        "connection_lost_outcome_unknown",
        { closeCode: code, reason },
      ), { preserveTerminalInputs: true });
    });
    this.connection.on("brainStatus", (payload) => {
      this.hostIdentity = { deviceId: payload.brain?.deviceId, deviceName: payload.brain?.deviceName };
      this.emit("brainStatus", payload);
    });
    // Live: a folder there stops answering while this browser stays connected.
    this.connection.on("hostHealth", (payload) => {
      // The machine announces an install in the last push before it stops; a
      // push from an older host, without the key, says nothing about it.
      if (payload && typeof payload === "object" && "updating" in payload) {
        this.setHostUpdating(hostUpdatingFromHealth(payload, Date.now()));
      }
      announceHostStorageWait({
        wait: hostStorageWaitFromHealth(payload, Date.now()),
        machineKey: this.hostIdentity?.deviceId,
        machineName: this.hostIdentity?.deviceName,
      });
    });
    this.connection.on("tablesChanged", (tables) => this.emit("tablesChanged", tables));
    this.connection.on("projectCatalog", (payload) => {
      this.currentCatalog = payload;
      this.resolveProjectCatalog(payload, this.clientGeneration);
      this.emit("projectCatalog", payload);
      const openProject = payload.projects.find((project) => project.isOpen) ?? null;
      if (openProject && openProject.id === this.activeProjectId && this.ownProjectReassertedAtMs > 0) {
        this.ownProjectHeldAfterReassert = true;
      }
      // Moved away again after this browser asked for its project back, on the
      // same connection: another client wants this brain on its project. This
      // browser follows the brain, so the two do not keep moving it.
      const contested = openProject != null
        && this.activeProjectId != null
        && openProject.id !== this.activeProjectId
        && this.ownProjectHeldAfterReassert;
      if (contested) {
        this.ownProjectHeldAfterReassert = false;
        this.ownProjectReassertedAtMs = 0;
        if (this.ownProjectReassertTimer != null) {
          clearTimeout(this.ownProjectReassertTimer);
          this.ownProjectReassertTimer = null;
        }
        forwardSignalToSentry("web.sync_own_project_yielded", {}, "own_project_yielded", "info");
      }
      // Another client moved this brain to another project, or the brain
      // restarted on its default one. This browser keeps the project it shows
      // and asks the brain for it again.
      if (openProject && this.activeProjectId != null && openProject.id !== this.activeProjectId && !contested) {
        this.ensureHostOnOwnProject(payload);
      } else if (openProject && openProject.id !== this.activeProjectId) {
        const previousProjectId = this.activeProjectId;
        this.activeProjectId = openProject.id;
        if (this.readiness === "restoring") {
          this.rejectTerminalInputQueue(this.activeProjectChangedError());
        } else {
          this.advanceActiveProjectBoundary();
        }
        this.retireActiveProjectStreams();
        this.rebindForeignProjectStreams();
        this.publishActiveProjectBoundary(previousProjectId, openProject, payload);
      }
      if (this.readiness === "failed" && this.latestHello && this.connection.isConnected()) {
        this.beginRestoration({ ...this.latestHello, projects: payload.projects });
      }
    });
  }

  async pairWithAccountMachine(args: {
    machine: AdeAccountMachine;
    accessToken: string;
    accountSessionLease: WebAccountSessionLease;
    isAccountSessionLeaseCurrent: (lease: WebAccountSessionLease) => boolean;
    deviceName: string;
    relayBaseUrls?: readonly string[];
    getRelayAccountToken?: () => Promise<string>;
  }): Promise<WebClientEnvironmentRecord> {
    const accessToken = args.accessToken.trim();
    const accountOwnerUserId = args.accountSessionLease.userId.trim();
    this.relayAccess = {
      kind: "signed_in",
      userId: accountOwnerUserId,
      hostDeviceIds: args.machine.deviceId ? [args.machine.deviceId] : [],
      getAccessToken: args.getRelayAccountToken ?? (() => Promise.resolve(accessToken)),
    };
    const deviceName = args.deviceName.trim();
    const expectedHostDeviceId = args.machine.deviceId?.trim() ?? "";
    if (!accessToken) throw new AdeSyncError(`${BRAND.NAME} account sign-in is required.`, "account_signed_out");
    if (!accountOwnerUserId) throw new AdeSyncError("Sign in again to connect this machine.", "account_signed_out");
    if (!args.isAccountSessionLeaseCurrent(args.accountSessionLease)) {
      this.disconnect();
      throw new AdeSyncError(
        `Your ${BRAND.NAME} account changed while connecting. Sign in again.`,
        "account_session_changed",
      );
    }
    if (!expectedHostDeviceId) throw new AdeSyncError("That machine is missing a stable device id.", "invalid_machine");
    if (!deviceName) throw new AdeSyncError("Browser device name is required.", "invalid_device_name");

    // Clerk bearer credentials are allowed only on an exact WSS relay URL
    // supplied by the verified account directory. Direct/LAN routes are saved
    // below only after the host returns an ordinary paired secret.
    const accountRelayEndpoints = accountMachineSecureSyncEndpoints(
      args.machine,
      args.relayBaseUrls,
    );
    if (accountRelayEndpoints.length === 0) {
      throw new AdeSyncError(
        "That machine has no directory-verified secure relay route.",
        "secure_relay_unavailable",
      );
    }
    const savedCandidate = await this.envStore.findByHostDeviceId(expectedHostDeviceId);
    const existing = savedCandidate?.accountOwnerUserId == null
      || savedCandidate.accountOwnerUserId === accountOwnerUserId
      ? savedCandidate
      : null;
    const selectedEnvIdBeforePairing = this.selectedEnvId;
    const sameTarget = Boolean(existing && this.selectedEnvId === existing.envId)
      || (Boolean(expectedHostDeviceId) && this.hostIdentity?.deviceId === expectedHostDeviceId);
    if (!sameTarget) {
      this.setHostUpdating(null);
    }
    const dpopKeys = existing?.dpopKeys ?? await generateDpopKeyPair();
    const dpopPublicKeyX963 = existing?.dpopPublicKeyX963
      ?? await exportPublicKeyX963Base64(dpopKeys.publicKey);
    const localDeviceId = existing?.localDeviceId ?? uuid();
    const siteId = existing?.siteId ?? randomHex(16);
    const peer = {
      deviceId: localDeviceId,
      deviceName,
      platform: platformFromNavigator(),
      deviceType: "browser" as const,
      siteId,
      dbVersion: 0,
      capabilities: [],
    };
    const pairedRoutes = accountMachinePairedSyncEndpoints(
      args.machine,
      args.relayBaseUrls,
    );
    const validatedDirectUrls = pairedRoutes.flatMap((candidate) => {
      try {
        const url = new URL(candidate);
        return url.protocol === "ws:" ? [url] : [];
      } catch {
        return [];
      }
    });
    const directPort = validatedDirectUrls[0]
      ? Number.parseInt(validatedDirectUrls[0].port || "80", 10)
      : 0;
    const addressCandidates = validatedDirectUrls
      .filter((url) => Number.parseInt(url.port || "80", 10) === directPort)
      .map((url) => ({
        host: url.hostname.replace(/^\[|\]$/g, ""),
        kind: isTailnetHostname(url.hostname) ? "tailscale" as const : "lan" as const,
      }));
    const paired = await this.connection.pairWithAccount({
      endpoints: accountRelayEndpoints.map((url) => ({
        url,
        kind: "relay" as const,
        dialable: true,
      })),
      peer,
      accountToken: accessToken,
      relayAccountTokenProvider: args.getRelayAccountToken,
      createDpop: async () => await signDpopProof({
        privateKey: dpopKeys.privateKey,
        publicKeyX963Base64: dpopPublicKeyX963,
        deviceId: localDeviceId,
        secret: accessToken,
      }),
      expectedHostDeviceId,
      existingPairing: existing
        ? { deviceId: existing.pairedDeviceId, secret: existing.secret }
        : null,
      buildEnvironment: (helloOk, endpoint, pairing) => {
        const explicitWssEndpoints = [...new Set([
          ...pairedRoutes.filter((candidate) => candidate.startsWith("wss://")),
          endpoint,
          ...(helloOk.cloudRelayWssUrl?.startsWith("wss://") ? [helloOk.cloudRelayWssUrl] : []),
        ])];
        return {
          envId: existing?.envId ?? uuid(),
          machineName: accountMachineDisplayName(args.machine) ?? helloOk.brain.deviceName,
          hostDeviceId: expectedHostDeviceId,
          accountOwnerUserId: existing?.accountOwnerUserId == null && existing
            ? null
            : accountOwnerUserId,
          relayUrl: helloOk.cloudRelayWssUrl ?? endpoint,
          machineKeyUrl: endpoint,
          addressCandidates,
          explicitWssEndpoints,
          port: directPort,
          pairedDeviceId: pairing.deviceId,
          secret: pairing.secret,
          dpopKeys,
          dpopPublicKeyX963,
          siteId,
          localDeviceId,
          localDeviceName: deviceName,
          createdAt: existing?.createdAt ?? nowIso(),
          lastConnectedAt: nowIso(),
          lastGoodEndpoint: endpoint,
          activeProjectId: existing?.activeProjectId ?? null,
          hostIdentity: {
            deviceId: helloOk.brain.deviceId,
            siteId: helloOk.brain.siteId,
            name: helloOk.brain.deviceName,
            platform: helloOk.brain.platform,
            deviceType: helloOk.brain.deviceType,
          },
        };
      },
    });
    const accountSessionChangedError = () => new AdeSyncError(
      `Your ${BRAND.NAME} account changed while connecting. Sign in again.`,
      "account_session_changed",
    );
    const accountSessionIsCurrent = () => args.isAccountSessionLeaseCurrent(
      args.accountSessionLease,
    );
    const rollbackSavedEnvironment = async () => {
      if (existing?.accountOwnerUserId == null && existing) {
        await this.envStore.saveEnvironment(existing);
        await this.envStore.setSelectedEnvId(
          selectedEnvIdBeforePairing === existing.envId ? existing.envId : null,
        );
        return;
      }
      await this.envStore.removeEnvironment(paired.environment.envId);
    };
    if (!accountSessionIsCurrent()) {
      this.disconnect();
      throw accountSessionChangedError();
    }
    // A computer paired again keeps the project this browser had there; only
    // a first pairing takes the brain's open project.
    paired.environment.activeProjectId = paired.environment.activeProjectId
      ?? openProjectFromCatalog(paired.helloOk.projects)
      ?? null;
    if (!accountSessionIsCurrent()) {
      this.disconnect();
      throw accountSessionChangedError();
    }
    await this.envStore.saveEnvironment(paired.environment);
    if (!accountSessionIsCurrent()) {
      this.disconnect();
      await rollbackSavedEnvironment();
      throw accountSessionChangedError();
    }
    await this.envStore.setSelectedEnvId(paired.environment.envId);
    if (!accountSessionIsCurrent()) {
      this.disconnect();
      await rollbackSavedEnvironment();
      throw accountSessionChangedError();
    }
    this.selectedEnvId = paired.environment.envId;
    this.activeProjectId = paired.environment.activeProjectId ?? null;
    await this.awaitCurrentRestoration();
    if (this.currentCatalog) this.ensureHostOnOwnProject(this.currentCatalog);
    this.emitStatus();
    return paired.environment;
  }

  /**
   * Keeps each saved computer's Tailscale HTTPS routes in step with the
   * account directory. A browser learns a computer's routes when it pairs, so
   * one paired before the computer published `wss://<name>.ts.net:<port>`
   * would otherwise go through ADE Relay forever. Only routes the verified
   * directory lists, only for computers this browser already paired with.
   */
  async adoptDirectoryTailnetRoutes(
    machines: readonly AdeAccountMachine[],
    ownerUserId: string | null,
    relayBaseUrls: readonly string[] = [],
  ): Promise<void> {
    const isTailnetWss = (url: string) => {
      try {
        const parsed = new URL(url);
        return parsed.protocol === "wss:" && isTailnetHostname(parsed.hostname);
      } catch {
        return false;
      }
    };
    for (const machine of machines) {
      const hostDeviceId = machine.deviceId?.trim();
      if (!hostDeviceId) continue;
      const environment = await this.envStore.findByHostDeviceId(hostDeviceId);
      // Same rule as account pairing: never touch another account's computer.
      if (!environment) continue;
      if (environment.accountOwnerUserId != null && environment.accountOwnerUserId !== ownerUserId) continue;
      const directoryRoutes = accountMachinePairedSyncEndpoints(machine, relayBaseUrls).filter(isTailnetWss);
      // Through the persistence queue, reading the record inside it, so a
      // connect saving a new secret or last-good route at the same time wins.
      await this.persistCurrentEnvironment((current) => {
        const saved = current.explicitWssEndpoints ?? [];
        const next = [...saved.filter((url) => !isTailnetWss(url)), ...directoryRoutes];
        const unchanged = next.length === saved.length && next.every((url, index) => url === saved[index]);
        return unchanged ? current : { ...current, explicitWssEndpoints: next };
      }, environment.envId);
    }
  }

  async removeAccountOwnedEnvironments(ownerUserId: string): Promise<string[]> {
    await this.drainEnvironmentPersistence();
    const removedIds = await this.envStore.removeAccountOwnedEnvironments(ownerUserId);
    return await this.finishAccountEnvironmentRemoval(removedIds);
  }

  async pruneAccountOwnedEnvironments(
    currentOwnerUserId: string | null,
  ): Promise<WebClientEnvironmentPruneResult> {
    await this.drainEnvironmentPersistence();
    const result = await this.envStore.pruneAccountOwnedEnvironments(
      currentOwnerUserId,
    );
    await this.finishAccountEnvironmentRemoval(result.removedIds);
    return result;
  }

  private async finishAccountEnvironmentRemoval(
    removedIds: string[],
  ): Promise<string[]> {
    if (!this.selectedEnvId || !removedIds.includes(this.selectedEnvId)) {
      return removedIds;
    }
    this.disconnect();
    this.selectedEnvId = null;
    this.activeProjectId = null;
    await this.envStore.setSelectedEnvId(null);
    this.emitStatus();
    return removedIds;
  }

  /**
   * `firstEndpoint` is a route to dial before the others, for this dial only:
   * the one a connection that was just closed on purpose was using. The usual
   * order tries a direct route before ADE Relay, which is right for a new
   * connection and costs up to 20 seconds per dead route on a re-dial.
   */
  async connect(
    envId: string,
    relayAccess: WebRelayAccess = SIGNED_OUT_RELAY_ACCESS,
    firstEndpoint: string | null = null,
    options: { preserveTerminalInputs?: boolean } = {},
  ): Promise<void> {
    const environment = await this.envStore.getEnvironment(envId);
    if (!environment) throw new AdeSyncError(`Unknown ${BRAND.NAME} web-client environment: ${envId}`, "unknown_environment");
    const originalEndpoints = deriveBrowserSyncEndpoints({ environment });
    const authorizedEndpoints = filterEnvironmentEndpoints(environment, originalEndpoints, relayAccess);
    requireDialableAuthorizedEndpoint(originalEndpoints, authorizedEndpoints);
    const endpoints = firstEndpoint
      ? [
          ...authorizedEndpoints.filter((candidate) => candidate.url === firstEndpoint),
          ...authorizedEndpoints.filter((candidate) => candidate.url !== firstEndpoint),
        ]
      : authorizedEndpoints;
    const previousEnvId = this.selectedEnvId;
    this.relayAccess = relayAccess;
    this.selectedEnvId = envId;
    this.activeProjectId = environment.activeProjectId ?? null;
    this.currentCatalog = null;
    if (previousEnvId !== envId) {
      this.setHostUpdating(null);
    }
    this.invalidateGeneration(new AdeSyncError("Connection replaced.", "disconnected"), options);
    await this.envStore.setSelectedEnvId(envId);
    await this.connection.connect(
      environment,
      endpoints,
      relayAccess.kind === "signed_in" ? relayAccess.getAccessToken : undefined,
    ).catch(mapRelayAuthError);
    await this.awaitCurrentRestoration();
  }

  disconnect(): void {
    this.connection.disconnect({ reconnect: false });
    this.relayAccess = SIGNED_OUT_RELAY_ACCESS;
    this.currentCatalog = null;
    this.latestHello = null;
    this.hostUpdating = null;
    this.invalidateGeneration(new AdeSyncError(`Disconnected from ${BRAND.NAME} machine.`, "disconnected"));
    this.emitStatus();
  }

  async switchEnvironment(
    envId: string,
    relayAccess: WebRelayAccess = SIGNED_OUT_RELAY_ACCESS,
  ): Promise<void> {
    this.disconnect();
    await this.connect(envId, relayAccess);
  }

  async listEnvironments(): Promise<WebClientEnvironmentRecord[]> {
    return await this.envStore.listEnvironments();
  }

  async removeEnvironment(envId: string): Promise<void> {
    if (this.selectedEnvId === envId) {
      this.disconnect();
      this.selectedEnvId = null;
      this.activeProjectId = null;
    }
    await this.drainEnvironmentPersistence();
    await this.envStore.removeEnvironment(envId);
    this.emitStatus();
  }

  getStatus(): AdeSyncClientStatus {
    const transportStatus = this.connection.getStatus();
    const state = transportStatus.state === "connected"
      ? this.readiness === "ready"
        ? "connected"
        : this.readiness === "failed"
          ? "error"
          : "restoring"
      : transportStatus.state;
    return {
      ...transportStatus,
      state,
      error: this.readiness === "failed"
        ? this.readinessError?.message ?? "Can't reach this computer."
        : transportStatus.error,
      activeProjectId: this.activeProjectId,
      selectedEnvId: this.selectedEnvId,
      readiness: this.readiness,
    };
  }

  /**
   * True while the transport reads "error" only because one dial round failed
   * on every route, and it will dial again on its own. A refusal (a host or
   * relay that turned this browser down) stops the dialing, so it reads false.
   */
  isRetryingDial(): boolean {
    return this.connection.getStatus().state === "error" && this.connection.willReconnect();
  }

  subscribe(listener: (status: AdeSyncClientStatus) => void): () => void {
    return this.on("status", listener);
  }

  async sendCommand(
    action: SyncRemoteCommandAction | (string & {}),
    args: Record<string, unknown>,
    opts: SendCommandOptions = {},
  ): Promise<unknown> {
    const generation = this.requireReadyGeneration();
    const commandId = uuid();
    const projectId = opts.projectId ?? this.activeProjectId;
    const promise = new Promise<unknown>((resolve, reject) => {
      const pending: PendingCommand = {
        commandId,
        acked: false,
        onAccepted: opts.onAccepted,
        resolve,
        reject,
        generation,
        timer: setTimeout(() => {
          this.pendingCommands.delete(commandId);
          reject(new AdeSyncError("Timed out waiting for remote command result.", "timeout"));
        }, opts.timeoutMs ?? longRunningCommandTimeout(action, args) ?? DEFAULT_REQUEST_TIMEOUT_MS),
      };
      this.pendingCommands.set(commandId, pending);
    });
    try {
      this.connection.send({
        type: "command",
        requestId: commandId,
        projectId,
        payload: {
          commandId,
          projectId,
          action,
          args,
        },
      });
    } catch (error) {
      this.rejectPending(this.pendingCommands, commandId, this.connectionError(error));
    }
    return await promise;
  }

  async requestFile<TAction extends SupportedFileAction>(
    action: TAction,
    args: FileArgsFor<TAction>,
    opts: FileRequestOptions = {},
  ): Promise<unknown> {
    const generation = this.requireReadyGeneration();
    const requestId = uuid();
    const promise = new Promise<unknown>((resolve, reject) => {
      const pending: PendingRequest<unknown> = {
        resolve,
        reject,
        generation,
        timer: setTimeout(() => timeout(pending, this.pendingFiles, requestId), opts.timeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS),
      };
      this.pendingFiles.set(requestId, pending);
    });
    try {
      this.connection.send({
        type: "file_request",
        requestId,
        projectId: opts.projectId ?? this.activeProjectId,
        payload: { action, args } as SyncFileRequest,
      });
    } catch (error) {
      this.rejectPending(this.pendingFiles, requestId, this.connectionError(error));
    }
    return await promise;
  }

  subscribeChat(sessionId: string, opts: Omit<SyncChatSubscribePayload, "sessionId" | "sinceSeq"> = {}, handlers: ChatHandlers = {}): () => void {
    const existing = this.chatSubscriptions.get(sessionId);
    const subscription: ChatSubscription = {
      payload: { ...opts, sessionId },
      handlers,
      sinceSeq: existing?.sinceSeq ?? null,
      bindsActiveProject: opts.projectId == null && opts.chatScope !== "personal" && opts.chatScope !== "bot",
    };
    this.chatSubscriptions.set(sessionId, subscription);
    if (!this.streamSubscriptionsPaused) this.sendChatSubscribe(subscription);
    return () => this.unsubscribeChat(sessionId);
  }

  unsubscribeChat(sessionId: string): void {
    const subscription = this.chatSubscriptions.get(sessionId);
    this.chatSubscriptions.delete(sessionId);
    if (!subscription || !this.connection.isConnected()) return;
    this.connection.send({
      type: "chat_unsubscribe",
      projectId: subscription.bindsActiveProject
        ? this.activeProjectId
        : subscription.payload.projectId ?? null,
      payload: {
        sessionId,
        projectId: subscription.payload.projectId,
        projectRootPath: subscription.payload.projectRootPath,
        // A scout's chat is named by its scout, as its subscribe was.
        ...(subscription.payload.chatScope === "bot" ? { chatScope: "bot" as const, botId: subscription.payload.botId } : {}),
      },
    });
  }

  subscribeTerminal(sessionId: string, opts: { maxBytes?: number } = {}, handlers: TerminalHandlers = {}): () => void {
    const existing = this.terminalSubscriptions.get(sessionId);
    const subscription: TerminalSubscription = {
      sessionId,
      maxBytes: opts.maxBytes,
      handlers,
      sinceOffset: existing?.sinceOffset ?? null,
      recoveryInFlight: existing?.recoveryInFlight ?? false,
    };
    this.terminalSubscriptions.set(sessionId, subscription);
    if (!this.streamSubscriptionsPaused) this.sendTerminalSubscribe(subscription);
    return () => this.unsubscribeTerminal(sessionId);
  }

  unsubscribeTerminal(sessionId: string): void {
    this.terminalSubscriptions.delete(sessionId);
    if (!this.connection.isConnected()) return;
    this.connection.send({
      type: "terminal_unsubscribe",
      projectId: this.activeProjectId,
      payload: { sessionId },
    });
  }

  async sendTerminalInput(sessionId: string, data: string): Promise<void> {
    const generation = this.requireReadyGeneration();
    if (!this.terminalInputAcksSupported()) {
      // Older hosts do not expose a dedupe/ACK contract. Preserve their
      // original best-effort payload exactly, including the absence of an id.
      this.connection.send({
        type: "terminal_input",
        projectId: this.activeProjectId,
        payload: { sessionId, data },
      });
      return;
    }

    const byteLength = terminalUtf8Bytes(data).byteLength;
    if (
      this.terminalInputQueue.length >= MAX_QUEUED_TERMINAL_INPUTS
      || this.terminalInputQueueBytes + byteLength > MAX_QUEUED_TERMINAL_INPUT_BYTES
    ) {
      throw new AdeSyncError(
        "Terminal input is waiting for this computer to catch up. Try again in a moment.",
        "terminal_input_queue_full",
      );
    }

    const promise = new Promise<void>((resolve, reject) => {
      this.terminalInputQueue.push({
        inputId: uuid(),
        sessionId,
        data,
        byteLength,
        attempts: 0,
        attemptGeneration: generation,
        firstSentAtMs: null,
        retryWindowMs: this.terminalInputRetryWindowMs(),
        timer: null,
        deadlineTimer: null,
        resolve,
        reject,
      });
      this.terminalInputQueueBytes += byteLength;
    });
    this.pumpTerminalInputQueue();
    return promise;
  }

  sendTerminalResize(sessionId: string, cols: number, rows: number): void {
    this.requireReadyGeneration();
    this.connection.send({
      type: "terminal_resize",
      projectId: this.activeProjectId,
      payload: { sessionId, cols, rows },
    });
  }

  async requestTerminalHistory(payload: SyncTerminalHistoryRequestPayload, timeoutMs = DEFAULT_REQUEST_TIMEOUT_MS): Promise<SyncTerminalHistoryResponsePayload> {
    const generation = this.requireReadyGeneration();
    const requestId = uuid();
    const promise = new Promise<SyncTerminalHistoryResponsePayload>((resolve, reject) => {
      const pending: PendingRequest<SyncTerminalHistoryResponsePayload> = {
        resolve,
        reject,
        generation,
        timer: setTimeout(() => timeout(pending, this.pendingTerminalHistory, requestId), timeoutMs),
      };
      this.pendingTerminalHistory.set(requestId, pending);
    });
    try {
      this.connection.send({
        type: "terminal_history",
        requestId,
        projectId: this.activeProjectId,
        payload,
      });
    } catch (error) {
      this.rejectPending(this.pendingTerminalHistory, requestId, this.connectionError(error));
    }
    return await promise;
  }

  async getProjectCatalog(timeoutMs = DEFAULT_REQUEST_TIMEOUT_MS): Promise<SyncProjectCatalogPayload> {
    if (this.currentCatalog) return this.currentCatalog;
    this.requireReadyGeneration();
    return await this.requestProjectCatalog(timeoutMs);
  }

  private async requestProjectCatalog(timeoutMs = DEFAULT_REQUEST_TIMEOUT_MS): Promise<SyncProjectCatalogPayload> {
    const generation = this.clientGeneration;
    const shouldSendRequest = this.pendingProjectCatalog.length === 0;
    const promise = new Promise<SyncProjectCatalogPayload>((resolve, reject) => {
      const pending: PendingRequest<SyncProjectCatalogPayload> = {
        resolve,
        reject,
        generation,
        timer: setTimeout(() => {
          const index = this.pendingProjectCatalog.indexOf(pending);
          if (index >= 0) this.pendingProjectCatalog.splice(index, 1);
          reject(new AdeSyncError("Timed out waiting for project catalog.", "timeout"));
        }, timeoutMs),
      };
      this.pendingProjectCatalog.push(pending);
    });
    if (shouldSendRequest) {
      try {
        this.connection.send({
          type: "project_catalog_request",
          requestId: uuid(),
          payload: {},
        });
      } catch (error) {
        this.rejectPendingProjectCatalog(error instanceof Error ? error : new Error(String(error)));
      }
    }
    return await promise;
  }

  private readonly pendingProjectClones = new Map<string, PendingRequest<SyncProjectActionResultPayload>>();
  private readonly pendingDefaultParentDirs = new Map<string, PendingRequest<SyncProjectDefaultParentDirPayload>>();

  /** Clones a repository on this machine (`project_clone_request`, as the phone sends it). Waits up to 10 minutes. */
  async requestProjectClone(input: CloneProjectInput): Promise<SyncProjectActionResultPayload> {
    return await this.sendProjectAction(this.pendingProjectClones, { type: "project_clone_request", payload: input }, 10 * 60_000);
  }

  /** The folder this machine clones into by default (`project_default_parent_dir_request`). */
  async requestDefaultParentDir(): Promise<SyncProjectDefaultParentDirPayload> {
    return await this.sendProjectAction(this.pendingDefaultParentDirs, { type: "project_default_parent_dir_request", payload: {} }, DEFAULT_REQUEST_TIMEOUT_MS);
  }

  private async sendProjectAction<T>(
    requests: Map<string, PendingRequest<T>>,
    envelope: Pick<SyncProjectCloneRequestEnvelope, "type" | "payload"> | Pick<SyncProjectDefaultParentDirRequestEnvelope, "type" | "payload">,
    timeoutMs: number,
  ): Promise<T> {
    const generation = this.requireReadyGeneration();
    const requestId = uuid();
    const promise = new Promise<T>((resolve, reject) => {
      const pending: PendingRequest<T> = {
        resolve,
        reject,
        generation,
        timer: setTimeout(() => timeout(pending, requests, requestId), timeoutMs),
      };
      requests.set(requestId, pending);
    });
    try {
      this.connection.send({ ...envelope, requestId });
    } catch (error) {
      this.rejectPending(requests, requestId, this.connectionError(error));
    }
    return await promise;
  }

  private resolveProjectAction<T>(requests: Map<string, PendingRequest<T>>, requestId: string | null, payload: T): void {
    if (!requestId) return;
    // Machine-wide, not the open project's: a project change keeps it, and a
    // lost connection rejects it (its request id is never answered twice).
    const pending = requests.get(requestId);
    if (!pending) return;
    clearTimeout(pending.timer);
    requests.delete(requestId);
    pending.resolve(payload);
  }

  /**
   * `rootPath` is optional and additive: the host resolver already accepts
   * either identity, and an Activity item carries the owning machine's local
   * project uuid, which the host's registry cannot match by id alone.
   */
  async switchProject(
    projectId: string,
    rootPath: string | null = null,
  ): Promise<SyncProjectSwitchResultPayload> {
    // A reassert in flight ends with a re-dial that rejects every pending
    // request, this one too. The person's choice waits for it, then wins.
    const reassert = this.ownProjectReassert;
    if (reassert) await reassert;
    return await this.sendProjectSwitch(projectId, rootPath);
  }

  private async sendProjectSwitch(
    projectId: string,
    rootPath: string | null = null,
  ): Promise<SyncProjectSwitchResultPayload> {
    const generation = this.requireReadyGeneration();
    const requestId = uuid();
    const promise = new Promise<SyncProjectSwitchResultPayload>((resolve, reject) => {
      const pending: PendingRequest<SyncProjectSwitchResultPayload> = {
        resolve,
        reject,
        generation,
        timer: setTimeout(() => timeout(pending, this.pendingProjectSwitches, requestId), DEFAULT_REQUEST_TIMEOUT_MS),
      };
      this.pendingProjectSwitches.set(requestId, pending);
    });
    try {
      this.connection.send({
        type: "project_switch_request",
        requestId,
        payload: { projectId, ...(rootPath ? { rootPath } : {}) },
      });
    } catch (error) {
      this.rejectPending(this.pendingProjectSwitches, requestId, this.connectionError(error));
    }
    const result = await promise;
    if (result.ok) {
      const envId = this.selectedEnvId;
      const previousProjectId = this.activeProjectId;
      // The route this connection is on works right now: the re-dial below
      // starts with it instead of walking the direct routes again.
      const liveEndpoint = this.connection.getStatus().endpoint ?? null;
      this.streamSubscriptionsPaused = true;
      try {
        this.activeProjectId = result.project?.id ?? projectId;
        if (envId) {
          this.connection.disconnect({ reconnect: false, code: 1000, reason: "Project switch" });
          this.currentCatalog = null;
        }
        // The project in front did not change (the brain was asked to host
        // this browser's project again): its chat and terminal streams stay,
        // and the next hello subscribes them again. Typed terminal input waits
        // for that reconnect too, instead of failing.
        const sameProject = this.activeProjectId === previousProjectId;
        this.invalidateGeneration(
          new AdeSyncError("Project connection changed.", "disconnected"),
          { preserveTerminalInputs: sameProject && envId != null },
        );
        if (!sameProject) this.retireActiveProjectStreams();
        await this.persistCurrentEnvironment((environment) => ({
          ...environment,
          port: result.connection?.port ?? environment.port,
          addressCandidates: result.connection?.addressCandidates ?? environment.addressCandidates,
          hostIdentity: result.connection?.hostIdentity ?? environment.hostIdentity,
          activeProjectId: this.activeProjectId,
        }));
        if (envId) {
          await this.connect(envId, this.relayAccess, liveEndpoint, { preserveTerminalInputs: sameProject });
        }
      } finally {
        this.streamSubscriptionsPaused = false;
      }
    }
    return result;
  }

  /** The install the machine last announced, or null (see `hostUpdating`). */
  getHostUpdating(): RemoteRuntimeHostUpdating | null {
    return this.hostUpdating;
  }

  /** Records a change of announcement (`hostUpdatingChangeKey`). */
  private setHostUpdating(next: RemoteRuntimeHostUpdating | null): void {
    if (hostUpdatingChangeKey(next) === hostUpdatingChangeKey(this.hostUpdating)) return;
    this.hostUpdating = next;
    this.emitStatus();
  }

  /** The ADE version the connected machine's brain reported in its hello; null before one. */
  getBrainAppVersion(): string | null {
    return this.latestHello?.brain.appVersion?.trim() || null;
  }

  getCommandDescriptors(): SyncRemoteCommandDescriptor[] {
    return this.latestHello?.features.commandRouting.actions ?? [];
  }

  onBrainStatus(listener: (payload: SyncBrainStatusPayload) => void): () => void {
    return this.on("brainStatus", listener);
  }

  onTablesChanged(listener: (tables: Set<string>) => void): () => void {
    return this.on("tablesChanged", listener);
  }

  onChatEvent(listener: (payload: SyncChatEventPayload) => void): () => void {
    return this.on("chatEvent", listener);
  }

  onMacDesktopStreamRecord(listener: (payload: SyncMacDesktopStreamRecordPayload) => void): () => void {
    return this.on("macDesktopStreamRecord", listener);
  }

  onMacDesktopStreamEnded(listener: (payload: SyncMacDesktopStreamEndedPayload) => void): () => void {
    return this.on("macDesktopStreamEnded", listener);
  }

  onAppControlStreamFrame(listener: (payload: SyncAppControlStreamFramePayload) => void): () => void {
    return this.on("appControlStreamFrame", listener);
  }

  onAppControlStreamEnded(listener: (payload: SyncAppControlStreamEndedPayload) => void): () => void {
    return this.on("appControlStreamEnded", listener);
  }

  /**
   * The host serves App Control live frames. There is no feature bit: the
   * command is registered only when the host built the frame fan-out.
   */
  supportsAppControlStream(): boolean {
    return (this.latestHello?.features.commandRouting?.actions ?? [])
      .some((descriptor) => descriptor.action === "appControl.streamSubscribe");
  }

  /**
   * Both halves of the live Mac Desktop contract: the hello feature bit and
   * the subscribe command the next call would invoke. Either one missing keeps
   * the still-image fallback, which is the safe direction.
   */
  supportsMacDesktopStream(): boolean {
    if (this.latestHello?.features.macDesktopStream !== true) return false;
    return (this.latestHello.features.commandRouting?.actions ?? [])
      .some((descriptor) => descriptor.action === "macDesktop.streamSubscribe");
  }

  /**
   * Both halves of web takeover: the hello feature bit and the takeControl
   * command the pane is about to invoke. Either one missing keeps the
   * watch-only pane and its "control from the desktop" line.
   */
  supportsMacDesktopControl(): boolean {
    if (this.latestHello?.features.macDesktopControl !== true) return false;
    return (this.latestHello.features.commandRouting?.actions ?? [])
      .some((descriptor) => descriptor.action === "macDesktop.takeControl");
  }

  /** New-lane launch updates the host pushes as `chat_launch_event` envelopes. */
  onChatLaunchEvent(listener: (payload: ChatLaunchEvent) => void): () => void {
    return this.on("chatLaunchEvent", listener);
  }

  /** A scout's change the host pushes as a `bots_event` envelope (DAEX Scouts). */
  onBotsEvent(listener: (event: BotEvent) => void): () => void {
    return this.on("botsEvent", listener);
  }

  /** The host's provider sign-ins changed (`provider_logins_changed`): read `providerLogins.status` again. */
  onProviderLoginsChanged(listener: () => void): () => void {
    return this.on("providerLoginsChanged", () => listener());
  }

  /** The host read a changed account project list (`account_projects_changed`): read the list again. */
  onAccountProjectsChanged(listener: () => void): () => void {
    return this.on("accountProjectsChanged", () => listener());
  }

  onProjectCatalog(listener: (payload: SyncProjectCatalogPayload) => void): () => void {
    return this.on("projectCatalog", listener);
  }

  onActiveProjectChanged(listener: (payload: AdeSyncActiveProjectChange) => void): () => void {
    return this.on("activeProjectChanged", listener);
  }

  dispose(): void {
    this.disconnect();
    if (this.ownProjectReassertTimer != null) clearTimeout(this.ownProjectReassertTimer);
    this.ownProjectReassertTimer = null;
    this.connection.dispose();
    // A disposed client must not keep answering for the recovery store — but
    // only if it is the one bound. Disposing a background session must leave
    // the active machine's Fix and Retry armed.
    releaseProjectHostRecoveryClient(this);
    for (const listeners of Object.values(this.listeners)) listeners.clear();
  }

  private beginRestoration(payload: SyncHelloOkPayload): void {
    this.rejectAllPending(new AdeSyncError(
      "Connection changed before the request completed.",
      "connection_lost_outcome_unknown",
    ));
    const generation = ++this.clientGeneration;
    this.readiness = "restoring";
    this.readinessError = null;
    this.latestHello = payload;
    if (!this.terminalInputAcksSupported() && this.terminalInputQueue.length > 0) {
      this.rejectTerminalInputQueue(new AdeSyncError(
        "The reconnected computer cannot safely confirm pending terminal input.",
        "terminal_input_ack_unavailable",
      ));
    }
    const previousProjectId = this.activeProjectId;
    // A reconnect never moves this browser to another project: a restarted
    // brain hosts its own default (ADE_PROJECT_ROOT, or its newest project),
    // and a brain whose project host is not up yet has no open project at
    // all. Only a client with no project of its own takes a default.
    const restoredProject = previousProjectId != null
      ? payload.projects?.find((project) => project.id === previousProjectId) ?? null
      : payload.projects?.find((project) => project.isOpen) ?? payload.projects?.[0] ?? null;
    const crossedProjectBoundary = Boolean(
      restoredProject && restoredProject.id !== previousProjectId,
    );
    if (restoredProject && crossedProjectBoundary) {
      this.activeProjectId = restoredProject.id;
      this.retireActiveProjectStreams();
      this.rejectTerminalInputQueue(this.activeProjectChangedError());
    }

    const restoration = (async () => {
      if (payload.projects !== undefined) {
        const catalog = { projects: payload.projects } satisfies SyncProjectCatalogPayload;
        this.currentCatalog = catalog;
        this.resolveProjectCatalog(catalog, generation);
        if (restoredProject && crossedProjectBoundary) {
          this.publishActiveProjectBoundary(previousProjectId, restoredProject, catalog);
        }
      } else {
        await this.requestProjectCatalog(this.restorationTimeoutMs);
      }

      // Local persistence is useful bookkeeping, not a connectivity barrier.
      // IndexedDB may be slow or unavailable in private/embedded contexts, so
      // do not let it hold an otherwise healthy live connection in restoring.
      void this.persistCurrentEnvironment((environment) => ({
        ...environment,
        activeProjectId: this.activeProjectId,
        lastConnectedAt: nowIso(),
        lastGoodEndpoint: this.connection.getStatus().endpoint,
      }), this.connection.getStatus().envId).catch(() => undefined);

      if (generation !== this.clientGeneration || !this.connection.isConnected()) {
        throw new AdeSyncError("Connection changed while restoring.", "disconnected");
      }
      // The host serializes inbound envelopes, so sending subscriptions before
      // marking the app ready guarantees a queued terminal_input cannot be
      // handled before its terminal_subscribe on this transport generation.
      this.resubscribeStreams();
      if (generation !== this.clientGeneration || !this.connection.isConnected()) {
        throw new AdeSyncError("Connection changed while restoring.", "disconnected");
      }
      this.readiness = "ready";
      this.readinessError = null;
      this.pumpTerminalInputQueue();
      this.emitStatus();
      if (this.currentCatalog) this.ensureHostOnOwnProject(this.currentCatalog);
    })();
    this.restorationPromise = restoration;
    void restoration.catch((error) => {
      if (generation !== this.clientGeneration) return;
      this.readiness = "failed";
      this.readinessError = error instanceof Error ? error : new Error(String(error));
      this.emitStatus();
    });
    this.emitStatus();
  }

  private async awaitCurrentRestoration(): Promise<void> {
    const restoration = this.restorationPromise ?? (await this.nextRestoration())?.restoration;
    if (!restoration) {
      throw new AdeSyncError("The computer connected without restoring the workspace.", "restoration_missing");
    }
    await restoration;
  }

  /**
   * The restoration of the next hello, when the link dropped after its hello
   * and is dialing again on its own. A first pairing saves the new computer
   * between its hello and this wait; a socket that closed in that gap (a new
   * computer hands it to its project host as soon as that host is up) used
   * to fail a connect that was seconds from working ("connected without
   * restoring the workspace", then fine on a second try). Null when nothing
   * is dialing, the dial gives up, or no hello comes in time.
   *
   * The restoration comes back boxed: a promise resolved with a promise
   * takes on that promise's result, and the caller needs the promise itself.
   */
  private nextRestoration(): Promise<{ restoration: Promise<void> } | null> {
    const state = this.connection.getStatus().state;
    if (state !== "connecting" && state !== "reconnecting") return Promise.resolve(null);
    // A drop between two dials passes through "disconnected"; these end the wait.
    const gaveUp = (next: string) => next === "idle" || next === "auth_failed" || next === "error";
    return new Promise((resolve) => {
      let done = false;
      let off: (() => void) | null = null;
      const finish = (restoration: Promise<void> | null) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        off?.();
        resolve(restoration ? { restoration } : null);
      };
      const timer = setTimeout(() => finish(this.restorationPromise), this.restorationTimeoutMs);
      off = this.on("status", () => {
        if (this.restorationPromise) {
          finish(this.restorationPromise);
          return;
        }
        if (!gaveUp(this.connection.getStatus().state)) return;
        // A failed dial reports "error" and then, in the same turn, schedules
        // the next one; give up only when nothing was scheduled.
        queueMicrotask(() => {
          if (this.restorationPromise) finish(this.restorationPromise);
          else if (gaveUp(this.connection.getStatus().state)) finish(null);
        });
      });
      if (done) off();
    });
  }

  private handleEnvelope(envelope: SyncEnvelope): void {
    switch (envelope.type) {
      case "terminal_input_ack":
        this.handleTerminalInputAck(envelope.payload as SyncTerminalInputAckPayload);
        break;
      case "command_ack":
        this.handleCommandAck(envelope.payload as SyncCommandAckPayload);
        break;
      case "command_result":
        this.handleCommandResult(envelope.payload as SyncCommandResultPayload);
        break;
      case "file_response":
        this.handleFileResponse(envelope.requestId ?? null, envelope.payload as SyncFileResponsePayload);
        break;
      case "chat_subscribe":
        this.handleChatSnapshot(envelope.payload as SyncChatSubscribeSnapshotPayload);
        break;
      case "chat_event":
        this.handleChatEvent(envelope.payload as SyncChatEventPayload);
        break;
      case "macDesktop.streamRecord":
        this.emit("macDesktopStreamRecord", envelope.payload as SyncMacDesktopStreamRecordPayload);
        break;
      case "macDesktop.streamEnded":
        this.emit("macDesktopStreamEnded", envelope.payload as SyncMacDesktopStreamEndedPayload);
        break;
      case "appControl.streamFrame":
        this.emit("appControlStreamFrame", envelope.payload as SyncAppControlStreamFramePayload);
        break;
      case "appControl.streamEnded":
        this.emit("appControlStreamEnded", envelope.payload as SyncAppControlStreamEndedPayload);
        break;
      case "terminal_snapshot":
        this.handleTerminalSnapshot(envelope.payload as SyncTerminalSnapshotPayload);
        break;
      case "terminal_data":
        this.handleTerminalData(envelope.payload as SyncTerminalDataPayload);
        break;
      case "terminal_exit": {
        const payload = envelope.payload as { sessionId?: string };
        if (payload.sessionId) this.terminalSubscriptions.get(payload.sessionId)?.handlers.exit?.(envelope.payload);
        break;
      }
      case "terminal_history":
        this.handleTerminalHistory(envelope.requestId ?? null, envelope.payload as SyncTerminalHistoryResponsePayload);
        break;
      case "project_switch_result":
        this.handleProjectSwitchResult(envelope.requestId ?? null, envelope.payload as SyncProjectSwitchResultPayload);
        break;
      case "project_clone_result":
        this.resolveProjectAction(this.pendingProjectClones, envelope.requestId ?? null, envelope.payload as SyncProjectActionResultPayload);
        break;
      case "project_default_parent_dir":
        this.resolveProjectAction(this.pendingDefaultParentDirs, envelope.requestId ?? null, envelope.payload as SyncProjectDefaultParentDirPayload);
        break;
      case "chat_launch_event": {
        // Typed, but still wire data from a host of any version: validate before fanning out.
        const event = decodeChatLaunchEventPayload(envelope.payload);
        if (event) this.emit("chatLaunchEvent", event);
        break;
      }
      case "bots_event": {
        // Wire data from a host of any version: only the two shapes this build reads.
        const event = decodeBotsEventPayload(envelope.payload);
        if (event) this.emit("botsEvent", event);
        break;
      }
      case "provider_logins_changed":
        // Only a signal: the payload is never read.
        this.emit("providerLoginsChanged", null);
        break;
      case "account_projects_changed":
        // Only a signal: the payload is never read.
        this.emit("accountProjectsChanged", null);
        break;
      default:
        break;
    }
  }

  private handleCommandAck(payload: SyncCommandAckPayload): void {
    const pending = this.pendingCommands.get(payload.commandId);
    if (!pending || pending.generation !== this.clientGeneration) return;
    if (!payload.accepted) {
      clearTimeout(pending.timer);
      this.pendingCommands.delete(payload.commandId);
      pending.reject(new AdeSyncError(payload.message ?? "Remote command rejected.", "command_rejected", payload));
      return;
    }
    pending.acked = true;
    pending.onAccepted?.();
  }

  private handleCommandResult(payload: SyncCommandResultPayload): void {
    const pending = this.pendingCommands.get(payload.commandId);
    if (!pending || pending.generation !== this.clientGeneration) return;
    clearTimeout(pending.timer);
    this.pendingCommands.delete(payload.commandId);
    if (payload.ok) {
      pending.resolve(payload.result ?? null);
    } else {
      pending.reject(commandError(payload));
    }
  }

  private handleFileResponse(requestId: string | null, payload: SyncFileResponsePayload): void {
    if (!requestId) return;
    const pending = this.pendingFiles.get(requestId);
    if (!pending || pending.generation !== this.clientGeneration) return;
    clearTimeout(pending.timer);
    this.pendingFiles.delete(requestId);
    if (payload.ok) {
      pending.resolve(payload.result ?? null);
    } else {
      pending.reject(new AdeSyncError(payload.error?.message ?? "File request failed.", payload.error?.code ?? "file_request_failed", payload.error ?? payload));
    }
  }

  private handleChatSnapshot(payload: SyncChatSubscribeSnapshotPayload): void {
    const subscription = this.chatSubscriptions.get(payload.sessionId);
    if (!subscription) return;
    if (!payload.resumed) subscription.sinceSeq = null;
    for (const event of payload.events) {
      const seq = (event as SyncChatEventPayload).seq;
      if (typeof seq === "number") subscription.sinceSeq = Math.max(subscription.sinceSeq ?? 0, seq);
    }
    subscription.handlers.snapshot?.(payload);
  }

  private handleChatEvent(payload: SyncChatEventPayload): void {
    const sessionId = typeof payload.sessionId === "string" ? payload.sessionId : null;
    if (!sessionId) return;
    const subscription = this.chatSubscriptions.get(sessionId);
    // A project handoff retires the old project's subscription ownership
    // before rebinding the UI. A late poll result from that host must not leak
    // through the global adapter listener into the newly mounted project.
    if (!subscription) return;
    if (typeof payload.seq === "number") {
      subscription.sinceSeq = Math.max(subscription.sinceSeq ?? 0, payload.seq);
    }
    subscription.handlers.event?.(payload);
    this.emit("chatEvent", payload);
  }

  private handleTerminalSnapshot(payload: SyncTerminalSnapshotPayload): void {
    const subscription = this.terminalSubscriptions.get(payload.sessionId);
    if (!subscription) return;
    subscription.recoveryInFlight = false;

    // A non-delta snapshot is authoritative even when its end offset equals
    // our watermark. The adapter uses it to replace xterm state after a host
    // restart or when the missed range fell outside the snapshot budget.
    if (payload.delta !== true) {
      subscription.sinceOffset = Number.isSafeInteger(payload.endOffset) && (payload.endOffset as number) >= 0
        ? payload.endOffset as number
        : null;
      subscription.handlers.snapshot?.(payload);
      return;
    }

    const range = terminalPayloadRange(payload.transcript, payload.startOffset, payload.endOffset);
    if (!range) {
      // Older hosts may omit offsets. Preserve their append-only behavior,
      // but do not invent a reconnect watermark that could skip later bytes.
      subscription.handlers.snapshot?.(payload);
      return;
    }

    const watermark = subscription.sinceOffset;
    if (watermark == null) {
      subscription.sinceOffset = range.endOffset;
      subscription.handlers.snapshot?.({
        ...payload,
        startOffset: range.startOffset,
        endOffset: range.endOffset,
      });
      return;
    }
    if (range.endOffset <= watermark) return;
    if (range.startOffset > watermark) {
      this.requestTerminalRecovery(subscription);
      return;
    }

    const trimmed = trimTerminalUtf8Prefix(payload.transcript, watermark - range.startOffset);
    subscription.sinceOffset = range.endOffset;
    if (!trimmed.value) return;
    subscription.handlers.snapshot?.({
      ...payload,
      transcript: trimmed.value,
      startOffset: range.startOffset + trimmed.trimmedBytes,
      endOffset: range.endOffset,
    });
  }

  private handleTerminalData(payload: SyncTerminalDataPayload): void {
    const subscription = this.terminalSubscriptions.get(payload.sessionId);
    if (!subscription) return;
    const range = terminalPayloadRange(payload.data, null, payload.offset);
    if (!range) {
      // Offsets are optional for legacy/untracked streams. Deliver those
      // chunks as before, without allowing them to corrupt a numeric watermark.
      subscription.handlers.data?.(payload);
      return;
    }

    const watermark = subscription.sinceOffset;
    if (watermark == null) {
      subscription.sinceOffset = range.endOffset;
      subscription.handlers.data?.(payload);
      return;
    }
    if (range.endOffset <= watermark) return;
    if (range.startOffset > watermark) {
      this.requestTerminalRecovery(subscription);
      return;
    }

    const trimmed = trimTerminalUtf8Prefix(payload.data, watermark - range.startOffset);
    subscription.sinceOffset = range.endOffset;
    if (!trimmed.value) return;
    subscription.handlers.data?.({
      ...payload,
      data: trimmed.value,
      offset: range.endOffset,
    });
  }

  private handleTerminalInputAck(payload: SyncTerminalInputAckPayload): void {
    const operation = this.terminalInputQueue[0];
    if (
      !operation
      || payload.inputId !== operation.inputId
      || (payload.sessionId != null && payload.sessionId !== operation.sessionId)
    ) {
      return;
    }
    if (operation.timer) clearTimeout(operation.timer);
    operation.timer = null;
    if (!payload.ok) {
      const rawError = (payload as { error?: unknown }).error;
      if (!rawError || typeof rawError !== "object") {
        this.failTerminalInput(operation, new AdeSyncError(
          "This computer returned an invalid terminal input response.",
          "terminal_input_invalid_ack",
        ));
        return;
      }
      const inputError = rawError as { code?: unknown; message?: unknown; retryable?: unknown };
      const code = typeof inputError.code === "string" ? inputError.code : "rejected";
      const retryable = inputError.retryable === true;
      const subscription = this.terminalSubscriptions.get(operation.sessionId);
      if (
        retryable
        && code === "not_subscribed"
        && subscription
        && operation.attempts < this.terminalInputMaxAttempts
      ) {
        // Retry only the protocol's explicit subscription race. Re-establish
        // the attachment first, then resend the same dedupe id. All other
        // terminal failures are definitive and advance the FIFO immediately.
        try {
          this.sendTerminalSubscribe(subscription, true);
          this.pumpTerminalInputQueue();
        } catch (error) {
          this.failTerminalInput(operation, this.connectionError(error));
        }
        return;
      }
      this.failTerminalInput(operation, new AdeSyncError(
        typeof inputError.message === "string" && inputError.message.trim()
          ? inputError.message
          : "This computer rejected terminal input.",
        `terminal_input_${code}`,
        { retryable },
      ));
      return;
    }
    this.terminalInputQueue.shift();
    this.terminalInputQueueBytes = Math.max(0, this.terminalInputQueueBytes - operation.byteLength);
    if (operation.deadlineTimer) clearTimeout(operation.deadlineTimer);
    operation.resolve();
    this.pumpTerminalInputQueue();
  }

  private handleTerminalHistory(requestId: string | null, payload: SyncTerminalHistoryResponsePayload): void {
    if (!requestId) return;
    const pending = this.pendingTerminalHistory.get(requestId);
    if (!pending || pending.generation !== this.clientGeneration) return;
    clearTimeout(pending.timer);
    this.pendingTerminalHistory.delete(requestId);
    pending.resolve(payload);
  }

  private handleProjectSwitchResult(requestId: string | null, payload: SyncProjectSwitchResultPayload): void {
    if (!requestId) return;
    const pending = this.pendingProjectSwitches.get(requestId);
    if (!pending || pending.generation !== this.clientGeneration) return;
    clearTimeout(pending.timer);
    this.pendingProjectSwitches.delete(requestId);
    if (payload.ok) pending.resolve(payload);
    else pending.reject(new AdeSyncError(payload.message ?? "Project switch failed.", "project_switch_failed", payload));
  }

  private sendChatSubscribe(subscription: ChatSubscription, throwOnFailure = false): void {
    if (!this.connection.isConnected()) return;
    try {
      this.connection.send({
        type: "chat_subscribe",
        projectId: subscription.bindsActiveProject
          ? this.activeProjectId
          : subscription.payload.projectId ?? null,
        payload: {
          ...subscription.payload,
          ...(subscription.sinceSeq != null ? { sinceSeq: subscription.sinceSeq } : {}),
        },
      });
    } catch (error) {
      const normalized = this.connectionError(error);
      subscription.handlers.error?.(normalized);
      if (throwOnFailure) throw normalized;
    }
  }

  private sendTerminalSubscribe(subscription: TerminalSubscription, throwOnFailure = false): void {
    if (!this.connection.isConnected()) return;
    try {
      this.connection.send({
        type: "terminal_subscribe",
        projectId: this.activeProjectId,
        payload: {
          sessionId: subscription.sessionId,
          ...(subscription.maxBytes ? { maxBytes: subscription.maxBytes } : {}),
          ...(subscription.sinceOffset != null ? { sinceOffset: subscription.sinceOffset } : {}),
        },
      });
    } catch (error) {
      const normalized = this.connectionError(error);
      subscription.handlers.error?.(normalized);
      if (throwOnFailure) throw normalized;
    }
  }

  private requestTerminalRecovery(subscription: TerminalSubscription): void {
    if (subscription.recoveryInFlight || !this.connection.isConnected()) return;
    subscription.recoveryInFlight = true;
    try {
      this.sendTerminalSubscribe(subscription, true);
    } catch {
      subscription.recoveryInFlight = false;
    }
  }

  private resubscribeStreams(): void {
    for (const subscription of this.chatSubscriptions.values()) this.sendChatSubscribe(subscription, true);
    for (const subscription of this.terminalSubscriptions.values()) {
      subscription.recoveryInFlight = false;
      this.sendTerminalSubscribe(subscription, true);
    }
  }

  private terminalInputAcksSupported(): boolean {
    return this.latestHello?.features.terminalInputAck?.enabled === true;
  }

  private terminalInputRetryWindowMs(): number {
    const advertised = this.latestHello?.features.terminalInputAck?.retryWindowMs;
    return typeof advertised === "number" && Number.isFinite(advertised) && advertised > 0
      ? Math.floor(advertised)
      : DEFAULT_TERMINAL_INPUT_RETRY_WINDOW_MS;
  }

  private pumpTerminalInputQueue(): void {
    const operation = this.terminalInputQueue[0];
    if (
      !operation
      || operation.timer
      || this.readiness !== "ready"
      || !this.connection.isConnected()
      || !this.terminalInputAcksSupported()
    ) {
      return;
    }
    if (operation.attemptGeneration !== this.clientGeneration) {
      operation.attemptGeneration = this.clientGeneration;
      operation.attempts = 0;
    }
    if (
      operation.firstSentAtMs != null
      && Date.now() - operation.firstSentAtMs >= operation.retryWindowMs
    ) {
      this.failTerminalInput(operation, new AdeSyncError(
        "Terminal input could not be safely retried after reconnecting. Check the terminal before retrying.",
        "terminal_input_retry_window_expired",
      ));
      return;
    }
    if (operation.attempts >= this.terminalInputMaxAttempts) {
      this.failTerminalInput(operation, new AdeSyncError(
        "This computer did not confirm terminal input. Check the terminal before retrying.",
        "terminal_input_ack_timeout",
        { attempts: operation.attempts },
      ));
      return;
    }

    if (operation.firstSentAtMs == null) this.coalesceUnsentTerminalInput(operation);
    operation.attempts += 1;
    if (operation.firstSentAtMs == null) {
      operation.firstSentAtMs = Date.now();
      operation.deadlineTimer = setTimeout(() => {
        operation.deadlineTimer = null;
        this.failTerminalInput(operation, new AdeSyncError(
          "Terminal input could not be safely retried after reconnecting. Check the terminal before retrying.",
          "terminal_input_retry_window_expired",
        ));
      }, operation.retryWindowMs);
    }
    const payload = {
      sessionId: operation.sessionId,
      data: operation.data,
      inputId: operation.inputId,
    };
    const retryDelayMs = Math.max(
      10,
      Math.min(
        this.terminalInputAckTimeoutMs,
        Math.floor(operation.retryWindowMs / Math.max(1, this.terminalInputMaxAttempts)),
      ),
    );
    operation.timer = setTimeout(() => {
      operation.timer = null;
      if (this.terminalInputQueue[0] !== operation) return;
      this.pumpTerminalInputQueue();
    }, retryDelayMs);
    try {
      this.connection.send({
        type: "terminal_input",
        requestId: operation.inputId,
        projectId: this.activeProjectId,
        payload,
      });
    } catch {
      // A concurrent close will pause the queue. If the socket has not emitted
      // close yet, the bounded ACK timer below retries with the same dedupe id.
    }
  }

  /**
   * Join the keys queued behind a frame that has never been sent into that
   * frame: same session, in order, none of them sent either. A sent frame is
   * never changed, because a retry must resend its id with the same bytes.
   * Every caller's promise settles with the joined frame's ACK.
   */
  private coalesceUnsentTerminalInput(head: TerminalInputOperation): void {
    let merged = 0;
    for (let index = 1; index < this.terminalInputQueue.length; index += 1) {
      const next = this.terminalInputQueue[index]!;
      if (
        next.sessionId !== head.sessionId
        || next.firstSentAtMs != null
        || head.byteLength + next.byteLength > MAX_COALESCED_TERMINAL_INPUT_BYTES
      ) {
        break;
      }
      head.data += next.data;
      head.byteLength += next.byteLength;
      const resolveHead = head.resolve;
      const rejectHead = head.reject;
      head.resolve = () => {
        resolveHead();
        next.resolve();
      };
      head.reject = (error) => {
        rejectHead(error);
        next.reject(error);
      };
      merged += 1;
    }
    // The joined keys' bytes stay counted, now on the head.
    if (merged > 0) this.terminalInputQueue.splice(1, merged);
  }

  private pauseTerminalInputQueue(): void {
    for (const operation of this.terminalInputQueue) {
      if (operation.timer) clearTimeout(operation.timer);
      operation.timer = null;
    }
  }

  private rejectTerminalInputQueue(error: Error): void {
    const pending = this.terminalInputQueue.splice(0);
    this.terminalInputQueueBytes = 0;
    for (const operation of pending) {
      if (operation.timer) clearTimeout(operation.timer);
      if (operation.deadlineTimer) clearTimeout(operation.deadlineTimer);
      operation.reject(error);
    }
  }

  private failTerminalInput(operation: TerminalInputOperation, error: Error): void {
    if (this.terminalInputQueue[0] !== operation) return;
    if (operation.timer) clearTimeout(operation.timer);
    if (operation.deadlineTimer) clearTimeout(operation.deadlineTimer);
    this.terminalInputQueue.shift();
    this.terminalInputQueueBytes = Math.max(0, this.terminalInputQueueBytes - operation.byteLength);
    operation.reject(error);
    this.pumpTerminalInputQueue();
  }

  private retireActiveProjectStreams(): void {
    for (const [sessionId, subscription] of [...this.chatSubscriptions]) {
      if (subscription.bindsActiveProject) this.unsubscribeChat(sessionId);
    }
    for (const sessionId of [...this.terminalSubscriptions.keys()]) {
      this.unsubscribeTerminal(sessionId);
    }
  }

  private rebindForeignProjectStreams(): void {
    if (this.readiness !== "ready" || !this.connection.isConnected()) return;
    for (const subscription of this.chatSubscriptions.values()) {
      const isForeignProject = !subscription.bindsActiveProject
        && subscription.payload.chatScope !== "personal"
        && Boolean(subscription.payload.projectId);
      if (!isForeignProject) continue;
      // The shared-listener handoff deliberately carries only the new active
      // project's stream state. Re-open explicit foreign-project quick looks
      // from a full snapshot; their prior cursor belongs to the old host.
      subscription.sinceSeq = null;
      this.sendChatSubscribe(subscription);
    }
  }

  private advanceActiveProjectBoundary(): void {
    const error = this.activeProjectChangedError();
    this.clientGeneration += 1;
    this.rejectPendingCommands(error);
    for (const [requestId, pending] of this.pendingFiles) {
      clearTimeout(pending.timer);
      this.pendingFiles.delete(requestId);
      pending.reject(error);
    }
    for (const [requestId, pending] of this.pendingTerminalHistory) {
      clearTimeout(pending.timer);
      this.pendingTerminalHistory.delete(requestId);
      pending.reject(error);
    }
    for (const [requestId, pending] of this.pendingProjectSwitches) {
      clearTimeout(pending.timer);
      this.pendingProjectSwitches.delete(requestId);
      pending.reject(error);
    }
    this.rejectTerminalInputQueue(error);
  }

  private activeProjectChangedError(): AdeSyncError {
    return new AdeSyncError(
      "The active project changed before the request completed.",
      "project_changed",
    );
  }

  /**
   * The brain hosts one project for every client, and this browser's project
   * is not it (a restart, or another client's switch): ask the brain to host
   * this browser's project again. The project in front never changes here.
   * At most once per `OWN_PROJECT_REASSERT_MIN_MS`. Two clients that show
   * different projects of one brain do not keep moving it: once the brain
   * moves away again after a reassert, this browser follows it (see the
   * `projectCatalog` handler).
   */
  private ensureHostOnOwnProject(catalog: SyncProjectCatalogPayload): void {
    const own = this.activeProjectId;
    if (!own || this.readiness !== "ready" || this.pendingProjectSwitches.size > 0) return;
    const open = catalog.projects.find((project) => project.isOpen) ?? null;
    if (open?.id === own) return;
    if (!catalog.projects.some((project) => project.id === own)) return;
    const now = Date.now();
    const waitMs = OWN_PROJECT_REASSERT_MIN_MS - (now - this.ownProjectReassertedAtMs);
    if (waitMs > 0) {
      // Not dropped: a quick second restart still needs the request. It runs
      // once the gap ends, against the latest catalog, and only if still due.
      forwardSignalToSentry("web.sync_own_project_reassert_skipped", {}, "own_project_reassert_skipped", "info");
      if (this.ownProjectReassertTimer == null) {
        this.ownProjectReassertTimer = setTimeout(() => {
          this.ownProjectReassertTimer = null;
          if (this.currentCatalog) this.ensureHostOnOwnProject(this.currentCatalog);
        }, waitMs);
      }
      return;
    }
    this.ownProjectReassertedAtMs = now;
    const reassert: Promise<void> = this.sendProjectSwitch(own).then(
      (result) => {
        if (!result.ok) forwardSignalToSentry("web.sync_own_project_reassert_failed", { reason: "refused" }, "own_project_reassert_failed:refused", "warn");
      },
      () => forwardSignalToSentry("web.sync_own_project_reassert_failed", { reason: "error" }, "own_project_reassert_failed:error", "warn"),
    ).finally(() => {
      if (this.ownProjectReassert === reassert) this.ownProjectReassert = null;
    });
    this.ownProjectReassert = reassert;
  }

  private publishActiveProjectBoundary(
    previousProjectId: string | null,
    project: SyncMobileProjectSummary,
    catalog: SyncProjectCatalogPayload,
  ): void {
    this.emit("activeProjectChanged", {
      previousProjectId,
      project,
      catalog,
    });
    this.emitStatus();
    void this.persistCurrentEnvironment((environment) => ({
      ...environment,
      activeProjectId: project.id,
    })).catch(() => undefined);
  }

  private resolveProjectCatalog(payload: SyncProjectCatalogPayload, generation: number): void {
    const pending = this.pendingProjectCatalog.splice(0);
    for (const request of pending) {
      clearTimeout(request.timer);
      if (request.generation === generation) request.resolve(payload);
      else request.reject(new AdeSyncError("Connection changed before the catalog arrived.", "disconnected"));
    }
  }

  private rejectPendingProjectCatalog(error: Error): void {
    const pending = this.pendingProjectCatalog.splice(0);
    for (const request of pending) {
      clearTimeout(request.timer);
      request.reject(error);
    }
  }

  private rejectAllPending(error: Error): void {
    this.rejectPendingCommands(error);
    for (const [requestId, pending] of this.pendingFiles) {
      clearTimeout(pending.timer);
      this.pendingFiles.delete(requestId);
      pending.reject(error);
    }
    for (const [requestId, pending] of this.pendingTerminalHistory) {
      clearTimeout(pending.timer);
      this.pendingTerminalHistory.delete(requestId);
      pending.reject(error);
    }
    this.rejectAllIn(this.pendingProjectSwitches, error);
    this.rejectAllIn(this.pendingProjectClones, error);
    this.rejectAllIn(this.pendingDefaultParentDirs, error);
    this.rejectPendingProjectCatalog(error);
  }

  private rejectAllIn<T>(requests: Map<string, PendingRequest<T>>, error: Error): void {
    for (const [requestId, pending] of requests) {
      clearTimeout(pending.timer);
      requests.delete(requestId);
      pending.reject(error);
    }
  }

  private rejectPendingCommands(error: Error): void {
    for (const [requestId, pending] of this.pendingCommands) {
      clearTimeout(pending.timer);
      this.pendingCommands.delete(requestId);
      pending.reject(error);
    }
  }

  private rejectPending<T>(requests: Map<string, PendingRequest<T>>, requestId: string, error: Error): void {
    const pending = requests.get(requestId);
    if (!pending) return;
    clearTimeout(pending.timer);
    requests.delete(requestId);
    pending.reject(error);
  }

  private invalidateGeneration(
    error: Error,
    options: { preserveTerminalInputs?: boolean } = {},
  ): void {
    this.clientGeneration += 1;
    this.readiness = "disconnected";
    this.readinessError = null;
    this.restorationPromise = null;
    this.rejectAllPending(error);
    if (options.preserveTerminalInputs) this.pauseTerminalInputQueue();
    else this.rejectTerminalInputQueue(error);
  }

  private requireReadyGeneration(): number {
    if (this.readiness !== "ready" || !this.connection.isConnected()) {
      throw new AdeSyncError("Reconnecting to this computer. Try again when connected.", "not_connected");
    }
    return this.clientGeneration;
  }

  private connectionError(error: unknown): Error {
    return error instanceof AdeSyncError
      ? error
      : new AdeSyncError(
          error instanceof Error ? error.message : "Connection to this computer was lost.",
          "not_connected",
          error,
        );
  }

  private async persistCurrentEnvironment(
    update: (environment: WebClientEnvironmentRecord) => WebClientEnvironmentRecord,
    envId = this.selectedEnvId,
  ): Promise<void> {
    if (!envId) return;
    const persistence = this.environmentPersistenceTail
      .catch(() => undefined)
      .then(async () => {
        const current = await this.envStore.getEnvironment(envId);
        if (!current) return;
        await this.envStore.saveEnvironment(update(current));
      });
    this.environmentPersistenceTail = persistence;
    await persistence;
  }

  private async drainEnvironmentPersistence(): Promise<void> {
    await this.environmentPersistenceTail.catch(() => undefined);
  }

  private emitStatus(): void {
    this.emit("status", this.getStatus());
  }

  private on<K extends keyof ClientEvents>(event: K, listener: (payload: ClientEvents[K]) => void): () => void {
    this.listeners[event].add(listener as never);
    return () => this.listeners[event].delete(listener as never);
  }

  private emit<K extends keyof ClientEvents>(event: K, payload: ClientEvents[K]): void {
    for (const listener of this.listeners[event]) listener(payload);
  }
}

/**
 * Point the project-host recovery UI at one client, or disarm it with `null`.
 *
 * The binding follows whichever machine session is active rather than whichever
 * client was built last: the repair this UI offers terminates a runtime process
 * on the host, so it must only ever reach the machine on screen.
 */
export function bindProjectHostRecoveryClient(client: AdeSyncClient | null): void {
  bindProjectHostRecoverySend(
    client
      ? (action, args) => client.sendCommand(action, args ?? {}, { projectId: null })
      : null,
    client,
  );
}

/** A `bots_event` payload this build can read, or null. */
function decodeBotsEventPayload(payload: unknown): BotEvent | null {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return null;
  const record = payload as Record<string, unknown>;
  if (record.kind === "registry") return { kind: "registry" };
  if (record.kind !== "status" || !isBotId(record.botId)) return null;
  const status = record.status;
  if (!status || typeof status !== "object" || Array.isArray(status) || typeof (status as { updatedAt?: unknown }).updatedAt !== "string") return null;
  return { kind: "status", botId: record.botId, status: status as Extract<BotEvent, { kind: "status" }>["status"] };
}
