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
 * DAEX-WINDOW: runs after the move until it finishes, at most
 * `MAX_CARRY_ATTEMPTS` starts per home; delete with
 * `adeDirMigration.ts`.
 */

const SECURITY = "/usr/bin/security";
const NOT_FOUND_EXIT = 44;
const MAX_DEPTH = 4;
/** Claude Code's overflow slots (`<name>-overflow-<slot>`). */
const OVERFLOW_SLOTS = ["a", "b"] as const;
/** In the home's `cache/`: the carry's attempts and whether it finished or gave up. */
const DONE_MARKER = "daex-claude-keychain-carry.json";

/**
 * Every Claude config folder under `root` up to `MAX_DEPTH` deep: a folder
 * Claude Code ran in (it writes `.claude.json` there first), and every account
 * folder under `claude/`. Other folders hold no Claude login, and each
 * candidate costs a `security` call.
 */
export function candidateFolders(root: string): string[] {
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

/**
 * One run's `security` calls share this budget: each call's timeout is what is
 * left of it, so a locked or hung Keychain blocks a start for about this long
 * at most, never one timeout per account.
 */
const RUN_BUDGET_MS = 5_000;
/**
 * Runs that did not finish (a call failed, or the budget ran out) before the
 * carry gives up for good. Worst case over the life of a home: about
 * `RUN_BUDGET_MS` blocked at each of `MAX_ATTEMPTS` brain starts (~15 s in
 * all), then one file check per start.
 */
export const MAX_CARRY_ATTEMPTS = 3;

/** The first call that failed (any answer but found / not found, or no budget left): the run stops there. */
class KeychainDidNotAnswer extends Error {}

/**
 * `security` for one run. `read` gives an item's value as `-w` prints it
 * (hex for bytes that are not text) or null for no such item; `exists` says
 * whether an item is there; `write` adds one. Anything else throws
 * {@link KeychainDidNotAnswer}.
 */
function keychainForRun(deadline: number) {
  const call = (args: string[], input?: string) => {
    const left = deadline - Date.now();
    if (left <= 0) throw new KeychainDidNotAnswer();
    return spawnSync(SECURITY, args, { input, timeout: left, maxBuffer: 256 * 1024 });
  };
  return {
    read(service: string, account: string): Buffer | null {
      const result = call(["find-generic-password", "-a", account, "-s", service, "-w"]);
      if (result.status === 0) return result.stdout?.length ? Buffer.from(result.stdout) : null;
      if (result.status === NOT_FOUND_EXIT) return null;
      throw new KeychainDidNotAnswer();
    },
    exists(service: string, account: string): boolean {
      const result = call(["find-generic-password", "-a", account, "-s", service]);
      if (result.status === 0) return true;
      if (result.status === NOT_FOUND_EXIT) return false;
      throw new KeychainDidNotAnswer();
    },
    write(service: string, account: string, secret: Buffer): void {
      const quote = (value: string) => `"${value.replace(/(["\\])/g, "\\$1")}"`;
      const command = `add-generic-password -a ${quote(account)} -s ${quote(service)} -X ${secret.toString("hex")}\n`;
      if (call(["-i"], command).status !== 0) throw new KeychainDidNotAnswer();
    },
  };
}

/** The printed value without its newline: what Claude Code reads back from `-w`. */
const printedValue = (raw: Buffer): Buffer => Buffer.from(raw.toString("utf8").replace(/\r?\n$/, ""), "utf8");

/** `failed`: the run stopped at a call that failed; what it copied before that stays. No paths: this goes to logs. */
export type ClaudeKeychainCarryResult = { carried: number; failed: boolean };

/**
 * After the home moved from `oldHome` to `newHome`: copies each DAEX Claude
 * account's Keychain login to the name its new folder path gives, overflow
 * items first. Stops at the first call that fails. macOS only; elsewhere
 * Claude keeps its login in a file inside the folder, which moved with it.
 */
export function carryClaudeKeychainLogins(
  oldHome: string,
  newHome: string,
  deadline = Date.now() + RUN_BUDGET_MS,
): ClaudeKeychainCarryResult {
  const result: ClaudeKeychainCarryResult = { carried: 0, failed: false };
  if (process.platform !== "darwin") return result;
  const keychain = keychainForRun(deadline);
  const account = claudeKeychainAccountName();
  try {
    for (const folder of candidateFolders(path.join(newHome, "provider-homes"))) {
      const oldService = claudeKeychainServiceName(path.join(oldHome, path.relative(newHome, folder)));
      const newService = claudeKeychainServiceName(folder);
      if (oldService === newService) continue;
      // Only a name with no item yet; the old item is read only then. A login
      // made under the new name (a sign-in after the move) is never touched.
      if (keychain.exists(newService, account)) continue;
      const raw = keychain.read(oldService, account);
      const secret = raw ? decodeKeychainSecret(raw) : null;
      if (!secret) continue;
      for (const slot of OVERFLOW_SLOTS) {
        const overflow = keychain.read(`${oldService}-overflow-${slot}`, account);
        const to = `${newService}-overflow-${slot}`;
        // Copied as printed: Claude Code reads these with `-w` and gets the same text.
        if (overflow && !keychain.exists(to, account)) keychain.write(to, account, printedValue(overflow));
      }
      keychain.write(newService, account, secret);
      result.carried += 1;
    }
  } catch (error) {
    if (!(error instanceof KeychainDidNotAnswer)) throw error;
    result.failed = true;
  }
  return result;
}

type CarryMarker = { state: "trying" | "done" | "gave-up"; attempts: number };

/** The marker, or null when there is none. One that cannot be read counts as finished. */
function readMarker(marker: string): CarryMarker | null {
  let text: string;
  try {
    text = fs.readFileSync(marker, "utf8");
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT" ? null : { state: "done", attempts: 0 };
  }
  try {
    const parsed = JSON.parse(text) as Partial<CarryMarker>;
    if (parsed.state === "trying" && typeof parsed.attempts === "number") return { state: "trying", attempts: parsed.attempts };
    return { state: parsed.state === "gave-up" ? "gave-up" : "done", attempts: Number(parsed.attempts) || 0 };
  } catch {
    return { state: "done", attempts: 0 };
  }
}

function writeMarker(marker: string, record: CarryMarker & { carried?: number }): boolean {
  try {
    fs.mkdirSync(path.dirname(marker), { recursive: true });
    fs.writeFileSync(marker, JSON.stringify({ ...record, at: new Date().toISOString() }));
    return true;
  } catch {
    return false;
  }
}

export type ClaudeKeychainCarryOnce = { carried: number; state: CarryMarker["state"]; attempts: number };

/**
 * The carry, at most {@link MAX_CARRY_ATTEMPTS} times per home: at the start
 * that moved it, or at later starts on a home that moved without it (`.ade`
 * already links to `.daex`; until `migrateProjectAdeDirAtOpen` refused it, a
 * project opened at the home folder could move the home, and that path never
 * carried). A marker in the home's `cache/` counts the attempts before each
 * run, so a start killed inside a hung call still counts; once the carry is
 * done or gave up, a start costs one file read. A marker that cannot be
 * written means no run. macOS only.
 */
export function carryClaudeKeychainLoginsOnce(oldHome: string, newHome: string): ClaudeKeychainCarryOnce | null {
  if (process.platform !== "darwin") return null;
  const marker = path.join(newHome, "cache", DONE_MARKER);
  const previous = readMarker(marker);
  if (previous && previous.state !== "trying") return null;
  const attempts = (previous?.attempts ?? 0) + 1;
  if (attempts > MAX_CARRY_ATTEMPTS) {
    writeMarker(marker, { state: "gave-up", attempts: attempts - 1 });
    return { carried: 0, state: "gave-up", attempts: attempts - 1 };
  }
  if (!writeMarker(marker, { state: "trying", attempts })) return null;
  const result = carryClaudeKeychainLogins(oldHome, newHome);
  const state = !result.failed ? "done" : attempts >= MAX_CARRY_ATTEMPTS ? "gave-up" : "trying";
  writeMarker(marker, { state, attempts, carried: result.carried });
  return { carried: result.carried, state, attempts };
}
