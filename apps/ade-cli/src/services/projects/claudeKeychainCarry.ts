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
 * uses it); a working login or newer sign-in under the new name is never
 * overwritten.
 *
 * Newer Claude Code can split one account over more items: when the login does
 * not fit, parts go to `<name>-overflow-a` / `-b`, and the main item keeps a
 * pointer to them. Those are copied too, before the main item, so a reader
 * never finds a pointer with nothing behind it.
 *
 * The secret never reaches a command line: it is read from `security`'s output
 * and written via macOS's built-in `/usr/bin/osascript -l JavaScript` calling
 * `Security.framework`'s `SecItemAdd` with the payload on stdin (base64).
 * Unlike `security -i`, which splits input lines around 4,095 bytes and saved
 * long logins truncated, `SecItemAdd` writes secrets of any length as a single
 * create-if-absent call (`errSecDuplicateItem` if an item already exists),
 * attaches the same `/usr/bin/security` trusted-application ACL so Claude Code
 * and DAEX read the item without a Keychain prompt, and disables Keychain UI
 * interaction so it can never hang on a dialog. Every written item is read
 * back and compared byte-for-byte before the carry counts it as done.
 *
 * macOS Keychain has no compare-and-delete primitive, so existing non-matching
 * overflow slots are never deleted or replaced (destination credentials are
 * preserved and recovery remains available via Sign in). Repairing a provably
 * truncated v1 main item still re-checks the item right before delete to narrow
 * the race window, without claiming atomic compare-and-swap.
 *
 * DAEX-WINDOW: runs after the move until it finishes, at most
 * `MAX_CARRY_ATTEMPTS` starts per home; delete with
 * `adeDirMigration.ts`.
 */

const SECURITY = "/usr/bin/security";
const OSASCRIPT = "/usr/bin/osascript";
const NOT_FOUND_EXIT = 44;
const MAX_DEPTH = 4;
/** Generous read buffer: a long Claude login printed as hex by `security -w` is 2x its byte length. */
const KEYCHAIN_MAX_BUFFER = 1024 * 1024;
/** Claude Code's overflow slots (`<name>-overflow-<slot>`). */
const OVERFLOW_SLOTS = ["a", "b"] as const;
/** In the home's `cache/`: the carry's attempts and whether it finished or gave up. */
const DONE_MARKER = "daex-claude-keychain-carry.json";
/**
 * Version 2 fixes the `security -i` 4,095-byte line truncation and repairs
 * items that v1 left cut off before marking the carry done.
 */
export const CLAUDE_KEYCHAIN_CARRY_VERSION = 2;

/**
 * JXA helper that adds a generic password item of arbitrary length from stdin
 * JSON (`{ service, account, secretBase64, keychain }`) with `/usr/bin/security`
 * as the sole trusted application (matching `security add-generic-password` ACL).
 */
const JXA_ADD_KEYCHAIN_ITEM = [
  'ObjC.import("Foundation");',
  'ObjC.import("Security");',
  'ObjC.import("CoreFoundation");',
  'ObjC.import("stdlib");',
  "$.SecKeychainSetUserInteractionAllowed(false);",
  "const stdin = $.NSFileHandle.fileHandleWithStandardInput.readDataToEndOfFile;",
  "const payload = JSON.parse($.NSString.alloc.initWithDataEncoding(stdin, $.NSUTF8StringEncoding).js);",
  "const secretData = $.NSData.alloc.initWithBase64EncodedStringOptions(payload.secretBase64, 0);",
  "if (!secretData) { $.exit(1); }",
  "let kc = null;",
  "if (payload.keychain) {",
  "  const kcRef = Ref();",
  "  if ($.SecKeychainOpen(payload.keychain, kcRef) !== 0) { $.exit(2); }",
  "  kc = kcRef[0];",
  "}",
  "const secAppRef = Ref();",
  'if ($.SecTrustedApplicationCreateFromPath("/usr/bin/security", secAppRef) !== 0) { $.exit(3); }',
  "const arr = $.CFArrayCreateMutable(null, 1, $.kCFTypeArrayCallBacks);",
  "$.CFArrayAppendValue(arr, secAppRef[0]);",
  "const accessRef = Ref();",
  "if ($.SecAccessCreate($(payload.service), arr, accessRef) !== 0) { $.exit(4); }",
  "const dict = $.NSMutableDictionary.dictionary;",
  "dict.setObjectForKey(ObjC.castRefToObject($.kSecClassGenericPassword), ObjC.castRefToObject($.kSecClass));",
  "dict.setObjectForKey($(payload.service), ObjC.castRefToObject($.kSecAttrService));",
  "dict.setObjectForKey($(payload.account), ObjC.castRefToObject($.kSecAttrAccount));",
  "dict.setObjectForKey($(payload.service), ObjC.castRefToObject($.kSecAttrLabel));",
  "dict.setObjectForKey(secretData, ObjC.castRefToObject($.kSecValueData));",
  "dict.setObjectForKey(ObjC.castRefToObject(accessRef[0]), ObjC.castRefToObject($.kSecAttrAccess));",
  "if (kc) { dict.setObjectForKey(ObjC.castRefToObject(kc), ObjC.castRefToObject($.kSecUseKeychain)); }",
  "if ($.SecItemAdd(dict, null) !== 0) { $.exit(5); }",
].join("\n");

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
 * One run's Keychain calls share this budget: each call's timeout is what is
 * left of it, so a locked or hung Keychain blocks a start for about this long
 * at most, never one timeout per account.
 */
const RUN_BUDGET_MS = 10_000;
/**
 * Separate bounded cleanup budget for rolling back newly staged overflow slots
 * if an account carry aborts or the forward deadline expires mid-account.
 */
const ROLLBACK_BUDGET_MS = 3_000;
/**
 * Runs that did not finish (a call failed, or the budget ran out) before the
 * carry gives up for good.
 */
export const MAX_CARRY_ATTEMPTS = 3;

/** The first call that failed (any answer but found / not found, verification mismatch, or no budget left): the run stops there. */
class KeychainDidNotAnswer extends Error {}

export type ClaudeKeychainCarryOptions = {
  /** Optional Keychain file path (tests / throwaway Keychains). Omit for the default login Keychain. */
  keychainPath?: string;
};

/**
 * Keychain operations for one run. `read` returns `-w` bytes for JSON items;
 * `readRaw` returns exact item bytes from `security -g` (unambiguous for raw
 * non-JSON overflow slices, including ASCII hex text like `"deadbeef"`).
 * `remove` deletes an item if present; `write` writes an item of arbitrary
 * length without placing secrets on any command line. Any error throws
 * {@link KeychainDidNotAnswer}.
 */
function keychainForRun(deadline: number, keychainPath?: string) {
  const kcArgs = keychainPath ? [keychainPath] : [];
  const call = (command: string, args: string[], input?: string) => {
    const left = deadline - Date.now();
    if (left <= 0) throw new KeychainDidNotAnswer();
    return spawnSync(command, args, { input, timeout: left, maxBuffer: KEYCHAIN_MAX_BUFFER, windowsHide: true });
  };
  const read = (service: string, account: string): Buffer | null => {
    const result = call(SECURITY, ["find-generic-password", "-a", account, "-s", service, "-w", ...kcArgs]);
    if (result.status === 0) return result.stdout ? Buffer.from(result.stdout) : Buffer.alloc(0);
    if (result.status === NOT_FOUND_EXIT) return null;
    throw new KeychainDidNotAnswer();
  };
  const readRaw = (service: string, account: string): Buffer | null => {
    const result = call(SECURITY, ["find-generic-password", "-a", account, "-s", service, "-g", ...kcArgs]);
    if (result.status === NOT_FOUND_EXIT) return null;
    if (result.status !== 0) throw new KeychainDidNotAnswer();
    const parsed = parseSecurityGenericPasswordStderr(result.stderr ? Buffer.from(result.stderr) : Buffer.alloc(0));
    if (parsed === null) throw new KeychainDidNotAnswer();
    return parsed;
  };
  const remove = (service: string, account: string): void => {
    const result = call(SECURITY, ["delete-generic-password", "-a", account, "-s", service, ...kcArgs]);
    if (result.status === 0 || result.status === NOT_FOUND_EXIT) return;
    throw new KeychainDidNotAnswer();
  };
  const tryAdd = (service: string, account: string, secret: Buffer): boolean => {
    const payload = JSON.stringify({
      service,
      account,
      secretBase64: secret.toString("base64"),
      ...(keychainPath ? { keychain: keychainPath } : {}),
    });
    const result = call(OSASCRIPT, ["-l", "JavaScript", "-e", JXA_ADD_KEYCHAIN_ITEM], payload);
    return result.status === 0;
  };
  const add = (service: string, account: string, secret: Buffer): void => {
    if (!tryAdd(service, account, secret)) throw new KeychainDidNotAnswer();
  };
  const writeAndVerifyJson = (
    service: string,
    account: string,
    secret: Buffer,
    options: { replace?: boolean; expectedBrokenRaw?: Buffer } = {},
  ): boolean => {
    const currentRaw = read(service, account);
    if (options.replace) {
      // Best-effort pre-delete check right before removing a provably broken v1
      // item (macOS Keychain has no atomic compare-and-delete, and legacy items
      // created by v1 `security -i` trust only `/usr/bin/security` in their ACL
      // so `SecItemUpdate` from JXA cannot overwrite them non-interactively).
      if (currentRaw === null) return false;
      if (options.expectedBrokenRaw && Buffer.compare(currentRaw, options.expectedBrokenRaw) !== 0) return false;
      if (decodeKeychainSecret(currentRaw) !== null) return false;
      remove(service, account);
    } else if (currentRaw !== null) {
      // A fresh login arrived under the new name before we wrote to it.
      return false;
    }
    if (!tryAdd(service, account, secret)) {
      // If a concurrent sign-in won the race into `SecItemAdd`, abort cleanly
      // without failing the carry run or touching the newer login.
      const racedRaw = read(service, account);
      if (racedRaw !== null) return false;
      throw new KeychainDidNotAnswer();
    }
    const verifyRaw = read(service, account);
    const verifyDecoded = verifyRaw ? decodeKeychainSecret(verifyRaw) : null;
    if (!verifyDecoded || Buffer.compare(verifyDecoded, secret) !== 0) {
      throw new KeychainDidNotAnswer();
    }
    return true;
  };
  /**
   * Create-if-absent write for raw overflow bytes via `SecItemAdd`. Never
   * deletes or overwrites an existing destination slot: macOS Keychain has no
   * compare-and-delete, and overflow bytes are opaque, so any existing
   * non-matching slot is preserved untouched.
   */
  const createAndVerifyRaw = (
    service: string,
    account: string,
    secret: Buffer,
    options: { mainStillExpected?: () => boolean; onCreated?: () => void } = {},
  ): boolean => {
    if (options.mainStillExpected && !options.mainStillExpected()) return false;
    if (!tryAdd(service, account, secret)) {
      // `SecItemAdd` fails atomically (`errSecDuplicateItem`) if a concurrent
      // writer created the slot first; never mark duplicate adds as owned by
      // this run and preserve destination bytes untouched.
      if (options.mainStillExpected && !options.mainStillExpected()) return false;
      const racedRaw = readRaw(service, account);
      if (racedRaw !== null) return false;
      throw new KeychainDidNotAnswer();
    }
    // Confirmed new item created by this run: record ownership immediately
    // BEFORE read-back verification so a timeout/mismatch during read-back can
    // still clean it up under the bounded rollback budget when safe.
    options.onCreated?.();
    const verifyRaw = readRaw(service, account);
    if (verifyRaw === null || Buffer.compare(verifyRaw, secret) !== 0) {
      throw new KeychainDidNotAnswer();
    }
    return true;
  };
  return { read, readRaw, remove, add, writeAndVerifyJson, createAndVerifyRaw };
}

/**
 * Parses the `password:` line emitted on stderr by
 * `security find-generic-password -g`. macOS prints `password: 0x<hex>  "..."`
 * whenever the stored bytes contain non-ASCII, control characters, quotes, or
 * backslashes, and `password: "<ascii>"` for plain printable ASCII — removing
 * the hex-vs-ASCII ambiguity of `security -w`.
 */
export function parseSecurityGenericPasswordStderr(stderr: Buffer): Buffer | null {
  const lines = stderr.toString("utf8").split(/\r?\n/);
  for (const line of lines) {
    if (line === "password:") return Buffer.alloc(0);
    if (!line.startsWith("password: ")) continue;
    const value = line.slice("password: ".length);
    if (value === "" || value === '""') return Buffer.alloc(0);
    if (value.startsWith("0x")) {
      const match = /^0x([0-9a-fA-F]*)(?:\s|$)/.exec(value);
      if (!match || match[1]!.length % 2 !== 0) return null;
      return Buffer.from(match[1]!, "hex");
    }
    if (value.startsWith('"') && value.endsWith('"') && value.length >= 2) {
      return Buffer.from(value.slice(1, -1), "utf8");
    }
    return null;
  }
  return null;
}

type WrittenOverflowSlot = {
  service: string;
  written: Buffer;
};

function extractOverflowPointerKey(jsonBuf: Buffer): { slot?: string; key?: string } | null {
  try {
    const parsed = JSON.parse(jsonBuf.toString("utf8")) as Record<string, unknown>;
    const ptr = parsed?.keychainOverflow;
    if (!ptr || typeof ptr !== "object" || Array.isArray(ptr)) return null;
    const rec = ptr as Record<string, unknown>;
    return {
      ...(typeof rec.slot === "string" ? { slot: rec.slot } : {}),
      ...(typeof rec.key === "string" ? { key: rec.key } : {}),
    };
  } catch {
    return null;
  }
}

/**
 * Conservative guard before deleting staged overflow slots: returns `false`
 * only when we can prove no installed main item at `newService` requires
 * `oldSecret`'s overflow parts. Any matching main item, matching overflow
 * pointer key, or unrecognized/unreadable main state returns `true` (preserve).
 */
function mainItemMayReferenceStagedOverflow(
  currentMainRaw: Buffer | null,
  oldSecret: Buffer,
  expectedBrokenRaw?: Buffer,
): boolean {
  if (currentMainRaw === null) return false;
  const decoded = decodeKeychainSecret(currentMainRaw);
  if (decoded === null) {
    // Only provably unused when the destination still holds the exact broken v1 bytes we started with.
    return !(expectedBrokenRaw && Buffer.compare(currentMainRaw, expectedBrokenRaw) === 0);
  }
  if (Buffer.compare(decoded, oldSecret) === 0) return true;
  const oldPtr = extractOverflowPointerKey(oldSecret);
  const currentPtr = extractOverflowPointerKey(decoded);
  if (currentPtr && oldPtr && currentPtr.key && oldPtr.key && currentPtr.key === oldPtr.key) {
    return true;
  }
  if (currentPtr && !currentPtr.key) return true;
  return false;
}

type RollbackOutcome = "cleaned" | "preserved" | "failed";

/**
 * Reverts newly created overflow slots staged by an aborted or timed-out carry,
 * running under its own bounded cleanup budget so an expired forward deadline
 * never leaves provably unused slots orphaned.
 *
 * Conservative when state cannot be known: reads `newService` first and
 * preserves every already-verified overflow slot if the cleanup read is
 * inconclusive (`KeychainDidNotAnswer`) or if an installed main item may
 * reference them (e.g., `writeAndVerifyJson`'s write landed before read-back
 * timed out, or another process installed `oldSecret`). Only removes a slot
 * that still holds the exact bytes we wrote.
 *
 * Returns `"failed"` whenever a Keychain read or delete during cleanup fails
 * so callers can report the cleanup failure (sanitized counts only) instead of
 * conflating it with a clean rollback.
 */
function rollbackOverflowSlotsIfMainUnused(
  newService: string,
  oldSecret: Buffer,
  account: string,
  writtenSlots: readonly WrittenOverflowSlot[],
  options: { keychainPath?: string; expectedBrokenRaw?: Buffer; onRollbackFailed?: () => void } = {},
): RollbackOutcome {
  if (writtenSlots.length === 0) return "cleaned";
  const rollbackKeychain = keychainForRun(Date.now() + ROLLBACK_BUDGET_MS, options.keychainPath);
  let currentMainRaw: Buffer | null;
  try {
    currentMainRaw = rollbackKeychain.read(newService, account);
  } catch (error) {
    if (error instanceof KeychainDidNotAnswer) {
      // Inconclusive cleanup read: preserve staged slots and report cleanup failure.
      options.onRollbackFailed?.();
      return "failed";
    }
    throw error;
  }
  if (mainItemMayReferenceStagedOverflow(currentMainRaw, oldSecret, options.expectedBrokenRaw)) {
    return "preserved";
  }
  let anyFailed = false;
  for (let i = writtenSlots.length - 1; i >= 0; i -= 1) {
    const slot = writtenSlots[i]!;
    try {
      const current = rollbackKeychain.readRaw(slot.service, account);
      if (current === null || Buffer.compare(current, slot.written) !== 0) continue;
      rollbackKeychain.remove(slot.service, account);
    } catch (error) {
      if (error instanceof KeychainDidNotAnswer) {
        anyFailed = true;
        continue;
      }
      throw error;
    }
  }
  if (anyFailed) {
    options.onRollbackFailed?.();
    return "failed";
  }
  return "cleaned";
}

function copyOverflowSlots(
  keychain: ReturnType<typeof keychainForRun>,
  oldService: string,
  newService: string,
  oldSecret: Buffer,
  account: string,
  mainStillExpected: () => boolean,
  rollbackOptions: { keychainPath?: string; expectedBrokenRaw?: Buffer; onRollbackFailed?: () => void } = {},
): { wroteAny: boolean; aborted: boolean; writtenSlots: WrittenOverflowSlot[] } {
  const writtenSlots: WrittenOverflowSlot[] = [];
  try {
    for (const slot of OVERFLOW_SLOTS) {
      const expected = keychain.readRaw(`${oldService}-overflow-${slot}`, account);
      if (expected === null) continue;
      if (!mainStillExpected()) {
        rollbackOverflowSlotsIfMainUnused(newService, oldSecret, account, writtenSlots, rollbackOptions);
        return { wroteAny: false, aborted: true, writtenSlots: [] };
      }
      const to = `${newService}-overflow-${slot}`;
      const existingOverflow = keychain.readRaw(to, account);
      if (existingOverflow !== null) {
        // Identical bytes already present: nothing to write.
        if (Buffer.compare(existingOverflow, expected) === 0) continue;
        // Never delete or replace an existing non-matching overflow slot:
        // macOS Keychain has no compare-and-delete and overflow bytes are
        // opaque (a concurrent sign-in writes overflow slots before the main
        // item). Preserve destination credentials and leave recovery available.
        rollbackOverflowSlotsIfMainUnused(newService, oldSecret, account, writtenSlots, rollbackOptions);
        return { wroteAny: false, aborted: true, writtenSlots: [] };
      }
      const wrote = keychain.createAndVerifyRaw(to, account, expected, {
        mainStillExpected,
        onCreated: () => {
          writtenSlots.push({ service: to, written: expected });
        },
      });
      if (!wrote) {
        rollbackOverflowSlotsIfMainUnused(newService, oldSecret, account, writtenSlots, rollbackOptions);
        return { wroteAny: false, aborted: true, writtenSlots: [] };
      }
    }
    if (writtenSlots.length > 0 && !mainStillExpected()) {
      rollbackOverflowSlotsIfMainUnused(newService, oldSecret, account, writtenSlots, rollbackOptions);
      return { wroteAny: false, aborted: true, writtenSlots: [] };
    }
    return { wroteAny: writtenSlots.length > 0, aborted: false, writtenSlots };
  } catch (error) {
    if (writtenSlots.length > 0) {
      rollbackOverflowSlotsIfMainUnused(newService, oldSecret, account, writtenSlots, rollbackOptions);
    }
    throw error;
  }
}

/** True when a decoded Claude Keychain JSON object directly carries an OAuth access token. */
function hasDirectClaudeAccessToken(jsonBuf: Buffer): boolean {
  try {
    const parsed = JSON.parse(jsonBuf.toString("utf8")) as Record<string, unknown>;
    const oauth = parsed.claudeAiOauth && typeof parsed.claudeAiOauth === "object" && !Array.isArray(parsed.claudeAiOauth)
      ? (parsed.claudeAiOauth as Record<string, unknown>)
      : parsed;
    return typeof oauth.accessToken === "string" && oauth.accessToken.length > 0
      || typeof oauth.access_token === "string" && oauth.access_token.length > 0;
  } catch {
    return false;
  }
}

/** `failed`: the run stopped at a call that failed; what it copied before that stays. No paths: this goes to logs. */
export type ClaudeKeychainCarryResult = {
  carried: number;
  repaired: number;
  failed: boolean;
  /** Number of rollback cleanup attempts that failed to complete due to a Keychain error/timeout. */
  rollbackFailed?: number;
};

/**
 * After the home moved from `oldHome` to `newHome`: copies each DAEX Claude
 * account's Keychain login to the name its new folder path gives, overflow
 * items first, verifying every written item by reading it back. Also repairs
 * an existing new-name item that was saved cut off / unreadable when the old
 * item still holds a good login, without ever overwriting a working login or a
 * newer sign-in. Stops at the first call that fails. macOS only; elsewhere
 * Claude keeps its login in a file inside the folder, which moved with it.
 */
export function carryClaudeKeychainLogins(
  oldHome: string,
  newHome: string,
  deadline = Date.now() + RUN_BUDGET_MS,
  options: ClaudeKeychainCarryOptions = {},
): ClaudeKeychainCarryResult {
  const result: ClaudeKeychainCarryResult = { carried: 0, repaired: 0, failed: false };
  if (process.platform !== "darwin") return result;
  const keychain = keychainForRun(deadline, options.keychainPath);
  const account = claudeKeychainAccountName();
  const noteRollbackFailed = (): void => {
    result.rollbackFailed = (result.rollbackFailed ?? 0) + 1;
  };
  try {
    for (const folder of candidateFolders(path.join(newHome, "provider-homes"))) {
      const oldService = claudeKeychainServiceName(path.join(oldHome, path.relative(newHome, folder)));
      const newService = claudeKeychainServiceName(folder);
      if (oldService === newService) continue;

      const existingNewRaw = keychain.read(newService, account);
      const existingNewDecoded = existingNewRaw ? decodeKeychainSecret(existingNewRaw) : null;

      // A working login (or newer sign-in) under the new name is never touched.
      if (existingNewDecoded && hasDirectClaudeAccessToken(existingNewDecoded)) continue;

      const oldRaw = keychain.read(oldService, account);
      const oldSecret = oldRaw ? decodeKeychainSecret(oldRaw) : null;
      if (!oldSecret) continue;

      // If the new item is already valid JSON (for example an overflow pointer
      // or a newer login without a direct token), only repair missing/truncated
      // overflow slots when the new main item is an exact copy of the old one.
      if (existingNewDecoded) {
        if (Buffer.compare(existingNewDecoded, oldSecret) !== 0) continue;
        const mainStillMatchesOld = (): boolean => {
          const current = keychain.read(newService, account);
          const decoded = current ? decodeKeychainSecret(current) : null;
          return decoded !== null && Buffer.compare(decoded, oldSecret) === 0;
        };
        const overflow = copyOverflowSlots(
          keychain,
          oldService,
          newService,
          oldSecret,
          account,
          mainStillMatchesOld,
          { keychainPath: options.keychainPath, onRollbackFailed: noteRollbackFailed },
        );
        if (!overflow.aborted && overflow.wroteAny) {
          result.carried += 1;
          result.repaired += 1;
        }
        continue;
      }

      // Either the new item is missing, or it exists but is truncated/unreadable
      // (e.g. cut off by the v1 `security -i` line limit). Copy missing overflow
      // items first (strictly create-if-absent) so a reader never sees a pointer
      // with missing parts — while re-checking the main item and rolling back
      // newly staged old overflow bytes under a bounded cleanup budget ONLY
      // when we can prove no installed main item requires them.
      const replacingBroken = existingNewRaw !== null;
      const rollbackOptions = {
        keychainPath: options.keychainPath,
        ...(existingNewRaw !== null ? { expectedBrokenRaw: existingNewRaw } : {}),
        onRollbackFailed: noteRollbackFailed,
      };
      const mainStillExpected = (): boolean => {
        const current = keychain.read(newService, account);
        if (!replacingBroken) return current === null;
        return current !== null
          && Buffer.compare(current, existingNewRaw!) === 0
          && decodeKeychainSecret(current) === null;
      };
      const overflow = copyOverflowSlots(
        keychain,
        oldService,
        newService,
        oldSecret,
        account,
        mainStillExpected,
        rollbackOptions,
      );
      if (overflow.aborted) continue;
      let wrote: boolean;
      try {
        wrote = keychain.writeAndVerifyJson(newService, account, oldSecret, {
          replace: replacingBroken,
          ...(existingNewRaw !== null ? { expectedBrokenRaw: existingNewRaw } : {}),
        });
      } catch (error) {
        if (overflow.writtenSlots.length > 0) {
          rollbackOverflowSlotsIfMainUnused(newService, oldSecret, account, overflow.writtenSlots, rollbackOptions);
        }
        throw error;
      }
      if (!wrote) {
        rollbackOverflowSlotsIfMainUnused(newService, oldSecret, account, overflow.writtenSlots, rollbackOptions);
        continue;
      }
      result.carried += 1;
      if (replacingBroken) result.repaired += 1;
    }
  } catch (error) {
    if (!(error instanceof KeychainDidNotAnswer)) throw error;
    result.failed = true;
  }
  return result;
}

type CarryMarker = { version?: number; state: "trying" | "done" | "gave-up"; attempts: number };

/**
 * The marker, or null when there is none (or when it was written by an older
 * carry version that needs the v2 repair pass). An unreadable file counts as
 * finished so a broken filesystem never loops.
 */
function readMarker(marker: string): CarryMarker | null {
  let text: string;
  try {
    text = fs.readFileSync(marker, "utf8");
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT" ? null : { version: CLAUDE_KEYCHAIN_CARRY_VERSION, state: "done", attempts: 0 };
  }
  try {
    const parsed = JSON.parse(text) as Partial<CarryMarker>;
    if (parsed.version !== CLAUDE_KEYCHAIN_CARRY_VERSION) return null;
    if (parsed.state === "trying" && typeof parsed.attempts === "number") {
      return { version: CLAUDE_KEYCHAIN_CARRY_VERSION, state: "trying", attempts: parsed.attempts };
    }
    return {
      version: CLAUDE_KEYCHAIN_CARRY_VERSION,
      state: parsed.state === "gave-up" ? "gave-up" : "done",
      attempts: Number(parsed.attempts) || 0,
    };
  } catch {
    return { version: CLAUDE_KEYCHAIN_CARRY_VERSION, state: "done", attempts: 0 };
  }
}

function writeMarker(marker: string, record: CarryMarker & { carried?: number; repaired?: number }): boolean {
  try {
    fs.mkdirSync(path.dirname(marker), { recursive: true });
    fs.writeFileSync(
      marker,
      JSON.stringify({ ...record, version: CLAUDE_KEYCHAIN_CARRY_VERSION, at: new Date().toISOString() }),
    );
    return true;
  } catch {
    return false;
  }
}

export type ClaudeKeychainCarryOnce = {
  carried: number;
  repaired: number;
  state: CarryMarker["state"];
  attempts: number;
  rollbackFailed?: number;
};

/**
 * The carry, at most {@link MAX_CARRY_ATTEMPTS} times per home: at the start
 * that moved it, at later starts on a home that moved without it, or once more
 * to repair computers whose v1 carry left a truncated item. A marker in the
 * home's `cache/` counts the attempts before each run, so a start killed inside
 * a hung call still counts; once the v2 carry is done or gave up, a start costs
 * one file read. A marker that cannot be written means no run. macOS only.
 */
export function carryClaudeKeychainLoginsOnce(
  oldHome: string,
  newHome: string,
  options: ClaudeKeychainCarryOptions = {},
): ClaudeKeychainCarryOnce | null {
  if (process.platform !== "darwin") return null;
  const marker = path.join(newHome, "cache", DONE_MARKER);
  const previous = readMarker(marker);
  if (previous && previous.state !== "trying") return null;
  const attempts = (previous?.attempts ?? 0) + 1;
  if (attempts > MAX_CARRY_ATTEMPTS) {
    writeMarker(marker, { state: "gave-up", attempts: attempts - 1 });
    return { carried: 0, repaired: 0, state: "gave-up", attempts: attempts - 1 };
  }
  if (!writeMarker(marker, { state: "trying", attempts })) return null;
  const result = carryClaudeKeychainLogins(oldHome, newHome, Date.now() + RUN_BUDGET_MS, options);
  const attemptFailed = result.failed || (result.rollbackFailed ?? 0) > 0;
  const state = !attemptFailed ? "done" : attempts >= MAX_CARRY_ATTEMPTS ? "gave-up" : "trying";
  writeMarker(marker, {
    state,
    attempts,
    carried: result.carried,
    ...(result.repaired ? { repaired: result.repaired } : {}),
  });
  return {
    carried: result.carried,
    repaired: result.repaired,
    state,
    attempts,
    ...(result.rollbackFailed ? { rollbackFailed: result.rollbackFailed } : {}),
  };
}
