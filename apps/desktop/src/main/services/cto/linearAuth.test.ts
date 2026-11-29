import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createLinearClient } from "./linearClient";
import { createLinearCredentialService } from "./linearCredentialService";
import {
  createLinearOAuthService,
  LINEAR_MOBILE_OAUTH_REDIRECT_URI,
} from "./linearOAuthService";
import {
  LINEAR_OAUTH_TOKEN_URL,
  linearInvalidGrantLikelyStaleRotation,
  linearTokenNeedsRefresh,
  refreshLinearOAuthAccessToken,
} from "./linearTokenRefresh";

const safeStorageMock = vi.hoisted(() => ({
  isEncryptionAvailable: vi.fn(() => true),
  getSelectedStorageBackend: vi.fn(() => "gnome_libsecret"),
  encryptString: vi.fn((value: string) => Buffer.from(`enc:${value}`, "utf8")),
  decryptString: vi.fn((value: Buffer) => {
    const raw = value.toString("utf8");
    return raw.startsWith("enc:") ? raw.slice(4) : raw;
  }),
}));

vi.mock("electron", () => ({
  safeStorage: safeStorageMock,
}));

function createLogger() {
  return {
    debug: () => {},
    info: () => {},
    warn: vi.fn(),
    error: () => {},
  } as any;
}

class MemoryCredentialStore {
  readonly values = new Map<string, string>();

  async get(key: string): Promise<string | null> {
    return this.getSync(key);
  }

  async set(key: string, value: string): Promise<void> {
    this.setSync(key, value);
  }

  async delete(key: string): Promise<void> {
    this.deleteSync(key);
  }

  getSync(key: string): string | null {
    return this.values.get(key) ?? null;
  }

  setSync(key: string, value: string): void {
    this.values.set(key, value);
  }

  deleteSync(key: string): void {
    this.values.delete(key);
  }
}

/** A project whose origin names it on every machine: its Linear connection syncs under this scope. */
const LINEAR_REPO_SCOPE = "repo:github.com/acme/app";
function withGitRemote(root: string): void {
  fs.mkdirSync(path.join(root, ".git"), { recursive: true });
  fs.writeFileSync(path.join(root, ".git", "config"), '[remote "origin"]\n\turl = https://github.com/acme/app.git\n');
}

function linearVaultConnection(connection: { token: string; authMode: "manual" | "oauth"; refreshToken?: string | null; expiresAt?: string | null }) {
  return JSON.stringify({
    v: 1,
    authMode: connection.authMode,
    token: connection.token,
    refreshToken: connection.refreshToken ?? null,
    expiresAt: connection.expiresAt ?? null,
  });
}

function linearVaultItem(refreshOwner: string | null, updatedAt = "2026-09-16T00:00:00.000Z") {
  return { scope: LINEAR_REPO_SCOPE, kind: "integration", key: "linear", value: null, updatedAt, refreshOwner };
}

function createVaultMock() {
  return {
    list: vi.fn(async () => ({ ok: true, value: [] })),
    get: vi.fn(async () => ({ ok: true, value: null })),
    set: vi.fn(async () => ({ ok: true, value: null })),
    remove: vi.fn(async () => ({ ok: true, value: null })),
    sync: vi.fn(async () => ({ ok: true, value: null })),
  };
}

// =====================================================================
// linearCredentialService
// =====================================================================

describe("linearCredentialService", () => {
  beforeEach(() => {
    safeStorageMock.isEncryptionAvailable.mockReset();
    safeStorageMock.encryptString.mockReset();
    safeStorageMock.decryptString.mockReset();
    safeStorageMock.isEncryptionAvailable.mockReturnValue(true);
    safeStorageMock.getSelectedStorageBackend.mockReturnValue("gnome_libsecret");
    safeStorageMock.encryptString.mockImplementation((value: string) => Buffer.from(`enc:${value}`, "utf8"));
    safeStorageMock.decryptString.mockImplementation((value: Buffer) => {
      const raw = value.toString("utf8");
      return raw.startsWith("enc:") ? raw.slice(4) : raw;
    });
  });

  it("stores token encrypted and reads it back", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "ade-linear-cred-"));
    const adeDir = path.join(root, ".ade");
    const service = createLinearCredentialService({
      adeDir,
      logger: createLogger(),
    });

    service.setToken("lin_api_123");
    expect(service.getToken()).toBe("lin_api_123");
    expect(service.getStatus().tokenStored).toBe(true);

    const tokenPath = path.join(adeDir, "secrets", "linear-token.v1.bin");
    expect(fs.existsSync(tokenPath)).toBe(true);
    const onDisk = fs.readFileSync(tokenPath);
    expect(onDisk.toString("utf8")).toMatch(/^enc:/);
  });

  it("reads ADE_LINEAR_API from env as a manual token", () => {
    const previousAdeLinearApi = process.env.ADE_LINEAR_API;
    const previousLinearApiKey = process.env.LINEAR_API_KEY;
    const previousAdeLinearToken = process.env.ADE_LINEAR_TOKEN;
    const previousLinearToken = process.env.LINEAR_TOKEN;
    try {
      process.env.ADE_LINEAR_API = "lin_env_123";
      delete process.env.LINEAR_API_KEY;
      delete process.env.ADE_LINEAR_TOKEN;
      delete process.env.LINEAR_TOKEN;

      const root = fs.mkdtempSync(path.join(os.tmpdir(), "ade-linear-env-"));
      const adeDir = path.join(root, ".ade");
      const service = createLinearCredentialService({
        adeDir,
        logger: createLogger(),
      });

      expect(service.getToken()).toBe("lin_env_123");
      expect(service.getStatus().authMode).toBe("manual");
    } finally {
      if (previousAdeLinearApi === undefined) delete process.env.ADE_LINEAR_API;
      else process.env.ADE_LINEAR_API = previousAdeLinearApi;
      if (previousLinearApiKey === undefined) delete process.env.LINEAR_API_KEY;
      else process.env.LINEAR_API_KEY = previousLinearApiKey;
      if (previousAdeLinearToken === undefined) delete process.env.ADE_LINEAR_TOKEN;
      else process.env.ADE_LINEAR_TOKEN = previousAdeLinearToken;
      if (previousLinearToken === undefined) delete process.env.LINEAR_TOKEN;
      else process.env.LINEAR_TOKEN = previousLinearToken;
    }
  });

  it("imports token once from legacy local.secret.yaml when encrypted store is empty", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "ade-linear-legacy-"));
    const adeDir = path.join(root, ".ade");
    fs.mkdirSync(adeDir, { recursive: true });
    fs.writeFileSync(
      path.join(adeDir, "local.secret.yaml"),
      "linear:\n  token: lin_legacy_abc\n",
      "utf8"
    );

    const service = createLinearCredentialService({
      adeDir,
      logger: createLogger(),
    });

    expect(service.getToken()).toBe("lin_legacy_abc");

    const sentinelPath = path.join(adeDir, "secrets", "linear-token.imported.v1");
    expect(fs.existsSync(sentinelPath)).toBe(true);
    expect(fs.readFileSync(sentinelPath, "utf8")).toContain("imported");
  });

  it("migrates legacy project-local Linear credentials into the injected credential store once", () => {
    const previousAdeLinearApi = process.env.ADE_LINEAR_API;
    const previousLinearApiKey = process.env.LINEAR_API_KEY;
    const previousAdeLinearToken = process.env.ADE_LINEAR_TOKEN;
    const previousLinearToken = process.env.LINEAR_TOKEN;
    try {
      delete process.env.ADE_LINEAR_API;
      delete process.env.LINEAR_API_KEY;
      delete process.env.ADE_LINEAR_TOKEN;
      delete process.env.LINEAR_TOKEN;

      const root = fs.mkdtempSync(path.join(os.tmpdir(), "ade-linear-machine-migrate-"));
      const adeDir = path.join(root, ".ade");
      const secretsDir = path.join(adeDir, "secrets");
      fs.mkdirSync(secretsDir, { recursive: true });
      fs.writeFileSync(
        path.join(secretsDir, "linear-token.v1.bin"),
        Buffer.from("enc:" + JSON.stringify({
          token: "lin_project_token",
          authMode: "oauth",
          refreshToken: "refresh-project",
          expiresAt: "2026-05-13T12:00:00.000Z",
        })),
      );
      fs.writeFileSync(
        path.join(secretsDir, "linear-oauth-client.v1.bin"),
        Buffer.from("enc:" + JSON.stringify({
          clientId: "client-project",
          clientSecret: "secret-project",
        })),
      );
      const credentialStore = new MemoryCredentialStore();
      const service = createLinearCredentialService({
        adeDir,
        logger: createLogger(),
        credentialStore,
      });

      expect(service.getToken()).toBe("lin_project_token");
      expect(service.getStatus()).toMatchObject({
        authMode: "oauth",
        refreshTokenStored: true,
        tokenExpiresAt: "2026-05-13T12:00:00.000Z",
      });
      expect(service.getOAuthClientCredentials()).toEqual({
        clientId: "client-project",
        clientSecret: "secret-project",
      });
      expect(credentialStore.values.get("linear.token.v1")).toBe("lin_project_token");
      expect(credentialStore.values.get("linear.refreshToken.v1")).toBe("refresh-project");
      expect(JSON.parse(credentialStore.values.get("linear.oauthClient.v1") ?? "{}")).toEqual({
        clientId: "client-project",
        clientSecret: "secret-project",
      });
      expect(fs.existsSync(path.join(secretsDir, "linear-token.v1.bin"))).toBe(false);
      expect(fs.existsSync(path.join(secretsDir, "linear-oauth-client.v1.bin"))).toBe(false);

      service.clearToken();
      const reloaded = createLinearCredentialService({
        adeDir,
        logger: createLogger(),
        credentialStore,
      });

      expect(reloaded.getToken()).toBeNull();
      expect(credentialStore.values.has("linear.token.v1")).toBe(false);
    } finally {
      if (previousAdeLinearApi === undefined) delete process.env.ADE_LINEAR_API;
      else process.env.ADE_LINEAR_API = previousAdeLinearApi;
      if (previousLinearApiKey === undefined) delete process.env.LINEAR_API_KEY;
      else process.env.LINEAR_API_KEY = previousLinearApiKey;
      if (previousAdeLinearToken === undefined) delete process.env.ADE_LINEAR_TOKEN;
      else process.env.ADE_LINEAR_TOKEN = previousAdeLinearToken;
      if (previousLinearToken === undefined) delete process.env.LINEAR_TOKEN;
      else process.env.LINEAR_TOKEN = previousLinearToken;
    }
  });

  it("keeps tokens it cannot read while Linux has no keyring, and migrates them once it does", () => {
    const realPlatform = process.platform;
    Object.defineProperty(process, "platform", { value: "linux" });
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "ade-linear-no-keyring-"));
    try {
      const adeDir = path.join(root, ".ade");
      const secrets = path.join(adeDir, "secrets");
      fs.mkdirSync(secrets, { recursive: true });
      const tokenPath = path.join(secrets, "linear-token.v1.bin");
      const oauthClientPath = path.join(secrets, "linear-oauth-client.v1.bin");
      const stored = 'enc:{"token":"lin_newer","authMode":"oauth","refreshToken":"refresh-newer"}';
      fs.writeFileSync(tokenPath, stored);
      fs.writeFileSync(oauthClientPath, 'enc:{"clientId":"client-newer"}');
      fs.writeFileSync(path.join(adeDir, "local.secret.yaml"), "linear:\n  token: lin_older\n");
      const credentialStore = new MemoryCredentialStore();
      safeStorageMock.getSelectedStorageBackend.mockReturnValue("basic_text");

      createLinearCredentialService({ adeDir, logger: createLogger(), credentialStore: credentialStore as any }).getToken();

      expect(fs.readFileSync(tokenPath, "utf8")).toBe(stored);
      expect(fs.existsSync(oauthClientPath)).toBe(true);
      expect(credentialStore.values.has("linear.token.v1")).toBe(false);

      safeStorageMock.getSelectedStorageBackend.mockReturnValue("gnome_libsecret");
      const recovered = createLinearCredentialService({ adeDir, logger: createLogger(), credentialStore: credentialStore as any });

      expect(recovered.getToken()).toBe("lin_newer");
      expect(credentialStore.values.get("linear.refreshToken.v1")).toBe("refresh-newer");
    } finally {
      Object.defineProperty(process, "platform", { value: realPlatform });
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("reads Linear OAuth client credentials from .ade/secrets", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "ade-linear-oauth-"));
    const adeDir = path.join(root, ".ade");
    fs.mkdirSync(path.join(adeDir, "secrets"), { recursive: true });
    fs.writeFileSync(
      path.join(adeDir, "secrets", "linear-oauth.v1.json"),
      JSON.stringify({ clientId: "client-123", clientSecret: "secret-456" }),
      "utf8"
    );

    const service = createLinearCredentialService({
      adeDir,
      logger: createLogger(),
    });

    expect(service.getOAuthClientCredentials()).toEqual({
      clientId: "client-123",
      clientSecret: "secret-456",
    });
    expect(service.getStatus().oauthConfigured).toBe(true);
  });

  it("stores Linear OAuth client credentials without requiring a secret", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "ade-linear-oauth-store-"));
    const adeDir = path.join(root, ".ade");
    const service = createLinearCredentialService({
      adeDir,
      logger: createLogger(),
    });

    service.setOAuthClientCredentials({ clientId: "client-public" });

    expect(service.getOAuthClientCredentials()).toEqual({
      clientId: "client-public",
      clientSecret: null,
    });
    expect(service.getStatus().oauthConfigured).toBe(true);

    const clientPath = path.join(adeDir, "secrets", "linear-oauth-client.v1.bin");
    expect(fs.existsSync(clientPath)).toBe(true);
    expect(fs.readFileSync(clientPath).toString("utf8")).toMatch(/^enc:/);
  });

  it("publishes the project's OAuth connection under its repo scope", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "ade-linear-vault-write-"));
    withGitRemote(root);
    const store = new MemoryCredentialStore();
    const vault = createVaultMock();
    const service = createLinearCredentialService({
      adeDir: path.join(root, ".ade"),
      logger: createLogger(),
      credentialStore: store,
      getAccountVault: () => vault as never,
      getAccountUserId: () => "account-a",
    });

    service.setOAuthToken({ accessToken: "at", refreshToken: "rt-account" });

    expect(store.getSync("linear.refreshToken.v1")).toBe("rt-account");
    expect(vault.set).toHaveBeenCalledWith(
      LINEAR_REPO_SCOPE,
      "integration",
      "linear",
      linearVaultConnection({ token: "at", authMode: "oauth", refreshToken: "rt-account" }),
      { refreshOwner: null },
    );
  });

  it("stamps this machine as Linear refreshOwner when writing the vault grant", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "ade-linear-vault-owner-"));
    withGitRemote(root);
    const store = new MemoryCredentialStore();
    const vault = createVaultMock();
    const service = createLinearCredentialService({
      adeDir: path.join(root, ".ade"),
      logger: createLogger(),
      credentialStore: store,
      getAccountVault: () => vault as never,
      getAccountUserId: () => "account-a",
      getDeviceId: () => "device-a",
    });

    service.setOAuthToken({ accessToken: "at", refreshToken: "rt-account" });

    expect(vault.set).toHaveBeenCalledWith(
      LINEAR_REPO_SCOPE,
      "integration",
      "linear",
      linearVaultConnection({ token: "at", authMode: "oauth", refreshToken: "rt-account" }),
      { refreshOwner: "device-a" },
    );
  });

  it("adopts the project's connection from the vault when this machine has none, and keeps its own", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "ade-linear-vault-hydrate-"));
    withGitRemote(root);
    const store = new MemoryCredentialStore();
    const vault = createVaultMock();
    vault.list.mockResolvedValue({ ok: true, value: [linearVaultItem("other-device")] } as never);
    vault.get.mockResolvedValue({
      ok: true,
      value: linearVaultConnection({ token: "at-account", authMode: "oauth", refreshToken: "rt-from-account", expiresAt: "2026-12-01T00:00:00.000Z" }),
    } as never);
    const service = createLinearCredentialService({
      adeDir: path.join(root, ".ade"),
      logger: createLogger(),
      credentialStore: store,
      getAccountVault: () => vault as never,
      getAccountUserId: () => "account-a",
    });

    // A second machine with the same project is connected without signing in.
    await service.hydrateFromVault();
    expect(service.getToken()).toBe("at-account");
    expect(service.getStatus()).toMatchObject({ tokenStored: true, authMode: "oauth", refreshTokenStored: true });
    expect(vault.set).not.toHaveBeenCalled();

    // A connection made on this machine is never overwritten by the vault's.
    service.setToken("lin_api_local");
    vault.set.mockClear();
    await service.hydrateFromVault();
    expect(service.getToken()).toBe("lin_api_local");
  });

  it("records account provenance for a hydrated connection and purges it on sign-out", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "ade-linear-vault-provenance-"));
    withGitRemote(root);
    const store = new MemoryCredentialStore();
    const vault = createVaultMock();
    vault.list.mockResolvedValue({ ok: true, value: [linearVaultItem("other-device")] } as never);
    vault.get.mockResolvedValue({
      ok: true,
      value: linearVaultConnection({ token: "at-account", authMode: "oauth", refreshToken: "rt-from-account" }),
    } as never);
    const service = createLinearCredentialService({
      adeDir: path.join(root, ".ade"),
      logger: createLogger(),
      credentialStore: store,
      getAccountVault: () => vault as never,
      getAccountUserId: () => "account-a",
    });

    await service.hydrateFromVault();
    expect(service.getRefreshTokenProvenance()).toEqual({
      source: "account",
      accountUserId: "account-a",
    });

    service.purgeAccountCredentials();
    expect(store.getSync("linear.refreshToken.v1")).toBeNull();
    expect(store.getSync("linear.token.v1")).toBeNull();
  });

  it("removes the Linear connection from both local storage and the account vault", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "ade-linear-vault-remove-"));
    withGitRemote(root);
    const store = new MemoryCredentialStore();
    const vault = createVaultMock();
    const service = createLinearCredentialService({
      adeDir: path.join(root, ".ade"),
      logger: createLogger(),
      credentialStore: store,
      getAccountVault: () => vault as never,
      getAccountUserId: () => "account-a",
    });
    service.setOAuthToken({ accessToken: "at", refreshToken: "rt-account" });
    vault.set.mockClear();

    service.clearToken();

    expect(store.getSync("linear.token.v1")).toBeNull();
    expect(store.getSync("linear.refreshToken.v1")).toBeNull();
    expect(vault.remove).toHaveBeenCalledWith(LINEAR_REPO_SCOPE, "integration", "linear");
  });

  it("does not block or throw when the account vault is unavailable", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "ade-linear-vault-unavailable-"));
    const store = new MemoryCredentialStore();
    const logger = createLogger();
    const service = createLinearCredentialService({
      adeDir: path.join(root, ".ade"),
      logger,
      credentialStore: store,
      getAccountVault: () => null,
    });

    expect(() => service.setOAuthToken({ accessToken: "at", refreshToken: "rt-local" })).not.toThrow();
    expect(store.getSync("linear.refreshToken.v1")).toBe("rt-local");
    await expect(service.hydrateFromVault()).resolves.toBeUndefined();
    expect(() => service.clearToken()).not.toThrow();
  });
});

// =====================================================================
// linearOAuthService
// =====================================================================

function createCredentialsMock(overrides?: {
  clientSecret?: string | null;
  clientSource?: "ade-app" | "custom";
}) {
  return {
    getOAuthClientCredentials: vi.fn(() => ({
      clientId: "test-client-id",
      clientSecret: overrides?.clientSecret ?? "test-client-secret",
    })),
    getOAuthClientSource: vi.fn(() => overrides?.clientSource ?? "custom"),
    setOAuthToken: vi.fn(),
  };
}

/** HTTP GET with an independent socket so callback-concurrency tests are real. */
function httpGet(url: string): Promise<{ statusCode: number; body: string }> {
  return new Promise((resolve) => {
    const parsed = new URL(url);
    let resolved = false;
    let statusCode = 0;
    let body = "";

    const req = http.request(
      {
        hostname: parsed.hostname,
        port: parsed.port,
        path: `${parsed.pathname}${parsed.search}`,
        method: "GET",
        agent: false,
      },
      (res) => {
        statusCode = res.statusCode ?? 0;
        res.on("data", (chunk) => { body += chunk; });
        res.on("end", () => {
          if (!resolved) { resolved = true; resolve({ statusCode, body }); }
        });
        res.on("error", () => {
          if (!resolved) { resolved = true; resolve({ statusCode, body }); }
        });
      }
    );
    req.on("error", () => {
      if (!resolved) { resolved = true; resolve({ statusCode, body }); }
    });
    req.setTimeout(5000, () => {
      req.destroy();
      if (!resolved) { resolved = true; resolve({ statusCode: 0, body: "" }); }
    });
    req.end();
  });
}

const activeServices: Array<ReturnType<typeof createLinearOAuthService>> = [];

// The service binds Linear's callback on one fixed port (19836, the redirect
// URI Linear has on file). Another process on a shared CI runner can hold it,
// so in this file a bind of 19836 lands on a port the OS hands out, picked at
// the test's first bind; every later bind in the same test (another service's,
// a restart's, the free-port probe's) asks for that same port, so they collide
// exactly as two binds of 19836 would.
const LINEAR_CALLBACK_PORT = 19836;
let boundCallbackPort = 0;
const realListen = http.Server.prototype.listen;
beforeAll(() => {
  http.Server.prototype.listen = function (this: http.Server, ...listenArgs: unknown[]) {
    if (listenArgs[0] === LINEAR_CALLBACK_PORT) {
      listenArgs[0] = boundCallbackPort;
      if (boundCallbackPort === 0) {
        this.once("listening", () => {
          const address = this.address();
          if (address && typeof address === "object" && boundCallbackPort === 0) boundCallbackPort = address.port;
        });
      }
    }
    return Reflect.apply(realListen, this, listenArgs) as http.Server;
  } as typeof realListen;
});
afterAll(() => {
  http.Server.prototype.listen = realListen;
});
/** The port this test's callback listener holds, as the redirect URI names it. */
const callbackRedirect = (): string => `:${boundCallbackPort}/oauth/callback`;

function waitMs(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForCallbackPortFree(): Promise<void> {
  const deadline = Date.now() + 3000;
  while (Date.now() < deadline) {
    const free = await new Promise<boolean>((resolve) => {
      const probe = http.createServer();
      const finish = (ok: boolean) => {
        probe.removeAllListeners();
        resolve(ok);
      };
      probe.once("error", () => finish(false));
      probe.listen(LINEAR_CALLBACK_PORT, "127.0.0.1", () => {
        probe.closeAllConnections();
        probe.close(() => finish(true));
      });
    });
    if (free) return;
    await waitMs(10);
  }
  throw new Error("Linear OAuth callback port 19836 stayed in use after disposing test servers.");
}

async function waitForSessionStatus(
  service: ReturnType<typeof createLinearOAuthService>,
  sessionId: string,
  expectedStatus: string,
  timeoutMs = 3000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const session = service.getSession(sessionId);
    if (session.status === expectedStatus) return;
    await waitMs(10);
  }
  const session = service.getSession(sessionId);
  expect(session.status, `Timed out waiting for session ${sessionId} to reach status '${expectedStatus}'`).toBe(expectedStatus);
}

afterEach(async () => {
  await Promise.all(activeServices.map((service) => service.dispose()));
  activeServices.length = 0;
  await waitForCallbackPortFree();
  boundCallbackPort = 0;
});

describe("linearOAuthService", () => {
  it("throws when OAuth client credentials are not configured", async () => {
    const service = createLinearOAuthService({
      credentials: {
        getOAuthClientCredentials: vi.fn(() => null),
        setOAuthToken: vi.fn(),
      } as any,
      logger: createLogger(),
    });
    activeServices.push(service);

    await expect(service.startSession()).rejects.toThrow("not configured");
  });

  it("starts a session and returns a valid authUrl with required OAuth params", async () => {
    const credentials = createCredentialsMock();
    const service = createLinearOAuthService({
      credentials: credentials as any,
      logger: createLogger(),
    });
    activeServices.push(service);

    const result = await service.startSession();

    expect(result.sessionId).toBeTruthy();
    expect(result.sessionId.startsWith("linear-oauth-")).toBe(true);
    expect(result.authUrl).toContain("linear.app/oauth/authorize");
    expect(result.authUrl).toContain("client_id=test-client-id");
    expect(result.authUrl).toContain("response_type=code");
    // Custom OAuth clients keep the narrow grant; the bundled ADE app needs
    // admin for Linear to deliver its data-change webhooks (asserted below).
    expect(result.authUrl).toContain(`scope=${encodeURIComponent("read,write")}`);
    expect(result.authUrl).not.toContain("admin");
    expect(result.authUrl).toContain("actor=user");
    expect(result.authUrl).toContain("prompt=consent");
    expect(result.redirectUri).toContain("/oauth/callback");

    const session = service.getSession(result.sessionId);
    expect(session.status).toBe("pending");
    expect(session.error).toBeNull();
  });

  it("requests the admin scope when signing in through the bundled ADE app", async () => {
    const credentials = createCredentialsMock({ clientSource: "ade-app" });
    const service = createLinearOAuthService({
      credentials: credentials as any,
      logger: createLogger(),
    });
    activeServices.push(service);

    const result = await service.startSession();

    expect(result.authUrl).toContain(`scope=${encodeURIComponent("read,write,admin")}`);
  });

  it("throws an actionable error when another service instance holds the callback port", async () => {
    const firstService = createLinearOAuthService({
      credentials: createCredentialsMock() as any,
      logger: createLogger(),
    });
    activeServices.push(firstService);
    await firstService.startSession();

    const logger = createLogger();
    const secondService = createLinearOAuthService({
      credentials: createCredentialsMock() as any,
      logger,
    });
    activeServices.push(secondService);

    let caught: unknown;
    try {
      await secondService.startSession();
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(Error);
    const error = caught as Error & { code?: string };
    expect(error.code).toBe("EADDRINUSE");
    expect(error.message).toContain("callback port 19836 is already in use");
    expect(error.message).toContain("Stop the other DAEX process or local app");
    expect(error.message).not.toContain("listen EADDRINUSE");
    expect(logger.warn).toHaveBeenCalledWith(
      "linear_sync.oauth_callback_port_in_use",
      expect.objectContaining({
        host: "127.0.0.1",
        port: 19836,
      }),
    );
  });

  it("getSession returns expired for unknown session id", () => {
    const credentials = createCredentialsMock();
    const service = createLinearOAuthService({
      credentials: credentials as any,
      logger: createLogger(),
    });
    activeServices.push(service);

    const session = service.getSession("nonexistent-session");
    expect(session.status).toBe("expired");
    expect(session.error).toContain("not found");
  });

  it("exchanges authorization code for access token via the callback", async () => {
    const credentials = createCredentialsMock();
    const mockFetch = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        access_token: "linear-access-token-123",
        refresh_token: "linear-refresh-token-456",
        expires_in: 3600,
      }),
    })) as any;

    const service = createLinearOAuthService({
      credentials: credentials as any,
      logger: createLogger(),
      fetchImpl: mockFetch,
    });
    activeServices.push(service);

    const { sessionId, authUrl, redirectUri } = await service.startSession();

    const stateParam = new URL(authUrl).searchParams.get("state")!;
    expect(stateParam).toBeTruthy();

    const callbackUrl = `${redirectUri}?code=test-code-123&state=${stateParam}`;
    const response = await httpGet(callbackUrl);

    expect(response.statusCode).toBe(200);
    expect(response.body).toContain("Linear connected");

    expect(mockFetch).toHaveBeenCalledTimes(1);
    const fetchCall = mockFetch.mock.calls[0]![1] as { body: string };
    expect(fetchCall.body).toContain("code=test-code-123");
    expect(fetchCall.body).toContain("client_id=test-client-id");
    expect(fetchCall.body).toContain("client_secret=test-client-secret");

    expect(credentials.setOAuthToken).toHaveBeenCalledWith(
      expect.objectContaining({
        accessToken: "linear-access-token-123",
        refreshToken: "linear-refresh-token-456",
      })
    );

    const session = service.getSession(sessionId);
    expect(session.status).toBe("completed");
    expect(session.error).toBeNull();

    await expect(service.startSession()).resolves.toMatchObject({
      redirectUri: expect.stringContaining(callbackRedirect()),
    });
  });

  it("settles the callback when writing the first response throws synchronously", async () => {
    const credentials = createCredentialsMock();
    const service = createLinearOAuthService({
      credentials: credentials as any,
      logger: createLogger(),
      fetchImpl: vi.fn(async () => ({
        ok: true,
        status: 200,
        json: async () => ({ access_token: "linear-access-token-123" }),
      })) as any,
    });
    activeServices.push(service);
    const { sessionId, authUrl, redirectUri } = await service.startSession();
    const state = new URL(authUrl).searchParams.get("state")!;
    const originalWriteHead = http.ServerResponse.prototype.writeHead;
    let writeAttempts = 0;
    const writeHeadSpy = vi.spyOn(http.ServerResponse.prototype, "writeHead").mockImplementation(function (
      this: http.ServerResponse,
      ...args: Parameters<http.ServerResponse["writeHead"]>
    ) {
      writeAttempts += 1;
      if (writeAttempts === 1) throw new Error("response write failed");
      return Reflect.apply(originalWriteHead, this, args);
    } as http.ServerResponse["writeHead"]);

    try {
      const response = await Promise.race([
        httpGet(`${redirectUri}?code=test-code&state=${state}`),
        waitMs(1_000).then(() => {
          throw new Error("OAuth callback response did not settle");
        }),
      ]);

      expect(response.statusCode).toBe(409);
      expect(writeAttempts).toBe(2);
      expect(service.getSession(sessionId).status).toBe("completed");
      expect(credentials.setOAuthToken).toHaveBeenCalledTimes(1);
    } finally {
      writeHeadSpy.mockRestore();
    }
  });

  it("closes the callback listener when both the primary and fallback responses throw", async () => {
    const credentials = createCredentialsMock();
    const service = createLinearOAuthService({
      credentials: credentials as any,
      logger: createLogger(),
      fetchImpl: vi.fn(async () => ({
        ok: true,
        status: 200,
        json: async () => ({ access_token: "linear-access-token-123" }),
      })) as any,
    });
    activeServices.push(service);
    const { authUrl, redirectUri } = await service.startSession();
    const state = new URL(authUrl).searchParams.get("state")!;
    const writeHeadSpy = vi.spyOn(http.ServerResponse.prototype, "writeHead")
      .mockImplementation(() => {
        throw new Error("response write failed");
      });

    try {
      await expect(httpGet(`${redirectUri}?code=test-code&state=${state}`)).resolves.toMatchObject({
        statusCode: 0,
      });
      await expect(service.startSession()).resolves.toMatchObject({
        redirectUri: expect.stringContaining(callbackRedirect()),
      });
    } finally {
      writeHeadSpy.mockRestore();
    }
  });

  it("waits for the callback listener to close when disposal races a failed response write", async () => {
    const credentials = createCredentialsMock();
    const service = createLinearOAuthService({
      credentials: credentials as any,
      logger: createLogger(),
      fetchImpl: vi.fn(async () => ({
        ok: true,
        status: 200,
        json: async () => ({ access_token: "linear-access-token-123" }),
      })) as any,
    });
    activeServices.push(service);
    const { authUrl, redirectUri } = await service.startSession();
    const state = new URL(authUrl).searchParams.get("state")!;
    const originalWriteHead = http.ServerResponse.prototype.writeHead;
    let disposePromise: Promise<void> | null = null;
    let writeAttempts = 0;
    const writeHeadSpy = vi.spyOn(http.ServerResponse.prototype, "writeHead").mockImplementation(function (
      this: http.ServerResponse,
      ...args: Parameters<http.ServerResponse["writeHead"]>
    ) {
      writeAttempts += 1;
      if (writeAttempts === 1) {
        disposePromise = service.dispose();
        throw new Error("response write failed");
      }
      return Reflect.apply(originalWriteHead, this, args);
    } as http.ServerResponse["writeHead"]);

    try {
      await httpGet(`${redirectUri}?code=test-code&state=${state}`);
      await expect(disposePromise).resolves.toBeUndefined();

      const replacement = createLinearOAuthService({
        credentials: createCredentialsMock() as any,
        logger: createLogger(),
      });
      activeServices.push(replacement);
      await expect(replacement.startSession()).resolves.toMatchObject({
        redirectUri: expect.stringContaining(callbackRedirect()),
      });
    } finally {
      writeHeadSpy.mockRestore();
    }
  });

  it("lets only one concurrent callback exchange the single-use authorization code", async () => {
    const credentials = createCredentialsMock();
    let resolveExchange!: (response: {
      ok: boolean;
      status: number;
      json: () => Promise<{ access_token: string }>;
    }) => void;
    const mockFetch = vi.fn(() => new Promise((resolve) => {
      resolveExchange = resolve;
    })) as any;
    const service = createLinearOAuthService({
      credentials: credentials as any,
      logger: createLogger(),
      fetchImpl: mockFetch,
    });
    activeServices.push(service);

    const { authUrl, redirectUri } = await service.startSession();
    const stateParam = new URL(authUrl).searchParams.get("state")!;
    const callbackUrl = `${redirectUri}?code=test-code&state=${stateParam}`;
    const firstCallback = httpGet(callbackUrl);
    const secondCallback = httpGet(callbackUrl);
    await vi.waitFor(() => expect(mockFetch).toHaveBeenCalledTimes(1));

    resolveExchange({
      ok: true,
      status: 200,
      json: async () => ({ access_token: "linear-access-token-123" }),
    });

    const responses = await Promise.race([
      Promise.all([firstCallback, secondCallback]),
      waitMs(1_000).then(() => {
        throw new Error("Concurrent OAuth callbacks did not finish");
      }),
    ]);
    expect(responses.map((response) => response.statusCode).sort()).toEqual([200, 409]);
    expect(responses.find((response) => response.statusCode === 409)?.body).toContain(
      "already being completed",
    );
    expect(credentials.setOAuthToken).toHaveBeenCalledTimes(1);
  });

  it("does not let a duplicate error callback abort the callback exchanging the code", async () => {
    const credentials = createCredentialsMock();
    let markExchangeStarted!: () => void;
    const exchangeStarted = new Promise<void>((resolve) => {
      markExchangeStarted = resolve;
    });
    let releaseExchange!: (response: {
      ok: boolean;
      status: number;
      json: () => Promise<{ access_token: string }>;
    }) => void;
    const mockFetch = vi.fn(() => new Promise((resolve) => {
      releaseExchange = resolve;
      markExchangeStarted();
    })) as any;
    const service = createLinearOAuthService({
      credentials: credentials as any,
      logger: createLogger(),
      fetchImpl: mockFetch,
    });
    activeServices.push(service);

    const { sessionId, authUrl, redirectUri } = await service.startSession();
    const stateParam = new URL(authUrl).searchParams.get("state")!;
    const exchangingCallback = httpGet(`${redirectUri}?code=test-code&state=${stateParam}`);
    await exchangeStarted;

    const errorCallback = httpGet(
      `${redirectUri}?error=access_denied&error_description=User+declined&state=${stateParam}`,
    );
    await expect(errorCallback).resolves.toMatchObject({
      statusCode: 409,
      body: expect.stringContaining("already being completed"),
    });

    releaseExchange({
      ok: true,
      status: 200,
      json: async () => ({ access_token: "linear-access-token-123" }),
    });
    await expect(exchangingCallback).resolves.toMatchObject({ statusCode: 200 });
    expect(service.getSession(sessionId)).toMatchObject({
      status: "completed",
      error: null,
    });
    expect(mockFetch).toHaveBeenCalledTimes(1);
    expect(credentials.setOAuthToken).toHaveBeenCalledTimes(1);
  });

  it("handles OAuth callback with error parameter from Linear", async () => {
    const credentials = createCredentialsMock();
    const service = createLinearOAuthService({
      credentials: credentials as any,
      logger: createLogger(),
    });
    activeServices.push(service);

    const { sessionId, authUrl, redirectUri } = await service.startSession();
    const stateParam = new URL(authUrl).searchParams.get("state")!;

    const callbackUrl = `${redirectUri}?error=access_denied&error_description=User+declined&state=${stateParam}`;
    await httpGet(callbackUrl);

    await waitForSessionStatus(service, sessionId, "failed");
    const session = service.getSession(sessionId);
    expect(session.error).toContain("User declined");
  });

  it("rejects stale OAuth callbacks without failing the active session", async () => {
    const credentials = createCredentialsMock();
    const mockFetch = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ access_token: "linear-access-token-123" }),
    })) as any;
    const service = createLinearOAuthService({
      credentials: credentials as any,
      logger: createLogger(),
      fetchImpl: mockFetch,
    });
    activeServices.push(service);

    const { sessionId, authUrl, redirectUri } = await service.startSession();
    const stateParam = new URL(authUrl).searchParams.get("state")!;

    const staleCallbackUrl = `${redirectUri}?code=stale-code&state=wrong-state`;
    const staleResponse = await httpGet(staleCallbackUrl);

    expect(staleResponse.statusCode).toBe(400);
    expect(service.getSession(sessionId).status).toBe("pending");
    expect(credentials.setOAuthToken).not.toHaveBeenCalled();

    const callbackUrl = `${redirectUri}?code=test-code&state=${stateParam}`;
    await httpGet(callbackUrl);

    await waitForSessionStatus(service, sessionId, "completed");
    expect(credentials.setOAuthToken).toHaveBeenCalledWith(expect.objectContaining({
      accessToken: "linear-access-token-123",
    }));
  });

  it("handles OAuth callback without authorization code", async () => {
    const credentials = createCredentialsMock();
    const service = createLinearOAuthService({
      credentials: credentials as any,
      logger: createLogger(),
    });
    activeServices.push(service);

    const { sessionId, authUrl, redirectUri } = await service.startSession();
    const stateParam = new URL(authUrl).searchParams.get("state")!;

    const callbackUrl = `${redirectUri}?state=${stateParam}`;
    await httpGet(callbackUrl);

    await waitForSessionStatus(service, sessionId, "failed");
    const session = service.getSession(sessionId);
    expect(session.error).toContain("did not include an authorization code");
  });

  it("handles token exchange failure gracefully", async () => {
    const credentials = createCredentialsMock();
    const mockFetch = vi.fn(async () => ({
      ok: false,
      status: 400,
      json: async () => ({
        error: "invalid_grant",
        error_description: "The authorization code has expired.",
      }),
    })) as any;

    const service = createLinearOAuthService({
      credentials: credentials as any,
      logger: createLogger(),
      fetchImpl: mockFetch,
    });
    activeServices.push(service);

    const { sessionId, authUrl, redirectUri } = await service.startSession();
    const stateParam = new URL(authUrl).searchParams.get("state")!;

    const callbackUrl = `${redirectUri}?code=expired-code&state=${stateParam}`;
    await httpGet(callbackUrl);

    await waitForSessionStatus(service, sessionId, "failed");
    const session = service.getSession(sessionId);
    expect(session.error).toContain("expired");
  });

  it("supersedes previous pending sessions when starting a new one", async () => {
    const credentials = createCredentialsMock();
    const service = createLinearOAuthService({
      credentials: credentials as any,
      logger: createLogger(),
    });
    activeServices.push(service);

    const first = await service.startSession();
    expect(service.getSession(first.sessionId).status).toBe("pending");

    const second = await service.startSession();
    expect(service.getSession(second.sessionId).status).toBe("pending");

    const firstStatus = service.getSession(first.sessionId);
    expect(firstStatus.status).toBe("expired");
    expect(firstStatus.error).toContain("Superseded");
  });

  it("coalesces concurrent session starts behind one callback listener", async () => {
    const service = createLinearOAuthService({
      credentials: createCredentialsMock() as any,
      logger: createLogger(),
    });
    activeServices.push(service);

    const firstStart = service.startSession();
    const secondStart = service.startSession();

    expect(secondStart).toBe(firstStart);
    const [first, second] = await Promise.all([firstStart, secondStart]);
    expect(second).toEqual(first);
    expect(service.getSession(first.sessionId).status).toBe("pending");
  });

  it("aborts an active token exchange before replacing its callback listener", async () => {
    const credentials = createCredentialsMock();
    let markExchangeStarted: (() => void) | null = null;
    const exchangeStarted = new Promise<void>((resolve) => {
      markExchangeStarted = resolve;
    });
    const mockFetch = vi.fn((_url: string, init?: RequestInit) => new Promise((_resolve, reject) => {
      markExchangeStarted?.();
      const signal = init?.signal;
      if (signal?.aborted) {
        reject(signal.reason);
        return;
      }
      signal?.addEventListener("abort", () => reject(signal.reason), { once: true });
    })) as any;
    const service = createLinearOAuthService({
      credentials: credentials as any,
      logger: createLogger(),
      fetchImpl: mockFetch,
    });
    activeServices.push(service);

    const first = await service.startSession();
    const state = new URL(first.authUrl).searchParams.get("state")!;
    const callback = httpGet(`${first.redirectUri}?code=slow-code&state=${state}`);
    await exchangeStarted;

    const second = await Promise.race([
      service.startSession(),
      waitMs(1_000).then(() => {
        throw new Error("Replacement OAuth session timed out");
      }),
    ]);
    await callback;

    expect(service.getSession(first.sessionId)).toMatchObject({
      status: "expired",
      error: expect.stringContaining("Superseded"),
    });
    expect(service.getSession(second.sessionId).status).toBe("pending");
    expect(credentials.setOAuthToken).not.toHaveBeenCalled();
  });

  it("does not bind a callback listener after disposal interrupts startup", async () => {
    let markPortBound!: () => void;
    const portBound = new Promise<void>((resolve) => {
      markPortBound = resolve;
    });
    let releaseListeningCallback!: () => void;
    const listeningCallbackReleased = new Promise<void>((resolve) => {
      releaseListeningCallback = resolve;
    });
    const originalListen = http.Server.prototype.listen;
    const listenSpy = vi.spyOn(http.Server.prototype, "listen").mockImplementation(function (
      this: http.Server,
      ...listenArgs: unknown[]
    ) {
      const callback = typeof listenArgs.at(-1) === "function"
        ? listenArgs.pop() as () => void
        : null;
      return Reflect.apply(originalListen, this, [...listenArgs, () => {
        markPortBound();
        void listeningCallbackReleased.then(() => callback?.());
      }]) as http.Server;
    } as typeof originalListen);
    const service = createLinearOAuthService({
      credentials: createCredentialsMock() as any,
      logger: createLogger(),
    });
    activeServices.push(service);

    try {
      const interruptedStart = service.startSession();
      await portBound;
      const disposal = service.dispose();
      releaseListeningCallback();

      await expect(interruptedStart).rejects.toThrow("no longer active");
      await disposal;
    } finally {
      releaseListeningCallback();
      listenSpy.mockRestore();
    }

    const replacement = createLinearOAuthService({
      credentials: createCredentialsMock() as any,
      logger: createLogger(),
    });
    activeServices.push(replacement);
    await expect(replacement.startSession()).resolves.toMatchObject({
      redirectUri: expect.stringContaining(callbackRedirect()),
    });
  });

  it("dispose clears all sessions and closes servers", async () => {
    const credentials = createCredentialsMock();
    const service = createLinearOAuthService({
      credentials: credentials as any,
      logger: createLogger(),
    });
    const { sessionId } = await service.startSession();

    await service.dispose();

    const session = service.getSession(sessionId);
    expect(session.status).toBe("expired");
  });

  it("uses PKCE flow when no client secret is provided", async () => {
    const credentials = createCredentialsMock({ clientSecret: null });
    credentials.getOAuthClientCredentials.mockReturnValue({
      clientId: "public-client-id",
      clientSecret: null as any,
    });

    const service = createLinearOAuthService({
      credentials: credentials as any,
      logger: createLogger(),
    });
    activeServices.push(service);

    const result = await service.startSession();
    const authUrl = new URL(result.authUrl);

    expect(authUrl.searchParams.get("code_challenge_method")).toBe("S256");
    expect(authUrl.searchParams.get("code_challenge")).toBeTruthy();
    expect(authUrl.searchParams.get("client_id")).toBe("public-client-id");
  });

  it("does not use PKCE when client secret is provided", async () => {
    const credentials = createCredentialsMock();
    const service = createLinearOAuthService({
      credentials: credentials as any,
      logger: createLogger(),
    });
    activeServices.push(service);

    const result = await service.startSession();
    const authUrl = new URL(result.authUrl);

    expect(authUrl.searchParams.get("code_challenge_method")).toBeNull();
    expect(authUrl.searchParams.get("code_challenge")).toBeNull();
  });

  it("completes an external PKCE session through the Worker redirect and stores the OAuth token", async () => {
    const credentials = createCredentialsMock({ clientSecret: null, clientSource: "ade-app" });
    credentials.getOAuthClientCredentials.mockReturnValue({
      clientId: "public-client-id",
      clientSecret: null as any,
    });
    const mockFetch = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        access_token: "linear-mobile-access-token",
        refresh_token: "linear-mobile-refresh-token",
        expires_in: 7200,
      }),
    })) as any;
    const service = createLinearOAuthService({
      credentials: credentials as any,
      logger: createLogger(),
      fetchImpl: mockFetch,
    });
    activeServices.push(service);

    const started = await service.startExternalSession({
      redirectUri: LINEAR_MOBILE_OAUTH_REDIRECT_URI,
    });
    const authorizeUrl = new URL(started.authorizeUrl);
    const state = authorizeUrl.searchParams.get("state");

    expect(started.sessionId).toMatch(/^linear-oauth-/);
    expect(Date.parse(started.expiresAt)).toBeGreaterThan(Date.now());
    expect(authorizeUrl.searchParams.get("redirect_uri")).toBe(LINEAR_MOBILE_OAUTH_REDIRECT_URI);
    expect(authorizeUrl.searchParams.get("client_id")).toBe("public-client-id");
    expect(authorizeUrl.searchParams.get("scope")).toBe("read,write,admin");
    expect(authorizeUrl.searchParams.get("response_type")).toBe("code");
    expect(authorizeUrl.searchParams.get("prompt")).toBe("consent");
    expect(authorizeUrl.searchParams.get("actor")).toBe("user");
    expect(authorizeUrl.searchParams.get("code_challenge_method")).toBe("S256");
    expect(authorizeUrl.searchParams.get("code_challenge")).toBeTruthy();
    expect(state).toBeTruthy();

    await expect(service.completeExternalSession({
      sessionId: started.sessionId,
      code: "wrong-state-code",
      state: "wrong-state",
    })).resolves.toEqual({
      ok: false,
      message: expect.stringContaining("state did not match"),
    });
    expect(mockFetch).not.toHaveBeenCalled();

    await expect(service.completeExternalSession({
      sessionId: started.sessionId,
      code: "mobile-authorization-code",
      state: state!,
    })).resolves.toEqual({ ok: true });

    expect(mockFetch).toHaveBeenCalledWith(
      "https://api.linear.app/oauth/token",
      expect.objectContaining({ method: "POST" }),
    );
    const tokenRequest = new URLSearchParams(String(mockFetch.mock.calls[0]![1]?.body));
    expect(tokenRequest.get("code")).toBe("mobile-authorization-code");
    expect(tokenRequest.get("redirect_uri")).toBe(LINEAR_MOBILE_OAUTH_REDIRECT_URI);
    expect(tokenRequest.get("client_id")).toBe("public-client-id");
    expect(tokenRequest.get("code_verifier")).toBeTruthy();
    expect(tokenRequest.get("client_secret")).toBeNull();
    expect(credentials.setOAuthToken).toHaveBeenCalledWith(expect.objectContaining({
      accessToken: "linear-mobile-access-token",
      refreshToken: "linear-mobile-refresh-token",
    }));
    await expect(service.completeExternalSession({
      sessionId: started.sessionId,
      code: "replayed-code",
      state: state!,
    })).resolves.toEqual({
      ok: false,
      message: expect.stringContaining("not found or has expired"),
    });
  });

  it("coalesces concurrent external OAuth completions onto one code exchange", async () => {
    const credentials = createCredentialsMock({ clientSecret: null, clientSource: "ade-app" });
    let resolveExchange!: (response: {
      ok: boolean;
      status: number;
      json: () => Promise<{ access_token: string }>;
    }) => void;
    const mockFetch = vi.fn(() => new Promise((resolve) => {
      resolveExchange = resolve;
    })) as any;
    const service = createLinearOAuthService({
      credentials: credentials as any,
      logger: createLogger(),
      fetchImpl: mockFetch,
    });
    activeServices.push(service);

    const started = await service.startExternalSession({
      redirectUri: LINEAR_MOBILE_OAUTH_REDIRECT_URI,
    });
    const state = new URL(started.authorizeUrl).searchParams.get("state")!;
    const firstCompletion = service.completeExternalSession({
      sessionId: started.sessionId,
      code: "mobile-authorization-code",
      state,
    });
    const duplicateCompletion = service.completeExternalSession({
      sessionId: started.sessionId,
      code: "mobile-authorization-code",
      state,
    });
    await vi.waitFor(() => expect(mockFetch).toHaveBeenCalledTimes(1));

    resolveExchange({
      ok: true,
      status: 200,
      json: async () => ({ access_token: "linear-mobile-access-token" }),
    });
    const [firstResult, duplicateResult] = await Promise.all([
      firstCompletion,
      duplicateCompletion,
    ]);

    expect(firstResult).toEqual({ ok: true });
    expect(duplicateResult).toEqual({ ok: true });
    expect(mockFetch).toHaveBeenCalledTimes(1);
    expect(credentials.setOAuthToken).toHaveBeenCalledTimes(1);
  });

  it("allows an external OAuth completion retry after a failed coalesced exchange", async () => {
    const credentials = createCredentialsMock({ clientSecret: null, clientSource: "ade-app" });
    const mockFetch = vi.fn()
      .mockResolvedValueOnce({
        ok: false,
        status: 400,
        json: async () => ({ error: "invalid_grant" }),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ access_token: "linear-mobile-access-token" }),
      }) as any;
    const service = createLinearOAuthService({
      credentials: credentials as any,
      logger: createLogger(),
      fetchImpl: mockFetch,
    });
    activeServices.push(service);

    const started = await service.startExternalSession({
      redirectUri: LINEAR_MOBILE_OAUTH_REDIRECT_URI,
    });
    const state = new URL(started.authorizeUrl).searchParams.get("state")!;

    await expect(service.completeExternalSession({
      sessionId: started.sessionId,
      code: "first-code",
      state,
    })).resolves.toEqual({ ok: false, message: "invalid_grant" });
    await expect(service.completeExternalSession({
      sessionId: started.sessionId,
      code: "replacement-code",
      state,
    })).resolves.toEqual({ ok: true });

    expect(mockFetch).toHaveBeenCalledTimes(2);
    expect(credentials.setOAuthToken).toHaveBeenCalledTimes(1);
  });
});

// =====================================================================
// linearClient
// =====================================================================

function makeIssueNode(id: string, updatedAt: string) {
  return {
    id,
    identifier: `ABC-${id}`,
    title: `Issue ${id}`,
    description: "Test issue",
    url: null,
    priority: 2,
    createdAt: "2026-03-05T00:00:00.000Z",
    updatedAt,
    project: { id: "proj-1", slug: "acme-platform" },
    team: { id: "team-1", key: "ACME" },
    state: { id: "state-1", name: "Todo", type: "unstarted" },
    assignee: null,
    creator: { id: "user-1" },
    labels: { nodes: [{ id: "label-1", name: "bug" }] },
    children: { nodes: [] },
  };
}

describe("linearClient", () => {
  it("paginates issues using cursors", async () => {
    const fetchImpl = vi.fn(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as { query?: string; variables?: Record<string, unknown> };
      if (!body.query?.includes("IssuesByProject")) {
        return new Response(JSON.stringify({ data: {} }), { status: 200, headers: { "content-type": "application/json" } });
      }

      const after = body.variables?.after ?? null;
      if (!after) {
        return new Response(
          JSON.stringify({
            data: {
              issues: {
                pageInfo: { hasNextPage: true, endCursor: "cursor-1" },
                nodes: [makeIssueNode("1", "2026-03-05T00:00:00.000Z")],
              },
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      }
      return new Response(
        JSON.stringify({
          data: {
            issues: {
              pageInfo: { hasNextPage: false, endCursor: null },
              nodes: [makeIssueNode("2", "2026-03-05T00:01:00.000Z")],
            },
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      );
    });

    const client = createLinearClient({
      credentials: {
        getTokenOrThrow: () => "Bearer test-token",
        getStatus: () => ({ authMode: "oauth" }),
      } as any,
      fetchImpl: fetchImpl as any,
      logger: null,
    });

    const issues = await client.fetchCandidateIssues({
      projectSlugs: ["acme-platform"],
      stateTypes: ["unstarted", "started"],
    });

    expect(issues.length).toBe(2);
    expect(issues[0]?.identifier).toBe("ABC-1");
    expect(issues[1]?.identifier).toBe("ABC-2");
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it("retries once on rate-limit response for viewer query", async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            errors: [{ message: "Rate limit exceeded" }],
          }),
          { status: 429, headers: { "content-type": "application/json" } }
        )
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            data: {
              viewer: { id: "viewer-1", name: "Alex" },
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        )
      );

    const client = createLinearClient({
      credentials: {
        getTokenOrThrow: () => "Bearer test-token",
        getStatus: () => ({ authMode: "oauth" }),
      } as any,
      fetchImpl: fetchImpl as any,
      logger: null,
    });

    const viewer = await client.getViewer();
    expect(viewer.id).toBe("viewer-1");
    expect(viewer.name).toBe("Alex");
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it("does not retry non-retryable GraphQL validation errors", async () => {
    const fetchImpl = vi.fn(async () =>
      new Response(
        JSON.stringify({
          errors: [{ message: "Cannot query field \"wat\" on type \"Query\"." }],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    );

    const client = createLinearClient({
      credentials: {
        getTokenOrThrow: () => "Bearer test-token",
        getStatus: () => ({ authMode: "oauth" }),
      } as any,
      fetchImpl: fetchImpl as any,
      logger: null,
    });

    await expect(client.runGraphQL({
      query: "query Broken { wat }",
      maxRetries: 4,
    })).rejects.toThrow("Cannot query field");
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("loads connection identity with the authorized Linear workspace", async () => {
    const fetchImpl = vi.fn(async (_url: string, init?: RequestInit) => {
      expect(init?.headers).toMatchObject({ authorization: "Bearer test-token" });
      return new Response(
        JSON.stringify({
          data: {
            viewer: { id: "viewer-1", displayName: "Alex", admin: true },
            organization: {
              id: "org-1",
              name: "Acme Workspace",
              urlKey: "acme",
              logoUrl: "https://linear.app/acme/logo.png",
            },
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      );
    });

    const client = createLinearClient({
      credentials: {
        getTokenOrThrow: () => "Bearer test-token",
        getStatus: () => ({ authMode: "oauth" }),
      } as any,
      fetchImpl: fetchImpl as any,
      logger: null,
    });

    await expect(client.getConnectionIdentity()).resolves.toEqual({
      viewerId: "viewer-1",
      viewerName: "Alex",
      viewerIsAdmin: true,
      organizationId: "org-1",
      organizationName: "Acme Workspace",
      organizationUrlKey: "acme",
      organizationLogoUrl: "https://linear.app/acme/logo.png",
    });
  });

  it("creates rich issue attachments", async () => {
    const fetchImpl = vi.fn(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as { query?: string; variables?: Record<string, unknown> };
      expect(init?.headers).toMatchObject({ authorization: "Bearer test-token" });
      expect(body.query).toContain("mutation CreateIssueAttachment");
      expect(body.variables).toMatchObject({
        issueId: "issue-1",
        title: "ADE lane: ABC-42",
        url: "https://linear.app/acme/issue/ABC-42#ade-lane-lane-1",
        subtitle: "abc-42 - linked {linkedAt__since}",
        iconUrl: null,
        metadata: {
          title: "ADE lane linked",
          linkedAt: "2026-05-12T20:05:00.000Z",
          attributes: [{ name: "Lane", value: "ABC-42" }],
        },
      });
      return new Response(
        JSON.stringify({
          data: {
            attachmentCreate: {
              success: true,
              attachment: {
                id: "attachment-1",
                url: "https://linear.app/acme/issue/ABC-42#ade-lane-lane-1",
              },
            },
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      );
    });

    const client = createLinearClient({
      credentials: {
        getTokenOrThrow: () => "Bearer test-token",
        getStatus: () => ({ authMode: "oauth" }),
      } as any,
      fetchImpl: fetchImpl as any,
      logger: null,
    });

    await expect(client.createIssueAttachment({
      issueId: "issue-1",
      title: "ADE lane: ABC-42",
      url: "https://linear.app/acme/issue/ABC-42#ade-lane-lane-1",
      subtitle: "abc-42 - linked {linkedAt__since}",
      metadata: {
        title: "ADE lane linked",
        linkedAt: "2026-05-12T20:05:00.000Z",
        attributes: [{ name: "Lane", value: "ABC-42" }],
      },
    })).resolves.toEqual({
      id: "attachment-1",
      url: "https://linear.app/acme/issue/ABC-42#ade-lane-lane-1",
    });
  });

  it("rejects failed rich issue attachment mutations", async () => {
    const fetchImpl = vi.fn(async () => {
      return new Response(
        JSON.stringify({
          data: {
            attachmentCreate: {
              success: false,
              attachment: null,
            },
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    });

    const client = createLinearClient({
      credentials: {
        getTokenOrThrow: () => "Bearer test-token",
        getStatus: () => ({ authMode: "oauth" }),
      } as any,
      fetchImpl: fetchImpl as any,
      logger: null,
    });

    await expect(client.createIssueAttachment({
      issueId: "issue-1",
      title: "ADE lane: ABC-42",
      url: "https://linear.app/acme/issue/ABC-42#ade-lane-lane-1",
    })).rejects.toThrow("attachmentCreate");
  });

  it("lists projects with their owning team names", async () => {
    const fetchImpl = vi.fn(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as { query?: string };
      expect(init?.headers).toMatchObject({ authorization: "lin_api_test" });
      if (!body.query?.includes("query Projects")) {
        return new Response(JSON.stringify({ data: {} }), { status: 200, headers: { "content-type": "application/json" } });
      }
      return new Response(
        JSON.stringify({
          data: {
            projects: {
              nodes: [
                {
                  id: "project-1",
                  name: "App Platform",
                  slug: "app-platform",
                  teams: {
                    nodes: [{ name: "Platform" }],
                  },
                },
              ],
            },
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      );
    });

    const client = createLinearClient({
      credentials: {
        getTokenOrThrow: () => "lin_api_test",
        getStatus: () => ({ authMode: "manual" }),
      } as any,
      fetchImpl: fetchImpl as any,
      logger: null,
    });

    await expect(client.listProjects()).resolves.toEqual([
      { id: "project-1", name: "App Platform", slug: "app-platform", teamName: "Platform", icon: null, color: null },
    ]);
  });

  it("searches issues with picker filters and pagination", async () => {
    const observedSearchVariables: Record<string, unknown>[] = [];
    const fetchImpl = vi.fn(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as { query?: string; variables?: Record<string, unknown> };
      if (!body.query?.includes("SearchIssuesFullText")) {
        return new Response(JSON.stringify({ data: {} }), { status: 200, headers: { "content-type": "application/json" } });
      }
      observedSearchVariables.push(body.variables ?? {});
      return new Response(
        JSON.stringify({
          data: {
            searchIssues: {
              pageInfo: { hasNextPage: true, endCursor: "cursor-2" },
              totalCount: 1,
              nodes: [makeIssueNode("7", "2026-03-05T00:07:00.000Z")],
            },
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      );
    });

    const client = createLinearClient({
      credentials: {
        getTokenOrThrow: () => "lin_api_test",
        getStatus: () => ({ authMode: "manual" }),
      } as any,
      fetchImpl: fetchImpl as any,
      logger: null,
    });

    const result = await client.searchIssues({
      projectId: "project-1",
      stateTypes: ["unstarted", "started"],
      assigneeId: "user-1",
      priority: 2,
      query: "auth",
      first: 25,
      after: "cursor-1",
    });

    expect(observedSearchVariables).toHaveLength(1);
    expect(observedSearchVariables[0]).toMatchObject({
      term: "auth",
      first: 25,
      after: "cursor-1",
      includeArchived: false,
      filter: {
        project: { id: { eq: "project-1" } },
        state: { type: { in: ["unstarted", "started"] } },
        assignee: { id: { eq: "user-1" } },
        priority: { eq: 2 },
      },
    });
    expect(result.pageInfo).toEqual({ hasNextPage: true, endCursor: "cursor-2" });
    expect(result.issues).toHaveLength(1);
    expect(result.issues[0]?.identifier).toBe("ABC-7");
  });

  it("normalizes label colors, cycle info, and child issues from GraphQL response", async () => {
    const fetchImpl = vi.fn(async () => {
      return new Response(
        JSON.stringify({
          data: {
            issues: {
              pageInfo: { hasNextPage: false, endCursor: null },
              nodes: [
                {
                  id: "issue-rich",
                  identifier: "ABC-99",
                  title: "Rich issue",
                  description: "",
                  url: null,
                  priority: 1,
                  createdAt: "2026-03-05T00:00:00.000Z",
                  updatedAt: "2026-03-05T00:00:00.000Z",
                  project: { id: "proj-1", slug: "acme-platform" },
                  team: { id: "team-1", key: "ACME" },
                  state: { id: "state-1", name: "In Progress", type: "started" },
                  assignee: null,
                  creator: { id: "user-1" },
                  labels: {
                    nodes: [
                      { id: "l1", name: "Bug", color: "#EF4444" },
                      { id: "l2", name: "P0", color: null },
                    ],
                  },
                  cycle: {
                    id: "cycle-1",
                    name: "Sprint 42",
                    startsAt: "2026-03-01",
                    endsAt: "2026-03-14",
                  },
                  children: {
                    nodes: [
                      {
                        id: "child-1",
                        identifier: "ABC-100",
                        title: "Sub-task A",
                        state: { id: "s-done", name: "Done", type: "completed" },
                      },
                      {
                        id: "child-2",
                        identifier: "ABC-101",
                        title: "Sub-task B",
                        state: { id: "s-ip", name: "In Progress", type: "started" },
                      },
                    ],
                  },
                  inverseRelations: {
                    nodes: [{
                      type: "blocks",
                      issue: {
                        id: "blocker-1",
                        identifier: "ABC-99",
                        title: "Open blocker",
                        state: { id: "s-ip", name: "In Progress", type: "started" },
                      },
                    }],
                  },
                },
              ],
            },
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      );
    });

    const client = createLinearClient({
      credentials: {
        getTokenOrThrow: () => "Bearer test-token",
        getStatus: () => ({ authMode: "oauth" }),
      } as any,
      fetchImpl: fetchImpl as any,
      logger: null,
    });

    const issues = await client.fetchCandidateIssues({
      projectSlugs: ["acme-platform"],
      stateTypes: ["started"],
    });

    expect(issues).toHaveLength(1);
    const issue = issues[0]!;
    expect(issue.labelColors).toEqual([
      { id: "l1", name: "Bug", color: "#EF4444" },
      { id: "l2", name: "P0", color: null },
    ]);
    expect(issue.cycleId).toBe("cycle-1");
    expect(issue.cycleName).toBe("Sprint 42");
    expect(issue.cycleStartsAt).toBe("2026-03-01");
    expect(issue.cycleEndsAt).toBe("2026-03-14");
    expect(issue.childIssues).toEqual([
      { id: "child-1", identifier: "ABC-100", title: "Sub-task A", stateId: "s-done", stateName: "Done", stateType: "completed" },
      { id: "child-2", identifier: "ABC-101", title: "Sub-task B", stateId: "s-ip", stateName: "In Progress", stateType: "started" },
    ]);
    expect(issue.hasOpenBlockers).toBe(true);
  });

  it("returns null cycle fields when issue has no cycle", async () => {
    const fetchImpl = vi.fn(async () => {
      return new Response(
        JSON.stringify({
          data: {
            issues: {
              pageInfo: { hasNextPage: false, endCursor: null },
              nodes: [makeIssueNode("no-cycle", "2026-03-05T00:00:00.000Z")],
            },
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      );
    });

    const client = createLinearClient({
      credentials: {
        getTokenOrThrow: () => "Bearer test-token",
        getStatus: () => ({ authMode: "oauth" }),
      } as any,
      fetchImpl: fetchImpl as any,
      logger: null,
    });

    const issues = await client.fetchCandidateIssues({
      projectSlugs: ["acme-platform"],
      stateTypes: ["unstarted"],
    });

    expect(issues).toHaveLength(1);
    expect(issues[0]!.cycleId).toBeNull();
    expect(issues[0]!.cycleName).toBeNull();
    expect(issues[0]!.childIssues).toEqual([]);
    expect(issues[0]!.labelColors).toEqual([{ id: "label-1", name: "bug", color: null }]);
  });

  it("fetches issue comments with user attribution", async () => {
    const fetchImpl = vi.fn(async () => {
      return new Response(
        JSON.stringify({
          data: {
            issue: {
              comments: {
                nodes: [
                  {
                    id: "comment-1",
                    body: "Looks good",
                    createdAt: "2026-03-05T12:00:00.000Z",
                    user: { id: "u1", name: "alex", displayName: "Alex M", avatarUrl: "https://avatars.linear.app/alex.png" },
                  },
                  {
                    id: "comment-2",
                    body: "Merged",
                    createdAt: "2026-03-05T13:00:00.000Z",
                    user: { id: "u2", name: "bot", displayName: null },
                  },
                  { id: null, body: null, createdAt: null, user: null },
                ],
              },
            },
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      );
    });

    const client = createLinearClient({
      credentials: {
        getTokenOrThrow: () => "Bearer test-token",
        getStatus: () => ({ authMode: "oauth" }),
      } as any,
      fetchImpl: fetchImpl as any,
      logger: null,
    });

    const comments = await client.fetchIssueComments("issue-1");
    expect(comments).toHaveLength(2);
    expect(comments[0]).toEqual({
      id: "comment-1",
      body: "Looks good",
      createdAt: "2026-03-05T12:00:00.000Z",
      userName: "alex",
      userDisplayName: "Alex M",
      userAvatarUrl: "https://avatars.linear.app/alex.png",
    });
    expect(comments[1]).toEqual({
      id: "comment-2",
      body: "Merged",
      createdAt: "2026-03-05T13:00:00.000Z",
      userName: "bot",
      userDisplayName: "bot",
      userAvatarUrl: null,
    });
  });

  it("strips a pasted bearer prefix from manual API keys", async () => {
    const fetchImpl = vi.fn(async (_url: string, init?: RequestInit) => {
      expect(init?.headers).toMatchObject({ authorization: "lin_api_test" });
      return new Response(
        JSON.stringify({
          data: {
            viewer: { id: "viewer-1", name: "Alex" },
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      );
    });

    const client = createLinearClient({
      credentials: {
        getTokenOrThrow: () => "Bearer lin_api_test",
        getStatus: () => ({ authMode: "manual" }),
      } as any,
      fetchImpl: fetchImpl as any,
      logger: null,
    });

    await expect(client.getViewer()).resolves.toEqual({ id: "viewer-1", name: "Alex" });
  });
});

describe("linearCredentialService OAuth token refresh", () => {
  const ENV_KEYS = ["ADE_LINEAR_API", "LINEAR_API_KEY", "ADE_LINEAR_TOKEN", "LINEAR_TOKEN"] as const;
  let savedEnv: Record<string, string | undefined> = {};

  beforeEach(() => {
    savedEnv = {};
    for (const key of ENV_KEYS) {
      savedEnv[key] = process.env[key];
      delete process.env[key];
    }
  });

  afterEach(() => {
    for (const key of ENV_KEYS) {
      if (savedEnv[key] === undefined) delete process.env[key];
      else process.env[key] = savedEnv[key];
    }
  });

  function makeService(fetchImpl: unknown) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "ade-linear-refresh-"));
    return createLinearCredentialService({
      adeDir: path.join(root, ".ade"),
      logger: createLogger(),
      credentialStore: new MemoryCredentialStore(),
      fetchImpl: fetchImpl as typeof fetch,
    });
  }

  function okResponse(payload: unknown) {
    return { ok: true, status: 200, json: async () => payload };
  }

  it("refreshes an OAuth access token near expiry and rotates the refresh token", async () => {
    const fetchImpl = vi.fn(async (_url: string, _init?: RequestInit) =>
      okResponse({ access_token: "at_refreshed", refresh_token: "rt_rotated", expires_in: 86399 }),
    );
    const service = makeService(fetchImpl);
    // 30s from expiry -> inside the refresh buffer.
    service.setOAuthToken({
      accessToken: "at_old",
      refreshToken: "rt_old",
      expiresAt: new Date(Date.now() + 30_000).toISOString(),
    });

    await service.ensureFreshToken();

    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(String(fetchImpl.mock.calls[0][1]?.body ?? "")).toContain("grant_type=refresh_token");
    expect(service.getToken()).toBe("at_refreshed");
    expect(service.getStatus()).toMatchObject({ authMode: "oauth", refreshTokenStored: true });
  });

  it("does not refresh a Linear grant owned by another machine", async () => {
    const fetchImpl = vi.fn(async () => okResponse({ access_token: "at_stolen" }));
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "ade-linear-refresh-owner-"));
    withGitRemote(root);
    const expiresAt = new Date(Date.now() + 30_000).toISOString();
    const vault = createVaultMock();
    vault.list.mockResolvedValue({ ok: true, value: [linearVaultItem("other-device", new Date().toISOString())] } as never);
    vault.get.mockResolvedValue({
      ok: true,
      value: linearVaultConnection({ token: "at_old", authMode: "oauth", refreshToken: "rt_old", expiresAt }),
    } as never);
    const service = createLinearCredentialService({
      adeDir: path.join(root, ".ade"),
      logger: createLogger(),
      credentialStore: new MemoryCredentialStore(),
      fetchImpl: fetchImpl as unknown as typeof fetch,
      getAccountVault: () => vault as never,
      getAccountUserId: () => "account-a",
      getDeviceId: () => "this-device",
    });
    service.setOAuthToken({
      accessToken: "at_old",
      refreshToken: "rt_old",
      expiresAt,
    });

    await service.ensureFreshToken();

    expect(fetchImpl).not.toHaveBeenCalled();
    expect(service.getToken()).toBe("at_old");
  });

  it("does not refresh a manual token or a still-fresh OAuth token", async () => {
    const fetchImpl = vi.fn(async () => okResponse({}));
    const service = makeService(fetchImpl);

    service.setToken("lin_api_manual");
    await service.ensureFreshToken();

    service.setOAuthToken({
      accessToken: "at_fresh",
      refreshToken: "rt",
      expiresAt: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
    });
    await service.ensureFreshToken();

    expect(fetchImpl).not.toHaveBeenCalled();
    expect(service.getToken()).toBe("at_fresh");
  });

  it("clears the connection when the refresh token is rejected (invalid_grant)", async () => {
    const fetchImpl = vi.fn(async () => ({
      ok: false,
      status: 400,
      json: async () => ({ error: "invalid_grant" }),
    }));
    const service = makeService(fetchImpl);
    service.setOAuthToken({
      accessToken: "at_old",
      refreshToken: "rt_dead",
      expiresAt: new Date(Date.now() - 1000).toISOString(),
    });

    await service.ensureFreshToken();

    expect(service.getToken()).toBeNull();
    expect(service.getStatus().tokenStored).toBe(false);
  });

  it("keeps the connection when invalid_grant follows a concurrent refresh rotation", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "ade-linear-refresh-race-"));
    const store = new MemoryCredentialStore();
    const fetchImpl = vi.fn(async (_url: string, init?: RequestInit) => {
      const body = String(init?.body ?? "");
      if (body.includes("refresh_token=rt_old")) {
        store.setSync("linear.token.v1", "at_from_peer");
        store.setSync("linear.authMode.v1", "oauth");
        store.setSync("linear.refreshToken.v1", "rt_new");
        store.setSync(
          "linear.tokenExpiresAt.v1",
          new Date(Date.now() + 60 * 60 * 1000).toISOString(),
        );
        return {
          ok: false,
          status: 400,
          json: async () => ({ error: "invalid_grant" }),
        };
      }
      return okResponse({ access_token: "at", refresh_token: "rt", expires_in: 86399 });
    });
    const service = createLinearCredentialService({
      adeDir: path.join(root, ".ade"),
      logger: createLogger(),
      credentialStore: store,
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    service.setOAuthToken({
      accessToken: "at_old",
      refreshToken: "rt_old",
      expiresAt: new Date(Date.now() - 1000).toISOString(),
    });

    await service.ensureFreshToken();

    expect(service.getToken()).toBe("at_from_peer");
    expect(service.getStatus()).toMatchObject({
      tokenStored: true,
      authMode: "oauth",
      refreshTokenStored: true,
    });
  });

  it("does not keep a forced-refresh invalid_grant just because the recorded expiry is fresh", async () => {
    const fetchImpl = vi.fn(async () => ({
      ok: false,
      status: 400,
      json: async () => ({ error: "invalid_grant" }),
    }));
    const service = makeService(fetchImpl);
    service.setOAuthToken({
      accessToken: "at_rejected",
      refreshToken: "rt_dead",
      expiresAt: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
    });

    await service.ensureFreshToken({ force: true });

    expect(service.getToken()).toBeNull();
    expect(service.getStatus().tokenStored).toBe(false);
  });

  it("keeps the existing token on a transient refresh failure", async () => {
    const fetchImpl = vi.fn(async () => ({
      ok: false,
      status: 503,
      json: async () => ({}),
    }));
    const service = makeService(fetchImpl);
    service.setOAuthToken({
      accessToken: "at_keep",
      refreshToken: "rt",
      expiresAt: new Date(Date.now() - 1000).toISOString(),
    });

    await service.ensureFreshToken();

    expect(service.getToken()).toBe("at_keep");
    expect(service.getStatus().tokenStored).toBe(true);
  });
});


const NOW = Date.parse("2026-05-29T12:00:00.000Z");

function okResponse(payload: unknown) {
  return { ok: true, status: 200, json: async () => payload } as unknown as Response;
}
function errResponse(status: number, payload: unknown) {
  return { ok: false, status, json: async () => payload } as unknown as Response;
}

describe("linearTokenNeedsRefresh", () => {
  it("returns false when there is no usable expiry", () => {
    expect(linearTokenNeedsRefresh(null, NOW)).toBe(false);
    expect(linearTokenNeedsRefresh(undefined, NOW)).toBe(false);
    expect(linearTokenNeedsRefresh("not-a-date", NOW)).toBe(false);
  });

  it("returns false when the token is comfortably fresh", () => {
    expect(linearTokenNeedsRefresh(new Date(NOW + 60 * 60 * 1000).toISOString(), NOW)).toBe(false);
  });

  it("returns true at or within the refresh buffer of expiry", () => {
    // 60s out is inside the 2-minute buffer.
    expect(linearTokenNeedsRefresh(new Date(NOW + 60 * 1000).toISOString(), NOW)).toBe(true);
    // already expired.
    expect(linearTokenNeedsRefresh(new Date(NOW - 1000).toISOString(), NOW)).toBe(true);
  });
});

describe("linearInvalidGrantLikelyStaleRotation", () => {
  it("detects a rotated refresh token in the shared store", () => {
    expect(linearInvalidGrantLikelyStaleRotation({
      attemptedRefreshToken: "rt_old",
      rereadRefreshToken: "rt_new",
      rereadExpiresAt: null,
    })).toBe(true);
  });

  it("detects a freshly renewed access token in the shared store", () => {
    expect(linearInvalidGrantLikelyStaleRotation({
      attemptedRefreshToken: "rt_same",
      rereadRefreshToken: "rt_same",
      rereadExpiresAt: new Date(NOW + 60 * 60 * 1000).toISOString(),
      nowMs: NOW,
    })).toBe(true);
  });

  it("does not trust a fresh expiry when the caller forced refresh after auth failed", () => {
    expect(linearInvalidGrantLikelyStaleRotation({
      attemptedRefreshToken: "rt_same",
      rereadRefreshToken: "rt_same",
      rereadExpiresAt: new Date(NOW + 60 * 60 * 1000).toISOString(),
      trustFreshExpiresAt: false,
      nowMs: NOW,
    })).toBe(false);
  });

  it("returns false when the store still reflects the dead refresh attempt", () => {
    expect(linearInvalidGrantLikelyStaleRotation({
      attemptedRefreshToken: "rt_dead",
      rereadRefreshToken: "rt_dead",
      rereadExpiresAt: new Date(NOW - 1000).toISOString(),
      nowMs: NOW,
    })).toBe(false);
  });
});

describe("refreshLinearOAuthAccessToken", () => {
  const base = { refreshToken: "rt_old", clientId: "client-123" };

  it("exchanges the refresh token, rotates it, and computes the new expiry", async () => {
    const fetchImpl = vi.fn(async (_url: string, _init?: RequestInit) =>
      okResponse({ access_token: "at_new", refresh_token: "rt_new", expires_in: 86399 }),
    );
    const result = await refreshLinearOAuthAccessToken({ ...base, fetchImpl: fetchImpl as unknown as typeof fetch, nowMs: NOW });

    expect(result).toEqual({
      ok: true,
      accessToken: "at_new",
      refreshToken: "rt_new",
      expiresAt: new Date(NOW + 86399 * 1000).toISOString(),
    });
    const call = fetchImpl.mock.calls[0];
    expect(call[0]).toBe(LINEAR_OAUTH_TOKEN_URL);
    const body = String(call[1]?.body ?? "");
    expect(body).toContain("grant_type=refresh_token");
    expect(body).toContain("refresh_token=rt_old");
    expect(body).toContain("client_id=client-123");
    expect(body).not.toContain("client_secret");
  });

  it("includes client_secret only for a confidential client", async () => {
    const fetchImpl = vi.fn(async (_url: string, _init?: RequestInit) =>
      okResponse({ access_token: "at", expires_in: 100 }),
    );
    await refreshLinearOAuthAccessToken({ ...base, clientSecret: "shh", fetchImpl: fetchImpl as unknown as typeof fetch });
    expect(String(fetchImpl.mock.calls[0][1]?.body ?? "")).toContain("client_secret=shh");
  });

  it("flags invalid_grant as a dead refresh token (caller should reconnect)", async () => {
    const fetchImpl = vi.fn(async () => errResponse(400, { error: "invalid_grant", error_description: "expired" }));
    const result = await refreshLinearOAuthAccessToken({ ...base, fetchImpl: fetchImpl as unknown as typeof fetch });
    expect(result).toMatchObject({ ok: false, invalidGrant: true, status: 400, message: "expired" });
  });

  it("treats 5xx and network errors as transient, not invalid_grant", async () => {
    const five = vi.fn(async () => errResponse(503, {}));
    expect(await refreshLinearOAuthAccessToken({ ...base, fetchImpl: five as unknown as typeof fetch }))
      .toMatchObject({ ok: false, invalidGrant: false, status: 503 });

    const net = vi.fn(async () => { throw new Error("ECONNRESET"); });
    expect(await refreshLinearOAuthAccessToken({ ...base, fetchImpl: net as unknown as typeof fetch }))
      .toMatchObject({ ok: false, invalidGrant: false, status: 0, message: "ECONNRESET" });
  });

  it("does not flag client-config / non-invalid_grant 4xx as invalidGrant (keeps the token)", async () => {
    // invalid_client (wrong/misconfigured client) must NOT delete the refresh token.
    const badClient = vi.fn(async () => errResponse(401, { error: "invalid_client", error_description: "bad client" }));
    expect(await refreshLinearOAuthAccessToken({ ...base, fetchImpl: badClient as unknown as typeof fetch }))
      .toMatchObject({ ok: false, invalidGrant: false, status: 401 });

    // invalid_request (malformed) is our bug, not a dead token.
    const malformed = vi.fn(async () => errResponse(400, { error: "invalid_request" }));
    expect(await refreshLinearOAuthAccessToken({ ...base, fetchImpl: malformed as unknown as typeof fetch }))
      .toMatchObject({ ok: false, invalidGrant: false, status: 400 });
  });
});
