/**
 * Cursor sign-ins in progress, for a server. `Cursor.auth.login` waits on the
 * server while the user finishes in any browser, so an attempt has two halves:
 *
 * - its state (pending / done / failed) lives sealed in the vault, so any
 *   server instance can answer "is it done?";
 * - the waiting itself runs in the process that started it, with its abort.
 *
 * A user holds at most `MAX_PER_USER` attempts; a new one aborts the oldest.
 * An attempt whose link never arrives is aborted, never left polling.
 */

import { signInWithCursor } from "./cursor.js";
import { ConnectError } from "./errors.js";
import type { ConnectVault } from "./vault.js";
import { randomToken } from "./webCrypto.js";

const ATTEMPT_TTL_MS = 15 * 60 * 1000;
const URL_WAIT_MS = 30 * 1000;
const MAX_PER_USER = 3;

export type CursorSignInState = {
  state: "pending" | "done" | "failed";
  error?: Record<string, unknown>;
};

type StoredAttempt = CursorSignInState & { userId: string };

export type CursorSignIns = {
  /** Start a sign-in for `userId`; resolves with the link to open once Cursor has one. */
  start(userId: string): Promise<{ signInId: string; url: string }>;
  /** The attempt's state, or null when it is unknown or belongs to another user. */
  status(userId: string, signInId: string): Promise<CursorSignInState | null>;
  /** Stop every attempt of `userId` in this process (on sign-out), so none saves a key afterwards. */
  cancel(userId: string): void;
};

export function createCursorSignIns(options: { vault: ConnectVault; appName: string }): CursorSignIns {
  const { vault } = options;
  const running = new Map<string, { userId: string; abort: AbortController }>();
  const stop = (signInId: string) => {
    running.get(signInId)?.abort.abort();
    running.delete(signInId);
  };
  const stateKey = (signInId: string) => `cursor-signin/${signInId}`;

  const makeRoom = (userId: string) => {
    const mine = [...running].filter(([, attempt]) => attempt.userId === userId);
    for (const [id] of mine.slice(0, Math.max(0, mine.length - MAX_PER_USER + 1))) stop(id);
  };

  return {
    async start(userId) {
      makeRoom(userId);
      const signInId = randomToken(18);
      const abort = new AbortController();
      const record = (value: CursorSignInState) =>
        vault.putTemporary(stateKey(signInId), { userId, ...value } satisfies StoredAttempt, ATTEMPT_TTL_MS);
      // Take the slot before the first await, so parallel starts count each other.
      running.set(signInId, { userId, abort });
      try {
        await record({ state: "pending" });
      } catch (error) {
        running.delete(signInId);
        throw error;
      }
      // An attempt nobody finishes stops at the same time its state expires.
      const expiry = setTimeout(() => stop(signInId), ATTEMPT_TTL_MS);
      if (typeof expiry === "object") expiry.unref?.();

      let resolveUrl: (url: string | undefined) => void = () => undefined;
      const urlReady = new Promise<string | undefined>((resolve) => {
        resolveUrl = resolve;
      });
      const timer = setTimeout(() => resolveUrl(undefined), URL_WAIT_MS);
      let failure: ConnectError | undefined;

      void signInWithCursor({ appName: options.appName, signal: abort.signal, onLoginUrl: (url) => resolveUrl(url) })
        .then(async (credential) => {
          // Cancelled meanwhile (signed out, or replaced): do not reconnect.
          if (abort.signal.aborted) throw new ConnectError("sign_in_cancelled", "The sign-in was cancelled.", { provider: "cursor" });
          await vault.save(userId, credential);
          await record({ state: "done" });
        })
        // After the success step, so a cancel or a failed save is recorded as failed too.
        .catch(async (error: unknown) => {
          failure = error instanceof ConnectError
            ? error
            : new ConnectError("sign_in_failed", "Cursor's sign-in did not finish.", { provider: "cursor", cause: error });
          await record({ state: "failed", error: failure.toJSON() });
        })
        .catch(() => undefined)
        .finally(() => {
          running.delete(signInId);
          clearTimeout(timer);
          clearTimeout(expiry);
          resolveUrl(undefined);
        });

      const url = await urlReady;
      clearTimeout(timer);
      if (!url) {
        stop(signInId);
        await vault.deleteTemporary(stateKey(signInId));
        throw failure ?? new ConnectError("provider_unavailable", "Cursor did not start a sign-in.", { provider: "cursor", retryable: true });
      }
      return { signInId, url };
    },

    cancel(userId) {
      for (const [id, attempt] of running) if (attempt.userId === userId) stop(id);
    },

    async status(userId, signInId) {
      const stored = await vault.readTemporary<StoredAttempt>(stateKey(signInId));
      if (!stored || stored.userId !== userId) return null;
      if (stored.state !== "pending") await vault.deleteTemporary(stateKey(signInId));
      return { state: stored.state, ...(stored.error ? { error: stored.error } : {}) };
    },
  };
}
