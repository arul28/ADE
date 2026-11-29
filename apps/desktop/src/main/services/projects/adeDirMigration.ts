import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import {
  chooseAdeDirName,
  dataFolderNames,
  forgetResolvedAdeDirs,
  isRealDirectory,
  linkLeadsTo,
  lstatOrNull,
  machineAdeHomeHoldsState,
  projectAdeDirHoldsState,
} from "../../../shared/adeDirNames";
import { isPathInside } from "../shared/pathCompare";
import { forgetResolvedAdeLayouts } from "../../../shared/adeLayout";

/**
 * Moves a DAEX data folder from its old name to its new one: a project's
 * `.ade/` to `.daex/`, the machine's `~/.ade` to `~/.daex` (`~/.ade-alpha` to
 * `~/.daex-alpha`).
 *
 * The rules, in order of importance:
 *
 * 1. Nothing is ever deleted or overwritten. When both names hold a folder,
 *    nothing moves and nothing merges; the resolver picks one
 *    (`chooseAdeDirName`) and this logs it. The one removal is an EMPTY
 *    `.daex` folder beside a real `.ade` (`rmdir` refuses anything else).
 * 2. It runs only at a start, before anything opens files in the folder, and
 *    only when the caller says nothing else is running there (`isBusy`).
 * 3. The move is one `rename` on one filesystem. On Windows a rename of a
 *    folder with any file or working directory open inside fails; that, a
 *    permission error or a cross-device error leaves `.ade` exactly as it was,
 *    and the next start tries again.
 * 4. Right after the rename `.ade` comes back as a link to `.daex` (a junction
 *    on Windows, which needs no admin rights; a relative symlink elsewhere), so
 *    an older DAEX, the other channel, a downgrade, an open shell and every
 *    stored absolute path keep working. A link that cannot be made undoes the
 *    rename: there is never a moved folder without its link.
 * 5. A project's git worktrees under `.ade/worktrees` are re-pointed: git
 *    records each one's absolute (or relative) path in
 *    `<common git dir>/worktrees/<name>/gitdir`, and those files are rewritten
 *    to the `.daex/worktrees/...` path. The worktree's own `.git` file names
 *    the main repository, which did not move, so it is left alone.
 * 6. A project whose repository tracks files in `.ade/` (its `.gitignore`,
 *    shared skills, templates or workflows) never moves: the rename would show
 *    every tracked file as deleted on macOS and Linux, a commit-all would
 *    commit the rename to the team's repository, and a `git stash` or
 *    `checkout -- .` would put a real `.ade` back beside `.daex`. It keeps
 *    `.ade` (reason `tracked-files`; DAEX-TRACKED-ADE).
 *
 * DAEX-WINDOW: when the window ends, delete this module and its callers, and
 * the `.ade` links it made (one cleanup pass that removes a link only when it
 * points at the `.daex` beside it).
 */

export type AdeDirMigrationKind = "project" | "home";

export type AdeDirMigrationOutcome =
  /** Neither name exists yet: a new project or machine. Nothing to do. */
  | { action: "fresh" }
  /** Already on the new name; `linked` says whether the old name is (now) a link to it. */
  | { action: "current"; linked: boolean }
  /** Moved this time. */
  | { action: "moved"; linked: boolean; worktreesRepointed: number }
  /** Still on the old name this run; the next start tries again unless `reason` is permanent. */
  | { action: "kept-legacy"; reason: AdeDirKeepReason; error?: string }
  /** Both names hold a real folder. Nothing moved; `using` is the one the resolver picks. */
  | { action: "both-exist"; using: string };

export type AdeDirKeepReason =
  | "busy"
  | "rename-failed"
  | "link-failed"
  /** `.ade` is itself a link (to somewhere the person chose). Left alone. */
  | "legacy-is-link"
  /** `.ade` is a file, or `.daex` is a link or a file: nothing safe to do. */
  | "unexpected-entry"
  /**
   * DAEX-TRACKED-ADE: the repository tracks files in `.ade/`, so the project
   * keeps its folder (rule 6). Permanent until the person moves it.
   */
  | "tracked-files";

type MigrationLogger = {
  info?: (event: string, data: Record<string, unknown>) => void;
  warn?: (event: string, data: Record<string, unknown>) => void;
  /** A problem worth an error report (a move that left no link, a link that could not be made). */
  error?: (event: string, data: Record<string, unknown>) => void;
};

export type AdeDirMigrationArgs = {
  /** The folder that holds the data folder: the project root, or the user's home folder. */
  parentDir: string;
  kind: AdeDirMigrationKind;
  /** For a machine home: the package channel (`alpha` uses `.daex-alpha`). */
  channel?: string | null;
  /**
   * Whether some other process has the folder open now. Asked only when a move
   * would happen. A check that cannot decide should answer true.
   */
  isBusy?: () => boolean | Promise<boolean>;
  logger?: MigrationLogger | null;
};

const names = (kind: AdeDirMigrationKind, channel: string | null | undefined) => dataFolderNames(kind, channel ?? null);

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function errorCode(error: unknown): string | undefined {
  return (error as NodeJS.ErrnoException | null)?.code;
}

const knownTrackedProjects = new Set<string>();

/**
 * DAEX-TRACKED-ADE: whether the repository at `projectRoot` tracks any file
 * in its `.ade/` (rule 6). Null when git cannot say (a timeout, a broken
 * index): the move waits rather than guess. A folder that is not a git
 * checkout tracks nothing.
 */
function legacyFolderHasTrackedFiles(projectRoot: string, legacyName: string): boolean | null {
  if (!lstatOrNull(path.join(projectRoot, ".git"))) return false;
  const result = spawnSync("git", ["-c", "core.quotepath=off", "ls-files", "-z", "--", legacyName], {
    cwd: projectRoot,
    encoding: "utf8",
    timeout: 10_000,
    windowsHide: true,
    env: { ...process.env, GIT_OPTIONAL_LOCKS: "0" },
  });
  if (result.error || result.status === null) return null;
  // Exit 128: not a git checkout after all (a stray `.git` file or folder).
  if (result.status !== 0) return result.status === 128 ? false : null;
  return result.stdout.length > 0;
}

/**
 * DAEX-WINDOW: makes `legacyPath` a link to `currentPath`. A junction on
 * Windows (absolute, and no admin rights or developer mode needed); a relative
 * symlink elsewhere, so a project folder moved as a whole keeps a working link.
 */
function createLegacyAdeDirLink(currentPath: string, legacyPath: string): void {
  if (process.platform === "win32") {
    fs.symlinkSync(path.resolve(currentPath), legacyPath, "junction");
    return;
  }
  fs.symlinkSync(path.basename(currentPath), legacyPath, "dir");
}

/**
 * DAEX-WINDOW: the `.ade` link beside a folder already on the new name: made
 * when missing, left alone when anything else is there.
 */
function ensureLegacyLink(currentPath: string, legacyPath: string, logger: MigrationLogger | null | undefined): boolean {
  const legacy = lstatOrNull(legacyPath);
  if (legacy) return legacy.isSymbolicLink() && linkLeadsTo(legacyPath, currentPath);
  try {
    createLegacyAdeDirLink(currentPath, legacyPath);
    return true;
  } catch (error) {
    // Another process made it first: fine when it leads here.
    if (errorCode(error) === "EEXIST") return linkLeadsTo(legacyPath, currentPath);
    logger?.error?.("daex_dir.link_failed", { path: legacyPath, error: errorText(error) });
    return false;
  }
}

/**
 * DAEX-WINDOW: gives a folder already on the new name its old-name link, when
 * nothing is at the old name. For a new project or machine, so an older DAEX
 * that opens it shares its data instead of starting a second `.ade`.
 */
export function ensureLegacyAdeDirLink(args: {
  parentDir: string;
  kind: AdeDirMigrationKind;
  channel?: string | null;
  logger?: MigrationLogger | null;
}): boolean {
  const { current, legacy } = names(args.kind, args.channel);
  const currentPath = path.join(args.parentDir, current);
  if (!isRealDirectory(currentPath)) return false;
  return ensureLegacyLink(currentPath, path.join(args.parentDir, legacy), args.logger);
}

function isEmptyDirectory(dir: string): boolean {
  try {
    return fs.readdirSync(dir).length === 0;
  } catch {
    return false;
  }
}

/** The repository's common git dir for a checkout at `root`, or null. Reads files only. */
function resolveCommonGitDir(root: string): string | null {
  const dotGit = path.join(root, ".git");
  const stat = lstatOrNull(dotGit);
  if (!stat) return null;
  let gitDir: string;
  if (stat.isDirectory()) {
    gitDir = dotGit;
  } else if (stat.isFile()) {
    const match = /^gitdir:\s*(.+?)\s*$/im.exec(fs.readFileSync(dotGit, "utf8"));
    if (!match?.[1]) return null;
    gitDir = path.resolve(root, match[1]);
  } else {
    return null;
  }
  try {
    const commondir = fs.readFileSync(path.join(gitDir, "commondir"), "utf8").trim();
    if (commondir) return path.resolve(gitDir, commondir);
  } catch {
    // A main checkout has no `commondir`: its git dir is the common one.
  }
  return gitDir;
}

/** `candidate` relative to `base` when it is inside it (by the platform's case rules), else null. */
function relativeInside(base: string, candidate: string): string | null {
  if (!isPathInside(candidate, base)) return null;
  return path.resolve(candidate).slice(path.resolve(base).length).replace(/^[\\/]/, "");
}

function writeFileAtomically(file: string, content: string): void {
  let mode: number | undefined;
  try {
    mode = fs.statSync(file).mode & 0o777;
  } catch {
    mode = undefined;
  }
  const temp = `${file}.daex-move-${process.pid}`;
  fs.writeFileSync(temp, content, mode === undefined ? undefined : { mode });
  fs.renameSync(temp, file);
}

/**
 * Re-points git's record of every worktree that lived under `legacyDir` at the
 * same place under `currentDir`. Keeps each record's form: absolute stays
 * absolute (with git's own separators), relative stays relative. Returns how
 * many records changed. Worktrees elsewhere are not touched.
 */
function repointMovedWorktrees(args: {
  projectRoot: string;
  legacyDir: string;
  currentDir: string;
  logger?: MigrationLogger | null;
}): number {
  const commonDir = resolveCommonGitDir(args.projectRoot);
  if (!commonDir) return 0;
  const adminRoot = path.join(commonDir, "worktrees");
  let entries: string[];
  try {
    entries = fs.readdirSync(adminRoot);
  } catch {
    return 0;
  }
  // Git may have recorded the project through another spelling of its path
  // (a symlinked root, 8.3 names): match the real path too.
  const legacyBases = new Set<string>([path.resolve(args.legacyDir)]);
  try {
    legacyBases.add(path.join(fs.realpathSync.native(args.projectRoot), path.basename(args.legacyDir)));
  } catch {
    // the given spelling is enough
  }
  let changed = 0;
  for (const name of entries.sort()) {
    const recordPath = path.join(adminRoot, name, "gitdir");
    let pointer: string;
    try {
      pointer = fs.readFileSync(recordPath, "utf8").trim();
    } catch {
      continue;
    }
    if (!pointer) continue;
    const adminEntry = path.join(adminRoot, name);
    const laneGitFile = path.resolve(adminEntry, pointer);
    let relative: string | null = null;
    for (const base of legacyBases) {
      relative = relativeInside(base, laneGitFile);
      if (relative !== null) break;
    }
    if (relative === null || relative === "") continue;
    const nextGitFile = path.join(args.currentDir, relative);
    let next: string;
    if (path.isAbsolute(pointer)) {
      next = pointer.includes("\\") ? nextGitFile : nextGitFile.replace(/\\/g, "/");
    } else {
      next = path.relative(adminEntry, nextGitFile).replace(/\\/g, "/");
    }
    if (next === pointer) continue;
    try {
      writeFileAtomically(recordPath, `${next}\n`);
      changed += 1;
    } catch (error) {
      // The `.ade` link still leads git to the worktree; only the listing
      // keeps the old spelling. Logged, not fatal.
      args.logger?.warn?.("daex_dir.worktree_repoint_failed", { record: recordPath, error: errorText(error) });
    }
  }
  return changed;
}

/**
 * Moves the data folder under `parentDir` to its new name when it is safe to,
 * and makes sure the old name links to the new one. Never throws for a folder
 * it cannot move: the outcome says why, and the caller keeps working from the
 * folder the resolver picks.
 */
export async function migrateAdeDir(args: AdeDirMigrationArgs, attempt = 0): Promise<AdeDirMigrationOutcome> {
  const { current, legacy } = names(args.kind, args.channel);
  const currentPath = path.join(args.parentDir, current);
  const legacyPath = path.join(args.parentDir, legacy);
  const logger = args.logger;
  const holdsState = args.kind === "project" ? projectAdeDirHoldsState : machineAdeHomeHoldsState;
  const legacyStat = lstatOrNull(legacyPath);
  const currentStat = lstatOrNull(currentPath);

  if (currentStat && isRealDirectory(currentPath)) {
    if (!legacyStat) return { action: "current", linked: ensureLegacyLink(currentPath, legacyPath, logger) };
    if (legacyStat.isSymbolicLink()) {
      const linked = linkLeadsTo(legacyPath, currentPath);
      if (!linked) logger?.warn?.("daex_dir.legacy_link_elsewhere", { path: legacyPath });
      return { action: "current", linked };
    }
    if (legacyStat.isDirectory() && isEmptyDirectory(currentPath)) {
      // An empty new folder (made by hand, or by a build that crashed before
      // writing anything) beside the real data: `rmdir` removes only an empty
      // folder, then the move proceeds as if it was never there.
      try {
        fs.rmdirSync(currentPath);
      } catch (error) {
        logger?.warn?.("daex_dir.empty_remove_failed", { path: currentPath, error: errorText(error) });
        return { action: "both-exist", using: current };
      }
      return attempt < 2 ? migrateAdeDir(args, attempt + 1) : { action: "kept-legacy", reason: "rename-failed" };
    }
    const using = chooseAdeDirName(args.parentDir, { current, legacy }, holdsState);
    logger?.warn?.("daex_dir.both_exist", { parentDir: args.parentDir, using });
    return { action: "both-exist", using };
  }

  if (currentStat) {
    logger?.warn?.("daex_dir.unexpected_entry", { path: currentPath });
    return { action: "kept-legacy", reason: "unexpected-entry" };
  }
  if (!legacyStat) return { action: "fresh" };
  if (legacyStat.isSymbolicLink()) return { action: "kept-legacy", reason: "legacy-is-link" };
  if (!legacyStat.isDirectory()) {
    logger?.warn?.("daex_dir.unexpected_entry", { path: legacyPath });
    return { action: "kept-legacy", reason: "unexpected-entry" };
  }

  if (args.kind === "project") {
    // Asked once per process: a tracked folder stays tracked for this run.
    const tracked = knownTrackedProjects.has(args.parentDir) ? true : legacyFolderHasTrackedFiles(args.parentDir, legacy);
    if (tracked !== false) {
      if (tracked === null) {
        logger?.info?.("daex_dir.move_deferred", { parentDir: args.parentDir, kind: args.kind, reason: "git-unreadable" });
        return { action: "kept-legacy", reason: "busy" };
      }
      if (!knownTrackedProjects.has(args.parentDir)) {
        knownTrackedProjects.add(args.parentDir);
        logger?.info?.("daex_dir.move_skipped", { parentDir: args.parentDir, reason: "tracked-files" });
      }
      return { action: "kept-legacy", reason: "tracked-files" };
    }
  }

  let busy = true;
  try {
    busy = await (args.isBusy?.() ?? false);
  } catch (error) {
    logger?.warn?.("daex_dir.busy_check_failed", { parentDir: args.parentDir, error: errorText(error) });
    busy = true;
  }
  if (busy) {
    logger?.info?.("daex_dir.move_deferred", { parentDir: args.parentDir, kind: args.kind, reason: "busy" });
    return { action: "kept-legacy", reason: "busy" };
  }

  try {
    fs.renameSync(legacyPath, currentPath);
  } catch (error) {
    // Another process moved it between the checks and the rename: look again.
    if (errorCode(error) === "ENOENT" && attempt < 2) return migrateAdeDir(args, attempt + 1);
    logger?.warn?.("daex_dir.move_failed", { parentDir: args.parentDir, kind: args.kind, error: errorText(error) });
    return { action: "kept-legacy", reason: "rename-failed", error: errorText(error) };
  }

  if (!ensureLegacyLink(currentPath, legacyPath, logger)) {
    // No link, no move: put the folder back under its old name.
    try {
      fs.renameSync(currentPath, legacyPath);
      return { action: "kept-legacy", reason: "link-failed" };
    } catch (error) {
      // Someone created `.ade` in the gap. The data is whole in `.daex`, which
      // the resolver prefers; the stray `.ade` is left for a person to look at.
      // Git's worktree records are re-pointed all the same: they name the old
      // path, and with no link a `git worktree prune` would drop every lane.
      logger?.error?.("daex_dir.move_unlinked", { parentDir: args.parentDir, error: errorText(error) });
      forgetResolvedAdeDirs();
      forgetResolvedAdeLayouts();
      const worktreesRepointed = args.kind === "project"
        ? repointMovedWorktrees({ projectRoot: args.parentDir, legacyDir: legacyPath, currentDir: currentPath, logger })
        : 0;
      return { action: "moved", linked: false, worktreesRepointed };
    }
  }

  forgetResolvedAdeDirs();
  forgetResolvedAdeLayouts();
  const worktreesRepointed = args.kind === "project"
    ? repointMovedWorktrees({ projectRoot: args.parentDir, legacyDir: legacyPath, currentDir: currentPath, logger })
    : 0;
  logger?.info?.("daex_dir.moved", { parentDir: args.parentDir, kind: args.kind, worktreesRepointed });
  return { action: "moved", linked: true, worktreesRepointed };
}
