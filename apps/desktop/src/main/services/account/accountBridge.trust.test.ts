import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AdeAccountMachine } from "../../../shared/types/account";
import {
  accountMachinePairedSyncEndpoints,
  accountMachineSecureSyncEndpoints,
  DEFAULT_ADE_ACCOUNT_DIRECTORY_URL,
  DEFAULT_ADE_CLERK_ISSUER,
  DEVELOPMENT_ADE_ACCOUNT_DIRECTORY_URL,
  DEVELOPMENT_ADE_CLERK_ISSUER,
  fetchAccountMachines,
  isClerkDevelopmentIssuer,
  isDevelopmentAccountDirectoryUrl,
  MAX_ACCOUNT_DIRECTORY_ERROR_BYTES,
  MAX_ACCOUNT_DIRECTORY_RESPONSE_BYTES,
  officialAccountDirectoryUrlForIssuer,
  parseAccountMachinesPayload,
  resolveTrustedAccountDirectoryBaseUrl,
  resolveAccountHelloPairing,
  selectAccountMachine,
} from "../../../shared/accountDirectory";
import { parseTrustedDirectoryBaseUrl } from "./accountBridge";

const accountStatus = vi.hoisted(() => ({
  signedIn: false,
  userId: null as string | null,
  email: null,
  name: null,
  expiresAt: null,
  source: null,
  provider: null as "github" | null,
  imageUrl: null as string | null,
  sessionState: undefined as
    | "active"
    | "signed_out"
    | "expired"
    | "unreadable"
    | undefined,
}));
const sessionReadState = vi.hoisted(() => ({
  current: undefined as "available" | "missing" | "unreadable" | undefined,
}));
const pollLogin = vi.hoisted(() => vi.fn());
const signOut = vi.hoisted(() => vi.fn());
const deleteMachine = vi.hoisted(() => vi.fn());
const listMachines = vi.hoisted(() => vi.fn());
const pairMachine = vi.hoisted(() => vi.fn());
const observedDirectoryBaseUrls = vi.hoisted(() => [] as Array<string | null>);
const resolveOfficialAccountDirectoryBaseUrl = vi.hoisted(() => vi.fn(
  () => "https://ade-account-directory-production.arulsharma1028.workers.dev",
));
const logMachineEvent = vi.hoisted(() => vi.fn());

// Keeps pairing logs out of the real ~/.ade/runtime/desktop-main.jsonl.
vi.mock("../logging/machineLogger", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../logging/machineLogger")>()),
  logMachineEvent,
}));

vi.mock(
  "../../../../../ade-cli/src/services/account/sharedAccountAuthService",
  () => ({
    getSharedAccountAuthService: () => ({
      getStatus: () => ({ ...accountStatus }),
      startLogin: vi.fn(),
      pollLogin,
      cancelLogin: vi.fn(),
      signOut,
      getSessionReadState: () => sessionReadState.current,
    }),
    registerAccountConfigProjectRoot: vi.fn(),
    resolveAccountOAuthConfig: () => ({
      issuer: "https://clerk.ade-app.dev",
      clientId: "prod-client",
    }),
    resolveOfficialAccountDirectoryBaseUrl,
  }),
);

vi.mock(
  "../../../../../ade-cli/src/services/account/accountMachineDirectoryService",
  () => ({
    AccountMachineDirectoryService: class {
      private readonly options: { directoryBaseUrl(): string | null };

      constructor(
        _accountService: unknown,
        options: { directoryBaseUrl(): string | null },
      ) {
        this.options = options;
      }

      async listMachines() {
        observedDirectoryBaseUrls.push(this.options.directoryBaseUrl());
        return listMachines();
      }

      async pairMachine(
        machineKey: string,
        options?: {
          onStage?: (stage: {
            kind: "relay" | "tailnet" | "lan";
            phase: "connecting" | "verifying";
          }) => void;
        },
      ) {
        return pairMachine(machineKey, options);
      }

      async deleteMachine(machineKey: string) {
        return deleteMachine(machineKey);
      }
    },
  }),
);

afterEach(() => {
  vi.unstubAllEnvs();
});

vi.mock(
  "../../../../../ade-cli/src/services/projects/machineLayout",
  () => ({
    resolveMachineAdeLayout: () => ({ secretsDir: "/tmp/ade-account-lifecycle" }),
  }),
);

vi.mock("../secrets/projectSecretService", () => ({
  createProjectSecretService: () => ({ get: () => ({ value: "" }) }),
}));

function machine(overrides: Partial<AdeAccountMachine> = {}): AdeAccountMachine {
  return {
    machineKey: "mk-studio",
    deviceId: "device-studio",
    name: "Studio",
    platform: "macOS",
    deviceType: "desktop",
    reachableEndpoints: [],
    lastSeenAt: 1,
    online: true,
    ...overrides,
  };
}

// The bearer sent to the directory is the machine's account token, so the only
// security-relevant unit is where that token is allowed to go: an https origin,
// or http on a loopback host for local dev. Everything else must be rejected.
describe("parseTrustedDirectoryBaseUrl", () => {
  it("uses the hosted directory for absent or blank machine overrides", () => {
    expect(resolveTrustedAccountDirectoryBaseUrl(null)).toBe(
      DEFAULT_ADE_ACCOUNT_DIRECTORY_URL,
    );
    expect(resolveTrustedAccountDirectoryBaseUrl("   ")).toBe(
      DEFAULT_ADE_ACCOUNT_DIRECTORY_URL,
    );
  });

  it("maps only ADE's development issuer to the isolated development directory", () => {
    expect(officialAccountDirectoryUrlForIssuer(DEVELOPMENT_ADE_CLERK_ISSUER)).toBe(
      DEVELOPMENT_ADE_ACCOUNT_DIRECTORY_URL,
    );
    expect(officialAccountDirectoryUrlForIssuer(DEFAULT_ADE_CLERK_ISSUER)).toBe(
      DEFAULT_ADE_ACCOUNT_DIRECTORY_URL,
    );
    expect(officialAccountDirectoryUrlForIssuer("https://attacker.example")).toBe(
      DEFAULT_ADE_ACCOUNT_DIRECTORY_URL,
    );
  });

  it("detects only parsed Clerk development hosts as development issuers", () => {
    expect(isClerkDevelopmentIssuer(DEVELOPMENT_ADE_CLERK_ISSUER)).toBe(true);
    expect(isClerkDevelopmentIssuer("https://another.clerk.accounts.dev")).toBe(true);
    expect(isClerkDevelopmentIssuer("https://deep.tenant.clerk.accounts.dev/path")).toBe(true);
    expect(isClerkDevelopmentIssuer("https://another.clerk.accounts.dev./")).toBe(true);
    expect(isClerkDevelopmentIssuer(DEFAULT_ADE_CLERK_ISSUER)).toBe(false);
    expect(isClerkDevelopmentIssuer("https://clerk.example.com")).toBe(false);
    expect(isClerkDevelopmentIssuer("garbage")).toBe(false);
  });

  it("detects the development directory by trusted host regardless of path", () => {
    expect(isDevelopmentAccountDirectoryUrl(
      "https://ade-account-directory.arulsharma1028.workers.dev./tenant",
    )).toBe(true);
    expect(isDevelopmentAccountDirectoryUrl(DEVELOPMENT_ADE_ACCOUNT_DIRECTORY_URL)).toBe(true);
    expect(isDevelopmentAccountDirectoryUrl(DEFAULT_ADE_ACCOUNT_DIRECTORY_URL)).toBe(false);
    expect(isDevelopmentAccountDirectoryUrl(
      `${DEFAULT_ADE_ACCOUNT_DIRECTORY_URL}/tenant`,
    )).toBe(false);
    expect(isDevelopmentAccountDirectoryUrl(
      "https://ade-account-directory.arulsharma1028.workers.dev.attacker.example/tenant",
    )).toBe(false);
  });

  it("accepts an https URL and normalizes trailing slashes", () => {
    expect(parseTrustedDirectoryBaseUrl("https://directory.ade.dev/")).toBe(
      "https://directory.ade.dev",
    );
    expect(parseTrustedDirectoryBaseUrl("https://h/base/")).toBe("https://h/base");
    expect(parseTrustedDirectoryBaseUrl("https://h/")).toBe("https://h");
    expect(
      parseTrustedDirectoryBaseUrl("https://directory.ade.dev/account//"),
    ).toBe("https://directory.ade.dev/account");
  });

  it("accepts http on loopback hosts for local dev", () => {
    expect(parseTrustedDirectoryBaseUrl("http://localhost:8787")).toBe(
      "http://localhost:8787",
    );
    expect(parseTrustedDirectoryBaseUrl("http://127.0.0.1:8787/")).toBe(
      "http://127.0.0.1:8787",
    );
    expect(parseTrustedDirectoryBaseUrl("http://[::1]:8787")).toBe(
      "http://[::1]:8787",
    );
  });

  it("rejects http to a remote host", () => {
    expect(parseTrustedDirectoryBaseUrl("http://evil.example.com")).toBeNull();
    expect(
      parseTrustedDirectoryBaseUrl("http://directory.ade.dev/account"),
    ).toBeNull();
  });

  it("rejects bare, relative, or non-URL strings", () => {
    expect(parseTrustedDirectoryBaseUrl("directory.ade.dev")).toBeNull();
    expect(parseTrustedDirectoryBaseUrl("/account/machines")).toBeNull();
    expect(parseTrustedDirectoryBaseUrl("not a url")).toBeNull();
    expect(parseTrustedDirectoryBaseUrl("")).toBeNull();
    expect(parseTrustedDirectoryBaseUrl("   ")).toBeNull();
    expect(parseTrustedDirectoryBaseUrl(null)).toBeNull();
    expect(parseTrustedDirectoryBaseUrl(undefined)).toBeNull();
  });

  it("rejects non-http(s) schemes", () => {
    expect(parseTrustedDirectoryBaseUrl("ftp://directory.ade.dev")).toBeNull();
    expect(parseTrustedDirectoryBaseUrl("ws://localhost:8787")).toBeNull();
    expect(parseTrustedDirectoryBaseUrl("file:///etc/passwd")).toBeNull();
  });

  it("rejects credentials, query strings, and fragments", () => {
    expect(parseTrustedDirectoryBaseUrl("https://h?x=1")).toBeNull();
    expect(parseTrustedDirectoryBaseUrl("https://h#f")).toBeNull();
    expect(parseTrustedDirectoryBaseUrl("https://user:pass@h")).toBeNull();
  });
});

describe("shared account directory trust boundary", () => {
  it("uses only verified WSS relay routes for the account bearer, then admits direct routes for the paired secret", () => {
    const value = machine({
      reachableEndpoints: [
        { kind: "relay", url: "ws://relay.example/connect/mk-studio" },
        { kind: "relay", url: "wss://relay.example/connect/mk-studio?token=evil" },
        { kind: "relay", url: "wss://user:pass@relay.example/connect/mk-studio" },
        { kind: "lan", url: "wss://arbitrary.example/sync" },
        { kind: "lan", host: "10.0.0.8", port: 8787 },
        { kind: "tailnet", url: "ws://100.64.0.8:8787" },
        { kind: "relay", url: "wss://arbitrary-relay.example/connect/mk-studio" },
        { kind: "relay", url: "wss://relay.example/connect/wrong-machine" },
        { kind: "relay", url: "wss://relay.example/connect/mk-studio" },
      ],
    });

    expect(accountMachineSecureSyncEndpoints(value, ["https://relay.example"])).toEqual([
      "wss://relay.example/connect/mk-studio",
    ]);
    expect(accountMachinePairedSyncEndpoints(value, ["https://relay.example"])).toEqual([
      "ws://10.0.0.8:8787/",
      "ws://100.64.0.8:8787/",
      "wss://relay.example/connect/mk-studio",
    ]);
  });

  it("selects stable ids first and fails ambiguous display names with choices", () => {
    const machines = [
      machine({ machineKey: "mk-a", deviceId: "dev-a" }),
      machine({ machineKey: "mk-b", deviceId: "dev-b" }),
    ];
    expect(selectAccountMachine(machines, "dev-b").machineKey).toBe("mk-b");
    expect(() => selectAccountMachine(machines, "Studio"))
      .toThrow(/ambiguous.*mk-a.*mk-b/i);

    const collidingStableIds = [
      machine({ machineKey: "shared", deviceId: "dev-a", name: "First" }),
      machine({ machineKey: "mk-b", deviceId: "shared", name: "shared" }),
    ];
    expect(() => selectAccountMachine(collidingStableIds, "shared"))
      .toThrow(/identifier.*ambiguous.*shared.*mk-b/i);

    // A typed name finds the macOS one, curly apostrophe and all; whole words
    // inside a name need two of them, since one word routes too loosely.
    const named = [
      machine({ machineKey: "mk-studio", deviceId: "dev-s", name: "Arul’s Mac Studio" }),
      machine({ machineKey: "mk-book", deviceId: "dev-m", name: "Arul’s MacBook Pro" }),
    ];
    for (const typed of ["Arul's Mac Studio", "aruls mac studio", "ARUL´S MAC STUDIO", "mac studio"]) {
      expect(selectAccountMachine(named, typed).machineKey).toBe("mk-studio");
    }
    expect(() => selectAccountMachine(named, "mac")).toThrow(/not found/i);
    expect(() => selectAccountMachine(named, "mac studio", { exactOnly: true })).toThrow(/not found/i);
    expect(() => selectAccountMachine(named, "arul’s")).toThrow(/not found/i);
    const twins = [...named, machine({ machineKey: "mk-studio-2", deviceId: "dev-t", name: "Mac Studio (2)" })];
    expect(() => selectAccountMachine(twins, "mac studio")).toThrow(/ambiguous.*mk-studio.*mk-studio-2/i);

    // A second install on the same Mac keeps the host name under its own
    // shown name. The plain name, typed either way, is the first machine, not
    // a choice; only two machines that show the same name are ambiguous.
    const sameHost = [
      machine({ machineKey: "mk-studio", deviceId: "dev-s", name: "Arul’s Mac Studio" }),
      machine({ machineKey: "mk-dev-tabs", deviceId: "dev-d", name: "Arul’s Mac Studio", customName: "Arul’s Mac Studio (dev tabs)" }),
    ];
    for (const typed of ["Arul’s Mac Studio", "Arul's Mac Studio", "aruls mac studio"]) {
      expect(selectAccountMachine(sameHost, typed).machineKey).toBe("mk-studio");
    }
    expect(selectAccountMachine(sameHost, "Arul's Mac Studio", { exactOnly: true }).machineKey).toBe("mk-studio");
    expect(selectAccountMachine(sameHost, "arul's mac studio (dev tabs)").machineKey).toBe("mk-dev-tabs");
    const sameShownName = [...sameHost, machine({ machineKey: "mk-twin", deviceId: "dev-w", name: "Arul's Mac Studio" })];
    expect(() => selectAccountMachine(sameShownName, "Arul’s Mac Studio")).toThrow(/ambiguous.*mk-studio.*mk-twin/i);
  });

  it("never mixes a partial account pairing response with stored credentials", () => {
    const existingPairing = { deviceId: "browser-1", secret: "stored-secret" };
    expect(resolveAccountHelloPairing({
      accountPairing: undefined,
      existingPairing,
      expectedDeviceId: "browser-1",
    })).toEqual(existingPairing);
    expect(resolveAccountHelloPairing({
      accountPairing: { deviceId: "browser-1", secret: "" },
      existingPairing,
      expectedDeviceId: "browser-1",
    })).toBeNull();
  });

  it("bounds hostile directory payloads and reports auth expiry without leaking the bearer", async () => {
    const payload = parseAccountMachinesPayload({
      machines: [
        { ...machine(), machineKey: "x".repeat(513) },
        { ...machine(), reachableEndpoints: [{ kind: "relay", url: "javascript:alert(1)" }] },
        { ...machine(), machineKey: "duplicate" },
        { ...machine(), machineKey: "duplicate", name: "attacker overwrite" },
      ],
    });
    expect(payload).toHaveLength(2);
    expect(payload.find((entry) => entry.machineKey === "duplicate")?.name).toBe("Studio");

    const calls: Array<{ input: string; init?: RequestInit }> = [];
    const result = await fetchAccountMachines({
      baseUrl: "https://directory.example",
      accessToken: "top-secret-bearer",
      fetchImpl: async (input, init) => {
        calls.push({ input: String(input), init });
        return new Response(JSON.stringify({ error: "token expired" }), {
          status: 401,
          headers: { "content-type": "application/json" },
        });
      },
    });
    expect(result.state).toBe("auth_expired");
    expect(result.message).toContain("Reason: token expired");
    expect(result.message).not.toContain("top-secret-bearer");
    expect(calls).toHaveLength(1);
    expect(calls[0]?.input).toBe("https://directory.example/account/machines");
    expect(calls[0]?.input).not.toContain("top-secret-bearer");
    expect(calls[0]?.init).toMatchObject({
      credentials: "omit",
      referrerPolicy: "no-referrer",
      redirect: "error",
    });
    expect(new Headers(calls[0]?.init?.headers).get("authorization")).toBe("Bearer top-secret-bearer");
  });

  it("does not consume or surface an oversized directory auth-error body", async () => {
    let cancelled = false;
    const result = await fetchAccountMachines({
      baseUrl: "https://directory.example",
      accessToken: "top-secret-bearer",
      fetchImpl: async () => new Response(new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode("x".repeat(MAX_ACCOUNT_DIRECTORY_ERROR_BYTES + 1)));
        },
        cancel() {
          cancelled = true;
        },
      }), { status: 401 }),
    });

    expect(result).toEqual({
      state: "auth_expired",
      machines: [],
      message: "Your DAEX account session expired. Sign in again.",
    });
    expect(cancelled).toBe(true);
    expect(result.message).not.toContain("top-secret-bearer");
  });

  it("maps directory authentication configuration failures to availability, not auth expiry", async () => {
    const result = await fetchAccountMachines({
      baseUrl: "https://directory.example",
      accessToken: "valid-account-token",
      fetchImpl: async () => new Response(
        JSON.stringify({ error: "authentication unavailable" }),
        {
          status: 503,
          headers: { "content-type": "application/json" },
        },
      ),
    });

    expect(result).toEqual({
      state: "unavailable",
      machines: [],
      message: "Machine directory returned 503.",
    });
  });

  it("rejects a streamed directory response before it can grow without bound", async () => {
    const chunkBytes = 1024 * 1024;
    let emittedBytes = 0;
    const result = await fetchAccountMachines({
      baseUrl: "https://directory.example",
      accessToken: "top-secret-bearer",
      fetchImpl: async () => new Response(new ReadableStream<Uint8Array>({
        pull(controller) {
          emittedBytes += chunkBytes;
          controller.enqueue(new Uint8Array(chunkBytes));
          if (emittedBytes > MAX_ACCOUNT_DIRECTORY_RESPONSE_BYTES) controller.close();
        },
      }), { status: 200 }),
    });

    expect(result).toMatchObject({ state: "unavailable", machines: [] });
    expect(emittedBytes).toBeLessThanOrEqual(MAX_ACCOUNT_DIRECTORY_RESPONSE_BYTES + chunkBytes);
  });

  it("distinguishes caller cancellation from the directory's own timeout", async () => {
    const abortingFetch = async (_input: string | URL | Request, init?: RequestInit) =>
      await new Promise<Response>((_resolve, reject) => {
        const signal = init?.signal;
        if (signal?.aborted) {
          reject(signal.reason);
          return;
        }
        signal?.addEventListener("abort", () => reject(signal.reason), { once: true });
      });

    const caller = new AbortController();
    const cancelled = fetchAccountMachines({
      baseUrl: "https://directory.example",
      accessToken: "account-token",
      fetchImpl: abortingFetch,
      signal: caller.signal,
      timeoutMs: 5_000,
    });
    caller.abort(new Error("cancel machine lookup"));
    await expect(cancelled).resolves.toMatchObject({
      state: "cancelled",
      message: "Machine directory request was cancelled.",
    });

    await expect(fetchAccountMachines({
      baseUrl: "https://directory.example",
      accessToken: "account-token",
      fetchImpl: abortingFetch,
      timeoutMs: 1,
    })).resolves.toMatchObject({
      state: "unavailable",
      message: "Machine directory timed out.",
    });
  });
});

describe("desktop account machine lifecycle", () => {
  beforeEach(() => {
    accountStatus.signedIn = false;
    accountStatus.userId = null;
    accountStatus.provider = null;
    accountStatus.imageUrl = null;
    accountStatus.sessionState = undefined;
    sessionReadState.current = undefined;
    pollLogin.mockReset();
    signOut.mockReset().mockReturnValue({ ...accountStatus });
    deleteMachine.mockReset();
    listMachines.mockReset().mockResolvedValue({ state: "ok", machines: [], message: null });
    pairMachine.mockReset();
    logMachineEvent.mockClear();
    observedDirectoryBaseUrls.splice(0);
    resolveOfficialAccountDirectoryBaseUrl.mockClear();
  });

  it("ignores the development directory environment override when packaged", async () => {
    vi.stubEnv("ADE_RUNTIME_PACKAGED", "1");
    vi.stubEnv("ADE_ALLOW_DEVELOPMENT_CLERK", "");
    vi.stubEnv("ADE_ACCOUNT_DIRECTORY_URL", DEVELOPMENT_ADE_ACCOUNT_DIRECTORY_URL);
    const { createAccountBridge } = await import("./accountBridge");
    const bridge = createAccountBridge({ getProjectRoot: () => null });

    await bridge.listMachines();

    expect(observedDirectoryBaseUrls).toEqual([DEFAULT_ADE_ACCOUNT_DIRECTORY_URL]);
    expect(resolveOfficialAccountDirectoryBaseUrl).toHaveBeenCalledWith({
      env: process.env,
      projectRoots: [],
    });
    expect(resolveOfficialAccountDirectoryBaseUrl).toHaveBeenCalledOnce();
  });

  it("keeps status pure and reconciles only authoritative auth transitions", async () => {
    const reconcileAccountOwnership = vi.fn(() => ({
      removedTargetIds: [],
      removedCredentialHostIds: [],
      removedCredentials: [],
      currentOwnerUserId: null,
    }));
    const { createAccountBridge } = await import("./accountBridge");
    const bridge = createAccountBridge({
      getProjectRoot: () => null,
      reconcileAccountOwnership,
    });

    expect(bridge.status().signedIn).toBe(false);
    expect(reconcileAccountOwnership).not.toHaveBeenCalled();

    pollLogin.mockResolvedValue({
      status: "signed_in",
      message: null,
      authStatus: {
        ...accountStatus,
        signedIn: true,
        userId: "account-a",
      },
    });
    await bridge.pollLogin("login-1");
    expect(reconcileAccountOwnership).toHaveBeenLastCalledWith("account-a", undefined);

    // A real sign-out forgets the account's machines, not only its Relay leases.
    bridge.signOut();
    expect(reconcileAccountOwnership).toHaveBeenLastCalledWith(null, { signedOut: true });
  });

  // `signedIn: false` is three different facts, and the renderer decides
  // whether to invite a fresh sign-in from them. Signing in overwrites the
  // stored session, so mislabelling an unreadable read as a sign-out is how a
  // perfectly valid session gets thrown away.
  it("reports the account session tri-state to the renderer", async () => {
    const { createAccountBridge } = await import("./accountBridge");
    const bridge = createAccountBridge({ getProjectRoot: () => null });

    accountStatus.sessionState = "signed_out";
    sessionReadState.current = "missing";
    expect(bridge.status()).toMatchObject({ signedIn: false, sessionState: "signed_out" });

    accountStatus.sessionState = "expired";
    expect(bridge.status()).toMatchObject({ signedIn: false, sessionState: "expired" });

    accountStatus.sessionState = "unreadable";
    sessionReadState.current = "unreadable";
    expect(bridge.status()).toMatchObject({
      signedIn: false,
      sessionState: "unreadable",
      sessionReadState: "unreadable",
    });

    accountStatus.signedIn = true;
    accountStatus.sessionState = "active";
    sessionReadState.current = "available";
    expect(bridge.status()).toMatchObject({ signedIn: true, sessionState: "active" });
  });

  it("derives the session tri-state when the daemon only reports a read state", async () => {
    const { createAccountBridge } = await import("./accountBridge");
    const bridge = createAccountBridge({ getProjectRoot: () => null });

    sessionReadState.current = "unreadable";
    expect(bridge.status()).toMatchObject({ sessionState: "unreadable" });

    sessionReadState.current = "missing";
    expect(bridge.status()).toMatchObject({ sessionState: "signed_out" });

    // Nothing known at all stays silent rather than asserting a sign-out.
    sessionReadState.current = undefined;
    expect(bridge.status().sessionState).toBeUndefined();
  });

  it("surfaces enriched profile fields and wires account machine removal", async () => {
    accountStatus.signedIn = true;
    accountStatus.userId = "account-a";
    accountStatus.provider = "github";
    accountStatus.imageUrl = "https://images.example/account-a.png";
    deleteMachine.mockResolvedValue({ ok: true, machineKey: "machine-a" });
    const { createAccountBridge } = await import("./accountBridge");
    const bridge = createAccountBridge({ getProjectRoot: () => null });

    expect(bridge.status()).toMatchObject({
      provider: "github",
      imageUrl: "https://images.example/account-a.png",
    });
    await expect(bridge.removeMachine("machine-a")).resolves.toEqual({
      ok: true,
      machineKey: "machine-a",
    });
    expect(deleteMachine).toHaveBeenCalledWith("machine-a");
  });

  it("emits account machine progress at the bridge and per-call boundaries", async () => {
    listMachines.mockResolvedValue({
      state: "ok",
      machines: [machine({
        machineKey: "machine-a",
        deviceId: "device-a",
        name: "Studio",
      })],
      message: null,
    });
    pairMachine.mockImplementation(async (
      _machineKey: string,
      options?: {
        onStage?: (stage: {
          kind: "relay" | "tailnet" | "lan";
          phase: "connecting" | "verifying";
        }) => void;
      },
    ) => {
      options?.onStage?.({ kind: "relay", phase: "connecting" });
      options?.onStage?.({ kind: "tailnet", phase: "connecting" });
      options?.onStage?.({ kind: "tailnet", phase: "verifying" });
      options?.onStage?.({ kind: "lan", phase: "connecting" });
      return {
        targetId: "target-a",
        machineKey: "machine-a",
        deviceId: "device-a",
        name: "Studio",
      };
    });
    const { createAccountBridge } = await import("./accountBridge");
    const bridge = createAccountBridge({ getProjectRoot: () => null });
    const listener = vi.fn();
    const onProgress = vi.fn();
    const unsubscribe = bridge.onPairMachineProgress(listener);
    await bridge.listMachines();

    await expect(
      bridge.pairMachine("machine-a", { onProgress }),
    ).resolves.toMatchObject({
      targetId: "target-a",
      machineKey: "machine-a",
    });

    const expectedProgress = [
      {
        machineKey: "machine-a",
        stage: "relay",
        label: "Connecting through DAEX relay…",
      },
      {
        machineKey: "machine-a",
        stage: "tailnet",
        label: "Trying Tailscale…",
      },
      {
        machineKey: "machine-a",
        stage: "verifying",
        label: "Verifying it's really Studio…",
      },
      {
        machineKey: "machine-a",
        stage: "lan",
        label: "Trying local network…",
      },
      {
        machineKey: "machine-a",
        stage: "opening",
        label: "Opening connection…",
      },
    ];
    expect(pairMachine).toHaveBeenCalledWith(
      "machine-a",
      expect.objectContaining({ onStage: expect.any(Function) }),
    );
    expect(listener.mock.calls.map(([progress]) => progress)).toEqual(
      expectedProgress,
    );
    expect(onProgress.mock.calls.map(([progress]) => progress)).toEqual(
      expectedProgress,
    );

    unsubscribe();
    await bridge.pairMachine("machine-a");
    expect(listener).toHaveBeenCalledTimes(5);
  });

  it("answers a stalled pairing with a named, timed message before the IPC ceiling", async () => {
    listMachines.mockResolvedValue({
      state: "ok",
      machines: [machine({
        machineKey: "machine-a",
        deviceId: "device-a",
        name: "Studio",
      })],
      message: null,
    });
    pairMachine.mockImplementation(async (
      _machineKey: string,
      options?: {
        onStage?: (stage: {
          kind: "relay" | "tailnet" | "lan";
          phase: "connecting" | "verifying";
        }) => void;
      },
    ) => {
      options?.onStage?.({ kind: "tailnet", phase: "connecting" });
      return new Promise<never>(() => {});
    });
    const { createAccountBridge } = await import("./accountBridge");
    const bridge = createAccountBridge({ getProjectRoot: () => null });
    await bridge.listMachines();

    vi.useFakeTimers();
    try {
      const pairing = bridge.pairMachine("machine-a").catch((error: unknown) => error);
      await vi.advanceTimersByTimeAsync(24_999);
      expect(logMachineEvent).not.toHaveBeenCalledWith(
        "warn",
        "account.pair_machine.timed_out",
        expect.anything(),
      );
      await vi.advanceTimersByTimeAsync(1);
      const error = await pairing;

      expect(error).toBeInstanceOf(Error);
      expect((error as Error).message).toBe(
        "Couldn't reach Studio over Tailscale (timed out after 25s). Make sure DAEX is open on that computer, then try again.",
      );
      expect(logMachineEvent).toHaveBeenCalledWith(
        "warn",
        "account.pair_machine.timed_out",
        { durationMs: 25_000, stalledRoute: "tailnet", stalledPhase: "connecting" },
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("preserves a classified directory auth failure for the desktop surface", async () => {
    listMachines.mockResolvedValue({
      state: "auth_expired",
      machines: [],
      message: "The machine directory rejected your ADE account session. Sign in again. Reason: invalid issuer",
    });
    const reconcileAccountOwnership = vi.fn(() => ({
      removedTargetIds: [],
      removedCredentialHostIds: [],
      removedCredentials: [],
      currentOwnerUserId: null,
    }));
    const { createAccountBridge } = await import("./accountBridge");
    const bridge = createAccountBridge({
      getProjectRoot: () => null,
      reconcileAccountOwnership,
    });

    await expect(bridge.listMachines()).resolves.toMatchObject({
      state: "auth_expired",
      message: expect.stringContaining("Reason: invalid issuer"),
    });
    // An expired session is not a sign-out: the machines stay.
    expect(reconcileAccountOwnership).toHaveBeenCalledWith(null, undefined);
    expect(listMachines).toHaveBeenCalledOnce();
  });

  it("notifies onMachinesDropped on deleteMachine and when listMachines reports removed or forgotten machines", async () => {
    accountStatus.signedIn = true;
    accountStatus.userId = "user_1";
    const droppedCalls: Array<Array<{ machineKey?: string | null; deviceId?: string | null }>> = [];
    deleteMachine.mockResolvedValue({ ok: true, machineKey: "mk-deleted" });
    listMachines.mockResolvedValue({
      state: "ok",
      machines: [],
      removed: [{ machineKey: "mk-removed", deviceId: "dev-removed", revokedAt: 100 }],
      forgotten: [{ machineKey: "mk-forgotten", deviceId: "dev-forgotten", name: "Old PC", forgottenAt: 90 }],
    });
    const { createAccountBridge } = await import("./accountBridge");
    const bridge = createAccountBridge({
      getProjectRoot: () => null,
      onMachinesDropped: (dropped) => {
        droppedCalls.push([...dropped]);
      },
    });

    await bridge.removeMachine("mk-deleted");
    expect(droppedCalls).toEqual([[{ machineKey: "mk-deleted" }]]);

    await bridge.listMachines();
    expect(droppedCalls).toMatchObject([
      [{ machineKey: "mk-deleted" }],
      [
        { machineKey: "mk-removed", deviceId: "dev-removed" },
        { machineKey: "mk-forgotten", deviceId: "dev-forgotten" },
      ],
    ]);
  });
});
