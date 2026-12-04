// ---------------------------------------------------------------------------
// Git types
// ---------------------------------------------------------------------------

import type { GitHubServiceHealth } from "../githubServiceHealth";
import { BRAND } from "../brand";
import type { LaneType } from "./lanes";

export type GitSyncMode = "merge" | "rebase";
export type GitPullMode = "ff-only" | "rebase" | "merge";

export type GitFileActionArgs = {
  laneId: string;
  path: string;
};

export type GitBatchFileActionArgs = {
  laneId: string;
  paths: string[];
};

export type GitCommitArgs = {
  laneId: string;
  message: string;
  amend?: boolean;
};

export type GitRevertArgs = {
  laneId: string;
  commitSha: string;
};

export type GitCherryPickArgs = {
  laneId: string;
  commitSha: string;
};

export type GitCreateTagArgs = {
  laneId: string;
  commitSha: string;
  tagName: string;
  message?: string;
};

export type GitResetCommitArgs = {
  laneId: string;
  commitSha: string;
  mode: "soft" | "mixed" | "hard";
};

export type GitStashPushArgs = {
  laneId: string;
  message?: string;
  includeUntracked?: boolean;
};

export type GitStashRefArgs = {
  laneId: string;
  stashRef: string;
  stashOid?: string;
};

export type GitSyncArgs = {
  laneId: string;
  mode?: GitSyncMode;
  baseRef?: string;
};

export type GitPullArgs = {
  laneId: string;
  mode?: GitPullMode;
};

/** Merge the lane's compare base into the lane (`git.mergeBaseIn`). */
export type GitMergeBaseInArgs = {
  laneId: string;
};

/**
 * A finished `git.mergeBaseIn`. A conflict or any other failure throws instead,
 * after the merge is aborted, so the lane is as it was.
 */
export type GitMergeBaseInResult = GitActionResult & {
  /** The branch merged in, e.g. `main`. */
  baseBranch: string;
  /** The ref actually merged: `origin/main`, or `main` when there is no remote copy. */
  mergedRef: string;
  /** The lane already contained the base; nothing was merged. */
  upToDate: boolean;
  /** False when the fetch before the merge failed and the last known copy was used. */
  fetched: boolean;
};

export type GitHeadChangeActionArgs = {
  laneId: string;
};

export type GitPushArgs = {
  laneId: string;
  forceWithLease?: boolean;
};

export type GitRecommendedAction = "none" | "pull" | "push" | "force_push_lease";
export type GitUpstreamState = "none" | "tracking" | "missing";

export type GitUpstreamSyncStatus = {
  hasUpstream: boolean;
  upstreamState: GitUpstreamState;
  upstreamRef: string | null;
  ahead: number;
  behind: number;
  diverged: boolean;
  recommendedAction: GitRecommendedAction;
};

export type GitGetSyncStatusArgs = {
  laneId: string;
  /**
   * Callers that only show ahead/behind counts can skip the extra
   * merge-base/reflog probes used to choose a safe recommendation on a
   * diverged branch. A diverged lane then reports `pull`.
   */
  skipRecommendation?: boolean;
};

export type GitSyncStatusesArgs = {
  laneIds: string[];
  /** See `GitGetSyncStatusArgs.skipRecommendation`. */
  skipRecommendation?: boolean;
};

/** Sync status keyed by the lane id requested by the caller. */
export type GitSyncStatuses = Record<string, GitUpstreamSyncStatus | null>;

export type GitConflictKind = "merge" | "rebase" | null;

export type GitConflictState = {
  laneId: string;
  kind: GitConflictKind;
  inProgress: boolean;
  conflictedFiles: string[];
  canContinue: boolean;
  canAbort: boolean;
};

export type GitActionResult = {
  operationId: string;
  preHeadSha: string | null;
  postHeadSha: string | null;
};

export type GitCommitSummary = {
  sha: string;
  shortSha: string;
  parents: string[];
  authorName: string;
  authoredAt: string;
  subject: string;
  pushed: boolean;
  /** Author email, when the read asked for it (History). */
  authorEmail?: string;
  /** `Co-authored-by:` trailer values ("Claude <noreply@anthropic.com>"). */
  coAuthors?: string[];
};

/**
 * Which refs a commit list walks. `lane` is the lane's HEAD. `lanes` is the
 * lane's HEAD plus every active lane's branch and the lane's base, so one
 * graph shows where every lane sits.
 */
export type GitCommitListScope = "lane" | "lanes";

export type GitListRecentCommitsArgs = {
  laneId: string;
  /** Page size; at most 500 per call. */
  limit?: number;
  /** Newest commits to skip, for loading older pages. */
  skip?: number;
  scope?: GitCommitListScope;
  /**
   * Fill `coAuthors` (Co-authored-by trailers) from the same `git log`, without
   * the rest of the detailed read. A host that predates this leaves it unset.
   */
  includeCoAuthors?: boolean;
};

export type GitFileHistoryEntry = {
  commitSha: string;
  shortSha: string;
  authorName: string;
  authoredAt: string;
  subject: string;
  path: string;
  previousPath?: string | null;
  changeType: "added" | "modified" | "deleted" | "renamed" | "copied" | "unknown";
};

export type GitListCommitFilesArgs = {
  laneId: string;
  commitSha: string;
  /** Refuse a commit that is not in the lane's own history (a lane share guest's read). */
  onlyLaneHistory?: boolean;
};

export type GitGetCommitMessageArgs = {
  laneId: string;
  commitSha: string;
  /** Refuse a commit that is not in the lane's own history (a lane share guest's read). */
  onlyLaneHistory?: boolean;
};

export type GitGetFileHistoryArgs = {
  laneId: string;
  path: string;
  limit?: number;
};

export type GitStashSummary = {
  oid: string;
  ref: string;
  subject: string;
  createdAt: string | null;
};

/**
 * `branch` is what the lane committed since its base: the merge-base of the
 * base and HEAD against HEAD. Uncommitted edits are `unstaged`/`staged`, so
 * the two never overlap.
 */
export type DiffMode = "unstaged" | "staged" | "commit" | "branch";

/** A lane file selection: every scope but a single commit. */
export type LaneDiffMode = Exclude<DiffMode, "commit">;

export type FileChange = {
  path: string;
  oldPath?: string;
  kind: "modified" | "added" | "deleted" | "renamed" | "untracked" | "unknown";
  additions?: number;
  deletions?: number;
  isBinary?: boolean;
};

export type DiffChanges = {
  unstaged: FileChange[];
  staged: FileChange[];
};

/** `git.getBranchChanges`: every file the lane's commits changed since its base. */
export type BranchDiffChanges = {
  /** The ref the lane is compared with, as shown ("main", "origin/main"). */
  baseRef: string;
  /** The commit the diff starts from: merge-base(base, HEAD). */
  mergeBase: string;
  files: FileChange[];
  additions: number;
  deletions: number;
};

export type DiffLineStats = {
  additions: number;
  deletions: number;
  files: number;
};

export type GetDiffChangesArgs = {
  laneId: string;
};

export type GetFileDiffArgs = {
  laneId: string;
  path: string; // repo-relative path
  mode: DiffMode;
  compareRef?: string;
  compareTo?: "worktree" | "parent";
  /**
   * Refuse a file git ignores, a file under `.ade/`, or a link to one. The
   * lane-sharing host sets it for every guest read.
   */
  refuseIgnored?: boolean;
};

export type GetFilePatchArgs = GetFileDiffArgs;

export type DiffSide = {
  exists: boolean;
  text: string;
  size?: number;
  isTruncated?: boolean;
};

export type FilePatch = {
  path: string;
  oldPath?: string;
  mode: DiffMode;
  patch: string;
  additions?: number;
  deletions?: number;
  status?: FileChange["kind"];
  isBinary?: boolean;
  isTruncated?: boolean;
  size?: number;
};

export type FileDiff = {
  path: string;
  mode: DiffMode;
  original: DiffSide;
  modified: DiffSide;
  isBinary?: boolean;
  language?: string;
};

export type WriteTextAtomicArgs = {
  laneId: string;
  path: string; // repo-relative path
  text: string;
};

export type GitBranchSummary = {
  name: string;
  isCurrent: boolean;
  isRemote: boolean;
  upstream: string | null;
  ownedByLaneId?: string | null;
  ownedByLaneName?: string | null;
  profiledInCurrentLane?: boolean;
  hasOpenPr?: boolean;
  /** SHA of the branch tip (most recent commit). */
  lastCommitSha?: string;
  /** Subject line of the most recent commit. */
  lastCommitMessage?: string;
  /** ISO-8601 timestamp of the most recent commit. */
  lastCommitDate?: string;
  /** Author name of the most recent commit. */
  lastCommitAuthor?: string;
};

export type GitListBranchesArgs = {
  laneId: string;
};

export type GitUserIdentity = {
  name: string;
  email: string;
};

export type GitHubAutolink = {
  id: number;
  keyPrefix: string;
  urlTemplate: string;
  isAlphanumeric: boolean;
};

export type GitGetUserIdentityArgs = {
  laneId: string;
};

/**
 * Lightweight PR info keyed by branch — used by the branch picker. Independent
 * of the full PrSummary because we want to surface PRs whose head branch may
 * not be tied to any local lane yet.
 */
export type BranchPullRequest = {
  branch: string;
  prNumber: number;
  title: string;
  state: "open" | "closed" | "merged" | "draft";
  url: string;
  author: string | null;
  updatedAt: string | null;
};

export type GitCheckoutBranchArgs = {
  laneId: string;
  branchName: string;
  mode?: "existing" | "create";
  startPoint?: string;
  baseRef?: string;
  acknowledgeActiveWork?: boolean;
  /**
   * A caller-chosen id (a UUID) for this run. Passing it to
   * `lanes.cancelGitWrite` stops the git checkout while it runs.
   */
  operationId?: string;
};

export type GitHubRepoRef = {
  owner: string;
  name: string;
};

/**
 * The origin of one project: `github.getRemoteStatus`.
 *
 * `projectRoot` names the project this answer describes. A caller that asks
 * for one project can get an answer for another while a window switches
 * projects (the window's project context and the caller's project change at
 * different moments), so a caller compares it and drops a mismatch. The
 * window's no-project context sends an empty string, which matches no project.
 * Optional: an older runtime does not send it. A missing value means "not
 * known", and the caller keeps the answer as before.
 */
export type GitHubRemoteStatus = {
  repo: GitHubRepoRef | null;
  // True when the project has any `origin` remote, even non-GitHub.
  hasOrigin: boolean;
  projectRoot?: string;
};

export type GitHubRateLimitState = {
  limit: number | null;
  remaining: number | null;
  used: number | null;
  resetAt: string | null;
  resource: string | null;
};

export type GitHubAuthFailure = {
  // `service_unavailable` means GitHub itself returned 5xx. It is NOT a
  // credential problem, and clients must not offer reconnect/re-auth for it —
  // reconnecting during a GitHub outage cannot help and risks the user
  // replacing a perfectly good token.
  // `renewing` means ADE itself is renewing the credential: one process on the
  // machine holds the refresh lease and the rest wait a moment. It is not an
  // error, nothing is refused, and there is no user action to offer.
  kind:
    | "rate_limited"
    | "invalid_token"
    | "permission_denied"
    | "service_unavailable"
    | "network"
    | "renewing"
    | "unknown";
  message: string;
  retryAt: string | null;
};

export type GitHubAuthFailureKind = GitHubAuthFailure["kind"];

/**
 * What every *automatic* GitHub reader needs to know before it spends a
 * request, delivered as data rather than as an error message — a rejection
 * cannot carry it, because Electron IPC and the runtime's JSON-RPC both flatten
 * an error to its message.
 *
 * Zero-network to produce, so it is safe to consult on a timer and while GitHub
 * is refusing. Every field is optional-by-nullability: a runtime that does not
 * implement the read leaves clients on their own local backoff rather than
 * breaking them. See `docs/features/pull-requests/README.md`, "Keeping
 * automatic GitHub reads inside the quota".
 */
export type GitHubRequestBudget = {
  /**
   * The quota reset instant, set once an available credential reaches the
   * 500-request background reserve; null while requests may proceed. Callers
   * resume by themselves because the value is the instant the quota refills.
   */
  pausedUntil: string | null;
  /**
   * The worst failure currently recorded on a PR-read resource — worst meaning
   * the one that justifies the longest stand-down — or null when the most
   * recent request succeeded, or when the failure is old enough that it no
   * longer describes the request the caller just made. `service_unavailable` carries no `pausedUntil`
   * (a GitHub 5xx must never park a credential) but still tells a poller to
   * lengthen its cadence.
   */
  failureKind: GitHubAuthFailureKind | null;
  /** Retry instant GitHub supplied for {@link failureKind}, when it gave one. */
  retryAt: string | null;
};

/**
 * Whether the signed-in GitHub user has starred ADE's own repository.
 * `unknown` covers no credential, a network failure and any unexpected status;
 * callers treat it as "not known to be starred".
 */
export type GitHubRepoStarState = "starred" | "not_starred" | "unknown";

/**
 * Where a GitHub credential comes from. `account_gh` is the account's copy of a
 * `gh` CLI login made on another machine (see `githubGhAccountSync.ts`); a
 * pasted token, own or adopted from the account, is `pat`. `app` is this
 * machine's own ADE GitHub App sign-in (the older device-code flow);
 * `account_app` is the ADE account's GitHub App sign-in, renewed by the
 * account directory and shared by every machine of the account.
 */
export type GitHubCredentialSource = "environment" | "app" | "gh" | "pat" | "account_app" | "account_gh";

export type GitHubCredentialCapability = "read" | "write";

export type GitHubCredentialState = {
  source: GitHubCredentialSource;
  available: boolean;
  capabilities: GitHubCredentialCapability[];
  activeFor: GitHubCredentialCapability[];
  state: "active" | "ready" | "cooldown" | "unavailable";
  failure: GitHubAuthFailure | null;
  rateLimit: GitHubRateLimitState | null;
};

export type GitHubCredentialVerification = {
  source: GitHubCredentialSource;
  capabilities: GitHubCredentialCapability[];
  userLogin: string | null;
  failure: GitHubAuthFailure | null;
  rateLimit: GitHubRateLimitState | null;
};

export type GitHubCredentialFallback = {
  capability: GitHubCredentialCapability;
  fromSource: GitHubCredentialSource;
  toSource: GitHubCredentialSource;
  reason: GitHubAuthFailure["kind"];
  retryAt: string | null;
};

export type GitHubAccountCredentialState = {
  /** The pasted-token slot holds the account's token, not one pasted on this machine. */
  patFromAccount: boolean;
  /** The account's copy of a `gh` login (made on another machine) is kept here. */
  ghFromAccount: boolean;
  /** This machine's own `gh` login is the account's copy. */
  ghSharedFromHere: boolean;
  /** The person took the `gh` login off the account; machines share none until asked. */
  ghRemovedFromAccount: boolean;
  /** True when this computer opted out of adopting the account's shared `gh` login (always false on DAEX Cloud). */
  ghOffHere?: boolean;
  /** True when the account has a shared `gh` login that this computer could adopt (even while opted out). */
  ghAvailableInAccount?: boolean;
  /** True when this computer opted out of adopting the account's shared PAT (always false on DAEX Cloud). */
  patOffHere?: boolean;
  /** True when the account has a shared PAT that this computer could adopt (even while opted out). */
  patAvailableInAccount?: boolean;
  /** True on a DAEX Cloud computer (which always uses account GitHub sign-ins and cannot opt out). */
  isCloudComputer?: boolean;
};

/**
 * The ADE account's GitHub App sign-in as this machine sees it. No token.
 *
 * - `connected`: the account has a sign-in and this machine holds its current
 *   token.
 * - `not_connected`: the account has no GitHub App sign-in.
 * - `needs_reauth`: the account's sign-in ended; a person must connect again.
 * - `unavailable`: the account directory or GitHub did not answer; ADE asks
 *   again later.
 * - `unsupported`: the account directory has no GitHub App sign-in yet.
 * - `signed_out`: this machine has no ADE account.
 * - `unknown`: not asked yet.
 */
export type GitHubAccountAppState =
  | "connected"
  | "not_connected"
  | "needs_reauth"
  | "unavailable"
  | "unsupported"
  | "signed_out"
  | "unknown";

export type GitHubAccountAppStatus = {
  connected: boolean;
  state: GitHubAccountAppState;
  /** Why the sign-in ended, or why ADE could not ask; a short code, never a message from GitHub. */
  stateReason: string | null;
  githubLogin: string | null;
  /** The login of this machine's own (older) GitHub App sign-in, while it has one. */
  localLogin: string | null;
  /**
   * This machine's own sign-in is a different GitHub user than the account's.
   * ADE keeps using this machine's sign-in and Settings asks which to keep.
   */
  loginMismatch: boolean;
  /**
   * What the App installation on this project's repository owner allows the
   * account's sign-in to do. Null with no GitHub repository, no token, or
   * when the installations could not be read.
   */
  repoGrant: {
    owner: string;
    installed: boolean;
    accountType: "User" | "Organization" | null;
    /** The rights ADE asks for that an owner has not accepted yet, by GitHub's names. */
    missingPermissions: string[];
    manageUrl: string | null;
    /** Pull requests, comments and other API writes. */
    canWrite: boolean;
    canEditIssues: boolean;
    /** git push and fetch over https. */
    canPush: boolean;
  } | null;
};

/**
 * The ADE account's GitHub App sign-in as the account directory reports it
 * (account-scoped IPC; no machine, no token).
 * `available: false`: the account directory has no GitHub App sign-in yet
 * (an older server or no secrets), or this window has no ADE account.
 */
export type GitHubAccountAppAccountStatus = {
  available: boolean;
  /** Why the sign-in cannot be read: `signed_out`, `unsupported` or `unavailable`. */
  error: "signed_out" | "unsupported" | "unavailable" | null;
  connected: boolean;
  state: "active" | "needs_reauth" | null;
  stateReason: string | null;
  githubLogin: string | null;
  connectedAt: number | null;
  origin: "web_flow" | "adopted_device_flow" | null;
};

export type GitHubAccountAppSignInStartResult =
  | { ok: true; signInId: string; expiresAt: number }
  | { ok: false; error: string; message: string | null };

export type GitHubAccountAppSignInReadResult =
  | { ok: true; status: "pending" | "done" | "failed" | "expired"; resultCode: "ok" | "denied" | "error" | null; githubLogin: string | null }
  | { ok: false; error: string };

export type GitHubAccountAppSignOutResult =
  | { ok: true; deletedAtGitHub: boolean; revokeAtGitHubUrl: string }
  | { ok: false; error: string };

export type GitHubTokenType = "classic" | "fine-grained" | "oauth" | "unknown";

export type GitHubStatus = {
  tokenStored: boolean;
  patTokenStored: boolean;
  tokenDecryptionFailed: boolean;
  /**
   * True when ADE's encrypted credential store could not be decrypted on this
   * read. Optional for compatibility with older remote runtimes, which simply
   * omit it.
   *
   * An unreadable store returns an EMPTY view instead of throwing, so every
   * "no token" conclusion downstream of it is indistinguishable from a fresh
   * install. Clients MUST NOT render this as "never connected": the saved
   * credentials are still on disk, and inviting the user to reconnect over them
   * is how a recoverable read failure turns into real credential loss.
   */
  credentialStoreUnreadable?: boolean;
  storageScope: "app";
  authSource: GitHubCredentialSource | "none";
  tokenType?: GitHubTokenType;
  repo: GitHubRepoRef | null;
  // True when the project has any `origin` remote, even non-GitHub. Distinct
  // from `repo != null`, which is only true for GitHub origins. The Publish
  // CTA must hide for non-GitHub origins or it dead-ends in remote_already_exists.
  hasOrigin: boolean;
  /**
   * True when `repo` is null only because the origin could not be read just
   * now (git failed or timed out, with nothing known before). The repository
   * may well be on GitHub: a PR list must keep what it read last, not blank.
   * Optional: older runtimes never send it.
   */
  originUnknown?: boolean;
  userLogin: string | null;
  scopes: string[];
  ghCliPath: string | null;
  ghAuthError: string | null;
  checkedAt: string | null;
  // Optional for compatibility with older remote runtimes. A present failure
  // means ADE found a token but could not finish validating it; it must not be
  // flattened into "missing scopes" by clients.
  authFailure?: GitHubAuthFailure | null;
  rateLimit?: GitHubRateLimitState | null;
  // Set only when a GitHub request failed AND githubstatus.com corroborates an
  // incident on a surface ADE depends on. Present means "this failure is
  // GitHub's, not the user's"; absent means ADE makes no claim either way (the
  // status page lags real incidents, so absence proves nothing).
  serviceHealth?: GitHubServiceHealth | null;
  // Optional for compatibility with older runtimes. These fields describe the
  // operation credential chain without exposing credential material.
  writeAuthSource?: Exclude<GitHubStatus["authSource"], "app">;
  writeUserLogin?: string | null;
  credentialStates?: GitHubCredentialState[];
  credentialFallback?: GitHubCredentialFallback | null;
  backgroundRefreshPausedUntil?: string | null;
  // null = no repo to probe / probe not run; true/false = result of GET /repos/{owner}/{repo}.
  // Required because fine-grained tokens pass /user validation even when the user forgot to
  // grant the active repo, which then 403s every PR-tab call.
  repoAccessOk: boolean | null;
  repoAccessError: string | null;
  /**
   * Which stored credentials came from the ADE account. Absent from older
   * runtimes, and null when ADE could not say.
   */
  accountCredentials?: GitHubAccountCredentialState | null;
  /**
   * The ADE account's GitHub App sign-in. Absent from older runtimes, and null
   * when this machine has no account directory to ask.
   */
  accountApp?: GitHubAccountAppStatus | null;
  // Single source of truth for "GitHub reads are usable here". Write surfaces
  // additionally require writeAuthSource !== "none".
  connected: boolean;
  /**
   * Whether `git push` to this project's GitHub origin can sign in. A separate
   * leg from `writeAuthSource`: the API credential ladder does not reach git,
   * which uses this machine's own git credential first and ADE's GitHub
   * credential as a fallback. Absent from older runtimes, and null when ADE has
   * not checked (no GitHub origin, an SSH origin, or the check could not run).
   */
  gitTransport?: GitHubGitTransportStatus | null;
};

export type GitHubGitTransportStatus = {
  /** `auth_failed`: git could not sign in with any credential ADE has. */
  state: "ok" | "auth_failed";
  /** Who signed git in on the last success: this machine's own git credential, or ADE's. */
  via: "system" | "ade" | null;
  /** True when ADE had a GitHub credential and tried it after git's own failed. */
  adeCredentialTried: boolean;
  checkedAt: string;
};

/**
 * The one wording for `credentialStoreUnreadable`, shared by every surface that
 * has to say it: the PR tab's empty state (built in the main process), the
 * integration banner, and the Settings card. Lives beside the field rather than
 * in a renderer helper because the main process needs it too, and two hand-kept
 * copies of the same sentence is how the "not connected" masking survived in
 * more than one place to begin with.
 */
export const GITHUB_CREDENTIAL_STORE_UNREADABLE_COPY = {
  subState: "credential-store-unreadable",
  statusLabel: "Can't read sign-in",
  title: `${BRAND.NAME} can't read your saved sign-in on this computer`,
  detail: `Your GitHub connection may still be there — ${BRAND.NAME} just can't open it. Repair it in Settings → Connections.`,
  action: "Open connections",
} as const;

export type GitHubSetTokenResult = GitHubStatus & {
  credentialVerification: GitHubCredentialVerification;
};

/** One picture to put in a new GitHub issue (uploaded through `gh --attach`). */
export type GitHubIssueAttachmentInput = { filename: string; contentType: string; dataBase64: string };

export type GitHubIssueCreateInput = {
  title: string;
  body?: string;
  labels?: string[];
  assignees?: string[];
  /** Milestone number. */
  milestone?: number | null;
  /** Issue type name (organization repositories). */
  type?: string | null;
  /** Make the new issue a sub-issue of this one. */
  parentNumber?: number | null;
  attachments?: GitHubIssueAttachmentInput[];
};

export type GitHubIssueCreateResult = {
  /** GitHub's REST issue object. */
  issue: import("../laneGitHubIssue").GitHubIssueLike & { id?: number };
  /** Steps after the create that did not take (the issue still exists). */
  warnings: string[];
};

export type GitHubIssueTypeOption = { id: number | null; name: string; description: string | null; color: string | null };

/** The ADE GitHub App installation's `issues` permission; null when unknown. */
export type GitHubAppIssuePermission = "write" | "read" | "none";

/**
 * Whether ADE can change issues in a repository, and through which credential.
 * `writeSource` null means no credential can: the viewer shows read-only
 * controls with the reason. `app.needsApproval` (installed, but `Issues` is
 * not "write") is what raises the "Update GitHub permissions" banner.
 */
export type GitHubIssueWriteAccess = {
  owner: string;
  name: string;
  app: {
    installed: boolean;
    issuesPermission: GitHubAppIssuePermission | null;
    /** Installed, but an owner still has to approve `Issues: write`. */
    needsApproval: boolean;
    manageUrl: string | null;
  } | null;
  writeSource: GitHubCredentialSource | null;
  checkedAt: string;
};

/**
 * Whether a repository uses GitHub issues, and how many are open. One GraphQL
 * point: the open count from REST `open_issues_count` includes pull requests,
 * so it cannot drive the Issues button's badge.
 */
export type GitHubRepoIssueSummary = {
  owner: string;
  name: string;
  hasIssuesEnabled: boolean;
  openCount: number;
  checkedAt: string;
};

export type GitHubAppInstallationStatus = {
  repo: GitHubRepoRef | null;
  appName: string;
  appSlug: string;
  installUrl: string;
  manageUrl: string;
  relayConfigured: boolean;
  installed: boolean;
  state: "configured" | "not_installed" | "unconfigured" | "unknown" | "error";
  installationId: number | null;
  repositorySelection: "all" | "selected" | "unknown" | null;
  lastSeenAt: string | null;
  webhookEvents: string[];
  missingWebhookEvents: string[];
  webhookState: "active" | "deleted" | "unknown";
  webhookLastSeenAt: string | null;
  checkedAt: string;
  error: string | null;
  /**
   * Set when this check could not run because ADE had no usable GitHub App user
   * token, and null otherwise.
   *
   * The renderer used to learn this by matching `error` against a list of
   * phrases ADE and its relay emit. That list is a compatibility shim for older
   * hosts now: a reading taken without an account credential proves nothing
   * about the installation, and the repo axis must say so from a typed field
   * rather than from wording that can be reworded.
   */
  appUserAuthFailure: GitHubAppUserAuthUnavailable | null;
};

export type GitHubAppUserAuthCredentialState = "missing" | "authorized" | "blocked" | "needs_reauth";

export type GitHubAppUserAuthRefreshError = {
  kind: "rate_limited" | "outage" | "network" | "dead_token" | "unknown";
  message: string;
  status: number | null;
  at: string;
};

/**
 * The shared default sentence for ADE renewing the App authorization itself.
 * Surfaces may word their own variant (the PR snapshot error does); what they
 * must share is the stance:
 * One process on the machine runs the renewal and the rest wait a moment for
 * it. Nothing is wrong, nothing was refused, and there is nothing to do — so
 * the sentence names ADE, not GitHub, and asks for nothing.
 */
export const GITHUB_APP_USER_AUTH_RENEWING_COPY =
  `${BRAND.NAME} is renewing this authorization — this takes a moment.`;

/**
 * Why ADE has no GitHub App user token for a check that needed one.
 *
 * Carried through so the repo axis can name the account problem instead of
 * reporting the relay's 401 — which reads as "this repository is broken" when
 * the truth is "ADE's own authorization is not usable right now".
 */
export type GitHubAppUserAuthUnavailable = {
  message: string;
  credentialState: GitHubAppUserAuthCredentialState | null;
  retryAt: string | null;
  /**
   * What GitHub refused, when it refused anything. Null means nothing was
   * refused: the credential is blocked because ADE itself is mid-renewal, and
   * the copy for that must not blame GitHub.
   */
  failureKind: GitHubAppUserAuthRefreshError["kind"] | null;
};

export type GitHubAppUserAuthStatus = {
  configured: boolean;
  tokenStored: boolean;
  userLogin: string | null;
  expiresAt: string | null;
  refreshTokenExpiresAt: string | null;
  // The honest account state. An access token past its 8-hour life with a live
  // refresh token is still "authorized": it renews on use. "blocked" means the
  // refresh endpoint is failing transiently (rate limit, outage, network) and
  // retries are paused until refreshBlockedUntil. "needs_reauth" means the
  // refresh token is absent, expired, or rejected by GitHub — only then may the
  // UI ask the user to re-authorize.
  credentialState: GitHubAppUserAuthCredentialState;
  refreshBlockedUntil: string | null;
  lastRefreshError: GitHubAppUserAuthRefreshError | null;
  checkedAt: string;
  error: string | null;
  /**
   * Declared by a host that cannot hold this credential at all, and by nothing
   * else. Only the standalone web-client adapter sets it: that build has no
   * machine behind it, so its answer is a stub rather than a report of "not
   * authorized", and a renderer that cannot tell the two apart flashes a false
   * banner on every hosted-web project.
   */
  appUserAuthSupported?: false;
};

export type GitHubAppDeviceAuthStartResult = {
  sessionId: string;
  userCode: string;
  verificationUri: string;
  verificationUriComplete: string | null;
  expiresAt: string;
  intervalSec: number;
};

export type GitHubAppDeviceAuthPollResult = {
  status: "pending" | "slow_down" | "authorized" | "expired" | "denied" | "error";
  intervalSec: number | null;
  message: string | null;
  authStatus: GitHubAppUserAuthStatus | null;
};

export type ListOperationsArgs = {
  laneId?: string;
  kind?: string;
  status?: "running" | "succeeded" | "failed" | "canceled";
  limit?: number;
};

export type OperationRecord = {
  id: string;
  laneId: string | null;
  laneName: string | null;
  /** The lane's type, so the UI can name the primary lane "Main checkout". Absent from older brains. */
  laneType?: LaneType | null;
  kind: string;
  startedAt: string;
  endedAt: string | null;
  status: "running" | "succeeded" | "failed" | "canceled";
  preHeadSha: string | null;
  postHeadSha: string | null;
  metadataJson: string | null;
};

export type ExportHistoryArgs = Omit<ListOperationsArgs, "status"> & {
  status?: OperationRecord["status"] | "all";
  format: "csv" | "json";
};

export type ExportHistoryResult =
  | { cancelled: true }
  | {
      cancelled: false;
      savedPath: string;
      bytesWritten: number;
      exportedAt: string;
      rowCount: number;
      format: "csv" | "json";
    };

// ---------------------------------------------------------------------------
// Metadata type aliases
// ---------------------------------------------------------------------------

/** Metadata stored on operation rows (git operations service). Known keys:
 *  path, count, amend, message, commitSha, stashRef, mode, branchName, etc. */
export type OperationMetadata = Record<string, unknown> & {
  error?: string;
};
