import { logActivityRelayFailure } from "./logging";
import { trustedHttpsOrigin } from "./trustedOrigin";

/**
 * The slice of the Worker env this hand-off needs. Declared here rather than
 * imported from `directory.ts` so the relay call has no dependency on the
 * routing module that uses it.
 */
export type ActivityRelayEnv = {
  /**
   * Push relay origin. The relay is a different worker over a different D1, so
   * machine membership changes have to be forwarded to it explicitly: it owns
   * the Activity feed and the roster of machines allowed to publish into it.
   */
  PUSH_RELAY_URL?: string;
  /**
   * Required service binding to the relay. A workers.dev fetch from one Worker
   * to another in the same account is refused (error 1042), so there is no
   * public-URL fallback.
   */
  ACTIVITY_RELAY: { fetch: typeof fetch };
  /**
   * REQUIRED. Shared secret proving to the relay that a machine membership
   * change came from this worker and not from a machine holding an account
   * token.
   */
  DIRECTORY_AUTH_SECRET?: string;
};

/** Options a caller (or a test) can inject around the relay hand-off. */
export type ActivityRelayOptions = {
  /** Replaces the `ACTIVITY_RELAY` binding (tests). */
  fetchImpl?: typeof fetch;
  retryDelayMs?: number;
};

export type ActivityRelayOutcome =
  | { ok: true }
  | { ok: false; reason: string };

/**
 * The relay is addressed by origin and the paths below are appended to it, so
 * a configured value that carries one is trusted for its origin rather than
 * refused — the one way this differs from the CORS allow-list.
 */
function trustedActivityRelayBaseUrl(env: Pick<ActivityRelayEnv, "PUSH_RELAY_URL">): string | null {
  return trustedHttpsOrigin(env.PUSH_RELAY_URL);
}

const MACHINE_DELETE_QUERIES = {
  purge: "",
  remove: "?signOut=1",
  remove_cloud: "?signOut=1&cloud=1",
  forget: "?revoke=0",
  block: "?block=1",
} as const;

/**
 * Forward a machine membership change to the push relay.
 *
 * Two credentials travel together, and they answer different questions:
 *
 * - The caller's already-verified bearer token says WHICH ACCOUNT this is for.
 *   The relay re-verifies it and derives its own account id from it, so this
 *   worker can never act on an account it was not called for.
 * - `x-ade-directory-auth` says THIS CAME FROM THE DIRECTORY. A removed machine
 *   keeps a valid account token by design (that is the whole premise of the
 *   revocation tables), so the token alone cannot authorize un-revoking a
 *   machine — otherwise the removed machine clears its own revocation and
 *   resumes publishing. Only the directory knows this secret.
 *
 * The secret is required for both operations rather than only the re-pair, so a
 * half-configured deployment fails loudly on the first machine removal instead
 * of silently leaving the security-critical route unauthenticated. It is sent
 * over the `ACTIVITY_RELAY` service binding too, because a binding carries no
 * attestable provenance marker the relay could check on its own.
 *
 * A failure here is never swallowed: it is logged, retried once, and returned
 * so the caller can report it.
 */
export async function callActivityRelay(
  request: Request,
  env: ActivityRelayEnv,
  args: {
    /**
     * `purge`: Activity out, and the relay blocks the key when this account
     * had it. `remove`: the same, and the key is signed out, so the relay's
     * vault, settings and passwords refuse a request that names it.
     * Tokens issued before it are asked to renew there too.
     * `remove_cloud`: a deleted DAEX Cloud computer, signed out the same way;
     * the account's other tokens stay as they are.
     * `forget`: Activity out, nothing blocked (the machine stays signed in).
     * `restore`: the deliberate re-pair clears the block.
     * `block`: Activity out and blocked, NOT signed out ("Sign out and wipe"
     * before its receipt: the computer still has to collect its wipe).
     */
    operation: "purge" | "remove" | "remove_cloud" | "forget" | "restore" | "block";
    machineKey: string;
    correlationId: string;
    options: ActivityRelayOptions;
  },
): Promise<ActivityRelayOutcome> {
  const baseUrl = trustedActivityRelayBaseUrl(env);
  if (!baseUrl) return { ok: false, reason: "activity relay is not configured" };
  const directoryAuth = env.DIRECTORY_AUTH_SECRET?.trim();
  if (!directoryAuth) {
    return { ok: false, reason: "directory relay authentication is not configured" };
  }
  const authorization = request.headers.get("authorization");
  if (!authorization) return { ok: false, reason: "missing caller authorization" };
  const path = `/attention/account/machines/${encodeURIComponent(args.machineKey)}`;
  const url = args.operation === "restore"
    ? `${baseUrl}${path}/pairing`
    : `${baseUrl}${path}${MACHINE_DELETE_QUERIES[args.operation]}`;
  // Typed required and checked by the deploy preflight, but a Worker without
  // the binding must fail closed here, not throw.
  const fetchImpl = args.options.fetchImpl
    ?? ("ACTIVITY_RELAY" in env ? env.ACTIVITY_RELAY.fetch.bind(env.ACTIVITY_RELAY) : undefined);
  if (!fetchImpl) return { ok: false, reason: "activity relay binding is not configured" };
  const outcome = await sendToRelay(fetchImpl, url, {
    method: args.operation === "restore" ? "POST" : "DELETE",
    headers: {
      accept: "application/json",
      authorization,
      "x-ade-directory-auth": directoryAuth,
      "x-ade-correlation-id": args.correlationId,
    },
  }, args.options.retryDelayMs);
  if (!outcome.ok) {
    logActivityRelayFailure({
      correlationId: args.correlationId,
      operation: args.operation,
      machineKey: args.machineKey,
      reason: outcome.reason,
      attempts: 2,
    });
  }
  return outcome;
}

/**
 * One request to the relay, retried once on a network error, a 5xx or a 429.
 * Any other refusal (a rejected token, a refused request) will not heal on a
 * retry, so it answers at once.
 */
async function sendToRelay(
  fetchImpl: typeof fetch,
  url: string,
  init: { method: string; headers: Record<string, string> },
  retryDelay: number | undefined,
): Promise<ActivityRelayOutcome> {
  const retryDelayMs = Math.max(0, retryDelay ?? 250);
  let reason = "activity relay is unreachable";
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    if (attempt > 1 && retryDelayMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, retryDelayMs));
    }
    try {
      const response = await fetchImpl(url, {
        ...init,
        // "manual", not "error": the Workers runtime rejects "error" outright
        // ("won't be implemented since it does not make sense at the edge"),
        // so every restore and purge threw and the directory answered 503.
        // A 3xx then arrives as a non-ok response below, so a redirect is
        // still never followed with the caller's token on it.
        redirect: "manual",
      });
      await response.body?.cancel().catch(() => {});
      if (response.ok) return { ok: true };
      reason = `activity relay returned ${response.status}`;
      if (response.status < 500 && response.status !== 429) break;
    } catch (error) {
      reason = error instanceof Error ? error.message : String(error);
    }
  }
  return { ok: false, reason };
}

/**
 * Tell the push relay that a wiped computer is signed out now
 * (`DELETE /directory/accounts/<userId>/machines/<key>` there). Its removal
 * only blocked the key (`block`), and the receipt that ends it has no account
 * token, so only the directory's secret travels.
 */
export async function signOutRelayMachine(
  env: RelayAccountPurgeEnv,
  userId: string,
  machineKey: string,
): Promise<ActivityRelayOutcome> {
  return await sendDirectoryDelete(env, `/directory/accounts/${encodeURIComponent(userId)}/machines/${encodeURIComponent(machineKey)}`);
}

/** The slice of the env an account purge needs. The binding may be missing; the purge then fails closed. */
export type RelayAccountPurgeEnv = {
  PUSH_RELAY_URL?: string;
  ACTIVITY_RELAY?: { fetch: typeof fetch };
  DIRECTORY_AUTH_SECRET?: string;
};

/**
 * Remove a deleted account's vault and settings from the push relay
 * (`DELETE /directory/accounts/<userId>` there). The relay owns those tables in
 * its own D1, so the directory asks it.
 *
 * Only `x-ade-directory-auth` travels: a deleted account has no token, and the
 * relay deletes for whichever account the path names, so the secret is the
 * whole authorization. The relay's delete is safe to repeat. A failure is
 * returned, never swallowed, so the caller can answer Clerk with an error and
 * Clerk delivers the deletion again.
 */
export async function purgeRelayAccountData(
  env: RelayAccountPurgeEnv,
  userId: string,
): Promise<ActivityRelayOutcome> {
  return await sendDirectoryDelete(env, `/directory/accounts/${encodeURIComponent(userId)}`);
}

async function sendDirectoryDelete(env: RelayAccountPurgeEnv, path: string): Promise<ActivityRelayOutcome> {
  const baseUrl = trustedActivityRelayBaseUrl(env);
  if (!baseUrl) return { ok: false, reason: "activity relay is not configured" };
  const directoryAuth = env.DIRECTORY_AUTH_SECRET?.trim();
  if (!directoryAuth) return { ok: false, reason: "directory relay authentication is not configured" };
  const relay = env.ACTIVITY_RELAY;
  if (!relay) return { ok: false, reason: "activity relay binding is not configured" };
  return await sendToRelay(relay.fetch.bind(relay), `${baseUrl}${path}`, {
    method: "DELETE",
    headers: { accept: "application/json", "x-ade-directory-auth": directoryAuth },
  }, undefined);
}
