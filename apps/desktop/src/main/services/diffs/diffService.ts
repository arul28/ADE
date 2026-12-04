import fs from "node:fs";
import path from "node:path";
import type { createLaneService } from "../lanes/laneService";
import { parseNameStatusRecords, runGit } from "../git/git";
import { readHeadShaViaFs, readRefIdentityViaFs } from "../git/gitHeadFs";
import { parseNumstatRecordsZ, PATH_ESCAPES_ROOT_MESSAGE, resolvePathWithinRoot } from "../shared/utils";
import { AdeExpectedError } from "../../../shared/expectedError";
import type { BranchDiffChanges, DiffChanges, DiffLineStats, DiffMode, FileDiff, FileChange, FilePatch } from "../../../shared/types";
import { isAdeDirName } from "../../../shared/adeDirNames";

export const MAX_DIFF_SIDE_TEXT_BYTES = 192 * 1024;
export const MAX_DIFF_PATCH_BYTES = 512 * 1024;
export const DIFF_TRUNCATION_NOTICE = "\n\n[Preview truncated. Open the file externally or in Files for the full content.]\n";

export function appendDiffTruncationNotice(text: string): string {
  return `${text.replace(/\s*$/, "")}${DIFF_TRUNCATION_NOTICE}`;
}

/** Whether git cleans this path's CRLF to LF on add: a text or eol attribute, else `core.autocrlf` true or input. */
async function gitCleansCrlf(cwd: string, gitPath: string): Promise<boolean> {
  const attrs = await runGit(["check-attr", "text", "eol", "--", gitPath], { cwd, timeoutMs: 5_000 });
  const attr = (name: string): string =>
    new RegExp(`: ${name}: (\\S+)\\s*$`, "m").exec(attrs.exitCode === 0 ? attrs.stdout : "")?.[1] ?? "unspecified";
  const text = attr("text");
  if (text === "unset") return false;
  if (text !== "unspecified" || attr("eol") !== "unspecified") return true;
  const autocrlf = await runGit(["config", "--get", "core.autocrlf"], { cwd, timeoutMs: 5_000 });
  return autocrlf.exitCode === 0 && /^(?:true|yes|on|1|input)$/i.test(autocrlf.stdout.trim());
}

/**
 * A blob's text with the line endings its checkout writes, for a diff against
 * the file on disk. A checkout that writes CRLF (`core.autocrlf=true`, a
 * `text` or `eol` attribute) has CRLF on disk where the blob has LF; git
 * cleans those before it compares, so a line diff of the raw sides marks
 * every line changed. The blob side moves, not the disk side: an editable
 * diff saves the disk side back as shown. Git is asked only when the two
 * sides disagree on CRLF.
 */
export async function blobTextAsCheckedOut(
  cwd: string,
  gitPath: string,
  blobText: string,
  worktreeText: string,
): Promise<string> {
  if (!blobText || blobText.includes("\r") || !worktreeText.includes("\r\n")) return blobText;
  return await gitCleansCrlf(cwd, gitPath) ? blobText.replace(/\n/g, "\r\n") : blobText;
}

function parseStatusKind(code: string): FileChange["kind"] {
  if (code === "??") return "untracked";
  const c = code.replace(/[^A-Z]/g, "");
  if (c.includes("R")) return "renamed";
  if (c.includes("D")) return "deleted";
  if (c.includes("A")) return "added";
  if (c.includes("M")) return "modified";
  return "unknown";
}

function parseStatusColumnKind(column: string): FileChange["kind"] | null {
  if (column === "R") return "renamed";
  if (column === "D") return "deleted";
  if (column === "A") return "added";
  if (column === "M") return "modified";
  if (column === "?") return "untracked";
  return null;
}

function stripGitStatusPath(raw: string): string {
  // Handles rename format: "old -> new"
  const idx = raw.indexOf("->");
  if (idx >= 0) return raw.slice(idx + 2).trim();
  return raw.trim();
}

function parsePorcelainStatusZ(stdout: string): DiffChanges {
  const unstaged: FileChange[] = [];
  const staged: FileChange[] = [];
  const records = stdout.split("\0").filter(Boolean);

  for (let i = 0; i < records.length; i++) {
    const record = records[i] ?? "";
    if (record.length < 3) continue;
    const x = record[0] ?? " ";
    const y = record[1] ?? " ";
    const code = `${x}${y}`;
    const p = stripGitStatusPath(record.slice(3));
    if (!p) continue;

    let oldPath: string | undefined;
    if (x === "R" || x === "C" || y === "R" || y === "C") {
      const previous = records[i + 1];
      if (previous) {
        oldPath = previous;
        i += 1;
      }
    }

    if (code === "??") {
      unstaged.push({ path: p, kind: "untracked" });
      continue;
    }

    const stagedKind = parseStatusColumnKind(x) ?? parseStatusKind(code);
    const unstagedKind = parseStatusColumnKind(y) ?? parseStatusKind(code);
    if (x !== " " && x !== "?") {
      staged.push(oldPath && stagedKind === "renamed" ? { path: p, oldPath, kind: stagedKind } : { path: p, kind: stagedKind });
    }
    if (y !== " " && y !== "?") {
      unstaged.push(oldPath && unstagedKind === "renamed" ? { path: p, oldPath, kind: unstagedKind } : { path: p, kind: unstagedKind });
    }
  }

  return { unstaged, staged };
}

function applyNumstat(changes: FileChange[], stdout: string): void {
  const byPath = new Map(changes.map((change) => [change.path, change]));
  for (const { addRaw, delRaw, path: filePath } of parseNumstatRecordsZ(stdout)) {
    const change = byPath.get(filePath);
    if (!change) continue;
    const additions = Number.parseInt(addRaw, 10);
    const deletions = Number.parseInt(delRaw, 10);
    if (Number.isFinite(additions)) change.additions = additions;
    if (Number.isFinite(deletions)) change.deletions = deletions;
    if (addRaw === "-" || delRaw === "-") change.isBinary = true;
  }
}

function emptyDiffLineStats(): DiffLineStats {
  return { additions: 0, deletions: 0, files: 0 };
}

function parseShortstat(stdout: string): DiffLineStats {
  const text = stdout.trim();
  if (!text) return emptyDiffLineStats();

  const parseCount = (pattern: RegExp): number =>
    Number.parseInt(text.match(pattern)?.[1] ?? "0", 10);

  return {
    additions: parseCount(/(\d+)\s+insertions?\(\+\)/i),
    deletions: parseCount(/(\d+)\s+deletions?\(-\)/i),
    files: parseCount(/(\d+)\s+files?\s+changed/i),
  };
}

function readLaneCompareRef(baseRef: string): string | null {
  const ref = baseRef.trim();
  if (!ref || ref.startsWith("-")) return null;
  return `${ref}...HEAD`;
}

function readLaneIdArg(value: string | { laneId?: string } | null | undefined): string {
  let laneId = "";
  if (typeof value === "string") {
    laneId = value;
  } else if (typeof value?.laneId === "string") {
    laneId = value.laneId;
  }
  const trimmed = laneId.trim();
  if (!trimmed) {
    throw new Error("laneId is required");
  }
  return trimmed;
}

function detectBinary(buf: Buffer): boolean {
  // Simple heuristic: null byte indicates binary.
  return buf.includes(0);
}

function readTextFileSafe(absPath: string, maxBytes: number): {
  exists: boolean;
  text: string;
  isBinary?: boolean;
  isTruncated?: boolean;
  size?: number;
} {
  try {
    const stat = fs.statSync(absPath);
    if (!stat.isFile()) return { exists: false, text: "" };
    const size = stat.size;
    const toRead = Math.min(size, maxBytes);
    const fd = fs.openSync(absPath, "r");
    try {
      const buf = Buffer.alloc(toRead);
      fs.readSync(fd, buf, 0, buf.length, 0);
      if (detectBinary(buf)) return { exists: true, text: "", isBinary: true };
      const text = buf.toString("utf8");
      const isTruncated = size > maxBytes;
      return { exists: true, text: isTruncated ? appendDiffTruncationNotice(text) : text, isTruncated, size };
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return { exists: false, text: "" };
  }
}

async function gitShowText(
  cwd: string,
  spec: string,
  maxBytes: number
): Promise<{ exists: boolean; text: string; isBinary?: boolean; isTruncated?: boolean; size?: number }> {
  const res = await runGit(["show", spec], {
    cwd,
    timeoutMs: 10_000,
    maxOutputBytes: maxBytes + 64 * 1024
  });
  if (res.exitCode !== 0) return { exists: false, text: "" };
  const buf = Buffer.from(res.stdout, "utf8");
  if (detectBinary(buf)) return { exists: true, text: "", isBinary: true };
  if (buf.length > maxBytes) {
    return {
      exists: true,
      text: appendDiffTruncationNotice(buf.subarray(0, maxBytes).toString("utf8")),
      isTruncated: true,
      size: buf.length,
    };
  }
  return { exists: true, text: res.stdout, size: buf.length };
}

function parsePatchSummary(patch: string, fallbackPath: string): Pick<FilePatch, "oldPath" | "path" | "status" | "isBinary" | "additions" | "deletions"> {
  let currentPath = fallbackPath;
  let oldPath: string | undefined;
  let status: FileChange["kind"] = "modified";
  let additions = 0;
  let deletions = 0;
  let isBinary = false;

  for (const line of patch.split("\n")) {
    if (line.startsWith("rename from ")) {
      oldPath = line.slice("rename from ".length).trim();
      status = "renamed";
    } else if (line.startsWith("rename to ")) {
      currentPath = line.slice("rename to ".length).trim() || currentPath;
      status = "renamed";
    } else if (line.startsWith("new file mode ")) {
      status = "added";
    } else if (line.startsWith("deleted file mode ")) {
      status = "deleted";
    } else if (line.startsWith("Binary files ") || line.startsWith("GIT binary patch")) {
      isBinary = true;
    } else if (line.startsWith("+++ b/")) {
      const next = line.slice("+++ b/".length).trim();
      if (next && next !== "/dev/null") currentPath = next;
    } else if (line.startsWith("--- a/")) {
      const prev = line.slice("--- a/".length).trim();
      if (prev && prev !== "/dev/null") oldPath = prev;
    } else if (line.startsWith("+") && !line.startsWith("+++")) {
      additions += 1;
    } else if (line.startsWith("-") && !line.startsWith("---")) {
      deletions += 1;
    }
  }

  return {
    path: currentPath,
    ...(oldPath && oldPath !== currentPath ? { oldPath } : {}),
    status,
    isBinary,
    additions,
    deletions
  };
}

async function getCommitParentRef(cwd: string, ref: string): Promise<string | null> {
  const parentsRes = await runGit(["rev-list", "--parents", "-n", "1", ref], { cwd, timeoutMs: 10_000 });
  const parentSha = parentsRes.exitCode === 0 ? parentsRes.stdout.trim().split(" ").slice(1)[0] : undefined;
  return parentSha?.trim() ? parentSha.trim() : null;
}

function readCommitCompareRef(compareRef: string | undefined): string {
  const ref = compareRef?.trim();
  if (!ref) {
    throw new Error("compareRef is required for commit mode");
  }
  if (ref.startsWith("-")) {
    throw new Error("compareRef cannot start with '-'");
  }
  return ref;
}

/**
 * A lane-sharing guest's read (`refuseIgnored`): refuses a file under `.ade/`
 * (ADE's own state), a file git ignores (`.env`, keys), and a link that
 * resolves to either. Both the path as asked and the path it resolves to are
 * checked. When git cannot answer, the read is refused.
 */
async function assertSharedDiffPath(worktreePath: string, filePath: string, gitPath: string): Promise<void> {
  const refuse = (): never => {
    throw new AdeExpectedError("That file is not shared on this lane.", "user");
  };
  const asked = filePath.replace(/\\/g, "/").split("/").filter((segment) => segment !== "" && segment !== ".").join("/");
  const candidates = [...new Set([asked, gitPath].filter(Boolean))];
  if (candidates.some((rel) => isAdeDirName(rel.split("/")[0] ?? ""))) refuse();
  // Exit 0: at least one path is ignored. Exit 1: none is. Anything else: no answer.
  const res = await runGit(["check-ignore", "--quiet", "--", ...candidates], { cwd: worktreePath, timeoutMs: 10_000 });
  if (res.exitCode !== 1) refuse();
}

/**
 * The ref a branch diff compares with, and the commit it starts from.
 *
 * A lane compares with its base branch. A lane that IS its base (the primary
 * lane on `main`) compares with that branch's remote copy, so unpushed work
 * shows; with no remote copy there is nothing to compare and it says so. A
 * base that does not resolve, or a lane with no history in common with it, is
 * an error — an empty diff would read as "nothing changed".
 */
async function resolveBranchCompareBase(
  worktreePath: string,
  baseRef: string,
  branchRef: string,
  headRef = "HEAD",
): Promise<{ label: string; mergeBase: string }> {
  const base = baseRef.trim();
  if (!base || base.startsWith("-")) throw new Error("This lane has no base branch to compare with.");
  const resolves = async (ref: string) =>
    (await runGit(["rev-parse", "--verify", "--quiet", `${ref}^{commit}`], { cwd: worktreePath, timeoutMs: 8_000 })).exitCode === 0;
  const findMergeBase = async (ref: string) => {
    const res = await runGit(["merge-base", ref, headRef], { cwd: worktreePath, timeoutMs: 12_000 });
    return res.exitCode === 0 ? res.stdout.trim() : "";
  };
  let compare: string | null = null;
  if (branchRef.trim() !== base) {
    // The usual lane: its base resolves and shares history. One git process
    // instead of two (each costs 25-45 ms to start on Windows); anything else
    // takes the checks below, which tell the failures apart.
    const sha = await findMergeBase(base);
    if (sha) return { label: base, mergeBase: sha };
  }
  if (branchRef.trim() === base) {
    const upstream = await runGit(["rev-parse", "--abbrev-ref", "--symbolic-full-name", `${base}@{upstream}`], { cwd: worktreePath, timeoutMs: 8_000 });
    const upstreamRef = upstream.exitCode === 0 ? upstream.stdout.trim() : "";
    if (upstreamRef && !upstreamRef.startsWith("-")) compare = upstreamRef;
    else if (await resolves(`origin/${base}`)) compare = `origin/${base}`;
    // A local-only base (never pushed): the user's repo state, told to them.
    else throw new AdeExpectedError(`${base} has no remote copy, so this lane has no branch changes to compare.`, "user");
  } else if (await resolves(base)) {
    compare = base;
  } else if (await resolves(`origin/${base}`)) {
    // A base that exists only as a remote-tracking branch (a clone that never
    // checked it out) does not resolve by its short name.
    compare = `origin/${base}`;
  } else {
    throw new Error(`The base branch "${base}" was not found.`);
  }
  const sha = await findMergeBase(compare);
  if (!sha) throw new Error(`This lane shares no history with ${compare}.`);
  return { label: compare, mergeBase: sha };
}

function nameStatusFileChanges(stdout: string): FileChange[] {
  return parseNameStatusRecords(stdout).map(({ letter, path: filePath, oldPath }): FileChange => {
    if (letter === "R" || letter === "C") return { path: filePath, oldPath: oldPath ?? "", kind: letter === "R" ? "renamed" : "added" };
    return { path: filePath, kind: letter === "A" ? "added" : letter === "D" ? "deleted" : letter === "M" || letter === "T" ? "modified" : "unknown" };
  });
}

export function createDiffService({ laneService }: { laneService: ReturnType<typeof createLaneService> }) {
  const resolveGitFilePathCached = (worktreePath: string, filePath: string): { absPath: string; gitPath: string } => {
    if (!filePath.trim()) throw new Error("File path is required");
    if (filePath.includes("\0")) throw new Error("File path contains an invalid null byte");
    const root = fs.realpathSync(worktreePath);
    const absPath = resolvePathWithinRoot(root, filePath, { allowMissing: true });
    const gitPath = path.relative(root, absPath).replace(/\\/g, "/");
    if (!gitPath || gitPath.startsWith("../") || gitPath === "..") {
      throw new Error(PATH_ESCAPES_ROOT_MESSAGE);
    }
    return { absPath, gitPath };
  };

  /**
   * Cache of branch compare base + rename map keyed by worktree/base/branch
   * and validated against pure-fs HEAD & base ref identities (0 git spawns).
   * Eliminates repeating `git merge-base` and full-branch `--find-renames`
   * on every file click in the branch diff pane.
   */
  type BranchCompareCacheEntry = {
    headSha: string;
    baseIdentity: string;
    label: string;
    mergeBase: string;
    renameByPath: Map<string, string> | null;
  };
  const branchCompareCache = new Map<string, BranchCompareCacheEntry>();
  const putBranchCompareCache = (cacheKey: string, entry: BranchCompareCacheEntry): void => {
    if (branchCompareCache.size >= 32 && !branchCompareCache.has(cacheKey)) {
      const oldest = branchCompareCache.keys().next().value;
      if (oldest !== undefined) branchCompareCache.delete(oldest);
    }
    branchCompareCache.set(cacheKey, entry);
  };
  const readBranchRefPair = async (
    worktreePath: string,
    baseRef: string,
  ): Promise<{ headSha: string; baseIdentity: string } | null> => {
    const head = await readHeadShaViaFs(worktreePath);
    if (head.status !== "ok") return null;
    const baseIdentity = await readRefIdentityViaFs(worktreePath, baseRef, head.sha);
    if (!baseIdentity) return null;
    return { headSha: head.sha, baseIdentity };
  };
  const resolveBranchCompareCached = async (
    worktreePath: string,
    baseRef: string,
    branchRef: string,
  ): Promise<{
    label: string;
    mergeBase: string;
    headRef: string;
    renameByPath: Map<string, string> | null;
    cacheKey: string;
    refPair: { headSha: string; baseIdentity: string } | null;
  }> => {
    const trimmedBase = baseRef.trim();
    const trimmedBranch = branchRef.trim();
    const cacheKey = `${worktreePath}\0${trimmedBase}\0${trimmedBranch}`;
    // Primary lanes (branch === base) compare against dynamic `@{upstream}`
    // (e.g. `origin/main`), whose ref can advance on push/fetch or upstream
    // rebinding while local `HEAD` and `refs/heads/<base>` stay unchanged.
    const refPair = trimmedBranch === trimmedBase
      ? null
      : await readBranchRefPair(worktreePath, trimmedBase);
    const headRef = refPair?.headSha ?? "HEAD";
    if (refPair) {
      const cached = branchCompareCache.get(cacheKey);
      if (cached && cached.headSha === refPair.headSha && cached.baseIdentity === refPair.baseIdentity) {
        return {
          label: cached.label,
          mergeBase: cached.mergeBase,
          headRef,
          renameByPath: cached.renameByPath,
          cacheKey,
          refPair,
        };
      }
    }
    const resolved = await resolveBranchCompareBase(
      worktreePath,
      baseRef,
      branchRef,
      headRef,
    );
    let stableRefPair: { headSha: string; baseIdentity: string } | null = null;
    if (refPair) {
      // Re-sample HEAD and base after git finishes so a concurrent commit or
      // ref update cannot bind a new merge-base to the pre-call ref identities.
      const afterPair = await readBranchRefPair(worktreePath, trimmedBase);
      if (
        afterPair
        && afterPair.headSha === refPair.headSha
        && afterPair.baseIdentity === refPair.baseIdentity
      ) {
        stableRefPair = refPair;
        putBranchCompareCache(cacheKey, {
          headSha: refPair.headSha,
          baseIdentity: refPair.baseIdentity,
          label: resolved.label,
          mergeBase: resolved.mergeBase,
          renameByPath: null,
        });
      }
    }
    return { ...resolved, headRef, renameByPath: null, cacheKey, refPair: stableRefPair };
  };
  const storeBranchRenames = (
    cacheKey: string,
    refPair: { headSha: string; baseIdentity: string } | null,
    label: string,
    mergeBase: string,
    renameByPath: Map<string, string>,
  ): void => {
    if (!refPair) return;
    putBranchCompareCache(cacheKey, {
      headSha: refPair.headSha,
      baseIdentity: refPair.baseIdentity,
      label,
      mergeBase,
      renameByPath,
    });
  };

  /** The newest read per lane, and whether it has started reading git. */
  type BranchRead = { readingGit: boolean; read: Promise<BranchDiffChanges> };
  const readChanges = async (
    worktreePath: string,
    includeNumstat: boolean,
    onStart: () => void,
  ): Promise<DiffChanges> => {
    if (!includeNumstat) {
      const res = await runGit(["status", "--porcelain=v1", "-z"], { cwd: worktreePath, timeoutMs: 12_000, onStart });
      if (res.exitCode !== 0) return { unstaged: [], staged: [] };
      return parsePorcelainStatusZ(res.stdout);
    }
    // The line counts do not depend on the status, so all three run at once:
    // one process start of wall time instead of two (25-45 ms each on Windows).
    const [res, unstagedStats, stagedStats] = await Promise.all([
      runGit(["status", "--porcelain=v1", "-z"], { cwd: worktreePath, timeoutMs: 12_000, onStart }),
      runGit(["diff", "--numstat", "--find-renames", "-z"], { cwd: worktreePath, timeoutMs: 12_000, maxOutputBytes: 512 * 1024, onStart }),
      runGit(["diff", "--cached", "--numstat", "--find-renames", "-z"], { cwd: worktreePath, timeoutMs: 12_000, maxOutputBytes: 512 * 1024, onStart }),
    ]);
    if (res.exitCode !== 0) {
      return { unstaged: [], staged: [] };
    }

    const changes = parsePorcelainStatusZ(res.stdout);
    if (unstagedStats.exitCode === 0) applyNumstat(changes.unstaged, unstagedStats.stdout);
    if (stagedStats.exitCode === 0) applyNumstat(changes.staged, stagedStats.stdout);

    return changes;
  };

  /**
   * Reads of one worktree's changes in flight. A refresh fans out to several
   * asks at once (each window, the lane pane, the phone), and each read is
   * three git processes. An ask that arrives before the read has started git
   * shares it: git has read nothing yet, so it sees the asker's edits (asks
   * that resume together from one lane list land here in one turn). An ask that
   * arrives once git has started cannot take that read's answer, since it may
   * have read git before the asker's edit, so every such ask shares one
   * follow-up read that starts when the running one ends.
   */
  type ChangeReadSlot = { current: Promise<DiffChanges>; currentStartedGit: boolean; next: Promise<DiffChanges> | null };
  const changeReads = new Map<string, ChangeReadSlot>();
  const startChangesRead = (
    slotKey: string,
    worktreePath: string,
    includeNumstat: boolean,
    slot: ChangeReadSlot,
  ): Promise<DiffChanges> => {
    slot.currentStartedGit = false;
    const current = readChanges(worktreePath, includeNumstat, () => {
      if (slot.current === current) slot.currentStartedGit = true;
    }).finally(() => {
      if (slot.next === null && changeReads.get(slotKey) === slot) changeReads.delete(slotKey);
    });
    slot.current = current;
    return current;
  };

  const branchReads = new Map<string, BranchRead>();

  const readBranchChanges = async (laneId: string, entry: BranchRead): Promise<BranchDiffChanges> => {
    const { baseRef, branchRef, worktreePath } = laneService.getLaneBaseAndBranch(laneId);
    // Mark started before sampling HEAD so a refresh triggered by a commit that
    // lands mid-lookup starts a fresh read instead of joining this older SHA.
    entry.readingGit = true;
    const { label, mergeBase, headRef, cacheKey, refPair } = await resolveBranchCompareCached(worktreePath, baseRef, branchRef);
    // Committed work only: the lane's starting point against HEAD. Uncommitted
    // edits are `getChanges`' to list, so the two never overlap.
    const [names, numstat] = await Promise.all([
      runGit(["diff", "--name-status", "--find-renames", "-z", mergeBase, headRef], { cwd: worktreePath, timeoutMs: 20_000, maxOutputBytes: 2 * 1024 * 1024 }),
      runGit(["diff", "--numstat", "--find-renames", "-z", mergeBase, headRef], { cwd: worktreePath, timeoutMs: 20_000, maxOutputBytes: 2 * 1024 * 1024 }),
    ]);
    if (names.exitCode !== 0) throw new Error(names.stderr.trim() || "git diff failed");
    const files = nameStatusFileChanges(names.stdout);
    const renameByPath = new Map<string, string>();
    for (const file of files) {
      if (file.oldPath) renameByPath.set(file.path, file.oldPath);
    }
    storeBranchRenames(cacheKey, refPair, label, mergeBase, renameByPath);
    if (numstat.exitCode === 0) applyNumstat(files, numstat.stdout);
    return {
      baseRef: label,
      mergeBase,
      files,
      additions: files.reduce((sum, file) => sum + (file.additions ?? 0), 0),
      deletions: files.reduce((sum, file) => sum + (file.deletions ?? 0), 0),
    };
  };

  const startBranchRead = (laneId: string): Promise<BranchDiffChanges> => {
    // `read` is assigned at once; the read itself flags the entry once it starts the git diff of its commits.
    const entry = { readingGit: false } as BranchRead;
    entry.read = readBranchChanges(laneId, entry);
    branchReads.set(laneId, entry);
    void entry.read.catch(() => undefined).then(() => {
      if (branchReads.get(laneId) === entry) branchReads.delete(laneId);
    });
    return entry.read;
  };

  const getLaneDiffStats = async (laneIdArg: string | { laneId?: string } | null | undefined): Promise<DiffLineStats> => {
    const laneId = readLaneIdArg(laneIdArg);
    const { baseRef, worktreePath } = laneService.getLaneBaseAndBranch(laneId);
    const compareRef = readLaneCompareRef(baseRef);
    if (!compareRef) return emptyDiffLineStats();

    const res = await runGit(["diff", "--shortstat", "--find-renames", compareRef], {
      cwd: worktreePath,
      env: { LANG: "C", LC_ALL: "C" },
      timeoutMs: 12_000,
      maxOutputBytes: 64 * 1024,
    });
    if (res.exitCode !== 0) return emptyDiffLineStats();
    return parseShortstat(res.stdout);
  };

  return {
    getLaneDiffStats,

    async listLaneDiffStats(args: { laneIds?: string[] } = {}): Promise<Record<string, DiffLineStats>> {
      const requested = new Set((args.laneIds ?? []).map((id) => id.trim()).filter(Boolean));
      const lanes = await laneService.list({ includeArchived: false });
      const eligible = lanes.filter((lane) => requested.size === 0 || requested.has(lane.id));
      const entries = await Promise.all(eligible.map(async (lane) => {
        try {
          const stats = await getLaneDiffStats(lane.id);
          return [lane.id, stats] as const;
        } catch {
          return [lane.id, emptyDiffLineStats()] as const;
        }
      }));
      return Object.fromEntries(entries);
    },

    getBranchChanges(laneId: string): Promise<BranchDiffChanges> {
      // Opening a lane asks twice at once (the branch support probe and the
      // pane's own read). An ask shares a read that has not started reading
      // git yet: that read still sees every commit made before the ask. Once
      // it has, a commit may have landed after its snapshot, so the ask
      // starts a fresh read at once.
      const current = branchReads.get(laneId);
      if (current && !current.readingGit) return current.read;
      return startBranchRead(laneId);
    },

    async getChanges(laneId: string, options?: { includeNumstat?: boolean }): Promise<DiffChanges> {
      const { worktreePath } = laneService.getLaneBaseAndBranch(laneId);
      const includeNumstat = options?.includeNumstat !== false;
      const slotKey = includeNumstat ? worktreePath : `${worktreePath}\0status-only`;
      const slot = changeReads.get(slotKey);
      if (!slot) {
        const fresh: ChangeReadSlot = {
          current: Promise.resolve({ unstaged: [], staged: [] }),
          currentStartedGit: false,
          next: null,
        };
        changeReads.set(slotKey, fresh);
        return await startChangesRead(slotKey, worktreePath, includeNumstat, fresh);
      }
      if (!slot.currentStartedGit) return await slot.current;
      if (!slot.next) {
        slot.next = slot.current.then(() => undefined, () => undefined).then(() => {
          slot.next = null;
          return startChangesRead(slotKey, worktreePath, includeNumstat, slot);
        });
      }
      return await slot.next;
    },

    async getFileDiff({
      laneId,
      filePath,
      mode,
      compareRef,
      compareTo,
      refuseIgnored
    }: {
      laneId: string;
      filePath: string;
      mode: DiffMode;
      compareRef?: string;
      compareTo?: "worktree" | "parent";
      refuseIgnored?: boolean;
    }): Promise<FileDiff> {
      const { worktreePath, baseRef, branchRef } = laneService.getLaneBaseAndBranch(laneId);
      const { absPath, gitPath } = resolveGitFilePathCached(worktreePath, filePath);
      if (refuseIgnored) await assertSharedDiffPath(worktreePath, filePath, gitPath);

      if (mode === "branch") {
        // The file at the lane's starting point against its last commit.
        const { mergeBase, headRef } = await resolveBranchCompareCached(worktreePath, baseRef, branchRef);
        const [original, head] = await Promise.all([
          gitShowText(worktreePath, `${mergeBase}:${gitPath}`, MAX_DIFF_SIDE_TEXT_BYTES),
          gitShowText(worktreePath, `${headRef}:${gitPath}`, MAX_DIFF_SIDE_TEXT_BYTES),
        ]);
        const isBinary = Boolean(original.isBinary || head.isBinary);
        return {
          path: gitPath,
          mode,
          original: { exists: original.exists, text: original.text, size: original.size, isTruncated: original.isTruncated },
          modified: { exists: head.exists, text: head.text, size: head.size, isTruncated: head.isTruncated },
          ...(isBinary ? { isBinary: true } : {})
        };
      }

      if (mode === "staged") {
        const [head, idx] = await Promise.all([
          gitShowText(worktreePath, `HEAD:${gitPath}`, MAX_DIFF_SIDE_TEXT_BYTES),
          gitShowText(worktreePath, `:${gitPath}`, MAX_DIFF_SIDE_TEXT_BYTES),
        ]);
        const isBinary = Boolean(head.isBinary || idx.isBinary);
        return {
          path: gitPath,
          mode,
          original: { exists: head.exists, text: head.text, size: head.size, isTruncated: head.isTruncated },
          modified: { exists: idx.exists, text: idx.text, size: idx.size, isTruncated: idx.isTruncated },
          ...(isBinary ? { isBinary: true } : {})
        };
      }

      if (mode === "commit") {
        const ref = readCommitCompareRef(compareRef);
        const target = compareTo ?? "worktree";

        if (target === "parent") {
          const parentRef = await getCommitParentRef(worktreePath, ref);
          const [parentSide, commitSide] = await Promise.all([
            parentRef
              ? gitShowText(worktreePath, `${parentRef}:${gitPath}`, MAX_DIFF_SIDE_TEXT_BYTES)
              : Promise.resolve({ exists: false, text: "", size: undefined, isTruncated: undefined, isBinary: false }),
            gitShowText(worktreePath, `${ref}:${gitPath}`, MAX_DIFF_SIDE_TEXT_BYTES),
          ]);
          const isBinary = Boolean(parentSide.isBinary || commitSide.isBinary);
          return {
            path: gitPath,
            mode,
            original: { exists: parentSide.exists, text: parentSide.text, size: parentSide.size, isTruncated: parentSide.isTruncated },
            modified: { exists: commitSide.exists, text: commitSide.text, size: commitSide.size, isTruncated: commitSide.isTruncated },
            ...(isBinary ? { isBinary: true } : {})
          };
        }

        const commitSide = await gitShowText(worktreePath, `${ref}:${gitPath}`, MAX_DIFF_SIDE_TEXT_BYTES);
        const wt = readTextFileSafe(absPath, MAX_DIFF_SIDE_TEXT_BYTES);
        const commitText = await blobTextAsCheckedOut(worktreePath, gitPath, commitSide.text, wt.text);
        const isBinary = Boolean(commitSide.isBinary || wt.isBinary);
        return {
          path: gitPath,
          mode,
          original: { exists: commitSide.exists, text: commitText, size: commitSide.size, isTruncated: commitSide.isTruncated },
          modified: { exists: wt.exists, text: wt.text, size: wt.size, isTruncated: wt.isTruncated },
          ...(isBinary ? { isBinary: true } : {})
        };
      }

      // Unstaged: index -> working tree
      const idx = await gitShowText(worktreePath, `:${gitPath}`, MAX_DIFF_SIDE_TEXT_BYTES);
      const wt = readTextFileSafe(absPath, MAX_DIFF_SIDE_TEXT_BYTES);
      const idxText = await blobTextAsCheckedOut(worktreePath, gitPath, idx.text, wt.text);
      const isBinary = Boolean(idx.isBinary || wt.isBinary);
      return {
        path: gitPath,
        mode,
        original: { exists: idx.exists, text: idxText, size: idx.size, isTruncated: idx.isTruncated },
        modified: { exists: wt.exists, text: wt.text, size: wt.size, isTruncated: wt.isTruncated },
        ...(isBinary ? { isBinary: true } : {})
      };
    },

    async getFilePatch({
      laneId,
      filePath,
      mode,
      compareRef,
      compareTo,
      refuseIgnored
    }: {
      laneId: string;
      filePath: string;
      mode: DiffMode;
      compareRef?: string;
      compareTo?: "worktree" | "parent";
      refuseIgnored?: boolean;
    }): Promise<FilePatch> {
      const { worktreePath, baseRef, branchRef } = laneService.getLaneBaseAndBranch(laneId);
      const { gitPath } = resolveGitFilePathCached(worktreePath, filePath);
      if (refuseIgnored) await assertSharedDiffPath(worktreePath, filePath, gitPath);
      let args: string[];

      if (mode === "branch") {
        // One file of the committed branch diff, built the same way as the
        // list. A renamed file needs its source in the diff too, or it reads
        // as a new file, so the rename map is cached per (HEAD, base) and
        // reused across file clicks instead of re-running full-branch rename
        // detection on every click.
        const { label, mergeBase, headRef, renameByPath, cacheKey, refPair } = await resolveBranchCompareCached(worktreePath, baseRef, branchRef);
        let resolvedRenames = renameByPath;
        if (!resolvedRenames) {
          const names = await runGit(
            ["diff", "--name-status", "-z", "--find-renames", mergeBase, headRef],
            { cwd: worktreePath, timeoutMs: 20_000 },
          );
          if (names.exitCode === 0) {
            resolvedRenames = new Map<string, string>();
            for (const record of parseNameStatusRecords(names.stdout)) {
              if (record.oldPath) resolvedRenames.set(record.path, record.oldPath);
            }
            storeBranchRenames(cacheKey, refPair, label, mergeBase, resolvedRenames);
          }
        }
        const oldPath = resolvedRenames?.get(gitPath) ?? null;
        const res = await runGit(
          ["diff", "--no-ext-diff", "--no-textconv", "--no-color", "--find-renames", "--patch", mergeBase, headRef, "--", ...(oldPath ? [oldPath] : []), gitPath],
          { cwd: worktreePath, timeoutMs: 20_000, maxOutputBytes: MAX_DIFF_PATCH_BYTES },
        );
        if (res.exitCode !== 0) throw new Error(res.stderr.trim() || "git diff failed");
        return {
          mode,
          patch: res.stdout,
          size: Buffer.byteLength(res.stdout, "utf8"),
          isTruncated: res.stdoutTruncated || undefined,
          ...parsePatchSummary(res.stdout, gitPath)
        };
      }

      if (mode === "staged") {
        args = ["diff", "--cached", "--no-ext-diff", "--no-textconv", "--no-color", "--find-renames", "--patch", "--", gitPath];
      } else if (mode === "commit") {
        const ref = readCommitCompareRef(compareRef);
        const target = compareTo ?? "worktree";
        if (target === "parent") {
          const parentRef = await getCommitParentRef(worktreePath, ref);
          args = parentRef
            ? ["diff", "--no-ext-diff", "--no-textconv", "--no-color", "--find-renames", "--patch", parentRef, ref, "--", gitPath]
            : ["show", "--format=", "--no-ext-diff", "--no-textconv", "--no-color", "--find-renames", "--patch", ref, "--", gitPath];
        } else {
          args = ["diff", "--no-ext-diff", "--no-textconv", "--no-color", "--find-renames", "--patch", ref, "--", gitPath];
        }
      } else {
        args = ["diff", "--no-ext-diff", "--no-textconv", "--no-color", "--find-renames", "--patch", "--", gitPath];
      }

      const res = await runGit(args, {
        cwd: worktreePath,
        timeoutMs: 12_000,
        maxOutputBytes: MAX_DIFF_PATCH_BYTES
      });
      if (res.exitCode !== 0) {
        throw new Error(res.stderr.trim() || `git ${args.join(" ")} failed`);
      }

      return {
        mode,
        patch: res.stdout,
        size: Buffer.byteLength(res.stdout, "utf8"),
        isTruncated: res.stdoutTruncated || undefined,
        ...parsePatchSummary(res.stdout, gitPath)
      };
    }
  };
}
