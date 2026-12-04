import { describe, expect, it, vi } from "vitest";
import type { AdeAccountMachine } from "../../../../desktop/src/shared/types/account";
import type { RemoteRuntimeTarget } from "../../../../desktop/src/shared/types/remoteRuntime";
import type { DesktopPairedMachineCredentials } from "../../../../desktop/src/shared/types/pairedRuntime";
import {
  DEFAULT_ADE_ACCOUNT_DIRECTORY_URL,
  DEVELOPMENT_ADE_ACCOUNT_DIRECTORY_URL,
} from "../../../../desktop/src/shared/accountDirectory";
import {
  AccountMachineActivityPurgeError,
  AccountMachineDirectoryService,
  reconcileAccountOwnedMachineTrust,
} from "./accountMachineDirectoryService";

function machine(overrides: Partial<AdeAccountMachine> = {}): AdeAccountMachine {
  return {
    machineKey: "mk-studio",
    deviceId: "device-studio",
    name: "Studio",
    platform: "macOS",
    deviceType: "desktop",
    reachableEndpoints: [{ kind: "relay", url: "wss://relay.example/connect/mk-studio" }],
    lastSeenAt: Date.now(),
    online: true,
    ...overrides,
  };
}

function directoryFetch(machines: AdeAccountMachine[], status = 200): typeof fetch {
  return vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => new Response(
    status === 200 ? JSON.stringify({ machines }) : null,
    { status, headers: { "content-type": "application/json" } },
  )) as typeof fetch;
}

describe("AccountMachineDirectoryService", () => {
  it("keeps every machine for a session that is only gone for now, and forgets them all on a real sign-out", () => {
    const pairedPrune = vi.fn();
    const targetPrune = vi.fn();
    const remove = vi.fn();
    const manualCredential = {
      hostIdentity: { deviceId: "pin-host" },
      machineKey: null,
      accountOwnerUserId: null,
    } as unknown as DesktopPairedMachineCredentials;
    const pairedRemoveAll = vi.fn(() => [manualCredential]);
    const targetRemoveAll = vi.fn(() => [{ id: "pin-target" } as RemoteRuntimeTarget]);
    const stores = {
      pairedStore: { pruneAccountOwned: pairedPrune, removeAll: pairedRemoveAll },
      targetRegistry: {
        pruneAccountOwned: targetPrune,
        removeAll: targetRemoveAll,
        list: vi.fn(() => []),
        remove,
      },
    };

    expect(reconcileAccountOwnedMachineTrust(null, stores)).toEqual({
      removedTargetIds: [],
      removedCredentialHostIds: [],
    });
    expect(pairedPrune).not.toHaveBeenCalled();
    expect(targetPrune).not.toHaveBeenCalled();
    expect(pairedRemoveAll).not.toHaveBeenCalled();
    expect(targetRemoveAll).not.toHaveBeenCalled();
    expect(remove).not.toHaveBeenCalled();

    expect(reconcileAccountOwnedMachineTrust(null, { ...stores, signedOut: true })).toEqual({
      removedTargetIds: ["pin-target"],
      removedCredentialHostIds: ["pin-host"],
    });
  });

  it("removes a different account's client trust together and preserves direct pairings", () => {
    const removedCredential = {
      hostIdentity: { deviceId: "account-host" },
      machineKey: "account-key",
    } as DesktopPairedMachineCredentials;
    const directTarget = {
      id: "direct-target",
      pairedMachine: { hostIdentity: "direct-host", machineKey: null },
    } as RemoteRuntimeTarget;
    const orphanedHistoricalTarget = {
      id: "orphaned-target",
      pairedMachine: { hostIdentity: "account-host", machineKey: "account-key" },
    } as RemoteRuntimeTarget;
    const remove = vi.fn((id: string) => id === orphanedHistoricalTarget.id);
    const result = reconcileAccountOwnedMachineTrust("account-b", {
      pairedStore: {
        pruneAccountOwned: vi.fn(() => [removedCredential]),
        removeAll: vi.fn(() => []),
      },
      targetRegistry: {
        pruneAccountOwned: vi.fn(() => [{ id: "owned-target" } as RemoteRuntimeTarget]),
        removeAll: vi.fn(() => []),
        list: vi.fn(() => [directTarget, orphanedHistoricalTarget]),
        remove,
      },
    });

    expect(result).toEqual({
      removedTargetIds: ["owned-target", "orphaned-target"],
      removedCredentialHostIds: ["account-host"],
    });
    expect(remove).toHaveBeenCalledTimes(1);
    expect(remove).toHaveBeenCalledWith("orphaned-target");
    expect(remove).not.toHaveBeenCalledWith("direct-target");
  });

  it("keeps signed-out use local-first and does not call the directory", async () => {
    const fetchImpl = directoryFetch([]);
    const service = new AccountMachineDirectoryService({
      getStatus: () => ({ signedIn: false, userId: null, email: null, name: null, expiresAt: null }),
      getAccessToken: vi.fn(async () => "should-not-be-read"),
    }, { directoryBaseUrl: () => "https://directory.example", fetchImpl });

    await expect(service.listMachines()).resolves.toEqual({
      state: "signed_out",
      machines: [],
      message: null,
    });
    await expect(service.pairMachine("mk-studio")).rejects.toThrow(/daex login.*local/i);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("treats an unreadable stored session as unavailable, never as a sign-out", async () => {
    const fetchImpl = directoryFetch([]);
    const service = new AccountMachineDirectoryService({
      getStatus: () => ({ signedIn: false, userId: null, email: null, name: null, expiresAt: null }),
      getSessionReadState: () => "unreadable",
      getAccessToken: vi.fn(async () => "should-not-be-read"),
    }, { directoryBaseUrl: () => "https://directory.example", fetchImpl });

    await expect(service.listMachines()).resolves.toMatchObject({
      state: "unavailable",
      machines: [],
    });
    // The failure must not tell the user to sign in — their session is intact.
    await expect(service.deleteMachine("mk-studio")).rejects.toThrow(
      /couldn't read this computer's saved sign-in/i,
    );
    await expect(service.renameMachine("mk-studio", "Studio")).rejects.toThrow(
      /couldn't read this computer's saved sign-in/i,
    );
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("reports a provider-rejected session as expired rather than never-signed-in", async () => {
    const fetchImpl = directoryFetch([]);
    const service = new AccountMachineDirectoryService({
      getStatus: () => ({
        signedIn: false,
        userId: null,
        email: null,
        name: null,
        expiresAt: null,
        sessionState: "expired",
      }),
      getSessionReadState: () => "missing",
      getAccessToken: vi.fn(async () => "should-not-be-read"),
    }, { directoryBaseUrl: () => "https://directory.example", fetchImpl });

    await expect(service.listMachines()).resolves.toMatchObject({
      state: "auth_expired",
      machines: [],
    });
    await expect(service.deleteMachine("mk-studio")).rejects.toThrow(/sign-in expired/i);
    await expect(service.renameMachine("mk-studio", "Studio")).rejects.toThrow(/sign-in expired/i);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("still says 'not signed in' for a genuinely absent session", async () => {
    const service = new AccountMachineDirectoryService({
      getStatus: () => ({ signedIn: false, userId: null, email: null, name: null, expiresAt: null }),
      getSessionReadState: () => "missing",
      getAccessToken: vi.fn(async () => "should-not-be-read"),
    }, { directoryBaseUrl: () => "https://directory.example", fetchImpl: directoryFetch([]) });

    await expect(service.deleteMachine("mk-studio")).rejects.toThrow(/Not signed in/);
  });

  it("refreshes a provisioned account token before listing machines", async () => {
    const getAccessToken = vi.fn(async () => "refreshed-account-token");
    const fetchImpl = directoryFetch([machine()]);
    const service = new AccountMachineDirectoryService({
      getStatus: () => ({
        signedIn: false,
        userId: null,
        email: null,
        name: null,
        expiresAt: null,
        source: "env-token",
      }),
      getAccessToken,
    }, { directoryBaseUrl: () => "https://directory.example", fetchImpl });

    await expect(service.listMachines()).resolves.toMatchObject({
      state: "ok",
      machines: [{ machineKey: "mk-studio" }],
    });
    expect(getAccessToken).toHaveBeenCalledOnce();
    expect(new Headers((fetchImpl as ReturnType<typeof vi.fn>).mock.calls[0]?.[1]?.headers)
      .get("authorization")).toBe("Bearer refreshed-account-token");
  });

  it("force-refreshes and retries once when the directory first returns 401", async () => {
    const getAccessToken = vi.fn(async (options?: { forceRefresh?: boolean }) =>
      options?.forceRefresh ? "fresh-account-token" : "stale-account-token");
    const fetchImpl = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      const authorization = new Headers(init?.headers).get("authorization");
      return authorization === "Bearer fresh-account-token"
        ? new Response(JSON.stringify({ machines: [machine()] }), {
            status: 200,
            headers: { "content-type": "application/json" },
          })
        : new Response(JSON.stringify({ error: "expired" }), {
            status: 401,
            headers: { "content-type": "application/json" },
          });
    }) as typeof fetch;
    const service = new AccountMachineDirectoryService({
      getStatus: () => ({
        signedIn: true,
        userId: "user",
        email: null,
        name: null,
        expiresAt: null,
      }),
      getAccessToken,
    }, { directoryBaseUrl: () => "https://directory.example", fetchImpl });

    await expect(service.listMachines()).resolves.toMatchObject({
      state: "ok",
      machines: [{ machineKey: "mk-studio" }],
    });
    expect(getAccessToken).toHaveBeenNthCalledWith(1);
    expect(getAccessToken).toHaveBeenNthCalledWith(2, { forceRefresh: true });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it("force-refreshes and retries a machine deletion only once after 401", async () => {
    const getAccessToken = vi.fn(async (options?: { forceRefresh?: boolean }) =>
      options?.forceRefresh ? "fresh-account-token" : "stale-account-token");
    const fetchImpl = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) =>
      new Response(null, {
        status: new Headers(init?.headers).get("authorization") === "Bearer fresh-account-token"
          ? 204
          : 401,
      })) as typeof fetch;
    const service = new AccountMachineDirectoryService({
      getStatus: () => ({
        signedIn: true,
        userId: "user",
        email: null,
        name: null,
        expiresAt: null,
      }),
      getAccessToken,
    }, { directoryBaseUrl: () => "https://directory.example", fetchImpl });

    await expect(service.deleteMachine("mk-studio")).resolves.toEqual({
      ok: true,
      machineKey: "mk-studio",
    });
    expect(getAccessToken).toHaveBeenNthCalledWith(1);
    expect(getAccessToken).toHaveBeenNthCalledWith(2, { forceRefresh: true });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it("deletes a machine through the authenticated account directory route", async () => {
    const fetchImpl = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) =>
      new Response(JSON.stringify({ ok: true, machineKey: "mk/studio" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      })) as typeof fetch;
    const service = new AccountMachineDirectoryService({
      getStatus: () => ({
        signedIn: true,
        userId: "user",
        email: null,
        name: null,
        expiresAt: null,
      }),
      getAccessToken: async () => "account-token",
    }, {
      directoryBaseUrl: () => "https://directory.example",
      fetchImpl,
    });

    await expect(service.deleteMachine("  mk/studio  ")).resolves.toEqual({
      ok: true,
      machineKey: "mk/studio",
    });
    expect(fetchImpl).toHaveBeenCalledOnce();
    const [input, init] = (fetchImpl as ReturnType<typeof vi.fn>).mock.calls[0]!;
    expect(input).toBe("https://directory.example/account/machines/mk%2Fstudio");
    expect(String(input)).not.toContain("account-token");
    expect(init).toMatchObject({
      method: "DELETE",
      credentials: "omit",
      referrerPolicy: "no-referrer",
      redirect: "error",
    });
    expect(new Headers(init?.headers).get("authorization")).toBe("Bearer account-token");
    expect(new Headers(init?.headers).get("x-ade-correlation-id"))
      .toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
  });

  it("reports a removal that left the machine's Activity behind", async () => {
    const fetchImpl = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) =>
      new Response(
        JSON.stringify({
          ok: false,
          code: "activity_purge_failed",
          machineKey: "mk-studio",
          machineRemoved: true,
          activityPurged: false,
          detail: "activity relay returned 500",
        }),
        { status: 502, headers: { "content-type": "application/json" } },
      )) as typeof fetch;
    const service = new AccountMachineDirectoryService({
      getStatus: () => ({
        signedIn: true,
        userId: "user",
        email: null,
        name: null,
        expiresAt: null,
      }),
      getAccessToken: async () => "account-token",
    }, { directoryBaseUrl: () => "https://directory.example", fetchImpl });

    // The roster row is gone, so this is not "try the removal again" — it is a
    // partial removal the user can see in Activity.
    const failure = await service.deleteMachine("mk-studio").catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(AccountMachineActivityPurgeError);
    expect(failure).toMatchObject({
      code: "activity_purge_failed",
      machineKey: "mk-studio",
      machineRemoved: true,
      detail: "activity relay returned 500",
    });
    expect((failure as Error).message).toMatch(/Activity couldn't be cleared/);
  });

  it("renames a machine through the authenticated account directory route", async () => {
    const fetchImpl = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) =>
      new Response(JSON.stringify(machine({
        name: "Build Mac",
        customName: "Build Mac",
      })), {
        status: 200,
        headers: { "content-type": "application/json" },
      })) as typeof fetch;
    const service = new AccountMachineDirectoryService({
      getStatus: () => ({
        signedIn: true,
        userId: "user",
        email: null,
        name: null,
        expiresAt: null,
      }),
      getAccessToken: async () => "account-token",
    }, {
      directoryBaseUrl: () => "https://directory.example",
      fetchImpl,
    });

    await expect(service.renameMachine(" mk-studio ", " Build Mac ")).resolves.toMatchObject({
      machineKey: "mk-studio",
      name: "Build Mac",
      customName: "Build Mac",
    });
    const [input, init] = (fetchImpl as ReturnType<typeof vi.fn>).mock.calls[0]!;
    expect(input).toBe("https://directory.example/account/machines/mk-studio");
    expect(init).toMatchObject({
      method: "PATCH",
      body: JSON.stringify({ customName: "Build Mac" }),
      credentials: "omit",
      referrerPolicy: "no-referrer",
      redirect: "error",
    });
    expect(new Headers(init?.headers).get("authorization")).toBe("Bearer account-token");
    expect(new Headers(init?.headers).get("content-type")).toBe("application/json");
  });

  it("uses the hosted directory when the machine override is blank", async () => {
    const prior = process.env.ADE_ACCOUNT_DIRECTORY_URL;
    process.env.ADE_ACCOUNT_DIRECTORY_URL = "   ";
    try {
      const fetchImpl = directoryFetch([]);
      const service = new AccountMachineDirectoryService({
        getStatus: () => ({ signedIn: true, userId: "user", email: null, name: null, expiresAt: null }),
        getAccessToken: async () => "account-token",
      }, { fetchImpl });

      await expect(service.listMachines()).resolves.toMatchObject({ state: "ok" });
      expect((fetchImpl as ReturnType<typeof vi.fn>).mock.calls[0]?.[0]).toBe(
        `${DEFAULT_ADE_ACCOUNT_DIRECTORY_URL}/account/machines`,
      );
    } finally {
      if (prior == null) delete process.env.ADE_ACCOUNT_DIRECTORY_URL;
      else process.env.ADE_ACCOUNT_DIRECTORY_URL = prior;
    }
  });

  it("ignores the raw development directory environment fallback when packaged", async () => {
    vi.stubEnv("ADE_RUNTIME_PACKAGED", "1");
    vi.stubEnv("ADE_ALLOW_DEVELOPMENT_CLERK", "");
    vi.stubEnv("ADE_ACCOUNT_DIRECTORY_URL", `${DEVELOPMENT_ADE_ACCOUNT_DIRECTORY_URL}/tenant`);
    try {
      const fetchImpl = directoryFetch([]);
      const service = new AccountMachineDirectoryService({
        getStatus: () => ({ signedIn: true, userId: "user", email: null, name: null, expiresAt: null }),
        getAccessToken: async () => "account-token",
      }, { fetchImpl });

      await expect(service.listMachines()).resolves.toMatchObject({ state: "ok" });
      await expect(service.deleteMachine("mk-studio")).resolves.toEqual({
        ok: true,
        machineKey: "mk-studio",
      });
      expect((fetchImpl as ReturnType<typeof vi.fn>).mock.calls.map(([input]) => input)).toEqual([
        `${DEFAULT_ADE_ACCOUNT_DIRECTORY_URL}/account/machines`,
        `${DEFAULT_ADE_ACCOUNT_DIRECTORY_URL}/account/machines/mk-studio`,
      ]);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("ignores an explicit development directory callback when packaged", async () => {
    vi.stubEnv("ADE_RUNTIME_PACKAGED", "1");
    vi.stubEnv("ADE_ALLOW_DEVELOPMENT_CLERK", "");
    try {
      const fetchImpl = directoryFetch([]);
      const service = new AccountMachineDirectoryService({
        getStatus: () => ({ signedIn: true, userId: "user", email: null, name: null, expiresAt: null }),
        getAccessToken: async () => "account-token",
      }, {
        directoryBaseUrl: () => `${DEVELOPMENT_ADE_ACCOUNT_DIRECTORY_URL}/tenant`,
        fetchImpl,
      });

      await expect(service.listMachines()).resolves.toMatchObject({ state: "ok" });
      await expect(service.deleteMachine("mk-studio")).resolves.toEqual({
        ok: true,
        machineKey: "mk-studio",
      });
      expect((fetchImpl as ReturnType<typeof vi.fn>).mock.calls.map(([input]) => input)).toEqual([
        `${DEFAULT_ADE_ACCOUNT_DIRECTORY_URL}/account/machines`,
        `${DEFAULT_ADE_ACCOUNT_DIRECTORY_URL}/account/machines/mk-studio`,
      ]);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("keeps machines without a live presence or verified relay visible but rejects connecting", async () => {
    const offline = machine({ online: false, lastSeenAt: 1, reachableEndpoints: [] });
    const service = new AccountMachineDirectoryService({
      getStatus: () => ({ signedIn: true, userId: "user", email: null, name: null, expiresAt: null }),
      getAccessToken: async () => "account-token",
    }, {
      directoryBaseUrl: () => "https://directory.example",
      fetchImpl: directoryFetch([offline]),
    });

    await expect(service.listMachines()).resolves.toMatchObject({
      state: "ok",
      machines: [{ machineKey: "mk-studio", online: false, lastSeenAt: 1 }],
    });
    await expect(service.pairMachine("mk-studio")).rejects.toThrow(/offline/i);
  });

  it("fails ambiguous names with stable choices and reports directory auth expiry", async () => {
    const account = {
      getStatus: () => ({ signedIn: true, userId: "user", email: null, name: null, expiresAt: null }),
      getAccessToken: async () => "account-token",
    };
    const ambiguous = new AccountMachineDirectoryService(account, {
      directoryBaseUrl: () => "https://directory.example",
      fetchImpl: directoryFetch([
        machine({ machineKey: "mk-a", deviceId: "dev-a" }),
        machine({ machineKey: "mk-b", deviceId: "dev-b" }),
      ]),
    });
    await expect(ambiguous.pairMachine("Studio")).rejects.toThrow(/ambiguous.*mk-a.*mk-b/i);

    const expired = new AccountMachineDirectoryService(account, {
      directoryBaseUrl: () => "https://directory.example",
      fetchImpl: vi.fn(async () => new Response(JSON.stringify({ message: "invalid issuer" }), {
        status: 401,
        headers: { "content-type": "application/json" },
      })) as typeof fetch,
    });
    await expect(expired.listMachines()).resolves.toMatchObject({
      state: "auth_expired",
      message: expect.stringContaining("Reason: invalid issuer"),
    });
  });

  it("pairs stale directory presence through a verified account relay and saves a paired machine target", async () => {
    const onStage = vi.fn();
    const pairWithAccountMachine = vi.fn(async (): Promise<Pick<
      DesktopPairedMachineCredentials,
      "hostIdentity" | "endpoints"
    >> => ({
      hostIdentity: {
        deviceId: "device-studio",
        siteId: "host-site",
        name: "Studio",
        platform: "macOS",
        deviceType: "desktop",
      },
      endpoints: ["wss://relay.example/connect/mk-studio", "ws://10.0.0.8:8787/"],
    }));
    const savedTarget: RemoteRuntimeTarget = {
      id: "target-account-studio",
      name: "Studio",
      hostname: "10.0.0.8",
      transport: "paired",
      pairedMachine: { hostIdentity: "device-studio", machineKey: "mk-studio" },
      sshUser: null,
      port: null,
      sshKeyPath: null,
      routes: [],
      lastSeenArch: null,
      runtimeBinaryVersion: null,
      lastConnectedAt: null,
    };
    const save = vi.fn(() => savedTarget);
    const service = new AccountMachineDirectoryService({
      getStatus: () => ({ signedIn: true, userId: "user", email: null, name: null, expiresAt: null }),
      getAccessToken: async () => "account-token",
    }, {
      directoryBaseUrl: () => "https://directory.example",
      fetchImpl: directoryFetch([machine({
        online: false,
        lastSeenAt: 1,
        pubkey: "ed25519:directory-key",
      })]),
      deviceName: () => "ADE CLI test",
      pairedStore: { pairWithAccountMachine },
      targetRegistry: { save },
      appVersion: "1.2.3",
      relayBaseUrls: ["https://relay.example"],
    });

    await expect(service.pairMachine("mk-studio", { onStage })).resolves.toEqual({
      targetId: "target-account-studio",
      machineKey: "mk-studio",
      deviceId: "device-studio",
      name: "Studio",
    });
    expect(pairWithAccountMachine).toHaveBeenCalledWith(
      expect.objectContaining({
        machineKey: "mk-studio",
        online: false,
        pubkey: "ed25519:directory-key",
      }),
      "account-token",
      "ADE CLI test",
      {
        appVersion: "1.2.3",
        relayBaseUrls: ["https://relay.example"],
        accountOwnerUserId: "user",
        authorizeAccountCommit: expect.any(Function),
        onStage,
      },
    );
    expect(save).toHaveBeenCalledWith(expect.objectContaining({
      transport: "paired",
      pairedMachine: { hostIdentity: "device-studio", machineKey: "mk-studio" },
      routes: [],
    }));
  });

  // A prior pairing goes back only when it holds the secret the host kept. A
  // host that minted a new secret no longer accepts the prior one, and saving
  // it back would mean "pair it again" on every connect.
  it.each([
    { name: "sign-out", nextUserId: null, nextToken: null, priorSecret: null, savedSecret: null },
    { name: "account switch", nextUserId: "user-b", nextToken: "token-b", priorSecret: null, savedSecret: null },
    {
      name: "account switch after the host replaced the prior secret",
      nextUserId: "user-b",
      nextToken: "token-b",
      priorSecret: "prior-secret",
      savedSecret: null,
    },
    {
      name: "account switch after the host kept the prior secret",
      nextUserId: "user-b",
      nextToken: "token-b",
      priorSecret: "paired-secret",
      savedSecret: "paired-secret",
    },
  ])("does not save a machine when $name wins a deferred account hello", async ({
    nextUserId,
    nextToken,
    priorSecret,
    savedSecret,
  }) => {
    let userId: string | null = "user-a";
    let token: string | null = "token-a";
    let finishPairing: ((value: DesktopPairedMachineCredentials) => void) | null = null;
    let markPairingStarted: (() => void) | null = null;
    const pairingStarted = new Promise<void>((resolve) => {
      markPairingStarted = resolve;
    });
    let stored: DesktopPairedMachineCredentials | null = priorSecret
      ? {
        version: 1,
        hostIdentity: {
          deviceId: "device-studio",
          siteId: "host-site",
          name: "Studio",
          platform: "macOS",
          deviceType: "desktop",
        },
        machineKey: "mk-studio",
        accountOwnerUserId: null,
        deviceId: "client-a",
        siteId: "client-site-a",
        deviceName: "ADE CLI",
        secret: priorSecret,
        dpopPrivateKey: "private-key",
        dpopPublicKey: "public-key",
        endpoints: ["ws://studio.local:8787"],
        relayUrl: null,
        endpointStates: [],
        createdAt: "2026-07-01T00:00:00.000Z",
        updatedAt: "2026-07-01T00:00:00.000Z",
      }
      : null;
    const pairWithAccountMachine = vi.fn(async () => {
      markPairingStarted?.();
      const credentials = await new Promise<DesktopPairedMachineCredentials>((resolve) => {
        finishPairing = resolve;
      });
      // Model a pairer that committed immediately before its promise resolved.
      stored = credentials;
      return credentials;
    });
    const saveTarget = vi.fn();
    const service = new AccountMachineDirectoryService({
      getStatus: () => ({
        signedIn: userId != null,
        userId,
        email: null,
        name: null,
        expiresAt: null,
      }),
      getAccessToken: async () => {
        if (!token) throw new Error("Signed out");
        return token;
      },
    }, {
      pairedStore: {
        pairWithAccountMachine,
        get: () => stored,
        save: (credentials) => {
          stored = credentials;
          return credentials;
        },
        remove: () => {
          stored = null;
          return true;
        },
      },
      targetRegistry: { save: saveTarget },
    });

    const pairing = service.pairListedMachine(machine());
    await pairingStarted;
    userId = nextUserId;
    token = nextToken;
    finishPairing!({
      version: 1,
      hostIdentity: {
        deviceId: "device-studio",
        siteId: "host-site",
        name: "Studio",
        platform: "macOS",
        deviceType: "desktop",
      },
      machineKey: "mk-studio",
      accountOwnerUserId: "user-a",
      deviceId: "client-a",
      siteId: "client-site-a",
      deviceName: "ADE CLI",
      secret: "paired-secret",
      dpopPrivateKey: "private-key",
      dpopPublicKey: "public-key",
      endpoints: ["wss://relay.example/connect/mk-studio"],
      relayUrl: "wss://relay.example/connect/mk-studio",
      endpointStates: [],
      createdAt: "2026-07-15T00:00:00.000Z",
      updatedAt: "2026-07-15T00:00:00.000Z",
    });

    await expect(pairing).rejects.toThrow(/account changed/i);
    expect((stored as DesktopPairedMachineCredentials | null)?.secret ?? null).toBe(savedSecret);
    expect(saveTarget).not.toHaveBeenCalled();
  });

  it("finds and removes only hand-added local servers and prunes dropped account machines without touching manual servers", async () => {
    const {
      findHandAddedLocalTargets,
      pruneLocalTargetsForDroppedMachines,
      removeHandAddedLocalTarget,
    } = await import("./accountMachineDirectoryService");

    const targets = [
      { id: "ssh-1", name: "Build Box", transport: "ssh", hostname: "10.0.0.10" },
      { id: "ssh-2", name: "Shared Name", transport: "ssh", hostname: "10.0.0.11" },
      { id: "ssh-3", name: "Shared Name", transport: "ssh", hostname: "10.0.0.12" },
      {
        id: "acct-1",
        name: "Account Laptop",
        transport: "paired",
        hostname: "laptop.local",
        accountOwnerUserId: "user_1",
        pairedMachine: { hostIdentity: "dev-laptop", machineKey: "mk-laptop" },
      },
    ];
    const removedIds: string[] = [];
    const removedPairings: string[] = [];
    const targetRegistry = {
      list: () => targets.filter((t) => !removedIds.includes(t.id)),
      remove: (id: string) => {
        const exists = targets.some((t) => t.id === id && !removedIds.includes(t.id));
        if (exists) removedIds.push(id);
        return exists;
      },
    };
    const pairedStore = {
      remove: (id: string) => {
        removedPairings.push(id);
        return true;
      },
    };

    // Account-owned targets are never returned as hand-added local servers.
    expect(findHandAddedLocalTargets("Account Laptop", { targetRegistry: targetRegistry as never })).toEqual([]);
    // Ambiguous hand-added server name returns all matches so callers can reject cleanly.
    expect(findHandAddedLocalTargets("Shared Name", { targetRegistry: targetRegistry as never }).map((t) => t.id)).toEqual(["ssh-2", "ssh-3"]);
    // Removing a unique hand-added server removes it from the local target registry.
    const removed = removeHandAddedLocalTarget("Build Box", {
      targetRegistry: targetRegistry as never,
      pairedStore,
    });
    expect(removed?.id).toBe("ssh-1");
    expect(removedIds).toEqual(["ssh-1"]);

    // Pruning dropped account machines removes matching account targets & pairings (case-insensitive) without touching manual SSH servers.
    const pruned = pruneLocalTargetsForDroppedMachines(
      [{ machineKey: "MK-LAPTOP", deviceId: "dev-laptop" }],
      { targetRegistry: targetRegistry as never, pairedStore },
    );
    expect(pruned).toEqual(["acct-1"]);
    expect(removedPairings).toEqual(expect.arrayContaining(["dev-laptop", "MK-LAPTOP"]));
    expect(targetRegistry.list().map((t) => t.id)).toEqual(["ssh-2", "ssh-3"]);
  });
});
