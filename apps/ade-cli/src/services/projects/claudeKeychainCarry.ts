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
 * The secret never reaches a command line: it is read from `security`'s
 * output and written through `security -i` on stdin, hex-encoded.
 *
 * DAEX-WINDOW: runs only as part of the home move; delete with
 * `adeDirMigration.ts`.
 */

const SECURITY = "/usr/bin/security";
const NOT_FOUND_EXIT = 44;
const MAX_DEPTH = 4;

/** Every folder under `root` up to `MAX_DEPTH` deep: each could be a Claude account's config folder. */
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
      out.push(child);
      walk(child, depth + 1);
    }
  };
  walk(root, 1);
  return out;
}

/** The login as Claude stored it (`-w` prints hex for bytes that are not text), or null. */
function readSecret(service: string, account: string): Buffer | null {
  const result = spawnSync(SECURITY, ["find-generic-password", "-a", account, "-s", service, "-w"], {
    timeout: 5_000,
    maxBuffer: 256 * 1024,
  });
  if (result.status !== 0 || !result.stdout) return null;
  return decodeKeychainSecret(Buffer.from(result.stdout));
}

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
    // Only a name with no item yet; the old item is read only then.
    if (itemExists(newService, account) !== false) continue;
    const secret = readSecret(oldService, account);
    if (!secret) continue;
    if (writeSecret(newService, account, secret)) result.carried += 1;
    else result.problems.push(`couldn't copy the Claude login for ${folder}`);
  }
  return result;
}
