import fs from "node:fs";
import os from "node:os";
import path from "node:path";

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
 */
export const ADE_DIR_NAME = ".daex";
/** The machine home of the Alpha channel. */
export const ADE_ALPHA_HOME_NAME = ".daex-alpha";

/**
 * DAEX-WINDOW: the folder names from before the rename. When the window ends,
 * delete these, every fallback read that uses them, and the `.ade` links
 * `adeDirMigration.ts` makes.
 */
export const LEGACY_ADE_DIR_NAME = ".ade";
/** DAEX-WINDOW: see `LEGACY_ADE_DIR_NAME`. */
export const LEGACY_ADE_ALPHA_HOME_NAME = ".ade-alpha";

/** Both project folder names, the current one first. */
export const ADE_DIR_NAMES: readonly string[] = [ADE_DIR_NAME, LEGACY_ADE_DIR_NAME];

/**
 * A regular expression source matching either project folder name as one path
 * segment's text (`\.(?:daex|ade)`), for matchers that build their own
 * regex. DAEX-WINDOW: becomes `\.daex` when the old name is dropped.
 */
export const ADE_DIR_NAME_PATTERN = String.raw`\.(?:daex|ade)`;

/** Whether `name` (one path segment) is a project data folder name, old or new. */
export function isAdeDirName(name: string): boolean {
  const lower = name.toLowerCase();
  return lower === ADE_DIR_NAME || lower === LEGACY_ADE_DIR_NAME;
}

/** Whether `name` is any machine home folder name, old or new, any channel. */
export function isAdeHomeDirName(name: string): boolean {
  const lower = name.toLowerCase();
  return lower === ADE_DIR_NAME
    || lower === ADE_ALPHA_HOME_NAME
    || lower === LEGACY_ADE_DIR_NAME
    || lower === LEGACY_ADE_ALPHA_HOME_NAME;
}

/**
 * Whether a relative path (either separator) starts with a project data
 * folder: `.daex/...` or `.ade/...`, or is the folder itself.
 */
export function isUnderAdeDirRelative(relativePath: string): boolean {
  const first = relativePath.replace(/\\/g, "/").replace(/^\.\//, "").split("/")[0] ?? "";
  return isAdeDirName(first);
}

function lstatOrNull(target: string): fs.Stats | null {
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
 * rule at the top of this file. One exception keeps a person's data in view:
 * when both are real folders and only the legacy one holds state (a teammate's
 * commit brought `.daex/skills` into a checkout whose state is still in
 * `.ade`), the legacy one is used. Nothing is moved or merged here.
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
  const legacy = lstatOrNull(legacyPath);
  // A dangling `.ade` link (its `.daex` was deleted or trashed) leads nowhere:
  // the next folder made is `.daex`, which brings the link back to life.
  if (legacy && !(legacy.isSymbolicLink() && !fs.existsSync(legacyPath))) return names.legacy;
  return names.current;
}

/** `resolveProjectAdeDir` without the memo, for code that must see a folder that just moved or vanished. */
export function currentProjectAdeDir(projectRoot: string): string {
  return path.join(projectRoot, chooseAdeDirName(projectRoot, { current: ADE_DIR_NAME, legacy: LEGACY_ADE_DIR_NAME }, projectAdeDirHoldsState));
}

const projectDirCache = new Map<string, string>();
const homeDirCache = new Map<string, string>();

/**
 * The project's data folder (`<root>/.daex`, or `<root>/.ade` until it moves).
 * Remembered per root for the life of the process: a folder that moves later
 * is still reached through the `.ade` link, and one process never splits its
 * files between two folders.
 */
export function resolveProjectAdeDir(projectRoot: string): string {
  const cached = projectDirCache.get(projectRoot);
  if (cached) return cached;
  const name = chooseAdeDirName(projectRoot, { current: ADE_DIR_NAME, legacy: LEGACY_ADE_DIR_NAME }, projectAdeDirHoldsState);
  const resolved = path.join(projectRoot, name);
  projectDirCache.set(projectRoot, resolved);
  return resolved;
}

/**
 * The default machine home of a package channel: `~/.daex` (`~/.daex-alpha`),
 * or `~/.ade` (`~/.ade-alpha`) until it moves. Same rule and memo as
 * `resolveProjectAdeDir`. An explicit `ADE_HOME` is the caller's to honor.
 */
export function resolveDefaultAdeHome(channel: string | null = null, homeDir: string = os.homedir()): string {
  const alpha = channel === "alpha";
  const key = `${alpha ? "alpha" : "stable"}\0${homeDir}`;
  const cached = homeDirCache.get(key);
  if (cached) return cached;
  const names = alpha
    ? { current: ADE_ALPHA_HOME_NAME, legacy: LEGACY_ADE_ALPHA_HOME_NAME }
    : { current: ADE_DIR_NAME, legacy: LEGACY_ADE_DIR_NAME };
  const resolved = path.join(homeDir, chooseAdeDirName(homeDir, names, machineAdeHomeHoldsState));
  homeDirCache.set(key, resolved);
  return resolved;
}

/**
 * Forget the remembered folders, so the next resolve reads the disk again.
 * The migration calls it after a move; tests call it between cases.
 */
export function forgetResolvedAdeDirs(): void {
  projectDirCache.clear();
  homeDirCache.clear();
}

/**
 * DAEX-WINDOW: a `/`-separated relative path with each `.ade` segment written
 * `.daex`, so a matcher written for `.daex/...` also covers a path through
 * the `.ade` link or a project whose folder has not moved. When the window
 * ends this returns its input; delete it and its calls.
 */
export function withCurrentAdeDirName(relPath: string): string {
  return relPath.replace(/(^|\/)\.ade(?=\/|$)/gi, `$1${ADE_DIR_NAME}`);
}

/** DAEX-WINDOW: whether `<root>/.ade` is the link to `<root>/.daex` the move leaves. */
export function legacyAdeLinkLeadsToCurrent(projectRoot: string): boolean {
  const legacyPath = path.join(projectRoot, LEGACY_ADE_DIR_NAME);
  const stat = lstatOrNull(legacyPath);
  if (!stat?.isSymbolicLink()) return false;
  try {
    const target = fs.realpathSync.native(legacyPath);
    const current = fs.realpathSync.native(path.join(projectRoot, ADE_DIR_NAME));
    return process.platform === "win32" || process.platform === "darwin"
      ? target.toLowerCase() === current.toLowerCase()
      : target === current;
  } catch {
    return false;
  }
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
