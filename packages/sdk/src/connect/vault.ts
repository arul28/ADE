/**
 * The server's copy of each user's sign-ins: one sealed record per user and
 * provider, in whatever store the app already has.
 *
 * - Sealed with AES-256-GCM under a key derived from the app's secret. The
 *   storage key is bound in as associated data, so a record copied to another
 *   user's key fails to open.
 * - Storage keys hold a SHA-256 of the user ID, never the ID or an email.
 * - The vault is the only refresher. A ChatGPT refresh token rotates on use, so
 *   two refreshers would sign each other out: refreshes run one at a time per
 *   sign-in in this process, and across processes when the storage has `lock`.
 * - A refresh OpenAI refuses for good leaves a signed-out record that keeps the
 *   issued client ID, so the user's next sign-in reuses their registration.
 */

import { refreshCodexCredential, revokeCodexCredential } from "./codexAuth.js";
import { ConnectError } from "./errors.js";
import { CONNECT_PROVIDERS, connectProvider, isCursorUsable, parseConnectCredential, signInStatus } from "./providers.js";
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
  /** Forget a sign-in. ChatGPT sign-ins are also revoked at OpenAI unless `revoke: false`. */
  remove(userId: string, provider: ConnectProviderId, options?: { revoke?: boolean }): Promise<void>;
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

export function createConnectVault(options: ConnectVaultOptions): ConnectVault {
  const { storage } = options;
  const refreshAheadMs = options.refreshAheadMs ?? 5 * 60 * 1000;
  const keyPromise = deriveAesKey(options.secret, "vault");
  const inFlight = new Map<string, Promise<CodexCredential>>();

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

  const withLock = <T>(storageKey: string, fn: () => Promise<T>): Promise<T> =>
    storage.lock ? storage.lock(`${storageKey}/lock`, fn) : fn();

  /**
   * Wait out a refresh in flight for this sign-in, so a save or a sign-out lands
   * after its write instead of being overwritten by it.
   */
  const settled = async (storageKey: string): Promise<void> => {
    await inFlight.get(storageKey)?.catch(() => undefined);
  };

  const refreshCodex = (storageKey: string, force: boolean): Promise<CodexCredential> => {
    const running = inFlight.get(storageKey);
    if (running) return running;
    const job = withLock(storageKey, async () => {
      // Read again under the lock: another instance may have refreshed already.
      const current = await read(storageKey);
      if (!current || current.provider !== "codex") {
        throw new ConnectError("not_signed_in", "ChatGPT is not connected.", { provider: "codex" });
      }
      if (current.signedOut) {
        throw new ConnectError("sign_in_required", "The ChatGPT sign-in ended. Sign in again.", { provider: "codex" });
      }
      const due = current.expiresAt - Date.now() <= refreshAheadMs;
      if (!due && !force) return current;
      try {
        const next = await refreshCodexCredential(current, { fetch: options.fetch });
        await write(storageKey, next);
        return next;
      } catch (error) {
        if (error instanceof ConnectError && error.code === "sign_in_required") {
          const ended: CodexCredential = { ...current, accessToken: "", refreshToken: "", signedOut: true };
          await write(storageKey, ended);
        }
        throw error;
      }
    }).finally(() => inFlight.delete(storageKey));
    inFlight.set(storageKey, job);
    return job;
  };

  // An object literal cannot carry the overloads of `fresh`; the cast states them.
  const vault = {
    async save(userId: string, credential: ConnectCredential) {
      const parsed = parseConnectCredential(credential);
      const storageKey = await credentialKey(userId, parsed.provider);
      await settled(storageKey);
      await withLock(storageKey, () => write(storageKey, parsed));
    },

    async load(userId: string, provider: ConnectProviderId) {
      return read(await credentialKey(userId, provider));
    },

    async remove(userId: string, provider: ConnectProviderId, removeOptions?: { revoke?: boolean }) {
      const storageKey = await credentialKey(userId, provider);
      await settled(storageKey);
      const existing = await withLock(storageKey, async () => {
        const current = await read(storageKey).catch(() => null);
        await storage.delete(storageKey);
        return current;
      });
      if (existing?.provider === "codex" && removeOptions?.revoke !== false) {
        await revokeCodexCredential(existing, { fetch: options.fetch });
      }
    },

    async status(userId: string) {
      const rows: ConnectSignInStatus[] = [];
      for (const provider of CONNECT_PROVIDERS) {
        try {
          rows.push(signInStatus(await read(await credentialKey(userId, provider.id)), provider.id));
        } catch (error) {
          // A record that cannot be opened reads as "sign in again"; a storage
          // failure is not a sign-out, so it reaches the caller.
          if (!(error instanceof ConnectError && error.code === "invalid_credential")) throw error;
          rows.push({ provider: provider.id, signedIn: false, needsSignIn: true });
        }
      }
      return rows;
    },

    async fresh(userId: string, provider: ConnectProviderId, freshOptions?: { forceRefresh?: boolean }) {
      const storageKey = await credentialKey(userId, provider);
      const credential = await read(storageKey);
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
    },

    async codexReauth(userId: string) {
      const credential = await read(await credentialKey(userId, "codex")).catch(() => null);
      if (!credential || credential.provider !== "codex") return undefined;
      return {
        clientId: credential.clientId,
        ...(credential.idToken ? { idTokenHint: credential.idToken } : {}),
        ...(credential.email ? { loginHint: credential.email } : {}),
      };
    },

    async putTemporary(id: string, value: unknown, ttlMs: number) {
      const storageKey = `${PREFIX}/tmp/${id}`;
      await storage.set(storageKey, await sealText(await keyPromise, JSON.stringify(value), storageKey), { ttlMs });
    },

    async readTemporary<T>(id: string) {
      const storageKey = `${PREFIX}/tmp/${id}`;
      const sealed = await storage.get(storageKey);
      if (!sealed) return null;
      try {
        return JSON.parse(await openText(await keyPromise, sealed, storageKey)) as T;
      } catch {
        return null;
      }
    },

    async deleteTemporary(id: string) {
      await storage.delete(`${PREFIX}/tmp/${id}`);
    },
  };
  return vault as ConnectVault;
}
