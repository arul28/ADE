import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  claudeKeychainAccountName,
  claudeKeychainServiceName,
} from "../../../../desktop/src/main/services/ai/providerCredentialSources";
import { decodeKeychainSecret } from "../../../../desktop/src/main/services/providerLogins/providerLoginKeychain";
import { carryClaudeKeychainLogins, parseSecurityGenericPasswordStderr } from "./claudeKeychainCarry";

const isMac = process.platform === "darwin";
const FIXTURE_CMD_TIMEOUT_MS = 5_000;

function runFixtureCmd(
  command: string,
  args: string[],
  options: { input?: string; encoding?: "utf8" } = {},
) {
  const res = spawnSync(command, args, {
    ...options,
    timeout: FIXTURE_CMD_TIMEOUT_MS,
    killSignal: "SIGKILL",
    maxBuffer: 1024 * 1024,
    windowsHide: true,
  });
  const errCode = (res.error as NodeJS.ErrnoException | undefined)?.code;
  if (errCode === "ETIMEDOUT" || res.signal === "SIGKILL") {
    throw new Error(`${command} ${args[0] ?? ""} timed out after ${FIXTURE_CMD_TIMEOUT_MS}ms`);
  }
  if (res.error) throw res.error;
  return res;
}

function createThrowawayKeychain(dir: string): string {
  const keychainPath = path.join(dir, "throwaway.keychain-db");
  const password = "daex-throwaway-test-pass";
  const created = runFixtureCmd("/usr/bin/security", ["create-keychain", "-p", password, keychainPath], { encoding: "utf8" });
  expect(created.status).toBe(0);
  const unlocked = runFixtureCmd("/usr/bin/security", ["unlock-keychain", "-p", password, keychainPath], { encoding: "utf8" });
  expect(unlocked.status).toBe(0);
  return keychainPath;
}

function seedItem(keychainPath: string, service: string, account: string, secret: Buffer): void {
  // Seed via SecItemAdd (JXA) so even >4,096-byte test items can be seeded cleanly.
  const jxa = [
    'ObjC.import("Foundation");',
    'ObjC.import("Security");',
    'ObjC.import("CoreFoundation");',
    'ObjC.import("stdlib");',
    "$.SecKeychainSetUserInteractionAllowed(false);",
    "const stdin = $.NSFileHandle.fileHandleWithStandardInput.readDataToEndOfFile;",
    "const p = JSON.parse($.NSString.alloc.initWithDataEncoding(stdin, $.NSUTF8StringEncoding).js);",
    "const data = $.NSData.alloc.initWithBase64EncodedStringOptions(p.b64, 0);",
    "const kcRef = Ref(); if ($.SecKeychainOpen(p.kc, kcRef) !== 0) $.exit(1);",
    "const appRef = Ref(); if ($.SecTrustedApplicationCreateFromPath('/usr/bin/security', appRef) !== 0) $.exit(2);",
    "const arr = $.CFArrayCreateMutable(null, 1, $.kCFTypeArrayCallBacks); $.CFArrayAppendValue(arr, appRef[0]);",
    "const accRef = Ref(); if ($.SecAccessCreate($(p.svc), arr, accRef) !== 0) $.exit(3);",
    "const d = $.NSMutableDictionary.dictionary;",
    "d.setObjectForKey(ObjC.castRefToObject($.kSecClassGenericPassword), ObjC.castRefToObject($.kSecClass));",
    "d.setObjectForKey($(p.svc), ObjC.castRefToObject($.kSecAttrService));",
    "d.setObjectForKey($(p.acct), ObjC.castRefToObject($.kSecAttrAccount));",
    "d.setObjectForKey($(p.svc), ObjC.castRefToObject($.kSecAttrLabel));",
    "d.setObjectForKey(data, ObjC.castRefToObject($.kSecValueData));",
    "d.setObjectForKey(ObjC.castRefToObject(accRef[0]), ObjC.castRefToObject($.kSecAttrAccess));",
    "d.setObjectForKey(ObjC.castRefToObject(kcRef[0]), ObjC.castRefToObject($.kSecUseKeychain));",
    "if ($.SecItemAdd(d, null) !== 0) $.exit(4);",
  ].join("\n");
  const res = runFixtureCmd("/usr/bin/osascript", ["-l", "JavaScript", "-e", jxa], {
    input: JSON.stringify({ kc: keychainPath, svc: service, acct: account, b64: secret.toString("base64") }),
    encoding: "utf8",
  });
  expect(res.status).toBe(0);
}

function readItem(keychainPath: string, service: string, account: string): Buffer | null {
  const res = runFixtureCmd("/usr/bin/security", ["find-generic-password", "-a", account, "-s", service, "-w", keychainPath]);
  if (res.status === 44) return null;
  expect(res.status).toBe(0);
  return Buffer.from(res.stdout);
}

function readItemGStderr(keychainPath: string, service: string, account: string): string | null {
  const res = runFixtureCmd("/usr/bin/security", ["find-generic-password", "-a", account, "-s", service, "-g", keychainPath]);
  if (res.status === 44) return null;
  expect(res.status).toBe(0);
  return Buffer.from(res.stderr).toString("utf8");
}

describe.skipIf(!isMac)("carryClaudeKeychainLogins (real throwaway macOS Keychain)", () => {
  const fixtures: Array<{ dir: string; keychainPath?: string }> = [];

  afterEach(() => {
    const cleanupErrors: Error[] = [];
    for (const fixture of fixtures.splice(0)) {
      try {
        if (fixture.keychainPath) {
          const del = runFixtureCmd("/usr/bin/security", ["delete-keychain", fixture.keychainPath], { encoding: "utf8" });
          if (del.status !== 0) {
            cleanupErrors.push(
              new Error(`delete-keychain exited ${del.status}: ${String(del.stderr ?? "").trim()}`),
            );
          }
        }
      } catch (error) {
        cleanupErrors.push(error instanceof Error ? error : new Error(String(error)));
      } finally {
        fs.rmSync(fixture.dir, { recursive: true, force: true });
      }
    }
    if (cleanupErrors.length > 0) throw cleanupErrors[0];
  });

  it("carries a >12 KB login, repairs a truncated v1 item, preserves working logins, and keeps /usr/bin/security ACL", () => {
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "daex-real-kc-")));
    const fixture: { dir: string; keychainPath?: string } = { dir };
    fixtures.push(fixture);
    const keychainPath = createThrowawayKeychain(dir);
    fixture.keychainPath = keychainPath;
    const oldHome = path.join(dir, ".ade");
    const newHome = path.join(dir, ".daex");
    const account = claudeKeychainAccountName();

    for (const name of ["long-fresh", "truncated-repair", "working-newer", "old-gone"]) {
      const folder = path.join(newHome, "provider-homes", "claude", name);
      fs.mkdirSync(folder, { recursive: true });
      fs.writeFileSync(path.join(folder, ".claude.json"), "{}");
    }

    const oldSvc = (name: string) => claudeKeychainServiceName(path.join(oldHome, "provider-homes", "claude", name));
    const newSvc = (name: string) => claudeKeychainServiceName(path.join(newHome, "provider-homes", "claude", name));

    const longLogin = Buffer.from(JSON.stringify({
      claudeAiOauth: {
        accessToken: `sk-ant-oat01-${"A".repeat(9000)}`,
        refreshToken: `sk-ant-ort01-${"B".repeat(3500)}`,
        expiresAt: 1893456000000,
        note: "café 🚀 \"quotes\" \\slash\nnewline",
      },
    }), "utf8");
    const longOverflow = Buffer.from(`overflow-chunk-café\n-${"C".repeat(5000)}`, "utf8");
    const asciiHexOverflow = Buffer.from("deadbeef", "utf8");
    const repairLogin = Buffer.from(JSON.stringify({
      claudeAiOauth: { accessToken: `sk-ant-oat01-${"R".repeat(6000)}`, refreshToken: "ref-repair" },
    }), "utf8");
    const newerLogin = Buffer.from(JSON.stringify({
      claudeAiOauth: { accessToken: "sk-ant-oat01-newer-signin", refreshToken: "ref-newer" },
    }), "utf8");
    const olderLogin = Buffer.from(JSON.stringify({
      claudeAiOauth: { accessToken: "sk-ant-oat01-older-signin", refreshToken: "ref-older" },
    }), "utf8");
    const truncated = Buffer.from('{"claudeAiOauth":{"accessToken":"sk-ant-cut-off-at-4095', "utf8");

    seedItem(keychainPath, oldSvc("long-fresh"), account, longLogin);
    seedItem(keychainPath, `${oldSvc("long-fresh")}-overflow-a`, account, longOverflow);
    seedItem(keychainPath, `${oldSvc("long-fresh")}-overflow-b`, account, asciiHexOverflow);

    seedItem(keychainPath, oldSvc("truncated-repair"), account, repairLogin);
    seedItem(keychainPath, newSvc("truncated-repair"), account, truncated);

    seedItem(keychainPath, oldSvc("working-newer"), account, olderLogin);
    seedItem(keychainPath, newSvc("working-newer"), account, newerLogin);

    seedItem(keychainPath, newSvc("old-gone"), account, truncated);

    const result = carryClaudeKeychainLogins(oldHome, newHome, Date.now() + 20_000, { keychainPath });
    expect(result).toEqual({ carried: 2, repaired: 1, failed: false });

    const carriedMain = readItem(keychainPath, newSvc("long-fresh"), account);
    expect(carriedMain).not.toBeNull();
    expect(decodeKeychainSecret(carriedMain!)?.toString("utf8")).toBe(longLogin.toString("utf8"));

    const carriedOverflow = readItem(keychainPath, `${newSvc("long-fresh")}-overflow-a`, account);
    expect(carriedOverflow).not.toBeNull();
    const overflowHex = carriedOverflow!.toString("utf8").trim();
    expect(Buffer.from(overflowHex, "hex").toString("utf8")).toBe(longOverflow.toString("utf8"));

    // Use unambiguous `-g` output: `security -w` prints both 8 ASCII bytes "deadbeef"
    // and 4 binary bytes 0xDEADBEEF as "deadbeef", whereas `-g` prints `password: "deadbeef"`
    // only for the exact 8 ASCII bytes (vs `password: 0xDEADBEEF  "..."` for binary).
    const carriedHexTextStderr = readItemGStderr(keychainPath, `${newSvc("long-fresh")}-overflow-b`, account);
    expect(carriedHexTextStderr).toContain('password: "deadbeef"');
    const carriedHexTextBytes = parseSecurityGenericPasswordStderr(Buffer.from(carriedHexTextStderr!, "utf8"));
    expect(carriedHexTextBytes).toEqual(asciiHexOverflow);
    expect(carriedHexTextBytes?.length).toBe(8);

    const repairedMain = readItem(keychainPath, newSvc("truncated-repair"), account);
    expect(repairedMain).not.toBeNull();
    expect(decodeKeychainSecret(repairedMain!)?.toString("utf8")).toBe(repairLogin.toString("utf8"));

    const preservedNewer = readItem(keychainPath, newSvc("working-newer"), account);
    expect(decodeKeychainSecret(preservedNewer!)?.toString("utf8")).toBe(newerLogin.toString("utf8"));

    // Old-gone stays untouched (still unreadable) so the app asks for a new sign-in.
    const untouchedGone = readItem(keychainPath, newSvc("old-gone"), account);
    expect(untouchedGone?.toString("utf8").trim()).toBe(truncated.toString("utf8"));
  }, 15_000);
});
