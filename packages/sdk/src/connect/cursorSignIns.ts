/**
 * Cursor sign-ins in progress, for a server. `Cursor.auth.login` waits on the
 * server while the user finishes in any browser, so an attempt has two halves:
 *
 * - its state (pending / done / failed) lives sealed in the vault, so any
 *   server instance can answer "is it done?", until it expires;
 * - the waiting itself runs in the process that started it, with its abort.
 *
 * A user holds at most `MAX_PER_USER` attempts; a new one aborts the oldest.
 * An attempt whose link never arrives is aborted, never left polling. Each
 * user has a sign-in generation (a random token in the vault); a sign-out on
 * any instance replaces it, and an attempt saves only if the generation it
 * started under is still current. No clocks are compared.
 */

import { signInWithCursor } from "./cursor.js";
import { ConnectError } from "./errors.js";
import type { ConnectVault } from "./vault.js";
import { randomToken, sha256Hex } from "./webCrypto.js";

const ATTEMPT_TTL_MS = 15 * 60 * 1000;
const URL_WAIT_MS = 30 * 1000;
const MAX_PER_USER = 3;
const DONE_RECORD_TRIES = 3;

export type CursorSignInState = {
  state: "pending" | "done" | "failed";
  error?: Record<string, unknown>;
};

type StoredAttempt = CursorSignInState & { userId: string };

export type CursorSignIns = {
  /** Start a sign-in for `userId`; resolves with the link to open once Cursor has one. */
  start(userId: string): Promise<{ signInId: string; url: string }>;
  /** The attempt's state, or null when it is unknown or belongs to another user. Readable until it expires. */
  status(userId: string, signInId: string): Promise<CursorSignInState | null>;
  /** On sign-out: stop this process's attempts, and mark every instance's earlier attempts not to save. */
  cancel(userId: string): Promise<void>;
};

export function createCursorSignIns(options: { vault: ConnectVault; appName: string }): CursorSignIns {
  const { vault } = options;
  const running = new Map<string, { userId: string; abort: AbortController }>();
  const stop = (signInId: string) => {
    running.get(signInId)?.abort.abort();
    running.delete(signInId);
  };
  const stateKey = (signInId: string) => `cursor-signin/${signInId}`;
  const generationKey = async (userId: string) => `cursor-generation/${await sha256Hex(userId)}`;
  /** Outlives every attempt, so a generation never expires under one. */
  const GENERATION_TTL_MS = 2 * ATTEMPT_TTL_MS;

  /** No sign-out yet. Fixed, so parallel starts agree without writing anything. */
  const INITIAL_GENERATION = "initial";

  const readGeneration = async (userId: string): Promise<string> => {
    const value = await vault.readTemporary<string>(await generationKey(userId));
    return typeof value === "string" ? value : INITIAL_GENERATION;
  };

  /** The generation a new attempt runs under. Only a sign-out writes a new one; a start only keeps an existing one alive. */
  const currentGeneration = async (userId: string): Promise<string> => {
    const generation = await readGeneration(userId);
    if (generation !== INITIAL_GENERATION) await vault.putTemporary(await generationKey(userId), generation, GENERATION_TTL_MS);
    return generation;
  };

  const makeRoom = (userId: string) => {
    const mine = [...running].filter(([, attempt]) => attempt.userId === userId);
    for (const [id] of mine.slice(0, Math.max(0, mine.length - MAX_PER_USER + 1))) stop(id);
  };

  /** Signed out (on any instance) since this attempt started: do not reconnect. */
  const signedOutSince = async (userId: string, startedUnder: string): Promise<boolean> =>
    (await readGeneration(userId)) !== startedUnder;

  return {
    async start(userId) {
      makeRoom(userId);
      const signInId = randomToken(18);
      const abort = new AbortController();

      const record = (value: CursorSignInState) =>
        vault.putTemporary(stateKey(signInId), { userId, ...value } satisfies StoredAttempt, ATTEMPT_TTL_MS);
      // Take the slot before the first await, so parallel starts count each other.
      running.set(signInId, { userId, abort });
      let generation: string;
      try {
        generation = await currentGeneration(userId);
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

      const recordFailure = async (error: unknown) => {
        failure = error instanceof ConnectError
          ? error
          : new ConnectError("sign_in_failed", "Cursor's sign-in did not finish.", { provider: "cursor", cause: error });
        await record({ state: "failed", error: failure.toJSON() }).catch(() => undefined);
      };

      void signInWithCursor({ appName: options.appName, signal: abort.signal, onLoginUrl: (url) => resolveUrl(url) })
        .then(async (credential) => {
          try {
            // Cancelled (here, or by a sign-out on any instance): do not reconnect.
            if (abort.signal.aborted || (await signedOutSince(userId, generation))) {
              await recordFailure(new ConnectError("sign_in_cancelled", "The sign-in was cancelled.", { provider: "cursor" }));
              return;
            }
            await vault.save(userId, credential);
          } catch (error) {
            await recordFailure(error);
            return;
          }
          // The key is saved: the attempt succeeded whatever happens to this
          // status write, so it is retried and never turned into "failed".
          for (let attempt = 0; attempt < DONE_RECORD_TRIES; attempt += 1) {
            try {
              await record({ state: "done" });
              return;
            } catch {
              // Try again; the provider list shows the sign-in either way.
            }
          }
        }, recordFailure)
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

    async cancel(userId) {
      for (const [id, attempt] of running) if (attempt.userId === userId) stop(id);
      // A new generation: every attempt started under the old one will not save.
      await vault.putTemporary(await generationKey(userId), randomToken(12), GENERATION_TTL_MS);
    },

    async status(userId, signInId) {
      const stored = await vault.readTemporary<StoredAttempt>(stateKey(signInId));
      if (!stored || stored.userId !== userId) return null;
      return { state: stored.state, ...(stored.error ? { error: stored.error } : {}) };
    },
  };
}
