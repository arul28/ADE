import type {
  AdeAccountForgottenMachine,
  AdeAccountMachine,
  AdeAccountMachineWipe,
  AdeAccountMachineEndpoint,
  AdeAccountMachinesResult,
  AdeAccountRemovedMachine,
  AdeInstallChannel,
  MachineUpdateAnnouncementState,
} from "./types/account";
import { MAX_ADE_HOME_DISPLAY_CHARS } from "./types/account";
import type { SyncHelloOkPayload } from "./types/sync";
import { fromMachinePowerRecord } from "./types/power";
import type { MachinePower, MachineSleepState } from "./types/power";
import type { MachineInventorySummary } from "./types/machineInventory";
import { isTailnetHostname } from "./tailnet";
import { displayLegacyDefaultName } from "./legacyDefaultNames";
import { appPackageChannelDisplayName, packageChannelNameSuffix } from "./packageChannel";
import { BRAND } from "./brand";

const DEFAULT_TIMEOUT_MS = 8_000;
const MAX_MACHINES = 500;
const MAX_ENDPOINTS_PER_MACHINE = 16;
const MAX_ID_CHARS = 512;
const MAX_LABEL_CHARS = 256;
export const MAX_ACCOUNT_DIRECTORY_RESPONSE_BYTES = 2 * 1024 * 1024;
export const MAX_ACCOUNT_DIRECTORY_ERROR_BYTES = 512;

export const DEFAULT_ADE_TUNNEL_RELAY_URL =
  "https://ade-tunnel-relay.arulsharma1028.workers.dev";
export const DEFAULT_ADE_CLERK_ISSUER = "https://clerk.ade-app.dev";
export const DEFAULT_ADE_CLERK_JWKS_URL =
  `${DEFAULT_ADE_CLERK_ISSUER}/.well-known/jwks.json`;
export const DEFAULT_ADE_CLERK_OAUTH_CLIENT_ID = "Az7TbviBocyXjZk1";
export const DEFAULT_ADE_ACCOUNT_DIRECTORY_URL =
  "https://ade-account-directory-production.arulsharma1028.workers.dev";
export const DEVELOPMENT_ADE_CLERK_ISSUER =
  "https://coherent-foxhound-62.clerk.accounts.dev";
export const DEVELOPMENT_ADE_CLERK_OAUTH_CLIENT_ID = "d6pUGxQXTqIMYl5w";
export const DEVELOPMENT_ADE_ACCOUNT_DIRECTORY_URL =
  "https://ade-account-directory.arulsharma1028.workers.dev";
const DEVELOPMENT_ADE_ACCOUNT_DIRECTORY_HOST = new URL(
  DEVELOPMENT_ADE_ACCOUNT_DIRECTORY_URL,
).hostname.replace(/\.$/, "").toLowerCase();

const DEVELOPMENT_CLERK_IGNORED_WARNING =
  "[account] Ignoring development Clerk configuration in a packaged build; using ADE production. Set ADE_ALLOW_DEVELOPMENT_CLERK=1 to override.";
let warnedDevClerkIgnored = false;

export function isPackagedRuntime(env: NodeJS.ProcessEnv): boolean {
  return env.ADE_RUNTIME_PACKAGED === "1";
}

export function developmentClerkOverrideAllowed(env: NodeJS.ProcessEnv): boolean {
  return env.ADE_ALLOW_DEVELOPMENT_CLERK === "1";
}

export function shouldIgnoreDevelopmentClerkConfiguration(
  env: NodeJS.ProcessEnv,
): boolean {
  return isPackagedRuntime(env) && !developmentClerkOverrideAllowed(env);
}

export function warnDevelopmentClerkIgnored(): void {
  if (warnedDevClerkIgnored) return;
  warnedDevClerkIgnored = true;
  console.warn(DEVELOPMENT_CLERK_IGNORED_WARNING);
}

export function isClerkDevelopmentOAuthClientId(
  clientId: string | null | undefined,
): boolean {
  return clientId?.trim() === DEVELOPMENT_ADE_CLERK_OAUTH_CLIENT_ID;
}

export function isClerkDevelopmentIssuer(
  issuer: string | null | undefined,
): boolean {
  const trimmed = issuer?.trim();
  if (!trimmed) return false;
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return false;
  }
  url.hostname = url.hostname.replace(/\.$/, "");
  const normalizedIssuer = `${url.origin}${url.pathname.replace(/\/+$/, "")}`;
  return url.hostname.toLowerCase().endsWith(".clerk.accounts.dev")
    || normalizedIssuer === DEVELOPMENT_ADE_CLERK_ISSUER;
}

export function isDevelopmentAccountDirectoryUrl(
  url: string | null | undefined,
): boolean {
  const trustedUrl = parseTrustedAccountDirectoryBaseUrl(url);
  if (!trustedUrl) return false;
  const parsed = new URL(trustedUrl);
  const normalizedHost = parsed.hostname.replace(/\.$/, "").toLowerCase();
  return normalizedHost === DEVELOPMENT_ADE_ACCOUNT_DIRECTORY_HOST;
}

export function shouldIgnoreDevelopmentAccountDirectoryUrl(
  url: string | null | undefined,
  env: NodeJS.ProcessEnv,
): boolean {
  return shouldIgnoreDevelopmentClerkConfiguration(env)
    && isDevelopmentAccountDirectoryUrl(url);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function boundedString(value: unknown, maxChars: number): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed && trimmed.length <= maxChars ? trimmed : null;
}

function optionalBoundedString(value: unknown, maxChars: number): string | null {
  return value == null ? null : boundedString(value, maxChars);
}

function isLoopbackHost(hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$/g, "").toLowerCase();
  return host === "localhost" || host === "127.0.0.1" || host === "::1";
}

/**
 * Trust boundary for account bearer requests. Credential-bearing HTTP calls
 * may target only an explicit HTTPS base URL (or loopback HTTP in local dev),
 * never a relative URL, URL with embedded credentials, query, or fragment.
 */
export function parseTrustedAccountDirectoryBaseUrl(
  raw: string | null | undefined,
): string | null {
  const trimmed = raw?.trim();
  if (!trimmed) return null;
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return null;
  }
  if (
    url.protocol !== "https:"
    && !(url.protocol === "http:" && isLoopbackHost(url.hostname))
  ) {
    return null;
  }
  if (url.username || url.password || url.search || url.hash) return null;
  const pathname = url.pathname.replace(/\/+$/, "");
  return `${url.origin}${pathname}`;
}

/**
 * Resolve an optional machine-owner override while keeping ADE's hosted
 * directory as the zero-config default. Blank values mean "not overridden";
 * a non-blank invalid value still fails closed instead of silently redirecting
 * the account bearer elsewhere.
 */
export function resolveTrustedAccountDirectoryBaseUrl(
  raw: string | null | undefined,
): string | null {
  return parseTrustedAccountDirectoryBaseUrl(
    raw?.trim() || DEFAULT_ADE_ACCOUNT_DIRECTORY_URL,
  );
}

/**
 * Development tokens are accepted only by ADE's isolated development Worker;
 * every other issuer uses the production directory. The project may select an
 * issuer, but it can never select an arbitrary bearer destination through this
 * mapping.
 */
export function officialAccountDirectoryUrlForIssuer(
  rawIssuer: string | null | undefined,
): string {
  return parseTrustedAccountDirectoryBaseUrl(rawIssuer) === DEVELOPMENT_ADE_CLERK_ISSUER
    ? DEVELOPMENT_ADE_ACCOUNT_DIRECTORY_URL
    : DEFAULT_ADE_ACCOUNT_DIRECTORY_URL;
}

function parseEndpoint(value: unknown): AdeAccountMachineEndpoint | null {
  if (!isRecord(value)) return null;
  const kind = value.kind;
  if (kind !== "lan" && kind !== "tailnet" && kind !== "relay") return null;
  const url = optionalBoundedString(value.url, 2_048);
  const host = optionalBoundedString(value.host, MAX_LABEL_CHARS);
  const port = value.port == null
    ? undefined
    : typeof value.port === "number"
      && Number.isInteger(value.port)
      && value.port >= 1
      && value.port <= 65_535
      ? value.port
      : null;
  if ((!url && !host) || port === null) return null;
  return {
    kind,
    ...(url ? { url } : {}),
    ...(host ? { host } : {}),
    ...(port !== undefined ? { port } : {}),
  };
}

export function parseAccountMachine(value: unknown): AdeAccountMachine | null {
  if (!isRecord(value)) return null;
  const machineKey = boundedString(value.machineKey, MAX_ID_CHARS);
  if (!machineKey) return null;
  const endpoints = Array.isArray(value.reachableEndpoints)
    ? value.reachableEndpoints
        .slice(0, MAX_ENDPOINTS_PER_MACHINE)
        .map(parseEndpoint)
        .filter((entry): entry is AdeAccountMachineEndpoint => entry != null)
    : [];
  const lastSeenAt = typeof value.lastSeenAt === "number"
    && Number.isFinite(value.lastSeenAt)
    && value.lastSeenAt >= 0
    && value.lastSeenAt <= 8_640_000_000_000_000
    ? value.lastSeenAt
    : null;
  const customName = optionalBoundedString(value.customName, MAX_LABEL_CHARS);
  const reportedName = optionalBoundedString(value.name, MAX_LABEL_CHARS);
  return {
    machineKey,
    deviceId: optionalBoundedString(value.deviceId, MAX_ID_CHARS),
    name: reportedName,
    customName,
    platform: optionalBoundedString(value.platform, MAX_LABEL_CHARS),
    deviceType: optionalBoundedString(value.deviceType, MAX_LABEL_CHARS),
    // A present host signing key must never collapse to "absent" — that would
    // silently downgrade adoption to the plaintext relay path. Preserve any
    // present string (even blank) verbatim so a malformed key fails closed at
    // verification, matching the iOS client; only a truly missing field is null.
    pubkey: typeof value.pubkey === "string" ? value.pubkey.slice(0, 128) : null,
    reachableEndpoints: endpoints,
    lastSeenAt,
    online: value.online === true,
    ...parseMachineInstall(value),
    ...parseMachineInventory(value),
    ...parseMachinePower(value),
    ...parseMachineUpdate(value),
  };
}

const MAX_UPDATE_TARGET_VERSION_CHARS = 64;

/**
 * An update the machine is installing. Only `"installing"` counts (a download
 * never stops a machine); any other value, from an older or newer directory,
 * reads as none. Dropped, not nulled, when absent, like power.
 */
function parseMachineUpdate(value: Record<string, unknown>): {
  updateState?: MachineUpdateAnnouncementState;
  updateTargetVersion?: string;
  updateStateAt?: number;
} {
  if (value.updateState !== "installing") return {};
  const updateTargetVersion = boundedString(value.updateTargetVersion, MAX_UPDATE_TARGET_VERSION_CHARS);
  const updateStateAt = typeof value.updateStateAt === "number"
    && Number.isFinite(value.updateStateAt)
    && value.updateStateAt > 0
    && value.updateStateAt <= 8_640_000_000_000_000
    ? value.updateStateAt
    : null;
  return {
    updateState: "installing",
    ...(updateTargetVersion ? { updateTargetVersion } : {}),
    ...(updateStateAt === null ? {} : { updateStateAt }),
  };
}

/** Dropped, not nulled, when absent, so an older directory's rows are unchanged. */
function parseMachineInstall(value: Record<string, unknown>): {
  channel?: AdeInstallChannel;
  adeHome?: string;
} {
  // "beta" was a local package channel before Beta became an update track;
  // such a row reads as no channel.
  const channel = value.channel === "stable" || value.channel === "alpha"
    ? value.channel
    : null;
  const adeHome = optionalBoundedString(value.adeHome, MAX_ADE_HOME_DISPLAY_CHARS);
  return {
    ...(channel ? { channel } : {}),
    ...(adeHome ? { adeHome } : {}),
  };
}

function parseMachineInventory(value: Record<string, unknown>): {
  inventory?: MachineInventorySummary;
} {
  if (!isRecord(value.inventory)) return {};
  const providers = Array.isArray(value.inventory.providers)
    ? value.inventory.providers.slice(0, 16).flatMap((entry) => {
      if (!isRecord(entry)) return [];
      const provider = boundedString(entry.provider, MAX_LABEL_CHARS);
      const accounts = typeof entry.accounts === "number" && Number.isFinite(entry.accounts)
        ? Math.max(0, Math.floor(entry.accounts))
        : null;
      const models = typeof entry.models === "number" && Number.isFinite(entry.models)
        ? Math.max(0, Math.floor(entry.models))
        : null;
      return provider && accounts !== null && models !== null
        ? [{ provider, accounts, models }]
        : [];
    })
    : [];
  const presets = typeof value.inventory.presets === "number"
    && Number.isFinite(value.inventory.presets)
    ? Math.max(0, Math.floor(value.inventory.presets))
    : null;
  return presets === null ? {} : { inventory: { providers, presets } };
}

/**
 * Power and sleep, as the directory publishes them.
 *
 * Every field degrades independently: a host too old to report power omits all
 * of them, and the Worker nulls a malformed value rather than dropping the
 * machine. Absent stays absent — a machine with no reading must not render as
 * a machine at 0%.
 */
function parseMachinePower(value: Record<string, unknown>): {
  power?: MachinePower | null;
  sleepState?: MachineSleepState | null;
  sleepStateAt?: number | null;
} {
  const raw = isRecord(value.power) ? value.power : null;
  const power = raw
    ? fromMachinePowerRecord({
        batteryPercent: typeof raw.batteryPercent === "number" ? raw.batteryPercent : null,
        charging: typeof raw.charging === "boolean" ? raw.charging : null,
        onExternalPower: typeof raw.onExternalPower === "boolean" ? raw.onExternalPower : null,
      })
    : null;
  const sleepState = value.sleepState === "asleep" || value.sleepState === "awake"
    ? value.sleepState
    : null;
  const sleepStateAt = typeof value.sleepStateAt === "number"
    && Number.isFinite(value.sleepStateAt)
    && value.sleepStateAt >= 0
    && value.sleepStateAt <= 8_640_000_000_000_000
    ? value.sleepStateAt
    : null;
  return {
    ...(power ? { power } : {}),
    ...(sleepState ? { sleepState } : {}),
    ...(sleepStateAt === null ? {} : { sleepStateAt }),
  };
}

/**
 * The name a machine shows: the person's custom name as typed, else the
 * reported name, with an old default ("ADE Cloud computer", "ADE CLI on
 * <host>") read as DAEX. Lookups by name also try the raw stored name.
 */
export function accountMachineDisplayName(machine: AdeAccountMachine): string | null {
  return machine.customName?.trim() || displayLegacyDefaultName(machine.name?.trim()) || null;
}

/**
 * Which ADE install a row is, as "ADE Alpha" — or the ADE home when the install
 * has no channel (a custom home). Null when the directory did not say.
 */
export function accountMachineInstallLabel(machine: AdeAccountMachine): string | null {
  if (machine.channel) return appPackageChannelDisplayName(machine.channel);
  return machine.adeHome?.trim() || null;
}

/**
 * The name a machine row shows: the display name plus the install, as
 * "MacBook Pro · ADE Alpha". Two installs on one Mac share a hostname, and
 * a person removing "the duplicate" must be able to see which one it is.
 *
 * Hosts already fold " · Alpha" into the name they publish. That suffix is
 * dropped when the install label replaces it, so the row never reads
 * "MacBook Pro · Alpha · ADE Alpha". A person's custom name is kept as typed.
 * Rename fields keep using `accountMachineDisplayName`.
 */
export function accountMachineRowLabel(machine: AdeAccountMachine): string | null {
  const install = accountMachineInstallLabel(machine);
  if (!install) return accountMachineDisplayName(machine);
  const base = accountMachineRowName(machine);
  return base ? `${base} · ${install}` : install;
}

/**
 * The name part of a row label: the display name without the channel suffix
 * the host folded into it, for a row that names the install separately.
 */
export function accountMachineRowName(machine: AdeAccountMachine): string | null {
  const custom = machine.customName?.trim();
  if (custom) return custom;
  const reported = displayLegacyDefaultName(machine.name?.trim());
  const suffix = machine.channel ? packageChannelNameSuffix(machine.channel) : "";
  return (reported && suffix && reported.endsWith(suffix) ? reported.slice(0, -suffix.length) : reported) || null;
}

/** A Remove warns when the machine reported in within this window. */
export const ACCOUNT_MACHINE_RECENT_ACTIVITY_MS = 5 * 60_000;

/**
 * The header every DAEX brain, desktop and CLI request to the account server
 * and the push relay carries with this computer's machine key. A computer
 * removed from the account gets `403 machine_signed_out` on any route that
 * names it here. The name keeps the ADE code name, like `X-ADE-Correlation-ID`.
 */
export const ACCOUNT_MACHINE_KEY_HEADER = "X-ADE-Machine-Key";

/** The account server's answer when a live DAEX Cloud computer is removed or forgotten. */
export const ACCOUNT_MACHINE_CLOUD_COMPUTER_CODE = "cloud_computer";

/**
 * The warning a Remove confirmation adds for a machine that is probably in use
 * right now, or null. Removing it signs it out, so removing a live one by
 * mistake cuts off whoever is at it.
 */
export function accountMachineRecentActivityWarning(
  machine: AdeAccountMachine,
  nowMs: number = Date.now(),
): string | null {
  const lastSeenAt = machine.lastSeenAt;
  if (lastSeenAt == null || !Number.isFinite(lastSeenAt)) return null;
  const ageMs = Math.max(0, nowMs - lastSeenAt);
  if (ageMs >= ACCOUNT_MACHINE_RECENT_ACTIVITY_MS) return null;
  const minutes = Math.floor(ageMs / 60_000);
  const when = minutes < 1
    ? "less than a minute ago"
    : minutes === 1
      ? "1 minute ago"
      : `${minutes} minutes ago`;
  return `It was active ${when}, so someone may be using it.`;
}

/*
 * "Remove from account" signs a machine out; "Forget" only hides it. The copy
 * for both, shared by the desktop and the hosted web client (iOS mirrors it in
 * `Brand.swift`). Names come from `accountMachineDisplayName` (or the
 * forgotten entry's `name`); a missing name reads "this computer".
 */

/** Menu items for an account machine row. A live DAEX Cloud computer gets only "Delete computer…". */
export const ACCOUNT_MACHINE_MENU_LABELS = Object.freeze({
  remove: "Remove from account…",
  forget: "Forget…",
  removeThisComputer: "Sign out and remove…",
  deleteCloudComputer: "Delete computer…",
});

const nameOrThisComputer = (name: string | null | undefined): string => name?.trim() || "this computer";
const capitalized = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);

export function accountMachineRemoveConfirmTitle(name: string | null | undefined): string {
  return `Remove ${nameOrThisComputer(name)} from your ${BRAND.NAME} account?`;
}

/**
 * The body of every Remove confirmation for another machine (desktop sheet
 * and web confirm): one short line saying what happens.
 */
export function accountMachineRemovalConfirmBody(
  machine: AdeAccountMachine,
  _nowMs: number = Date.now(),
): string {
  const name = nameOrThisComputer(accountMachineDisplayName(machine));
  return `Removes ${name} from your ${BRAND.NAME} account on every device, signs it out, and clears your account data there — your repos and local logins stay.`;
}

export const ACCOUNT_MACHINE_REMOVE_CONFIRM_LABEL = "Remove and sign out";

/** "Sign out and remove…" on this computer. */
export const THIS_COMPUTER_REMOVE_CONFIRM = Object.freeze({
  title: `Sign out of ${BRAND.NAME} on this computer?`,
  body: `Signs this computer out of ${BRAND.NAME}, removes it from your devices, and clears your account data here — your repos and local logins stay.`,
  confirmLabel: "Sign out and remove",
});

/** Confirmation copy for removing a hand-added / locally paired server not on the account. */
export function localMachineRemoveConfirmTitle(name: string | null | undefined): string {
  return `Remove ${nameOrThisComputer(name)}?`;
}

export function localMachineRemoveConfirmBody(name: string | null | undefined): string {
  return `Removes ${nameOrThisComputer(name)} from your list of computers here — nothing on that server is deleted.`;
}

/** The bytes a machine signs for `POST /account/machines/:key/removal-status`. */
export function machineRemovalStatusMessage(machineKey: string, userId: string, timestamp: number): string {
  return `daex-machine-removal-status-v1\n${machineKey}\n${userId}\n${timestamp}`;
}

export function accountMachineForgetConfirmTitle(name: string | null | undefined): string {
  return `Forget ${nameOrThisComputer(name)}?`;
}

export function accountMachineForgetConfirmBody(name: string | null | undefined): string {
  const subject = capitalized(nameOrThisComputer(name));
  return `${subject} leaves your machine list on every device. It stays signed in to ${BRAND.NAME}. To see it again, choose Show again under Forgotten computers, or reconnect it from that computer.`;
}

/** Not danger red: Forget hides, it does not sign anything out. */
export const ACCOUNT_MACHINE_FORGET_CONFIRM_LABEL = "Forget";

export function accountMachineRemovedToast(name: string | null | undefined): string {
  return `Removed ${nameOrThisComputer(name)} and signed it out`;
}

export function accountMachineForgottenToast(name: string | null | undefined): string {
  return `Forgot ${nameOrThisComputer(name)}. It's still signed in.`;
}

export function accountMachineShownAgainToast(name: string | null | undefined): string {
  return `${capitalized(nameOrThisComputer(name))} is back in your list`;
}

/** The disclosure that lists forgotten machines. */
export function forgottenAccountMachinesHeading(count: number): string {
  return `Forgotten computers (${count})`;
}

export const ACCOUNT_MACHINE_SHOW_AGAIN_LABEL = "Show again";

/** 409 `cloud_computer` from Remove or Forget. */
export const ACCOUNT_MACHINE_CLOUD_COMPUTER_ERROR =
  `This is a ${BRAND.CLOUD_NAME} computer. Delete it to remove it from your account.`;

/**
 * On the removed computer (banner, This computer card), after it signed
 * itself out. `date` is already formatted for the reader ("November 30").
 */
export function removedFromAccountNotice(date: string | null): string {
  return date
    ? `${BRAND.NAME} signed this computer out because it was removed from your account on ${date}. Sign in to use it again.`
    : `${BRAND.NAME} signed this computer out because it was removed from your account. Sign in to use it again.`;
}

export const REMOVED_FROM_ACCOUNT_ACTION_LABEL = "Sign in";

/** The CLI's line on a removed computer. `day` is `YYYY-MM-DD`. */
export function removedFromAccountCliNotice(day: string | null): string {
  return `This computer was removed from your ${BRAND.NAME} account${day ? ` on ${day}` : ""} and signed out. Run \`${BRAND.CLI} login\`.`;
}

/** On a forgotten computer (This computer card). `date` is formatted for the reader. */
export function forgottenThisComputerNotice(date: string | null): string {
  return `This computer is hidden from your machine list${date ? ` (forgotten on ${date})` : ""}. It's still signed in.`;
}

export const SHOW_IN_MY_MACHINES_LABEL = "Show in my machines";

/** Most forgotten machines a list answer may carry (the server sends up to 100). */
const MAX_FORGOTTEN_MACHINES = 100;

/** The list answer's `forgotten`, newest first; [] from a server that has none. */
export function parseForgottenAccountMachines(payload: unknown): AdeAccountForgottenMachine[] {
  if (!isRecord(payload) || !Array.isArray(payload.forgotten)) return [];
  const forgotten: AdeAccountForgottenMachine[] = [];
  const seen = new Set<string>();
  for (const raw of payload.forgotten.slice(0, MAX_FORGOTTEN_MACHINES)) {
    if (!isRecord(raw)) continue;
    const machineKey = boundedString(raw.machineKey, MAX_ID_CHARS);
    const forgottenAt = typeof raw.forgottenAt === "number" && Number.isFinite(raw.forgottenAt) ? raw.forgottenAt : null;
    if (!machineKey || forgottenAt === null || seen.has(machineKey)) continue;
    seen.add(machineKey);
    forgotten.push({ machineKey, deviceId: boundedString(raw.deviceId, MAX_ID_CHARS), name: boundedString(raw.name, MAX_LABEL_CHARS), forgottenAt });
  }
  return forgotten;
}

/**
 * Parse `GET /account/machines`'s `removed` list (`revoked_machines.sign_out = 1`).
 * Tolerant like `parseForgottenAccountMachines`: a server that predates it
 * returns `[]` and malformed entries are skipped.
 */
export function parseRemovedAccountMachines(payload: unknown): AdeAccountRemovedMachine[] {
  if (!isRecord(payload) || !Array.isArray(payload.removed)) return [];
  const removed: AdeAccountRemovedMachine[] = [];
  const seen = new Set<string>();
  for (const raw of payload.removed.slice(0, MAX_FORGOTTEN_MACHINES)) {
    if (!isRecord(raw)) continue;
    const machineKey = boundedString(raw.machineKey, MAX_ID_CHARS);
    const revokedAt = typeof raw.revokedAt === "number" && Number.isFinite(raw.revokedAt) ? raw.revokedAt : null;
    if (!machineKey || revokedAt === null || seen.has(machineKey)) continue;
    seen.add(machineKey);
    removed.push({ machineKey, deviceId: boundedString(raw.deviceId, MAX_ID_CHARS), revokedAt });
  }
  return removed;
}

export function parseAccountMachinesPayload(payload: unknown): AdeAccountMachine[] {
  if (!isRecord(payload) || !Array.isArray(payload.machines)) return [];
  const machines: AdeAccountMachine[] = [];
  const seen = new Set<string>();
  for (const raw of payload.machines.slice(0, MAX_MACHINES)) {
    const machine = parseAccountMachine(raw);
    if (!machine || seen.has(machine.machineKey)) continue;
    seen.add(machine.machineKey);
    machines.push(machine);
  }
  return machines;
}

/** One wipe status from the directory, or null when it is not one. */
export function parseAccountMachineWipe(raw: unknown): AdeAccountMachineWipe | null {
  if (!isRecord(raw)) return null;
  const machineKey = typeof raw.machineKey === "string" ? raw.machineKey.trim() : "";
  const requestedAt = typeof raw.requestedAt === "number" && Number.isFinite(raw.requestedAt) ? raw.requestedAt : null;
  const state = raw.state === "pending" || raw.state === "delivered" || raw.state === "wiped" ? raw.state : null;
  if (!machineKey || requestedAt == null || !state) return null;
  const time = (value: unknown) => typeof value === "number" && Number.isFinite(value) ? value : null;
  const text = (value: unknown) => typeof value === "string" && value.trim() ? value.trim() : null;
  return {
    machineKey,
    deviceId: text(raw.deviceId),
    name: text(raw.name),
    requestedAt,
    deliveredAt: time(raw.deliveredAt),
    confirmedAt: time(raw.confirmedAt),
    state,
    gaps: Array.isArray(raw.gaps)
      ? raw.gaps.filter((gap): gap is string => typeof gap === "string" && /^[a-z][a-z_]{0,39}$/.test(gap)).slice(0, 20)
      : [],
  };
}

/** The `wipes` list beside `machines`; empty from a directory that predates it. */
export function parseAccountMachineWipesPayload(payload: unknown): AdeAccountMachineWipe[] {
  if (!isRecord(payload) || !Array.isArray(payload.wipes)) return [];
  return payload.wipes.slice(0, 50).flatMap((raw) => {
    const wipe = parseAccountMachineWipe(raw);
    return wipe ? [wipe] : [];
  });
}

/** Return the normalized host identity advertised by an account endpoint. */
export function accountMachineEndpointHost(
  endpoint: AdeAccountMachineEndpoint,
): string | null {
  const host = endpoint.host?.trim();
  if (host) return host.replace(/^\[|\]$/g, "").replace(/\.$/, "") || null;
  const raw = endpoint.url?.trim();
  if (!raw) return null;
  try {
    return new URL(raw).hostname.replace(/^\[|\]$/g, "").replace(/\.$/, "") || null;
  } catch {
    return /^[^/\s]+$/.test(raw)
      ? raw.replace(/^\[|\]$/g, "").replace(/\.$/, "") || null
      : null;
  }
}

function parseTrustedAccountRelayBaseUrl(raw: string): string | null {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return null;
  }
  if (url.protocol === "https:") url.protocol = "wss:";
  if (url.protocol !== "wss:") return null;
  if (url.username || url.password || url.search || url.hash) return null;
  const pathname = url.pathname.replace(/\/+$/, "");
  return `${url.origin}${pathname}`;
}

export function trustedAccountRelayBaseUrls(
  configured: readonly string[] = [],
): string[] {
  const values = [DEFAULT_ADE_TUNNEL_RELAY_URL, ...configured];
  return [...new Set(values.flatMap((raw) => {
    const parsed = parseTrustedAccountRelayBaseUrl(raw);
    return parsed ? [parsed] : [];
  }))];
}

export async function readBoundedAccountDirectoryJson(response: Response): Promise<unknown> {
  const declaredLength = Number(response.headers.get("content-length"));
  if (Number.isFinite(declaredLength) && declaredLength > MAX_ACCOUNT_DIRECTORY_RESPONSE_BYTES) {
    throw new Error("Machine directory response exceeded the size limit.");
  }
  if (!response.body) throw new Error("Machine directory response was empty.");

  const reader = response.body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let bytes = 0;
  let text = "";
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > MAX_ACCOUNT_DIRECTORY_RESPONSE_BYTES) {
        await reader.cancel();
        throw new Error("Machine directory response exceeded the size limit.");
      }
      text += decoder.decode(value, { stream: true });
    }
    text += decoder.decode();
  } finally {
    reader.releaseLock();
  }
  return JSON.parse(text) as unknown;
}

function shortHttpReason(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const normalized = value
    .replace(/[\u0000-\u001f\u007f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return normalized && normalized.length <= MAX_LABEL_CHARS ? normalized : null;
}

/**
 * Consume only a tiny error response. Directory failures are surfaced to users
 * and health diagnostics, so never use Response.text() on an untrusted body.
 */
export async function readAccountDirectoryHttpReason(response: Response): Promise<string | null> {
  const declaredLength = Number(response.headers.get("content-length"));
  if (Number.isFinite(declaredLength) && declaredLength > MAX_ACCOUNT_DIRECTORY_ERROR_BYTES) {
    await response.body?.cancel().catch(() => {});
    return null;
  }
  if (!response.body) return null;

  const reader = response.body.getReader();
  const bytes: number[] = [];
  let oversized = false;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (bytes.length + value.byteLength > MAX_ACCOUNT_DIRECTORY_ERROR_BYTES) {
        oversized = true;
        await reader.cancel();
        break;
      }
      bytes.push(...value);
    }
  } finally {
    reader.releaseLock();
  }
  if (oversized || bytes.length === 0) return null;

  const text = new TextDecoder("utf-8").decode(Uint8Array.from(bytes)).trim();
  if (!text) return null;
  try {
    const payload = JSON.parse(text) as unknown;
    if (isRecord(payload)) {
      return shortHttpReason(payload.error) ?? shortHttpReason(payload.message);
    }
  } catch {
    // Plain-text 403 responses are also useful if they stay within the bound.
  }
  return shortHttpReason(text);
}

export function createAccountDirectoryCorrelationId(): string {
  if (typeof globalThis.crypto?.randomUUID === "function") {
    return globalThis.crypto.randomUUID();
  }
  const bytes = new Uint8Array(16);
  globalThis.crypto?.getRandomValues?.(bytes);
  if (bytes.every((value) => value === 0)) {
    const seed = `${Date.now()}-${Math.random()}`;
    for (let index = 0; index < bytes.length; index += 1) {
      bytes[index] = seed.charCodeAt(index % seed.length) & 0xff;
    }
  }
  bytes[6] = (bytes[6]! & 0x0f) | 0x40;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = Array.from(bytes, (value) => value.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

const ACCOUNT_DIRECTORY_ETAG_CACHE_MAX = 32;
const accountMachinesEtagCache = new Map<string, { etag: string; value: AdeAccountMachinesResult }>();

function jwtSubjectScope(token: string): string | null {
  const parts = token.split(".");
  if (parts.length < 2 || !parts[1]) return null;
  try {
    const b64 = parts[1].replace(/-/g, "+").replace(/_/g, "/");
    const padded = b64 + "=".repeat((4 - (b64.length % 4)) % 4);
    const decoded = typeof atob === "function"
      ? atob(padded)
      : Buffer.from(padded, "base64").toString("utf8");
    const parsed = JSON.parse(decoded) as { sub?: unknown };
    return typeof parsed.sub === "string" && parsed.sub.trim() ? parsed.sub.trim() : null;
  } catch {
    return null;
  }
}

/** Drop cached conditional `/account/machines` responses (call on sign-out or account switch). */
export function clearAccountDirectoryEtagCache(): void {
  accountMachinesEtagCache.clear();
}

/** Parse a verified `/account/machines` (or `/cloud/bootstrap.machines`) payload into a result. */
export function parseAccountMachinesResultPayload(payload: unknown): AdeAccountMachinesResult {
  const wipes = parseAccountMachineWipesPayload(payload);
  const removed = parseRemovedAccountMachines(payload);
  return {
    state: "ok",
    machines: parseAccountMachinesPayload(payload),
    forgotten: parseForgottenAccountMachines(payload),
    ...(removed.length > 0 ? { removed } : {}),
    message: null,
    ...(wipes.length > 0 ? { wipes } : {}),
  };
}

function cloneMachinesResult(result: AdeAccountMachinesResult): AdeAccountMachinesResult {
  return {
    ...result,
    machines: [...result.machines],
    ...(result.forgotten ? { forgotten: [...result.forgotten] } : {}),
    ...(result.removed ? { removed: [...result.removed] } : {}),
    ...(result.wipes ? { wipes: [...result.wipes] } : {}),
  };
}

export async function fetchAccountMachines(args: {
  baseUrl: string | null | undefined;
  accessToken: string;
  refreshAccessToken?: () => Promise<string | null>;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  signal?: AbortSignal;
  /**
   * This computer's machine key, sent as `X-ADE-Machine-Key` by DAEX
   * computers (never by a browser). A computer removed from the account is
   * then answered `403 machine_signed_out`, which `onMachineSignedOut` hears.
   */
  machineKey?: string | null;
  onMachineSignedOut?: (input: { revokedAt: string | null }) => void;
}): Promise<AdeAccountMachinesResult> {
  const baseUrl = parseTrustedAccountDirectoryBaseUrl(args.baseUrl);
  if (!baseUrl) {
    return {
      state: "not_configured",
      machines: [],
      message: "Machine directory isn't configured — set a trusted https directory URL on this machine.",
    };
  }
  const token = args.accessToken.trim();
  if (!token) return { state: "signed_out", machines: [], message: null };
  const correlationId = createAccountDirectoryCorrelationId();
  const machinesUrl = `${baseUrl}/account/machines`;

  const controller = new AbortController();
  const onAbort = () => controller.abort(args.signal?.reason);
  if (args.signal?.aborted) onAbort();
  else args.signal?.addEventListener("abort", onAbort, { once: true });
  const timeoutMs = Math.max(250, Math.floor(args.timeoutMs ?? DEFAULT_TIMEOUT_MS));
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  try {
    const requestMachines = (accessToken: string): {
      promise: Promise<Response>;
      conditionalKey: string | null;
      conditionalCached: { etag: string; value: AdeAccountMachinesResult } | undefined;
    } => {
      const subject = jwtSubjectScope(accessToken);
      const conditionalKey = subject ? `${subject}\0${machinesUrl}` : null;
      // Capture cached entry before awaiting network so mid-flight LRU eviction
      // cannot turn a 304 Not Modified response into an error.
      const conditionalCached = conditionalKey ? accountMachinesEtagCache.get(conditionalKey) : undefined;
      const promise = (args.fetchImpl ?? fetch)(machinesUrl, {
        method: "GET",
        headers: {
          accept: "application/json",
          authorization: `Bearer ${accessToken}`,
          "x-ade-correlation-id": correlationId,
          ...(conditionalCached ? { "if-none-match": conditionalCached.etag } : {}),
          ...(args.machineKey?.trim() ? { [ACCOUNT_MACHINE_KEY_HEADER]: args.machineKey.trim() } : {}),
        },
        credentials: "omit",
        referrerPolicy: "no-referrer",
        cache: "no-store",
        redirect: "error",
        signal: controller.signal,
      });
      return { promise, conditionalKey, conditionalCached };
    };
    let attempt = requestMachines(token);
    let response = await attempt.promise;
    if (response.status === 401 && args.refreshAccessToken) {
      await response.body?.cancel().catch(() => {});
      let refreshedToken: string | null = null;
      try {
        refreshedToken = (await args.refreshAccessToken())?.trim() || null;
      } catch {
        // Preserve the original 401 classification. The auth service owns any
        // definitive session invalidation performed by the forced refresh.
      }
      if (refreshedToken) {
        attempt = requestMachines(refreshedToken);
        response = await attempt.promise;
      }
    }
    if (response.status === 304 && attempt.conditionalKey && attempt.conditionalCached) {
      await response.body?.cancel().catch(() => {});
      accountMachinesEtagCache.delete(attempt.conditionalKey);
      accountMachinesEtagCache.set(attempt.conditionalKey, attempt.conditionalCached);
      if (accountMachinesEtagCache.size > ACCOUNT_DIRECTORY_ETAG_CACHE_MAX) {
        const oldest = accountMachinesEtagCache.keys().next().value;
        if (oldest !== undefined) accountMachinesEtagCache.delete(oldest);
      }
      return cloneMachinesResult(attempt.conditionalCached.value);
    }
    if (response.status === 403 && args.onMachineSignedOut) {
      const body: unknown = await response.clone().json().catch(() => null);
      if (body && typeof body === "object" && (body as Record<string, unknown>).code === "machine_signed_out") {
        const revokedAt = (body as Record<string, unknown>).revokedAt;
        args.onMachineSignedOut({
          revokedAt: typeof revokedAt === "number" && Number.isFinite(revokedAt)
            ? new Date(revokedAt).toISOString()
            : typeof revokedAt === "string" ? revokedAt : null,
        });
      }
    }
    if (response.status === 401 || response.status === 403) {
      const reason = await readAccountDirectoryHttpReason(response).catch(() => null);
      return {
        state: "auth_expired",
        machines: [],
        message: reason
          ? `The machine directory rejected your ${BRAND.NAME} account session. Sign in again. Reason: ${reason}`
          : `Your ${BRAND.NAME} account session expired. Sign in again.`,
      };
    }
    if (!response.ok) {
      return {
        state: "unavailable",
        machines: [],
        message: `Machine directory returned ${response.status}.`,
      };
    }
    const payload = await readBoundedAccountDirectoryJson(response);
    const result = parseAccountMachinesResultPayload(payload);
    if (attempt.conditionalKey) {
      const responseEtag = response.headers.get("etag")?.trim();
      if (responseEtag) {
        accountMachinesEtagCache.delete(attempt.conditionalKey);
        accountMachinesEtagCache.set(attempt.conditionalKey, { etag: responseEtag, value: result });
        if (accountMachinesEtagCache.size > ACCOUNT_DIRECTORY_ETAG_CACHE_MAX) {
          const oldest = accountMachinesEtagCache.keys().next().value;
          if (oldest !== undefined) accountMachinesEtagCache.delete(oldest);
        }
      }
    }
    return cloneMachinesResult(result);
  } catch {
    if (args.signal?.aborted) {
      return {
        state: "cancelled",
        machines: [],
        message: "Machine directory request was cancelled.",
      };
    }
    return {
      state: "unavailable",
      machines: [],
      message: timedOut
        ? "Machine directory timed out."
        : "Couldn't reach the machine directory.",
    };
  } finally {
    clearTimeout(timer);
    args.signal?.removeEventListener("abort", onAbort);
  }
}

/**
 * Exact, credential-safe sync endpoints advertised by the verified directory.
 * The account token may only be sent over an allowlisted WSS relay, and the URL
 * must not carry credentials, a query, or a fragment.
 */
export function accountMachineSecureSyncEndpoints(
  machine: AdeAccountMachine,
  relayBaseUrls: readonly string[] = [],
): string[] {
  const allowedRoutes = new Set(trustedAccountRelayBaseUrls(relayBaseUrls).map((baseUrl) =>
    new URL(`${baseUrl}/connect/${encodeURIComponent(machine.machineKey)}`).toString()
  ));
  const endpoints: string[] = [];
  for (const endpoint of machine.reachableEndpoints) {
    if (endpoint.kind !== "relay") continue;
    const raw = endpoint.url?.trim();
    if (!raw) continue;
    let url: URL;
    try {
      url = new URL(raw);
    } catch {
      continue;
    }
    if (url.protocol === "https:") url.protocol = "wss:";
    if (url.protocol !== "wss:") continue;
    if (url.username || url.password || url.search || url.hash) continue;
    const normalized = url.toString();
    if (!allowedRoutes.has(normalized)) continue;
    if (!endpoints.includes(normalized)) endpoints.push(normalized);
  }
  return endpoints;
}

export type AccountPairingCredentials = {
  deviceId: string;
  secret: string;
};

/**
 * Resolve the credential accepted from an account hello without ever mixing a
 * partial host response with a previously stored record. A present but invalid
 * accountPairing is rejected; fallback is allowed only when the host omitted it
 * for an already-adopted device.
 */
export function resolveAccountHelloPairing(args: {
  accountPairing: SyncHelloOkPayload["accountPairing"];
  existingPairing: AccountPairingCredentials | null;
  expectedDeviceId: string;
}): AccountPairingCredentials | null {
  const pairing = args.accountPairing === undefined
    ? args.existingPairing
    : args.accountPairing;
  if (!pairing) return null;
  const deviceId = boundedString(pairing.deviceId, MAX_ID_CHARS);
  const secret = boundedString(pairing.secret, 4_096);
  return deviceId === args.expectedDeviceId.trim() && secret
    ? { deviceId, secret }
    : null;
}

export type AccountMachineConnectionState = "available" | "unreachable" | "offline";

export function accountMachineConnectionState(
  machine: AdeAccountMachine,
  relayBaseUrls: readonly string[] = [],
): AccountMachineConnectionState {
  // Directory presence is a short-lived hint, not proof that the end-to-end
  // relay route is gone. A verified secure endpoint remains worth dialing even
  // when the most recent presence heartbeat has expired.
  if (accountMachineSecureSyncEndpoints(machine, relayBaseUrls).length > 0) {
    return "available";
  }
  return machine.online ? "unreachable" : "offline";
}

function isLanHostname(value: string): boolean {
  const hostname = value.trim().toLowerCase().replace(/^\[|\]$/g, "").replace(/\.$/, "");
  if (!hostname || hostname === "localhost" || hostname === "::1") return false;
  if (hostname.endsWith(".local") || (!hostname.includes(".") && !hostname.includes(":"))) {
    return true;
  }
  const ipv4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(hostname);
  if (ipv4) {
    const octets = ipv4.slice(1).map((part) => Number.parseInt(part, 10));
    if (octets.some((part) => part > 255)) return false;
    return octets[0] === 10
      || (octets[0] === 172 && (octets[1] ?? 0) >= 16 && (octets[1] ?? 0) <= 31)
      || (octets[0] === 192 && octets[1] === 168)
      || (octets[0] === 169 && octets[1] === 254);
  }
  return /^(?:fc|fd)[0-9a-f]{2}:/.test(hostname)
    || /^fe[89ab][0-9a-f]:/.test(hostname);
}

/**
 * Directory-verified routes that may carry either `ade-adopt-v1` sealed
 * account adoption or an already-paired DPoP session. Plain WS is allowed for
 * LAN/tailnet routes because adoption credentials are sealed to the
 * directory-published host key; legacy plaintext account auth still uses only
 * `accountMachineSecureSyncEndpoints`.
 */
export function accountMachinePairedSyncEndpoints(
  machine: AdeAccountMachine,
  relayBaseUrls: readonly string[] = [],
): string[] {
  const trustedRelayEndpoints = new Set(
    accountMachineSecureSyncEndpoints(machine, relayBaseUrls),
  );
  const endpoints: string[] = [];
  const add = (url: URL, kind: AdeAccountMachineEndpoint["kind"]): void => {
    if (url.protocol === "https:") url.protocol = "wss:";
    if (url.protocol === "http:") url.protocol = "ws:";
    if (url.protocol !== "wss:" && url.protocol !== "ws:") return;
    if (url.username || url.password || url.search || url.hash) return;
    const normalized = url.toString();
    if (kind === "relay") {
      if (!trustedRelayEndpoints.has(normalized)) return;
    } else if (kind === "tailnet") {
      if (!isTailnetHostname(url.hostname)) return;
    } else if (!isLanHostname(url.hostname)) {
      return;
    }
    if (!endpoints.includes(normalized)) endpoints.push(normalized);
  };
  for (const endpoint of machine.reachableEndpoints) {
    if (endpoint.url?.trim()) {
      try {
        add(new URL(endpoint.url), endpoint.kind);
      } catch {
        // Ignore malformed directory data.
      }
      continue;
    }
    if (endpoint.kind === "relay" || !endpoint.host?.trim() || !endpoint.port) continue;
    const host = endpoint.host.trim();
    const bracketed = host.includes(":") && !host.startsWith("[") ? `[${host}]` : host;
    try {
      add(new URL(`ws://${bracketed}:${endpoint.port}`), endpoint.kind);
    } catch {
      // Ignore malformed directory data.
    }
  }
  return endpoints;
}

export type AccountMachineAdoptionRoute = {
  endpoint: string;
  kind: "relay" | "tailnet" | "lan";
};

/**
 * Account-adoption routes in failover order. Endpoint validation remains
 * centralized in the secure/paired endpoint helpers above; this helper only
 * classifies their already-validated output.
 */
export function accountMachineAdoptionRoutes(
  machine: AdeAccountMachine,
  relayBaseUrls: readonly string[] = [],
): AccountMachineAdoptionRoute[] {
  const relayEndpoints = accountMachineSecureSyncEndpoints(
    machine,
    relayBaseUrls,
  );
  const relaySet = new Set(relayEndpoints);
  const tailnet: AccountMachineAdoptionRoute[] = [];
  const lan: AccountMachineAdoptionRoute[] = [];

  for (const endpoint of accountMachinePairedSyncEndpoints(machine, relayBaseUrls)) {
    if (relaySet.has(endpoint)) continue;
    const route = {
      endpoint,
      kind: isTailnetHostname(new URL(endpoint).hostname)
        ? "tailnet" as const
        : "lan" as const,
    };
    (route.kind === "tailnet" ? tailnet : lan).push(route);
  }

  return [
    ...lan,
    ...tailnet,
    ...relayEndpoints.map((endpoint) => ({
      endpoint,
      kind: "relay" as const,
    })),
  ];
}

/** The query names more than one machine; the message lists them by key. */
export class AmbiguousAccountMachineError extends Error {
  readonly code = "machine_ambiguous";
}

export function selectAccountMachine(
  machines: AdeAccountMachine[],
  query: string,
  options: { exactOnly?: boolean } = {},
): AdeAccountMachine {
  const needle = query.trim().toLowerCase();
  if (!needle) throw new Error("Machine selection is required.");
  const nameNeedle = exactMachineName(query);
  // One machine, or none; more than one is the caller's to choose between.
  const unique = (hits: AdeAccountMachine[], what: string): AdeAccountMachine | null => {
    if (hits.length > 1) {
      const choices = hits.map(
        (machine) => `${accountMachineDisplayName(machine) ?? "Unnamed machine"} (${machine.machineKey})`,
      );
      throw new AmbiguousAccountMachineError(`Machine ${what} '${query}' is ambiguous. Choose one of: ${choices.join(", ")}.`);
    }
    return hits[0] ?? null;
  };
  const byStableId = unique(machines.filter((machine) =>
    machine.machineKey.toLowerCase() === needle
    || machine.deviceId?.toLowerCase() === needle
  ), "identifier");
  if (byStableId) return byStableId;
  // The name people see wins over the host name under it: a second install on
  // one Mac ("Arul’s Mac Studio (dev tabs)") keeps the host name "Arul’s Mac
  // Studio", so a match on raw names alone would call the plain name
  // ambiguous. Only two machines that show the same name are.
  const byDisplayName = unique(machines.filter((machine) =>
    exactMachineName(accountMachineDisplayName(machine) ?? "") === nameNeedle
  ), "name");
  if (byDisplayName) return byDisplayName;
  const byName = unique(machines.filter((machine) =>
    exactMachineName(machine.customName ?? "") === nameNeedle
    || exactMachineName(machine.name ?? "") === nameNeedle
  ), "name");
  if (byName) return byName;

  // No exact name: try again with typing differences folded away (macOS names
  // carry a curly apostrophe, "Arul’s Mac Studio", that nobody types), then as
  // whole words inside a name, so a saved `--machine "mac studio"` still finds
  // the machine after it was renamed "Arul’s Mac Studio". Only a unique hit
  // counts, and words inside a name need two of them: one word ("mac") names
  // too many machines to route a command on. `exactOnly` stops before this,
  // for a caller that tries a fresh list before a loose match.
  if (!options.exactOnly) {
    // Whole names before words inside a name; the shown name before raw names at each step.
    const shown = (machine: AdeAccountMachine) => [accountMachineDisplayName(machine)];
    const raw = (machine: AdeAccountMachine) => [machine.customName, machine.name];
    const hit = unique(looseMachineNameMatches(machines, query, shown, { wholeNameOnly: true }), "name")
      ?? unique(looseMachineNameMatches(machines, query, raw, { wholeNameOnly: true }), "name")
      ?? unique(looseMachineNameMatches(machines, query, shown), "name")
      ?? unique(looseMachineNameMatches(machines, query, raw), "name");
    if (hit) return hit;
  }
  throw new Error(`Account machine not found: ${query}`);
}

/** A name compared whole: trimmed, lowercase, every apostrophe the straight one. */
function exactMachineName(value: string): string {
  return value.trim().replace(/[‘’ʼ`´＇]/g, "'").toLowerCase();
}

/**
 * The machines a name matches once typing differences are folded away: the
 * whole name, else (two words or more) whole words inside it. The first pass
 * with any hit answers; the caller decides what more than one hit means.
 */
export function looseMachineNameMatches<T>(
  items: readonly T[],
  query: string,
  namesOf: (item: T) => ReadonlyArray<string | null | undefined>,
  options: { wholeNameOnly?: boolean } = {},
): T[] {
  const folded = foldMachineName(query);
  if (!folded) return [];
  const names = (item: T) => namesOf(item).map((name) => foldMachineName(name ?? "")).filter(Boolean);
  const passes = [(name: string) => name === folded];
  if (folded.includes(" ") && !options.wholeNameOnly) passes.push((name: string) => ` ${name} `.includes(` ${folded} `));
  for (const matches of passes) {
    const hits = items.filter((item) => names(item).some(matches));
    if (hits.length) return hits;
  }
  return [];
}

/** A machine name as words: lowercase, no accents, any quote or punctuation run as one space. */
function foldMachineName(value: string): string {
  return value
    // Before NFKD, which turns ´ into a space and a combining accent, and
    // after it, which turns the fullwidth ＇ and ｀ into plain ones.
    .replace(/['‘’`´ʼ]/g, "")
    .normalize("NFKD")
    .replace(/\p{M}+/gu, "")
    .replace(/['`]/g, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}
