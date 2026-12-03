// ---------------------------------------------------------------------------
// Core / project-wide types
// ---------------------------------------------------------------------------

import type { DeeplinkEnvelope, DeeplinkOwnership } from "../deeplinks";
import type { AppPackageChannel } from "../packageChannel";
import type { UpdateTrack } from "../updateTrack";
import type { AttentionItem } from "./attention";
import type { ExternalSessionProvider } from "./externalSessions";
import type {
  SyncAccountDirectoryFailedLeg,
  SyncAccountDirectoryLegDurations,
  SyncAccountDirectoryState,
} from "./sync";

export type LocalRuntimeServiceInstallState =
  | "not_attempted"
  | "installing"
  | "installed"
  | "failed"
  | "skipped";

export type LocalRuntimeServiceHealthState =
  | "unknown"
  | "not_installed"
  | "installed"
  | "running"
  | "error"
  | "unsupported";

export type LocalRuntimeConnectionState =
  | "idle"
  | "connecting"
  | "connected";

export type LocalRuntimeStatus = {
  connectionState: LocalRuntimeConnectionState;
  pid?: number | null;
  syncPort?: number | null;
  publishHealth?: {
    state: SyncAccountDirectoryState;
    failingSinceMs: number | null;
    lastLegDurations: SyncAccountDirectoryLegDurations;
    /**
     * The last directory HTTP status and its bounded classified reason. The
     * Machines banner decodes a 403 refusal from these, so "couldn't publish"
     * is never shown when the directory actually answered.
     */
    lastHttpStatus?: number | null;
    lastHttpReason?: string | null;
    /** The step the current failure happened on (`SyncAccountDirectoryHealth.failedLeg`). */
    failedLeg?: SyncAccountDirectoryFailedLeg | null;
  } | null;
  lastWedge?: {
    lastCommand: string;
    blockedMs: number;
    ts: string;
    /** Who froze the loop: the brain itself, or the machine past the wait ceiling. */
    freezeCause?: "self" | "memory" | "drive";
  } | null;
  /**
   * The brain started after the one before it on this endpoint stopped
   * without an orderly stop (a crash, a kill) and the service started it
   * again. Not set for an update, a restart someone asked for, or a reboot.
   * The window shows one banner per `ts` (`BrainRestartNotice`).
   */
  lastUnplannedRestart?: {
    ts: string;
    chats: number;
    cliSessions: number;
  } | null;
  /**
   * "isolated" means the desktop fell back to an app-owned no-sync brain
   * (phone sync and other machines attach to the channel service, which is down).
   * The pool keeps probing and reinstalling until it migrates back to
   * "primary". "app_fallback" uses the primary socket but disables sync
   * because the desktop owns the brain instead of the machine service.
   */
  runtimeMode: "primary" | "isolated" | "app_fallback";
  /** This desktop owns a no-sync brain on the primary socket for this run. */
  appFallback?: {
    reason: "service_not_registered" | "service_not_running" | "service_install_failed"
      | "predecessor_exit" | "replacement_pid" | "replacement_responsive"
      | "background_item_blocked" | "launchd_register" | "service_status_unreadable";
    since: string;
  } | null;
  versionSkew: {
    state: "none" | "runtime_newer" | "runtime_older" | "build_mismatch" | "role_mismatch" | "unknown";
    appVersion: string | null;
    runtimeVersion: string | null;
    message: string | null;
    updatedAt: string | null;
  };
  serviceInstall: {
    state: LocalRuntimeServiceInstallState;
    attempted: boolean;
    path: string | null;
    message: string | null;
    exitCode: number | null;
    updatedAt: string | null;
    /**
     * The install finished with the service registered and its brain alive but
     * not yet answering on the socket — a brain still coming up. Consumers
     * keep waiting for the endpoint; nothing here needs repairing.
     */
    starting?: boolean;
    /** The install actually (re)started the service child (see `ServiceManagerResult.restarted`). */
    restarted?: boolean;
    /**
     * When the current streak of install attempts began — the first attempt
     * since the desktop last connected successfully. Recovery ages a quiet
     * brain from here, so recurring installs cannot keep it "starting" forever.
     */
    attemptStartedAt?: string | null;
    /** The installer's typed failure stage, when the last install failed. */
    failureStep?: string | null;
  };
  serviceHealth: {
    state: LocalRuntimeServiceHealthState;
    installed: boolean | null;
    running: boolean | null;
    path: string | null;
    message: string | null;
    checkedAt: string | null;
    /**
     * macOS Background Items verdict for the launch agent, read only while it
     * is installed but not running. `requires_approval` means "Allow in the
     * Background" is off for ADE and launchd will never start the brain.
     */
    backgroundItem?: "enabled" | "requires_approval" | "not_registered" | "not_found" | "unknown" | null;
  };
};

/**
 * Whether macOS's "Allow in the Background" switch is what stops the brain.
 * The live Background Items reading wins over the last install's failure:
 * that failure stays recorded until the next install, and a person who has
 * since turned the switch on must not keep reading "blocked".
 */
export function isBackgroundItemBlocked(
  status: Pick<LocalRuntimeStatus, "serviceInstall" | "serviceHealth">,
): boolean {
  const live = status.serviceHealth.backgroundItem;
  if (live === "requires_approval") return true;
  if (live === "enabled") return false;
  return status.serviceInstall.failureStep === "background_item_blocked";
}

export type AppInfo = {
  appVersion: string;
  /**
   * Release channel this build was packaged for. `stable` for every normal
   * build; `beta`/`alpha` builds keep a separate ADE home and are labelled in
   * the shell header.
   */
  packageChannel: AppPackageChannel;
  isPackaged: boolean;
  automationsEnabled: boolean;
  platform: NodeJS.Platform;
  arch: string;
  versions: {
    electron: string;
    chrome: string;
    node: string;
    v8: string;
  };
  env: {
    nodeEnv?: string;
    viteDevServerUrl?: string;
  };
  localRuntime: LocalRuntimeStatus | null;
};

export type AppWelcomeVideoState = {
  videoId: string;
  version: number;
  completedAt: string | null;
  dismissedAt: string | null;
};

/**
 * A git project found on this computer during first-run setup, from the
 * folders Claude Code and Codex sessions ran in. Its linked worktrees become
 * lanes when the project opens.
 */
export type OnboardingProjectCandidate = {
  rootPath: string;
  name: string;
  /** `owner/repo` from the origin remote, when there is one. */
  repoLabel: string | null;
  /** Coding-agent sessions (any importable provider) that ran in this project or its worktrees. */
  chatCount: number;
  /** Of those, the ones active within `ONBOARDING_CHAT_WINDOW_DAYS` (shared/onboardingChatWindow.ts): what setup imports. */
  recentChatCount: number;
  lastActiveAt: number | null;
  /** Which providers those chats came from, in the importer's display order. */
  providers: ExternalSessionProvider[];
  /** Linked worktrees that open as lanes. */
  laneCount: number;
  /** Pre-selected: active recently, with a few chats. */
  suggested: boolean;
  /**
   * Already one of ADE's projects on this computer. Listed so a returning
   * user sees their projects (and can still bring their chats in), never
   * added again.
   */
  inAde: boolean;
};

export type OnboardingProjectDiscovery = {
  /** This computer's name, for "Ready on <name>". */
  machineName: string;
  projects: OnboardingProjectCandidate[];
};

/**
 * One chat setup's import would bring in for a project: a provider session
 * from the last `ONBOARDING_CHAT_WINDOW_DAYS` days that ran in the project or one of its worktrees.
 * `provider` + `id` are the importer's own identity (`externalSessions.list`
 * rows), so a choice made in setup matches the session at import time.
 */
export type OnboardingProjectChat = {
  id: string;
  provider: ExternalSessionProvider;
  /** The provider's title, else the opening prompt on one line; null when neither exists. */
  title: string | null;
  cwd: string | null;
  lastActiveAt: number;
  /** User prompts, when the provider's history gives it cheaply. */
  messageCount: number | null;
};

export type PtyProcessResourceUsageSnapshot = {
  activePtyCount: number;
  ptyProcessCount: number;
  ptyCpuPercent: number | null;
  ptyMemoryMB: number | null;
};

/**
 * Disjoint process-role buckets for resource attribution. Every sampled PID is
 * classified into at most one role. Provider agents and shells are not ADE
 * infrastructure even when they descend from an ADE runtime; descendants that
 * cannot be classified from explicit spawn metadata are "unknown".
 */
export type AppResourceProcessRole =
  | "electron-main"
  | "electron-renderer"
  | "electron-helper"
  | "ade-runtime"
  | "ade-pty-host"
  | "shell"
  | "provider-agent"
  | "unknown";

export type AppResourceRoleUsage = {
  role: AppResourceProcessRole;
  processCount: number;
  cpuPercent: number | null;
  /** Summed resident set size (RSS). Shared pages count once per process, so this is aggregate resident memory — not unique/private memory and not leak evidence. */
  memoryMB: number | null;
};

export type AppResourceProcessSampleInfo = {
  /** "skipped" means nothing was active so no process sample was taken. */
  status: "ok" | "unavailable" | "skipped";
  reason:
    | "timeout"
    | "spawn-error"
    | "exit-code"
    | "oversized-output"
    | "unsupported-platform"
    | "idle"
    | null;
  sampledAt: string | null;
  durationMs: number | null;
};

export type AppResourceUsageSnapshot = PtyProcessResourceUsageSnapshot & {
  sampledAt: string;
  processCount: number;
  cpuPercent: number | null;
  mainCpuPercent: number | null;
  rendererCpuPercent: number | null;
  memoryMB: number | null;
  mainMemoryMB: number | null;
  rendererMemoryMB: number | null;
  freeMemoryMB: number | null;
  totalMemoryMB: number | null;
  /** Availability/staleness of the machine process sample. Absent on legacy peers. */
  processSample?: AppResourceProcessSampleInfo | null;
  /** Disjoint per-role attribution for sampled processes. Absent on legacy peers. */
  roleUsage?: AppResourceRoleUsage[] | null;
};

export type LatestReleaseInfo = {
  version: string;
  htmlUrl: string | null;
  publishedAt: string | null;
  updateAvailable: boolean;
};

export type RecentlyInstalledUpdate = {
  version: string;
  installedAt: string;
  /** The version this install replaced. Absent on records that predate the field. */
  fromVersion?: string;
  /**
   * True when "Update & restart" was pressed on another machine. Nobody here
   * asked for it, so this machine skips the after-update "What's new".
   */
  requestedRemotely?: boolean;
  releaseNotesUrl: string | null;
  githubReleaseUrl: string | null;
  /**
   * Chats ADE armed a "continue" row for before this install. Absent when the
   * user declined the resume, when nothing was running, or on any update that
   * predates the field.
   */
  resumedChats?: UpdateInterruptedChat[];
  /**
   * When the installed notice was dismissed while `resumedChats` were still
   * un-armed. The record outlives the notice for that alone: the next launch
   * still owes these chats a continue row. Absent while the notice is up.
   */
  noticeDismissedAt?: string;
};

/**
 * One chat an update will interrupt: it has a live turn right now, so the
 * restart stops it mid-flight. `title` is the chat's own name.
 */
export type UpdateInterruptedChat = {
  sessionId: string;
  title: string;
  projectName: string;
  /**
   * Where the chat's project lives on its machine. The resume after an install
   * is armed per project, and the chat may belong to one with no tab open.
   * Null for a personal chat; absent from any reader that predates the field.
   */
  projectRoot?: string | null;
  /**
   * False for a chat ADE cannot queue to continue (a personal chat). Absent
   * means it can.
   */
  resumable?: boolean;
  /**
   * What the restart does to it, by the machine's own rule: null continues by
   * itself, otherwise why it stops (`RestartResumeHold`: the setting is off,
   * it is waiting on the user's answer…). Absent from a brain too old to say.
   */
  continueHold?: UpdateChatContinueHold | null;
};

/** Mirrors `RestartResumeHold` in shared/chatAutoResume.ts. */
export type UpdateChatContinueHold = "disabled" | "stale" | "awaiting_user" | "capped" | "archived";

/**
 * Applying an update is one transaction: the app is swapped, the background
 * service is set up for the new app, restarted, and answering. These are its
 * four steps, in order.
 */
export type UpdateTransactionStepId = "swap" | "service" | "restart" | "health";

export type UpdateTransactionStepStatus = "ok" | "failed" | "skipped";

export type UpdateTransactionStep = {
  id: UpdateTransactionStepId;
  status: UpdateTransactionStepStatus;
  detail: string;
};

export type UpdateTransactionResult = {
  ok: boolean;
  version: string | null;
  steps: UpdateTransactionStep[];
  /** One plain line for the renderer. Names the failed step. Empty when ok. */
  failureMessage: string | null;
};

export type AutoUpdateStatus = "idle" | "checking" | "downloading" | "ready" | "installing" | "error";

/** `check` is the feed request itself, before anything is downloaded. */
export type AutoUpdatePhase = "check" | "download" | "staging" | "verification" | "install";

export type AutoUpdateErrorKind =
  | "artifact_too_large"
  | "insufficient_space"
  | "disk_full"
  | "quota"
  | "network"
  /**
   * The release server answers, but ADE's own updater connection fails before
   * it reaches the network, and a fresh connection did not help. Restarting
   * ADE is the fix.
   */
  | "network_stuck"
  | "signature"
  | "permission"
  | "verification"
  | "installer"
  | "unknown";

export type AutoUpdateErrorDetails = {
  kind: AutoUpdateErrorKind;
  phase: AutoUpdatePhase;
  message: string;
  availableBytes: number | null;
  requiredBytes: number | null;
  volumePath: string | null;
  preservesDownload: boolean;
};

export const AUTO_UPDATE_INSTALL_ABORT_REASONS = [
  "refresh_failed",
  "install_preflight_failed",
  "prepare_failed",
  "prepare_timeout",
  "handoff_failed",
] as const;

export type AutoUpdateInstallAbortReason =
  (typeof AUTO_UPDATE_INSTALL_ABORT_REASONS)[number];

/**
 * How far the quit that installs an update got: the updater was asked to
 * quit, macOS Squirrel staged the new bundle, or ADE force-quit a quit that
 * would not finish. One closed list for the pending record and analytics.
 */
export const PENDING_INSTALL_HANDOFF_STEPS = [
  "quit_started",
  "native_staged",
  "quit_escalated_hard_deadline",
  "quit_escalated_post_staging",
] as const;

export type PendingInstallHandoffStep = (typeof PENDING_INSTALL_HANDOFF_STEPS)[number];

export function isPendingInstallHandoffStep(value: unknown): value is PendingInstallHandoffStep {
  return typeof value === "string" && (PENDING_INSTALL_HANDOFF_STEPS as readonly string[]).includes(value);
}

export type AutoUpdatePreferences = {
  /** Automatically restart ADE to install a downloaded update. */
  automaticInstall: boolean;
  /** Require all agent turns and work sessions to be idle before restarting. */
  onlyWhenIdle: boolean;
};

export const DEFAULT_AUTO_UPDATE_PREFERENCES = {
  automaticInstall: false,
  onlyWhenIdle: true,
} as const satisfies AutoUpdatePreferences;

export type AutoUpdateSnapshot = {
  status: AutoUpdateStatus;
  /** Older brains may omit these fields; their updates use the existing in-app flow. */
  installMode?: "automatic" | "manual";
  /** Download page for an installation that cannot update itself. */
  downloadUrl?: string | null;
  currentVersion: string;
  /** Latest version observed from electron-updater's configured feed. */
  latestKnownVersion: string | null;
  version: string | null;
  progressPercent: number | null;
  bytesPerSecond: number | null;
  transferredBytes: number | null;
  totalBytes: number | null;
  releaseNotesUrl: string | null;
  error: string | null;
  errorDetails: AutoUpdateErrorDetails | null;
  recentlyInstalled: RecentlyInstalledUpdate | null;
  /** A consented install that aborted before the native updater could take over. */
  parked: { reason: AutoUpdateInstallAbortReason; at: number } | null;
  /**
   * A previous install quit but came back on the old version. Survives the
   * restart so the UI can say the update did not land instead of silently
   * offering the same version again.
   */
  lastInstallFailed: { targetVersion: string; attempt: number } | null;
  /** Renderer-visible countdown before an idle update is applied. */
  autoApplyPending: { deadlineAt: number } | null;
  /** Explicit user cancellation suppresses another idle countdown until this epoch. */
  autoApplySuppressedUntil: number | null;
  /**
   * Outcome of the post-relaunch update transaction, once it has run. Null
   * until then — most launches are not update relaunches. Optional so every
   * existing snapshot literal keeps compiling.
   */
  updateTransaction?: UpdateTransactionResult | null;
  /** When the update feed last answered a check (epoch ms). Null until one has. */
  lastCheckedAt?: number | null;
  /**
   * The latest check failed while a downloaded update was kept, so the status
   * stays `ready` and `latestKnownVersion` may be out of date. Cleared by the
   * next check the feed answers.
   */
  checkFailure?: { kind: AutoUpdateErrorKind; message: string; at: number } | null;
  /**
   * Update track state. `selected` is the machine's choice
   * (`~/.ade/update-track.json`); `running` is the track of this build. They
   * differ while a switch has not finished. `switching` is the target of a
   * switch started in this launch. Optional so existing literals compile.
   */
  track?: AutoUpdateTrackState;
  /**
   * The newest published build of each track, whichever one this computer
   * follows, so another machine can be offered the newest build on ITS track.
   * A track never read (offline since launch) is null. Absent on builds with
   * no update feed (dev, Alpha) and on older snapshots.
   */
  latestByTrack?: AutoUpdateLatestByTrack;
};

export type AutoUpdateLatestByTrack = { stable: string | null; beta: string | null };

export type AutoUpdateTrackState = {
  selected: UpdateTrack;
  running: UpdateTrack;
  switching: UpdateTrack | null;
};

/** Whether this computer may move to `target`, and if not, why (one sentence). */
export type TrackSwitchCheckResult =
  | { allowed: true; target: UpdateTrack; targetVersion: string | null }
  | { allowed: false; target: UpdateTrack; reason: string };

/** What a track switch request answered; a refusal carries the reason to show. */
export type UpdateTrackSwitchResult =
  | { ok: true; target: UpdateTrack }
  | { ok: false; target: UpdateTrack; reason: string };

export type RuntimeActivityCounts = {
  activeAgentTurns: number;
  activeWorkSessions: number;
  /** Tracked CLI sessions whose runtime reports active execution. */
  activeAgentCliSessions?: number;
};

export type RuntimeActivitySummary = RuntimeActivityCounts & {
  idle: boolean;
};

/**
 * Everything a restart of one machine's ADE stops, answered by that machine's
 * brain (`runtime.updateImpact`) for every project it has open and its
 * personal chats, whether or not a window shows them.
 */
export type RuntimeUpdateImpact = {
  /** Chats with a live turn right now. */
  chats: UpdateInterruptedChat[];
  /**
   * Agent CLI sessions (Claude Code, Codex, …) that are open; a restart closes
   * them, and a brain that sets `cliSessionsReopen` reopens them after.
   */
  cliSessions: number;
  /**
   * True from a brain that reopens its open agent CLIs after a restart (with
   * Continue chats after restarts on). Absent from an older brain, whose CLIs
   * stay closed.
   */
  cliSessionsReopen?: boolean;
  /** Other terminals that are open, busy or quiet; a restart closes them too. */
  terminals: number;
  /**
   * That machine's "Continue chats after restarts". Absent from a brain too
   * old to report it.
   */
  continueAfterRestart?: boolean;
};

export type UpdateInstallImpactPhone = {
  deviceId: string;
  deviceName: string;
};

/**
 * What an update would stop on one machine, as a client shows it before the
 * update runs.
 */
export type UpdateImpact = RuntimeUpdateImpact & {
  /**
   * False when the machine did not answer in time, so the rest means
   * "unknown", not "nothing is running".
   */
  checked: boolean;
  /**
   * Set when the machine's ADE is too old to name everything it runs: more
   * work is running than `chats` lists, and that is all it can say.
   */
  busyWithoutDetail?: boolean;
};

/**
 * What stops or drops while ADE (and its brain service) restarts this
 * computer for an update: its running work, and the phones connected to it.
 * A chat on another machine is not interrupted, so it never appears here.
 */
export type UpdateInstallImpact = UpdateImpact & {
  connectedPhones: UpdateInstallImpactPhone[];
};

export type ProjectInfo = {
  rootPath: string;
  displayName: string;
  baseRef: string;
};

export type WorktreeParentRef = {
  rootPath: string;
  displayName: string;
};

export type WorktreeParentInfo = WorktreeParentRef & {
  isKnownAdeProject: boolean;
  existingLane: {
    id: string;
    name: string;
    branchRef: string;
    color: string | null;
    laneType: string;
  } | null;
};

export type ProjectPathInspection = {
  inputPath: string;
  worktreeRoot: string | null;
  kind: "not-git" | "repo-root" | "ade-managed-worktree" | "linked-worktree";
  branchRef: string | null;
  parent: WorktreeParentInfo | null;
  standaloneState: { chatCount: number; laneCount: number } | null;
};

export type OpenProjectBinding =
  | {
      kind: "local";
      key: string;
      rootPath: string;
      displayName: string;
      /** Credential-free origin used to join this checkout across machines. */
      gitOriginUrl?: string | null;
    }
  | {
      kind: "remote";
      key: string;
      targetId: string;
      runtimeName: string;
      /** Transport that owns the project path; missing legacy values mean SSH. */
      transport?: "ssh" | "paired";
      hostname?: string;
      projectId: string;
      rootPath: string;
      displayName: string;
      /** Credential-free origin used to join this checkout across machines. */
      gitOriginUrl?: string | null;
      /**
       * The remote project's icon as a base64 data URL, resolved on the host
       * machine. Lets the project tab show the real project logo instead of a
       * blank folder. Null/absent when the host couldn't resolve an icon.
       */
      iconDataUrl?: string | null;
    };

/**
 * Sent to a window when a project tab dragged out of another window is
 * released over its tab strip. `screenOffsetX` is the release point measured
 * from the target window's left edge in screen points, so the tab lands where
 * the user dropped it.
 */
export type ProjectTabAdoptRequest = {
  binding: OpenProjectBinding;
  screenOffsetX: number;
};

/** A project binding on another machine. */
export type RemoteOpenProjectBinding = Extract<OpenProjectBinding, { kind: "remote" }>;

export type AppNavigationTarget =
  | {
      kind: "work" | "chat";
      sessionId?: string | null;
      laneId?: string | null;
      envelope?: DeeplinkEnvelope | null;
      event?: number | null;
      offset?: number | null;
      ownership?: DeeplinkOwnership | null;
      /** From a link: the account project (`ap_…`), with or without the pair. */
      accountProjectId?: string | null;
      /**
       * From Activity: the chat's computer can't answer (deleted, asleep or
       * unreachable), so it opens from the account's saved copy, as the Work
       * list shows it. Never a pair or a wake.
       */
      savedCopy?: boolean;
    }
  | {
      kind: "file";
      path: string;
      line?: number | null;
      laneId?: string | null;
    }
  | {
      kind: "commit";
      sha: string;
      laneId?: string | null;
      /** The machine that owns `laneId`, when the caller knows it. */
      machineId?: string | null;
      envelope?: DeeplinkEnvelope | null;
    }
  | {
      kind: "artifact";
      artifactId: string;
      envelope?: DeeplinkEnvelope | null;
    }
  | {
      kind: "lane";
      laneId: string;
      /** The machine that owns `laneId`, when the caller knows it. */
      machineId?: string | null;
      sessionId?: string | null;
      envelope?: DeeplinkEnvelope | null;
      /** From a link: the account machine and project that own the lane. */
      ownership?: DeeplinkOwnership | null;
      /** From a link: the account project (`ap_…`), with or without the pair. */
      accountProjectId?: string | null;
    }
  | {
      /** One automation run: the Automations page opens the rule's History on it. */
      kind: "automation-run";
      ruleId: string;
      runId: string;
      /** From a link: the account machine and project that own the rule. */
      ownership?: DeeplinkOwnership | null;
      /** From a link: the account project (`ap_…`), with or without the pair. */
      accountProjectId?: string | null;
    }
  | {
      kind: "pr";
      prId?: string | null;
      prNumber?: number | null;
      laneId?: string | null;
      detailTab?: "overview" | "files" | "checks" | null;
      // For inbound deeplinks: when the PR isn't local yet, the renderer needs the
      // owner/name to either jump to the PRs tab pre-filtered or fall back to the
      // create-lane-from-PR-branch modal.
      repoOwner?: string | null;
      repoName?: string | null;
      ownership?: DeeplinkOwnership | null;
      /** From a link: the account project (`ap_…`), with or without the pair. */
      accountProjectId?: string | null;
    }
  | {
      kind: "branch";
      // Cross-machine deeplink target. The renderer opens the existing
      // "Create lane from PR branch" preflight modal with these inputs;
      // if a lane already exists for this branch the renderer routes to it
      // instead of showing the modal.
      repoOwner: string;
      repoName: string;
      branch: string;
      prNumber?: number | null;
    }
  | {
      /**
       * A settings tab, optionally anchored at a specific setting. Lets
       * surfaces outside the router tree (the Activity popover) hand off to
       * Settings without taking a `useNavigate` dependency.
       */
      kind: "settings";
      tab?: string | null;
      anchor?: string | null;
      /** A manifest entry id; its tab and anchor win over `tab`/`anchor`. */
      entryId?: string | null;
      /** The machine a Computer page opens for. Null or absent: the default. */
      machineId?: string | null;
      /**
       * An ADE Cloud invite code to fill in Settings › Account's code box
       * (`ade://invite/<CODE>`). The page gets it as `?invite=<CODE>`.
       */
      inviteCode?: string | null;
      /**
       * An ADE Cloud lane kept without a computer, for Settings › ADE Cloud to
       * open its row (New computer, Delete). The page gets it as `?lane=<id>`.
       */
      cloudLaneId?: string | null;
    }
  | {
      /** A page from `shared/openPlaces.ts`. Only a chat chip click sends it. */
      kind: "open-place";
      place: string;
    }
  | {
      /** A lane another account shares with this one (an invite link). No project needed. */
      kind: "lane-share";
      grantId: string;
    }
  | {
      kind: "linear-issue";
      // Linear coding-tool hand-off. The renderer resolves the actual lane
      // by looking up lane.linearIssue.identifier; if no lane matches, the
      // user is offered a fallback (e.g., open lanes filtered by branch).
      issueIdentifier: string;
      branch?: string | null;
    }
  | {
      kind: "route";
      route: string;
    }
  | {
      /**
       * A link to an account project that no reachable computer can open
       * (main resolves the link's `accountProjectId` first), or an Activity
       * item or link whose copy is on an ADE Cloud computer that sleeps. `no-copy` opens
       * the repository tab with no machine; `removed` and `unknown` say so.
       */
      kind: "account-project";
      accountProjectId: string;
      name?: string | null;
      reason: "no-copy" | "removed" | "unknown";
      /** With `savedCopy`: the chat to open from its saved copy once the tab is open. */
      sessionId?: string | null;
      laneId?: string | null;
      savedCopy?: boolean;
      /** With `savedCopy`: the chat's repository (`host/owner/name`), so a tab already showing it opens the chat in place. */
      projectKey?: string | null;
    }
  | {
      kind: "files-external";
      /** Absolute local path requested by Finder/Open With or a native OS drop. */
      path: string;
    };

/**
 * Why an open from a link or Activity did not happen, as a notice in a
 * window. `retryAttentionItem`: the Activity row whose open failed after it
 * took this window; the notice stays, with a Retry that opens the row again.
 */
export type AppNavigationFailure = {
  title: string;
  message: string;
  detail: string;
  expected?: boolean;
  retryAttentionItem?: AttentionItem;
};

export type AppNavigationRequest = {
  target: AppNavigationTarget;
  source?: "desktop" | "cli" | string;
};

/**
 * Window-zoom command dispatched from the native View menu to the renderer so
 * menu/keyboard zoom flows through the same path as the in-app zoom counter
 * (display %, persistence, and the macOS traffic-light inset stay in sync).
 */
export type AppZoomCommand = "in" | "out" | "reset";

/**
 * A native-menu command the renderer, not the menu, decides what to do with.
 *
 * Same reason as `AppZoomCommand`: Electron consumes a menu accelerator in the
 * browser process before any renderer keydown fires, and the built-in browser's
 * page has focus in a *different* WebContents entirely — so ⌘F and ⌘W can only
 * reach the pane as a command sent down from the menu. A surface claims one
 * (`lib/appMenuCommands`) and the app-wide default runs only if nobody did.
 */
export type AppMenuCommand = "find" | "close-tab";

/**
 * The one payload every native-menu command travels in.
 *
 * Zoom and menu commands are the same mechanism — an accelerator the browser
 * process ate, handed down for a renderer surface to claim — so they share one
 * channel (`IPC.appCommand`) and one dispatcher in main. `kind` is what tells
 * the preload which of the two renderer subscriptions to fan it out to.
 */
export type AppCommandPayload =
  | { kind: "zoom"; command: AppZoomCommand }
  | { kind: "menu"; command: AppMenuCommand };

export type AppNavigationResult = {
  ok: boolean;
  mode: "desktop" | "unavailable";
  windowId?: number | null;
  route?: string;
  message?: string;
};

export type ProjectBrowseInput = {
  partialPath?: string;
  cwd?: string | null;
  limit?: number;
};

export type ProjectBrowseEntry = {
  name: string;
  fullPath: string;
  isGitRepo: boolean;
  /**
   * When the entry is a linked git worktree, the repo it belongs to. Populated
   * cheaply from the `.git` gitdir pointer (no git shell-out) for git entries.
   */
  worktreeOf?: WorktreeParentRef;
};

export type ProjectLanguageShare = {
  name: string;
  fraction: number;
};

export type ProjectLastCommit = {
  subject: string;
  isoDate: string;
  shortSha: string;
};

export type ProjectDirtyBreakdown = {
  staged: number;
  unstaged: number;
  untracked: number;
};

export type ProjectDetail = {
  rootPath: string;
  isGitRepo: boolean;
  worktreeOf?: WorktreeParentRef;
  branchName: string | null;
  dirtyCount: number | null;
  /** Split of the dirty count into staged / unstaged / untracked for the hover tooltip. */
  dirtyBreakdown: ProjectDirtyBreakdown | null;
  aheadBehind: { ahead: number; behind: number } | null;
  lastCommit: ProjectLastCommit | null;
  readmeExcerpt: string | null;
  languages: ProjectLanguageShare[];
  laneCount: number | null;
  lastOpenedAt: string | null;
  subdirectoryCount: number | null;
};

export type ProjectBrowseResult = {
  inputPath: string;
  resolvedPath: string;
  directoryPath: string;
  parentPath: string | null;
  exactDirectoryPath: string | null;
  openableProjectRoot: string | null;
  entries: ProjectBrowseEntry[];
};

export type ClearLocalAdeDataArgs = {
  packs?: boolean;
  logs?: boolean;
  transcripts?: boolean;
};

export type ClearLocalAdeDataResult = {
  deletedPaths: string[];
  clearedAt: string;
};

export type RecentProjectRemoteRef = {
  targetId: string;
  projectId: string;
  /** Human-friendly machine name shown on the recents row chip. */
  runtimeName: string;
  hostname: string;
  /** Transport that owns the project path; missing legacy values mean SSH. */
  transport?: "ssh" | "paired";
  /** Credential-free origin retained so offline recents can still auto-bind. */
  gitOriginUrl?: string | null;
  /** Host-resolved project logo for remote recents, when available. */
  iconDataUrl?: string | null;
};

export type RecentProjectSummary = {
  rootPath: string;
  displayName: string;
  lastOpenedAt: string;
  exists: boolean;
  worktreeOf?: WorktreeParentRef;
  laneCount?: number;
  /** Defaults to "local" when absent (back-compat with older callers). */
  kind?: "local" | "remote";
  /** Present iff kind === "remote". */
  remote?: RecentProjectRemoteRef;
  /**
   * The repo's `origin` remote, when it has one. Normalized through
   * `normalizeGitRemoteIdentity` this is what joins a local checkout and a
   * remote checkout of the same repository into a single project tab.
   */
  gitOriginUrl?: string | null;
  /** Pinned recents sort above the recency order. */
  pinned?: boolean;
  /** The repository's main folder on this computer, and the folder its CTO lives in (`RegisteredCheckoutRank`). */
  isMain?: boolean;
  holdsCto?: boolean;
};

export type ProjectFindForRepoArgs = {
  repoOwner: string;
  repoName: string;
};

/** A known local project (active or recent) whose git origin matches the repo. */
export type ProjectFindForRepoResult = {
  rootPath: string;
  displayName: string;
  /**
   * Set when the only copy is on another machine of the account: the link
   * opens the project there. A project is the repository, so a copy on any
   * connected machine answers.
   */
  remote?: { targetId: string; projectId: string; machineName: string };
} | null;

export type CreateProjectInput = {
  name: string;
  parentDir: string;
};

export type CreateProjectResult = {
  rootPath: string;
};

export type CloneProjectInput = {
  url: string;
  parentDir: string;
  name?: string;
  githubAuthHeader?: string;
};

export type CloneProjectResult = {
  rootPath: string;
  /**
   * True when the clone signed in with another computer's one-shot header
   * (`githubAuthHeader`) and this computer has no GitHub sign-in of its own:
   * its fetch and push won't sign in until GitHub is connected there. The
   * header is never stored. Absent otherwise, and from an older ADE.
   */
  githubSignInMissing?: boolean;
};

export type MyGitHubRepoSummary = {
  owner: string;
  name: string;
  fullName: string;
  isPrivate: boolean;
  pushedAt: string | null;
  defaultBranch: string;
  htmlUrl: string;
  cloneUrl: string;
  sshUrl: string;
};

export type ListMyGitHubReposInput = {
  search?: string;
};

export type ListMyGitHubReposResult = {
  repos: MyGitHubRepoSummary[];
};

export type PublishProjectInput = {
  owner?: string;
  name: string;
  description?: string;
  isPrivate: boolean;
};

export type PublishProjectResult = {
  state: "pushed" | "remote_added";
  owner: string;
  name: string;
  fullName: string;
  htmlUrl: string;
  /** The repository's real visibility. Optional for older runtimes. */
  isPrivate?: boolean;
};

export type ProjectIcon = {
  dataUrl: string | null;
  sourcePath: string | null;
  mimeType: string | null;
};

export type ProviderMode = "guest" | "subscription";

/** Universal model identifier, e.g. "anthropic/claude-sonnet-5" or "openai/gpt-5.3-codex" */
export type ModelId = string;

// react-resizable-panels uses a map of panel id -> percentage (0..100)
export type DockLayout = Record<string, number>;

export type OnboardingStatus = {
  completedAt: string | null;
  dismissedAt: string | null;
  freshProject?: boolean;
};

export type OnboardingDetectionIndicator = {
  file: string;
  type: string;
  confidence: number;
};

export type OnboardingDetectionResult = {
  projectTypes: string[];
  indicators: OnboardingDetectionIndicator[];
  suggestedConfig: import("./config").ProjectConfigFile;
  suggestedWorkflows: Array<{ path: string; kind: "github-actions" | "gitlab-ci" | "other" }>;
};

export type KeybindingOverride = {
  id: string;
  binding: string;
};

export type KeybindingDefinition = {
  id: string;
  description: string;
  defaultBinding: string;
  /**
   * Where the shortcut is listened for. `chat` acts on the prompt box you last
   * worked in, wherever it is; `terminal` is answered by the terminal tool
   * while focus is inside it, before the shell sees the key.
   */
  scope: "global" | "lanes" | "work" | "chat" | "terminal" | "files" | "conflicts" | "history" | "home";
};

export type KeybindingsSnapshot = {
  definitions: KeybindingDefinition[];
  overrides: KeybindingOverride[];
};

export type AgentTool = {
  id: string;
  label: string;
  command: string;
  installed: boolean;
  detectedPath: string | null;
  detectedVersion: string | null;
};
