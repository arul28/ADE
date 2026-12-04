import { encodeCodedErrorMessage } from "../../../shared/codedError";
// Main-process bridge for the machine-owned ADE account (Clerk identity, #815).
//
// The renderer never holds the account bearer. This bridge owns the shared
// account auth service in the main process, exposes only the token-free surface
// to IPC (status/startLogin/pollLogin/cancelLogin/signOut), and performs the
// directory-Worker machine fetch here so the token stays in main.
//
// The service is process-global (keyed by secrets dir) and file-backed, so it
// stays consistent with the CLI daemon's own account session on disk.

import {
  getSharedAccountAuthService,
  registerAccountConfigProjectRoot,
  resolveAccountOAuthConfig,
  resolveOfficialAccountDirectoryBaseUrl,
} from "../../../../../ade-cli/src/services/account/sharedAccountAuthService";
import {
  type AccountRefreshBroker,
} from "../../../../../ade-cli/src/services/account/accountAuthService";
import {
  createAccountRefreshBroker,
  unwrapAccountActionResult,
} from "../../../../../ade-cli/src/services/account/accountRefreshBroker";
import {
  AccountMachineActivityPurgeError,
  AccountMachineDirectoryService,
} from "../../../../../ade-cli/src/services/account/accountMachineDirectoryService";
import { EncryptedFileCredentialStore } from "../../../../../ade-cli/src/services/credentials/credentialStore";
import {
  accountMachineDisplayName,
  type AccountMachineAdoptionRoute,
} from "../../../shared/accountDirectory";
import { resolveMachineAdeLayout } from "../../../../../ade-cli/src/services/projects/machineLayout";
import { isRuntimeTransportTimeoutError } from "../../../shared/runtimeErrors";
import { carryExpected, expectedErrorKind, markExpected, type ExpectedErrorKind } from "../../../shared/expectedError";
import { createFileLogger, type Logger } from "../logging/logger";
import { logMachineEvent } from "../logging/machineLogger";
import os from "node:os";
import path from "node:path";
import type {
  AccountAuthStatus,
  AccountLoginStartResult,
} from "../../../../../ade-cli/src/services/account/accountAuthService";
import type {
  AccountMachineReconciliationOptions,
  AccountMachineReconciliationResult,
} from "../remoteRuntime/remoteConnectionService";
import type {
  AdeAccountDeviceLoginPoll,
  AdeAccountDeviceLoginStart,
  AdeAccountMachine,
  AdeAccountMachinePairResult,
  AdeAccountMachinePairingRepairResult,
  AdeAccountSyncHostStartResult,
  AdeAccountMachineRemovalResult,
  AdeAccountMachineForgetResult,
  AdeAccountMachineUnforgetResult,
  AdeAccountThisComputerRemovalResult,
  AdeAccountMachinesResult,
  AdeAccountPairMachineProgress,
  AdeAccountLoginPoll,
  AdeAccountSessionRepairResult,
  AdeAccountSessionReadState,
  AdeAccountSessionState,
  AdeAccountStatus,
} from "../../../shared/types";
import {
  parseTrustedAccountDirectoryBaseUrl,
  shouldIgnoreDevelopmentAccountDirectoryUrl,
  trustedAccountRelayBaseUrls,
  warnDevelopmentClerkIgnored,
} from "../../../shared/accountDirectory";
import { createLaneShareGuestDirectory } from "../../../shared/laneShareGuestDirectory";
import {
  ACCOUNT_PROJECT_ID_PATTERN,
  ACCOUNT_PROJECT_PATHS,
  accountProjectAddRequestForOrigin,
  accountProjectRemovePath,
  coerceAccountProjectView,
  type AccountProjectChangeResult,
} from "../../../shared/accountProject";
import type { LaneShareGuestBridge } from "../../../shared/types/laneShare";
import { ACCOUNT_DELETE_PATH } from "../../../../../account-directory/src/clientMinimumContract";
import {
  LaneShareGrantError,
  resolveLaneShareDirectoryBase,
  sendLaneShareDirectoryRequest,
} from "../../../../../ade-cli/src/services/sync/laneShareGrantService";
import { BRAND } from "../../../shared/brand";
import { withWebSignInSurface } from "../../../shared/webClientUrl";

type AccountBridgeOptions = {
  /** Resolves the active project root so CLERK_* project secrets win config. */
  getProjectRoot: () => string | null;
  reconcileAccountOwnership?: (
    currentOwnerUserId: string | null,
    options?: AccountMachineReconciliationOptions,
  ) => AccountMachineReconciliationResult;
  /**
   * Clear a removed machine's Activity. Removal deletes one directory row, and
   * nothing in that path has ever touched the Activity store, so the machine's
   * items survive it. Injected rather than imported so the bridge keeps no
   * dependency on the attention stack.
   */
  purgeMachineActivity?: (machineKey: string) => Promise<void>;
  /** Remove account-origin local credentials on sign-out or account switch. */
  purgeAccountCredentials?: () => void;
  /**
   * Drop local saved targets, pairings, live connections, and remote recents
   * for machines that left the account (removed, wiped, or forgotten — either
   * here or on another device). Never throws out of account operations.
   */
  onMachinesDropped?: (
    machines: ReadonlyArray<{ machineKey?: string | null; deviceId?: string | null }>,
  ) => void;
  /**
   * Calls an `account.call` action on THIS machine's ADE brain.
   *
   * Re-pairing cannot be done in Electron main: the push revocation's live
   * in-memory gate lives in the brain process, and clearing only the durable
   * file from here would leave the running brain still muted. So the bridge
   * forwards to the brain and owns just the result normalization.
   */
  callBrainAccountAction?: (
    action: string,
    args?: Record<string, unknown>,
  ) => Promise<unknown>;
  /**
   * One coarse membership fact per machine removal: did the account directory
   * accept it, or not.
   *
   * Reported from here rather than from the IPC handler because only this
   * function knows WHICH half failed. The directory delete is the authoritative
   * membership change; the Activity purge that follows it is a local cleanup
   * that rethrows so the user can retry. From outside, that rethrow looks like a
   * failed removal — the machine is off the account either way — and telemetry
   * that said so would be wrong about the only thing it reports.
   *
   * Nothing about the machine travels: no key, no name, no account id. The
   * caller owns the event vocabulary, so this bridge keeps no analytics
   * dependency.
   */
  recordMachineRemoved?: (outcome: "completed" | "failed") => void;
  /**
   * The same kind of coarse fact for "Forget", "Show again" and "Sign out and
   * remove" on this computer. Nothing about the machine travels.
   */
  recordMachineAccountAction?: (
    action: "machine_forgotten" | "machine_unforgotten" | "this_computer_removed",
    outcome: "completed" | "failed",
  ) => void;
  /**
   * This computer's account machine key (the directory's key for it), for
   * "Sign out and remove", and so a wipe can never name the caller itself.
   * Optional: without it both actions are unavailable.
   */
  getLocalMachineKey?: () => string | null;
  logger?: {
    info(message: string, meta?: Record<string, unknown>): void;
    warn(message: string, meta?: Record<string, unknown>): void;
  };
};

/**
 * Best-effort: is machine sign-in configured (CLERK issuer + client id present)?
 * Derive it from the SAME resolver `startLogin()` uses so the packaged
 * development-Clerk-ignore policy is reflected here — otherwise a stale partial
 * development secret would disable the sign-in UI even though login would fall
 * back to the production defaults and succeed.
 */
function isLoginConfigured(projectRoot: string | null): boolean {
  const { issuer, clientId } = resolveAccountOAuthConfig({
    env: process.env,
    projectRoots: projectRoot ? [projectRoot] : [],
  });
  return Boolean(issuer && clientId);
}

/**
 * Trust boundary for the machine account bearer. `listMachines` attaches the
 * machine's account token to `${baseUrl}/account/machines`, so `baseUrl` must be
 * an origin the machine owner explicitly trusts — never one that a per-project
 * secret can point at an arbitrary host. Accept only an absolute `https:` origin
 * (or `http:` on a loopback host for local dev) and reject everything else, so
 * the bearer can only ever leave over TLS (or stay on the local machine).
 * Returns the normalized base URL (trailing slashes stripped) or null.
 */
export function parseTrustedDirectoryBaseUrl(
  raw: string | null | undefined,
): string | null {
  return parseTrustedAccountDirectoryBaseUrl(raw);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

/**
 * Read the brain's `account.call` answer for `repairMachinePairing`.
 *
 * The RPC wraps every account action as `{ domain, action, result }`, so unwrap
 * one level when it is present. An unreadable payload THROWS rather than
 * degrading to `repaired: false`: a fabricated failure for a repair that
 * actually succeeded would send the user to re-run a fix they no longer need,
 * and `repaired: false` must keep meaning "the brain said no".
 */
export function readMachinePairingRepairResult(
  raw: unknown,
): AdeAccountMachinePairingRepairResult {
  const envelope = unwrapAccountActionResult(raw);
  if (!isRecord(envelope) || typeof envelope.repaired !== "boolean") {
    throw new Error(
      `${BRAND.NAME} couldn't read the result of reconnecting this computer. Check Your computers to see whether it came back.`,
    );
  }
  return {
    repaired: envelope.repaired === true,
    wasRevoked: envelope.wasRevoked === true,
    published: envelope.published === true,
    pushRestored: envelope.pushRestored === true,
    state: typeof envelope.state === "string" && envelope.state.trim()
      ? envelope.state.trim()
      : "unknown",
    reason: typeof envelope.reason === "string" && envelope.reason.trim()
      ? envelope.reason.trim()
      : null,
    // Additive: brains older than this field simply omit it, and the renderer
    // treats null as "unknown" rather than as a negative answer. Unrecognised
    // codes are passed through, not filtered, so a newer brain's vocabulary is
    // visible in logs instead of vanishing at the boundary.
    reasonCode: typeof envelope.reasonCode === "string" && envelope.reasonCode.trim()
      ? envelope.reasonCode.trim()
      : null,
  };
}

function readNonEmpty(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

/**
 * Read the brain's `startDeviceLogin` answer.
 *
 * Throws rather than degrading on an unreadable payload: this flow exists to
 * put a real code in front of the user, and a half-filled card that names no
 * code and opens no page is a worse dead end than the error it replaced.
 */
export function readAccountDeviceLoginStart(raw: unknown): AdeAccountDeviceLoginStart {
  const payload = unwrapAccountActionResult(raw);
  const sessionId = isRecord(payload) ? readNonEmpty(payload.sessionId) : null;
  const userCode = isRecord(payload) ? readNonEmpty(payload.userCode) : null;
  const verificationUri = isRecord(payload) ? readNonEmpty(payload.verificationUri) : null;
  if (!isRecord(payload) || !sessionId || !userCode || !verificationUri) {
    throw new Error(
      `${BRAND.NAME} couldn't start a sign-in on this computer. Try again in a moment.`,
    );
  }
  const intervalSec = typeof payload.intervalSec === "number" && payload.intervalSec > 0
    ? payload.intervalSec
    : 5;
  return {
    sessionId,
    userCode,
    verificationUri,
    verificationUriComplete: readNonEmpty(payload.verificationUriComplete),
    expiresAt: readNonEmpty(payload.expiresAt)
      ?? new Date(Date.now() + 15 * 60_000).toISOString(),
    intervalSec,
  };
}

const DEVICE_LOGIN_POLL_STATUSES = new Set([
  "pending",
  "slow_down",
  "signed_in",
  "expired",
  "error",
]);

/**
 * Read the brain's `pollDeviceLogin` answer, keeping only the status and the
 * backoff. The account status is re-derived locally by the caller: the brain
 * persists the session to the same machine credential store this process reads,
 * and re-reading it there is what keeps `configured` and the session read state
 * consistent with every other status the renderer sees.
 */
export function readAccountDeviceLoginProgress(
  raw: unknown,
): { status: AdeAccountDeviceLoginPoll["status"]; message: string | null; intervalSec: number | null } {
  const payload = unwrapAccountActionResult(raw);
  const status = isRecord(payload) ? readNonEmpty(payload.status) : null;
  if (!status || !DEVICE_LOGIN_POLL_STATUSES.has(status)) {
    // An unreadable poll is NOT a sign-in. Report it as an error so the caller
    // stops waiting instead of spinning against a brain that cannot answer.
    return {
      status: "error",
      message: `${BRAND.NAME} couldn't check the sign-in on this computer. Try again in a moment.`,
      intervalSec: null,
    };
  }
  return {
    status: status as AdeAccountDeviceLoginPoll["status"],
    message: isRecord(payload) ? readNonEmpty(payload.message) : null,
    intervalSec: isRecord(payload) && typeof payload.intervalSec === "number" && payload.intervalSec > 0
      ? payload.intervalSec
      : null,
  };
}

const DEVICE_LOGIN_TIMED_OUT = "Starting the sign-in timed out. Check your internet connection, then try again.";
const DEVICE_LOGIN_FAILED = `${BRAND.NAME} couldn't start a sign-in on this computer. Try again in a moment.`;

/**
 * What a failed sign-in says, first match wins, and whether it is an answer
 * rather than a defect. The sign-in service that never answered (the brain's
 * "device service could not be reached / timed out") is the network, and a
 * machine signed in by ADE_ACCOUNT_TOKEN is its setup. Any other timeout is
 * ADE's own (the local brain not answering) and stays reported.
 */
const DEVICE_LOGIN_FAILURES: ReadonlyArray<{ test: RegExp; message: string; kind: ExpectedErrorKind | null }> = [
  {
    test: /ADE_ACCOUNT_TOKEN/i,
    message: "This computer signs in with ADE_ACCOUNT_TOKEN, so it can't sign in interactively. Reconnect it from a computer that signs in normally.",
    kind: "environment",
  },
  { test: /device service timed out/i, message: DEVICE_LOGIN_TIMED_OUT, kind: "network" },
  { test: /device service could not be reached/i, message: DEVICE_LOGIN_FAILED, kind: "network" },
  {
    test: /econnrefused|enoent|not running|socket|connection (refused|closed|reset)|service is unavailable/i,
    message: `${BRAND.NAME}'s background service isn't running on this computer, so it can't sign in. Reopen ${BRAND.NAME}, then try again.`,
    kind: null,
  },
  { test: /timed out|etimedout/i, message: DEVICE_LOGIN_TIMED_OUT, kind: null },
];

/**
 * Translate a failed brain-routed sign-in into one sentence. Same contract as
 * `describeMachinePairingRepairFailure`: the raw text stays on `cause` for the
 * logs, and no JSON-RPC string ever reaches the card. A cause already marked
 * keeps its kind.
 */
export function describeAccountDeviceLoginFailure(error: unknown): Error {
  const raw = error instanceof Error ? error.message : String(error ?? "");
  const match = DEVICE_LOGIN_FAILURES.find((row) => row.test.test(raw));
  const failure = new Error(match?.message ?? DEVICE_LOGIN_FAILED);
  if (raw) failure.cause = error;
  const kind = expectedErrorKind(error) ?? match?.kind ?? null;
  return kind ? markExpected(failure, kind) : failure;
}

/** The subset of the local runtime pool this bridge needs. */
export type BrainAccountActionCaller = {
  callSync<T>(
    method: string,
    params?: Record<string, unknown>,
    options?: { timeoutMs?: number },
  ): Promise<T>;
};

/**
 * Build the `callBrainAccountAction` dependency from this machine's runtime
 * pool. Extracted so the method name, the params shape, and the budget are
 * covered by tests instead of living inline in the IPC registration.
 *
 * Returns undefined when there is no pool: the bridge then reports "the
 * background service isn't running" rather than throwing a null-service crash,
 * which is a standing bug class in this codebase.
 */
export function createBrainAccountActionCaller(
  pool: BrainAccountActionCaller | null | undefined,
  timeoutMs: number,
): ((action: string, args?: Record<string, unknown>) => Promise<unknown>) | undefined {
  if (!pool) return undefined;
  return (action, args) =>
    pool.callSync<unknown>(
      "account.call",
      { action, ...(args ? { args } : {}) },
      { timeoutMs },
    );
}

/**
 * Builds the desktop's refresh broker: the object that makes Electron main ask
 * the brain for an account token instead of exchanging the refresh credential
 * itself.
 *
 * This is the fix for the only sign-out this machine has ever actually
 * suffered. The refresh token is single-use and rotating, and desktop, brain,
 * and CLI all held it. Every `invalid_grant` in the brain log follows an
 * interrupted rotation, and three of the four name a desktop pid: the desktop
 * started an exchange, the brain started another, and whichever lost had a
 * perfectly good session marked dead. The rotation journal narrowed that window
 * but could not close it, because both processes were legitimately entitled to
 * exchange. Taking the entitlement away from one of them closes it.
 *
 * Returns `null` when there is no pool to ask, which leaves the service on its
 * local path — correct for a desktop that has no brain to defer to yet.
 */
export function createBrainRefreshBroker(
  pool: BrainAccountActionCaller | null | undefined,
  timeoutMs: number,
): AccountRefreshBroker | null {
  const call = createBrainAccountActionCaller(pool, timeoutMs);
  if (!call) return null;
  return createAccountRefreshBroker({ requestToken: () => call("getToken") });
}

/**
 * Translate a failed reconnect into one sentence the user can act on.
 *
 * Same contract as `describeAttentionOpenFailure`: the raw text is preserved as
 * `cause` for the logs, and the copy never leaks a JSON-RPC string — "method
 * account.call failed: ECONNREFUSED" reads as a broken app to the one user who
 * most needs to believe the recovery works.
 */
export function describeMachinePairingRepairFailure(error: unknown): Error {
  const raw = error instanceof Error ? error.message : String(error ?? "");
  const message =
    /not publishing this machine/i.test(raw)
      ? `${BRAND.NAME} isn't publishing this computer to your account yet. Open a project on this computer, then try again.`
      : /econnrefused|enoent|not running|socket|connection (refused|closed|reset)|service is unavailable/i.test(raw)
        ? `${BRAND.NAME}'s background service isn't running on this computer, so it can't reconnect to your account. Reopen ${BRAND.NAME}, then try again.`
        : /timed out|etimedout/i.test(raw)
          ? "Reconnecting this computer timed out. Check your internet connection, then try again."
          : /\bnot signed in\b|\bsigned out\b|unauthenticated|unauthori[sz]|\b401\b/i.test(raw)
            ? `Sign in to ${BRAND.NAME} again, then reconnect this computer.`
            : `${BRAND.NAME} couldn't reconnect this computer to your account. Try again in a moment.`;
  const failure = new Error(message);
  if (raw) failure.cause = error;
  return failure;
}

/**
 * Resolve the machine directory origin the account bearer may be sent to.
 *
 * Trust model: the bearer is the MACHINE's account token (machine-scoped
 * infrastructure), so where it is sent must be controlled by the machine owner
 * alone. A machine-level `ADE_ACCOUNT_DIRECTORY_URL` env override may select a
 * self-hosted directory; otherwise ADE maps the active project's official
 * Clerk issuer to its compiled Cloudflare Worker origin. Project configuration
 * can select an official issuer but cannot provide an arbitrary directory host.
 * The selected value is passed through `parseTrustedDirectoryBaseUrl`, so the
 * token is only ever attached to a trusted https (or loopback) origin.
 */
function resolveDirectoryBaseUrl(projectRoot: string | null): string | null {
  const machineOverride = process.env.ADE_ACCOUNT_DIRECTORY_URL;
  if (machineOverride?.trim()) {
    if (shouldIgnoreDevelopmentAccountDirectoryUrl(machineOverride, process.env)) {
      warnDevelopmentClerkIgnored();
      return resolveOfficialAccountDirectoryBaseUrl({
        env: process.env,
        projectRoots: projectRoot ? [projectRoot] : [],
      });
    }
    return parseTrustedAccountDirectoryBaseUrl(machineOverride);
  }
  return resolveOfficialAccountDirectoryBaseUrl({
    env: process.env,
    projectRoots: projectRoot ? [projectRoot] : [],
  });
}

/**
 * The tri-state the renderer branches on. The daemon reports it directly; a
 * runtime that predates the split reports nothing, so derive the same answer
 * from the read state rather than falling back to a flat "signed out" — that
 * fallback is what made a failed decrypt look like a sign-out.
 */
function toSessionState(
  status: AccountAuthStatus,
  sessionReadState?: AdeAccountSessionReadState,
): AdeAccountSessionState | undefined {
  if (status.signedIn) return "active";
  // Never let a stale "active" ride along on a signed-out status.
  if (status.sessionState && status.sessionState !== "active") return status.sessionState;
  if (sessionReadState === "unreadable") return "unreadable";
  if (sessionReadState === "missing") return "signed_out";
  return undefined;
}

function toAccountStatus(
  status: AccountAuthStatus,
  configured: boolean,
  sessionReadState?: AdeAccountSessionReadState,
): AdeAccountStatus {
  const sessionState = toSessionState(status, sessionReadState);
  return {
    signedIn: status.signedIn,
    userId: status.userId,
    email: status.email,
    name: status.name,
    expiresAt: status.expiresAt,
    provider: status.provider ?? null,
    imageUrl: status.imageUrl ?? null,
    configured,
    ...(sessionReadState ? { sessionReadState } : {}),
    ...(sessionState ? { sessionState } : {}),
    ...(!status.signedIn && status.signedOutNotice ? { signedOutNotice: status.signedOutNotice } : {}),
  };
}

export type AccountBridge = {
  status(): AdeAccountStatus;
  /** Current migration owner generation; see purgeAccountCredentials. */
  getMigrationGeneration(): number;
  startLogin(): Promise<AccountLoginStartResult>;
  pollLogin(sessionId: string): Promise<AdeAccountLoginPoll>;
  cancelLogin(sessionId: string): void;
  /**
   * Interactive sign-in the account directory can SEE, run inside the brain.
   *
   * Both properties are load-bearing and neither is optional:
   * - the directory only mints a pairing grant on its own `/device/*` flow, and
   *   `startLogin`'s loopback PKCE goes straight to Clerk, so a re-pair after an
   *   account-side removal can never be proven through that path;
   * - the grant lives in memory in the process whose auth service earned it, and
   *   the publisher that spends it runs in the brain — so a device flow driven
   *   by THIS process would strand the grant here, where nothing can spend it.
   */
  startDeviceLogin(): Promise<AdeAccountDeviceLoginStart>;
  pollDeviceLogin(sessionId: string): Promise<AdeAccountDeviceLoginPoll>;
  cancelDeviceLogin(sessionId: string): Promise<void>;
  signOut(): AdeAccountStatus;
  /**
   * Deletes the signed-in account (`POST /account/delete`) with this
   * computer's account token, here in main, then signs out. Throws a plain
   * sentence when the account server refused or could not be reached; the
   * session is kept then.
   */
  deleteAccount(): Promise<AdeAccountStatus>;
  listMachines(): Promise<AdeAccountMachinesResult>;
  renameMachine(machineKey: string, customName: string | null): Promise<AdeAccountMachine>;
  pairMachine(
    machineKey: string,
    options?: AccountBridgePairMachineOptions,
  ): Promise<AdeAccountMachinePairResult>;
  onPairMachineProgress(
    listener: (progress: AdeAccountPairMachineProgress) => void,
  ): () => void;
  removeMachine(machineKey: string): Promise<AdeAccountMachineRemovalResult>;
  /**
   * "Sign out and wipe" another computer of the account: the server revokes it
   * now and records a wipe it runs the next time it is online
   * (`apps/account-directory/src/machineWipes.ts`). An account call: no pin,
   * the server is the one place that decides.
   */
  wipeMachine(machineKey: string): Promise<AdeAccountMachineRemovalResult>;
  /** "Forget": hide a machine from the account's list on every device; it stays signed in. */
  forgetMachine(machineKey: string): Promise<AdeAccountMachineForgetResult>;
  /** "Show again" for a forgotten machine. */
  unforgetMachine(machineKey: string): Promise<AdeAccountMachineUnforgetResult>;
  /**
   * "Sign out and remove" on THIS computer: the account removal (which also
   * ends the sign-in grants the server kept for it), then a local sign-out
   * with the reason, even when the server could not be reached.
   */
  removeThisComputer(): Promise<AdeAccountThisComputerRemovalResult>;
  repairMachinePairing(): Promise<AdeAccountMachinePairingRepairResult>;
  /** Start (or re-host) mobile sync on THIS machine, so the account publisher can run. */
  startSyncHost(): Promise<AdeAccountSyncHostStartResult>;
  /**
   * Repairs the credential FILE, not the account: converge its key binding and
   * merge back anything a peer process had to set aside. Synchronous work on a
   * locked file, so it is deliberately not routed through the brain — the brain
   * is usually the process that could not read it.
   */
  repairCredentialStore(): Omit<AdeAccountSessionRepairResult, "brainRestarted">;
  /**
   * Lane sharing, the guest's side: this machine's account asks the account
   * directory about grants given TO it, with its own token, here in main.
   * The token goes only to the trusted directory; a host of another person
   * sees only the one-use ticket that `connect` returns.
   */
  laneShareGuest(): LaneShareGuestBridge;
  /**
   * Adds a GitHub repository to the account's project list, or removes a
   * project from it (S13), with this machine's token, here in main.
   */
  addAccountProject(origin: string): Promise<AccountProjectChangeResult>;
  removeAccountProject(projectId: string): Promise<AccountProjectChangeResult>;
  directoryBaseUrl(): string | null;
  getAccessToken(): Promise<string | null>;
};

export type AccountBridgePairMachineOptions = {
  onProgress?: (progress: AdeAccountPairMachineProgress) => void;
};

/**
 * The whole pairing budget, measured from the Connect click.
 *
 * The renderer stops waiting on `ade.account.pairMachine` at the 30 s IPC
 * ceiling, and then the user sees only `IPC handler ... timed out`. 25 s keeps
 * the answer inside that window with 5 s to spare for delivery. One route can
 * run up to 28 s (10 s connect + 3 s challenge + 15 s hello), so this can cut a
 * route that would have succeeded in its last seconds. Nothing is lost by
 * that: the renderer had already given up at 30 s, and a retry reuses the saved
 * pairing rather than starting over.
 */
const PAIR_MACHINE_DEADLINE_MS = 25_000;

function pairRouteLabel(kind: AccountMachineAdoptionRoute["kind"]): string {
  if (kind === "tailnet") return "Tailscale";
  if (kind === "lan") return "the local network";
  return `${BRAND.NAME} Relay`;
}

function pairTimeoutMessage(
  machineName: string | null,
  stalledRoute: AccountMachineAdoptionRoute["kind"] | null,
): string {
  const name = machineName ?? "that computer";
  const seconds = Math.round(PAIR_MACHINE_DEADLINE_MS / 1000);
  return stalledRoute
    ? `Couldn't reach ${name} over ${pairRouteLabel(stalledRoute)} (timed out after ${seconds}s). Make sure ${BRAND.NAME} is open on that computer, then try again.`
    : `Couldn't reach ${name} (timed out after ${seconds}s before connecting). Check your internet connection, then try again.`;
}

/**
 * The whole "Start sync" budget, measured from the click.
 *
 * The brain call's own budget is LOCAL_RUNTIME_SYNC_TIMEOUT_MS (30 s), and it
 * starts only once the connection is up, so a cold connect can outlast it. This
 * deadline bounds the whole click, connect included. It sits 5 s past the brain's
 * budget and far under the IPC ceiling for this channel (ipcTimeouts.ts), so each
 * budget expires outward: brain, then this one, then IPC.
 *
 * Giving up here cancels nothing. The brain keeps starting sync, and the next
 * status read shows whether it came up.
 */
const START_SYNC_HOST_DEADLINE_MS = 35_000;
const SYNC_HOST_START_DEADLINE = Symbol("syncHostStartDeadline");
const START_SYNC_HOST_TIMEOUT_MESSAGE =
  "Starting sync is taking longer than expected on this computer. It may still finish, so check again in a minute, or use Repair.";

export function createAccountBridge(options: AccountBridgeOptions): AccountBridge {
  const secretsDir = resolveMachineAdeLayout().secretsDir;
  const pairMachineProgressListeners = new Set<
    (progress: AdeAccountPairMachineProgress) => void
  >();
  const accountMachineNames = new Map<string, string>();

  // Bumped on every purge (sign-out or a switch to another user) so a
  // migration captured under the previous owner abandons itself instead of
  // writing into the next one's vault. The runner compares this on every
  // vault write and before recording its receipt.
  let migrationGeneration = 0;
  const purgeAccountCredentials = (): void => {
    migrationGeneration += 1;
    try {
      options.purgeAccountCredentials?.();
    } catch (error) {
      options.logger?.warn("account.local_credentials_purge_failed", {
        error: error instanceof Error ? error.message : String(error ?? ""),
      });
    }
  };

  let accountLifecycleBound = false;
  const service = () => {
    const accountService = getSharedAccountAuthService({
      secretsDir,
      projectRoots: () => {
        const root = options.getProjectRoot();
        return root ? [root] : [];
      },
      logger: options.logger,
    });
    if (!accountLifecycleBound) {
      accountLifecycleBound = true;
      let lastUserId = accountService.getStatus().userId;
      accountService.onSignedOut?.(() => {
        purgeAccountCredentials();
        lastUserId = null;
        // Every sign-out lands here, wherever it started: this window, the
        // CLI, or the brain hearing this computer was removed or wiped. Only
        // a session that is really gone forgets the saved machines; an
        // unreadable credential store also reads as signed out for a moment.
        if (accountService.getStatus().sessionState === "signed_out") {
          reconcileLocalMachines(null, { signedOut: true });
        }
      });
      accountService.onSignedIn?.(() => {
        const nextUserId = accountService.getStatus().userId;
        if (lastUserId && nextUserId && lastUserId !== nextUserId) {
          purgeAccountCredentials();
        }
        lastUserId = nextUserId;
      });
    }
    return accountService;
  };

  const configured = () => isLoginConfigured(options.getProjectRoot());
  const laneShareDirectoryAccess = {
    getAccessToken: async (tokenOptions?: { forceRefresh?: boolean }) => {
      const accountService = service();
      if (!accountService.getStatus().signedIn) return null;
      return (await accountService.getAccessToken(tokenOptions)).trim() || null;
    },
    getDirectoryBaseUrl: () => resolveDirectoryBaseUrl(options.getProjectRoot()),
  };
  const laneShareGuestDirectory = createLaneShareGuestDirectory({
    send: async (request) => {
      try {
        return await sendLaneShareDirectoryRequest(
          laneShareDirectoryAccess,
          resolveLaneShareDirectoryBase(laneShareDirectoryAccess),
          request,
        );
      } catch (error) {
        const code = error instanceof LaneShareGrantError && (error.code === "signed_out" || error.code === "no_directory")
          ? error.code
          : "unavailable";
        // The directory not answering is marked `network` where it is thrown
        // (`sendLaneShareDirectoryRequest`); the coded rethrow keeps that mark.
        throw carryExpected(
          error,
          new Error(encodeCodedErrorMessage(code, error instanceof Error ? error.message : "The account directory could not be reached.")),
        );
      }
    },
    // The relay this machine itself uses may be a configured one.
    trustedRelayBaseUrls: () => trustedAccountRelayBaseUrls(
      process.env.ADE_TUNNEL_RELAY_URL?.trim() ? [process.env.ADE_TUNNEL_RELAY_URL.trim()] : [],
    ),
  });
  // The account's project list (S13): one add or remove, answered as a
  // project row or a coded failure. Removed rows coerce to null, so the
  // remove answer is read from its fields here.
  const changeAccountProject = async (
    request: { method: "POST"; path: string; body?: Record<string, unknown> },
  ): Promise<AccountProjectChangeResult> => {
    let answer: { status: number; body: unknown };
    try {
      answer = await sendLaneShareDirectoryRequest(
        laneShareDirectoryAccess,
        resolveLaneShareDirectoryBase(laneShareDirectoryAccess),
        request,
      );
    } catch (error) {
      const code = error instanceof LaneShareGrantError && (error.code === "signed_out" || error.code === "no_directory")
        ? error.code
        : "unavailable";
      return { ok: false, code, message: code === "signed_out" ? `Sign in to ${BRAND.NAME} to change your projects.` : `${BRAND.NAME} couldn't reach your account. Try again.` };
    }
    const body = answer.body && typeof answer.body === "object" ? answer.body as Record<string, unknown> : {};
    if (answer.status < 200 || answer.status >= 300) {
      const error = body.error && typeof body.error === "object" ? body.error as Record<string, unknown> : {};
      return {
        ok: false,
        code: typeof error.code === "string" ? error.code : `http_${answer.status}`,
        message: typeof error.message === "string" && error.message.trim() ? error.message : "Your account refused the change.",
      };
    }
    const raw = body.project && typeof body.project === "object" ? body.project as Record<string, unknown> : null;
    const project = raw ? coerceAccountProjectView({ ...raw, removedAt: null, mergedInto: null }) : null;
    if (!project) return { ok: false, code: "bad_answer", message: `Your account sent an answer ${BRAND.NAME} can't read.` };
    return { ok: true, project, created: body.created === true, revived: body.revived === true };
  };
  const directoryService = () => new AccountMachineDirectoryService(service(), {
    directoryBaseUrl: () => resolveDirectoryBaseUrl(options.getProjectRoot()),
    deviceName: () => `${BRAND.NAME} Desktop on ${os.hostname()}`,
  });
  // Machine-scoped, deliberately not the project logger. Dropping a paired
  // secret is a machine-level credential mutation, and the project logger
  // follows the active project — which, on a remote-bound project, ships these
  // records to the other machine and leaves nothing behind on the machine that
  // actually lost its trust. Resolved lazily and defensively: a log sink is
  // never worth failing account auth over.
  let machineLogger: Logger | null | undefined;
  const getMachineLogger = (): Logger | null => {
    if (machineLogger !== undefined) return machineLogger;
    try {
      const { runtimeDir } = resolveMachineAdeLayout();
      machineLogger = runtimeDir
        ? createFileLogger(path.join(runtimeDir, "account-trust.jsonl"))
        : null;
    } catch {
      machineLogger = null;
    }
    return machineLogger;
  };

  const reconcileLocalMachines = (
    currentOwnerUserId: string | null,
    reconcileOptions?: AccountMachineReconciliationOptions,
  ): void => {
    const result = options.reconcileAccountOwnership?.(currentOwnerUserId, reconcileOptions);
    if (
      result
      && (result.removedTargetIds.length > 0
        || result.removedCredentialHostIds.length > 0)
    ) {
      const counts = {
        targetCount: result.removedTargetIds.length,
        credentialCount: result.removedCredentialHostIds.length,
      };
      // Warn, not info: each removed credential costs the user a manual
      // re-pair of that machine, so this is never routine.
      //
      // Account and host identifiers go ONLY to the machine-local sink. The
      // project logger is the reason this split exists — on a remote-bound
      // project it ships records to the other machine, so putting owner ids in
      // it would re-introduce exactly the cross-machine identifier exposure the
      // split was added to prevent. It gets counts, nothing more.
      getMachineLogger()?.warn("account.local_machines_removed", {
        ...counts,
        currentOwnerUserId: result.currentOwnerUserId,
        removed: result.removedCredentials.map((credentials) => ({
          hostDeviceId: credentials.hostDeviceId,
          hostName: credentials.hostName,
          previousOwnerUserId: credentials.previousOwnerUserId,
        })),
      });
      // Dropping a paired secret is the forensic record for "why did my
      // pairing vanish". The file logger batches on a 500 ms timer, so a quit
      // that follows the prune closely would lose exactly that line.
      getMachineLogger()?.flushSync?.();
      options.logger?.info("account.local_machines_removed", counts);
    }
  };

  // Once per desktop process. Declared out here so `status()` can consult it
  // without the flag resetting on every call.
  let autoRepairAttempted = false;

  const recordMachineAccountAction = (
    action: "machine_forgotten" | "machine_unforgotten" | "this_computer_removed",
    outcome: "completed" | "failed",
  ): void => {
    try {
      options.recordMachineAccountAction?.(action, outcome);
    } catch {
      // A telemetry sink never changes what the action did.
    }
  };

  const bridge: AccountBridge = {
    getMigrationGeneration: () => migrationGeneration,
    status: () => {
      const accountService = service();
      // Read the state alongside the status: `signedIn: false` with an
      // "unreadable" session is a failed decrypt, not a sign-out, and the
      // renderer must be able to tell them apart. `status.sessionState` adds
      // the third case — a session the issuer rejected, kept on disk and
      // reported as "expired" rather than silently deleted.
      const status = accountService.getStatus();
      // Optional call: a runtime that predates the split simply reports no read
      // state, and the renderer then falls back to its previous behaviour.
      const readState = accountService.getSessionReadState?.();

      // An unreadable store is usually a key-binding divergence this process
      // can converge on its own, and the overwhelmingly common cause is
      // transient — 1,148 of these in one day on this developer's own machine
      // were all ENOSPC on the lock file. Showing "Can't read your sign-in"
      // before ADE has even tried the repair it is about to offer puts a
      // frightening question to the user that the machine could have answered
      // silently.
      //
      // So: try once, then report whatever is true afterwards.
      //
      // Once per process, and the flag is set BEFORE the attempt — a repair
      // that throws must not turn every subsequent status read into another
      // attempt at the same broken file. The brain is deliberately NOT
      // restarted here; that half is disruptive, needs a user's intent, and
      // cannot fix a credential-store condition anyway.
      if (readState === "unreadable" && !autoRepairAttempted) {
        autoRepairAttempted = true;
        try {
          const report = bridge.repairCredentialStore();
          getMachineLogger()?.info("account.credential_store_auto_repair", {
            outcome: report.outcome,
            readable: report.readable,
            recoveredKeys: report.recoveredKeys,
          });
          if (report.readable) {
            return toAccountStatus(
              accountService.getStatus(),
              configured(),
              accountService.getSessionReadState?.(),
            );
          }
        } catch (error) {
          // A failed repair is not news the user can act on differently — the
          // surface they are about to see already offers the manual Repair.
          options.logger?.warn("account.credential_store_auto_repair_failed", {
            error: error instanceof Error ? error.message : String(error ?? ""),
          });
        }
      }

      return toAccountStatus(status, configured(), readState);
    },

    startLogin: () => {
      // Prioritize the active project's CLERK_* secrets for config resolution.
      const root = options.getProjectRoot();
      if (root) registerAccountConfigProjectRoot(root, secretsDir, { prioritize: true });
      // A sign-up on that page records this app as where it came from.
      return service().startLogin().then((started) => ({
        ...started,
        authorizeUrl: withWebSignInSurface(started.authorizeUrl, "desktop"),
      }));
    },

    pollLogin: async (sessionId: string) => {
      const result = await service().pollLogin(sessionId);
      if (result.status === "signed_in") {
        reconcileLocalMachines(
          result.authStatus.signedIn ? result.authStatus.userId : null,
        );
      }
      return {
        ...result,
        authStatus: toAccountStatus(result.authStatus, configured()),
      };
    },

    cancelLogin: (sessionId: string) => service().cancelLogin(sessionId),

    startDeviceLogin: async (): Promise<AdeAccountDeviceLoginStart> => {
      if (!options.callBrainAccountAction) {
        throw new Error(
          `${BRAND.NAME}'s background service isn't running on this computer, so it can't sign in. Reopen ${BRAND.NAME}, then try again.`,
        );
      }
      const root = options.getProjectRoot();
      if (root) registerAccountConfigProjectRoot(root, secretsDir, { prioritize: true });
      try {
        return readAccountDeviceLoginStart(
          // The brain resolves this project's CLERK_* secrets from the same
          // root, exactly as `ade login` does.
          await options.callBrainAccountAction(
            "startDeviceLogin",
            root ? { projectRoot: root } : {},
          ),
        );
      } catch (error) {
        options.logger?.warn("account.device_login_start_failed", {
          error: error instanceof Error ? error.message : String(error),
        });
        throw describeAccountDeviceLoginFailure(error);
      }
    },

    pollDeviceLogin: async (sessionId: string): Promise<AdeAccountDeviceLoginPoll> => {
      if (!options.callBrainAccountAction) {
        throw new Error(
          `${BRAND.NAME}'s background service isn't running on this computer, so it can't sign in. Reopen ${BRAND.NAME}, then try again.`,
        );
      }
      const progress = readAccountDeviceLoginProgress(
        await options.callBrainAccountAction("pollDeviceLogin", { sessionId }),
      );
      // Re-read the machine credential store the brain just wrote rather than
      // trusting the RPC's status record, so the renderer gets the same shape
      // (`configured`, session read state) every other status call produces.
      const authStatus = toAccountStatus(
        service().getStatus(),
        configured(),
        service().getSessionReadState?.(),
      );
      if (progress.status === "signed_in") {
        reconcileLocalMachines(authStatus.signedIn ? authStatus.userId : null);
      }
      return { ...progress, authStatus };
    },

    cancelDeviceLogin: async (sessionId: string): Promise<void> => {
      // Routed to the brain's `cancelLogin`, which cancels BOTH the loopback
      // and the device sign-in session maps — there is no `cancelDeviceLogin`
      // action to grep for on that side.
      //
      // Best-effort: the device session expires on its own, and a failed
      // cancel must never surface as a sign-in error the user has to read.
      await options.callBrainAccountAction?.("cancelLogin", { sessionId })
        .catch(() => undefined);
    },

    signOut: () => {
      const accountService = service();
      const status = accountService.signOut();
      accountMachineNames.clear();
      reconcileLocalMachines(null, { signedOut: true });
      return toAccountStatus(status, configured());
    },

    deleteAccount: async () => {
      let answer: { status: number; body: unknown };
      try {
        answer = await sendLaneShareDirectoryRequest(
          laneShareDirectoryAccess,
          resolveLaneShareDirectoryBase(laneShareDirectoryAccess),
          { method: "POST", path: ACCOUNT_DELETE_PATH, body: { confirm: "delete" } },
        );
      } catch (error) {
        if (error instanceof LaneShareGrantError && error.code === "signed_out") {
          throw new Error(`Sign in to ${BRAND.NAME} to delete your account.`);
        }
        throw markExpected(new Error(`${BRAND.NAME} couldn't reach your account. Check your connection and try again.`), "network");
      }
      const body = answer.body && typeof answer.body === "object" ? answer.body as Record<string, unknown> : {};
      if (answer.status < 200 || answer.status >= 300 || body.deleted !== true) {
        const error = body.error && typeof body.error === "object" ? body.error as Record<string, unknown> : {};
        options.logger?.warn("account.delete_failed", { status: answer.status, code: typeof error.code === "string" ? error.code : null });
        throw new Error(typeof error.message === "string" && error.message.trim()
          ? error.message
          : "Your account was not deleted. Try again.");
      }
      options.logger?.info("account.deleted", {});
      // The account is gone; this computer's session goes with it.
      const accountService = service();
      const status = accountService.signOut();
      accountMachineNames.clear();
      reconcileLocalMachines(null, { signedOut: true });
      return toAccountStatus(status, configured());
    },

    laneShareGuest: () => laneShareGuestDirectory,

    addAccountProject: async (origin) => {
      const request = accountProjectAddRequestForOrigin(origin);
      if (!request) return { ok: false, code: "invalid_repository", message: "That is not a GitHub repository." };
      return await changeAccountProject({ method: "POST", path: ACCOUNT_PROJECT_PATHS.root, body: { ...request } });
    },

    removeAccountProject: async (projectId) => {
      if (!ACCOUNT_PROJECT_ID_PATTERN.test(projectId)) {
        return { ok: false, code: "not_found", message: "That project is not on your account." };
      }
      return await changeAccountProject({ method: "POST", path: accountProjectRemovePath(projectId) });
    },

    listMachines: async (): Promise<AdeAccountMachinesResult> => {
      const result = await directoryService().listMachines();
      if (result.state === "ok") {
        accountMachineNames.clear();
        const activeKeys = new Set<string>();
        const activeDeviceIds = new Set<string>();
        for (const machine of result.machines) {
          activeKeys.add(machine.machineKey.trim().toLowerCase());
          const name = accountMachineDisplayName(machine) || machine.machineKey;
          accountMachineNames.set(machine.machineKey, name);
          if (machine.deviceId?.trim()) {
            activeDeviceIds.add(machine.deviceId.trim());
            accountMachineNames.set(machine.deviceId.trim(), name);
          }
          if (machine.name?.trim()) {
            accountMachineNames.set(machine.name.trim().toLowerCase(), name);
          }
          if (machine.customName?.trim()) {
            accountMachineNames.set(machine.customName.trim().toLowerCase(), name);
          }
        }
        const dropped = [
          ...(result.removed ?? []),
          ...(result.forgotten ?? []),
        ].filter((entry) => {
          const key = entry.machineKey.trim().toLowerCase();
          const deviceId = entry.deviceId?.trim() || null;
          return !activeKeys.has(key) && !(deviceId && activeDeviceIds.has(deviceId));
        });
        if (dropped.length > 0) {
          try {
            options.onMachinesDropped?.(dropped);
          } catch (error) {
            options.logger?.warn("account.machines_dropped_prune_failed", {
              error: error instanceof Error ? error.message : String(error ?? ""),
            });
          }
        }
      }
      if (result.state === "auth_expired") {
        accountMachineNames.clear();
        reconcileLocalMachines(null);
      }
      if (result.state === "unavailable") {
        options.logger?.warn("account.machines_fetch_failed", { state: result.state });
      }
      return result;
    },

    pairMachine: async (
      machineKey: string,
      pairOptions: AccountBridgePairMachineOptions = {},
    ): Promise<AdeAccountMachinePairResult> => {
      const emitProgress = (progress: AdeAccountPairMachineProgress): void => {
        try {
          pairOptions.onProgress?.(progress);
        } catch {
          // Progress reporting is best-effort and must not abort adoption.
        }
        for (const listener of pairMachineProgressListeners) {
          try {
            listener(progress);
          } catch {
            // One window listener must not prevent the pair attempt or other listeners.
          }
        }
      };
      const machineName = (): string | null => accountMachineNames.get(machineKey)
        ?? accountMachineNames.get(machineKey.trim().toLowerCase())
        ?? null;
      const startedAt = Date.now();
      const controller = new AbortController();
      // Mutated from callbacks, so read through the object: a plain `let` would
      // be narrowed to its initial value at the catch below.
      const attempt: {
        lastStage: { kind: AccountMachineAdoptionRoute["kind"]; phase: string } | null;
        deadlineFired: boolean;
      } = { lastStage: null, deadlineFired: false };
      let deadlineTimer: ReturnType<typeof setTimeout> | undefined;
      // Rejects at the deadline, and aborts the legs so they stop instead of
      // running on after the renderer has been answered.
      const deadline = new Promise<never>((_resolve, reject) => {
        deadlineTimer = setTimeout(() => {
          attempt.deadlineFired = true;
          const error = new Error("Pairing deadline reached.");
          controller.abort(error);
          reject(error);
        }, PAIR_MACHINE_DEADLINE_MS);
      });
      logMachineEvent("info", "account.pair_machine.started", {
        deadlineMs: PAIR_MACHINE_DEADLINE_MS,
      });
      try {
        const result = await Promise.race([
          directoryService().pairMachine(machineKey, {
            signal: controller.signal,
            logger: {
              info: (event, meta) => logMachineEvent("info", event, meta),
              warn: (event, meta) => logMachineEvent("warn", event, meta),
            },
            onStage: (stage) => {
              const { kind, phase } = stage;
              attempt.lastStage = { kind, phase };
              logMachineEvent("info", "account.pair_machine.stage", {
                route: kind,
                phase,
                elapsedMs: Date.now() - startedAt,
              });
              if (phase === "verifying") {
                emitProgress({
                  machineKey,
                  stage: "verifying",
                  label: `Verifying it's really ${machineName() ?? machineKey}…`,
                });
                return;
              }
              emitProgress({
                machineKey,
                stage: kind,
                label: kind === "relay"
                  ? `Connecting through ${BRAND.NAME} relay…`
                  : kind === "tailnet"
                    ? "Trying Tailscale…"
                    : "Trying local network…",
              });
            },
          }),
          deadline,
        ]);
        logMachineEvent("info", "account.pair_machine.ok", {
          durationMs: Date.now() - startedAt,
          route: attempt.lastStage?.kind ?? null,
        });
        emitProgress({
          machineKey,
          stage: "opening",
          label: "Opening connection…",
        });
        return result;
      } catch (error) {
        const durationMs = Date.now() - startedAt;
        if (attempt.deadlineFired) {
          logMachineEvent("warn", "account.pair_machine.timed_out", {
            durationMs,
            stalledRoute: attempt.lastStage?.kind ?? null,
            stalledPhase: attempt.lastStage?.phase ?? null,
          });
          throw new Error(pairTimeoutMessage(machineName(), attempt.lastStage?.kind ?? null));
        }
        logMachineEvent("warn", "account.pair_machine.failed", {
          durationMs,
          route: attempt.lastStage?.kind ?? null,
          error: error instanceof Error ? error.message : String(error ?? ""),
        });
        throw error;
      } finally {
        clearTimeout(deadlineTimer);
      }
    },

    onPairMachineProgress: (listener) => {
      pairMachineProgressListeners.add(listener);
      return () => pairMachineProgressListeners.delete(listener);
    },

    renameMachine: async (
      machineKey: string,
      customName: string | null,
    ): Promise<AdeAccountMachine> => {
      return await directoryService().renameMachine(machineKey, customName);
    },

    removeMachine: async (machineKey: string): Promise<AdeAccountMachineRemovalResult> => {
      // Directory removal first: it is the authoritative membership change, and
      // a purge that landed against a machine still on the roster would just be
      // refilled by its next publish.
      let result: AdeAccountMachineRemovalResult;
      try {
        result = await directoryService().deleteMachine(machineKey);
      } catch (error) {
        try {
          options.recordMachineRemoved?.("failed");
        } catch {
          // Never let a telemetry sink mask the directory's own failure.
        }
        throw error;
      }
      try {
        options.onMachinesDropped?.([{ machineKey }]);
      } catch (error) {
        options.logger?.warn("account.machines_dropped_prune_failed", {
          machineKey,
          error: error instanceof Error ? error.message : String(error ?? ""),
        });
      }
      try {
        options.recordMachineRemoved?.("completed");
      } catch {
        // Same: the removal already happened and the caller must still see it.
      }
      try {
        await options.purgeMachineActivity?.(machineKey);
      } catch (error) {
        options.logger?.warn("account.machine_activity_purge_failed", {
          machineKey,
          error: error instanceof Error ? error.message : String(error),
        });
        // Surfaced, not swallowed: the machine is off the account but its work
        // is still in Activity, and only the user can decide to retry. The
        // purge is idempotent, so retrying removal is safe.
        throw new Error(
          `The machine was removed from your ${BRAND.NAME} account, but its Activity could not be cleared. `
          + "Try removing it again to finish clearing it.",
        );
      }
      return result;
    },

    wipeMachine: async (machineKey: string): Promise<AdeAccountMachineRemovalResult> => {
      // The self guard needs this computer's key: without it, refuse rather
      // than risk wiping the computer the person is using.
      let localKey: string | null = null;
      try {
        localKey = options.getLocalMachineKey?.()?.trim() || null;
      } catch (error) {
        options.logger?.warn("account.machine_wipe_local_key_unreadable", {
          error: error instanceof Error ? error.message : String(error),
        });
      }
      if (!localKey) {
        throw new Error(`${BRAND.NAME} couldn't read this computer's identity, so nothing was signed out. Try again in a moment.`);
      }
      if (localKey === machineKey.trim()) {
        throw new Error(`This is the computer you are using. Sign out of ${BRAND.NAME} here from the Account page instead.`);
      }
      const result = await directoryService().deleteMachine(machineKey, { wipe: true, fromMachineKey: localKey });
      try {
        options.onMachinesDropped?.([{ machineKey }]);
      } catch (error) {
        options.logger?.warn("account.machines_dropped_prune_failed", {
          machineKey,
          error: error instanceof Error ? error.message : String(error ?? ""),
        });
      }
      try {
        options.recordMachineRemoved?.("completed");
      } catch {
        // Telemetry never masks the result.
      }
      try {
        await options.purgeMachineActivity?.(machineKey);
      } catch (error) {
        options.logger?.warn("account.machine_activity_purge_failed", {
          machineKey,
          error: error instanceof Error ? error.message : String(error),
        });
        // As removal says it: the computer is signed out and its wipe is
        // recorded, only its Activity is left. Asking again is safe.
        throw new Error(
          `The computer was signed out and its wipe is recorded, but its Activity could not be cleared. `
          + "Try Sign out and wipe again to finish clearing it.",
        );
      }
      return result;
    },

    forgetMachine: async (machineKey: string): Promise<AdeAccountMachineForgetResult> => {
      // Server only: the server drops the row, its project copies and its
      // Activity (without blocking it). No revocation; it stays signed in.
      let result: AdeAccountMachineForgetResult;
      try {
        result = await directoryService().forgetMachine(machineKey);
      } catch (error) {
        recordMachineAccountAction("machine_forgotten", "failed");
        throw error;
      }
      try {
        options.onMachinesDropped?.([{ machineKey }]);
      } catch (error) {
        options.logger?.warn("account.machines_dropped_prune_failed", {
          machineKey,
          error: error instanceof Error ? error.message : String(error ?? ""),
        });
      }
      recordMachineAccountAction("machine_forgotten", "completed");
      return result;
    },

    unforgetMachine: async (machineKey: string): Promise<AdeAccountMachineUnforgetResult> => {
      let result: AdeAccountMachineUnforgetResult;
      try {
        result = await directoryService().unforgetMachine(machineKey);
      } catch (error) {
        recordMachineAccountAction("machine_unforgotten", "failed");
        throw error;
      }
      recordMachineAccountAction("machine_unforgotten", "completed");
      return result;
    },

    removeThisComputer: async (): Promise<AdeAccountThisComputerRemovalResult> => {
      let machineKey: string | null = null;
      try {
        machineKey = options.getLocalMachineKey?.()?.trim() || null;
      } catch {
        machineKey = null;
      }
      if (!machineKey) {
        recordMachineAccountAction("this_computer_removed", "failed");
        throw new Error(`${BRAND.NAME} couldn't read this computer's identity, so nothing was changed. Try again in a moment.`);
      }
      // The removal first: it needs this computer's sign-in. Offline or
      // refused, this computer still signs out here, as the person asked;
      // the row then ages offline and its next sign-in ends the old grant.
      let serverRemoved = false;
      try {
        await directoryService().deleteMachine(machineKey, { timeoutMs: 8_000 });
        serverRemoved = true;
      } catch (error) {
        // The roster row is gone even when its Activity could not be cleared.
        serverRemoved = error instanceof AccountMachineActivityPurgeError;
        options.logger?.warn("account.remove_this_computer_server_failed", {
          error: error instanceof Error ? error.message : String(error ?? ""),
        });
      }
      // Unconditional: the brain may have signed out first on hearing the
      // removal, and this notice ("you did this here") is the right one.
      service().signOut({ reason: "removed_here", removedAt: new Date().toISOString() });
      accountMachineNames.clear();
      reconcileLocalMachines(null, { signedOut: true });
      recordMachineAccountAction("this_computer_removed", "completed");
      return { ok: true, machineKey, serverRemoved };
    },

    /**
     * The ONLY product path back from an account-side removal. Everything else
     * a user would try — restarting, signing out and back in, reinstalling —
     * leaves both latches set, because heartbeats always publish
     * `pairing: false` and sign-in reuses the same stable device id.
     */
    repairCredentialStore: (): Omit<AdeAccountSessionRepairResult, "brainRestarted"> => {
      const report = new EncryptedFileCredentialStore({ secretsDir }).repairSync();
      // Machine sink, same as the other machine-level credential mutations in
      // this file: on a remote-bound project the project logger ships records to
      // the OTHER machine, and a credential repair is a fact about this one.
      getMachineLogger()?.info("account.credential_store_repair", {
        state: report.state,
        reason: report.reason,
        recoveredKeys: report.recoveredKeys,
        quarantineRecoverable: report.quarantine?.recoverable ?? null,
      });
      const readable = report.state !== "unreadable";
      // Only an unreadable LIVE store means the user has to sign in again. An
      // unrecoverable quarantine marker is a fact about a file that was set
      // aside earlier, and it is never cleared while the ciphertext is kept for
      // diagnostics — so treating it as "sign in again" would make every future
      // Repair demand a sign-in on a machine that is signed in and fine.
      const outcome: AdeAccountSessionRepairResult["outcome"] = !readable
        ? "sign_in_required"
        : report.recoveredKeys > 0
          ? "repaired"
          : "no_problem_found";
      return { outcome, readable, recoveredKeys: report.recoveredKeys };
    },

    startSyncHost: async (): Promise<AdeAccountSyncHostStartResult> => {
      if (!options.callBrainAccountAction) {
        throw new Error(
          `${BRAND.NAME}'s background service isn't running on this computer, so sync can't start. Reopen ${BRAND.NAME}, then try again.`,
        );
      }
      const startedAt = Date.now();
      let deadlineTimer: ReturnType<typeof setTimeout> | undefined;
      const deadline = new Promise<typeof SYNC_HOST_START_DEADLINE>((resolve) => {
        deadlineTimer = setTimeout(() => resolve(SYNC_HOST_START_DEADLINE), START_SYNC_HOST_DEADLINE_MS);
      });
      let raw: unknown;
      try {
        raw = await Promise.race([options.callBrainAccountAction("startSyncHost"), deadline]);
      } catch (error) {
        // The brain's own budget expires first on a warm connection, and its
        // RPC timeout is the same "still starting" answer as the deadline.
        if (!isRuntimeTransportTimeoutError(error)) throw error;
        raw = SYNC_HOST_START_DEADLINE;
      } finally {
        clearTimeout(deadlineTimer);
      }
      if (raw === SYNC_HOST_START_DEADLINE) {
        options.logger?.warn("account.sync_host_start.timed_out", {
          durationMs: Date.now() - startedAt,
        });
        return { ok: false, state: "starting", message: START_SYNC_HOST_TIMEOUT_MESSAGE };
      }
      const envelope = unwrapAccountActionResult(raw);
      if (!isRecord(envelope) || typeof envelope.ok !== "boolean") {
        throw new Error(`${BRAND.NAME} couldn't read the result of starting sync. Check Connections to see whether it came up.`);
      }
      const snapshot = isRecord(envelope.snapshot) ? envelope.snapshot : {};
      const result = {
        ok: envelope.ok === true,
        state: typeof snapshot.state === "string" ? snapshot.state : "unavailable",
        message: typeof envelope.message === "string" && envelope.message.trim()
          ? envelope.message.trim()
          : envelope.ok === true ? "Sync is running on this computer." : "Sync could not start on this computer.",
      };
      options.logger?.info("account.sync_host_start", { ok: result.ok, state: result.state });
      return result;
    },

    directoryBaseUrl: () => laneShareDirectoryAccess.getDirectoryBaseUrl(),
    getAccessToken: () => laneShareDirectoryAccess.getAccessToken(),

    repairMachinePairing: async (): Promise<AdeAccountMachinePairingRepairResult> => {
      if (!options.callBrainAccountAction) {
        throw new Error(
          `${BRAND.NAME}'s background service isn't running on this computer, so it can't reconnect to your account. Reopen ${BRAND.NAME}, then try again.`,
        );
      }
      let raw: unknown;
      try {
        raw = await options.callBrainAccountAction("repairMachinePairing");
      } catch (error) {
        options.logger?.warn("account.machine_pairing_repair_failed", {
          error: error instanceof Error ? error.message : String(error),
        });
        throw describeMachinePairingRepairFailure(error);
      }
      const result = readMachinePairingRepairResult(raw);
      options.logger?.info("account.machine_pairing_repair", {
        repaired: result.repaired,
        wasRevoked: result.wasRevoked,
        published: result.published,
        pushRestored: result.pushRestored,
        state: result.state,
      });
      return result;
    },
  };

  return bridge;
}
