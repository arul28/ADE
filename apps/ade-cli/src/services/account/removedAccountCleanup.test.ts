import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { GITHUB_APP_USER_TOKEN_KEY } from "../../../../desktop/src/main/services/github/githubAppUserAuthService";
import {
  emptyAppliedState,
  writeAppliedState,
} from "../../../../desktop/src/main/services/providerLogins/providerLoginApply";
import { shortHash } from "../../../../desktop/src/main/services/providerLogins/providerLoginPayload";
import { RemoteTargetRegistry } from "../../../../desktop/src/main/services/remoteRuntime/remoteTargetRegistry";
import { DesktopPairedMachineStore } from "../../../../desktop/src/main/services/remoteRuntime/syncPairedMachineStore";
import { createAccountLaneIndexPublisher } from "./accountLaneIndexPublisher";
import { clearRemovedAccountData } from "./removedAccountCleanup";
import { createAccountProjectSync } from "../projects/accountProjectSync";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("clearRemovedAccountData", () => {
  it("clears only account-owned data and copied logins, preserving repos, lanes, uncommitted work, local servers, and local logins", async () => {
    const root = makeTempDir("ade-removed-cleanup-");
    const adeDir = path.join(root, ".daex");
    const secretsDir = path.join(adeDir, "secrets");
    const receiptDir = path.join(adeDir, "account-migration-receipts");
    fs.mkdirSync(secretsDir, { recursive: true });
    fs.mkdirSync(receiptDir, { recursive: true });

    // 1. Account-owned files that MUST be removed.
    const accountFiles = [
      path.join(adeDir, "account-vault.json.enc"),
      path.join(adeDir, "account-vault.json"),
      path.join(adeDir, "account-settings.json"),
      path.join(adeDir, "account-settings-move.state.json"),
      path.join(adeDir, "account-projects.json"),
      path.join(adeDir, "account-lanes.json"),
      path.join(adeDir, "composio-active.json"),
      path.join(receiptDir, "migrated.json"),
    ];
    for (const file of accountFiles) {
      fs.writeFileSync(file, JSON.stringify({ secret: true }), "utf8");
    }

    // 2. Copied provider login (hash matches applied.json -> MUST be removed),
    //    overwritten provider login (hash differs -> MUST stay), and purely local logins (MUST stay).
    const copiedLoginPath = path.join(root, ".codex-copied", "auth.json");
    const copiedLoginContent = JSON.stringify({ token: "copied-from-account" });
    fs.mkdirSync(path.dirname(copiedLoginPath), { recursive: true });
    fs.writeFileSync(copiedLoginPath, copiedLoginContent, "utf8");

    const overwrittenLoginPath = path.join(root, ".claude-overwritten", "credentials.json");
    fs.mkdirSync(path.dirname(overwrittenLoginPath), { recursive: true });
    fs.writeFileSync(overwrittenLoginPath, JSON.stringify({ token: "users-own-replacement" }), "utf8");

    const localClaudePath = path.join(root, ".claude", "credentials.json");
    const localGhPath = path.join(root, ".config", "gh", "hosts.yml");
    fs.mkdirSync(path.dirname(localClaudePath), { recursive: true });
    fs.mkdirSync(path.dirname(localGhPath), { recursive: true });
    fs.writeFileSync(localClaudePath, "local-claude-login", "utf8");
    fs.writeFileSync(localGhPath, "github.com:\n  oauth_token: local-gh", "utf8");

    const env: NodeJS.ProcessEnv = {
      COPIED_API_KEY: "sk-copied-from-account",
      LOCAL_USER_API_KEY: "sk-local-user-key",
    };
    const applied = emptyAppliedState("user_removed");
    applied.applied.codex = {
      provider: "codex",
      source: "vault:codex",
      contentHash: "hash-codex",
      accessOnly: false,
      renewalSafe: true,
      files: [{ abs: copiedLoginPath, hash: shortHash(copiedLoginContent) }],
      loginHashes: [],
      appliedAt: Date.now(),
    };
    applied.applied.claude = {
      provider: "claude",
      source: "vault:claude",
      contentHash: "hash-claude",
      accessOnly: false,
      renewalSafe: true,
      files: [{ abs: overwrittenLoginPath, hash: shortHash("original-copied-content-that-user-replaced") }],
      loginHashes: [],
      appliedAt: Date.now(),
    };
    applied.env.COPIED_API_KEY = shortHash("sk-copied-from-account");
    applied.env.LOCAL_USER_API_KEY = shortHash("different-hash-so-keep-local");
    writeAppliedState(adeDir, applied);

    // 3. Saved remote targets + paired machine credentials (desktop, agent bridge, CTO bridge).
    const targetRegistry = new RemoteTargetRegistry(path.join(secretsDir, "remote-machines.json"));
    targetRegistry.save({
      name: "Account Laptop",
      transport: "paired",
      hostname: "laptop.local",
      accountOwnerUserId: "user_removed",
      pairedMachine: { hostIdentity: "dev-laptop", machineKey: "mk-laptop" },
    });
    targetRegistry.save({
      name: "My Hand-Added Server",
      transport: "ssh",
      hostname: "10.0.0.42",
    });

    const savePairings = (fileName: string, includeManual: boolean) => {
      const store = new DesktopPairedMachineStore({ filePath: path.join(secretsDir, fileName) });
      const nowIso = new Date().toISOString();
      store.save({
        version: 1,
        hostIdentity: {
          deviceId: "dev-laptop",
          siteId: "site-laptop",
          name: "Account Laptop",
          platform: "macOS",
          deviceType: "desktop",
        },
        machineKey: "mk-laptop",
        deviceId: "client-dev-1",
        siteId: "site-1",
        deviceName: "This PC",
        secret: "account-secret",
        dpopPrivateKey: "dpop-priv",
        dpopPublicKey: "dpop-pub",
        createdAt: nowIso,
        updatedAt: nowIso,
        relayUrl: "wss://relay.example/ws",
        accountOwnerUserId: "user_removed",
        endpoints: ["wss://relay.example/ws"],
      });
      if (includeManual) {
        store.save({
          version: 1,
          hostIdentity: {
            deviceId: "dev-manual",
            siteId: "site-manual",
            name: "Manual Local Peer",
            platform: "linux",
            deviceType: "vps",
          },
          deviceId: "client-dev-1",
          siteId: "site-1",
          deviceName: "This PC",
          secret: "manual-secret",
          dpopPrivateKey: "dpop-priv",
          dpopPublicKey: "dpop-pub",
          createdAt: nowIso,
          updatedAt: nowIso,
          relayUrl: "wss://manual.example/ws",
          endpoints: ["wss://manual.example/ws"],
        });
      }
    };
    savePairings("desktop-paired-machines.json", true);
    savePairings("agent-paired-machines.json", false);
    savePairings("cto-paired-machines.json", false);

    // 4. Local user work that MUST NEVER be deleted: projects.json, repo, lane worktree, dirty file, local chat.
    const projectsJsonPath = path.join(adeDir, "projects.json");
    fs.writeFileSync(projectsJsonPath, JSON.stringify([{ id: "proj-1", rootPath: path.join(root, "repo") }]), "utf8");
    const dirtyFilePath = path.join(root, "repo", ".daex", "worktrees", "feature-lane", "uncommitted.ts");
    fs.mkdirSync(path.dirname(dirtyFilePath), { recursive: true });
    fs.writeFileSync(dirtyFilePath, "export const wip = 'never delete this';\n", "utf8");
    const localChatPath = path.join(root, "repo", ".daex", "chat-sessions.db");
    fs.writeFileSync(localChatPath, "sqlite-local-chat-data", "utf8");

    const deletedCredentials: string[] = [];
    const purgedStores: string[] = [];

    await clearRemovedAccountData({
      adeDir,
      secretsDir,
      receiptDir,
      env,
      credentialStore: {
        deleteSync: (key: string) => {
          deletedCredentials.push(key);
        },
      },
      accountSettingsStore: { purge: () => purgedStores.push("settings") },
      accountVaultStore: { purge: () => purgedStores.push("vault") },
      passwordService: { purge: async () => { purgedStores.push("passwords"); } },
      accountProjectSync: { purge: () => purgedStores.push("projects") },
      accountLaneIndexPublisher: { purge: () => purgedStores.push("lanes") },
    });

    // All account-owned stores purged and files deleted.
    expect(purgedStores).toEqual(["vault", "passwords", "settings", "projects", "lanes"]);
    expect(deletedCredentials).toEqual([GITHUB_APP_USER_TOKEN_KEY]);
    for (const file of accountFiles) {
      expect(fs.existsSync(file)).toBe(false);
    }
    expect(fs.existsSync(path.join(adeDir, "provider-logins", "applied.json"))).toBe(false);
    expect(fs.existsSync(path.join(secretsDir, "machines-forgotten-at.json"))).toBe(true);

    // Copied login & carried env var removed; overwritten & purely local logins untouched.
    expect(fs.existsSync(copiedLoginPath)).toBe(false);
    expect(env.COPIED_API_KEY).toBeUndefined();
    expect(fs.readFileSync(overwrittenLoginPath, "utf8")).toContain("users-own-replacement");
    expect(env.LOCAL_USER_API_KEY).toBe("sk-local-user-key");
    expect(fs.readFileSync(localClaudePath, "utf8")).toBe("local-claude-login");
    expect(fs.readFileSync(localGhPath, "utf8")).toContain("local-gh");

    // All saved remote targets & pairings are dropped on sign-out across desktop, agent, and CTO stores.
    const reloadedTargets = new RemoteTargetRegistry(path.join(secretsDir, "remote-machines.json")).list();
    expect(reloadedTargets).toEqual([]);
    const reloadedDesktopPairings = new DesktopPairedMachineStore({
      filePath: path.join(secretsDir, "desktop-paired-machines.json"),
    }).list();
    expect(reloadedDesktopPairings).toEqual([]);
    expect(
      new DesktopPairedMachineStore({ filePath: path.join(secretsDir, "agent-paired-machines.json") }).list(),
    ).toEqual([]);
    expect(
      new DesktopPairedMachineStore({ filePath: path.join(secretsDir, "cto-paired-machines.json") }).list(),
    ).toEqual([]);

    // Repos, lanes, uncommitted work, projects.json, and local chats byte-for-byte untouched.
    expect(fs.readFileSync(projectsJsonPath, "utf8")).toContain("proj-1");
    expect(fs.readFileSync(dirtyFilePath, "utf8")).toBe("export const wip = 'never delete this';\n");
    expect(fs.readFileSync(localChatPath, "utf8")).toBe("sqlite-local-chat-data");
  });

  it("blocks in-flight AccountLaneIndexPublisher and AccountProjectSync writes from recreating deleted caches after purge", async () => {
    const root = makeTempDir("ade-removed-inflight-");
    const adeDir = path.join(root, ".daex");
    fs.mkdirSync(adeDir, { recursive: true });
    const lanesCachePath = path.join(adeDir, "account-lanes.json");
    const projectsCachePath = path.join(adeDir, "account-projects.json");

    let resolveLanesPut!: (res: { ok: true; laneCount: number } | null) => void;
    let resolveProjectsFetch: ((res: Response) => void) | null = null;
    const noopLogger = {
      debug: () => {},
      info: () => {},
      warn: () => {},
      error: () => {},
      child: () => noopLogger,
    };

    const lanePublisher = createAccountLaneIndexPublisher({
      adeHome: adeDir,
      machineKey: () => "mk-1",
      listProjects: () => [{ projectId: "proj-1", accountProjectId: "acct-proj-1" }],
      putLanes: async () => () => new Promise((resolve) => {
        resolveLanesPut = resolve as typeof resolveLanesPut;
      }),
      logger: noopLogger as never,
      debounceMs: 1,
    });

    const projectSync = createAccountProjectSync({
      adeDir,
      registry: {
        path: path.join(adeDir, "projects.json"),
        list: () => [],
        setAccountLinks: () => 0,
        resolveMovedProjectId: () => null,
      },
      getAccountUserId: () => "user_1",
      lookupRepo: async () => ({ kind: "not_found" }),
      readFolderStates: async () => [],
      isDevTestMachine: () => false,
      fetchImpl: () => {
        if (!resolveProjectsFetch) {
          return new Promise<Response>((resolve) => {
            resolveProjectsFetch = resolve;
          });
        }
        return Promise.resolve(new Response(JSON.stringify({ projects: [], cursor: 1, reset: true, copies: [] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }));
      },
      logger: noopLogger as never,
    });

    const jwt = `${Buffer.from(JSON.stringify({ alg: "none" })).toString("base64url")}.${Buffer.from(JSON.stringify({ sub: "user_1" })).toString("base64url")}.sig`;
    // Kick off in-flight publishes/syncs, then purge while they are still awaiting network responses.
    lanePublisher.note("proj-1", async () => [{
      projectKey: "repo:github.com/org/repo",
      laneId: "lane-1",
      name: "Feature",
      branch: "feat/x",
      isPrimary: false,
      status: "active",
      prNumber: null,
      updatedAt: Date.now(),
    }]);
    const inFlightLane = lanePublisher.flush();
    projectSync.afterHeartbeat({
      baseUrl: "https://directory.test",
      accessToken: jwt,
      machineKey: "mk-1",
      accountOwnerId: null,
      accountProjectsCursor: 1,
    });

    await vi.waitFor(() => {
      expect(resolveLanesPut).toBeTypeOf("function");
      expect(resolveProjectsFetch).toBeTypeOf("function");
    });

    lanePublisher.purge();
    projectSync.purge();

    resolveLanesPut({ ok: true, laneCount: 1 });
    resolveProjectsFetch!(new Response(JSON.stringify({
      projects: [{ id: "acct-proj-1", repoKey: "github.com/org/repo", displayName: "Repo", copies: [] }],
      cursor: 1,
      reset: true,
      copies: [],
    }), {
      status: 200,
      headers: { "content-type": "application/json" },
    }));

    await Promise.all([inFlightLane, projectSync.idle()]);
    lanePublisher.dispose();

    expect(fs.existsSync(lanesCachePath)).toBe(false);
    expect(fs.existsSync(projectsCachePath)).toBe(false);
  });
});
