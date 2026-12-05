import { parseGitWorktreePorcelain, type GitWorktreeInfo } from "./gitWorktreePorcelain";
import fs from "node:fs";
import os from "node:os";
import { AdeExpectedError, carryExpected } from "../../../shared/expectedError";
import { DELETED_LANE_KEEP_DAYS } from "../../../shared/laneCleanup";
import { normalizeLaneBranchVarValues, stripDefaultLaneBranchPrefix } from "../../../shared/laneBranchName";
import path from "node:path";
import { execFile as execFileCallback } from "node:child_process";
import { promisify } from "node:util";
import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import type { AdeDb } from "../state/kvDb";
import {
  beginGitRepoObservation,
  branchNameFromHeadRef,
  getHeadSha,
  GIT_REMOTE_FETCH_TIMEOUT_MS,
  GIT_TREE_WRITE_IDLE_TIMEOUT_MS,
  GIT_TREE_WRITE_PROGRESS_ENV,
  GIT_TREE_WRITE_TIMEOUT_MS,
  GitTimeoutError,
  gitWorktreeListIdentity,
  gitWorktreeRootCached,
  parseGitCheckoutProgressLine,
  refreshNewWorktreeIndexSoon,
  rememberGitRepoResult,
  runGit,
  runGitOrThrow,
  runGitRepoCached,
  type GitCheckoutProgress,
} from "../git/git";
import { runGitWithGithubAuthFallback, runGitWithGithubAuthFallbackOrThrow } from "../git/gitTransportAuth";
import { readHeadSymbolicRefViaFs, readRefShaViaFs, resolveGitDirViaFs } from "../git/gitHeadFs";
import { markFeatureFound } from "../onboarding/featureFound";
import { describeUnsavedWorktreeWork, describeWorkInOtherRepos, readWorktreeDirty, UNCOMMITTED_CHANGES_REASON } from "../git/worktreeState";
import {
  applySavedLaneFiles,
  createRestoredLaneBranches,
  deleteRestoredLaneBranches,
  findDeletedLaneSnapshot,
  finishLaneRestore,
  listDeletedLaneSnapshots,
  NESTED_REPO_WORK_NOT_KEPT,
  pruneDeletedLaneSnapshots,
  putBackFreedLaneWork,
  rebindDeletedLaneSnapshot,
  removeDeletedLaneSnapshot,
  saveDeletedLaneSnapshot,
} from "./deletedLaneSnapshots";
import { runGitPushOrThrow } from "../git/gitPushFailure";
import { findBuiltOnMergedPr, listRecentMergedPrHeads, rebaseArgsFor } from "./laneBuiltOnMerged";
import { GIT_ENGLISH_MESSAGES_ENV } from "../git/gitReadEnv";
import { detachPullRequestRowsForLane, deletePullRequestChatLinksForSessions } from "../prs/pullRequestRowCleanup";
import { isWithinDir, normalizeBranchName, parseDiffNameOnly, resolvePathWithinRoot } from "../shared/utils";
import { fetchRemoteTrackingBranch } from "../shared/remoteTrackingBranch";
import { isPathInside, pathKey, pathsEqual } from "../shared/pathCompare";
import { nonAsarFs } from "../shared/nonAsarFs";
import { sameFolder } from "../shared/sameFolder";
import { isInUseError } from "../shared/deletingTrash";
import {
  gitAdminDirStillExists,
  LaneFolderBusyError,
  moveLaneFolderAsideWhenReleased,
  moveWorktreeAsideAndPrune,
  removeLaneTrashInBackground,
  removeWorktreeDirectoryWithRecovery,
  sweepLaneDeletingTrash,
  LaneUnsavedWorkError,
  worktreeRemovalRefusal,
} from "./laneFolderRemoval";
// Imported from here by the Windows lock-retry regression test.
export { removeWorktreeDirectoryWithRecovery };
import { gitLongPathArgs } from "../git/gitLongPaths";
import { removeCopilotGuidance, removeCursorMcpPlugin } from "../mcp/cursorMcpPluginDir";
import { forgetLaneMcpFiles } from "../mcp/laneMcpConfigFile";
import { removeTreeOffProcess } from "../shared/removeTreeOffProcess";
import { detectConflictKind } from "../git/gitConflictState";
import { invalidateProjectPathInspectionCache } from "../projects/projectPathInspector";
import { branchNameFromLaneRef } from "../../../shared/laneBaseResolution";
import { readLaneCompareBase } from "./laneCompareBase";
import { PRIMARY_LANE_COLOR, allocateLaneColor, laneColorFromId } from "../../../shared/laneColorPalette";
import { linearIssueBranchName } from "../../../shared/linearIssueBranch";
import {
  finalizeLaneLinearIssue,
  isLinkableLaneLinearIssue,
  laneLinearIssueMissingFields,
  parseLaneLinearIssueJson,
  parseLaneLinearIssueValue,
} from "../../../shared/laneLinearIssue";
import {
  cloneLaneGitHubIssue,
  parseLaneGitHubIssueJson,
  parseLaneGitHubIssueValue,
} from "../../../shared/laneGitHubIssue";
import {
  cloneLaneJiraIssue,
  parseLaneJiraIssueJson,
  parseLaneJiraIssueValue,
} from "../../../shared/laneJiraIssue";
import type { IssueRef } from "../../../shared/issueRefs";
import type { LaneJiraIssue } from "../../../shared/types/jira";
import type { createOperationService } from "../history/operationService";
import type { Logger } from "../logging/logger";
import { createWorktreeResidualCleanup } from "./worktreeResidualCleanup";
import { assertLaneIdArg, describeArgType } from "./laneIdArg";
import { laneWorktreeFolderName, legacyLaneWorktreeFolderName } from "./laneWorktreeNaming";
import { createLaneWorktreeLockService } from "./laneWorktreeLockService";
import { measureTree } from "../storage/diskUsage";
import {
  assertCloudComputerHasRoomForLane as assertCloudComputerRoom,
  claimCloudComputerLane,
  cloudComputerLaneRuleApplies,
  releaseCloudComputerLaneClaim,
  type CloudComputerLaneRow,
} from "../adeCloud/cloudComputerLaneHold";
import { writeLaneUsageTombstone, type LaneUsageTombstoneMode } from "./laneUsageTombstone";
import type {
  ArchiveAndReclaimLaneArgs,
  ArchiveAndReclaimLaneResult,
  CreateLaneArgs,
  DeleteLaneArgs,
  DeleteLaneResult,
  DeletedLaneSnapshot,
  RemoveDeletedLaneArgs,
  RestoreDeletedLaneArgs,
  RestoreDeletedLaneResult,
  RestoredLaneChats,
  RestoredLaneChatsArgs,
  LaneDeleteEvent,
  LaneDeleteLeftoverWorktree,
  LaneLifecycleEvent,
  LaneDeleteProgress,
  LaneDeleteRisk,
  CloudStartBranchArgs,
  CloudStartBranchCheck,
  LaneReclaimRisk,
  LaneDeleteStep,
  LaneDeleteStepName,
  LaneIcon,
  LaneBranchActiveWorkItem,
  TerminalSessionSummary,
  LaneBranchDrift,
  LaneBranchDriftKind,
  LaneBranchProfile,
  LaneBranchSwitchArgs,
  CancelLaneGitWriteArgs,
  CancelLaneGitWriteResult,
  LaneBranchSwitchPreview,
  LaneBranchSwitchResult,
  LaneCreator,
  LaneGitHubIssue,
  LaneGitHubIssueLink,
  LaneJiraIssueLink,
  LaneLinearIssue,
  LinearIssueSnapshotPatch,
  LaneLinearIssueLink,
  LaneLinearIssueLinkRole,
  LaneLinearIssueLinkSource,
  LaneStateSnapshotSummary,
  LaneStatus,
  LaneSummary,
  LaneType,
  ListLanesArgs,
  RecreateMissingWorktreeResult,
  RestoreLaneResult,
  ResolveLaneBranchDriftArgs,
  ResolveLaneBranchDriftResult,
  AdoptAgentBranchSwitchResult,
  RebaseAbortArgs,
  RebaseRun,
  RebaseRunEventPayload,
  RebaseRunLane,
  RebaseRollbackArgs,
  RebaseStartArgs,
  RebaseStartResult,
  RebasePushArgs,
  PushMode,
  SessionGitHubIssueLink,
  SessionJiraIssueLink,
  SessionLinearIssueLink,
  UpdateLaneAppearanceArgs,
  LaneCreatedOrigin,
} from "../../../shared/types";
import { normalizeLaneCreator, parseLaneCreatorJson } from "../../../shared/laneCreator";
import { legacyLaneEmojiIcon, legacyLaneIconEmoji, normalizeLaneEmoji } from "../../../shared/laneEmoji";
import { resolveAdeLayout } from "../../../shared/adeLayout";
import { pruneKeptDeletedChatFiles, readLaneChatRecords, recordChatsDeletedWithLane } from "../chat/deletedChats";
import { chatOwnFilePaths, keepDeletedChatFiles } from "../chat/deletedChatFiles";
import { retireCursorSdkWorkspace } from "../chat/cursorSdkPool";
import { releaseOpenCodeDirectory } from "../opencode/openCodeServer";
import { requireNormalizedUuid } from "../../../shared/uuid";
import {
  classifyMissingLaneBranchDriftKind,
  detectLaneBranchDrift,
  parseWorktreeStatusPorcelainV2,
} from "./laneBranchDrift";
import { createLaneBranchHistoryObserver } from "./laneBranchHistory";
import { copyUncommittedChanges, resolveLaneStart, type LaneStartFolder } from "./laneStartResolver";
import type { NewLaneSettingsStore } from "./newLaneSettingsStore";
import { DEFAULT_NEW_LANE_DEFAULTS, normalizeLaneStart, plainLaneStartBranch, type LaneStart, type NewLaneDefaults } from "../../../shared/laneStart";
import { createLaneBranchNaming } from "./laneBranchNaming";

import { appleLaneDerivedDataPath, endLaneDeviceOnDisk, releaseLaneAppleDevice } from "../ios/laneDeviceRelease";
import { isChatToolType, sessionActiveKind } from "../../../shared/sessionSpawnNesting";
import { anotherLaneHoldsUdid, readLaneAppleDeviceRecord } from "../ios/laneDeviceRows";
import { bareSimulatorPowerOff } from "../ios/simulatorPower";
import {
  releaseAndroidLaneDevice,
  releaseAndroidLaneExtras,
  settleMergedAndroidDevice,
  sqlAndroidLaneDeviceRepo,
} from "../android/androidLaneRelease";
import { BRAND } from "../../../shared/brand";
import { ensureCliFolderTrustForNewLane } from "../pty/cliFolderTrust";
import { forgetCliReopenState } from "../pty/cliReopenAfterRestart";
import { resolveProjectAdeDir } from "../../../shared/adeDirNames";

/** `simctl` for the Apple-device half of a lane delete. Nothing else shells out here. */
const execFileAsync = promisify(execFileCallback);
type LaneRow = {
  id: string;
  project_id: string;
  name: string;
  description: string | null;
  lane_type: LaneType;
  base_ref: string;
  branch_ref: string;
  worktree_path: string;
  attached_root_path: string | null;
  is_edit_protected: number;
  color: string | null;
  icon: string | null;
  tags_json: string | null;
  folder: string | null;
  created_at: string;
  archived_at: string | null;
  status: string;
  /** `LaneCreator` JSON; absent on a database opened before the column existed. */
  created_by_json?: string | null;
};

type LaneStateSnapshotRow = {
  lane_id: string;
  agent_summary_json: string | null;
  updated_at: string | null;
};

type LaneBranchProfileRow = {
  id: string;
  project_id: string;
  lane_id: string;
  branch_ref: string;
  normalized_branch_ref: string;
  base_ref: string;
  source_branch_ref: string | null;
  created_at: string;
  updated_at: string;
  last_checked_out_at: string | null;
};

type LaneLinearIssueRow = {
  id: string;
  project_id: string;
  lane_id: string;
  issue_id: string;
  issue_json: string;
  created_at: string;
  updated_at: string;
};

type LaneLinearIssueLinkRow = {
  id: string;
  project_id: string;
  lane_id: string;
  issue_id: string;
  issue_json: string;
  role: string;
  source: string;
  include_in_pr: number;
  close_on_merge: number;
  evidence_json: string | null;
  created_at: string;
  updated_at: string;
};

type SessionLinearIssueLinkRow = {
  id: string;
  project_id: string;
  session_id: string;
  lane_id: string | null;
  issue_id: string;
  issue_json: string;
  role: string;
  source: string;
  include_in_pr: number;
  close_on_merge: number;
  evidence_json: string | null;
  created_at: string;
  updated_at: string;
};

type SessionGitHubIssueLinkRow = SessionLinearIssueLinkRow;
type SessionJiraIssueLinkRow = SessionLinearIssueLinkRow;

/** `getAutoArchiveFacts`: what the archive rules read about one lane. */
export type LaneAutoArchiveFacts = {
  /** The folder exists and is the lane's own git checkout. */
  worktreeUsable: boolean;
  dirty: boolean;
  hasBranch: boolean;
  /** The branch moved after ADE created it. */
  hasOwnCommits: boolean;
  /** The branch is an ancestor of its base (merged, or never moved). */
  mergedIntoBase: boolean;
  /** Commits on no remote, on the lane's branch or the folder's HEAD (the larger); 1 when git could not say. */
  unpushedCommitCount: number;
  /** The branch's newest commit, or null when git could not say. */
  lastCommitAtMs: number | null;
  /** ADE's PR record for the lane says merged / open. */
  prMerged: boolean;
  prOpen: boolean;
  /**
   * A merged PR's last head is exactly what the branch (and the folder) has,
   * so every commit went into that merge. After a squash merge GitHub deletes
   * the head branch and those commits sit on no remote, which alone would
   * read as unpushed work.
   */
  mergedPrHasHead: boolean;
};

export type LinkedIssueSnapshotPatch = {
  reference: IssueRef;
  title: string;
  state: { name: string; type?: string | null } | null;
  updatedAt?: string | null;
};

const DEFAULT_LANE_STATUS: LaneStatus = {
  dirty: false,
  ahead: 0,
  behind: 0,
  remoteBehind: -1,
  changedFileCount: 0,
  staged: 0,
  unstaged: 0,
  untracked: 0,
  lastCommitAt: null,
  trackedFileCount: null,
  rebaseInProgress: false,
};
const LANE_LIST_CACHE_TTL_MS = 10_000;
/**
 * How long a finished re-check answers the caller that waits for it. The
 * phone asks right after a cached answer, so a few seconds covers the gap
 * between its two calls without serving a re-check long past.
 */
const LANE_STATUS_REVALIDATION_REUSE_MS = 10_000;
/**
 * How many worktree index states the count cache remembers. The map is per
 * service and capped on insert so a long-lived desktop does not retain every
 * historical edit.
 */
const TRACKED_FILE_COUNT_CACHE_MAX_ENTRIES = 200;

type TrackedFileCountCache = {
  entries: Map<string, { count: number | null }>;
  inFlight: Map<string, Promise<number | null>>;
};

function createTrackedFileCountCache(): TrackedFileCountCache {
  return { entries: new Map(), inFlight: new Map() };
}
/**
 * How many lanes' git status probes may be in flight at once while building a
 * lane list. Each lane costs ~6 short-lived `git` processes; running them one
 * lane at a time made the build scale linearly with lane count (~350 ms/lane
 * on Windows). Bounded fan-out keeps the process count well under what a
 * `git worktree list` already implies while removing the serialization.
 */
const LANE_STATUS_PREWARM_CONCURRENCY = 8;

/**
 * Proof artifacts a lane owns, so deleting the lane can delete them.
 *
 * A capture belongs to the lane when its `lane_id` says so (populated at
 * ingest) or when it carries an explicit `lane` link (pre-migration rows). A
 * capture that is *also* attached to a chat session living in a different lane
 * is excluded — deleting one lane must not remove proof another lane's chat
 * still shows.
 *
 * Parameter order: projectId, laneId, laneId, laneId.
 */
const LANE_OWNED_ARTIFACT_IDS_SQL = `
  select a.id
  from computer_use_artifacts a
  where a.project_id = ?
    and (
      a.lane_id = ?
      or exists (
        select 1 from computer_use_artifact_links l
        where l.artifact_id = a.id and l.owner_kind = 'lane' and l.owner_id = ?
      )
    )
    and not exists (
      select 1
      from computer_use_artifact_links l2
      join terminal_sessions s on s.id = l2.owner_id
      where l2.artifact_id = a.id
        and l2.owner_kind = 'chat_session'
        and s.lane_id is not null
        and s.lane_id <> ?
    )
`;

/**
 * Bytes a reclaim would free: blocks on disk, each hard-linked file once and
 * pnpm store clones left out, without following links (`diskUsage`).
 */
async function managedTreeBytes(targetPath: string): Promise<number> {
  return (await measureTree(targetPath)).bytes;
}

async function hasSymlinkInManagedPath(rootPath: string, targetPath: string): Promise<boolean> {
  const root = normAbs(rootPath);
  const target = normAbs(targetPath);
  // `path.relative` is lexical on POSIX, even when the underlying macOS
  // volume is case-insensitive. Resolve existing ancestors for the containment
  // calculation so ADE's and Git's spellings of the same managed folder do not
  // look like an escape. Keep the original spellings below so lstat still
  // catches a symlink in the path rather than hiding it behind realpath.
  const relative = path.relative(
    stablePathThroughExistingAncestor(root),
    stablePathThroughExistingAncestor(target),
  );
  if (relative.startsWith("..") || path.isAbsolute(relative)) return true;
  const segments = relative ? relative.split(path.sep) : [];
  let candidate = root;
  const candidates = [candidate];
  for (const segment of segments) {
    candidate = path.join(candidate, segment);
    candidates.push(candidate);
  }
  for (const pathToCheck of candidates) {
    try {
      if ((await fs.promises.lstat(pathToCheck)).isSymbolicLink()) return true;
    } catch {
      // Missing descendants cannot redirect traversal. Existing ancestors are
      // still checked before any recursive removal or recreation.
    }
  }
  return false;
}

function lanePackDirectory(projectRoot: string, laneId: string): {
  adeDir: string;
  lanePackDir: string;
} {
  const layout = resolveAdeLayout(projectRoot);
  const lanesDir = normAbs(path.join(layout.packsDir, "lanes"));
  const lanePackDir = normAbs(path.join(lanesDir, laneId));
  if (path.dirname(lanePackDir) !== lanesDir) {
    throw new Error(`The generated lane data path is outside ${BRAND.NAME}'s managed storage.`);
  }
  return { adeDir: layout.adeDir, lanePackDir };
}

function cloneLaneStatus(status: LaneStatus): LaneStatus {
  return {
    dirty: status.dirty,
    ahead: status.ahead,
    behind: status.behind,
    ...(status.comparedTo ? { comparedTo: status.comparedTo } : {}),
    remoteBehind: status.remoteBehind,
    changedFileCount: status.changedFileCount ?? 0,
    staged: status.staged ?? 0,
    unstaged: status.unstaged ?? 0,
    untracked: status.untracked ?? 0,
    lastCommitAt: status.lastCommitAt ?? null,
    trackedFileCount: status.trackedFileCount ?? null,
    rebaseInProgress: status.rebaseInProgress,
    headBranchRef: status.headBranchRef ?? null,
    branchDriftKind: status.branchDriftKind ?? null,
    ...(status.compareBase ? { compareBase: status.compareBase } : {}),
  };
}

function cloneLaneLinearIssue(issue: LaneLinearIssue): LaneLinearIssue {
  return { ...issue, labels: [...issue.labels] };
}

function cloneLaneLinearIssueLink(link: LaneLinearIssueLink): LaneLinearIssueLink {
  return {
    ...link,
    issue: cloneLaneLinearIssue(link.issue),
    evidence: link.evidence ? { ...link.evidence } : null,
  };
}

function cloneLaneSummary(summary: LaneSummary): LaneSummary {
  return {
    ...summary,
    status: cloneLaneStatus(summary.status),
    tags: [...summary.tags],
    activeBranchProfile: summary.activeBranchProfile ? { ...summary.activeBranchProfile } : null,
    linearIssue: summary.linearIssue ? cloneLaneLinearIssue(summary.linearIssue) : null,
    linearIssueLinks: (summary.linearIssueLinks ?? []).map(cloneLaneLinearIssueLink),
    githubIssueLinks: (summary.githubIssueLinks ?? []).map((link) => ({
      ...link,
      issue: cloneLaneGitHubIssue(link.issue),
      evidence: link.evidence ? { ...link.evidence } : link.evidence,
    })),
    jiraIssueLinks: (summary.jiraIssueLinks ?? []).map((link) => ({
      ...link,
      issue: cloneLaneJiraIssue(link.issue),
      evidence: link.evidence ? { ...link.evidence } : link.evidence,
    })),
  };
}

/**
 * `git worktree add -b` refused because its branch or folder already exists
 * (run with GIT_ENGLISH_MESSAGES_ENV). Whoever made those owns them; the other failures
 * happen after git made the branch, so the branch is the failed call's own.
 */
function isWorktreeAddConflictError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /already exists|already registered|already checked out|already used by worktree/i.test(message);
}

function normAbs(p: string): string {
  return path.resolve(p);
}

function stablePathThroughExistingAncestor(targetPath: string): string {
  const absolute = path.resolve(targetPath);
  let existingAncestor = absolute;
  const missingSegments: string[] = [];
  while (!fs.existsSync(existingAncestor)) {
    const parent = path.dirname(existingAncestor);
    if (parent === existingAncestor) return absolute;
    missingSegments.unshift(path.basename(existingAncestor));
    existingAncestor = parent;
  }
  try {
    return path.join(fs.realpathSync.native(existingAncestor), ...missingSegments);
  } catch {
    return absolute;
  }
}

const STALE_WORKTREE_ROOT_MESSAGE = "Lane worktree is missing or no longer points at its Git worktree root.";
const CHECKOUT_LEFTOVER_HINT = "The lane folder may hold files from both branches. Open a terminal in the lane and run `git status` before you continue.";
/**
 * Each git read in `readUnsavedWork`. Only ADE Cloud reads it: a free or a
 * delete (`ade cloud push-work` / `work-state`) and a computer's idle report
 * (`cloudComputerReports.ts`), in the background with minutes to spare.
 * "Unreadable" keeps the computer and shows its work as not on GitHub. A big
 * repository's first `git status` on a Small computer just woken or set up
 * (a cold index) measured 5.6 s and ran past 8 s, which refused the free for
 * nothing.
 */
const UNSAVED_WORK_GIT_TIMEOUT_MS = 45_000;
const CHECKOUT_TIMEOUT_MESSAGE = `Git stopped making progress, or did not finish within ${GIT_TREE_WRITE_TIMEOUT_MS / 60_000} minutes, so ${BRAND.NAME} stopped the checkout. ${CHECKOUT_LEFTOVER_HINT}`;
const CHECKOUT_CANCEL_MESSAGE = `You stopped the checkout. ${CHECKOUT_LEFTOVER_HINT}`;
const LANE_CREATE_CANCEL_MESSAGE = "Lane creation was cancelled.";
const LANE_DELETE_CANCEL_MESSAGE = "You stopped the delete. The lane is still here, and part of its folder may already be gone. Delete the lane again to finish.";

/**
 * Limits for a git command that writes a tree and prints progress (a checkout
 * with `--progress`, or `worktree add`): the hard bound, and a stop when git
 * prints nothing for GIT_TREE_WRITE_IDLE_TIMEOUT_MS. `worktree remove` prints
 * nothing, so it keeps only the hard bound.
 */
const TREE_WRITE_GIT_LIMITS = {
  timeoutMs: GIT_TREE_WRITE_TIMEOUT_MS,
  idleTimeoutMs: GIT_TREE_WRITE_IDLE_TIMEOUT_MS,
  env: GIT_TREE_WRITE_PROGRESS_ENV,
} as const;

async function isExpectedGitWorktreeRoot(worktreePath: string): Promise<boolean> {
  if (!worktreePath) return false;
  try {
    const topLevelRes = await runGit(
      ["rev-parse", "--path-format=absolute", "--show-toplevel"],
      { cwd: worktreePath, timeoutMs: 8_000 },
    );
    if (!topLevelRes || typeof topLevelRes.exitCode !== "number") return true;
    if (topLevelRes.exitCode !== 0) return false;
    const topLevel = topLevelRes.stdout.trim();
    if (!topLevel) return true;
    // Git prints the real path: `/private/tmp` for `/tmp` on macOS, a
    // OneDrive junction's target or another drive-letter case on Windows.
    return sameFolder(topLevel, worktreePath);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    // Test mocks can throw for unhandled git probes. The real runGit helper
    // returns a GitRunResult for normal git failures, so keep those tests on
    // their existing path without weakening production validation.
    return /^Unexpected git call:/i.test(message);
  }
}

async function isSymbolicLinkPath(targetPath: string): Promise<boolean> {
  try {
    return (await fs.promises.lstat(targetPath)).isSymbolicLink();
  } catch {
    return false;
  }
}

async function assertExpectedGitWorktreeRoot(worktreePath: string): Promise<void> {
  if (!(await isExpectedGitWorktreeRoot(worktreePath))) {
    throw new Error(STALE_WORKTREE_ROOT_MESSAGE);
  }
}

function worktreeStdout(value: unknown): string {
  if (typeof value === "string") return value;
  if (
    value &&
    typeof value === "object" &&
    "stdout" in value &&
    typeof (value as { stdout?: unknown }).stdout === "string"
  ) {
    return (value as { stdout: string }).stdout;
  }
  return "";
}

/**
 * The trailing segment of a managed worktree directory name is the 8-char
 * prefix of the lane id that created it (`createWorktreeLane` builds the path
 * as `${slug}-${laneId.slice(0, 8)}`). This is the canonical "which lane owns
 * this worktree" signal used to pick the survivor when duplicate rows share a
 * path. Returns "" for paths without a hyphen suffix (e.g. attached lanes).
 */
function worktreeDirSuffix(worktreePath: string): string {
  const basename = path.basename(worktreePath);
  return basename.includes("-") ? basename.split("-").pop() ?? "" : "";
}

function inferLaneNameFromWorktree(candidate: { path: string; branch: string }): string {
  const basename = path.basename(candidate.path).trim();
  const branchSlug = stripDefaultLaneBranchPrefix(candidate.branch.trim());
  const slug = (branchSlug || basename).replace(/-[0-9a-f]{8}$/i, "");
  const name = slug.replace(/[-_]+/g, " ").trim();
  return name || basename || "Recovered lane";
}

function parseLaneIcon(value: string | null): LaneIcon {
  if (!value) return null;
  if (value === "star" || value === "flag" || value === "bolt" || value === "shield" || value === "tag") {
    return value;
  }
  return null;
}

function parseLaneEmoji(storedIcon: string | null): string | null {
  const legacyEmoji = legacyLaneIconEmoji(storedIcon);
  if (legacyEmoji) return legacyEmoji;
  if (!storedIcon) return null;
  try {
    return normalizeLaneEmoji(storedIcon);
  } catch {
    // A malformed value from a peer should not make lane lists unreadable.
    return null;
  }
}

function parseLaneTags(raw: string | null): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((entry): entry is string => typeof entry === "string")
      .map((entry) => entry.trim())
      .filter(Boolean)
      .slice(0, 24);
  } catch {
    return [];
  }
}

function parseSummaryRecord(raw: string | null): Record<string, unknown> | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

const LANE_LINEAR_ISSUE_LINK_ROLES: ReadonlySet<LaneLinearIssueLinkRole> = new Set([
  "primary",
  "worked",
  "referenced",
  "inferred",
]);

const LANE_LINEAR_ISSUE_LINK_SOURCES: ReadonlySet<LaneLinearIssueLinkSource> = new Set([
  "lane_create",
  "lane_link",
  "chat_attach",
  "linear_open_issue",
  "commit",
  "pr_body",
  "manual",
]);

function normalizeLaneLinearIssueLinkRole(value: string | null | undefined): LaneLinearIssueLinkRole {
  return LANE_LINEAR_ISSUE_LINK_ROLES.has(value as LaneLinearIssueLinkRole)
    ? (value as LaneLinearIssueLinkRole)
    : "referenced";
}

function normalizeLaneLinearIssueLinkSource(value: string | null | undefined): LaneLinearIssueLinkSource {
  return LANE_LINEAR_ISSUE_LINK_SOURCES.has(value as LaneLinearIssueLinkSource)
    ? (value as LaneLinearIssueLinkSource)
    : "manual";
}

function parseIssueLinkEvidence(raw: string | null | undefined): LaneLinearIssueLink["evidence"] {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    return {
      chatSessionId: typeof parsed.chatSessionId === "string" ? parsed.chatSessionId : null,
      commitSha: typeof parsed.commitSha === "string" ? parsed.commitSha : null,
      prId: typeof parsed.prId === "string" ? parsed.prId : null,
    };
  } catch {
    return null;
  }
}

function parseLaneLinearIssueLink(row: LaneLinearIssueLinkRow | null | undefined): LaneLinearIssueLink | null {
  if (!row) return null;
  const issue = parseLaneLinearIssueJson(row.issue_json);
  if (!issue) return null;
  return {
    id: row.id,
    laneId: row.lane_id,
    issue,
    role: normalizeLaneLinearIssueLinkRole(row.role),
    source: normalizeLaneLinearIssueLinkSource(row.source),
    includeInPr: row.include_in_pr === 1,
    closeOnMerge: row.close_on_merge === 1,
    evidence: parseIssueLinkEvidence(row.evidence_json),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function parseSessionLinearIssueLink(row: SessionLinearIssueLinkRow | null | undefined): SessionLinearIssueLink | null {
  if (!row) return null;
  const issue = parseLaneLinearIssueJson(row.issue_json);
  if (!issue) return null;
  return {
    id: row.id,
    sessionId: row.session_id,
    laneId: row.lane_id ?? null,
    issue,
    role: normalizeLaneLinearIssueLinkRole(row.role),
    source: normalizeLaneLinearIssueLinkSource(row.source),
    includeInPr: row.include_in_pr === 1,
    closeOnMerge: row.close_on_merge === 1,
    evidence: parseIssueLinkEvidence(row.evidence_json),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function parseSessionGitHubIssueLink(row: SessionGitHubIssueLinkRow | null | undefined): SessionGitHubIssueLink | null {
  if (!row) return null;
  const issue = parseLaneGitHubIssueJson(row.issue_json);
  if (!issue) return null;
  return {
    id: row.id,
    sessionId: row.session_id,
    laneId: row.lane_id ?? null,
    issue,
    role: normalizeLaneLinearIssueLinkRole(row.role),
    source: normalizeLaneLinearIssueLinkSource(row.source),
    includeInPr: row.include_in_pr === 1,
    closeOnMerge: row.close_on_merge === 1,
    evidence: parseIssueLinkEvidence(row.evidence_json),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function parseSessionJiraIssueLink(row: SessionJiraIssueLinkRow | null | undefined): SessionJiraIssueLink | null {
  if (!row) return null;
  const issue = parseLaneJiraIssueJson(row.issue_json);
  if (!issue) return null;
  return {
    id: row.id,
    sessionId: row.session_id,
    laneId: row.lane_id ?? null,
    issue,
    role: normalizeLaneLinearIssueLinkRole(row.role),
    source: normalizeLaneLinearIssueLinkSource(row.source),
    includeInPr: row.include_in_pr === 1,
    closeOnMerge: row.close_on_merge === 1,
    evidence: parseIssueLinkEvidence(row.evidence_json),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/** The lane-shaped view of a GitHub issue link; a lane's own link has no chat in its evidence. */
function laneGitHubIssueLinkFromSession(link: SessionGitHubIssueLink | null): LaneGitHubIssueLink | null {
  if (!link?.laneId) return null;
  const { sessionId: _sessionId, ...rest } = link;
  return { ...rest, laneId: link.laneId };
}

/** The lane-shaped view of a Jira issue link. */
function laneJiraIssueLinkFromSession(link: SessionJiraIssueLink | null): LaneJiraIssueLink | null {
  if (!link?.laneId) return null;
  const { sessionId: _sessionId, ...rest } = link;
  return { ...rest, laneId: link.laneId };
}

function makePrimaryLinearIssueLink(laneId: string, issue: LaneLinearIssue, timestamp: string): LaneLinearIssueLink {
  return {
    id: `primary:${laneId}:${issue.id}`,
    laneId,
    issue: cloneLaneLinearIssue(issue),
    role: "primary",
    source: "lane_link",
    includeInPr: true,
    closeOnMerge: false,
    evidence: null,
    createdAt: timestamp,
    updatedAt: timestamp,
  };
}

function mergePrimaryLinearIssueLink(
  laneId: string,
  primaryIssue: LaneLinearIssue | null,
  links: LaneLinearIssueLink[],
  timestamp: string,
): LaneLinearIssueLink[] {
  const cloned = links.map(cloneLaneLinearIssueLink);
  if (!primaryIssue) return cloned;
  const primaryIndex = cloned.findIndex((link) => link.issue.id === primaryIssue.id || link.issue.identifier === primaryIssue.identifier);
  if (primaryIndex >= 0) {
    cloned[primaryIndex] = {
      ...cloned[primaryIndex],
      issue: cloneLaneLinearIssue(primaryIssue),
      role: "primary",
      includeInPr: true,
    };
    return cloned;
  }
  return [makePrimaryLinearIssueLink(laneId, primaryIssue, timestamp), ...cloned];
}

/** A caller's creator as the row stores it: checked JSON, or null for unknown. */
function laneCreatorJson(value: unknown): string | null {
  const creator = normalizeLaneCreator(value);
  return creator ? JSON.stringify(creator) : null;
}

function toLaneSummary(args: {
  row: LaneRow;
  status: LaneStatus;
  worktreeAvailable?: boolean;
  activeBranchProfile?: LaneBranchProfile | null;
  linearIssue?: LaneLinearIssue | null;
  linearIssueLinks?: LaneLinearIssueLink[];
  githubIssueLinks?: LaneGitHubIssueLink[];
  jiraIssueLinks?: LaneJiraIssueLink[];
}): LaneSummary {
  const { row, status, activeBranchProfile, linearIssue } = args;
  const linearIssueLinks = mergePrimaryLinearIssueLink(row.id, linearIssue ?? null, args.linearIssueLinks ?? [], row.created_at);
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    laneType: row.lane_type,
    baseRef: row.base_ref,
    branchRef: row.branch_ref,
    worktreePath: row.worktree_path,
    ...(typeof args.worktreeAvailable === "boolean" ? { worktreeAvailable: args.worktreeAvailable } : {}),
    attachedRootPath: row.attached_root_path,
    isEditProtected: row.is_edit_protected === 1,
    status,
    branchDrift: detectLaneBranchDrift({
      expectedBranchRef: row.branch_ref,
      headBranchRef: status.headBranchRef,
      kind: status.branchDriftKind,
    }),
    color: row.color,
    emoji: parseLaneEmoji(row.icon),
    icon: parseLaneIcon(row.icon),
    tags: parseLaneTags(row.tags_json),
    folder: row.folder,
    createdAt: row.created_at,
    createdBy: parseLaneCreatorJson(row.created_by_json),
    archivedAt: row.archived_at,
    lastCommitAt: status.lastCommitAt ?? null,
    trackedFileCount: status.trackedFileCount ?? null,
    activeBranchProfile: activeBranchProfile ?? null,
    linearIssue: linearIssue ?? null,
    linearIssueLinks,
    githubIssueLinks: args.githubIssueLinks ?? [],
    jiraIssueLinks: args.jiraIssueLinks ?? [],
  };
}

async function detectBranchRef(worktreePath: string, fallback: string): Promise<string> {
  if (!(await isExpectedGitWorktreeRoot(worktreePath))) return fallback;
  const fsHead = await readHeadSymbolicRefViaFs(worktreePath);
  if (fsHead.status === "ok") {
    const value = branchNameFromHeadRef(fsHead.ref);
    if (value && value !== "HEAD") return value;
    return fallback;
  }
  if (fsHead.status === "detached") return fallback;
  const branchRes = await runGit(["rev-parse", "--symbolic-full-name", "HEAD"], { cwd: worktreePath, timeoutMs: 8_000 });
  if (branchRes.exitCode === 0) {
    const value = branchNameFromHeadRef(branchRes.stdout);
    if (value && value !== "HEAD") return value;
  }
  return fallback;
}

function countGitFiles(stdout: string): number {
  // `git ls-files -z` terminates every path with one NUL byte. Count the bytes
  // directly so a repository with a large index does not allocate an array of
  // every pathname. The line fallback keeps test doubles and older Git wrappers
  // useful if they return the default `git ls-files` shape.
  const bytes = Buffer.from(stdout, "utf8");
  let nulCount = 0;
  let lineCount = 0;
  let lineHasContent = false;
  for (const byte of bytes) {
    if (byte === 0) {
      nulCount += 1;
      continue;
    }
    if (byte === 10) {
      if (lineHasContent) lineCount += 1;
      lineHasContent = false;
      continue;
    }
    if (byte !== 13) lineHasContent = true;
  }
  if (nulCount > 0) return nulCount;
  return lineCount + (lineHasContent ? 1 : 0);
}

/**
 * Drops expired entries, then the oldest survivors down to the cap.
 *
 * `Map` preserves insertion order, so the first keys are the least recently
 * written — good enough for a cache whose entries are immutable once written.
 */
function pruneTrackedFileCountCache(cache: TrackedFileCountCache): void {
  const overflow = cache.entries.size - (TRACKED_FILE_COUNT_CACHE_MAX_ENTRIES - 1);
  if (overflow <= 0) return;
  let dropped = 0;
  for (const key of [...cache.entries.keys()]) {
    if (dropped >= overflow) break;
    cache.entries.delete(key);
    dropped += 1;
  }
}

async function resolveTrackedFileCount(
  worktreePath: string,
  headOid: string,
  cache: TrackedFileCountCache,
): Promise<number | null> {
  if (!headOid) return null;

  let indexPath = path.join(worktreePath, ".git", "index");
  try {
    // A linked worktree's .git is a pointer to its private gitdir.
    if (fs.statSync(path.join(worktreePath, ".git")).isFile()) {
      const gitdirLine = fs.readFileSync(path.join(worktreePath, ".git"), "utf8").trim();
      const match = /^gitdir:\s*(.+)$/i.exec(gitdirLine);
      if (!match) throw new Error("Invalid worktree gitdir pointer");
      indexPath = path.resolve(worktreePath, match[1], "index");
    }
    const indexStat = fs.statSync(indexPath, { bigint: true });
    const fingerprint = `${worktreePath}\0${headOid}\0${indexStat.size}\0${indexStat.mtimeNs}\0${indexStat.ctimeNs}`;
    const cached = cache.entries.get(fingerprint);
    if (cached) return cached.count;
    const inFlight = cache.inFlight.get(fingerprint);
    if (inFlight) return await inFlight;

    const request = (async (): Promise<number | null> => {
      let count: number | null = null;
      let cacheable = true;
      try {
        const trackedFilesRes = await runGit(["ls-files", "-z"], { cwd: worktreePath, timeoutMs: 8_000 });
        // A truncated listing is a wrong total, not a smaller one.
        if (trackedFilesRes.stdoutTruncated) cacheable = false;
        else if (trackedFilesRes.exitCode === 0) count = countGitFiles(trackedFilesRes.stdout);
      } catch {
        // A missing tracked-file total must not hide the status we already read.
      }
      if (cacheable) {
        pruneTrackedFileCountCache(cache);
        cache.entries.set(fingerprint, { count });
      }
      return count;
    })();
    cache.inFlight.set(fingerprint, request);
    try {
      return await request;
    } finally {
      if (cache.inFlight.get(fingerprint) === request) cache.inFlight.delete(fingerprint);
    }
  } catch {
    // An unavailable index fingerprint is not safe to cache. Still return a
    // fresh answer so the summary remains useful for unusual/bare worktrees.
    try {
      const result = await runGit(["ls-files", "-z"], { cwd: worktreePath, timeoutMs: 8_000 });
      return result.stdoutTruncated || result.exitCode !== 0 ? null : countGitFiles(result.stdout);
    } catch {
      return null;
    }
  }
}

/**
 * `refs/remotes/origin/<base>` for a short branch name, or null when the base is
 * already qualified (a remote or full ref) or is a commit id.
 */
function remoteTrackingBaseRef(baseRef: string): string | null {
  const base = baseRef.trim();
  if (!base || base.startsWith("refs/") || base.startsWith("origin/")) return null;
  // Only a full commit id (SHA-1 40, SHA-256 64) is a commit id. An
  // abbreviated one is not a valid ref anyway, and a hex-looking branch name
  // (e.g. "deadbeef") is a branch, so it still deserves the remote retry.
  if (/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i.test(base)) return null;
  return `refs/remotes/origin/${base}`;
}

/**
 * The commit a lane's ahead/behind should count against. A local base that only
 * trails its remote (nobody pulled it, often because the primary checkout sits
 * on another branch) would report every commit merged since as this lane's
 * own; the remote-tracking ref is the truth then. A local base with commits of
 * its own stays, so unpushed work there still counts. The extra count is keyed
 * by the two commits, so it runs once per new base commit, not per refresh.
 */
async function resolveCompareBase(
  worktreePath: string,
  baseRef: string,
  baseOid: string,
): Promise<{ oid: string; label: string }> {
  const local = { oid: baseOid, label: baseRef.trim() };
  const remote = remoteTrackingBaseRef(baseRef);
  const remoteOid = remote ? await resolveCommitOid(worktreePath, remote) : null;
  if (!remoteOid || remoteOid === baseOid) return local;
  const rangeKey = `${baseOid}...${remoteOid}`;
  let counts = laneAheadBehindByRange.get(rangeKey) ?? null;
  if (counts === null) {
    // A failed count keeps the local base: the numbers ADE showed before this check existed.
    const res = await runGit(["rev-list", "--left-right", "--count", rangeKey], { cwd: worktreePath, timeoutMs: 8_000 }).catch(() => null);
    if (res?.exitCode !== 0) return local;
    counts = res.stdout;
    rememberAheadBehind(rangeKey, counts);
  }
  const [localOnly, remoteOnly] = counts.trim().split(/\s+/).map(Number);
  return localOnly === 0 && (remoteOnly ?? 0) > 0 ? { oid: remoteOid, label: `origin/${baseRef.trim()}` } : local;
}

/**
 * Rename evidence only ever accumulates, and a lane can sit drifted for a long
 * time while the lane list keeps refreshing, so the reflog verdict is memoized
 * per (worktree, recorded branch, head branch). The recorded ref's existence is
 * deliberately NOT memoized: a deleted branch can be created again, and that
 * turns the drift back into a plain switch the lane can undo.
 */
const laneBranchDriftKindCache = new Map<string, Exclude<LaneBranchDriftKind, "switched">>();
const LANE_BRANCH_DRIFT_KIND_CACHE_LIMIT = 256;

async function readReflogSubjects(worktreePath: string, ref: string): Promise<string[]> {
  const res = await runGit(["reflog", "show", "--format=%gs", "-n", "50", ref], {
    cwd: worktreePath,
    timeoutMs: 5_000,
  }).catch(() => null);
  if (!res || res.exitCode !== 0) return [];
  // Reflogs are written LF-terminated even on Windows, but a stray CR must not
  // be able to hide the one subject this reads them for.
  return res.stdout.split("\n").map((line) => line.replace(/\r$/, "")).filter((line) => line.length > 0);
}

/**
 * Classify an existing branch drift. One probe while the recorded branch still
 * exists (the common `switched` case); the two reflog reads happen only once it
 * is gone, which is the rare case. A healthy lane pays nothing: callers only
 * ask while `headBranchRef` differs from the recorded branch.
 */
async function classifyLaneBranchDriftKind(args: {
  worktreePath: string;
  expectedBranchRef: string;
  headBranchRef: string;
}): Promise<LaneBranchDriftKind> {
  const exists = await runGit(["show-ref", "--verify", "--quiet", `refs/heads/${args.expectedBranchRef}`], {
    cwd: args.worktreePath,
    timeoutMs: 5_000,
  }).catch(() => null);
  if (exists?.exitCode === 0) return "switched";
  // `show-ref --verify` answers 1 for "no such ref" and anything else (a
  // timeout, a lock, a broken repo) is not evidence the branch is gone. Keep
  // the historical `switched` reading then — it offers switch-back, which
  // fails loudly rather than silently, and nothing is memoized from it.
  if (!exists || exists.exitCode !== 1) return "switched";
  const cacheKey = `${args.worktreePath}\u0000${args.expectedBranchRef}\u0000${args.headBranchRef}`;
  const cached = laneBranchDriftKindCache.get(cacheKey);
  if (cached) return cached;
  const reflogSubjects = [
    ...(await readReflogSubjects(args.worktreePath, "HEAD")),
    ...(await readReflogSubjects(args.worktreePath, `refs/heads/${args.headBranchRef}`)),
  ];
  const kind = classifyMissingLaneBranchDriftKind({
    expectedBranchRef: args.expectedBranchRef,
    headBranchRef: args.headBranchRef,
    reflogSubjects,
  });
  if (laneBranchDriftKindCache.size >= LANE_BRANCH_DRIFT_KIND_CACHE_LIMIT) {
    const oldestKey = laneBranchDriftKindCache.keys().next().value;
    if (oldestKey != null) laneBranchDriftKindCache.delete(oldestKey);
  }
  laneBranchDriftKindCache.set(cacheKey, kind);
  return kind;
}

/**
 * Detected drift plus its classification, shaped the same way
 * `detectLaneBranchDrift` shapes it: `switched` stays implicit.
 */
async function classifyDetectedLaneBranchDrift(
  worktreePath: string,
  drift: LaneBranchDrift,
): Promise<LaneBranchDrift> {
  const kind = await classifyLaneBranchDriftKind({
    worktreePath,
    expectedBranchRef: drift.expectedBranchRef,
    headBranchRef: drift.headBranchRef,
  });
  return kind === "switched" ? drift : { ...drift, kind };
}

/**
 * What a lane status refresh learned that cannot change for the same input.
 * A phone reconnect asks for every lane's status with `lanes.refreshSnapshots`
 * even when its answer turns out unchanged, and each lane spent five git
 * processes on it (status, the HEAD commit's date, ahead/behind, the worktree
 * root, the conflict check); for 20 lanes about 56 processes and 155 ms a call.
 * The working tree itself is always read again: only answers keyed by a commit,
 * a pair of commits, or a file's identity are kept.
 */
const laneHeadMetaByWorktree = new Map<string, { oid: string; date: string }>();
const LANE_AHEAD_BEHIND_CACHE_MAX = 2_000;
const laneAheadBehindByRange = new Map<string, string>();

function rememberAheadBehind(rangeKey: string, stdout: string): void {
  laneAheadBehindByRange.delete(rangeKey);
  laneAheadBehindByRange.set(rangeKey, stdout);
  if (laneAheadBehindByRange.size > LANE_AHEAD_BEHIND_CACHE_MAX) {
    const oldest = laneAheadBehindByRange.keys().next().value;
    if (oldest !== undefined) laneAheadBehindByRange.delete(oldest);
  }
}

/**
 * The commit a ref names, shared by every lane of the repository for the git
 * read cache's short window (refs are repository-wide), or null when it does
 * not resolve and the caller should keep its own fallbacks.
 */
async function resolveCommitOid(worktreePath: string, ref: string): Promise<string | null> {
  const name = ref.trim();
  if (!name || name.startsWith("-")) return null;
  try {
    const res = await runGitRepoCached(
      ["rev-parse", "--verify", "--quiet", `${name}^{commit}`],
      { cwd: worktreePath, timeoutMs: 8_000 },
      { key: `lane-commit:${name}`, cacheClass: "volatile" },
    );
    const oid = res.exitCode === 0 ? res.stdout.trim() : "";
    return /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(oid) ? oid : null;
  } catch {
    return null;
  }
}

/**
 * `isExpectedGitWorktreeRoot` for the read path, answered again only when the
 * folder or its `.git` entry is a different file than last time. Which
 * repository owns a folder is decided by that `.git` entry, so a removed and
 * re-created worktree, or a rewritten `.git` file, asks git again. Mutations
 * keep calling the uncached check.
 */
async function isExpectedGitWorktreeRootCached(worktreePath: string): Promise<boolean> {
  return await gitWorktreeRootCached(worktreePath, () => isExpectedGitWorktreeRoot(worktreePath));
}

async function computeLaneStatus(
  worktreePath: string,
  baseRef: string,
  branchRef: string,
  options: { worktreeRootVerified?: boolean; trackedFileCountCache: TrackedFileCountCache },
): Promise<LaneStatus> {
  // Callers that just proved the worktree root pass `worktreeRootVerified` so
  // the same `rev-parse --show-toplevel` is not spawned twice per lane. Every
  // other caller keeps the guard.
  if (options.worktreeRootVerified !== true && !(await isExpectedGitWorktreeRootCached(worktreePath))) {
    return cloneLaneStatus(DEFAULT_LANE_STATUS);
  }

  // `--porcelain=v2 --branch` carries the live HEAD branch in its header, so
  // branch-drift detection rides along on the dirty check with no extra spawn.
  const optionalGit = async (args: string[], timeoutMs: number) => {
    try {
      return await runGit(args, { cwd: worktreePath, timeoutMs });
    } catch {
      // Older callers and test doubles may not implement these metadata reads.
      // A missing age/file total must not hide the status we already measured.
      return null;
    }
  };
  // One spawn for both metadata reads: `%H` identifies HEAD, `%T` is its tree,
  // and `%cI` its commit date, split by NULs. A commit's date never changes, so
  // once this worktree has an answer the status (whose `# branch.oid` names
  // HEAD) decides whether HEAD moved, and the read runs only then. The first
  // read of a worktree still runs both at once.
  // Taken before the status starts: the HEAD it names then answers the
  // conflict and rebase checks' `rev-parse HEAD` for this worktree.
  const observation = await beginGitRepoObservation(worktreePath).catch(() => null);
  const statusPromise = runGit(
    ["status", "--porcelain=v2", "--branch", "--untracked-files=normal", "-z"],
    { cwd: worktreePath, timeoutMs: 8_000 },
  );
  const readHeadMeta = async (): Promise<{ oid: string; date: string } | null> => {
    const res = await optionalGit(["log", "-1", "--format=%H%x00%T%x00%cI"], 8_000);
    if (res?.exitCode !== 0) return null;
    const fields = res.stdout.split("\0");
    return { oid: fields[0]?.trim() ?? "", date: fields[2]?.trim() ?? "" };
  };
  const previousHeadMeta = laneHeadMetaByWorktree.get(worktreePath) ?? null;
  const headMetaPromise = previousHeadMeta ? null : readHeadMeta();
  const dirtyRes = await statusPromise;
  const parsedStatus = dirtyRes?.exitCode === 0
    ? parseWorktreeStatusPorcelainV2(dirtyRes.stdout)
    : {
        dirty: false,
        changedFileCount: 0,
        staged: 0,
        unstaged: 0,
        untracked: 0,
        headBranchRef: null,
        upstreamBehind: null,
        headOid: null,
      };
  if (observation && parsedStatus.headOid) {
    rememberGitRepoResult(observation, `rev-parse:${worktreePath}:HEAD`, {
      exitCode: 0,
      stdout: `${parsedStatus.headOid}\n`,
      stderr: "",
    });
  }
  const headMeta = headMetaPromise
    ? await headMetaPromise
    : parsedStatus.headOid && previousHeadMeta?.oid === parsedStatus.headOid
      ? previousHeadMeta
      : await readHeadMeta();
  if (headMeta?.oid) laneHeadMetaByWorktree.set(worktreePath, headMeta);
  else laneHeadMetaByWorktree.delete(worktreePath);
  const headOid = headMeta?.oid ?? "";
  const lastCommitIso = headMeta?.date ?? "";
  const dirty = parsedStatus.dirty;
  const headBranchRef = parsedStatus.headBranchRef;
  // Renamed vs. missing only matters while the worktree is off its recorded
  // branch, and the classification is what decides whether `switch-back` is a
  // live option, so it rides along with the drift the status already detects.
  const branchDriftKind = detectLaneBranchDrift({ expectedBranchRef: branchRef, headBranchRef })
    ? await classifyLaneBranchDriftKind({
        worktreePath,
        expectedBranchRef: normalizeBranchName(branchRef).trim(),
        headBranchRef: normalizeBranchName(headBranchRef ?? "").trim(),
      })
    : null;
  const lastCommitAt = lastCommitIso || null;
  const trackedFileCountPromise = resolveTrackedFileCount(worktreePath, headOid, options.trackedFileCountCache);

  const countAgainst = (base: string, branch = branchRef) =>
    runGit(["rev-list", "--left-right", "--count", `${base}...${branch}`], {
      cwd: worktreePath,
      timeoutMs: 8_000
    });
  // Ahead/behind depends only on the two commits. With HEAD on the lane's own
  // branch, the status already named the branch's commit, and the base's
  // resolves once per refresh for every lane on it, so a count already taken
  // for the same pair is reused instead of walking history again.
  const branchOid = parsedStatus.headOid
    && headBranchRef
    && normalizeBranchName(branchRef).trim() === headBranchRef
    ? parsedStatus.headOid
    : null;
  const localBaseOid = branchOid ? await resolveCommitOid(worktreePath, baseRef) : null;
  // A lane on the base branch itself is measured by `remoteBehind`.
  const compareBase = localBaseOid && normalizeBranchName(branchRef).trim() !== normalizeBranchName(baseRef).trim()
    ? await resolveCompareBase(worktreePath, baseRef, localBaseOid)
    : null;
  const baseOid = compareBase?.oid ?? localBaseOid;
  const rangeKey = baseOid && branchOid ? `${baseOid}...${branchOid}` : null;
  const knownCounts = rangeKey ? laneAheadBehindByRange.get(rangeKey) ?? null : null;
  let countsRes = knownCounts
    ? { exitCode: 0, stdout: knownCounts, stderr: "" }
    : rangeKey
      ? await countAgainst(baseOid!, branchOid!)
      : await countAgainst(baseRef);
  if (rangeKey && !knownCounts && countsRes.exitCode === 0) rememberAheadBehind(rangeKey, countsRes.stdout);
  // A base that exists only as a remote-tracking branch (a clone that never
  // checked out `main`) does not resolve by its short name: git's lookup skips
  // `refs/remotes/origin/<name>`. Counting against nothing reported 0/0, which
  // reads as "even with main". Retry once against the remote-tracking ref; the
  // extra spawn happens only on that failure.
  const remoteBase = countsRes.exitCode === 0 ? null : remoteTrackingBaseRef(baseRef);
  if (remoteBase) countsRes = await countAgainst(remoteBase);
  const comparedTo = compareBase?.label ?? (remoteBase && countsRes.exitCode === 0 ? `origin/${baseRef.trim()}` : null);
  let behind = 0;
  let ahead = 0;
  if (countsRes.exitCode === 0) {
    const parts = countsRes.stdout.trim().split(/\s+/).filter(Boolean);
    const left = Number(parts[0] ?? 0);
    const right = Number(parts[1] ?? 0);
    behind = Number.isFinite(left) ? left : 0;
    ahead = Number.isFinite(right) ? right : 0;
  }

  const trackedFileCount = await trackedFileCountPromise;

  // How far behind the remote tracking branch we are. The status above
  // already counted it (`# branch.ab`), so only a failed status asks git again.
  let remoteBehind = -1; // -1 = no upstream configured
  const upstreamRes = dirtyRes?.exitCode === 0
    ? null
    : await runGit(["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{upstream}"], {
      cwd: worktreePath,
      timeoutMs: 5_000
    });
  if (!upstreamRes) {
    remoteBehind = parsedStatus.upstreamBehind ?? -1;
  } else if (upstreamRes.exitCode === 0 && upstreamRes.stdout.trim()) {
    const behindRes = await runGit(["rev-list", "HEAD..@{upstream}", "--count"], {
      cwd: worktreePath,
      timeoutMs: 5_000
    });
    if (behindRes.exitCode === 0) {
      const count = parseInt(behindRes.stdout.trim(), 10);
      remoteBehind = Number.isFinite(count) ? count : 0;
    }
  }

  // Detect stuck rebase state
  let rebaseInProgress = false;
  try {
    // Pure-fs resolution avoids spawning git on standard repos and linked worktrees.
    let gitDir = await resolveGitDirViaFs(worktreePath);
    if (!gitDir) {
      // A worktree's git dir never moves, so one answer serves every refresh.
      const gitDirRes = await runGitRepoCached(
        ["rev-parse", "--path-format=absolute", "--git-dir"],
        { cwd: worktreePath, timeoutMs: 5_000 },
        { key: `git-dir:${worktreePath}`, cacheClass: "stable" },
      );
      if (gitDirRes.exitCode === 0) {
        gitDir = gitDirRes.stdout.trim() || null;
      }
    }
    if (gitDir) {
      const kind = detectConflictKind(gitDir);
      rebaseInProgress = kind === "rebase";
    }
  } catch {
    // ignore
  }

  return {
    dirty,
    ahead,
    behind,
    ...(comparedTo ? { comparedTo } : {}),
    remoteBehind,
    changedFileCount: parsedStatus.changedFileCount,
    staged: parsedStatus.staged,
    unstaged: parsedStatus.unstaged,
    untracked: parsedStatus.untracked,
    lastCommitAt,
    trackedFileCount,
    rebaseInProgress,
    headBranchRef,
    branchDriftKind,
  };
}

async function resolveBranchRebaseTarget(args: {
  projectRoot: string;
  branchRef: string;
  preferRemote: boolean;
}): Promise<{ headSha: string; label: string; branchName: string }> {
  const branchName = normalizeBranchName(args.branchRef).trim();
  if (!branchName) throw new Error("Base branch is empty.");
  if (args.preferRemote) {
    await fetchRemoteTrackingBranch({
      projectRoot: args.projectRoot,
      targetBranch: branchName,
    }).catch(() => {});
  }

  const candidateRefs = args.preferRemote
    ? [`origin/${branchName}`, branchName]
    : [branchName, `origin/${branchName}`];

  for (const ref of candidateRefs) {
    const res = await runGit(
      ["rev-parse", "--verify", ref],
      { cwd: args.projectRoot, timeoutMs: 5_000 },
    );
    const sha = res.exitCode === 0 ? res.stdout.trim() : "";
    if (sha) {
      return { headSha: sha, label: ref, branchName };
    }
  }

  throw new Error(`Unable to resolve base branch "${branchName}".`);
}

function describeBranchRebaseTarget(branchName: string, label: string): string {
  return label === branchName ? branchName : `${branchName} (${label})`;
}

function localBranchNameFromRemoteRef(ref: string): string {
  const normalized = ref.trim();
  const slashIndex = normalized.indexOf("/");
  return slashIndex >= 0 ? normalized.slice(slashIndex + 1) : normalized;
}

async function resolveImportBranchTarget(args: {
  projectRoot: string;
  rawRef: string;
}): Promise<{ localBranchName: string; remoteRef: string }> {
  const rawRef = args.rawRef.trim();

  // Refresh cached remote refs, but still allow import when the fetch fails and refs are already present locally.
  await runGitWithGithubAuthFallback(["fetch", "--prune", "--all"], {
    cwd: args.projectRoot,
    timeoutMs: GIT_REMOTE_FETCH_TIMEOUT_MS,
  }).catch(() => {});

  const directCandidates = new Set<string>();
  if (rawRef.includes("/")) directCandidates.add(rawRef);
  directCandidates.add(`origin/${rawRef}`);

  for (const remoteRef of directCandidates) {
    const remoteExists = await runGit(["show-ref", "--verify", "--quiet", `refs/remotes/${remoteRef}`], {
      cwd: args.projectRoot,
      timeoutMs: 8_000,
    }).then((result) => result.exitCode === 0);
    if (remoteExists) {
      return {
        localBranchName: localBranchNameFromRemoteRef(remoteRef),
        remoteRef,
      };
    }
  }

  const remoteRefsRes = await runGit(["for-each-ref", "--format=%(refname:short)", "refs/remotes"], {
    cwd: args.projectRoot,
    timeoutMs: 15_000,
  });
  if (remoteRefsRes.exitCode === 0) {
    const suffix = `/${rawRef}`;
    const matches = remoteRefsRes.stdout
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
      .filter((ref) => !ref.endsWith("/HEAD"))
      .filter((ref) => ref.endsWith(suffix));
    if (matches.length === 1) {
      return {
        localBranchName: localBranchNameFromRemoteRef(matches[0]!),
        remoteRef: matches[0]!,
      };
    }
    if (matches.length > 1) {
      throw new AdeExpectedError(
        `Branch '${rawRef}' exists on multiple remotes. Import it using an explicit remote ref like '${matches[0]}'.`,
        "user",
      );
    }
  }

  const notFound = `Branch '${rawRef}' not found locally or on any remote`;
  // Only a listing that ran and found nothing means the branch is missing; a
  // failed `git for-each-ref` is ADE's problem and stays reportable.
  if (remoteRefsRes.exitCode !== 0) throw new Error(notFound);
  throw new AdeExpectedError(notFound, "user");
}

const LANE_DELETE_PROGRESS_HISTORY_TTL_MS = 60_000;
/** How long a Windows lane delete waits for its stopped processes to let go of the folder. */
const LANE_DELETE_FOLDER_RELEASE_WAIT_MS = 15_000;
const STORAGE_LIFECYCLE_LOCK_LEASE_MS = 15 * 60_000;
const STORAGE_LIFECYCLE_LOCK_HEARTBEAT_MS = 60_000;

function branchNameForDelete(branchRef: string, remoteName = "origin"): string {
  const trimmed = branchRef.trim().replace(/^refs\/heads\//, "");
  if (!trimmed) return "";
  if (trimmed.startsWith("refs/remotes/")) {
    const rest = trimmed.slice("refs/remotes/".length);
    const remotePrefix = `${remoteName.trim() || "origin"}/`;
    return rest.startsWith(remotePrefix) ? rest.slice(remotePrefix.length) : rest;
  }
  const remotePrefix = `${remoteName.trim() || "origin"}/`;
  return trimmed.startsWith(remotePrefix) ? trimmed.slice(remotePrefix.length) : trimmed;
}

function cloneLaneDeleteProgress(progress: LaneDeleteProgress): LaneDeleteProgress {
  return {
    ...progress,
    steps: progress.steps.map((step) => ({ ...step })),
    leftoverWorktree: progress.leftoverWorktree ? { ...progress.leftoverWorktree } : progress.leftoverWorktree,
  };
}

function isTerminalLaneDeleteProgress(progress: LaneDeleteProgress): boolean {
  return progress.overallStatus !== "running";
}

/** What the host that runs a lane delete adds to it. */
export type LaneDeleteRuntimeOptions = {
  teardownEnv?: () => Promise<void>;
  /** Runs once the lane is deleted, also when the caller stopped waiting (`background`). */
  onDeleted?: () => void;
};

/** When a remote branch delete that failed after the local delete tries again. */
const REMOTE_BRANCH_DELETE_RETRY_DELAYS_MS = [60_000, 5 * 60_000] as const;

/**
 * Tries a deleted lane's remote branch delete again later, a few times. The
 * lane is already gone here, so a GitHub outage leaves only a warning.
 */
function retryRemoteBranchDeleteInBackground(args: {
  laneId: string;
  branch: string;
  attempt: () => Promise<{ detail: string }>;
  logger: Logger;
  retryIndex?: number;
}): void {
  const retryIndex = args.retryIndex ?? 0;
  const delayMs = REMOTE_BRANCH_DELETE_RETRY_DELAYS_MS[retryIndex];
  if (delayMs == null) {
    args.logger.warn("lane.delete.remote_branch_retry_gave_up", { laneId: args.laneId, branch: args.branch });
    return;
  }
  const timer = setTimeout(() => {
    // A closed project can make `attempt` throw before it returns a promise;
    // the retry then fails cleanly instead of escaping the timer.
    void Promise.resolve()
      .then(() => args.attempt())
      .then(
        (result) => {
          args.logger.info("lane.delete.remote_branch_retry_done", { laneId: args.laneId, branch: args.branch, detail: result.detail });
        },
        (error: unknown) => {
          args.logger.warn("lane.delete.remote_branch_retry_failed", {
            laneId: args.laneId,
            branch: args.branch,
            retry: retryIndex + 1,
            error: error instanceof Error ? error.message : String(error),
          });
          // A refusal (the remote moved on, or is gone) is final.
          if (!(error instanceof AdeExpectedError) && !/stale info|rejected/i.test(error instanceof Error ? error.message : "")) {
            retryRemoteBranchDeleteInBackground({ ...args, retryIndex: retryIndex + 1 });
          }
        },
      );
  }, delayMs);
  timer.unref?.();
}

/**
 * Caller-side knobs for `laneService.create` that are not part of the public
 * lane-create contract (RPC and IPC callers never pass them). The brain's
 * chat-launch service uses them to reserve the lane id up front, stream
 * checkout progress, and cancel an in-flight checkout.
 */
export type LaneCreateRuntimeOptions = {
  /** Reserve this id for the new lane (a UUID). Must not belong to an existing lane. */
  laneId?: string | null;
  onCheckoutProgress?: (progress: GitCheckoutProgress) => void;
  signal?: AbortSignal;
  /** The caller already fetched the start branch (the chat launch's fetch stage). */
  skipStartFetch?: boolean;
  /**
   * Made by an automation run, or as the copy of a moved chat's lane. Its
   * `lane-created` event says so, and `lane.created` rules do not run for it:
   * a rule that makes a lane would otherwise feed on its own lanes, and a
   * moved lane is not a new one.
   */
  origin?: LaneCreatedOrigin;
};

export type LaneDeleteTeardownDeps = {
  agentChatService?: {
    countActiveForLane: (laneId: string) => number;
    listArchivedWorkingChats?: (laneId: string) => TerminalSessionSummary[];
    /** Writes the lane's live chats to their record files (each one's own agent session) before a stop. */
    persistChatRecordsForLane?: (laneId: string) => number;
    /** `deleting`: the lane is going, so each closed chat writes nothing after its close. */
    disposeForLane: (laneId: string, options?: { deleting?: boolean }) => Promise<number>;
    /**
     * The delete ended (done, failed or stopped): drops the closed chats
     * `disposeForLane` kept tombstoned, so a kept lane's chats reopen from disk.
     */
    releaseDeletingChats?: (laneId: string) => number;
    /** The lane's chats' work on other machines is removed there (not awaited). */
    releaseRemoteWorkForLane?: (laneId: string, ended: "archived" | "deleted") => void;
  };
  ptyService?: {
    countActiveForLane: (laneId: string) => number;
    disposeForLane: (laneId: string) => number;
    listAdditionalLiveSessionsForLane?: (laneId: string) => TerminalSessionSummary[];
  };
  fileWatcherService?: {
    countActiveForWorkspace: (workspaceId: string) => number;
    stopAllForWorkspace: (workspaceId: string) => number;
  };
  /**
   * The lane's Mac Desktop display. Called unconditionally: the service answers
   * on every platform and destroys nothing off macOS, so the teardown step does
   * not have to know which host it is running on.
   */
  macDesktopService?: {
    destroyForLane: (laneId: string) => Promise<{ destroyed: boolean }>;
  };
  /**
   * The lane's App Control session: quits the app ADE launched for the lane and
   * detaches an attached one. Best-effort, like the Mac Desktop step.
   */
  appControlService?: {
    stopForLane: (laneId: string) => Promise<unknown>;
  };
  /**
   * The lane's Apple device session in this process: its recording, stream and
   * chat claim. The device itself is deleted (or, if attached, released) on
   * disk by `releaseLaneAppleDevice`, which needs no service.
   */
  iosSimulatorService?: {
    stopForLane: (laneId: string) => Promise<void>;
  };
  /**
   * The lane's Android stream and the emulator ADE started for it. The AVD
   * itself is deleted (or, if attached, released) on disk by
   * `releaseAndroidSideOfLane`, which needs no service.
   */
  androidEmulatorService?: {
    stopForLane: (laneId: string) => Promise<void>;
  };
  /**
   * The lane's chat, CLI and shell rows. Archive stamps them with the lane's
   * `archived_at` after the live work is stopped; restore clears exactly that
   * stamp, so a session the user archived on its own stays archived.
   */
  sessionService?: {
    archiveSessionsForLane: (laneId: string, laneArchivedAt: string) => string[];
    unarchiveSessionsForLane: (laneId: string, laneArchivedAt: string) => string[];
  };
};

export function createLaneService({
  db,
  projectRoot,
  primaryWorktreePath = projectRoot,
  projectId,
  defaultBaseRef,
  worktreesDir,
  operationService,
  onHeadChanged,
  onRebaseEvent,
  onDeleteEvent,
  onLifecycleEvent,
  onLinearIssueLinked,
  onLinearIssueSessionLinked,
  teardownDeps,
  noRepository = false,
  logger: injectedLogger
}: {
  db: AdeDb;
  projectRoot: string;
  /**
   * Filesystem boundary for the synthetic primary lane. Ordinary projects use
   * `projectRoot`; machine-owned personal chats keep runtime state and agent
   * scratch space in separate directories.
   */
  primaryWorktreePath?: string;
  projectId: string;
  defaultBaseRef: string;
  worktreesDir: string;
  operationService?: ReturnType<typeof createOperationService>;
  onHeadChanged?: (args: { laneId: string; reason: string; preHeadSha: string | null; postHeadSha: string | null }) => void;
  onRebaseEvent?: (event: RebaseRunEventPayload) => void;
  onDeleteEvent?: (event: LaneDeleteEvent) => void;
  onLifecycleEvent?: (event: LaneLifecycleEvent) => void;
  onLinearIssueLinked?: (args: { lane: LaneSummary; issue: LaneLinearIssue; linkedAt: string }) => void | Promise<void>;
  onLinearIssueSessionLinked?: (args: {
    laneId: string;
    sessionId: string;
    sessionTitle: string | null;
    issue: LaneLinearIssue;
    linkedAt: string;
  }) => void | Promise<void>;
  teardownDeps?: LaneDeleteTeardownDeps;
  /**
   * The root is no git repository and never holds a worktree (the DAEX Scouts
   * bots scope): the lane list skips the worktree reconcile, which would run
   * git there and fail on every list.
   */
  noRepository?: boolean;
  logger?: Logger;
}) {
  const logger: Logger = injectedLogger ?? {
    debug: () => {},
    info: () => {},
    warn: (event, meta) => console.warn(event, meta ?? ""),
    error: (event, meta) => console.error(event, meta ?? ""),
  };

  // Late-bound hook fired after a worktree lane is successfully created. Used by
  // the PR service to auto-map an existing open PR on the lane's branch. Set via
  // `setOnWorktreeLaneCreated` because the PR service is constructed after the
  // lane service. Best-effort: failures are swallowed, never blocking creation.
  let onWorktreeLaneCreated: ((lane: LaneSummary) => void | Promise<void>) | null = null;

  // Late-bound: the host wires the project's new-lane settings store (and the
  // template check that needs the template service) after construction.
  // Without a store, new lanes use the built-in defaults.
  let newLaneSettings: NewLaneSettingsStore | null = null;
  let validateNewLaneTemplateId: ((templateId: string) => void) | null = null;
  const getNewLaneDefaultsForCreate = (): NewLaneDefaults => {
    try {
      return newLaneSettings?.getDefaultsHere() ?? DEFAULT_NEW_LANE_DEFAULTS;
    } catch (error) {
      logger.warn("lanes.new_lane_defaults_read_failed", {
        error: error instanceof Error ? error.message : String(error),
      });
      return DEFAULT_NEW_LANE_DEFAULTS;
    }
  };

  // Late-bound hook that tears down a lane's environment (Docker Compose stack)
  // when the lane is archived. Set via `setOnLaneArchivedEnvTeardown` because
  // `laneEnvironmentService` is constructed after the lane service. Lives here
  // rather than at each caller because archive is reached from the IPC handler,
  // the action-domain registry, the sync command service, the PR service, and
  // storage auto-archive — one list, not six. Best-effort: a failed `compose
  // down` warns and never fails the archive.
  let onLaneArchivedEnvTeardown: ((laneId: string) => Promise<void>) | null = null;

  // Late-bound: a deleted lane restored as a new lane takes back the chats its
  // delete put in Recently deleted. Set via `setOnDeletedLaneRestored` because
  // the chat service is constructed after the lane service. Null where no chat
  // service runs; the restore then leaves the chats in Recently deleted.
  let onDeletedLaneRestored: ((args: RestoredLaneChatsArgs) => Promise<RestoredLaneChats>) | null = null;

  const resolveSessionTitle = (sessionId: string): string | null => {
    const id = sessionId.trim();
    if (!id) return null;
    try {
      const chat = db.get<{ title: string | null }>(
        "select title from claude_sessions where session_id = ? limit 1",
        [id],
      );
      if (chat?.title?.trim()) return chat.title.trim();
    } catch {
      // Fall through to terminal session lookup.
    }
    try {
      const terminal = db.get<{ title: string | null }>(
        "select title from terminal_sessions where id = ? limit 1",
        [id],
      );
      if (terminal?.title?.trim()) return terminal.title.trim();
    } catch {
      // No title is fine; card builders fall back to the session id.
    }
    return null;
  };

  const notifyLinearIssueLinked = (lane: LaneSummary, issue: LaneLinearIssue): void => {
    if (!onLinearIssueLinked) return;
    const logFailure = (error: unknown): void => {
      logger.warn("laneService.linear_issue_link_notify_failed", {
        laneId: lane.id,
        issueId: issue.id,
        error: error instanceof Error ? error.message : String(error),
      });
    };
    try {
      const result = onLinearIssueLinked({ lane, issue, linkedAt: lane.createdAt });
      if (result && typeof (result as Promise<void>).catch === "function") {
        void (result as Promise<void>).catch(logFailure);
      }
    } catch (error) {
      logFailure(error);
    }
  };

  const notifyLinearIssueSessionLinked = (link: SessionLinearIssueLink): void => {
    if (!onLinearIssueSessionLinked || !link.laneId) return;
    const logFailure = (error: unknown): void => {
      logger.warn("laneService.linear_issue_session_link_notify_failed", {
        laneId: link.laneId,
        sessionId: link.sessionId,
        issueId: link.issue.id,
        error: error instanceof Error ? error.message : String(error),
      });
    };
    try {
      const result = onLinearIssueSessionLinked({
        laneId: link.laneId,
        sessionId: link.sessionId,
        sessionTitle: resolveSessionTitle(link.sessionId),
        issue: link.issue,
        linkedAt: link.createdAt,
      });
      if (result && typeof (result as Promise<void>).catch === "function") {
        void (result as Promise<void>).catch(logFailure);
      }
    } catch (error) {
      logFailure(error);
    }
  };

  const upsertLaneStateSnapshot = (args: {
    laneId: string;
    status: LaneStatus;
    agentSummary?: Record<string, unknown> | null;
    updatedAt?: string;
  }): void => {
    const shouldUpdateAgentSummary = Object.prototype.hasOwnProperty.call(args, "agentSummary");
    const agentSummaryJson = args.agentSummary == null ? null : JSON.stringify(args.agentSummary);
    db.run(
      `
        insert into lane_state_snapshots(
          lane_id, dirty, ahead, behind, remote_behind, rebase_in_progress,
          agent_summary_json, updated_at
        ) values (?, ?, ?, ?, ?, ?, ?, ?)
        on conflict(lane_id) do update set
          dirty = excluded.dirty,
          ahead = excluded.ahead,
          behind = excluded.behind,
          remote_behind = excluded.remote_behind,
          rebase_in_progress = excluded.rebase_in_progress,
          agent_summary_json = case
            when ? then excluded.agent_summary_json
            else lane_state_snapshots.agent_summary_json
          end,
          updated_at = excluded.updated_at
        where lane_state_snapshots.dirty is not excluded.dirty
           or lane_state_snapshots.ahead is not excluded.ahead
           or lane_state_snapshots.behind is not excluded.behind
           or lane_state_snapshots.remote_behind is not excluded.remote_behind
           or lane_state_snapshots.rebase_in_progress is not excluded.rebase_in_progress
           or (? = 1 and lane_state_snapshots.agent_summary_json is not excluded.agent_summary_json)
      `,
      [
        args.laneId,
        args.status.dirty ? 1 : 0,
        args.status.ahead,
        args.status.behind,
        args.status.remoteBehind,
        args.status.rebaseInProgress ? 1 : 0,
        agentSummaryJson,
        args.updatedAt ?? new Date().toISOString(),
        shouldUpdateAgentSummary ? 1 : 0,
        shouldUpdateAgentSummary ? 1 : 0,
      ],
    );
  };

  const getLaneRow = (laneId: string | null) => {
    // Action callers (agents, the CLI, other machines) reach this with args
    // straight off the wire; a missing or non-string id would otherwise fail
    // as a SQLite bind error. Null still binds and reads as "not found".
    // Not marked expected: action boundaries validate their own input, so a
    // non-string id reaching the lookup is ADE's bug and stays reportable.
    if (typeof laneId !== "string" && laneId !== null) {
      throw new Error(`invalid_argument: laneId must be a lane id string, but got ${describeArgType(laneId)}.`);
    }
    return db.get<LaneRow>("select * from lanes where id = ? and project_id = ? limit 1", [laneId, projectId]);
  };

  const getLaneLinearIssue = (laneId: string): LaneLinearIssue | null => {
    try {
      const row = db.get<LaneLinearIssueRow>(
        `
          select *
          from lane_linear_issues
          where project_id = ?
            and lane_id = ?
          order by updated_at desc
          limit 1
        `,
        [projectId, laneId],
      );
      return parseLaneLinearIssueJson(row?.issue_json ?? null);
    } catch {
      return null;
    }
  };

  const LINEAR_STATE_RANK: Record<string, number> = {
    triage: 0, backlog: 1, unstarted: 2, started: 3, completed: 4, canceled: 4,
  };
  const REMOTE_CHANGE_KIND_BY_STATE_TYPE: Record<string, "completed" | "canceled"> = {
    completed: "completed",
    canceled: "canceled",
  };

  /**
   * Applies a change made in Linear to every lane (and lane link) that holds a
   * copy of the issue. Returns the lane ids it touched.
   */
  /** True when any lane in this project is linked to a Linear issue. */
  const hasLinearLinkedLanes = (): boolean =>
    Boolean(db.get<{ one: number }>(
      `select 1 as one from lane_linear_issues where project_id = ?
       union all select 1 as one from lane_linear_issue_links where project_id = ? limit 1`,
      [projectId, projectId],
    ));

  const refreshLinearIssueSnapshots = (patch: LinearIssueSnapshotPatch): string[] => {
    const touched = new Set<string>();
    const merge = (current: LaneLinearIssue): LaneLinearIssue | null => {
      // A late or replayed webhook must not roll the snapshot back.
      if (patch.updatedAt && current.updatedAt && patch.updatedAt < current.updatedAt) return null;
      const next: LaneLinearIssue = { ...current };
      let changed = false;
      const set = <K extends keyof LaneLinearIssue>(key: K, value: LaneLinearIssue[K] | null | undefined) => {
        if (value === undefined || value === null || next[key] === value) return;
        next[key] = value;
        changed = true;
      };
      set("title", patch.title ?? undefined);
      set("priority", patch.priority ?? undefined);
      set("priorityLabel", patch.priorityLabel ?? undefined);
      const stateChanged = Boolean(patch.stateId && patch.stateId !== current.stateId);
      set("stateId", patch.stateId ?? undefined);
      set("stateName", patch.stateName ?? undefined);
      set("stateType", patch.stateType ?? undefined);
      if (patch.assigneeId !== undefined && patch.assigneeId !== current.assigneeId) {
        next.assigneeId = patch.assigneeId;
        next.assigneeName = patch.assigneeName ?? null;
        changed = true;
      }
      if (!changed) return null;
      const at = patch.updatedAt ?? new Date().toISOString();
      if (stateChanged && patch.stateType) {
        const before = LINEAR_STATE_RANK[current.stateType] ?? 0;
        const after = LINEAR_STATE_RANK[patch.stateType] ?? 0;
        const kind = REMOTE_CHANGE_KIND_BY_STATE_TYPE[patch.stateType] ?? (after < before ? "moved_back" : "state");
        next.remoteChange = {
          kind,
          at,
          from: current.stateName,
          to: patch.stateName ?? patch.stateType,
          by: patch.actorName ?? null,
        };
      } else if (patch.assigneeId !== undefined && patch.assigneeId !== current.assigneeId) {
        next.remoteChange = { kind: "assigned", at, from: current.assigneeName, to: patch.assigneeName ?? "nobody", by: patch.actorName ?? null };
      }
      next.updatedAt = at;
      return next;
    };
    const now = new Date().toISOString();
    for (const table of ["lane_linear_issues", "lane_linear_issue_links"] as const) {
      const rows = db.all<{ id: string; lane_id: string; issue_json: string }>(
        `select id, lane_id, issue_json from ${table} where project_id = ? and issue_id = ?`,
        [projectId, patch.id],
      );
      for (const row of rows) {
        const current = parseLaneLinearIssueJson(row.issue_json);
        if (!current) continue;
        const next = merge(current);
        if (!next) continue;
        db.run(`update ${table} set issue_json = ?, updated_at = ? where id = ?`, [JSON.stringify(next), now, row.id]);
        touched.add(row.lane_id);
      }
    }
    if (touched.size > 0) {
      invalidateLaneListCache();
      for (const laneId of touched) {
        broadcastLifecycleEvent({ type: "lanes-invalidated", laneId, laneName: "" });
      }
    }
    return [...touched];
  };

  const refreshLinkedIssueSnapshot = (patch: LinkedIssueSnapshotPatch): string[] => {
    const touched = new Set<string>();
    const reference = patch.reference;
    const now = new Date().toISOString();
    const updatedAt = patch.updatedAt || now;
    const isFreshEnough = (current: { updatedAt: string }) => !(current.updatedAt && current.updatedAt > updatedAt);
    const applyLaneId = (laneId: string | null) => { if (laneId) touched.add(laneId); };

    if (reference.provider === "linear") {
      const update = (table: "lane_linear_issues" | "lane_linear_issue_links" | "session_linear_issues") => {
        const rows = db.all<{ id: string; lane_id: string | null; issue_json: string }>(
          `select id, lane_id, issue_json from ${table} where project_id = ?`,
          [projectId],
        );
        for (const row of rows) {
          const current = parseLaneLinearIssueJson(row.issue_json);
          if (!current || (current.identifier.toUpperCase() !== reference.identifier.toUpperCase() && current.id !== reference.identifier) || !isFreshEnough(current)) continue;
          const next = { ...current, title: patch.title || current.title, updatedAt };
          if (patch.state) {
            next.stateName = patch.state.name;
            if (patch.state.type) next.stateType = patch.state.type;
          }
          if (next.title === current.title && next.stateName === current.stateName && next.stateType === current.stateType) continue;
          db.run(`update ${table} set issue_json = ?, updated_at = ? where id = ?`, [JSON.stringify(next), now, row.id]);
          applyLaneId(row.lane_id);
        }
      };
      update("lane_linear_issues");
      update("lane_linear_issue_links");
      update("session_linear_issues");
    } else if (reference.provider === "github") {
      const rows = db.all<{ id: string; lane_id: string | null; issue_json: string }>(
        "select id, lane_id, issue_json from session_github_issues where project_id = ?",
        [projectId],
      );
      for (const row of rows) {
        const current = parseLaneGitHubIssueJson(row.issue_json);
        if (!current || current.owner.toLocaleLowerCase() !== reference.owner.toLocaleLowerCase()
          || current.repo.toLocaleLowerCase() !== reference.repo.toLocaleLowerCase()
          || current.number !== reference.number || !isFreshEnough(current)) continue;
        const stateName = patch.state?.name.toLocaleLowerCase();
        const state = stateName === "closed" || stateName === "done" || stateName === "completed"
          || patch.state?.type === "completed" ? "closed"
          : stateName === "open" || patch.state?.type === "open" ? "open"
            : current.state;
        const next = { ...current, title: patch.title || current.title, state, updatedAt };
        if (next.title === current.title && next.state === current.state) continue;
        db.run("update session_github_issues set issue_json = ?, updated_at = ? where id = ?", [JSON.stringify(next), now, row.id]);
        applyLaneId(row.lane_id);
      }
    } else {
      const rows = db.all<{ id: string; lane_id: string | null; issue_json: string }>(
        "select id, lane_id, issue_json from session_jira_issues where project_id = ?",
        [projectId],
      );
      for (const row of rows) {
        const current = parseLaneJiraIssueJson(row.issue_json);
        if (!current || current.key.toLocaleUpperCase() !== reference.key.toLocaleUpperCase()
          || current.siteUrl.replace(/\/+$/, "").toLocaleLowerCase() !== reference.siteUrl.replace(/\/+$/, "").toLocaleLowerCase()
          || !isFreshEnough(current)) continue;
        const category = patch.state?.type === "new" || patch.state?.type === "indeterminate" || patch.state?.type === "done"
          ? patch.state.type
          : patch.state?.name.toLocaleLowerCase().includes("done") ? "done"
            : patch.state?.name.toLocaleLowerCase().includes("progress") ? "indeterminate"
              : patch.state ? "new" : current.statusCategory;
        const next = {
          ...current,
          title: patch.title || current.title,
          ...(patch.state ? { statusName: patch.state.name, statusCategory: category } : {}),
          updatedAt,
        };
        if (next.title === current.title && next.statusName === current.statusName && next.statusCategory === current.statusCategory) continue;
        db.run("update session_jira_issues set issue_json = ?, updated_at = ? where id = ?", [JSON.stringify(next), now, row.id]);
        applyLaneId(row.lane_id);
      }
    }

    if (touched.size) {
      invalidateLaneListCache();
      for (const laneId of touched) broadcastLifecycleEvent({ type: "lanes-invalidated", laneId, laneName: "" });
    }
    return [...touched];
  };

  /**
   * GitHub issues the lane is linked to: its own link (a lane made for an
   * issue, stored under the session id `lane:<laneId>`) and every chat in it
   * that was handed one.
   */
  const getLaneGitHubIssueLinks = (laneId: string): LaneGitHubIssueLink[] => {
    try {
      return db.all<SessionGitHubIssueLinkRow>(
        `
          select *
          from session_github_issues
          where project_id = ?
            and lane_id = ?
          order by updated_at desc
        `,
        [projectId, laneId],
      ).map((row) => laneGitHubIssueLinkFromSession(parseSessionGitHubIssueLink(row)))
        .filter((link): link is LaneGitHubIssueLink => Boolean(link));
    } catch {
      return [];
    }
  };

  const getLaneJiraIssueLinks = (laneId: string): LaneJiraIssueLink[] => {
    try {
      return db.all<SessionJiraIssueLinkRow>(
        `
          select *
          from session_jira_issues
          where project_id = ?
            and lane_id = ?
          order by updated_at desc
        `,
        [projectId, laneId],
      ).map((row) => laneJiraIssueLinkFromSession(parseSessionJiraIssueLink(row)))
        .filter((link): link is LaneJiraIssueLink => Boolean(link));
    } catch {
      return [];
    }
  };

  const getLaneLinearIssueLinks = (laneId: string): LaneLinearIssueLink[] => {
    try {
      return db.all<LaneLinearIssueLinkRow>(
        `
          select *
          from lane_linear_issue_links
          where project_id = ?
            and lane_id = ?
          order by
            case role when 'primary' then 0 when 'worked' then 1 when 'referenced' then 2 else 3 end,
            updated_at desc
        `,
        [projectId, laneId],
      ).map(parseLaneLinearIssueLink).filter((link): link is LaneLinearIssueLink => Boolean(link));
    } catch {
      return [];
    }
  };

  const upsertLaneLinearIssueLink = (args: {
    laneId: string;
    issue: LaneLinearIssue;
    role: LaneLinearIssueLinkRole;
    source: LaneLinearIssueLinkSource;
    includeInPr?: boolean;
    closeOnMerge?: boolean;
    evidence?: LaneLinearIssueLink["evidence"];
  }): LaneLinearIssueLink => {
    const laneId = args.laneId.trim();
    const now = new Date().toISOString();
    const includeInPr = args.includeInPr !== false;
    const closeOnMerge = args.closeOnMerge === true;
    db.run("begin");
    try {
      db.run(
        `
          delete from lane_linear_issue_links
          where project_id = ?
            and lane_id = ?
            and issue_id = ?
            and role = ?
        `,
        [projectId, laneId, args.issue.id, args.role],
      );
      const id = randomUUID();
      db.run(
        `
          insert into lane_linear_issue_links(
            id, project_id, lane_id, issue_id, issue_json, role, source,
            include_in_pr, close_on_merge, evidence_json, created_at, updated_at
          )
          values(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `,
        [
          id,
          projectId,
          laneId,
          args.issue.id,
          JSON.stringify(args.issue),
          args.role,
          args.source,
          includeInPr ? 1 : 0,
          closeOnMerge ? 1 : 0,
          args.evidence ? JSON.stringify(args.evidence) : null,
          now,
          now,
        ],
      );
      db.run("commit");
      return {
        id,
        laneId,
        issue: cloneLaneLinearIssue(args.issue),
        role: args.role,
        source: args.source,
        includeInPr,
        closeOnMerge,
        evidence: args.evidence ?? null,
        createdAt: now,
        updatedAt: now,
      };
    } catch (err) {
      try { db.run("rollback"); } catch { /* keep original issue-link error */ }
      throw err;
    }
  };

  // Resolve the lane a chat/CLI session belongs to, if any. Chat sessions live
  // in `claude_sessions` (keyed by session_id); CLI/terminal sessions in
  // `terminal_sessions` (keyed by id). Standalone chats / `ade chat` sessions
  // may have no lane, in which case this returns null.
  const resolveSessionLaneId = (sessionId: string): string | null => {
    const id = sessionId.trim();
    if (!id) return null;
    try {
      const chat = db.get<{ lane_id: string | null }>(
        "select lane_id from claude_sessions where session_id = ? limit 1",
        [id],
      );
      if (chat?.lane_id && getLaneRow(chat.lane_id)) return chat.lane_id;
    } catch {
      // claude_sessions may be unavailable in some runtime modes; fall through.
    }
    try {
      const terminal = db.get<{ lane_id: string | null }>(
        "select lane_id from terminal_sessions where id = ? limit 1",
        [id],
      );
      if (terminal?.lane_id && getLaneRow(terminal.lane_id)) return terminal.lane_id;
    } catch {
      // terminal_sessions may be unavailable in some runtime modes.
    }
    return null;
  };

  const laneSummaryForLinearNotification = (row: LaneRow): LaneSummary =>
    toLaneSummary({
      row,
      status: cloneLaneStatus(DEFAULT_LANE_STATUS),
      activeBranchProfile: ensureBranchProfileForRow(row),
      linearIssue: getLaneLinearIssue(row.id),
      linearIssueLinks: getLaneLinearIssueLinks(row.id),
    });

  const getSessionLinearIssueLinks = (sessionId: string): SessionLinearIssueLink[] => {
    const id = sessionId.trim();
    if (!id) return [];
    try {
      return db.all<SessionLinearIssueLinkRow>(
        `
          select *
          from session_linear_issues
          where project_id = ?
            and session_id = ?
          order by
            case role when 'primary' then 0 when 'worked' then 1 when 'referenced' then 2 else 3 end,
            updated_at desc
        `,
        [projectId, id],
      ).map(parseSessionLinearIssueLink).filter((link): link is SessionLinearIssueLink => Boolean(link));
    } catch {
      return [];
    }
  };

  const upsertSessionLinearIssueLink = (args: {
    sessionId: string;
    laneId?: string | null;
    issue: LaneLinearIssue;
    role: LaneLinearIssueLinkRole;
    source: LaneLinearIssueLinkSource;
    includeInPr?: boolean;
    closeOnMerge?: boolean;
    evidence?: SessionLinearIssueLink["evidence"];
  }): SessionLinearIssueLink => {
    const sessionId = args.sessionId.trim();
    const laneId = args.laneId?.trim() || null;
    const now = new Date().toISOString();
    const includeInPr = args.includeInPr !== false;
    const closeOnMerge = args.closeOnMerge === true;
    db.run("begin");
    try {
      db.run(
        `
          delete from session_linear_issues
          where project_id = ?
            and session_id = ?
            and issue_id = ?
            and role = ?
        `,
        [projectId, sessionId, args.issue.id, args.role],
      );
      const id = randomUUID();
      db.run(
        `
          insert into session_linear_issues(
            id, project_id, session_id, lane_id, issue_id, issue_json, role, source,
            include_in_pr, close_on_merge, evidence_json, created_at, updated_at
          )
          values(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `,
        [
          id,
          projectId,
          sessionId,
          laneId,
          args.issue.id,
          JSON.stringify(args.issue),
          args.role,
          args.source,
          includeInPr ? 1 : 0,
          closeOnMerge ? 1 : 0,
          args.evidence ? JSON.stringify(args.evidence) : null,
          now,
          now,
        ],
      );
      db.run("commit");
      return {
        id,
        sessionId,
        laneId,
        issue: cloneLaneLinearIssue(args.issue),
        role: args.role,
        source: args.source,
        includeInPr,
        closeOnMerge,
        evidence: args.evidence ?? null,
        createdAt: now,
        updatedAt: now,
      };
    } catch (err) {
      try { db.run("rollback"); } catch { /* keep original issue-link error */ }
      throw err;
    }
  };

  const getSessionGitHubIssueLinks = (sessionId: string): SessionGitHubIssueLink[] => {
    const id = sessionId.trim();
    if (!id) return [];
    try {
      return db.all<SessionGitHubIssueLinkRow>(
        `
          select *
          from session_github_issues
          where project_id = ?
            and session_id = ?
          order by
            case role when 'primary' then 0 when 'worked' then 1 when 'referenced' then 2 else 3 end,
            updated_at desc
        `,
        [projectId, id],
      ).map(parseSessionGitHubIssueLink).filter((link): link is SessionGitHubIssueLink => Boolean(link));
    } catch {
      return [];
    }
  };

  const getSessionJiraIssueLinks = (sessionId: string): SessionJiraIssueLink[] => {
    const id = sessionId.trim();
    if (!id) return [];
    try {
      return db.all<SessionJiraIssueLinkRow>(
        `
          select *
          from session_jira_issues
          where project_id = ?
            and session_id = ?
          order by
            case role when 'primary' then 0 when 'worked' then 1 when 'referenced' then 2 else 3 end,
            updated_at desc
        `,
        [projectId, id],
      ).map(parseSessionJiraIssueLink).filter((link): link is SessionJiraIssueLink => Boolean(link));
    } catch {
      return [];
    }
  };

  const upsertSessionGitHubIssueLink = (args: {
    sessionId: string;
    laneId?: string | null;
    issue: LaneGitHubIssue;
    role: LaneLinearIssueLinkRole;
    source: LaneLinearIssueLinkSource;
    includeInPr?: boolean;
    closeOnMerge?: boolean;
    evidence?: SessionGitHubIssueLink["evidence"];
  }): SessionGitHubIssueLink => {
    const sessionId = args.sessionId.trim();
    const laneId = args.laneId?.trim() || null;
    const now = new Date().toISOString();
    const includeInPr = args.includeInPr !== false;
    const closeOnMerge = args.closeOnMerge !== false;
    db.run("begin");
    try {
      db.run(
        `
          delete from session_github_issues
          where project_id = ?
            and session_id = ?
            and issue_id = ?
            and role = ?
        `,
        [projectId, sessionId, args.issue.id, args.role],
      );
      const id = randomUUID();
      db.run(
        `
          insert into session_github_issues(
            id, project_id, session_id, lane_id, issue_id, issue_json, role, source,
            include_in_pr, close_on_merge, evidence_json, created_at, updated_at
          )
          values(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `,
        [
          id,
          projectId,
          sessionId,
          laneId,
          args.issue.id,
          JSON.stringify(args.issue),
          args.role,
          args.source,
          includeInPr ? 1 : 0,
          closeOnMerge ? 1 : 0,
          args.evidence ? JSON.stringify(args.evidence) : null,
          now,
          now,
        ],
      );
      db.run("commit");
      return {
        id,
        sessionId,
        laneId,
        issue: cloneLaneGitHubIssue(args.issue),
        role: args.role,
        source: args.source,
        includeInPr,
        closeOnMerge,
        evidence: args.evidence ?? null,
        createdAt: now,
        updatedAt: now,
      };
    } catch (err) {
      try { db.run("rollback"); } catch { /* keep original issue-link error */ }
      throw err;
    }
  };

  const upsertSessionJiraIssueLink = (args: {
    sessionId: string;
    laneId?: string | null;
    issue: LaneJiraIssue;
    role: LaneLinearIssueLinkRole;
    source: LaneLinearIssueLinkSource;
    includeInPr?: boolean;
    closeOnMerge?: boolean;
    evidence?: SessionJiraIssueLink["evidence"];
  }): SessionJiraIssueLink => {
    const sessionId = args.sessionId.trim();
    const laneId = args.laneId?.trim() || null;
    const now = new Date().toISOString();
    const includeInPr = args.includeInPr !== false;
    const closeOnMerge = args.closeOnMerge === true;
    db.run("begin");
    try {
      db.run(
        `
          delete from session_jira_issues
          where project_id = ?
            and session_id = ?
            and issue_id = ?
            and role = ?
        `,
        [projectId, sessionId, args.issue.id, args.role],
      );
      const id = randomUUID();
      db.run(
        `
          insert into session_jira_issues(
            id, project_id, session_id, lane_id, issue_id, issue_json, role, source,
            include_in_pr, close_on_merge, evidence_json, created_at, updated_at
          )
          values(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `,
        [
          id,
          projectId,
          sessionId,
          laneId,
          args.issue.id,
          JSON.stringify(args.issue),
          args.role,
          args.source,
          includeInPr ? 1 : 0,
          closeOnMerge ? 1 : 0,
          args.evidence ? JSON.stringify(args.evidence) : null,
          now,
          now,
        ],
      );
      db.run("commit");
      return {
        id,
        sessionId,
        laneId,
        issue: cloneLaneJiraIssue(args.issue),
        role: args.role,
        source: args.source,
        includeInPr,
        closeOnMerge,
        evidence: args.evidence ?? null,
        createdAt: now,
        updatedAt: now,
      };
    } catch (err) {
      try { db.run("rollback"); } catch { /* keep original issue-link error */ }
      throw err;
    }
  };

  /** A lane made for a GitHub issue: one link row under `lane:<laneId>`, so its PR closes the issue. */
  const linkGitHubIssueToLane = (laneId: string, value: LaneGitHubIssue | null): void => {
    const issue = value ? parseLaneGitHubIssueValue(value) : null;
    if (!issue) return;
    try {
      upsertSessionGitHubIssueLink({
        sessionId: `lane:${laneId}`,
        laneId,
        issue,
        role: "primary",
        source: "lane_link",
        includeInPr: true,
        closeOnMerge: true,
      });
    } catch (error) {
      logger.warn("laneService.github_issue_link_failed", {
        laneId,
        issueId: issue.id,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  };

  /** A lane made for a Jira issue keeps its own issue link for PR references. */
  const linkJiraIssueToLane = (laneId: string, value: LaneJiraIssue | null): void => {
    const issue = value ? parseLaneJiraIssueValue(value) : null;
    if (!issue) return;
    try {
      upsertSessionJiraIssueLink({
        sessionId: `lane:${laneId}`,
        laneId,
        issue,
        role: "primary",
        source: "lane_link",
        includeInPr: true,
        closeOnMerge: false,
      });
    } catch (error) {
      logger.warn("laneService.jira_issue_link_failed", {
        laneId,
        issueId: issue.id,
        issueKey: issue.key,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  };

  const getAllLaneRows = (includeArchived = false) =>
    db.all<LaneRow>(
      includeArchived
        ? "select * from lanes where project_id = ? order by created_at desc"
        : "select * from lanes where project_id = ? and status != 'archived' order by created_at desc",
      [projectId]
    );

  /**
   * A new lane's colour: the first unused one. On an ADE Cloud computer, which
   * holds its main checkout and one lane, "first unused" would give every
   * cloud lane the same colour, so the lane's id picks it there.
   */
  const allocateLaneColorForProject = (laneId: string): string => {
    const usedColors = getAllLaneRows(false)
      .map((row) => row.color)
      .filter((color): color is string => typeof color === "string" && color.trim().length > 0);
    return cloudComputerLaneRuleApplies() ? laneColorFromId(laneId, usedColors) : allocateLaneColor(usedColors);
  };

  const laneListCache = new Map<string, { expiresAt: number; rows: LaneSummary[] }>();
  /**
   * Each lane's last computed status, with when it was computed and the inputs
   * it was computed for. A caller that accepts statuses up to some age (a
   * phone reconnect, which then waits for the re-check) is answered from here
   * instead of a `git status` per lane. Lane rows are always read fresh, so a
   * deleted or renamed lane is never served from it; only the git numbers are.
   */
  const recentLaneStatus = new Map<string, { status: LaneStatus; at: number; inputs: string }>();
  /** The exact re-check a cached answer started, for the caller that waits for it. */
  let laneStatusRevalidation: {
    includeArchived: boolean;
    finishedAt: number | null;
    result: Promise<LaneSummary[]>;
  } | null = null;
  const startLaneStatusRevalidation = (includeArchived: boolean): void => {
    if (laneStatusRevalidation?.finishedAt === null && laneStatusRevalidation.includeArchived === includeArchived) return;
    invalidateLaneListCache();
    const entry = {
      includeArchived,
      finishedAt: null as number | null,
      result: listLanes({ includeArchived, includeStatus: true }),
    };
    laneStatusRevalidation = entry;
    void entry.result.then(
      () => { entry.finishedAt = Date.now(); },
      (error) => {
        if (laneStatusRevalidation === entry) laneStatusRevalidation = null;
        logger.warn("laneService.status_revalidation_failed", { error: error instanceof Error ? error.message : String(error) });
      },
    );
  };
  /**
   * Coalesces overlapping `listLanes` calls with the same shape. A full build
   * can take longer than `LANE_LIST_CACHE_TTL_MS`, so on a project with many
   * lanes the TTL cache never served a hit and every caller — the desktop's
   * lane list, a phone pull-to-refresh, the periodic snapshot refresh —
   * started its own build. Several hundred concurrent `git` processes then
   * starved the runtime that also drives sync. Sharing one in-flight build is
   * observationally identical to two builds that ran back to back.
   *
   * Each entry carries the invalidation epoch its build read lane rows at, so a
   * caller that arrives after a mutation starts its own build instead of
   * joining one that predates it.
   */
  const laneListInFlight = new Map<string, { epoch: { value: number }; rows: Promise<LaneSummary[]> }>();
  /**
   * Bumped by every invalidation. A full build routinely outlives the cache
   * TTL, so "which invalidation was this data read at?" is the only thing that
   * separates a publishable result from a pre-mutation one.
   */
  let laneListEpoch = 0;
  const rebaseRuns = new Map<string, RebaseRun>();
  const autoLaneIdentityInFlight = new Set<string>();

  const invalidateLaneListCache = (): void => {
    laneListCache.clear();
    // Bump the epoch rather than dropping in-flight builds. A build that has
    // already read its lane rows must not publish them, so `buildLaneList`
    // compares the epoch it read at against this one and skips its terminal
    // `laneListCache.set`; joiners make the same comparison and start their own
    // build. Clearing the map instead evicted a build's own entry every time
    // one of its opening repairs invalidated, and every concurrent `listLanes`
    // then started a second full build — a second worktree recovery, reap, and
    // residual cleanup racing over the same rows.
    laneListEpoch += 1;
  };

  /**
   * For the lane lifecycle mutations — create, import, adopt, reap, delete,
   * archive, reclaim, restore. `project.inspectPath` caches a git + filesystem
   * probe of a path (repo root? linked worktree? ADE-managed?) for 10s — down
   * to the lane row that claims it — and these are the operations that add,
   * remove, or recreate the worktree that probe describes, or change which lane
   * row owns a path, so both caches drop together or the worktree-open gate
   * answers from a pre-mutation picture. Ordinary edits (rename, appearance,
   * branch profiles) call `invalidateLaneListCache` alone — except that the
   * inspector's lane row carries appearance fields too (`color`), so an edit
   * that rewrites those in the database drops both caches as well.
   */
  const invalidateLanePathCaches = (): void => {
    invalidateLaneListCache();
    invalidateProjectPathInspectionCache();
  };

  const trackedFileCountCache = createTrackedFileCountCache();
  const computeServiceLaneStatus = (
    worktreePath: string,
    baseRef: string,
    branchRef: string,
    options: { worktreeRootVerified?: boolean } = {},
  ): Promise<LaneStatus> => computeLaneStatus(worktreePath, baseRef, branchRef, {
    ...options,
    trackedFileCountCache,
  });

  const normalizeBranchKey = (ref: string): string =>
    normalizeBranchName(ref).trim();

  const toLaneBranchProfile = (row: LaneBranchProfileRow): LaneBranchProfile => ({
    id: row.id,
    laneId: row.lane_id,
    branchRef: row.branch_ref,
    baseRef: row.base_ref,
    sourceBranchRef: row.source_branch_ref,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    lastCheckedOutAt: row.last_checked_out_at,
  });

  const getBranchProfileRow = (laneId: string, branchRef: string): LaneBranchProfileRow | null => {
    const normalized = normalizeBranchKey(branchRef);
    if (!normalized) return null;
    return db.get<LaneBranchProfileRow>(
      `
        select *
        from lane_branch_profiles
        where project_id = ?
          and lane_id = ?
          and normalized_branch_ref = ?
        limit 1
      `,
      [projectId, laneId, normalized],
    ) ?? null;
  };

  const upsertBranchProfileForRow = (
    row: LaneRow,
    options: {
      branchRef?: string;
      baseRef?: string;
      sourceBranchRef?: string | null;
      lastCheckedOutAt?: string | null;
    } = {},
  ): LaneBranchProfile => {
    const branchRef = normalizeBranchKey(options.branchRef ?? row.branch_ref);
    if (!branchRef) throw new Error("Branch ref is required.");
    const existing = getBranchProfileRow(row.id, branchRef);
    const now = new Date().toISOString();
    const profile: LaneBranchProfileRow = {
      id: existing?.id ?? randomUUID(),
      project_id: projectId,
      lane_id: row.id,
      branch_ref: branchRef,
      normalized_branch_ref: branchRef,
      base_ref: options.baseRef?.trim() || existing?.base_ref || row.base_ref || defaultBaseRef,
      source_branch_ref: options.sourceBranchRef !== undefined ? options.sourceBranchRef : (existing?.source_branch_ref ?? null),
      created_at: existing?.created_at ?? now,
      updated_at: now,
      last_checked_out_at: options.lastCheckedOutAt !== undefined ? options.lastCheckedOutAt : existing?.last_checked_out_at ?? null,
    };
    // An upsert that changes nothing writes nothing. Bumping `updated_at` alone
    // is a replicated write (cr-sqlite ships it to every synced peer), and the
    // lane status refresh calls this for every lane on every pass.
    if (
      existing
      && existing.branch_ref === profile.branch_ref
      && existing.base_ref === profile.base_ref
      && (existing.source_branch_ref ?? null) === (profile.source_branch_ref ?? null)
      && (existing.last_checked_out_at ?? null) === (profile.last_checked_out_at ?? null)
    ) {
      return toLaneBranchProfile(existing);
    }
    if (existing) {
      db.run(
        `
          update lane_branch_profiles
          set branch_ref = ?,
              base_ref = ?,
              source_branch_ref = ?,
              updated_at = ?,
              last_checked_out_at = ?
          where id = ?
            and project_id = ?
        `,
        [
          profile.branch_ref,
          profile.base_ref,
          profile.source_branch_ref,
          profile.updated_at,
          profile.last_checked_out_at,
          profile.id,
          projectId,
        ],
      );
    } else {
      db.run(
        `
          insert into lane_branch_profiles(
            id, project_id, lane_id, branch_ref, normalized_branch_ref, base_ref,
            source_branch_ref, created_at, updated_at, last_checked_out_at
          )
          values(?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `,
        [
          profile.id,
          profile.project_id,
          profile.lane_id,
          profile.branch_ref,
          profile.normalized_branch_ref,
          profile.base_ref,
          profile.source_branch_ref,
          profile.created_at,
          profile.updated_at,
          profile.last_checked_out_at,
        ],
      );
    }
    return toLaneBranchProfile(profile);
  };

  const upsertLaneLinearIssue = (laneId: string, issue: LaneLinearIssue, branchName: string): LaneLinearIssue => {
    const normalized = finalizeLaneLinearIssue(issue, branchName);
    const missing = laneLinearIssueMissingFields(normalized);
    if (missing.length > 0) {
      throw new Error(`Linear issue attachment is missing required fields: ${missing.join(", ")}.`);
    }
    const now = new Date().toISOString();
    db.run("begin");
    try {
      db.run(
        `
          delete from lane_linear_issues
          where project_id = ?
            and lane_id = ?
        `,
        [projectId, laneId],
      );
      db.run(
        `
          insert into lane_linear_issues(
            id, project_id, lane_id, issue_id, issue_json, created_at, updated_at
          )
          values(?, ?, ?, ?, ?, ?, ?)
        `,
        [
          randomUUID(),
          projectId,
          laneId,
          normalized.id,
          JSON.stringify(normalized),
          now,
          now,
        ],
      );
      db.run("commit");
    } catch (err) {
      try { db.run("rollback"); } catch { /* keep the original upsert error */ }
      throw err;
    }
    try {
      upsertLaneLinearIssueLink({
        laneId,
        issue: normalized,
        role: "primary",
        source: "lane_create",
        includeInPr: true,
        closeOnMerge: false,
      });
    } catch (error) {
      logger.warn("laneService.primary_linear_issue_link_upsert_failed", {
        laneId,
        issueId: normalized.id,
        error: error instanceof Error ? error.message : String(error),
      });
    }
    return normalized;
  };

  const ensureBranchProfileForRow = (row: LaneRow): LaneBranchProfile =>
    upsertBranchProfileForRow(row);

  const backfillLaneBranchProfiles = (): void => {
    for (const row of getAllLaneRows(true)) {
      if (!row.branch_ref.trim()) continue;
      upsertBranchProfileForRow(row);
    }
  };

  const getActiveWorkForLane = (laneId: string): LaneBranchActiveWorkItem[] => {
    const terminalRows = db.all<{ id: string; title: string; status: string; tool_type: string | null }>(
      `
        select id, title, status, tool_type
        from terminal_sessions
        where lane_id = ?
          and archived_at is null
          and ended_at is null
        order by started_at desc
        limit 10
      `,
      [laneId],
    );
    const archivedWorkingChats = teardownDeps?.agentChatService?.listArchivedWorkingChats?.(laneId) ?? [];
    const additionalLiveSessions = teardownDeps?.ptyService?.listAdditionalLiveSessionsForLane?.(laneId) ?? [];
    return [
      ...[...archivedWorkingChats, ...additionalLiveSessions].map((row): LaneBranchActiveWorkItem => ({
        id: row.id,
        kind: sessionActiveKind(row.toolType),
        toolType: row.toolType ?? null,
        title: row.title || row.id,
        status: "running",
      })),
      ...terminalRows.map((row): LaneBranchActiveWorkItem => ({
        id: row.id,
        kind: sessionActiveKind(row.tool_type),
        toolType: row.tool_type ?? null,
        title: row.title || row.id,
        status: row.status,
      })),
    ].slice(0, 10);
  };

  const findActiveBranchOwner = (branchRef: string, laneId: string): { id: string; name: string } | null => {
    const normalized = normalizeBranchKey(branchRef);
    if (!normalized) return null;
    const row = db.get<{ id: string; name: string }>(
      `
        select id, name
        from lanes
        where project_id = ?
          and id != ?
          and lane_type != 'primary'
          and status != 'archived'
          and branch_ref = ?
        limit 1
      `,
      [projectId, laneId, normalized],
    );
    return row ? { id: row.id, name: row.name } : null;
  };

  const cloneRebaseRunLane = (lane: RebaseRunLane): RebaseRunLane => ({
    ...lane,
    conflictingFiles: [...lane.conflictingFiles]
  });

  const cloneRebaseRun = (run: RebaseRun): RebaseRun => ({
    ...run,
    lanes: run.lanes.map(cloneRebaseRunLane),
    pushedLaneIds: [...run.pushedLaneIds]
  });

  const emitRebaseEventSafe = (event: RebaseRunEventPayload): void => {
    if (!onRebaseEvent) return;
    try {
      onRebaseEvent(event);
    } catch {
      // Avoid surfacing event callback failures to callers.
    }
  };

  const emitRunUpdated = (run: RebaseRun): void => {
    emitRebaseEventSafe({
      type: "rebase-run-updated",
      run: cloneRebaseRun(run),
      timestamp: new Date().toISOString()
    });
  };

  const emitRunLog = (args: { runId: string; laneId?: string | null; message: string }): void => {
    emitRebaseEventSafe({
      type: "rebase-run-log",
      runId: args.runId,
      laneId: args.laneId ?? null,
      message: args.message,
      timestamp: new Date().toISOString()
    });
  };

  const getStoredRebaseRun = (runId: string): RebaseRun => {
    const run = rebaseRuns.get(runId);
    if (!run) throw new Error(`Rebase run not found: ${runId}`);
    return run;
  };

  const normalizedProjectRoot = normAbs(projectRoot);
  const normalizedWorktreesDir = normAbs(worktreesDir);
  const normalizedPrimaryWorktreePath = normAbs(primaryWorktreePath);

  /**
   * git answers every path question with symlinks already resolved — `git
   * worktree list --porcelain`, `rev-parse --show-toplevel` and
   * `--git-common-dir` all do. ADE's own paths come from whatever the user
   * picked, which is routinely a symlink (`~/Projects` pointing at an external
   * volume). Comparing the two spellings directly makes every git-reported path
   * look foreign, so the whole worktree reconcile is done in realpath space.
   */
  // While one lane list reconciles worktrees, each path is resolved once: the
  // reconcile resolves every row and every git worktree twice, all
  // synchronously. The pass ends with the reconcile, so no answer outlives it.
  let canonicalPathPass: Map<string, string> | null = null;
  const canonicalPath = (value: string): string => {
    if (!canonicalPathPass) return stablePathThroughExistingAncestor(value);
    let resolved = canonicalPathPass.get(value);
    if (resolved === undefined) {
      resolved = stablePathThroughExistingAncestor(value);
      canonicalPathPass.set(value, resolved);
    }
    return resolved;
  };

  // Resolved once: a service instance's roots cannot change identity, and the
  // reconcile compares against them on the `lanes.list` hot path.
  const canonicalProjectRoot = canonicalPath(normalizedProjectRoot);
  const canonicalWorktreesDir = canonicalPath(normalizedWorktreesDir);
  const canonicalPrimaryWorktreePath = canonicalPath(normalizedPrimaryWorktreePath);

  /**
   * Both spellings of the three folders that are never a removable or adoptable
   * lane worktree. Guards match against the set rather than a single spelling so
   * resolving paths can only ever widen what ADE refuses to touch.
   */
  const protectedRootPaths = new Set([
    normalizedProjectRoot,
    normalizedWorktreesDir,
    normalizedPrimaryWorktreePath,
    canonicalProjectRoot,
    canonicalWorktreesDir,
    canonicalPrimaryWorktreePath,
  ]);

  /**
   * Whether a lane folder sits directly inside ADE's managed worktrees folder,
   * under either spelling of that folder.
   *
   * `worktreesDir` reaches this service through `path.resolve` only, while a
   * lane adopted from git holds `fs.realpathSync.native` output — and on Windows
   * those two disagree in ways that have nothing to do with symlinks. Measured
   * on this machine: `path.resolve` preserves an 8.3 short name
   * (`C:\Users\me\DOCUME~1\...`) that `realpathSync.native` expands, and it
   * preserves a lowercase drive letter that `realpathSync.native` normalizes to
   * `C:`. OneDrive Known Folder Move makes it certain rather than incidental,
   * because Documents becomes a junction.
   *
   * Both spellings name the same directory, so accepting either only ever
   * re-admits ADE's own worktrees. `pathsEqual` on top of that covers the drive
   * letter and any other case difference. This is the same "either spelling"
   * rule the restore path and the residual-cleanup rails already apply; reclaim
   * comparing against one spelling alone is what made "Archive & Reclaim"
   * unreachable for lanes ADE itself created.
   */
  const isDirectlyInsideManagedWorktreesDir = (normalizedWorktreePath: string): boolean => {
    const parent = path.dirname(normalizedWorktreePath);
    return pathsEqual(parent, normalizedWorktreesDir) || pathsEqual(parent, canonicalWorktreesDir);
  };

  // Worktree paths / branch refs with an in-flight `git worktree add`. A new
  // worktree is visible to `git worktree list` before its lane row is
  // inserted, so recovery/adoption surfaces must skip these or a concurrent
  // lanes.list adopts the half-created worktree as a duplicate lane.
  const pendingWorktreeCreationPaths = new Set<string>();
  const pendingWorktreeCreationBranches = new Set<string>();

  // Callers reach this set from both path spaces — ADE's own spelling on the
  // create path, git's resolved one on the reconcile path — so both are stored.
  // Missing a pending create here reaps or re-adopts a half-built worktree.
  const trackPendingWorktreeCreation = (worktreePath: string, branchRef: string): (() => void) => {
    const pathKeys = [normAbs(worktreePath), canonicalPath(worktreePath)];
    const branchKey = normalizeBranchKey(branchRef);
    for (const key of pathKeys) pendingWorktreeCreationPaths.add(key);
    if (branchKey) pendingWorktreeCreationBranches.add(branchKey);
    return () => {
      for (const key of pathKeys) pendingWorktreeCreationPaths.delete(key);
      if (branchKey) pendingWorktreeCreationBranches.delete(branchKey);
    };
  };

  const isPendingWorktreeCreation = (worktreePath: string, branchRef: string): boolean =>
    pendingWorktreeCreationPaths.has(normAbs(worktreePath)) ||
    pendingWorktreeCreationPaths.has(canonicalPath(worktreePath)) ||
    (normalizeBranchKey(branchRef).length > 0 && pendingWorktreeCreationBranches.has(normalizeBranchKey(branchRef)));

  /**
   * The last `git worktree list`, kept while nothing it reads has changed
   * (`gitWorktreeListIdentity`). Every lane list runs the worktree reconcile
   * first, so it ran this git command each time: ~30 ms of process start on
   * Windows, on a read the UI makes constantly. The reconcile itself still runs
   * every time, on the kept listing.
   */
  let worktreeListing: { key: string; worktrees: GitWorktreeInfo[] } | null = null;
  let worktreeListingInFlight: { key: string | null; promise: Promise<GitWorktreeInfo[]> } | null = null;
  const listGitWorktrees = async (): Promise<GitWorktreeInfo[]> => {
    // Taken before git runs: a worktree added or removed during the read moves
    // the key, so the next call reads again.
    const key = await gitWorktreeListIdentity(projectRoot);
    if (key && worktreeListing?.key === key) return worktreeListing.worktrees.map((worktree) => ({ ...worktree }));
    if (key && worktreeListingInFlight?.key === key) {
      return (await worktreeListingInFlight.promise).map((worktree) => ({ ...worktree }));
    }
    const promise = (async () => {
      const result = await runGitOrThrow(
        ["worktree", "list", "--porcelain"],
        { cwd: projectRoot, timeoutMs: 15_000 }
      );
      const worktrees = parseGitWorktreePorcelain(worktreeStdout(result));
      worktreeListing = key ? { key, worktrees: worktrees.map((worktree) => ({ ...worktree })) } : null;
      return worktrees;
    })();
    const entry = { key, promise };
    if (key) worktreeListingInFlight = entry;
    try {
      return (await promise).map((worktree) => ({ ...worktree }));
    } finally {
      if (worktreeListingInFlight === entry) worktreeListingInFlight = null;
    }
  };

  /** `git worktree prune`: null when it succeeded, else what git said. */
  const pruneGitWorktrees = async (): Promise<string | null> => {
    const prune = await runGit([...gitLongPathArgs(), "worktree", "prune"], { cwd: projectRoot, timeoutMs: 30_000 });
    if (prune.exitCode === 0) return null;
    return (prune.stderr || prune.stdout || "git worktree prune failed").trim();
  };

  /** Whether git lists `target` as a (non-bare) worktree; null when git could not say. */
  // `sameFolder` reads real paths only for folders that exist, and this is
  // asked after the folder moved aside: `canonicalPath` resolves through the
  // nearest parent that still does, so git's real-path spelling (a OneDrive
  // or 8.3 path on Windows) still matches.
  const isListedGitWorktree = (target: string): Promise<boolean | null> => listGitWorktrees().then(
    (worktrees) => {
      const canonicalTarget = canonicalPath(target);
      return worktrees.some((worktree) =>
        !worktree.isBare && (sameFolder(worktree.path, target) || canonicalPath(worktree.path) === canonicalTarget));
    },
    () => null,
  );

  const registeredWorktreeForLane = async (
    worktreePath: string,
    branchRef: string,
  ): Promise<GitWorktreeInfo | null> => {
    const target = normAbs(worktreePath);
    const expectedBranch = normalizeBranchKey(branchRef);
    if (!expectedBranch) return null;
    const worktrees = await listGitWorktrees();
    // `sameFolder`, not `===`: git prints the real path, so a drive-letter case
    // difference or a OneDrive junction made ADE's own lane read as foreign
    // ("Cannot reclaim this folder").
    return worktrees.find((worktree) =>
      !worktree.isBare
      && sameFolder(worktree.path, target)
      && normalizeBranchKey(worktree.branch) === expectedBranch
    ) ?? null;
  };

  /**
   * Whether a lane's folder is what an interrupted removal left behind: git
   * dropped its record of the worktree (a held file stopped
   * `git worktree remove` partway, or a path was too long for it) and the
   * folder stayed. Such a folder used to block reclaim for good, as "not the
   * lane worktree registered to this project".
   *
   * Only when every one of these holds: the folder is directly inside ADE's
   * worktrees folder, git lists no worktree there on any branch, no other
   * lane of this project points at it, and its `.git` is gone or points at
   * git metadata that no longer exists. A checkout git still knows about, or
   * one another lane owns, is never treated as leftover.
   */
  const isUnregisteredLeftoverOfLane = async (laneId: string, worktreePath: string): Promise<boolean> => {
    const target = normAbs(worktreePath);
    if (!isDirectlyInsideManagedWorktreesDir(target)) return false;
    const worktrees = await listGitWorktrees();
    if (worktrees.some((worktree) => !worktree.isBare && sameFolder(worktree.path, target))) return false;
    const others = db.all<{ worktree_path: string }>(
      "select worktree_path from lanes where project_id = ? and id != ?",
      [projectId, laneId],
    );
    if (others.some((other) => sameFolder(other.worktree_path, target))) return false;
    return !(await gitAdminDirStillExists(target));
  };

  const residualWorktreeCleanup = createWorktreeResidualCleanup({
    db,
    projectId,
    projectRoot,
    worktreesDir,
    canonicalWorktreesDir,
    logger,
    listGitWorktrees,
    isPendingWorktreeCreation: (worktreePath) => pendingWorktreeCreationPaths.has(normAbs(worktreePath)),
    removeWorktreeDirectory: removeWorktreeDirectoryWithRecovery,
  });

  const findGitWorktreeForBranch = async (branchRef: string): Promise<GitWorktreeInfo | null> => {
    const normalizedBranch = normalizeBranchKey(branchRef);
    if (!normalizedBranch) return null;
    const worktrees = await listGitWorktrees();
    return worktrees.find((wt) => !wt.isBare && normalizeBranchKey(wt.branch) === normalizedBranch) ?? null;
  };

  /**
   * Which of the repository's worktrees this project may claim as its lanes.
   *
   * `git worktree list` is repository-wide, and a project root can itself be a
   * linked worktree — WorktreeOpenDialog's "Open as a separate project instead"
   * opens one that way (`skipWorktreeGate`), and older projects were
   * grandfathered in. Run from such a root, the listing reports the repo's MAIN
   * checkout and every sibling project's worktree. Adopting those would hand
   * project B a lane row for project A's worktree, and a lane row is precisely
   * what every delete rail checks before removing a folder — so B could really
   * delete A's worktree, and reap A's chats along with it.
   *
   * A root checkout owns the whole repository. A project rooted at a linked
   * worktree owns only what lives under its own `.ade/worktrees`.
   */
  type WorktreeOwnershipScope = "repository" | "managed-only";

  const probeWorktreeOwnershipScope = async (): Promise<WorktreeOwnershipScope | null> => {
    // A root checkout's common dir is its own `.git`. A linked worktree's points
    // back into whichever checkout owns the repository. Asking git for the
    // top-level alongside it keeps the comparison entirely inside git's own
    // (symlink-resolved) path space, so a symlinked project root cannot
    // misclassify as `managed-only` and silently disable adoption and reaping.
    try {
      const combined = await runGit(
        ["rev-parse", "--path-format=absolute", "--show-toplevel", "--git-common-dir"],
        { cwd: projectRoot, timeoutMs: 10_000 },
      );
      if (combined.exitCode === 0) {
        const [topLevel, commonDir] = combined.stdout
          .split(/\r?\n/)
          .map((line) => line.trim())
          .filter((line) => line.length);
        if (topLevel && commonDir) {
          return isWithinDir(normAbs(topLevel), normAbs(commonDir)) ? "repository" : "managed-only";
        }
      }
    } catch {
      // Fall through: a bare repo has no top-level, so the combined probe fails
      // outright. The single-flag probe still answers, against ADE's own root.
    }

    try {
      const result = await runGit(
        ["rev-parse", "--path-format=absolute", "--git-common-dir"],
        { cwd: projectRoot, timeoutMs: 10_000 },
      );
      if (result.exitCode !== 0) return null;
      const rawCommonDir = result.stdout.split(/\r?\n/)[0]?.trim() ?? "";
      if (!rawCommonDir.length) return null;
      // No git-side top-level to compare against, so fall back to ADE's own
      // root — resolved, so the two sides still share a path space.
      return isWithinDir(canonicalProjectRoot, canonicalPath(rawCommonDir)) ? "repository" : "managed-only";
    } catch {
      return null;
    }
  };

  let cachedWorktreeOwnershipScope: WorktreeOwnershipScope | null = null;
  let inFlightWorktreeOwnershipProbe: Promise<WorktreeOwnershipScope | null> | null = null;

  /**
   * Memoized because it sits on the `lanes.list` hot path and a project root
   * cannot change identity for the life of the service — one `git rev-parse`
   * per service instance at most. An indeterminate probe (git missing, timeout)
   * is deliberately NOT cached and scopes down: skipping adoption for one call
   * is self-healing, adopting another project's worktree is not.
   */
  const resolveWorktreeOwnershipScope = async (): Promise<WorktreeOwnershipScope> => {
    if (cachedWorktreeOwnershipScope) return cachedWorktreeOwnershipScope;
    const probe = inFlightWorktreeOwnershipProbe ?? probeWorktreeOwnershipScope();
    inFlightWorktreeOwnershipProbe = probe;
    let resolved: WorktreeOwnershipScope | null = null;
    try {
      resolved = await probe;
    } finally {
      if (inFlightWorktreeOwnershipProbe === probe) inFlightWorktreeOwnershipProbe = null;
    }
    if (resolved) cachedWorktreeOwnershipScope = resolved;
    return resolved ?? "managed-only";
  };

  /**
   * A worktree this project owns outright: its own `.ade/worktrees/<dir>`.
   * Both sides are resolved so a symlinked project root does not make every
   * managed worktree look like it belongs to someone else.
   */
  const isPathUnderManagedWorktreesDir = (worktreePath: string): boolean => {
    const candidate = canonicalPath(worktreePath);
    return candidate !== canonicalWorktreesDir && isWithinDir(canonicalWorktreesDir, candidate);
  };

  /**
   * Every git worktree of this repository that no lane row claims yet. Bare
   * repos, the project root / primary checkout, and worktrees git has already
   * marked prunable are never candidates; neither is a worktree whose
   * `git worktree add` is still in flight (see `trackPendingWorktreeCreation`),
   * nor — when this project root is a linked worktree — anything outside this
   * project's own `.ade/worktrees` (see `resolveWorktreeOwnershipScope`).
   * Callers that already hold a `git worktree list` snapshot pass it in so the
   * lane-list repair block shells out to git exactly once.
   */
  const listUnregisteredWorktreeCandidates = async (
    prefetchedWorktrees?: GitWorktreeInfo[],
  ): Promise<GitWorktreeInfo[]> => {
    const worktrees = prefetchedWorktrees ?? await listGitWorktrees();
    const ownershipScope = await resolveWorktreeOwnershipScope();
    // Lane rows store whatever spelling ADE wrote at create time; git reports
    // the resolved one. Both spellings are indexed, because a claimed worktree
    // that reads as unregistered here is adopted a second time.
    const registeredPaths = new Set(
      db.all<{ worktree_path: string }>(
        "select worktree_path from lanes where project_id = ?",
        [projectId]
      ).flatMap((row) => [normAbs(row.worktree_path), canonicalPath(row.worktree_path)])
    );

    return worktrees
      .map((wt) => {
        const resolved = canonicalPath(wt.path);
        return resolved === wt.path ? wt : { ...wt, path: resolved };
      })
      .filter(
        (wt) =>
          !wt.isBare &&
          !wt.isPrunable &&
          !protectedRootPaths.has(wt.path) &&
          (ownershipScope === "repository" || isPathUnderManagedWorktreesDir(wt.path)) &&
          !registeredPaths.has(wt.path) &&
          !isPendingWorktreeCreation(wt.path, wt.branch)
      );
  };

  /**
   * Adopt every unregistered git worktree as a lane. ADE-created worktrees under
   * `.ade/worktrees` and worktrees the user created anywhere else are treated
   * identically: one worktree, one lane, one lane type.
   */
  const recoverManagedWorktreeRows = async (
    prefetchedWorktrees?: GitWorktreeInfo[],
  ): Promise<number> => {
    const candidates = await listUnregisteredWorktreeCandidates(prefetchedWorktrees);
    let recoveredCount = 0;
    const adoptedLaneIds: string[] = [];

    for (const candidate of candidates) {
      const worktreePath = normAbs(candidate.path);
      const branchRef = candidate.branch.trim();
      // A detached-HEAD worktree has no branch to bind a lane to.
      if (!branchRef) continue;
      // A create may have started after the candidate snapshot was taken.
      if (isPendingWorktreeCreation(worktreePath, branchRef)) continue;

      const existingPath = db.get<{ id: string }>(
        "select id from lanes where project_id = ? and worktree_path = ? limit 1",
        [projectId, worktreePath]
      );
      if (existingPath?.id) continue;

      const existingBranch = db.get<{ id: string }>(
        "select id from lanes where project_id = ? and branch_ref = ? limit 1",
        [projectId, branchRef]
      );
      if (existingBranch?.id) continue;

      const laneId = randomUUID();
      const now = new Date().toISOString();
      const displayName = inferLaneNameFromWorktree(candidate);
      const laneColor = allocateLaneColorForProject(laneId);
      // A worktree made by hand on a cloud computer that already holds a
      // lane stays a plain folder: the one-lane rule counts adopted lanes too.
      // Claimed and inserted in one synchronous step, like a create.
      let cloudLaneClaimed = false;
      try {
        cloudLaneClaimed = claimCloudLaneForInsert(laneId);
      } catch (error) {
        logger.info("laneService.cloud_computer_adoption_skipped", {
          projectRoot,
          worktreePath,
          reason: error instanceof Error ? error.message : String(error),
        });
        continue;
      }
      try {
        db.run(
          `
            insert into lanes(
              id, project_id, name, description, lane_type, base_ref, branch_ref, worktree_path,
              attached_root_path, is_edit_protected, color, icon, tags_json, status, created_at, archived_at
            )
            values(?, ?, ?, null, 'worktree', ?, ?, ?, null, 0, ?, null, null, 'active', ?, null)
          `,
          [laneId, projectId, displayName, defaultBaseRef, branchRef, worktreePath, laneColor, now]
        );
      } finally {
        // Inserted or not, the claim only covered the insert.
        releaseCloudLaneClaim(cloudLaneClaimed, laneId);
      }

      const row = getLaneRow(laneId);
      if (row) {
        upsertBranchProfileForRow(row, {
          branchRef,
          baseRef: defaultBaseRef,
        });
      }
      recoveredCount += 1;
      adoptedLaneIds.push(laneId);
    }

    if (recoveredCount > 0) {
      invalidateLanePathCaches();
      logger.info("laneService.recovered_managed_worktrees", {
        projectRoot,
        count: recoveredCount,
      });
      // The Lanes page and the Work list re-read only on a lane event, and an
      // adoption used to send none (live pass 15: a CLI-made lane, adopted
      // here mid-create, was missing for 10 minutes). No toast: an adopted
      // row can be a raced copy that its create folds away a moment later.
      announceLaneSetChanged(adoptedLaneIds);
    }
    return recoveredCount;
  };

  /**
   * Drop lane rows whose worktree no longer exists. This is the mirror image of
   * adoption: a worktree removed outside ADE (`git worktree remove`, or a lane
   * deleted from another machine) stops being a lane here too.
   *
   * Deliberately conservative — it touches nothing on disk and never runs git:
   *
   * - the caller must hand in a `git worktree list` snapshot that actually
   *   succeeded, so a failing git binary can never mass-delete lanes;
   * - both signals must agree (git no longer registers the path AND the
   *   directory is gone) — a worktree git still lists, even as prunable, is
   *   left alone;
   * - archived lanes are never reaped: `archiveAndReclaim` removes the folder
   *   on purpose and keeps the row, branch, and chats;
   * - lanes with an in-flight create / delete / reclaim are skipped, because
   *   their path is legitimately absent mid-operation;
   * - only rows this project owns are eligible. The rows themselves are already
   *   project-scoped (they come from `lanes where project_id = ?`), but under
   *   `managed-only` ownership the `git worktree list` those rows are checked
   *   against spans sibling projects, so a row pointing outside this project's
   *   `.ade/worktrees` is left alone rather than judged by a listing that does
   *   not speak for it.
   */
  const removeVanishedWorktreeLanes = (
    worktrees: GitWorktreeInfo[],
    ownershipScope: WorktreeOwnershipScope,
  ): number => {
    // A git worktree list that does not even contain the repository itself is
    // not a trustworthy picture of the world (unreachable repo root, mocked or
    // truncated output). Deleting rows from it would be data loss.
    const registeredPaths = new Set(worktrees.filter((wt) => !wt.isBare).map((wt) => canonicalPath(wt.path)));
    const repoRootRegistered =
      registeredPaths.has(canonicalProjectRoot) || registeredPaths.has(canonicalPrimaryWorktreePath);
    if (!repoRootRegistered) return 0;
    if (!fs.existsSync(normalizedProjectRoot)) return 0;

    const rows = db.all<{ id: string; name: string; color: string | null; worktree_path: string; branch_ref: string }>(
      `
        select id, name, color, worktree_path, branch_ref
        from lanes
        where project_id = ?
          and lane_type != 'primary'
          and status != 'archived'
      `,
      [projectId],
    );

    const removed: Array<{ id: string; name: string; color: string | null }> = [];
    try {
      for (const row of rows) {
        // `normAbs("")` is the process cwd, so the emptiness check has to happen
        // on the stored value rather than the normalised one.
        const storedPath = (row.worktree_path ?? "").trim();
        if (!storedPath.length) continue;
        const worktreePath = canonicalPath(storedPath);
        if (protectedRootPaths.has(worktreePath) || protectedRootPaths.has(normAbs(storedPath))) continue;
        if (ownershipScope === "managed-only" && !isPathUnderManagedWorktreesDir(worktreePath)) continue;
        if (registeredPaths.has(worktreePath)) continue;
        if (isPendingWorktreeCreation(worktreePath, row.branch_ref)) continue;
        if (laneReclaimInFlight.has(row.id)) continue;
        if (deleteProgressByLaneId.get(row.id)?.overallStatus === "running") continue;
        // Either spelling still being on disk means the worktree is not gone.
        if (fs.existsSync(worktreePath) || fs.existsSync(normAbs(storedPath))) continue;

        // Same ordering as the user-initiated delete: read the proof file paths
        // before the rows go, unlink only after the transaction commits, so a
        // rollback cannot leave files deleted out from under surviving rows.
        // Without this the reap orphans every proof artifact the lane wrote.
        const laneArtifactFiles = collectLaneArtifactFilePaths(row.id);
        const laneSessionFiles = collectLaneSessionFiles(row.id);
        db.run("begin immediate");
        try {
          cleanupLaneDatabaseRows(row.id);
          db.run("commit");
        } catch (error) {
          try {
            db.run("rollback");
          } catch {
            // surface the original error below
          }
          throw error;
        }
        removed.push({ id: row.id, name: row.name, color: row.color });
        removeLaneArtifactFiles(row.id, laneArtifactFiles);
        removeLaneSessionFiles(row.id, laneSessionFiles);
      }
    } finally {
      // Row deletions commit one at a time, so a mid-loop failure leaves earlier
      // rows already gone. Announcing in `finally` keeps the caches and the
      // lane-deleted events consistent with what the database actually says.
      if (removed.length > 0) {
        invalidateLanePathCaches();
        logger.info("laneService.removed_vanished_worktree_lanes", {
          projectRoot,
          count: removed.length,
        });
        for (const lane of removed) {
          broadcastLifecycleEvent({
            type: "lane-deleted",
            laneId: lane.id,
            laneName: lane.name,
            color: lane.color,
          });
        }
      }
    }
    return removed.length;
  };

  /**
       * Fold a duplicate lane's user-visible data onto the keeper, then cascade the
       * duplicate row away. Sessions (and their session-scoped Linear and GitHub
       * links), branch profiles, the lane's primary Linear issue, and
       * additional Linear issue links are all re-pointed first so nothing the user
       * attached to the soon-to-be-deleted row is lost. The caller MUST run this
       * inside a transaction (both call sites already hold `begin immediate`) and
       * the keeper row must already exist. Shared by the create/recover dedupe
       * repair and the create-path raced-adoption absorb.
   */
  const mergeDuplicateLaneInto = (keeperId: string, duplicateId: string): void => {
    // Sessions and their session-scoped Linear links follow the lane.
    db.run("update claude_sessions set lane_id = ? where lane_id = ?", [keeperId, duplicateId]);
    db.run("update terminal_sessions set lane_id = ? where lane_id = ?", [keeperId, duplicateId]);
    // A deleted chat of the absorbed lane still reopens in place, in the keeper.
    db.run("update deleted_chats set lane_id = ? where lane_id = ?", [keeperId, duplicateId]);
    db.run("update session_linear_issues set lane_id = ? where lane_id = ? and project_id = ?", [
      keeperId,
      duplicateId,
      projectId,
    ]);
    db.run("update session_github_issues set lane_id = ? where lane_id = ? and project_id = ?", [
      keeperId,
      duplicateId,
      projectId,
    ]);
    db.run("update session_jira_issues set lane_id = ? where lane_id = ? and project_id = ?", [
      keeperId,
      duplicateId,
      projectId,
    ]);
    db.run(
      `delete from lane_branch_profiles
       where lane_id = ? and project_id = ?
         and exists (
           select 1 from lane_branch_profiles keeper
           where keeper.lane_id = ? and keeper.project_id = ?
             and keeper.normalized_branch_ref = lane_branch_profiles.normalized_branch_ref
         )`,
      [duplicateId, projectId, keeperId, projectId],
    );
    db.run("update lane_branch_profiles set lane_id = ? where lane_id = ? and project_id = ?", [
      keeperId,
      duplicateId,
      projectId,
    ]);
    // Primary Linear issue: a lane holds at most one (`lane_linear_issues` is
    // keyed by lane). Keep the keeper's if it already has one; otherwise adopt
    // the duplicate's.
    const keeperHasPrimaryIssue = db.get<{ one: number }>(
      "select 1 as one from lane_linear_issues where lane_id = ? and project_id = ? limit 1",
      [keeperId, projectId],
    );
    if (keeperHasPrimaryIssue) {
      db.run("delete from lane_linear_issues where lane_id = ? and project_id = ?", [duplicateId, projectId]);
    } else {
      db.run("update lane_linear_issues set lane_id = ? where lane_id = ? and project_id = ?", [
        keeperId,
        duplicateId,
        projectId,
      ]);
    }
    // Additional Linear links are unique per (issue, role), so dedupe on both —
    // dropping only the duplicate's links the keeper already carries for the
    // same issue AND role, and migrating the rest.
    db.run(
      `delete from lane_linear_issue_links
       where lane_id = ? and project_id = ?
         and exists (
           select 1 from lane_linear_issue_links keeper
           where keeper.lane_id = ? and keeper.project_id = ?
             and keeper.issue_id = lane_linear_issue_links.issue_id
             and keeper.role = lane_linear_issue_links.role
         )`,
      [duplicateId, projectId, keeperId, projectId],
    );
    db.run("update lane_linear_issue_links set lane_id = ? where lane_id = ? and project_id = ?", [
      keeperId,
      duplicateId,
      projectId,
    ]);
    // The lane's Apple simulator binding follows the keeper too. `lane_id` is
    // the table's primary key, so keep the keeper's binding when it already has
    // one and only adopt the duplicate's otherwise. Without this the duplicate's
    // row is dropped by the cleanup below and the keeper forgets its simulator,
    // so a later lane delete never releases the device.
    const keeperHasAppleDevice = db.get<{ one: number }>(
      "select 1 as one from lane_apple_devices where lane_id = ? limit 1",
      [keeperId],
    );
    if (keeperHasAppleDevice) {
      // Both lanes had a device. The keeper's stays; the duplicate's is deleted,
      // not just forgotten — a dropped row with its simulator left on disk is
      // exactly how a device leaks. This runs inside the caller's transaction,
      // so the delete waits until it has settled and checks again then: a
      // rollback brings the row back, and a udid another lane holds (the keeper
      // included) is never touched.
      const orphan = readLaneAppleDeviceRecord(db, duplicateId);
      db.run("delete from lane_apple_devices where lane_id = ?", [duplicateId]);
      if (orphan && process.platform === "darwin") {
        setTimeout(() => {
          try {
            if (readLaneAppleDeviceRecord(db, duplicateId)) return;
            if (anotherLaneHoldsUdid(db, orphan.device.udid, duplicateId)) return;
          } catch (error) {
            // A read that failed says nothing; nothing is deleted on a guess.
            logger.warn("lane.merge.apple_device_check_failed", {
              laneId: duplicateId,
              error: error instanceof Error ? error.message : String(error),
            });
            return;
          }
          void endLaneDeviceOnDisk({
            device: orphan.device,
            adeInstalledBundleIds: orphan.adeInstalledBundleIds,
            run: runAppleCommand,
            powerOff: bareSimulatorPowerOff(runAppleCommand),
            stillFree: () => {
              try {
                return !readLaneAppleDeviceRecord(db, duplicateId)
                  && !anotherLaneHoldsUdid(db, orphan.device.udid, duplicateId);
              } catch {
                return false;
              }
            },
            logger,
          }).then((ended) => {
            // The duplicate's row is gone, so nothing retries this; say what is left.
            if (!ended.complete) {
              logger.warn("lane.merge.apple_device_left", {
                laneId: duplicateId,
                udid: orphan.device.udid,
                remainingBundleIds: ended.remainingBundleIds,
              });
            }
          }, (error: unknown) => {
            logger.warn("lane.merge.apple_device_left", {
              laneId: duplicateId,
              udid: orphan.device.udid,
              error: error instanceof Error ? error.message : String(error),
            });
          });
        }, 0);
      }
    } else {
      db.run("update lane_apple_devices set lane_id = ? where lane_id = ?", [keeperId, duplicateId]);
    }
    // The lane's Android AVD follows the same rule: the keeper keeps its own,
    // or adopts the duplicate's. A duplicate AVD that loses is deleted on disk
    // once the transaction has settled, and only while no lane holds it.
    const androidRepo = sqlAndroidLaneDeviceRepo(db);
    const duplicateAndroid = androidRepo.get(duplicateId);
    if (duplicateAndroid && androidRepo.get(keeperId)) {
      androidRepo.forgetLane(duplicateId);
      setTimeout(() => settleMergedAndroidDevice(androidRepo, duplicateAndroid, logger), 0);
    } else if (duplicateAndroid) {
      androidRepo.moveLane(duplicateId, keeperId);
    }
    // Android extra devices are keyed by AVD name, as Apple's by udid: the
    // keeper takes all of them.
    androidRepo.moveExtras(duplicateId, keeperId);
    // Extra devices (`device-create --extra`) are keyed by udid, so the
    // keeper takes all of them; left behind, the cleanup pass would delete
    // them as belonging to an ended lane.
    db.run("update lane_apple_extra_devices set lane_id = ? where lane_id = ?", [keeperId, duplicateId]);
    // Everything else lane-scoped on the duplicate cascades away. The duplicate
    // is a create/recover race artifact, not a lane the user made, and its
    // sessions now belong to the keeper — so its tombstone preserves whatever
    // code movement did not migrate without counting a second lane created.
    cleanupLaneDatabaseRows(duplicateId, { tombstoneMode: "absorbed" });
  };

  /**
   * Remove duplicate lane rows that share a managed worktree path. These are
   * artifacts of the create/recover race: a lanes.list adopted a half-created
   * worktree before the creating call inserted its own row. The keeper is the
   * row whose id matches the suffix embedded in the worktree directory name
   * (the lane that actually created the worktree — see `worktreeDirSuffix`),
   * falling back to the oldest row. Each duplicate is folded into the keeper
   * via `mergeDuplicateLaneInto`, so no user-visible data is lost.
   */
  const repairDuplicateManagedWorktreeLanes = (): void => {
    const rows = db.all<{ id: string; worktree_path: string; created_at: string }>(
      `
        select id, worktree_path, created_at
        from lanes
        where project_id = ? and lane_type != 'primary' and status != 'archived'
      `,
      [projectId]
    );

    const groups = new Map<string, { id: string; worktree_path: string; created_at: string }[]>();
    for (const row of rows) {
      const pathKey = normAbs(row.worktree_path);
      if (!pathKey.length) continue;
      const group = groups.get(pathKey) ?? [];
      group.push(row);
      groups.set(pathKey, group);
    }

    let removedCount = 0;
    const mergedLaneIds: string[] = [];
    for (const [pathKey, group] of groups) {
      if (group.length < 2) continue;
      // Never dedupe under an in-flight create; the row set is still settling.
      if (pendingWorktreeCreationPaths.has(pathKey)) continue;

      const sorted = [...group].sort(
        (a, b) => a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id)
      );
      const dirSuffix = worktreeDirSuffix(pathKey);
      const keeper =
        sorted.find((row) => dirSuffix.length > 0 && row.id.startsWith(dirSuffix)) ?? sorted[0];

      for (const duplicate of sorted) {
        if (duplicate.id === keeper.id) continue;
        db.run("begin immediate");
        try {
          mergeDuplicateLaneInto(keeper.id, duplicate.id);
          db.run("commit");
          removedCount += 1;
          mergedLaneIds.push(duplicate.id, keeper.id);
        } catch (error) {
          try {
            db.run("rollback");
          } catch {
            // surface the original error below
          }
          throw error;
        }
      }
    }

    if (removedCount > 0) {
      invalidateLanePathCaches();
      logger.info("laneService.repaired_duplicate_worktree_lanes", {
        projectRoot,
        count: removedCount,
      });
      announceLaneSetChanged(mergedLaneIds);
    }
  };

  /**
   * A lane row came or went without a person doing it (an adoption, a raced
   * copy folded into its keeper): every lane list re-reads. `lanes-invalidated`
   * names no transition, so no toast claims one.
   */
  function announceLaneSetChanged(laneIds: readonly string[]): void {
    for (const laneId of new Set(laneIds)) {
      broadcastLifecycleEvent({ type: "lanes-invalidated", laneId, laneName: "" });
    }
  }

  /** Look up the active (non-archived) primary lane. */
  const getActivePrimaryLane = (): { id: string; branch_ref: string } | undefined => {
    return db.get<{ id: string; branch_ref: string }>(
      "select id, branch_ref from lanes where project_id = ? and lane_type = 'primary' and status != 'archived' order by created_at asc, id asc limit 1",
      [projectId],
    ) ?? undefined;
  };

  const ensurePrimaryLane = async (): Promise<void> => {
    const existing = db.get<{ id: string; color: string | null }>(
      "select id, color from lanes where project_id = ? and lane_type = 'primary' and status != 'archived' limit 1",
      [projectId]
    );
    if (existing?.id) {
      // Backfill: primaries created before the colour was reserved stored NULL.
      // The Work sidebar normalises that at render time, but the Lanes tab, the
      // lane combobox, and iOS all read `lane.color` raw — so without this the
      // same lane is purple on one surface and grey on another. Repairing at
      // the source is what makes "Primary is always ADE purple" true everywhere
      // rather than true in one pane. Idempotent, so it costs nothing on the
      // overwhelmingly common already-correct path.
      if (!existing.color) {
        db.run("update lanes set color = ? where id = ?", [PRIMARY_LANE_COLOR, existing.id]);
        invalidateLanePathCaches();
      }
      return;
    }

    const laneId = randomUUID();
    const now = new Date().toISOString();
    const branchRef = await detectBranchRef(primaryWorktreePath, defaultBaseRef);
    db.run(
      `
        insert into lanes(
          id, project_id, name, description, lane_type, base_ref, branch_ref, worktree_path,
          attached_root_path, is_edit_protected, color, icon, tags_json, status, created_at, archived_at
        )
        values(?, ?, ?, ?, 'primary', ?, ?, ?, null, 1, ?, null, null, 'active', ?, null)
      `,
      // Primary does NOT draw from the allocation pool: its colour is reserved
      // ADE purple in every project on every machine, which is what makes it the
      // one lane colour worth memorising (see `PRIMARY_LANE_COLOR`).
      [laneId, projectId, "Primary", "Main repository workspace", defaultBaseRef, branchRef, primaryWorktreePath, PRIMARY_LANE_COLOR, now]
    );
    invalidateLanePathCaches();
  };

  /**
   * The primary checkout's HEAD file as of the last branch read. Every lane
   * list asks which branch the primary is on; while HEAD is the same file,
   * unchanged, and the lane row still names the branch read then, the answer
   * cannot have changed, and the list skips a git process (about 25 ms on
   * Windows). A checkout, branch rename or detach rewrites HEAD.
   */
  let primaryHeadSeenKey: string | null = null;
  const primaryHeadFileKey = (worktreePath: string): string | null => {
    try {
      const dotGit = path.join(worktreePath, ".git");
      let gitDir = dotGit;
      if (!fs.statSync(dotGit).isDirectory()) {
        const pointer = /^gitdir:\s*(.+)$/m.exec(fs.readFileSync(dotGit, "utf8"))?.[1]?.trim();
        if (!pointer) return null;
        gitDir = path.resolve(worktreePath, pointer);
      }
      const head = fs.statSync(path.join(gitDir, "HEAD"), { bigint: true });
      return `${head.ino}:${head.size}:${head.mtimeNs}`;
    } catch {
      return null;
    }
  };

  const syncPrimaryLaneBranchRef = async (): Promise<void> => {
    const primary = db.get<{
      id: string;
      worktree_path: string;
      base_ref: string;
      branch_ref: string;
    }>(
      `
        select id, worktree_path, base_ref, branch_ref
        from lanes
        where project_id = ? and lane_type = 'primary' and status != 'archived'
        limit 1
      `,
      [projectId]
    );
    if (!primary) return;

    // Taken before git runs: a HEAD written during the read changes the key,
    // so the next list reads again.
    const headKey = primaryHeadFileKey(primary.worktree_path);
    const seenKey = headKey ? `${primary.worktree_path}|${primary.branch_ref}|${headKey}` : null;
    if (seenKey && seenKey === primaryHeadSeenKey) return;
    let detectedBranchRef: string | null = null;
    const fsHead = await readHeadSymbolicRefViaFs(primary.worktree_path);
    if (fsHead.status === "ok") {
      primaryHeadSeenKey = seenKey;
      detectedBranchRef = branchNameFromHeadRef(fsHead.ref);
    } else if (fsHead.status === "detached") {
      primaryHeadSeenKey = seenKey;
      return;
    } else {
      const branchRes = await runGit(["rev-parse", "--symbolic-full-name", "HEAD"], {
        cwd: primary.worktree_path,
        timeoutMs: 8_000
      });
      if (branchRes.exitCode !== 0) return;
      primaryHeadSeenKey = seenKey;
      detectedBranchRef = branchNameFromHeadRef(branchRes.stdout);
    }
    if (!detectedBranchRef || detectedBranchRef === "HEAD" || detectedBranchRef === primary.branch_ref) return;

    db.run(
      "update lanes set branch_ref = ? where id = ? and project_id = ?",
      [detectedBranchRef, primary.id, projectId]
    );
    primaryHeadSeenKey = headKey ? `${primary.worktree_path}|${detectedBranchRef}|${headKey}` : null;
    const row = getLaneRow(primary.id);
    if (row) {
      upsertBranchProfileForRow(row, {
        branchRef: detectedBranchRef,
        baseRef: primary.base_ref,
        lastCheckedOutAt: new Date().toISOString(),
      });
    }
    invalidateLaneListCache();
  };

  const branchHistory = createLaneBranchHistoryObserver<LaneRow>({
    db,
    projectId,
    projectRoot,
    defaultBaseRef,
    logger,
    getLaneRow,
    hasBranchProfile: (laneId, branchRef) => Boolean(getBranchProfileRow(laneId, branchRef)),
    recordBranchProfile: (row, visit) => {
      upsertBranchProfileForRow(row, {
        branchRef: visit.branchRef,
        baseRef: row.base_ref,
        sourceBranchRef: row.branch_ref,
        lastCheckedOutAt: new Date(visit.lastVisitedAtMs).toISOString(),
      });
    },
  });

  /**
   * The branch a lane compares against: its open PR's base branch, else the
   * project's default branch. The primary lane keeps its recorded base (its
   * status compares against its upstream instead).
   */
  const compareBaseForRow = (row: Pick<LaneRow, "id" | "lane_type" | "base_ref" | "branch_ref">): string =>
    row.lane_type === "primary"
      ? row.base_ref
      : readLaneCompareBase({ db, projectId, laneId: row.id, branchRef: row.branch_ref, defaultBranch: defaultBaseRef });

  const repairLegacyPrimaryBaseRootLanes = (): void => {
    const normalizedDefaultBaseRef = defaultBaseRef.trim();
    if (!normalizedDefaultBaseRef.length) return;
    const repairCount = Number(
      db.get<{ count: number }>(
        `
          select count(1) as count
          from lanes l
          where l.project_id = ?
            and l.lane_type = 'worktree'
            and l.status != 'archived'
            and l.branch_ref like 'ade/%'
            and trim(coalesce(l.base_ref, '')) != ?
            and not exists (
              select 1
              from pull_requests pr
              where pr.project_id = l.project_id
                and pr.lane_id = l.id
                and pr.state in ('open', 'draft')
                and pr.detached_at is null
            )
        `,
        [projectId, normalizedDefaultBaseRef],
      )?.count ?? 0,
    );
    if (repairCount <= 0) return;
    db.run(
      `
        update lanes
        set base_ref = ?
        where project_id = ?
          and lane_type = 'worktree'
          and status != 'archived'
          and branch_ref like 'ade/%'
          and trim(coalesce(base_ref, '')) != ?
          and not exists (
            select 1
            from pull_requests pr
            where pr.project_id = lanes.project_id
              and pr.lane_id = lanes.id
              and pr.state in ('open', 'draft')
              and pr.detached_at is null
          )
      `,
      [normalizedDefaultBaseRef, projectId, normalizedDefaultBaseRef],
    );
    invalidateLaneListCache();
  };

  const createLaneStatusResolver = async (args: {
    rows: LaneRow[];
    rowsById: Map<string, LaneRow>;
    includeStatus: boolean;
    logContext: string;
    /** Serve a remembered status no older than this instead of re-reading git. */
    statusMaxAgeMs?: number;
    /** Set to the oldest remembered status this resolver served, if any. */
    servedRememberedAt?: { value: number | null };
  }): Promise<{
    resolveWorktreeAvailable: (row: LaneRow) => Promise<boolean>;
    resolveStatus: (laneId: string) => Promise<LaneStatus>;
  }> => {
    const statusCache = new Map<string, LaneStatus>();
    const worktreeAvailabilityCache = new Map<string, boolean>();
    // In-flight maps make the resolver safe to drive concurrently: without
    // them two overlapping calls for the same lane both miss the value cache
    // and both spawn the same git probes. Every caller still observes exactly
    // the value the single underlying probe produced.
    const worktreeAvailabilityInFlight = new Map<string, Promise<boolean>>();
    const statusInFlight = new Map<string, Promise<LaneStatus>>();
    const resolveWorktreeAvailable = async (row: LaneRow): Promise<boolean> => {
      const cached = worktreeAvailabilityCache.get(row.id);
      if (cached != null) return cached;
      const inFlight = worktreeAvailabilityInFlight.get(row.id);
      if (inFlight) return await inFlight;
      const probe = (async () => {
        const available = await isExpectedGitWorktreeRootCached(row.worktree_path);
        worktreeAvailabilityCache.set(row.id, available);
        return available;
      })();
      worktreeAvailabilityInFlight.set(row.id, probe);
      try {
        return await probe;
      } finally {
        worktreeAvailabilityInFlight.delete(row.id);
      }
    };

    const computeResolvedStatus = async (laneId: string): Promise<LaneStatus> => {
      const row = args.rowsById.get(laneId);
      if (!row) return DEFAULT_LANE_STATUS;
      // A lane compares against its open PR's base branch, else the project's
      // default branch. The primary lane compares against its upstream below.
      const compareBase = compareBaseForRow(row);
      const statusInputs = [row.worktree_path, row.branch_ref, compareBase, row.lane_type].join("\0");
      const maxAgeMs = args.statusMaxAgeMs ?? 0;
      if (maxAgeMs > 0) {
        const remembered = recentLaneStatus.get(laneId);
        if (remembered && remembered.inputs === statusInputs && Date.now() - remembered.at <= maxAgeMs) {
          const status = cloneLaneStatus(remembered.status);
          statusCache.set(laneId, status);
          if (args.servedRememberedAt) {
            args.servedRememberedAt.value = Math.min(args.servedRememberedAt.value ?? remembered.at, remembered.at);
          }
          return status;
        }
      }
      const computedAt = Date.now();
      const worktreeAvailable = await resolveWorktreeAvailable(row);
      if (!worktreeAvailable) {
        const status = cloneLaneStatus(DEFAULT_LANE_STATUS);
        statusCache.set(laneId, status);
        return status;
      }
      let baseRef = compareBase;
      let compareBaseName = branchNameFromLaneRef(compareBase);

      // The primary lane compares against its upstream tracking ref instead of
      // base_ref (which equals branchRef, giving 0 behind).
      if (row.lane_type === "primary") {
        // A ref SHA like any other: the repo cache keeps it for one refresh's
        // window and drops it on any git write.
        const upstreamRes = await runGitRepoCached(
          ["rev-parse", "--verify", `${row.branch_ref}@{upstream}`],
          { cwd: row.worktree_path, timeoutMs: 5_000 },
          { key: `rev-parse:${row.worktree_path}:${row.branch_ref}@{upstream}`, cacheClass: "volatile" },
        );
        if (upstreamRes.exitCode === 0 && upstreamRes.stdout.trim()) {
          baseRef = upstreamRes.stdout.trim();
          compareBaseName = branchNameFromLaneRef(row.branch_ref);
        } else {
          const originSha = await readRefShaViaFs(row.worktree_path, `origin/${row.branch_ref}`);
          if (originSha) {
            baseRef = originSha;
            compareBaseName = branchNameFromLaneRef(row.branch_ref);
          } else {
            const originRes = await runGit(
              ["rev-parse", "--verify", `origin/${row.branch_ref}`],
              { cwd: row.worktree_path, timeoutMs: 5_000 }
            );
            if (originRes.exitCode === 0 && originRes.stdout.trim()) {
              baseRef = originRes.stdout.trim();
              compareBaseName = branchNameFromLaneRef(row.branch_ref);
            }
          }
        }
      }

      // `resolveWorktreeAvailable` above already ran the identical
      // `rev-parse --show-toplevel` probe for this worktree and returned true,
      // so computeLaneStatus must not spawn it a second time.
      const status = await computeServiceLaneStatus(row.worktree_path, baseRef, row.branch_ref, {
        worktreeRootVerified: true,
      });
      if (compareBaseName) status.compareBase = compareBaseName;
      statusCache.set(laneId, status);
      recentLaneStatus.set(laneId, { status: cloneLaneStatus(status), at: computedAt, inputs: statusInputs });
      return status;
    };

    const resolveStatus = async (laneId: string): Promise<LaneStatus> => {
      const cached = statusCache.get(laneId);
      if (cached) return cached;
      const inFlight = statusInFlight.get(laneId);
      if (inFlight) return await inFlight;
      const compute = computeResolvedStatus(laneId);
      statusInFlight.set(laneId, compute);
      try {
        return await compute;
      } finally {
        statusInFlight.delete(laneId);
      }
    };

    return { resolveWorktreeAvailable, resolveStatus };
  };

  const buildLaneList = async (
    {
      includeArchived = false,
      includeStatus = true,
      statusMaxAgeMs = 0,
      servedRememberedAt,
    }: ListLanesArgs & { statusMaxAgeMs?: number; servedRememberedAt?: { value: number | null } } = {},
    readEpoch?: { value: number },
  ): Promise<LaneSummary[]> => {
    // Best-effort primary lane bootstrap -- failures should not block listing.
    try {
      await ensurePrimaryLane();
    } catch (err) {
      logger.warn("laneService.ensurePrimaryLane_failed", { error: err instanceof Error ? err.message : String(err) });
    }
    try {
      await syncPrimaryLaneBranchRef();
    } catch (err) {
      logger.warn("laneService.syncPrimaryLaneBranchRef_failed", { error: err instanceof Error ? err.message : String(err) });
    }
    try {
      repairLegacyPrimaryBaseRootLanes();
    } catch (err) {
      logger.warn("laneService.repairLegacyPrimaryBaseRootLanes_failed", { error: err instanceof Error ? err.message : String(err) });
    }
    // Not awaited: removing a leftover lane folder can take minutes (hundreds
    // of thousands of files on Windows, or a folder another process holds),
    // and every lane list, on this machine and on each one reading it
    // remotely, waited for it. On Windows that made remote lane lists time out
    // and the Work tab say a connected machine sent no chats. The list never
    // needs it: a leftover folder is not a git worktree, and the sweep runs
    // one at a time.
    void residualWorktreeCleanup.retry().catch((err: unknown) => {
      logger.warn("laneService.residualWorktreeCleanup_failed", { error: err instanceof Error ? err.message : String(err) });
    });
    if (!noRepository) {
      try {
        // One `git worktree list` feeds both directions of the reconcile: adopt
        // worktrees that have no lane, drop lanes whose worktree is gone. If git
        // fails, neither runs — reaping on a failed listing would delete every
        // lane in the project.
        const gitWorktrees = await listGitWorktrees();
        canonicalPathPass = new Map();
        try {
          await recoverManagedWorktreeRows(gitWorktrees);
          removeVanishedWorktreeLanes(gitWorktrees, await resolveWorktreeOwnershipScope());
        } finally {
          canonicalPathPass = null;
        }
      } catch (err) {
        logger.warn("laneService.reconcileWorktreeLanes_failed", { error: err instanceof Error ? err.message : String(err) });
      }
    }
    try {
      repairDuplicateManagedWorktreeLanes();
    } catch (err) {
      logger.warn("laneService.repairDuplicateManagedWorktreeLanes_failed", { error: err instanceof Error ? err.message : String(err) });
    }
    try {
      backfillLaneBranchProfiles();
    } catch (err) {
      logger.warn("laneService.backfillLaneBranchProfiles_failed", { error: err instanceof Error ? err.message : String(err) });
    }

    // Every repair above mutates lane state and invalidates as it goes, and
    // nothing below it has read a lane row yet — so this, not entry into the
    // function, is the epoch this build's data belongs to. Re-stamping the
    // in-flight entry keeps joiners on this build rather than starting a second
    // one over a change this build has already absorbed.
    const buildEpoch = laneListEpoch;
    if (readEpoch) readEpoch.value = buildEpoch;

    const cacheKey = `arch:${includeArchived ? 1 : 0}|status:${includeStatus ? 1 : 0}`;
    const cached = laneListCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.rows.map(cloneLaneSummary);
    }
    // A build allowed to serve remembered statuses is never published to the
    // exact cache above, so an exact caller cannot be handed its numbers.
    const servesRemembered = includeStatus && statusMaxAgeMs > 0;

    const rows = getAllLaneRows(includeArchived);
    const contextRows = getAllLaneRows(true);
    const rowsById = new Map(contextRows.map((row) => [row.id, row] as const));

    // Fetch all lane_linear_issues in a single query and build a map keyed by
    // lane_id (latest by updated_at) — avoids an N+1 in the loop below.
    const linearIssueByLaneId = new Map<string, LaneLinearIssue>();
    try {
      const linearRows = db.all<LaneLinearIssueRow>(
        `
          select *
          from lane_linear_issues
          where project_id = ?
          order by updated_at desc
        `,
        [projectId],
      );
      for (const linearRow of linearRows) {
        if (!linearRow?.lane_id || linearIssueByLaneId.has(linearRow.lane_id)) continue;
        const parsed = parseLaneLinearIssueJson(linearRow.issue_json ?? null);
        if (parsed) linearIssueByLaneId.set(linearRow.lane_id, parsed);
      }
    } catch {
      // Non-fatal — fall back to empty map (per-lane lookup absent).
    }

    const linearIssueLinksByLaneId = new Map<string, LaneLinearIssueLink[]>();
    try {
      const linkRows = db.all<LaneLinearIssueLinkRow>(
        `
          select *
          from lane_linear_issue_links
          where project_id = ?
          order by
            case role when 'primary' then 0 when 'worked' then 1 when 'referenced' then 2 else 3 end,
            updated_at desc
        `,
        [projectId],
      );
      for (const linkRow of linkRows) {
        if (!linkRow?.lane_id) continue;
        const parsed = parseLaneLinearIssueLink(linkRow);
        if (!parsed) continue;
        const list = linearIssueLinksByLaneId.get(linkRow.lane_id) ?? [];
        if (!list.some((entry) => entry.issue.id === parsed.issue.id && entry.role === parsed.role)) {
          list.push(parsed);
        }
        linearIssueLinksByLaneId.set(linkRow.lane_id, list);
      }
    } catch {
      // Non-fatal — linked issue metadata is additive.
    }

    const githubIssueLinksByLaneId = new Map<string, LaneGitHubIssueLink[]>();
    try {
      const githubRows = db.all<SessionGitHubIssueLinkRow>(
        `
          select *
          from session_github_issues
          where project_id = ?
            and lane_id is not null
          order by updated_at desc
        `,
        [projectId],
      );
      for (const githubRow of githubRows) {
        const link = laneGitHubIssueLinkFromSession(parseSessionGitHubIssueLink(githubRow));
        if (!link) continue;
        const list = githubIssueLinksByLaneId.get(link.laneId) ?? [];
        list.push(link);
        githubIssueLinksByLaneId.set(link.laneId, list);
      }
    } catch {
      // Non-fatal — linked issue metadata is additive.
    }

    const jiraIssueLinksByLaneId = new Map<string, LaneJiraIssueLink[]>();
    try {
      const jiraRows = db.all<SessionJiraIssueLinkRow>(
        `
          select *
          from session_jira_issues
          where project_id = ?
            and lane_id is not null
          order by updated_at desc
        `,
        [projectId],
      );
      for (const jiraRow of jiraRows) {
        const link = laneJiraIssueLinkFromSession(parseSessionJiraIssueLink(jiraRow));
        if (!link) continue;
        const list = jiraIssueLinksByLaneId.get(link.laneId) ?? [];
        list.push(link);
        jiraIssueLinksByLaneId.set(link.laneId, list);
      }
    } catch {
      // Non-fatal — linked issue metadata is additive.
    }

    const { resolveWorktreeAvailable, resolveStatus } = await createLaneStatusResolver({
      rows,
      rowsById,
      includeStatus,
      logContext: "lane_list",
      statusMaxAgeMs: servesRemembered ? statusMaxAgeMs : 0,
      servedRememberedAt,
    });

    // Warm the resolver's caches with bounded concurrency before the ordered
    // build below. Every lane's status is an independent read-only git probe,
    // so resolving them one-at-a-time only serialized process startup: on
    // Windows each `git.exe` launch costs ~35-100 ms and a project with dozens
    // of lanes spent 20+ s here, on the same event loop that drives phone
    // sync. The serial loop that follows is unchanged — it now finds every
    // value already cached and issues no git of its own, so ordering, error
    // handling, snapshot writes, and results are identical.
    if (includeStatus && rows.length > 0) {
      const queue = rows.slice();
      const workerCount = Math.min(LANE_STATUS_PREWARM_CONCURRENCY, queue.length);
      await Promise.all(
        Array.from({ length: workerCount }, async () => {
          for (;;) {
            const row = queue.shift();
            if (!row) return;
            try {
              if (await resolveWorktreeAvailable(row)) {
                await resolveStatus(row.id);
              }
            } catch {
              // Prewarm is best-effort. The ordered loop below re-requests the
              // same value and keeps the existing per-lane error handling.
            }
          }
        }),
      );
    }

    const out: LaneSummary[] = [];
    for (const row of rows) {
      try {
        let status: LaneStatus = cloneLaneStatus(DEFAULT_LANE_STATUS);
        let worktreeAvailable: boolean | undefined;

        if (includeStatus) {
          try {
            worktreeAvailable = await resolveWorktreeAvailable(row);
          } catch {
            worktreeAvailable = false;
          }
          try {
            status = await resolveStatus(row.id);
          } catch {
            logger.warn("laneService.resolveStatus_failed", { laneId: row.id });
            status = cloneLaneStatus(DEFAULT_LANE_STATUS);
          }
        }

        out.push(
          toLaneSummary({
            row,
            status,
            worktreeAvailable,
            activeBranchProfile: ensureBranchProfileForRow(row),
            linearIssue: linearIssueByLaneId.get(row.id) ?? null,
            linearIssueLinks: linearIssueLinksByLaneId.get(row.id) ?? [],
            githubIssueLinks: githubIssueLinksByLaneId.get(row.id) ?? [],
            jiraIssueLinks: jiraIssueLinksByLaneId.get(row.id) ?? [],
          })
        );
        if (includeStatus) {
          upsertLaneStateSnapshot({
            laneId: row.id,
            status,
            updatedAt: new Date().toISOString(),
          });
          if (worktreeAvailable) branchHistory.observe(row, status.headBranchRef);
        }
      } catch (err) {
        // If building the summary for a single lane fails entirely, skip it
        // rather than crashing the whole list operation.
        logger.warn("laneService.build_summary_failed", { laneId: row.id, error: err instanceof Error ? err.message : String(err) });
      }
    }
    // Publish only if nothing invalidated while the build ran. The rows above
    // were read before any such mutation, so caching them would hand back
    // pre-mutation state — a just-deleted lane, still listed — for a full TTL,
    // including to the rebuild the mutation itself kicked off.
    if (laneListEpoch === buildEpoch && !servesRemembered) {
      // Statuses of lanes no longer listed are not kept.
      if (includeStatus && includeArchived) {
        const listed = new Set(rows.map((row) => row.id));
        for (const laneId of recentLaneStatus.keys()) if (!listed.has(laneId)) recentLaneStatus.delete(laneId);
      }
      laneListCache.set(cacheKey, {
        expiresAt: Date.now() + LANE_LIST_CACHE_TTL_MS,
        rows: out.map(cloneLaneSummary)
      });
    }
    return out;
  };

  const listLanes = async (args: ListLanesArgs = {}): Promise<LaneSummary[]> => {
    const shapeKey = `arch:${args.includeArchived ?? false ? 1 : 0}|status:${args.includeStatus ?? true ? 1 : 0}`;
    const joined = laneListInFlight.get(shapeKey);
    // Join only a build whose rows are as fresh as this call's would be. The
    // epoch travels with the build instead of the entry being dropped, so the
    // build's own repairs cannot evict it, while an unrelated mutation still
    // forces this caller onto a fresh build.
    if (joined && joined.epoch.value === laneListEpoch) return (await joined.rows).map(cloneLaneSummary);
    const epoch = { value: laneListEpoch };
    const rows = buildLaneList(args, epoch);
    const entry = { epoch, rows };
    laneListInFlight.set(shapeKey, entry);
    try {
      return (await rows).map(cloneLaneSummary);
    } finally {
      if (laneListInFlight.get(shapeKey) === entry) laneListInFlight.delete(shapeKey);
    }
  };

  /**
   * The id of the lane `restoreDeletedLane` brings back, set only while it
   * imports that lane. Held in async context, not in an argument, so no
   * caller can claim it.
   */
  const restoringDeletedLane = new AsyncLocalStorage<string>();

  /**
   * This project's lanes that hold its cloud computer, for the one-lane rule
   * (`cloudComputerLaneHold.ts`): every lane but the primary, archived ones
   * too (an archived lane keeps its computer for a one-click restore). Not a
   * lane being deleted (a deleted lane has no row), and not the lane a
   * restore brings back. `raced` names the folder and branch of the lane
   * being inserted: a row on either is a recovery artifact of that same
   * insert, which the insert absorbs, not a second lane.
   */
  const cloudComputerOwnLanes = (raced?: { worktreePath: string; branchRef: string }): CloudComputerLaneRow[] => {
    const restoringLaneId = restoringDeletedLane.getStore() ?? null;
    return db.all<{ id: string; name: string | null; status: string | null; lane_type: string; worktree_path: string; branch_ref: string }>(
      "select id, name, status, lane_type, worktree_path, branch_ref from lanes where project_id = ? and lane_type != 'primary' order by created_at asc",
      [projectId],
    )
      .filter((row) => row.id !== restoringLaneId && deleteProgressByLaneId.get(row.id)?.overallStatus !== "running")
      .filter((row) => !(raced && row.status !== "archived" && row.lane_type === "worktree"
        && (row.worktree_path === raced.worktreePath || row.branch_ref === raced.branchRef)))
      .map(({ id, name, status }) => ({ id, name, status }));
  };

  /**
   * One lane per ADE Cloud computer, across every project on it: refuses a
   * new lane when the computer already holds one. The early check, before
   * any git work. A computer from the older flow that holds several lanes
   * keeps them all; only a new one is refused. A normal computer is never
   * checked.
   */
  const assertCloudComputerHasRoomForLane = (): void => {
    if (!cloudComputerLaneRuleApplies()) return;
    assertCloudComputerRoom({ projectRoot, ownLanes: cloudComputerOwnLanes() });
  };

  /**
   * The same check right before a lane row is inserted, in the same
   * synchronous step as the insert: under this database's write lock and the
   * computer-wide lock, so two creates at once (in this project, another
   * project, or another process) cannot both pass. True when it took a
   * claim; the caller gives it back with `releaseCloudLaneClaim` once the
   * insert committed or failed.
   */
  const claimCloudLaneForInsert = (laneId: string, raced?: { worktreePath: string; branchRef: string }): boolean => {
    if (!cloudComputerLaneRuleApplies()) return false;
    claimCloudComputerLane({ projectRoot, laneId, ownLanes: () => cloudComputerOwnLanes(raced) });
    return true;
  };

  const releaseCloudLaneClaim = (claimed: boolean, laneId: string): void => {
    if (claimed) releaseCloudComputerLaneClaim(projectRoot, laneId);
  };

  const resolvePresetLaneId = (requested: string | null | undefined): string => {
    const trimmed = requested?.trim() ?? "";
    if (!trimmed) return randomUUID();
    const normalized = requireNormalizedUuid(trimmed, "A reserved lane id must be a UUID.");
    if (getLaneRow(normalized)) throw new Error(`Lane id already in use: ${normalized}`);
    return normalized;
  };

  const createWorktreeLane = async (args: {
    name: string;
    description?: string;
    baseRef: string;
    startPoint: string;
    folder?: string;
    branchName?: string | null;
    autoNamedBranch?: boolean;
    branchVars?: Record<string, string> | null;
    linearIssue?: LaneLinearIssue | null;
    githubIssue?: LaneGitHubIssue | null;
    jiraIssue?: LaneJiraIssue | null;
    createdBy?: LaneCreator | null;
  }, runtimeOptions: LaneCreateRuntimeOptions = {}): Promise<LaneSummary> => {
    const laneId = resolvePresetLaneId(runtimeOptions.laneId);
    const createdByJson = laneCreatorJson(args.createdBy);
    const now = new Date().toISOString();
    const { branchRef, temporary: temporaryBranch } = await resolveCreateBranchRef({
      name: args.name,
      laneId,
      branchName: args.branchName,
      autoNamedBranch: args.autoNamedBranch,
      linearIssue: args.linearIssue,
      issue: args.linearIssue ?? args.githubIssue ?? args.jiraIssue ?? null,
      branchVars: args.branchVars,
    });
    const worktreePath = path.join(worktreesDir, laneWorktreeFolderName(args.name, laneId));

    // The worktree is visible to `git worktree list` the moment `worktree add`
    // registers it, but the lane row only lands after checkout completes. Hold
    // the pending marker across that window so a concurrent lanes.list cannot
    // adopt the half-created worktree as a duplicate lane.
    const releasePendingWorktreeCreation = trackPendingWorktreeCreation(worktreePath, branchRef);
    let linearIssue: LaneLinearIssue | null = null;
    let absorbedRacedAdoptionRows = 0;
    try {
      const onCheckoutProgress = runtimeOptions.onCheckoutProgress;
      let gitStarted = false;
      // `worktree add -b` refuses a branch that exists, so one found here (or
      // a check that fails) is never this call's to delete, whatever stops git.
      const branchPreexisted = (await runGit(
        ["show-ref", "--verify", "--quiet", `refs/heads/${branchRef}`],
        { cwd: projectRoot, timeoutMs: 8_000 },
      )).exitCode !== 1;
      try {
        // Cancelled before git ran (e.g. while waiting on the worktree mutex):
        // nothing was created, so there is nothing to clean up, and the
        // cleanup below must not delete a branch this call never made.
        const createSignal = runtimeOptions.signal;
        await runGitWorktreeMutation(() => {
          // Also checked here: a call nested in another mutation skips the queue.
          if (createSignal?.aborted) throw new AdeExpectedError(LANE_CREATE_CANCEL_MESSAGE, "user");
          gitStarted = true;
          return runGitOrThrow(["worktree", "add", "-b", branchRef, worktreePath, args.startPoint], {
            cwd: projectRoot,
            ...TREE_WRITE_GIT_LIMITS,
            // English output: the progress parser reads it, and the failure
            // cleanup below tells "already exists" from a failed checkout
            // (see isWorktreeAddConflictError).
            env: { ...GIT_TREE_WRITE_PROGRESS_ENV, ...GIT_ENGLISH_MESSAGES_ENV },
            cancelMessage: LANE_CREATE_CANCEL_MESSAGE,
            ...(runtimeOptions.signal ? { signal: runtimeOptions.signal } : {}),
            ...(onCheckoutProgress
              ? {
                  onStderrLine: (line: string) => {
                    const parsed = parseGitCheckoutProgressLine(line);
                    if (parsed) onCheckoutProgress(parsed);
                  },
                }
              : {}),
          });
        }, createSignal ? { signal: createSignal, message: LANE_CREATE_CANCEL_MESSAGE } : undefined);
        endLaneGitWriteStopWindow(createSignal);
        refreshNewWorktreeIndexSoon(worktreePath);
      } catch (addError) {
        // A cancelled or stopped checkout leaves a half-written worktree
        // registered (and still locked "initializing" by the killed git) plus
        // a fresh branch. A checkout that failed on its own ("Filename too
        // long", a full disk, an LFS download) leaves the fresh branch, and a
        // retry then fails on it. Nothing else owns either yet, so remove
        // both. Never when git refused because the branch or folder already
        // exists, even if the create was also stopped: those were made by
        // someone else in the meantime, not by this call.
        if (gitStarted && !branchPreexisted && !isWorktreeAddConflictError(addError)) {
          await cleanupCreatedWorktreeLaneAfterCreateFailure({ laneId, branchRef, worktreePath, cause: addError });
        }
        throw addError;
      }

      // From this point the worktree exists on disk. Any failure persisting the lane
      // row or dependent inserts must remove the worktree, otherwise we orphan a
      // checkout that no lane row references.
      try {
        // Absorb any row another process raced onto this path/branch while the
        // checkout ran (the path and branch embed this lane's fresh id suffix,
        // and `worktree add -b` proved the branch was free, so a matching row
        // can only be a recovery artifact adopted from the half-created
        // worktree) and insert the canonical row in one transaction, so a crash
        // can never leave the worktree with the artifact deleted but no keeper.
        const laneColor = allocateLaneColorForProject(laneId);
        db.run("begin immediate");
        let absorbedRowsInTransaction = 0;
        const absorbedLaneIds: string[] = [];
        let cloudLaneClaimed = false;
        try {
          // Checked again under the write lock: a create that raced this one
          // may have inserted its lane since the first check.
          cloudLaneClaimed = claimCloudLaneForInsert(laneId, { worktreePath, branchRef });
          // Insert the canonical row first, then fold any raced recovery
          // artifact into it (so its sessions / Linear links migrate rather
          // than being deleted). Archived lanes are excluded: an old archived
          // lane may legitimately share this branch name after its Git ref was
          // deleted, and it is not the raced artifact.
          db.run(
            `
              insert into lanes(
                id, project_id, name, description, lane_type, base_ref, branch_ref, worktree_path,
                attached_root_path, is_edit_protected, color, icon, tags_json, folder, status, created_at, archived_at,
                created_by_json
              )
              values(?, ?, ?, ?, 'worktree', ?, ?, ?, null, 0, ?, null, null, ?, 'active', ?, null, ?)
            `,
            [
              laneId,
              projectId,
              args.name,
              args.description ?? null,
              args.baseRef,
              branchRef,
              worktreePath,
              laneColor,
              args.folder ?? null,
              now,
              createdByJson,
            ]
          );

          const racedAdoptionRows = db.all<{ id: string }>(
            `
              select id from lanes
              where project_id = ?
                and id != ?
                and lane_type = 'worktree'
                and status != 'archived'
                and is_edit_protected = 0
                and (worktree_path = ? or branch_ref = ?)
            `,
            [projectId, laneId, worktreePath, branchRef]
          );
          for (const raced of racedAdoptionRows) {
            logger.info("laneService.absorbed_raced_adoption_row", { laneId, racedLaneId: raced.id });
            mergeDuplicateLaneInto(laneId, raced.id);
            absorbedRowsInTransaction += 1;
            absorbedLaneIds.push(raced.id);
          }

          db.run("commit");
          absorbedRacedAdoptionRows = absorbedRowsInTransaction;
          // The row counts now; the claim only covered the insert.
          releaseCloudLaneClaim(cloudLaneClaimed, laneId);
          // The raced copy was in every list that read it; they re-read now
          // rather than at this create's own `lane-created`, which waits on
          // the upstream push.
          if (absorbedLaneIds.length) announceLaneSetChanged([...absorbedLaneIds, laneId]);
        } catch (txError) {
          try {
            db.run("rollback");
          } catch {
            // surface the original error below
          }
          releaseCloudLaneClaim(cloudLaneClaimed, laneId);
          throw txError;
        }
        // Linear issue upsert manages its own transaction, so it must run
        // after the absorb+insert commit (SQLite has no nested transactions).
        linearIssue = args.linearIssue
          ? upsertLaneLinearIssue(laneId, args.linearIssue, branchRef)
          : null;
        linkGitHubIssueToLane(laneId, args.githubIssue ?? null);
        linkJiraIssueToLane(laneId, args.jiraIssue ?? null);
        invalidateLanePathCaches();

      } catch (error) {
        await cleanupCreatedWorktreeLaneAfterCreateFailure({
          laneId,
          branchRef,
          worktreePath,
          cause: error,
          preserveCreatedLane: absorbedRacedAdoptionRows > 0,
        });
      }
    } finally {
      releasePendingWorktreeCreation();
    }

    // A lane the person made is trusted for every CLI (cliFolderTrust.ts), in
    // each config home on this machine, the lane's own. Off the creation
    // path: file reads and add-only writes, no processes, never throws. A
    // CLI's spawn ensures it again for its own home.
    setImmediate(() => ensureCliFolderTrustForNewLane({ laneRoot: worktreePath, projectRoot, logger }));

    // Automatic lanes must remain local and renameable until their background
    // identity generation completes. Ordinary lane creation keeps the existing
    // best-effort upstream setup.
    if (temporaryBranch) {
      await setTemporaryBranchMarker(worktreePath, branchRef, true);
    } else {
      try {
        await runGitWithGithubAuthFallback(["push", "-u", "origin", branchRef], {
          cwd: worktreePath,
          timeoutMs: 60_000,
        });
      } catch {
        // Non-fatal: lane works locally even without remote tracking
      }
    }

    const row = getLaneRow(laneId);
    if (!row) throw new Error(`Failed to create lane: ${laneId}`);
    const status = await computeServiceLaneStatus(worktreePath, args.baseRef, branchRef);

    const summary = toLaneSummary({
      row,
      status,
      activeBranchProfile: ensureBranchProfileForRow(row),
      linearIssue,
      linearIssueLinks: getLaneLinearIssueLinks(laneId),
      githubIssueLinks: getLaneGitHubIssueLinks(laneId),
      jiraIssueLinks: getLaneJiraIssueLinks(laneId),
    });
    if (linearIssue) notifyLinearIssueLinked(summary, linearIssue);

    // Trigger #1: best-effort auto-map of an existing open PR on this lane's
    // branch. Fire-and-forget so it never blocks (or throws into) creation.
    if (onWorktreeLaneCreated) {
      void Promise.resolve()
        .then(() => onWorktreeLaneCreated?.(summary))
        .catch((error) => {
          logger.warn("laneService.worktree_lane_created_hook_failed", {
            laneId: summary.id,
            error: error instanceof Error ? error.message : String(error),
          });
        });
    }

    broadcastLifecycleEvent({
      type: "lane-created",
      laneId: summary.id,
      laneName: summary.name,
      color: summary.color,
      lane: summary,
      ...(runtimeOptions.origin ? { origin: runtimeOptions.origin } : {}),
    });

    return summary;
  };

  const getRowsById = (includeArchived = true): Map<string, LaneRow> =>
    new Map(getAllLaneRows(includeArchived).map((row) => [row.id, row] as const));

  try {
    repairLegacyPrimaryBaseRootLanes();
  } catch (err) {
    logger.warn("laneService.initial_repairLegacyPrimaryBaseRootLanes_failed", { error: err instanceof Error ? err.message : String(err) });
  }
  try {
    backfillLaneBranchProfiles();
  } catch (err) {
    logger.warn("laneService.initial_backfillLaneBranchProfiles_failed", { error: err instanceof Error ? err.message : String(err) });
  }

  const previewBranchSwitch = async (args: LaneBranchSwitchArgs): Promise<LaneBranchSwitchPreview> => {
    const laneId = args.laneId.trim();
    if (!laneId) throw new Error("laneId is required.");
    const row = getLaneRow(laneId);
    if (!row) throw new Error(`Lane not found: ${laneId}`);
    if (row.status === "archived") throw new Error("Lane is archived.");

    const mode = args.mode ?? "existing";
    const rawBranchName = args.branchName.trim();
    if (!rawBranchName) throw new Error("Branch name is required.");
    let targetBranchRef = normalizeBranchKey(rawBranchName);
    if (mode === "existing") {
      const localExists = await runGit(["show-ref", "--verify", "--quiet", `refs/heads/${rawBranchName}`], {
        cwd: row.worktree_path,
        timeoutMs: 8_000,
      }).then((res) => res.exitCode === 0);
      const remoteExists = !localExists && await runGit(["show-ref", "--verify", "--quiet", `refs/remotes/${rawBranchName}`], {
        cwd: row.worktree_path,
        timeoutMs: 8_000,
      }).then((res) => res.exitCode === 0);
      if (remoteExists) {
        targetBranchRef = localBranchNameFromRemoteRef(rawBranchName);
      }
    }
    if (!targetBranchRef) throw new Error("Branch name is required.");

    const status = await runGit(["status", "--porcelain=v1"], { cwd: row.worktree_path, timeoutMs: 8_000 });
    const dirty = status.exitCode === 0 && status.stdout.trim().length > 0;
    const duplicate = findActiveBranchOwner(targetBranchRef, row.id);
    const activeWork = getActiveWorkForLane(row.id);
    const targetProfile = getBranchProfileRow(row.id, targetBranchRef);

    return {
      laneId: row.id,
      currentBranchRef: row.branch_ref,
      targetBranchRef,
      mode,
      dirty,
      duplicateLaneId: duplicate?.id ?? null,
      duplicateLaneName: duplicate?.name ?? null,
      activeWork,
      targetProfile: targetProfile ? toLaneBranchProfile(targetProfile) : null,
    };
  };

  const deleteProgressByLaneId = new Map<string, LaneDeleteProgress>();
  /** A delete running for a lane: its outcome, and the answer a `background` join waits for. */
  type LaneDeleteInFlight = {
    result: Promise<DeleteLaneResult>;
    accepted: Promise<DeleteLaneResult>;
  };
  /** The delete running for each lane, so a second call for it waits for that one. */
  const deleteInFlightByLaneId = new Map<string, LaneDeleteInFlight>();
  /**
   * External folders left behind after a successful lane delete, keyed by the
   * removed lane id. `dev` and `ino` are the directory itself at delete time,
   * so a later Delete folder cannot remove a different directory that reused
   * the path. The file keeps the record across a runtime restart.
   */
  type StoredLeftoverWorktree = LaneDeleteLeftoverWorktree & {
    dev: number | null;
    ino: number | null;
    /** Basename of the token file written into the leftover directory. */
    tokenName: string | null;
    token: string | null;
  };
  const leftoverWorktreeByLaneId = new Map<string, StoredLeftoverWorktree>();
  const leftoverWorktreeFile = path.join(resolveProjectAdeDir(projectRoot), "leftover-worktrees.json");
  const persistLeftoverWorktrees = () => {
    const payload: Record<string, StoredLeftoverWorktree> = {};
    for (const [laneId, leftover] of leftoverWorktreeByLaneId) payload[laneId] = leftover;
    fs.mkdirSync(path.dirname(leftoverWorktreeFile), { recursive: true });
    const temporary = `${leftoverWorktreeFile}.${process.pid}.tmp`;
    fs.writeFileSync(temporary, JSON.stringify(payload));
    fs.renameSync(temporary, leftoverWorktreeFile);
  };
  const loadLeftoverWorktrees = () => {
    let parsed: unknown;
    try {
      parsed = JSON.parse(fs.readFileSync(leftoverWorktreeFile, "utf8"));
    } catch {
      return;
    }
    if (!parsed || typeof parsed !== "object") return;
    for (const [laneId, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (!value || typeof value !== "object") continue;
      const row = value as Partial<StoredLeftoverWorktree>;
      if (typeof row.path !== "string" || typeof row.laneName !== "string") continue;
      leftoverWorktreeByLaneId.set(laneId, {
        path: row.path,
        canDelete: row.canDelete === true,
        laneName: row.laneName,
        dev: typeof row.dev === "number" ? row.dev : null,
        ino: typeof row.ino === "number" ? row.ino : null,
        tokenName: typeof row.tokenName === "string" ? row.tokenName : null,
        token: typeof row.token === "string" ? row.token : null,
      });
    }
  };
  loadLeftoverWorktrees();
  const rememberLeftoverWorktree = async (laneId: string, leftover: LaneDeleteLeftoverWorktree) => {
    let stored: StoredLeftoverWorktree = {
      ...leftover,
      dev: null,
      ino: null,
      tokenName: null,
      token: null,
    };
    if (leftover.canDelete) {
      try {
        const stat = await fs.promises.lstat(leftover.path);
        if (stat.isSymbolicLink() || !stat.isDirectory()) {
          stored = { ...stored, canDelete: false };
        } else {
          // Linux can recycle an inode as soon as the directory is removed, so
          // the inode alone cannot tell a replacement from the original folder.
          // A token file written here is absent from a directory that reused the path.
          const tokenName = `.ade-leftover-${randomUUID()}`;
          const token = randomUUID();
          await fs.promises.writeFile(path.join(leftover.path, tokenName), token, { flag: "wx" });
          stored = { ...leftover, dev: stat.dev, ino: stat.ino, tokenName, token };
        }
      } catch {
        stored = { ...stored, canDelete: false };
      }
    }
    leftoverWorktreeByLaneId.set(laneId, stored);
    persistLeftoverWorktrees();
    return stored;
  };
  const laneReclaimInFlight = new Set<string>();
  /** Branch of each delete running now, by lane: they do not keep a commit safe. */
  const branchesBeingDeleted = new Map<string, string>();
  const laneStorageWorktreeLocks = createLaneWorktreeLockService({ db, logger });
  let gitWorktreeMutationQueue: Promise<void> = Promise.resolve();
  const gitWorktreeMutationOwner = new AsyncLocalStorage<boolean>();

  const acquireStorageLifecycleLock = (args: {
    laneId: string;
    worktreePath: string;
    ownerLabel: string;
  }) => {
    const operationToken = randomUUID();
    const acquired = laneStorageWorktreeLocks.acquire({
      ...args,
      worktreePath: canonicalPath(args.worktreePath),
      ownerKind: "storage_lifecycle",
      ownerSessionId: operationToken,
      token: operationToken,
      leaseMs: STORAGE_LIFECYCLE_LOCK_LEASE_MS,
    });
    let released = false;
    const heartbeatTimer = setInterval(() => {
      if (released) return;
      try {
        const lock = laneStorageWorktreeLocks.heartbeat(
          acquired.token,
          STORAGE_LIFECYCLE_LOCK_LEASE_MS,
        );
        if (!lock) {
          logger.warn("lane.storage.lock_heartbeat_lost", {
            laneId: args.laneId,
            ownerLabel: args.ownerLabel,
          });
        }
      } catch (error) {
        logger.warn("lane.storage.lock_heartbeat_failed", {
          laneId: args.laneId,
          ownerLabel: args.ownerLabel,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }, STORAGE_LIFECYCLE_LOCK_HEARTBEAT_MS);
    heartbeatTimer.unref?.();
    return {
      ...acquired,
      release: (): void => {
        if (released) return;
        released = true;
        clearInterval(heartbeatTimer);
        try {
          laneStorageWorktreeLocks.release({ token: acquired.token });
        } catch (error) {
          logger.warn("lane.storage.lock_release_failed", {
            laneId: args.laneId,
            ownerLabel: args.ownerLabel,
            error: error instanceof Error ? error.message : String(error),
          });
        }
      },
    };
  };

  /**
   * Stop handles for lane git writes in flight. Create, import
   * and branch switch register under the caller's operation id, and
   * `cancelGitWrite` aborts them; a delete registers under its lane id for
   * `cancelDelete`. The prefixes keep a caller's id from naming a delete.
   */
  type LaneGitWrite = { controller: AbortController; stoppable: boolean };
  const laneGitWrites = new Map<string, LaneGitWrite>();
  /**
   * `stoppable` is true only while something listens for the abort: a git
   * process, or a wait in the worktree queue. A stop outside that window would
   * be ignored, so `abortLaneGitWrite` refuses it rather than report a stop
   * that never happened.
   */
  const beginLaneGitWrite = (
    operationId: string | null | undefined,
    outerSignal?: AbortSignal,
    key: string | null = operationId?.trim() ? `op:${operationId.trim()}` : null,
  ): { signal: AbortSignal; setStoppable: (stoppable: boolean) => void; end: () => void } => {
    if (key && laneGitWrites.has(key)) {
      throw new Error(`Operation '${operationId ?? key}' is already running.`);
    }
    const entry: LaneGitWrite = { controller: new AbortController(), stoppable: key?.startsWith("op:") ?? false };
    const forwardAbort = () => entry.controller.abort();
    if (outerSignal?.aborted) entry.controller.abort();
    else outerSignal?.addEventListener("abort", forwardAbort, { once: true });
    if (key) laneGitWrites.set(key, entry);
    return {
      signal: entry.controller.signal,
      setStoppable: (stoppable) => { entry.stoppable = stoppable; },
      end: () => {
        outerSignal?.removeEventListener("abort", forwardAbort);
        if (key && laneGitWrites.get(key) === entry) laneGitWrites.delete(key);
      },
    };
  };
  const abortLaneGitWrite = (key: string): boolean => {
    const entry = laneGitWrites.get(key);
    if (!entry || !entry.stoppable || entry.controller.signal.aborted) return false;
    entry.controller.abort();
    return true;
  };
  /** Closes the stop window of the create that owns `signal` once its checkout is done. */
  const endLaneGitWriteStopWindow = (signal: AbortSignal | undefined): void => {
    if (!signal) return;
    for (const entry of laneGitWrites.values()) {
      if (entry.controller.signal === signal) entry.stoppable = false;
    }
  };

  /**
   * Runs `work` after every earlier worktree mutation in this project. With a
   * `signal`, aborting while it waits leaves the queue at once with
   * `cancelMessage`; once `work` starts, the signal is the work's to obey, so
   * no caller cleans up while git still writes.
   */
  const runGitWorktreeMutation = async <T>(
    work: () => Promise<T>,
    cancel?: { signal: AbortSignal; message: string },
  ): Promise<T> => {
    if (gitWorktreeMutationOwner.getStore()) {
      return work();
    }
    let started = false;
    const run = gitWorktreeMutationQueue.then(() => {
      if (cancel?.signal.aborted) throw new AdeExpectedError(cancel.message, "user");
      started = true;
      return gitWorktreeMutationOwner.run(true, work);
    });
    gitWorktreeMutationQueue = run.then(
      () => undefined,
      () => undefined,
    );
    if (!cancel) return run;
    const { signal, message } = cancel;
    return await new Promise<T>((resolve, reject) => {
      const onAbort = () => {
        if (!started) reject(new AdeExpectedError(message, "user"));
      };
      if (signal.aborted) onAbort();
      else signal.addEventListener("abort", onAbort, { once: true });
      run.then(resolve, reject).finally(() => signal.removeEventListener("abort", onAbort));
    });
  };

  const pruneDeleteProgressHistory = (now = Date.now()): void => {
    for (const [laneId, progress] of deleteProgressByLaneId.entries()) {
      if (!isTerminalLaneDeleteProgress(progress)) continue;
      const completedAtMs = progress.completedAt ? Date.parse(progress.completedAt) : Number.NaN;
      if (!Number.isFinite(completedAtMs) || now - completedAtMs >= LANE_DELETE_PROGRESS_HISTORY_TTL_MS) {
        deleteProgressByLaneId.delete(laneId);
      }
    }
  };

  const broadcastDeleteEvent = (progress: LaneDeleteProgress): void => {
    pruneDeleteProgressHistory();
    deleteProgressByLaneId.set(progress.laneId, cloneLaneDeleteProgress(progress));
    if (!onDeleteEvent) return;
    try {
      onDeleteEvent({ type: "lane-delete", progress: cloneLaneDeleteProgress(progress) });
    } catch (err) {
      logger.warn("lane.delete.broadcast_failed", { laneId: progress.laneId, error: err instanceof Error ? err.message : String(err) });
    }
  };

  const broadcastLifecycleEvent = (event: LaneLifecycleEvent): void => {
    if (!onLifecycleEvent) return;
    try {
      onLifecycleEvent(event);
    } catch (err) {
      logger.warn("lane.lifecycle.broadcast_failed", {
        laneId: event.laneId,
        type: event.type,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  };

  /**
   * Absolute paths of the proof files owned by a lane, resolved through the
   * same `.ade/artifacts` jail the broker and the `ade-artifact://` handler
   * enforce. Anything that does not land inside the artifact store is skipped
   * rather than unlinked — a lane delete must never be able to remove a file
   * outside ADE's own storage.
   *
   * Must be called before `cleanupLaneDatabaseRows`, which removes the rows
   * these paths are read from.
   */
  const collectLaneArtifactFilePaths = (laneId: string): string[] => {
    const artifactsDir = resolveAdeLayout(projectRoot).artifactsDir;
    let ownedIds: Set<string>;
    let rows: Array<{ id: string; uri: string | null }>;
    try {
      ownedIds = new Set(db.all<{ id: string }>(
        `
          with lane_owned_artifacts as (
            ${LANE_OWNED_ARTIFACT_IDS_SQL}
          )
          select id from lane_owned_artifacts
        `,
        [projectId, laneId, laneId, laneId],
      ).map((row) => row.id));
      rows = db.all<{ id: string; uri: string | null }>(
        `
          select id, uri
          from computer_use_artifacts
          where project_id = ?
            and storage_kind = 'file'
        `,
        [projectId],
      );
    } catch (error) {
      logger.warn("lane.delete.artifact_paths_query_failed", {
        laneId,
        error: error instanceof Error ? error.message : String(error),
      });
      return [];
    }
    const resolveJailedArtifactPath = (rawUri: string | null): string | null => {
      const uri = typeof rawUri === "string" ? rawUri.trim() : "";
      if (!uri || /^https?:\/\//i.test(uri)) return null;
      let relative = uri;
      if (/^ade-artifact:\/\/project(?:\/|$)/i.test(relative)) {
        try {
          relative = decodeURIComponent(new URL(relative).pathname.replace(/^\/+/, ""));
        } catch {
          return null;
        }
      }
      const absolute = path.resolve(path.isAbsolute(relative) ? relative : path.join(projectRoot, relative));
      try {
        return resolvePathWithinRoot(artifactsDir, absolute, { allowMissing: true });
      } catch {
        return null;
      }
    };
    const survivorPaths = new Set(
      rows
        .filter((row) => !ownedIds.has(row.id))
        .map((row) => resolveJailedArtifactPath(row.uri))
        .filter((candidate): candidate is string => Boolean(candidate)),
    );
    const paths = new Set<string>();
    for (const row of rows) {
      if (!ownedIds.has(row.id)) continue;
      const jailed = resolveJailedArtifactPath(row.uri);
      if (jailed && !survivorPaths.has(jailed)) paths.add(jailed);
    }
    return [...paths];
  };

  const removeLaneArtifactFiles = (laneId: string, filePaths: string[]): number => {
    let removed = 0;
    for (const filePath of filePaths) {
      try {
        fs.rmSync(filePath, { force: true });
        removed += 1;
      } catch (error) {
        logger.warn("lane.delete.artifact_file_remove_failed", {
          laneId,
          filePath,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
    return removed;
  };

  /**
   * DAEX's own files for a deleted lane's chats and terminals, read before
   * `cleanupLaneDatabaseRows` removes the rows that name them, and handled
   * only after it commits (`removeLaneSessionFiles`).
   *
   * A chat the lane delete put in Recently deleted (`recordChatsDeletedWithLane`)
   * keeps its record and DAEX transcript: they are the chat's only full
   * history, and a reopen or a restore of the lane (`refs/ade/deleted-lanes`)
   * puts it back. They move to the kept folder (`deletedChatFiles.ts`) until
   * the chat leaves Recently deleted or the keep window ends. The rest go: the
   * files of chats nothing can reopen (subagents, side chats, chats that never
   * reached their agent), a terminal's log and snapshot (a lane's CLIs and
   * shells are not offered in Recently deleted), and every reopen claim. The
   * agents' own copies stay, as does a CLI deleted on its own before the lane:
   * its row is gone, so it is not listed here, and Recently deleted previews
   * its log.
   *
   * Only paths inside this project's `.ade` folder are returned.
   */
  type LaneSessionFiles = {
    sessionIds: string[];
    /** Each chat's own files, kept or removed as one. */
    chats: Array<{ id: string; files: string[] }>;
    /** Terminal files, always removed. */
    files: string[];
  };
  const collectLaneSessionFiles = (laneId: string): LaneSessionFiles => {
    const layout = resolveAdeLayout(projectRoot);
    let rows: Array<{ id: string; toolType: string | null; transcriptPath: string | null }>;
    try {
      rows = db.all<{ id: string; toolType: string | null; transcriptPath: string | null }>(
        "select id, tool_type as toolType, transcript_path as transcriptPath from terminal_sessions where lane_id = ?",
        [laneId],
      );
    } catch (error) {
      logger.warn("lane.delete.session_files_query_failed", { laneId, error: error instanceof Error ? error.message : String(error) });
      return { sessionIds: [], chats: [], files: [] };
    }
    const adeRoot = path.resolve(layout.adeDir);
    const inAde = (candidate: string | null | undefined): string | null => {
      const value = candidate?.trim();
      if (!value) return null;
      const resolved = path.resolve(path.isAbsolute(value) ? value : path.join(projectRoot, value));
      // Inside the folder, never the folder itself.
      return isPathInside(resolved, adeRoot) && !pathsEqual(resolved, adeRoot) ? resolved : null;
    };
    const safeName = (id: string) => id.replace(/[^a-zA-Z0-9._-]/g, "_");
    const terminalFiles = new Set<string>();
    const chats: LaneSessionFiles["chats"] = [];
    for (const row of rows) {
      const isChat = isChatToolType(row.toolType);
      const own = new Set<string>();
      const add = (candidate: string | null | undefined): void => {
        const resolved = inAde(candidate);
        if (resolved) (isChat ? own : terminalFiles).add(resolved);
      };
      if (isChat) {
        for (const file of chatOwnFilePaths(layout, row.id)) add(file);
      } else {
        add(path.join(layout.cacheDir, "terminal-snapshots", `${safeName(row.id)}.json`));
      }
      const transcript = row.transcriptPath?.trim();
      if (transcript) {
        for (const suffix of ["", ".gz", ".rollover.json", ".rollover.pending.json", ".rollover.previous"]) add(`${transcript}${suffix}`);
      }
      if (isChat) chats.push({ id: row.id, files: [...own] });
    }
    return { sessionIds: rows.map((row) => row.id), chats, files: [...terminalFiles] };
  };

  /**
   * After the rows are gone: keeps the files of the lane's chats Recently
   * deleted lists, removes the rest of what `collectLaneSessionFiles` listed.
   * A chat whose files could not be kept is left exactly as it was, never
   * removed. Never throws.
   */
  const removeLaneSessionFiles = (laneId: string, collected: LaneSessionFiles): number => {
    const layout = resolveAdeLayout(projectRoot);
    let failed = 0;
    const remove = (filePath: string): void => {
      try {
        fs.rmSync(filePath, { force: true });
      } catch (error) {
        failed += 1;
        logger.warn("lane.delete.session_file_remove_failed", { laneId, filePath, error: error instanceof Error ? error.message : String(error) });
      }
    };
    let listed: Set<string>;
    try {
      const ids = collected.chats.map((chat) => chat.id);
      listed = new Set(ids.length
        ? db.all<{ id: string }>(
            `select id from deleted_chats where hidden_at is null and id in (${ids.map(() => "?").join(", ")})`,
            ids,
          ).map((row) => row.id)
        : []);
    } catch (error) {
      // Unknown which chats Recently deleted holds: keep every chat's files.
      logger.warn("lane.delete.deleted_chats_read_failed", { laneId, error: error instanceof Error ? error.message : String(error) });
      listed = new Set(collected.chats.map((chat) => chat.id));
    }
    for (const chat of collected.chats) {
      if (listed.has(chat.id)) {
        try {
          keepDeletedChatFiles(layout, chat.id);
        } catch (error) {
          // Left where it was rather than lost; Settings › Disk space offers it.
          logger.warn("lane.delete.chat_files_keep_failed", { laneId, sessionId: chat.id, error: error instanceof Error ? error.message : String(error) });
          continue;
        }
      }
      // What the keep moved is gone from here; what is left is a duplicate
      // (a legacy copy) or a chat nothing can reopen.
      for (const filePath of chat.files) remove(filePath);
    }
    for (const filePath of collected.files) remove(filePath);
    failed += forgetCliReopenState(projectRoot, collected.sessionIds);
    if (failed > 0) logger.warn("lane.delete.session_files_left", { laneId, failed });
    return failed;
  };

  /**
   * Cascade a lane's rows away.
   *
   * `tombstoneMode` decides how the removal is counted for stats. It defaults
   * to `deleted` because that is what every real removal is; the create-failure
   * rollback passes `none`, and the duplicate-absorb passes `absorbed`. The
   * tombstone is written first, while the rows it counts still exist, and the
   * caller's `begin immediate` is what binds it to the deletes.
   */
  const cleanupLaneDatabaseRows = (
    laneId: string,
    options?: {
      tombstoneMode?: LaneUsageTombstoneMode;
      /** The lane's chat records from before its chats stopped (`readLaneChatRecords`). */
      chatRecordsBeforeStop?: ReadonlyMap<string, Record<string, unknown>>;
    },
  ): void => {
    const tombstoneMode = options?.tombstoneMode ?? "deleted";
    if (tombstoneMode !== "none") {
      // Counted with the same predicate the delete below uses, so captures
      // shared with a surviving lane are not counted as lost here.
      const ownedArtifacts = (() => {
        try {
          return db.get<{ count: number }>(
            `select count(*) count from (${LANE_OWNED_ARTIFACT_IDS_SQL})`,
            [projectId, laneId, laneId, laneId],
          )?.count ?? 0;
        } catch {
          return 0;
        }
      })();
      writeLaneUsageTombstone(db, {
        projectId,
        laneId,
        mode: tombstoneMode,
        artifactsCaptured: ownedArtifacts,
      });
    }

    // Soft-detach rather than delete: the PR outlives the lane, and deleting the row is
    // what made every merged PR show up as `unmapped` once its lane was cleaned up.
    // Runs before the session/artifact/checkpoint deletes below, because it counts them.
    const detachedLane = db.get<{ name: string | null; color: string | null }>(
      "select name, color from lanes where id = ? and project_id = ?",
      [laneId, projectId],
    );
    detachPullRequestRowsForLane(db, {
      projectId,
      laneId,
      laneName: detachedLane?.name ?? null,
      laneColor: detachedLane?.color ?? null,
      detachedAt: new Date().toISOString(),
    });
    db.run("delete from pr_auto_link_ignores where lane_id = ? and project_id = ?", [laneId, projectId]);

    db.run("delete from file_directory_snapshots where workspace_id in (select id from files_workspaces where lane_id = ?)", [laneId]);
    db.run("delete from file_content_snapshots where workspace_id in (select id from files_workspaces where lane_id = ?)", [laneId]);
    db.run("delete from file_diff_snapshots where workspace_id in (select id from files_workspaces where lane_id = ?)", [laneId]);
    db.run("delete from file_history_snapshots where workspace_id in (select id from files_workspaces where lane_id = ?)", [laneId]);
    db.run("delete from files_workspaces where lane_id = ?", [laneId]);

    db.run("delete from conflict_proposals where project_id = ? and (lane_id = ? or peer_lane_id = ?)", [projectId, laneId, laneId]);
    db.run("delete from conflict_predictions where project_id = ? and (lane_a_id = ? or lane_b_id = ?)", [projectId, laneId, laneId]);
    db.run("delete from checkpoints where lane_id = ? and project_id = ?", [laneId, projectId]);
    db.run("delete from session_deltas where lane_id = ? and project_id = ?", [laneId, projectId]);
    db.run(
      `
        delete from session_linear_issues
        where project_id = ?
          and (
            lane_id = ?
            or session_id in (select id from terminal_sessions where lane_id = ?)
            or session_id in (select session_id from claude_sessions where lane_id = ?)
          )
      `,
      [projectId, laneId, laneId, laneId],
    );
    db.run(
      `
        delete from session_github_issues
        where project_id = ?
          and (
            lane_id = ?
            or session_id in (select id from terminal_sessions where lane_id = ?)
            or session_id in (select session_id from claude_sessions where lane_id = ?)
          )
      `,
      [projectId, laneId, laneId, laneId],
    );
    db.run(
      `
        delete from session_jira_issues
        where project_id = ?
          and (
            lane_id = ?
            or session_id in (select id from terminal_sessions where lane_id = ?)
            or session_id in (select session_id from claude_sessions where lane_id = ?)
          )
      `,
      [projectId, laneId, laneId, laneId],
    );
    // Proof captured in this lane goes with the lane. Transfer shared captures
    // to a surviving chat's lane before deleting this lane's ownership; the
    // later delete can then collect the capture when its final lane is removed.
    // This has to run while `terminal_sessions` still exists because both the
    // transfer and the guard that spares shared captures join that table.
    db.run(
      `
        update computer_use_artifacts as a
        set lane_id = (
          select s.lane_id
          from computer_use_artifact_links l
          join terminal_sessions s on s.id = l.owner_id
          join lanes surviving_lane on surviving_lane.id = s.lane_id
          where l.artifact_id = a.id
            and l.owner_kind = 'chat_session'
            and s.lane_id is not null
            and s.lane_id <> ?
            and surviving_lane.project_id = ?
          order by l.created_at asc, s.id asc
          limit 1
        )
        where a.project_id = ?
          and (
            a.lane_id = ?
            or exists (
              select 1 from computer_use_artifact_links owned_link
              where owned_link.artifact_id = a.id
                and owned_link.owner_kind = 'lane'
                and owned_link.owner_id = ?
            )
          )
          and exists (
            select 1
            from computer_use_artifact_links surviving_link
            join terminal_sessions surviving_session on surviving_session.id = surviving_link.owner_id
            join lanes surviving_lane on surviving_lane.id = surviving_session.lane_id
            where surviving_link.artifact_id = a.id
              and surviving_link.owner_kind = 'chat_session'
              and surviving_session.lane_id is not null
              and surviving_session.lane_id <> ?
              and surviving_lane.project_id = ?
          )
      `,
      [laneId, projectId, projectId, laneId, laneId, laneId, projectId],
    );
    db.run(`delete from computer_use_artifacts where id in (${LANE_OWNED_ARTIFACT_IDS_SQL})`, [
      projectId, laneId, laneId, laneId,
    ]);
    // Links for the deleted artifacts, plus links from surviving (shared)
    // artifacts to the chat sessions this lane is about to remove.
    db.run(
      `
        delete from computer_use_artifact_links
        where artifact_id not in (select id from computer_use_artifacts)
           or (
             owner_kind = 'chat_session'
             and owner_id in (select id from terminal_sessions where lane_id = ?)
           )
           or (owner_kind = 'lane' and owner_id = ?)
      `,
      [laneId, laneId],
    );
    db.run("delete from claude_sessions where lane_id = ?", [laneId]);
    // A chat that goes with its lane takes its PR links with it. The detach
    // above only clears edges for PRs THIS lane owns; a cross-lane link (a
    // stack coordinator, an explicit pick) is keyed to another lane's PR, and
    // once its session row is gone the dangling edge flips from a cross-lane
    // reference to a claim — which pins that other lane's PR forever. Select
    // the ids before the session rows go.
    deletePullRequestChatLinksForSessions(
      db,
      db.all<{ id: string }>("select id from terminal_sessions where lane_id = ?", [laneId])
        .map((session) => session.id),
    );
    // The lane's chats go without the chat delete, so Recently deleted is
    // told here; they reopen as a copy in a lane the user picks.
    if (tombstoneMode === "deleted") {
      try {
        const lane = db.get<{ name: string | null; worktreePath: string | null }>(
          "select name, worktree_path as worktreePath from lanes where id = ? limit 1",
          [laneId],
        );
        recordChatsDeletedWithLane(db, {
          laneId,
          laneName: lane?.name ?? null,
          worktreePath: lane?.worktreePath ?? null,
          chatSessionsDir: resolveAdeLayout(projectRoot).chatSessionsDir,
          recordsBeforeStop: options?.chatRecordsBeforeStop,
        });
      } catch (error) {
        logger.warn("lanes.deleted_chats_record_failed", {
          laneId,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
    db.run("delete from terminal_sessions where lane_id = ?", [laneId]);
    // The settle-lifecycle token table is local-only with no foreign key, so a
    // bulk session delete would otherwise leave permanent orphans. Sweep by
    // absence rather than by id list: that covers this path and any future one,
    // which is the failure mode a targeted cascade keeps re-introducing.
    db.run(
      "delete from session_lifecycle_revisions where session_id not in (select id from terminal_sessions)",
    );
    db.run("delete from operations where lane_id = ? and project_id = ?", [laneId, projectId]);
    db.run("delete from packs_index where lane_id = ? and project_id = ?", [laneId, projectId]);
    db.run("delete from test_runs where lane_id = ? and project_id = ?", [laneId, projectId]);
    db.run("delete from lane_state_snapshots where lane_id = ?", [laneId]);
    db.run("delete from lane_branch_profiles where lane_id = ? and project_id = ?", [laneId, projectId]);
    db.run("delete from lane_worktree_locks where lane_id = ?", [laneId]);
    db.run("delete from lane_linear_issues where lane_id = ? and project_id = ?", [laneId, projectId]);
    db.run("delete from lane_linear_issue_links where lane_id = ? and project_id = ?", [laneId, projectId]);
    db.run("delete from local_lane_storage_state where lane_id = ? and project_id = ?", [laneId, projectId]);
    db.run("delete from lanes where id = ? and project_id = ?", [laneId, projectId]);
  };

  /** Bring back the sessions `archiveLaneCore` archived with the lane. Best-effort. */
  const restoreLaneSessions = (laneId: string, laneArchivedAt: string | null): void => {
    if (!laneArchivedAt) return;
    try {
      teardownDeps?.sessionService?.unarchiveSessionsForLane(laneId, laneArchivedAt);
    } catch (error) {
      logger.warn("lane.unarchive.sessions_restore_failed", {
        laneId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  };

  const commitLaneRestoreState = (laneId: string, worktreePath?: string): void => {
    db.run("begin immediate");
    try {
      if (worktreePath) {
        db.run(
          "update lanes set worktree_path = ?, status = 'active', archived_at = null where id = ? and project_id = ?",
          [worktreePath, laneId, projectId],
        );
      } else {
        db.run(
          "update lanes set status = 'active', archived_at = null where id = ? and project_id = ?",
          [laneId, projectId],
        );
      }
      db.run("delete from local_lane_storage_state where project_id = ? and lane_id = ?", [projectId, laneId]);
      db.run("commit");
    } catch (error) {
      try {
        db.run("rollback");
      } catch {
        // Preserve the original activation error.
      }
      throw error;
    }
  };

  /**
   * Remove a worktree + branch that no lane row owns (a failed or cancelled
   * create). `remove --force --force` also removes a worktree still locked
   * "initializing" by a killed `git worktree add`, which a single `--force`
   * (and `worktree prune`) refuse; the fallback unlocks before pruning for the
   * same reason. Returns the cleanup errors; never throws.
   */
  async function removeUnownedWorktreeAndBranch(args: {
    worktreePath: string;
    branchRef: string | null;
  }): Promise<string[]> {
    const cleanupErrors: string[] = [];
    try {
      await runGitWorktreeMutation(async () => {
        try {
          await runGitOrThrow(
            ["worktree", "remove", "--force", "--force", args.worktreePath],
            { cwd: projectRoot, timeoutMs: 60_000 },
          );
        } catch {
          try {
            await removeWorktreeDirectoryWithRecovery(args.worktreePath);
          } finally {
            // Even when the directory could not be removed (a Windows handle
            // still open), drop git's registration so the path is reusable.
            await runGit(["worktree", "unlock", args.worktreePath], { cwd: projectRoot, timeoutMs: 15_000 });
            await runGit(["worktree", "prune"], { cwd: projectRoot, timeoutMs: 30_000 });
          }
        }
      });
    } catch (error) {
      cleanupErrors.push(`worktree cleanup failed: ${error instanceof Error ? error.message : String(error)}`);
    }

    if (!args.branchRef) return cleanupErrors;
    try {
      // Stopped before `worktree add -b` made it: already clean.
      const exists = await runGit(
        ["show-ref", "--verify", "--quiet", `refs/heads/${args.branchRef}`],
        { cwd: projectRoot, timeoutMs: 8_000 },
      );
      if (exists.exitCode === 1) return cleanupErrors;
      const result = await runGit(
        ["branch", "-D", args.branchRef],
        { cwd: projectRoot, timeoutMs: 30_000 },
      );
      if (result.exitCode !== 0) {
        const message = (result.stderr || result.stdout).trim();
        cleanupErrors.push(`branch cleanup failed: ${message || `git branch -D exited ${result.exitCode}`}`);
      }
    } catch (error) {
      cleanupErrors.push(`branch cleanup failed: ${error instanceof Error ? error.message : String(error)}`);
    }
    return cleanupErrors;
  }

  /**
   * Before a chat launch retries a failed checkout, clear whatever an earlier
   * attempt left at the lane's reserved worktree path
   * (`<worktreesDir>/<slug>-<laneId[0:8]>`), which would otherwise make every
   * retry's `worktree add` fail. Deliberately narrow: nothing happens when a
   * lane row owns the id or the path, the path must sit inside the worktrees
   * dir, and the branch checked out there is only deleted when it is an
   * auto-lane temporary branch no lane row references.
   */
  async function cleanupReservedWorktree(args: { laneId: string; name: string }): Promise<void> {
    const laneId = requireNormalizedUuid(args.laneId, "A reserved lane id must be a UUID.");
    if (getLaneRow(laneId)) return;
    // A reservation saved by an older version points at the uncapped folder.
    const candidates = [
      laneWorktreeFolderName(args.name, laneId),
      legacyLaneWorktreeFolderName(args.name, laneId),
    ];
    for (const folderName of new Set(candidates)) {
      await cleanupReservedWorktreeAt(laneId, path.join(worktreesDir, folderName));
    }
  }

  async function cleanupReservedWorktreeAt(laneId: string, worktreePath: string): Promise<void> {
    if (!isDirectlyInsideManagedWorktreesDir(normAbs(worktreePath))) return;
    if (pendingWorktreeCreationPaths.has(normAbs(worktreePath))) return;
    const owner = db.get<{ id: string }>(
      "select id from lanes where project_id = ? and worktree_path = ? limit 1",
      [projectId, worktreePath],
    );
    if (owner) return;

    const canonicalWorktreePath = canonicalPath(worktreePath);
    const isReservedPath = (candidate: string) =>
      pathsEqual(candidate, worktreePath) || pathsEqual(candidate, canonicalWorktreePath);
    let registeredBranch: string | null = null;
    let registered = false;
    const listed = await runGit(["worktree", "list", "--porcelain"], { cwd: projectRoot, timeoutMs: 15_000 });
    if (listed.exitCode === 0) {
      let current: string | null = null;
      for (const line of listed.stdout.split(/\r?\n/)) {
        if (line.startsWith("worktree ")) {
          current = line.slice("worktree ".length).trim();
          if (isReservedPath(current)) registered = true;
        } else if (line.startsWith("branch ") && current && isReservedPath(current)) {
          registeredBranch = line.slice("branch ".length).trim().replace(/^refs\/heads\//, "");
        }
      }
    }
    if (!registered && !fs.existsSync(worktreePath)) return;

    // A placeholder this launch made, never a branch someone named.
    const branchRef = registeredBranch
      && (await isTemporaryLaneBranch(registeredBranch))
      && !db.get<{ id: string }>(
        "select id from lanes where project_id = ? and branch_ref = ? limit 1",
        [projectId, registeredBranch],
      )
      ? registeredBranch
      : null;
    const cleanupErrors = await removeUnownedWorktreeAndBranch({ worktreePath, branchRef });
    if (cleanupErrors.length > 0) {
      logger.error("laneService.reserved_worktree_cleanup_failed", { laneId, worktreePath, cleanupErrors });
      throw new Error(`Could not clear the previous checkout at ${worktreePath}: ${cleanupErrors.join("; ")}`);
    }
    logger.info("laneService.reserved_worktree_cleaned", { laneId, worktreePath, branchRef });
  }

  async function cleanupCreatedWorktreeLaneAfterCreateFailure(args: {
    laneId: string;
    branchRef: string;
    worktreePath: string;
    cause: unknown;
    preserveCreatedLane?: boolean;
  }): Promise<never> {
    const cleanupErrors: string[] = [];
    const originalMessage = args.cause instanceof Error ? args.cause.message : String(args.cause);

    if (args.preserveCreatedLane) {
      invalidateLaneListCache();
      logger.warn("laneService.lane_create_cleanup_skipped_after_absorb", {
        laneId: args.laneId,
        branchRef: args.branchRef,
        worktreePath: args.worktreePath,
        error: originalMessage,
      });
      throw args.cause instanceof Error ? args.cause : new Error(originalMessage);
    }

    try {
      // A lane that never finished being created never counted as created, and
      // nothing ran inside it. Tombstoning it would invent a lane.
      cleanupLaneDatabaseRows(args.laneId, { tombstoneMode: "none" });
      invalidateLaneListCache();
    } catch (error) {
      cleanupErrors.push(`database cleanup failed: ${error instanceof Error ? error.message : String(error)}`);
    }

    cleanupErrors.push(...await removeUnownedWorktreeAndBranch({
      worktreePath: args.worktreePath,
      branchRef: args.branchRef,
    }));

    if (cleanupErrors.length > 0) {
      logger.error("laneService.lane_create_cleanup_failed", {
        laneId: args.laneId,
        branchRef: args.branchRef,
        worktreePath: args.worktreePath,
        // The Error itself, so `logBridge` lifts it into the Sentry event and
        // the issue groups by the real failure; `errorText` keeps the sentence
        // on disk, which `JSON.stringify` writes an Error without. The cause is
        // `unknown`, so only an `Error` cause becomes the captured exception.
        error: args.cause instanceof Error ? args.cause : undefined,
        errorText: originalMessage,
        cleanupErrors,
      });
      throw new Error(`${originalMessage} Cleanup after failed lane creation also failed: ${cleanupErrors.join("; ")}`);
    }

    throw args.cause instanceof Error ? args.cause : new Error(originalMessage);
  }

  /**
   * Validate that a lane may be archived. Throws for a missing lane, the
   * primary lane, or a member of an active PR group; returns null when the lane
   * is already archived (nothing to do) and the row otherwise.
   *
   * Split out so the public `archive` can run the guards before firing the
   * environment-teardown hook, without the hook and the archive body having to
   * repeat the checks.
   */
  const readArchivableLaneRow = (laneId: string): LaneRow | null => {
    const row = getLaneRow(laneId);
    if (!row) throw new Error(`Lane not found: ${laneId}`);
    if (row.lane_type === "primary") {
      throw new Error("Primary lane cannot be archived");
    }
    if (row.status === "archived") return null;
    return row;
  };

  /** `simctl` for the Apple device release, outside any simulator service. */
  const runAppleCommand = async (
    command: string,
    commandArgs: string[],
    options?: { timeoutMs?: number },
  ): Promise<{ stdout: string; stderr: string }> => {
    const result = await execFileAsync(command, commandArgs, {
      timeout: options?.timeoutMs ?? 30_000,
      // No console window on Windows, and no argv shell parsing on any
      // platform — the simctl arguments are literal.
      windowsHide: true,
    });
    return { stdout: result.stdout?.toString() ?? "", stderr: result.stderr?.toString() ?? "" };
  };

  /**
   * The lane's Apple device and build cache, on archive and on delete.
   *
   * Not awaited by the caller: `simctl delete` can take tens of seconds on a
   * large device set, and the lane change is already done. An ADE device is
   * deleted with all its data; an attached one is released. See
   * `releaseLaneAppleDevice`.
   */
  const releaseAppleSideOfLane = (
    laneId: string,
    options: { worktreePath: string | null; removeRecordings: boolean },
  ): void => {
    void releaseLaneAppleDevice({
      laneId,
      projectRoot,
      store: db,
      run: runAppleCommand,
      // DerivedData runs to gigabytes; see removeTreeOffProcess.
      removeDirectory: removeTreeOffProcess,
      removeRecordings: options.removeRecordings,
      derivedDataDirectories: options.worktreePath && !pathsEqual(path.resolve(options.worktreePath), path.resolve(projectRoot))
        ? [appleLaneDerivedDataPath(options.worktreePath)]
        : [],
      logger,
    }).catch((error: unknown) => {
      logger.warn("lane.apple_release_failed", {
        laneId,
        error: error instanceof Error ? error.message : String(error),
      });
    });
  };

  /**
   * The lane's Android AVD, on archive and on delete: an AVD ADE made is
   * deleted, the user's own AVD stays as it is. Not awaited, like the Apple side. Works with no emulator service: it never
   * stops an emulator, and a running AVD is kept with its row.
   */
  const releaseAndroidSideOfLane = (laneId: string): void => {
    const repo = sqlAndroidLaneDeviceRepo(db);
    void releaseAndroidLaneDevice(laneId, repo, { logger })
      .then((result) => {
        if (result.reason) logger.info("lane.android_release_note", { laneId, reason: result.reason });
      })
      .catch((error: unknown) => {
        logger.warn("lane.android_release_failed", {
          laneId,
          error: error instanceof Error ? error.message : String(error),
        });
      });
    // The lane's extra devices are ADE's: each one is deleted too. A running
    // one keeps its row, and the cleanup pass ends it later.
    void releaseAndroidLaneExtras(laneId, repo, { logger })
      .then((result) => {
        if (result.kept.length) logger.info("lane.android_extras_kept", { laneId, kept: result.kept });
      })
      .catch((error: unknown) => {
        logger.warn("lane.android_extras_release_failed", {
          laneId,
          error: error instanceof Error ? error.message : String(error),
        });
      });
  };

  /**
   * The archive itself: stop the lane's running work, run whatever the caller
   * wants done between that and the status write, then write the archived
   * status, invalidate caches, announce it.
   *
   * Takes the already-validated row rather than re-reading it: the caller
   * guards first, and `archive` awaits a teardown in between, so a second read
   * here could find the lane gone and throw "Lane not found" out of an archive
   * that had already stopped the lane's work.
   *
   * `afterStopWork` is how the public `archive` gets its environment teardown to
   * run AFTER the processes are stopped — a `compose down` racing live PTYs
   * still bound to the stack is how services came back up half-dead.
   * `archiveAndReclaim` passes nothing and runs its own teardown later.
   */
  const archiveLaneCore = async (
    laneId: string,
    row: LaneRow,
    options: { afterStopWork?: () => Promise<void>; autoArchive?: LaneLifecycleEvent["autoArchive"] } = {},
  ): Promise<void> => {
    // Before the status write, so a failure leaves the lane visible and still
    // owned rather than hidden with live processes behind it.
    await stopLaneRuntimeWork(laneId);
    await options.afterStopWork?.();

    const now = new Date().toISOString();
    db.run("update lanes set status = 'archived', archived_at = ? where id = ? and project_id = ?", [now, laneId, projectId]);
    // What the lane's chats added on other machines goes too (unpushed work
    // in a copy there stays, as an archived chat can come back). Never
    // awaited: a slow or asleep machine must not hold the archive.
    try {
      teardownDeps?.agentChatService?.releaseRemoteWorkForLane?.(laneId, "archived");
    } catch (error) {
      logger.warn("lane.archive.remote_work_release_failed", { laneId, error: error instanceof Error ? error.message : String(error) });
    }
    // The lane's chats go with it: a chat with no lane to work in has nothing
    // to do in the Work list. Archived, not deleted — restore brings them back.
    try {
      teardownDeps?.sessionService?.archiveSessionsForLane(laneId, now);
    } catch (error) {
      logger.warn("lane.archive.sessions_archive_failed", {
        laneId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
    invalidateLanePathCaches();
    // An archived lane keeps nothing on the Apple side but its recordings: the
    // device (if ADE made it) and the build cache are deleted, and unarchiving
    // makes a new device on the next ask.
    releaseAppleSideOfLane(laneId, { worktreePath: row.worktree_path || null, removeRecordings: false });
    releaseAndroidSideOfLane(laneId);
    broadcastLifecycleEvent({
      type: "lane-archived",
      laneId,
      laneName: row.name,
      color: row.color,
      branchRef: row.branch_ref,
      folder: row.folder,
      ...(options.autoArchive ? { autoArchive: { ...options.autoArchive, projectRoot } } : {}),
    });
  };

  /** Best-effort: every OpenCode server lets go of a lane folder that is about to move or go. */
  const releaseOpenCodeLaneFolder = async (laneId: string, folder: string): Promise<void> => {
    try {
      await releaseOpenCodeDirectory(folder, logger);
    } catch (error) {
      logger.warn("lane.release_opencode_folder_failed", {
        laneId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  };

  /**
   * Stop everything a lane is still running: chat sessions, PTY sessions, file
   * watchers, and the rebase machinery watching it.
   *
   * Shared by `archive` and `archiveAndReclaim` so a step added for one cannot
   * be forgotten by the other. `delete` runs the same steps through its own
   * `runStep` progress reporting (the delete dialog shows each one), so it
   * stays separate on purpose — keep the two in sync when adding a step.
   *
   * Best-effort per step: a lane must still archive when one watcher refuses
   * to stop, and the caller's port-lease release is what actually needs the
   * processes gone.
   */
  const stopLaneRuntimeWork = async (laneId: string): Promise<void> => {
    const warn = (step: string, error: unknown): void => {
      logger.warn("lane_runtime_teardown.step_failed", {
        laneId,
        step,
        error: error instanceof Error ? error.message : String(error),
      });
    };
    try {
      await teardownDeps?.agentChatService?.disposeForLane(laneId);
    } catch (error) { warn("stop_chats", error); }
    try {
      teardownDeps?.ptyService?.disposeForLane(laneId);
    } catch (error) { warn("stop_ptys", error); }
    try {
      teardownDeps?.fileWatcherService?.stopAllForWorkspace(laneId);
    } catch (error) { warn("stop_watchers", error); }
    try {
      await teardownDeps?.macDesktopService?.destroyForLane(laneId);
    } catch (error) { warn("destroy_mac_desktop", error); }
    try {
      await teardownDeps?.appControlService?.stopForLane(laneId);
    } catch (error) { warn("stop_app_control", error); }
    try {
      await teardownDeps?.iosSimulatorService?.stopForLane(laneId);
    } catch (error) { warn("stop_apple_device", error); }
    try {
      await teardownDeps?.androidEmulatorService?.stopForLane(laneId);
    } catch (error) { warn("stop_android_device", error); }
  };

  const missingWorktreeRecreates = new Map<string, Promise<RecreateMissingWorktreeResult>>();

  const recreateMissingWorktreeOnce = async (laneId: string): Promise<RecreateMissingWorktreeResult> => {
    const row = getLaneRow(laneId);
    if (!row) return { recreated: false, reason: "Lane not found." };
    // Archived lanes go through Restore; the primary lane IS the project root.
    if (row.status === "archived" || row.archived_at) return { recreated: false, reason: "The lane is archived." };
    if (row.lane_type === "primary") return { recreated: false, reason: "The primary lane has no separate worktree." };
    if (laneReclaimInFlight.has(laneId) || deleteProgressByLaneId.get(laneId)?.overallStatus === "running") {
      return { recreated: false, reason: "The lane is being deleted or reclaimed." };
    }
    const configured = typeof row.worktree_path === "string" ? row.worktree_path.trim() : "";
    if (!configured) return { recreated: false, reason: "The lane has no worktree configured." };
    const targetPath = normAbs(configured);
    if (fs.existsSync(targetPath)) return { recreated: false };
    // A folder the user placed elsewhere (another drive, a path from another
    // machine) is not ADE's to rebuild; it may only be unmounted.
    if (!isDirectlyInsideManagedWorktreesDir(targetPath)) {
      return { recreated: false, reason: `The worktree lives outside ${BRAND.NAME}'s worktrees folder.` };
    }
    if (await hasSymlinkInManagedPath(path.dirname(targetPath), targetPath)) {
      return { recreated: false, reason: "The worktree path goes through a symbolic link." };
    }
    const branchName = branchNameForDelete(row.branch_ref, "origin");
    if (!branchName) return { recreated: false, reason: "The lane has no branch." };

    const storageLock = acquireStorageLifecycleLock({
      laneId,
      worktreePath: targetPath,
      ownerLabel: `Recreate worktree: ${row.name}`,
    });
    try {
      return await runGitWorktreeMutation(async (): Promise<RecreateMissingWorktreeResult> => {
        // Re-check under the mutation queue: another writer may have rebuilt
        // or claimed the folder, or archived, reclaimed or deleted the lane,
        // while this call waited.
        if (fs.existsSync(targetPath)) return { recreated: false };
        const current = getLaneRow(laneId);
        if (!current || current.status === "archived" || current.archived_at
          || laneReclaimInFlight.has(laneId) || deleteProgressByLaneId.get(laneId)?.overallStatus === "running") {
          return { recreated: false, reason: "The lane changed while waiting to rebuild its worktree." };
        }
        const localBranch = await runGit(
          ["show-ref", "--verify", "--quiet", `refs/heads/${branchName}`],
          { cwd: projectRoot, timeoutMs: 8_000 },
        );
        if (localBranch.exitCode !== 0) {
          return { recreated: false, reason: `Branch '${branchName}' no longer exists locally.` };
        }
        const worktrees = await listGitWorktrees();
        const branchKey = normalizeBranchKey(branchName);
        const holder = worktrees.find((wt) =>
          !wt.isBare && normalizeBranchKey(wt.branch) === branchKey && !pathsEqual(wt.path, targetPath));
        if (holder) {
          return { recreated: false, reason: `Branch '${branchName}' is checked out at '${holder.path}'.` };
        }
        if (worktrees.some((wt) => pathsEqual(wt.path, targetPath))) {
          // Path-scoped: clears only this lane's stale entry. Fails (and so
          // refuses) on a locked worktree, which is what a lock is for.
          await runGitOrThrow(["worktree", "remove", "--force", targetPath], { cwd: projectRoot, timeoutMs: 30_000 });
        }
        const untrack = trackPendingWorktreeCreation(targetPath, row.branch_ref);
        try {
          await runGitOrThrow(["worktree", "add", targetPath, branchName], { cwd: projectRoot, ...TREE_WRITE_GIT_LIMITS });
          refreshNewWorktreeIndexSoon(targetPath);
        } catch (error) {
          // The folder was absent before `add`, so anything there now is this
          // failed attempt's. Clear it and its registration, or every later
          // attempt would see a folder and stop without a reason.
          await runGit(["worktree", "remove", "--force", targetPath], { cwd: projectRoot, timeoutMs: 30_000 }).catch(() => null);
          if (fs.existsSync(targetPath)) await removeWorktreeDirectoryWithRecovery(targetPath).catch(() => undefined);
          // With the folder gone, a path-scoped `remove` clears an entry the
          // first one could not. Never a repository-wide `prune`: that would
          // also drop other lanes whose folders are only briefly missing.
          await runGit(["worktree", "remove", "--force", targetPath], { cwd: projectRoot, timeoutMs: 30_000 }).catch(() => null);
          throw error;
        } finally {
          untrack();
        }
        invalidateLanePathCaches();
        logger.info("lane.worktree_recreated", { laneId, worktreePath: targetPath, branch: branchName });
        return { recreated: true, worktreePath: targetPath, branch: branchName };
      });
    } finally {
      storageLock.release();
    }
  };

  // Named so a few methods (branch-drift resolution) can delegate to sibling
  // methods instead of duplicating their transaction/rollback handling.
  const {
    readGitUserName,
    listBranchNames,
    isTemporaryLaneBranch,
    setTemporaryBranchMarker,
    resolveCreateBranchRef,
    ...branchNamingApi
  } = createLaneBranchNaming({
    db,
    projectId,
    projectRoot,
    defaultBaseRef,
    logger,
    getNewLaneDefaultsForCreate,
    getNewLaneSettings: () => newLaneSettings,
    getValidateNewLaneTemplateId: () => validateNewLaneTemplateId,
    getLaneRow,
    getAllLaneRows: () => getAllLaneRows(false),
    findActiveBranchOwner,
    normalizeBranchKey,
    autoLaneIdentityInFlight,
    renameLane: (args) => laneServiceApi.rename(args),
    updateBranchRef: (laneId, branchRef) => laneServiceApi.updateBranchRef(laneId, branchRef),
    invalidateLaneListCache,
    broadcastLifecycleEvent,
  });

  /**
   * The lane delete itself. `onAccepted` runs once its checks passed and it
   * starts to stop and remove things: a `background` caller answers there.
   */
  const runLaneDelete = async (
    args: DeleteLaneArgs,
    runtimeOpts: LaneDeleteRuntimeOptions | undefined,
    onAccepted: () => void,
  ): Promise<DeleteLaneResult> => {
    const {
      laneId,
      deleteBranch = true,
      deleteRemoteBranch = false,
      requireRemoteBranchDelete = false,
      remoteName = "origin",
      force = false
    } = args;
    const row = getLaneRow(laneId);
    if (!row) throw new Error(`Lane not found: ${laneId}`);
    if (laneReclaimInFlight.has(laneId)) {
      throw new Error("Archive & Reclaim is already running for this lane.");
    }
    if (deleteProgressByLaneId.get(laneId)?.overallStatus === "running") {
      throw new Error(`Lane delete is already running: ${laneId}`);
    }
    if (row.lane_type === "primary") {
      throw new Error("Primary lane cannot be deleted");
    }
    const deleteOperation = (() => {
      try {
        return operationService?.start({
          laneId: null,
          kind: "lane_delete",
          metadata: {
            laneId,
            laneName: row.name,
            laneType: row.lane_type,
            branchRef: row.branch_ref,
            deleteBranch,
            deleteRemoteBranch,
            force,
          },
        }) ?? null;
      } catch (error) {
        logger.warn("lane.delete.operation_start_failed", { laneId, error: error instanceof Error ? error.message : String(error) });
        return null;
      }
    })();
    const finishDeleteOperation = (
      status: "succeeded" | "failed",
      metadataPatch: Record<string, unknown>,
    ): void => {
      if (!deleteOperation?.operationId) return;
      try {
        operationService?.finish({
          operationId: deleteOperation.operationId,
          status,
          metadataPatch,
        });
      } catch (error) {
        logger.warn("lane.delete.operation_finish_failed", { laneId, status, error: error instanceof Error ? error.message : String(error) });
      }
    };
    const worktreeMetadataPath = row.worktree_path
      ? path.join(projectRoot, ".git", "worktrees", path.basename(row.worktree_path))
      : "";
    const worktreeRegistered = Boolean(worktreeMetadataPath) && fs.existsSync(worktreeMetadataPath);
    // Every lane owns a real worktree now, wherever it lives — deleting one
    // removes the checkout. Legacy `attached` rows are no exception; the
    // safety rails below are what keep an arbitrary path safe to remove, not
    // the lane type.
    const hasWorktree =
      Boolean(row.worktree_path) &&
      (fs.existsSync(row.worktree_path) || worktreeRegistered);
    const stepNames: LaneDeleteStepName[] = [];
    if (hasWorktree) stepNames.push("git_status");
    stepNames.push("stop_chats", "stop_ptys", "stop_watchers", "cleanup_env");
    if (hasWorktree) stepNames.push("git_worktree_remove");
    if (deleteBranch && row.branch_ref) stepNames.push("git_branch_delete");
    // The remote branch is a network call. Unless the caller requires it, it
    // runs after the local delete, and a failure there retries in the
    // background instead of holding the lane in the list.
    const remoteBranchStep = deleteRemoteBranch && Boolean(row.branch_ref);
    const remoteBranchAfterLocal = !requireRemoteBranchDelete;
    if (remoteBranchStep && !remoteBranchAfterLocal) stepNames.push("git_remote_branch_delete");
    stepNames.push("pack_dir_remove", "database_cleanup");
    if (remoteBranchStep && remoteBranchAfterLocal) stepNames.push("git_remote_branch_delete");

    const progress: LaneDeleteProgress = {
      laneId,
      steps: stepNames.map((name): LaneDeleteStep => ({ name, status: "pending" })),
      startedAt: new Date().toISOString(),
      overallStatus: "running",
      cancellable: false
    };
    const findStep = (name: LaneDeleteStepName): LaneDeleteStep | undefined =>
      progress.steps.find((s) => s.name === name);

    const nonFatalFailures: Array<{ step: LaneDeleteStepName; message: string }> = [];
    const recordNonFatalFailure = (step: LaneDeleteStepName, message: string): void => {
      nonFatalFailures.push({ step, message });
      logger.warn("lane.delete.non_fatal_step_failed", { laneId, step, error: message });
    };

    const runStep = async (
      name: LaneDeleteStepName,
      work: () => Promise<{ detail?: string } | void>,
      options?: { fatal?: boolean },
    ): Promise<void> => {
      const step = findStep(name);
      if (!step) return;
      const fatal = options?.fatal !== false;
      step.status = "running";
      step.startedAt = new Date().toISOString();
      broadcastDeleteEvent(progress);
      await new Promise<void>((resolve) => setImmediate(resolve));
      const t0 = Date.now();
      try {
        const result = await work();
        step.detail = result?.detail;
        step.status = "completed";
      } catch (error) {
        const errorMessage = error instanceof Error ? error.message : String(error);
        step.status = fatal ? "failed" : "warning";
        step.errorMessage = errorMessage;
        step.completedAt = new Date().toISOString();
        step.durationMs = Date.now() - t0;
        if (!fatal) {
          recordNonFatalFailure(name, errorMessage);
        }
        broadcastDeleteEvent(progress);
        if (fatal) throw error;
        return;
      }
      step.completedAt = new Date().toISOString();
      step.durationMs = Date.now() - t0;
      if (step.durationMs >= 500) {
        logger.info("lane.delete.step", { laneId, step: name, durationMs: step.durationMs });
      }
      broadcastDeleteEvent(progress);
    };

    const finalize = (status: LaneDeleteProgress["overallStatus"]): void => {
      if (status === "failed" || status === "cancelled") {
        for (const step of progress.steps) {
          if (step.status === "pending") step.status = "skipped";
        }
      }
      progress.overallStatus = status;
      progress.completedAt = new Date().toISOString();
      progress.cancellable = false;
      broadcastDeleteEvent(progress);
    };

    let storageLock: ReturnType<typeof acquireStorageLifecycleLock>;
    try {
      storageLock = acquireStorageLifecycleLock({
        laneId,
        worktreePath: row.worktree_path,
        ownerLabel: `Delete: ${row.name}`,
      });
    } catch (error) {
      finishDeleteOperation("failed", { error: error instanceof Error ? error.message : String(error) });
      throw error;
    }
    broadcastDeleteEvent(progress);
    // `cancelDelete` stops the worktree removal through this. Nothing else
    // in the delete listens: once the folder is gone, the rest must finish.
    const deleteGitWrite = beginLaneGitWrite(null, undefined, `delete:${laneId}`);
    const throwIfDeleteStopped = (): void => {
      if (deleteGitWrite.signal.aborted) throw new AdeExpectedError(LANE_DELETE_CANCEL_MESSAGE, "user");
    };
    // Open only while the queue wait or a `worktree remove` listens for
    // the stop. The UI reads the broadcast copy, so publish each change.
    const setDeleteStoppable = (stoppable: boolean): void => {
      deleteGitWrite.setStoppable(stoppable);
      if (progress.cancellable === stoppable) return;
      progress.cancellable = stoppable;
      broadcastDeleteEvent(progress);
    };

    let endCursorWorkspaceRetire: ((outcome: "deleted" | "kept") => void) | null = null;
    let laneDeleted = false;
    try {
      if (deleteBranch && row.branch_ref) {
        branchesBeingDeleted.set(laneId, branchNameForDelete(row.branch_ref, remoteName.trim() || "origin"));
      }
      const { adeDir: packAdeDir, lanePackDir } = lanePackDirectory(projectRoot, laneId);
      if (await hasSymlinkInManagedPath(packAdeDir, lanePackDir)) {
        throw new Error(`${BRAND.NAME} will not delete generated lane data through a symbolic link.`);
      }
      if (hasWorktree) {
        await runStep("git_status", async () => {
          if (!(await isExpectedGitWorktreeRoot(row.worktree_path))) {
            return { detail: fs.existsSync(row.worktree_path) ? "stale worktree directory" : "missing worktree directory" };
          }
          const unsavedWork = await describeUnsavedWorktreeWork(row.worktree_path);
          // Force keeps a copy of the lane, but a copy cannot hold another
          // repository. Refused here, before anything is stopped, and
          // without offering a force that would refuse too.
          const otherRepoWork = unsavedWork ? await describeWorkInOtherRepos(row.worktree_path) : null;
          if (otherRepoWork) throw new AdeExpectedError(`${otherRepoWork} ${NESTED_REPO_WORK_NOT_KEPT}`, "user");
          if (unsavedWork && !force) {
            logger.info("lane.delete.unsaved_work", { laneId, reason: unsavedWork });
            // An answer for the user, not a defect: keep it out of Sentry issues.
            throw new AdeExpectedError(`${unsavedWork} Enable force delete after confirming warnings.`, "user");
          }
          return { detail: unsavedWork ? "dirty (force enabled)" : "clean" };
        });
      }

      // The checks passed: from here the delete stops and removes things, and
      // it finishes here even when the caller that started it is gone.
      onAccepted();

      // Stopping a chat drops its agent's id from the chat's record, and
      // Recently deleted needs that id to bring the chat back with the lane.
      // The live chats are written first: a file can trail its chat, and a
      // reopened copy whose own session is missing would be saved under the
      // session it was copied from, losing every turn since.
      let chatRecordsBeforeStop: Map<string, Record<string, unknown>> | undefined;
      try {
        teardownDeps?.agentChatService?.persistChatRecordsForLane?.(laneId);
      } catch (error) {
        logger.warn("lane.delete.chat_records_persist_failed", { laneId, error: error instanceof Error ? error.message : String(error) });
      }
      try {
        chatRecordsBeforeStop = readLaneChatRecords(db, {
          laneId,
          chatSessionsDir: resolveAdeLayout(projectRoot).chatSessionsDir,
        });
      } catch (error) {
        logger.warn("lane.delete.chat_records_read_failed", { laneId, error: error instanceof Error ? error.message : String(error) });
      }

      // No Cursor SDK worker may run in the folder or start in it again: a
      // title or summary job one second after the delete rebuilt
      // `<lane>/.ade/cache/cursor-sdk/…/state/index.db` and kept its worker
      // alive. Pi, Droid and Copilot workers end with their chats (the pools
      // dispose on the last release); only Cursor keeps warm workers.
      if (hasWorktree && row.worktree_path) {
        try {
          endCursorWorkspaceRetire = await retireCursorSdkWorkspace(row.worktree_path);
        } catch (error) {
          logger.warn("lane.delete.cursor_workers_stop_failed", { laneId, error: error instanceof Error ? error.message : String(error) });
        }
      }

      await runStep("stop_chats", async () => {
        const svc = teardownDeps?.agentChatService;
        if (!svc) return { detail: "no service" };
        // Before the session rows go: what the lane's chats added on other
        // machines is removed there, save a copy holding work nobody
        // pushed (kept, as for an archive). Sent, never awaited.
        try {
          svc.releaseRemoteWorkForLane?.(laneId, "deleted");
        } catch (error) {
          logger.warn("lane.delete.remote_work_release_failed", { laneId, error: error instanceof Error ? error.message : String(error) });
        }
        const before = svc.countActiveForLane(laneId);
        if (before === 0) return { detail: "none active" };
        const disposed = await svc.disposeForLane(laneId, { deleting: true });
        return { detail: `closed ${disposed} ${disposed === 1 ? "chat" : "chats"}` };
      }, { fatal: false });

      await runStep("stop_ptys", async () => {
        const svc = teardownDeps?.ptyService;
        if (!svc) return { detail: "no service" };
        const before = svc.countActiveForLane(laneId);
        if (before === 0) return { detail: "none active" };
        const disposed = svc.disposeForLane(laneId);
        return { detail: `closed ${disposed} ${disposed === 1 ? "session" : "sessions"}` };
      });

      await runStep("stop_watchers", async () => {
        const svc = teardownDeps?.fileWatcherService;
        if (!svc) return { detail: "no service" };
        const before = svc.countActiveForWorkspace(laneId);
        const stopped = svc.stopAllForWorkspace(laneId);
        if (before === 0 && stopped === 0) return { detail: "none active" };
        return { detail: `stopped ${stopped} ${stopped === 1 ? "watcher" : "watchers"}` };
      });

      await runStep("destroy_mac_desktop", async () => {
        const svc = teardownDeps?.macDesktopService;
        if (!svc) return { detail: "no service" };
        const result = await svc.destroyForLane(laneId);
        return { detail: result.destroyed ? "display destroyed" : "no display" };
      }, { fatal: false });

      // Not a named step: the delete dialog's step list is a shared contract
      // (desktop and phone), and releasing App Control has nothing for the
      // user to watch. Best-effort, before the worktree goes away under the
      // app it launched.
      try {
        await teardownDeps?.appControlService?.stopForLane(laneId);
      } catch (error) {
        logger.warn("lane.delete.stop_app_control_failed", {
          laneId,
          error: error instanceof Error ? error.message : String(error),
        });
      }
      // The same for the lane's Apple device session, so its stream and
      // recording end before the device is deleted under them.
      try {
        await teardownDeps?.iosSimulatorService?.stopForLane(laneId);
      } catch (error) {
        logger.warn("lane.delete.stop_apple_device_failed", {
          laneId,
          error: error instanceof Error ? error.message : String(error),
        });
      }
      // And the lane's Android emulator, so the AVD is not running when the
      // release below deletes it.
      try {
        await teardownDeps?.androidEmulatorService?.stopForLane(laneId);
      } catch (error) {
        logger.warn("lane.delete.stop_android_device_failed", {
          laneId,
          error: error instanceof Error ? error.message : String(error),
        });
      }

      await runStep("cleanup_env", async () => {
        if (!runtimeOpts?.teardownEnv) return { detail: "no env to clean" };
        try {
          await runtimeOpts.teardownEnv();
          return { detail: "env cleaned" };
        } catch (err) {
          logger.warn("lane.delete.cleanup_env_failed", { laneId, error: err instanceof Error ? err.message : String(err) });
          return { detail: `warning: ${err instanceof Error ? err.message : String(err)}` };
        }
      });

      // Not a named step either (the dialog's step list is shared). OpenCode
      // servers outlive the lane's chats and keep watchers in its folder;
      // Windows then refuses the rename below for as long as they run.
      if (hasWorktree && row.worktree_path) await releaseOpenCodeLaneFolder(laneId, row.worktree_path);

      // Brief grace period so kernel-level handle releases settle on macOS before
      // git tries to unlink the worktree directory.
      await new Promise((resolve) => setTimeout(resolve, 250));

      // Before anything is removed, keep what the delete would lose: the
      // worktree's uncommitted files (a forced delete) and commits only this
      // lane's branch holds. Taken after the chats and terminals stopped, so
      // nothing writes after it. A save that fails stops the step that needed
      // it: a forced delete never discards work it could not keep.
      const refreshRemoteTrackingBranch = async (remote: string, branch: string): Promise<string> => {
        // What the remote holds now, so a push from elsewhere is saved too.
        const fetched = await runGitWithGithubAuthFallback(
          ["fetch", "--no-tags", remote, `+refs/heads/${branch}:refs/remotes/${remote}/${branch}`],
          { cwd: projectRoot, timeoutMs: 30_000 },
        );
        if (fetched.exitCode !== 0) {
          logger.warn("lane.delete.remote_refresh_failed", { laneId, remote, error: fetched.stderr.trim().split(/\r?\n/, 1)[0] });
        }
        // The commit the save keeps for the remote branch. A later retry only
        // deletes the branch while it still holds this one, so it can never
        // remove a push the save does not have.
        const tip = await runGit(["rev-parse", "--verify", "--quiet", `refs/remotes/${remote}/${branch}`], {
          cwd: projectRoot,
          timeoutMs: 8_000,
        });
        return tip.exitCode === 0 ? tip.stdout.trim() : "";
      };
      let savedRemoteBranchTip = "";
      let savedWorkPromise: Promise<void> | null = null;
      const ensureWorkSaved = (): Promise<void> => {
        savedWorkPromise ??= (async () => {
          const worktreeIsCheckout = hasWorktree
            && fs.existsSync(row.worktree_path)
            && await isExpectedGitWorktreeRoot(row.worktree_path);
          try {
            const remoteGoes = deleteRemoteBranch && row.branch_ref ? (remoteName.trim() || "origin") : null;
            if (remoteGoes) {
              savedRemoteBranchTip = await refreshRemoteTrackingBranch(remoteGoes, branchNameForDelete(row.branch_ref, remoteGoes));
            }
            progress.savedWork = await saveDeletedLaneSnapshot({
              projectRoot,
              laneId,
              laneName: row.name,
              branchName: row.branch_ref ? branchNameForDelete(row.branch_ref, remoteGoes ?? "origin") : null,
              worktreePath: worktreeIsCheckout ? row.worktree_path : null,
              branchGoes: deleteBranch,
              otherBranchesGoing: [...branchesBeingDeleted.entries()].filter(([otherLaneId]) => otherLaneId !== laneId).map(([, branch]) => branch),
              remoteGoes,
              // The same commit the retry lease uses; the snapshot reads the
              // ref itself only when the capture came back empty.
              remoteTip: savedRemoteBranchTip || null,
            });
          } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            // The error itself, not its text: a failure only the user can fix
            // (a file Windows reserves, `NUL`) is marked so, and the log bridge
            // and the action's capture both read that mark.
            logger.error("lane.delete.save_work_failed", { laneId, error });
            throw carryExpected(error, new Error(`${BRAND.NAME} could not save this lane's unsaved work, so it did not delete it: ${message}`));
          }
          if (progress.savedWork) {
            logger.info("lane.delete.work_saved", {
              laneId,
              snapshotId: progress.savedWork.id,
              uncommitted: progress.savedWork.uncommitted,
            });
            await laneServiceApi.pruneDeletedLanes();
          }
        })();
        return savedWorkPromise;
      };

      // Without a folder the branch steps are the first to save, and their
      // failures are only warnings: a failed save must stop the delete.
      if (!hasWorktree && (deleteBranch || deleteRemoteBranch)) await ensureWorkSaved();

      if (hasWorktree) {
        // The one slow step with no progress to watch, so the user can stop
        // it (see setDeleteStoppable). It also waits here behind other lane
        // git writes.
        await runStep("git_worktree_remove", async () => {
          await ensureWorkSaved();
          const targetPath = normAbs(row.worktree_path);
          // Rails that must hold for ANY worktree path, not just the ones ADE
          // created: never the repository itself, never the worktrees folder,
          // never through a symlink, and never a directory that is not the
          // root of a Git worktree.
          if (protectedRootPaths.has(targetPath) || protectedRootPaths.has(canonicalPath(targetPath))) {
            throw new Error(`${BRAND.NAME} will not remove the project's own folder.`);
          }
          const managedWorktreePath = residualWorktreeCleanup.isDirectManagedWorktreePath(targetPath);
          if (managedWorktreePath) {
            // A managed path is a direct child of the worktrees folder under
            // one of its two spellings. Walking from that same spelling is
            // what keeps a symlinked project root from reading as a redirect
            // planted inside the folder.
            if (await hasSymlinkInManagedPath(path.dirname(targetPath), targetPath)) {
              throw new Error(`${BRAND.NAME} will not remove a lane folder through a symbolic link.`);
            }
          } else {
            const symlink = await isSymbolicLinkPath(targetPath);
            const directoryExists = fs.existsSync(targetPath);
            const recognizedRoot = directoryExists && !symlink && await isExpectedGitWorktreeRoot(targetPath);
            // A folder ADE did not create is removed only by `git worktree remove`
            // while Git still claims it. Once Git has forgotten it, the lane row
            // can go and the directory stays until the user deletes it.
            if (symlink || (directoryExists && !recognizedRoot)) {
              const worktrees = await listGitWorktrees();
              const canonicalTarget = canonicalPath(targetPath);
              const stillRegistered = worktrees.some((worktree) =>
                !worktree.isBare && (
                  worktree.path === targetPath || canonicalPath(worktree.path) === canonicalTarget
                )
              );
              if (!stillRegistered) {
                progress.leftoverWorktree = {
                  path: targetPath,
                  canDelete: !symlink,
                  laneName: row.name,
                };
                return {
                  detail: symlink
                    ? `left symlink on disk: ${targetPath}`
                    : `left on disk: ${targetPath}`,
                };
              }
              if (symlink) {
                throw new Error(`${BRAND.NAME} will not remove a lane folder through a symbolic link.`);
              }
            }
          }
          setDeleteStoppable(true);
          return runGitWorktreeMutation(async () => {
            setDeleteStoppable(false);
            const removeArgs = ["worktree", "remove"];
            if (force) removeArgs.push("--force");
            removeArgs.push(row.worktree_path);
            const isStillRegisteredWorktree = async (): Promise<boolean> => {
              try {
                const worktrees = await listGitWorktrees();
                const target = normAbs(row.worktree_path);
                return worktrees.some((wt) => wt.path === target);
              } catch {
                return fs.existsSync(worktreeMetadataPath);
              }
            };
            const pruneWorktreesBestEffort = pruneGitWorktrees;
            const removeResidualDirectory = async (detail: string, failurePrefix?: string) => {
              try {
                await removeWorktreeDirectoryWithRecovery(row.worktree_path);
              } catch (rmError) {
                const cleanupMessage = `${failurePrefix ? `${failurePrefix}; ` : ""}manual cleanup failed: ${
                  rmError instanceof Error ? rmError.message : String(rmError)
                }`;
                const pruneFailure = await pruneWorktreesBestEffort();
                const fullMessage = pruneFailure
                  ? `${cleanupMessage}; git worktree prune failed: ${pruneFailure}`
                  : cleanupMessage;
                if (await isStillRegisteredWorktree()) {
                  throw new Error(fullMessage);
                }
                residualWorktreeCleanup.recordFailure({
                  laneId,
                  branchRef: row.branch_ref,
                  worktreePath: row.worktree_path,
                  error: fullMessage,
                });
                recordNonFatalFailure("git_worktree_remove", fullMessage);
                return { detail: `${detail}; warning: ${fullMessage}` };
              }
              residualWorktreeCleanup.deleteRow(row.worktree_path);
              const pruneFailure = await pruneWorktreesBestEffort();
              if (pruneFailure) {
                const message = `git worktree prune failed: ${pruneFailure}`;
                if (await isStillRegisteredWorktree()) {
                  throw new Error(message);
                }
                recordNonFatalFailure("git_worktree_remove", message);
                return { detail: `${detail}; warning: ${message}` };
              }
              return { detail };
            };
            // Windows: deleting a few hundred thousand node_modules files
            // one at a time (each scanned by Defender) takes minutes, and
            // every other lane delete in the project waits behind it in
            // this queue. Renaming the checkout aside is instant on the
            // same volume; once Git prunes the now-missing worktree the
            // lane is gone, and the files are removed after the queue moves
            // on. The git_status step already refused a dirty tree without
            // `force`, which is the check `git worktree remove` would make.
            const renameAsideWorktree = async (): Promise<{ detail: string } | null> => {
              if (process.platform !== "win32") return null;
              const target = normAbs(row.worktree_path);
              if (!fs.existsSync(target) || !(await isExpectedGitWorktreeRoot(target))) return null;
              // Git refuses to remove a worktree with submodules unless forced.
              if (!force && fs.existsSync(path.join(target, ".gitmodules"))) return null;
              // Only a folder Git lists as this worktree is renamed: pruning
              // the missing entry is what makes the rename a removal.
              if ((await isListedGitWorktree(target)) !== true) return null;
              // Git kept the worktree (it is locked, or prune failed): the
              // folder is back and `git worktree remove` decides.
              const { trashPath } = await moveWorktreeAsideAndPrune(target, {
                moveAside: async (folder) => {
                  try {
                    // The lane's chats, terminals and agent CLIs were just
                    // stopped, and Windows keeps their processes' handles
                    // (a shell's cwd, an MCP child, a worker) for a few
                    // seconds after: the rename waits for them to let go,
                    // as Archive & Reclaim's does, instead of falling back
                    // at once to a removal that stops at the first held file.
                    return await moveLaneFolderAsideWhenReleased(folder, { waitMs: LANE_DELETE_FOLDER_RELEASE_WAIT_MS });
                  } catch (error) {
                    // A handle still open inside the tree blocks the rename;
                    // `git worktree remove` gets its usual chance below.
                    logger.info("lane.delete.rename_aside_skipped", {
                      laneId,
                      error: error instanceof Error ? error.message : String(error),
                    });
                    return null;
                  }
                },
                prune: pruneWorktreesBestEffort,
                isListed: () => isListedGitWorktree(target),
              });
              if (!trashPath) return null;
              residualWorktreeCleanup.deleteRow(target);
              removeLaneTrashInBackground(trashPath, logger);
              void sweepLaneDeletingTrash(path.dirname(target), logger);
              return { detail: `${target} (removing files in the background)` };
            };
            const renamedAside = await renameAsideWorktree();
            if (renamedAside) return renamedAside;
            // A large worktree (node_modules, say) can take minutes to walk, and a
            // timeout mid-remove leaves a half-deleted worktree that blocks
            // future deletes.
            // English messages, so the submodule refusal below matches on any locale.
            setDeleteStoppable(true);
            const removeRes = await runGit(removeArgs, {
              cwd: projectRoot,
              timeoutMs: GIT_TREE_WRITE_TIMEOUT_MS,
              env: GIT_ENGLISH_MESSAGES_ENV,
              signal: deleteGitWrite.signal,
            });
            setDeleteStoppable(false);
            // Stopped: leave the rest of the folder for the next delete
            // rather than falling through to the manual cleanup below.
            if (removeRes.cancelled) throwIfDeleteStopped();
            if (removeRes.exitCode === 0) {
              if (!fs.existsSync(row.worktree_path)) {
                residualWorktreeCleanup.deleteRow(row.worktree_path);
                return { detail: row.worktree_path };
              }
              if (!managedWorktreePath) {
                // Git unregistered the checkout and left the directory. The
                // lane row can go; the dialog asks before anything is removed.
                progress.leftoverWorktree = {
                  path: normAbs(row.worktree_path),
                  canDelete: true,
                  laneName: row.name,
                };
                return { detail: `left on disk: ${normAbs(row.worktree_path)}` };
              }
              return removeResidualDirectory(`${row.worktree_path} (removed residual files)`);
            }
            const original = (removeRes.stderr || removeRes.stdout || "").trim();
            // Git refuses a worktree with initialized submodules unless
            // forced. The git_status step already checked the submodules for
            // changes and unpushed commits, so let Git remove it with one
            // --force instead of deleting the folder by hand.
            if (!force && /containing submodules/i.test(original)) {
              // Chats and terminals were still running after the check; a
              // forced removal would take whatever they wrote since.
              const unsavedWork = await describeUnsavedWorktreeWork(row.worktree_path);
              if (unsavedWork) {
                logger.info("lane.delete.unsaved_work", { laneId, reason: unsavedWork, stage: "submodule_retry" });
                throw new AdeExpectedError(`${unsavedWork} Enable force delete after confirming warnings.`, "user");
              }
              setDeleteStoppable(true);
              const forcedRes = await runGit(
                ["worktree", "remove", "--force", row.worktree_path],
                { cwd: projectRoot, timeoutMs: GIT_TREE_WRITE_TIMEOUT_MS, signal: deleteGitWrite.signal },
              );
              setDeleteStoppable(false);
              if (forcedRes.cancelled) throwIfDeleteStopped();
              if (forcedRes.exitCode === 0 && !fs.existsSync(row.worktree_path)) {
                residualWorktreeCleanup.deleteRow(row.worktree_path);
                return { detail: `${row.worktree_path} (with submodules)` };
              }
            }
            if (!managedWorktreePath) {
              // The folder lost its `.git` pointer file (someone deleted it)
              // while Git still lists it: `git worktree remove` refuses with
              // "validation failed … '.git' does not exist" forever
              // (ADE-DESKTOP-DX). Not a prune: Git's entry still holds the
              // checkout's index, HEAD log and submodule repositories, and the
              // unsaved-work checks above could not read the folder. Repair
              // writes the pointer back, so the next delete checks it like
              // any other lane.
              if (/cannot remove working tree: .*\.git'? does not exist/i.test(original)) {
                const repairRes = await runGit(["worktree", "repair", row.worktree_path], {
                  cwd: projectRoot,
                  timeoutMs: GIT_TREE_WRITE_TIMEOUT_MS,
                  env: GIT_ENGLISH_MESSAGES_ENV,
                });
                if (repairRes.exitCode === 0 && fs.existsSync(path.join(row.worktree_path, ".git"))) {
                  throw new AdeExpectedError(
                    `This lane's folder had lost its link to Git, so ${BRAND.NAME} could not check it for unsaved work. The link is restored; delete the lane again.`,
                    "user",
                  );
                }
                logger.warn("lane.delete.worktree_repair_failed", {
                  laneId,
                  error: (repairRes.stderr || repairRes.stdout || "").trim() || `exit ${repairRes.exitCode}`,
                });
              }
              // Git can give up partway: it unregisters the worktree and
              // deletes `.git`, then fails on a file Windows still holds open
              // (an AV scan, an indexer) somewhere in a huge node_modules.
              // The lane is gone as far as Git knows, so finish deleting it
              // and offer the remaining files the same way as above.
              if (
                fs.existsSync(row.worktree_path)
                && !(await isStillRegisteredWorktree())
                && !(await isExpectedGitWorktreeRoot(row.worktree_path))
              ) {
                logger.warn("lane.delete.git_worktree_remove_partial", { laneId, error: original });
                progress.leftoverWorktree = {
                  path: normAbs(row.worktree_path),
                  canDelete: true,
                  laneName: row.name,
                };
                return { detail: `left on disk: ${normAbs(row.worktree_path)}` };
              }
              // No filesystem escalation for a folder ADE does not own: the
              // git failure is the answer the user gets.
              throw new Error(original || `git worktree remove exited ${removeRes.exitCode}`);
            }
            // Recovery path: a previous failed delete (or this one's first attempt)
            // can leave the worktree dir present without its `.git` pointer file, or
            // the dir gone with stale metadata still registered. Either way: rm the
            // dir if any, then prune git's metadata.
            return removeResidualDirectory(
              `${row.worktree_path} (recovered from stale state)`,
              `git worktree remove failed (${original})`
            );
          }, { signal: deleteGitWrite.signal, message: LANE_DELETE_CANCEL_MESSAGE });
        });
        setDeleteStoppable(false);
      }

      if (deleteBranch && row.branch_ref) {
        await runStep("git_branch_delete", async () => {
          await ensureWorkSaved();
          const branchName = branchNameForDelete(row.branch_ref, remoteName);
          const refCheck = await runGit(["show-ref", "--verify", "--quiet", `refs/heads/${branchName}`], {
            cwd: projectRoot,
            timeoutMs: 8_000,
          });
          if (refCheck.exitCode !== 0) return { detail: "ref not found" };
          await runGitOrThrow(["branch", "-D", branchName], { cwd: projectRoot, timeoutMs: 30_000 });
          return { detail: branchName };
        }, { fatal: requireRemoteBranchDelete });
      }

      const remote = remoteName.trim() || "origin";
      const remoteBranchName = row.branch_ref ? branchNameForDelete(row.branch_ref, remote) : "";
      /**
       * Deletes the branch on the remote. With `expectedSha`, only while the
       * remote still has that commit: a background retry must never delete a
       * branch someone pushed again since.
       */
      const deleteRemoteBranchOnce = async (expectedSha?: string): Promise<{ detail: string }> => {
        const remoteCheck = await runGit(["remote", "get-url", remote], { cwd: projectRoot, timeoutMs: 8_000 });
        if (remoteCheck.exitCode !== 0) {
          throw new AdeExpectedError(`Remote '${remote}' is not configured for this repository`, "user");
        }
        const remoteRefCheck = await runGitWithGithubAuthFallback(["ls-remote", "--heads", remote, `refs/heads/${remoteBranchName}`], {
          cwd: projectRoot,
          timeoutMs: 30_000,
        });
        if (remoteRefCheck.exitCode !== 0) {
          const detail = (remoteRefCheck.stderr || remoteRefCheck.stdout).trim();
          throw new Error(detail || `Unable to check ${remote}/${remoteBranchName}`);
        }
        if (remoteRefCheck.stdout.trim().length === 0) {
          return { detail: `${remote}/${remoteBranchName} not found` };
        }
        const lease = expectedSha ? [`--force-with-lease=refs/heads/${remoteBranchName}:${expectedSha}`] : [];
        await runGitWithGithubAuthFallbackOrThrow(["push", ...lease, remote, "--delete", remoteBranchName], { cwd: projectRoot, timeoutMs: 45_000 });
        return { detail: `${remote}/${remoteBranchName}` };
      };
      const runRemoteBranchStep = (): Promise<void> => runStep("git_remote_branch_delete", async () => {
        await ensureWorkSaved();
        if (!remoteBranchAfterLocal) return deleteRemoteBranchOnce();
        try {
          return await deleteRemoteBranchOnce();
        } catch (error) {
          if (error instanceof AdeExpectedError) throw error;
          const message = error instanceof Error ? error.message : String(error);
          // The commit the remote had when the delete saved the lane's work.
          const expectedSha = savedRemoteBranchTip;
          if (!expectedSha) throw error;
          retryRemoteBranchDeleteInBackground({
            laneId,
            branch: `${remote}/${remoteBranchName}`,
            attempt: () => {
              // A lane made since on the same branch keeps it.
              const reused = db.get<{ id: string }>(
                "select id from lanes where project_id = ? and branch_ref = ? limit 1",
                [projectId, row.branch_ref],
              );
              if (reused) return Promise.resolve({ detail: `kept: lane ${reused.id} uses the branch again` });
              return deleteRemoteBranchOnce(expectedSha);
            },
            logger,
          });
          throw new Error(`${message} ${BRAND.NAME} will try again in the background.`);
        }
      }, { fatal: requireRemoteBranchDelete });

      if (remoteBranchStep && !remoteBranchAfterLocal) await runRemoteBranchStep();

      // The MCP files DAEX wrote into the lane folder went with it; their
      // ownership records and Git exclude rules live outside it, and so do
      // its Cursor terminals' plugin folders.
      if (row.worktree_path) await forgetLaneMcpFiles(row.worktree_path, projectRoot);
      try {
        for (const { id } of db.all<{ id: string }>("select id from terminal_sessions where lane_id = ?", [laneId])) {
          removeCursorMcpPlugin(id);
          // A lane's CLIs are not offered in Recently deleted, so their
          // Copilot guidance has nothing left to resume.
          removeCopilotGuidance(id);
        }
      } catch (error) {
        logger.warn("lane.delete.cursor_plugin_cleanup_failed", { laneId, error: error instanceof Error ? error.message : String(error) });
      }

      await runStep("pack_dir_remove", async () => {
        if (await hasSymlinkInManagedPath(packAdeDir, lanePackDir)) {
          throw new Error(`${BRAND.NAME} will not delete generated lane data through a symbolic link.`);
        }
        try {
          await fs.promises.rm(lanePackDir, { recursive: true, force: true });
          return { detail: lanePackDir };
        } catch (err) {
          // Best-effort cleanup — match the warn pattern used by the other
          // best-effort cleanup steps so a failure
          // here is at least surfaced in the lane's logs and progress UI
          // rather than vanishing silently.
          const message = err instanceof Error ? err.message : String(err);
          logger.warn("lane.delete.pack_dir_remove_failed", { laneId, lanePackDir, error: message });
          return { detail: `warning: ${message}` };
        }
      });

      await runStep("database_cleanup", async () => {
        // Read the proof file paths before the rows go, then unlink only
        // after the transaction commits: a rollback must not leave files
        // deleted out from under rows that survived.
        const laneArtifactFiles = collectLaneArtifactFilePaths(laneId);
        const laneSessionFiles = collectLaneSessionFiles(laneId);
        db.run("begin immediate");
        try {
          cleanupLaneDatabaseRows(laneId, { chatRecordsBeforeStop });
          db.run("commit");
        } catch (error) {
          try {
            db.run("rollback");
          } catch {
            // ignore rollback failures and surface the original cleanup error
          }
          throw error;
        }
        const removedProofFiles = removeLaneArtifactFiles(laneId, laneArtifactFiles);
        // The chats are in Recently deleted by now: their DAEX history is kept
        // for a reopen or a restore; the lane's terminal files go.
        removeLaneSessionFiles(laneId, laneSessionFiles);
        // The lane's Apple device, build cache and recordings go with it.
        // Not awaited: `simctl delete` can take tens of seconds on a large
        // device set and the lane row is already gone, so blocking the delete
        // on it would only make the progress UI look wedged. It deletes an
        // ADE device and only releases an attached one — ADE never deletes a
        // simulator it did not create.
        releaseAppleSideOfLane(laneId, { worktreePath: row.worktree_path || null, removeRecordings: true });
        releaseAndroidSideOfLane(laneId);
        if (!laneArtifactFiles.length || removedProofFiles === 0) return undefined;
        return removedProofFiles === laneArtifactFiles.length
          ? { detail: `${removedProofFiles} proof file(s) removed` }
          : { detail: `${removedProofFiles} of ${laneArtifactFiles.length} proof file(s) removed; see logs` };
      });

      if (remoteBranchStep && remoteBranchAfterLocal) await runRemoteBranchStep();

      invalidateLanePathCaches();
      const leftover = progress.leftoverWorktree ?? null;
      if (leftover) {
        const stored = await rememberLeftoverWorktree(laneId, leftover);
        progress.leftoverWorktree = {
          path: stored.path,
          canDelete: stored.canDelete,
          laneName: stored.laneName,
        };
      }
      finalize(nonFatalFailures.length > 0 ? "completed_with_warnings" : "completed");
      broadcastLifecycleEvent({
        type: "lane-deleted",
        laneId,
        laneName: row.name,
        color: row.color,
      });
      try {
        runtimeOpts?.onDeleted?.();
      } catch (error) {
        logger.warn("lane.delete.on_deleted_failed", { laneId, error: error instanceof Error ? error.message : String(error) });
      }
      laneDeleted = true;
      finishDeleteOperation("succeeded", {
        overallStatus: progress.overallStatus,
        ...(progress.savedWork ? { savedWorkId: progress.savedWork.id, savedUncommitted: progress.savedWork.uncommitted } : {}),
        warnings: nonFatalFailures,
        completedAt: progress.completedAt ?? new Date().toISOString(),
      });
      const totalMs = Date.now() - new Date(progress.startedAt).getTime();
      if (totalMs >= 1_000) {
        logger.info("lane.delete.completed", {
          laneId,
          laneType: row.lane_type,
          deleteBranch,
          deleteRemoteBranch,
          force,
          warnings: nonFatalFailures,
          durationMs: totalMs
        });
      }
      return { leftoverWorktree: progress.leftoverWorktree ?? null, savedWork: progress.savedWork ?? null };
    } catch (error) {
      progress.leftoverWorktree = null;
      const stoppedByUser = error instanceof Error && error.message === LANE_DELETE_CANCEL_MESSAGE;
      // A caller that follows the progress, not the call, reads why here.
      progress.errorMessage = error instanceof Error ? error.message : String(error);
      finalize(stoppedByUser ? "cancelled" : "failed");
      finishDeleteOperation("failed", { error: error instanceof Error ? error.message : String(error) });
      throw error;
    } finally {
      branchesBeingDeleted.delete(laneId);
      // After the chat files moved (or stayed, for a failed or stopped delete).
      try {
        teardownDeps?.agentChatService?.releaseDeletingChats?.(laneId);
      } catch (error) {
        logger.warn("lane.delete.release_deleting_chats_failed", { laneId, error: error instanceof Error ? error.message : String(error) });
      }
      deleteGitWrite.end();
      storageLock.release();
      // A deleted folder keeps refusing workers while it stays gone.
      endCursorWorkspaceRetire?.(laneDeleted ? "deleted" : "kept");
    }
  };

  const laneServiceApi = {
    async ensurePrimaryLane(): Promise<void> {
      await ensurePrimaryLane();
    },

    /**
     * The project's primary checkout, or null before it exists. Reads the live
     * row so a branch switch on Primary is reflected immediately — the
     * default-branch auto-pull keys off `branchRef`, which is the branch the
     * checkout is actually on.
     */
    getPrimaryLane(): { laneId: string; worktreePath: string; branchRef: string } | null {
      const primary = getActivePrimaryLane();
      if (!primary?.id) return null;
      const row = getLaneRow(primary.id);
      if (!row?.worktree_path) return null;
      return {
        laneId: row.id,
        worktreePath: row.worktree_path,
        branchRef: row.branch_ref || primary.branch_ref,
      };
    },

    async list(args: ListLanesArgs = {}): Promise<LaneSummary[]> {
      return await listLanes(args);
    },

    refreshLinearIssueSnapshots,
    refreshLinkedIssueSnapshot,
    hasLinearLinkedLanes,

    async getSummary(laneId: string, options: { includeStatus?: boolean } = {}): Promise<LaneSummary | null> {
      const row = getLaneRow(laneId);
      if (!row) return null;

      const rowsById = getRowsById(true);
      let status: LaneStatus = cloneLaneStatus(DEFAULT_LANE_STATUS);
      let worktreeAvailable: boolean | undefined;

      if (options.includeStatus !== false) {
        const { resolveWorktreeAvailable, resolveStatus } = await createLaneStatusResolver({
          rows: [row],
          rowsById,
          includeStatus: true,
          logContext: "lane_summary",
        });
        try {
          worktreeAvailable = await resolveWorktreeAvailable(row);
          if (worktreeAvailable) {
            status = await resolveStatus(row.id);
          }
        } catch {
          logger.warn("laneService.getSummary.status_failed", { laneId });
          worktreeAvailable = false;
          status = cloneLaneStatus(DEFAULT_LANE_STATUS);
        }

        upsertLaneStateSnapshot({
          laneId: row.id,
          status,
          updatedAt: new Date().toISOString(),
        });
      }

      return toLaneSummary({
        row,
        status,
        worktreeAvailable,
        activeBranchProfile: ensureBranchProfileForRow(row),
        linearIssue: getLaneLinearIssue(row.id),
        linearIssueLinks: getLaneLinearIssueLinks(row.id),
        githubIssueLinks: getLaneGitHubIssueLinks(row.id),
        jiraIssueLinks: getLaneJiraIssueLinks(row.id),
      });
    },

    getStateSnapshot(laneId: string): LaneStateSnapshotSummary | null {
      const row = db.get<LaneStateSnapshotRow>(
        `
          select s.lane_id, s.agent_summary_json, s.updated_at
          from lane_state_snapshots s
          join lanes l on l.id = s.lane_id
          where s.lane_id = ?
            and l.project_id = ?
          limit 1
        `,
        [laneId, projectId],
      );
      if (!row) return null;
      return {
        laneId: row.lane_id,
        agentSummary: parseSummaryRecord(row.agent_summary_json),
        updatedAt: row.updated_at ?? null,
      };
    },

    listStateSnapshots(): LaneStateSnapshotSummary[] {
      return db.all<LaneStateSnapshotRow>(
        `
          select s.lane_id, s.agent_summary_json, s.updated_at
          from lane_state_snapshots s
          join lanes l on l.id = s.lane_id
          where l.project_id = ?
        `,
        [projectId],
      ).map((row) => ({
        laneId: row.lane_id,
        agentSummary: parseSummaryRecord(row.agent_summary_json),
        updatedAt: row.updated_at ?? null,
      }));
    },

    /**
     * The lane list with every lane's status read now.
     *
     * `statusMaxAgeMs` lets a caller that will come back for the re-check
     * (a phone reconnect) be answered at once: lane rows are read fresh and
     * a lane's git status may be up to that old. When any status was served
     * that way the answer says how old (`statusAsOf`) and that an exact
     * re-check is running (`revalidating`); `awaitRevalidation` then returns
     * that re-check's result instead of starting another full one. Without
     * either option the call is exactly what it always was.
     */
    async refreshSnapshots(args: ListLanesArgs & {
      statusMaxAgeMs?: number;
      awaitRevalidation?: boolean;
    } = {}): Promise<{ refreshedCount: number; lanes: LaneSummary[]; statusAsOf?: string; revalidating?: boolean }> {
      const includeArchived = args.includeArchived ?? true;
      const includeStatus = args.includeStatus ?? true;
      const revalidation = laneStatusRevalidation;
      if (
        args.awaitRevalidation
        && includeStatus
        && revalidation
        && revalidation.includeArchived === includeArchived
        && (revalidation.finishedAt === null || Date.now() - revalidation.finishedAt <= LANE_STATUS_REVALIDATION_REUSE_MS)
      ) {
        const lanes = (await revalidation.result).map(cloneLaneSummary);
        return { refreshedCount: lanes.length, lanes };
      }
      const maxAgeMs = includeStatus ? Math.max(0, args.statusMaxAgeMs ?? 0) : 0;
      if (maxAgeMs > 0) {
        const servedRememberedAt: { value: number | null } = { value: null };
        const lanes = await buildLaneList({ includeArchived, includeStatus, statusMaxAgeMs: maxAgeMs, servedRememberedAt });
        if (servedRememberedAt.value === null) return { refreshedCount: lanes.length, lanes };
        startLaneStatusRevalidation(includeArchived);
        return {
          refreshedCount: lanes.length,
          lanes,
          statusAsOf: new Date(servedRememberedAt.value).toISOString(),
          revalidating: true,
        };
      }
      invalidateLaneListCache();
      const summaries = await listLanes({ includeArchived, includeStatus });
      return {
        refreshedCount: summaries.length,
        lanes: summaries,
      };
    },

    invalidateListCache(): void {
      invalidateLaneListCache();
    },

    linkLinearIssues(args: {
      laneId: string;
      issues: LaneLinearIssue[];
      role?: LaneLinearIssueLinkRole;
      source?: LaneLinearIssueLinkSource;
      includeInPr?: boolean;
      closeOnMerge?: boolean;
      evidence?: LaneLinearIssueLink["evidence"];
    }): LaneLinearIssueLink[] {
      const laneId = args.laneId.trim();
      if (!laneId) throw new Error("laneId is required.");
      const row = getLaneRow(laneId);
      if (!row) throw new Error(`Lane not found: ${laneId}`);
      if (row.status === "archived") throw new Error("Lane is archived.");
      const primary = getLaneLinearIssue(laneId);
      const links: LaneLinearIssueLink[] = [];
      const seen = new Set<string>();
      for (const issue of args.issues) {
        const normalized = finalizeLaneLinearIssue(issue, issue.branchName ?? row.branch_ref);
        if (!isLinkableLaneLinearIssue(normalized) || seen.has(normalized.id)) {
          continue;
        }
        seen.add(normalized.id);
        if (primary && (primary.id === normalized.id || primary.identifier === normalized.identifier)) {
          continue;
        }
        links.push(upsertLaneLinearIssueLink({
          laneId,
          issue: normalized,
          role: args.role ?? "worked",
          source: args.source ?? "manual",
          includeInPr: args.includeInPr ?? true,
          closeOnMerge: args.closeOnMerge ?? false,
          evidence: args.evidence ?? null,
        }));
      }
      if (links.length) {
        invalidateLaneListCache();
        if ((args.source ?? "manual") !== "chat_attach") {
          const summary = laneSummaryForLinearNotification(row);
          for (const link of links) {
            notifyLinearIssueLinked(summary, link.issue);
          }
        }
      }
      return links;
    },

    /**
     * Attach one or more Linear issues to a chat or CLI session. Works for
     * standalone sessions with no lane. When the session resolves to a lane,
     * each issue is also mirrored into `lane_linear_issue_links` (source
     * `chat_attach`, evidence.chatSessionId) so lane-level closeout/PR-open
     * linking can fan out from the session. Mirrors `linkLinearIssues`: returns
     * the session-scoped links it created, deduped by issue id, skipping issues
     * that are missing required fields.
     */
    attachLinearIssueToSession(args: {
      chatSessionId: string;
      issues: LaneLinearIssue[];
      role?: LaneLinearIssueLinkRole;
      source?: LaneLinearIssueLinkSource;
      includeInPr?: boolean;
      closeOnMerge?: boolean;
      evidence?: SessionLinearIssueLink["evidence"];
    }): SessionLinearIssueLink[] {
      const chatSessionId = args.chatSessionId.trim();
      if (!chatSessionId) throw new Error("chatSessionId is required.");
      const laneId = resolveSessionLaneId(chatSessionId);
      const laneRow = laneId ? getLaneRow(laneId) : null;
      const branchHint = laneRow?.branch_ref ?? null;
      const role = args.role ?? "worked";
      const source = args.source ?? "chat_attach";
      const includeInPr = args.includeInPr ?? true;
      const closeOnMerge = args.closeOnMerge ?? false;
      const evidence = args.evidence ?? { chatSessionId };
      const links: SessionLinearIssueLink[] = [];
      const mirroredLaneLinks: LaneLinearIssueLink[] = [];
      const seen = new Set<string>();
      let mirrored = false;
      for (const issue of args.issues) {
        const parsed = parseLaneLinearIssueValue(issue);
        if (!parsed) continue;
        const normalized = finalizeLaneLinearIssue(
          parsed,
          parsed.branchName ?? branchHint ?? linearIssueBranchName(parsed),
        );
        if (!isLinkableLaneLinearIssue(normalized) || seen.has(normalized.id)) continue;
        seen.add(normalized.id);
        links.push(upsertSessionLinearIssueLink({
          sessionId: chatSessionId,
          laneId,
          issue: normalized,
          role,
          source,
          includeInPr,
          closeOnMerge,
          evidence,
        }));
        // Mirror into the lane-scoped link table when the session has a lane so
        // the lane's PR/closeout flows treat the issue as worked. Never promote
        // to the lane's `primary` issue here — that is reserved for lane-create.
        if (laneId && laneRow?.status !== "archived") {
          try {
            const primary = getLaneLinearIssue(laneId);
            if (!primary || (primary.id !== normalized.id && primary.identifier !== normalized.identifier)) {
              const laneLink = upsertLaneLinearIssueLink({
                laneId,
                issue: normalized,
                role: role === "primary" ? "worked" : role,
                source: "chat_attach",
                includeInPr,
                closeOnMerge,
                evidence: { chatSessionId },
              });
              mirroredLaneLinks.push(laneLink);
              mirrored = true;
            }
          } catch (error) {
            logger.warn("laneService.session_link_lane_mirror_failed", {
              chatSessionId,
              laneId,
              issueId: normalized.id,
              error: error instanceof Error ? error.message : String(error),
            });
          }
        }
      }
      if (mirrored) {
        invalidateLaneListCache();
        if (laneRow) {
          const summary = laneSummaryForLinearNotification(laneRow);
          for (const link of mirroredLaneLinks) {
            notifyLinearIssueLinked(summary, link.issue);
          }
        }
      }
      for (const link of links) {
        notifyLinearIssueSessionLinked(link);
      }
      return links;
    },

    /**
     * Detach Linear issues from a session. Omit `issueId` to detach every issue
     * attached to the session. When the session resolves to a lane, the
     * mirrored `chat_attach` lane links for the same issues are removed too.
     * Returns true when at least one row was deleted.
     */
    detachLinearIssueFromSession(args: { chatSessionId: string; issueId?: string }): boolean {
      const chatSessionId = args.chatSessionId.trim();
      if (!chatSessionId) throw new Error("chatSessionId is required.");
      const issueId = args.issueId?.trim() || null;
      const before = getSessionLinearIssueLinks(chatSessionId);
      const target = issueId
        ? before.filter((link) => link.issue.id === issueId || link.issue.identifier === issueId)
        : before;
      if (!target.length) return false;
      const laneId = target.find((link) => link.laneId)?.laneId ?? resolveSessionLaneId(chatSessionId);
      db.run("begin");
      try {
        for (const link of target) {
          db.run(
            "delete from session_linear_issues where project_id = ? and id = ?",
            [projectId, link.id],
          );
          if (laneId) {
            db.run(
              `
                delete from lane_linear_issue_links
                where project_id = ?
                  and lane_id = ?
                  and issue_id = ?
                  and source = 'chat_attach'
              `,
              [projectId, laneId, link.issue.id],
            );
          }
        }
        db.run("commit");
      } catch (err) {
        try { db.run("rollback"); } catch { /* keep original detach error */ }
        throw err;
      }
      if (laneId) invalidateLaneListCache();
      return true;
    },

    /** List Linear issues attached to a single chat/CLI session. */
    listLinearIssuesForSession(args: { chatSessionId: string }): SessionLinearIssueLink[] {
      return getSessionLinearIssueLinks(args.chatSessionId);
    },

    /**
     * List every session-scoped Linear issue link across all chat and CLI
     * sessions that belong to a lane. Used on PR-open to fan out session →
     * lane → Linear attachment for issues that were only attached to a session.
     */
    listLinearIssuesForLaneSessions(args: { laneId: string }): SessionLinearIssueLink[] {
      const id = args.laneId.trim();
      if (!id) return [];
      try {
        return db.all<SessionLinearIssueLinkRow>(
          `
            select *
            from session_linear_issues
            where project_id = ?
              and lane_id = ?
            order by
              case role when 'primary' then 0 when 'worked' then 1 when 'referenced' then 2 else 3 end,
              updated_at desc
          `,
          [projectId, id],
        ).map(parseSessionLinearIssueLink).filter((link): link is SessionLinearIssueLink => Boolean(link));
      } catch {
        return [];
      }
    },

    /**
     * Attach GitHub issues to a chat or CLI session. Works without a lane.
     * GitHub links stay session-scoped (no lane-level GitHub table). Default
     * `closeOnMerge` is true so PR bodies get `Closes owner/repo#n`.
     */
    attachGitHubIssueToSession(args: {
      chatSessionId: string;
      issues: LaneGitHubIssue[];
      role?: LaneLinearIssueLinkRole;
      source?: LaneLinearIssueLinkSource;
      includeInPr?: boolean;
      closeOnMerge?: boolean;
      evidence?: SessionGitHubIssueLink["evidence"];
    }): SessionGitHubIssueLink[] {
      const chatSessionId = args.chatSessionId.trim();
      if (!chatSessionId) throw new Error("chatSessionId is required.");
      const laneId = resolveSessionLaneId(chatSessionId);
      const role = args.role ?? "worked";
      const source = args.source ?? "chat_attach";
      const includeInPr = args.includeInPr ?? true;
      const closeOnMerge = args.closeOnMerge ?? true;
      const evidence = args.evidence ?? { chatSessionId };
      const links: SessionGitHubIssueLink[] = [];
      const seen = new Set<string>();
      for (const issue of args.issues) {
        const normalized = parseLaneGitHubIssueValue(issue);
        if (!normalized || seen.has(normalized.id)) continue;
        seen.add(normalized.id);
        links.push(upsertSessionGitHubIssueLink({
          sessionId: chatSessionId,
          laneId,
          issue: normalized,
          role,
          source,
          includeInPr,
          closeOnMerge,
          evidence,
        }));
      }
      // The lane summary carries these links ("Linked in ADE", the PR's closes).
      if (laneId && links.length > 0) invalidateLaneListCache();
      return links;
    },

    detachGitHubIssueFromSession(args: { chatSessionId: string; issueId?: string }): boolean {
      const chatSessionId = args.chatSessionId.trim();
      if (!chatSessionId) throw new Error("chatSessionId is required.");
      const issueId = args.issueId?.trim() || null;
      const before = getSessionGitHubIssueLinks(chatSessionId);
      const target = issueId
        ? before.filter((link) => link.issue.id === issueId || `${link.issue.owner}/${link.issue.repo}#${link.issue.number}` === issueId)
        : before;
      if (!target.length) return false;
      db.run("begin");
      try {
        for (const link of target) {
          db.run(
            "delete from session_github_issues where project_id = ? and id = ?",
            [projectId, link.id],
          );
          // The lane made for this issue carries its own link (`lane:<laneId>`).
          // Taking the issue off the chat also takes it off the lane, or the
          // lane's PR would still close an issue the user detached.
          if (link.laneId && !chatSessionId.startsWith("lane:")) {
            db.run(
              "delete from session_github_issues where project_id = ? and session_id = ? and issue_id = ?",
              [projectId, `lane:${link.laneId}`, link.issue.id],
            );
          }
        }
        db.run("commit");
      } catch (err) {
        try { db.run("rollback"); } catch { /* keep original detach error */ }
        throw err;
      }
      if (target.some((link) => link.laneId)) invalidateLaneListCache();
      return true;
    },

    listGitHubIssuesForSession(args: { chatSessionId: string }): SessionGitHubIssueLink[] {
      return getSessionGitHubIssueLinks(args.chatSessionId);
    },

    listGitHubIssuesForLaneSessions(args: { laneId: string }): SessionGitHubIssueLink[] {
      const id = args.laneId.trim();
      if (!id) return [];
      try {
        return db.all<SessionGitHubIssueLinkRow>(
          `
            select *
            from session_github_issues
            where project_id = ?
              and lane_id = ?
            order by
              case role when 'primary' then 0 when 'worked' then 1 when 'referenced' then 2 else 3 end,
              updated_at desc
          `,
          [projectId, id],
        ).map(parseSessionGitHubIssueLink).filter((link): link is SessionGitHubIssueLink => Boolean(link));
      } catch {
        return [];
      }
    },

    /** Attach Jira issues to a chat or CLI session, and mirror them onto its lane. */
    attachJiraIssueToSession(args: {
      chatSessionId: string;
      issues: LaneJiraIssue[];
      role?: LaneLinearIssueLinkRole;
      source?: LaneLinearIssueLinkSource;
      includeInPr?: boolean;
      closeOnMerge?: boolean;
      evidence?: SessionJiraIssueLink["evidence"];
    }): SessionJiraIssueLink[] {
      const chatSessionId = args.chatSessionId.trim();
      if (!chatSessionId) throw new Error("chatSessionId is required.");
      const laneId = resolveSessionLaneId(chatSessionId);
      const role = args.role ?? "worked";
      const source = args.source ?? "chat_attach";
      const includeInPr = args.includeInPr ?? true;
      const closeOnMerge = args.closeOnMerge ?? false;
      const evidence = args.evidence ?? { chatSessionId };
      const links: SessionJiraIssueLink[] = [];
      const seen = new Set<string>();
      for (const issue of args.issues) {
        const normalized = parseLaneJiraIssueValue(issue);
        if (!normalized || seen.has(normalized.id)) continue;
        seen.add(normalized.id);
        links.push(upsertSessionJiraIssueLink({
          sessionId: chatSessionId,
          laneId,
          issue: normalized,
          role,
          source,
          includeInPr,
          closeOnMerge,
          evidence,
        }));
      }
      if (laneId && links.length > 0) invalidateLaneListCache();
      return links;
    },

    detachJiraIssueFromSession(args: { chatSessionId: string; issueId?: string }): boolean {
      const chatSessionId = args.chatSessionId.trim();
      if (!chatSessionId) throw new Error("chatSessionId is required.");
      const issueId = args.issueId?.trim() || null;
      const before = getSessionJiraIssueLinks(chatSessionId);
      const target = issueId
        ? before.filter((link) => link.issue.id === issueId || link.issue.key === issueId)
        : before;
      if (!target.length) return false;
      db.run("begin");
      try {
        for (const link of target) {
          db.run(
            "delete from session_jira_issues where project_id = ? and id = ?",
            [projectId, link.id],
          );
          if (link.laneId && !chatSessionId.startsWith("lane:")) {
            db.run(
              "delete from session_jira_issues where project_id = ? and session_id = ? and issue_id = ?",
              [projectId, `lane:${link.laneId}`, link.issue.id],
            );
          }
        }
        db.run("commit");
      } catch (err) {
        try { db.run("rollback"); } catch { /* keep original detach error */ }
        throw err;
      }
      if (target.some((link) => link.laneId)) invalidateLaneListCache();
      return true;
    },

    listJiraIssuesForSession(args: { chatSessionId: string }): SessionJiraIssueLink[] {
      return getSessionJiraIssueLinks(args.chatSessionId);
    },

    /** Read a bounded, rotating page of every tracker linked to one session. */
    listLinkedIssueSnapshotReferences(args: {
      chatSessionId: string;
      offset: number;
      limit: number;
    }): { references: IssueRef[]; totalCount: number; scanned: number } {
      const sessionId = args.chatSessionId.trim();
      if (!sessionId) return { references: [], totalCount: 0, scanned: 0 };
      const limit = Math.min(12, Math.max(1, Math.floor(args.limit)));
      const countRow = db.get<{ count: number }>(
        `
          select
            (select count(*) from session_linear_issues where project_id = ? and session_id = ?) +
            (select count(*) from session_github_issues where project_id = ? and session_id = ?) +
            (select count(*) from session_jira_issues where project_id = ? and session_id = ?) as count
        `,
        [projectId, sessionId, projectId, sessionId, projectId, sessionId],
      );
      const totalCount = Math.max(0, Number(countRow?.count) || 0);
      if (!totalCount) return { references: [], totalCount: 0, scanned: 0 };

      const offset = Math.max(0, Math.floor(args.offset)) % totalCount;
      const readPage = (pageLimit: number, pageOffset: number) => db.all<{ provider: string; issue_json: string }>(
        `
          select provider, issue_json
          from (
            select 'linear' as provider, issue_json, role, updated_at, issue_id
            from session_linear_issues where project_id = ? and session_id = ?
            union all
            select 'github' as provider, issue_json, role, updated_at, issue_id
            from session_github_issues where project_id = ? and session_id = ?
            union all
            select 'jira' as provider, issue_json, role, updated_at, issue_id
            from session_jira_issues where project_id = ? and session_id = ?
          ) as linked_issues
          order by case role when 'primary' then 0 when 'worked' then 1 when 'referenced' then 2 else 3 end,
            updated_at desc, provider, issue_id
          limit ? offset ?
        `,
        [projectId, sessionId, projectId, sessionId, projectId, sessionId, pageLimit, pageOffset],
      );
      const rows = readPage(limit, offset);
      if (rows.length < limit && offset > 0) rows.push(...readPage(limit - rows.length, 0));
      const references: IssueRef[] = [];
      for (const row of rows) {
        if (row.provider === "linear") {
          const issue = parseLaneLinearIssueJson(row.issue_json);
          if (issue) references.push({ provider: "linear", identifier: issue.identifier, url: issue.url });
        } else if (row.provider === "github") {
          const issue = parseLaneGitHubIssueJson(row.issue_json);
          if (issue) references.push({ provider: "github", owner: issue.owner, repo: issue.repo, number: issue.number, url: issue.url });
        } else if (row.provider === "jira") {
          const issue = parseLaneJiraIssueJson(row.issue_json);
          if (issue) references.push({ provider: "jira", siteUrl: issue.siteUrl, key: issue.key, url: issue.url });
        }
      }
      return { references, totalCount, scanned: rows.length };
    },

    listJiraIssuesForLaneSessions(args: { laneId: string }): SessionJiraIssueLink[] {
      const id = args.laneId.trim();
      if (!id) return [];
      try {
        return db.all<SessionJiraIssueLinkRow>(
          `
            select *
            from session_jira_issues
            where project_id = ?
              and lane_id = ?
            order by
              case role when 'primary' then 0 when 'worked' then 1 when 'referenced' then 2 else 3 end,
              updated_at desc
          `,
          [projectId, id],
        ).map(parseSessionJiraIssueLink).filter((link): link is SessionJiraIssueLink => Boolean(link));
      } catch {
        return [];
      }
    },

    /**
     * Remove lane-scoped Linear issue links from a lane. Omit `issueId` to
     * remove every non-primary link. NEVER touches the lane's primary issue
     * (stored separately in `lane_linear_issues`); a link row that matches the
     * primary is skipped defensively. Returns true when at least one row was
     * deleted. Counterpart to `linkLinearIssues` for lane-level detach.
     */
    unlinkLinearIssues(args: { laneId: string; issueId?: string }): boolean {
      const laneId = args.laneId.trim();
      if (!laneId) throw new Error("laneId is required.");
      const issueId = args.issueId?.trim() || null;
      const existing = getLaneLinearIssueLinks(laneId);
      const primary = getLaneLinearIssue(laneId);
      const isPrimaryIssue = (link: LaneLinearIssueLink): boolean =>
        Boolean(primary) && (link.issue.id === primary!.id || link.issue.identifier === primary!.identifier);
      const target = existing.filter((link) => {
        if (isPrimaryIssue(link)) return false;
        if (!issueId) return true;
        return link.issue.id === issueId || link.issue.identifier === issueId;
      });
      if (!target.length) return false;
      db.run("begin");
      try {
        for (const link of target) {
          db.run(
            "delete from lane_linear_issue_links where project_id = ? and id = ?",
            [projectId, link.id],
          );
        }
        db.run("commit");
      } catch (err) {
        try { db.run("rollback"); } catch { /* keep original unlink error */ }
        throw err;
      }
      invalidateLaneListCache();
      return true;
    },

    cleanupReservedWorktree,

    async create(
      {
        name,
        description,
        start,
        branchName,
        autoNamedBranch,
        branchVars,
        startPoint,
        linearIssue,
        githubIssue,
        jiraIssue,
        operationId,
        createdBy,
      }: CreateLaneArgs,
      runtimeOptions: LaneCreateRuntimeOptions = {},
    ): Promise<LaneSummary> {
      // Before any git work: a cloud computer that holds a lane refuses at once.
      assertCloudComputerHasRoomForLane();
      const gitWrite = beginLaneGitWrite(operationId, runtimeOptions.signal);
      runtimeOptions = { ...runtimeOptions, signal: gitWrite.signal };
      try {
        const issuesAndCreator = { linearIssue, githubIssue, jiraIssue, createdBy };
        const fromIssue = Boolean(linearIssue || githubIssue || jiraIssue);
        const requestedStartPoint = startPoint?.trim() ?? "";
        if (requestedStartPoint) {
          // An exact commit (History's "create a lane here"): no start resolution.
          const headRes = await runGit(["rev-parse", "--verify", `${requestedStartPoint}^{commit}`], { cwd: projectRoot, timeoutMs: 10_000 });
          const resolvedHead = headRes.exitCode === 0 ? headRes.stdout.trim() : "";
          if (!resolvedHead) throw new Error(`Start point not found for new lane: ${requestedStartPoint}`);
          const lane = await createWorktreeLane({
            name,
            description,
            baseRef: defaultBaseRef,
            startPoint: resolvedHead,
            branchName,
            autoNamedBranch,
            branchVars: normalizeLaneBranchVarValues(branchVars),
            ...issuesAndCreator,
          }, runtimeOptions);
          if (!runtimeOptions.origin) markFeatureFound("lanes");
          if (!runtimeOptions.origin && fromIssue) markFeatureFound("issues");
          return {
            ...lane,
            createdFrom: {
              start: null,
              sourceBranch: "",
              startRef: requestedStartPoint,
              startSha: resolvedHead,
              copiedFiles: 0,
              copiedFromLaneName: null,
              notes: [],
            },
          };
        }

        let effectiveStart = getNewLaneDefaultsForCreate().start;
        const usingSavedStart = start == null;
        if (start != null) {
          const requestedStart = normalizeLaneStart(start);
          if (!requestedStart) throw new Error("Invalid lane start.");
          effectiveStart = requestedStart;
        }
        const rows = getAllLaneRows(false);
        const folders: LaneStartFolder[] = rows
          .filter((row) => row.worktree_path && row.branch_ref)
          .map((row) => ({ name: row.name, branchRef: row.branch_ref, worktreePath: row.worktree_path }));
        const primaryRow = rows.find((row) => row.lane_type === "primary") ?? null;
        const resolveStart = (laneStart: LaneStart) => resolveLaneStart({
          start: laneStart,
          projectRoot,
          defaultBranch: defaultBaseRef,
          primary: primaryRow
            ? { name: primaryRow.name, branchRef: primaryRow.branch_ref, worktreePath: primaryRow.worktree_path }
            : null,
          folders,
          skipFetch: runtimeOptions.skipStartFetch === true,
        });
        let resolved: Awaited<ReturnType<typeof resolveLaneStart>>;
        const fallbackNotes: string[] = [];
        try {
          resolved = await resolveStart(effectiveStart);
        } catch (error) {
          // The project's saved branch was deleted since it was saved: the
          // saved default must not stop every new lane. A branch picked for
          // this lane still fails, so the user can pick another.
          const savedBranch = usingSavedStart && effectiveStart.from === "branch" ? plainLaneStartBranch(effectiveStart.branch) : "";
          if (!savedBranch || !(error instanceof AdeExpectedError)) throw error;
          const branchStillThere = (await listBranchNames()).some((existing) => existing === savedBranch);
          if (branchStillThere) throw error;
          effectiveStart = { from: "default", on: effectiveStart.on };
          resolved = await resolveStart(effectiveStart);
          fallbackNotes.push(
            `The saved start branch ${savedBranch} no longer exists, so the lane started from ${resolved.sourceBranch}. Pick another in Settings › Lanes › New lanes.`,
          );
        }

        const lane = await createWorktreeLane({
          name,
          description,
          baseRef: defaultBaseRef,
          startPoint: resolved.startSha,
          branchName,
          autoNamedBranch,
          branchVars: normalizeLaneBranchVarValues(branchVars),
          ...issuesAndCreator,
        }, runtimeOptions);

        const notes = [...fallbackNotes, ...resolved.notes];
        let copiedFiles = 0;
        if (resolved.copyFrom && lane.worktreePath) {
          try {
            // Copy only from a folder that really is that worktree's root; a
            // stale path could point into another repository.
            await assertExpectedGitWorktreeRoot(resolved.copyFrom.worktreePath);
            copiedFiles = await copyUncommittedChanges({ fromPath: resolved.copyFrom.worktreePath, toPath: lane.worktreePath });
            if (copiedFiles === 0) notes.push(`${resolved.copyFrom.name} had no uncommitted changes to copy.`);
          } catch (error) {
            // The lane is real and usable; only the copy failed. Say so rather
            // than throwing away a worktree the user can still work in.
            notes.push(error instanceof Error ? error.message : String(error));
            logger.warn("lanes.create.copy_uncommitted_failed", {
              laneId: lane.id,
              from: resolved.copyFrom.worktreePath,
              error: error instanceof Error ? error.message : String(error),
            });
          }
        }
        if (!runtimeOptions.origin) markFeatureFound("lanes");
        if (!runtimeOptions.origin && fromIssue) markFeatureFound("issues");
        return {
          ...lane,
          createdFrom: {
            start: effectiveStart,
            sourceBranch: resolved.sourceBranch,
            startRef: resolved.startRef,
            startSha: resolved.startSha,
            copiedFiles,
            copiedFromLaneName: copiedFiles > 0 ? resolved.copyFrom?.name ?? null : null,
            notes,
          },
        };
      } finally {
        gitWrite.end();
      }
    },

    async importBranch(
      args: {
        branchRef: string;
        name?: string;
        description?: string;
        baseBranch?: string;
        /**
         * Push the branch to origin when it tracks nothing. Default true. A
         * cross-machine move carrying unpushed commits passes false: arriving
         * on another machine must not publish work the person never pushed.
         */
        publishUpstream?: boolean;
        /** Lets `cancelGitWrite` stop the checkout. */
        operationId?: string;
        /**
         * The branch holds another person's work (a lane share move): the
         * checkout runs with hooks pointed at an empty folder, so no hook
         * the arriving tree carries (a relative `core.hooksPath` such as
         * `.husky/_`) runs, and no submodule is checked out.
         */
        disableGitHooks?: boolean;
        /** Who is making the lane; omitted is unknown. */
        createdBy?: LaneCreator | null;
      },
      runtimeOptions: Pick<LaneCreateRuntimeOptions, "laneId" | "origin"> = {},
    ): Promise<LaneSummary> {
      const rawRef = (args.branchRef ?? "").trim();
      if (!rawRef) throw new Error("branchRef is required");
      if (rawRef.includes("\0")) throw new Error("Invalid branchRef");
      // Before any git work. A restore counts too: it brings its lane back
      // only when the computer holds no other lane (`cloudComputerOwnLanes`
      // skips the restored lane's own row).
      assertCloudComputerHasRoomForLane();

      let branchRef = rawRef;
      let remoteRefToTrack: string | null = null;
      let branchCreated = false;
      let worktreeAdded = false;
      let laneInserted = false;
      let localExists = await runGit(["show-ref", "--verify", "--quiet", `refs/heads/${rawRef}`], {
        cwd: projectRoot, timeoutMs: 8_000
      }).then((r) => r.exitCode === 0);

      if (!localExists) {
        const resolved = await resolveImportBranchTarget({ projectRoot, rawRef });
        branchRef = resolved.localBranchName;
        localExists = await runGit(["show-ref", "--verify", "--quiet", `refs/heads/${resolved.localBranchName}`], {
          cwd: projectRoot,
          timeoutMs: 8_000,
        }).then((r) => r.exitCode === 0);
        remoteRefToTrack = localExists ? null : resolved.remoteRef;
      }

      try {
        await recoverManagedWorktreeRows();
      } catch (err) {
        logger.warn("laneService.importBranch.recoverManagedWorktreeRows_failed", { error: err instanceof Error ? err.message : String(err) });
      }

      // Prevent duplicates.
      const existing = db.get<{ id: string }>(
        "select id from lanes where project_id = ? and branch_ref = ? limit 1",
        [projectId, branchRef]
      );
      // Both refusals name what the person does next (open that lane, or
      // remove the other worktree): answers, not defects.
      if (existing?.id) {
        throw new AdeExpectedError(`Lane already exists for branch '${branchRef}'`, "user");
      }

      try {
        const checkedOutWorktree = await findGitWorktreeForBranch(branchRef);
        if (checkedOutWorktree && canonicalPath(checkedOutWorktree.path) !== canonicalProjectRoot) {
          throw new AdeExpectedError(
            `Branch '${branchRef}' is already checked out at '${checkedOutWorktree.path}'. That worktree becomes a lane on its own; remove or prune it before importing this branch again.`,
            "user",
          );
        }
      } catch (err) {
        if (err instanceof Error && err.message.includes("already checked out at")) throw err;
        logger.warn("laneService.importBranch.worktree_ownership_check_failed", { branchRef, error: err instanceof Error ? err.message : String(err) });
      }

      const laneId = runtimeOptions.laneId?.trim() || randomUUID();
      const now = new Date().toISOString();
      const displayName = (args.name ?? "").trim() || branchRef;
      const worktreePath = path.join(worktreesDir, laneWorktreeFolderName(displayName, laneId));

      // Same create/recover race as createWorktreeLane: keep recovery away
      // from this path/branch until the lane row exists.
      const releasePendingWorktreeCreation = trackPendingWorktreeCreation(worktreePath, branchRef);
      try {
        if (remoteRefToTrack) {
          await runGitOrThrow(["branch", "--track", branchRef, remoteRefToTrack], { cwd: projectRoot, timeoutMs: 15_000 });
          branchCreated = true;
        }

        // Attaching an existing branch: do NOT create a new branch, just add a worktree checkout.
        const noHooksDir = args.disableGitHooks ? fs.mkdtempSync(path.join(os.tmpdir(), "ade-no-hooks-")) : null;
        const noHooksArgs = noHooksDir
          ? ["-c", `core.hooksPath=${noHooksDir}`, "-c", "submodule.recurse=false"]
          : [];
        const gitWrite = beginLaneGitWrite(args.operationId);
        let gitStarted = false;
        try {
          // Cancelled while queued: git never ran, so there is no folder to clear.
          await runGitWorktreeMutation(() => {
            // Also checked here: a call nested in another mutation skips the queue.
            if (gitWrite.signal.aborted) throw new AdeExpectedError(LANE_CREATE_CANCEL_MESSAGE, "user");
            gitStarted = true;
            return runGitOrThrow([...noHooksArgs, "worktree", "add", worktreePath, branchRef], {
              cwd: projectRoot,
              ...TREE_WRITE_GIT_LIMITS,
              signal: gitWrite.signal,
              cancelMessage: LANE_CREATE_CANCEL_MESSAGE,
            });
          }, { signal: gitWrite.signal, message: LANE_CREATE_CANCEL_MESSAGE });
        } catch (addError) {
          // A stopped `worktree add` leaves a half-written folder at this
          // lane's fresh path. The branch is not this call's (the catch below
          // deletes it only when this call created it), so keep it.
          if (gitStarted && (gitWrite.signal.aborted || addError instanceof GitTimeoutError)) {
            const cleanupErrors = await removeUnownedWorktreeAndBranch({ worktreePath, branchRef: null });
            if (cleanupErrors.length > 0) {
              logger.warn("laneService.importBranch.stopped_add_cleanup_failed", { worktreePath, cleanupErrors });
            }
          }
          throw addError;
        } finally {
          gitWrite.end();
          if (noHooksDir) fs.rmSync(noHooksDir, { recursive: true, force: true });
        }
        worktreeAdded = true;
        refreshNewWorktreeIndexSoon(worktreePath);

        // The import uses the given branch as-is and never rebases.
        const baseRef = args.baseBranch?.trim() || defaultBaseRef;
        const laneColor = allocateLaneColorForProject(laneId);

        db.run("begin immediate");
        let cloudLaneClaimed = false;
        try {
          // Again under the write lock, for an import that raced this one.
          cloudLaneClaimed = claimCloudLaneForInsert(laneId, { worktreePath, branchRef });
          db.run(
            `
              insert into lanes(
                id, project_id, name, description, lane_type, base_ref, branch_ref, worktree_path,
                attached_root_path, is_edit_protected, color, icon, tags_json, status, created_at, archived_at,
                created_by_json
              )
              values(?, ?, ?, ?, 'worktree', ?, ?, ?, null, 0, ?, null, null, 'active', ?, null, ?)
            `,
            [
              laneId,
              projectId,
              displayName,
              args.description ?? null,
              baseRef,
              branchRef,
              worktreePath,
              laneColor,
              now,
              laneCreatorJson(args.createdBy),
            ]
          );

          const racedAdoptionRows = db.all<{ id: string }>(
            `
              select id from lanes
              where project_id = ?
                and id != ?
                and lane_type = 'worktree'
                and status != 'archived'
                and is_edit_protected = 0
                and (worktree_path = ? or branch_ref = ?)
            `,
            [projectId, laneId, worktreePath, branchRef]
          );
          for (const raced of racedAdoptionRows) {
            logger.info("laneService.import_absorbed_raced_adoption_row", { laneId, racedLaneId: raced.id });
            mergeDuplicateLaneInto(laneId, raced.id);
          }

          db.run("commit");
          laneInserted = true;
          if (racedAdoptionRows.length) announceLaneSetChanged([...racedAdoptionRows.map((row) => row.id), laneId]);
          // The row counts now; the claim only covered the insert.
          releaseCloudLaneClaim(cloudLaneClaimed, laneId);
        } catch (txError) {
          try {
            db.run("rollback");
          } catch {
            // surface the original error below
          }
          releaseCloudLaneClaim(cloudLaneClaimed, laneId);
          throw txError;
        }
        invalidateLanePathCaches();

        // Best-effort push to establish upstream if not already tracking a remote
        if (args.publishUpstream !== false) {
          try {
            const upstreamCheck = await runGit(["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{upstream}"], { cwd: worktreePath, timeoutMs: 5_000 });
            if (upstreamCheck.exitCode !== 0) {
              await runGitWithGithubAuthFallback(["push", "-u", "origin", branchRef], {
                cwd: worktreePath,
                timeoutMs: 60_000,
              });
            }
          } catch {
            // Non-fatal: lane works locally even without remote tracking
          }
        }

        const row = getLaneRow(laneId);
        if (!row) throw new Error(`Failed to import lane: ${laneId}`);
        const status = await computeServiceLaneStatus(worktreePath, baseRef, branchRef);

        if (onHeadChanged) {
          try {
            const postHeadSha = await getHeadSha(worktreePath);
            onHeadChanged({
              laneId,
              reason: "import_branch",
              preHeadSha: null,
              postHeadSha
            });
          } catch {
            // ignore
          }
        }

        const summary = toLaneSummary({
          row,
          status,
          activeBranchProfile: ensureBranchProfileForRow(row)
        });
        broadcastLifecycleEvent({
          type: "lane-created",
          laneId: summary.id,
          laneName: summary.name,
          color: summary.color,
          lane: summary,
          ...(runtimeOptions.origin ? { origin: runtimeOptions.origin } : {}),
        });
        return summary;
      } catch (error) {
        if (laneInserted) {
          const persistedRow = getLaneRow(laneId);
          if (!persistedRow) throw error;
          let status: Awaited<ReturnType<typeof computeLaneStatus>> | null = null;
          try {
            status = await computeServiceLaneStatus(worktreePath, persistedRow.base_ref, branchRef);
          } catch {
            status = null;
          }
          return toLaneSummary({
            row: persistedRow,
            status: status ?? cloneLaneStatus(DEFAULT_LANE_STATUS),
          });
        }

        const cleanupErrors: string[] = [];
        if (worktreeAdded) {
          try {
            await runGitWorktreeMutation(() =>
              runGitOrThrow(["worktree", "remove", "--force", worktreePath], {
                cwd: projectRoot,
                timeoutMs: 60_000,
              })
            );
          } catch (cleanupError) {
            try {
              await removeWorktreeDirectoryWithRecovery(worktreePath);
              // Directory removed but git metadata may be orphaned; prune to clean up
              try {
                await runGitWorktreeMutation(() =>
                  runGitOrThrow(["worktree", "prune"], {
                    cwd: projectRoot,
                    timeoutMs: 60_000,
                  })
                );
              } catch (pruneError) {
                cleanupErrors.push(`worktree prune failed: ${pruneError instanceof Error ? pruneError.message : String(pruneError)}`);
              }
            } catch {
              cleanupErrors.push(`remove worktree failed: ${cleanupError instanceof Error ? cleanupError.message : String(cleanupError)}`);
            }
          }
        }
        if (branchCreated) {
          try {
            await runGitOrThrow(["branch", "-D", branchRef], {
              cwd: projectRoot,
              timeoutMs: 15_000,
            });
          } catch (cleanupError) {
            cleanupErrors.push(`delete branch failed: ${cleanupError instanceof Error ? cleanupError.message : String(cleanupError)}`);
          }
        }

        if (cleanupErrors.length > 0) {
          throw new Error(`${error instanceof Error ? error.message : String(error)} Cleanup failed: ${cleanupErrors.join(" ")}`);
        }
        throw error;
      } finally {
        releasePendingWorktreeCreation();
      }
    },

    listBranchProfiles(laneId: string): LaneBranchProfile[] {
      const row = getLaneRow(laneId);
      if (!row) throw new Error(`Lane not found: ${laneId}`);
      ensureBranchProfileForRow(row);
      return db.all<LaneBranchProfileRow>(
        `
          select *
          from lane_branch_profiles
          where project_id = ?
            and lane_id = ?
          order by coalesce(last_checked_out_at, updated_at) desc, branch_ref asc
        `,
        [projectId, laneId],
      ).map(toLaneBranchProfile);
    },

    /**
     * Every branch each active lane has used, from its branch profiles: the
     * recorded branch plus any the worktree moved to (see
     * `observeLaneBranchHistory`). One query for the whole project, so PR
     * matching can ask "which lane worked on this branch" without a git call.
     */
    listBranchHistory(): Array<{ laneId: string; branchRef: string }> {
      return db.all<{ lane_id: string; branch_ref: string }>(
        `
          select p.lane_id, p.branch_ref
          from lane_branch_profiles p
          join lanes l on l.id = p.lane_id and l.project_id = p.project_id
          where p.project_id = ?
            and l.status != 'archived'
            and l.archived_at is null
        `,
        [projectId],
      ).map((row) => ({ laneId: row.lane_id, branchRef: row.branch_ref }));
    },

    /**
     * Lightweight branch ownership lookup that avoids the full `list()` work
     * (status resolution, queue rebase overrides, primary-lane bootstrap).
     * Returns a map of branch ref → owning lane info for active, non-primary
     * lanes other than `excludeLaneId`. Used by the branch picker to flag
     * branches that another lane already owns.
     */
    listBranchOwners(args: { excludeLaneId?: string } = {}): Array<{ id: string; name: string; branchRef: string }> {
      const exclude = args.excludeLaneId?.trim() ?? "";
      const rows = db.all<{ id: string; name: string; branch_ref: string }>(
        `
          select id, name, branch_ref
          from lanes
          where project_id = ?
            and status != 'archived'
            and lane_type != 'primary'
            and branch_ref is not null
            and branch_ref != ''
        `,
        [projectId],
      );
      return rows
        .filter((row) => row.id !== exclude)
        .map((row) => ({ id: row.id, name: row.name, branchRef: row.branch_ref }));
    },

    async previewBranchSwitch(args: LaneBranchSwitchArgs): Promise<LaneBranchSwitchPreview> {
      return await previewBranchSwitch(args);
    },

    async switchBranch(args: LaneBranchSwitchArgs): Promise<LaneBranchSwitchResult> {
      const gitWrite = beginLaneGitWrite(args.operationId);
      // Stopped before git ran: nothing in the folder changed.
      const throwIfSwitchStopped = (): void => {
        if (gitWrite.signal.aborted) throw new AdeExpectedError("The branch switch was cancelled.", "user");
      };
      try {
        const laneId = args.laneId.trim();
        if (!laneId) throw new Error("laneId is required.");
        const row = getLaneRow(laneId);
        if (!row) throw new Error(`Lane not found: ${laneId}`);
        if (row.status === "archived") throw new Error("Lane is archived.");

        const mode = args.mode ?? "existing";
        const rawBranchName = args.branchName.trim();
        if (!rawBranchName) throw new Error("Branch name is required.");

        const preview = await previewBranchSwitch(args);
        if (preview.dirty) {
          throw new AdeExpectedError("This lane has uncommitted changes. Commit or stash them before switching branches.", "user");
        }
        if (preview.duplicateLaneId) {
          throw new Error(`Branch '${preview.targetBranchRef}' is already active in lane '${preview.duplicateLaneName ?? preview.duplicateLaneId}'.`);
        }
        if (preview.activeWork.length > 0 && !args.acknowledgeActiveWork) {
          throw new Error("This lane has active sessions. Confirm the branch switch to continue.");
        }

        const previousBranchRef = row.branch_ref;
        upsertBranchProfileForRow(row);

        let targetBranchRef = preview.targetBranchRef;
        let targetProfileRow = getBranchProfileRow(row.id, targetBranchRef);
        const now = new Date().toISOString();
        let pendingProfileUpsert: {
          branchRef: string;
          baseRef: string;
          sourceBranchRef: string | null;
          lastCheckedOutAt: string;
        } | null = null;

        if (mode === "create") {
          const baseRef = args.baseRef?.trim();
          if (!baseRef) {
            throw new Error("Base branch is required when creating a branch inside a lane.");
          }
          const baseRefRes = await runGit(["rev-parse", "--verify", baseRef], {
            cwd: row.worktree_path,
            timeoutMs: 10_000,
          });
          if (baseRefRes.exitCode !== 0 || !baseRefRes.stdout.trim()) {
            throw new Error(`Base branch '${baseRef}' was not found.`);
          }
          const branchExists = await runGit(["show-ref", "--verify", "--quiet", `refs/heads/${targetBranchRef}`], {
            cwd: row.worktree_path,
            timeoutMs: 8_000,
          }).then((res) => res.exitCode === 0);
          if (branchExists) {
            throw new Error(`Branch '${targetBranchRef}' already exists. Switch to it instead of creating it.`);
          }
          const startPoint = args.startPoint?.trim() || row.branch_ref;
          const startPointRes = await runGit(["rev-parse", "--verify", startPoint], {
            cwd: row.worktree_path,
            timeoutMs: 10_000,
          });
          if (startPointRes.exitCode !== 0 || !startPointRes.stdout.trim()) {
            throw new Error(`Start point '${startPoint}' was not found.`);
          }
          throwIfSwitchStopped();
          await runGitOrThrow(["checkout", "--progress", "-b", targetBranchRef, startPoint], {
            cwd: row.worktree_path,
            ...TREE_WRITE_GIT_LIMITS,
            timeoutMessage: CHECKOUT_TIMEOUT_MESSAGE,
            signal: gitWrite.signal,
            cancelMessage: CHECKOUT_CANCEL_MESSAGE,
          });
          gitWrite.setStoppable(false);
          targetProfileRow = null;
          pendingProfileUpsert = {
            branchRef: targetBranchRef,
            baseRef,
            sourceBranchRef: startPoint,
            lastCheckedOutAt: now,
          };
        } else {
          const localExists = await runGit(["show-ref", "--verify", "--quiet", `refs/heads/${rawBranchName}`], {
            cwd: row.worktree_path,
            timeoutMs: 8_000,
          }).then((res) => res.exitCode === 0);
          let remoteRef: string | null = null;
          if (!localExists) {
            const remoteExists = await runGit(["show-ref", "--verify", "--quiet", `refs/remotes/${rawBranchName}`], {
              cwd: row.worktree_path,
              timeoutMs: 8_000,
            }).then((res) => res.exitCode === 0);
            if (remoteExists) {
              remoteRef = rawBranchName;
              targetBranchRef = localBranchNameFromRemoteRef(rawBranchName);
            } else {
              const resolved = await resolveImportBranchTarget({ projectRoot, rawRef: rawBranchName });
              remoteRef = resolved.remoteRef;
              targetBranchRef = resolved.localBranchName;
            }
          }

          throwIfSwitchStopped();
          const checkoutCmd = remoteRef
            ? ["checkout", "--progress", "--track", "--ignore-other-worktrees", remoteRef]
            : ["checkout", "--progress", "--ignore-other-worktrees", targetBranchRef];
          await runGitOrThrow(checkoutCmd, {
            cwd: row.worktree_path,
            ...TREE_WRITE_GIT_LIMITS,
            timeoutMessage: CHECKOUT_TIMEOUT_MESSAGE,
            signal: gitWrite.signal,
            cancelMessage: CHECKOUT_CANCEL_MESSAGE,
          });
          gitWrite.setStoppable(false);

          const existingProfile = targetProfileRow ? toLaneBranchProfile(targetProfileRow) : null;
          pendingProfileUpsert = {
            branchRef: targetBranchRef,
            baseRef: args.baseRef?.trim() || existingProfile?.baseRef || defaultBaseRef,
            sourceBranchRef: existingProfile?.sourceBranchRef ?? null,
            lastCheckedOutAt: now,
          };
        }

        // Wrap the profile upsert + lanes update in a single transaction so a
        // partial failure can't leave the lane row referencing the new branch
        // while the profile still points at the old one.
        db.run("begin");
        try {
          if (pendingProfileUpsert) {
            upsertBranchProfileForRow(row, pendingProfileUpsert);
          }
          const targetProfile = getBranchProfileRow(row.id, targetBranchRef);
          const baseRef = targetProfile?.base_ref ?? args.baseRef?.trim() ?? defaultBaseRef;
          db.run(
            `
              update lanes
              set branch_ref = ?,
                  base_ref = ?
              where id = ?
                and project_id = ?
            `,
            [targetBranchRef, baseRef, row.id, projectId],
          );
          db.run("commit");
        } catch (err) {
          try { db.run("rollback"); } catch { /* swallow rollback failures */ }
          if (previousBranchRef && previousBranchRef !== targetBranchRef) {
            try {
              await runGitOrThrow(["checkout", "--progress", "--ignore-other-worktrees", previousBranchRef], {
                cwd: row.worktree_path,
                ...TREE_WRITE_GIT_LIMITS,
                timeoutMessage: CHECKOUT_TIMEOUT_MESSAGE,
              });
            } catch (rollbackErr) {
              logger.warn("laneService.switchBranch_git_rollback_failed", {
                laneId: row.id,
                previousBranchRef,
                targetBranchRef,
                error: rollbackErr instanceof Error ? rollbackErr.message : String(rollbackErr),
              });
            }
          }
          throw err;
        }
        invalidateLaneListCache();

        const refreshed = (await listLanes({ includeArchived: false, includeStatus: true })).find((lane) => lane.id === row.id);
        if (!refreshed) throw new Error(`Lane not found after branch switch: ${row.id}`);
        return {
          lane: refreshed,
          previousBranchRef,
          activeWork: preview.activeWork,
        };
      } finally {
        gitWrite.end();
      }
    },

    /**
     * On-demand branch-drift read for a single lane.
     *
     * The lane list already carries `branchDrift` (computed from the status
     * refresh); this exists for callers that need a fresh answer right before
     * acting — e.g. immediately ahead of a PR operation or a new chat turn.
     */
    async getBranchDrift(args: { laneId: string }): Promise<LaneBranchDrift | null> {
      const laneId = args.laneId.trim();
      if (!laneId) return null;
      const row = getLaneRow(laneId);
      if (!row || row.status === "archived") return null;
      if (!(await isExpectedGitWorktreeRoot(row.worktree_path))) return null;
      const headRes = await runGit(["symbolic-ref", "--quiet", "HEAD"], {
        cwd: row.worktree_path,
        timeoutMs: 5_000,
      }).catch(() => null);
      const headBranchRef = headRes?.exitCode === 0 ? branchNameFromHeadRef(headRes.stdout) : null;
      const drift = detectLaneBranchDrift({ expectedBranchRef: row.branch_ref, headBranchRef });
      if (!drift) return null;
      // Callers act on this answer (the composer chip re-reads it just before a
      // turn), so it must carry the same renamed/missing distinction the lane
      // list does — otherwise the chip falls back to offering switch-back for a
      // branch that no longer exists.
      return classifyDetectedLaneBranchDrift(row.worktree_path, drift);
    },

    /**
     * Resolve branch drift. This is the single entry point the ADE action
     * registry / IPC layer should call for both affordances.
     *
     * - `switch-back` restores the worktree to the recorded `branch_ref`. It
     *   delegates to `switchBranch`, which refuses (throwing, changing nothing)
     *   when the worktree is dirty, and rolls the checkout back if the DB write
     *   fails. It refuses up front when that branch was renamed or deleted,
     *   naming the new branch instead of reporting a missing pathspec.
     * - `keep-head` re-points `branch_ref` (and the branch profile) at the
     *   live HEAD in one transaction. It never renames the lane.
     *
     * `internal` is unreachable from IPC, remote commands, and actions, which
     * all pass one argument: only `adoptAgentBranchSwitch` marks an adoption
     * as the agent's.
     */
    async resolveBranchDrift(
      args: ResolveLaneBranchDriftArgs,
      internal: { adoptedByAgent?: boolean } = {},
    ): Promise<ResolveLaneBranchDriftResult> {
      const laneId = args.laneId.trim();
      if (!laneId) throw new Error("laneId is required.");
      const row = getLaneRow(laneId);
      if (!row) throw new Error(`Lane not found: ${laneId}`);
      if (row.status === "archived") throw new Error("Lane is archived.");
      if (!(await isExpectedGitWorktreeRoot(row.worktree_path))) {
        throw new Error("This lane's worktree is unavailable.");
      }

      const headRes = await runGit(["symbolic-ref", "--quiet", "HEAD"], {
        cwd: row.worktree_path,
        timeoutMs: 5_000,
      });
      const liveHeadBranchRef = headRes.exitCode === 0 ? branchNameFromHeadRef(headRes.stdout) : "";
      const detectedDrift = detectLaneBranchDrift({
        expectedBranchRef: row.branch_ref,
        headBranchRef: liveHeadBranchRef,
      });
      if (!detectedDrift) {
        throw new Error("This lane is already on its recorded branch.");
      }
      const drift = await classifyDetectedLaneBranchDrift(row.worktree_path, detectedDrift);
      const expectedHeadBranchRef = args.expectedHeadBranchRef?.trim();
      if (expectedHeadBranchRef && normalizeBranchKey(expectedHeadBranchRef) !== drift.headBranchRef) {
        throw new Error(
          `This lane is now on '${drift.headBranchRef}', not '${expectedHeadBranchRef}'. Refresh and try again.`,
        );
      }

      if (args.resolution === "switch-back") {
        // Switching back needs the recorded branch to still exist. A rename is
        // not a failure the user can retry away, so say what actually happened
        // instead of letting git report a missing pathspec.
        if (drift.kind === "renamed") {
          throw new Error(
            `Branch '${drift.expectedBranchRef}' was renamed to '${drift.headBranchRef}'. Update this lane to the new name instead of switching back.`,
          );
        }
        if (drift.kind === "missing") {
          throw new Error(
            `Branch '${drift.expectedBranchRef}' no longer exists, so there is nothing to switch back to. Update this lane to '${drift.headBranchRef}' instead.`,
          );
        }
        const result = await laneServiceApi.switchBranch({
          laneId: row.id,
          branchName: drift.expectedBranchRef,
          mode: "existing",
          // Never default this on: switchBranch's active-work guard is the only
          // thing stopping a force checkout of a worktree that agents are still
          // running against. A caller that really wants to proceed must say so.
          acknowledgeActiveWork: args.acknowledgeActiveWork === true,
        });
        return {
          lane: result.lane,
          resolution: "switch-back",
          previousBranchRef: drift.headBranchRef,
          branchRef: result.lane.branchRef,
          previousLaneName: null,
          laneName: result.lane.name,
        };
      }

      const targetBranchRef = drift.headBranchRef;
      const duplicate = findActiveBranchOwner(targetBranchRef, row.id);
      if (duplicate) {
        throw new Error(`Branch '${targetBranchRef}' is already active in lane '${duplicate.name}'.`);
      }

      db.run("begin");
      try {
        const existingProfile = getBranchProfileRow(row.id, targetBranchRef);
        upsertBranchProfileForRow(row, {
          branchRef: targetBranchRef,
          baseRef: existingProfile?.base_ref || row.base_ref || defaultBaseRef,
          sourceBranchRef: existingProfile?.source_branch_ref ?? drift.expectedBranchRef,
          lastCheckedOutAt: new Date().toISOString(),
        });
        const profile = getBranchProfileRow(row.id, targetBranchRef);
        db.run(
          `
            update lanes
            set branch_ref = ?,
                base_ref = ?
            where id = ?
              and project_id = ?
          `,
          [
            targetBranchRef,
            profile?.base_ref ?? row.base_ref ?? defaultBaseRef,
            row.id,
            projectId,
          ],
        );
        db.run("commit");
      } catch (err) {
        try { db.run("rollback"); } catch { /* swallow rollback failures */ }
        throw err;
      }
      invalidateLaneListCache();
      // The lane keeps its name: a name says what the work is about, and the
      // agent renames the lane itself when that changes.
      broadcastLifecycleEvent({
        type: "lane-branch-updated",
        laneId: row.id,
        laneName: row.name,
        color: row.color,
        previousBranchRef: drift.expectedBranchRef,
        branchRef: targetBranchRef,
        ...(internal.adoptedByAgent ? { adoptedByAgent: true } : {}),
      });

      const refreshed = (await listLanes({ includeArchived: false, includeStatus: true }))
        .find((lane) => lane.id === row.id);
      if (!refreshed) throw new Error(`Lane not found after drift resolution: ${row.id}`);
      return {
        lane: refreshed,
        resolution: "keep-head",
        previousBranchRef: drift.expectedBranchRef,
        branchRef: targetBranchRef,
        previousLaneName: null,
        laneName: refreshed.name,
      };
    },

    /**
     * Adopt the branch an agent switched this lane to during one of its turns,
     * without asking. `branchAtTurnStart` is the lane's recorded branch when
     * the turn began; it guards against adopting a switch someone else made
     * before the turn. Refuses, so the drift chip asks instead, when the lane
     * is the primary checkout, or when the old branch has commits that are on
     * neither the new branch nor any remote: adopting would drop that local
     * work out of the lane's view unseen. Pushed work (a merged or open PR)
     * stays reachable, and the chat keeps that PR linked.
     */
    async adoptAgentBranchSwitch(args: {
      laneId: string;
      branchAtTurnStart: string;
    }): Promise<AdoptAgentBranchSwitchResult> {
      const row = getLaneRow(args.laneId.trim());
      if (!row || row.status === "archived") return { adopted: false, reason: "unavailable" };
      if (row.lane_type === "primary") return { adopted: false, reason: "primary_lane" };
      const drift = await laneServiceApi.getBranchDrift({ laneId: row.id });
      if (!drift) return { adopted: false, reason: "no_drift" };
      if (normalizeBranchKey(args.branchAtTurnStart) !== drift.expectedBranchRef) {
        return { adopted: false, reason: "branch_moved_before_turn" };
      }
      if (findActiveBranchOwner(drift.headBranchRef, row.id)) {
        return { adopted: false, reason: "branch_owned_by_other_lane" };
      }
      const oldRef = `refs/heads/${drift.expectedBranchRef}`;
      const oldExists = await runGit(["show-ref", "--verify", "--quiet", oldRef], {
        cwd: row.worktree_path,
        timeoutMs: 5_000,
      }).catch(() => null);
      // A deleted old branch has nothing left to lose.
      if (oldExists?.exitCode === 0) {
        // HEAD is the checked-out commit itself, whatever its branch is called.
        const unpushed = await runGit(
          ["rev-list", "--count", oldRef, "--not", "HEAD", "--remotes"],
          { cwd: row.worktree_path, timeoutMs: 5_000 },
        ).catch(() => null);
        const unpushedCount = unpushed?.exitCode === 0 ? Number.parseInt(unpushed.stdout.trim(), 10) : Number.NaN;
        if (!Number.isFinite(unpushedCount)) return { adopted: false, reason: "unavailable" };
        if (unpushedCount > 0) {
          return { adopted: false, reason: "old_branch_has_unpushed_commits" };
        }
      }
      const result = await laneServiceApi.resolveBranchDrift(
        { laneId: row.id, resolution: "keep-head", expectedHeadBranchRef: drift.headBranchRef },
        { adoptedByAgent: true },
      );
      return { adopted: true, previousBranchRef: result.previousBranchRef, branchRef: result.branchRef };
    },

    async rebaseStart(args: RebaseStartArgs): Promise<RebaseStartResult> {
      const pushMode: PushMode = args.pushMode ?? "none";
      const actor = typeof args.actor === "string" && args.actor.trim().length ? args.actor.trim() : "user";
      const reason = typeof args.reason === "string" && args.reason.trim().length ? args.reason.trim() : "rebase";
      const baseBranchOverride = normalizeBranchName(args.baseBranchOverride ?? "").trim();
      const persistBaseBranch = baseBranchOverride.length > 0;

      const target = getLaneRow(args.laneId);
      if (!target) throw new Error(`Lane not found: ${args.laneId}`);
      // Rebase onto the lane's compare base (its open PR's base branch, else
      // the default branch) unless the caller names another branch.
      const compareBase = compareBaseForRow(target);
      const rebaseOnto = baseBranchOverride || compareBase;

      const runId = randomUUID();
      const startedAt = new Date().toISOString();
      const conflictingRun = [...rebaseRuns.values()].find((existingRun) =>
        existingRun.state === "running" && existingRun.rootLaneId === target.id
      );
      if (conflictingRun) {
        throw new Error(`A rebase run is already active for this lane (${conflictingRun.runId.slice(0, 8)}).`);
      }

      const lanes: RebaseRunLane[] = [{
        laneId: target.id,
        laneName: target.name,
        status: "pending",
        preHeadSha: null,
        postHeadSha: null,
        error: null,
        conflictingFiles: [],
        pushed: false
      }];

      const run: RebaseRun = {
        runId,
        rootLaneId: target.id,
        pushMode,
        state: "running",
        startedAt,
        finishedAt: null,
        actor,
        baseBranch: rebaseOnto,
        lanes,
        currentLaneId: null,
        failedLaneId: null,
        error: null,
        pushedLaneIds: [],
        canRollback: false,
        rootBaseRefBefore: target.base_ref,
        rootBaseRefAfter: baseBranchOverride || target.base_ref,
      };

      rebaseRuns.set(runId, run);
      emitRunLog({ runId, laneId: null, message: `Starting rebase onto ${rebaseOnto}` });
      emitRunUpdated(run);

      const failRunAtLane = (laneItem: RebaseRunLane, laneId: string, index: number, errorMsg: string): void => {
        laneItem.status = "blocked";
        laneItem.error = errorMsg;
        run.state = "failed";
        run.failedLaneId = laneId;
        run.error = errorMsg;
        for (let i = index + 1; i < run.lanes.length; i += 1) {
          const pending = run.lanes[i]!;
          if (pending.status === "pending") pending.status = "blocked";
        }
      };

      for (let index = 0; index < run.lanes.length; index += 1) {
        const laneItem = run.lanes[index]!;
        const lane = getLaneRow(laneItem.laneId);
        if (!lane) {
          laneItem.status = "blocked";
          laneItem.error = `Lane not found: ${laneItem.laneId}`;
          continue;
        }

        let parentHead = "";
        let parentTargetLabel = "";
        let operationMetadata: Record<string, unknown> = {
          runId,
          rootLaneId: target.id,
          reason,
          pushMode,
          actor,
        };
        try {
          const branchTarget = await resolveBranchRebaseTarget({
            projectRoot,
            branchRef: rebaseOnto,
            preferRemote: true,
          });
          parentHead = branchTarget.headSha;
          parentTargetLabel = describeBranchRebaseTarget(branchTarget.branchName, branchTarget.label);
          operationMetadata = {
            ...operationMetadata,
            baseBranchRef: branchTarget.branchName,
            baseTargetRef: branchTarget.label,
            baseHeadSha: branchTarget.headSha,
          };
        } catch (error) {
          failRunAtLane(
            laneItem,
            lane.id,
            index,
            error instanceof Error ? error.message : `Unable to resolve rebase target for ${lane.name}`,
          );
          break;
        }

        run.currentLaneId = lane.id;
        laneItem.preHeadSha = await getHeadSha(lane.worktree_path);
        if (!laneItem.preHeadSha) {
          failRunAtLane(laneItem, lane.id, index, `Unable to resolve HEAD for ${lane.name}`);
          break;
        }

        const alreadyCurrent = await runGit(["merge-base", "--is-ancestor", parentHead, laneItem.preHeadSha], {
          cwd: lane.worktree_path,
          timeoutMs: 15_000,
        });
        if (alreadyCurrent.exitCode === 0) {
          laneItem.status = "skipped";
          laneItem.postHeadSha = laneItem.preHeadSha;
          run.currentLaneId = null;
          emitRunLog({
            runId,
            laneId: lane.id,
            message: `${lane.name} is already up to date with ${parentTargetLabel}; skipping rebase.`,
          });
          emitRunUpdated(run);
          continue;
        }
        if (alreadyCurrent.exitCode !== 1) {
          failRunAtLane(laneItem, lane.id, index, alreadyCurrent.stderr.trim() || `Unable to compare ${lane.name} with ${parentTargetLabel}`);
          break;
        }

        // Refuse to rebase a dirty worktree — git rebase will fail and leave confusing state.
        const dirtyCheck = await runGit(["status", "--porcelain=v1"], { cwd: lane.worktree_path, timeoutMs: 8_000 });
        if (dirtyCheck.exitCode === 0 && dirtyCheck.stdout.trim().length > 0) {
          failRunAtLane(laneItem, lane.id, index, `${lane.name} has uncommitted changes. Commit or stash before rebasing.`);
          emitRunLog({ runId, laneId: lane.id, message: `Skipping ${lane.name}: worktree is dirty.` });
          emitRunUpdated(run);
          break;
        }

        laneItem.status = "running";
        laneItem.error = null;
        emitRunUpdated(run);
        emitRunLog({
          runId,
          laneId: lane.id,
          message: `Rebasing ${lane.name} onto ${parentTargetLabel} (${parentHead.slice(0, 8)})`
        });

        const operation = operationService?.start({
          laneId: lane.id,
          kind: "lane_rebase",
          preHeadSha: laneItem.preHeadSha,
          metadata: operationMetadata,
        });

        const builtOn = await findBuiltOnMergedPr({
          cwd: lane.worktree_path,
          laneId: lane.id,
          laneBranch: branchNameFromLaneRef(lane.branch_ref),
          baseBranch: branchNameFromLaneRef(rebaseOnto),
          baseHead: parentHead,
          laneHead: laneItem.preHeadSha,
          mergedPrs: listRecentMergedPrHeads({ db, projectId, logger }),
        });
        if (builtOn) {
          emitRunLog({
            runId,
            laneId: lane.id,
            message: `${lane.name} was built on merged PR #${builtOn.number}; replaying only its own commits.`,
          });
        }
        const rebaseRes = await runGit(rebaseArgsFor(parentHead, builtOn), { cwd: lane.worktree_path, timeoutMs: 120_000 });
        if (rebaseRes.exitCode === 0) {
          laneItem.status = "succeeded";
          laneItem.postHeadSha = await getHeadSha(lane.worktree_path);
          if (operation?.operationId) {
            operationService?.finish({
              operationId: operation.operationId,
              status: "succeeded",
              postHeadSha: laneItem.postHeadSha
            });
          }
          if (laneItem.preHeadSha !== laneItem.postHeadSha && onHeadChanged) {
            try {
              onHeadChanged({
                laneId: lane.id,
                reason,
                preHeadSha: laneItem.preHeadSha,
                postHeadSha: laneItem.postHeadSha
              });
            } catch {
              // ignore callback failures
            }
          }
          emitRunUpdated(run);
          continue;
        }

        const conflictRes = await runGit(["diff", "--name-only", "-z", "--diff-filter=U"], {
          cwd: lane.worktree_path,
          timeoutMs: 15_000
        });
        laneItem.conflictingFiles = conflictRes.exitCode === 0 ? parseDiffNameOnly(conflictRes.stdout) : [];
        laneItem.status = "conflict";
        laneItem.error = rebaseRes.stderr.trim() || "Rebase failed with conflicts";

        const abortRes = await runGit(["rebase", "--abort"], { cwd: lane.worktree_path, timeoutMs: 15_000 });
        if (abortRes.exitCode !== 0) {
          emitRunLog({
            runId,
            laneId: lane.id,
            message: `Failed to auto-abort rebase: ${abortRes.stderr.trim() || "unknown error"}`
          });
        }

        // Capture postHeadSha AFTER abort so it reflects the actual HEAD
        // (reverted to pre-rebase state), not the mid-conflict partial rebase.
        laneItem.postHeadSha = await getHeadSha(lane.worktree_path);

        if (operation?.operationId) {
          operationService?.finish({
            operationId: operation.operationId,
            status: "failed",
            postHeadSha: laneItem.postHeadSha,
            metadataPatch: { error: laneItem.error }
          });
        }

        run.state = "failed";
        run.failedLaneId = lane.id;
        run.error = laneItem.error;
        for (let i = index + 1; i < run.lanes.length; i += 1) {
          const pending = run.lanes[i]!;
          if (pending.status === "pending") pending.status = "blocked";
        }
        emitRunLog({
          runId,
          laneId: lane.id,
          message: `Rebase failed on ${lane.name}: ${laneItem.error}`
        });
        emitRunUpdated(run);
        break;
      }

      run.currentLaneId = null;
      run.finishedAt = new Date().toISOString();
      if (run.state === "running") {
        run.state = "completed";
      }
      if (run.state === "completed" && persistBaseBranch && target.base_ref !== baseBranchOverride) {
        db.run(
          "update lanes set base_ref = ? where id = ? and project_id = ?",
          [baseBranchOverride, target.id, projectId],
        );
        invalidateLaneListCache();
      }
      run.canRollback = run.lanes.some((lane) => lane.status === "succeeded");
      emitRunUpdated(run);
      return { runId, run: cloneRebaseRun(run) };
    },

    async rebasePush(args: RebasePushArgs): Promise<RebaseRun> {
      const run = getStoredRebaseRun(args.runId);
      if (!Array.isArray(args.laneIds) || args.laneIds.length === 0) {
        return cloneRebaseRun(run);
      }

      for (const laneId of args.laneIds) {
        const laneItem = run.lanes.find((entry) => entry.laneId === laneId);
        if (!laneItem || laneItem.status !== "succeeded") continue;
        if (run.pushedLaneIds.includes(laneId)) continue;
        const lane = getLaneRow(laneId);
        if (!lane) continue;

        await runGitPushOrThrow(["push", "--force-with-lease"], {
          cwd: lane.worktree_path,
          timeoutMs: 120_000,
          branch: lane.branch_ref,
        });
        laneItem.pushed = true;
        run.pushedLaneIds.push(laneId);
        emitRunLog({
          runId: run.runId,
          laneId,
          message: `Pushed ${laneItem.laneName} with --force-with-lease`
        });
      }

      run.canRollback = run.pushedLaneIds.length === 0 && run.lanes.some((lane) => lane.status === "succeeded");
      emitRunUpdated(run);
      return cloneRebaseRun(run);
    },

    async rebaseRollback(args: RebaseRollbackArgs): Promise<RebaseRun> {
      const run = getStoredRebaseRun(args.runId);
      if (run.pushedLaneIds.length > 0) {
        throw new Error("Cannot rollback after pushing lanes to remote.");
      }

      // Rollback is a hard reset, so every lane is checked before any is touched:
      // work done on a lane since the rebase must not be thrown away.
      for (const laneItem of run.lanes) {
        if (laneItem.status !== "succeeded" || !laneItem.preHeadSha) continue;
        const lane = getLaneRow(laneItem.laneId);
        if (!lane) continue;
        const head = await getHeadSha(lane.worktree_path);
        if (head !== laneItem.postHeadSha) {
          throw new Error(`Can't roll back ${laneItem.laneName}: its branch has moved since the rebase.`);
        }
        const dirty = await runGit(["status", "--porcelain=v1"], { cwd: lane.worktree_path, timeoutMs: 8_000 });
        if (dirty.exitCode !== 0 || dirty.stdout.trim().length > 0) {
          throw new Error(`Can't roll back ${laneItem.laneName}: it has uncommitted changes. Commit or stash them first.`);
        }
      }

      for (const laneItem of run.lanes) {
        if (laneItem.status !== "succeeded") continue;
        if (!laneItem.preHeadSha) continue;
        const lane = getLaneRow(laneItem.laneId);
        if (!lane) continue;
        const beforeReset = await getHeadSha(lane.worktree_path);
        await runGitOrThrow(["reset", "--hard", laneItem.preHeadSha], { cwd: lane.worktree_path, timeoutMs: 90_000 });
        const afterReset = await getHeadSha(lane.worktree_path);
        laneItem.postHeadSha = afterReset;
        laneItem.status = "skipped";
        emitRunLog({
          runId: run.runId,
          laneId: laneItem.laneId,
          message: `Rolled back ${laneItem.laneName} to ${laneItem.preHeadSha.slice(0, 8)}`
        });
        if (beforeReset !== afterReset && onHeadChanged) {
          try {
            onHeadChanged({
              laneId: laneItem.laneId,
              reason: "rebase_rollback",
              preHeadSha: beforeReset,
              postHeadSha: afterReset
            });
          } catch {
            // ignore callback failures
          }
        }
      }

      if (run.rootBaseRefBefore && run.rootBaseRefAfter && run.rootBaseRefBefore !== run.rootBaseRefAfter) {
        db.run(
          "update lanes set base_ref = ? where id = ? and project_id = ?",
          [run.rootBaseRefBefore, run.rootLaneId, projectId],
        );
        invalidateLaneListCache();
      }

      run.state = "aborted";
      run.finishedAt = new Date().toISOString();
      run.canRollback = false;
      emitRunUpdated(run);
      return cloneRebaseRun(run);
    },

    async rebaseAbort(args: RebaseAbortArgs): Promise<RebaseRun> {
      const run = getStoredRebaseRun(args.runId);
      const activeLaneId = run.currentLaneId;
      if (activeLaneId) {
        const lane = getLaneRow(activeLaneId);
        if (lane) {
          await runGit(["rebase", "--abort"], { cwd: lane.worktree_path, timeoutMs: 20_000 });
        }
      }

      run.currentLaneId = null;
      run.state = "aborted";
      run.finishedAt = new Date().toISOString();
      for (const laneItem of run.lanes) {
        if (laneItem.status === "running" || laneItem.status === "pending") {
          laneItem.status = "skipped";
        }
      }
      run.canRollback = run.pushedLaneIds.length === 0 && run.lanes.some((lane) => lane.status === "succeeded");
      emitRunLog({ runId: run.runId, laneId: activeLaneId, message: "Rebase run aborted." });
      emitRunUpdated(run);
      return cloneRebaseRun(run);
    },

    getRebaseRun(runId: string): RebaseRun | null {
      const run = rebaseRuns.get(runId);
      return run ? cloneRebaseRun(run) : null;
    },

    rename({ laneId, name }: { laneId: string; name: string }): void {
      assertLaneIdArg(laneId, "rename");
      // `name` arrives unchecked from action callers (agents, the CLI, other machines).
      if (typeof name !== "string") {
        throw new AdeExpectedError(
          `invalid_argument: Lane name is required and must be a string, but got ${describeArgType(name)}.`,
          "user",
        );
      }
      const trimmed = name.trim();
      if (!trimmed) throw new AdeExpectedError("Lane name is required", "user");
      const lane = getLaneRow(laneId);
      if (!lane) throw new Error(`Lane not found: ${laneId}`);
      if (lane.lane_type === "primary") throw new Error("Primary lane cannot be renamed");
      if (trimmed === lane.name) return;

      const duplicate = db.get<{ name: string }>(
        `
          select name from lanes
          where project_id = ?
            and id != ?
            and archived_at is null
            and lower(name) = lower(?)
          limit 1
        `,
        [projectId, laneId, trimmed],
      );
      if (duplicate) {
        throw new Error(`A lane named "${duplicate.name}" already exists`);
      }

      db.run("update lanes set name = ? where id = ? and project_id = ?", [trimmed, laneId, projectId]);
      invalidateLaneListCache();
      broadcastLifecycleEvent({
        type: "lane-renamed",
        laneId,
        laneName: trimmed,
        previousLaneName: lane.name,
        color: lane.color,
      });
    },

    applyAutoLaneIdentity: branchNamingApi.applyAutoLaneIdentity,

    renameBranch: branchNamingApi.renameBranch,

    updateAppearance({ laneId, color, emoji, icon, tags }: UpdateLaneAppearanceArgs): void {
      const lane = getLaneRow(laneId);
      if (!lane) throw new Error(`Lane not found: ${laneId}`);
      const normalizedTags = tags == null
        ? parseLaneTags(lane.tags_json)
        : tags
            .map((entry) => entry.trim())
            .filter(Boolean)
            .slice(0, 24);
      // Primary purple is an identity invariant, not a mutable preference.
      // Normalize here at the write boundary so every caller and every surface
      // sees the same reserved color.
      const normalizedColor = lane.lane_type === "primary"
        ? PRIMARY_LANE_COLOR
        : color === undefined ? lane.color : color;
      const appearanceEmoji = emoji === undefined
        ? icon === undefined
          ? parseLaneEmoji(lane.icon)
          : legacyLaneIconEmoji(icon)
        : normalizeLaneEmoji(emoji);
      const storedIcon = emoji === undefined
        ? icon === undefined
          ? lane.icon
          : icon ?? null
        : appearanceEmoji == null
          ? null
          : legacyLaneEmojiIcon(appearanceEmoji) ?? appearanceEmoji;

      if (lane.lane_type !== "primary" && normalizedColor && normalizedColor !== lane.color) {
        const conflict = db.get<{ name: string }>(
          `select name from lanes
           where project_id = ?
             and id != ?
             and archived_at is null
             and lower(color) = lower(?)
           limit 1`,
          [projectId, laneId, normalizedColor]
        );
        if (conflict) {
          throw new Error(`Color already in use by lane "${conflict.name}"`);
        }
      }

      db.run(
        `
          update lanes
          set color = ?, icon = ?, tags_json = ?
          where id = ? and project_id = ?
        `,
        [
          normalizedColor ?? null,
          storedIcon,
          JSON.stringify(normalizedTags),
          laneId,
          projectId
        ]
      );
      invalidateLaneListCache();
    },

    // Takes the `lane.getReclaimRisk` action's `{ laneId }`, like `unarchive`
    // and `archiveAndReclaim`: the CLI and a paired desktop call it
    // through the action, not only through IPC.
    async getReclaimRisk({ laneId }: { laneId: string }): Promise<LaneReclaimRisk> {
      const row = getLaneRow(laneId);
      if (!row) throw new Error(`Lane not found: ${laneId}`);
      const deleteRisk = await laneServiceApi.getDeleteRisk(laneId);
      const normalizedRoot = normAbs(worktreesDir);
      const normalizedWorktree = normAbs(row.worktree_path);
      // Reclaim only ever removes folders ADE created. That is a property of the
      // path, not of the lane type — a lane pointing anywhere else is blocked
      // below with `worktree_outside_managed_root`.
      const managedPath = row.lane_type !== "primary" && isDirectlyInsideManagedWorktreesDir(normalizedWorktree);
      const worktreeExists = managedPath && fs.existsSync(normalizedWorktree);
      const symlinkPath = managedPath
        ? await hasSymlinkInManagedPath(normalizedRoot, normalizedWorktree)
        : false;
      let registeredWorktree: GitWorktreeInfo | null = null;
      let finishRemoval = false;
      if (worktreeExists && !symlinkPath) {
        try {
          registeredWorktree = await registeredWorktreeForLane(normalizedWorktree, row.branch_ref);
          // Git no longer lists the folder: an earlier removal stopped partway.
          // Reclaim finishes it rather than refusing forever.
          if (!registeredWorktree) finishRemoval = await isUnregisteredLeftoverOfLane(laneId, normalizedWorktree);
        } catch {
          // Ownership must be proven before reclaim; a failed registry read is
          // treated as blocked instead of trusting the saved database path.
        }
      }
      const worktreeAvailable = Boolean(registeredWorktree) || finishRemoval;
      const { adeDir: packAdeDir, lanePackDir } = lanePackDirectory(projectRoot, laneId);
      const packSymlinkPath = await hasSymlinkInManagedPath(packAdeDir, lanePackDir);
      const [worktreeBytes, generatedBytes] = await Promise.all([
        worktreeAvailable && !symlinkPath ? managedTreeBytes(normalizedWorktree) : Promise.resolve(0),
        packSymlinkPath ? Promise.resolve(0) : managedTreeBytes(lanePackDir),
      ]);
      const branchName = row.branch_ref ? branchNameForDelete(row.branch_ref, "origin") : "";
      let unmerged = false;
      if (branchName) {
        const merged = await runGit(
          ["merge-base", "--is-ancestor", branchName, row.base_ref],
          { cwd: projectRoot, timeoutMs: 8_000 },
        );
        unmerged = merged.exitCode !== 0;
      }
      const blockedReasons: LaneReclaimRisk["blockedReasons"] = [];
      if (row.lane_type === "primary") {
        blockedReasons.push({
          code: "primary_lane",
          message: "The primary lane is always kept on disk.",
          disposition: "blocked",
        });
      }
      if (row.lane_type !== "primary" && !managedPath) {
        blockedReasons.push({
          code: "worktree_outside_managed_root",
          message: `The saved folder is outside ${BRAND.NAME}'s managed worktree folder.`,
          disposition: "blocked",
        });
      }
      if (symlinkPath || packSymlinkPath) {
        blockedReasons.push({
          code: "symlink_path",
          message: packSymlinkPath
            ? "The generated data folder or one of its managed parent folders is a link."
            : "The folder or its managed root is a link.",
          disposition: "blocked",
        });
      }
      if (worktreeExists && !symlinkPath && !registeredWorktree && !finishRemoval) {
        blockedReasons.push({
          code: "worktree_not_registered",
          message: "This folder is not the lane worktree registered to this project and will not be removed.",
          disposition: "blocked",
        });
      }
      if (deleteRisk.activeChatCount + deleteRisk.activePtyCount + deleteRisk.activeWatcherCount > 0) {
        blockedReasons.push({
          code: "active_work",
          message: "Running chats, terminals, or file watchers will be stopped after you confirm.",
          disposition: "confirmation_required",
        });
      }
      if (deleteRisk.dirty) {
        blockedReasons.push({
          code: "dirty_worktree",
          message: "This lane has uncommitted files. Reclaiming can permanently remove those file changes.",
          disposition: "confirmation_required",
        });
      }
      if (unmerged || deleteRisk.hasUnpushedCommits) {
        blockedReasons.push({
          code: "unmerged_work",
          message: "The branch has work that is not merged or pushed. The branch is kept, but review it before reclaiming.",
          disposition: "confirmation_required",
        });
      }
      const state = db.get<{ attempts: number; last_error: string | null }>(
        "select attempts, last_error from local_lane_storage_state where project_id = ? and lane_id = ?",
        [projectId, laneId],
      );
      return {
        ...deleteRisk,
        laneName: row.name,
        worktreePath: row.worktree_path,
        worktreeBytes,
        generatedBytes,
        reclaimableBytes: worktreeBytes + generatedBytes,
        worktreeAvailable,
        ...(finishRemoval ? { finishRemoval: true } : {}),
        blockedReasons,
        lastFailure: state?.last_error ?? null,
        retryCount: state?.attempts ?? 0,
      };
    },

    async archiveAndReclaim(
      args: ArchiveAndReclaimLaneArgs,
      runtimeOpts?: {
        onArchived?: () => void;
        teardownEnv?: () => Promise<void>;
      },
    ): Promise<ArchiveAndReclaimLaneResult> {
      if (args.confirmation !== "RECLAIM") {
        throw new AdeExpectedError('Type "RECLAIM" to confirm removing this lane folder.', "user");
      }
      const row = getLaneRow(args.laneId);
      if (!row) throw new Error(`Lane not found: ${args.laneId}`);
      if (laneReclaimInFlight.has(args.laneId)) {
        throw new AdeExpectedError("Archive & Reclaim is already running for this lane.", "user");
      }
      if (deleteProgressByLaneId.get(args.laneId)?.overallStatus === "running") {
        throw new AdeExpectedError("This lane is already being deleted.", "user");
      }
      if (row.lane_type === "primary") throw new AdeExpectedError("The main checkout cannot be reclaimed.", "user");
      const normalizedRoot = normAbs(worktreesDir);
      const normalizedWorktree = normAbs(row.worktree_path);
      if (!isDirectlyInsideManagedWorktreesDir(normalizedWorktree)) {
        // A lane made from a folder ADE does not manage (ADE-BRAIN-8T): reclaim
        // only removes folders ADE made, and says so.
        throw new AdeExpectedError(`The lane folder is outside ${BRAND.NAME}'s managed worktree folder.`, "user");
      }
      if (await hasSymlinkInManagedPath(normalizedRoot, normalizedWorktree)) {
        throw new AdeExpectedError(`${BRAND.NAME} will not reclaim a folder through a symbolic link.`, "user");
      }

      const risk = await laneServiceApi.getReclaimRisk({ laneId: args.laneId });
      const hardBlock = risk.blockedReasons.find((reason) => reason.disposition === "blocked");
      if (hardBlock) throw new AdeExpectedError(hardBlock.message, "user");
      if (risk.dirty && args.forceDirty !== true) {
        throw new LaneUnsavedWorkError("This lane has uncommitted files. Confirm that those changes may be lost.");
      }
      if (laneReclaimInFlight.has(args.laneId)) {
        throw new AdeExpectedError("Archive & Reclaim is already running for this lane.", "user");
      }
      if (deleteProgressByLaneId.get(args.laneId)?.overallStatus === "running") {
        throw new AdeExpectedError("This lane is already being deleted.", "user");
      }
      const storageLock = acquireStorageLifecycleLock({
        laneId: args.laneId,
        worktreePath: normalizedWorktree,
        ownerLabel: `Archive & Reclaim: ${row.name}`,
      });
      laneReclaimInFlight.add(args.laneId);
      const warnings: string[] = [];
      const now = new Date().toISOString();
      const startedAtMs = Date.now();
      try {
        const { adeDir: packAdeDir, lanePackDir } = lanePackDirectory(projectRoot, args.laneId);
        if (await hasSymlinkInManagedPath(packAdeDir, lanePackDir)) {
          throw new Error(`${BRAND.NAME} will not reclaim generated data through a symbolic link.`);
        }
        // `teardownEnv` below already runs the environment cleanup for this
        // path, so this goes straight to the core and never fires the archive
        // hook — otherwise `compose down` would run twice.
        const archivableRow = readArchivableLaneRow(args.laneId);
        if (archivableRow) await archiveLaneCore(args.laneId, archivableRow);
        runtimeOpts?.onArchived?.();
        db.run(
          `insert into local_lane_storage_state(
             lane_id, project_id, worktree_path, reclaim_state, last_known_bytes,
             attempts, last_error, reclaimed_at, updated_at
           ) values(?, ?, ?, 'kept', ?, 0, null, null, ?)
           on conflict(lane_id) do update set
             worktree_path = excluded.worktree_path,
             last_known_bytes = excluded.last_known_bytes,
             last_error = null,
             updated_at = excluded.updated_at`,
          [args.laneId, projectId, row.worktree_path, risk.reclaimableBytes, now],
        );
        await stopLaneRuntimeWork(args.laneId);
        if (runtimeOpts?.teardownEnv) {
          try {
            await runtimeOpts.teardownEnv();
          } catch (error) {
            warnings.push(`Environment cleanup did not finish: ${error instanceof Error ? error.message : String(error)}`);
          }
        }
        await releaseOpenCodeLaneFolder(args.laneId, normalizedWorktree);

        let worktreeRemoved = !fs.existsSync(normalizedWorktree);
        if (!worktreeRemoved) {
          const initialStat = await fs.promises.lstat(normalizedWorktree);
          if (!initialStat.isDirectory() || initialStat.isSymbolicLink()) {
            throw new Error("The lane worktree is no longer a safe managed folder.");
          }
          await runGitWorktreeMutation(async () => {
            if (await hasSymlinkInManagedPath(normalizedRoot, normalizedWorktree)) {
              throw new Error(`${BRAND.NAME} will not reclaim a folder through a symbolic link.`);
            }
            // Proven again under the mutation queue. A leftover (git dropped
            // its record in an earlier, interrupted removal) must still be one:
            // git may have been told about the folder again meanwhile.
            const owned = risk.finishRemoval
              ? await isUnregisteredLeftoverOfLane(args.laneId, normalizedWorktree)
              : Boolean(await registeredWorktreeForLane(normalizedWorktree, row.branch_ref));
            if (!owned) {
              throw new Error("This folder is no longer the lane worktree registered to this project.");
            }
            const beforeRemove = await fs.promises.lstat(normalizedWorktree);
            if (
              !beforeRemove.isDirectory()
              || beforeRemove.isSymbolicLink()
              || beforeRemove.dev !== initialStat.dev
              || beforeRemove.ino !== initialStat.ino
            ) {
              throw new Error(`The lane worktree changed while ${BRAND.NAME} was preparing cleanup.`);
            }
            // A leftover has no git metadata left to ask, and git run inside it
            // would answer for the main checkout instead.
            if (!risk.finishRemoval) {
              const unsavedWork = await describeUnsavedWorktreeWork(normalizedWorktree);
              const otherRepoWork = unsavedWork ? await describeWorkInOtherRepos(normalizedWorktree) : null;
              if (otherRepoWork) throw new AdeExpectedError(`${otherRepoWork} ${NESTED_REPO_WORK_NOT_KEPT}`, "user");
              if (unsavedWork && args.forceDirty !== true) {
                logger.info("lane.reclaim.unsaved_work", { laneId: args.laneId, reason: unsavedWork });
                throw new LaneUnsavedWorkError(
                  unsavedWork === UNCOMMITTED_CHANGES_REASON
                    ? "This lane gained uncommitted files during cleanup. Confirm that those changes may be lost."
                    : `${unsavedWork} Confirm that this work may be lost.`,
                );
              }
              // Discarding was confirmed; ADE still keeps a copy, the same as a
              // forced delete does (Recently deleted, 30 days). The branch
              // stays, so only the uncommitted files are at stake.
              if (unsavedWork) {
                try {
                  const saved = await saveDeletedLaneSnapshot({
                    projectRoot,
                    laneId: args.laneId,
                    laneName: row.name,
                    branchName: branchNameForDelete(row.branch_ref, "origin") || null,
                    worktreePath: normalizedWorktree,
                    branchGoes: false,
                    kind: "freed",
                  });
                  if (saved) {
                    logger.info("lane.reclaim.work_saved", { laneId: args.laneId, snapshotId: saved.id });
                    warnings.push(`Its uncommitted files are kept for ${DELETED_LANE_KEEP_DAYS} days. Restoring the lane puts them back.`);
                  }
                } catch (error) {
                  const message = error instanceof Error ? error.message : String(error);
                  // As lane.delete.save_work_failed: the error, so its expected mark survives.
                  logger.error("lane.reclaim.save_work_failed", { laneId: args.laneId, error });
                  throw carryExpected(error, new Error(`${BRAND.NAME} could not save this lane's uncommitted files, so it kept the folder: ${message}`));
                }
              }
            }
            if (process.platform === "win32" || risk.finishRemoval) {
              // Windows: ADE removes the files itself, never `git worktree
              // remove`. Older Git for Windows follows NTFS junctions inside a
              // worktree (a `node_modules` linked elsewhere) and deletes what
              // they point to; Node's `rm` removes the junction only. So ADE
              // makes git's own refusals here, waits for the folder to be let
              // go, moves it aside, has git drop its record, and only then
              // deletes. A held file can no longer stop the removal halfway
              // through the checkout, which is what used to leave a folder git
              // had forgotten and reclaim refused for good.
              if (!risk.finishRemoval) {
                const refusal = await worktreeRemovalRefusal(normalizedWorktree, args.forceDirty === true);
                if (refusal) throw new AdeExpectedError(refusal, "user");
              }
              let trashPath: string;
              if (risk.finishRemoval) {
                trashPath = await moveLaneFolderAsideWhenReleased(normalizedWorktree);
              } else {
                const aside = await moveWorktreeAsideAndPrune(normalizedWorktree, {
                  moveAside: moveLaneFolderAsideWhenReleased,
                  prune: pruneGitWorktrees,
                  isListed: () => isListedGitWorktree(normalizedWorktree),
                });
                // Git still has the worktree: the folder is back, still a
                // working checkout; report why.
                if (!aside.trashPath) throw new Error(`The lane folder was kept: ${aside.keptReason ?? "Git kept its record of this worktree."}`);
                trashPath = aside.trashPath;
              }
              try {
                await removeWorktreeDirectoryWithRecovery(trashPath);
              } catch (error) {
                // The lane's folder is gone from its place and git has no record
                // of it; what is left is ADE's trash, finished in the background
                // and by the next sweep.
                removeLaneTrashInBackground(trashPath, logger);
                warnings.push("Some files are still being removed in the background.");
                logger.info("lane.reclaim.trash_remove_deferred", {
                  laneId: args.laneId,
                  error: error instanceof Error ? error.message : String(error),
                });
              }
              // And any an earlier reclaim or delete left beside it.
              void sweepLaneDeletingTrash(path.dirname(normalizedWorktree), logger);
            } else {
              const remove = await runGit(
                ["worktree", "remove", "--force", normalizedWorktree],
                { cwd: projectRoot, timeoutMs: GIT_TREE_WRITE_TIMEOUT_MS },
              );
              if (remove.exitCode !== 0 || fs.existsSync(normalizedWorktree)) {
                let residualStat: fs.Stats | null = null;
                try {
                  residualStat = await fs.promises.lstat(normalizedWorktree);
                } catch (error) {
                  if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
                }
                if (residualStat) {
                  if (
                    !residualStat.isDirectory()
                    || residualStat.isSymbolicLink()
                    || residualStat.dev !== initialStat.dev
                    || residualStat.ino !== initialStat.ino
                  ) {
                    throw new Error(`The lane worktree changed during cleanup; ${BRAND.NAME} left the folder in place.`);
                  }
                  try {
                    await removeWorktreeDirectoryWithRecovery(normalizedWorktree);
                  } catch (error) {
                    // Held files: what is left is a leftover the next attempt
                    // finishes (`finishRemoval`), so keep it quietly.
                    if (isInUseError(error)) throw new LaneFolderBusyError();
                    throw error;
                  }
                }
              }
            }
            const prune = await runGit(
              [...gitLongPathArgs(), "worktree", "prune"],
              { cwd: projectRoot, timeoutMs: 30_000 },
            );
            if (prune.exitCode !== 0) {
              warnings.push((prune.stderr || prune.stdout || "Git worktree cleanup did not finish.").trim());
            }
          });
          worktreeRemoved = !fs.existsSync(normalizedWorktree);
        }
        if (!worktreeRemoved) throw new Error("The managed worktree folder could not be removed.");

        if (await hasSymlinkInManagedPath(packAdeDir, lanePackDir)) {
          throw new Error(`${BRAND.NAME} will not reclaim generated data through a symbolic link.`);
        }
        try {
          await fs.promises.rm(lanePackDir, { recursive: true, force: true });
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          const remainingBytes = await managedTreeBytes(lanePackDir);
          db.run(
            `update local_lane_storage_state
                set last_known_bytes = ?, updated_at = ?
              where project_id = ? and lane_id = ?`,
            [remainingBytes, new Date().toISOString(), projectId, args.laneId],
          );
          throw new Error(`Generated lane data could not be removed: ${message}`);
        }
        db.run(
          `update local_lane_storage_state
              set reclaim_state = 'reclaimed', reclaimed_at = ?, last_error = null,
                  pending_removal_at = null, updated_at = ?
            where project_id = ? and lane_id = ?`,
          [now, now, projectId, args.laneId],
        );
        invalidateLanePathCaches();
        broadcastLifecycleEvent({
          type: "lane-reclaimed",
          laneId: args.laneId,
          laneName: row.name,
          color: row.color,
        });
        logger.info("lane.storage.reclaim.completed", {
          laneId: args.laneId,
          reclaimedBytes: risk.reclaimableBytes,
          forceDirty: args.forceDirty === true,
          warningCount: warnings.length,
          durationMs: Date.now() - startedAtMs,
        });
        return {
          laneId: args.laneId,
          reclaimedBytes: risk.reclaimableBytes,
          worktreeRemoved,
          generatedDataRemoved: true,
          warnings,
        };
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (error instanceof LaneFolderBusyError) {
          // Nothing was removed, or what is left is a leftover reclaim can
          // finish. Kept, not failed: the lane is archived, and the storage
          // doctor tries again (`pending_removal_at`) without an error.
          const at = new Date().toISOString();
          // A new wait on files in use counts its tries from 1.
          db.run(
            `update local_lane_storage_state
                set reclaim_state = 'kept',
                    attempts = case when pending_removal_at is null then 1 else attempts + 1 end,
                    last_error = ?,
                    pending_removal_at = coalesce(pending_removal_at, ?), updated_at = ?
              where project_id = ? and lane_id = ?`,
            [message, at, at, projectId, args.laneId],
          );
          logger.info("lane.storage.reclaim.kept_busy", {
            laneId: args.laneId,
            durationMs: Date.now() - startedAtMs,
          });
          return {
            laneId: args.laneId,
            reclaimedBytes: 0,
            worktreeRemoved: false,
            generatedDataRemoved: false,
            keptForRetry: true,
            warnings: [...warnings, message],
          };
        }
        db.run(
          `update local_lane_storage_state
              set reclaim_state = 'failed', attempts = attempts + 1, last_error = ?, updated_at = ?
            where project_id = ? and lane_id = ?`,
          [message, new Date().toISOString(), projectId, args.laneId],
        );
        logger.warn("lane.storage.reclaim.failed", {
          laneId: args.laneId,
          forceDirty: args.forceDirty === true,
          errorType: error instanceof Error ? error.name : "UnknownError",
          durationMs: Date.now() - startedAtMs,
        });
        throw error;
      } finally {
        laneReclaimInFlight.delete(args.laneId);
        storageLock.release();
      }
    },

    /**
     * Archive a lane, stopping its runtime work first.
     *
     * The stop is not cosmetic and its ORDER is the point. Every caller
     * releases the lane's port lease and proxy route immediately after this
     * resolves (`releaseLaneRuntimeResources`). Archive used to be a bare
     * status write, so those resources were handed back while the lane's dev
     * servers and agent processes were still bound to the ports — the lease
     * could then be reassigned to another lane that could not bind, and the
     * abandoned processes went on holding memory and ports indefinitely
     * because the archived lane is filtered out of every surface that could
     * have shown them to the user.
     *
     * Async for that reason, and the same teardown steps `delete` and
     * `archiveAndReclaim` already run — one list, not three.
     */
    async archive(
      { laneId }: { laneId: string },
      // Set by the storage doctor's archive rules only: the toast says why
      // and offers Undo.
      opts: { autoArchive?: LaneLifecycleEvent["autoArchive"] } = {},
    ): Promise<void> {
      // Guards first: a lane that cannot be archived must not have its Docker
      // stack pulled out from under it on the way to the error.
      const row = readArchivableLaneRow(laneId);
      if (!row) return;

      // Captured: the hook is late-bound (`let`), and reading it once keeps the
      // callback below from racing a rebind between the guard and the call.
      const teardownEnv = onLaneArchivedEnvTeardown;
      await archiveLaneCore(laneId, row, {
        ...(opts.autoArchive ? { autoArchive: opts.autoArchive } : {}),
        // Docker services the lane's env init started come down with it,
        // keeping archive symmetric with the `compose up` unarchive re-runs.
        //
        // Ordering: AFTER the lane's chats/PTYs/watchers are stopped, so
        // `compose down` cannot race processes still bound to the stack, and
        // BEFORE the status write, so a failure leaves the lane visible rather
        // than hidden with live services behind it. Best-effort — archive still
        // succeeds if teardown fails.
        afterStopWork: teardownEnv
          ? async () => {
            try {
              await teardownEnv(laneId);
            } catch (error) {
              logger.warn("lane.archive.env_teardown_failed", {
                laneId,
                error: error instanceof Error ? error.message : String(error),
              });
            }
          }
          : undefined,
      });
    },

    async unarchive({ laneId }: { laneId: string }): Promise<RestoreLaneResult> {
      const row = getLaneRow(laneId);
      if (!row) throw new Error(`Lane not found: ${laneId}`);
      if (laneReclaimInFlight.has(laneId)) {
        throw new Error("Wait for Archive & Reclaim to finish before restoring this lane.");
      }
      if (row.status !== "archived") {
        const lane = await laneServiceApi.getSummary(laneId, { includeStatus: true });
        if (!lane) throw new Error(`Lane not found: ${laneId}`);
        return { lane, worktreeRecreated: false };
      }
      if (row.lane_type === "primary") {
        commitLaneRestoreState(laneId);
        restoreLaneSessions(laneId, row.archived_at);
        invalidateLanePathCaches();
        const lane = await laneServiceApi.getSummary(laneId, { includeStatus: true });
        if (!lane) throw new Error(`Lane not found: ${laneId}`);
        broadcastLifecycleEvent({
          type: "lane-unarchived",
          laneId,
          laneName: row.name,
          color: row.color,
        });
        return { lane, worktreeRecreated: false };
      }

      const normalizedRoot = normAbs(worktreesDir);
      const savedPath = normAbs(row.worktree_path);
      const fallbackWorktreePath = path.join(normalizedRoot, laneWorktreeFolderName(row.name, laneId));
      // Either spelling of the worktrees folder counts as managed: a row adopted
      // from git holds the resolved one, and reading that as unmanaged would
      // relocate ADE's own worktree to a freshly named path on restore.
      const savedPathIsManaged = isDirectlyInsideManagedWorktreesDir(savedPath);
      const savedPathExists = fs.existsSync(savedPath);
      // Recreation only ever happens inside `.ade/worktrees`. A lane whose
      // folder still exists elsewhere on disk (a worktree the user made) is
      // restored in place; one whose non-managed path is gone (a stale path
      // from another machine) gets a fresh canonical worktree instead.
      const targetPath = savedPathIsManaged || savedPathExists ? savedPath : fallbackWorktreePath;
      const storageLock = acquireStorageLifecycleLock({
        laneId,
        worktreePath: targetPath,
        ownerLabel: `Restore lane: ${row.name}`,
      });
      try {
        if (savedPathExists) {
          const registered = await registeredWorktreeForLane(savedPath, row.branch_ref).catch(() => null);
          if (!registered) {
            throw new Error("The saved lane folder is occupied by a different or unregistered Git worktree.");
          }
          commitLaneRestoreState(laneId);
          restoreLaneSessions(laneId, row.archived_at);
          invalidateLanePathCaches();
          const lane = await laneServiceApi.getSummary(laneId, { includeStatus: true });
          if (!lane) throw new Error(`Lane not found: ${laneId}`);
          broadcastLifecycleEvent({
            type: "lane-unarchived",
            laneId,
            laneName: row.name,
            color: row.color,
          });
          return { lane, worktreeRecreated: false };
        }
        // Same spelling on both sides: `targetPath` is either the fresh path
        // under the configured folder or a managed saved path under whichever
        // spelling the row holds, and only the folder's own children matter.
        if (await hasSymlinkInManagedPath(path.dirname(targetPath), targetPath)) {
          throw new Error(`${BRAND.NAME} will not restore a lane through a symbolic link.`);
        }
        if (fs.existsSync(targetPath)) {
          throw new Error("The restore folder already exists but is not this lane's Git worktree.");
        }

        const branchName = branchNameForDelete(row.branch_ref, "origin");
        await runGitWorktreeMutation(async () => {
          const localBranch = await runGit(
            ["show-ref", "--verify", "--quiet", `refs/heads/${branchName}`],
            { cwd: projectRoot, timeoutMs: 8_000 },
          );
          const addArgs = localBranch.exitCode === 0
            ? ["worktree", "add", targetPath, branchName]
            : ["worktree", "add", "-b", branchName, targetPath, `origin/${branchName}`];
          try {
            await runGitOrThrow(addArgs, { cwd: projectRoot, ...TREE_WRITE_GIT_LIMITS });
            refreshNewWorktreeIndexSoon(targetPath);
          } catch (addError) {
            // The folder was absent before `add`. A stopped add leaves it half
            // written, and the next restore would take it as the lane's.
            if (addError instanceof GitTimeoutError) {
              const cleanupErrors = await removeUnownedWorktreeAndBranch({ worktreePath: targetPath, branchRef: null });
              if (cleanupErrors.length > 0) {
                logger.warn("laneService.unarchive.stopped_add_cleanup_failed", { laneId, targetPath, cleanupErrors });
              }
            }
            throw addError;
          }
        });
        try {
          commitLaneRestoreState(laneId, targetPath);
        } catch (error) {
          await runGitWorktreeMutation(async () => {
            await runGit(["worktree", "remove", "--force", targetPath], { cwd: projectRoot, timeoutMs: GIT_TREE_WRITE_TIMEOUT_MS });
            await removeWorktreeDirectoryWithRecovery(targetPath);
            await runGit(["worktree", "prune"], { cwd: projectRoot, timeoutMs: 30_000 });
          });
          throw error;
        }
        restoreLaneSessions(laneId, row.archived_at);
        invalidateLanePathCaches();
        const restoredFiles = await putBackFreedLaneWork(projectRoot, logger, laneId, targetPath);
        const lane = await laneServiceApi.getSummary(laneId, { includeStatus: true });
        if (!lane) throw new Error(`Lane not found: ${laneId}`);
        broadcastLifecycleEvent({
          type: "lane-restored",
          laneId,
          laneName: row.name,
          color: row.color,
        });
        return { lane, worktreeRecreated: true, restoredFiles };
      } finally {
        storageLock.release();
      }
    },

    /**
     * Rebuilds an ACTIVE lane's worktree whose folder vanished from disk (the
     * user deleted it, a cleanup tool reaped it), so the next chat turn can run
     * instead of failing with "Restore or recreate the lane".
     *
     * Deliberately narrower than `unarchive`: only ADE-managed paths, only from
     * the LOCAL branch (a branch the user deleted is a decision, not damage),
     * never through a lock, a delete, a reclaim, or a folder that came back.
     * The stale registration is cleared with a path-scoped `worktree remove`,
     * not a repository-wide `prune` that would drop other lanes' entries too.
     * Concurrent callers for one lane share a single attempt.
     */
    recreateMissingWorktree({ laneId }: { laneId: string }): Promise<RecreateMissingWorktreeResult> {
      const inFlight = missingWorktreeRecreates.get(laneId);
      if (inFlight) return inFlight;
      const attempt = recreateMissingWorktreeOnce(laneId).finally(() => {
        missingWorktreeRecreates.delete(laneId);
      });
      missingWorktreeRecreates.set(laneId, attempt);
      return attempt;
    },

    listDeleteProgress(): LaneDeleteProgress[] {
      pruneDeleteProgressHistory();
      return Array.from(deleteProgressByLaneId.values())
        .map(cloneLaneDeleteProgress);
    },

    hasRunningDelete(): boolean {
      pruneDeleteProgressHistory();
      return Array.from(deleteProgressByLaneId.values()).some((progress) => progress.overallStatus === "running");
    },

    /**
     * Deletes a lane. A second call for a lane that is being deleted waits for
     * that delete (a caller re-sends after a lost answer), so it never fails as
     * "already running". With `background`, the call answers `accepted` once
     * the checks passed, and the delete finishes here even if the caller is
     * gone; a lane already deleted answers `alreadyDeleted`.
     */
    async delete(
      args: DeleteLaneArgs,
      runtimeOpts?: LaneDeleteRuntimeOptions
    ): Promise<DeleteLaneResult> {
      const laneId = args.laneId;
      const background = args.background === true;
      const running = deleteInFlightByLaneId.get(laneId);
      if (running) {
        // The first call's options (force, branches) stand, and so does its
        // answer: a background join waits for the same checks, so a refusal
        // reaches it as a refusal and not as `accepted`.
        return background ? await running.accepted : await running.result;
      }
      if (background && !getLaneRow(laneId)) {
        return { leftoverWorktree: null, savedWork: null, alreadyDeleted: true };
      }
      let markAccepted: () => void = () => undefined;
      const accepted = new Promise<null>((resolve) => {
        markAccepted = () => resolve(null);
      });
      const run = runLaneDelete(args, runtimeOpts, () => markAccepted());
      // `accepted` resolves after the checks; `run` rejects when one of them
      // refuses. Racing them answers `accepted` early without hiding a refusal.
      const acceptedResult = Promise.race([accepted, run]).then(
        (result): DeleteLaneResult => result ?? { leftoverWorktree: null, savedWork: null, accepted: true },
      );
      const inFlight: LaneDeleteInFlight = { result: run, accepted: acceptedResult };
      // A non-background caller never reads `acceptedResult`; keep its refusal
      // from going unhandled.
      void acceptedResult.catch(() => undefined);
      deleteInFlightByLaneId.set(laneId, inFlight);
      const forget = (): void => {
        if (deleteInFlightByLaneId.get(laneId) === inFlight) deleteInFlightByLaneId.delete(laneId);
      };
      // Also marks a background run's rejection as handled: the progress and the log carry it.
      run.then(forget, forget);
      if (!background) return await run;
      // A refusal from the checks (unsaved work, say) still reaches the caller.
      return await acceptedResult;
    },

    /**
     * Stops a running delete while it removes the lane folder (the only step
     * that can take minutes). Earlier steps are quick, and once the folder is
     * gone the delete must finish, so outside that step this refuses.
     */
    cancelDelete(laneId: string): { cancelled: boolean; reason?: string } {
      const progress = deleteProgressByLaneId.get(laneId);
      if (!progress || progress.overallStatus !== "running") {
        return { cancelled: false, reason: "No delete is running for this lane." };
      }
      if (!abortLaneGitWrite(`delete:${laneId}`)) {
        return { cancelled: false, reason: "This delete can no longer be stopped." };
      }
      logger.info("lane.delete.cancel_requested", { laneId });
      return { cancelled: true };
    },

    /** Deleted lanes whose work ADE kept, newest first. */
    async listDeletedLanes(): Promise<DeletedLaneSnapshot[]> {
      const now = Date.now();
      return (await listDeletedLaneSnapshots(projectRoot)).filter((snapshot) => Date.parse(snapshot.expiresAt) > now);
    },

    /**
     * Drops saves past their keep window, and the kept history of deleted
     * chats that left Recently deleted or outlived the same window. Called
     * after a save and by the lifecycle scan.
     */
    async pruneDeletedLanes(): Promise<void> {
      try {
        await pruneDeletedLaneSnapshots(projectRoot);
      } catch (error) {
        logger.warn("lane.deleted_snapshot.prune_failed", { error: error instanceof Error ? error.message : String(error) });
      }
      try {
        const removed = pruneKeptDeletedChatFiles(db, resolveAdeLayout(projectRoot), logger);
        if (removed > 0) logger.info("lane.deleted_chat_files.pruned", { removed });
      } catch (error) {
        logger.warn("lane.deleted_chat_files.prune_failed", { error: error instanceof Error ? error.message : String(error) });
      }
    },

    /** Drops a deleted lane's saved work for good. */
    async removeDeletedLane(args: RemoveDeletedLaneArgs): Promise<{ removed: boolean }> {
      const id = typeof args?.id === "string" ? args.id.trim() : "";
      if (!id) throw new Error("id is required.");
      return { removed: await removeDeletedLaneSnapshot(projectRoot, id) };
    },

    /**
     * Brings a lane back from its saved work: into the lane itself when it
     * is still there, otherwise as a new lane on the old branch name (or a
     * free variant), at the commit it had. Uncommitted files return as
     * uncommitted changes. The save is dropped only once everything came back.
     */
    async restoreDeletedLane(args: RestoreDeletedLaneArgs): Promise<RestoreDeletedLaneResult> {
      const id = typeof args?.id === "string" ? args.id.trim() : "";
      if (!id) throw new Error("id is required.");
      const snapshot = await findDeletedLaneSnapshot(projectRoot, id);
      if (!snapshot) {
        throw new AdeExpectedError(`This deleted lane is no longer saved. It was restored, removed, or kept past ${DELETED_LANE_KEEP_DAYS} days.`, "user");
      }
      // The save exists from before the folder goes; taking it now would
      // leave nothing once the delete finishes.
      if (deleteProgressByLaneId.get(snapshot.laneId)?.overallStatus === "running") {
        throw new AdeExpectedError("This lane is still being deleted. Restore it once that finishes.", "user");
      }
      const keptRow = getLaneRow(snapshot.laneId);
      // Freeing up space keeps the lane, and a delete that stopped partway
      // can leave its checkout intact. A lane that lost its folder or branch
      // cannot hold the work, so it gets a new one instead.
      const restoresIntoKeptLane = keptRow != null && keptRow.lane_type !== "primary" && (
        snapshot.kind === "freed"
        || (await isExpectedGitWorktreeRoot(keptRow.worktree_path) && snapshot.baseCommit != null && (await runGit(
          ["merge-base", "--is-ancestor", snapshot.baseCommit, "HEAD"],
          { cwd: keptRow.worktree_path, timeoutMs: 8_000 },
        )).exitCode === 0)
      );
      if (restoresIntoKeptLane) {
        const lane = keptRow.status === "archived"
          ? (await laneServiceApi.unarchive({ laneId: keptRow.id })).lane
          : await laneServiceApi.getSummary(keptRow.id, { includeStatus: true });
        if (!lane) throw new Error(`Lane not found: ${keptRow.id}`);
        const branchName = branchNameForDelete(keptRow.branch_ref, "origin");
        // Rebuilding the folder puts the newest freed save back on its own.
        if (!(await findDeletedLaneSnapshot(projectRoot, snapshot.id))) {
          return { lane, branchName, restoredUncommitted: true, warning: null, extraBranches: [] };
        }
        const files = await applySavedLaneFiles(projectRoot, snapshot, lane.worktreePath);
        await finishLaneRestore(projectRoot, logger, snapshot, lane.id, files);
        return { lane, branchName, restoredUncommitted: files.restored, warning: files.warning, extraBranches: [] };
      }

      const { branchName, extraBranches } = await createRestoredLaneBranches(projectRoot, snapshot);
      let lane: LaneSummary;
      try {
        // A restore must not publish work the person never pushed.
        lane = await restoringDeletedLane.run(snapshot.laneId, () => laneServiceApi.importBranch(
          { branchRef: branchName, name: snapshot.laneName, publishUpstream: false },
        ));
      } catch (error) {
        await deleteRestoredLaneBranches(projectRoot, [branchName, ...extraBranches]);
        throw error;
      }

      // A branch with no commits: the save itself is the commit the lane starts at.
      const files = snapshot.baseCommit
        ? await applySavedLaneFiles(projectRoot, snapshot, lane.worktreePath)
        : { restored: true, warning: null };
      await finishLaneRestore(projectRoot, logger, snapshot, lane.id, files);
      if (!files.restored) {
        await rebindDeletedLaneSnapshot(projectRoot, snapshot, lane.id).catch((error) => {
          logger.warn("lane.deleted_snapshot.rebind_failed", { id: snapshot.id, laneId: lane.id, error: error instanceof Error ? error.message : String(error) });
        });
      }
      // The lane is back; so are the chats its delete put in Recently deleted.
      // A failure here never fails the restore: those chats stay listed.
      const chats = onDeletedLaneRestored
        ? await onDeletedLaneRestored({ fromLaneId: snapshot.laneId, toLaneId: lane.id }).catch((error: unknown) => {
            logger.warn("lane.deleted_restore.chats_failed", { id: snapshot.id, laneId: lane.id, error: error instanceof Error ? error.message : String(error) });
            return null;
          })
        : null;
      return {
        lane,
        branchName,
        restoredUncommitted: files.restored,
        warning: files.warning,
        extraBranches,
        ...(chats ? { reopenedChats: chats.reopened, chatsNotReopened: chats.failed } : {}),
      };
    },

    /** Stops the git checkout of a create, import or branch switch started with this operation id. */
    cancelGitWrite(args: CancelLaneGitWriteArgs): CancelLaneGitWriteResult {
      const operationId = typeof args?.operationId === "string" ? args.operationId.trim() : "";
      if (!operationId) throw new Error("operationId is required.");
      const cancelled = abortLaneGitWrite(`op:${operationId}`);
      if (cancelled) logger.info("lane.git_write.cancel_requested", { operationId });
      return { cancelled };
    },

    /**
     * "Push this branch?" before an ADE Cloud launch. The new computer clones
     * from GitHub, so a start branch only here can't be found there, and a
     * start "on this copy" leaves unpushed commits behind.
     */
    async cloudStartBranch(args: CloudStartBranchArgs = {}): Promise<CloudStartBranchCheck> {
      const start = args.branchRef ? null : (normalizeLaneStart(args.start) ?? getNewLaneDefaultsForCreate().start);
      const branch = args.branchRef
        ? branchNameForDelete(args.branchRef, "origin")
        : start?.from === "branch"
          ? plainLaneStartBranch(start.branch)
          : start?.from === "primary"
            ? branchNameForDelete(getActivePrimaryLane()?.branch_ref ?? "", "origin")
            : "";
      // The default branch is the one a clone checks out: always there.
      if (!branch) return { branch: null, onRemote: true, unpushedCommits: 0, push: false };
      const remote = await runGitWithGithubAuthFallback(
        ["ls-remote", "--heads", "origin", `refs/heads/${branch}`],
        { cwd: projectRoot, timeoutMs: 15_000 },
      );
      if (remote.exitCode !== 0) {
        throw new AdeExpectedError(`${BRAND.NAME} couldn't ask GitHub about ${branch}: ${(remote.stderr || remote.stdout).trim().split("\n").pop() ?? "no answer"}`, "user");
      }
      const onRemote = remote.stdout.trim().length > 0;
      const ahead = await runGit(["rev-list", "--count", `refs/heads/${branch}`, "--not", "--remotes"], { cwd: projectRoot, timeoutMs: 8_000 });
      const unpushedCommits = ahead.exitCode === 0 ? Number.parseInt(ahead.stdout.trim(), 10) || 0 : 0;
      const fromLocalCopy = Boolean(args.branchRef) || start?.on !== "remote";
      return { branch, onRemote, unpushedCommits, push: !onRemote || (fromLocalCopy && unpushedCommits > 0) };
    },

    /** Pushes the start branch to origin ("Push this branch?"), from any folder that shares the repository. */
    async pushCloudStartBranch(args: CloudStartBranchArgs = {}): Promise<CloudStartBranchCheck> {
      const before = await laneServiceApi.cloudStartBranch(args);
      if (!before.branch || !before.push) return before;
      const pushed = await runGitWithGithubAuthFallback(
        ["push", "origin", `refs/heads/${before.branch}:refs/heads/${before.branch}`],
        { cwd: projectRoot, timeoutMs: 120_000 },
      );
      if (pushed.exitCode !== 0) {
        throw new AdeExpectedError(`${BRAND.NAME} couldn't push ${before.branch}: ${(pushed.stderr || pushed.stdout).trim().split("\n").pop() ?? "no answer"}`, "user");
      }
      logger.info("lane.cloud_start_branch_pushed", { commits: before.unpushedCommits, wasOnRemote: before.onRemote });
      return await laneServiceApi.cloudStartBranch(args);
    },

    async getDeleteRisk(laneId: string): Promise<LaneDeleteRisk> {
      const row = getLaneRow(laneId);
      if (!row) throw new Error(`Lane not found: ${laneId}`);
      const worktreeExists = Boolean(row.worktree_path) && fs.existsSync(row.worktree_path);
      const worktreeUsable = worktreeExists && await isExpectedGitWorktreeRoot(row.worktree_path);
      let dirty = false;
      if (worktreeUsable) {
        dirty = await readWorktreeDirty(row.worktree_path, 6_000);
      }
      let hasUnpushedCommits = false;
      let unpushedCommitCount = 0;
      let remoteBranchExists = false;
      // Normalize the same way delete() does, so the risk the user confirms
      // against matches the branch the delete actually touches (a remote-shaped
      // ref like "origin/feature" must probe "feature").
      const riskBranchName = row.branch_ref ? branchNameForDelete(row.branch_ref, "origin") : "";
      if (riskBranchName) {
        const cwd = worktreeUsable ? row.worktree_path : projectRoot;
        const unpushed = await runGit(
          ["rev-list", "--count", riskBranchName, "--not", "--remotes"],
          { cwd, timeoutMs: 8_000 }
        );
        if (unpushed.exitCode === 0) {
          unpushedCommitCount = Number.parseInt(unpushed.stdout.trim(), 10) || 0;
          hasUnpushedCommits = unpushedCommitCount > 0;
        }
        const remoteCheck = await runGitWithGithubAuthFallback(
          ["ls-remote", "--heads", "origin", `refs/heads/${riskBranchName}`],
          { cwd: projectRoot, timeoutMs: 8_000 }
        );
        remoteBranchExists = remoteCheck.exitCode === 0 && remoteCheck.stdout.trim().length > 0;
      }
      const activeChatCount = teardownDeps?.agentChatService?.countActiveForLane(laneId) ?? 0;
      const activePtyCount = teardownDeps?.ptyService?.countActiveForLane(laneId) ?? 0;
      const activeWatcherCount = teardownDeps?.fileWatcherService?.countActiveForWorkspace(laneId) ?? 0;
      return {
        laneId,
        branchRef: row.branch_ref ?? null,
        dirty,
        hasUnpushedCommits,
        unpushedCommitCount,
        remoteBranchExists,
        activeChatCount,
        activePtyCount,
        activeWatcherCount,
        envInitialized: false
      };
    },

    /**
     * What runs in the lane on this machine right now: open chats, live
     * terminals (dev servers run in one) and file watchers. Cheap: no git, no
     * disk. Null until the chat and terminal services are wired, so a caller
     * deciding whether the lane is idle cannot mistake "not known yet" for 0.
     */
    getLiveWorkCounts(laneId: string): { activeChatCount: number; activePtyCount: number; activeWatcherCount: number } | null {
      if (!teardownDeps?.ptyService || !teardownDeps.agentChatService) return null;
      return {
        activeChatCount: teardownDeps.agentChatService.countActiveForLane(laneId),
        activePtyCount: teardownDeps.ptyService.countActiveForLane(laneId),
        activeWatcherCount: teardownDeps.fileWatcherService?.countActiveForWorkspace(laneId) ?? 0,
      };
    },

    /**
     * Whether the lane holds work that is on no remote, read now and uncached,
     * for `ade cloud push-work` before a cloud computer is freed. `dirty` is an
     * uncommitted or untracked file. `unpushedCommits` counts commits on the
     * branch, and on what the folder has checked out, that no remote-tracking
     * branch has: a lane whose branch is its base (the primary lane) is
     * measured against GitHub, not against itself. Commits whose changes are
     * already all in the remote's base branch count as saved: a branch that
     * was squash-merged and then deleted on GitHub has no tracking ref left,
     * but nothing on it would be lost. Throws when either count can't be
     * read, so "unreadable" is never taken for "nothing to save".
     */
    async readUnsavedWork(laneId: string): Promise<{ dirty: boolean; unpushedCommits: number }> {
      const row = getLaneRow(laneId);
      if (!row) throw new Error(`Lane not found: ${laneId}`);
      const hasFolder = Boolean(row.worktree_path) && fs.existsSync(row.worktree_path);
      if (hasFolder && !(await isExpectedGitWorktreeRoot(row.worktree_path))) {
        throw new Error(`The lane's folder is not the git worktree ${BRAND.NAME} expects.`);
      }
      const notOnRemotes = async (ref: string, cwd: string): Promise<number> => {
        const result = await runGit(["rev-list", "--count", ref, "--not", "--remotes"], { cwd, timeoutMs: UNSAVED_WORK_GIT_TIMEOUT_MS });
        if (result.exitCode === 0) return Number.parseInt(result.stdout.trim(), 10) || 0;
        // A branch that no longer exists holds no commits; any other failure is unreadable.
        if (ref.startsWith("refs/heads/")) {
          const exists = await runGit(["show-ref", "--verify", "--quiet", ref], { cwd, timeoutMs: UNSAVED_WORK_GIT_TIMEOUT_MS });
          if (exists.exitCode === 1) return 0;
        }
        const reason = result.timedOut ? "timed out" : result.stderr.trim().split(/\r?\n/, 1)[0] || `exit ${result.exitCode}`;
        throw new Error(`${BRAND.NAME} couldn't count the commits on ${ref} that GitHub doesn't have (${reason}).`);
      };
      // The remote's base branch, where a merged lane's changes landed.
      const baseOnRemote = async (cwd: string): Promise<string | null> => {
        const baseName = row.base_ref ? branchNameForDelete(row.base_ref, "origin") : "";
        for (const candidate of ["refs/remotes/origin/HEAD", ...(baseName ? [`refs/remotes/origin/${baseName}`] : [])]) {
          const found = await runGit(["rev-parse", "--verify", "--quiet", `${candidate}^{commit}`], { cwd, timeoutMs: UNSAVED_WORK_GIT_TIMEOUT_MS });
          if (found.exitCode === 0 && found.stdout.trim()) return found.stdout.trim();
        }
        return null;
      };
      // Merging `ref` into the base changes nothing: every change on it is already on GitHub.
      // Any failure (no base, a conflict, a git without `merge-tree --write-tree`) keeps the count.
      const changesAlreadyInBase = async (ref: string, cwd: string): Promise<boolean> => {
        const base = await baseOnRemote(cwd);
        if (!base) return false;
        const [merged, baseTree] = await Promise.all([
          runGit(["merge-tree", "--write-tree", base, ref], { cwd, timeoutMs: UNSAVED_WORK_GIT_TIMEOUT_MS }),
          runGit(["rev-parse", `${base}^{tree}`], { cwd, timeoutMs: UNSAVED_WORK_GIT_TIMEOUT_MS }),
        ]);
        if (merged.exitCode !== 0 || baseTree.exitCode !== 0) return false;
        const tree = merged.stdout.trim().split(/\r?\n/, 1)[0] ?? "";
        return tree.length > 0 && tree === baseTree.stdout.trim();
      };
      const unsavedCommits = async (ref: string, cwd: string): Promise<number> => {
        const count = await notOnRemotes(ref, cwd);
        return count > 0 && (await changesAlreadyInBase(ref, cwd)) ? 0 : count;
      };
      const branch = row.branch_ref ? branchNameForDelete(row.branch_ref, "origin") : "";
      const [dirtyAtStart, branchCommits, folderCommits] = await Promise.all([
        hasFolder ? readWorktreeDirty(row.worktree_path, UNSAVED_WORK_GIT_TIMEOUT_MS) : false,
        branch ? unsavedCommits(`refs/heads/${branch}`, projectRoot) : 0,
        hasFolder ? unsavedCommits("HEAD", row.worktree_path) : 0,
      ]);
      // The commit reads can take a while on a cold disk; a file changed
      // meanwhile shows in one more read of the tree after them.
      const dirty = dirtyAtStart || (hasFolder ? await readWorktreeDirty(row.worktree_path, UNSAVED_WORK_GIT_TIMEOUT_MS) : false);
      return { dirty, unpushedCommits: Math.max(branchCommits, folderCommits) };
    },

    /**
     * What the automatic archive rules need to decide whether a lane is done,
     * and nothing more: local git only, no `ls-remote` (a network round trip
     * with a GitHub sign-in fallback) and no folder measurement (a full walk
     * of `node_modules`). `getReclaimRisk` did both for every lane on every
     * scan only to read three of its answers.
     *
     * - `hasOwnCommits`: the branch moved since ADE created it (its reflog has
     *   a commit, merge, rebase or reset). A new lane sits on its base, so
     *   `merge-base --is-ancestor` calls it merged; it is not done. Without a
     *   reflog (expired, or never kept), its newest commit is newer than the
     *   lane.
     * - `prMerged`: ADE's PR record for the lane says merged. A squash merge
     *   never makes the branch an ancestor of its base.
     * - `mergedPrHasHead`: that merged PR's head is the branch's (and the
     *   folder's) commit, so nothing came after it.
     * - `lastCommitAtMs`: the branch's newest commit, so commits made outside
     *   ADE count as activity.
     */
    async getAutoArchiveFacts(laneId: string): Promise<LaneAutoArchiveFacts> {
      const row = getLaneRow(laneId);
      if (!row) throw new Error(`Lane not found: ${laneId}`);
      const worktreeUsable = Boolean(row.worktree_path) && fs.existsSync(row.worktree_path)
        && await isExpectedGitWorktreeRoot(row.worktree_path);
      const dirty = worktreeUsable ? await readWorktreeDirty(row.worktree_path, 6_000) : false;
      // What the folder has checked out may not be the lane's branch (a
      // detached HEAD, another branch): its commits on no remote count too.
      const headUnpushed = worktreeUsable
        ? runGit(["rev-list", "--count", "HEAD", "--not", "--remotes"], { cwd: row.worktree_path, timeoutMs: 8_000 })
          .then((result) => (result.exitCode === 0 ? Number.parseInt(result.stdout.trim(), 10) || 0 : 1), () => 1)
        : Promise.resolve(0);
      const branchName = row.branch_ref ? branchNameForDelete(row.branch_ref, "origin") : "";
      const pr = db.get<{ merged: number; open: number }>(
        `select
           coalesce(max(case when state = 'merged' then 1 else 0 end), 0) as merged,
           coalesce(max(case when state in ('open', 'draft') then 1 else 0 end), 0) as open
         from pull_requests
         where project_id = ? and lane_id = ? and detached_at is null`,
        [projectId, laneId],
      );
      const facts: LaneAutoArchiveFacts = {
        worktreeUsable,
        dirty,
        hasBranch: Boolean(branchName),
        hasOwnCommits: false,
        mergedIntoBase: false,
        unpushedCommitCount: 0,
        lastCommitAtMs: null,
        prMerged: Boolean(pr?.merged),
        prOpen: Boolean(pr?.open),
        mergedPrHasHead: false,
      };
      if (!branchName) {
        facts.unpushedCommitCount = await headUnpushed;
        return facts;
      }
      const ref = `refs/heads/${branchName}`;
      const [reflog, merged, unpushed] = await Promise.all([
        runGit(["reflog", "show", "-n", "200", "--format=%ct%x09%gs", ref, "--"], { cwd: projectRoot, timeoutMs: 8_000 }),
        runGit(["merge-base", "--is-ancestor", branchName, row.base_ref], { cwd: projectRoot, timeoutMs: 8_000 }),
        runGit(["rev-list", "--count", branchName, "--not", "--remotes"], { cwd: projectRoot, timeoutMs: 8_000 }),
      ]);
      facts.mergedIntoBase = merged.exitCode === 0;
      facts.unpushedCommitCount = unpushed.exitCode === 0 ? Number.parseInt(unpushed.stdout.trim(), 10) || 0 : 0;
      // Unreadable counts as unpushed work: a lane is archived only on proof.
      if (unpushed.exitCode !== 0) facts.unpushedCommitCount = 1;
      facts.unpushedCommitCount = Math.max(facts.unpushedCommitCount, await headUnpushed);
      if (facts.prMerged) {
        const mergedHeads = db.all<{ head_sha: string }>(
          `select head_sha from pull_requests
            where project_id = ? and lane_id = ? and detached_at is null and state = 'merged' and head_sha is not null`,
          [projectId, laneId],
        ).map((entry) => entry.head_sha.trim().toLowerCase()).filter((sha) => sha.length >= 7);
        if (mergedHeads.length > 0) {
          const [branchHead, folderHead] = await Promise.all([
            runGit(["rev-parse", "--verify", `${ref}^{commit}`], { cwd: projectRoot, timeoutMs: 8_000 }),
            worktreeUsable ? runGit(["rev-parse", "HEAD"], { cwd: row.worktree_path, timeoutMs: 8_000 }) : null,
          ]);
          const sha = branchHead.exitCode === 0 ? branchHead.stdout.trim().toLowerCase() : "";
          const folderSha = folderHead ? (folderHead.exitCode === 0 ? folderHead.stdout.trim().toLowerCase() : "") : sha;
          facts.mergedPrHasHead = Boolean(sha) && sha === folderSha && mergedHeads.some((head) => sha.startsWith(head));
        }
      }
      const entries = reflog.exitCode === 0
        ? reflog.stdout.split(/\r?\n/).map((line) => line.trim()).filter(Boolean)
        : [];
      const headSeconds = entries.length > 0 ? Number.parseInt(entries[0]!.split("\t")[0] ?? "", 10) : Number.NaN;
      if (Number.isFinite(headSeconds)) {
        facts.lastCommitAtMs = headSeconds * 1000;
      } else {
        const head = await runGit(["log", "-1", "--format=%ct", branchName, "--"], { cwd: projectRoot, timeoutMs: 8_000 });
        const seconds = head.exitCode === 0 ? Number.parseInt(head.stdout.trim(), 10) : Number.NaN;
        facts.lastCommitAtMs = Number.isFinite(seconds) ? seconds * 1000 : null;
      }
      // Reflog subjects: "branch: Created from main", "commit: ...",
      // "commit (amend): ...", "merge ...", "rebase ...", "reset: ...",
      // "pull: ...", "cherry-pick: ...". Anything but the creation (or a
      // rename) is the branch moving.
      // `git branch -m` (naming an auto-create lane, Rename branch) logs
      // "Branch: renamed …": a rename moves no commit either.
      const moved = entries.some((entry) => {
        const subject = entry.slice(entry.indexOf("\t") + 1);
        return !/^branch: (?:Created from |Reset to |renamed )/i.test(subject);
      });
      if (entries.length > 0) {
        facts.hasOwnCommits = moved;
      } else {
        const createdMs = Date.parse(row.created_at);
        facts.hasOwnCommits = facts.lastCommitAtMs != null && Number.isFinite(createdMs) && facts.lastCommitAtMs > createdMs;
      }
      return facts;
    },

    getLaneWorktreePath(laneId: string): string {
      const row = getLaneRow(laneId);
      if (!row) throw new Error(`Lane not found: ${laneId}`);
      return row.worktree_path;
    },

    getLeftoverWorktree(laneId: string): LaneDeleteLeftoverWorktree | null {
      const leftover = leftoverWorktreeByLaneId.get(laneId);
      if (!leftover) return null;
      return { path: leftover.path, canDelete: leftover.canDelete, laneName: leftover.laneName };
    },

    /**
     * Removes the external directory a finished delete left on disk.
     * Refuses the project root, a symlink, and a path Git has registered again.
     */
    async deleteLeftoverWorktree(laneId: string): Promise<{ removed: boolean }> {
      if (!leftoverWorktreeByLaneId.has(laneId)) {
        // The map is read once per process; another DAEX process on this
        // project (the brain, the desktop) may have written the entry since.
        loadLeftoverWorktrees();
      }
      const leftover = leftoverWorktreeByLaneId.get(laneId);
      if (!leftover) {
        // Nothing is waiting to be deleted any more (handled elsewhere, or
        // already gone): the dialog has nothing left to do, so it closes.
        logger.info("lane.leftover_worktree_not_waiting", { laneId });
        return { removed: false };
      }
      if (!leftover.canDelete) {
        throw new Error(`${BRAND.NAME} will not remove a lane folder through a symbolic link.`);
      }
      const targetPath = normAbs(leftover.path);
      if (protectedRootPaths.has(targetPath) || protectedRootPaths.has(canonicalPath(targetPath))) {
        throw new Error(`${BRAND.NAME} will not remove the project's own folder.`);
      }
      if (await isSymbolicLinkPath(targetPath)) {
        throw new Error(`${BRAND.NAME} will not remove a lane folder through a symbolic link.`);
      }
      if (await isExpectedGitWorktreeRoot(targetPath)) {
        throw new Error("That folder is a Git worktree again. Remove it from the lane that owns it.");
      }
      const worktrees = await listGitWorktrees();
      const canonicalTarget = canonicalPath(targetPath);
      const stillRegistered = worktrees.some((worktree) =>
        !worktree.isBare && (
          worktree.path === targetPath || canonicalPath(worktree.path) === canonicalTarget
        )
      );
      if (stillRegistered) {
        throw new Error("Git still has this folder registered as a worktree.");
      }
      if (!fs.existsSync(targetPath)) {
        leftoverWorktreeByLaneId.delete(laneId);
        persistLeftoverWorktrees();
        return { removed: false };
      }
      if (leftover.dev !== null && leftover.ino !== null) {
        const stat = await fs.promises.lstat(targetPath);
        if (stat.dev !== leftover.dev || stat.ino !== leftover.ino || !stat.isDirectory()) {
          throw new Error("That folder was replaced after the lane was deleted.");
        }
      }
      if (leftover.tokenName && leftover.token) {
        const tokenPath = path.join(targetPath, leftover.tokenName);
        let contents = "";
        try {
          const tokenStat = await fs.promises.lstat(tokenPath);
          if (tokenStat.isSymbolicLink() || !tokenStat.isFile()) {
            throw new Error("token is not a file");
          }
          contents = await fs.promises.readFile(tokenPath, "utf8");
        } catch {
          throw new Error("That folder was replaced after the lane was deleted.");
        }
        if (contents !== leftover.token) {
          throw new Error("That folder was replaced after the lane was deleted.");
        }
      }
      // Same Windows lock retries as a lane delete: the files left behind are
      // often the ones an AV scan or indexer was holding a moment ago.
      try {
        await removeWorktreeDirectoryWithRecovery(targetPath);
      } catch (error) {
        // A removal that stops partway has usually taken the token with it,
        // and without the token every retry reads as "folder was replaced"
        // and is refused for good. The folder is still the one verified above
        // (same device and inode), so put the token back for the retry.
        if (leftover.tokenName && leftover.token && leftover.dev !== null && leftover.ino !== null) {
          try {
            const stat = await fs.promises.lstat(targetPath);
            if (stat.isDirectory() && stat.dev === leftover.dev && stat.ino === leftover.ino) {
              await fs.promises.writeFile(path.join(targetPath, leftover.tokenName), leftover.token);
            }
          } catch {
            // The folder is gone or unreadable; the retry reports which.
          }
        }
        throw error;
      }
      leftoverWorktreeByLaneId.delete(laneId);
      persistLeftoverWorktrees();
      return { removed: true };
    },

    /**
     * Which lane's worktree contains this path — the reverse of
     * `getLaneWorktreePath`, and synchronous because its callers are.
     *
     * A caller that names no lane is not necessarily anonymous: an agent
     * standing inside a lane worktree has said which lane it means, and the
     * longest containing worktree is the answer. Longest wins because a lane
     * can be nested inside another lane's tree.
     *
     * This exists because guessing was worse. An `ade apple` call from a shell
     * with no `ADE_LANE_ID` — every OpenCode agent has one, since a shared
     * `opencode serve` cannot carry a per-chat environment — used to fall back
     * to "whichever single lane is running something", and filed one agent's
     * screenshot into an unrelated lane's proof drawer.
     */
    getLaneIdForPath(absolutePath: string): string | null {
      if (!absolutePath) return null;
      // Both sides go through realpath: a shell's cwd is the physical path,
      // while a lane row may hold a symlinked spelling of the same folder.
      const candidate = stablePathThroughExistingAncestor(absolutePath);
      const rows = db.all<Pick<LaneRow, "id" | "worktree_path">>(
        "select id, worktree_path from lanes where project_id = ? and archived_at is null",
        [projectId],
      );
      let best: { id: string; length: number } | null = null;
      for (const row of rows) {
        if (!row.worktree_path) continue;
        const root = stablePathThroughExistingAncestor(row.worktree_path);
        if (!isPathInside(candidate, root)) continue;
        const length = pathKey(root).length;
        if (!best || length > best.length) best = { id: row.id, length };
      }
      return best?.id ?? null;
    },

    /**
     * The live (non-archived) lane row with this id, or null. The chat-launch
     * service uses it to adopt a lane whose create finished inserting the row
     * but never returned (ADE restarted mid-checkout).
     */
    findLaneIdentity(laneId: string): { id: string; name: string; branchRef: string; baseRef: string; worktreePath: string } | null {
      const row = getLaneRow(laneId);
      if (!row || row.status === "archived") return null;
      return { id: row.id, name: row.name, branchRef: row.branch_ref, baseRef: row.base_ref, worktreePath: row.worktree_path };
    },

    /**
     * Throws the one-lane refusal (`CloudComputerLaneLimitError`) when this
     * is an ADE Cloud computer that already holds a lane. A cheap read for a
     * caller that is about to ask for a new lane here (a chat launch, the
     * destination check of a hand-off), so the person gets the answer before
     * any work starts. `create` and `importBranch` check again on their own.
     */
    assertRoomForNewLane(): void {
      assertCloudComputerHasRoomForLane();
    },

    getLaneBaseAndBranch(laneId: string): { baseRef: string; branchRef: string; worktreePath: string; laneType: LaneType; linearIssue: LaneLinearIssue | null } {
      const row = getLaneRow(laneId);
      if (!row) throw new Error(`Lane not found: ${laneId}`);
      return {
        baseRef: row.base_ref,
        branchRef: row.branch_ref,
        worktreePath: row.worktree_path,
        laneType: row.lane_type,
        linearIssue: getLaneLinearIssue(laneId),
      };
    },

    /**
     * Late-bind a best-effort hook fired after a worktree lane is created. Used
     * by the PR service to auto-map an existing open PR on the new lane's branch.
     */
    setOnWorktreeLaneCreated(hook: ((lane: LaneSummary) => void | Promise<void>) | null): void {
      onWorktreeLaneCreated = hook ?? null;
    },

    /**
     * Late-bind the project's new-lane settings (defaults and templates) and
     * the check that a template id exists, which needs the template service.
     */
    setNewLaneSettingsStore(
      store: NewLaneSettingsStore | null,
      options: { validateTemplateId?: ((templateId: string) => void) | null } = {},
    ): void {
      newLaneSettings = store;
      validateNewLaneTemplateId = options.validateTemplateId ?? null;
      // The first settings read needs git's user.name: a `{user}` pattern
      // renders it, and Settings offers "Your name" only once it is known.
      void readGitUserName();
    },

    /**
     * How new lanes start in this project when the caller picks nothing:
     * Auto-create lane, `ade lanes create` with no flags, and the New lane
     * dialog's first choice all read this.
     */
    getNewLaneDefaults: branchNamingApi.getNewLaneDefaults,

    /** The project's default branch, e.g. `main`. */
    getDefaultBranch(): string {
      return branchNameFromLaneRef(defaultBaseRef) || defaultBaseRef;
    },

    /**
     * The branch a lane compares against for ahead/behind, conflicts, rebases
     * and a new PR's base: its open PR's base branch, else the project's
     * default branch. The default branch for an unknown lane.
     */
    getCompareBase(laneId: string): string {
      const defaultBranch = branchNameFromLaneRef(defaultBaseRef) || defaultBaseRef;
      const row = getLaneRow(laneId);
      if (!row) return defaultBranch;
      return branchNameFromLaneRef(compareBaseForRow(row)) || defaultBranch;
    },

    setNewLaneDefaults: branchNamingApi.setNewLaneDefaults,
    setComputerBranchNames: branchNamingApi.setComputerBranchNames,

    checkBranchName: branchNamingApi.checkBranchName,

    /**
     * A lane's worktree is on, or has visited, branches other than the one the
     * lane records — usually an agent cutting a follow-up PR branch. The PR
     * service links the PRs opened from them. Late-bound for the same reason
     * as `setOnWorktreeLaneCreated`.
     */
    setOnBranchHistoryObserved(hook: ((args: { laneId: string; branchRefs: string[] }) => void) | null): void {
      branchHistory.setOnObserved(hook);
    },

    /**
     * Late-bind the environment teardown run when a lane is archived (Docker
     * Compose `down`). Wired by the host once `laneEnvironmentService` exists.
     */
    setOnLaneArchivedEnvTeardown(hook: ((laneId: string) => Promise<void>) | null): void {
      onLaneArchivedEnvTeardown = hook ?? null;
    },

    /**
     * Late-bind the step that reopens a restored lane's chats into it. Wired
     * by the host once the chat service exists.
     */
    setOnDeletedLaneRestored(hook: typeof onDeletedLaneRestored): void {
      onDeletedLaneRestored = hook ?? null;
    },


    updateBranchRef(laneId: string, branchRef: string): void {
      const row = getLaneRow(laneId);
      db.run("begin");
      try {
        if (row) {
          upsertBranchProfileForRow(row, {
            branchRef,
            baseRef: row.base_ref,
            lastCheckedOutAt: new Date().toISOString(),
          });
        }
        db.run("update lanes set branch_ref = ? where id = ? and project_id = ?", [branchRef, laneId, projectId]);
        db.run("commit");
      } catch (error) {
        try {
          db.run("rollback");
        } catch {
          // Preserve the original persistence failure.
        }
        throw error;
      }
      invalidateLaneListCache();
      const updated = getLaneRow(laneId);
      if (updated) {
        broadcastLifecycleEvent({
          type: "lane-branch-updated",
          laneId,
          laneName: updated.name,
          color: updated.color,
        });
      }
    },

    invalidateCache(): void {
      invalidateLaneListCache();
    },

    getFilesWorkspaces(): Array<{
      id: string;
      kind: LaneType;
      laneId: string | null;
      name: string;
      branchRef: string;
      rootPath: string;
      isReadOnlyByDefault: boolean;
    }> {
      const rows = getAllLaneRows(false);
      return rows.map((row) => ({
        id: row.id,
        kind: row.lane_type,
        laneId: row.id,
        name: row.name,
        branchRef: row.branch_ref,
        rootPath: row.worktree_path,
        // Edit-protection no longer gates file editing; workspaces are always editable.
        isReadOnlyByDefault: false
      }));
    },

    resolveWorkspaceById(workspaceId: string): {
      id: string;
      kind: LaneType;
      laneId: string | null;
      name: string;
      branchRef: string;
      rootPath: string;
      isReadOnlyByDefault: boolean;
    } {
      const row = getLaneRow(workspaceId);
      if (!row) throw new AdeExpectedError(`Workspace not found: ${workspaceId}`, "user");
      return {
        id: row.id,
        kind: row.lane_type,
        laneId: row.id,
        name: row.name,
        branchRef: row.branch_ref,
        rootPath: row.worktree_path,
        // Edit-protection no longer gates file editing; workspaces are always editable.
        isReadOnlyByDefault: false
      };
    },

  };

  return laneServiceApi;
}
