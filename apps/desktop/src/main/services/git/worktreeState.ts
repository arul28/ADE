import fs from "node:fs";
import path from "node:path";
import { runGit } from "./git";
import { isWithinDir } from "../shared/utils";
import { adeScaffoldFileContents } from "../../../shared/adeLayout";
import { markExpected } from "../../../shared/expectedError";
import { BRAND } from "../../../shared/brand";
import { ADE_DIR_NAME_PATTERN, ADE_DIR_NAMES, LEGACY_ADE_DIR_NAME, lstatOrNull } from "../../../shared/adeDirNames";

/** The reason describeUnsavedWorktreeWork gives for an uncommitted or untracked file. */
export const UNCOMMITTED_CHANGES_REASON = "Lane has uncommitted changes.";

/**
 * Why removing the worktree would lose work, as a sentence for the user, or
 * null when nothing would be lost. Work is an uncommitted or untracked file, a
 * changed submodule, or a submodule commit that no remote-tracking branch has.
 * `--ignore-submodules=none` keeps a user's `diff.ignoreSubmodules` from hiding
 * a changed submodule. Git keeps a worktree's submodule repositories inside the
 * worktree's own git dir, so removing the worktree removes their commits too.
 */
export async function describeUnsavedWorktreeWork(worktreePath: string, timeoutMs = 8_000): Promise<string | null> {
  const result = await runGit(["status", "--porcelain=v1", "--ignore-submodules=none"], { cwd: worktreePath, timeoutMs });
  if (result.exitCode !== 0) {
    // Git's own reason (a timeout, a missing folder, an index lock), so the
    // user and a report can tell why; the first line is enough.
    const reason = result.timedOut
      ? `git status did not finish within ${Math.round(timeoutMs / 1000)} seconds`
      : result.stderr.trim().split(/\r?\n/, 1)[0]?.slice(0, 300) || `git status exited with ${result.exitCode}`;
    const refusal = new Error(`${BRAND.NAME} could not verify whether the lane has uncommitted files (${reason}).`);
    // A checkout too slow for git status to answer in time (a huge repo, a
    // busy disk): the delete is refused and the person retries
    // (ADE-DESKTOP-C7). Git failing outright stays a report.
    throw result.timedOut ? markExpected(refusal, "environment") : refusal;
  }
  if (result.stdout.trim().length > 0) {
    // ADE's own `.ade/` scaffold, as ADE wrote it, is no one's work: a cloud
    // computer's main checkout of a repository that never committed it would
    // otherwise always read as unsaved, and its lane could never be freed.
    const changed = await countChangedFilesOutsideAdeScaffold(worktreePath, result.stdout, timeoutMs);
    if (changed !== 0) return UNCOMMITTED_CHANGES_REASON;
  }
  return await describeUnsavedSubmoduleWork(worktreePath, timeoutMs);
}

function nonEmptyLines(raw: string): string[] {
  return raw.split(/\r?\n/).filter((line) => line.trim().length > 0);
}

/** A `git status --porcelain=v1` line for an untracked path under `.daex/` or `.ade/` (DAEX-TRACKED-ADE). */
const UNTRACKED_ADE_LINE = new RegExp(String.raw`^\?\? "?${ADE_DIR_NAME_PATTERN}/`);
/** DAEX-WINDOW: the `.ade` link itself, which macOS and Linux list as one untracked file. */
const UNTRACKED_LEGACY_LINK_LINE = /^\?\? "?\.ade"?$/;

/** DAEX-WINDOW: whether `<checkout>/.ade` is a link (the one the move leaves), not a folder. */
function legacyFolderIsLink(checkoutPath: string): boolean {
  return Boolean(lstatOrNull(path.join(checkoutPath, LEGACY_ADE_DIR_NAME))?.isSymbolicLink());
}

/** Whether a file is exactly what DAEX writes under its data folder (path and content). */
async function isAdeScaffoldFile(checkoutPath: string, relativeToCheckout: string): Promise<boolean> {
  const underAde = relativeToCheckout.replace(new RegExp(String.raw`^${ADE_DIR_NAME_PATTERN}/`), "");
  const expected = adeScaffoldFileContents().get(underAde);
  if (expected === undefined) return false;
  try {
    const actual = await fs.promises.readFile(path.join(checkoutPath, ...relativeToCheckout.split("/")), "utf8");
    return actual.replace(/\r\n/g, "\n") === expected;
  } catch {
    return false;
  }
}

/**
 * The changed files of a checkout, from `git status --porcelain=v1`, leaving
 * out the files DAEX itself writes under its data folder when it opens a
 * project, and the `.ade` link the folder move leaves.
 * Status collapses an untracked folder into one line (`?? .ade/`), so the
 * untracked files under `.ade/` are listed again one by one, and each counts
 * unless it is exactly a file of ADE's scaffold. Tracked changes always count.
 * Null when git fails.
 */
export async function countChangedFilesOutsideAdeScaffold(checkoutPath: string, statusStdout: string, timeoutMs: number): Promise<number | null> {
  const linkIsOurs = legacyFolderIsLink(checkoutPath);
  const lines = nonEmptyLines(statusStdout).filter((line) => !(linkIsOurs && UNTRACKED_LEGACY_LINK_LINE.test(line)));
  const others = lines.filter((line) => !UNTRACKED_ADE_LINE.test(line));
  if (others.length === lines.length) return lines.length;
  const untracked = await runGit(["ls-files", "--others", "--exclude-standard", "--", ...ADE_DIR_NAMES], { cwd: checkoutPath, timeoutMs });
  if (untracked.exitCode !== 0) return null;
  const files = nonEmptyLines(untracked.stdout)
    .map((line) => line.trim())
    .filter((file) => !(linkIsOurs && file === LEGACY_ADE_DIR_NAME));
  const scaffold = await Promise.all(files.map((file) => isAdeScaffoldFile(checkoutPath, file)));
  return others.length + scaffold.filter((isScaffold) => !isScaffold).length;
}

/** True when removing the worktree would lose work; see describeUnsavedWorktreeWork. */
export async function readWorktreeDirty(worktreePath: string, timeoutMs = 8_000): Promise<boolean> {
  return (await describeUnsavedWorktreeWork(worktreePath, timeoutMs)) !== null;
}

const SUBMODULE_INSPECT_MAX_DEPTH = 4;

/**
 * "any-doubt" counts what ADE cannot prove safe (a plain delete stops and
 * asks); "found" counts only work that is really there, for a discard that
 * has no copy to fall back on and no one left to ask.
 */
type RepoWorkMode = "any-doubt" | "found";

function realPathOrNull(target: string): string | null {
  try {
    return fs.realpathSync.native(target);
  } catch {
    return null;
  }
}

/** Reflog actions that create a commit, as opposed to moving to a fetched one. */
const COMMIT_MADE_HERE = /^(commit|merge|cherry-pick|revert|am|rebase)\b/;
const REFLOG_SCAN_LIMIT = "2000";

/** True when HEAD's reflog shows a commit no remote has was created in this repository. */
async function headHoldsCommitsMadeHere(repoPath: string, timeoutMs: number): Promise<boolean> {
  const notOnRemote = await runGit(["rev-list", "-n", REFLOG_SCAN_LIMIT, "HEAD", "--not", "--remotes"], { cwd: repoPath, timeoutMs });
  const commits = new Set(notOnRemote.stdout.split(/\r?\n/).filter(Boolean));
  if (notOnRemote.exitCode !== 0 || commits.size === 0) return false;
  const reflog = await runGit(["reflog", "show", "-n", REFLOG_SCAN_LIMIT, "--format=%H %gs", "HEAD"], { cwd: repoPath, timeoutMs });
  return reflog.stdout.split(/\r?\n/).some((line) => {
    const space = line.indexOf(" ");
    return space > 0 && commits.has(line.slice(0, space)) && COMMIT_MADE_HERE.test(line.slice(space + 1));
  });
}

/**
 * What only `repoPath`, a git repository inside the lane, holds: uncommitted
 * changes or commits no remote-tracking branch has. `label` names it in the
 * sentence ("submodule vendor/x"). Null when nothing would be lost.
 */
async function describeRepoWork(
  repoPath: string,
  label: string,
  timeoutMs: number,
  depth: number,
  mode: RepoWorkMode,
  pinnedCommit: string | null,
): Promise<string | null> {
  const name = label.charAt(0).toUpperCase() + label.slice(1);
  const atDepthLimit = depth + 1 >= SUBMODULE_INSPECT_MAX_DEPTH;
  if (atDepthLimit && mode !== "found") return `${name} is nested too deep for ${BRAND.NAME} to check.`;
  const couldNotCheck = (stderr: string, exitCode: number | null) =>
    mode === "found" ? null : `${BRAND.NAME} could not check ${label}: ${stderr.trim() || `git exited ${exitCode}`}`;
  // Each repository answers for itself; a nested one is checked below.
  const dirty = await runGit(["status", "--porcelain=v1", "--ignore-submodules=all"], { cwd: repoPath, timeoutMs });
  if (dirty.exitCode !== 0) return couldNotCheck(dirty.stderr, dirty.exitCode);
  if (dirty.stdout.trim().length > 0) return `${name} has uncommitted changes.`;
  const remotes = await runGit(["remote"], { cwd: repoPath, timeoutMs });
  if (remotes.exitCode !== 0) return couldNotCheck(remotes.stderr, remotes.exitCode);
  if (!remotes.stdout.trim()) return `${name} has no remote, so its commits may exist only in this lane.`;
  // Only a remote-tracking ref proves a commit is saved. A tag cannot: it may
  // never have been pushed, and it lives in this worktree's own submodule
  // repository, which the removal deletes.
  // A checkout of the commit the parent pins, fetched by tag or shallowly,
  // has no remote-tracking ref for it and still holds nothing of its own.
  // Only `found` may lean on that, and only for commits not made here.
  const head = mode === "found" && pinnedCommit
    ? (await runGit(["rev-parse", "HEAD"], { cwd: repoPath, timeoutMs })).stdout.trim()
    : null;
  const headIsPinned = head !== null && head === pinnedCommit;
  const unpushed = await runGit(
    ["rev-list", "-n", "1", ...(headIsPinned ? [] : ["HEAD"]), "--branches", "--not", "--remotes"],
    { cwd: repoPath, timeoutMs },
  );
  if (unpushed.exitCode !== 0) return couldNotCheck(unpushed.stderr, unpushed.exitCode);
  if (unpushed.stdout.trim().length > 0) return `${name} has commits that no remote has.`;
  if (headIsPinned && await headHoldsCommitsMadeHere(repoPath, timeoutMs)) return `${name} has commits that no remote has.`;
  return atDepthLimit ? null : describeUnsavedSubmoduleWork(repoPath, timeoutMs, depth + 1, mode);
}

/**
 * Why a git repository in the lane that is not a registered submodule (a
 * clone sitting in the folder) holds work removing the worktree would lose.
 */
export async function describeUnsavedNestedRepoWork(repoPath: string, relPath: string, timeoutMs = 8_000): Promise<string | null> {
  return describeRepoWork(repoPath, `git repository ${relPath}`, timeoutMs, 0, "found", null);
}

/**
 * Work in the other git repositories inside a lane (its submodules and any
 * untracked clones), found for certain. ADE's saved copy of a lane holds the
 * parent repository only, so a discard stops for this. A status that fails
 * here finds nothing; the save that follows reads it again and stops.
 */
export async function describeWorkInOtherRepos(worktreePath: string, timeoutMs = 8_000): Promise<string | null> {
  const submoduleWork = await describeUnsavedSubmoduleWork(worktreePath, timeoutMs, 0, "found");
  if (submoduleWork) return submoduleWork;
  const status = await runGit(["status", "--porcelain=v1", "-z", "--ignore-submodules=all"], { cwd: worktreePath, timeoutMs });
  if (status.exitCode !== 0) return null;
  for (const entry of status.stdout.split("\0")) {
    if (!entry.startsWith("?? ") || !entry.endsWith("/")) continue;
    const relPath = entry.slice(3, -1);
    const repoPath = path.join(worktreePath, relPath);
    if (!fs.existsSync(path.join(repoPath, ".git"))) continue;
    const work = await describeUnsavedNestedRepoWork(repoPath, relPath, timeoutMs);
    if (work) return work;
  }
  return null;
}

/**
 * Why a submodule under `repoPath` holds work that removing the worktree would
 * lose, or null. A submodule ADE cannot inspect counts as holding work, so the
 * delete stops and says which one; a force delete still removes it unless
 * `mode` is "found" and the work is there for certain.
 */
async function describeUnsavedSubmoduleWork(
  repoPath: string,
  timeoutMs = 8_000,
  depth = 0,
  mode: RepoWorkMode = "any-doubt",
): Promise<string | null> {
  if (!fs.existsSync(path.join(repoPath, ".gitmodules"))) return null;
  const listed = await runGit(
    ["config", "-z", "--file", ".gitmodules", "--get-regexp", "^submodule\\..*\\.path$"],
    { cwd: repoPath, timeoutMs },
  );
  // Exit 1 means no submodule path is configured.
  if (listed.exitCode === 1) return null;
  if (listed.exitCode !== 0) {
    return mode === "found" ? null : `${BRAND.NAME} could not read the submodule list in ${repoPath}: ${listed.stderr.trim() || `git exited ${listed.exitCode}`}`;
  }
  const realRepoPath = realPathOrNull(repoPath) ?? repoPath;
  for (const record of listed.stdout.split("\0")) {
    const newline = record.indexOf("\n");
    const relPath = newline >= 0 ? record.slice(newline + 1) : "";
    if (!relPath) continue;
    const submodulePath = path.resolve(repoPath, relPath);
    // `path = .` names the lane itself, and a path outside it is not a
    // submodule of this lane.
    if (submodulePath === repoPath || !isWithinDir(repoPath, submodulePath)) continue;
    // Git skips a path that is not a folder; it is not a submodule checkout.
    let stats: fs.Stats | undefined;
    try {
      stats = fs.statSync(submodulePath, { throwIfNoEntry: false });
    } catch (error) {
      if (mode === "found") continue;
      return `${BRAND.NAME} could not check submodule ${relPath}: ${error instanceof Error ? error.message : String(error)}`;
    }
    if (!stats?.isDirectory()) continue;
    const realSubmodulePath = realPathOrNull(submodulePath);
    if (!realSubmodulePath || realSubmodulePath === realRepoPath || !isWithinDir(realRepoPath, realSubmodulePath)) {
      if (mode === "found") continue;
      return `Submodule ${relPath} points outside the lane, so ${BRAND.NAME} cannot check it.`;
    }
    if (!fs.existsSync(path.join(submodulePath, ".git"))) {
      // Git skips the folder of an uninitialized submodule in its own checks,
      // and `worktree remove` deletes whatever is in it. An empty one holds
      // nothing; check the next submodule.
      let entries: string[];
      try {
        entries = fs.readdirSync(submodulePath);
      } catch (error) {
        if (mode === "found") continue;
        return `${BRAND.NAME} could not check submodule folder ${relPath}: ${error instanceof Error ? error.message : String(error)}`;
      }
      if (entries.length > 0) return `Submodule folder ${relPath} holds files that are not in any repository.`;
      continue;
    }
    const pinned = mode === "found"
      ? (await runGit(["rev-parse", "--verify", "--quiet", `HEAD:${relPath}`], { cwd: repoPath, timeoutMs })).stdout.trim() || null
      : null;
    const work = await describeRepoWork(submodulePath, `submodule ${relPath}`, timeoutMs, depth, mode, pinned);
    if (work) return work;
  }
  return null;
}
