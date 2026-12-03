import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createHeadlessAccountVaultBridge } from "../../../../../ade-cli/src/services/account/accountRuntimeLifecycle";
import { createAccountVaultStore, type AccountVaultRelay } from "../../../../../ade-cli/src/services/account/accountVaultStore";
import { whereAllowsMachine, type WhereScope } from "../../../shared/whereScope";
import { holdProviderLoginGate, providerLoginGate } from "./providerLoginHooks";
import { originId } from "./providerLoginPayload";
import { createProviderLoginSync } from "./providerLoginSync";

/**
 * The capture side must never put a login into the account that the CLI had
 * not finished writing: a half file, a file that moved under the read, or one
 * file of a pair without its partner. Any of those, applied on a cloud
 * computer, is a broken sign-in there. No screen shows this race, so the test
 * is the only check (P5 step 1, T2).
 *
 * Real files, the real vault store; only the relay (network) is faked.
 */

const USER = "user_capture";

describe("provider login capture: stable reads", () => {
  let root: string;
  let home: string;
  let adeDir: string;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "ade-login-capture-"));
    home = path.join(root, "home");
    adeDir = path.join(root, "ade");
    fs.mkdirSync(home, { recursive: true });
    fs.mkdirSync(adeDir, { recursive: true });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    fs.rmSync(root, { recursive: true, force: true });
  });

  function writeFile(rel: string, data: string | Buffer, ageMs: number): string {
    const abs = path.join(home, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, data);
    const seconds = (Date.now() - ageMs) / 1000;
    fs.utimesSync(abs, seconds, seconds);
    return abs;
  }

  async function makeSync(seed: Array<{ key: string; value: string | null }> = [], now?: () => number, settingSeed: Record<string, unknown> = {}) {
    const items = seed.map((item) => ({
      scope: "all", kind: "provider_login", key: item.key, value: item.value,
      updatedAt: new Date(Date.now() - 60_000).toISOString(), writerDeviceId: "device-a", refreshOwner: null,
    }));
    const relay = {
      getAccountVault: vi.fn(async () => ({ items, cursor: null, truncated: false })),
      putAccountVault: vi.fn(async (items: unknown[]) => ({ updatedAt: new Date().toISOString(), results: items.map(() => ({ status: "written" })) })),
      deleteAccountVaultItem: vi.fn(async (_scope: string, _kind: string, key: string) => {
        const at = items.findIndex((item) => item.key === key);
        if (at >= 0) items.splice(at, 1);
        return true;
      }),
    };
    const vault = createAccountVaultStore({
      adeDir,
      relay: relay as unknown as AccountVaultRelay,
      getAccountUserId: () => USER,
      getDeviceId: () => "device-a",
    });
    await vault.sync();
    const env: NodeJS.ProcessEnv = { HOME: home };
    const settingValues = new Map<string, unknown>(Object.entries(settingSeed));
    const sync = createProviderLoginSync({
      adeDir,
      staticOff: null,
      vault: () => vault,
      settings: () => ({ get: (_scope: string, key: string) => settingValues.get(key), set: (_scope: string, key: string, value: unknown) => (settingValues.set(key, value), true) }),
      accountUserId: () => USER,
      machine: () => ({ machineKey: "machine-a", deviceId: "device-a", label: "test", platform: "linux" }),
      cloudAccess: async () => "ready",
      cloudComputer: false,
      logger: { info: () => {}, warn: () => {} },
      env,
      homeDir: home,
      platform: "linux",
      ...(now ? { now } : {}),
    });
    /** The files of the one sign-in of `provider` in the account, decoded; null when there is none. */
    const carried = (provider: string): Record<string, string> | null => {
      const row = vault.list("all").find((entry) => entry.kind === "provider_login" && entry.key.startsWith(`${provider}/`) && !entry.deleted);
      if (!row) return null;
      const payload = JSON.parse(vault.get("all", "provider_login", row.key)!) as { files: Array<{ rel: string; enc: string; data: string }> };
      return Object.fromEntries(payload.files.map((file) => [file.rel, file.enc === "base64" ? Buffer.from(file.data, "base64").toString("hex") : file.data]));
    };
    return { sync, carried, vault, items, settingValues };
  }

  const grokLogin = (key: string) => JSON.stringify({ "https://auth.x.ai": { key, expires_at: "2099-01-01T00:00:00.000Z", email: "a@example.test" } });

  it("carries a login only once the CLI has finished writing it", async () => {
    const { sync, carried } = await makeSync();
    const finished = grokLogin("key-final");

    // Mid-write: half the file, written just now.
    writeFile(".grok/auth.json", finished.slice(0, 20), 0);
    await sync.pass();
    expect(carried("grok")).toBeNull();

    // A writer that stalled for seconds on a half file: old enough, but not a login.
    writeFile(".grok/auth.json", finished.slice(0, 20), 10_000);
    await sync.pass();
    expect(carried("grok")).toBeNull();

    // The file moves under the read: the pass must not carry what it read.
    const abs = writeFile(".grok/auth.json", grokLogin("key-before"), 10_000);
    const readFile = fs.promises.readFile.bind(fs.promises);
    const spy = vi.spyOn(fs.promises, "readFile").mockImplementation((async (target: fs.PathLike, ...rest: unknown[]) => {
      const bytes = await readFile(target as string, ...(rest as []));
      if (String(target) === abs) fs.writeFileSync(abs, finished);
      return bytes;
    }) as typeof fs.promises.readFile);
    await sync.pass();
    spy.mockRestore();
    expect(carried("grok")).toBeNull();

    // Finished and settled: the account holds exactly the finished file.
    const seconds = (Date.now() - 10_000) / 1000;
    fs.utimesSync(abs, seconds, seconds);
    await sync.pass();
    expect(carried("grok")).toEqual({ "auth.json": finished });
  });

  // This computer's own key in the account. A copy it cannot open (the relay's
  // key changed) or one a newer ADE wrote is unknown, not missing: capture
  // never writes over it. A copy it opens but cannot parse is damaged: replace it.
  it.each([
    { name: "a copy this computer cannot open", value: null, replaced: false },
    { name: "a copy a newer ADE wrote", value: JSON.stringify({ v: 2, files: [] }), replaced: false },
    { name: "a damaged copy", value: "not a payload", replaced: true },
  ])("with $name in the account, capture replaces it: $replaced", async ({ value, replaced }) => {
    const key = `grok/${originId("machine-a")}.base`;
    const { sync, carried, vault } = await makeSync([{ key, value }]);
    writeFile(".grok/auth.json", grokLogin("key-local"), 10_000);
    await sync.pass();
    if (replaced) expect(carried("grok")).toEqual({ "auth.json": grokLogin("key-local") });
    else expect(vault.get("all", "provider_login", key)).toBe(value);
    const grok = (await sync.status("grok")).providers.find((entry) => entry.provider === "grok");
    expect(grok?.local.state === "account_unreadable").toBe(!replaced);
  });

  // A newer ADE on this computer (same machine key, so the same key) wrote over
  // the copy this ADE uploaded. Once the person removes that copy, this ADE's
  // own sign-in goes up again; its old upload mark must not keep it removed.
  it("uploads this computer's sign-in again after the person removes a copy it cannot read", async () => {
    const key = `grok/${originId("machine-a")}.base`;
    const { sync, carried, vault, items } = await makeSync();
    writeFile(".grok/auth.json", grokLogin("key-local"), 10_000);
    await sync.pass();
    expect(carried("grok")).toEqual({ "auth.json": grokLogin("key-local") });

    const newer = JSON.stringify({ v: 2, files: [] });
    items.push({ scope: "all", kind: "provider_login", key, value: newer, updatedAt: new Date(Date.now() + 60_000).toISOString(), writerDeviceId: "device-a", refreshOwner: null });
    await vault.sync();
    await sync.pass();
    expect(vault.get("all", "provider_login", key)).toBe(newer);

    await sync.remove({ key });
    await vault.sync();
    await sync.pass();
    await vault.sync();
    expect(carried("grok")).toEqual({ "auth.json": grokLogin("key-local") });
  });

  // Another computer's copy of a Grok sign-in, as its capture wrote it.
  const otherCopy = (machine: string, email: string, capturedAt: number) => ({
    key: `grok/${originId(machine)}.base`,
    value: JSON.stringify({
      v: 1, provider: "grok", slot: "base", class: "renewing",
      origin: { machineKey: machine, deviceId: `device-${machine}`, label: machine, platform: "linux" },
      account: { email, id: null }, capturedAt, renewedAt: null, renewedBy: null, expiresAt: null,
      familyHash: crypto.createHash("sha256").update(`${machine}-family`).digest("hex").slice(0, 16),
      contentHash: crypto.createHash("sha256").update(`${machine}-content`).digest("hex").slice(0, 16),
      files: [{ root: "grokHome", rel: "auth.json", enc: "utf8", data: grokLogin(`key-${machine}`) }],
    }),
  });

  // The origin signs out of the sign-in ADE Cloud was told to use (for some
  // providers that revokes the token its copy holds). ADE Cloud must stay on
  // the picked account through another computer's copy of it, never fall to
  // the newest copy of another account.
  it("moves the pick to another copy of the same account when the origin signs out of the picked one", async () => {
    let clock = Date.now();
    const ownKey = `grok/${originId("machine-a")}.base`;
    const sameAccount = otherCopy("machine-b", "a@example.test", clock - 3_600_000);
    const otherAccount = otherCopy("machine-c", "b@example.test", clock - 60_000);
    const { sync, carried, settingValues } = await makeSync([sameAccount, otherAccount], () => clock);
    writeFile(".grok/auth.json", grokLogin("key-a"), 10_000);
    await sync.pass();
    expect(carried("grok")).not.toBeNull();
    settingValues.set("providerLogins.cloud", { v: 1, enabled: true, inUse: { grok: ownKey }, off: [] });

    fs.rmSync(path.join(home, ".grok", "auth.json"));
    for (let pass = 0; pass < 2; pass += 1) {
      clock += 61_000;
      await sync.pass();
    }
    const status = await sync.status("grok");
    expect(status.signIns.some((signIn) => signIn.key === ownKey)).toBe(false);
    expect(status.signIns.find((signIn) => signIn.inUseOnCloud)?.key).toBe(sameAccount.key);
  });

  // A lock or a permission change is not a sign-out: only a login file that
  // is gone, on two passes 60 s apart, takes the sign-in out of the account.
  it.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
    "keeps a sign-in in the account while its login file cannot be read, and removes it once the file is gone",
    async () => {
      let clock = Date.now();
      const { sync, carried } = await makeSync([], () => clock);
      writeFile(".grok/auth.json", grokLogin("key-a"), 10_000);
      await sync.pass();
      expect(carried("grok")).not.toBeNull();

      const dir = path.join(home, ".grok");
      fs.chmodSync(dir, 0o000);
      try {
        for (let pass = 0; pass < 3; pass += 1) {
          clock += 61_000;
          await sync.pass();
        }
      } finally {
        fs.chmodSync(dir, 0o755);
      }
      expect(carried("grok")).not.toBeNull();

      fs.rmSync(path.join(dir, "auth.json"));
      for (let pass = 0; pass < 2; pass += 1) {
        clock += 61_000;
        await sync.pass();
      }
      expect(carried("grok")).toBeNull();
    },
  );

  it("carries a two-file login as a matching pair, never one new file with one old", async () => {
    const { sync, carried } = await makeSync();
    const sealedA = crypto.randomBytes(64);
    writeFile(".factory/auth.v2.file", sealedA, 10_000);
    writeFile(".factory/auth.v2.key", "key-a", 10_000);
    await sync.pass();
    expect(carried("droid")).toEqual({ "auth.v2.file": sealedA.toString("hex"), "auth.v2.key": "key-a" });

    // A new sign-in rewrites both files; the key lands first, the sealed file is still being written.
    const sealedB = crypto.randomBytes(64);
    writeFile(".factory/auth.v2.key", "key-b", 10_000);
    writeFile(".factory/auth.v2.file", sealedB, 0);
    await sync.pass();
    expect(carried("droid")).toEqual({ "auth.v2.file": sealedA.toString("hex"), "auth.v2.key": "key-a" });

    const seconds = (Date.now() - 10_000) / 1000;
    fs.utimesSync(path.join(home, ".factory/auth.v2.file"), seconds, seconds);
    await sync.pass();
    expect(carried("droid")).toEqual({ "auth.v2.file": sealedB.toString("hex"), "auth.v2.key": "key-b" });
  });
});

/**
 * T1, the renewal race (P5 step 3a): one account vault, several computers.
 * The owner of a renewing sign-in renews it ahead and pushes it as its owner;
 * a computer that is not the owner never puts its copy over the owner's, even
 * a copy that looks newer and was queued before the owner's renewal; a cloud
 * computer never renews and never names itself owner; and two passes at once
 * on the owner give one renewal. Only a test can line these up in time.
 *
 * Real stores and real files on each computer; one relay fake that keeps the
 * relay's stale-write rule (a write older than the stored row by more than
 * 5 s loses, unless the same device wrote the row). The renewal is a fake
 * CLI that rewrites the login file with a later expiry.
 *
 * Step 3b adds the takeover and the write-back: a cloud computer claims the
 * renewal only past expiry + 60 s while a turn waits, and never holds the
 * turn past 45 s; of two claimants only the claim that stands after the 30 s
 * settle renews; the origin writes the newer copy of its own sign-in back and
 * claims the renewal back after the grace; and a sign-out on the origin
 * during a takeover never comes back. These run on fake timers (the settle
 * and the limits are tens of seconds), with real I/O between the steps.
 */
describe("provider login renewal: the owner renews, nobody else overwrites", () => {
  let root: string;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "ade-login-renew-"));
    readsInFlight = 0;
    readsIdle = [];
    countDiskReads();
  });

  const started: Array<{ sync: { stop(): void } }> = [];

  afterEach(() => {
    for (const computer of started.splice(0)) computer.sync.stop();
    vi.useRealTimers();
    vi.restoreAllMocks();
    fs.rmSync(root, { recursive: true, force: true });
  });

  type Row = { scope: string; kind: string; key: string; value: string | null; updatedAt: string; writerDeviceId: string | null; refreshOwner: string | null; deleted?: boolean; where?: WhereScope; whereAt?: string };

  function makeRelay() {
    const rows = new Map<string, Row>();
    const down = new Set<string>();
    /** A device whose reads lag: it sees the rows as they were when frozen, and its own writes. */
    const frozen = new Map<string, Map<string, Row>>();
    const unavailable = () => Object.assign(new Error("relay unavailable"), { status: 503 });
    /** What the relay lets one computer see: a row for other computers has no value (push-relay `rowToVaultItem`). */
    const seenBy = (machineKey: string, row: Row) =>
      !row.deleted && row.where && !whereAllowsMachine(row.where, machineKey, false) ? { ...row, value: null, withheld: true as const } : row;
    const relayFor = (device: string, machineKey = device): AccountVaultRelay => ({
      getAccountVault: async () => {
        if (down.has(device)) throw unavailable();
        return { items: [...(frozen.get(device) ?? rows).values()].map((row) => seenBy(machineKey, row)), cursor: null, truncated: false };
      },
      putAccountVault: async (items: Array<{ scope: string; kind: string; key: string; value: string; refreshOwner?: string | null; writtenAt?: string; where?: WhereScope | null }>, deviceId: string | null) => {
        if (down.has(device)) throw unavailable();
        const at = new Date().toISOString();
        const results = items.map((item) => {
          const id = `${item.scope}|${item.kind}|${item.key}`;
          const stored = rows.get(id);
          const threshold = item.writtenAt ? Date.parse(item.writtenAt) + 5_000 : Number.POSITIVE_INFINITY;
          // The relay's rule (push-relay accountVault.ts): written when the stored row is not newer than the write, or this device wrote it last.
          if (stored && Date.parse(stored.updatedAt) > threshold && stored.writerDeviceId !== deviceId) {
            return { status: "stale" as const, current: stored as never };
          }
          const where = item.where === undefined ? (stored?.deleted ? {} : { where: stored?.where, whereAt: stored?.whereAt }) : item.where ? { where: item.where, whereAt: at } : {};
          const next: Row = { scope: item.scope, kind: item.kind, key: item.key, value: item.value, updatedAt: at, writerDeviceId: deviceId, refreshOwner: item.refreshOwner ?? null, ...where };
          rows.set(id, next);
          frozen.get(device)?.set(id, { ...next });
          return { status: "written" as const };
        });
        return { updatedAt: at, results };
      },
      deleteAccountVaultItem: async (scope: string, kind: string, key: string, options?: { deviceId?: string | null }) => {
        if (down.has(device)) throw unavailable();
        rows.set(`${scope}|${kind}|${key}`, { scope, kind, key, value: null, updatedAt: new Date().toISOString(), writerDeviceId: options?.deviceId ?? null, refreshOwner: null, deleted: true });
        return true;
      },
      putAccountVaultWhere: async (items: Array<{ scope: string; kind: string; key: string }>, change: { machine: string; on: boolean }) => {
        if (down.has(device)) return null;
        for (const item of items) {
          const row = rows.get(`${item.scope}|${item.kind}|${item.key}`)!;
          const others = (row.where?.machines ?? []).filter((machine) => machine !== change.machine);
          const at = new Date(Math.max(Date.now(), Date.parse(row.updatedAt) + 1)).toISOString();
          Object.assign(row, { where: { mode: "except", machines: change.on ? others : [...others, change.machine] }, whereAt: at, updatedAt: at });
        }
        return "ok";
      },
    } as unknown as AccountVaultRelay);
    const freeze = (device: string) => frozen.set(device, new Map([...rows].map(([id, row]) => [id, { ...row }])));
    return { rows, down, relayFor, freeze, thaw: (device: string) => frozen.delete(device) };
  }

  const jwt = (claims: Record<string, unknown>) =>
    `${Buffer.from("{}").toString("base64url")}.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.sig`;
  const codexLogin = (access: string, expiresAt: number, refresh: string, email = "a@example.test") => JSON.stringify({
    tokens: { access_token: jwt({ exp: Math.floor(expiresAt / 1000), n: access }), id_token: jwt({ email }), refresh_token: refresh, account_id: "acct" },
  });
  const HOUR = 3_600_000;

  async function makeComputer(name: string, opts: {
    relay: ReturnType<typeof makeRelay>;
    device: string;
    machineKey: string;
    cloud: boolean;
    storeNow?: () => number;
    renew?: (provider: string) => Promise<boolean | null>;
    /** The ADE account signed in on this computer; null until the boot's sign-in lands. */
    account?: { id: string | null };
    /** The ADE Cloud answer (the network); ready when left out. */
    cloudAccess?: () => Promise<"ready" | "unreadable">;
  }) {
    const account = opts.account ?? { id: USER };
    const home = path.join(root, name, "home");
    const adeDir = path.join(root, name, "ade");
    fs.mkdirSync(home, { recursive: true });
    fs.mkdirSync(adeDir, { recursive: true });
    const vault = createAccountVaultStore({
      adeDir,
      relay: opts.relay.relayFor(opts.device, opts.machineKey),
      getAccountUserId: () => account.id,
      getDeviceId: () => opts.device,
      ...(opts.storeNow ? { now: opts.storeNow } : {}),
    });
    await vault.sync();
    const renewCalls: string[] = [];
    /** Codex accounts besides the base login, as Settings › Providers › Accounts keeps them. */
    let codexHomes: Array<{ id: string; configHome: string }> = [];
    const addCodexHome = () => {
      const id = `extra-${codexHomes.length + 1}`;
      codexHomes.push({ id, configHome: path.join(home, id) });
      return codexHomes.at(-1)!;
    };
    const sync = createProviderLoginSync({
      adeDir,
      staticOff: null,
      vault: () => vault,
      settings: () => ({ get: () => undefined }),
      accountUserId: () => account.id,
      machine: () => ({ machineKey: opts.machineKey, deviceId: opts.device, label: name, platform: "linux" }),
      cloudAccess: opts.cloudAccess ?? (async () => "ready"),
      cloudComputer: opts.cloud,
      logger: { info: () => {}, warn: () => {} },
      env: { HOME: home },
      homeDir: home,
      platform: "linux",
      renewer: {
        aheadMs: { codex: 24 * HOUR },
        renew: async (provider) => {
          renewCalls.push(provider);
          return await (opts.renew ?? (async () => true))(provider);
        },
      },
      cloudComputerExists: async () => true,
      rotatingVault: () => createHeadlessAccountVaultBridge(() => vault),
      codexAccounts: {
        list: () => codexHomes,
        create: addCodexHome,
        remove: (id) => { codexHomes = codexHomes.filter((account) => account.id !== id); },
      },
    });
    const codexPath = path.join(home, ".codex", "auth.json");
    const writeCodex = (data: string, file = codexPath) => {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, data);
      // Settled: older than the 2 s a file needs before capture reads it.
      const seconds = (Date.now() - 10_000) / 1000;
      fs.utimesSync(file, seconds, seconds);
    };
    const codexExtras = () => codexHomes.map(({ configHome }) => path.join(configHome, "auth.json"));
    return { name, home, adeDir, vault, sync, renewCalls, codexPath, writeCodex, addCodexHome, codexExtras };
  }

  const keyOf = (rows: Map<string, Row>) => [...rows.values()].find((row) => row.key.startsWith("codex/"))!;
  const expiryOf = (row: Row) => (JSON.parse(row.value!) as { expiresAt: number }).expiresAt;

  // Turning an account off on one computer must never cost the others their
  // sign-in: that computer may hold the only refresh token that still works,
  // and the next account signed in there must not take the shared copy's place.
  it("signs out only the computer an account was turned off on, after its newest login is in the account", async () => {
    const relay = makeRelay();
    const a = await makeComputer("a", { relay, device: "device-a", machineKey: "machine-a", cloud: false });
    const b = await makeComputer("b", { relay, device: "device-b", machineKey: "machine-b", cloud: false });
    const both = async (passes: number) => {
      for (let pass = 0; pass < passes; pass += 1) {
        for (const computer of [a, b]) {
          await computer.vault.sync();
          await computer.sync.pass();
          await computer.vault.sync();
        }
      }
    };
    await both(1);
    a.writeCodex(codexLogin("first", Date.now() + 30 * HOUR, "refresh-1"));
    await both(2);
    const shared = keyOf(relay.rows).key;

    // Off from computer b while a is away, and a's CLI renews meanwhile.
    relay.down.add("device-a");
    a.writeCodex(codexLogin("second", Date.now() + 90 * HOUR, "refresh-2"));
    const status = await b.sync.setOnComputer({ provider: "codex", key: shared, on: false, machineKey: "machine-a" });
    expect(status.change?.result).toBe("later_offline");
    relay.down.delete("device-a");
    await both(3);
    const copy = () => [...relay.rows.values()].find((row) => row.key === shared)!;
    expect(fs.existsSync(a.codexPath)).toBe(false);
    expect(copy().value).toContain("refresh-2");
    expect(copy().refreshOwner).not.toBe("device-a");
    expect(fs.existsSync(b.codexPath)).toBe(true);

    a.writeCodex(codexLogin("other", Date.now() + 90 * HOUR, "refresh-other", "other@example.test"));
    await both(2);
    expect(fs.readFileSync(a.codexPath, "utf8")).toContain("refresh-other");
    expect(copy().value).toContain("refresh-2");
  });

  // The same for a second Codex account, which has a home of its own. And a
  // copy that came with a DAEX account leaves with it: the next DAEX account
  // signed in on that computer must never get it as its own.
  it("never writes another account over a second Codex login that other computers use, and takes its copies away at sign-out", async () => {
    const relay = makeRelay();
    const a = await makeComputer("a", { relay, device: "device-a", machineKey: "machine-a", cloud: false });
    const b = await makeComputer("b", { relay, device: "device-b", machineKey: "machine-b", cloud: false });
    const both = async (passes: number) => {
      for (let pass = 0; pass < passes; pass += 1) {
        for (const computer of [a, b]) {
          await computer.vault.sync();
          await computer.sync.pass();
          await computer.vault.sync();
        }
      }
    };
    a.writeCodex(codexLogin("base", Date.now() + 90 * HOUR, "refresh-base", "base@example.test"));
    await both(2);
    const extra = path.join(a.addCodexHome().configHome, "auth.json");
    a.writeCodex(codexLogin("second", Date.now() + 90 * HOUR, "refresh-second", "second@example.test"), extra);
    await both(2);
    const copy = () => [...relay.rows.values()].find((row) => row.value?.includes("refresh-second"));
    const onB = () => b.codexExtras().filter((file) => fs.existsSync(file));
    expect(copy()).toBeTruthy();
    expect(onB()).toHaveLength(1);

    await a.sync.setOnComputer({ provider: "codex", key: copy()!.key, on: false });
    expect(fs.existsSync(extra)).toBe(false);
    a.writeCodex(codexLogin("third", Date.now() + 90 * HOUR, "refresh-third", "third@example.test"), extra);
    await both(2);
    expect([...relay.rows.values()].some((row) => row.value?.includes("refresh-third"))).toBe(true);
    expect(copy()).toBeTruthy();

    const copies = onB();
    expect(copies.length).toBeGreaterThan(0);
    b.sync.forgetAccount();
    await vi.waitFor(() => expect(copies.filter((file) => fs.existsSync(file))).toEqual([]));
  });

  it("keeps the account a computer has when the one it should switch to can't sign in there", async () => {
    const relay = makeRelay();
    const signInToCursor = (home: string, email: string, expiresInMs: number) => {
      const file = path.join(home, ".cursor", "sdk", "auth.json");
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, JSON.stringify({ apiKey: `key-${email}`, apiKeyExpiresAtMs: Date.now() + expiresInMs, email }));
      const seconds = (Date.now() - 10_000) / 1000;
      fs.utimesSync(file, seconds, seconds);
      return file;
    };
    const a = await makeComputer("a", { relay, device: "device-a", machineKey: "machine-a", cloud: false });
    const b = await makeComputer("b", { relay, device: "device-b", machineKey: "machine-b", cloud: false });
    const onA = signInToCursor(a.home, "works@example.test", 240 * HOUR);
    signInToCursor(b.home, "ended@example.test", -HOUR);
    for (const computer of [a, b, a]) {
      await computer.sync.pass();
      await computer.vault.sync();
    }
    const ended = [...relay.rows.values()].find((row) => row.value?.includes("ended@example.test"))!.key;
    const status = await a.sync.setOnComputer({ provider: "cursor", key: ended, on: true, replace: true });
    expect(status.change?.result).toBe("sign_in_there");
    expect(fs.readFileSync(onA, "utf8")).toContain("works@example.test");
  });

  it("lets only the owner renew and push, and keeps a non-owner's newer-looking copy off the owner's", async () => {
    const relay = makeRelay();
    let renewed!: () => void;
    const renewDone = new Promise<void>((resolve) => { renewed = resolve; });
    const ownerExpiry = Date.now() + 23 * HOUR;
    // A second install with the same machine key and another device id: it synced once
    // (an empty account), then went offline. Its clock runs a minute behind while it is away.
    let otherClockBehindMs = 60_000;
    const other = await makeComputer("other", { relay, device: "device-other", machineKey: "machine-owner", cloud: false, storeNow: () => Date.now() - otherClockBehindMs });
    relay.down.add("device-other");

    // The owner: its Codex login expires inside the 24 h Codex renews ahead.
    const owner = await makeComputer("owner", {
      relay,
      device: "device-owner",
      machineKey: "machine-owner",
      cloud: false,
      renew: async () => {
        owner.writeCodex(codexLogin("renewed", Date.now() + 240 * HOUR, "refresh-1"));
        renewed();
        return true;
      },
    });
    owner.writeCodex(codexLogin("first", ownerExpiry, "refresh-1"));
    await owner.sync.pass();
    await owner.vault.sync();
    expect(keyOf(relay.rows).refreshOwner).toBe("device-owner");

    // A cloud computer takes the copy, due for renewal, access-only.
    const cloud = await makeComputer("cloud", { relay, device: "device-cloud", machineKey: "machine-cloud", cloud: true });
    await cloud.sync.pass();
    const accessOnly = () => (JSON.parse(fs.readFileSync(cloud.codexPath, "utf8")) as { tokens: { refresh_token: string } }).tokens.refresh_token;
    expect(accessOnly()).toBe("");

    // Offline, the other install captures its own copy of the same family, which looks newer
    // (a later expiry, a newer file). The write waits in its queue.
    other.writeCodex(codexLogin("other", ownerExpiry + 30 * 60_000, "refresh-1"));
    await other.sync.pass();

    // The owner plans its renewal (its write is taken), renews ahead, and pushes the renewed copy.
    await owner.sync.pass();
    await renewDone;
    await owner.sync.pass();
    await owner.vault.sync();
    const afterRenewal = keyOf(relay.rows);
    expect(owner.renewCalls).toEqual(["codex"]);
    expect(afterRenewal.writerDeviceId).toBe("device-owner");
    expect(afterRenewal.refreshOwner).toBe("device-owner");
    expect(expiryOf(afterRenewal)).toBeGreaterThan(ownerExpiry + 200 * HOUR);
    // Neither the queued install nor the cloud computer renewed the copy that was due.
    expect(other.renewCalls).toEqual([]);
    expect(cloud.renewCalls).toEqual([]);

    // The other install comes back: its queued write is older and loses. Its clock is right again,
    // and its CLI renews by itself to a later expiry than the owner's; that copy still never goes
    // over the owner's.
    relay.down.delete("device-other");
    await other.vault.sync();
    expect(keyOf(relay.rows)).toEqual(afterRenewal);
    otherClockBehindMs = 0;
    other.writeCodex(codexLogin("other-later", Date.now() + 300 * HOUR, "refresh-1"));
    await other.sync.pass();
    await other.vault.sync();
    expect(keyOf(relay.rows)).toEqual(afterRenewal);
    expect(other.renewCalls).toEqual([]);

    // The cloud computer takes the renewed copy, still access-only, and never names itself owner.
    await cloud.vault.sync();
    await cloud.sync.pass();
    await cloud.vault.sync();
    expect(accessOnly()).toBe("");
    expect(cloud.renewCalls).toEqual([]);
    expect([...relay.rows.values()].filter((row) => row.writerDeviceId === "device-cloud" || row.refreshOwner === "device-cloud")).toEqual([]);
    expect(keyOf(relay.rows)).toEqual(afterRenewal);
  });

  // OpenCode keeps its sign-in as a row of a SQLite store, not a file. The
  // OpenCode server that apply writes through is the process boundary; this
  // stand-in writes the same row into a real store, as `credential.create` does.
  it("carries OpenCode's opencode.ai row only: access-only down to ADE Cloud and to a computer with none, never over a local one", async () => {
    const { loadNodeSqlite } = await import("../projects/readOnlySqlite");
    const { setOpenCodeCredentialWriter } = await import("./providerLoginApply");
    const { DatabaseSync } = loadNodeSqlite();
    const storeOf = (home: string) => path.join(home, ".daex", "opencode-runtime", "xdg-v1", "data", "opencode", "opencode.db");
    const openStore = (dbPath: string) => {
      fs.mkdirSync(path.dirname(dbPath), { recursive: true });
      const db = new DatabaseSync(dbPath);
      db.exec("CREATE TABLE IF NOT EXISTS credential (id text PRIMARY KEY, integration_id text, label text NOT NULL, value text NOT NULL, connector_id text, method_id text, active integer, time_created integer NOT NULL, time_updated integer NOT NULL)");
      return db;
    };
    const putRow = (dbPath: string, id: string, integration: string, value: Record<string, unknown>, active: boolean) => {
      const db = openStore(dbPath);
      const at = Date.now() - 10_000;
      if (active) db.prepare("UPDATE credential SET active = NULL WHERE integration_id = ?").run(integration);
      db.prepare("INSERT OR REPLACE INTO credential (id, integration_id, label, value, active, time_created, time_updated) VALUES (?, ?, 'Personal', ?, ?, ?, ?)")
        .run(id, integration, JSON.stringify(value), active ? 1 : null, at, at);
      db.close();
    };
    const rowsOf = (dbPath: string) => {
      if (!fs.existsSync(dbPath)) return [];
      const db = openStore(dbPath);
      const rows = (db.prepare("SELECT id, integration_id AS integration, value, active FROM credential ORDER BY id").all() as Array<{ id: string; integration: string; value: string; active: number | null }>)
        .map((row) => ({ id: row.id, integration: row.integration, active: row.active === 1, value: JSON.parse(row.value) as Record<string, unknown> }));
      db.close();
      return rows;
    };
    let busy = false;
    setOpenCodeCredentialWriter({
      put: async (dbPath, row) => (putRow(dbPath, row.id, "opencode", row.value, true), "ok"),
      remove: async (dbPath, id) => {
        if (busy) throw Object.assign(new Error("busy"), { code: "EBUSY" });
        const db = openStore(dbPath);
        db.prepare("DELETE FROM credential WHERE id = ?").run(id);
        db.close();
      },
    });
    try {
      const relay = makeRelay();
      const opencodeLogin = (refresh: string, access: string) => ({
        type: "oauth", methodID: "device", refresh, access, expires: Date.now() + 240 * HOUR,
        metadata: { server: "https://opencode.ai/console", accountID: "acc_1", email: "a@example.test" },
      });
      const owner = await makeComputer("owner", { relay, device: "device-owner", machineKey: "machine-owner", cloud: false });
      putRow(storeOf(owner.home), "cred_owner", "opencode", opencodeLogin("refresh-owner", "access-owner"), true);
      // An Anthropic login OpenCode holds: Claude's own login, never carried.
      putRow(storeOf(owner.home), "cred_anthropic", "anthropic", { type: "oauth", methodID: "oauth", refresh: "refresh-anthropic", access: "access-anthropic", expires: Date.now() + HOUR }, false);
      await owner.sync.pass();
      await owner.vault.sync();
      const carried = [...relay.rows.values()].filter((row) => row.kind === "provider_login" && !row.deleted);
      expect(carried.map((row) => row.key.split("/")[0])).toEqual(["opencode"]);
      expect(carried[0]!.refreshOwner).toBe("device-owner");
      expect(carried[0]!.value).not.toContain("anthropic");

      const cloud = await makeComputer("cloud", { relay, device: "device-cloud", machineKey: "machine-cloud", cloud: true });
      const desk = await makeComputer("desk", { relay, device: "device-desk", machineKey: "machine-desk", cloud: false });
      const ownDesk = await makeComputer("own-desk", { relay, device: "device-own-desk", machineKey: "machine-own-desk", cloud: false });
      putRow(storeOf(ownDesk.home), "cred_own_desk", "opencode", opencodeLogin("refresh-own-desk", "access-own-desk"), true);
      const ownDeskBefore = rowsOf(storeOf(ownDesk.home));
      for (const computer of [cloud, desk, ownDesk]) {
        await computer.sync.pass();
        await computer.vault.sync();
      }

      // The cloud computer and the computer with no OpenCode sign-in: the owner's row, in use, with no refresh token.
      for (const computer of [cloud, desk]) {
        expect(rowsOf(storeOf(computer.home))).toEqual([{
          id: expect.stringMatching(/^cred_ade[0-9a-f]{20}$/),
          integration: "opencode",
          active: true,
          value: { ...opencodeLogin("", "access-owner"), expires: expect.any(Number) },
        }]);
      }
      // The computer signed in to OpenCode on its own keeps its own row only.
      expect(rowsOf(storeOf(ownDesk.home))).toEqual(ownDeskBefore);
      // Nobody but the owner wrote or owns the owner's sign-in; the copies were not captured back.
      expect([...relay.rows.values()].filter((row) => row.key === carried[0]!.key)).toEqual([expect.objectContaining({ writerDeviceId: "device-owner", refreshOwner: "device-owner" })]);
      expect([...relay.rows.values()].filter((row) => row.kind === "provider_login" && !row.deleted && row.writerDeviceId === "device-cloud")).toEqual([]);
      expect([...relay.rows.values()].filter((row) => row.kind === "provider_login" && !row.deleted && row.writerDeviceId === "device-desk")).toEqual([]);

      // ADE sign-out with OpenCode's store busy: the copy is not forgotten, and the next pass removes it.
      const [deskCopy] = rowsOf(storeOf(desk.home));
      busy = true;
      desk.sync.forgetAccount();
      const appliedPath = path.join(desk.adeDir, "provider-logins", "applied.json");
      await vi.waitFor(() => expect(JSON.parse(fs.readFileSync(appliedPath, "utf8"))).toMatchObject({ accountUserId: null, applied: { opencode: expect.anything() } }));
      busy = false;
      await desk.sync.pass();
      const after = rowsOf(storeOf(desk.home));
      expect(after.map((row) => row.id)).not.toContain(deskCopy!.id);
      expect(after).toHaveLength(1);
    } finally {
      setOpenCodeCredentialWriter(null);
    }
  });

  // A copy that has expired and that the computer getting it can't renew
  // would only make the provider look signed in there: it is never written,
  // and a cloud computer's status says "expired". A cloud computer that can
  // take a renewing copy's renewal over (Codex, step 3b) still gets it.
  it.each([
    { name: "a live Codex copy to a computer with none", provider: "codex", expiresInMs: 240 * HOUR, cloud: false, written: true, state: null },
    { name: "an expired Codex copy to a computer with none", provider: "codex", expiresInMs: -HOUR, cloud: false, written: false, state: null },
    { name: "an expired Cursor key to a computer with none", provider: "cursor", expiresInMs: -HOUR, cloud: false, written: false, state: null },
    { name: "an expired Codex copy to a cloud computer, which can take its renewal over", provider: "codex", expiresInMs: -HOUR, cloud: true, written: true, state: "applied" },
    { name: "an expired Cursor key to a cloud computer", provider: "cursor", expiresInMs: -HOUR, cloud: true, written: false, state: "expired" },
  ] as const)("writes $name: $written", async ({ provider, expiresInMs, cloud, written, state }) => {
    const relay = makeRelay();
    const owner = await makeComputer("owner", { relay, device: "device-owner", machineKey: "machine-owner", cloud: false });
    const expiresAt = Date.now() + expiresInMs;
    const cursorPath = (home: string) => path.join(home, ".cursor", "sdk", "auth.json");
    if (provider === "codex") {
      owner.writeCodex(codexLogin("first", expiresAt, "refresh-1"));
    } else {
      const file = cursorPath(owner.home);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, JSON.stringify({ apiKey: "key-1", apiKeyExpiresAtMs: expiresAt, email: "a@example.test" }));
      const seconds = (Date.now() - 10_000) / 1000;
      fs.utimesSync(file, seconds, seconds);
    }
    await owner.sync.pass();
    await owner.vault.sync();
    expect([...relay.rows.values()].some((row) => row.key.startsWith(`${provider}/`))).toBe(true);

    const other = await makeComputer("other", { relay, device: "device-other", machineKey: "machine-other", cloud });
    await other.sync.pass();
    expect(fs.existsSync(provider === "codex" ? other.codexPath : cursorPath(other.home))).toBe(written);
    if (state) {
      const applied = (await other.sync.status(provider)).applied ?? [];
      expect(applied.find((entry) => entry.place === provider)?.state).toBe(state);
    }
  });

  it("gives one renewal for passes that run at the same moment on the owner", async () => {
    const relay = makeRelay();
    let release!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    let started!: () => void;
    const renewStarted = new Promise<void>((resolve) => { started = resolve; });
    const owner = await makeComputer("owner", {
      relay,
      device: "device-owner",
      machineKey: "machine-owner",
      cloud: false,
      renew: async () => {
        started();
        await held;
        owner.writeCodex(codexLogin("renewed", Date.now() + 240 * HOUR, "refresh-1"));
        return true;
      },
    });
    owner.writeCodex(codexLogin("first", Date.now() + 23 * HOUR, "refresh-1"));
    await owner.sync.pass();
    await owner.vault.sync();
    await Promise.all([owner.sync.pass(), owner.sync.pass(), owner.sync.captureNow()]);
    await renewStarted;
    // More passes while the renewal runs plan the same sign-in again.
    await Promise.all([owner.sync.pass(), owner.sync.pass()]);
    release();
    await owner.sync.pass();
    await Promise.all([owner.sync.pass(), owner.sync.pass()]);
    expect(owner.renewCalls).toEqual(["codex"]);
  });

  // ── step 3b: the takeover and the write-back ──────────────────────────

  type Computer = Awaited<ReturnType<typeof makeComputer>>;
  const FAKE = { toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] as const };

  /**
   * The real disk reads the code under test has in flight. Capture reads the
   * login files with `fs.promises.stat` and `readFile`; those are the only
   * async disk calls on this path, so they are counted here (the file system
   * is a process boundary).
   */
  let readsInFlight = 0;
  let readsIdle: Array<() => void> = [];
  function countDiskReads(): void {
    for (const name of ["stat", "readFile"] as const) {
      const real = fs.promises[name].bind(fs.promises) as (...args: unknown[]) => Promise<unknown>;
      vi.spyOn(fs.promises, name).mockImplementation((async (...args: unknown[]) => {
        readsInFlight += 1;
        try {
          return await real(...args);
        } finally {
          readsInFlight -= 1;
          if (readsInFlight === 0) for (const wake of readsIdle.splice(0)) wake();
        }
      }) as never);
    }
  }

  /**
   * One step of fake time, once no disk read is in flight. A step taken while
   * a read waits on the disk would move the fake clock by an amount that
   * depends on how slow the disk is. Reads that took 1 ms were enough for the
   * gate's 45 s budget to run out in fake time while capture waited on them.
   */
  async function step(ms: number): Promise<void> {
    do {
      await new Promise((resolve) => setImmediate(resolve));
      if (readsInFlight > 0) await new Promise<void>((resolve) => { readsIdle.push(resolve); });
      // The code that awaited the read runs now, and may start the next one.
      await new Promise((resolve) => setImmediate(resolve));
    } while (readsInFlight > 0);
    await vi.advanceTimersByTimeAsync(ms);
  }

  async function elapse(ms: number): Promise<void> {
    const until = Date.now() + ms;
    while (Date.now() < until) await step(Math.min(100, until - Date.now()));
  }

  /** Run fake time until `done()` holds (an event the test watches for, not a sleep). */
  async function until(done: () => boolean): Promise<void> {
    const limit = Date.now() + 10 * 60_000;
    while (!done()) {
      if (Date.now() > limit) throw new Error("did not happen in 10 fake minutes");
      await step(100);
    }
  }

  /** Run fake time until the promise settles; `at` is the fake time it settled. */
  async function drive<T>(promise: Promise<T>): Promise<{ value: T; at: number }> {
    const box: { done?: { value: T; at: number }; failure?: unknown } = {};
    promise.then((value) => { box.done = { value, at: Date.now() }; }, (error) => { box.failure = error ?? new Error("rejected"); });
    const limit = Date.now() + 10 * 60_000;
    while (!box.done && !box.failure) {
      if (Date.now() > limit) throw new Error("did not settle in 10 fake minutes");
      await step(100);
    }
    if (box.failure) throw box.failure;
    return box.done!;
  }

  /** The origin made a Codex sign-in that expires in 10 minutes, and goes off. Fake time, a day ahead of the real clock. */
  async function originGoesOff() {
    vi.useFakeTimers({ toFake: [...FAKE.toFake] });
    vi.setSystemTime(Date.now() + 24 * HOUR);
    const relay = makeRelay();
    const origin = await makeComputer("origin", { relay, device: "device-origin", machineKey: "machine-origin", cloud: false });
    const expiresAt = Date.now() + 10 * 60_000;
    origin.writeCodex(codexLogin("first", expiresAt, "refresh-0"));
    await origin.sync.pass();
    await origin.vault.sync();
    relay.down.add("device-origin");
    return { relay, origin, expiresAt };
  }

  async function cloudComputer(
    name: string,
    relay: ReturnType<typeof makeRelay>,
    renew?: (self: Computer) => Promise<boolean | null>,
    boot?: Pick<Parameters<typeof makeComputer>[1], "account" | "cloudAccess">,
  ): Promise<Computer> {
    let self!: Computer;
    self = await makeComputer(name, {
      relay,
      ...boot,
      device: `device-${name}`,
      machineKey: `machine-${name}`,
      cloud: true,
      renew: async () => await (renew ?? (async (me: Computer) => {
        me.writeCodex(codexLogin(`renewed-${name}`, Date.now() + 240 * HOUR, `refresh-${name}`));
        return true;
      }))(self),
    });
    return self;
  }

  function startComputer(computer: Computer): void {
    computer.sync.start();
    started.push(computer);
  }

  const refreshIn = (file: string) => (JSON.parse(fs.readFileSync(file, "utf8")) as { tokens: { refresh_token: string } }).tokens.refresh_token;

  /** A cloud computer that took the Codex renewal over two minutes after expiry, renewed it and pushed it. */
  async function takenOver() {
    const world = await originGoesOff();
    const cloud = await cloudComputer("cloud", world.relay);
    startComputer(cloud);
    await elapse(world.expiresAt + 2 * 60_000 - Date.now());
    const turn = await drive(providerLoginGate("codex")!);
    expect(turn.value).toEqual({ result: "ok", renewedHere: true });
    await cloud.vault.sync();
    expect(keyOf(world.relay.rows).refreshOwner).toBe("device-cloud");
    return { ...world, cloud };
  }

  it.each([
    ["its account signs in", "signed_out"],
    ["the ADE Cloud answer can be read again", "unreadable"],
  ] as const)("holds a turn on a cloud computer that just started until %s, then applies the sign-in first", async (_, start) => {
    const { relay } = await originGoesOff();
    // The boot: the sync is not installed yet, and the account's sign-in has
    // not landed, or the network is not up after a wake.
    holdProviderLoginGate();
    const account = { id: start === "signed_out" ? null : USER };
    const network = { down: start === "unreadable" };
    const cloud = await cloudComputer("cloud", relay, undefined, {
      account,
      cloudAccess: async () => (network.down ? "unreadable" : "ready"),
    });
    const settled: string[] = [];
    const beforeInstall = providerLoginGate("codex");
    expect(beforeInstall).not.toBeNull();
    void beforeInstall!.then(() => settled.push("before install"));
    await elapse(1_000);
    startComputer(cloud);
    const afterInstall = providerLoginGate("codex")!;
    void afterInstall.then(() => settled.push("after install"));
    await elapse(3_000);
    expect(settled).toEqual([]);
    expect(fs.existsSync(cloud.codexPath)).toBe(false);

    if (start === "signed_out") {
      // The account signs in (the brain's `onSignedIn` asks the ADE Cloud answer again).
      account.id = USER;
      void cloud.sync.refreshAccess();
    } else {
      // The network is back: the waiting turn asks again itself, well before the 60 s re-check.
      network.down = false;
    }
    const done = await drive(Promise.all([beforeInstall!, afterInstall]));
    expect(done.value).toMatchObject([{ result: "ok" }, { result: "ok" }]);
    // The origin's sign-in is written before the turn goes (access-only: the origin renews it).
    const access = (JSON.parse(fs.readFileSync(cloud.codexPath, "utf8")) as { tokens: { access_token: string } }).tokens.access_token;
    expect(JSON.parse(Buffer.from(access.split(".")[1]!, "base64url").toString())).toMatchObject({ n: "first" });
  });

  it("takes the renewal over on a cloud computer only past expiry + 60 s, armed by a turn that came too early, and never holds a turn past 45 s", async () => {
    const { relay, expiresAt } = await originGoesOff();
    let release!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    const cloud = await cloudComputer("cloud", relay, async (me) => {
      await held;
      me.writeCodex(codexLogin("renewed", Date.now() + 240 * HOUR, "refresh-cloud"));
      return true;
    });
    startComputer(cloud);
    await elapse(expiresAt + 20_000 - Date.now());

    // 20 s past expiry the owner may still renew: the turn waits, then goes, and nobody claims.
    const lines: string[] = [];
    const early = await drive(providerLoginGate("codex", { onWait: (line) => lines.push(line) })!);
    expect(early.value).toMatchObject({ result: "owner_off", ownerLabel: "origin" });
    expect(lines).toEqual(["Getting a fresh Codex sign-in from origin…"]);
    await cloud.vault.sync();
    expect(keyOf(relay.rows).refreshOwner).toBe("device-origin");
    expect(cloud.renewCalls).toEqual([]);

    // That turn armed one takeover at expiry + 60 s: it claims then with no new turn, waits the settle,
    // takes the full copy and renews. The renewal hangs.
    await elapse(expiresAt + 59_000 - Date.now());
    await cloud.vault.sync();
    expect(keyOf(relay.rows).refreshOwner).toBe("device-origin");
    await until(() => keyOf(relay.rows).refreshOwner === "device-cloud");
    expect(Date.now()).toBeLessThan(expiresAt + 65_000);
    await until(() => cloud.renewCalls.length > 0);
    expect(cloud.renewCalls).toEqual(["codex"]);

    // Two minutes past expiry a turn joins the running takeover: it still goes at 45 s.
    await elapse(expiresAt + 2 * 60_000 - Date.now());
    const turnStarted = Date.now();
    const late = await drive(providerLoginGate("codex")!);
    expect(late.value).toMatchObject({ result: "owner_off" });
    expect(late.at - turnStarted).toBeLessThanOrEqual(45_000);
    expect(cloud.renewCalls).toEqual(["codex"]);
    expect(keyOf(relay.rows).refreshOwner).toBe("device-cloud");
    expect(refreshIn(cloud.codexPath)).not.toBe("");

    // The renewal ends after the turn: capture pushes it into the origin's key, this computer the owner.
    release();
    await elapse(5_000);
    await cloud.vault.sync();
    const row = keyOf(relay.rows);
    const payload = JSON.parse(row.value!) as { origin: { deviceId: string }; renewedBy: { label: string; cloud?: boolean }; expiresAt: number };
    expect(row.writerDeviceId).toBe("device-cloud");
    expect(payload.origin.deviceId).toBe("device-origin");
    expect(payload.renewedBy).toMatchObject({ label: "cloud", cloud: true });
    expect(payload.expiresAt).toBeGreaterThan(Date.now() + 200 * HOUR);
    expect(cloud.renewCalls).toEqual(["codex"]);
  });

  it("lets only the claim that stands renew when two cloud computers claim at once", async () => {
    const { relay, expiresAt } = await originGoesOff();
    const cloudA = await cloudComputer("cloudA", relay);
    const cloudB = await cloudComputer("cloudB", relay);
    await elapse(expiresAt + 2 * 60_000 - Date.now());
    // B's reads lag until it claims: it does not see A's claim and claims too. The later write stands.
    relay.freeze("device-cloudB");
    startComputer(cloudA);
    await step(100);
    const turnA = providerLoginGate("codex")!;
    await until(() => keyOf(relay.rows).refreshOwner === "device-cloudA");
    startComputer(cloudB);
    await step(100);
    const turnB = providerLoginGate("codex")!;
    await until(() => keyOf(relay.rows).refreshOwner === "device-cloudB");
    relay.thaw("device-cloudB");
    const both = await drive(Promise.all([turnA, turnB]));
    expect(both.value).toEqual([{ result: "ok" }, { result: "ok", renewedHere: true }]);
    expect([...cloudA.renewCalls, ...cloudB.renewCalls]).toEqual(["codex"]);
    expect(cloudB.renewCalls).toEqual(["codex"]);
    await cloudB.vault.sync();
    expect(keyOf(relay.rows).refreshOwner).toBe("device-cloudB");
    // The claimant that lost keeps an access-only copy (the winner's renewed one).
    expect(refreshIn(cloudA.codexPath)).toBe("");
  });

  it("writes the newer copy back on the origin after a takeover of any length, never echoes it, and claims the renewal back after the grace", async () => {
    const { relay, origin, cloud } = await takenOver();
    // The cloud computer renews 20 more times (each a new family): past the lineage's 16, the item still names the origin's family.
    for (let renewal = 0; renewal < 20; renewal += 1) {
      await elapse(3_000);
      cloud.writeCodex(codexLogin(`renewed-${renewal}`, Date.now() + (241 + renewal) * HOUR, `refresh-cloud-${renewal}`));
      await cloud.sync.pass();
      await cloud.vault.sync();
    }
    expect((JSON.parse(keyOf(relay.rows).value!) as { lineage: string[] }).lineage).toHaveLength(16);
    const modeBefore = fs.statSync(origin.codexPath).mode & 0o777;
    // A second install with the origin's machine key (another device id) never writes it.
    const twin = await makeComputer("twin", { relay, device: "device-twin", machineKey: "machine-origin", cloud: false });
    twin.writeCodex(fs.readFileSync(origin.codexPath, "utf8"));
    const twinBefore = fs.readFileSync(twin.codexPath, "utf8");
    await twin.vault.sync();
    await twin.sync.pass();
    expect(fs.readFileSync(twin.codexPath, "utf8")).toBe(twinBefore);

    // The origin wakes: the account holds a newer copy of its own sign-in; the file here is unchanged since capture.
    relay.down.delete("device-origin");
    await origin.vault.sync();
    await origin.sync.pass();
    const accountCopy = (JSON.parse(keyOf(relay.rows).value!) as { files: Array<{ data: string }> }).files[0]!.data;
    expect(fs.readFileSync(origin.codexPath, "utf8")).toBe(accountCopy);
    expect(fs.statSync(origin.codexPath).mode & 0o777).toBe(modeBefore);
    const local = (await origin.sync.status("codex")).providers.find((entry) => entry.provider === "codex")!.local;
    expect(local).toMatchObject({ state: "written_back", writtenBack: { renewedBy: "cloud" } });

    // No echo: later passes read the written copy back and push nothing.
    await elapse(3_000);
    await origin.sync.pass();
    await origin.sync.pass();
    await origin.vault.sync();
    expect(keyOf(relay.rows).writerDeviceId).toBe("device-cloud");

    // The cloud computer goes quiet. Ten minutes past the copy's expiry, the origin claims the renewal back,
    // and the takeover's mark leaves the item.
    cloud.sync.stop();
    relay.down.add("device-cloud");
    const expiry = (JSON.parse(keyOf(relay.rows).value!) as { expiresAt: number }).expiresAt;
    vi.setSystemTime(expiry + 11 * 60_000);
    await origin.sync.pass();
    await elapse(1_000);
    await origin.vault.sync();
    expect(keyOf(relay.rows).refreshOwner).toBe("device-origin");
    expect(JSON.parse(keyOf(relay.rows).value!)).not.toHaveProperty("takenFrom");

    // The cloud computer hears it: its copy is access-only again.
    relay.down.delete("device-cloud");
    await cloud.vault.sync();
    await cloud.sync.pass();
    expect(refreshIn(cloud.codexPath)).toBe("");
  });

  it("never brings back a sign-in the person signed out of on the origin during a takeover", async () => {
    const { relay, origin, cloud } = await takenOver();
    // A file that stays unreadable (the CLI half way through a rewrite) is not a sign-out: the sign-in stays.
    origin.writeCodex("{\"tokens\": {");
    relay.down.delete("device-origin");
    await origin.vault.sync();
    await origin.sync.pass();
    await elapse(61_000);
    await origin.sync.pass();
    await elapse(61_000);
    await origin.sync.pass();
    await origin.vault.sync();
    expect(keyOf(relay.rows).deleted).toBeFalsy();
    // The person signs out on the origin: the file goes. Two passes 60 s apart remove the sign-in from the account.
    fs.rmSync(origin.codexPath);
    await origin.vault.sync();
    await origin.sync.pass();
    await elapse(61_000);
    await origin.sync.pass();
    await origin.vault.sync();
    expect(keyOf(relay.rows).deleted).toBe(true);

    // The cloud computer's CLI renews its full copy again: it is never pushed back, and the copy leaves.
    cloud.writeCodex(codexLogin("renewed-again", Date.now() + 300 * HOUR, "refresh-again"));
    await cloud.vault.sync();
    await cloud.sync.pass();
    await cloud.vault.sync();
    expect(keyOf(relay.rows).deleted).toBe(true);
    expect(fs.existsSync(cloud.codexPath)).toBe(false);

    // A cloud write that crossed the removal lands after it: the origin removes it again, and writes nothing.
    await elapse(2_000);
    const row = keyOf(relay.rows);
    relay.rows.set(`${row.scope}|${row.kind}|${row.key}`, { ...row, value: JSON.stringify({ v: 1, provider: "codex", slot: "base", class: "renewing", origin: { machineKey: "machine-origin", deviceId: "device-origin", label: "origin", platform: "linux" }, account: null, capturedAt: 1, renewedAt: 2, renewedBy: { machineKey: "machine-cloud", label: "cloud", cloud: true }, expiresAt: Date.now() + 300 * HOUR, familyHash: "0123456789abcdef", contentHash: "fedcba9876543210", files: [] }), deleted: false, updatedAt: new Date().toISOString(), writerDeviceId: "device-cloud", refreshOwner: "device-cloud" });
    await origin.vault.sync();
    await origin.sync.pass();
    await origin.vault.sync();
    expect(keyOf(relay.rows).deleted).toBe(true);
    expect(fs.existsSync(origin.codexPath)).toBe(false);
  });
});
