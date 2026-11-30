/**
 * The server's copy of each user's sign-ins: one sealed record per user and
 * provider, in whatever store the app already has.
 *
 * - Sealed with AES-256-GCM under a key derived from the app's secret. The
 *   storage key is bound in as associated data, so a record copied to another
 *   user's key fails to open.
 * - Storage keys hold a SHA-256 of the user ID, never the ID or an email.
 * - The vault is the only refresher. A ChatGPT refresh token rotates on use, so
 *   two refreshers would sign each other out. Refreshes, saves and sign-outs of
 *   one sign-in run one at a time in this process, and across processes when
 *   the storage has `lock`.
 * - A refresh OpenAI refuses for good leaves a signed-out record that keeps the
 *   issued client ID, so the user's next sign-in reuses their registration.
 */

import { refreshCodexCredential, revokeCodexCredential } from "./codexAuth.js";
import { ConnectError } from "./errors.js";
import { isCursorUsable, parseConnectCredential, signInStatus } from "./credentials.js";
import { CONNECT_PROVIDERS, connectProvider } from "./providers.js";
import type {
  CodexCredential,
  ConnectCredential,
  ConnectProviderId,
  ConnectSignInStatus,
  CursorCredential,
} from "./types.js";
import { deriveAesKey, openText, sealText, sha256Hex } from "./webCrypto.js";

/** Plug in any key-value store: a database table, Redis, KV, files. */
export interface ConnectStorage {
  get(key: string): Promise<string | null>;
  set(key: string, value: string, options?: { ttlMs?: number }): Promise<void>;
  delete(key: string): Promise<void>;
  /**
   * Optional: run `fn` while holding `key` across every server instance. Add it
   * when more than one process serves the same users; without it, refreshes are
   * serialized only inside one process.
   */
  lock?<T>(key: string, fn: () => Promise<T>): Promise<T>;
}

/** An in-memory store, for development and tests. Lost on restart. */
export function memoryStorage(): ConnectStorage {
  const rows = new Map<string, { value: string; expiresAt: number | null }>();
  return {
    async get(key) {
      const row = rows.get(key);
      if (!row) return null;
      if (row.expiresAt !== null && row.expiresAt <= Date.now()) {
        rows.delete(key);
        return null;
      }
      return row.value;
    },
    async set(key, value, options) {
      rows.set(key, { value, expiresAt: options?.ttlMs ? Date.now() + options.ttlMs : null });
    },
    async delete(key) {
      rows.delete(key);
    },
  };
}

export type ConnectVaultOptions = {
  storage: ConnectStorage;
  /** At least 32 bytes, kept in the server's secrets. Changing it makes stored sign-ins unreadable. */
  secret: string | Uint8Array;
  /** Refresh a ChatGPT token this long before it expires. Default 5 minutes. */
  refreshAheadMs?: number;
  fetch?: typeof fetch;
};

export type ConnectVault = {
  save(userId: string, credential: ConnectCredential): Promise<void>;
  load(userId: string, provider: ConnectProviderId): Promise<ConnectCredential | null>;
  /**
   * Forget a sign-in. ChatGPT sign-ins are also revoked at OpenAI unless
   * `revoke: false`; `revoked` says whether OpenAI confirmed it (null when not
   * asked or nothing to revoke).
   */
  remove(userId: string, provider: ConnectProviderId, options?: { revoke?: boolean }): Promise<{ revoked: boolean | null }>;
  /** What the app may show, for every provider. Never contains a secret. */
  status(userId: string): Promise<ConnectSignInStatus[]>;
  /**
   * A credential that is safe to use right now: refreshed first when close to
   * expiry (or when `forceRefresh`), and saved before it is returned.
   */
  fresh(userId: string, provider: "codex", options?: { forceRefresh?: boolean }): Promise<CodexCredential>;
  fresh(userId: string, provider: "cursor", options?: { forceRefresh?: boolean }): Promise<CursorCredential>;
  fresh(userId: string, provider: ConnectProviderId, options?: { forceRefresh?: boolean }): Promise<ConnectCredential>;
  /** The saved registration for a returning ChatGPT user, for `startCodexSignIn({ reauth })`. */
  codexReauth(userId: string): Promise<{ clientId: string; idTokenHint?: string; loginHint?: string } | undefined>;
  /** Short-lived sealed values (pending sign-ins). */
  putTemporary(id: string, value: unknown, ttlMs: number): Promise<void>;
  readTemporary<T>(id: string): Promise<T | null>;
  deleteTemporary(id: string): Promise<void>;
};

const PREFIX = "daex-connect/v1";
/** A refresh holds its sign-in's queue; a hung token endpoint must not hold sign-out with it. */
const REFRESH_TIMEOUT_MS = 30_000;

export function createConnectVault(options: ConnectVaultOptions): ConnectVault {
  const { storage } = options;
  const refreshAheadMs = options.refreshAheadMs ?? 5 * 60 * 1000;
  const keyPromise = deriveAesKey(options.secret, "vault");
  /** The tail of each sign-in's queue: refreshes, saves and sign-outs run one at a time. */
  const queues = new Map<string, Promise<unknown>>();
  /** A refresh that is queued or running, so concurrent callers share it. */
  const refreshing = new Map<string, Promise<CodexCredential>>();
  /**
   * A refreshed credential whose save failed. Its refresh token is the only
   * live one (the old one was spent), so it is kept and saved again later
   * rather than lost. In this process only, with the refresh token it replaced,
   * so a sign-out or a new sign-in made elsewhere wins over it.
   */
  const unsaved = new Map<string, { credential: CodexCredential; replaced: string }>();

  /**
   * Inside the sign-in's queue: retry a failed save, but only while storage
   * still holds the record that refresh started from. Anything else (deleted,
   * replaced) means a sign-out or a new sign-in landed, and the copy is dropped.
   */
  const flushUnsaved = async (storageKey: string): Promise<CodexCredential | undefined> => {
    const pending = unsaved.get(storageKey);
    if (!pending) return undefined;
    let stored: ConnectCredential | null;
    try {
      stored = await read(storageKey);
    } catch {
      // Storage still failing: the copy holds the only live refresh token, keep it.
      return pending.credential;
    }
    if (stored?.provider !== "codex" || stored.refreshToken !== pending.replaced) {
      unsaved.delete(storageKey);
      return undefined;
    }
    try {
      await write(storageKey, pending.credential);
      unsaved.delete(storageKey);
    } catch {
      // Still unsaved; the next access tries again.
    }
    return pending.credential;
  };

  /** The current record: a checked unsaved copy first, else storage. Every reader uses this. */
  const readCurrent = async (storageKey: string): Promise<ConnectCredential | null> => {
    if (unsaved.has(storageKey)) {
      const pending = await serial(storageKey, () => flushUnsaved(storageKey));
      if (pending) return pending;
    }
    return read(storageKey);
  };

  const credentialKey = async (userId: string, provider: ConnectProviderId): Promise<string> => {
    if (typeof userId !== "string" || userId.length === 0) {
      throw new ConnectError("invalid_request", "A user ID is required.");
    }
    return `${PREFIX}/cred/${provider}/${await sha256Hex(userId)}`;
  };

  const write = async (storageKey: string, credential: ConnectCredential): Promise<void> => {
    await storage.set(storageKey, await sealText(await keyPromise, JSON.stringify(credential), storageKey));
  };

  const read = async (storageKey: string): Promise<ConnectCredential | null> => {
    const sealed = await storage.get(storageKey);
    if (!sealed) return null;
    let plain: string;
    try {
      plain = await openText(await keyPromise, sealed, storageKey);
    } catch (cause) {
      throw new ConnectError("invalid_credential", "A stored sign-in could not be opened (wrong secret or a moved record).", { cause });
    }
    return parseConnectCredential(JSON.parse(plain));
  };

  /**
   * Run `fn` after every earlier write to this sign-in in this process, and
   * under `storage.lock` (when given) across processes. A refresh therefore
   * reads the record only after a sign-out or a new sign-in has landed.
   */
  const serial = <T>(storageKey: string, fn: () => Promise<T>): Promise<T> => {
    const previous = queues.get(storageKey) ?? Promise.resolve();
    const run = previous.catch(() => undefined).then(() => (storage.lock ? storage.lock(`${storageKey}/lock`, fn) : fn()));
    const tail = run.catch(() => undefined);
    queues.set(storageKey, tail);
    void tail.then(() => {
      if (queues.get(storageKey) === tail) queues.delete(storageKey);
    });
    return run;
  };

  const refreshCodex = (storageKey: string, force: boolean): Promise<CodexCredential> => {
    const pending = refreshing.get(storageKey);
    if (pending) return pending;
    const job = serial(storageKey, async () => {
      // Read inside the queue: a sign-out, a new sign-in or another instance's
      // refresh may have landed since the caller looked.
      const current = (await flushUnsaved(storageKey)) ?? (await read(storageKey));
      if (!current || current.provider !== "codex") {
        throw new ConnectError("not_signed_in", "ChatGPT is not connected.", { provider: "codex" });
      }
      if (current.signedOut) {
        throw new ConnectError("sign_in_required", "The ChatGPT sign-in ended. Sign in again.", { provider: "codex" });
      }
      const due = current.expiresAt - Date.now() <= refreshAheadMs;
      if (!due && !force) return current;
      try {
        const timeout = AbortSignal.timeout(REFRESH_TIMEOUT_MS);
        let next: CodexCredential;
        try {
          next = await refreshCodexCredential(current, { fetch: options.fetch, signal: timeout });
        } catch (error) {
          if (!timeout.aborted) throw error;
          throw new ConnectError("provider_unavailable", "OpenAI's sign-in service did not answer in time.", { provider: "codex", retryable: true, cause: error });
        }
        try {
          await write(storageKey, next);
        } catch {
          // Compare against the token storage actually holds: after a second
          // failed save in a row that is still the first one, not `current`.
          unsaved.set(storageKey, { credential: next, replaced: unsaved.get(storageKey)?.replaced ?? current.refreshToken });
        }
        return next;
      } catch (error) {
        if (error instanceof ConnectError && error.code === "sign_in_required") {
          const ended: CodexCredential = { ...current, accessToken: "", refreshToken: "", signedOut: true };
          await write(storageKey, ended);
        }
        throw error;
      }
    }).finally(() => refreshing.delete(storageKey));
    refreshing.set(storageKey, job);
    return job;
  };

  async function fresh(userId: string, provider: "codex", freshOptions?: { forceRefresh?: boolean }): Promise<CodexCredential>;
  async function fresh(userId: string, provider: "cursor", freshOptions?: { forceRefresh?: boolean }): Promise<CursorCredential>;
  async function fresh(userId: string, provider: ConnectProviderId, freshOptions?: { forceRefresh?: boolean }): Promise<ConnectCredential>;
  async function fresh(userId: string, provider: ConnectProviderId, freshOptions?: { forceRefresh?: boolean }): Promise<ConnectCredential> {
    const storageKey = await credentialKey(userId, provider);
    const credential = await readCurrent(storageKey);
    if (!credential) {
      throw new ConnectError("not_signed_in", `${connectProvider(provider).name} is not connected.`, { provider });
    }
    if (credential.signedOut) {
      throw new ConnectError("sign_in_required", "This sign-in ended. Sign in again.", { provider });
    }
    if (credential.provider === "cursor") {
      if (!isCursorUsable(credential)) {
        throw new ConnectError("sign_in_required", "The Cursor sign-in expired. Sign in again.", { provider });
      }
      return credential;
    }
    const due = credential.expiresAt - Date.now() <= refreshAheadMs;
    return due || freshOptions?.forceRefresh ? refreshCodex(storageKey, freshOptions?.forceRefresh === true) : credential;
  }

  const temporaryKey = (id: string) => `${PREFIX}/tmp/${id}`;

  return {
    async save(userId, credential) {
      const parsed = parseConnectCredential(credential);
      const storageKey = await credentialKey(userId, parsed.provider);
      await serial(storageKey, async () => {
        await write(storageKey, parsed);
        unsaved.delete(storageKey);
      });
    },

    async load(userId, provider) {
      return readCurrent(await credentialKey(userId, provider));
    },

    async remove(userId, provider, removeOptions) {
      const storageKey = await credentialKey(userId, provider);
      const existing = await serial(storageKey, async () => {
        let stored: ConnectCredential | null = null;
        try {
          stored = await read(storageKey);
        } catch (error) {
          // A storage failure leaves everything as it was, for a retry. A
          // record that cannot be opened has nothing to revoke: delete it.
          if (!(error instanceof ConnectError && error.code === "invalid_credential")) throw error;
        }
        // The retained copy is the live token only while storage still holds
        // the one it replaced; otherwise another sign-in replaced both.
        const retained = unsaved.get(storageKey);
        const current: ConnectCredential | null =
          retained && stored?.provider === "codex" && stored.refreshToken === retained.replaced ? retained.credential : stored;
        await storage.delete(storageKey);
        // Only now: if the delete failed, the unsaved copy is still the live token.
        unsaved.delete(storageKey);
        return current;
      });
      if (existing?.provider === "codex" && removeOptions?.revoke !== false && existing.refreshToken) {
        return { revoked: await revokeCodexCredential(existing, { fetch: options.fetch }) };
      }
      return { revoked: null };
    },

    async status(userId) {
      const rows: ConnectSignInStatus[] = [];
      for (const provider of CONNECT_PROVIDERS) {
        try {
          rows.push(signInStatus(await readCurrent(await credentialKey(userId, provider.id)), provider.id));
        } catch (error) {
          // A record that cannot be opened reads as "sign in again"; a storage
          // failure is not a sign-out, so it reaches the caller.
          if (!(error instanceof ConnectError && error.code === "invalid_credential")) throw error;
          rows.push({ provider: provider.id, signedIn: false, needsSignIn: true });
        }
      }
      return rows;
    },

    fresh,

    async codexReauth(userId) {
      const credential = await readCurrent(await credentialKey(userId, "codex")).catch(() => null);
      if (!credential || credential.provider !== "codex") return undefined;
      return {
        clientId: credential.clientId,
        ...(credential.idToken ? { idTokenHint: credential.idToken } : {}),
        ...(credential.email ? { loginHint: credential.email } : {}),
      };
    },

    async putTemporary(id, value, ttlMs) {
      const storageKey = temporaryKey(id);
      await storage.set(storageKey, await sealText(await keyPromise, JSON.stringify(value), storageKey), { ttlMs });
    },

    async readTemporary<T>(id: string) {
      const storageKey = temporaryKey(id);
      const sealed = await storage.get(storageKey);
      if (!sealed) return null;
      try {
        return JSON.parse(await openText(await keyPromise, sealed, storageKey)) as T;
      } catch {
        return null;
      }
    },

    async deleteTemporary(id) {
      await storage.delete(temporaryKey(id));
    },
  };
}
