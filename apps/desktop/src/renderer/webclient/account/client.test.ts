import { describe, expect, it, vi } from "vitest";
import {
  DEFAULT_ADE_ACCOUNT_DIRECTORY_URL,
  DEFAULT_ADE_CLERK_ISSUER,
  DEFAULT_ADE_CLERK_OAUTH_CLIENT_ID,
  DEVELOPMENT_ADE_ACCOUNT_DIRECTORY_URL,
  DEVELOPMENT_ADE_CLERK_ISSUER,
  DEVELOPMENT_ADE_CLERK_OAUTH_CLIENT_ID,
} from "../../../shared/accountDirectory";
import { MemoryStorage } from "../sync/envStore";
import { BrowserAccountClient, readBrowserAccountConfig } from "./client";
import { webAccountCloudApi } from "./cloudApi";
import { BrowserAccountSessionStore } from "./sessionStore";
import { CLOUD_PATHS, CLOUD_PRICING_HEADER, CLOUD_PRICING_VERSION } from "../../../../../account-directory/src/cloud/contract";

class MemorySessionStorage {
  readonly values = new Map<string, string>();

  getItem(key: string): string | null {
    return this.values.get(key) ?? null;
  }

  setItem(key: string, value: string): void {
    this.values.set(key, value);
  }

  removeItem(key: string): void {
    this.values.delete(key);
  }

  // Real web storage is enumerable, and the client relies on that to sweep and
  // to tell an unknown `state` apart from storage it lost.
  get length(): number {
    return this.values.size;
  }

  key(index: number): string | null {
    return [...this.values.keys()][index] ?? null;
  }
}

function accessToken(
  subject = "user_1",
  extraClaims: Record<string, unknown> = { email: "user@example.test" },
): string {
  const claims = Buffer.from(JSON.stringify({
    sub: subject,
    ...extraClaims,
  })).toString("base64url");
  return `header.${claims}.signature`;
}

function browserLocation(assigned: string[]) {
  return {
    origin: "https://app.ade.dev",
    pathname: "/work",
    search: "",
    assign: (url: string) => assigned.push(url),
  };
}

async function completeSignIn(
  client: BrowserAccountClient,
  location: ReturnType<typeof browserLocation>,
  assigned: string[],
): Promise<void> {
  await client.startSignIn();
  const authorize = new URL(assigned[0]!);
  location.pathname = "/account/callback";
  location.search = `?code=oauth-code&state=${encodeURIComponent(authorize.searchParams.get("state")!)}`;
  await client.bootstrap();
}

/** A desktop sign-in's authorize URL for the test client, with a loopback redirect. */
const AUTHORIZE = "https://clerk.example/oauth/authorize?client_id=client_ade&redirect_uri=http%3A%2F%2F127.0.0.1%3A4567%2Fcallback";

describe("BrowserAccountClient", () => {
  it("uses production defaults for a hosted build and development defaults locally", () => {
    expect(readBrowserAccountConfig({ DEV: false })).toMatchObject({
      issuer: DEFAULT_ADE_CLERK_ISSUER,
      clientId: DEFAULT_ADE_CLERK_OAUTH_CLIENT_ID,
      directoryBaseUrl: DEFAULT_ADE_ACCOUNT_DIRECTORY_URL,
    });
    expect(readBrowserAccountConfig({ DEV: true })).toMatchObject({
      issuer: DEVELOPMENT_ADE_CLERK_ISSUER,
      clientId: DEVELOPMENT_ADE_CLERK_OAUTH_CLIENT_ID,
      directoryBaseUrl: DEVELOPMENT_ADE_ACCOUNT_DIRECTORY_URL,
    });
  });

  it("uses the hosted account directory when the web build has no override", () => {
    expect(readBrowserAccountConfig({
      VITE_ADE_CLERK_ISSUER: "https://clerk.example",
      VITE_ADE_CLERK_OAUTH_CLIENT_ID: "client_ade",
      VITE_ADE_ACCOUNT_DIRECTORY_URL: "   ",
    })).toMatchObject({
      directoryBaseUrl: DEFAULT_ADE_ACCOUNT_DIRECTORY_URL,
    });
  });

  it("keeps tokens out of web storage and URLs, scrubs the callback, and surfaces directory auth expiry", async () => {
    const storage = new MemorySessionStorage();
    const assigned: string[] = [];
    const location = browserLocation(assigned);
    const replaced: string[] = [];
    const requests: Array<{ url: string; init?: RequestInit }> = [];
    const token = accessToken();
    const fetchImpl = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      requests.push({ url, init });
      if (url === "https://clerk.example/oauth/token") {
        return new Response(JSON.stringify({
          access_token: token,
          refresh_token: "refresh-secret",
          expires_in: 3600,
        }), { status: 200, headers: { "content-type": "application/json" } });
      }
      return new Response(null, { status: 401 });
    }) as typeof fetch;
    const client = new BrowserAccountClient({
      config: {
        issuer: "https://clerk.example",
        clientId: "client_ade",
        directoryBaseUrl: "https://directory.example",
        relayBaseUrls: ["wss://relay.example"],
      },
      fetchImpl,
      location,
      history: { replaceState: (_data, _unused, url) => replaced.push(String(url)) },
      storage,
      sessionStore: new BrowserAccountSessionStore(new MemoryStorage()),
    });

    await client.startSignIn();
    const authorize = new URL(assigned[0]!);
    expect(authorize.origin + authorize.pathname).toBe("https://clerk.example/oauth/authorize");
    expect(authorize.search).not.toContain("access_token");
    expect(authorize.search).not.toContain("refresh-secret");
    expect([...storage.values.values()].join(" ")).not.toContain("secret");

    location.pathname = "/account/callback";
    location.search = `?code=oauth-code&state=${encodeURIComponent(authorize.searchParams.get("state")!)}`;
    const snapshot = await client.bootstrap();

    expect(snapshot).toMatchObject({ state: "auth_expired", machines: [] });
    expect(replaced).toEqual(["/work"]);
    expect(storage.values.size).toBe(0);
    expect(requests.map((request) => request.url)).toEqual([
      "https://clerk.example/oauth/token",
      "https://clerk.example/oauth/userinfo",
      "https://directory.example/account/machines",
    ]);
    expect(requests.every((request) => !request.url.includes(token) && !request.url.includes("refresh-secret"))).toBe(true);
    expect(requests.every((request) => request.init?.redirect === "error")).toBe(true);
    expect(new Headers(requests[1]?.init?.headers).get("authorization")).toBe(`Bearer ${token}`);
  });

  it("survives a browser that drops sessionStorage, and explains a dropped stash", async () => {
    const config = {
      issuer: "https://clerk.example",
      clientId: "client_ade",
      directoryBaseUrl: "https://directory.example",
      relayBaseUrls: ["wss://relay.example"],
    };
    const assigned: string[] = [];
    const location = browserLocation(assigned);
    const fetchImpl = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url === "https://clerk.example/oauth/token") {
        return new Response(JSON.stringify({
          access_token: accessToken("user_stash"),
          refresh_token: "refresh-original",
          expires_in: 3600,
        }), { status: 200 });
      }
      if (url === "https://clerk.example/oauth/userinfo") {
        return new Response(JSON.stringify({ sub: "user_stash" }), { status: 200 });
      }
      return new Response(JSON.stringify({ machines: [] }), { status: 200 });
    }) as typeof fetch;

    // The stash outlives the client instance that wrote it: the built-in
    // browser can hand the callback to a fresh page context.
    const storage = new MemorySessionStorage();
    const starter = new BrowserAccountClient({
      config,
      fetchImpl,
      location,
      history: { replaceState: () => {} },
      storage,
      sessionStore: new BrowserAccountSessionStore(new MemoryStorage()),
    });
    await starter.startSignIn();
    const authorize = new URL(assigned[0]!);
    const callbackLocation = browserLocation([]);
    callbackLocation.pathname = "/account/callback";
    callbackLocation.search = `?code=oauth-code&state=${
      encodeURIComponent(authorize.searchParams.get("state")!)
    }`;
    const finisher = new BrowserAccountClient({
      config,
      fetchImpl,
      location: callbackLocation,
      history: { replaceState: () => {} },
      storage,
      sessionStore: new BrowserAccountSessionStore(new MemoryStorage()),
    });
    await expect(finisher.bootstrap()).resolves.toMatchObject({
      state: "signed_in",
      userId: "user_stash",
    });

    const droppedStash = new BrowserAccountClient({
      config,
      fetchImpl,
      location: callbackLocation,
      history: { replaceState: () => {} },
      storage: new MemorySessionStorage(),
      sessionStore: new BrowserAccountSessionStore(new MemoryStorage()),
    });
    const dropped = await droppedStash.bootstrap();
    expect(dropped.state).toBe("auth_expired");
    expect(dropped.message).toContain("Sign-in couldn't complete in this browser");
  });

  it("completes each tab's sign-in when two tabs authorize at once", async () => {
    const config = {
      issuer: "https://clerk.example",
      clientId: "client_ade",
      directoryBaseUrl: "https://directory.example",
      relayBaseUrls: ["wss://relay.example"],
    };
    const fetchImpl = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url === "https://clerk.example/oauth/token") {
        return new Response(JSON.stringify({
          access_token: accessToken("user_tabs"),
          refresh_token: "refresh-original",
          expires_in: 3600,
        }), { status: 200 });
      }
      if (url === "https://clerk.example/oauth/userinfo") {
        return new Response(JSON.stringify({ sub: "user_tabs" }), { status: 200 });
      }
      return new Response(JSON.stringify({ machines: [] }), { status: 200 });
    }) as typeof fetch;
    // localStorage is shared across the origin, so both tabs stash here.
    const storage = new MemorySessionStorage();
    const newClient = (location: ReturnType<typeof browserLocation>) => new BrowserAccountClient({
      config,
      fetchImpl,
      location,
      history: { replaceState: () => {} },
      storage,
      sessionStore: new BrowserAccountSessionStore(new MemoryStorage()),
    });

    const firstAssigned: string[] = [];
    const secondAssigned: string[] = [];
    await newClient(browserLocation(firstAssigned)).startSignIn();
    // The second tab starts before the first one's callback returns; it must
    // not evict the first tab's PKCE verifier.
    await newClient(browserLocation(secondAssigned)).startSignIn();
    const firstState = new URL(firstAssigned[0]!).searchParams.get("state")!;
    const secondState = new URL(secondAssigned[0]!).searchParams.get("state")!;
    expect(firstState).not.toBe(secondState);

    const callbackFor = (state: string) => {
      const location = browserLocation([]);
      location.pathname = "/account/callback";
      location.search = `?code=oauth-code&state=${encodeURIComponent(state)}`;
      return location;
    };
    await expect(newClient(callbackFor(firstState)).bootstrap()).resolves.toMatchObject({
      state: "signed_in",
      userId: "user_tabs",
    });
    await expect(newClient(callbackFor(secondState)).bootstrap()).resolves.toMatchObject({
      state: "signed_in",
      userId: "user_tabs",
    });

    // An IdP error redirect that echoes no `state` names no attempt, so it must
    // not take the other tabs' stashes down with it.
    const thirdAssigned: string[] = [];
    await newClient(browserLocation(thirdAssigned)).startSignIn();
    const thirdState = new URL(thirdAssigned[0]!).searchParams.get("state")!;
    const errorCallback = browserLocation([]);
    errorCallback.pathname = "/account/callback";
    errorCallback.search = "?error=access_denied";
    await newClient(errorCallback).bootstrap();
    await expect(newClient(callbackFor(thirdState)).bootstrap()).resolves.toMatchObject({
      state: "signed_in",
      userId: "user_tabs",
    });

    // Both stashes are consumed, and a state we never issued is reported as a
    // verification failure rather than as lost storage.
    await newClient(browserLocation([])).startSignIn();
    const forged = await newClient(callbackFor("state-we-never-issued")).bootstrap();
    expect(forged.state).toBe("auth_expired");
    expect(forged.message).toContain("could not be verified");
  });

  // `/sign-in?continue=` finishes a desktop or CLI sign-in. The page goes on
  // only to this client's own authorize endpoint with a loopback redirect, so
  // a crafted link can never use it to send a browser somewhere else.
  it.each([
    // [what the link carries, ?continue=, what the page goes on to (null: it ignores the link)]
    ["the computer's own authorize URL", `${AUTHORIZE}&state=s`, { continueUrl: `${AUTHORIZE}&state=s`, fresh: false }],
    // The card asks for the account itself, so `prompt` comes off; Clerk's fallback page keeps it.
    ["a sign-in after the computer signed out", `${AUTHORIZE}&prompt=login`, { continueUrl: AUTHORIZE, fresh: true }],
    ["a localhost redirect (the listener binds 127.0.0.1 only)", AUTHORIZE.replace("127.0.0.1", "localhost"), null],
    ["a redirect with credentials", AUTHORIZE.replace("http%3A%2F%2F127", "http%3A%2F%2Fu%3Ap%40127"), null],
    ["another origin", AUTHORIZE.replace("https://clerk.example", "https://evil.example"), null],
    ["another path on the issuer", AUTHORIZE.replace("/oauth/authorize", "/v1/client"), null],
    ["another client id", AUTHORIZE.replace("client_ade", "client_other"), null],
    ["a redirect off this computer", AUTHORIZE.replace("http%3A%2F%2F127.0.0.1%3A4567", "https%3A%2F%2Fevil.example"), null],
    ["an https loopback redirect", AUTHORIZE.replace("http%3A%2F%2F127", "https%3A%2F%2F127"), null],
    ["no redirect", "https://clerk.example/oauth/authorize?client_id=client_ade", null],
    ["a value that is not a URL", "javascript:alert(1)", null],
  ] as const)("signInHandoff: %s", (_label, continueUrl, expected) => {
    const client = new BrowserAccountClient({
      config: {
        issuer: "https://clerk.example",
        clientId: "client_ade",
        directoryBaseUrl: "https://directory.example",
        relayBaseUrls: [],
      },
      storage: new MemorySessionStorage(),
    });
    expect(client.signInHandoff(`?continue=${encodeURIComponent(continueUrl)}`))
      .toEqual(expected && { ...expected, hostedUrl: continueUrl });
  });

  it("rejects non-HTTPS OAuth and directory configuration", () => {
    const client = new BrowserAccountClient({
      config: null,
    });
    expect(client.getSnapshot()).toMatchObject({
      state: "unconfigured",
      machines: [],
    });
  });

  it("decodes non-ASCII identity claims from JWT UTF-8 bytes", async () => {
    const storage = new MemorySessionStorage();
    const assigned: string[] = [];
    const location = browserLocation(assigned);
    const token = accessToken("user_unicode", {
      email: "josé@example.test",
      name: "李 雷",
    });
    const fetchImpl = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url === "https://clerk.example/oauth/token") {
        return new Response(JSON.stringify({
          access_token: token,
          refresh_token: "refresh-secret",
          expires_in: 3600,
        }), { status: 200 });
      }
      if (url === "https://clerk.example/oauth/userinfo") {
        return new Response(null, { status: 503 });
      }
      return new Response(JSON.stringify({ machines: [] }), { status: 200 });
    }) as typeof fetch;
    const client = new BrowserAccountClient({
      config: {
        issuer: "https://clerk.example",
        clientId: "client_ade",
        directoryBaseUrl: "https://directory.example",
        relayBaseUrls: ["wss://relay.example"],
      },
      fetchImpl,
      location,
      history: { replaceState: () => {} },
      storage,
      sessionStore: new BrowserAccountSessionStore(new MemoryStorage()),
    });

    await completeSignIn(client, location, assigned);

    expect(client.getSnapshot()).toMatchObject({
      state: "signed_in",
      userId: "user_unicode",
      email: "josé@example.test",
      name: "李 雷",
    });
  });

  it("deduplicates concurrent refreshes and keeps transient failures retryable", async () => {
    const storage = new MemorySessionStorage();
    const assigned: string[] = [];
    const location = browserLocation(assigned);
    let now = 0;
    let refreshAttempts = 0;
    let releaseRefresh: ((response: Response) => void) | null = null;
    const refreshResponse = new Promise<Response>((resolve) => {
      releaseRefresh = resolve;
    });
    const initialToken = accessToken("initial");
    const refreshedToken = accessToken("initial");
    const fetchImpl = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      if (url === "https://directory.example/account/machines") {
        return new Response(JSON.stringify({ machines: [] }), { status: 200 });
      }
      if (url === "https://clerk.example/oauth/userinfo") {
        return new Response(JSON.stringify({ email: "user@example.test" }), { status: 200 });
      }
      const body = new URLSearchParams(String(init?.body ?? ""));
      if (body.get("grant_type") === "authorization_code") {
        return new Response(JSON.stringify({
          access_token: initialToken,
          refresh_token: "refresh-secret",
          expires_in: 3600,
        }), { status: 200 });
      }
      refreshAttempts += 1;
      if (refreshAttempts === 1) return await refreshResponse;
      if (refreshAttempts === 2) throw new Error("temporary network failure");
      return new Response(JSON.stringify({
        access_token: refreshedToken,
        refresh_token: "rotated-refresh-secret",
        expires_in: 3600,
      }), { status: 200 });
    }) as typeof fetch;
    const client = new BrowserAccountClient({
      config: {
        issuer: "https://clerk.example",
        clientId: "client_ade",
        directoryBaseUrl: "https://directory.example",
        relayBaseUrls: ["wss://relay.example"],
      },
      fetchImpl,
      location,
      history: { replaceState: () => {} },
      storage,
      sessionStore: new BrowserAccountSessionStore(new MemoryStorage()),
      now: () => now,
    });
    await completeSignIn(client, location, assigned);
    const initialLease = client.captureSessionLease();
    expect(initialLease).not.toBeNull();
    now = 3_500_000;

    const first = client.getAccessToken();
    const second = client.getAccessToken();
    expect(refreshAttempts).toBe(1);
    releaseRefresh!(new Response(JSON.stringify({
      access_token: refreshedToken,
      refresh_token: "rotated-refresh-secret",
      expires_in: 1,
    }), { status: 200 }));
    await expect(Promise.all([first, second])).resolves.toEqual([refreshedToken, refreshedToken]);
    expect(refreshAttempts).toBe(1);
    expect(client.isSessionLeaseCurrent(initialLease!)).toBe(false);

    now += 1_000;
    await expect(client.getAccessToken()).rejects.toThrow("temporary network failure");
    expect(client.getSnapshot().state).toBe("signed_in");
    await expect(client.getAccessToken()).resolves.toBe(refreshedToken);
    expect(refreshAttempts).toBe(3);
  });

  it("keeps the prior in-memory session when the refreshed session write fails", async () => {
    const storage = new MemorySessionStorage();
    const assigned: string[] = [];
    const location = browserLocation(assigned);
    const persistedStorage = new MemoryStorage();
    const sessionStore = new BrowserAccountSessionStore(persistedStorage);
    let now = 0;
    const initialToken = accessToken("user_atomic", {
      email: "before@example.test",
      name: "Before Write",
    });
    const refreshedToken = accessToken("user_atomic", {
      email: "after@example.test",
      name: "After Write",
    });
    const fetchImpl = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      if (url === "https://directory.example/account/machines") {
        return new Response(JSON.stringify({ machines: [] }), { status: 200 });
      }
      if (url === "https://clerk.example/oauth/userinfo") {
        return new Response(null, { status: 503 });
      }
      const grantType = new URLSearchParams(String(init?.body ?? "")).get("grant_type");
      return new Response(JSON.stringify({
        access_token: grantType === "refresh_token" ? refreshedToken : initialToken,
        refresh_token: grantType === "refresh_token" ? "refresh-rotated" : "refresh-original",
        expires_in: 3600,
      }), { status: 200 });
    }) as typeof fetch;
    const client = new BrowserAccountClient({
      config: {
        issuer: "https://clerk.example",
        clientId: "client_ade",
        directoryBaseUrl: "https://directory.example",
        relayBaseUrls: ["wss://relay.example"],
      },
      fetchImpl,
      location,
      history: { replaceState: () => {} },
      storage,
      sessionStore,
      now: () => now,
    });
    await completeSignIn(client, location, assigned);
    const priorSnapshot = client.getSnapshot();
    const priorLease = client.captureSessionLease();
    expect(priorLease).not.toBeNull();
    vi.spyOn(persistedStorage, "put").mockRejectedValueOnce(new Error("IndexedDB write failed."));
    now = 3_500_000;

    await expect(client.getAccessToken()).rejects.toThrow("IndexedDB write failed.");

    expect(client.getSnapshot()).toEqual(priorSnapshot);
    expect(client.isSessionLeaseCurrent(priorLease!)).toBe(true);
    await expect(sessionStore.load()).resolves.toMatchObject({
      refreshToken: "refresh-original",
      email: "before@example.test",
      name: "Before Write",
    });
  });

  it("expires the browser session only for a confirmed refresh rejection", async () => {
    const storage = new MemorySessionStorage();
    const assigned: string[] = [];
    const location = browserLocation(assigned);
    let now = 0;
    const fetchImpl = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      if (url === "https://directory.example/account/machines") {
        return new Response(JSON.stringify({ machines: [] }), { status: 200 });
      }
      if (url === "https://clerk.example/oauth/userinfo") {
        return new Response(JSON.stringify({ email: "user@example.test" }), { status: 200 });
      }
      const body = new URLSearchParams(String(init?.body ?? ""));
      if (body.get("grant_type") === "authorization_code") {
        return new Response(JSON.stringify({
          access_token: accessToken(),
          refresh_token: "refresh-secret",
          expires_in: 3600,
        }), { status: 200 });
      }
      return new Response(JSON.stringify({ error: "invalid_grant" }), { status: 400 });
    }) as typeof fetch;
    const persistedStorage = new MemoryStorage();
    const sessionStore = new BrowserAccountSessionStore(persistedStorage);
    const client = new BrowserAccountClient({
      config: {
        issuer: "https://clerk.example",
        clientId: "client_ade",
        directoryBaseUrl: "https://directory.example",
        relayBaseUrls: ["wss://relay.example"],
      },
      fetchImpl,
      location,
      history: { replaceState: () => {} },
      storage,
      sessionStore,
      now: () => now,
    });
    await completeSignIn(client, location, assigned);
    now = 3_500_000;

    await expect(client.getAccessToken()).rejects.toThrow("session expired");
    expect(client.getSnapshot()).toMatchObject({ state: "auth_expired", machines: [] });
    await expect(sessionStore.load()).resolves.toBeNull();
  });

  it("refreshes from the JWT exp claim before using a stale access token", async () => {
    const storage = new MemorySessionStorage();
    const assigned: string[] = [];
    const location = browserLocation(assigned);
    const now = 1_800_000_000_000;
    const staleToken = accessToken("user_exp", {
      exp: Math.floor((now - 60_000) / 1000),
    });
    const freshToken = accessToken("user_exp", {
      exp: Math.floor((now + 3_600_000) / 1000),
    });
    const requestOrder: string[] = [];
    const userinfoTokens: string[] = [];
    const fetchImpl = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      if (url === "https://clerk.example/oauth/token") {
        const grantType = new URLSearchParams(String(init?.body ?? "")).get("grant_type");
        requestOrder.push(`token:${grantType}`);
        return new Response(JSON.stringify({
          access_token: grantType === "refresh_token" ? freshToken : staleToken,
          refresh_token: "refresh-secret",
          // The JWT exp must win over this optimistic OAuth lifetime.
          expires_in: 86_400,
        }), { status: 200 });
      }
      if (url === "https://clerk.example/oauth/userinfo") {
        requestOrder.push("userinfo");
        userinfoTokens.push(new Headers(init?.headers).get("authorization") ?? "");
        return new Response(JSON.stringify({ email: "exp@example.test" }), { status: 200 });
      }
      requestOrder.push("directory");
      return new Response(JSON.stringify({ machines: [] }), { status: 200 });
    }) as typeof fetch;
    const client = new BrowserAccountClient({
      config: {
        issuer: "https://clerk.example",
        clientId: "client_ade",
        directoryBaseUrl: "https://directory.example",
        relayBaseUrls: ["wss://relay.example"],
      },
      fetchImpl,
      location,
      history: { replaceState: () => {} },
      storage,
      sessionStore: new BrowserAccountSessionStore(new MemoryStorage()),
      now: () => now,
    });

    await completeSignIn(client, location, assigned);

    expect(requestOrder).toEqual([
      "token:authorization_code",
      "token:refresh_token",
      "userinfo",
      "directory",
    ]);
    expect(userinfoTokens).toEqual([`Bearer ${freshToken}`]);
    expect(client.getSnapshot()).toMatchObject({
      state: "signed_in",
      email: "exp@example.test",
    });
  });

  it("persists, restores, refreshes, and explicitly clears the browser session", async () => {
    const persistedStorage = new MemoryStorage();
    const sessionStore = new BrowserAccountSessionStore(persistedStorage);
    const pendingStorage = new MemorySessionStorage();
    const assigned: string[] = [];
    const location = browserLocation(assigned);
    const requestOrder: string[] = [];
    const initialToken = accessToken("user_3GYkProfileOnly", {});
    const restoredToken = accessToken("user_3GYkProfileOnly", {});
    let rejectNextDirectoryRead = false;
    const fetchImpl = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      if (url === "https://clerk.example/oauth/token") {
        const grantType = new URLSearchParams(String(init?.body ?? "")).get("grant_type");
        requestOrder.push(`token:${grantType}`);
        return new Response(JSON.stringify({
          access_token: grantType === "refresh_token" ? restoredToken : initialToken,
          refresh_token: grantType === "refresh_token" ? "refresh-rotated" : "refresh-original",
          expires_in: 3600,
        }), { status: 200 });
      }
      if (url === "https://clerk.example/oauth/userinfo") {
        requestOrder.push("userinfo");
        return new Response(JSON.stringify({
          sub: "user_3GYkProfileOnly",
          email: "profile@example.test",
          name: "Profile Owner",
          picture: "https://img.clerk.com/profile.png",
        }), { status: 200 });
      }
      requestOrder.push("directory");
      if (rejectNextDirectoryRead) {
        rejectNextDirectoryRead = false;
        return new Response(JSON.stringify({ error: "unauthorized" }), { status: 401 });
      }
      return new Response(JSON.stringify({ machines: [] }), { status: 200 });
    }) as typeof fetch;
    const config = {
      issuer: "https://clerk.example",
      clientId: "client_ade",
      directoryBaseUrl: "https://directory.example",
      relayBaseUrls: ["wss://relay.example"],
    };
    const firstClient = new BrowserAccountClient({
      config,
      fetchImpl,
      location,
      history: { replaceState: () => {} },
      storage: pendingStorage,
      sessionStore,
    });

    await completeSignIn(firstClient, location, assigned);
    await expect(sessionStore.load()).resolves.toMatchObject({
      refreshToken: "refresh-original",
      issuer: config.issuer,
      clientId: config.clientId,
      email: "profile@example.test",
      imageUrl: "https://img.clerk.com/profile.png",
    });

    const restoreClient = () => new BrowserAccountClient({
      config,
      fetchImpl,
      location: browserLocation([]),
      history: { replaceState: () => {} },
      storage: new MemorySessionStorage(),
      sessionStore,
    });

    // A reload within the stored access token's life reads the directory with
    // it: no refresh (the refresh token rotates on every use) and no profile read.
    requestOrder.length = 0;
    await expect(restoreClient().bootstrap()).resolves.toMatchObject({
      state: "signed_in",
      userId: "user_3GYkProfileOnly",
      email: "profile@example.test",
    });
    expect(requestOrder).toEqual(["directory"]);
    await expect(sessionStore.load()).resolves.toMatchObject({ refreshToken: "refresh-original" });

    // The directory turns the stored token down: refresh once, then read again.
    requestOrder.length = 0;
    rejectNextDirectoryRead = true;
    const restoredClient = restoreClient();
    const restored = await restoredClient.bootstrap();

    expect(requestOrder).toEqual(["directory", "token:refresh_token", "userinfo", "directory"]);
    expect(restored).toMatchObject({
      state: "signed_in",
      userId: "user_3GYkProfileOnly",
      email: "profile@example.test",
      imageUrl: "https://img.clerk.com/profile.png",
    });
    await expect(sessionStore.load()).resolves.toMatchObject({ refreshToken: "refresh-rotated" });

    vi.spyOn(sessionStore, "clear").mockRejectedValueOnce(new Error("IndexedDB unavailable."));
    await expect(restoredClient.signOut()).resolves.toMatchObject({
      state: "signed_out",
      userId: null,
    });
    expect(restoredClient.getSnapshot()).toMatchObject({ state: "signed_out", userId: null });

    await restoredClient.signOut();
    await expect(sessionStore.load()).resolves.toBeNull();
  });

  it("drops a machine after a 502 activity purge failure so the roster matches the directory", async () => {
    const assigned: string[] = [];
    const location = browserLocation(assigned);
    const token = accessToken();
    const fetchImpl = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url === "https://clerk.example/oauth/token") {
        return new Response(JSON.stringify({
          access_token: token,
          refresh_token: "refresh-secret",
          expires_in: 3600,
        }), { status: 200 });
      }
      if (url === "https://directory.example/account/machines") {
        return new Response(JSON.stringify({
          machines: [{
            machineKey: "alpha",
            deviceId: "alpha",
            name: "windows alpha",
            reachableEndpoints: [],
            online: true,
          }],
        }), { status: 200 });
      }
      if (url === "https://directory.example/account/machines/alpha") {
        return new Response(JSON.stringify({
          ok: false,
          code: "activity_purge_failed",
          machineRemoved: true,
        }), { status: 502 });
      }
      return new Response(JSON.stringify({ machines: [] }), { status: 200 });
    }) as typeof fetch;
    const client = new BrowserAccountClient({
      config: {
        issuer: "https://clerk.example",
        clientId: "client_ade",
        directoryBaseUrl: "https://directory.example",
        relayBaseUrls: ["wss://relay.example"],
      },
      fetchImpl,
      location,
      history: { replaceState: () => {} },
      storage: new MemorySessionStorage(),
      sessionStore: new BrowserAccountSessionStore(new MemoryStorage()),
    });
    await completeSignIn(client, location, assigned);
    expect(client.getSnapshot().machines.map((machine) => machine.machineKey)).toEqual(["alpha"]);
    await expect(client.removeMachine("alpha")).rejects.toThrow(
      "Removed from your account, but its Activity could not be cleared",
    );
    expect(client.getSnapshot().machines).toEqual([]);
  });

  it("preserves the roster after an unrelated 502 response", async () => {
    const assigned: string[] = [];
    const location = browserLocation(assigned);
    const token = accessToken();
    const fetchImpl = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url === "https://clerk.example/oauth/token") {
        return new Response(JSON.stringify({
          access_token: token,
          refresh_token: "refresh-secret",
          expires_in: 3600,
        }), { status: 200 });
      }
      if (url === "https://directory.example/account/machines") {
        return new Response(JSON.stringify({
          machines: [{
            machineKey: "alpha",
            deviceId: "alpha",
            name: "windows alpha",
            reachableEndpoints: [],
            online: true,
          }],
        }), { status: 200 });
      }
      if (url === "https://directory.example/account/machines/alpha") {
        return new Response(JSON.stringify({ error: "upstream unavailable" }), { status: 502 });
      }
      return new Response(JSON.stringify({ machines: [] }), { status: 200 });
    }) as typeof fetch;
    const client = new BrowserAccountClient({
      config: {
        issuer: "https://clerk.example",
        clientId: "client_ade",
        directoryBaseUrl: "https://directory.example",
        relayBaseUrls: ["wss://relay.example"],
      },
      fetchImpl,
      location,
      history: { replaceState: () => {} },
      storage: new MemorySessionStorage(),
      sessionStore: new BrowserAccountSessionStore(new MemoryStorage()),
    });
    await completeSignIn(client, location, assigned);
    await expect(client.removeMachine("alpha")).rejects.toThrow("Couldn't remove that machine (502)");
    expect(client.getSnapshot().machines.map((machine) => machine.machineKey)).toEqual(["alpha"]);
  });

  it("turns a hung directory delete into a timeout the confirm sheet can dismiss", async () => {
    const assigned: string[] = [];
    const location = browserLocation(assigned);
    const token = accessToken();
    const fetchImpl = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      if (url === "https://clerk.example/oauth/token") {
        return new Response(JSON.stringify({
          access_token: token,
          refresh_token: "refresh-secret",
          expires_in: 3600,
        }), { status: 200 });
      }
      if (url === "https://directory.example/account/machines/alpha") {
        const error = new Error("The operation was aborted.");
        error.name = "AbortError";
        expect(init?.signal).toBeTruthy();
        throw error;
      }
      return new Response(JSON.stringify({
        machines: [{ machineKey: "alpha", name: "windows alpha", reachableEndpoints: [], online: true }],
      }), { status: 200 });
    }) as typeof fetch;
    const client = new BrowserAccountClient({
      config: {
        issuer: "https://clerk.example",
        clientId: "client_ade",
        directoryBaseUrl: "https://directory.example",
        relayBaseUrls: ["wss://relay.example"],
      },
      fetchImpl,
      location,
      history: { replaceState: () => {} },
      storage: new MemorySessionStorage(),
      sessionStore: new BrowserAccountSessionStore(new MemoryStorage()),
    });
    await completeSignIn(client, location, assigned);
    await expect(client.removeMachine("alpha")).rejects.toThrow("Removal timed out");
  });

  it("says it knows Pricing v3 on every cloud call, the account read and billing as the cloud client does", async () => {
    // Without the header the server answers as to an older build: no `pricing`, no `sponsored` on a paid plan.
    const assigned: string[] = [];
    const location = browserLocation(assigned);
    const token = accessToken();
    const sent = new Map<string, Headers>();
    const fetchImpl = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      if (url === "https://clerk.example/oauth/token") {
        return new Response(JSON.stringify({ access_token: token, refresh_token: "refresh-secret", expires_in: 3600 }), { status: 200 });
      }
      if (url.startsWith("https://directory.example/cloud/")) {
        sent.set(`${init?.method ?? "GET"} ${new URL(url).pathname} ${sent.size}`, new Headers(init?.headers));
        return new Response(JSON.stringify({ plan: "paid", url: null }), { status: 200 });
      }
      return new Response(JSON.stringify({ machines: [] }), { status: 200 });
    }) as typeof fetch;
    const client = new BrowserAccountClient({
      config: { issuer: "https://clerk.example", clientId: "client_ade", directoryBaseUrl: "https://directory.example", relayBaseUrls: ["wss://relay.example"] },
      fetchImpl,
      location,
      history: { replaceState: () => {} },
      storage: new MemorySessionStorage(),
      sessionStore: new BrowserAccountSessionStore(new MemoryStorage()),
    });
    await completeSignIn(client, location, assigned);
    await client.cloudRequest({ method: "GET", path: CLOUD_PATHS.account });
    await client.cloudRequest({ method: "GET", path: CLOUD_PATHS.access });
    await client.cloudRequest({ method: "POST", path: CLOUD_PATHS.billingPortal, body: {} });
    await webAccountCloudApi(client)!.account();
    expect([...sent.keys()].map((key) => key.split(" ").slice(0, 2).join(" "))).toEqual([
      `GET ${CLOUD_PATHS.account}`, `GET ${CLOUD_PATHS.access}`, `POST ${CLOUD_PATHS.billingPortal}`, `GET ${CLOUD_PATHS.account}`,
    ]);
    for (const headers of sent.values()) expect(headers.get(CLOUD_PRICING_HEADER)).toBe(CLOUD_PRICING_VERSION);
  });

  it("ignores stale applyBootstrapMachines payloads after sign-out or newer directory updates", async () => {
    const assigned: string[] = [];
    const location = browserLocation(assigned);
    const token = accessToken();
    const fetchImpl = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url === "https://clerk.example/oauth/token") {
        return new Response(JSON.stringify({ access_token: token, refresh_token: "refresh-secret", expires_in: 3600 }), { status: 200 });
      }
      return new Response(JSON.stringify({ machines: [] }), { status: 200 });
    }) as typeof fetch;
    const client = new BrowserAccountClient({
      config: { issuer: "https://clerk.example", clientId: "client_ade", directoryBaseUrl: "https://directory.example", relayBaseUrls: ["wss://relay.example"] },
      fetchImpl,
      location,
      history: { replaceState: () => {} },
      storage: new MemorySessionStorage(),
      sessionStore: new BrowserAccountSessionStore(new MemoryStorage()),
    });
    await completeSignIn(client, location, assigned);
    const lease = client.captureSessionLease();
    const epoch = client.directoryMachinesEpoch();
    expect(lease).not.toBeNull();

    // Matching lease & epoch applies cleanly.
    await client.applyBootstrapMachines({
      machines: [{
        machineKey: "machine-a",
        deviceId: "dev-a",
        displayName: "Mac A",
        online: true,
        reachableEndpoints: [],
      }],
    }, lease, epoch);
    expect(client.getSnapshot().machines.map((m) => m.machineKey)).toEqual(["machine-a"]);

    // Older epoch is ignored so stale bootstrap never overwrites a fresher read.
    await client.applyBootstrapMachines({
      machines: [{
        machineKey: "machine-stale",
        deviceId: "dev-stale",
        displayName: "Stale",
        online: true,
        reachableEndpoints: [],
      }],
    }, lease, epoch);
    expect(client.getSnapshot().machines.map((m) => m.machineKey)).toEqual(["machine-a"]);

    // Sign-out invalidates the prior lease so late bootstrap never repopulates machines.
    await client.signOut();
    await client.applyBootstrapMachines({
      machines: [{
        machineKey: "machine-leaked",
        deviceId: "dev-leaked",
        displayName: "Leaked",
        online: true,
        reachableEndpoints: [],
      }],
    }, lease);
    expect(client.getSnapshot().machines).toEqual([]);
  });
});
