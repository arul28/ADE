import {
  generateKeyPairSync,
  randomBytes,
  randomUUID,
} from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { resolveMachineAdeLayout } from "../../../../../ade-cli/src/services/projects/machineLayout";
import { ensurePrivateDirectory } from "../../../../../ade-cli/src/lib/trustedWindowsTools";
import { captureError } from "../../../shared/sentry/capture";
import { writeFileAtomic } from "../state/durableFile";
import type {
  DesktopPairedMachineEndpointState,
  DesktopPairedMachineCredentials,
  DesktopPairedMachinesFile,
  PairedRuntimeHelloOkPayload,
} from "../../../shared/types/pairedRuntime";
import type {
  SyncPairingHostIdentity,
  SyncAccountChallengeOkPayload,
  SyncHelloErrorPayload,
  SyncHelloPayload,
  SyncPairingResultPayload,
  SyncPeerMetadata,
} from "../../../shared/types/sync";
import {
  ADOPT_CHANNEL_CHALLENGE_TIMEOUT_MS,
  ADOPT_CHANNEL_MAX_CLOCK_SKEW_MS,
  buildAdoptChallengeSignatureInput,
  buildAdoptHelloAad,
  buildAdoptHelloOkAad,
  decodeCanonicalBase64,
  deriveAdoptSessionKey,
  generateX25519EphemeralKeyPair,
  seal,
  supportedAdoptChannelAeads,
  unseal,
  verifyEd25519,
  type AdoptChannelAead,
} from "../../../shared/sync/adoptChannelCrypto";
import { markExpected } from "../../../shared/expectedError";
import type { AdeAccountMachine } from "../../../shared/types/account";
import type { RemoteRuntimeConnectionAttemptFailure } from "../../../shared/types/remoteRuntime";
import {
  accountMachineAdoptionRoutes,
  accountMachineDisplayName,
  accountMachinePairedSyncEndpoints,
  resolveAccountHelloPairing,
  type AccountMachineAdoptionRoute,
} from "../../../shared/accountDirectory";
import {
  buildDesktopPairedHello,
  createDesktopSyncDpopProof,
  normalizeSyncEndpoint,
  openSyncEnvelopeConnection,
  waitForSyncEnvelope,
  type OpenSyncEnvelopeConnectionOptions,
  type SyncEnvelopeConnection,
} from "./syncRuntimeTransport";
import { MAX_ROUTE_ATTEMPTS } from "./pairedRuntimeRoutes";
import { BRAND } from "../../../shared/brand";
import { PRODUCT_NAME_PATTERN } from "../../../shared/brandNames";

const STORE_FILE_NAME = "desktop-paired-machines.json";
const DEFAULT_PAIRING_TIMEOUT_MS = 15_000;
/**
 * How long account adoption waits for a LAN or Tailscale address to accept
 * the connection when the machine also has a relay route. A computer on the
 * same network answers in well under a second; a cloud box publishes its
 * private addresses too (10.x, 172.17.x), which nothing outside its own
 * network can reach. At the full connect timeout each of those cost 10 s
 * ahead of the relay, so the desktop sat on "Trying local network…" until its
 * 25 s deadline and never reached the route that works. Same budget as the
 * saved-pairing dial's `LAN_CONNECT_TIMEOUT_WITH_FALLBACK_MS`.
 */
const DIRECT_ADOPTION_ROUTE_CONNECT_TIMEOUT_MS = 3_000;

export type PairWithMachineOptions = Omit<
  OpenSyncEnvelopeConnectionOptions,
  "endpoint"
> & {
  appVersion?: string;
  pairingTimeoutMs?: number;
  relayAccountToken?: string | null;
  runtimeHostGrant?: string | null;
  /**
   * Host this pairing is aimed at, when the caller already knows it (a QR or
   * link payload carries it). Lets re-pairing reuse this desktop's existing
   * pairing identity for that host instead of minting a new one, which the
   * host would store as a second, permanently unmatchable record.
   */
  hostDeviceId?: string | null;
};

export type PairWithAccountMachineOptions = Omit<
  OpenSyncEnvelopeConnectionOptions,
  "endpoint"
> & {
  appVersion?: string;
  pairingTimeoutMs?: number;
  relayBaseUrls?: readonly string[];
  accountOwnerUserId: string;
  authorizeAccountCommit?: (
    expectedOwnerUserId: string,
  ) => boolean | Promise<boolean>;
  onStage?: (stage: {
    kind: "relay" | "tailnet" | "lan";
    phase: "connecting" | "verifying";
  }) => void;
  /**
   * Route outcomes for the pairing log. Never receives tokens or key material:
   * only the route kind, timings, and bounded failure text.
   */
  logger?: {
    info(message: string, meta?: Record<string, unknown>): void;
    warn(message: string, meta?: Record<string, unknown>): void;
  };
};

class AccountPairingAuthorizationError extends Error {
  readonly code = "account_session_changed";
}

class AccountMachineHelloRejectedError extends Error {
  readonly code = "account_machine_hello_rejected";

  constructor(
    message: string,
    readonly helloCode: SyncHelloErrorPayload["code"] | null,
  ) {
    super(message);
    this.name = "AccountMachineHelloRejectedError";
  }
}

/**
 * The host refused to issue an adoption challenge. `hostCode` is the code it
 * sent with the refusal, when it sent one.
 */
class AccountChallengeRefusedError extends Error {
  constructor(message: string, readonly hostCode: string | null) {
    super(message);
    this.name = "AccountChallengeRefusedError";
  }
}

/**
 * What a host before #2050 answers a sealed adoption with when no project on
 * it hosts sync (`sealed_adoption_unavailable`); newer hosts serve the
 * challenge everywhere. Hosts that sent the code are classified by it; the
 * oldest sent only these words.
 */
const SEALED_ADOPTION_UNAVAILABLE_CODE = "sealed_adoption_unavailable";
const SEALED_ADOPTION_UNAVAILABLE_REASON =
  "This machine cannot finish that sign-in here. Pair with a code, or open a project on it and try again.";

const HOST_IDENTITY_VERIFICATION_ERROR =
  `Host identity verification failed — the machine may be running an older ${BRAND.NAME}.`;
const ADOPT_CHANNEL_UPDATE_REQUIRED_ERROR =
  `The other computer is running an older ${BRAND.NAME} that can't negotiate a compatible cipher — update it to the latest version.`;

export class AccountHostIdentityVerificationError extends Error {
  readonly code = "account_host_identity_verification_failed";

  constructor() {
    super(HOST_IDENTITY_VERIFICATION_ERROR);
    this.name = "AccountHostIdentityVerificationError";
  }
}

/**
 * The route bookkeeping after a dial found no record: the machine left the
 * paired list while the dial ran (the person removed it, or the account
 * forgot it). An answer about that machine, not a defect.
 */
function pairedMachineNotFoundError(): Error {
  return markExpected(new Error("Paired machine was not found."), "user");
}

function hostIdentityVerificationError(): AccountHostIdentityVerificationError {
  return new AccountHostIdentityVerificationError();
}

function parseDirectoryEd25519PublicKey(value: string): Buffer {
  const prefix = "ed25519:";
  if (!value.startsWith(prefix)) throw hostIdentityVerificationError();
  const raw = decodeCanonicalBase64(value.slice(prefix.length), 32);
  if (!raw) throw hostIdentityVerificationError();
  return raw;
}

type AccountMachineAdoptionFailure = {
  route: AccountMachineAdoptionRoute;
  reason: string;
  helloCode: SyncHelloErrorPayload["code"] | null;
  /** The code a host sent with a refused adoption challenge. */
  hostCode: string | null;
};

function emitAccountMachineAdoptionStage(
  callback: PairWithAccountMachineOptions["onStage"],
  stage: Parameters<NonNullable<PairWithAccountMachineOptions["onStage"]>>[0],
): void {
  try {
    callback?.(stage);
  } catch {
    // Progress reporting is best-effort and must not abort adoption.
  }
}

function boundedInlineText(value: string, maxChars: number): string {
  const normalized = value.replace(/\s+/g, " ").trim() || "Unknown failure.";
  return normalized.length <= maxChars
    ? normalized
    : `${normalized.slice(0, Math.max(0, maxChars - 1))}…`;
}

function logAccountRouteFailure(
  logger: PairWithAccountMachineOptions["logger"],
  failure: AccountMachineAdoptionFailure,
  durationMs: number,
): void {
  logger?.warn("account.pair.route_failed", {
    route: failure.route.kind,
    classification: classifyAccountMachineAdoptionFailure(failure),
    ...(failure.helloCode ? { helloCode: failure.helloCode } : {}),
    ...(failure.hostCode ? { hostCode: failure.hostCode } : {}),
    durationMs,
    reason: boundedInlineText(failure.reason, 200),
  });
}

function accountMachineAdoptionRouteHost(route: AccountMachineAdoptionRoute): string {
  try {
    return boundedInlineText(new URL(route.endpoint).hostname, 96);
  } catch {
    return boundedInlineText(route.endpoint, 96);
  }
}

const PROTOCOL_MISMATCH_REASON = new RegExp(`older ${PRODUCT_NAME_PATTERN}|compatible cipher|update (?:it|${PRODUCT_NAME_PATTERN})`, "i");

/**
 * Account adoption has a different meaning from a saved paired dial: account
 * authentication is being used to establish the pairing, so a host rejection
 * must describe the target account state rather than suggest that the local
 * pairing is stale. Prefer the structured hello code; prose is only a fallback
 * for older hosts and transport-level errors.
 */
function classifyAccountMachineAdoptionFailure(
  failure: AccountMachineAdoptionFailure,
): RemoteRuntimeConnectionAttemptFailure {
  switch (failure.helloCode) {
    case "account_not_signed_in":
    case "account_verification_failed":
    case "account_session_changed":
    case "relay_account_required":
      return "authentication";
    case "repair_required":
      return "pairing";
    case "host_update_required":
    case "invalid_hello":
    case "protocol_version_mismatch":
      return "protocol";
    case "connection_attempt_superseded":
      return "superseded";
    default:
      break;
  }

  // The host's version, not the account: before the sign-in words below.
  if (failure.hostCode === SEALED_ADOPTION_UNAVAILABLE_CODE) return "protocol";
  const reason = failure.reason;
  // A host old enough to send only the sentence.
  if (reason === SEALED_ADOPTION_UNAVAILABLE_REASON) return "protocol";
  if (/timed? out|timeout/i.test(reason)) return "timeout";
  // Adoption is how a stale pairing gets repaired, so a host that says the
  // pairing is the problem is naming the very thing this flow fixes.
  if (/pair (?:it|this) again|no longer valid|not paired/i.test(reason)) {
    return "pairing";
  }
  if (
    /auth|token|credential|proof|forbidden|unauthorized|sign(?:ed)?[ -]?in|account.*(?:verify|session)|(?:verify|session).*account/i.test(reason)
  ) {
    return "authentication";
  }
  if (PROTOCOL_MISMATCH_REASON.test(reason)) return "protocol";
  if (/identity|signature|device id|cipher/i.test(reason)) return "identity";
  if (/ECONN|EHOST|ENET|unreach|offline|closed|socket|websocket|refused/i.test(reason)) {
    return "unreachable";
  }
  return "unknown";
}

const ACCOUNT_ADOPTION_FAILURE_PRECEDENCE: readonly RemoteRuntimeConnectionAttemptFailure[] = [
  "authentication",
  "pairing",
  "identity",
  "capability",
  "protocol",
  "superseded",
  "timeout",
  "unreachable",
  "unknown",
];

function dominantAccountMachineAdoptionFailure(
  failures: readonly AccountMachineAdoptionFailure[],
): RemoteRuntimeConnectionAttemptFailure {
  const seen = new Set(failures.map(classifyAccountMachineAdoptionFailure));
  return ACCOUNT_ADOPTION_FAILURE_PRECEDENCE.find((failure) => seen.has(failure)) ?? "unknown";
}

/** The host said it is not signed in to the account (or needs one for the relay). */
function accountMachineTargetIsSignedOut(failure: AccountMachineAdoptionFailure): boolean {
  return failure.helloCode === "account_not_signed_in"
    || failure.helloCode === "relay_account_required"
    || /not signed in|signed out/i.test(failure.reason);
}

function accountMachineAdoptionFailureMessage(
  machine: AdeAccountMachine,
  failures: readonly AccountMachineAdoptionFailure[],
): string {
  const machineName = accountMachineDisplayName(machine) ?? "that computer";
  const dominant = dominantAccountMachineAdoptionFailure(failures);
  const targetIsSignedOut = failures.some(accountMachineTargetIsSignedOut);

  if (dominant === "authentication" && targetIsSignedOut) {
    return `Could not connect to ${machineName}. ${machineName} is not signed in to the same ${BRAND.NAME} account. `
      + `Open ${BRAND.NAME} on that computer, sign in, then try again.`;
  }
  const retryLaterReason = failures
    .map((failure) =>
      failure.reason.match(/\btry again in\s+\d+\s+(?:second|minute|hour)s?\b/i)?.[0],
    )
    .find((reason): reason is string => reason != null);
  switch (dominant) {
    case "authentication":
      if (retryLaterReason) {
        return `Could not connect to ${machineName}. ${retryLaterReason}.`;
      }
      return `Could not connect to ${machineName}. ${BRAND.NAME} could not verify the account on that computer. `
        + `Open ${BRAND.NAME} there and check that it is signed in to the same ${BRAND.NAME} account, then try again.`;
    case "pairing":
      return `Could not connect to ${machineName}. Its saved pairing for this device is no longer valid. `
        + "Pair it again, then try again.";
    case "identity":
      return `Could not verify the identity of ${machineName}. Check that its account entry is current, `
        + "then try again.";
    case "capability":
    case "protocol":
      return `Could not connect to ${machineName}. Update ${BRAND.NAME} on that computer, then try again.`;
    case "superseded":
      return `Another connection to ${machineName} took over. Try again.`;
    case "timeout":
      return `Could not connect to ${machineName} in time. Make sure ${BRAND.NAME} is open on that computer, `
        + "then try again.";
    case "unreachable":
      return `Could not reach ${machineName}. Make sure it's awake and ${BRAND.NAME} is open, then try again.`;
    default:
      return `Could not connect to ${machineName}. Open ${BRAND.NAME} on that computer and try again.`;
  }
}

function nowIso(): string {
  return new Date().toISOString();
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function requiredString(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function throwIfAborted(signal: AbortSignal | undefined): void {
  if (!signal?.aborted) return;
  throw signal.reason instanceof Error
    ? signal.reason
    : new Error("Sync connection cancelled.");
}

function coerceHostIdentity(value: unknown): SyncPairingHostIdentity | null {
  if (!isRecord(value)) return null;
  const deviceId = requiredString(value.deviceId);
  const siteId = requiredString(value.siteId);
  const name = requiredString(value.name);
  const platform = value.platform;
  const deviceType = value.deviceType;
  if (!deviceId || !siteId || !name) return null;
  if (
    platform !== "macOS"
    && platform !== "linux"
    && platform !== "windows"
    && platform !== "iOS"
    && platform !== "unknown"
  ) return null;
  if (
    deviceType !== "desktop"
    && deviceType !== "phone"
    && deviceType !== "vps"
    && deviceType !== "browser"
    && deviceType !== "unknown"
  ) return null;
  return { deviceId, siteId, name, platform, deviceType };
}

function coerceMachine(value: unknown): DesktopPairedMachineCredentials | null {
  if (!isRecord(value) || value.version !== 1) return null;
  const hostIdentity = coerceHostIdentity(value.hostIdentity);
  const deviceId = requiredString(value.deviceId);
  const siteId = requiredString(value.siteId);
  const deviceName = requiredString(value.deviceName);
  const secret = requiredString(value.secret);
  const dpopPrivateKey = requiredString(value.dpopPrivateKey);
  const dpopPublicKey = requiredString(value.dpopPublicKey);
  const createdAt = requiredString(value.createdAt);
  const updatedAt = requiredString(value.updatedAt);
  const endpoints = Array.isArray(value.endpoints)
    ? [...new Set(value.endpoints.flatMap((entry) => {
        if (typeof entry !== "string" || !entry.trim()) return [];
        try {
          return [normalizeSyncEndpoint(entry)];
        } catch {
          return [];
        }
      }))]
    : [];
  const relayUrl = requiredString(value.relayUrl);
  const endpointStates = coerceEndpointStates(value.endpointStates, endpoints);
  if (
    !hostIdentity
    || !deviceId
    || !siteId
    || !deviceName
    || !secret
    || !dpopPrivateKey
    || !dpopPublicKey
    || !createdAt
    || !updatedAt
    || endpoints.length === 0
  ) return null;
  return {
    version: 1,
    hostIdentity,
    machineKey: requiredString(value.machineKey),
    accountOwnerUserId: requiredString(value.accountOwnerUserId),
    deviceId,
    siteId,
    deviceName,
    secret,
    dpopPrivateKey,
    dpopPublicKey,
    endpoints,
    relayUrl,
    endpointStates,
    createdAt,
    updatedAt,
  };
}

function coerceEndpointStates(
  value: unknown,
  endpoints: string[],
): DesktopPairedMachineEndpointState[] {
  const stateByEndpoint = new Map<string, {
    lastSucceededAt: number | null;
    lastFailedAt: number | null;
    consecutiveFailures: number;
    lastDiscoveredAt: number | null;
  }>();
  if (Array.isArray(value)) {
    for (const entry of value) {
      if (!isRecord(entry)) continue;
      const rawEndpoint = requiredString(entry.endpoint);
      if (!rawEndpoint) continue;
      let endpoint: string;
      try {
        endpoint = normalizeSyncEndpoint(rawEndpoint);
      } catch {
        continue;
      }
      const lastSucceededAt = typeof entry.lastSucceededAt === "number"
        && Number.isFinite(entry.lastSucceededAt)
        ? entry.lastSucceededAt
        : null;
      const lastDiscoveredAt = typeof entry.lastDiscoveredAt === "number"
        && Number.isFinite(entry.lastDiscoveredAt)
        ? entry.lastDiscoveredAt
        : null;
      const lastFailedAt = typeof entry.lastFailedAt === "number"
        && Number.isFinite(entry.lastFailedAt)
        ? entry.lastFailedAt
        : null;
      const consecutiveFailures = typeof entry.consecutiveFailures === "number"
        && Number.isInteger(entry.consecutiveFailures)
        && entry.consecutiveFailures > 0
        ? entry.consecutiveFailures
        : 0;
      const current = stateByEndpoint.get(endpoint);
      const mergedLastSucceededAt = Math.max(
        current?.lastSucceededAt ?? 0,
        lastSucceededAt ?? 0,
      ) || null;
      const useIncomingFailure = (lastFailedAt ?? 0) >= (current?.lastFailedAt ?? 0);
      const mergedLastFailedAt = useIncomingFailure
        ? lastFailedAt
        : current?.lastFailedAt ?? null;
      const mergedConsecutiveFailures = useIncomingFailure
        ? consecutiveFailures
        : current?.consecutiveFailures ?? 0;
      stateByEndpoint.set(endpoint, {
        lastSucceededAt: mergedLastSucceededAt,
        lastFailedAt: mergedLastSucceededAt != null
          && mergedLastSucceededAt >= (mergedLastFailedAt ?? 0)
          ? null
          : mergedLastFailedAt,
        consecutiveFailures: mergedLastSucceededAt != null
          && mergedLastSucceededAt >= (mergedLastFailedAt ?? 0)
          ? 0
          : mergedConsecutiveFailures,
        lastDiscoveredAt: Math.max(
          current?.lastDiscoveredAt ?? 0,
          lastDiscoveredAt ?? 0,
        ) || null,
      });
    }
  }
  for (const endpoint of endpoints) {
    if (!stateByEndpoint.has(endpoint)) {
      stateByEndpoint.set(endpoint, {
        lastSucceededAt: null,
        lastFailedAt: null,
        consecutiveFailures: 0,
        lastDiscoveredAt: null,
      });
    }
  }
  return [...stateByEndpoint].map(([endpoint, state]) => ({
    endpoint,
    lastSucceededAt: state.lastSucceededAt,
    ...(state.lastFailedAt != null
      ? {
          lastFailedAt: state.lastFailedAt,
          consecutiveFailures: state.consecutiveFailures,
        }
      : {}),
    ...(state.lastDiscoveredAt != null
      ? { lastDiscoveredAt: state.lastDiscoveredAt }
      : {}),
  }));
}

function mergeEndpointStates(
  endpoints: string[],
  ...stateLists: Array<DesktopPairedMachineEndpointState[] | null | undefined>
): DesktopPairedMachineEndpointState[] {
  return coerceEndpointStates(stateLists.flat(), endpoints);
}

function hostIdentityFromPeer(
  peer: SyncPeerMetadata | null | undefined,
): SyncPairingHostIdentity {
  if (!peer) throw new Error("Paired sync host did not provide an identity.");
  const deviceId = requiredString(peer?.deviceId);
  const siteId = requiredString(peer?.siteId);
  const name = requiredString(peer?.deviceName);
  if (!deviceId || !siteId || !name) {
    throw new Error("Paired sync host did not provide a valid identity.");
  }
  return {
    deviceId,
    siteId,
    name,
    platform: peer.platform,
    deviceType: peer.deviceType,
  };
}

export function generateDesktopDpopKeyPair(): { privateKey: string; publicKey: string } {
  const pair = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const jwk = pair.publicKey.export({ format: "jwk" }) as { x?: string; y?: string };
  if (!jwk.x || !jwk.y) throw new Error("Could not export the desktop pairing public key.");
  return {
    privateKey: pair.privateKey.export({
      format: "der",
      type: "pkcs8",
    }).toString("base64"),
    publicKey: Buffer.concat([
      Buffer.from([0x04]),
      Buffer.from(jwk.x, "base64url"),
      Buffer.from(jwk.y, "base64url"),
    ]).toString("base64"),
  };
}

function machineKeyFromEndpoint(endpoint: string): string | null {
  try {
    const segments = new URL(endpoint).pathname.split("/").filter(Boolean);
    const connectIndex = segments.lastIndexOf("connect");
    return connectIndex >= 0 && segments[connectIndex + 1]
      ? decodeURIComponent(segments[connectIndex + 1]!)
      : null;
  } catch {
    return null;
  }
}

function uniqueEndpoints(...values: Array<string | null | undefined>): string[] {
  const normalized: string[] = [];
  const seen = new Set<string>();
  for (const value of values) {
    if (!value?.trim()) continue;
    let endpoint: string;
    try {
      endpoint = normalizeSyncEndpoint(value);
    } catch {
      continue;
    }
    if (seen.has(endpoint)) continue;
    seen.add(endpoint);
    normalized.push(endpoint);
  }
  return normalized;
}

export class DesktopPairedMachineStore {
  readonly path: string;
  /** True when no `filePath` was passed, so the path is the live machine home. */
  private readonly usesDefaultMachineHome: boolean;

  constructor(options: { filePath?: string } = {}) {
    this.usesDefaultMachineHome = !options.filePath;
    this.path = options.filePath
      ?? path.join(resolveMachineAdeLayout().secretsDir, STORE_FILE_NAME);
  }

  list(): DesktopPairedMachineCredentials[] {
    return this.read().machines;
  }

  get(hostDeviceIdOrMachineKey: string): DesktopPairedMachineCredentials | null {
    const id = hostDeviceIdOrMachineKey.trim();
    if (!id) return null;
    return this.list().find((machine) =>
      machine.hostIdentity.deviceId === id || machine.machineKey === id
    ) ?? null;
  }

  getForReference(ref: {
    hostIdentity: string;
    machineKey?: string | null;
  }): DesktopPairedMachineCredentials | null {
    return this.get(ref.hostIdentity)
      ?? (ref.machineKey ? this.get(ref.machineKey) : null);
  }

  save(
    credentials: DesktopPairedMachineCredentials,
    options: { replaceConnectionMetadata?: boolean } = {},
  ): DesktopPairedMachineCredentials {
    const machine = coerceMachine(credentials);
    if (!machine) throw new Error("Desktop paired machine credentials are invalid.");
    const file = this.read();
    const existing = file.machines.find((entry) =>
      entry.hostIdentity.deviceId === machine.hostIdentity.deviceId
      || (machine.machineKey && entry.machineKey === machine.machineKey)
    );
    const accountOwnerUserId = Object.prototype.hasOwnProperty.call(
      credentials,
      "accountOwnerUserId",
    )
      ? requiredString(credentials.accountOwnerUserId)
      : existing?.accountOwnerUserId ?? null;
    const saved: DesktopPairedMachineCredentials = {
      ...machine,
      accountOwnerUserId,
      createdAt: existing?.createdAt ?? machine.createdAt,
      updatedAt: nowIso(),
      endpoints: options.replaceConnectionMetadata
        ? uniqueEndpoints(...machine.endpoints)
        : uniqueEndpoints(...machine.endpoints, ...(existing?.endpoints ?? [])),
      relayUrl: options.replaceConnectionMetadata
        ? machine.relayUrl ?? null
        : machine.relayUrl ?? existing?.relayUrl ?? null,
    };
    saved.endpointStates = mergeEndpointStates(
      saved.endpoints,
      options.replaceConnectionMetadata
        ? machine.endpointStates?.filter((state) =>
            saved.endpoints.includes(state.endpoint)
          )
        : machine.endpointStates,
      options.replaceConnectionMetadata ? undefined : existing?.endpointStates,
    );
    this.write({
      version: 1,
      machines: [
        saved,
        ...file.machines.filter((entry) =>
          entry.hostIdentity.deviceId !== saved.hostIdentity.deviceId
          && (!saved.machineKey || entry.machineKey !== saved.machineKey)
        ),
      ],
    });
    return saved;
  }

  remove(hostDeviceIdOrMachineKey: string): boolean {
    const id = hostDeviceIdOrMachineKey.trim();
    if (!id) return false;
    const lowerId = id.toLowerCase();
    const file = this.read();
    const machines = file.machines.filter((machine) =>
      machine.hostIdentity.deviceId !== id
      && machine.machineKey?.trim().toLowerCase() !== lowerId
    );
    if (machines.length === file.machines.length) return false;
    this.write({ version: 1, machines });
    return true;
  }

  removeAccountOwned(ownerUserIdValue: string): DesktopPairedMachineCredentials[] {
    const ownerUserId = ownerUserIdValue.trim();
    if (!ownerUserId) return [];
    const file = this.read();
    const removed = file.machines.filter(
      (machine) => machine.accountOwnerUserId === ownerUserId,
    );
    if (removed.length === 0) return [];
    this.write({
      version: 1,
      machines: file.machines.filter(
        (machine) => machine.accountOwnerUserId !== ownerUserId,
      ),
    });
    return removed;
  }

  /** Forgets every pairing (a sign-out). Returns what was removed. */
  removeAll(): DesktopPairedMachineCredentials[] {
    const file = this.read();
    if (file.machines.length === 0) return [];
    this.write({ version: 1, machines: [] });
    return file.machines;
  }

  pruneAccountOwned(
    currentOwnerUserIdValue: string | null,
  ): DesktopPairedMachineCredentials[] {
    const currentOwnerUserId = currentOwnerUserIdValue?.trim() || null;
    const file = this.read();
    const removed = file.machines.filter((machine) =>
      machine.accountOwnerUserId != null
      && machine.accountOwnerUserId !== currentOwnerUserId
    );
    if (removed.length === 0) return [];
    const removedHostIds = new Set(
      removed.map((machine) => machine.hostIdentity.deviceId),
    );
    this.write({
      version: 1,
      machines: file.machines.filter(
        (machine) => !removedHostIds.has(machine.hostIdentity.deviceId),
      ),
    });
    return removed;
  }

  markEndpointSucceeded(
    hostDeviceIdOrMachineKey: string,
    endpointValue: string,
    nowMs = Date.now(),
  ): DesktopPairedMachineCredentials {
    const machine = this.get(hostDeviceIdOrMachineKey);
    if (!machine) throw pairedMachineNotFoundError();
    const endpoint = normalizeSyncEndpoint(endpointValue);
    const endpoints = uniqueEndpoints(endpoint, ...machine.endpoints);
    return this.save({
      ...machine,
      endpoints,
      endpointStates: mergeEndpointStates(
        endpoints,
        machine.endpointStates,
        [{ endpoint, lastSucceededAt: nowMs }],
      ),
    });
  }

  /**
   * Drop an endpoint that provably belongs to a different machine.
   *
   * The endpoint set is otherwise append-only: `markEndpointFailed` re-adds the
   * address it is recording a failure for, and a failing address stays in the
   * list, demoted, until it answers or mDNS sees it after that failure. So a
   * neighbour's Tailscale name that once landed in this record (an mDNS advert
   * keyed on an unverified TXT device id, or a directory endpoint that never got
   * dialled) would be dialled on every connect. When
   * the handshake proves the address answers as some *other* host, the only
   * correct move is to forget it. The record's own endpoint always survives so
   * a machine can never be left with nothing to dial.
   */
  forgetEndpoint(
    hostDeviceIdOrMachineKey: string,
    endpointValue: string,
  ): DesktopPairedMachineCredentials {
    const machine = this.get(hostDeviceIdOrMachineKey);
    if (!machine) throw pairedMachineNotFoundError();
    const endpoint = normalizeSyncEndpoint(endpointValue);
    const endpoints = machine.endpoints.filter((value) => value !== endpoint);
    if (endpoints.length === 0 || endpoints.length === machine.endpoints.length) {
      return machine;
    }
    return this.save(
      {
        ...machine,
        endpoints,
        relayUrl: machine.relayUrl === endpoint ? null : machine.relayUrl,
        endpointStates: (machine.endpointStates ?? []).filter(
          (state) => state.endpoint !== endpoint,
        ),
      },
      { replaceConnectionMetadata: true },
    );
  }

  markEndpointFailed(
    hostDeviceIdOrMachineKey: string,
    endpointValue: string,
    nowMs = Date.now(),
  ): DesktopPairedMachineCredentials {
    const machine = this.get(hostDeviceIdOrMachineKey);
    if (!machine) throw pairedMachineNotFoundError();
    const endpoint = normalizeSyncEndpoint(endpointValue);
    const endpoints = uniqueEndpoints(endpoint, ...machine.endpoints);
    const previous = machine.endpointStates?.find(
      (state) => state.endpoint === endpoint,
    );
    return this.save({
      ...machine,
      endpoints,
      endpointStates: mergeEndpointStates(
        endpoints,
        machine.endpointStates,
        [{
          endpoint,
          lastSucceededAt: previous?.lastSucceededAt ?? null,
          lastFailedAt: nowMs,
          consecutiveFailures: (previous?.consecutiveFailures ?? 0) + 1,
        }],
      ),
    });
  }

  markEndpointsDiscovered(
    hostDeviceIdOrMachineKey: string,
    endpointValues: string[],
    nowMs = Date.now(),
  ): DesktopPairedMachineCredentials {
    const machine = this.get(hostDeviceIdOrMachineKey);
    if (!machine) throw pairedMachineNotFoundError();
    const discoveredEndpoints = uniqueEndpoints(...endpointValues);
    const endpoints = uniqueEndpoints(...discoveredEndpoints, ...machine.endpoints);
    return this.save({
      ...machine,
      endpoints,
      endpointStates: mergeEndpointStates(
        endpoints,
        machine.endpointStates,
        discoveredEndpoints.map((endpoint) => ({
          endpoint,
          lastSucceededAt: null,
          lastDiscoveredAt: nowMs,
        })),
      ),
    });
  }

  async pairWithMachine(
    endpointValue: string,
    pinValue: string,
    deviceNameValue: string,
    options: PairWithMachineOptions = {},
  ): Promise<DesktopPairedMachineCredentials> {
    const endpoint = normalizeSyncEndpoint(endpointValue);
    const pin = pinValue.trim();
    const deviceName = deviceNameValue.trim();
    if (!/^\d{6}$/.test(pin)) throw new Error("Pairing PIN must contain exactly 6 digits.");
    if (!deviceName) throw new Error("Desktop device name is required.");

    const keys = generateDesktopDpopKeyPair();
    // Re-pairing the same machine must reuse this desktop's existing pairing
    // identity. The host keys its pairing records by this device id and upserts
    // on re-pair, so minting a fresh one instead leaves behind a record the host
    // can never match again — one orphaned, still-valid secret per re-pair,
    // forever.
    //
    // Reusing the id used to mean a re-pair destroyed the working secret before
    // this client could persist the replacement (which it only does after
    // `hello_ok`), so a drop in between needed another manual re-pair. The host
    // now stages a re-pair instead: the existing secret stays live and the
    // replacement is promoted by the first hello that authenticates with it, so
    // a drop in that window leaves BOTH ends still holding the old, still-valid
    // secret. See `writeNewPairingRecord` in
    // apps/ade-cli/src/services/sync/syncPairingStore.ts.
    //
    // The hello that reports the host identity arrives after the pairing request
    // that carries this id, so the prior record has to be recovered up front:
    // by the host the caller is aiming at, else the relay machine key. Both
    // identify a HOST. Matching on a saved endpoint deliberately is not an
    // option — a bare LAN address is not a host identity, so DHCP handing
    // 192.168.1.240 to a different Mac would hand that Mac the identity this
    // desktop uses with the first one.
    const endpointMachineKey = machineKeyFromEndpoint(endpoint);
    const existing = (options.hostDeviceId?.trim()
      ? this.get(options.hostDeviceId.trim())
      : null)
      ?? (endpointMachineKey ? this.get(endpointMachineKey) : null)
      ?? null;
    const localDeviceId = existing?.deviceId ?? randomUUID();
    const siteId = existing?.siteId ?? randomUUID();
    const createdAt = nowIso();
    const connection = await openSyncEnvelopeConnection({
      endpoint,
      connectTimeoutMs: options.connectTimeoutMs,
      signal: options.signal,
      createWebSocket: options.createWebSocket,
    });
    try {
      const pairingRequestId = `pair-${randomUUID()}`;
      const pairingResponse = waitForSyncEnvelope(
        connection,
        (envelope) => envelope.type === "pairing_result"
          && envelope.requestId === pairingRequestId,
        options.pairingTimeoutMs ?? DEFAULT_PAIRING_TIMEOUT_MS,
        options.signal,
      );
      try {
        connection.send("pairing_request", {
          code: pin,
          peer: {
            deviceId: localDeviceId,
            deviceName,
            platform: process.platform === "darwin"
              ? "macOS"
              : process.platform === "win32"
                ? "windows"
                : process.platform === "linux"
                  ? "linux"
                  : "unknown",
            deviceType: "desktop",
            siteId,
            dbVersion: 0,
          },
          dpopPublicKey: keys.publicKey,
          ...(options.relayAccountToken
            ? { relayAccountToken: options.relayAccountToken }
            : {}),
          ...(options.runtimeHostGrant
            ? { runtimeHostGrant: options.runtimeHostGrant }
            : {}),
        }, pairingRequestId);
      } catch (error) {
        void pairingResponse.catch(() => {});
        throw error;
      }
      const pairingEnvelope = await pairingResponse;
      const pairing = pairingEnvelope.payload as SyncPairingResultPayload;
      if (!pairing?.ok) {
        throw new Error(pairing?.error?.message?.trim() || "Pairing request failed.");
      }
      const returnedDeviceId = requiredString(pairing.deviceId);
      if (returnedDeviceId && returnedDeviceId !== localDeviceId) {
        throw new Error("Pairing host returned credentials for a different device id.");
      }
      const deviceId = returnedDeviceId ?? localDeviceId;
      const secret = requiredString(pairing.secret);
      if (!secret) throw new Error("Pairing host did not return a device secret.");

      const provisional: DesktopPairedMachineCredentials = {
        version: 1,
        hostIdentity: {
          deviceId: "pending",
          siteId: "pending",
          name: "pending",
          platform: "unknown",
          deviceType: "unknown",
        },
        machineKey: machineKeyFromEndpoint(endpoint),
        accountOwnerUserId: null,
        deviceId,
        siteId,
        deviceName,
        secret,
        dpopPrivateKey: keys.privateKey,
        dpopPublicKey: keys.publicKey,
        endpoints: [endpoint],
        createdAt,
        updatedAt: createdAt,
      };

      const helloRequestId = `hello-${randomUUID()}`;
      const helloResponse = waitForSyncEnvelope(
        connection,
        (envelope) => envelope.requestId === helloRequestId
          && (envelope.type === "hello_ok" || envelope.type === "hello_error"),
        options.pairingTimeoutMs ?? DEFAULT_PAIRING_TIMEOUT_MS,
        options.signal,
      );
      try {
        connection.send(
          "hello",
          buildDesktopPairedHello(provisional, {
            appVersion: options.appVersion,
            relayAccountToken: options.relayAccountToken,
          }),
          helloRequestId,
        );
      } catch (error) {
        void helloResponse.catch(() => {});
        throw error;
      }
      const helloEnvelope = await helloResponse;
      if (helloEnvelope.type === "hello_error") {
        const payload = helloEnvelope.payload as { message?: unknown };
        throw new Error(
          typeof payload?.message === "string" && payload.message.trim()
            ? payload.message.trim()
            : "The host rejected the new desktop pairing.",
        );
      }
      const hello = helloEnvelope.payload as PairedRuntimeHelloOkPayload;
      const hostIdentity = hostIdentityFromPeer(hello.brain);
      const endpoints = uniqueEndpoints(endpoint, hello.cloudRelayWssUrl);
      return this.save({
        ...provisional,
        hostIdentity,
        machineKey: provisional.machineKey
          ?? (hello.cloudRelayWssUrl ? machineKeyFromEndpoint(hello.cloudRelayWssUrl) : null),
        endpoints,
        relayUrl: hello.cloudRelayWssUrl ?? null,
        endpointStates: endpoints.map((candidate) => ({
          endpoint: candidate,
          lastSucceededAt: candidate === endpoint ? Date.now() : null,
        })),
      });
    } finally {
      connection.close(1000, "Desktop pairing finished.");
    }
  }

  async pairWithAccountMachine(
    machine: AdeAccountMachine,
    accountTokenValue: string,
    deviceNameValue: string,
    options: PairWithAccountMachineOptions,
  ): Promise<DesktopPairedMachineCredentials> {
    const accountToken = accountTokenValue.trim();
    const accountOwnerUserId = options.accountOwnerUserId.trim();
    const deviceName = deviceNameValue.trim();
    const expectedHostDeviceId = machine.deviceId?.trim() ?? "";
    if (!accountToken) throw new Error(`${BRAND.NAME} account sign-in is required.`);
    if (!accountOwnerUserId) throw new Error(`${BRAND.NAME} account identity is required.`);
    if (!deviceName) throw new Error("Desktop device name is required.");
    if (!expectedHostDeviceId) throw new Error("The account machine is missing a stable device id.");

    const hasDirectoryPubkey = typeof machine.pubkey === "string";
    const hostSigningPublicKey = hasDirectoryPubkey
      ? parseDirectoryEd25519PublicKey(machine.pubkey!)
      : null;
    const adoptionRoutes = accountMachineAdoptionRoutes(
      machine,
      options.relayBaseUrls,
    );
    const accountAuthenticationRoutes = hostSigningPublicKey
      ? adoptionRoutes
      : adoptionRoutes.filter((route) => route.kind === "relay");
    if (!hostSigningPublicKey && accountAuthenticationRoutes.length === 0) {
      throw new Error("That machine has no directory-verified WSS relay route for account authentication.");
    }
    const pairedEndpoints = accountMachinePairedSyncEndpoints(
      machine,
      options.relayBaseUrls,
    );
    if (accountAuthenticationRoutes.length === 0) {
      throw new Error("That machine has no directory-verified sync route for account authentication.");
    }

    const savedCandidate = this.get(expectedHostDeviceId) ?? this.get(machine.machineKey);
    const existing = savedCandidate?.accountOwnerUserId == null
      || savedCandidate.accountOwnerUserId === accountOwnerUserId
      ? savedCandidate
      : null;
    const keys = existing
      ? { privateKey: existing.dpopPrivateKey, publicKey: existing.dpopPublicKey }
      : generateDesktopDpopKeyPair();
    const localDeviceId = existing?.deviceId ?? randomUUID();
    const siteId = existing?.siteId ?? randomUUID();
    const createdAt = existing?.createdAt ?? nowIso();
    const proofCredentials = {
      deviceId: localDeviceId,
      secret: accountToken,
      dpopPrivateKey: keys.privateKey,
      dpopPublicKey: keys.publicKey,
    };
    const peer: SyncPeerMetadata = {
      deviceId: localDeviceId,
      deviceName,
      platform: process.platform === "darwin"
        ? "macOS"
        : process.platform === "win32"
          ? "windows"
          : process.platform === "linux"
            ? "linux"
            : "unknown",
      deviceType: "desktop",
      siteId,
      dbVersion: 0,
      capabilities: [],
      ...(options.appVersion?.trim() ? { appVersion: options.appVersion.trim() } : {}),
    };
    const correlationId = randomUUID();
    const failures: AccountMachineAdoptionFailure[] = [];
    const hasRelayRoute = accountAuthenticationRoutes.some((route) => route.kind === "relay");
    for (const route of accountAuthenticationRoutes) {
      throwIfAborted(options.signal);
      const routeStartedAt = Date.now();
      if (route.kind !== "relay" && !hostSigningPublicKey) {
        throw new Error(
          "Refusing to send plaintext account authentication over a direct route.",
        );
      }
      emitAccountMachineAdoptionStage(options.onStage, {
        kind: route.kind,
        phase: "connecting",
      });
      let connection: SyncEnvelopeConnection;
      try {
        connection = await openSyncEnvelopeConnection({
          endpoint: route.endpoint,
          connectTimeoutMs: route.kind !== "relay" && hasRelayRoute
            ? Math.min(options.connectTimeoutMs ?? DIRECT_ADOPTION_ROUTE_CONNECT_TIMEOUT_MS, DIRECT_ADOPTION_ROUTE_CONNECT_TIMEOUT_MS)
            : options.connectTimeoutMs,
          signal: options.signal,
          createWebSocket: options.createWebSocket,
          ...(route.kind === "relay" ? { correlationId } : {}),
        });
      } catch (error) {
        throwIfAborted(options.signal);
        const failure = {
          route,
          reason: error instanceof Error ? error.message : String(error),
          helloCode: null,
          hostCode: null,
        };
        failures.push(failure);
        logAccountRouteFailure(options.logger, failure, Date.now() - routeStartedAt);
        continue;
      }
      try {
        let adoptSessionKey: Buffer | null = null;
        let adoptAead: AdoptChannelAead = "chacha20-poly1305";
        let clientSupportedAeads: AdoptChannelAead[] = [];
        if (hostSigningPublicKey) {
          const challengeRequestId = `challenge-${randomUUID()}`;
          const nonce = randomBytes(32);
          const nonceBase64 = nonce.toString("base64");
          const clientEphemeral = generateX25519EphemeralKeyPair();
          const clientEphemeralPublicKey =
            clientEphemeral.publicKeyRaw.toString("base64");
          clientSupportedAeads = supportedAdoptChannelAeads();
          const challengeResponse = waitForSyncEnvelope(
            connection,
            (envelope) => envelope.requestId === challengeRequestId
              && (
                envelope.type === "account_challenge_ok"
                || envelope.type === "account_challenge_error"
              ),
            Math.min(
              ADOPT_CHANNEL_CHALLENGE_TIMEOUT_MS,
              options.pairingTimeoutMs ?? DEFAULT_PAIRING_TIMEOUT_MS,
            ),
            options.signal,
          );
          try {
            connection.send("account_challenge", {
              v: 1,
              nonce: nonceBase64,
              clientEphemeralPublicKey,
              supportedAeads: clientSupportedAeads,
            }, challengeRequestId);
          } catch (error) {
            void challengeResponse.catch(() => {});
            throw error;
          }
          const challengeEnvelope = await challengeResponse;
          if (challengeEnvelope.type === "account_challenge_error") {
            // The host declined to issue a challenge (rate-limit cooldown, an
            // already-active challenge, etc.). This is NOT an identity-proof
            // failure — a MITM cannot forge a valid challenge on any other route
            // either — so surface the host's real reason and fall through to the
            // next route instead of aborting adoption with a misleading
            // "older ADE" identity error.
            const refusal = challengeEnvelope.payload as { message?: unknown; code?: unknown } | null;
            const hostCode = typeof refusal?.code === "string" && refusal.code.trim() ? refusal.code.trim() : null;
            const hostMessage = hostCode === SEALED_ADOPTION_UNAVAILABLE_CODE
              ? SEALED_ADOPTION_UNAVAILABLE_REASON
              : refusal?.message;
            throw new AccountChallengeRefusedError(
              typeof hostMessage === "string" && hostMessage.trim()
                ? boundedInlineText(hostMessage, 200)
                : "The machine declined the account adoption challenge.",
              hostCode,
            );
          }
          const challenge = challengeEnvelope.payload as
            Partial<SyncAccountChallengeOkPayload> | null;
          const hostEphemeralPublicKey = decodeCanonicalBase64(
            challenge?.hostEphemeralPublicKey,
            32,
          );
          const signature = decodeCanonicalBase64(challenge?.signature, 64);
          const challengeHasAead = challenge?.aead !== undefined;
          if (
            challengeHasAead
            && (
              typeof challenge?.aead !== "string"
              || !clientSupportedAeads.includes(challenge.aead as AdoptChannelAead)
            )
          ) {
            throw hostIdentityVerificationError();
          }
          if (challengeHasAead) {
            adoptAead = challenge!.aead as AdoptChannelAead;
          }
          if (
            challenge?.v !== 1
            || challenge.hostDeviceId !== expectedHostDeviceId
            || !Number.isSafeInteger(challenge.ts)
            || Math.abs(Date.now() - Number(challenge.ts))
              > ADOPT_CHANNEL_MAX_CLOCK_SKEW_MS
            || !hostEphemeralPublicKey
            || !signature
          ) {
            throw hostIdentityVerificationError();
          }
          const canonical = buildAdoptChallengeSignatureInput({
            hostDeviceId: challenge.hostDeviceId,
            nonce: nonceBase64,
            clientEphemeralPublicKey,
            hostEphemeralPublicKey: challenge.hostEphemeralPublicKey!,
            ts: challenge.ts!,
            ...(challengeHasAead ? { aead: challenge.aead! } : {}),
          });
          if (!verifyEd25519(hostSigningPublicKey, canonical, signature)) {
            throw hostIdentityVerificationError();
          }
          adoptSessionKey = deriveAdoptSessionKey({
            privateKey: clientEphemeral.privateKey,
            peerPublicKeyRaw: hostEphemeralPublicKey,
            nonce,
          });
          emitAccountMachineAdoptionStage(options.onStage, {
            kind: route.kind,
            phase: "verifying",
          });
        }

        if (route.kind !== "relay" && !adoptSessionKey) {
          throw new Error(
            "Refusing to send plaintext account authentication over a direct route.",
          );
        }
        const accountDpop = createDesktopSyncDpopProof(proofCredentials);
        const legacyAccountAuth = {
          deviceId: localDeviceId,
          accountToken,
          dpop: accountDpop,
          // The secret this desktop already holds for the host. A host that
          // recognizes it keeps it instead of minting a new one, so a reply
          // lost below cannot leave the two ends on different secrets. Only
          // the host that issued it sees it: the record must name that host,
          // and only the sealed channel carries it, because there the host
          // already proved its device id by signing the challenge. Without a
          // directory key (an older host) the host stages a new secret instead.
          ...(adoptSessionKey
            && existing?.secret
            && existing.hostIdentity.deviceId === expectedHostDeviceId
            ? { pairedSecret: existing.secret }
            : {}),
        };
        let sealedAccountAuth: string | null = null;
        if (adoptSessionKey) {
          try {
            if (!clientSupportedAeads.includes(adoptAead)) {
              throw new Error(`Unsupported adoption cipher: ${adoptAead}`);
            }
            sealedAccountAuth = seal(
              adoptSessionKey,
              buildAdoptHelloAad(
                expectedHostDeviceId,
                localDeviceId,
              ),
              Buffer.from(JSON.stringify(legacyAccountAuth), "utf8"),
              undefined,
              adoptAead,
            );
          } catch (error) {
            const reason = error instanceof Error ? error.message : String(error);
            if (
              !clientSupportedAeads.includes(adoptAead)
              || /unknown cipher|unsupported/i.test(reason)
            ) {
              throw new Error(ADOPT_CHANNEL_UPDATE_REQUIRED_ERROR);
            }
            throw error;
          }
        }
        const hello: SyncHelloPayload = {
          peer,
          auth: adoptSessionKey
            ? {
                kind: "account_sealed",
                v: 1,
                deviceId: localDeviceId,
                sealed: sealedAccountAuth!,
              }
            : {
                kind: "account",
                ...legacyAccountAuth,
              },
        };
        const requestId = `account-${randomUUID()}`;
        const response = waitForSyncEnvelope(
          connection,
          (envelope) => envelope.requestId === requestId
            && (envelope.type === "hello_ok" || envelope.type === "hello_error"),
          options.pairingTimeoutMs ?? DEFAULT_PAIRING_TIMEOUT_MS,
          options.signal,
        );
        connection.send("hello", hello, requestId);
        const envelope = await response;
        if (envelope.type === "hello_error") {
          const payload = envelope.payload as Partial<SyncHelloErrorPayload> | null;
          throw new AccountMachineHelloRejectedError(
            typeof payload?.message === "string" && payload.message.trim()
              ? payload.message.trim()
              : "Account authentication was rejected.",
            typeof payload?.code === "string"
              ? payload.code as SyncHelloErrorPayload["code"]
              : null,
          );
        }
        let helloOk: PairedRuntimeHelloOkPayload;
        if (adoptSessionKey) {
          const sealedHelloOk = envelope.payload as {
            v?: unknown;
            sealed?: unknown;
          } | null;
          if (
            sealedHelloOk?.v !== 1
            || typeof sealedHelloOk.sealed !== "string"
          ) {
            throw hostIdentityVerificationError();
          }
          try {
            helloOk = JSON.parse(unseal(
              adoptSessionKey,
              buildAdoptHelloOkAad(
                expectedHostDeviceId,
                localDeviceId,
              ),
              sealedHelloOk.sealed,
              adoptAead,
            ).toString("utf8")) as PairedRuntimeHelloOkPayload;
          } catch {
            throw hostIdentityVerificationError();
          }
        } else {
          helloOk = envelope.payload as PairedRuntimeHelloOkPayload;
        }
        const hostIdentity = hostIdentityFromPeer(helloOk.brain);
        if (hostIdentity.deviceId !== expectedHostDeviceId) {
          throw new Error("Account machine endpoint identity did not match the directory record.");
        }
        const pairing = resolveAccountHelloPairing({
          accountPairing: helloOk.accountPairing,
          existingPairing: existing
            ? { deviceId: existing.deviceId, secret: existing.secret }
            : null,
          expectedDeviceId: localDeviceId,
        });
        if (!pairing) {
          throw new Error("Account-authenticated host did not provide or recognize paired credentials.");
        }
        const savedEndpoints = uniqueEndpoints(
          route.endpoint,
          ...pairedEndpoints,
          helloOk.cloudRelayWssUrl,
        );
        if (
          options.authorizeAccountCommit
          && !await options.authorizeAccountCommit(accountOwnerUserId)
        ) {
          throw new AccountPairingAuthorizationError(
            `Your ${BRAND.NAME} account changed before this machine could be saved.`,
          );
        }
        const saved = this.save({
          version: 1,
          hostIdentity,
          machineKey: machine.machineKey,
          accountOwnerUserId: existing?.accountOwnerUserId == null && existing
            ? null
            : accountOwnerUserId,
          deviceId: localDeviceId,
          siteId,
          deviceName,
          secret: pairing.secret,
          dpopPrivateKey: keys.privateKey,
          dpopPublicKey: keys.publicKey,
          endpoints: savedEndpoints,
          relayUrl: helloOk.cloudRelayWssUrl ?? null,
          endpointStates: savedEndpoints.map((candidate) => ({
            endpoint: candidate,
            lastSucceededAt: candidate === route.endpoint ? Date.now() : null,
          })),
          createdAt,
          updatedAt: nowIso(),
        });
        options.logger?.info("account.pair.route_ok", {
          route: route.kind,
          durationMs: Date.now() - routeStartedAt,
        });
        return saved;
      } catch (error) {
        throwIfAborted(options.signal);
        if (error instanceof AccountPairingAuthorizationError) throw error;
        if (error instanceof AccountHostIdentityVerificationError) {
          throw error;
        }
        const failure = {
          route,
          reason: error instanceof Error ? error.message : String(error),
          helloCode: error instanceof AccountMachineHelloRejectedError
            ? error.helloCode
            : null,
          hostCode: error instanceof AccountChallengeRefusedError ? error.hostCode : null,
        };
        failures.push(failure);
        logAccountRouteFailure(options.logger, failure, Date.now() - routeStartedAt);
      } finally {
        connection.close(1000, "Account pairing finished.");
      }
    }
    console.warn("[account] Account machine adoption failed on every route.", {
      correlationId,
      attempts: failures.slice(0, MAX_ROUTE_ATTEMPTS).map((failure) => ({
        kind: failure.route.kind,
        host: accountMachineAdoptionRouteHost(failure.route),
        failure: classifyAccountMachineAdoptionFailure(failure),
        ...(failure.helloCode ? { helloCode: failure.helloCode } : {}),
        ...(failure.hostCode ? { hostCode: failure.hostCode } : {}),
        reason: boundedInlineText(failure.reason, 200),
      })),
      omittedAttemptCount: Math.max(0, failures.length - MAX_ROUTE_ATTEMPTS),
    });
    // The route list is diagnostic data, not a headline. Keep it in the bounded
    // warning above and give the account row one target-specific next step.
    const failure = new Error(accountMachineAdoptionFailureMessage(machine, failures));
    // A computer that is asleep, offline or has ADE closed is the network's
    // answer; the message tells the user what to do. Only when every route
    // failed that way: one that reached the host and then failed here (a save
    // refused, an unknown error) is still ADE's.
    const kinds = failures.map(classifyAccountMachineAdoptionFailure);
    const isNetwork = (kind: RemoteRuntimeConnectionAttemptFailure) => kind === "timeout" || kind === "unreachable";
    if (kinds.length > 0 && kinds.every(isNetwork)) throw markExpected(failure, "network");
    // The host answered and said why, with the next step: an older ADE there
    // (an update, or a host that cannot adopt without a project), or a
    // computer signed out of the account. Every other route only failed to
    // reach it. A verification the host could not complete stays reported.
    const answered = kinds.filter((kind) => !isNetwork(kind));
    const allAnswered = (kind: RemoteRuntimeConnectionAttemptFailure) => answered.length > 0 && answered.every((each) => each === kind);
    if (allAnswered("protocol")) throw markExpected(failure, "environment");
    if (allAnswered("authentication") && failures.every((attempt) =>
      isNetwork(classifyAccountMachineAdoptionFailure(attempt)) || accountMachineTargetIsSignedOut(attempt))) {
      throw markExpected(failure, "user");
    }
    throw failure;
  }

  private read(): DesktopPairedMachinesFile {
    try {
      const parsed = JSON.parse(fs.readFileSync(this.path, "utf8")) as unknown;
      if (!isRecord(parsed) || !Array.isArray(parsed.machines)) {
        return { version: 1, machines: [] };
      }
      return {
        version: 1,
        machines: parsed.machines
          .map(coerceMachine)
          .filter((machine): machine is DesktopPairedMachineCredentials => machine != null),
      };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        return { version: 1, machines: [] };
      }
      throw error;
    }
  }

  private write(file: DesktopPairedMachinesFile): void {
    // A unit test run outside the package setup (no ADE_HOME) that forgets to
    // pass its own store would otherwise rewrite the developer's real pairings.
    if (
      this.usesDefaultMachineHome
      && process.env.VITEST
      && !process.env.ADE_HOME?.trim()
      && !process.env.DAEX_HOME?.trim()
    ) {
      throw new Error(
        "Refusing to write the live ~/.ade/secrets/desktop-paired-machines.json under Vitest: "
          + "set ADE_HOME (run from apps/desktop so src/test/setup.ts applies) or pass an explicit pairedStore/filePath.",
      );
    }
    const dir = path.dirname(this.path);
    // The file holds machine tokens and mode 0600 means nothing on Windows: the
    // folder gets an owner-only ACL (once per process), so the writer's temp
    // file is private from its first byte. A failed ACL keeps the pairing.
    try {
      ensurePrivateDirectory(dir);
    } catch (error) {
      captureError(error, { level: "warning", fingerprint: ["private_file_acl", "paired_machines"] });
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    }
    // The shared writer waits out the antivirus or indexer that holds a
    // just-written file on Windows; a bare rename failed there with EPERM.
    writeFileAtomic(this.path, `${JSON.stringify(file, null, 2)}\n`, { mode: 0o600, renameOnly: true });
  }
}

export async function pairWithMachine(
  endpoint: string,
  pin: string,
  deviceName: string,
  options: PairWithMachineOptions & { store?: DesktopPairedMachineStore } = {},
): Promise<DesktopPairedMachineCredentials> {
  const { store = new DesktopPairedMachineStore(), ...connectionOptions } = options;
  return await store.pairWithMachine(endpoint, pin, deviceName, connectionOptions);
}
