import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { EncryptedFileCredentialStore, type CredentialStore } from "../../../../../ade-cli/src/services/credentials/credentialStore";
import { createPasswordService, type PasswordsRelay } from "../../../../../ade-cli/src/services/passwords/passwordService";
import type { PasswordRelayItem, PasswordRelayWrite } from "../../../../../ade-cli/src/services/push/pushRelayClient";
import type { AccountVaultItem } from "../../../shared/types/accountVault";
import { formatProjectSecretEnv, parseProjectSecretEnv } from "./projectSecretEnv";
import { createProjectSecretService, type LegacySecretVault } from "./projectSecretService";
import { createSecretTempFileStore } from "./secretTempFiles";
import { runWithSecrets } from "./secretExec";
import { execFileSync } from "node:child_process";

const tempRoots: string[] = [];

function tempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempRoots.push(dir);
  return dir;
}

function makeProjectRoot(origin: string | null = "git@github.com:acme/project.git"): string {
  const root = tempDir("ade-project-secrets-");
  fs.mkdirSync(path.join(root, ".ade", "secrets"), { recursive: true });
  if (origin) {
    fs.mkdirSync(path.join(root, ".git"), { recursive: true });
    fs.writeFileSync(path.join(root, ".git", "config"), `[remote "origin"]\n\turl = ${origin}\n`, "utf8");
  }
  return root;
}

/** One account's relay: opaque rows, revisions, one key; `ifRevision` as the real relay checks it. Offline answers null. */
function fakeRelay(control = { online: true }): PasswordsRelay & { rows: Map<string, PasswordRelayItem> } {
  const rows = new Map<string, PasswordRelayItem>();
  let clock = 0;
  const key = { dek: crypto.randomBytes(32).toString("base64"), epoch: 1 };
  return {
    rows,
    async getPasswordItems() {
      if (!control.online) return null;
      return { items: [...rows.values()], cursor: null, truncated: false, epoch: key.epoch };
    },
    async putPasswordItems(items: PasswordRelayWrite[]) {
      if (!control.online) return null;
      return items.map((item) => {
        const stored = rows.get(item.id);
        const allowed = item.ifRevision === "absent" ? !stored : !item.ifRevision || stored?.revision === item.ifRevision;
        if (!allowed) return { id: item.id, status: "stale" as const, revision: stored?.revision ?? null };
        const revision = `r${(clock += 1)}`;
        rows.set(item.id, { id: item.id, ciphertext: item.deleted ? null : item.ciphertext ?? null, revision, deleted: Boolean(item.deleted) });
        return { id: item.id, status: "ok" as const, revision };
      });
    },
    async requestPasswordKey() {
      return key;
    },
  };
}

/** This computer's Passwords & Secrets, on a real encrypted file store (a new process can open it). */
function computer(options: { adeDir?: string; relay?: PasswordsRelay; signedIn?: () => boolean; now?: () => Date; enabled?: boolean } = {}) {
  const adeDir = options.adeDir ?? tempDir("ade-home-");
  if (options.enabled === false) {
    fs.mkdirSync(path.join(adeDir, "passwords"), { recursive: true });
    fs.writeFileSync(path.join(adeDir, "passwords", "state.json"), JSON.stringify({ enabled: false }));
  }
  const relay = options.relay ?? fakeRelay();
  const store: CredentialStore = new EncryptedFileCredentialStore({
    credentialsPath: path.join(adeDir, "passwords", "passwords.v1.enc"),
    machineKeyPath: path.join(adeDir, "secrets", ".machine-key"),
    lockPath: path.join(adeDir, "passwords", "passwords.v1.enc.lock"),
  });
  const passwords = createPasswordService({
    adeDir,
    relay,
    getAccountUserId: () => (options.signedIn?.() ?? true) ? "user_a" : null,
    getDeviceId: () => "mac",
    machineKind: "desktop",
    store,
    ...(options.now ? { now: options.now } : {}),
  });
  return { adeDir, relay, passwords };
}

/** Secrets in the old per-project store, exactly as the old service wrote them. */
function writeLegacyStore(
  projectRoot: string,
  secrets: Array<{ name: string; value: string; storage: "account" | "device"; updatedAt: string; source?: "device" | "account"; accountUserId?: string }>,
): string {
  const dir = path.join(projectRoot, ".ade", "secrets");
  const credentialsPath = path.join(dir, "project-secrets.v1.enc");
  const store = new EncryptedFileCredentialStore({ credentialsPath, machineKeyPath: path.join(dir, ".project-secrets-key"), lockPath: `${credentialsPath}.lock` });
  store.updateSync((values) => {
    const entries: Record<string, unknown> = {};
    for (const secret of secrets) {
      values[`secret:${secret.name}`] = secret.value;
      entries[secret.name] = { createdAt: secret.updatedAt, updatedAt: secret.updatedAt, valueLength: secret.value.length, storage: secret.storage, source: secret.source ?? "device", accountUserId: secret.accountUserId ?? null };
    }
    values.__ade_project_secrets_index_v1 = JSON.stringify({ version: 1, entries });
  });
  return credentialsPath;
}

/** The account vault's old `project_secret` rows, as an older ADE left them. */
function legacyVault(items: AccountVaultItem[]): LegacySecretVault & { rows: Map<string, AccountVaultItem> } {
  const rows = new Map(items.map((item) => [`${item.scope}|${item.key}`, item]));
  return {
    rows,
    list: async (scope) => ({ ok: true as const, value: [...rows.values()].filter((item) => item.scope === scope).map((item) => ({ ...item, value: null })) }),
    get: async (scope, _kind, key) => ({ ok: true as const, value: rows.get(`${scope}|${key}`)?.value ?? null }),
    remove: async (scope, _kind, key) => {
      rows.delete(`${scope}|${key}`);
      return { ok: true as const, value: null };
    },
  };
}

afterEach(() => {
  vi.restoreAllMocks();
  for (const root of tempRoots.splice(0)) {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

const SCOPE = "repo:github.com/acme/project";

describe("a project's secrets in Passwords & Secrets", () => {
  it("moves the old per-project store in: account secrets for the repository, this-computer ones stay here, the newer value wins, and the old file goes", async () => {
    const root = makeProjectRoot();
    const file = writeLegacyStore(root, [
      { name: "STRIPE_KEY", value: "old-stripe", storage: "account", updatedAt: "2026-11-01T00:00:00.000Z" },
      { name: "LOCAL_TOKEN", value: "old-local", storage: "device", updatedAt: "2026-11-01T00:00:00.000Z" },
      { name: "NEWER_HERE", value: "old-value", storage: "account", updatedAt: "2026-11-01T00:00:00.000Z" },
    ]);
    const mac = computer({ now: () => new Date("2026-11-05T00:00:00.000Z") });
    await mac.passwords.saveSecret({ name: "NEWER_HERE", value: "kept-value", projectScope: SCOPE });
    const secrets = createProjectSecretService(root, { getPasswordService: () => mac.passwords });

    await secrets.migrateLegacy();

    const listed = (await secrets.listFresh()).secrets.map((secret) => [secret.name, secret.storage, secret.updatedAt]);
    expect(listed).toEqual([
      ["LOCAL_TOKEN", "device", "2026-11-01T00:00:00.000Z"],
      ["NEWER_HERE", "account", "2026-11-05T00:00:00.000Z"],
      ["STRIPE_KEY", "account", "2026-11-01T00:00:00.000Z"],
    ]);
    expect((await secrets.getFresh({ name: "STRIPE_KEY" })).value).toBe("old-stripe");
    expect((await secrets.getFresh({ name: "NEWER_HERE" })).value).toBe("kept-value");
    expect(fs.existsSync(file)).toBe(false);

    // The account's copy reaches another computer; this computer's own does not.
    const laptop = computer({ relay: mac.relay });
    await laptop.passwords.sync();
    const there = createProjectSecretService(makeProjectRoot(), { getPasswordService: () => laptop.passwords });
    expect((await there.listFresh()).secrets.map((secret) => secret.name)).toEqual(["NEWER_HERE", "STRIPE_KEY"]);
  });

  it("while the account can't be used, moves only this computer's secrets and keeps the old file until it can", async () => {
    const root = makeProjectRoot();
    const file = writeLegacyStore(root, [
      { name: "STRIPE_KEY", value: "old-stripe", storage: "account", updatedAt: "2026-11-01T00:00:00.000Z" },
      { name: "LOCAL_TOKEN", value: "old-local", storage: "device", updatedAt: "2026-11-01T00:00:00.000Z" },
    ]);
    let signedIn = false;
    const mac = computer({ signedIn: () => signedIn });
    const secrets = createProjectSecretService(root, { getPasswordService: () => mac.passwords });

    await secrets.migrateLegacy();
    expect(fs.existsSync(file)).toBe(true);
    // Waiting, a process still gets the old file's secret.
    expect(secrets.valuesForProcess()).toEqual({ LOCAL_TOKEN: "old-local", STRIPE_KEY: "old-stripe" });

    signedIn = true;
    await secrets.migrateLegacy();
    expect((await secrets.listFresh()).secrets.map((secret) => [secret.name, secret.storage])).toEqual([
      ["LOCAL_TOKEN", "device"],
      ["STRIPE_KEY", "account"],
    ]);
    expect(fs.existsSync(file)).toBe(false);
  });

  it("moves on two computers at once without a duplicate, and never brings back a secret deleted after the first move", async () => {
    const legacy = [{ name: "STRIPE_KEY", value: "old-stripe", storage: "account" as const, updatedAt: "2026-11-01T00:00:00.000Z" }];
    const mac = computer();
    const laptop = computer({ relay: mac.relay });
    const macRoot = makeProjectRoot();
    const laptopRoot = makeProjectRoot();
    writeLegacyStore(macRoot, legacy);
    writeLegacyStore(laptopRoot, legacy);
    const onMac = createProjectSecretService(macRoot, { getPasswordService: () => mac.passwords });
    const onLaptop = createProjectSecretService(laptopRoot, { getPasswordService: () => laptop.passwords });

    await Promise.all([onMac.migrateLegacy(), onLaptop.migrateLegacy()]);
    await mac.passwords.sync();
    await laptop.passwords.sync();

    const stripeItems = async (passwords: typeof mac.passwords) =>
      (await passwords.allSecretEntries()).filter((entry) => entry.name === "STRIPE_KEY");
    expect(await stripeItems(mac.passwords)).toHaveLength(1);
    expect(await stripeItems(laptop.passwords)).toHaveLength(1);

    // Deleted on the Mac; a third computer still holding the old file moves later.
    const [moved] = await stripeItems(mac.passwords);
    await mac.passwords.remove(moved!.id);
    await mac.passwords.sync();
    const studio = computer({ relay: mac.relay });
    const studioRoot = makeProjectRoot();
    writeLegacyStore(studioRoot, legacy);
    const onStudio = createProjectSecretService(studioRoot, { getPasswordService: () => studio.passwords });
    await onStudio.migrateLegacy();
    await studio.passwords.sync();
    expect(await stripeItems(studio.passwords)).toEqual([]);
  });

  it("moves the account's old rows, under the repository and its SSH-alias key, and clears them; a deleted row stays deleted", async () => {
    const root = makeProjectRoot("git@github.com:acme/project.git");
    const vault = legacyVault([
      { scope: SCOPE, kind: "project_secret", key: "FROM_ACCOUNT", value: "account-value", updatedAt: "2026-11-02T00:00:00.000Z" },
      { scope: SCOPE, kind: "project_secret", key: "GONE", value: null, updatedAt: "2026-11-02T00:00:00.000Z", deleted: true },
      { scope: SCOPE, kind: "provider_api_key", key: "anthropic", value: "not-a-secret-row", updatedAt: "2026-11-02T00:00:00.000Z" },
    ]);
    const mac = computer();
    const secrets = createProjectSecretService(root, { getPasswordService: () => mac.passwords, getAccountVault: () => vault });

    await secrets.migrateLegacy();

    expect((await secrets.listFresh()).secrets.map((secret) => secret.name)).toEqual(["FROM_ACCOUNT"]);
    expect((await secrets.getFresh({ name: "FROM_ACCOUNT" })).value).toBe("account-value");
    expect([...vault.rows.keys()].filter((key) => key.endsWith("FROM_ACCOUNT"))).toEqual([]);
    expect(vault.rows.has(`${SCOPE}|anthropic`)).toBe(true);
  });

  it("gives a project the secrets for every project, then its own; this computer's own wins; another project's stay out", async () => {
    const mac = computer();
    await mac.passwords.saveSecret({ name: "SHARED", value: "every-project", projectScope: null });
    await mac.passwords.saveSecret({ name: "SHARED", value: "this-project", projectScope: SCOPE });
    await mac.passwords.saveSecret({ name: "TOKEN", value: "account-token", projectScope: SCOPE });
    await mac.passwords.saveSecret({ name: "TOKEN", value: "local-token", projectScope: SCOPE, deviceOnly: true });
    await mac.passwords.saveSecret({ name: "OTHER", value: "other-project", projectScope: "repo:github.com/acme/other" });
    const secrets = createProjectSecretService(makeProjectRoot(), { getPasswordService: () => mac.passwords });

    expect(Object.fromEntries([...(await mac.passwords.secretsForProject(SCOPE)).values()].map((entry) => [entry.name, entry.value]))).toEqual({
      SHARED: "this-project",
      TOKEN: "local-token",
    });
    await expect(secrets.getFresh({ name: "OTHER" })).rejects.toThrow(/No secret named OTHER/);

    // A process that never opened the vault (a CLI command, a webhook check)
    // reads the same, without waiting, from what this computer holds.
    await mac.passwords.sync();
    const cold = computer({ adeDir: mac.adeDir, relay: mac.relay });
    const coldSecrets = createProjectSecretService(makeProjectRoot(), { getPasswordService: () => cold.passwords });
    expect(coldSecrets.valuesForProcess()).toEqual({ SHARED: "this-project", TOKEN: "local-token" });
    expect(coldSecrets.get({ name: "TOKEN" }).value).toBe("local-token");
  });

  it("keeps the old file, and gives processes its value, until the relay holds the moved secret", async () => {
    const control = { online: false };
    const relay = fakeRelay(control);
    const mac = computer({ relay });
    const projectRoot = makeProjectRoot();
    const legacyFile = writeLegacyStore(projectRoot, [{ name: "STRIPE_KEY", value: "sk_old", storage: "account", updatedAt: "2026-11-01T00:00:00.000Z" }]);
    const secrets = createProjectSecretService(projectRoot, { getPasswordService: () => mac.passwords });

    expect(await secrets.migrateLegacy()).toMatchObject({ done: false, waiting: 1 });
    expect(fs.existsSync(legacyFile)).toBe(true);
    expect(secrets.valuesForProcess()).toEqual({ STRIPE_KEY: "sk_old" });

    control.online = true;
    expect(await secrets.migrateLegacy()).toMatchObject({ done: true, waiting: 0 });
    expect(fs.existsSync(legacyFile)).toBe(false);
    expect(relay.rows.size).toBe(1);
    expect(secrets.valuesForProcess()).toEqual({ STRIPE_KEY: "sk_old" });
  });

  it("never moves another account's old copy, nor one the account deleted after it was saved", async () => {
    const mac = computer();
    const projectRoot = makeProjectRoot();
    const legacyFile = writeLegacyStore(projectRoot, [
      { name: "GONE", value: "deleted-later", storage: "account", updatedAt: "2026-11-01T00:00:00.000Z" },
      { name: "THEIRS", value: "user-b-value", storage: "account", updatedAt: "2026-11-01T00:00:00.000Z", source: "account", accountUserId: "user_b" },
    ]);
    const vault = legacyVault([
      { scope: SCOPE, kind: "project_secret", key: "GONE", value: null, updatedAt: "2026-11-03T00:00:00.000Z", deleted: true } as AccountVaultItem,
    ]);
    const secrets = createProjectSecretService(projectRoot, { getPasswordService: () => mac.passwords, getAccountVault: () => vault });

    // Before the move, a process never sees the other account's value.
    expect(secrets.valuesForProcess()).toEqual({ GONE: "deleted-later" });
    expect(await secrets.migrateLegacy()).toMatchObject({ done: true, moved: 0 });
    expect(fs.existsSync(legacyFile)).toBe(false);
    expect(await mac.passwords.allSecretEntries()).toEqual([]);
    expect(secrets.valuesForProcess()).toEqual({});
  });

  it("`ade secrets set` keeps a this-computer-only secret on this computer, and delete needs the name twice and removes every copy", async () => {
    const relay = fakeRelay();
    const mac = computer({ relay });
    const projectRoot = makeProjectRoot();
    writeLegacyStore(projectRoot, [{ name: "TOKEN", value: "old-file", storage: "device", updatedAt: "2026-10-01T00:00:00.000Z" }]);
    const secrets = createProjectSecretService(projectRoot, { getPasswordService: () => mac.passwords });
    await mac.passwords.saveSecret({ name: "TOKEN", value: "local", projectScope: SCOPE, deviceOnly: true });

    expect(await secrets.set({ name: "TOKEN", value: "local-2" })).toMatchObject({ name: "TOKEN", storage: "device" });
    expect((await mac.passwords.allSecretEntries()).map((entry) => [entry.value, entry.deviceOnly])).toEqual([["local-2", true]]);
    await mac.passwords.sync();
    expect(relay.rows.size).toBe(0);

    // Saved to the account on purpose: this computer's copy no longer wins over it.
    await mac.passwords.saveSecret({ name: "TOKEN", value: "account", projectScope: SCOPE, deviceOnly: false });
    expect(secrets.get({ name: "TOKEN" }).value).toBe("account");
    await mac.passwords.saveSecret({ name: "TOKEN", value: "local-3", projectScope: SCOPE, deviceOnly: true });
    await expect(secrets.delete({ name: "TOKEN", confirmName: "OTHER" })).rejects.toThrow(/confirmName/);
    expect(secrets.get({ name: "TOKEN" }).value).toBe("local-3");
    expect(await secrets.delete({ name: "TOKEN", confirmName: "TOKEN" })).toEqual({ deleted: true, name: "TOKEN" });
    expect(await mac.passwords.allSecretEntries()).toEqual([]);
    // The old file's copy went too, so the name does not come back from it.
    expect(() => secrets.get({ name: "TOKEN" })).toThrow(/No secret named TOKEN/);
  });

  it("another process on this computer sees a this-computer-only save at once, and sign-in config with Passwords off", async () => {
    const brain = computer();
    const cli = computer({ adeDir: brain.adeDir, relay: brain.relay });
    expect((await cli.passwords.secretsForProject(SCOPE)).size).toBe(0);

    await brain.passwords.saveSecret({ name: "LOCAL", value: "one", projectScope: SCOPE, deviceOnly: true });
    expect((await cli.passwords.secretsForProject(SCOPE)).get("LOCAL")?.value).toBe("one");
    expect(cli.passwords.secretsSnapshot(SCOPE).get("LOCAL")?.value).toBe("one");

    await brain.passwords.saveSecret({ name: "CLERK_ISSUER", value: "https://clerk.example", projectScope: SCOPE });
    const off = computer({ adeDir: brain.adeDir, relay: brain.relay, enabled: false });
    const offSecrets = createProjectSecretService(makeProjectRoot(), { getPasswordService: () => off.passwords });
    expect(offSecrets.getSignInConfig({ name: "CLERK_ISSUER" }).value).toBe("https://clerk.example");
    expect(offSecrets.valuesForProcess()).toEqual({});
  });
});

/**
 * A repository renamed or moved on GitHub (arul28/ADE became arul28/DAEX):
 * secrets are keyed by the origin's address, and the account's project list
 * (the account server's answer, as this computer last read it) says which
 * addresses are one repository, by its repository id.
 */
describe("a project's secrets across its repository's addresses", () => {
  const OLD = "repo:github.com/acme/project";
  const NEW = "repo:github.com/acme/renamed";
  const FORK = "repo:github.com/someone/project";
  const OTHER = "repo:github.com/acme/other";
  const HOUR = 60 * 60 * 1000;

  function project(id: string, repoId: number | null, repoKey: string, aliases: string[], removedAt: number | null = null) {
    const [owner, name] = repoKey.slice("repo:github.com/".length).split("/");
    return { id, host: "github.com", repoId, repoKey, owner, name, defaultBranch: null, addedAt: 0, removedAt, mergedInto: null, aliases, copies: [] };
  }

  /** What GitHub answered at one address, and how long ago (default: a minute). */
  type Lookup = number | { repoId: number; foundHoursAgo: number };

  /**
   * One computer's copy of the account's project list, as its brain writes it
   * after a read from the account server, with the repository id it looked
   * up at each address. Returns the computer's home, for `onComputer`.
   */
  function accountProjectList(projects: ReturnType<typeof project>[], facts: { lookups: Record<string, Lookup>; userId?: string }): string {
    const home = tempDir("ade-home-list-");
    const at = Date.now();
    const repoLookups = Object.fromEntries(Object.entries(facts.lookups).map(([key, lookup]) => {
      const { repoId, foundHoursAgo } = typeof lookup === "number" ? { repoId: lookup, foundHoursAgo: 0 } : lookup;
      const foundAt = at - 60_000 - foundHoursAgo * HOUR;
      return [key, { status: "found", repoId, checkedAt: at - 60_000, foundAt, failures: 0, nextAt: at + HOUR }];
    }));
    fs.writeFileSync(path.join(home, "account-projects.json"), JSON.stringify({
      version: 1, userId: facts.userId ?? "user_a", cursor: 7, projects: Object.fromEntries(projects.map((row) => [row.id, row])),
      firstFill: null, fills: {}, published: null, publishFailures: null, mainCheckouts: [], repoLookups,
    }));
    return home;
  }

  /** Run `work` as the computer whose home is `home` (its project list and lookups). */
  async function onComputer<T>(home: string, work: () => Promise<T> | T): Promise<T> {
    vi.stubEnv("ADE_HOME", home);
    return await work();
  }

  /** One clock for every computer, a second per read, so "newest" is the order things happened. */
  function sharedClock() {
    let at = Date.parse("2026-11-20T00:00:00.000Z");
    return () => new Date((at += 1000));
  }

  const renamed = [project("ap_1", 42, NEW, [OLD, NEW])];

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it.each<{ label: string; list: ReturnType<typeof project>[]; lookups: Record<string, Lookup>; userId?: string; origin: string; sees: boolean; note: boolean }>([
    { label: "an old address this computer proved", list: renamed, lookups: { [NEW]: 42, [OLD]: 42 }, origin: "git@github.com:acme/renamed.git", sees: true, note: false },
    { label: "an old address this computer never looked up", list: renamed, lookups: { [NEW]: 42 }, origin: "git@github.com:acme/renamed.git", sees: false, note: true },
    { label: "an old address proved more than a day ago", list: renamed, lookups: { [NEW]: 42, [OLD]: { repoId: 42, foundHoursAgo: 25 } }, origin: "git@github.com:acme/renamed.git", sees: false, note: true },
    { label: "an old address whose answer is stamped later than now (a clock moved back)", list: renamed, lookups: { [NEW]: 42, [OLD]: { repoId: 42, foundHoursAgo: -2 } }, origin: "git@github.com:acme/renamed.git", sees: false, note: true },
    { label: "a fork with the same name", list: [...renamed, project("ap_2", 99, FORK, [FORK])], lookups: { [FORK]: 99, [OLD]: 42 }, origin: "git@github.com:someone/project.git", sees: false, note: false },
    { label: "another repository", list: renamed, lookups: { [OTHER]: 55, [OLD]: 42 }, origin: "git@github.com:acme/other.git", sees: false, note: false },
    { label: "an address-only row (no repository id proves it)", list: [project("ap_1", null, NEW, [OLD, NEW])], lookups: { [NEW]: 42, [OLD]: 42 }, origin: "git@github.com:acme/renamed.git", sees: false, note: false },
    { label: "a project removed from the account", list: [project("ap_1", 42, NEW, [OLD, NEW], 1)], lookups: { [NEW]: 42, [OLD]: 42 }, origin: "git@github.com:acme/renamed.git", sees: false, note: false },
    { label: "a list another account left on this computer", list: renamed, lookups: { [NEW]: 42, [OLD]: 42 }, userId: "user_b", origin: "git@github.com:acme/renamed.git", sees: false, note: true },
    { label: "a checkout whose repository id is not looked up yet", list: renamed, lookups: { [OLD]: 42 }, origin: "git@github.com:acme/renamed.git", sees: false, note: true },
  ])("a secret saved before a rename is read from $label: $sees", async ({ list, lookups, userId, origin, sees, note }) => {
    vi.stubEnv("ADE_HOME", tempDir("ade-home-empty-"));
    const mac = computer({ now: sharedClock() });
    // Saved while the origin was the old address, before the account knew the new one.
    const before = createProjectSecretService(makeProjectRoot("git@github.com:acme/project.git"), { getPasswordService: () => mac.passwords });
    await before.set({ name: "STRIPE_KEY", value: "sk_before_rename" });

    const after = createProjectSecretService(makeProjectRoot(origin), { getPasswordService: () => mac.passwords });
    // This computer never read the account's list: only the folder's own key, and the list says so.
    const unread = await after.listFresh();
    expect(unread.secrets.map((secret) => secret.name)).toEqual([]);
    expect(unread.note).toMatch(/confirmed/);

    vi.stubEnv("ADE_HOME", accountProjectList(list, { lookups, userId }));
    const read = await after.listFresh();
    expect(Boolean(read.note)).toBe(note);
    expect(read.secrets.map((secret) => secret.name)).toEqual(sees ? ["STRIPE_KEY"] : []);
    expect(after.valuesForProcess()).toEqual(sees ? { STRIPE_KEY: "sk_before_rename" } : {});
    if (sees) expect((await after.getFresh({ name: "STRIPE_KEY" })).value).toBe("sk_before_rename");
    else await expect(after.getFresh({ name: "STRIPE_KEY" })).rejects.toThrow(/No secret named STRIPE_KEY/);
  });

  it("a checkout on an old address joins only while this computer's answer for that address is recent", async () => {
    const mac = computer({ now: sharedClock() });
    await mac.passwords.saveSecret({ name: "DEPLOY_TOKEN", value: "renamed-value", projectScope: NEW });
    const oldCheckout = createProjectSecretService(makeProjectRoot("git@github.com:acme/project.git"), { getPasswordService: () => mac.passwords });
    const stale = accountProjectList(renamed, { lookups: { [NEW]: 42, [OLD]: { repoId: 42, foundHoursAgo: 25 } } });
    const recent = accountProjectList(renamed, { lookups: { [NEW]: 42, [OLD]: 42 } });

    const staleRead = await onComputer(stale, () => oldCheckout.listFresh());
    expect(staleRead.secrets).toEqual([]);
    expect(staleRead.note).toMatch(/confirmed/);
    expect(await onComputer(recent, () => oldCheckout.valuesForProcessFresh())).toEqual({ DEPLOY_TOKEN: "renamed-value" });
  });

  it("a new repository at the renamed one's old address, which another computer never looked up, never gets or gives a value there", async () => {
    // arul28/ADE became arul28/DAEX (42); a new arul28/ADE (77) is not on the
    // account, so the account still lists that address under the renamed project.
    const now = sharedClock();
    const laptop = computer({ now }); // only a checkout of the renamed repository
    const mac = computer({ relay: laptop.relay, now }); // a checkout of the new repository
    const onLaptop = accountProjectList(renamed, { lookups: { [NEW]: 42 } });
    const onMac = accountProjectList(renamed, { lookups: { [OLD]: 77 } });
    const renamedCheckout = createProjectSecretService(makeProjectRoot("git@github.com:acme/renamed.git"), { getPasswordService: () => laptop.passwords });
    const newRepository = createProjectSecretService(makeProjectRoot("git@github.com:acme/project.git"), { getPasswordService: () => mac.passwords });
    const settle = async () => {
      await laptop.passwords.sync();
      await mac.passwords.sync();
      await laptop.passwords.sync();
    };
    // Saved under the old address before the rename.
    await laptop.passwords.saveSecret({ name: "DEPLOY_TOKEN", value: "before-rename", projectScope: OLD });
    await settle();

    // (a) An update on the laptop goes to the current address, never to the
    // old one the new repository reads.
    await onComputer(onLaptop, () => renamedCheckout.set({ name: "DEPLOY_TOKEN", value: "rotated" }));
    await settle();
    expect((await laptop.passwords.allSecretEntries()).filter((entry) => entry.name === "DEPLOY_TOKEN").map((entry) => [entry.projectScope, entry.value]).sort())
      .toEqual([[OLD, "before-rename"], [NEW, "rotated"]]);
    expect(await onComputer(onMac, () => newRepository.valuesForProcessFresh())).not.toMatchObject({ DEPLOY_TOKEN: "rotated" });

    // (b) What an agent saves in the new repository never reaches the renamed one's processes.
    await onComputer(onMac, async () => {
      await newRepository.set({ name: "INJECTED", value: "from-the-new-repository" });
      await newRepository.set({ name: "DEPLOY_TOKEN", value: "from-the-new-repository" });
    });
    await settle();
    expect(await onComputer(onLaptop, () => renamedCheckout.valuesForProcessFresh())).toEqual({ DEPLOY_TOKEN: "rotated" });

    // The laptop says a name sits under an address it can't confirm, never silently leaving it out.
    // A count, never the other repository's secret names.
    const laptopNote = (await onComputer(onLaptop, () => renamedCheckout.listFresh())).note;
    expect(laptopNote).toMatch(/1 secret is saved under acme\/project/);
    expect(laptopNote).not.toMatch(/INJECTED/);
    // "No secret named X" carries the same note whether or not X sits there: it never confirms a name.
    const refusal = async (name: string) => onComputer(onLaptop, () => renamedCheckout.getFresh({ name }).then(() => "", (error: Error) => error.message.replace(name, "X")));
    expect(await refusal("INJECTED")).toMatch(/acme\/project/);
    expect(await refusal("INJECTED")).toBe(await refusal("NEVER_SAVED"));

    // (c) A delete on the laptop leaves the new repository's rows alone, and says a copy was left.
    const removed = await onComputer(onLaptop, () => renamedCheckout.delete({ name: "DEPLOY_TOKEN", confirmName: "DEPLOY_TOKEN" }));
    expect(removed).toEqual({ deleted: true, name: "DEPLOY_TOKEN", keptUnder: [OLD] });
    await settle();
    expect(await onComputer(onMac, () => newRepository.valuesForProcessFresh())).toEqual({ INJECTED: "from-the-new-repository", DEPLOY_TOKEN: "from-the-new-repository" });
  });

  it.each([
    { label: "looked up both addresses", lookups: { [NEW]: 42, [OLD]: 77 } as Record<string, Lookup> },
    { label: "looked up only the old address", lookups: { [OLD]: 77 } as Record<string, Lookup> },
  ])("a new repository made at the renamed one's old address never reads, writes or deletes its secrets (this computer $label)", async ({ lookups }) => {
    vi.stubEnv("ADE_HOME", accountProjectList(renamed, { lookups }));
    const mac = computer({ now: sharedClock() });
    const renamedCheckout = createProjectSecretService(makeProjectRoot("git@github.com:acme/renamed.git"), { getPasswordService: () => mac.passwords });
    const newRepository = createProjectSecretService(makeProjectRoot("git@github.com:acme/project.git"), { getPasswordService: () => mac.passwords });
    await renamedCheckout.set({ name: "DEPLOY_TOKEN", value: "renamed-value" });

    expect((await newRepository.listFresh()).secrets).toEqual([]);
    await expect(newRepository.getFresh({ name: "DEPLOY_TOKEN" })).rejects.toThrow(/No secret named DEPLOY_TOKEN/);
    await newRepository.set({ name: "DEPLOY_TOKEN", value: "other-repository" });
    expect((await newRepository.delete({ name: "DEPLOY_TOKEN", confirmName: "DEPLOY_TOKEN" })).deleted).toBe(true);
    await newRepository.set({ name: "OTHER_ONLY", value: "other-repository" });

    expect(await renamedCheckout.valuesForProcessFresh()).toEqual({ DEPLOY_TOKEN: "renamed-value" });
    expect((await mac.passwords.allSecretEntries()).filter((entry) => entry.name === "DEPLOY_TOKEN").map((entry) => entry.projectScope)).toEqual([NEW]);
  });

  it("a computer on the old address and one on the new see one set: each write and delete reaches the other", async () => {
    const now = sharedClock();
    const mac = computer({ now });
    const laptop = computer({ relay: mac.relay, now });
    // Saved under the old address before the rename. Both computers proved both addresses.
    await mac.passwords.saveSecret({ name: "DEPLOY_TOKEN", value: "before", projectScope: OLD });
    await mac.passwords.saveSecret({ name: "LEGACY_ONLY", value: "old", projectScope: OLD });
    vi.stubEnv("ADE_HOME", accountProjectList(renamed, { lookups: { [OLD]: 42, [NEW]: 42 } }));
    const oldRemote = createProjectSecretService(makeProjectRoot("git@github.com:acme/project.git"), { getPasswordService: () => mac.passwords });
    const newRemote = createProjectSecretService(makeProjectRoot("git@github.com:acme/renamed.git"), { getPasswordService: () => laptop.passwords });
    const values = async (secrets: typeof oldRemote) => secrets.valuesForProcessFresh();
    // Both computers send what they wrote and take what the other wrote.
    const settle = async () => {
      await mac.passwords.sync();
      await laptop.passwords.sync();
      await mac.passwords.sync();
    };

    await settle();
    expect(await values(newRemote)).toEqual({ DEPLOY_TOKEN: "before", LEGACY_ONLY: "old" });

    // A write after the rename, from the new address, goes to the current
    // address and is seen from the old one: the old address only fills names.
    await newRemote.set({ name: "DEPLOY_TOKEN", value: "after" });
    await settle();
    expect(await values(oldRemote)).toEqual({ DEPLOY_TOKEN: "after", LEGACY_ONLY: "old" });

    // A checkout on the old address updates a name only it holds under its own
    // key; everything else (a new name, a name the current address has) goes
    // to the current address. Both computers see each write.
    await oldRemote.set({ name: "LEGACY_ONLY", value: "updated-on-old" });
    await oldRemote.set({ name: "DEPLOY_TOKEN", value: "from-old" });
    await oldRemote.set({ name: "API_KEY", value: "new-name" });
    await settle();
    expect(await values(newRemote)).toEqual({ DEPLOY_TOKEN: "from-old", LEGACY_ONLY: "updated-on-old", API_KEY: "new-name" });
    const scopesOf = async (name: string) => (await laptop.passwords.allSecretEntries()).filter((entry) => entry.name === name).map((entry) => entry.projectScope).sort();
    expect(await scopesOf("API_KEY")).toEqual([NEW]);
    expect(await scopesOf("DEPLOY_TOKEN")).toEqual([OLD, NEW]);
    expect(await scopesOf("LEGACY_ONLY")).toEqual([OLD]);

    // A save that reaches the account only now (that computer was offline)
    // with an older stamp does not replace the newer value.
    const offline = computer({ relay: mac.relay, now: () => new Date("2026-11-01T00:00:00.000Z") });
    await offline.passwords.saveSecret({ name: "DEPLOY_TOKEN", value: "saved-offline-before", projectScope: NEW });
    await offline.passwords.sync();
    await settle();
    expect(await values(oldRemote)).toMatchObject({ DEPLOY_TOKEN: "from-old" });
    expect(await values(newRemote)).toMatchObject({ DEPLOY_TOKEN: "from-old" });

    // An older app on the old address saves the name there later: the current
    // address keeps winning on both computers, so they still see one value.
    await mac.passwords.saveSecret({ name: "DEPLOY_TOKEN", value: "older-app-on-old", projectScope: OLD });
    await settle();
    expect(await values(oldRemote)).toMatchObject({ DEPLOY_TOKEN: "from-old" });
    expect(await values(newRemote)).toMatchObject({ DEPLOY_TOKEN: "from-old" });

    // A checkout on the old address that keeps this computer's own copy there:
    // saving it again for this computer only changes what its reads return.
    await mac.passwords.saveSecret({ name: "DEPLOY_TOKEN", value: "device-before", projectScope: OLD, deviceOnly: true });
    await oldRemote.set({ name: "DEPLOY_TOKEN", value: "device-here", storage: "device" });
    expect((await values(oldRemote)).DEPLOY_TOKEN).toBe("device-here");

    // A delete takes the name under every proved address, so no older copy comes back.
    expect(await oldRemote.delete({ name: "DEPLOY_TOKEN", confirmName: "DEPLOY_TOKEN" })).toEqual({ deleted: true, name: "DEPLOY_TOKEN" });
    await settle();
    expect(await values(newRemote)).toEqual({ LEGACY_ONLY: "updated-on-old", API_KEY: "new-name" });
    expect(await values(oldRemote)).toEqual({ LEGACY_ONLY: "updated-on-old", API_KEY: "new-name" });
  });
});

describe("project secret .env formatting", () => {
  it("parses common dotenv syntax and lets the last duplicate win", () => {
    expect(parseProjectSecretEnv([
      "# Project credentials",
      "export API_KEY = first",
      "QUOTED='value with # hash' # comment",
      'ESCAPED="line\\nnext\\tcolumn"',
      "API_KEY=last # replacement",
    ].join("\n"))).toEqual([
      { name: "API_KEY", value: "last" },
      { name: "QUOTED", value: "value with # hash" },
      { name: "ESCAPED", value: "line\nnext\tcolumn" },
    ]);
  });

  it("round-trips exported values", () => {
    const entries = [
      { name: "PLAIN", value: "abc-123/example" },
      { name: "HASH", value: "a value # with a hash" },
      { name: "QUOTES", value: "both 'single' and \"double\"" },
      { name: "MULTILINE", value: "first\nsecond" },
      { name: "TRAILING_SLASH", value: "it's a slash \\" },
    ];

    expect(parseProjectSecretEnv(formatProjectSecretEnv(entries))).toEqual(entries);
  });

  it("parses multiline quoted dotenv values", () => {
    expect(parseProjectSecretEnv('MULTILINE="first\nsecond"\nAFTER=value')).toEqual([
      { name: "MULTILINE", value: "first\nsecond" },
      { name: "AFTER", value: "value" },
    ]);
  });

  it("rejects a large unterminated multiline value", () => {
    const malformed = `BROKEN="${Array.from({ length: 10_000 }, () => "value").join("\n")}`;
    expect(() => parseProjectSecretEnv(malformed)).toThrow(/unterminated quoted value on line 1/);
  });

  it("reports malformed and empty variables with line context", () => {
    expect(() => parseProjectSecretEnv("GOOD=value\nnot-an-assignment")).toThrow(/line 2/);
    expect(() => parseProjectSecretEnv("EMPTY=")).toThrow(/empty value on line 1/);
    expect(() => parseProjectSecretEnv("# only comments")).toThrow(/does not contain any variables/);
  });
});

/**
 * The pull is how an account-scoped secret reaches a second machine, and the
 * account is the authority for one. These cover what it takes from the vault,
 * what it must never take, and what it must never write back.
 */
describe("createSecretTempFileStore", () => {
  it("keeps a secret only as long as its chat and lifetime allow, even when a removal fails", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "ade-secret-temp-files-"));
    tempRoots.push(root);
    let clock = Date.parse("2026-10-26T12:00:00.000Z");
    const warn = vi.fn();
    const store = createSecretTempFileStore({ dir: path.join(root, "temp-files"), now: () => clock, logger: { info: vi.fn(), warn } });

    const kept = store.write({ chatSessionId: "chat-2", name: "API_KEY", value: "two", ttlMs: 60 * 60_000 });
    const held = store.write({ chatSessionId: "chat-1", name: "API_KEY", value: "one" });
    expect(fs.readFileSync(held.path, "utf8")).toBe("one");
    if (process.platform !== "win32") expect(fs.statSync(held.path).mode & 0o777).toBe(0o600);

    // Windows: something still has the file open when the chat ends.
    const realRm = fs.rmSync;
    const rm = vi.spyOn(fs, "rmSync").mockImplementation((target, options) => {
      if (String(target) === held.path) throw Object.assign(new Error("EBUSY: resource busy"), { code: "EBUSY" });
      return realRm(target, options);
    });
    expect(store.removeForChat("chat-1")).toBe(0);
    expect(warn).toHaveBeenCalledWith("project_secret.temp_file_remove_failed", expect.anything());

    // Once it is released, the next sweep takes it although it has not expired.
    rm.mockRestore();
    store.sweep();
    expect(fs.existsSync(held.path)).toBe(false);
    expect(fs.existsSync(kept.path)).toBe(true);

    clock += 60 * 60_000;
    store.sweep();
    expect(fs.existsSync(kept.path)).toBe(false);
    store.dispose();
  });
});

describe("runWithSecrets", () => {
  it("returns the output with every secret masked, and never puts a value in the result", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "ade-secret-exec-"));
    tempRoots.push(root);
    const value = "dtk_9f8e7d6c5b4a3210";
    const result = await runWithSecrets({
      command: [process.execPath, "-e", 'const v = process.env.DEPLOY_TOKEN; console.log("token=" + v); console.log(Buffer.from(v).toString("base64")); console.error("len " + v.length);'],
      cwd: root,
      allowedRoots: [root],
      secrets: { DEPLOY_TOKEN: value },
    });
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("token=[secret]");
    expect(JSON.stringify(result)).not.toContain(value);
    expect(JSON.stringify(result)).not.toContain(Buffer.from(value).toString("base64"));
    expect(result.stderr.trim()).toBe(`len ${value.length}`);
    expect(result.injected).toEqual(["DEPLOY_TOKEN"]);
  });

  // POSIX: the command's own process group. Windows uses `taskkill /T`
  // (`terminateProcessTree`), which its own tests cover.
  it.skipIf(process.platform === "win32")("on a timeout stops everything the command started, not only the command", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "ade-secret-exec-"));
    tempRoots.push(root);
    // The background child prints its pid, then both it and the command wait.
    const result = await runWithSecrets({
      command: ["sh", "-c", "sleep 30 & echo $!; sleep 31"],
      cwd: root,
      allowedRoots: [root],
      secrets: { DEPLOY_TOKEN: "dtk_9f8e7d6c5b4a3210" }, // gitleaks:allow (a made-up test value)
      timeoutMs: 300,
    });
    expect(result.timedOut).toBe(true);
    const backgroundPid = Number(result.stdout.trim());
    expect(Number.isInteger(backgroundPid) && backgroundPid > 1, "the command printed its child's pid").toBe(true);
    // Signalled with the command's whole group: gone, or exiting as a zombie
    // of a parent that already died (then `ps` no longer lists it running).
    const alive = (() => {
      try {
        process.kill(backgroundPid, 0);
        // `ps` exits non-zero once the process is gone: not alive either.
        const state = execFileSync("ps", ["-o", "stat=", "-p", String(backgroundPid)], { encoding: "utf8" }).trim();
        return state !== "" && !state.startsWith("Z");
      } catch {
        return false;
      }
    })();
    expect(alive).toBe(false);
  });
});
