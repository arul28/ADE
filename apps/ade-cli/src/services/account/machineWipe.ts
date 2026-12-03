import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ADE_DIR_NAMES, machineAdeHomeHoldsState } from "../../../../desktop/src/shared/adeDirNames";
import { DESKTOP_APP_RECORD_FILE } from "../../../../desktop/src/main/services/native/nativeHelperPaths";
import {
  MACHINE_WIPE_DESKTOP_FILE,
  MACHINE_WIPE_MARKER_FILE,
  readMachineWipeDesktopRecord,
  type MachineWipeGap,
  type MachineWipeMarker,
} from "../../../../desktop/src/shared/machineWipe";
import { writeTextAtomic } from "../../../../desktop/src/main/services/shared/utils";
import {
  readAppliedState,
  removeApplied,
  type AppliedEntry,
} from "../../../../desktop/src/main/services/providerLogins/providerLoginApply";
import { claudeKeychainServiceName } from "../../../../desktop/src/main/services/ai/providerCredentialSources";
import { candidateFolders as claudeConfigFolders } from "../projects/claudeKeychainCarry";

/**
 * Runs "Sign out and wipe" on THIS computer, after the account server told
 * it, on its own register call, that another computer of the account asked
 * for it (`apps/account-directory/src/machineWipes.ts`).
 *
 * The server already revoked this computer, so nothing here is the security
 * boundary. This removes what the computer still holds, under rules that put
 * never deleting the person's files ahead of deleting everything:
 *
 * - Allowlist only. In a project's DAEX folder only the entries DAEX writes
 *   (`DAEX_PROJECT_ENTRIES`) go, minus anything git tracks, minus anything
 *   holding a `.git`. Lane `worktrees`, `remote-work` (worktrees with unpushed
 *   agent commits), templates, skills and anything unknown are never touched.
 * - Never follow a link. A linked DAEX folder is never entered; links inside
 *   are removed as links. What that leaves is reported as a gap.
 * - Delete only on the first sweep. The wiping brain sweeps, and the first
 *   start after it sweeps once more (before DAEX can be used again). After
 *   that nothing is ever deleted: whatever is left is reported, because the
 *   person may have signed back in and made new data.
 * - Only a recognised DAEX home, never the user's home or a filesystem root.
 * - The keychain items every DAEX install shares go only when this is the
 *   only DAEX home on the computer. DAEX's own Claude account items (named
 *   after their folders in this home) always go.
 *
 * What could not be removed travels with the receipt as gaps
 * (`MachineWipeGap`), so the account shows "wiped, with items left" rather
 * than a clean claim. Provider sign-ins made outside DAEX (`~/.claude`,
 * `~/.codex`, …) are the person's, and stay.
 */

/**
 * The entries DAEX itself writes in a project's DAEX folder (its layout's
 * local state). Nothing else there is DAEX's to delete. Not here, on purpose:
 * `worktrees`, `remote-work`, `templates`, `skills`, `workflows`,
 * `project-icons`, `ade.yaml`, `.gitignore`.
 */
export const DAEX_PROJECT_ENTRIES = [
  "agents",
  "artifacts",
  "attachments",
  "cache",
  "context",
  "cto",
  "history",
  "local.secret.yaml",
  "local.yaml",
  "reflections",
  "secrets",
  "transcripts",
  "ade.sock",
];
/** `ade.db` and its side files (`ade.db-wal`, `ade.db.compat.json`, backups). */
const PROJECT_DB_PREFIX = "ade.db";
/**
 * When git cannot answer (dubious ownership, a broken repository), only what
 * no project ever commits goes: these folders, and the files matched by
 * `isNeverCommittedFile`. Every other DAEX folder stays, reported.
 */
const NEVER_COMMITTED_FOLDERS = ["secrets", "cache"];

/** `ade.db*`, `ade.sock`, `local.yaml`, `local.secret.yaml`: machine-local files no project commits. */
function isNeverCommittedFile(key: string): boolean {
  return key.startsWith(PROJECT_DB_PREFIX) || key === "ade.sock" || key === "local.yaml" || key === "local.secret.yaml";
}

/** Machine-home entries a wipe keeps: installed program files and lane code, not data. */
const KEPT_HOME_ENTRIES = [MACHINE_WIPE_MARKER_FILE, MACHINE_WIPE_DESKTOP_FILE, "tools", "bin", "sock", "worktrees"];
/** Kept inside `<home>/runtime`: the running brain's own lock. */
const KEPT_RUNTIME_ENTRIES = ["brain-run"];

/**
 * Keychain items every DAEX install on this Mac shares (the same list
 * `daex reset` clears, minus Electron's Safe Storage key).
 */
export const DAEX_SHARED_KEYCHAIN_SERVICES = [
  "com.ade.desktop.api-keys.v1",
  "com.ade.runtime.credentials.file-store-key.v1",
  "com.ade.runtime.credentials.v1",
] as const;
/** Claude Code's overflow items for one login (`<name>-overflow-<slot>`). */
const CLAUDE_OVERFLOW_SLOTS = ["a", "b"];

/** Runs one program and answers its exit status (null when it could not run or timed out). */
export type MachineWipeCommandRunner = (command: string, args: string[]) => { status: number | null };

/**
 * The real runner, for production only. The wipe never defaults to it: every
 * caller passes a runner on purpose, so a test that forgets one fails to
 * compile instead of reaching this computer's keychain.
 */
export const systemCommandRunner: MachineWipeCommandRunner = (command, args) => {
  const result = spawnSync(command, args, { stdio: "ignore", timeout: 10_000, windowsHide: true });
  return { status: result.error || result.signal ? null : result.status };
};

export type MachineWipeDeps = {
  /** This install's DAEX home (`~/.daex`, `~/.daex-alpha`). */
  adeHome: string;
  platform: NodeJS.Platform;
  /** The user's home folder (`os.homedir()`), never swept. */
  userHome: string;
  /** Every other DAEX home on this computer that holds state (another channel or spelling). */
  otherDaexHomes: () => string[];
  /** Every project root this computer knows; throws when the list cannot be read. */
  projectRoots: () => string[];
  /** Base64 Ed25519 signature over `message` with this computer's identity key. */
  signReceipt: (message: string) => string | null;
  /** Sign out of the DAEX account here. */
  signOut: () => void;
  /** POST the receipt; true when the server took it. */
  sendReceipt: (receipt: NonNullable<MachineWipeMarker["receipt"]>, gaps: MachineWipeGap[]) => Promise<boolean>;
  /** Runs the OS credential deletes (`security` on macOS). Required, never defaulted. */
  run: MachineWipeCommandRunner;
  logger: { info(event: string, meta?: Record<string, unknown>): void; warn(event: string, meta?: Record<string, unknown>): void };
  now?: () => number;
};

/** The bytes the computer signs. Kept in step with `machineWipeReceiptMessage` in the account directory. */
export function machineWipeReceiptMessage(machineKey: string, nonce: string): string {
  return `daex-machine-wipe-receipt-v1\n${machineKey}\n${nonce}`;
}

/** `security` exits 44 (errSecItemNotFound) once a service has no item left. */
const MACOS_ITEM_NOT_FOUND = 44;

// ---------------------------------------------------------------------------
// File-system primitives
// ---------------------------------------------------------------------------

/** A name as the file system usually compares it: Windows and macOS ignore case. */
function nameKey(name: string, platform: NodeJS.Platform): string {
  return platform === "win32" || platform === "darwin" ? name.toLowerCase() : name;
}

function keySet(names: readonly string[], platform: NodeJS.Platform): Set<string> {
  return new Set(names.map((name) => nameKey(name, platform)));
}

function lstatOrNull(target: string): fs.Stats | null | "unreadable" {
  try {
    return fs.lstatSync(target);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    return code === "ENOENT" || code === "ENOTDIR" ? null : "unreadable";
  }
}

/** A folder's entries; [] when it does not exist, null when it exists and cannot be read. */
function listDir(dir: string): string[] | null {
  try {
    return fs.readdirSync(dir);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    return code === "ENOENT" || code === "ENOTDIR" ? [] : null;
  }
}

function isRealDirectory(stat: fs.Stats | null | "unreadable"): stat is fs.Stats {
  return Boolean(stat && stat !== "unreadable" && stat.isDirectory() && !stat.isSymbolicLink());
}

/**
 * Removes one path without ever following a link: a link (or a Windows
 * junction, which `lstat` reports as one) is unlinked itself; a real folder
 * is removed recursively (Node's `rm` unlinks links inside it, never their
 * targets). Answers false when something is left.
 */
function removePath(target: string, platform: NodeJS.Platform): boolean {
  const stat = lstatOrNull(target);
  if (stat === null) return true;
  if (stat === "unreadable") return false;
  try {
    if (stat.isSymbolicLink()) {
      try {
        fs.unlinkSync(target);
      } catch (error) {
        // A Windows directory junction is removed with rmdir (it is empty to the OS).
        if (platform !== "win32") throw error;
        fs.rmdirSync(target);
      }
      return true;
    }
    fs.rmSync(target, {
      recursive: true,
      force: true,
      // Windows lets go of a file only when its last handle closes.
      ...(platform === "win32" ? { maxRetries: 20, retryDelay: 250 } : { maxRetries: 2, retryDelay: 100 }),
    });
    return true;
  } catch {
    return false;
  }
}

/** Whether a real folder holds a `.git` (folder or file) anywhere below it. Links are not entered. */
function containsGit(dir: string): boolean | "unreadable" {
  const stack = [dir];
  let visited = 0;
  while (stack.length > 0) {
    const current = stack.pop()!;
    const entries = listDir(current);
    if (entries === null) return "unreadable";
    for (const entry of entries) {
      if (entry.toLowerCase() === ".git") return true;
      const child = path.join(current, entry);
      const stat = lstatOrNull(child);
      if (stat === "unreadable") return "unreadable";
      if (isRealDirectory(stat)) stack.push(child);
      // A folder this large is not DAEX's to walk forever; treat it as unsafe.
      if (++visited > 200_000) return "unreadable";
    }
  }
  return false;
}

/** True when `candidate` is the filesystem root, `userHome`, or a folder holding `userHome`. */
function isProtectedFolder(candidate: string, userHome: string, platform: NodeJS.Platform): boolean {
  const resolved = path.resolve(candidate);
  if (resolved === path.parse(resolved).root) return true;
  const home = nameKey(path.resolve(userHome), platform);
  const key = nameKey(resolved, platform);
  return key === home || home.startsWith(`${key}${path.sep}`);
}

// ---------------------------------------------------------------------------
// Projects
// ---------------------------------------------------------------------------

/**
 * What git tracks below a DAEX folder, relative to it (`/` separated), and
 * every folder above those files. `-C <dir>` asks whichever repository holds
 * the folder: the project's, or the folder's own when it is a repository or
 * submodule. Empty sets when the folder is in no repository; null when git
 * cannot answer.
 */
function gitTrackedBelow(dir: string, platform: NodeJS.Platform): { files: Set<string>; dirs: Set<string> } | null {
  const result = spawnSync("git", ["-C", dir, "ls-files", "-z"], {
    encoding: "utf8",
    timeout: 10_000,
    windowsHide: true,
    maxBuffer: 16 * 1024 * 1024,
  });
  const files = new Set<string>();
  const dirs = new Set<string>();
  if (result.error) return null;
  if (result.status !== 0) {
    // Only git's own "no repository here" means nothing is tracked. Anything
    // else (a broken gitdir pointer, dubious ownership) is "cannot answer".
    return /not a git repository \(or any of the parent directories\)/i.test(result.stderr ?? "") ? { files, dirs } : null;
  }
  for (const file of result.stdout.split("\0")) {
    if (!file) continue;
    const key = nameKey(file, platform);
    files.add(key);
    const parts = key.split("/");
    for (let depth = 1; depth < parts.length; depth += 1) dirs.add(parts.slice(0, depth).join("/"));
  }
  return { files, dirs };
}

type Sweep = { gaps: Set<MachineWipeGap> };

/**
 * Inside one allowlisted entry that git tracks part of: removes the untracked
 * files and keeps each tracked one (a committed `transcripts/README.md` stays,
 * the private chats beside it go). Never enters a link.
 */
function sweepUntracked(
  dir: string,
  below: string,
  tracked: { files: Set<string>; dirs: Set<string> },
  platform: NodeJS.Platform,
  sweep: Sweep,
): void {
  const entries = listDir(dir);
  if (entries === null) {
    sweep.gaps.add("unreadable_folder");
    return;
  }
  for (const entry of entries) {
    const key = nameKey(`${below}/${entry}`, platform);
    if (tracked.files.has(key)) continue;
    const target = path.join(dir, entry);
    if (tracked.dirs.has(key) && isRealDirectory(lstatOrNull(target))) {
      sweepUntracked(target, key, tracked, platform, sweep);
      continue;
    }
    if (!removePath(target, platform)) sweep.gaps.add("held_files");
  }
}

/** Sweeps one of a project's DAEX folders (`.daex` or `.ade`), by the allowlist. */
function sweepProjectAdeDir(root: string, adeDirName: string, platform: NodeJS.Platform, sweep: Sweep): void {
  const adeDir = path.join(root, adeDirName);
  const stat = lstatOrNull(adeDir);
  if (stat === null) return;
  if (stat === "unreadable") {
    sweep.gaps.add("unreadable_folder");
    return;
  }
  if (stat.isSymbolicLink()) {
    // Never entered: a link may lead anywhere (`.daex -> ..`, another
    // repository, the project itself), and a repository may commit one. It
    // stays. A link to the project's other DAEX folder (the rename link) is
    // that folder's pass; any other is reported.
    const leadsToSibling = ADE_DIR_NAMES.some((name) => {
      if (nameKey(name, platform) === nameKey(adeDirName, platform)) return false;
      const sibling = path.join(root, name);
      if (!isRealDirectory(lstatOrNull(sibling))) return false;
      try {
        return fs.realpathSync(adeDir) === fs.realpathSync(sibling);
      } catch {
        return false;
      }
    });
    if (!leadsToSibling) sweep.gaps.add("linked_data_folder");
    return;
  }
  if (!stat.isDirectory()) return;
  const entries = listDir(adeDir);
  if (entries === null) {
    sweep.gaps.add("unreadable_folder");
    return;
  }
  const allowed = keySet(DAEX_PROJECT_ENTRIES, platform);
  const neverCommittedFolders = keySet(NEVER_COMMITTED_FOLDERS, platform);
  const tracked = gitTrackedBelow(adeDir, platform);
  for (const entry of entries) {
    const key = nameKey(entry, platform);
    if (!allowed.has(key) && !key.startsWith(PROJECT_DB_PREFIX)) continue;
    const target = path.join(adeDir, entry);
    const entryStat = lstatOrNull(target);
    if (!entryStat) continue;
    if (entryStat === "unreadable") {
      sweep.gaps.add("unreadable_folder");
      continue;
    }
    if (tracked === null) {
      // Git cannot answer: only what no project commits goes; the rest stays, reported.
      const neverCommitted = entryStat.isDirectory() && !entryStat.isSymbolicLink()
        ? neverCommittedFolders.has(key)
        : isNeverCommittedFile(key);
      if (!neverCommitted) {
        sweep.gaps.add("unverified_project_files");
        continue;
      }
    } else if (tracked.files.has(key)) {
      continue;
    }
    if (entryStat.isSymbolicLink()) {
      if (!removePath(target, platform)) sweep.gaps.add("held_files");
      continue;
    }
    if (entryStat.isDirectory()) {
      const git = containsGit(target);
      if (git !== false) {
        sweep.gaps.add(git === true ? "nested_git" : "unreadable_folder");
        continue;
      }
      if (tracked?.dirs.has(key)) {
        sweepUntracked(target, key, tracked, platform, sweep);
        continue;
      }
    }
    if (!removePath(target, platform)) sweep.gaps.add("held_files");
  }
}

function sweepProjects(roots: readonly string[], deps: Pick<MachineWipeDeps, "platform" | "userHome">, sweep: Sweep): void {
  for (const root of roots) {
    if (isProtectedFolder(root, deps.userHome, deps.platform)) {
      sweep.gaps.add("unsafe_project_root");
      continue;
    }
    // A project folder that is not there (an unplugged drive, a network
    // share) may still hold DAEX data somewhere: report it, never claim it.
    const rootStat = lstatOrNull(root);
    if (rootStat === null || rootStat === "unreadable") {
      sweep.gaps.add("unreachable_project");
      continue;
    }
    for (const name of ADE_DIR_NAMES) sweepProjectAdeDir(root, name, deps.platform, sweep);
  }
}

// ---------------------------------------------------------------------------
// The home
// ---------------------------------------------------------------------------

/**
 * A folder the wipe may sweep as a DAEX home: named like one (`.daex`,
 * `.ade`, `.daex-alpha`, …), never the user's home, a folder holding it, or
 * a filesystem root.
 */
function isRecognisedHomeName(adeHome: string, userHome: string, platform: NodeJS.Platform): boolean {
  const real = realPathOr(adeHome);
  if (isProtectedFolder(real, userHome, platform) || isProtectedFolder(adeHome, userHome, platform)) return false;
  if (!/^\.(daex|ade)(-[a-z0-9._-]+)?$/i.test(path.basename(real))) return false;
  // Never inside a repository, at any depth, and never a repository itself:
  // `ADE_HOME=<repo>/.daex` (or a link to `<repo>/nested/.daex`) would
  // otherwise sweep a project's files with no git checks.
  for (let dir = real; ; dir = path.dirname(dir)) {
    if (fs.existsSync(path.join(dir, ".git"))) return false;
    if (path.dirname(dir) === dir) break;
  }
  return true;
}

/**
 * The home's contents are a machine home's, not a project's data folder: a
 * project folder holds `ade.db` and never `projects.json`, which every
 * machine home has (an old machine home can hold an `ade.db` too).
 */
function holdsMachineHomeState(adeHome: string): boolean {
  if (!machineAdeHomeHoldsState(adeHome)) return false;
  return !(fs.existsSync(path.join(adeHome, "ade.db")) && !fs.existsSync(path.join(adeHome, "projects.json")));
}

function realPathOr(target: string): string {
  try {
    return fs.realpathSync(target);
  } catch {
    return path.resolve(target);
  }
}

/** Sweeps the home; false when it cannot be listed. */
function sweepHome(deps: Pick<MachineWipeDeps, "adeHome" | "platform">, keep: readonly string[], sweep: Sweep): boolean {
  const kept = keySet([...KEPT_HOME_ENTRIES, ...keep], deps.platform);
  const keptRuntime = keySet(KEPT_RUNTIME_ENTRIES, deps.platform);
  const entries = listDir(deps.adeHome);
  if (entries === null) return false;
  for (const entry of entries) {
    const key = nameKey(entry, deps.platform);
    if (kept.has(key)) continue;
    const target = path.join(deps.adeHome, entry);
    if (key === "runtime" && isRealDirectory(lstatOrNull(target))) {
      const inner = listDir(target);
      if (inner === null) sweep.gaps.add("unreadable_folder");
      for (const name of inner ?? []) {
        if (!keptRuntime.has(nameKey(name, deps.platform)) && !removePath(path.join(target, name), deps.platform)) sweep.gaps.add("held_files");
      }
      continue;
    }
    if (!removePath(target, deps.platform)) sweep.gaps.add("held_files");
  }
  return true;
}

// ---------------------------------------------------------------------------
// Records the wipe needs, and the keychain
// ---------------------------------------------------------------------------

const CARRIED_SIGN_INS_DIR = "provider-logins";
const PROJECT_LIST_FILE = "projects.json";

function readCarriedSignIns(adeHome: string): AppliedEntry[] | "unreadable" {
  const state = readAppliedState(adeHome);
  if (state) return Object.values(state.applied);
  return fs.existsSync(path.join(adeHome, CARRIED_SIGN_INS_DIR, "applied.json")) ? "unreadable" : [];
}

function readProjectRoots(projectRoots: () => string[], logger: MachineWipeDeps["logger"]): string[] | "unreadable" {
  try {
    return [...new Set(projectRoots().filter((root) => typeof root === "string" && root.trim()))];
  } catch (error) {
    logger.warn("account.machine_wipe_projects_unreadable", { error: error instanceof Error ? error.message : String(error) });
    return "unreadable";
  }
}

/**
 * Codex, Pi, Kimi, Qwen, OpenCode, Antigravity, Copilot: each sign-in DAEX
 * copied in from the account goes while it is still the file DAEX wrote, as a
 * DAEX sign-out does. A login the person made or changed since stays.
 * Answers how many could not be removed.
 */
async function removeCarriedSignIns(entries: readonly AppliedEntry[]): Promise<number> {
  let failed = 0;
  for (const entry of entries) {
    try {
      await removeApplied(entry);
    } catch {
      failed += 1;
    }
  }
  return failed;
}

/**
 * The keychain items of DAEX's own Claude accounts, named after their folders
 * in this home (`Claude Code-credentials-<hash>`), under both spellings of the
 * home (`~/.ade` and `~/.daex`), and their overflow parts. Read before the
 * home sweep removes the folders. These are this home's alone.
 */
function claudeAccountKeychainServices(adeHome: string, otherHomes: readonly string[]): string[] {
  const resolved = path.resolve(adeHome);
  const base = path.basename(resolved);
  const spellings = new Set([resolved]);
  // The other spelling names this home only when it is not a home of its own:
  // during the rename window `~/.ade` and `~/.daex` can be two live installs.
  const others = new Set(otherHomes.map(realPathOr));
  const addSpelling = (candidate: string) => {
    if (!others.has(realPathOr(candidate)) && !others.has(path.resolve(candidate))) spellings.add(candidate);
  };
  if (/^\.daex/i.test(base)) addSpelling(path.join(path.dirname(resolved), base.replace(/^\.daex/i, ".ade")));
  if (/^\.ade/i.test(base)) addSpelling(path.join(path.dirname(resolved), base.replace(/^\.ade/i, ".daex")));
  const services = new Set<string>();
  for (const folder of claudeConfigFolders(path.join(resolved, "provider-homes"))) {
    const relative = path.relative(resolved, folder);
    for (const home of spellings) {
      const name = claudeKeychainServiceName(path.join(home, relative));
      services.add(name);
      for (const slot of CLAUDE_OVERFLOW_SLOTS) services.add(`${name}-overflow-${slot}`);
    }
  }
  return [...services];
}

/** Deletes every item of each service; true only when each answers "none left". */
function deleteKeychainServices(services: readonly string[], run: MachineWipeCommandRunner): boolean {
  let complete = true;
  for (const service of services) {
    let status: number | null = 0;
    for (let attempt = 0; attempt < 200 && status === 0; attempt += 1) {
      status = run("security", ["delete-generic-password", "-s", service]).status;
    }
    if (status !== MACOS_ITEM_NOT_FOUND) complete = false;
  }
  return complete;
}

// ---------------------------------------------------------------------------
// The marker
// ---------------------------------------------------------------------------

function readMarker(adeHome: string): MachineWipeMarker | null {
  try {
    const parsed = JSON.parse(fs.readFileSync(path.join(adeHome, MACHINE_WIPE_MARKER_FILE), "utf8")) as MachineWipeMarker;
    if (!parsed || parsed.version !== 2) return null;
    return { ...parsed, gaps: Array.isArray(parsed.gaps) ? parsed.gaps : [] };
  } catch {
    return null;
  }
}

/**
 * Saves the brain's progress. The brain is the marker's only writer; the
 * desktop app records its attempt in a file of its own
 * (`MACHINE_WIPE_DESKTOP_FILE`), so neither can overwrite the other's state.
 */
function writeMarker(adeHome: string, marker: MachineWipeMarker, logger: MachineWipeDeps["logger"]): boolean {
  try {
    writeTextAtomic(path.join(adeHome, MACHINE_WIPE_MARKER_FILE), `${JSON.stringify(marker, null, 2)}\n`, { mode: 0o600 });
    return true;
  } catch (error) {
    logger.warn("account.machine_wipe_marker_write_failed", { error: error instanceof Error ? error.message : String(error) });
    return false;
  }
}

function addGaps(marker: MachineWipeMarker, gaps: Iterable<MachineWipeGap>): void {
  marker.gaps = [...new Set([...marker.gaps, ...gaps])];
}

/** The desktop app's attempt for this wipe, or null before it tried. */
function desktopAttempt(adeHome: string, marker: MachineWipeMarker): { cleared: boolean } | null {
  return readMachineWipeDesktopRecord(adeHome, marker.nonce, (file) => fs.readFileSync(file, "utf8"));
}

/** Whether the receipt still waits for the desktop app's one attempt. */
function waitsForDesktop(adeHome: string, marker: MachineWipeMarker): boolean {
  return marker.desktopRequired && desktopAttempt(adeHome, marker) === null;
}

/** The gaps the receipt reports, including the desktop's when its cleanup failed. */
function receiptGaps(adeHome: string, marker: MachineWipeMarker): MachineWipeGap[] {
  const gaps = new Set(marker.gaps);
  if (marker.desktopRequired && desktopAttempt(adeHome, marker)?.cleared === false) gaps.add("desktop_window_data");
  return [...gaps];
}

// ---------------------------------------------------------------------------
// The wipe
// ---------------------------------------------------------------------------

/** Clears the keychain once, on the first sweep only, recording what it could not. */
function clearKeychainOnce(deps: Pick<MachineWipeDeps, "platform" | "run" | "otherDaexHomes">, marker: MachineWipeMarker): void {
  if (marker.keychainDone || deps.platform !== "darwin") {
    marker.keychainDone = true;
    return;
  }
  if (!deleteKeychainServices(marker.claudeKeychainServices, deps.run)) addGaps(marker, ["keychain"]);
  let others: string[];
  try {
    others = deps.otherDaexHomes();
  } catch {
    others = ["unknown"];
  }
  if (others.length > 0 || !marker.homeRecognised) {
    // Another DAEX install on this Mac reads the same items, or this home is
    // not one the wipe trusts: leave them.
    addGaps(marker, ["keychain_shared"]);
  } else if (!deleteKeychainServices(DAEX_SHARED_KEYCHAIN_SERVICES, deps.run)) {
    addGaps(marker, ["keychain"]);
  }
  marker.keychainDone = true;
}

/** Home records kept until they can be read (the wipe still needs them). */
function heldRecords(marker: MachineWipeMarker): string[] {
  return [
    ...(marker.projectListUnreadable ? [PROJECT_LIST_FILE] : []),
    ...(marker.carriedSignInsUnreadable ? [CARRIED_SIGN_INS_DIR] : []),
  ];
}

/**
 * Wipe this computer: the first sweep. Never throws. The marker is written
 * before anything is deleted; without it nothing is deleted, and the next
 * start's heartbeat asks again. The receipt is never sent here: the next
 * start sweeps once more (this brain's chats can still write while it stops).
 */
export async function runMachineWipe(
  deps: MachineWipeDeps,
  wipe: { baseUrl: string; machineKey: string; nonce: string; requestedAt: number | null },
): Promise<MachineWipeMarker | null> {
  const now = deps.now ?? Date.now;
  // The same wipe delivered again (its receipt has not reached the account,
  // or a held file kept it from confirming) is never swept again: the person
  // may be using DAEX here since. Only the receipt is sent.
  const earlier = readMarker(deps.adeHome);
  if (earlier && earlier.nonce === wipe.nonce) {
    deps.logger.info("account.machine_wipe_redelivered", { finalSweepDone: earlier.finalSweepDone });
    if (earlier.finalSweepDone && earlier.receipt && !waitsForDesktop(deps.adeHome, earlier)
      && await deps.sendReceipt(earlier.receipt, receiptGaps(deps.adeHome, earlier)).catch(() => false)) {
      earlier.receipt = null;
      writeMarker(deps.adeHome, earlier, deps.logger);
    }
    return earlier;
  }
  deps.logger.warn("account.machine_wipe_started", { requestedAt: wipe.requestedAt });

  // The receipt, while the identity key still exists.
  let signature: string | null = null;
  try {
    signature = deps.signReceipt(machineWipeReceiptMessage(wipe.machineKey, wipe.nonce));
  } catch (error) {
    deps.logger.warn("account.machine_wipe_receipt_unsigned", { error: error instanceof Error ? error.message : String(error) });
  }
  // What the wipe needs that lives in the home it deletes.
  const listed = readProjectRoots(deps.projectRoots, deps.logger);
  const carried = readCarriedSignIns(deps.adeHome);
  const homeRecognised = isRecognisedHomeName(deps.adeHome, deps.userHome, deps.platform)
    && holdsMachineHomeState(deps.adeHome);
  let otherHomes: string[] | null;
  try {
    otherHomes = deps.otherDaexHomes();
  } catch {
    otherHomes = null;
  }
  let claudeServices: string[] = [];
  try {
    claudeServices = homeRecognised ? claudeAccountKeychainServices(deps.adeHome, otherHomes ?? []) : [];
  } catch {
    claudeServices = [];
  }
  const marker: MachineWipeMarker = {
    version: 2,
    nonce: wipe.nonce,
    wipedAt: now(),
    requestedAt: wipe.requestedAt,
    receipt: { baseUrl: wipe.baseUrl, machineKey: wipe.machineKey, nonce: wipe.nonce, signature: signature ?? "" },
    gaps: homeRecognised ? [] : ["home_not_recognised"],
    homeRecognised,
    finalSweepDone: false,
    resweepProjectRoots: listed === "unreadable" ? [] : listed,
    projectListUnreadable: listed === "unreadable",
    pendingCarriedSignIns: carried === "unreadable" ? [] : carried,
    carriedSignInsUnreadable: carried === "unreadable",
    claudeKeychainServices: claudeServices,
    keychainDone: false,
    desktopRequired: fs.existsSync(path.join(deps.adeHome, "runtime", DESKTOP_APP_RECORD_FILE)),
  };
  if (!writeMarker(deps.adeHome, marker, deps.logger)) {
    deps.logger.warn("account.machine_wipe_aborted", { reason: "marker_unwritable" });
    return null;
  }

  try {
    deps.signOut();
  } catch (error) {
    deps.logger.warn("account.machine_wipe_sign_out_failed", { error: error instanceof Error ? error.message : String(error) });
  }
  // This pass's gaps are not kept: the next start's sweep finds again what is left.
  const sweep: Sweep = { gaps: new Set() };
  await removeCarriedSignIns(marker.pendingCarriedSignIns as AppliedEntry[]);
  sweepProjects(marker.resweepProjectRoots ?? [], deps, sweep);
  if (homeRecognised) sweepHome(deps, heldRecords(marker), sweep);
  clearKeychainOnce(deps, marker);
  writeMarker(deps.adeHome, marker, deps.logger);
  deps.logger.warn("account.machine_wipe_swept", { projects: marker.resweepProjectRoots?.length ?? 0, gapsNow: [...sweep.gaps] });
  return marker;
}

export type MachineWipeResume = "none" | "finished" | "pending" | "blocked" | "unsaved";

/**
 * On each brain start after a wipe.
 *
 * The first one sweeps once more (before DAEX can be used here again) and
 * records what is left as gaps. Every later one deletes nothing: it only
 * sends the receipt, once the desktop app has had its one attempt.
 *
 * "blocked": the first sweep cannot run yet (an unreadable home, project list
 * or record of copied sign-ins); DAEX must not start. "unsaved": it ran but
 * could not be recorded; DAEX must not start either.
 */
export async function finishMachineWipe(deps: FinishMachineWipeDeps): Promise<MachineWipeResume> {
  try {
    return await resumeMachineWipe(deps);
  } catch (error) {
    // Anything unexpected while a wipe is unfinished: DAEX must not start
    // over a home the next start would sweep.
    deps.logger.warn("account.machine_wipe_resume_failed", { error: error instanceof Error ? error.message : String(error) });
    return "blocked";
  }
}

type FinishMachineWipeDeps = Omit<MachineWipeDeps, "signReceipt" | "signOut" | "now"> & {
  /** Sets up what removing a copied sign-in needs (OpenCode's writer); called only when one is pending. */
  prepareCarriedSignInRemoval?: () => Promise<void>;
};

async function resumeMachineWipe(deps: FinishMachineWipeDeps): Promise<MachineWipeResume> {
  const marker = readMarker(deps.adeHome);
  if (!marker) return "none";

  if (!marker.finalSweepDone) {
    if (marker.projectListUnreadable) {
      const listed = readProjectRoots(deps.projectRoots, deps.logger);
      if (listed === "unreadable") return "blocked";
      marker.resweepProjectRoots = [...new Set([...(marker.resweepProjectRoots ?? []), ...listed])];
      marker.projectListUnreadable = false;
    }
    if (marker.carriedSignInsUnreadable) {
      const carried = readCarriedSignIns(deps.adeHome);
      if (carried === "unreadable") return "blocked";
      marker.pendingCarriedSignIns = [...marker.pendingCarriedSignIns, ...carried];
      marker.carriedSignInsUnreadable = false;
    }
    // Saved before the sweep removes the records they came from.
    if (!writeMarker(deps.adeHome, marker, deps.logger)) return "unsaved";

    const sweep: Sweep = { gaps: new Set() };
    if (marker.pendingCarriedSignIns.length > 0) {
      await deps.prepareCarriedSignInRemoval?.().catch(() => undefined);
      if (await removeCarriedSignIns(marker.pendingCarriedSignIns as AppliedEntry[]) > 0) sweep.gaps.add("carried_sign_ins");
      marker.pendingCarriedSignIns = [];
    }
    sweepProjects(marker.resweepProjectRoots ?? [], deps, sweep);
    if (marker.homeRecognised && isRecognisedHomeName(deps.adeHome, deps.userHome, deps.platform)) {
      // An unreadable home cannot be used by DAEX either: sweep it on a later start.
      if (!sweepHome(deps, [], sweep)) return "blocked";
    }
    clearKeychainOnce(deps, marker);
    addGaps(marker, sweep.gaps);
    marker.resweepProjectRoots = null;
    marker.finalSweepDone = true;
    // Unsaved, the disk still says "not swept" and the next start would sweep
    // again over whatever DAEX wrote since.
    if (!writeMarker(deps.adeHome, marker, deps.logger)) return "unsaved";
    deps.logger.info("account.machine_wipe_final_sweep", { gaps: marker.gaps });
  }

  // From here on nothing is deleted. The receipt waits for the desktop app's
  // one attempt to clear its window data, on a home it uses.
  if (!marker.receipt) return "finished";
  if (waitsForDesktop(deps.adeHome, marker)) return "pending";
  if (await deps.sendReceipt(marker.receipt, receiptGaps(deps.adeHome, marker)).catch(() => false)) {
    marker.receipt = null;
    writeMarker(deps.adeHome, marker, deps.logger);
    return "finished";
  }
  return "pending";
}

/**
 * After a resume answered "pending" (the receipt waits for the desktop app's
 * cleanup, which can come long after this brain started): watch the marker
 * and retry when it changes, until the wipe is finished. Event driven (one
 * `fs.watch` on the home, no timer); the retry deletes nothing, since the
 * first sweep is already done. Returns a stop function.
 */
export function watchMachineWipeReceipt(
  adeHome: string,
  retry: () => Promise<MachineWipeResume>,
  logger: MachineWipeDeps["logger"],
): () => void {
  let watcher: fs.FSWatcher | null = null;
  let running = false;
  let again = false;
  const stop = () => {
    watcher?.close();
    watcher = null;
  };
  const attempt = async (): Promise<void> => {
    if (running) {
      again = true;
      return;
    }
    running = true;
    try {
      do {
        again = false;
        const result = await retry().catch(() => "pending" as const);
        if (result !== "pending") {
          stop();
          return;
        }
      } while (again);
    } finally {
      running = false;
    }
  };
  try {
    watcher = fs.watch(adeHome, { persistent: false }, (_event, filename) => {
      // The marker is written through a temp file and a rename: either name counts.
      if (filename == null || String(filename).includes(MACHINE_WIPE_MARKER_FILE.replace(/\.json$/, ""))) void attempt();
    });
    watcher.on("error", () => stop());
  } catch (error) {
    logger.warn("account.machine_wipe_watch_failed", { error: error instanceof Error ? error.message : String(error) });
  }
  return stop;
}

/**
 * Every other DAEX home on this computer that holds state, for
 * `otherDaexHomes`: the default spellings of each channel, and any custom
 * home (`~/.daex-dev`, `~/.ade-something`) found in the user's home folder. A
 * home this cannot see (an `ADE_HOME` elsewhere) is why a home outside the
 * user's home also counts as "maybe another": the caller then leaves the
 * shared keychain items, reported.
 */
export function otherDaexHomesOnThisComputer(adeHome: string, userHome: string, defaultHomes: readonly string[]): string[] {
  const self = realPathOr(adeHome);
  const candidates = new Set(defaultHomes);
  for (const entry of listDir(userHome) ?? []) {
    if (/^\.(daex|ade)(-[a-z0-9._-]+)?$/i.test(entry)) candidates.add(path.join(userHome, entry));
  }
  const out = new Set<string>();
  for (const home of candidates) {
    let real: string;
    try {
      real = fs.realpathSync(home);
    } catch {
      continue;
    }
    if (real !== self && fs.statSync(real).isDirectory() && machineAdeHomeHoldsState(real)) out.add(real);
  }
  // This home is not where a default or custom home is looked for: other
  // installs may exist that this cannot see.
  if (path.dirname(self) !== realPathOr(userHome)) out.add("(unknown: this home is outside the user's home)");
  return [...out];
}

/** The user's home folder, for `userHome`. */
export function wipeUserHome(): string {
  return os.homedir();
}

/** POST the receipt to the account directory. No bearer: this computer signed out. */
export async function postMachineWipeReceipt(
  receipt: NonNullable<MachineWipeMarker["receipt"]>,
  gaps: readonly MachineWipeGap[],
  fetchImpl: typeof fetch = fetch,
): Promise<boolean> {
  try {
    const response = await fetchImpl(
      `${receipt.baseUrl.replace(/\/+$/, "")}/account/machines/${encodeURIComponent(receipt.machineKey)}/wipe-receipt`,
      {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify({ nonce: receipt.nonce, signature: receipt.signature, gaps }),
        redirect: "error",
        signal: AbortSignal.timeout(10_000),
      },
    );
    await response.body?.cancel().catch(() => {});
    // 404: the account forgot the wipe (it was confirmed, or the account is gone). Nothing to retry.
    return response.ok || response.status === 404;
  } catch {
    return false;
  }
}
