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
const securityCalls: string[][] = [];
const written: string[] = [];
/** Services whose every `security` call fails (a locked or hung Keychain). */
const failing = new Set<string>();

function fakeSecurity(args: string[], input?: string): { status: number; stdout: string } {
  securityCalls.push(args);
  if (args[0] === "-i") {
    const match = /add-generic-password -a "[^"]*" -s "([^"]*)" -X ([0-9a-f]+)/.exec(String(input));
    if (!match) return { status: 1, stdout: "" };
    keychain.set(match[1]!, Buffer.from(match[2]!, "hex").toString("utf8"));
    written.push(match[1]!);
    return { status: 0, stdout: "" };
  }
  const service = args[args.indexOf("-s") + 1]!;
  if (failing.has(service)) return { status: 36, stdout: "" };
  const value = keychain.get(service);
  if (value === undefined) return { status: 44, stdout: "" };
  return { status: 0, stdout: args.includes("-w") ? `${value}\n` : "" };
}

vi.mock("node:child_process", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:child_process")>();
  const spawnSync = ((command: string, args: string[], options?: { input?: string }) =>
    command === "/usr/bin/security"
      ? { ...fakeSecurity(args, options?.input), stderr: "", pid: 0, output: [], signal: null }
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

  it("copies a login's overflow items before the main item that points at them", async () => {
    movedHome(["org"]);
    keychain.set(oldName("org"), login("org"));
    keychain.set(`${oldName("org")}-overflow-a`, "sealed-part-a");

    await start();

    expect(written).toEqual([`${newName("org")}-overflow-a`, newName("org")]);
    expect(keychain.get(`${newName("org")}-overflow-a`)).toBe("sealed-part-a");
    expect(keychain.get(newName("org"))).toBe(login("org"));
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
