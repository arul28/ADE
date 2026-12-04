import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AiProviderConnections } from "../../../shared/types";
import type { PiInstallation, PiProfileInventory } from "./piInstallation";
import type { CliAuthStatus } from "./authDetector";
import type * as ProviderAccountIdentityModule from "../usage/providerAccountIdentity";

const mockState = vi.hoisted(() => ({
  readClaudeCredentials: vi.fn(),
  readCodexCredentials: vi.fn(),
  isCodexTokenStale: vi.fn(),
  probeClaudeKeychainLogin: vi.fn(),
  getProviderRuntimeHealth: vi.fn(),
  resolvePiInstallation: vi.fn(),
  probePiProfileInventory: vi.fn(),
  getCursorSdkAuthSnapshot: vi.fn(),
  resolveProviderAccounts: vi.fn(),
}));

vi.mock("./providerCredentialSources", () => ({
  readClaudeCredentials: (...args: unknown[]) => mockState.readClaudeCredentials(...args),
  readCodexCredentials: (...args: unknown[]) => mockState.readCodexCredentials(...args),
  isCodexTokenStale: (...args: unknown[]) => mockState.isCodexTokenStale(...args),
  probeClaudeKeychainLogin: (...args: unknown[]) => mockState.probeClaudeKeychainLogin(...args),
}));

vi.mock("./providerRuntimeHealth", () => ({
  getProviderRuntimeHealth: (...args: unknown[]) => mockState.getProviderRuntimeHealth(...args),
}));

vi.mock("./piInstallation", () => ({
  resolvePiInstallation: (...args: unknown[]) => mockState.resolvePiInstallation(...args),
  probePiProfileInventory: (...args: unknown[]) => mockState.probePiProfileInventory(...args),
}));

vi.mock("./cursorSdkAuth", () => ({
  getCursorSdkAuthSnapshot: (...args: unknown[]) => mockState.getCursorSdkAuthSnapshot(...args),
}));

// Only the resolver is stubbed; the rest of the module (plan formatters, JWT
// claim decoding) stays real so this mock cannot hide a removed export.
vi.mock("../usage/providerAccountIdentity", async (importOriginal) => ({
  ...(await importOriginal<typeof ProviderAccountIdentityModule>()),
  resolveProviderAccounts: (...args: unknown[]) => mockState.resolveProviderAccounts(...args),
}));

let buildProviderConnections: (
  cliStatuses: CliAuthStatus[],
  options?: {
    piInstallation?: PiInstallation | null;
    piInventory?: PiProfileInventory | null;
    signedInAccountProviders?: ReadonlySet<string> | null;
    brokenDefaultProviders?: ReadonlySet<string> | null;
  },
) => Promise<AiProviderConnections>;

/** buildProviderConnections expects all CLIs; tests historically passed only claude/codex. */
function mergeCliStatuses(overrides: CliAuthStatus[]): CliAuthStatus[] {
  const defaults: CliAuthStatus[] = [
    { cli: "claude", installed: false, path: null, authenticated: false, verified: false },
    { cli: "codex", installed: false, path: null, authenticated: false, verified: false },
    { cli: "cursor", installed: false, path: null, authenticated: false, verified: false },
  ];
  const map = new Map(defaults.map((s) => [s.cli, { ...s }]));
  for (const o of overrides) {
    map.set(o.cli, o);
  }
  return Array.from(map.values());
}

beforeEach(async () => {
  vi.resetModules();
  mockState.readClaudeCredentials.mockReset();
  mockState.readCodexCredentials.mockReset();
  mockState.isCodexTokenStale.mockReset();
  mockState.getProviderRuntimeHealth.mockReset();
  mockState.resolvePiInstallation.mockReset();
  mockState.probePiProfileInventory.mockReset();
  mockState.getCursorSdkAuthSnapshot.mockReset();
  mockState.resolveProviderAccounts.mockReset();
  mockState.resolveProviderAccounts.mockResolvedValue({ identities: {}, unreadable: {} });

  mockState.readClaudeCredentials.mockResolvedValue(null);
  mockState.readCodexCredentials.mockResolvedValue(null);
  mockState.probeClaudeKeychainLogin.mockReset();
  // No Claude login item in the keychain: a signed-out machine.
  mockState.probeClaudeKeychainLogin.mockResolvedValue("absent");
  mockState.isCodexTokenStale.mockReturnValue(false);
  mockState.getProviderRuntimeHealth.mockReturnValue(null);
  mockState.resolvePiInstallation.mockReturnValue(null);
  mockState.probePiProfileInventory.mockResolvedValue(null);
  mockState.getCursorSdkAuthSnapshot.mockImplementation(async () => ({
    storeUnavailable: false,
    adeKeyPresent: false,
    envKeyPresent: Boolean(process.env.CURSOR_API_KEY?.trim()),
    adminEnvKeyPresent: Boolean(process.env.CURSOR_ADMIN_API_KEY?.trim()),
    credentialSource: process.env.CURSOR_API_KEY?.trim()
      ? "cursor-env"
      : process.env.CURSOR_ADMIN_API_KEY?.trim()
        ? "cursor-admin-env"
        : undefined,
    sdkLoggedIn: false,
  }));

  ({ buildProviderConnections } = await import("./providerConnectionStatus"));
});

describe("buildProviderConnections", () => {
  // Copilot's readiness comes from the SDK's live sign-in check, and from the
  // disk check only when that probe could not answer. Copilot runs on ADE's own
  // runtime, so neither needs a `copilot` CLI on the PATH.
  it.each([
    ["the SDK reports a sign-in", { runtime: { path: "/tools/copilot-runtime", source: "tools-cache" }, auth: { isAuthenticated: true, login: "octo" } }, null,
      { authAvailable: true, runtimeDetected: true, runtimeAvailable: true, blocked: false }],
    ["the SDK reports signed out", { runtime: { path: "/tools/copilot-runtime", source: "tools-cache" }, auth: { isAuthenticated: false, statusMessage: "Not signed in" } }, { installed: false, authenticated: true },
      { authAvailable: false, runtimeDetected: true, runtimeAvailable: false, blocked: true }],
    ["the probe failed and a gh login is on disk", { runtime: { path: "/tools/copilot-runtime", source: "tools-cache" }, auth: null }, { installed: false, authenticated: true },
      { authAvailable: true, runtimeDetected: true, runtimeAvailable: true, blocked: false }],
    ["no runtime was found", { runtime: { path: "", source: "fallback-command" }, auth: null }, { installed: false, authenticated: true },
      { authAvailable: true, runtimeDetected: false, runtimeAvailable: false, blocked: true }],
  ] as const)("builds Copilot's connection when %s", async (_case, probe, cli, expected) => {
    const cliStatuses = mergeCliStatuses(cli ? [{ cli: "copilot", path: null, verified: false, ...cli }] : []);
    const connections = await (buildProviderConnections as (
      statuses: CliAuthStatus[],
      options: { copilot: unknown },
    ) => Promise<AiProviderConnections>)(cliStatuses, { copilot: probe });

    const copilot = connections.copilot;
    expect(copilot, "Copilot always has a connection entry").toBeTruthy();
    expect(copilot).toMatchObject({
      authAvailable: expected.authAvailable,
      runtimeDetected: expected.runtimeDetected,
      runtimeAvailable: expected.runtimeAvailable,
    });
    expect(Boolean(copilot?.blocker)).toBe(expected.blocked);
  });

  it("keeps the optimistic local-credentials fallback when CLI auth could not be verified", async () => {
    mockState.readClaudeCredentials.mockResolvedValue({
      accessToken: "token",
      source: "claude-credentials-file",
    });

    const result = await buildProviderConnections(
      mergeCliStatuses([
        {
          cli: "claude",
          installed: true,
          path: "/Users/arul/.local/bin/claude",
          authenticated: false,
          verified: false,
        },
        {
          cli: "codex",
          installed: false,
          path: null,
          authenticated: false,
          verified: false,
        },
      ]),
    );

    expect(result.claude.authAvailable).toBe(true);
    expect(result.claude.runtimeAvailable).toBe(true);
    expect(result.claude.blocker).toBeNull();
  });

  it("downgrades Claude runtime availability when runtime health reports auth-failed", async () => {
    mockState.readClaudeCredentials.mockResolvedValue({
      accessToken: "token",
      source: "claude-credentials-file",
    });
    mockState.getProviderRuntimeHealth.mockImplementation((provider: string) => {
      if (provider === "claude") {
        return {
          provider: "claude",
          state: "auth-failed",
          message: "Claude runtime reported that login is still required.",
          checkedAt: "2026-03-17T19:00:00.000Z",
        };
      }
      return null;
    });

    const result = await buildProviderConnections(
      mergeCliStatuses([
        {
          cli: "claude",
          installed: true,
          path: "/Users/arul/.local/bin/claude",
          authenticated: true,
          verified: true,
        },
        {
          cli: "codex",
          installed: false,
          path: null,
          authenticated: false,
          verified: false,
        },
      ]),
    );

    expect(result.claude.authAvailable).toBe(true);
    expect(result.claude.runtimeDetected).toBe(true);
    expect(result.claude.runtimeAvailable).toBe(false);
    expect(result.claude.blocker).toBe("Claude runtime reported that login is still required.");
  });

  it("treats runtime probe failures as launch blockers", async () => {
    mockState.readClaudeCredentials.mockResolvedValue({
      accessToken: "token",
      source: "claude-credentials-file",
    });
    mockState.getProviderRuntimeHealth.mockImplementation((provider: string) => {
      if (provider === "claude") {
        return {
          provider: "claude",
          state: "runtime-failed",
          message: "ADE could not launch the Claude runtime from this packaged app session.",
          checkedAt: "2026-03-17T19:00:00.000Z",
        };
      }
      return null;
    });

    const result = await buildProviderConnections(
      mergeCliStatuses([
        {
          cli: "claude",
          installed: true,
          path: "/Users/arul/.local/bin/claude",
          authenticated: true,
          verified: true,
        },
        {
          cli: "codex",
          installed: false,
          path: null,
          authenticated: false,
          verified: false,
        },
      ]),
    );

    expect(result.claude.authAvailable).toBe(true);
    expect(result.claude.runtimeDetected).toBe(true);
    expect(result.claude.runtimeAvailable).toBe(false);
    expect(result.claude.blocker).toBe("ADE could not launch the Claude runtime from this packaged app session.");
  });

  it("does not report Claude as signed in from a stale Keychain item when the default account login is known broken", async () => {
    mockState.readClaudeCredentials.mockResolvedValue({ accessToken: "stale-tok", source: "macos-keychain" });
    mockState.probeClaudeKeychainLogin.mockResolvedValue("present");

    const result = await buildProviderConnections(
      mergeCliStatuses([
        {
          cli: "claude",
          installed: true,
          path: "/Users/arul/.local/bin/claude",
          authenticated: false,
          verified: false,
        },
      ]),
      {
        signedInAccountProviders: new Set(),
        brokenDefaultProviders: new Set(["claude"]),
      },
    );

    expect(result.claude.signInState).toBe("signed-out");
    expect(result.claude.authAvailable).toBe(false);
    expect(result.claude.runtimeAvailable).toBe(false);
  });

  it("requires Cursor SDK readiness before marking runtime available for an env API key", async () => {
    const prevKey = process.env.CURSOR_API_KEY;
    const prevAdminKey = process.env.CURSOR_ADMIN_API_KEY;
    process.env.CURSOR_API_KEY = "test-key";
    delete process.env.CURSOR_ADMIN_API_KEY;
    try {
      const result = await buildProviderConnections(
        mergeCliStatuses([
          {
            cli: "cursor",
            installed: false,
            path: null,
            authenticated: false,
            verified: false,
          },
        ]),
      );
      expect(result.cursor.authAvailable).toBe(true);
      expect(result.cursor.runtimeDetected).toBe(true);
      expect(result.cursor.runtimeAvailable).toBe(false);
      expect(result.cursor.usageAvailable).toBe(false);
      expect(result.cursor.path).toBe("@cursor/sdk");
      expect(result.cursor.blocker).toBe("Verify the Cursor API key to enable Cursor chat.");
    } finally {
      if (prevKey === undefined) delete process.env.CURSOR_API_KEY;
      else process.env.CURSOR_API_KEY = prevKey;
      if (prevAdminKey === undefined) delete process.env.CURSOR_ADMIN_API_KEY;
      else process.env.CURSOR_ADMIN_API_KEY = prevAdminKey;
    }
  });

  it("treats an OAuth-minted stored Cursor key as connected and surfaces the account email", async () => {
    mockState.getCursorSdkAuthSnapshot.mockResolvedValue({
      storeUnavailable: false,
      adeKeyPresent: true,
      envKeyPresent: false,
      adminEnvKeyPresent: false,
      credentialSource: "cursor-oauth",
      sdkLoggedIn: true,
      email: "ada@cursor.com",
    });

    const result = await buildProviderConnections(
      mergeCliStatuses([
        {
          cli: "cursor",
          installed: false,
          path: null,
          authenticated: false,
          verified: false,
        },
      ]),
    );

    expect(result.cursor.authAvailable).toBe(true);
    expect(result.cursor.accountEmail).toBe("ada@cursor.com");
    expect(result.cursor.sources.find((entry) => entry.kind === "local-credentials")?.source).toBe("cursor-oauth");
    expect(result.cursor.blocker).toBe("Verify the Cursor API key to enable Cursor chat.");
  });

  it("marks Cursor runtime available after the SDK probe reports ready", async () => {
    const prevKey = process.env.CURSOR_API_KEY;
    const prevAdminKey = process.env.CURSOR_ADMIN_API_KEY;
    process.env.CURSOR_API_KEY = "test-key";
    delete process.env.CURSOR_ADMIN_API_KEY;
    mockState.getProviderRuntimeHealth.mockImplementation((provider: string) => {
      if (provider === "cursor") {
        return {
          provider: "cursor",
          state: "ready",
          message: null,
          checkedAt: "2026-05-01T12:00:00.000Z",
        };
      }
      return null;
    });
    try {
      const result = await buildProviderConnections(mergeCliStatuses([]));
      expect(result.cursor.authAvailable).toBe(true);
      expect(result.cursor.runtimeDetected).toBe(true);
      expect(result.cursor.runtimeAvailable).toBe(true);
      expect(result.cursor.blocker).toBeNull();
    } finally {
      if (prevKey === undefined) delete process.env.CURSOR_API_KEY;
      else process.env.CURSOR_API_KEY = prevKey;
      if (prevAdminKey === undefined) delete process.env.CURSOR_ADMIN_API_KEY;
      else process.env.CURSOR_ADMIN_API_KEY = prevAdminKey;
    }
  });

  it("marks Cursor usage available only for Admin API-shaped keys", async () => {
    const prevKey = process.env.CURSOR_API_KEY;
    const prevAdminKey = process.env.CURSOR_ADMIN_API_KEY;
    process.env.CURSOR_API_KEY = "key_cursor_admin_test";
    delete process.env.CURSOR_ADMIN_API_KEY;
    try {
      const result = await buildProviderConnections(mergeCliStatuses([]));
      expect(result.cursor.authAvailable).toBe(true);
      expect(result.cursor.runtimeAvailable).toBe(false);
      expect(result.cursor.usageAvailable).toBe(true);
    } finally {
      if (prevKey === undefined) delete process.env.CURSOR_API_KEY;
      else process.env.CURSOR_API_KEY = prevKey;
      if (prevAdminKey === undefined) delete process.env.CURSOR_ADMIN_API_KEY;
      else process.env.CURSOR_ADMIN_API_KEY = prevAdminKey;
    }
  });

  it("downgrades Cursor runtime availability when SDK model access rejects the key", async () => {
    const prevKey = process.env.CURSOR_API_KEY;
    const prevAdminKey = process.env.CURSOR_ADMIN_API_KEY;
    process.env.CURSOR_API_KEY = "test-key";
    delete process.env.CURSOR_ADMIN_API_KEY;
    mockState.getProviderRuntimeHealth.mockImplementation((provider: string) => {
      if (provider === "cursor") {
        return {
          provider: "cursor",
          state: "auth-failed",
          message: "Cursor rejected the configured API key for agent/model access.",
          checkedAt: "2026-05-01T12:00:00.000Z",
        };
      }
      return null;
    });
    try {
      const result = await buildProviderConnections(mergeCliStatuses([]));
      expect(result.cursor.authAvailable).toBe(true);
      expect(result.cursor.runtimeDetected).toBe(true);
      expect(result.cursor.runtimeAvailable).toBe(false);
      expect(result.cursor.blocker).toBe("Cursor rejected the configured API key for agent/model access.");
    } finally {
      if (prevKey === undefined) delete process.env.CURSOR_API_KEY;
      else process.env.CURSOR_API_KEY = prevKey;
      if (prevAdminKey === undefined) delete process.env.CURSOR_ADMIN_API_KEY;
      else process.env.CURSOR_ADMIN_API_KEY = prevAdminKey;
    }
  });

  it("preserves Cursor usage availability when SDK auth fails but an admin key is configured", async () => {
    const prevKey = process.env.CURSOR_API_KEY;
    const prevAdminKey = process.env.CURSOR_ADMIN_API_KEY;
    process.env.CURSOR_API_KEY = "test-key";
    process.env.CURSOR_ADMIN_API_KEY = "key_cursor_admin_test";
    mockState.getProviderRuntimeHealth.mockImplementation((provider: string) => {
      if (provider === "cursor") {
        return {
          provider: "cursor",
          state: "auth-failed",
          message: "Cursor rejected the configured API key for agent/model access.",
          checkedAt: "2026-05-01T12:00:00.000Z",
        };
      }
      return null;
    });
    try {
      const result = await buildProviderConnections(mergeCliStatuses([]));
      expect(result.cursor.authAvailable).toBe(true);
      expect(result.cursor.runtimeAvailable).toBe(false);
      expect(result.cursor.usageAvailable).toBe(true);
      expect(result.cursor.blocker).toBe("Cursor rejected the configured API key for agent/model access.");
    } finally {
      if (prevKey === undefined) delete process.env.CURSOR_API_KEY;
      else process.env.CURSOR_API_KEY = prevKey;
      if (prevAdminKey === undefined) delete process.env.CURSOR_ADMIN_API_KEY;
      else process.env.CURSOR_ADMIN_API_KEY = prevAdminKey;
    }
  });

  it("surfaces Pi as a first-class provider when the user package is installed and models are available", async () => {
    const result = await buildProviderConnections(mergeCliStatuses([]), {
      piInstallation: {
        cliPath: "/Users/example/.local/bin/pi",
        packageRoot: "/Users/example/.pi/agent/node_modules/@earendil-works/pi-coding-agent",
        packageEntry: "/Users/example/.pi/agent/node_modules/@earendil-works/pi-coding-agent/dist/index.js",
        version: "0.84.0",
        nodeVersion: process.versions.node,
        sdkAvailable: true,
        cliAvailable: true,
        agentDir: "/Users/example/.pi/agent",
        settingsPath: "/Users/example/.pi/agent/settings.json",
        authPath: "/Users/example/.pi/agent/auth.json",
        modelsPath: "/Users/example/.pi/agent/models.json",
        modelsStorePath: "/Users/example/.pi/agent/models-store.json",
        blocker: null,
      },
      piInventory: {
        installed: true,
        sdkAvailable: true,
        cliAvailable: true,
        cliPath: "/Users/example/.local/bin/pi",
        packageRoot: "/Users/example/.pi/agent/node_modules/@earendil-works/pi-coding-agent",
        version: "0.84.0",
        agentDir: "/Users/example/.pi/agent",
        settingsPath: "/Users/example/.pi/agent/settings.json",
        authPath: "/Users/example/.pi/agent/auth.json",
        modelsPath: "/Users/example/.pi/agent/models.json",
        modelsStorePath: "/Users/example/.pi/agent/models-store.json",
        blocker: null,
        providers: [
          {
            id: "openai-codex",
            name: "OpenAI Codex",
            modelCount: 6,
            availableModelCount: 6,
            configured: true,
            authType: "oauth",
            authMethods: ["oauth"],
            authSource: "stored",
            authLabel: "OAuth",
            subscription: true,
          },
        ],
        availableModelIds: ["pi/openai-codex/gpt-5.4"],
        stale: false,
        authFileDetected: true,
        modelsFileDetected: false,
        settingsFileDetected: true,
      },
    });

    expect(result.pi).toBeDefined();
    expect(result.pi?.authAvailable).toBe(true);
    expect(result.pi?.runtimeDetected).toBe(true);
    expect(result.pi?.runtimeAvailable).toBe(true);
    expect(result.pi?.path).toBe("/Users/example/.local/bin/pi");
    expect(result.pi?.sources[0]).toMatchObject({
      kind: "local-credentials",
      detected: true,
      source: "pi-auth-file",
      path: "/Users/example/.pi/agent/auth.json",
    });
  });

  it("reports a Pi configuration blocker when the package is installed but no providers are configured", async () => {
    const result = await buildProviderConnections(mergeCliStatuses([]), {
      piInstallation: {
        cliPath: "/Users/example/.local/bin/pi",
        packageRoot: "/Users/example/.pi/agent/node_modules/@earendil-works/pi-coding-agent",
        packageEntry: "/Users/example/.pi/agent/node_modules/@earendil-works/pi-coding-agent/dist/index.js",
        version: "0.84.0",
        nodeVersion: process.versions.node,
        sdkAvailable: true,
        cliAvailable: true,
        agentDir: "/Users/example/.pi/agent",
        settingsPath: "/Users/example/.pi/agent/settings.json",
        authPath: "/Users/example/.pi/agent/auth.json",
        modelsPath: "/Users/example/.pi/agent/models.json",
        modelsStorePath: "/Users/example/.pi/agent/models-store.json",
        blocker: null,
      },
      piInventory: {
        installed: true,
        sdkAvailable: true,
        cliAvailable: true,
        cliPath: "/Users/example/.local/bin/pi",
        packageRoot: "/Users/example/.pi/agent/node_modules/@earendil-works/pi-coding-agent",
        version: "0.84.0",
        agentDir: "/Users/example/.pi/agent",
        settingsPath: "/Users/example/.pi/agent/settings.json",
        authPath: "/Users/example/.pi/agent/auth.json",
        modelsPath: "/Users/example/.pi/agent/models.json",
        modelsStorePath: "/Users/example/.pi/agent/models-store.json",
        blocker: null,
        providers: [],
        availableModelIds: [],
        stale: false,
        authFileDetected: false,
        modelsFileDetected: false,
        settingsFileDetected: true,
      },
    });

    expect(result.pi?.authAvailable).toBe(false);
    expect(result.pi?.runtimeDetected).toBe(true);
    expect(result.pi?.runtimeAvailable).toBe(false);
    expect(result.pi?.blocker).toContain("No Pi providers are configured yet");
  });

  // A provider inside Pi whose login is dead is marked not configured
  // (`withPiSignInRefusals`). Its models are no reason to call Pi ready: the
  // Settings tile read "Signed in" over a signed-out word the CLI showed.
  it.each([
    ["only xAI, whose login expired", [["xai", false]], { runtimeAvailable: false, signInState: "signed-out" }],
    ["xAI expired, OpenAI Codex signed in", [["xai", false], ["openai-codex", true]], { runtimeAvailable: true, signInState: "signed-in" }],
  ] as const)("reads Pi's availability from its usable logins when %s", async (_case, providers, expected) => {
    const agentDir = "/Users/example/.pi/agent";
    const result = await buildProviderConnections(mergeCliStatuses([]), {
      piInstallation: {
        cliPath: null,
        packageRoot: "/tools/pi",
        packageEntry: "/tools/pi/dist/index.js",
        version: "0.84.0",
        nodeVersion: process.versions.node,
        sdkAvailable: true,
        cliAvailable: false,
        agentDir,
        settingsPath: `${agentDir}/settings.json`,
        authPath: `${agentDir}/auth.json`,
        modelsPath: `${agentDir}/models.json`,
        modelsStorePath: `${agentDir}/models-store.json`,
        blocker: null,
      },
      piInventory: {
        installed: true,
        sdkAvailable: true,
        cliAvailable: false,
        cliPath: null,
        packageRoot: "/tools/pi",
        version: "0.84.0",
        agentDir,
        settingsPath: `${agentDir}/settings.json`,
        authPath: `${agentDir}/auth.json`,
        modelsPath: `${agentDir}/models.json`,
        modelsStorePath: `${agentDir}/models-store.json`,
        blocker: null,
        providers: providers.map(([id, configured]) => ({
          id,
          name: id,
          modelCount: 1,
          availableModelCount: 1,
          configured,
          authType: "oauth" as const,
          authMethods: ["oauth" as const],
        })),
        availableModelIds: providers.map(([id]) => `pi/default/${id}/model-1`),
        stale: false,
        authFileDetected: true,
        modelsFileDetected: false,
        settingsFileDetected: true,
      },
    });

    expect(result.pi).toMatchObject(expected);
  });
  // Cursor is gated out of Windows on ARM because @cursor/sdk publishes no
  // win32-arm64 runtime. Platform/arch are forced here rather than read from the
  // host, so these assertions run identically on every CI runner — no platform
  // gate, no baseline entry needed.
  describe("Cursor on Windows on ARM", () => {
    async function withTarget<T>(
      platform: string,
      arch: string,
      run: () => Promise<T>,
    ): Promise<T> {
      const prevPlatform = Object.getOwnPropertyDescriptor(process, "platform")!;
      const prevArch = Object.getOwnPropertyDescriptor(process, "arch")!;
      Object.defineProperty(process, "platform", { value: platform, configurable: true });
      Object.defineProperty(process, "arch", { value: arch, configurable: true });
      try {
        // Must await inside the override: buildProviderConnections reads
        // process.arch after its first await point.
        return await run();
      } finally {
        Object.defineProperty(process, "platform", prevPlatform);
        Object.defineProperty(process, "arch", prevArch);
      }
    }

    it("reports Cursor as hard unavailable on win32-arm64 even with a verified key and a ready runtime", async () => {
      const prevKey = process.env.CURSOR_API_KEY;
      process.env.CURSOR_API_KEY = "key_live_cursor_agent";
      mockState.getProviderRuntimeHealth.mockImplementation((provider: string) =>
        provider === "cursor"
          ? { state: "ready", message: null, checkedAt: "2026-05-01T12:00:00.000Z" }
          : null,
      );
      try {
        const result = await withTarget("win32", "arm64", () =>
          buildProviderConnections(mergeCliStatuses([])),
        );
        expect(result.cursor.runtimeAvailable).toBe(false);
        expect(result.cursor.runtimeDetected).toBe(false);
        expect(result.cursor.authAvailable).toBe(false);
        expect(result.cursor.usageAvailable).toBe(false);
        expect(result.cursor.path).toBeNull();
        expect(result.cursor.sources).toEqual([]);
        expect(result.cursor.blocker).toMatch(/win32-arm64/);
      } finally {
        if (prevKey === undefined) delete process.env.CURSOR_API_KEY;
        else process.env.CURSOR_API_KEY = prevKey;
      }
    });

    it("leaves Cursor available on win32-x64 and darwin-arm64 with the same inputs", async () => {
      const prevKey = process.env.CURSOR_API_KEY;
      process.env.CURSOR_API_KEY = "key_live_cursor_agent";
      mockState.getProviderRuntimeHealth.mockImplementation((provider: string) =>
        provider === "cursor"
          ? { state: "ready", message: null, checkedAt: "2026-05-01T12:00:00.000Z" }
          : null,
      );
      try {
        for (const [platform, arch] of [["win32", "x64"], ["darwin", "arm64"], ["darwin", "x64"]]) {
          const result = await withTarget(platform!, arch!, () =>
            buildProviderConnections(mergeCliStatuses([])),
          );
          expect(result.cursor.runtimeAvailable, `${platform}-${arch}`).toBe(true);
          expect(result.cursor.runtimeDetected, `${platform}-${arch}`).toBe(true);
          expect(result.cursor.path, `${platform}-${arch}`).toBe("@cursor/sdk");
          expect(result.cursor.blocker, `${platform}-${arch}`).toBeNull();
        }
      } finally {
        if (prevKey === undefined) delete process.env.CURSOR_API_KEY;
        else process.env.CURSOR_API_KEY = prevKey;
      }
    });

    it("does not touch Claude, Codex or Droid on win32-arm64", async () => {
      const result = await withTarget("win32", "arm64", () =>
        buildProviderConnections(
          mergeCliStatuses([
            { cli: "claude", installed: true, path: "/ade-test/tools/claude", authenticated: true, verified: true },
            { cli: "codex", installed: true, path: "/ade-test/tools/codex", authenticated: true, verified: true },
            { cli: "droid", installed: true, path: "/ade-test/tools/droid", authenticated: true, verified: true },
          ]),
        ),
      );
      expect(result.claude.runtimeAvailable).toBe(true);
      expect(result.codex.runtimeAvailable).toBe(true);
      expect(result.droid.runtimeAvailable).toBe(true);
    });
  });
  // The carry rule itself lives in `resolveProviderAccounts` (see
  // providerAccountIdentity.test.ts); all this surface owes is stamping what
  // the resolver reports, and clearing when it reports nothing.
  describe("account identity", () => {
    const signedInClaudeCli = (): CliAuthStatus[] =>
      mergeCliStatuses([
        { cli: "claude", installed: true, path: "/bin/claude", authenticated: true, verified: true },
      ]);

    it("shows the account the resolver could read", async () => {
      mockState.resolveProviderAccounts.mockResolvedValue({
        identities: { claude: { email: "arul@example.com", plan: "max" } },
        unreadable: {},
      });

      const result = await buildProviderConnections(signedInClaudeCli());

      expect(result.claude.accountEmail).toBe("arul@example.com");
      expect(result.claude.accountPlan).toBe("max");
    });

    it("still shows an identity the resolver carried across an unreadable config", async () => {
      mockState.resolveProviderAccounts.mockResolvedValue({
        identities: { claude: { email: "arul@example.com", plan: "max" } },
        unreadable: { claude: true },
      });

      const result = await buildProviderConnections(signedInClaudeCli());

      expect(result.claude.accountEmail).toBe("arul@example.com");
      expect(result.claude.accountPlan).toBe("max");
    });

    it("clears the account when the resolver reports none, with no state of its own", async () => {
      mockState.resolveProviderAccounts.mockResolvedValue({
        identities: { claude: { email: "arul@example.com", plan: "max" } },
        unreadable: {},
      });
      await buildProviderConnections(signedInClaudeCli());

      // A sign-out is the resolver's authoritative answer; this module must not
      // keep a last-known copy that outlives it.
      mockState.resolveProviderAccounts.mockResolvedValue({ identities: {}, unreadable: {} });
      const result = await buildProviderConnections(signedInClaudeCli());

      expect(result.claude.accountEmail).toBeUndefined();
      expect(result.claude.accountPlan).toBeUndefined();
    });
  });
});
