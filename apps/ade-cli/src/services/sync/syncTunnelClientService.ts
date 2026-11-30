import type { IncomingMessage } from "node:http";
import { randomBytes } from "node:crypto";
import os from "node:os";
import { WebSocket, type RawData } from "ws";
import {
  buildHostSignatureBase,
  buildPipeSignatureBase,
  defaultRelayUrl,
  httpToWsUrl,
  signRelayHmacHex,
  type SyncCloudRelayStore,
} from "./syncCloudRelayStore";
import {
  assertAdeLoopbackListener,
  probeAdeLoopbackListener,
  type SyncLoopbackProbeResult,
} from "./syncLoopbackProbe";
import {
  probeRelayEndToEnd,
  type RelaySelfProbeResult,
} from "./syncRelaySelfProbe";
import { SYNC_HOST_MAX_PAYLOAD_BYTES, SYNC_RELAY_BRIDGE_PROOF_HEADER } from "./sharedSyncListener";
import type { RemoteMcpHttpRequest, RemoteMcpHttpResponse } from "../remoteMcp/remoteMcpHttp";
import { REMOTE_MCP_KEY_PATTERN } from "../remoteMcp/remoteMcpAccount";
import type { MachinePowerSource } from "../power/machinePowerMonitor";
import { BRAND } from "../../../../desktop/src/shared/brand";
import { captureProblem } from "../../../../desktop/src/shared/sentry/capture";
import { createRelayOutageReporter } from "./relayOutageReport";
import { isAdeCloudComputer } from "../../../../desktop/src/main/services/adeCloud/cloudComputerRules";

declare const __ADE_VERSION__: string | undefined;

type Logger = {
  info?: (event: string, data?: Record<string, unknown>) => void;
  warn?: (event: string, data?: Record<string, unknown>) => void;
  error?: (event: string, data?: Record<string, unknown>) => void;
  debug?: (event: string, data?: Record<string, unknown>) => void;
};

export type SyncTunnelClientStatus = {
  accountLeaseValid?: boolean;
  connected: boolean;
  activeTunnels: number;
  lastError: string | null;
  /** Current-generation pipe/local setup blocker; additive for older consumers. */
  bridgeOpenFailure?: string | null;
  lastControlError: string | null;
  relayBridgeValidated: boolean;
  validatedPort: number | null;
  lastFailureAt: string | null;
  lastControlOpenAt: string | null;
  lastBridgeValidationAt: string | null;
  relayEndToEndVerifiedAt: string | null;
  relayEndToEndFailure: string | null;
  relayEndToEndRoundTripMs: number | null;
  relayUrl: string;
  machineKey: string;
  /** True while the client is deliberately not redialing after a 4505 eviction. */
  controlSuppressed?: boolean;
  controlSuppressedReason?: string | null;
  /**
   * The relay refused this machine's key AND the persisted rotation budget is
   * spent, so the client will not mint another identity. Additive and optional:
   * older consumers keep reading `lastError`, which carries the same sentence.
   */
  identityRotationCapped?: boolean;
  /** Epoch ms the current uninterrupted control outage began; null when connected. */
  controlFailingSinceMs?: number | null;
  /**
   * The key in this machine's ADE MCP URL. Derived from the relay secret and
   * never equal to `machineKey`, so the URL handed to AI apps cannot open
   * phone tunnels.
   */
  mcpEndpointKey?: string;
  /** The owner turned ADE Relay off on this computer. */
  relayTurnedOff?: boolean;
};

let lastMcpEndpointKey: { machineKey: string; secret: string; value: string } | null = null;

/** The ADE MCP endpoint key for a relay identity (see SyncTunnelClientStatus). */
export function mcpEndpointKeyFor(identity: { machineKey: string; secret: string }): string {
  // Every tunnel status read asks this (the account publisher reads one every
  // 2 s) with the same identity; the HMAC is kept for the last identity.
  const last = lastMcpEndpointKey;
  if (last && last.machineKey === identity.machineKey && last.secret === identity.secret) return last.value;
  const value = signRelayHmacHex(identity.secret, `ade-mcp-endpoint:${identity.machineKey}`).slice(0, 40);
  lastMcpEndpointKey = { machineKey: identity.machineKey, secret: identity.secret, value };
  return value;
}


export type SyncTunnelClientService = {
  start(): Promise<void>;
  stop(): Promise<void>;
  /**
   * Hand this client the shared listener it must bridge into.
   *
   * The client is cached one-per-machine and built by whichever runtime
   * bootstrapped first — which is frequently NOT the runtime that owns the
   * listener. Accessors captured at construction therefore read a listener
   * that stays null forever, so the bridge can never validate and Relay dies
   * fail-closed. The runtime that actually owns the listener calls this, and
   * it wins regardless of who created the instance.
   */
  attachHostListener(listener: TunnelHostListener | null): void;
  /**
   * Hand this client the machine's ADE MCP service. The relay learns
   * whether it is on from this socket (`mcp_state`), and forwards its HTTP
   * requests here (`http` → `http_res`).
   */
  attachRemoteMcp(host: TunnelRemoteMcpHost | null): void;
  /** Re-probe the active shared listener without opening a Relay pipe. */
  validateCurrentBridge(): Promise<boolean>;
  /** Dial Relay exactly like a ready-v2 controller and verify bridge readiness. */
  runSelfProbe(): Promise<{ ok: boolean; detail: string }>;
  /**
   * Re-arm after a 4505 eviction suppressed redialing. The caller must have
   * established that this process is the legitimate relay owner for the
   * machine — in practice, that it just acquired the sync host lease.
   */
  clearControlSuppression(): void;
  /**
   * This machine just woke. Ping the open control socket with a short deadline
   * (a miss reconnects), or dial now if a reconnect was waiting on backoff.
   */
  notifyHostResumed(): void;
  /**
   * A DAEX Cloud computer about to sleep (`cloudKeepAwake.ts`, the idle
   * sleep's freeze): closes the control socket and its pipes, and dials no
   * more until `resumeAfterSleep`. Other devices then reach the computer
   * through the account (its queue, its wake), never this link.
   */
  pauseForSleep(reason: string): void;
  /** The sleep was refused, did not happen, or the computer woke: dial again now. */
  resumeAfterSleep(reason: string): void;
  getStatus(): SyncTunnelClientStatus;
  dispose(): Promise<void>;
};

type MachineIdentity = { machineKey: string; secret: string };

/** The slice of the shared sync listener the relay bridge needs. */
export type TunnelHostListener = {
  getPort(): number | null;
  getExpectedLoopbackNonce(): string;
  getRelayBridgeProof(): string;
  onLoopbackValidated(handler: () => void): () => void;
  /**
   * In-process bridge. When present, each relay pipe is handed straight to the
   * sync host instead of being bridged to a loopback socket on the sync port,
   * so nothing else holding 127.0.0.1:<port> can intercept relay traffic, and
   * a port move never drops a relay peer. The shared listener always provides
   * it; the loopback bridge remains only for listeners without it.
   */
  acceptRelayPipe?(ws: WebSocket, options?: { path?: string | null }): boolean;
  canAcceptRelayPipes?(): boolean;
};

type SyncTunnelClientArgs = {
  logger?: Logger;
  /** Relay is usable only while the host has a current ADE account session. */
  isAccountSignedIn?: () => boolean;
  /** Refresh-aware lease; the account token is validated upstream and never retained here. */
  getAccountLease?: () => Promise<{ userId: string; expiresAt?: string | null } | null>;
  /**
   * Calls the listener when the account signs in or out, or when the owner
   * turns ADE Relay on or off. With it, the client checks the account at once
   * on those events and polls only as a slow backstop.
   */
  subscribeEligibilityChanges?: (listener: () => void) => () => void;
  /**
   * Test seam only. Production passes none of these — bootstrap hands the
   * listener to attachHostListener instead, so the attached listener is the
   * single source of truth there. Wiring them from a per-runtime closure is
   * what caused the cached-client bug this replaced.
   */
  getSyncPort?: () => number | null;
  getExpectedLoopbackNonce?: () => string | null;
  getRelayBridgeProof?: () => string | null;
  configStore: SyncCloudRelayStore;
  /** Overrides the identity from configStore (e.g. a shared machine store). */
  machineIdentity?: () => MachineIdentity | null;
  /** Test seam; production always uses the HTTP 426 loopback probe. */
  loopbackProbe?: (port: number, expectedNonce: string) => Promise<SyncLoopbackProbeResult>;
  /** Test seam for account-session lifecycle reconciliation. */
  accountStatusPollMs?: number;
  /** Test seams; production uses the exported protocol-liveness defaults. */
  controlPingIntervalMs?: number;
  controlPongDeadlineMs?: number;
  controlJsonPingIntervalMs?: number;
  controlJsonPongDeadlineMs?: number;
  controlReadyStableMs?: number;
  /** Test seam for the post-eviction re-arm interval. */
  controlReplacedRearmMs?: number;
  /**
   * Edge-triggered product signal, emitted once per suppression episode when
   * this machine gives up on relay because another ADE process owns it. Coarse
   * counters only — never a URL, machineKey, or close reason.
   */
  captureAnalytics?: (input: {
    event: "ade_relay_suppressed";
    surface: "api";
    properties: { attempt: number; code: string };
    dedupeKey: string;
    minimumIntervalMs: number;
  }) => void;
  reconnectBackoffMs?: (attempt: number) => number;
  createWebSocket?: (
    url: string,
    options?: { headers?: Record<string, string>; maxPayload?: number },
  ) => WebSocket;
  /** Wake signals: the control socket is checked at once when this machine resumes. */
  powerSource?: Pick<MachinePowerSource, "subscribe">;
  /** Requests a directory refresh when publication-relevant Relay state changes. */
  onPublicationStateChanged?: (
    reason: "identity-rotated" | "route-state-changed",
  ) => void | Promise<void>;
};

const BACKOFF_BASE_MS = 1_000;
const BACKOFF_CAP_MS = 60_000;
/**
 * Never redial faster than this. The old schedule was full jitter from ZERO,
 * so two brains fighting over one relay slot both resampled near-zero delays
 * and evicted each other forever without either ever reaching the stability
 * window that resets `attempt`.
 */
const BACKOFF_MIN_MS = 1_000;
const ACCOUNT_STATUS_POLL_MS = 1_000;
/**
 * The account poll when sign-in, sign-out and the relay setting arrive as
 * events. The poll then only catches what has no event: a lease that a token
 * refresh lost, or an expired session.
 */
const ACCOUNT_STATUS_BACKSTOP_POLL_MS = 5_000;
/**
 * How long an eligibility event waits before the check. Turning ADE Relay off
 * (or signing out) can come in over the relay itself, and its answer must leave
 * before the control socket closes. The 1 s poll used to give it that time by
 * chance; this gives it on purpose and still closes well within a second.
 */
const ELIGIBILITY_EVENT_SETTLE_MS = 300;
export const CONTROL_PING_INTERVAL_MS = 30_000;
export const CONTROL_PONG_DEADLINE_MS = 10_000;
/**
 * Pong deadline for the ping sent the moment this machine wakes. A long sleep
 * usually kills the socket (the relay dropped it), and without this the next
 * scheduled ping finds out up to 40 s later while every remote call waits.
 */
export const CONTROL_RESUME_PONG_DEADLINE_MS = 3_000;
export const CONTROL_JSON_PING_INTERVAL_MS = 180_000;
export const CONTROL_JSON_PONG_DEADLINE_MS = 30_000;
export const CONTROL_JSON_INITIAL_PING_DELAY_MS = 1_000;
export const RELAY_CLOSE_PARTNER_CLOSED = 4000;
export const RELAY_CLOSE_HOST_UNAVAILABLE = 4501;
/**
 * The relay Durable Object keeps ONE host control socket per machineKey and
 * evicts the previous holder with this code. It therefore never means "the
 * network dropped" — it means another process registered the same machine.
 */
export const RELAY_CLOSE_CONTROL_REPLACED = 4505;
export const RELAY_CLOSE_BRIDGE_REJECTED = 4507;
export const RELAY_CLOSE_FORWARD_FAILED = 4509;
export const RELAY_CONTROL_REPLACED_MESSAGE =
  `Another ${BRAND.NAME} process owns the relay connection for this machine.`;
/** Fixed floor for post-eviction redials; jittered up, never down. */
export const CONTROL_REPLACED_RETRY_BASE_MS = 60_000;
/**
 * Evictions tolerated before the client stops dialing. The budget counts only
 * evictions that never recovered — a control socket that reaches the stability
 * window resets it — so this bounds one continuous war, not a lifetime.
 */
export const MAX_CONTROL_REPLACED_REATTEMPTS = 3;
/**
 * How long a stopped client waits before trying once more.
 *
 * Giving up permanently would be wrong: the rival process usually exits
 * (a dev brain is killed, an old app quits) and nothing else would ever redial,
 * leaving relay dead until a restart while the UI tells the user that quitting
 * the other process fixes it. Re-arming on a long timer makes that advice true
 * at a cost of three dials per interval, nowhere near the ~4s war.
 */
export const CONTROL_REPLACED_REARM_MS = 10 * 60_000;
export const RELAY_SIGN_IN_REQUIRED_MESSAGE = `Sign in to ${BRAND.NAME} to use ${BRAND.NAME} Relay.`;
/** What a computer whose owner turned ADE Relay off says instead of a failure. */
export const RELAY_TURNED_OFF_MESSAGE = `${BRAND.NAME} Relay is turned off on this computer.`;
/**
 * What a machine says once it has spent its rotation budget on relay claim
 * conflicts. It names the only safe next step: minting another identity would
 * add another phantom row to the owner's account, and the row this machine
 * already owns is the one that has to be repaired.
 */
export const RELAY_IDENTITY_ROTATION_CAPPED_MESSAGE =
  `This computer needs to be reconnected to your ${BRAND.NAME} account.`;
export const BRIDGE_VALIDATION_LEASE_MS = 2_000;
export const CONTROL_READY_STABLE_MS = 5_000;
export const RELAY_READY_VERSION = 2;
export const RELAY_SELF_PROBE_DEBOUNCE_MS = 2_000;
const MAX_UNEXPECTED_RESPONSE_BODY_BYTES = 512;

class RelayClaimError extends Error {
  logged = false;

  constructor(
    readonly status: number,
    readonly machineKey: string,
  ) {
    super(`claim failed (${status})`);
    this.name = "RelayClaimError";
  }
}

type ControlSocketState = {
  opened: boolean;
  failureReason: string | null;
};

type RelayTransportMode = "epoch" | "legacy";

type BridgeValidationIdentity = {
  key: string;
  /** Relay pipes are handed to the listener in process; no loopback hop. */
  inProcess: boolean;
  port: number | null;
  nonce: string | null;
  accountEligible: boolean;
  accountGeneration: number;
  controlGeneration: number;
};

type PendingBridgeOpen = {
  controlSocket: WebSocket;
  reject: (code: number, reason: string) => void;
};

type BridgeOpenFailureSource = "bridge-open" | "self-probe";

type RelaySelfProbeState = {
  verifiedAtMs: number | null;
  lastFailure: string | null;
  lastFailureAtMs: number | null;
  inFlight: boolean;
};

/** False when the OS lists no network interface but loopback: an outage then is this machine's. */
function hasNetworkInterface(): boolean {
  try {
    return Object.values(os.networkInterfaces()).some((entries) => entries?.some((entry) => !entry.internal));
  } catch {
    return true;
  }
}

/**
 * Exponential backoff with DECORRELATED jitter and a 1s floor, capped at 60s.
 * Exposed for tests so the reconnect schedule is verifiable without waiting on
 * real timers.
 *
 * `previousDelayMs` is the delay actually used for the last reconnect; passing
 * it widens the sampling window (`prev * 3`) instead of resampling the same
 * narrow exponential band, so two clients that collide once do not keep
 * colliding at the same moment.
 */
export function computeBackoffMs(
  attempt: number,
  random: () => number = Math.random,
  previousDelayMs = 0,
): number {
  const exponential = Math.min(BACKOFF_CAP_MS, BACKOFF_BASE_MS * 2 ** Math.max(0, attempt));
  const previous = Number.isFinite(previousDelayMs) && previousDelayMs > 0
    ? previousDelayMs
    : BACKOFF_MIN_MS;
  // `previous` is at least BACKOFF_MIN_MS, so the ceiling is always above the
  // floor and no clamp is needed here.
  const ceiling = Math.min(BACKOFF_CAP_MS, Math.max(exponential, previous * 3));
  return Math.floor(BACKOFF_MIN_MS + random() * (ceiling - BACKOFF_MIN_MS));
}

type ControlOpenMessage = {
  t: "open";
  id: string;
  epoch?: string;
  readyVersion?: typeof RELAY_READY_VERSION;
  /**
   * Pipe kind. Absent means the sync protocol — this bridge's only shape until
   * the Apple device video pipe, which is a second socket on the SAME local
   * listener at a ticketed path. The relay never interprets it; the path shape
   * is validated here, on the machine whose loopback is about to be dialed.
   */
  kind?: typeof APPLE_STREAM_PIPE_KIND;
  path?: string;
};

export const APPLE_STREAM_PIPE_KIND = "apple-stream" as const;

/**
 * The only local path a relayed pipe may name besides the root.
 *
 * Deliberately a whitelist rather than an escape: a `path` that reached the
 * local dial unvalidated would let anyone who can reach the relay aim this
 * machine's bridge at any path on its own sync listener.
 */
const APPLE_STREAM_PIPE_PATH = /^\/apple\/stream\/[A-Za-z0-9_-]{8,128}(\?token=[A-Za-z0-9_-]{8,128})?$/;

export function relayPipeLocalPath(message: { kind?: string; path?: string }): string {
  if (message.kind !== APPLE_STREAM_PIPE_KIND) return "";
  const path = typeof message.path === "string" ? message.path : "";
  return APPLE_STREAM_PIPE_PATH.test(path) ? path : "";
}

/**
 * One HTTP request for this machine's ADE MCP, carried over the
 * control socket. The relay forwards anything under `/m/<endpointKey>/`, and
 * the account address `/a/<accountKey>/` with `mount` set; the remote MCP
 * service decides what it means. See services/remoteMcp.
 */
export type ControlHttpMessage = {
  t: "http";
  rid: string;
  method: string;
  path: string;
  headers: Record<string, string>;
  body: string | null;
  /** Absent for the per-machine address. */
  mount?: { kind: "account"; key: string };
};

/** An `http` frame whose request id is usable but whose request is not; it gets a 400. */
type ControlHttpRejectedMessage = { t: "http_invalid"; rid: string };

export type ControlMessage = ControlOpenMessage | ControlHttpMessage | ControlHttpRejectedMessage | {
  t: "pong";
};

const HTTP_METHODS = new Set(["GET", "POST", "DELETE", "HEAD"]);
const MAX_HTTP_PATH_CHARS = 8_192;
const MAX_HTTP_HEADERS = 32;
const MAX_HTTP_BODY_CHARS = 1024 * 1024;
/** What the relay accepts back, with room for JSON escaping of a full body. */
const MAX_HTTP_RESPONSE_ENVELOPE_CHARS = 4 * 1024 * 1024;

function parseControlHttpMessage(parsed: Record<string, unknown>): ControlHttpMessage | ControlHttpRejectedMessage | null {
  const { rid, method, path, headers, body, mount } = parsed;
  if (typeof rid !== "string" || !/^[a-f0-9]{16,32}$/i.test(rid)) return null;
  // The relay waits on this rid; answer it rather than leave it to time out.
  const rejected: ControlHttpRejectedMessage = { t: "http_invalid", rid };
  if (typeof method !== "string" || !HTTP_METHODS.has(method)) return rejected;
  if (typeof path !== "string" || !path.startsWith("/") || path.startsWith("//") || path.length > MAX_HTTP_PATH_CHARS) return rejected;
  if (body !== null && body !== undefined && (typeof body !== "string" || body.length > MAX_HTTP_BODY_CHARS)) return rejected;
  let accountMount: { kind: "account"; key: string } | null = null;
  if (mount !== undefined && mount !== null) {
    const record = typeof mount === "object" && !Array.isArray(mount) ? mount as Record<string, unknown> : {};
    if (record.kind !== "account" || typeof record.key !== "string" || !REMOTE_MCP_KEY_PATTERN.test(record.key)) return rejected;
    accountMount = { kind: "account", key: record.key };
  }
  const cleanHeaders: Record<string, string> = {};
  if (headers && typeof headers === "object" && !Array.isArray(headers)) {
    const entries = Object.entries(headers as Record<string, unknown>);
    if (entries.length > MAX_HTTP_HEADERS) return rejected;
    for (const [key, value] of entries) {
      if (typeof value === "string" && value.length <= 8_192) cleanHeaders[key.toLowerCase()] = value;
    }
  }
  return {
    t: "http",
    rid,
    method,
    path,
    headers: cleanHeaders,
    body: typeof body === "string" ? body : null,
    ...(accountMount ? { mount: accountMount } : {}),
  };
}

/** The slice of the remote MCP service the relay connection drives. */
export type TunnelRemoteMcpHost = {
  isEnabled(): boolean;
  /**
   * The ADE account's ADE MCP secret while this machine serves the account
   * address, else null. Sent in `mcp_state.account`; the relay derives the
   * account key from it.
   */
  accountSecret(): string | null;
  onEnabledChange(listener: (enabled: boolean) => void): () => void;
  handleHttp(request: RemoteMcpHttpRequest): Promise<RemoteMcpHttpResponse>;
  /** The control socket opened or closed, so the host can note it without polling. */
  relayConnectionChanged?(): void;
};

/** Parses a host control frame; returns null for anything unrecognized. */
export function parseControlMessage(raw: string): ControlMessage | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object") return null;
  const t = (parsed as { t?: unknown }).t;
  if (t === "open") {
    const id = (parsed as { id?: unknown }).id;
    const epoch = (parsed as { epoch?: unknown }).epoch;
    const readyVersion = (parsed as { readyVersion?: unknown }).readyVersion;
    if (typeof id !== "string" || !/^[a-f0-9]{8,32}$/i.test(id)) return null;
    if (epoch == null && readyVersion == null) return { t: "open", id };
    if (
      typeof epoch !== "string"
      || !/^[a-f0-9]{32}$/i.test(epoch)
      || (readyVersion != null && readyVersion !== RELAY_READY_VERSION)
    ) return null;
    const kind = (parsed as { kind?: unknown }).kind;
    const path = (parsed as { path?: unknown }).path;
    return {
      t: "open",
      id,
      epoch,
      ...(readyVersion === RELAY_READY_VERSION ? { readyVersion } : {}),
      ...(kind === APPLE_STREAM_PIPE_KIND && typeof path === "string"
        ? { kind: APPLE_STREAM_PIPE_KIND, path }
        : {}),
    };
  }
  if (t === "pong") return { t: "pong" };
  if (t === "http") return parseControlHttpMessage(parsed as Record<string, unknown>);
  return null;
}

function nowSeconds(): string {
  return String(Math.floor(Date.now() / 1000));
}

function hostSignatureBase(
  machineKey: string,
  timestamp: string,
  mode: RelayTransportMode,
  epoch: string,
): string {
  if (mode === "legacy") return buildHostSignatureBase(machineKey, timestamp);
  return buildHostSignatureBase(machineKey, epoch, timestamp);
}

function pipeSignatureBase(
  machineKey: string,
  connectionId: string,
  timestamp: string,
  epoch: string | undefined,
): string {
  if (!epoch) return buildPipeSignatureBase(machineKey, connectionId, timestamp);
  return buildPipeSignatureBase(machineKey, connectionId, epoch, timestamp);
}

const MAX_CLOSE_REASON_BYTES = 123;

function applicationCloseCode(code: unknown, fallback = RELAY_CLOSE_PARTNER_CLOSED): number {
  return typeof code === "number" && Number.isInteger(code) && code >= 4000 && code <= 4999
    ? code
    : fallback;
}

function sanitizedCloseReason(reason: unknown, fallback: string): string {
  const raw = typeof reason === "string" ? reason : Buffer.isBuffer(reason) ? reason.toString("utf8") : "";
  const clean = raw.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim() || fallback;
  const encoded = Buffer.from(clean, "utf8");
  if (encoded.byteLength <= MAX_CLOSE_REASON_BYTES) return clean;
  return encoded.subarray(0, MAX_CLOSE_REASON_BYTES).toString("utf8").replace(/\uFFFD$/, "").trimEnd();
}

/**
 * Brain-side tunnel client. While the sync host and account lease are valid,
 * keeps a signed control WebSocket open to the relay; for each `{t:"open", id}`
 * it opens a dedicated pipe socket to the relay and a local socket to the sync
 * server, then pipes bytes 1:1. The sync protocol passes through untouched.
 * The control socket reconnects with jittered exponential backoff.
 */
export function createSyncTunnelClientService(args: SyncTunnelClientArgs): SyncTunnelClientService {
  const log = args.logger ?? {};
  let control: WebSocket | null = null;
  let stopControlLiveness: (() => void) | null = null;
  let stopControlJsonKeepalive: (() => void) | null = null;
  /** Pings the open control socket now with a given deadline; null while none is open. */
  let probeControl: ((deadlineMs: number) => void) | null = null;
  let unsubscribePower: (() => void) | null = null;
  let controlReadyTimer: NodeJS.Timeout | null = null;
  let reconnectTimer: NodeJS.Timeout | null = null;
  let accountStatusTimer: NodeJS.Timeout | null = null;
  let connectingControl = false;
  let accountLeaseCheckInFlight: Promise<void> | null = null;
  /** An eligibility event came while a lease check ran: check again after it. */
  let accountLeaseRecheckQueued = false;
  let eligibilityEventTimer: NodeJS.Timeout | null = null;
  let unsubscribeEligibility: (() => void) | null = null;
  let accountLeaseUserId: string | null = args.getAccountLease ? null : "legacy";
  let accountEligible: boolean | null = null;
  let attempt = 0;
  let lastBackoffDelayMs = 0;
  // Relay eviction bookkeeping (close code 4505). Kept separate from `attempt`
  // because an eviction is a machine-local ownership conflict, not a network
  // failure, and must not be retried on the network schedule.
  let controlReplacedAttempts = 0;
  let controlReplacedStopped = false;
  let controlSuppressedReason: string | null = null;
  let controlReplacedRearmTimer: NodeJS.Timeout | null = null;
  // Identifies one continuous suppression episode, so the analytics dedupe key
  // collapses every eviction in a single war into one accepted event while a
  // genuinely new episode (after a recovery) still reports.
  let controlSuppressionEpisodeId = 0;
  let controlFailingSinceMs: number | null = null;
  const relayOutage = createRelayOutageReporter({
    isNetworkUp: hasNetworkInterface,
    machineKey: () => {
      try {
        return identity().machineKey || null;
      } catch {
        return null;
      }
    },
    isCloudComputer: () => isAdeCloudComputer(),
    report: (report) => {
      log.info?.("sync_tunnel.outage_reported", { ...report });
      captureProblem(`${BRAND.NAME} Relay stayed unreachable for 5 minutes`, {
        level: "warning",
        fingerprint: ["sync_tunnel.relay_outage"],
        tags: {
          "relay.close_code": report.closeCode ?? "none",
          "relay.failure": report.failureKind,
          "relay.host": report.relayHost,
        },
        extra: {
          ...report,
          appVersion: typeof __ADE_VERSION__ === "string" ? __ADE_VERSION__ : null,
          platform: process.platform,
        },
      });
    },
  });
  let started = false;
  let stopped = false;
  /** Paused for a DAEX Cloud computer's sleep (`pauseForSleep`): no dial until it resumes. */
  let pausedForSleep: string | null = null;
  let connected = false;
  let hostListener: TunnelHostListener | null = null;
  let detachHostListener: (() => void) | null = null;
  let remoteMcp: TunnelRemoteMcpHost | null = null;
  let detachRemoteMcp: (() => void) | null = null;
  let lastError: string | null = null;
  let lastControlError: string | null = null;
  let bridgeOpenFailure: {
    key: string;
    reason: string;
    source: BridgeOpenFailureSource;
  } | null = null;
  let validatedPort: number | null = null;
  let validatedLoopbackNonce: string | null = null;
  let lastFailureAt: string | null = null;
  let lastControlOpenAt: string | null = null;
  let lastBridgeValidationAt: string | null = null;
  let validatedAtMs = 0;
  let validatedBridgeKey: string | null = null;
  let bridgeValidationInFlight: {
    key: string;
    promise: Promise<boolean>;
  } | null = null;
  let claimedIdentity: { relayOrigin: string; machineKey: string } | null = null;
  let accountLeaseExpiresAtMs: number | null = null;
  let consecutiveAccountLeaseFailures = 0;
  /**
   * Latched once the persisted rotation budget refuses another mint. Cleared by
   * the next successful claim, so a machine that gets repaired stops saying it
   * needs repairing without a restart.
   */
  let identityRotationCapped = false;
  let identityRotationPendingPublish = false;
  let accountGeneration = 0;
  let controlGeneration = 0;
  let transportMode: RelayTransportMode = "epoch";
  let transportNegotiationKey: string | null = null;
  let epochFallbackUsed = false;
  let epochControlEstablished = false;
  let controlOpenedAtMs: number | null = null;
  let selfProbeBridgeKey: string | null = null;
  let selfProbeRoundTripMs: number | null = null;
  let selfProbe: RelaySelfProbeState = {
    verifiedAtMs: null,
    lastFailure: null,
    lastFailureAtMs: null,
    inFlight: false,
  };
  let selfProbeDebounceTimer: NodeJS.Timeout | null = null;
  let selfProbeScheduled: {
    key: string;
    promise: Promise<RelaySelfProbeResult>;
    resolve: (result: RelaySelfProbeResult) => void;
  } | null = null;
  let selfProbeInFlight: {
    key: string;
    promise: Promise<RelaySelfProbeResult>;
  } | null = null;
  let selfProbeSocket: WebSocket | null = null;
  const tunnels = new Set<Tunnel>();
  // A handed-over relay pipe belongs to the sync host, which detaches every
  // close/error listener from a peer socket when it hands peers to the next
  // project host; the tunnel's own close handler can go with them. Count and
  // keep only pipes that are still open, whatever their listeners.
  const pruneClosedTunnels = (): number => {
    for (const tunnel of tunnels) {
      if (tunnel.local == null && tunnel.ready && tunnel.pipe.readyState === WebSocket.CLOSED) {
        tunnels.delete(tunnel);
      }
    }
    return tunnels.size;
  };
  const pendingBridgeOpens = new Set<PendingBridgeOpen>();
  const controlSocketStates = new WeakMap<WebSocket, ControlSocketState>();
  const loopbackProbe = args.loopbackProbe ?? probeAdeLoopbackListener;
  let requestSelfProbe: (
    key: string,
    options?: { debounce?: boolean },
  ) => Promise<RelaySelfProbeResult>;

  const recordFailure = (reason: string): void => {
    lastError = reason;
    lastFailureAt = new Date().toISOString();
    // First failure of an uninterrupted outage. `lastFailureAt` restamps on
    // every retry, so it can never answer "how long has relay been down" —
    // which is exactly what the desktop banner needs to stay quiet through
    // ordinary reconnects.
    if (!connected) controlFailingSinceMs ??= Date.now();
  };

  const requestPublicationStatePublish = (
    reason: "identity-rotated" | "route-state-changed",
  ): void => {
    const failureEvent = reason === "identity-rotated"
      ? "sync_tunnel.identity_republish_failed"
      : "sync_tunnel.route_state_republish_failed";
    void Promise.resolve()
      .then(() => args.onPublicationStateChanged?.(reason))
      .catch((error) => {
        log.warn?.(failureEvent, {
          error: error instanceof Error ? error.message : String(error),
        });
      });
  };

  const clearScheduledSelfProbe = (reason: string): void => {
    if (selfProbeDebounceTimer) {
      clearTimeout(selfProbeDebounceTimer);
      selfProbeDebounceTimer = null;
    }
    const scheduled = selfProbeScheduled;
    selfProbeScheduled = null;
    scheduled?.resolve({ ok: false, reason });
  };

  const resetSelfProbeForControlGeneration = (): void => {
    clearScheduledSelfProbe("Relay bridge identity changed before self-probe.");
    const probeSocket = selfProbeSocket;
    selfProbeSocket = null;
    if (probeSocket) {
      try {
        probeSocket.terminate();
      } catch {
        // already closed
      }
    }
    selfProbeBridgeKey = null;
    selfProbeRoundTripMs = null;
    selfProbe = {
      verifiedAtMs: null,
      // A failed relay verdict remains authoritative until a later generation
      // proves the route healthy; otherwise reconnect would look like benign
      // startup and the directory could retain the stale endpoint.
      lastFailure: selfProbe.lastFailure,
      lastFailureAtMs: selfProbe.lastFailureAtMs,
      inFlight: false,
    };
  };

  const clearBridgeOpenFailure = (
    expectedKey?: string,
    expectedSource?: BridgeOpenFailureSource,
  ): boolean => {
    if (!bridgeOpenFailure) return false;
    if (expectedKey && bridgeOpenFailure.key !== expectedKey) return false;
    if (expectedSource && bridgeOpenFailure.source !== expectedSource) return false;
    const previousFailure = bridgeOpenFailure;
    bridgeOpenFailure = null;
    if (lastError === previousFailure.reason) lastError = null;
    requestPublicationStatePublish("route-state-changed");
    if (
      previousFailure.source === "bridge-open"
      && validatedBridgeKey === previousFailure.key
      && control?.readyState === WebSocket.OPEN
    ) {
      void requestSelfProbe(previousFailure.key);
    }
    return true;
  };

  const clearBridgeValidation = (): void => {
    validatedPort = null;
    validatedLoopbackNonce = null;
    validatedAtMs = 0;
    validatedBridgeKey = null;
  };

  const clearControlReadyTimer = (): void => {
    if (!controlReadyTimer) return;
    clearTimeout(controlReadyTimer);
    controlReadyTimer = null;
  };

  const advanceControlGeneration = (): void => {
    controlGeneration += 1;
    clearControlReadyTimer();
    clearBridgeValidation();
    bridgeOpenFailure = null;
    resetSelfProbeForControlGeneration();
  };

  /** `closeCode`: the control socket's close code when a close is the failure; null for a dial that failed. */
  const recordControlFailure = (reason: string, closeCode: number | null = null): void => {
    lastControlError = reason;
    recordFailure(reason);
    if (connected) return;
    if (wantsRelay()) {
      relayOutage.noteDown({ closeCode, failure: reason, relayUrl: relayHttpUrl() });
    } else {
      relayOutage.pause();
    }
  };

  /** Whether a closed control socket is an outage, not a choice (asleep, off, signed out, evicted, stopping). */
  const wantsRelay = (): boolean =>
    started
    && !stopped
    && pausedForSleep == null
    && !controlReplacedStopped
    && controlSuppressedReason == null
    && accountSignedIn();

  const publishRotatedIdentityIfReady = (): void => {
    if (!identityRotationPendingPublish || !connected) return;
    identityRotationPendingPublish = false;
    requestPublicationStatePublish("identity-rotated");
  };

  const identity = (): MachineIdentity => {
    const override = args.machineIdentity?.();
    return override ?? args.configStore.getMachineIdentity();
  };

  const relayHttpUrl = (): string => args.configStore.getRelayUrl() || defaultRelayUrl();
  const createWebSocket = args.createWebSocket
    ?? ((url: string, options?: { headers?: Record<string, string>; maxPayload?: number }) => new WebSocket(url, options));
  // The owner's setting for this computer, read from the identity store's
  // sibling file. Off closes the control socket and every tunnel within a
  // second (on the setting's event, or else within one lease poll), and keeps
  // them closed. An unreadable setting reads as on.
  const relayTurnedOff = (): boolean => {
    try {
      return args.configStore.isRelayEnabled() === false;
    } catch {
      return false;
    }
  };
  const ineligibleMessage = (): string =>
    relayTurnedOff() ? RELAY_TURNED_OFF_MESSAGE : RELAY_SIGN_IN_REQUIRED_MESSAGE;
  const computeAccountEligibility = (): boolean =>
    !relayTurnedOff()
    && (args.isAccountSignedIn?.() ?? true)
    && (!args.getAccountLease || accountLeaseUserId != null);
  const accountSignedIn = (): boolean => {
    if (accountEligible !== true) return false;
    if (relayTurnedOff()) return false;
    try {
      return args.isAccountSignedIn?.() ?? true;
    } catch {
      return false;
    }
  };

  // An attached listener wins. Production never supplies the arg accessors, so
  // there the listener is the only source — which is the point: the client is
  // cached one-per-machine, and a closure captured by the first runtime to
  // bootstrap outlived it and silently answered null forever.
  const syncPort = (): number | null =>
    hostListener ? hostListener.getPort() : args.getSyncPort?.() ?? null;
  const expectedLoopbackNonce = (): string | null =>
    hostListener
      ? hostListener.getExpectedLoopbackNonce()
      : args.getExpectedLoopbackNonce?.() ?? null;
  const relayBridgeProofValue = (): string | null =>
    hostListener ? hostListener.getRelayBridgeProof() : args.getRelayBridgeProof?.() ?? null;

  const inProcessListener = (): TunnelHostListener | null =>
    hostListener && typeof hostListener.acceptRelayPipe === "function" ? hostListener : null;

  const bridgeValidationIdentity = (): BridgeValidationIdentity => {
    const eligible = accountSignedIn();
    const port = syncPort();
    const nonce = expectedLoopbackNonce();
    const inProcess = inProcessListener() != null;
    return {
      // An in-process bridge does not depend on the port, so a port move
      // (off a shadowed port, or back to 8787) keeps the bridge, its relay
      // peers and the end-to-end verdict. The listener's identity still
      // counts: a replaced listener is a new bridge.
      key: JSON.stringify([
        inProcess ? "in-process" : port,
        nonce,
        eligible,
        accountLeaseUserId,
        accountGeneration,
        controlGeneration,
      ]),
      inProcess,
      port,
      nonce,
      accountEligible: eligible,
      accountGeneration,
      controlGeneration,
    };
  };

  const bridgeIdentityIsCurrent = (expected: BridgeValidationIdentity): boolean =>
    bridgeValidationIdentity().key === expected.key;

  const clearReconnect = (): void => {
    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
  };

  const scheduleReconnect = (options: { delayMs?: number } = {}): void => {
    if (
      stopped
      || pausedForSleep != null
      || controlReplacedStopped
      || reconnectTimer
      || control
      || connectingControl
      || !accountSignedIn()
    ) return;
    // `reconnectBackoffMs` is the test seam for every reconnect delay,
    // including the post-eviction one, so it stays outermost.
    const computedDelay = args.reconnectBackoffMs?.(attempt)
      ?? options.delayMs
      ?? computeBackoffMs(attempt, Math.random, lastBackoffDelayMs);
    const delay = Number.isFinite(computedDelay)
      ? Math.max(0, Math.floor(computedDelay))
      : BACKOFF_CAP_MS;
    attempt += 1;
    lastBackoffDelayMs = delay;
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      void connectControl();
    }, delay);
    reconnectTimer.unref?.();
  };

  /**
   * Forget the eviction regime. One definition, used by every reset site, so
   * the "which subset does this one clear" divergence cannot creep back in.
   */
  const resetControlEvictionState = (): void => {
    // Recovery is as invisible as the failure was, so it publishes too. Sits
    // here rather than in clearControlSuppression so the markStable path — a
    // war that healed on its own — notifies as well.
    const wasSuppressed = controlSuppressedReason != null || controlReplacedStopped;
    if (controlReplacedAttempts > 0) controlSuppressionEpisodeId += 1;
    controlReplacedAttempts = 0;
    controlReplacedStopped = false;
    controlSuppressedReason = null;
    if (controlReplacedRearmTimer) {
      clearTimeout(controlReplacedRearmTimer);
      controlReplacedRearmTimer = null;
    }
    if (lastError === RELAY_CONTROL_REPLACED_MESSAGE) lastError = null;
    if (wasSuppressed && !stopped) requestPublicationStatePublish("route-state-changed");
  };

  /**
   * Handle a relay eviction. Another ADE process on this machine registered the
   * same machineKey, so redialing immediately just evicts it right back — the
   * exact loop that made relay permanently unusable while two brains ran. Back
   * off hard, give up after a few tries, and say why in the status.
   */
  const noteControlReplaced = (): void => {
    controlReplacedAttempts += 1;
    const wasSuppressed = controlSuppressedReason != null;
    controlSuppressedReason = RELAY_CONTROL_REPLACED_MESSAGE;
    // Route state just changed in a way the UI must see. Without this the
    // desktop banner stays hidden on an idle machine until some unrelated sync
    // activity happens to emit a status snapshot — which is precisely the
    // silence this whole change exists to end.
    if (!wasSuppressed) requestPublicationStatePublish("route-state-changed");
    // Keep the raw `Relay control closed (4505): …` in lastControlError as the
    // protocol-level diagnostic; lastError carries the actionable sentence.
    recordFailure(RELAY_CONTROL_REPLACED_MESSAGE);
    if (controlReplacedAttempts > MAX_CONTROL_REPLACED_REATTEMPTS) {
      controlReplacedStopped = true;
      clearReconnect();
      log.warn?.("sync_tunnel.control_replaced_stopped", {
        attempts: controlReplacedAttempts,
        reason: RELAY_CONTROL_REPLACED_MESSAGE,
        rearmInMs: args.controlReplacedRearmMs ?? CONTROL_REPLACED_REARM_MS,
      });
      // One event per episode, not per eviction: this is the coarse product
      // fact "a machine lost relay to a rival ADE process", which is the only
      // way to see in the field whether multi-brain hygiene actually holds.
      try {
        args.captureAnalytics?.({
          event: "ade_relay_suppressed",
          surface: "api",
          properties: { attempt: controlReplacedAttempts, code: "control_replaced" },
          dedupeKey: `relay-suppressed:${controlSuppressionEpisodeId}`,
          minimumIntervalMs: 24 * 60 * 60 * 1_000,
        });
      } catch {
        // Analytics must never affect relay behavior.
      }
      controlReplacedRearmTimer ??= (() => {
        const timer = setTimeout(() => {
          controlReplacedRearmTimer = null;
          clearControlSuppression();
        }, args.controlReplacedRearmMs ?? CONTROL_REPLACED_REARM_MS);
        timer.unref?.();
        return timer;
      })();
      return;
    }
    // Fixed 60s floor, jittered upward only, so two evicting processes cannot
    // land on the same retry instant.
    const delayMs = CONTROL_REPLACED_RETRY_BASE_MS
      + Math.floor(Math.random() * CONTROL_REPLACED_RETRY_BASE_MS);
    log.warn?.("sync_tunnel.control_replaced", {
      attempt: controlReplacedAttempts,
      retryInMs: delayMs,
    });
    scheduleReconnect({ delayMs });
  };

  /**
   * Re-arm after suppression. Called when this process (re)acquires the sync
   * host lease — at that point it is the legitimate owner and the rival, if
   * any, has been gated out.
   */
  const clearControlSuppression = (): void => {
    if (controlReplacedAttempts === 0 && !controlSuppressedReason && !controlReplacedStopped) return;
    const wasStopped = controlReplacedStopped;
    resetControlEvictionState();
    attempt = 0;
    lastBackoffDelayMs = 0;
    log.info?.("sync_tunnel.control_suppression_cleared", { wasStopped });
    if (!stopped && started && !control && !connectingControl) {
      clearReconnect();
      void connectControl();
    }
  };

  const claimOnce = async (id: MachineIdentity): Promise<void> => {
    const relayOrigin = relayHttpUrl().replace(/\/+$/, "");
    if (
      claimedIdentity?.relayOrigin === relayOrigin
      && claimedIdentity.machineKey === id.machineKey
    ) return;
    const url = `${relayOrigin}/machines/${id.machineKey}/claim`;
    const response = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ secret: id.secret }),
      signal: AbortSignal.timeout(CONNECT_DEADLINE_MS),
    });
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      throw new RelayClaimError(response.status, id.machineKey);
    }
    await response.body?.cancel().catch(() => {});
    claimedIdentity = { relayOrigin, machineKey: id.machineKey };
    // The relay accepted this identity, so whatever conflict spent the budget
    // is over. Reported through the status the desktop reads, not just cleared.
    if (identityRotationCapped) {
      identityRotationCapped = false;
      if (lastError === RELAY_IDENTITY_ROTATION_CAPPED_MESSAGE) lastError = null;
      requestPublicationStatePublish("route-state-changed");
    }
    log.info?.("sync_tunnel.claimed", {
      machineKey: id.machineKey,
      status: response.status,
    });
  };

  const claimWithConflictRecovery = async (initialIdentity: MachineIdentity): Promise<MachineIdentity> => {
    try {
      await claimOnce(initialIdentity);
      return initialIdentity;
    } catch (error) {
      if (
        !(error instanceof RelayClaimError)
        || error.status !== 409
        || args.machineIdentity
      ) {
        throw error;
      }

      error.logged = true;
      log.warn?.("sync_tunnel.claim_failed", {
        error: error.message,
        machineKey: error.machineKey,
        status: error.status,
        identityRotation: "starting",
      });
      // The budget lives in the identity file, so a restart cannot forgive a
      // rotation. Exhausting it is a product state, not a retry: every extra
      // mint is another machine row the owner never asked for.
      const rotation = args.configStore.rotateMachineIdentity(initialIdentity.machineKey);
      if (!rotation.rotated) {
        if (rotation.budgetExhausted && !identityRotationCapped) {
          identityRotationCapped = true;
          log.warn?.("sync_tunnel.identity_rotation_capped", {
            machineKey: initialIdentity.machineKey,
            rotationsInWindow: rotation.rotationsInWindow,
            reason: RELAY_IDENTITY_ROTATION_CAPPED_MESSAGE,
          });
          requestPublicationStatePublish("route-state-changed");
        }
        throw error;
      }
      identityRotationPendingPublish = true;
      log.info?.("sync_tunnel.identity_rotated", {
        previousMachineKey: initialIdentity.machineKey,
        machineKey: rotation.config.machineKey,
        triggerStatus: 409,
        rotationsInWindow: rotation.rotationsInWindow,
      });
      const rotated: MachineIdentity = {
        machineKey: rotation.config.machineKey,
        secret: rotation.config.secret,
      };
      await claimOnce(rotated);
      return rotated;
    }
  };

  const connectControl = async (): Promise<void> => {
    if (stopped || pausedForSleep != null || control || connectingControl || reconnectTimer) return;
    // Suppression has to hold at the dial itself, not just in the reconnect
    // scheduler: the account-lease poll and its events call this directly,
    // which would redial straight back into the eviction war.
    if (controlReplacedStopped) return;
    if (!accountSignedIn()) {
      lastError = ineligibleMessage();
      return;
    }
    connectingControl = true;
    let reconnectAfterAttempt = false;
    try {
      let id = identity();
      try {
        id = await claimWithConflictRecovery(id);
      } catch (error) {
        const rawReason = error instanceof Error ? error.message : String(error);
        // A capped machine reports the action its owner can take, not the
        // status code that produced it — `claim failed (409)` tells nobody that
        // this computer has to be reconnected to the account.
        const reason = identityRotationCapped
          && error instanceof RelayClaimError
          && error.status === 409
          ? RELAY_IDENTITY_ROTATION_CAPPED_MESSAGE
          : rawReason;
        recordFailure(reason);
        if (!(error instanceof RelayClaimError) || !error.logged) {
          log.warn?.("sync_tunnel.claim_failed", {
            error: rawReason,
            machineKey: error instanceof RelayClaimError ? error.machineKey : id.machineKey,
            status: error instanceof RelayClaimError ? error.status : null,
          });
        }
        reconnectAfterAttempt = true;
        return;
      }
      // Paused for the idle sleep while the claim was out: no socket until the freeze lifts.
      if (stopped || pausedForSleep != null || !accountSignedIn() || control) return;

      const negotiationKey = `${relayHttpUrl().replace(/\/+$/, "")}:${id.machineKey}`;
      if (transportNegotiationKey !== negotiationKey) {
        transportNegotiationKey = negotiationKey;
        transportMode = "epoch";
        epochFallbackUsed = false;
        epochControlEstablished = false;
      }
      const socketTransportMode = transportMode;
      const controlEpoch = randomBytes(16).toString("hex");
      const ts = nowSeconds();
      const sig = signRelayHmacHex(
        id.secret,
        hostSignatureBase(id.machineKey, ts, socketTransportMode, controlEpoch),
      );
      const wsBase = httpToWsUrl(relayHttpUrl());
      const url = socketTransportMode === "epoch"
        ? `${wsBase}/host/${id.machineKey}?epoch=${controlEpoch}&ts=${ts}&sig=${sig}`
        : `${wsBase}/host/${id.machineKey}?ts=${ts}&sig=${sig}`;
      let socket: WebSocket;
      try {
        socket = createWebSocket(url);
      } catch (error) {
        if (socketTransportMode === "legacy" && epochFallbackUsed) transportMode = "epoch";
        const reason = error instanceof Error ? error.message : String(error);
        recordControlFailure(reason);
        log.warn?.("sync_tunnel.control_error", { error: reason });
        reconnectAfterAttempt = true;
        return;
      }
      const socketState: ControlSocketState = { opened: false, failureReason: null };
      controlSocketStates.set(socket, socketState);
      advanceControlGeneration();
      const socketControlGeneration = controlGeneration;
      control = socket;
      let socketLivenessStop: (() => void) | null = null;
      let socketJsonKeepaliveStop: (() => void) | null = null;
      let socketProbe: ((deadlineMs: number) => void) | null = null;
      let acceptJsonPong: (() => void) | null = null;
      const activateLegacyFallback = (reason: string): boolean => {
        if (
          socketTransportMode !== "epoch"
          || socketState.opened
          || epochControlEstablished
          || epochFallbackUsed
          || transportNegotiationKey !== negotiationKey
        ) return false;
        epochFallbackUsed = true;
        transportMode = "legacy";
        reconnectAfterAttempt = true;
        log.info?.("sync_tunnel.transport_fallback", {
          machineKey: id.machineKey,
          from: "epoch",
          to: "legacy",
          reason,
        });
        return true;
      };
      armOpenDeadline(socket, () => {
        if (control !== socket) return;
        const reason = "relay control socket connect timed out";
        socketState.failureReason = reason;
        recordControlFailure(reason);
      });

      socket.on("open", () => {
        if (stopped || pausedForSleep != null || !accountSignedIn() || control !== socket) {
          try {
            socket.close(1000, "account lease unavailable");
          } catch {
            // already closing
          }
          return;
        }
        socketState.opened = true;
        if (socketTransportMode === "epoch") epochControlEstablished = true;
        clearReconnect();
        connected = true;
        lastError = null;
        controlFailingSinceMs = null;
        relayOutage.noteUp();
        controlOpenedAtMs = Date.now();
        lastControlOpenAt = new Date().toISOString();
        // A new control socket starts "off" at the relay; say what is true.
        sendRemoteMcpState(socket);
        notifyRemoteMcpConnection();
        const liveness = armControlLiveness(
          socket,
          () => {
            if (control !== socket) return;
            recordControlFailure("relay control socket missed pong");
            log.warn?.("sync_tunnel.control_pong_timeout");
            try {
              socket.terminate();
            } catch {
              // already dead
            }
          },
          args.controlPingIntervalMs ?? CONTROL_PING_INTERVAL_MS,
          args.controlPongDeadlineMs ?? CONTROL_PONG_DEADLINE_MS,
        );
        socketLivenessStop = liveness.stop;
        stopControlLiveness = socketLivenessStop;
        const jsonKeepalive = armControlJsonKeepalive(
          socket,
          () => {
            if (control !== socket) return;
            const reason = "relay control unreachable at relay (zombie socket)";
            socketState.failureReason = reason;
            recordControlFailure(reason);
            const currentBridgeKey = bridgeValidationIdentity().key;
            const verificationStateChanged = selfProbe.lastFailure !== reason
              || selfProbe.verifiedAtMs != null
              || selfProbeBridgeKey !== currentBridgeKey;
            selfProbeBridgeKey = currentBridgeKey;
            selfProbeRoundTripMs = null;
            selfProbe = {
              verifiedAtMs: null,
              lastFailure: reason,
              lastFailureAtMs: Date.now(),
              inFlight: false,
            };
            if (verificationStateChanged) {
              requestPublicationStatePublish("route-state-changed");
            }
            const { machineKey } = identity();
            log.warn?.("sync_tunnel.zombie_control_detected", {
              machineKey,
              controlAgeMs: controlOpenedAtMs == null
                ? null
                : Math.max(0, Date.now() - controlOpenedAtMs),
              transportMode: socketTransportMode,
              source: "json-ping",
            });
            // Product analytics accepts only centrally allowlisted events and
            // is intentionally not widened from this service layer; this
            // incident remains available through the structured lifecycle log.
            try {
              socket.terminate();
            } catch {
              // already dead
            }
          },
          args.controlJsonPingIntervalMs ?? CONTROL_JSON_PING_INTERVAL_MS,
          args.controlJsonPongDeadlineMs ?? CONTROL_JSON_PONG_DEADLINE_MS,
        );
        socketJsonKeepaliveStop = jsonKeepalive.stop;
        acceptJsonPong = jsonKeepalive.acceptPong;
        stopControlJsonKeepalive = socketJsonKeepaliveStop;
        socketProbe = (deadlineMs: number) => {
          liveness.probe(deadlineMs);
          jsonKeepalive.probe(deadlineMs);
        };
        probeControl = socketProbe;
        log.info?.("sync_tunnel.control_open", {
          machineKey: id.machineKey,
          openedAt: lastControlOpenAt,
          transportMode: socketTransportMode,
        });
        void validateCurrentBridge().then((validated) => {
          if (
            !validated
            || control !== socket
            || controlGeneration !== socketControlGeneration
            || stopped
            || !accountSignedIn()
          ) return;
          publishRotatedIdentityIfReady();
          const readyIdentity = bridgeValidationIdentity();
          if (validatedBridgeKey !== readyIdentity.key) return;
          void requestSelfProbe(readyIdentity.key);
          clearControlReadyTimer();
          const markStable = (): void => {
            controlReadyTimer = null;
            if (
              control !== socket
              || controlGeneration !== socketControlGeneration
              || stopped
              || !accountSignedIn()
              || validatedBridgeKey !== bridgeValidationIdentity().key
            ) return;
            attempt = 0;
            // Decorrelated jitter samples from the PREVIOUS delay, so leaving
            // this at a 60s cap would make the first drop after a healthy
            // session wait up to a minute instead of a second.
            lastBackoffDelayMs = 0;
            lastControlError = null;
            // A control socket that survived the stability window proves the
            // eviction war is over. Without this the budget only ever counted
            // up, so four self-healed evictions over a long-running brain would
            // stop relay for good — and `ade doctor` would keep reporting a
            // healthy relay as owned by another process, forever.
            resetControlEvictionState();
            log.info?.("sync_tunnel.control_ready", {
              machineKey: id.machineKey,
              controlEpoch: socketTransportMode === "epoch" ? controlEpoch : null,
              transportMode: socketTransportMode,
            });
          };
          const stableMs = args.controlReadyStableMs ?? CONTROL_READY_STABLE_MS;
          if (stableMs <= 0) {
            markStable();
            return;
          }
          controlReadyTimer = setTimeout(markStable, stableMs);
          controlReadyTimer.unref?.();
        });
      });
      socket.on("message", (raw: RawData) => {
        if (control !== socket) return;
        const message = parseControlMessage(rawToText(raw));
        if (message?.t === "pong") {
          acceptJsonPong?.();
          return;
        }
        if (message?.t === "http" || message?.t === "http_invalid") {
          void answerRemoteMcpHttp(socket, message);
          return;
        }
        if (message?.t !== "open") return;
        if (socketTransportMode === "epoch" && message.epoch !== controlEpoch) {
          sendControlReject(
            socket,
            message.id,
            message.epoch,
            RELAY_CLOSE_BRIDGE_REJECTED,
            "stale control epoch",
          );
          return;
        }
        if (socketTransportMode === "legacy" && message.epoch != null) {
          sendControlReject(
            socket,
            message.id,
            message.epoch,
            RELAY_CLOSE_BRIDGE_REJECTED,
            "unexpected control epoch",
          );
          return;
        }
        void openTunnel(id, message, socket);
      });
      socket.on("unexpected-response", (request, response) => {
        captureUnexpectedResponseBody(response, (body) => {
          if (control !== socket) {
            try {
              request.destroy();
              socket.terminate();
            } catch {
              // superseded socket is already closed
            }
            return;
          }
          const status = response.statusCode ?? 0;
          const reason = `Relay control upgrade failed with HTTP ${status}${body ? `: ${body}` : "."}`;
          if ([400, 401, 404, 426].includes(status)) {
            activateLegacyFallback(`control registration rejected with HTTP ${status}`);
          }
          socketState.failureReason = reason;
          recordControlFailure(reason);
          log.warn?.("sync_tunnel.control_error", {
            error: reason,
            status,
            body,
            opened: socketState.opened,
          });
          try {
            request.destroy();
          } catch {
            // request already closed
          }
          try {
            socket.terminate();
          } catch {
            // socket already closed
          }
        });
      });
      socket.on("error", (error: Error) => {
        if (control !== socket) return;
        const reason = socketState.failureReason ?? error.message;
        if (!socketState.failureReason) {
          socketState.failureReason = reason;
          recordControlFailure(reason);
        }
        log.warn?.("sync_tunnel.control_error", {
          error: reason,
          wsError: error.message,
          opened: socketState.opened,
        });
      });
      socket.on("close", (code: number, rawReason: Buffer) => {
        socketLivenessStop?.();
        if (stopControlLiveness === socketLivenessStop) stopControlLiveness = null;
        if (probeControl === socketProbe) probeControl = null;
        socketJsonKeepaliveStop?.();
        if (stopControlJsonKeepalive === socketJsonKeepaliveStop) {
          stopControlJsonKeepalive = null;
        }
        acceptJsonPong = null;
        const reason = rawReason.toString("utf8").trim();
        const wasCurrent = control === socket;
        log.info?.("sync_tunnel.control_close", {
          code,
          reason,
          opened: socketState.opened,
          machineKey: id.machineKey,
        });
        if (!wasCurrent) return;

        connected = false;
        controlOpenedAtMs = null;
        control = null;
        advanceControlGeneration();
        notifyRemoteMcpConnection();
        for (const pendingOpen of [...pendingBridgeOpens]) {
          if (pendingOpen.controlSocket === socket) {
            pendingOpen.reject(RELAY_CLOSE_BRIDGE_REJECTED, "relay control unavailable");
          }
        }
        if (socketTransportMode === "legacy" && !socketState.opened && epochFallbackUsed) {
          // The one legacy negotiation attempt did not establish a control.
          // Return to epoch mode without making another downgrade attempt.
          transportMode = "epoch";
        }
        for (const tunnel of [...tunnels]) {
          if (tunnel.controlSocket !== socket || tunnel.ready) continue;
          tunnels.delete(tunnel);
          safeCloseWebSocket(tunnel.pipe, RELAY_CLOSE_BRIDGE_REJECTED, "relay control unavailable");
          safeCloseWebSocket(tunnel.local, RELAY_CLOSE_BRIDGE_REJECTED, "relay control unavailable");
        }
        if (!stopped && accountSignedIn()) {
          const closeReason = reason
            ? `Relay control closed (${code}): ${reason}`
            : `Relay control closed (${code}).`;
          if (!socketState.failureReason) {
            socketState.failureReason = closeReason;
            recordControlFailure(closeReason, code);
          }
          if (code === RELAY_CLOSE_CONTROL_REPLACED) {
            noteControlReplaced();
            return;
          }
          scheduleReconnect();
        }
      });
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      recordControlFailure(reason);
      log.warn?.("sync_tunnel.control_connect_failed", { error: reason });
      reconnectAfterAttempt = true;
    } finally {
      connectingControl = false;
      if (reconnectAfterAttempt) scheduleReconnect();
    }
  };

  const runBridgeValidation = async (identityAtStart: BridgeValidationIdentity): Promise<boolean> => {
    if (!identityAtStart.accountEligible) {
      if (bridgeIdentityIsCurrent(identityAtStart)) {
        clearBridgeValidation();
        recordFailure(ineligibleMessage());
      }
      return false;
    }
    const { port, nonce: expectedLoopbackNonce } = identityAtStart;
    if (identityAtStart.inProcess) {
      // Nothing to probe: the pipe goes to this process's own listener object.
      // It only has to still be open.
      const listener = inProcessListener();
      if (!listener || listener.canAcceptRelayPipes?.() === false) {
        if (bridgeIdentityIsCurrent(identityAtStart)) {
          clearBridgeValidation();
          recordFailure(`Relay bridge refused because the ${BRAND.NAME} sync listener is closed.`);
        }
        return false;
      }
      if (stopped || !bridgeIdentityIsCurrent(identityAtStart)) return false;
      validatedPort = port;
      validatedLoopbackNonce = expectedLoopbackNonce;
      validatedAtMs = Date.now();
      validatedBridgeKey = identityAtStart.key;
      if (bridgeOpenFailure?.key !== identityAtStart.key) lastError = null;
      lastBridgeValidationAt = new Date(validatedAtMs).toISOString();
      log.debug?.("sync_tunnel.bridge_validated", { port, inProcess: true });
      publishRotatedIdentityIfReady();
      if (connected && !stopped) void requestSelfProbe(identityAtStart.key);
      return true;
    }
    if (port == null) {
      if (bridgeIdentityIsCurrent(identityAtStart)) {
        clearBridgeValidation();
        recordFailure(`Relay bridge refused because the ${BRAND.NAME} sync listener is not bound.`);
        log.warn?.("sync_tunnel.no_sync_port");
      }
      return false;
    }
    if (!expectedLoopbackNonce) {
      if (bridgeIdentityIsCurrent(identityAtStart)) {
        clearBridgeValidation();
        recordFailure(`Relay bridge refused because the ${BRAND.NAME} sync listener identity is unavailable.`);
        log.warn?.("sync_tunnel.no_loopback_identity", { port });
      }
      return false;
    }
    try {
      const result = await assertAdeLoopbackListener(
        port,
        expectedLoopbackNonce,
        loopbackProbe,
      );
      if (stopped || !bridgeIdentityIsCurrent(identityAtStart)) {
        if (!stopped && !accountSignedIn()) recordFailure(ineligibleMessage());
        return false;
      }
      validatedPort = port;
      validatedLoopbackNonce = expectedLoopbackNonce;
      validatedAtMs = Date.now();
      validatedBridgeKey = identityAtStart.key;
      // A loopback probe alone cannot prove a failed Relay pipe recovered.
      // Only a later tunnel reaching markReady clears a bridge-open failure.
      if (bridgeOpenFailure?.key !== identityAtStart.key) lastError = null;
      lastBridgeValidationAt = result.checkedAt;
      log.debug?.("sync_tunnel.bridge_validated", { port });
      publishRotatedIdentityIfReady();
      // The bridge can validate after the control opened (listener came up
      // later); the end-to-end probe must follow every validation, not only
      // the control-open path, or Relay publication stays fail-closed.
      if (connected && !stopped) void requestSelfProbe(identityAtStart.key);
      return true;
    } catch (error) {
      if (stopped || !bridgeIdentityIsCurrent(identityAtStart)) return false;
      clearBridgeValidation();
      const reason = `Relay bridge refused because 127.0.0.1:${port} is not the ${BRAND.NAME} sync listener: ${error instanceof Error ? error.message : String(error)}`;
      recordFailure(reason);
      log.warn?.("sync_tunnel.loopback_validation_failed", {
        port,
        error: reason,
      });
      return false;
    }
  };

  const validateCurrentBridge = (): Promise<boolean> => {
    if (stopped) return Promise.resolve(false);
    const currentIdentity = bridgeValidationIdentity();
    if (bridgeOpenFailure && bridgeOpenFailure.key !== currentIdentity.key) {
      clearBridgeOpenFailure();
    }
    if (validatedBridgeKey != null && validatedBridgeKey !== currentIdentity.key) {
      clearBridgeValidation();
    }
    const validationAgeMs = Date.now() - validatedAtMs;
    if (
      currentIdentity.accountEligible
      && (currentIdentity.inProcess || (currentIdentity.port != null && currentIdentity.nonce != null))
      && validatedBridgeKey === currentIdentity.key
      && validationAgeMs >= 0
      && validationAgeMs <= BRIDGE_VALIDATION_LEASE_MS
    ) return Promise.resolve(true);
    if (bridgeValidationInFlight?.key === currentIdentity.key) {
      return bridgeValidationInFlight.promise;
    }
    const current = runBridgeValidation(currentIdentity)
      .catch((error) => {
        if (!bridgeIdentityIsCurrent(currentIdentity)) return false;
        const reason = error instanceof Error ? error.message : String(error);
        recordFailure(reason);
        log.warn?.("sync_tunnel.bridge_validation_failed", { error: reason });
        return false;
      })
      .finally(() => {
        if (bridgeValidationInFlight?.promise === current) bridgeValidationInFlight = null;
      });
    bridgeValidationInFlight = { key: currentIdentity.key, promise: current };
    return current;
  };

  const recordBridgeOpenFailure = (
    reason: string,
    bridgeKey: string,
    failedTunnel?: Tunnel,
    source: BridgeOpenFailureSource = "bridge-open",
  ): void => {
    pruneClosedTunnels();
    const hasReadyBridge = source === "bridge-open" && [...tunnels].some(
      (tunnel) => tunnel !== failedTunnel && tunnel.ready && tunnel.bridgeKey === bridgeKey,
    );
    if (hasReadyBridge) {
      lastFailureAt = new Date().toISOString();
      log.warn?.("sync_tunnel.bridge_open_failed", {
        connectionId: failedTunnel?.connectionId ?? null,
        error: reason,
        routeRetained: true,
      });
      return;
    }
    const stateChanged = bridgeOpenFailure?.key !== bridgeKey
      || bridgeOpenFailure?.reason !== reason
      || bridgeOpenFailure?.source !== source;
    bridgeOpenFailure = { key: bridgeKey, reason, source };
    if (
      source === "bridge-open"
      && selfProbeBridgeKey === bridgeKey
      && selfProbe.verifiedAtMs != null
    ) {
      selfProbeRoundTripMs = null;
      selfProbe = { ...selfProbe, verifiedAtMs: null };
    }
    recordFailure(reason);
    log.warn?.("sync_tunnel.bridge_open_failed", {
      connectionId: failedTunnel?.connectionId ?? null,
      error: reason,
      routeRetained: false,
    });
    if (stateChanged) requestPublicationStatePublish("route-state-changed");
  };

  const selfProbeReasonClass = (reason: string): string => {
    if (/timed out/i.test(reason)) return "timeout";
    if (/closed before/i.test(reason)) return "closed_before_ready";
    if (/invalid|binary/i.test(reason)) return "protocol";
    if (/WebSocket error|could not open/i.test(reason)) return "transport";
    return "unknown";
  };

  const prepareSelfProbeKey = (key: string): void => {
    if (selfProbeBridgeKey === key) return;
    selfProbeBridgeKey = key;
    selfProbeRoundTripMs = null;
    selfProbe = {
      verifiedAtMs: null,
      lastFailure: selfProbe.lastFailure,
      lastFailureAtMs: selfProbe.lastFailureAtMs,
      inFlight: false,
    };
  };

  const performSelfProbe = (key: string): Promise<RelaySelfProbeResult> => {
    if (
      stopped
      || !accountSignedIn()
      || control?.readyState !== WebSocket.OPEN
      || validatedBridgeKey !== key
      || bridgeValidationIdentity().key !== key
    ) {
      return Promise.resolve({
        ok: false,
        reason: "Relay self-probe skipped because the current control and bridge are not ready.",
      });
    }
    prepareSelfProbeKey(key);
    const controlSocket = control;
    const machineIdentity = identity();
    selfProbe = { ...selfProbe, inFlight: true };
    const current = probeRelayEndToEnd({
      relayWsBase: httpToWsUrl(relayHttpUrl()),
      machineKey: machineIdentity.machineKey,
      createWebSocket: (url) => {
        const socket = createWebSocket(url);
        selfProbeSocket = socket;
        return socket;
      },
    }).then((result) => {
      if (
        stopped
        || selfProbeBridgeKey !== key
        || validatedBridgeKey !== key
        || bridgeValidationIdentity().key !== key
      ) {
        return result;
      }
      if (result.ok) {
        const verifiedAtMs = Date.now();
        const stateChanged = selfProbe.verifiedAtMs !== verifiedAtMs
          || selfProbe.lastFailure != null
          || selfProbeRoundTripMs !== result.roundTripMs;
        selfProbeRoundTripMs = result.roundTripMs;
        selfProbe = {
          verifiedAtMs,
          lastFailure: null,
          lastFailureAtMs: null,
          inFlight: false,
        };
        const clearedFailure = clearBridgeOpenFailure(key, "self-probe");
        if (stateChanged && !clearedFailure) {
          requestPublicationStatePublish("route-state-changed");
        }
        log.debug?.("sync_tunnel.self_probe_ok", {
          machineKey: machineIdentity.machineKey,
          roundTripMs: result.roundTripMs,
        });
        return result;
      }

      if (result.atCapacity) {
        // The probe could not get a tunnel slot because this machine is at its
        // relay quota. That is inconclusive, not proof of health: a stale
        // control could also be at capacity if clients filled every slot. So we
        // render NO verdict here — neither claim end-to-end verified nor declare
        // a zombie/terminate control. The JSON control keepalive independently
        // owns zombie detection (it pings the control socket directly and does
        // not depend on tunnel slots), so a genuinely dead control is still
        // caught. Prior verification/publication state is left untouched: a
        // relay that verified before filling up stays published; one that never
        // verified stays unpublished.
        selfProbe = { ...selfProbe, inFlight: false };
        log.debug?.("sync_tunnel.self_probe_at_capacity", {
          machineKey: machineIdentity.machineKey,
          reason: result.reason,
        });
        return result;
      }

      const failureAtMs = Date.now();
      selfProbeRoundTripMs = null;
      selfProbe = {
        verifiedAtMs: null,
        lastFailure: result.reason,
        lastFailureAtMs: failureAtMs,
        inFlight: false,
      };
      recordBridgeOpenFailure(result.reason, key, undefined, "self-probe");
      log.warn?.("sync_tunnel.self_probe_failed", {
        machineKey: machineIdentity.machineKey,
        reason: result.reason,
        reasonClass: selfProbeReasonClass(result.reason),
      });
      if (control === controlSocket && controlSocket.readyState === WebSocket.OPEN) {
        const controlFailure = `relay end-to-end self-probe failed: ${result.reason}`;
        const socketState = controlSocketStates.get(controlSocket);
        if (socketState) socketState.failureReason = controlFailure;
        recordControlFailure(controlFailure);
        log.warn?.("sync_tunnel.zombie_control_detected", {
          machineKey: machineIdentity.machineKey,
          controlAgeMs: controlOpenedAtMs == null
            ? null
            : Math.max(0, Date.now() - controlOpenedAtMs),
          transportMode,
          source: "self-probe",
        });
        try {
          controlSocket.terminate();
        } catch {
          // already dead
        }
      }
      return result;
    }).finally(() => {
      if (selfProbeInFlight?.promise === current) selfProbeInFlight = null;
      if (selfProbeInFlight == null) selfProbeSocket = null;
      if (selfProbeBridgeKey === key && selfProbe.inFlight) {
        selfProbe = { ...selfProbe, inFlight: false };
      }
    });
    selfProbeInFlight = { key, promise: current };
    return current;
  };

  requestSelfProbe = (
    key: string,
    options: { debounce?: boolean } = {},
  ): Promise<RelaySelfProbeResult> => {
    prepareSelfProbeKey(key);
    if (selfProbeInFlight) {
      if (selfProbeInFlight.key === key) return selfProbeInFlight.promise;
      return selfProbeInFlight.promise.then(() => {
        if (bridgeValidationIdentity().key !== key) {
          return { ok: false, reason: "Relay bridge identity changed before self-probe." };
        }
        return requestSelfProbe(key, options);
      });
    }
    if (selfProbeScheduled?.key === key) return selfProbeScheduled.promise;
    if (selfProbeScheduled) {
      clearScheduledSelfProbe("Relay bridge identity changed before self-probe.");
    }
    if (options.debounce === false) return performSelfProbe(key);

    let resolveScheduled!: (result: RelaySelfProbeResult) => void;
    const promise = new Promise<RelaySelfProbeResult>((resolve) => {
      resolveScheduled = resolve;
    });
    selfProbeScheduled = { key, promise, resolve: resolveScheduled };
    selfProbeDebounceTimer = setTimeout(() => {
      selfProbeDebounceTimer = null;
      const scheduled = selfProbeScheduled;
      if (!scheduled || scheduled.key !== key) return;
      selfProbeScheduled = null;
      void performSelfProbe(key).then(scheduled.resolve);
    }, RELAY_SELF_PROBE_DEBOUNCE_MS);
    selfProbeDebounceTimer.unref?.();
    return promise;
  };

  const sendControlLifecycle = (
    controlSocket: WebSocket,
    payload: Record<string, unknown>,
    onFailure?: () => void,
  ): boolean => {
    if (controlSocket.readyState !== WebSocket.OPEN) return false;
    let failed = false;
    const fail = (error: unknown): void => {
      if (failed) return;
      failed = true;
      const detail = error instanceof Error ? error.message : String(error);
      recordControlFailure(`relay control send failed: ${detail}`);
      safeCloseWebSocket(controlSocket, RELAY_CLOSE_PARTNER_CLOSED, "relay control send failed");
      onFailure?.();
    };
    try {
      controlSocket.send(JSON.stringify(payload), (error) => {
        if (error) fail(error);
      });
      return !failed;
    } catch (error) {
      fail(error);
      return false;
    }
  };

  /**
   * Tell the relay whether ADE MCP is on, and for which account. Said only by
   * a client that has (or just lost) the service: a relay that never hears
   * "on" keeps answering 404 without waking this machine. `account` adds this
   * machine to the account address; leaving it out takes it off. An older
   * relay ignores `account` (and the whole message, older still).
   */
  const notifyRemoteMcpConnection = (): void => {
    try {
      remoteMcp?.relayConnectionChanged?.();
    } catch (error) {
      log.warn?.("sync_tunnel.remote_mcp_connection_notify_failed", { error: error instanceof Error ? error.message : String(error) });
    }
  };

  const sendRemoteMcpState = (controlSocket: WebSocket | null, force = false): void => {
    if (!controlSocket || (!remoteMcp && !force)) return;
    const enabled = remoteMcp?.isEnabled() === true;
    const secret = enabled ? remoteMcp?.accountSecret() ?? null : null;
    sendControlLifecycle(controlSocket, {
      t: "mcp_state",
      enabled,
      endpointKey: mcpEndpointKeyFor(identity()),
      ...(secret ? { account: { secret } } : {}),
    });
  };

  const answerRemoteMcpHttp = async (
    controlSocket: WebSocket,
    message: ControlHttpMessage | ControlHttpRejectedMessage,
  ): Promise<void> => {
    let response: RemoteMcpHttpResponse;
    if (message.t === "http_invalid") {
      response = {
        status: 400,
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ error: "bad_request", error_description: "The request was malformed." }),
      };
    } else if (!remoteMcp) {
      response = {
        status: 404,
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ error: "ade_mcp_off", error_description: `${BRAND.NAME} MCP is off on this computer.` }),
      };
    } else {
      try {
        response = await remoteMcp.handleHttp(message);
      } catch (error) {
        log.warn?.("remote_mcp.request_failed", { error: error instanceof Error ? error.message : String(error) });
        response = {
          status: 500,
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ error: "server_error", error_description: "This computer could not answer." }),
        };
      }
    }
    // The socket the request came on is the only one the relay can match the
    // answer to. If it has gone, the relay already failed the request.
    if (control !== controlSocket) return;
    let envelope = JSON.stringify({ t: "http_res", rid: message.rid, ...response });
    if (envelope.length > MAX_HTTP_RESPONSE_ENVELOPE_CHARS) {
      envelope = JSON.stringify({
        t: "http_res",
        rid: message.rid,
        status: 502,
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ error: "response_too_large" }),
      });
    }
    if (controlSocket.readyState !== WebSocket.OPEN) return;
    try {
      controlSocket.send(envelope);
    } catch (error) {
      // The relay fails the request when the socket goes; the socket's own handlers deal with that.
      log.warn?.("remote_mcp.response_send_failed", { error: error instanceof Error ? error.message : String(error) });
    }
  };

  const sendControlReject = (
    controlSocket: WebSocket,
    connectionId: string,
    epoch: string | undefined,
    code: number,
    reason: string,
  ): boolean => sendControlLifecycle(controlSocket, {
    t: "reject",
    id: connectionId,
    ...(epoch ? { epoch } : {}),
    code: applicationCloseCode(code, RELAY_CLOSE_BRIDGE_REJECTED),
    reason: sanitizedCloseReason(reason, "bridge rejected"),
  });

  const sendControlReady = (
    controlSocket: WebSocket,
    connectionId: string,
    epoch: string,
    onFailure: () => void,
  ): boolean => sendControlLifecycle(controlSocket, {
    t: "ready",
    id: connectionId,
    epoch,
  }, onFailure);

  const relayPipeUrl = (id: MachineIdentity, connectionId: string, epoch: string | undefined): string => {
    const ts = nowSeconds();
    const sig = signRelayHmacHex(id.secret, pipeSignatureBase(id.machineKey, connectionId, ts, epoch));
    return epoch
      ? `${httpToWsUrl(relayHttpUrl())}/host/${id.machineKey}/pipe/${connectionId}?epoch=${epoch}&ts=${ts}&sig=${sig}`
      : `${httpToWsUrl(relayHttpUrl())}/host/${id.machineKey}/pipe/${connectionId}?ts=${ts}&sig=${sig}`;
  };

  /**
   * Open one relay pipe and bridge it to its local leg: either the pipe IS the
   * peer's socket, handed to the sync host in process, or it is bridged
   * byte-for-byte to a loopback socket on the sync port. Both legs get the same
   * ready gate, open deadlines, forwarding failure handling and close/error
   * tails, so the two bridges cannot drift apart again.
   */
  const openTunnel = async (
    id: MachineIdentity,
    message: ControlOpenMessage,
    controlSocket: WebSocket,
  ): Promise<void> => {
    const { id: connectionId, epoch } = message;
    let settled = false;
    const pendingOpen: PendingBridgeOpen = {
      controlSocket,
      reject: (code, reason) => {
        if (settled) return;
        settled = true;
        pendingBridgeOpens.delete(pendingOpen);
        sendControlReject(controlSocket, connectionId, epoch, code, reason);
      },
    };
    const rejectOpen = pendingOpen.reject;
    const acceptOpen = (): void => {
      if (settled) return;
      settled = true;
      pendingBridgeOpens.delete(pendingOpen);
    };
    pendingBridgeOpens.add(pendingOpen);

    if (!await validateCurrentBridge()) {
      const listenerUnavailable = inProcessListener()
        ? inProcessListener()?.canAcceptRelayPipes?.() === false
        : syncPort() == null;
      rejectOpen(
        listenerUnavailable || !accountSignedIn()
          ? RELAY_CLOSE_HOST_UNAVAILABLE
          : RELAY_CLOSE_BRIDGE_REJECTED,
        listenerUnavailable ? "host sync listener unavailable" : "bridge validation failed",
      );
      return;
    }
    if (settled) return;
    if (control !== controlSocket) {
      rejectOpen(RELAY_CLOSE_BRIDGE_REJECTED, "control superseded");
      return;
    }

    const validatedKey = validatedBridgeKey;
    const inProcessHost = inProcessListener();
    if (validatedKey == null || bridgeValidationIdentity().key !== validatedKey) {
      clearBridgeValidation();
      recordFailure(`Relay bridge refused because the ${BRAND.NAME} sync listener changed during validation.`);
      rejectOpen(RELAY_CLOSE_BRIDGE_REJECTED, "bridge identity changed");
      return;
    }

    /**
     * Dial the relay pipe both legs start from. Null means the open was
     * rejected here.
     */
    const dialPipe = (options?: { maxPayload: number }): WebSocket | null => {
      try {
        return createWebSocket(relayPipeUrl(id, connectionId, epoch), options);
      } catch (error) {
        recordBridgeOpenFailure(
          error instanceof Error ? error.message : String(error),
          validatedKey,
        );
        rejectOpen(RELAY_CLOSE_BRIDGE_REJECTED, "relay pipe unavailable");
        return null;
      }
    };

    /**
     * In-process leg: the host reads the relay pipe itself, under its own size
     * limit, so there is no loopback hop to intercept and no proof header.
     */
    const dialInProcessTunnel = (): { pipe: WebSocket; local: null } | null => {
      const pipe = dialPipe({ maxPayload: SYNC_HOST_MAX_PAYLOAD_BYTES });
      return pipe ? { pipe, local: null } : null;
    };

    /**
     * Socket leg: dial the relay pipe and the loopback sync socket it is
     * bridged to, authenticated with the bridge proof.
     */
    const dialLoopbackTunnel = (): { pipe: WebSocket; local: WebSocket } | null => {
      const port = validatedPort;
      if (port == null) {
        clearBridgeValidation();
        recordFailure(`Relay bridge refused because the ${BRAND.NAME} sync listener changed during validation.`);
        rejectOpen(RELAY_CLOSE_BRIDGE_REJECTED, "bridge identity changed");
        return null;
      }
      const relayBridgeProof = relayBridgeProofValue();
      if (!relayBridgeProof) {
        clearBridgeValidation();
        recordFailure("Relay bridge refused because the local bridge credential is unavailable.");
        log.warn?.("sync_tunnel.no_bridge_credential", { connectionId, port });
        rejectOpen(RELAY_CLOSE_BRIDGE_REJECTED, "bridge credential unavailable");
        return null;
      }
      if (control !== controlSocket || bridgeValidationIdentity().key !== validatedKey) {
        rejectOpen(RELAY_CLOSE_BRIDGE_REJECTED, "control or listener superseded");
        return null;
      }
      const pipe = dialPipe();
      if (!pipe) return null;
      try {
        return {
          pipe,
          local: createWebSocket(`ws://127.0.0.1:${String(port)}${relayPipeLocalPath(message)}`, {
            headers: { [SYNC_RELAY_BRIDGE_PROOF_HEADER]: relayBridgeProof },
          }),
        };
      } catch (error) {
        recordBridgeOpenFailure(
          error instanceof Error ? error.message : String(error),
          validatedKey,
        );
        safeCloseWebSocket(pipe, RELAY_CLOSE_BRIDGE_REJECTED, "bridge setup failed");
        rejectOpen(RELAY_CLOSE_HOST_UNAVAILABLE, "host sync listener unavailable");
        return null;
      }
    };

    const dialed = inProcessHost ? dialInProcessTunnel() : dialLoopbackTunnel();
    if (!dialed) return;
    const { pipe, local } = dialed;
    const tunnel: Tunnel = {
      pipe,
      local,
      connectionId,
      controlSocket,
      bridgeKey: validatedKey,
      ready: false,
    };
    pruneClosedTunnels();
    tunnels.add(tunnel);

    let pipeOpen = false;
    let localOpen = false;
    let bridgeFailureReported = false;
    const reportBridgeFailure = (reason: string): void => {
      if (tunnel.ready || bridgeFailureReported) return;
      bridgeFailureReported = true;
      recordBridgeOpenFailure(reason, validatedKey, tunnel);
    };
    const closePipe = (sourceCode: number, sourceReason: unknown): void => {
      if (!tunnels.delete(tunnel)) return;
      const code = applicationCloseCode(sourceCode);
      const reason = sanitizedCloseReason(sourceReason, "partner closed");
      safeCloseWebSocket(pipe, code, reason);
      safeCloseWebSocket(local, code, reason);
      log.debug?.("sync_tunnel.closed", { connectionId, code });
    };
    /**
     * In-process leg's open: the host owns the socket before the relay is told
     * it is ready, and in the same tick as `open`, so no frame can arrive
     * unowned.
     */
    const acceptInProcessPipe = (): boolean => {
      let accepted = false;
      try {
        accepted = inProcessHost?.acceptRelayPipe?.(pipe, { path: relayPipeLocalPath(message) || null }) === true;
      } catch (error) {
        log.warn?.("sync_tunnel.in_process_handoff_failed", {
          connectionId,
          error: error instanceof Error ? error.message : String(error),
        });
      }
      if (!accepted) {
        reportBridgeFailure("host sync listener unavailable");
        rejectOpen(RELAY_CLOSE_HOST_UNAVAILABLE, "host sync listener unavailable");
        closePipe(RELAY_CLOSE_HOST_UNAVAILABLE, "host sync listener unavailable");
      }
      return accepted;
    };
    // The in-process leg is ready as soon as the pipe is; the socket leg also
    // waits for its loopback socket. Only the in-process leg has to do anything
    // when the pipe opens.
    const leg: TunnelLeg = inProcessHost
      ? { isOpen: () => true, open: acceptInProcessPipe }
      : { isOpen: () => localOpen, open: () => true };
    const markReady = (): void => {
      if (!pipeOpen || !leg.isOpen() || settled || tunnel.ready) return;
      if (control !== controlSocket || !accountSignedIn()) {
        rejectOpen(RELAY_CLOSE_BRIDGE_REJECTED, "control superseded");
        closePipe(RELAY_CLOSE_BRIDGE_REJECTED, "control superseded");
        return;
      }
      if (
        validatedBridgeKey !== validatedKey
        || bridgeValidationIdentity().key !== validatedKey
      ) {
        clearBridgeValidation();
        recordFailure(`Relay bridge refused because the ${BRAND.NAME} sync listener changed before readiness.`);
        rejectOpen(RELAY_CLOSE_BRIDGE_REJECTED, "bridge identity changed");
        closePipe(RELAY_CLOSE_BRIDGE_REJECTED, "bridge identity changed");
        return;
      }
      if (!leg.open()) return;
      if (epoch) {
        const sent = sendControlReady(controlSocket, connectionId, epoch, () => {
          rejectOpen(RELAY_CLOSE_BRIDGE_REJECTED, "relay readiness unavailable");
          closePipe(RELAY_CLOSE_BRIDGE_REJECTED, "relay readiness unavailable");
        });
        if (!sent) {
          rejectOpen(RELAY_CLOSE_BRIDGE_REJECTED, "relay readiness unavailable");
          closePipe(RELAY_CLOSE_BRIDGE_REJECTED, "relay readiness unavailable");
          return;
        }
      }
      tunnel.ready = true;
      clearBridgeOpenFailure(validatedKey, "bridge-open");
      acceptOpen();
      log.debug?.("sync_tunnel.ready", {
        connectionId,
        epoch: epoch ?? null,
        transportMode: epoch ? "epoch" : "legacy",
        ...(local ? {} : { inProcess: true }),
      });
    };

    armOpenDeadline(pipe, () => {
      reportBridgeFailure("relay pipe connect timed out");
      rejectOpen(RELAY_CLOSE_BRIDGE_REJECTED, "relay pipe unavailable");
    });
    pipe.on("open", () => {
      pipeOpen = true;
      markReady();
    });
    pipe.on("close", (code: number, reason: Buffer) => {
      if (!tunnel.ready) {
        rejectOpen(applicationCloseCode(code, RELAY_CLOSE_BRIDGE_REJECTED), "relay pipe unavailable");
      }
      // The socket leg closes its loopback socket with the pipe; an in-process
      // handoff has nothing left to close and only has to forget the tunnel.
      if (local) {
        closePipe(code, reason);
      } else {
        tunnels.delete(tunnel);
      }
    });
    pipe.on("error", (error: Error) => {
      if (!tunnel.ready) {
        reportBridgeFailure(error.message);
        rejectOpen(RELAY_CLOSE_BRIDGE_REJECTED, "relay pipe unavailable");
      } else {
        lastFailureAt = new Date().toISOString();
        log.warn?.("sync_tunnel.pipe_error", { connectionId, error: error.message });
      }
      closePipe(RELAY_CLOSE_PARTNER_CLOSED, "relay pipe error");
    });

    if (local) {
      armOpenDeadline(local, () => {
        reportBridgeFailure("local sync socket connect timed out");
        rejectOpen(RELAY_CLOSE_HOST_UNAVAILABLE, "host sync listener unavailable");
      });
      local.on("open", () => {
        localOpen = true;
        markReady();
      });
      // Byte-for-byte forwarding in both directions; the `isBinary` flag preserves
      // text-vs-binary framing so the sync protocol rides through unmodified.
      // Legacy Workers may flush an early hello before the local socket opens;
      // keep one bounded aggregate queue. Ready-v2 Workers wait for markReady.
      const forwardOrBuffer = makeBufferedForwarder((reason) => {
        if (!tunnel.ready) {
          reportBridgeFailure(reason);
          rejectOpen(RELAY_CLOSE_BRIDGE_REJECTED, reason);
        }
        closePipe(RELAY_CLOSE_FORWARD_FAILED, reason);
      });
      pipe.on("message", (data: RawData, isBinary: boolean) => forwardOrBuffer(local, data, isBinary));
      local.on("message", (data: RawData, isBinary: boolean) => forwardOrBuffer(pipe, data, isBinary));
      local.on("close", (code: number, reason: Buffer) => {
        if (!tunnel.ready) rejectOpen(RELAY_CLOSE_HOST_UNAVAILABLE, "host sync listener unavailable");
        closePipe(code, reason);
      });
      local.on("error", (error: Error) => {
        if (!tunnel.ready) {
          reportBridgeFailure(error.message);
          rejectOpen(RELAY_CLOSE_HOST_UNAVAILABLE, "host sync listener unavailable");
        } else {
          lastFailureAt = new Date().toISOString();
          log.warn?.("sync_tunnel.local_error", { connectionId, error: error.message });
        }
        closePipe(RELAY_CLOSE_PARTNER_CLOSED, "host sync listener error");
      });
    }

    log.debug?.("sync_tunnel.open", {
      connectionId,
      ...(local ? {} : { inProcess: true }),
    });
  };

  const closeRelayConnections = (controlReason: string): void => {
    stopControlLiveness?.();
    stopControlLiveness = null;
    probeControl = null;
    stopControlJsonKeepalive?.();
    stopControlJsonKeepalive = null;
    clearControlReadyTimer();
    const socket = control;
    for (const pendingOpen of [...pendingBridgeOpens]) {
      pendingOpen.reject(RELAY_CLOSE_HOST_UNAVAILABLE, controlReason);
    }
    control = null;
    if (socket) {
      advanceControlGeneration();
      const state = controlSocketStates.get(socket);
      if (state && !state.failureReason) state.failureReason = controlReason;
      try {
        if (socket.readyState === WebSocket.CONNECTING) {
          socket.terminate();
        } else {
          socket.close(1000, controlReason.slice(0, 123));
        }
      } catch {
        // ignore
      }
    }
    for (const tunnel of [...tunnels]) {
      tunnels.delete(tunnel);
      safeCloseWebSocket(tunnel.pipe, RELAY_CLOSE_PARTNER_CLOSED, "host unavailable");
      safeCloseWebSocket(tunnel.local, RELAY_CLOSE_PARTNER_CLOSED, "host unavailable");
    }
    connected = false;
    controlOpenedAtMs = null;
    clearBridgeValidation();
    if (!socket) resetSelfProbeForControlGeneration();
    notifyRemoteMcpConnection();
  };

  const reconcileAccountEligibility = async (): Promise<void> => {
    if (stopped || !started) return;
    const nextEligibility = computeAccountEligibility();
    if (accountEligible != null && accountEligible !== nextEligibility) {
      accountGeneration += 1;
      clearControlReadyTimer();
      clearBridgeValidation();
      bridgeOpenFailure = null;
      resetSelfProbeForControlGeneration();
    }
    const becameEligible = accountEligible === false && nextEligibility;
    accountEligible = nextEligibility;
    if (!nextEligibility) {
      clearReconnect();
      lastError = ineligibleMessage();
      closeRelayConnections(relayTurnedOff() ? "relay turned off" : "account lease unavailable");
      return;
    }
    if (lastError === RELAY_SIGN_IN_REQUIRED_MESSAGE || lastError === RELAY_TURNED_OFF_MESSAGE) lastError = null;
    // The close that followed going ineligible armed a backoff redial. Coming
    // back (signing in, the owner turning ADE Relay on) is a deliberate act,
    // so dial now rather than wait it out.
    if (becameEligible) clearReconnect();
    if (!control && !connectingControl && !reconnectTimer) await connectControl();
  };

  const refreshAccountLease = async (): Promise<void> => {
    if (!args.getAccountLease) {
      await reconcileAccountEligibility();
      return;
    }
    if (accountLeaseCheckInFlight) return await accountLeaseCheckInFlight;
    const check = (async () => {
      const previousUserId = accountLeaseUserId;
      try {
        const lease = await args.getAccountLease?.();
        const nextUserId = lease?.userId.trim() || null;
        const parsedExpiry = lease?.expiresAt ? Date.parse(lease.expiresAt) : Number.NaN;
        accountLeaseExpiresAtMs = Number.isFinite(parsedExpiry) ? parsedExpiry : null;
        consecutiveAccountLeaseFailures = 0;
        accountLeaseUserId = nextUserId;
        if (previousUserId !== nextUserId) {
          accountGeneration += 1;
          clearControlReadyTimer();
          clearBridgeValidation();
          bridgeOpenFailure = null;
          resetSelfProbeForControlGeneration();
          closeRelayConnections(nextUserId ? "account identity changed" : "account lease unavailable");
        }
      } catch (error) {
        consecutiveAccountLeaseFailures += 1;
        const reason = error instanceof Error ? error.message : String(error);
        const leaseStillCurrent = previousUserId != null
          && accountLeaseExpiresAtMs != null
          && accountLeaseExpiresAtMs > Date.now();
        log.warn?.("sync_tunnel.account_lease_failed", {
          error: reason,
          consecutiveFailures: consecutiveAccountLeaseFailures,
          leaseExpiresAt: accountLeaseExpiresAtMs == null
            ? null
            : new Date(accountLeaseExpiresAtMs).toISOString(),
          retained: leaseStillCurrent,
        });
        if (!leaseStillCurrent) {
          if (accountLeaseUserId != null) accountGeneration += 1;
          accountLeaseUserId = null;
          closeRelayConnections("account lease refresh failed or expired");
        }
      }
      await reconcileAccountEligibility();
    })();
    accountLeaseCheckInFlight = check;
    try {
      await check;
    } finally {
      if (accountLeaseCheckInFlight === check) accountLeaseCheckInFlight = null;
      if (accountLeaseRecheckQueued && !stopped) {
        accountLeaseRecheckQueued = false;
        void refreshAccountLease();
      }
    }
  };

  /**
   * An account or relay-setting event. After the settle delay, the cheap
   * synchronous checks (relay off, signed out) close at once, before the lease
   * round trip; the lease check then follows. A check already running read the
   * old state, so one more runs after it.
   */
  const onEligibilityEvent = (): void => {
    if (stopped || !started || eligibilityEventTimer) return;
    eligibilityEventTimer = setTimeout(() => {
      eligibilityEventTimer = null;
      if (stopped || !started) return;
      void reconcileAccountEligibility()
        .then(() => {
          if (accountLeaseCheckInFlight) {
            accountLeaseRecheckQueued = true;
            return;
          }
          return refreshAccountLease();
        })
        .catch((error: unknown) => {
          log.warn?.("sync_tunnel.eligibility_event_failed", {
            error: error instanceof Error ? error.message : String(error),
          });
        });
    }, ELIGIBILITY_EVENT_SETTLE_MS);
    eligibilityEventTimer.unref?.();
  };

  const pauseForSleep = (reason: string): void => {
    if (pausedForSleep != null || stopped) return;
    pausedForSleep = reason;
    relayOutage.pause();
    clearReconnect();
    log.info?.("sync_tunnel.paused_for_sleep", { reason });
    closeRelayConnections("computer going to sleep");
  };

  const resumeAfterSleep = (reason: string): void => {
    if (pausedForSleep == null) return;
    pausedForSleep = null;
    relayOutage.pause();
    log.info?.("sync_tunnel.resumed_after_sleep", { reason });
    if (!started || stopped || controlReplacedStopped) return;
    clearReconnect();
    attempt = 0;
    lastBackoffDelayMs = 0;
    scheduleReconnect({ delayMs: 0 });
  };

  const notifyHostResumed = (): void => {
    if (!started || stopped || pausedForSleep != null) return;
    if (probeControl) {
      log.info?.("sync_tunnel.resume_probe", { deadlineMs: CONTROL_RESUME_PONG_DEADLINE_MS });
      probeControl(CONTROL_RESUME_PONG_DEADLINE_MS);
      return;
    }
    // The backoff was chosen before the sleep; the network it was waiting out
    // is a different one now.
    if (reconnectTimer && !controlReplacedStopped) {
      log.info?.("sync_tunnel.resume_redial", { attempt });
      clearReconnect();
      attempt = 0;
      lastBackoffDelayMs = 0;
      scheduleReconnect({ delayMs: 0 });
    }
  };

  return {
    async start(): Promise<void> {
      if (started) return;
      started = true;
      stopped = false;
      accountEligible = null;
      unsubscribePower = args.powerSource?.subscribe((event) => {
        if (event.kind === "suspend" || event.kind === "resume") relayOutage.pause();
        if (event.kind === "resume") notifyHostResumed();
      }) ?? null;
      unsubscribeEligibility = args.subscribeEligibilityChanges?.(onEligibilityEvent) ?? null;
      accountStatusTimer = setInterval(
        () => {
          // The outage report rides this tick instead of a timer of its own.
          if (!wantsRelay()) relayOutage.pause();
          relayOutage.check();
          void refreshAccountLease();
        },
        args.accountStatusPollMs
          ?? (unsubscribeEligibility ? ACCOUNT_STATUS_BACKSTOP_POLL_MS : ACCOUNT_STATUS_POLL_MS),
      );
      accountStatusTimer.unref?.();
      await refreshAccountLease();
    },

    attachRemoteMcp(host: TunnelRemoteMcpHost | null): void {
      if (remoteMcp === host) return;
      const hadHost = remoteMcp !== null;
      detachRemoteMcp?.();
      detachRemoteMcp = null;
      remoteMcp = host;
      if (host) {
        detachRemoteMcp = host.onEnabledChange(() => sendRemoteMcpState(control));
      }
      // Losing the service turns the relay's flag off too.
      sendRemoteMcpState(control, hadHost);
    },

    attachHostListener(listener: TunnelHostListener | null): void {
      if (hostListener === listener) return;
      const hadListener = hostListener != null;
      detachHostListener?.();
      detachHostListener = null;
      hostListener = listener;
      // Swapping owners has to invalidate what the previous owner proved.
      // Ready tunnels keep forwarding into the OLD listener's local socket, so
      // leaving them up means "new owner wins" is only true for validation
      // inputs while live traffic still reaches the machine that no longer
      // owns the bridge. Drop the validation and the pipes together; the next
      // tunnel re-opens against the new listener.
      if (hadListener) {
        clearBridgeValidation();
        closeRelayConnections("host listener replaced");
      }
      if (!listener) return;
      // Re-run validation whenever the listener re-validates loopback. This
      // subscription used to be registered in the construction closure, so
      // when the creating runtime had no listener it silently bound to
      // nothing and the one retry path that could repair a startup-ordering
      // failure never fired.
      detachHostListener = listener.onLoopbackValidated(() => {
        void validateCurrentBridge().catch((error) => {
          log.warn?.("sync_tunnel.bridge_validation_failed", {
            error: error instanceof Error ? error.message : String(error),
          });
        });
      });
      // The listener may already be bound and validated by the time the host
      // attaches, in which case no future event is coming. Skip while it is
      // still unbound: attach happens during runtime construction, before
      // ensureListening, and validating there only records a "listener is not
      // bound" failure that doctor and Settings surface until the subscription
      // above clears it.
      // An in-process listener needs no port to accept relay pipes.
      if (!stopped && (listener.getPort() != null || listener.canAcceptRelayPipes?.() === true)) {
        void validateCurrentBridge().catch(() => {});
      }
    },

    notifyHostResumed,
    pauseForSleep,
    resumeAfterSleep,

    async stop(): Promise<void> {
      stopped = true;
      started = false;
      relayOutage.pause();
      unsubscribePower?.();
      unsubscribePower = null;
      // A stop/start cycle is how the lease gate hands relay ownership between
      // runtimes, so it must not inherit the previous owner's eviction state.
      resetControlEvictionState();
      lastBackoffDelayMs = 0;
      detachHostListener?.();
      detachHostListener = null;
      hostListener = null;
      clearReconnect();
      if (accountStatusTimer) {
        clearInterval(accountStatusTimer);
        accountStatusTimer = null;
      }
      unsubscribeEligibility?.();
      unsubscribeEligibility = null;
      if (eligibilityEventTimer) {
        clearTimeout(eligibilityEventTimer);
        eligibilityEventTimer = null;
      }
      accountLeaseRecheckQueued = false;
      accountEligible = null;
      closeRelayConnections("service stopped");
    },

    validateCurrentBridge,

    clearControlSuppression,

    async runSelfProbe(): Promise<{ ok: boolean; detail: string }> {
      if (
        stopped
        || !accountSignedIn()
        || control?.readyState !== WebSocket.OPEN
      ) {
        return {
          ok: false,
          detail: "Relay self-probe skipped because the control socket is not connected.",
        };
      }
      if (!await validateCurrentBridge()) {
        return {
          ok: false,
          detail: "Relay self-probe skipped because the local bridge is not validated.",
        };
      }
      const currentIdentity = bridgeValidationIdentity();
      if (validatedBridgeKey !== currentIdentity.key) {
        return {
          ok: false,
          detail: "Relay self-probe skipped because the bridge identity changed.",
        };
      }
      const result = await requestSelfProbe(currentIdentity.key);
      return result.ok
        ? { ok: true, detail: `Relay end-to-end verified in ${result.roundTripMs}ms.` }
        : { ok: false, detail: result.reason };
    },

    getStatus(): SyncTunnelClientStatus {
      const currentIdentity = identity();
      const { machineKey } = currentIdentity;
      const currentValidationIdentity = bridgeValidationIdentity();
      const currentPort = currentValidationIdentity.port;
      const currentLoopbackNonce = currentValidationIdentity.nonce;
      const eligible = accountSignedIn();
      const currentBridgeOpenFailure = bridgeOpenFailure?.key === currentValidationIdentity.key
        ? bridgeOpenFailure.reason
        : null;
      const currentSelfProbeVerified = selfProbeBridgeKey === currentValidationIdentity.key
        ? selfProbe.verifiedAtMs
        : null;
      const currentSelfProbeRoundTripMs = selfProbeBridgeKey === currentValidationIdentity.key
        ? selfProbeRoundTripMs
        : null;
      return {
        mcpEndpointKey: mcpEndpointKeyFor(currentIdentity),
        accountLeaseValid: eligible,
        connected: eligible && connected,
        activeTunnels: eligible ? pruneClosedTunnels() : 0,
        lastError: eligible ? lastError : ineligibleMessage(),
        relayTurnedOff: relayTurnedOff(),
        bridgeOpenFailure: eligible ? currentBridgeOpenFailure : null,
        lastControlError,
        relayBridgeValidated: eligible
          && validatedBridgeKey === currentValidationIdentity.key
          && (
            currentValidationIdentity.inProcess
            || (
              currentPort != null
              && currentLoopbackNonce != null
              && validatedPort === currentPort
              && validatedLoopbackNonce === currentLoopbackNonce
            )
          ),
        validatedPort,
        lastFailureAt,
        lastControlOpenAt,
        lastBridgeValidationAt,
        relayEndToEndVerifiedAt: eligible && currentSelfProbeVerified != null
          ? new Date(currentSelfProbeVerified).toISOString()
          : null,
        relayEndToEndFailure: eligible ? selfProbe.lastFailure : null,
        relayEndToEndRoundTripMs: eligible ? currentSelfProbeRoundTripMs : null,
        relayUrl: relayHttpUrl(),
        machineKey,
        controlSuppressed: controlSuppressedReason != null,
        controlSuppressedReason,
        identityRotationCapped: eligible && identityRotationCapped,
        controlFailingSinceMs: connected ? null : controlFailingSinceMs,
      };
    },

    async dispose(): Promise<void> {
      await this.stop();
    },
  };
}

type Tunnel = {
  pipe: WebSocket;
  /** The loopback socket of the legacy bridge; null for an in-process handoff. */
  local: WebSocket | null;
  connectionId: string;
  controlSocket: WebSocket;
  bridgeKey: string;
  ready: boolean;
};

/**
 * The local leg of one relay pipe. Either the pipe IS the peer's socket — the
 * in-process handoff to the sync host — or it is bridged to a loopback socket
 * on the sync port. A leg answers only the two questions the pipe state
 * machine asks; the deadlines, forwarding and close/error tails are shared.
 */
type TunnelLeg = {
  /** True once the leg can carry traffic. */
  isOpen(): boolean;
  /**
   * Take the open pipe, in the same tick as its `open` and before the relay is
   * told ready. False means the leg refused it and has already reported the
   * failure and rejected the open.
   */
  open(): boolean;
};

function captureUnexpectedResponseBody(
  response: IncomingMessage,
  onCaptured: (body: string) => void,
): void {
  const chunks: Buffer[] = [];
  let capturedBytes = 0;
  let finished = false;
  const finish = (): void => {
    if (finished) return;
    finished = true;
    const body = Buffer.concat(chunks, capturedBytes)
      .toString("utf8")
      .replace(/[\u0000-\u001f\u007f]+/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    onCaptured(body);
  };
  response.on("data", (value: Buffer | string) => {
    if (capturedBytes >= MAX_UNEXPECTED_RESPONSE_BODY_BYTES) return;
    const chunk = Buffer.isBuffer(value) ? value : Buffer.from(value);
    const remaining = MAX_UNEXPECTED_RESPONSE_BODY_BYTES - capturedBytes;
    const bounded = chunk.subarray(0, remaining);
    chunks.push(bounded);
    capturedBytes += bounded.length;
    if (capturedBytes >= MAX_UNEXPECTED_RESPONSE_BODY_BYTES) finish();
  });
  response.once("end", finish);
  response.once("aborted", finish);
  response.once("error", finish);
  response.once("close", finish);
}

function forward(
  target: WebSocket,
  data: RawData,
  isBinary: boolean,
  bufferedTargets: Set<WebSocket>,
  onFailure: (reason: string) => void,
): boolean {
  if (target.readyState !== WebSocket.OPEN) {
    onFailure("bridge target unavailable");
    return false;
  }
  bufferedTargets.add(target);
  const frameBytes = rawDataByteLength(data);
  if (frameBytes > MAX_RELAY_WEBSOCKET_FRAME_BYTES) {
    onFailure("bridge frame too large");
    return false;
  }
  let bufferedBytes = 0;
  for (const socket of bufferedTargets) {
    const amount = socket.bufferedAmount;
    if (Number.isFinite(amount) && amount > 0) bufferedBytes += amount;
  }
  const bufferWouldOverflow = frameBytes > MAX_BUFFERED_TUNNEL_BYTES
    ? bufferedBytes > 0
    : bufferedBytes > MAX_BUFFERED_TUNNEL_BYTES - frameBytes;
  if (bufferWouldOverflow) {
    onFailure("bridge send buffer overflow");
    return false;
  }
  try {
    target.send(data, { binary: isBinary }, (error) => {
      if (error) onFailure("bridge forwarding failed");
    });
    return true;
  } catch {
    onFailure("bridge forwarding failed");
    return false;
  }
}

function rawDataByteLength(data: RawData): number {
  if (Buffer.isBuffer(data)) return data.byteLength;
  if (Array.isArray(data)) return data.reduce((total, chunk) => total + chunk.byteLength, 0);
  return data.byteLength;
}

/** Deadline for the claim POST and every socket to reach OPEN. */
export const CONNECT_DEADLINE_MS = 15_000;

const sharedTunnelClients = new Map<string, SyncTunnelClientService>();

/**
 * Machine-level singleton keyed by the relay config file path. Every project
 * scope in the multi-project daemon shares ONE tunnel client — a per-scope
 * instance would re-register the same machineKey with the relay on every
 * project open and churn the host connection paired phones dial through.
 */
export function getSharedSyncTunnelClientService(
  key: string,
  make: () => SyncTunnelClientService,
): SyncTunnelClientService {
  let existing = sharedTunnelClients.get(key);
  if (!existing) {
    existing = make();
    sharedTunnelClients.set(key, existing);
  }
  return existing;
}

/** Shutdown-path lookup: never mints a client just to stop it. */
export function peekSharedSyncTunnelClientService(key: string): SyncTunnelClientService | undefined {
  return sharedTunnelClients.get(key);
}

/**
 * Terminates a socket that has not opened within the deadline so a stalled
 * relay or dead local sync port surfaces as an error + reconnect instead of a
 * silently hung tunnel. No-op once the socket opens or closes first.
 */
function armOpenDeadline(socket: WebSocket, onTimeout: () => void): void {
  const timer = setTimeout(() => {
    if (socket.readyState === WebSocket.CONNECTING) {
      onTimeout();
      try {
        socket.terminate();
      } catch {
        // already dead
      }
    }
  }, CONNECT_DEADLINE_MS);
  timer.unref?.();
  const clear = () => clearTimeout(timer);
  socket.once("open", clear);
  socket.once("close", clear);
  socket.once("error", clear);
}

/** Native protocol ping/pong liveness; no JSON frames reach or wake the DO. */
function armControlLiveness(
  socket: WebSocket,
  onMiss: () => void,
  pingIntervalMs: number,
  pongDeadlineMs: number,
): { stop: () => void; probe: (deadlineMs: number) => void } {
  let stopped = false;
  let pongDeadline: NodeJS.Timeout | null = null;
  const clearPongDeadline = (): void => {
    if (!pongDeadline) return;
    clearTimeout(pongDeadline);
    pongDeadline = null;
  };
  const onPong = (): void => {
    clearPongDeadline();
  };
  const ping = (deadlineMs: number): void => {
    pongDeadline = setTimeout(() => {
      pongDeadline = null;
      if (!stopped) onMiss();
    }, deadlineMs);
    pongDeadline.unref?.();
    try {
      socket.ping();
    } catch {
      clearPongDeadline();
      onMiss();
    }
  };
  const pingTimer = setInterval(() => {
    if (stopped || socket.readyState !== WebSocket.OPEN || pongDeadline) return;
    ping(pongDeadlineMs);
  }, pingIntervalMs);
  pingTimer.unref?.();
  socket.on("pong", onPong);
  // Ping now with a tighter deadline. Replaces an outstanding ping: after a
  // wake its deadline was set by timers that slept too.
  const probe = (deadlineMs: number): void => {
    if (stopped || socket.readyState !== WebSocket.OPEN) return;
    clearPongDeadline();
    ping(deadlineMs);
  };

  const stop = (): void => {
    if (stopped) return;
    stopped = true;
    clearInterval(pingTimer);
    clearPongDeadline();
    socket.off("pong", onPong);
  };
  socket.once("close", stop);
  return { stop, probe };
}

function armControlJsonKeepalive(
  socket: WebSocket,
  onMiss: () => void,
  pingIntervalMs: number,
  pongDeadlineMs: number,
): { stop: () => void; acceptPong: () => void; probe: (deadlineMs: number) => void } {
  const normalizedIntervalMs = Math.max(1, Math.floor(pingIntervalMs));
  const normalizedDeadlineMs = Math.max(1, Math.floor(pongDeadlineMs));
  let stopped = false;
  let pongDeadline: NodeJS.Timeout | null = null;
  let initialPingTimer: NodeJS.Timeout | null = null;

  const clearPongDeadline = (): void => {
    if (!pongDeadline) return;
    clearTimeout(pongDeadline);
    pongDeadline = null;
  };
  const miss = (): void => {
    clearPongDeadline();
    if (!stopped) onMiss();
  };
  const sendPing = (deadlineMs: number = normalizedDeadlineMs): void => {
    if (stopped || socket.readyState !== WebSocket.OPEN || pongDeadline) return;
    pongDeadline = setTimeout(miss, deadlineMs);
    pongDeadline.unref?.();
    try {
      socket.send(JSON.stringify({ t: "ping" }), (error) => {
        if (error) miss();
      });
    } catch {
      miss();
    }
  };

  initialPingTimer = setTimeout(() => {
    initialPingTimer = null;
    sendPing();
  }, CONTROL_JSON_INITIAL_PING_DELAY_MS);
  const probe = (deadlineMs: number): void => {
    clearPongDeadline();
    sendPing(Math.max(1, Math.floor(deadlineMs)));
  };
  initialPingTimer.unref?.();
  const pingTimer = setInterval(() => {
    // A tick delayed by sleep/wake needs no special handling: sending the ping
    // now is itself the recovery action, and sendPing() no-ops if a deadline is
    // already outstanding.
    sendPing();
  }, normalizedIntervalMs);
  pingTimer.unref?.();

  const acceptPong = (): void => {
    clearPongDeadline();
  };
  const onClose = (): void => {
    stop();
  };
  const stop = (): void => {
    if (stopped) return;
    stopped = true;
    if (initialPingTimer) clearTimeout(initialPingTimer);
    initialPingTimer = null;
    clearInterval(pingTimer);
    clearPongDeadline();
    socket.off("close", onClose);
  };
  socket.once("close", onClose);
  return { stop, acceptPong, probe };
}

function safeCloseWebSocket(socket: WebSocket | null, code: number, reason: string): void {
  if (!socket) return;
  try {
    if (socket.readyState === WebSocket.OPEN) {
      socket.close(applicationCloseCode(code), sanitizedCloseReason(reason, "partner closed"));
    } else if (socket.readyState === WebSocket.CONNECTING) {
      socket.terminate();
    }
  } catch {
    // already closing/dead
  }
}

/** Aggregate frames buffered across both still-connecting tunnel targets. */
export const MAX_PENDING_TUNNEL_FRAMES = 64;
/**
 * Aggregate bytes buffered across both still-connecting tunnel targets.
 *
 * The Apple device stream's loopback socket opens long before the relay pipe
 * and sends its config and an H.264 keyframe at once, all of which waits here.
 * Measured keyframes reach 1.9 MB (full-screen noise at the 20 Mb/s cap), so
 * this matches the relay's 4 MiB pre-ready pipe buffer and the open-socket
 * budget below rather than being the tighter limit of the three.
 */
export const MAX_PENDING_TUNNEL_BYTES = 4 * 1024 * 1024;
/** Aggregate bytes queued by Node across both open tunnel targets. */
export const MAX_BUFFERED_TUNNEL_BYTES = 4 * 1024 * 1024;
/**
 * Cloudflare Workers and Durable Objects reject received WebSocket messages
 * above 32 MiB before ADE code can inspect them. Modern sync peers use
 * `envelope_chunk` well below this boundary; legacy unchunked envelopes larger
 * than this cannot be carried over Relay and must fail locally and explicitly.
 */
export const MAX_RELAY_WEBSOCKET_FRAME_BYTES = 32 * 1024 * 1024;

/**
 * Forwards frames to a target socket, buffering (bounded, in order) while the
 * target is still CONNECTING and flushing on `open`. Any forwarding error,
 * unavailable target, or aggregate frame/byte overflow fails the pair instead
 * of silently dropping a sync frame.
 */
export function makeBufferedForwarder(onFailure: (reason: string) => void) {
  const pending = new Map<WebSocket, Array<{ data: RawData; isBinary: boolean; bytes: number }>>();
  let pendingFrames = 0;
  let pendingBytes = 0;
  const bufferedTargets = new Set<WebSocket>();
  let failed = false;
  const fail = (reason: string): void => {
    if (failed) return;
    failed = true;
    pending.clear();
    pendingFrames = 0;
    pendingBytes = 0;
    onFailure(reason);
  };
  return (target: WebSocket, data: RawData, isBinary: boolean): void => {
    if (failed) return;
    if (target.readyState === WebSocket.OPEN) {
      forward(target, data, isBinary, bufferedTargets, fail);
      return;
    }
    if (target.readyState !== WebSocket.CONNECTING) {
      fail("bridge target unavailable");
      return;
    }
    let queue = pending.get(target);
    if (!queue) {
      queue = [];
      pending.set(target, queue);
      target.once("open", () => {
        const frames = pending.get(target) ?? [];
        pending.delete(target);
        pendingFrames -= frames.length;
        pendingBytes -= frames.reduce((total, frame) => total + frame.bytes, 0);
        for (const frame of frames) {
          if (!forward(target, frame.data, frame.isBinary, bufferedTargets, fail)) return;
        }
      });
    }
    const bytes = rawDataByteLength(data);
    if (
      pendingFrames >= MAX_PENDING_TUNNEL_FRAMES
      || bytes > MAX_PENDING_TUNNEL_BYTES - pendingBytes
    ) {
      fail("bridge frame buffer overflow");
      return;
    }
    queue.push({ data, isBinary, bytes });
    pendingFrames += 1;
    pendingBytes += bytes;
  };
}

function rawToText(raw: RawData): string {
  if (typeof raw === "string") return raw;
  if (Buffer.isBuffer(raw)) return raw.toString("utf8");
  if (Array.isArray(raw)) return Buffer.concat(raw).toString("utf8");
  return Buffer.from(raw as ArrayBuffer).toString("utf8");
}
