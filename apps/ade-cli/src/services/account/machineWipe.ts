import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { ADE_DIR_NAMES, currentProjectAdeDir } from "../../../../desktop/src/shared/adeDirNames";
import { ADE_LAYOUT_DEFINITIONS } from "../../../../desktop/src/shared/adeLayout";
import { DESKTOP_APP_RECORD_FILE } from "../../../../desktop/src/main/services/native/nativeHelperPaths";
import {
  MACHINE_WIPE_MARKER_FILE,
  type MachineWipeMarker,
} from "../../../../desktop/src/shared/machineWipe";
import { writeTextAtomic } from "../../../../desktop/src/main/services/shared/utils";
import {
  readAppliedState,
  removeApplied,
  type AppliedEntry,
} from "../../../../desktop/src/main/services/providerLogins/providerLoginApply";

/**
 * Runs "Sign out and wipe" on THIS computer, after the account server told
 * it, on its own register call, that another computer of the account asked
 * for it (`apps/account-directory/src/machineWipes.ts`).
 *
 * The server already revoked this computer before it heard anything, so
 * nothing here is the security boundary; this is the part that removes what
 * the computer still holds. In order:
 *
 * 1. Sign the receipt with the machine identity key, before that key goes.
 * 2. Sign out of the DAEX account (drops the token, and every pairing the
 *    account owns, in memory and on disk).
 * 3. Delete DAEX's own data: the machine home (`~/.daex`) except the installed
 *    tools, and in every project only DAEX's local files (chats, sessions, CTO
 *    memory, secrets, caches). Never a project's own files, its git data, its
 *    committed DAEX files, or its lane worktrees.
 * 4. Delete the keychain items DAEX holds (macOS). Windows keeps its DPAPI key
 *    file in the secrets folder, which step 3 removes.
 * 5. Send the receipt, only once nothing is left. The marker file, written
 *    before anything is deleted, lets the next brain start finish the rest and
 *    send it then.
 *
 * Provider CLIs' own sign-ins outside DAEX (`~/.claude`, `~/.codex`, …) are
 * the person's, and stay.
 */

/** Machine-home entries a wipe keeps: installed program files, not data. */
const KEPT_HOME_ENTRIES = [
  MACHINE_WIPE_MARKER_FILE,
  "tools",
  "bin",
  "sock",
  // Lane worktrees a project put under the machine home are the person's code.
  "worktrees",
];
/** Kept inside `<home>/runtime`: the running brain's own lock. */
const KEPT_RUNTIME_ENTRIES = ["brain-run"];
/**
 * A project's DAEX folder entries that are the person's work, kept whether or
 * not git tracks them. Anything else git tracks is kept too, file by file.
 */
const KEPT_PROJECT_ENTRIES = [
  "worktrees",
  ".gitignore",
  "ade.yaml",
  "templates",
  "skills",
  "workflows",
  "project-icons",
];
/**
 * When git cannot say what a project tracks, only these go: the entries DAEX
 * keeps out of git by design (`ADE_LAYOUT_DEFINITIONS`, kind `ignored`), plus
 * the database's side files and chat attachments.
 */
const KNOWN_LOCAL_PROJECT_ENTRIES = [
  ...ADE_LAYOUT_DEFINITIONS
    .filter((entry) => entry.kind === "ignored" && entry.relativePath !== "worktrees" && !entry.relativePath.includes("/"))
    .map((entry) => entry.relativePath),
  "attachments",
];
/**
 * Every top-level entry DAEX itself writes in a project's DAEX folder (its
 * layout), apart from the person's kept work. Inside a linked data folder,
 * which this project's git cannot see into, these are what the wipe removes;
 * nothing else there is DAEX's to delete.
 */
const DAEX_OWNED_PROJECT_ENTRIES = [
  ...ADE_LAYOUT_DEFINITIONS
    .filter((entry) => !entry.relativePath.includes("/") && !KEPT_PROJECT_ENTRIES.includes(entry.relativePath))
    .map((entry) => entry.relativePath),
  "attachments",
];
/**
 * Keychain items DAEX itself writes (the same list `daex reset` clears, minus
 * Electron's Safe Storage key: that key is shared by every DAEX channel on
 * the computer, and the files it sealed are deleted here anyway).
 */
export const DAEX_KEYCHAIN_SERVICES = [
  "com.ade.desktop.api-keys.v1",
  "com.ade.runtime.credentials.file-store-key.v1",
  "com.ade.runtime.credentials.v1",
] as const;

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
  /** Every project root this computer knows, read before the home is deleted. */
  projectRoots: () => string[];
  /** Base64 Ed25519 signature over `message` with this computer's identity key. */
  signReceipt: (message: string) => string | null;
  /** Sign out of the DAEX account here. */
  signOut: () => void;
  /** POST the receipt; true when the server took it. */
  sendReceipt: (receipt: NonNullable<MachineWipeMarker["receipt"]>) => Promise<boolean>;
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

/** A project path a sweep could not remove or list, retried with a fresh git answer. */
type ProjectLeftover = { root: string; target: string };

/** What one sweep could not finish. Any of it holds the receipt back. */
type SweepOutcome = {
  /** Home paths a held file kept (Windows); retried by path, inside the home only. */
  leftovers: string[];
  /** Project paths left; retried one by one against the keep rules and git. */
  projectLeftovers: ProjectLeftover[];
  /** A home folder could not be listed: the home sweep runs again next start. */
  unreadable: boolean;
};

function emptyOutcome(): SweepOutcome {
  return { leftovers: [], projectLeftovers: [], unreadable: false };
}

/** A name as the file system compares it: Windows ignores case. */
function nameKey(name: string, platform: NodeJS.Platform): string {
  return platform === "win32" ? name.toLowerCase() : name;
}

function keySet(names: readonly string[], platform: NodeJS.Platform): Set<string> {
  return new Set(names.map((name) => nameKey(name, platform)));
}

/** Removes one path; answers false when something is left. */
function removePath(target: string, platform: NodeJS.Platform): boolean {
  try {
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

/** A folder's entries; [] when it does not exist, null when it exists and cannot be read. */
function listDir(dir: string): string[] | null {
  try {
    return fs.readdirSync(dir);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    return code === "ENOENT" || code === "ENOTDIR" ? [] : null;
  }
}

/** "dir", "absent" (missing, a file or a link) or "unreadable" (any other lookup failure). */
function directoryState(target: string): "dir" | "absent" | "unreadable" {
  try {
    return fs.lstatSync(target).isDirectory() ? "dir" : "absent";
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    return code === "ENOENT" || code === "ENOTDIR" ? "absent" : "unreadable";
  }
}

function realPathOrNull(target: string): string | null {
  try {
    return fs.realpathSync(target);
  } catch {
    return null;
  }
}

/** Top-level entries a folder's own git repository tracks there; empty when it is not in one. */
function gitTopLevelTracked(dir: string, platform: NodeJS.Platform): Set<string> {
  const result = spawnSync("git", ["-C", dir, "ls-files", "-z", "--full-name", "."], {
    encoding: "utf8",
    timeout: 10_000,
    windowsHide: true,
    maxBuffer: 16 * 1024 * 1024,
  });
  const prefix = spawnSync("git", ["-C", dir, "rev-parse", "--show-prefix"], { encoding: "utf8", timeout: 10_000, windowsHide: true });
  const entries = new Set<string>();
  if (result.error || result.status !== 0 || prefix.status !== 0) return entries;
  const below = prefix.stdout.trim();
  for (const file of result.stdout.split("\0")) {
    if (!file.startsWith(below)) continue;
    const top = file.slice(below.length).split("/")[0];
    if (top) entries.add(nameKey(top, platform));
  }
  return entries;
}

/** The real folder a link (or Windows junction) leads to, or null when it is not a link to a folder. */
function linkedDirectory(target: string): string | null {
  try {
    if (!fs.lstatSync(target).isSymbolicLink()) return null;
    const real = fs.realpathSync(target);
    return fs.statSync(real).isDirectory() ? real : null;
  } catch {
    return null;
  }
}

/**
 * The files git tracks under a project's DAEX folder (paths below it, `/`
 * separated, compared as the file system does), and every folder above them.
 * Null when git cannot say. On Windows the pathspec ignores case too, so an
 * index that spells the folder `.ADE` still answers.
 */
function gitTracked(root: string, adeDirName: string, platform: NodeJS.Platform): { files: Set<string>; dirs: Set<string> } | null {
  const pathspec = platform === "win32" ? `:(icase)${adeDirName}` : adeDirName;
  const result = spawnSync("git", ["-C", root, "ls-files", "-z", "--", pathspec], {
    encoding: "utf8",
    timeout: 10_000,
    windowsHide: true,
    maxBuffer: 16 * 1024 * 1024,
  });
  if (result.error || result.status !== 0) return null;
  const files = new Set<string>();
  const dirs = new Set<string>();
  const prefix = nameKey(`${adeDirName}/`, platform);
  for (const file of result.stdout.split("\0")) {
    const key = nameKey(file, platform);
    if (!key.startsWith(prefix)) continue;
    const below = key.slice(prefix.length);
    if (!below) continue;
    files.add(below);
    const parts = below.split("/");
    for (let depth = 1; depth < parts.length; depth += 1) dirs.add(parts.slice(0, depth).join("/"));
  }
  return { files, dirs };
}

/**
 * Removes what git does not track below `dir`, keeping each tracked file and
 * the folders above it: a committed `.ade/transcripts/README.md` keeps that
 * file, never the private chats beside it. Records each path left in `failed`.
 */
function sweepUntracked(
  dir: string,
  below: string,
  tracked: { files: Set<string>; dirs: Set<string> },
  platform: NodeJS.Platform,
  failed: string[],
): void {
  const entries = listDir(dir);
  if (entries === null) {
    failed.push(dir);
    return;
  }
  for (const entry of entries) {
    const key = nameKey(below ? `${below}/${entry}` : entry, platform);
    if (tracked.files.has(key)) continue;
    const target = path.join(dir, entry);
    if (tracked.dirs.has(key) && directoryState(target) === "dir") {
      sweepUntracked(target, key, tracked, platform, failed);
      continue;
    }
    if (!removePath(target, platform)) failed.push(target);
  }
}

/**
 * Removes one path below a project's DAEX folder (`segments`, first is the
 * top entry) unless the keep rules or git say it is the person's: never a
 * kept entry, a tracked file, or (when git cannot answer) anything outside
 * DAEX's git-ignored entries.
 */
function sweepProjectPath(
  root: string,
  adeDirName: string,
  segments: readonly string[],
  tracked: { files: Set<string>; dirs: Set<string> } | "linked" | null,
  platform: NodeJS.Platform,
  failed: string[],
): void {
  const top = nameKey(segments[0] ?? "", platform);
  if (!top || keySet(KEPT_PROJECT_ENTRIES, platform).has(top)) return;
  const target = path.join(root, adeDirName, ...segments);
  const daexOwned = keySet(DAEX_OWNED_PROJECT_ENTRIES, platform).has(top) || top.startsWith("ade.db");
  if (tracked === "linked") {
    // A linked data folder DAEX uses: everything DAEX writes there goes (CTO
    // memory included); nothing else is DAEX's.
    if (daexOwned && !removePath(target, platform)) failed.push(target);
    return;
  }
  if (!tracked) {
    // Git could not answer (timeout, dubious ownership). What DAEX keeps out
    // of git by design goes now. What a project may commit (CTO memory) is
    // recorded instead, so the wipe stays unfinished and a later start
    // judges it with git; never deleted blind, never skipped silently.
    if (keySet(KNOWN_LOCAL_PROJECT_ENTRIES, platform).has(top) || top.startsWith("ade.db")) {
      if (!removePath(target, platform)) failed.push(target);
    } else if (daexOwned && fs.existsSync(target)) {
      failed.push(target);
    }
    return;
  }
  const key = nameKey(segments.join("/"), platform);
  if (tracked.files.has(key)) return;
  if (tracked.dirs.has(key) && directoryState(target) === "dir") {
    sweepUntracked(target, key, tracked, platform, failed);
    return;
  }
  if (!removePath(target, platform)) failed.push(target);
}

/** Sweeps one of a project's DAEX folders (`.daex` or `.ade`) in full. */
function sweepAdeDir(root: string, adeDirName: string, platform: NodeJS.Platform, out: SweepOutcome): void {
  const adeDir = path.join(root, adeDirName);
  let state = directoryState(adeDir);
  let linkTargetTracked: Set<string> | null = null;
  if (state === "absent") {
    // A link is entered only when it is the data folder DAEX itself uses
    // (data kept on another disk; `chooseAdeDirName`). A link DAEX ignores
    // (a committed `.daex` leading into another repository, beside a real
    // `.ade`) is never entered. One that leads to the project's other DAEX
    // folder (the rename link) is that folder's pass.
    const linked = linkedDirectory(adeDir);
    if (!linked || nameKey(path.resolve(currentProjectAdeDir(root)), platform) !== nameKey(path.resolve(adeDir), platform)) return;
    const sibling = ADE_DIR_NAMES
      .filter((name) => nameKey(name, platform) !== nameKey(adeDirName, platform))
      .map((name) => path.join(root, name))
      .find((other) => directoryState(other) === "dir" && realPathOrNull(other) === linked);
    if (sibling) return;
    // This project's git cannot see past the link: what the link target's own
    // repository tracks is kept, and only DAEX's git-ignored entries go.
    linkTargetTracked = gitTopLevelTracked(linked, platform);
    state = "dir";
  }
  const entries = state === "dir" ? listDir(adeDir) : null;
  if (entries === null) {
    out.projectLeftovers.push({ root, target: adeDir });
    return;
  }
  if (linkTargetTracked) {
    const failed: string[] = [];
    for (const entry of entries) {
      const key = nameKey(entry, platform);
      if (key === ".git" || linkTargetTracked.has(key)) continue;
      sweepProjectPath(root, adeDirName, [entry], "linked", platform, failed);
    }
    for (const target of failed) out.projectLeftovers.push({ root, target });
    return;
  }
  const tracked = gitTracked(root, adeDirName, platform);
  const failed: string[] = [];
  for (const entry of entries) sweepProjectPath(root, adeDirName, [entry], tracked, platform, failed);
  for (const target of failed) out.projectLeftovers.push({ root, target });
}

/** Deletes DAEX's local files in one project, in full. Never its own files, git data, committed DAEX files or lanes. */
function wipeProject(root: string, platform: NodeJS.Platform, out: SweepOutcome): void {
  for (const name of ADE_DIR_NAMES) sweepAdeDir(root, name, platform, out);
}

/**
 * Tries one recorded project path again, judged afresh: what git tracks, or
 * which folder is the person's, may have changed since it was recorded.
 */
function retryProjectLeftover(leftover: ProjectLeftover, platform: NodeJS.Platform, out: SweepOutcome): void {
  const relative = path.relative(leftover.root, leftover.target);
  if (!relative || relative.startsWith("..") || path.isAbsolute(relative)) return;
  const [adeDirName, ...segments] = relative.split(/[\\/]/).filter(Boolean);
  if (!adeDirName || !ADE_DIR_NAMES.some((name) => nameKey(name, platform) === nameKey(adeDirName, platform))) return;
  if (segments.length === 0) {
    // The whole DAEX folder could not be listed: sweep it now that it may be.
    sweepAdeDir(leftover.root, adeDirName, platform, out);
    return;
  }
  const failed: string[] = [];
  // A leftover inside a linked data folder is judged as the sweep judged it.
  const linked = linkedDirectory(path.join(leftover.root, adeDirName)) !== null;
  sweepProjectPath(
    leftover.root,
    adeDirName,
    segments,
    linked ? "linked" : gitTracked(leftover.root, adeDirName, platform),
    platform,
    failed,
  );
  for (const target of failed) out.projectLeftovers.push({ root: leftover.root, target });
}

/**
 * Deletes DAEX's data in the home, in full. `keepHomeEntries` names home
 * entries to leave for now (a record the wipe still has to read).
 */
function sweepHome(
  deps: Pick<MachineWipeDeps, "adeHome" | "platform">,
  keepHomeEntries: readonly string[],
  out: SweepOutcome,
): void {
  const keptHome = keySet([...KEPT_HOME_ENTRIES, ...keepHomeEntries], deps.platform);
  const keptRuntime = keySet(KEPT_RUNTIME_ENTRIES, deps.platform);
  const entries = listDir(deps.adeHome);
  if (entries === null) out.unreadable = true;
  for (const entry of entries ?? []) {
    const key = nameKey(entry, deps.platform);
    if (keptHome.has(key)) continue;
    if (key === "runtime" && directoryState(path.join(deps.adeHome, entry)) === "dir") {
      // Only a real folder is entered. A link or junction here points outside
      // the home: it falls through and only the link itself is removed.
      const runtimeDir = path.join(deps.adeHome, entry);
      const inner = listDir(runtimeDir);
      if (inner === null) out.unreadable = true;
      for (const name of inner ?? []) {
        const target = path.join(runtimeDir, name);
        if (!keptRuntime.has(nameKey(name, deps.platform)) && !removePath(target, deps.platform)) out.leftovers.push(target);
      }
      continue;
    }
    const target = path.join(deps.adeHome, entry);
    if (!removePath(target, deps.platform)) out.leftovers.push(target);
  }
}

/**
 * The record of sign-ins DAEX carried here from the account: its entries,
 * or "unreadable" when the file is there and cannot be read (it is then kept,
 * and the wipe stays unfinished, until it can be).
 */
function readCarriedSignIns(adeHome: string): AppliedEntry[] | "unreadable" {
  const state = readAppliedState(adeHome);
  if (state) return Object.values(state.applied);
  return fs.existsSync(path.join(adeHome, CARRIED_SIGN_INS_DIR, "applied.json")) ? "unreadable" : [];
}
const CARRIED_SIGN_INS_DIR = "provider-logins";
/** The machine's project list (`machineLayout.ts` `projectsPath`), kept while it cannot be read. */
const PROJECT_LIST_FILE = "projects.json";

/** The home entries a sweep must leave while the wipe still has to read them. */
function heldHomeEntries(marker: MachineWipeMarker): string[] {
  return [
    ...(marker.carriedSignInsUnreadable ? [CARRIED_SIGN_INS_DIR] : []),
    ...(marker.projectListUnreadable ? [PROJECT_LIST_FILE] : []),
  ];
}

/** The project roots, or "unreadable" when the list is there and cannot be read. */
function readProjectRoots(projectRoots: () => string[], logger: MachineWipeDeps["logger"]): string[] | "unreadable" {
  try {
    return [...new Set(projectRoots().filter((root) => typeof root === "string" && root.trim()))];
  } catch (error) {
    logger.warn("account.machine_wipe_projects_unreadable", { error: error instanceof Error ? error.message : String(error) });
    return "unreadable";
  }
}

/**
 * Codex, Pi, Kimi, Qwen, OpenCode, Antigravity, Copilot: take each carried
 * sign-in away while it is still the file DAEX wrote, as a DAEX sign-out does.
 * A login the person made or changed since stays. Returns the entries whose
 * removal failed (a busy OpenCode store), to retry.
 */
async function removeCarriedSignIns(entries: readonly AppliedEntry[]): Promise<AppliedEntry[]> {
  const failed: AppliedEntry[] = [];
  for (const entry of entries) {
    try {
      await removeApplied(entry);
    } catch {
      failed.push(entry);
    }
  }
  return failed;
}

/** Deletes DAEX's macOS keychain items; true only once every service reports none left. */
function clearKeychain(run: MachineWipeCommandRunner): boolean {
  let complete = true;
  for (const service of DAEX_KEYCHAIN_SERVICES) {
    let status: number | null = 0;
    // One item per call, bounded so a keychain that keeps answering cannot spin.
    for (let attempt = 0; attempt < 200 && status === 0; attempt += 1) {
      status = run("security", ["delete-generic-password", "-s", service]).status;
    }
    if (status !== MACOS_ITEM_NOT_FOUND) complete = false;
  }
  return complete;
}

function readMarker(adeHome: string): MachineWipeMarker | null {
  try {
    const parsed = JSON.parse(fs.readFileSync(path.join(adeHome, MACHINE_WIPE_MARKER_FILE), "utf8")) as MachineWipeMarker;
    if (!parsed || parsed.version !== 1) return null;
    return {
      ...parsed,
      leftovers: Array.isArray(parsed.leftovers) ? parsed.leftovers : [],
      pendingCarriedSignIns: Array.isArray(parsed.pendingCarriedSignIns) ? parsed.pendingCarriedSignIns : [],
      carriedSignInsUnreadable: parsed.carriedSignInsUnreadable === true,
      projectListUnreadable: parsed.projectListUnreadable === true,
      projectLeftovers: Array.isArray(parsed.projectLeftovers) ? parsed.projectLeftovers : [],
      finalSweepDone: parsed.finalSweepDone === true,
      desktopRequired: parsed.desktopRequired === true,
      keychainPending: parsed.keychainPending === true,
    };
  } catch {
    return null;
  }
}

/**
 * Saves the brain's progress. The desktop app writes `desktopCleared` into the
 * same file on its own; a save of the same wipe (same nonce) never takes that
 * back, and a new wipe never inherits it.
 */
function writeMarker(adeHome: string, marker: MachineWipeMarker, logger: MachineWipeDeps["logger"]): boolean {
  const onDisk = readMarker(adeHome);
  if (onDisk?.desktopCleared && onDisk.nonce === marker.nonce) marker.desktopCleared = true;
  try {
    writeTextAtomic(path.join(adeHome, MACHINE_WIPE_MARKER_FILE), `${JSON.stringify(marker, null, 2)}\n`, { mode: 0o600 });
    return true;
  } catch (error) {
    logger.warn("account.machine_wipe_marker_write_failed", { error: error instanceof Error ? error.message : String(error) });
    return false;
  }
}

/** Nothing is left to remove and the final sweep ran, so the receipt may say "wiped". */
function wipeIsComplete(marker: MachineWipeMarker): boolean {
  return marker.finalSweepDone
    // A home the desktop app uses: its window data (the in-app browser's
    // sign-ins) is part of the wipe, so "wiped" waits for the app's cleanup.
    && (!marker.desktopRequired || marker.desktopCleared)
    && marker.leftovers.length === 0
    && marker.projectLeftovers.length === 0
    && marker.pendingCarriedSignIns.length === 0
    && !marker.carriedSignInsUnreadable
    && !marker.projectListUnreadable
    && !marker.keychainPending
    && !marker.sweepIncomplete
    && !marker.resweepProjectRoots;
}

/**
 * Wipe this computer. Never throws. The marker is written before anything is
 * deleted; without it nothing is deleted, and the next start tries again. The
 * receipt is never sent here: the next brain start sweeps once more (this
 * brain's chats can still write while it stops), then sends it.
 */
export async function runMachineWipe(
  deps: MachineWipeDeps,
  wipe: { baseUrl: string; machineKey: string; nonce: string; requestedAt: number | null },
): Promise<MachineWipeMarker | null> {
  const now = deps.now ?? Date.now;
  deps.logger.warn("account.machine_wipe_started", { requestedAt: wipe.requestedAt });

  // 1. The receipt, while the identity key still exists.
  let signature: string | null = null;
  try {
    signature = deps.signReceipt(machineWipeReceiptMessage(wipe.machineKey, wipe.nonce));
  } catch (error) {
    // The wipe still runs; the account keeps showing it as not yet confirmed.
    deps.logger.warn("account.machine_wipe_receipt_unsigned", { error: error instanceof Error ? error.message : String(error) });
  }
  // 2. What the wipe needs that lives in the home it deletes: the project
  // list and the record of copied sign-ins. Either one that cannot be read is
  // kept, and the wipe stays unfinished, until a later start can read it.
  const listed = readProjectRoots(deps.projectRoots, deps.logger);
  const roots = listed === "unreadable" ? [] : listed;
  const carried = readCarriedSignIns(deps.adeHome);
  // The desktop app records itself in this home; a CLI-only computer has no record.
  const desktopRequired = fs.existsSync(path.join(deps.adeHome, "runtime", DESKTOP_APP_RECORD_FILE));
  const marker: MachineWipeMarker = {
    version: 1,
    nonce: wipe.nonce,
    wipedAt: now(),
    requestedAt: wipe.requestedAt,
    leftovers: [],
    projectLeftovers: [],
    finalSweepDone: false,
    receipt: { baseUrl: wipe.baseUrl, machineKey: wipe.machineKey, nonce: wipe.nonce, signature: signature ?? "" },
    desktopCleared: false,
    desktopRequired,
    resweepProjectRoots: roots,
    pendingCarriedSignIns: carried === "unreadable" ? [] : carried,
    carriedSignInsUnreadable: carried === "unreadable",
    projectListUnreadable: listed === "unreadable",
    keychainPending: deps.platform === "darwin",
    sweepIncomplete: true,
  };
  if (!writeMarker(deps.adeHome, marker, deps.logger)) {
    // Without a durable record a stop mid-wipe could not be finished. Nothing
    // was signed out or deleted; the next start's heartbeat asks again.
    deps.logger.warn("account.machine_wipe_aborted", { reason: "marker_unwritable" });
    return null;
  }

  try {
    deps.signOut();
  } catch (error) {
    deps.logger.warn("account.machine_wipe_sign_out_failed", { error: error instanceof Error ? error.message : String(error) });
  }
  marker.pendingCarriedSignIns = await removeCarriedSignIns(marker.pendingCarriedSignIns as AppliedEntry[]);

  // 3. DAEX data. An unreadable record stays until it can be read.
  // The next start sweeps these places once more in full (this brain's chats
  // can still write while it stops); it re-finds anything left now.
  const swept = emptyOutcome();
  for (const root of roots) wipeProject(root, deps.platform, swept);
  sweepHome(deps, heldHomeEntries(marker), swept);
  marker.leftovers = swept.leftovers;
  marker.projectLeftovers = swept.projectLeftovers;
  marker.sweepIncomplete = swept.unreadable;

  // 4. Keychain items (macOS).
  if (deps.platform === "darwin") marker.keychainPending = !clearKeychain(deps.run);
  writeMarker(deps.adeHome, marker, deps.logger);
  deps.logger.warn("account.machine_wipe_finished", {
    carriedSignInsPending: marker.pendingCarriedSignIns.length,
    projects: roots.length,
    projectLeftovers: marker.projectLeftovers.length,
    leftovers: marker.leftovers.length,
    sweepIncomplete: marker.sweepIncomplete,
    keychainPending: marker.keychainPending,
  });
  return marker;
}

/**
 * On a brain start after a wipe: finish what the last one left (a stop
 * mid-wipe, a held file, a busy store, an unreadable folder or record, the
 * keychain), sweep the projects once more with a fresh git answer, and send
 * the receipt once nothing is left. One failed read when this computer was
 * never wiped.
 */
export async function finishMachineWipe(
  deps: Pick<MachineWipeDeps, "adeHome" | "platform" | "sendReceipt" | "logger" | "run" | "projectRoots"> & {
    /** Sets up what removing a copied sign-in needs (OpenCode's writer); called only when one is pending. */
    prepareCarriedSignInRemoval?: () => Promise<void>;
  },
): Promise<"none" | "finished" | "pending" | "blocked" | "unsaved"> {
  const marker = readMarker(deps.adeHome);
  if (!marker) return "none";
  if (wipeIsComplete(marker)) {
    // Cleanup is finished: never sweep again (DAEX may be in use since). Only
    // a receipt that did not go out is retried.
    if (marker.receipt && await deps.sendReceipt(marker.receipt).catch(() => false)) {
      marker.receipt = null;
      writeMarker(deps.adeHome, marker, deps.logger);
    }
    return "finished";
  }
  if (marker.projectListUnreadable) {
    const listed = readProjectRoots(deps.projectRoots, deps.logger);
    if (listed !== "unreadable") {
      const recovered = {
        ...marker,
        resweepProjectRoots: [...new Set([...(marker.resweepProjectRoots ?? []), ...listed])],
        projectListUnreadable: false,
        // Held out of the home sweep until now; removed by path once read.
        leftovers: [...marker.leftovers, path.join(deps.adeHome, PROJECT_LIST_FILE)],
      };
      // Saved before the sweep removes the list it came from.
      if (!writeMarker(deps.adeHome, recovered, deps.logger)) return "unsaved";
      Object.assign(marker, recovered);
    }
  }
  if (marker.carriedSignInsUnreadable) {
    const carried = readCarriedSignIns(deps.adeHome);
    if (carried !== "unreadable") {
      // Saved before anything removes them or their record, or a stop in
      // between would lose them.
      const recovered = {
        ...marker,
        pendingCarriedSignIns: [...marker.pendingCarriedSignIns, ...carried],
        carriedSignInsUnreadable: false,
        leftovers: [...marker.leftovers, path.join(deps.adeHome, CARRIED_SIGN_INS_DIR)],
      };
      if (!writeMarker(deps.adeHome, recovered, deps.logger)) return "unsaved";
      Object.assign(marker, recovered);
    }
  }
  // OpenCode's copied sign-in is removed through its own server, which this
  // start may not have set up yet.
  if (marker.pendingCarriedSignIns.length > 0) await deps.prepareCarriedSignInRemoval?.().catch(() => undefined);
  marker.pendingCarriedSignIns = await removeCarriedSignIns(marker.pendingCarriedSignIns as AppliedEntry[]);
  // A full sweep happens once: on the first start after the wipe (before the
  // person can use DAEX here again), and for projects whose list only now
  // became readable. Every later start retries only the exact paths that were
  // left, so it never sweeps over chats or sign-ins made since.
  const swept = emptyOutcome();
  for (const root of marker.resweepProjectRoots ?? []) wipeProject(root, deps.platform, swept);
  marker.resweepProjectRoots = null;
  if (!marker.finalSweepDone) {
    sweepHome(deps, heldHomeEntries(marker), swept);
    // An unreadable home is swept in full again; it cannot hold new data either.
    marker.finalSweepDone = !swept.unreadable;
  }
  for (const target of marker.leftovers) {
    // Home paths only, never outside the home.
    const relative = path.relative(deps.adeHome, target);
    if (!relative || relative.startsWith("..") || path.isAbsolute(relative)) continue;
    if (!removePath(target, deps.platform)) swept.leftovers.push(target);
  }
  for (const leftover of marker.projectLeftovers) retryProjectLeftover(leftover, deps.platform, swept);
  marker.leftovers = [...new Set(swept.leftovers)];
  const seen = new Set<string>();
  marker.projectLeftovers = swept.projectLeftovers.filter((leftover) => !seen.has(leftover.target) && Boolean(seen.add(leftover.target)));
  marker.sweepIncomplete = swept.unreadable;
  if (marker.keychainPending && deps.platform === "darwin") marker.keychainPending = !clearKeychain(deps.run);
  // Unsaved, the disk still says "unfinished" and the next start would sweep
  // again over whatever DAEX wrote since. The caller must not resume DAEX.
  if (!writeMarker(deps.adeHome, marker, deps.logger)) return "unsaved";
  if (marker.receipt && wipeIsComplete(marker) && await deps.sendReceipt(marker.receipt).catch(() => false)) {
    marker.receipt = null;
    writeMarker(deps.adeHome, marker, deps.logger);
  }
  deps.logger.info("account.machine_wipe_resumed", {
    leftovers: marker.leftovers.length,
    projectLeftovers: marker.projectLeftovers.length,
    carriedSignInsPending: marker.pendingCarriedSignIns.length,
    keychainPending: marker.keychainPending,
    receiptPending: marker.receipt !== null,
  });
  if (wipeIsComplete(marker)) return "finished";
  // A full sweep is still owed (the home, the project list or the copied
  // sign-ins record could not be read). DAEX must not start: it would write
  // data that sweep then removes. What is left otherwise is retried by path,
  // so DAEX may run.
  return needsFullSweep(marker) ? "blocked" : "pending";
}

function needsFullSweep(marker: MachineWipeMarker): boolean {
  return !marker.finalSweepDone || marker.projectListUnreadable || marker.carriedSignInsUnreadable;
}

/** POST the receipt to the account directory. No bearer: this computer signed out. */
export async function postMachineWipeReceipt(
  receipt: NonNullable<MachineWipeMarker["receipt"]>,
  fetchImpl: typeof fetch = fetch,
): Promise<boolean> {
  try {
    const response = await fetchImpl(
      `${receipt.baseUrl.replace(/\/+$/, "")}/account/machines/${encodeURIComponent(receipt.machineKey)}/wipe-receipt`,
      {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify({ nonce: receipt.nonce, signature: receipt.signature }),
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
