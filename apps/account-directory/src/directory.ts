import {
  handleDeviceAuthorizationRequest,
  type DeviceAuthorizationRequestOptions,
} from "./deviceAuthorization";
import { handleDeviceAppApprovalRequest, type DeviceAppApprovalOptions } from "./deviceAppApproval";
import { authenticate, type CallerTokenEnv } from "./callerToken";
import {
  callActivityRelay,
  type ActivityRelayEnv,
  type ActivityRelayOptions,
} from "./activityRelay";
import {
  createPairingProofBroker,
  mintPairingGrant,
  type PairingProofBroker,
} from "./pairingGrants";
import { boundedDisplayText } from "./displayText";
import { readBoundedBody } from "./sinkUtils";
import { cloudflareTransientKind, logCloudflareTransient, transientUnavailableResponse } from "./cloudflareTransient";
import { logDirectoryLifecycle, logDirectoryRefusal } from "./logging";
import { scrubString } from "./sentryScrub";
import { trustedHttpsOrigin } from "./trustedOrigin";
import { ACCOUNT_PROJECTS_CURSOR_FIELD } from "./accountProjects/contract";
import { deleteMachineCopies, readAccountProjectsCursor } from "./accountProjects/store";
import { dropAccountLanes } from "./accountLanes/routes";
import { reportCloudFailure } from "./cloud/store";
import { computerStateOf } from "./cloud/projectOverview";
import type { CloudComputerState } from "./cloud/contract";
import {
  handleWipeReceipt,
  listMachineWipes,
  machineWipeExists,
  pendingWipeForRegister,
  recentlyWipedDeviceIds,
  recordMachineWipe,
} from "./machineWipes";

export type { ActivityRelayOptions } from "./activityRelay";

export type Env = CallerTokenEnv & ActivityRelayEnv & {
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
  /** Which ADE install this is. Null from hosts that do not say. */
  channel: MachineInstallChannel | null;
  /** "~/.ade-alpha", or a folder name. Null from hosts that do not say. */
  adeHome: string | null;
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
};

type MachineGateRow = {
  machine_key: string | null;
  device_id: string | null;
  revoked_at: number | null;
  /** Set while the account's deletion still runs again (`account_erasures`). */
  account_deleted_at: number | null;
  /** 1 when any account has an unfinished wipe on this machine key (`machine_wipes`). */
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
  channel: MachineInstallChannel | null;
  adeHome: string | null;
  lastSeenAt: number | null;
  createdAt: number | null;
};

type AccountRoute =
  | { kind: "register" }
  | { kind: "list" }
  | { kind: "machine"; machineKey: string }
  | { kind: "wipe-receipt"; machineKey: string };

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
  const channel = parseInstallChannel(value.channel);
  const adeHome = parseAdeHome(value.adeHome);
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
    channel,
    adeHome,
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
  if (parts.length !== 3 && !(parts.length === 4 && parts[3] === "wipe-receipt")) return null;
  try {
    const machineKey = decodeURIComponent(parts[2] ?? "").trim();
    if (!machineKey) return null;
    return parts.length === 4 ? { kind: "wipe-receipt", machineKey } : { kind: "machine", machineKey };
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

function machineRecord(row: MachineRow): MachineRecord {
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
    channel: parseInstallChannel(row.channel),
    adeHome: parseAdeHome(row.ade_home),
    lastSeenAt: row.last_seen_at,
    createdAt: row.created_at,
  };
}

function onlineWindowMs(env: Env): number {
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
 * The machine's revocation, the account's deletion and any unfinished wipe of
 * this key in one read: the register call runs every minute on every machine.
 * Always one row. The wipe is looked up across accounts (`machineWipes.ts`).
 */
async function machineGate(
  env: Env,
  userId: string,
  machineKey: string,
): Promise<{ revocation: MachineRevocationRow | null; accountDeletedAt: number | null; wipePending: boolean }> {
  const row = await env.DB.prepare(`
    select r.machine_key, r.device_id, r.revoked_at,
           (select e.deleted_at from account_erasures e where e.user_id = ?1) as account_deleted_at,
           (select 1 from machine_wipes w where w.machine_key = ?2 and w.confirmed_at is null limit 1) as wipe_pending
      from (select 1) as one
      left join revoked_machines r on r.user_id = ?1 and r.machine_key = ?2
  `).bind(userId, machineKey).first<MachineGateRow>();
  const revocation = row?.machine_key != null && row.revoked_at != null
    ? { machine_key: row.machine_key, device_id: row.device_id, revoked_at: row.revoked_at }
    : null;
  return {
    revocation,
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
 * a token that stays valid for up to an hour. Clerk never gives the account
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
): Promise<Response | "repair" | null> {
  const { userId, input, refuse } = args;
  const { revocation, accountDeletedAt, wipePending } = await machineGate(env, userId, input.machineKey);
  // An unfinished wipe beats everything else, a fresh sign-in included: the
  // owner asked for this computer's DAEX data to go, and a sign-in on it (into
  // this account or any other) is exactly what must not keep it. The computer
  // wipes, sends its receipt, and comes back as a new machine with new keys.
  if (wipePending) {
    const wipe = await pendingWipeForRegister(env.DB, input.machineKey, Date.now());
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
  if (!revocation) return null;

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
    }, { status: 403 });
  }
  return "repair";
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
  await env.DB
    .prepare("delete from revoked_machines where user_id = ? and machine_key = ?")
    .bind(userId, input.machineKey)
    .run();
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
  const { input } = args;
  if (await touchUnchangedMachine(env, args)) return true;
  const result = await env.DB.prepare(`
    insert into machines (
      user_id, machine_key, device_id, name, platform, device_type, pubkey,
      reachable_endpoints, power, sleep_state, sleep_state_at,
      last_seen_at, created_at, hardware_id, channel, ade_home, custom_name
    )
    -- A new row for an ADE Cloud computer lists under the computer's name
    -- (its lane), not its host name. The computer's metadata names the row
    -- when the row is there first (nameMachineAfterComputerStatement); this
    -- covers the other order. An existing row keeps whatever name it has.
    select ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
      (select nullif(trim(c.name), '') from cloud_computers c
        where c.user_id = ? and c.machine_key = ? and c.deleted_at is null
        order by c.created_at desc limit 1)
     where exists (select 1 from machines where user_id = ? and machine_key = ?)
        or (select count(*) from machines where user_id = ?) < ?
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
    args.userId,
    input.machineKey,
    args.userId,
    input.machineKey,
    args.userId,
    MAX_MACHINES_PER_ACCOUNT,
    input.retainRelayEndpoints ? 1 : 0,
  ).run();
  return (result.meta?.changes ?? 0) > 0;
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

  if (!(await upsertMachine(env, { userId, input, nowMs }))) {
    // Another machine took the last slot after the gate looked. The revocation
    // still stands, and the grant goes back for the retry.
    if (gate === "repair") await pairingProof.release();
    refuse("directory.register_refused", "too_many_machines", "account machine cap reached");
    return tooManyMachinesResponse();
  }
  if (gate === "repair") {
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
  const [row, accountProjectsCursor, wipedDeviceIds] = await Promise.all([
    env.DB.prepare(`
      select ${MACHINE_ROW_COLUMNS}
        from machines
       where user_id = ? and machine_key = ?
    `).bind(userId, input.machineKey).first<MachineRow>(),
    readHeartbeatProjectsCursor(userId, env),
    readHeartbeatWipedDeviceIds(userId, input.deviceId, env),
  ]);
  if (!row) return json({ error: "machine was not stored" }, { status: 500 });
  // `supersededMachineKeys` is additive and omitted when empty; the cursor is
  // additive too. Deployed clients ignore fields they do not read.
  return json({
    ...machineRecord(row),
    ...(supersededMachineKeys.length > 0 ? { supersededMachineKeys } : {}),
    ...(accountProjectsCursor !== null ? { [ACCOUNT_PROJECTS_CURSOR_FIELD]: accountProjectsCursor } : {}),
    ...(wipedDeviceIds.length > 0 ? { wipedDeviceIds } : {}),
  });
}

/** Never fails the heartbeat: a failure leaves the field out and goes to Sentry. */
async function readHeartbeatWipedDeviceIds(userId: string, ownDeviceId: string, env: Env): Promise<string[]> {
  try {
    return (await recentlyWipedDeviceIds(env.DB, userId, Date.now())).filter((id) => id !== ownDeviceId);
  } catch (error) {
    reportCloudFailure("directory.wiped_device_ids_failed", {
      userId,
      message: scrubString(error instanceof Error ? error.message : String(error)),
    });
    return [];
  }
}

async function handleList(
  request: Request,
  env: Env,
  userId: string,
  authDurationMs: number,
): Promise<Response> {
  if (request.method !== "GET") return text("method not allowed", 405);
  const dbStartedAt = performance.now();
  const rows = (await env.DB.prepare(`
    select ${MACHINE_ROW_COLUMNS}
      from machines
     where user_id = ?
     -- 500 is the machine-directory cap, matching the client's effective cap.
     order by last_seen_at desc
     limit 500
  `).bind(userId).all<MachineRow>()).results ?? [];
  const dbDurationMs = performance.now() - dbStartedAt;
  const now = Date.now();
  const windowMs = onlineWindowMs(env);
  const cloud = await cloudComputerTruth(env, userId);
  const machines = rows.map((row) => withCloudTruth({
    ...machineRecord(row),
    online: typeof row.last_seen_at === "number" && now - row.last_seen_at <= windowMs,
  }, cloud)).sort((left, right) => {
    if (left.online !== right.online) return left.online ? -1 : 1;
    return Number(right.lastSeenAt ?? 0) - Number(left.lastSeenAt ?? 0);
  });
  // Additive: the status of computers this account signed out and wiped.
  const wipes = await listMachineWipes(env.DB, userId, now).catch((error: unknown) => {
    reportCloudFailure("directory.machine_wipes_list_failed", {
      userId,
      message: scrubString(error instanceof Error ? error.message : String(error)),
    });
    return [];
  });
  return withServerTiming(json({ machines, ...(wipes.length > 0 ? { wipes } : {}) }), authDurationMs, dbDurationMs);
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
  const existing = await env.DB.prepare(`
    select ${MACHINE_ROW_COLUMNS}
      from machines
     where user_id = ? and machine_key = ?
  `).bind(userId, machineKey).first<MachineRow>();
  const query = new URL(request.url).searchParams;
  const wipe = query.get("wipe") === "1"
    ? await recordWipeForDelete(env, { userId, machineKey, existing, from: query.get("from") })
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
  const known = wipe ? null : existing ?? await env.DB.prepare(
    "select 1 as found from revoked_machines where user_id = ? and machine_key = ?",
  ).bind(userId, machineKey).first<{ found: number }>();
  if (known) {
    await env.DB.prepare(`
      insert into revoked_machines(user_id, machine_key, device_id, revoked_at)
      values (?, ?, ?, ?)
      on conflict(user_id, machine_key) do update set
        device_id = coalesce(excluded.device_id, revoked_machines.device_id),
        revoked_at = excluded.revoked_at
    `).bind(userId, machineKey, existing?.device_id ?? null, Date.now()).run();
    await env.DB.prepare("delete from machines where user_id = ? and machine_key = ?")
      .bind(userId, machineKey)
      .run();
  }
  // Its folders leave the account's project list with it (also on a retry).
  await dropAccountProjectCopies(userId, [machineKey], env);

  const purged = await callActivityRelay(request, env, {
    operation: "purge",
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
      ...(wipe ? { wipe } : {}),
    }, { status: 502 });
  }
  return json({ ok: true, machineKey, ...(wipe ? { wipe } : {}) });
}

/**
 * `DELETE /account/machines/:key?wipe=1&from=<caller's key>`: the removal plus
 * a wipe (`machineWipes.ts`). Writes the revocation, the wipe and the roster
 * delete in one batch, so the rest of `handleDelete` only purges. Answers a
 * Response when it refuses.
 *
 * Refused for the caller's own computer (it signs out the normal way) and for
 * a DAEX Cloud computer (its Delete destroys the whole disk, which is more than
 * a wipe). `from` is the client's word and guards only against a mistake.
 */
async function recordWipeForDelete(
  env: Env,
  args: { userId: string; machineKey: string; existing: MachineRow | null; from: string | null },
): Promise<Awaited<ReturnType<typeof recordMachineWipe>> | Response> {
  const { userId, machineKey, existing } = args;
  if (args.from?.trim() && args.from.trim() === machineKey) {
    return json({
      error: "This is the computer you are using. Sign out of it from its own Account page instead.",
      code: "cannot_wipe_self",
    }, { status: 409 });
  }
  const cloud = await env.DB.prepare(`
    select 1 as found from cloud_computers
     where user_id = ? and lower(machine_key) = lower(?) and deleted_at is null
  `).bind(userId, machineKey).first<{ found: number }>().catch(() => null);
  if (cloud) {
    return json({
      error: "This is a DAEX Cloud computer. Delete it from DAEX Cloud instead; that erases its whole disk.",
      code: "cloud_computer",
    }, { status: 409 });
  }
  if (!existing && !(await machineWipeExists(env.DB, userId, machineKey))) {
    return json({ error: "machine not found" }, { status: 404 });
  }
  const status = await recordMachineWipe(env.DB, {
    userId,
    machineKey,
    deviceId: existing?.device_id ?? null,
    name: existing ? (existing.custom_name ?? existing.name) : null,
    pubkey: existing?.pubkey ?? null,
    requestedBy: args.from?.trim().slice(0, MAX_MACHINE_KEY_CHARS) || null,
    nowMs: Date.now(),
  });
  return status ?? json({ error: "wipe was not stored" }, { status: 500 });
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
  return json(withCloudTruth({
    ...machineRecord(row),
    online: typeof row.last_seen_at === "number"
      && Date.now() - row.last_seen_at <= onlineWindowMs(env),
  }, await cloudComputerTruth(env, userId)));
}

type CloudTruthRow = { machine_key: string; status: string; status_changed_at: number; idle_deleting_at: number | null };

/**
 * The account's ADE Cloud computers by machine key, from their own rows (one
 * indexed read, no provider call). The server's row is the truth: a computer
 * the provider put to sleep sends no last heartbeat, so `last_seen_at` alone
 * reads it online for minutes after it went to rest.
 */
async function cloudComputerTruth(env: Env, userId: string): Promise<Map<string, CloudTruthRow>> {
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
    ...(resting ? { online: false, sleepState: "asleep" as const, sleepStateAt: row.status_changed_at } : {}),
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
    "Server-Timing, X-ADE-Correlation-ID",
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
  if (route.kind === "wipe-receipt") return await handleWipeReceipt(request, env.DB, route.machineKey, Date.now());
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
    const allowedMethod = route?.kind === "list"
      ? "GET"
      : route?.kind === "machine"
        ? request.headers.get("access-control-request-method")?.toUpperCase() === "PATCH"
          ? "PATCH"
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
    )) {
      return finish(text("headers not allowed", 403));
    }
    return finish(new Response(null, {
      status: 204,
      headers: {
        "access-control-allow-origin": corsOrigin,
        "access-control-allow-headers": allowsJsonBody
          ? "authorization, content-type, x-ade-correlation-id"
          : "authorization, x-ade-correlation-id",
        "access-control-expose-headers": "X-ADE-Correlation-ID",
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
