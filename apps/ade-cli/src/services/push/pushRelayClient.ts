import { recordAccountChangeMarks } from "../account/accountChangeMarks";
import {
  accountMachineKeyHeaders,
  isLocalMachineForgotten,
  readLocalAccountMachineKey,
  readMachineSignOutAnswer,
  reportMachineSignedOut,
} from "../account/accountMachineSignOut";
import type { AccountAccessTokenOptions } from "../account/accountAuthService";
import { createHash, createHmac } from "node:crypto";
import {
  describeFetchTransportFailure,
  fetchTransportFailureCode,
} from "../../../../desktop/src/shared/fetchTransportFailure";
import { markExpected } from "../../../../desktop/src/shared/expectedError";
import type { Logger } from "../../../../desktop/src/main/services/logging/logger";
import type {
  AttentionAccountDevice,
  AttentionItem,
  AttentionScopePatch,
  AttentionPreferences,
  AttentionPresence,
  AttentionSnapshot,
  AttentionTombstone,
} from "../../../../desktop/src/shared/types/attention";
import {
  ATTENTION_SNAPSHOT_INCLUDE_MESSAGES,
  DEFAULT_ATTENTION_PREFERENCES,
  parseAttentionAccountDevices,
  storedAttentionDeviceCustomName,
} from "../../../../desktop/src/shared/types/attention";
import type { PushDeviceRegistration } from "../../../../desktop/src/shared/types/push";
import type { PushRegistrationStore } from "./pushRegistrationStore";
import {
  decodeAccountSettingRecord,
  decodeAccountVaultItem,
  decodeAccountWriteResults,
} from "./accountRelayRows";
import type {
  AccountStaleDelete,
  AccountWriteResult,
  AccountSettingRecord,
  AccountSettingWrite,
  AccountSettingsPage,
  AccountVaultItem,
  AccountVaultItemKind,
  AccountVaultPage,
  AccountVaultWhereChange,
  AccountVaultWrite,
} from "./accountRelayRows";
import { isAdeCloudComputer } from "../../../../desktop/src/main/services/adeCloud/cloudComputerRules";
import { BRAND } from "../../../../desktop/src/shared/brand";

export {
  decodeAccountSettingRecord,
  decodeAccountVaultItem,
  decodeAccountWriteResults,
  type AccountStaleDelete,
  type AccountWriteResult,
  type AccountSettingRecord,
  type AccountSettingWrite,
  type AccountSettingsPage,
  type AccountVaultItem,
  type AccountVaultItemKind,
  type AccountVaultPage,
  type AccountVaultWrite,
} from "./accountRelayRows";

const DEFAULT_RELAY_URL = "https://ade-push-relay.arulsharma1028.workers.dev";
const REQUEST_TIMEOUT_MS = 15_000;
/**
 * How long an idle connection to the relay stays open. The presence report
 * goes every 30 s and other relay loops every minute; Node's default (4 s)
 * closed the connection between them, so each one paid a new TLS handshake.
 */
const RELAY_KEEP_ALIVE_MS = 60_000;
let relayKeepAliveAgent: object | null = null;

/**
 * Node's own fetch dispatcher (the undici `Agent` bundled in Node, no package),
 * when it is still the default one. The newest slot that is set decides: a
 * proxy from `http.setGlobalProxyFromEnv` puts a different dispatcher there,
 * and then requests keep using it.
 */
function defaultGlobalDispatcher(): object | null {
  const slots = globalThis as unknown as Record<symbol, unknown>;
  for (const name of ["undici.globalDispatcher.2", "undici.globalDispatcher.1"]) {
    const dispatcher = slots[Symbol.for(name)];
    if (dispatcher && typeof dispatcher === "object") {
      return dispatcher.constructor?.name === "Agent" ? dispatcher : null;
    }
  }
  return null;
}

/**
 * One keep-alive pool for every relay request in this process, built from the
 * same `Agent` class Node's fetch uses. Undefined (the default dispatcher)
 * before Node's fetch has loaded, and whenever a proxy dispatcher is in place.
 */
function relayKeepAliveDispatcher(): object | undefined {
  const dispatcher = defaultGlobalDispatcher();
  if (!dispatcher) return undefined;
  if (!relayKeepAliveAgent) {
    try {
      const AgentClass = dispatcher.constructor as new (options: Record<string, unknown>) => object;
      relayKeepAliveAgent = new AgentClass({
        keepAliveTimeout: RELAY_KEEP_ALIVE_MS,
        keepAliveMaxTimeout: RELAY_KEEP_ALIVE_MS,
      });
    } catch {
      return undefined;
    }
  }
  return relayKeepAliveAgent;
}
/**
 * The whole of one relay request: the account token, the fetch, and the one
 * forced-refresh retry after a 401, together. The background default keeps the
 * old worst case (a 30s shared token refresh, then two 15s fetches) for the
 * brain's loops, which have no caller waiting on them.
 */
const PUSH_RELAY_BACKGROUND_DEADLINE_MS = 60_000;
/**
 * The same, for every route a person waits on: the account Activity and
 * notification routes the desktop calls behind its 30s IPC timer. Each of
 * those used to stack its own budgets past a minute, so the timer always
 * answered first; this keeps the answer, in words, under it.
 */
export const PUSH_RELAY_FOREGROUND_DEADLINE_MS = 20_000;

/** Per-call options `getAttentionSnapshot` accepts. */
/** Passwords: one sealed item as the relay stores it. */
export type PasswordRelayItem = { id: string; ciphertext: string | null; revision: string; deleted: boolean };
export type PasswordRelayPage = { items: PasswordRelayItem[]; cursor: string | null; truncated: boolean; epoch: number | null };
export type PasswordRelayWrite = { id: string; ciphertext?: string; ifRevision?: string; deleted?: boolean };
export type PasswordRelayWriteResult = { id: string; status: "ok" | "stale" | "invalid" | "stale_key"; revision: string | null };
export type PasswordMachineKind = "desktop" | "phone" | "cloud" | "web" | "cli";

export type PushRelayCallOptions = {
  /** Aborts the request early; the client's own deadline still applies. */
  signal?: AbortSignal;
};

/** APNs alert-push item, matching the relay's `parseAlertItems`. */
export type PushRelayAlertItem = {
  deviceIds?: string[] | null;
  /** May be empty for a silent badge-only item (requires `badge`). */
  title: string;
  subtitle?: string | null;
  body?: string | null;
  deepLink?: string | null;
  threadId?: string | null;
  sound?: string | null;
  interruptionLevel?: "passive" | "active" | "time-sensitive" | null;
  collapseId?: string | null;
  dedupeKey?: string | null;
  phase?: "running" | "waiting" | "terminal";
  /** Chat session the alert refers to; passed through top-level to iOS. */
  sessionId?: string | null;
  /** Pending approval item id; passed through top-level to iOS. */
  itemId?: string | null;
  /** `aps.category` — binds registered notification actions on iOS. */
  category?: string | null;
  /** `aps.badge` — awaiting-attention count for the app icon. */
  badge?: number | null;
};

/** Live Activity event item, matching the relay's `parseLiveActivityItems`. */
export type PushRelayLiveActivityItem = {
  deviceIds?: string[] | null;
  event: "start" | "update" | "end";
  activityId: string;
  attributesType?: string | null;
  attributes?: Record<string, unknown> | null;
  contentState: Record<string, unknown>;
  staleDate?: number | null;
  dismissalDate?: number | null;
  relevanceScore?: number | null;
  alert?: { title: string; body?: string | null } | null;
  dedupeKey?: string | null;
  phase?: "running" | "waiting" | "terminal";
};

export type PushRelayPublishPayload = {
  notifications?: PushRelayAlertItem[];
  liveActivity?: PushRelayLiveActivityItem[];
};

export type PushRelayHealth = {
  ok: boolean;
  apnsConfigured: boolean;
};

export type ActivityAcknowledgmentRelayResult = {
  applied: string[];
  stale: string[];
};

export type LegacyAttentionRelayPublishPayload = {
  machineName: string;
  fullSnapshot: true;
  items: AttentionItem[];
  tombstones?: Array<{ id: string; revision: number }>;
};

export type ActivityPublishRequest = {
  machineName: string;
  mode: "delta" | "reconcile" | "presence";
  rosterEpoch: number;
  page?: number;
  final?: boolean;
  items: AttentionItem[];
  tombstones: AttentionTombstone[];
  fullSnapshot?: never;
};

export type ActivityPublishAcknowledgment = {
  itemId: string;
  sourceRevision: number;
  seenAt: string | null;
  dismissedAt: string | null;
};

/** Decoded response contract for both legacy and protocol-2 Activity publishes. */
export type ActivityPublishResult = {
  ok: true;
  protocol?: number;
  revision?: number;
  acks?: ActivityPublishAcknowledgment[];
  upserted?: number;
  removed?: number;
  unchanged?: boolean;
  suppressed?: boolean;
  itemsTruncated?: boolean;
  /** Item kinds beyond agent and pull request this relay accepts (`message`). */
  features?: string[];
};

export type AttentionRelayPublishPayload =
  | LegacyAttentionRelayPublishPayload
  | ActivityPublishRequest;

/**
 * Canonical string the relay commits every signed call to. Binding method,
 * path and body hash prevents replaying a captured signature against another
 * endpoint or with a mutated body. Kept byte-identical to the worker's
 * `buildSignatureBase` / `signPushRelayRequest` (see apps/push-relay/src/relay.ts).
 */
function signRequest(
  secret: string,
  args: { timestamp: string; method: string; pathname: string; body: string },
): string {
  const bodyHash = createHash("sha256").update(args.body, "utf8").digest("hex");
  const base = `${args.timestamp}.${args.method.toUpperCase()}.${args.pathname}.${bodyHash}`;
  const signature = createHmac("sha256", secret).update(base, "utf8").digest("hex");
  return `sha256=${signature}`;
}

type RelayResponse = { ok: boolean; status: number; body: Record<string, unknown> | null };

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

/**
 * The relay could not be reached: no HTTP answer at all (a reset, a TLS
 * handshake cut short, DNS, no network) or the request ran out of time.
 *
 * Distinct from `PushRelayRequestError`, which is the relay ANSWERING with a
 * failure. Callers on a background loop (presence, a preference refresh) treat
 * this as "try again later"; everything else surfaces the message, which names
 * the network code that the raw `fetch failed` keeps only in its cause chain.
 */
export class PushRelayUnreachableError extends Error {
  /** The network, not ADE: never a Sentry issue (`shared/expectedError.ts`). */
  readonly adeExpected = "network" as const;

  constructor(
    /** `ECONNRESET`, `ENOTFOUND`, …, `timeout`, or null when undici named nothing. */
    readonly code: string | null,
    options?: { cause?: unknown },
  ) {
    const reason = code === "timeout" ? null : describeFetchTransportFailure(options?.cause) ?? code;
    super(
      code === "timeout"
        ? `${BRAND.NAME}'s account service did not answer in time.`
        : `${BRAND.NAME} can't reach its account service${reason ? ` (${reason})` : ""}.`,
      options,
    );
    this.name = "PushRelayUnreachableError";
  }
}

/** The answers this client gives itself when the signed-in account changed under a request. */
const ACCOUNT_CHANGED_REASONS = {
  beforeAuthorize: `${BRAND.NAME} account changed before the request was authorized`,
  whileAuthorizing: `${BRAND.NAME} account changed while the request was authorized`,
  inFlight: `${BRAND.NAME} account changed while the relay response was in flight`,
} as const;
const ACCOUNT_CHANGED_REASON_SET: ReadonlySet<string> = new Set(Object.values(ACCOUNT_CHANGED_REASONS));

/** The 401s this client builds itself, before any request, when it has no token to send. */
const NO_ACCOUNT_TOKEN_REASONS = {
  noUsableToken: `${BRAND.NAME} account has no usable access token`,
  signedOut: `${BRAND.NAME} account is not signed in`,
} as const;
const NO_ACCOUNT_TOKEN_REASON_SET: ReadonlySet<string> = new Set(Object.values(NO_ACCOUNT_TOKEN_REASONS));

function readAttentionPreferenceReceipt(body: Record<string, unknown>): AttentionPreferences | null {
  if (!body.preferences || typeof body.preferences !== "object" || Array.isArray(body.preferences)) return null;
  const preferences = body.preferences as AttentionPreferences;
  return typeof body.updatedAt === "string"
    ? { ...preferences, relayUpdatedAt: body.updatedAt }
    : preferences;
}

export class PushRelayRequestError extends Error {
  constructor(
    readonly action: string,
    readonly status: number,
    readonly reason: string,
  ) {
    super(`push relay ${action} failed: ${reason}`);
    this.name = "PushRelayRequestError";
    // The relay's own outage or rate limit ("temporarily unavailable"): the
    // relay reports its failures itself, and the caller tries again later.
    if (status === 429 || status >= 500) markExpected(this, "environment");
    // The user signed out or switched accounts while the call was on its way;
    // the next call goes out as the new account.
    else if (status === 409 && ACCOUNT_CHANGED_REASON_SET.has(reason)) markExpected(this, "user");
    // Signed out, or a session whose token could not be read or refreshed:
    // the machine's account state, not a defect. Only this client's own
    // answer; a 401 from the relay itself stays reported.
    else if (status === 401 && NO_ACCOUNT_TOKEN_REASON_SET.has(reason)) markExpected(this, "environment");
  }
}

/** True for the 401 this client answers itself when there is no account token to send. */
export function isPushRelayNoAccountTokenError(error: unknown): boolean {
  return error instanceof PushRelayRequestError
    && error.status === 401
    && NO_ACCOUNT_TOKEN_REASON_SET.has(error.reason);
}

/**
 * `writtenAt`/`sentAt` for a delete the relay may refuse as older than its
 * row, and `deviceId` so a row this device wrote itself is never refused.
 */
function staleCheckQuery(writtenAt: string | null | undefined, deviceId?: string | null): Record<string, string> | undefined {
  if (!writtenAt) return undefined;
  return { writtenAt, sentAt: new Date().toISOString(), ...(deviceId ? { deviceId } : {}) };
}

/** A 409 from a delete: `stale` with the newer row, or a refusal to throw. */
function readStaleDelete<TRow>(
  action: string,
  body: Record<string, unknown>,
  decodeRow: (row: unknown) => TRow | null,
): AccountStaleDelete<TRow> {
  if (body.code !== "stale") {
    throw new PushRelayRequestError(action, 409, typeof body.error === "string" ? body.error : "HTTP 409");
  }
  return { stale: true, current: body.current == null ? null : decodeRow(body.current) };
}

/** What the relay did with one custom notification. */
export type AccountNotificationResult = {
  /** Phones registered on the account. */
  devices: number;
  delivered: number;
  /** Phones whose notifications are off, in quiet hours, or muting this machine. */
  skipped: number;
  failed: number;
  /** Custom notifications left in this hour, when the relay says. */
  remaining: number | null;
};

/** The account sent its hourly allowance of custom notifications. */
export class PushRelayNotifyRateLimitedError extends PushRelayRequestError {
  readonly code = "notify_rate_limited" as const;

  constructor(readonly retryAfterSeconds: number | null) {
    super("sendAccountNotification", 429, "the hourly limit of 60 notifications is used up");
    this.name = "PushRelayNotifyRateLimitedError";
  }
}

/**
 * The account owner removed this machine. Distinct from every other 4xx because
 * it is TERMINAL: retrying cannot succeed, and a caller that treats it as a
 * transient failure will hammer the relay forever while the user believes the
 * machine is gone. Callers must stop their publish loop and surface it.
 */
export class PushRelayMachineRevokedError extends PushRelayRequestError {
  readonly code = "machine_revoked" as const;

  constructor(action: string, readonly revokedAt: string | null) {
    super(action, 403, `this machine was removed from your ${BRAND.NAME} account`);
    this.name = "PushRelayMachineRevokedError";
  }
}

/**
 * Recognise the relay's revocation response. Shape-checked rather than
 * status-only: a plain 403 from a proxy is not a revocation.
 */
export function readMachineRevokedResponse(
  status: number,
  body: Record<string, unknown> | null,
): { revokedAt: string | null } | null {
  if (status !== 403 || !body || body.code !== "machine_revoked") return null;
  const revokedAt = typeof body.revokedAt === "string"
    && !Number.isNaN(Date.parse(body.revokedAt))
    ? body.revokedAt
    : null;
  return { revokedAt };
}

export function createPushRelayClient(args: {
  store: PushRegistrationStore;
  logger: Logger;
  baseUrl?: string;
  getAccountAccessToken?: (options?: AccountAccessTokenOptions) => Promise<string | null>;
  getAccountUserId?: () => string | null;
  /**
   * This computer's account machine key, sent as `X-ADE-Machine-Key` on
   * account-authorized requests so a computer removed from the account is told
   * so. Defaults to the key in this computer's shared identity file.
   */
  getAccountMachineKey?: () => string | null;
}) {
  const baseUrl = (args.baseUrl ?? process.env.ADE_PUSH_RELAY_URL?.trim() ?? "").trim() || DEFAULT_RELAY_URL;

  const request = async (
    method: string,
    pathSuffix: string,
    options?: {
      body?: unknown;
      signed?: boolean;
      accountAuthorized?: boolean;
      expectedAccountUserId?: string;
      /** The machine key to name; unset reads it the usual way. */
      machineKey?: string;
      signal?: AbortSignal;
      deadlineMs?: number;
    },
  ): Promise<RelayResponse> => {
    const url = new URL(`${baseUrl}${pathSuffix}`);
    const bodyString = options?.body === undefined ? "" : JSON.stringify(options.body);
    // One budget for everything below. `deadline` aborts the token wait and the
    // fetch alike; a caller's own signal shortens it, never lengthens it.
    const deadlineMs = options?.deadlineMs ?? PUSH_RELAY_BACKGROUND_DEADLINE_MS;
    const deadlineAt = Date.now() + deadlineMs;
    const deadline = new AbortController();
    const deadlineTimer = setTimeout(
      () => deadline.abort(new PushRelayUnreachableError("timeout")),
      deadlineMs,
    );
    deadlineTimer.unref?.();
    const callerSignal = options?.signal;
    const abortFromCaller = (): void => deadline.abort(callerSignal?.reason);
    if (callerSignal?.aborted) abortFromCaller();
    else callerSignal?.addEventListener("abort", abortFromCaller, { once: true });
    const remainingMs = (): number => Math.max(0, deadlineAt - Date.now());
    /** The error to raise once `deadline` has fired, whoever fired it. */
    const deadlineError = (): Error => {
      const reason: unknown = deadline.signal.reason;
      if (reason instanceof PushRelayUnreachableError) return reason;
      // A caller's cancellation stays theirs; a caller's TIMEOUT is still the
      // relay not answering in time.
      if (reason instanceof Error && reason.name !== "TimeoutError") return reason;
      return new PushRelayUnreachableError("timeout", { cause: reason });
    };
    /** `work`, or the deadline error the moment the deadline fires. */
    const untilDeadline = <T>(work: Promise<T> | undefined): Promise<T | undefined> => {
      if (deadline.signal.aborted) return Promise.reject(deadlineError());
      return new Promise<T | undefined>((resolve, reject) => {
        const onAbort = (): void => reject(deadlineError());
        deadline.signal.addEventListener("abort", onAbort, { once: true });
        Promise.resolve(work).then(resolve, reject).finally(() => {
          deadline.signal.removeEventListener("abort", onAbort);
        });
      });
    };
    const requestOnce = async (forceRefresh: boolean): Promise<RelayResponse> => {
      const expectedAccountUserId = options?.expectedAccountUserId;
      const headers: Record<string, string> = {};
      if (options?.body !== undefined) headers["content-type"] = "application/json";

      if (options?.signed) {
        const { machineSecret } = args.store.getOrCreateIdentity();
        const timestamp = String(Math.floor(Date.now() / 1000));
        headers["x-ade-push-timestamp"] = timestamp;
        // Sign the pathname exactly as it appears on the wire — the worker signs
        // `new URL(request.url).pathname`, so any percent-encoding must match.
        headers["x-ade-push-signature"] = signRequest(machineSecret, {
          timestamp,
          method,
          pathname: url.pathname,
          body: bodyString,
        });
      }
      if (options?.accountAuthorized) {
        if (
          expectedAccountUserId
          && args.getAccountUserId?.() !== expectedAccountUserId
        ) {
          return {
            ok: false,
            status: 409,
            body: { error: ACCOUNT_CHANGED_REASONS.beforeAuthorize },
          };
        }
        // The deadline is the only clock on the token wait. A token
        // `timeoutMs` racing the same deadline could win by a tick and come
        // back as a plain null, which would read as "signed out" below.
        const token = await untilDeadline(args.getAccountAccessToken?.({
          ...(forceRefresh ? { forceRefresh: true } : {}),
          signal: deadline.signal,
        }));
        // A token wait cut off by the deadline is not "signed out": the token
        // helper swallows the abort into null, so ask the deadline directly.
        if (deadline.signal.aborted) throw deadlineError();
        if (!token) {
          return {
            ok: false,
            status: 401,
            body: {
              error: expectedAccountUserId
                ? NO_ACCOUNT_TOKEN_REASONS.noUsableToken
                : NO_ACCOUNT_TOKEN_REASONS.signedOut,
            },
          };
        }
        if (
          expectedAccountUserId
          && args.getAccountUserId?.() !== expectedAccountUserId
        ) {
          return {
            ok: false,
            status: 409,
            body: { error: ACCOUNT_CHANGED_REASONS.whileAuthorizing },
          };
        }
        headers.authorization = `Bearer ${token}`;
        Object.assign(headers, accountMachineKeyHeaders(options?.machineKey ?? args.getAccountMachineKey?.()));
        // The vault answers by computer: it knows this app reads "not for this computer", and a DAEX Cloud computer.
        if (pathSuffix.startsWith("/attention/account/vault")) {
          headers["x-ade-vault-where"] = "1";
          if (isAdeCloudComputer()) headers["x-ade-machine-kind"] = "cloud";
        }
      }

      const controller = new AbortController();
      const abortFetch = (): void => controller.abort(deadline.signal.reason);
      if (deadline.signal.aborted) throw deadlineError();
      deadline.signal.addEventListener("abort", abortFetch, { once: true });
      let attemptTimedOut = false;
      const timeout = setTimeout(() => {
        attemptTimedOut = true;
        controller.abort();
      }, Math.max(1, Math.min(REQUEST_TIMEOUT_MS, remainingMs())));
      try {
        const dispatcher = relayKeepAliveDispatcher();
        const response = await fetch(url.toString(), {
          method,
          headers,
          ...(options?.body !== undefined ? { body: bodyString } : {}),
          signal: controller.signal,
          // Node's fetch takes undici's `dispatcher`; the DOM type does not list it.
          ...(dispatcher ? { dispatcher } : {}),
        } as RequestInit).catch((error: unknown) => {
          if (deadline.signal.aborted) throw deadlineError();
          if (attemptTimedOut) throw new PushRelayUnreachableError("timeout", { cause: error });
          // No HTTP answer at all. Name the network code now: the cause chain
          // that carries it does not survive IPC or JSON-RPC.
          throw new PushRelayUnreachableError(fetchTransportFailureCode(error), { cause: error });
        }).finally(() => clearTimeout(timeout));
        let parsed: Record<string, unknown> | null = null;
        try {
          const value: unknown = await response.json();
          parsed = isRecord(value) ? value : null;
        } catch {
          parsed = null;
        }
        // A body cut off by the deadline is not an empty answer.
        if (deadline.signal.aborted) throw deadlineError();
        if (
          expectedAccountUserId
          && args.getAccountUserId?.() !== expectedAccountUserId
        ) {
          return {
            ok: false,
            status: 409,
            body: { error: ACCOUNT_CHANGED_REASONS.inFlight },
          };
        }
        return { ok: response.ok, status: response.status, body: parsed };
      } catch (error) {
        clearTimeout(timeout);
        throw error instanceof Error ? error : new Error(String(error));
      } finally {
        deadline.signal.removeEventListener("abort", abortFetch);
      }
    };

    try {
      const first = await requestOnce(false);
      if (!options?.accountAuthorized || first.status !== 401) return first;
      // No time left for a second round trip: the first answer is the answer.
      if (remainingMs() <= 0) return first;

      // A cached Clerk token can be revoked or rejected before its signed expiry.
      // Retry the exact request once with a forced refresh. Account-owner fencing
      // runs again before and after refresh, so an account switch can never send
      // the replacement credential on behalf of the prior owner.
      return await requestOnce(true);
    } finally {
      clearTimeout(deadlineTimer);
      callerSignal?.removeEventListener("abort", abortFromCaller);
    }
  };

  const requireOk = (action: string, response: RelayResponse): Record<string, unknown> => {
    if (!response.ok) {
      // Every machine-signed route can answer the terminal revocation, not just
      // the account-authorized Activity one: a removed machine still holds a
      // valid machine signature, so the legacy publish and live-activity-token
      // routes gate server-side too. Raised as the terminal error here so a
      // caller on the legacy path stops its loop instead of retrying a
      // de-authorization on every flush, forever.
      const revoked = readMachineRevokedResponse(response.status, response.body);
      if (revoked) throw new PushRelayMachineRevokedError(action, revoked.revokedAt);
      const message = typeof response.body?.error === "string" ? response.body.error : `HTTP ${response.status}`;
      throw new PushRelayRequestError(action, response.status, message);
    }
    return response.body ?? {};
  };

  /**
   * The preamble every account settings/vault call repeats.
   *
   * All six owe the same three things: a token and a signed-in account to ask
   * with, the same `since`/`scope` query builder, and the same ladder of
   * statuses that mean "I could not ask" rather than "here is the answer". They
   * are not the same answer to the caller: "nothing changed" lets it advance
   * its cursor, while "I could not ask" must leave the cursor and the cache
   * exactly where they were — so `asked: false` is never collapsed into an
   * empty page.
   *
   * The status policy is passed in per call rather than inferred. The vault
   * fails closed on 503 (the relay has no encryption key: an operator problem,
   * so it reads as "ask again later"); settings have nothing to encrypt and no
   * 503 to interpret, and making them share one ladder would be a behaviour
   * change disguised as a cleanup.
   */
  const accountRequest = async (
    action: string,
    method: string,
    pathSuffix: string,
    options?: {
      body?: unknown;
      /** Appended as a query string; blank and absent values are dropped. */
      query?: Record<string, string | null | undefined>;
      /** Statuses that mean "could not ask". Always includes 401. */
      couldNotAsk?: readonly number[];
      /** Statuses handed back to the caller instead of throwing. */
      allowStatuses?: readonly number[];
    },
  ): Promise<{ asked: false } | { asked: true; status: number; body: Record<string, unknown> }> => {
    if (!args.getAccountAccessToken) return { asked: false };
    const expectedAccountUserId = args.getAccountUserId?.() ?? undefined;
    if (!expectedAccountUserId) return { asked: false };
    // Settings, the vault and Passwords go out naming this computer, never
    // without it: a machine key that cannot be read is "could not ask".
    const machineKey = (args.getAccountMachineKey ? args.getAccountMachineKey() : readLocalAccountMachineKey())?.trim();
    if (!machineKey) return { asked: false };
    let suffix = pathSuffix;
    if (options?.query) {
      const query = new URLSearchParams();
      for (const [name, value] of Object.entries(options.query)) {
        const trimmed = value?.trim();
        if (trimmed) query.set(name, trimmed);
      }
      if (query.toString()) suffix += `?${query.toString()}`;
    }
    const response = await request(method, suffix, {
      ...(options?.body === undefined ? {} : { body: options.body }),
      accountAuthorized: true,
      expectedAccountUserId,
      machineKey,
    });
    if (response.status === 401) return { asked: false };
    // This computer was removed from the account and signed out: say so to
    // the brain, which signs it out, and answer "could not ask".
    const signedOut = readMachineSignOutAnswer(response.status, response.body);
    if (signedOut) {
      reportMachineSignedOut({ revokedAt: signedOut.revokedAt, source: "push_relay" });
      return { asked: false };
    }
    if (options?.couldNotAsk?.includes(response.status)) return { asked: false };
    if (options?.allowStatuses?.includes(response.status)) {
      return { asked: true, status: response.status, body: response.body ?? {} };
    }
    return { asked: true, status: response.status, body: requireOk(action, response) };
  };


  const requireAttentionSnapshot = (
    response: RelayResponse,
  ): AttentionSnapshot => {
    const body = requireOk("getAttentionSnapshot", response);
    const valid = body.contractVersion === 1
      && (body.streamId === null || typeof body.streamId === "string")
      && Number.isSafeInteger(body.revision)
      && Number(body.revision) >= 0
      && typeof body.generatedAt === "string"
      && !Number.isNaN(Date.parse(body.generatedAt))
      && Array.isArray(body.items)
      && Array.isArray(body.tombstones)
      && (body.machines === undefined || Array.isArray(body.machines));
    if (!valid) {
      throw new PushRelayRequestError(
        "getAttentionSnapshot",
        502,
        "relay returned an invalid Activity snapshot",
      );
    }
    return body as unknown as AttentionSnapshot;
  };

  /**
   * Settings/vault change marks ride on the publish response (additive; older
   * relays omit them). They are advisory, so a missing or malformed value is
   * ignored rather than failing the publish. The publish carried this
   * account's token, and marks are dropped if the account changed meanwhile.
   * `accountChanges.accountUserId` is the relay's hash of the issuer and
   * subject, so it can never equal the client's id: comparing the two threw
   * away every mark and left every brain polling on every tick.
   */
  const recordPublishedAccountChangeMarks = (body: unknown, expectedAccountUserId: string): void => {
    if (!isRecord(body) || !isRecord(body.accountChanges)) return;
    const changes = body.accountChanges;
    const mark = (value: unknown): string | null | undefined =>
      value === null ? null : typeof value === "string" && value.length <= 64 ? value : undefined;
    const settings = mark(changes.settings);
    const vault = mark(changes.vault);
    if (args.getAccountUserId?.() !== expectedAccountUserId || settings === undefined || vault === undefined) return;
    recordAccountChangeMarks(expectedAccountUserId, { settings, vault });
  };

  const requireActivityPublishResult = (
    response: RelayResponse,
  ): ActivityPublishResult => {
    const body = requireOk("publishAttention", response);
    const validOptionalCount = (value: unknown): boolean =>
      value === undefined || (Number.isSafeInteger(value) && Number(value) >= 0);
    const validOptionalBoolean = (value: unknown): boolean =>
      value === undefined || typeof value === "boolean";
    if (
      body.ok !== true
      || (
        body.protocol !== undefined
        && (!Number.isSafeInteger(body.protocol) || Number(body.protocol) <= 0)
      )
      || !validOptionalCount(body.revision)
      || !validOptionalCount(body.upserted)
      || !validOptionalCount(body.removed)
      || !validOptionalBoolean(body.unchanged)
      || !validOptionalBoolean(body.suppressed)
      || !validOptionalBoolean(body.itemsTruncated)
      || (body.acks !== undefined && !Array.isArray(body.acks))
    ) {
      throw new PushRelayRequestError(
        "publishAttention",
        502,
        "relay returned an invalid Activity publish result",
      );
    }
    const acknowledgments = (body.acks ?? []).map((value) => {
      if (!isRecord(value)) return null;
      const itemId = typeof value.itemId === "string" ? value.itemId.trim() : "";
      const sourceRevision = Number(value.sourceRevision);
      const seenAt = value.seenAt;
      const dismissedAt = value.dismissedAt;
      if (
        !itemId
        || !Number.isSafeInteger(sourceRevision)
        || sourceRevision < 0
        || (seenAt !== null && typeof seenAt !== "string")
        || (dismissedAt !== null && typeof dismissedAt !== "string")
        || (typeof seenAt === "string" && Number.isNaN(Date.parse(seenAt)))
        || (typeof dismissedAt === "string" && Number.isNaN(Date.parse(dismissedAt)))
      ) {
        return null;
      }
      return { itemId, sourceRevision, seenAt, dismissedAt };
    });
    if (acknowledgments.some((value) => value === null)) {
      throw new PushRelayRequestError(
        "publishAttention",
        502,
        "relay returned an invalid Activity publish result",
      );
    }
    return {
      ok: true,
      ...(body.protocol !== undefined ? { protocol: Number(body.protocol) } : {}),
      ...(body.revision !== undefined ? { revision: Number(body.revision) } : {}),
      ...(body.acks !== undefined
        ? { acks: acknowledgments as ActivityPublishAcknowledgment[] }
        : {}),
      ...(body.upserted !== undefined ? { upserted: Number(body.upserted) } : {}),
      ...(body.removed !== undefined ? { removed: Number(body.removed) } : {}),
      ...(body.unchanged !== undefined ? { unchanged: body.unchanged as boolean } : {}),
      ...(body.suppressed !== undefined ? { suppressed: body.suppressed as boolean } : {}),
      ...(body.itemsTruncated !== undefined
        ? { itemsTruncated: body.itemsTruncated as boolean }
        : {}),
      // Lenient: an unknown or malformed list only means "nothing new".
      ...(Array.isArray(body.features)
        ? { features: body.features.filter((entry): entry is string => typeof entry === "string") }
        : {}),
    };
  };

  const machinePath = (suffix: string): string => {
    const { machineKey } = args.store.getOrCreateIdentity();
    return `/machines/${machineKey}${suffix}`;
  };

  const claimMachine = async (): Promise<void> => {
    if (args.store.isClaimed()) return;
    const { machineKey, machineSecret } = args.store.getOrCreateIdentity();
    const response = await request("POST", `/machines/${machineKey}/claim`, {
      body: { secret: machineSecret },
    });
    // 200 (already claimed with same secret) and 201 (fresh) both mean claimed.
    if (response.ok) {
      args.store.markClaimed();
      return;
    }
    requireOk("claim", response);
  };

  return {
    baseUrl,

    /** Idempotent claim; the relay treats a re-claim with the same secret as a no-op. */
    async claim(): Promise<void> {
      await claimMachine();
    },

    async registerDevice(registration: PushDeviceRegistration): Promise<void> {
      if (registration.pushToStartToken && registration.clearPushToStartToken) {
        throw new Error("Cannot set and clear pushToStartToken together.");
      }
      const body: Record<string, unknown> = {
        bundleId: registration.bundleId,
        apsEnvironment: registration.apsEnvironment,
      };
      if (registration.apnsToken) body.apnsToken = registration.apnsToken;
      if (registration.pushToStartToken) body.pushToStartToken = registration.pushToStartToken;
      if (registration.clearPushToStartToken) body.clearPushToStartToken = true;
      if (registration.platform) body.platform = registration.platform;
      if (registration.deviceName) body.deviceName = registration.deviceName;
      const response = await request("PUT", machinePath(`/devices/${encodeURIComponent(registration.deviceId)}`), {
        body,
        signed: true,
      });
      requireOk("registerDevice", response);
    },

    async unregisterDevice(deviceId: string): Promise<void> {
      const response = await request("DELETE", machinePath(`/devices/${encodeURIComponent(deviceId)}`), {
        signed: true,
      });
      requireOk("unregisterDevice", response);
    },

    async reportLiveActivityToken(report: { deviceId: string; activityId: string; token?: string | null }): Promise<void> {
      const response = await request("POST", machinePath(`/live-activity-tokens`), {
        body: {
          deviceId: report.deviceId,
          activityId: report.activityId,
          token: report.token ?? "",
        },
        signed: true,
      });
      requireOk("reportLiveActivityToken", response);
    },

    async publish(payload: PushRelayPublishPayload): Promise<Record<string, unknown>> {
      const response = await request("POST", machinePath(`/publish`), { body: payload, signed: true });
      return requireOk("publish", response);
    },

    async publishAttention(payload: AttentionRelayPublishPayload): Promise<ActivityPublishResult | null> {
      if (!args.getAccountAccessToken) return null;
      const expectedAccountUserId = args.getAccountUserId?.() ?? undefined;
      if (!expectedAccountUserId) return null;
      // A computer hidden from the account's list stays signed in but
      // publishes no Activity until it is listed again.
      if (isLocalMachineForgotten()) return null;
      await claimMachine();
      const response = await request("POST", machinePath("/attention"), {
        body: payload,
        signed: true,
        accountAuthorized: true,
        expectedAccountUserId,
      });
      if (response.status === 401 && response.body?.error === NO_ACCOUNT_TOKEN_REASONS.signedOut) {
        return null;
      }
      // A removed machine keeps a valid signature and a valid account token —
      // only the roster says it no longer belongs. Raise it as its own terminal
      // error so the publisher stops instead of retrying on every flush.
      const revoked = readMachineRevokedResponse(response.status, response.body);
      if (revoked) {
        throw new PushRelayMachineRevokedError("publishAttention", revoked.revokedAt);
      }
      const result = requireActivityPublishResult(response);
      recordPublishedAccountChangeMarks(response.body, expectedAccountUserId);
      return result;
    },

    async getAttentionSnapshot(
      since = 0,
      streamId?: string | null,
      callOptions?: PushRelayCallOptions,
    ): Promise<AttentionSnapshot | null> {
      if (!args.getAccountAccessToken) return null;
      const expectedAccountUserId = args.getAccountUserId?.() ?? undefined;
      if (!expectedAccountUserId) return null;
      const query = new URLSearchParams({
        since: String(Math.max(0, Math.trunc(since))),
      });
      if (streamId?.trim()) query.set("streamId", streamId.trim());
      // This reader understands message items; older ones never receive them.
      query.set("include", ATTENTION_SNAPSHOT_INCLUDE_MESSAGES);
      const response = await request(
        "GET",
        `/attention/account/snapshot?${query.toString()}`,
        {
          accountAuthorized: true,
          expectedAccountUserId,
          deadlineMs: PUSH_RELAY_FOREGROUND_DEADLINE_MS,
          ...(callOptions?.signal ? { signal: callOptions.signal } : {}),
        },
      );
      if (response.status === 401 && response.body?.error === NO_ACCOUNT_TOKEN_REASONS.signedOut) {
        return null;
      }
      return requireAttentionSnapshot(response);
    },

    async acknowledgeAttention(acknowledgment: {
      itemIds: string[];
      sourceRevisions?: Record<string, number>;
      /**
       * `itemId -> the alertFingerprint the client displayed`. The relay
       * rejects an ack (reporting the id as `stale`) when the stored
       * `alert_fingerprint` differs, so an in-flight bulk ack cannot swallow an
       * alert published after the poll. Items omitted here are unfenced.
       */
      alertFingerprints?: Record<string, string>;
      seenAt?: string;
      dismissedAt?: string | null;
      expectedAccountOwnerId?: string | null;
    }): Promise<ActivityAcknowledgmentRelayResult | null> {
      if (!args.getAccountAccessToken) return null;
      const currentAccountUserId = args.getAccountUserId?.()?.trim() || null;
      const expectedAccountUserId = acknowledgment.expectedAccountOwnerId === undefined
        ? currentAccountUserId
        : acknowledgment.expectedAccountOwnerId?.trim() || null;
      if (expectedAccountUserId !== currentAccountUserId) {
        throw new Error(
          `The ${BRAND.NAME} account changed before the Activity acknowledgment could sync.`,
        );
      }
      if (!currentAccountUserId) return null;
      const response = await request("POST", "/attention/account/ack", {
        body: acknowledgment,
        accountAuthorized: true,
        deadlineMs: PUSH_RELAY_FOREGROUND_DEADLINE_MS,
        expectedAccountUserId: expectedAccountUserId ?? undefined,
      });
      if (response.status === 401 && response.body?.error === NO_ACCOUNT_TOKEN_REASONS.signedOut) {
        return null;
      }
      const body = requireOk("acknowledgeAttention", response);
      if (
        !Array.isArray(body.applied)
        || !body.applied.every((itemId) => typeof itemId === "string")
        || !Array.isArray(body.stale)
        || !body.stale.every((itemId) => typeof itemId === "string")
      ) {
        throw new PushRelayRequestError(
          "acknowledgeAttention",
          502,
          "relay returned an invalid Activity acknowledgment",
        );
      }
      return {
        applied: body.applied,
        stale: body.stale,
      };
    },

    async reportAttentionPresence(presence: AttentionPresence): Promise<void> {
      const expectedAccountUserId = args.getAccountUserId?.() ?? undefined;
      if (!expectedAccountUserId) return;
      const response = await request("POST", "/attention/account/presence", {
        body: presence,
        accountAuthorized: true,
        deadlineMs: PUSH_RELAY_FOREGROUND_DEADLINE_MS,
        expectedAccountUserId,
      });
      if (response.status === 401 && response.body?.error === NO_ACCOUNT_TOKEN_REASONS.signedOut) return;
      requireOk("reportAttentionPresence", response);
    },

    /**
     * Send a push the caller wrote to every phone on the account
     * (`POST /attention/account/notify`). The relay applies the account's
     * notification switches, quiet hours and this machine's mute, and caps an
     * account at 60 an hour: past that it throws `PushRelayNotifyRateLimitedError`
     * with the relay's retry hint.
     */
    async sendAccountNotification(notification: {
      title: string;
      body?: string | null;
      deepLink?: string | null;
      machineKey?: string | null;
      projectSettingsKey?: string | null;
      /** A DAEX scout's push: which setting the relay filters it by (older relays ignore it). */
      kind?: "needs_you" | "message" | null;
    }): Promise<AccountNotificationResult> {
      const expectedAccountUserId = args.getAccountUserId?.() ?? undefined;
      if (!args.getAccountAccessToken || !expectedAccountUserId) {
        throw new PushRelayRequestError("sendAccountNotification", 401, `${BRAND.NAME} account is not signed in`);
      }
      const response = await request("POST", "/attention/account/notify", {
        body: {
          title: notification.title,
          ...(notification.body ? { body: notification.body } : {}),
          ...(notification.deepLink ? { deepLink: notification.deepLink } : {}),
          ...(notification.machineKey ? { machineKey: notification.machineKey } : {}),
          ...(notification.projectSettingsKey ? { projectSettingsKey: notification.projectSettingsKey } : {}),
          ...(notification.kind ? { kind: notification.kind } : {}),
        },
        accountAuthorized: true,
        expectedAccountUserId,
        deadlineMs: PUSH_RELAY_FOREGROUND_DEADLINE_MS,
      });
      if (response.status === 429) {
        const retryAfter = Number(response.body?.retryAfterSeconds);
        throw new PushRelayNotifyRateLimitedError(
          Number.isFinite(retryAfter) && retryAfter > 0 ? Math.ceil(retryAfter) : null,
        );
      }
      const body = requireOk("sendAccountNotification", response);
      const count = (value: unknown): number =>
        Number.isSafeInteger(value) && Number(value) >= 0 ? Number(value) : 0;
      return {
        devices: count(body.devices),
        delivered: count(body.delivered),
        skipped: count(body.skipped),
        failed: count(body.failed),
        remaining: Number.isSafeInteger(body.remaining) ? Number(body.remaining) : null,
      };
    },

    async getAttentionPreferences(
      expectedAccountUserId: string,
    ): Promise<AttentionPreferences | null> {
      const response = await request("GET", "/attention/account/preferences", {
        accountAuthorized: true,
        deadlineMs: PUSH_RELAY_FOREGROUND_DEADLINE_MS,
        expectedAccountUserId,
      });
      if (response.status === 401 && response.body?.error === NO_ACCOUNT_TOKEN_REASONS.signedOut) {
        return null;
      }
      const body = requireOk("getAttentionPreferences", response);
      const preferences = readAttentionPreferenceReceipt(body);
      // An older relay sends no `features`; the answer stays as it was.
      if (!Array.isArray(body.features)) return preferences;
      const relayFeatures = body.features.filter((feature): feature is string => typeof feature === "string");
      // An account that never saved has no document; the features still count.
      return { ...(preferences ?? DEFAULT_ATTENTION_PREFERENCES), relayUpdatedAt: preferences?.relayUpdatedAt ?? null, relayFeatures };
    },

    /** Returns the document as the relay stored it, or null when it sent none. */
    async putAttentionPreferences(
      expectedAccountUserId: string,
      preferences: AttentionPreferences,
    ): Promise<AttentionPreferences | null> {
      // Desktop edits the account scope here. Omitting the device, machine and
      // project overrides lets the relay keep them: each has its own PATCH
      // route, and a whole-document save would put back the copy this window
      // loaded over a change made since.
      const {
        devices: _deviceOverrides,
        machines: _machineOverrides,
        projects: _projectOverrides,
        relayFeatures: _relayFeatures,
        relayUpdatedAt: _relayUpdatedAt,
        ...accountPreferences
      } = preferences;
      const response = await request("PUT", "/attention/account/preferences", {
        body: accountPreferences,
        accountAuthorized: true,
        deadlineMs: PUSH_RELAY_FOREGROUND_DEADLINE_MS,
        expectedAccountUserId,
      });
      if (response.status === 401 && response.body?.error === NO_ACCOUNT_TOKEN_REASONS.signedOut) return null;
      const body = requireOk("putAttentionPreferences", response);
      return readAttentionPreferenceReceipt(body);
    },

    /**
     * Purge every Activity row a machine published and revoke its ability to
     * publish more. Called when the account owner removes the machine: the
     * directory delete only drops the roster row, and without this the removed
     * machine's agents stay in the feed forever (its own key is the only thing
     * the relay's epoch sweep is scoped to).
     *
     * Errors propagate deliberately. A partial removal — roster row gone,
     * Activity left behind — must reach the user, not be swallowed into a
     * success message beside a feed that still lists the machine.
     */
    async purgeAccountMachineActivity(
      expectedAccountUserId: string,
      machineKey: string,
    ): Promise<void> {
      const trimmedMachineKey = machineKey.trim();
      if (!trimmedMachineKey) {
        throw new PushRelayRequestError(
          "purgeAccountMachineActivity",
          400,
          "a machine key is required to purge Activity",
        );
      }
      const response = await request(
        "DELETE",
        `/attention/account/machines/${encodeURIComponent(trimmedMachineKey)}`,
        {
          accountAuthorized: true,
          expectedAccountUserId,
          deadlineMs: PUSH_RELAY_FOREGROUND_DEADLINE_MS,
        },
      );
      // Already purged (or never published) is the desired end state, not a
      // failure — removing a machine twice must not report an error.
      if (response.status === 404) return;
      requireOk("purgeAccountMachineActivity", response);
    },

    async putActivityMachinePreferences(
      expectedAccountUserId: string,
      machineKey: string,
      partial: AttentionScopePatch,
    ): Promise<AttentionPreferences | null> {
      const response = await request(
        "PATCH",
        `/attention/account/preferences/machines/${encodeURIComponent(machineKey)}`,
        {
          body: partial,
          accountAuthorized: true,
          expectedAccountUserId,
          deadlineMs: PUSH_RELAY_FOREGROUND_DEADLINE_MS,
        },
      );
      if (response.status === 401 && response.body?.error === NO_ACCOUNT_TOKEN_REASONS.signedOut) {
        return null;
      }
      const body = requireOk("putActivityMachinePreferences", response);
      return readAttentionPreferenceReceipt(body);
    },

    /** The account's phones and tablets (display fields only, never tokens). */
    async listAttentionDevices(
      expectedAccountUserId: string,
    ): Promise<AttentionAccountDevice[]> {
      const response = await request("GET", "/attention/account/devices", {
        accountAuthorized: true,
        expectedAccountUserId,
        deadlineMs: PUSH_RELAY_FOREGROUND_DEADLINE_MS,
      });
      return parseAttentionAccountDevices(requireOk("listAttentionDevices", response));
    },

    /** One phone's override, merged by the relay into `preferences.devices[deviceId]`. */
    async putAttentionDevicePreferences(
      expectedAccountUserId: string,
      deviceId: string,
      partial: AttentionScopePatch,
    ): Promise<AttentionPreferences | null> {
      const response = await request(
        "PATCH",
        `/attention/account/preferences/devices/${encodeURIComponent(deviceId)}`,
        {
          body: partial,
          accountAuthorized: true,
          expectedAccountUserId,
          deadlineMs: PUSH_RELAY_FOREGROUND_DEADLINE_MS,
        },
      );
      const body = requireOk("putAttentionDevicePreferences", response);
      return readAttentionPreferenceReceipt(body);
    },

    /**
     * Name one phone on the account, or clear its name with `null`. The relay
     * cleans and stores it in `preferences.devices[deviceId].customName` (the
     * phone's other overrides stay) and answers 404 for a phone the account
     * has not registered. Returns the stored name and the stored document.
     */
    async renameAttentionDevice(
      expectedAccountUserId: string,
      deviceId: string,
      customName: string | null,
    ): Promise<{ customName: string | null; preferences: AttentionPreferences | null }> {
      const response = await request(
        "PATCH",
        `/attention/account/preferences/devices/${encodeURIComponent(deviceId)}`,
        {
          body: { customName },
          accountAuthorized: true,
          expectedAccountUserId,
          deadlineMs: PUSH_RELAY_FOREGROUND_DEADLINE_MS,
        },
      );
      const preferences = readAttentionPreferenceReceipt(requireOk("renameAttentionDevice", response));
      return { customName: storedAttentionDeviceCustomName(preferences, deviceId), preferences };
    },

    /**
     * One project's override, merged by the relay into
     * `preferences.projects[projectId]` (keyed by the machine-independent id).
     * An older relay has no route and answers 404; that surfaces as an error.
     */
    async putAttentionProjectPreferences(
      expectedAccountUserId: string,
      projectId: string,
      partial: AttentionScopePatch,
    ): Promise<AttentionPreferences | null> {
      const response = await request(
        "PATCH",
        `/attention/account/preferences/projects/${encodeURIComponent(projectId)}`,
        {
          body: partial,
          accountAuthorized: true,
          expectedAccountUserId,
          deadlineMs: PUSH_RELAY_FOREGROUND_DEADLINE_MS,
        },
      );
      const body = requireOk("putAttentionProjectPreferences", response);
      return readAttentionPreferenceReceipt(body);
    },

    /**
     * Mute or unmute one chat's alerts on every device. Account-wide, so it
     * works the same for a chat on any machine.
     */
    async setAttentionSessionMuted(
      expectedAccountUserId: string,
      sessionId: string,
      muted: boolean,
    ): Promise<AttentionPreferences | null> {
      const response = await request(
        "PATCH",
        `/attention/account/preferences/sessions/${encodeURIComponent(sessionId)}`,
        {
          body: { muted },
          accountAuthorized: true,
          expectedAccountUserId,
          deadlineMs: PUSH_RELAY_FOREGROUND_DEADLINE_MS,
        },
      );
      return readAttentionPreferenceReceipt(requireOk("setAttentionSessionMuted", response));
    },

    /**
     * Read account settings changed after `since`.
     *
     * Returns `null` — never an empty page — when this machine has no account
     * token. The two answers mean opposite things to the caller: "nothing
     * changed" lets it advance its cursor, while "I could not ask" must leave
     * the cursor and the cache exactly where they were.
     */
    async getAccountSettings(options?: {
      since?: string | null;
      scope?: string | null;
    }): Promise<AccountSettingsPage | null> {
      const result = await accountRequest("getAccountSettings", "GET", "/attention/account/settings", {
        query: { since: options?.since, scope: options?.scope },
      });
      if (!result.asked) return null;
      const body = result.body;
      return {
        settings: Array.isArray(body.settings)
          ? body.settings.map(decodeAccountSettingRecord).filter((row): row is AccountSettingRecord => row !== null)
          : [],
        cursor: typeof body.cursor === "string" ? body.cursor : null,
        truncated: body.truncated === true,
      };
    },

    /**
     * Upload a batch. Returns `null` when there was no token to ask with, so an
     * offline machine keeps its queue instead of believing it flushed.
     */
    async putAccountSettings(
      settings: AccountSettingWrite[],
      deviceId: string | null,
    ): Promise<{ updatedAt: string | null; results?: AccountWriteResult<AccountSettingRecord>[] } | null> {
      if (!args.getAccountAccessToken) return null;
      if (!(args.getAccountUserId?.() ?? undefined)) return null;
      if (!settings.length) return { updatedAt: null };
      const result = await accountRequest("putAccountSettings", "PUT", "/attention/account/settings", {
        // `itemResults`: answer per item and refuse a write older than the
        // stored row (`writtenAt`, corrected by `sentAt`). An older relay
        // ignores both and answers the whole batch.
        body: { settings, ...(deviceId ? { deviceId } : {}), itemResults: true, sentAt: new Date().toISOString() },
      });
      if (!result.asked) return null;
      const results = decodeAccountWriteResults(result.body.results, settings.length, decodeAccountSettingRecord);
      return {
        updatedAt: typeof result.body.updatedAt === "string" ? result.body.updatedAt : null,
        ...(results ? { results } : {}),
      };
    },

    /**
     * The way out. A reset that cannot reach the account is not a reset.
     * With `writtenAt`, a relay that has a newer row answers `stale` with it.
     */
    async deleteAccountSetting(
      scope: string,
      key: string,
      options?: { writtenAt?: string | null; deviceId?: string | null },
    ): Promise<boolean | AccountStaleDelete<AccountSettingRecord> | null> {
      const result = await accountRequest(
        "deleteAccountSetting",
        "DELETE",
        `/attention/account/settings/${encodeURIComponent(scope)}/${encodeURIComponent(key)}`,
        { allowStatuses: [404, 409], query: staleCheckQuery(options?.writtenAt, options?.deviceId) },
      );
      if (!result.asked) return null;
      // Already gone is the desired end state, not a failure.
      if (result.status === 404) return false;
      if (result.status === 409) {
        return readStaleDelete("deleteAccountSetting", result.body, decodeAccountSettingRecord);
      }
      return result.body.deleted === true;
    },

    /**
     * Read vault items changed after `since`.
     *
     * `null` means this machine had no account token to ask with — or that the
     * relay has no encryption key and failed closed — which is not the same
     * answer as an empty page and must not advance a cursor.
     */
    async getAccountVault(options?: {
      since?: string | null;
      scope?: string | null;
    }): Promise<AccountVaultPage | null> {
      const result = await accountRequest("getAccountVault", "GET", "/attention/account/vault", {
        query: { since: options?.since, scope: options?.scope },
        couldNotAsk: [503],
      });
      if (!result.asked) return null;
      const body = result.body;
      return {
        items: Array.isArray(body.items)
          ? body.items.map(decodeAccountVaultItem).filter((row): row is AccountVaultItem => row !== null)
          : [],
        cursor: typeof body.cursor === "string" ? body.cursor : null,
        truncated: body.truncated === true,
      };
    },

    async putAccountVault(
      items: AccountVaultWrite[],
      deviceId: string | null,
    ): Promise<{ updatedAt: string | null; results?: AccountWriteResult<AccountVaultItem>[] } | null> {
      if (!args.getAccountAccessToken) return null;
      if (!(args.getAccountUserId?.() ?? undefined)) return null;
      if (!items.length) return { updatedAt: null };
      const result = await accountRequest("putAccountVault", "PUT", "/attention/account/vault", {
        // See putAccountSettings: per-item answers and the stale-write check.
        body: { items, ...(deviceId ? { deviceId } : {}), itemResults: true, sentAt: new Date().toISOString() },
        couldNotAsk: [503],
      });
      if (!result.asked) return null;
      const results = decodeAccountWriteResults(result.body.results, items.length, decodeAccountVaultItem);
      return {
        updatedAt: typeof result.body.updatedAt === "string" ? result.body.updatedAt : null,
        ...(results ? { results } : {}),
      };
    },

    /**
     * Change which computers these vault items are for. `null`: this machine
     * could not ask. `"unsupported"`: a relay that does not know it yet.
     * `"stale"`: the items kept changing under it; try again.
     */
    async putAccountVaultWhere(
      items: ReadonlyArray<{ scope: string; kind: AccountVaultItemKind; key: string }>,
      change: AccountVaultWhereChange,
    ): Promise<"ok" | "unsupported" | "stale" | null> {
      const result = await accountRequest("putAccountVaultWhere", "PUT", "/attention/account/vault/where", {
        body: { items, ...change },
        couldNotAsk: [503],
        allowStatuses: [404, 409],
      });
      if (!result.asked) return null;
      return result.status === 404 ? "unsupported" : result.status === 409 ? "stale" : "ok";
    },

    /**
     * Passwords: one page of sealed items (opaque here, as on the relay).
     * `null` means this machine could not ask (signed out, relay unavailable).
     */
    async getPasswordItems(options?: { since?: string | null }): Promise<PasswordRelayPage | null> {
      const result = await accountRequest("getPasswordItems", "GET", "/attention/account/passwords/items", {
        query: { since: options?.since },
        couldNotAsk: [503],
      });
      if (!result.asked) return null;
      const body = result.body;
      const items: PasswordRelayItem[] = [];
      for (const raw of Array.isArray(body.items) ? body.items : []) {
        const row = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : null;
        if (!row || typeof row.id !== "string" || typeof row.revision !== "string") continue;
        items.push({
          id: row.id,
          ciphertext: typeof row.ciphertext === "string" ? row.ciphertext : null,
          revision: row.revision,
          deleted: row.deleted === true,
        });
      }
      return {
        items,
        cursor: typeof body.cursor === "string" ? body.cursor : null,
        truncated: body.truncated === true,
        epoch: typeof body.epoch === "number" ? body.epoch : null,
      };
    },

    /** Passwords: write sealed items; each answer is ok, stale (with the stored revision) or invalid. */
    async putPasswordItems(
      items: PasswordRelayWrite[],
      deviceId: string | null,
    ): Promise<PasswordRelayWriteResult[] | null> {
      if (!items.length) return [];
      const result = await accountRequest("putPasswordItems", "PUT", "/attention/account/passwords/items", {
        body: { items, ...(deviceId ? { deviceId } : {}) },
        couldNotAsk: [503],
      });
      if (!result.asked) return null;
      const out: PasswordRelayWriteResult[] = [];
      for (const raw of Array.isArray(result.body.results) ? result.body.results : []) {
        const row = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : null;
        if (!row || typeof row.id !== "string") continue;
        const status = row.status === "ok" || row.status === "stale" || row.status === "stale_key" ? row.status : "invalid";
        out.push({ id: row.id, status, revision: typeof row.revision === "string" ? row.revision : null });
      }
      return out;
    },

    /**
     * Passwords: this account's vault key (made on first use), or a fresh one
     * after a reset. The key never goes to a log; callers keep it in memory
     * or in this machine's own encrypted store.
     */
    async requestPasswordKey(
      args2: { deviceId: string; machineKind: PasswordMachineKind; reset?: boolean },
    ): Promise<{ dek: string; epoch: number } | null> {
      const result = await accountRequest(
        args2.reset ? "resetPasswordKey" : "requestPasswordKey",
        "POST",
        args2.reset ? "/attention/account/passwords/reset" : "/attention/account/passwords/key",
        {
          body: { deviceId: args2.deviceId, machineKind: args2.machineKind, ...(args2.reset ? { confirm: "reset" } : {}) },
          couldNotAsk: [503],
        },
      );
      if (!result.asked) return null;
      const dek = result.body.dek;
      const epoch = result.body.epoch;
      return typeof dek === "string" && typeof epoch === "number" ? { dek, epoch } : null;
    },

    /** Passwords: the last times this account's vault key was handed out. */
    async getPasswordKeyReleases(): Promise<Array<{ deviceId: string; machineKind: string; at: string }> | null> {
      const result = await accountRequest("getPasswordKeyReleases", "GET", "/attention/account/passwords/releases", {
        couldNotAsk: [503],
      });
      if (!result.asked) return null;
      return (Array.isArray(result.body.releases) ? result.body.releases : [])
        .filter((row): row is { deviceId: string; machineKind: string; at: string } =>
          Boolean(row) && typeof (row as Record<string, unknown>).deviceId === "string"
          && typeof (row as Record<string, unknown>).at === "string")
        .map((row) => ({ deviceId: row.deviceId, machineKind: String(row.machineKind), at: row.at }));
    },

    /**
     * Revoking has to work from any machine, including one you no longer have.
     * With `writtenAt`, a relay that has a newer row answers `stale` with it;
     * with `ifRevision`, one whose row moved past that revision does.
     */
    async deleteAccountVaultItem(
      scope: string,
      kind: string,
      key: string,
      options?: { writtenAt?: string | null; deviceId?: string | null; ifRevision?: string | null },
    ): Promise<boolean | AccountStaleDelete<AccountVaultItem> | null> {
      const ifRevision = options?.ifRevision?.trim() || null;
      const query = {
        ...staleCheckQuery(options?.writtenAt, options?.deviceId),
        // The relay lets this device's own last write through, so it needs the id.
        ...(ifRevision ? { ifRevision, ...(options?.deviceId ? { deviceId: options.deviceId } : {}) } : {}),
      };
      const result = await accountRequest(
        "deleteAccountVaultItem",
        "DELETE",
        `/attention/account/vault/${encodeURIComponent(scope)}/${encodeURIComponent(kind)}/${encodeURIComponent(key)}`,
        { couldNotAsk: [503], allowStatuses: [404, 409], query: Object.keys(query).length ? query : undefined },
      );
      if (!result.asked) return null;
      if (result.status === 404) return false;
      if (result.status === 409) return readStaleDelete("deleteAccountVaultItem", result.body, decodeAccountVaultItem);
      return result.body.deleted === true;
    },

    async health(): Promise<PushRelayHealth> {
      const response = await request("GET", "/health");
      const body = response.body ?? {};
      return {
        ok: response.ok && body.ok === true,
        apnsConfigured: body.apnsConfigured === true,
      };
    },
  };
}

export type PushRelayClient = ReturnType<typeof createPushRelayClient>;
