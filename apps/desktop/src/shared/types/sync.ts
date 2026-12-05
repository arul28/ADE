import type { SessionToolUse } from "../sessionToolUse";
import type {
  AgentChatCodexApprovalPolicy,
  AgentChatCodexConfigSource,
  AgentChatCodexSandbox,
  AgentChatDevinPermissionMode,
  AgentChatDroidPermissionMode,
  AgentChatEventEnvelope,
  AgentChatEventHistoryPage,
  AgentChatMusePermissionMode,
  AgentChatPermissionMode,
  AgentChatSpawnKind,
} from "./chat";
import type { MachineTailnetHttpsRoute } from "./account";
import type { PersonalChatRemoteCommandAction } from "./personalChats";
import type { ChatLaunchEvent } from "./chatLaunch";
import type { BotEvent } from "./bots";
import type {
  CloneProjectInput,
  CreateProjectInput,
  ListMyGitHubReposInput,
  ListMyGitHubReposResult,
  ProjectBrowseInput,
  ProjectBrowseResult,
} from "./core";
import type {
  ExternalSessionImportArgs,
  ExternalSessionImportResult,
  ExternalSessionListArgs,
  ExternalSessionSummary,
} from "./externalSessions";
import type { ExternalSessionDetail, ExternalSessionDetailArgs } from "./externalSessionDetail";
import type { PtySendToSessionResult, SessionActivityReport, TerminalSessionSummary } from "./sessions";
import type { PairedRuntimeSyncEnvelope } from "./pairedRuntime";
import type { LaneLinearIssue } from "./lanes";
import type {
  MacDesktopClickArgs,
  MacDesktopDragArgs,
  MacDesktopReleaseInputArgs,
  MacDesktopMoveArgs,
  MacDesktopPressArgs,
  MacDesktopRecordingStatus,
  MacDesktopScrollArgs,
  MacDesktopStatus,
  MacDesktopTypeArgs,
} from "./macDesktop";
import type { LinearConnectionStatus } from "./linearSync";
import type { SyncHostConflictPublic, SyncHostReadinessSnapshot } from "./syncHostRecovery";
import { readAccountRefusalCode } from "../accountMachineRefusal";
import { BRAND } from "../brand";
import { installedDesktopAppDisplayName } from "../packageChannel";
import { PRODUCT_NAME_PATTERN } from "../brandNames";

export type SyncScalarBytes = {
  type: "bytes";
  base64: string;
};

export type SyncScalar = string | number | null | SyncScalarBytes;

export type CrsqlChangeRow = {
  table: string;
  pk: SyncScalar;
  cid: string;
  val: SyncScalar;
  col_version: number;
  db_version: number;
  site_id: string;
  cl: number;
  seq: number;
};

export type ApplyRemoteChangesResult = {
  appliedCount: number;
  dbVersion: number;
  touchedTables: string[];
  rebuiltFts: boolean;
};

/** Any integer in the runtime's advertised supported version interval. */
export type SyncProtocolVersion = number;

/** Additive hello capability for in-place ADE Relay account reauthorization. */
export const SYNC_RELAY_REAUTHORIZE_V1_CAPABILITY = "relayReauthorizeV1" as const;

/**
 * Additive hello capability for browser peers that keep no local CRR replica.
 * Such peers fully refetch their query domains after hello and consume only
 * post-connect sync messages as invalidation hints.
 */
export const SYNC_INVALIDATION_ONLY_V1_CAPABILITY = "invalidationOnlyV1" as const;
/** Browser can consume compact `invalidation_batch` envelopes. */
export const SYNC_COMPACT_INVALIDATION_V1_CAPABILITY = "compactInvalidationV1" as const;

/** Hard bounds for compact browser invalidation hints. */
export const SYNC_INVALIDATION_BATCH_MAX_ENVELOPE_BYTES = 16 * 1024;
export const SYNC_INVALIDATION_BATCH_MAX_TABLES = 128;
export const SYNC_INVALIDATION_TABLE_MAX_BYTES = 256;

/** Relay transport readiness protocol used before the ADE sync hello. */
export const SYNC_RELAY_READY_VERSION = 2 as const;

/**
 * Random 32-hex generation minted for each brain control socket. The Worker
 * binds every open/pipe/ready/reject to this epoch so a stale pipe cannot pair
 * with a client admitted by a replacement control.
 */
export type SyncRelayControlEpoch = string;

export type SyncRelayControlOpen = {
  t: "open";
  id: string;
  epoch: SyncRelayControlEpoch;
  /** Present when the client connected with `?ready=2`. */
  readyVersion?: typeof SYNC_RELAY_READY_VERSION;
};

export type SyncRelayControlReady = {
  t: "ready";
  id: string;
  epoch: SyncRelayControlEpoch;
};

export type SyncRelayControlReject = {
  t: "reject";
  id: string;
  epoch: SyncRelayControlEpoch;
  code: number;
  reason: string;
};

/** Immediate negotiation frame from a Worker that understands `?ready=2`. */
export type SyncRelayClientAccepted = {
  t: "accepted";
  v: typeof SYNC_RELAY_READY_VERSION;
};

/** Final client-visible frame after both Relay pipe and local bridge are OPEN. */
export type SyncRelayClientReady = {
  t: "ready";
  v: typeof SYNC_RELAY_READY_VERSION;
};

/**
 * Wire-level payload compression. `gzip` is the legacy, implicitly enabled
 * codec retained for peers that predate negotiation; `deflate` is used only
 * after both sides explicitly negotiate it in hello/hello_ok.
 */
export type SyncCompressionCodec = "none" | "gzip" | "deflate";
export const SYNC_APPLICATION_COMPRESSION_CODECS = ["deflate"] as const;
export type SyncApplicationCompressionCodec =
  (typeof SYNC_APPLICATION_COMPRESSION_CODECS)[number];
export const SYNC_APPLICATION_COMPRESSION_THRESHOLD_BYTES = 512;
export const SYNC_CHUNKED_ENVELOPES_CAPABILITY = "chunkedEnvelopes";
/**
 * Hello capability a client declares when it can decode compressed envelopes
 * delivered as binary websocket frames instead of base64 inside JSON text.
 * Peers that do not declare it keep the base64 wire byte for byte.
 */
export const SYNC_BINARY_ENVELOPES_CAPABILITY = "binaryEnvelopes";
/**
 * Hello capability a client declares when it accepts a chat replay snapshot
 * whose streaming deltas have been folded into the message they belong to.
 * Clients that do not declare it receive every individual delta, unchanged.
 */
export const SYNC_FOLDED_REPLAY_CAPABILITY = "foldedReplay";
/**
 * Hello capability a phone declares when it accepts the slim mobile chat wire:
 * subagent progress folded per agent (snapshot) and coalesced per agent per
 * second (live), and tool results delivered as a bounded head slice that the
 * client fetches in full through `chat_tool_result` when the user expands the
 * row. See `shared/chatMobileSlim.ts` for each rule and why it keeps every
 * user-visible outcome.
 *
 * Desktop, hosted web and the TUI never declare it: they render the full work
 * timeline and keep every event. A client that does not declare it receives
 * exactly the wire it receives today.
 */
export const SYNC_MOBILE_CHAT_SLIM_CAPABILITY = "mobileChatSlimV1";

/**
 * Hello capability a phone declares when it understands a `chat_subscribe`
 * answer carrying `unavailable` (see `SyncChatSubscribeSnapshotPayload`). A
 * host that cannot serve a subscribe (a project scope it refuses, a request
 * with no scope, a transcript it cannot read) answers such a peer with the
 * reason instead of staying silent. A peer that does not declare it gets no
 * answer, as before: an older phone would read an empty snapshot as an empty
 * chat.
 */
export const SYNC_CHAT_SUBSCRIBE_UNAVAILABLE_CAPABILITY = "chatSubscribeUnavailableV1";

export type SyncPayloadEncoding = "json" | "base64";

export type SyncPeerPlatform = "macOS" | "linux" | "windows" | "iOS" | "unknown";

export type SyncPeerDeviceType = "desktop" | "phone" | "vps" | "browser" | "unknown";

export type SyncPeerMetadata = {
  deviceId: string;
  deviceName: string;
  platform: SyncPeerPlatform;
  deviceType: SyncPeerDeviceType;
  siteId: string;
  dbVersion: number;
  /**
   * Per-host-DB changeset cursors keyed by the host project DB's cr-sqlite
   * site id. A brain hosts one project DB at a time and each DB has its own
   * db_version sequence, so a single `dbVersion` is meaningless after the
   * hosted project changes — the host picks its own site's entry and falls
   * back to `dbVersion` for older clients.
   */
  dbVersionBySite?: Record<string, number>;
  /**
   * One id/timestamp shared by every route candidate in a single connection
   * race. Hosts use it to prevent a late losing route from evicting the winner.
   * Older clients omit it and retain last-successful-hello behavior.
   */
  connectionAttempt?: {
    id: string;
    /** Strictly monotonic per device, expressed as Unix epoch milliseconds. */
    startedAtMs: number;
  };
  /**
   * `"probe"`: a connection test. A host that advertises `connectionProbe`
   * checks the pairing, answers hello_ok and closes, and never lets it replace
   * the device's open connection. Absent means a real connection.
   */
  connectionPurpose?: "probe";
  /**
   * Additive hello capabilities. `runtimeOnly` means the client consumes only
   * rpc/fwd envelopes; hosts honor it only for an authenticated pairing record
   * carrying the server-issued runtime-host grant.
   */
  capabilities?: string[];
  appVersion?: string;
  appBuild?: string;
  bundleIdentifier?: string;
  /**
   * Host only: how long ago its brain started, by the wall clock, when it
   * answered this hello. A start after the update a phone sent means the brain
   * restarted (an age, so the phone's clock needs no sync). Additive: older
   * phones ignore it. See `ade-cli/src/lib/hostUpdateFacts.ts`.
   */
  startedAgoMs?: number;
  /** Host only: what kept its last update from installing (Windows). */
  lastUpdateBlock?: SyncHostUpdateBlock;
  /**
   * `"roster"` marks a light socket that carries only the machine-wide roster,
   * cross-project chats and routed commands. Hosts never replicate CRDT
   * changesets to it, ignore any it sends, and never record a delivered
   * cursor for it. Absent (or any other value) means a full replica, as
   * before. Hosts that honor it say so with the `rosterPeer` hello feature.
   */
  syncRole?: "roster";
};

/**
 * The processes that held files in a Windows install folder open when an
 * update could not replace it (`apps/desktop/build/ade-update-holders.ps1`,
 * read by `ade-cli/src/lib/hostUpdateFacts.ts`). `ageMs`, not a time: the
 * reader's clock is another machine's.
 */
export type SyncHostUpdateBlock = {
  ageMs: number;
  targetVersion: string | null;
  holders: UpdateBlockHolder[];
};

/** One process that held a file in the install folder open (`readUpdateBlockHolders`). */
export type UpdateBlockHolder = { pid: number; name: string; path: string | null };

export type SyncPeerConnectionState = SyncPeerMetadata & {
  connectedAt: string;
  lastSeenAt: string;
  lastAppliedAt: string | null;
  remoteAddress: string | null;
  remotePort: number | null;
  latencyMs: number | null;
  syncLag: number;
  // Legacy internal/wire flag. User-facing copy should say "host".
  isBrain: boolean;
  isHost?: boolean;
  isAuthenticated: boolean;
  /**
   * A lane-sharing guest (another ADE account). Its `deviceName` is set by
   * the host ("Guest" and a short user id), never the name the guest sent.
   */
  laneShareGuest?: boolean;
};

// Legacy internal/wire role names kept for sync protocol compatibility.
/**
 * `unknown` is only for a snapshot the desktop synthesized because the runtime
 * could not be read (see buildMachineOnlySyncSnapshot). It says nothing about
 * whether the client is connected, so it must not read as "disconnected".
 */
export type SyncConnectionState = "disconnected" | "connecting" | "connected" | "error" | "unknown";

export type SyncRole = "brain" | "viewer";

export type SyncMode = "standalone" | "brain" | "viewer";

export type SyncRuntimeRole = "host" | "viewer";

export type SyncRuntimeMode = "standalone" | "host" | "viewer";

export type SyncDeviceRecord = {
  deviceId: string;
  siteId: string;
  name: string;
  platform: SyncPeerPlatform;
  deviceType: SyncPeerDeviceType;
  createdAt: string;
  updatedAt: string;
  lastSeenAt: string | null;
  lastHost: string | null;
  lastPort: number | null;
  tailscaleIp: string | null;
  ipAddresses: string[];
  metadata: Record<string, unknown>;
};

export type SyncClusterState = {
  clusterId: string;
  // Legacy storage field name for the current host machine.
  brainDeviceId: string;
  brainEpoch: number;
  hostDeviceId?: string;
  hostEpoch?: number;
  updatedAt: string;
  updatedByDeviceId: string;
};

export type SyncDesktopConnectionDraft = {
  host: string;
  port: number;
  token: string;
  authKind?: "bootstrap" | "paired";
  pairedDeviceId?: string | null;
  lastRemoteDbVersion?: number;
};

export type SyncClientStatus = {
  state: SyncConnectionState;
  host: string | null;
  port: number | null;
  connectedAt: string | null;
  lastSeenAt: string | null;
  latencyMs: number | null;
  syncLag: number | null;
  lastRemoteDbVersion: number;
  // Legacy internal naming. This points to the current host device.
  brainDeviceId: string | null;
  hostDeviceId?: string | null;
  // User-facing display field for the current host name.
  hostName: string | null;
  error: string | null;
  message: string | null;
  savedDraft: Omit<SyncDesktopConnectionDraft, "token"> | null;
};

export type SyncTransferBlockerKind =
  | "chat_runtime"
  | "terminal_session";

export type SyncTransferBlocker = {
  kind: SyncTransferBlockerKind;
  id: string;
  label: string;
  detail: string;
};

export type SyncTransferReadiness = {
  ready: boolean;
  blockers: SyncTransferBlocker[];
  survivableState: string[];
};

export type SyncGetStatusArgs = {
  /**
   * Transfer readiness scans active chats and terminal sessions. Top-level
   * chrome can skip it when it only needs the connection label.
   */
  includeTransferReadiness?: boolean;
  forceTransferReadiness?: boolean;
  /**
   * Only with `includeTransferReadiness` off. With nothing cached yet, the read
   * computes the readiness and waits for it (bounded) instead of returning the
   * skipped placeholder. Set by a caller that acts on `ready`, such as
   * `ade sync status`. Left off, the read gets the placeholder without starting
   * the computation.
   */
  awaitTransferReadiness?: boolean;
  /**
   * False leaves out the pairing token and PIN (`bootstrapToken`,
   * `pairingPin`). Set by a caller that never shows them, such as the
   * account publisher's 2-second relay check: it then reads no secret file.
   */
  includePairingSecrets?: boolean;
};

export type SyncDeviceRuntimeState = SyncDeviceRecord & {
  isLocal: boolean;
  // Legacy internal/wire flag. User-facing copy should say "host".
  isBrain: boolean;
  isHost?: boolean;
  connectionState: "self" | "connected" | "disconnected";
  connectedAt: string | null;
  lastAppliedAt: string | null;
  remoteAddress: string | null;
  remotePort: number | null;
  latencyMs: number | null;
  syncLag: number | null;
};

export function peerToRuntimeDeviceState(
  peer: SyncPeerConnectionState,
  metadata: SyncDeviceRecord["metadata"] = {},
): SyncDeviceRuntimeState {
  return {
    deviceId: peer.deviceId,
    siteId: peer.siteId,
    name: peer.deviceName,
    platform: peer.platform,
    deviceType: peer.deviceType,
    createdAt: peer.connectedAt,
    updatedAt: peer.lastSeenAt,
    lastSeenAt: peer.lastSeenAt,
    lastHost: peer.remoteAddress,
    lastPort: peer.remotePort,
    tailscaleIp: null,
    ipAddresses: [],
    metadata,
    isLocal: false,
    isBrain: peer.isBrain,
    isHost: peer.isHost,
    connectionState: "connected",
    connectedAt: peer.connectedAt,
    lastAppliedAt: peer.lastAppliedAt,
    remoteAddress: peer.remoteAddress,
    remotePort: peer.remotePort,
    latencyMs: peer.latencyMs,
    syncLag: peer.syncLag,
  };
}

export type SyncTailnetDiscoveryState =
  | "disabled"
  | "publishing"
  | "published"
  | "pending_approval"
  | "unavailable"
  | "failed";

export type SyncTailnetDiscoveryStatus = {
  state: SyncTailnetDiscoveryState;
  serviceName: string;
  servicePort: number;
  target: string | null;
  updatedAt: string | null;
  error: string | null;
  stderr: string | null;
  /** The secure `tailscale serve --https` route beside the TCP one. Absent from older hosts. */
  https?: MachineTailnetHttpsRoute;
};

export type SyncAccountDirectoryState =
  | "published"
  /** Sync is genuinely turned off on this computer. Nothing is trying. */
  | "sync_disabled"
  /**
   * Sync is meant to run here but has not come up yet — the publisher has made
   * no attempt, or the sync host is still failing and retrying. Distinct from
   * `sync_disabled` because the copy for the two is not the same sentence:
   * this state was reported as "sync is off on this computer" while ADE was in
   * fact retrying a read it could not complete.
   */
  | "sync_not_started"
  | "no_active_sync_scope"
  | "snapshot_failed"
  | "machine_key_unavailable"
  | "missing_pairing_connect_info"
  | "not_host"
  | "account_signed_out"
  | "token_unreadable"
  | "invalid_directory_url"
  | "http_error"
  | "token_timeout"
  | "http_timeout"
  | "timeout"
  | "transport_error";

/**
 * Which path ended a token-leg publish attempt, sent as `cause` on
 * `ade_publish_failing`. `token_unreadable` alone is reached three ways, and
 * only this splits them in analytics:
 * - `status_read_error`: the brain could not read account status at all.
 * - `session_expired` / `session_unreadable`: the stored session needs a
 *   sign-in or a repair (the desktop shows its banner for both).
 * - `no_access_token`: signed in, yet the token read returned nothing or
 *   failed in a way a retry will not fix (an unusable `ADE_ACCOUNT_TOKEN`).
 * - `token_refresh_failed`: signed in, and the refresh failed temporarily
 *   (network, Clerk 5xx, a peer mid-rotation). Recorded as `transport_error`,
 *   not `token_unreadable`, because it clears on its own.
 */
export const ACCOUNT_PUBLISH_FAILURE_CAUSES = [
  "status_read_error",
  "session_expired",
  "session_unreadable",
  "no_access_token",
  "token_refresh_failed",
] as const;

export type AccountPublishFailureCause = (typeof ACCOUNT_PUBLISH_FAILURE_CAUSES)[number];

/**
 * True for publish failures caused by the brain's own copy of the account
 * session being unreadable on this Mac — it could not decrypt the stored
 * session, could not read account status, or could not read/refresh the
 * account token. A brain restart is the known remediation: the replacement
 * process re-reads the keychain from scratch and can decrypt again.
 *
 * Deliberately narrow. Network, HTTP, and genuinely-signed-out states are not
 * fixed by restarting, so offering a repair for them would be a lie.
 */
export function isBrainAccountSessionFailure(
  state: SyncAccountDirectoryState | null | undefined,
): boolean {
  return state === "token_unreadable";
}

const SYNC_ACCOUNT_DIRECTORY_STATES: readonly SyncAccountDirectoryState[] = [
  "published",
  "sync_disabled",
  "sync_not_started",
  "no_active_sync_scope",
  "snapshot_failed",
  "machine_key_unavailable",
  "missing_pairing_connect_info",
  "not_host",
  "account_signed_out",
  "token_unreadable",
  "invalid_directory_url",
  "http_error",
  "token_timeout",
  "http_timeout",
  "timeout",
  "transport_error",
];

const ACCOUNT_DIRECTORY_TIMEOUT_OR_TRANSPORT_STATES: ReadonlySet<SyncAccountDirectoryState> = new Set([
  "http_timeout",
  "timeout",
  "transport_error",
]);

/**
 * The publish request to the account directory got no reply at all: a timeout
 * or a transport error on the HTTP leg, never an HTTP answer. The directory
 * sits on Cloudflare's edge, which answers even when the service behind it is
 * down, so silence almost always means this computer is offline. The advice
 * table words this case that way, and the desktop's offline check reads it.
 *
 * Not the token leg: `transport_error` there also covers a sign-in service
 * that answered 429 or 5xx, or another process holding the refresh. Not the
 * setup leg either: that is the publisher failing on this computer. A brain
 * built before `failedLeg` sends none, and its timeout states are the HTTP
 * leg's (`token_timeout` is its own state).
 */
export function isAccountDirectoryNoReply(
  health: Pick<SyncAccountDirectoryHealth, "state" | "failedLeg"> | null | undefined,
): boolean {
  if (!health || !ACCOUNT_DIRECTORY_TIMEOUT_OR_TRANSPORT_STATES.has(health.state)) return false;
  return health.failedLeg == null || health.failedLeg === "http";
}

/**
 * Narrows a publisher state that arrived over RPC as an untyped string.
 *
 * The widening belongs here, at the trust boundary, rather than in a caller's
 * signature where it would silently disable exhaustiveness checking on the
 * switch below.
 */
export function isSyncAccountDirectoryState(
  value: string | null | undefined,
): value is SyncAccountDirectoryState {
  return typeof value === "string"
    && (SYNC_ACCOUNT_DIRECTORY_STATES as readonly string[]).includes(value);
}

export type UnpublishedMachineAdvice = {
  /** What is true right now, in the user's terms. Never a raw diagnostic. */
  summary: string;
  /** What clears it. Null when nothing the user does would help. */
  nextAction: string | null;
};

/** The process holding the machine-wide sync-host lease when it is not us. */
export type CompetingSyncHostOwner = {
  /** The owning runtime's app name, e.g. `ADE Alpha`; null when unknown. */
  appName: string | null;
  /** The owning process's pid; null when it could not be read. */
  pid: number | null;
};

/**
 * The publisher's `skipReason` for `no_active_sync_scope`.
 *
 * `skipReason` is the only field the publisher health round-trips to the popover
 * and `ade doctor`, and the owning process is the one fact a person needs to end
 * the condition. One producer here and one reader below, so the pid cannot be
 * written in a shape the popover fails to parse.
 */
export function competingSyncHostSkipReason(owner: CompetingSyncHostOwner): string {
  const pid = Number.isFinite(owner.pid) && (owner.pid as number) > 0
    ? Math.floor(owner.pid as number)
    : null;
  // People never see it: the summary below is what they read. The reader
  // accepts the pre-rename "Another ADE app" too.
  if (pid == null) {
    return `Another ${BRAND.NAME} app on this computer owns sync for this machine.`;
  }
  // The installed app's name (ADE, ADE Alpha), mapped for display by the reader.
  const name = owner.appName?.trim() || BRAND.NAME;
  return `Another ${BRAND.NAME} app on this computer owns sync for this machine (${name}, pid ${pid}).`;
}

const OTHER_APP_OWNS_SYNC = new RegExp(String.raw`^Another ${PRODUCT_NAME_PATTERN} app on this computer owns sync for this machine \((.*), pid (\d+)\)\.$`);

/**
 * Reads the owning process back out of a `no_active_sync_scope` skipReason.
 * Returns null for the plain, owner-less sentence and for any other state.
 */
export function readCompetingSyncHostOwner(
  health: SyncAccountDirectoryHealth | null | undefined,
): CompetingSyncHostOwner | null {
  const reason = health?.skipReason;
  if (!reason) return null;
  const match = OTHER_APP_OWNS_SYNC.exec(reason);
  if (!match) return null;
  const pid = Number.parseInt(match[2]!, 10);
  if (!Number.isFinite(pid) || pid <= 0) return null;
  return { appName: match[1]!.trim() || null, pid };
}

/**
 * A sign-in refresh that failed for a reason that clears on its own: no reply,
 * a sign-in service answering 429 or 5xx, or another process mid-refresh.
 */
const SIGN_IN_REFRESH_RETRYING = `can't refresh your ${BRAND.NAME} sign-in right now, retrying`;

/** The one next step that ends a competing sync host: quit the other ADE app. */
export const QUIT_COMPETING_SYNC_HOST_ADVICE = `Quit that ${BRAND.NAME} to let this one host sync.`;

/**
 * User-facing advice for a machine that is signed in but not published.
 *
 * One table, consumed by both the desktop Connections pane and `ade setup`.
 * They previously kept hand-mirrored copies that had already drifted: the pane
 * covered every state while the CLI covered one and printed the publisher's raw
 * `skipReason` for the rest — the exact thing both files' comments condemned.
 *
 * Never render `skipReason` from this state. Those strings are internal
 * diagnostics ("No active sync scope is available."); a real user saw one and it
 * told them a fault had occurred and nothing about how to clear it.
 */
export function describeUnpublishedAccountDirectory(
  state: SyncAccountDirectoryState,
  /**
   * The publisher health behind `state`, when the caller has it. Two branches
   * consult it: `http_error`, where a 403 whose reason names a refusal is the
   * directory *answering* rather than failing to be reached, and
   * `no_active_sync_scope`, whose `skipReason` names the ADE app that owns sync.
   * Optional so CLI callers that only have the state keep today's text.
   */
  health?: SyncAccountDirectoryHealth | null,
): UnpublishedMachineAdvice {
  switch (state) {
    case "published":
      return { summary: `published to your ${BRAND.NAME} account`, nextAction: null };
    case "no_active_sync_scope": {
      // NOT "open a project" any more. A brain with no project registered now
      // publishes on its own, so the only way to reach this state is another ADE
      // process on this computer holding the machine-wide sync-host lease — and
      // that process is the one publishing this machine. Telling the user to
      // open a project would hand them an action that cannot change anything.
      //
      // When the publisher named the owning process in its `skipReason`, name it
      // here too: "another ADE app" is not actionable, but "ADE Alpha, pid 9253"
      // is the app the user has to quit.
      const owner = readCompetingSyncHostOwner(health ?? null);
      if (owner?.pid != null) {
        return {
          summary: `another ${BRAND.NAME} app on this computer owns sync for this machine (${owner.appName ? installedDesktopAppDisplayName(owner.appName) : BRAND.NAME}, pid ${owner.pid})`,
          nextAction: QUIT_COMPETING_SYNC_HOST_ADVICE,
        };
      }
      return {
        summary: `another ${BRAND.NAME} app on this computer owns sync for this machine`,
        nextAction: `${BRAND.CLI} doctor`,
      };
    }
    case "not_host":
      return {
        summary: `this computer publishes through your main ${BRAND.NAME} host`,
        nextAction: null,
      };
    case "sync_disabled":
      return {
        summary: "sync is off on this computer, so other devices can't reach it",
        nextAction: null,
      };
    case "sync_not_started":
      // Only ever true, never "off": this is also what a brain reports while
      // its sync host is failing and retrying, and telling someone sync is off
      // sends them looking for a switch that is already on.
      return {
        summary: "other devices can't reach this computer yet",
        nextAction: "Start sync",
      };
    case "missing_pairing_connect_info":
      return {
        summary: "waiting for this computer's connection details",
        nextAction: null,
      };
    case "machine_key_unavailable":
      return {
        summary: "this computer isn't registered yet",
        nextAction: `restart ${BRAND.NAME}`,
      };
    case "account_signed_out":
      // The window has a session but the brain does not, so signing in again is
      // what hands the brain one it can use.
      return {
        summary: `the ${BRAND.NAME} background service is signed out`,
        nextAction: "ade connect",
      };
    case "token_unreadable":
      // A Repair control renders beside this in the pane
      // (isBrainAccountSessionFailure), so the summary names the fault and lets
      // the button carry the verb.
      return {
        summary: `the ${BRAND.NAME} background service can't read your account session`,
        nextAction: "ade brain restart",
      };
    case "http_error": {
      // "Can't reach your ADE account" was a lie when the directory was reached
      // and answered that this machine is not on the account. The refusal code
      // rides `lastHttpReason`, so branch on it rather than on the state alone.
      const refusalCode = readAccountRefusalCode(health ?? null);
      if (refusalCode === "machine_revoked") {
        return {
          summary: `this computer was removed from your ${BRAND.NAME} account`,
          nextAction: "Reconnect this computer",
        };
      }
      if (refusalCode === "pairing_authentication_required") {
        return {
          summary: "confirm it's you to reconnect this computer",
          nextAction: "Confirm it's you",
        };
      }
      // The directory answered, just not with a yes (a 5xx, or a 4xx with no
      // refusal code). The network is fine; the service is not.
      return {
        summary: `${BRAND.NAME}'s account service is having trouble right now, retrying`,
        nextAction: null,
      };
    }
    case "token_timeout":
      return { summary: SIGN_IN_REFRESH_RETRYING, nextAction: null };
    case "http_timeout":
    case "timeout":
    case "transport_error": {
      // Nothing came back from the directory (see `isAccountDirectoryNoReply`).
      // Saying "can't reach your ADE account" read like the account was broken.
      // A caller with only the state (the CLI) gets the directory's wording.
      const failedLeg = health?.failedLeg ?? null;
      if (isAccountDirectoryNoReply({ state, failedLeg })) {
        return { summary: "no internet connection, retrying", nextAction: null };
      }
      if (failedLeg === "token" || failedLeg === "token_refresh_401") {
        return { summary: SIGN_IN_REFRESH_RETRYING, nextAction: null };
      }
      return { summary: `${BRAND.NAME} couldn't publish this computer to your account, retrying`, nextAction: null };
    }
    case "snapshot_failed":
    case "invalid_directory_url":
      return {
        summary: "this computer isn't published yet",
        nextAction: `restart ${BRAND.NAME}`,
      };
  }
}

/**
 * What the one button on a "this computer" card should say, and what pressing
 * it does. The label follows the brain's refusal code — the same code the
 * publisher already reports on `lastHttpReason` — so the two surfaces that
 * render this card can never word it differently.
 *
 * A plain publish failure that the directory did not refuse gets "Retry"; a
 * healthy or inactive state gets no button at all.
 */
export type ThisComputerAction = {
  /** The button's label, or null when this state offers nothing to press. */
  label: string | null;
  /** The reconnect has to prove a fresh sign-in before it can go through. */
  needsSignIn: boolean;
  /** A plain retry of the failed publish. */
  retry: boolean;
  /**
   * Nobody on this computer hosts sync, so the publisher cannot run. The
   * button starts (or re-hosts) sync through the brain's own recovery, the
   * same repair the phone's "Fix connection" runs.
   */
  startSync: boolean;
};

/**
 * States where nothing has failed. They get no action button: `sync_disabled`
 * means the user turned sync off, and the rest are "not this computer's turn".
 */
const ACCOUNT_DIRECTORY_INACTIVE_STATES: ReadonlySet<SyncAccountDirectoryState> = new Set([
  "sync_disabled",
  "no_active_sync_scope",
  "not_host",
  "account_signed_out",
  "machine_key_unavailable",
  "missing_pairing_connect_info",
]);

export function thisComputerAction(
  state: SyncAccountDirectoryState,
  health?: SyncAccountDirectoryHealth | null,
): ThisComputerAction {
  const none = { needsSignIn: false, retry: false, startSync: false };
  if (state === "published") return { label: null, ...none };
  const refusal = readAccountRefusalCode(health ?? null);
  if (refusal === "machine_revoked") {
    return { label: "Reconnect this computer", ...none };
  }
  if (refusal === "pairing_authentication_required") {
    return { label: "Confirm it's you", ...none, needsSignIn: true };
  }
  if (isBrainAccountSessionFailure(state)) {
    // The Repair control owns this one; the card renders it beside the line.
    return { label: "Repair", ...none };
  }
  if (state === "sync_not_started") {
    // Not "retry": nothing was published to retry. The sync host is down on
    // this computer, and the brain's own recovery is the way back up.
    return { label: "Start sync", ...none, startSync: true };
  }
  if (ACCOUNT_DIRECTORY_INACTIVE_STATES.has(state)) {
    return { label: null, ...none };
  }
  return { label: "Retry", ...none, retry: true };
}

/** Which step of a publish attempt failed. */
export type SyncAccountDirectoryFailedLeg = "setup" | "snapshot" | "token" | "token_refresh_401" | "http";

export const SYNC_ACCOUNT_DIRECTORY_FAILED_LEGS: readonly SyncAccountDirectoryFailedLeg[] = [
  "setup",
  "snapshot",
  "token",
  "token_refresh_401",
  "http",
];

export type SyncAccountDirectoryLegDurations = {
  snapshot: number | null;
  token: number | null;
  http: number | null;
};

/** Last account-directory publisher outcome for this machine brain. */
export type SyncAccountDirectoryHealth = {
  state: SyncAccountDirectoryState;
  skipReason: string | null;
  directoryOrigin: string | null;
  lastAttemptAt: number | null;
  lastSuccessAt: number | null;
  lastHttpStatus: number | null;
  lastHttpReason: string | null;
  reachableEndpointCount: number;
  lastLegDurations: SyncAccountDirectoryLegDurations;
  failingSinceMs: number | null;
  /**
   * The step the current failure happened on; null when nothing failed. The
   * state alone can name the wrong one: `transport_error` is recorded for a
   * failed sign-in refresh as well as for a directory request that got no
   * reply. Optional because brains built before this field never send it.
   */
  failedLeg?: SyncAccountDirectoryFailedLeg | null;
  /**
   * When the account removed this machine (ISO), while the directory refuses
   * it. The desktop names the date in its banner. Optional because brains
   * built before this field never send it.
   */
  revokedAt?: string | null;
  /**
   * The current refusal signed this computer out (`signOut: true` on the
   * directory's answer, or `machine_signed_out`). Optional for the same
   * reason as `revokedAt`.
   */
  signOut?: boolean | null;
  /**
   * Epoch ms at which the person hid this computer from the account's list
   * ("Forget"), while the directory answers its heartbeat `forgotten: true`.
   * It is still signed in; the publisher beats every 10 minutes and a
   * deliberate reconnect (`pairing: true`) lists it again. Optional for the
   * same reason as `revokedAt`.
   */
  forgottenAt?: number | null;
  /**
   * Epoch ms at which the automatic repair stopped trying for the current
   * refusal. Cleared by the next successful publish. Optional for the same
   * reason as `revokedAt`.
   */
  recoveryGaveUpAt?: number | null;
};

export function createSyncAccountDirectoryHealth(
  state: SyncAccountDirectoryState,
  skipReason: string | null,
  overrides: Partial<Omit<SyncAccountDirectoryHealth, "state" | "skipReason">> = {},
): SyncAccountDirectoryHealth {
  return {
    state,
    skipReason,
    directoryOrigin: null,
    lastAttemptAt: null,
    lastSuccessAt: null,
    lastHttpStatus: null,
    lastHttpReason: null,
    reachableEndpointCount: 0,
    lastLegDurations: {
      snapshot: null,
      token: null,
      http: null,
    },
    failingSinceMs: null,
    ...overrides,
  };
}

export type SyncRouteHealth = {
  listener: {
    listenerBound: boolean;
    /** Some local route (the port itself, or a side door) answers as ADE. */
    loopbackAdeValidated: boolean;
    port: number | null;
    lastFailureAt: string | null;
    reason: string | null;
    lastSuccessAt: string | null;
    /**
     * Program name of another process holding 127.0.0.1:<port> (e.g.
     * "workerd"); never a path or arguments. Also set while a side door
     * answers in its place.
     */
    shadowedBy?: string | null;
  };
  tailscale: {
    enabled: boolean;
    tailscalePublished: boolean;
    tailscaleReachable: boolean;
    lastFailureAt: string | null;
    reason: string | null;
    lastSuccessAt: string | null;
    /** `wss://<name>.ts.net:<port>` while the HTTPS route is published and reachable. */
    httpsUrl?: string | null;
  };
  relay: {
    enabled: boolean;
    /** The owner turned ADE Relay off on this computer. */
    turnedOff?: boolean;
    relayControlConnected: boolean;
    relayBridgeValidated: boolean;
    lastFailureAt: string | null;
    skipReason: string | null;
    lastControlError: string | null;
    lastControlOpenAt: string | null;
    lastBridgeValidationAt: string | null;
    /**
     * The relay control is deliberately NOT redialing. Set when the relay
     * evicted this host with close code 4505 ("replaced by newer host"),
     * which means another ADE process on this machine claimed the same
     * machineKey. Redialing there is self-harm: the two processes evict each
     * other in a tight loop and relay stays down for both.
     */
    relayControlSuppressed?: boolean;
    relayControlSuppressedReason?: string | null;
    /**
     * Epoch ms when the current uninterrupted control outage began; null while
     * connected. Distinct from `lastFailureAt`, which restamps on every failed
     * attempt and so can never measure how long relay has been down.
     */
    relayControlFailingSinceMs?: number | null;
  };
  accountDirectory: SyncAccountDirectoryHealth;
};

export type SyncRoleSnapshot = {
  mode: SyncMode;
  role: SyncRole;
  /**
   * Why a viewer is a viewer. `saved_connection`: the user connected this
   * runtime to another host on purpose, which is intended and never goes
   * stale. `cluster_record`: the project database still names another,
   * recently seen device as host; once that device counts as gone, this
   * runtime takes hosting back. Absent on a host and on older runtimes.
   */
  viewerReason?: "saved_connection" | "cluster_record";
  runtimeMode?: SyncRuntimeMode;
  runtimeRole?: SyncRuntimeRole;
  localDevice: SyncDeviceRecord;
  // Legacy internal naming for the current host device.
  currentBrain: SyncDeviceRecord | null;
  currentRuntime?: SyncDeviceRecord | null;
  clusterState: SyncClusterState | null;
  bootstrapToken: string | null;
  pairingPin: string | null;
  pairingPinConfigured: boolean;
  /// Optional human name for THIS runtime (one per socket/`siteId`), set so two
  /// runtimes on the same machine are distinguishable. Null when unset.
  runtimeName: string | null;
  pairingConnectInfo: SyncPairingConnectInfo | null;
  connectedPeers: SyncPeerConnectionState[];
  tailnetDiscovery: SyncTailnetDiscoveryStatus;
  routeHealth: SyncRouteHealth;
  client: SyncClientStatus;
  transferReadiness: SyncTransferReadiness;
  /** Absent on older runtimes; false means phone/CRDT sync must not be offered. */
  crdtSyncAvailable?: boolean;
  /**
   * Set only on a fallback snapshot the main process synthesized because the
   * local runtime could not answer (see buildMachineOnlySyncSnapshot), from
   * `sync.getLocalStatus` or a project's `sync.getStatus`. Carries the reason.
   * Its role and routes are placeholders: a reader must treat the snapshot as
   * "couldn't read" (`isDegradedSyncSnapshot`), never as this machine's state.
   * Absent on every real snapshot, so renderers can back off on a degraded
   * read without guessing from route health — which is legitimately all-down
   * on healthy machines that host nothing.
   */
  degradedReason?: string;
  survivableStateText: string;
  blockingStateText: string;
};

export type SyncStatusEventPayload = {
  type: "sync-status";
  snapshot: SyncRoleSnapshot;
};

export type SyncFeatureFlags = {
  fileAccess: true;
  terminalStreaming: true;
  /**
   * The host can re-publish a lane's Mac Desktop H.264 stream as
   * `macDesktop.streamRecord` push notifications. Older hosts omit it, and a
   * client without a decoder keeps the still-image fallback.
   */
  macDesktopStream?: true;
  /**
   * OpenCode chats accept a mid-turn message as an inbox steer (the "inline"
   * send mode). Older hosts omit it and only queue, so a client offers inline
   * for OpenCode only when this is present.
   */
  openCodeInboxSteer?: true;
  /**
   * A bypass merge from above the bottom of a GitHub stack merges layer by
   * layer. Older hosts send one bypass merge GitHub refuses, so a client offers
   * the override above the bottom only when this is present.
   */
  prsStackLayeredBypass?: true;
  /**
   * The host serves `macDesktop.takeControl` and its siblings, so the hosted
   * web client may take the lane's input lease over the sync socket. Advertised
   * only when the control commands are registered, exactly like
   * {@link macDesktopStream}; the phone ignores it (view-only by product
   * decision), and an older host omits it and keeps the watch-only wording.
   */
  macDesktopControl?: true;
  chatStreaming: {
    enabled: true;
  };
  /**
   * Browser invalidation-only sync contract. The host includes this only when
   * the concrete hello requested `invalidationOnlyV1`, confirming it will not
   * replay CRDT history to a browser with no local replica.
   *
   * Older hosts omit this additive feature. Browser clients that require the
   * contract must fail closed; other clients safely ignore it.
   */
  invalidationOnlyV1?: {
    enabled: true;
  };
  /**
   * Compact invalidation envelope contract. Kept separate from
   * `invalidationOnlyV1` so hosts remain compatible with older browsers that
   * negotiated history suppression but only understood `changeset_batch`.
   */
  compactInvalidationV1?: {
    enabled: true;
  };
  /**
   * Cross-project chat "quick look": when enabled, the host honors a
   * `projectId`/`projectRootPath` override on `chat_subscribe` and streams a
   * foreign (non-active) project's chat transcript + live events read-only,
   * without switching the socket's active project. Absent on hosts that
   * predate the feature — clients must fall back to a full project activation.
   */
  crossProjectChat?: {
    enabled: boolean;
  };
  /**
   * Cursor-paged chat history over the already-authorized chat subscription.
   * Works for project, personal, and foreign-project quick-look scopes without
   * activating a runtime just to read older transcript bytes.
   */
  chatHistoryPaging?: {
    enabled: true;
  };
  /**
   * The history-page commands (`chat.getChatEventHistoryPage`,
   * `agentChat.getEventHistoryPage`, `personalChats.getEventHistoryPage`)
   * accept `beforeSequence` (chatLogV2 durable sequence; rows with
   * `sequence < beforeSequence`, precedence over `beforeOffset`). An older
   * host ignores the field and returns the newest page, so clients send it
   * only when this is present.
   */
  chatHistoryPageBySequence?: {
    enabled: true;
  };
  /**
   * Durable chat log protocol: `chat_subscribe` accepts `sinceSequence` +
   * `generation` (durable resume) and `chatLogV2` (turn-aligned snapshot with
   * `pinnedEvents`); acks, `chat_history` pages and roster chat rows carry
   * `historyGeneration` (and `maxSequence` where noted); folded replay rows
   * carry `sequenceStart`. Absent on older hosts.
   */
  chatLogV2?: {
    enabled: true;
    /** Largest persisted byte span a durable resume will replay. */
    resumeMaxBytes: number;
  };
  /**
   * Streamed HTTP attachment upload. When present, a client may mint a ticket
   * with `chat.createAttachmentUpload` and POST the file body to `path` on this
   * host's sync HTTP port instead of base64-ing it through the command channel,
   * which lifts the attachment ceiling to `maxBytes` and allows non-image types.
   * Older hosts omit this field; clients must fall back to
   * `chat.saveTempAttachment` with the legacy image-only cap,
   * `LEGACY_MAX_CHAT_ATTACHMENT_BYTES`.
   */
  attachmentUploadV1?: {
    enabled: true;
    path: string;
    maxBytes: number;
  };
  projectCatalog: {
    enabled: boolean;
  };
  projectActions: {
    enabled: boolean;
  };
  /**
   * The host answers `project_set_icon_request`. Older hosts omit it; a
   * client hides "Change icon…" for a project on such a machine.
   */
  projectIcon?: {
    enabled: true;
    /** Largest icon file the request may carry, in bytes. */
    maxBytes: number;
  };
  changesetAck: {
    enabled: boolean;
  };
  /**
   * The host answers `roster_subscribe` with the machine-wide roster
   * (`roster_snapshot` / `roster_delta`). Older hosts omit it; a host that
   * advertises `enabled: false` stays silent on `roster_subscribe`.
   */
  roster?: {
    enabled: boolean;
    /**
     * The host answers `roster_chats_request` (older chats of a project, by
     * page or by id). Sent only by hosts that cut the roster to its head rows
     * for clients that declare `SYNC_ROSTER_CHAT_PAGES_CAPABILITY`.
     */
    chatPages?: boolean;
  };
  /**
   * The host honors `peer.syncRole: "roster"` on hello (see SyncPeerMetadata):
   * no changeset replication, no cursor bookkeeping for that socket. A client
   * that opens a roster socket must close it on a host without this feature,
   * or the host would replicate the whole project DB to it. Advertised only
   * alongside an enabled `roster` feed, since a roster socket without one
   * would look live and never receive a roster.
   */
  rosterPeer?: {
    enabled: true;
  };
  /**
   * `terminal_*` envelopes may name any project that is open on this machine
   * (the envelope's `projectId`), on a roster socket as well as a full one.
   * The host streams that project's session without a project switch. A
   * project that is not open, or a session it does not have, gets a
   * `terminal_snapshot` with `error` set. Older hosts omit this field.
   */
  rosterTerminal?: {
    enabled: true;
  };
  /**
   * Bidirectional oversized-envelope framing. The host returns this only to a
   * peer that declared the matching hello capability.
   */
  chunkedEnvelopes?: {
    enabled: true;
    maxFrameBytes: number;
  };
  /**
   * Reliable terminal input delivery. When enabled, clients may attach an
   * `inputId` to `terminal_input` and retry until the host replies with
   * `terminal_input_ack`. Older hosts omit this field.
   */
  terminalInputAck?: {
    enabled: boolean;
    /** Client retry eligibility window; receipts are never evicted sooner. */
    retryWindowMs?: number;
    /** Maximum unacknowledged input operations a client may pipeline. */
    maxOutstanding?: number;
  };
  bootstrapAuth: true;
  pairingAuth: {
    enabled: true;
    pinDigits: 6;
  };
  /**
   * The host runs a hello's `pipelined` requests. `accepted` is how many of
   * this hello's requests it took (all of them, or 0 when the list was
   * invalid); the client sends any it did not take itself.
   */
  pipelinedHello?: {
    enabled: true;
    maxEnvelopes: number;
    accepted: number;
  };
  commandRouting: {
    mode: "allowlisted";
    supportedActions: string[];
    /**
     * The command descriptors. Empty when `actionsUnchanged` is true: the
     * client's hello named this exact list by `commandRoutingDigest`, so it
     * keeps the copy it saved.
     */
    actions: SyncRemoteCommandDescriptor[];
    /**
     * Content digest of the full `actions` list. A client that saves the list
     * sends it back as `commandRoutingDigest` in its next hello. Older hosts
     * omit it.
     */
    actionsDigest?: string;
    /**
     * `actions` was left out because the client already holds that list.
     * `supportedActions` and `mobileCompatibility.requiredActions` are then
     * empty too: only a client that saves the descriptors sends the digest,
     * and it derives both from them.
     */
    actionsUnchanged?: true;
    /**
     * The descriptors grouped by scope and policy, sent instead of `actions`
     * and `supportedActions` (both then empty) to a client that declared
     * `SYNC_COMMAND_ROUTING_GROUPS_CAPABILITY`. `actionsDigest` still names the
     * full `actions` list.
     */
    actionGroups?: SyncCommandRoutingActionGroup[];
  };
  /**
   * Additive host/mobile product contract. Older hosts omit this field; clients
   * must still keep the connection alive and enter limited mode.
   */
  mobileCompatibility?: {
    contractVersion: number;
    mode: "full" | "limited";
    requiredActions: string[];
    missingActions: string[];
  };
};

export type SyncHelloPayload = {
  peer: SyncPeerMetadata;
  token?: string;
  auth?: SyncHelloAuth;
  /** Ordered application-layer codecs this client can encode and decode. */
  compression?: SyncApplicationCompressionCodec[];
  /**
   * `commandRouting.actionsDigest` of the descriptor list this client saved
   * from an earlier hello_ok. When it still matches, the host sends
   * `actionsUnchanged` and an empty list instead of the list again. Older
   * hosts ignore it and always send the list.
   */
  commandRoutingDigest?: string;
  /**
   * Requests to run right after this hello is accepted, as if they had
   * arrived on the wire behind it (lanes, work sessions, the open chat's
   * resume). Their answers follow hello_ok with the given request ids, so a
   * reconnect costs one round trip instead of three. A host that runs them
   * says so in `features.pipelinedHello.accepted`; an older host ignores the
   * field and the client sends them itself after hello_ok.
   */
  pipelined?: SyncPipelinedHelloEnvelope[];
  /**
   * `projectCatalogDigest` of the catalog this client got in an earlier
   * hello_ok. When it still matches, hello_ok carries `projects: []` with
   * `projectCatalogUnchanged: true`. Older hosts ignore it.
   */
  projectCatalogDigest?: string;
};

/** One request carried in `hello.pipelined`. */
export type SyncPipelinedHelloEnvelope = {
  type: "command" | "chat_subscribe" | "roster_subscribe" | "project_catalog_request";
  requestId?: string | null;
  projectId?: string | null;
  payload: Record<string, unknown>;
};

/** Most requests one hello may carry in `pipelined`. */
export const SYNC_PIPELINED_HELLO_MAX_ENVELOPES = 8;

export type SyncMobileProjectSummary = {
  id: string;
  displayName: string;
  rootPath: string | null;
  /**
   * Canonical coordinates parsed from the project's GitHub origin. Additive
   * for wire compatibility: older hosts omit both fields, while current hosts
   * send both strings or both nulls.
   */
  repoOwner?: string | null;
  repoName?: string | null;
  defaultBaseRef: string | null;
  lastOpenedAt: string | null;
  iconDataUrl?: string | null;
  laneCount: number;
  isAvailable: boolean;
  isCached: boolean;
  isOpen: boolean;
  /**
   * The account project this folder is a copy of (`ap_` + 32 hex). Sent only
   * when the link belongs to the account signed in on the host
   * (`publicProjectRecord`). Additive: older hosts omit it and older phones
   * ignore it.
   */
  accountProjectId?: string;
  /** The GitHub repository id, when the host knows it. Additive. */
  githubRepoId?: number;
  /** The repository's main folder on the host, and the folder its CTO lives in. Additive. */
  isMain?: boolean;
  holdsCto?: boolean;
};

export type SyncProjectCatalogPayload = {
  projects: SyncMobileProjectSummary[];
};

export type SyncProjectCatalogChunkPayload = {
  catalogId: string;
  index: number;
  total: number;
  done: boolean;
  projects: SyncMobileProjectSummary[];
};

// ---------------------------------------------------------------------------
// All-projects chat roster (mobile hub)
//
// A lightweight, machine-wide projection of every project's lanes + work
// sessions — agent chats, their attached shell rows, AND standalone CLI
// (tracked terminal) sessions, live or ended — so the mobile hub can render
// all projects' sessions-grouped-by-lane at once without activating each
// project. Sourced cheaply from disk (each
// project's `<root>/.ade/ade.db` + `.ade/cache/chat-sessions/*.json`) for
// un-booted projects, with live running/awaiting fidelity overlaid for any
// project scope currently booted on the runtime. Transcripts are NOT included
// here — they load on demand when a chat is opened (which activates that
// project's full sync). Pushed over dedicated `roster_snapshot` / `roster_delta`
// envelopes (subscribe handshake mirrors `chat_subscribe`); oversized snapshots
// ride the generic `envelope_chunk` mechanism transparently.
// ---------------------------------------------------------------------------

/**
 * Status of a roster chat row. For an un-booted project (no live runtime) the
 * truthful states are `idle` / `ended` / `awaiting` (the last persisted to
 * disk); `running` and live `awaiting` are only emitted for a booted scope.
 */
export type SyncRosterChatStatus = "running" | "awaiting" | "idle" | "ended" | "failed";

export type SyncRosterChat = {
  id: string; // sessionId
  laneId: string;
  /** Parent chat/session id for attached shell rows. Mirrors TerminalSessionSummary.chatSessionId. */
  chatSessionId?: string | null;
  /**
   * Spawn lineage (`TerminalSessionSummary.spawnKind` /
   * `orchestrationParentSessionId`), so a client files a same-lane subagent
   * under its parent the way the machine's own Work list does. Omitted for
   * chats with no lineage; older hosts omit it and older phones ignore it.
   */
  spawnKind?: AgentChatSpawnKind | null;
  orchestrationParentSessionId?: string | null;
  /**
   * Identity-session marker used to reject stale/legacy roster rows on clients.
   * Current hosts omit identity sessions from the normal roster entirely.
   */
  identityKey?: string | null;
  /** This chat's side chat (`shared/sideChat.ts`). Side chats are never roster rows of their own. */
  sideChatSessionId?: string | null;
  title?: string | null;
  provider?: string | null;
  model?: string | null;
  toolType?: string | null; // distinguishes chat vs CLI rows
  status: SyncRosterChatStatus;
  awaitingInput?: boolean;
  pinned?: boolean;
  archived?: boolean;
  lastActivityAt?: string | null;
  preview?: string | null; // last-output preview, hard-truncated (~120 chars)
  /** Latest lifecycle event, excluding agent activity reports. */
  lifecycleUpdatedAt?: string | null;
  /** Host timestamp of the latest activity report set or explicit clear. */
  activityStatusChangedAt?: string | null;
  /**
   * Additive settled-lifecycle projection. Optional so current phones remain
   * compatible with older hosts and current hosts remain compatible with older
   * phones. `exitCode` is needed to distinguish clean ends from failures.
   */
  settledAt?: string | null;
  statusNote?: string | null;
  activityStatus?: SessionActivityReport | null;
  attentionRequestedAt?: string | null;
  attentionMessage?: string | null;
  lastTurnFailedAt?: string | null;
  exitCode?: number | null;
  /**
   * Snooze overlay. Optional so older hosts omit it and older phones ignore it.
   * A snoozed chat is still the phase it was; Activity must not count it as
   * working just because `status` stayed `running`.
   */
  snoozedUntil?: string | null;
  snoozedAt?: string | null;
  /**
   * The chat's next scheduled wake, when its project is booted and a wake is
   * parked. A finished chat with a pending wake waits rather than being Done.
   * Optional: older hosts omit it.
   */
  nextWakeAt?: string | null;
  /**
   * Agent chats only (`chatLogV2` hosts): the chat's durable envelope
   * `sequence` high-water and `historyGeneration`, so a client can tell which
   * cached chat logs are current without subscribing to each one.
   */
  maxSequence?: number;
  historyGeneration?: number;
  /**
   * Agent chats of a booted project: the tools the chat uses
   * (`shared/sessionToolUse.ts`, possibly empty) and the start of its running
   * turn, so a client's row marks follow the chat between Work refreshes.
   * Absent when the brain does not know (an unbooted project, an older brain).
   */
  toolUse?: SessionToolUse[];
  currentTurnStartedAt?: string | null;
};

export type SyncRosterLane = {
  id: string;
  name: string;
  color?: string | null;
  icon?: string | null;
  emoji?: string | null;
  laneType?: string | null;
  branchRef?: string | null;
  /**
   * Why a running session in this lane waits rather than works: the lane's
   * open PR has CI in flight, or a review requested (`lanePrWaitingReason`).
   * Optional: older hosts omit it, and a client then shows no Waiting reason.
   */
  prWaitingReason?: "ci" | "review" | null;
};

export type SyncRosterProject = {
  projectId: string;
  rootPath?: string | null;
  displayName: string;
  /**
   * The repo's `origin` remote as a normalized identity
   * (`normalizeGitRemoteIdentity`: lowercase, host + path, no scheme, user,
   * port, query or `.git`, so the SSH and HTTPS forms of one repo are equal),
   * or null when the project has no origin. Clients match one repo across
   * machines by it. Optional: older hosts omit it and older phones ignore it.
   */
  repoOriginUrl?: string | null;
  /** As `SyncMobileProjectSummary.accountProjectId`. Additive. */
  accountProjectId?: string;
  /** As `SyncMobileProjectSummary.githubRepoId`. Additive. */
  githubRepoId?: number;
  iconDataUrl?: string | null;
  lastOpenedAt?: string | null;
  /** true ⇒ live running/awaiting fidelity; false ⇒ disk-derived status only. */
  booted: boolean;
  runningCount: number;
  /** awaiting-input + failed sessions — drives the hub attention bubbles. */
  attentionCount: number;
  lanes: SyncRosterLane[];
  chats: SyncRosterChat[];
  /**
   * How many chats this project has on the host (the rows a full roster would
   * carry). Sent only to a client that declared
   * `SYNC_ROSTER_CHAT_PAGES_CAPABILITY`: its `chats` are the head rows (every
   * live, waiting, failed or pinned chat, the most recent others, and their
   * parents), and `roster_chats_request` returns the rest. `runningCount` and
   * `attentionCount` always count every chat.
   */
  chatTotal?: number;
};

/** Full roster snapshot — sent on subscribe and on resync. */
export type SyncRosterSnapshotPayload = {
  seq: number;
  projects: SyncRosterProject[];
  /**
   * Only the chats a first screen needs (live, waiting, pinned and the most
   * recent ones; project counts stay exact). The rest follows as an ordinary
   * `roster_delta` a few seconds later. Sent only to a client that declared
   * `SYNC_ROSTER_PRIORITY_SNAPSHOT_CAPABILITY`.
   */
  partial?: true;
};

/** One (scope, policy) of `commandRouting.actionGroups` and its action names. */
export type SyncCommandRoutingActionGroup = {
  scope?: SyncRemoteCommandDescriptor["scope"];
  policy: SyncRemoteCommandDescriptor["policy"];
  actions: string[];
};

/**
 * Hello capability: the client reads `commandRouting.actionGroups` and derives
 * the descriptor list and the supported actions from it.
 */
export const SYNC_COMMAND_ROUTING_GROUPS_CAPABILITY = "commandRoutingGroupsV1";

/** Hello capability: the client accepts a `partial` first roster snapshot. */
export const SYNC_ROSTER_PRIORITY_SNAPSHOT_CAPABILITY = "rosterPrioritySnapshotV1";

/**
 * Hello capability: the client takes a roster cut to each project's head rows
 * (with `chatTotal`) and asks for older chats with `roster_chats_request`
 * when the user scrolls, searches or filters, or opens a chat by id.
 */
export const SYNC_ROSTER_CHAT_PAGES_CAPABILITY = "rosterChatPagesV1";

/** Older chats per `roster_chats_request` page, by default and at most. */
export const SYNC_ROSTER_CHAT_PAGE_DEFAULT = 100;
export const SYNC_ROSTER_CHAT_PAGE_MAX = 500;

/**
 * `roster_chats_request`: chats of one project that the head rows leave out.
 * With `ids`, those chats (any of them, head rows included). Otherwise the
 * next page, most recent first, after the `before` cursor (the last row of the
 * previous page) or from the start.
 */
export type SyncRosterChatsRequestPayload = {
  projectId: string;
  before?: { lastActivityAt: string | null; id: string } | null;
  ids?: string[];
  limit?: number;
};

/** `roster_chats`: the answer, with the request's id. */
export type SyncRosterChatsPayload = {
  projectId: string;
  chats: SyncRosterChat[];
  /** More rows follow this page (always false for an `ids` request). */
  hasMore: boolean;
  /**
   * The `before` of the next page, when `hasMore`. The page's own last row: a
   * page also carries parents of its rows, which are not in page order.
   */
  next?: { lastActivityAt: string | null; id: string } | null;
  /** `chatTotal` of the project when this page was read; 0 for an unknown project. */
  total: number;
};

/**
 * Incremental roster update. `changed` upserts whole project entries (per-project
 * delta granularity — simple and cheap since a project's row set is small);
 * `removed` lists projectIds no longer present.
 */
export type SyncRosterDeltaPayload = {
  seq: number;
  changed?: SyncRosterProject[];
  removed?: string[];
  /**
   * Per-chat updates to projects the client already holds. Sent only to a
   * client whose hello declared `SYNC_ROSTER_CHAT_DELTA_CAPABILITY`; every
   * other client gets the whole project in `changed`. Apply in this order:
   * replace the head fields if `head` is present, upsert `chats` by id
   * (replacing the whole row), drop `removedChatIds`, then reorder the chats
   * by `order` when it is present (otherwise the order is unchanged and any
   * upserted chat keeps its place). A patch for a project the client does not
   * hold, or an `order` naming a chat it lacks, means the client must ask for
   * a fresh snapshot.
   */
  patched?: SyncRosterProjectPatch[];
};

/**
 * Hello capability: the client takes several changeset batches in flight.
 * It applies and acks them in order, and after a failed apply it rejects
 * (acks with `ok: false`) every later batch until one starts at or before its
 * applied cursor, the host's resend. Without it the host keeps one batch in
 * flight.
 */
export const SYNC_CHANGESET_ACK_WINDOW_CAPABILITY = "changesetAckWindowV1";

/** Hello capability: the client applies `roster_delta.patched`. */
export const SYNC_ROSTER_CHAT_DELTA_CAPABILITY = "rosterChatDeltaV1";

export type SyncRosterProjectPatch = {
  projectId: string;
  /** Every project field except `chats`, when any of them changed. */
  head?: Omit<SyncRosterProject, "chats">;
  chats?: SyncRosterChat[];
  removedChatIds?: string[];
  /** Every chat id in display order, when the order changed. */
  order?: string[];
};

export type SyncRosterSubscribePayload = {
  /** Last seq the client holds; lets the host send a delta instead of a snapshot. */
  sinceSeq?: number | null;
};

export type SyncRosterUnsubscribePayload = Record<string, never>;

export type SyncProjectSwitchRequestPayload = {
  projectId?: string | null;
  rootPath?: string | null;
};

export type SyncProjectForgetRequestPayload = {
  projectId?: string | null;
  rootPath?: string | null;
};

export type SyncProjectConnectionPayload = {
  authKind: "bootstrap" | "paired";
  token?: string | null;
  pairedDeviceId?: string | null;
  hostIdentity: SyncPairingHostIdentity;
  port: number;
  addressCandidates: SyncAddressCandidate[];
};

export type SyncProjectSwitchResultPayload = {
  ok: boolean;
  message?: string | null;
  project?: SyncMobileProjectSummary | null;
  connection?: SyncProjectConnectionPayload | null;
};

export type SyncProjectForgetResultPayload = {
  ok: boolean;
  message?: string | null;
  projectId?: string | null;
  rootPath?: string | null;
};

/**
 * Sets a registered project's icon from a picked image (a phone's photo
 * library). The bytes travel inline, so they are capped at
 * `REMOTE_PROJECT_ICON_UPLOAD_MAX_BYTES`; the host stores them in the project
 * the way a desktop's "Change icon…" does, so every device shows the new icon
 * from the next project catalog on.
 */
export type SyncProjectSetIconRequestPayload = {
  projectId?: string | null;
  rootPath?: string | null;
  /** Picked file's name; only its extension and base name are used. */
  fileName: string;
  mimeType: string;
  dataBase64: string;
};

export type SyncProjectSetIconResultPayload = {
  ok: boolean;
  message?: string | null;
  projectId?: string | null;
  rootPath?: string | null;
  /** The thumbnail every device's catalog now carries, when it rendered. */
  iconDataUrl?: string | null;
};

export type SyncProjectOpenRequestPayload = {
  rootPath?: string | null;
};

export type SyncProjectBrowseResultPayload = {
  ok: boolean;
  message?: string | null;
  result?: ProjectBrowseResult | null;
};

export type SyncProjectDefaultParentDirPayload = {
  ok: boolean;
  message?: string | null;
  parentDir?: string | null;
};

export type SyncProjectActionResultPayload = {
  ok: boolean;
  message?: string | null;
  project?: SyncMobileProjectSummary | null;
};

export type SyncProjectListMyGitHubReposResultPayload = {
  ok: boolean;
  message?: string | null;
  result?: ListMyGitHubReposResult | null;
};

/**
 * Device-bound proof-of-possession attached to a paired hello. The phone keeps
 * a P-256 private key in the Secure Enclave; pairing registers the public key
 * with the host, and every connection signs a fresh challenge. A stolen paired
 * secret without the enclave key is useless once the key is on record.
 */
export type SyncDpopProof = {
  /**
   * Base64 X9.63 (04 || X || Y) P-256 public key. Sent while upgrading a
   * legacy pairing record that has no key yet; ignored once a key is stored.
   */
  publicKey?: string | null;
  /** Unix seconds; the host rejects proofs outside a small skew window. */
  timestamp: number;
  /** Random single-use value; the host keeps a short replay cache. */
  nonce: string;
  /** Base64 DER ECDSA-SHA256 signature over the canonical challenge string. */
  signature: string;
};

/**
 * Host-issued lease for a Relay-origin sync connection. Timestamps are Unix
 * epoch milliseconds. Capable clients refresh at or after `refreshAfter` and
 * the host keeps the socket open through `expiresAt + graceMs` while transient
 * token-verifier failures are retried.
 */
export type SyncRelayAuthorizationLease = {
  expiresAt: number;
  refreshAfter: number;
  challenge: string;
  graceMs: number;
};

/**
 * Device-bound refresh of the short-lived Relay account proof. The signature
 * covers `ade-relay-reauth-v1`, deviceId, SHA-256 of the exact token bytes,
 * the connection challenge, timestamp, and nonce in that order.
 */
export type SyncRelayReauthorizePayload = {
  deviceId: string;
  relayAccountToken: string;
  proof: SyncDpopProof;
};

export type SyncRelayReauthorizeResultPayload =
  | {
      ok: true;
      relayAuthorization: SyncRelayAuthorizationLease;
    }
  | {
      ok: false;
      error: {
        code:
          | "invalid_request"
          | "invalid_proof"
          | "stale_proof"
          | "replayed_nonce"
          | "relay_account_changed"
          | "token_expired"
          | "token_not_advanced"
          | "token_too_short"
          | "verification_failed";
        message: string;
        retryable: boolean;
      };
    };

export type SyncHelloAuth =
  | { kind: "bootstrap"; token: string }
  | {
      kind: "paired";
      deviceId: string;
      secret: string;
      dpop?: SyncDpopProof | null;
      /** Short-lived Clerk proof sent only over an ADE Relay connection. */
      relayAccountToken?: string | null;
    }
  | {
      kind: "account";
      deviceId: string;
      accountToken: string;
      dpop?: SyncDpopProof | null;
      /** Optional legacy one-time desktop runtime authorization. */
      runtimeHostGrant?: string | null;
      /**
       * The paired secret this device already holds for the host, if any. A
       * host that recognizes it keeps it and omits `accountPairing` from
       * hello_ok, so adoption mints no secret a dropped reply could lose.
       * Hosts that predate the field ignore it.
       */
      pairedSecret?: string | null;
    }
  | {
      kind: "account_sealed";
      v: 1;
      deviceId: string;
      sealed: string;
    }
  | {
      /**
       * Another ADE account reaching a lane the host's owner shared with it
       * (lane sharing). Relay only. The guest's account token never comes
       * here: `ticket` is the one-use ticket the account directory gave the
       * guest (`POST /lane-shares/:id/connect`). The host redeems it with its
       * own owner's token, takes the user id from the directory's answer,
       * and accepts only while that grant is active and `dpop` is signed (over
       * the ticket) by the key the ticket was minted for. It never writes a
       * pairing record. A hello that also carries `accountToken` is refused.
       */
      kind: "guest";
      deviceId: string;
      ticket: string;
      dpop: SyncDpopProof;
    };

/**
 * What the host tells a guest about its own access, in `hello_ok`. The host
 * decided it from its grant list; a client never claims a role.
 */
export type SyncLaneShareGuestInfo = {
  userId: string;
  grants: Array<{ grantId: string; laneId: string }>;
};

export type SyncAccountChallengePayload = {
  v: 1;
  nonce: string;
  clientEphemeralPublicKey: string;
  supportedAeads?: string[];
};

export type SyncAccountChallengeOkPayload = {
  v: 1;
  hostDeviceId: string;
  ts: number;
  hostEphemeralPublicKey: string;
  signature: string;
  aead?: string;
};

export type SyncAccountChallengeErrorPayload = {
  message: string;
};

export type SyncSealedHelloOkPayload = {
  v: 1;
  sealed: string;
};

export type SyncHelloOkPayload = {
  peer: SyncPeerMetadata;
  brain: SyncPeerMetadata;
  serverDbVersion: number;
  /**
   * Transport observed by the authenticated host. Clients may race several
   * advertised routes, so this is the source of truth for whether the winning
   * socket actually traversed ADE Relay.
   */
  connectionTransport?: "direct" | "relay";
  /**
   * cr-sqlite site id of the project DB this host is currently serving.
   * Clients key their inbound changeset cursor on it so a cursor built
   * against one project's DB is never replayed against another's.
   */
  serverDbSiteId?: string;
  /**
   * Content digest of the project catalog. A client sends it back as
   * `hello.projectCatalogDigest`; older hosts omit it. Absent when the catalog
   * was too big for this envelope.
   */
  projectCatalogDigest?: string;
  /**
   * `projects` is empty because the client's digest matched: it keeps the
   * catalog it holds. An empty `projects` without this flag still means "too
   * big, request it".
   */
  projectCatalogUnchanged?: true;
  heartbeatIntervalMs: number;
  pollIntervalMs: number;
  /**
   * Present only when hello offered a mutually supported application codec.
   * Its absence preserves the exact legacy compression behavior.
   */
  compression?: {
    codec: SyncApplicationCompressionCodec;
    thresholdBytes: number;
  };
  projects?: SyncMobileProjectSummary[];
  features: SyncFeatureFlags;
  /**
   * Full `wss://…/connect/<machineKey>` cloud tunnel-relay URL for this
   * machine, when the relay is enabled. Lets phones that paired before the
   * relay existed (or via discovery + PIN, where no QR carried it) learn the
   * off-LAN route over the live connection and persist it for reconnects.
   */
  cloudRelayWssUrl?: string | null;
  /** Present only for capable clients authenticated through ADE Relay. */
  relayAuthorization?: SyncRelayAuthorizationLease;
  /**
   * A paired credential the account hello minted: for a new device, or for an
   * existing record whose device did not prove a secret it holds (then staged
   * behind the old secret until a hello presents it). Omitted when the host
   * kept the secret the device presented in `pairedSecret`: keep yours.
   */
  accountPairing?: {
    deviceId: string;
    secret: string;
  };
  /** Set only on a guest connection (lane sharing): the lanes this guest may read. */
  laneShareGuest?: SyncLaneShareGuestInfo;
  /**
   * Project-host readiness on this connection. Absent on older hosts.
   * Socket-up (`hello_ok`) is not the same as a usable project host.
   */
  projectHost?: SyncHostReadinessSnapshot | null;
  /**
   * The host's own health, as it knows it. Absent on older hosts. A client
   * that reconnects after the host froze reads why here: from the outside a
   * frozen host and a dropped network both look like silence.
   */
  hostHealth?: SyncHostHealth;
};

/** A freeze the host recovered from: its event loop stopped turning. */
export type SyncHostStall = {
  durationMs: number;
  /** How long ago it ended, by the host's clock, so clients need no clock sync. */
  agoMs: number;
  /** One-minute load average when it ended. Absent on Windows. */
  loadAverage1m?: number;
  cpuCount?: number;
  /** The host's watchdog restarted ADE there to end it. */
  restarted?: boolean;
  /** The folder a file call was waiting on when the freeze ended, when it was one. */
  blockedPath?: string;
};

/**
 * A project folder on the host that stopped answering. On macOS that is
 * usually the system asking, on that computer's screen, whether ADE may use
 * the drive or folder; anywhere it can be a drive that stopped responding.
 */
export type SyncHostStorageWait = {
  path: string;
  /** `denied`: the listing was refused (Don't Allow), not left waiting. */
  reason: "not_answering" | "denied";
  /** How long ago it started, by the host's clock. */
  sinceAgoMs: number;
  /** The host's `process.platform`, so the text can name the right cause. */
  platform?: string;
};

/**
 * The host is stopping to install an update and will come back on a new
 * version (`shared/machineUpdating.ts`). Sent only once the install itself
 * starts, never while downloading.
 */
export type SyncHostUpdating = {
  targetVersion?: string | null;
  /** How long ago the install started, by the host's clock. */
  startedAgoMs: number;
  /** The host's `process.platform`, which sets how long a restart may take. */
  platform?: string | null;
};

export type SyncHostHealth = {
  /** The latest freeze of 5 s or more in the last 5 minutes. */
  lastStall?: SyncHostStall | null;
  /** A project folder that is not answering right now; null or absent when all answer. */
  storageWait?: SyncHostStorageWait | null;
  /** An update install in progress; null or absent when none. */
  updating?: SyncHostUpdating | null;
};

type SyncHelloErrorHost = {
  /**
   * Identity of the machine that rejected this hello. Lets a client tell
   * "the machine I'm paired with revoked this device" (safe to drop the
   * saved pairing) apart from "a different machine answered on a reused
   * address" (keep the pairing and try other routes). Older hosts omit it,
   * in which case clients must treat the rejection as unattributed and
   * never destroy saved credentials over it.
   */
  host?: {
    deviceId: string;
    name?: string;
  };
};

export type SyncHelloErrorPayload =
  | (SyncHelloErrorHost & {
      /**
       * `repair_required` is the one rejection the user can act on directly:
       * the host has no usable pairing record for this device, so the fix is to
       * pair again. Clients must classify from this code and never by matching
       * the host-sent message text.
       *
       * The specific codes below it exist because `auth_failed` reads as "pair
       * it again" on every client, and that is the wrong instruction for a host
       * that is signed out (`account_not_signed_in`), cannot verify the account
       * session (`account_verification_failed` — check sign-in and account
       * configuration there), is too old to verify accounts
       * (`host_update_required` — update it there), or whose account session
       * moved under the handshake (`account_session_changed` — sign in, then
       * retry). None of those is a reason to destroy a saved pairing.
       *
       * Lane sharing: `lane_share_refused` means this account has no active
       * grant on this machine (never shared, pending, revoked, left or ended);
       * `lane_share_unavailable` means the host could not check its grant list
       * right now and the guest may retry later. `lane_share_paused` means the
       * grant is active but the owner must act first: the lane is archived, or
       * this computer has no rights set for the share (the owner sets them or
       * revokes the share).
       */
      code:
        | "auth_failed"
        | "repair_required"
        | "account_not_signed_in"
        | "account_verification_failed"
        | "host_update_required"
        | "account_session_changed"
        | "invalid_hello"
        | "relay_account_required"
        | "connection_attempt_superseded"
        | "lane_share_refused"
        | "lane_share_unavailable"
        | "lane_share_paused";
      message: string;
    })
  | (SyncHelloErrorHost & {
      code: "protocol_version_mismatch";
      message: string;
      receivedVersion: number;
      currentVersion: number;
      minSupportedVersion: number;
      updateTarget: "client" | "host";
    });

export type SyncAddressCandidateKind = "lan" | "saved" | "tailscale" | "loopback" | "relay";

export type SyncAddressCandidate = {
  host: string;
  kind: SyncAddressCandidateKind;
};

export type SyncPairingHostIdentity = {
  deviceId: string;
  siteId: string;
  name: string;
  platform: SyncPeerPlatform;
  deviceType: SyncPeerDeviceType;
};

export type SyncPairingConnectInfo = {
  hostIdentity: SyncPairingHostIdentity;
  port: number;
  addressCandidates: SyncAddressCandidate[];
};

export type SyncWebPairingInfo = {
  pairingUrl: string;
  code: string | null;
  pinConfigured: boolean;
  machineName: string;
  relayEnabled: boolean;
  hasRelayCandidate: boolean;
};

/** Machine-level cloud tunnel relay identity and connection posture. */
export type SyncCloudRelayStatus = {
  /** `wss://…/connect/<machineKey>` — what phones dial. */
  relayWssUrl: string;
  machineKey: string;
  /** http(s) base URL of the relay worker. */
  relayUrl: string;
  connected: boolean;
  activeTunnels: number;
  relayBridgeValidated: boolean;
  lastFailureAt: string | null;
  lastControlOpenAt: string | null;
  lastBridgeValidationAt: string | null;
  lastControlError: string | null;
  lastError: string | null;
  /**
   * The relay self-probe: ADE dialing its own relay endpoint and reading the
   * echo back. Declared optional because only the brain's status builder fills
   * them in and only `ade doctor` reads them; every other producer of this type
   * omits all three, and did so while these fields were travelling untyped.
   */
  relayEndToEndVerifiedAt?: string | null;
  relayEndToEndFailure?: string | null;
  relayEndToEndRoundTripMs?: number | null;
};

/**
 * Payload behind the desktop pairing QR: a single smart URL
 * (`https://ade-app.dev/pair#<base64url(JSON)>`) carrying everything the phone
 * needs to find the machine. The PIN is never embedded — the user still types
 * it, so a photographed QR alone cannot pair a device. The payload rides the
 * URL fragment so it never reaches any web server's logs.
 */
export type SyncPairingQrPayload = {
  version: 3;
  hostIdentity: SyncPairingHostIdentity;
  port: number;
  addressCandidates: SyncAddressCandidate[];
  /** Full wss:// URL of the cloud tunnel relay, when the user enabled it. */
  relayUrl?: string | null;
  /** Reserved for off-LAN pairing claims once the relay pairing flow ships. */
  claimToken?: string | null;
  /** One-time host-issued authorization for desktop runtime RPC/forwarding. */
  runtimeHostGrant?: string | null;
};

export type SyncPairingRequestPayload = {
  code: string;
  peer: SyncPeerMetadata;
  /**
   * Version 1 clients persist a replacement secret before hello and explicitly
   * commit it after hello_ok. Older hosts ignore this field; older clients omit
   * it and retain the host's hello-as-commit compatibility path.
   */
  pairingCommitVersion?: 1;
  /**
   * Short-lived account bearer presented only when this request crosses ADE
   * Relay. The host verifies that it belongs to its current signed-in user;
   * direct LAN and tailnet pairing never require or receive it.
   */
  relayAccountToken?: string | null;
  /**
   * Base64 X9.63 P-256 public key of the device's Secure Enclave DPoP key.
   * Stored with the pairing record so later hellos must prove possession.
   */
  dpopPublicKey?: string | null;
  /**
   * Short-lived, one-time server grant from a desktop-specific pairing link.
   * A PIN and client-asserted desktop metadata alone never authorize runtime
   * RPC or port forwarding.
   */
  runtimeHostGrant?: string | null;
};

export type SyncPairingResultPayload = {
  ok: boolean;
  deviceId?: string;
  secret?: string;
  /**
   * Advisory. Present only when this was a RE-pair that the host staged behind
   * the device's existing secret. Commit-capable clients keep that older secret
   * valid until `pairing_commit` follows hello_ok; legacy clients use
   * hello-as-commit. Hosts predating staged rotation never send this field.
   */
  rotation?: {
    pendingCommit: true;
    expiresInMs: number;
  };
  error?: {
    code:
      | "invalid_pin"
      | "pin_not_set"
      | "relay_account_required"
      | "pairing_failed";
    message: string;
  };
};

export type SyncPairingCommitPayload = {
  deviceId: string;
};

export type SyncPairingCommitResultPayload = {
  ok: boolean;
  error?: {
    code: "no_pending_rotation" | "pairing_commit_failed";
    message: string;
  };
};

export type SyncChangesetBatchPayload = {
  batchId: string;
  reason: "catchup" | "broadcast" | "relay";
  fromDbVersion: number;
  toDbVersion: number;
  changes: CrsqlChangeRow[];
};

export const CRSQL_EXPORT_VERSION_GROUP_TOO_LARGE_CODE = "crsql_export_version_group_too_large";

/**
 * Compact live-change hint for an invalidation-only browser. The browser has
 * no CRR replica and therefore needs table names, never row values. When a
 * table list cannot be represented inside the hard protocol bounds, the host
 * sends `fullRefresh: true` and the browser invalidates every owned domain.
 */
export type SyncInvalidationBatchPayload = {
  fromDbVersion: number;
  toDbVersion: number;
  tables: string[];
  fullRefresh: boolean;
};

export type SyncChangesetAckPayload = {
  batchId: string;
  fromDbVersion: number;
  toDbVersion: number;
  appliedDbVersion: number;
  appliedCount: number;
  ok: boolean;
  error?: {
    code: string;
    message: string;
  };
};

export type SyncHeartbeatPayload = {
  kind: "ping" | "pong";
  sentAt: string;
  dbVersion: number;
};

export type SyncFileBlob = {
  path: string;
  size: number;
  mimeType: string | null;
  encoding: "utf-8" | "base64";
  isBinary: boolean;
  content: string;
  languageId?: string | null;
  previewKind?: "text" | "image" | "binary";
  dataUrl?: string;
  contentOmitted?: boolean;
  omittedReason?: "too_large" | "unsupported_binary";
  /**
   * True when the host sent only the start of the file because it exceeds the
   * editor read cap. `size` is the full on-disk size either way, so a client
   * that ignores this renders a prefix as if it were the whole file.
   */
  isPartial?: boolean;
  totalSize?: number;
};

export type SyncFileRequest =
  | { action: "listWorkspaces"; args?: { includeArchived?: boolean } }
  | { action: "listTree"; args: { workspaceId: string; parentPath?: string; depth?: number; includeIgnored?: boolean } }
  | { action: "listTreeChildren"; args: { workspaceId: string; parentPath: string; offset?: number; limit?: number; includeIgnored?: boolean } }
  | { action: "refreshGitDecorations"; args: { workspaceId: string; forceFresh?: boolean } }
  | { action: "readFile"; args: { workspaceId: string; path: string } }
  | { action: "readFileRange"; args: { workspaceId: string; path: string; offset: number; length?: number } }
  | { action: "gitBlame"; args: { workspaceId: string; path: string; startLine?: number; endLine?: number } }
  | { action: "writeText"; args: { workspaceId: string; path: string; text: string } }
  | { action: "createFile"; args: { workspaceId: string; path: string; content?: string } }
  | { action: "createDirectory"; args: { workspaceId: string; path: string } }
  | { action: "rename"; args: { workspaceId: string; oldPath: string; newPath: string } }
  | { action: "deletePath"; args: { workspaceId: string; path: string } }
  | { action: "watchChanges"; args: { workspaceId: string; includeIgnored?: boolean } }
  | { action: "stopWatching"; args: { workspaceId: string; includeIgnored?: boolean } }
  | { action: "quickOpen"; args: { workspaceId: string; query: string; limit?: number; includeIgnored?: boolean; allowComposerPrefixFallback?: boolean; includeDirectories?: boolean } }
  | { action: "searchText"; args: { workspaceId: string; query: string; limit?: number; includeIgnored?: boolean } }
  | { action: "readArtifact"; args: { artifactId?: string; uri?: string; path?: string } }
  | {
      action: "readArtifactRange";
      args: { artifactId?: string; uri?: string; path?: string; offset?: number; length?: number };
    };

/**
 * One bounded slice of a stored proof. A phone pulls a recording too large for
 * `readArtifact` this way, chunk by chunk.
 */
export type SyncArtifactRange = {
  path: string;
  totalSize: number;
  rangeStart: number;
  rangeEnd: number;
  encoding: "base64";
  content: string;
  eof: boolean;
};

export type SyncFileResponsePayload = {
  ok: boolean;
  action: SyncFileRequest["action"];
  /** Per action: `SyncFileBlob` for the reads, `SyncArtifactRange` for `readArtifactRange`. */
  result?: unknown;
  error?: {
    code: string;
    message: string;
  };
};

export type SyncTerminalSubscribePayload = {
  sessionId: string;
  maxBytes?: number;
  /**
   * Resume marker: transcript byte offset the client has already applied.
   * When the host can serve `sinceOffset .. end` within the maxBytes budget
   * it replies with a delta snapshot (`delta: true`) the client appends;
   * otherwise it falls back to the regular tail snapshot.
   */
  sinceOffset?: number;
  /**
   * The root of the project that the envelope's `projectId` names, so a host
   * that knows the project under another id still finds it.
   */
  projectRootPath?: string | null;
};

export type SyncTerminalUnsubscribePayload = {
  sessionId: string;
};

export type SyncTerminalScreenSnapshot = {
  cols: number;
  rows: number;
  bufferType: "normal" | "alternate";
  serialized: string;
};

export type SyncTerminalSnapshotPayload = {
  sessionId: string;
  transcript: string;
  status: string | null;
  runtimeState: string | null;
  lastOutputPreview: string | null;
  capturedAt: string;
  /** Transcript byte offset where `transcript` begins. null when unknown. */
  startOffset?: number | null;
  /** Transcript byte offset `transcript` covers through. null when unknown. */
  endOffset?: number | null;
  /** True when `transcript` only contains bytes from the requested `sinceOffset` (client appends instead of replacing). */
  delta?: boolean;
  /**
   * Whether a live PTY currently backs the session. False when a brain
   * restart orphaned a "running" session — input would go nowhere, so clients
   * surface a resume affordance instead of silently accepting keystrokes.
   */
  live?: boolean;
  /**
   * Current-screen CSI for replacing hydrates. Alt-screen TUIs (Claude Code)
   * cannot be reconstructed from a transcript tail — the DECSET is long gone
   * and the tail is incremental CUP at the desktop width. Older clients ignore
   * this field and keep replaying `transcript`. Omitted on delta resumes.
   */
  screen?: SyncTerminalScreenSnapshot | null;
  /**
   * Set when the host cannot serve the subscribe. The snapshot then has no
   * transcript and no live stream follows.
   */
  error?: SyncTerminalSubscribeError | null;
};

export type SyncTerminalSubscribeErrorCode =
  /** The project is not open on this machine. */
  | "project_not_open"
  /** The project is open, but it has no session with this id. */
  | "session_not_found";

export type SyncTerminalSubscribeError = {
  code: SyncTerminalSubscribeErrorCode;
  message: string;
};

export type SyncTerminalDataPayload = {
  sessionId: string;
  ptyId: string;
  data: string;
  at: string;
  /**
   * Transcript end offset (UTF-8 bytes) after this chunk. null/omitted when
   * unavailable (untracked session, transcript writes disabled, byte cap).
   */
  offset?: number | null;
};

// Mobile pull-to-load-older request: return transcript bytes
// [startOffset, endOffset) where endOffset = min(beforeOffset, transcript
// size) and the page is ~maxBytes. The host scans startOffset forward to a
// safe boundary (byte after `\n`, or an ESC byte) so a page never starts
// mid-escape-sequence — unless the page starts at offset 0.
export type SyncTerminalHistoryRequestPayload = {
  sessionId: string;
  beforeOffset: number;
  maxBytes?: number;
};

export type SyncTerminalHistoryResponsePayload = {
  sessionId: string;
  data: string;
  startOffset: number;
  endOffset: number;
  /** True when this page starts at the very beginning of the transcript. */
  atStart: boolean;
};

export type SyncTerminalExitPayload = {
  sessionId: string;
  ptyId: string;
  exitCode: number | null;
  at: string;
};

// Sent by mobile clients to push raw bytes (typed text, control sequences,
// pasted content) into the active PTY for `sessionId`. The host expects the
// peer to have a live `terminal_subscribe` for the same session id.
export type SyncTerminalInputPayload = {
  sessionId: string;
  data: string;
  /**
   * Stable id for this input operation. Hosts advertising terminalInputAck
   * write each id at most once per device/session/retry window and ACK every
   * accepted first delivery, duplicate retry, or terminal rejection. Reusing
   * an id with different data is a protocol conflict.
   */
  inputId?: string;
};

/**
 * A lane share host's refusal of a guest's typed line (`lane_share_*`, or
 * `forbidden_command`). Only a guest connection gets these.
 * `lane_share_cli_typing_unavailable`: this host cannot take typed lines at
 * all (a Windows host), apart from `lane_share_right_missing`. A client that
 * does not know a code shows the message.
 */
export type LaneShareTerminalInputRefusalCode =
  | "lane_share_cli_typing_unavailable"
  | "lane_share_right_missing"
  | `lane_share_${string}`
  | "forbidden_command";

export type SyncTerminalInputAckErrorCode =
  | "invalid_input_id"
  | "not_subscribed"
  | "session_not_live"
  | "project_mismatch"
  | "input_id_conflict"
  | "dedupe_capacity"
  /** A DAEX Cloud computer is going to sleep: the keystroke was not typed; the computer takes it again after its wake. Older clients show its message. */
  | "computer_sleeping"
  /** A DAEX Cloud computer is being deleted: the keystroke was not typed, and a retry never lands. */
  | "computer_deleting"
  | LaneShareTerminalInputRefusalCode;

export type SyncTerminalInputAckPayload =
  | {
      sessionId: string;
      inputId: string;
      ok: true;
      /** True when this ACK answers a retry whose exact input was already written. */
      duplicate: boolean;
    }
  | {
      sessionId: string | null;
      /** Omitted only when the supplied id was not a bounded non-empty string. */
      inputId?: string;
      ok: false;
      duplicate: false;
      error:
        | {
            /** Re-subscribe, then resend the exact same inputId and bytes. */
            code: "not_subscribed";
            message: string;
            retryable: true;
          }
        | {
            code: Exclude<SyncTerminalInputAckErrorCode, "not_subscribed">;
            message: string;
            retryable: false;
          };
    };

// Sent by mobile clients when the visible terminal viewport changes
// (rotation, split view, font-size). Cols/rows are characters; the host
// clamps to a sane range internally.
export type SyncTerminalResizePayload = {
  sessionId: string;
  cols: number;
  rows: number;
};

export type SyncChatSubscribePayload = {
  sessionId: string;
  /**
   * Machine-owned chat stream. Personal chat subscribes never require project
   * fields. `"bot"`: a scout's chat, named by `botId` (no project fields); the
   * host serves it from wherever the scout lives on this machine.
   */
  chatScope?: "project" | "personal" | "bot";
  /** With `chatScope: "bot"`: the scout whose chat this is. */
  botId?: string;
  maxBytes?: number;
  /**
   * Resume marker: the highest `seq` (see SyncChatEventPayload) the client
   * has already applied for this session. When the host's per-session replay
   * buffer still covers `sinceSeq + 1 .. latest`, it replays just those
   * events as ordinary `chat_event` envelopes and skips the snapshot
   * (responding with `resumed: true` and an empty `events` array). When the
   * gap is no longer coverable (host restart, buffer eviction), the host
   * falls back to the regular maxBytes-capped snapshot.
   */
  sinceSeq?: number;
  /**
   * Durable resume marker (`chatLogV2` hosts): the highest envelope `sequence`
   * the client holds for this chat. Unlike `sinceSeq` it survives host
   * restarts. When `generation` matches the chat's current `historyGeneration`
   * and the host can serve every persisted event with `sequence >
   * sinceSequence` within its resume cap, the ack is `{resumed: true,
   * resumeKind: "sequence"}` and those events follow as ordinary `chat_event`
   * envelopes in sequence order. Otherwise the host answers with a normal
   * snapshot marked `gap: true`. Takes precedence over `sinceSeq`.
   */
  sinceSequence?: number;
  /** The `historyGeneration` the client's cached log belongs to. */
  generation?: number;
  /**
   * Opt in to the `chatLogV2` snapshot shape: the snapshot cut is moved back to
   * the nearest turn boundary (`user_message` or turn `status: started`), and
   * unresolved approval requests older than the window arrive in
   * `pinnedEvents` instead of being spliced into `events`.
   */
  chatLogV2?: boolean;
  /**
   * Cross-project "quick look" override. When present and identifying a
   * registered project OTHER than the one this sync socket is scoped to, the
   * host serves this session's transcript + live events from that foreign
   * project read-only (no project switch, no runtime boot) — see the
   * `crossProjectChat` feature flag. Absent for ordinary same-project
   * subscribes, which stay scoped to the socket's active project.
   */
  projectId?: string;
  projectRootPath?: string;
};

export type SyncChatSubscribeSnapshotPayload = {
  sessionId: string;
  capturedAt: string;
  truncated: boolean;
  /** Logical byte cursor for the first event represented by this tail. */
  tailStartOffset?: number;
  /** Authoritative older-page availability for this snapshot. */
  hasOlderHistory?: boolean;
  /** Additive cursor discriminator for future non-file transcript stores. */
  cursorKind?: "byte";
  events: AgentChatEventEnvelope[];
  /**
   * True when the host honored `sinceSeq` and replayed buffered events
   * instead of producing a snapshot. Replayed history arrives as ordinary
   * `chat_event` envelopes; a capable mobile peer may also receive a small set
   * of unsequenced subagent progress state repairs in `events`. Clients must
   * reset any stored seq watermark when this is absent/false because the host
   * is providing an authoritative snapshot rather than proving a gap-free
   * replay. Current hosts keep seq monotonic across host rehydration; resetting
   * remains safe and preserves compatibility with older hosts that used epochs.
   */
  resumed?: boolean;
  /**
   * Whether a turn is currently running for this session, taken from the live
   * agent chat service at subscribe time. Snapshots are byte-capped transcript
   * tails, so a long-running turn's `status: started` event can fall outside
   * the tail — without this flag a client subscribing mid-turn cannot tell
   * the session is streaming. Absent on hosts that predate the field and when
   * the host has no live summary for the session.
   */
  turnActive?: boolean;
  /**
   * How a `resumed: true` ack was served: `"seq"` from the host's in-memory
   * replay ring (`sinceSeq`), `"sequence"` from the persisted log
   * (`sinceSequence`). Absent on snapshots and on hosts that predate it.
   */
  resumeKind?: "seq" | "sequence";
  /**
   * True when the client asked for a durable resume (`sinceSequence`) and the
   * host could not serve it (generation changed, gap larger than the resume
   * cap, unknown sequence, or a scope without a durable log). This snapshot is
   * authoritative: the client must drop cached rows it cannot place.
   */
  gap?: boolean;
  /** The chat's `historyGeneration`. Absent for scopes that do not track one. */
  historyGeneration?: number;
  /**
   * The chat's durable `sequence` high-water at ack time. Events after it
   * follow on the live stream.
   */
  maxSequence?: number;
  /**
   * `chatLogV2` snapshots only: unresolved `approval_request` envelopes older
   * than the snapshot window. They are still pending and answerable; they are
   * not part of the contiguous `events` range.
   */
  pinnedEvents?: AgentChatEventEnvelope[];
  /**
   * `false` when the host's chat service has no such chat (deleted, or its
   * lane was). Clients show the chat as deleted. Absent means found.
   */
  sessionFound?: boolean;
  /**
   * Set when the host could not serve this subscribe at all. `events` is then
   * empty and is NOT a snapshot: the client keeps what it has, shows
   * `message`, and offers Retry. Sent only to peers that declare
   * `SYNC_CHAT_SUBSCRIBE_UNAVAILABLE_CAPABILITY`.
   */
  unavailable?: SyncChatSubscribeUnavailable;
};

export type SyncChatSubscribeUnavailable = {
  code: "project_not_open" | "project_mismatch" | "no_chat_scope" | "transcript_read_failed";
  message: string;
};

export type SyncChatUnsubscribePayload = {
  sessionId: string;
  /** Mirrors SyncChatSubscribePayload.chatScope. */
  chatScope?: "project" | "personal" | "bot";
  /** Mirrors SyncChatSubscribePayload.botId. */
  botId?: string;
  /** Cross-project override, mirrors SyncChatSubscribePayload.projectId. */
  projectId?: string;
  projectRootPath?: string;
};

export type SyncChatHistoryRequestPayload = SyncChatUnsubscribePayload & {
  beforeOffset: number;
  /**
   * `chatLogV2` sequence cursor, used instead of `beforeOffset` when present:
   * the page holds the persisted events with `sequence < beforeSequence`
   * (newest window within the byte cap, returned oldest first), with the same
   * `hasMore` and a `historyGeneration`. A client whose cached log trims its
   * oldest rows pages older history by its oldest cached sequence.
   */
  beforeSequence?: number;
  maxBytes?: number;
};

export type SyncChatHistoryResponsePayload = AgentChatEventHistoryPage;

/**
 * On-demand fetch of one tool result the phone received as a bounded slice.
 *
 * Scoped exactly like `chat_history`: the peer must already be subscribed to
 * the session, and the request carries the same chat-scope fields so a
 * personal or cross-project quick-look reads from its own transcript and never
 * from the active project's.
 */
export type SyncChatToolResultRequestPayload = SyncChatUnsubscribePayload & {
  /** `logicalItemId ?? itemId` of the tool_result row the user expanded. */
  itemId: string;
  /**
   * Transcript sequence of the `tool_result` envelope the expanded row was
   * built from. A retry reuses the logical item id, so the id alone names a
   * row and not a generation: without this the host answers every row with the
   * newest result for that id, and an older retry row shows the newer output.
   *
   * Optional for clients that predate it; those keep the newest-match
   * behaviour they already have.
   */
  resultSequence?: number;
  /**
   * Timestamp of that same envelope.
   *
   * `sequence` alone is not unique across the whole life of a transcript:
   * older hosts restarted `eventSequence` at 1 on every rehydration, so a
   * legacy file can carry the same number for two different generations.
   * Sent together, the pair identifies the row; the host requires both to
   * match when both are named.
   */
  resultTimestamp?: string;
  /**
   * Byte offset of the row in the transcript, when the client got it from a
   * `chat_history` page.
   *
   * Purely a hint: the host reads that one row directly (fixed I/O, no scan)
   * and still checks it is the row that was asked for. A hint that misses —
   * stale, misaligned, or from another file — falls back to the bounded scan,
   * so it can never produce a wrong result, only a slower one.
   */
  sourceOffset?: number;
};

export type SyncChatToolResultResponsePayload = {
  sessionId: string;
  itemId: string;
  /** Absent when the event could not be found or read. */
  result?: unknown;
  /** Size of the stored result, for the row's footer. */
  resultOriginalBytes?: number;
  resultOmittedBytes?: number;
  status?: "running" | "completed" | "failed" | "interrupted";
  tool?: string;
  /** True when this host could not answer at all (no service, read failure). */
  unavailable?: boolean;
  /** True when the session/item pair resolved to a stored tool result. */
  found: boolean;
};

/**
 * Live chat event envelope. `seq` is a host-assigned, per-session,
 * monotonically increasing counter used for resumable streams: clients track
 * the highest seq applied and pass it back as `sinceSeq` on re-subscribe.
 * Optional for backward compatibility — events without `seq` behave exactly
 * as before (no dedupe, no resume).
 */
export type SyncChatEventPayload = AgentChatEventEnvelope & { seq?: number };

export type SyncBrainStatusPayload = {
  // Legacy wire field. New consumers can read host/runtime instead.
  brain: SyncPeerMetadata;
  host?: SyncPeerMetadata;
  runtime?: SyncPeerMetadata;
  connectedPeers: SyncPeerConnectionState[];
  metrics: {
    connectedPeerCount: number;
    runningSessionCount: number;
    dbVersion: number;
    uptimeMs: number;
    lastBroadcastAt: string | null;
    pendingChangesetPeerCount?: number;
    commandLedgerSize?: number;
    commandReplayCount?: number;
    commandConflictCount?: number;
    lastCommandResultLatencyMs?: number | null;
    lastChangesetAckLatencyMs?: number | null;
  };
  /** Mirrors `SyncHelloOkPayload.cloudRelayWssUrl` for connected clients. */
  cloudRelayWssUrl?: string | null;
};

// ---------------------------------------------------------------------------
// Mac Desktop live stream over the sync socket
//
// The desktop reads its lane's stream from a token-guarded loopback URL. A
// paired phone or hosted web client cannot reach that URL, so the brain
// subscribes to the same loopback stream in-process and re-publishes each
// framed record as a push notification on the sync socket. The URL and token
// never cross this boundary; a subscription is keyed by `subscriptionId`.
// ---------------------------------------------------------------------------

/**
 * One pushed record. `data` is base64: Annex-B access-unit bytes for a
 * `frame`, and the JSON `{codec,width,height,annexB}` config object for a
 * `config`. The first record after subscribe is always a config, then a
 * keyframe. Under backpressure the host may skip frames, and a resumed stream
 * always begins again at a keyframe.
 */
export type SyncMacDesktopStreamRecordPayload = {
  subscriptionId: string;
  /** Host-assigned, per-subscription, monotonically increasing. */
  seq: number;
  kind: "config" | "frame";
  keyframe: boolean;
  /** Microseconds since the subscription attached; monotonic per subscription. */
  timestampUs: number;
  data: string;
};

export type SyncMacDesktopStreamEndedPayload = {
  subscriptionId: string;
  reason: "unsubscribed" | "stopped" | "display_destroyed" | "connection_closed" | "error";
  message?: string;
};

/** The `macDesktop.streamSubscribe` reply. */
export type SyncMacDesktopStreamSubscribeResult = {
  ok: true;
  width: number | null;
  height: number | null;
  codec: string | null;
};

/**
 * One forwarded real-input call from a web controller.
 *
 * The same calls the desktop's `useMacDesktopRealInput` builds, so the
 * translation from a browser event is one shared function rather than a second
 * implementation per surface. The args are the service's own shapes; the host
 * strips every caller-asserted identity from them (`controllerId`, `holderId`,
 * `chatSessionId`), forces `silent`, and re-fills the controller id it derives
 * from the socket, so nothing here can name a lease it does not hold.
 *
 * `releaseInput` is not an event: it is the panic release behind Escape, and
 * a remote controller needs it more than the desktop does, not less. Its
 * network is the thing most likely to stall mid-gesture, and it is the one
 * caller that can leave a button held down on a Mac in another room.
 */
export type SyncMacDesktopInputCall =
  | { kind: "click"; args: MacDesktopClickArgs }
  | { kind: "move"; args: MacDesktopMoveArgs }
  | { kind: "scroll"; args: MacDesktopScrollArgs }
  | { kind: "type"; args: MacDesktopTypeArgs }
  | { kind: "press"; args: MacDesktopPressArgs }
  | { kind: "drag"; args: MacDesktopDragArgs }
  | { kind: "releaseInput"; args: MacDesktopReleaseInputArgs };

/** A recording's status as a sync client may read it: no host file path. */
export type SyncMacDesktopRecordingState = Omit<MacDesktopRecordingStatus, "filePath"> & { filePath: null };

/**
 * The lane's macOS screen as a sync client may read it. `MacDesktopStatus` is
 * already token-free (the stream is a summary); this only pins the recording
 * to null, because its `filePath` is host state no read-only client can use.
 *
 * `recordingState` is that recording without its path, for the hosted web
 * client's full pane, whose Record button has to know whether one is running.
 * Optional: an older host sends none, which reads as not recording.
 */
export type SyncMacDesktopStatus = Omit<MacDesktopStatus, "recording"> & {
  recording: null;
  recordingState?: SyncMacDesktopRecordingState | null;
};

// ---------------------------------------------------------------------------
// App Control live frames over the sync socket
//
// App Control already has a CDP screencast: JPEG frames the brain receives for
// the desktop's own live view. The brain forwards those frames to a phone or
// hosted web client that subscribes by lane. There is no video encoder here.
// Each subscription is throttled on the brain: at most `maxFps` frames a
// second, a byte budget per second, and only the newest frame is kept. A frame
// that cannot go out is replaced by the next one, never queued.
// ---------------------------------------------------------------------------

/**
 * An App Control session as a sync client may read it. The launch command, the
 * CDP websocket endpoint, the pid, and the terminal ids are host-only state, so
 * they are always null here.
 */
export type SyncAppControlSession = {
  id: string;
  appKind: string;
  label: string;
  laneId: string | null;
  chatSessionId: string | null;
  provider: string;
  driver: string;
  status: string;
  cdpTargetId: string | null;
  startedAt: string;
  connectedAt: string | null;
  lastError: string | null;
};

/** The `appControl.status` reply. */
export type SyncAppControlStatus = {
  /** The lane the caller asked about (or the chat's lane); null when neither named one. */
  laneId: string | null;
  platform: string;
  supported: boolean;
  /** The lane's session. Null with no lane: a viewer never falls back to another lane's app. */
  session: SyncAppControlSession | null;
  stream: {
    /** A frame for this lane arrived in the last few seconds. */
    live: boolean;
    lastFrameAt: string | null;
    width: number | null;
    height: number | null;
    /** Live sync subscriptions on this lane, from every connection. */
    viewerCount: number;
  };
};

/**
 * One pushed App Control frame. The fields after `seq` match
 * `AppControlScreencastFrame`, so a web client can hand the frame to the same
 * renderer code the desktop uses. `seq` counts frames the brain sent on this
 * subscription; a gap is normal (frames are dropped, not queued).
 */
export type SyncAppControlStreamFramePayload = {
  subscriptionId: string;
  laneId: string;
  seq: number;
  sessionId: string;
  cdpTargetId: string | null;
  mimeType: "image/jpeg" | "image/png";
  /** Base64 image bytes, no `data:` prefix. */
  data: string;
  width: number;
  height: number;
  scale: number;
  viewportWidth?: number;
  viewportHeight?: number;
  devicePixelRatio?: number;
  scaleX?: number;
  scaleY?: number;
  capturedAt: string;
};

export type SyncAppControlStreamEndedPayload = {
  subscriptionId: string;
  reason: "unsubscribed" | "connection_closed" | "stopped" | "error";
  message?: string;
};

/** The `appControl.streamSubscribe` reply. */
export type SyncAppControlStreamSubscribeResult = {
  ok: true;
  laneId: string;
  /** The frame rate the brain will not exceed for this subscription. */
  maxFps: number;
  /** The lane's session when the subscription started, or null. */
  session: SyncAppControlSession | null;
  /** Size of the newest frame the brain holds, if any. It is sent right away. */
  width: number | null;
  height: number | null;
};

export type SyncRunQuickCommandArgs = {
  laneId: string;
  title: string;
  startupCommand?: string | null;
  cols?: number;
  rows?: number;
  toolType?: string | null;
  tracked?: boolean;
};

/**
 * Run a chat reply's shell code block (`work.runShellBlock`): a new terminal
 * owned by the chat, in its lane, running the interpreter directly with the
 * script as an argument. The client builds `command`/`args`
 * (`planShellBlockRun`), so the script reaches the interpreter unquoted.
 */
/**
 * The environment a code block runs with, on every client and host. Pagers
 * off: a block runs to its end and its output goes back to the agent, so
 * `git log` or `man` must not stop at a `less` prompt nobody sees.
 */
export const SHELL_BLOCK_RUN_ENV: Readonly<Record<string, string>> = {
  PAGER: "cat",
  GIT_PAGER: "cat",
};

export type SyncRunShellBlockArgs = {
  laneId: string;
  chatSessionId: string;
  title: string;
  command: string;
  args: string[];
  cols?: number;
  rows?: number;
};

export type SyncCliLaunchProvider =
  | "claude"
  | "codex"
  | "cursor"
  | "droid"
  | "opencode"
  | "pi"
  | "muse"
  | "qwen"
  | "kimi"
  | "grok"
  | "copilot"
  | "devin"
  | "antigravity"
  | "shell";

export type SyncStartCliSessionArgs = {
  laneId: string;
  provider: SyncCliLaunchProvider;
  permissionMode?: AgentChatPermissionMode | null;
  droidPermissionMode?: AgentChatDroidPermissionMode | null;
  /** Muse's own mode; the host keeps it only for a Muse start (`trackedCliNativeModes`). */
  musePermissionMode?: AgentChatMusePermissionMode | null;
  /** Devin's terminal mode; the host keeps it only for a Devin start. */
  devinPermissionMode?: AgentChatDevinPermissionMode | null;
  title?: string | null;
  initialInput?: string | null;
  cols?: number;
  rows?: number;
  model?: string | null;
  modelId?: string | null;
  reasoningEffort?: string | null;
  fastMode?: boolean | null;
  /** Codex only: "ultrafast" asks for Ultrafast when Fast is on. */
  fastTier?: "ultrafast";
  /** @deprecated Use fastMode. Accepted for older callers. */
  codexFastMode?: boolean | null;
  /**
   * Which Claude/Codex provider account to launch as. Absent means the
   * provider's default — which is what the phone sends today, and what an id
   * naming a removed account silently resolves to.
   */
  instanceId?: string | null;
  /**
   * Saved harness preset to launch under. The id travels; the key and the
   * config home it resolves to never leave the machine that owns the lane.
   * Ignored for the four harnesses whose CLI takes no key from the launch.
   */
  presetId?: string | null;
  /** A stored API credential, when the model came from a key rather than a preset. */
  credentialId?: string | null;
  /**
   * Linear issues to attach to the session before the CLI spawns, so the agent
   * inherits `ADE_LINEAR_*` and can drive its issue through `ade linear`. Same
   * attach path as a desktop CLI launch (`pty.create` `linearIssues`).
   */
  linearIssues?: LaneLinearIssue[];
  /** Delay before the launch line is typed into the shell (the host caps it). */
  startupDelayMs?: number;
  /**
   * Delay before `initialInput` is sent, for a launch that types its prompt.
   * A provider launch that sets its own delay keeps it.
   */
  initialInputDelayMs?: number;
};

export type SyncStartCliSessionResult = {
  sessionId: string;
  ptyId: string | null;
  session: TerminalSessionSummary | null;
};

export type SyncListExternalSessionsArgs = ExternalSessionListArgs;
export type SyncListExternalSessionsResult = ExternalSessionSummary[];

export type SyncGetExternalSessionDetailArgs = ExternalSessionDetailArgs;
/**
 * One external session's detail for a phone: at most 120 events per page
 * (`SYNC_EXTERNAL_SESSION_DETAIL_MAX_EVENTS`), compacted for the mobile wire,
 * and `messages` emptied whenever `events` carries the conversation.
 */
export type SyncGetExternalSessionDetailResult = ExternalSessionDetail;

export type SyncImportExternalSessionArgs = ExternalSessionImportArgs;
export type SyncImportExternalSessionResult = ExternalSessionImportResult;

export type SyncSendToSessionArgs = {
  sessionId: string;
  text: string;
  cols?: number | null;
  rows?: number | null;
  model?: string | null;
  reasoningEffort?: string | null;
  fastMode?: boolean | null;
  permissionMode?: AgentChatPermissionMode | null;
  codexApprovalPolicy?: AgentChatCodexApprovalPolicy | null;
  codexSandbox?: AgentChatCodexSandbox | null;
  codexConfigSource?: AgentChatCodexConfigSource | null;
};

export type SyncSendToSessionResult = PtySendToSessionResult;

export type CtoStartLinearMobileOAuthArgs = Record<string, never>;

export type CtoStartLinearMobileOAuthResult = {
  sessionId: string;
  authorizeUrl: string;
  expiresAt: string;
};

export type CtoCompleteLinearMobileOAuthArgs = {
  sessionId: string;
  code: string;
  state: string;
};

export type CtoCompleteLinearMobileOAuthResult = LinearConnectionStatus;

export type CtoSetLinearTokenSyncArgs = {
  token: string;
};

export type CtoSetLinearTokenResult = LinearConnectionStatus;

export type CtoClearLinearTokenArgs = Record<string, never>;

export type CtoClearLinearTokenResult = LinearConnectionStatus;

/**
 * The host's provider accounts (Claude and Codex logins), for the phone and the
 * hosted web client. Each forwards to the `provider_instances` action domain.
 * A viewer may read; anything that changes a login, or reads a running
 * sign-in (its link and device code), needs control of the host.
 */
export const PROVIDER_ACCOUNT_REMOTE_COMMANDS = {
  list: "viewer",
  getSettings: "viewer",
  refresh: "viewer",
  loginStatus: "controller",
  create: "controller",
  remove: "controller",
  signOut: "controller",
  rename: "controller",
  setDefault: "controller",
  dismissReplaced: "controller",
  setSettings: "controller",
  loginStart: "controller",
  loginSubmitCode: "controller",
  loginCancel: "controller",
} as const satisfies Record<string, "viewer" | "controller">;

export type ProviderAccountRemoteCommandMethod = keyof typeof PROVIDER_ACCOUNT_REMOTE_COMMANDS;
export type ProviderAccountRemoteCommandAction = `providerAccounts.${ProviderAccountRemoteCommandMethod}`;

export const PROVIDER_ACCOUNT_REMOTE_COMMAND_METHODS = Object.keys(
  PROVIDER_ACCOUNT_REMOTE_COMMANDS,
) as ProviderAccountRemoteCommandMethod[];

export const PROVIDER_ACCOUNT_REMOTE_COMMAND_ACTIONS: readonly ProviderAccountRemoteCommandAction[] =
  PROVIDER_ACCOUNT_REMOTE_COMMAND_METHODS.map((method) => `providerAccounts.${method}` as const);

export type SyncRemoteCommandAction =
  | "analytics.capture"
  | "announcements.getSeen"
  | "announcements.markSeen"
  | "analytics.flush"
  | "analytics.getStatus"
  | "analytics.setClientEnabled"
  | "account.getMachineInventory"
  | "account.getConnectionRoutes"
  | "account.setRelayEnabled"
  | "machine_stats.get"
  | "machine_stats.getMemoryPressure"
  | "machine_stats.listMemoryHogs"
  | "machine_stats.stopProcessGroup"
  | ProviderAccountRemoteCommandAction
  | "usage.getAdeStats"
  | "usage.getGithubContributions"
  | "usage.getQuotaSnapshot"
  | "usage.getUsageRollup"
  | "usage.refreshQuota"
  | "usage.consumeResetCredit"
  | "usage.getCostBreakdown"
  | "usage.getModelDetail"
  | "usage.getModelCatalog"
  | "usage.getModelPriceOverrides"
  | "usage.setModelPriceOverride"
  | "proxy.status"
  | "search.query"
  | "search.indexStatus"
  // This machine's "Update & restart", from a phone or browser
  // (`machineUpdateRemoteCommands.ts`).
  | "machine.updateImpact"
  | "machine.updateAndRestart"
  | PersonalChatRemoteCommandAction
  | "lanes.list"
  | "lanes.listDeleteProgress"
  | "lanes.presence.announce"
  | "lanes.presence.release"
  | "lanes.refreshSnapshots"
  | "lanes.getDetail"
  | "lanes.create"
  | "lanes.suggestName"
  | "lanes.importBranch"
  | "lanes.previewBranchSwitch"
  | "lanes.getBranchDrift"
  | "lanes.resolveBranchDrift"
  | "lanes.attach"
  | "lanes.listUnregisteredWorktrees"
  | "lanes.adoptAttached"
  | "lanes.rename"
  | "lanes.renameBranch"
  | "lanes.checkBranchName"
  | "lanes.updateAppearance"
  | "lanes.archive"
  | "lanes.unarchive"
  | "archive.list"
  | "archive.summary"
  | "archive.restore"
  | "archive.delete"
  | "lanes.delete"
  | "lanes.deleteIfUnused"
  | "lanes.listDeleted"
  | "lanes.restoreDeleted"
  | "lanes.removeDeleted"
  | "lanes.cancelDelete"
  | "lanes.cancelGitWrite"
  | "lanes.deleteLeftoverWorktree"
  | "lanes.attachGitHubIssueToSession"
  | "lanes.attachLinearIssueToSession"
  | "lanes.detachGitHubIssueFromSession"
  | "lanes.listGitHubIssuesForSession"
  | "lanes.listGitHubIssuesForLaneSessions"
  | "lanes.attachJiraIssueToSession"
  | "lanes.detachJiraIssueFromSession"
  | "lanes.listJiraIssuesForSession"
  | "lanes.listJiraIssuesForLaneSessions"
  | "lanes.rebaseStart"
  | "lanes.rebasePush"
  | "lanes.rebaseRollback"
  | "lanes.rebaseAbort"
  | "lanes.listTemplates"
  | "lanes.getDefaultTemplate"
  | "lanes.saveTemplate"
  | "lanes.deleteTemplate"
  | "lanes.setDefaultTemplate"
  | "lanes.getNewLaneDefaults"
  | "lanes.setNewLaneDefaults"
  | "lanes.setComputerBranchNames"
  | "lanes.getDeleteRisk"
  | "lanes.getReclaimRisk"
  | "lanes.initEnv"
  | "lanes.getEnvStatus"
  | "lanes.applyTemplate"
  | "work.getSession"
  | "work.deleteSession"
  | "work.getSessionDelta"
  | "work.listSessions"
  | "work.updateSessionMeta"
  // Session-lifecycle mutations live under their own `session.*` namespace —
  // the same domain name the ADE action registry uses — because mobile and the
  // web client feature-detect them independently of the `work.*` read surface.
  | "session.settleSession"
  | "session.unsettleSession"
  | "session.settleSessions"
  | "session.unsettleSessions"
  | "session.snoozeSession"
  | "session.snoozeSessions"
  | "session.wakeSession"
  | "session.wakeSessions"
  | "session.setSettleOverride"
  | "session.moveOnBoard"
  | "session.undoBoardMove"
  | "session.clearWokeMarker"
  | "work.runQuickCommand"
  | "work.runShellBlock"
  | "work.startCliSession"
  | "work.resumeCliSession"
  | "work.listExternalSessions"
  | "work.getExternalSessionDetail"
  | "work.importExternalSession"
  | "work.sendToSession"
  | "work.stopRuntime"
  | "chat.getSlashCommands"
  | "chat.openBundle"
  | "chat.getSkillInstructions"
  | "chat.listMentionSuggestions"
  | "chat.resolveSmartLinkPreview"
  | "chat.resolveSmartLinkImage"
  | "chat.resolveSourceFavicons"
  | "chat.getMcpApp"
  | "chat.mcpAppRequest"
  | "chat.getParallelLaunchState"
  | "chat.setParallelLaunchState"
  | "chat.getFastModeEnabled"
  | "chat.setFastModeEnabled"
  | "chat.getRootFullAccess"
  | "chat.setRootFullAccess"
  | "chat.getDeviceSources"
  | "chat.setDeviceSource"
  | "chat.handoff"
  | "chat.startSideChat"
  | "chat.endSideChat"
  | "chat.prepareCrossMachineHandoff"
  | "chat.validateCrossMachineSource"
  | "chat.preflightCrossMachineDestination"
  | "chat.fastForwardCrossMachineHandoffLane"
  | "chat.acceptCrossMachineHandoff"
  | "chat.markCrossMachineHandoff"
  | "chat.getCrossMachineHandoffOptions"
  | "chat.previewCrossMachineHandoff"
  | "chat.startCrossMachineHandoff"
  | "chat.cancelCrossMachineHandoff"
  | "chat.retryCrossMachineHandoff"
  | "chat.resolveCrossMachineHandoffApproval"
  | "chat.acknowledgeCrossMachineHandoff"
  | "chat.importCrossMachineHandoffLane"
  | "chat.startCrossMachineBatchMove"
  | "chat.getCrossMachineBatchMove"
  | "chat.retryCrossMachineBatchMove"
  | "chat.crossMachineBatchSourceChanged"
  | "chat.resolveCrossMachineBatchMoveApproval"
  | "chat.getContextUsage"
  | "chat.getClaudeUsage"
  | "chat.rewindFiles"
  | "chat.getTurnFileDiff"
  | "chat.saveTempAttachment"
  | "chat.createAttachmentUpload"
  | "chat.beginTempFileAttachment"
  | "chat.appendTempFileAttachmentChunk"
  | "chat.finishTempFileAttachment"
  | "chat.abortTempFileAttachment"
  | "chat.getAttachmentChunk"
  | "chat.listDrafts"
  | "chat.createDraft"
  | "chat.deleteDraft"
  | "chat.updateDraft"
  | "chat.claimDraft"
  | "chat.sendDraftNow"
  | "chat.listThreadComments"
  | "chat.createThreadComment"
  | "chat.updateThreadComment"
  | "chat.deleteThreadComment"
  | "chat.warmupModel"
  | "chat.launch"
  | "chat.startLaunch"
  | "chat.getLaunch"
  | "chat.listLaunches"
  | "chat.cancelLaunch"
  | "chat.retryLaunch"
  | "chat.startLaunchNow"
  | "chat.queueLaunchMessage"
  | "chat.completeLaunchClient"
  | "chat.launchCli"
  | "chat.generateAutoLaneIdentity"
  | "chat.resolveBranchVars"
  | "chat.getImageDataUrl"
  | "chat.listSessions"
  | "chat.getSummary"
  | "chat.createScheduledWork"
  | "chat.listScheduledWork"
  | "chat.cancelScheduledWork"
  | "chat.resumeUsageLimitNow"
  | "chat.continueUsageLimitOnAlternate"
  | "chat.switchAccount"
  | "chat.getFallbackChain"
  | "chat.setFallbackChain"
  | "chat.setScheduledWorkPaused"
  | "chat.setScheduledWorkItemPaused"
  | "chat.runScheduledWorkNow"
  | "chat.getTranscript"
  | "chat.getChatEventHistory"
  | "chat.listSubagents"
  | "chat.listPendingInputs"
  | "chat.getSessionCapabilities"
  | "chat.getSubagentTranscript"
  | "chat.getMainTranscript"
  | "chat.create"
  | "chat.send"
  | "chat.interrupt"
  | "chat.stopTask"
  | "chat.restartSession"
  | "chat.recoverCodexTurn"
  | "chat.recoverTurn"
  | "chat.resolveUnprocessedMessage"
  | "chat.reactToMessage"
  | "chat.steer"
  | "chat.typeIntoCli"
  | "chat.cancelSteer"
  | "chat.editSteer"
  | "chat.moveSteer"
  | "chat.getLaunchDefaults"
  | "chat.dispatchSteer"
  | "chat.cancelDispatchedSteer"
  | "chat.interruptWithQueueMode"
  | "chat.restoreCancelledQueue"
  | "chat.approve"
  | "chat.respondToInput"
  | "chat.dismissPendingInput"
  | "chat.restart"
  | "chat.updateSession"
  | "chat.regenerateSessionMetadata"
  | "chat.setSpawnKind"
  | "chat.dismissSubagentTakeoverPrompt"
  | "chat.getCodexGoal"
  | "chat.setCodexGoal"
  | "chat.setCodexGoalStatus"
  | "chat.clearCodexGoal"
  | "chat.setGoal"
  | "chat.editGoal"
  | "chat.pauseGoal"
  | "chat.resumeGoal"
  | "chat.clearGoal"
  | "chat.archive"
  | "chat.unarchive"
  | "chat.delete"
  | "chat.listDeleted"
  | "chat.getDeletedDetail"
  | "chat.reopenDeleted"
  | "chat.removeDeleted"
  | "chat.models"
  | "chat.modelCatalog"
  | "chat.getChatEventHistoryPage"
  | "agentChat.getEventHistoryPage"
  // DAEX Scouts (`bot` in code): runtime-scoped, served by the brain's scouts host.
  | "bots.list"
  | "bots.call"
  | "bots.registryWrite"
  | "bots.adoptChat"
  // A scout's own screen, live (pushes are `macDesktop.streamRecord` / `macDesktop.streamEnded`).
  | "bots.screenSubscribe"
  | "bots.screenUnsubscribe"
  | "bots.screenStop"
  | "cto.ensureSession"
  | "cto.getState"
  | "cto.getMemory"
  | "cto.getAttention"
  | "cto.getNeeds"
  | "cto.getHomeMachine"
  | "cto.setHomeMachine"
  | "cto.getLinearConnectionStatus"
  | "cto.startLinearMobileOAuth"
  | "cto.completeLinearMobileOAuth"
  | "cto.setLinearToken"
  | "cto.clearLinearToken"
  | "cto.getLinearQuickView"
  | "cto.getLinearIssuePickerData"
  | "cto.searchLinearIssues"
  | "cto.getLinearIssueComments"
  | "cto.getLinearIssue"
  | "cto.updateLinearIssue"
  | "cto.createLinearIssueComment"
  | "cto.createLinearIssue"
  | "cto.getLinearIssueCreateOptions"
  | "cto.listLinearProjectMilestones"
  | "cto.uploadLinearFile"
  | "cto.countLinearIssues"
  | "cto.getLinearCustomViews"
  | "cto.getLinearViewPreferences"
  | "cto.updateLinearViewPreferences"
  | "cto.getLinearRailData"
  | "cto.getLinearDocument"
  | "cto.updateIdentity"
  | "cto.updateNotes"
  | "cto.updateOpenWork"
  | "cto.getSkill"
  | "cto.writeSkill"
  | "cto.deleteSkill"
  | "cto.undoLearned"
  | "cto.searchMemoryArchive"
  | "cto.recallArchivedNote"
  | "cto.refreshContext"
  | "cto.adoptAccountCopy"
  | "cto.getAccountCopyStatus"
  | "cto.previewSystemPrompt"
  | "git.getChanges"
  | "git.getBranchChanges"
  | "git.getFile"
  | "git.getFilePatch"
  | "git.getUserIdentity"
  | "files.writeTextAtomic"
  | "git.stageFile"
  | "git.stageAll"
  | "git.unstageFile"
  | "git.unstageAll"
  | "git.discardFile"
  | "git.restoreStagedFile"
  | "git.commit"
  | "git.listRecentCommits"
  | "git.listCommitFiles"
  | "git.getFileHistory"
  | "git.getCommitMessage"
  | "git.getCommit"
  | "git.isCommitInLaneHistory"
  | "git.revertCommit"
  | "git.cherryPickCommit"
  | "git.createTag"
  | "git.resetToCommit"
  | "git.stashPush"
  | "git.stashList"
  | "git.stashApply"
  | "git.stashPop"
  | "git.stashDrop"
  | "git.stashClear"
  | "git.fetch"
  | "git.pull"
  | "git.undoLastHeadChange"
  | "git.redoLastHeadChange"
  | "git.getSyncStatus"
  | "git.getSyncStatuses"
  | "git.getOriginRemote"
  | "git.getOpenPrForBranch"
  | "git.sync"
  | "git.push"
  | "git.getConflictState"
  | "git.rebaseContinue"
  | "git.rebaseAbort"
  | "git.mergeContinue"
  | "git.mergeAbort"
  | "git.mergeBaseIn"
  | "git.listBranches"
  | "git.checkoutBranch"
  | "terminal.list"
  | "terminal.activeForChat"
  | "conflicts.getLaneStatus"
  | "conflicts.listOverlaps"
  | "conflicts.getBatchAssessment"
  | "rebase.scanNeeds"
  | "rebase.getNeed"
  | "history.listOperations"
  | "github.getStatus"
  | "github.setAccountCredentialOnComputer"
  | "github.getRemoteStatus"
  | "github.getRequestBudget"
  | "github.detectRepo"
  | "github.listRepoIssues"
  | "github.getIssue"
  | "github.getRepoIssueSummary"
  | "github.listRepoIssueList"
  | "github.listIssueComments"
  | "github.getIssueWriteAccess"
  | "github.listRepoMilestones"
  | "github.listRepoLabels"
  | "github.listRepoCollaborators"
  | "github.updateIssue"
  | "github.createIssue"
  | "github.listIssueTemplates"
  | "github.listIssueTypes"
  | "github.commentOnIssue"
  | "github.publishCurrentProject"
  | "projects.setMainCheckout"
  | "jira.getConnectionStatus"
  | "jira.connect"
  | "jira.disconnect"
  | "jira.listProjects"
  | "jira.listIssues"
  | "jira.getIssue"
  | "jira.listComments"
  | "jira.listTransitions"
  | "jira.listAssignableUsers"
  | "jira.listLabels"
  | "jira.getCreateMeta"
  | "jira.addComment"
  | "jira.updateIssue"
  | "jira.transitionIssue"
  | "jira.createIssue"
  | "projectConfig.get"
  | "projectConfig.save"
  | "projectConfig.resolveAccountSettingNotice"
  | "ai.getStatus"
  | "ai.jevDecide"
  | "ai.jevStatus"
  | "ai.updateConfig"
  | "ai.deleteApiKey"
  | "ai.cliLoginStart"
  | "ai.cliLoginStatus"
  | "ai.cliLoginSubmitCode"
  | "ai.cliLoginCancel"
  | "ai.antigravitySignInStatus"
  | "ai.antigravitySignInStart"
  | "ai.antigravitySignInComplete"
  | "ai.antigravitySignInCancel"
  | "ai.pinnedToolStatus"
  | "ai.pinnedToolDownload"
  | "ai.listCursorCloudRepositories"
  | "ai.listCursorCloudAgents"
  | "ai.listCursorCloudRuns"
  | "ai.createCursorCloudRun"
  | "ai.getCursorCloudLaneSecretNames"
  | "ai.archiveCursorCloudAgent"
  | "ai.unarchiveCursorCloudAgent"
  | "ai.deleteCursorCloudAgent"
  | "ai.getCursorCloudAgent"
  | "ai.getCursorAgentUsage"
  | "ai.listCursorCloudArtifacts"
  | "ai.downloadCursorCloudArtifact"
  | "ai.cursorCloudStreamRun"
  | "ai.cancelCursorCloudRun"
  | "ai.cursorCloudFollowUp"
  | "ai.openCursorCloudChat"
  | "ai.watchCursorCloudMirror"
  | "ai.cursorCloudFleet"
  | "cloud.read"
  | "cloud.write"
  | "cloud.previewKeptLaneRestore"
  | "cloud.restoreKeptLane"
  | "cloud.getKeptLaneRestore"
  // The owner's lane sharing for lanes of this machine (the phone's share sheet
  // and Settings › Sharing). `list` is a read; the rest need a controlling device.
  | "laneShare.list"
  | "laneShare.create"
  | "laneShare.updateRights"
  | "laneShare.revoke"
  | "laneShare.resendInvite"
  | "providerLogins.status"
  | "providerLogins.captureNow"
  | "providerLogins.use"
  | "providerLogins.setCloud"
  | "providerLogins.setCloudAll"
  | "providerLogins.setCloudBalance"
  | "providerLogins.remove"
  | "providerLogins.setOnComputer"
  | "providerLogins.chooseComputers"
  | "providerLogins.signOutEverywhere"
  | "cloudPhone.status"
  | "cloudPhone.view"
  | "cloudPhone.start"
  | "cloudPhone.stop"
  | "cloudPhone.keepAlive"
  | "cloudPhone.screenshot"
  | "ai.getCursorCloudFleet"
  | "ai.cursorCloudResolveLane"
  | "ai.cursorCloudPullIntoLane"
  | "ai.cursorCloudStopRun"
  | "ai.listCloudAgents"
  | "ai.openCloudAgent"
  | "ai.stopCloudAgent"
  | "ai.archiveCloudAgent"
  | "ai.launchCloudAgent"
  | "prs.list"
  | "prs.listOpenForRepo"
  | "prs.refresh"
  | "prs.getForLane"
  | "prs.syncLanePr"
  | "prs.reconcileOnFocus"
  | "prs.getDetail"
  | "prs.getDetailBundle"
  | "prs.postReviewComment"
  | "prs.delete"
  | "prs.cleanupBranch"
  | "prs.listWithConflicts"
  | "prs.listSnapshots"
  | "prs.getStatus"
  | "prs.getChecks"
  | "prs.getReviews"
  | "prs.getComments"
  | "prs.getFiles"
  | "prs.getCommits"
  | "prs.getGitHubSnapshot"
  | "prs.listGitHubFilterOptions"
  | "prs.searchGitHubPrs"
  | "prs.getReviewThreads"
  | "prs.getActionRuns"
  | "prs.getActivity"
  | "prs.getWorkflowGraph"
  | "prs.getCheckLog"
  | "prs.getDeployments"
  | "prs.getDetailByGithub"
  | "prs.getFilesByGithub"
  | "prs.getCommitsByGithub"
  | "prs.getActionRunsByGithub"
  | "prs.getActivityByGithub"
  | "prs.getStatusByGithub"
  | "prs.getChecksByGithub"
  | "prs.getReviewsByGithub"
  | "prs.getCommentsByGithub"
  | "prs.getReviewThreadsByGithub"
  | "prs.listGithubStacks"
  | "prs.syncGithubStacks"
  | "prs.createFromLane"
  | "prs.createGithubStack"
  | "prs.addGithubStackPullRequests"
  | "prs.unstackGithubStack"
  | "prs.linkChatSession"
  | "prs.unlinkChatSession"
  | "prs.linkChatStack"
  | "prs.listChatSessionsForPr"
  | "prs.getStackLinkOffer"
  | "prs.setChatWatch"
  | "prs.getChatWatches"
  | "prs.resolveMedia"
  | "prs.linkToLane"
  | "prs.preflightCreateLaneFromPrBranch"
  | "prs.createLaneFromPrBranch"
  | "prs.land"
  | "prs.updateBranch"
  | "prs.close"
  | "prs.reopen"
  | "prs.setDraft"
  | "prs.setAutoMerge"
  | "prs.requestReviewers"
  | "prs.rerunChecks"
  | "prs.addComment"
  | "prs.updateTitle"
  | "prs.updateBody"
  | "prs.updateDescription"
  | "prs.searchMentionables"
  | "prs.getRepoReferences"
  | "prs.setLabels"
  | "prs.setAssignees"
  | "prs.submitReview"
  | "prs.replyToReviewThread"
  | "prs.setReviewThreadResolved"
  | "prs.reactToComment"
  | "prs.updateComment"
  | "prs.getMobileSnapshot"
  | "prs.getMobileGithubDetail"
  | "attention.getMachineSnapshot"
  | "attention.acknowledgeMachine"
  | "sync.getWebPairingInfo"
  | "sync.getDesktopPairingInfo"
  | "modelPicker.getFavorites"
  | "modelPicker.setFavorites"
  | "modelPicker.toggleFavorite"
  | "modelPicker.getRecents"
  | "modelPicker.pushRecent"
  // Read-only mirror of the desktop's Work tools pane. There is no setter here
  // on purpose: iOS and the hosted web client observe the browser / App Control
  // panes, they never drive them.
  | "workTools.getLaneState"
  | "workTools.readObservationPreview"
  | "workTools.closeBrowserTab"
  | "workTools.readBrowserTabFrame"
  | "workTools.sendBrowserTabInput"
  | "workTools.listDevServers"
  | "workTools.openBrowserTab"
  | "workTools.noteWatching"
  // Proof records for the hosted web client's citations and scene stills. Read-only;
  // the desktop reads the same list through its own IPC.
  | "computerUse.listArtifacts"
  // The lane's private macOS screen. `getStatus` / `streamSubscribe` /
  // `streamUnsubscribe` are read-only; `start` / `stop` exist for the hosted
  // web client (the phone is view-only and never calls them). Records and the
  // end notice are pushed back on dedicated `macDesktop.streamRecord` /
  // `macDesktop.streamEnded` envelopes.
  | "macDesktop.getStatus"
  | "macDesktop.start"
  | "macDesktop.stop"
  | "macDesktop.stopPrivate"
  // One accessibility observation of the lane's screen plus a phone-sized
  // element list, for a viewer's frozen "Inspect" mode. Read-only; the PNG is
  // read separately with `workTools.readObservationPreview`.
  | "macDesktop.observe"
  // A trusted viewer's Stop for the lane's Windows screen on either seat
  // (private or the user's main desktop). Never a Mac lane's display.
  | "macDesktop.stopSeat"
  | "macDesktop.streamSubscribe"
  | "macDesktop.streamUnsubscribe"
  // Takeover from the hosted web client. Deliberately NOT viewer-allowed: a
  // read-only viewer watches, a paired/account controller drives. The brain
  // derives the lease's controller id from the socket's connection id plus the
  // caller's per-tab token, so a client can only return or renew its own lease.
  | "macDesktop.takeControl"
  | "macDesktop.returnControl"
  | "macDesktop.renewLease"
  | "macDesktop.input"
  // The rest of the full Work-tools pane on the hosted web client: the window
  // list and its claim / release / close, Add app, and the
  // pane's captures. Controller-only like the takeover calls above; a host
  // without them keeps the web client on its watch-only pane.
  | "macDesktop.listWindows"
  | "macDesktop.open"
  | "macDesktop.claimWindow"
  | "macDesktop.releaseWindow"
  | "macDesktop.closeWindow"
  | "macDesktop.screenshot"
  | "macDesktop.startRecording"
  | "macDesktop.stopRecording"
  // App Control live view. All three are read-only and viewer-allowed. Frames
  // and the end notice are pushed back on `appControl.streamFrame` /
  // `appControl.streamEnded` envelopes.
  | "appControl.status"
  | "appControl.streamSubscribe"
  | "appControl.streamUnsubscribe"
  // One host-side hit-test for a viewer's frozen inspect view. Read-only and
  // viewer-allowed like the rest of the App Control mirror.
  | "appControl.inspectPoint"
  // Apple device environment. `apple.status` and `apple.streamTicket` are
  // viewer-allowed (the phone is view-only); everything that drives or
  // provisions a device is controller-only, so a viewer role cannot tap.
  | "apple.status"
  | "automations.webhookList"
  | "automations.webhookListDeliveries"
  | "automations.webhookGetDelivery"
  // Auto-handoff rules from the phone's chat menu: the same automations
  // surface the desktop menu writes through (`automations.list`,
  // `automation_planner.saveDraft`, `automations.deleteRule`).
  | "automations.list"
  | "automations.saveDraft"
  | "automations.deleteRule"
  | "apple.streamTicket"
  | "apple.input"
  | "apple.invoke"
  | "apple.deviceList"
  | "apple.deviceCreate"
  | "apple.deviceAttach"
  | "apple.recordList"
  | "apple.recordStart"
  | "apple.recordStop"
  // The lane's Android emulator. `android.status`, `streamTicket`,
  // `deviceList` and `recordList` are viewer-allowed; input, invoke and
  // recording are controller-only.
  | "android.status"
  | "android.streamTicket"
  | "android.input"
  | "android.invoke"
  | "android.deviceList"
  | "android.recordList"
  | "android.recordStart"
  | "android.recordStop"
  | "android.inspectSnapshot"
  | "deeplinks.open";

export type SyncRemoteCommandPolicy = {
  viewerAllowed: boolean;
  /** Allows only an authenticated phone/browser controller, never a desktop viewer. */
  controllerAllowed?: boolean;
  /**
   * Narrows `viewerAllowed` to desktops paired as runtime hosts: a machine
   * setting another of the owner's computers may change, but a phone or a
   * browser tab may not (it could cut the computer off where only someone at
   * it could undo that).
   */
  runtimeHostOnly?: boolean;
  requiresApproval?: boolean;
  localOnly?: boolean;
  queueable?: boolean;
  /**
   * True when the action only reads (or refreshes host caches) and may safely
   * be retried after a client timeout; false when it mutates state and a
   * timed-out client must wait for a late result rather than offering "Try
   * again". Omitted by older hosts.
   */
  readOnly?: boolean;
};

export type SyncRemoteCommandDescriptor = {
  action: SyncRemoteCommandAction | (string & {});
  scope: "runtime" | "project";
  policy: SyncRemoteCommandPolicy;
};

export type SyncCommandPayload = {
  commandId: string;
  projectId?: string | null;
  projectRootPath?: string | null;
  action: SyncRemoteCommandAction | (string & {});
  args: Record<string, unknown>;
};

export type SyncCommandAckPayload = {
  commandId: string;
  accepted: boolean;
  status: "accepted" | "rejected";
  message: string | null;
};

export type SyncCommandResultPayload = {
  commandId: string;
  ok: boolean;
  result?: unknown;
  error?: {
    code: string;
    message: string;
    reason?: "conflict" | "starting" | "unavailable";
    conflict?: SyncHostConflictPublic | null;
    recoveryEligible?: boolean;
    snapshot?: SyncHostReadinessSnapshot;
    /** `result_too_large` only: size of the reply that was refused, in bytes. */
    bytes?: number;
    /** `result_too_large` only: the limit it went over, in bytes. */
    limitBytes?: number;
  };
};

type SyncEnvelopeBase<TType extends string> = {
  version: SyncProtocolVersion;
  type: TType;
  projectId?: string | null;
  requestId?: string | null;
};

type SyncEnvelopeWithPayload<TType extends string, TPayload> =
  | (SyncEnvelopeBase<TType> & {
      compression: "none";
      payloadEncoding: "json";
      payload: TPayload;
    })
  | (SyncEnvelopeBase<TType> & {
      compression: "gzip" | "deflate";
      payloadEncoding: "base64";
      payload: string;
      uncompressedBytes: number;
    });

export type SyncHelloEnvelope = SyncEnvelopeWithPayload<"hello", SyncHelloPayload>;
export type SyncHelloOkEnvelope = SyncEnvelopeWithPayload<
  "hello_ok",
  SyncHelloOkPayload | SyncSealedHelloOkPayload
>;
export type SyncHelloErrorEnvelope = SyncEnvelopeWithPayload<"hello_error", SyncHelloErrorPayload>;
export type SyncAccountChallengeEnvelope = SyncEnvelopeWithPayload<
  "account_challenge",
  SyncAccountChallengePayload
>;
export type SyncAccountChallengeOkEnvelope = SyncEnvelopeWithPayload<
  "account_challenge_ok",
  SyncAccountChallengeOkPayload
>;
export type SyncAccountChallengeErrorEnvelope = SyncEnvelopeWithPayload<
  "account_challenge_error",
  SyncAccountChallengeErrorPayload
>;
export type SyncRelayReauthorizeEnvelope = SyncEnvelopeWithPayload<"relay_reauthorize", SyncRelayReauthorizePayload>;
export type SyncRelayReauthorizeResultEnvelope = SyncEnvelopeWithPayload<"relay_reauthorize_result", SyncRelayReauthorizeResultPayload>;
export type SyncProjectCatalogRequestEnvelope = SyncEnvelopeWithPayload<"project_catalog_request", Record<string, never>>;
export type SyncProjectCatalogEnvelope = SyncEnvelopeWithPayload<"project_catalog", SyncProjectCatalogPayload>;
export type SyncProjectCatalogChunkEnvelope = SyncEnvelopeWithPayload<"project_catalog_chunk", SyncProjectCatalogChunkPayload>;
export type SyncProjectSwitchRequestEnvelope = SyncEnvelopeWithPayload<"project_switch_request", SyncProjectSwitchRequestPayload>;
export type SyncProjectSwitchResultEnvelope = SyncEnvelopeWithPayload<"project_switch_result", SyncProjectSwitchResultPayload>;
export type SyncProjectForgetRequestEnvelope = SyncEnvelopeWithPayload<"project_forget_request", SyncProjectForgetRequestPayload>;
export type SyncProjectForgetResultEnvelope = SyncEnvelopeWithPayload<"project_forget_result", SyncProjectForgetResultPayload>;
export type SyncProjectSetIconRequestEnvelope = SyncEnvelopeWithPayload<"project_set_icon_request", SyncProjectSetIconRequestPayload>;
export type SyncProjectSetIconResultEnvelope = SyncEnvelopeWithPayload<"project_set_icon_result", SyncProjectSetIconResultPayload>;
export type SyncProjectBrowseRequestEnvelope = SyncEnvelopeWithPayload<"project_browse_request", ProjectBrowseInput>;
export type SyncProjectBrowseResultEnvelope = SyncEnvelopeWithPayload<"project_browse_result", SyncProjectBrowseResultPayload>;
export type SyncProjectDefaultParentDirRequestEnvelope = SyncEnvelopeWithPayload<"project_default_parent_dir_request", Record<string, never>>;
export type SyncProjectDefaultParentDirEnvelope = SyncEnvelopeWithPayload<"project_default_parent_dir", SyncProjectDefaultParentDirPayload>;
export type SyncProjectOpenRequestEnvelope = SyncEnvelopeWithPayload<"project_open_request", SyncProjectOpenRequestPayload>;
export type SyncProjectOpenResultEnvelope = SyncEnvelopeWithPayload<"project_open_result", SyncProjectActionResultPayload>;
export type SyncProjectCreateRequestEnvelope = SyncEnvelopeWithPayload<"project_create_request", CreateProjectInput>;
export type SyncProjectCreateResultEnvelope = SyncEnvelopeWithPayload<"project_create_result", SyncProjectActionResultPayload>;
export type SyncProjectCloneRequestEnvelope = SyncEnvelopeWithPayload<"project_clone_request", CloneProjectInput>;
export type SyncProjectCloneResultEnvelope = SyncEnvelopeWithPayload<"project_clone_result", SyncProjectActionResultPayload>;
export type SyncProjectListMyGitHubReposRequestEnvelope = SyncEnvelopeWithPayload<"project_list_my_github_repos_request", ListMyGitHubReposInput>;
export type SyncProjectListMyGitHubReposResultEnvelope = SyncEnvelopeWithPayload<"project_list_my_github_repos_result", SyncProjectListMyGitHubReposResultPayload>;
export type SyncPairingRequestEnvelope = SyncEnvelopeWithPayload<"pairing_request", SyncPairingRequestPayload>;
export type SyncPairingResultEnvelope = SyncEnvelopeWithPayload<"pairing_result", SyncPairingResultPayload>;
export type SyncPairingCommitEnvelope = SyncEnvelopeWithPayload<"pairing_commit", SyncPairingCommitPayload>;
export type SyncPairingCommitResultEnvelope = SyncEnvelopeWithPayload<"pairing_commit_result", SyncPairingCommitResultPayload>;
export type SyncChangesetBatchEnvelope = SyncEnvelopeWithPayload<"changeset_batch", SyncChangesetBatchPayload>;
export type SyncInvalidationBatchEnvelope = SyncEnvelopeWithPayload<"invalidation_batch", SyncInvalidationBatchPayload>;
export type SyncChangesetAckEnvelope = SyncEnvelopeWithPayload<"changeset_ack", SyncChangesetAckPayload>;
export type SyncHeartbeatEnvelope = SyncEnvelopeWithPayload<"heartbeat", SyncHeartbeatPayload>;
export type SyncFileRequestEnvelope = SyncEnvelopeWithPayload<"file_request", SyncFileRequest>;
export type SyncFileResponseEnvelope = SyncEnvelopeWithPayload<"file_response", SyncFileResponsePayload>;
export type SyncTerminalSubscribeEnvelope = SyncEnvelopeWithPayload<"terminal_subscribe", SyncTerminalSubscribePayload>;
export type SyncTerminalUnsubscribeEnvelope = SyncEnvelopeWithPayload<"terminal_unsubscribe", SyncTerminalUnsubscribePayload>;
export type SyncTerminalSnapshotEnvelope = SyncEnvelopeWithPayload<"terminal_snapshot", SyncTerminalSnapshotPayload>;
export type SyncTerminalDataEnvelope = SyncEnvelopeWithPayload<"terminal_data", SyncTerminalDataPayload>;
export type SyncTerminalExitEnvelope = SyncEnvelopeWithPayload<"terminal_exit", SyncTerminalExitPayload>;
export type SyncTerminalInputEnvelope = SyncEnvelopeWithPayload<"terminal_input", SyncTerminalInputPayload>;
export type SyncTerminalInputAckEnvelope = SyncEnvelopeWithPayload<"terminal_input_ack", SyncTerminalInputAckPayload>;
export type SyncTerminalResizeEnvelope = SyncEnvelopeWithPayload<"terminal_resize", SyncTerminalResizePayload>;
export type SyncTerminalHistoryEnvelope = SyncEnvelopeWithPayload<"terminal_history", SyncTerminalHistoryRequestPayload | SyncTerminalHistoryResponsePayload>;
export type SyncChatSubscribeEnvelope = SyncEnvelopeWithPayload<"chat_subscribe", SyncChatSubscribePayload | SyncChatSubscribeSnapshotPayload>;
export type SyncChatUnsubscribeEnvelope = SyncEnvelopeWithPayload<"chat_unsubscribe", SyncChatUnsubscribePayload>;
export type SyncChatEventEnvelope = SyncEnvelopeWithPayload<"chat_event", SyncChatEventPayload>;
/**
 * Host→client push for a Mac Desktop stream subscription. The type names match
 * the sync command namespace on purpose: a client dispatches these by the same
 * action vocabulary it called `macDesktop.streamSubscribe` with.
 */
export type SyncMacDesktopStreamRecordEnvelope = SyncEnvelopeWithPayload<
  "macDesktop.streamRecord",
  SyncMacDesktopStreamRecordPayload
>;
export type SyncMacDesktopStreamEndedEnvelope = SyncEnvelopeWithPayload<
  "macDesktop.streamEnded",
  SyncMacDesktopStreamEndedPayload
>;
/** Host→client push for an App Control frame subscription. */
export type SyncAppControlStreamFrameEnvelope = SyncEnvelopeWithPayload<
  "appControl.streamFrame",
  SyncAppControlStreamFramePayload
>;
export type SyncAppControlStreamEndedEnvelope = SyncEnvelopeWithPayload<
  "appControl.streamEnded",
  SyncAppControlStreamEndedPayload
>;
export type SyncChatToolResultEnvelope = SyncEnvelopeWithPayload<
  "chat_tool_result",
  SyncChatToolResultRequestPayload | SyncChatToolResultResponsePayload
>;

export type SyncChatHistoryEnvelope = SyncEnvelopeWithPayload<
  "chat_history",
  SyncChatHistoryRequestPayload | SyncChatHistoryResponsePayload
>;
export type SyncBrainStatusEnvelope = SyncEnvelopeWithPayload<"brain_status", SyncBrainStatusPayload>;
/**
 * Pushed when the host's health changes while a device stays connected (today:
 * a project folder stopped or started answering). Built from no database, so
 * it still goes out when the waiting folder holds the host's own project.
 * Carries the full current state; `storageWait: null` clears it. Older clients
 * ignore the type.
 */
export type SyncHostHealthEnvelope = SyncEnvelopeWithPayload<"host_health", SyncHostHealth>;
export type SyncPrsUpdatedEnvelope = SyncEnvelopeWithPayload<"prs_updated", { updatedAt: string }>;
/** Host to the person's devices: the provider sign-ins changed; read `providerLogins.status` again. Older clients ignore it. */
export type SyncProviderLoginsChangedEnvelope = SyncEnvelopeWithPayload<"provider_logins_changed", { changedAt: string }>;
/** Host to the person's devices: the account's project list changed; read it again. Older clients ignore it. */
export type SyncAccountProjectsChangedEnvelope = SyncEnvelopeWithPayload<"account_projects_changed", { changedAt: string }>;
/**
 * Host to the person's devices (never a lane share guest): a scout changed.
 * `registry`: the account's scouts changed (one was made, renamed, moved,
 * deleted, or another machine's scout changed its status row); read
 * `bots.list` again. `status`: a scout hosted on this machine changed its
 * status (working, needs you, a new reply, its activity line). Older clients
 * ignore the type.
 */
export type SyncBotsEventEnvelope = SyncEnvelopeWithPayload<"bots_event", BotEvent>;
/**
 * Host to a lane share guest only: its presence, rights or limits changed.
 * Only the grant id; the guest reads `laneShare.getGuestState` again.
 */
export type SyncLaneShareGuestChangedPayload = { grantId: string };
export type SyncLaneShareGuestChangedEnvelope = SyncEnvelopeWithPayload<"lane_share_guest_changed", SyncLaneShareGuestChangedPayload>;
export type SyncRosterSubscribeEnvelope = SyncEnvelopeWithPayload<"roster_subscribe", SyncRosterSubscribePayload>;
export type SyncRosterUnsubscribeEnvelope = SyncEnvelopeWithPayload<"roster_unsubscribe", SyncRosterUnsubscribePayload>;
export type SyncRosterSnapshotEnvelope = SyncEnvelopeWithPayload<"roster_snapshot", SyncRosterSnapshotPayload>;
export type SyncRosterDeltaEnvelope = SyncEnvelopeWithPayload<"roster_delta", SyncRosterDeltaPayload>;
export type SyncRosterChatsRequestEnvelope = SyncEnvelopeWithPayload<"roster_chats_request", SyncRosterChatsRequestPayload>;
export type SyncRosterChatsEnvelope = SyncEnvelopeWithPayload<"roster_chats", SyncRosterChatsPayload>;
/**
 * Brain → every peer: a new-lane launch changed (shared/types/chatLaunch.ts),
 * stamped with the host project it belongs to so multi-project clients can
 * route it.
 */
export type SyncChatLaunchEventPayload = ChatLaunchEvent & {
  projectId: string | null;
  projectRootPath: string;
};
export type SyncChatLaunchEventEnvelope = SyncEnvelopeWithPayload<"chat_launch_event", SyncChatLaunchEventPayload>;
export type SyncCommandEnvelope = SyncEnvelopeWithPayload<"command", SyncCommandPayload>;
export type SyncCommandAckEnvelope = SyncEnvelopeWithPayload<"command_ack", SyncCommandAckPayload>;
export type SyncCommandResultEnvelope = SyncEnvelopeWithPayload<"command_result", SyncCommandResultPayload>;
/**
 * One slice of an oversized encoded envelope. `part` is a base64 slice of the
 * full encoded envelope's UTF-8 bytes; clients concatenate parts in `index`
 * order, decode, and process the result as a normal envelope. Hosts only emit
 * these to peers that declared the "chunkedEnvelopes" hello capability.
 */
export type SyncEnvelopeChunkPayload = {
  chunkId: string;
  index: number;
  total: number;
  part: string;
};
export type SyncEnvelopeChunkEnvelope = SyncEnvelopeWithPayload<"envelope_chunk", SyncEnvelopeChunkPayload>;

export type SyncEnvelope =
  | SyncHelloEnvelope
  | SyncHelloOkEnvelope
  | SyncHelloErrorEnvelope
  | SyncAccountChallengeEnvelope
  | SyncAccountChallengeOkEnvelope
  | SyncAccountChallengeErrorEnvelope
  | SyncRelayReauthorizeEnvelope
  | SyncRelayReauthorizeResultEnvelope
  | SyncProjectCatalogRequestEnvelope
  | SyncProjectCatalogEnvelope
  | SyncProjectCatalogChunkEnvelope
  | SyncProjectSwitchRequestEnvelope
  | SyncProjectSwitchResultEnvelope
  | SyncProjectForgetRequestEnvelope
  | SyncProjectForgetResultEnvelope
  | SyncProjectSetIconRequestEnvelope
  | SyncProjectSetIconResultEnvelope
  | SyncProjectBrowseRequestEnvelope
  | SyncProjectBrowseResultEnvelope
  | SyncProjectDefaultParentDirRequestEnvelope
  | SyncProjectDefaultParentDirEnvelope
  | SyncProjectOpenRequestEnvelope
  | SyncProjectOpenResultEnvelope
  | SyncProjectCreateRequestEnvelope
  | SyncProjectCreateResultEnvelope
  | SyncProjectCloneRequestEnvelope
  | SyncProjectCloneResultEnvelope
  | SyncProjectListMyGitHubReposRequestEnvelope
  | SyncProjectListMyGitHubReposResultEnvelope
  | SyncPairingRequestEnvelope
  | SyncPairingResultEnvelope
  | SyncPairingCommitEnvelope
  | SyncPairingCommitResultEnvelope
  | SyncChangesetBatchEnvelope
  | SyncInvalidationBatchEnvelope
  | SyncChangesetAckEnvelope
  | SyncHeartbeatEnvelope
  | SyncFileRequestEnvelope
  | SyncFileResponseEnvelope
  | SyncTerminalSubscribeEnvelope
  | SyncTerminalUnsubscribeEnvelope
  | SyncTerminalSnapshotEnvelope
  | SyncTerminalDataEnvelope
  | SyncTerminalExitEnvelope
  | SyncTerminalInputEnvelope
  | SyncTerminalInputAckEnvelope
  | SyncTerminalResizeEnvelope
  | SyncTerminalHistoryEnvelope
  | SyncChatSubscribeEnvelope
  | SyncChatUnsubscribeEnvelope
  | SyncChatEventEnvelope
  | SyncMacDesktopStreamRecordEnvelope
  | SyncMacDesktopStreamEndedEnvelope
  | SyncAppControlStreamFrameEnvelope
  | SyncAppControlStreamEndedEnvelope
  | SyncChatHistoryEnvelope
  | SyncChatToolResultEnvelope
  | SyncBrainStatusEnvelope
  | SyncHostHealthEnvelope
  | SyncPrsUpdatedEnvelope
  | SyncProviderLoginsChangedEnvelope
  | SyncAccountProjectsChangedEnvelope
  | SyncBotsEventEnvelope
  | SyncLaneShareGuestChangedEnvelope
  | SyncRosterSubscribeEnvelope
  | SyncRosterUnsubscribeEnvelope
  | SyncRosterSnapshotEnvelope
  | SyncRosterDeltaEnvelope
  | SyncRosterChatsRequestEnvelope
  | SyncRosterChatsEnvelope
  | SyncChatLaunchEventEnvelope
  | SyncCommandEnvelope
  | SyncCommandAckEnvelope
  | SyncCommandResultEnvelope
  | SyncEnvelopeChunkEnvelope
  | PairedRuntimeSyncEnvelope;
