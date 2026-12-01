import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathsEqual } from "../main/services/shared/pathCompare";

/**
 * The names of DAEX's data folders: `.daex/` in each project and `~/.daex` for
 * the machine (`~/.daex-alpha` for the Alpha channel). Before the rename both
 * were `.ade`.
 *
 * Every path into one of these folders goes through the resolvers here, never
 * a literal, so the one rule below holds everywhere:
 *
 *   `.daex` when it is a real folder, else `.ade` when it exists, else `.daex`.
 *
 * Existing folders are moved by `adeDirMigration.ts`, which renames `.ade` to
 * `.daex` and leaves `.ade` behind as a link to it, so older builds, a
 * side-by-side channel, a downgrade, open shells and paths already stored
 * (lane rows, service definitions, shims) keep working through the link.
 *
 * Two tags mark the old name's code:
 * - `DAEX-WINDOW:` exists only for the one-week fallback window (the link, the
 *   move, the repoint pass) and is deleted when it ends.
 * - `DAEX-TRACKED-ADE:` serves projects whose `.ade/` files are committed.
 *   Those keep `.ade` for good (`adeDirMigration.ts`, reason `tracked-files`;
 *   no guided move), so the reads and matchers that accept `.ade` stay.
 */
export const ADE_DIR_NAME = ".daex";
/** The machine home of the Alpha channel. */
export const ADE_ALPHA_HOME_NAME = ".daex-alpha";

/**
 * DAEX-TRACKED-ADE: the folder names from before the rename. Projects whose
 * repository tracks `.ade/` keep this name; homes and other projects keep it
 * only until they move (DAEX-WINDOW).
 */
export const LEGACY_ADE_DIR_NAME = ".ade";
/** DAEX-WINDOW: the Alpha home before the rename; only homes use it. */
export const LEGACY_ADE_ALPHA_HOME_NAME = ".ade-alpha";

/** DAEX-TRACKED-ADE: both project folder names, the current one first. Every two-name matcher reads this. */
export const ADE_DIR_NAMES: readonly string[] = [ADE_DIR_NAME, LEGACY_ADE_DIR_NAME];

/**
 * DAEX-TRACKED-ADE: a regular expression source matching either project
 * folder name as one path segment's text (`\.(?:daex|ade)`), for matchers that
 * build their own regex. Becomes `\.daex` when `.ade` projects are gone.
 */
export const ADE_DIR_NAME_PATTERN = String.raw`\.(?:daex|ade)`;

/** The folder names one kind of data folder has, current and legacy. */
export function dataFolderNames(kind: "project" | "home", channel: string | null = null): { current: string; legacy: string } {
  if (kind === "home" && channel === "alpha") return { current: ADE_ALPHA_HOME_NAME, legacy: LEGACY_ADE_ALPHA_HOME_NAME };
  return { current: ADE_DIR_NAME, legacy: LEGACY_ADE_DIR_NAME };
}

/**
 * DAEX-WINDOW: every spelling of a channel's default home, the current name
 * first: `~/.daex` and `~/.ade` (Alpha: `~/.daex-alpha`, `~/.ade-alpha`).
 */
export function defaultHomeSpellings(channel: string | null = null, homeDir: string = os.homedir()): [string, string] {
  const { current, legacy } = dataFolderNames("home", channel);
  return [path.join(homeDir, current), path.join(homeDir, legacy)];
}

/** Whether `name` (one path segment) is a project data folder name, old or new. */
export function isAdeDirName(name: string): boolean {
  const lower = name.toLowerCase();
  return ADE_DIR_NAMES.includes(lower);
}

/** Whether `root` holds a data folder under either name. */
export function hasAdeDirIn(root: string): boolean {
  return ADE_DIR_NAMES.some((name) => fs.existsSync(path.join(root, name)));
}

/**
 * Whether a relative path (either separator) starts with a project data
 * folder: `.daex/...` or `.ade/...`, or is the folder itself.
 */
export function isUnderAdeDirRelative(relativePath: string): boolean {
  const first = relativePath.replace(/\\/g, "/").replace(/^\.\//, "").split("/")[0] ?? "";
  return isAdeDirName(first);
}

export function lstatOrNull(target: string): fs.Stats | null {
  try {
    return fs.lstatSync(target);
  } catch {
    return null;
  }
}

/** A real folder: not a link (a junction reads as a link on Windows), not a file. */
export function isRealDirectory(target: string): boolean {
  const stat = lstatOrNull(target);
  return Boolean(stat && stat.isDirectory() && !stat.isSymbolicLink());
}

/** Whether `linkPath` leads to the same folder as `targetPath`. */
export function linkLeadsTo(linkPath: string, targetPath: string): boolean {
  try {
    return pathsEqual(fs.realpathSync.native(linkPath), fs.realpathSync.native(targetPath));
  } catch {
    return false;
  }
}

/**
 * Whether a project data folder holds a project's own state, not just the
 * files a repository can carry (`.gitignore`, `skills/`, `templates/`, ...).
 */
export function projectAdeDirHoldsState(dir: string): boolean {
  return fs.existsSync(path.join(dir, "ade.db"));
}

/** Whether a machine home holds a machine's state. */
export function machineAdeHomeHoldsState(dir: string): boolean {
  return fs.existsSync(path.join(dir, "projects.json")) || fs.existsSync(path.join(dir, "secrets"));
}

/**
 * Which of `parent/<name>` and `parent/<legacyName>` is the data folder, by the
 * rule at the top of this file. Two exceptions:
 * - When both are real folders and only the legacy one holds state (a
 *   teammate's commit brought `.daex/skills` into a checkout whose state is
 *   still in `.ade`), the legacy one is used. Nothing is moved or merged here.
 * - A `.daex` that is a link (a repository can commit one) is used only when
 *   it leads to the `.ade` beside it, or when there is no real `.ade` beside
 *   it (a person who moved their home or data folder to another disk and
 *   linked it back). When a real `.ade` sits beside a `.daex` link that
 *   leads elsewhere (a link a repository committed), `.ade` is used and a
 *   warning names the ignored link.
 */
export function chooseAdeDirName(
  parent: string,
  names: { current: string; legacy: string },
  holdsState: (dir: string) => boolean,
): string {
  const currentPath = path.join(parent, names.current);
  const legacyPath = path.join(parent, names.legacy);
  if (isRealDirectory(currentPath)) {
    if (isRealDirectory(legacyPath) && !holdsState(currentPath) && holdsState(legacyPath)) return names.legacy;
    return names.current;
  }
  const current = lstatOrNull(currentPath);
  if (current?.isSymbolicLink()) {
    if (linkLeadsTo(currentPath, legacyPath) || !isRealDirectory(legacyPath)) return names.current;
    warnIgnoredDataFolderLink(currentPath, legacyPath);
    return names.legacy;
  }
  const legacy = lstatOrNull(legacyPath);
  // A dangling `.ade` link (its `.daex` was deleted or trashed) leads nowhere:
  // the next folder made is `.daex`, which brings the link back to life.
  if (legacy && !(legacy.isSymbolicLink() && !fs.existsSync(legacyPath))) return names.legacy;
  return names.current;
}

const warnedIgnoredLinks = new Set<string>();

/** Once per link per process, on stderr (the brain's service output): a `.daex` link passed over for the real `.ade` beside it. */
function warnIgnoredDataFolderLink(linkPath: string, usedPath: string): void {
  if (warnedIgnoredLinks.has(linkPath)) return;
  warnedIgnoredLinks.add(linkPath);
  process.emitWarning(`${linkPath} is a link that does not lead to ${usedPath}; using ${usedPath}.`, { code: "DAEX_DATA_FOLDER_LINK_IGNORED" });
}

/** `resolveProjectAdeDir` without the memo, for code that must see a folder that just moved or vanished. */
export function currentProjectAdeDir(projectRoot: string): string {
  return path.join(projectRoot, chooseAdeDirName(projectRoot, dataFolderNames("project"), projectAdeDirHoldsState));
}

const projectDirCache = new Map<string, string>();
const homeDirCache = new Map<string, string>();
const forgetListeners: Array<() => void> = [];

/**
 * The project's data folder (`<root>/.daex`, or `<root>/.ade` until it moves).
 * Remembered per root for the life of the process: a folder that moves later
 * is still reached through the `.ade` link, and one process never splits its
 * files between two folders.
 */
export function resolveProjectAdeDir(projectRoot: string): string {
  const cached = projectDirCache.get(projectRoot);
  if (cached) return cached;
  const resolved = currentProjectAdeDir(projectRoot);
  projectDirCache.set(projectRoot, resolved);
  return resolved;
}

/**
 * The default machine home of a package channel: `~/.daex` (`~/.daex-alpha`),
 * or `~/.ade` (`~/.ade-alpha`) until it moves. Same rule and memo as
 * `resolveProjectAdeDir`. An explicit `ADE_HOME` is the caller's to honor.
 */
export function resolveDefaultAdeHome(channel: string | null = null, homeDir: string = os.homedir()): string {
  const key = `${channel === "alpha" ? "alpha" : "stable"}\0${homeDir}`;
  const cached = homeDirCache.get(key);
  if (cached) return cached;
  const resolved = path.join(homeDir, chooseAdeDirName(homeDir, dataFolderNames("home", channel), machineAdeHomeHoldsState));
  homeDirCache.set(key, resolved);
  return resolved;
}

/** Run `listener` whenever the remembered folders are forgotten (a memo built on them). */
export function onForgetResolvedAdeDirs(listener: () => void): void {
  forgetListeners.push(listener);
}

/**
 * Forget the remembered folders, so the next resolve reads the disk again.
 * The migration calls it after a move; tests call it between cases.
 */
export function forgetResolvedAdeDirs(): void {
  projectDirCache.clear();
  homeDirCache.clear();
  laneOwnerCache.clear();
  for (const listener of forgetListeners) listener();
}

/**
 * DAEX-TRACKED-ADE: a `/`-separated relative path with each `.ade` segment
 * written `.daex`, so a matcher written for `.daex/...` also covers a path
 * through the `.ade` link or a project still on `.ade`. Becomes the identity
 * when `.ade` projects are gone.
 */
export function withCurrentAdeDirName(relPath: string): string {
  return relPath.replace(/(^|\/)\.ade(?=\/|$)/gi, `$1${ADE_DIR_NAME}`);
}

/**
 * A path with each data folder segment written under its pre-rename name
 * (`.daex` → `.ade`, `.daex-alpha` → `.ade-alpha`), for ids and keys hashed
 * from a path. A project, a transcript root or a settings file under a moved
 * folder must keep the id it had before the move, or its data is orphaned.
 * Not a fallback: it stays after the window, because ids already handed out
 * were hashed from the old name.
 */
export function pathKeyAcrossDataFolderMove(value: string): string {
  return value.replace(/(^|[\\/])\.daex(-alpha)?(?=[\\/]|$)/gi, (_match, sep: string, alpha: string | undefined) =>
    `${sep}.ade${alpha ? "-alpha" : ""}`);
}

/**
 * DAEX-WINDOW: whether two home paths are the same default home under its
 * old and new names (`~/.ade` and `~/.daex`, or the Alpha pair), or simply
 * the same path. Alpha and Stable never match each other.
 */
export function isSameHomeAcrossRename(left: string, right: string, homeDir: string = os.homedir()): boolean {
  if (pathsEqual(left, right)) return true;
  for (const channel of [null, "alpha"] as const) {
    const spellings = defaultHomeSpellings(channel, homeDir);
    if (spellings.some((spelling) => pathsEqual(spelling, left)) && spellings.some((spelling) => pathsEqual(spelling, right))) return true;
  }
  return false;
}


/** The project a lane folder `<project>/<.daex|.ade>/worktrees/<lane>` belongs to, from its path alone, or null. */
function projectRootOfManagedLane(laneRoot: string): string | null {
  const segments = path.resolve(laneRoot).split(path.sep);
  if (segments.length < 4) return null;
  const dataFolder = segments[segments.length - 3] ?? "";
  if (!isAdeDirName(dataFolder) || segments[segments.length - 2] !== "worktrees") return null;
  return segments.slice(0, -3).join(path.sep) || path.sep;
}

/** A `.git` entry's text, trimmed, or null. */
function readTextOrNull(filePath: string): string | null {
  try {
    return fs.readFileSync(filePath, "utf8").trim();
  } catch {
    return null;
  }
}

/**
 * The main working tree a checkout belongs to, read from git's files only (no
 * git process): the nearest `.git` at or above `dir`. A `.git` folder is the
 * main checkout itself; a `.git` file (a linked worktree, an attached lane)
 * names its gitdir, whose `commondir` names the repository's `.git`, whose
 * parent is the main checkout. `"none"` when no `.git` is above `dir`;
 * `"unknown"` when a `.git` file cannot be followed (a bare repository, a
 * submodule, a gitdir that is gone).
 */
function mainWorkingTreeOf(dir: string): string | "none" | "unknown" {
  let current = path.resolve(dir);
  for (;;) {
    const dotGit = path.join(current, ".git");
    const stat = lstatOrNull(dotGit);
    if (stat?.isDirectory()) return current;
    if (stat?.isFile()) {
      const match = /^gitdir:\s*(.+)$/m.exec(readTextOrNull(dotGit) ?? "");
      if (!match?.[1]) return "unknown";
      const gitDir = path.resolve(current, match[1].trim());
      const commonDirText = readTextOrNull(path.join(gitDir, "commondir"));
      const commonDir = commonDirText ? path.resolve(gitDir, commonDirText) : gitDir;
      if (path.basename(commonDir) !== ".git" || !isRealDirectory(commonDir)) return "unknown";
      return path.dirname(commonDir);
    }
    const parent = path.dirname(current);
    if (parent === current) return "none";
    current = parent;
  }
}

/** The project root that owns each lane root asked about: a path, `"none"` or `"unknown"`. */
const laneOwnerCache = new Map<string, string>();

function ownerOfLane(laneRoot: string): string {
  const cached = laneOwnerCache.get(laneRoot);
  if (cached) return cached;
  const owner = projectRootOfManagedLane(laneRoot) ?? mainWorkingTreeOf(laneRoot);
  laneOwnerCache.set(laneRoot, owner);
  return owner;
}

/**
 * The data folder inside a checkout that DAEX writes caches and scratch files
 * into for itself (a lane's, or the main checkout's): under the name the
 * PROJECT uses, so the project's own ignore rules cover it (`.daex/` in the
 * local exclude of a project that moved, the repository's `.ade/.gitignore`
 * or `.ade/` in the exclude of one that keeps `.ade`; DAEX-TRACKED-ADE).
 * The project is found from the lane's path (`<project>/<data folder>/worktrees/`)
 * or from git's files (an attached lane elsewhere). Outside any repository the
 * folder resolves like a project. A lane whose project cannot be found gets
 * `.ade`, the name every DAEX build has always ignored there.
 */
export function resolveLaneAdeDir(laneRoot: string): string {
  const owner = ownerOfLane(laneRoot);
  if (owner === "unknown") return path.join(laneRoot, LEGACY_ADE_DIR_NAME);
  const name = path.basename(resolveProjectAdeDir(owner === "none" ? laneRoot : owner));
  return path.join(laneRoot, name);
}
