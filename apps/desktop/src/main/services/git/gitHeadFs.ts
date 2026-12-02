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

async function readSmallFile(file: string): Promise<string> {
  const handle = await fs.promises.open(file, "r");
  try {
    const buffer = Buffer.alloc(MAX_SMALL_FILE_BYTES);
    const { bytesRead } = await handle.read(buffer, 0, MAX_SMALL_FILE_BYTES, 0);
    return buffer.subarray(0, bytesRead).toString("utf8");
  } finally {
    await handle.close();
  }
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
  if (stat.isDirectory()) return { gitDir: dotGit, commonDir: dotGit };
  if (!stat.isFile()) return { status: "fallback", reason: "dot_git_odd" };

  const match = /^gitdir:\s*(.+)$/.exec(firstLine(await readSmallFile(dotGit)));
  const pointer = match?.[1]?.trim();
  if (!pointer || pointer.includes("\0")) return { status: "fallback", reason: "dot_git_file_odd" };
  const gitDir = path.resolve(worktreePath, pointer);
  let commonDir = gitDir;
  try {
    const common = firstLine(await readSmallFile(path.join(gitDir, "commondir")));
    if (common && !common.includes("\0")) commonDir = path.resolve(gitDir, common);
  } catch (error) {
    if (errCode(error) !== "ENOENT") return { status: "fallback", reason: "commondir_unreadable" };
  }
  return { gitDir, commonDir };
}

/** One loose ref file: an OID, a `ref:` link, null when absent, or "odd". */
async function readLooseRef(file: string): Promise<string | null> {
  try {
    return firstLine(await readSmallFile(file));
  } catch (error) {
    const code = errCode(error);
    if (code === "ENOENT" || code === "ENOTDIR" || code === "EISDIR") return null;
    throw error;
  }
}

async function readPackedRef(commonDir: string, ref: string): Promise<string | null | "too_big"> {
  const file = path.join(commonDir, "packed-refs");
  let text: string;
  try {
    const stat = await fs.promises.stat(file);
    if (stat.size > MAX_PACKED_REFS_BYTES) return "too_big";
    text = await fs.promises.readFile(file, "utf8");
  } catch (error) {
    if (errCode(error) === "ENOENT") return null;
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
export async function readHeadShaViaFs(worktreePath: string): Promise<HeadShaFsResult> {
  if (process.env.GIT_DIR || process.env.GIT_COMMON_DIR) {
    return { status: "fallback", reason: "git_env_redirect" };
  }
  try {
    const dirs = await resolveGitDirs(worktreePath);
    if ("status" in dirs) return dirs;
    const { gitDir, commonDir } = dirs;

    let head: string;
    try {
      head = firstLine(await readSmallFile(path.join(gitDir, "HEAD")));
    } catch {
      return { status: "fallback", reason: "head_unreadable" };
    }
    if (OID_RE.test(head)) return { status: "ok", sha: head };
    if (!head.startsWith("ref:")) return { status: "fallback", reason: "head_odd" };

    let ref = head.slice(4).trim();
    if (ref === "refs/heads/.invalid") return { status: "fallback", reason: "reftable" };
    try {
      await fs.promises.access(path.join(commonDir, "reftable"));
      return { status: "fallback", reason: "reftable" };
    } catch {
      // Files backend.
    }

    for (let hop = 0; hop < MAX_SYMREF_HOPS; hop += 1) {
      if (!isSafeRefName(ref)) return { status: "fallback", reason: "ref_name_unsafe" };
      let value = await readLooseRef(path.join(gitDir, ref));
      if (value === null && commonDir !== gitDir) value = await readLooseRef(path.join(commonDir, ref));
      if (value === null) {
        const packed = await readPackedRef(commonDir, ref);
        if (packed === "too_big") return { status: "fallback", reason: "packed_refs_too_big" };
        return packed ? { status: "ok", sha: packed } : { status: "unborn" };
      }
      if (OID_RE.test(value)) return { status: "ok", sha: value };
      if (!value.startsWith("ref:")) return { status: "fallback", reason: "loose_ref_odd" };
      ref = value.slice(4).trim();
    }
    return { status: "fallback", reason: "symref_too_deep" };
  } catch {
    return { status: "fallback", reason: "io_error" };
  }
}
