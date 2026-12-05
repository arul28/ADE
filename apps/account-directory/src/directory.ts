import {
  handleDeviceAuthorizationRequest,
  type DeviceAuthorizationRequestOptions,
} from "./deviceAuthorization";
import { handleDeviceAppApprovalRequest, type DeviceAppApprovalOptions } from "./deviceAppApproval";
import { authenticate, type CallerTokenEnv } from "./callerToken";
import {
  callActivityRelay,
  signOutRelayMachine,
  type ActivityRelayEnv,
  type ActivityRelayOptions,
} from "./activityRelay";
import {
  createPairingProofBroker,
  mintPairingGrant,
  type PairingProofBroker,
} from "./pairingGrants";
import { boundedDisplayText } from "./displayText";
import { machineUpdateDisconnectMaskMs } from "../../desktop/src/shared/machineUpdating";
import { readBoundedBody } from "./sinkUtils";
import { cloudflareTransientKind, logCloudflareTransient, transientUnavailableResponse } from "./cloudflareTransient";
import { logDirectoryLifecycle, logDirectoryRefusal } from "./logging";
import { scrubString } from "./sentryScrub";
import { trustedHttpsOrigin } from "./trustedOrigin";
import { ACCOUNT_PROJECTS_CURSOR_FIELD } from "./accountProjects/contract";
import { deleteMachineCopies, readAccountProjectsCursor } from "./accountProjects/store";
import { dropAccountLanes } from "./accountLanes/routes";
import { logCloud, reportCloudFailure } from "./cloud/store";
import { jsonWithEtag } from "./cloud/http";
import { computerStateOf } from "./cloud/projectOverview";
import type { CloudComputerState, CloudUpdateChannel } from "./cloud/contract";
import {
  handleWipeReceipt,
  listMachineWipes,
  pendingWipeForRegister,
  listWipedDeviceIds,
  requestMachineWipe,
  verifyEd25519Signature,
} from "./machineWipes";
import {
  escrowDeviceGrant,
  MAX_REFRESH_TOKEN_CHARS,
  refuseSignedOutMachine,
  requestMachineKey,
  revokeMachineGrants,
  storeMachineGrant,
  type GrantRevocationSummary,
  type MachineGrantEnv,
} from "./machineGrants";

export type { ActivityRelayOptions } from "./activityRelay";

export type Env = CallerTokenEnv & ActivityRelayEnv & Omit<MachineGrantEnv, keyof CallerTokenEnv> & {
  DB: D1Database;
  WEB_CLIENT_ORIGIN?: string;
  ONLINE_WINDOW_MS?: string;
};

export type DirectoryRequestOptions = DeviceAuthorizationRequestOptions
  & Partial<Pick<DeviceAppApprovalOptions, "authenticateCaller">>
  & {
    activityRelay?: ActivityRelayOptions;
  };

type MachineRow = {
  user_id: string;
  machine_key: string;
  device_id: string | null;
  name: string | null;
  custom_name: string | null;
  platform: string | null;
  device_type: string | null;
  pubkey: string | null;
  reachable_endpoints: string | null;
  power: string | null;
  sleep_state: string | null;
  sleep_state_at: number | null;
  update_state: string | null;
  update_target_version: string | null;
  update_state_at: number | null;
  channel: string | null;
  ade_home: string | null;
  last_seen_at: number | null;
  created_at: number | null;
};

/**
 * Every column `machineRecord` reads, in one place.
 *
 * Four routes select the same machine row and all four must stay in step with
 * `MachineRow`: a column added to one select and forgotten in another surfaces
 * as a field that is present on the register response and missing from the
 * list.
 */
const MACHINE_ROW_COLUMNS = `user_id, machine_key, device_id, name, custom_name, platform, device_type,
           pubkey, reachable_endpoints, power, sleep_state, sleep_state_at,
           update_state, update_target_version, update_state_at,
           channel, ade_home, last_seen_at, created_at`;

type ReachableEndpoint = {
  kind: "lan" | "tailnet" | "relay";
  url?: string;
  host?: string;
  port?: number;
};

/**
 * A machine's power state, as it reported it.
 *
 * Every field is independently nullable and the whole object is optional: a
 * host built before this existed sends none of it, and a machine with no
 * battery (a desktop, a server) sends `batteryPercent: null` rather than a
 * zero. Reading "0%" off a Mac Studio would be worse than reading nothing.
 */
type MachinePowerState = {
  batteryPercent: number | null;
  charging: boolean | null;
  onExternalPower: boolean | null;
};

/**
 * What the machine last said about being awake.
 *
 * "asleep" is a STATED fact — a host announces its suspend in the beat before
 * the machine goes dark — which is what lets a client distinguish a sleeping
 * machine from an unreachable one instead of showing "Connected" to a laptop
 * whose lid has been shut for an hour. Clients still infer sleep from recent
 * silence when this is null, because the pre-suspend beat is best-effort by
 * nature.
 */
type MachineSleepStateValue = "awake" | "asleep";

/**
 * What the machine said about an update in its last heartbeat. Only
 * "installing": a download never stops the machine. Clients read it through
 * `resolveMachineUpdatingState` (apps/desktop/src/shared/machineUpdating.ts).
 */
type MachineUpdateStateValue = "installing";

type RegisterInput = {
  machineKey: string;
  deviceId: string;
  /**
   * A per-account hash of an OS-level machine identifier, when the client can
   * read one. Null on older clients, on hosts with no such identifier, and on
   * any registration made without an account id to salt with.
   *
   * It exists because `deviceId` does NOT survive a `~/.ade` wipe — it lives in
   * the same secrets directory as the machine key — so a reinstall produces two
   * fresh identifiers and dedup has nothing to match. This one is derived from
   * the hardware and the OS install, so it is the same after the wipe.
   *
   * Caller-supplied and therefore forgeable, exactly like `deviceId`: on a
   * plain token it authorizes nothing. See `supersedePhantomDuplicates` for the
   * proof bar that makes acting on it safe.
   */
  hardwareId: string | null;
  name: string;
  platform: string;
  deviceType: string;
  pubkey: string | null;
  reachableEndpoints: ReachableEndpoint[];
  power: MachinePowerState | null;
  sleepState: MachineSleepStateValue | null;
  sleepStateAt: number | null;
  /** "installing" only in the beat a brain sends as it stops to install an update. */
  updateState: MachineUpdateStateValue | null;
  /** Kept only beside `updateState`. */
  updateTargetVersion: string | null;
  /** Which ADE install this is. Null from hosts that do not say. */
  channel: MachineInstallChannel | null;
  /** "~/.ade-alpha", or a folder name. Null from hosts that do not say. */
  adeHome: string | null;
  /** The update track it follows (`accountOnBeta`). Null from older hosts and cloud computers. */
  updateTrack: CloudUpdateChannel | null;
  retainRelayEndpoints: boolean;
  /**
   * Set only for a deliberate, user-initiated link — never on the periodic
   * heartbeat. It separates "this machine is alive" from "the user is adding
   * this machine back".
   *
   * On its own it is an unauthenticated client boolean and clears nothing: it
   * only lifts a revocation when the caller's token ALSO proves an interactive
   * sign-in within `PAIRING_AUTH_FRESHNESS_MS`.
   */
  pairing: boolean;
  /**
   * Optional second proof for `pairing`, minted by this worker at the end of a
   * `/device/*` sign-in and bound to that user and machine key. Accepted in
   * place of claim freshness so re-pairing cannot be bricked by a token shape
   * that carries no authentication-time claim. Absent on every heartbeat.
   */
  pairingGrant: string | null;
};

type MachineRevocationRow = {
  machine_key: string;
  device_id: string | null;
  revoked_at: number;
  /** The removal also signed the computer out; its refusals say `signOut: true`. */
  signOut: boolean;
};

type MachineGateRow = {
  machine_key: string | null;
  device_id: string | null;
  revoked_at: number | null;
  /** 1 for a removal that also signed the computer out (`reason` 'removed' or 'cloud_deleted'). */
  sign_out: number | null;
  /** Set while the person has hidden this machine from the list (`forgotten_machines`). */
  forgotten_at: number | null;
  /** Set while the account's deletion still runs again (`account_erasures`). */
  account_deleted_at: number | null;
  /** 1 when this account has an unfinished wipe on this machine key (`machine_wipes`). */
  wipe_pending: number | null;
};

type MachineRecord = {
  machineKey: string;
  deviceId: string | null;
  name: string | null;
  customName: string | null;
  platform: string | null;
  deviceType: string | null;
  pubkey: string | null;
  reachableEndpoints: ReachableEndpoint[];
  power: MachinePowerState | null;
  sleepState: MachineSleepStateValue | null;
  /** Epoch ms at which `sleepState` last changed on the machine. */
  sleepStateAt: number | null;
  /** Null once a heartbeat clears it, sleep follows it, or the platform's limit passes. */
  updateState: MachineUpdateStateValue | null;
  updateTargetVersion: string | null;
  /** Epoch ms, the directory's clock, at which the install was announced. */
  updateStateAt: number | null;
  channel: MachineInstallChannel | null;
  adeHome: string | null;
  lastSeenAt: number | null;
  createdAt: number | null;
};

type AccountRoute =
  | { kind: "register" }
  | { kind: "list" }
  | { kind: "machine"; machineKey: string }
  /** POST: a wiped computer's signed receipt. */
  | { kind: "wipe-receipt"; machineKey: string }
  /** POST: a computer whose Clerk grant expired checks whether it was removed, signed with its own identity key. */
  | { kind: "removal-status"; machineKey: string }
  /** POST hides the machine from the list ("Forget"); DELETE shows it again. */
  | { kind: "forget"; machineKey: string }
  /** POST: the computer's own sign-out ends its kept grants and keeps its row. */
  | { kind: "signOut"; machineKey: string }
  /** PUT: a signed-in computer hands over its grant's refresh token once. */
  | { kind: "grant"; machineKey: string };

const MACHINE_SUBROUTES = {
  forget: "forget",
  "sign-out": "signOut",
  grant: "grant",
  "wipe-receipt": "wipe-receipt",
  "removal-status": "removal-status",
} as const;

export const DEFAULT_ONLINE_WINDOW_MS = 150_000;
/**
 * Most rows one register call may supersede.
 *
 * A device with more phantom keys than this is either pathological or hostile,
 * and either way there is no reason to let a single request delete an unbounded
 * slice of the account's roster. The rest are cleaned up by the next proven
 * re-pair, oldest first.
 */
export const MAX_SUPERSEDED_MACHINES = 5;
const MAX_PUBKEY_CHARS = 128;
const MAX_MACHINE_KEY_CHARS = 128;
/**
 * A hardware anchor is a sha256 hex digest (64 chars); the cap is slack, not a
 * shape check. Validating the shape would buy nothing — the value is
 * caller-supplied either way, and what makes it safe to act on is the pairing
 * proof, not its formatting.
 */
const MAX_HARDWARE_ID_CHARS = 128;
/** A grant is 32 random bytes in base64url (43 chars); the cap is slack, not a shape check. */
const MAX_PAIRING_GRANT_CHARS = 256;
const MAX_CUSTOM_NAME_CHARS = 80;
/**
 * A register body is a few short fields and a list of addresses; a real one is
 * a few KB. The cap is read as a stream, before the parse.
 */
const MAX_REGISTER_BODY_BYTES = 64 * 1024;
/**
 * A real host reports a handful of addresses (one per LAN interface, a tailnet
 * name, a relay). Above the cap, relay and tailnet entries are kept first,
 * because they are the ones that reach the machine from away from home.
 */
const MAX_REACHABLE_ENDPOINTS = 32;
const MAX_ENDPOINT_URL_CHARS = 2048;
const MAX_ENDPOINT_HOST_CHARS = 255;
const MAX_MACHINE_NAME_CHARS = 120;
const MAX_MACHINE_LABEL_CHARS = 64;
/**
 * No person has 500 computers. The cap only stops a script that registers new
 * machine keys in a loop; a key the account already holds always updates.
 */
const MAX_MACHINES_PER_ACCOUNT = 500;
const CORRELATION_ID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function json(value: unknown, init: ResponseInit = {}): Response {
  return new Response(JSON.stringify(value), {
    ...init,
    headers: {
      "content-type": "application/json",
      ...(init.headers ?? {}),
    },
  });
}

function text(value: string, status = 200): Response {
  return new Response(value, {
    status,
    headers: { "content-type": "text/plain; charset=utf-8" },
  });
}

function withServerTiming(
  response: Response,
  authDurationMs: number,
  dbDurationMs: number,
): Response {
  const duration = (value: number) => Math.max(0, value).toFixed(2);
  const headers = new Headers(response.headers);
  headers.set(
    "server-timing",
    `auth;dur=${duration(authDurationMs)}, db;dur=${duration(dbDurationMs)}`,
  );
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

function requiredString(source: Record<string, unknown>, key: string): string | null {
  const value = source[key];
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed || null;
}

function optionalString(source: Record<string, unknown>, key: string): string | null | undefined {
  const value = source[key];
  if (value === undefined || value === null) return null;
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed || null;
}

function parseReachableEndpoints(value: unknown): ReachableEndpoint[] | null {
  if (!Array.isArray(value)) return null;
  const endpoints: ReachableEndpoint[] = [];
  for (const candidate of value) {
    if (!isRecord(candidate)) return null;
    const kind = candidate.kind;
    if (kind !== "lan" && kind !== "tailnet" && kind !== "relay") return null;

    const url = candidate.url === undefined ? undefined : requiredString(candidate, "url") ?? null;
    const host = candidate.host === undefined ? undefined : requiredString(candidate, "host") ?? null;
    if (url === null || host === null || (!url && !host)) return null;
    // No real address is this long. The entry is dropped and the rest of the
    // machine still registers, so one odd interface never takes it off the roster.
    if ((url?.length ?? 0) > MAX_ENDPOINT_URL_CHARS || (host?.length ?? 0) > MAX_ENDPOINT_HOST_CHARS) continue;

    const rawPort = candidate.port;
    const port = rawPort === undefined
      ? undefined
      : typeof rawPort === "number" && Number.isInteger(rawPort) && rawPort >= 1 && rawPort <= 65_535
        ? rawPort
        : null;
    if (port === null) return null;

    endpoints.push({
      kind,
      ...(url ? { url } : {}),
      ...(host ? { host } : {}),
      ...(port !== undefined ? { port } : {}),
    });
  }
  return capReachableEndpoints(endpoints);
}

function capReachableEndpoints(endpoints: ReachableEndpoint[]): ReachableEndpoint[] {
  if (endpoints.length <= MAX_REACHABLE_ENDPOINTS) return endpoints;
  const rank = (endpoint: ReachableEndpoint) => endpoint.kind === "relay" ? 0 : endpoint.kind === "tailnet" ? 1 : 2;
  const kept = new Set(
    endpoints
      .map((endpoint, index) => ({ index, rank: rank(endpoint) }))
      .sort((left, right) => left.rank - right.rank || left.index - right.index)
      .slice(0, MAX_REACHABLE_ENDPOINTS)
      .map((entry) => entry.index),
  );
  // The client's own order is kept; it is the order the phone tries them in.
  return endpoints.filter((_, index) => kept.has(index));
}

function optionalBoolean(value: unknown): boolean | null {
  return typeof value === "boolean" ? value : null;
}

/**
 * Power is advisory decoration on a record whose job is reachability, so every
 * malformed field degrades to null instead of rejecting the machine. A host
 * that reports a nonsense battery level still has to stay in the directory —
 * dropping it would take a working machine off the user's roster over a cosmetic
 * value.
 */
function parseMachinePower(value: unknown): MachinePowerState | null {
  if (value === undefined || value === null) return null;
  if (!isRecord(value)) return null;
  const rawPercent = value.batteryPercent;
  const batteryPercent = typeof rawPercent === "number"
    && Number.isFinite(rawPercent)
    && rawPercent >= 0
    && rawPercent <= 100
    ? Math.round(rawPercent)
    : null;
  const charging = optionalBoolean(value.charging);
  const onExternalPower = optionalBoolean(value.onExternalPower);
  if (batteryPercent === null && charging === null && onExternalPower === null) return null;
  return { batteryPercent, charging, onExternalPower };
}

type MachineInstallChannel = "stable" | "beta" | "alpha";

const MAX_ADE_HOME_CHARS = 120;

function parseInstallChannel(value: unknown): MachineInstallChannel | null {
  return value === "stable" || value === "beta" || value === "alpha" ? value : null;
}

function parseAdeHome(value: unknown): string | null {
  return boundedDisplayText(value, MAX_ADE_HOME_CHARS);
}

function parseSleepState(value: unknown): MachineSleepStateValue | null {
  return value === "awake" || value === "asleep" ? value : null;
}

/** Epoch ms, or null. Non-finite, negative, and non-integer values are noise. */
function parseSleepStateAt(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? Math.trunc(value)
    : null;
}

const MAX_UPDATE_TARGET_VERSION_CHARS = 64;

function parseUpdateState(value: unknown): MachineUpdateStateValue | null {
  return value === "installing" ? value : null;
}

/** The row's update announcement, or nulls once it no longer holds at `now`. */
function machineUpdateRecord(row: MachineRow, now: number): Pick<MachineRecord, "updateState" | "updateTargetVersion" | "updateStateAt"> {
  const none = { updateState: null, updateTargetVersion: null, updateStateAt: null };
  const updateState = parseUpdateState(row.update_state);
  const at = row.update_state_at;
  if (!updateState || typeof at !== "number" || !Number.isFinite(at) || at <= 0) return none;
  // The same platform limit every client reads (`shared/machineUpdating.ts`).
  if (now - at >= machineUpdateDisconnectMaskMs(row.platform)) return none;
  // Sleep announced after the install: the machine went to sleep instead.
  if (
    row.sleep_state === "asleep"
    && typeof row.sleep_state_at === "number"
    && row.sleep_state_at > at
  ) {
    return none;
  }
  return {
    updateState,
    updateTargetVersion: boundedDisplayText(row.update_target_version, MAX_UPDATE_TARGET_VERSION_CHARS),
    updateStateAt: at,
  };
}

function parseRegisterInput(value: unknown): RegisterInput | null {
  if (!isRecord(value)) return null;
  const machineKey = requiredString(value, "machineKey");
  const deviceId = requiredString(value, "deviceId");
  const hardwareId = optionalString(value, "hardwareId");
  // Shown in lists on every device of the account, so cleaned and cut rather
  // than refused: an old client with a long host name still registers.
  const name = boundedDisplayText(value.name, MAX_MACHINE_NAME_CHARS);
  const platform = boundedDisplayText(value.platform, MAX_MACHINE_LABEL_CHARS);
  const deviceType = boundedDisplayText(value.deviceType, MAX_MACHINE_LABEL_CHARS);
  const pubkey = optionalString(value, "pubkey");
  const reachableEndpoints = parseReachableEndpoints(value.reachableEndpoints);
  const power = parseMachinePower(value.power);
  const sleepState = parseSleepState(value.sleepState);
  const sleepStateAt = parseSleepStateAt(value.sleepStateAt);
  const updateState = parseUpdateState(value.updateState);
  const updateTargetVersion = updateState
    ? boundedDisplayText(value.updateTargetVersion, MAX_UPDATE_TARGET_VERSION_CHARS)
    : null;
  const channel = parseInstallChannel(value.channel);
  const adeHome = parseAdeHome(value.adeHome);
  const updateTrack = value.updateTrack === "stable" || value.updateTrack === "beta" ? value.updateTrack : null;
  const retainRelayEndpoints = value.retainRelayEndpoints ?? false;
  const pairing = value.pairing ?? false;
  const pairingGrant = optionalString(value, "pairingGrant");
  if (
    !machineKey
    || machineKey.length > MAX_MACHINE_KEY_CHARS
    || !deviceId
    || hardwareId === undefined
    || (hardwareId !== null && hardwareId.length > MAX_HARDWARE_ID_CHARS)
    || !name
    || !platform
    || !deviceType
    || pubkey === undefined
    || (pubkey !== null && pubkey.length > MAX_PUBKEY_CHARS)
    || !reachableEndpoints
    || typeof retainRelayEndpoints !== "boolean"
    || typeof pairing !== "boolean"
    || pairingGrant === undefined
    || (pairingGrant !== null && pairingGrant.length > MAX_PAIRING_GRANT_CHARS)
  ) {
    return null;
  }
  return {
    machineKey,
    deviceId,
    hardwareId,
    name,
    platform,
    deviceType,
    pubkey,
    reachableEndpoints,
    power,
    sleepState,
    // A sleep state with no timestamp is still usable — the register's own
    // `last_seen_at` bounds it — so default rather than discard it.
    sleepStateAt: sleepState ? sleepStateAt ?? Date.now() : null,
    updateState,
    updateTargetVersion,
    channel,
    adeHome,
    updateTrack,
    retainRelayEndpoints,
    pairing,
    pairingGrant,
  };
}

/**
 * `register` is the registration route only for the method that registers. A
 * machine whose key is the word `register` can still be renamed and removed.
 */
function routeAccount(pathname: string, method: string): AccountRoute | null {
  const parts = pathname.split("/").filter(Boolean);
  if (parts[0] !== "account" || parts[1] !== "machines") return null;
  if (parts.length === 2) return { kind: "list" };
  if (parts.length === 3 && parts[2] === "register" && method !== "PATCH" && method !== "DELETE") {
    return { kind: "register" };
  }
  const subroute = parts.length === 4 && Object.hasOwn(MACHINE_SUBROUTES, parts[3] ?? "")
    ? MACHINE_SUBROUTES[parts[3] as keyof typeof MACHINE_SUBROUTES]
    : null;
  if (parts.length !== 3 && !subroute) return null;
  try {
    const machineKey = decodeURIComponent(parts[2] ?? "").trim();
    if (!machineKey) return null;
    return { kind: subroute ?? "machine", machineKey };
  } catch {
    return null;
  }
}

function parseStoredEndpoints(value: string | null): ReachableEndpoint[] {
  if (!value) return [];
  try {
    return parseReachableEndpoints(JSON.parse(value)) ?? [];
  } catch {
    return [];
  }
}

function parseStoredPower(value: string | null): MachinePowerState | null {
  if (!value) return null;
  try {
    return parseMachinePower(JSON.parse(value));
  } catch {
    return null;
  }
}

function machineRecord(row: MachineRow, now: number): MachineRecord {
  const sleepState = parseSleepState(row.sleep_state);
  return {
    machineKey: row.machine_key,
    deviceId: row.device_id,
    name: row.name,
    customName: row.custom_name,
    platform: row.platform,
    deviceType: row.device_type,
    pubkey: row.pubkey,
    reachableEndpoints: parseStoredEndpoints(row.reachable_endpoints),
    power: parseStoredPower(row.power),
    sleepState,
    sleepStateAt: sleepState ? parseSleepStateAt(row.sleep_state_at) : null,
    ...machineUpdateRecord(row, now),
    channel: parseInstallChannel(row.channel),
    adeHome: parseAdeHome(row.ade_home),
    lastSeenAt: row.last_seen_at,
    createdAt: row.created_at,
  };
}

type MachineListEnv = Pick<Env, "DB" | "ONLINE_WINDOW_MS">;

function onlineWindowMs(env: Pick<Env, "ONLINE_WINDOW_MS">): number {
  const configured = Number(env.ONLINE_WINDOW_MS);
  return Number.isFinite(configured) && configured >= 0
    ? Math.trunc(configured)
    : DEFAULT_ONLINE_WINDOW_MS;
}

type RefusalLogger = (
  event: "directory.register_refused" | "directory.supersede_refused",
  code: string,
  reason?: string,
) => void;

/**
 * Other machine rows this account already has for the SAME physical device.
 *
 * This is the phantom-duplicate query. A reinstall (or any client-side identity
 * rotation) mints a fresh machine key, and rows are keyed `(user_id,
 * machine_key)`, so the old row survives forever as a machine the user never
 * owned twice. Ordered oldest-seen first so that when the cap bites, it is the
 * stalest rows that go — and so the newest surviving `custom_name` is the last
 * one the caller sees.
 *
 * TWO identifiers can name the same device, and the union is the point. The
 * device id catches an in-place reinstall, where `~/.ade/secrets` survived. The
 * hardware anchor catches the case that motivated it — a full `~/.ade` wipe,
 * where the device id was minted fresh alongside the machine key and matches
 * nothing. Either one alone leaves a phantom row behind in the other's case.
 *
 * Null-anchor rows can only ever be matched by device id. That is expected: a
 * row written before this shipped, or by a host that cannot read an identifier,
 * is folded in the first time the same physical machine re-registers with fresh
 * auth AND a surviving device id, and otherwise ages out by hand from the
 * machine list. Nothing here back-fills an anchor onto a row it did not send.
 *
 * One statement rather than two, so `order by`/`limit` apply to the UNION: two
 * capped queries merged in the worker could return six rows, or drop the oldest
 * of one set in favour of a newer row from the other.
 */
async function duplicateMachinesForDevice(
  env: Env,
  args: { userId: string; deviceId: string | null; hardwareId: string | null; machineKey: string },
): Promise<Array<{ machine_key: string; custom_name: string | null }>> {
  return (await env.DB.prepare(`
    select machine_key, custom_name
      from machines
     where user_id = ?1
       and machine_key <> ?2
       and (device_id = ?3 or (hardware_id = ?4 and ${hardwareMatchNotCloudSql("?2")}))
     order by last_seen_at asc
     limit ?5
  `).bind(
    args.userId,
    args.machineKey,
    args.deviceId,
    args.hardwareId,
    MAX_SUPERSEDED_MACHINES,
  ).all<{ machine_key: string; custom_name: string | null }>()).results ?? [];
}

/**
 * A hardware anchor never folds a DAEX Cloud computer's row, nor lets one fold
 * another row: cloud computers are copies of one image, so the platform id
 * under the anchor can be the same on all of them (a Mac VM cloned with its
 * machine identifier), and two live computers of one account would take turns
 * deleting each other's row. A cloud computer's own brain sends no anchor; this
 * covers the brains already out. Its device id still matches (a drive it kept).
 * `registering`: the placeholder of the registering machine's key; reads `machines.machine_key`.
 */
const hardwareMatchNotCloudSql = (registering: string): string => `not exists (
  select 1 from cloud_computers c
   where c.user_id = machines.user_id and c.deleted_at is null and c.machine_key in (machines.machine_key, ${registering})
)`;

/**
 * The machine's revocation, the account's deletion and this account's
 * unfinished wipe of this key in one read: the register call runs every minute
 * on every machine. Always one row.
 */
async function machineGate(
  env: Env,
  userId: string,
  machineKey: string,
): Promise<{
  revocation: MachineRevocationRow | null;
  forgottenAt: number | null;
  accountDeletedAt: number | null;
  wipePending: boolean;
}> {
  const row = await env.DB.prepare(`
    select r.machine_key, r.device_id, r.revoked_at, r.sign_out, f.forgotten_at,
           (select e.deleted_at from account_erasures e where e.user_id = ?1) as account_deleted_at,
           (select 1 from machine_wipes w where w.user_id = ?1 and w.machine_key = ?2 and w.confirmed_at is null) as wipe_pending
      from (select 1) as one
      left join revoked_machines r on r.user_id = ?1 and r.machine_key = ?2
      left join forgotten_machines f on f.user_id = ?1 and f.machine_key = ?2
  `).bind(userId, machineKey).first<MachineGateRow>();
  const revocation = row?.machine_key != null && row.revoked_at != null
    ? { machine_key: row.machine_key, device_id: row.device_id, revoked_at: row.revoked_at, signOut: Number(row.sign_out) === 1 }
    : null;
  return {
    revocation,
    forgottenAt: row?.forgotten_at ?? null,
    accountDeletedAt: row?.account_deleted_at ?? null,
    wipePending: Boolean(row?.wipe_pending),
  };
}

/**
 * Step one of a register call: may this machine be on this account at all?
 *
 * Removal is only durable if the removed machine cannot re-register itself. Its
 * heartbeat carries a valid account token for as long as it stays signed in, so
 * the revocation — not the token — is what decides. Returns the response to
 * send when the answer is no, `"repair"` when a removed machine proved a fresh
 * sign-in (its proof is reserved and the revocation still stands until
 * `completeRepair` runs after the write), and `null` when it was never removed.
 *
 * A deleted account removes every machine, with no way back: the deletion
 * also deletes the account's revocations, and a machine still signed in holds
 * a token that stays valid for up to a day. Clerk never gives the account
 * ID to a new account, so no sign-in can repair it.
 */
async function enforceRevocationGate(
  env: Env,
  args: {
    userId: string;
    input: RegisterInput;
    pairingProof: PairingProofBroker;
    refuse: RefusalLogger;
  },
): Promise<Response | { repair: boolean; forgottenAt: number | null }> {
  const { userId, input, refuse } = args;
  const { revocation, forgottenAt, accountDeletedAt, wipePending } = await machineGate(env, userId, input.machineKey);
  // An unfinished wipe beats everything else, a fresh sign-in included: the
  // owner asked for this computer's DAEX data to go, and signing in again on it
  // is exactly what must not keep it. The computer wipes, sends its receipt,
  // and comes back as a new machine with new keys.
  //
  // Only a register authenticated as the account that asked gets it. A machine
  // key is not a secret, and any account can put any key on its own roster:
  // handing another account's wipe to this caller would let that account wipe
  // a computer it does not own.
  if (wipePending) {
    const wipe = await pendingWipeForRegister(env.DB, userId, input.machineKey, Date.now());
    if (wipe) {
      refuse("directory.register_refused", "machine_revoked", "wipe pending");
      return json({
        error: "machine removed from account",
        code: "machine_revoked",
        revokedAt: revocation?.revoked_at ?? wipe.requestedAt,
        wipe: { nonce: wipe.nonce, requestedAt: wipe.requestedAt },
      }, { status: 403 });
    }
  }
  if (accountDeletedAt !== null) {
    // `machine_revoked`: the brain stops its heartbeat on it.
    refuse("directory.register_refused", "machine_revoked", "account deleted");
    return json({
      error: "machine removed from account",
      code: "machine_revoked",
      revokedAt: accountDeletedAt,
    }, { status: 403 });
  }
  if (!revocation) return { repair: false, forgottenAt };
  // A removal that signed the computer out says so on every refusal, so the
  // computer signs itself out too. Older removals (and keys revoked for other
  // reasons, such as a DAEX Cloud key move) never carry it.
  const signOut = revocation.signOut ? { signOut: true } : {};

  // `pairing` is honored ONLY together with proof of a freshly completed
  // interactive sign-in (either proof below). Everything else in this request
  // — including `deviceId`, which used to carry a "reinstalled machine"
  // recovery clause — is supplied by the caller, so it can be forged by
  // exactly the removed machine this gate exists to stop. A genuine reinstall
  // recovers the same way every other re-pair does: the user signs in and ADE
  // re-pairs immediately after.
  if (!input.pairing) {
    refuse("directory.register_refused", "machine_revoked");
    return json({
      error: "machine removed from account",
      code: "machine_revoked",
      revokedAt: revocation.revoked_at,
      ...signOut,
    }, { status: 403 });
  }
  // A removed machine is off the roster, so on a full account the write would
  // refuse it. Refuse it here, before a grant is reserved. The write keeps its
  // own atomic check, and the revocation is cleared only after that write.
  if (!(await accountHasRoomFor(env, userId, input.machineKey))) {
    refuse("directory.register_refused", "too_many_machines", "account machine cap reached");
    return tooManyMachinesResponse();
  }
  // Two independent proofs, either of which is sufficient, neither of which a
  // removed machine can produce from the token it is still holding.
  //
  // The claim is the fast path and is checked first so a genuinely fresh
  // sign-in never spends a grant it does not need. The grant is the fallback,
  // and it exists because the claim path fails CLOSED: ADE's brain
  // authenticates with a Clerk OAuth access token, and `auth_time`/`fva` are
  // not in the documented default claim set for that token shape. If they are
  // absent in production, claim-only freshness would make every removal
  // permanent — the original Blocker wearing a different hat.
  const proof = await args.pairingProof.prove();
  if (proof.kind === "none") {
    refuse(
      "directory.register_refused",
      "pairing_authentication_required",
      // Support's first question is always which of the two it was: a machine
      // that never presented a grant is a client-side problem, a rejected one
      // is expired, replayed, or minted for another machine.
      input.pairingGrant ? "grant_rejected" : "no_proof",
    );
    return json({
      error: "Sign in again on this computer to reconnect it to your DAEX account",
      code: "pairing_authentication_required",
      revokedAt: revocation.revoked_at,
      ...signOut,
    }, { status: 403 });
  }
  return { repair: true, forgottenAt };
}

/**
 * Step three of a register call that re-pairs a removed machine, after the
 * capacity-checked write put it back on the roster. Returns the response to
 * send when the repair failed (the write is undone), and `null` when the
 * machine is back.
 */
async function completeRepair(
  request: Request,
  env: Env,
  args: {
    userId: string;
    input: RegisterInput;
    correlationId: string;
    relayOptions: ActivityRelayOptions;
    pairingProof: PairingProofBroker;
    refuse: RefusalLogger;
  },
): Promise<Response | null> {
  const { userId, input, refuse } = args;
  // A grant is RESERVED by the gate, not destroyed, and the reservation is what
  // makes the next few lines recoverable. Reserving is one atomic statement, so
  // single-use is enforced exactly as strictly as the old delete enforced it —
  // two concurrent registrations still cannot both hold it — but a relay outage
  // no longer burns the user's only credential. On failure it goes back with its
  // ORIGINAL expiry, so forcing relay failures buys nothing: the grant still
  // dies at the moment it was always going to die.
  //
  // Clear the relay's revocation before the directory's: a machine back on the
  // roster but unable to publish is a worse state than one that retries the
  // re-pair, so a relay failure undoes the write.
  const restored = await callActivityRelay(request, env, {
    operation: "restore",
    machineKey: input.machineKey,
    correlationId: args.correlationId,
    options: args.relayOptions,
  });
  if (!restored.ok) {
    // Nothing is proven any more: the credential is back in circulation, and
    // the machine goes back off the roster. Its revocation never left.
    await env.DB.prepare("delete from machines where user_id = ? and machine_key = ?")
      .bind(userId, input.machineKey)
      .run();
    await args.pairingProof.release();
    refuse("directory.register_refused", "activity_relay_unavailable", restored.reason);
    return json({
      error: "activity relay unavailable",
      code: "activity_relay_unavailable",
      detail: restored.reason,
    }, { status: 503 });
  }
  // Still proof for anything later in this request, never spendable again.
  await args.pairingProof.consume();
  // A re-pair is a deliberate reconnect: the machine is listed again too.
  await env.DB.batch([
    env.DB.prepare("delete from revoked_machines where user_id = ? and machine_key = ?").bind(userId, input.machineKey),
    env.DB.prepare("delete from forgotten_machines where user_id = ? and machine_key = ?").bind(userId, input.machineKey),
  ]);
  return null;
}

/**
 * Heartbeat fast path: when the stored row already equals what `upsertMachine`
 * would write, only `last_seen_at` moves. Updating just that unindexed column
 * is one billed row; the upsert sets indexed columns (device_id, hardware_id),
 * which rewrites their indexes even when the values are unchanged, so it costs
 * three or four. Every predicate mirrors one SET expression in the upsert —
 * coalesced fields match when the incoming value is null or equal, and the
 * endpoint list must match exactly — so a row this touches is byte-identical
 * to the upsert's result. Any difference, a new machine, or a missing row
 * matches nothing and falls through to the upsert.
 */
async function touchUnchangedMachine(
  env: Env,
  args: { userId: string; input: RegisterInput; nowMs: number },
): Promise<boolean> {
  const { input } = args;
  const power = input.power ? JSON.stringify(input.power) : null;
  const result = await env.DB.prepare(`
    update machines
       set last_seen_at = ?
     where user_id = ? and machine_key = ?
       and device_id is ? and name is ? and platform is ?
       and device_type is ? and pubkey is ?
       and reachable_endpoints is ?
       and (? is null or hardware_id is ?)
       and (? is null or power is ?)
       and (? is null or sleep_state is ?)
       and (? is null or sleep_state_at is ?)
       and (? is null or channel is ?)
       and (? is null or ade_home is ?)
       and update_track is ?
       -- The upsert always writes the update fields: an install beat stamps
       -- them, any other beat clears them. Only a beat with nothing to clear
       -- and nothing to stamp can take the fast path.
       and ? is null and update_state is null
  `).bind(
    args.nowMs,
    args.userId,
    input.machineKey,
    input.deviceId,
    input.name,
    input.platform,
    input.deviceType,
    input.pubkey,
    JSON.stringify(input.reachableEndpoints),
    input.hardwareId, input.hardwareId,
    power, power,
    input.sleepState, input.sleepState,
    input.sleepStateAt, input.sleepStateAt,
    input.channel, input.channel,
    input.adeHome, input.adeHome,
    input.updateTrack,
    input.updateState,
  ).run();
  return (result.meta?.changes ?? 0) > 0;
}

/** Whether the account can take this machine key: it is on the roster, or there is room. */
async function accountHasRoomFor(env: Env, userId: string, machineKey: string): Promise<boolean> {
  const roster = await env.DB.prepare(`
    select count(*) as total, coalesce(max(machine_key = ?), 0) as mine
      from machines
     where user_id = ?
  `).bind(machineKey, userId).first<{ total: number; mine: number }>();
  return Boolean(Number(roster?.mine)) || Number(roster?.total ?? 0) < MAX_MACHINES_PER_ACCOUNT;
}

function tooManyMachinesResponse(): Response {
  return json({
    error: "too many machines on this account",
    code: "too_many_machines",
    recovery: "Remove computers you no longer use from the account, then try again.",
  }, { status: 409 });
}

/**
 * Step two: write the row. The only unconditional write a heartbeat makes.
 * Returns false, and writes nothing, for a NEW machine key on an account that
 * is already at the cap. The cap is part of the write, so two registrations
 * at once cannot both pass it. An unchanged heartbeat returns before it.
 */
async function upsertMachine(
  env: Env,
  args: { userId: string; input: RegisterInput; nowMs: number },
): Promise<boolean> {
  if (await touchUnchangedMachine(env, args)) return true;
  // A plain beat never lists a computer that was forgotten after its gate read.
  const result = await upsertMachineStatement(env, args, { unlessForgotten: true }).run();
  return (result.meta?.changes ?? 0) > 0;
}

/**
 * A forgotten computer's deliberate reconnect: the row and the end of its
 * forgotten marker in one batch, as Forget writes them, so it is never in both
 * tables. The marker goes only when the row went in (the cap can refuse it).
 */
async function upsertForgottenMachine(
  env: Env,
  args: { userId: string; input: RegisterInput; nowMs: number },
): Promise<boolean> {
  const [upserted] = await env.DB.batch([
    upsertMachineStatement(env, args),
    env.DB.prepare(`
      delete from forgotten_machines
       where user_id = ? and machine_key = ?
         and exists (select 1 from machines where user_id = ? and machine_key = ?)
    `).bind(args.userId, args.input.machineKey, args.userId, args.input.machineKey),
  ]);
  return (upserted?.meta?.changes ?? 0) > 0;
}

function upsertMachineStatement(
  env: Env,
  args: { userId: string; input: RegisterInput; nowMs: number },
  options: { unlessForgotten?: boolean } = {},
): D1PreparedStatement {
  const { input } = args;
  const unlessForgotten = options.unlessForgotten === true;
  return env.DB.prepare(`
    insert into machines (
      user_id, machine_key, device_id, name, platform, device_type, pubkey,
      reachable_endpoints, power, sleep_state, sleep_state_at,
      last_seen_at, created_at, hardware_id, channel, ade_home,
      update_state, update_target_version, update_state_at, custom_name, update_track
    )
    -- A new row for an ADE Cloud computer lists under the computer's name
    -- (its lane), not its host name. The computer's metadata names the row
    -- when the row is there first (nameMachineAfterComputerStatement); this
    -- covers the other order. An existing row keeps whatever name it has.
    select ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
      (select nullif(trim(c.name), '') from cloud_computers c
        where c.user_id = ? and c.machine_key = ? and c.deleted_at is null
        order by c.created_at desc limit 1),
      ?
     where (exists (select 1 from machines where user_id = ? and machine_key = ?)
        or (select count(*) from machines where user_id = ?) < ?)
       ${unlessForgotten ? "and not exists (select 1 from forgotten_machines where user_id = ? and machine_key = ?)" : ""}
    on conflict(user_id, machine_key) do update set
      device_id = excluded.device_id,
      -- coalesce, and not excluded.hardware_id: an anchor is optional on every
      -- request, so a single heartbeat from a host that momentarily could not
      -- read one -- a sandbox, a slow probe, a downgrade -- must not erase the
      -- anchor this row already learned. A new non-null value still wins.
      hardware_id = coalesce(excluded.hardware_id, machines.hardware_id),
      name = excluded.name,
      platform = excluded.platform,
      device_type = excluded.device_type,
      pubkey = excluded.pubkey,
      -- A host too old to report power omits these, and must not blank out what
      -- a newer one already stored. Coalescing also means a single dropped
      -- field on one heartbeat cannot erase the machine's known state.
      power = coalesce(excluded.power, machines.power),
      sleep_state = coalesce(excluded.sleep_state, machines.sleep_state),
      sleep_state_at = coalesce(excluded.sleep_state_at, machines.sleep_state_at),
      -- The same for the install fields: an older host sends neither.
      channel = coalesce(excluded.channel, machines.channel),
      ade_home = coalesce(excluded.ade_home, machines.ade_home),
      -- Not coalesced, unlike sleep: a brain that heartbeats is running, so
      -- any beat without "installing" clears the announcement. The time is
      -- the directory's own, never the machine's clock.
      update_state = excluded.update_state,
      update_target_version = excluded.update_target_version,
      update_state_at = excluded.update_state_at,
      -- Not coalesced: the running build's word, and an older build has none.
      update_track = excluded.update_track,
      reachable_endpoints = case
        when ? = 1
          and json_valid(machines.reachable_endpoints)
          and exists (
            select 1
              from json_each(machines.reachable_endpoints)
             where json_extract(value, '$.kind') = 'relay'
          )
          and not exists (
            select 1
              from json_each(excluded.reachable_endpoints)
             where json_extract(value, '$.kind') = 'relay'
          )
        then (
          select json_group_array(json(endpoint))
            from (
              select value as endpoint
                from json_each(excluded.reachable_endpoints)
              union all
              select value as endpoint
                from json_each(machines.reachable_endpoints)
               where json_extract(value, '$.kind') = 'relay'
            )
        )
        else excluded.reachable_endpoints
      end,
      last_seen_at = excluded.last_seen_at
  `).bind(
    args.userId,
    input.machineKey,
    input.deviceId,
    input.name,
    input.platform,
    input.deviceType,
    input.pubkey,
    JSON.stringify(input.reachableEndpoints),
    input.power ? JSON.stringify(input.power) : null,
    input.sleepState,
    input.sleepStateAt,
    args.nowMs,
    args.nowMs,
    input.hardwareId,
    input.channel,
    input.adeHome,
    input.updateState,
    input.updateState ? input.updateTargetVersion : null,
    input.updateState ? args.nowMs : null,
    args.userId,
    input.machineKey,
    input.updateTrack,
    args.userId,
    input.machineKey,
    args.userId,
    MAX_MACHINES_PER_ACCOUNT,
    ...(unlessForgotten ? [args.userId, input.machineKey] : []),
    input.retainRelayEndpoints ? 1 : 0,
  );
}

/**
 * Step three: phantom duplicates — the OTHER half of the reinstall story.
 *
 * Machines are keyed `(user_id, machine_key)`, so a client that rotates its
 * identity file — a reinstall, a wiped config, a restored backup — lands as a
 * second row for the same physical computer. The user sees a duplicate,
 * removes the one that looks stale, and if they guess wrong they have just
 * revoked the live install. Nothing about that is recoverable by the user, so
 * the directory folds the old rows into the new one instead of letting them
 * accumulate.
 *
 * FOLDS, not just deletes: the one thing a superseded row holds that the new
 * one cannot rebuild is the name the user typed. Losing "Studio Mac" because a
 * reinstall rotated a key is a small betrayal of a deliberate act, so the most
 * recently seen superseded name is carried onto the survivor — and only when
 * the survivor has none of its own, because a name set on the new row is the
 * fresher statement of intent.
 *
 * The gate is the SAME proof that lifts a revocation, for the same reason:
 * `deviceId` is caller-supplied and forgeable, so on a plain token it
 * authorizes nothing — otherwise any machine could claim another's device id
 * and delete that machine's row. With a proven-fresh human behind the call it
 * is exactly the signal we want. `hardwareId` is caller-supplied in exactly
 * the same way and gets exactly the same treatment: it is a better identifier
 * (it survives the `~/.ade` wipe that invalidates the device id), not a more
 * trustworthy one, and nothing about it is attested. The fresh-auth bar is
 * the whole of what makes acting on either of them safe.
 *
 * Superseded keys get NO revocation row. The physical device holds the new
 * key; blocking the old one would trapdoor any client that rolls its identity
 * file back (a restored snapshot, a failed migration) into a permanent
 * refusal. An absent key simply registers again. For the same reason the
 * relay is not called: the device did not leave the account, so its Activity
 * is still the user's own.
 */
async function supersedePhantomDuplicates(
  env: Env,
  args: {
    userId: string;
    input: RegisterInput;
    pairingProof: PairingProofBroker;
    refuse: RefusalLogger;
    /** This registration's time: a row it inserted has this `created_at`. */
    nowMs: number;
  },
): Promise<string[]> {
  const { userId, input } = args;
  // Empty identifiers are normalized to null before they reach the query, and
  // that is load-bearing: `device_id = ''` would match every row a future
  // relaxation of the parser let through with an unset device id, while
  // `device_id = null` matches nothing at all. `hardwareId` is already null
  // whenever the client sent none.
  const matchDeviceId = input.deviceId || null;
  const matchHardwareId = input.hardwareId || null;
  if (!matchDeviceId && !matchHardwareId) return [];

  const duplicates = await duplicateMachinesForDevice(env, {
    userId,
    deviceId: matchDeviceId,
    hardwareId: matchHardwareId,
    machineKey: input.machineKey,
  });
  if (duplicates.length === 0) return [];

  const proof = await args.pairingProof.prove();
  if (proof.kind === "none") {
    // Not a refused REGISTRATION — the machine is registered, the duplicate
    // simply stays. Logged because "why is my Mac listed twice" is the support
    // question this whole path exists to answer.
    args.refuse(
      "directory.supersede_refused",
      "supersede_authentication_required",
      `duplicates=${duplicates.length}`,
    );
    return [];
  }
  // Spend before deleting, not after: a consume that failed once the rows were
  // already gone would leave the grant reservable again in a minute, and a
  // credential that can be spent twice is the worse of the two failures. Both
  // are D1 writes on one database, so the window is a hypothetical either way.
  await args.pairingProof.consume();

  // Rows arrive oldest-seen first, so the last non-null name is the one the
  // user set most recently.
  const carriedName = duplicates.reduce<string | null>(
    (carried, row) => row.custom_name ?? carried,
    null,
  );
  // ONE batch, not a loop of independent writes. The grant is already spent by
  // the time these run, so a D1 failure partway through a sequential loop would
  // leave half the phantoms deleted with no credential left to finish the job.
  await env.DB.batch([
    // `custom_name is null` is the whole carry-forward rule, in the statement
    // rather than in a read-then-write: a name the user set on the surviving
    // row must win over an inherited one, and nothing may clobber it.
    ...(carriedName
      ? [
        env.DB.prepare(`
          update machines
             set custom_name = ?
           where user_id = ? and machine_key = ?
             and (custom_name is null
               -- An ADE Cloud computer's row this registration just made
               -- was named after the computer (upsertMachine): a default,
               -- so the person's own name for the old row wins over it. An
               -- older row's name may be one the person chose, and stays.
               or (machines.created_at = ? and custom_name = (select nullif(trim(c.name), '') from cloud_computers c
                 where c.user_id = machines.user_id and c.machine_key = machines.machine_key and c.deleted_at is null
                 order by c.created_at desc limit 1)))
        `).bind(carriedName, userId, input.machineKey, args.nowMs),
      ]
      : []),
    // The identifiers stay in the predicate, and it mirrors the select exactly:
    // the row was chosen a moment ago because it matched one of them, and that
    // match is the only thing that authorized deleting it. A delete narrower
    // than the select (device id alone) would silently leave every
    // anchor-matched row in place.
    ...duplicates.map((row) =>
      env.DB.prepare(`
        delete from machines
         where user_id = ?1 and machine_key = ?2 and (device_id = ?3 or (hardware_id = ?4 and ${hardwareMatchNotCloudSql("?5")}))
      `).bind(userId, row.machine_key, matchDeviceId, matchHardwareId, input.machineKey)
    ),
  ]);
  return duplicates.map((row) => row.machine_key);
}

/** The row a register would write, for the answer to a forgotten machine's beat (nothing is written). */
function registerInputRow(userId: string, input: RegisterInput, nowMs: number): MachineRow {
  return {
    user_id: userId,
    machine_key: input.machineKey,
    device_id: input.deviceId,
    name: input.name,
    custom_name: null,
    platform: input.platform,
    device_type: input.deviceType,
    pubkey: input.pubkey,
    reachable_endpoints: JSON.stringify(input.reachableEndpoints),
    power: input.power ? JSON.stringify(input.power) : null,
    sleep_state: input.sleepState,
    sleep_state_at: input.sleepStateAt,
    // A forgotten machine stores nothing, so it has no update to show.
    update_state: null,
    update_target_version: null,
    update_state_at: null,
    channel: input.channel,
    ade_home: input.adeHome,
    last_seen_at: nowMs,
    created_at: null,
  };
}

async function handleRegister(
  request: Request,
  env: Env,
  userId: string,
  correlationId: string,
  relayOptions: ActivityRelayOptions,
  freshInteractiveAuthentication: boolean,
): Promise<Response> {
  if (request.method !== "POST") return text("method not allowed", 405);
  let raw: unknown;
  try {
    // Inside the try: a body stream that breaks while it is read is an invalid body, not a 500.
    const body = await readBoundedBody(request, MAX_REGISTER_BODY_BYTES);
    if (!body.ok) return json({ error: "request body too large" }, { status: 413 });
    raw = JSON.parse(body.text);
  } catch {
    return json({ error: "invalid request body" }, { status: 400 });
  }
  const input = parseRegisterInput(raw);
  if (!input) return json({ error: "invalid request body" }, { status: 400 });

  const nowMs = Date.now();
  const refuse: RefusalLogger = (event, code, reason) => logDirectoryRefusal({
    event,
    userId,
    machineKey: input.machineKey,
    deviceId: input.deviceId,
    code,
    correlationId,
    reason,
  });
  // One owner for the two privileged operations below, so the grant behind them
  // is reserved at most once and spent at most once across both.
  const pairingProof = createPairingProofBroker(env, {
    userId,
    machineKey: input.machineKey,
    pairing: input.pairing,
    pairingGrant: input.pairingGrant,
    freshInteractiveAuthentication,
    nowMs,
  });

  const gate = await enforceRevocationGate(env, { userId, input, pairingProof, refuse });
  if (gate instanceof Response) return gate;
  // A machine the person forgot stays signed in and keeps beating; its beat
  // writes nothing and it stays off the list. Only a deliberate reconnect from
  // that computer (`pairing: true`, no fresh sign-in needed: hiding is not a
  // security boundary) or "Show again" lists it again.
  if (gate.forgottenAt !== null && !input.pairing) {
    return json({
      ...machineRecord(registerInputRow(userId, input, nowMs), nowMs),
      forgotten: true,
      forgottenAt: gate.forgottenAt,
    });
  }

  const upserted = gate.forgottenAt !== null
    ? await upsertForgottenMachine(env, { userId, input, nowMs })
    : await upsertMachine(env, { userId, input, nowMs });
  if (!upserted && gate.forgottenAt === null) {
    // Forget landed between the gate and the write: answer as a forgotten beat.
    const forgotten = await env.DB.prepare("select forgotten_at from forgotten_machines where user_id = ? and machine_key = ?")
      .bind(userId, input.machineKey).first<{ forgotten_at: number }>();
    if (forgotten) {
      if (gate.repair) await pairingProof.release();
      return json({ ...machineRecord(registerInputRow(userId, input, nowMs), nowMs), forgotten: true, forgottenAt: forgotten.forgotten_at });
    }
  }
  if (!upserted) {
    // Another machine took the last slot after the gate looked. The revocation
    // still stands, and the grant goes back for the retry.
    if (gate.repair) await pairingProof.release();
    refuse("directory.register_refused", "too_many_machines", "account machine cap reached");
    return tooManyMachinesResponse();
  }
  if (gate.repair) {
    const failed = await completeRepair(request, env, {
      userId,
      input,
      correlationId,
      relayOptions,
      pairingProof,
      refuse,
    });
    if (failed) return failed;
  }

  const supersededMachineKeys = await supersedePhantomDuplicates(env, {
    userId,
    input,
    pairingProof,
    refuse,
    nowMs,
  });

  // A replaced key's folders are not on the account any more; this machine
  // publishes them again under its new key. Before the cursor read, so the
  // answer already counts the change.
  if (supersededMachineKeys.length > 0) await dropAccountProjectCopies(userId, supersededMachineKeys, env);
  // The account project list's change counter rides the heartbeat, so a
  // machine reads the list only when it changed and asks nothing new on a
  // timer. One indexed read, beside the row read so it adds no round trip.
  // The device ids of computers this account wiped lately ride the answer, so
  // every other computer drops its pairing with them on its own heartbeat.
  const [row, accountProjectsCursor, wipedDeviceIds, removedDeviceIds] = await Promise.all([
    env.DB.prepare(`
      select ${MACHINE_ROW_COLUMNS}
        from machines
       where user_id = ? and machine_key = ?
    `).bind(userId, input.machineKey).first<MachineRow>(),
    readHeartbeatProjectsCursor(userId, env),
    readHeartbeatWipedDeviceIds(userId, input.deviceId, env),
    readHeartbeatRemovedDeviceIds(userId, input.deviceId, env),
  ]);
  if (!row) return json({ error: "machine was not stored" }, { status: 500 });
  // `supersededMachineKeys` is additive and omitted when empty; the cursor is
  // additive too. Deployed clients ignore fields they do not read.
  return json({
    ...machineRecord(row, nowMs),
    ...(supersededMachineKeys.length > 0 ? { supersededMachineKeys } : {}),
    ...(accountProjectsCursor !== null ? { [ACCOUNT_PROJECTS_CURSOR_FIELD]: accountProjectsCursor } : {}),
    ...(wipedDeviceIds.length > 0 ? { wipedDeviceIds } : {}),
    ...(removedDeviceIds.length > 0 ? { removedDeviceIds } : {}),
  });
}

/** Never fails the heartbeat: a failure leaves the field out and goes to Sentry. */
async function readHeartbeatWipedDeviceIds(userId: string, ownDeviceId: string, env: Env): Promise<string[]> {
  try {
    return (await listWipedDeviceIds(env.DB, userId)).filter((id) => id !== ownDeviceId);
  } catch (error) {
    reportCloudFailure("directory.wiped_device_ids_failed", {
      userId,
      message: scrubString(error instanceof Error ? error.message : String(error)),
    });
    return [];
  }
}

/** Most removed machines or device ids one list or heartbeat answer names, newest first. */
const MAX_REMOVED_LISTED = 100;

/**
 * Device ids of computers this account removed (`sign_out = 1`), newest first,
 * so every other computer drops its pairing with them on its next heartbeat.
 * Never fails the heartbeat.
 */
async function readHeartbeatRemovedDeviceIds(userId: string, ownDeviceId: string, env: Env): Promise<string[]> {
  try {
    const rows = (await env.DB.prepare(`
      select r.device_id
        from revoked_machines r
       where r.user_id = ? and r.sign_out = 1 and r.device_id is not null
         and not exists (
           select 1 from machines m
            where m.user_id = r.user_id and m.device_id = r.device_id
         )
       order by r.revoked_at desc
       limit ?
    `).bind(userId, MAX_REMOVED_LISTED).all<{ device_id: string }>()).results ?? [];
    const seen = new Set<string>();
    const ids: string[] = [];
    for (const row of rows) {
      const id = row.device_id?.trim();
      if (!id || id === ownDeviceId || seen.has(id)) continue;
      seen.add(id);
      ids.push(id);
    }
    return ids;
  } catch (error) {
    reportCloudFailure("directory.removed_device_ids_failed", {
      userId,
      message: scrubString(error instanceof Error ? error.message : String(error)),
    });
    return [];
  }
}

/**
 * Computers this account removed (`sign_out = 1`), newest first, so every
 * client drops stale local pairings, saved targets, and caches for them.
 */
async function removedMachines(
  env: Pick<Env, "DB">,
  userId: string,
): Promise<Array<{ machineKey: string; deviceId: string | null; revokedAt: number }>> {
  try {
    const rows = (await env.DB.prepare(`
      select machine_key, device_id, revoked_at
        from revoked_machines
       where user_id = ? and sign_out = 1
       order by revoked_at desc
       limit ?
    `).bind(userId, MAX_REMOVED_LISTED).all<{ machine_key: string; device_id: string | null; revoked_at: number }>()).results ?? [];
    return rows.map((row) => ({
      machineKey: row.machine_key,
      deviceId: row.device_id ?? null,
      revokedAt: row.revoked_at,
    }));
  } catch (error) {
    reportCloudFailure("directory.removed_read_failed", {
      userId,
      message: scrubString(error instanceof Error ? error.message : String(error)),
    });
    return [];
  }
}

export async function buildAccountMachineListPayload(
  env: MachineListEnv,
  userId: string,
  now: number,
): Promise<{
  machines: Array<Record<string, unknown>>;
  forgotten: Array<{ machineKey: string; deviceId: string | null; name: string | null; forgottenAt: number }>;
  removed?: Array<{ machineKey: string; deviceId: string | null; revokedAt: number }>;
  wipes?: Awaited<ReturnType<typeof listMachineWipes>>;
}> {
  const windowMs = onlineWindowMs(env);
  // Issue all five independent reads concurrently (1 D1 RTT instead of sequential).
  const [machineResult, cloud, forgotten, removed, wipes] = await Promise.all([
    env.DB.prepare(`
      select ${MACHINE_ROW_COLUMNS}
        from machines
       where user_id = ?
       -- 500 is the machine-directory cap, matching the client's effective cap.
       order by last_seen_at desc
       limit 500
    `).bind(userId).all<MachineRow>(),
    cloudComputerTruth(env, userId),
    forgottenMachines(env, userId),
    removedMachines(env, userId),
    listMachineWipes(env.DB, userId, now).catch((error: unknown) => {
      reportCloudFailure("directory.machine_wipes_list_failed", {
        userId,
        message: scrubString(error instanceof Error ? error.message : String(error)),
      });
      return [];
    }),
  ]);
  const rows = machineResult.results ?? [];
  const machines = rows.map((row) => withCloudTruth({
    ...machineRecord(row, now),
    online: typeof row.last_seen_at === "number" && now - row.last_seen_at <= windowMs,
  }, cloud)).sort((left, right) => {
    if (left.online !== right.online) return left.online ? -1 : 1;
    return Number(right.lastSeenAt ?? 0) - Number(left.lastSeenAt ?? 0);
  });
  const activeMachineKeys = new Set(machines.map((machine) => machine.machineKey.trim().toLowerCase()));
  const activeDeviceIds = new Set(machines.flatMap((machine) => (machine.deviceId?.trim() ? [machine.deviceId.trim()] : [])));
  const visibleRemoved = removed.filter((entry) => {
    if (activeMachineKeys.has(entry.machineKey.trim().toLowerCase())) return false;
    if (entry.deviceId?.trim() && activeDeviceIds.has(entry.deviceId.trim())) return false;
    return true;
  });
  return {
    machines,
    forgotten,
    ...(visibleRemoved.length > 0 ? { removed: visibleRemoved } : {}),
    ...(wipes.length > 0 ? { wipes } : {}),
  };
}

async function handleList(
  request: Request,
  env: Env,
  userId: string,
  authDurationMs: number,
): Promise<Response> {
  if (request.method !== "GET") return text("method not allowed", 405);
  const dbStartedAt = performance.now();
  const now = Date.now();
  const payload = await buildAccountMachineListPayload(env, userId, now);
  const dbDurationMs = performance.now() - dbStartedAt;
  return withServerTiming(await jsonWithEtag(request, payload), authDurationMs, dbDurationMs);
}

/** Most forgotten machines one list answer names, newest first. */
const MAX_FORGOTTEN_LISTED = 100;

/**
 * The machines the person hid from the list, newest first, for "Forgotten
 * computers". One indexed read; a failure leaves the list as it was.
 */
async function forgottenMachines(
  env: Pick<Env, "DB">,
  userId: string,
): Promise<Array<{ machineKey: string; deviceId: string | null; name: string | null; forgottenAt: number }>> {
  try {
    const rows = (await env.DB.prepare(`
      select machine_key, device_id, name, forgotten_at from forgotten_machines
       where user_id = ?
       order by forgotten_at desc
       limit ?
    `).bind(userId, MAX_FORGOTTEN_LISTED).all<{ machine_key: string; device_id: string | null; name: string | null; forgotten_at: number }>()).results ?? [];
    // deviceId lets a browser match the computer it remembers by device and hide it too.
    return rows.map((row) => ({ machineKey: row.machine_key, deviceId: row.device_id ?? null, name: row.name, forgottenAt: row.forgotten_at }));
  } catch (error) {
    reportCloudFailure("directory.forgotten_read_failed", { userId, message: scrubString(error instanceof Error ? error.message : String(error)) });
    return [];
  }
}

/**
 * Remove the account project copies of machines that left the account.
 * Best effort: the machine change already happened, and a copy left behind
 * names a folder only to its own account; the next publish from a live
 * machine does not bring it back, so the failure goes to Sentry for a retry
 * by hand.
 */
async function dropAccountProjectCopies(userId: string, machineKeys: string[], env: Env): Promise<void> {
  try {
    await deleteMachineCopies(env.DB, userId, machineKeys, Date.now());
  } catch (error) {
    reportCloudFailure("account_project.machine_copies_delete_failed", {
      userId,
      machines: machineKeys.length,
      message: scrubString(error instanceof Error ? error.message : String(error)),
    }, "account_projects");
  }
  // Its lanes leave the account lane index with it (`accountLanes/routes.ts`); the same best effort.
  try {
    await dropAccountLanes(env.DB, userId, machineKeys);
  } catch (error) {
    reportCloudFailure("account_lanes.machine_lanes_delete_failed", {
      userId,
      machines: machineKeys.length,
      message: scrubString(error instanceof Error ? error.message : String(error)),
    }, "account_projects");
  }
}

/**
 * The account project list's cursor for the heartbeat answer, or null. A
 * failure (D1 trouble, or a deploy that ran before migration 0028) leaves
 * the field out and never fails the heartbeat; it goes to Sentry, at most
 * once an hour per isolate.
 */
async function readHeartbeatProjectsCursor(userId: string, env: Env): Promise<number | null> {
  try {
    return await readAccountProjectsCursor(env.DB, userId);
  } catch (error) {
    reportCloudFailure("account_project.heartbeat_cursor_failed", {
      userId,
      message: scrubString(error instanceof Error ? error.message : String(error)),
    }, "account_projects");
    return null;
  }
}

/**
 * Removing a machine is three things, not one: drop it from the roster, stop it
 * publishing again, and take its Activity with it. The feed lives in the push
 * relay (a different worker over a different D1) and its rows carry no expiry,
 * so a delete that stops at this table leaves a de-authorized machine's agents
 * on every surface of the account forever.
 */
async function handleDelete(
  request: Request,
  env: Env,
  userId: string,
  machineKey: string,
  correlationId: string,
  relayOptions: ActivityRelayOptions,
): Promise<Response> {
  if (request.method !== "DELETE") return text("method not allowed", 405);
  // A DAEX Cloud computer that still exists is billed: removing its row would
  // hide a computer that keeps running. "Delete computer" removes it instead.
  const cloudComputer = await cloudComputerWithKey(env, userId, machineKey);
  if (cloudComputer === "live") return cloudComputerResponse();
  const existing = await env.DB.prepare(`
    select ${MACHINE_ROW_COLUMNS}
      from machines
     where user_id = ? and machine_key = ?
  `).bind(userId, machineKey).first<MachineRow>();
  const query = new URL(request.url).searchParams;
  const wipe = query.get("wipe") === "1"
    ? await requestMachineWipe(env.DB, { userId, machineKey, existing, from: query.get("from") })
    : null;
  if (wipe instanceof Response) return wipe;
  // Record the revocation before dropping the row: if the write after it fails,
  // the machine is still listed but already blocked, and the user can retry.
  // The reverse order would leave a removed machine free to re-register.
  //
  // `coalesce` and not `excluded.device_id`: the retry the desktop tells the
  // user to run ("try removing it again" after a 502) re-enters here with the
  // `machines` row already gone, so `existing` is null. The first pass captured
  // the real id and later passes must not erase it — it is what the removal
  // audit trail (and support) reads to identify which install was removed.
  // Nothing on the register path branches on it: `deviceId` is caller-supplied,
  // so it can never authorize anything.
  //
  // A key this account never registered and never revoked gets no row: there is
  // nothing to block, and a row per made-up key would let any signed-in caller
  // grow the table without bound. A retry finds the row the first pass wrote.
  //
  // A forgotten machine has no row but is still the account's: Remove signs it
  // out too.
  //
  // A wipe already wrote the revocation and dropped the row in its own batch.
  const forgotten = wipe || existing ? null : await env.DB.prepare(`
    select device_id, pubkey from forgotten_machines where user_id = ?1 and machine_key = ?2 limit 1
  `).bind(userId, machineKey).first<{ device_id: string | null; pubkey: string | null }>();
  const known = wipe ? null : existing ?? forgotten ?? await env.DB.prepare(`
    select 1 as found from revoked_machines where user_id = ?1 and machine_key = ?2 limit 1
  `).bind(userId, machineKey).first<{ found: number }>();
  const nowMs = Date.now();
  let grants: { revoked: number; pending: number; unknown: boolean } = { revoked: 0, pending: 0, unknown: true };
  if (known) {
    // `sign_out = 1`: the removal signs the computer out. Its next register
    // (or any call naming its key) is refused with `signOut: true`.
    // Keep the machine's Ed25519 identity pubkey (from machines or
    // forgotten_machines) so if its Clerk grant expired while offline it can
    // still verify removal via signed `removal-status`.
    await env.DB.prepare(`
      insert into revoked_machines(user_id, machine_key, device_id, pubkey, revoked_at, reason, sign_out)
      values (?, ?, ?, ?, ?, 'removed', 1)
      on conflict(user_id, machine_key) do update set
        device_id = coalesce(excluded.device_id, revoked_machines.device_id),
        pubkey = coalesce(excluded.pubkey, revoked_machines.pubkey),
        revoked_at = excluded.revoked_at,
        reason = excluded.reason,
        sign_out = 1
    `).bind(
      userId,
      machineKey,
      existing?.device_id ?? forgotten?.device_id ?? null,
      existing?.pubkey ?? forgotten?.pubkey ?? null,
      nowMs,
    ).run();
    await env.DB.batch([
      env.DB.prepare("delete from machines where user_id = ? and machine_key = ?").bind(userId, machineKey),
      // Removing wins over hiding: the forget marker goes with the row.
      env.DB.prepare("delete from forgotten_machines where user_id = ? and machine_key = ?").bind(userId, machineKey),
    ]);
    // End the computer's sign-in at Clerk. A grant Clerk did not confirm stays
    // queued for the minute cron, so a Clerk outage delays it, never drops it.
    // A wipe keeps them until its receipt (`endWipedMachineSignIn`): the
    // computer collects the wipe on a signed-in register call.
    grants = await endRemovedMachineGrants(env, userId, machineKey);
    logCloud("directory.machine_removed", {
      correlationId,
      grantsRevoked: grants.revoked,
      grantsPending: grants.pending,
      grantsUnknown: grants.unknown,
    });
  }
  const grantFields = { grantsRevoked: grants.revoked, grantsUnknown: grants.unknown };
  // Its folders leave the account's project list with it (also on a retry).
  await dropAccountProjectCopies(userId, [machineKey], env);

  const purged = await callActivityRelay(request, env, {
    // `remove` tells the relay this key is signed out too, so its vault and
    // settings refuse the key; a key this account never had is only purged.
    // A wipe blocks without signing out: `remove` would sign the computer out
    // at the relay before it collects the wipe.
    operation: wipe ? "block" : !known ? "purge" : cloudComputer ? "remove_cloud" : "remove",
    machineKey,
    correlationId,
    options: relayOptions,
  });
  if (!purged.ok) {
    // The machine is off the roster and blocked, but its Activity is still
    // there. Say so instead of reporting a clean removal the user can see is
    // untrue the next time they open Activity.
    logDirectoryRefusal({
      event: "directory.remove_refused",
      userId,
      machineKey,
      deviceId: existing?.device_id ?? null,
      code: "activity_purge_failed",
      correlationId,
      reason: purged.reason,
    });
    return json({
      ok: false,
      error: "activity purge failed",
      code: "activity_purge_failed",
      machineKey,
      machineRemoved: true,
      activityPurged: false,
      detail: purged.reason,
      ...grantFields,
      ...(wipe ? { wipe } : {}),
    }, { status: 502 });
  }
  return json({ ok: true, machineKey, ...grantFields, ...(wipe ? { wipe } : {}) });
}

/**
 * End a removed computer's grants at Clerk, then date its removal from now: a
 * token it renewed while they were ending counts as issued before it. A key
 * that was paired again meanwhile has no removal left to date.
 */
async function endRemovedMachineGrants(env: Env, userId: string, machineKey: string): Promise<GrantRevocationSummary> {
  const grants = await revokeMachineGrants(env, { userId, machineKey, nowMs: Date.now() });
  await env.DB.prepare("update revoked_machines set revoked_at = ? where user_id = ? and machine_key = ? and sign_out = 1")
    .bind(Date.now(), userId, machineKey).run();
  return grants;
}

/**
 * A wiped computer's receipt arrived. The receipt's own batch already marked
 * its key signed out and queued its kept grants; this ends them at Clerk now
 * instead of on the minute cron, which retries whatever fails here, and tells
 * the push relay, where the key was only blocked until now.
 */
async function endWipedMachineSignIn(env: Env, userId: string, machineKey: string): Promise<void> {
  try {
    const grants = await endRemovedMachineGrants(env, userId, machineKey);
    logCloud("directory.machine_wipe_signed_out", {
      grantsRevoked: grants.revoked,
      grantsPending: grants.pending,
      grantsUnknown: grants.unknown,
    });
  } catch (error) {
    reportCloudFailure("directory.machine_wipe_sign_out_failed", {
      userId,
      message: scrubString(error instanceof Error ? error.message : String(error)),
    });
  }
  const relay = await signOutRelayMachine(env, userId, machineKey);
  if (!relay.ok) reportCloudFailure("directory.machine_wipe_relay_failed", { userId, message: relay.reason });
}

/** Whether a DAEX Cloud computer of this account carries this key: one that still exists, only deleted ones, or none. */
async function cloudComputerWithKey(env: Env, userId: string, machineKey: string): Promise<"live" | "deleted" | null> {
  const row = await env.DB.prepare(`
    select deleted_at from cloud_computers
     where user_id = ? and lower(machine_key) = lower(?)
     order by deleted_at is null desc
     limit 1
  `).bind(userId, machineKey).first<{ deleted_at: number | null }>();
  if (!row) return null;
  return row.deleted_at === null ? "live" : "deleted";
}

function cloudComputerResponse(): Response {
  return json({
    error: "This is a DAEX Cloud computer. Delete it to remove it from your account.",
    code: "cloud_computer",
  }, { status: 409 });
}

/**
 * "Forget": hide a machine from the account's list on every device. It stays
 * signed in, and nothing is revoked: the row goes (its custom name with it, so
 * it comes back like a new machine), its folders and lanes leave the account
 * lists, and its Activity is purged without blocking the machine at the relay.
 * Its heartbeat then writes nothing until a deliberate reconnect or "Show
 * again" (`DELETE .../forget`).
 */
async function handleForget(
  request: Request,
  env: Env,
  userId: string,
  machineKey: string,
  correlationId: string,
  relayOptions: ActivityRelayOptions,
): Promise<Response> {
  if (request.method === "DELETE") {
    await env.DB.prepare("delete from forgotten_machines where user_id = ? and machine_key = ?")
      .bind(userId, machineKey)
      .run();
    return json({ ok: true, machineKey });
  }
  if (request.method !== "POST") return text("method not allowed", 405);
  if (await cloudComputerWithKey(env, userId, machineKey) === "live") return cloudComputerResponse();
  const existing = await env.DB.prepare(`
    select ${MACHINE_ROW_COLUMNS}
      from machines
     where user_id = ? and machine_key = ?
  `).bind(userId, machineKey).first<MachineRow>();
  let forgottenAt: number;
  if (!existing) {
    // Already forgotten: a retry keeps the first time and finishes the
    // cleanup below again (both steps are idempotent).
    const marker = await env.DB.prepare("select forgotten_at from forgotten_machines where user_id = ? and machine_key = ?")
      .bind(userId, machineKey)
      .first<{ forgotten_at: number }>();
    if (!marker) return json({ error: "machine not found", code: "not_found" }, { status: 404 });
    forgottenAt = marker.forgotten_at;
  } else {
    forgottenAt = Date.now();
    // One batch: a marker without the row delete would list it anyway, a
    // delete without the marker would bring it back on the next heartbeat.
    await env.DB.batch([
      env.DB.prepare(`
        insert into forgotten_machines (user_id, machine_key, device_id, pubkey, name, forgotten_at)
        values (?, ?, ?, ?, ?, ?)
        on conflict (user_id, machine_key) do update set
          device_id = excluded.device_id,
          pubkey = coalesce(excluded.pubkey, forgotten_machines.pubkey),
          name = excluded.name,
          forgotten_at = excluded.forgotten_at
      `).bind(userId, machineKey, existing.device_id, existing.pubkey ?? null, existing.custom_name ?? existing.name, forgottenAt),
      env.DB.prepare("delete from machines where user_id = ? and machine_key = ?").bind(userId, machineKey),
    ]);
  }
  await dropAccountProjectCopies(userId, [machineKey], env);
  const purged = await callActivityRelay(request, env, {
    operation: "forget",
    machineKey,
    correlationId,
    options: relayOptions,
  });
  logCloud("directory.machine_forgotten", { correlationId, activityPurged: purged.ok });
  if (!purged.ok) {
    // Hidden, but its Activity is still there: answer like Remove does, so the
    // client retries and the retry purges again.
    logDirectoryRefusal({
      event: "directory.forget_refused",
      userId,
      machineKey,
      deviceId: existing?.device_id ?? null,
      code: "activity_purge_failed",
      correlationId,
      reason: purged.reason,
    });
    return json({
      ok: false,
      error: "activity purge failed",
      code: "activity_purge_failed",
      machineKey,
      machineForgotten: true,
      forgottenAt,
      activityPurged: false,
      detail: purged.reason,
    }, { status: 502 });
  }
  return json({ ok: true, machineKey, forgottenAt });
}

/**
 * The computer's own "Sign out": end the grants kept for its key at Clerk, so
 * the sign-in it just dropped cannot be used again. The row stays (it shows
 * offline). Only the computer itself may ask: the call must name the same key
 * in `X-ADE-Machine-Key`.
 */
async function handleSignOut(request: Request, env: Env, userId: string, machineKey: string): Promise<Response> {
  if (request.method !== "POST") return text("method not allowed", 405);
  if (requestMachineKey(request) !== machineKey) {
    return json({ error: "only this computer can sign itself out", code: "not_this_machine" }, { status: 403 });
  }
  const grants = await revokeMachineGrants(env, { userId, machineKey, nowMs: Date.now() });
  return json({ ok: true, grantsRevoked: grants.revoked });
}

/** A grant upload is one token in a small JSON body. */
const MAX_GRANT_BODY_BYTES = 8 * 1024;

/**
 * A signed-in computer hands the server its grant's refresh token once (a
 * sign-in the server did not see, or one from before grants were kept), so a
 * later Remove can end it. The key must be one this account lists or hid and
 * did not remove. Never revokes another grant: a computer that uploads a later
 * token of the grant it already sent gets a second row for the same grant.
 */
async function handleGrantUpload(request: Request, env: Env, userId: string, machineKey: string): Promise<Response> {
  if (request.method !== "PUT") return text("method not allowed", 405);
  let raw: unknown;
  try {
    const body = await readBoundedBody(request, MAX_GRANT_BODY_BYTES);
    if (!body.ok) return json({ error: "request body too large" }, { status: 413 });
    raw = JSON.parse(body.text);
  } catch {
    return json({ error: "invalid request body" }, { status: 400 });
  }
  const refreshToken = isRecord(raw) ? requiredString(raw, "refreshToken") : null;
  if (!refreshToken || refreshToken.length > MAX_REFRESH_TOKEN_CHARS) {
    return json({ error: "invalid request body" }, { status: 400 });
  }
  const state = await env.DB.prepare(`
    select
      (select revoked_at from revoked_machines where user_id = ?1 and machine_key = ?2 and sign_out = 1) as signed_out_at,
      exists (select 1 from machines where user_id = ?1 and machine_key = ?2)
        or exists (select 1 from forgotten_machines where user_id = ?1 and machine_key = ?2) as known
  `).bind(userId, machineKey).first<{ signed_out_at: number | null; known: number }>();
  if (state?.signed_out_at != null) {
    return json({ error: "this computer was removed from the account", code: "machine_signed_out", revokedAt: state.signed_out_at }, { status: 403 });
  }
  if (!Number(state?.known)) return json({ error: "machine not found", code: "not_found" }, { status: 404 });
  // The removal check above can race Remove: the insert also queues the grant for revocation if Remove landed meanwhile.
  const outcome = await storeMachineGrant(env, { userId, machineKey, refreshToken, nowMs: Date.now(), revokeOlder: false, queueIfSignedOut: true });
  if (outcome === "unavailable") return json({ error: "grant storage is not configured", code: "grant_escrow_unavailable" }, { status: 503 });
  if (outcome === "too_many") return json({ error: "too many grants on file for this computer", code: "too_many_grants" }, { status: 429 });
  return new Response(null, { status: 204 });
}

async function handleRename(
  request: Request,
  env: Env,
  userId: string,
  machineKey: string,
): Promise<Response> {
  if (request.method !== "PATCH") return text("method not allowed", 405);
  let raw: unknown;
  try {
    // Inside the try: a body stream that breaks while it is read is an invalid body, not a 500.
    const body = await readBoundedBody(request, MAX_REGISTER_BODY_BYTES);
    if (!body.ok) return json({ error: "request body too large" }, { status: 413 });
    raw = JSON.parse(body.text);
  } catch {
    return json({ error: "invalid request body" }, { status: 400 });
  }
  if (!isRecord(raw) || !Object.hasOwn(raw, "customName")) {
    return json({ error: "invalid request body" }, { status: 400 });
  }
  const asked = optionalString(raw, "customName");
  if (asked === undefined || (asked?.length ?? 0) > MAX_CUSTOM_NAME_CHARS) {
    return json({ error: "invalid request body" }, { status: 400 });
  }
  // Shown in every machine list: control and format characters out, as the reported name's are.
  const customName = asked === null ? null : boundedDisplayText(asked, MAX_CUSTOM_NAME_CHARS);

  const result = await env.DB.prepare(`
    update machines
       set custom_name = ?
     where user_id = ? and machine_key = ?
  `).bind(customName, userId, machineKey).run();
  if ((result.meta.changes ?? 0) === 0) {
    return json({ error: "machine not found" }, { status: 404 });
  }

  const row = await env.DB.prepare(`
    select ${MACHINE_ROW_COLUMNS}
      from machines
     where user_id = ? and machine_key = ?
  `).bind(userId, machineKey).first<MachineRow>();
  if (!row) return json({ error: "machine not found" }, { status: 404 });
  const now = Date.now();
  return json(withCloudTruth({
    ...machineRecord(row, now),
    online: typeof row.last_seen_at === "number"
      && now - row.last_seen_at <= onlineWindowMs(env),
  }, await cloudComputerTruth(env, userId)));
}

type CloudTruthRow = { machine_key: string; status: string; status_changed_at: number; idle_deleting_at: number | null };

/**
 * The account's ADE Cloud computers by machine key, from their own rows (one
 * indexed read, no provider call). The server's row is the truth: a computer
 * the provider put to sleep sends no last heartbeat, so `last_seen_at` alone
 * reads it online for minutes after it went to rest.
 */
async function cloudComputerTruth(env: Pick<Env, "DB">, userId: string): Promise<Map<string, CloudTruthRow>> {
  try {
    const rows = (await env.DB.prepare(`
      select machine_key, status, status_changed_at, idle_deleting_at from cloud_computers
       where user_id = ? and deleted_at is null and machine_key is not null
       order by created_at
    `).bind(userId).all<CloudTruthRow>()).results ?? [];
    return new Map(rows.map((row) => [row.machine_key.toLowerCase(), row]));
  } catch (error) {
    // The list never fails for the cloud facts: without them it answers as before.
    reportCloudFailure("directory.cloud_truth_read_failed", { userId, message: scrubString(error instanceof Error ? error.message : String(error)) });
    return new Map();
  }
}

/**
 * A resting ADE Cloud computer answers `online: false, sleepState: "asleep"`,
 * which every released client already reads as "asleep, wake to reach it".
 * `cloud.state` is additive, for clients that know it.
 */
function withCloudTruth<T extends MachineRecord & { online: boolean }>(machine: T, cloud: Map<string, CloudTruthRow>): T & { cloud?: { state: CloudComputerState; stateAt: number } } {
  const row = cloud.get(machine.machineKey.toLowerCase());
  if (!row) return machine;
  const state = computerStateOf(row);
  const resting = state === "asleep" || state === "stopped" || state === "deleting";
  return {
    ...machine,
    ...(resting
      ? {
        online: false,
        sleepState: "asleep" as const,
        sleepStateAt: row.status_changed_at,
        // A resting computer is not mid-update, whatever its last beat said.
        updateState: null,
        updateTargetVersion: null,
        updateStateAt: null,
      }
      : {}),
    cloud: { state, stateAt: row.status_changed_at },
  };
}

/**
 * This value is compared against an `Origin` header, which is always bare, so
 * anything more than an origin means the setting is not what its author thought
 * it was and is refused rather than truncated.
 */
function trustedWebClientOrigin(env: Env): string | null {
  return trustedHttpsOrigin(env.WEB_CLIENT_ORIGIN, { requireExactOrigin: true });
}

function withCors(response: Response, origin: string): Response {
  const headers = new Headers(response.headers);
  headers.set("access-control-allow-origin", origin);
  headers.set(
    "access-control-expose-headers",
    "Server-Timing, X-ADE-Correlation-ID, ETag",
  );
  headers.set("vary", "Origin");
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

function requestCorrelationId(request: Request): string {
  const provided = request.headers.get("x-ade-correlation-id")?.trim() ?? "";
  return CORRELATION_ID_PATTERN.test(provided)
    ? provided.toLowerCase()
    : crypto.randomUUID();
}

function withCorrelationId(response: Response, correlationId: string): Response {
  const headers = new Headers(response.headers);
  headers.set("x-ade-correlation-id", correlationId);
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

/** The bytes a machine signs for `POST /account/machines/:key/removal-status`. */
export function machineRemovalStatusMessage(machineKey: string, userId: string, timestamp: number): string {
  return `daex-machine-removal-status-v1\n${machineKey}\n${userId}\n${timestamp}`;
}

const MAX_REMOVAL_STATUS_BODY_BYTES = 4 * 1024;
const REMOVAL_STATUS_TIMESTAMP_SKEW_MS = 5 * 60_000;

/**
 * `POST /account/machines/:key/removal-status`: lets a computer whose Clerk
 * grant already expired (for example, it was offline when removed and its
 * refresh token was revoked at Clerk) verify with the server whether it was
 * removed from `userId`.
 *
 * No bearer token travels here. Instead, the computer signs
 * `machineRemovalStatusMessage(machineKey, userId, timestamp)` with its own
 * Ed25519 machine identity key, and the server verifies it against the `pubkey`
 * captured on `revoked_machines` when that machine was removed.
 *
 * Fail closed: every non-matching, unverified, active, or unknown request
 * answers `{ removed: false }` so an unauthenticated caller can never probe
 * removal state or trigger clearing on any computer.
 */
async function handleRemovalStatus(
  request: Request,
  env: Env,
  machineKey: string,
  nowMs: number,
): Promise<Response> {
  if (request.method !== "POST") return text("method not allowed", 405);
  let raw: unknown;
  try {
    const body = await readBoundedBody(request, MAX_REMOVAL_STATUS_BODY_BYTES);
    if (!body.ok) return json({ error: "request body too large" }, { status: 413 });
    raw = JSON.parse(body.text);
  } catch {
    return json({ error: "invalid request body" }, { status: 400 });
  }
  const record = raw && typeof raw === "object" && !Array.isArray(raw) ? raw as Record<string, unknown> : null;
  const userId = typeof record?.userId === "string" ? record.userId.trim() : "";
  const timestamp = typeof record?.timestamp === "number" && Number.isSafeInteger(record.timestamp) ? record.timestamp : Number.NaN;
  const signature = typeof record?.signature === "string" ? record.signature.trim() : "";
  if (!userId || userId.length > 128 || !Number.isFinite(timestamp) || !signature || signature.length > 256) {
    return json({ error: "invalid request body" }, { status: 400 });
  }
  if (Math.abs(nowMs - timestamp) > REMOVAL_STATUS_TIMESTAMP_SKEW_MS) {
    return json({ removed: false });
  }
  const row = await env.DB.prepare(`
    select r.revoked_at, r.pubkey,
           exists (select 1 from machines m where m.user_id = ?1 and m.machine_key = ?2) as active
      from revoked_machines r
     where r.user_id = ?1 and r.machine_key = ?2 and r.sign_out = 1
     limit 1
  `).bind(userId, machineKey).first<{ revoked_at: number; pubkey: string | null; active: number }>();
  if (!row || row.active || !row.pubkey) {
    return json({ removed: false });
  }
  const valid = await verifyEd25519Signature(
    row.pubkey,
    machineRemovalStatusMessage(machineKey, userId, timestamp),
    signature,
  );
  if (!valid) {
    return json({ removed: false });
  }
  return json({ removed: true, signOut: true, revokedAt: row.revoked_at });
}

async function handleRequestCore(
  request: Request,
  env: Env,
  options: DirectoryRequestOptions,
  correlationId: string,
): Promise<Response> {
  const url = new URL(request.url);
  if (url.pathname === "/health") {
    return request.method === "GET" ? json({ ok: true }) : text("method not allowed", 405);
  }

  const deviceResponse = await handleDeviceAuthorizationRequest(request, env, {
    ...options,
    // The device flow owns the sign-in; the grant it hands back is the pairing
    // module's concern, so the minting (and the Clerk verification it needs)
    // stays out of the device module.
    mintPairingGrant: options.mintPairingGrant ?? ((args) => mintPairingGrant(env, {
      ...args,
      nowMs: (options.now ?? Date.now)(),
    })),
    // The new grant is kept so a later Remove can end it (`machineGrants.ts`).
    escrowGrant: options.escrowGrant ?? ((args) => escrowDeviceGrant(env, {
      ...args,
      nowMs: (options.now ?? Date.now)(),
    })),
  });
  if (deviceResponse) return deviceResponse;

  // The one device route that takes an account bearer: a signed-in ADE app
  // approves a sign-in for another computer.
  const appApprovalResponse = await handleDeviceAppApprovalRequest(request, env, {
    ...options,
    authenticateCaller: options.authenticateCaller ?? ((incoming) => authenticate(incoming, env)),
  });
  if (appApprovalResponse) return appApprovalResponse;

  const route = routeAccount(url.pathname, request.method);
  if (!route) return text("not found", 404);
  // The wiped computer's receipt carries no bearer: it signed out first. Its
  // machine identity signature is the proof (`machineWipes.ts`).
  if (route.kind === "wipe-receipt") {
    const machineKey = route.machineKey;
    return await handleWipeReceipt(request, env.DB, machineKey, Date.now(), (userId) => endWipedMachineSignIn(env, userId, machineKey));
  }
  // A removed computer whose Clerk grant expired while offline verifies its
  // removal with its own Ed25519 identity signature rather than a bearer token.
  if (route.kind === "removal-status") {
    return await handleRemovalStatus(request, env, route.machineKey, (options.now ?? Date.now)());
  }
  const timeMachineList = route.kind === "list" && request.method === "GET";
  const authStartedAt = timeMachineList ? performance.now() : 0;
  const authentication = await authenticate(request, env);
  const authDurationMs = timeMachineList ? performance.now() - authStartedAt : 0;
  if (!authentication.ok) {
    const response = json(
      { error: authentication.reason },
      {
        status: authentication.reason === "authentication unavailable" ? 503 : 401,
      },
    );
    return timeMachineList
      ? withServerTiming(response, authDurationMs, 0)
      : response;
  }
  const userId = authentication.userId;

  // A computer removed from the account is refused on every route but its
  // register, whose own gate answers it (and lets a fresh sign-in re-pair).
  if (route.kind !== "register") {
    const signedOut = await refuseSignedOutMachine(request, userId, env);
    if (signedOut) return timeMachineList ? withServerTiming(signedOut, authDurationMs, 0) : signedOut;
  }

  const relayOptions = options.activityRelay ?? {};
  if (route.kind === "register") {
    return await handleRegister(
      request,
      env,
      userId,
      correlationId,
      relayOptions,
      authentication.freshInteractiveAuthentication,
    );
  }
  if (route.kind === "list") return await handleList(request, env, userId, authDurationMs);
  if (route.kind === "forget") {
    return await handleForget(request, env, userId, route.machineKey, correlationId, relayOptions);
  }
  if (route.kind === "signOut") return await handleSignOut(request, env, userId, route.machineKey);
  if (route.kind === "grant") return await handleGrantUpload(request, env, userId, route.machineKey);
  if (request.method === "PATCH") {
    return await handleRename(request, env, userId, route.machineKey);
  }
  return await handleDelete(
    request,
    env,
    userId,
    route.machineKey,
    correlationId,
    relayOptions,
  );
}

export async function handleRequest(
  request: Request,
  env: Env,
  options: DirectoryRequestOptions = {},
): Promise<Response> {
  const startedAt = performance.now();
  const correlationId = requestCorrelationId(request);
  const url = new URL(request.url);
  const route = routeAccount(url.pathname, request.method);
  const requestOrigin = request.headers.get("origin");
  const allowedOrigin = trustedWebClientOrigin(env);
  const corsOrigin = requestOrigin && allowedOrigin && requestOrigin === allowedOrigin
    ? allowedOrigin
    : null;
  const finish = (response: Response, applyCors = false): Response => {
    const correlatedResponse = withCorrelationId(response, correlationId);
    logDirectoryLifecycle({
      correlationId,
      route: route?.kind ?? null,
      method: request.method,
      status: correlatedResponse.status,
      durationMs: performance.now() - startedAt,
    });
    return applyCors && corsOrigin
      ? withCors(correlatedResponse, corsOrigin)
      : correlatedResponse;
  };
  if (request.method === "OPTIONS") {
    const requestedMethod = request.headers.get("access-control-request-method")?.toUpperCase();
    // The hosted web client lists, renames, removes, forgets and shows again.
    // Sign-out and the grant upload are a computer's own calls: no preflight.
    const allowedMethod = route?.kind === "list"
      ? "GET"
      : route?.kind === "machine"
        ? requestedMethod === "PATCH"
          ? "PATCH"
          : "DELETE"
        : route?.kind === "forget"
          ? requestedMethod === "POST"
            ? "POST"
            : "DELETE"
          : null;
    if (!allowedMethod) return finish(text("not found", 404));
    if (!corsOrigin) return finish(text("origin not allowed", 403));
    if (request.headers.get("access-control-request-method")?.toUpperCase() !== allowedMethod) {
      return finish(text("method not allowed", 405));
    }
    const allowsJsonBody = allowedMethod === "PATCH";
    const requestedHeaders = (request.headers.get("access-control-request-headers") ?? "")
      .split(",")
      .map((header) => header.trim().toLowerCase())
      .filter(Boolean);
    if (requestedHeaders.some((header) =>
      header !== "authorization"
        && !(allowsJsonBody && header === "content-type")
        && header !== "x-ade-correlation-id"
        && header !== "if-none-match"
    )) {
      return finish(text("headers not allowed", 403));
    }
    return finish(new Response(null, {
      status: 204,
      headers: {
        "access-control-allow-origin": corsOrigin,
        "access-control-allow-headers": allowsJsonBody
          ? "authorization, content-type, x-ade-correlation-id, if-none-match"
          : "authorization, x-ade-correlation-id, if-none-match",
        "access-control-expose-headers": "X-ADE-Correlation-ID, ETag",
        "access-control-allow-methods": `${allowedMethod}, OPTIONS`,
        "access-control-max-age": "600",
        vary: "Origin",
      },
    }));
  }
  // Daemon/native callers omit Origin. Browser callers must match the one
  // configured hosted client exactly; reject hostile origins before auth or D1.
  if (requestOrigin && routeAccount(url.pathname, request.method) && !corsOrigin) {
    return finish(text("origin not allowed", 403));
  }
  let response: Response;
  try {
    response = await handleRequestCore(request, env, options, correlationId);
  } catch (error) {
    // D1 restarting under Cloudflare: answer 503 with Retry-After (and the
    // browser's CORS headers) so the client retries, instead of a bare 500.
    const transient = cloudflareTransientKind(error);
    if (!transient) throw error;
    logCloudflareTransient("ade-account-directory", transient, scrubString(url.pathname), error);
    response = transientUnavailableResponse();
  }
  return finish(response, Boolean(corsOrigin));
}
