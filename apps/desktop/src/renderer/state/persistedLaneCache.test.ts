/* @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AdeAccountStatus } from "../../shared/types";

/**
 * Another machine's lane list is account data: saved on a shared computer, it
 * must never be shown to the next person who signs in. This computer's own
 * folders are this disk's and stay out of it.
 */

const REMOTE_KEY = "remote:target-1:project-1";
const STORAGE_KEY = `ade.laneCache.v1:${encodeURIComponent(REMOTE_KEY)}`;
const LANES = [{ id: "lane-remote", name: "Remote lane" }] as never[];

function signedIn(userId: string): AdeAccountStatus {
  return { signedIn: true, userId, email: null, name: null, expiresAt: null, provider: null, imageUrl: null } as AdeAccountStatus;
}
const SIGNED_OUT = { signedIn: false, userId: null, email: null, name: null, expiresAt: null, provider: null, imageUrl: null } as AdeAccountStatus;

/** A fresh window: the account is not known until a status is published. */
async function launch(options: { web?: boolean } = {}) {
  vi.resetModules();
  (window as unknown as { __adeWebClient?: boolean }).__adeWebClient = options.web === true;
  const account = await import("../lib/account");
  // The window follows the account status from load (its account-scoped copies start it).
  const scoped = await import("./accountScopedStorage");
  scoped.accountScope();
  const cache = await import("./persistedLaneCache");
  return { publish: account.publishAccountStatus, readStamp: scoped.accountReadStamp, ...cache };
}

/** What an earlier launch left in storage. */
function stored(entry: Record<string, unknown>): void {
  window.localStorage.setItem(STORAGE_KEY, JSON.stringify({ savedAt: Date.now(), lanes: LANES, ...entry }));
}

afterEach(() => {
  window.localStorage.clear();
  delete (window as unknown as { __adeWebClient?: boolean }).__adeWebClient;
});

describe("persisted lane cache of another machine's copy", () => {
  it.each([
    {
      name: "restores for the account it was saved for",
      run: async () => {
        const first = await launch();
        first.publish(signedIn("user-a"));
        expect(first.persistLaneCache(REMOTE_KEY, LANES, first.readStamp())).toBe(true);
        const next = await launch();
        next.publish(signedIn("user-a"));
        expect(next.readPersistedLaneCache(REMOTE_KEY)?.lanes).toEqual(LANES);
      },
    },
    {
      name: "never restores for another account",
      run: async () => {
        const { publish, readPersistedLaneCache } = await launch();
        publish(signedIn("user-b"));
        stored({ owner: "user-a" });
        expect(readPersistedLaneCache(REMOTE_KEY)).toBeNull();
      },
    },
    {
      name: "reads nothing while the account is unknown, and restores once it is known",
      run: async () => {
        stored({ owner: "user-a" });
        const { publish, readPersistedLaneCache, onPendingLaneCacheRestore } = await launch();
        const restored = vi.fn();
        onPendingLaneCacheRestore(restored);
        expect(readPersistedLaneCache(REMOTE_KEY)).toBeNull();
        expect(restored).not.toHaveBeenCalled();
        publish(signedIn("user-a"));
        expect(restored).toHaveBeenCalledWith(REMOTE_KEY, { lanes: LANES, laneSnapshots: [], readFor: expect.objectContaining({ scope: "user-a" }) });
      },
    },
    {
      name: "is gone after a sign-out, even when the same account signs back in",
      run: async () => {
        const { publish, persistLaneCache, readPersistedLaneCache, readStamp } = await launch();
        publish(signedIn("user-a"));
        persistLaneCache(REMOTE_KEY, LANES, readStamp());
        publish(SIGNED_OUT);
        publish(signedIn("user-a"));
        expect(readPersistedLaneCache(REMOTE_KEY)).toBeNull();
      },
    },
    {
      name: "drops an older build's entry that names no account",
      run: async () => {
        const { publish, readPersistedLaneCache } = await launch();
        publish(signedIn("user-a"));
        stored({});
        expect(readPersistedLaneCache(REMOTE_KEY)).toBeNull();
        expect(window.localStorage.getItem(STORAGE_KEY)).toBeNull();
      },
    },
    {
      name: "keeps nothing on the web client",
      run: async () => {
        stored({ owner: "user-a" });
        const { publish, persistLaneCache, readPersistedLaneCache, readStamp } = await launch({ web: true });
        publish(signedIn("user-a"));
        expect(readPersistedLaneCache(REMOTE_KEY)).toBeNull();
        expect(window.localStorage.getItem(STORAGE_KEY)).toBeNull();
        expect(persistLaneCache(REMOTE_KEY, LANES, readStamp())).toBe(false);
        expect(window.localStorage.length).toBe(0);
      },
    },
  ])("$name", async ({ run }) => {
    await run();
  });
});
