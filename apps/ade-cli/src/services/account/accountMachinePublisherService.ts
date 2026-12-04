import { isPresetSourceAvailableLocally } from "../../../../desktop/src/main/services/chat/harnessRouteCatalog";
import { ACCOUNT_PROJECTS_CURSOR_FIELD } from "../../../../account-directory/src/accountProjects/contract";
import { sign as cryptoSign } from "node:crypto";
import os from "node:os";
import path from "node:path";
import {
  competingSyncHostSkipReason,
  createSyncAccountDirectoryHealth,
  MAX_ADE_HOME_DISPLAY_CHARS,
  type AccountPublishFailureCause,
  type AdeAccountMachineEndpoint,
  type CompetingSyncHostOwner,
  type AdeInstallChannel,
  type SyncAccountDirectoryFailedLeg,
  type SyncAccountDirectoryHealth,
  type SyncAccountDirectoryLegDurations,
  type SyncRoleSnapshot,
  type SyncRouteHealth,
} from "../../../../desktop/src/shared/types";
import type { ProductAnalyticsCapture } from "../../../../desktop/src/shared/types/productAnalytics";
import {
  toMachinePowerRecord,
  type MachinePowerPublication,
  type MachinePowerRecord,
  type MachineSleepState,
} from "../../../../desktop/src/shared/types/power";
import type { MachinePowerSource } from "../power/machinePowerMonitor";
import { borrowSharedMachinePowerSource } from "../power/sharedMachinePowerMonitor";
import { resolveMachineAdeDir } from "../projects/machineLayout";
import { SYNC_HOST_BIND_LOOPBACK_ONLY } from "../sync/syncBindHost";
import {
  normalizeAppPackageChannel,
  packageChannelNameSuffix,
} from "../../../../desktop/src/shared/packageChannel";
import { normalizeHarnessPresetList } from "../../../../desktop/src/shared/harnessPresets";
import {
  buildMachineInventoryDetail,
  buildMachineInventorySummary,
  machineInventoryFromAiStatus,
  type MachineInventoryDetail,
  type MachineInventoryModelCounts,
  type MachineInventorySignedInInput,
  type MachineInventoryPresetInput,
  type MachineInventoryProviderInput,
  type MachineInventorySummary,
} from "../../../../desktop/src/shared/types/machineInventory";
import type { ProviderInstance } from "../../../../desktop/src/shared/types/providerInstances";
import type { ProviderInstanceStore } from "../providerInstances/providerInstanceStore";
import {
  ACCOUNT_MACHINE_KEY_HEADER,
  createAccountDirectoryCorrelationId,
  machineRemovalStatusMessage,
  readAccountDirectoryHttpReason,
  resolveTrustedAccountDirectoryBaseUrl,
  shouldIgnoreDevelopmentAccountDirectoryUrl,
  warnDevelopmentClerkIgnored,
} from "../../../../desktop/src/shared/accountDirectory";
import {
  isTransientAccountTokenError,
  requireSignedInAccountAccessToken,
  type AccountAuthStatus,
  type AccountSessionReadFailureReason,
  type AccountSessionReadState,
} from "./accountAuthService";
import {
  getSharedAccountAuthService,
  resolveOfficialAccountDirectoryBaseUrl,
} from "./sharedAccountAuthService";
import {
  createMachineIdentitySigningStore,
  MACHINE_IDENTITY_SIGNING_FILE_NAME,
} from "../sync/machineIdentitySigningStore";
import { trackBrainLoopWatchdogCommand } from "../runtime/brainLoopWatchdog";
import { createEpisodeAnalytics } from "./episodeAnalytics";
import { setLocalMachineForgottenAt, signOutRemovedComputer } from "./accountMachineSignOut";
import { resendAccountLanes } from "./accountLaneIndexPublisher";
import { readAccountHardwareId } from "./hardwareAnchor";
import { isAdeCloudComputer } from "../../../../desktop/src/main/services/adeCloud/cloudComputerRules";
import { BRAND } from "../../../../desktop/src/shared/brand";
import { isAdeDirName } from "../../../../desktop/src/shared/adeDirNames";
import { readHostUpdatingState } from "../runtime/hostUpdatingState";
import { resolveCloudUpdateTrack } from "../runtime/updateTrackStore";
import type { UpdateTrack } from "../../../../desktop/src/shared/updateTrack";

export const ACCOUNT_MACHINE_HEARTBEAT_MS = 60_000;
/** How long an update install waits for the directory to hear "installing". */
export const UPDATE_TRANSITION_PUBLISH_BUDGET_MS = 2_000;
/**
 * How often the publisher looks for a relay publish state change that came
 * with no event. Relay route changes push a republish at once
 * (`onPublicationStateChanged`), so this mainly finds network changes (LAN
 * address, port, tailnet). The network interfaces are cached for 5 s, so a
 * faster poll mostly read the same cached answer; at 5 s other machines see a
 * network change at most about 3 s later than before.
 */
export const ACCOUNT_MACHINE_RELAY_STATE_POLL_MS = 5_000;
// Keep outage recovery comfortably inside the directory's 150-second online
// window while bounding sustained failures at a 20-second request cadence.
export const ACCOUNT_MACHINE_RETRY_BACKOFF_MS = [1_000, 2_000, 5_000, 10_000, 20_000] as const;
const DEFAULT_REQUEST_TIMEOUT_MS = 8_000;
const DEFAULT_TOKEN_TIMEOUT_MS = 10_000;
const BODY_READ_TIMEOUT_MS = 5_000;
const SLOW_PUBLISH_LEG_MS = 2_000;
const PUBLISH_INFO_INTERVAL = 10;
/**
 * How long the pre-suspend publish is allowed to take.
 *
 * The OS gives a suspending machine a short, unspecified grace period, and
 * every millisecond spent here is one the rest of the shutdown does not get.
 * Two seconds is enough for a warm token and one HTTPS round trip, and the
 * whole thing is best-effort: a machine that goes dark mid-request simply falls
 * back to the client-side inference from recent silence.
 */
const PRE_SUSPEND_PUBLISH_BUDGET_MS = 2_000;
export const PUBLISH_FAILURE_ANALYTICS_THRESHOLD_MS = 120_000;
/**
 * How long the publish leg must keep failing before it is worth a diagnostic
 * report rather than just a coarse analytics event.
 *
 * Deliberately its own constant rather than a reuse of the analytics threshold
 * above: that one is tuned to "measurable", this one to "a human would call
 * this broken", and the analytics event's `failing_minutes` floor is coupled to
 * its own number.
 */
export const PUBLISH_FAILURE_DIAGNOSTICS_THRESHOLD_MS = 5 * 60_000;

export type AccountMachineRegistration = {
  machineKey: string;
  deviceId: string;
  /**
   * A per-account hash of this computer's OS-level machine identifier, when one
   * can be read. See `hardwareAnchor.ts` for the recipe and for why the raw
   * identifier never appears here.
   *
   * It exists because `machineKey` and `deviceId` BOTH live under `~/.ade`, so
   * a user who wipes that directory and signs in again arrives as a machine the
   * directory has never seen and leaves their old row behind as a phantom. This
   * is the one identifier that survives the wipe.
   *
   * Optional in every direction: a host that cannot produce an anchor omits it,
   * and a directory that predates it ignores it. It is sent on the heartbeat as
   * well as on a deliberate pairing, because a row can only be matched later if
   * it stored an anchor at some point — but storing one authorizes nothing on
   * its own. Superseding still requires the same fresh-authentication proof.
   */
  hardwareId?: string;
  name: string;
  platform: string;
  deviceType: string;
  pubkey: string | null;
  reachableEndpoints: AdeAccountMachineEndpoint[];
  /** Counts only; live account/preset detail stays behind a paired RPC. */
  inventory?: MachineInventorySummary;
  /**
   * Which ADE install this is. Two installs on one Mac (ADE and ADE Alpha) are
   * two machines with the same hostname, and a person removing the one that
   * "looks like a duplicate" needs this to tell them apart. Omitted when the
   * install cannot be named; a directory that does not store it ignores it.
   */
  channel?: AdeInstallChannel;
  /** The install's ADE home, as `~/.ade-alpha`. Never the full path. */
  adeHome?: string;
  /**
   * The update track this computer follows. The account's DAEX Cloud computers
   * are on Beta while one of its own computers is, whatever started them. A
   * cloud computer sends none: it follows the account, never leads it.
   */
  updateTrack?: UpdateTrack;
  /**
   * This machine's battery and wall power, omitted when we could not read it.
   * A machine with no battery reports a null `batteryPercent`, never a zero.
   */
  power?: MachinePowerRecord;
  /**
   * Whether this machine says it is awake.
   *
   * The interesting value is `"asleep"`, published in the beat BEFORE the
   * machine suspends. Without it, a sleeping machine and a crashed one are the
   * same event to everyone downstream — silence — which is how a phone came to
   * report "Connected" to a Mac whose lid had been shut for an hour.
   */
  sleepState?: MachineSleepState;
  /** Epoch ms at which `sleepState` last changed. */
  sleepStateAt?: number;
  /**
   * Sent only while this brain is stopping to install an update
   * (`hostUpdatingState.ts`). A register without it clears the directory's
   * flag, so the new brain's first heartbeat ends the "Updating" state.
   */
  updateState?: "installing";
  /** The version being installed, beside `updateState`. */
  updateTargetVersion?: string | null;
  /**
   * Asks a compatible directory to retain its stored Relay endpoint when this
   * heartbeat catches the independently asynchronous Relay components between
   * ready states. The directory scopes retention to the authenticated owner
   * and machine key; current endpoints remain authoritative for every other
   * route kind.
   */
  retainRelayEndpoints?: true;
  /**
   * Marks a deliberate, user-initiated link of this machine to the account —
   * the only thing the directory accepts as clearing a revocation.
   *
   * NEVER set on the 60-second heartbeat. A removed machine that keeps
   * heartbeating is exactly how removal stopped being durable: the directory
   * re-inserted the row it had just deleted. A heartbeat asserts "still here",
   * which is only meaningful if the account already agrees this machine
   * belongs; re-joining is a separate, explicit act.
   */
  pairing?: true;
  /**
   * Single-use proof, minted by the directory when this machine last completed
   * an interactive sign-in it observed, that the `pairing` above is backed by a
   * human who just authenticated here.
   *
   * Sent only alongside `pairing`, and only when one is held. It is the second
   * of two independent proofs — the first being a freshly-authenticated claim
   * on the access token itself — and it exists because that claim is not in the
   * documented claim set for the OAuth access tokens ADE authenticates with.
   * Without it, an account removal could be unrecoverable rather than durable.
   */
  pairingGrant?: string;
};

type MachineInventorySettingsStore = {
  get(scope: string, key: string): unknown;
};

type MachineInventoryAiService = {
  getStatus(args?: { force?: boolean; refreshOpenCodeInventory?: boolean }): Promise<unknown>;
};

type MachineInventorySourceArgs = {
  providerInstanceStore: Pick<ProviderInstanceStore, "list" | "get">
    & Partial<Pick<ProviderInstanceStore, "getPresetBindings" | "hasPresetBinding">>;
  accountSettingsStore?: MachineInventorySettingsStore | null;
  aiIntegrationService?: MachineInventoryAiService | null;
};

type MachineInventoryInputs = {
  providerInstances: MachineInventoryProviderInput[];
  modelCounts: MachineInventoryModelCounts;
  signedIn: MachineInventorySignedInInput[];
  presets: MachineInventoryPresetInput[];
  boundPresetIds: Set<string>;
};

async function readMachineInventoryInputs(args: MachineInventorySourceArgs): Promise<MachineInventoryInputs> {
  const providerInstances: MachineInventoryProviderInput[] = args.providerInstanceStore
    .list()
    .map((instance: ProviderInstance) => ({
      id: instance.id,
      provider: instance.provider,
      label: instance.label,
      isDefault: instance.isDefault,
      ...(instance.account?.email || instance.account?.plan
        ? {
          account: {
            ...(instance.account.email ? { email: instance.account.email } : {}),
            ...(instance.account.plan ? { plan: instance.account.plan } : {}),
          },
        }
        : {}),
    }));
  const normalizedPresets = normalizeHarnessPresetList(
    args.accountSettingsStore?.get("all", "harnessPresets"),
  );
  const presets = normalizedPresets.map((preset): MachineInventoryPresetInput => ({
    id: preset.id,
    name: preset.name,
    harness: preset.harness,
    model: preset.model,
    logo: preset.logo,
    accentColor: preset.accentColor,
  }));

  let fromStatus: ReturnType<typeof machineInventoryFromAiStatus> = { modelCounts: {}, signedIn: [] };
  try {
    fromStatus = machineInventoryFromAiStatus(await args.aiIntegrationService?.getStatus());
  } catch {
    // A model probe is decoration on the heartbeat; account counts still ship.
  }
  const { modelCounts, signedIn } = fromStatus;

  const boundPresetIds = new Set(args.providerInstanceStore.getPresetBindings?.() ?? []);
  for (const preset of normalizedPresets) {
    if (args.providerInstanceStore.hasPresetBinding?.(preset.id)) {
      boundPresetIds.add(preset.id);
      continue;
    }
    // Account presets store the local provider-instance id as their binding.
    // This fallback keeps presets created before the explicit binding list
    // useful while never carrying that source reference over the wire.
    if (preset.source.kind === "account" && args.providerInstanceStore.get(preset.source.instanceId)) {
      boundPresetIds.add(preset.id);
    }
    if (preset.source.kind !== "account" && isPresetSourceAvailableLocally(preset.source)) {
      boundPresetIds.add(preset.id);
    }
  }

  return { providerInstances, modelCounts, signedIn, presets, boundPresetIds };
}

/** Read the sanitized detail served by `account.getMachineInventory`. */
export async function readMachineInventoryDetail(
  args: MachineInventorySourceArgs & { machineKey: string },
): Promise<MachineInventoryDetail> {
  const inputs = await readMachineInventoryInputs(args);
  return buildMachineInventoryDetail({ ...inputs, machineKey: args.machineKey });
}

/** Read the additive summary placed on the account-directory heartbeat. */
export async function readMachineInventorySummary(
  args: MachineInventorySourceArgs,
): Promise<MachineInventorySummary> {
  const inputs = await readMachineInventoryInputs(args);
  return buildMachineInventorySummary(inputs);
}

/**
 * What the desktop and the CLI say when the directory refuses a re-pair for
 * want of a fresh sign-in. It has to name the action, not the status code: a
 * bare 403 tells the owner their machine is gone and nothing about the one
 * thing that brings it back.
 *
 * Worded to survive being wrapped: the desktop's reconnect banner prefixes it
 * with "Couldn't reconnect this computer:" and follows it with "It's still
 * disconnected from your account.", and `ade doctor` prints it alone.
 */
export const PAIRING_REAUTHENTICATION_REQUIRED_MESSAGE =
  `Sign in to your ${BRAND.NAME} account again on this computer to reconnect it.`;

/**
 * The directory's machine-readable answer for a refused pairing publish, taken
 * verbatim from the 403 body's `code`.
 *
 * This is the discriminator callers branch on. Both refusals surface as
 * `state: "http_error"` — they differ only in what the user can do about it —
 * so before this existed the user-facing sentence was the only thing telling
 * them apart, and a copy edit to `PAIRING_REAUTHENTICATION_REQUIRED_MESSAGE`
 * would have silently disabled the desktop's sign-in-and-retry recovery.
 *
 * Only codes ADE actually understands are surfaced. An unrecognised code stays
 * an ordinary HTTP failure with no code rather than being guessed at, so a
 * newer directory can add refusals without an older brain mis-acting on them.
 */
export type AccountMachinePairingRefusalCode =
  | "machine_revoked"
  | "pairing_authentication_required"
  | "machine_signed_out";

/**
 * The one refusal a caller can act on: the machine is revoked and the re-pair
 * carried no fresh-authentication proof, so signing in again fixes it. Named
 * here so callers branch on the code rather than on the user-facing sentence,
 * which is copy and may be reworded.
 */
export const ACCOUNT_PAIRING_AUTHENTICATION_REQUIRED_CODE: AccountMachinePairingRefusalCode =
  "pairing_authentication_required";

type AccountMachinePublisherLogger = {
  debug?(message: string, meta?: Record<string, unknown>): void;
  info?(message: string, meta?: Record<string, unknown>): void;
  warn(message: string, meta?: Record<string, unknown>): void;
};

type BrainAccountMachinePublisherLogger = AccountMachinePublisherLogger & {
  info(message: string, meta?: Record<string, unknown>): void;
};

type AccountMachinePublishLeg = SyncAccountDirectoryFailedLeg;

/**
 * Outcome of a deliberate re-pair. `published` is the only field a caller may
 * treat as "the account took this machine back" — `revoked: false` alone just
 * means the local latch was lifted for the attempt.
 */
export type AccountMachinePairingResult = {
  published: boolean;
  revoked: boolean;
  state: SyncAccountDirectoryHealth["state"];
  reason: string | null;
  /**
   * Why the directory refused, machine-readable. Present only when the refusal
   * actually carried a code ADE understands; `reason` remains the sentence to
   * show a human and must not be parsed to recover this.
   */
  reasonCode?: AccountMachinePairingRefusalCode;
};

/**
 * Normalise the directory's `revokedAt` to an ISO string.
 *
 * It is a D1 integer (epoch milliseconds) on the wire, so a string-only read
 * silently reported "removed at unknown time" for every real removal. Both
 * shapes are accepted rather than only the current one: this field is purely
 * explanatory, and a format change must never be able to look like a machine
 * that was not removed.
 */
function readRevokedAt(value: unknown): string | null {
  if (typeof value === "number" && Number.isFinite(value) && value > 0) {
    return new Date(value).toISOString();
  }
  return typeof value === "string" && !Number.isNaN(Date.parse(value)) ? value : null;
}

/**
 * Run one bounded read over a response body.
 *
 * The request timer is cleared once headers arrive, so a stalled BODY would
 * otherwise pin the inFlight promise forever and silently stop the heartbeat.
 * Every body read goes through here: it races the caller's parse against a
 * deadline, cancels the stream on expiry, and always clears its timer.
 */
async function boundedBodyRead<T>(
  response: Response,
  read: (response: Response) => Promise<T | null>,
): Promise<T | null> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const expiry = new Promise<null>((resolve) => {
    timer = setTimeout(() => {
      void response.body?.cancel().catch(() => {});
      resolve(null);
    }, BODY_READ_TIMEOUT_MS);
  });
  try {
    return await Promise.race([
      read(response).catch(() => null),
      expiry,
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * Recognise the directory's two revocation answers. Shape-checked, not
 * status-only: a plain 403 from a proxy or WAF is not the account owner
 * removing this machine, and mistaking one for the other would silently
 * stop a healthy machine from ever publishing again.
 *
 * `machine_revoked` means "you were removed". `pairing_authentication_required`
 * means "you were removed AND this re-pair attempt carried no proof of a
 * fresh sign-in" — same terminal state, but a different sentence, because
 * the second one has a specific thing the user can do about it.
 */
async function readMachineRevokedBounded(response: Response): Promise<{
  code: AccountMachinePairingRefusalCode;
  revokedAt: string | null;
  signOut: boolean;
  wipe: AccountMachineWipeInstruction | null;
} | null> {
  if (response.status !== 403) return null;
  return boundedBodyRead(response, async (bounded) => {
    const body: unknown = await bounded.clone().json();
    if (!body || typeof body !== "object") return null;
    const record = body as Record<string, unknown>;
    if (
      record.code !== "machine_revoked"
      && record.code !== "pairing_authentication_required"
      && record.code !== "machine_signed_out"
    ) return null;
    return {
      code: record.code,
      revokedAt: readRevokedAt(record.revokedAt),
      signOut: isDefinitiveSignOutRefusal(record),
      wipe: readWipeInstruction(record.wipe),
    };
  });
}

/**
 * "Sign out and wipe", asked from another computer of the account
 * (`apps/account-directory/src/machineWipes.ts`). Rides the `machine_revoked`
 * refusal; the nonce goes back on the signed receipt.
 */
export type AccountMachineWipeInstruction = { nonce: string; requestedAt: number | null };

function readWipeInstruction(value: unknown): AccountMachineWipeInstruction | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const nonce = typeof record.nonce === "string" ? record.nonce.trim() : "";
  if (!nonce || nonce.length > 128) return null;
  const requestedAt = typeof record.requestedAt === "number" && Number.isFinite(record.requestedAt) ? record.requestedAt : null;
  return { nonce, requestedAt };
}

/** `wipedDeviceIds` from a heartbeat answer: computers of this account that were wiped lately. */
function wipedDeviceIdsOf(answer: Record<string, unknown> | null): string[] {
  const raw = answer?.wipedDeviceIds;
  if (!Array.isArray(raw)) return [];
  return raw.slice(0, 50).filter((entry): entry is string => typeof entry === "string" && entry.trim() !== "" && entry.length <= 256);
}

function removedDeviceIdsOf(answer: Record<string, unknown> | null): string[] {
  const raw = answer?.removedDeviceIds;
  if (!Array.isArray(raw)) return [];
  return raw.slice(0, 100).filter((entry): entry is string => typeof entry === "string" && entry.trim() !== "" && entry.length <= 256);
}

/**
 * Whether a refusal removed this computer from the account AND signed it out:
 * `machine_signed_out`, or a refusal that says `signOut: true`. A plain
 * `machine_revoked` (a legacy row, a key move)
 * never is, nor is anything that is not a 403 with one of these bodies.
 */
export function isDefinitiveSignOutRefusal(record: Record<string, unknown>): boolean {
  return record.code === "machine_signed_out"
    || (
      (record.code === "machine_revoked" || record.code === "pairing_authentication_required")
      && record.signOut === true
    );
}

/** One beat every 10 minutes while the account answers that this computer is forgotten. */
export const ACCOUNT_MACHINE_FORGOTTEN_HEARTBEAT_MS = 10 * 60_000;

/** The heartbeat answer's `forgotten: true` marker, as epoch ms, or null. */
function forgottenAtOf(answer: Record<string, unknown> | null, fallbackMs: number): number | null {
  if (!answer || answer.forgotten !== true) return null;
  const at = answer.forgottenAt;
  return typeof at === "number" && Number.isFinite(at) && at > 0 ? at : fallbackMs;
}

function readHttpReasonBounded(response: Response): Promise<string | null> {
  return boundedBodyRead(response, readAccountDirectoryHttpReason);
}

/**
 * Read the keys a compatible directory says it retired for THIS device.
 *
 * Purely additive: a directory that predates the field, or answers 204, yields
 * an empty list and nothing downstream changes. It exists so a rotation this
 * machine performed can be confirmed as clean — the alternative is a roster
 * where the owner cannot tell a retired key from a live one, which is how a
 * working MacBook came to be deleted by hand.
 */
function supersededMachineKeysOf(answer: Record<string, unknown> | null): string[] {
  const raw = answer?.supersededMachineKeys;
  if (!Array.isArray(raw)) return [];
  return raw.filter((entry): entry is string => typeof entry === "string" && entry.trim() !== "");
}

/**
 * The accepted heartbeat's JSON answer, read once from a clone (the caller
 * still drains the original). Null for an empty or unreadable body: an older
 * directory sends none.
 */
async function readRegisterAnswerBounded(response: Response): Promise<Record<string, unknown> | null> {
  return boundedBodyRead(response, async (bounded) => {
    const body: unknown = await bounded.clone().json();
    return body && typeof body === "object" && !Array.isArray(body) ? body as Record<string, unknown> : null;
  });
}

function failureLegForState(
  state: SyncAccountDirectoryHealth["state"],
): AccountMachinePublishLeg {
  if (state === "snapshot_failed" || state === "missing_pairing_connect_info") return "snapshot";
  if (state === "token_unreadable" || state === "token_timeout") return "token";
  if (
    state === "http_error"
    || state === "http_timeout"
    || state === "timeout"
    || state === "transport_error"
  ) return "http";
  return "setup";
}

class AccountMachinePublishLegTimeoutError extends Error {
  constructor(readonly leg: Extract<AccountMachinePublishLeg, "token" | "token_refresh_401" | "http">) {
    super(`Account machine publish ${leg} timed out.`);
    this.name = "AccountMachinePublishLegTimeoutError";
  }
}

function emptyLegDurations(): SyncAccountDirectoryLegDurations {
  return {
    snapshot: null,
    token: null,
    http: null,
  };
}

export type AccountMachineRegistrationSnapshot = Pick<
  SyncRoleSnapshot,
  "role" | "runtimeRole" | "runtimeName" | "pairingConnectInfo"
> & {
  routeHealth: Pick<SyncRouteHealth, "listener" | "tailscale"> & {
    relay: SyncRouteHealth["relay"] & {
      relayEndToEndVerifiedAt?: string | null;
      relayEndToEndFailure?: string | null;
      relayEndToEndRoundTripMs?: number | null;
    };
  };
};

type PublisherAccountStatus = Pick<AccountAuthStatus, "signedIn" | "source"> &
  Partial<Pick<AccountAuthStatus, "userId" | "sessionState">> & {
    sessionReadState: AccountSessionReadState;
    /** Which read path produced an unreadable session (analytics only). */
    sessionReadFailureReason?: AccountSessionReadFailureReason | null;
  };

type PublishedRelayEndpoint = Extract<AdeAccountMachineEndpoint, { kind: "relay" }>;

function relayEndpoints(
  registration: AccountMachineRegistration,
): PublishedRelayEndpoint[] {
  return registration.reachableEndpoints.filter(
    (endpoint): endpoint is PublishedRelayEndpoint => endpoint.kind === "relay",
  );
}

function withRetainedRelayEndpoints(
  registration: AccountMachineRegistration,
  retained: readonly PublishedRelayEndpoint[],
): AccountMachineRegistration {
  if (retained.length === 0 || relayEndpoints(registration).length > 0) {
    return registration;
  }
  const reachableEndpoints = [...registration.reachableEndpoints];
  const seen = new Set(reachableEndpoints.map((endpoint) => JSON.stringify(endpoint)));
  for (const endpoint of retained) {
    const key = JSON.stringify(endpoint);
    if (seen.has(key)) continue;
    seen.add(key);
    reachableEndpoints.push(endpoint);
  }
  return { ...registration, reachableEndpoints };
}

function isPublisherSignedOut(
  status: PublisherAccountStatus | null,
): boolean {
  return status !== null
    && !status.signedIn
    && status.source !== "env-token";
}

/**
 * The session cannot be used right now, but the machine is still THIS user's.
 *
 * `expired` (a rotating grant was rejected) and `unreadable` (the keychain/DPAPI
 * item could not be read) are accidents, not decisions. Treating them as a
 * sign-out is what made a token problem look like a lost machine: the retained
 * Relay route was cleared, the row stopped being anyone's, and every already
 * paired phone lost its only route to a machine the user still owns. Only a
 * deliberate `signed_out` means the user is done with this machine here.
 */
function publisherSessionNeedsSignIn(
  status: PublisherAccountStatus | null,
): boolean {
  if (status === null || status.signedIn || status.source === "env-token") return false;
  return status.sessionState === "expired"
    || status.sessionState === "unreadable"
    || status.sessionReadState === "unreadable";
}

/** The analytics cause for a session `publisherSessionNeedsSignIn` refused. */
function sessionNeedsSignInCause(
  status: PublisherAccountStatus,
): AccountPublishFailureCause {
  return status.sessionState === "expired" ? "session_expired" : "session_unreadable";
}

function validatedRelayUrl(raw: string, machineKey: string): string | null {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (
    url.protocol !== "wss:"
    || url.username
    || url.password
    || url.search
    || url.hash
    || !url.pathname.endsWith(`/connect/${machineKey}`)
  ) {
    return null;
  }
  return url.toString();
}

export function publishedMachineName(
  name: string,
  packageChannel: string | null | undefined,
): string {
  const normalizedName = name.trim();
  const suffix = packageChannelNameSuffix(normalizeAppPackageChannel(packageChannel));
  return suffix && !normalizedName.endsWith(suffix)
    ? `${normalizedName}${suffix}`
    : normalizedName;
}

/**
 * Name this ADE install for the account directory.
 *
 * The channel comes from the packaged channel first. Without one, only the
 * default `~/.ade` home is called stable: a custom home is a dev or test
 * install, and calling it "ADE" would make it look like the real one.
 *
 * The home is sent relative to the user's home folder so the directory never
 * stores a username. A home outside it is sent by its folder name only.
 */
export function describeAdeInstall(
  env: NodeJS.ProcessEnv = process.env,
  homeDir: string = os.homedir(),
): { channel?: AdeInstallChannel; adeHome?: string } {
  const adeDir = resolveMachineAdeDir(env);
  const explicit = normalizeAppPackageChannel(env.ADE_PACKAGE_CHANNEL);
  const channel: AdeInstallChannel | null = explicit !== "stable"
    ? explicit
    : isAdeDirName(path.basename(adeDir))
      ? "stable"
      : null;
  const relative = path.relative(homeDir, adeDir);
  const insideHome = !relative.startsWith("..") && !path.isAbsolute(relative);
  // The home folder itself is "~": its folder name is the username.
  const adeHome = insideHome
    ? (relative ? `~/${relative.split(path.sep).join("/")}` : "~")
    : path.basename(adeDir);
  return {
    ...(channel ? { channel } : {}),
    ...(adeHome ? { adeHome: adeHome.slice(0, MAX_ADE_HOME_DISPLAY_CHARS) } : {}),
  };
}

/**
 * Fold a power reading into a registration. Every field is dropped rather than
 * nulled when unknown, so a host that cannot read its own power publishes a
 * record indistinguishable from an older host's — and the directory's
 * `coalesce` then leaves whatever it already knew intact.
 *
 * That only holds because `readMachinePower` answers `null` for a machine it
 * could not read, which reaches here as `publication.power === null`. It used
 * to answer `{ onExternalPower: true }` instead — a confident, truthy blob that
 * sailed through this filter and republished a laptop on battery as "plugged
 * in" on one `pmset` timeout. Anything wired in here must keep failing to null.
 */
function withMachinePowerPublication(
  registration: AccountMachineRegistration,
  publication: MachinePowerPublication | null,
): AccountMachineRegistration {
  if (!publication) return registration;
  return {
    ...registration,
    ...(publication.power ? { power: publication.power } : {}),
    ...(publication.sleepState ? { sleepState: publication.sleepState } : {}),
    ...(publication.sleepState && typeof publication.sleepStateAt === "number"
      ? { sleepStateAt: publication.sleepStateAt }
      : {}),
  };
}

export function buildAccountMachineRegistration(args: {
  machineKey: string;
  snapshot: AccountMachineRegistrationSnapshot;
  packageChannel?: string | null;
  publicKeyRawBase64?: string | null;
  /** This machine's power and sleep state at the moment of the publish. */
  powerPublication?: MachinePowerPublication | null;
  inventory?: MachineInventorySummary | null;
  /** Which install this is; see `describeAdeInstall`. */
  install?: { channel?: AdeInstallChannel; adeHome?: string } | null;
  updateTrack?: UpdateTrack | null;
}): AccountMachineRegistration | null {
  const machineKey = args.machineKey.trim();
  const connectInfo = args.snapshot.pairingConnectInfo;
  const isHost = args.snapshot.runtimeRole
    ? args.snapshot.runtimeRole === "host"
    : args.snapshot.role === "brain";
  if (!machineKey || !connectInfo || !isHost) {
    return null;
  }

  const endpoints: AdeAccountMachineEndpoint[] = [];
  const seen = new Set<string>();
  const add = (endpoint: AdeAccountMachineEndpoint): void => {
    const key = JSON.stringify(endpoint);
    if (seen.has(key)) return;
    seen.add(key);
    endpoints.push(endpoint);
  };

  for (const candidate of connectInfo.addressCandidates) {
    const host = candidate.host.trim();
    if (!host) continue;
    // LAN reaches the wildcard bind directly, so it is usable whenever the
    // listener is bound. Gating it on the loopback check (as this once did)
    // let any program holding 127.0.0.1:<port> hide a working LAN route.
    if (
      candidate.kind === "lan"
      && args.snapshot.routeHealth.listener.listenerBound
      // A loopback-only bind (ADE_SYNC_BIND_HOST=127.0.0.1) serves no LAN
      // peer; Bonjour withholds LAN for it too (publishLanDiscovery).
      && !SYNC_HOST_BIND_LOOPBACK_ONLY
      // DAEX Cloud computers live behind their relay; their container-private
      // RFC1918 addresses (e.g. 10.90.0.x) are never reachable from a user's
      // LAN and only stall clients before relay fallback.
      && !isAdeCloudComputer()
    ) {
      add({ kind: "lan", host, port: connectInfo.port });
      continue;
    }
    if (
      candidate.kind === "tailscale"
      && args.snapshot.routeHealth.tailscale.tailscaleReachable
    ) {
      add({ kind: "tailnet", host, port: connectInfo.port });
      continue;
    }
    if (
      candidate.kind === "relay"
      && args.snapshot.routeHealth.relay.relayControlConnected
      && args.snapshot.routeHealth.relay.relayBridgeValidated
      && Boolean(args.snapshot.routeHealth.relay.relayEndToEndVerifiedAt)
      && args.snapshot.routeHealth.relay.relayEndToEndFailure == null
      && args.snapshot.routeHealth.relay.skipReason == null
    ) {
      const url = validatedRelayUrl(host, machineKey);
      if (url) add({ kind: "relay", url });
    }
  }

  // The secure tailnet route, for browsers: a hosted web page may only open
  // `wss://`, and Tailscale's HTTPS certificate is what makes that possible
  // without the relay.
  const httpsUrl = args.snapshot.routeHealth.tailscale.httpsUrl?.trim();
  if (httpsUrl && args.snapshot.routeHealth.tailscale.tailscaleReachable) {
    add({ kind: "tailnet", url: httpsUrl });
  }

  const identity = connectInfo.hostIdentity;
  return withMachinePowerPublication({
    machineKey,
    deviceId: identity.deviceId,
    name: publishedMachineName(
      args.snapshot.runtimeName?.trim() || identity.name,
      args.packageChannel,
    ),
    platform: identity.platform,
    deviceType: identity.deviceType,
    pubkey: args.publicKeyRawBase64?.trim()
      ? `ed25519:${args.publicKeyRawBase64.trim()}`
      : null,
    reachableEndpoints: endpoints,
    ...(args.inventory ? { inventory: args.inventory } : {}),
    ...(args.install?.channel ? { channel: args.install.channel } : {}),
    ...(args.install?.adeHome ? { adeHome: args.install.adeHome } : {}),
    ...(args.updateTrack ? { updateTrack: args.updateTrack } : {}),
  }, args.powerPublication ?? null);
}

/**
 * The publish-relevant relay state, for deciding whether a 2-second poll
 * observed anything that warrants a directory write.
 *
 * Deliberately a boolean for end-to-end verification, never the raw
 * `relayEndToEndVerifiedAt`: the tunnel client re-probes on the same 2-second
 * cycle, so a fresh timestamp on every poll would make `relayPublishStateSignature`
 * differ on every poll and turn the observer into a ~2-second register storm
 * (once measured at 74 POSTs / 110 s from one brain). What matters to the
 * directory is whether the route currently verifies and, if not, why — a
 * verified→unverified or unverified→verified transition still changes this
 * signature, so the publish that matters is never lost.
 *
 * Exported for the stability test.
 */
export function relayPublishStateSignature(
  snapshot: AccountMachineRegistrationSnapshot,
  registration: AccountMachineRegistration,
): string {
  const reachableEndpoints = registration.reachableEndpoints
    .map((endpoint) => JSON.stringify(endpoint))
    .sort();
  const relay = snapshot.routeHealth.relay;
  return JSON.stringify({
    relayControlConnected: relay.relayControlConnected,
    relayBridgeValidated: relay.relayBridgeValidated,
    relayEndToEndVerified: Boolean(relay.relayEndToEndVerifiedAt)
      && relay.relayEndToEndFailure == null,
    relayEndToEndFailure: relay.relayEndToEndFailure ?? null,
    pubkey: registration.pubkey,
    reachableEndpoints,
  });
}

/** What `onPublished` receives after an accepted heartbeat. */
export type AccountMachinePublishedEvent = {
  baseUrl: string;
  /** The token the accepted request carried (the refreshed one after a 401). */
  accessToken: string;
  machineKey: string;
  /** The signed-in account as the publisher saw it, or null when unreadable. */
  accountOwnerId: string | null;
  /** `accountProjectsCursor` from the answer, or null. */
  accountProjectsCursor: number | null;
  /** Device ids of this account's recently wiped computers: drop any pairing with them. */
  wipedDeviceIds: string[];
  /** Device ids of computers this account removed (`sign_out = 1`): drop any pairing with them. */
  removedDeviceIds?: string[];
};

/** The account project list's cursor in a heartbeat answer; null when absent or malformed. */
function accountProjectsCursorOf(answer: Record<string, unknown> | null): number | null {
  const raw = answer?.[ACCOUNT_PROJECTS_CURSOR_FIELD];
  return typeof raw === "number" && Number.isSafeInteger(raw) && raw >= 0 ? raw : null;
}

export function createAccountMachinePublisherService(options: {
  /**
   * `null` means there is no usable token (`token_unreadable`). A throw that
   * `isTransientAccountTokenError` accepts, while the session is still usable,
   * is retried with backoff as `transport_error`.
   */
  getAccessToken: (options?: {
    forceRefresh?: boolean;
    signal?: AbortSignal;
    timeoutMs?: number;
  }) => Promise<string | null>;
  getAccountStatus?: () => PublisherAccountStatus;
  getSnapshot: () => Promise<AccountMachineRegistrationSnapshot | null>;
  getMachineKey: () => string;
  getMachineIdentitySigningPublicKey?: () => string;
  /** Sign a UTF-8 message with this machine's Ed25519 identity private key (base64). */
  signMachineMessage?: (message: string) => string;
  /** The user id of an expired stored session, used only to verify removal status with the server. */
  getExpiredSessionUserId?: () => string | null;
  /**
   * Takes the pairing grant from the last interactive sign-in the directory
   * observed, if any. Read ONLY on the deliberate pairing publish: a grant is
   * single-use server-side, so letting a heartbeat touch it would burn the
   * user's one proof on a request that has no use for it.
   */
  consumePairingGrant?: () => string | null;
  /**
   * Hand the directory's `supersededMachineKeys` to the identity store, which
   * answers with the subset this machine actually retired. Optional so small
   * and test publishers stay unaffected; absent means "do not reconcile".
   */
  confirmSupersededMachineKeys?: (keys: readonly unknown[]) => string[];
  /**
   * Called after each heartbeat the directory accepted, with the token that
   * request carried and the account project list's cursor from the answer
   * (null from a directory that predates it). Fire and forget: it must not
   * throw into the heartbeat, and the heartbeat does not wait for it. The
   * account project sync (`accountProjectSync.ts`) reads the list only when
   * that cursor changed, so it needs no timer of its own.
   */
  onPublished?: (input: AccountMachinePublishedEvent) => void;
  /**
   * The account asked this computer to sign out and wipe its DAEX data. Called
   * once per process with the refusal that carried it; the heartbeat has
   * already stopped. Fire and forget.
   */
  onWipeRequested?: (input: { baseUrl: string; machineKey: string } & AccountMachineWipeInstruction) => void;
  /**
   * The per-account hardware anchor for the signed-in owner, or null when this
   * host has none. Called with the account id because the value is salted with
   * it — see `hardwareAnchor.ts`.
   *
   * Optional so small and test publishers stay unaffected; absent means "send
   * no anchor", which is exactly what every client did before this existed.
   */
  readAccountHardwareId?: (userId: string) => string | null;
  /**
   * This machine's power and sleep state. Optional: a publisher without one
   * simply omits the fields, which is what an older host does anyway.
   *
   * Read-only by construction. The brain shares ONE monitor across the
   * publisher, the chat service, and the desktop's suspend-forwarding RPC, so
   * its lifecycle belongs to that shared instance and not to any consumer.
   */
  powerSource?: MachinePowerSource;
  /** Best-effort provider/preset counts for the 60-second directory beat. */
  getInventorySummary?: () => Promise<MachineInventorySummary | null>;
  /**
   * The update this brain is stopping to install, or null. Read on every
   * publish: null (or absent) sends no `updateState`, which clears the
   * directory's flag.
   */
  readUpdateAnnouncement?: () => { targetVersion: string | null } | null;
  /** The update track this computer follows, read on every publish; null sends none. */
  readUpdateTrack?: () => UpdateTrack | null;
  /**
   * The ADE process that holds the machine-wide sync host lease when it is NOT
   * this one, or null when this brain holds it (or no conflict is readable).
   *
   * Read only when `getSnapshot()` returns null — the `no_active_sync_scope`
   * branch — because that is exactly the "another ADE app owns sync" case, and
   * the owning app name and pid are what tell a person which app to quit.
   * Optional so small embedded/test publishers are unaffected.
   */
  readCompetingSyncHostOwner?: () => CompetingSyncHostOwner | null;
  directoryBaseUrl?: () => string | null | undefined;
  isSyncEnabled?: () => boolean;
  subscribeToSignIn?: (listener: () => void) => (() => void);
  fetchImpl?: typeof fetch;
  heartbeatMs?: number;
  relayStatePollMs?: number;
  requestTimeoutMs?: number;
  tokenTimeoutMs?: number;
  now?: () => number;
  logger?: AccountMachinePublisherLogger;
  captureAnalytics?: (input: ProductAnalyticsCapture) => void;
  /**
   * The publish leg has been failing for longer than a person would tolerate.
   * Fired once per failure episode with the health state as the code, so
   * automatic diagnostics can send one report for a machine that has quietly
   * dropped out of the account directory.
   *
   * Carries only the code. How long it had been failing is already on the
   * episode's log line and on the analytics event beside it, and the threshold
   * that decides "long enough" lives here rather than in a listener.
   */
  onSustainedFailure?: (input: { code: SyncAccountDirectoryHealth["state"] }) => void;
  /**
   * The account removed this computer and signed it out: a refusal that said
   * `signOut: true`, or `machine_signed_out`. Called once per removal (a new
   * removal after a re-pair calls it again). The brain signs out here. Never
   * called for a plain `machine_revoked`, a 401, a 5xx or a timeout.
   */
  onRemovedFromAccount?: (input: { revokedAt: string | null }) => void;
  /** The heartbeat's forgotten state changed (epoch ms, or null once listed again). */
  onForgottenChanged?: (forgottenAt: number | null) => void;
}) {
  const heartbeatMs = Math.max(1_000, Math.floor(options.heartbeatMs ?? ACCOUNT_MACHINE_HEARTBEAT_MS));
  const relayStatePollMs = Math.max(
    250,
    Math.floor(options.relayStatePollMs ?? ACCOUNT_MACHINE_RELAY_STATE_POLL_MS),
  );
  const requestTimeoutMs = Math.max(250, Math.floor(options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS));
  const tokenTimeoutMs = Math.max(250, Math.floor(options.tokenTimeoutMs ?? DEFAULT_TOKEN_TIMEOUT_MS));
  const now = options.now ?? Date.now;
  let started = false;
  let disposed = false;
  let heartbeatTimer: ReturnType<typeof setTimeout> | null = null;
  let relayStatePollTimer: ReturnType<typeof setTimeout> | null = null;
  // The install's name comes from the environment and the home folder, which
  // do not change while the process runs; the relay state poll needs it on
  // every look.
  let adeInstall: ReturnType<typeof describeAdeInstall> | null = null;
  const readAdeInstall = (): ReturnType<typeof describeAdeInstall> => (adeInstall ??= describeAdeInstall());
  const activeControllers = new Set<AbortController>();
  let inFlight: Promise<void> | null = null;
  let triggeredPublishPending = false;
  let unsubscribePower: (() => void) | null = null;

  /**
   * Current power state in wire shape, or null when this publisher has no
   * source. Never throws: a power source that fails must not cost the machine
   * its heartbeat, which is what actually keeps it reachable.
   */
  const readPowerPublication = (): MachinePowerPublication | null => {
    const source = options.powerSource;
    if (!source) return null;
    try {
      return {
        power: toMachinePowerRecord(source.getPower()),
        sleepState: source.getSleepState(),
        sleepStateAt: source.getSleepStateAt(),
      };
    } catch {
      return null;
    }
  };
  /** The register fields for an update install, or none. Never throws. */
  const readUpdateAnnouncementFields = (): Pick<AccountMachineRegistration, "updateState" | "updateTargetVersion"> => {
    try {
      const announcement = options.readUpdateAnnouncement?.() ?? null;
      if (!announcement) return {};
      return { updateState: "installing", updateTargetVersion: announcement.targetVersion ?? null };
    } catch {
      return {};
    }
  };
  /**
   * Consumed by the next publish attempt, which sends `pairing: true` exactly
   * once. Held as a one-shot rather than a mode so a deliberate link can never
   * leak into the heartbeats that follow it.
   */
  let pendingPairingPublish = false;
  /**
   * Terminal: the directory answered `403 machine_revoked`. The heartbeat loop
   * stops here — the account removed this machine, and re-registering on a
   * timer is precisely what made removal non-durable. Only an explicit
   * `publishPairing()` can resume it.
   */
  let machineRevoked = false;
  let machineRevokedAt: string | null = null;
  /** The wipe is handed to `onWipeRequested` once per process. */
  let wipeHandedOver = false;
  /**
   * The latched removal also signed this computer out (`signOut: true` or
   * `machine_signed_out`). Auto-recovery never runs on it; the next sign-in
   * runs the deliberate re-pair instead.
   */
  let machineSignedOut = false;
  /**
   * Epoch ms at which the person hid this computer from the account's list
   * ("Forget"), while the heartbeat answers `forgotten: true`. Still signed
   * in; beats every 10 minutes; a deliberate re-pair lists it again.
   */
  let machineForgottenAt: number | null = null;
  /**
   * When the automatic repair stopped trying for the current refusal. The
   * desktop reads it to say "ADE stopped trying" instead of implying a repair
   * is still coming. Cleared by the next successful publish.
   */
  let recoveryGaveUpAtMs: number | null = null;
  /**
   * The directory's `code` from the most recent publish attempt, or null when
   * that attempt did not end in a recognised refusal. Reset at the top of every
   * attempt so `publishPairing()` can only ever read the code belonging to the
   * request it just made — a stale code from an earlier removal must not make a
   * transport failure look like a re-authentication prompt.
   */
  let lastPairingRefusalCode: AccountMachinePairingRefusalCode | null = null;
  let lastRelayPublishStateSignature: string | null = null;
  let lastPublishedRelayState: {
    machineKey: string;
    accountOwnerId: string | null;
    endpoints: PublishedRelayEndpoint[];
  } | null = null;
  let lastWarning: string | null = null;
  let transientFailureCount = 0;
  let successfulPublishCount = 0;
  let unsubscribeSignIn: (() => void) | null = null;
  let health = createSyncAccountDirectoryHealth(
    "sync_not_started",
    "Account-directory publishing has not started.",
  );

  /** Edge-triggered like the analytics episode, on its own longer threshold. */
  let sustainedFailureReported = false;
  const captureAnalytics = () => options.captureAnalytics;
  const publishFailureAnalytics = createEpisodeAnalytics({
    event: "ade_publish_failing",
    dedupePrefix: "publish-failing",
    capture: captureAnalytics,
  });
  const sessionUnreadableAnalytics = createEpisodeAnalytics({
    event: "ade_account_session_unreadable",
    dedupePrefix: "account-session-unreadable",
    capture: captureAnalytics,
  });

  const readSigningPublicKey = (): string | null => {
    try {
      return options.getMachineIdentitySigningPublicKey?.().trim() || null;
    } catch {
      return null;
    }
  };

  const observeRelayPublishState = (signature: string): boolean => {
    const changed = lastRelayPublishStateSignature !== signature;
    lastRelayPublishStateSignature = signature;
    return changed;
  };

  const warnOnce = (
    code: string,
    leg: AccountMachinePublishLeg,
    legDurationsMs: SyncAccountDirectoryLegDurations,
    meta: Record<string, unknown> = {},
  ): void => {
    if (lastWarning === code) return;
    lastWarning = code;
    options.logger?.warn("account.machine_publish_failed", {
      leg,
      legDurationsMs,
      code,
      ...meta,
    });
  };

  const recordTransientFailure = (): void => {
    transientFailureCount = Math.min(
      transientFailureCount + 1,
      ACCOUNT_MACHINE_RETRY_BACKOFF_MS.length,
    );
  };

  const resetPublishCadence = (): void => {
    transientFailureCount = 0;
  };

  const clearRetainedRelayState = (): void => {
    lastPublishedRelayState = null;
  };

  /**
   * Latch the terminal removal state and stop the heartbeat. Deliberately not
   * `dispose()`: the service stays readable so callers can report the removal,
   * and `publishPairing()` can bring it back after the user re-pairs.
   */
  const enterMachineRevoked = (revokedAt: string | null, signOut = false): void => {
    const firstSignOut = signOut && !machineSignedOut;
    machineRevoked = true;
    machineRevokedAt = revokedAt;
    machineSignedOut = signOut;
    if (machineForgottenAt != null) {
      machineForgottenAt = null;
      options.onForgottenChanged?.(null);
    }
    pendingPairingPublish = false;
    clearHeartbeatTimer();
    options.logger?.warn("account.machine_revoked", { revokedAt, ...(signOut ? { signOut } : {}) });
    if (firstSignOut) {
      try {
        options.onRemovedFromAccount?.({ revokedAt });
      } catch {
        // The latch above is what matters; the sign-out is the listener's job.
      }
    }
  };

  const EXPIRED_REMOVAL_CHECK_COOLDOWN_MS = 5 * 60_000;
  let lastExpiredRemovalCheck: { machineKey: string; userId: string; at: number } | null = null;

  /**
   * When the stored Clerk grant is `expired` (for example, this computer was
   * offline when removed and Clerk revoked its refresh token before it came
   * back online), ask the server via an Ed25519-signed `removal-status` call
   * whether THIS computer was removed from that account.
   *
   * Only an explicit `{ removed: true, signOut: true }` answer from the server
   * triggers `enterMachineRevoked(..., true)` (which signs out and clears
   * account data). Network errors, timeouts, 4xx/5xx, or `{ removed: false }`
   * leave the expired session completely untouched.
   */
  const checkExpiredRemovalStatus = async (
    baseUrl: string,
    machineKey: string,
    status: PublisherAccountStatus,
    force = false,
  ): Promise<boolean> => {
    if (status.sessionState !== "expired") {
      lastExpiredRemovalCheck = null;
      return false;
    }
    if (!options.signMachineMessage || !options.getExpiredSessionUserId) return false;
    const userId = options.getExpiredSessionUserId()?.trim() || "";
    if (!userId) return false;
    const timestamp = now();
    if (
      !force
      && lastExpiredRemovalCheck
      && lastExpiredRemovalCheck.machineKey === machineKey
      && lastExpiredRemovalCheck.userId === userId
      && timestamp - lastExpiredRemovalCheck.at < EXPIRED_REMOVAL_CHECK_COOLDOWN_MS
    ) {
      return false;
    }
    let signature: string;
    try {
      signature = options.signMachineMessage(machineRemovalStatusMessage(machineKey, userId, timestamp));
    } catch (error) {
      options.logger?.warn("account.removal_status_sign_failed", {
        error: error instanceof Error ? error.name : "unknown",
      });
      return false;
    }
    if (!signature) return false;
    const controller = new AbortController();
    activeControllers.add(controller);
    const timer = setTimeout(() => controller.abort(), requestTimeoutMs);
    timer.unref?.();
    try {
      const response = await (options.fetchImpl ?? fetch)(
        `${baseUrl}/account/machines/${encodeURIComponent(machineKey)}/removal-status`,
        {
          method: "POST",
          headers: {
            accept: "application/json",
            "content-type": "application/json",
            "x-ade-correlation-id": createAccountDirectoryCorrelationId(),
          },
          body: JSON.stringify({ userId, timestamp, signature }),
          credentials: "omit",
          referrerPolicy: "no-referrer",
          cache: "no-store",
          redirect: "error",
          signal: controller.signal,
        },
      );
      if (!response.ok) {
        await response.body?.cancel().catch(() => {});
        options.logger?.warn("account.removal_status_http_error", { status: response.status });
        return false;
      }
      const parsed = await readRegisterAnswerBounded(response);
      if (parsed?.removed === true && parsed?.signOut === true) {
        // Re-verify the expired session still belongs to the same account we checked,
        // so a slower answer can never sign out a newer sign-in.
        const currentStatus = options.getAccountStatus?.();
        const currentExpiredUserId = options.getExpiredSessionUserId?.()?.trim() || "";
        if (currentStatus?.sessionState !== "expired" || currentExpiredUserId !== userId) {
          return false;
        }
        lastExpiredRemovalCheck = null;
        const rawRevokedAt = parsed.revokedAt;
        const revokedAt = typeof rawRevokedAt === "number" && Number.isFinite(rawRevokedAt)
          ? new Date(rawRevokedAt).toISOString()
          : typeof rawRevokedAt === "string" && rawRevokedAt.trim()
            ? rawRevokedAt.trim()
            : null;
        enterMachineRevoked(revokedAt, true);
        return true;
      }
      lastExpiredRemovalCheck = { machineKey, userId, at: timestamp };
      return false;
    } catch (error) {
      options.logger?.warn("account.removal_status_check_failed", {
        error: error instanceof Error ? error.name : "unknown",
      });
      return false;
    } finally {
      clearTimeout(timer);
      activeControllers.delete(controller);
    }
  };

  const reconcileRetainedRelayOwner = (
    status: PublisherAccountStatus | null,
  ): string | null => {
    if (isPublisherSignedOut(status)) {
      clearRetainedRelayState();
      return null;
    }
    const accountOwnerId = status?.signedIn
      ? status.userId?.trim() || null
      : null;
    if (
      lastPublishedRelayState
      && lastPublishedRelayState.accountOwnerId !== accountOwnerId
      // A missing owner is tolerated only when BOTH observations lack one. The
      // brain publisher supplies userId, while small embedded/test publishers
      // may intentionally omit account identity.
      && (lastPublishedRelayState.accountOwnerId !== null || accountOwnerId !== null)
    ) {
      clearRetainedRelayState();
    }
    return accountOwnerId;
  };

  const recordOutcome = (
    state: SyncAccountDirectoryHealth["state"],
    args: {
      attemptAt: number;
      skipReason: string | null;
      directoryOrigin: string | null;
      lastHttpStatus?: number | null;
      lastHttpReason?: string | null;
      reachableEndpointCount?: number;
      succeededAt?: number;
      legDurations?: SyncAccountDirectoryLegDurations;
      /** The leg that failed, when the state alone names the wrong one. */
      leg?: AccountMachinePublishLeg;
      cause?: AccountPublishFailureCause;
    },
  ): void => {
    const failureStates = new Set<SyncAccountDirectoryHealth["state"]>([
      "snapshot_failed",
      "machine_key_unavailable",
      "missing_pairing_connect_info",
      "token_unreadable",
      "invalid_directory_url",
      "http_error",
      "token_timeout",
      "http_timeout",
      "timeout",
      "transport_error",
    ]);
    const previousState = health.state;
    health = {
      state,
      skipReason: args.skipReason,
      directoryOrigin: args.directoryOrigin,
      lastAttemptAt: args.attemptAt,
      lastSuccessAt: args.succeededAt ?? health.lastSuccessAt,
      lastHttpStatus: args.lastHttpStatus ?? null,
      lastHttpReason: args.lastHttpReason ?? null,
      reachableEndpointCount: args.reachableEndpointCount ?? 0,
      lastLegDurations: args.legDurations
        ? { ...args.legDurations }
        : health.lastLegDurations,
      failingSinceMs: state === "published"
        ? null
        : failureStates.has(state)
          ? health.failingSinceMs ?? args.attemptAt
          : null,
      // The desktop tells "no internet" from a sign-in refresh the issuer
      // answered by this, so it rides the health and not only analytics.
      failedLeg: failureStates.has(state) ? args.leg ?? failureLegForState(state) : null,
    };
    if (state === "published") recoveryGaveUpAtMs = null;
    // Most skips return without a log line (only some failures warn, once),
    // so a publisher that never publishes looked exactly like one publishing
    // quietly. Say each change of outcome once.
    if (state !== previousState && state !== "published") {
      options.logger?.info?.("account.machine_publish_skipped", {
        state,
        skipReason: args.skipReason,
      });
    }
    if (health.failingSinceMs == null) {
      publishFailureAnalytics.end();
      sustainedFailureReported = false;
    } else {
      const failingMs = args.attemptAt - health.failingSinceMs;
      if (!sustainedFailureReported && failingMs >= PUBLISH_FAILURE_DIAGNOSTICS_THRESHOLD_MS) {
        // Set before the call so a throwing listener still consumes the
        // episode: this must never become a per-attempt loop.
        sustainedFailureReported = true;
        try {
          options.onSustainedFailure?.({ code: state });
        } catch {
          // Best effort; health recording is what matters here.
        }
      }
    }
    if (health.failingSinceMs != null
      && args.attemptAt - health.failingSinceMs >= PUBLISH_FAILURE_ANALYTICS_THRESHOLD_MS) {
      publishFailureAnalytics.report({
        dedupeValue: health.failingSinceMs,
        properties: {
          failing_minutes: Math.max(2, Math.floor((args.attemptAt - health.failingSinceMs) / 60_000)),
          leg: args.leg ?? failureLegForState(state),
          code: state,
          ...(args.cause ? { cause: args.cause } : {}),
        },
      });
    }
  };

  /**
   * Reports the "app signed in, brain cannot read the session" failure once per
   * episode, tagged with the read path that produced it.
   */
  const observeSessionReadFailure = (
    code: AccountSessionReadFailureReason | "unknown",
  ): void => {
    sessionUnreadableAnalytics.report({ dedupeValue: code, properties: { code } });
  };

  const observeSessionReadState = (status: PublisherAccountStatus | null): void => {
    if (!status || status.sessionReadState !== "unreadable") {
      sessionUnreadableAnalytics.end();
      return;
    }
    observeSessionReadFailure(status.sessionReadFailureReason ?? "unknown");
  };

  const publish = async (): Promise<void> => {
    if (disposed) return;
    // A revoked machine only publishes again as part of a deliberate re-pair.
    if (machineRevoked && !pendingPairingPublish) return;
    lastPairingRefusalCode = null;
    const attemptAt = now();
    const legDurations = emptyLegDurations();
    const addLegDuration = (
      leg: keyof SyncAccountDirectoryLegDurations,
      startedAt: number,
    ): void => {
      const elapsed = Math.max(0, Math.round(now() - startedAt));
      legDurations[leg] = (legDurations[leg] ?? 0) + elapsed;
    };
    const outcome = (
      state: SyncAccountDirectoryHealth["state"],
      args: Omit<Parameters<typeof recordOutcome>[1], "legDurations">,
    ): void => {
      recordOutcome(state, {
        ...args,
        legDurations,
      });
    };
    const outcomeNeedsSignIn = (
      status: PublisherAccountStatus,
      reachableEndpointCount: number,
    ): void => {
      outcome("token_unreadable", {
        attemptAt,
        skipReason: `Sign in to ${BRAND.NAME} again — this machine stays paired.`,
        directoryOrigin,
        reachableEndpointCount,
        cause: sessionNeedsSignInCause(status),
      });
    };
    const runTokenLeg = async (
      leg: Extract<AccountMachinePublishLeg, "token" | "token_refresh_401">,
      forceRefresh: boolean,
    ): Promise<string | null> => {
      const controller = new AbortController();
      activeControllers.add(controller);
      const startedAt = now();
      let timeout: ReturnType<typeof setTimeout> | null = null;
      let rejectOnAbort: (() => void) | null = null;
      const aborted = new Promise<never>((_resolve, reject) => {
        rejectOnAbort = () => reject(
          controller.signal.reason instanceof Error
            ? controller.signal.reason
            : new DOMException("The account token request was aborted.", "AbortError"),
        );
        controller.signal.addEventListener("abort", rejectOnAbort, { once: true });
        timeout = setTimeout(() => {
          controller.abort(new AccountMachinePublishLegTimeoutError(leg));
        }, tokenTimeoutMs);
        timeout.unref?.();
      });
      try {
        return await Promise.race([
          options.getAccessToken({
            ...(forceRefresh ? { forceRefresh: true } : {}),
            signal: controller.signal,
            timeoutMs: tokenTimeoutMs,
          }),
          aborted,
        ]);
      } finally {
        if (timeout) clearTimeout(timeout);
        if (rejectOnAbort) {
          controller.signal.removeEventListener("abort", rejectOnAbort);
        }
        activeControllers.delete(controller);
        addLegDuration("token", startedAt);
      }
    };
    const correlationId = createAccountDirectoryCorrelationId();
    const sendRegistration = async (
      token: string,
      registration: AccountMachineRegistration,
      baseUrl: string,
    ): Promise<Response> => {
      const remainingHttpBudgetMs = requestTimeoutMs - (legDurations.http ?? 0);
      if (remainingHttpBudgetMs <= 0) {
        throw new AccountMachinePublishLegTimeoutError("http");
      }
      const controller = new AbortController();
      activeControllers.add(controller);
      const startedAt = now();
      let timeout: ReturnType<typeof setTimeout> | null = null;
      let rejectOnAbort: (() => void) | null = null;
      const aborted = new Promise<never>((_resolve, reject) => {
        rejectOnAbort = () => reject(
          controller.signal.reason instanceof Error
            ? controller.signal.reason
            : new DOMException("The account-directory request was aborted.", "AbortError"),
        );
        controller.signal.addEventListener("abort", rejectOnAbort, { once: true });
        timeout = setTimeout(() => {
          controller.abort(new AccountMachinePublishLegTimeoutError("http"));
        }, remainingHttpBudgetMs);
        timeout.unref?.();
      });
      try {
        return await Promise.race([
          (options.fetchImpl ?? fetch)(`${baseUrl}/account/machines/register`, {
            method: "POST",
            headers: {
              accept: "application/json",
              authorization: `Bearer ${token}`,
              "content-type": "application/json",
              "x-ade-correlation-id": correlationId,
              [ACCOUNT_MACHINE_KEY_HEADER]: registration.machineKey,
            },
            body: JSON.stringify(registration),
            credentials: "omit",
            referrerPolicy: "no-referrer",
            cache: "no-store",
            redirect: "error",
            signal: controller.signal,
          }),
          aborted,
        ]);
      } finally {
        if (timeout) clearTimeout(timeout);
        if (rejectOnAbort) {
          controller.signal.removeEventListener("abort", rejectOnAbort);
        }
        activeControllers.delete(controller);
        addLegDuration("http", startedAt);
      }
    };

    if (options.isSyncEnabled?.() === false) {
      outcome("sync_disabled", {
        attemptAt,
        skipReason: "Account-directory publishing is disabled because sync is disabled.",
        directoryOrigin: null,
      });
      return;
    }

    let baseUrl: string | null = null;
    try {
      const configuredBaseUrl = options.directoryBaseUrl?.();
      let packagedSafeBaseUrl = configuredBaseUrl;
      if (shouldIgnoreDevelopmentAccountDirectoryUrl(
        configuredBaseUrl,
        process.env,
      )) {
        warnDevelopmentClerkIgnored();
        packagedSafeBaseUrl = undefined;
      }
      baseUrl = resolveTrustedAccountDirectoryBaseUrl(
        packagedSafeBaseUrl,
      );
    } catch {
      baseUrl = null;
    }
    if (!baseUrl) {
      outcome("invalid_directory_url", {
        attemptAt,
        skipReason: "The configured account-directory URL is invalid or untrusted.",
        directoryOrigin: null,
      });
      warnOnce("invalid_directory_url", "setup", legDurations);
      return;
    }
    const directoryOrigin = new URL(baseUrl).origin;

    let snapshot: AccountMachineRegistrationSnapshot | null;
    const snapshotStartedAt = now();
    try {
      snapshot = await options.getSnapshot();
    } catch {
      if (disposed) return;
      outcome("snapshot_failed", {
        attemptAt,
        skipReason: "The active sync snapshot could not be read.",
        directoryOrigin,
      });
      return;
    } finally {
      addLegDuration("snapshot", snapshotStartedAt);
    }
    if (disposed) return;
    if (!snapshot) {
      // A null snapshot while the publisher is running means another ADE process
      // on this machine holds the sync-host lease. Name it when the host can, so
      // the popover and `ade doctor` can tell the user which app to quit.
      let owner: CompetingSyncHostOwner | null = null;
      try {
        owner = options.readCompetingSyncHostOwner?.() ?? null;
      } catch {
        owner = null;
      }
      outcome("no_active_sync_scope", {
        attemptAt,
        skipReason: owner
          ? competingSyncHostSkipReason(owner)
          : "No active sync scope is available.",
        directoryOrigin,
      });
      return;
    }

    let machineKey = "";
    try {
      machineKey = options.getMachineKey().trim();
    } catch {
      // The typed outcome below is the public diagnostic; no identity detail is logged.
    }
    if (!machineKey) {
      outcome("machine_key_unavailable", {
        attemptAt,
        skipReason: "The machine directory key is unavailable.",
        directoryOrigin,
      });
      return;
    }
    if (!snapshot.pairingConnectInfo) {
      outcome("missing_pairing_connect_info", {
        attemptAt,
        skipReason: "Pairing connection information is unavailable.",
        directoryOrigin,
      });
      return;
    }
    const isHost = snapshot.runtimeRole
      ? snapshot.runtimeRole === "host"
      : snapshot.role === "brain";
    if (!isHost) {
      outcome("not_host", {
        attemptAt,
        skipReason: "This runtime is not the active sync host.",
        directoryOrigin,
      });
      return;
    }

    const publicKeyRawBase64 = readSigningPublicKey();
    if (options.getMachineIdentitySigningPublicKey && !publicKeyRawBase64) {
      outcome("machine_key_unavailable", {
        attemptAt,
        skipReason: "The machine identity signing key is unavailable.",
        directoryOrigin,
      });
      return;
    }
    const observedRegistration = buildAccountMachineRegistration({
      machineKey,
      snapshot,
      packageChannel: process.env.ADE_PACKAGE_CHANNEL,
      publicKeyRawBase64,
      powerPublication: readPowerPublication(),
      install: readAdeInstall(),
      updateTrack: options.readUpdateTrack?.() ?? null,
    });
    if (!observedRegistration) {
      outcome("machine_key_unavailable", {
        attemptAt,
        skipReason: "The machine registration could not be built.",
        directoryOrigin,
      });
      return;
    }
    observeRelayPublishState(relayPublishStateSignature(snapshot, observedRegistration));
    const observedReachableEndpointCount = observedRegistration.reachableEndpoints.length;

    let accountStatus: PublisherAccountStatus | null = null;
    try {
      accountStatus = options.getAccountStatus?.() ?? null;
    } catch {
      // A throwing status read is the same user-visible failure as an
      // "unreadable" one — the brain cannot obtain the session — so it belongs
      // to the same episode and reports the documented `read_error` code.
      observeSessionReadFailure("read_error");
      outcome("token_unreadable", {
        attemptAt,
        skipReason: `The ${BRAND.NAME} brain could not read account status.`,
        directoryOrigin,
        reachableEndpointCount: observedReachableEndpointCount,
        cause: "status_read_error",
      });
      return;
    }
    observeSessionReadState(accountStatus);
    // Ordered before the sign-out branch on purpose: a stale-token machine must
    // not fall through into the path that clears its retained Relay route.
    if (accountStatus && publisherSessionNeedsSignIn(accountStatus)) {
      if (await checkExpiredRemovalStatus(baseUrl, machineKey, accountStatus)) return;
      outcomeNeedsSignIn(accountStatus, observedReachableEndpointCount);
      return;
    }
    if (isPublisherSignedOut(accountStatus)) {
      clearRetainedRelayState();
      outcome("account_signed_out", {
        attemptAt,
        skipReason: `The ${BRAND.NAME} brain is signed out of the ${BRAND.NAME} account.`,
        directoryOrigin,
        reachableEndpointCount: observedReachableEndpointCount,
      });
      return;
    }
    const accountOwnerId = reconcileRetainedRelayOwner(accountStatus);

    // Relay readiness is sampled from multiple independently asynchronous
    // components (control socket, local bridge validation, listener handoff).
    // A momentary false sample must not overwrite the directory's last verified
    // Relay route and strand every browser/mobile client. Retain only a route
    // that THIS publisher successfully registered, for the same machine and
    // account owner, while Relay remains enabled. Explicit sign-out, owner
    // change, terminal auth rejection, or a genuinely disabled Relay clears the
    // retention boundary. The process-local compatibility path below retains
    // only a route this publisher successfully registered.
    const relayTemporarilyUnavailable = snapshot.routeHealth.relay.enabled === true
      && relayEndpoints(observedRegistration).length === 0;
    const relayVerificationFailed = Boolean(
      snapshot.routeHealth.relay.relayEndToEndFailure,
    );
    const canRetainRelay = relayTemporarilyUnavailable
      && !relayVerificationFailed
      && lastPublishedRelayState?.machineKey === machineKey
      && lastPublishedRelayState.accountOwnerId === accountOwnerId;
    const registrationWithRetainedRelay = canRetainRelay
      ? withRetainedRelayEndpoints(
          observedRegistration,
          lastPublishedRelayState?.endpoints ?? [],
        )
      : observedRegistration;
    // The server-side retention hint protects the same invariant across brain
    // restarts, where this process-local compatibility cache is necessarily
    // empty. Older directory deployments safely ignore the extra property and
    // still benefit from the process-local retained route above.
    const registrationWithRelayHint: AccountMachineRegistration = relayTemporarilyUnavailable
      && !relayVerificationFailed
      ? { ...registrationWithRetainedRelay, retainRelayEndpoints: true }
      : registrationWithRetainedRelay;
    // Consume the one-shot here, not at send time: every path below this point
    // either sends the request or abandons the attempt, and a pairing intent
    // that survived a failed attempt would eventually ride a heartbeat. The
    // early returns ABOVE never reach this line, which is why `publishPairing`
    // also clears the flag once its own attempt settles.
    const isPairingPublish = pendingPairingPublish;
    pendingPairingPublish = false;
    let pairingGrant: string | null = null;
    if (isPairingPublish) {
      try {
        pairingGrant = options.consumePairingGrant?.()?.trim() || null;
      } catch {
        pairingGrant = null;
      }
    }
    // Read here rather than in `buildAccountMachineRegistration`, because the
    // account id is the salt and the builder has no account context — it also
    // runs on the relay-state poll, which only compares route signatures and
    // never sends anything. A throwing or absent reader is an ordinary "no
    // anchor": this field must never be the reason a machine fails to publish.
    let hardwareId: string | null = null;
    if (options.readAccountHardwareId && accountOwnerId) {
      try {
        hardwareId = options.readAccountHardwareId(accountOwnerId)?.trim() || null;
      } catch {
        hardwareId = null;
      }
    }
    let inventory: MachineInventorySummary | null = null;
    try {
      inventory = (await options.getInventorySummary?.()) ?? null;
    } catch {
      // Inventory is additive decoration; a failed local probe must not lose
      // the machine's reachability heartbeat.
      inventory = null;
    }
    const registration: AccountMachineRegistration = {
      ...(isPairingPublish
        ? {
          ...registrationWithRelayHint,
          pairing: true,
          ...(pairingGrant ? { pairingGrant } : {}),
        }
        : registrationWithRelayHint),
      ...(hardwareId ? { hardwareId } : {}),
      ...(inventory ? { inventory } : {}),
      ...readUpdateAnnouncementFields(),
    };
    const reachableEndpointCount = registration.reachableEndpoints.length;

    let accessToken: string | null = null;
    try {
      accessToken = (await runTokenLeg("token", false))?.trim() || null;
    } catch (error) {
      if (disposed) return;
      if (error instanceof AccountMachinePublishLegTimeoutError) {
        recordTransientFailure();
        outcome("token_timeout", {
          attemptAt,
          skipReason: `The ${BRAND.NAME} account token refresh timed out.`,
          directoryOrigin,
          reachableEndpointCount,
        });
        warnOnce("token_timeout", "token", legDurations);
        return;
      }
      // A refresh that threw while signed in is often a network blip, a Clerk
      // 5xx or a peer mid-rotation, which clears on its own. Calling it
      // `token_unreadable` skipped the fast retry and offered a brain-restart
      // Repair for a flaky network. A grant that is really dead is marked
      // `expired` before the throw, so the status is re-read first.
      let statusAfterFailure: PublisherAccountStatus | null = null;
      try {
        statusAfterFailure = options.getAccountStatus?.() ?? null;
      } catch {
        statusAfterFailure = null;
      }
      if (statusAfterFailure && publisherSessionNeedsSignIn(statusAfterFailure)) {
        if (await checkExpiredRemovalStatus(baseUrl, machineKey, statusAfterFailure, true)) return;
        outcomeNeedsSignIn(statusAfterFailure, reachableEndpointCount);
        return;
      }
      // Signed out while the refresh ran (often what aborted it): the same
      // deliberate sign-out the status check above handles.
      if (isPublisherSignedOut(statusAfterFailure)) {
        clearRetainedRelayState();
        outcome("account_signed_out", {
          attemptAt,
          skipReason: `The ${BRAND.NAME} brain is signed out of the ${BRAND.NAME} account.`,
          directoryOrigin,
          reachableEndpointCount,
        });
        return;
      }
      if (isTransientAccountTokenError(error)) {
        recordTransientFailure();
        outcome("transport_error", {
          attemptAt,
          skipReason: `The ${BRAND.NAME} account token refresh failed; retrying.`,
          directoryOrigin,
          reachableEndpointCount,
          leg: "token",
          cause: "token_refresh_failed",
        });
        warnOnce("token_refresh_failed", "token", legDurations, {
          errorKind: error instanceof Error ? error.name : "unknown",
        });
        return;
      }
      // Fails the same way next time: reported below as `no_access_token`.
      accessToken = null;
    }
    if (disposed) return;
    if (!accessToken) {
      outcome("token_unreadable", {
        attemptAt,
        skipReason: `The ${BRAND.NAME} brain could not read or refresh the account token.`,
        directoryOrigin,
        reachableEndpointCount,
        cause: "no_access_token",
      });
      return;
    }

    try {
      let response = await sendRegistration(accessToken, registration, baseUrl);
      let sentToken = accessToken;
      let firstUnauthorizedReason: string | null = null;
      if (response.status === 401) {
        firstUnauthorizedReason = await readHttpReasonBounded(response);
        let refreshedToken: string | null = null;
        try {
          refreshedToken = (await runTokenLeg("token_refresh_401", true))?.trim() || null;
        } catch (error) {
          if (disposed) return;
          if (error instanceof AccountMachinePublishLegTimeoutError) {
            recordTransientFailure();
            outcome("token_timeout", {
              attemptAt,
              skipReason: `The ${BRAND.NAME} account token refresh after HTTP 401 timed out.`,
              directoryOrigin,
              lastHttpStatus: 401,
              lastHttpReason: firstUnauthorizedReason,
              reachableEndpointCount,
            });
            warnOnce(
              "token_timeout",
              "token_refresh_401",
              legDurations,
              { status: 401 },
            );
            return;
          }
          // Preserve the first unauthorized response and its parsed reason.
        }
        if (disposed) return;
        if (refreshedToken) {
          response = await sendRegistration(refreshedToken, registration, baseUrl);
          sentToken = refreshedToken;
        }
      }
      if (!response.ok) {
        // A removed machine is terminal, not transient: the directory will keep
        // answering 403 and the heartbeat that retries is the very thing that
        // used to resurrect the deleted roster row. Stop the loop and say so.
        const revocation = await readMachineRevokedBounded(response);
        if (revocation) {
          // Both codes are terminal for the heartbeat: the account still does
          // not include this machine, and retrying on a timer is what made a
          // removal non-durable. Only the sentence differs.
          // Recorded before the latch so a listener that reads the health
          // during the sign-out sees this refusal, not the previous attempt.
          lastPairingRefusalCode = revocation.code;
          outcome("http_error", {
            attemptAt,
            skipReason: revocation.signOut
              ? `This computer was removed from your ${BRAND.NAME} account and signed out. Sign in to use it again.`
              : revocation.code === "pairing_authentication_required"
                ? PAIRING_REAUTHENTICATION_REQUIRED_MESSAGE
                : `This machine was removed from your ${BRAND.NAME} account. Pair it again to reconnect.`,
            directoryOrigin,
            lastHttpStatus: response.status,
            lastHttpReason: revocation.code,
            reachableEndpointCount,
          });
          enterMachineRevoked(revocation.revokedAt, revocation.signOut);
          clearRetainedRelayState();
          if (revocation.wipe && options.onWipeRequested && !wipeHandedOver) {
            wipeHandedOver = true;
            try {
              options.onWipeRequested({ baseUrl, machineKey, ...revocation.wipe });
            } catch (error) {
              options.logger?.warn("account.machine_wipe_handoff_failed", {
                error: error instanceof Error ? error.message : String(error),
              });
            }
          }
          resetPublishCadence();
          return;
        }
        // Always drain the final response, even when the first 401 already
        // supplied the user-facing reason. Leaving a replacement 401 body
        // unread can prevent the HTTP connection from being reused.
        const responseReason = await readHttpReasonBounded(response);
        const httpReason = response.status === 401 && firstUnauthorizedReason
          ? firstUnauthorizedReason
          : responseReason;
        if (response.status >= 500) recordTransientFailure();
        else resetPublishCadence();
        if (response.status === 401 || response.status === 403) {
          clearRetainedRelayState();
        }
        outcome("http_error", {
          attemptAt,
          skipReason: httpReason
            ? `The account directory returned HTTP ${response.status}: ${httpReason}`
            : `The account directory returned HTTP ${response.status}.`,
          directoryOrigin,
          lastHttpStatus: response.status,
          lastHttpReason: httpReason,
          reachableEndpointCount,
        });
        warnOnce("http_error", "http", legDurations, { status: response.status });
        return;
      }
      // Read before draining, once for every reader below.
      const answer = await readRegisterAnswerBounded(response);
      // A forgotten computer's heartbeat is answered without a write: it stays
      // signed in but off the account's list. Beat slowly, and never put it
      // back on a timer; only a deliberate re-pair (`pairing: true`) does.
      const forgottenAt = forgottenAtOf(answer, attemptAt);
      if (forgottenAt !== machineForgottenAt) {
        options.logger?.info?.("account.machine_forgotten_state", { forgotten: forgottenAt != null });
        options.onForgottenChanged?.(forgottenAt);
      }
      machineForgottenAt = forgottenAt;
      // A directory that reports retired keys is telling this machine its
      // rotation landed cleanly; nothing has to act on it, but an unexplained
      // rotation is exactly what nobody could explain last time.
      if (options.confirmSupersededMachineKeys) {
        try {
          const superseded = supersededMachineKeysOf(answer);
          const confirmed = superseded.length > 0
            ? options.confirmSupersededMachineKeys(superseded)
            : [];
          if (confirmed.length > 0) {
            options.logger?.info?.("account.machine_identity_superseded_confirmed", {
              machineKey,
              previousMachineKeys: confirmed,
            });
          }
        } catch {
          // Never fail a good publish over bookkeeping.
        }
      }
      // A forgotten computer's project copies left the account with it; its
      // heartbeat must not send them back.
      if (options.onPublished && machineForgottenAt == null) {
        try {
          options.onPublished({
            baseUrl,
            accessToken: sentToken,
            machineKey,
            accountOwnerId,
            accountProjectsCursor: accountProjectsCursorOf(answer),
            wipedDeviceIds: wipedDeviceIdsOf(answer),
            removedDeviceIds: removedDeviceIdsOf(answer),
          });
        } catch (error) {
          // The account project sync is decoration on the heartbeat.
          options.logger?.warn("account.on_published_failed", {
            error: error instanceof Error ? error.message : String(error),
          });
        }
      }
      await response.body?.cancel().catch(() => {});
      lastWarning = null;
      resetPublishCadence();
      const publishedRelayEndpoints = relayEndpoints(registration);
      lastPublishedRelayState = publishedRelayEndpoints.length > 0
        ? {
            machineKey,
            accountOwnerId,
            endpoints: publishedRelayEndpoints,
          }
        : null;
      outcome("published", {
        attemptAt,
        skipReason: null,
        directoryOrigin,
        lastHttpStatus: response.status,
        reachableEndpointCount,
        succeededAt: now(),
      });
      successfulPublishCount += 1;
      const logMeta = { legDurationsMs: { ...legDurations } };
      const slow = Object.values(legDurations).some(
        (duration) => duration != null && duration > SLOW_PUBLISH_LEG_MS,
      );
      // A publish that went through is a success however slow; the leg times
      // are in the local log, never a Sentry Log of their own.
      if (slow) {
        options.logger?.info?.("account.machine_publish_ok", { ...logMeta, slow: true });
      } else if (successfulPublishCount === 1 || successfulPublishCount % PUBLISH_INFO_INTERVAL === 0) {
        options.logger?.info?.("account.machine_publish_ok", logMeta);
      } else {
        options.logger?.debug?.("account.machine_publish_ok", logMeta);
      }
    } catch (error) {
      if (disposed) return;
      const isHttpTimeout = error instanceof AccountMachinePublishLegTimeoutError
        && error.leg === "http";
      const state = isHttpTimeout ? "http_timeout" : "transport_error";
      recordTransientFailure();
      outcome(state, {
        attemptAt,
        skipReason: state === "http_timeout"
          ? "The account-directory publish request timed out."
          : "The account-directory publish request could not reach the service.",
        directoryOrigin,
        reachableEndpointCount,
      });
      warnOnce(state, "http", legDurations, {
        errorKind: error instanceof Error ? error.name : "unknown",
      });
    }
  };

  const publishNow = (): Promise<void> => {
    if (disposed) return Promise.resolve();
    if (inFlight) return inFlight;
    const stopTracking = trackBrainLoopWatchdogCommand("account.machine_publish");
    const current = publish()
      .catch((error) => {
        const attemptAt = now();
        recordOutcome("transport_error", {
          attemptAt,
          leg: "setup",
          skipReason: "The account-directory publisher failed unexpectedly.",
          directoryOrigin: health.directoryOrigin,
          reachableEndpointCount: health.reachableEndpointCount,
        });
        warnOnce("transport_error", "setup", health.lastLegDurations, {
          errorKind: error instanceof Error ? error.name : "unknown",
        });
      })
      .finally(() => {
        stopTracking();
        if (inFlight === current) inFlight = null;
      });
    inFlight = current;
    return current;
  };

  const clearHeartbeatTimer = (): void => {
    if (heartbeatTimer) clearTimeout(heartbeatTimer);
    heartbeatTimer = null;
  };

  const schedule = (): void => {
    // No heartbeat after revocation: re-registering on a timer is what made a
    // removal non-durable in the first place.
    if (!started || disposed || machineRevoked || heartbeatTimer) return;
    const retryDelay = transientFailureCount > 0
      ? ACCOUNT_MACHINE_RETRY_BACKOFF_MS[
          Math.min(transientFailureCount, ACCOUNT_MACHINE_RETRY_BACKOFF_MS.length) - 1
        ]
      : machineForgottenAt != null
        ? Math.max(heartbeatMs, ACCOUNT_MACHINE_FORGOTTEN_HEARTBEAT_MS)
        : heartbeatMs;
    heartbeatTimer = setTimeout(() => {
      heartbeatTimer = null;
      void publishNow().finally(schedule);
    }, retryDelay);
    heartbeatTimer.unref?.();
  };

  const requestTriggeredPublish = (): void => {
    // A relay-state write becomes the new heartbeat anchor, avoiding a second
    // directory write when the old 60-second deadline arrives.
    clearHeartbeatTimer();
    if (triggeredPublishPending) return;
    triggeredPublishPending = true;
    const current = inFlight;
    const run = (): void => {
      triggeredPublishPending = false;
      if (disposed) return;
      clearHeartbeatTimer();
      void publishNow().finally(() => {
        clearHeartbeatTimer();
        schedule();
      });
    };
    if (current) void current.then(run, run);
    else run();
  };

  /**
   * Publish the current power state right now, within a hard time budget.
   *
   * Used for the pre-suspend beat, which is the whole point of announcing sleep
   * at all: the directory learns the machine is going down while it can still
   * be told, so a phone shows "Asleep" instead of a stale "Connected". It does
   * not reuse an in-flight attempt — that request was built before the suspend
   * and still says the machine is awake.
   */
  const publishFreshWithinBudget = async (
    budgetMs: number,
    options: { sendWhenLate?: boolean } = {},
  ): Promise<void> => {
    if (!started || disposed) return;
    const deadline = now() + Math.max(250, Math.floor(budgetMs));
    const bounded = (promise: Promise<unknown>): Promise<void> => new Promise((resolve) => {
      let settled = false;
      const finish = (): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(finish, Math.max(0, deadline - now()));
      timer.unref?.();
      void promise.then(finish, finish);
    });
    const stale = inFlight;
    if (stale) await bounded(stale);
    if (disposed) return;
    if (now() >= deadline) {
      // The caller can wait no longer. A beat that carries news the stale one
      // lacks (an update install) still goes out once that one ends, unwaited.
      if (options.sendWhenLate) {
        void (stale ?? Promise.resolve()).then(async () => {
          if (disposed) return;
          clearHeartbeatTimer();
          await publishNow();
          schedule();
        });
      }
      return;
    }
    clearHeartbeatTimer();
    await bounded(publishNow());
    schedule();
  };

  /**
   * One pre-suspend write per suspend, no matter how many callers ask for it.
   *
   * The suspend arrives twice by design: the power source emits it to this
   * publisher's own subscription, and the host that announced it also awaits a
   * bounded write so it has something real to hold the machine open for.
   * Without coalescing those are two HTTPS round trips inside a window that
   * barely fits one.
   */
  let powerPublishInFlight: Promise<void> | null = null;
  const publishPowerStateNowOnce = (budgetMs: number): Promise<void> => {
    const existing = powerPublishInFlight;
    if (existing) return existing;
    const run = publishFreshWithinBudget(budgetMs).finally(() => {
      if (powerPublishInFlight === run) powerPublishInFlight = null;
    });
    powerPublishInFlight = run;
    return run;
  };

  const inspectRelayPublishState = async (): Promise<void> => {
    if (!started || disposed || options.isSyncEnabled?.() === false) return;
    try {
      const accountStatus = options.getAccountStatus?.() ?? null;
      if (publisherSessionNeedsSignIn(accountStatus)) return;
      if (isPublisherSignedOut(accountStatus)) {
        clearRetainedRelayState();
        return;
      }
      reconcileRetainedRelayOwner(accountStatus);
    } catch {
      return;
    }

    let snapshot: AccountMachineRegistrationSnapshot | null;
    try {
      snapshot = await options.getSnapshot();
    } catch {
      return;
    }
    if (disposed || !snapshot) return;

    let machineKey = "";
    try {
      machineKey = options.getMachineKey().trim();
    } catch {
      return;
    }
    if (!machineKey) return;
    const publicKeyRawBase64 = readSigningPublicKey();
    if (options.getMachineIdentitySigningPublicKey && !publicKeyRawBase64) return;
    const registration = buildAccountMachineRegistration({
      machineKey,
      snapshot,
      packageChannel: process.env.ADE_PACKAGE_CHANNEL,
      publicKeyRawBase64,
      install: readAdeInstall(),
    });
    if (!registration) return;

    const signature = relayPublishStateSignature(snapshot, registration);
    // A first valid observation also publishes: startup may have run before an
    // active sync scope existed, and waiting for the heartbeat would re-create
    // the directory's one-heartbeat connected-machine delay.
    if (observeRelayPublishState(signature)) {
      requestTriggeredPublish();
    }
  };

  const scheduleRelayStatePoll = (): void => {
    if (!started || disposed || relayStatePollTimer) return;
    relayStatePollTimer = setTimeout(() => {
      relayStatePollTimer = null;
      // The observation window also debounces/coalesces rapid tunnel
      // readiness changes without coupling this publisher to the tunnel client.
      void inspectRelayPublishState().finally(scheduleRelayStatePoll);
    }, relayStatePollMs);
    relayStatePollTimer.unref?.();
  };

  const publisherApi = {
    start(): void {
      if (started || disposed) return;
      started = true;
      unsubscribeSignIn = options.subscribeToSignIn?.(() => {
        // A computer the account removed and signed out comes back with this
        // sign-in. The re-pair goes first: until it lands, the account still
        // refuses this computer on every route.
        if (machineSignedOut) {
          void publisherApi.publishPairing().catch(() => undefined);
          return;
        }
        // If sign-in races an older signed-out attempt, run once more after it
        // settles instead of coalescing away the auth transition for 30s.
        requestTriggeredPublish();
      }) ?? null;
      unsubscribePower = options.powerSource?.subscribe((event) => {
        if (event.kind === "suspend") {
          void publishPowerStateNowOnce(PRE_SUSPEND_PUBLISH_BUDGET_MS);
          return;
        }
        if (event.kind === "resume") {
          // Say "awake" at once. Waiting up to 60 s for the heartbeat would
          // leave a woken machine reading as asleep for longer than it took to
          // wake up.
          requestTriggeredPublish();
        }
        // A battery or wall-power change rides the next heartbeat. It is worth
        // a few seconds of staleness to keep the directory write rate exactly
        // where it was.
      }) ?? null;
      void publishNow().finally(schedule);
      scheduleRelayStatePoll();
    },

    publishNow,

    /**
     * Publish this machine's power state immediately, bounded by `budgetMs`.
     * Exposed for hosts that learn of a suspend through their own hook and
     * want the pre-suspend beat sent before they hand control back to the OS.
     */
    publishPowerStateNow(budgetMs: number = PRE_SUSPEND_PUBLISH_BUDGET_MS): Promise<void> {
      return publishPowerStateNowOnce(budgetMs);
    },

    /**
     * Publish this machine's update state (`readUpdateAnnouncement`) now,
     * bounded by `budgetMs`. Called right before an install stops the brain,
     * and when an aborted install clears it. Never throws and never waits past
     * the budget: the install must not depend on the directory.
     */
    async publishUpdateTransition(budgetMs: number = UPDATE_TRANSITION_PUBLISH_BUDGET_MS): Promise<void> {
      try {
        await publishFreshWithinBudget(budgetMs, { sendWhenLate: true });
      } catch {
        // Best effort by contract.
      }
    },

    /**
     * Register this machine as a deliberate, user-initiated link — the only
     * request that carries `pairing: true` and therefore the only one the
     * directory accepts as clearing a revocation. Call it from an explicit
     * pairing action, never from a timer or a status change.
     *
     * Reports whether the directory actually accepted the re-pair, because the
     * push half of the removal may only be lifted together with this one: a
     * machine back on the roster but still push-gated is worse than one that is
     * plainly gone.
     */
    async publishPairing(): Promise<AccountMachinePairingResult> {
      if (disposed) {
        return {
          published: false,
          revoked: machineRevoked,
          state: health.state,
          reason: "The account-directory publisher is no longer running.",
        };
      }
      // The pairing request itself is what proves the machine may re-join, so
      // lift the local stop before sending; a still-revoked machine will simply
      // be told so again.
      machineRevoked = false;
      machineRevokedAt = null;
      machineSignedOut = false;
      resetPublishCadence();
      clearHeartbeatTimer();
      // An in-flight heartbeat would consume the one-shot without the pairing
      // intent (`publish` reads the flag mid-attempt, after its early returns),
      // so wait it out and only then arm the flag — that way it can only ride
      // the request this call is about to make.
      if (inFlight) await inFlight.catch(() => {});
      pendingPairingPublish = true;
      const publishesBefore = successfulPublishCount;
      await publishNow();
      // Scope the one-shot to THIS call. `publish` consumes the flag only once
      // it is past its early returns, so an attempt abandoned before that point
      // (no sync scope, no machine key, signed out, …) would otherwise leave the
      // intent armed for the very next 60-second heartbeat — which would then
      // send `pairing: true` plus the single-use grant on a request the user
      // never made, spending the grant and possibly clearing a revocation the
      // owner applied in the meantime. Clearing it here is a no-op on the
      // success path, where `publish` already consumed it.
      pendingPairingPublish = false;
      schedule();
      // Counted, not inferred from health: only a 2xx registration increments
      // it, so a pairing attempt that was skipped (no token, no snapshot) or
      // rejected can never read as accepted.
      const published = successfulPublishCount > publishesBefore;
      return {
        published,
        revoked: machineRevoked,
        state: health.state,
        reason: published
          ? null
          : health.skipReason
            ?? "The account directory did not accept this machine.",
        // Omitted rather than nulled when there is no code, so the field is
        // purely additive on the wire and an older reader sees nothing new.
        ...(published || !lastPairingRefusalCode
          ? {}
          : { reasonCode: lastPairingRefusalCode }),
      };
    },

    /** Terminal removal state, for callers that must explain the stop. */
    getMachineRevocation(): { revoked: boolean; revokedAt: string | null } {
      return { revoked: machineRevoked, revokedAt: machineRevokedAt };
    },

    requestPublishAfterCurrentAttempt(): void {
      requestTriggeredPublish();
    },

    /**
     * Record that the automatic repair gave up on this machine's refusal, so
     * the desktop can say so. Not a state change: the heartbeat stays where
     * the refusal left it.
     */
    recordPairingRecoveryGaveUp(atMs: number = Date.now()): void {
      recoveryGaveUpAtMs = atMs;
    },

    /** The automatic repair is trying again, so the old give-up no longer holds. */
    clearPairingRecoveryGaveUp(): void {
      recoveryGaveUpAtMs = null;
    },

    getPublisherHealth(): SyncAccountDirectoryHealth {
      return {
        ...health,
        lastLegDurations: { ...health.lastLegDurations },
        // Only while the removal is latched: a stale date next to a healthy
        // publish would tell the desktop this machine is still removed.
        ...(machineRevoked && machineRevokedAt ? { revokedAt: machineRevokedAt } : {}),
        ...(machineRevoked && machineSignedOut ? { signOut: true } : {}),
        ...(machineForgottenAt != null ? { forgottenAt: machineForgottenAt } : {}),
        ...(recoveryGaveUpAtMs != null ? { recoveryGaveUpAt: recoveryGaveUpAtMs } : {}),
      };
    },

    /** Epoch ms the account hid this computer ("Forget"), or null while it is listed. */
    getForgottenAt(): number | null {
      return machineForgottenAt;
    },

    dispose(): void {
      disposed = true;
      started = false;
      clearRetainedRelayState();
      clearHeartbeatTimer();
      if (relayStatePollTimer) clearTimeout(relayStatePollTimer);
      relayStatePollTimer = null;
      for (const controller of activeControllers) {
        controller.abort(new DOMException("The account publisher was disposed.", "AbortError"));
      }
      activeControllers.clear();
      unsubscribeSignIn?.();
      unsubscribeSignIn = null;
      unsubscribePower?.();
      unsubscribePower = null;
    },
  };
  return publisherApi;
}

export type AccountMachinePublisherService = ReturnType<
  typeof createAccountMachinePublisherService
>;

/**
 * Brain-level composition seam. Keeps account credential resolution out of the
 * already-large CLI coordinator while preserving one publisher per brain.
 */
export function createBrainAccountMachinePublisherService(options: {
  secretsDir: string;
  /** The running DAEX version: its track, when the person never chose one. Left out, no track is sent. */
  runningVersion?: string;
  projectRoots: () => Iterable<string>;
  isSyncEnabled: () => boolean;
  getSnapshot: () => Promise<AccountMachineRegistrationSnapshot | null>;
  getMachineKey: () => string;
  /**
   * Passed in rather than built here, from the ONE relay store the caller
   * already holds. Two instances over one identity file is two of everything
   * that file protects — two backup reconcilers, two rotation-lock clients —
   * and the machine key this publisher reports comes from the caller's instance
   * anyway, so a private second one could confirm a supersession against a
   * different read of the same file.
   */
  confirmSupersededMachineKeys: (keys: readonly unknown[]) => string[];
  directoryBaseUrl?: () => string | null | undefined;
  logger: BrainAccountMachinePublisherLogger;
  captureAnalytics?: (input: ProductAnalyticsCapture) => void;
  /** See the same option on `createAccountMachinePublisherService`. */
  onSustainedFailure?: (input: { code: SyncAccountDirectoryHealth["state"] }) => void;
  /** See the same option on `createAccountMachinePublisherService`. */
  onPublished?: (input: AccountMachinePublishedEvent) => void;
  /**
   * See `onWipeRequested` on `createAccountMachinePublisherService`. Adds
   * `signReceipt`, which signs with this computer's identity key: the wipe
   * must sign before it deletes that key.
   */
  onWipeRequested?: (input: { baseUrl: string; machineKey: string; signReceipt: (message: string) => string } & AccountMachineWipeInstruction) => void;
  /** Best-effort provider/preset counts for the 60-second directory beat. */
  getInventorySummary?: () => Promise<MachineInventorySummary | null>;
  /** See the same option on `createAccountMachinePublisherService`. */
  readCompetingSyncHostOwner?: () => CompetingSyncHostOwner | null;
  /**
   * Override the machine power source. Tests pass `null` to keep the brain's
   * poll and gap timers out of a suite; a host with a precise suspend hook can
   * pass its own source instead.
   */
  powerSource?: MachinePowerSource | null;
}): AccountMachinePublisherService {
  const accountAuthService = getSharedAccountAuthService({
    secretsDir: options.secretsDir,
    projectRoots: options.projectRoots,
    logger: options.logger,
  });
  const signingStore = createMachineIdentitySigningStore({
    filePath: path.join(options.secretsDir, MACHINE_IDENTITY_SIGNING_FILE_NAME),
    logger: options.logger,
  });
  // The brain is plain Node — no Electron, no `powerMonitor` — so its sleep
  // detection is the heartbeat gap, which needs no platform code and therefore
  // works identically on macOS, Windows, and Linux (where there is no ADE
  // desktop app at all). Borrowed, never built: a second monitor would mean a
  // second poll loop and a second gap detector answering the same question
  // differently from the one the chat service is watching.
  const powerSource = options.powerSource === undefined
    ? borrowSharedMachinePowerSource()
    : options.powerSource;
  let repairedRemoval: string | null = null;
  const publisher: AccountMachinePublisherService = createAccountMachinePublisherService({
    ...(powerSource ? { powerSource } : {}),
    getAccessToken: (tokenOptions) => requireSignedInAccountAccessToken(
      accountAuthService,
      tokenOptions,
    ),
    getAccountStatus: () => {
      const status = accountAuthService.getStatus();
      return {
        signedIn: status.signedIn,
        userId: status.userId,
        source: status.source ?? null,
        // Why `signedIn` is false, not just that it is. The publisher holds a
        // machine's Relay route across an expired/unreadable session and drops
        // it only for a deliberate sign-out.
        sessionState: status.sessionState,
        sessionReadState: accountAuthService.getSessionReadState(),
        sessionReadFailureReason: accountAuthService.getSessionReadFailureReason(),
      };
    },
    isSyncEnabled: options.isSyncEnabled,
    getSnapshot: options.getSnapshot,
    getMachineKey: options.getMachineKey,
    getInventorySummary: options.getInventorySummary,
    readUpdateAnnouncement: () => {
      const updating = readHostUpdatingState();
      return updating ? { targetVersion: updating.targetVersion ?? null } : null;
    },
    readUpdateTrack: () => (options.runningVersion && !isAdeCloudComputer() ? resolveCloudUpdateTrack(options.runningVersion) : null),
    readCompetingSyncHostOwner: options.readCompetingSyncHostOwner,
    getMachineIdentitySigningPublicKey: () =>
      signingStore.getOrCreate().publicKeyRawBase64,
    signMachineMessage: (message) =>
      cryptoSign(null, Buffer.from(message, "utf8"), signingStore.getOrCreate().privateKey).toString("base64"),
    getExpiredSessionUserId: () => accountAuthService.getExpiredSessionUserId?.() ?? null,
    // Same shared auth service the access token comes from, so the grant a
    // device sign-in earned in this brain reaches the publish that needs it.
    consumePairingGrant: () => accountAuthService.consumePairingGrant(),
    confirmSupersededMachineKeys: options.confirmSupersededMachineKeys,
    onPublished: (event) => {
      // Once per grant: lets a later "Remove from account" end this
      // computer's sign-in on the server. Fire and forget.
      void accountAuthService.ensureGrantEscrowed?.({
        baseUrl: event.baseUrl,
        machineKey: event.machineKey,
        accessToken: event.accessToken,
      });
      options.onPublished?.(event);
    },
    // The account removed this computer and said to sign it out, unless
    // someone signed in here after the removal: then it re-pairs, once per
    // removal (a refused re-pair must not loop).
    onRemovedFromAccount: ({ revokedAt }) => {
      signOutRemovedComputer(
        {
          account: accountAuthService,
          captureAnalytics: options.captureAnalytics,
          logger: options.logger,
          onSignedInSinceRemoval: () => {
            const removal = revokedAt ?? "unknown";
            if (repairedRemoval === removal) return;
            repairedRemoval = removal;
            void publisher.publishPairing().catch(() => undefined);
          },
        },
        { revokedAt, source: "directory_register" },
      );
    },
    // The Activity publisher reads this: a forgotten computer publishes none.
    // Listed again ("Show again" or a reconnect): Forget dropped its lanes
    // from the account index, so they go up again even if none changed.
    onForgottenChanged: (forgottenAt) => {
      setLocalMachineForgottenAt(forgottenAt);
      if (forgottenAt == null) resendAccountLanes();
    },
    ...(options.onWipeRequested
      ? {
          onWipeRequested: (wipe: { baseUrl: string; machineKey: string } & AccountMachineWipeInstruction) => options.onWipeRequested?.({
            ...wipe,
            signReceipt: (message) => cryptoSign(null, Buffer.from(message, "utf8"), signingStore.getOrCreate().privateKey).toString("base64"),
          }),
        }
      : {}),
    // The only identity input that does not come out of `secretsDir`, which is
    // the entire point: everything else in this composition is destroyed by the
    // `~/.ade` wipe this anchor exists to survive. Cached for the process, so
    // the heartbeat pays for the lookup once.
    //
    // The ADE home path is what keeps a Beta install from claiming Stable's
    // row: the platform UUID underneath is shared by every ADE on the box, and
    // the install's own home directory is the thing that differs. It is the
    // parent of `secretsDir` by construction (`<adeHome>/secrets`), so the
    // publisher anchors the install it actually serves rather than whatever
    // `ADE_HOME` this process happened to launch with.
    //
    // A DAEX Cloud computer sends none: its machines are copies of one image,
    // so the platform id under the anchor can be the same on every one (a Mac
    // VM cloned with its machine identifier), and the directory would fold two
    // live computers of one account into one row. Its identity is its own
    // drive or disk, which no reinstall wipes (the Linux image deletes its
    // machine-id for the same reason).
    readAccountHardwareId: (userId) =>
      isAdeCloudComputer() ? null : readAccountHardwareId(userId, path.dirname(options.secretsDir)),
    directoryBaseUrl: () => {
      const explicit = options.directoryBaseUrl?.();
      if (explicit?.trim()) {
        if (!shouldIgnoreDevelopmentAccountDirectoryUrl(explicit, process.env)) {
          return explicit;
        }
        warnDevelopmentClerkIgnored();
      }
      return resolveOfficialAccountDirectoryBaseUrl({
        env: process.env,
        projectRoots: options.projectRoots(),
      });
    },
    subscribeToSignIn: (listener) => accountAuthService.onSignedIn(listener),
    logger: options.logger,
    captureAnalytics: options.captureAnalytics,
    onSustainedFailure: options.onSustainedFailure,
  });
  // The same sign-out path for any other account or relay request that hears
  // this computer was removed (`machine_signed_out`) is installed by the brain.
  return publisher;
}
