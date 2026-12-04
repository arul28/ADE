import type { AgentChatSessionSummary } from "./chat";
import type { OpenProjectBinding } from "./core";
import type { LaneEnvInitProgress } from "./config";
import type { ConflictOverlap, ConflictStatus } from "./conflicts";
import type { LaneJiraIssue } from "./jira";
import type { LinearPriorityLabel } from "./linearSync";
import type {
  DiffChanges,
  GitCommitSummary,
  GitConflictState,
  GitStashSummary,
  GitUpstreamSyncStatus,
} from "./git";
import type { TerminalSessionSummary } from "./sessions";
import type { LaneStart, NewLaneDefaults } from "../laneStart";

// ---------------------------------------------------------------------------
// Lane types
// ---------------------------------------------------------------------------

export type LaneType = "primary" | "worktree" | "attached";

export type LaneStatus = {
  dirty: boolean;
  ahead: number;
  behind: number;
  /** The ref `ahead` and `behind` count against: the base branch, or `origin/<base>` when the local copy only trails it. */
  comparedTo?: string;
  /** Commits the remote tracking branch is ahead of local (0 = in sync, -1 = no upstream) */
  remoteBehind: number;
  /** Number of changed worktree entries, including untracked files. */
  changedFileCount?: number;
  /** Number of changed entries with index/staged changes. */
  staged?: number;
  /** Number of changed entries with worktree/unstaged changes. */
  unstaged?: number;
  /** Number of untracked entries. */
  untracked?: number;
  /** ISO-8601 timestamp of the current branch tip, or null for an empty repo. */
  lastCommitAt?: string | null;
  /** Number of tracked files in the worktree, or null when not measured. */
  trackedFileCount?: number | null;
  /** true when the worktree is stuck in an interrupted rebase (rebase-merge / rebase-apply dir exists) */
  rebaseInProgress: boolean;
  /**
   * Branch the worktree's HEAD actually points at, read live during the status
   * refresh. Absent when status was not computed; `null` on a detached HEAD.
   */
  headBranchRef?: string | null;
  /**
   * Why HEAD left the recorded branch, measured during the same refresh and
   * only while drift exists. Absent means no drift (or `switched`).
   */
  branchDriftKind?: LaneBranchDriftKind | null;
  /**
   * The branch `ahead`/`behind` are counted against: the open PR's base
   * branch, else the project's default branch. The primary lane uses its
   * upstream branch name.
   */
  compareBase?: string;
};

/**
 * Why the worktree's HEAD is not on the lane's recorded branch. `switched` is
 * the default any reader must assume when the kind is not carried; `renamed`
 * and `missing` mean the recorded branch cannot be checked out any more, so
 * the only way forward is moving the lane to the branch HEAD is on.
 */
export type LaneBranchDriftKind = "switched" | "renamed" | "missing";

/**
 * Set when the lane worktree's live HEAD no longer matches `lanes.branch_ref`
 * (someone ran `git checkout` inside the worktree). Both refs are plain branch
 * names, `refs/heads/` and `origin/` stripped.
 */
export type LaneBranchDrift = {
  /** What ADE recorded for the lane and still advertises. */
  expectedBranchRef: string;
  /** What the worktree is actually on right now. */
  headBranchRef: string;
  /**
   * Absent when the recorded branch still exists and HEAD simply moved to
   * another branch (the historical `switched` case). Present only for
   * `renamed` / `missing`, where `switch-back` is no longer possible.
   */
  kind?: Exclude<LaneBranchDriftKind, "switched">;
};

export type LaneBranchDriftResolution =
  /**
   * Restore the worktree to `expectedBranchRef`; refuses if the tree is dirty,
   * and is impossible once that branch was renamed or deleted (`kind`).
   */
  | "switch-back"
  /** Re-point the lane at `headBranchRef`. The worktree is already on it. */
  | "keep-head";

export type ResolveLaneBranchDriftArgs = {
  laneId: string;
  resolution: LaneBranchDriftResolution;
  /** Required for `keep-head`; guards against acting on a stale drift reading. */
  expectedHeadBranchRef?: string;
  /** `switch-back` only: proceed even though sessions/processes are running. */
  acknowledgeActiveWork?: boolean;
};

/** Why ADE did or did not adopt the branch an agent switched its lane to. */
export type AdoptAgentBranchSwitchResult =
  | { adopted: true; previousBranchRef: string; branchRef: string }
  | {
      adopted: false;
      reason:
        | "no_drift"
        | "primary_lane"
        | "branch_moved_before_turn"
        | "old_branch_has_unpushed_commits"
        | "branch_owned_by_other_lane"
        | "unavailable";
    };

export type ResolveLaneBranchDriftResult = {
  lane: LaneSummary;
  resolution: LaneBranchDriftResolution;
  previousBranchRef: string;
  branchRef: string;
  /** Always null: adopting a branch never renames the lane. Still sent for older readers. */
  previousLaneName: null;
  laneName: string;
};

export type DeviceMarker = {
  deviceId: string;
  displayName: string;
  platform: string;
};

/**
 * Who made a lane: the person (the app, the phone, the web client), an agent
 * (a chat or CLI that ran `daex lanes create` or `daex new chat`, or an
 * agent tool), an automation, or the `daex` CLI run by hand. Recorded once,
 * at creation, in the lane's row (`lanes.created_by_json`); a lane adopted
 * from a worktree made outside DAEX, and every lane made before this was
 * recorded, has none.
 */
export type LaneCreatorKind = "person" | "agent" | "automation" | "cli";

export type LaneCreator = {
  kind: LaneCreatorKind;
  /** The agent chat's title or the automation's name; null when there is none. */
  label?: string | null;
  /** An agent's chat session. */
  chatSessionId?: string | null;
  /** An agent's provider (`claude`, `codex`, …), when known. */
  provider?: string | null;
};

export type LaneSummary = {
  id: string;
  name: string;
  description?: string | null;
  laneType: LaneType;
  baseRef: string;
  branchRef: string;
  worktreePath: string;
  worktreeAvailable?: boolean;
  attachedRootPath?: string | null;
  /** Set only on the summary `create` returns: how the lane started. */
  createdFrom?: LaneCreatedFrom | null;
  /** Who made the lane; null or absent when unknown (and from older hosts). */
  createdBy?: LaneCreator | null;
  isEditProtected: boolean;
  status: LaneStatus;
  /** Non-null when the worktree HEAD has drifted off `branchRef`. */
  branchDrift?: LaneBranchDrift | null;
  color: string | null;
  /** User-selected emoji identity. Older hosts omit this field. */
  emoji?: string | null;
  /** Legacy icon value retained for older clients and peers. */
  icon: LaneIcon | null;
  tags: string[];
  folder?: string | null;
  createdAt: string;
  archivedAt?: string | null;
  /** ISO-8601 timestamp of the current branch tip, or null for an empty repo. */
  lastCommitAt?: string | null;
  /** Tracked files in this lane's worktree, counted during status refresh. */
  trackedFileCount?: number | null;
  devicesOpen?: DeviceMarker[];
  activeBranchProfile?: LaneBranchProfile | null;
  linearIssue?: LaneLinearIssue | null;
  linearIssueLinks?: LaneLinearIssueLink[];
  githubIssueLinks?: LaneGitHubIssueLink[];
  jiraIssueLinks?: LaneJiraIssueLink[];
};

export type LaneLinearIssue = {
  id: string;
  identifier: string;
  title: string;
  description?: string | null;
  url: string | null;
  projectId: string;
  projectSlug: string;
  projectName?: string | null;
  teamId: string;
  teamKey: string;
  teamName?: string | null;
  stateId: string;
  stateName: string;
  stateType: string;
  priority: number;
  priorityLabel: LinearPriorityLabel;
  labels: string[];
  assigneeId: string | null;
  assigneeName: string | null;
  creatorId?: string | null;
  creatorName?: string | null;
  dueDate?: string | null;
  estimate?: number | null;
  branchName?: string | null;
  createdAt: string;
  updatedAt: string;
  /**
   * The last change someone made to the issue in Linear after the lane linked
   * it (kept live from Linear's webhooks). `moved_back` = the issue left a
   * finished or started state for an earlier one.
   */
  remoteChange?: {
    kind: "moved_back" | "completed" | "canceled" | "state" | "assigned";
    at: string;
    from: string | null;
    to: string;
    by: string | null;
  } | null;
};

/** A change made in Linear, applied to every lane copy of the issue. */
export type LinearIssueSnapshotPatch = {
  id: string;
  title?: string | null;
  stateId?: string | null;
  stateName?: string | null;
  stateType?: string | null;
  assigneeId?: string | null;
  assigneeName?: string | null;
  priority?: number | null;
  priorityLabel?: LaneLinearIssue["priorityLabel"] | null;
  updatedAt?: string | null;
  actorName?: string | null;
};

export type LaneLinearIssueLinkRole = "primary" | "worked" | "referenced" | "inferred";

export type LaneLinearIssueLinkSource =
  | "lane_create"
  | "lane_link"
  | "chat_attach"
  | "linear_open_issue"
  | "commit"
  | "pr_body"
  | "manual";

export type LaneLinearIssueLink = {
  id: string;
  laneId: string;
  issue: LaneLinearIssue;
  role: LaneLinearIssueLinkRole;
  source: LaneLinearIssueLinkSource;
  includeInPr: boolean;
  closeOnMerge: boolean;
  evidence?: {
    chatSessionId?: string | null;
    commitSha?: string | null;
    prId?: string | null;
  } | null;
  createdAt: string;
  updatedAt: string;
};

/**
 * Session-scoped Linear issue link. Lets a chat (`claude_sessions`) or CLI
 * session (`terminal_sessions`) attach a Linear issue even when it has no lane
 * (standalone chats, `ade chat` sessions). When the session belongs to a lane,
 * `laneId` mirrors it and the link is also written into `lane_linear_issue_links`
 * (source `chat_attach`) so PR-open closeout can fan out from session → lane.
 * Reuses `LaneLinearIssueLinkRole` / `LaneLinearIssueLinkSource` so chat, CLI,
 * and lane links share the same role/source vocabulary.
 */
export type SessionLinearIssueLink = {
  id: string;
  sessionId: string;
  laneId: string | null;
  issue: LaneLinearIssue;
  role: LaneLinearIssueLinkRole;
  source: LaneLinearIssueLinkSource;
  includeInPr: boolean;
  closeOnMerge: boolean;
  evidence?: {
    chatSessionId?: string | null;
    commitSha?: string | null;
    prId?: string | null;
  } | null;
  createdAt: string;
  updatedAt: string;
};

export type LaneGitHubIssue = {
  id: string;
  number: number;
  owner: string;
  repo: string;
  title: string;
  body?: string | null;
  url: string;
  state: "open" | "closed";
  stateReason?: string | null;
  labels: string[];
  assignees: string[];
  authorLogin?: string | null;
  createdAt: string;
  updatedAt: string;
};

export type LaneGitHubIssueLink = {
  id: string;
  laneId: string;
  issue: LaneGitHubIssue;
  role: LaneLinearIssueLinkRole;
  source: LaneLinearIssueLinkSource;
  includeInPr: boolean;
  closeOnMerge: boolean;
  evidence?: SessionLinearIssueLink["evidence"] | null;
  createdAt: string;
  updatedAt: string;
};

export type LaneJiraIssueLink = {
  id: string;
  laneId: string;
  issue: LaneJiraIssue;
  role: LaneLinearIssueLinkRole;
  source: LaneLinearIssueLinkSource;
  includeInPr: boolean;
  closeOnMerge: boolean;
  evidence?: SessionLinearIssueLink["evidence"] | null;
  createdAt: string;
  updatedAt: string;
};

export type SessionGitHubIssueLink = {
  id: string;
  sessionId: string;
  laneId: string | null;
  issue: LaneGitHubIssue;
  role: LaneLinearIssueLinkRole;
  source: LaneLinearIssueLinkSource;
  includeInPr: boolean;
  closeOnMerge: boolean;
  evidence?: SessionLinearIssueLink["evidence"] | null;
  createdAt: string;
  updatedAt: string;
};

export type SessionJiraIssueLink = {
  id: string;
  sessionId: string;
  laneId: string | null;
  issue: LaneJiraIssue;
  role: LaneLinearIssueLinkRole;
  source: LaneLinearIssueLinkSource;
  includeInPr: boolean;
  closeOnMerge: boolean;
  evidence?: SessionLinearIssueLink["evidence"] | null;
  createdAt: string;
  updatedAt: string;
};

export type LaneBranchProfile = {
  id: string;
  laneId: string;
  branchRef: string;
  baseRef: string;
  sourceBranchRef: string | null;
  createdAt: string;
  updatedAt: string;
  lastCheckedOutAt: string | null;
};

export type LaneRuntimeBucket = "running" | "awaiting-input" | "ended" | "none";

export type LaneRuntimeSummary = {
  bucket: LaneRuntimeBucket;
  runningCount: number;
  awaitingInputCount: number;
  /** Exact pending input requests from chat sessions; excludes idle CLI heuristics. */
  pendingInputCount?: number;
  endedCount: number;
  sessionCount: number;
};

export type LaneStateSnapshotSummary = {
  laneId: string;
  agentSummary: Record<string, unknown> | null;
  updatedAt: string | null;
};

export type LaneListSnapshot = {
  lane: LaneSummary;
  runtime: LaneRuntimeSummary;
  conflictStatus: ConflictStatus | null;
  stateSnapshot: LaneStateSnapshotSummary | null;
  /**
   * @deprecated Wire compatibility only — always `false`, read by nothing.
   * There is no adopt operation left: every worktree is an ordinary lane. But
   * shipped iOS builds decode `LaneListSnapshot` with this as a NON-optional
   * `Bool`, and the host updates before the phone does, so an emitter that
   * drops the key blanks the lane list on every not-yet-updated device.
   * Required, despite being dead weight for every reader: this field has been
   * dropped twice, and as an optional it typechecks clean when an emitter
   * forgets it, then vanishes silently from the JSON. Required makes the
   * compiler the guard rather than a test someone has to remember to write.
   * Fixtures pay one line for that. Removable once the minimum supported iOS
   * build decodes it as optional — check the OLDEST build still in the field,
   * not `main`.
   */
  adoptableAttached: boolean;
};

export type LaneDetailPayload = {
  lane: LaneSummary;
  runtime: LaneRuntimeSummary;
  stateSnapshot: LaneStateSnapshotSummary | null;
  conflictStatus: ConflictStatus | null;
  overlaps: ConflictOverlap[];
  syncStatus: GitUpstreamSyncStatus | null;
  conflictState: GitConflictState | null;
  recentCommits: GitCommitSummary[];
  diffChanges: DiffChanges | null;
  stashes: GitStashSummary[];
  envInitProgress: LaneEnvInitProgress | null;
  sessions: TerminalSessionSummary[];
  chatSessions: AgentChatSessionSummary[];
  signature?: string;
  notModified?: boolean;
};

export type LaneIcon = "star" | "flag" | "bolt" | "shield" | "tag" | null;

export type ListLanesArgs = {
  includeArchived?: boolean;
  includeStatus?: boolean;
  includeConflictStatus?: boolean;
};

export type CreateLaneArgs = {
  name: string;
  description?: string;
  /**
   * Where the new branch starts and what it brings along. Omitted: the
   * project's saved new-lane defaults (`getNewLaneDefaults`).
   */
  start?: LaneStart | null;
  branchName?: string;
  /**
   * An auto-create lane: the brain names the branch with a placeholder
   * (`<prefix><8 hex>`) that the lane's AI naming replaces. Ignored when
   * `branchName` is set.
   */
  autoNamedBranch?: boolean;
  /**
   * Values for the branch pattern's custom variables (`{version}` → `v1.6.0`),
   * used when `branchName` is not set. Values not given come from the
   * project's `branchVars` config (fixed, issue, defaults).
   */
  branchVars?: Record<string, string> | null;
  /**
   * An exact commit or ref to start from (e.g. "create a lane at this commit"
   * in History). Wins over `start`.
   */
  startPoint?: string;
  linearIssue?: LaneLinearIssue | null;
  /** A GitHub issue the lane is for: linked to the lane itself, so its PR says "Closes #N". */
  githubIssue?: LaneGitHubIssue | null;
  /** A Jira issue the lane is for; linked to the lane itself for PR references. */
  jiraIssue?: LaneJiraIssue | null;
  /**
   * A caller-chosen id (a UUID) for this run. Passing it to `cancelGitWrite`
   * stops the git checkout while it runs.
   */
  operationId?: string;
  /** Who is making the lane (`LaneCreator`); omitted is unknown. */
  createdBy?: LaneCreator | null;
};

export type ImportBranchLaneArgs = {
  branchRef: string;
  name?: string;
  description?: string;
  baseBranch?: string;
  /** Who is making the lane (`LaneCreator`); omitted is unknown. */
  createdBy?: LaneCreator | null;
  /**
   * A caller-chosen id (a UUID) for this run. Passing it to `cancelGitWrite`
   * stops the git checkout while it runs.
   */
  operationId?: string;
  /** False: never push the branch to make its upstream (a lane from a saved ADE Cloud backup). Default true. */
  publishUpstream?: boolean;
};

export type CancelLaneGitWriteArgs = { operationId: string };

export type CancelLaneGitWriteResult = {
  /** False when no git write with this id is running (it finished, or never started). */
  cancelled: boolean;
};

export type LaneBranchSwitchMode = "existing" | "create";

export type LaneBranchActiveWorkItem = {
  id: string;
  /** `chat`: an agent chat. `cli`: an agent CLI in a terminal. `terminal`: a shell. */
  kind: "chat" | "cli" | "terminal";
  /** The session's tool type (`claude`, `codex-chat`, `shell`…), for its icon; null when unknown. */
  toolType?: string | null;
  title: string;
  status: string;
};

export type LaneBranchSwitchArgs = {
  laneId: string;
  branchName: string;
  mode?: LaneBranchSwitchMode;
  startPoint?: string;
  baseRef?: string;
  acknowledgeActiveWork?: boolean;
  /**
   * A caller-chosen id (a UUID) for this run. Passing it to `cancelGitWrite`
   * stops the git checkout while it runs.
   */
  operationId?: string;
};

export type LaneBranchSwitchPreview = {
  laneId: string;
  currentBranchRef: string;
  targetBranchRef: string;
  mode: LaneBranchSwitchMode;
  dirty: boolean;
  duplicateLaneId: string | null;
  duplicateLaneName: string | null;
  activeWork: LaneBranchActiveWorkItem[];
  targetProfile: LaneBranchProfile | null;
};

export type LaneBranchSwitchResult = {
  lane: LaneSummary;
  previousBranchRef: string;
  activeWork: LaneBranchActiveWorkItem[];
};

export type RenameLaneArgs = {
  laneId: string;
  name: string;
};

export type UpdateLaneAppearanceArgs = {
  laneId: string;
  color?: string | null;
  emoji?: string | null;
  /** @deprecated Kept for calls from older agents and peers. */
  icon?: LaneIcon;
  tags?: string[] | null;
};

export type ArchiveLaneArgs = {
  laneId: string;
};

export type LaneReclaimBlockReason =
  | "primary_lane"
  | "attached_lane"
  | "worktree_outside_managed_root"
  | "worktree_not_registered"
  | "symlink_path"
  | "active_work"
  | "dirty_worktree"
  | "unmerged_work";

export type LaneReclaimRisk = LaneDeleteRisk & {
  laneName: string;
  worktreePath: string;
  worktreeBytes: number;
  generatedBytes: number;
  reclaimableBytes: number;
  worktreeAvailable: boolean;
  /**
   * The folder is what an earlier removal left: git no longer lists it as a
   * worktree, it is this lane's own folder inside ADE's worktrees folder, and
   * its git metadata is gone. Reclaim finishes removing it.
   */
  finishRemoval?: boolean;
  blockedReasons: Array<{
    code: LaneReclaimBlockReason;
    message: string;
    disposition: "blocked" | "confirmation_required";
  }>;
  lastFailure: string | null;
  retryCount: number;
};

export type ArchiveAndReclaimLaneArgs = {
  laneId: string;
  /** Required for every reclaim so a stale or accidental action cannot remove files. */
  confirmation: "RECLAIM";
  /** Allows confirmed removal of uncommitted files. Never used by scheduled cleanup. */
  forceDirty?: boolean;
};

export type ArchiveAndReclaimLaneResult = {
  laneId: string;
  reclaimedBytes: number;
  worktreeRemoved: boolean;
  generatedDataRemoved: boolean;
  /**
   * Files in the folder were still in use, so nothing was removed. The lane is
   * archived and ADE tries the removal again on its own. Absent on older builds.
   */
  keptForRetry?: boolean;
  warnings: string[];
};

export type RestoreLaneResult = {
  lane: LaneSummary;
  worktreeRecreated: boolean;
  setupWarning?: string | null;
  /**
   * The uncommitted files freeing up space had discarded (and ADE kept), when
   * restoring the lane tried to put them back. `restored: false` leaves them
   * in Recently deleted.
   */
  restoredFiles?: RestoredLaneFiles | null;
};

export type RestoredLaneFiles = {
  restored: boolean;
  /** Why the files did not come back, when they did not. */
  warning: string | null;
};

/**
 * Outcome of `laneService.recreateMissingWorktree`. `recreated: false` with no
 * `reason` means the folder was already there and nothing was touched.
 */
export type RecreateMissingWorktreeResult =
  | { recreated: true; worktreePath: string; branch: string }
  | { recreated: false; reason?: string };

export type DeleteLaneArgs = {
  laneId: string;
  deleteBranch?: boolean;
  deleteRemoteBranch?: boolean;
  requireRemoteBranchDelete?: boolean;
  remoteName?: string;
  force?: boolean;
  /**
   * Answer once the delete's checks passed (`accepted`), not when it is done;
   * the delete then finishes on its machine even if the caller is gone. A lane
   * already deleted answers `alreadyDeleted`, and a lane being deleted answers
   * `accepted`. A caller over a slow link sends this and follows
   * `listDeleteProgress`. An older ADE ignores it and answers when done.
   */
  background?: boolean;
};

/**
 * An external checkout Git no longer recognizes. The lane row is gone; the
 * directory is still on disk until the user deletes it from the dialog.
 */
export type LaneDeleteLeftoverWorktree = {
  path: string;
  /** False when the path is a symlink. The dialog then has no Delete folder button. */
  canDelete: boolean;
  laneName: string;
};

export type DeleteLaneResult = {
  leftoverWorktree: LaneDeleteLeftoverWorktree | null;
  /** Work the delete would have lost, kept for restore; null when nothing was at risk. */
  savedWork?: DeletedLaneSnapshot | null;
  /** A `background` delete that is still running; its progress says when it is done. */
  accepted?: boolean;
  /** A `background` delete of a lane that was already gone. */
  alreadyDeleted?: boolean;
};

/**
 * A deleted lane's work kept as a git ref: uncommitted files and commits no
 * other branch or remote held. Recently deleted restores it as a new lane.
 */
export type DeletedLaneSnapshot = {
  /** Stable id: `<epochMs>-<laneId>`. */
  id: string;
  laneId: string;
  laneName: string;
  branchName: string | null;
  /** The saved commit: the working tree on top of `baseCommit`. */
  commit: string;
  /** The lane's HEAD when it was deleted; null for a branch with no commits. */
  baseCommit: string | null;
  /** True when the save holds uncommitted files, not only commits. */
  uncommitted: boolean;
  /**
   * "deleted": the lane is gone and Restore brings it back. "freed": freeing
   * up space discarded the files; the lane is still there (archived), and
   * restoring it puts them back.
   */
  kind: "deleted" | "freed";
  /** Commits the lane's HEAD does not hold that would otherwise be lost. */
  extraTips: DeletedLaneTip[];
  deletedAt: string;
  /** When ADE drops the save. */
  expiresAt: string;
};

/**
 * A commit kept alongside the lane's HEAD: `remote` is the tip of the remote
 * branch the delete removed, `previous` the lane's branch when its folder had
 * moved to another one.
 */
export type DeletedLaneTip = { label: "remote" | "previous"; commit: string };

export type RestoreDeletedLaneArgs = { id: string };

export type RemoveDeletedLaneArgs = { id: string };

export type RestoreDeletedLaneResult = {
  lane: LaneSummary;
  /** The branch the restored lane works on (the old name, or a free variant of it). */
  branchName: string;
  /** False when the uncommitted files could not be put back; they stay saved. */
  restoredUncommitted: boolean;
  /** Why the uncommitted files did not come back, when they did not. */
  warning: string | null;
  /** Other branches a restore made for commits the lane's branch does not hold. */
  extraBranches: string[];
  /**
   * The chats the lane delete put in Recently deleted, reopened into the
   * restored lane (as copies: the lane has a new folder). Absent from an
   * older ADE, and when the restore ran with no chat service; the chats
   * then stay in Recently deleted.
   */
  reopenedChats?: RestoredLaneChat[];
  /** How many of those chats could not be reopened; they stay in Recently deleted. */
  chatsNotReopened?: number;
};

export type RestoredLaneChat = {
  chatSessionId: string;
  title: string | null;
};

/** A deleted lane came back as a new lane: the old lane's chats go to the new one. */
export type RestoredLaneChatsArgs = { fromLaneId: string; toLaneId: string };

/** What came of a restored lane's chats. */
export type RestoredLaneChats = {
  reopened: RestoredLaneChat[];
  /** The chats that could not come back; they stay in Recently deleted. */
  failed: number;
};

export type LaneDeleteStepName =
  | "stop_chats"
  | "stop_ptys"
  | "stop_watchers"
  // Destroys the lane's Mac Desktop virtual display. Present on every platform
  // because the step runs unconditionally; off macOS it reports "no display".
  | "destroy_mac_desktop"
  | "cleanup_env"
  | "git_status"
  | "git_worktree_remove"
  | "git_branch_delete"
  | "git_remote_branch_delete"
  | "pack_dir_remove"
  | "database_cleanup";

export type LaneDeleteStepStatus =
  | "pending"
  | "running"
  | "completed"
  | "warning"
  | "failed"
  | "skipped";

export type LaneDeleteStep = {
  name: LaneDeleteStepName;
  status: LaneDeleteStepStatus;
  startedAt?: string;
  completedAt?: string;
  durationMs?: number;
  detail?: string;
  errorMessage?: string;
};

export type LaneDeleteOverallStatus = "running" | "completed" | "completed_with_warnings" | "failed" | "cancelled";

export type LaneDeleteProgress = {
  laneId: string;
  steps: LaneDeleteStep[];
  startedAt: string;
  completedAt?: string;
  overallStatus: LaneDeleteOverallStatus;
  /** True while `cancelDelete` can stop the delete: during the lane folder removal. */
  cancellable: boolean;
  /**
   * Set when delete finishes and an external folder was left on disk.
   * Present on the terminal progress event the desktop dialog reads.
   */
  leftoverWorktree?: LaneDeleteLeftoverWorktree | null;
  /** Work the delete kept (uncommitted files, unpushed commits); see DeletedLaneSnapshot. */
  savedWork?: DeletedLaneSnapshot | null;
  /** Why a failed or stopped delete ended; set with that terminal status. */
  errorMessage?: string;
};

export type LaneDeleteEvent = {
  type: "lane-delete";
  progress: LaneDeleteProgress;
  /**
   * The project binding the delete was started with, when this window started
   * it. Set by the preload, never sent by a runtime: the user can switch tabs
   * before the delete finishes, and the completion still belongs to the
   * project it ran in.
   */
  origin?: OpenProjectBinding | null;
};

/**
 * Placeholder lane id on a `lanes-invalidated` event. There is no lane behind
 * it, so any surface that names a lane must skip events carrying it.
 */
export const LANES_INVALIDATED_LANE_ID = "__ade_web_invalidation__";

/** Why a lane was made without a person asking for a new one (`LaneLifecycleEvent.origin`). */
export type LaneCreatedOrigin = "automation" | "move";

/**
 * Fired once when a lane reaches a lifecycle transition, or when its persisted
 * branch identity changes and every renderer surface must refresh. Distinct from
 * {@link LaneDeleteEvent}, which streams per-step delete progress; this fires a
 * single time on successful completion. `lane` carries the full summary for
 * created lanes (the create paths already have it); archive/delete/rename and
 * identity completion only need enough metadata for notices and renderer list
 * invalidation.
 */
export type LaneLifecycleEvent = {
  type:
    | "lane-created"
    | "lane-renamed"
    | "lane-branch-updated"
    | "lane-archived"
    | "lane-unarchived"
    | "lane-reclaimed"
    | "lane-restored"
    | "lane-deleted"
    /**
     * "Something about the lane set changed; re-read it." Carries no claim
     * about which lane or what happened, so nothing user-visible may be worded
     * from it. Transports without a per-lane change feed (the web client's
     * coarse table invalidations) emit this instead of borrowing a real
     * transition type.
     */
    | "lanes-invalidated";
  laneId: string;
  laneName: string;
  previousLaneName?: string | null;
  color?: string | null;
  lane?: LaneSummary;
  /** `lane-branch-updated` from a drift resolution: the branch the lane left. */
  previousBranchRef?: string;
  /** `lane-branch-updated` from a drift resolution: the branch the lane follows now. `lane-archived`: the branch it was on. */
  branchRef?: string;
  /** `lane-archived`: the lane's folder, for automations that match on it. */
  folder?: string | null;
  /**
   * `lane-created`: who made the lane when it was not a person asking for a
   * new one. An automation run's own lane, or an existing lane arriving on
   * this machine (a moved chat's copy, a kept DAEX Cloud lane restored).
   * `lane.created` rules skip both.
   */
  origin?: LaneCreatedOrigin;
  /** True when ADE adopted the branch on its own because an agent in the lane switched to it. */
  adoptedByAgent?: boolean;
  /**
   * `lane-archived` by the archive rules rather than by a person: why, in a
   * few plain words ("idle 3 days", "PR merged"). The notice offers Undo,
   * sent to `projectRoot`: a local project's events reach every window that
   * has it open, background tabs included.
   */
  autoArchive?: { reason: string; projectRoot?: string };
};

/**
 * "Push this branch?" before an ADE Cloud launch: the new computer clones
 * from GitHub, so the branch the lane starts from must be there
 * (`lane.cloudStartBranch`). `push` is set when it should be pushed first.
 */
export type CloudStartBranchCheck = {
  /** The plain branch name the lane starts from, or null when it is the project's default branch. */
  branch: string | null;
  /** The branch is on the origin remote. */
  onRemote: boolean;
  /** Commits on the local branch that no remote has: they stay here unless pushed. */
  unpushedCommits: number;
  /** True when the launch should offer "Push this branch?" first. */
  push: boolean;
};

export type CloudStartBranchArgs = {
  /** A new lane's start (`laneConfig.start`), or the project's default start when left out. */
  start?: LaneStart | null;
  /** An existing-branch lane's branch (`laneConfig.branchRef`); wins over `start`. */
  branchRef?: string | null;
};

export type LaneDeleteRisk = {
  laneId: string;
  branchRef: string | null;
  dirty: boolean;
  hasUnpushedCommits: boolean;
  unpushedCommitCount: number;
  remoteBranchExists: boolean;
  activeChatCount: number;
  activePtyCount: number;
  activeWatcherCount: number;
  envInitialized: boolean;
};

export type PushMode = "none" | "review_then_push";

export type RebaseLaneStatus = "pending" | "running" | "succeeded" | "conflict" | "blocked" | "skipped";

export type RebaseRunLane = {
  laneId: string;
  laneName: string;
  status: RebaseLaneStatus;
  preHeadSha: string | null;
  postHeadSha: string | null;
  error: string | null;
  conflictingFiles: string[];
  pushed: boolean;
};

export type RebaseRunState = "running" | "completed" | "failed" | "aborted";

export type RebaseRun = {
  runId: string;
  rootLaneId: string;
  pushMode: PushMode;
  state: RebaseRunState;
  startedAt: string;
  finishedAt: string | null;
  actor: string;
  baseBranch: string | null;
  lanes: RebaseRunLane[];
  currentLaneId: string | null;
  failedLaneId: string | null;
  error: string | null;
  pushedLaneIds: string[];
  canRollback: boolean;
  rootBaseRefBefore?: string | null;
  rootBaseRefAfter?: string | null;
};

export type RebaseStartArgs = {
  laneId: string;
  pushMode?: PushMode;
  actor?: string;
  reason?: string;
  baseBranchOverride?: string | null;
};

export type RebaseStartResult = {
  runId: string;
  run: RebaseRun;
};

export type RebasePushArgs = {
  runId: string;
  laneIds: string[];
};

export type RebaseRollbackArgs = {
  runId: string;
};

export type RebaseAbortArgs = {
  runId: string;
};

export type RebaseSubscribeArgs = {
  runId?: string;
};

export type RebaseRunEventPayload =
  | { type: "rebase-run-updated"; run: RebaseRun; timestamp: string }
  | { type: "rebase-run-log"; runId: string; laneId: string | null; message: string; timestamp: string };

export type RebaseTargetCommit = {
  sha: string;
  shortSha: string;
  subject: string;
  author: string;
  committedAt: string;
};

// --- Lane Environment Init args (Phase 5 W1) ---

export type InitLaneEnvArgs = {
  laneId: string;
};

export type GetLaneEnvStatusArgs = {
  laneId: string;
};

export type GetLaneOverlayArgs = {
  laneId: string;
};

// --- Main-checkout dependency status (lane.getDependencyStatus) ---

/** The package tool a lockfile belongs to. */
export type LaneDependencyManager =
  | "npm"
  | "pnpm"
  | "yarn"
  | "bun"
  | "cocoapods"
  | "bundler"
  | "poetry"
  | "uv"
  | "pipenv"
  | "composer"
  | "cargo"
  | "go"
  | "swiftpm";

/** One lockfile in the main checkout and whether its install is current. */
export type LaneDependencyFolderStatus = {
  manager: LaneDependencyManager;
  /** POSIX path relative to the main checkout, e.g. `apps/desktop/package-lock.json`. */
  lockfile: string;
  /** POSIX directory relative to the main checkout; `.` for the root. */
  dir: string;
  /** The install command, run in `dir`; null when the tool installs by itself at build time (cargo, go, swiftpm). */
  installCommand: string | null;
  /** The project-local install folder (`node_modules`, `Pods`, `vendor`, `.venv`); null when it is not project-local. */
  installDir: string | null;
  /** Whether the main checkout has an install for this lockfile; null when ADE cannot tell. */
  installed: boolean | null;
  /** The lockfile changed after the last install. */
  outOfDate: boolean;
  /** One plain sentence that says why, when `outOfDate`. */
  outOfDateReason: string | null;
  /**
   * ADE can see when an install finishes (the tool keeps an install record).
   * False for tools it cannot see (bun, Bundler, Python tools): their status
   * clears when the user acknowledges it.
   */
  tracksInstall: boolean;
  /** Short content hash of the lockfile. */
  fingerprint: string;
};

export type LaneDependencyStatus = {
  projectRoot: string;
  /** `process.platform` of the machine that owns the checkout. */
  platform: string;
  folders: LaneDependencyFolderStatus[];
  /** More lockfiles exist than the status lists. */
  truncated: boolean;
  /** One terminal line that updates every out-of-date folder on that machine; null when nothing is out of date. */
  updateCommand: string | null;
  defaultTemplateId: string | null;
  templateCount: number;
  checkedAt: string;
  /**
   * The main checkout's ignored `.env` files (relative POSIX paths, at most
   * 20), for the tip that imports one to ADE secrets. Names only. Absent from
   * an older machine.
   */
  envFiles?: string[];
};

export type GetLaneDependencyStatusArgs = {
  /** Skip the short cache and read the disk again. */
  refresh?: boolean;
};

export type AcknowledgeLaneDependencyStatusArgs = {
  /** Lockfiles (relative paths) to mark as current; omit for every lockfile. */
  lockfiles?: string[];
};

/** Who a project's new-lane settings follow. */
export type NewLaneSettingsScope = {
  /**
   * `account-repo`: your ADE account, for this repository, on every computer.
   * `this-computer`: the project has no remote, so the settings stay here.
   */
  kind: "account-repo" | "this-computer";
  /** `github.com/owner/name` when `kind` is `account-repo`. */
  repo: string | null;
};

/**
 * Where a custom branch variable (`{version}` in `feature/{version}_{slug}`)
 * gets its value. There is no shell-command source on purpose: agents may
 * change the whole config (`lanes-git.new-lane-branch-pattern`), so nothing in
 * it may run code.
 *
 * - `manual`  the person types it in the New lane dialog (or `--branch-var`).
 * - `fixed`   always `defaultValue`.
 * - `issue`   a field of the lane's issue (`issueField`).
 * - `agent`   an AI fills it from the request, `agentInstruction` and `allowedValues`.
 */
export type LaneBranchVarSource = "manual" | "fixed" | "issue" | "agent";

/** The issue field an `issue` variable reads. `label` is the first label. */
export type LaneBranchIssueField = "identifier" | "title-slug" | "assignee" | "team" | "cycle" | "milestone" | "label";

export type LaneBranchVarConfig = {
  source: LaneBranchVarSource;
  /** Used when nothing else gives a value (always, for `fixed`). */
  defaultValue?: string;
  /** The only values the variable may take (an AI answer is held to them). */
  allowedValues?: string[];
  /** For `issue`: which field. */
  issueField?: LaneBranchIssueField;
  /** For `agent`: what the AI should put here ("the release in Notion's roadmap"). */
  agentInstruction?: string;
  /**
   * For `agent`: the value needs tools or MCP servers to find (a Notion page,
   * a ticket system). The lane's own agent fills it as its first step instead
   * of the fast tool-less naming call.
   */
  needsTools?: boolean;
  /** An empty value is a problem the New lane dialog shows (the branch still renders). */
  required?: boolean;
};

/**
 * What a branch becomes when a custom variable has no value.
 * - `omit` (default): the variable and one separator next to it go away
 *   (`feature/{version}_{issue}_{slug}` → `feature/v1.6.0_fix-login`).
 * - `fallback-pattern`: the whole branch uses `fallbackPattern` (default `daex/{slug}`).
 */
export type LaneBranchFallbackConfig =
  | { mode: "omit" }
  | { mode: "fallback-pattern"; fallbackPattern: string };

/**
 * `setNewLaneDefaults`: the fields to change; a field left out keeps its
 * value. `branchVars: null` / `branchFallback: null` clear the saved value.
 */
export type NewLaneDefaultsPatch = {
  start?: LaneStart;
  templateId?: string | null;
  branchPattern?: string;
  branchVars?: Record<string, LaneBranchVarConfig> | null;
  branchFallback?: LaneBranchFallbackConfig | null;
  /** Who `start` is for. Left out, a changed start is this project's own. */
  startProjects?: NewLaneProjects;
};

/** Every project on the account, or the open one. */
export type NewLaneProjects = "all" | "this";

/** How branches are named: the pattern and what its variables mean. */
export type LaneBranchNaming = {
  branchPattern: string;
  branchVars?: Record<string, LaneBranchVarConfig>;
  branchFallback?: LaneBranchFallbackConfig;
};

/** The branch names every computer shares, and the computers that differ. */
export type LaneBranchNames = {
  everywhere: LaneBranchNaming;
  /** `computer`: the sync device id, or `DAEX_CLOUD_WHERE_KEY` for every DAEX Cloud lane. */
  computers: Array<{ computer: string; naming: LaneBranchNaming }>;
};

/** `setComputerBranchNames`: replaces all of it, for every project or for this one. */
export type SetComputerBranchNamesArgs = LaneBranchNames & { projects: NewLaneProjects };

/**
 * `agentChat.resolveBranchVars`: fill a pattern's custom variables with AI.
 * `pattern` and `vars` default to the project's saved ones.
 */
export type ResolveLaneBranchVarsArgs = {
  /** The lane the AI reads from (its folder, its issue); the main checkout when absent. */
  laneId?: string | null;
  /** What the lane is for: the person's request, the lane name. */
  promptHint: string;
  /** The lane's issue (a `LaneLinearIssue`, or any issue with the same field names). */
  issue?: LaneBranchIssueContext | LaneLinearIssue | null;
  pattern?: string | null;
  vars?: Record<string, LaneBranchVarConfig> | null;
  /** Values already known (typed by the person); the AI leaves them as they are. */
  knownValues?: Record<string, string> | null;
  /** Registry model id to try first. */
  modelId?: string | null;
  /** The provider of the chat the lane is for (`claude`, `codex`, …), so its cheap helper runs. */
  provider?: string | null;
};

export type ResolveLaneBranchVarsResult = {
  /** Every custom variable with a value, sanitized for a branch name. */
  values: Record<string, string>;
  /** Custom variables still without a value. */
  missingVars: string[];
  /** The branch these values render, with `promptHint` slugged as `{slug}`. */
  branchPreview: string;
  /** What the AI said about its answer, when it said anything. */
  notes?: string | null;
  /** `ai`: a model answered. `deterministic`: no model was needed. `unavailable`: no model could run (see `error`). */
  source: "ai" | "deterministic" | "unavailable";
  /** A sentence for the person when the AI could not run. */
  error?: string | null;
};

/** Issue fields a branch variable can read; any issue tracker fills what it has. */
export type LaneBranchIssueContext = {
  identifier?: string | null;
  title?: string | null;
  assignee?: string | null;
  team?: string | null;
  cycle?: string | null;
  milestone?: string | null;
  labels?: string[] | null;
};

/** The project's new-lane defaults plus what they resolve to right now. */
export type NewLaneDefaultsSnapshot = {
  defaults: NewLaneDefaults;
  scope: NewLaneSettingsScope;
  /** The project's default branch, e.g. `main`. */
  defaultBranch: string;
  /** The branch the primary lane has checked out, or null when detached. */
  primaryBranch: string | null;
  /**
   * The saved branch pattern's prefix with `{user}` filled in on this machine
   * (`ade/`, `arul-sharma/`, ""). Absent from older brains.
   */
  branchPrefix?: string;
  /** git `user.name` on this machine, slugged; null when it is not set. */
  branchUser?: string | null;
  /**
   * True while the saved pattern is the old `ade/{slug}` default, which now
   * reads as `daex/{slug}`, and no pattern has been picked since. Absent from
   * older brains.
   */
  branchPatternMovedFromOldDefault?: boolean;
  /**
   * The shared names and the computers that differ. `defaults` above is
   * what THIS machine uses, so Settings edits these instead. Absent from older
   * brains and for a project saved on this computer only (no remote).
   */
  branchNames?: SetComputerBranchNamesArgs;
  /** The machine that answered, as `branchNames.computers` names it. Absent when it has no id yet. */
  computer?: string;
  /** Who the start is for. Absent when it can't be shared (older brains, signed out, no remote). */
  startProjects?: NewLaneProjects;
};

/** `checkBranchName`: whether a new lane's branch can have this name on the lane's machine. */
export type LaneBranchNameCheck = {
  /** The name as the lane would get it. */
  branchName: string;
  /** Null when the name is free; otherwise why not, in a sentence. */
  problem: string | null;
};

/**
 * `renameBranch`. `dryRun` only answers whether the lane's branch may be
 * renamed now (it was never pushed, tracks nothing, and has no PR).
 */
export type RenameLaneBranchArgs = {
  laneId: string;
  branchName?: string;
  dryRun?: boolean;
};

export type RenameLaneBranchResult = {
  /** The lane's branch after the call. */
  branchRef: string;
  renamed: boolean;
  /** Why the branch can't be renamed (or wasn't), in a sentence; null when it can. */
  blocked: string | null;
};

/** How a lane that was just created started; returned by `create` only. */
export type LaneCreatedFrom = {
  /** Null when the lane started at an exact commit (`startPoint`). */
  start: LaneStart | null;
  /** The branch the start pointed at, e.g. `main`. */
  sourceBranch: string;
  /** The ref the lane branched from: `origin/main`, `main`, or a commit. */
  startRef: string;
  startSha: string;
  /** Files copied from another folder's uncommitted changes. */
  copiedFiles: number;
  /** The lane whose uncommitted changes were copied. */
  copiedFromLaneName: string | null;
  /** Plain-language notes about fallbacks (a failed fetch, a missing branch). */
  notes: string[];
};
