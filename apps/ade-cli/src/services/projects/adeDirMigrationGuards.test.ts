import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { forgetResolvedAdeDirs } from "../../../../desktop/src/shared/adeDirNames";
import { claudeKeychainServiceName } from "../../../../desktop/src/main/services/ai/providerCredentialSources";
import { createTestDirectoryLink } from "../../test/symlinks";

// The `.ade` -> `.daex` home move changes every DAEX Claude account's folder
// path, and on macOS Claude Code names its Keychain login after that path. A
// login not carried to the new name signs the account out. The Keychain is a
// process boundary: `/usr/bin/security` is faked here with an in-memory store.

const keychain = new Map<string, string>();
const securityCalls: Array<{ command: string; args: string[] }> = [];
const written: string[] = [];
/** Services whose every Keychain call fails (a locked or hung Keychain). */
const failing = new Set<string>();
/** Optional hook to simulate a write that lands corrupted/truncated. */
let corruptWrittenService: string | null = null;
/** Optional hook invoked right before a `find-generic-password` read returns (e.g. concurrent sign-in). */
let onReadService: ((service: string) => void) | null = null;

function formatSecurityGStderr(value: string): string {
  if (value.length === 0) return "password: \n";
  const raw = Buffer.from(value, "utf8");
  const needsHex = raw.some((b) => b < 0x20 || b >= 0x7f || b === 0x22 || b === 0x5c);
  return needsHex ? `password: 0x${raw.toString("hex").toUpperCase()}  "..."\n` : `password: "${value}"\n`;
}

function fakeKeychainCall(command: string, args: string[], input?: string): { status: number; stdout: string; stderr: string } {
  securityCalls.push({ command, args });
  if (command === "/usr/bin/osascript") {
    const payload = JSON.parse(String(input ?? "{}")) as { service?: string; account?: string; secretBase64?: string };
    if (!payload.service || !payload.account || typeof payload.secretBase64 !== "string") {
      return { status: 1, stdout: "", stderr: "" };
    }
    if (failing.has(payload.service)) return { status: 5, stdout: "", stderr: "" };
    if (keychain.has(payload.service)) return { status: 5, stdout: "", stderr: "" };
    const decoded = Buffer.from(payload.secretBase64, "base64").toString("utf8");
    keychain.set(
      payload.service,
      corruptWrittenService === payload.service ? decoded.slice(0, 24) : decoded,
    );
    written.push(payload.service);
    return { status: 0, stdout: "", stderr: "" };
  }
  const subcommand = args[0];
  const service = args[args.indexOf("-s") + 1]!;
  if (failing.has(service)) return { status: 36, stdout: "", stderr: "" };
  if (subcommand === "delete-generic-password") {
    const existed = keychain.delete(service);
    return { status: existed ? 0 : 44, stdout: "", stderr: "" };
  }
  onReadService?.(service);
  const value = keychain.get(service);
  if (value === undefined) return { status: 44, stdout: "", stderr: "" };
  if (args.includes("-g")) {
    return { status: 0, stdout: "keychain: \"login.keychain-db\"\n", stderr: formatSecurityGStderr(value) };
  }
  const raw = Buffer.from(value, "utf8");
  const needsHex = raw.some((b) => b < 0x20 || b >= 0x7f);
  return { status: 0, stdout: args.includes("-w") ? `${needsHex ? raw.toString("hex") : value}\n` : "", stderr: "" };
}

vi.mock("node:child_process", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:child_process")>();
  const spawnSync = ((command: string, args: string[], options?: { input?: string }) =>
    command === "/usr/bin/security" || command === "/usr/bin/osascript"
      ? { ...fakeKeychainCall(command, args, options?.input), pid: 0, output: [], signal: null }
      : actual.spawnSync(command, args, options as never)) as typeof actual.spawnSync;
  return { ...actual, default: { ...actual, spawnSync }, spawnSync };
});

const { migrateMachineHomeAtStart, migrateProjectAdeDirAtOpen } = await import("./adeDirMigrationGuards");

let scratch: string;
let home: string;
const realPlatform = process.platform;

const login = (name: string) => JSON.stringify({ claudeAiOauth: { accessToken: `token-${name}` } });
const oldName = (account: string) => claudeKeychainServiceName(path.join(home, ".ade", "provider-homes", "claude", account));
const newName = (account: string) => claudeKeychainServiceName(path.join(home, ".daex", "provider-homes", "claude", account));

/** A home that already moved: `.daex` is the folder, `.ade` links to it. */
function movedHome(accounts: string[]): void {
  for (const account of accounts) {
    const folder = path.join(home, ".daex", "provider-homes", "claude", account);
    fs.mkdirSync(folder, { recursive: true });
    fs.writeFileSync(path.join(folder, ".claude.json"), "{}");
  }
  fs.writeFileSync(path.join(home, ".daex", "projects.json"), JSON.stringify({ projects: [] }));
  createTestDirectoryLink(path.join(home, ".daex"), path.join(home, ".ade"));
}

const start = () => migrateMachineHomeAtStart({ env: {} });

beforeEach(() => {
  scratch = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "daex-keychain-carry-")));
  home = path.join(scratch, "home");
  fs.mkdirSync(home, { recursive: true });
  vi.spyOn(os, "homedir").mockReturnValue(home);
  vi.stubEnv("USER", "tester");
  Object.defineProperty(process, "platform", { value: "darwin" });
  keychain.clear();
  securityCalls.length = 0;
  written.length = 0;
  failing.clear();
  corruptWrittenService = null;
  onReadService = null;
  forgetResolvedAdeDirs();
});

afterEach(() => {
  Object.defineProperty(process, "platform", { value: realPlatform });
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  forgetResolvedAdeDirs();
  fs.rmSync(scratch, { recursive: true, force: true });
});

describe("migrateMachineHomeAtStart: Claude Keychain carry for a home that already moved", () => {
  it("copies each login to its new name once, never over a newer sign-in, then costs no Keychain call", async () => {
    movedHome(["work", "signed-in-again", "never-signed-in"]);
    keychain.set(oldName("work"), login("work"));
    keychain.set(oldName("signed-in-again"), login("old"));
    keychain.set(newName("signed-in-again"), login("new"));

    expect(await start()).toMatchObject({ action: "current", linked: true });

    expect(keychain.get(newName("work"))).toBe(login("work"));
    expect(keychain.get(newName("signed-in-again"))).toBe(login("new"));
    expect(keychain.has(newName("never-signed-in"))).toBe(false);
    // The old items stay for a process started before the move.
    expect(keychain.get(oldName("work"))).toBe(login("work"));

    securityCalls.length = 0;
    await start();
    expect(securityCalls).toEqual([]);
  });

  it("copies a login's overflow items (including UTF-8, ASCII hex text, and replacing an empty destination slot) before the main item", async () => {
    movedHome(["org"]);
    keychain.set(oldName("org"), login("org"));
    keychain.set(`${oldName("org")}-overflow-a`, "sealed-part-café\nline2");
    keychain.set(`${oldName("org")}-overflow-b`, "deadbeef");
    // Simulate a damaged empty destination overflow slot (`security -g` emits `password: \n`).
    keychain.set(`${newName("org")}-overflow-a`, "");

    await start();

    expect(written).toEqual([`${newName("org")}-overflow-a`, `${newName("org")}-overflow-b`, newName("org")]);
    expect(keychain.get(`${newName("org")}-overflow-a`)).toBe("sealed-part-café\nline2");
    expect(keychain.get(`${newName("org")}-overflow-b`)).toBe("deadbeef");
    expect(keychain.get(newName("org"))).toBe(login("org"));
  });

  it("aborts replacing a broken item if a concurrent sign-in updates it before delete", async () => {
    movedHome(["race"]);
    keychain.set(oldName("race"), login("old"));
    keychain.set(newName("race"), '{"claudeAiOauth":{"accessToken":"truncated');
    let readsOfNew = 0;
    onReadService = (service) => {
      if (service !== newName("race")) return;
      readsOfNew += 1;
      // On the pre-delete re-read, simulate a fresh sign-in landing concurrently.
      if (readsOfNew === 2) keychain.set(newName("race"), login("fresh-concurrent"));
    };

    await start();

    expect(keychain.get(newName("race"))).toBe(login("fresh-concurrent"));
    expect(written).toEqual([]);
  });

  it("preserves a concurrent fresh sign-in and its overflow parts when it lands before overflow migration", async () => {
    movedHome(["overflow-race"]);
    keychain.set(oldName("overflow-race"), login("old"));
    keychain.set(`${oldName("overflow-race")}-overflow-a`, "old-part-a");
    keychain.set(`${oldName("overflow-race")}-overflow-b`, "old-part-b");
    keychain.set(newName("overflow-race"), '{"claudeAiOauth":{"accessToken":"truncated');
    // After the initial snapshot of newName and oldName, inject a concurrent fresh
    // Claude sign-in (new main item + fresh overflow parts) right as overflow-a is read.
    onReadService = (service) => {
      if (service !== `${oldName("overflow-race")}-overflow-a`) return;
      keychain.set(newName("overflow-race"), login("fresh-signin"));
      keychain.set(`${newName("overflow-race")}-overflow-a`, "fresh-part-a");
      keychain.set(`${newName("overflow-race")}-overflow-b`, "fresh-part-b");
      onReadService = null;
    };

    await start();

    expect(keychain.get(newName("overflow-race"))).toBe(login("fresh-signin"));
    expect(keychain.get(`${newName("overflow-race")}-overflow-a`)).toBe("fresh-part-a");
    expect(keychain.get(`${newName("overflow-race")}-overflow-b`)).toBe("fresh-part-b");
    expect(written).toEqual([]);
  });

  it("rolls back untouched old overflow parts if a concurrent fresh sign-in arrives mid-write before the main item", async () => {
    movedHome(["mid-race"]);
    keychain.set(oldName("mid-race"), login("old"));
    keychain.set(`${oldName("mid-race")}-overflow-a`, "old-part-a");
    keychain.set(`${oldName("mid-race")}-overflow-b`, "old-part-b");
    // Simulate a concurrent fresh sign-in (writing a fresh main item + fresh -overflow-b,
    // without touching -overflow-a) arriving right after carry wrote -overflow-a.
    onReadService = (service) => {
      if (service !== `${oldName("mid-race")}-overflow-b`) return;
      keychain.set(newName("mid-race"), login("fresh-mid-write"));
      keychain.set(`${newName("mid-race")}-overflow-b`, "fresh-part-b");
      onReadService = null;
    };

    await start();

    expect(keychain.get(newName("mid-race"))).toBe(login("fresh-mid-write"));
    // Fresh sign-in's -overflow-b survives untouched, and carry's old -overflow-a was rolled back.
    expect(keychain.get(`${newName("mid-race")}-overflow-b`)).toBe("fresh-part-b");
    expect(keychain.has(`${newName("mid-race")}-overflow-a`)).toBe(false);
  });

  it("tries again at the next start when the Keychain did not answer", async () => {
    movedHome(["work"]);
    keychain.set(oldName("work"), login("work"));
    failing.add(oldName("work"));

    await start();
    expect(keychain.has(newName("work"))).toBe(false);

    failing.clear();
    await start();
    expect(keychain.get(newName("work"))).toBe(login("work"));
  });

  it("copies a long login (>4,096 chars) without putting the secret on argv and verifies read-back", async () => {
    movedHome(["long-acct"]);
    const longSecret = JSON.stringify({
      claudeAiOauth: {
        accessToken: `sk-ant-oat01-${"x".repeat(6000)}`,
        refreshToken: `sk-ant-ort01-${"y".repeat(2000)}`,
      },
    });
    keychain.set(oldName("long-acct"), longSecret);

    await start();

    expect(keychain.get(newName("long-acct"))).toBe(longSecret);
    // Secret must never appear in any spawned argv.
    for (const call of securityCalls) {
      expect(call.args.join(" ")).not.toContain("sk-ant-oat01-");
      expect(call.args.join(" ")).not.toContain("sk-ant-ort01-");
    }
  });

  it("does not mark the carry done when read-back verification detects a truncated write", async () => {
    movedHome(["work"]);
    keychain.set(oldName("work"), login("work"));
    corruptWrittenService = newName("work");

    await start();
    const marker = JSON.parse(
      fs.readFileSync(path.join(home, ".daex", "cache", "daex-claude-keychain-carry.json"), "utf8"),
    ) as { state: string; version: number };
    expect(marker.state).toBe("trying");
    expect(marker.version).toBe(2);

    // Next start repairs the truncated item once writes succeed cleanly.
    corruptWrittenService = null;
    await start();
    expect(keychain.get(newName("work"))).toBe(login("work"));
    const doneMarker = JSON.parse(
      fs.readFileSync(path.join(home, ".daex", "cache", "daex-claude-keychain-carry.json"), "utf8"),
    ) as { state: string; version: number; repaired?: number };
    expect(doneMarker.state).toBe("done");
    expect(doneMarker.repaired).toBe(1);
  });

  it("repairs a computer already marked done by v1 when the new item is unreadable, without touching working logins or missing old items", async () => {
    movedHome(["broken", "working", "old-gone"]);
    const longBroken = JSON.stringify({ claudeAiOauth: { accessToken: `good-${"z".repeat(5000)}` } });
    keychain.set(oldName("broken"), longBroken);
    keychain.set(newName("broken"), '{"claudeAiOauth":{"accessToken":"truncated-no-closing-brace');
    keychain.set(oldName("working"), login("older"));
    keychain.set(newName("working"), login("newer-signin"));
    // old-gone: new item is unreadable and old item no longer exists -> must stay untouched so UI asks for sign-in
    keychain.set(newName("old-gone"), '{"claudeAiOauth":{"accessToken":"truncated');

    // Simulate a v1 marker already marked done (no version: 2).
    const markerPath = path.join(home, ".daex", "cache", "daex-claude-keychain-carry.json");
    fs.mkdirSync(path.dirname(markerPath), { recursive: true });
    fs.writeFileSync(markerPath, JSON.stringify({ state: "done", attempts: 2, carried: 0, at: "2026-12-04T15:07:58.000Z" }));

    await start();

    expect(keychain.get(newName("broken"))).toBe(longBroken);
    expect(keychain.get(newName("working"))).toBe(login("newer-signin"));
    expect(keychain.get(newName("old-gone"))).toBe('{"claudeAiOauth":{"accessToken":"truncated');

    // Subsequent start costs zero Keychain calls once v2 finishes.
    securityCalls.length = 0;
    await start();
    expect(securityCalls).toEqual([]);
  });
});

describe("migrateMachineHomeAtStart: a Keychain that does not answer costs a bounded start", () => {
  it("stops the carry at the first call that fails, without trying the other accounts", async () => {
    movedHome(["one", "two", "three"]);
    for (const account of ["one", "two", "three"]) keychain.set(oldName(account), login(account));
    for (const account of ["one", "two", "three"]) failing.add(newName(account));

    await start();

    // The first account's first call failed; no other account was tried.
    expect(securityCalls).toHaveLength(1);
  });

  it("gives up for good after three starts that could not finish", async () => {
    movedHome(["work"]);
    keychain.set(oldName("work"), login("work"));
    failing.add(oldName("work"));
    const warn = vi.fn();

    for (let attempt = 0; attempt < 3; attempt += 1) await migrateMachineHomeAtStart({ env: {}, logger: { warn } });
    expect(warn.mock.calls.filter(([event]) => event === "daex_dir.claude_keychain_carry_gave_up")).toHaveLength(1);

    securityCalls.length = 0;
    failing.clear();
    await start();
    expect(securityCalls).toEqual([]);
    expect(keychain.has(newName("work"))).toBe(false);
  });
});

describe("migrateProjectAdeDirAtOpen", () => {
  it("never moves the machine home when the home folder is opened as a project", async () => {
    fs.mkdirSync(path.join(home, ".ade", "provider-homes", "claude", "work"), { recursive: true });
    fs.writeFileSync(path.join(home, ".ade", "projects.json"), JSON.stringify({ projects: [] }));

    expect(await migrateProjectAdeDirAtOpen({ projectRoot: home, ownHome: path.join(home, ".ade"), env: {} })).toBeNull();

    expect(fs.lstatSync(path.join(home, ".ade")).isDirectory()).toBe(true);
    expect(fs.existsSync(path.join(home, ".daex"))).toBe(false);
  });
});
