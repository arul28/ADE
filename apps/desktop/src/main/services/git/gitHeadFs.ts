import fs from "node:fs";
import path from "node:path";

/**
 * The answer of {@link readHeadShaViaFs}:
 * - `ok`: the commit `HEAD` names, read from the files git writes.
 * - `missing`: the worktree folder is gone. Do not ask git.
 * - `unborn`: `HEAD` names a branch with no commit yet. `git rev-parse HEAD`
 *   fails here too, so do not ask git.
 * - `fallback`: the layout is not the plain one this reader knows (reftable,
 *   a redirected `GIT_DIR`, an odd file, an I/O error). Ask git.
 */
export type HeadShaFsResult =
  | { status: "ok"; sha: string }
  | { status: "missing" }
  | { status: "unborn" }
  | { status: "fallback"; reason: string };

const OID_RE = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const MAX_SYMREF_HOPS = 5;
/** A bigger `packed-refs` goes to git instead of into memory on every poll. */
const MAX_PACKED_REFS_BYTES = 16 * 1024 * 1024;
/** `HEAD`, `.git`, `commondir` and loose refs are one line each. */
const MAX_SMALL_FILE_BYTES = 64 * 1024;

function errCode(error: unknown): string | undefined {
  return (error as NodeJS.ErrnoException | null)?.code;
}

function firstLine(text: string): string {
  return text.split(/\r?\n/, 1)[0]?.trim() ?? "";
}

/** A layout this reader does not handle; the caller asks git. */
class FsHeadFallback extends Error {
  constructor(readonly reason: string) {
    super(reason);
  }
}

/**
 * Open with O_NONBLOCK (POSIX only; 0 on Windows) so a FIFO at a git path
 * never blocks the poll, then accept only a regular file.
 */
const OPEN_FLAGS = fs.constants.O_RDONLY | (fs.constants.O_NONBLOCK ?? 0);

async function readRegularFile(file: string, maxBytes: number): Promise<string> {
  const handle = await fs.promises.open(file, OPEN_FLAGS);
  try {
    const stat = await handle.stat();
    if (!stat.isFile()) throw new FsHeadFallback("not_regular_file");
    if (stat.size > maxBytes) throw new FsHeadFallback("file_too_big");
    const buffer = Buffer.alloc(Math.min(maxBytes, Math.max(stat.size, 0)));
    let totalRead = 0;
    while (totalRead < buffer.length) {
      const { bytesRead } = await handle.read(buffer, totalRead, buffer.length - totalRead, totalRead);
      if (bytesRead === 0) break;
      totalRead += bytesRead;
    }
    return buffer.subarray(0, totalRead).toString("utf8");
  } finally {
    await handle.close();
  }
}

function readSmallFile(file: string): Promise<string> {
  return readRegularFile(file, MAX_SMALL_FILE_BYTES);
}

/** A safe ref name under `refs/`: no traversal, no absolute path, no NUL or backslash. */
function isSafeRefName(ref: string): boolean {
  if (!ref.startsWith("refs/")) return false;
  if (ref.includes("\0") || ref.includes("\\") || ref.includes(":")) return false;
  if (path.posix.isAbsolute(ref) || path.win32.isAbsolute(ref)) return false;
  return ref.split("/").every((part) => part !== "" && part !== "." && part !== "..");
}

type GitDirs = { gitDir: string; commonDir: string };

async function resolveGitDirs(worktreePath: string): Promise<GitDirs | HeadShaFsResult> {
  const dotGit = path.join(worktreePath, ".git");
  let stat: fs.Stats;
  try {
    stat = await fs.promises.stat(dotGit);
  } catch (error) {
    if (errCode(error) === "ENOENT" || errCode(error) === "ENOTDIR") {
      // No `.git`: if the folder is gone, skip. If the folder is still there,
      // git walks up to a parent repository; keep that old answer.
      try {
        await fs.promises.access(worktreePath);
      } catch {
        return { status: "missing" };
      }
      return { status: "fallback", reason: "no_dot_git" };
    }
    return { status: "fallback", reason: "dot_git_unreadable" };
  }
  let gitDir = dotGit;
  if (!stat.isDirectory()) {
    if (!stat.isFile()) return { status: "fallback", reason: "dot_git_odd" };
    const match = /^gitdir:\s*(.+)$/.exec(firstLine(await readSmallFile(dotGit)));
    const pointer = match?.[1]?.trim();
    if (!pointer || pointer.includes("\0")) return { status: "fallback", reason: "dot_git_file_odd" };
    gitDir = path.resolve(worktreePath, pointer);
  }
  // Git honors `commondir` in a `.git` folder too, not only in a linked worktree's admin folder.
  let commonDir = gitDir;
  try {
    const common = firstLine(await readSmallFile(path.join(gitDir, "commondir")));
    if (common && !common.includes("\0")) commonDir = path.resolve(gitDir, common);
  } catch (error) {
    if (errCode(error) !== "ENOENT") return { status: "fallback", reason: "commondir_unreadable" };
  }
  return { gitDir, commonDir };
}

/**
 * One loose ref file: its first line, or null when absent (a folder of that
 * name holds other refs, so it is absent too). A symlink goes to git, which
 * reads its target as a ref name, not as a file path.
 */
async function readLooseRef(file: string): Promise<string | null> {
  let stat: fs.Stats;
  try {
    stat = await fs.promises.lstat(file);
  } catch (error) {
    const code = errCode(error);
    if (code === "ENOENT" || code === "ENOTDIR") return null;
    throw error;
  }
  if (stat.isSymbolicLink()) throw new FsHeadFallback("loose_ref_symlink");
  if (stat.isDirectory()) return null;
  if (!stat.isFile()) throw new FsHeadFallback("loose_ref_not_regular");
  try {
    return firstLine(await readSmallFile(file));
  } catch (error) {
    if (errCode(error) === "ENOENT") return null;
    throw error;
  }
}

async function readPackedRef(commonDir: string, ref: string): Promise<string | null | "too_big"> {
  const file = path.join(commonDir, "packed-refs");
  let text: string;
  try {
    text = await readRegularFile(file, MAX_PACKED_REFS_BYTES);
  } catch (error) {
    if (errCode(error) === "ENOENT") return null;
    if (error instanceof FsHeadFallback && error.reason === "file_too_big") return "too_big";
    throw error;
  }
  const suffix = ` ${ref}`;
  for (const raw of text.split("\n")) {
    const line = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
    if (!line || line.startsWith("#") || line.startsWith("^")) continue;
    if (!line.endsWith(suffix)) continue;
    const oid = line.slice(0, line.length - suffix.length);
    return OID_RE.test(oid) ? oid : null;
  }
  return null;
}

/**
 * Read the commit `HEAD` names in `worktreePath` from `.git` files, with no git
 * process. Handles a plain repository, a linked worktree (`.git` file with
 * `gitdir:`, plus `commondir`), loose refs, `packed-refs` and short symbolic
 * ref chains. Anything else answers `fallback` so the caller runs
 * `git rev-parse HEAD`.
 */
type SingleRefFsResult =
  | { status: "ok"; sha: string }
  | { status: "missing" }
  | { status: "fallback"; reason: string };

async function resolveSingleRefInGitDirs(dirs: GitDirs, candidate: string): Promise<SingleRefFsResult> {
  let ref = candidate;
  for (let hop = 0; hop < MAX_SYMREF_HOPS; hop += 1) {
    if (!isSafeRefName(ref)) return { status: "fallback", reason: "ref_name_unsafe" };
    let value = await readLooseRef(path.join(dirs.gitDir, ref));
    if (value === null && dirs.commonDir !== dirs.gitDir) {
      value = await readLooseRef(path.join(dirs.commonDir, ref));
    }
    if (value === null) {
      const packed = await readPackedRef(dirs.commonDir, ref);
      if (packed === "too_big") return { status: "fallback", reason: "packed_refs_too_big" };
      return packed ? { status: "ok", sha: packed } : { status: "missing" };
    }
    if (OID_RE.test(value)) return { status: "ok", sha: value };
    if (!value.startsWith("ref:")) return { status: "fallback", reason: "loose_ref_odd" };
    ref = value.slice(4).trim();
  }
  return { status: "fallback", reason: "symref_too_deep" };
}

export type HeadSymbolicRefFsResult =
  | { status: "ok"; ref: string }
  | { status: "detached" }
  | { status: "missing" }
  | { status: "fallback"; reason: string };

type HeadFileFsResult =
  | { status: "ref"; ref: string; dirs: GitDirs }
  | { status: "detached"; sha: string }
  | { status: "missing" }
  | { status: "fallback"; reason: string };

async function readHeadFileViaFs(worktreePath: string): Promise<HeadFileFsResult> {
  if (process.env.GIT_DIR || process.env.GIT_COMMON_DIR) {
    return { status: "fallback", reason: "git_env_redirect" };
  }
  try {
    const dirs = await resolveGitDirs(worktreePath);
    if ("status" in dirs) {
      return dirs.status === "missing"
        ? { status: "missing" }
        : { status: "fallback", reason: dirs.status === "fallback" ? dirs.reason : dirs.status };
    }
    const { gitDir, commonDir } = dirs;
    const head = await readLooseRef(path.join(gitDir, "HEAD"));
    if (head === null) return { status: "fallback", reason: "head_unreadable" };
    if (OID_RE.test(head)) return { status: "detached", sha: head };
    if (!head.startsWith("ref:")) return { status: "fallback", reason: "head_odd" };
    const ref = head.slice(4).trim();
    if (ref === "refs/heads/.invalid") return { status: "fallback", reason: "reftable" };
    try {
      await fs.promises.access(path.join(commonDir, "reftable"));
      return { status: "fallback", reason: "reftable" };
    } catch {
      // Files backend.
    }
    if (!isSafeRefName(ref)) return { status: "fallback", reason: "ref_name_unsafe" };
    return { status: "ref", ref, dirs };
  } catch (error) {
    return { status: "fallback", reason: error instanceof FsHeadFallback ? error.reason : "io_error" };
  }
}

/**
 * Read the symbolic ref `HEAD` points to (matching `git rev-parse --symbolic-full-name HEAD`)
 * purely from `.git/HEAD` — zero git spawns. Returns `detached` when `HEAD`
 * holds a literal commit SHA, `missing` when the worktree folder does not exist,
 * and `fallback` whenever git itself should answer (reftable, symlinked HEAD,
 * `GIT_DIR` override, or unexpected layout).
 */
export async function readHeadSymbolicRefViaFs(worktreePath: string): Promise<HeadSymbolicRefFsResult> {
  try {
    const head = await readHeadFileViaFs(worktreePath);
    if (head.status === "detached") return { status: "detached" };
    if (head.status !== "ref") return head;
    let ref = head.ref;
    for (let hop = 0; hop < MAX_SYMREF_HOPS; hop += 1) {
      if (!isSafeRefName(ref)) return { status: "fallback", reason: "ref_name_unsafe" };
      let value = await readLooseRef(path.join(head.dirs.gitDir, ref));
      if (value === null && head.dirs.commonDir !== head.dirs.gitDir) {
        value = await readLooseRef(path.join(head.dirs.commonDir, ref));
      }
      // Packed refs and unborn branches are never symbolic; an OID ends the chain.
      if (value === null || OID_RE.test(value)) return { status: "ok", ref };
      if (!value.startsWith("ref:")) return { status: "fallback", reason: "loose_ref_odd" };
      ref = value.slice(4).trim();
    }
    return { status: "fallback", reason: "symref_too_deep" };
  } catch (error) {
    return { status: "fallback", reason: error instanceof FsHeadFallback ? error.reason : "io_error" };
  }
}

export async function readHeadShaViaFs(worktreePath: string): Promise<HeadShaFsResult> {
  try {
    const head = await readHeadFileViaFs(worktreePath);
    if (head.status === "detached") return { status: "ok", sha: head.sha };
    if (head.status !== "ref") return head;
    const resolved = await resolveSingleRefInGitDirs(head.dirs, head.ref);
    if (resolved.status === "missing") return { status: "unborn" };
    return resolved;
  } catch (error) {
    return { status: "fallback", reason: error instanceof FsHeadFallback ? error.reason : "io_error" };
  }
}

const HEAD_RELATIVE_RE = /^HEAD(?:[~^]\d*)*$/;

/**
 * Resolve a worktree's absolute `.git` admin directory purely from the
 * filesystem (zero git spawns), matching `git rev-parse --absolute-git-dir`
 * for standard repositories and linked worktrees. Returns `null` when
 * `GIT_DIR`/`GIT_COMMON_DIR` overrides are set or `.git` is not directly
 * present in `worktreePath`, so callers fall back to git.
 */
export async function resolveGitDirViaFs(worktreePath: string): Promise<string | null> {
  if (process.env.GIT_DIR || process.env.GIT_COMMON_DIR) return null;
  try {
    const dirs = await resolveGitDirs(worktreePath);
    if ("status" in dirs) return null;
    return dirs.gitDir;
  } catch {
    return null;
  }
}

/**
 * Resolve a commit ref (`HEAD`, literal 40/64-hex OID, `refs/heads/...`,
 * `refs/remotes/...`, or a plain branch/remote name) to its exact commit SHA
 * purely from `.git` files — zero git spawns. Follows git's rev-parse
 * precedence (`<gitdir>/<ref>`, `refs/<ref>`, `refs/tags/<ref>`,
 * `refs/heads/<ref>`, `refs/remotes/<ref>`) and returns `null` whenever a
 * fallback to `git rev-parse` is needed (reftable, unusual rev syntax, missing
 * ref, or ambiguous/unrecognized target).
 */
async function readRefShaViaFsResult(
  worktreePath: string,
  refName: string,
): Promise<SingleRefFsResult> {
  const trimmed = refName.trim();
  if (!trimmed || trimmed.startsWith("-")) return { status: "fallback", reason: "invalid-ref" };
  if (trimmed === "HEAD") {
    const head = await readHeadShaViaFs(worktreePath);
    if (head.status === "ok") return { status: "ok", sha: head.sha };
    if (head.status === "unborn" || head.status === "missing") return { status: "missing" };
    return { status: "fallback", reason: head.reason };
  }
  if (OID_RE.test(trimmed)) return { status: "ok", sha: trimmed };
  if (/[~^:@{}\s\\]/.test(trimmed) || trimmed.includes("..")) return { status: "fallback", reason: "rev-syntax" };
  if (process.env.GIT_DIR || process.env.GIT_COMMON_DIR) return { status: "fallback", reason: "git-env" };
  try {
    const dirs = await resolveGitDirs(worktreePath);
    if ("status" in dirs) return { status: "fallback", reason: dirs.status };
    try {
      await fs.promises.access(path.join(dirs.commonDir, "reftable"));
      return { status: "fallback", reason: "reftable" };
    } catch {
      // Files backend.
    }
    if (trimmed.startsWith("refs/")) {
      return await resolveSingleRefInGitDirs(dirs, trimmed);
    }
    // Check git's higher-precedence locations first so a tag or top-level
    // pseudoref of the same name falls back to git instead of shadowing.
    if (!trimmed.includes("/")) {
      const direct = await readLooseRef(path.join(dirs.gitDir, trimmed));
      if (direct !== null) return { status: "fallback", reason: "pseudoref" };
    }
    const candidates = [
      `refs/${trimmed}`,
      `refs/tags/${trimmed}`,
      `refs/heads/${trimmed}`,
      `refs/remotes/${trimmed}`,
    ];
    for (const candidate of candidates) {
      const resolved = await resolveSingleRefInGitDirs(dirs, candidate);
      if (resolved.status === "fallback") return resolved;
      if (resolved.status === "ok") {
        // An annotated tag file stores the tag object SHA rather than a commit
        // SHA; keep rev-parse exact by deferring tags to git.
        if (candidate.startsWith("refs/tags/")) return { status: "fallback", reason: "tag-ref" };
        return resolved;
      }
    }
    return { status: "missing" };
  } catch {
    return { status: "fallback", reason: "fs-error" };
  }
}

export async function readRefShaViaFs(
  worktreePath: string,
  refName: string,
): Promise<string | null> {
  const result = await readRefShaViaFsResult(worktreePath, refName);
  return result.status === "ok" ? result.sha : null;
}

/**
 * Resolve a commit ref (`HEAD`, branch name, `origin/<branch>`, `refs/...`,
 * literal 40-hex OID, or `HEAD~N`/`HEAD^` relative to `headSha`) to a stable
 * cache identity purely from `.git` files — zero git spawns. Returns `null`
 * whenever the ref cannot be safely resolved via fs (reftable, unusual rev
 * syntax, tag ref, missing ref) so callers fall back to git.
 */
export async function readRefIdentityViaFs(
  worktreePath: string,
  refName: string,
  knownHeadSha?: string | null,
): Promise<string | null> {
  const trimmed = refName.trim();
  if (!trimmed || trimmed.startsWith("-")) return null;
  if (HEAD_RELATIVE_RE.test(trimmed)) {
    if (knownHeadSha) return `${knownHeadSha}:${trimmed}`;
    const head = await readHeadShaViaFs(worktreePath);
    return head.status === "ok" ? `${head.sha}:${trimmed}` : null;
  }
  const direct = await readRefShaViaFsResult(worktreePath, trimmed);
  if (direct.status === "ok") return direct.sha;
  if (direct.status === "fallback") return null;
  // Remote-only base branch (e.g. a clone that never checked out `main`)
  // resolves via `origin/<base>` in `resolveBranchCompareBase`, but only when
  // the direct name was absent (never when a tag/pseudoref shadowed it).
  if (!trimmed.startsWith("refs/") && !trimmed.includes("/")) {
    return await readRefShaViaFs(worktreePath, `origin/${trimmed}`);
  }
  return null;
}
