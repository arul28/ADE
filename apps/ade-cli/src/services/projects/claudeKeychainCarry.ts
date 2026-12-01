import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import {
  claudeKeychainAccountName,
  claudeKeychainServiceName,
} from "../../../../desktop/src/main/services/ai/providerCredentialSources";
import { decodeKeychainSecret } from "../../../../desktop/src/main/services/providerLogins/providerLoginKeychain";

/**
 * Claude Code on macOS keeps the login of a `CLAUDE_CONFIG_DIR` account in the
 * Keychain under a name hashed from that folder's path
 * (`Claude Code-credentials-<sha256(path)[0:8]>`). DAEX's Claude accounts live
 * in `<home>/provider-homes/...`, so when the home moves from `~/.ade` to
 * `~/.daex` every account's folder path changes, Claude Code looks up a new
 * name, and finds no login. This copies each account's item to the name its
 * new path gives. The old item stays (a process started before the move still
 * uses it); a new-name item that already exists is never overwritten.
 *
 * Newer Claude Code can split one account over more items: when the login does
 * not fit, parts go to `<name>-overflow-a` / `-b`, and the main item keeps a
 * pointer to them. Those are copied too, before the main item, so a reader
 * never finds a pointer with nothing behind it.
 *
 * The secret never reaches a command line: it is read from `security`'s
 * output and written through `security -i` on stdin, hex-encoded. Every read
 * goes through `/usr/bin/security`, the program Claude Code writes the items
 * with and the one DAEX already reads them with for sign-in status
 * (`providerCredentialSources.ts`), so it asks for no new Keychain access.
 *
 * DAEX-WINDOW: runs once per home after the move; delete with
 * `adeDirMigration.ts`.
 */

const SECURITY = "/usr/bin/security";
const NOT_FOUND_EXIT = 44;
const MAX_DEPTH = 4;
/** Claude Code's overflow slots (`<name>-overflow-<slot>`). */
const OVERFLOW_SLOTS = ["a", "b"] as const;
/** In the home's `cache/`: the carry finished for this home. */
const DONE_MARKER = "daex-claude-keychain-carry.json";

/**
 * Every Claude config folder under `root` up to `MAX_DEPTH` deep: a folder
 * Claude Code ran in (it writes `.claude.json` there first), and every account
 * folder under `claude/`. Other folders hold no Claude login, and each
 * candidate costs a `security` call.
 */
function candidateFolders(root: string): string[] {
  const out: string[] = [];
  const walk = (dir: string, depth: number) => {
    if (depth > MAX_DEPTH) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name === "projects" || entry.name.startsWith(".")) continue;
      const child = path.join(dir, entry.name);
      const accountFolder = depth === 2 && path.basename(dir) === "claude";
      if (accountFolder || fs.existsSync(path.join(child, ".claude.json"))) out.push(child);
      walk(child, depth + 1);
    }
  };
  walk(root, 1);
  return out;
}

type ItemRead = { found: true; raw: Buffer } | { found: false; failed: boolean };

/**
 * An item's value as `security -w` prints it (hex for bytes that are not
 * text), without the trailing newline. `failed` is any answer other than
 * "no such item": a timeout, a locked Keychain.
 */
function readItem(service: string, account: string): ItemRead {
  const result = spawnSync(SECURITY, ["find-generic-password", "-a", account, "-s", service, "-w"], {
    timeout: 5_000,
    maxBuffer: 256 * 1024,
  });
  if (result.status === 0 && result.stdout) return { found: true, raw: Buffer.from(result.stdout) };
  return { found: false, failed: result.status !== NOT_FOUND_EXIT };
}

/** The printed value without its newline: what Claude Code reads back from `-w`. */
const printedValue = (raw: Buffer): Buffer => Buffer.from(raw.toString("utf8").replace(/\r?\n$/, ""), "utf8");

function itemExists(service: string, account: string): boolean | null {
  const result = spawnSync(SECURITY, ["find-generic-password", "-a", account, "-s", service], {
    encoding: "utf8",
    timeout: 5_000,
  });
  if (result.status === 0) return true;
  if (result.status === NOT_FOUND_EXIT) return false;
  return null;
}

function writeSecret(service: string, account: string, secret: Buffer): boolean {
  const quote = (value: string) => `"${value.replace(/(["\\])/g, "\\$1")}"`;
  const hex = secret.toString("hex");
  const command = `add-generic-password -a ${quote(account)} -s ${quote(service)} -X ${hex}\n`;
  const result = spawnSync(SECURITY, ["-i"], { input: command, encoding: "utf8", timeout: 10_000 });
  return result.status === 0;
}

export type ClaudeKeychainCarryResult = { carried: number; problems: string[] };

/**
 * The overflow items of one account, copied to their new names. False when
 * one could not be read or written: the main item is then left for the next try.
 */
function carryOverflowItems(oldService: string, newService: string, account: string): boolean {
  for (const slot of OVERFLOW_SLOTS) {
    const from = `${oldService}-overflow-${slot}`;
    const to = `${newService}-overflow-${slot}`;
    const read = readItem(from, account);
    if (!read.found) {
      if (read.failed) return false;
      continue;
    }
    const exists = itemExists(to, account);
    if (exists === true) continue;
    if (exists === null) return false;
    // Copied as printed: Claude Code reads these with `-w` and gets the same text.
    if (!writeSecret(to, account, printedValue(read.raw))) return false;
  }
  return true;
}

/**
 * After the home moved from `oldHome` to `newHome`: copies each DAEX Claude
 * account's Keychain login to the name its new folder path gives. macOS only;
 * elsewhere Claude keeps its login in a file inside the folder, which moved
 * with it.
 */
export function carryClaudeKeychainLogins(oldHome: string, newHome: string): ClaudeKeychainCarryResult {
  const result: ClaudeKeychainCarryResult = { carried: 0, problems: [] };
  if (process.platform !== "darwin") return result;
  const account = claudeKeychainAccountName();
  for (const folder of candidateFolders(path.join(newHome, "provider-homes"))) {
    const oldFolder = path.join(oldHome, path.relative(newHome, folder));
    const oldService = claudeKeychainServiceName(oldFolder);
    const newService = claudeKeychainServiceName(folder);
    if (oldService === newService) continue;
    // Only a name with no item yet; the old item is read only then. A login
    // made under the new name (a sign-in after the move) is never touched.
    const exists = itemExists(newService, account);
    if (exists === true) continue;
    const problem = `couldn't copy the Claude login for ${folder}`;
    if (exists === null) {
      result.problems.push(problem);
      continue;
    }
    const read = readItem(oldService, account);
    if (!read.found) {
      if (read.failed) result.problems.push(problem);
      continue;
    }
    const secret = decodeKeychainSecret(read.raw);
    if (!secret) continue;
    if (carryOverflowItems(oldService, newService, account) && writeSecret(newService, account, secret)) result.carried += 1;
    else result.problems.push(problem);
  }
  return result;
}

/**
 * The carry, once per home: at the start that moved it, or at a later start
 * on a home that moved without it (`.ade` already links to `.daex`): until
 * `migrateProjectAdeDirAtOpen` refused it, a project opened at the home folder
 * could move the home, and that path never carried. A marker in the home's `cache/` records that
 * the carry finished; with it, this is one file check. A run with problems
 * leaves no marker, and the next start tries again. macOS only.
 */
export function carryClaudeKeychainLoginsOnce(oldHome: string, newHome: string): ClaudeKeychainCarryResult | null {
  if (process.platform !== "darwin") return null;
  const marker = path.join(newHome, "cache", DONE_MARKER);
  if (fs.existsSync(marker)) return null;
  const result = carryClaudeKeychainLogins(oldHome, newHome);
  if (!result.problems.length) {
    try {
      fs.mkdirSync(path.dirname(marker), { recursive: true });
      fs.writeFileSync(marker, JSON.stringify({ at: new Date().toISOString(), carried: result.carried }));
    } catch (error) {
      result.problems.push(`marker: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return result;
}
