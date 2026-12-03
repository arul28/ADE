import type { ProjectIcon } from "./core";
import type { SyncPairingHostIdentity, UpdateBlockHolder } from "./sync";

import type { SlowLinkPreference, SlowLinkStatus } from "../slowLinkMode";
import { BRAND } from "../brand";

export type RemoteRuntimeTransportKind = "ssh" | "paired";

export type RemoteRuntimePairedMachineReference = {
  /** Stable host device id in the desktop paired-machine credential store. */
  hostIdentity: string;
  /** Optional tunnel-relay machine key for account internet-route lookup. */
  machineKey?: string | null;
};

export type RemoteRuntimeTargetRouteSource =
  | "manual"
  | "bonjour"
  | "tailscale";

export type RemoteRuntimeTargetRoute = {
  hostname: string;
  port: number | null;
  source: RemoteRuntimeTargetRouteSource;
  lastSucceededAt: number | null;
};

export type RemoteRuntimeTarget = {
  id: string;
  name: string;
  hostname: string;
  /** Missing on older records means SSH. */
  transport?: RemoteRuntimeTransportKind;
  pairedMachine?: RemoteRuntimePairedMachineReference | null;
  /** Account that created this local target. Missing/null means user-paired. */
  accountOwnerUserId?: string | null;
  sshUser: string | null;
  port: number | null;
  sshKeyPath: string | null;
  routes?: RemoteRuntimeTargetRoute[];
  lastSeenArch: string | null;
  runtimeBinaryVersion: string | null;
  lastConnectedAt: number | null;
  /** Whether ADE should reconnect this machine automatically on launch. */
  autoConnect?: boolean;
  /** Slow-connection mode for this machine: "auto" (absent) follows the measured link. */
  slowLinkMode?: SlowLinkPreference;
  /** @deprecated Retained while migrating pre-autoConnect records. */
  manuallyDisconnectedAt?: number | null;
};

export type RemoteRuntimeTargetInput = {
  name?: string | null;
  hostname: string;
  transport?: RemoteRuntimeTransportKind | null;
  pairedMachine?: RemoteRuntimePairedMachineReference | null;
  /** Account that created this local target. Omit for user-paired targets. */
  accountOwnerUserId?: string | null;
  sshUser?: string | null;
  port?: number | null;
  sshKeyPath?: string | null;
  routes?: RemoteRuntimeTargetRoute[] | null;
};

export type RemoteRuntimeDiscoveredMachine = {
  id: string;
  serviceName: string;
  machineName: string;
  hostIdentity: string | null;
  hostName: string | null;
  port: number;
  addresses: string[];
  primaryRoute: string | null;
  tailscaleAddress: string | null;
  runtimeKind: string | null;
  runtimeVersion: string | null;
  os?: string;
  connectable: boolean;
  unsupportedReason?: string;
  projectIds: string[];
  projectCount: number | null;
  lastSeenAt: number;
};

/** Discovery is degraded in a way the person may want to look at. */
export type RemoteRuntimeDiscoveryDiagnostic = {
  source: "bonjour";
  severity: "warning";
  code: string;
  message: string;
  detail: string | null;
};

export type RemoteRuntimeDiscoveryResult = {
  machines: RemoteRuntimeDiscoveredMachine[];
  diagnostics: RemoteRuntimeDiscoveryDiagnostic[];
};

export type RemoteRuntimeProjectRecord = {
  projectId: string;
  rootPath: string;
  displayName: string;
  addedAt: number;
  lastOpenedAt: number;
  gitOriginUrl: string | null;
  catalogVisibility?: "recent" | "system";
  registrationSource?: "desktop" | "mobile" | "cli-explicit" | "runtime-auto" | "test";
  /**
   * False when the project's folder is not on the host (deleted, or on a drive
   * that isn't mounted). Absent from older hosts and when the check ran out of
   * time; treat absent as present.
   */
  exists?: boolean;
  /** The repository's main folder on the host, and the folder its CTO lives in (`RegisteredCheckoutRank`). Absent: no. */
  isMain?: boolean;
  holdsCto?: boolean;
  /**
   * The account project (`ap_…`) this folder is a copy of, for the account
   * signed in on the host. Absent from older hosts, signed-out hosts, and
   * folders that are not on the account. `projectId` stays the copy's id.
   */
  accountProjectId?: string;
  /** GitHub's numeric id of the folder's repository, once the host could read it. */
  githubRepoId?: number;
  /**
   * The project's icon as resolved on the host machine, inlined as a base64
   * data URL so a connected desktop can render the real project logo in its
   * tab instead of a blank folder. Null/absent when the host can't resolve an
   * icon (older host, no icon file, or an oversized icon dropped from the wire).
   */
  icon?: ProjectIcon | null;
  /**
   * Only on the answer of a clone (`projects.clone`): the machine cloned with
   * this computer's one-shot GitHub header and has no GitHub sign-in of its
   * own, so its fetch and push won't sign in until GitHub is connected there.
   */
  githubSignInMissing?: boolean;
};

export type RemoteRuntimeUpdateInstallMode = "in_place" | "manual_download" | "runtime_only";

export type RemoteRuntimeConnectResult = {
  target: RemoteRuntimeTarget;
  arch: string;
  version: string | null;
  /**
   * The machine's installed desktop app version, beside its brain's `version`.
   * Null with no app (a headless server); absent from brains before v1.2.126.
   */
  appVersion?: string | null;
  /**
   * When the machine's brain started, on this computer's clock (its reported
   * `startedAgoMs` taken from the time of the handshake). A later value means
   * the brain restarted. Absent from brains before it (`hostUpdateFacts.ts`).
   */
  hostStartedAt?: number | null;
  /** What kept the machine's last update from installing (from its handshake). */
  hostUpdateBlock?: RemoteRuntimeUpdateBlock | null;
  updateInstallMode?: RemoteRuntimeUpdateInstallMode;
  downloadUrl?: string | null;
  route?: RemoteRuntimeConnectionRoute;
  capabilities?: RemoteRuntimeCapabilities;
  compatibilityWarnings?: string[];
  projects: RemoteRuntimeProjectRecord[];
  /** The machine froze shortly before this connect (from its handshake). */
  hostStall?: RemoteRuntimeHostStall | null;
  /** A project folder on the machine was not answering at connect (from its handshake). */
  hostStorageWait?: RemoteRuntimeHostStorageWait | null;
  /** The machine was installing an update at connect (from its handshake). */
  hostUpdating?: RemoteRuntimeHostUpdating | null;
};

/**
 * The processes that kept a Windows update from installing: they held files in
 * the install folder open, so the old version could not be moved aside
 * (`apps/desktop/build/ade-update-holders.ps1`). `at` is this computer's clock
 * (the machine sends only an age).
 */
export type RemoteRuntimeUpdateBlock = {
  at: number;
  targetVersion: string | null;
  holders: UpdateBlockHolder[];
};

/**
 * A project folder on the machine that stopped answering (on macOS, usually a
 * permission prompt on its screen). `since` is this computer's clock.
 */
export type RemoteRuntimeHostStorageWait = {
  path: string;
  reason: "not_answering" | "denied";
  since: number;
  platform?: string;
};

/**
 * An update install the machine announced before it stopped. `startedAt` is
 * this computer's clock (the machine sends only an age). Read it through
 * `resolveMachineUpdatingState` (`shared/machineUpdating.ts`), never directly.
 */
export type RemoteRuntimeHostUpdating = {
  targetVersion: string | null;
  startedAt: number;
  platform?: string | null;
};

/**
 * A freeze the machine reported when it was reached again. `endedAt` is this
 * computer's clock (the host sends only an age), so no clock sync is needed.
 */
export type RemoteRuntimeHostStall = {
  durationMs: number;
  endedAt: number;
  loadAverage1m?: number;
  cpuCount?: number;
  restarted?: boolean;
  /** The folder a file call was waiting on, when that was the freeze. */
  blockedPath?: string;
};

export type RemoteRuntimePortForwardRequest = {
  remoteHost?: string | null;
  remotePort: number;
  label?: string | null;
};

export type RemoteRuntimePortForward = {
  targetId: string;
  remoteHost: string;
  remotePort: number;
  localHost: string;
  localPort: number;
  localUrl: string;
  label: string | null;
  createdAt: number;
  lastUsedAt: number;
};

export type RemoteRuntimeSshHostKeyIdentity = {
  targetId: string;
  host: string;
  port: number;
  route: RemoteRuntimeTargetRoute;
  keyType: string;
  fingerprintSha256: string;
  knownHostsPath: string | null;
};

export type RemoteRuntimeSshHostKeyTrustStatus =
  | ({
      state: "trusted";
    } & Partial<RemoteRuntimeSshHostKeyIdentity>)
  | ({
      state: "needs_trust";
    } & RemoteRuntimeSshHostKeyIdentity)
  | ({
      state: "changed";
    } & RemoteRuntimeSshHostKeyIdentity);

export type RemoteRuntimeTrustSshHostKeyResult = {
  trusted: boolean;
  identity: RemoteRuntimeSshHostKeyIdentity;
};

export type RemoteRuntimeConnectionState =
  | "idle"
  | "connecting"
  | "connected"
  | "parked"
  | "error";

export type RemoteRuntimeRouteKind = "lan" | "tailnet" | "relay" | "ssh";

export type RemoteRuntimeConnectionAttemptFailure =
  | "unreachable"
  | "timeout"
  /** Signed-in-account problem — the relay would not vouch for this device. */
  | "authentication"
  /** The machine has no usable pairing for this device. Pair it again. */
  | "pairing"
  | "identity"
  /** Another route won the same connection attempt; nothing is wrong. */
  | "superseded"
  | "capability"
  | "protocol"
  | "unknown";

/**
 * A connect failure no redial fixes: the machine rejected this device's
 * pairing or identity (pair it again), or the account would not vouch for
 * this device (sign in). ADE stops redialing and shows it with its action.
 */
export function isPersonFixConnectionFailure(
  failure: RemoteRuntimeConnectionAttemptFailure | null | undefined,
): failure is "pairing" | "authentication" | "identity" {
  return failure === "pairing" || failure === "authentication" || failure === "identity";
}

export type RemoteRuntimeConnectionAttempt = {
  kind: RemoteRuntimeRouteKind;
  /** Host and optional port only. Paths, query strings, and credentials are excluded. */
  host: string;
  startedAt: number;
  durationMs: number;
  outcome: "connected" | "failed" | "skipped";
  failure?: RemoteRuntimeConnectionAttemptFailure;
  /** Why it failed, as a fixed token (`ECONNREFUSED`, `http_502`, `ws_close_4505`). Never message text. */
  errorCode?: string;
  /** A paired route that connected: socket open, hello answered, `ade/initialize` answered (ms from the attempt's start). */
  phases?: { socketMs: number | null; helloMs: number | null; initializeMs: number | null };
};

export type RemoteRuntimeConnectionRoute = {
  kind: RemoteRuntimeRouteKind;
  endpoint: string;
  latencyMs?: number;
  /** Correlates the bounded route attempts for this connection without exposing secrets. */
  correlationId?: string;
  /** At most eight privacy-safe attempts, ordered exactly as they were tried. */
  attempts?: RemoteRuntimeConnectionAttempt[];
  /** Number of route attempts omitted from the bounded diagnostic list. */
  omittedAttemptCount?: number;
};

export type RemoteRuntimeConnectErrorInfo = {
  /**
   * `unreachable`: nothing answered at the address (refused, no route, timed
   * out). `ssh_auth` and `host_key` need the person to fix something, so ADE
   * stops retrying them until Try again or an edit to the machine.
   */
  kind:
    | "disk_full"
    | "ssh_auth"
    | "host_key"
    | "unreachable"
    | "unsupported_os"
    | "auth_required"
    | "generic";
  message: string;
  detail?: string;
  freeBytes?: number;
  requiredBytes?: number;
  correlationId?: string;
  attempts?: RemoteRuntimeConnectionAttempt[];
  omittedAttemptCount?: number;
  /**
   * Dominant cause across `attempts` — what the plain-language message was
   * written from. The UI keys recovery actions off this, never off the text.
   */
  failure?: RemoteRuntimeConnectionAttemptFailure;
};

const REMOTE_RUNTIME_ERROR_DETAIL_MAX_CHARS = 4_000;
const REMOTE_RUNTIME_ERROR_DETAIL_HEAD_CHARS = 3_000;
const REMOTE_RUNTIME_ERROR_DETAIL_TAIL_CHARS = 1_000;

export function capRemoteRuntimeErrorDetail(detail: string): string {
  if (detail.length <= REMOTE_RUNTIME_ERROR_DETAIL_MAX_CHARS) return detail;
  let tailChars = REMOTE_RUNTIME_ERROR_DETAIL_TAIL_CHARS;
  let marker = "";
  for (;;) {
    const omitted = detail.length
      - REMOTE_RUNTIME_ERROR_DETAIL_HEAD_CHARS
      - tailChars;
    marker = `\n… [truncated ${omitted} bytes] …\n`;
    const nextTailChars = Math.min(
      REMOTE_RUNTIME_ERROR_DETAIL_TAIL_CHARS,
      REMOTE_RUNTIME_ERROR_DETAIL_MAX_CHARS
        - REMOTE_RUNTIME_ERROR_DETAIL_HEAD_CHARS
        - marker.length,
    );
    if (nextTailChars === tailChars) break;
    tailChars = nextTailChars;
  }
  return `${detail.slice(0, REMOTE_RUNTIME_ERROR_DETAIL_HEAD_CHARS)}${marker}${detail.slice(-tailChars)}`;
}

export class RemoteRuntimeConnectError extends Error {
  readonly info: RemoteRuntimeConnectErrorInfo;

  constructor(info: RemoteRuntimeConnectErrorInfo, cause?: unknown) {
    super(info.message);
    this.name = "RemoteRuntimeConnectError";
    this.info = {
      ...info,
      ...(info.detail
        ? { detail: capRemoteRuntimeErrorDetail(info.detail) }
        : {}),
    };
    if (cause !== undefined) {
      Object.defineProperty(this, "cause", {
        configurable: true,
        enumerable: false,
        value: cause,
      });
    }
  }
}

export type RemoteRuntimeConnectionStatus = {
  target: RemoteRuntimeTarget;
  state: RemoteRuntimeConnectionState;
  arch: string | null;
  version: string | null;
  /** See `RemoteRuntimeConnectResult.appVersion`. Live while connected; not persisted. */
  appVersion?: string | null;
  /** See `RemoteRuntimeConnectResult.hostStartedAt`. Live while connected; not persisted. */
  hostStartedAt?: number | null;
  /** See `RemoteRuntimeConnectResult.hostUpdateBlock`. Live while connected; not persisted. */
  hostUpdateBlock?: RemoteRuntimeUpdateBlock | null;
  updateInstallMode?: RemoteRuntimeUpdateInstallMode;
  downloadUrl?: string | null;
  route?: RemoteRuntimeConnectionRoute;
  capabilities?: RemoteRuntimeCapabilities;
  compatibilityWarnings?: string[];
  projects: RemoteRuntimeProjectRecord[];
  lastError: string | null;
  lastErrorInfo?: RemoteRuntimeConnectErrorInfo | null;
  lastAttemptedAt: number | null;
  connectedAt: number | null;
  /** See `RemoteRuntimeConnectResult.hostStall`. Cleared by a clean reconnect. */
  hostStall?: RemoteRuntimeHostStall | null;
  /** Slow-connection mode for this connection (`shared/slowLinkMode.ts`). Absent until measured. */
  slowLink?: SlowLinkStatus;
  /** Live: set and cleared by the machine's status pushes while connected. */
  hostStorageWait?: RemoteRuntimeHostStorageWait | null;
  /** Live: the machine said it is stopping to install an update. */
  hostUpdating?: RemoteRuntimeHostUpdating | null;
  /**
   * `disconnected` when the person disconnected this machine, or another ADE
   * on this computer took the connection. Calls to it are refused until
   * Connect. A machine that waits for a fix (SSH sign-in refused, host key not
   * trusted) says so in `lastErrorInfo` instead.
   */
  reconnectBlocked?: "disconnected" | null;
  /**
   * When the last connection to this machine ended, in this app's run. Null
   * while it is connected, and before it ever connected here. "Last seen"
   * counts from this, not from when that connection started.
   */
  disconnectedAt?: number | null;
  /**
   * ADE Web: this machine is not connected only because the tab already holds
   * its limit of connections. It is not disconnected and not known offline;
   * it connects when a connection frees up or when someone opens it.
   */
  waitingForSlot?: boolean;
  /**
   * Set only while a client shows a dropped connection as `connected` during
   * its short reconnect window: when the connection dropped. Lists that hide
   * an unreachable machine count from this time, not from the window's end.
   */
  reconnectingSinceMs?: number | null;
  /**
   * Who brings a failed connection back; only set while `state` is "error".
   * `reconnecting`: this app retries on its own. `waiting_for_user`: ADE on
   * the machine went away and this app waits for Reconnect (a dev app after
   * its bounded retries, or "Reconnect automatically" is off).
   * `held_elsewhere`: another ADE app on this computer has the link.
   */
  recovery?: RemoteRuntimeConnectionRecovery | null;
};

export type RemoteRuntimeConnectionRecovery = "reconnecting" | "waiting_for_user" | "held_elsewhere";

/**
 * The tab in front whose own open failed (the preload's failed front): its key
 * and the open's error, for its "Can't reach" banner.
 */
export type FailedFrontSummary = { bindingKey: string; message: string };

/** A call named a saved connection this computer doesn't have. Matched by clients that fall back to a saved chat copy. */
export const REMOTE_TARGET_NOT_FOUND_MESSAGE = "Remote target was not found.";

/** What a call to a machine the person disconnected is told. */
export const REMOTE_RUNTIME_MANUALLY_DISCONNECTED_MESSAGE =
  "Remote machine was manually disconnected. Connect again to use this remote project.";

/** What a development ADE says when it would dial a machine the person did not connect in it. */
export const REMOTE_RUNTIME_EXPLICIT_CONNECT_ONLY_MESSAGE =
  `This development ${BRAND.NAME} connects to other machines only when you press Connect, so the installed ${BRAND.NAME} keeps its connections.`;

export type RemoteRuntimeParsedPairingInput = {
  hostIdentity: SyncPairingHostIdentity;
  machineName?: string;
  endpoints: string[];
  relayUrl?: string;
  runtimeHostGrant?: string;
  requiresPin: true;
};

export type RemoteRuntimePairWithMachineArgs = {
  input: string;
  pin: string;
  deviceName: string;
};

export type RemoteRuntimePairWithMachineResult = {
  targetId: string;
};

export type RemoteRuntimeLocalPairingInfo = {
  url: string;
  pin: string | null;
  machineName: string;
  relayAvailable: boolean;
};

export type RemoteRuntimeDoctorCheck = {
  route: RemoteRuntimeRouteKind;
  endpoint: string;
  ok: boolean;
  /** The route's handshake: socket open and hello answered. */
  latencyMs?: number;
  /** Heartbeat pings answered after the handshake (up to 5), and their round trips. Paired routes that logged in only. */
  pingCount?: number;
  rttP50Ms?: number;
  rttP95Ms?: number;
  error?: string;
  /** What failed, classified from the error. Absent on older desktops. */
  failure?: RemoteRuntimeDoctorFailure;
};

/**
 * Which part of the path failed. `host_offline`: the relay answered but the
 * machine is not connected to it. `no_network`: this computer could not resolve
 * or reach anything (its own network). The rest match the connect classifier.
 */
export type RemoteRuntimeDoctorFailure =
  | RemoteRuntimeConnectionAttemptFailure
  | "host_offline"
  | "no_network";

export type RemoteRuntimeDoctorResult = {
  checks: RemoteRuntimeDoctorCheck[];
  /** One sentence over all routes and what to do. Absent on older desktops. */
  diagnosis?: {
    tone: "success" | "warning" | "danger";
    title: string;
    fix?: string;
  };
  /** The machine said it froze recently (read from a route that connected). */
  hostStall?: RemoteRuntimeHostStall | null;
};

export type RemoteRuntimeMachineProjectCapability =
  | "browseDirectories"
  | "getDetail"
  | "getWorkSummary"
  | "getDefaultParentDir"
  | "handoffStoragePreflight"
  | "create"
  | "clone"
  | "listMyGitHubRepos"
  /** `projects.setIcon` + `projects.removeIcon`: change a project's icon on the host. */
  | "setIcon"
  /** `projects.inspectRemoval` + `projects.removeCopy`: remove a project, and its folder, on the host. */
  | "removeCopy"
  /** `projects.copySize`: one copy's size on disk, measured with the project closed. */
  | "copySize"
  /** `projects.accountList`: the account's projects as the host last read them; `accountProjectId` on `projects.list` rows. */
  | "accountList";

/** Icon bytes a desktop uploads to the host with `projects.setIcon`. */
export type RemoteRuntimeProjectIconUpload = {
  /** Picked file's name; only its extension and base name are used. */
  fileName: string;
  mimeType: string;
  dataBase64: string;
};

export type RemoteRuntimeCapabilities = {
  projects: boolean;
  machineProjects: Partial<Record<RemoteRuntimeMachineProjectCapability, boolean>>;
  /** `chat.sendMessage` recognizes a repeat of a `clientSendId`. Absent on an older brain. */
  clientSendDedupe?: boolean;
  /** `chat.createThreadComment` recognizes a repeat of a `clientId`. Absent on an older brain. */
  threadCommentClientDedupe?: boolean;
  /**
   * `chat.typeIntoCli` takes `when: "now"` (typed at once; older desktops'
   * terminal local line sent it) and recognizes a repeat of a
   * `clientMessageId` in both modes. Absent on an older brain.
   */
  agentCliTypeNow?: boolean;
  /**
   * `runtimeEvents.subscribe` and `stream_events` take `ptyDataIds`, and
   * `runtimeEvents.setPtyDataFilter` changes a subscription's list: the brain
   * sends only the output of the terminals a window shows. Absent on an older
   * brain, which sends every terminal's output.
   */
  ptyDataFilter?: boolean;
  /** The brain runs `chat.saveTempAttachmentPart` (a paste in parts). Absent on an older brain. */
  chatAttachmentParts?: boolean;
  /** `ade/actions/call` takes `backgroundJob` (a long action followed by id). Absent on an older brain. */
  backgroundActionJobs?: boolean;
  /** The brain runs `chat.createSessionAndSend` (a new chat and its first message in one call). Absent on an older brain. */
  chatCreateAndSend?: boolean;
  /** The chat launch kinds the brain runs (`CHAT_LAUNCH_KINDS`). Absent on an older brain. */
  chatLaunchKinds?: string[];
  /** The brain answers its own settings with no project (`shared/machineScope.ts`). Absent on an older brain. */
  machineScope?: boolean;
  /** The domains it answers there (`MACHINE_SCOPE_DOMAINS`). Absent on a brain of the route's first version. */
  machineScopeDomains?: string[];
  /**
   * The machine takes "Update & restart" from this client. Absent: it does (a
   * desktop's runtime RPC). False only from ADE Web, for a brain that does not
   * offer `machine.updateAndRestart`.
   */
  remoteUpdate?: boolean;
};

export type RemoteRuntimeHandoffStoragePreflightArgs = {
  parentDir: string;
  repoName: string;
  originUrl?: string;
  branchRef?: string;
  sourceHeadSha?: string;
  /**
   * The handoff carries its commits in a git bundle, so the destination does
   * not require origin's branch to be at `sourceHeadSha`.
   */
  hasGitBundle?: boolean;
};

export type RemoteRuntimeCloneProjectOptions = {
  /** Resolve Git credentials exclusively on the destination machine. */
  credentialMode?: "destination_only" | "source_forwarded";
};

export type RemoteRuntimeHandoffStoragePreflightResult = {
  parentDir: string;
  targetPath: string;
  freeBytes: number;
  requiredBytes: number;
  hasEnoughSpace: boolean;
  targetExists: boolean;
  blockingErrors: string[];
  warnings: string[];
};

export type RemoteRuntimeConnectionSnapshot = {
  connections: RemoteRuntimeConnectionStatus[];
  connectedCount: number;
  updatedAt: number;
};

export type RemoteRuntimeActionRequest = {
  domain: string;
  action: string;
  args?: Record<string, unknown>;
  arg?: unknown;
  argsList?: unknown[];
  /**
   * Local transport guard. This is enforced before the action leaves the
   * source machine and is never forwarded to the destination runtime.
   */
  requiredRouteKind?: RemoteRuntimeRouteKind;
};

export type RemoteRuntimeActionResult = {
  domain: string;
  action: string;
  result: unknown;
  statusHints: Record<string, unknown>;
};

/**
 * Every category the runtime event buffer carries, in one place.
 *
 * It was enumerated in eight — the buffer, this union, the RPC schema enum, the
 * server's parser, three identical client guards and the bridge's exclusion —
 * and a category added to some of them is a stream that silently drops. The
 * tuple is the source; the union, the guard and the schema enum all derive.
 */
export const REMOTE_RUNTIME_EVENT_CATEGORIES = [
  "orchestrator",
  "dag_mutation",
  "runtime",
  "pty",
] as const;

export type RemoteRuntimeEventCategory = (typeof REMOTE_RUNTIME_EVENT_CATEGORIES)[number];

export function isRemoteRuntimeEventCategory(
  value: unknown,
): value is RemoteRuntimeEventCategory {
  return (REMOTE_RUNTIME_EVENT_CATEGORIES as readonly unknown[]).includes(value);
}

export type RemoteRuntimeBufferedEvent = {
  id: number;
  timestamp: string;
  category: RemoteRuntimeEventCategory;
  payload: Record<string, unknown>;
};

export type RemoteRuntimeStreamEventsRequest = {
  cursor?: number;
  limit?: number;
  category?: RemoteRuntimeEventCategory;
  replay?: boolean;
  /**
   * Main only: the terminals whose `pty_data` the window shows. Main sets it
   * from the window's own list; a brain without `ptyDataFilter` never sees it.
   */
  ptyDataIds?: string[];
};

export type RemoteRuntimeStreamEventsResult = {
  events: RemoteRuntimeBufferedEvent[];
  nextCursor: number;
  hasMore: boolean;
  eventEpoch?: string | null;
  gap?: boolean;
  oldestCursor?: number | null;
};

export type RemoteRuntimeEventNotificationPayload = {
  bindingKey: string;
  event: RemoteRuntimeBufferedEvent;
  eventEpoch?: string | null;
};

/**
 * Renderer→main release of a runtime-event subscription. Exactly one binding
 * shape is valid per request — remote `{ id, projectId }` or local
 * `{ rootPath }` — mirroring the subscribe descriptor so main re-derives the
 * same request key. The `never` fields make a mixed or empty payload a type
 * error at the call site; main still validates at runtime.
 */
export type RuntimeEventsReleaseRequest =
  | {
      id: string;
      projectId: string;
      rootPath?: never;
      category?: RemoteRuntimeEventCategory;
    }
  | {
      rootPath: string;
      id?: never;
      projectId?: never;
      category?: RemoteRuntimeEventCategory;
    };

export type RuntimeEventsReleaseResult = {
  released: number;
};

/**
 * "Update & restart", run on a connected machine at this desktop's request.
 *
 * Mirrors the host-side `MachineUpdateAndRestartResult` returned by the
 * `machine.updateAndRestart` runtime method. Deliberately re-declared here
 * rather than imported from the CLI package so the desktop wire contract does
 * not depend on the host's internal module layout.
 */
export type RemoteRuntimeUpdateStepId = "check" | "apply" | "restart";

export type RemoteRuntimeUpdateStepStatus =
  | "ok"
  | "skipped"
  | "failed"
  | "pending";

export type RemoteRuntimeUpdateStep = {
  id: RemoteRuntimeUpdateStepId;
  status: RemoteRuntimeUpdateStepStatus;
  detail: string;
};

/**
 * Which updater took the request. `desktop_app`: the ADE app open on that
 * machine installs its own update and brings the brain with it.
 * `standalone`: no app is open there, so the standalone runtime is replaced.
 * `terminal`: the asking machine ran `ade brain update` in a terminal there,
 * for a build whose app cannot install updates (`isWindowsSelfInstallBlocked`).
 */
export type RemoteRuntimeUpdateRoute = "desktop_app" | "standalone" | "terminal";

export type RemoteRuntimeUpdateAndRestartResult = {
  ok: boolean;
  /** True when a new version was actually installed, not just a restart. */
  updateApplied: boolean;
  currentVersion: string | null;
  targetVersion: string | null;
  steps: RemoteRuntimeUpdateStep[];
  /** One plain line to show the user. Already names the failed step. */
  message: string;
  /** Absent from hosts that predate it; those only had the standalone route. */
  route?: RemoteRuntimeUpdateRoute;
  /**
   * The version the machine should report once it is back, when the update is
   * still in flight. Absent from older hosts: the client then falls back to
   * `targetVersion` for an `ok` result that applied an update.
   */
  pendingVersion?: string | null;
  /** A manual package cannot be changed by the remote update operation. */
  updateInstallMode?: RemoteRuntimeUpdateInstallMode;
  downloadUrl?: string | null;
};

export type RemoteRuntimeLocalWorkMatch = {
  rootPath: string;
  displayName: string;
  gitOriginUrl: string;
  dirtyCount: number;
  workSummary?: RemoteRuntimeProjectWorkSummary | null;
};

export type RemoteRuntimeProjectWorktreeSummary = {
  rootPath: string;
  name: string;
  branchName: string | null;
  dirtyCount: number;
  isPrimary: boolean;
};

export type RemoteRuntimeProjectWorkSummary = {
  rootPath: string;
  laneCount: number;
  checkedLaneCount: number;
  dirtyLaneCount: number;
  dirtyFileCount: number;
  primaryDirtyCount: number;
  lanes: RemoteRuntimeProjectWorktreeSummary[];
};

export type RemoteRuntimeLocalWorkCheckResult = {
  remoteProjectId: string;
  remoteDisplayName: string;
  remoteGitOriginUrl: string | null;
  remoteWorkSummary?: RemoteRuntimeProjectWorkSummary | null;
  matches: RemoteRuntimeLocalWorkMatch[];
  hasDirtyWork: boolean;
};

/** Which ADE client asked a machine for an update (`machine.updateAndRestart`). */
export type UpdateRequestClientKind = "desktop" | "ios" | "web" | "cli" | "agent" | "unknown";

export type UpdateRequestedBy = {
  /** The asking machine's name, as `sanitizeUpdateRequestedBy` leaves it. */
  machineName?: string | null;
  clientKind?: UpdateRequestClientKind | null;
};

const REQUESTED_BY_NAME_CHARS = 48;
const UPDATE_REQUEST_CLIENT_KINDS: ReadonlySet<string> = new Set<UpdateRequestClientKind>([
  "desktop",
  "ios",
  "web",
  "cli",
  "agent",
  "unknown",
]);

/**
 * A machine name safe to log and to put in a prompt: no control, format or
 * line-separator characters; only letters, digits, spaces and `. _ - ' ’ ( )`;
 * spaces collapsed; at most 48 characters. Null when nothing is left.
 */
export function sanitizeMachineName(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const cleaned = value
    .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, "")
    .replace(/[^\p{L}\p{N} ._\-'’()]+/gu, "")
    .replace(/\s+/gu, " ")
    .trim()
    .slice(0, REQUESTED_BY_NAME_CHARS)
    .trim();
  return cleaned || null;
}

/** Only a known client kind, lower-cased; null for anything else. */
export function sanitizeUpdateRequestClientKind(value: unknown): UpdateRequestClientKind | null {
  const raw = typeof value === "string" ? value.trim().toLowerCase() : "";
  return UPDATE_REQUEST_CLIENT_KINDS.has(raw) ? raw as UpdateRequestClientKind : null;
}

/**
 * A `requestedBy` value from the wire, made safe to log and to show. Null
 * when nothing usable is left.
 */
export function sanitizeUpdateRequestedBy(value: unknown): UpdateRequestedBy | null {
  if (!value || typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  const machineName = sanitizeMachineName(record.machineName);
  const clientKind = sanitizeUpdateRequestClientKind(record.clientKind);
  if (!machineName && !clientKind) return null;
  return { ...(machineName ? { machineName } : {}), ...(clientKind ? { clientKind } : {}) };
}

/**
 * A brain's answer to `ping`. `hostFrozenMs`: the brain's own event loop was
 * frozen for this long while the ping waited (`brainPingReply`), so the round
 * trip measured the freeze, not the network. Absent on an older brain.
 */
export type RuntimePingReply = {
  pong: true;
  at: string;
  hostFrozenMs?: number;
};
