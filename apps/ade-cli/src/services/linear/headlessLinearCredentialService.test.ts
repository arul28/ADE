import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { EncryptedFileCredentialStore } from "../credentials/credentialStore";
import { createHeadlessLinearCredentialService } from "./headlessLinearCredentialService";

describe("headless Linear credential service", () => {
  it("adopts the project's vault connection, so a second machine is connected without signing in", async () => {
    const projectRoot = fs.mkdtempSync(path.join(os.tmpdir(), "ade-headless-linear-vault-"));
    const adeDir = path.join(projectRoot, ".ade");
    fs.mkdirSync(path.join(projectRoot, ".git"), { recursive: true });
    fs.writeFileSync(path.join(projectRoot, ".git", "config"), '[remote "origin"]\n\turl = https://github.com/acme/app.git\n');
    const scope = "repo:github.com/acme/app";
    const vault = {
      list: vi.fn(async () => ({
        ok: true as const,
        value: [{ scope, kind: "integration", key: "linear", value: null, updatedAt: "2026-09-16T00:00:00.000Z", refreshOwner: "other-device" }],
      })),
      get: vi.fn(async () => ({
        ok: true as const,
        value: JSON.stringify({ v: 1, authMode: "oauth", token: "remote-access", refreshToken: "remote-refresh-token", expiresAt: "2026-12-01T00:00:00.000Z" }),
      })),
      set: vi.fn(async () => ({ ok: true as const, value: null })),
      remove: vi.fn(async () => ({ ok: true as const, value: null })),
      sync: vi.fn(async () => ({ ok: true as const, value: null })),
    };
    const service = createHeadlessLinearCredentialService({
      adeDir,
      getAccountVault: () => vault,
      getAccountUserId: () => "user_ada",
      getDeviceId: () => "this-device",
    });
    try {
      await service.hydrateFromVault();

      expect(vault.get).toHaveBeenCalledWith(scope, "integration", "linear");
      expect(service.getToken()).toBe("remote-access");
      expect(service.getRefreshToken()).toBe("remote-refresh-token");
      expect(service.getRefreshTokenProvenance()).toEqual({
        source: "account",
        accountUserId: "user_ada",
      });
      expect(service.getStatus().authMode).toBe("oauth");
      expect(new EncryptedFileCredentialStore({ secretsDir: path.join(adeDir, "secrets") })
        .getSync("linear.authMode.v1"))
        .toBe("oauth");
      expect(vault.set).not.toHaveBeenCalled();
    } finally {
      fs.rmSync(projectRoot, { recursive: true, force: true });
    }
  });

  // acme/app became acme/renamed after the connection was saved: the account's
  // list holds both addresses under one repository id, and this computer proved both.
  it.each([
    { label: "a checkout of the renamed repository adopts it", origin: "https://github.com/acme/renamed.git", adopts: true },
    { label: "a fork with the same name never does", origin: "https://github.com/someone/app.git", adopts: false },
  ])("a repository's Linear connection follows a rename: $label", async ({ origin, adopts }) => {
    const OLD = "repo:github.com/acme/app";
    const NEW = "repo:github.com/acme/renamed";
    const FORK = "repo:github.com/someone/app";
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "ade-headless-linear-home-"));
    const project = (id: string, repoId: number, repoKey: string, aliases: string[]) => ({
      id, host: "github.com", repoId, repoKey, owner: "x", name: "x", defaultBranch: null, addedAt: 0, removedAt: null, mergedInto: null, aliases, copies: [],
    });
    const found = (repoId: number) => ({ status: "found", repoId, checkedAt: Date.now() - 60_000, foundAt: Date.now() - 60_000, failures: 0, nextAt: Date.now() + 3_600_000 });
    fs.writeFileSync(path.join(home, "account-projects.json"), JSON.stringify({
      version: 1, userId: "user_ada", cursor: 4,
      projects: { ap_1: project("ap_1", 42, NEW, [OLD, NEW]), ap_2: project("ap_2", 99, FORK, [FORK]) },
      firstFill: null, fills: {}, published: null, publishFailures: null, mainCheckouts: [],
      repoLookups: { [OLD]: found(42), [NEW]: found(42), [FORK]: found(99) },
    }));
    vi.stubEnv("ADE_HOME", home);
    const projectRoot = fs.mkdtempSync(path.join(os.tmpdir(), "ade-headless-linear-renamed-"));
    fs.mkdirSync(path.join(projectRoot, ".git"), { recursive: true });
    fs.writeFileSync(path.join(projectRoot, ".git", "config"), `[remote "origin"]
	url = ${origin}
`);
    const vault = {
      // The connection sits under the old address only.
      list: vi.fn(async (scope: string) => ({
        ok: true as const,
        value: scope === OLD ? [{ scope, kind: "integration", key: "linear", value: null, updatedAt: "2026-09-16T00:00:00.000Z", refreshOwner: "other-device" }] : [],
      })),
      get: vi.fn(async () => ({
        ok: true as const,
        value: JSON.stringify({ v: 1, authMode: "oauth", token: "remote-access", refreshToken: "remote-refresh-token", expiresAt: "2026-12-01T00:00:00.000Z" }),
      })),
      set: vi.fn(async () => ({ ok: true as const, value: null })),
      remove: vi.fn(async () => ({ ok: true as const, value: null })),
      sync: vi.fn(async () => ({ ok: true as const, value: null })),
    };
    const service = createHeadlessLinearCredentialService({
      adeDir: path.join(projectRoot, ".ade"),
      getAccountVault: () => vault,
      getAccountUserId: () => "user_ada",
      getDeviceId: () => "this-device",
    });
    try {
      await service.hydrateFromVault();
      expect(service.getStatus().authMode === "oauth" && service.getRefreshToken() === "remote-refresh-token").toBe(adopts);
      expect((vault.get.mock.calls as unknown as Array<[string]>).some(([scope]) => scope === OLD)).toBe(adopts);
    } finally {
      vi.unstubAllEnvs();
      fs.rmSync(projectRoot, { recursive: true, force: true });
      fs.rmSync(home, { recursive: true, force: true });
    }
  });

  it("A1: does not hydrate or change an environment Linear token", async () => {
    const previous = {
      adeLinearApi: process.env.ADE_LINEAR_API,
      linearApiKey: process.env.LINEAR_API_KEY,
      adeLinearToken: process.env.ADE_LINEAR_TOKEN,
      linearToken: process.env.LINEAR_TOKEN,
    };
    process.env.ADE_LINEAR_API = "env-linear-token";
    delete process.env.LINEAR_API_KEY;
    delete process.env.ADE_LINEAR_TOKEN;
    delete process.env.LINEAR_TOKEN;
    const projectRoot = fs.mkdtempSync(path.join(os.tmpdir(), "ade-headless-linear-env-"));
    const vault = {
      list: vi.fn(async () => ({ ok: true as const, value: [] })),
      get: vi.fn(async () => ({ ok: true as const, value: "remote-refresh-token" })),
      set: vi.fn(async () => ({ ok: true as const, value: null })),
      remove: vi.fn(async () => ({ ok: true as const, value: null })),
      sync: vi.fn(async () => ({ ok: true as const, value: null })),
    };
    const service = createHeadlessLinearCredentialService({
      adeDir: path.join(projectRoot, ".ade"),
      getAccountVault: () => vault,
      getAccountUserId: () => "user_ada",
    });
    try {
      expect(service.getTokenOrThrow()).toBe("env-linear-token");
      expect(service.getStatus().authMode).toBe("manual");

      await service.hydrateFromVault();

      expect(vault.get).not.toHaveBeenCalled();
      expect(service.getTokenOrThrow()).toBe("env-linear-token");
      expect(service.getStatus().authMode).toBe("manual");
      expect(service.getRefreshToken()).toBeNull();
    } finally {
      fs.rmSync(projectRoot, { recursive: true, force: true });
      if (previous.adeLinearApi == null) delete process.env.ADE_LINEAR_API;
      else process.env.ADE_LINEAR_API = previous.adeLinearApi;
      if (previous.linearApiKey == null) delete process.env.LINEAR_API_KEY;
      else process.env.LINEAR_API_KEY = previous.linearApiKey;
      if (previous.adeLinearToken == null) delete process.env.ADE_LINEAR_TOKEN;
      else process.env.ADE_LINEAR_TOKEN = previous.adeLinearToken;
      if (previous.linearToken == null) delete process.env.LINEAR_TOKEN;
      else process.env.LINEAR_TOKEN = previous.linearToken;
    }
  });
});
