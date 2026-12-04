import type { ProviderCompactionSettings } from "../compactionSettings";
// ---------------------------------------------------------------------------
// Configuration types
// ---------------------------------------------------------------------------

import type { ProviderMode, ModelId } from "./core";
import type { AgentChatModelInfo, AgentChatPermissionMode, AgentChatSession } from "./chat";
import type { LaneType } from "./lanes";
import type { BudgetCapConfig } from "./usage";
import type { ModelConfig, ThinkingLevel } from "./models";
import type { LinearSyncConfig } from "./linearSync";
import type { LocalProviderFamily } from "../modelRegistry";
import type { CloudTierId } from "../cloudTiers";
import { LANE_SETUP_PLATFORM_FIELDS } from "../laneSetupPlatform";

export type TestRunStatus = "running" | "passed" | "failed" | "canceled" | "timed_out";
export type TestSuiteTag = "unit" | "lint" | "integration" | "e2e" | "custom";

export type TestSuiteDefinition = {
  id: string;
  name: string;
  command: string[];
  cwd: string;
  env: Record<string, string>;
  timeoutMs: number | null;
  tags: TestSuiteTag[];
};

export type ConfigTestSuiteDefinition = {
  id: string;
  name?: string;
  command?: string[];
  cwd?: string;
  env?: Record<string, string>;
  timeoutMs?: number;
  tags?: TestSuiteTag[];
};

export type LaneOverlayMatch = {
  laneIds?: string[];
  laneTypes?: LaneType[];
  namePattern?: string;
  branchPattern?: string;
  tags?: string[];
};

export type LaneOverlayOverrides = {
  env?: Record<string, string>;
  cwd?: string;
  testSuiteIds?: string[];
  /** Port range override for lane (e.g. { start: 3100, end: 3199 }) */
  portRange?: { start: number; end: number };
  /** Proxy hostname override (e.g. "feat-auth.localhost") */
  proxyHostname?: string;
  /** Lane environment initialization config override */
  envInit?: LaneEnvInitConfig;
};

// --- Lane Environment Init types (Phase 5 W1) ---

export type LaneEnvInitStepKind = "env-files" | "docker" | "dependencies" | "mount-points" | "copy-paths" | "setup-script";

export type LaneEnvInitStepStatus = "pending" | "running" | "completed" | "failed" | "skipped";

export type LaneEnvInitStep = {
  kind: LaneEnvInitStepKind;
  label: string;
  status: LaneEnvInitStepStatus;
  error?: string;
  /**
   * Failed because a signal ADE did not send stopped its command (SIGTERM to
   * the brain's whole service on a restart, say), not because the command failed.
   */
  stoppedBySignal?: boolean;
  durationMs?: number;
};

export type LaneEnvInitProgress = {
  laneId: string;
  steps: LaneEnvInitStep[];
  startedAt: string;
  completedAt?: string;
  overallStatus: "pending" | "running" | "completed" | "failed";
};

export type LaneEnvInitEvent = {
  type: "lane-env-init";
  progress: LaneEnvInitProgress;
};

export type LaneEnvFileConfig = {
  /** Source path relative to project root (e.g. ".env.template") */
  source: string;
  /** Destination path relative to worktree root (e.g. ".env") */
  dest: string;
  /** Template variables to substitute (e.g. { PORT: "{{port}}", HOSTNAME: "{{hostname}}" }) */
  vars?: Record<string, string>;
};

export type LaneDockerConfig = {
  /** Path to docker-compose file relative to project root. Optional on partial overrides before merge. */
  composePath?: string;
  /** Service names to start (empty = all) */
  services?: string[];
  /** Project name prefix for isolation (lane slug appended) */
  projectPrefix?: string;
};

export type LaneDependencyInstallConfig = {
  /** Command to run (e.g. ["npm", "install"] or ["pip", "install", "-r", "requirements.txt"]) */
  command: string[];
  /** Working directory relative to worktree root */
  cwd?: string;
};

export type LaneMountPointConfig = {
  /** Source path relative to .ade/ (e.g. "agent-profiles/default.json") */
  source: string;
  /** Destination path relative to worktree root */
  dest: string;
};

export type LaneCopyPathConfig = {
  /** Source path relative to project root (e.g. ".claude", ".vscode/settings.json") */
  source: string;
  /** Destination path relative to worktree root (defaults to same as source if omitted) */
  dest?: string;
};

export type LaneEnvInitConfig = {
  /** Environment files to copy/template */
  envFiles?: LaneEnvFileConfig[];
  /** Docker Compose services to start */
  docker?: LaneDockerConfig;
  /** Dependency install commands */
  dependencies?: LaneDependencyInstallConfig[];
  /** Runtime mount points for agent profiles/context */
  mountPoints?: LaneMountPointConfig[];
  /** Files and directories to copy from project root into the worktree */
  copyPaths?: LaneCopyPathConfig[];
  /**
   * Shell commands / script to run after every other init step completes.
   * Carried here (not only on the template) so every path that runs env init —
   * lane create, applyTemplate, initEnv, unarchive-with-recreate — executes it.
   */
  setupScript?: LaneSetupScriptConfig;
};

export type LaneOverlayPolicy = {
  id: string;
  name: string;
  enabled: boolean;
  match: LaneOverlayMatch;
  overrides: LaneOverlayOverrides;
};

export type ConfigLaneOverlayPolicy = {
  id: string;
  name?: string;
  enabled?: boolean;
  match?: LaneOverlayMatch;
  overrides?: LaneOverlayOverrides;
};

// --- Lane Setup Script types ---

/** Platform-specific setup script configuration for lane initialization. */
export type LaneSetupScriptConfig = {
  /** Generic setup commands (fallback for all platforms) */
  commands?: string[];
  /** Unix-specific setup commands (takes precedence on macOS/Linux) */
  unixCommands?: string[];
  /** macOS-only setup commands (take precedence over `unixCommands` on macOS) */
  macosCommands?: string[];
  /** Linux-only setup commands (take precedence over `unixCommands` on Linux, e.g. ADE Cloud) */
  linuxCommands?: string[];
  /** Windows-specific setup commands (takes precedence on Windows) */
  windowsCommands?: string[];
  /** Path to a script file relative to project root (fallback) */
  scriptPath?: string;
  /** Path to a Unix-specific script file (takes precedence on macOS/Linux) */
  unixScriptPath?: string;
  /** Path to a macOS-only script file (takes precedence over `unixScriptPath` on macOS) */
  macosScriptPath?: string;
  /** Path to a Linux-only script file (takes precedence over `unixScriptPath` on Linux) */
  linuxScriptPath?: string;
  /** Path to a Windows-specific script file (takes precedence on Windows) */
  windowsScriptPath?: string;
  /**
   * When true, $PRIMARY_WORKTREE_PATH (or %PRIMARY_WORKTREE_PATH%) is available
   * in commands/scripts, referencing the primary lane's worktree root.
   */
  injectPrimaryPath?: boolean;
};

/**
 * Does this setup script actually run anything?
 *
 * True when at least one command or script path is configured for some
 * platform. `injectPrimaryPath` on its own configures nothing to run, so a
 * config carrying only that key is NOT a setup script — persisting one emits an
 * init step that always "succeeds" without doing anything, and showing one
 * tells the user a script will run when none will.
 *
 * Platform-agnostic and trim-aware, and deliberately shared: the config
 * coercer, the platform resolver and the template editor must agree, or the UI
 * shows a script the executor skips (or the reverse).
 */
export function laneSetupScriptHasWork(
  script: LaneSetupScriptConfig | undefined | null,
): script is LaneSetupScriptConfig {
  if (!script) return false;
  const hasCommand = (list: string[] | undefined): boolean =>
    Array.isArray(list) && list.some((entry) => typeof entry === "string" && entry.trim().length > 0);
  const hasPath = (value: string | undefined): boolean =>
    typeof value === "string" && value.trim().length > 0;
  return LANE_SETUP_PLATFORM_FIELDS.some(
    (field) => hasCommand(script[field.commandsKey]) || hasPath(script[field.scriptKey]),
  );
}

/**
 * Is this setup script worth keeping in a config layer? True when it has work
 * (`laneSetupScriptHasWork`) or an explicit per-OS command list, even an empty
 * one: `linuxCommands: []` means "run nothing on Linux", and dropping it while
 * parsing or normalizing would let that layer's setup fall back to another.
 * `injectPrimaryPath` alone still keeps nothing. The resolver still runs an
 * empty list as nothing.
 */
export function laneSetupScriptIsConfigured(
  script: LaneSetupScriptConfig | undefined | null,
): script is LaneSetupScriptConfig {
  if (laneSetupScriptHasWork(script)) return true;
  return Boolean(script) && LANE_SETUP_PLATFORM_FIELDS.some(
    (field) => field.key !== "shared" && Array.isArray(script![field.commandsKey]),
  );
}

// --- Lane Cleanup / Lifecycle types ---

/**
 * What cleanup does to lanes. A lane is active, archived (hidden, nothing
 * deleted, one click to restore) or deleted; these rules move lanes along that
 * line. Every duration is in days, and 0 means off.
 *
 * The keys before these (`cleanupIntervalHours`, `autoArchiveAfterHours`,
 * `maxActiveLanes`, `reclaimArchivedAfterHours`, `autoDeleteArchivedAfterHours`)
 * are still read from older files and turned into these (see
 * `coerceLaneCleanupConfig`), never written. New names on purpose: an older
 * ADE reading the same file drops keys it does not know, and would read a
 * number of days under an old name as hours.
 */
export type LaneCleanupConfig = {
  /** Archive idle lanes with nothing unsaved whose work is merged, after this many days. Absent or 0 = off. */
  archiveIdleAfterDays?: number;
  /**
   * Days after a lane was archived that its folder is due to be freed up:
   * the folder goes, the branch and chats stay. Absent = 14; 0 = off.
   */
  freeUpSpaceAfterDays?: number;
  /**
   * `ask` (default): nothing is removed; the archive reminder and Settings →
   * Archive point at the lane. `auto`: cleanup removes the folder itself, with
   * the same checks as a person's Free up space.
   */
  freeUpSpaceMode?: LaneFreeUpSpaceMode;
  /** Delete archived lanes this many days after they were archived. Absent or 0 = off. */
  deleteArchivedAfterDays?: number;
  /** An automatic delete also deletes the lane's local branch. Never the remote one. Default false. */
  deleteLocalBranchOnAutoDelete?: boolean;
  /**
   * Remove rebuildable build output (node_modules, dist, .next, ...) from lane
   * worktrees idle this many days. Absent = 7 (on by default); 0 = off.
   */
  cleanBuildOutputAfterDays?: number;
};

export type LaneFreeUpSpaceMode = "ask" | "auto";

// --- Lane Template types (Phase 5 W2) ---

/** A reusable lane initialization recipe stored in project config (local.yaml / ade.yaml). */
export type LaneTemplate = {
  id: string;
  name: string;
  description?: string;
  /** Environment files to copy/template */
  envFiles?: LaneEnvFileConfig[];
  /** Docker Compose services to start */
  docker?: LaneDockerConfig;
  /** Dependency install commands */
  dependencies?: LaneDependencyInstallConfig[];
  /** Runtime mount points for agent profiles/context */
  mountPoints?: LaneMountPointConfig[];
  /** Files and directories to copy from project root into the worktree */
  copyPaths?: LaneCopyPathConfig[];
  /** Port range for lanes created with this template */
  portRange?: { start: number; end: number };
  /** Extra environment variables to set */
  envVars?: Record<string, string>;
  /** Post-creation setup script (runs after env init, supports $PRIMARY_WORKTREE_PATH) */
  setupScript?: LaneSetupScriptConfig;
};

/** Lenient version of LaneTemplate for YAML config parsing. */
export type ConfigLaneTemplate = {
  id: string;
  name?: string;
  description?: string;
  envFiles?: LaneEnvFileConfig[];
  docker?: LaneDockerConfig;
  dependencies?: LaneDependencyInstallConfig[];
  mountPoints?: LaneMountPointConfig[];
  copyPaths?: LaneCopyPathConfig[];
  portRange?: { start: number; end: number };
  envVars?: Record<string, string>;
  setupScript?: LaneSetupScriptConfig;
};

/**
 * Internal config sentinel used to explicitly override an inherited shared
 * default template with "no default" in local config.
 */
export const NO_DEFAULT_LANE_TEMPLATE = "__ade_none__";

export type NewLaneBaseSource = "local" | "remote";

/**
 * The fully-defaulted `git` block of an effective config. Use this when
 * building an `EffectiveProjectConfig` (including in tests) so adding a git
 * setting doesn't require editing every fixture that never cared about it.
 */
export function defaultEffectiveGitConfig(
  overrides: Partial<EffectiveProjectConfig["git"]> = {},
): EffectiveProjectConfig["git"] {
  return { ...overrides };
}

/** IPC args for listing templates */
export type ListLaneTemplatesArgs = Record<string, never>;

/** IPC args for getting a single template */
export type GetLaneTemplateArgs = { templateId: string };

/** IPC args for getting/setting default template */
export type GetDefaultLaneTemplateArgs = Record<string, never>;
export type SetDefaultLaneTemplateArgs = { templateId: string | null };

/** IPC args for applying a template to lane env init */
export type ApplyLaneTemplateArgs = { laneId: string; templateId: string };

/** IPC args for saving (create/update) a template */
export type SaveLaneTemplateArgs = { template: LaneTemplate };

/** IPC args for deleting a template */
export type DeleteLaneTemplateArgs = { templateId: string };

// --- Port Allocation & Lease types (Phase 5 W3) ---

export type PortLeaseStatus = "active" | "released" | "orphaned";

/** A port range lease assigned to a specific lane. */
export type PortLease = {
  laneId: string;
  rangeStart: number;
  rangeEnd: number;
  status: PortLeaseStatus;
  leasedAt: string;
  releasedAt?: string;
};

/** Event payload for port allocation changes. */
export type PortAllocationEvent = {
  type: "port-lease-acquired" | "port-lease-released" | "port-conflict-detected" | "port-conflict-resolved";
  lease?: PortLease;
  conflict?: PortConflict;
};

/** Describes a port conflict between two lanes. */
export type PortConflict = {
  port: number;
  laneIdA: string;
  laneIdB: string;
  detectedAt: string;
  resolved: boolean;
  resolvedAt?: string;
};

/** Port allocation configuration. */
export type PortAllocationConfig = {
  /** Base port for range allocation (default: 3000) */
  basePort: number;
  /** Number of ports per lane (default: 100) */
  portsPerLane: number;
  /** Maximum port number allowed (default: 9999) */
  maxPort: number;
};

/** IPC args for port allocation queries. */
export type GetPortLeaseArgs = { laneId: string };
export type ListPortLeasesArgs = Record<string, never>;
export type ListPortConflictsArgs = Record<string, never>;
export type AcquirePortLeaseArgs = { laneId: string };
export type ReleasePortLeaseArgs = { laneId: string };

// --- Per-Lane Hostname Isolation & Preview types (Phase 5 W4) ---

export type ProxyRouteStatus = "active" | "inactive" | "error";

/** A proxy route mapping a hostname to a lane's dev server port. */
export type ProxyRoute = {
  laneId: string;
  hostname: string;
  targetPort: number;
  status: ProxyRouteStatus;
  createdAt: string;
};

/** Overall proxy server status. */
export type ProxyStatus = {
  running: boolean;
  proxyPort: number;
  routes: ProxyRoute[];
  startedAt?: string;
  error?: string;
};

/** Proxy configuration. */
export type ProxyConfig = {
  /** Port the reverse proxy listens on (default: 8080) */
  proxyPort: number;
  /** Hostname suffix for lane routing (default: ".localhost") */
  hostnameSuffix: string;
};

/** Preview URL info for a lane. */
export type LanePreviewInfo = {
  laneId: string;
  hostname: string;
  previewUrl: string;
  proxyPort: number;
  targetPort: number;
  active: boolean;
};

/** Event payload for proxy/preview changes. */
export type LaneProxyEvent = {
  type: "proxy-started" | "proxy-stopped" | "route-added" | "route-removed" | "route-error";
  status?: ProxyStatus;
  route?: ProxyRoute;
  error?: string;
};

/** IPC args for proxy/preview operations. */
export type AddProxyRouteArgs = { laneId: string; targetPort: number };
export type RemoveProxyRouteArgs = { laneId: string };
export type GetPreviewInfoArgs = { laneId: string };
export type OpenPreviewArgs = { laneId: string };
export type StartProxyArgs = { port?: number };

// --- OAuth Redirect Handling types (Phase 5 W5) ---

export type OAuthRoutingMode = "state-parameter" | "hostname";

export type OAuthSessionStatus = "pending" | "active" | "completed" | "failed";

/** Tracks a single OAuth callback that passed through the proxy. */
export type OAuthSession = {
  id: string;
  laneId: string;
  provider?: string;
  status: OAuthSessionStatus;
  callbackPath: string;
  createdAt: string;
  completedAt?: string;
  error?: string;
};

/** Configuration for OAuth redirect handling. */
export type OAuthRedirectConfig = {
  /** Whether OAuth callback interception is enabled (default: true). */
  enabled: boolean;
  /** URL paths recognised as OAuth callbacks. */
  callbackPaths: string[];
  /** Primary routing strategy. */
  routingMode: OAuthRoutingMode;
};

/** Runtime status of the OAuth redirect service. */
export type OAuthRedirectStatus = {
  enabled: boolean;
  routingMode: OAuthRoutingMode;
  activeSessions: OAuthSession[];
  callbackPaths: string[];
};

/** Event payload for OAuth redirect changes. */
export type OAuthRedirectEvent = {
  type:
    | "oauth-callback-routed"
    | "oauth-session-started"
    | "oauth-session-completed"
    | "oauth-session-failed"
    | "oauth-config-changed";
  session?: OAuthSession;
  status?: OAuthRedirectStatus;
  error?: string;
};

/** Provider-specific redirect URI info for the copy-helper. */
export type RedirectUriInfo = {
  provider: string;
  uris: string[];
  instructions: string;
};

/** IPC args for OAuth redirect operations. */
export type UpdateOAuthRedirectConfigArgs = Partial<OAuthRedirectConfig>;
export type GenerateRedirectUrisArgs = { provider?: string };
export type EncodeOAuthStateArgs = { laneId: string; originalState: string };
export type DecodeOAuthStateArgs = { encodedState: string };
export type DecodeOAuthStateResult = { laneId: string; originalState: string } | null;

// --- Runtime Diagnostics types (Phase 5 W6) ---

export type LaneHealthStatus = "healthy" | "degraded" | "unhealthy" | "unknown";

export type LaneHealthIssue = {
  type: "port-unresponsive" | "proxy-route-missing" | "port-conflict" | "env-init-failed";
  message: string;
  actionLabel?: string;
  actionType?: "reassign-port" | "restart-proxy" | "reinit-env" | "enable-fallback" | "refresh-preview";
};

export type LaneHealthCheck = {
  laneId: string;
  status: LaneHealthStatus;
  portResponding: boolean;
  respondingPort: number | null;
  proxyRouteActive: boolean;
  fallbackMode: boolean;
  lastCheckedAt: string;
  issues: LaneHealthIssue[];
};

export type RuntimeDiagnosticsStatus = {
  lanes: LaneHealthCheck[];
  proxyRunning: boolean;
  proxyPort: number;
  totalRoutes: number;
  activeConflicts: number;
  fallbackLanes: string[];
};

/** One running ADE-owned OpenCode server. */
export type OpenCodeRuntimeEntry = {
  /** Server profile key: a shared one (per set of project settings, or personal chats) or a per-config one. */
  key: string;
  url: string;
  pid: number | null;
  isolated: boolean;
  /** A long-lived server many chats share, rather than one chat's own profile. */
  shared: boolean;
  refCount: number;
  listenerCount: number;
  startedAt: number;
  lastUsedAt: number;
};

export type OpenCodeRuntimeSnapshot = {
  sharedCount: number;
  /** Servers of per-config profiles (own MCP servers, a preset, an isolated surface). */
  dedicatedCount: number;
  entries: OpenCodeRuntimeEntry[];
};

export type RuntimeDiagnosticsEvent = {
  type: "health-updated" | "fallback-activated" | "fallback-deactivated" | "diagnostics-refresh";
  laneId?: string;
  health?: LaneHealthCheck;
  status?: RuntimeDiagnosticsStatus;
};

export type GetLaneHealthArgs = { laneId: string };
export type RunHealthCheckArgs = { laneId: string };
export type ActivateFallbackArgs = { laneId: string };
export type DeactivateFallbackArgs = { laneId: string };

export const AUTOMATION_TRIGGER_TYPES = [
  "session-end",
  "commit",
  "git.commit",
  "git.push",
  // Legacy PR trigger names — kept as aliases for back-compat. New rules
  // should prefer the `github.pr_*` canonical names below.
  "git.pr_opened",
  "git.pr_updated",
  "git.pr_merged",
  "git.pr_closed",
  "github.pr_opened",
  "github.pr_updated",
  "github.pr_merged",
  "github.pr_closed",
  "github.pr_commented",
  "github.pr_review_submitted",
  // A PR's checks turned failing, once per head commit (the PR poller).
  "github.pr_checks_failed",
  "github.issue_opened",
  "github.issue_edited",
  "github.issue_closed",
  "github.issue_labeled",
  "github.issue_commented",
  "file.change",
  // Chat-session lifecycle. `session-end` fires for every ended session; the
  // three below are the narrower failure/limit signals the host emits from the
  // chat runtime (see `AutomationSessionSignal`).
  "session.limit_reached",
  "session.failed",
  "session.ended_without_pr",
  // A chat was settled (filed as done). The session service reports it.
  "session.settled",
  "lane.created",
  "lane.archived",
  "lane.merged",
  "schedule",
  "manual",
  "linear.issue_created",
  "linear.issue_updated",
  "linear.issue_assigned",
  "linear.issue_status_changed",
  "linear.issue_labeled",
  // Other Linear activity the ADE app's webhook delivers.
  "linear.comment_created",
  "linear.project_update_posted",
  "linear.initiative_update_posted",
  "linear.user_joined",
  // The ADE Linear agent: someone delegated an issue to ADE, or @mentioned ADE.
  "linear.agent_delegated",
  "linear.agent_mentioned",
  "cursor.cloud_finished",
  "cursor.cloud_error",
  "github-webhook",
  "webhook",
] as const;
export type AutomationTriggerType = (typeof AUTOMATION_TRIGGER_TYPES)[number];

/** Legacy GitHub PR trigger aliases → canonical `github.pr_*` names. */
export const LEGACY_GITHUB_PR_TRIGGER_ALIASES: Readonly<Record<string, AutomationTriggerType>> = {
  "git.pr_opened": "github.pr_opened",
  "git.pr_updated": "github.pr_updated",
  "git.pr_merged": "github.pr_merged",
  "git.pr_closed": "github.pr_closed",
};

/** Whether a trigger of this type carries a pull request (`trigger.pr`). */
export function isPullRequestTriggerType(type: string): boolean {
  const canonical = LEGACY_GITHUB_PR_TRIGGER_ALIASES[type] ?? type;
  return canonical.startsWith("github.pr_") || canonical === "lane.merged";
}

export type AutomationActionType =
  | "create-lane"
  | "delete-lane"
  | "agent-session"
  | "predict-conflicts"
  | "run-tests"
  | "run-command"
  | "ade-action"
  | "handoff"
  // Synthetic kind written into automation_action_results when execution.laneMode
  // is "create"; never authored by the user, but surfaced in run history.
  | "lane-setup";

/** Every step type this build can run (`lane-setup` is synthetic and left out). */
export const AUTOMATION_STEP_TYPES = [
  "create-lane",
  "delete-lane",
  "agent-session",
  "predict-conflicts",
  "run-tests",
  "run-command",
  "ade-action",
  "handoff",
] as const satisfies readonly Exclude<AutomationActionType, "lane-setup">[];

/**
 * What a machine's brain can run in a rule: its answer to
 * `automations.getCapabilities`. The builder greys out what the rule's machine
 * lacks; an older brain without the call falls back to
 * `shared/automationFeatureVersions.ts`.
 */
export type AutomationCapabilities = {
  triggerTypes: string[];
  stepTypes: string[];
  laneModes: string[];
  /** Whether a run's lane can start on ADE Cloud (`execution.cloud`). */
  cloudLanes: boolean;
  /** `domain.action` names an `ade-action` step can run here; null while unknown. */
  adeActions: string[] | null;
};

/**
 * Configuration for an `ade-action` automation action. Points at a domain +
 * action registered in the shared ADE action registry. `args` may contain
 * `{{trigger.*}}` placeholders that are resolved from the trigger context at
 * dispatch time.
 */
export type RunAdeActionConfig = {
  domain: string;
  action: string;
  args?: Record<string, unknown> | unknown[];
  /**
   * Optional explicit mapping of placeholder keys → trigger-context paths,
   * e.g. `{ issueNumber: "trigger.issue.number" }`. Placeholders embedded
   * inside `args` strings (`"{{trigger.issue.number}}"`) are resolved
   * independently.
   */
  resolvers?: Record<string, string>;
};

export type AutomationMode = "review" | "fix" | "monitor";

export type AutomationReviewProfile =
  | "quick"
  | "incremental"
  | "full"
  | "security"
  | "release-risk"
  | "cross-repo-contract";

export type AutomationExecutorMode = "automation-bot";

export type AutomationToolFamily =
  | "repo"
  | "git"
  | "tests"
  | "github"
  | "linear"
  | "browser";

export type AutomationContextSourceType =
  | "linked-doc"
  | "linked-repo"
  | "path-rules";

export type AutomationOutputDisposition =
  | "comment-only"
  | "open-task"
  | "open-lane"
  | "prepare-patch"
  | "open-pr-draft";

export type AutomationRunQueueStatus =
  | "pending-review"
  | "actionable-findings"
  | "verification-required"
  | "completed-clean"
  | "ignored"
  | "archived";

export type AutomationActiveHours = {
  start: string;
  end: string;
  timezone: string;
};

export type AutomationTrigger = {
  type: AutomationTriggerType;
  cron?: string;
  /**
   * For `schedule` on ADE Cloud: the IANA zone `cron` is read in. Set from
   * the zone of the computer that moved the rule to ADE Cloud. A computer
   * reads a schedule on its own clock.
   */
  timezone?: string;
  branch?: string;
  targetBranch?: string;
  event?: string;
  author?: string;
  authors?: string[];
  labels?: string[];
  paths?: string[];
  keywords?: string[];
  /** Regex applied to the title of an issue/PR. */
  titleRegex?: string;
  /** Regex applied to the body of an issue/PR. */
  bodyRegex?: string;
  namePattern?: string;
  project?: string;
  team?: string;
  assignee?: string;
  stateTransition?: string;
  changedFields?: string[];
  draftState?: "draft" | "ready" | "any";
  secretRef?: string;
  /** For `github.*` triggers: restrict to a specific repository. */
  repo?: string;
  /**
   * For `session.*` triggers: scope the rule to a single chat session. A rule
   * created from one chat's menu sets this so it never fires for other chats.
   */
  sessionId?: string;
  /**
   * For `session.*` triggers: restrict to these chat providers (`claude`,
   * `codex`, `cursor`, ...). Empty or absent matches any provider.
   */
  providers?: string[];
  activeHours?: AutomationActiveHours;
  /** For `webhook` triggers: the URL, signature check and filters. */
  webhook?: AutomationWebhookTriggerConfig;
};

/**
 * Signature schemes ADE can verify. `hmac` covers GitHub, Linear, Sentry,
 * Shopify and most senders: HMAC-SHA256 of the raw body in a header. `stripe`
 * is Stripe's `t=…,v1=…` header over `<t>.<body>`.
 */
export type AutomationWebhookSignatureScheme = "hmac" | "stripe";

export type AutomationWebhookSignatureConfig = {
  scheme: AutomationWebhookSignatureScheme;
  /** Header that carries the signature, e.g. `x-hub-signature-256`. */
  header: string;
  /** Text before the digest, e.g. `sha256=`. `hmac` only. */
  prefix?: string;
  encoding?: "hex" | "base64";
  /** Name of the project secret holding the signing secret. The value never lives in config. */
  secretName: string;
};

export type AutomationWebhookFilterOp = "equals" | "not_equals" | "contains" | "exists" | "matches";

/** "Only run when <path> <op> <value>": checked before any agent starts. */
export type AutomationWebhookFilter = {
  /** `body.action`, `headers.x-github-event`, `query.env`. */
  path: string;
  op: AutomationWebhookFilterOp;
  value?: string;
};

export type AutomationWebhookPreset = "github" | "stripe" | "sentry" | "linear" | "generic";

export type AutomationWebhookTriggerConfig = {
  /** Stable id in the URL. The token that makes the URL secret lives only on the machine that made it. */
  hookId: string;
  preset?: AutomationWebhookPreset;
  signature?: AutomationWebhookSignatureConfig | null;
  /** Every filter must pass. */
  filters?: AutomationWebhookFilter[];
  /** Skip deliveries the relay held longer than this. */
  maxAgeMinutes?: number;
};

/** Agent limits apply to `agent-session` actions only. */
export type AutomationAction = AutomationAgentLimits & {
  type: AutomationActionType;
  /** Template for create-lane action names. Supports {{trigger.*}} placeholders. */
  laneNameTemplate?: string;
  /** Template for create-lane action descriptions. Supports {{trigger.*}} placeholders. */
  laneDescriptionTemplate?: string;
  suiteId?: string;
  command?: string;
  cwd?: string;
  /** Optional lane override for this action. Falls back to execution.targetLaneId, trigger lane, then primary lane. */
  targetLaneId?: string | null;
  condition?: string;
  continueOnFailure?: boolean;
  /** Run this action even when an earlier non-continuable step failed. */
  alwaysRun?: boolean;
  /**
   * Kill a `run-command` step's process after this long (default 5 minutes).
   * Agent steps ignore it: their optional limits are `stopAfterMin` and
   * `stopWhenIdleMin`.
   */
  timeoutMs?: number;
  retry?: number;
  /** Options forwarded to laneService.delete by delete-lane actions. */
  laneDeleteOptions?: {
    deleteBranch?: boolean;
    deleteRemoteBranch?: boolean;
    force?: boolean;
  };
  /** Persist the lane cleanup and execute it after this many minutes. */
  afterMinutes?: number;
  /** Optional model override for agent-session actions inside a built-in chain. */
  modelConfig?: ModelConfig;
  /** Optional fast-mode override for agent-session actions inside a built-in chain. */
  fastMode?: boolean;
  /** @deprecated Use fastMode. Accepted while reading older project configs. */
  codexFastMode?: boolean;
  /** Optional permission override for agent-session actions inside a built-in chain. */
  permissionConfig?: AiPermissionSettings;
  /** Configuration payload for actions of kind `ade-action`. */
  adeAction?: RunAdeActionConfig;
  /**
   * Prompt + session title for agent-session actions embedded inside a
   * multi-step built-in chain. Not used when the rule's `execution.kind` is
   * `"agent-session"` (that path reads `rule.prompt` / `execution.session.title`).
   */
  prompt?: string;
  sessionTitle?: string;
  /**
   * How a `handoff` action seeds the new chat. `fork` replays the source
   * transcript into the target (same lane only); `brief` hands over a summary
   * and may target another lane. Defaults to `brief`.
   */
  handoffMode?: "fork" | "brief";
  /** Registry model id the `handoff` action hands the session to. */
  targetModelId?: string;
  /**
   * Which lane a `handoff` action hands off into. `"same"` (the default, and
   * what an absent value means) keeps the source chat's lane; `"new"` creates
   * one for the handoff; `"explicit"` uses `targetLaneId`, which is then
   * required. Only `"same"` is valid with `handoffMode: "fork"` — provider
   * transcripts are keyed to the lane worktree, so a fork cannot move.
   */
  targetLaneMode?: "same" | "new" | "explicit";
  /**
   * Note appended to the handoff prompt by a `handoff` action. Supports
   * `{{trigger.session.*}}` placeholders (`sessionId`, `provider`, `modelId`,
   * `laneId`, `resetAt`).
   */
  promptTemplate?: string;
  /** Reasoning tier for the handed-off session. Omitted inherits the source. */
  reasoningEffort?: ThinkingLevel | null;
};

/**
 * Optional limits on an automation's agent turn. Unset means no limit, the
 * same as a chat started by hand; either one interrupts the turn and leaves
 * the chat open.
 */
export type AutomationAgentLimits = {
  /** Stop the turn after this many minutes, whatever it is doing. */
  stopAfterMin?: number;
  /**
   * Stop the turn after this many minutes with no activity. Open tool calls,
   * commands, subagents and approvals do not count as idle.
   */
  stopWhenIdleMin?: number;
};

export type AutomationExecutionKind = "agent-session" | "built-in";

export const AUTOMATION_LANE_MODES = ["create", "reuse", "require-on-trigger", "pr-branch"] as const;
export type AutomationLaneMode = (typeof AUTOMATION_LANE_MODES)[number];

export type AutomationLaneNamePreset =
  | "issue-title"
  | "issue-num-title"
  | "pr-title-author"
  | "custom";

/**
 * Each run's lane on its own new ADE Cloud computer, instead of on the
 * machine that runs the rule. That machine still watches the trigger and
 * keeps the run history; the lane and the agent's chat live on the computer.
 * See `shared/automationCloud.ts` for what such a rule may hold.
 */
export type AutomationCloudTarget = {
  /** The computer's size; null or absent = the size the person saved for new lanes. */
  sizeId?: CloudTierId | null;
  /** With ADE Cloud as the home (C9): most runs an hour before the rule pauses (default 6). */
  maxRunsPerHour?: number;
  /** With ADE Cloud as the home: keep a run's computer after it (default: freed, its lane kept). */
  keepComputer?: boolean;
};

export type AutomationExecution = {
  kind: AutomationExecutionKind;
  /** Set: every run makes its lane on ADE Cloud (`laneMode` "create" or "pr-branch"). */
  cloud?: AutomationCloudTarget | null;
  /**
   * Whether each run should spawn a fresh lane (`"create"`) or reuse the
   * configured / trigger / primary lane (`"reuse"`), or require the trigger
   * caller/event to supply a lane (`"require-on-trigger"`). `"pr-branch"` runs
   * in a lane on the trigger PR's own head branch: the lane already linked to
   * that PR, or a new one imported from it. Defaults to `"reuse"`.
   */
  laneMode?: AutomationLaneMode;
  /**
   * Naming preset used when `laneMode === "create"`. Resolved against the
   * trigger context at run time. `"custom"` consults `laneNameTemplate`.
   */
  laneNamePreset?: AutomationLaneNamePreset;
  /**
   * Execution-level `{{trigger.*}}` template used when
   * `laneNamePreset === "custom"`. Distinct from
   * `AutomationAction.laneNameTemplate`, which belongs to the legacy
   * `create-lane` built-in action.
   */
  laneNameTemplate?: string;
  /**
   * Optional preferred lane. If omitted, the runtime falls back to the trigger
   * lane or the project's primary lane.
   */
  targetLaneId?: string | null;
  /**
   * Agent-session specific hints. Sessions launched from automations stay in
   * automation history and are intentionally hidden from the Work tab.
   */
  session?: AutomationAgentLimits & {
    title?: string | null;
    /**
     * Run every trigger as a new turn in this existing chat instead of a new
     * chat per run, so one conversation keeps the whole history (e.g. a triage
     * thread that hears about every webhook delivery). Deliveries queue: one
     * turn at a time, waiting while the chat is busy or waiting on the user.
     */
    chatSessionId?: string | null;
    reasoningEffort?: string | null;
    fastMode?: boolean;
    /** @deprecated Use fastMode. Accepted while reading older project configs. */
    codexFastMode?: boolean;
  };
  /**
   * Built-in deterministic tasks such as run-command and run-tests.
   */
  builtIn?: {
    actions: AutomationAction[];
  };
};

export type AutomationExecutor = {
  mode: AutomationExecutorMode;
  targetId?: string | null;
  routingHints?: {
    preferredWorkerIds?: string[];
    requiredCapabilities?: string[];
  };
};

export type AutomationContextSource = {
  type: AutomationContextSourceType;
  path?: string;
  repoId?: string;
  label?: string;
  required?: boolean;
};

export type AutomationGuardrails = {
  activeHours?: AutomationActiveHours;
  confidenceThreshold?: number;
  maxFindings?: number;
  reserveBudget?: boolean;
};

export type AutomationOutputs = {
  disposition: AutomationOutputDisposition;
  createArtifact?: boolean;
  notificationChannel?: string | null;
};

export type AutomationVerification = {
  verifyBeforePublish: boolean;
  mode?: "intervention" | "dry-run";
};

/** Who created an automation rule. Absent in older configs, which read as `"user"`. */
export type AutomationRuleOrigin = "user" | "cto" | "chat-menu";

/**
 * The chat a rule was created from. `sessionTitle` is stored on the rule (not
 * looked up) so a rule created from a chat that was later deleted still has a
 * readable label.
 */
export type AutomationRuleScope = {
  sessionId: string;
  sessionTitle: string;
};

/**
 * The one computer that runs a rule that follows the account.
 *
 * A rule filed under the repository in the account shows on every computer
 * that opens the repository, but only its home schedules, watches and
 * dispatches it. Recorded by the sync device id, the account-wide identity of
 * a computer (the same id the CTO home machine uses).
 */
export type AutomationRuleHome = {
  /**
   * `cloud`: ADE Cloud is the home (C9); `deviceId` is then
   * `ADE_CLOUD_HOME_DEVICE_ID`, which no computer has, so an ADE that doesn't
   * know this field still reads it as another computer's home.
   */
  kind?: "cloud";
  deviceId: string;
  /** The computer's own name, for showing on computers that cannot reach it. */
  name: string;
  chosenAt: string;
  /**
   * Which checkout of the repository on that computer runs it (a hash of its
   * path). Null until the computer takes the rule, so two checkouts of one
   * repository on one computer never both run it.
   */
  checkout?: string | null;
  /** The computer that ran it before a change of home; the new home waits so the two never overlap. */
  previousDeviceId?: string | null;
};

/**
 * Why a rule is kept on this computer only instead of following the account.
 * - `chat`: it belongs to one chat, which lives on this computer.
 * - `no-remote`: the project has no remote another computer could match.
 * - `too-large`: it is over the account's size limit for one setting.
 * - `signed-out`: saved while signed out; it moves on sign-in.
 * - `other-account`: saved while another account was signed in; it moves when that account signs in again.
 * - `pending`: it moves into the account once this computer has synced.
 */
export type AutomationRuleLocalReason = "chat" | "no-remote" | "too-large" | "signed-out" | "other-account" | "pending";

export type AutomationRule = {
  id: string;
  name: string;
  description?: string;
  /** Defaults to `"user"` when a config omits it. */
  origin: AutomationRuleOrigin;
  scope?: AutomationRuleScope;
  /** The sentence that created this rule, kept verbatim for the rule's detail view. */
  originRequest?: string;
  /**
   * Retire the rule once it has done its job: it is deleted after its first
   * SUCCESSFUL run, or once `runCount` reaches `maxRuns`, whichever comes
   * first. A failed run keeps the rule so the work can still happen.
   */
  oneShot?: boolean;
  /**
   * Cap on how many times a rule may run before it retires. Absent means
   * unlimited; a one-shot rule with no value is capped at
   * `ONE_SHOT_DEFAULT_MAX_RUNS` so a repeating trigger cannot loop forever.
   */
  maxRuns?: number;
  mode: AutomationMode;
  triggers: AutomationTrigger[];
  /** @deprecated Use `triggers[0]` or `legacy?.trigger`. */
  trigger: AutomationTrigger;
  execution?: AutomationExecution;
  executor: AutomationExecutor;
  modelConfig?: ModelConfig;
  permissionConfig?: AiPermissionSettings;
  templateId?: string;
  prompt?: string;
  reviewProfile: AutomationReviewProfile;
  toolPalette: AutomationToolFamily[];
  /** @deprecated Replaced by `includeProjectContext` in the UI. */
  contextSources: AutomationContextSource[];
  guardrails: AutomationGuardrails;
  outputs: AutomationOutputs;
  /** @deprecated Review/verification gate no longer surfaced in the UI. */
  verification: AutomationVerification;
  billingCode: string;
  queueStatus?: AutomationRunQueueStatus;
  /** Single collapsed toggle that replaces the legacy context-source knobs. */
  includeProjectContext?: boolean;
  /** @deprecated Legacy compatibility shim for action-list surfaces. */
  actions: AutomationAction[];
  legacy?: {
    trigger?: AutomationTrigger;
    actions?: AutomationAction[];
  };
  enabled: boolean;
  /**
   * Set on a rule that follows the account: the computer that runs it. Absent
   * on a rule kept on this computer only (no remote, chat-scoped, signed out).
   */
  home?: AutomationRuleHome;
  /**
   * Whether this computer runs the rule. False when another computer (or
   * another checkout here) is its home; this computer then shows and edits it
   * but never starts it. Absent reads as true.
   */
  runsHere?: boolean;
  /**
   * After a change of home, when the new home starts triggered runs, so the
   * old home's lease has run out first. Run now is not held back.
   */
  homeStartsAt?: string;
  /**
   * The home has not heard from the ADE account within its lease (offline or
   * signed out), so it does not start triggered runs: another computer may
   * have taken the rule over. Run now still works.
   */
  homeOutOfTouch?: boolean;
  /** Runs counted in the account across every home, so a run limit holds across a change of home. */
  accountRunCount?: number;
  /**
   * The rule was saved by a newer ADE with something this one does not know.
   * It is shown but never run or edited here, so an edit cannot strip it.
   */
  needsNewerAde?: boolean;
  /** Set on a rule kept on this computer only; see `AutomationRuleLocalReason`. */
  localReason?: AutomationRuleLocalReason;
};

export type ConfigAutomationRule = {
  id: string;
  name?: string;
  description?: string;
  origin?: AutomationRuleOrigin;
  scope?: AutomationRuleScope;
  originRequest?: string;
  oneShot?: boolean;
  maxRuns?: number;
  mode?: AutomationMode;
  triggers?: AutomationTrigger[];
  execution?: AutomationExecution;
  executor?: AutomationExecutor;
  modelConfig?: ModelConfig;
  permissionConfig?: AiPermissionSettings;
  templateId?: string;
  prompt?: string;
  reviewProfile?: AutomationReviewProfile;
  toolPalette?: AutomationToolFamily[];
  contextSources?: AutomationContextSource[];
  guardrails?: AutomationGuardrails;
  outputs?: AutomationOutputs;
  verification?: AutomationVerification;
  billingCode?: string;
  queueStatus?: AutomationRunQueueStatus;
  includeProjectContext?: boolean;
  trigger?: AutomationTrigger;
  actions?: AutomationAction[];
  enabled?: boolean;
  home?: AutomationRuleHome;
};

export type EnvironmentMapping = {
  // Branch pattern (supports simple glob "*" matching, e.g. "release/*").
  branch: string;
  // Environment label, e.g. "production", "staging".
  env: string;
  // Optional hex color used for graph badges/borders.
  color?: string;
};

export type AiTaskRoutingKey =
  | "planning"
  | "implementation"
  | "review"
  | "conflict_resolution"
  | "narrative"
  | "terminal_summary"
  | "session_title"
  | "session_summary"
  | "handoff_summary"
  | "continuity_summary"
  | "context_compaction"
  | "initial_context";

export type AiTaskRoutingRule = {
  provider?: string;
  model?: string;
  timeoutMs?: number;
  maxOutputTokens?: number;
  temperature?: number;
};

export type AiFeatureKey =
  | "narratives"
  | "conflict_proposals"
  | "terminal_summaries"
  | "initial_context";

export type AiModelDescriptor = {
  id: string;
  label: string;
  description?: string;
  aliases?: string[];
  default?: boolean;
};

export type AiFeatureUsageRow = {
  feature: AiFeatureKey;
  enabled: boolean;
  dailyUsage: number;
  dailyLimit: number | null;
};

export type AiDetectedAuth = {
  type: "cli-subscription" | "api-key" | "oauth" | "openrouter" | "local";
  cli?: "claude" | "codex" | "cursor" | "droid" | "muse" | "qwen" | "kimi" | "grok" | "copilot" | "devin" | "antigravity";
  provider?: string;
  source?: "config" | "env" | "store" | "file";
  endpointSource?: "auto" | "config";
  path?: string;
  endpoint?: string;
  preferredModelId?: ModelId | null;
  authenticated?: boolean;
  verified?: boolean;
  /** Signed-in Copilot account login, returned by the SDK auth status. */
  login?: string;
};

export type AiProviderCredentialSource =
  | "macos-keychain"
  | "claude-credentials-file"
  | "codex-auth-file"
  | "cursor-admin-env"
  | "cursor-env"
  | "cursor-api-key-store"
  | "cursor-oauth"
  | "factory-env"
  | "pi-auth-file"
  | "pi-models-file"
  | "muse-auth-file"
  | "muse-env"
  | "muse-api-key-store";

export type AiProviderConnectionSource = {
  kind: "cli" | "local-credentials";
  detected: boolean;
  authenticated?: boolean;
  verified?: boolean;
  path?: string | null;
  source?: AiProviderCredentialSource;
  stale?: boolean;
};

export type AiProviderConnectionStatus = {
  provider: "claude" | "codex" | "cursor" | "droid" | "pi" | "muse" | "qwen" | "kimi" | "grok" | "copilot" | "devin" | "antigravity";
  authAvailable: boolean;
  runtimeDetected: boolean;
  runtimeAvailable: boolean;
  usageAvailable: boolean;
  path: string | null;
  blocker: string | null;
  /**
   * ADE's copy of the runtime is downloading, or downloads the first time
   * this machine uses it, so `blocker` describes a wait, not a fault. Absent
   * on older hosts and whenever the runtime is present.
   */
  runtimeDownloadPending?: boolean;
  lastCheckedAt: string;
  sources: AiProviderConnectionSource[];
  /**
   * The signed-in account, when the provider records one locally: Cursor's
   * OAuth status, or — for Claude and Codex — the same config the usage poller
   * reads. Absent when unknown; never guessed.
   */
  accountEmail?: string;
  /** Subscription the account is on, e.g. "ChatGPT Pro" / "Claude Max". */
  accountPlan?: string;
  /**
   * The sign-in as the status read saw it: a saved login on disk, or the last
   * check that ran this provider for real (a chat, a sign-in, Re-check).
   * "unknown" means ADE cannot tell from what it read, for example a keychain
   * that did not answer. Absent on older hosts; read `authAvailable` there.
   */
  signInState?: AiProviderSignInState;
};

export type AiProviderSignInState = "signed-in" | "signed-out" | "unknown";

/** Args for `ai.verifyProviderSignIn`: the one provider to check for real. */
export type AiVerifyProviderSignInArgs = {
  provider: string;
};

/**
 * The answer of `ai.verifyProviderSignIn`. It runs that provider's own check
 * (its CLI auth command, the agent's session handshake, the SDK's auth call)
 * with a short limit. A timeout or an error is "unknown", never a long wait.
 */
export type AiProviderSignInCheck = {
  provider: string;
  state: AiProviderSignInState;
  /** One short sentence: why, or what the provider said. Null when there is nothing to add. */
  reason: string | null;
  /** The account the provider named, when it names one. */
  account: string | null;
  checkedAt: string;
};

export type AiProviderConnections = {
  claude: AiProviderConnectionStatus;
  codex: AiProviderConnectionStatus;
  cursor: AiProviderConnectionStatus;
  droid: AiProviderConnectionStatus;
  pi?: AiProviderConnectionStatus;
  /** Optional like `pi`: an older host on a cross-machine call has no arm for it. */
  muse?: AiProviderConnectionStatus;
  // ACP providers. Optional like `pi`, because an older host on the other end
  // of a cross-machine call has no arm for them and must keep deserialising.
  qwen?: AiProviderConnectionStatus;
  kimi?: AiProviderConnectionStatus;
  grok?: AiProviderConnectionStatus;
  copilot?: AiProviderConnectionStatus;
  devin?: AiProviderConnectionStatus;
  antigravity?: AiProviderConnectionStatus;
};

/**
 * What Settings knows about one ACP provider CLI beyond its connection status.
 *
 * Collected on demand (a detail page opening, or "Run doctor"), never on a
 * status refresh: every field below either costs a process spawn or is only
 * meaningful next to one that does.
 */
export type AcpProviderDiagnostics = {
  provider: "qwen" | "kimi" | "grok" | "copilot" | "devin" | "antigravity";
  /** Null when ADE's pinned copy is not on this machine. */
  binaryPath: string | null;
  /** `tools-cache` is ADE's pinned copy; `env` a developer override. The others are no longer produced. */
  binarySource: "env" | "tools-cache" | "auth" | "path" | "common-dir" | "fallback-command";
  /** Directory the CLI reads its config from, including Grok's `GROK_HOME`. */
  configHome: string | null;
  version: string | null;
  /** Why no version, when there is none. */
  versionError: string | null;
  /** The last verdict `acpAuthProbe` cached for this provider and directory. */
  lastProbe: { state: "ready" | "auth-failed" | "runtime-failed"; message: string | null } | null;
  /** Present only when the vendor ships a `doctor` command and it was run. */
  doctor: { command: string; exitCode: number | null; output: string } | null;
  checkedAt: string;
};

/**
 * ADE's pinned copy of one provider's tool on one machine, as the
 * `ai.pinnedToolStatus` and `ai.pinnedToolDownload` actions report it. ADE
 * downloads and runs its own checksum-verified build of every provider and
 * never a CLI the user installed, so this is the whole "is it installed"
 * story. Cheap to read (no spawn, no network); Settings polls it only while a
 * download runs.
 */
export type PinnedProviderToolStatus = {
  /** ADE provider id (`claude`, `codex`, `qwen`, `muse`, ...). */
  provider: string;
  /** Tools-cache name (`claude-code`, `cursor-cli`, `qwen`, ...). */
  tool: string;
  /** How sentences name it ("Claude Code", "the Copilot runtime"). */
  label: string;
  state: "ready" | "downloading" | "failed" | "unavailable" | "missing";
  /** The version this ADE pins for that machine; null when unavailable. */
  version: string | null;
  /** The version a ready tool runs: `version`, or the previous pin while the new one downloads. */
  runningVersion: string | null;
  /**
   * True when `version` is the SDK platform package's version, not the
   * runtime's (Copilot: SDK 2.0.7 ships runtime 1.0.120; Claude Code likewise).
   * Absent from older hosts and for every other tool.
   */
  pinIsSdk?: boolean;
  /** With `pinIsSdk`: the version the runtime itself last reported, or null before it has run. */
  runtimeVersion?: string | null;
  /** A download of the current pin is running, including under a ready previous pin. */
  downloading: boolean;
  receivedBytes: number | null;
  totalBytes: number | null;
  /** The tools cache's typed failure (`network`, `integrity`, ...) when failed. */
  errorKind: string | null;
  /** Plain words for `errorKind` ("the download failed"), when failed. */
  failureReason: string | null;
  /** The one sentence status rows show for a state that is not ready; null when ready. */
  message: string | null;
  /** Whether that machine would download it when asked (false with downloads turned off). */
  fetchAllowed: boolean;
  /**
   * A warning that holds even when ready: "Running untested Claude Code X:
   * Anthropic stopped supporting Y." while ADE runs the newer build it moved
   * to after Anthropic refused the pin. Absent from older hosts.
   */
  notice?: string | null;
};

// ── Antigravity sign-in ──────────────────────────────────────────────────────

/** The four `authenticate` methods Google's Antigravity ACP agent advertises (1.4.1). */
export const ANTIGRAVITY_AUTH_METHODS = ["oauth-personal", "oauth-business", "gemini-api-key", "agent-platform"] as const;
export type AntigravityAuthMethod = (typeof ANTIGRAVITY_AUTH_METHODS)[number];

/** ADE's saved Agent Platform project and location (ADE's own file on that machine). */
export type AntigravityAgentPlatformConfig = { project: string | null; location: string | null };

export type AntigravitySignInPhase = "idle" | "starting" | "waiting" | "verifying" | "succeeded" | "failed" | "cancelled";

/** A sign-in still running: started, waiting on the browser, or checking the result. */
export function isAntigravitySignInRunning(state: { phase: AntigravitySignInPhase } | null | undefined): boolean {
  return state?.phase === "starting" || state?.phase === "waiting" || state?.phase === "verifying";
}

/**
 * One machine's Antigravity sign-in, as the `ai.antigravitySignIn*` actions
 * report it. The sign-in runs on the machine that owns the provider row; a
 * client elsewhere opens `authorizationUrl` in any browser and pastes the
 * 127.0.0.1 page it lands on back as `callbackUrl`.
 */
export type AntigravitySignInState = {
  /** Present while a flow runs or just finished; actions name it. */
  flowId: string | null;
  method: AntigravityAuthMethod | null;
  phase: AntigravitySignInPhase;
  /** Google's sign-in page, only while `phase` is `waiting`. */
  authorizationUrl: string | null;
  /**
   * Gemini Enterprise's license page. The agent serves it on that machine's
   * loopback, so it opens only in a browser on that machine.
   */
  licensePickerUrl: string | null;
  /** True while a pasted return URL can still finish the flow. */
  acceptsCallbackUrl: boolean;
  /** One sentence for the user. Never carries a code or token. */
  message: string | null;
  expiresAt: string | null;
  /** The method the agent recorded on that machine, null before any sign-in. */
  recordedMethod: AntigravityAuthMethod | null;
  /** Disk check: a sign-in for `recordedMethod` exists (not verified against Google). */
  signedIn: boolean;
  agentPlatform: AntigravityAgentPlatformConfig;
};

export type AntigravitySignInStartArgs = {
  method: AntigravityAuthMethod;
  /** Agent Platform only. Empty strings clear the saved value. */
  agentPlatform?: { project?: string | null; location?: string | null; apiKey?: string | null };
};

export type AntigravitySignInCompleteArgs = { flowId: string; callbackUrl: string };
export type AntigravitySignInCancelArgs = { flowId: string };

export type AiApiKeyVerificationResult = {
  provider: string;
  ok: boolean;
  message: string;
  source?: "config" | "env" | "store";
  endpoint?: string;
  statusCode?: number | null;
  verifiedAt: string;
};

export type CursorCloudRepository = {
  url: string;
};

export type CursorCloudModelParameter = {
  id: string;
  value: string;
};

export type CursorCloudServiceTier = "fast" | "standard";

export type CursorCloudAgentSummary = {
  agentId: string;
  name: string;
  summary: string;
  status?: "running" | "finished" | "error";
  archived?: boolean;
  lastModified?: number | null;
  createdAt?: number | null;
  repos?: string[];
  webUrl?: string | null;
};

export type CursorCloudRunSummary = {
  runId: string;
  agentId: string;
  status: string;
  modelId?: string | null;
  /** Exact Cursor model variant parameters used by this run. */
  modelParams?: CursorCloudModelParameter[];
  durationMs?: number | null;
  result?: unknown;
  git?: unknown;
};

export type CursorCloudListAgentsResult = {
  items: CursorCloudAgentSummary[];
  nextCursor?: string;
};

export type CursorCloudListRunsResult = {
  items: CursorCloudRunSummary[];
  nextCursor?: string;
};

export type CursorCloudCreateRunRequest = {
  promptText: string;
  repoUrl: string;
  idempotencyKey?: string | null;
  startingRef?: string | null;
  modelId?: string | null;
  /** Explicit reasoning selection from ADE's model controls. */
  reasoningEffort?: string | null;
  /** Explicit service tier selection from ADE's model controls. */
  fastMode?: boolean | null;
  /** Explicit Cursor service tier. Null/absent leaves the tier unset. */
  serviceTier?: CursorCloudServiceTier | null;
  workOnCurrentBranch?: boolean;
  autoCreatePR?: boolean;
  skipReviewerRequest?: boolean;
  /** Existing PR url to attach the cloud agent to. */
  prUrl?: string | null;
  /** ADE chat session id used to open the local mirror; not sent as cloud.metadata. */
  sessionId?: string | null;
  /** ADE lane id used to open the local mirror; not sent as cloud.metadata. */
  laneId?: string | null;
  /**
   * Canonical ADE projects.id. Callers should omit this and let main look it
   * up; never invent a new id. Not sent as cloud.metadata.
   */
  projectId?: string | null;
  /** Linear identifier such as ADE-12. Kept on the ADE session; not sent as cloud.metadata. */
  linearIssueId?: string | null;
  /** Project secret names to inject as cloud.envVars. Values are resolved in main. */
  secretNames?: string[];
  /** Persist secretNames as the next preselection for this lane. */
  rememberSecretNames?: boolean;
};

export type CursorCloudCreateRunResult = {
  agent: CursorCloudAgentSummary;
  run: CursorCloudRunSummary;
};

export type CursorCloudFollowUpRequest = {
  agentId: string;
  prompt: string;
  /** Stable key for safe redelivery of this turn. */
  idempotencyKey?: string | null;
  modelId?: string | null;
  serviceTier?: CursorCloudServiceTier | null;
};

export type CursorCloudFollowUpResult = {
  runId: string;
  status: string;
};

export type CursorAgentUsageCost = {
  rawCostCents: number | null;
  chargedCents: number | null;
  /** Dollars for Settings. Never copy this onto chat transcript events. */
  costUsd: number | null;
};

export type CursorAgentUsage = {
  agentId: string;
  runId?: string | null;
  inputTokens: number | null;
  outputTokens: number | null;
  cacheReadTokens: number | null;
  cacheWriteTokens: number | null;
  totalTokens: number | null;
  reasoningTokens: number | null;
  cost: CursorAgentUsageCost | null;
};

export type CursorAgentUsageRequest = {
  agentId: string;
  runId?: string | null;
};

export type CursorCloudArtifactSummary = {
  path: string;
  sizeBytes?: number;
  updatedAt?: string | null;
  mimeType?: string | null;
};

export type CursorCloudArtifactDownload = {
  path: string;
  /** Base64-encoded artifact contents over IPC. */
  contents: string;
  mimeType: string | null;
  sizeBytes: number;
};

/**
 * Precise run-level status for a fleet row. The agent list only reports
 * running/finished/error; creating/cancelled/expired come from the latest run.
 */
export type CursorCloudFleetRunStatus =
  | "creating"
  | "running"
  | "finished"
  | "error"
  | "cancelled"
  | "expired";

export type CursorCloudFleetOwnership = {
  sessionId: string | null;
  sessionTitle: string | null;
  laneId: string | null;
  laneName: string | null;
  /** Linear identifier such as ADE-12, from the owning lane. */
  linearIssueId: string | null;
};

export type CursorCloudFleetEntry = {
  agent: CursorCloudAgentSummary;
  /** Latest-run status when known; falls back to the agent list status. */
  runStatus?: CursorCloudFleetRunStatus;
  latestRunId: string | null;
  branch: string | null;
  prUrl: string | null;
  modelId: string | null;
  ownership: CursorCloudFleetOwnership;
  /**
   * Why this entry is in the fleet: a linked ADE session ("session"), a repo
   * match against the project origin ("repo"), both, or an account-level row
   * that is not linked to this project ("account").
   */
  matchedBy: "session" | "repo" | "both" | "account";
};

export type CursorCloudFleetRelayState = "unconfigured" | "ready" | "error";

export type CursorCloudFleetResult = {
  items: CursorCloudFleetEntry[];
  relayState: CursorCloudFleetRelayState;
  lastEventAt: string | null;
  fetchedAt: string;
};

export type CursorCloudPullIntoLaneResult = {
  status: "pulled" | "created_lane";
  laneId: string;
  laneName: string;
  sessionId: string | null;
  mergedBranch: string;
};

/** Relay wake for the fleet view; also drives the top-bar finish badge. */
export type CursorCloudFleetEvent = {
  agentId: string;
  status: string;
  summary: string;
  branchName: string | null;
  prUrl: string | null;
  eventId: string;
  createdAt: string;
};

export type CursorCloudOpenChatRequest = {
  cloudAgentId: string;
  laneId: string;
  /** Preserve the launcher's exact Cursor model controls on a newly materialized chat. */
  reasoningEffort?: string | null;
  fastMode?: boolean | null;
  serviceTier?: CursorCloudServiceTier | null;
  /**
   * Predetermined ADE session id, typically the same id stamped as
   * cloud.metadata.ade_session_id at Agent.create.
   */
  sessionId?: string | null;
  /** Cursor model id (with or without the `cursor/` prefix) for a newly created ADE session. */
  modelId?: string | null;
};

export type CursorCloudOpenChatResult = {
  sessionId: string;
  session?: AgentChatSession;
};

export type CursorCloudWatchMirrorRequest = {
  sessionId: string;
  watching: boolean;
};

export type CursorCloudStreamRunRequest = {
  agentId: string;
  runId: string;
  sessionId: string;
};

export type CursorCloudStreamRunResult = {
  subscriptionId: string;
};

export type AiLocalProviderConfig = {
  enabled?: boolean;
  endpoint?: string;
  autoDetect?: boolean;
  preferredModelId?: ModelId | null;
};

export type AiLocalProviderConfigs = Partial<Record<LocalProviderFamily, AiLocalProviderConfig>>;

export type AiRuntimeConnectionHealth =
  | "ready"
  | "reachable"
  | "reachable_no_models"
  | "not_configured"
  | "unreachable";

export type AiRuntimeConnectionKind = "cli" | "api-key" | "openrouter" | "local";

export type AiRuntimeConnectionStatus = {
  provider: string;
  label: string;
  kind: AiRuntimeConnectionKind;
  configured: boolean;
  authAvailable: boolean;
  runtimeDetected: boolean;
  runtimeAvailable: boolean;
  health: AiRuntimeConnectionHealth;
  source?: "config" | "env" | "store" | "auto";
  path?: string | null;
  endpoint?: string | null;
  blocker: string | null;
  loadedModelIds?: ModelId[];
  lastCheckedAt: string;
};

export type AiRuntimeConnections = Record<string, AiRuntimeConnectionStatus>;

export type AiClaudeAvailability = {
  binary: {
    present: boolean;
    version?: string;
    source: "bundled" | "path" | "missing";
    path?: string | null;
  };
  auth: {
    ready: boolean;
    mode: "api_key" | "oauth" | "bedrock" | "vertex" | "foundry" | "none";
    detail?: string | null;
  };
};

export interface OpenCodeProviderAuthPrompt {
  type: "text" | "select";
  key: string;
  message: string;
  /** One line under the field, from OpenCode ("Found 2 projects in your gcloud configuration."). */
  description?: string;
  placeholder?: string;
  /** The value OpenCode proposes. */
  defaultValue?: string;
  /** A select's choices; for a text prompt, suggestions the field also accepts typing past. */
  options?: Array<{ label: string; value: string; hint?: string }>;
  required?: boolean;
  when?: { key: string; op: "eq" | "neq"; value: string };
}
export interface OpenCodeProviderAuthMethod {
  /**
   * `cloud` signs in with a login the machine already has (gcloud, an AWS
   * profile, the Azure CLI): OpenCode stores which one, never a token.
   * `hidden` is a sign-in OpenCode offers that DAEX never starts (a Google
   * login through an add-on, `isHiddenGoogleAddonOAuth`); it keeps its place
   * so the method indexes stay the same, and the settings say why it is gone.
   */
  type: "oauth" | "api" | "cloud" | "hidden";
  label: string;
  /** OpenCode's id for a cloud method (`google-adc`, `aws-profile`). */
  methodId?: string;
  prompts?: OpenCodeProviderAuthPrompt[];
}

/**
 * One OpenCode login for a provider, on one machine. OpenCode keeps several
 * per provider and uses exactly one, `active`, for every chat on that machine.
 * No secret is ever part of it.
 */
export type OpenCodeAccountKind = "subscription" | "api_key" | "cloud" | "unknown";
export type OpenCodeAccount = {
  id: string;
  providerId: string;
  label: string;
  kind: OpenCodeAccountKind;
  active: boolean;
  updatedAt: number;
  /** For a cloud login: what it points at, and whether this machine can use it. */
  cloud?: OpenCodeCloudLoginInfo;
};
export type OpenCodeCloudLoginInfo = {
  methodId: string;
  /** The answers it was set up with (project, location, profile). Never secret. */
  details: Record<string, string>;
  readiness: OpenCodeCloudReadiness;
  /** Saved to the ADE account, so every signed-in machine sets it up too. */
  synced: boolean;
};
export type OpenCodeCloudReadiness =
  | { state: "ready"; detail: string }
  /** The login it points at is missing here; `command` puts it back. */
  | { state: "needs_login"; detail: string; command: string }
  /** ADE cannot check this kind of login. */
  | { state: "unknown" };
export type OpenCodeAccountsResult = { accounts: OpenCodeAccount[] };
export type OpenCodeAccountActionResult = { ok: boolean; error?: string };
export type OpenCodeCloudConnectResult = { ok: boolean; accountId?: string; error?: string };
export type OpenCodeProviderAuthMethods = Record<string, OpenCodeProviderAuthMethod[]>;
export interface OpenCodeOAuthStartResult {
  url: string;
  method: "auto" | "code";
  instructions: string;
}
export interface OpenCodeOAuthStatusEvent {
  providerId: string;
  state: "pending" | "connected" | "failed" | "cancelled" | "timeout";
  error?: string;
}
export interface AiCustomProviderConfig {
  id: string;
  name: string;
  baseURL: string;
  npm?: "@ai-sdk/openai-compatible" | "@ai-sdk/openai" | "@ai-sdk/anthropic";
  models: string[];
  /** Compress request bodies (OpenCode `settings.encoding`). Unset sends them plain. */
  encoding?: AiCustomProviderEncoding;
  /** Which prompt-cache markers the endpoint accepts (OpenCode `compatibility.cacheFormat`). Unset keeps OpenCode's default. */
  cacheFormat?: AiCustomProviderCacheFormat;
}
export type AiCustomProviderEncoding = "gzip" | "zstd";
export type AiCustomProviderCacheFormat = "anthropic" | "alibaba";

/**
 * Renderer-facing state of the pinned agent-CLI cache. ADE fetches codex,
 * claude-code and opencode into a machine cache at runtime instead of bundling
 * them, so onboarding has to be able to say "still downloading" and "download
 * failed, retry" rather than "not detected".
 *
 * The single definition of this wire shape: main/services/tools/
 * agentToolsCacheService.ts builds the snapshot from these types and the IPC
 * handler is annotated with them, so main and renderer cannot drift.
 */
export type AgentToolCacheStatus = "installed" | "fetching" | "missing" | "failed";

/**
 * Mirror of `ToolErrorKind` in apps/ade-cli/src/services/tools/errors.ts, which
 * is the source of truth. `shared/` is imported by the renderer bundle and by
 * `apps/ade-cli` itself, so it deliberately imports nothing from another
 * package — hence a re-declaration rather than a re-export. Any change to the
 * union in errors.ts must be mirrored here.
 */
export type ToolErrorKind =
  | "manifest"
  | "unsupported-target"
  | "network"
  | "integrity"
  | "disk-space"
  | "extract"
  | "lock-timeout"
  | "filesystem"
  | "not-installed";

export type AgentToolCacheState = {
  /** Pinned tool name as it appears in the tools manifest, e.g. "claude-code". */
  tool: string;
  status: AgentToolCacheStatus;
  /** 0-100 while fetching and the total size is known, else null. */
  percent: number | null;
  /** The typed failure kind when status is "failed", else null. */
  errorKind: ToolErrorKind | null;
};

export type AgentToolsCacheSnapshot = {
  tools: AgentToolCacheState[];
  /** True while any tool is still being fetched. */
  fetching: boolean;
};

export const EMPTY_AGENT_TOOLS_CACHE_SNAPSHOT: AgentToolsCacheSnapshot = {
  tools: [],
  fetching: false,
};

export type AiPiProviderAuthSource =
  | "stored"
  | "runtime"
  | "environment"
  | "fallback"
  | "models_json_key"
  | "models_json_command"
  | null;

export type AiPiProviderStatus = {
  id: string;
  name: string;
  modelCount: number;
  availableModelCount: number;
  configured: boolean;
  authType: "api-key" | "oauth" | "local" | "unknown" | null;
  authMethods: Array<"api-key" | "oauth" | "local">;
  /** Endpoint a local provider serves from. Present only for `local` providers. */
  baseUrl?: string | null;
  authSource?: AiPiProviderAuthSource;
  authLabel?: string | null;
  subscription?: boolean;
  loginLabel?: string | null;
  authExpiresAt?: number | null;
};

export type AiPiInstallationStatus = {
  installed: boolean;
  sdkAvailable: boolean;
  cliAvailable: boolean;
  cliPath: string | null;
  packageRoot: string | null;
  version: string | null;
  agentDir: string;
  settingsPath: string;
  authPath: string;
  modelsPath: string;
  modelsStorePath: string;
  blocker: string | null;
  providers: AiPiProviderStatus[];
  availableModelIds: string[];
  authFileDetected: boolean;
  modelsFileDetected: boolean;
  settingsFileDetected: boolean;
  stale: boolean;
  error?: string | null;
};

/** Pi's only two login types. Device code is an event inside an oauth flow. */
export type PiLoginMethod = "oauth" | "api_key";

/** A Pi provider that can actually be signed into from inside ADE. */
export type PiLoginProvider = {
  id: string;
  name: string;
  authTypes: PiLoginMethod[];
  configured: boolean;
  /** Provider's own wording for the OAuth option, e.g. "Sign in with SuperGrok". */
  loginLabel?: string;
  isSubscription?: boolean;
};

/** Non-secret OpenCode provider metadata shared by main, preload, and renderer. */
export type OpenCodeProviderSummary = {
  id: string;
  name: string;
  /** OpenCode can use the provider now (free models count). */
  connected: boolean;
  /** OpenCode holds a login or key for it; `connected` alone may be free models. */
  signedIn?: boolean;
  modelCount: number;
  availableModelCount?: number;
  /** Environment variable names OpenCode associates with credentials. */
  envVars?: string[];
  /** Non-secret source of an API credential visible to the ADE process. */
  credentialSource?: "config" | "env";
};

export type PiAuthPromptKind = "text" | "secret" | "select" | "confirm" | "manual_code";

export type PiAuthPrompt = {
  requestId: string;
  kind: PiAuthPromptKind;
  title: string;
  message: string;
  placeholder?: string;
  /** For `select`, `value` is the option id Pi expects back verbatim. */
  options?: Array<{ value: string; label: string; description?: string }>;
};

/** Auth URL / device code / progress line Pi emitted mid-flow. */
export type PiAuthNotice = {
  level: "info" | "warn" | "error" | "progress";
  message: string;
  url?: string;
  userCode?: string;
  verificationUri?: string;
};

/** Never carries a credential: the user's typed secret goes straight to Pi. */
export type PiAuthStatusEvent = {
  providerId: string;
  state: "pending" | "prompt" | "success" | "error";
  prompt?: PiAuthPrompt;
  notice?: PiAuthNotice;
  error?: string;
};

/**
 * Cursor.auth.login() progress. Never carries the minted API key — that stays
 * in ADE's encrypted store. `url` is the browser login page for SSH / no-browser
 * hosts to copy.
 */
export type CursorSdkAuthEvent = {
  providerId: "cursor";
  state: "pending" | "success" | "error" | "cancelled" | "logged-out";
  url?: string;
  email?: string;
  error?: string;
};

export type CursorSdkAuthStatus = {
  sdkStatus: "logged-in" | "logged-out";
  email?: string;
  apiKeyExpiresAtMs?: number;
  adeKeyPresent: boolean;
  credentialSource?: AiProviderCredentialSource;
  loginInProgress: boolean;
  loginUrl?: string;
};

export type CursorSdkLoginResult =
  | { ok: true; email?: string; apiKeyExpiresAtMs?: number }
  | { ok: false; error: string };

/** One saved harness preset, as an agent-facing row. */
export type AiHarnessPresetSummary = {
  id: string;
  name: string;
  harness: string;
  model: string;
  /** "Claude account · Work", "API key · OpenRouter", "Codex subscription". */
  source: string;
};

/** One provider account on this machine. Never carries the config path. */
export type AiProviderAccountSummary = {
  id: string;
  provider: string;
  label: string;
  isDefault: boolean;
  signedIn: boolean;
};

export type AiSettingsStatus = {
  mode: "guest" | "subscription";
  availableProviders: {
    claude: AiClaudeAvailability;
    codex: boolean;
    cursor: boolean;
    droid: boolean;
    muse?: boolean;
    qwen?: boolean;
    kimi?: boolean;
    grok?: boolean;
    copilot?: boolean;
    devin?: boolean;
    antigravity?: boolean;
  };
  models: {
    claude: AiModelDescriptor[];
    codex: AiModelDescriptor[];
    cursor: AiModelDescriptor[];
    droid: AiModelDescriptor[];
    muse?: AiModelDescriptor[];
    qwen?: AiModelDescriptor[];
    kimi?: AiModelDescriptor[];
    grok?: AiModelDescriptor[];
    copilot?: AiModelDescriptor[];
    devin?: AiModelDescriptor[];
    antigravity?: AiModelDescriptor[];
  };
  features: AiFeatureUsageRow[];
  detectedAuth?: AiDetectedAuth[];
  providerConnections?: AiProviderConnections;
  runtimeConnections?: AiRuntimeConnections;
  availableModelIds?: ModelId[];
  opencodeBinaryInstalled?: boolean;
  /** Mirrors OpenCodeBinarySource in main/services/opencode/openCodeBinaryManager.ts. */
  opencodeBinarySource?: "user-installed" | "tools-cache" | "bundled" | "missing";
  opencodeInventoryError?: string | null;
  opencodeProviders?: OpenCodeProviderSummary[];
  /** True when opencodeProviders came from the persisted disk cache rather than a live/warm probe. */
  opencodeProvidersStale?: boolean;
  customProviders?: AiCustomProviderConfig[];
  customModelSlugs?: string[];
  /** Epoch ms of the last successful models.dev fetch (or cache mtime on fallback); null if never fetched. */
  modelsDevLastFetchedAt?: number | null;
  piInstallation?: AiPiInstallationStatus;
  apiKeyStore?: {
    secureStorageAvailable: boolean;
    macosKeychainAvailable?: boolean;
    macosKeychainService?: string | null;
    macosKeychainError?: string | null;
    legacyPlaintextDetected: boolean;
    decryptionFailed: boolean;
    /** True until the OS credential store answers its first check (macOS can show a keychain prompt). */
    secureStorageChecking?: boolean;
    encryptedStorePath?: string | null;
    legacyPlaintextPath?: string | null;
  };
  /**
   * Saved harness presets and this machine's provider accounts. Agents read
   * these from `ade actions run ai getStatus` to answer "what brains exist"
   * without a second round trip; the `ade-harnesses` skill documents them.
   * Omitted when the machine has none.
   */
  harnessPresets?: AiHarnessPresetSummary[];
  providerAccounts?: AiProviderAccountSummary[];
  /**
   * Free models on this machine (`shared/freeModels.ts`). Omitted by a brain
   * older than the Free page; read a missing block as "someone is signed in".
   */
  freeModels?: AiFreeModelsStatus;
  /**
   * No machine answered: a stand-in with nothing set up, sent while the AI
   * service is unavailable (desktop) or before the web reaches the project's
   * computer. It says nothing about this machine's providers or free models,
   * so nothing may tell the person "no AI provider" from it.
   */
  placeholder?: true;
};

/** What the machine that answers the status knows about free models. */
export type AiFreeModelsStatus = {
  /**
   * Nothing on this machine can chat except free models: no provider signed
   * in, no API key, no custom provider, no local model. New chats start on a
   * free model.
   */
  nothingSignedIn: boolean;
  /**
   * A provider was signed in on this machine at some point, or an agent ran
   * here. False only for a new person: their sign-in strip offers free models.
   */
  everSignedIn: boolean;
  /** The free model the model manifest prefers for a new chat, in order. */
  preferredDefaultModelIds: string[];
};
export type AiFeatureToggles = Partial<Record<AiFeatureKey, boolean>>;

export type AiBudgetLimit = {
  dailyLimit?: number;
};

export type AiBudgets = Partial<Record<AiFeatureKey, AiBudgetLimit>>;

export type AiCliPermissionMode = "read-only" | "edit" | "full-auto";
export type AiCliSandboxPermissions = "read-only" | "workspace-write" | "danger-full-access";
export type AiInProcessPermissionMode = "plan" | "edit" | "full-auto" | "config-toml";

export type AiCliPermissionSettings = {
  mode?: AiCliPermissionMode;
  sandboxPermissions?: AiCliSandboxPermissions;
  writablePaths?: string[];
  commandAllowlist?: string[];
  allowedTools?: string[];
  settingsSources?: Array<"user" | "project" | "local">;
  maxBudgetUsd?: number;
};

export type AiInProcessPermissionSettings = {
  mode?: AiInProcessPermissionMode;
};

export type AiProviderPermissions = {
  claude?: AgentChatPermissionMode;
  codex?: AgentChatPermissionMode;
  cursor?: AgentChatPermissionMode;
  droid?: AgentChatPermissionMode;
  opencode?: AgentChatPermissionMode;
  pi?: AgentChatPermissionMode;
  muse?: AgentChatPermissionMode;
  // The ACP providers. One key each, sharing one option list, because they
  // share one permission round-trip (`session/request_permission`).
  qwen?: AgentChatPermissionMode;
  kimi?: AgentChatPermissionMode;
  grok?: AgentChatPermissionMode;
  copilot?: AgentChatPermissionMode;
  devin?: AgentChatPermissionMode;
  antigravity?: AgentChatPermissionMode;
  codexSandbox?: "read-only" | "workspace-write" | "danger-full-access";
  writablePaths?: string[];
  allowedTools?: string[];
};

export type AiPermissionSettings = {
  cli?: AiCliPermissionSettings;
  inProcess?: AiInProcessPermissionSettings;
  /** Per-provider permission config, preferred over legacy cli/inProcess knobs. */
  providers?: AiProviderPermissions;
};

export type WorkerSafetyPolicy = {
  permissionLevel: "read-only" | "edit" | "full-auto";
  sandbox?: boolean;
  allowedTools?: string[];
  deniedTools?: string[];
};

export type WorkerSandboxConfig = {
  /** Regex patterns for bash commands that are always blocked */
  blockedCommands: string[];
  /** Regex patterns for bash commands that are always allowed */
  safeCommands: string[];
  /** Regex patterns for files that cannot be modified */
  protectedFiles: string[];
  /** Paths workers can access, relative to project root (default: ["./"]) */
  allowedPaths: string[];
  /** If true, commands not matching safe or blocked lists are blocked (default: false) */
  blockByDefault: boolean;
};

export type AiConflictResolutionConfig = {
  changeTarget?: "target" | "source" | "ai_decides";
  postResolution?: "unstaged" | "staged" | "commit";
  prBehavior?: "do_nothing" | "open_pr" | "add_to_existing";
  autonomy?: "propose_only" | "auto_apply";
  autoApplyThreshold?: number;
};

/** Unified config for AI-generated titles and summaries across all session types (chat, CLI, terminal). */
export type SessionIntelligenceConfig = {
  titles?: {
    enabled?: boolean;
    modelId?: ModelId | null;
    reasoningEffort?: string | null;
    /** Whether to regenerate the title when the session completes */
    refreshOnComplete?: boolean;
  };
  summaries?: {
    enabled?: boolean;
    modelId?: ModelId | null;
    reasoningEffort?: string | null;
  };
};

export type AiChatConfig = {
  defaultProvider?: "codex" | "claude" | "cursor" | "opencode" | "last_used";
  defaultApprovalPolicy?: "auto" | "approve_mutations" | "approve_all";
  sendOnEnter?: boolean;
  /** Reasoning effort for auto-title generation */
  autoTitleReasoningEffort?: string | null;
  codexSandbox?: "read-only" | "workspace-write" | "danger-full-access";
  claudePermissionMode?: "default" | "auto" | "plan" | "acceptEdits" | "bypassPermissions";
  sessionBudgetUsd?: number;
  /** Default permission mode for new OpenCode/API-model chat sessions */
  opencodePermissionMode?: AiInProcessPermissionMode;
  /**
   * Auto-allow the provider permission gate for the ADE `ask_user` tool so the
   * inline question card surfaces immediately instead of being shadowed by a
   * redundant tool-approval prompt. Defaults to true.
   */
  autoAllowAskUser?: boolean;
  /**
   * Load the user's own Pi extensions inside ADE chat, bound to ADE's UI
   * bridge. Defaults to true, matching what `pi` does in a terminal. Turning it
   * off runs ADE chat with Pi's built-in tools only; the Pi CLI is unaffected
   * either way.
   */
  piExtensionsEnabled?: boolean;
  /**
   * Draw what Claude Code mods show (status lines, toasts, a band above the
   * prompt, panes) in ADE chat. Off unless set to true: the channel is
   * private to Claude Code. The mods' hooks run either way; this only
   * controls the drawing.
   */
  claudePluginUiEnabled?: boolean;
  /** Global kill switch for durable Claude wakeups, cron tasks, and loops. */
  scheduledWorkPaused?: boolean;
  /**
   * Continue a chat whose turn an ADE restart cut short (a crash, a force quit,
   * a reboot). On unless set to false. Settled and archived chats stay asleep.
   */
  continueAfterRestart?: boolean;
  /**
   * Suggest the next prompt in the empty composer for providers that do not
   * suggest one themselves (Claude Code always does). Off unless set to true:
   * each finished turn costs one small call on the chat's helper model. Lives
   * in `.ade/local.yaml`, so it is per project and per machine.
   */
  promptSuggestionsEnabled?: boolean;
  /**
   * The same suggestion for Codex chats, which Codex does not suggest itself.
   * On unless set to false: one call on the cheap helper (Luna) per finished
   * turn. Separate from `promptSuggestionsEnabled` so Codex can be on while
   * the other providers stay off.
   */
  codexPromptSuggestionsEnabled?: boolean;
  /**
   * "Smart decisions (Jev)": let ADE ask the Jev decision model small
   * questions (did a turn end on a question?) before its built-in rules. On
   * unless set to false. OpenCode's free Jev needs no sign-in; the ADE bonus
   * takes over when its daily allowance is out. Lives in `.ade/local.yaml`.
   */
  smartDecisionsEnabled?: boolean;
  /**
   * Once OpenCode's free allowance is out, spend the user's own OpenCode Zen
   * balance on Jev before the ADE bonus. Off unless set to true; needs a Zen
   * sign-in on this machine.
   */
  jevZenCreditEnabled?: boolean;
  /**
   * The Smart decisions groups (`shared/jevSettings.ts`), each on unless set
   * to false and only asked while `smartDecisionsEnabled` is on: whether a
   * chat or CLI is waiting on you and status lines are current; settle
   * suggestions for finished chats; ⌘K's Suggested commands; new lanes' emoji.
   */
  smartChatStatusEnabled?: boolean;
  smartSettleNudgeEnabled?: boolean;
  smartPaletteEnabled?: boolean;
  smartLaneEmojiEnabled?: boolean;
  /**
   * Under "Waiting on you": also check plain terminals (not only agent CLIs)
   * for a prompt waiting on the user, which sends their last screen to Jev,
   * redacted and capped at 4 KB. On unless set to false.
   */
  smartPlainTerminalsEnabled?: boolean;
  /**
   * Jev's model and effort hint beside the composer's pickers (needs Smart
   * decisions on). `model_and_effort` (the default) may suggest another model;
   * `effort_only` only suggests an effort on the chosen model; `off` shows
   * nothing and is the group's switch.
   */
  modelHintMode?: "model_and_effort" | "effort_only" | "off";
};
export type AiConfig = {
  compaction?: Record<string, ProviderCompactionSettings>;
  mode?: ProviderMode;
  defaultProvider?: string;
  taskRouting?: Partial<Record<AiTaskRoutingKey, AiTaskRoutingRule>>;
  features?: AiFeatureToggles;
  budgets?: AiBudgets;
  permissions?: AiPermissionSettings;
  conflictResolution?: AiConflictResolutionConfig;
  chat?: AiChatConfig;
  // OpenCode/runtime-backed fields
  apiKeys?: Record<string, string>;
  localProviders?: AiLocalProviderConfigs;
  /** User-defined OpenAI-compatible providers injected into the OpenCode server config. */
  customProviders?: AiCustomProviderConfig[];
  /** Extra model slugs (provider/model) the user pinned as selectable beyond probed inventory. */
  customModelSlugs?: string[];
  /**
   * Providers the user switched off in Settings → Agents & Models.
   *
   * A disabled provider still has a settings page — that is where the switch
   * lives, and a one-way door is a bug — but it offers no models anywhere else:
   * not in a picker, not in the catalog ADE publishes to the phone, not to a
   * chat that tries to start on it.
   *
   * Deliberately `string[]` rather than a union of today's ten ids: this list
   * crosses the sync wire, and a machine running an older build must be able to
   * read a newer one's list without losing the entries it does not recognise.
   */
  disabledProviders?: string[];
  workerSafety?: WorkerSafetyPolicy;
  /** Per-feature model overrides, e.g. { narratives: "claude-sonnet-5" } */
  featureModelOverrides?: Partial<Record<AiFeatureKey, string | null>>;
  /** Per-feature reasoning effort overrides */
  featureReasoningOverrides?: Partial<Record<AiFeatureKey, string | null>>;
  /** Unified title + summary intelligence config for all session types */
  sessionIntelligence?: SessionIntelligenceConfig;
};

export type ProjectIdentityConfig = {
  /**
   * Project-root-relative path to the icon shown in ADE project tabs/catalogs.
   * `null` explicitly disables automatic icon detection for the project.
   */
  iconPath?: string | null;
};

export type AiIntegrationStatus = {
  mode: ProviderMode;
  availableProviders: {
    claude: AiClaudeAvailability;
    codex: boolean;
    cursor: boolean;
    droid: boolean;
    muse?: boolean;
    qwen?: boolean;
    kimi?: boolean;
    grok?: boolean;
    copilot?: boolean;
    devin?: boolean;
    antigravity?: boolean;
  };
  models: {
    claude: AgentChatModelInfo[];
    codex: AgentChatModelInfo[];
    cursor: AgentChatModelInfo[];
    droid: AgentChatModelInfo[];
    muse?: AgentChatModelInfo[];
    qwen?: AgentChatModelInfo[];
    kimi?: AgentChatModelInfo[];
    grok?: AgentChatModelInfo[];
    copilot?: AgentChatModelInfo[];
    devin?: AgentChatModelInfo[];
    antigravity?: AgentChatModelInfo[];
  };
  // OpenCode/runtime-backed fields
  detectedAuth?: AiDetectedAuth[];
  providerConnections?: AiProviderConnections;
  runtimeConnections?: AiRuntimeConnections;
  availableModelIds?: ModelId[];
  piInstallation?: AiPiInstallationStatus;
};

export type ProjectUiConfig = {
  linearBatchLaunchDefaultPrompt?: string;
  /**
   * Public HTTPS base URL for the ADE Webhook Gateway. Stored in local config
   * so external event automations can be gated without exposing local sockets.
   */
  webhookGatewayPublicUrl?: string;
};

/** Where a link clicked inside ADE opens by default. */
export type BrowserLinkOpenMode = "in-app" | "external";

/**
 * Built-in browser preferences.
 *
 * Machine-local by intent: which browser your links open in is a property of
 * the machine you are sitting at, not of the repository, so it belongs in
 * `.ade/local.yaml` rather than the committed `ade.yaml`. Writing it to the
 * shared file still works — the merge below honours it — but nothing in ADE
 * puts it there.
 */
export type ProjectBrowserConfig = {
  /**
   * `in-app` (default) opens links in ADE's built-in browser, which carries the
   * authenticated profile; `external` hands them to the system browser.
   * Mod+Click always overrides this to external, and Shift+Click to in-app.
   */
  linkOpenMode?: BrowserLinkOpenMode;
  /**
   * Open a background tab when a terminal in this project prints a dev-server
   * ready line. Defaults to `true`. The tab never steals focus and never opens
   * the pane; it is there when you look. Set `false` to keep the Browser tool
   * strictly manual.
   */
  autoOpenDevServer?: boolean;
};

export type ProjectConfigFile = {
  version?: number;
  project?: ProjectIdentityConfig;
  testSuites?: ConfigTestSuiteDefinition[];
  laneOverlayPolicies?: ConfigLaneOverlayPolicy[];
  automations?: ConfigAutomationRule[];
  environments?: EnvironmentMapping[];
  github?: {
    prPollingIntervalSeconds?: number;
    prTranscriptGists?: {
      enabled?: boolean;
    };
    /**
     * Automatically map open/draft same-repo GitHub PRs to the matching ADE
     * worktree lane by branch (defaults to true). Disable to require manual
     * linking.
     */
    autoMapByBranch?: boolean;
    /**
     * Append the "Open in DAEX" deeplink footer to pull requests created,
     * linked, or repaired by DAEX (defaults to true).
     */
    prDeeplinkFooter?: boolean;
  };
  issueTrackers?: {
    jira?: {
      projectKeys: string[];
    };
  };
  git?: {
    /**
     * Where new lanes used to start on this computer. Read only as the
     * fallback for a project's new-lane defaults until the account holds them.
     */
    newLaneBaseSource?: NewLaneBaseSource;
  };
  ai?: AiConfig;
  /** Default lane environment initialization config */
  laneEnvInit?: LaneEnvInitConfig;
  /** Lane templates: reusable initialization recipes (Phase 5 W2) */
  laneTemplates?: ConfigLaneTemplate[];
  /** Default lane template ID applied to new lanes */
  defaultLaneTemplate?: string;
  /** Lane lifecycle & cleanup configuration */
  laneCleanup?: LaneCleanupConfig;
  providers?: Record<string, unknown>;
  linearSync?: LinearSyncConfig;
  ui?: ProjectUiConfig;
  browser?: ProjectBrowserConfig;
  /** This computer's spend cap (`shared/spendCap.ts`); read in `local.yaml` only. */
  usage?: BudgetCapConfig;
};

export type ProjectConfigCandidate = {
  shared: ProjectConfigFile;
  local: ProjectConfigFile;
  /**
   * `trust.localHash` of the snapshot `local` was edited from. When set, the
   * save is refused with `project_config_changed_on_disk` if `.ade/local.yaml`
   * changed since that read (an editor or an agent wrote it), instead of
   * writing the stale copy over the change. Left out, the save writes as is.
   */
  baseLocalHash?: string | null;
};

/** Code of a save refused because local.yaml changed under it (see `codedError`). */
export const PROJECT_CONFIG_CHANGED_ON_DISK = "project_config_changed_on_disk";

export type EffectiveProjectConfig = {
  version: number;
  project?: ProjectIdentityConfig;
  testSuites: TestSuiteDefinition[];
  laneOverlayPolicies: LaneOverlayPolicy[];
  automations: AutomationRule[];
  environments?: EnvironmentMapping[];
  github?: {
    prPollingIntervalSeconds?: number;
    prTranscriptGists?: {
      enabled: boolean;
    };
    /** Auto-map same-repo PRs to lanes by branch. Defaults to true. */
    autoMapByBranch?: boolean;
    /** Append the "Open in DAEX" deeplink footer to PR bodies. Defaults to true. */
    prDeeplinkFooter?: boolean;
  };
  issueTrackers?: {
    jira?: {
      projectKeys: string[];
    };
  };
  git: {
    /** Set only when an older `.ade` config has it; see `ProjectConfigFile.git`. */
    newLaneBaseSource?: NewLaneBaseSource;
  };
  ai?: AiConfig;
  /** Default lane environment initialization config */
  laneEnvInit?: LaneEnvInitConfig;
  /** Lane templates: reusable initialization recipes (Phase 5 W2) */
  laneTemplates?: LaneTemplate[];
  /** Default lane template ID */
  defaultLaneTemplate?: string;
  /** Lane lifecycle & cleanup configuration */
  laneCleanup?: LaneCleanupConfig;
  providerMode?: ProviderMode;
  providers?: Record<string, unknown>;
  linearSync?: LinearSyncConfig;
  ui?: ProjectUiConfig;
  browser?: ProjectBrowserConfig;
  cto?: {
    companyBudgetMonthlyCents?: number;
    budgetTelemetry?: {
      enabled?: boolean;
      codexSessionsRoot?: string;
      claudeProjectsRoot?: string;
    };
  };
};

export type ProjectConfigValidationIssue = {
  path: string;
  message: string;
};

export type ProjectConfigValidationResult = {
  ok: boolean;
  issues: ProjectConfigValidationIssue[];
};

export type ProjectConfigTrust = {
  sharedHash: string;
  localHash: string;
};

/**
 * A setting that follows the ADE account (account project plan, slices
 * Y2 to Y4) and needs the person: this computer had a different value when
 * it moved (the account's is in use), or a value stays on this computer.
 */
export type ProjectConfigAccountNotice =
  | {
    kind: "account_setting";
    /** The account row, such as `prs.pollIntervalSeconds`. */
    key: string;
    /** The setting's name in Settings. */
    label: string;
  }
  | {
    /**
     * A value that stays on this computer instead of the account: it holds
     * a credential-shaped key (`names`), names a folder on this computer, or
     * is over the size cap.
     */
    kind: "kept_here";
    key: string;
    label: string;
    reason: "secret" | "machine_path" | "too_large";
    /** For `secret`: the key names, never their values. */
    names?: string[];
  };

export type ProjectConfigSnapshot = {
  shared: ProjectConfigFile;
  local: ProjectConfigFile;
  effective: EffectiveProjectConfig;
  validation: ProjectConfigValidationResult;
  trust: ProjectConfigTrust;
  paths: {
    sharedPath: string;
    localPath: string;
  };
  /** Settings that follow the account and need the person (a different value here, or a value kept here). Absent from older brains. */
  accountNotices?: ProjectConfigAccountNotice[];
};

export type ProjectConfigDiff = {
  sharedChanged: boolean;
  localChanged: boolean;
  sharedHash: string;
  localHash: string;
};

export type TestRunSummary = {
  id: string;
  suiteId: string;
  suiteName: string;
  laneId: string | null;
  status: TestRunStatus;
  exitCode: number | null;
  durationMs: number | null;
  startedAt: string;
  endedAt: string | null;
  logPath: string;
};

export type TestRunEvent = {
  type: "run";
  run: TestRunSummary;
};

export type TestLogEvent = {
  type: "log";
  runId: string;
  suiteId: string;
  stream: "stdout" | "stderr";
  chunk: string;
  ts: string;
};

export type TestEvent = TestRunEvent | TestLogEvent;

export type RunTestSuiteArgs = {
  laneId: string;
  suiteId: string;
};

export type StopTestRunArgs = {
  runId: string;
};

export type ListTestRunsArgs = {
  laneId?: string;
  suiteId?: string;
  limit?: number;
};

export type GetTestLogTailArgs = {
  runId: string;
  maxBytes?: number;
};
