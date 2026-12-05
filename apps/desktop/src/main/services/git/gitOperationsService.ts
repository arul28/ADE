import path from "node:path";
import { lookupOpenPrForBranch } from "./ghOpenPrLookup";
import { resolveGithubSshAliasUrl } from "../github/githubSshAlias";
import { runGitPushOrThrow } from "./gitPushFailure";
import { branchNameFromHeadRef, getHeadSha, gitBranchRefsIdentity, gitStdoutOrThrow, resolveGitCommit, runGit, runGitOrThrow, runGitRepoCached } from "./git";
import { readHeadSymbolicRefViaFs, resolveGitDirViaFs } from "./gitHeadFs";
import { isGitWorktreeRoot } from "./gitWorktreeRoot";
import { detectConflictKind } from "./gitConflictState";
import { runGitWithGithubAuthFallbackOrThrow } from "./gitTransportAuth";
import { GIT_PULL_TIMEOUT_MS, GIT_REMOTE_FETCH_TIMEOUT_MS } from "./gitTimeouts";
import type {
  GitActionResult,
  GitBatchFileActionArgs,
  GitBranchSummary,
  GitCheckoutBranchArgs,
  GitUserIdentity,
  GitCherryPickArgs,
  GitCommitArgs,
  GitCreateTagArgs,
  GitCommitSummary,
  GitCommitListScope,
  GitListRecentCommitsArgs,
  GitConflictState,
  GitFileHistoryEntry,
  GitGetCommitMessageArgs,
  GitGetFileHistoryArgs,
  GitHeadChangeActionArgs,
  GitListCommitFilesArgs,
  GitFileActionArgs,
  GitMergeBaseInArgs,
  GitMergeBaseInResult,
  GitPullArgs,
  GitPullMode,
  GitPushArgs,
  GitRecommendedAction,
  GitResetCommitArgs,
  GitRevertArgs,
  GitStashPushArgs,
  GitStashRefArgs,
  GitStashSummary,
  GitSyncArgs,
  GitSyncMode,
  GitGetSyncStatusArgs,
  GitSyncStatusesArgs,
  GitSyncStatuses,
  GitUpstreamSyncStatus,
  LaneLinearIssue,
  LaneType,
  OperationRecord,
} from "../../../shared/types";
import { normalizeSyncStatusLaneIds, settleLaneSyncStatuses } from "../../../shared/gitSyncStatuses";
import { ensureLinearCommitReference } from "../../../shared/linearMagicWords";
import { GIT_FETCH_TIMEOUT_MS } from "../../../shared/defaultRemoteLaneBase";
import type { Logger } from "../logging/logger";
import type { createLaneService } from "../lanes/laneService";
import { assertLaneIdArg } from "../lanes/laneIdArg";
import type { createOperationService } from "../history/operationService";
import { isRecord, parseDiffNameOnly, parseDiffNameOnlySorted, safeJsonParse } from "../shared/utils";
import { AdeExpectedError } from "../../../shared/expectedError";
import { BRAND } from "../../../shared/brand";

type LaneInfo = {
  baseRef: string;
  branchRef: string;
  worktreePath: string;
  laneType: LaneType;
  linearIssue?: LaneLinearIssue | null;
};

type BranchStashSummary = GitStashSummary & {
  oid: string;
};

type CachedReadEntry<T> = {
  expiresAt: number;
  value?: T;
  promise?: Promise<T>;
};

type GitOriginRemoteSummary = {
  /**
   * Origin's URL without credentials. An SSH alias whose ssh config points at
   * GitHub (`git@github.com-work:org/repo`) comes back with `github.com` as
   * its host, because callers use this URL to name the GitHub repository and
   * only this machine can read its ssh config.
   */
  remoteUrl: string | null;
  branch: string | null;
};

type GitOpenPrSummary = {
  prUrl: string | null;
  prNumber: number | null;
  title: string | null;
  headRefName: string | null;
};

function localBranchNameFromRemoteRef(ref: string): string {
  const normalized = ref.trim();
  const slashIndex = normalized.indexOf("/");
  return slashIndex >= 0 ? normalized.slice(slashIndex + 1) : normalized;
}

function localBranchNameForConfig(ref: string): string {
  return ref.trim().replace(/^refs\/heads\//, "");
}

function configuredUpstreamRef(remote: string, mergeRef: string): string | null {
  const normalizedRemote = remote.trim();
  const branch = mergeRef.trim().replace(/^refs\/heads\//, "");
  if (!normalizedRemote || !branch) return null;
  return normalizedRemote === "." ? branch : `${normalizedRemote}/${branch}`;
}

function ensureRelativeRepoPath(relPath: string): string {
  const normalized = relPath.trim().replace(/\\/g, "/").replace(/^\.\/+/, "");
  if (!normalized.length) throw new Error("File path is required");
  if (normalized.includes("\0")) throw new Error("Invalid file path");
  if (path.isAbsolute(normalized)) throw new Error("Path must be repo-relative");
  if (normalized.startsWith(":")) throw new Error("Pathspec magic is not allowed");
  if (normalized.startsWith("../") || normalized === ".." || normalized.includes("/../")) {
    throw new Error("Path escapes lane root");
  }
  if (normalized === ".") throw new Error("Path must point to a file");
  return normalized;
}

function ensureGitTagName(tagName: string): string {
  const normalized = tagName.trim();
  if (!normalized.length) throw new Error("Tag name is required");
  if (normalized.includes("\0") || normalized.startsWith("-")) {
    throw new Error("Invalid tag name");
  }
  if (/\s/.test(normalized)) {
    throw new Error("Invalid tag name");
  }
  return normalized;
}

function parseDelimited(line: string): string[] {
  return line.split("\u001f");
}

function normalizeBranchForStashComparison(ref: string): string {
  return localBranchNameForConfig(ref).trim();
}

function branchNameFromStashSubject(subject: string): string | null {
  const trimmed = subject.trim();
  const onMatch = /^On ([^:]+):/.exec(trimmed);
  if (onMatch) return onMatch[1]?.trim() || null;
  const wipMatch = /^WIP on ([^:]+):/.exec(trimmed);
  if (wipMatch) return wipMatch[1]?.trim() || null;
  return null;
}

function stashMatchesBranch(subject: string, branchRef: string): boolean {
  const branch = normalizeBranchForStashComparison(branchRef);
  if (!branch) return false;
  return branchNameFromStashSubject(subject) === branch;
}

function stashOrdinal(ref: string): number | null {
  const match = /^stash@\{(\d+)\}$/.exec(ref.trim());
  if (!match) return null;
  const ordinal = Number(match[1]);
  return Number.isSafeInteger(ordinal) ? ordinal : null;
}

function sortStashesForDrop<T extends GitStashSummary>(stashes: T[]): T[] {
  return stashes.slice().sort((left, right) => {
    const leftOrdinal = stashOrdinal(left.ref);
    const rightOrdinal = stashOrdinal(right.ref);
    if (leftOrdinal != null && rightOrdinal != null) return rightOrdinal - leftOrdinal;
    if (leftOrdinal != null) return -1;
    if (rightOrdinal != null) return 1;
    return right.ref.localeCompare(left.ref);
  });
}

function toPublicStash(stash: BranchStashSummary): GitStashSummary {
  return {
    oid: stash.oid,
    ref: stash.ref,
    subject: stash.subject,
    createdAt: stash.createdAt,
  };
}

async function isWorktreeDirty(worktreePath: string): Promise<boolean> {
  const res = await runGit(["status", "--porcelain=v1"], { cwd: worktreePath, timeoutMs: 8_000 });
  if (res.exitCode !== 0) return false;
  return res.stdout.trim().length > 0;
}

async function isUntrackedFile(worktreePath: string, relPath: string): Promise<boolean> {
  const res = await runGit(["status", "--porcelain=v1", "--", relPath], { cwd: worktreePath, timeoutMs: 8_000 });
  if (res.exitCode !== 0) return false;
  const lines = res.stdout.split("\n").map((line) => line.trim()).filter(Boolean);
  return lines.some((line) => line.startsWith("??"));
}

async function getAbsoluteGitDir(worktreePath: string): Promise<string | null> {
  const viaFs = await resolveGitDirViaFs(worktreePath);
  if (viaFs) return viaFs;
  const res = await runGit(["rev-parse", "--absolute-git-dir"], { cwd: worktreePath, timeoutMs: 8_000 });
  if (res.exitCode !== 0) return null;
  const dir = res.stdout.trim();
  return dir.length ? dir : null;
}

/** The files left unmerged by a stopped rebase or merge, sorted; empty when git can't say. */
async function listUnmergedFiles(worktreePath: string, timeoutMs: number): Promise<string[]> {
  const res = await runGit(["diff", "--name-only", "-z", "--diff-filter=U"], { cwd: worktreePath, timeoutMs });
  return res.exitCode === 0 ? parseDiffNameOnlySorted(res.stdout) : [];
}

/**
 * The recommendation for a diverged branch. `pull` is the default. A diverged
 * branch is by definition one where upstream is not an ancestor (it is behind
 * and ahead), so the reflog is what distinguishes a lane that rewrote its own
 * pushed history (a recent rebase) from one that must merge upstream work.
 * The paste action is a confirm-gated lease push. Counts-only callers skip this
 * whole function.
 */
async function recommendDivergedAction(
  worktreePath: string,
  upstreamRef: string,
): Promise<GitRecommendedAction> {
  const mergeBaseRes = await runGit(["merge-base", "--is-ancestor", upstreamRef, "HEAD"], {
    cwd: worktreePath,
    timeoutMs: 5_000
  });
  if (mergeBaseRes.exitCode === 0) return "force_push_lease";
  const reflogRes = await runGit(["reflog", "show", "HEAD", "--format=%gs", "-n", "30"], {
    cwd: worktreePath,
    timeoutMs: 5_000
  });
  const hasRecentRebase = reflogRes.exitCode === 0 &&
    reflogRes.stdout.split("\n").some((line) => /rebase/.test(line));
  return hasRecentRebase ? "force_push_lease" : "pull";
}

/** Git's refusal when no `user.name` / `user.email` is set anywhere. */
const MISSING_GIT_IDENTITY = /author identity unknown|unable to auto-detect email|empty ident name|please tell me who you are/i;

export function createGitOperationsService({
  laneService,
  operationService,
  logger,
  onHeadChanged,
  onWorktreeChanged,
  commitIdentityFallback
}: {
  laneService: ReturnType<typeof createLaneService>;
  operationService: ReturnType<typeof createOperationService>;
  logger: Logger;
  /**
   * The author a commit passes with `-c` when git has no identity at all
   * (an ADE Cloud computer whose global write failed). Set by the runtime
   * only; never from a caller's args. Git's config stays as it is.
   */
  commitIdentityFallback?: () => { name: string; email: string } | null;
  onHeadChanged?: (args: {
    laneId: string;
    reason: string;
    operationId: string;
    preHeadSha: string | null;
    postHeadSha: string | null;
  }) => void;
  onWorktreeChanged?: (args: {
    laneId: string;
    reason: string;
    operationId: string;
    preHeadSha: string | null;
    postHeadSha: string | null;
  }) => void;
}) {
  const laneReadCache = new Map<string, CachedReadEntry<unknown>>();
  const pullTails = new Map<string, Promise<void>>();

  async function serializePull<T>(laneId: string, pull: () => Promise<T>): Promise<T> {
    const previous = pullTails.get(laneId) ?? Promise.resolve();
    let release = () => {};
    const current = new Promise<void>((resolve) => {
      release = resolve;
    });
    const tail = previous.catch(() => {}).then(() => current);
    pullTails.set(laneId, tail);

    await previous.catch(() => {});
    try {
      return await pull();
    } finally {
      release();
      if (pullTails.get(laneId) === tail) pullTails.delete(laneId);
    }
  }

  function invalidateLaneReadCache(laneId: string): void {
    const needle = `:${laneId}:`;
    for (const key of laneReadCache.keys()) {
      if (key.includes(needle)) laneReadCache.delete(key);
    }
  }

  /**
   * Whether HEAD names a branch that has no commits yet (a new repository, or
   * `git switch --orphan`). An unreadable HEAD whose branch does exist is a
   * broken repository, not an empty one.
   */
  async function isUnbornHead(cwd: string): Promise<boolean> {
    if (await resolveGitCommit("HEAD", cwd)) return false;
    const symbolic = await runGit(["symbolic-ref", "-q", "HEAD"], { cwd, timeoutMs: 8_000 });
    const branchRef = symbolic.exitCode === 0 ? symbolic.stdout.trim() : "";
    if (!branchRef) return false;
    const listed = await runGit(["for-each-ref", "--format=%(refname)", branchRef], { cwd, timeoutMs: 8_000 });
    return listed.exitCode === 0 && listed.stdout.trim() === "";
  }

  /**
   * The refs the all-lanes graph walks: the lane's HEAD, its base, and every
   * active lane's branch. Only refs that exist are passed, as full ref names,
   * so a stale lane row can't fail the read or be taken for an option.
   */
  async function resolveLaneGraphRefs(lane: { baseRef: string; worktreePath: string }): Promise<string[]> {
    const listed = await runGit(
      ["for-each-ref", "--format=%(refname)", "refs/heads", "refs/remotes"],
      { cwd: lane.worktreePath, timeoutMs: 10_000 },
    );
    const existing = new Set(
      listed.exitCode === 0 ? listed.stdout.split("\n").map((l) => l.trim()).filter(Boolean) : [],
    );
    const resolve = (ref: string | null | undefined): string | null => {
      const name = String(ref ?? "").trim();
      if (!name) return null;
      for (const candidate of [name, `refs/heads/${name}`, `refs/remotes/${name}`]) {
        if (existing.has(candidate)) return candidate;
      }
      return null;
    };
    const refs = new Set<string>();
    const base = resolve(lane.baseRef);
    if (base) refs.add(base);
    let owners: Array<{ branchRef: string }> = [];
    try {
      owners = laneService.listBranchOwners({});
    } catch {
      owners = [];
    }
    for (const owner of owners) {
      const ref = resolve(owner.branchRef);
      if (ref) refs.add(ref);
    }
    return ["HEAD", ...refs];
  }

  function invalidateStashReadCaches(): void {
    for (const key of laneReadCache.keys()) {
      if (key.startsWith("stashes:")) laneReadCache.delete(key);
    }
  }

  async function readLaneCached<T>(key: string, ttlMs: number, load: () => Promise<T>): Promise<T> {
    const now = Date.now();
    const cached = laneReadCache.get(key) as CachedReadEntry<T> | undefined;
    if (cached?.promise) return cached.promise;
    if (cached && cached.value !== undefined && cached.expiresAt > now) {
      return cached.value;
    }

    const promise = load()
      .then((value) => {
        laneReadCache.set(key, {
          value,
          expiresAt: Date.now() + ttlMs,
        });
        return value;
      })
      .catch((error) => {
        laneReadCache.delete(key);
        throw error;
      });

    laneReadCache.set(key, {
      expiresAt: now + ttlMs,
      promise,
    });
    return promise;
  }

  async function listBranchStashes(lane: LaneInfo): Promise<BranchStashSummary[]> {
    const out = await runGitOrThrow(["stash", "list", "--format=%H%x1f%gd%x1f%cI%x1f%gs"], {
      cwd: lane.worktreePath,
      timeoutMs: 15_000
    });
    return out
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line): BranchStashSummary | null => {
        const [oid, ref, createdAt, subject] = parseDelimited(line);
        if (!oid || !ref) return null;
        return {
          oid,
          ref,
          createdAt: createdAt && createdAt.length ? createdAt : null,
          subject: subject ?? ""
        };
      })
      .filter((entry): entry is BranchStashSummary => entry != null)
      .filter((entry) => stashMatchesBranch(entry.subject, lane.branchRef));
  }

  async function requireBranchStash(lane: LaneInfo, stashRef: string, stashOid?: string): Promise<BranchStashSummary> {
    const normalizedOid = stashOid?.trim();
    const stash = (await listBranchStashes(lane)).find((entry) =>
      normalizedOid?.length ? entry.oid === normalizedOid : entry.ref === stashRef
    );
    if (!stash) {
      const branch = normalizeBranchForStashComparison(lane.branchRef);
      throw new Error(`Stash ${stashRef} is not saved for branch ${branch || lane.branchRef}.`);
    }
    return stash;
  }

  async function resolveCurrentBranchStashRef(lane: LaneInfo, stash: BranchStashSummary): Promise<string> {
    const current = (await listBranchStashes(lane)).find((entry) => entry.oid === stash.oid);
    if (!current) {
      throw new Error(`Stash ${stash.ref} changed before ${BRAND.NAME} could clear it. Refresh stashes and try again.`);
    }
    const resolved = await runGitOrThrow(["rev-parse", "--verify", current.ref], {
      cwd: lane.worktreePath,
      timeoutMs: 8_000,
    });
    if (resolved.trim() !== stash.oid) {
      throw new Error(`Stash ${current.ref} changed before ${BRAND.NAME} could clear it. Refresh stashes and try again.`);
    }
    return current.ref;
  }

  function isMissingWorktreeError(error: unknown): boolean {
    const message = error instanceof Error ? error.message : String(error);
    return /git working directory not found:|Lane worktree is missing\./i.test(message);
  }

  /**
   * What is staged as a rename: new path to old path. Restoring only the new
   * path leaves the old path's staged deletion, and the next commit deletes it.
   */
  async function stagedRenameSources(worktreePath: string): Promise<Map<string, string>> {
    const renames = new Map<string, string>();
    const res = await runGit(["diff", "--cached", "--name-status", "-M", "-z"], { cwd: worktreePath, timeoutMs: 15_000 });
    if (res.exitCode !== 0) return renames;
    const fields = res.stdout.split("\0");
    for (let index = 0; index < fields.length - 1;) {
      const status = fields[index] ?? "";
      if (status.startsWith("R")) {
        const oldPath = fields[index + 1];
        const newPath = fields[index + 2];
        if (oldPath && newPath) renames.set(newPath, oldPath);
        index += 3;
      } else {
        index += status.startsWith("C") ? 3 : 2;
      }
    }
    return renames;
  }

  function withStagedRenameSources(paths: readonly string[], renames: ReadonlyMap<string, string>): string[] {
    return [...new Set(paths.flatMap((entry) => {
      const oldPath = renames.get(entry);
      return oldPath ? [entry, oldPath] : [entry];
    }))];
  }

  function laneWorktreeMissingError(lane: LaneInfo): Error {
    return new Error(
      `Lane worktree is missing. Restore or recreate the lane worktree at ${lane.worktreePath} before viewing history.`,
    );
  }

  /** The lane, or null when no lane has this id (deleted or archived while a view held it). */
  function readLaneOrNull(laneId: string): LaneInfo | null {
    try {
      return laneService.getLaneBaseAndBranch(laneId);
    } catch (error) {
      if (error instanceof Error && error.message.startsWith("Lane not found: ")) return null;
      throw error;
    }
  }

  // Every git operation checks its lane folder first.
  async function assertLaneWorktreeRoot(lane: LaneInfo): Promise<void> {
    if (!(await isGitWorktreeRoot(lane.worktreePath))) throw laneWorktreeMissingError(lane);
  }

  const runLaneOperation = async <T>({
    laneId,
    kind,
    reason,
    metadata,
    fn
  }: {
    laneId: string;
    kind: string;
    reason: string;
    metadata?: Record<string, unknown>;
    fn: (lane: LaneInfo) => Promise<T>;
  }): Promise<{ result: T; action: GitActionResult }> => {
    // Every git action (sync, pull, commit, ...) enters here with args an agent,
    // the CLI or another machine sent; refuse a missing id before any lookup.
    assertLaneIdArg(laneId, kind);
    invalidateLaneReadCache(laneId);
    const lane = laneService.getLaneBaseAndBranch(laneId);
    await assertLaneWorktreeRoot(lane);
    const preHeadSha = await getHeadSha(lane.worktreePath);
    const operation = operationService.start({
      laneId,
      kind,
      preHeadSha,
      metadata: {
        reason,
        branchRef: lane.branchRef,
        baseRef: lane.baseRef,
        ...(metadata ?? {})
      }
    });

    try {
      const result = await fn(lane);
      const postHeadSha = await getHeadSha(lane.worktreePath);
      operationService.finish({
        operationId: operation.operationId,
        status: "succeeded",
        postHeadSha
      });

      if (onWorktreeChanged) {
        try {
          onWorktreeChanged({
            laneId,
            reason,
            operationId: operation.operationId,
            preHeadSha,
            postHeadSha
          });
        } catch {
          // Never fail git operation due to callback issues.
        }
      }

      if (preHeadSha !== postHeadSha && onHeadChanged) {
        try {
          onHeadChanged({
            laneId,
            reason,
            operationId: operation.operationId,
            preHeadSha,
            postHeadSha
          });
        } catch {
          // Never fail git operation due to callback issues.
        }
      }

      return {
        result,
        action: {
          operationId: operation.operationId,
          preHeadSha,
          postHeadSha
        }
      };
    } catch (error) {
      const postHeadSha = await getHeadSha(lane.worktreePath);
      const message = error instanceof Error ? error.message : String(error);
      operationService.finish({
        operationId: operation.operationId,
        status: "failed",
        postHeadSha,
        metadataPatch: { error: message }
      });
      logger.warn("git.operation_failed", { laneId, kind, reason, error: message });
      throw error;
    } finally {
      invalidateLaneReadCache(laneId);
      try {
        laneService.invalidateListCache?.();
      } catch {
        // Never fail git operation cleanup due to cache invalidation issues.
      }
    }
  };

  const maybeFetchAndSync = async (lane: LaneInfo, mode: GitSyncMode, baseRef: string): Promise<void> => {
    const dirty = await isWorktreeDirty(lane.worktreePath);
    if (dirty) {
      throw new AdeExpectedError("Lane has uncommitted changes. Commit or stash before sync.", "user");
    }

    // Sync runs on the default 30 s action budget, so its fetch keeps the
    // short Fetch-button bound.
    await runGitWithGithubAuthFallbackOrThrow(["fetch", "--prune"], { cwd: lane.worktreePath, timeoutMs: GIT_FETCH_TIMEOUT_MS });

    const treatConflictAsSuccess = async (expected: Exclude<GitConflictState["kind"], null>): Promise<boolean> => {
      const gitDir = await getAbsoluteGitDir(lane.worktreePath);
      if (!gitDir) return false;
      const kind = detectConflictKind(gitDir);
      if (kind !== expected) return false;
      return (await listUnmergedFiles(lane.worktreePath, 10_000)).length > 0;
    };

    // A stacked lane's parent branch can be gone (merged and deleted, then
    // pruned just above); git would then fail with its own raw text.
    const baseExists = await runGit(["rev-parse", "--verify", "--quiet", `${baseRef}^{commit}`], {
      cwd: lane.worktreePath,
      timeoutMs: 5_000,
    });
    if (baseExists.exitCode !== 0 && !baseExists.timedOut) {
      throw new AdeExpectedError(`Could not find the base branch "${baseRef}".`, "user");
    }

    if (mode === "rebase") {
      const res = await runGit(["rebase", baseRef], { cwd: lane.worktreePath, timeoutMs: 60_000 });
      if (res.exitCode === 0) return;
      if (await treatConflictAsSuccess("rebase")) {
        logger.info("git.sync_rebase_conflict", { laneRef: lane.branchRef, baseRef });
        return;
      }
      throw new Error((res.stderr || res.stdout).trim() || "Failed to rebase");
    }

    const res = await runGit(["merge", "--no-edit", baseRef], { cwd: lane.worktreePath, timeoutMs: 60_000 });
    if (res.exitCode === 0) return;
    if (await treatConflictAsSuccess("merge")) {
      logger.info("git.sync_merge_conflict", { laneRef: lane.branchRef, baseRef });
      return;
    }
    throw new Error((res.stderr || res.stdout).trim() || "Failed to merge");
  };

  const HEAD_CHANGE_UNDO_BOUNDARY_KINDS = new Set([
    // Branch checkout updates lane branch_ref via switchBranch; reset --hard alone
    // would move the wrong ref (see History "Create branch here" → undo).
    "git_checkout_branch",
  ]);

  function getOperationBranchRef(operation: OperationRecord): string | null {
    const parsed = safeJsonParse<unknown>(operation.metadataJson, null);
    if (!isRecord(parsed)) return null;
    const branchRef = parsed.branchRef;
    return typeof branchRef === "string" && branchRef.trim()
      ? localBranchNameForConfig(branchRef)
      : null;
  }

  function getLatestUndoableHeadChange(
    laneId: string,
    currentBranchRef: string,
  ): OperationRecord & {
    preHeadSha: string;
    postHeadSha: string;
  } {
    const normalizedCurrentBranch = localBranchNameForConfig(currentBranchRef);
    for (const operation of operationService.listHeadChanges({ laneId, limit: 100 })) {
      if (operation.kind === "git_undo_head_change") {
        throw new Error("Latest head change is already an undo. Use redo to restore it.");
      }
      if (HEAD_CHANGE_UNDO_BOUNDARY_KINDS.has(operation.kind)) {
        break;
      }
      const operationBranch = getOperationBranchRef(operation);
      if (operationBranch !== null && operationBranch !== normalizedCurrentBranch) {
        continue;
      }
      return operation;
    }
    throw new Error("No undoable head-changing git operation found for this branch.");
  }

  function getLatestRedoableUndo(laneId: string): {
    operation: OperationRecord & { preHeadSha: string; postHeadSha: string };
    redoHeadSha: string;
  } {
    const latest = operationService.listHeadChanges({ laneId, limit: 100 })[0];
    if (!latest || latest.kind !== "git_undo_head_change") {
      throw new Error("No redoable git undo operation found for this lane.");
    }
    const parsed = safeJsonParse<unknown>(latest.metadataJson, null);
    const metadata = isRecord(parsed) ? parsed : {};
    const redoHeadSha = metadata.redoHeadSha;
    if (typeof redoHeadSha !== "string" || redoHeadSha.length === 0) {
      throw new Error("No redoable git undo operation found for this lane.");
    }
    return { operation: latest, redoHeadSha };
  }

  /**
   * A read of one commit object (its files, its message), which never changes
   * for a full object id: kept in the repo cache under that id, so the History
   * page's detail panel stops starting git for it on every open (~30 ms each on
   * Windows). A ref or short id can move, so it asks git every time.
   */
  async function readCommitObject(worktreePath: string, sha: string, kind: string, args: string[]): Promise<string> {
    const opts = { cwd: worktreePath, timeoutMs: 12_000 };
    if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i.test(sha)) return await runGitOrThrow(args, opts);
    return gitStdoutOrThrow(await runGitRepoCached(args, opts, { key: `commit-${kind}:${sha.toLowerCase()}`, cacheClass: "stable" }), args, opts);
  }

  /**
   * Lanes share one object store, so a hash can name another lane's commit.
   * A lane share guest's read names only a commit HEAD of its lane reaches.
   */
  async function assertCommitInLaneHistory(worktreePath: string, sha: string): Promise<void> {
    const res = await runGit(["merge-base", "--is-ancestor", `${sha}^{commit}`, "HEAD"], { cwd: worktreePath, timeoutMs: 12_000 });
    if (res.exitCode !== 0) throw new AdeExpectedError("That commit is not in this lane's history.", "user");
  }

  function normalizeCommitShaArg(commitSha: string): string {
    const normalized = commitSha.trim();
    if (!normalized.length) throw new Error("Commit SHA is required");
    if (normalized.includes("\0") || normalized.startsWith("-") || /\s/.test(normalized)) {
      throw new Error("Invalid commit SHA");
    }
    return normalized;
  }

  const service = {
    async stageFile(args: GitFileActionArgs): Promise<GitActionResult> {
      const filePath = ensureRelativeRepoPath(args.path);
      const { action } = await runLaneOperation({
        laneId: args.laneId,
        kind: "git_stage",
        reason: "stage_file",
        metadata: { path: filePath },
        fn: async (lane) => {
          await runGitOrThrow(["add", "--", filePath], { cwd: lane.worktreePath, timeoutMs: 15_000 });
        }
      });
      return action;
    },

    async stageAll(args: GitBatchFileActionArgs): Promise<GitActionResult> {
      const fileCount = Array.isArray(args.paths) ? args.paths.length : 0;
      const { action } = await runLaneOperation({
        laneId: args.laneId,
        kind: "git_stage_all",
        reason: "stage_all",
        metadata: { count: fileCount },
        fn: async (lane) => {
          // Stage against current worktree state to avoid stale or partial path lists.
          await runGitOrThrow(["-c", "core.sparseCheckout=false", "add", "-A", "--", "."], { cwd: lane.worktreePath, timeoutMs: 30_000 });
        }
      });
      return action;
    },

    async unstageAll(args: GitBatchFileActionArgs): Promise<GitActionResult> {
      const filePaths = args.paths.map(ensureRelativeRepoPath);
      const { action } = await runLaneOperation({
        laneId: args.laneId,
        kind: "git_unstage_all",
        reason: "unstage_all",
        metadata: { count: filePaths.length },
        fn: async (lane) => {
          if (filePaths.length === 0) return;
          const renames = await stagedRenameSources(lane.worktreePath);
          await runGitOrThrow(["restore", "--staged", "--", ...withStagedRenameSources(filePaths, renames)], { cwd: lane.worktreePath, timeoutMs: 30_000 });
        }
      });
      return action;
    },

    async unstageFile(args: GitFileActionArgs): Promise<GitActionResult> {
      const filePath = ensureRelativeRepoPath(args.path);
      const { action } = await runLaneOperation({
        laneId: args.laneId,
        kind: "git_unstage",
        reason: "unstage_file",
        metadata: { path: filePath },
        fn: async (lane) => {
          const renames = await stagedRenameSources(lane.worktreePath);
          await runGitOrThrow(["restore", "--staged", "--", ...withStagedRenameSources([filePath], renames)], { cwd: lane.worktreePath, timeoutMs: 15_000 });
        }
      });
      return action;
    },

    async discardFile(args: GitFileActionArgs): Promise<GitActionResult> {
      const filePath = ensureRelativeRepoPath(args.path);
      const { action } = await runLaneOperation({
        laneId: args.laneId,
        kind: "git_discard",
        reason: "discard_file",
        metadata: { path: filePath },
        fn: async (lane) => {
          const untracked = await isUntrackedFile(lane.worktreePath, filePath);
          if (untracked) {
            await runGitOrThrow(["clean", "-f", "--", filePath], { cwd: lane.worktreePath, timeoutMs: 15_000 });
            return;
          }
          await runGitOrThrow(["restore", "--worktree", "--", filePath], { cwd: lane.worktreePath, timeoutMs: 15_000 });
        }
      });
      return action;
    },

    async restoreStagedFile(args: GitFileActionArgs): Promise<GitActionResult> {
      const filePath = ensureRelativeRepoPath(args.path);
      const { action } = await runLaneOperation({
        laneId: args.laneId,
        kind: "git_restore_staged",
        reason: "restore_staged_file",
        metadata: { path: filePath },
        fn: async (lane) => {
          await runGitOrThrow(["restore", "--staged", "--worktree", "--source=HEAD", "--", filePath], {
            cwd: lane.worktreePath,
            timeoutMs: 15_000
          });
        }
      });
      return action;
    },

    async commit(args: GitCommitArgs): Promise<GitActionResult> {
      const inputMessage = args.message.trim();
      const laneForMessage = laneService.getLaneBaseAndBranch(args.laneId);
      const message = laneForMessage.linearIssue
        ? ensureLinearCommitReference(inputMessage, laneForMessage.linearIssue)
        : inputMessage;
      if (!message.length) {
        throw new Error("Commit message is required");
      }

      const { action } = await runLaneOperation({
        laneId: args.laneId,
        kind: args.amend ? "git_commit_amend" : "git_commit",
        reason: args.amend ? "amend_commit" : "commit",
        metadata: { amend: Boolean(args.amend), message },
        fn: async (lane) => {
          const cmd = args.amend
            ? ["commit", "--amend", "-m", message]
            : ["commit", "-m", message];
          try {
            await runGitOrThrow(cmd, { cwd: lane.worktreePath, timeoutMs: 30_000 });
          } catch (error) {
            // No identity anywhere: once more with the runtime's fallback author.
            const identity = MISSING_GIT_IDENTITY.test(error instanceof Error ? error.message : String(error))
              ? commitIdentityFallback?.() ?? null
              : null;
            if (!identity) throw error;
            await runGitOrThrow(
              ["-c", `user.name=${identity.name}`, "-c", `user.email=${identity.email}`, ...cmd],
              { cwd: lane.worktreePath, timeoutMs: 30_000 },
            );
          }
        }
      });
      return action;
    },

    async listRecentCommits(args: GitListRecentCommitsArgs): Promise<GitCommitSummary[]> {
      const laneId = args.laneId.trim();
      const limit = typeof args.limit === "number" ? Math.max(1, Math.min(500, Math.floor(args.limit))) : 30;
      const skip = typeof args.skip === "number" && Number.isFinite(args.skip) ? Math.max(0, Math.floor(args.skip)) : 0;
      const scope: GitCommitListScope = args.scope === "lanes" ? "lanes" : "lane";
      // Detailed rows (author email + co-authors) come from a different `git
      // log` format than the plain read, so they must not share its cache
      // entry. The plain read keeps its original key and shape; every other
      // read is keyed by skip, scope, and whether it is fully detailed or only
      // carries trailers (`includeCoAuthors`).
      const detailed = args.scope != null || skip > 0;
      const withTrailers = detailed || args.includeCoAuthors === true;
      const cacheKey = scope === "lane" && skip === 0 && !withTrailers
        ? `recent-commits:${laneId}:${limit}`
        : `recent-commits:${laneId}:${limit}:${skip}:${scope}:${detailed ? "detail" : "trailers"}`;
      return readLaneCached(cacheKey, 2_000, async () => {
        const lane = laneService.getLaneBaseAndBranch(laneId);
        await assertLaneWorktreeRoot(lane);
        const refs = scope === "lanes" ? await resolveLaneGraphRefs(lane) : null;
        // History asks for author email and co-author trailers; they ride in
        // the same `git log`, before the subject so a subject can't shift them.
        const format = withTrailers
          ? "%H%x1f%h%x1f%P%x1f%an%x1f%aI%x1f%ae%x1f%(trailers:key=Co-authored-by,valueonly,unfold,separator=%x1e)%x1f%s"
          : "%H%x1f%h%x1f%P%x1f%an%x1f%aI%x1f%s";
        const readLog = (logRefs: string[] | null) => runGitOrThrow(
          [
            "log",
            ...(logRefs ? ["--date-order"] : []),
            `-n${limit}`,
            ...(skip > 0 ? [`--skip=${skip}`] : []),
            "--date=iso-strict",
            `--pretty=format:${format}`,
            ...(logRefs ?? []),
          ],
          { cwd: lane.worktreePath, timeoutMs: 15_000 }
        );
        // Overlap the upstream ref check with `git log` so single-lane reads
        // save a sequential git spawn RTT on every lane open.
        const upstreamPromise = refs
          ? null
          : Promise.resolve()
              .then(() =>
                runGit(["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{upstream}"], {
                  cwd: lane.worktreePath,
                  timeoutMs: 10_000,
                }),
              )
              .catch(() => ({ exitCode: 1, stdout: "", stderr: "" }));
        // The refs actually read: without HEAD when its branch has no commits.
        let walkedRefs = refs;
        let out: string;
        try {
          out = await readLog(refs);
        } catch (error) {
          if (isMissingWorktreeError(error)) throw laneWorktreeMissingError(lane);
          // A new repository's branch has no commits yet. It has no history of
          // its own; every other lane still shows its own.
          if (!(await isUnbornHead(lane.worktreePath))) throw error;
          const otherRefs = refs?.filter((ref) => ref !== "HEAD") ?? [];
          if (otherRefs.length === 0) return [];
          walkedRefs = otherRefs;
          out = await readLog(otherRefs);
        }

        // Determine which commits are unpushed. One lane: against its upstream.
        // Every lane: against every remote, since each lane has its own upstream.
        let unpushedShas: Set<string> | null = null;
        // Bound the walk by `--not --remotes` (only commits no remote has),
        // not by a row count: a count cap can stop before it reaches unpushed
        // commits on the loaded page and mislabel them as pushed.
        const notOnAnyRemote = async (walk: string[]): Promise<Set<string> | null> => {
          const res = await runGit(["log", "--date-order", "--format=%H", ...walk, "--not", "--remotes"], {
            cwd: lane.worktreePath,
            timeoutMs: 15_000
          });
          return res.exitCode === 0
            ? new Set(res.stdout.split("\n").map((l) => l.trim()).filter(Boolean))
            : null;
        };
        if (walkedRefs) {
          unpushedShas = await notOnAnyRemote(walkedRefs);
        } else {
          const upstreamRes = await upstreamPromise!;
          if (upstreamRes.exitCode === 0) {
            const upstream = upstreamRes.stdout.trim();
            if (upstream.length) {
              const unpushedRes = await runGit(["log", "--format=%H", `${upstream}..HEAD`], {
                cwd: lane.worktreePath,
                timeoutMs: 15_000
              });
              if (unpushedRes.exitCode === 0) {
                unpushedShas = new Set(
                  unpushedRes.stdout.split("\n").map((l) => l.trim()).filter(Boolean)
                );
              }
            }
          }
          // A branch with no upstream: History asks what no remote has yet,
          // rather than calling every commit unpushed.
          if (!unpushedShas && detailed) unpushedShas = await notOnAnyRemote(["HEAD"]);
        }

        const rows = out
          .split("\n")
          .map((line) => line.trim())
          .filter(Boolean)
          .map((line): GitCommitSummary | null => {
            const fields = parseDelimited(line);
            const [sha, shortSha, parentsRaw, authorName, authoredAt] = fields;
            if (!sha || !shortSha) return null;
            const parents = (parentsRaw ?? "")
              .split(" ")
              .map((entry) => entry.trim())
              .filter(Boolean);
            const summary: GitCommitSummary = {
              sha,
              shortSha,
              parents,
              authorName: authorName ?? "",
              authoredAt: authoredAt ?? "",
              subject: (withTrailers ? fields.slice(7).join("\u001f") : fields[5]) ?? "",
              pushed: unpushedShas ? !unpushedShas.has(sha) : false
            };
            if (withTrailers) {
              summary.authorEmail = fields[5] ?? "";
              summary.coAuthors = (fields[6] ?? "")
                .split("\u001e")
                .map((entry) => entry.trim())
                .filter(Boolean);
            }
            return summary;
          })
          .filter((entry): entry is GitCommitSummary => entry != null);

        return rows;
      });
    },

    async getCommit(args: { laneId: string; commitSha: string }): Promise<GitCommitSummary | null> {
      const laneId = args.laneId.trim();
      const commitSha = normalizeCommitShaArg(args.commitSha);
      return readLaneCached(`commit:${laneId}:${commitSha}`, 2_000, async () => {
        const lane = laneService.getLaneBaseAndBranch(laneId);
        await assertLaneWorktreeRoot(lane);
        let out: string;
        try {
          out = await runGitOrThrow(
            [
              "log",
              "-1",
              "--date=iso-strict",
              // Same detailed format as the paged read, so a deep-linked or
              // older commit still carries its author email and agent trailers.
              "--pretty=format:%H%x1f%h%x1f%P%x1f%an%x1f%aI%x1f%ae%x1f%(trailers:key=Co-authored-by,valueonly,unfold,separator=%x1e)%x1f%s",
              commitSha,
            ],
            { cwd: lane.worktreePath, timeoutMs: 10_000 },
          );
        } catch (error) {
          if (isMissingWorktreeError(error)) throw laneWorktreeMissingError(lane);
          return null;
        }
        const line = out.split("\n").map((l) => l.trim()).find(Boolean);
        if (!line) return null;
        const fields = parseDelimited(line);
        const [sha, shortSha, parentsRaw, authorName, authoredAt, authorEmail] = fields;
        if (!sha || !shortSha) return null;
        const parents = (parentsRaw ?? "")
          .split(" ")
          .map((entry) => entry.trim())
          .filter(Boolean);
        const coAuthors = (fields[6] ?? "")
          .split("\u001e")
          .map((entry) => entry.trim())
          .filter(Boolean);
        const subject = fields.slice(7).join("\u001f");

        let pushed = false;
        const upstreamRes = await runGit(
          ["rev-parse", "--symbolic-full-name", "@{upstream}"],
          { cwd: lane.worktreePath, timeoutMs: 10_000 },
        );
        if (upstreamRes.exitCode === 0) {
          // The full name, stripped by hand: `--abbrev-ref` renames the upstream
          // when a local branch shares its short name, and `branch -r` then misses it.
          const upstream = upstreamRes.stdout.trim().replace(/^refs\/remotes\//, "");
          if (upstream.length) {
            const containsRes = await runGit(
              ["branch", "-r", "--contains", sha, upstream],
              { cwd: lane.worktreePath, timeoutMs: 10_000 },
            );
            if (containsRes.exitCode === 0 && containsRes.stdout.trim().length) {
              pushed = true;
            }
          }
        }

        return {
          sha,
          shortSha,
          parents,
          authorName: authorName ?? "",
          authoredAt: authoredAt ?? "",
          authorEmail: authorEmail ?? "",
          coAuthors,
          subject,
          pushed,
        };
      });
    },

    async isCommitInLaneHistory(args: { laneId: string; commitSha: string }): Promise<boolean> {
      const laneId = args.laneId.trim();
      const commitSha = normalizeCommitShaArg(args.commitSha);
      return readLaneCached(`commit-in-lane-history:${laneId}:${commitSha}`, 2_000, async () => {
        const lane = laneService.getLaneBaseAndBranch(laneId);
        await assertLaneWorktreeRoot(lane);
        const result = await runGit(
          ["merge-base", "--is-ancestor", commitSha, "HEAD"],
          { cwd: lane.worktreePath, timeoutMs: 10_000 },
        );
        if (result.exitCode === 0) return true;
        if (result.exitCode === 1) return false;
        if (isMissingWorktreeError(new Error(result.stderr || result.stdout))) {
          throw laneWorktreeMissingError(lane);
        }
        return false;
      });
    },

    async getFileHistory(args: GitGetFileHistoryArgs): Promise<GitFileHistoryEntry[]> {
      const laneId = args.laneId.trim();
      const relPath = ensureRelativeRepoPath(args.path);
      const limit = typeof args.limit === "number" ? Math.max(1, Math.min(100, Math.floor(args.limit))) : 20;
      return readLaneCached(`file-history:${laneId}:${relPath}:${limit}`, 2_000, async () => {
        const lane = laneService.getLaneBaseAndBranch(laneId);
        await assertLaneWorktreeRoot(lane);
        const out = await runGitOrThrow(
          [
            "log",
            "--follow",
            `-n${limit}`,
            "--date=iso-strict",
            "--name-status",
            "--format=%x1e%H%x1f%h%x1f%an%x1f%aI%x1f%s",
            "--",
            relPath,
          ],
          { cwd: lane.worktreePath, timeoutMs: 15_000 }
        );

        return out
          .split("\u001e")
          .map((block) => block.trim())
          .filter(Boolean)
          .map((block): GitFileHistoryEntry | null => {
            const lines = block.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
            const metadataLine = lines.shift();
            if (!metadataLine) return null;
            const [commitSha, shortSha, authorName, authoredAt, subject] = parseDelimited(metadataLine);
            if (!commitSha || !shortSha) return null;

            let path = relPath;
            let previousPath: string | null = null;
            let changeType: GitFileHistoryEntry["changeType"] = "unknown";

            const statusLine = lines[0] ?? "";
            if (statusLine.length) {
              const parts = statusLine.split("\t");
              const status = parts[0]?.trim() ?? "";
              const code = status[0] ?? "";
              switch (code) {
                case "A":
                  changeType = "added";
                  path = parts[1] ?? relPath;
                  break;
                case "M":
                  changeType = "modified";
                  path = parts[1] ?? relPath;
                  break;
                case "D":
                  changeType = "deleted";
                  path = parts[1] ?? relPath;
                  break;
                case "R":
                  changeType = "renamed";
                  previousPath = parts[1] ?? null;
                  path = parts[2] ?? relPath;
                  break;
                case "C":
                  changeType = "copied";
                  previousPath = parts[1] ?? null;
                  path = parts[2] ?? relPath;
                  break;
                default:
                  path = parts.at(-1) ?? relPath;
                  break;
              }
            }

            return {
              commitSha,
              shortSha,
              authorName: authorName ?? "",
              authoredAt: authoredAt ?? "",
              subject: subject ?? "",
              path,
              previousPath,
              changeType,
            };
          })
          .filter((entry): entry is GitFileHistoryEntry => entry != null);
      });
    },

    async getSyncStatus(args: GitGetSyncStatusArgs): Promise<GitUpstreamSyncStatus> {
      const laneId = args.laneId.trim();
      const skipRecommendation = args.skipRecommendation === true;
      return readLaneCached(`sync-status:${laneId}:${skipRecommendation ? "counts" : "default"}`, 2_000, async () => {
        const lane = laneService.getLaneBaseAndBranch(laneId);
        await assertLaneWorktreeRoot(lane);
        const readConfiguredUpstream = async (): Promise<string | null> => {
          const branchName = localBranchNameForConfig(lane.branchRef);
          if (!branchName) return null;
          const [remoteRes, mergeRes] = await Promise.all([
            runGit(["config", "--get", `branch.${branchName}.remote`], {
              cwd: lane.worktreePath,
              timeoutMs: 5_000
            }),
            runGit(["config", "--get", `branch.${branchName}.merge`], {
              cwd: lane.worktreePath,
              timeoutMs: 5_000
            }),
          ]);
          if (remoteRes.exitCode !== 0 || mergeRes.exitCode !== 0) return null;
          return configuredUpstreamRef(remoteRes.stdout, mergeRes.stdout);
        };
        const upstreamRes = await runGit(["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{upstream}"], {
          cwd: lane.worktreePath,
          timeoutMs: 10_000
        });

        if (upstreamRes.exitCode !== 0) {
          const configuredRef = await readConfiguredUpstream();
          return {
            hasUpstream: false,
            upstreamState: configuredRef ? "missing" : "none",
            upstreamRef: configuredRef,
            ahead: 0,
            behind: 0,
            diverged: false,
            recommendedAction: "push"
          };
        }

        const upstreamRef = upstreamRes.stdout.trim();
        if (!upstreamRef.length) {
          const configuredRef = await readConfiguredUpstream();
          return {
            hasUpstream: false,
            upstreamState: configuredRef ? "missing" : "none",
            upstreamRef: configuredRef,
            ahead: 0,
            behind: 0,
            diverged: false,
            recommendedAction: "push"
          };
        }

        const countRes = await runGit(["rev-list", "--left-right", "--count", `${upstreamRef}...HEAD`], {
          cwd: lane.worktreePath,
          timeoutMs: 10_000
        });
        if (countRes.exitCode !== 0) {
          return {
            hasUpstream: true,
            upstreamState: "tracking",
            upstreamRef,
            ahead: 0,
            behind: 0,
            diverged: false,
            recommendedAction: "none"
          };
        }

        const parts = countRes.stdout.trim().split(/\s+/).filter(Boolean);
        const behind = Number.parseInt(parts[0] ?? "0", 10);
        const ahead = Number.parseInt(parts[1] ?? "0", 10);
        const normalizedBehind = Number.isFinite(behind) && behind > 0 ? behind : 0;
        const normalizedAhead = Number.isFinite(ahead) && ahead > 0 ? ahead : 0;
        const diverged = normalizedAhead > 0 && normalizedBehind > 0;

        let recommendedAction: GitRecommendedAction = "none";
        if (normalizedAhead > 0 && normalizedBehind === 0) {
          recommendedAction = "push";
        } else if (normalizedBehind > 0 && normalizedAhead === 0) {
          recommendedAction = "pull";
        } else if (diverged) {
          recommendedAction = skipRecommendation
            ? "pull"
            : await recommendDivergedAction(lane.worktreePath, upstreamRef);
        }

        return {
          hasUpstream: true,
          upstreamState: "tracking",
          upstreamRef,
          ahead: normalizedAhead,
          behind: normalizedBehind,
          diverged,
          recommendedAction
        };
      });
    },

    async getSyncStatuses(args: GitSyncStatusesArgs): Promise<GitSyncStatuses> {
      const laneIds = normalizeSyncStatusLaneIds(args);
      const skipRecommendation = args.skipRecommendation === true;
      return settleLaneSyncStatuses(laneIds, async (laneId) =>
        service.getSyncStatus(skipRecommendation ? { laneId, skipRecommendation: true } : { laneId }));
    },

    async listCommitFiles(args: GitListCommitFilesArgs): Promise<string[]> {
      const lane = laneService.getLaneBaseAndBranch(args.laneId);
      await assertLaneWorktreeRoot(lane);
      const sha = normalizeCommitShaArg(args.commitSha);
      if (args.onlyLaneHistory) await assertCommitInLaneHistory(lane.worktreePath, sha);
      const res = await readCommitObject(lane.worktreePath, sha, "files", ["show", "--pretty=format:", "--name-only", "-z", sha, "--"]);
      return parseDiffNameOnly(res);
    },

    async getCommitMessage(args: GitGetCommitMessageArgs): Promise<string> {
      const lane = laneService.getLaneBaseAndBranch(args.laneId);
      await assertLaneWorktreeRoot(lane);
      const sha = normalizeCommitShaArg(args.commitSha);
      if (args.onlyLaneHistory) await assertCommitInLaneHistory(lane.worktreePath, sha);
      const res = await readCommitObject(lane.worktreePath, sha, "message", ["show", "-s", "--format=%B", sha, "--"]);
      const message = res.trimEnd();
      const MAX = 8000;
      if (message.length > MAX) {
        return `${message.slice(0, MAX)}\n\n...(truncated)...\n`;
      }
      return message;
    },

    async revertCommit(args: GitRevertArgs): Promise<GitActionResult> {
      const commitSha = normalizeCommitShaArg(args.commitSha);
      const { action } = await runLaneOperation({
        laneId: args.laneId,
        kind: "git_revert",
        reason: "revert_commit",
        metadata: { commitSha },
        fn: async (lane) => {
          await runGitOrThrow(["revert", "--no-edit", commitSha], { cwd: lane.worktreePath, timeoutMs: 60_000 });
        }
      });
      return action;
    },

    async cherryPickCommit(args: GitCherryPickArgs): Promise<GitActionResult> {
      const commitSha = normalizeCommitShaArg(args.commitSha);
      const { action } = await runLaneOperation({
        laneId: args.laneId,
        kind: "git_cherry_pick",
        reason: "cherry_pick_commit",
        metadata: { commitSha },
        fn: async (lane) => {
          await runGitOrThrow(["cherry-pick", commitSha], { cwd: lane.worktreePath, timeoutMs: 60_000 });
        }
      });
      return action;
    },

    async createTag(args: GitCreateTagArgs): Promise<GitActionResult> {
      const commitSha = normalizeCommitShaArg(args.commitSha);
      const tagName = ensureGitTagName(args.tagName);
      const message = args.message?.trim();
      const { action } = await runLaneOperation({
        laneId: args.laneId,
        kind: "git_tag_create",
        reason: "create_tag",
        metadata: { commitSha, tagName, annotated: Boolean(message) },
        fn: async (lane) => {
          const cmd = message
            ? ["tag", "-a", tagName, commitSha, "-m", message]
            : ["tag", tagName, commitSha];
          await runGitOrThrow(cmd, { cwd: lane.worktreePath, timeoutMs: 30_000 });
        }
      });
      return action;
    },

    async resetToCommit(args: GitResetCommitArgs): Promise<GitActionResult> {
      const commitSha = normalizeCommitShaArg(args.commitSha);
      if (!["soft", "mixed", "hard"].includes(args.mode)) {
        throw new Error("Reset mode must be soft, mixed, or hard");
      }
      const { action } = await runLaneOperation({
        laneId: args.laneId,
        kind: `git_reset_${args.mode}`,
        reason: "reset_to_commit",
        metadata: { commitSha, mode: args.mode },
        fn: async (lane) => {
          await runGitOrThrow(["reset", `--${args.mode}`, commitSha], {
            cwd: lane.worktreePath,
            timeoutMs: 60_000
          });
        }
      });
      return action;
    },

    async stashPush(args: GitStashPushArgs): Promise<GitActionResult> {
      const message = args.message?.trim();
      invalidateStashReadCaches();
      const { action } = await runLaneOperation({
        laneId: args.laneId,
        kind: "git_stash_push",
        reason: "stash_push",
        metadata: {
          includeUntracked: Boolean(args.includeUntracked),
          message: message ?? null
        },
        fn: async (lane) => {
          const cmd = ["stash", "push"];
          if (args.includeUntracked) cmd.push("-u");
          if (message) {
            cmd.push("-m", message);
          }
          await runGitOrThrow(cmd, { cwd: lane.worktreePath, timeoutMs: 30_000 });
        }
      });
      invalidateStashReadCaches();
      return action;
    },

    async listStashes(args: { laneId: string }): Promise<GitStashSummary[]> {
      const laneId = args.laneId.trim();
      return readLaneCached(`stashes:${laneId}:default`, 1_500, async () => {
        const lane = laneService.getLaneBaseAndBranch(laneId);
        await assertLaneWorktreeRoot(lane);
        return (await listBranchStashes(lane)).map(toPublicStash);
      });
    },

    async stashApply(args: GitStashRefArgs): Promise<GitActionResult> {
      const stashRef = args.stashRef.trim();
      const stashOid = args.stashOid?.trim();
      if (!stashRef.length) throw new Error("stashRef is required");
      const { action } = await runLaneOperation({
        laneId: args.laneId,
        kind: "git_stash_apply",
        reason: "stash_apply",
        metadata: { stashRef, stashOid: stashOid || null },
        fn: async (lane) => {
          const stash = await requireBranchStash(lane, stashRef, stashOid);
          const currentRef = await resolveCurrentBranchStashRef(lane, stash);
          await runGitOrThrow(["stash", "apply", currentRef], { cwd: lane.worktreePath, timeoutMs: 30_000 });
        }
      });
      return action;
    },

    async stashPop(args: GitStashRefArgs): Promise<GitActionResult> {
      const stashRef = args.stashRef.trim();
      const stashOid = args.stashOid?.trim();
      if (!stashRef.length) throw new Error("stashRef is required");
      if (!stashOid?.length) throw new Error("stashOid is required to pop a saved stash. Refresh stashes and try again.");
      const { action } = await runLaneOperation({
        laneId: args.laneId,
        kind: "git_stash_pop",
        reason: "stash_pop",
        metadata: { stashRef, stashOid: stashOid || null },
        fn: async (lane) => {
          const stash = await requireBranchStash(lane, stashRef, stashOid);
          const currentApplyRef = await resolveCurrentBranchStashRef(lane, stash);
          await runGitOrThrow(["stash", "apply", currentApplyRef], { cwd: lane.worktreePath, timeoutMs: 30_000 });
          try {
            const currentDropRef = await resolveCurrentBranchStashRef(lane, stash);
            await runGitOrThrow(["stash", "drop", currentDropRef], { cwd: lane.worktreePath, timeoutMs: 30_000 });
            invalidateStashReadCaches();
          } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            logger.warn("git.stash_pop_drop_failed", {
              laneId: args.laneId,
              stashRef,
              stashOid: stashOid || null,
              error: message,
            });
            // Apply already succeeded; retrying pop would conflict with the applied changes.
          }
        }
      });
      return action;
    },

    async stashDrop(args: GitStashRefArgs): Promise<GitActionResult> {
      const stashRef = args.stashRef.trim();
      const stashOid = args.stashOid?.trim();
      if (!stashRef.length) throw new Error("stashRef is required");
      if (!stashOid?.length) throw new Error("stashOid is required to drop a saved stash. Refresh stashes and try again.");
      invalidateStashReadCaches();
      const { action } = await runLaneOperation({
        laneId: args.laneId,
        kind: "git_stash_drop",
        reason: "stash_drop",
        metadata: { stashRef, stashOid: stashOid || null },
        fn: async (lane) => {
          const stash = await requireBranchStash(lane, stashRef, stashOid);
          const currentRef = await resolveCurrentBranchStashRef(lane, stash);
          await runGitOrThrow(["stash", "drop", currentRef], { cwd: lane.worktreePath, timeoutMs: 30_000 });
        }
      });
      invalidateStashReadCaches();
      return action;
    },

    async stashClear(args: { laneId: string }): Promise<GitActionResult> {
      invalidateStashReadCaches();
      const { action } = await runLaneOperation({
        laneId: args.laneId,
        kind: "git_stash_clear",
        reason: "stash_clear",
        metadata: {},
        fn: async (lane) => {
          const stashes = sortStashesForDrop(await listBranchStashes(lane));
          for (const stash of stashes) {
            const currentRef = await resolveCurrentBranchStashRef(lane, stash);
            await runGitOrThrow(["stash", "drop", currentRef], { cwd: lane.worktreePath, timeoutMs: 30_000 });
          }
        }
      });
      invalidateStashReadCaches();
      return action;
    },

    /**
     * `allRemotes`: fetch and prune every remote (`--all --prune`), for a
     * check of unsaved work that counts commits against every remote: a
     * branch deleted on GitHub loses its tracking ref, so its commits read as
     * unsaved unless they are already in the base (`readUnsavedWork`).
     */
    async fetch(args: { laneId: string; signal?: AbortSignal; allRemotes?: boolean }): Promise<GitActionResult> {
      const fetchArgs = args.allRemotes ? ["fetch", "--all", "--prune"] : ["fetch", "--prune"];
      const { action } = await runLaneOperation({
        laneId: args.laneId,
        kind: "git_fetch",
        reason: "fetch",
        fn: async (lane) => {
          await runGitWithGithubAuthFallbackOrThrow(fetchArgs, {
            cwd: lane.worktreePath,
            timeoutMs: GIT_FETCH_TIMEOUT_MS,
            signal: args.signal,
          });
        }
      });
      return action;
    },

    async sync(args: GitSyncArgs): Promise<GitActionResult> {
      const mode = args.mode ?? "merge";
      const { action } = await runLaneOperation({
        laneId: args.laneId,
        kind: mode === "rebase" ? "git_sync_rebase" : "git_sync_merge",
        reason: mode === "rebase" ? "sync_rebase" : "sync_merge",
        metadata: { mode, baseRefOverride: args.baseRef ?? null },
        fn: async (lane) => {
          const targetBase = args.baseRef?.trim() || lane.baseRef;
          await maybeFetchAndSync(lane, mode, targetBase);
        }
      });
      return action;
    },

    async pull(args: GitPullArgs): Promise<GitActionResult> {
      const mode = args.mode ?? "ff-only";
      if (mode !== "ff-only" && mode !== "rebase" && mode !== "merge") {
        throw new Error("git.pull mode must be ff-only, rebase, or merge.");
      }
      const commandByMode: Record<GitPullMode, string[]> = {
        "ff-only": ["pull", "--ff-only"],
        rebase: ["pull", "--rebase"],
        merge: ["pull", "--no-rebase", "--no-edit"],
      };
      // A pull waits for an earlier pull on the same lane. Its wait and its own
      // git run share one bound, so it never starts or keeps writing after its
      // caller stopped waiting (GIT_PULL_ACTION_TIMEOUT_MS covers this bound).
      const deadline = Date.now() + GIT_PULL_TIMEOUT_MS;
      return serializePull(args.laneId, async () => {
        const leftMs = deadline - Date.now();
        if (leftMs < GIT_REMOTE_FETCH_TIMEOUT_MS) {
          throw new Error("Another pull on this lane ran too long. Try the pull again.");
        }
        const { action } = await runLaneOperation({
          laneId: args.laneId,
          kind: "git_pull",
          reason: `pull_${mode.replace("-", "_")}`,
          metadata: { mode },
          fn: async (lane) => {
            await runGitWithGithubAuthFallbackOrThrow(commandByMode[mode], { cwd: lane.worktreePath, timeoutMs: deadline - Date.now() });
          }
        });
        return action;
      });
    },

    async undoLastHeadChange(args: GitHeadChangeActionArgs): Promise<GitActionResult> {
      const laneAtSelection = laneService.getLaneBaseAndBranch(args.laneId);
      const selectedBranchRef = localBranchNameForConfig(laneAtSelection.branchRef);
      const operation = getLatestUndoableHeadChange(args.laneId, selectedBranchRef);
      const { action } = await runLaneOperation({
        laneId: args.laneId,
        kind: "git_undo_head_change",
        reason: "undo_head_change",
        metadata: {
          undoneOperationId: operation.id,
          undoneOperationKind: operation.kind,
          redoHeadSha: operation.postHeadSha,
          targetHeadSha: operation.preHeadSha,
        },
        fn: async (lane) => {
          if (localBranchNameForConfig(lane.branchRef) !== selectedBranchRef) {
            throw new Error("Cannot undo because the lane branch has changed since that operation was selected.");
          }
          const currentHead = await getHeadSha(lane.worktreePath);
          if (currentHead !== operation.postHeadSha) {
            throw new Error("Cannot undo because the lane head has changed since that operation.");
          }
          await runGitOrThrow(["reset", "--hard", operation.preHeadSha], {
            cwd: lane.worktreePath,
            timeoutMs: 60_000,
          });
        }
      });
      return action;
    },

    async redoLastHeadChange(args: GitHeadChangeActionArgs): Promise<GitActionResult> {
      const { operation, redoHeadSha } = getLatestRedoableUndo(args.laneId);
      const { action } = await runLaneOperation({
        laneId: args.laneId,
        kind: "git_redo_head_change",
        reason: "redo_head_change",
        metadata: {
          redoneUndoOperationId: operation.id,
          targetHeadSha: redoHeadSha,
        },
        fn: async (lane) => {
          const currentHead = await getHeadSha(lane.worktreePath);
          if (currentHead !== operation.postHeadSha) {
            throw new Error("Cannot redo because the lane head has changed since the undo.");
          }
          await runGitOrThrow(["reset", "--hard", redoHeadSha], {
            cwd: lane.worktreePath,
            timeoutMs: 60_000,
          });
        }
      });
      return action;
    },

    async push(args: GitPushArgs): Promise<GitActionResult> {
      const forceWithLease = Boolean(args.forceWithLease);
      const { action } = await runLaneOperation({
        laneId: args.laneId,
        kind: forceWithLease ? "git_push_force_with_lease" : "git_push",
        reason: forceWithLease ? "push_force_with_lease" : "push",
        metadata: { forceWithLease },
        fn: async (lane) => {
          const upstreamRes = await runGit(["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{upstream}"], {
            cwd: lane.worktreePath,
            timeoutMs: 10_000
          });

          const cmd = upstreamRes.exitCode === 0 ? ["push"] : ["push", "-u", "origin", lane.branchRef];
          if (forceWithLease) cmd.push("--force-with-lease");
          await runGitPushOrThrow(cmd, { cwd: lane.worktreePath, timeoutMs: 60_000, branch: lane.branchRef });
        }
      });
      return action;
    },

    async getConflictState(args: { laneId: string }): Promise<GitConflictState> {
      const laneId = args.laneId.trim();
      if (!laneId) throw new Error("laneId is required");
      return readLaneCached(`conflict-state:${laneId}:default`, 1_500, async () => {
        const lane = laneService.getLaneBaseAndBranch(laneId);
        await assertLaneWorktreeRoot(lane);
        const gitDir = await getAbsoluteGitDir(lane.worktreePath);
        const kind = gitDir ? detectConflictKind(gitDir) : null;

        const conflictedFiles = await listUnmergedFiles(lane.worktreePath, 10_000);
        const inProgress = kind != null;

        return {
          laneId,
          kind,
          inProgress,
          conflictedFiles,
          canContinue: inProgress && conflictedFiles.length === 0,
          canAbort: inProgress
        };
      });
    },

    async rebaseContinue(args: { laneId: string }): Promise<GitActionResult> {
      const { action } = await runLaneOperation({
        laneId: args.laneId,
        kind: "git_rebase_continue",
        reason: "rebase_continue",
        fn: async (lane) => {
          await runGitOrThrow(["-c", "core.editor=true", "rebase", "--continue"], {
            cwd: lane.worktreePath,
            timeoutMs: 300_000
          });
        }
      });
      return action;
    },

    async rebaseAbort(args: { laneId: string }): Promise<GitActionResult> {
      const { action } = await runLaneOperation({
        laneId: args.laneId,
        kind: "git_rebase_abort",
        reason: "rebase_abort",
        fn: async (lane) => {
          await runGitOrThrow(["rebase", "--abort"], { cwd: lane.worktreePath, timeoutMs: 300_000 });
        }
      });
      return action;
    },

    async mergeContinue(args: { laneId: string }): Promise<GitActionResult> {
      const { action } = await runLaneOperation({
        laneId: args.laneId,
        kind: "git_merge_continue",
        reason: "merge_continue",
        fn: async (lane) => {
          await runGitOrThrow(["-c", "core.editor=true", "merge", "--continue"], {
            cwd: lane.worktreePath,
            timeoutMs: 300_000
          });
        }
      });
      return action;
    },

    async mergeAbort(args: { laneId: string }): Promise<GitActionResult> {
      const { action } = await runLaneOperation({
        laneId: args.laneId,
        kind: "git_merge_abort",
        reason: "merge_abort",
        fn: async (lane) => {
          await runGitOrThrow(["merge", "--abort"], { cwd: lane.worktreePath, timeoutMs: 300_000 });
        }
      });
      return action;
    },

    /**
     * Bring the lane up to date by merging its compare base in: fetch, then
     * `git merge --no-edit origin/<base>` (the local base when there is no
     * remote copy). It rewrites nothing, so it is safe on a pushed branch, and
     * it never leaves a half-done merge: on a conflict, or any other failure,
     * the merge is aborted and the call throws, with the lane as it was.
     * Refuses a dirty lane and one with a rebase or merge in progress.
     */
    async mergeBaseIn(args: GitMergeBaseInArgs): Promise<GitMergeBaseInResult> {
      const laneId = typeof args?.laneId === "string" ? args.laneId.trim() : "";
      if (!laneId) throw new AdeExpectedError("git.mergeBaseIn requires laneId.", "user");
      const baseBranch = laneService.getCompareBase(laneId);
      const outcome = { mergedRef: baseBranch, upToDate: false, fetched: false };
      const { action } = await runLaneOperation({
        laneId,
        kind: "git_merge_base_in",
        reason: "merge_base_in",
        metadata: { baseBranch },
        fn: async (lane) => {
          if (lane.laneType === "primary") {
            throw new AdeExpectedError("The primary lane is the base; there is nothing to merge into it.", "user");
          }
          const gitDir = await getAbsoluteGitDir(lane.worktreePath);
          const inProgress = gitDir ? detectConflictKind(gitDir) : null;
          if (inProgress) {
            throw new AdeExpectedError(`A ${inProgress} is already in progress in this lane. Finish or abort it first.`, "user");
          }
          if (await isWorktreeDirty(lane.worktreePath)) {
            throw new AdeExpectedError("The lane has uncommitted changes. Commit or stash them before merging.", "user");
          }

          try {
            await runGitWithGithubAuthFallbackOrThrow(["fetch", "origin", baseBranch], {
              cwd: lane.worktreePath,
              timeoutMs: GIT_FETCH_TIMEOUT_MS,
            });
            outcome.fetched = true;
          } catch (error) {
            // Offline or no remote: merge the last known copy, and say so.
            logger.info("git.merge_base_in_fetch_failed", { laneId, baseBranch, error: String(error) });
          }

          let baseSha = "";
          for (const ref of [`origin/${baseBranch}`, baseBranch]) {
            const res = await runGit(["rev-parse", "--verify", "--quiet", `${ref}^{commit}`], {
              cwd: lane.worktreePath,
              timeoutMs: 5_000,
            });
            const sha = res.exitCode === 0 ? res.stdout.trim() : "";
            if (sha) {
              baseSha = sha;
              outcome.mergedRef = ref;
              break;
            }
          }
          if (!baseSha) throw new AdeExpectedError(`Could not find the base branch "${baseBranch}".`, "user");

          const contained = await runGit(["merge-base", "--is-ancestor", baseSha, "HEAD"], {
            cwd: lane.worktreePath,
            timeoutMs: 15_000,
          });
          if (contained.exitCode === 0) {
            outcome.upToDate = true;
            return;
          }

          const merge = await runGit(["merge", "--no-edit", outcome.mergedRef], {
            cwd: lane.worktreePath,
            timeoutMs: 120_000,
          });
          if (merge.exitCode === 0) return;

          const conflicted = await listUnmergedFiles(lane.worktreePath, 15_000);
          // A merge that stopped part-way leaves MERGE_HEAD; one that refused
          // to start (an untracked file in the way) changed nothing.
          const mergeHead = await runGit(["rev-parse", "--verify", "--quiet", "MERGE_HEAD"], {
            cwd: lane.worktreePath,
            timeoutMs: 5_000,
          });
          if (mergeHead.exitCode === 0) {
            const abort = await runGit(["merge", "--abort"], { cwd: lane.worktreePath, timeoutMs: 60_000 });
            if (abort.exitCode !== 0) {
              const reset = await runGit(["reset", "--merge"], { cwd: lane.worktreePath, timeoutMs: 60_000 });
              if (reset.exitCode !== 0) {
                // Saying "nothing changed" here would hide a half-done merge.
                throw new Error(
                  `Merging ${outcome.mergedRef} stopped part-way and could not be undone. Abort the merge from the Git panel.`,
                );
              }
            }
          }
          if (conflicted.length > 0) {
            const shown = conflicted.slice(0, 5).join(", ");
            const more = conflicted.length > 5 ? ` and ${conflicted.length - 5} more` : "";
            throw new AdeExpectedError(
              `Merging ${outcome.mergedRef} conflicts in ${conflicted.length} file${conflicted.length === 1 ? "" : "s"} (${shown}${more}). The merge was undone; nothing changed.`,
              "user",
            );
          }
          const detail = (merge.stderr || merge.stdout).trim().split(/\r?\n/)[0] ?? "";
          throw new Error(`Could not merge ${outcome.mergedRef}${detail ? `: ${detail}` : "."} Nothing changed.`);
        },
      });
      return { ...action, baseBranch, ...outcome };
    },

    async listBranches(args: { laneId: string }): Promise<GitBranchSummary[]> {
      const lane = laneService.getLaneBaseAndBranch(args.laneId);
      await assertLaneWorktreeRoot(lane);
      // Subject goes last so a tab inside a commit subject doesn't desync the
      // parser — anything after index 7 is rejoined.
      const FORMAT = [
        "%(refname)",
        "%(refname:short)",
        "%(HEAD)",
        "%(upstream:short)",
        "%(objectname)",
        "%(committerdate:iso-strict)",
        "%(authorname)",
        "%(subject)",
      ].join("\t");
      // Kept while the refs, HEAD and config it reads are unchanged: the History
      // page waits on this list each time it opens, and the read is ~80 ms on
      // Windows. Lane ownership below is read fresh every time.
      const refArgs = ["for-each-ref", "--sort=refname", `--format=${FORMAT}`, "refs/heads", "refs/remotes"];
      const refOpts = { cwd: lane.worktreePath, timeoutMs: 15_000 };
      const refsIdentity = await gitBranchRefsIdentity(lane.worktreePath);
      const out = refsIdentity
        ? gitStdoutOrThrow(
          await runGitRepoCached(refArgs, refOpts, { key: `branches:${lane.worktreePath}:${refsIdentity}`, cacheClass: "stable" }),
          refArgs,
          refOpts,
        )
        : await runGitOrThrow(refArgs, refOpts);
      const branchProfiles = new Set<string>();
      try {
        for (const profile of laneService.listBranchProfiles(args.laneId)) {
          branchProfiles.add(profile.branchRef);
        }
      } catch {
        // Branch listing should still work even if profile bookkeeping fails.
      }
      const activeLaneOwners = new Map<string, { id: string; name: string }>();
      try {
        const owners = laneService.listBranchOwners({ excludeLaneId: args.laneId });
        for (const owner of owners) {
          activeLaneOwners.set(owner.branchRef, { id: owner.id, name: owner.name });
        }
      } catch {
        // Branch listing should still work if lane summaries are temporarily unavailable.
      }

      const localBranches = new Map<string, GitBranchSummary>();
      const remoteBranches: GitBranchSummary[] = [];
      const annotate = (summary: GitBranchSummary): GitBranchSummary => {
        const localName = summary.isRemote ? localBranchNameFromRemoteRef(summary.name) : summary.name;
        const owner = activeLaneOwners.get(localName) ?? null;
        return {
          ...summary,
          ownedByLaneId: owner?.id ?? null,
          ownedByLaneName: owner?.name ?? null,
          profiledInCurrentLane: branchProfiles.has(localName),
        };
      };

      out
        .split("\n")
        .map((line) => line.trimEnd())
        .filter(Boolean)
        .forEach((line) => {
          const parts = line.split("\t");
          const fullRef = parts[0]?.trim() ?? "";
          const shortRef = parts[1]?.trim() ?? "";
          if (!fullRef || !shortRef) return;

          const commitMeta = {
            lastCommitSha: parts[4]?.trim() || undefined,
            lastCommitDate: parts[5]?.trim() || undefined,
            lastCommitAuthor: parts[6]?.trim() || undefined,
            lastCommitMessage: parts.slice(7).join("\t").trim() || undefined,
          };

          if (fullRef.startsWith("refs/heads/")) {
            const isCurrent = (parts[2]?.trim() ?? "") === "*";
            const upstream = parts[3]?.trim() || null;
            localBranches.set(
              shortRef,
              annotate({ name: shortRef, isCurrent, isRemote: false, upstream, ...commitMeta }),
            );
            return;
          }

          if (fullRef.startsWith("refs/remotes/")) {
            // `refs/remotes/origin/HEAD` shortens to plain `origin`, so the
            // symbolic HEAD has to be recognised by its full ref.
            if (fullRef.endsWith("/HEAD") || shortRef.endsWith("/HEAD")) return;
            remoteBranches.push(
              annotate({ name: shortRef, isCurrent: false, isRemote: true, upstream: null, ...commitMeta }),
            );
          }
        });

      const localNames = new Set(localBranches.keys());
      const dedupedRemotes = remoteBranches.filter((branch) => {
        const localCandidate = localBranchNameFromRemoteRef(branch.name);
        if (!localNames.has(localCandidate)) return true;
        const local = localBranches.get(localCandidate);
        return local?.upstream !== branch.name;
      });

      const sortedLocals = Array.from(localBranches.values()).sort((a, b) => {
        if (a.isCurrent !== b.isCurrent) return a.isCurrent ? -1 : 1;
        return a.name.localeCompare(b.name);
      });
      const sortedRemotes = dedupedRemotes.sort((a, b) => a.name.localeCompare(b.name));

      return [...sortedLocals, ...sortedRemotes];
    },

    async getUserIdentity(args: { laneId: string }): Promise<GitUserIdentity> {
      const lane = laneService.getLaneBaseAndBranch(args.laneId);
      await assertLaneWorktreeRoot(lane);
      // Keyed by worktree, not repo. `git config` is repo-wide *unless* the
      // repo enables `extensions.worktreeConfig`, in which case each lane can
      // carry its own `user.name`/`user.email` — and a repo-wide key would then
      // serve whichever lane asked first to all of them, mis-attributing
      // commits. ADE never enables that extension, but a user's repo can, and
      // these calls are per-lane anyway so a repo-wide key saves nothing
      // measurable here.
      const readConfig = async (key: string): Promise<string> => {
        const result = await runGitRepoCached(
          ["config", "--get", key],
          { cwd: lane.worktreePath, timeoutMs: 5_000 },
          { key: `config:${lane.worktreePath}:${key}`, cacheClass: "stable" },
        );
        return result.exitCode === 0 ? result.stdout.trim() : "";
      };
      const [name, email] = await Promise.all([readConfig("user.name"), readConfig("user.email")]);
      return { name, email };
    },

    async getOriginRemote(args: { laneId: string }): Promise<GitOriginRemoteSummary> {
      const fallback: GitOriginRemoteSummary = { remoteUrl: null, branch: null };
      const laneId = args.laneId.trim();
      if (!laneId) return fallback;
      // A lane deleted while a view held its id, or one whose worktree is gone
      // (an unmounted drive), has no remote; the lane row still knows its
      // branch. The same answer the desktop IPC handler gives, so a chat on
      // another machine does not get an error where a local one gets "none".
      const lane = readLaneOrNull(laneId);
      if (!lane) return fallback;
      if (!(await isGitWorktreeRoot(lane.worktreePath))) {
        return { remoteUrl: null, branch: lane.branchRef?.trim() || null };
      }
      const [remoteRes, detectedBranch] = await Promise.all([
        // Worktree-keyed for the same reason as the identity read above:
        // `extensions.worktreeConfig` lets a lane override `remote.origin.url`.
        runGitRepoCached(
          ["remote", "get-url", "origin"],
          { cwd: lane.worktreePath, timeoutMs: 8_000 },
          // Volatile: people repoint origin in a terminal, which no ADE
          // command sees, so a long cache would keep the old repository.
          { key: `remote-url:${lane.worktreePath}:origin`, cacheClass: "volatile" },
        ).catch(() => null),
        lane.branchRef?.trim()
          ? Promise.resolve<string | null>(null)
          : (async (): Promise<string | null> => {
              const fsHead = await readHeadSymbolicRefViaFs(lane.worktreePath);
              if (fsHead.status === "ok") {
                const out = branchNameFromHeadRef(fsHead.ref);
                return out && out !== "HEAD" ? out : null;
              }
              if (fsHead.status === "detached") return null;
              const branchRes = await runGit(["rev-parse", "--symbolic-full-name", "HEAD"], {
                cwd: lane.worktreePath,
                timeoutMs: 8_000,
              }).catch(() => null);
              if (branchRes?.exitCode !== 0) return null;
              const out = branchNameFromHeadRef(branchRes.stdout);
              return out && out !== "HEAD" ? out : null;
            })(),
      ]);
      const rawRemote = remoteRes?.exitCode === 0 ? remoteRes.stdout.trim() || null : null;
      const githubAliasUrl = rawRemote ? await resolveGithubSshAliasUrl(rawRemote) : null;
      const remoteUrl = githubAliasUrl ?? ((): string | null => {
        if (!rawRemote) return rawRemote;
        try {
          const parsed = new URL(rawRemote);
          if (parsed.username || parsed.password) {
            parsed.username = "";
            parsed.password = "";
            return parsed.toString();
          }
          return rawRemote;
        } catch {
          return rawRemote;
        }
      })();
      const branch = lane.branchRef?.trim() || detectedBranch || null;
      return { remoteUrl, branch };
    },

    async getOpenPrForBranch(args: { laneId: string; branch?: string }): Promise<GitOpenPrSummary> {
      const fallback: GitOpenPrSummary = { prUrl: null, prNumber: null, title: null, headRefName: null };
      const laneId = args.laneId.trim();
      if (!laneId) return fallback;
      // No lane, or no worktree to ask `gh` from, is "no open PR", as in the IPC handler.
      const lane = readLaneOrNull(laneId);
      if (!lane || !(await isGitWorktreeRoot(lane.worktreePath))) return fallback;
      const branch = args.branch?.trim() || lane.branchRef?.trim() || "";
      if (!branch) return fallback;

      return await lookupOpenPrForBranch({ worktreePath: lane.worktreePath, branch });
    },

    async checkoutBranch(args: GitCheckoutBranchArgs): Promise<GitActionResult> {
      const branchName = args.branchName.trim();
      if (!branchName.length) throw new Error("Branch name is required");

      const { action } = await runLaneOperation({
        laneId: args.laneId,
        kind: "git_checkout_branch",
        reason: "checkout_branch",
        metadata: {
          branchName,
          mode: args.mode ?? "existing",
          startPoint: args.startPoint ?? null,
          baseRef: args.baseRef ?? null,
        },
        fn: async () => {
          await laneService.switchBranch(args);
        }
      });
      return action;
    }
  };

  return service;
}
