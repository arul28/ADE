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
import { runGit } from "../git/git";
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
 * in its `.ade/` (rule 6). A folder with no `.git` tracks nothing. With a
 * `.git`, any failure (a timeout, git missing, a dubious-ownership refusal, a
 * corrupt or unreadable index) is null: the move waits rather than guess.
 * Runs through DAEX's own git runner (the resolved git, read-only env), off
 * the event loop.
 */
async function legacyFolderHasTrackedFiles(projectRoot: string, legacyName: string): Promise<boolean | null> {
  if (!lstatOrNull(path.join(projectRoot, ".git"))) return false;
  try {
    const result = await runGit(["-c", "core.quotepath=off", "ls-files", "-z", "--", legacyName], {
      cwd: projectRoot,
      timeoutMs: 10_000,
    });
    if (result.timedOut || result.exitCode !== 0) return null;
    return result.stdout.length > 0;
  } catch {
    return null;
  }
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

/** `pointer` re-spelled for `nextTarget`: absolute stays absolute (keeping its separators), relative stays relative to `fromDir`. */
function respellPointer(pointer: string, nextTarget: string, fromDir: string): string {
  if (path.isAbsolute(pointer)) return pointer.includes("\\") ? nextTarget : nextTarget.replace(/\\/g, "/");
  return path.relative(fromDir, nextTarget).replace(/\\/g, "/");
}

/**
 * Re-points git's record of every worktree that lived under `legacyDir` at the
 * same place under `currentDir`, and a lane's own `.git` file when it names
 * the old folder. Keeps each pointer's form: absolute stays absolute (with
 * git's own separators), relative stays relative. Only a lane that is now
 * under `currentDir` is re-pointed; worktrees elsewhere are not touched.
 * Reads and writes files only (no git process), so it is cheap enough to run
 * at every start: a record a crash or a full disk left behind is fixed the
 * next time. Returns how many pointers changed and how many could not be
 * written.
 */
function repointMovedWorktrees(args: {
  projectRoot: string;
  legacyDir: string;
  currentDir: string;
  logger?: MigrationLogger | null;
}): { changed: number; failed: number } {
  const none = { changed: 0, failed: 0 };
  const commonDir = resolveCommonGitDir(args.projectRoot);
  if (!commonDir) return none;
  const adminRoot = path.join(commonDir, "worktrees");
  let entries: string[];
  try {
    entries = fs.readdirSync(adminRoot);
  } catch {
    return none;
  }
  // Git may have recorded the project through another spelling of its path
  // (a symlinked root, 8.3 names): match the real path too.
  const legacyBases = new Set<string>([path.resolve(args.legacyDir)]);
  try {
    legacyBases.add(path.join(fs.realpathSync.native(args.projectRoot), path.basename(args.legacyDir)));
  } catch {
    // the given spelling is enough
  }
  const insideLegacy = (target: string): string | null => {
    for (const base of legacyBases) {
      const relative = relativeInside(base, target);
      if (relative !== null && relative !== "") return relative;
    }
    return null;
  };
  let changed = 0;
  let failed = 0;
  const write = (file: string, content: string, what: string) => {
    try {
      writeFileAtomically(file, content);
      changed += 1;
    } catch (error) {
      // The `.ade` link still leads git to the worktree; only the pointer
      // keeps the old spelling. Logged, not fatal, and tried again at the
      // next start (nothing records it as done).
      failed += 1;
      args.logger?.warn?.("daex_dir.worktree_repoint_failed", { record: file, what, error: errorText(error) });
    }
  };
  for (const name of entries.sort()) {
    const adminEntry = path.join(adminRoot, name);
    const recordPath = path.join(adminEntry, "gitdir");
    let pointer: string;
    try {
      pointer = fs.readFileSync(recordPath, "utf8").trim();
    } catch {
      continue;
    }
    if (!pointer) continue;
    const relative = insideLegacy(path.resolve(adminEntry, pointer));
    const laneGitFile = relative === null ? path.resolve(adminEntry, pointer) : path.join(args.currentDir, relative);
    if (relative !== null && fs.existsSync(path.dirname(laneGitFile))) {
      const next = respellPointer(pointer, laneGitFile, adminEntry);
      if (next !== pointer) write(recordPath, `${next}\n`, "gitdir");
    }
    // The lane's own `.git` file, when it names a git dir under the old folder.
    if (!isPathInside(laneGitFile, args.currentDir)) continue;
    let laneText: string;
    try {
      laneText = fs.readFileSync(laneGitFile, "utf8");
    } catch {
      continue;
    }
    const match = /^gitdir:\s*(.+?)\s*$/im.exec(laneText);
    if (!match?.[1]) continue;
    const laneDir = path.dirname(laneGitFile);
    const gitDirRelative = insideLegacy(path.resolve(laneDir, match[1]));
    if (gitDirRelative === null) continue;
    const nextGitDir = respellPointer(match[1], path.join(args.currentDir, gitDirRelative), laneDir);
    if (nextGitDir !== match[1]) write(laneGitFile, laneText.replace(match[1], nextGitDir), "lane .git");
  }
  return { changed, failed };
}

/**
 * DAEX-WINDOW: git records a crash or a full disk left naming the old folder.
 * A move killed between the rename and the link, or one that could not write
 * every record, leaves `.git/worktrees/<lane>/gitdir` naming `.ade/worktrees/...`;
 * every later start sees the new folder already in place ("current"), so the
 * move's own pass never runs again. They work only through the `.ade` link,
 * which goes when the window ends. Runs whenever the new folder is the real
 * one and the old name is a link or absent (a real `.ade` beside it may hold
 * lanes of its own). Cheap: file reads, no git process.
 */
function repairLeftoverWorktreeRecords(args: {
  parentDir: string;
  legacyPath: string;
  currentPath: string;
  logger?: MigrationLogger | null;
}): void {
  try {
    const { changed, failed } = repointMovedWorktrees({
      projectRoot: args.parentDir,
      legacyDir: args.legacyPath,
      currentDir: args.currentPath,
      logger: args.logger,
    });
    if (changed > 0 || failed > 0) {
      args.logger?.info?.("daex_dir.worktree_records_repaired", { parentDir: args.parentDir, changed, failed });
    }
  } catch (error) {
    args.logger?.warn?.("daex_dir.worktree_repair_failed", { parentDir: args.parentDir, error: errorText(error) });
  }
}

const WINDOWS_TRANSIENT_RENAME_CODES = new Set(["EPERM", "EBUSY", "EACCES"]);
const WINDOWS_RENAME_RETRY_DELAYS_MS = [50, 100, 150] as const;

function delayMs(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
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
    if (!legacyStat || legacyStat.isSymbolicLink()) {
      // Another process may have moved the folder after this process cached the
      // legacy path at module load (for example desktop early logging).
      forgetResolvedAdeDirs();
      forgetResolvedAdeLayouts();
      repairLeftoverWorktreeRecords({ parentDir: args.parentDir, legacyPath, currentPath, logger });
    }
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
    const tracked = knownTrackedProjects.has(args.parentDir) ? true : await legacyFolderHasTrackedFiles(args.parentDir, legacy);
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

  const checkBusy = async (): Promise<boolean> => {
    try {
      return await (args.isBusy?.() ?? false);
    } catch (error) {
      logger?.warn?.("daex_dir.busy_check_failed", { parentDir: args.parentDir, error: errorText(error) });
      return true;
    }
  };
  if (await checkBusy()) {
    logger?.info?.("daex_dir.move_deferred", { parentDir: args.parentDir, kind: args.kind, reason: "busy" });
    return { action: "kept-legacy", reason: "busy" };
  }

  let renameError: unknown = null;
  for (let retry = 0; ; retry += 1) {
    try {
      fs.renameSync(legacyPath, currentPath);
      renameError = null;
      break;
    } catch (error) {
      renameError = error;
      const code = errorCode(error);
      // Another process moved it between the checks and the rename (either
      // before creating the link -> ENOENT, or after creating the link ->
      // EISDIR/EPERM/EEXIST while `currentPath` is now a real directory).
      if (attempt < 2 && (code === "ENOENT" || isRealDirectory(currentPath))) {
        return migrateAdeDir(args, attempt + 1);
      }
      // On Windows, a transient handle (the update progress window reading
      // `install-steps.log`, antivirus, or a just-exited process) briefly
      // refuses directory rename with EPERM/EBUSY/EACCES.
      const retryDelay = process.platform === "win32" && code && WINDOWS_TRANSIENT_RENAME_CODES.has(code)
        ? WINDOWS_RENAME_RETRY_DELAYS_MS[retry]
        : undefined;
      if (retryDelay === undefined) break;
      await delayMs(retryDelay);
      if (attempt < 2 && isRealDirectory(currentPath)) {
        return migrateAdeDir(args, attempt + 1);
      }
      if (await checkBusy()) {
        logger?.info?.("daex_dir.move_deferred", { parentDir: args.parentDir, kind: args.kind, reason: "busy" });
        return { action: "kept-legacy", reason: "busy" };
      }
    }
  }
  if (renameError) {
    logger?.warn?.("daex_dir.move_failed", { parentDir: args.parentDir, kind: args.kind, error: errorText(renameError) });
    return { action: "kept-legacy", reason: "rename-failed", error: errorText(renameError) };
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
      const worktreesRepointed = repointMovedWorktrees({ projectRoot: args.parentDir, legacyDir: legacyPath, currentDir: currentPath, logger }).changed;
      return { action: "moved", linked: false, worktreesRepointed };
    }
  }

  forgetResolvedAdeDirs();
  forgetResolvedAdeLayouts();
  // A home folder that is itself a checkout (lanes under `~/.ade/worktrees`)
  // gets the same treatment as a project; anywhere else this finds no `.git`.
  const worktreesRepointed = repointMovedWorktrees({ projectRoot: args.parentDir, legacyDir: legacyPath, currentDir: currentPath, logger }).changed;
  logger?.info?.("daex_dir.moved", { parentDir: args.parentDir, kind: args.kind, worktreesRepointed });
  return { action: "moved", linked: true, worktreesRepointed };
}
