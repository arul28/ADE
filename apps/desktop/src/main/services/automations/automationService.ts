import { unknownModelHint } from "../../../shared/launchModelRule";
import { AdeExpectedError, carryExpected } from "../../../shared/expectedError";
import { createHash, randomUUID } from "node:crypto";
import { automationCloudHomeProblem, automationCloudProblem, automationCloudTarget, localTimeZone, parseAutomationCloudTarget } from "../../../shared/automationCloud";
import { AUTOMATION_WEBHOOK_UNTRUSTED_NOTICE, type CloudAutomationSpec, type CloudAutomationTrigger } from "../../../../../account-directory/src/cloud/contract";
import { isAdeCloudHome } from "../../../shared/automationHome";
import { execFile, spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { loadNodeCron } from "../shared/lazyPackages";
import type {
  AutomationAction,
  AutomationActionResult,
  AutomationActionStatus,
  AutomationAgentLimits,
  AutomationConfidenceScore,
  AutomationExecution,
  AutomationIngressEventRecord,
  AutomationIngressDelivery,
  AutomationIngressSource,
  AutomationIngressStatus,
  AutomationWebhookGatewayStatus,
  AutomationManualTriggerRequest,
  AutomationRule,
  AutomationRuleOrigin,
  AutomationRuleScope,
  AutomationRuleSummary,
  AutomationCloudHomeState,
  AutomationRun,
  AutomationRunDetail,
  AutomationRunListArgs,
  AutomationRunQueueStatus,
  AutomationRunStatus,
  AutomationScheduledCleanup,
  AutomationsEventPayload,
  AutomationToolFamily,
  AutomationTestCleanupResult,
  AutomationTestEvent,
  AutomationTestPlan,
  AutomationTestPlanStep,
  AutomationTestRequest,
  AutomationTestRunInfo,
  AutomationTestRunMode,
  AutomationTrigger,
  AutomationTriggerType,
  ModelId,
  NormalizedLinearIssue,
  PrSummary,
  RunAdeActionConfig,
} from "../../../shared/types";
import type { ChatLaunchArgs, ChatLaunchLaneConfig } from "../../../shared/types/chatLaunch";
import { followCloudLaneLaunch } from "../../../shared/cloudLaneLaunch";
import { AUTOMATION_LANE_MODES, AUTOMATION_STEP_TYPES, AUTOMATION_TRIGGER_TYPES, triggerDeliveryKeyForType } from "../../../shared/types";
import type { AutomationCapabilities, LaneLifecycleEvent } from "../../../shared/types";
import { advanceLaneToPrHead, resolvePrBranchLane, type AutomationPrLaneService } from "./automationPrBranchLane";
import {
  createAutomationTestRuns,
  describeHeldBackStep,
  safeTestHoldsBack,
  safeTestRule,
  testNotificationTitle,
  withSafeTestNotice,
} from "./automationTestRun";
import { AUTOMATION_CHAT_SESSION_PREFIX } from "../../../shared/types/macDesktop";
import { automationRunNeedsLane, createsLaneForRun, requiresTriggerLane } from "../../../shared/automationRunLane";
import { stripHostAuthoredMessageProvenance } from "../chat/spawnMissionOwnership";
import type { Logger } from "../logging/logger";
import {
  ensureAutomationScheduleOccurrenceSchema,
  type AdeDb,
  type SqlValue,
} from "../state/kvDb";
import {
  AUTOMATION_SCHEDULE_OCCURRENCE_RETENTION_MS,
  INGRESS_EVENT_RETENTION_MS,
  PR_SNAPSHOT_RETENTION_DAYS,
  createRetentionPruneGate,
  pruneIngressEventRowsForProject,
} from "../state/dbMaintenanceApi";
import type { createLaneService } from "../lanes/laneService";
import type { createProjectConfigService } from "../config/projectConfigService";
import type { createConflictService } from "../conflicts/conflictService";
import { watchTree, type TreeWatcher } from "../shared/treeWatcher";
import type { createTestService } from "../tests/testService";
import type { createAgentChatService } from "../chat/agentChatService";
import type { createBudgetCapService } from "../usage/budgetCapService";
import type { BudgetCapProvider } from "../../../shared/types/usage";
import { buildClaudeReadOnlyWorkerAllowedTools } from "../ai/tools/workerSandboxDefaults";
import { isRecord, matchesGlob, normalizeSet, nowIso, resolvePathWithinRoot, safeJsonParse } from "../shared/utils";
import { terminateProcessTree } from "../shared/processExecution";
import { getAppDefaultModelDescriptor, getDefaultModelDescriptor, getModelById, getModelDescriptorForPermissionMode, modelSupportsFastMode, resolveChatProviderForDescriptor, resolveProviderGroupForModel } from "../../../shared/modelRegistry";
import { isAdeFreeModelId } from "../../../shared/adeFreeModels";
import { ADE_FREE_MODELS_UNWATCHED_MESSAGE } from "../freeModels/adeFreeModelsLaunch";
import { cursorPermissionFromMisfiledOpenCode } from "../../../shared/cursorModes";
import { resolveTailscaleCliPath } from "../sync/resolveTailscaleCliPath";
import {
  normalizeAutomationAgentLimits,
  normalizeRunCommandTimeoutMs,
  RUN_COMMAND_DEFAULT_TIMEOUT_MS,
} from "../../../shared/automationLimits";
import { SessionTurnAbandonedError } from "../chat/sessionTurnLimits";
import { PENDING_INPUT_SEND_BLOCKED_MESSAGE } from "../../../shared/pendingInputAnswers";
import { isMovedAwayChatError } from "../../../shared/crossMachineMoveLock";
import { markFeatureFound } from "../onboarding/featureFound";
import { CROSS_MACHINE_CALLER_FIELDS } from "../../../shared/crossMachineHandoff";
import { BRAND } from "../../../shared/brand";
import { ADE_CLI_COMMAND_NAMES } from "../../../shared/cliCommandNames";
import { ADE_DIR_NAME_PATTERN, isUnderAdeDirRelative } from "../../../shared/adeDirNames";

const execFileAsync = promisify(execFile);

/** What an agent step runs with when neither it nor its rule picks a mode. */
const AUTOMATION_DEFAULT_PERMISSION_MODE = "full-auto" as const;

type CronTask = {
  cronExpression: string;
  stop: () => void;
};

type CronScheduler = {
  validate: (expression: string) => boolean;
  schedule: (
    expression: string,
    callback: (scheduledAt?: Date | string) => void,
  ) => { stop: () => void };
};

/** node-cron as the scheduler, loaded at the first validate or schedule. */
const lazyCronScheduler: CronScheduler = {
  validate: (expression) => loadNodeCron().validate(expression),
  schedule: (expression, callback) => loadNodeCron().schedule(expression, callback),
};

function scheduledMinuteSlot(date: Date): string {
  const slot = new Date(date);
  slot.setUTCSeconds(0, 0);
  return slot.toISOString();
}

function scheduleOccurrenceKey(args: {
  projectId: string;
  automationId: string;
  triggerIndex: number;
  cronExpression: string;
  scheduledSlot: string;
}): string {
  return createHash("sha256")
    .update(JSON.stringify([
      args.projectId,
      args.automationId,
      args.triggerIndex,
      args.cronExpression,
      args.scheduledSlot,
    ]))
    .digest("hex");
}

function firstEnvValue(keys: readonly string[]): string | null {
  for (const key of keys) {
    const value = process.env[key]?.trim();
    if (value) return value;
  }
  return null;
}

function normalizePublicWebhookUrl(value: string | null | undefined): string | null {
  const trimmed = value?.trim();
  if (!trimmed) return null;
  try {
    const url = new URL(trimmed);
    if (url.protocol !== "https:") return null;
    return url.toString().replace(/\/$/, "");
  } catch {
    return null;
  }
}

function buildWebhookGatewayPublicUrl(): string | null {
  return normalizePublicWebhookUrl(firstEnvValue([
    "ADE_WEBHOOK_GATEWAY_PUBLIC_URL",
    "ADE_PUBLIC_WEBHOOK_URL",
    "ADE_AUTOMATION_WEBHOOK_PUBLIC_URL",
  ]));
}

function inferWebhookGatewayProvider(publicUrl: string | null, tailscaleAvailable = false): AutomationWebhookGatewayStatus["provider"] {
  if (publicUrl?.includes(".ts.net")) return "tailscale";
  if (publicUrl) return "custom";
  return tailscaleAvailable ? "tailscale" : null;
}

function defaultWebhookGatewayStatus(localUrl: string | null = null, configuredPublicUrl?: string | null): AutomationWebhookGatewayStatus {
  const publicUrl = configuredPublicUrl ?? buildWebhookGatewayPublicUrl();
  const forcedReady = firstEnvValue(["ADE_WEBHOOK_GATEWAY_READY", "ADE_AUTOMATION_WEBHOOK_READY"]) === "1";
  const provider = inferWebhookGatewayProvider(publicUrl);
  const ready = forcedReady || Boolean(publicUrl && provider === "custom");
  return {
    enabled: ready || Boolean(publicUrl),
    ready,
    status: ready ? "online" : publicUrl && provider === "tailscale" ? "pending-approval" : "needs-public-url",
    publicUrl,
    localUrl,
    provider,
    tailscale: {
      available: false,
      hostname: null,
      message: null,
    },
    lastCheckedAt: null,
    lastError: null,
  };
}

function extractTailscaleHostname(payload: unknown): string | null {
  if (!payload || typeof payload !== "object") return null;
  const self = (payload as { Self?: unknown }).Self;
  if (!self || typeof self !== "object") return null;
  const dnsName = typeof (self as { DNSName?: unknown }).DNSName === "string"
    ? (self as { DNSName: string }).DNSName.trim().replace(/\.$/, "")
    : "";
  if (dnsName) return dnsName;
  const hostName = typeof (self as { HostName?: unknown }).HostName === "string"
    ? (self as { HostName: string }).HostName.trim()
    : "";
  return hostName || null;
}

function hasTailscaleFunnelConfig(payload: unknown): boolean {
  return isRecord(payload) && Object.keys(payload).length > 0;
}

function ruleTriggers(rule: Pick<AutomationRule, "triggers" | "trigger">): AutomationTrigger[] {
  const triggers = Array.isArray(rule.triggers) && rule.triggers.length > 0
    ? rule.triggers
    : rule.trigger
      ? [rule.trigger]
      : [];
  return triggers;
}

function readGitHubOriginFromConfig(projectRoot: string): string | null {
  try {
    const dotGitPath = path.join(projectRoot, ".git");
    if (!fs.existsSync(dotGitPath)) return null;
    const dotGitStat = fs.statSync(dotGitPath);
    let gitDir = dotGitPath;
    if (dotGitStat.isFile()) {
      const match = /^gitdir:\s*(.+)\s*$/im.exec(fs.readFileSync(dotGitPath, "utf8"));
      if (!match?.[1]) return null;
      gitDir = path.resolve(projectRoot, match[1].trim());
    }
    const commonDirFile = path.join(gitDir, "commondir");
    const commonDir = fs.existsSync(commonDirFile)
      ? path.resolve(gitDir, fs.readFileSync(commonDirFile, "utf8").trim())
      : gitDir;
    for (const configPath of [path.join(gitDir, "config.worktree"), path.join(commonDir, "config"), path.join(gitDir, "config")]) {
      if (!fs.existsSync(configPath)) continue;
      const raw = fs.readFileSync(configPath, "utf8");
      const section = /\[remote\s+"origin"\]([\s\S]*?)(?=\n\s*\[|$)/i.exec(raw)?.[1] ?? "";
      const url = /^\s*url\s*=\s*(.+?)\s*$/im.exec(section)?.[1]?.trim() ?? "";
      if (url) return url;
    }
  } catch {
    // Missing or transiently unreadable git metadata means polling is not a
    // dependable ingress path for enable-gating purposes.
  }
  return null;
}

function hasConfiguredGitHubOrigin(projectRoot: string): boolean {
  const origin = readGitHubOriginFromConfig(projectRoot);
  return Boolean(origin && /(^|[/:@])github\.com[/:]/i.test(origin));
}

/**
 * Contract for the shared ADE-action registry. Implementations bridge to the
 * same allowlist and service map that the RPC server's `run_ade_action` uses
 * so that automations and CTO calls cannot diverge.
 */
export type AutomationAdeActionRegistry = {
  isAllowed(domain: string, action: string): boolean;
  getService(domain: string): Record<string, unknown> | null;
  /** Every domain's service from one build, for callers that read many domains at once. */
  getServices?(): Partial<Record<string, unknown>>;
  listDomains(): string[];
  listActions(domain: string): string[];
};

type TriggerIssueContext = {
  number: number;
  title: string;
  body?: string;
  author?: string;
  labels?: string[];
  repo?: string;
  url?: string;
};

type TriggerPrContext = TriggerIssueContext & {
  baseBranch?: string;
  headBranch?: string;
  draft?: boolean;
  merged?: boolean;
};

type TriggerLinearIssueContext = {
  id: string;
  title?: string;
  team?: string;
  project?: string;
  assignee?: string;
  state?: string;
  previousState?: string;
  labels?: string[];
};

export type TriggerWebhookRequest = {
  hookId: string;
  method: string;
  headers: Record<string, string>;
  query: Record<string, string>;
  body: unknown;
};

/** Webhook request fields that placeholders read without a `webhook.` prefix. */
const WEBHOOK_REQUEST_FIELDS = new Set(["body", "headers", "query", "method"]);

export type TriggerContext = {
  triggerType: AutomationTriggerType;
  laneId?: string;
  laneName?: string;
  sessionId?: string;
  commitSha?: string;
  reason?: string;
  scheduledAt?: string;
  /** Internal schedule identity used to validate queued callbacks after reload. */
  scheduleTriggerIndex?: number;
  scheduleCronExpression?: string;
  reviewProfileOverride?: AutomationRule["reviewProfile"] | null;
  verboseTrace?: boolean;
  ingressEventId?: string;
  ingressSource?: AutomationIngressSource;
  ingressEventKey?: string;
  eventName?: string;
  author?: string;
  labels?: string[];
  paths?: string[];
  keywords?: string[];
  branch?: string;
  targetBranch?: string;
  project?: string;
  team?: string;
  assignee?: string;
  stateTransition?: string;
  changedFields?: string[];
  draftState?: "draft" | "ready" | "any";
  summary?: string;
  repo?: string;
  /** Structured GitHub issue payload for `github.issue_*` triggers. */
  issue?: TriggerIssueContext;
  /** Structured GitHub PR payload for `github.pr_*` triggers. */
  pr?: TriggerPrContext;
  /** Structured Linear payload for `linear.*` triggers. */
  linear?: { issue: TriggerLinearIssueContext };
  /** Set for `linear.agent_*` triggers: the Linear agent session that started this run. */
  linearAgent?: TriggerLinearAgentContext;
  /** Structured chat-session payload for `session.*` triggers. */
  session?: TriggerSessionContext;
  /**
   * What this run has made so far, for `{{run.*}}` in later steps: a
   * notification can open the chat or lane the run created, which did not
   * exist when the rule was written. Filled in as the run goes.
   */
  run?: AutomationRunTemplateContext;
  /** Set on a test run. A safe test holds back outward steps; both kinds mark notifications "[Test]". */
  test?: AutomationTestRunInfo;
  /**
   * Custom webhook request. Its fields read at the top of the placeholder
   * namespace: `{{trigger.body.*}}`, `{{trigger.headers.*}}`,
   * `{{trigger.query.*}}`, `{{trigger.method}}`.
   */
  webhook?: TriggerWebhookRequest;
};

export type TriggerLinearAgentContext = {
  agentSessionId: string;
  /** Linear's formatted issue + comments + guidance, written for an agent prompt. */
  promptContext: string | null;
  /** Who delegated or mentioned the agent. */
  creatorName: string | null;
  /** The comment that mentioned the agent, when the session came from a mention. */
  commentBody: string | null;
};

/**
 * Lets the Linear agent service take part in an agent-session run it started.
 * Every hook runs only for runs whose trigger carries `linearAgent`.
 */
export type AutomationLinearAgentHooks = {
  /** Checks that must pass before a lane exists (the model is usable here). Throw to fail the run. */
  beforeRun?: (args: { rule: AutomationRule; trigger: TriggerContext; runId: string }) => Promise<void>;
  /** Returns the lane to run in, or null to use the rule's normal lane choice. */
  resolveLane?: (args: { rule: AutomationRule; trigger: TriggerContext; runId: string }) => Promise<string | null>;
  /** Runs after the chat exists and before its first turn. */
  onSessionCreated?: (args: { rule: AutomationRule; trigger: TriggerContext; runId: string; sessionId: string; laneId: string }) => Promise<void>;
  /** Runs once when the run ends, for success and for every failure path. */
  onRunFinished?: (args: {
    rule: AutomationRule;
    trigger: TriggerContext;
    runId: string;
    sessionId: string | null;
    status: "succeeded" | "failed";
    error: string | null;
  }) => void;
};

/**
 * Chat-session payload carried by `session.limit_reached`, `session.failed`,
 * `session.ended_without_pr` and `session.settled`. Mirrored onto `trigger.sessionId` /
 * `trigger.laneId` so lane-shaped filters and existing templates keep working,
 * and readable from templates as `{{trigger.session.*}}`.
 */
export type TriggerSessionContext = {
  sessionId: string;
  provider?: string;
  modelId?: string;
  laneId?: string;
  /** ISO timestamp the provider's usage window reopens. Limit triggers only. */
  resetAt?: string;
};

/**
 * The host-callback payload the chat runtime hands to
 * `automationService.onSessionSignal` when a session reports a usage limit or a
 * provider/API failure. `session.ended_without_pr` is not in here: the service
 * derives that one itself from `onSessionEnded`.
 */
/**
 * One built-in action's result. `handoffSessionId` is set only by the `handoff`
 * action: `HandoffLaunchJob` is a renderer-only type, so main hands the new
 * session id to the renderer on the `runs-updated` event and the renderer
 * builds the job from it.
 */
/**
 * What the service hands to `onEvent`. Same shape the renderer receives on
 * `IPC.automationsEvent`, so the two cannot drift.
 */
export type AutomationServiceEvent = AutomationsEventPayload;

export type AutomationActionOutcome = {
  status: AutomationActionStatus;
  output?: string;
  handoffSessionId?: string;
  /** False for a failure a retry cannot fix, such as a turn someone stopped. */
  retryable?: false;
  /** The step's chat continues on another machine, so the step was held, not done. */
  heldForMovedChat?: true;
};

class NonRetryableActionError extends Error {}

export type AutomationSessionSignal = {
  kind: "limit_reached" | "failed";
  sessionId: string;
  provider?: string | null;
  modelId?: string | null;
  laneId?: string | null;
  /** Only meaningful for `limit_reached`; ignored otherwise. */
  resetAt?: string | null;
  /** Short human-readable reason, e.g. the provider error text. */
  summary?: string | null;
};

export type AutomationSessionSettled = { sessionId: string; laneId: string; provider?: string | null };

export type LaneMergedNotification = {
  laneId: string;
  laneName: string;
  branch: string;
  prNumber: number;
  prUrl: string;
  prTitle?: string | null;
  targetBranch?: string | null;
  repo?: string | null;
  author?: string | null;
};

export function summarizeTrigger(trigger: TriggerContext): string {
  if (trigger.summary?.trim()) return trigger.summary.trim();
  const lane = trigger.laneName?.trim() || trigger.branch?.trim() || trigger.laneId?.trim() || "lane";
  if (trigger.triggerType === "github.pr_checks_failed") {
    return `PR #${trigger.pr?.number ?? "?"} checks failed: ${trigger.pr?.title ?? lane}`;
  }
  if (trigger.triggerType === "lane.merged") {
    const prNumber = trigger.pr?.number;
    return `Lane merged: ${lane}${typeof prNumber === "number" ? ` (PR #${prNumber})` : ""}`;
  }
  if (trigger.triggerType === "session.limit_reached") {
    const model = trigger.session?.modelId ?? trigger.session?.provider ?? "session";
    return `Usage limit reached: ${model}`;
  }
  if (trigger.triggerType === "session.failed") {
    const model = trigger.session?.modelId ?? trigger.session?.provider ?? "session";
    return `Session failed: ${model}`;
  }
  if (trigger.triggerType === "session.ended_without_pr") return `Session ended without a PR: ${lane}`;
  if (trigger.triggerType === "session.settled") return `Session settled: ${lane}`;
  if (trigger.triggerType === "lane.created") return `Lane created: ${trigger.laneName ?? trigger.laneId ?? "lane"}`;
  if (trigger.triggerType === "lane.archived") return `Lane archived: ${trigger.laneName ?? trigger.laneId ?? "lane"}`;
  return trigger.triggerType;
}

type WatchedFileRoot = {
  key: string;
  laneId?: string;
  laneName?: string;
  rootPath: string;
  branchRef?: string;
};

/** Read on use: the app-wide default can move with model-manifest.json. */
export const defaultAutomationChatModelId = (): string =>
  getAppDefaultModelDescriptor()?.id
  ?? getDefaultModelDescriptor("opencode")?.id
  ?? "anthropic/claude-sonnet-5";

type AutomationRunRow = {
  id: string;
  automation_id: string;
  chat_session_id: string | null;
  worker_run_id: string | null;
  worker_agent_id: string | null;
  queue_item_id: string | null;
  ingress_event_id: string | null;
  trigger_type: string;
  started_at: string;
  ended_at: string | null;
  status: string;
  execution_kind: string | null;
  queue_status: string | null;
  executor_mode: string | null;
  actions_completed: number;
  actions_total: number;
  error_message: string | null;
  verification_required: number | null;
  spend_usd: number | null;
  trigger_metadata: string | null;
  summary: string | null;
  confidence_json: string | null;
  billing_code: string | null;
};

type AutomationActionRow = {
  id: string;
  run_id: string;
  action_index: number;
  action_type: string;
  started_at: string;
  ended_at: string | null;
  status: string;
  error_message: string | null;
  output: string | null;
};

type AutomationQueueItemRow = {
  id: string;
  automation_id: string;
  run_id: string | null;
  position: number | null;
  title: string;
  mode: string;
  queue_status: string;
  trigger_type: string;
  summary: string | null;
  severity_summary: string | null;
  confidence_json: string | null;
  file_count: number | null;
  spend_usd: number | null;
  verification_required: number | null;
  suggested_actions_json: string | null;
  created_at: string;
  updated_at: string;
};

type AutomationIngressEventRow = {
  id: string;
  source: string;
  event_key: string;
  automation_ids_json: string | null;
  trigger_type: string;
  event_name: string | null;
  status: string;
  summary: string | null;
  error_message: string | null;
  cursor: string | null;
  received_at: string;
  /** Who started its runs; null while none has. See `claimIngressRunStart`. */
  run_claim: string | null;
};

/** The ingress claim every row written before claims existed is given: it already ran or never will. */
const LEGACY_INGRESS_RUN_CLAIM = "legacy";

// Retention/count bounds live in `state/dbMaintenanceApi` so the ingress writer,
// the kvDb maintenance hooks, and the storage ledger enforce identical policy.
const INGRESS_PAYLOAD_RECLAIM_CHUNK_ROWS = 2_000;
const PR_SNAPSHOT_RETENTION_MS = PR_SNAPSHOT_RETENTION_DAYS * 24 * 60 * 60 * 1_000;

type AutomationPendingPublishRow = {
  id: string;
  run_id: string;
  automation_id: string;
  queue_item_id: string | null;
  summary: string;
  tool_palette_json: string;
  continuation_kind: string;
  created_at: string;
  resolved_at: string | null;
};

type AutomationScheduledCleanupRow = {
  id: string;
  rule_id: string;
  run_id: string;
  lane_id: string;
  due_at: string;
  options_json: string;
  status: string;
  created_at: string;
  executed_at: string | null;
  error: string | null;
};

type ProjectConfigService = ReturnType<typeof createProjectConfigService>;

const AUTOMATION_TOOL_BASELINE = buildClaudeReadOnlyWorkerAllowedTools();
const PUBLISH_CAPABLE_TOOL_FAMILIES = new Set<AutomationToolFamily>(["github", "linear", "browser"]);
const TOOL_FAMILY_ALLOWED_TOOLS: Record<AutomationToolFamily, string[]> = {
  repo: ["Read", "Glob", "Grep", "LS"],
  git: ["Bash", "bash"],
  tests: ["Bash", "bash"],
  github: ["Bash", "bash", "gh", ...ADE_CLI_COMMAND_NAMES],
  linear: [...ADE_CLI_COMMAND_NAMES, "linear"],
  browser: [
    "agent-browser",
    "get_environment_info",
    "launch_app",
    "interact_gui",
    "screenshot_environment",
    "record_environment",
    "browser_navigate",
    "browser_snapshot",
    "browser_click",
    "browser_fill_form",
    "browser_type",
    "browser_take_screenshot",
  ],
};

/**
 * An automation's agent turn gets the limits its rule asked for and nothing
 * else: with neither set it runs until it finishes or someone stops it, the
 * same as a chat started by hand.
 */
/** ADE actions that start an agent CLI's turn: an automation step running one waits for it to end. */
const CLI_TURN_ADE_ACTIONS: ReadonlySet<string> = new Set(["chat.launchCli", "pty.create", "pty.sendToSession"]);

/** The terminal session an action started or prompted, from its result or its arguments. */
function cliSessionIdOfActionResult(result: unknown, args: unknown): string | null {
  const fromRecord = (value: unknown): string | null => {
    if (!value || typeof value !== "object" || Array.isArray(value)) return null;
    const sessionId = (value as Record<string, unknown>).sessionId;
    return typeof sessionId === "string" && sessionId.trim() ? sessionId.trim() : null;
  };
  return fromRecord(result) ?? fromRecord(args);
}

function agentTurnLimits(limits: AutomationAgentLimits | null | undefined): { timeoutMs: number | null; idleTimeoutMs: number | null } {
  const { stopAfterMin, stopWhenIdleMin } = normalizeAutomationAgentLimits(limits);
  return {
    timeoutMs: stopAfterMin != null ? Math.floor(stopAfterMin * 60_000) : null,
    idleTimeoutMs: stopWhenIdleMin != null ? Math.floor(stopWhenIdleMin * 60_000) : null,
  };
}

/**
 * A turn that was stopped or failed did not do the job, whatever text it left.
 * A stop is deliberate, so it must not be retried into a fresh agent; a
 * provider failure may be. Returns null when the turn finished normally.
 */
function unfinishedAgentTurn(
  result: { status?: string; errorMessage?: string | null },
): { output: string; retryable?: false } | null {
  if (result.status === "interrupted") {
    return { output: result.errorMessage?.trim() || "The agent turn was stopped before it finished.", retryable: false };
  }
  if (result.status === "failed") {
    return { output: result.errorMessage?.trim() || "The agent turn failed." };
  }
  return null;
}

function safeJsonParseRecord(raw: string | null): Record<string, unknown> | null {
  const parsed = safeJsonParse(raw, null);
  return isRecord(parsed) ? parsed : null;
}

function safeJsonParseArray<T>(raw: string | null): T[] {
  const parsed = safeJsonParse(raw, []);
  return Array.isArray(parsed) ? (parsed as T[]) : [];
}

function clampText(raw: string, max: number): string {
  if (raw.length <= max) return raw;
  return `${raw.slice(0, max)}\n...(truncated)...\n`;
}

function dedupeStrings(values: Array<string | null | undefined>): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const value of values) {
    const trimmed = typeof value === "string" ? value.trim() : "";
    if (!trimmed.length || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
}


export function normalizeTriggerType(type: AutomationTriggerType): AutomationTriggerType {
  if (type === "commit") return "git.commit";
  // Legacy `git.pr_*` names now alias to the canonical `github.pr_*` names so
  // pre-existing rules continue to match new runtime events without a
  // config-file migration.
  if (type === "git.pr_opened") return "github.pr_opened";
  if (type === "git.pr_updated") return "github.pr_updated";
  if (type === "git.pr_merged") return "github.pr_merged";
  if (type === "git.pr_closed") return "github.pr_closed";
  return type;
}

function triggerTypesMatch(ruleType: AutomationTriggerType, runtimeType: AutomationTriggerType): boolean {
  return normalizeTriggerType(ruleType) === normalizeTriggerType(runtimeType);
}

/**
 * Walk a dotted path (e.g. `trigger.issue.number` or `issue.number`) against a
 * TriggerContext and return the raw value, or undefined if any segment is
 * missing. Pure — safe to use outside the service closure (and in tests).
 */
export function readTriggerPath(trigger: TriggerContext, pathExpr: string): unknown {
  const raw = pathExpr.trim();
  if (!raw) return undefined;
  const segments = (raw.startsWith("trigger.") ? raw.slice("trigger.".length) : raw).split(".").filter(Boolean);
  // `trigger.lane.*` is what the variable menu offers, but the context carries
  // the run's lane flat (`laneId`, `laneName`); read it through that shape.
  if (segments[0] === "lane" && !("lane" in trigger)) {
    const lane: Record<string, unknown> = { id: trigger.laneId, name: trigger.laneName };
    return segments.length === 1 ? lane : lane[segments[1] ?? ""];
  }
  let cursor: unknown = trigger.webhook && WEBHOOK_REQUEST_FIELDS.has(segments[0] ?? "")
    ? trigger.webhook
    : trigger as unknown;
  for (const segment of segments) {
    if (cursor == null || typeof cursor !== "object") return undefined;
    cursor = (cursor as Record<string, unknown>)[segment];
  }
  return cursor;
}

/**
 * Prepended to every webhook-started prompt. Anyone who has the URL can write
 * the values that fill `{{trigger.body.*}}`, so the agent is told plainly which
 * part of its task came from outside.
 */
export const WEBHOOK_UNTRUSTED_NOTICE = AUTOMATION_WEBHOOK_UNTRUSTED_NOTICE;

/** ADE Cloud's side of cloud-homed rules, as `setCloudHome` takes it (the brain's registrar). */
export type AutomationCloudHomeSource = {
  stateFor: (ruleId: string) => AutomationCloudHomeState | null;
  runNow: (rule: AutomationRule) => Promise<AutomationRun>;
};

export function isWebhookTrigger(trigger: TriggerContext): boolean {
  return trigger.triggerType === "webhook" && Boolean(trigger.webhook);
}

/** `{{run.*}}` values. `laneId` falls back to the trigger's lane, which every lane mode writes. */
export type AutomationRunTemplateContext = {
  id: string;
  /** The rule's id, for `ade://automation-run/{{run.automationId}}/{{run.id}}`. */
  automationId?: string;
  laneId?: string;
  laneName?: string;
  chatSessionId?: string;
  /**
   * The run's lane is on another computer (ADE Cloud), so the trigger's lane
   * is not the run's and `run.laneId` must not fall back to it.
   */
  laneElsewhere?: boolean;
};

const PLACEHOLDER_PATH = String.raw`(?:trigger|run)\.[^}\s]+`;
const WHOLE_PLACEHOLDER = new RegExp(String.raw`^\{\{\s*(${PLACEHOLDER_PATH})\s*\}\}$`);
const ANY_PLACEHOLDER = new RegExp(String.raw`\{\{\s*(${PLACEHOLDER_PATH})\s*\}\}`, "g");

/**
 * One `trigger.*` or `run.*` value. `run.laneId` / `run.laneName` fall back to
 * the trigger's lane, unless the run made its own lane on another computer.
 */
function readTemplateValue(trigger: TriggerContext, expr: string): unknown {
  if (expr.startsWith("run.")) {
    const key = expr.slice("run.".length);
    const run = trigger.run;
    if (key === "laneId") return run?.laneId ?? (run?.laneElsewhere ? undefined : trigger.laneId);
    if (key === "laneName") return run?.laneName ?? (run?.laneElsewhere ? undefined : trigger.laneName);
    if (key === "laneElsewhere") return undefined;
    return run ? (run as Record<string, unknown>)[key] : undefined;
  }
  return readTriggerPath(trigger, expr);
}

/**
 * Recursively substitute `{{trigger.*}}` and `{{run.*}}` placeholders inside a JSON-ish args
 * tree with values read from the trigger context. Strings that are wholly a
 * single placeholder (`"{{trigger.issue.number}}"`) are replaced with the raw
 * value (preserves number/boolean types); strings with embedded placeholders
 * are templated. Pure — safe to use outside the service closure.
 */
export function resolvePlaceholders(node: unknown, trigger: TriggerContext): unknown {
  if (node == null) return node;
  if (Array.isArray(node)) return node.map((entry) => resolvePlaceholders(entry, trigger));
  if (typeof node === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(node as Record<string, unknown>)) {
      out[key] = resolvePlaceholders(value, trigger);
    }
    return out;
  }
  if (typeof node === "string" && /\{\{\s*(?:date|time)\s*\}\}/.test(node)) {
    // `{{date}}` and `{{time}}` are offered for every trigger; they read the
    // scheduled time when there is one, else now, like lane names do.
    const scheduledAt = trigger.scheduledAt ? new Date(trigger.scheduledAt) : null;
    const clock = formatLaneTemplateClock(
      scheduledAt && Number.isFinite(scheduledAt.getTime()) ? scheduledAt : new Date(),
    );
    return resolvePlaceholders(
      node
        .replace(/\{\{\s*date\s*\}\}/g, clock.date)
        .replace(/\{\{\s*time\s*\}\}/g, clock.time),
      trigger,
    );
  }
  if (typeof node === "string") {
    const wholeMatch = WHOLE_PLACEHOLDER.exec(node);
    if (wholeMatch) {
      const value = readTemplateValue(trigger, wholeMatch[1]!);
      return value === undefined ? node : value;
    }
    return node.replace(ANY_PLACEHOLDER, (_, expr) => {
      const value = readTemplateValue(trigger, String(expr));
      if (value == null) return "";
      if (typeof value === "string") return value;
      try { return JSON.stringify(value); } catch { return String(value); }
    });
  }
  return node;
}


function listMatches(expected: string[] | undefined, actual: string[] | undefined): boolean {
  if (!expected?.length) return true;
  const actualSet = normalizeSet(actual);
  return expected.some((entry) => actualSet.has(entry.trim().toLowerCase()));
}

/**
 * Strip the fields an automation's `ade-action` config is not a trusted author
 * of, before the resolved args reach an in-process domain service.
 *
 * The RPC server scopes the same fields for a session-bound agent
 * (`scopeMacDesktopAdeActionArgs` in `apps/ade-cli/src/adeRpcServer.ts`); an
 * automation step never goes through that path — it calls the domain service
 * directly in this process — so the identity fields have to be dropped here too
 * or a rule is a second, unscoped writer of them.
 *
 * `chat`: `spawnDispatch` and its siblings decide whether an agent completion
 * wakes another agent, and the host derives that provenance from observed
 * identity, not from config.
 *
 * `mac_desktop`: a human takeover holds the input lease under a `controllerId`
 * the viewing client minted, and `getStatus().lease.holderId` prints that id to
 * anyone who can read the lane's status. `inputHolderId` in the service prefers
 * `controllerId` over the chat id, so a rule carrying a copied controller/holder
 * id would post real `CGEvent` input while wearing the human's takeover.
 *
 * `chatSessionId` is not dropped but *replaced*: the RPC path pins it to the
 * caller's own session, and an unattended automation has no chat identity to
 * pin, so any value it carries is borrowed. Emptying it is not free either —
 * `inputHolderId` falls back to one shared `anonymous-agent`, which collapses
 * every rule on the host into a single lease holder that can steal and renew
 * each other's input. A synthetic `automation:<ruleId>` is the honest answer:
 * stable across a rule's runs (so its own retry keeps its lease), distinct
 * between rules, and obviously not a chat to anyone reading a status payload.
 */
/** How an automation asks ADE Cloud: an agent with no chat, nobody watching (`CloudApproval`). */
const AUTOMATION_CLOUD_APPROVAL = Object.freeze({ by: "agent", chatSessionId: null, automation: true });
/** How often a run reads its ADE Cloud launch while it starts. */
const CLOUD_RUN_POLL_MS = 5_000;
/** A new computer, the 10 minutes a join may wait for the person, and a large clone. */
const CLOUD_RUN_WAIT_MS = 30 * 60_000;
const CLOUD_RUN_LANE_NAME_MAX = 120;

export function scopeAutomationAdeActionArgs(
  domain: string,
  resolvedArgs: unknown,
  ruleId: string,
  action?: string,
): void {
  const candidates = Array.isArray(resolvedArgs) ? resolvedArgs : [resolvedArgs];
  if (domain === "chat") {
    for (const candidate of candidates) {
      // An unattended rule is never the person and has no chat of its own: a
      // move it starts is an agent's move of an unrelated chat, so it waits
      // for the person's approval (a batch needs a requesting chat and is
      // refused), and runs at the chat's own permission level. Every relation
      // and identity stamp it carries is borrowed, so none survives.
      if ((action === "startCrossMachineHandoff" || action === "startCrossMachineBatchMove") && isRecord(candidate)) {
        for (const field of CROSS_MACHINE_CALLER_FIELDS) delete candidate[field];
        candidate.requestedBy = "agent";
      }
      // A send wait's prompt provenance is the host's to derive; an
      // unattended rule has no agent identity, so it gets none.
      if (isRecord(candidate)) delete candidate.sendMetadata;
      if (isRecord(candidate) && isRecord(candidate.metadata)) {
        stripHostAuthoredMessageProvenance(candidate.metadata);
      }
    }
  } else if (domain === "cloud" || domain === "cloud_phone") {
    // ADE Cloud asks who decides. A rule is never the person, whatever its
    // args say: it is an unattended agent, held to the agent limits (sizes,
    // new computers a day, whether agents may spend credits),
    // and never deletes a computer it didn't make.
    for (const candidate of candidates) {
      if (isRecord(candidate)) candidate.approval = AUTOMATION_CLOUD_APPROVAL;
    }
  } else if (domain === "settings" || (domain === "lane" && action === "deleteTemplate")) {
    // A rule is never the person, so a setting that asks first is refused.
    for (const candidate of candidates) {
      if (isRecord(candidate)) candidate.approval = { by: "agent", chatSessionId: null };
    }
  } else if (domain === "mac_desktop") {
    // No fallback id: two rules sharing one synthetic holder share one lease,
    // so a blank rule id is a bug to surface, not a value to invent.
    const trimmedRuleId = ruleId.trim();
    if (!trimmedRuleId) {
      throw new Error("scopeAutomationAdeActionArgs requires a rule id to scope mac_desktop args.");
    }
    const syntheticSessionId = `${AUTOMATION_CHAT_SESSION_PREFIX}${trimmedRuleId}`;
    for (const candidate of candidates) {
      if (!isRecord(candidate)) continue;
      delete candidate.controllerId;
      delete candidate.holderId;
      candidate.chatSessionId = syntheticSessionId;
    }
  }
}

/**
 * Decide whether an incoming trigger event (context + lane metadata) matches a
 * rule's filter. Pure — no closure state, safe to use outside the service.
 * Semantics:
 *   - `labels[]` is a subset check (rule.labels ⊆ event.labels).
 *   - `titleRegex` / `bodyRegex` are case-insensitive; invalid patterns drop the match.
 *   - `authors[]` prefers `trigger.issue.author` / `trigger.pr.author` over `trigger.author`.
 */
export function triggerMatches(
  ruleTrigger: AutomationTrigger,
  trigger: TriggerContext,
  laneBranch: string | undefined,
  laneName: string | undefined,
): boolean {
  if (!triggerTypesMatch(ruleTrigger.type, trigger.triggerType)) return false;

  const canonicalType = normalizeTriggerType(ruleTrigger.type);
  const isPrCanonical =
    canonicalType === "github.pr_opened"
    || canonicalType === "github.pr_updated"
    || canonicalType === "github.pr_closed"
    || canonicalType === "github.pr_commented"
    || canonicalType === "github.pr_review_submitted"
    || canonicalType === "github.pr_checks_failed";
  if (canonicalType === "github.pr_merged") {
    const expectedTarget = (ruleTrigger.targetBranch ?? ruleTrigger.branch ?? "").trim();
    if (expectedTarget && !matchesGlob(expectedTarget, trigger.targetBranch)) return false;
  } else if (ruleTrigger.branch?.trim()) {
    const branchToMatch = isPrCanonical ? trigger.branch : laneBranch;
    if (!matchesGlob(ruleTrigger.branch, branchToMatch)) return false;
  }
  if (ruleTrigger.event?.trim() && ruleTrigger.event.trim() !== (trigger.eventName ?? "").trim()) return false;
  // A rule can hold several webhook triggers; each answers only its own URL.
  if (ruleTrigger.webhook?.hookId && ruleTrigger.webhook.hookId !== trigger.webhook?.hookId) return false;

  // GitHub names bot accounts `<name>[bot]`; a rule that says `dependabot`
  // means the same account, so the suffix and a leading `@` are ignored.
  const normalizeAuthor = (login: string) => login.trim().toLowerCase().replace(/^@/, "").replace(/\[bot\]$/, "");
  const triggerAuthor = normalizeAuthor(trigger.issue?.author ?? trigger.pr?.author ?? trigger.author ?? "");
  const expectedAuthors = [
    ...(ruleTrigger.authors ?? []),
    ...(ruleTrigger.author ? [ruleTrigger.author] : []),
  ]
    .map(normalizeAuthor)
    .filter(Boolean);
  if (expectedAuthors.length) {
    if (!triggerAuthor || !expectedAuthors.includes(triggerAuthor)) return false;
  }

  // For `linear.issue_labeled` the dispatch carries only the *added* label names
  // in `trigger.labels`, so the label filter matches the rule's configured label
  // against what was just added (one-shot on add), not the issue's full label set.
  const eventLabels = canonicalType === "linear.issue_labeled"
    ? normalizeSet(trigger.labels ?? [])
    : normalizeSet(trigger.issue?.labels ?? trigger.pr?.labels ?? trigger.labels ?? []);
  if (ruleTrigger.labels?.length) {
    const expected = ruleTrigger.labels.map((l) => l.trim().toLowerCase()).filter(Boolean);
    if (!expected.every((l) => eventLabels.has(l))) return false;
  } else if (canonicalType === "linear.issue_labeled" && eventLabels.size === 0) {
    // A labeled rule with no configured label still requires at least one added
    // label to have triggered the event.
    return false;
  }

  if (ruleTrigger.paths?.length) {
    const paths = trigger.paths ?? [];
    if (!paths.some((entry) => ruleTrigger.paths?.some((expected) => matchesGlob(expected, entry)))) return false;
  }
  if (ruleTrigger.keywords?.length) {
    const haystack = `${trigger.summary ?? ""} ${(trigger.keywords ?? []).join(" ")}`.toLowerCase();
    if (!ruleTrigger.keywords.some((entry) => haystack.includes(entry.trim().toLowerCase()))) return false;
  }

  const titleHaystack = trigger.issue?.title ?? trigger.pr?.title ?? "";
  const bodyHaystack = trigger.issue?.body ?? trigger.pr?.body ?? "";
  if (ruleTrigger.titleRegex?.trim()) {
    try {
      if (!new RegExp(ruleTrigger.titleRegex, "i").test(titleHaystack)) return false;
    } catch {
      return false;
    }
  }
  if (ruleTrigger.bodyRegex?.trim()) {
    try {
      if (!new RegExp(ruleTrigger.bodyRegex, "i").test(bodyHaystack)) return false;
    } catch {
      return false;
    }
  }

  if (ruleTrigger.repo?.trim()) {
    const repoCandidate = (trigger.issue?.repo ?? trigger.pr?.repo ?? trigger.repo ?? "").trim();
    if (!matchesGlob(ruleTrigger.repo, repoCandidate)) return false;
  }

  // Session scoping. A rule created from one chat's menu carries that chat's
  // id and must never fire for another chat; `providers` narrows by provider.
  if (ruleTrigger.sessionId?.trim()) {
    const sessionCandidate = (trigger.session?.sessionId ?? trigger.sessionId ?? "").trim();
    if (sessionCandidate !== ruleTrigger.sessionId.trim()) return false;
  }
  if (ruleTrigger.providers?.length) {
    const expected = ruleTrigger.providers.map((entry) => entry.trim().toLowerCase()).filter(Boolean);
    const actual = (trigger.session?.provider ?? "").trim().toLowerCase();
    if (expected.length && (!actual || !expected.includes(actual))) return false;
  }

  if (ruleTrigger.namePattern?.trim() && !matchesGlob(ruleTrigger.namePattern, laneName)) return false;
  if (ruleTrigger.project?.trim() && !matchesGlob(ruleTrigger.project, trigger.linear?.issue?.project ?? trigger.project)) return false;
  if (ruleTrigger.team?.trim() && !matchesGlob(ruleTrigger.team, trigger.linear?.issue?.team ?? trigger.team)) return false;
  if (ruleTrigger.assignee?.trim() && !matchesGlob(ruleTrigger.assignee, trigger.linear?.issue?.assignee ?? trigger.assignee)) return false;
  if (ruleTrigger.stateTransition?.trim() && (trigger.stateTransition ?? "").trim() !== ruleTrigger.stateTransition.trim()) return false;
  if (!listMatches(ruleTrigger.changedFields, trigger.changedFields)) return false;
  if (ruleTrigger.draftState && ruleTrigger.draftState !== "any" && trigger.draftState && ruleTrigger.draftState !== trigger.draftState) {
    return false;
  }
  if (ruleTrigger.activeHours && !isWithinActiveHours(ruleTrigger.activeHours)) return false;
  return true;
}

function parseCronPart(field: string, value: number, min: number, max: number): boolean {
  const trimmed = field.trim();
  if (!trimmed.length) return false;
  const segments = trimmed.split(",");
  return segments.some((segment) => {
    const part = segment.trim();
    if (!part) return false;
    const [baseRaw, stepRaw] = part.split("/");
    const step = stepRaw ? Number(stepRaw) : 1;
    if (!Number.isFinite(step) || step <= 0) return false;
    const base = baseRaw.trim();
    if (base === "*") {
      return (value - min) % step === 0;
    }
    const rangeMatch = /^(\d+)-(\d+)$/.exec(base);
    if (rangeMatch) {
      const start = Number(rangeMatch[1]);
      const end = Number(rangeMatch[2]);
      if (!Number.isFinite(start) || !Number.isFinite(end) || value < start || value > end) return false;
      return (value - start) % step === 0;
    }
    const exact = Number(base);
    if (!Number.isFinite(exact)) return false;
    if (max === 7 && exact === 7) {
      return value === 0;
    }
    return value === exact;
  });
}

function computeNextScheduleAt(cronExpr: string, from = new Date()): string | null {
  const expr = cronExpr.trim();
  if (!expr || !loadNodeCron().validate(expr)) return null;
  const fields = expr.split(/\s+/);
  if (fields.length !== 5) return null;
  const [minute, hour, dayOfMonth, month, dayOfWeek] = fields;
  const cursor = new Date(from.getTime());
  cursor.setSeconds(0, 0);
  cursor.setMinutes(cursor.getMinutes() + 1);
  for (let i = 0; i < 60 * 24 * 366; i += 1) {
    const matches =
      parseCronPart(minute, cursor.getMinutes(), 0, 59) &&
      parseCronPart(hour, cursor.getHours(), 0, 23) &&
      parseCronPart(dayOfMonth, cursor.getDate(), 1, 31) &&
      parseCronPart(month, cursor.getMonth() + 1, 1, 12) &&
      parseCronPart(dayOfWeek, cursor.getDay(), 0, 7);
    if (matches) return cursor.toISOString();
    cursor.setMinutes(cursor.getMinutes() + 1);
  }
  return null;
}

function normalizeRunStatus(value: string, fallback: AutomationRunStatus): AutomationRunStatus {
  if (
    value === "queued" ||
    value === "running" ||
    value === "succeeded" ||
    value === "failed" ||
    value === "cancelled" ||
    value === "paused"
  ) return value;
  // Legacy `needs_review` rows fold into `succeeded` now that the review
  // gate has been removed from the UI/runtime.
  if (value === "needs_review") return "succeeded";
  return fallback;
}

function normalizeActionStatus(value: string, fallback: AutomationActionStatus): AutomationActionStatus {
  if (value === "running" || value === "succeeded" || value === "failed" || value === "skipped" || value === "cancelled") return value;
  return fallback;
}

function normalizeQueueStatus(value: string | null | undefined, fallback: AutomationRunQueueStatus): AutomationRunQueueStatus {
  switch (value) {
    case "pending-review":
    case "actionable-findings":
    case "verification-required":
    case "completed-clean":
    case "ignored":
    case "archived":
      return value;
    default:
      return fallback;
  }
}

function normalizeConfidence(value: unknown): AutomationConfidenceScore | null {
  if (!isRecord(value)) return null;
  const rawValue = Number(value.value ?? Number.NaN);
  const label = typeof value.label === "string" ? value.label : null;
  const reason = typeof value.reason === "string" ? value.reason : "";
  if (!Number.isFinite(rawValue) || rawValue < 0 || rawValue > 1) return null;
  if (label !== "low" && label !== "medium" && label !== "high") return null;
  return { value: rawValue, label, reason };
}

function labelForConfidence(value: number): "low" | "medium" | "high" {
  if (value >= 0.78) return "high";
  if (value >= 0.52) return "medium";
  return "low";
}

function computeConfidence(rule: AutomationRule): AutomationConfidenceScore {
  const baseByProfile: Record<AutomationRule["reviewProfile"], number> = {
    quick: 0.58,
    incremental: 0.64,
    full: 0.73,
    security: 0.79,
    "release-risk": 0.75,
    "cross-repo-contract": 0.68,
  };
  const contextBoost = Math.min(0.12, rule.contextSources.length * 0.015);
  const thresholdPenalty = typeof rule.guardrails.confidenceThreshold === "number"
    ? Math.max(0, rule.guardrails.confidenceThreshold - 0.65) * 0.25
    : 0;
  const value = Math.max(0.2, Math.min(0.95, baseByProfile[rule.reviewProfile] + contextBoost - thresholdPenalty));
  return {
    value,
    label: labelForConfidence(value),
    reason: `Based on ${rule.reviewProfile} review profile with ${rule.contextSources.length} context sources.`
  };
}

function normalizedRuleTriggers(rule: AutomationRuleInput): AutomationTrigger[] {
  if (Array.isArray(rule.triggers) && rule.triggers.length > 0) return rule.triggers;
  const legacyTrigger = (rule as AutomationRule & { trigger?: AutomationTrigger }).trigger;
  if (legacyTrigger) return [legacyTrigger];
  if (rule.legacy?.trigger) return [rule.legacy.trigger];
  return [{ type: "manual" }];
}

function canonicalizeTriggerForRuntime(trigger: AutomationTrigger): AutomationTrigger {
  const canonical = normalizeTriggerType(trigger.type);
  return canonical === trigger.type ? trigger : { ...trigger, type: canonical };
}

function deriveIncludeProjectContext(rule: AutomationRuleInput): boolean {
  if (typeof rule.includeProjectContext === "boolean") return rule.includeProjectContext;
  if ((rule.contextSources ?? []).length > 0) return true;
  return false;
}

function normalizeAutomationLaneMode(mode: unknown): AutomationExecution["laneMode"] | undefined {
  if (mode === "provided" || mode === "prompt-at-run") return "require-on-trigger";
  return mode === "create" || mode === "reuse" || mode === "require-on-trigger" || mode === "pr-branch" ? mode : undefined;
}


/**
 * Attempt budget for a one-shot rule that did not configure one. A one-shot
 * rule on a repeating trigger would otherwise retry forever when its work keeps
 * failing.
 */
export const ONE_SHOT_DEFAULT_MAX_RUNS = 3;

/** A positive whole number, or undefined for "unlimited". */
export function normalizeMaxRuns(value: unknown): number | undefined {
  const parsed = typeof value === "number" ? value : Number.parseInt(String(value ?? ""), 10);
  if (!Number.isFinite(parsed) || parsed < 1) return undefined;
  return Math.floor(parsed);
}

/**
 * Coherence check for a `handoff` action's lane target. Returns an error
 * message, or null when the action is well formed. Shared by the draft
 * normalizer (the write path) and the action runner (which also sees
 * hand-edited project configs), so both reject the same shapes with the same
 * words instead of failing deep inside the chat service.
 */
export function validateHandoffLaneTarget(
  action: Pick<AutomationAction, "handoffMode" | "targetLaneMode" | "targetLaneId">,
): string | null {
  const laneMode = action.targetLaneMode ?? "same";
  if (laneMode === "explicit" && !action.targetLaneId?.trim()) {
    return 'handoff with targetLaneMode "explicit" requires targetLaneId.';
  }
  if (laneMode !== "same" && action.handoffMode === "fork") {
    return 'A fork handoff must stay in its source lane, so targetLaneMode must be "same". Use handoffMode "brief" to hand off into another lane.';
  }
  return null;
}

/** A rule with no recorded origin is a rule the user wrote themselves. */
export function normalizeRuleOrigin(origin: unknown): AutomationRuleOrigin {
  return origin === "cto" || origin === "chat-menu" ? origin : "user";
}

/**
 * The scope's `sessionTitle` is stored on the rule, so the label survives the
 * chat being deleted. A scope without a session id is dropped.
 */
export function normalizeRuleScope(scope: unknown): AutomationRuleScope | undefined {
  if (!isRecord(scope)) return undefined;
  const sessionId = typeof scope.sessionId === "string" ? scope.sessionId.trim() : "";
  if (!sessionId) return undefined;
  const sessionTitle = typeof scope.sessionTitle === "string" ? scope.sessionTitle.trim() : "";
  return { sessionId, sessionTitle };
}

/**
 * What the normalizer accepts: a stored rule, which may predate provenance and
 * therefore carry no `origin`. The normalized output always has one.
 */
export type AutomationRuleInput = Omit<AutomationRule, "origin"> & { origin?: AutomationRuleOrigin };

export function normalizeRuntimeRule(rule: AutomationRuleInput): AutomationRule {
  const triggers = normalizedRuleTriggers(rule).map(canonicalizeTriggerForRuntime);
  const legacyActions = Array.isArray(rule.legacy?.actions)
    ? rule.legacy.actions
    : Array.isArray((rule as AutomationRule & { actions?: AutomationAction[] }).actions)
      ? (rule as AutomationRule & { actions?: AutomationAction[] }).actions ?? []
      : [];
  const primary = triggers[0] ?? { type: "manual" as const };
  const includeProjectContext = deriveIncludeProjectContext(rule);
  const rawExecution = rule.execution ?? (legacyActions.length > 0
    ? { kind: "built-in" as const, builtIn: { actions: legacyActions } }
    : { kind: "agent-session" as const, session: {} });
  const laneMode = normalizeAutomationLaneMode(rawExecution.laneMode);
  const cloud = parseAutomationCloudTarget(rawExecution.cloud);
  const sharedLaneFields = {
    ...(cloud ? { cloud } : {}),
    ...(laneMode ? { laneMode } : {}),
    ...(rawExecution.laneNamePreset ? { laneNamePreset: rawExecution.laneNamePreset } : {}),
    ...(rawExecution.laneNamePreset === "custom" && rawExecution.laneNameTemplate
      ? { laneNameTemplate: rawExecution.laneNameTemplate }
      : {}),
  };
  const normalizedExecution: AutomationExecution = rawExecution.kind === "built-in"
    ? {
        kind: "built-in",
        ...sharedLaneFields,
        ...(rawExecution.targetLaneId ? { targetLaneId: rawExecution.targetLaneId } : {}),
        builtIn: {
          actions: rawExecution.builtIn?.actions?.length ? rawExecution.builtIn.actions : legacyActions,
        },
      }
    : {
        kind: "agent-session",
        ...sharedLaneFields,
        ...(rawExecution.targetLaneId ? { targetLaneId: rawExecution.targetLaneId } : {}),
        ...(rawExecution.session ? { session: rawExecution.session } : {}),
      };
  const outputDisposition = rule.outputs?.disposition ?? "comment-only";
  // Provenance is rebuilt rather than spread through, so a malformed stored
  // value (unknown origin, scope with no session id) is dropped instead of
  // surviving into the runtime rule.
  const {
    origin: rawOrigin,
    scope: rawScope,
    originRequest: rawOriginRequest,
    oneShot: rawOneShot,
    maxRuns: rawMaxRuns,
    ...ruleWithoutProvenance
  } = rule;
  const scope = normalizeRuleScope(rawScope);
  const originRequest = rawOriginRequest?.trim();
  return {
    ...ruleWithoutProvenance,
    enabled: rule.enabled !== false,
    // Rules written before provenance existed have no `origin`; they are the
    // user's own rules.
    origin: normalizeRuleOrigin(rawOrigin),
    ...(scope ? { scope } : {}),
    ...(originRequest ? { originRequest } : {}),
    ...(rawOneShot === true ? { oneShot: true } : {}),
    ...(normalizeMaxRuns(rawMaxRuns) ? { maxRuns: normalizeMaxRuns(rawMaxRuns)! } : {}),
    triggers: [primary],
    trigger: primary,
    executor: { mode: "automation-bot" },
    reviewProfile: rule.reviewProfile ?? "quick",
    toolPalette: rule.toolPalette?.length ? rule.toolPalette : ["repo"],
    contextSources: includeProjectContext && rule.contextSources?.length ? rule.contextSources : [],
    guardrails: { ...(rule.guardrails ?? {}) },
    includeProjectContext,
    outputs: {
      disposition: outputDisposition,
      createArtifact: rule.outputs?.createArtifact ?? true,
      ...(rule.outputs?.notificationChannel ? { notificationChannel: rule.outputs.notificationChannel } : {}),
    },
    verification: {
      verifyBeforePublish: Boolean(rule.verification?.verifyBeforePublish),
      mode: rule.verification?.mode ?? "intervention",
    },
    billingCode: rule.billingCode?.trim() || `auto:${rule.id}`,
    execution: normalizedExecution,
    legacy: {
      trigger: primary,
      ...(legacyActions.length ? { actions: legacyActions } : {}),
    },
  };
}

function resolveExecutionKind(rule: AutomationRule): AutomationExecution["kind"] {
  return rule.execution?.kind ?? ((rule.legacy?.actions?.length ?? 0) > 0 ? "built-in" : "agent-session");
}

function summarizeLegacyActions(actions: AutomationAction[]): string {
  if (!actions.length) return "agent session";
  return actions.map((action) => action.type).join(", ");
}

/**
 * Map a lane-name preset to a `{{trigger.*}}` template string. `"custom"`
 * is a sentinel — callers should pass the user's `laneNameTemplate` instead.
 */
export function presetToTemplate(preset: string | undefined | null): string {
  switch (preset) {
    case "issue-title":
      return "{{trigger.issue.title}}";
    case "issue-num-title":
      return "Issue #{{trigger.issue.number}} – {{trigger.issue.title}}";
    case "pr-title-author":
      return "{{trigger.pr.title}} – {{trigger.pr.author}}";
    default:
      return "";
  }
}

function resolveTemplateString(template: string | undefined | null, trigger: TriggerContext): string {
  const resolved = resolvePlaceholders(template ?? "", trigger);
  if (typeof resolved === "string") return resolved.trim();
  if (resolved == null) return "";
  try {
    return JSON.stringify(resolved).trim();
  } catch {
    return String(resolved).trim();
  }
}

function formatLaneTemplateClock(date: Date): { date: string; time: string } {
  const year = String(date.getFullYear()).padStart(4, "0");
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  const hour = String(date.getHours()).padStart(2, "0");
  const minute = String(date.getMinutes()).padStart(2, "0");
  return { date: `${year}-${month}-${day}`, time: `${hour}:${minute}` };
}

export function resolveLaneNameTemplate(
  template: string | undefined | null,
  trigger: TriggerContext,
  ruleName: string,
  now = new Date(),
): string {
  const scheduledAt = trigger.scheduledAt ? new Date(trigger.scheduledAt) : null;
  const clock = scheduledAt && Number.isFinite(scheduledAt.getTime()) ? scheduledAt : now;
  const values = formatLaneTemplateClock(clock);
  const expanded = (template ?? "")
    .replace(/\{\{\s*date\s*\}\}/g, values.date)
    .replace(/\{\{\s*time\s*\}\}/g, values.time)
    .replace(/\{\{\s*rule\.name\s*\}\}/g, () => ruleName);
  return resolveTemplateString(expanded, trigger);
}

function deriveQueueStatus(args: {
  current: AutomationRunQueueStatus;
  runStatus: AutomationRunStatus;
  verificationRequired: boolean;
  mode: AutomationRule["mode"];
  summary: string | null;
}): AutomationRunQueueStatus {
  if (args.current === "ignored" || args.current === "archived") return args.current;
  if (args.verificationRequired) return "verification-required";
  if (args.runStatus === "queued") return "pending-review";
  if (args.runStatus === "running") return "pending-review";
  if (args.runStatus === "failed") return "actionable-findings";
  if (args.mode === "monitor") return "completed-clean";
  const lower = (args.summary ?? "").toLowerCase();
  if (lower.includes("no findings") || lower.includes("clean") || lower.includes("no issues")) {
    return "completed-clean";
  }
  return "actionable-findings";
}

function parseActiveHours(value: NonNullable<AutomationTrigger["activeHours"]>): { startMin: number; endMin: number } {
  const parseClock = (raw: string, fallback: number): number => {
    const match = /^(\d{1,2}):(\d{2})$/.exec(raw.trim());
    if (!match) return fallback;
    const hour = Number(match[1]);
    const minute = Number(match[2]);
    if (!Number.isFinite(hour) || !Number.isFinite(minute)) return fallback;
    return Math.max(0, Math.min(23, hour)) * 60 + Math.max(0, Math.min(59, minute));
  };
  return {
    startMin: parseClock(value.start, 22 * 60),
    endMin: parseClock(value.end, 6 * 60),
  };
}

const zoneClockFormatters = new Map<string, Intl.DateTimeFormat | null>();

/**
 * The formatter for an IANA zone such as "America/Chicago": undefined for
 * "local" or a blank zone, null for one this runtime's ICU does not know.
 */
function zoneClockFormatter(timezone: string | null | undefined): Intl.DateTimeFormat | null | undefined {
  const zone = timezone?.trim() ?? "";
  if (!zone || zone.toLowerCase() === "local") return undefined;
  let formatter = zoneClockFormatters.get(zone);
  if (formatter === undefined) {
    try {
      formatter = new Intl.DateTimeFormat("en-US", { timeZone: zone, hour: "numeric", minute: "numeric", hourCycle: "h23" });
    } catch {
      // Unknown here; `syncFromConfig` warns about it once per zone.
      formatter = null;
    }
    zoneClockFormatters.set(zone, formatter);
  }
  return formatter;
}

/**
 * The minute of the day on the clock of `timezone`. "local", a blank zone, or
 * one this runtime does not know reads the brain machine's own clock, which is
 * all active hours ever did before the zone was honored, so a rule written
 * that way behaves as it always has.
 */
function minuteOfDayInZone(now: Date, timezone: string | null | undefined): number {
  const formatter = zoneClockFormatter(timezone);
  if (formatter) {
    const parts = formatter.formatToParts(now);
    const hour = Number(parts.find((part) => part.type === "hour")?.value);
    const minute = Number(parts.find((part) => part.type === "minute")?.value);
    if (Number.isFinite(hour) && Number.isFinite(minute)) return (hour % 24) * 60 + minute;
  }
  return now.getHours() * 60 + now.getMinutes();
}

function isWithinActiveHours(hours: NonNullable<AutomationTrigger["activeHours"]>, now = new Date()): boolean {
  const { startMin, endMin } = parseActiveHours(hours);
  const currentMin = minuteOfDayInZone(now, hours.timezone);
  if (startMin === endMin) return true;
  if (startMin < endMin) return currentMin >= startMin && currentMin < endMin;
  return currentMin >= startMin || currentMin < endMin;
}

function toIngressEvent(row: AutomationIngressEventRow): AutomationIngressEventRecord {
  return {
    id: row.id,
    source: row.source as AutomationIngressSource,
    eventKey: row.event_key,
    automationIds: safeJsonParseArray<string>(row.automation_ids_json),
    triggerType: row.trigger_type as AutomationTriggerType,
    eventName: row.event_name ?? null,
    status: row.status as AutomationIngressEventRecord["status"],
    summary: row.summary ?? null,
    errorMessage: row.error_message ?? null,
    cursor: row.cursor ?? null,
    receivedAt: row.received_at,
  };
}

function toRun(row: AutomationRunRow): AutomationRun {
  return {
    id: row.id,
    automationId: row.automation_id,
    chatSessionId: row.chat_session_id ?? null,
    triggerType: (row.trigger_type as AutomationTriggerType) ?? "manual",
    startedAt: row.started_at,
    endedAt: row.ended_at ?? null,
    status: normalizeRunStatus(row.status, "failed"),
    executionKind: (row.execution_kind as AutomationExecution["kind"]) ?? "agent-session",
    actionsCompleted: row.actions_completed ?? 0,
    actionsTotal: row.actions_total ?? 0,
    errorMessage: row.error_message ?? null,
    spendUsd: Number(row.spend_usd ?? 0),
    confidence: normalizeConfidence(safeJsonParse(row.confidence_json ?? "null", null)),
    triggerMetadata: safeJsonParseRecord(row.trigger_metadata),
    summary: row.summary ?? null,
    billingCode: row.billing_code ?? null,
    verificationRequired: Boolean(row.verification_required),
  };
}

function toAction(row: AutomationActionRow): AutomationActionResult {
  return {
    id: row.id,
    runId: row.run_id,
    actionIndex: row.action_index,
    actionType: row.action_type as AutomationAction["type"],
    startedAt: row.started_at,
    endedAt: row.ended_at ?? null,
    status: normalizeActionStatus(row.status, "failed"),
    errorMessage: row.error_message ?? null,
    output: row.output ?? null,
  };
}

/**
 * Runs the lane.created / lane.archived automations from the lane's own
 * lifecycle event, so every way a lane is made or archived counts: the
 * desktop, the CLI, the phone, an agent, a Linear launch. Both hosts call it
 * from `laneService`'s `onLifecycleEvent`. A lane with an `origin` (an
 * automation's own, a moved chat's copy) does not run `lane.created` rules.
 */
export function dispatchLaneAutomation(
  automations: Pick<ReturnType<typeof createAutomationService>, "onLaneCreated" | "onLaneArchived"> | null | undefined,
  event: LaneLifecycleEvent,
): void {
  if (!automations || !event.laneId) return;
  if (event.type === "lane-created" && event.lane && !event.origin) {
    automations.onLaneCreated({
      laneId: event.laneId,
      laneName: event.laneName,
      branchRef: event.lane.branchRef,
      folder: event.lane.folder ?? null,
    });
  } else if (event.type === "lane-archived") {
    automations.onLaneArchived({
      laneId: event.laneId,
      laneName: event.laneName,
      branchRef: event.branchRef ?? null,
      folder: event.folder ?? null,
    });
  }
}

export function createAutomationService({
  db,
  logger,
  projectId,
  projectRoot,
  laneService,
  projectConfigService,
  conflictService,
  testService,
  agentChatService,
  budgetCapService,
  adeActionRegistry,
  linearIngressAvailable,
  cursorCloudIngressAvailable,
  githubPollingAvailable,
  prService,
  onEvent,
  secretAvailable,
  onRunOnChanged,
  cronScheduler = lazyCronScheduler,
}: {
  db: AdeDb;
  logger: Logger;
  projectId: string;
  projectRoot: string;
  laneService: ReturnType<typeof createLaneService>;
  projectConfigService: ProjectConfigService;
  conflictService?: ReturnType<typeof createConflictService>;
  testService?: ReturnType<typeof createTestService>;
  agentChatService?: ReturnType<typeof createAgentChatService>;
  budgetCapService?: ReturnType<typeof createBudgetCapService>;
  /**
   * Registry that resolves `ade-action` automation steps to a concrete
   * (domain, action) callable. Wired up from main.ts so that both the RPC
   * server and the automation runtime share the same allowlist and service
   * instances. See `apps/desktop/src/main/services/adeActions/registry.ts`.
   */
  adeActionRegistry?: AutomationAdeActionRegistry | null;
  /** True when Linear event ingress is connected and able to deliver events. */
  linearIngressAvailable?: () => boolean;
  /** True when Cursor Cloud webhook ingress is connected and able to deliver events. */
  cursorCloudIngressAvailable?: () => boolean;
  /** True when direct GitHub polling can resolve a configured repository. */
  githubPollingAvailable?: () => boolean;
  /** Imports a PR's head branch as a lane, for `execution.laneMode: "pr-branch"`. */
  prService?: AutomationPrLaneService | null;
  /** Injectable only for deterministic scheduler tests. */
  cronScheduler?: CronScheduler;
  onEvent?: (payload: AutomationServiceEvent) => void;
  /**
   * Whether a secret a rule names exists on this computer. Secrets never move
   * between computers, so a rule homed here from another one says which it
   * lacks instead of failing at its first delivery.
   */
  secretAvailable?: (ref: { projectSecret?: string; secretRef?: string }) => boolean;
  /** A person moved a rule to another computer; the host records the decision. */
  onRunOnChanged?: () => void;
}) {
  type AutomationIngressStatusPatch = {
    webhookGateway?: Partial<AutomationIngressStatus["webhookGateway"]>;
    githubRelay?: Partial<AutomationIngressStatus["githubRelay"]>;
    localWebhook?: Partial<AutomationIngressStatus["localWebhook"]>;
  };
  let agentChatServiceRef = agentChatService;
  let budgetCapServiceRef = budgetCapService;
  let adeActionRegistryRef: AutomationAdeActionRegistry | null = adeActionRegistry ?? null;
  let linearIngressAvailableRef = linearIngressAvailable ?? (() => false);
  let linearAgentHooksRef: AutomationLinearAgentHooks | null = null;
  let cursorCloudIngressAvailableRef = cursorCloudIngressAvailable ?? (() => false);
  let githubPollingAvailableRef = githubPollingAvailable ?? (() => hasConfiguredGitHubOrigin(projectRoot));
  const prServiceRef: AutomationPrLaneService | null = prService ?? null;
  const readWebhookGatewayPublicUrl = (): string | null => {
    try {
      return normalizePublicWebhookUrl(projectConfigService.get().effective.ui?.webhookGatewayPublicUrl ?? null)
        ?? buildWebhookGatewayPublicUrl();
    } catch {
      return buildWebhookGatewayPublicUrl();
    }
  };
  let ingressStatusRef: AutomationIngressStatus = {
    webhookGateway: defaultWebhookGatewayStatus(null, readWebhookGatewayPublicUrl()),
    githubRelay: {
      configured: false,
      healthy: false,
      status: "disabled",
      apiBaseUrl: null,
      remoteProjectId: null,
      lastCursor: null,
      lastPolledAt: null,
      lastDeliveryAt: null,
      lastError: null,
    },
    localWebhook: {
      configured: false,
      healthy: false,
      listening: false,
      status: "disabled",
      url: null,
      githubUrl: null,
      port: null,
      lastDeliveryAt: null,
      lastError: null,
    },
  };
  /**
   * True when the lane still has a live open/draft PR in the local projection.
   * Read-only and best-effort: an unreadable projection is treated as "has a
   * PR" so a lookup failure can never fire `session.ended_without_pr` wrongly.
   */
  const laneHasOpenPullRequest = (laneId: string): boolean => {
    const id = laneId?.trim();
    if (!id) return false;
    try {
      const detachable = columnExists("pull_requests", "detached_at");
      const row = db.get<{ count: number }>(
        `
          select count(1) as count
            from pull_requests
           where lane_id = ?
             and project_id = ?
             and state in ('open', 'draft')
             ${detachable ? "and detached_at is null" : ""}
        `,
        [id, projectId],
      );
      return (row?.count ?? 0) > 0;
    } catch (error) {
      logger.warn("automations.lane_pr_lookup_failed", {
        laneId: id,
        error: error instanceof Error ? error.message : String(error),
      });
      return true;
    }
  };

  const resolveLaneBranch = (laneId: string): string | undefined => {
    try { return laneService.getLaneBaseAndBranch(laneId).branchRef; }
    catch { return undefined; }
  };

  const runQueuesByAutomationId = new Map<string, Promise<AutomationRun | null>>();
  const scheduleTasks = new Map<string, CronTask>();
  /** Stops every cron task and forgets it. */
  const stopScheduleTasks = (): void => {
    for (const task of scheduleTasks.values()) {
      try {
        task.stop();
      } catch {
        // ignore
      }
    }
    scheduleTasks.clear();
  };
  const fileWatchers = new Map<string, TreeWatcher>();
  const fileChangeDebounceTimers = new Map<string, ReturnType<typeof setTimeout>>();
  let scheduledCleanupTimer: NodeJS.Timeout | null = null;
  let scheduledCleanupSweepRunning = false;
  const fileChangeDebounceBatches = new Map<string, {
    root: WatchedFileRoot;
    paths: Set<string>;
    keywords: Set<string>;
    reasons: Set<string>;
  }>();

  const emit = (payload: AutomationServiceEvent) => {
    try {
      onEvent?.(payload);
    } catch {
      // ignore
    }
  };

  const columnExists = (table: string, column: string): boolean => {
    const rows = db.all<{ name: string }>(`pragma table_info(${table})`);
    return rows.some((row) => row.name === column);
  };

  const safeAlter = (sql: string) => {
    try {
      db.run(sql);
    } catch {
      // ignore duplicate column errors
    }
  };

  const tableExists = (tableName: string): boolean => Boolean(db.get(
    "select 1 as present from sqlite_master where type = 'table' and name = ? limit 1",
    [tableName],
  ));

  // Gates the insert-path sweep so a relay burst pays for one prune, not one per event.
  const ingressPruneGate = createRetentionPruneGate();

  const pruneExpiredIngressEventsForProject = (targetProjectId: string, referenceTime = new Date()): void => {
    const cutoff = new Date(referenceTime.getTime() - INGRESS_EVENT_RETENTION_MS).toISOString();
    db.run(
      "delete from automation_ingress_events where project_id = ? and received_at < ?",
      [targetProjectId, cutoff],
    );
  };

  const pruneIngressEventOverflowForProject = (targetProjectId: string): void => {
    // Active cap + hard cap DELETEs live in `state/dbMaintenanceApi` so this
    // writer and the storage-doctor maintenance mirror can't drift. AdeDb.run
    // reports no change count, so the executor returns 0 and we ignore the total.
    pruneIngressEventRowsForProject((sql, params) => {
      db.run(sql, params);
      return 0;
    }, targetProjectId);
  };

  const pruneIngressEventsForProject = (targetProjectId: string, referenceTime = new Date()): void => {
    pruneExpiredIngressEventsForProject(targetProjectId, referenceTime);
    pruneIngressEventOverflowForProject(targetProjectId);
  };

  const reclaimLegacyIngressPayloads = (): void => {
    const hasPayloads = db.get<{ present: number }>(
      "select 1 as present from automation_ingress_events where raw_payload_json is not null limit 1",
    );
    const payloadStats = hasPayloads
      ? db.get<{ rows_cleared: number; bytes_cleared: number | null }>(
          `select count(*) as rows_cleared, coalesce(sum(length(raw_payload_json)), 0) as bytes_cleared
             from automation_ingress_events
            where raw_payload_json is not null`,
        )
      : null;

    while (hasPayloads && db.get("select 1 as present from automation_ingress_events where raw_payload_json is not null limit 1")) {
      db.run("begin immediate");
      try {
        db.run(
          `update automation_ingress_events
              set raw_payload_json = null
            where rowid in (
              select rowid
              from automation_ingress_events
              where raw_payload_json is not null
              order by rowid
              limit ${INGRESS_PAYLOAD_RECLAIM_CHUNK_ROWS}
            )`,
        );
        db.run("commit");
      } catch (error) {
        try {
          db.run("rollback");
        } catch {
          // Preserve the original reclaim failure.
        }
        throw error;
      }
    }

    const referenceTime = new Date();
    for (const row of db.all<{ project_id: string }>(
      "select distinct project_id from automation_ingress_events",
    )) {
      pruneIngressEventsForProject(row.project_id, referenceTime);
    }

    if (tableExists("pull_request_snapshots")) {
      db.run(
        "delete from pull_request_snapshots where updated_at < ?",
        [new Date(referenceTime.getTime() - PR_SNAPSHOT_RETENTION_MS).toISOString()],
      );
    }

    if (hasPayloads) {
      logger.info("automations.ingress_payload_reclaim", {
        rowsCleared: Number(payloadStats?.rows_cleared ?? 0),
        bytesCleared: Number(payloadStats?.bytes_cleared ?? 0),
      });
    }
  };

  const ensureSchema = () => {
    const runColumns = [
      ["chat_session_id", "alter table automation_runs add column chat_session_id text"],
      ["worker_run_id", "alter table automation_runs add column worker_run_id text"],
      ["worker_agent_id", "alter table automation_runs add column worker_agent_id text"],
      ["queue_item_id", "alter table automation_runs add column queue_item_id text"],
      ["ingress_event_id", "alter table automation_runs add column ingress_event_id text"],
      ["execution_kind", "alter table automation_runs add column execution_kind text"],
      ["queue_status", "alter table automation_runs add column queue_status text"],
      ["executor_mode", "alter table automation_runs add column executor_mode text"],
      ["review_profile", "alter table automation_runs add column review_profile text"],
      ["verification_required", "alter table automation_runs add column verification_required integer not null default 0"],
      ["spend_usd", "alter table automation_runs add column spend_usd real not null default 0"],
      ["summary", "alter table automation_runs add column summary text"],
      ["confidence_json", "alter table automation_runs add column confidence_json text"],
      ["billing_code", "alter table automation_runs add column billing_code text"],
    ] as const;
    for (const [column, sql] of runColumns) {
      if (!columnExists("automation_runs", column)) safeAlter(sql);
    }

    ensureAutomationScheduleOccurrenceSchema(db);

    db.run(`
      create table if not exists automation_queue_items (
        id text primary key,
        project_id text not null,
        automation_id text not null,
        run_id text,
        position integer not null default 0,
        title text not null,
        mode text not null,
        queue_status text not null,
        trigger_type text not null,
        summary text,
        severity_summary text,
        confidence_json text,
        file_count integer not null default 0,
        spend_usd real not null default 0,
        verification_required integer not null default 0,
        suggested_actions_json text,
        created_at text not null,
        updated_at text not null,
        foreign key(project_id) references projects(id),
        foreign key(run_id) references automation_runs(id)
      )
    `);
    db.run("create index if not exists idx_automation_queue_items_project_status on automation_queue_items(project_id, queue_status, created_at)");
    db.run("create index if not exists idx_automation_queue_items_project_automation on automation_queue_items(project_id, automation_id, created_at)");
    if (!columnExists("automation_queue_items", "position")) safeAlter("alter table automation_queue_items add column position integer not null default 0");

    db.run(`
      create table if not exists automation_night_shift_settings (
        project_id text primary key,
        schedule_start text not null,
        schedule_end text not null,
        timezone text not null,
        utilization_preset text not null,
        paused integer not null default 0,
        updated_at text not null,
        foreign key(project_id) references projects(id)
      )
    `);

    db.run(`
      create table if not exists automation_morning_briefings (
        id text primary key,
        project_id text not null,
        created_at text not null,
        completed_at text,
        total_runs integer not null default 0,
        succeeded_runs integer not null default 0,
        failed_runs integer not null default 0,
        total_spend_usd real not null default 0,
        cards_json text,
        acknowledged_at text,
        foreign key(project_id) references projects(id)
      )
    `);
    db.run("create index if not exists idx_automation_morning_briefings_project_created on automation_morning_briefings(project_id, created_at)");

    db.run(`
      create table if not exists automation_ingress_events (
        id text primary key,
        project_id text not null,
        source text not null,
        event_key text not null,
        automation_ids_json text,
        trigger_type text not null,
        event_name text,
        status text not null,
        summary text,
        error_message text,
        cursor text,
        raw_payload_json text,
        received_at text not null,
        foreign key(project_id) references projects(id)
      )
    `);
    if (!columnExists("automation_ingress_events", "run_claim")) {
      safeAlter("alter table automation_ingress_events add column run_claim text");
      // Rows from before claims existed either ran or were dropped long ago;
      // none of them may be picked up as interrupted by a restart replay.
      db.run("update automation_ingress_events set run_claim = ? where run_claim is null", [LEGACY_INGRESS_RUN_CLAIM]);
    }
    db.run("create unique index if not exists idx_automation_ingress_events_project_key on automation_ingress_events(project_id, source, event_key)");
    db.run("create index if not exists idx_automation_ingress_events_project_received on automation_ingress_events(project_id, received_at desc)");

    db.run(`
      create table if not exists automation_ingress_cursors (
        project_id text not null,
        source text not null,
        cursor text,
        updated_at text not null,
        primary key(project_id, source),
        foreign key(project_id) references projects(id)
      )
    `);

    db.run(`
      create table if not exists automation_pending_publish (
        id text primary key,
        project_id text not null,
        run_id text not null,
        automation_id text not null,
        queue_item_id text,
        summary text not null,
        tool_palette_json text not null,
        continuation_kind text not null default 'publish',
        created_at text not null,
        resolved_at text,
        foreign key(project_id) references projects(id),
        foreign key(run_id) references automation_runs(id)
      )
    `);
    db.run("create index if not exists idx_automation_pending_publish_project_run on automation_pending_publish(project_id, run_id)");

    db.run(`
      create table if not exists automation_scheduled_cleanups (
        id text primary key,
        project_id text not null,
        rule_id text not null,
        run_id text not null,
        lane_id text not null,
        due_at text not null,
        options_json text not null,
        status text not null,
        created_at text not null,
        executed_at text,
        error text,
        foreign key(project_id) references projects(id)
      )
    `);
    db.run("create index if not exists idx_automation_scheduled_cleanups_due on automation_scheduled_cleanups(project_id, status, due_at)");
    // A crash may leave a claimed cleanup behind. Retrying is safe: if the
    // delete completed before the crash, the missing-lane path records success.
    db.run("update automation_scheduled_cleanups set status = 'scheduled' where status = 'executing' and project_id = ?", [projectId]);

    // A one-time reclaim failure must never block service construction: the
    // service still functions with the legacy payloads in place (they are only
    // dead weight), and the next boot retries the reclaim.
    try {
      reclaimLegacyIngressPayloads();
    } catch (error) {
      logger.warn("automations.ingress_payload_reclaim_failed", {
        error: error instanceof Error ? error.message : String(error),
      });
    }

  };

  ensureSchema();

  const listRules = (): AutomationRule[] => (projectConfigService.get().effective.automations ?? []).map((rule) => normalizeRuntimeRule(rule as AutomationRule));
  const findRule = (automationId: string): AutomationRule | null => listRules().find((rule) => rule.id === automationId) ?? null;
  /**
   * A rule that follows the account shows on every computer with the
   * repository but runs only on its home. Everything that schedules, watches
   * or dispatches reads this list; the editor and history read `listRules`.
   */
  const ruleRunsHere = (rule: AutomationRule): boolean => rule.runsHere !== false;
  const listRunnableRules = (): AutomationRule[] => listRules().filter(ruleRunsHere);
  /**
   * Which trigger families an enabled rule that runs here uses. The GitHub
   * poller (every 30 s), the Linear and Cursor relays (every 45 s) and their
   * wake-socket retries (up to once a minute each, also with no rule) each
   * asked, and each ask read the whole project config: two file stats, the
   * account overlay, validation (a stat per path the config names) and the
   * account rule merge. The answer is kept for 15 s, which is shorter than
   * any of those polls, and dropped on every `syncFromConfig` (each rule
   * save, delete and move through this service runs it).
   */
  const TRIGGER_FAMILIES_TTL_MS = 15_000;
  let triggerFamilies: { atMs: number; github: boolean; linear: boolean; cursor: boolean } | null = null;
  const enabledTriggerFamilies = (): { github: boolean; linear: boolean; cursor: boolean } => {
    const nowMs = Date.now();
    if (triggerFamilies && nowMs - triggerFamilies.atMs < TRIGGER_FAMILIES_TTL_MS) return triggerFamilies;
    let github = false;
    let linear = false;
    let cursor = false;
    for (const rule of listRunnableRules()) {
      if (!rule.enabled) continue;
      for (const trigger of rule.triggers) {
        const type = normalizeTriggerType(trigger.type);
        // `github.pr_checks_failed` comes from the PR poller, not the repo poller.
        if (type.startsWith("github.") && type !== "github.pr_checks_failed") github = true;
        else if (type.startsWith("linear.")) linear = true;
        else if (type.startsWith("cursor.")) cursor = true;
      }
    }
    triggerFamilies = { atMs: nowMs, github, linear, cursor };
    return triggerFamilies;
  };
  const notHomeMessage = (rule: AutomationRule): string =>
    rule.needsNewerAde
      ? `'${rule.name}' was made with a newer ${BRAND.NAME}. Update ${BRAND.NAME} on this computer to run it here.`
      : isAdeCloudHome(rule.home)
        ? `'${rule.name}' runs on ${BRAND.CLOUD_NAME}: ${BRAND.NAME}'s server starts each run on its own cloud computer. Change "Runs on" to this computer to run it here.`
        : `'${rule.name}' runs on ${rule.home?.name ?? "another computer"}, not this one. Change "Runs on" to this computer to run it here.`;
  /**
   * True while this home must not start a rule on a trigger: a new home waits
   * past the old home's lease after a change of home, and a home that has not
   * heard from the account within its lease (offline, signed out) may have
   * lost the rule to another computer. Run now is never held back.
   */
  const holdTriggeredRuns = (rule: AutomationRule): "home-handover" | "home-out-of-touch" | null => {
    if (rule.homeOutOfTouch) return "home-out-of-touch";
    if (!rule.homeStartsAt) return null;
    const startsAt = Date.parse(rule.homeStartsAt);
    return Number.isFinite(startsAt) && Date.now() < startsAt ? "home-handover" : null;
  };

  const updateIngressStatus = (patch: AutomationIngressStatusPatch) => {
    const localWebhook = { ...ingressStatusRef.localWebhook, ...(patch.localWebhook ?? {}) };
    const gatewayPatch = patch.webhookGateway ?? {};
    const publicUrl = (gatewayPatch.publicUrl !== undefined
      ? gatewayPatch.publicUrl
      : ingressStatusRef.webhookGateway.publicUrl) ?? null;
    const gatewayReady = gatewayPatch.ready !== undefined
      ? gatewayPatch.ready
      : ingressStatusRef.webhookGateway.ready;
    ingressStatusRef = {
      webhookGateway: {
        ...ingressStatusRef.webhookGateway,
        localUrl: localWebhook.url ?? ingressStatusRef.webhookGateway.localUrl,
        ...(patch.webhookGateway ?? {}),
        publicUrl,
        ready: gatewayReady,
        enabled: gatewayReady || Boolean(publicUrl),
      },
      githubRelay: { ...ingressStatusRef.githubRelay, ...(patch.githubRelay ?? {}) },
      localWebhook,
    };
    emit({ type: "ingress-updated" });
  };

  const refreshWebhookGatewayStatus = async (): Promise<AutomationWebhookGatewayStatus> => {
    const publicUrl = readWebhookGatewayPublicUrl();
    const localUrl = ingressStatusRef.localWebhook.url ?? ingressStatusRef.webhookGateway.localUrl;
    const forcedReady = firstEnvValue(["ADE_WEBHOOK_GATEWAY_READY", "ADE_AUTOMATION_WEBHOOK_READY"]) === "1";
    let tailscaleAvailable = false;
    let tailscaleHostname: string | null = null;
    let tailscaleMessage: string | null = null;
    let tailscaleFunnelConfigured = false;
    let lastError: string | null = null;
    try {
      const { stdout } = await execFileAsync(resolveTailscaleCliPath(), ["status", "--json"], { timeout: 4_000, windowsHide: true });
      const payload = JSON.parse(stdout) as unknown;
      tailscaleAvailable = true;
      tailscaleHostname = extractTailscaleHostname(payload);
      tailscaleMessage = tailscaleHostname
        ? `Tailscale is available on ${tailscaleHostname}.`
        : "Tailscale is available.";
    } catch (error) {
      const code = (error as NodeJS.ErrnoException | null | undefined)?.code ?? null;
      const message = error instanceof Error ? error.message : String(error);
      tailscaleMessage = code === "ENOENT" ? "Tailscale CLI was not found." : message;
      lastError = publicUrl || forcedReady ? null : tailscaleMessage;
    }
    const provider = inferWebhookGatewayProvider(publicUrl, tailscaleAvailable);
    if (publicUrl && provider === "tailscale" && tailscaleAvailable) {
      try {
        const { stdout } = await execFileAsync(resolveTailscaleCliPath(), ["funnel", "status", "--json"], { timeout: 4_000, windowsHide: true });
        tailscaleFunnelConfigured = hasTailscaleFunnelConfig(JSON.parse(stdout) as unknown);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        tailscaleMessage = message;
      }
    }
    const ready = forcedReady || Boolean(publicUrl && (provider === "custom" || tailscaleFunnelConfigured));
    const status: AutomationWebhookGatewayStatus["status"] = ready
      ? "online"
      : publicUrl && provider === "tailscale"
        ? "pending-approval"
      : tailscaleAvailable
        ? "needs-public-url"
        : "needs-tailscale";
    if (!ready && publicUrl && provider === "tailscale") {
      lastError = tailscaleAvailable
        ? "Tailscale Funnel is not enabled for this machine. Enable Funnel, then refresh Webhooks."
        : tailscaleMessage;
      tailscaleMessage = tailscaleAvailable
        ? `Tailscale is available, but Funnel is not exposing the ${BRAND.NAME} webhook gateway yet.`
        : tailscaleMessage;
    }
    const next: AutomationWebhookGatewayStatus = {
      enabled: ready || Boolean(publicUrl),
      ready,
      status,
      publicUrl,
      localUrl,
      provider,
      tailscale: {
        available: tailscaleAvailable,
        hostname: tailscaleHostname,
        message: tailscaleMessage,
      },
      lastCheckedAt: nowIso(),
      lastError,
    };
    updateIngressStatus({ webhookGateway: next });
    return next;
  };

  const capabilityAvailable = (check: () => boolean): boolean => {
    try {
      return check() === true;
    } catch {
      return false;
    }
  };

  const computeDeliveryStatuses = (): AutomationIngressDelivery => {
    // "polling" counts (first poll may still be in flight at boot); "error"
    // and "disabled" (auth-pending cooldown, unresolved repo) do not deliver.
    const relayAvailable = ingressStatusRef.githubRelay.configured
      && (ingressStatusRef.githubRelay.status === "polling" || ingressStatusRef.githubRelay.status === "ready");
    const pollingAvailable = capabilityAvailable(githubPollingAvailableRef);
    const linearAvailable = capabilityAvailable(linearIngressAvailableRef);
    const cursorAvailable = capabilityAvailable(cursorCloudIngressAvailableRef);
    const localWebhookAvailable = ingressStatusRef.localWebhook.listening && ingressStatusRef.localWebhook.healthy;
    const publicGatewayAvailable = ingressStatusRef.webhookGateway.ready;

    const githubVia = relayAvailable
      ? "github-relay"
      : pollingAvailable
        ? "github-polling"
        : localWebhookAvailable
          ? "local-webhook"
          : publicGatewayAvailable
            ? "public-gateway"
            : null;
    const githubWebhookVia = relayAvailable
      ? "github-relay"
      : localWebhookAvailable
        ? "local-webhook"
        : publicGatewayAvailable
          ? "public-gateway"
          : null;
    const webhookVia = localWebhookAvailable
      ? "local-webhook"
      : publicGatewayAvailable
        ? "public-gateway"
        : null;

    return {
      github: {
        ready: githubVia != null,
        via: githubVia,
        setupError: githubVia == null
          ? "Connect a GitHub repository, configure the GitHub relay, or start the local webhook server in Automations settings."
          : null,
      },
      githubWebhook: {
        ready: githubWebhookVia != null,
        via: githubWebhookVia,
        setupError: githubWebhookVia == null
          ? "Configure the GitHub relay or start the local webhook server in Automations settings."
          : null,
      },
      webhook: {
        ready: webhookVia != null,
        via: webhookVia,
        setupError: webhookVia == null
          ? `Start the local webhook server or configure ${BRAND.NAME} Webhook Gateway in Automations settings.`
          : null,
      },
      linear: {
        ready: linearAvailable,
        via: linearAvailable ? "linear-relay" : null,
        setupError: linearAvailable ? null : "Connect Linear events in Automations settings.",
      },
      cursor: {
        ready: cursorAvailable,
        via: cursorAvailable ? "cursor-relay" : null,
        setupError: cursorAvailable ? null : "Cursor Cloud webhook ingress is not configured.",
      },
    };
  };

  const getIngressSetupError = (rule: Pick<AutomationRule, "name" | "triggers" | "trigger">): string | null => {
    const delivery = computeDeliveryStatuses();
    for (const trigger of ruleTriggers(rule)) {
      // A URL-based webhook reaches this machine through its own URL (relay,
      // the user's gateway, or the loopback listener); its panel reports that,
      // so the legacy gateway check must not block or disable it.
      if (trigger.type === "webhook" && trigger.webhook?.hookId) continue;
      const deliveryKey = triggerDeliveryKeyForType(normalizeTriggerType(trigger.type));
      if (deliveryKey && !delivery[deliveryKey].ready) {
        return delivery[deliveryKey].setupError;
      }
    }
    return null;
  };

  /**
   * What a rule that follows the account needs from this computer and does
   * not find here, in plain words. A rule made on one computer can name that
   * computer's lanes, test suites and webhook gateway; when it is moved here
   * it says so instead of failing at its first run. Secrets are checked when a
   * delivery is verified, and not moved between computers.
   */
  const homeGaps = (rule: AutomationRule, suiteIds: ReadonlySet<string>): string[] => {
    if (!rule.home || !ruleRunsHere(rule)) return [];
    const gaps: string[] = [];
    const ingress = getIngressSetupError(rule);
    if (ingress) gaps.push(ingress);
    for (const trigger of rule.triggers) {
      const hookId = trigger.webhook?.hookId?.trim();
      if (hookId) {
        const known = db.get<{ hook_id: string }>(
          "select hook_id from automation_webhook_hooks where project_id = ? and hook_id = ? limit 1",
          [projectId, hookId],
        );
        if (!known) gaps.push("Its webhook URL was made on another computer. Make a new URL here and give it to the service that calls it.");
      }
      const secretName = trigger.webhook?.signature?.secretName?.trim();
      if (secretName && secretAvailable && !secretAvailable({ projectSecret: secretName })) {
        gaps.push(`Secret '${secretName}' is not on this computer. Add it in Settings so deliveries can be checked.`);
      }
      const secretRef = trigger.secretRef?.trim();
      if (secretRef && secretAvailable && !secretAvailable({ secretRef })) {
        gaps.push(`Secret '${secretRef}' is not on this computer.`);
      }
    }
    const steps = [
      ...(rule.execution?.kind === "built-in" ? rule.execution.builtIn?.actions ?? [] : []),
      ...(rule.actions ?? []),
    ];
    for (const suiteId of new Set(steps.map((step) => step.suiteId?.trim()).filter((id): id is string => Boolean(id)))) {
      if (!suiteIds.has(suiteId)) gaps.push(`Test suite '${suiteId}' is not set up on this computer.`);
    }
    const laneIds = new Set(
      [rule.execution?.targetLaneId, ...steps.map((step) => step.targetLaneId)]
        .map((id) => id?.trim())
        .filter((id): id is string => Boolean(id)),
    );
    for (const laneId of laneIds) {
      try {
        laneService.getLaneBaseAndBranch(laneId);
      } catch {
        gaps.push(`Lane '${laneId}' is not on this computer; pick a lane here.`);
      }
    }
    for (const cwd of new Set(steps.map((step) => step.cwd?.trim()).filter((value): value is string => Boolean(value)))) {
      if (path.isAbsolute(cwd) && !fs.existsSync(cwd)) gaps.push(`Folder '${cwd}' does not exist on this computer.`);
    }
    return gaps;
  };

  const assertWebhookGatewayReadyForRule = (rule: Pick<AutomationRule, "name" | "triggers" | "trigger">): void => {
    const setupError = getIngressSetupError(rule);
    if (setupError) throw new Error(setupError);
  };

  const getNextNightShiftPosition = (): number => {
    const row = db.get<{ max_position: number | null }>(
      `select max(position) as max_position from automation_queue_items where project_id = ?`,
      [projectId]
    );
    return Math.max(0, Number(row?.max_position ?? 0)) + 1;
  };

  const computeAllowedToolList = (rule: AutomationRule, options: { publishPhase: boolean }, action?: AutomationAction | null): string[] => {
    const families = rule.toolPalette.filter((family) => options.publishPhase || !PUBLISH_CAPABLE_TOOL_FAMILIES.has(family));
    const explicit = dedupeStrings([
      ...(rule.permissionConfig?.cli?.allowedTools ?? []),
      ...(rule.permissionConfig?.providers?.allowedTools ?? []),
      ...(action?.permissionConfig?.cli?.allowedTools ?? []),
      ...(action?.permissionConfig?.providers?.allowedTools ?? []),
    ]);
    return dedupeStrings([
      ...AUTOMATION_TOOL_BASELINE,
      ...families.flatMap((family) => TOOL_FAMILY_ALLOWED_TOOLS[family] ?? []),
      ...explicit,
    ]);
  };

  const buildPermissionConfig = (rule: AutomationRule, options: { publishPhase: boolean }, action?: AutomationAction | null) => {
    const allowedTools = computeAllowedToolList(rule, options, action);
    const inProcess = action?.permissionConfig?.inProcess ?? rule.permissionConfig?.inProcess;
    const ruleProviders = rule.permissionConfig?.providers;
    const actionProviders = action?.permissionConfig?.providers;
    const providers = {
      ...(ruleProviders ?? {}),
      ...(actionProviders ?? {}),
    };
    const actionCursorRaw = actionProviders?.cursor as string | undefined;
    const ruleCursorRaw = ruleProviders?.cursor as string | undefined;
    const actionClearedCursor = actionCursorRaw === "inherit";
    const actionCursor = actionClearedCursor ? undefined : actionProviders?.cursor;
    const ruleCursor = ruleCursorRaw === "inherit" ? undefined : ruleProviders?.cursor;
    const dryRun = rule.verification.mode === "dry-run";
    // A rule held for review before it publishes keeps its narrower default.
    const defaultMode = <T extends string>(gatedMode: T) =>
      requiresPublishGate(rule) ? gatedMode : AUTOMATION_DEFAULT_PERMISSION_MODE;
    const cursorMode = dryRun
      ? "plan"
      : (actionCursor
        ?? (actionClearedCursor ? undefined : cursorPermissionFromMisfiledOpenCode(actionProviders?.opencode))
        ?? ruleCursor
        ?? cursorPermissionFromMisfiledOpenCode(ruleProviders?.opencode)
        ?? defaultMode("edit" as const));
    const codexMode = dryRun ? "plan" : (providers.codex ?? defaultMode("default" as const));
    return {
      ...(inProcess ? { inProcess } : {}),
      providers: {
        claude: dryRun ? "plan" : (providers.claude ?? defaultMode("edit" as const)),
        codex: codexMode,
        cursor: cursorMode,
        opencode: dryRun ? "plan" : (providers.opencode ?? defaultMode("edit" as const)),
        // Only the default widens the sandbox. A rule that picked full-auto
        // without naming a sandbox keeps the one it has always had.
        codexSandbox: providers.codexSandbox
          ?? (providers.codex === undefined && codexMode === "full-auto" ? "danger-full-access" : "workspace-write"),
        ...(providers.writablePaths?.length ? { writablePaths: providers.writablePaths } : {}),
        allowedTools,
      },
    };
  };

  const resolveProviderPermissionMode = (
    providerGroup: string,
    permissionConfig: ReturnType<typeof buildPermissionConfig>,
  ) => {
    if (providerGroup === "claude") return permissionConfig.providers.claude;
    if (providerGroup === "codex") return permissionConfig.providers.codex;
    if (providerGroup === "cursor") return permissionConfig.providers.cursor;
    return permissionConfig.providers.opencode;
  };

  const cursorModeIdForPermissionMode = (mode: string | null | undefined): string => {
    if (mode === "full-auto") return "full-auto";
    if (mode === "plan") return "plan";
    if (mode === "read-only") return "ask";
    return "agent";
  };

  const requiresPublishGate = (rule: AutomationRule): boolean =>
    Boolean(rule.verification.verifyBeforePublish)
    && rule.verification.mode !== "dry-run"
    && rule.toolPalette.some((family) => PUBLISH_CAPABLE_TOOL_FAMILIES.has(family));

  const buildTriggerMetadata = (trigger: TriggerContext): Record<string, unknown> => ({
    ...(trigger.laneId ? { laneId: trigger.laneId } : {}),
    ...(trigger.laneName ? { laneName: trigger.laneName } : {}),
    ...(trigger.sessionId ? { sessionId: trigger.sessionId } : {}),
    ...(trigger.commitSha ? { commitSha: trigger.commitSha } : {}),
    ...(trigger.reason ? { reason: trigger.reason } : {}),
    ...(trigger.scheduledAt ? { scheduledAt: trigger.scheduledAt } : {}),
    ...(trigger.reviewProfileOverride ? { reviewProfileOverride: trigger.reviewProfileOverride } : {}),
    ...(trigger.verboseTrace ? { verboseTrace: true } : {}),
    ...(trigger.ingressEventId ? { ingressEventId: trigger.ingressEventId } : {}),
    ...(trigger.ingressSource ? { ingressSource: trigger.ingressSource } : {}),
    ...(trigger.ingressEventKey ? { ingressEventKey: trigger.ingressEventKey } : {}),
    ...(trigger.eventName ? { eventName: trigger.eventName } : {}),
    ...(trigger.test ? { test: trigger.test } : {}),
    ...(trigger.author ? { author: trigger.author } : {}),
    ...(trigger.labels?.length ? { labels: trigger.labels } : {}),
    ...(trigger.paths?.length ? { paths: trigger.paths } : {}),
    ...(trigger.keywords?.length ? { keywords: trigger.keywords } : {}),
    ...(trigger.branch ? { branch: trigger.branch } : {}),
    ...(trigger.targetBranch ? { targetBranch: trigger.targetBranch } : {}),
    ...(trigger.project ? { project: trigger.project } : {}),
    ...(trigger.team ? { team: trigger.team } : {}),
    ...(trigger.assignee ? { assignee: trigger.assignee } : {}),
    ...(trigger.stateTransition ? { stateTransition: trigger.stateTransition } : {}),
    ...(trigger.changedFields?.length ? { changedFields: trigger.changedFields } : {}),
    ...(trigger.draftState ? { draftState: trigger.draftState } : {}),
    ...(trigger.summary ? { summary: trigger.summary } : {}),
    ...(trigger.repo ? { repo: trigger.repo } : {}),
    ...(trigger.issue ? { issue: trigger.issue } : {}),
    ...(trigger.pr ? { pr: trigger.pr } : {}),
    ...(trigger.linear ? { linear: trigger.linear } : {}),
  });

  /** Called once the test's run row exists, so `runTest` can answer with it. */
  const testRunStartedListeners = new WeakMap<TriggerContext, (run: AutomationRun) => void>();

  const insertRun = (args: {
    rule: AutomationRule;
    trigger: TriggerContext;
    status?: AutomationRunStatus;
    queueStatus?: AutomationRunQueueStatus;
    actionsTotal?: number;
    confidence?: AutomationConfidenceScore | null;
    summary?: string | null;
    queueItemId?: string | null;
    chatSessionId?: string | null;
    workerRunId?: string | null;
    workerAgentId?: string | null;
    ingressEventId?: string | null;
  }): AutomationRun => {
    const runId = randomUUID();
    const startedAt = nowIso();
    const runStatus = args.status ?? "running";
    const queueStatus = args.queueStatus ?? "pending-review";
    const confidence = args.confidence ?? null;
    const executionKind = resolveExecutionKind(args.rule);
    const triggerMetadata = buildTriggerMetadata(args.trigger);
    db.run(
      `
        insert into automation_runs(
          id,
          project_id,
          automation_id,
          chat_session_id,
          worker_run_id,
          worker_agent_id,
          queue_item_id,
          ingress_event_id,
          trigger_type,
          started_at,
          ended_at,
          status,
          execution_kind,
          queue_status,
          executor_mode,
          actions_completed,
          actions_total,
          error_message,
          verification_required,
          spend_usd,
          trigger_metadata,
          summary,
          confidence_json,
          billing_code
        ) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, null, ?, ?, ?, ?, ?, ?, null, ?, ?, ?, ?, ?, ?)
      `,
      [
        runId,
        projectId,
        args.rule.id,
        args.chatSessionId ?? null,
        args.workerRunId ?? null,
        args.workerAgentId ?? null,
        args.queueItemId ?? null,
        args.ingressEventId ?? args.trigger.ingressEventId ?? null,
        args.trigger.triggerType,
        startedAt,
        runStatus,
        executionKind,
        queueStatus,
        args.rule.executor.mode,
        0,
        Math.max(1, args.actionsTotal ?? 1),
        requiresPublishGate(args.rule) ? 1 : 0,
        0,
        JSON.stringify(triggerMetadata),
        args.summary ?? null,
        confidence ? JSON.stringify(confidence) : null,
        args.rule.billingCode,
      ]
    );
    const inserted = toRun({
      id: runId,
      automation_id: args.rule.id,
      chat_session_id: args.chatSessionId ?? null,
      worker_run_id: args.workerRunId ?? null,
      worker_agent_id: args.workerAgentId ?? null,
      queue_item_id: args.queueItemId ?? null,
      ingress_event_id: args.ingressEventId ?? args.trigger.ingressEventId ?? null,
      trigger_type: args.trigger.triggerType,
      started_at: startedAt,
      ended_at: null,
      status: runStatus,
      execution_kind: executionKind,
      queue_status: queueStatus,
      executor_mode: args.rule.executor.mode,
      actions_completed: 0,
      actions_total: Math.max(1, args.actionsTotal ?? 1),
      error_message: null,
      verification_required: requiresPublishGate(args.rule) ? 1 : 0,
      spend_usd: 0,
      trigger_metadata: JSON.stringify(triggerMetadata),
      summary: args.summary ?? null,
      confidence_json: confidence ? JSON.stringify(confidence) : null,
      billing_code: args.rule.billingCode,
    });
    // `{{run.id}}` for later steps; a test waits for this row to answer.
    args.trigger.run = { ...args.trigger.run, id: runId, automationId: args.rule.id };
    testRunStartedListeners.get(args.trigger)?.(inserted);
    // The run row exists: a real trigger started it, not a manual run or a test.
    if (!args.trigger.test && args.trigger.triggerType !== "manual") markFeatureFound("automations");
    return inserted;
  };

  const updateRun = (runId: string, patch: Record<string, SqlValue>) => {
    const keys = Object.keys(patch);
    if (!keys.length) return;
    const values = keys.map((key) => patch[key] ?? null);
    const clauses = keys.map((key) => `${key} = ?`).join(", ");
    db.run(`update automation_runs set ${clauses} where id = ? and project_id = ?`, [...values, runId, projectId]);
  };

  const updateOpenRun = (runId: string, patch: Record<string, SqlValue>): void => {
    const keys = Object.keys(patch);
    if (!keys.length) return;
    const values = keys.map((key) => patch[key] ?? null);
    const clauses = keys.map((key) => `${key} = ?`).join(", ");
    db.run(
      `update automation_runs set ${clauses} where id = ? and project_id = ? and status in ('queued', 'running', 'paused')`,
      [...values, runId, projectId],
    );
  };

  const cancelRunForDeletedChat = (args: { sessionId: string; runId?: string | null }): void => {
    const run = args.runId?.trim()
      ? db.get<{ id: string; automation_id: string; status: string }>(
          `
            select id, automation_id, status
            from automation_runs
            where project_id = ? and id = ? and chat_session_id = ?
            limit 1
          `,
          [projectId, args.runId.trim(), args.sessionId],
        )
      : db.get<{ id: string; automation_id: string; status: string }>(
          `
            select id, automation_id, status
            from automation_runs
            where project_id = ? and chat_session_id = ?
            order by started_at desc
            limit 1
          `,
          [projectId, args.sessionId],
        );
    if (!run || (run.status !== "queued" && run.status !== "running" && run.status !== "paused")) return;

    const endedAt = nowIso();
    db.run(
      `
        update automation_runs
        set ended_at = ?, status = 'cancelled', queue_status = 'archived',
            error_message = 'Automation chat was deleted.'
        where project_id = ? and id = ? and status in ('queued', 'running', 'paused')
      `,
      [endedAt, projectId, run.id],
    );
    db.run(
      `
        update automation_action_results
        set ended_at = ?, status = 'cancelled', error_message = 'Automation chat was deleted.'
        where project_id = ? and run_id = ? and status = 'running'
      `,
      [endedAt, projectId, run.id],
    );
    emit({ type: "runs-updated", automationId: run.automation_id, runId: run.id });
  };

  const claimScheduledOccurrence = (args: {
    rule: AutomationRule;
    triggerIndex: number;
    cronExpression: string;
    firedAt: Date;
  }): { occurrenceKey: string; scheduledSlot: string } | null => {
    const scheduledSlot = scheduledMinuteSlot(args.firedAt);
    const occurrenceKey = scheduleOccurrenceKey({
      projectId,
      automationId: args.rule.id,
      triggerIndex: args.triggerIndex,
      cronExpression: args.cronExpression,
      scheduledSlot,
    });
    let transactionOpen = false;
    try {
      db.run("begin immediate");
      transactionOpen = true;
      db.run(
        "delete from automation_schedule_occurrences where claimed_at < ?",
        [new Date(args.firedAt.getTime() - AUTOMATION_SCHEDULE_OCCURRENCE_RETENTION_MS).toISOString()],
      );
      const existing = db.get<{ occurrence_key: string }>(
        "select occurrence_key from automation_schedule_occurrences where occurrence_key = ? limit 1",
        [occurrenceKey],
      );
      if (existing) {
        db.run("commit");
        transactionOpen = false;
        return null;
      }
      db.run(
        `
          insert into automation_schedule_occurrences(
            occurrence_key, project_id, automation_id, trigger_index,
            cron_expression, scheduled_slot, claimed_at, run_id
          ) values (?, ?, ?, ?, ?, ?, ?, null)
        `,
        [
          occurrenceKey,
          projectId,
          args.rule.id,
          args.triggerIndex,
          args.cronExpression,
          scheduledSlot,
          args.firedAt.toISOString(),
        ],
      );
      db.run("commit");
      transactionOpen = false;
      return { occurrenceKey, scheduledSlot };
    } catch (error) {
      if (transactionOpen) {
        try { db.run("rollback"); } catch { /* best effort */ }
      }
      throw error;
    }
  };

  const insertAction = (runId: string, actionIndex: number, actionType: string): string => {
    const id = randomUUID();
    db.run(
      `
        insert into automation_action_results(
          id,
          project_id,
          run_id,
          action_index,
          action_type,
          started_at,
          ended_at,
          status,
          error_message,
          output
        ) values (?, ?, ?, ?, ?, ?, null, 'running', null, null)
      `,
      [id, projectId, runId, actionIndex, actionType, nowIso()]
    );
    return id;
  };

  const finishAction = (args: { id: string; status: AutomationActionStatus; errorMessage?: string | null; output?: string | null }) => {
    db.run(
      `
        update automation_action_results
        set ended_at = ?, status = ?, error_message = ?, output = ?
        where id = ? and project_id = ? and status = 'running'
      `,
      [nowIso(), args.status, args.errorMessage ?? null, args.output ?? null, args.id, projectId]
    );
  };

  const loadLaneSetupLaneId = (runId: string | null | undefined): string | null => {
    if (!runId) return null;
    const row = db.get<{ output: string | null }>(
      `
        select output
        from automation_action_results
        where project_id = ?
          and run_id = ?
          and action_type = 'lane-setup'
          and status = 'succeeded'
        order by started_at asc
        limit 1
      `,
      [projectId, runId]
    );
    const parsed = safeJsonParse<Record<string, unknown> | null>(row?.output, null);
    if (!isRecord(parsed)) return null;
    return trimToNull(parsed.laneId);
  };

  const loadRunRow = (runId: string): AutomationRunRow | null => db.get<AutomationRunRow>(
    `
      select
        id, automation_id, chat_session_id, worker_run_id, worker_agent_id, queue_item_id, ingress_event_id, trigger_type, started_at, ended_at, status, execution_kind, queue_status,
        executor_mode, actions_completed, actions_total, error_message, verification_required, spend_usd,
        trigger_metadata, summary, confidence_json, billing_code
      from automation_runs
      where project_id = ? and id = ?
      limit 1
    `,
    [projectId, runId]
  );

  const normalizeLaneDeleteOptions = (
    value: AutomationAction["laneDeleteOptions"] | null | undefined,
  ): NonNullable<AutomationAction["laneDeleteOptions"]> => ({
    ...(typeof value?.deleteBranch === "boolean" ? { deleteBranch: value.deleteBranch } : {}),
    ...(typeof value?.deleteRemoteBranch === "boolean" ? { deleteRemoteBranch: value.deleteRemoteBranch } : {}),
    ...(typeof value?.force === "boolean" ? { force: value.force } : {}),
  });

  const toScheduledCleanup = (row: AutomationScheduledCleanupRow): AutomationScheduledCleanup => ({
    id: row.id,
    ruleId: row.rule_id,
    runId: row.run_id,
    laneId: row.lane_id,
    dueAt: row.due_at,
    options: normalizeLaneDeleteOptions(
      safeJsonParse<AutomationAction["laneDeleteOptions"] | null>(row.options_json, null),
    ),
    status: row.status === "executing" || row.status === "executed" || row.status === "failed" || row.status === "cancelled"
      ? row.status
      : "scheduled",
    createdAt: row.created_at,
    executedAt: row.executed_at ?? null,
    error: row.error ?? null,
  });

  const listScheduledCleanups = (): AutomationScheduledCleanup[] => db.all<AutomationScheduledCleanupRow>(
    `
      select id, rule_id, run_id, lane_id, due_at, options_json, status, created_at, executed_at, error
      from automation_scheduled_cleanups
      where project_id = ?
      order by due_at asc, created_at asc
      limit 200
    `,
    [projectId],
  ).map(toScheduledCleanup);

  const scheduleLaneCleanup = (args: {
    ruleId: string;
    runId: string;
    laneId: string;
    afterMinutes: number;
    options: AutomationAction["laneDeleteOptions"];
  }): AutomationScheduledCleanup => {
    const id = randomUUID();
    const createdAt = nowIso();
    const dueAt = new Date(Date.now() + args.afterMinutes * 60_000).toISOString();
    const options = normalizeLaneDeleteOptions(args.options);
    db.run(
      `
        insert into automation_scheduled_cleanups(
          id, project_id, rule_id, run_id, lane_id, due_at, options_json, status, created_at, executed_at, error
        ) values (?, ?, ?, ?, ?, ?, ?, 'scheduled', ?, null, null)
      `,
      [id, projectId, args.ruleId, args.runId, args.laneId, dueAt, JSON.stringify(options), createdAt],
    );
    return {
      id,
      ruleId: args.ruleId,
      runId: args.runId,
      laneId: args.laneId,
      dueAt,
      options,
      status: "scheduled",
      createdAt,
      executedAt: null,
      error: null,
    };
  };

  const appendScheduledCleanupResult = (
    cleanup: AutomationScheduledCleanup,
    status: "succeeded" | "failed",
    output: string,
    errorMessage?: string | null,
  ) => {
    const runRow = loadRunRow(cleanup.runId);
    if (!runRow) return;
    const maxRow = db.get<{ max_index: number | null }>(
      `select max(action_index) as max_index from automation_action_results where project_id = ? and run_id = ?`,
      [projectId, cleanup.runId],
    );
    const actionId = insertAction(cleanup.runId, Number(maxRow?.max_index ?? -1) + 1, "delete-lane");
    finishAction({
      id: actionId,
      status,
      output,
      errorMessage: errorMessage ?? null,
    });
    updateRun(cleanup.runId, {
      actions_total: runRow.actions_total + 1,
      actions_completed: runRow.actions_completed + 1,
      ...(status === "failed"
        ? {
            status: "failed",
            error_message: runRow.error_message ?? errorMessage ?? "Scheduled lane cleanup failed.",
            // The run completed earlier; the deferred failure is what ends it.
            ended_at: nowIso(),
          }
        : {}),
    });
    emit({ type: "runs-updated", automationId: cleanup.ruleId, runId: cleanup.runId });
  };

  const finishScheduledCleanup = async (cleanup: AutomationScheduledCleanup): Promise<void> => {
    let status: "executed" | "failed" = "executed";
    let errorMessage: string | null = null;
    let output = `Scheduled cleanup ${cleanup.id} deleted lane ${cleanup.laneId}.`;
    try {
      const lanes = await laneService.list({ includeArchived: true, includeStatus: false });
      if (!lanes.some((lane) => lane.id === cleanup.laneId)) {
        output = `Scheduled cleanup ${cleanup.id}: lane ${cleanup.laneId} was already deleted.`;
      } else {
        await laneService.delete({ laneId: cleanup.laneId, ...cleanup.options });
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (/lane not found/i.test(message)) {
        output = `Scheduled cleanup ${cleanup.id}: lane ${cleanup.laneId} was already deleted.`;
      } else {
        status = "failed";
        errorMessage = message;
        output = `Scheduled cleanup ${cleanup.id} failed for lane ${cleanup.laneId}: ${message}`;
      }
    }
    const executedAt = nowIso();
    db.run(
      `
        update automation_scheduled_cleanups
        set status = ?, executed_at = ?, error = ?
        where id = ? and status = 'executing'
      `,
      [status, executedAt, errorMessage, cleanup.id],
    );
    appendScheduledCleanupResult(
      { ...cleanup, status, executedAt, error: errorMessage },
      status === "failed" ? "failed" : "succeeded",
      output,
      errorMessage,
    );
  };

  const sweepScheduledCleanups = async (): Promise<void> => {
    if (scheduledCleanupSweepRunning) return;
    scheduledCleanupSweepRunning = true;
    try {
      // Terminal rows are audit detail, not history (runs keep the durable
      // record) — prune them after 30 days so the table cannot grow unbounded.
      db.run(
        `
          delete from automation_scheduled_cleanups
          where project_id = ?
            and status in ('executed', 'failed', 'cancelled')
            and created_at < ?
        `,
        [projectId, new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString()],
      );
      const dueRows = db.all<AutomationScheduledCleanupRow>(
        `
          select id, rule_id, run_id, lane_id, due_at, options_json, status, created_at, executed_at, error
          from automation_scheduled_cleanups
          where project_id = ? and status = 'scheduled' and due_at <= ?
          order by due_at asc, created_at asc
        `,
        [projectId, nowIso()],
      );
      for (const row of dueRows) {
        db.run(
          `update automation_scheduled_cleanups set status = 'executing' where id = ? and status = 'scheduled'`,
          [row.id],
        );
        const claimed = db.get<{ status: string }>(
          `select status from automation_scheduled_cleanups where id = ? limit 1`,
          [row.id],
        );
        if (claimed?.status !== "executing") continue;
        await finishScheduledCleanup({ ...toScheduledCleanup(row), status: "executing" });
      }
    } finally {
      scheduledCleanupSweepRunning = false;
    }
  };

  const cancelScheduledCleanup = (idRaw: string): boolean => {
    const id = idRaw.trim();
    if (!id) return false;
    const existing = db.get<{ status: string }>(
      `select status from automation_scheduled_cleanups where id = ? and project_id = ? limit 1`,
      [id, projectId],
    );
    if (existing?.status !== "scheduled") return false;
    db.run(
      `update automation_scheduled_cleanups set status = 'cancelled', executed_at = ?, error = null where id = ? and project_id = ? and status = 'scheduled'`,
      [nowIso(), id, projectId],
    );
    return true;
  };

  const loadQueueItemRow = (queueItemId: string): AutomationQueueItemRow | null => db.get<AutomationQueueItemRow>(
    `
      select
        id, automation_id, run_id, position, title, mode, queue_status, trigger_type, summary, severity_summary,
        confidence_json, file_count, spend_usd, verification_required, suggested_actions_json,
        created_at, updated_at
      from automation_queue_items
      where project_id = ? and id = ?
      limit 1
    `,
    [projectId, queueItemId]
  );

  const loadIngressEventRow = (eventId: string): AutomationIngressEventRow | null => db.get<AutomationIngressEventRow>(
    `
      select
        id, source, event_key, automation_ids_json, trigger_type, event_name, status, summary, error_message,
        cursor, received_at, run_claim
      from automation_ingress_events
      where project_id = ? and id = ?
      limit 1
    `,
    [projectId, eventId]
  );

  const loadPendingPublishRow = (runId: string): AutomationPendingPublishRow | null => db.get<AutomationPendingPublishRow>(
    `
      select
        id, run_id, automation_id, queue_item_id, summary, tool_palette_json, continuation_kind, created_at, resolved_at
      from automation_pending_publish
      where project_id = ? and run_id = ? and resolved_at is null
      limit 1
    `,
    [projectId, runId]
  );

  const listRecentIngressEvents = (limit = 20): AutomationIngressEventRecord[] => {
    const rows = db.all<AutomationIngressEventRow>(
      `
        select
          id, source, event_key, automation_ids_json, trigger_type, event_name, status, summary, error_message,
          cursor, received_at, run_claim
        from automation_ingress_events
        where project_id = ?
        order by received_at desc
        limit ?
      `,
      [projectId, Math.max(1, Math.min(100, Math.floor(limit)))]
    );
    return rows.map(toIngressEvent);
  };

  const updateIngressEvent = (eventId: string, patch: Record<string, SqlValue>) => {
    const keys = Object.keys(patch);
    if (!keys.length) return;
    db.run(
      `update automation_ingress_events set ${keys.map((key) => `${key} = ?`).join(", ")} where id = ? and project_id = ?`,
      [...keys.map((key) => patch[key] ?? null), eventId, projectId]
    );
    emit({ type: "ingress-updated" });
  };

  const upsertPendingPublish = (args: { runId: string; automationId: string; queueItemId: string | null; summary: string; toolPalette: AutomationToolFamily[] }) => {
    const existing = loadPendingPublishRow(args.runId);
    if (existing) return existing.id;
    const id = randomUUID();
    db.run(
      `
        insert into automation_pending_publish(
          id, project_id, run_id, automation_id, queue_item_id, summary, tool_palette_json, continuation_kind, created_at, resolved_at
        ) values (?, ?, ?, ?, ?, ?, ?, 'publish', ?, null)
      `,
      [id, projectId, args.runId, args.automationId, args.queueItemId, args.summary, JSON.stringify(args.toolPalette), nowIso()]
    );
    return id;
  };

  const resolvePendingPublish = (runId: string) => {
    db.run(`update automation_pending_publish set resolved_at = ? where project_id = ? and run_id = ? and resolved_at is null`, [nowIso(), projectId, runId]);
  };

  const upsertQueueItem = (args: {
    id?: string | null;
    rule: AutomationRule;
    runId: string | null;
    queueStatus: AutomationRunQueueStatus;
    triggerType: AutomationTriggerType;
    summary: string | null;
    severitySummary?: string | null;
    confidence: AutomationConfidenceScore | null;
    spendUsd?: number;
    verificationRequired?: boolean;
  }): string => {
    const queueItemId = args.id?.trim() || randomUUID();
    const timestamp = nowIso();
    const existing = args.id ? loadQueueItemRow(queueItemId) : null;
    const title = `${args.rule.name} · ${args.rule.mode}`;
    if (existing) {
      db.run(
        `
          update automation_queue_items
          set run_id = ?, queue_status = ?, summary = ?, severity_summary = ?, confidence_json = ?,
              spend_usd = ?, verification_required = ?, updated_at = ?
          where id = ? and project_id = ?
        `,
        [
          args.runId,
          args.queueStatus,
          args.summary,
          args.severitySummary ?? null,
          args.confidence ? JSON.stringify(args.confidence) : null,
          args.spendUsd ?? existing.spend_usd ?? 0,
          args.verificationRequired ? 1 : 0,
          timestamp,
          queueItemId,
          projectId,
        ]
      );
    } else {
      db.run(
        `
          insert into automation_queue_items(
            id, project_id, automation_id, run_id, position, title, mode, queue_status, trigger_type, summary,
            severity_summary, confidence_json, file_count, spend_usd, verification_required, suggested_actions_json,
            created_at, updated_at
          ) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?)
        `,
        [
          queueItemId,
          projectId,
          args.rule.id,
          args.runId,
          getNextNightShiftPosition(),
          title,
          args.rule.mode,
          args.queueStatus,
          args.triggerType,
          args.summary,
          args.severitySummary ?? null,
          args.confidence ? JSON.stringify(args.confidence) : null,
          args.spendUsd ?? 0,
          args.verificationRequired ? 1 : 0,
          JSON.stringify([args.rule.outputs.disposition]),
          timestamp,
          timestamp,
        ]
      );
    }
    return queueItemId;
  };

  const updateQueueItemStatus = (queueItemId: string, queueStatus: AutomationRunQueueStatus) => {
    db.run(
      `update automation_queue_items set queue_status = ?, updated_at = ? where id = ? and project_id = ?`,
      [queueStatus, nowIso(), queueItemId, projectId]
    );
  };

  /**
   * A rule's own instructions for its agent, wherever it runs: its header,
   * the run's `context` lines, its prompt (after the untrusted-webhook notice
   * when `webhookNotice`) or its mode's default, and its output lines. A run
   * here (`buildAutomationPrompt`) and a rule compiled for ADE Cloud
   * (`cloudHomeSpec`) both say it with these lines.
   */
  const ruleInstructionLines = (args: {
    rule: AutomationRule;
    reviewProfile: string;
    context?: string[];
    promptText: string | null;
    webhookNotice?: boolean;
  }): string[] => {
    const lines: string[] = [
      `Automation rule: ${args.rule.name}`,
      `Mode: ${args.rule.mode}`,
      `Review profile: ${args.reviewProfile}`,
      `Executor: ${args.rule.executor.mode}`,
      ...(args.context ?? []),
    ];
    if (args.promptText != null) {
      if (args.webhookNotice) lines.push("", WEBHOOK_UNTRUSTED_NOTICE);
      lines.push("", args.promptText);
    } else if (args.rule.mode === "review") {
      lines.push("", "Review the latest relevant changes, surface only high-signal findings, and summarize merge readiness.");
    } else if (args.rule.mode === "fix") {
      lines.push("", "Investigate the triggered issue, prepare a fix plan, implement when safe, and leave a concise artifact trail.");
    } else {
      lines.push("", "Monitor the triggered state, summarize notable deltas, and report only meaningful deviations.");
    }
    lines.push("", `Output mode: ${args.rule.outputs.disposition}`);
    if (requiresPublishGate(args.rule)) {
      lines.push("Publish-capable tools are intentionally withheld for this phase. Produce a proposed outcome and wait for queue acceptance before any external side effects.");
    } else if (args.rule.verification.verifyBeforePublish) {
      lines.push("Do not publish external side effects. This rule is running in dry-run verification mode.");
    }
    return lines;
  };

  const buildAutomationPrompt = (args: {
    rule: AutomationRule;
    trigger: TriggerContext;
    executionLaneId?: string | null;
  }): string => {
    const laneId = args.executionLaneId ?? args.trigger.laneId ?? null;
    const lines: string[] = [`Trigger: ${args.trigger.triggerType}`];
    if (args.trigger.commitSha) lines.push(`Commit SHA: ${args.trigger.commitSha}`);
    if (laneId) lines.push(`Lane ID: ${laneId}`);
    if (args.trigger.eventName) lines.push(`Event: ${args.trigger.eventName}`);
    if (args.trigger.summary) lines.push(`Ingress summary: ${args.trigger.summary}`);
    if (args.trigger.linearAgent) {
      const agent = args.trigger.linearAgent;
      lines.push(
        "",
        agent.commentBody
          ? `${agent.creatorName ?? "Someone"} mentioned you (the ${BRAND.NAME} agent) in Linear:`
          : `${agent.creatorName ?? "Someone"} delegated this Linear issue to you (the ${BRAND.NAME} agent).`,
      );
      if (agent.commentBody) lines.push("", agent.commentBody.trim());
      if (agent.promptContext?.trim()) lines.push("", "Linear context:", agent.promptContext.trim());
      lines.push(
        "",
        "Your progress is shown to them live in Linear. When you need a decision, ask it as a question; they answer in Linear.",
        "Your final message is posted to Linear as your reply. Do not post it again with `ade linear comment`.",
      );
    }
    // Substitute `{{trigger.*}}` placeholders inside the user-authored prompt
    // (same mechanism used for ade-action args) so rules like
    // "Triage issue #{{trigger.issue.number}} by {{trigger.issue.author}}"
    // reach the agent with real values.
    const interpolated = args.rule.prompt?.trim() ? resolvePlaceholders(args.rule.prompt, args.trigger) : null;
    const promptText = interpolated == null ? null : typeof interpolated === "string" ? interpolated.trim() : args.rule.prompt!.trim();
    return ruleInstructionLines({
      rule: args.rule,
      reviewProfile: args.trigger.reviewProfileOverride ?? args.rule.reviewProfile,
      context: lines,
      promptText,
      webhookNotice: isWebhookTrigger(args.trigger),
    }).join("\n");
  };

  const runCommand = async (args: { command: string; cwd: string; timeoutMs: number }): Promise<{ output: string; exitCode: number | null }> => {
    const startedAt = Date.now();
    const shellFile = process.platform === "win32" ? (process.env.ComSpec?.trim() || "cmd.exe") : "sh";
    // cmd.exe gets the command as typed, as Node's own `shell: true` passes it: `/s /c "<command>"`
    // with verbatim arguments. Without that, Node escapes each `"` as `\"`, which cmd.exe does not
    // read, so a command with a quoted path or argument fails.
    const shellArgs = process.platform === "win32" ? ["/d", "/s", "/c", `"${args.command}"`] : ["-lc", args.command];
    const child = spawn(shellFile, shellArgs, {
      cwd: args.cwd,
      env: process.env,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
      windowsVerbatimArguments: process.platform === "win32",
    });
    let stdout = "";
    let stderr = "";
    const MAX = 80_000;
    const onChunk = (chunk: unknown, target: "stdout" | "stderr") => {
      const text = typeof chunk === "string" ? chunk : Buffer.isBuffer(chunk) ? chunk.toString("utf8") : "";
      if (!text) return;
      if (target === "stdout") stdout = clampText(stdout + text, MAX);
      else stderr = clampText(stderr + text, MAX);
    };
    child.stdout?.on("data", (chunk) => onChunk(chunk, "stdout"));
    child.stderr?.on("data", (chunk) => onChunk(chunk, "stderr"));
    const timeoutMs = Math.max(1000, args.timeoutMs);
    const exitCode = await new Promise<number | null>((resolve, reject) => {
      let settled = false;
      const timer = setTimeout(() => {
        terminateProcessTree(child, "SIGKILL");
        settled = true;
        reject(new Error(`Command timed out after ${timeoutMs}ms`));
      }, timeoutMs);
      child.on("error", (error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(error);
      });
      child.on("close", (code) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(code);
      });
    });
    const durationMs = Date.now() - startedAt;
    const output = `${stdout}${stderr ? `\n[stderr]\n${stderr}` : ""}`.trim();
    return {
      output: clampText(`${output}\n\n(duration ${durationMs}ms)`, MAX),
      exitCode
    };
  };

  /**
   * How many times a one-shot rule has run. Kept in `kv` rather than derived
   * from `automation_runs` so run-history pruning cannot reset a rule's
   * attempt budget. Only one-shot rules are counted, so ordinary automations
   * pay nothing for this.
   */
  const runCountKey = (ruleId: string): string => `automations.run-count.v1:${projectId}:${ruleId}`;

  const readRunCount = (ruleId: string): number => {
    const row = db.get<{ value: string }>(`select value from kv where key = ? limit 1`, [runCountKey(ruleId)]);
    const value = Number.parseInt(row?.value ?? "0", 10);
    return Number.isFinite(value) && value > 0 ? value : 0;
  };

  /**
   * `carried` is the count the previous home had, written onto the rule's
   * home when it moved here, so a run limit holds across a change of home.
   */
  const bumpRunCount = (ruleId: string, carried = 0): number => {
    const key = runCountKey(ruleId);
    const previous = Math.max(readRunCount(ruleId), carried);
    const next = previous + 1;
    db.run(
      `insert into kv(key, value) values (?, ?) on conflict(key) do update set value = excluded.value`,
      [key, String(next)],
    );
    return next;
  };

  const clearRunCount = (ruleId: string): void => {
    try {
      db.run(`delete from kv where key = ?`, [runCountKey(ruleId)]);
    } catch {
      // A stale counter only shortens a future rule's budget; never fail a
      // delete over it.
    }
  };

  /**
   * Hand an unspent attempt back.
   *
   * Compare-and-set against the value this reservation bumped TO, never a blind
   * decrement: another trigger may have reserved in between, and refunding its
   * attempt instead of ours is how a ceiling silently grows.
   */
  const releaseRunCount = (ruleId: string, reservedCount: number): void => {
    if (reservedCount <= 0) return;
    try {
      db.run(
        `update kv set value = ? where key = ? and value = ?`,
        [String(reservedCount - 1), runCountKey(ruleId), String(reservedCount)],
      );
    } catch {
      // A counter left high only shortens this rule's own budget, which is the
      // safe direction; never fail a run over the refund.
    }
  };

  /**
   * Park the counter exactly at the ceiling.
   *
   * Used for the two cases that must not keep climbing: a denied reservation
   * (the attempt was never spent) and a retired rule that could not be deleted
   * because it is shared. Both are "this rule is finished" — the counter is the
   * gate that keeps saying so, so it has to stop growing rather than run away.
   */
  const pinRunCountToCap = (ruleId: string, maxRuns: number): void => {
    try {
      db.run(
        `insert into kv(key, value) values (?, ?) on conflict(key) do update set value = excluded.value`,
        [runCountKey(ruleId), String(maxRuns)],
      );
    } catch {
      // Same direction as above: a counter that stayed high still denies.
    }
  };

  /**
   * Chats a handoff rule created, so a rule can never be triggered by its own
   * output. Keyed by the NEW session id because that is what the later
   * `session.*` trigger carries, and kept in `kv` next to the run counters
   * because an unscoped rule outlives the process that created the chat.
   */
  const handoffOriginKey = (sessionId: string): string =>
    `automations.handoff-origin.v1:${projectId}:${sessionId}`;

  /**
   * Whether a rule listens for session events from ANY chat. That is the only
   * shape whose own handoff output can trigger it again: a rule pinned to one
   * session id never matches the chat the handoff created.
   */
  const listensToAnySession = (rule: AutomationRule): boolean =>
    rule.triggers.some((trigger) => trigger.type.startsWith("session.") && !trimToNull(trigger.sessionId));

  const recordHandoffOrigin = (ruleId: string, sessionId: string): void => {
    try {
      db.run(
        `insert into kv(key, value) values (?, ?) on conflict(key) do update set value = excluded.value`,
        [handoffOriginKey(sessionId), ruleId],
      );
    } catch (error) {
      // The rule still has its `maxRuns` ceiling; losing the marker only means
      // the chain spends attempts instead of being cut off at the first link.
      logger.warn("automations.handoff_origin.record_failed", {
        automationId: ruleId,
        sessionId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  };

  const ruleCreatedSession = (ruleId: string, sessionId: string): boolean => {
    try {
      const row = db.get<{ value: string }>(`select value from kv where key = ? limit 1`, [handoffOriginKey(sessionId)]);
      return row?.value === ruleId;
    } catch {
      return false;
    }
  };

  /**
   * One claimed attempt from a rule's budget, settled when the run ends.
   *
   * `settle` is idempotent and `release` only refunds a reservation nothing
   * settled, so the two can both be called on the same reservation — the run
   * paths settle in a `finally`, and `runRuleNow` releases afterwards to catch
   * the exits where the run never started at all.
   */
  type RunBudgetReservation = {
    settle: (outcome: { succeeded: boolean }) => void;
    release: () => void;
  };

  /** A rule with no budget pays nothing: no counter, no settle, no refund. */
  const UNBOUNDED_RUN_BUDGET: RunBudgetReservation = { settle: () => {}, release: () => {} };

  /**
   * How many runs this rule gets in total, or `null` when it is unbounded.
   * One-shot rules carry a default ceiling because their retries have to end
   * somewhere even when the user never picked a number.
   */
  const runBudgetCap = (rule: AutomationRule): number | null => {
    const configured = normalizeMaxRuns(rule.maxRuns);
    if (rule.oneShot !== true && configured === undefined) return null;
    return configured ?? ONE_SHOT_DEFAULT_MAX_RUNS;
  };

  /**
   * Claim one attempt from a rule's budget BEFORE the run starts, or refuse the
   * run when the budget is gone. Two independent bounds live here:
   *
   * - `oneShot`: the rule exists to get one job done, so it is deleted when
   *   that job SUCCEEDS — a failed run keeps it, and the failure stays in run
   *   history for the user to see.
   * - `maxRuns`: a hard ceiling on how many times the rule may run at all,
   *   success or failure. It is NOT gated on `oneShot`: the chat menu writes
   *   `maxRuns` on every auto-handoff rule including the unscoped "every chat"
   *   ones, and its Retries copy promises a bound, so the bound has to be real
   *   for a rule that keeps succeeding into a chat that ends the same way.
   *
   * The claim is what makes the ceiling real. Recording the attempt after the
   * run let two matching signals that arrived together both pass the check
   * before either was written, so a `maxRuns: 1` rule could create two chats
   * and two lanes; and it left a SHARED rule — which cannot be deleted — firing
   * forever, because deletion was the only thing that stopped dispatch. Now the
   * counter itself is the gate: a reservation past the ceiling is refused and
   * rolled straight back, so the count never climbs past `maxRuns` either.
   *
   * Returns `null` when the run must not start. The counter lives in `kv` (see
   * `runCountKey`) so pruning run history cannot hand a failing rule a fresh
   * budget.
   */
  const reserveRunBudget = (rule: AutomationRule): RunBudgetReservation | null => {
    const oneShot = rule.oneShot === true;
    const maxRuns = runBudgetCap(rule);
    if (maxRuns === null) return UNBOUNDED_RUN_BUDGET;
    let runCount: number;
    try {
      // A synced rule's count in the account covers its earlier homes.
      runCount = bumpRunCount(rule.id, ruleRunsHere(rule) ? rule.accountRunCount ?? 0 : 0);
    } catch (error) {
      // Without a trustworthy count we cannot bound the retries, so let the run
      // through and keep the rule rather than refuse work — or delete a rule —
      // on the strength of a counter we could not read.
      logger.warn("automations.rule_budget.run_count_failed", {
        automationId: rule.id,
        error: error instanceof Error ? error.message : String(error),
      });
      return UNBOUNDED_RUN_BUDGET;
    }
    if (runCount > maxRuns) {
      // The ceiling was spent before this trigger arrived. Give the attempt
      // straight back — a denied run must not move the counter — and refuse.
      pinRunCountToCap(rule.id, maxRuns);
      if (rule.home) projectConfigService.recordAutomationRunCount(rule.id, maxRuns);
      logger.info("automations.rule_budget.exhausted", {
        automationId: rule.id,
        runCount: maxRuns,
        maxRuns,
      });
      return null;
    }
    // The attempt counts on every computer from the moment it starts, so a
    // rule moved during a long run cannot start a second attempt on its new
    // home. A refunded attempt stays counted there: one fewer run, never more.
    if (rule.home) projectConfigService.recordAutomationRunCount(rule.id, runCount);
    let done = false;
    return {
      settle: (outcome) => {
        if (done) return;
        done = true;
        const retireForSuccess = oneShot && outcome.succeeded;
        if (!retireForSuccess && runCount < maxRuns) {
          logger.info("automations.rule_budget.retained", {
            automationId: rule.id,
            runCount,
            maxRuns,
            reason: outcome.succeeded ? "run-succeeded" : "run-failed",
          });
          return;
        }
        deleteRetiredRule(rule, {
          reason: retireForSuccess ? "succeeded" : "max-runs",
          runCount,
          maxRuns,
        });
      },
      release: () => {
        if (done) return;
        done = true;
        releaseRunCount(rule.id, runCount);
      },
    };
  };

  /**
   * Remove a rule that has spent its budget. The read of the config happens
   * immediately before the write and the rule is only removed when it is still
   * there, so a concurrent config write either already removed it (nothing to
   * do) or is preserved by re-reading the latest snapshot.
   *
   * A shared rule is never deleted — that boundary is `deleteRule`'s and it is
   * deliberate: `.ade/ade.yaml` belongs to the repo, not to this process. It
   * still has to STOP. Its counter is pinned at the ceiling instead, and
   * `reserveRunBudget` refuses every later trigger against it, so the rule goes
   * quiet at exactly the bound the user configured without this process
   * rewriting a shared file. It is retired, not deleted: a teammate who edits
   * the rule (or clears the counter with it) gets a working rule back.
   */
  const deleteRetiredRule = (
    rule: AutomationRule,
    context: { reason: "succeeded" | "max-runs"; runCount: number; maxRuns: number },
  ): void => {
    try {
      const snapshot = projectConfigService.get();
      const sharedAutomations = Array.isArray(snapshot.shared?.automations) ? snapshot.shared.automations : [];
      if (sharedAutomations.some((entry) => entry?.id === rule.id)) {
        pinRunCountToCap(rule.id, context.maxRuns);
        logger.warn("automations.rule_budget.shared_rule_retired", {
          automationId: rule.id,
          reason: context.reason,
          runCount: context.runCount,
          maxRuns: context.maxRuns,
        });
        return;
      }
      let deleted: boolean;
      try {
        deleted = projectConfigService.deleteAutomationRule(rule.id).deleted;
      } catch (error) {
        // The account refused the delete (signed out). Keep the bound the
        // user set anyway: the rule stays, but refuses every later trigger.
        pinRunCountToCap(rule.id, context.maxRuns);
        throw error;
      }
      if (!deleted) return;
      clearRunCount(rule.id);
      syncFromConfig();
      logger.info("automations.rule_budget.deleted", {
        automationId: rule.id,
        reason: context.reason,
        runCount: context.runCount,
        maxRuns: context.maxRuns,
      });
      emit({ type: "runs-updated", automationId: rule.id });
    } catch (error) {
      logger.warn("automations.rule_budget.delete_failed", {
        automationId: rule.id,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  };

  const trimToNull = (value: unknown): string | null => {
    if (typeof value !== "string") return null;
    const trimmed = value.trim();
    return trimmed.length ? trimmed : null;
  };

  const getConfiguredTargetLaneId = (rule: AutomationRule, action?: AutomationAction | null): string | null => {
    return trimToNull(action?.targetLaneId) ?? trimToNull(rule.execution?.targetLaneId);
  };

  const missingTriggerLaneMessage = (trigger: Pick<TriggerContext, "triggerType">): string =>
    trigger.triggerType === "manual"
      ? "This automation requires a lane when triggered manually. Pass laneId / --lane."
      : "This automation requires the trigger payload to include a laneId.";

  const dispatchAdeAction = async (
    config: RunAdeActionConfig,
    trigger: TriggerContext,
    /** The rule is the only stable identity an unattended action has; it is
     * what `scopeAutomationAdeActionArgs` hands the domain in place of a chat. */
    ruleId: string,
    /** The step's stop-after limit, for a step that waits on a CLI's turn. */
    limits?: AutomationAgentLimits | null,
  ): Promise<Pick<AutomationActionOutcome, "status" | "output" | "heldForMovedChat">> => {
    if (!adeActionRegistryRef) {
      return { status: "failed", output: `${BRAND.NAME} action registry is not available in this process.` };
    }
    const domain = (config.domain ?? "").trim();
    const actionName = (config.action ?? "").trim();
    if (!domain || !actionName) {
      return { status: "failed", output: "ade-action requires both 'domain' and 'action'." };
    }
    if (!adeActionRegistryRef.isAllowed(domain, actionName)) {
      return { status: "failed", output: `Action '${domain}.${actionName}' is not in the ${BRAND.NAME} action registry.` };
    }
    const service = adeActionRegistryRef.getService(domain);
    if (!service) {
      return { status: "failed", output: `Service for domain '${domain}' is not available in this process.` };
    }
    const fn = service[actionName];
    if (typeof fn !== "function") {
      return { status: "failed", output: `Action '${domain}.${actionName}' is not callable on the resolved service.` };
    }

    // Resolve placeholders in args + any explicit `resolvers` map. A
    // notification link whose `{{run.*}}` value the run never filled resolves
    // to an empty id; the action leaves it off and names it in `linkSkipped`.
    const resolvedArgs = resolvePlaceholders(config.args ?? {}, trigger);
    if (
      trigger.test && domain === "attention" && actionName === "sendNotification"
      && isRecord(resolvedArgs) && typeof resolvedArgs.title === "string"
    ) {
      resolvedArgs.title = testNotificationTitle(resolvedArgs.title);
    }
    if (config.resolvers && typeof resolvedArgs === "object" && resolvedArgs !== null && !Array.isArray(resolvedArgs)) {
      for (const [key, pathExpr] of Object.entries(config.resolvers)) {
        const value = readTriggerPath(trigger, pathExpr);
        if (value !== undefined) {
          (resolvedArgs as Record<string, unknown>)[key] = value;
        }
      }
    }

    // A step that starts or prompts an agent CLI is done when the CLI's turn
    // is, not when its terminal opens. `waitForTurn: false` keeps the old
    // fire-and-forget step (a CLI meant to keep running on its own).
    // A terminal created with no first message starts no turn to wait for.
    const startsCliTurn = CLI_TURN_ADE_ACTIONS.has(`${domain}.${actionName}`)
      && !(domain === "pty" && actionName === "create"
        && !(isRecord(resolvedArgs) && typeof resolvedArgs.initialInput === "string" && resolvedArgs.initialInput.trim()));
    let waitForCliTurn = startsCliTurn;
    if (startsCliTurn && isRecord(resolvedArgs) && "waitForTurn" in resolvedArgs) {
      waitForCliTurn = resolvedArgs.waitForTurn !== false;
      delete resolvedArgs.waitForTurn;
    }

    try {
      scopeAutomationAdeActionArgs(domain, resolvedArgs, ruleId, actionName);
      const callable = fn as (...a: unknown[]) => unknown;
      const result = Array.isArray(resolvedArgs)
        ? await callable(...resolvedArgs)
        : await callable(resolvedArgs);
      const cliSessionId = waitForCliTurn ? cliSessionIdOfActionResult(result, resolvedArgs) : null;
      if (cliSessionId && agentChatServiceRef?.waitForCliTurn) {
        const turn = await agentChatServiceRef.waitForCliTurn({
          sessionId: cliSessionId,
          timeoutMs: agentTurnLimits(limits).timeoutMs,
        }).catch((error: unknown) => {
          // Not an agent CLI (a plain shell): the step stays what it was.
          if (error instanceof Error && /not a tracked agent CLI/.test(error.message)) return null;
          throw error;
        });
        if (turn) {
          const header = `CLI session ${cliSessionId}`;
          return turn.status === "completed"
            ? { status: "succeeded", output: `${header} finished its turn.\n${turn.output}` }
            : { status: "failed", output: `${header}: ${turn.output}` };
        }
      }
      let output: string;
      try {
        output = result === undefined ? "" : typeof result === "string" ? result : JSON.stringify(result);
      } catch {
        output = String(result);
      }
      return { status: "succeeded", output };
    } catch (error) {
      // The chat continues on another machine: the step is held, and the run
      // history says why. It never counts as the one job a one-shot rule did.
      if (isMovedAwayChatError(error)) return { status: "skipped", output: error.message, heldForMovedChat: true };
      return {
        status: "failed",
        output: error instanceof Error ? error.message : String(error),
      };
    }
  };

  const runLegacyAction = async (
    rule: AutomationRule,
    action: AutomationAction,
    trigger: TriggerContext,
    runId: string,
  ): Promise<AutomationActionOutcome> => {
    const raw = (action.condition ?? "").trim();
    if (raw === "false") return { status: "skipped", output: "Condition evaluated false." };
    if (raw === "provider-enabled" && (projectConfigService.get().effective.providerMode ?? "guest") === "guest") {
      return { status: "skipped", output: "Provider mode disabled." };
    }
    if (trigger.test?.mode === "safe") {
      const heldBack = safeTestHoldsBack(action);
      if (heldBack) return { status: "skipped", output: describeHeldBackStep(action, trigger, heldBack, resolvePlaceholders) };
    }
    if (action.type === "predict-conflicts") {
      if (!conflictService) throw new Error("Conflict service unavailable");
      const laneId = requiresTriggerLane(rule) || createsLaneForRun(rule)
        ? await resolveExecutionLaneId(rule, trigger, action, runId)
        : getConfiguredTargetLaneId(rule, action) ?? trigger.laneId;
      await conflictService.runPrediction(laneId ? { laneId } : {});
      return { status: "succeeded" };
    }
    if (action.type === "create-lane") {
      const fallbackName = trigger.issue?.title ?? trigger.pr?.title ?? trigger.summary ?? rule.name;
      const rendered = resolveLaneNameTemplate(action.laneNameTemplate, trigger, rule.name);
      const renderedClean = rendered && !/\{\{[^}]+\}\}/.test(rendered) ? rendered : "";
      const laneName = renderedClean || fallbackName;
      if (!laneName.trim()) {
        return { status: "failed", output: "create-lane action requires a lane name." };
      }
      const description = resolveTemplateString(action.laneDescriptionTemplate, trigger)
        || [
          trigger.issue ? `GitHub issue #${trigger.issue.number}` : null,
          trigger.issue?.url ?? trigger.pr?.url ?? null,
          trigger.summary ?? null,
        ].filter(Boolean).join("\n");
      // Starts the way the project's new-lane defaults say.
      const lane = await laneService.create(
        { name: laneName, description, createdBy: { kind: "automation", label: rule.name } },
        { origin: "automation" },
      );
      trigger.laneId = lane.id;
      trigger.laneName = lane.name;
      trigger.branch = lane.branchRef;
      trigger.test?.lanes.push({ id: lane.id, name: lane.name });
      return {
        status: "succeeded",
        output: JSON.stringify({
          laneId: lane.id,
          laneName: lane.name,
          branchRef: lane.branchRef,
        }),
      };
    }
    if (action.type === "delete-lane") {
      const laneId = getConfiguredTargetLaneId(rule, action)
        ?? loadLaneSetupLaneId(runId)
        ?? trimToNull(trigger.laneId);
      if (!laneId) {
        return {
          status: "failed",
          output: trigger.triggerType === "manual"
            ? "No lane to delete. This step deletes the lane its trigger names; pick a lane when you run it by hand, or set a target lane on the step."
            : "No lane to delete. The trigger named no lane, and the step sets no target lane and follows no create-lane step.",
        };
      }
      if (trigger.test?.mode === "safe" && !trigger.test.lanes.some((lane) => lane.id === laneId)) {
        return { status: "skipped", output: `Test: would delete lane ${laneId}. A safe test deletes only lanes it made.` };
      }
      const afterMinutes = Number(action.afterMinutes ?? 0);
      const options = normalizeLaneDeleteOptions(action.laneDeleteOptions);
      if (!Number.isFinite(afterMinutes) || afterMinutes < 0) {
        return { status: "failed", output: "delete-lane afterMinutes must be a finite number greater than or equal to zero." };
      }
      if (Number.isFinite(afterMinutes) && afterMinutes > 0) {
        const cleanup = scheduleLaneCleanup({
          ruleId: rule.id,
          runId,
          laneId,
          afterMinutes,
          options,
        });
        return {
          status: "succeeded",
          output: JSON.stringify({
            status: "scheduled",
            cleanupId: cleanup.id,
            laneId,
            dueAt: cleanup.dueAt,
          }),
        };
      }
      await laneService.delete({ laneId, ...options });
      return {
        status: "succeeded",
        output: JSON.stringify({ status: "deleted", laneId }),
      };
    }
    if (action.type === "run-tests") {
      const suiteId = (action.suiteId ?? "").trim();
      if (!suiteId) throw new Error("run-tests requires suiteId");
      if (!testService) throw new Error("Test service unavailable");
      const activeLanes = await laneService.list({ includeArchived: false });
      const configuredLaneId = getConfiguredTargetLaneId(rule, action);
      const laneId = requiresTriggerLane(rule) || createsLaneForRun(rule)
        ? await resolveExecutionLaneId(rule, trigger, action, runId)
        : configuredLaneId
          ?? trigger.laneId
          ?? activeLanes.find((lane) => lane.laneType === "primary")?.id
          ?? activeLanes[0]?.id
          ?? null;
      if (!laneId) throw new Error("No lane available to run tests");
      await testService.run({ laneId, suiteId });
      return { status: "succeeded" };
    }
    if (action.type === "ade-action") {
      const config = action.adeAction;
      if (!config) {
        return { status: "failed", output: "ade-action action is missing adeAction config." };
      }
      return await dispatchAdeAction(config, trigger, rule.id, action);
    }
    if (action.type === "handoff") {
      // Same call the ADE action registry allowlists as `chat.handoffSession`;
      // the registry's `chat` domain service is this very agentChatService.
      if (!agentChatServiceRef) {
        return { status: "failed", output: "Agent chat service is unavailable." };
      }
      const sourceSessionId = trimToNull(trigger.session?.sessionId) ?? trimToNull(trigger.sessionId);
      if (!sourceSessionId) {
        return { status: "failed", output: "handoff requires a trigger that carries a chat session id." };
      }
      const targetModelId = trimToNull(action.targetModelId);
      if (!targetModelId) {
        return { status: "failed", output: "handoff requires targetModelId." };
      }
      const mode = action.handoffMode === "fork" ? "fork" : "brief";
      // Hand-edited configs never pass through the draft normalizer, so the
      // same coherence check runs here rather than failing inside the chat
      // service with a less specific message.
      const laneTargetError = validateHandoffLaneTarget(action);
      if (laneTargetError) {
        return { status: "failed", output: laneTargetError };
      }
      const rendered = resolvePlaceholders(action.promptTemplate ?? "", trigger);
      const handoffNote = typeof rendered === "string" ? rendered.trim() : "";
      let targetLaneId: string | null = null;
      let createdLaneName: string | null = null;
      // Only set when THIS branch created the lane, so the compensating delete
      // below can never touch a lane the user chose.
      let createdLaneId: string | null = null;
      // `createLaneForRun` threads the new lane onto the SHARED trigger so a
      // later step in the chain targets it. Deleting the lane has to put those
      // back too, or a `continueOnFailure` / `alwaysRun` step resolves its
      // default lane to one that no longer exists.
      const triggerLaneBeforeCreate = {
        laneId: trigger.laneId,
        laneName: trigger.laneName,
        branch: trigger.branch,
      };
      if (mode === "fork") {
        // A fork's provider transcript is keyed to the source lane worktree, so
        // main never steers it — `handoffSession` resolves the source lane and
        // rejects anything else. The normalizer already forbids a non-"same"
        // targetLaneMode here.
        targetLaneId = null;
      } else if ((action.targetLaneMode ?? "same") === "explicit") {
        targetLaneId = trimToNull(action.targetLaneId);
      } else if (action.targetLaneMode === "new") {
        try {
          // One creation path: the same helper `execution.laneMode: "create"`
          // uses, so template resolution and name-collision suffixes behave
          // identically. It also threads the new lane onto the trigger, so any
          // later step in the chain targets it.
          const created = await createLaneForRun(rule, trigger, {
            template: action.laneNameTemplate,
            // The chat's stored title is the readable label for this rule; it
            // survives the chat being deleted.
            fallbackName: rule.scope?.sessionTitle,
          });
          targetLaneId = created.laneId;
          createdLaneName = created.laneName;
          createdLaneId = created.laneId;
        } catch (error) {
          return {
            status: "failed",
            output: `handoff could not create a lane: ${error instanceof Error ? error.message : String(error)}`,
          };
        }
      } else {
        // "same": for a session trigger this IS the source chat's lane, and it
        // matches how every other action falls back to the trigger lane. When
        // the trigger carries none, `handoffSession` resolves it from the
        // source session.
        targetLaneId = trimToNull(trigger.laneId);
      }
      try {
        const result = await agentChatServiceRef.handoffSession({
          sourceSessionId,
          targetModelId: targetModelId as ModelId,
          mode,
          ...(targetLaneId ? { targetLaneId } : {}),
          ...(handoffNote ? { handoffNote } : {}),
          ...(action.reasoningEffort !== undefined ? { reasoningEffort: action.reasoningEffort } : {}),
        });
        const newSessionId = result.session.id;
        // Surface the new chat on the run itself so history links to it.
        updateRun(runId, { chat_session_id: newSessionId });
        // A rule that listens to every chat would otherwise hear its own
        // handoff end and hand THAT chat off in turn — an unbounded chain of
        // chats, and of lanes when `targetLaneMode` is "new". Remember who
        // made this chat so `dispatchTrigger` can refuse the second link.
        if (listensToAnySession(rule)) {
          recordHandoffOrigin(rule.id, newSessionId);
        }
        return {
          status: "succeeded",
          handoffSessionId: newSessionId,
          output: JSON.stringify({
            sessionId: newSessionId,
            sourceSessionId,
            mode,
            targetModelId,
            targetLaneMode: action.targetLaneMode ?? "same",
            laneId: result.session.laneId ?? null,
            ...(createdLaneName ? { createdLaneName } : {}),
            usedFallbackSummary: result.usedFallbackSummary,
          }),
        };
      } catch (error) {
        // The lane above was created FOR this handoff. If the handoff never
        // happened, the lane is an empty artefact of a failure — and a rule
        // with a retry budget would leave one behind per attempt. Compensate:
        // lane creation and the handoff are one operation, so unwind the half
        // that landed. Only the lane this branch just made is ever removed;
        // an "explicit" or "same" target is the user's lane and is left alone.
        if (createdLaneId) {
          // Undo the trigger mutation first, so a cleanup that itself fails
          // still leaves the chain pointing at the lane it had before.
          trigger.laneId = triggerLaneBeforeCreate.laneId;
          trigger.laneName = triggerLaneBeforeCreate.laneName;
          trigger.branch = triggerLaneBeforeCreate.branch;
          try {
            await laneService.delete({ laneId: createdLaneId });
          } catch (cleanupError) {
            // A failed cleanup must not replace the real failure below: the
            // handoff error is what the user needs to see. Record the orphan
            // so it is findable rather than silent.
            logger.warn("automations.handoff.orphan_lane_kept", {
              automationId: rule.id,
              laneId: createdLaneId,
              error: cleanupError instanceof Error ? cleanupError.message : String(cleanupError),
            });
          }
        }
        return { status: "failed", output: error instanceof Error ? error.message : String(error) };
      }
    }
    if (action.type === "agent-session") {
      // Spawn a scoped agent chat session as one step in a built-in chain.
      // The prompt on the action wins over the rule-level prompt; placeholders
      // inside the prompt are substituted the same way buildAutomationPrompt does.
      if (!agentChatServiceRef) {
        return { status: "failed", output: "Agent chat service is unavailable." };
      }
      const laneId = await resolveExecutionLaneId(rule, trigger, action, runId);
      if (!laneId) {
        return { status: "failed", output: "No lane is available for this automation run." };
      }
      const rawPrompt = (action.prompt ?? rule.prompt ?? "").trim();
      if (!rawPrompt) {
        return { status: "failed", output: "agent-session action requires a prompt." };
      }
      const interpolated = resolvePlaceholders(rawPrompt, trigger);
      const filledPrompt = typeof interpolated === "string" ? interpolated : rawPrompt;
      const promptText = withSafeTestNotice(
        isWebhookTrigger(trigger) ? `${WEBHOOK_UNTRUSTED_NOTICE}\n\n${filledPrompt}` : filledPrompt,
        trigger,
      );
      const { modelId, modelDescriptor, providerGroup } = resolveAutomationModelDescriptor(rule, action);
      const resolvedChat = resolveChatProviderForDescriptor(modelDescriptor);
      const fastMode = action.fastMode === true
        && modelSupportsFastMode(modelDescriptor);
      const permissionConfig = buildPermissionConfig(rule, { publishPhase: false }, action);
      const permissionMode = resolveProviderPermissionMode(providerGroup, permissionConfig);
      const reasoningEffort = action.modelConfig?.thinkingLevel
        ?? rule.execution?.session?.reasoningEffort
        ?? rule.modelConfig?.thinkingLevel
        ?? null;
      try {
        const session = await agentChatServiceRef.createSession({
          laneId,
          provider: resolvedChat.provider,
          model: resolvedChat.model,
          modelId,
          sessionProfile: "workflow",
          reasoningEffort,
          permissionMode,
          ...(fastMode ? { fastMode: true } : {}),
          ...(providerGroup === "cursor" ? { cursorModeId: cursorModeIdForPermissionMode(permissionMode) } : {}),
          ...(providerGroup === "codex" && permissionConfig.providers?.codexSandbox
            ? { codexSandbox: permissionConfig.providers.codexSandbox }
            : {}),
          surface: "automation",
          automationId: rule.id,
          automationRunId: runId,
        });
        updateRun(runId, { chat_session_id: session.id });
        // Later steps can open this chat (`{{run.chatSessionId}}`).
        trigger.run = { ...trigger.run, id: trigger.run?.id ?? runId, chatSessionId: session.id, laneId };
        const result = await agentChatServiceRef.runSessionTurn({
          sessionId: session.id,
          text: promptText,
          displayText: action.sessionTitle?.trim() || promptText,
          metadata: { automationRun: { automationId: rule.id, runId, name: rule.name } },
          reasoningEffort,
          ...agentTurnLimits(action),
        });
        const unfinished = unfinishedAgentTurn(result);
        if (unfinished) return { status: "failed", ...unfinished };
        const output = result.outputText?.trim()
          ? result.outputText
          : `Agent session ${session.id} completed.`;
        return { status: "succeeded", output };
      } catch (err) {
        return {
          status: "failed",
          output: err instanceof Error ? err.message : String(err),
          // The chat was ended or deleted; a retry would start a new agent.
          ...(err instanceof SessionTurnAbandonedError ? { retryable: false as const } : {}),
        };
      }
    }
    if (action.type === "run-command") {
      const command = (action.command ?? "").trim();
      if (!command) throw new Error("run-command requires command");
      const laneId = requiresTriggerLane(rule) || createsLaneForRun(rule)
        ? await resolveExecutionLaneId(rule, trigger, action, runId)
        : getConfiguredTargetLaneId(rule, action) ?? trigger.laneId;
      const baseCwd = laneId ? laneService.getLaneWorktreePath(laneId) : projectRoot;
      const configuredCwd = (action.cwd ?? "").trim();
      const cwdCandidate = configuredCwd.length
        ? path.isAbsolute(configuredCwd)
          ? configuredCwd
          : path.resolve(baseCwd, configuredCwd)
        : baseCwd;
      let cwd: string;
      try {
        cwd = resolvePathWithinRoot(baseCwd, cwdCandidate, { allowMissing: true });
      } catch {
        throw new Error("Unsafe cwd: must stay inside the lane worktree or project root.");
      }
      try {
        if (!fs.statSync(cwd).isDirectory()) {
          throw new Error("Configured cwd is not a directory.");
        }
      } catch {
        throw new Error(`Configured cwd does not exist: ${configuredCwd || cwd}`);
      }
      const timeoutMs = normalizeRunCommandTimeoutMs(action.timeoutMs) ?? RUN_COMMAND_DEFAULT_TIMEOUT_MS;
      const { output, exitCode } = await runCommand({ command, cwd, timeoutMs });
      if (exitCode !== 0) {
        return {
          status: "failed",
          output: `${output}${output ? "\n" : ""}Command exited with code ${exitCode}`,
        };
      }
      return { status: "succeeded", output };
    }
    return { status: "skipped", output: `Unknown action type '${action.type}'` };
  };

  const runLegacyRule = async (
    rule: AutomationRule,
    trigger: TriggerContext,
    budget: RunBudgetReservation,
  ): Promise<AutomationRun> => {
    const actions = rule.execution?.kind === "built-in"
      ? rule.execution.builtIn?.actions ?? []
      : rule.legacy?.actions ?? [];
    const confidence = computeConfidence(rule);
    const run = insertRun({
      rule,
      trigger,
      actionsTotal: actions.length,
      queueStatus: "pending-review",
      confidence,
      summary: summarizeLegacyActions(actions),
    });
    let completed = 0;
    let runStatus: AutomationRunStatus = "succeeded";
    let runError: string | null = null;
    let aborting = false;
    let finalQueueStatus: AutomationRunQueueStatus = "pending-review";
    // Carried onto `runs-updated` so the renderer can build its own
    // HandoffLaunchJob for the chat this run just created.
    let handoffSessionId: string | null = null;
    let heldForMovedChat = false;
    let completedActionBeforeOrAfterHold = false;
    try {
      // On ADE Cloud the run's lane comes first, alone on its own computer;
      // the steps after it (ADE actions) run here. No lane, no steps.
      if (automationCloudTarget(rule.execution) && resolveExecutionKind(rule) === "built-in") {
        try {
          const started = await startRunOnAdeCloud({ rule, trigger, runId: run.id, chat: null });
          trigger.laneName = started.laneName;
          // Later steps name the run's lane, which lives on that computer.
          trigger.run = { ...trigger.run, id: trigger.run?.id ?? run.id, laneName: started.laneName, laneElsewhere: true };
        } catch (error) {
          runStatus = "failed";
          runError = error instanceof Error ? error.message : String(error);
          aborting = true;
        }
      }
      for (let index = 0; index < actions.length; index += 1) {
        const action = actions[index]!;
        if (aborting && action.alwaysRun !== true) continue;
        const actionId = insertAction(run.id, index, action.type);
        let lastOutput: string | null = null;
        try {
          const maxRetry = Number.isFinite(action.retry) ? Math.max(0, Math.min(5, Math.floor(action.retry ?? 0))) : 0;
          for (let attempt = 0; attempt <= maxRetry; attempt += 1) {
            try {
              const result = await runLegacyAction(rule, action, trigger, run.id);
              lastOutput = result.output ?? null;
              if (result.handoffSessionId) handoffSessionId = result.handoffSessionId;
              if (result.heldForMovedChat) heldForMovedChat = true;
              if (result.status === "succeeded") completedActionBeforeOrAfterHold = true;
              if (result.status === "failed") {
                const message = result.output ?? "Action failed";
                throw result.retryable === false ? new NonRetryableActionError(message) : new Error(message);
              }
              finishAction({ id: actionId, status: result.status, output: result.output ?? null });
              break;
            } catch (error) {
              if (attempt >= maxRetry || error instanceof NonRetryableActionError) throw error;
              await new Promise((resolve) => setTimeout(resolve, 400 * Math.pow(2, attempt)));
            }
          }
          completed += 1;
          updateRun(run.id, { actions_completed: completed });
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          finishAction({ id: actionId, status: "failed", errorMessage: message, output: lastOutput });
          completed += 1;
          updateRun(run.id, { actions_completed: completed });
          runStatus = "failed";
          runError = runError ?? message;
          if (!action.continueOnFailure) aborting = true;
        }
      }
    } finally {
      finalQueueStatus = deriveQueueStatus({
        current: "pending-review",
        runStatus,
        verificationRequired: requiresPublishGate(rule),
        mode: rule.mode,
        summary: runError,
      });
      updateRun(run.id, {
        ended_at: nowIso(),
        status: runStatus,
        error_message: runError,
        queue_status: finalQueueStatus,
      });
      emit({
        type: "runs-updated",
        automationId: rule.id,
        runId: run.id,
        ...(handoffSessionId ? { handoffSessionId } : {}),
      });
      if (heldForMovedChat && runStatus === "succeeded" && !completedActionBeforeOrAfterHold) {
        // A step was held because its chat continues on another machine: the
        // rule's job was not done, so the attempt goes back to the budget
        // rather than counting toward `maxRuns` (a one-shot rule would
        // otherwise be retired as "max-runs" without ever running). Once any
        // action has completed, keep the attempt spent: earlier work may have
        // had an outside effect even though the chat action was held.
        logger.info("automations.rule_budget.released_for_moved_chat", { automationId: rule.id, runId: run.id });
        budget.release();
      } else {
        budget.settle({ succeeded: runStatus === "succeeded" });
      }
    }
    return toRun(loadRunRow(run.id) ?? {
      id: run.id,
      automation_id: rule.id,
      chat_session_id: null,
      worker_run_id: null,
      worker_agent_id: null,
      queue_item_id: null,
      ingress_event_id: trigger.ingressEventId ?? null,
      trigger_type: trigger.triggerType,
      started_at: run.startedAt,
      ended_at: nowIso(),
      status: runStatus,
      execution_kind: resolveExecutionKind(rule),
      queue_status: finalQueueStatus,
      executor_mode: rule.executor.mode,
      actions_completed: completed,
      actions_total: actions.length,
      error_message: runError,
      verification_required: requiresPublishGate(rule) ? 1 : 0,
      spend_usd: 0,
      trigger_metadata: JSON.stringify(buildTriggerMetadata(trigger)),
      summary: summarizeLegacyActions(actions),
      confidence_json: JSON.stringify(confidence),
      billing_code: rule.billingCode,
    });
  };

  /**
   * Spawn a fresh lane for a single automation run. Resolves the user's
   * preset/template via {@link resolvePlaceholders}; if a sibling lane already
   * carries the same name, appends `#NN` (or short timestamp for non-issue
   * triggers); if that *still* collides, appends a 4-char random suffix.
   * Returns the new lane id. Throws on lane-service failure (caller marks
   * the run failed; no fallback to primary).
   */
  const createLaneForRun = async (
    rule: AutomationRule,
    trigger: TriggerContext,
    naming?: { template?: string; fallbackName?: string },
  ): Promise<{ laneId: string; laneName: string }> => {
    const preset = rule.execution?.laneNamePreset;
    const template = naming?.template?.trim()
      ? naming.template
      : preset && preset !== "custom"
        ? presetToTemplate(preset)
        : (rule.execution?.laneNameTemplate ?? "");
    const rendered = resolveLaneNameTemplate(template, trigger, rule.name);
    const fallbackName = naming?.fallbackName?.trim()
      || trigger.issue?.title
      || trigger.pr?.title
      || trigger.summary
      || rule.name;
    const baseName = (rendered && !/\{\{[^}]+\}\}/.test(rendered) ? rendered : "").trim() || fallbackName.trim();
    if (!baseName) {
      throw new Error("Lane name template resolved to an empty string.");
    }

    const existingLanes = await laneService.list({ includeArchived: false });
    const existingNames = new Set(existingLanes.map((lane: { name?: string | null }) => (lane.name ?? "").trim().toLowerCase()));

    let candidate = baseName;
    if (existingNames.has(candidate.toLowerCase())) {
      const issueOrPrNumber = trigger.issue?.number ?? trigger.pr?.number;
      const suffix = typeof issueOrPrNumber === "number"
        ? `#${issueOrPrNumber}`
        : new Date().toISOString().replace(/[-:T.Z]/g, "").slice(0, 12);
      candidate = `${baseName} (${suffix})`;
    }
    if (existingNames.has(candidate.toLowerCase())) {
      const random = randomUUID().replace(/-/g, "").slice(0, 4);
      candidate = `${baseName} (${random})`;
    }

    const description = [
      trigger.issue ? `GitHub issue #${trigger.issue.number}` : null,
      trigger.issue?.url ?? trigger.pr?.url ?? null,
      trigger.summary ?? null,
    ].filter(Boolean).join("\n");

    const lane = await laneService.create({
      name: candidate,
      description,
      createdBy: { kind: "automation", label: rule.name },
    }, { origin: "automation" });
    trigger.laneId = lane.id;
    trigger.laneName = lane.name;
    trigger.branch = lane.branchRef;
    trigger.test?.lanes.push({ id: lane.id, name: lane.name });
    return { laneId: lane.id, laneName: lane.name };
  };

  /** The `pr-branch` lane for this run; see `automationPrBranchLane.ts`. */
  const resolvePrBranchLaneForRun = async (
    rule: AutomationRule,
    trigger: TriggerContext,
  ): Promise<{ laneId: string; laneName: string }> => {
    const template = rule.execution?.laneNamePreset && rule.execution.laneNamePreset !== "custom"
      ? presetToTemplate(rule.execution.laneNamePreset)
      : rule.execution?.laneNameTemplate ?? "";
    const rendered = resolveLaneNameTemplate(template, trigger, rule.name);
    const triggerLaneId = trimToNull(trigger.laneId);
    const lane = await resolvePrBranchLane({
      pr: trigger.pr,
      triggerLane: triggerLaneId ? { id: triggerLaneId, name: trigger.laneName ?? triggerLaneId } : null,
      laneName: rendered && !/\{\{[^}]+\}\}/.test(rendered) ? rendered.trim() : "",
      prService: prServiceRef,
      listActiveLanes: () => laneService.list({ includeArchived: false }),
      advanceLaneToPrHead: (lane, prNumber) => advanceLaneToPrHead(laneService.getLaneWorktreePath(lane.id), lane.name, prNumber),
    });
    trigger.laneId = lane.id;
    trigger.laneName = lane.name;
    if (lane.branchRef) trigger.branch = lane.branchRef;
    return { laneId: lane.id, laneName: lane.name };
  };

  /**
   * The name of a run's lane on ADE Cloud, from the rule's naming. The new
   * computer holds no other lane, so no suffix is needed.
   */
  const cloudRunLaneName = (rule: AutomationRule, trigger: TriggerContext): string => {
    const preset = rule.execution?.laneNamePreset;
    const template = preset && preset !== "custom" ? presetToTemplate(preset) : rule.execution?.laneNameTemplate ?? "";
    const rendered = resolveLaneNameTemplate(template, trigger, rule.name);
    const name = (rendered && !/\{\{[^}]+\}\}/.test(rendered) ? rendered : "").trim()
      || trigger.issue?.title?.trim()
      || trigger.pr?.title?.trim()
      || trigger.summary?.trim()
      || rule.name;
    return name.slice(0, CLOUD_RUN_LANE_NAME_MAX);
  };

  /**
   * Makes a run's lane on its own new ADE Cloud computer (`cloud.lane_launch`)
   * and waits until it is ready there: the chat started (an agent rule) or
   * the lane set up (built-in steps). The run asks as an unattended agent, so
   * the person's agent limits answer for it. The run id is the launch id: a
   * run dispatched again follows the same launch, never a second computer.
   * Records a `lane-setup` row either way.
   */
  const startRunOnAdeCloud = async (args: {
    rule: AutomationRule;
    trigger: TriggerContext;
    runId: string;
    chat: ChatLaunchArgs["chat"] | null;
  }): Promise<{ launchId: string; laneName: string; machineName: string }> => {
    const execution = args.rule.execution;
    const target = automationCloudTarget(execution);
    if (!execution || !target) throw new Error(`This rule doesn't run on ${BRAND.CLOUD_NAME}.`);
    const problem = automationCloudProblem(execution);
    // The rule's own settings, with the sentence that fixes them.
    if (problem) throw new AdeExpectedError(problem, "user");
    const setupActionId = insertAction(args.runId, -1, "lane-setup");
    const fail = (message: string): never => {
      finishAction({ id: setupActionId, status: "failed", errorMessage: message });
      throw new Error(message);
    };
    const cloud = adeActionRegistryRef?.getService("cloud") ?? null;
    const launchAction = cloud?.lane_launch;
    const statusAction = cloud?.lane_launch_status;
    if (typeof launchAction !== "function" || typeof statusAction !== "function") {
      return fail(`This ${BRAND.NAME} can't start a lane on ${BRAND.CLOUD_NAME}. Run the rule on a machine where ${BRAND.NAME} runs in the background.`);
    }
    const callCloud = async (action: unknown, input: Record<string, unknown>): Promise<Record<string, unknown> | null> => {
      const answer = await (action as (input: unknown) => Promise<unknown>).call(cloud, input);
      return isRecord(answer) ? answer : null;
    };
    const laneName = cloudRunLaneName(args.rule, args.trigger);
    let laneConfig: ChatLaunchLaneConfig = { mode: "new" };
    if (execution.laneMode === "pr-branch") {
      const headBranch = trimToNull(args.trigger.pr?.headBranch);
      if (!headBranch) return fail(`This run has no pull request branch to open on ${BRAND.CLOUD_NAME}.`);
      const prUrl = trimToNull(args.trigger.pr?.url);
      // A fresh clone has only the remote's branches; the computer links the lane to the PR.
      laneConfig = { mode: "existing", branchRef: `origin/${headBranch}`, ...(prUrl ? { pullRequestUrl: prUrl } : {}) };
    }
    const launchId = args.runId.toLowerCase();
    const launch: ChatLaunchArgs = {
      kind: args.chat ? "chat" : "lane",
      mode: "background",
      launchId,
      laneName,
      title: laneName,
      prompt: args.chat?.message.text ?? "",
      laneConfig,
      ...(args.chat ? { chat: args.chat, provider: args.chat.create.provider, ...(args.chat.create.modelId ? { modelId: args.chat.create.modelId } : {}) } : {}),
      cloud: { sizeId: target.sizeId ?? null } as ChatLaunchArgs["cloud"],
    };
    let followed: Awaited<ReturnType<typeof followCloudLaneLaunch>>;
    try {
      followed = await followCloudLaneLaunch({
        start: () => callCloud(launchAction, { launch, approval: AUTOMATION_CLOUD_APPROVAL }),
        // The run's own approval: only the launch's starter reads its approval link.
        read: () => callCloud(statusAction, { launchId, approval: AUTOMATION_CLOUD_APPROVAL }),
        // The join waits for the person: the run says where to approve it.
        onApprovalLink: (link) => {
          updateRun(args.runId, { summary: `Waiting for you to approve the new ${BRAND.CLOUD_NAME} computer: ${link}` });
          emit({ type: "runs-updated", automationId: args.rule.id, runId: args.runId });
        },
        pollMs: CLOUD_RUN_POLL_MS,
        waitMs: CLOUD_RUN_WAIT_MS,
        sleep: (ms) => new Promise((resolve) => {
          const timer = setTimeout(resolve, ms);
          timer.unref?.();
        }),
      });
    } catch (error) {
      return fail(error instanceof Error ? error.message : String(error));
    }
    const { outcome, status } = followed;
    if (outcome === "missing" || !status) return fail(`This machine's ${BRAND.NAME} no longer has the run's ${BRAND.CLOUD_NAME} launch.`);
    const snapshot = status.launch;
    switch (outcome) {
      case "succeeded": {
        const machineName = trimToNull(status.machine.name) ?? laneName;
        finishAction({
          id: setupActionId,
          status: "succeeded",
          output: JSON.stringify({ launchId, laneName: snapshot.laneName || laneName, machine: machineName, adeCloud: true }),
        });
        return { launchId, laneName: snapshot.laneName || laneName, machineName };
      }
      case "cancelled":
        return fail(`The run's ${BRAND.CLOUD_NAME} launch was cancelled, and its computer deleted.`);
      case "failed": {
        const why = snapshot.error?.trim().replace(/[.\s]+$/, "") || `The lane didn't start on ${BRAND.CLOUD_NAME}`;
        return fail(`${why}. Its computer stays for a retry: ade chat launch-status ${launchId} --machine cloud.`);
      }
      case "timeout":
        return fail(`The lane is still starting on ${BRAND.CLOUD_NAME} after ${CLOUD_RUN_WAIT_MS / 60_000} minutes. Follow it: ade chat launch-status ${launchId} --machine cloud.`);
    }
  };

  /**
   * Resolve which lane an automation should run in. When the rule opts into
   * `execution.laneMode === "create"`, allocate a fresh lane via
   * {@link createLaneForRun} and (if a runId is provided) record a synthetic
   * `lane-setup` row in `automation_action_results` so success / failure has
   * a visible line in the run-detail UI. On failure of the create path the
   * caller MUST mark the run failed — we deliberately do not fall back to
   * the primary lane (work would silently land in the wrong place).
   */
  const resolveExecutionLaneId = async (
    rule: AutomationRule,
    trigger: TriggerContext,
    action?: AutomationAction | null,
    runId?: string | null,
  ): Promise<string | null> => {
    const actionLaneId = trimToNull(action?.targetLaneId);
    if (requiresTriggerLane(rule)) {
      const triggerLaneId = trimToNull(trigger.laneId);
      if (triggerLaneId) return triggerLaneId;
      throw new Error(missingTriggerLaneMessage(trigger));
    }

    if (actionLaneId) return actionLaneId;

    if (createsLaneForRun(rule)) {
      const existingCreatedLaneId = loadLaneSetupLaneId(runId);
      if (existingCreatedLaneId) return existingCreatedLaneId;

      const setupActionId = runId ? insertAction(runId, -1, "lane-setup") : null;
      try {
        const { laneId, laneName } = rule.execution?.laneMode === "pr-branch"
          ? await resolvePrBranchLaneForRun(rule, trigger)
          : await createLaneForRun(rule, trigger);
        if (setupActionId) {
          finishAction({
            id: setupActionId,
            status: "succeeded",
            output: JSON.stringify({ laneId, laneName }),
          });
        }
        return laneId;
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (setupActionId) {
          finishAction({ id: setupActionId, status: "failed", errorMessage: message });
        }
        throw error;
      }
    }

    const configuredLaneId = trimToNull(rule.execution?.targetLaneId);
    if (configuredLaneId) return configuredLaneId;

    const triggerLaneId = trimToNull(trigger.laneId);
    if (triggerLaneId) return triggerLaneId;

    try {
      const lanes = await laneService.list({ includeArchived: false });
      const primaryLane = lanes.find((lane) => lane.laneType === "primary");
      return primaryLane?.id ?? lanes[0]?.id ?? null;
    } catch {
      return null;
    }
  };

  const resolveAutomationModelDescriptor = (rule: AutomationRule, action?: AutomationAction | null) => {
    const requestedModelId = action?.modelConfig?.modelId ?? rule.modelConfig?.modelId;
    if (requestedModelId && !getModelById(requestedModelId)) {
      throw new Error(`Unknown model '${requestedModelId}'. ${unknownModelHint()}`);
    }
    const modelId = requestedModelId ?? defaultAutomationChatModelId();
    // Nobody watches an automation's chat, and an ADE Free Model runs only in one someone has open.
    if (isAdeFreeModelId(modelId)) throw new Error(ADE_FREE_MODELS_UNWATCHED_MESSAGE);
    const modelDescriptor = getModelById(modelId) ?? getDefaultModelDescriptor("opencode");
    if (!modelDescriptor) {
      throw new Error(`Unknown model '${modelId}'. ${unknownModelHint()}`);
    }
    const providerGroup = resolveProviderGroupForModel(modelDescriptor);
    return {
      modelId,
      modelDescriptor,
      providerGroup,
      budgetProvider: (providerGroup === "claude" || providerGroup === "codex" ? providerGroup : "any") as BudgetCapProvider,
    };
  };

  /**
   * Dispatch an agent-session run and settle the attempt `runRuleNow` already
   * reserved for it on EVERY exit. The early failures inside — no chat service,
   * lane resolution refused, no lane at all — are exactly the ones that repeat
   * forever, so a rule that can never resolve a lane has to burn attempts and
   * retire like any other failing rule rather than retry on every future
   * trigger. They are failures of a run that STARTED, so they settle rather
   * than release.
   */
  const dispatchAgentSessionRun = async (args: {
    rule: AutomationRule;
    trigger: TriggerContext;
    existingRunId?: string | null;
    budget: RunBudgetReservation;
  }): Promise<AutomationRun> => {
    let succeeded = false;
    try {
      const run = await runAgentSessionDispatch(args);
      succeeded = true;
      return run;
    } finally {
      args.budget.settle({ succeeded });
    }
  };

  const runAgentSessionDispatch = async (args: {
    rule: AutomationRule;
    trigger: TriggerContext;
    existingRunId?: string | null;
  }): Promise<AutomationRun> => {
    const hooks = args.trigger.linearAgent ? linearAgentHooksRef : null;
    if (!hooks) return await runAgentSessionDispatchInner(args, null);
    let finishedRunId: string | null = args.existingRunId ?? null;
    try {
      const run = await runAgentSessionDispatchInner(args, hooks, (runId) => { finishedRunId = runId; });
      hooks.onRunFinished?.({ rule: args.rule, trigger: args.trigger, runId: run.id, sessionId: run.chatSessionId ?? null, status: "succeeded", error: null });
      return run;
    } catch (error) {
      const row = finishedRunId ? loadRunRow(finishedRunId) : null;
      hooks.onRunFinished?.({
        rule: args.rule,
        trigger: args.trigger,
        runId: finishedRunId ?? "",
        sessionId: row?.chat_session_id ?? null,
        status: "failed",
        error: error instanceof Error ? error.message : String(error),
      });
      throw error;
    }
  };

  /**
   * One turn at a time per bound chat. A burst of deliveries waits its turn
   * instead of failing on "turn already active", and a chat that is busy with
   * the user (or waiting on their answer) is retried until it frees up.
   */
  /** Told after a rule is deleted, e.g. so its webhook URL stops answering. */
  const ruleDeletedListeners = new Set<(rule: AutomationRule) => void>();
  /** ADE Cloud's side of cloud-homed rules (the brain's registrar, C9), or null where there is none. */
  let cloudHome: AutomationCloudHomeSource | null = null;
  const boundChatQueues = new Map<string, Promise<unknown>>();
  const BOUND_CHAT_BUSY_RETRY_MS = 5_000;
  const BOUND_CHAT_BUSY_GIVE_UP_MS = 30 * 60_000;
  const isChatBusyError = (error: unknown): boolean => {
    const code = (error as { code?: unknown } | null)?.code;
    const message = error instanceof Error ? error.message : String(error);
    return code === "turn_in_flight" || message === PENDING_INPUT_SEND_BLOCKED_MESSAGE;
  };
  const runInBoundChat = <T>(chatSessionId: string, work: () => Promise<T>): Promise<T> => {
    const previous = boundChatQueues.get(chatSessionId) ?? Promise.resolve();
    const next = previous.catch(() => undefined).then(async () => {
      const startedAt = Date.now();
      for (;;) {
        try {
          return await work();
        } catch (error) {
          if (!isChatBusyError(error) || Date.now() - startedAt > BOUND_CHAT_BUSY_GIVE_UP_MS) throw error;
          await new Promise((resolve) => {
            const timer = setTimeout(resolve, BOUND_CHAT_BUSY_RETRY_MS);
            timer.unref?.();
          });
        }
      }
    });
    boundChatQueues.set(chatSessionId, next);
    void next.finally(() => {
      if (boundChatQueues.get(chatSessionId) === next) boundChatQueues.delete(chatSessionId);
    }).catch(() => undefined);
    return next;
  };

  const runAgentSessionDispatchInner = async (
    args: {
      rule: AutomationRule;
      trigger: TriggerContext;
      existingRunId?: string | null;
    },
    hooks: AutomationLinearAgentHooks | null,
    reportRunId?: (runId: string) => void,
  ): Promise<AutomationRun> => {
    if (!agentChatServiceRef) {
      throw new Error("Agent chat service is unavailable");
    }

    const { modelId, modelDescriptor, providerGroup, budgetProvider } = resolveAutomationModelDescriptor(args.rule);
    const resolvedChat = resolveChatProviderForDescriptor(modelDescriptor);
    const confidence = computeConfidence(args.rule);
    const existingRunRow = args.existingRunId ? loadRunRow(args.existingRunId) : null;
    const run = existingRunRow
      ? toRun(existingRunRow)
      : insertRun({
          rule: args.rule,
          trigger: args.trigger,
          actionsTotal: 1,
          confidence,
          summary: args.rule.prompt?.trim() || `${args.rule.name} agent session dispatched`,
          ingressEventId: args.trigger.ingressEventId ?? null,
        });
    // A rule bound to one chat runs there: no new chat, and no new lane either
    // (the chat already lives in one).
    const boundChatId = args.trigger.linearAgent ? null : args.rule.execution?.session?.chatSessionId?.trim() || null;
    const chatService = agentChatServiceRef;
    // The spend cap (account-wide, `budgetCapService.checkSpendCap`): a cap
    // set to block automations stops the run, and the run's history says why;
    // the next run checks again. Returns the refusal, or null.
    // A local model is free and never capped. A rule bound to a chat runs on
    // that chat's own model, so the chat's model decides; an unreadable chat
    // counts as paid.
    const spendCapRefusal = async (): Promise<string | null> => {
      let capModel: { authTypes: readonly string[] } | undefined = modelDescriptor;
      let capProvider: string = resolvedChat?.provider ?? budgetProvider;
      if (boundChatId) {
        capModel = undefined;
        try {
          const chat = await chatService.getSessionSummary(boundChatId);
          const chatModel = chat?.modelId ?? chat?.model ?? "";
          capModel = chatModel ? getModelDescriptorForPermissionMode(chatModel) : undefined;
          if (chat?.provider) capProvider = chat.provider;
        } catch (error) {
          logger.warn("automations.spend_cap_chat_read_failed", {
            automationId: args.rule.id,
            error: error instanceof Error ? error.message : String(error),
          });
        }
      }
      if (capModel?.authTypes.length && capModel.authTypes.every((type) => type === "local")) return null;
      const decision = await budgetCapServiceRef?.checkSpendCap({
        surface: "automation",
        provider: capProvider,
        automationRuleId: args.rule.id,
      });
      return decision?.action === "block" ? decision.message ?? "The spend cap stopped this automation run." : null;
    };
    const capRefusal = await spendCapRefusal();
    reportRunId?.(run.id);
    if (capRefusal) {
      const message = capRefusal;
      updateRun(run.id, { ended_at: nowIso(), status: "failed", error_message: message });
      emit({ type: "runs-updated", automationId: args.rule.id, runId: run.id });
      throw new Error(message);
    }

    // On ADE Cloud the lane is made with the chat, on its own computer (below).
    // A Linear agent run answers in its own lane here.
    const cloudTarget = args.trigger.linearAgent ? null : automationCloudTarget(args.rule.execution);
    let laneId: string | null;
    try {
      await hooks?.beforeRun?.({ rule: args.rule, trigger: args.trigger, runId: run.id });
      laneId = boundChatId || cloudTarget
        ? null
        : (await hooks?.resolveLane?.({ rule: args.rule, trigger: args.trigger, runId: run.id }))
          ?? await resolveExecutionLaneId(args.rule, args.trigger, null, run.id);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      updateRun(run.id, { ended_at: nowIso(), status: "failed", error_message: message });
      emit({ type: "runs-updated", automationId: args.rule.id, runId: run.id });
      throw error;
    }
    if (!laneId && !boundChatId && !cloudTarget) {
      const message = "No lane is available for this automation run.";
      updateRun(run.id, { ended_at: nowIso(), status: "failed", error_message: message });
      emit({ type: "runs-updated", automationId: args.rule.id, runId: run.id });
      throw new Error(message);
    }
    const prompt = withSafeTestNotice(
      buildAutomationPrompt({ rule: args.rule, trigger: args.trigger, executionLaneId: laneId }),
      args.trigger,
    );

    const actionId = insertAction(run.id, 0, "agent-session");
    const permissionConfig = buildPermissionConfig(args.rule, { publishPhase: false });
    const verificationRequired = requiresPublishGate(args.rule);
    const dryRun = args.rule.verification.mode === "dry-run";
    const permissionMode = verificationRequired || dryRun
      ? "plan"
      : resolveProviderPermissionMode(providerGroup, permissionConfig);
    const reasoningEffort = args.rule.execution?.session?.reasoningEffort ?? args.rule.modelConfig?.thinkingLevel ?? null;
    const fastMode = args.rule.execution?.session?.fastMode === true
      && modelSupportsFastMode(modelDescriptor);
    let sessionId: string | null = null;

    if (cloudTarget) {
      const create = {
        provider: resolvedChat.provider,
        model: resolvedChat.model,
        modelId,
        sessionProfile: "workflow",
        reasoningEffort,
        permissionMode,
        ...(fastMode ? { fastMode: true } : {}),
        ...(providerGroup === "cursor" ? { cursorModeId: cursorModeIdForPermissionMode(permissionMode) } : {}),
        ...(providerGroup === "codex" && !verificationRequired && !dryRun && permissionConfig.providers?.codexSandbox
          ? { codexSandbox: permissionConfig.providers.codexSandbox }
          : {}),
        ...(args.rule.execution?.session?.title?.trim() ? { title: args.rule.execution.session.title.trim() } : {}),
        // The chat lives on the computer with its lane; the Work list there is where the person finds it.
        surface: "work",
      } as unknown as NonNullable<ChatLaunchArgs["chat"]>["create"];
      try {
        updateRun(run.id, {
          status: "running",
          summary: `Starting the run's lane on ${BRAND.CLOUD_NAME}`,
          confidence_json: JSON.stringify(confidence),
        });
        emit({ type: "runs-updated", automationId: args.rule.id, runId: run.id });
        const started = await startRunOnAdeCloud({
          rule: args.rule,
          trigger: args.trigger,
          runId: run.id,
          chat: { create, message: { text: prompt, displayText: args.rule.prompt?.trim() || args.rule.name } },
        });
        const output = `The chat runs on ${BRAND.CLOUD_NAME}, in the lane "${started.laneName}" on ${started.machineName}.`;
        finishAction({ id: actionId, status: "succeeded", output });
        updateOpenRun(run.id, {
          ended_at: nowIso(),
          status: "succeeded",
          queue_status: deriveQueueStatus({
            current: "pending-review",
            runStatus: "succeeded",
            verificationRequired,
            mode: args.rule.mode,
            summary: output,
          }),
          actions_completed: 1,
          error_message: null,
          summary: output,
        });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        finishAction({ id: actionId, status: "failed", errorMessage: message, output: null });
        updateOpenRun(run.id, {
          ended_at: nowIso(),
          status: "failed",
          queue_status: deriveQueueStatus({
            current: "pending-review",
            runStatus: "failed",
            verificationRequired,
            mode: args.rule.mode,
            summary: message,
          }),
          actions_completed: 1,
          error_message: message,
        });
        emit({ type: "runs-updated", automationId: args.rule.id, runId: run.id });
        // The error itself, so a rule-settings problem keeps its expected
        // ("user") mark on the way to the caller.
        throw error instanceof Error ? error : new Error(message);
      }
      emit({ type: "runs-updated", automationId: args.rule.id, runId: run.id });
      return toRun(loadRunRow(run.id)!);
    }

    if (boundChatId) {
      try {
        sessionId = boundChatId;
        updateRun(run.id, {
          chat_session_id: boundChatId,
          status: "running",
          summary: args.trigger.summary?.trim() || args.rule.name,
          confidence_json: JSON.stringify(confidence),
        });
        emit({ type: "runs-updated", automationId: args.rule.id, runId: run.id });
        const result = await runInBoundChat(boundChatId, async () => {
          // A run queued behind another one in this chat asks the cap again
          // when its turn comes.
          const queuedRefusal = await spendCapRefusal();
          if (queuedRefusal) throw new Error(queuedRefusal);
          return chatService.runSessionTurn({
            sessionId: boundChatId,
            text: prompt,
            // What the chat shows as the incoming message: which automation, and what set it off.
            displayText: `${args.rule.name}${args.trigger.summary?.trim() ? ` · ${args.trigger.summary.trim()}` : ""}`,
            metadata: { automationRun: { automationId: args.rule.id, runId: run.id, name: args.rule.name } },
            reasoningEffort,
            ...agentTurnLimits(args.rule.execution?.session),
          });
        });
        const unfinished = unfinishedAgentTurn(result);
        if (unfinished) throw new Error(unfinished.output);
        finishAction({ id: actionId, status: "succeeded", output: result.outputText || `Ran in chat ${boundChatId}.` });
        updateOpenRun(run.id, {
          ended_at: nowIso(),
          status: "succeeded",
          queue_status: deriveQueueStatus({
            current: "pending-review",
            runStatus: "succeeded",
            verificationRequired,
            mode: args.rule.mode,
            summary: result.outputText,
          }),
          actions_completed: 1,
          error_message: null,
          chat_session_id: boundChatId,
          summary: result.outputText?.trim() || args.trigger.summary?.trim() || `${args.rule.name} completed`,
        });
      } catch (error) {
        const raw = error instanceof Error ? error.message : String(error);
        const message = /not found|unknown session|no such session/i.test(raw)
          ? `The chat this automation runs in (${boundChatId}) no longer exists. Pick another chat or run each trigger in a new chat.`
          : raw;
        finishAction({ id: actionId, status: "failed", errorMessage: message, output: null });
        updateOpenRun(run.id, {
          ended_at: nowIso(),
          status: "failed",
          queue_status: deriveQueueStatus({
            current: "pending-review",
            runStatus: "failed",
            verificationRequired,
            mode: args.rule.mode,
            summary: message,
          }),
          actions_completed: 1,
          error_message: message,
          chat_session_id: boundChatId,
        });
        emit({ type: "runs-updated", automationId: args.rule.id, runId: run.id });
        // Unchanged, the error itself goes on. Rewritten, it keeps the mark the
        // original had. The rewrite is not marked by itself: its test also
        // matches any other "not found" from inside the turn.
        throw message === raw && error instanceof Error ? error : carryExpected(error, new Error(message));
      }
      emit({ type: "runs-updated", automationId: args.rule.id, runId: run.id });
      return toRun(loadRunRow(run.id)!);
    }

    try {
      const session = await agentChatServiceRef.createSession({
        laneId: laneId!,
        provider: resolvedChat.provider,
        model: resolvedChat.model,
        modelId,
        sessionProfile: "workflow",
        reasoningEffort,
        permissionMode,
        ...(fastMode ? { fastMode: true } : {}),
        ...(providerGroup === "cursor" ? { cursorModeId: cursorModeIdForPermissionMode(permissionMode) } : {}),
        ...(providerGroup === "codex" && !verificationRequired && !dryRun && permissionConfig.providers?.codexSandbox
          ? { codexSandbox: permissionConfig.providers.codexSandbox }
          : {}),
        // A Linear agent chat is work someone asked for by name: it belongs in
        // Work, with its lane, its "needs you" state and its thread.
        surface: args.trigger.linearAgent ? "work" : "automation",
        automationId: args.rule.id,
        automationRunId: run.id,
      });
      sessionId = session.id;
      await hooks?.onSessionCreated?.({ rule: args.rule, trigger: args.trigger, runId: run.id, sessionId: session.id, laneId: laneId! });
      updateRun(run.id, {
        chat_session_id: session.id,
        status: "running",
        summary: args.rule.execution?.session?.title?.trim() || args.rule.prompt?.trim() || `${args.rule.name} automation chat started`,
        confidence_json: JSON.stringify(confidence),
      });

      const result = await agentChatServiceRef.runSessionTurn({
        sessionId: session.id,
        text: prompt,
        displayText: args.rule.prompt?.trim() || args.rule.name,
        metadata: {
          automationRun: {
            automationId: args.rule.id,
            runId: run.id,
            name: args.rule.name,
            ...(args.trigger.linearAgent ? { attended: true as const } : {}),
          },
        },
        reasoningEffort,
        ...agentTurnLimits(args.rule.execution?.session),
      });
      const unfinished = unfinishedAgentTurn(result);
      if (unfinished) throw new Error(unfinished.output);

      finishAction({
        id: actionId,
        status: "succeeded",
        output: result.outputText || `Automation chat session ${session.id} completed.`,
      });
      updateOpenRun(run.id, {
        ended_at: nowIso(),
        status: "succeeded",
        queue_status: deriveQueueStatus({
          current: "pending-review",
          runStatus: "succeeded",
          verificationRequired,
          mode: args.rule.mode,
          summary: result.outputText,
        }),
        actions_completed: 1,
        error_message: null,
        chat_session_id: session.id,
        summary: result.outputText?.trim() || args.rule.prompt?.trim() || `${args.rule.name} completed`,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      finishAction({
        id: actionId,
        status: "failed",
        errorMessage: message,
        output: sessionId ? `Automation chat session ${sessionId} failed.` : null,
      });
      updateOpenRun(run.id, {
        ended_at: nowIso(),
        status: "failed",
        queue_status: deriveQueueStatus({
          current: "pending-review",
          runStatus: "failed",
          verificationRequired,
          mode: args.rule.mode,
          summary: message,
        }),
        actions_completed: 1,
        error_message: message,
        ...(sessionId ? { chat_session_id: sessionId } : {}),
      });
      emit({ type: "runs-updated", automationId: args.rule.id, runId: run.id });
      // The rule keeps its place: a failed run did not do the job. It still
      // spends one of its attempts — `dispatchAgentSessionRun` does that for
      // every exit from here, including the early throws above.
      throw error;
    }

    emit({ type: "runs-updated", automationId: args.rule.id, runId: run.id });
    return toRun(loadRunRow(run.id) ?? {
      id: run.id,
      automation_id: args.rule.id,
      chat_session_id: sessionId,
      worker_run_id: null,
      worker_agent_id: null,
      queue_item_id: null,
      ingress_event_id: args.trigger.ingressEventId ?? null,
      trigger_type: args.trigger.triggerType,
      started_at: run.startedAt,
      ended_at: nowIso(),
      status: "succeeded",
      execution_kind: "agent-session",
      queue_status: "completed-clean",
      executor_mode: args.rule.executor.mode,
      actions_completed: 1,
      actions_total: 1,
      error_message: null,
      verification_required: 0,
      spend_usd: 0,
      trigger_metadata: JSON.stringify(buildTriggerMetadata(args.trigger)),
      summary: args.rule.prompt?.trim() || `${args.rule.name} completed`,
      confidence_json: JSON.stringify(confidence),
      billing_code: args.rule.billingCode,
    });
  };

  const simulateDryRun = async (rule: AutomationRule, trigger: TriggerContext): Promise<AutomationRun> => {
    const confidence = computeConfidence(rule);
    const summary = `${rule.prompt?.trim() || rule.name} (dry run)`;
    const run = insertRun({
      rule,
      trigger,
      status: "succeeded",
      queueStatus: "completed-clean",
      actionsTotal: 1,
      confidence,
      summary,
      ingressEventId: trigger.ingressEventId ?? null,
    });
    const actionId = insertAction(run.id, 0, "dry-run");
    finishAction({
      id: actionId,
      status: "succeeded",
      output: "Dry run completed. No automation side effects were executed.",
    });
    updateRun(run.id, {
      ended_at: nowIso(),
      status: "succeeded",
      queue_status: "completed-clean",
      actions_completed: 1,
      error_message: null,
      summary,
      confidence_json: JSON.stringify(confidence),
    });
    emit({ type: "runs-updated", automationId: rule.id, runId: run.id });
    return toRun(loadRunRow(run.id) ?? {
      id: run.id,
      automation_id: rule.id,
      chat_session_id: null,
      worker_run_id: null,
      worker_agent_id: null,
      queue_item_id: null,
      ingress_event_id: trigger.ingressEventId ?? null,
      trigger_type: trigger.triggerType,
      started_at: run.startedAt,
      ended_at: nowIso(),
      status: "succeeded",
      execution_kind: resolveExecutionKind(rule),
      queue_status: "completed-clean",
      executor_mode: rule.executor.mode,
      actions_completed: 1,
      actions_total: 1,
      error_message: null,
      verification_required: 0,
      spend_usd: 0,
      trigger_metadata: JSON.stringify(buildTriggerMetadata(trigger)),
      summary,
      confidence_json: JSON.stringify(confidence),
      billing_code: rule.billingCode,
    });
  };

  // Test runs: the plan, the test trigger and the throwaway lane live in
  // automationTestRun.ts; starting the run and cleaning up need this service's
  // run table, so they stay here.
  const testRuns = createAutomationTestRuns({
    projectRoot,
    laneService,
    prService: prServiceRef,
    resolveExecutionKind,
    resolvePlaceholders,
  });

  /**
   * Start a test. Answers as soon as the run exists; the run goes on in the
   * background and History follows it like any other run.
   */
  const runTest = async (request: AutomationTestRequest): Promise<AutomationRun> => {
    const rule = findRule(request.id?.trim() ?? "");
    if (!rule) throw new Error(`Automation not found: ${request.id}`);
    const mode: AutomationTestRunMode = request.mode === "live" ? "live" : "safe";
    const trigger = await testRuns.buildTestTrigger(rule, request.event, mode);
    const { problems } = testRuns.problemsAndWarnings(rule, trigger, mode);
    if (problems.length) throw new Error(problems.join(" "));
    try {
      if (mode === "safe") await testRuns.createSafeTestLane(rule, trigger);
      const ruleForTest = mode === "safe" ? safeTestRule(rule) : rule;
      const kind = resolveExecutionKind(ruleForTest);
      if (kind !== "built-in" && kind !== "agent-session") throw new Error(`Unsupported automation execution kind: ${kind}`);

      let resolveStarted!: (run: AutomationRun) => void;
      const started = new Promise<AutomationRun>((resolve) => { resolveStarted = resolve; });
      testRunStartedListeners.set(trigger, resolveStarted);
      const finished = (kind === "built-in"
        ? runLegacyRule(ruleForTest, trigger, UNBOUNDED_RUN_BUDGET)
        : dispatchAgentSessionRun({ rule: ruleForTest, trigger, budget: UNBOUNDED_RUN_BUDGET }))
        .finally(() => {
          // Lanes a step made after the run row was written.
          const runId = trigger.run?.id;
          if (runId && loadRunRow(runId)) {
            updateRun(runId, { trigger_metadata: JSON.stringify(buildTriggerMetadata(trigger)) });
            emit({ type: "runs-updated", automationId: rule.id, runId });
          }
        });
      finished.catch((error) => {
        logger.warn("automations.test.failed", {
          automationId: rule.id,
          mode,
          error: error instanceof Error ? error.message : String(error),
        });
      });
      return await Promise.race([started, finished]);
    } catch (error) {
      // The run never started (no row), so History has no Clean up for a lane
      // the test already made: remove it here.
      if (!trigger.run?.id) {
        for (const lane of trigger.test?.lanes ?? []) {
          await laneService.delete({ laneId: lane.id, deleteBranch: true, force: true }).catch(() => undefined);
        }
      }
      throw error;
    }
  };

  const cleanUpTestRun = async (args: { runId: string }): Promise<AutomationTestCleanupResult> => {
    const runId = args.runId?.trim() ?? "";
    const row = runId ? loadRunRow(runId) : null;
    if (!row) throw new Error(`Run not found: ${runId}`);
    const metadata = safeJsonParseRecord(row.trigger_metadata) ?? {};
    const test = isRecord(metadata.test) ? metadata.test as AutomationTestRunInfo : null;
    if (!test) throw new Error("This run is not a test, so there is nothing to clean up.");
    if (!row.ended_at) throw new Error("This test is still running. Clean it up after it finishes.");
    if (test.cleanedUpAt) return { removed: [], failed: [] };
    const removed: AutomationTestCleanupResult["removed"] = [];
    const failed: AutomationTestCleanupResult["failed"] = [];
    const lanes = Array.isArray(test.lanes) ? test.lanes : [];
    const existing = new Set((await laneService.list({ includeArchived: true })).map((lane) => lane.id));
    for (const lane of lanes) {
      if (!existing.has(lane.id)) {
        removed.push(lane);
        continue;
      }
      try {
        await laneService.delete({ laneId: lane.id, deleteBranch: true, force: true });
        removed.push(lane);
      } catch (error) {
        failed.push({ ...lane, error: error instanceof Error ? error.message : String(error) });
      }
    }
    if (!failed.length) {
      updateRun(runId, { trigger_metadata: JSON.stringify({ ...metadata, test: { ...test, cleanedUpAt: nowIso() } }) });
      emit({ type: "runs-updated", automationId: row.automation_id, runId });
    }
    return { removed, failed };
  };

  /**
   * Run one rule now, or answer `null` when its budget is spent.
   *
   * The attempt is claimed here, before either execution path starts, so the
   * ceiling holds against triggers that arrive together — and is released again
   * when the run never started, which is only the exits that throw before a run
   * row exists (an unsupported execution kind). Both execution paths settle
   * their own reservation in a `finally`, and settling wins over the release.
   *
   * A dry run reserves nothing: it starts no chat, spends no money, and must
   * not spend a rule's real budget either.
   */
  const runRuleNow = async (
    rule: AutomationRule,
    sharedTrigger: TriggerContext,
    options: { dryRun?: boolean } = {},
  ): Promise<AutomationRun | null> => {
    // One event can start several rules at once, and a run writes its lane and
    // `{{run.*}}` values onto its trigger. Each run gets its own copy, so one
    // rule's notification cannot open another rule's chat or lane.
    const trigger: TriggerContext = { ...sharedTrigger };
    // A shared rule used to refuse here until someone confirmed the committed
    // config. That gate is gone with the committed config itself: automations
    // are personal now, so no rule arrives from a repository that this user did
    // not write.
    if (options.dryRun) {
      return await simulateDryRun(rule, trigger);
    }
    const budget = reserveRunBudget(rule);
    if (!budget) {
      logger.info("automations.trigger.suppressed", {
        automationId: rule.id,
        triggerType: trigger.triggerType,
        reason: "budget-exhausted",
      });
      // A person pressed Run now: they get the real reason rather than the
      // generic "changed before it could run" a null answer turns into.
      if (trigger.triggerType === "manual") {
        const cap = runBudgetCap(rule);
        throw new Error(
          `Automation '${rule.name}' has used all ${cap} of its configured runs. Raise its retry limit to run it again.`,
        );
      }
      return null;
    }
    try {
      const executionKind = resolveExecutionKind(rule);
      if (executionKind === "agent-session") return await dispatchAgentSessionRun({ rule, trigger, budget });
      if (executionKind === "built-in") return await runLegacyRule(rule, trigger, budget);
      throw new Error(`Unsupported automation execution kind: ${executionKind}`);
    } finally {
      // A no-op once either path settled; a refund when nothing ran at all.
      budget.release();
    }
  };

  const runRule = async (
    rule: AutomationRule,
    trigger: TriggerContext,
    options: {
      dryRun?: boolean;
      /**
       * Called when this run's turn in the queue comes, before anything else.
       * False means another dispatch already took the event, so this one stops.
       */
      claimStart?: () => boolean;
    } = {},
  ): Promise<AutomationRun | null> => {
    const { claimStart, ...runOptions } = options;
    const previous = runQueuesByAutomationId.get(rule.id) ?? Promise.resolve();
    const queued = previous
      .catch(() => undefined)
      .then(() => {
        if (claimStart && !claimStart()) {
          logger.info("automations.trigger.suppressed", {
            automationId: rule.id,
            triggerType: trigger.triggerType,
            reason: "already-claimed",
          });
          return null;
        }
        const isManualTrigger = trigger.triggerType === "manual";
        const latestRule = findRule(rule.id);
        // A manual run executes the rule the caller picked — running a DISABLED
        // rule by hand is a supported flow — but never one that has LEFT the
        // config while this call waited its turn in the queue. A rule that
        // retired on the run ahead of it is gone, and its run counter went with
        // it, so re-running the captured object would hand a spent budget a
        // fresh chat and a fresh lane.
        const currentRule = isManualTrigger ? (latestRule ? rule : null) : latestRule;
        const currentTrigger = typeof trigger.scheduleTriggerIndex === "number"
          ? latestRule?.triggers[trigger.scheduleTriggerIndex]
          : undefined;
        const staleSchedule = !isManualTrigger && trigger.triggerType === "schedule" && (
          !currentTrigger
          || currentTrigger.type !== "schedule"
          || (currentTrigger.cron ?? "").trim() !== (trigger.scheduleCronExpression ?? "").trim()
        );
        if (currentRule && !ruleRunsHere(currentRule) && !runOptions.dryRun) {
          logger.info("automations.trigger.suppressed", {
            automationId: rule.id,
            triggerType: trigger.triggerType,
            reason: "runs-on-another-computer",
            home: currentRule.home?.deviceId ?? null,
          });
          if (isManualTrigger) throw new Error(notHomeMessage(currentRule));
          return null;
        }
        const held = currentRule && !isManualTrigger && !runOptions.dryRun ? holdTriggeredRuns(currentRule) : null;
        if (held) {
          logger.info("automations.trigger.suppressed", {
            automationId: rule.id,
            triggerType: trigger.triggerType,
            reason: held,
            startsAt: currentRule?.homeStartsAt ?? null,
          });
          return null;
        }
        if (!currentRule || (!isManualTrigger && (!currentRule.enabled || staleSchedule))) {
          logger.info("automations.trigger.suppressed", {
            automationId: rule.id,
            triggerType: trigger.triggerType,
            triggerIndex: trigger.scheduleTriggerIndex ?? null,
            cron: trigger.scheduleCronExpression ?? null,
            reason: !currentRule ? "missing" : !currentRule.enabled ? "disabled" : "trigger-changed",
          });
          return null;
        }
        return runRuleNow(currentRule, trigger, runOptions);
      });
    runQueuesByAutomationId.set(rule.id, queued);
    try {
      return await queued;
    } finally {
      if (runQueuesByAutomationId.get(rule.id) === queued) {
        runQueuesByAutomationId.delete(rule.id);
      }
    }
  };

  const resolveTriggerLaneInfo = async (trigger: TriggerContext): Promise<{ laneBranch: string | undefined; laneName: string | undefined }> => {
    let laneBranch = trigger.branch;
    let laneName = trigger.laneName;
    if (trigger.laneId && (!laneBranch || !laneName)) {
      try {
        const lane = laneService.getLaneBaseAndBranch(trigger.laneId);
        laneBranch = laneBranch ?? lane.branchRef;
      } catch {
        // ignore
      }
      if (!laneName) {
        try {
          const lanes = await laneService.list({ includeArchived: true, includeStatus: false });
          const found = lanes.find((entry) => entry.id === trigger.laneId);
          laneName = found?.name ?? undefined;
        } catch {
          // ignore
        }
      }
    }
    return { laneBranch, laneName };
  };

  /**
   * Build and dispatch a trigger that carries a chat session. Never throws and
   * never rejects: the callers are host callbacks on the settle, end and
   * failure paths of a chat, which must not fail because a rule could not load.
   */
  const dispatchSessionTrigger = (args: {
    triggerType: AutomationTriggerType;
    reason: string;
    sessionId: string;
    laneId?: string;
    session: TriggerSessionContext;
    summary?: string;
  }): void => {
    const reportFailure = (error: unknown) => {
      logger.warn("automations.session_trigger_failed", {
        triggerType: args.triggerType,
        sessionId: args.sessionId,
        error: error instanceof Error ? error.message : String(error),
      });
    };
    try {
      const trigger: TriggerContext = {
        triggerType: args.triggerType,
        sessionId: args.sessionId,
        ...(args.laneId ? { laneId: args.laneId, branch: resolveLaneBranch(args.laneId) } : {}),
        reason: args.reason,
        scheduledAt: nowIso(),
        ...(args.summary ? { summary: args.summary } : {}),
        session: args.session,
      };
      void (async () => {
        // The summary names the lane, so it is written after the lane's name
        // is known. A summary the caller supplied is kept.
        const { laneBranch, laneName } = await resolveTriggerLaneInfo(trigger);
        trigger.branch = trigger.branch ?? laneBranch;
        trigger.laneName = trigger.laneName ?? laneName;
        trigger.summary = summarizeTrigger(trigger);
        await dispatchTrigger(trigger);
      })().catch(reportFailure);
    } catch (error) {
      reportFailure(error);
    }
  };

  const dispatchTrigger = async (trigger: TriggerContext) => {
    const rules = listRunnableRules().filter((rule) => rule.enabled);
    const { laneBranch, laneName } = await resolveTriggerLaneInfo(trigger);
    trigger.branch = trigger.branch ?? laneBranch;
    trigger.laneName = trigger.laneName ?? laneName;
    const triggerSessionId = trimToNull(trigger.session?.sessionId) ?? trimToNull(trigger.sessionId);
    for (const rule of rules) {
      const matches = rule.triggers.map((candidate) => triggerMatches(candidate, trigger, laneBranch, laneName));
      if (!matches.some(Boolean)) continue;
      // A rule never reacts to the chat it created itself. Without this an
      // unscoped "hand off when a chat ends" rule feeds on its own output.
      if (triggerSessionId && ruleCreatedSession(rule.id, triggerSessionId)) {
        logger.info("automations.run.skipped_own_handoff", {
          automationId: rule.id,
          triggerType: trigger.triggerType,
          sessionId: triggerSessionId,
        });
        continue;
      }
      void runRule(rule, trigger).catch((error) => {
        logger.warn("automations.run.failed", {
          automationId: rule.id,
          triggerType: trigger.triggerType,
          error: error instanceof Error ? error.message : String(error)
        });
      });
    }
  };

  /** True the first time `key` is claimed in this project's kv; false after. */
  const claimOnce = (key: string): boolean => {
    if (db.get<{ value: string }>(`select value from kv where key = ? limit 1`, [key])) return false;
    db.run(`insert into kv(key, value) values (?, ?) on conflict(key) do nothing`, [key, nowIso()]);
    return true;
  };

  /** Claims a PR's current head commit as reported failing; false when it already was. */
  const claimPrChecksFailure = (pr: PrSummary): boolean =>
    claimOnce(`automations.pr-checks-failed.v1:${projectId}:${pr.id}:${pr.headSha?.trim() || pr.updatedAt}`);

  /**
   * A PR's checks are failing. Fires once per PR head commit: a re-run that
   * fails again on the same commit stays quiet, a new push that fails fires.
   */
  const notifyPrChecksFailed = (
    pr: PrSummary,
    baseContext: Omit<TriggerContext, "triggerType">,
  ): void => {
    if (!claimPrChecksFailure(pr)) return;
    const repo = pr.repoOwner && pr.repoName ? `${pr.repoOwner}/${pr.repoName}` : undefined;
    const trigger: TriggerContext = {
      ...baseContext,
      triggerType: "github.pr_checks_failed",
      repo,
      pr: {
        number: pr.githubPrNumber,
        title: pr.title,
        url: pr.githubUrl,
        repo,
        headBranch: pr.headBranch,
        baseBranch: pr.baseBranch,
      },
    };
    trigger.summary = summarizeTrigger({ ...trigger, summary: undefined });
    dispatchTrigger(trigger).catch((error) => {
      logger.warn("automations.pr_checks_failed_dispatch_failed", {
        prId: pr.id,
        prNumber: pr.githubPrNumber,
        error: error instanceof Error ? error.message : String(error),
      });
    });
  };

  const notifyLaneMerged = async (args: LaneMergedNotification): Promise<boolean> => {
    const laneId = args.laneId.trim();
    const laneName = args.laneName.trim();
    const branch = args.branch.trim();
    const prUrl = args.prUrl.trim();
    if (!laneId || !laneName || !branch || !prUrl || !Number.isFinite(args.prNumber) || args.prNumber <= 0) {
      throw new Error("notifyLaneMerged requires laneId, laneName, branch, prUrl, and a positive prNumber.");
    }
    const prIdentity = args.repo?.trim() || prUrl;
    if (!claimOnce(`automations.lane-merged.v1:${projectId}:${encodeURIComponent(prIdentity)}:${Math.floor(args.prNumber)}`)) {
      return false;
    }
    const trigger: TriggerContext = {
      triggerType: "lane.merged",
      laneId,
      laneName,
      branch,
      targetBranch: args.targetBranch?.trim() || undefined,
      repo: args.repo?.trim() || undefined,
      author: args.author?.trim() || undefined,
      reason: `pr:${Math.floor(args.prNumber)}`,
      scheduledAt: nowIso(),
      pr: {
        number: Math.floor(args.prNumber),
        title: args.prTitle?.trim() || laneName,
        url: prUrl,
        repo: args.repo?.trim() || undefined,
        author: args.author?.trim() || undefined,
        headBranch: branch,
        baseBranch: args.targetBranch?.trim() || undefined,
        merged: true,
      },
    };
    trigger.summary = summarizeTrigger(trigger);
    await dispatchTrigger(trigger);
    return true;
  };

  const clearFileChangeBatch = (key: string) => {
    const existing = fileChangeDebounceTimers.get(key);
    if (existing) clearTimeout(existing);
    fileChangeDebounceTimers.delete(key);
    fileChangeDebounceBatches.delete(key);
  };

  const flushFileChangeBatch = (key: string) => {
    const batch = fileChangeDebounceBatches.get(key);
    if (!batch) return;
    clearFileChangeBatch(key);
    const paths = Array.from(batch.paths).sort();
    const keywords = Array.from(batch.keywords).sort();
    const reasons = Array.from(batch.reasons).sort();
    void dispatchTrigger({
      triggerType: "file.change",
      laneId: batch.root.laneId,
      laneName: batch.root.laneName,
      branch: batch.root.branchRef,
      paths,
      keywords,
      summary: `${paths.length} file change${paths.length === 1 ? "" : "s"}: ${paths.slice(0, 5).join(", ")}${paths.length > 5 ? "..." : ""}`,
      reason: reasons.join(",") || "file.change",
      scheduledAt: nowIso(),
    });
  };

  const queueFileChange = (root: WatchedFileRoot, kind: "add" | "change" | "unlink" | "addDir" | "unlinkDir", relPath: string) => {
    const key = root.key;
    let batch = fileChangeDebounceBatches.get(key);
    if (!batch) {
      batch = { root, paths: new Set(), keywords: new Set(), reasons: new Set() };
      fileChangeDebounceBatches.set(key, batch);
    }
    batch.paths.add(relPath);
    batch.keywords.add(kind);
    batch.reasons.add(kind);
    const existing = fileChangeDebounceTimers.get(key);
    if (existing) clearTimeout(existing);
    fileChangeDebounceTimers.set(key, setTimeout(() => flushFileChangeBatch(key), 750));
  };

  const listWatchedFileRoots = async (): Promise<WatchedFileRoot[]> => {
    const normalizedProjectRoot = path.resolve(projectRoot);
    const lanes = await laneService.list({ includeArchived: false, includeStatus: false }).catch(() => []);
    const seen = new Set<string>();
    const roots: WatchedFileRoot[] = [];
    for (const lane of lanes) {
      const rootPath = path.resolve(lane.worktreePath);
      if (!rootPath || seen.has(rootPath)) continue;
      seen.add(rootPath);
      roots.push({
        key: lane.id,
        laneId: lane.id,
        laneName: lane.name,
        rootPath,
        branchRef: lane.branchRef,
      });
    }
    if (!seen.has(normalizedProjectRoot)) {
      roots.push({ key: "project-root", rootPath: normalizedProjectRoot });
    }
    return roots;
  };

  const syncFileWatchers = async () => {
    const hasFileTriggers = listRunnableRules().some((rule) =>
      rule.enabled && rule.triggers.some((trigger) => normalizeTriggerType(trigger.type) === "file.change")
    );
    if (!hasFileTriggers) {
      for (const [key, watcher] of fileWatchers.entries()) {
        void watcher.close().catch(() => {});
        fileWatchers.delete(key);
        clearFileChangeBatch(key);
      }
      for (const key of Array.from(fileChangeDebounceTimers.keys())) clearFileChangeBatch(key);
      return;
    }

    const desired = await listWatchedFileRoots();
    const desiredKeys = new Set(desired.map((entry) => entry.key));
    for (const [key, watcher] of fileWatchers.entries()) {
      if (desiredKeys.has(key)) continue;
      void watcher.close().catch(() => {});
      fileWatchers.delete(key);
      clearFileChangeBatch(key);
    }

    for (const root of desired) {
      if (fileWatchers.has(root.key)) continue;
      const watcher = watchTree(root.rootPath, {
        awaitWriteFinish: {
          stabilityThreshold: 120,
          pollInterval: 50,
        },
        ignored: [
          /(^|[/\\])\.git($|[/\\])/,
          /(^|[/\\])node_modules($|[/\\])/,
          new RegExp(String.raw`(^|[/\\])${ADE_DIR_NAME_PATTERN}($|[/\\])`),
        ],
      });
      const onFileEvent = (kind: "add" | "change" | "unlink" | "addDir" | "unlinkDir", absPath: string) => {
        const relPath = path.relative(root.rootPath, absPath).split(path.sep).join("/");
        if (!relPath || relPath.startsWith(".git/") || relPath.startsWith("node_modules/") || isUnderAdeDirRelative(relPath)) return;
        queueFileChange(root, kind, relPath);
      };
      watcher.on("error", () => {
        // EMFILE or other watcher error — close gracefully
        fileWatchers.delete(root.key);
        clearFileChangeBatch(root.key);
        void watcher.close().catch(() => {});
      });
      watcher.on("add", (absPath) => onFileEvent("add", absPath));
      watcher.on("change", (absPath) => onFileEvent("change", absPath));
      watcher.on("unlink", (absPath) => onFileEvent("unlink", absPath));
      watcher.on("addDir", (absPath) => onFileEvent("addDir", absPath));
      watcher.on("unlinkDir", (absPath) => onFileEvent("unlinkDir", absPath));
      fileWatchers.set(root.key, watcher);
    }
  };

  const warnedActiveHoursZones = new Set<string>();
  const syncFromConfig = () => syncFromRules(listRunnableRules());
  /** Arms the schedules, watchers and ingress of rules already read from the config. */
  const syncFromRules = (rules: AutomationRule[]) => {
    triggerFamilies = null;
    const desired = new Set<string>();
    for (const rule of rules) {
      if (!rule.enabled) continue;
      for (const trigger of rule.triggers) {
        const zone = trigger.activeHours?.timezone?.trim();
        // An unknown zone falls back to this machine's clock, which can be
        // hours off; say so once rather than let the rule look flaky.
        if (zone && zoneClockFormatter(zone) === null && !warnedActiveHoursZones.has(zone)) {
          warnedActiveHoursZones.add(zone);
          logger.warn("automations.active_hours_zone_unknown", { automationId: rule.id, timezone: zone });
        }
      }
      const ingressSetupError = getIngressSetupError(rule);
      if (ingressSetupError) {
        logger.warn("automations.external_trigger_waiting_for_ingress", {
          automationId: rule.id,
          error: ingressSetupError,
        });
      }
      rule.triggers.forEach((trigger, index) => {
        if (trigger.type !== "schedule") return;
        const cronExpr = (trigger.cron ?? "").trim();
        if (!cronExpr || !cronScheduler.validate(cronExpr)) {
          if (cronExpr) logger.warn("automations.schedule.invalid_cron", { automationId: rule.id, cron: cronExpr });
          return;
        }
        const key = `${rule.id}:${index}`;
        desired.add(key);
        const existingTask = scheduleTasks.get(key);
        if (existingTask?.cronExpression === cronExpr) return;
        if (existingTask) {
          try {
            existingTask.stop();
          } catch {
            // ignore
          }
          scheduleTasks.delete(key);
        }
        const automationId = rule.id;
        const task = cronScheduler.schedule(cronExpr, (scheduledAt) => {
          const currentRule = findRule(automationId);
          const currentTrigger = currentRule?.triggers[index];
          if (
            !currentRule
            || !currentRule.enabled
            || currentTrigger?.type !== "schedule"
            || (currentTrigger.cron ?? "").trim() !== cronExpr
          ) {
            return;
          }
          const firedAt = scheduledAt instanceof Date && Number.isFinite(scheduledAt.getTime())
            ? scheduledAt
            : new Date();
          let claim: ReturnType<typeof claimScheduledOccurrence>;
          try {
            claim = claimScheduledOccurrence({
              rule: currentRule,
              triggerIndex: index,
              cronExpression: cronExpr,
              firedAt,
            });
          } catch (error) {
            logger.warn("automations.schedule.claim_failed", {
              automationId,
              triggerIndex: index,
              cron: cronExpr,
              error: error instanceof Error ? error.message : String(error),
            });
            return;
          }
          if (!claim) {
            logger.info("automations.schedule.duplicate_suppressed", {
              automationId,
              triggerIndex: index,
              cron: cronExpr,
              scheduledSlot: scheduledMinuteSlot(firedAt),
            });
            return;
          }
          void runRule(currentRule, {
            triggerType: "schedule",
            scheduledAt: claim.scheduledSlot,
            reason: automationId,
            scheduleTriggerIndex: index,
            scheduleCronExpression: cronExpr,
          }).then((run) => {
            if (!run) return;
            db.run(
              "update automation_schedule_occurrences set run_id = ? where occurrence_key = ?",
              [run.id, claim.occurrenceKey],
            );
          }).catch(() => {});
        });
        scheduleTasks.set(key, { cronExpression: cronExpr, stop: () => task.stop() });
      });
    }
    for (const [key, task] of scheduleTasks.entries()) {
      if (desired.has(key)) continue;
      try {
        task.stop();
      } catch {
        // ignore
      }
      scheduleTasks.delete(key);
    }
    void syncFileWatchers().catch((error) => {
      logger.warn("automations.file_watch.sync_failed", {
        error: error instanceof Error ? error.message : String(error),
      });
    });
  };

  const upsertIngressCursor = (source: AutomationIngressSource, cursor: string | null) => {
    db.run(
      `
        insert into automation_ingress_cursors(project_id, source, cursor, updated_at)
        values (?, ?, ?, ?)
        on conflict(project_id, source) do update set cursor = excluded.cursor, updated_at = excluded.updated_at
      `,
      [projectId, source, cursor, nowIso()]
    );
  };

  const getIngressCursor = (source: AutomationIngressSource): string | null => {
    const row = db.get<{ cursor: string | null }>(
      `select cursor from automation_ingress_cursors where project_id = ? and source = ? limit 1`,
      [projectId, source]
    );
    return row?.cursor ?? null;
  };

  /**
   * Take an ingress event for one dispatch, at the moment its first run is
   * about to start. A webhook run can wait minutes in its rule's queue, and a
   * restart replays what never got this far; the claim is what keeps that
   * replay and a still-queued original from both running it. A token rather
   * than a flag, so the rules of one dispatch all pass.
   */
  const claimIngressRunStart = (eventId: string, runClaim: string): boolean =>
    db.runChanged(
      "update automation_ingress_events set run_claim = ? where id = ? and project_id = ? and (run_claim is null or run_claim = ?)",
      [runClaim, eventId, projectId, runClaim],
    ) > 0;

  /** Event keys this machine accepted from `sources` whose runs never started, oldest first. */
  const listUnstartedIngressEventKeys = (sources: readonly AutomationIngressSource[]): string[] => {
    if (!sources.length) return [];
    return db.all<{ event_key: string }>(
      `select event_key from automation_ingress_events
        where project_id = ? and run_claim is null and status in ('received', 'dispatched')
          and source in (${sources.map(() => "?").join(", ")})
        group by event_key
        order by min(received_at) asc`,
      [projectId, ...sources],
    ).map((row) => row.event_key);
  };

  const dispatchIngressTrigger = async (args: {
    source: AutomationIngressSource;
    eventKey: string;
    triggerType: AutomationTriggerType;
    eventName?: string | null;
    summary?: string | null;
    author?: string | null;
    labels?: string[];
    paths?: string[];
    keywords?: string[];
    branch?: string | null;
    targetBranch?: string | null;
    draftState?: "draft" | "ready" | "any";
    cursor?: string | null;
    rawPayload?: Record<string, unknown> | null;
    automationId?: string | null;
    repo?: string | null;
    issue?: TriggerIssueContext | null;
    pr?: TriggerPrContext | null;
    linear?: { issue: TriggerLinearIssueContext } | null;
    project?: string | null;
    team?: string | null;
    assignee?: string | null;
    stateTransition?: string | null;
    changedFields?: string[];
    linearAgent?: TriggerLinearAgentContext | null;
    webhook?: TriggerWebhookRequest | null;
    /**
     * Run an event this machine accepted before but never started (a restart
     * replay, or a sender's resend of it) instead of treating its row as a
     * duplicate. Anything else (already started, ignored, failed) still
     * returns the existing row.
     */
    resume?: boolean;
  }): Promise<AutomationIngressEventRecord | null> => {
    const eventKey = args.eventKey.trim();
    if (!eventKey.length) return null;
    let eventId: string = randomUUID();
    const receivedAt = nowIso();
    // Every rule this call starts claims the event with the same token, so one
    // event can start several rules while a second dispatch of it starts none.
    const runClaim = `${receivedAt}|${randomUUID()}`;
    let existing: AutomationIngressEventRow | null = null;
    db.run("begin immediate");
    try {
      // A row older than the retention window is not a dedupe hit, so an event
      // can be replayed after it. The bulk age sweep is throttled below; this
      // per-key check keeps that replay rule exact without a table-wide DELETE.
      const expiredBefore = new Date(Date.parse(receivedAt) - INGRESS_EVENT_RETENTION_MS).toISOString();
      existing = db.get<AutomationIngressEventRow>(
        `
          select
            id, source, event_key, automation_ids_json, trigger_type, event_name, status, summary, error_message,
            cursor, received_at, run_claim
          from automation_ingress_events
          where project_id = ? and source = ? and event_key = ? and received_at >= ?
          limit 1
        `,
        [projectId, args.source, eventKey, expiredBefore]
      );
      if (!existing) {
        // Clear an expired row holding this key so the unique index admits the insert.
        db.run(
          "delete from automation_ingress_events where project_id = ? and source = ? and event_key = ? and received_at < ?",
          [projectId, args.source, eventKey, expiredBefore],
        );
        db.run(
          `
            insert into automation_ingress_events(
              id, project_id, source, event_key, automation_ids_json, trigger_type, event_name, status, summary, error_message, cursor, raw_payload_json, received_at
            ) values (?, ?, ?, ?, '[]', ?, ?, 'received', ?, null, ?, null, ?)
          `,
          [
            eventId,
            projectId,
            args.source,
            eventKey,
            args.triggerType,
            args.eventName ?? null,
            args.summary ?? null,
            args.cursor ?? null,
            receivedAt,
          ]
        );
        // Housekeeping only: deferring it keeps extra rows a little longer, which
        // can only add dedupe hits. No row is dropped early.
        if (ingressPruneGate.isDue(projectId)) pruneIngressEventsForProject(projectId, new Date(receivedAt));
      }
      db.run("commit");
    } catch (error) {
      try {
        db.run("rollback");
      } catch {
        // Preserve the original insert/prune failure.
      }
      throw error;
    }
    if (existing) {
      const resumable = args.resume === true
        && existing.run_claim == null
        && (existing.status === "received" || existing.status === "dispatched");
      if (!resumable) return toIngressEvent(existing);
      eventId = existing.id;
      logger.info("automations.ingress_event_resumed", { source: args.source, eventId, eventKey });
    }
    if (args.cursor) upsertIngressCursor(args.source, args.cursor);

    const trigger: TriggerContext = {
      triggerType: args.triggerType,
      ingressEventId: eventId,
      ingressSource: args.source,
      ingressEventKey: eventKey,
      eventName: args.eventName ?? undefined,
      summary: args.summary ?? undefined,
      author: args.author ?? undefined,
      labels: args.labels,
      paths: args.paths,
      keywords: args.keywords,
      branch: args.branch ?? undefined,
      targetBranch: args.targetBranch ?? undefined,
      draftState: args.draftState,
      reason: args.eventName ?? eventKey,
      scheduledAt: receivedAt,
      repo: args.repo ?? undefined,
      issue: args.issue ?? undefined,
      pr: args.pr ?? undefined,
      linear: args.linear ?? undefined,
      project: args.project ?? undefined,
      team: args.team ?? undefined,
      assignee: args.assignee ?? undefined,
      stateTransition: args.stateTransition ?? undefined,
      changedFields: args.changedFields,
      ...(args.linearAgent ? { linearAgent: args.linearAgent } : {}),
      ...(args.webhook ? { webhook: args.webhook } : {}),
    };

    const candidateRules = listRunnableRules()
      .filter((rule) => rule.enabled)
      .filter((rule) => !args.automationId || rule.id === args.automationId);
    const { laneBranch: ingressLaneBranch, laneName: ingressLaneName } = await resolveTriggerLaneInfo(trigger);
    const matched: AutomationRule[] = [];
    for (const rule of candidateRules) {
      const matches = rule.triggers.map((candidate) => triggerMatches(candidate, trigger, ingressLaneBranch, ingressLaneName));
      if (matches.some(Boolean)) matched.push(rule);
    }
    // One Linear agent session drives one chat: the first matching rule (in
    // rule order) answers it, and the others do not start a second run.
    if (args.linearAgent && matched.length > 1) matched.splice(1);
    if (!matched.length) {
      // Say so when the rule it was for runs on another computer.
      const elsewhere = listRules()
        .filter((rule) => rule.enabled && !ruleRunsHere(rule))
        .filter((rule) => !args.automationId || rule.id === args.automationId)
        .find((rule) => rule.triggers.some((candidate) => triggerMatches(candidate, trigger, ingressLaneBranch, ingressLaneName)));
      updateIngressEvent(eventId, {
        automation_ids_json: JSON.stringify([]),
        status: "ignored",
        summary: elsewhere
          ? `Matched '${elsewhere.name}', which ${elsewhere.needsNewerAde ? `needs a newer ${BRAND.NAME} here` : `runs on ${elsewhere.home?.name ?? "another computer"}`}.`
          : args.summary ?? "Ingress delivery did not match any enabled automation rules.",
        cursor: args.cursor ?? null,
      });
      return loadIngressEventRow(eventId) ? toIngressEvent(loadIngressEventRow(eventId)!) : null;
    }

    updateIngressEvent(eventId, {
      automation_ids_json: JSON.stringify(matched.map((rule) => rule.id)),
      status: "dispatched",
      cursor: args.cursor ?? null,
    });

    let firstError: string | null = null;
    for (const rule of matched) {
      try {
        await runRule(rule, trigger, { claimStart: () => claimIngressRunStart(eventId, runClaim) });
      } catch (error) {
        firstError = firstError ?? (error instanceof Error ? error.message : String(error));
      }
    }
    if (firstError) {
      updateIngressEvent(eventId, {
        status: "failed",
        error_message: firstError,
      });
    }
    return loadIngressEventRow(eventId) ? toIngressEvent(loadIngressEventRow(eventId)!) : null;
  };

  scheduledCleanupTimer = setInterval(() => {
    void sweepScheduledCleanups().catch((error) => {
      logger.warn("automations.scheduled_cleanup_sweep_failed", {
        error: error instanceof Error ? error.message : String(error),
      });
    });
  }, 60_000);
  scheduledCleanupTimer.unref?.();
  void sweepScheduledCleanups().catch((error) => {
    logger.warn("automations.scheduled_cleanup_initial_sweep_failed", {
      error: error instanceof Error ? error.message : String(error),
    });
  });

  syncFromConfig();
  void refreshWebhookGatewayStatus().catch((error) => {
    logger.warn("automations.webhook_gateway_status_failed", {
      error: error instanceof Error ? error.message : String(error),
    });
  });

  /**
   * The breaker under `lane.created`. The `origin` tag stops a rule's own
   * create-lane steps; this stops the rest (an agent a rule started, making
   * lanes with `daex`). More than `LANE_CREATED_BURST_LIMIT` lanes in a minute
   * that a rule would hear pauses the trigger, and it stays paused until no
   * lane has come for `LANE_CREATED_QUIET_MS`, so a loop stops instead of
   * running at the limit.
   */
  const LANE_CREATED_BURST_LIMIT = 12;
  const LANE_CREATED_BURST_WINDOW_MS = 60_000;
  const LANE_CREATED_QUIET_MS = 10 * 60_000;
  let laneCreatedDispatches: number[] = [];
  let laneCreatedPausedUntil = 0;

  return {
    syncFromConfig,

    bindRuntime(args: {
      budgetCapService?: ReturnType<typeof createBudgetCapService>;
    }) {
      budgetCapServiceRef = args.budgetCapService ?? budgetCapServiceRef;
    },

    bindAdeActionRegistry(registry: AutomationAdeActionRegistry | null) {
      adeActionRegistryRef = registry;
    },

    /**
     * What a rule on this machine can use. The builder on another machine
     * reads it to grey out steps this ADE does not have, instead of a raw
     * `action_not_callable` once the rule runs.
     */
    getCapabilities(): AutomationCapabilities {
      const registry = adeActionRegistryRef;
      // One build of the service map for every domain read below.
      const services = registry?.getServices?.() ?? null;
      const serviceFor = (domain: string) => (services
        ? (services[domain] ?? null) as Record<string, unknown> | null
        : registry?.getService(domain) ?? null);
      const cloud = serviceFor("cloud");
      return {
        triggerTypes: [...AUTOMATION_TRIGGER_TYPES],
        stepTypes: [...AUTOMATION_STEP_TYPES],
        laneModes: [...AUTOMATION_LANE_MODES],
        cloudLanes: typeof cloud?.lane_launch === "function" && typeof cloud?.lane_launch_status === "function",
        adeActions: registry
          ? registry.listDomains().flatMap((domain) => {
              const service = serviceFor(domain);
              // A service not bound yet is not proof of absence.
              return registry.listActions(domain)
                .filter((action) => !service || typeof service[action] === "function")
                .map((action) => `${domain}.${action}`);
            })
          : null,
      };
    },

    /**
     * Why an `ade-action` step cannot run on this machine, or null. Checked
     * when a rule is saved here, so a step this ADE lacks is refused in plain
     * words instead of failing on its first run.
     */
    adeActionStepProblem(domain: string, action: string): string | null {
      const registry = adeActionRegistryRef;
      if (!registry) return null;
      if (!registry.isAllowed(domain, action)) {
        return `The ${BRAND.NAME} on this machine can't run '${domain}.${action}' in an automation. Update ${BRAND.NAME} here, or remove the step.`;
      }
      const service = registry.getService(domain);
      if (service && typeof service[action] !== "function") {
        return `The ${BRAND.NAME} on this machine doesn't have '${domain}.${action}' yet. Update ${BRAND.NAME} here, then try again.`;
      }
      return null;
    },

    setLinearIngressAvailable(check: () => boolean) {
      linearIngressAvailableRef = check;
    },

    setLinearAgentHooks(hooks: AutomationLinearAgentHooks | null) {
      linearAgentHooksRef = hooks;
    },

    /** Every rule on this machine (enabled or not), for callers that filter by trigger. */
    listRules(): AutomationRule[] {
      return listRules();
    },

    /** Enabled rules on this machine whose triggers match a `linear.agent_*` event. */
    hasMatchingLinearAgentRule(args: { triggerType: AutomationTriggerType; team?: string | null; project?: string | null; labels?: string[] }): boolean {
      const trigger: TriggerContext = {
        triggerType: args.triggerType,
        team: args.team ?? undefined,
        project: args.project ?? undefined,
        labels: args.labels,
      };
      return listRunnableRules()
        .filter((rule) => rule.enabled)
        .some((rule) => rule.triggers.some((candidate) => triggerMatches(candidate, trigger, undefined, undefined)));
    },

    setCursorCloudIngressAvailable(check: () => boolean) {
      cursorCloudIngressAvailableRef = check;
    },

    setGithubPollingAvailable(check: () => boolean) {
      githubPollingAvailableRef = check;
    },

    hasEnabledGithubRules(): boolean {
      return enabledTriggerFamilies().github;
    },

    hasEnabledLinearRules(): boolean {
      return enabledTriggerFamilies().linear;
    },

    hasEnabledCursorCloudRules(): boolean {
      return enabledTriggerFamilies().cursor;
    },

    listScheduledCleanups(): AutomationScheduledCleanup[] {
      return listScheduledCleanups();
    },

    cancelScheduledCleanup(id: string): boolean {
      return cancelScheduledCleanup(id);
    },

    async runScheduledCleanupSweep(): Promise<void> {
      await sweepScheduledCleanups();
    },

    cancelRunForDeletedChat(args: { sessionId: string; runId?: string | null }): void {
      cancelRunForDeletedChat(args);
    },

    async notifyLaneMerged(args: LaneMergedNotification): Promise<boolean> {
      return await notifyLaneMerged(args);
    },

    list(): AutomationRuleSummary[] {
      const rules = listRules();
      const snapshot = projectConfigService.get();
      const localRuleIds = new Set((snapshot.local?.automations ?? []).map((rule) => rule?.id).filter((id): id is string => typeof id === "string" && id.trim().length > 0));
      const sharedRuleIds = new Set((snapshot.shared?.automations ?? []).map((rule) => rule?.id).filter((id): id is string => typeof id === "string" && id.trim().length > 0));
      const suiteIds = new Set((snapshot.effective.testSuites ?? []).map((suite) => suite.id));
      return rules.map((rule) => {
        const runRow = db.get<AutomationRunRow>(
          `
            select
              id, automation_id, chat_session_id, worker_run_id, worker_agent_id, queue_item_id, ingress_event_id, trigger_type, started_at, ended_at, status, execution_kind, queue_status,
              executor_mode, actions_completed, actions_total, error_message, verification_required, spend_usd,
              trigger_metadata, summary, confidence_json, billing_code
            from automation_runs
            where project_id = ? and automation_id = ?
            order by started_at desc
            limit 1
          `,
          [projectId, rule.id]
        );
        const runningRow = db.get<{ cnt: number }>(
          `select count(*) as cnt from automation_runs where project_id = ? and automation_id = ? and status in ('queued', 'running')`,
          [projectId, rule.id]
        );
        return {
          ...rule,
          lastRunAt: runRow?.started_at ?? null,
          nextRunAt: (() => {
            const scheduleTrigger = rule.triggers.find((trigger) => trigger.type === "schedule" && trigger.cron);
            return scheduleTrigger?.cron ? computeNextScheduleAt(scheduleTrigger.cron) : null;
          })(),
          lastRunStatus: runRow ? normalizeRunStatus(runRow.status, "failed") : null,
          running: (runningRow?.cnt ?? 0) > 0,
          queueCount: db.get<{ cnt: number }>(
            `select count(*) as cnt from automation_queue_items where project_id = ? and automation_id = ? and queue_status not in ('archived', 'ignored')`,
            [projectId, rule.id]
          )?.cnt ?? 0,
          paused: false,
          ignoredRunCount: db.get<{ cnt: number }>(
            `select count(*) as cnt from automation_queue_items where project_id = ? and automation_id = ? and queue_status = 'ignored'`,
            [projectId, rule.id]
          )?.cnt ?? 0,
          confidence: runRow ? normalizeConfidence(safeJsonParse(runRow.confidence_json ?? "null", null)) : null,
          homeGaps: homeGaps(rule, suiteIds),
          ...(isAdeCloudHome(rule.home) ? { cloud: cloudHome?.stateFor(rule.id) ?? null } : {}),
          source: rule.home
            ? "account"
            : localRuleIds.has(rule.id) && sharedRuleIds.has(rule.id)
            ? "merged"
            : localRuleIds.has(rule.id)
              ? "local"
              : "shared",
        };
      });
    },

    /**
     * Change which computer runs a rule that follows the account ("Runs on").
     * No device id means this computer. A rule kept on this computer only
     * (no remote, chat-scoped, signed out) has no other computer to go to.
     */
    setRunOn(args: { id: string; deviceId?: string | null; name?: string | null; cloud?: boolean }): AutomationRuleSummary[] {
      const id = args.id?.trim();
      if (!id) throw new Error("Automation id is required");
      const stored = (projectConfigService.get().local.automations ?? []).find((rule) => rule?.id === id);
      if (!stored) throw new Error(`Automation not found: ${id}`);
      const deviceId = args.deviceId?.trim() || null;
      const name = args.name?.trim() || null;
      if (args.cloud && deviceId) throw new Error(`Pick ${BRAND.CLOUD_NAME} or a computer, not both.`);
      if (deviceId && !name) throw new Error("Name the computer too (--name), so other computers can show it.");
      const current = findRule(id);
      // ADE Cloud as the home: ADE's server watches the trigger (C9); the brain's
      // registrar sends it the rule after the sync this write starts.
      projectConfigService.saveAutomationRule(stored, {
        home: args.cloud ? "ade-cloud" : deviceId ? { deviceId, name: name!, chosenAt: nowIso() } : "this-computer",
      });
      const saved = findRule(id);
      if (!saved?.home) {
        throw new Error(
          `'${saved?.name ?? id}' stays on this computer: it belongs to one chat, the project has no remote, or ${BRAND.NAME} is signed out, so no other computer can run it.`,
        );
      }
      syncFromConfig();
      emit({ type: "runs-updated", automationId: id });
      if (current?.home?.deviceId !== saved.home.deviceId) onRunOnChanged?.();
      return this.list();
    },

    /**
     * The rule compiled for ADE Cloud's server (C9, its home is ADE Cloud):
     * the trigger the server watches and each run's chat, as this ADE would
     * start it on ADE Cloud (`startRunOnAdeCloud`). The trigger's own facts
     * are filled in by the server. A problem when the rule can't run there.
     */
    cloudHomeSpec(id: string, originUrl: string): { spec: CloudAutomationSpec } | { problem: string } {
      const rule = findRule(id.trim());
      if (!rule) return { problem: `Automation not found: ${id}` };
      const problem = automationCloudHomeProblem(rule);
      if (problem) return { problem };
      let resolved: ReturnType<typeof resolveAutomationModelDescriptor>;
      try {
        resolved = resolveAutomationModelDescriptor(rule);
      } catch (error) {
        return { problem: error instanceof Error ? error.message : String(error) };
      }
      const resolvedChat = resolveChatProviderForDescriptor(resolved.modelDescriptor);
      const permissionConfig = buildPermissionConfig(rule, { publishPhase: false });
      const held = requiresPublishGate(rule) || rule.verification.mode === "dry-run";
      const permissions = held ? "plan" : resolveProviderPermissionMode(resolved.providerGroup, permissionConfig) ?? "full-auto";
      const effort = rule.execution?.session?.reasoningEffort ?? rule.modelConfig?.thinkingLevel ?? null;
      // The server fills the trigger's own facts and puts the untrusted-webhook notice before a webhook run's prompt.
      const lines = ruleInstructionLines({ rule, reviewProfile: rule.reviewProfile, promptText: rule.prompt?.trim() || null });
      // The zone a schedule is read in, and the prompt's `{{date}}` and `{{time}}` (stamped on every trigger when the rule moved there).
      const zone = rule.triggers.find((trigger) => trigger.type === "schedule" && trigger.timezone)?.timezone
        ?? rule.triggers.find((trigger) => trigger.timezone)?.timezone
        ?? localTimeZone();
      const triggers: CloudAutomationTrigger[] = rule.triggers.map((trigger) => {
        if (trigger.type === "schedule") return { kind: "schedule", cron: (trigger.cron ?? "").trim(), timezone: trigger.timezone ?? zone };
        if (trigger.type === "webhook") {
          return { kind: "webhook", hookId: trigger.webhook!.hookId, ...(trigger.webhook?.maxAgeMinutes ? { maxAgeMinutes: trigger.webhook.maxAgeMinutes } : {}) };
        }
        return { kind: "manual" };
      });
      const cloud = rule.execution?.cloud ?? null;
      return {
        spec: {
          name: rule.name,
          project: { origin: originUrl },
          triggers,
          sizeId: cloud?.sizeId ?? "small",
          chat: {
            provider: resolvedChat.provider,
            modelId: resolved.modelId,
            ...(effort ? { effort } : {}),
            permissions,
            ...(rule.execution?.session?.fastMode === true && modelSupportsFastMode(resolved.modelDescriptor) ? { fast: true } : {}),
            prompt: lines.join("\n"),
          },
          lane: { from: null },
          limits: { maxRunsPerHour: cloud?.maxRunsPerHour ?? null, keepComputer: cloud?.keepComputer === true },
          timezone: zone,
        },
      };
    },

    /** The editor changed a rule's home through `saveDraft`; see `onRunOnChanged`. */
    noteRunOnChanged(): void {
      onRunOnChanged?.();
    },

    toggle(args: { id: string; enabled: boolean }): AutomationRuleSummary[] {
      const id = args.id.trim();
      if (!id) return this.list();
      if (args.enabled) {
        const existingRule = findRule(id);
        // Another computer's gateway is its own business; this one never runs it.
        if (existingRule && ruleRunsHere(existingRule)) assertWebhookGatewayReadyForRule(existingRule);
      }
      const snapshot = projectConfigService.get();
      const stored = (snapshot.local.automations ?? []).find((rule) => rule?.id === id);
      if (!stored) throw new Error(`Automation not found: ${id}`);
      projectConfigService.saveAutomationRule({ ...stored, enabled: Boolean(args.enabled) });
      syncFromConfig();
      emit({ type: "runs-updated", automationId: id });
      return this.list();
    },

    deleteRule(args: { id: string }): AutomationRuleSummary[] {
      const id = args.id.trim();
      if (!id) return this.list();
      const deleted = findRule(id);
      if (!projectConfigService.deleteAutomationRule(id).deleted) {
        throw new Error(`Automation not found in local config: ${id}`);
      }
      if (deleted) {
        for (const listener of ruleDeletedListeners) {
          try {
            listener(deleted);
          } catch (error) {
            logger.warn("automations.rule_deleted_listener_failed", {
              automationId: id,
              error: error instanceof Error ? error.message : String(error),
            });
          }
        }
      }
      // A later rule that reuses this id starts with a fresh attempt budget.
      clearRunCount(id);
      syncFromConfig();
      emit({ type: "runs-updated", automationId: id });
      return this.list();
    },

    async triggerManually(args: AutomationManualTriggerRequest): Promise<AutomationRun> {
      const id = args.id.trim();
      if (!id) throw new Error("Automation id is required");
      const rule = findRule(id);
      if (!rule) throw new Error(`Automation not found: ${id}`);
      // Run now for a rule homed on ADE Cloud: the server starts it on its own computer.
      if (isAdeCloudHome(rule.home) && !args.dryRun && cloudHome) return await cloudHome.runNow(rule);
      if (!ruleRunsHere(rule) && !args.dryRun) throw new Error(notHomeMessage(rule));
      const laneId = typeof args.laneId === "string" && args.laneId.trim().length ? args.laneId.trim() : undefined;
      if (automationRunNeedsLane(rule) && !laneId) {
        throw new Error(missingTriggerLaneMessage({ triggerType: "manual" }));
      }
      const run = await runRule(rule, {
        triggerType: "manual",
        laneId,
        reason: id,
        scheduledAt: nowIso(),
        reviewProfileOverride: args.reviewProfileOverride ?? null,
        verboseTrace: Boolean(args.verboseTrace),
      }, { dryRun: Boolean(args.dryRun) });
      if (!run) throw new Error(`Automation '${id}' changed before it could run.`);
      return run;
    },

    /** What a test of the rule will do, with this event's values. Changes nothing. */
    planTest(args: AutomationTestRequest): Promise<AutomationTestPlan> {
      const rule = findRule(args.id?.trim() ?? "");
      if (!rule) throw new Error(`Automation not found: ${args.id}`);
      return testRuns.planTest(rule, args);
    },

    /** Start a safe or live test; answers once the run exists. */
    runTest(args: AutomationTestRequest): Promise<AutomationRun> {
      return runTest(args);
    },

    /** Delete the lanes a finished test made. */
    cleanUpTestRun(args: { runId: string }): Promise<AutomationTestCleanupResult> {
      return cleanUpTestRun(args);
    },

    getHistory(args: { id: string; limit?: number }): AutomationRun[] {
      const id = args.id.trim();
      if (!id) return [];
      const limit = typeof args.limit === "number" ? Math.max(1, Math.min(500, Math.floor(args.limit))) : 80;
      const rows = db.all<AutomationRunRow>(
        `
          select
            id, automation_id, chat_session_id, worker_run_id, worker_agent_id, queue_item_id, ingress_event_id, trigger_type, started_at, ended_at, status, execution_kind, queue_status,
            executor_mode, actions_completed, actions_total, error_message, verification_required, spend_usd,
            trigger_metadata, summary, confidence_json, billing_code
          from automation_runs
          where project_id = ? and automation_id = ?
          order by started_at desc
          limit ?
        `,
        [projectId, id, limit]
      );
      return rows.map((row) => toRun(loadRunRow(row.id) ?? row));
    },

    listRuns(args: AutomationRunListArgs = {}): AutomationRun[] {
      const limit = typeof args.limit === "number" ? Math.max(1, Math.min(500, Math.floor(args.limit))) : 100;
      const clauses = ["project_id = ?"];
      const params: SqlValue[] = [projectId];
      if (args.automationId?.trim()) {
        clauses.push("automation_id = ?");
        params.push(args.automationId.trim());
      }
      if (args.status && args.status !== "all") {
        clauses.push("status = ?");
        params.push(args.status);
      }
      params.push(limit);
      const rows = db.all<AutomationRunRow>(
        `
          select
            id, automation_id, chat_session_id, worker_run_id, worker_agent_id, queue_item_id, ingress_event_id, trigger_type, started_at, ended_at, status, execution_kind, queue_status,
            executor_mode, actions_completed, actions_total, error_message, verification_required, spend_usd,
            trigger_metadata, summary, confidence_json, billing_code
          from automation_runs
          where ${clauses.join(" and ")}
          order by started_at desc
          limit ?
        `,
        params
      );
      return rows.map((row) => toRun(row));
    },

    async getRunDetail(args: { runId: string }): Promise<AutomationRunDetail | null> {
      const runId = args.runId.trim();
      if (!runId) return null;
      const runRow = loadRunRow(runId);
      if (!runRow) return null;
      const refreshed = loadRunRow(runId) ?? runRow;
      const actions = db.all<AutomationActionRow>(
        `
          select id, run_id, action_index, action_type, started_at, ended_at, status, error_message, output
          from automation_action_results
          where project_id = ? and run_id = ?
          order by action_index asc
        `,
        [projectId, runId]
      );
      const chatSession = refreshed.chat_session_id && agentChatServiceRef
        ? await agentChatServiceRef.getSessionSummary(refreshed.chat_session_id)
        : null;
      return {
        run: toRun(refreshed),
        rule: findRule(refreshed.automation_id),
        chatSession,
        actions: actions.map(toAction),
        ingressEvent: (() => { const row = refreshed.ingress_event_id ? loadIngressEventRow(refreshed.ingress_event_id) : null; return row ? toIngressEvent(row) : null; })(),
      };
    },

    getIngressStatus(): AutomationIngressStatus {
      const publicUrl = readWebhookGatewayPublicUrl();
      const forcedReady = firstEnvValue(["ADE_WEBHOOK_GATEWAY_READY", "ADE_AUTOMATION_WEBHOOK_READY"]) === "1";
      const provider = inferWebhookGatewayProvider(publicUrl, ingressStatusRef.webhookGateway.tailscale.available);
      const ready = forcedReady || Boolean(publicUrl && provider === "custom") || (
        Boolean(publicUrl)
        && publicUrl === ingressStatusRef.webhookGateway.publicUrl
        && ingressStatusRef.webhookGateway.ready
      );
      ingressStatusRef = {
        ...ingressStatusRef,
        webhookGateway: {
          ...ingressStatusRef.webhookGateway,
          publicUrl,
          ready,
          enabled: ready || Boolean(publicUrl),
          provider,
          status: ready
            ? "online"
            : publicUrl && provider === "tailscale"
              ? "pending-approval"
            : ingressStatusRef.webhookGateway.status === "online"
              ? "needs-public-url"
              : ingressStatusRef.webhookGateway.status,
        },
      };
      return {
        ...ingressStatusRef,
        delivery: computeDeliveryStatuses(),
      };
    },

    listIngressEvents(limit = 20): AutomationIngressEventRecord[] {
      return listRecentIngressEvents(limit);
    },

    updateIngressStatus,

    async refreshWebhookGatewayStatus(): Promise<AutomationWebhookGatewayStatus> {
      return await refreshWebhookGatewayStatus();
    },

    async setWebhookGatewayPublicUrl(args: { publicUrl?: string | null } = {}): Promise<AutomationWebhookGatewayStatus> {
      const raw = args.publicUrl?.trim() ?? "";
      const publicUrl = normalizePublicWebhookUrl(raw);
      if (raw && !publicUrl) {
        throw new Error("Webhook gateway URL must be a public HTTPS URL.");
      }
      const snapshot = projectConfigService.get();
      const local = { ...(snapshot.local ?? {}) };
      local.ui = { ...(local.ui ?? {}) };
      if (publicUrl) local.ui.webhookGatewayPublicUrl = publicUrl;
      else delete local.ui.webhookGatewayPublicUrl;
      projectConfigService.save({ shared: snapshot.shared, local });
      return await refreshWebhookGatewayStatus();
    },

    assertWebhookGatewayReadyForRule(rule: Pick<AutomationRule, "name" | "triggers" | "trigger">): void {
      assertWebhookGatewayReadyForRule(rule);
    },

    getIngressCursor(source: AutomationIngressSource): string | null {
      return getIngressCursor(source);
    },

    setIngressCursor(args: { source: AutomationIngressSource; cursor: string | null }) {
      upsertIngressCursor(args.source, args.cursor);
      updateIngressStatus({
        githubRelay: args.source === "github-relay" ? { lastCursor: args.cursor } : undefined,
      });
    },

    async dispatchIngressTrigger(args: Parameters<typeof dispatchIngressTrigger>[0]): Promise<AutomationIngressEventRecord | null> {
      return await dispatchIngressTrigger(args);
    },

    listUnstartedIngressEventKeys(sources: readonly AutomationIngressSource[]) {
      return listUnstartedIngressEventKeys(sources);
    },

    /**
     * ADE Cloud's side of cloud-homed rules (the brain's registrar, C9): the
     * server state `list` reads (at most once a minute; `runs-updated` when it
     * has news), and Run now on the server.
     */
    setCloudHome(source: AutomationCloudHomeSource | null): void {
      cloudHome = source;
    },

    /** Tells the editor a cloud-homed rule's server state changed. */
    noteCloudHomeStateChanged(): void {
      emit({ type: "runs-updated" });
    },

    onRuleDeleted(listener: (rule: AutomationRule) => void): () => void {
      ruleDeletedListeners.add(listener);
      return () => ruleDeletedListeners.delete(listener);
    },

    /** Tell open Automations views that a webhook URL's delivery log changed. */
    notifyWebhookDeliveries(hookId: string) {
      emit({ type: "webhook-deliveries-updated", hookId });
    },

    onSessionEnded(args: { laneId: string; sessionId: string; provider?: string | null; modelId?: string | null }) {
      const session: TriggerSessionContext = {
        sessionId: args.sessionId,
        ...(args.provider?.trim() ? { provider: args.provider.trim() } : {}),
        ...(args.modelId?.trim() ? { modelId: args.modelId.trim() } : {}),
        ...(args.laneId ? { laneId: args.laneId } : {}),
      };
      void dispatchTrigger({
        triggerType: "session-end",
        laneId: args.laneId,
        sessionId: args.sessionId,
        branch: resolveLaneBranch(args.laneId),
        reason: "session_end",
        session,
      });
      // Second, narrower signal: the session is over and the lane has nothing
      // open to review. The PR lookup is local (the synced projection), so it
      // costs nothing when no rule listens.
      if (laneHasOpenPullRequest(args.laneId)) return;
      dispatchSessionTrigger({
        triggerType: "session.ended_without_pr",
        reason: "session_end_without_pr",
        sessionId: args.sessionId,
        laneId: args.laneId,
        session,
      });
    },

    /**
     * Host callback for a chat's settle that landed on this host. The session
     * service reports the chat the caller settled, not the subagents that
     * followed it, and not a shell or a tracked CLI session.
     */
    onSessionSettled(args: AutomationSessionSettled) {
      const sessionId = args.sessionId?.trim();
      if (!sessionId) return;
      const laneId = args.laneId?.trim() || undefined;
      dispatchSessionTrigger({
        triggerType: "session.settled",
        reason: "session_settled",
        sessionId,
        laneId,
        session: {
          sessionId,
          ...(args.provider?.trim() ? { provider: args.provider.trim() } : {}),
          ...(laneId ? { laneId } : {}),
        },
      });
    },

    /**
     * Host callback for provider-reported session failures. The chat runtime
     * calls this from `agentChatService.commitChatEvent` once it has decided a
     * turn hit a usage limit or failed; automations never inspect chat events
     * themselves.
     */
    onSessionSignal(signal: AutomationSessionSignal) {
      const sessionId = signal.sessionId?.trim();
      if (!sessionId) return;
      const laneId = signal.laneId?.trim() || undefined;
      dispatchSessionTrigger({
        triggerType: signal.kind === "limit_reached" ? "session.limit_reached" : "session.failed",
        reason: signal.kind === "limit_reached" ? "session_limit_reached" : "session_failed",
        sessionId,
        laneId,
        summary: signal.summary?.trim() || undefined,
        session: {
          sessionId,
          ...(signal.provider?.trim() ? { provider: signal.provider.trim() } : {}),
          ...(signal.modelId?.trim() ? { modelId: signal.modelId.trim() } : {}),
          ...(laneId ? { laneId } : {}),
          ...(signal.kind === "limit_reached" && signal.resetAt?.trim() ? { resetAt: signal.resetAt.trim() } : {}),
        },
      });
    },

    onHeadChanged(args: { laneId: string; preHeadSha: string | null; postHeadSha: string | null; reason: string }) {
      if (!args.postHeadSha || args.postHeadSha === args.preHeadSha) return;
      void dispatchTrigger({
        triggerType: "git.commit",
        laneId: args.laneId,
        commitSha: args.postHeadSha,
        branch: resolveLaneBranch(args.laneId),
        reason: args.reason,
      });
    },

    onGitPushed(args: { laneId: string; branchRef?: string | null; summary?: string | null }) {
      const branch = (args.branchRef ?? "").trim() || resolveLaneBranch(args.laneId) || "";
      void dispatchTrigger({
        triggerType: "git.push",
        laneId: args.laneId,
        branch: branch || undefined,
        reason: "git_push",
        scheduledAt: nowIso(),
        summary: args.summary ?? undefined,
      });
    },

    onLaneCreated(args: { laneId: string; laneName: string; branchRef?: string | null; folder?: string | null }) {
      const listened = listRunnableRules().some((rule) => rule.enabled
        && rule.triggers.some((trigger) => triggerTypesMatch(trigger.type, "lane.created")));
      if (!listened) return;
      const now = Date.now();
      if (now < laneCreatedPausedUntil) {
        // Still coming: the pause waits for a quiet stretch. Logged once, when it began.
        laneCreatedPausedUntil = now + LANE_CREATED_QUIET_MS;
        return;
      }
      laneCreatedDispatches = laneCreatedDispatches.filter((at) => now - at < LANE_CREATED_BURST_WINDOW_MS);
      if (laneCreatedDispatches.length >= LANE_CREATED_BURST_LIMIT) {
        laneCreatedPausedUntil = now + LANE_CREATED_QUIET_MS;
        laneCreatedDispatches = [];
        logger.error("automations.lane_created.paused", { laneId: args.laneId, limit: LANE_CREATED_BURST_LIMIT });
        return;
      }
      laneCreatedDispatches.push(now);
      const keywords = dedupeStrings([args.folder]);
      void dispatchTrigger({
        triggerType: "lane.created",
        laneId: args.laneId,
        laneName: args.laneName,
        branch: args.branchRef ?? undefined,
        keywords,
        summary: `Lane created: ${args.laneName}`,
        reason: "lane_created",
        scheduledAt: nowIso(),
      }).catch((error) => {
        logger.warn("automations.lane_created.failed", { laneId: args.laneId, error: error instanceof Error ? error.message : String(error) });
      });
    },

    onLaneArchived(args: { laneId: string; laneName: string; branchRef?: string | null; folder?: string | null }) {
      const keywords = dedupeStrings([args.folder, "archived"]);
      void dispatchTrigger({
        triggerType: "lane.archived",
        laneId: args.laneId,
        laneName: args.laneName,
        branch: args.branchRef ?? undefined,
        keywords,
        summary: `Lane archived: ${args.laneName}`,
        reason: "lane_archived",
        scheduledAt: nowIso(),
      }).catch((error) => {
        logger.warn("automations.lane_archived.failed", { laneId: args.laneId, error: error instanceof Error ? error.message : String(error) });
      });
    },

    onPullRequestChanged(args: {
      pr: PrSummary;
      previousState?: PrSummary["state"] | null;
      previousChecksStatus?: PrSummary["checksStatus"] | null;
      previousReviewStatus?: PrSummary["reviewStatus"] | null;
      /** The poller announced this PR's head red: confirmed on that head, once. */
      checksFailureAnnounced?: boolean;
      prChanged?: boolean;
    }) {
      const stateTransition =
        args.previousState && args.previousState !== args.pr.state
          ? `${args.previousState}->${args.pr.state}`
          : undefined;
      const changedFields = dedupeStrings([
        args.previousState !== args.pr.state ? "state" : null,
        args.previousChecksStatus !== args.pr.checksStatus ? "checksStatus" : null,
        args.previousReviewStatus !== args.pr.reviewStatus ? "reviewStatus" : null,
      ]);
      const baseContext = {
        laneId: args.pr.laneId,
        branch: args.pr.headBranch,
        targetBranch: args.pr.baseBranch,
        labels: [args.pr.state, args.pr.reviewStatus, args.pr.checksStatus],
        summary: args.pr.title,
        keywords: dedupeStrings([
          args.pr.title,
          args.pr.state,
          args.pr.reviewStatus,
          args.pr.checksStatus,
          args.pr.githubPrNumber ? `#${args.pr.githubPrNumber}` : null,
        ]),
        draftState: args.pr.state === "draft" ? "draft" as const : "ready" as const,
        reason: args.pr.id,
        scheduledAt: nowIso(),
      };
      if (!args.previousState) {
        void dispatchTrigger({ triggerType: "git.pr_opened", ...baseContext });
        return;
      }
      // The poller announces a head red once it has seen that head failing
      // twice (a new head's first poll can carry the old head's checks) and
      // never on its first look at a PR, so failures present at startup stay
      // quiet. The per-commit claim keeps a second brain on the project from firing it too.
      if (args.checksFailureAnnounced) notifyPrChecksFailed(args.pr, baseContext);
      if (args.prChanged === false) return;
      if (args.pr.state === "merged" && args.previousState !== "merged") {
        void dispatchTrigger({
          triggerType: "git.pr_merged",
          ...baseContext,
          stateTransition,
        });
        void (async () => {
          const lanes = await laneService.list({ includeArchived: true, includeStatus: false });
          const laneName = lanes.find((lane) => lane.id === args.pr.laneId)?.name
            ?? args.pr.headBranch
            ?? args.pr.title;
          await notifyLaneMerged({
            laneId: args.pr.laneId,
            laneName,
            branch: args.pr.headBranch,
            prNumber: args.pr.githubPrNumber,
            prUrl: args.pr.githubUrl,
            prTitle: args.pr.title,
            targetBranch: args.pr.baseBranch,
            repo: args.pr.repoOwner && args.pr.repoName
              ? `${args.pr.repoOwner}/${args.pr.repoName}`
              : null,
          });
        })().catch((error) => {
          logger.warn("automations.lane_merged_dispatch_failed", {
            laneId: args.pr.laneId,
            prNumber: args.pr.githubPrNumber,
            error: error instanceof Error ? error.message : String(error),
          });
        });
        return;
      }
      if (args.pr.state === "closed" && args.previousState !== "closed") {
        void dispatchTrigger({
          triggerType: "git.pr_closed",
          ...baseContext,
          stateTransition,
        });
        return;
      }
      void dispatchTrigger({
        triggerType: "git.pr_updated",
        ...baseContext,
        stateTransition,
        changedFields,
      });
    },

    onLinearIssueChanged(args: {
      issue: NormalizedLinearIssue;
      previousAssigneeId?: string | null;
      previousAssigneeName?: string | null;
    }) {
      const issue = args.issue;
      const changedFields: string[] = [];
      if (!issue.previousStateId) changedFields.push("created");
      if ((issue.previousStateId ?? null) !== issue.stateId) changedFields.push("state");
      if ((args.previousAssigneeId ?? null) !== issue.assigneeId) changedFields.push("assignee");
      const stateTransition =
        issue.previousStateName && issue.previousStateName !== issue.stateName
          ? `${issue.previousStateName}->${issue.stateName}`
          : undefined;
      const common = {
        project: issue.projectSlug,
        team: issue.teamKey,
        assignee: issue.assigneeName ?? undefined,
        labels: issue.labels,
        keywords: dedupeStrings([
          issue.identifier,
          issue.title,
          issue.priorityLabel,
          issue.stateName,
          issue.assigneeName,
          args.previousAssigneeName,
        ]),
        summary: `${issue.identifier}: ${issue.title}`,
        stateTransition,
        changedFields,
        scheduledAt: nowIso(),
        reason: issue.identifier,
      };
      if (!issue.previousStateId) {
        void dispatchTrigger({ triggerType: "linear.issue_created", ...common });
      }
      if ((args.previousAssigneeId ?? null) !== issue.assigneeId && issue.assigneeId) {
        void dispatchTrigger({ triggerType: "linear.issue_assigned", ...common });
      }
      if (changedFields.includes("state")) {
        void dispatchTrigger({ triggerType: "linear.issue_status_changed", ...common });
      }
      if (changedFields.length > 0) {
        void dispatchTrigger({ triggerType: "linear.issue_updated", ...common });
      }
    },


    reloadFromConfig() {
      syncFromConfig();
      emit({ type: "runs-updated" });
    },

    /**
     * After the machine thawed (a DAEX Cloud computer woke): every cron task
     * is stopped and scheduled again, so its next slot is read from the wall
     * clock and not from a timer that was frozen with the machine.
     */
    rearmSchedulesAfterFreeze(): void {
      try {
        // Read first: a config that can't be read now leaves the running tasks armed.
        const rules = listRunnableRules();
        stopScheduleTasks();
        syncFromRules(rules);
      } catch (error) {
        logger.warn("automations.schedule.rearm_failed", {
          error: error instanceof Error ? error.message : String(error),
        });
      }
    },

    dispose() {
      if (scheduledCleanupTimer) {
        clearInterval(scheduledCleanupTimer);
        scheduledCleanupTimer = null;
      }
      stopScheduleTasks();
      for (const watcher of fileWatchers.values()) {
        void watcher.close().catch(() => {});
      }
      fileWatchers.clear();
      for (const timer of fileChangeDebounceTimers.values()) {
        clearTimeout(timer);
      }
      fileChangeDebounceTimers.clear();
      fileChangeDebounceBatches.clear();
    }
  };
}
