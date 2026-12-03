/* @vitest-environment jsdom */

import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AdeAccountStatus, GitHubAccountAppAccountStatus, GitHubAppUserAuthStatus } from "../../shared/types";
import {
  refreshGithubAppUserAuth,
  resetGithubAppUserAuthForTests,
  useGithubAppUserAuth,
} from "./useGithubAppUserAuth";
import {
  refreshGithubAccountApp,
  resetGithubAccountAppForTests,
  useGithubAccountApp,
} from "./useGithubAccountApp";
import { makeAppAuth } from "./githubIntegrationStatus.testFixtures";

type Deferred<T = GitHubAppUserAuthStatus> = {
  promise: Promise<T>;
  resolve: (status: T) => void;
};

function deferred<T = GitHubAppUserAuthStatus>(): Deferred<T> {
  let resolve!: (status: T) => void;
  const promise = new Promise<T>((settle) => {
    resolve = settle;
  });
  return { promise, resolve };
}

/** Answers each successive read with the next deferred in the list. */
function setReads(reads: Deferred[]): void {
  let index = 0;
  Object.defineProperty(window, "ade", {
    configurable: true,
    value: {
      github: {
        getAppUserAuthStatus: vi.fn(() => {
          const read = reads[index];
          index += 1;
          return read.promise;
        }),
      },
    },
  });
}

afterEach(() => {
  cleanup();
  resetGithubAppUserAuthForTests();
  resetGithubAccountAppForTests();
});

/**
 * `force` exists so a caller that just performed an action reads the state from
 * AFTER it. The forced read runs BESIDE the older one it replaces, and settle
 * order is not guaranteed — so the older read could publish the pre-action
 * status last and win, which is exactly the staleness `force` removes.
 */
describe("refreshGithubAppUserAuth publication order", () => {
  it("keeps the forced read's answer when the older read settles after it", async () => {
    const older = deferred();
    const forced = deferred();
    setReads([older, forced]);

    // The hook's own mount read is the first one; the forced read is the second.
    const { result } = renderHook(() => useGithubAppUserAuth());
    let forcedRead: Promise<unknown> | null = null;
    await act(async () => {
      forcedRead = refreshGithubAppUserAuth({ force: true });
      forced.resolve(makeAppAuth({ userLogin: "after-the-action" }));
      await forcedRead;
    });

    expect(result.current.appAuth?.userLogin).toBe("after-the-action");

    await act(async () => {
      older.resolve(makeAppAuth({ userLogin: "before-the-action" }));
      await older.promise;
    });

    expect(result.current.appAuth?.userLogin).toBe("after-the-action");
  });

  it("lets a read started later replace an earlier answer", async () => {
    const first = deferred();
    const second = deferred();
    setReads([first, second]);

    const { result } = renderHook(() => useGithubAppUserAuth());
    await act(async () => {
      first.resolve(makeAppAuth({ userLogin: "first" }));
      await first.promise;
    });
    expect(result.current.appAuth?.userLogin).toBe("first");

    await act(async () => {
      const later = refreshGithubAppUserAuth({ force: true });
      second.resolve(makeAppAuth({ userLogin: "second" }));
      await later;
    });
    expect(result.current.appAuth?.userLogin).toBe("second");
  });

  it("keeps a status an action published over a read that started before it", async () => {
    const inFlight = deferred();
    setReads([inFlight]);

    const { result } = renderHook(() => useGithubAppUserAuth());
    act(() => {
      result.current.set(makeAppAuth({ userLogin: "returned-by-the-action" }));
    });

    await act(async () => {
      inFlight.resolve(makeAppAuth({ userLogin: "read-from-before" }));
      await inFlight.promise;
    });

    expect(result.current.appAuth?.userLogin).toBe("returned-by-the-action");
  });
});

/**
 * Each machine has its own GitHub App credential and Settings shows a page per
 * machine, so a status read for one machine must never show on another's page.
 */
describe("useGithubAppUserAuth per machine", () => {
  it("keeps each machine's status to itself and reads the right machine", async () => {
    const studioPin = {
      kind: "remote" as const,
      key: "remote:studio:project-1",
      targetId: "studio",
      runtimeName: "Mac Studio",
      projectId: "project-1",
      rootPath: "/srv/ade/ADE",
      displayName: "ADE",
    };
    const getAppUserAuthStatus = vi.fn(async (pin?: { key: string } | null) =>
      makeAppAuth({ userLogin: pin ? `on-${pin.key}` : "on-this-computer" }));
    Object.defineProperty(window, "ade", {
      configurable: true,
      value: { github: { getAppUserAuthStatus } },
    });

    const local = renderHook(() => useGithubAppUserAuth());
    const studio = renderHook(() => useGithubAppUserAuth(studioPin));
    await act(async () => {
      await Promise.resolve();
    });

    expect(local.result.current.appAuth?.userLogin).toBe("on-this-computer");
    expect(studio.result.current.appAuth?.userLogin).toBe(`on-${studioPin.key}`);
    expect(getAppUserAuthStatus).toHaveBeenCalledWith(studioPin);

    // An action on the Mac Studio page publishes there only.
    act(() => studio.result.current.set(makeAppAuth({ userLogin: "studio-after-disconnect" })));
    expect(studio.result.current.appAuth?.userLogin).toBe("studio-after-disconnect");
    expect(local.result.current.appAuth?.userLogin).toBe("on-this-computer");
  });
});

describe("useGithubAppUserAuth after a failed read", () => {
  it("asks the machine again on the next mount instead of keeping the failure", async () => {
    const getAppUserAuthStatus = vi.fn()
      .mockRejectedValueOnce(new Error("machine unreachable"))
      .mockResolvedValueOnce(makeAppAuth({ userLogin: "back-online" }));
    Object.defineProperty(window, "ade", {
      configurable: true,
      value: { github: { getAppUserAuthStatus } },
    });

    const first = renderHook(() => useGithubAppUserAuth());
    await act(async () => {
      await Promise.resolve();
    });
    // The page stops waiting, with nothing to show.
    expect(first.result.current.loaded).toBe(true);
    expect(first.result.current.appAuth).toBeNull();
    first.unmount();

    const second = renderHook(() => useGithubAppUserAuth());
    await act(async () => {
      await Promise.resolve();
    });
    expect(getAppUserAuthStatus).toHaveBeenCalledTimes(2);
    expect(second.result.current.appAuth?.userLogin).toBe("back-online");
  });
});

/**
 * A sign-out or another account drops what other machines said under the last
 * one. A dropped slot is unread, not "no token": its page shows loading and
 * reads again, a page that mounts later reads, and a read started before the
 * change never publishes the last account's answer.
 */
describe("useGithubAppUserAuth after an account change", () => {
  const studioPin = {
    kind: "remote" as const,
    key: "remote:studio:project-1",
    targetId: "studio",
    runtimeName: "Mac Studio",
    projectId: "project-1",
    rootPath: "/srv/ade/ADE",
    displayName: "ADE",
  };

  function accountStatus(userId: string): AdeAccountStatus {
    return { signedIn: true, userId, email: null, name: null, expiresAt: null, provider: null, imageUrl: null } as AdeAccountStatus;
  }

  async function signIn(userId: string): Promise<void> {
    const { publishAccountStatus } = await import("./account");
    // The window follows the account status from load.
    (await import("../state/accountScopedStorage")).accountScope();
    act(() => publishAccountStatus(accountStatus(userId)));
  }

  it("shows a mounted page loading, reads again, and drops the read started before", async () => {
    await signIn("account-before-a");
    const first = deferred();
    const older = deferred();
    const again = deferred();
    setReads([first, older, again]);
    await signIn("account-a");
    const page = renderHook(() => useGithubAppUserAuth(studioPin));
    await act(async () => {
      first.resolve(makeAppAuth({ userLogin: "authorized-for-a" }));
      await first.promise;
    });
    expect(page.result.current).toMatchObject({ loaded: true, appAuth: { userLogin: "authorized-for-a" } });

    // A read under account A is still on its way when account B signs in.
    let olderRead: Promise<unknown> | null = null;
    act(() => {
      olderRead = refreshGithubAppUserAuth({ pin: studioPin, force: true });
    });
    await signIn("account-b");
    expect(page.result.current).toMatchObject({ loaded: false, appAuth: null });
    expect(window.ade.github.getAppUserAuthStatus).toHaveBeenCalledTimes(3);

    await act(async () => {
      older.resolve(makeAppAuth({ userLogin: "authorized-for-a-late" }));
      await olderRead;
    });
    expect(page.result.current).toMatchObject({ loaded: false, appAuth: null });

    await act(async () => {
      again.resolve(makeAppAuth({ userLogin: "authorized-for-b" }));
      await again.promise;
    });
    expect(page.result.current).toMatchObject({ loaded: true, appAuth: { userLogin: "authorized-for-b" } });
  });

  it("reads on the next mount after the change instead of showing an empty answer", async () => {
    await signIn("account-before-c");
    const first = deferred();
    const later = deferred();
    setReads([first, later]);
    await signIn("account-c");
    const page = renderHook(() => useGithubAppUserAuth(studioPin));
    await act(async () => {
      first.resolve(makeAppAuth({ userLogin: "authorized-for-c" }));
      await first.promise;
    });
    page.unmount();

    await signIn("account-d");
    const next = renderHook(() => useGithubAppUserAuth(studioPin));
    expect(next.result.current.loaded).toBe(false);
    expect(window.ade.github.getAppUserAuthStatus).toHaveBeenCalledTimes(2);
    await act(async () => {
      later.resolve(makeAppAuth({ userLogin: "authorized-for-d" }));
      await later.promise;
    });
    expect(next.result.current).toMatchObject({ loaded: true, appAuth: { userLogin: "authorized-for-d" } });
  });

  it("drops cached account App status and ignores an in-flight read from the previous account", async () => {
    await signIn("account-app-before");
    const first = deferred<GitHubAccountAppAccountStatus>();
    const staleInFlight = deferred<GitHubAccountAppAccountStatus>();
    const nextAccount = deferred<GitHubAccountAppAccountStatus>();
    const queue = [first, staleInFlight, nextAccount];
    const getAccountAppStatus = vi.fn(() => {
      const next = queue.shift();
      if (!next) throw new Error("unexpected getAccountAppStatus call");
      return next.promise;
    });
    Object.defineProperty(window, "ade", {
      configurable: true,
      value: {
        github: {
          getAccountAppStatus,
          startAccountAppSignIn: vi.fn(),
          readAccountAppSignIn: vi.fn(),
          signOutAccountApp: vi.fn(),
        },
      },
    });
    const active = (login: string): GitHubAccountAppAccountStatus => ({
      available: true,
      error: null,
      connected: true,
      state: "active",
      stateReason: null,
      githubLogin: login,
      connectedAt: 1,
      origin: "web_flow",
    });

    await signIn("account-app-a");
    const page = renderHook(() => useGithubAccountApp());
    await act(async () => {
      first.resolve(active("user-a"));
      await first.promise;
    });
    expect(page.result.current).toMatchObject({ loaded: true, connected: true, status: { githubLogin: "user-a" } });

    let staleRefresh: Promise<unknown> | null = null;
    act(() => {
      staleRefresh = refreshGithubAccountApp();
    });
    await signIn("account-app-b");
    expect(page.result.current).toMatchObject({ loaded: false, connected: false, status: null });

    await act(async () => {
      staleInFlight.resolve(active("user-a-stale"));
      await staleRefresh;
    });
    expect(page.result.current).toMatchObject({ loaded: false, connected: false, status: null });

    await act(async () => {
      nextAccount.resolve(active("user-b"));
      await nextAccount.promise;
    });
    expect(page.result.current).toMatchObject({ loaded: true, connected: true, status: { githubLogin: "user-b" } });
  });

  it("preserves a known-good account App sign-in across a transient directory unavailable response", async () => {
    const getAccountAppStatus = vi.fn()
      .mockResolvedValueOnce({
        available: true,
        error: null,
        connected: true,
        state: "active",
        stateReason: null,
        githubLogin: "arul28",
        connectedAt: 1,
        origin: "web_flow",
      } satisfies GitHubAccountAppAccountStatus)
      .mockResolvedValueOnce({
        available: false,
        error: "unavailable",
        connected: false,
        state: null,
        stateReason: null,
        githubLogin: null,
        connectedAt: null,
        origin: null,
      } satisfies GitHubAccountAppAccountStatus);
    Object.defineProperty(window, "ade", {
      configurable: true,
      value: {
        github: {
          getAccountAppStatus,
          startAccountAppSignIn: vi.fn(),
          readAccountAppSignIn: vi.fn(),
          signOutAccountApp: vi.fn(),
        },
      },
    });

    const page = renderHook(() => useGithubAccountApp());
    await act(async () => {
      await Promise.resolve();
    });
    expect(page.result.current).toMatchObject({ connected: true, status: { githubLogin: "arul28" } });

    await act(async () => {
      await refreshGithubAccountApp();
    });
    expect(page.result.current).toMatchObject({ connected: true, status: { githubLogin: "arul28" } });
  });
});
