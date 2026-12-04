import { normalizeCompactionSettings } from "../../../shared/compactionSettings";
import { isIanaTimeZone, parseAutomationCloudTarget } from "../../../shared/automationCloud";
import { ADE_CLOUD_HOME_DEVICE_ID, ADE_CLOUD_HOME_NAME, isAdeCloudHome } from "../../../shared/automationHome";
import { LANE_SETUP_PLATFORM_FIELDS } from "../../../shared/laneSetupPlatform";
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { YAML } from "../shared/lazyPackages";
import { loadNodeCron } from "../shared/lazyPackages";
import { z } from "zod";
import type {
  AiConfig,
  AiCustomProviderConfig,
  AiFeatureKey,
  AiTaskRoutingKey,
  AiTaskRoutingRule,
  AutomationAction,
  AutomationActionType,
  AutomationActiveHours,
  AutomationContextSource,
  AutomationExecution,
  AutomationExecutor,
  AutomationGuardrails,
  AutomationMode,
  AutomationOutputs,
  AutomationRule,
  AutomationRuleOrigin,
  AutomationRuleScope,
  AutomationRuleHome,
  AutomationRuleLocalReason,
  AutomationReviewProfile,
  AutomationRunQueueStatus,
  AutomationToolFamily,
  AutomationTrigger,
  AutomationTriggerType,
  AutomationVerification,
  ConfigAutomationRule,
  ConfigLaneOverlayPolicy,
  ConfigLaneTemplate,
  ConfigTestSuiteDefinition,
  EnvironmentMapping,
  EffectiveProjectConfig,
  LaneDependencyInstallConfig,
  LaneDockerConfig,
  LaneEnvFileConfig,
  LaneEnvInitConfig,
  LaneOverlayMatch,
  LaneOverlayOverrides,
  LaneOverlayPolicy,
  LaneMountPointConfig,
  LaneCopyPathConfig,
  LaneSetupScriptConfig,
  LaneCleanupConfig,
  LaneTemplate,
  LaneType,
  ProjectConfigCandidate,
  ProjectConfigDiff,
  ProjectConfigFile,
  ProjectConfigSnapshot,
  ProjectConfigTrust,
  ProjectConfigValidationIssue,
  ProjectConfigValidationResult,
  ProviderMode,
  LinearAutoDispatchAction,
  LinearSyncConfig,
  ModelConfig,
  ProjectIdentityConfig,
  TestSuiteDefinition,
  TestSuiteTag
} from "../../../shared/types";
import { AUTOMATION_TRIGGER_TYPES, NO_DEFAULT_LANE_TEMPLATE, isPullRequestTriggerType } from "../../../shared/types";
import {
  laneSetupScriptIsConfigured,
  PROJECT_CONFIG_CHANGED_ON_DISK,
} from "../../../shared/types/config";
import { mergeLaneEnvInitConfig } from "../lanes/laneEnvInitMerge";
import type { Logger } from "../logging/logger";
import type { AdeDb } from "../state/kvDb";
import { isRecord, resolvePathWithinRoot } from "../shared/utils";
import {
  CARRY_OVER_EXECUTABLE_KEYS,
  CARRY_OVER_IMPORTABLE_KEYS,
  collectSkippedConfigPaths,
  hasConfigKeyValue,
  sanitizeCarryOverAiConfig,
} from "./projectConfigCarryOver";
import { initializeOrRepairAdeProject } from "../projects/adeProjectService";
import { writeFileAtomic as durableWriteFileAtomic } from "../state/durableFile";
import { codedError, encodeCodedErrorMessage } from "../../../shared/codedError";
import { markExpected } from "../../../shared/expectedError";
import { normalizeAutomationAgentLimits } from "../../../shared/automationLimits";
import { normalizeWebhookTriggerConfig } from "../../../shared/automationWebhooks";
import type { AutomationRuleAccountStore } from "../automations/automationRuleAccountStore";
import { createAutomationRuleAccountSync, type AutomationRuleAccountSync, type CloudHomesView } from "../automations/automationRuleAccountSync";
import { createProjectConfigAccountLayer, type ProjectConfigAccountBackend, type ProjectConfigAccountLayer, type ProjectSettingReach } from "./projectConfigAccountLayer";
import { BRAND } from "../../../shared/brand";
import { normalizeBudgetCapConfig } from "../../../shared/spendCap";

const VERSION = 1;
const AUTOMATION_TOOL_FAMILIES: AutomationToolFamily[] = [
  "repo",
  "git",
  "tests",
  "github",
  "linear",
  "browser",
];
const AUTOMATION_TRIGGER_TYPE_SET = new Set<string>(AUTOMATION_TRIGGER_TYPES);
const AUTOMATION_ACTION_TYPE_SET = new Set<string>([
  "create-lane",
  "delete-lane",
  "agent-session",
  "predict-conflicts",
  "run-tests",
  "run-command",
  "ade-action",
]);
const OPTIONAL_STRING_SCHEMA = z.string().optional().catch(undefined);
const OPTIONAL_NUMBER_SCHEMA = z.number().finite().optional().catch(undefined);
const OPTIONAL_BOOL_SCHEMA = z.boolean().optional().catch(undefined);
const STRING_ARRAY_SCHEMA = z.array(z.unknown())
  .transform((values) => values
    .filter((value): value is string => typeof value === "string")
    .map((value) => value.trim())
    .filter(Boolean))
  .optional()
  .catch(() => undefined);
const STRING_MAP_SCHEMA = z.record(z.string(), z.unknown())
  .transform((value) => {
    const out: Record<string, string> = {};
    for (const [key, entry] of Object.entries(value)) {
      if (typeof entry === "string") out[key] = entry;
    }
    return out;
  })
  .optional()
  .catch(() => undefined);

function writeFileAtomicSync(target: string, data: string): void {
  durableWriteFileAtomic(target, data, { mode: 0o600, fsync: true });
}

function isPathWithinProjectRoot(projectRoot: string, candidate: string, opts: { allowMissing?: boolean } = {}): boolean {
  try {
    resolvePathWithinRoot(projectRoot, candidate, opts);
    return true;
  } catch {
    return false;
  }
}

function asString(value: unknown): string | undefined {
  return OPTIONAL_STRING_SCHEMA.parse(value);
}

function asStringArray(value: unknown): string[] | undefined {
  return STRING_ARRAY_SCHEMA.parse(value);
}

function asLaneTypeArray(value: unknown): LaneType[] | undefined {
  const out = asStringArray(value);
  if (!out) return undefined;
  const laneTypes = out.filter((laneType): laneType is LaneType =>
    laneType === "primary" || laneType === "worktree" || laneType === "attached"
  );
  return laneTypes;
}

function asNumber(value: unknown): number | undefined {
  return OPTIONAL_NUMBER_SCHEMA.parse(value);
}

function asBool(value: unknown): boolean | undefined {
  return OPTIONAL_BOOL_SCHEMA.parse(value);
}

function asNewLaneBaseSource(value: unknown): "local" | "remote" | undefined {
  return value === "local" || value === "remote" ? value : undefined;
}

function asStringMap(value: unknown): Record<string, string> | undefined {
  return STRING_MAP_SCHEMA.parse(value);
}

function normalizeConfigPath(value: string): string {
  return value.trim().replace(/\\/g, "/");
}

function isAbsoluteOnAnyPlatform(value: string): boolean {
  return path.isAbsolute(value) || path.win32.isAbsolute(value) || path.posix.isAbsolute(value);
}

function isLikelyForeignAbsolutePath(value: string): boolean {
  const normalized = normalizeConfigPath(value);
  if (path.sep === "/") {
    return /^[A-Za-z]:\//.test(normalized) || normalized.startsWith("//");
  }
  return normalized.startsWith("/") && !/^[A-Za-z]:\//.test(normalized);
}

function normalizedPathSegments(value: string): string[] {
  return normalizeConfigPath(value)
    .replace(/^[A-Za-z]:\/?/, "")
    .replace(/^\/\/[^/]+\/[^/]+\/?/, "")
    .split("/")
    .filter(Boolean);
}

function inferProjectRelativePath(projectRoot: string, candidate: string): string | null {
  const rootSegments = normalizedPathSegments(projectRoot);
  const candidateSegments = normalizedPathSegments(candidate);
  if (!rootSegments.length || !candidateSegments.length) return null;

  if (candidateSegments.length >= rootSegments.length) {
    for (let i = 0; i <= candidateSegments.length - rootSegments.length; i += 1) {
      const matchesRoot = rootSegments.every((segment, offset) => candidateSegments[i + offset] === segment);
      if (matchesRoot) {
        return candidateSegments.slice(i + rootSegments.length).join("/") || ".";
      }
    }
  }

  const projectDirName = rootSegments[rootSegments.length - 1];
  const projectDirIndex = candidateSegments.lastIndexOf(projectDirName);
  if (projectDirIndex === -1) return null;
  return candidateSegments.slice(projectDirIndex + 1).join("/") || ".";
}

function projectRelativePath(projectRoot: string, absolutePath: string, basePath: string): string | null {
  if (!isAbsoluteOnAnyPlatform(absolutePath)) return null;
  const nativeAbsolute = path.isAbsolute(absolutePath);
  if (!nativeAbsolute || isLikelyForeignAbsolutePath(absolutePath)) {
    const projectRelative = inferProjectRelativePath(projectRoot, absolutePath);
    const baseRelative = inferProjectRelativePath(projectRoot, basePath);
    if (projectRelative == null || baseRelative == null) return null;
    const relative = path.posix.relative(baseRelative === "." ? "" : baseRelative, projectRelative);
    return relative || ".";
  }
  try {
    const resolved = resolvePathWithinRoot(projectRoot, absolutePath, { allowMissing: true });
    const resolvedBase = resolvePathWithinRoot(projectRoot, basePath, { allowMissing: true });
    const relative = path.relative(resolvedBase, resolved).replace(/\\/g, "/");
    return relative || ".";
  } catch {
    return null;
  }
}

function normalizeProjectCwd(projectRoot: string, cwd: string | undefined): string | undefined {
  if (cwd == null) return undefined;
  const normalized = normalizeConfigPath(cwd);
  if (!normalized) return normalized;
  return projectRelativePath(projectRoot, normalized, projectRoot) ?? normalized;
}

function normalizeProjectCommand(projectRoot: string, command: string[] | undefined, cwd: string | undefined): string[] | undefined {
  if (!command) return undefined;
  const normalizedCommand = command.map((part) => part.trim()).filter(Boolean);
  const executable = normalizedCommand[0];
  if (!executable) return normalizedCommand;

  const normalizedExecutable = normalizeConfigPath(executable);
  const normalizedCwd = normalizeProjectCwd(projectRoot, cwd) ?? ".";
  const absoluteCwd = path.isAbsolute(normalizedCwd)
    ? normalizedCwd
    : path.join(projectRoot, normalizedCwd);
  const portableExecutable = projectRelativePath(projectRoot, normalizedExecutable, absoluteCwd);
  if (portableExecutable == null) return [normalizedExecutable, ...normalizedCommand.slice(1)];

  const executablePath = portableExecutable.includes("/") || portableExecutable.startsWith(".")
    ? portableExecutable
    : `./${portableExecutable}`;
  return [executablePath, ...normalizedCommand.slice(1)];
}

function normalizeConfigFilePaths(config: ProjectConfigFile, projectRoot: string): ProjectConfigFile {
  return {
    ...config,
    testSuites: (config.testSuites ?? []).map((suite) => {
      const cwd = normalizeProjectCwd(projectRoot, suite.cwd);
      return {
        ...suite,
        ...(suite.command ? { command: normalizeProjectCommand(projectRoot, suite.command, cwd) } : {}),
        ...(cwd != null ? { cwd } : {})
      };
    }),
    laneOverlayPolicies: (config.laneOverlayPolicies ?? []).map((policy) => ({
      ...policy,
      ...(policy.overrides?.cwd
        ? { overrides: { ...policy.overrides, cwd: normalizeProjectCwd(projectRoot, policy.overrides.cwd) } }
        : {})
    }))
  };
}

function coerceWorkerSafetyPolicy(value: unknown): AiConfig["workerSafety"] {
  if (!isRecord(value)) return undefined;
  const permissionLevel = asString(value.permissionLevel)?.trim();
  if (permissionLevel !== "read-only" && permissionLevel !== "edit" && permissionLevel !== "full-auto") {
    return undefined;
  }
  const sandbox = asBool(value.sandbox);
  const allowedTools = asStringArray(value.allowedTools);
  const deniedTools = asStringArray(value.deniedTools);
  return {
    permissionLevel,
    ...(sandbox != null ? { sandbox } : {}),
    ...(allowedTools ? { allowedTools } : {}),
    ...(deniedTools ? { deniedTools } : {}),
  };
}

function mergeWorkerSafetyPolicy(
  sharedWorkerSafety?: AiConfig["workerSafety"],
  localWorkerSafety?: AiConfig["workerSafety"]
): AiConfig["workerSafety"] {
  if (!sharedWorkerSafety && !localWorkerSafety) return undefined;
  return coerceWorkerSafetyPolicy({
    ...(sharedWorkerSafety ?? {}),
    ...(localWorkerSafety ?? {}),
  });
}

function coerceAiChatConfig(value: unknown): AiConfig["chat"] {
  if (!isRecord(value)) return undefined;
  const chat: NonNullable<AiConfig["chat"]> = {};
  const chatProvider = asString(value.defaultProvider)?.trim();
  if (chatProvider === "codex" || chatProvider === "claude" || chatProvider === "cursor" || chatProvider === "opencode" || chatProvider === "last_used") {
    chat.defaultProvider = chatProvider;
  }
  const approvalPolicy = asString(value.defaultApprovalPolicy)?.trim();
  if (approvalPolicy === "auto" || approvalPolicy === "approve_mutations" || approvalPolicy === "approve_all") {
    chat.defaultApprovalPolicy = approvalPolicy;
  }
  const sendOnEnter = asBool(value.sendOnEnter);
  if (sendOnEnter != null) chat.sendOnEnter = sendOnEnter;
  const autoAllowAskUser = asBool(value.autoAllowAskUser);
  if (autoAllowAskUser != null) chat.autoAllowAskUser = autoAllowAskUser;
  const scheduledWorkPaused = asBool(value.scheduledWorkPaused);
  if (scheduledWorkPaused != null) chat.scheduledWorkPaused = scheduledWorkPaused;
  const continueAfterRestart = asBool(value.continueAfterRestart);
  if (continueAfterRestart != null) chat.continueAfterRestart = continueAfterRestart;
  const promptSuggestionsEnabled = asBool(value.promptSuggestionsEnabled);
  if (promptSuggestionsEnabled != null) chat.promptSuggestionsEnabled = promptSuggestionsEnabled;
  const codexPromptSuggestionsEnabled = asBool(value.codexPromptSuggestionsEnabled);
  if (codexPromptSuggestionsEnabled != null) chat.codexPromptSuggestionsEnabled = codexPromptSuggestionsEnabled;
  const smartDecisionsEnabled = asBool(value.smartDecisionsEnabled);
  if (smartDecisionsEnabled != null) chat.smartDecisionsEnabled = smartDecisionsEnabled;
  for (const key of ["smartChatStatusEnabled", "smartSettleNudgeEnabled", "smartPaletteEnabled", "smartLaneEmojiEnabled", "smartPlainTerminalsEnabled", "jevZenCreditEnabled"] as const) {
    const enabled = asBool(value[key]);
    if (enabled != null) chat[key] = enabled;
  }
  const modelHintMode = asString(value.modelHintMode)?.trim();
  if (modelHintMode === "model_and_effort" || modelHintMode === "effort_only" || modelHintMode === "off") {
    chat.modelHintMode = modelHintMode;
  }
  const piExtensionsEnabled = asBool(value.piExtensionsEnabled);
  if (piExtensionsEnabled != null) chat.piExtensionsEnabled = piExtensionsEnabled;
  const claudePluginUiEnabled = asBool(value.claudePluginUiEnabled);
  if (claudePluginUiEnabled != null) chat.claudePluginUiEnabled = claudePluginUiEnabled;
  const codexSandbox = asString(value.codexSandbox)?.trim();
  if (codexSandbox === "read-only" || codexSandbox === "workspace-write" || codexSandbox === "danger-full-access") {
    chat.codexSandbox = codexSandbox;
  }
  const claudePermissionMode = asString(value.claudePermissionMode)?.trim();
  if (claudePermissionMode === "default" || claudePermissionMode === "auto" || claudePermissionMode === "plan" || claudePermissionMode === "acceptEdits" || claudePermissionMode === "bypassPermissions") {
    chat.claudePermissionMode = claudePermissionMode;
  }
  const sessionBudgetUsd = asNumber(value.sessionBudgetUsd);
  if (sessionBudgetUsd != null && sessionBudgetUsd > 0) chat.sessionBudgetUsd = sessionBudgetUsd;
  const opencodePermissionMode = asString(value.opencodePermissionMode)?.trim();
  if (opencodePermissionMode === "plan" || opencodePermissionMode === "edit" || opencodePermissionMode === "full-auto" || opencodePermissionMode === "config-toml") {
    chat.opencodePermissionMode = opencodePermissionMode;
  }
  return Object.keys(chat).length ? chat : undefined;
}

function coerceSessionIntelligenceConfig(value: unknown): AiConfig["sessionIntelligence"] {
  if (!isRecord(value)) return undefined;
  const out: NonNullable<AiConfig["sessionIntelligence"]> = {};

  const titlesRaw = isRecord(value.titles) ? value.titles : null;
  if (titlesRaw) {
    const titles: NonNullable<NonNullable<AiConfig["sessionIntelligence"]>["titles"]> = {};
    const enabled = asBool(titlesRaw.enabled);
    if (enabled != null) titles.enabled = enabled;
    const modelId = asString(titlesRaw.modelId)?.trim();
    if (modelId) titles.modelId = modelId;
    else if (titlesRaw.modelId === null) titles.modelId = null;
    const reasoningEffort = asString(titlesRaw.reasoningEffort)?.trim();
    if (reasoningEffort) titles.reasoningEffort = reasoningEffort;
    else if (titlesRaw.reasoningEffort === null) titles.reasoningEffort = null;
    const refreshOnComplete = asBool(titlesRaw.refreshOnComplete);
    if (refreshOnComplete != null) titles.refreshOnComplete = refreshOnComplete;
    if (Object.keys(titles).length) out.titles = titles;
  }

  const summariesRaw = isRecord(value.summaries) ? value.summaries : null;
  if (summariesRaw) {
    const summaries: NonNullable<NonNullable<AiConfig["sessionIntelligence"]>["summaries"]> = {};
    const enabled = asBool(summariesRaw.enabled);
    if (enabled != null) summaries.enabled = enabled;
    const modelId = asString(summariesRaw.modelId)?.trim();
    if (modelId) summaries.modelId = modelId;
    else if (summariesRaw.modelId === null) summaries.modelId = null;
    const reasoningEffort = asString(summariesRaw.reasoningEffort)?.trim();
    if (reasoningEffort) summaries.reasoningEffort = reasoningEffort;
    else if (summariesRaw.reasoningEffort === null) summaries.reasoningEffort = null;
    if (Object.keys(summaries).length) out.summaries = summaries;
  }

  return Object.keys(out).length ? out : undefined;
}

function coerceFeatureModelOverrides(value: unknown): AiConfig["featureModelOverrides"] {
  if (!isRecord(value)) return undefined;
  const featureModelOverrides: Partial<Record<AiFeatureKey, string | null>> = {};
  for (const key of AI_FEATURE_KEYS) {
    const rawValue = value[key];
    const modelId = asString(rawValue)?.trim();
    if (modelId) featureModelOverrides[key] = modelId;
    else if (rawValue === null) featureModelOverrides[key] = null;
  }
  return Object.keys(featureModelOverrides).length ? featureModelOverrides : undefined;
}

function coerceFeatureReasoningOverrides(value: unknown): AiConfig["featureReasoningOverrides"] {
  if (!isRecord(value)) return undefined;
  const featureReasoningOverrides: Partial<Record<AiFeatureKey, string | null>> = {};
  for (const key of AI_FEATURE_KEYS) {
    const rawValue = value[key];
    const reasoningEffort = asString(rawValue)?.trim();
    if (reasoningEffort) {
      featureReasoningOverrides[key] = reasoningEffort;
    } else if (rawValue === null) {
      featureReasoningOverrides[key] = null;
    }
  }
  return Object.keys(featureReasoningOverrides).length ? featureReasoningOverrides : undefined;
}

function coerceAutomationTrigger(value: unknown): AutomationTrigger | undefined {
  if (!isRecord(value)) return undefined;
  const typeRaw = asString(value.type)?.trim() ?? "";
  const type: AutomationTriggerType | null = AUTOMATION_TRIGGER_TYPE_SET.has(typeRaw)
    ? (typeRaw as AutomationTriggerType)
    : null;
  if (!type) return undefined;

  const out: AutomationTrigger = { type };
  const cron = asString(value.cron);
  const timezone = asString(value.timezone)?.trim();
  if (timezone && isIanaTimeZone(timezone)) out.timezone = timezone;
  const branch = asString(value.branch);
  const targetBranch = asString(value.targetBranch);
  const event = asString(value.event);
  const author = asString(value.author);
  const authors = asStringArray(value.authors);
  const labels = asStringArray(value.labels);
  const paths = asStringArray(value.paths);
  const keywords = asStringArray(value.keywords);
  const titleRegex = asString(value.titleRegex);
  const bodyRegex = asString(value.bodyRegex);
  const namePattern = asString(value.namePattern);
  const project = asString(value.project);
  const team = asString(value.team);
  const assignee = asString(value.assignee);
  const stateTransition = asString(value.stateTransition);
  const changedFields = asStringArray(value.changedFields);
  const secretRef = asString(value.secretRef);
  const repo = asString(value.repo);
  const sessionId = asString(value.sessionId)?.trim();
  const providers = asStringArray(value.providers)
    ?.map((entry) => entry.trim())
    .filter(Boolean);
  const draftStateRaw = asString(value.draftState)?.trim();
  const activeHours = coerceAutomationActiveHours(value.activeHours);
  if (cron != null) out.cron = cron;
  if (branch != null) out.branch = branch;
  if (targetBranch != null) out.targetBranch = targetBranch;
  if (event != null) out.event = event;
  if (author != null) out.author = author;
  if (authors != null) out.authors = authors;
  if (labels != null) out.labels = labels;
  if (paths != null) out.paths = paths;
  if (keywords != null) out.keywords = keywords;
  if (titleRegex != null) out.titleRegex = titleRegex;
  if (bodyRegex != null) out.bodyRegex = bodyRegex;
  if (namePattern != null) out.namePattern = namePattern;
  if (project != null) out.project = project;
  if (team != null) out.team = team;
  if (assignee != null) out.assignee = assignee;
  if (stateTransition != null) out.stateTransition = stateTransition;
  if (changedFields != null) out.changedFields = changedFields;
  if (secretRef != null) out.secretRef = secretRef;
  if (repo != null) out.repo = repo;
  if (sessionId) out.sessionId = sessionId;
  if (providers?.length) out.providers = providers;
  if (draftStateRaw === "draft" || draftStateRaw === "ready" || draftStateRaw === "any") out.draftState = draftStateRaw;
  if (activeHours) out.activeHours = activeHours;
  const webhook = normalizeWebhookTriggerConfig(value.webhook);
  if (webhook) out.webhook = webhook;
  return out;
}

function coerceAutomationTriggers(
  triggers: ReadonlyArray<unknown> | undefined,
  legacyTrigger: unknown,
): AutomationTrigger[] {
  const normalized = Array.isArray(triggers)
    ? triggers.map(coerceAutomationTrigger).filter((trigger): trigger is AutomationTrigger => trigger != null)
    : [];
  if (normalized.length > 0) return normalized;
  const legacy = coerceAutomationTrigger(legacyTrigger);
  return legacy ? [legacy] : [{ type: "manual" }];
}

function coerceAutomationActiveHours(value: unknown): AutomationActiveHours | undefined {
  if (!isRecord(value)) return undefined;
  const start = asString(value.start);
  const end = asString(value.end);
  const timezone = asString(value.timezone);
  if (!start || !end || !timezone) return undefined;
  return { start, end, timezone };
}

function coerceModelConfig(value: unknown): ModelConfig | undefined {
  if (!isRecord(value)) return undefined;
  const legacyOrchestratorModel = isRecord(value.orchestratorModel) ? value.orchestratorModel : null;
  const modelId = asString(value.modelId)?.trim() || asString(legacyOrchestratorModel?.modelId)?.trim();
  if (!modelId) return undefined;
  return {
    ...(asString(value.provider)?.trim() ? { provider: asString(value.provider)!.trim() as ModelConfig["provider"] } : {}),
    modelId,
    ...(asString(value.thinkingLevel)?.trim()
      ? { thinkingLevel: asString(value.thinkingLevel)!.trim() as ModelConfig["thinkingLevel"] }
      : asString(legacyOrchestratorModel?.thinkingLevel)?.trim()
        ? { thinkingLevel: asString(legacyOrchestratorModel?.thinkingLevel)!.trim() as ModelConfig["thinkingLevel"] }
        : {}),
  };
}

function firstNonEmptyString(...values: unknown[]): string | undefined {
  for (const value of values) {
    const text = asString(value)?.trim();
    if (text) return text;
  }
  return undefined;
}

function legacyMissionPrompt(value: unknown): string | undefined {
  if (!isRecord(value)) return undefined;
  const mission = isRecord(value.mission) ? value.mission : null;
  return firstNonEmptyString(value.prompt, mission?.prompt, value.sessionTitle, value.title, mission?.title);
}

function findLegacyLaunchMissionAction(values: unknown[]): Record<string, unknown> | null {
  for (const value of values) {
    if (!Array.isArray(value)) continue;
    const match = value.find((entry) => isRecord(entry) && asString(entry.type)?.trim() === "launch-mission");
    if (isRecord(match)) return match;
  }
  return null;
}

function coerceAutomationAction(value: unknown): AutomationAction | null {
  if (!isRecord(value)) return null;
  const typeRaw = asString(value.type)?.trim() ?? "";
  const type: AutomationActionType | null = AUTOMATION_ACTION_TYPE_SET.has(typeRaw)
    ? (typeRaw as AutomationActionType)
    : null;
  if (!type) return null;

  const out: AutomationAction = { type };
  const targetLaneId = asString(value.targetLaneId)?.trim();
  const suiteId = asString(value.suiteId);
  const command = asString(value.command);
  const cwd = asString(value.cwd);
  const condition = asString(value.condition);
  const continueOnFailure = asBool(value.continueOnFailure);
  const alwaysRun = asBool(value.alwaysRun);
  const timeoutMs = asNumber(value.timeoutMs);
  const retry = asNumber(value.retry);
  const afterMinutes = asNumber(value.afterMinutes);
  const laneNameTemplate = asString(value.laneNameTemplate);
  const laneDescriptionTemplate = asString(value.laneDescriptionTemplate);
  const laneDeleteOptions = isRecord(value.laneDeleteOptions)
    ? {
        ...(asBool(value.laneDeleteOptions.deleteBranch) != null
          ? { deleteBranch: asBool(value.laneDeleteOptions.deleteBranch) }
          : {}),
        ...(asBool(value.laneDeleteOptions.deleteRemoteBranch) != null
          ? { deleteRemoteBranch: asBool(value.laneDeleteOptions.deleteRemoteBranch) }
          : {}),
        ...(asBool(value.laneDeleteOptions.force) != null
          ? { force: asBool(value.laneDeleteOptions.force) }
          : {}),
      }
    : undefined;
  const adeAction = coerceRunAdeActionConfig(value.adeAction);
  const prompt = asString(value.prompt);
  const sessionTitle = asString(value.sessionTitle);
  const handoffModeRaw = asString(value.handoffMode)?.trim();
  const handoffMode = handoffModeRaw === "fork" || handoffModeRaw === "brief" ? handoffModeRaw : undefined;
  const targetModelId = asString(value.targetModelId)?.trim();
  const targetLaneModeRaw = asString(value.targetLaneMode)?.trim();
  const targetLaneMode = targetLaneModeRaw === "same" || targetLaneModeRaw === "new" || targetLaneModeRaw === "explicit"
    ? targetLaneModeRaw
    : undefined;
  const promptTemplate = asString(value.promptTemplate);
  const reasoningEffort = asString(value.reasoningEffort)?.trim();
  const modelConfig = coerceModelConfig(value.modelConfig);
  const fastMode = asBool(value.fastMode ?? value.codexFastMode);
  const permissionConfig = coerceAutomationPermissionConfig(value.permissionConfig);

  if (targetLaneId) out.targetLaneId = targetLaneId;
  if (suiteId != null) out.suiteId = suiteId;
  if (command != null) out.command = command;
  if (cwd != null) out.cwd = cwd;
  if (condition != null) out.condition = condition;
  if (continueOnFailure != null) out.continueOnFailure = continueOnFailure;
  if (alwaysRun != null) out.alwaysRun = alwaysRun;
  if (timeoutMs != null) out.timeoutMs = timeoutMs;
  if (retry != null) out.retry = retry;
  if (afterMinutes != null) out.afterMinutes = afterMinutes;
  if (laneNameTemplate != null) out.laneNameTemplate = laneNameTemplate;
  if (laneDescriptionTemplate != null) out.laneDescriptionTemplate = laneDescriptionTemplate;
  if (laneDeleteOptions && Object.keys(laneDeleteOptions).length > 0) out.laneDeleteOptions = laneDeleteOptions;
  if (adeAction != null) out.adeAction = adeAction;
  if (prompt != null) out.prompt = prompt;
  if (sessionTitle != null) out.sessionTitle = sessionTitle;
  if (handoffMode) out.handoffMode = handoffMode;
  if (targetModelId) out.targetModelId = targetModelId;
  if (targetLaneMode) out.targetLaneMode = targetLaneMode;
  if (promptTemplate != null) out.promptTemplate = promptTemplate;
  if (reasoningEffort) out.reasoningEffort = reasoningEffort as NonNullable<AutomationAction["reasoningEffort"]>;
  if (modelConfig != null) out.modelConfig = modelConfig;
  if (fastMode != null) out.fastMode = fastMode;
  if (permissionConfig != null) out.permissionConfig = permissionConfig;
  if (type === "agent-session") Object.assign(out, normalizeAutomationAgentLimits(value));

  return out;
}

function coerceRunAdeActionConfig(value: unknown): AutomationAction["adeAction"] | undefined {
  if (!isRecord(value)) return undefined;
  const domain = asString(value.domain)?.trim();
  const action = asString(value.action)?.trim();
  if (!domain || !action) return undefined;
  const args = Array.isArray(value.args) || isRecord(value.args) ? value.args : undefined;
  const resolvers = asStringMap(value.resolvers);
  return {
    domain,
    action,
    ...(args !== undefined ? { args } : {}),
    ...(resolvers ? { resolvers } : {}),
  };
}

function coerceAutomationExecution(value: unknown): AutomationExecution | undefined {
  if (!isRecord(value)) return undefined;
  const kindRaw = asString(value.kind)?.trim() ?? "";
  const kind = kindRaw === "agent-session" || kindRaw === "built-in"
    ? kindRaw
    : kindRaw === "mission"
      ? "agent-session"
    : null;
  if (!kind) return undefined;

  const targetLaneId = asString(value.targetLaneId)?.trim() || undefined;
  const laneModeRaw = asString(value.laneMode)?.trim();
  const laneMode: AutomationExecution["laneMode"] = laneModeRaw === "create" || laneModeRaw === "reuse" || laneModeRaw === "require-on-trigger" || laneModeRaw === "pr-branch"
    ? laneModeRaw
    : laneModeRaw === "provided" || laneModeRaw === "prompt-at-run"
      ? "require-on-trigger"
    : undefined;
  const laneNamePresetRaw = asString(value.laneNamePreset)?.trim();
  const laneNamePreset: AutomationExecution["laneNamePreset"] = laneNamePresetRaw === "issue-title" ||
    laneNamePresetRaw === "issue-num-title" ||
    laneNamePresetRaw === "pr-title-author" ||
    laneNamePresetRaw === "custom"
      ? laneNamePresetRaw
      : undefined;
  const laneNameTemplate = laneNamePreset === "custom"
    ? asString(value.laneNameTemplate)?.trim() || undefined
    : undefined;
  const cloud = parseAutomationCloudTarget(value.cloud);
  const sharedLaneFields = {
    ...(laneMode ? { laneMode } : {}),
    ...(laneNamePreset ? { laneNamePreset } : {}),
    ...(laneNameTemplate ? { laneNameTemplate } : {}),
    ...(cloud ? { cloud } : {}),
  };

  if (kind === "agent-session") {
    const legacyTitle = kindRaw === "mission" ? legacyMissionPrompt(value) : undefined;
    const sessionTitle = isRecord(value.session)
      ? firstNonEmptyString(value.session.title, legacyTitle)
      : legacyTitle;
    const sessionReasoningEffort = isRecord(value.session) ? asString(value.session.reasoningEffort)?.trim() : undefined;
    const sessionChatId = isRecord(value.session) ? asString(value.session.chatSessionId)?.trim() : undefined;
    const sessionFastMode = isRecord(value.session) ? asBool(value.session.fastMode ?? value.session.codexFastMode) : undefined;
    const sessionLimits = normalizeAutomationAgentLimits(value.session);
    const session = sessionTitle || sessionChatId || sessionReasoningEffort || sessionFastMode != null || Object.keys(sessionLimits).length
      ? {
          ...(sessionTitle ? { title: sessionTitle } : {}),
          ...(sessionChatId ? { chatSessionId: sessionChatId } : {}),
          ...(sessionReasoningEffort ? { reasoningEffort: sessionReasoningEffort } : {}),
          ...(sessionFastMode != null ? { fastMode: sessionFastMode } : {}),
          ...sessionLimits,
        }
      : undefined;
    return {
      kind,
      ...sharedLaneFields,
      ...(targetLaneId ? { targetLaneId } : {}),
      ...(session && Object.keys(session).length ? { session } : {}),
    };
  }

  const actions = isRecord(value.builtIn) && Array.isArray(value.builtIn.actions)
    ? value.builtIn.actions.map(coerceAutomationAction).filter((x): x is AutomationAction => x != null)
    : [];
  const legacyLaunchMission = findLegacyLaunchMissionAction([
    isRecord(value.builtIn) ? value.builtIn.actions : undefined,
  ]);
  if (legacyLaunchMission && actions.length === 0) {
    const title = legacyMissionPrompt(legacyLaunchMission);
    return {
      kind: "agent-session",
      ...sharedLaneFields,
      ...(targetLaneId ? { targetLaneId } : {}),
      ...(title ? { session: { title } } : {}),
    };
  }
  return {
    kind,
    ...sharedLaneFields,
    ...(targetLaneId ? { targetLaneId } : {}),
    builtIn: { actions },
  };
}

function coerceAutomationExecutor(value: unknown): AutomationExecutor | undefined {
  if (!isRecord(value)) return undefined;
  const modeRaw = asString(value.mode)?.trim() ?? "";
  const mode = modeRaw === "automation-bot" ? modeRaw : null;
  if (!mode) return undefined;
  const targetId = asString(value.targetId);
  const routingHints = isRecord(value.routingHints)
    ? {
        ...(asStringArray(value.routingHints.preferredWorkerIds)?.length
          ? { preferredWorkerIds: asStringArray(value.routingHints.preferredWorkerIds) }
          : {}),
        ...(asStringArray(value.routingHints.requiredCapabilities)?.length
          ? { requiredCapabilities: asStringArray(value.routingHints.requiredCapabilities) }
          : {}),
      }
    : undefined;
  return {
    mode,
    ...(targetId != null ? { targetId } : {}),
    ...(routingHints && Object.keys(routingHints).length ? { routingHints } : {}),
  };
}

type AutomationPermissionConfig = NonNullable<AutomationRule["permissionConfig"]>;

function coerceAutomationPermissionConfig(value: unknown): AutomationPermissionConfig | undefined {
  if (!isRecord(value)) return undefined;
  const cli = isRecord(value.cli)
    ? {
        ...(asString(value.cli.mode)?.trim() ? { mode: asString(value.cli.mode)!.trim() as NonNullable<AutomationPermissionConfig["cli"]>["mode"] } : {}),
        ...(asString(value.cli.sandboxPermissions)?.trim()
          ? {
              sandboxPermissions:
                asString(value.cli.sandboxPermissions)!.trim() as NonNullable<AutomationPermissionConfig["cli"]>["sandboxPermissions"]
            }
          : {}),
        ...(asStringArray(value.cli.writablePaths)?.length ? { writablePaths: asStringArray(value.cli.writablePaths) } : {}),
        ...(asStringArray(value.cli.allowedTools)?.length ? { allowedTools: asStringArray(value.cli.allowedTools) } : {}),
      }
    : undefined;
  const inProcess = isRecord(value.inProcess) && asString(value.inProcess.mode)?.trim()
    ? { mode: asString(value.inProcess.mode)!.trim() as NonNullable<AutomationPermissionConfig["inProcess"]>["mode"] }
    : undefined;
  const providers = isRecord(value.providers)
    ? {
        ...(asString(value.providers.claude)?.trim()
          ? { claude: asString(value.providers.claude)!.trim() as NonNullable<AutomationPermissionConfig["providers"]>["claude"] }
          : {}),
        ...(asString(value.providers.codex)?.trim()
          ? { codex: asString(value.providers.codex)!.trim() as NonNullable<AutomationPermissionConfig["providers"]>["codex"] }
          : {}),
        ...(asString(value.providers.cursor)?.trim()
          ? { cursor: asString(value.providers.cursor)!.trim() as NonNullable<AutomationPermissionConfig["providers"]>["cursor"] }
          : {}),
        ...(asString(value.providers.opencode)?.trim()
          ? { opencode: asString(value.providers.opencode)!.trim() as NonNullable<AutomationPermissionConfig["providers"]>["opencode"] }
          : {}),
        ...(asString(value.providers.pi)?.trim()
          ? { pi: asString(value.providers.pi)!.trim() as NonNullable<AutomationPermissionConfig["providers"]>["pi"] }
          : {}),
        ...(asString(value.providers.codexSandbox)?.trim()
          ? {
              codexSandbox:
                asString(value.providers.codexSandbox)!.trim() as NonNullable<AutomationPermissionConfig["providers"]>["codexSandbox"]
            }
          : {}),
        ...(asStringArray(value.providers.writablePaths)?.length ? { writablePaths: asStringArray(value.providers.writablePaths) } : {}),
        ...(asStringArray(value.providers.allowedTools)?.length ? { allowedTools: asStringArray(value.providers.allowedTools) } : {}),
      }
    : undefined;
  if (
    !(cli && Object.keys(cli).length)
    && !inProcess
    && !(providers && Object.keys(providers).length)
  ) return undefined;
  return {
    ...(cli && Object.keys(cli).length ? { cli } : {}),
    ...(inProcess ? { inProcess } : {}),
    ...(providers && Object.keys(providers).length ? { providers } : {}),
  };
}

function coerceAutomationContextSource(value: unknown): AutomationContextSource | undefined {
  if (!isRecord(value)) return undefined;
  const typeRaw = asString(value.type)?.trim() ?? "";
  const validTypes = new Set([
    "linked-doc",
    "linked-repo",
    "path-rules",
  ]);
  if (!validTypes.has(typeRaw)) return undefined;
  const out: AutomationContextSource = { type: typeRaw as AutomationContextSource["type"] };
  const pathValue = asString(value.path);
  const repoId = asString(value.repoId);
  const label = asString(value.label);
  const required = asBool(value.required);
  if (pathValue != null) out.path = pathValue;
  if (repoId != null) out.repoId = repoId;
  if (label != null) out.label = label;
  if (required != null) out.required = required;
  return out;
}

function coerceAutomationGuardrails(value: unknown): AutomationGuardrails | undefined {
  if (!isRecord(value)) return undefined;
  const out: AutomationGuardrails = {};
  const confidenceThreshold = asNumber(value.confidenceThreshold);
  const maxFindings = asNumber(value.maxFindings);
  const reserveBudget = asBool(value.reserveBudget);
  const activeHours = coerceAutomationActiveHours(value.activeHours);
  if (confidenceThreshold != null) out.confidenceThreshold = confidenceThreshold;
  if (maxFindings != null) out.maxFindings = maxFindings;
  if (reserveBudget != null) out.reserveBudget = reserveBudget;
  if (activeHours) out.activeHours = activeHours;
  return Object.keys(out).length ? out : undefined;
}

function coerceAutomationOutputs(value: unknown): AutomationOutputs | undefined {
  if (!isRecord(value)) return undefined;
  const dispositionRaw = asString(value.disposition)?.trim() ?? "";
  const disposition =
    dispositionRaw === "comment-only" ||
    dispositionRaw === "open-task" ||
    dispositionRaw === "open-lane" ||
    dispositionRaw === "prepare-patch" ||
    dispositionRaw === "open-pr-draft"
      ? dispositionRaw
      : null;
  if (!disposition) return undefined;
  const createArtifact = asBool(value.createArtifact);
  const notificationChannel = asString(value.notificationChannel);
  return {
    disposition,
    ...(createArtifact != null ? { createArtifact } : {}),
    ...(notificationChannel != null ? { notificationChannel } : {}),
  };
}

function coerceAutomationVerification(value: unknown): AutomationVerification | undefined {
  if (!isRecord(value)) return undefined;
  const verifyBeforePublish = asBool(value.verifyBeforePublish);
  const modeRaw = asString(value.mode)?.trim();
  const mode = modeRaw === "intervention" || modeRaw === "dry-run" ? modeRaw : undefined;
  if (verifyBeforePublish == null && !mode) return undefined;
  return {
    verifyBeforePublish: Boolean(verifyBeforePublish),
    ...(mode ? { mode } : {}),
  };
}

/**
 * The originating chat of a rule. `sessionTitle` is kept on the rule so the
 * label survives the chat being deleted; a scope without a session id is dropped.
 */
function coerceAutomationRuleScope(value: unknown): AutomationRuleScope | undefined {
  if (!isRecord(value)) return undefined;
  const sessionId = asString(value.sessionId)?.trim();
  if (!sessionId) return undefined;
  return { sessionId, sessionTitle: asString(value.sessionTitle)?.trim() ?? "" };
}

/** A rule's home computer, or undefined when the value is not a whole one. */
export function coerceAutomationRuleHome(value: unknown): AutomationRuleHome | undefined {
  if (!isRecord(value)) return undefined;
  const deviceId = asString(value.deviceId)?.trim();
  const name = asString(value.name)?.trim();
  const chosenAt = asString(value.chosenAt)?.trim();
  if (!deviceId || !name || !chosenAt) return undefined;
  const checkout = asString(value.checkout)?.trim();
  const previousDeviceId = asString(value.previousDeviceId)?.trim();
  // ADE Cloud's home names no computer and no checkout, whatever the row says.
  if (isAdeCloudHome({ deviceId, kind: asString(value.kind) })) {
    return {
      kind: "cloud",
      deviceId: ADE_CLOUD_HOME_DEVICE_ID,
      name: ADE_CLOUD_HOME_NAME,
      chosenAt,
      checkout: null,
      ...(previousDeviceId && previousDeviceId !== ADE_CLOUD_HOME_DEVICE_ID ? { previousDeviceId } : {}),
    };
  }
  return {
    deviceId,
    name,
    chosenAt,
    checkout: checkout || null,
    ...(previousDeviceId ? { previousDeviceId } : {}),
  };
}

function coerceAutomationRule(value: unknown): ConfigAutomationRule | null {
  if (!isRecord(value)) return null;
  const id = asString(value.id)?.trim() ?? "";
  const out: ConfigAutomationRule = { id };

  const name = asString(value.name);
  const description = asString(value.description);
  const enabled = asBool(value.enabled);
  const modeRaw = asString(value.mode)?.trim();
  const mode: AutomationMode | undefined =
    modeRaw === "review" || modeRaw === "fix" || modeRaw === "monitor"
      ? modeRaw
      : undefined;
  // Provenance. A config written before these fields existed has no `origin`;
  // the runtime normalizer reads that as `"user"`, so nothing is written here.
  const originRaw = asString(value.origin)?.trim();
  const origin: AutomationRuleOrigin | undefined =
    originRaw === "user" || originRaw === "cto" || originRaw === "chat-menu" ? originRaw : undefined;
  const scope = coerceAutomationRuleScope(value.scope);
  const originRequest = asString(value.originRequest)?.trim();
  const oneShot = asBool(value.oneShot);
  const maxRunsRaw = asNumber(value.maxRuns);
  const maxRuns = maxRunsRaw != null && Number.isFinite(maxRunsRaw) && maxRunsRaw >= 1 ? Math.floor(maxRunsRaw) : undefined;
  const trigger = coerceAutomationTrigger(value.trigger);
  const triggers = Array.isArray(value.triggers)
    ? value.triggers.map(coerceAutomationTrigger).filter((x): x is AutomationTrigger => x != null)
    : undefined;
  const actions = Array.isArray(value.actions)
    ? value.actions.map(coerceAutomationAction).filter((x): x is AutomationAction => x != null)
    : undefined;
  const execution = coerceAutomationExecution(value.execution);
  const executor = coerceAutomationExecutor(value.executor);
  const modelConfig = coerceModelConfig(value.modelConfig);
  const permissionConfig = coerceAutomationPermissionConfig(value.permissionConfig);
  const templateId = asString(value.templateId);
  const legacyLaunchMission = findLegacyLaunchMissionAction([
    value.actions,
    isRecord(value.execution) && isRecord(value.execution.builtIn) ? value.execution.builtIn.actions : undefined,
  ]);
  const prompt = asString(value.prompt) ?? legacyMissionPrompt(value.execution) ?? legacyMissionPrompt(legacyLaunchMission);
  const reviewProfileRaw = asString(value.reviewProfile)?.trim();
  const reviewProfile: AutomationReviewProfile | undefined =
    reviewProfileRaw === "quick" ||
    reviewProfileRaw === "incremental" ||
    reviewProfileRaw === "full" ||
    reviewProfileRaw === "security" ||
    reviewProfileRaw === "release-risk" ||
    reviewProfileRaw === "cross-repo-contract"
      ? reviewProfileRaw
      : undefined;
  const toolPalette = Array.isArray(value.toolPalette)
    ? value.toolPalette
        .map((entry) => asString(entry)?.trim())
        .filter((entry): entry is AutomationToolFamily => Boolean(entry && AUTOMATION_TOOL_FAMILIES.includes(entry as AutomationToolFamily)))
    : undefined;
  const contextSources = Array.isArray(value.contextSources)
    ? value.contextSources.map(coerceAutomationContextSource).filter((x): x is AutomationContextSource => x != null)
    : undefined;
  const guardrails = coerceAutomationGuardrails(value.guardrails);
  const outputs = coerceAutomationOutputs(value.outputs);
  const verification = coerceAutomationVerification(value.verification);
  const billingCode = asString(value.billingCode);
  const includeProjectContext = asBool(value.includeProjectContext);
  const queueStatusRaw = asString(value.queueStatus)?.trim();
  const queueStatus: AutomationRunQueueStatus | undefined =
    queueStatusRaw === "pending-review" ||
    queueStatusRaw === "actionable-findings" ||
    queueStatusRaw === "verification-required" ||
    queueStatusRaw === "completed-clean" ||
    queueStatusRaw === "ignored" ||
    queueStatusRaw === "archived"
      ? queueStatusRaw
      : undefined;

  if (name != null) out.name = name;
  if (description != null) out.description = description;
  if (enabled != null) out.enabled = enabled;
  if (origin != null) out.origin = origin;
  if (scope != null) out.scope = scope;
  if (originRequest) out.originRequest = originRequest;
  if (oneShot != null) out.oneShot = oneShot;
  if (maxRuns != null) out.maxRuns = maxRuns;
  if (mode != null) out.mode = mode;
  if (triggers != null) out.triggers = triggers;
  if (trigger != null) out.trigger = trigger;
  if (actions != null) out.actions = actions;
  if (execution != null) out.execution = execution;
  if (executor != null) out.executor = executor;
  if (modelConfig != null) out.modelConfig = modelConfig;
  if (permissionConfig != null) out.permissionConfig = permissionConfig;
  if (templateId != null) out.templateId = templateId;
  if (prompt != null) out.prompt = prompt;
  if (reviewProfile != null) out.reviewProfile = reviewProfile;
  if (toolPalette != null) out.toolPalette = toolPalette;
  if (contextSources != null) out.contextSources = contextSources;
  if (guardrails != null) out.guardrails = guardrails;
  if (outputs != null) out.outputs = outputs;
  if (verification != null) out.verification = verification;
  if (billingCode != null) out.billingCode = billingCode;
  if (queueStatus != null) out.queueStatus = queueStatus;
  if (includeProjectContext != null) out.includeProjectContext = includeProjectContext;
  const home = coerceAutomationRuleHome(value.home);
  if (home) out.home = home;

  return out;
}

function coerceTestSuite(value: unknown): ConfigTestSuiteDefinition | null {
  if (!isRecord(value)) return null;
  const id = asString(value.id)?.trim() ?? "";
  const out: ConfigTestSuiteDefinition = { id };

  const name = asString(value.name);
  const command = asStringArray(value.command);
  const cwd = asString(value.cwd);
  const env = asStringMap(value.env);
  const timeoutMs = asNumber(value.timeoutMs);
  const tags = asStringArray(value.tags);

  if (name != null) out.name = name;
  if (command != null) out.command = command;
  if (cwd != null) out.cwd = cwd;
  if (env != null) out.env = env;
  if (timeoutMs != null) out.timeoutMs = timeoutMs;
  if (tags != null) {
    out.tags = tags.filter((tag): tag is TestSuiteTag =>
      tag === "unit" || tag === "lint" || tag === "integration" || tag === "e2e" || tag === "custom"
    );
  }

  return out;
}

function coerceEnvironmentMapping(value: unknown): EnvironmentMapping | null {
  if (!isRecord(value)) return null;
  const branch = asString(value.branch)?.trim() ?? "";
  const env = asString(value.env)?.trim() ?? "";
  const color = asString(value.color)?.trim();
  if (!branch || !env) return null;
  const out: EnvironmentMapping = { branch, env };
  if (color) out.color = color;
  return out;
}

function coerceLaneEnvFile(value: unknown): LaneEnvFileConfig | null {
  if (!isRecord(value)) return null;
  const source = asString(value.source)?.trim() ?? "";
  const dest = asString(value.dest)?.trim() ?? "";
  if (!source || !dest) return null;

  const out: LaneEnvFileConfig = { source, dest };
  const vars = asStringMap(value.vars);
  if (vars != null && Object.keys(vars).length > 0) out.vars = vars;
  return out;
}

function coerceLaneDockerConfig(value: unknown): LaneDockerConfig | undefined {
  if (!isRecord(value)) return undefined;
  const composePath = asString(value.composePath)?.trim();
  const out: LaneDockerConfig = {};
  const services = asStringArray(value.services);
  const projectPrefix = asString(value.projectPrefix)?.trim();
  if (composePath) out.composePath = composePath;
  if (services != null && services.length > 0) out.services = services;
  if (projectPrefix) out.projectPrefix = projectPrefix;
  return Object.keys(out).length > 0 ? out : undefined;
}

function coerceLaneDependencyInstall(value: unknown): LaneDependencyInstallConfig | null {
  if (!isRecord(value)) return null;
  const command = asStringArray(value.command);
  if (!command || command.length === 0) return null;

  const out: LaneDependencyInstallConfig = { command };
  const cwd = asString(value.cwd)?.trim();
  if (cwd) out.cwd = cwd;
  return out;
}

function coerceLaneMountPoint(value: unknown): LaneMountPointConfig | null {
  if (!isRecord(value)) return null;
  const source = asString(value.source)?.trim() ?? "";
  const dest = asString(value.dest)?.trim() ?? "";
  if (!source || !dest) return null;
  return { source, dest };
}

function coerceLaneCopyPath(value: unknown): LaneCopyPathConfig | null {
  if (!isRecord(value)) return null;
  const source = asString(value.source)?.trim() ?? "";
  if (!source) return null;
  const dest = asString(value.dest)?.trim();
  return { source, ...(dest ? { dest } : {}) };
}

/**
 * Setup scripts round-trip through config, so every field the template editor
 * writes has to survive parsing — dropping one here is why a configured setup
 * script used to silently never run.
 */
function coerceLaneSetupScript(value: unknown): LaneSetupScriptConfig | undefined {
  if (!isRecord(value)) return undefined;
  // An explicit list is kept even when empty: `linuxCommands: []` means "run
  // nothing on Linux", not "fall back to the macOS/Linux commands".
  const readCommands = (candidate: unknown): string[] | undefined => {
    if (!Array.isArray(candidate)) return undefined;
    return candidate
      .map((entry) => asString(entry)?.trim() ?? "")
      .filter((entry) => entry.length > 0);
  };
  const readPath = (candidate: unknown): string | undefined => asString(candidate)?.trim() || undefined;

  // Every commands list first, then every script path: the stored key order.
  const parsed: LaneSetupScriptConfig = {};
  for (const field of LANE_SETUP_PLATFORM_FIELDS) {
    const commands = readCommands(value[field.commandsKey]);
    if (commands) parsed[field.commandsKey] = commands;
  }
  for (const field of LANE_SETUP_PLATFORM_FIELDS) {
    const scriptPath = readPath(value[field.scriptKey]);
    if (scriptPath) parsed[field.scriptKey] = scriptPath;
  }
  if (asBool(value.injectPrimaryPath) === true) parsed.injectPrimaryPath = true;

  // `injectPrimaryPath` on its own configures nothing to run, so a config with
  // only that key is not a setup script — returning one would emit an empty
  // init step that always "succeeds". An explicit per-OS list (even empty) is
  // kept, so a layer that says "run nothing on Linux" survives the merge; the
  // resolver runs nothing for it.
  return laneSetupScriptIsConfigured(parsed) ? parsed : undefined;
}

function coerceLaneEnvInitConfig(value: unknown): LaneEnvInitConfig | undefined {
  if (!isRecord(value)) return undefined;

  const envFiles = Array.isArray(value.envFiles)
    ? value.envFiles.map(coerceLaneEnvFile).filter((entry): entry is LaneEnvFileConfig => entry != null)
    : undefined;
  const docker = coerceLaneDockerConfig(value.docker);
  const dependencies = Array.isArray(value.dependencies)
    ? value.dependencies
        .map(coerceLaneDependencyInstall)
        .filter((entry): entry is LaneDependencyInstallConfig => entry != null)
    : undefined;
  const mountPoints = Array.isArray(value.mountPoints)
    ? value.mountPoints.map(coerceLaneMountPoint).filter((entry): entry is LaneMountPointConfig => entry != null)
    : undefined;
  // `copyPaths` and `setupScript` are documented on `laneEnvInit` and on lane
  // overlay overrides, not just on templates. Dropping them here is why a
  // YAML-authored setup script silently never ran.
  const copyPaths = Array.isArray(value.copyPaths)
    ? value.copyPaths.map(coerceLaneCopyPath).filter((entry): entry is LaneCopyPathConfig => entry != null)
    : undefined;
  const setupScript = coerceLaneSetupScript(value.setupScript);

  if (
    !envFiles?.length
    && !docker
    && !dependencies?.length
    && !mountPoints?.length
    && !copyPaths?.length
    && !setupScript
  ) {
    return undefined;
  }

  return {
    ...(envFiles?.length ? { envFiles } : {}),
    ...(docker ? { docker } : {}),
    ...(dependencies?.length ? { dependencies } : {}),
    ...(mountPoints?.length ? { mountPoints } : {}),
    ...(copyPaths?.length ? { copyPaths } : {}),
    ...(setupScript ? { setupScript } : {})
  };
}

function normalizeLaneEnvInitConfig(value: LaneEnvInitConfig): LaneEnvInitConfig | undefined {
  const normalized: LaneEnvInitConfig = {
    ...(value.envFiles && value.envFiles.length > 0 ? { envFiles: value.envFiles } : {}),
    ...(value.docker ? { docker: value.docker } : {}),
    ...(value.dependencies && value.dependencies.length > 0 ? { dependencies: value.dependencies } : {}),
    ...(value.mountPoints && value.mountPoints.length > 0 ? { mountPoints: value.mountPoints } : {}),
    ...(value.copyPaths && value.copyPaths.length > 0 ? { copyPaths: value.copyPaths } : {}),
    ...(value.setupScript ? { setupScript: value.setupScript } : {})
  };

  return Object.keys(normalized).length > 0 ? normalized : undefined;
}

/**
 * Config-scope merge for `laneEnvInit`: the shared/local (or policy base/over)
 * merge through the one kernel every host uses, then normalized so an all-empty
 * result reads as "unconfigured" rather than a shell of empty arrays.
 *
 * The merge itself is deliberately NOT reimplemented here. A fifth hand-written
 * copy is how `copyPaths` and `setupScript` came to reach some merges and not
 * others.
 */
function mergeLaneEnvInit(
  base: LaneEnvInitConfig | undefined,
  over: LaneEnvInitConfig | undefined
): LaneEnvInitConfig | undefined {
  const merged = mergeLaneEnvInitConfig(base, over);
  return merged ? normalizeLaneEnvInitConfig(merged) : undefined;
}

function coerceLaneOverlayPolicy(value: unknown): ConfigLaneOverlayPolicy | null {
  if (!isRecord(value)) return null;
  const id = asString(value.id)?.trim() ?? "";
  const out: ConfigLaneOverlayPolicy = { id };

  const name = asString(value.name);
  const enabled = asBool(value.enabled);
  if (name != null) out.name = name;
  if (enabled != null) out.enabled = enabled;

  if (isRecord(value.match)) {
    const match: LaneOverlayMatch = {};
    const laneIds = asStringArray(value.match.laneIds);
    const laneTypes = asLaneTypeArray(value.match.laneTypes);
    const namePattern = asString(value.match.namePattern);
    const branchPattern = asString(value.match.branchPattern);
    const tags = asStringArray(value.match.tags);
    if (laneIds != null) match.laneIds = laneIds;
    if (laneTypes != null) match.laneTypes = laneTypes;
    if (namePattern != null) match.namePattern = namePattern;
    if (branchPattern != null) match.branchPattern = branchPattern;
    if (tags != null) match.tags = tags;
    if (Object.keys(match).length > 0) out.match = match;
  }

  if (isRecord(value.overrides)) {
    const overrides: LaneOverlayOverrides = {};
    const env = asStringMap(value.overrides.env);
    const cwd = asString(value.overrides.cwd);
    const testSuiteIds = asStringArray(value.overrides.testSuiteIds);
    const portStart = isRecord(value.overrides.portRange) ? asNumber(value.overrides.portRange.start) : undefined;
    const portEnd = isRecord(value.overrides.portRange) ? asNumber(value.overrides.portRange.end) : undefined;
    const proxyHostname = asString(value.overrides.proxyHostname)?.trim();
    const envInit = coerceLaneEnvInitConfig(value.overrides.envInit);
    if (env != null) overrides.env = env;
    if (cwd != null) overrides.cwd = cwd;
    if (testSuiteIds != null) overrides.testSuiteIds = testSuiteIds;
    if (portStart != null && portEnd != null) overrides.portRange = { start: portStart, end: portEnd };
    if (proxyHostname) overrides.proxyHostname = proxyHostname;
    if (envInit != null) overrides.envInit = envInit;
    if (Object.keys(overrides).length > 0) out.overrides = overrides;
  }

  return out;
}

function coerceLaneTemplate(value: unknown): ConfigLaneTemplate | null {
  if (!isRecord(value)) return null;
  const id = typeof value.id === "string" ? value.id.trim() : "";
  if (!id) return null;
  return {
    id,
    name: typeof value.name === "string" ? value.name.trim() : undefined,
    description: typeof value.description === "string" ? value.description.trim() : undefined,
    envFiles: Array.isArray(value.envFiles)
      ? value.envFiles.map(coerceLaneEnvFile).filter((x): x is LaneEnvFileConfig => x != null)
      : undefined,
    docker: coerceLaneDockerConfig(value.docker),
    dependencies: Array.isArray(value.dependencies)
      ? value.dependencies.map(coerceLaneDependencyInstall).filter((x): x is LaneDependencyInstallConfig => x != null)
      : undefined,
    mountPoints: Array.isArray(value.mountPoints)
      ? value.mountPoints.map(coerceLaneMountPoint).filter((x): x is LaneMountPointConfig => x != null)
      : undefined,
    copyPaths: Array.isArray(value.copyPaths)
      ? value.copyPaths.map(coerceLaneCopyPath).filter((x): x is LaneCopyPathConfig => x != null)
      : undefined,
    setupScript: coerceLaneSetupScript(value.setupScript),
    portRange: isRecord(value.portRange) && typeof value.portRange.start === "number" && typeof value.portRange.end === "number"
      ? { start: value.portRange.start, end: value.portRange.end }
      : undefined,
    envVars: isRecord(value.envVars)
      ? Object.fromEntries(Object.entries(value.envVars).filter(([, v]) => typeof v === "string")) as Record<string, string>
      : undefined,
  };
}

/**
 * The lane cleanup rules from local.yaml. The older keys, in hours, are read
 * when the new day keys are absent and come out as day keys; a save writes
 * only these, so the old keys go with the next save:
 *
 * - `autoArchiveAfterHours` becomes `archiveIdleAfterDays`, rounded up, but
 *   only when `cleanupIntervalHours` was above 0: the old rules ran only
 *   then. An interval of 0 reads as off (0); without an interval (off by
 *   default) the rule is left out, which is off too.
 * - `reclaimArchivedAfterHours` (or the older `autoDeleteArchivedAfterHours`)
 *   becomes `freeUpSpaceAfterDays` with "Ask me". Neither removed anything,
 *   and "Ask me" doesn't either. 0 meant off for a mark nobody saw, while the
 *   two-week archive reminder kept asking, so 0 is left to the default.
 * - `maxActiveLanes` and `deleteRemoteBranchOnCleanup` are dropped.
 */
function coerceLaneCleanupConfig(value: unknown): LaneCleanupConfig | undefined {
  if (!isRecord(value)) return undefined;
  const readNonNegativeInteger = (candidate: unknown): number | undefined => {
    const numeric = asNumber(candidate);
    if (numeric == null || !Number.isFinite(numeric)) return undefined;
    return Math.max(0, Math.floor(numeric));
  };
  const hoursToDays = (hours: number): number => Math.ceil(hours / 24);
  const out: LaneCleanupConfig = {};

  const archiveIdleAfterDays = readNonNegativeInteger(value.archiveIdleAfterDays);
  if (archiveIdleAfterDays != null) {
    out.archiveIdleAfterDays = archiveIdleAfterDays;
  } else {
    const legacyInterval = readNonNegativeInteger(value.cleanupIntervalHours);
    const legacyArchiveHours = readNonNegativeInteger(value.autoArchiveAfterHours);
    if (legacyInterval === 0) out.archiveIdleAfterDays = 0;
    else if (legacyInterval != null && legacyArchiveHours != null) out.archiveIdleAfterDays = hoursToDays(legacyArchiveHours);
  }

  const freeUpSpaceAfterDays = readNonNegativeInteger(value.freeUpSpaceAfterDays);
  const freeUpSpaceMode = value.freeUpSpaceMode === "auto" || value.freeUpSpaceMode === "ask"
    ? value.freeUpSpaceMode
    : undefined;
  if (freeUpSpaceAfterDays != null) {
    out.freeUpSpaceAfterDays = freeUpSpaceAfterDays;
  } else {
    const legacyReclaimHours = readNonNegativeInteger(value.reclaimArchivedAfterHours)
      ?? readNonNegativeInteger(value.autoDeleteArchivedAfterHours);
    if (legacyReclaimHours != null && legacyReclaimHours > 0) {
      out.freeUpSpaceAfterDays = hoursToDays(legacyReclaimHours);
      if (!freeUpSpaceMode) out.freeUpSpaceMode = "ask";
    }
  }
  if (freeUpSpaceMode) out.freeUpSpaceMode = freeUpSpaceMode;

  const deleteArchivedAfterDays = readNonNegativeInteger(value.deleteArchivedAfterDays);
  if (deleteArchivedAfterDays != null) out.deleteArchivedAfterDays = deleteArchivedAfterDays;
  if (typeof value.deleteLocalBranchOnAutoDelete === "boolean") {
    out.deleteLocalBranchOnAutoDelete = value.deleteLocalBranchOnAutoDelete;
  }
  const cleanBuildOutputAfterDays = readNonNegativeInteger(value.cleanBuildOutputAfterDays);
  if (cleanBuildOutputAfterDays != null) out.cleanBuildOutputAfterDays = cleanBuildOutputAfterDays;
  return Object.keys(out).length ? out : undefined;
}

const AI_TASK_KEYS: AiTaskRoutingKey[] = [
  "planning",
  "implementation",
  "review",
  "conflict_resolution",
  "narrative",
  "terminal_summary",
  "session_title",
  "session_summary",
  "handoff_summary",
  "continuity_summary",
  "context_compaction",
  "initial_context"
];

const AI_FEATURE_KEYS: AiFeatureKey[] = [
  "narratives",
  "conflict_proposals",
  "terminal_summaries",
  "initial_context"
];

function coerceAiTaskRoutingRule(value: unknown): AiTaskRoutingRule | null {
  if (!isRecord(value)) return null;
  const providerRaw = asString(value.provider)?.trim().toLowerCase();
  const provider =
    providerRaw === "auto" || providerRaw === "claude" || providerRaw === "codex"
      ? providerRaw
      : undefined;
  const model = asString(value.model);
  const timeoutMs = asNumber(value.timeoutMs);
  const maxOutputTokens = asNumber(value.maxOutputTokens);
  const temperature = asNumber(value.temperature);

  const out: AiTaskRoutingRule = {};
  if (provider) out.provider = provider;
  if (model != null) out.model = model;
  if (timeoutMs != null) out.timeoutMs = timeoutMs;
  if (maxOutputTokens != null) out.maxOutputTokens = maxOutputTokens;
  if (temperature != null) out.temperature = temperature;

  return Object.keys(out).length ? out : null;
}

function coerceAiLocalProviders(value: unknown): AiConfig["localProviders"] {
  if (!isRecord(value)) return undefined;

  const providers: NonNullable<AiConfig["localProviders"]> = {};
  for (const provider of ["ollama", "lmstudio"] as const) {
    const raw = isRecord(value[provider]) ? value[provider] : null;
    if (!raw) continue;

    const entry: NonNullable<NonNullable<AiConfig["localProviders"]>[typeof provider]> = {};
    const enabled = asBool(raw.enabled);
    if (enabled != null) entry.enabled = enabled;
    const endpoint = asString(raw.endpoint)?.trim();
    if (endpoint) entry.endpoint = endpoint;
    const autoDetect = asBool(raw.autoDetect);
    if (autoDetect != null) entry.autoDetect = autoDetect;
    if (raw.preferredModelId === null) {
      entry.preferredModelId = null;
    } else {
      const preferredModelId = asString(raw.preferredModelId)?.trim();
      if (preferredModelId) entry.preferredModelId = preferredModelId;
    }

    if (Object.keys(entry).length) providers[provider] = entry;
  }

  return Object.keys(providers).length ? providers : undefined;
}

function coerceAiConfig(value: unknown): AiConfig | undefined {
  if (!isRecord(value)) return undefined;

  const out: AiConfig = {};
  const mode = asString(value.mode)?.trim();
  if (mode === "guest" || mode === "subscription") {
    out.mode = mode;
  }

  const defaultProvider = asString(value.defaultProvider)?.trim().toLowerCase();
  if (defaultProvider === "auto" || defaultProvider === "claude" || defaultProvider === "codex") {
    out.defaultProvider = defaultProvider;
  }

  const taskRoutingRaw = isRecord(value.taskRouting) ? value.taskRouting : null;
  if (taskRoutingRaw) {
    const routing: Partial<Record<AiTaskRoutingKey, AiTaskRoutingRule>> = {};
    for (const taskKey of AI_TASK_KEYS) {
      const rule = coerceAiTaskRoutingRule(taskRoutingRaw[taskKey]);
      if (rule) routing[taskKey] = rule;
    }
    if (Object.keys(routing).length) out.taskRouting = routing;
  }

  const featuresRaw = isRecord(value.features) ? value.features : null;
  if (featuresRaw) {
    const features: Partial<Record<AiFeatureKey, boolean>> = {};
    for (const key of AI_FEATURE_KEYS) {
      const bool = asBool(featuresRaw[key]);
      if (bool != null) features[key] = bool;
    }
    if (Object.keys(features).length) out.features = features;
  }

  const budgetsRaw = isRecord(value.budgets) ? value.budgets : null;
  if (budgetsRaw) {
    const budgets: NonNullable<AiConfig["budgets"]> = {};
    for (const key of AI_FEATURE_KEYS) {
      const entry = isRecord(budgetsRaw[key]) ? budgetsRaw[key] : null;
      if (!entry) continue;
      const dailyLimit = asNumber(entry.dailyLimit);
      if (dailyLimit == null) continue;
      budgets[key] = { dailyLimit };
    }
    if (Object.keys(budgets).length) out.budgets = budgets;
  }

  const featureModelOverrides = coerceFeatureModelOverrides(value.featureModelOverrides);
  if (featureModelOverrides) out.featureModelOverrides = featureModelOverrides;
  const featureReasoningOverrides = coerceFeatureReasoningOverrides(value.featureReasoningOverrides);
  if (featureReasoningOverrides) out.featureReasoningOverrides = featureReasoningOverrides;

  const permissionsRaw = isRecord(value.permissions) ? value.permissions : null;
  if (permissionsRaw) {
    const permissions: NonNullable<AiConfig["permissions"]> = {};
    const cli = isRecord(permissionsRaw.cli) ? permissionsRaw.cli : null;
    if (cli) {
      const entry: NonNullable<NonNullable<AiConfig["permissions"]>["cli"]> = {};
      const mode = asString(cli.mode)?.trim();
      if (mode === "read-only" || mode === "edit" || mode === "full-auto") {
        entry.mode = mode;
      }
      const sandboxPermissions = asString(cli.sandboxPermissions)?.trim();
      if (sandboxPermissions === "read-only" || sandboxPermissions === "workspace-write" || sandboxPermissions === "danger-full-access") {
        entry.sandboxPermissions = sandboxPermissions;
      }
      const writablePaths = asStringArray(cli.writablePaths);
      if (writablePaths?.length) entry.writablePaths = writablePaths;
      const commandAllowlist = asStringArray(cli.commandAllowlist);
      if (commandAllowlist?.length) entry.commandAllowlist = commandAllowlist;
      const allowedTools = asStringArray(cli.allowedTools);
      if (allowedTools?.length) entry.allowedTools = allowedTools;
      const settingsSources = Array.isArray(cli.settingsSources) ? cli.settingsSources : null;
      if (settingsSources) {
        const normalized = settingsSources
          .map((item) => String(item).trim())
          .filter((item): item is "user" | "project" | "local" => item === "user" || item === "project" || item === "local");
        if (normalized.length) entry.settingsSources = normalized;
      }
      const maxBudgetUsd = asNumber(cli.maxBudgetUsd);
      if (maxBudgetUsd != null && maxBudgetUsd > 0) entry.maxBudgetUsd = maxBudgetUsd;
      if (Object.keys(entry).length) permissions.cli = entry;
    }

    const inProcess = isRecord(permissionsRaw.inProcess) ? permissionsRaw.inProcess : null;
    if (inProcess) {
      const entry: NonNullable<NonNullable<AiConfig["permissions"]>["inProcess"]> = {};
      const mode = asString(inProcess.mode)?.trim();
      if (mode === "plan" || mode === "edit" || mode === "full-auto" || mode === "config-toml") {
        entry.mode = mode;
      }
      if (Object.keys(entry).length) permissions.inProcess = entry;
    }

    const providersRaw = isRecord(permissionsRaw.providers) ? permissionsRaw.providers : null;
    if (providersRaw) {
      const providers: NonNullable<NonNullable<AiConfig["permissions"]>["providers"]> = {};
      const providerMode = (
        key: "claude" | "codex" | "cursor" | "droid" | "opencode" | "pi" | "muse" | "qwen" | "kimi" | "grok" | "copilot",
      ) => {
        const mode = asString(providersRaw[key])?.trim();
        // "auto" belongs here: it is a member of `AgentChatPermissionMode` and
        // the ACP providers offer it by name, so dropping it would let the
        // picker show a choice the config layer refuses to keep.
        if (
          mode === "default" || mode === "plan" || mode === "edit"
          || mode === "auto" || mode === "full-auto" || mode === "config-toml"
        ) {
          providers[key] = mode;
        }
      };
      providerMode("claude");
      providerMode("codex");
      providerMode("cursor");
      providerMode("droid");
      providerMode("opencode");
      providerMode("pi");
      providerMode("muse");
      providerMode("qwen");
      providerMode("kimi");
      providerMode("grok");
      providerMode("copilot");
      const codexSandbox = asString(providersRaw.codexSandbox)?.trim();
      if (codexSandbox === "read-only" || codexSandbox === "workspace-write" || codexSandbox === "danger-full-access") {
        providers.codexSandbox = codexSandbox;
      }
      const writablePaths = asStringArray(providersRaw.writablePaths);
      if (writablePaths?.length) providers.writablePaths = writablePaths;
      const allowedTools = asStringArray(providersRaw.allowedTools);
      if (allowedTools?.length) providers.allowedTools = allowedTools;
      if (Object.keys(providers).length) permissions.providers = providers;
    }

    if (Object.keys(permissions).length) out.permissions = permissions;
  }

  const conflictRaw = isRecord(value.conflictResolution) ? value.conflictResolution : null;
  if (conflictRaw) {
    const conflict: NonNullable<AiConfig["conflictResolution"]> = {};
    const changeTarget = asString(conflictRaw.changeTarget)?.trim();
    if (changeTarget === "target" || changeTarget === "source" || changeTarget === "ai_decides") {
      conflict.changeTarget = changeTarget;
    }
    const postResolution = asString(conflictRaw.postResolution)?.trim();
    if (postResolution === "unstaged" || postResolution === "staged" || postResolution === "commit") {
      conflict.postResolution = postResolution;
    }
    const prBehavior = asString(conflictRaw.prBehavior)?.trim();
    if (prBehavior === "do_nothing" || prBehavior === "open_pr" || prBehavior === "add_to_existing") {
      conflict.prBehavior = prBehavior;
    }
    const autonomy = asString(conflictRaw.autonomy)?.trim();
    if (autonomy === "propose_only" || autonomy === "auto_apply") {
      conflict.autonomy = autonomy;
    }
    const threshold = asNumber(conflictRaw.autoApplyThreshold);
    if (threshold != null) conflict.autoApplyThreshold = threshold;
    if (Object.keys(conflict).length) out.conflictResolution = conflict;
  }

  const chatRaw = isRecord(value.chat) ? value.chat : null;
  if (isRecord(value.compaction)) {
    out.compaction = Object.fromEntries(Object.entries(value.compaction).map(([id, settings]) => [id, normalizeCompactionSettings(settings)]));
  }
  const chat = coerceAiChatConfig(value.chat);
  if (chat) out.chat = chat;

  const legacySessionIntelligence: AiConfig["sessionIntelligence"] = (() => {
    const titles: NonNullable<NonNullable<AiConfig["sessionIntelligence"]>["titles"]> = {};
    const autoTitleEnabled = asBool(chatRaw?.autoTitleEnabled);
    if (autoTitleEnabled != null) titles.enabled = autoTitleEnabled;
    const autoTitleModelId = asString(chatRaw?.autoTitleModelId)?.trim();
    if (autoTitleModelId) titles.modelId = autoTitleModelId;
    const autoTitleReasoningEffort = asString(chatRaw?.autoTitleReasoningEffort)?.trim();
    if (autoTitleReasoningEffort) titles.reasoningEffort = autoTitleReasoningEffort;
    const autoTitleRefreshOnComplete = asBool(chatRaw?.autoTitleRefreshOnComplete);
    if (autoTitleRefreshOnComplete != null) titles.refreshOnComplete = autoTitleRefreshOnComplete;

    const summaries: NonNullable<NonNullable<AiConfig["sessionIntelligence"]>["summaries"]> = {};
    const terminalSummariesModelId = featureModelOverrides?.terminal_summaries;
    if (typeof terminalSummariesModelId === "string" && terminalSummariesModelId.trim().length) {
      summaries.modelId = terminalSummariesModelId.trim();
    }

    const migrated: NonNullable<AiConfig["sessionIntelligence"]> = {
      ...(Object.keys(titles).length ? { titles } : {}),
      ...(Object.keys(summaries).length ? { summaries } : {}),
    };
    return Object.keys(migrated).length ? migrated : undefined;
  })();
  const sessionIntelligence = mergeSessionIntelligenceConfig(
    legacySessionIntelligence,
    coerceSessionIntelligenceConfig(value.sessionIntelligence),
  );
  if (sessionIntelligence) out.sessionIntelligence = sessionIntelligence;

  const apiKeys = asStringMap(value.apiKeys);
  if (apiKeys && Object.keys(apiKeys).length) out.apiKeys = apiKeys;

  const localProviders = coerceAiLocalProviders(value.localProviders);
  if (localProviders) out.localProviders = localProviders;

  const customProviders = coerceAiCustomProviders(value.customProviders);
  if (customProviders) out.customProviders = customProviders;

  const customModelSlugs = asStringArray(value.customModelSlugs)
    ?.map((slug) => slug.trim())
    .filter(Boolean);
  if (customModelSlugs?.length) out.customModelSlugs = customModelSlugs;

  // Ids are lower-cased but not validated against today's provider list: this
  // field crosses the sync wire, and dropping an id a newer build wrote would
  // silently re-enable a provider the user switched off on another machine.
  const disabledProviders = asStringArray(value.disabledProviders)
    ?.map((provider) => provider.trim().toLowerCase())
    .filter(Boolean);
  if (disabledProviders?.length) out.disabledProviders = [...new Set(disabledProviders)];

  const workerSafety = coerceWorkerSafetyPolicy(value.workerSafety);
  if (workerSafety) out.workerSafety = workerSafety;

  return Object.keys(out).length ? out : undefined;
}

function coerceAiCustomProviders(value: unknown): AiConfig["customProviders"] {
  if (!Array.isArray(value)) return undefined;
  const out = value.flatMap((entry) => {
    if (!isRecord(entry)) return [];
    const id = asString(entry.id)?.trim();
    const baseURL = asString(entry.baseURL)?.trim();
    const models = asStringArray(entry.models)?.map((model) => model.trim()).filter(Boolean) ?? [];
    if (!id || !baseURL || !models.length) return [];
    const npmRaw = asString(entry.npm)?.trim();
    const npm: AiCustomProviderConfig["npm"] =
      npmRaw === "@ai-sdk/openai-compatible" || npmRaw === "@ai-sdk/openai" || npmRaw === "@ai-sdk/anthropic"
        ? npmRaw
        : undefined;
    const name = asString(entry.name)?.trim();
    const encoding: AiCustomProviderConfig["encoding"] =
      entry.encoding === "gzip" || entry.encoding === "zstd" ? entry.encoding : undefined;
    const cacheFormat: AiCustomProviderConfig["cacheFormat"] =
      entry.cacheFormat === "anthropic" || entry.cacheFormat === "alibaba" ? entry.cacheFormat : undefined;
    return [{
      id,
      name: name || id,
      baseURL,
      ...(npm ? { npm } : {}),
      models,
      ...(encoding ? { encoding } : {}),
      ...(cacheFormat ? { cacheFormat } : {}),
    }];
  });
  return out.length ? out : undefined;
}

function normalizePriorityLabels(value: unknown): Array<"urgent" | "high" | "normal" | "low" | "none"> | undefined {
  const labels = asStringArray(value);
  if (!labels) return undefined;
  const normalized = labels
    .map((entry) => entry.trim().toLowerCase())
    .filter(
      (entry): entry is "urgent" | "high" | "normal" | "low" | "none" =>
        entry === "urgent" || entry === "high" || entry === "normal" || entry === "low" || entry === "none"
    );
  return normalized.length ? normalized : undefined;
}

function normalizeIssueStateKey(value: unknown):
  | "todo"
  | "in_progress"
  | "in_review"
  | "done"
  | "canceled"
  | "blocked"
  | null {
  const state = asString(value)?.trim().toLowerCase() ?? "";
  if (
    state === "todo" ||
    state === "in_progress" ||
    state === "in_review" ||
    state === "done" ||
    state === "canceled" ||
    state === "blocked"
  ) {
    return state;
  }
  return null;
}

function coerceLinearSync(value: unknown): LinearSyncConfig | undefined {
  if (!isRecord(value)) return undefined;
  const out: LinearSyncConfig = {};
  const enabled = asBool(value.enabled);
  if (enabled != null) out.enabled = enabled;

  const pollingIntervalSec = asNumber(value.pollingIntervalSec);
  if (pollingIntervalSec != null) out.pollingIntervalSec = Math.max(5, Math.floor(pollingIntervalSec));

  if (Array.isArray(value.projects)) {
    const projects = value.projects
      .map((entry) => {
        if (!isRecord(entry)) return null;
        const slug = asString(entry.slug)?.trim();
        if (!slug) return null;
        const stateMapRaw = isRecord(entry.stateMap) ? entry.stateMap : null;
        let stateMap: Record<string, string> | undefined;
        if (stateMapRaw) {
          const next: Record<string, string> = {};
          for (const [rawKey, rawValue] of Object.entries(stateMapRaw)) {
            const key = normalizeIssueStateKey(rawKey);
            const mapped = asString(rawValue)?.trim();
            if (!key || !mapped) continue;
            next[key] = mapped;
          }
          if (Object.keys(next).length) stateMap = next;
        }
        return {
          slug,
          ...(asString(entry.defaultWorker)?.trim() ? { defaultWorker: asString(entry.defaultWorker)!.trim() } : {}),
          ...(asString(entry.teamKey)?.trim() ? { teamKey: asString(entry.teamKey)!.trim() } : {}),
          ...(stateMap ? { stateMap } : {})
        };
      })
      .filter((entry): entry is NonNullable<typeof entry> => entry != null);
    if (projects.length) out.projects = projects;
  }

  if (isRecord(value.routing)) {
    const byLabel = asStringMap(value.routing.byLabel);
    if (byLabel && Object.keys(byLabel).length) out.routing = { byLabel };
  }

  if (isRecord(value.assignment)) {
    const setAssigneeOnDispatch = asBool(value.assignment.setAssigneeOnDispatch);
    if (setAssigneeOnDispatch != null) out.assignment = { setAssigneeOnDispatch };
  }

  if (isRecord(value.autoDispatch)) {
    const rules = Array.isArray(value.autoDispatch.rules)
      ? value.autoDispatch.rules
          .map((rule, index) => {
            if (!isRecord(rule)) return null;
            const actionRaw = asString(rule.action)?.trim();
            const action: LinearAutoDispatchAction | null =
              actionRaw === "auto" || actionRaw === "escalate"
                ? actionRaw
                : null;
            if (!action) return null;
            const match = isRecord(rule.match) ? rule.match : null;
            const labels = match ? asStringArray(match.labels) : undefined;
            const priority = match ? normalizePriorityLabels(match.priority) : undefined;
            const projectSlugs = match ? asStringArray(match.projectSlugs) : undefined;
            const owner = match ? asStringArray(match.owner) : undefined;
            return {
              id: asString(rule.id)?.trim() || `rule-${index + 1}`,
              action,
              ...(asString(rule.template)?.trim() ? { template: asString(rule.template)!.trim() } : {}),
              ...(labels || priority || projectSlugs || owner
                ? {
                    match: {
                      ...(labels ? { labels } : {}),
                      ...(priority ? { priority } : {}),
                      ...(projectSlugs ? { projectSlugs } : {}),
                      ...(owner ? { owner } : {})
                    }
                  }
                : {})
            };
          })
          .filter((entry): entry is NonNullable<typeof entry> => entry != null)
      : undefined;
    const defaultActionRaw = asString(value.autoDispatch.default)?.trim();
    const defaultAction: LinearAutoDispatchAction | null =
      defaultActionRaw === "auto" || defaultActionRaw === "escalate"
        ? defaultActionRaw
        : null;
    const autoDispatch: NonNullable<LinearSyncConfig["autoDispatch"]> = {};
    if (rules?.length) autoDispatch.rules = rules;
    if (defaultAction) autoDispatch.default = defaultAction;
    if (Object.keys(autoDispatch).length) out.autoDispatch = autoDispatch;
  }

  if (isRecord(value.concurrency)) {
    const global = asNumber(value.concurrency.global);
    const byStateRaw = isRecord(value.concurrency.byState) ? value.concurrency.byState : null;
    let byState: Record<string, number> | undefined;
    if (byStateRaw) {
      const next: Record<string, number> = {};
      for (const [rawKey, rawValue] of Object.entries(byStateRaw)) {
        const key = normalizeIssueStateKey(rawKey);
        const n = asNumber(rawValue);
        if (!key || n == null) continue;
        next[key] = Math.max(0, Math.floor(n));
      }
      if (Object.keys(next).length) byState = next;
    }
    if (global != null || byState) {
      out.concurrency = {
        ...(global != null ? { global: Math.max(1, Math.floor(global)) } : {}),
        ...(byState ? { byState } : {})
      };
    }
  }

  if (isRecord(value.reconciliation)) {
    const enabled = asBool(value.reconciliation.enabled);
    const stalledTimeoutSec = asNumber(value.reconciliation.stalledTimeoutSec);
    if (enabled != null || stalledTimeoutSec != null) {
      out.reconciliation = {
        ...(enabled != null ? { enabled } : {}),
        ...(stalledTimeoutSec != null ? { stalledTimeoutSec: Math.max(30, Math.floor(stalledTimeoutSec)) } : {})
      };
    }
  }

  if (isRecord(value.classification)) {
    const mode = asString(value.classification.mode)?.trim();
    const confidenceThreshold = asNumber(value.classification.confidenceThreshold);
    if (mode || confidenceThreshold != null) {
      out.classification = {
        ...(mode === "heuristics" || mode === "ai" || mode === "hybrid" ? { mode } : {}),
        ...(confidenceThreshold != null ? { confidenceThreshold: Math.max(0, Math.min(1, confidenceThreshold)) } : {})
      };
    }
  }

  if (isRecord(value.artifacts)) {
    const mode = asString(value.artifacts.mode)?.trim();
    if (mode === "links" || mode === "attachments") out.artifacts = { mode };
  }

  return Object.keys(out).length ? out : undefined;
}

function mergeLinearSync(shared?: LinearSyncConfig, local?: LinearSyncConfig): LinearSyncConfig | undefined {
  if (!shared && !local) return undefined;
  const out: LinearSyncConfig = {
    enabled: local?.enabled ?? shared?.enabled,
    pollingIntervalSec: local?.pollingIntervalSec ?? shared?.pollingIntervalSec,
    projects: local?.projects ?? shared?.projects,
    routing: {
      ...(shared?.routing ?? {}),
      ...(local?.routing ?? {}),
      byLabel: {
        ...(shared?.routing?.byLabel ?? {}),
        ...(local?.routing?.byLabel ?? {}),
      }
    },
    assignment: {
      ...(shared?.assignment ?? {}),
      ...(local?.assignment ?? {}),
    },
    autoDispatch: {
      ...(shared?.autoDispatch ?? {}),
      ...(local?.autoDispatch ?? {}),
      ...(local?.autoDispatch?.rules != null
        ? { rules: local.autoDispatch.rules }
        : shared?.autoDispatch?.rules != null
          ? { rules: shared.autoDispatch.rules }
          : {}),
    },
    concurrency: {
      ...(shared?.concurrency ?? {}),
      ...(local?.concurrency ?? {}),
      byState: {
        ...(shared?.concurrency?.byState ?? {}),
        ...(local?.concurrency?.byState ?? {}),
      }
    },
    reconciliation: {
      ...(shared?.reconciliation ?? {}),
      ...(local?.reconciliation ?? {}),
    },
    classification: {
      ...(shared?.classification ?? {}),
      ...(local?.classification ?? {}),
    },
    artifacts: {
      ...(shared?.artifacts ?? {}),
      ...(local?.artifacts ?? {}),
    }
  };
  return Object.keys(out).length ? out : undefined;
}

function mergeAiPermissions(
  sharedPermissions?: AiConfig["permissions"],
  localPermissions?: AiConfig["permissions"]
): AiConfig["permissions"] {
  if (!sharedPermissions && !localPermissions) return undefined;
  const permissions = {
    ...(sharedPermissions ?? {}),
    ...(localPermissions ?? {}),
    cli: {
      ...(sharedPermissions?.cli ?? {}),
      ...(localPermissions?.cli ?? {})
    },
    inProcess: {
      ...(sharedPermissions?.inProcess ?? {}),
      ...(localPermissions?.inProcess ?? {})
    },
    providers: {
      ...(sharedPermissions?.providers ?? {}),
      ...(localPermissions?.providers ?? {})
    }
  };
  return Object.keys(permissions).length ? permissions : undefined;
}

function mergeSessionIntelligenceConfig(
  sharedSessionIntelligence?: AiConfig["sessionIntelligence"],
  localSessionIntelligence?: AiConfig["sessionIntelligence"],
): AiConfig["sessionIntelligence"] {
  if (!sharedSessionIntelligence && !localSessionIntelligence) return undefined;
  const titles = {
    ...(sharedSessionIntelligence?.titles ?? {}),
    ...(localSessionIntelligence?.titles ?? {}),
  };
  const summaries = {
    ...(sharedSessionIntelligence?.summaries ?? {}),
    ...(localSessionIntelligence?.summaries ?? {}),
  };
  const sessionIntelligence: NonNullable<AiConfig["sessionIntelligence"]> = {
    ...(Object.keys(titles).length ? { titles } : {}),
    ...(Object.keys(summaries).length ? { summaries } : {}),
  };
  return Object.keys(sessionIntelligence).length ? sessionIntelligence : undefined;
}

export function mergeAiConfig(sharedAi?: AiConfig, localAi?: Partial<AiConfig>): AiConfig | undefined {
  if (!sharedAi && !localAi) return undefined;
  const taskRouting: Partial<Record<AiTaskRoutingKey, AiTaskRoutingRule>> = {
    ...(sharedAi?.taskRouting ?? {}),
    ...(localAi?.taskRouting ?? {})
  };
  const features = {
    ...(sharedAi?.features ?? {}),
    ...(localAi?.features ?? {})
  };
  const budgets = {
    ...(sharedAi?.budgets ?? {}),
    ...(localAi?.budgets ?? {})
  };
  const permissions = mergeAiPermissions(sharedAi?.permissions, localAi?.permissions);
  const conflictResolution = {
    ...(sharedAi?.conflictResolution ?? {}),
    ...(localAi?.conflictResolution ?? {})
  };
  const chat = {
    ...(sharedAi?.chat ?? {}),
    ...(localAi?.chat ?? {})
  };
  const sessionIntelligence = mergeSessionIntelligenceConfig(sharedAi?.sessionIntelligence, localAi?.sessionIntelligence);
  const featureModelOverrides = {
    ...(sharedAi?.featureModelOverrides ?? {}),
    ...(localAi?.featureModelOverrides ?? {})
  };
  const featureReasoningOverrides = {
    ...(sharedAi?.featureReasoningOverrides ?? {}),
    ...(localAi?.featureReasoningOverrides ?? {})
  };
  const apiKeys = {
    ...(sharedAi?.apiKeys ?? {}),
    ...(localAi?.apiKeys ?? {})
  };
  // Replace semantics (not union): the UI writes the full authoritative list,
  // and this merge also runs on the ai.updateConfig write-patch path — a union
  // would make removals impossible to persist. Absent = keep, [] = clear.
  const customProviders = localAi?.customProviders ?? sharedAi?.customProviders ?? [];
  const customModelSlugs = localAi?.customModelSlugs ?? sharedAi?.customModelSlugs ?? [];
  // Same replace semantics, for the same reason: the toggle writes the whole
  // authoritative list, so re-enabling a provider has to be expressible as a
  // shorter list rather than as an absence a union would ignore.
  const disabledProviders = localAi?.disabledProviders ?? sharedAi?.disabledProviders ?? [];
  const localProvidersEntries = (["ollama", "lmstudio"] as const)
    .map((provider) => {
      const mergedProvider = {
        ...(sharedAi?.localProviders?.[provider] ?? {}),
        ...(localAi?.localProviders?.[provider] ?? {}),
      };
      return Object.keys(mergedProvider).length ? [provider, mergedProvider] as const : null;
    })
    .filter((entry): entry is readonly ["ollama" | "lmstudio", Record<string, unknown>] => entry != null);
  const localProviders = Object.fromEntries(localProvidersEntries) as AiConfig["localProviders"];
  const workerSafety = mergeWorkerSafetyPolicy(sharedAi?.workerSafety, localAi?.workerSafety);
  const out: AiConfig = {
    mode: localAi?.mode ?? sharedAi?.mode,
    defaultProvider: localAi?.defaultProvider ?? sharedAi?.defaultProvider,
    ...((sharedAi?.compaction || localAi?.compaction) ? { compaction: { ...sharedAi?.compaction, ...localAi?.compaction } } : {}),
    ...(Object.keys(taskRouting).length ? { taskRouting } : {}),
    ...(Object.keys(features).length ? { features } : {}),
    ...(Object.keys(budgets).length ? { budgets } : {}),
    ...(permissions ? { permissions } : {}),
    ...(Object.keys(conflictResolution).length ? { conflictResolution } : {}),
    ...(Object.keys(chat).length ? { chat } : {}),
    ...(sessionIntelligence ? { sessionIntelligence } : {}),
    ...(Object.keys(featureModelOverrides).length ? { featureModelOverrides } : {}),
    ...(Object.keys(featureReasoningOverrides).length ? { featureReasoningOverrides } : {}),
    ...(Object.keys(apiKeys).length ? { apiKeys } : {}),
    ...(customProviders.length ? { customProviders } : {}),
    ...(customModelSlugs.length ? { customModelSlugs } : {}),
    ...(disabledProviders.length ? { disabledProviders } : {}),
    ...(localProvidersEntries.length ? { localProviders } : {}),
    ...(workerSafety ? { workerSafety } : {}),
  };
  return Object.keys(out).length ? out : undefined;
}

function coerceProjectUiConfig(value: unknown): ProjectConfigFile["ui"] {
  if (!isRecord(value)) return undefined;
  const linearBatchLaunchDefaultPrompt = asString(value.linearBatchLaunchDefaultPrompt)?.trim();
  const webhookGatewayPublicUrl = asString(value.webhookGatewayPublicUrl)?.trim();
  const out: NonNullable<ProjectConfigFile["ui"]> = {};
  if (linearBatchLaunchDefaultPrompt) out.linearBatchLaunchDefaultPrompt = linearBatchLaunchDefaultPrompt;
  if (webhookGatewayPublicUrl) out.webhookGatewayPublicUrl = webhookGatewayPublicUrl;
  return Object.keys(out).length ? out : undefined;
}

/**
 * Only the two modes are accepted. An unknown string is dropped rather than
 * passed through, so a hand-edited YAML typo falls back to the in-app default
 * instead of silently routing every link to the system browser. The same rule
 * applies to `autoOpenDevServer`: anything that is not a boolean is dropped and
 * the default (open it) stands.
 */
function coerceProjectBrowserConfig(value: unknown): ProjectConfigFile["browser"] {
  if (!isRecord(value)) return undefined;
  const rawLinkOpenMode = asString(value.linkOpenMode)?.trim();
  const linkOpenMode = rawLinkOpenMode === "in-app" || rawLinkOpenMode === "external"
    ? rawLinkOpenMode
    : undefined;
  const autoOpenDevServer = typeof value.autoOpenDevServer === "boolean"
    ? value.autoOpenDevServer
    : undefined;
  if (linkOpenMode === undefined && autoOpenDevServer === undefined) return undefined;
  return {
    ...(linkOpenMode !== undefined ? { linkOpenMode } : {}),
    ...(autoOpenDevServer !== undefined ? { autoOpenDevServer } : {}),
  };
}

function coerceGithubConfig(value: unknown): ProjectConfigFile["github"] {
  if (!isRecord(value)) return undefined;
  const prPollingIntervalSeconds = asNumber(value.prPollingIntervalSeconds);
  const rawTranscriptGists = isRecord(value.prTranscriptGists) ? value.prTranscriptGists : null;
  const prTranscriptGistsEnabled = rawTranscriptGists
    ? asBool(rawTranscriptGists.enabled)
    : null;
  const autoMapByBranch = asBool(value.autoMapByBranch);
  const prDeeplinkFooter = asBool(value.prDeeplinkFooter);
  const github: NonNullable<ProjectConfigFile["github"]> = {};
  if (prPollingIntervalSeconds != null) {
    github.prPollingIntervalSeconds = prPollingIntervalSeconds;
  }
  if (prTranscriptGistsEnabled != null) {
    github.prTranscriptGists = { enabled: prTranscriptGistsEnabled };
  }
  if (autoMapByBranch != null) {
    github.autoMapByBranch = autoMapByBranch;
  }
  if (prDeeplinkFooter != null) {
    github.prDeeplinkFooter = prDeeplinkFooter;
  }
  return Object.keys(github).length ? github : undefined;
}

/**
 * `ade.yaml` is committed, so whatever it says applies on every
 * collaborator's machine. The rules that remove things on their own (the
 * automatic delete, its branch delete, and automatic free-up, which also
 * removes ignored files such as `.env.local`) count only from `local.yaml`,
 * where Settings saves them. A shared `freeUpSpaceMode: auto` reads as "ask".
 */
function mergeLaneCleanup(
  shared?: LaneCleanupConfig,
  local?: LaneCleanupConfig,
): LaneCleanupConfig | undefined {
  if (!shared && !local) return undefined;
  const {
    deleteArchivedAfterDays: _sharedDeleteAfter,
    deleteLocalBranchOnAutoDelete: _sharedDeleteBranch,
    freeUpSpaceMode: sharedFreeUpMode,
    ...sharedSafe
  } = shared ?? {};
  return {
    ...sharedSafe,
    ...(sharedFreeUpMode ? { freeUpSpaceMode: "ask" as const } : {}),
    ...(local ?? {}),
  };
}

function mergeGithubConfig(
  shared?: ProjectConfigFile["github"],
  local?: ProjectConfigFile["github"],
): EffectiveProjectConfig["github"] {
  if (!shared && !local) return undefined;
  const github: NonNullable<EffectiveProjectConfig["github"]> = {};
  const prPollingIntervalSeconds = local?.prPollingIntervalSeconds ?? shared?.prPollingIntervalSeconds;
  if (prPollingIntervalSeconds != null) {
    github.prPollingIntervalSeconds = prPollingIntervalSeconds;
  }
  const prTranscriptGistsEnabled = local?.prTranscriptGists?.enabled ?? shared?.prTranscriptGists?.enabled;
  if (prTranscriptGistsEnabled != null) {
    github.prTranscriptGists = { enabled: prTranscriptGistsEnabled };
  }
  const autoMapByBranch = local?.autoMapByBranch ?? shared?.autoMapByBranch;
  if (autoMapByBranch != null) {
    github.autoMapByBranch = autoMapByBranch;
  }
  const prDeeplinkFooter = local?.prDeeplinkFooter ?? shared?.prDeeplinkFooter;
  if (prDeeplinkFooter != null) {
    github.prDeeplinkFooter = prDeeplinkFooter;
  }
  return Object.keys(github).length ? github : undefined;
}

function coerceJiraProjectKeys(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const keys: string[] = [];
  for (const entry of value) {
    const key = asString(entry)?.trim().toUpperCase();
    if (!key || !/^[A-Z][A-Z0-9_]{0,9}$/.test(key) || seen.has(key)) continue;
    seen.add(key);
    keys.push(key);
  }
  return keys;
}

function coerceIssueTrackers(value: unknown): ProjectConfigFile["issueTrackers"] {
  if (!isRecord(value) || !isRecord(value.jira)) return undefined;
  const projectKeys = coerceJiraProjectKeys(value.jira.projectKeys);
  return projectKeys.length ? { jira: { projectKeys } } : undefined;
}

function mergeIssueTrackers(
  shared?: ProjectConfigFile["issueTrackers"],
  local?: ProjectConfigFile["issueTrackers"],
): EffectiveProjectConfig["issueTrackers"] {
  const projectKeys = coerceJiraProjectKeys([
    ...(shared?.jira?.projectKeys ?? []),
    ...(local?.jira?.projectKeys ?? []),
  ]);
  return projectKeys.length ? { jira: { projectKeys } } : undefined;
}

function coerceConfigFile(value: unknown): ProjectConfigFile {
  if (!isRecord(value)) {
    return {
      version: VERSION,
      testSuites: [],
      laneOverlayPolicies: [],
      automations: [],
    };
  }

  const version = asNumber(value.version) ?? VERSION;
  const project = coerceProjectIdentityConfig(value.project);
  const testSuites = Array.isArray(value.testSuites)
    ? value.testSuites.map(coerceTestSuite).filter((x): x is ConfigTestSuiteDefinition => x != null)
    : [];
  const laneOverlayPolicies = Array.isArray(value.laneOverlayPolicies)
    ? value.laneOverlayPolicies.map(coerceLaneOverlayPolicy).filter((x): x is ConfigLaneOverlayPolicy => x != null)
    : [];
  const automations = Array.isArray(value.automations)
    ? value.automations.map(coerceAutomationRule).filter((x): x is ConfigAutomationRule => x != null)
    : [];
  const environments = Array.isArray(value.environments)
    ? value.environments.map(coerceEnvironmentMapping).filter((x): x is EnvironmentMapping => x != null)
    : [];
  const laneEnvInit = coerceLaneEnvInitConfig(value.laneEnvInit);
  const laneTemplates = Array.isArray(value.laneTemplates)
    ? value.laneTemplates.map(coerceLaneTemplate).filter((x): x is ConfigLaneTemplate => x != null)
    : undefined;
  const defaultLaneTemplate = typeof value.defaultLaneTemplate === "string" ? value.defaultLaneTemplate.trim() || undefined : undefined;
  const laneCleanup = coerceLaneCleanupConfig(value.laneCleanup);

  const github = coerceGithubConfig(value.github);
  const issueTrackers = coerceIssueTrackers(value.issueTrackers);

  const git = (() => {
    if (!isRecord(value.git)) return undefined;
    // Older configs may still carry retired git settings; only the new-lane
    // base source is kept, as the fallback for the new-lane defaults.
    const newLaneBaseSource = asNewLaneBaseSource(value.git.newLaneBaseSource);
    const out: NonNullable<ProjectConfigFile["git"]> = {};
    if (newLaneBaseSource) out.newLaneBaseSource = newLaneBaseSource;
    return Object.keys(out).length ? out : undefined;
  })();

  const providersRaw = isRecord(value.providers)
    ? { ...(value.providers as Record<string, unknown>) }
    : undefined;
  const ai = coerceAiConfig(value.ai);
  const linearSync = coerceLinearSync(value.linearSync);
  const ui = coerceProjectUiConfig(value.ui);
  const browser = coerceProjectBrowserConfig(value.browser);
  // This computer's spend cap (`shared/spendCap.ts`): the old fields as
  // written, and the new shape for a folder with no GitHub repository.
  const usage = normalizeBudgetCapConfig(value.usage);

  if (providersRaw) {
    delete providersRaw.mode;
    delete providersRaw.ai;
  }

  return {
    version,
    ...(project ? { project } : {}),
    testSuites,
    laneOverlayPolicies,
    automations,
    ...(laneEnvInit ? { laneEnvInit } : {}),
    ...(laneTemplates?.length ? { laneTemplates } : {}),
    ...(defaultLaneTemplate ? { defaultLaneTemplate } : {}),
    ...(laneCleanup ? { laneCleanup } : {}),
    ...(environments.length ? { environments } : {}),
    ...(github ? { github } : {}),
    ...(issueTrackers ? { issueTrackers } : {}),
    ...(git ? { git } : {}),
    ...(ai ? { ai } : {}),
    ...(providersRaw && Object.keys(providersRaw).length ? { providers: providersRaw } : {}),
    ...(linearSync ? { linearSync } : {}),
    ...(ui ? { ui } : {}),
    ...(browser ? { browser } : {}),
    ...(usage ? { usage } : {})
  };
}

function readConfigFile(filePath: string): { config: ProjectConfigFile; raw: string } {
  try {
    const raw = fs.readFileSync(filePath, "utf8");
    if (!raw.trim().length) {
      return {
        config: { version: VERSION, testSuites: [], laneOverlayPolicies: [], automations: [] },
        raw
      };
    }
    const parsed = YAML.parse(raw);
    return { config: coerceConfigFile(parsed), raw };
  } catch (err: any) {
    if (err?.code === "ENOENT") {
      return {
        config: { version: VERSION, testSuites: [], laneOverlayPolicies: [], automations: [] },
        raw: ""
      };
    }
    throw err;
  }
}

function coerceProjectIdentityConfig(value: unknown): ProjectIdentityConfig | undefined {
  if (!isRecord(value)) return undefined;
  if (Object.prototype.hasOwnProperty.call(value, "iconPath") && value.iconPath === null) {
    return { iconPath: null };
  }
  const iconPath = asString(value.iconPath)?.trim();
  return iconPath ? { iconPath } : undefined;
}

function toCanonicalYaml(config: ProjectConfigFile): string {
  const normalized: ProjectConfigFile = {
    version: VERSION,
    ...(config.project ? { project: config.project } : {}),
    testSuites: config.testSuites ?? [],
    laneOverlayPolicies: config.laneOverlayPolicies ?? [],
    automations: config.automations ?? [],
    ...(config.laneEnvInit ? { laneEnvInit: config.laneEnvInit } : {}),
    ...(config.laneTemplates?.length ? { laneTemplates: config.laneTemplates } : {}),
    ...(config.defaultLaneTemplate ? { defaultLaneTemplate: config.defaultLaneTemplate } : {}),
    ...(config.laneCleanup ? { laneCleanup: config.laneCleanup } : {}),
    ...(config.environments ? { environments: config.environments } : {}),
    ...(config.github ? { github: config.github } : {}),
    ...(config.issueTrackers ? { issueTrackers: config.issueTrackers } : {}),
    ...(config.git ? { git: config.git } : {}),
    ...(config.ai ? { ai: config.ai } : {}),
    ...(config.providers ? { providers: config.providers } : {}),
    ...(config.linearSync ? { linearSync: config.linearSync } : {}),
    ...(config.ui ? { ui: config.ui } : {}),
    ...(config.browser ? { browser: config.browser } : {}),
    ...(config.usage ? { usage: config.usage } : {})
  };
  return YAML.stringify(normalized, { indent: 2 });
}

function hashContent(content: string): string {
  return createHash("sha256").update(content).digest("hex");
}

function createDefId(projectId: string, key: string): string {
  return `${projectId}:${key}`;
}

function mergeById<T extends { id: string }>(base: T[] = [], local: T[] = [], merge: (a: T, b: T) => T): T[] {
  const out: T[] = [];
  const indexById = new Map<string, number>();

  for (const entry of base) {
    const id = (entry.id ?? "").trim();
    if (!id) continue;
    if (indexById.has(id)) continue;
    indexById.set(id, out.length);
    out.push(entry);
  }

  for (const entry of local) {
    const id = (entry.id ?? "").trim();
    if (!id) continue;
    const idx = indexById.get(id);
    if (idx == null) {
      indexById.set(id, out.length);
      out.push(entry);
      continue;
    }
    out[idx] = merge(out[idx]!, entry);
  }

  return out;
}

function resolveEffectiveConfig(shared: ProjectConfigFile, local: ProjectConfigFile): EffectiveProjectConfig {
  const project = {
    ...(shared.project ?? {}),
    ...(local.project ?? {}),
  };
  const mergedSuites = mergeById(shared.testSuites ?? [], local.testSuites ?? [], (base, over) => ({
    ...base,
    ...over,
    ...(base.env || over.env ? { env: { ...(base.env ?? {}), ...(over.env ?? {}) } } : {})
  }));

  const mergedLaneOverlayPolicies = mergeById(
    shared.laneOverlayPolicies ?? [],
    local.laneOverlayPolicies ?? [],
    (base, over) => ({
      ...base,
      ...over,
      ...(base.match || over.match ? { match: { ...(base.match ?? {}), ...(over.match ?? {}) } } : {}),
      ...(base.overrides || over.overrides
        ? {
            overrides: {
              ...(base.overrides ?? {}),
              ...(over.overrides ?? {}),
              ...(base.overrides?.env || over.overrides?.env
                ? { env: { ...(base.overrides?.env ?? {}), ...(over.overrides?.env ?? {}) } }
                : {}),
              ...(mergeLaneEnvInit(base.overrides?.envInit, over.overrides?.envInit)
                ? { envInit: mergeLaneEnvInit(base.overrides?.envInit, over.overrides?.envInit) }
                : {})
            }
          }
        : {})
    })
  );

  const mergedAutomations = mergeById(shared.automations ?? [], local.automations ?? [], (base, over) => ({
    ...base,
    ...over,
    ...(over.triggers != null ? { triggers: over.triggers } : base.triggers != null ? { triggers: base.triggers } : {}),
    ...(over.trigger != null ? { trigger: over.trigger } : base.trigger != null ? { trigger: base.trigger } : {}),
    ...(over.execution != null ? { execution: over.execution } : base.execution != null ? { execution: base.execution } : {}),
    ...(over.actions != null ? { actions: over.actions } : base.actions != null ? { actions: base.actions } : {}),
    ...(over.executor != null ? { executor: over.executor } : base.executor != null ? { executor: base.executor } : {}),
    ...(over.toolPalette != null ? { toolPalette: over.toolPalette } : base.toolPalette != null ? { toolPalette: base.toolPalette } : {}),
    ...(over.contextSources != null ? { contextSources: over.contextSources } : base.contextSources != null ? { contextSources: base.contextSources } : {}),
    ...(over.guardrails != null ? { guardrails: over.guardrails } : base.guardrails != null ? { guardrails: base.guardrails } : {}),
    ...(over.outputs != null ? { outputs: over.outputs } : base.outputs != null ? { outputs: base.outputs } : {}),
    ...(over.verification != null ? { verification: over.verification } : base.verification != null ? { verification: base.verification } : {})
  }));
  const laneEnvInit = mergeLaneEnvInit(shared.laneEnvInit, local.laneEnvInit);

  const mergedLaneTemplates = mergeById(
    shared.laneTemplates ?? [],
    local.laneTemplates ?? [],
    (base, over) => ({ ...base, ...over })
  );

  const defaultLaneTemplate =
    local.defaultLaneTemplate === NO_DEFAULT_LANE_TEMPLATE
      ? undefined
      : local.defaultLaneTemplate ?? shared.defaultLaneTemplate;

  const testSuites: TestSuiteDefinition[] = mergedSuites.map((entry) => ({
    id: entry.id.trim(),
    name: entry.name?.trim() ?? "",
    command: (entry.command ?? []).map((c) => c.trim()).filter(Boolean),
    cwd: entry.cwd?.trim() ?? "",
    env: entry.env ?? {},
    timeoutMs: entry.timeoutMs ?? null,
    tags: entry.tags ?? []
  }));

  const laneOverlayPolicies: LaneOverlayPolicy[] = mergedLaneOverlayPolicies.map((entry) => ({
    id: entry.id.trim(),
    name: entry.name?.trim() ?? entry.id.trim(),
    enabled: entry.enabled ?? true,
    match: {
      ...(entry.match?.laneIds ? { laneIds: entry.match.laneIds.map((v) => v.trim()).filter(Boolean) } : {}),
      ...(entry.match?.laneTypes ? { laneTypes: entry.match.laneTypes } : {}),
      ...(entry.match?.namePattern ? { namePattern: entry.match.namePattern.trim() } : {}),
      ...(entry.match?.branchPattern ? { branchPattern: entry.match.branchPattern.trim() } : {}),
      ...(entry.match?.tags ? { tags: entry.match.tags.map((v) => v.trim()).filter(Boolean) } : {})
    },
    overrides: {
      ...(entry.overrides?.env ? { env: entry.overrides.env } : {}),
      ...(entry.overrides?.cwd ? { cwd: entry.overrides.cwd.trim() } : {}),
      ...(entry.overrides?.testSuiteIds ? { testSuiteIds: entry.overrides.testSuiteIds.map((v) => v.trim()).filter(Boolean) } : {}),
      ...(entry.overrides?.portRange ? { portRange: { ...entry.overrides.portRange } } : {}),
      ...(entry.overrides?.proxyHostname ? { proxyHostname: entry.overrides.proxyHostname.trim() } : {}),
      ...(entry.overrides?.envInit ? { envInit: mergeLaneEnvInit(undefined, entry.overrides.envInit) } : {})
    }
  }));

  const automations: AutomationRule[] = mergedAutomations.map((entry) => {
    const triggers = coerceAutomationTriggers(entry.triggers, entry.trigger);
    const legacyTrigger = coerceAutomationTrigger(entry.trigger);
    const baseExecution = entry.execution ?? ((entry.actions?.length ?? 0) > 0
      ? { kind: "built-in" as const, builtIn: { actions: entry.actions ?? [] } }
      : { kind: "agent-session" as const, session: {} });
    // Lane-mode migration: legacy rules with a leading `create-lane` action collapse
    // into `execution.laneMode: "create"`, carrying the action's name template forward
    // as a "custom" preset. Rules without that action default to "reuse".
    const firstAction = baseExecution.kind === "built-in"
      ? (baseExecution.builtIn?.actions?.[0] ?? null)
      : (entry.actions?.[0] ?? null);
    const execution = baseExecution.laneMode
      ? baseExecution
      : firstAction?.type === "create-lane"
        ? {
            ...baseExecution,
            laneMode: "create" as const,
            laneNamePreset: "custom" as const,
            ...(firstAction.laneNameTemplate ? { laneNameTemplate: firstAction.laneNameTemplate } : {}),
          }
        : { ...baseExecution, laneMode: "reuse" as const };

    return {
      id: entry.id.trim(),
      name: entry.name?.trim() ?? entry.id.trim(),
      ...(entry.description?.trim() ? { description: entry.description.trim() } : {}),
      mode: entry.mode ?? "review",
      // Provenance. Configs written before these fields existed have no
      // `origin`, which reads as the user's own rule.
      origin: entry.origin ?? "user",
      ...(entry.scope ? { scope: entry.scope } : {}),
      ...(entry.originRequest?.trim() ? { originRequest: entry.originRequest.trim() } : {}),
      ...(entry.oneShot === true ? { oneShot: true } : {}),
      ...(typeof entry.maxRuns === "number" && entry.maxRuns >= 1 ? { maxRuns: Math.floor(entry.maxRuns) } : {}),
      triggers: triggers.map((trigger) => ({
        type: trigger.type,
        ...(trigger.cron ? { cron: trigger.cron.trim() } : {}),
        ...(trigger.timezone ? { timezone: trigger.timezone } : {}),
        ...(trigger.branch ? { branch: trigger.branch.trim() } : {}),
        ...(trigger.targetBranch ? { targetBranch: trigger.targetBranch.trim() } : {}),
        ...(trigger.event ? { event: trigger.event.trim() } : {}),
        ...(trigger.author ? { author: trigger.author.trim() } : {}),
        ...(trigger.authors?.length ? { authors: trigger.authors.map((value) => value.trim()).filter(Boolean) } : {}),
        ...(trigger.labels?.length ? { labels: trigger.labels.map((value) => value.trim()).filter(Boolean) } : {}),
        ...(trigger.paths?.length ? { paths: trigger.paths.map((value) => value.trim()).filter(Boolean) } : {}),
        ...(trigger.keywords?.length ? { keywords: trigger.keywords.map((value) => value.trim()).filter(Boolean) } : {}),
        ...(trigger.titleRegex ? { titleRegex: trigger.titleRegex.trim() } : {}),
        ...(trigger.bodyRegex ? { bodyRegex: trigger.bodyRegex.trim() } : {}),
        ...(trigger.namePattern ? { namePattern: trigger.namePattern.trim() } : {}),
        ...(trigger.project ? { project: trigger.project.trim() } : {}),
        ...(trigger.team ? { team: trigger.team.trim() } : {}),
        ...(trigger.assignee ? { assignee: trigger.assignee.trim() } : {}),
        ...(trigger.stateTransition ? { stateTransition: trigger.stateTransition.trim() } : {}),
        ...(trigger.changedFields?.length ? { changedFields: trigger.changedFields.map((value) => value.trim()).filter(Boolean) } : {}),
        ...(trigger.draftState ? { draftState: trigger.draftState } : {}),
        ...(trigger.secretRef ? { secretRef: trigger.secretRef.trim() } : {}),
        ...(trigger.repo ? { repo: trigger.repo.trim() } : {}),
        ...(trigger.sessionId ? { sessionId: trigger.sessionId.trim() } : {}),
        ...(trigger.providers?.length ? { providers: trigger.providers.map((value) => value.trim()).filter(Boolean) } : {}),
        ...(trigger.activeHours ? { activeHours: trigger.activeHours } : {}),
        ...(trigger.webhook ? { webhook: trigger.webhook } : {}),
      })),
      trigger: legacyTrigger ?? triggers[0] ?? { type: "manual" },
      execution,
      executor: entry.executor ?? { mode: "automation-bot" },
      ...(entry.modelConfig ? { modelConfig: entry.modelConfig } : {}),
      ...(entry.permissionConfig ? { permissionConfig: entry.permissionConfig } : {}),
      ...(entry.templateId?.trim() ? { templateId: entry.templateId.trim() } : {}),
      ...(entry.prompt?.trim() ? { prompt: entry.prompt.trim() } : {}),
      reviewProfile: entry.reviewProfile ?? "quick",
      toolPalette: entry.toolPalette?.length ? [...new Set(entry.toolPalette)] : ["repo"],
      contextSources: entry.contextSources?.length ? entry.contextSources : [],
      guardrails: entry.guardrails ?? {},
      outputs: entry.outputs ?? { disposition: "comment-only", createArtifact: true },
      verification: entry.verification ?? { verifyBeforePublish: false, mode: "intervention" },
      billingCode: entry.billingCode?.trim() || `auto:${entry.id.trim()}`,
      ...(entry.queueStatus ? { queueStatus: entry.queueStatus } : {}),
      ...(typeof entry.includeProjectContext === "boolean" ? { includeProjectContext: entry.includeProjectContext } : {}),
      actions: (entry.actions ?? []).map((action) => ({
        type: action.type,
        ...(action.targetLaneId ? { targetLaneId: action.targetLaneId.trim() } : {}),
        ...(action.suiteId ? { suiteId: action.suiteId.trim() } : {}),
        ...(action.command ? { command: action.command } : {}),
        ...(action.cwd ? { cwd: action.cwd.trim() } : {}),
        ...(action.condition ? { condition: action.condition.trim() } : {}),
        ...(action.continueOnFailure != null ? { continueOnFailure: action.continueOnFailure } : {}),
        ...(action.alwaysRun != null ? { alwaysRun: action.alwaysRun } : {}),
        ...(action.timeoutMs != null ? { timeoutMs: action.timeoutMs } : {}),
        ...(action.retry != null ? { retry: action.retry } : {}),
        ...(action.afterMinutes != null ? { afterMinutes: action.afterMinutes } : {}),
        ...(action.laneDeleteOptions ? { laneDeleteOptions: action.laneDeleteOptions } : {}),
        ...(action.laneNameTemplate ? { laneNameTemplate: action.laneNameTemplate } : {}),
        ...(action.laneDescriptionTemplate ? { laneDescriptionTemplate: action.laneDescriptionTemplate } : {}),
        ...(action.adeAction ? { adeAction: action.adeAction } : {}),
        ...(action.prompt ? { prompt: action.prompt } : {}),
        ...(action.sessionTitle ? { sessionTitle: action.sessionTitle } : {}),
        ...(action.handoffMode ? { handoffMode: action.handoffMode } : {}),
        ...(action.targetModelId ? { targetModelId: action.targetModelId.trim() } : {}),
        ...(action.targetLaneMode ? { targetLaneMode: action.targetLaneMode } : {}),
        ...(action.promptTemplate ? { promptTemplate: action.promptTemplate } : {}),
        ...(action.reasoningEffort ? { reasoningEffort: action.reasoningEffort } : {}),
      })),
      legacy: {
        ...(legacyTrigger ? { trigger: legacyTrigger } : {}),
        ...(entry.actions ? {
          actions: entry.actions.map((action) => ({
            type: action.type,
            ...(action.targetLaneId ? { targetLaneId: action.targetLaneId.trim() } : {}),
            ...(action.suiteId ? { suiteId: action.suiteId.trim() } : {}),
            ...(action.command ? { command: action.command } : {}),
            ...(action.cwd ? { cwd: action.cwd.trim() } : {}),
            ...(action.condition ? { condition: action.condition.trim() } : {}),
            ...(action.continueOnFailure != null ? { continueOnFailure: action.continueOnFailure } : {}),
            ...(action.alwaysRun != null ? { alwaysRun: action.alwaysRun } : {}),
            ...(action.timeoutMs != null ? { timeoutMs: action.timeoutMs } : {}),
            ...(action.retry != null ? { retry: action.retry } : {}),
            ...(action.afterMinutes != null ? { afterMinutes: action.afterMinutes } : {}),
            ...(action.laneDeleteOptions ? { laneDeleteOptions: action.laneDeleteOptions } : {}),
            ...(action.laneNameTemplate ? { laneNameTemplate: action.laneNameTemplate } : {}),
            ...(action.laneDescriptionTemplate ? { laneDescriptionTemplate: action.laneDescriptionTemplate } : {}),
            ...(action.adeAction ? { adeAction: action.adeAction } : {}),
            ...(action.prompt ? { prompt: action.prompt } : {}),
            ...(action.sessionTitle ? { sessionTitle: action.sessionTitle } : {}),
            ...(action.handoffMode ? { handoffMode: action.handoffMode } : {}),
            ...(action.targetModelId ? { targetModelId: action.targetModelId.trim() } : {}),
            ...(action.targetLaneMode ? { targetLaneMode: action.targetLaneMode } : {}),
            ...(action.promptTemplate ? { promptTemplate: action.promptTemplate } : {}),
            ...(action.reasoningEffort ? { reasoningEffort: action.reasoningEffort } : {}),
          })),
        } : {}),
      },
      enabled: entry.enabled ?? true,
      ...(entry.home ? { home: entry.home } : {}),
    };
  });

  const mergedProviders = shared.providers || local.providers
    ? {
      ...(shared.providers ?? {}),
      ...(local.providers ?? {})
    }
    : undefined;

  const mergedGithub = mergeGithubConfig(shared.github, local.github);
  const mergedIssueTrackers = mergeIssueTrackers(shared.issueTrackers, local.issueTrackers);

  const mergedGit = shared.git || local.git
    ? {
        ...(shared.git ?? {}),
        ...(local.git ?? {})
      }
    : undefined;
  const mergedLaneCleanup = mergeLaneCleanup(shared.laneCleanup, local.laneCleanup);

  const mergedAi = mergeAiConfig(shared.ai, local.ai);
  const mergedLinearSync = mergeLinearSync(shared.linearSync, local.linearSync);
  // Machine-local wins: `local.yaml` is the file that says "on this machine".
  const mergedBrowser = shared.browser || local.browser
    ? { ...(shared.browser ?? {}), ...(local.browser ?? {}) }
    : undefined;
  const mergedUi = shared.ui || local.ui
    ? {
        ...(shared.ui ?? {}),
        ...(local.ui ?? {}),
      }
    : undefined;
  const environments = [...(shared.environments ?? []), ...(local.environments ?? [])];

  const aiModeRaw = typeof mergedAi?.mode === "string" ? String(mergedAi.mode).trim().toLowerCase() : "";
  const providerMode: ProviderMode = (() => {
    if (aiModeRaw === "subscription") return "subscription";
    return "guest";
  })();

  const effectiveAi = mergedAi
    ? {
        ...mergedAi,
        mode: providerMode
      }
    : undefined;

  return {
    version: VERSION,
    ...(Object.keys(project).length ? { project } : {}),
    testSuites,
    laneOverlayPolicies,
    automations,
    ...(laneEnvInit ? { laneEnvInit } : {}),
    ...(mergedLaneTemplates.length
      ? {
          laneTemplates: mergedLaneTemplates.map((t): LaneTemplate => ({
            id: t.id.trim(),
            name: t.name?.trim() ?? t.id.trim(),
            ...(t.description ? { description: t.description.trim() } : {}),
            ...(t.envFiles?.length ? { envFiles: t.envFiles } : {}),
            ...(t.docker ? { docker: t.docker } : {}),
            ...(t.dependencies?.length ? { dependencies: t.dependencies } : {}),
            ...(t.mountPoints?.length ? { mountPoints: t.mountPoints } : {}),
            ...(t.copyPaths?.length ? { copyPaths: t.copyPaths } : {}),
            ...(t.setupScript ? { setupScript: t.setupScript } : {}),
            ...(t.portRange ? { portRange: { ...t.portRange } } : {}),
            ...(t.envVars && Object.keys(t.envVars).length ? { envVars: t.envVars } : {})
          }))
        }
      : {}),
    ...(defaultLaneTemplate ? { defaultLaneTemplate } : {}),
    ...(mergedLaneCleanup ? { laneCleanup: mergedLaneCleanup } : {}),
    ...(environments.length ? { environments } : {}),
    providerMode,
    ...(mergedGithub ? { github: mergedGithub } : {}),
    ...(mergedIssueTrackers ? { issueTrackers: mergedIssueTrackers } : {}),
    git: {
      ...(mergedGit?.newLaneBaseSource ? { newLaneBaseSource: mergedGit.newLaneBaseSource } : {}),
    },
    ...(effectiveAi ? { ai: effectiveAi } : {}),
    ...(mergedProviders ? { providers: mergedProviders } : {}),
    ...(mergedLinearSync ? { linearSync: mergedLinearSync } : {}),
    ...(mergedUi ? { ui: mergedUi } : {}),
    ...(mergedBrowser ? { browser: mergedBrowser } : {})
  };
}

function validateLaneEnvInitConfig(
  config: LaneEnvInitConfig | undefined,
  pathPrefix: string,
  projectRoot: string,
  issues: ProjectConfigValidationIssue[]
): void {
  if (!config) return;

  for (const [index, file] of (config.envFiles ?? []).entries()) {
    if (!file.source.trim()) {
      issues.push({ path: `${pathPrefix}.envFiles[${index}].source`, message: "env file source is required" });
    }
    if (!file.dest.trim()) {
      issues.push({ path: `${pathPrefix}.envFiles[${index}].dest`, message: "env file destination is required" });
    }
  }

  if (config.docker) {
    if (!config.docker.composePath?.trim()) {
      issues.push({ path: `${pathPrefix}.docker.composePath`, message: "docker composePath is required" });
    } else {
      const composePath = path.isAbsolute(config.docker.composePath)
        ? config.docker.composePath
        : path.join(projectRoot, config.docker.composePath);
      if (!fs.existsSync(composePath)) {
        issues.push({
          path: `${pathPrefix}.docker.composePath`,
          message: `docker composePath does not exist: ${config.docker.composePath}`
        });
      }
    }
  }

  for (const [index, dep] of (config.dependencies ?? []).entries()) {
    if (dep.command.length === 0) {
      issues.push({ path: `${pathPrefix}.dependencies[${index}].command`, message: "dependency command must not be empty" });
    }
    if (dep.cwd) {
      const absCwd = path.isAbsolute(dep.cwd) ? dep.cwd : path.join(projectRoot, dep.cwd);
      if (!isDirectory(absCwd)) {
        issues.push({ path: `${pathPrefix}.dependencies[${index}].cwd`, message: `dependency cwd does not exist: ${dep.cwd}` });
      }
    }
  }

  for (const [index, mountPoint] of (config.mountPoints ?? []).entries()) {
    if (!mountPoint.source.trim()) {
      issues.push({ path: `${pathPrefix}.mountPoints[${index}].source`, message: "mount point source is required" });
    }
    if (!mountPoint.dest.trim()) {
      issues.push({ path: `${pathPrefix}.mountPoints[${index}].dest`, message: "mount point destination is required" });
    }
  }
}

function validateDuplicateIds(
  values: Array<{ id: string }>,
  sectionPath: string,
  issues: ProjectConfigValidationIssue[],
  fileLabel: "shared" | "local"
) {
  const seen = new Set<string>();
  for (let i = 0; i < values.length; i++) {
    const id = (values[i]?.id ?? "").trim();
    if (!id) continue;
    if (seen.has(id)) {
      issues.push({ path: `${fileLabel}.${sectionPath}[${i}].id`, message: `Duplicate id '${id}'` });
      continue;
    }
    seen.add(id);
  }
}

function isDirectory(absPath: string): boolean {
  try {
    return fs.statSync(absPath).isDirectory();
  } catch {
    return false;
  }
}

function validateEffectiveConfig(
  effective: EffectiveProjectConfig,
  projectRoot: string,
  shared: ProjectConfigFile,
  local: ProjectConfigFile
): ProjectConfigValidationResult {
  const issues: ProjectConfigValidationIssue[] = [];

  validateDuplicateIds(shared.testSuites ?? [], "testSuites", issues, "shared");
  validateDuplicateIds(local.testSuites ?? [], "testSuites", issues, "local");
  validateDuplicateIds(shared.laneOverlayPolicies ?? [], "laneOverlayPolicies", issues, "shared");
  validateDuplicateIds(local.laneOverlayPolicies ?? [], "laneOverlayPolicies", issues, "local");
  validateDuplicateIds(shared.automations ?? [], "automations", issues, "shared");
  validateDuplicateIds(local.automations ?? [], "automations", issues, "local");

  const prPoll = effective.github?.prPollingIntervalSeconds;
  if (prPoll != null) {
    if (!Number.isFinite(prPoll) || prPoll <= 0) {
      issues.push({ path: "effective.github.prPollingIntervalSeconds", message: "prPollingIntervalSeconds must be > 0" });
    } else if (prPoll < 5 || prPoll > 300) {
      issues.push({ path: "effective.github.prPollingIntervalSeconds", message: "prPollingIntervalSeconds must be between 5 and 300" });
    }
  }

  if (effective.laneCleanup) {
    for (const [key, value] of Object.entries(effective.laneCleanup)) {
      // `freeUpSpaceMode` is a word; `coerceLaneCleanupConfig` keeps only the known ones.
      if (value == null || typeof value === "boolean" || typeof value === "string") continue;
      if (!Number.isFinite(value) || value < 0 || !Number.isInteger(value)) {
        issues.push({
          path: `effective.laneCleanup.${key}`,
          message: `${key} must be a non-negative whole number`,
        });
      }
    }
  }

  const iconPath = effective.project?.iconPath?.trim();
  if (iconPath) {
    if (!isPathWithinProjectRoot(projectRoot, iconPath, { allowMissing: false })) {
      issues.push({ path: "effective.project.iconPath", message: "Project icon path must point to an existing file inside the project root" });
    } else if (![".ico", ".jpeg", ".jpg", ".png", ".svg", ".webp"].includes(path.extname(iconPath).toLowerCase())) {
      issues.push({ path: "effective.project.iconPath", message: "Project icon must be an ico, jpg, png, svg, or webp file" });
    }
  }

  if (effective.environments?.length) {
    for (const [idx, mapping] of effective.environments.entries()) {
      const p = `effective.environments[${idx}]`;
      if (!mapping.branch.trim()) issues.push({ path: `${p}.branch`, message: "Environment mapping branch is required" });
      if (!mapping.env.trim()) issues.push({ path: `${p}.env`, message: "Environment mapping env is required" });
      if (mapping.color != null && mapping.color.trim().length) {
        const color = mapping.color.trim();
        if (!/^#[0-9a-fA-F]{6}$/.test(color)) {
          issues.push({ path: `${p}.color`, message: "Environment color must be a hex string like #22c55e" });
        }
      }
    }
  }

  const suiteIds = new Set<string>();
  for (const [idx, suite] of effective.testSuites.entries()) {
    const p = `effective.testSuites[${idx}]`;

    if (!suite.id) {
      issues.push({ path: `${p}.id`, message: "Test suite id is required" });
    } else if (suiteIds.has(suite.id)) {
      issues.push({ path: `${p}.id`, message: `Duplicate test suite id '${suite.id}'` });
    } else {
      suiteIds.add(suite.id);
    }

    if (!suite.name) issues.push({ path: `${p}.name`, message: "Test suite name is required" });
    if (!suite.command.length) issues.push({ path: `${p}.command`, message: "Test suite command must be a non-empty argv array" });
    if (!suite.cwd) issues.push({ path: `${p}.cwd`, message: "Test suite cwd is required" });

    const absCwd = path.isAbsolute(suite.cwd) ? suite.cwd : path.join(projectRoot, suite.cwd);
    if (suite.cwd && !isDirectory(absCwd)) {
      issues.push({ path: `${p}.cwd`, message: `cwd does not exist: ${suite.cwd}` });
    } else if (suite.cwd && !isPathWithinProjectRoot(projectRoot, absCwd)) {
      issues.push({ path: `${p}.cwd`, message: `cwd must stay within the project root: ${suite.cwd}` });
    }

    if (suite.timeoutMs != null && (!Number.isFinite(suite.timeoutMs) || suite.timeoutMs <= 0)) {
      issues.push({ path: `${p}.timeoutMs`, message: "timeoutMs must be > 0 when provided" });
    }
  }

  const overlayIds = new Set<string>();
  for (const [idx, policy] of effective.laneOverlayPolicies.entries()) {
    const p = `effective.laneOverlayPolicies[${idx}]`;
    if (!policy.id) {
      issues.push({ path: `${p}.id`, message: "Lane overlay policy id is required" });
      continue;
    }
    if (overlayIds.has(policy.id)) {
      issues.push({ path: `${p}.id`, message: `Duplicate lane overlay policy id '${policy.id}'` });
    } else {
      overlayIds.add(policy.id);
    }
    if (!policy.name) {
      issues.push({ path: `${p}.name`, message: "Lane overlay policy name is required" });
    }
    const overrideCwd = policy.overrides.cwd;
    if (overrideCwd) {
      const absCwd = path.isAbsolute(overrideCwd) ? overrideCwd : path.join(projectRoot, overrideCwd);
      if (!isDirectory(absCwd)) {
        issues.push({ path: `${p}.overrides.cwd`, message: `cwd override does not exist: ${overrideCwd}` });
      } else if (!isPathWithinProjectRoot(projectRoot, absCwd)) {
        issues.push({ path: `${p}.overrides.cwd`, message: `cwd override must stay within the project root: ${overrideCwd}` });
      }
    }
    for (const suiteId of policy.overrides.testSuiteIds ?? []) {
      if (!suiteIds.has(suiteId)) {
        issues.push({ path: `${p}.overrides.testSuiteIds`, message: `Unknown test suite id '${suiteId}'` });
      }
    }
    const portRange = policy.overrides.portRange;
    if (portRange) {
      if (!Number.isInteger(portRange.start) || portRange.start <= 0) {
        issues.push({ path: `${p}.overrides.portRange.start`, message: "portRange.start must be a positive integer" });
      }
      if (!Number.isInteger(portRange.end) || portRange.end <= 0) {
        issues.push({ path: `${p}.overrides.portRange.end`, message: "portRange.end must be a positive integer" });
      }
      if (Number.isInteger(portRange.start) && Number.isInteger(portRange.end) && portRange.end < portRange.start) {
        issues.push({ path: `${p}.overrides.portRange`, message: "portRange.end must be greater than or equal to portRange.start" });
      }
    }
    validateLaneEnvInitConfig(policy.overrides.envInit, `${p}.overrides.envInit`, projectRoot, issues);
  }

  validateLaneEnvInitConfig(effective.laneEnvInit, "effective.laneEnvInit", projectRoot, issues);

  const templateIds = new Set<string>();
  for (const [idx, template] of (effective.laneTemplates ?? []).entries()) {
    const p = `effective.laneTemplates[${idx}]`;
    if (!template.id) {
      issues.push({ path: `${p}.id`, message: "Lane template id is required" });
      continue;
    }
    if (templateIds.has(template.id)) {
      issues.push({ path: `${p}.id`, message: `Duplicate lane template id '${template.id}'` });
    } else {
      templateIds.add(template.id);
    }
    if (!template.name) {
      issues.push({ path: `${p}.name`, message: "Lane template name is required" });
    }
    const portRange = template.portRange;
    if (portRange) {
      if (!Number.isInteger(portRange.start) || portRange.start <= 0) {
        issues.push({ path: `${p}.portRange.start`, message: "portRange.start must be a positive integer" });
      }
      if (!Number.isInteger(portRange.end) || portRange.end <= 0) {
        issues.push({ path: `${p}.portRange.end`, message: "portRange.end must be a positive integer" });
      }
      if (Number.isInteger(portRange.start) && Number.isInteger(portRange.end) && portRange.end < portRange.start) {
        issues.push({ path: `${p}.portRange`, message: "portRange.end must be greater than or equal to portRange.start" });
      }
    }
    validateLaneEnvInitConfig(
      {
        ...(template.envFiles?.length ? { envFiles: template.envFiles } : {}),
        ...(template.docker ? { docker: template.docker } : {}),
        ...(template.dependencies?.length ? { dependencies: template.dependencies } : {}),
        ...(template.mountPoints?.length ? { mountPoints: template.mountPoints } : {}),
      },
      p,
      projectRoot,
      issues
    );
  }

  if (
    effective.defaultLaneTemplate &&
    effective.defaultLaneTemplate !== NO_DEFAULT_LANE_TEMPLATE &&
    !templateIds.has(effective.defaultLaneTemplate)
  ) {
    issues.push({
      path: "effective.defaultLaneTemplate",
      message: `Unknown default lane template '${effective.defaultLaneTemplate}'`
    });
  }

  const automationIds = new Set<string>();
  for (const [idx, rule] of effective.automations.entries()) {
    const p = `effective.automations[${idx}]`;

    if (!rule.id) {
      issues.push({ path: `${p}.id`, message: "Automation id is required" });
      continue;
    }
    if (automationIds.has(rule.id)) {
      issues.push({ path: `${p}.id`, message: `Duplicate automation id '${rule.id}'` });
    } else {
      automationIds.add(rule.id);
    }

    if (!rule.name) issues.push({ path: `${p}.name`, message: "Automation name is required" });

    // Disabled rules are allowed to be incomplete (e.g. local toggles that refer to missing shared rules).
    if (!rule.enabled) continue;

    if (rule.mode !== "review" && rule.mode !== "fix" && rule.mode !== "monitor") {
      issues.push({ path: `${p}.mode`, message: `Unknown automation mode '${String(rule.mode)}'` });
    }

    if (!rule.triggers.length) {
      issues.push({ path: `${p}.triggers`, message: "Enabled automation must declare at least one trigger." });
    }
    if (rule.triggers.length > 1) {
      issues.push({ path: `${p}.triggers`, message: "Automations now support a single trigger. Keep only the primary trigger." });
    }

    for (let triggerIdx = 0; triggerIdx < rule.triggers.length; triggerIdx += 1) {
      const trigger = rule.triggers[triggerIdx]!;
      const tp = `${p}.triggers[${triggerIdx}]`;
      if (!AUTOMATION_TRIGGER_TYPE_SET.has(trigger.type)) {
        issues.push({ path: `${tp}.type`, message: "Invalid trigger type" });
      }
      if (trigger.type === "schedule") {
        const expr = (trigger.cron ?? "").trim();
        if (!expr) {
          issues.push({ path: `${tp}.cron`, message: "Schedule trigger requires cron" });
        } else if (!loadNodeCron().validate(expr)) {
          issues.push({ path: `${tp}.cron`, message: `Invalid cron expression '${expr}'` });
        }
      }
      if (trigger.type === "github-webhook" && !(trigger.secretRef ?? "").trim()) {
        issues.push({ path: `${tp}.secretRef`, message: "Webhook triggers require secretRef" });
      }
      // A custom webhook is either the URL-based kind (webhook.hookId) or the
      // legacy local-only kind that signs with an x-ade-signature secretRef.
      if (trigger.type === "webhook" && !trigger.webhook?.hookId && !(trigger.secretRef ?? "").trim()) {
        issues.push({ path: `${tp}.webhook`, message: "Webhook triggers need a webhook URL" });
      }
    }

    if (rule.executor.mode !== "automation-bot") {
      issues.push({ path: `${p}.executor.mode`, message: "Automations now run directly. Legacy executor routing is no longer supported." });
    }

    if (!rule.execution) {
      issues.push({ path: `${p}.execution`, message: "Automation execution kind is required." });
    } else if (
      rule.execution.kind !== "agent-session"
      && rule.execution.kind !== "built-in"
    ) {
      issues.push({ path: `${p}.execution.kind`, message: `Unknown execution kind '${String((rule.execution as { kind?: unknown }).kind)}'` });
    } else if (rule.execution.kind === "built-in" && !(rule.execution.builtIn?.actions?.length ?? 0)) {
      issues.push({ path: `${p}.execution.builtIn.actions`, message: "Built-in automations need at least one task." });
    }
    if (
      rule.execution?.laneMode
      && rule.execution.laneMode !== "create"
      && rule.execution.laneMode !== "reuse"
      && rule.execution.laneMode !== "require-on-trigger"
      && rule.execution.laneMode !== "pr-branch"
    ) {
      issues.push({ path: `${p}.execution.laneMode`, message: `Unknown lane mode '${String(rule.execution.laneMode)}'` });
    }
    if (rule.execution?.laneMode === "require-on-trigger" && (rule.execution.targetLaneId ?? "").trim()) {
      issues.push({
        path: `${p}.execution.targetLaneId`,
        message: "targetLaneId is not allowed when lane must be supplied at trigger time.",
      });
    }
    if (rule.execution?.laneMode === "pr-branch") {
      rule.triggers.forEach((trigger, triggerIdx) => {
        if (isPullRequestTriggerType(trigger.type)) return;
        issues.push({
          path: `${p}.triggers[${triggerIdx}].type`,
          message: "Running in the PR's branch needs a pull request trigger.",
        });
      });
      if ((rule.execution.targetLaneId ?? "").trim()) {
        issues.push({
          path: `${p}.execution.targetLaneId`,
          message: "targetLaneId is not allowed when the lane comes from the PR's branch.",
        });
      }
    }
    if ((rule.execution?.laneMode === "require-on-trigger" || rule.execution?.laneMode === "pr-branch") && rule.execution.kind === "built-in") {
      rule.execution.builtIn?.actions.forEach((action, actionIndex) => {
        if (!(action.targetLaneId ?? "").trim()) return;
        issues.push({
          path: `${p}.execution.builtIn.actions[${actionIndex}].targetLaneId`,
          message: rule.execution?.laneMode === "pr-branch"
            ? "Step lane overrides are not allowed when the lane comes from the PR's branch."
            : "Step lane overrides are not allowed when lane must be supplied at trigger time.",
        });
      });
    }

    if (
      rule.execution?.kind &&
      rule.execution.kind !== "built-in" &&
      !(rule.prompt ?? "").trim()
    ) {
      issues.push({ path: `${p}.prompt`, message: `${rule.execution.kind} automations require a prompt.` });
    }

    if (!rule.toolPalette.length) {
      issues.push({ path: `${p}.toolPalette`, message: "At least one tool family is required." });
    }

    if (rule.reviewProfile === "cross-repo-contract" && !rule.contextSources.some((source) => source.type === "linked-repo")) {
      issues.push({ path: `${p}.contextSources`, message: "cross-repo-contract review requires at least one linked-repo context source." });
    }

    if (rule.guardrails.confidenceThreshold != null && (rule.guardrails.confidenceThreshold < 0 || rule.guardrails.confidenceThreshold > 1)) {
      issues.push({ path: `${p}.guardrails.confidenceThreshold`, message: "confidenceThreshold must be between 0 and 1." });
    }

    if (rule.guardrails.maxFindings != null && (!Number.isFinite(rule.guardrails.maxFindings) || rule.guardrails.maxFindings < 1)) {
      issues.push({ path: `${p}.guardrails.maxFindings`, message: "maxFindings must be >= 1 when provided." });
    }

    if (rule.legacy?.actions?.length) {
      for (let actionIdx = 0; actionIdx < rule.legacy.actions.length; actionIdx += 1) {
        const action = rule.legacy.actions[actionIdx]!;
        const ap = `${p}.legacy.actions[${actionIdx}]`;
        const type = action.type as AutomationActionType;
        if (!AUTOMATION_ACTION_TYPE_SET.has(type)) {
          issues.push({ path: `${ap}.type`, message: `Unknown action type '${String((action as any).type)}'` });
          continue;
        }
        if (type === "run-tests") {
          const suiteId = (action.suiteId ?? "").trim();
          if (!suiteId) {
            issues.push({ path: `${ap}.suiteId`, message: "run-tests requires suiteId" });
          } else if (!suiteIds.has(suiteId) && !rule.home) {
            // A rule that follows the account names its home's suites, which
            // may not exist on this computer; its home reports a missing one
            // (`homeGaps`) instead of failing every other computer's config.
            issues.push({ path: `${ap}.suiteId`, message: `Unknown suiteId '${suiteId}'` });
          }
        }
        if (type === "ade-action" && (!(action.adeAction?.domain ?? "").trim() || !(action.adeAction?.action ?? "").trim())) {
          issues.push({ path: `${ap}.adeAction`, message: "ade-action requires domain and action" });
        }
      }
    }
  }

  const linearSync = effective.linearSync;
  if (linearSync) {
    const p = "effective.linearSync";
    if (linearSync.pollingIntervalSec != null) {
      if (!Number.isFinite(linearSync.pollingIntervalSec) || linearSync.pollingIntervalSec <= 0) {
        issues.push({ path: `${p}.pollingIntervalSec`, message: "pollingIntervalSec must be > 0" });
      } else if (linearSync.pollingIntervalSec < 5 || linearSync.pollingIntervalSec > 3600) {
        issues.push({ path: `${p}.pollingIntervalSec`, message: "pollingIntervalSec must be between 5 and 3600" });
      }
    }
    if (linearSync.classification?.confidenceThreshold != null) {
      const threshold = linearSync.classification.confidenceThreshold;
      if (!Number.isFinite(threshold) || threshold < 0 || threshold > 1) {
        issues.push({ path: `${p}.classification.confidenceThreshold`, message: "confidenceThreshold must be between 0 and 1" });
      }
    }
    if (linearSync.projects?.length) {
      const seen = new Set<string>();
      for (let i = 0; i < linearSync.projects.length; i += 1) {
        const project = linearSync.projects[i]!;
        const pp = `${p}.projects[${i}]`;
        const slug = (project.slug ?? "").trim().toLowerCase();
        if (!slug.length) {
          issues.push({ path: `${pp}.slug`, message: "Project slug is required" });
          continue;
        }
        if (seen.has(slug)) {
          issues.push({ path: `${pp}.slug`, message: `Duplicate project slug '${slug}'` });
        } else {
          seen.add(slug);
        }
      }
    }
    if (linearSync.autoDispatch?.rules?.length) {
      for (let i = 0; i < linearSync.autoDispatch.rules.length; i += 1) {
        const rule = linearSync.autoDispatch.rules[i]!;
        const rp = `${p}.autoDispatch.rules[${i}]`;
        if (rule.action !== "auto" && rule.action !== "escalate") {
          issues.push({ path: `${rp}.action`, message: `Unknown action '${String(rule.action)}'` });
        }
      }
    }
    if (linearSync.concurrency?.global != null && linearSync.concurrency.global < 1) {
      issues.push({ path: `${p}.concurrency.global`, message: "global concurrency must be >= 1" });
    }
  }

  return {
    ok: issues.length === 0,
    issues
  };
}

function readLocalTextFromDisk(filePath: string): string {
  try {
    return fs.readFileSync(filePath, "utf8");
  } catch (err: any) {
    if (err?.code === "ENOENT") return "";
    throw err;
  }
}

function changedOnDiskError(): Error {
  // An answer, not a defect: someone edited the file, and Settings re-reads
  // and retries. Marked so the IPC boundary logs it instead of opening an issue.
  return markExpected(
    codedError(
      encodeCodedErrorMessage(
        PROJECT_CONFIG_CHANGED_ON_DISK,
        "local.yaml changed on disk since these settings were read. Reload and try again.",
      ),
      PROJECT_CONFIG_CHANGED_ON_DISK,
    ),
    "user",
  );
}

/**
 * A config that breaks a rule. `onDisk` is the read path: the file itself is
 * invalid (a hand edit, an agent's write, or a file an older ADE accepted),
 * and the message names the field, so the person can fix it. That is an
 * answer about their config, not a defect, so it is marked `user`. A save
 * stays unmarked: a candidate the Settings form built and the rules refuse
 * is a defect in the form. With no issue to name, the validator itself
 * failed, and that stays reported too.
 */
function invalidConfigError(validation: ProjectConfigValidationResult, options: { onDisk?: boolean } = {}): Error {
  const first = validation.issues[0];
  const msg = first ? `${first.path}: ${first.message}` : "Unknown config validation failure";
  const err = new Error(`ADE_CONFIG_INVALID: ${msg}`);
  (err as Error & { code?: string }).code = "ADE_CONFIG_INVALID";
  return first && options.onDisk ? markExpected(err, "user") : err;
}

export function createProjectConfigService({
  projectRoot,
  adeDir,
  projectId,
  db,
  logger,
  storeOfferedApiKey
}: {
  projectRoot: string;
  adeDir: string;
  projectId: string;
  db: AdeDb;
  logger: Logger;
  /**
   * Saves a provider key that a config write offers (a new or changed
   * `ai.apiKeys` entry) in the API key store instead of the file. Throws when
   * it cannot. Without it, such a write is refused.
   */
  storeOfferedApiKey?: (provider: string, key: string) => void;
}) {
  const sharedPath = path.join(adeDir, "ade.yaml");
  const localPath = path.join(adeDir, "local.yaml");

  let lastSeenSharedHash: string | null = null;
  let lastSeenLocalHash: string | null = null;

  /**
   * Two content hashes, and no verdict.
   *
   * There used to be a trust gate here: a committed `.ade/ade.yaml` could
   * introduce commands a teammate never approved, so execution refused until
   * someone confirmed the file. That gate went with the file it guarded — ADE's
   * configuration is now personal, scoped to an account or a machine, and
   * nothing arrives from a repository that could run on your computer.
   *
   * It was also, by the end, a gate nobody could open. The only control that
   * called `confirmTrust` was a banner in the Automations tab that renders only
   * when the rule list contains a shared rule, so a repository with
   * `automations: []` — ADE's own, among others — could reach a state where
   * test runs refused and no UI existed to clear it.
   *
   * The hashes stay because change detection still needs them.
   */
  const buildTrust = ({ sharedHash, localHash }: { sharedHash: string; localHash: string }): ProjectConfigTrust => ({
    sharedHash,
    localHash,
  });

  const syncSnapshots = (effective: EffectiveProjectConfig) => {
    const now = new Date().toISOString();

    db.run("BEGIN IMMEDIATE");
    try {
      db.run("delete from test_suites where project_id = ?", [projectId]);

      for (const suite of effective.testSuites) {
        db.run(
          `
            insert into test_suites(
              id, project_id, key, name, command_json, cwd, env_json, timeout_ms, tags_json, updated_at
            ) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          `,
          [
            createDefId(projectId, `suite:${suite.id}`),
            projectId,
            suite.id,
            suite.name,
            JSON.stringify(suite.command),
            suite.cwd,
            JSON.stringify(suite.env),
            suite.timeoutMs,
            JSON.stringify(suite.tags),
            now
          ]
        );
      }
      db.run("COMMIT");
    } catch (error) {
      try {
        db.run("ROLLBACK");
      } catch {
        // Preserve the original snapshot failure.
      }
      throw error;
    }
  };

  const buildSnapshotFromFiles = (
    shared: ProjectConfigFile,
    local: ProjectConfigFile,
    hashes: { sharedHash: string; localHash: string },
    options: { persistSnapshots: boolean }
  ): ProjectConfigSnapshot => {
    const normalizedShared = normalizeConfigFilePaths(shared, projectRoot);
    const normalizedLocal = normalizeConfigFilePaths(local, projectRoot);
    const effective = resolveEffectiveConfig(normalizedShared, normalizedLocal);
    const validation = validateEffectiveConfig(effective, projectRoot, normalizedShared, normalizedLocal);
    const trust = buildTrust(hashes);

    if (options.persistSnapshots && validation.ok) {
      syncSnapshots(effective);
    }

    return {
      shared: normalizedShared,
      local: normalizedLocal,
      effective,
      validation,
      trust,
      paths: { sharedPath, localPath }
    };
  };

  /**
   * The empty `shared` layer.
   *
   * `.ade/ade.yaml` is no longer configuration input. It was the one channel
   * through which a repository could hand your machine a `command`, a
   * `setupScript` or an agent prompt, and the trust gate that used to guard it
   * is gone; ignoring the file is what makes that removal safe. The `shared`
   * key stays on the snapshot — dozens of callers round-trip it through
   * `save` — but it is always this empty object.
   */
  const emptySharedConfig = (): ProjectConfigFile => ({
    version: VERSION,
    testSuites: [],
    laneOverlayPolicies: [],
    automations: [],
  });

  /**
   * One-time migration off the committed file.
   *
   * If a legacy `.ade/ade.yaml` is still on disk, its non-executable keys move
   * into `local.yaml` (local always wins on conflict — it is the scope the user
   * actually edited), its executable keys are dropped, and the file is removed
   * from the working tree. Deleting the file is what makes this idempotent.
   */
  const carryOverLegacySharedConfig = (): void => {
    if (!fs.existsSync(sharedPath)) return;

    let legacy: ProjectConfigFile;
    let local: ProjectConfigFile;
    try {
      legacy = readConfigFile(sharedPath).config;
      local = readConfigFile(localPath).config;
    } catch (error) {
      // Unreadable or malformed: leave the file alone and carry on with an
      // empty shared layer. A broken legacy file must not break project load.
      logger.warn("projectConfig.carryOver.unreadable", {
        sharedPath,
        error: error instanceof Error ? error.message : String(error),
      });
      return;
    }

    const importedKeys: string[] = [];
    const skippedExecutableKeys: string[] = [];
    const merged: ProjectConfigFile = { ...local, version: VERSION };

    for (const key of CARRY_OVER_EXECUTABLE_KEYS) {
      if (hasConfigKeyValue(legacy, key)) skippedExecutableKeys.push(key);
    }
    for (const key of CARRY_OVER_IMPORTABLE_KEYS) {
      if (!hasConfigKeyValue(legacy, key)) continue;
      if (hasConfigKeyValue(local, key)) continue;
      if (key === "ai") {
        const sanitized = sanitizeCarryOverAiConfig(legacy.ai);
        skippedExecutableKeys.push(...sanitized.skipped);
        if (!sanitized.value) continue;
        (merged as Record<string, unknown>)[key] = sanitized.value;
        importedKeys.push(key);
        continue;
      }
      (merged as Record<string, unknown>)[key] = legacy[key];
      importedKeys.push(key);
    }

    // The legacy providers block is executable configuration consumed by the
    // conflict/runtime services. There is no inert subset to carry over.
    if (hasConfigKeyValue(legacy, "providers") && !hasConfigKeyValue(local, "providers")) {
      const skippedProviders: string[] = [];
      collectSkippedConfigPaths(legacy.providers, "providers", skippedProviders);
      skippedExecutableKeys.push(...skippedProviders);
    }

    if (importedKeys.length > 0) {
      writeFileAtomicSync(localPath, toCanonicalYaml(merged));
    }

    let removed = false;
    let removeError: unknown;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        fs.rmSync(sharedPath, { force: true });
        removed = true;
        break;
      } catch (error) {
        removeError = error;
        const code = error && typeof error === "object" && "code" in error
          ? (error as NodeJS.ErrnoException).code
          : undefined;
        if (code !== "EBUSY" && code !== "EPERM") break;
      }
    }
    if (!removed) {
      logger.warn("projectConfig.carryOver.removeFailed", {
        sharedPath,
        error: removeError instanceof Error ? removeError.message : String(removeError ?? ""),
      });
    }

    logger.info("projectConfig.carryOver", {
      sharedPath,
      localPath,
      importedKeys,
      importedCount: importedKeys.length,
      skippedExecutableKeys,
      skippedCount: skippedExecutableKeys.length,
      removed,
    });
  };

  /**
   * The last config file read from disk, keyed by what the files looked like.
   * `get()` runs per session row when a chat list is summarized; each read
   * re-parsed the YAML and rewrote `test_suites` in a write transaction on the
   * shared project database. An unchanged file now skips the parse and the
   * rewrite. Validation still runs every time: it checks that paths the config
   * names (compose files, cwds) exist, and those change without the file.
   */
  let cachedLocalFile: { key: string; config: ProjectConfigFile; raw: string } | null = null;
  /** The file identity whose valid config was last written to `test_suites`. */
  let persistedKey: string | null = null;

  const fileIdentity = (filePath: string): string => {
    try {
      const stat = fs.statSync(filePath);
      return `${stat.ino}:${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`;
    } catch {
      return "missing";
    }
  };

  // Settings that follow the account (`projectConfigAccountLayer.ts`). Null
  // until the brain attaches its account store, and on hosts without one.
  let accountLayer: ProjectConfigAccountLayer | null = null;

  /**
   * The snapshot's `localHash`: the file, plus the account's values of the
   * settings that follow it. A save from a snapshot read before another
   * computer changed one of them is refused as changed (Settings reads again
   * and re-applies its edit), so it never writes the old value back.
   */
  const localHashOf = (raw: string): string => {
    const account = accountLayer?.fingerprint() ?? null;
    return account === null ? hashContent(raw) : hashContent(`${raw}\n# account settings: ${account}`);
  };

  /**
   * What the account added to the last snapshot: the account's values over
   * the file, the account's rules, the hash and the notices. Building it read
   * the account settings store a few dozen times (each read checks the
   * signed-in account), and about ten timers per project ask for a snapshot
   * each minute (automation pollers, the PR poll, storage cleanup, the settle
   * nudge, the AI status); this was most of the brain's idle config cost.
   * It is kept while the file and every account input are unchanged (the
   * layer's and the rule store's `revision`), so a change on another computer
   * or a write here shows on the next read. Validation and `stampRunsHere`
   * still run on every read. The age limit re-reads what no revision covers:
   * an account value judged alone against the disk (a path that appears),
   * which the layer itself re-judges every 5 s.
   */
  const ACCOUNT_PARTS_MAX_AGE_MS = 30_000;
  type AccountParts = {
    config: ProjectConfigFile;
    notes: typeof automationNotes;
    localHash: string;
    notices: NonNullable<ProjectConfigSnapshot["accountNotices"]>;
  };
  // `file` is the `cachedLocalFile` object it was built from: a re-read is a
  // new object, also when a same-size write kept the file's stat identity.
  let keptAccountParts: (AccountParts & { key: string; file: object; atMs: number }) | null = null;

  /** Null when an input cannot say whether it changed: nothing is kept then. */
  const accountPartsKey = (fileKey: string): string | null => {
    const layer = accountLayer ? accountLayer.revision() : "-";
    const rules = automationRuleSync ? automationRuleSync.revision() : "-";
    if (layer === null || rules === null) return null;
    return `${fileKey}#${layer}#${rules}`;
  };

  const buildAccountParts = (file: { config: ProjectConfigFile; raw: string }): AccountParts => {
    const fileConfig = structuredClone(file.config);
    // The layer compares paths as the file means them (project-relative).
    const layerFile = accountLayer ? normalizeConfigFilePaths(fileConfig, projectRoot) : null;
    const config = withAccountRules(accountLayer && layerFile ? accountLayer.overlay(layerFile) : fileConfig);
    return {
      config,
      notes: automationNotes,
      localHash: localHashOf(file.raw),
      notices: accountLayer && layerFile ? accountLayer.notices(layerFile) : [],
    };
  };

  const readAccountParts = (fileKey: string, file: { config: ProjectConfigFile; raw: string }): AccountParts => {
    if (!accountLayer && !automationRuleSync) return buildAccountParts(file);
    const key = accountPartsKey(fileKey);
    const nowMs = Date.now();
    const kept = keptAccountParts;
    if (key !== null && kept && kept.key === key && kept.file === file && nowMs - kept.atMs < ACCOUNT_PARTS_MAX_AGE_MS) {
      automationNotes = kept.notes;
      // Copies: the snapshot owns what it is built from, and callers may edit it.
      return { config: structuredClone(kept.config), notes: kept.notes, localHash: kept.localHash, notices: structuredClone(kept.notices) };
    }
    const parts = buildAccountParts(file);
    keptAccountParts = key === null
      ? null
      : { ...parts, config: structuredClone(parts.config), notices: structuredClone(parts.notices), key, file, atMs: nowMs };
    return parts;
  };

  const readSnapshotFromDisk = (): ProjectConfigSnapshot => {
    // Keyed by the identity seen before the read: a write racing the read
    // changes the files again, so the next call misses and reads afresh.
    const key = `${fileIdentity(localPath)}|${fileIdentity(sharedPath)}`;
    if (cachedLocalFile?.key !== key) {
      fs.mkdirSync(adeDir, { recursive: true });
      carryOverLegacySharedConfig();
      const localFile = readConfigFile(localPath);
      cachedLocalFile = { key, config: localFile.config, raw: localFile.raw };
    }
    const parts = readAccountParts(key, cachedLocalFile);
    const snapshot = buildSnapshotFromFiles(
      emptySharedConfig(),
      parts.config,
      { sharedHash: hashContent(""), localHash: parts.localHash },
      { persistSnapshots: persistedKey !== key },
    );
    if (snapshot.validation.ok) persistedKey = key;
    stampRunsHere(snapshot);
    if (parts.notices.length > 0) snapshot.accountNotices = parts.notices;
    return snapshot;
  };

  // ── Rules that follow the account ─────────────────────────────────────
  //
  // With a rule store attached (the brain, when it has the account settings
  // store), rules live in the account under the repository, and
  // `.ade/local.yaml` keeps only what cannot follow it (chat rules, a project
  // with no remote, a rule too large, rules saved while signed out). The
  // account side is `automationRuleAccountSync.ts`; this service merges its
  // rules into `snapshot.local.automations` and routes every write through it.

  let automationRuleSync: AutomationRuleAccountSync | null = null;
  let automationNotes = new Map<string, { needsNewerAde?: true; localReason?: AutomationRuleLocalReason }>();

  /**
   * A part of the config judged alone, for values from the account: one bad
   * value from another computer must not make this computer's config invalid.
   */
  const configValidAlone = (partial: ProjectConfigFile): boolean => {
    const local = normalizeConfigFilePaths(
      { version: VERSION, testSuites: [], laneOverlayPolicies: [], ...partial },
      projectRoot,
    );
    const shared = emptySharedConfig();
    const parts = Object.keys(partial);
    return !validateEffectiveConfig(resolveEffectiveConfig(shared, local), projectRoot, shared, local).issues
      .some((issue) => parts.some((part) => issue.path.includes(part)));
  };

  /** A rule's own problems, judged alone: one bad rule from another computer must not break this config. */
  const automationRuleProblems = (rule: ConfigAutomationRule): string[] => {
    const local = normalizeConfigFilePaths(
      { version: VERSION, testSuites: [], laneOverlayPolicies: [], automations: [rule] },
      projectRoot,
    );
    const shared = emptySharedConfig();
    const validation = validateEffectiveConfig(resolveEffectiveConfig(shared, local), projectRoot, shared, local);
    return validation.issues
      .filter((issue) => issue.path.includes("automations"))
      // Judged alone there are no suites; whether this computer has the
      // rule's suite is a machine-local gap, not a problem with the rule.
      .filter((issue) => !issue.message.startsWith("Unknown suiteId"))
      .map((issue) => `${issue.path}: ${issue.message}`);
  };

  /** The file's rules plus the account's. */
  const withAccountRules = (local: ProjectConfigFile): ProjectConfigFile => {
    if (!automationRuleSync) return local;
    const merged = automationRuleSync.merge(local.automations ?? []);
    automationNotes = merged.notes;
    return { ...local, automations: merged.rules };
  };

  /** Mark which rules this computer runs, and why a rule stays here. */
  const stampRunsHere = (snapshot: ProjectConfigSnapshot): void => {
    automationRuleSync?.stamp(snapshot.effective.automations, automationNotes);
  };

  /** The file's own config, without the account's rules. */
  const readLocalFileConfig = (): ProjectConfigFile => normalizeConfigFilePaths(readConfigFile(localPath).config, projectRoot);

  /**
   * `.ade/local.yaml` never gets a new provider key (account project plan,
   * slice Y1). A write keeps an `ai.apiKeys` entry only when the file already
   * holds that exact value: a key still waiting to move to the key store
   * (`localYamlApiKeys.ts`). A new or changed key goes to the key store
   * through `storeOfferedApiKey`, before anything is written; without that
   * hook the write is refused, so the caller still has the key. The dead
   * `providers` block keeps only the entries the file already has.
   */
  const withoutNewPlaintextKeys = (local: ProjectConfigFile): ProjectConfigFile => {
    const offeredKeys = local.ai?.apiKeys ?? {};
    if (Object.keys(offeredKeys).length === 0 && !local.providers) return local;
    const onDisk = readLocalFileConfig();
    const diskKeys = onDisk.ai?.apiKeys ?? {};
    const keptKeys: Record<string, string> = {};
    const offered: Array<[string, string]> = [];
    for (const [provider, value] of Object.entries(offeredKeys)) {
      if (diskKeys[provider] === value) keptKeys[provider] = value;
      else offered.push([provider, value]);
    }
    if (offered.length > 0) {
      if (!storeOfferedApiKey) {
        throw new Error(`Provider API keys are not saved in local.yaml any more. Add the key in ${BRAND.NAME} Settings.`);
      }
      for (const [provider, value] of offered) storeOfferedApiKey(provider, value);
      logger.info("projectConfig.api_key_saved_to_store", { providers: offered.map(([provider]) => provider) });
    }
    let ai = local.ai;
    if (ai?.apiKeys) {
      const { apiKeys: _offered, ...rest } = ai;
      ai = Object.keys(keptKeys).length > 0 ? { ...rest, apiKeys: keptKeys } : rest;
    }
    let providers = local.providers;
    if (providers) {
      const diskProviders = onDisk.providers ?? {};
      const kept: Record<string, unknown> = {};
      const refused: string[] = [];
      for (const [name, entry] of Object.entries(providers)) {
        if (isDeepStrictEqual(diskProviders[name], entry)) kept[name] = entry;
        else refused.push(name);
      }
      if (refused.length > 0) logger.warn("projectConfig.providers_write_refused", { providers: refused });
      providers = Object.keys(kept).length > 0 ? kept : undefined;
    }
    return { ...local, ...(ai ? { ai } : {}), providers };
  };

  const writeLocalFile = (local: ProjectConfigFile): void => {
    const safeLocal = withoutNewPlaintextKeys(local);
    initializeOrRepairAdeProject(projectRoot, { logger });
    fs.mkdirSync(path.dirname(localPath), { recursive: true });
    writeFileAtomicSync(localPath, toCanonicalYaml(safeLocal));
    cachedLocalFile = null;
  };

  const validateCandidate = (shared: ProjectConfigFile, local: ProjectConfigFile): ProjectConfigValidationResult => {
    const sharedHash = hashContent(toCanonicalYaml(shared));
    const localHash = hashContent(toCanonicalYaml(local));
    const snapshot = buildSnapshotFromFiles(shared, local, { sharedHash, localHash }, { persistSnapshots: false });
    return snapshot.validation;
  };

  const saveCandidate = (candidate: ProjectConfigCandidate, options: { divert?: boolean; chosen?: readonly string[] } = {}): ProjectConfigSnapshot => {
    // `candidate.shared` is accepted and ignored. Callers round-trip the
    // snapshot's (always empty) shared layer; nothing is ever written back to
    // `.ade/ade.yaml`, which this service no longer reads.
    const shared = emptySharedConfig();
    const candidateLocal = normalizeConfigFilePaths(coerceConfigFile(candidate.local), projectRoot);
    const validation = validateCandidate(shared, candidateLocal);
    if (!validation.ok) {
      throw invalidConfigError(validation);
    }
    // Before anything is written anywhere (the key store, the account's
    // rules): a save refused here must change nothing.
    // Read the file itself, not the cached parse: the cache is keyed on stat
    // identity, which a same-size edit inside the clock's resolution keeps.
    const baseLocalHash = typeof candidate.baseLocalHash === "string" ? candidate.baseLocalHash : null;
    if (baseLocalHash && localHashOf(readLocalTextFromDisk(localPath)) !== baseLocalHash) {
      cachedLocalFile = null;
      logger.info("projectConfig.save.changedOnDisk", { localPath });
      throw changedOnDiskError();
    }

    // Keys first: a refused or failed key store fails the save before any
    // setting reaches the account (none of these keys is an account row).
    const keyed = withoutNewPlaintextKeys(candidateLocal);
    // A changed setting that follows the account goes there; the file keeps
    // the account's values for older ADE processes on this computer.
    const routing = accountLayer ? accountLayer.routeSave(keyed, readLocalFileConfig(), { fromFile: options.divert === false, chosen: options.chosen }) : { local: keyed, refused: [], commit: () => {} };
    if (routing.refused.length > 0) {
      // Writing only the file would look saved, but the account's value
      // wins on the next read. Fail the save so the person can try again.
      throw new Error(`${BRAND.NAME} couldn't save ${routing.refused.join(", ")} to your ${BRAND.NAME} account, so nothing was saved. Try again.`);
    }
    const routed = routing.local;
    // Account rules never land in the file; a new one is filed in the account.
    const local = options.divert === false || !automationRuleSync
      ? routed
      : { ...routed, automations: automationRuleSync.divert(routed.automations ?? []) };

    const localYaml = toCanonicalYaml(local);

    initializeOrRepairAdeProject(projectRoot, { logger });
    fs.mkdirSync(path.dirname(localPath), { recursive: true });
    writeFileAtomicSync(localPath, localYaml);
    cachedLocalFile = null;
    routing.commit();

    logger.info("projectConfig.save", {
      localPath,
      localHash: hashContent(localYaml),
    });

    const snapshot = readSnapshotFromDisk();
    lastSeenSharedHash = snapshot.trust.sharedHash;
    lastSeenLocalHash = snapshot.trust.localHash;
    return snapshot;
  };

  /** Write the account's values into the file for older ADE processes; never throws. */
  const mirrorAccountSettings = (): void => {
    try {
      const mirrored = accountLayer?.mirror(readLocalFileConfig());
      if (!mirrored) return;
      // The marks follow the file: a failed write keeps the old ones.
      if (mirrored.file) writeLocalFile(mirrored.file);
      mirrored.commit();
    } catch (error) {
      logger.warn("projectConfig.account_mirror_failed", { error: error instanceof Error ? error.name : "unknown" });
    }
  };

  return {
    /**
     * Attach the account settings store (the brain does). Until then, and on
     * hosts without one, every setting lives in `.ade/local.yaml` as before.
     */
    setAccountSettingsStore(args: {
      backend: () => ProjectConfigAccountBackend | null;
      accountUserId: () => string | null;
      readOriginUrl: () => string | null;
      computer?: () => string | null;
      noProject?: boolean;
      statePath: string;
    } | null): void {
      accountLayer = args
        ? createProjectConfigAccountLayer({ ...args, rules: { coerceFile: coerceConfigFile, validAlone: configValidAlone }, logger })
        : null;
      keptAccountParts = null;
    },

    /**
     * Move the settings that follow the account out of `.ade/local.yaml`
     * (write-if-absent), then mirror the account's values into the file. Call
     * after the account store has synced.
     */
    moveSettingsToAccount(): { moved: string[]; joined: string[]; conflicts: string[] } {
      const empty = { moved: [], joined: [], conflicts: [] };
      if (!accountLayer) return empty;
      try {
        const result = accountLayer.move(readLocalFileConfig());
        mirrorAccountSettings();
        return result;
      } catch (error) {
        logger.warn("projectConfig.account_move_failed", { error: error instanceof Error ? error.name : "unknown" });
        return empty;
      }
    },

    /**
     * The person's answer to a moved setting's notice: `use_local` puts this
     * computer's old value in the account, `keep` keeps the account's.
     */
    resolveAccountSettingNotice(args: { key: string; choice: "use_local" | "keep" }): ProjectConfigSnapshot {
      const choice = args?.choice === "use_local" ? "use_local" : "keep";
      const outcome = accountLayer && typeof args?.key === "string" ? accountLayer.resolve(args.key, choice, readLocalFileConfig()) : "missing";
      if (outcome === "refused") {
        // The notice stays; the person can try again.
        throw new Error(`${BRAND.NAME} couldn't save this computer's value to your ${BRAND.NAME} account. Try again.`);
      }
      if (outcome === "resolved") mirrorAccountSettings();
      return readSnapshotFromDisk();
    },

    /**
     * Attach the account's rule store (the brain does, when it has the
     * account settings store). Until then, and on hosts without one, rules
     * live in `.ade/local.yaml` as before.
     */
    setAutomationRuleStore(store: AutomationRuleAccountStore | null): void {
      automationRuleSync = store
        ? createAutomationRuleAccountSync({
          store,
          coerceRule: coerceAutomationRule,
          coerceHome: coerceAutomationRuleHome,
          ruleProblems: automationRuleProblems,
          readFileRules: () => readLocalFileConfig().automations ?? [],
          writeFileRules: (rules) => writeLocalFile({ ...readLocalFileConfig(), automations: rules }),
          logger,
        })
        : null;
      automationNotes = new Map();
      cachedLocalFile = null;
      keptAccountParts = null;
    },

    /** Changes when the account's rules for this repository do; null without a store or remote. */
    accountAutomationRulesFingerprint(): string | null {
      return automationRuleSync?.fingerprint() ?? null;
    },

    /**
     * What ADE Cloud's copy of this repository's rules must follow; see
     * `AutomationRuleAccountSync.cloudHomes`. Null (logged on a failure) when
     * the account can't be read: never an empty list, which would read as
     * "every cloud rule is gone".
     */
    cloudHomedAutomationRules(): CloudHomesView | null {
      try {
        return automationRuleSync?.cloudHomes() ?? null;
      } catch (error) {
        logger.warn("projectConfig.cloud_homed_rules_failed", { error: error instanceof Error ? error.message : String(error) });
        return null;
      }
    },

    /** Move rules from `.ade/local.yaml` into the account; see `AutomationRuleAccountSync.migrate`. */
    migrateAutomationRulesToAccount(): { moved: number; renamed: string[] } {
      try {
        return automationRuleSync?.migrate() ?? { moved: 0, renamed: [] };
      } catch (error) {
        logger.warn("projectConfig.automations_move_to_account_failed", {
          error: error instanceof Error ? error.message : String(error),
        });
        return { moved: 0, renamed: [] };
      }
    },

    /** Claim rules homed here and settle raced writes; see `AutomationRuleAccountSync.reconcile`. */
    reconcileAutomationRules(options: { confirmed: boolean }): { claimed: number; readded: string[] } {
      try {
        return automationRuleSync?.reconcile(options) ?? { claimed: 0, readded: [] };
      } catch (error) {
        logger.warn("projectConfig.automations_reconcile_failed", {
          error: error instanceof Error ? error.message : String(error),
        });
        return { claimed: 0, readded: [] };
      }
    },

    /**
     * Create or replace one rule. A rule that can follow the account is filed
     * there (with the requested home, else the saved rule's, else this
     * computer); otherwise it is saved in `.ade/local.yaml`, and a rule saved
     * there while signed out moves on sign-in.
     */
    saveAutomationRule(
      rule: ConfigAutomationRule,
      options: { home?: AutomationRuleHome | "this-computer" | "ade-cloud" | null } = {},
    ): ProjectConfigSnapshot {
      const id = rule.id.trim();
      if (!id) throw new Error("Automation id is required");
      const snapshot = readSnapshotFromDisk();
      const { home: _ignored, ...ruleWithoutHome } = rule;
      const next: ConfigAutomationRule = { ...ruleWithoutHome, id };
      // Judged against the whole merged config, as a file save would be, and
      // with its current home, so a synced rule is judged as one.
      const currentHome = (snapshot.local.automations ?? []).find((entry) => entry.id === id)?.home;
      const judged: ConfigAutomationRule = currentHome ? { ...next, home: currentHome } : next;
      const candidate = { ...snapshot.local, automations: [...(snapshot.local.automations ?? []).filter((entry) => entry.id !== id), judged] };
      const validation = validateCandidate(emptySharedConfig(), normalizeConfigFilePaths(coerceConfigFile(candidate), projectRoot));
      if (!validation.ok) throw invalidConfigError(validation);
      const outcome = automationRuleSync?.save(next, options) ?? { handled: false as const };
      if (outcome.handled) {
        logger.info("projectConfig.account_rule_saved", { automationId: id });
        return readSnapshotFromDisk();
      }
      const file = readLocalFileConfig();
      const keepHome = "keepHome" in outcome ? outcome.keepHome : undefined;
      const stored: ConfigAutomationRule = keepHome ? { ...next, home: keepHome } : next;
      const rules = [...(file.automations ?? [])];
      const index = rules.findIndex((entry) => entry.id === id);
      if (index >= 0) rules[index] = stored;
      else rules.push(stored);
      if (keepHome) logger.warn("projectConfig.account_rule_kept_locally", { automationId: id });
      return saveCandidate({ shared: snapshot.shared, local: { ...file, automations: rules } }, { divert: false });
    },

    /** Record runs counted for a synced rule with a run limit; see `AutomationRuleAccountSync.recordRunCount`. */
    recordAutomationRunCount(ruleId: string, count: number): void {
      try {
        automationRuleSync?.recordRunCount(ruleId, count);
      } catch (error) {
        logger.warn("projectConfig.automation_run_count_failed", {
          automationId: ruleId,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    },

    /**
     * Delete one rule, on every computer when it follows the account. Throws
     * when the account refuses the delete (signed out): the rule would
     * otherwise come back on the next read.
     */
    deleteAutomationRule(ruleId: string): { deleted: boolean } {
      const id = ruleId.trim();
      const file = readLocalFileConfig();
      const inFile = (file.automations ?? []).some((entry) => entry.id === id);
      const inAccount = automationRuleSync?.remove(id) === true;
      if (!inFile && !inAccount) return { deleted: false };
      if (inFile) {
        saveCandidate(
          { shared: emptySharedConfig(), local: { ...file, automations: (file.automations ?? []).filter((entry) => entry.id !== id) } },
          { divert: false },
        );
      }
      return { deleted: true };
    },

    get(): ProjectConfigSnapshot {
      const snapshot = readSnapshotFromDisk();
      lastSeenSharedHash = snapshot.trust.sharedHash;
      lastSeenLocalHash = snapshot.trust.localHash;
      return snapshot;
    },

    validate(candidate: ProjectConfigCandidate): ProjectConfigValidationResult {
      const shared = normalizeConfigFilePaths(coerceConfigFile(candidate.shared), projectRoot);
      const local = normalizeConfigFilePaths(coerceConfigFile(candidate.local), projectRoot);
      return validateCandidate(shared, local);
    },

    save(candidate: ProjectConfigCandidate): ProjectConfigSnapshot {
      return saveCandidate(candidate);
    },

    /** Save a change to the one setting a person named (`path`), also when this project already had that value. */
    saveChosen(candidate: ProjectConfigCandidate, path: readonly string[]): ProjectConfigSnapshot {
      return saveCandidate(candidate, { chosen: path });
    },

    /** Which projects and computers a save of the setting at `path` changes now. */
    settingReach(path: readonly string[]): ProjectSettingReach {
      return accountLayer?.reach(path) ?? "project-here";
    },

    /**
     * Merge a partial AI config into `.ade/local.yaml`. The shared layer is no
     * longer written (see `saveCandidate`), so a merge into it would drop the
     * change without an error.
     */
    updateAiConfig(partial: Partial<AiConfig>): ProjectConfigSnapshot {
      const snapshot = readSnapshotFromDisk();
      return saveCandidate({
        shared: snapshot.shared,
        local: { ...snapshot.local, ai: mergeAiConfig(snapshot.local.ai ?? {}, partial) ?? {} },
      });
    },

    setPrTranscriptGists(args: { enabled?: boolean }): ProjectConfigSnapshot {
      const snapshot = readSnapshotFromDisk();
      return saveCandidate({
        shared: snapshot.shared,
        local: {
          ...snapshot.local,
          github: {
            ...(snapshot.local.github ?? {}),
            prTranscriptGists: { enabled: args.enabled === true },
          },
        },
      });
    },

    diffAgainstDisk(): ProjectConfigDiff {
      const snapshot = readSnapshotFromDisk();
      const sharedChanged = lastSeenSharedHash != null ? snapshot.trust.sharedHash !== lastSeenSharedHash : false;
      const localChanged = lastSeenLocalHash != null ? snapshot.trust.localHash !== lastSeenLocalHash : false;
      return {
        sharedChanged,
        localChanged,
        sharedHash: snapshot.trust.sharedHash,
        localHash: snapshot.trust.localHash,
      };
    },

    getEffective(): EffectiveProjectConfig {
      const snapshot = readSnapshotFromDisk();
      lastSeenSharedHash = snapshot.trust.sharedHash;
      lastSeenLocalHash = snapshot.trust.localHash;
      if (!snapshot.validation.ok) {
        throw invalidConfigError(snapshot.validation, { onDisk: true });
      }
      return snapshot.effective;
    },

  };
}
