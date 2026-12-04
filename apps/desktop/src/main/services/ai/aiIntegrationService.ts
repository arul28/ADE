import { unknownModelHint } from "../../../shared/launchModelRule";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import type { Logger } from "../logging/logger";
import { initializeModelManifestService } from "./modelManifestService";
import type { AdeDb } from "../state/kvDb";
import type { createProjectConfigService } from "../config/projectConfigService";
import type { AgentModelDescriptor, AgentProvider, ExecutorOpts } from "./agentExecutor";
import type {
  AiApiKeyVerificationResult,
  AiClaudeAvailability,
  AiFreeModelsStatus,
  AiHarnessPresetSummary,
  AiProviderAccountSummary,
  AiCustomProviderConfig,
  AiLocalProviderConfigs,
  AiProviderConnectionStatus,
  AiProviderConnections,
  AiRuntimeConnections,
  AiRuntimeConnectionStatus,
  AiPiInstallationStatus,
  CursorCloudAgentSummary,
  CursorCloudCreateRunRequest,
  CursorCloudCreateRunResult,
  CursorCloudListAgentsResult,
  CursorCloudListRunsResult,
  CursorCloudModelParameter,
  CursorCloudRepository,
  CursorCloudRunSummary,
  CursorAgentUsage,
  CursorAgentUsageRequest,
  OpenCodeProviderSummary,
} from "../../../shared/types";
import {
  replaceDynamicCopilotModelDescriptors,
  decodeOpenCodeRegistryId,
  replaceDynamicPiModelDescriptors,
  getModelById,
  getAvailableModels,
  getLocalProviderDefaultEndpoint,
  isLocalProviderFamily,
  listAcpModelDescriptorsForProvider,
  hasLiveAcpModelCatalog,
  type AcpModelProviderGroup,
  listModelDescriptorsForProvider,
  mergeDynamicAcpModelDescriptors,
  createDynamicAcpModelDescriptor,
  LOCAL_PROVIDER_LABELS,
  replaceDynamicOpenCodeModelDescriptors,
  resolveCliProviderForModel,
  resolveModelAlias,
  resolveProviderGroupForModel,
  type LocalProviderFamily,
  type ModelDescriptor,
} from "../../../shared/modelRegistry";
import { backgroundUtilityModelAllowed, backgroundUtilityReasoningEffort } from "../../../shared/backgroundUtilityModel";
import { ADE_FREE_MODELS_UNWATCHED_MESSAGE } from "../freeModels/adeFreeModelsLaunch";
import { disabledProviderSet, isProviderDisabled } from "../../../shared/providerEnablement";
import { isProviderOffHere, setProviderOffHere } from "./providerOffHere";
import { presetSourceLabel } from "../../../shared/harnessPresets";
import { applyPersistedAcpModelCatalogs, warmAcpModelCatalog } from "../chat/acpHost/acpModelDiscovery";
import { readHarnessPresetsOrEmpty } from "../chat/harnessPresetSettings";
import {
  getMachineProviderInstanceStore,
  providerInstanceEnvPatch,
} from "../../../../../ade-cli/src/services/providerInstances/providerInstanceStore";
import type { ProviderInstanceProvider } from "../../../shared/types/providerInstances";
import { resolveMachineAdeDir } from "../../../../../ade-cli/src/services/projects/machineLayout";
import { CURSOR_CLOUD_ARTIFACT_MAX_BYTES } from "../../../shared/cursorCloudArtifactLimits";
import { providerLoginGeneration } from "./providerLoginChanged";
import { createProviderSignInCheck } from "./providerSignInCheck";
import { loadQwenUserSettings } from "./qwenUserSettings";
import {
  detectAllAuth,
  getCachedCliAuthStatuses,
  readCopilotRecordedLogins,
  resetLocalProviderDetectionCache,
  verifyProviderApiKey,
  type DetectedAuth,
  type CliAuthStatus,
} from "./authDetector";
import {
  clearOpenCodeInventoryCache,
  loadPersistedOpenCodeInventory,
  peekOpenCodeInventoryCache,
  probeOpenCodeProviderInventory,
} from "../opencode/openCodeInventory";
import type { DiscoveredLocalModelEntry } from "../opencode/openCodeConfig";
import {
  clearOpenCodeBinaryCache,
  resolveOpenCodeBinary,
  type OpenCodeBinarySource,
} from "../opencode/openCodeBinaryManager";
import {
  initialize as initModelsDevService,
  getLastFetchedAt as getModelsDevLastFetchedAt,
} from "./modelsDevService";
import { getErrorMessage, isRecord, toOptionalString } from "../shared/utils";
import { withDeadline } from "../shared/withTimeout";
import { classifyProviderAccountRefusal } from "../../../shared/providerAccountRefusal";
import { parseStructuredOutput } from "./utils";
import {
  deleteApiKey as deleteStoredApiKey,
  getAllApiKeys,
  getApiKey as getStoredApiKey,
  getApiKeyStoreStatus,
  listStoredProviders,
  storeApiKey as storeStoredApiKey,
} from "./apiKeyStore";
import { inspectLocalProvider } from "./localModelDiscovery";
import {
  discoverCursorSdkModelDescriptors,
  clearCursorCliModelsCache,
  markCursorModelCachesStale,
  probeCursorSdkModelDiscovery,
} from "../chat/cursorModelsDiscovery";
import { verifyExplicitCursorModelSelection } from "../chat/cursorModelSelection";
import { discoverDroidCliModelDescriptors, markDroidModelCachesStale } from "../chat/droidModelsDiscovery";
import { resolveDroidExecutable } from "./droidExecutable";
import { buildProviderConnections, type CopilotSdkAuthProbe } from "./providerConnectionStatus";
import {
  piModelDescriptorsFromInventory,
  probePiProfileInventory,
  readPiProfileInventory,
  resolvePiInstallation,
  withPiSignInRefusals,
  type PiInstallation,
  type PiProfileInventory,
} from "./piInstallation";
import {
  getProviderRuntimeHealth,
  getProviderRuntimeHealthVersion,
  resetProviderRuntimeHealth,
} from "./providerRuntimeHealth";
import { resetClaudeRuntimeProbeCache } from "./claudeRuntimeProbe";
import {
  buildClaudeAvailabilityFromConnection,
  connectionListable,
  resolveBundledClaudeBinary,
  withReportedClaudeVersion,
} from "./claudeAvailability";
import { ensureClaudeAccountSkillsSynced } from "./claudeAccountSkillSync";
import { runProviderTask } from "./providerTaskRunner";
import { resolveClaudeCodeExecutable } from "./claudeCodeExecutable";
import { loadCursorSdk } from "./cursorSdkLoader";
import {
  CursorCloudApiError,
  getCursorApiCloudAgent,
  isCursorCloudAgentId,
  listCursorApiCloudAgents,
  listCursorApiRepositories,
} from "./cursorCloudApi";
import { resolveCopilotSdkRuntime } from "./acpExecutables";
import { ACP_PROVIDER_IDS } from "../../../shared/acpProviderMetadata";
import { copilotConfigHome } from "../shared/providerConfigHomes";
import { acquireCopilotSdkConnection, releaseCopilotSdkConnection } from "../chat/copilotSdkPool";
import { COPILOT_MODELS_TTL_MS, copilotLoginKey, invalidateCopilotModelCatalogCache, isCopilotModelCatalogCacheFresh, isNewerCopilotModelCatalogCache, readCopilotModelCatalogCache, refreshCopilotModelCatalog, type CopilotModelCatalogCache } from "../chat/copilotModelsDiscovery";
import { resolveAdeCacheFile } from "../shared/adeCacheFile";
import { buildFreeModelsStatus } from "./freeModelsStatus";
import { writeTextAtomic } from "../shared/utils";
import {
  cursorUsageCostUsd,
  mapCursorAgentUsageToTokenEntry,
  selectCursorAgentTurnUsage,
} from "../usage/cursorUsageMapping";
import { recordCursorBilledUsage } from "../usage/cursorBilledUsageStore";
import { pinnedToolInstallGeneration, retryPinnedToolDownload } from "../../../../../ade-cli/src/services/tools/onDemand";
import {
  installAgentToolSignInFetch,
  requestAgentToolSignInFetch,
  requestSavedKeyAgentTool,
} from "../tools/agentToolSignInFetch";
import { AdeExpectedError, markExpected } from "../../../shared/expectedError";
import { isSecureStorageCheckPending } from "../shared/secureStorage";
import {
  openCursorCloudCredentialStore,
  readCursorCloudLaneSecretNames,
  resolveCursorCloudCreateCloudExtras,
} from "../chat/cursorCloudCreateOptions";

export type AiTaskType =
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

export type AiFeatureKey =
  | "narratives"
  | "conflict_proposals"
  | "terminal_summaries"
  | "initial_context";

export type AiProviderMode = "guest" | "subscription";

// Declared in shared/types/config.ts so the agent-facing `AiSettingsStatus`
// (what `ade actions run ai getStatus` returns) and this main-process status
// cannot drift apart.
export type { AiHarnessPresetSummary, AiProviderAccountSummary };

export type AiIntegrationStatus = {
  mode: AiProviderMode;
  availableProviders: {
    claude: AiClaudeAvailability;
    codex: boolean;
    cursor: boolean;
    droid: boolean;
    // Optional, mirroring `AiSettingsStatus`: a host on an older build has no
    // arm for these and its payload must still deserialise.
    muse?: boolean;
    qwen?: boolean;
    kimi?: boolean;
    grok?: boolean;
    copilot?: boolean;
    devin?: boolean;
    antigravity?: boolean;
  };
  models: {
    claude: AgentModelDescriptor[];
    codex: AgentModelDescriptor[];
    cursor: AgentModelDescriptor[];
    droid: AgentModelDescriptor[];
    muse?: AgentModelDescriptor[];
    qwen?: AgentModelDescriptor[];
    kimi?: AgentModelDescriptor[];
    grok?: AgentModelDescriptor[];
    copilot?: AgentModelDescriptor[];
    devin?: AgentModelDescriptor[];
    antigravity?: AgentModelDescriptor[];
  };
  detectedAuth?: Array<{
    type: "cli-subscription" | "api-key" | "oauth" | "openrouter" | "local";
    cli?: "claude" | "codex" | "cursor" | "droid" | "muse" | "qwen" | "kimi" | "grok" | "copilot" | "devin" | "antigravity";
    provider?: string;
    source?: "config" | "env" | "store" | "file";
    endpointSource?: "auto" | "config";
    path?: string;
    endpoint?: string;
    preferredModelId?: string | null;
    authenticated?: boolean;
    verified?: boolean;
    login?: string;
  }>;
  /**
   * Saved harness presets and provider accounts on THIS machine, so an agent
   * reading `ai.getStatus` can name a brain it is allowed to launch on without
   * a second round trip. Never carries a key or a config path — just the ids
   * and labels a `--preset` / `--instance` flag takes.
   */
  harnessPresets?: AiHarnessPresetSummary[];
  providerAccounts?: AiProviderAccountSummary[];
  providerConnections?: AiProviderConnections;
  runtimeConnections?: AiRuntimeConnections;
  availableModelIds?: string[];
  /** True when ADE's pinned OpenCode is on this machine (the binary ADE spawns its OpenCode server from). */
  opencodeBinaryInstalled?: boolean;
  /** Where that binary came from ("tools-cache", "bundled" for a source checkout's copy, or "missing"). */
  opencodeBinarySource?: OpenCodeBinarySource;
  /** Last inventory probe error, if any (empty models when set after a failed probe). */
  opencodeInventoryError?: string | null;
  /** All providers reported by OpenCode's provider.list() — used to dynamically populate the settings UI and model picker. */
  opencodeProviders?: OpenCodeProviderSummary[];
  /** True when opencodeProviders came from the persisted disk cache rather than a live/warm probe. */
  opencodeProvidersStale?: boolean;
  /** Free models on this machine (`freeModelsStatus.ts`). */
  freeModels?: AiFreeModelsStatus;
  /** Epoch ms of the last successful models.dev fetch (or cache mtime on fallback); null if never fetched. */
  modelsDevLastFetchedAt?: number | null;
  /** Effective ai.customProviders — surfaced so the settings UI can do authoritative full-list writes. */
  customProviders?: AiCustomProviderConfig[];
  /** Effective ai.customModelSlugs — surfaced so the settings UI can do authoritative full-list writes. */
  customModelSlugs?: string[];
  piInstallation?: AiPiInstallationStatus;
  apiKeyStore?: {
    secureStorageAvailable: boolean;
    macosKeychainAvailable?: boolean;
    macosKeychainService?: string | null;
    macosKeychainError?: string | null;
    legacyPlaintextDetected: boolean;
    decryptionFailed: boolean;
    secureStorageChecking?: boolean;
    encryptedStorePath?: string | null;
    legacyPlaintextPath?: string | null;
  };
};

/**
 * The provider account a task on behalf of one chat must run as: that chat's
 * env patch for its own provider (an empty patch is the base account). It only
 * applies when the task's model runs on that provider; every other task runs
 * as the provider's default account.
 */
export type ProviderTaskAccount = {
  provider: ProviderInstanceProvider;
  env: Record<string, string>;
};

export type ExecuteAiTaskArgs = {
  feature: AiFeatureKey;
  taskType: AiTaskType;
  prompt: string;
  cwd: string;
  provider?: AgentProvider;
  jsonSchema?: unknown;
  systemPrompt?: string;
  timeoutMs?: number;
  model?: string;
  reasoningEffort?: string;
  imagePaths?: string[];
  permissionMode?: ExecutorOpts["permissions"]["mode"];
  oneShot?: boolean;
  /** See `ProviderTaskRunnerArgs.backgroundUtility`. */
  backgroundUtility?: boolean;
  /** See `ProviderTaskAccount`. */
  providerAccount?: ProviderTaskAccount;
  sessionId?: string;
  projectId?: string;
  runId?: string;
  stepId?: string;
  attemptId?: string;
};

export type ExecuteAiTaskResult = {
  text: string;
  structuredOutput: unknown;
  provider: AgentProvider;
  model: string | null;
  sessionId: string | null;
  inputTokens: number | null;
  outputTokens: number | null;
  durationMs: number;
  imagesSent?: boolean;
};

function readCursorSdkAgentName(agent: object): string {
  if (!("name" in agent)) return "";
  const name: unknown = (agent as { name: unknown }).name;
  return typeof name === "string" ? name.trim() : "";
}

const DEFAULT_AI_FEATURE_FLAGS: Record<AiFeatureKey, boolean> = {
  narratives: true,
  conflict_proposals: true,
  terminal_summaries: true,
  initial_context: true,
};

const SESSION_INTELLIGENCE_TASK_TYPES: ReadonlySet<AiTaskType> = new Set([
  "session_title",
  "session_summary",
  "handoff_summary",
  "continuity_summary",
]);

/** These one-shots must receive a caller-chosen model. They never read feature pickers. */
const EXPLICIT_MODEL_ONLY_TASK_TYPES: ReadonlySet<AiTaskType> = new Set([
  ...SESSION_INTELLIGENCE_TASK_TYPES,
  "context_compaction",
]);

export function readConfiguredFeatureModel(aiConfig: unknown, feature: AiFeatureKey): string | null {
  if (!isRecord(aiConfig)) return null;
  const overrides = isRecord(aiConfig.featureModelOverrides) ? aiConfig.featureModelOverrides : {};
  const raw = overrides[feature];
  const modelId = typeof raw === "string" ? raw.trim() : "";
  return modelId.length ? modelId : null;
}

export function missingFeatureModelMessage(feature: AiFeatureKey): string {
  switch (feature) {
    case "terminal_summaries":
      return "Choose a Summaries model in Settings.";
    case "conflict_proposals":
      return "Choose a Conflict Proposals model in Settings.";
    case "narratives":
      return "Choose a Narratives model in Settings.";
    case "initial_context":
      return "Choose an Initial Context model in Settings.";
    default: {
      const _exhaustive: never = feature;
      return _exhaustive;
    }
  }
}

const CODEX_FALLBACK_MODELS: AgentModelDescriptor[] = listModelDescriptorsForProvider("codex")
  .map((descriptor) => ({ id: descriptor.id, label: descriptor.displayName }));

function toStringOrNull(value: unknown): string | null {
  const text = typeof value === "string" ? value.trim() : "";
  return text.length ? text : null;
}

function toNumberOrNull(value: unknown): number | null {
  const num = Number(value);
  return Number.isFinite(num) ? num : null;
}

function toTextPreview(value: string, maxChars = 800): string {
  const normalized = String(value ?? "").replace(/\s+/g, " ").trim();
  if (!normalized) return "";
  if (normalized.length <= maxChars) return normalized;
  return `${normalized.slice(0, maxChars)}…`;
}

function toJsonPreview(value: unknown, maxChars = 800): string | null {
  if (value == null) return null;
  try {
    return toTextPreview(JSON.stringify(value), maxChars);
  } catch {
    return toTextPreview(String(value), maxChars);
  }
}

function startOfDayIso(now = new Date()): string {
  const utc = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 0, 0, 0, 0);
  return new Date(utc).toISOString();
}

function extractAiConfig(snapshot: ReturnType<ReturnType<typeof createProjectConfigService>["get"]>): Record<string, unknown> {
  return isRecord(snapshot.effective.ai) ? snapshot.effective.ai : {};
}

function extractConfiguredApiKeys(snapshot: ReturnType<ReturnType<typeof createProjectConfigService>["get"]>): Record<string, string> {
  const aiConfig = extractAiConfig(snapshot);
  const apiKeysRaw = isRecord(aiConfig.apiKeys) ? aiConfig.apiKeys : {};
  const out: Record<string, string> = {};

  for (const [provider, rawValue] of Object.entries(apiKeysRaw)) {
    const key = typeof rawValue === "string" ? rawValue.trim() : "";
    if (!key) continue;
    out[provider.trim().toLowerCase()] = key;
  }

  return out;
}

function extractConfiguredLocalProviders(
  snapshot: ReturnType<ReturnType<typeof createProjectConfigService>["get"]>,
): AiLocalProviderConfigs {
  const aiConfig = extractAiConfig(snapshot);
  const localProvidersRaw = isRecord(aiConfig.localProviders) ? aiConfig.localProviders : {};
  const out: AiLocalProviderConfigs = {};

  for (const provider of ["ollama", "lmstudio"] as const) {
    const raw = isRecord(localProvidersRaw[provider]) ? localProvidersRaw[provider] : null;
    if (!raw) continue;
    const entry: NonNullable<AiLocalProviderConfigs[typeof provider]> = {};
    if (typeof raw.enabled === "boolean") entry.enabled = raw.enabled;
    if (typeof raw.autoDetect === "boolean") entry.autoDetect = raw.autoDetect;
    if (typeof raw.endpoint === "string" && raw.endpoint.trim().length > 0) {
      entry.endpoint = raw.endpoint.trim();
    }
    if (raw.preferredModelId === null) {
      entry.preferredModelId = null;
    } else if (typeof raw.preferredModelId === "string" && raw.preferredModelId.trim().length > 0) {
      entry.preferredModelId = raw.preferredModelId.trim();
    }
    if (Object.keys(entry).length) out[provider] = entry;
  }

  return out;
}

function detectClaudeAuthModeFromEntries(auth: DetectedAuth[]): AiClaudeAvailability["auth"]["mode"] {
  if (auth.some((entry) => entry.type === "api-key" && entry.provider === "anthropic")) return "api_key";
  if (auth.some((entry) => entry.type === "cli-subscription" && entry.cli === "claude")) return "oauth";
  return "none";
}

function buildClaudeAvailabilityFromCliStatus(status: CliAuthStatus | null): AiClaudeAvailability {
  const bundledBinary = resolveBundledClaudeBinary();
  const installed = Boolean(status?.installed);
  const ready = Boolean(status?.installed && (status.authenticated || !status.verified));
  const binary = bundledBinary.present
    ? bundledBinary
    : {
        present: installed,
        source: installed ? "path" as const : "missing" as const,
        path: status?.path ?? null,
      };
  return {
    binary: withReportedClaudeVersion(binary),
    auth: {
      ready: binary.present && ready,
      mode: binary.present && ready ? "oauth" : "none",
      detail: binary.present && ready ? null : installed ? "No active Claude login was detected." : "Claude authentication was not detected.",
    },
  };
}

function toCliAvailability(auth: DetectedAuth[]): {
  claude: AiClaudeAvailability;
  codex: boolean;
  cursor: boolean;
  droid: boolean;
} {
  const bundledBinary = resolveBundledClaudeBinary();
  const cliAuth = auth.find((entry) => entry.type === "cli-subscription" && entry.cli === "claude") as
    | Extract<DetectedAuth, { type: "cli-subscription" }>
    | undefined;
  const claudeBinary = bundledBinary.present
    ? bundledBinary
    : {
        present: Boolean(cliAuth),
        source: cliAuth ? "path" as const : "missing" as const,
        path: cliAuth?.path ?? null,
      };
  const claudeAuthReady = auth.some((entry) =>
    (entry.type === "cli-subscription" && entry.cli === "claude")
    || (entry.type === "api-key" && entry.provider === "anthropic")
  );
  return {
    claude: {
      binary: claudeBinary,
      auth: {
        ready: claudeBinary.present && claudeAuthReady,
        mode: claudeBinary.present && claudeAuthReady ? detectClaudeAuthModeFromEntries(auth) : "none",
        detail: claudeBinary.present && claudeAuthReady ? null : "Claude authentication was not detected.",
      },
    },
    codex: auth.some((entry) => entry.type === "cli-subscription" && entry.cli === "codex"),
    cursor: auth.some((entry) => entry.type === "api-key" && entry.provider === "cursor"),
    droid: auth.some((entry) => entry.type === "cli-subscription" && entry.cli === "droid"),
  };
}

function getCursorApiKeyFromAuth(auth: DetectedAuth[]): string | null {
  const entry = auth.find(
    (candidate): candidate is Extract<DetectedAuth, { type: "api-key" }> =>
      candidate.type === "api-key" && candidate.provider === "cursor",
  );
  return entry?.key?.trim() || null;
}

function readString(value: unknown): string | null {
  const text = typeof value === "string" ? value.trim() : "";
  return text.length ? text : null;
}

function readNumber(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string") {
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

function normalizeCursorCloudAgent(raw: unknown): CursorCloudAgentSummary {
  const record = isRecord(raw) ? raw : {};
  const target = isRecord(record.target) ? record.target : {};
  const agentId = readString(record.agentId) ?? readString(record.id) ?? "";
  const repos = Array.isArray(record.repos)
    ? record.repos.flatMap((entry) => {
        if (typeof entry === "string") return [entry.trim()];
        if (isRecord(entry)) return [readString(entry.url) ?? ""];
        return [];
      }).filter(Boolean)
    : [];
  const rawStatus = readString(record.status)?.toLowerCase();
  // The public Cursor API uses ACTIVE/IDLE/ARCHIVED while older SDK releases
  // expose ADE's running/finished/error names. Keep one shared shape for every
  // client, and let the latest run refine the coarse list status.
  const status = rawStatus === "active"
    ? "running"
    : rawStatus === "idle"
      ? "finished"
      : rawStatus === "archived"
        ? "finished"
        : rawStatus;
  const archived = typeof record.archived === "boolean"
    ? record.archived
    : rawStatus === "archived";
  return {
    agentId,
    name: readString(record.name) ?? (agentId ? `Cursor agent ${agentId.slice(0, 8)}` : "Cursor cloud agent"),
    summary: readString(record.summary) ?? readString(record.name) ?? "",
    ...(status === "running" || status === "finished" || status === "error" ? { status } : {}),
    ...(archived ? { archived: true } : { archived: false }),
    lastModified: readNumber(record.lastModified) ?? readNumber(record.updatedAt),
    createdAt: readNumber(record.createdAt),
    repos,
    webUrl: readString(record.webUrl)
      ?? readString(record.url)
      ?? readString(target.url)
      ?? (agentId ? `https://cursor.com/agents?id=${encodeURIComponent(agentId)}` : null),
  };
}

function readCursorCloudModelParams(value: unknown): CursorCloudModelParameter[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const params = value.flatMap((entry) => {
    if (!isRecord(entry)) return [];
    const id = readString(entry.id);
    const parameterValue = readString(entry.value);
    return id && parameterValue ? [{ id, value: parameterValue }] : [];
  });
  return params.length ? params : undefined;
}

function normalizeCursorCloudRun(raw: unknown, fallbackAgentId?: string | null, fallbackModelParams?: CursorCloudModelParameter[]): CursorCloudRunSummary {
  const record = isRecord(raw) ? raw : {};
  const model = isRecord(record.model) ? record.model : {};
  const modelParams = readCursorCloudModelParams(model.params) ?? fallbackModelParams;
  return {
    runId: readString(record.id) ?? readString(record.runId) ?? "",
    agentId: readString(record.agentId) ?? fallbackAgentId ?? "",
    status: readString(record.status) ?? "unknown",
    modelId: readString(model.id) ?? readString(record.modelId),
    ...(modelParams?.length ? { modelParams } : {}),
    durationMs: readNumber(record.durationMs),
    result: record.result,
    git: record.git,
  };
}

function hasUsableDetectedAuth(auth: DetectedAuth[]): boolean {
  return auth.some((entry) => {
    if (entry.type === "cli-subscription") {
      return entry.authenticated || !entry.verified;
    }
    return true;
  });
}

function redactDetectedAuth(
  auth: DetectedAuth[],
  cliStatuses: CliAuthStatus[],
  runtimeReadyAcpProviders?: ReadonlySet<string>,
): NonNullable<AiIntegrationStatus["detectedAuth"]> {
  const redacted = auth.map((entry) => {
    if (entry.type === "cli-subscription") {
      return {
        type: entry.type,
        cli: entry.cli,
        path: entry.path,
        authenticated: entry.authenticated,
        verified: entry.verified,
        ...(entry.cli === "copilot" && entry.login ? { login: entry.login } : {}),
      };
    }
    if (entry.type === "api-key") {
      return {
        type: entry.type,
        provider: entry.provider,
        source: entry.source,
      };
    }
    if (entry.type === "openrouter") {
      return {
        type: entry.type,
        provider: "openrouter",
        source: entry.source,
      };
    }
    return {
      type: entry.type,
      provider: entry.provider,
      endpoint: entry.endpoint,
      endpointSource: entry.endpointSource,
      preferredModelId: entry.preferredModelId ?? null,
    };
  });

  for (const cliStatus of cliStatuses) {
    if (!cliStatus.installed) continue;
    const runtimeReady = runtimeReadyAcpProviders?.has(cliStatus.cli) === true;
    const existingIndex = redacted.findIndex(
      (entry) => entry.type === "cli-subscription" && entry.cli === cliStatus.cli,
    );
    // Copilot's recorded login name stays with its row.
    const login = existingIndex >= 0 ? (redacted[existingIndex] as { login?: string }).login : undefined;
    const normalizedEntry = {
      type: "cli-subscription" as const,
      cli: cliStatus.cli,
      path: cliStatus.path ?? cliStatus.cli,
      authenticated: runtimeReady || cliStatus.authenticated,
      verified: runtimeReady || cliStatus.verified,
      ...(login ? { login } : {}),
    };
    if (existingIndex >= 0) {
      redacted[existingIndex] = normalizedEntry;
    } else {
      redacted.push(normalizedEntry);
    }
  }

  return redacted;
}

function redactPiDetectedAuth(
  piInstallation: AiPiInstallationStatus | null | undefined,
): NonNullable<AiIntegrationStatus["detectedAuth"]> {
  if (!piInstallation?.providers?.length) return [];
  return piInstallation.providers.flatMap((provider) => {
    if (!provider.configured || !provider.authType) return [];
    const source = provider.authSource === "environment"
      ? "env" as const
      : provider.authSource === "stored"
        ? "file" as const
        : provider.authSource === "models_json_key" || provider.authSource === "models_json_command"
          ? "config" as const
          : undefined;
    const path = provider.authSource === "stored"
      ? piInstallation.authPath
      : provider.authSource === "models_json_key" || provider.authSource === "models_json_command"
        ? piInstallation.modelsPath
        : undefined;
    return [{
      type: provider.authType === "oauth"
        ? "oauth" as const
        : provider.authType === "local"
          ? "local" as const
          : "api-key" as const,
      provider: provider.id,
      ...(source ? { source } : {}),
      ...(path ? { path } : {}),
      authenticated: true,
      verified: true,
    }];
  });
}

function apiProviderLabel(provider: string): string {
  const labels: Record<string, string> = {
    anthropic: "Anthropic",
    openai: "OpenAI",
    google: "Google AI",
    mistral: "Mistral",
    deepseek: "DeepSeek",
    xai: "xAI",
    groq: "Groq",
    together: "Together AI",
    openrouter: "OpenRouter",
    ollama: "Ollama",
    lmstudio: "LM Studio",
  };
  return labels[provider] ?? provider;
}

function toCliRuntimeConnection(status: NonNullable<NonNullable<AiProviderConnections>[keyof AiProviderConnections]>): AiRuntimeConnectionStatus {
  const source = status.sources.find((entry) => entry.detected && entry.kind === "local-credentials")?.source;
  return {
    provider: status.provider,
    label: apiProviderLabel(status.provider),
    kind: "cli",
    configured: status.authAvailable || status.runtimeDetected,
    authAvailable: status.authAvailable,
    runtimeDetected: status.runtimeDetected,
    runtimeAvailable: status.runtimeAvailable,
    health: status.runtimeAvailable ? "ready" : status.runtimeDetected ? "reachable" : "not_configured",
    ...(source ? { source: source === "cursor-env" || source === "factory-env" ? "env" : "store" as const } : {}),
    path: status.path,
    blocker: status.blocker,
    lastCheckedAt: status.lastCheckedAt,
  };
}

function normalizeConfiguredLocalProvider(
  configs: AiLocalProviderConfigs,
  provider: LocalProviderFamily,
): {
  enabled: boolean;
  endpoint?: string;
  autoDetect: boolean;
  preferredModelId?: string | null;
} {
  const entry = configs[provider];
  return {
    enabled: entry?.enabled ?? true,
    ...(typeof entry?.endpoint === "string" && entry.endpoint.trim().length
      ? { endpoint: entry.endpoint.trim() }
      : {}),
    autoDetect: entry?.autoDetect ?? true,
    preferredModelId: entry?.preferredModelId ?? null,
  };
}

function createLocalRuntimeConnectionFromInspection(args: {
  provider: LocalProviderFamily;
  endpoint: string;
  source: "config" | "auto";
  inspection: Awaited<ReturnType<typeof inspectLocalProvider>>;
  checkedAt: string;
}): AiRuntimeConnectionStatus {
  const label = LOCAL_PROVIDER_LABELS[args.provider];
  const loadedModelIds = args.inspection.loadedModels
    .filter((model) => model.loaded !== false)
    .map((model) => `${args.provider}/${model.modelId}`);
  let blocker: string | null = null;
  if (args.inspection.health === "reachable_no_models") {
    blocker = `${label} is reachable, but no models are currently loaded.`;
  } else if (args.inspection.health === "unreachable") {
    blocker = `${label} did not respond at ${args.endpoint}.`;
  }
  return {
    provider: args.provider,
    label,
    kind: "local",
    configured: true,
    authAvailable: args.inspection.health === "ready",
    runtimeDetected: args.inspection.reachable,
    runtimeAvailable: args.inspection.health === "ready",
    health: args.inspection.health,
    source: args.source,
    endpoint: args.endpoint,
    blocker,
    ...(loadedModelIds.length ? { loadedModelIds } : {}),
    lastCheckedAt: args.checkedAt,
  };
}

async function buildLocalRuntimeConnection(args: {
  provider: LocalProviderFamily;
  configuredLocalProviders: AiLocalProviderConfigs;
  auth: DetectedAuth[];
  checkedAt: string;
}): Promise<AiRuntimeConnectionStatus> {
  const providerConfig = normalizeConfiguredLocalProvider(args.configuredLocalProviders, args.provider);
  const label = LOCAL_PROVIDER_LABELS[args.provider];
  if (!providerConfig.enabled) {
    return {
      provider: args.provider,
      label,
      kind: "local",
      configured: false,
      authAvailable: false,
      runtimeDetected: false,
      runtimeAvailable: false,
      health: "not_configured",
      blocker: `${label} is disabled in project AI settings.`,
      lastCheckedAt: args.checkedAt,
    };
  }

  const detected = args.auth.find(
    (entry): entry is Extract<DetectedAuth, { type: "local" }> =>
      entry.type === "local" && entry.provider === args.provider,
  );
  if (detected) {
    const inspection = await inspectLocalProvider(args.provider, detected.endpoint);
    return createLocalRuntimeConnectionFromInspection({
      provider: args.provider,
      endpoint: detected.endpoint,
      source: detected.endpointSource === "config" ? "config" : "auto",
      inspection,
      checkedAt: args.checkedAt,
    });
  }

  const configuredEndpoint = providerConfig.endpoint;
  if (configuredEndpoint) {
    const manualInspection = await inspectLocalProvider(args.provider, configuredEndpoint);
    if (manualInspection.reachable || !providerConfig.autoDetect) {
      const status = createLocalRuntimeConnectionFromInspection({
        provider: args.provider,
        endpoint: configuredEndpoint,
        source: "config",
        inspection: manualInspection,
        checkedAt: args.checkedAt,
      });
      if (!manualInspection.reachable && !providerConfig.autoDetect) {
        status.health = "unreachable";
      }
      return status;
    }
  }

  if (providerConfig.autoDetect) {
    const autoEndpoint = getLocalProviderDefaultEndpoint(args.provider);
    if (!configuredEndpoint || autoEndpoint.replace(/\/+$/, "") !== configuredEndpoint.replace(/\/+$/, "")) {
      const autoInspection = await inspectLocalProvider(args.provider, autoEndpoint);
      if (autoInspection.reachable) {
        return createLocalRuntimeConnectionFromInspection({
          provider: args.provider,
          endpoint: autoEndpoint,
          source: "auto",
          inspection: autoInspection,
          checkedAt: args.checkedAt,
        });
      }
    }

    const fallbackEndpoint = configuredEndpoint ?? autoEndpoint;
    const fallbackSource = configuredEndpoint ? "config" : "auto";
    const blocker = configuredEndpoint
      ? `${label} is configured for ${configuredEndpoint}, but the runtime did not respond.`
      : `${label} did not respond at ${autoEndpoint}.`;

    return {
      provider: args.provider,
      label,
      kind: "local",
      configured: true,
      authAvailable: false,
      runtimeDetected: false,
      runtimeAvailable: false,
      health: "unreachable",
      source: fallbackSource,
      endpoint: fallbackEndpoint,
      blocker,
      lastCheckedAt: args.checkedAt,
    };
  }

  return {
    provider: args.provider,
    label,
    kind: "local",
    configured: false,
    authAvailable: false,
    runtimeDetected: false,
    runtimeAvailable: false,
    health: "not_configured",
    blocker: `No ${label} runtime with loaded models was detected.`,
    lastCheckedAt: args.checkedAt,
  };
}

async function buildRuntimeConnections(args: {
  configuredLocalProviders: AiLocalProviderConfigs;
  auth: DetectedAuth[];
  providerConnections: AiProviderConnections;
}): Promise<AiRuntimeConnections> {
  const checkedAt = new Date().toISOString();
  const runtimeConnections: AiRuntimeConnections = {
    claude: toCliRuntimeConnection(args.providerConnections.claude),
    codex: toCliRuntimeConnection(args.providerConnections.codex),
    cursor: toCliRuntimeConnection(args.providerConnections.cursor),
    ...(args.providerConnections.pi ? { pi: toCliRuntimeConnection(args.providerConnections.pi) } : {}),
  };

  for (const authEntry of args.auth) {
    if (authEntry.type === "api-key") {
      runtimeConnections[authEntry.provider] = {
        provider: authEntry.provider,
        label: apiProviderLabel(authEntry.provider),
        kind: "api-key",
        configured: true,
        authAvailable: true,
        runtimeDetected: true,
        runtimeAvailable: true,
        health: "ready",
        source: authEntry.source,
        blocker: null,
        lastCheckedAt: checkedAt,
      };
      continue;
    }
    if (authEntry.type === "openrouter") {
      runtimeConnections.openrouter = {
        provider: "openrouter",
        label: "OpenRouter",
        kind: "openrouter",
        configured: true,
        authAvailable: true,
        runtimeDetected: true,
        runtimeAvailable: true,
        health: "ready",
        source: authEntry.source,
        blocker: null,
        lastCheckedAt: checkedAt,
      };
    }
  }

  for (const provider of ["ollama", "lmstudio"] as const) {
    runtimeConnections[provider] = await buildLocalRuntimeConnection({
      provider,
      configuredLocalProviders: args.configuredLocalProviders,
      auth: args.auth,
      checkedAt,
    });
  }

  return runtimeConnections;
}

const LOCAL_FAMILIES = new Set<string>(["ollama", "lmstudio"]);

function extractDiscoveredLocalModels(connections: AiRuntimeConnections): DiscoveredLocalModelEntry[] {
  const entries: DiscoveredLocalModelEntry[] = [];
  for (const [provider, conn] of Object.entries(connections)) {
    if (!LOCAL_FAMILIES.has(provider) || !conn.loadedModelIds?.length) continue;
    for (const fullId of conn.loadedModelIds) {
      const slash = fullId.indexOf("/");
      const modelId = slash > 0 ? fullId.slice(slash + 1) : fullId;
      entries.push({ provider: provider as LocalProviderFamily, modelId });
    }
  }
  return entries;
}

const AI_STATUS_SLOW_PHASE_MS = 120;
let copilotModelsCache: CopilotModelCatalogCache | null = readCopilotModelCatalogCache();
let copilotModelsRequest: Promise<ModelDescriptor[]> | null = null;
/** When the last model refresh failed. A signed-out or outdated Copilot would otherwise start a runtime on every status poll. */
let copilotModelsFailedAt = 0;
const COPILOT_MODELS_FAILURE_BACKOFF_MS = 15 * 60_000;
/** The Copilot login generation the model list was read under; a sign-in since then makes it old. */
let copilotModelsLoginGeneration = 0;
/** Copilot's own login at the last model read (`copilotLoginKey`); undefined before the first. */
let copilotModelsLogin: string | null | undefined;
/** Monotonic sequence for async `copilotLoginKey` reads so a stale read cannot overwrite a newer login. */
let copilotLoginReadSeq = 0;

type AiStatusPhaseTiming = {
  name: string;
  durationMs: number;
};

function agentModelsFromAvailable(
  available: Array<Pick<ModelDescriptorForStatus, "family" | "id" | "displayName" | "isCliWrapped">>,
  family: string,
): AgentModelDescriptor[] {
  return available
    .filter((descriptor) => descriptor.family === family)
    .map((descriptor) => ({
      id: descriptor.id,
      label: descriptor.displayName,
      description: `${descriptor.family}${descriptor.isCliWrapped ? " (CLI)" : " (API/local)"}`,
    }));
}

type ModelDescriptorForStatus = ReturnType<typeof getAvailableModels>[number];

/**
 * Model family behind each ACP provider's settings page.
 *
 * Curated rows come from the registry and live-discovered rows are folded into
 * it by the ACP host, so one family lookup answers both — the settings page
 * does not need to know which of the two a row came from.
 */
export const PROVIDER_STATUS_FAMILIES = {
  qwen: "qwen",
  kimi: "moonshot",
  grok: "xai",
  copilot: "github-copilot",
  devin: "devin",
  antigravity: "antigravity",
} as const;

function buildStatusModelLists(
  available: ModelDescriptorForStatus[],
  availability: AiIntegrationStatus["availableProviders"],
  /** An ACP provider not ready only after a runtime failure keeps its last list here too. */
  keepsLastAcpList: (provider: AcpModelProviderGroup) => boolean = () => false,
): AiIntegrationStatus["models"] {
  return {
    claude: availability.claude.auth.ready ? agentModelsFromAvailable(available, "anthropic") : [],
    codex: availability.codex ? agentModelsFromAvailable(available, "openai") : [],
    cursor: availability.cursor ? agentModelsFromAvailable(available, "cursor") : [],
    droid: availability.droid ? agentModelsFromAvailable(available, "factory") : [],
    // Usable Muse models once Muse is ready (binary + sign-in). Signed out,
    // the settings page shows the registry's curated list with a sign-in note.
    muse: availability.muse ? agentModelsFromAvailable(available, "muse") : [],
    // Provider-owned model catalogs are shown when the CLI is present, including
    // before sign-in, so an empty page does not misstate an auth problem.
    qwen: availability.qwen || keepsLastAcpList("qwen") ? agentModelsFromAvailable(available, PROVIDER_STATUS_FAMILIES.qwen) : [],
    kimi: availability.kimi || keepsLastAcpList("kimi") ? agentModelsFromAvailable(available, PROVIDER_STATUS_FAMILIES.kimi) : [],
    grok: availability.grok || keepsLastAcpList("grok") ? agentModelsFromAvailable(available, PROVIDER_STATUS_FAMILIES.grok) : [],
    copilot: availability.copilot ? agentModelsFromAvailable(available, PROVIDER_STATUS_FAMILIES.copilot) : [],
    devin: availability.devin || keepsLastAcpList("devin") ? agentModelsFromAvailable(available, PROVIDER_STATUS_FAMILIES.devin) : [],
    antigravity: availability.antigravity || keepsLastAcpList("antigravity")
      ? agentModelsFromAvailable(available, PROVIDER_STATUS_FAMILIES.antigravity)
      : [],
  };
}

export function createAiIntegrationService(args: {
  db: AdeDb;
  logger: Logger;
  projectConfigService: ReturnType<typeof createProjectConfigService>;
  projectRoot: string;
  enableDynamicModelMetadata?: boolean;
  /** Model directory updates (model-manifest.json). Omitted: bundled copy only. */
  modelManifest?: { adeVersion: string | null; fetchRemote: boolean };
}) {
  const { db, logger, projectConfigService, projectRoot } = args;
  // A sign-in after launch downloads its provider's tool (once per process).
  installAgentToolSignInFetch();

  // Non-blocking: fetch models.dev data and enrich pricing + registry. The
  // enrichment step lives inside modelsDevService.initialize() so the periodic
  // 6h refresh and explicit refreshNow() re-apply it too. Headless CLI readiness
  // commands disable this so default doctor/auth runs remain local-only and do
  // not touch provider/model networks.
  if (args.enableDynamicModelMetadata !== false) initModelsDevService().catch((err) => {
    logger.warn("ai.modelsdev.init_failed", { error: err instanceof Error ? err.message : String(err) });
  });

  if (args.modelManifest) {
    initializeModelManifestService({
      adeVersion: args.modelManifest.adeVersion,
      fetchRemote: args.modelManifest.fetchRemote,
      logger,
    });
  }

  const detectAuth = async (options?: { force?: boolean; shallowCliAuth?: boolean }): Promise<DetectedAuth[]> => {
    const snapshot = projectConfigService.get();
    return await detectAllAuth(extractConfiguredApiKeys(snapshot), {
      force: options?.force,
      localProviders: extractConfiguredLocalProviders(snapshot),
      skipCliAuthProbe: options?.shallowCliAuth === true,
    });
  };

  const deriveMode = (args: {
    snapshot: ReturnType<ReturnType<typeof createProjectConfigService>["get"]>;
    auth?: DetectedAuth[];
    providerConnections?: AiProviderConnections;
  }): AiProviderMode => {
    if (args.snapshot.effective.providerMode === "subscription") {
      return "subscription";
    }
    if (
      args.providerConnections
      && (args.providerConnections.claude.authAvailable
        || args.providerConnections.codex.authAvailable
        || args.providerConnections.cursor.authAvailable
        || args.providerConnections.droid.authAvailable
        || Boolean(args.providerConnections.pi?.authAvailable)
        || Boolean(args.providerConnections.muse?.authAvailable))
    ) {
      return "subscription";
    }
    if (args.auth && hasUsableDetectedAuth(args.auth)) {
      return "subscription";
    }
    if (Object.keys(extractConfiguredApiKeys(args.snapshot)).length > 0) {
      return "subscription";
    }
    const cachedCli = getCachedCliAuthStatuses();
    if (cachedCli.some((entry) => entry.installed && (entry.authenticated || !entry.verified))) {
      return "subscription";
    }
    return "guest";
  };

  const getAvailabilitySync = () => {
    const statuses = getCachedCliAuthStatuses();
    const claude = statuses.find((entry) => entry.cli === "claude");
    const codex = statuses.find((entry) => entry.cli === "codex");
    const droid = statuses.find((entry) => entry.cli === "droid");
    let cursorStoredAuth = false;
    try {
      cursorStoredAuth = Boolean(getAllApiKeys().cursor?.trim());
    } catch {
      // API key store may not be initialized yet
    }
    return {
      claude: buildClaudeAvailabilityFromCliStatus(claude ?? null),
      codex: Boolean(codex?.installed && (codex.authenticated || !codex.verified)),
      cursor: Boolean(process.env.CURSOR_API_KEY?.trim() || cursorStoredAuth),
      droid: Boolean(droid?.installed && (droid.authenticated || !droid.verified)),
    };
  };

  let lastCopilotProbeFailure: string | null = null;
  /**
   * Asks the Copilot SDK who is signed in. With `limitMs`, the worker this
   * starts is released at the limit even if the runtime never answers, so it
   * does not outlive the check (the release disposes it, and the dispose
   * kills it after its grace).
   */
  const getCopilotSdkAuthStatus = async (auth: DetectedAuth[], options?: { limitMs?: number }): Promise<CopilotSdkAuthProbe> => {
    const runtime = resolveCopilotSdkRuntime({ auth, env: process.env });
    // Nothing to start: no pinned download, bundled copy or `copilot` CLI.
    if (runtime.source === "fallback-command") return { runtime, auth: null };
    const baseEnv = { ...process.env };
    const limitMs = options?.limitMs;
    const deadline = limitMs != null ? Date.now() + limitMs : null;
    try {
      const connection = await acquireCopilotSdkConnection({
        cliPath: runtime.path,
        baseDirectory: copilotConfigHome({ env: baseEnv }),
        baseEnv,
        logger,
        ...(limitMs != null ? { initLimitMs: limitMs } : {}),
      });
      try {
        const request = connection.pooled.request<unknown>("auth");
        let limitTimer: ReturnType<typeof setTimeout> | null = null;
        const value = deadline == null
          ? await request
          : await Promise.race([
            request,
            new Promise<never>((_, reject) => {
              limitTimer = setTimeout(
                () => reject(new Error(`Copilot did not answer in ${Math.round((limitMs ?? 0) / 1000)} seconds.`)),
                Math.max(1, deadline - Date.now()),
              );
            }),
          ]).finally(() => {
            if (limitTimer) clearTimeout(limitTimer);
          });
        if (!value || typeof value !== "object") return { runtime, auth: null };
        const row = value as Record<string, unknown>;
        lastCopilotProbeFailure = null;
        const login = toOptionalString(row.login);
        const authType = toOptionalString(row.authType);
        const statusMessage = toOptionalString(row.statusMessage);
        return {
          runtime,
          auth: {
            isAuthenticated: row.isAuthenticated === true,
            ...(login ? { login } : {}),
            ...(authType ? { authType } : {}),
            ...(statusMessage ? { statusMessage } : {}),
          },
        };
      } finally {
        releaseCopilotSdkConnection(connection.poolKey, connection.generation);
      }
    } catch (error) {
      // Once per distinct failure: this runs on every status refresh.
      const message = error instanceof Error ? error.message : String(error);
      if (message !== lastCopilotProbeFailure) logger.warn("ai.copilot_sdk_auth_status_unavailable", { error: message });
      lastCopilotProbeFailure = message;
      return { runtime, auth: null };
    }
  };

  const getAvailabilityAsync = async () => {
    const auth = await detectAuth();
    const availability = toCliAvailability(auth);
    return {
      ...availability,
      detectedAuth: auth,
      availableModels: await getResolvedAvailableModels(auth),
    };
  };

  const getResolvedAvailableModels = async (
    auth: DetectedAuth[],
    options?: { discoverCliModels?: boolean },
  ) => {
    // Local model discovery is handled by OpenCode via probeOpenCodeProviderInventory
    // which populates dynamic OpenCode descriptors (including local providers).

    const copilotExecutable = resolveCopilotSdkRuntime({ auth, env: process.env });
    // A Copilot sign-in since the last list may be another account (or the
    // first one): read the list again now, past any failure backoff. A
    // `copilot login` in a terminal moves no generation, so the login itself
    // is compared too.
    const loginReadSeq = ++copilotLoginReadSeq;
    const observedCopilotLogin = await copilotLoginKey(process.env);
    const isLatestLoginRead = loginReadSeq === copilotLoginReadSeq;
    const copilotLogin = isLatestLoginRead
      ? observedCopilotLogin
      : (copilotModelsLogin !== undefined ? copilotModelsLogin : observedCopilotLogin);
    const loginGenChanged = copilotModelsLoginGeneration !== providerLoginGeneration("copilot");
    const terminalLoginChanged = isLatestLoginRead && copilotModelsLogin !== undefined && copilotModelsLogin !== observedCopilotLogin;
    if (loginGenChanged || terminalLoginChanged) {
      copilotModelsLoginGeneration = providerLoginGeneration("copilot");
      copilotModelsFailedAt = 0;
      copilotModelsRequest = null;
      copilotModelsCache = null;
      // A terminal `copilot login` bypasses `noteProviderLoginChanged`, so
      // invalidate the shared cache unless another path already populated a
      // list for the new login.
      if (terminalLoginChanged && readCopilotModelCatalogCache()?.login !== copilotLogin) {
        invalidateCopilotModelCatalogCache();
      }
    }
    if (isLatestLoginRead) copilotModelsLogin = observedCopilotLogin;
    // Pick up a fresher list that chat.modelCatalog discovered in the same process.
    const latestCopilotCache = readCopilotModelCatalogCache();
    if (
      latestCopilotCache
      && latestCopilotCache.login === copilotLogin
      && isNewerCopilotModelCatalogCache(latestCopilotCache, copilotModelsCache)
    ) {
      copilotModelsCache = latestCopilotCache;
    }
    // A list read under another login is that account's: never serve it, not
    // even while the new read runs or after it fails.
    let clearedStaleLogin = loginGenChanged || terminalLoginChanged;
    if (copilotModelsCache && copilotModelsCache.login !== copilotLogin) {
      copilotModelsCache = null;
      clearedStaleLogin = true;
    }
    if (clearedStaleLogin && !copilotModelsCache) {
      replaceDynamicCopilotModelDescriptors([]);
    }
    let available = getAvailableModels(auth);
    if (copilotExecutable.source !== "fallback-command") {
      if (!isCopilotModelCatalogCacheFresh(copilotModelsCache, COPILOT_MODELS_TTL_MS)) {
        if (!copilotModelsRequest && Date.now() - copilotModelsFailedAt >= COPILOT_MODELS_FAILURE_BACKOFF_MS) {
          const genAtStart = copilotModelsLoginGeneration;
          const loginAtStart = copilotLogin;
          const request = (async () => {
            const baseEnv = { ...process.env };
            const refreshed = await refreshCopilotModelCatalog({
              cliPath: copilotExecutable.path,
              baseDirectory: copilotConfigHome({ env: baseEnv }),
              baseEnv,
              logger,
            });
            if (
              copilotModelsLoginGeneration === genAtStart
              && copilotModelsLogin === loginAtStart
              && refreshed.login === loginAtStart
              && isCopilotModelCatalogCacheFresh(refreshed, COPILOT_MODELS_TTL_MS)
            ) {
              copilotModelsCache = refreshed;
              replaceDynamicCopilotModelDescriptors(refreshed.descriptors);
            }
            return refreshed.descriptors;
          })().finally(() => {
            if (copilotModelsRequest === request) copilotModelsRequest = null;
          });
          copilotModelsRequest = request;
          void request.catch((error) => {
            if (copilotModelsLoginGeneration === genAtStart && copilotModelsLogin === loginAtStart) {
              copilotModelsFailedAt = Date.now();
            }
            logger.warn("ai.copilot_sdk_model_discovery_failed", { error: error instanceof Error ? error.message : String(error) });
          });
        }
      }
      if (copilotModelsCache) {
        replaceDynamicCopilotModelDescriptors(copilotModelsCache.descriptors);
        available = available.filter((descriptor) => descriptor.family !== "github-copilot");
        available.push(...copilotModelsCache.descriptors);
      }
    }
    // Last session's or probe's live ACP lists, before anything merges on top.
    applyPersistedAcpModelCatalogs();
    // ACP model ids are provider-owned. In particular, Qwen can be pointed at
    // an arbitrary OpenAI-compatible endpoint, so its own settings are the
    // source of truth when they name models; ADE's curated Alibaba rows are
    // only a fallback for an otherwise unconfigured Qwen CLI.
    const qwenSettings = await loadQwenUserSettings();
    if (qwenSettings.models.length) {
      mergeDynamicAcpModelDescriptors(
        "qwen",
        qwenSettings.models.map((model) => createDynamicAcpModelDescriptor("qwen", model.id, {
          displayName: model.displayName,
        })),
      );
    }
    const acpModelFamilies = [
      ["qwen", PROVIDER_STATUS_FAMILIES.qwen],
      ["kimi", PROVIDER_STATUS_FAMILIES.kimi],
      ["grok", PROVIDER_STATUS_FAMILIES.grok],
      ["devin", PROVIDER_STATUS_FAMILIES.devin],
      ["antigravity", PROVIDER_STATUS_FAMILIES.antigravity],
    ] as const;
    for (const [provider, family] of acpModelFamilies) {
      const health = getProviderRuntimeHealth(provider);
      const hasAuth = health
        ? health.state === "ready"
        : auth.some((entry) => entry.type === "cli-subscription" && entry.cli === provider && entry.authenticated !== false);
      // An explicit failed health verdict must remove stale curated rows too;
      // otherwise a signed-out provider still looks selectable in the picker.
      available = available.filter((descriptor) =>
        !(descriptor.isCliWrapped && descriptor.family === family)
      );
      // A runtime failure (a timeout, a slow cold start) is not a sign-out:
      // the provider's last own list stays listed. A sign-in failure, or no
      // list yet, still removes the rows.
      // A plan refusal is not a timeout: the rows go until the plan changes.
      const keepLastList = !hasAuth && health?.state === "runtime-failed" && !health.planRefused && hasLiveAcpModelCatalog(provider);
      if (!hasAuth && !keepLastList) continue;
      // The provider's own list (persisted from the last chat or probe) is the
      // picker; curated rows are only the fallback before one exists. Refresh
      // it in the background when it is missing or old, so this read never
      // blocks on a subprocess. A signed-in provider still waiting for its
      // first-use download lists curated rows (the warm skips it).
      if (hasAuth) warmAcpModelCatalog(provider, { logger });
      available.push(...listAcpModelDescriptorsForProvider(provider, {
        ...(provider === "qwen" && qwenSettings.models.length
          ? { configuredModelIds: qwenSettings.models.map((model) => model.id) }
          : {}),
      }));
    }
    const discoveryMode = options?.discoverCliModels === true ? "probe" : "cached-or-fallback";
    // "cached-or-fallback" serves last-known-good rows and warms the cache in
    // the background when cold, so a verified key surfaces models on passive
    // status reads (availableModelIds, mobile) without an active probe.
    const cursorDiscoveryMode = options?.discoverCliModels === true ? "probe" : "cached-or-fallback";

    const cursorApiKey = getCursorApiKeyFromAuth(auth);
    if (cursorApiKey) {
      let cursorModels: Awaited<ReturnType<typeof discoverCursorSdkModelDescriptors>> = [];
      try {
        cursorModels = await discoverCursorSdkModelDescriptors(cursorApiKey, { mode: cursorDiscoveryMode });
      } catch (error) {
        logger.warn("ai.cursor_model_discovery_failed", {
          mode: cursorDiscoveryMode,
          error: (error instanceof Error ? error.message : String(error)).slice(0, 300),
        });
        cursorModels = [];
      }
      if (cursorModels.length) {
        available = [
          ...available.filter((descriptor) => !(descriptor.family === "cursor" && descriptor.isCliWrapped)),
          ...cursorModels,
        ];
      }
    }

    const hasDroidCliAuth = auth.some(
      (entry) =>
        entry.type === "cli-subscription"
        && entry.cli === "droid"
        && entry.authenticated !== false,
    );
    const hasDroidApiKey = Boolean(process.env.FACTORY_API_KEY?.trim());
    if (hasDroidCliAuth || hasDroidApiKey) {
      // Discovery runs ADE's pinned Droid; until it is downloaded there is no list.
      const droidExecutable = resolveDroidExecutable();
      try {
        if (droidExecutable.source === "fallback-command") throw new Error("Droid is not downloaded on this machine yet.");
        const droidModels = await discoverDroidCliModelDescriptors(droidExecutable.path, { mode: discoveryMode });
        available = [
          ...available.filter((descriptor) => !(descriptor.family === "factory" && descriptor.isCliWrapped)),
          ...droidModels,
        ];
      } catch {
        // Droid CLI missing or model discovery failed — omit dynamic Droid list
      }
    }

    return available;
  };

  const verifyApiKeyConnection = async (provider: string): Promise<AiApiKeyVerificationResult> => {
    const normalizedProvider = String(provider ?? "").trim().toLowerCase();
    let invalidateInFinally = true;
    try {
      const auth = await detectAuth();

      const apiEntry =
        normalizedProvider === "openrouter"
          ? auth.find((entry): entry is Extract<DetectedAuth, { type: "openrouter" }> => entry.type === "openrouter")
          : auth.find(
              (entry): entry is Extract<DetectedAuth, { type: "api-key" }> =>
                entry.type === "api-key" && entry.provider === normalizedProvider
            );

      if (!apiEntry) {
        return {
          provider: normalizedProvider,
          ok: false,
          message: "No API key configured for this provider.",
          verifiedAt: new Date().toISOString(),
        };
      }

      const providerName = apiEntry.type === "openrouter" ? "openrouter" : apiEntry.provider;
      const verification = await verifyProviderApiKey(providerName, apiEntry.key);
      if (providerName === "cursor" && verification.ok) {
        invalidateProviderReadinessCaches({ modelsMayHaveChanged: false });
        invalidateInFinally = false;
        try {
          const discovery = await probeCursorSdkModelDiscovery(apiEntry.key, { timeoutMs: 3_000 });
          if (discovery.failureKind === "auth") {
            return {
              ...verification,
              ok: false,
              message:
                "Cursor account verification succeeded, but Cursor rejected this API key for agent/model access. Re-enter a key from the Cursor dashboard API page.",
              source: apiEntry.source,
            };
          }
        } catch (error) {
          logger.warn("ai.cursor.discovery_probe_failed", {
            error: error instanceof Error ? error.message : String(error),
          });
        }
      }
      return {
        ...verification,
        source: apiEntry.source,
      };
    } finally {
      if (invalidateInFinally) {
        invalidateProviderReadinessCaches({ modelsMayHaveChanged: false });
      }
    }
  };

  const requireCursorCloudApiKey = async (): Promise<string> => {
    const key = getCursorApiKeyFromAuth(await detectAuth());
    if (!key) {
      throw new AdeExpectedError("Add a Cursor API key before using Cursor Cloud agents.", "user");
    }
    return key;
  };

  // Cursor's repositories endpoint allows five requests a minute per account,
  // and every draft composer in every window asks. One request per account is
  // shared while in flight, and a success is kept for a few minutes. A failure
  // is not kept, and `refresh` (the composer's Retry) skips the cache.
  const CURSOR_REPOS_CACHE_MS = 5 * 60_000;
  // A refusal that asking again cannot change soon: a plan without Cloud
  // Agents, or Cursor's own rate limit. Kept for a minute, so composers that
  // ask on every open do not spend the five requests a minute on the same
  // answer and then hit the limit (ADE-DESKTOP-AG, ADE-DESKTOP-BG). Retry
  // (`refresh`) still asks.
  const CURSOR_REPOS_REFUSAL_CACHE_MS = 60_000;
  const CURSOR_REPOS_RATE_LIMIT = /\bexceeded the rate limit\b/i;
  let cursorReposCache: { apiKey: string; at: number; repos: CursorCloudRepository[] } | null = null;
  let cursorReposRefusal: { apiKey: string; at: number; error: Error } | null = null;
  let cursorReposInFlight: { apiKey: string; request: Promise<CursorCloudRepository[]> } | null = null;
  const listCursorCloudRepositories = async (args?: { refresh?: boolean }): Promise<CursorCloudRepository[]> => {
    const apiKey = await requireCursorCloudApiKey();
    if (!args?.refresh && cursorReposCache?.apiKey === apiKey && Date.now() - cursorReposCache.at < CURSOR_REPOS_CACHE_MS) {
      return cursorReposCache.repos;
    }
    if (!args?.refresh && cursorReposRefusal?.apiKey === apiKey && Date.now() - cursorReposRefusal.at < CURSOR_REPOS_REFUSAL_CACHE_MS) {
      throw cursorReposRefusal.error;
    }
    if (cursorReposInFlight?.apiKey === apiKey) return cursorReposInFlight.request;
    const request = (async () => {
      try {
        // REST, not the SDK: the Work prompt box asks for this at rest.
        const repos = (await listCursorApiRepositories(apiKey))
          .map((repo) => ({ url: String(repo.url ?? "").trim() }))
          .filter((repo) => repo.url.length > 0);
        cursorReposCache = { apiKey, at: Date.now(), repos };
        cursorReposRefusal = null;
        return repos;
      } catch (error) {
        const message = getErrorMessage(error);
        const planRefusal = classifyProviderAccountRefusal(message) === "plan";
        const rateLimited = CURSOR_REPOS_RATE_LIMIT.test(message);
        // A key Cursor refuses (401) is refused again on every read until the
        // person replaces it, which changes `apiKey` and skips this cache.
        const keyRefused = error instanceof CursorCloudApiError && error.status === 401;
        if (planRefusal || rateLimited || keyRefused) {
          // The account's plan, its key, or Cursor's limit: an answer, not a defect.
          const refusal = error instanceof Error ? error : new Error(message);
          markExpected(refusal, planRefusal || keyRefused ? "user" : "network");
          cursorReposRefusal = { apiKey, at: Date.now(), error: refusal };
          throw refusal;
        }
        throw error;
      }
    })().finally(() => {
      if (cursorReposInFlight?.request === request) cursorReposInFlight = null;
    });
    cursorReposInFlight = { apiKey, request };
    return request;
  };

  const listCursorCloudAgents = async (args?: {
    includeArchived?: boolean;
    limit?: number;
    cursor?: string | null;
  }): Promise<CursorCloudListAgentsResult> => {
    const apiKey = await requireCursorCloudApiKey();
    const requestedLimit = typeof args?.limit === "number" && Number.isFinite(args.limit)
      ? Math.floor(args.limit)
      : 100;
    // REST, not the SDK: the same GET and the same summaries as `Agent.list`.
    const result = await listCursorApiCloudAgents(apiKey, {
      includeArchived: args?.includeArchived,
      // Cursor rejects values over 100 even though older SDK typings do not
      // advertise the server-side cap.
      limit: Math.min(Math.max(requestedLimit, 1), 100),
      cursor: args?.cursor?.trim() || undefined,
    });
    return {
      items: result.items.map(normalizeCursorCloudAgent),
      ...(result.nextCursor ? { nextCursor: result.nextCursor } : {}),
    };
  };

  const listCursorCloudRuns = async (args: {
    agentId: string;
    limit?: number;
    cursor?: string | null;
  }): Promise<CursorCloudListRunsResult> => {
    const agentId = args.agentId.trim();
    if (!agentId) throw new Error("Cursor cloud agent id is required.");
    const apiKey = await requireCursorCloudApiKey();
    const { Agent } = await loadCursorSdk();
    const requestedLimit = typeof args.limit === "number" && Number.isFinite(args.limit)
      ? Math.floor(args.limit)
      : 100;
    const result = await Agent.listRuns(agentId, {
      runtime: "cloud",
      apiKey,
      // Cursor caps every collection page at 100.
      limit: Math.min(Math.max(requestedLimit, 1), 100),
      cursor: args.cursor?.trim() || undefined,
    });
    return {
      items: result.items.map((run) => normalizeCursorCloudRun(run, agentId)),
      ...(result.nextCursor ? { nextCursor: result.nextCursor } : {}),
    };
  };

  const createCursorCloudRun = async (
    args: CursorCloudCreateRunRequest,
  ): Promise<CursorCloudCreateRunResult> => {
    const promptText = args.promptText.trim();
    const repoUrl = args.repoUrl.trim();
    if (!promptText) throw new Error("Prompt is required.");
    if (!repoUrl) throw new Error("Cursor cloud repo is required.");
    const idempotencyKey = args.idempotencyKey?.trim() || undefined;
    const apiKey = await requireCursorCloudApiKey();
    const { Agent } = await loadCursorSdk();
    const modelId = args.modelId?.trim() || "";
    const choseExplicitControl = Boolean(args.reasoningEffort?.trim())
      || args.fastMode != null
      || args.serviceTier != null;
    if (!modelId && choseExplicitControl) {
      throw new Error(
        "Cursor Cloud cannot apply reasoning or speed settings without a selected model. Pick a model and try again.",
      );
    }
    // Before `resolveCursorCloudCreateCloudExtras`, which persists the lane's
    // remembered secret names: a launch this check rejects must leave no trace.
    // A launch that chose no controls sends no params and lets Cursor decide.
    const modelParams: CursorCloudModelParameter[] | undefined = modelId
      ? (await verifyExplicitCursorModelSelection(apiKey, {
          modelSdkId: modelId,
          reasoningEffort: args.reasoningEffort,
          fastMode: args.fastMode,
          serviceTier: args.serviceTier,
        })) ?? undefined
      : undefined;
    const launch = resolveCursorCloudCreateCloudExtras({
      projectRoot,
      db,
      projectConfigService,
      sessionId: args.sessionId,
      laneId: args.laneId,
      projectId: args.projectId,
      linearIssueId: args.linearIssueId,
      secretNames: args.secretNames,
      rememberSecretNames: args.rememberSecretNames === true,
    });
    const modelSelection = modelId
      ? { id: modelId, ...(modelParams?.length ? { params: modelParams } : {}) }
      : undefined;
    const agent = await Agent.create({
      apiKey,
      ...(idempotencyKey ? { idempotencyKey } : {}),
      ...(modelSelection ? { model: modelSelection } : {}),
      cloud: {
        repos: [{
          url: repoUrl,
          ...(args.startingRef?.trim() ? { startingRef: args.startingRef.trim() } : {}),
          ...(args.prUrl?.trim() ? { prUrl: args.prUrl.trim() } : {}),
        }],
        workOnCurrentBranch: args.workOnCurrentBranch === true,
        autoCreatePR: args.autoCreatePR === true,
        skipReviewerRequest: args.skipReviewerRequest !== false,
        ...launch.extras,
      },
    });
    const run = await agent.send(promptText, {
      ...(idempotencyKey ? { idempotencyKey } : {}),
      ...(modelSelection ? { model: modelSelection } : {}),
    });
    // Cursor names its own agents; use that name when the SDK hands one back so callers can
    // adopt it (chat titles) instead of ADE's placeholder.
    const sdkAgentName = readCursorSdkAgentName(agent);
    const agentSummary: CursorCloudAgentSummary = {
      agentId: agent.agentId,
      name: sdkAgentName || "Cursor cloud agent",
      summary: promptText.slice(0, 180),
      status: "running",
      archived: false,
      repos: [repoUrl],
      webUrl: `https://cursor.com/agents?id=${encodeURIComponent(agent.agentId)}`,
    };
    return {
      agent: agentSummary,
      run: normalizeCursorCloudRun(run, agent.agentId, modelParams),
    };
  };

  const archiveCursorCloudAgent = async (agentId: string): Promise<void> => {
    const id = agentId.trim();
    if (!id) throw new Error("Cursor cloud agent id is required.");
    const apiKey = await requireCursorCloudApiKey();
    const { Agent } = await loadCursorSdk();
    await Agent.archive(id, { apiKey });
  };

  const unarchiveCursorCloudAgent = async (agentId: string): Promise<void> => {
    const id = agentId.trim();
    if (!id) throw new Error("Cursor cloud agent id is required.");
    const apiKey = await requireCursorCloudApiKey();
    const { Agent } = await loadCursorSdk();
    await Agent.unarchive(id, { apiKey });
  };

  const deleteCursorCloudAgent = async (agentId: string): Promise<void> => {
    const id = agentId.trim();
    if (!id) throw new Error("Cursor cloud agent id is required.");
    const apiKey = await requireCursorCloudApiKey();
    const { Agent } = await loadCursorSdk();
    await Agent.delete(id, { apiKey });
  };

  const getCursorCloudAgent = async (agentId: string): Promise<CursorCloudAgentSummary | null> => {
    const id = agentId.trim();
    if (!id) throw new Error("Cursor cloud agent id is required.");
    const apiKey = await requireCursorCloudApiKey();
    try {
      // A cloud id is one REST GET; any other id is the SDK's local store.
      const raw = isCursorCloudAgentId(id)
        ? await getCursorApiCloudAgent(apiKey, id)
        : await (await loadCursorSdk()).Agent.get(id, { apiKey });
      return normalizeCursorCloudAgent(raw);
    } catch {
      return null;
    }
  };

  const getCursorAgentUsage = async (args: CursorAgentUsageRequest): Promise<CursorAgentUsage> => {
    const agentId = args.agentId.trim();
    if (!agentId) throw new Error("Cursor agent id is required.");
    const apiKey = await requireCursorCloudApiKey();
    const { Agent } = await loadCursorSdk();
    const raw = await Agent.getUsage(agentId, {
      apiKey,
      ...(args.runId?.trim() ? { runId: args.runId.trim() } : {}),
    });
    const snapshot = selectCursorAgentTurnUsage(raw, { agentId, runId: args.runId });
    const billed = mapCursorAgentUsageToTokenEntry(snapshot, { projectPath: projectRoot });
    if (billed) recordCursorBilledUsage(db, billed);
    return {
      agentId: snapshot.agentId,
      runId: snapshot.runId,
      inputTokens: snapshot.inputTokens,
      outputTokens: snapshot.outputTokens,
      cacheReadTokens: snapshot.cacheReadTokens,
      cacheWriteTokens: snapshot.cacheWriteTokens,
      totalTokens: snapshot.totalTokens,
      reasoningTokens: snapshot.reasoningTokens,
      cost: snapshot.cost
        ? {
            rawCostCents: snapshot.cost.rawCostCents,
            chargedCents: snapshot.cost.chargedCents,
            costUsd: cursorUsageCostUsd(snapshot),
          }
        : null,
    };
  };

  const listCursorCloudArtifacts = async (
    agentId: string,
  ): Promise<Array<{ path: string; sizeBytes?: number; updatedAt?: string | null; mimeType?: string | null }>> => {
    const id = agentId.trim();
    if (!id) throw new Error("Cursor cloud agent id is required.");
    const apiKey = await requireCursorCloudApiKey();
    const { Agent } = await loadCursorSdk();
    const cloudAgent = await Agent.resume(id, { apiKey });
    try {
      const artifacts = await cloudAgent.listArtifacts();
      return artifacts.map((entry) => ({
        path: entry.path,
        sizeBytes: entry.sizeBytes,
        updatedAt: entry.updatedAt ?? null,
      }));
    } finally {
      try {
        await (cloudAgent as { [Symbol.asyncDispose]?: () => Promise<void> })[Symbol.asyncDispose]?.();
      } catch {
        try { (cloudAgent as { close?: () => void }).close?.(); } catch { /* ignore */ }
      }
    }
  };

  const downloadCursorCloudArtifact = async (args: {
    agentId: string;
    path: string;
  }): Promise<{ path: string; contents: string; mimeType: string | null; sizeBytes: number }> => {
    const id = args.agentId.trim();
    const artifactPath = typeof args.path === "string" ? args.path : "";
    if (!id) throw new Error("Cursor cloud agent id is required.");
    if (!artifactPath.length) throw new Error("Cursor cloud artifact path is required.");
    const apiKey = await requireCursorCloudApiKey();
    const { Agent } = await loadCursorSdk();
    const cloudAgent = await Agent.resume(id, { apiKey });
    try {
      const buffer = await cloudAgent.downloadArtifact(artifactPath);
      if (buffer.byteLength > CURSOR_CLOUD_ARTIFACT_MAX_BYTES) {
        throw new Error(
          `Cursor Cloud artifact is too large to transfer (${buffer.byteLength} bytes; max ${CURSOR_CLOUD_ARTIFACT_MAX_BYTES} bytes).`,
        );
      }
      return {
        path: artifactPath,
        contents: Buffer.from(buffer).toString("base64"),
        mimeType: null,
        sizeBytes: buffer.byteLength,
      };
    } finally {
      try {
        await (cloudAgent as { [Symbol.asyncDispose]?: () => Promise<void> })[Symbol.asyncDispose]?.();
      } catch {
        try { (cloudAgent as { close?: () => void }).close?.(); } catch { /* ignore */ }
      }
    }
  };

  const getMode = (): AiProviderMode => {
    const snapshot = projectConfigService.get();
    return deriveMode({ snapshot });
  };

  const getFeatureFlag = (feature: AiFeatureKey): boolean => {
    const snapshot = projectConfigService.get();
    const aiConfig = extractAiConfig(snapshot);
    const features = isRecord(aiConfig.features) ? aiConfig.features : {};
    const value = features[feature];
    return value == null ? DEFAULT_AI_FEATURE_FLAGS[feature] : Boolean(value);
  };

  const getDailyBudgetLimit = (feature: AiFeatureKey): number | null => {
    const snapshot = projectConfigService.get();
    const aiConfig = extractAiConfig(snapshot);
    const budgets = isRecord(aiConfig.budgets) ? aiConfig.budgets : {};
    const entry = isRecord(budgets[feature]) ? (budgets[feature] as Record<string, unknown>) : {};

    const daily = toNumberOrNull(entry.dailyLimit);
    if (daily == null || daily <= 0) return null;
    return daily;
  };

  /**
   * Successful requests for `feature` so far today.
   *
   * This reads `ai_usage_log` directly, and that table replicates, so the count
   * spans every machine on the account — `dailyLimit` is an account-wide cap,
   * not a per-machine one. Anything that stops the table replicating (making it
   * local-only, filtering it out of a peer's changesets) turns the cap into a
   * per-machine one and multiplies the user's ceiling by their machine count.
   * See the note beside `ai_usage_log` in kvDb's LOCAL_ONLY_CRR_EXCLUDED_TABLES.
   */
  const countDailyUsage = (feature: AiFeatureKey): number => {
    const row = db.get<{ count: number }>(
      `
        select count(*) as count
        from ai_usage_log
        where feature = ?
          and timestamp >= ?
          and success = 1
      `,
      [feature, startOfDayIso()]
    );

    return Number(row?.count ?? 0);
  };

  /** Batch version: fetch all feature counts in a single query instead of N individual queries. */
  const countDailyUsageBatch = (features: AiFeatureKey[]): Map<AiFeatureKey, number> => {
    const result = new Map<AiFeatureKey, number>();
    if (!features.length) return result;
    const placeholders = features.map(() => "?").join(",");
    const rows = db.all<{ feature: string; count: number }>(
      `
        select feature, count(*) as count
        from ai_usage_log
        where feature in (${placeholders})
          and timestamp >= ?
          and success = 1
        group by feature
      `,
      [...features, startOfDayIso()]
    );
    for (const f of features) result.set(f, 0);
    for (const row of rows) result.set(row.feature as AiFeatureKey, Number(row.count ?? 0));
    return result;
  };

  const checkBudget = (feature: AiFeatureKey): void => {
    const limit = getDailyBudgetLimit(feature);
    if (limit == null) return;

    const used = countDailyUsage(feature);
    if (used >= limit) {
      throw new Error(`Daily AI budget reached for '${feature}' (${used}/${limit}).`);
    }
  };

  const logUsage = (args: {
    feature: AiFeatureKey;
    provider: AgentProvider;
    model: string | null;
    inputTokens: number | null;
    outputTokens: number | null;
    durationMs: number;
    success: boolean;
    sessionId: string | null;
  }) => {
    db.run(
      `
        insert into ai_usage_log(
          id,
          timestamp,
          feature,
          provider,
          model,
          input_tokens,
          output_tokens,
          duration_ms,
          success,
          session_id
        ) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `,
      [
        randomUUID(),
        new Date().toISOString(),
        args.feature,
        args.provider,
        args.model,
        args.inputTokens,
        args.outputTokens,
        Math.max(0, Math.floor(args.durationMs)),
        args.success ? 1 : 0,
        args.sessionId
      ]
    );
  };

  const getConfiguredFeatureModel = (feature: AiFeatureKey): string | null => {
    return readConfiguredFeatureModel(extractAiConfig(projectConfigService.get()), feature);
  };

  const resolveModelForTask = (
    taskType: AiTaskType,
    modelIdHint?: string,
    feature?: AiFeatureKey,
  ): string => {
    const snapshot = projectConfigService.get();
    const aiConfig = extractAiConfig(snapshot);
    const taskRouting = isRecord(aiConfig.taskRouting) ? aiConfig.taskRouting : {};
    const taskOverride = isRecord(taskRouting[taskType]) ? (taskRouting[taskType] as Record<string, unknown>) : {};
    const overrideModelId = toStringOrNull(taskOverride.model);
    const requestedModelHint = modelIdHint ?? overrideModelId ?? undefined;

    if (requestedModelHint) {
      const exact = getModelById(requestedModelHint);
      if (exact) return exact.id;
      const resolved = resolveModelAlias(requestedModelHint);
      if (resolved) return resolved.id;
      throw new Error(`Unknown model '${requestedModelHint}'. ${unknownModelHint()}`);
    }

    if (SESSION_INTELLIGENCE_TASK_TYPES.has(taskType)) {
      throw new Error(`Session intelligence task '${taskType}' requires an explicit model.`);
    }
    if (taskType === "context_compaction") {
      throw new Error("Context compaction requires an explicit model.");
    }

    throw new Error(
      feature
        ? missingFeatureModelMessage(feature)
        : "Choose a model in Settings before running this AI task.",
    );
  };

  /**
   * Which account's config home a Claude or Codex CLI task reads: the calling
   * chat's account when it names one for this provider, else the provider's
   * default account — the same one a new chat launches on. Undefined for every
   * other provider, and when the account store is unreadable (the CLI then
   * inherits the environment, as before accounts existed).
   */
  const resolveTaskAccountEnv = (
    descriptor: ModelDescriptor,
    account: ProviderTaskAccount | undefined,
  ): Record<string, string> | undefined => {
    const cliProvider = resolveCliProviderForModel(descriptor);
    const provider: ProviderInstanceProvider | null = cliProvider === "claude" || cliProvider === "codex"
      ? cliProvider
      : null;
    if (!provider) return undefined;
    if (account?.provider === provider) return account.env;
    try {
      return providerInstanceEnvPatch(getMachineProviderInstanceStore().getDefault(provider));
    } catch {
      return undefined;
    }
  };

  const executeProviderTaskPath = async (
    args: ExecuteAiTaskArgs,
    auth?: DetectedAuth[],
  ): Promise<ExecuteAiTaskResult> => {
    const modelId = args.model;
    if (!modelId) throw new Error("model is required for provider task execution");
    const descriptor = getModelById(modelId) ?? resolveModelAlias(modelId);
    if (!descriptor) {
      throw new Error(`Unknown model '${modelId}'. ${unknownModelHint()}`);
    }
    // A one-off task has no chat someone has open, which an ADE Free Model needs.
    if (!backgroundUtilityModelAllowed(descriptor.id)) throw new Error(ADE_FREE_MODELS_UNWATCHED_MESSAGE);

    const accountEnv = resolveTaskAccountEnv(descriptor, args.providerAccount);
    const start = Date.now();
    const result = await runProviderTask({
      cwd: args.cwd,
      descriptor,
      auth,
      prompt: args.prompt,
      system: args.systemPrompt,
      timeoutMs: args.timeoutMs,
      jsonSchema: args.jsonSchema,
      permissionMode: args.permissionMode,
      feature: args.feature,
      sessionId: args.sessionId,
      projectConfig: projectConfigService.get().effective,
      imagePaths: args.imagePaths,
      // A background utility call (names, summaries, the CTO's memory) always
      // thinks as little as its model allows, whatever the caller passed.
      reasoningEffort: args.backgroundUtility
        ? backgroundUtilityReasoningEffort(descriptor)
        : args.reasoningEffort ?? null,
      ...(args.backgroundUtility ? { backgroundUtility: true } : {}),
      ...(accountEnv ? { accountEnv } : {}),
    });
    const durationMs = Date.now() - start;
    const provider = resolveProviderGroupForModel(descriptor) as AgentProvider;
    const structuredOutput = result.structuredOutput ?? (args.jsonSchema ? parseStructuredOutput(result.text) : null);
    const inputTokens = result.inputTokens ?? null;
    const outputTokens = result.outputTokens ?? null;
    logUsage({
      feature: args.feature,
      provider,
      model: descriptor.id,
      inputTokens,
      outputTokens,
      durationMs,
      success: true,
      sessionId: result.sessionId,
    });
    return {
      text: result.text,
      structuredOutput,
      provider,
      model: descriptor.id,
      sessionId: result.sessionId,
      inputTokens,
      outputTokens,
      durationMs,
      ...(result.imagesSent ? { imagesSent: true } : {}),
    };
  };

  const executeTask = async (args: ExecuteAiTaskArgs): Promise<ExecuteAiTaskResult> => {
    const requestId = randomUUID();
    const auth = await detectAuth();
    const snapshot = projectConfigService.get();
    const mode = deriveMode({ snapshot, auth });
    if (mode === "guest") {
      logger.warn("ai.task.skipped_guest_mode", {
        requestId,
        taskType: args.taskType,
        feature: args.feature
      });
      throw new Error("No AI provider is available. Install and authenticate Claude Code and/or Codex CLI.");
    }

    // Titles always run. Settings no longer gates them.
    if (args.taskType !== "session_title" && !getFeatureFlag(args.feature)) {
      logger.warn("ai.task.skipped_feature_disabled", {
        requestId,
        taskType: args.taskType,
        feature: args.feature
      });
      throw new Error(`AI feature '${args.feature}' is disabled in settings.`);
    }

    checkBudget(args.feature);
    const featureModel = EXPLICIT_MODEL_ONLY_TASK_TYPES.has(args.taskType)
      ? null
      : getConfiguredFeatureModel(args.feature);
    const requestedModel = toStringOrNull(args.model) ?? featureModel;
    const explicitDescriptor = requestedModel
      ? (getModelById(requestedModel) ?? resolveModelAlias(requestedModel))
      : null;
    if (requestedModel && !explicitDescriptor) {
      throw new Error(`Unknown model '${requestedModel}'. ${unknownModelHint()}`);
    }

    const resolvedModelId = explicitDescriptor?.id
      ?? resolveModelForTask(args.taskType, requestedModel ?? undefined, args.feature);
    logger.info("ai.task.begin", {
      requestId,
      taskType: args.taskType,
      feature: args.feature,
      model: resolvedModelId,
      timeoutMs: args.timeoutMs ?? null,
      permissionMode: args.permissionMode ?? null,
      hasJsonSchema: args.jsonSchema != null,
      promptChars: args.prompt.length,
      promptPreview: toTextPreview(args.prompt),
    });

    try {
      const result = await executeProviderTaskPath({
        ...args,
        model: resolvedModelId,
      }, auth);
      logger.info("ai.task.done", {
        requestId,
        taskType: args.taskType,
        feature: args.feature,
        provider: result.provider,
        model: result.model,
        sessionId: result.sessionId,
        durationMs: result.durationMs,
        inputTokens: result.inputTokens,
        outputTokens: result.outputTokens,
        textChars: result.text.length,
        textPreview: toTextPreview(result.text),
        structuredOutputPreview: toJsonPreview(result.structuredOutput),
      });
      return result;
    } catch (error) {
      logger.warn("ai.task.failed", {
        requestId,
        taskType: args.taskType,
        feature: args.feature,
        model: resolvedModelId,
        promptChars: args.prompt.length,
        promptPreview: toTextPreview(args.prompt),
        error: error instanceof Error ? error.message : String(error),
      });
      throw error;
    }
  };

  const MODEL_LIST_CACHE_TTL_MS = 120_000; // 2 minutes
  /**
   * The brains an agent can name in a launch: saved presets and the machine's
   * provider accounts.
   *
   * Both are machine-local reads (the account settings cache and the instance
   * registry), so this costs no network and is safe inside the status phase.
   * Failure is silent by design — an unreadable preset list must not fail the
   * whole AI status, which is what every chat surface renders from.
   */
  const readHarnessBrains = (): {
    harnessPresets?: AiHarnessPresetSummary[];
    providerAccounts?: AiProviderAccountSummary[];
  } => {
    let harnessPresets: AiHarnessPresetSummary[] | undefined;
    let providerAccounts: AiProviderAccountSummary[] | undefined;
    let accountLabels = new Map<string, string>();
    try {
      const instances = getMachineProviderInstanceStore().list();
      accountLabels = new Map(instances.map((instance) => [instance.id, instance.label]));
      providerAccounts = instances.map((instance) => ({
        id: instance.id,
        provider: instance.provider,
        label: instance.label,
        isDefault: instance.isDefault,
        signedIn: instance.signedIn,
      }));
    } catch (error) {
      logger.debug?.("ai.status.provider_accounts_unavailable", {
        error: error instanceof Error ? error.message : String(error),
      });
    }
    try {
      harnessPresets = readHarnessPresetsOrEmpty(resolveMachineAdeDir()).map((preset) => ({
        id: preset.id,
        name: preset.name,
        harness: preset.harness,
        model: preset.model,
        source: presetSourceLabel(preset.source, (instanceId) => accountLabels.get(instanceId)),
      }));
    } catch (error) {
      logger.debug?.("ai.status.harness_presets_unavailable", {
        error: error instanceof Error ? error.message : String(error),
      });
    }
    return {
      ...(harnessPresets?.length ? { harnessPresets } : {}),
      ...(providerAccounts?.length ? { providerAccounts } : {}),
    };
  };

  const modelListCache = new Map<string, { models: AgentModelDescriptor[]; cachedAt: number }>();

  const listModels = async (provider: AgentProvider): Promise<AgentModelDescriptor[]> => {
    const now = Date.now();
    const cached = modelListCache.get(provider);
    if (cached && now - cached.cachedAt < MODEL_LIST_CACHE_TTL_MS) {
      return cached.models;
    }

    const auth = await detectAuth();
    const available = await getResolvedAvailableModels(auth, { discoverCliModels: true });
    let family: string;
    if (provider === "codex") {
      family = "openai";
    } else if (provider === "cursor") {
      family = "cursor";
    } else if (provider === "droid") {
      family = "factory";
    } else {
      family = "anthropic";
    }
    const models = available
      .filter((descriptor) => descriptor.family === family)
      .map((descriptor) => ({
        id: descriptor.id,
        label: descriptor.displayName,
        description: `${descriptor.family}${descriptor.isCliWrapped ? " (CLI)" : " (API/local)"}`,
      }));

    if (models.length > 0) {
      modelListCache.set(provider, { models, cachedAt: now });
      return models;
    }

    const fallback = provider === "codex"
      ? CODEX_FALLBACK_MODELS
      : listModelDescriptorsForProvider(provider)
          .map((descriptor) => ({ id: descriptor.id, label: descriptor.displayName }));
    modelListCache.set(provider, { models: fallback, cachedAt: now });
    return fallback;
  };

  const STATUS_CACHE_TTL_MS = 30_000; // 30 seconds
  // `toolInstallGeneration`: an on-demand tool download changes what is detected, so it voids the cache.
  // `loginGeneration`: a sign-in on this machine (any path) voids the cache too.
  let statusCache: {
    result: AiIntegrationStatus;
    cachedAt: number;
    runtimeHealthVersion: number;
    toolInstallGeneration: number;
    loginGeneration: number;
  } | null = null;
  const statusRequestsInFlight = new Map<string, Promise<AiIntegrationStatus>>();
  /** The step a status read is in now, for a caller whose wait ran out (`getStatusWithinBudget`). */
  let statusReadPhase: string | null = null;
  /**
   * The last status a current read answered, served when a later plain read
   * runs past its budget. A key or sign-in change clears it: it describes the
   * old credentials.
   */
  let lastGoodStatus: AiIntegrationStatus | null = null;
  let providerReadinessCacheGeneration = 0;
  let seenLoginGeneration = providerLoginGeneration();

  /**
   * What a forced status read drops: the status payload and the caches of the
   * saved logins under it, so the next read looks at the disk again. Runtime
   * health stays: it is what a real chat or sign-in check proved, and only a
   * sign-in to that provider (or its Re-check) replaces it. Model catalogs
   * stay too; refreshing them is not a status read's job.
   */
  const dropStatusCaches = (): void => {
    providerReadinessCacheGeneration += 1;
    statusCache = null;
    statusRequestsInFlight.clear();
    modelListCache.clear();
    resetClaudeRuntimeProbeCache();
    resetLocalProviderDetectionCache();
    clearOpenCodeBinaryCache();
  };

  /** A sign-in elsewhere (another service, the CLI runner) since the last read: drop the payload. */
  const dropCachesAfterLoginChange = (): void => {
    const current = providerLoginGeneration();
    if (current === seenLoginGeneration) return;
    seenLoginGeneration = current;
    lastGoodStatus = null;
    dropStatusCaches();
  };

  // Pi's live inventory (its models and which providers it can use) comes
  // from a Pi worker process. A status read serves the last one it got and
  // never waits for a worker; a stale or missing one refreshes in the
  // background, like the other model catalogs.
  let piInventoryCache: { agentDir: string; inventory: PiProfileInventory; savedAt: number; loginGeneration: number } | null = null;
  let piInventoryRefresh: Promise<PiProfileInventory> | null = null;
  let piInventoryFailedAt = 0;
  const PI_INVENTORY_TTL_MS = 10 * 60_000;
  const PI_INVENTORY_FAILURE_BACKOFF_MS = 5 * 60_000;

  const refreshPiInventory = (installation: PiInstallation): Promise<PiProfileInventory> => {
    if (piInventoryRefresh) return piInventoryRefresh;
    const loginGeneration = providerLoginGeneration("pi");
    piInventoryRefresh = probePiProfileInventory(installation)
      .then((inventory) => {
        piInventoryCache = { agentDir: installation.agentDir, inventory, savedAt: Date.now(), loginGeneration };
        replaceDynamicPiModelDescriptors(piModelDescriptorsFromInventory(inventory));
        // The next read shows the new list instead of a 30 s old payload.
        statusCache = null;
        return inventory;
      })
      .catch((error: unknown) => {
        piInventoryFailedAt = Date.now();
        throw error;
      })
      .finally(() => { piInventoryRefresh = null; });
    return piInventoryRefresh;
  };

  const readPiInventoryForStatus = (installation: PiInstallation): PiProfileInventory => {
    const cached = piInventoryCache?.agentDir === installation.agentDir ? piInventoryCache : null;
    const current = cached != null && cached.loginGeneration === providerLoginGeneration("pi");
    if (
      installation.sdkAvailable
      && (!current || Date.now() - cached.savedAt >= PI_INVENTORY_TTL_MS)
      && !piInventoryRefresh
      && Date.now() - piInventoryFailedAt >= PI_INVENTORY_FAILURE_BACKOFF_MS
    ) {
      void refreshPiInventory(installation).catch((error: unknown) => {
        logger.warn("ai.pi_inventory_refresh_failed", { error: error instanceof Error ? error.message : String(error) });
      });
    }
    // After a Pi sign-in the saved files are the honest answer until the
    // worker reports again. A sign-in a provider's server refused in a chat
    // outranks both: its credential is still on disk. While the worker is
    // still listing, the files' model count is not the answer (they hold only
    // models.json's), so every page reads "not known yet", not "no models".
    if (current) return withPiSignInRefusals(cached.inventory);
    const fromFiles = readPiProfileInventory(installation);
    return withPiSignInRefusals(installation.sdkAvailable && piInventoryRefresh
      ? { ...fromFiles, modelsPending: true }
      : fromFiles);
  };

  /**
   * `modelsMayHaveChanged: false`: a key check that changed no key. OpenCode's
   * inventory is still read again, but the chat model catalog goes stale only
   * if that read finds other models (`clearOpenCodeInventoryCache`).
   */
  const invalidateProviderReadinessCaches = (options?: { modelsMayHaveChanged?: boolean }): void => {
    providerReadinessCacheGeneration += 1;
    statusCache = null;
    lastGoodStatus = null;
    statusRequestsInFlight.clear();
    modelListCache.clear();
    resetProviderRuntimeHealth();
    resetClaudeRuntimeProbeCache();
    resetLocalProviderDetectionCache();
    // Keep last-known-good cursor/droid model rows: generic readiness
    // invalidation runs on every forced status refresh and on verifying ANY
    // provider's key, and blanking the dynamic model lists here made cursor
    // models vanish from every surface right after a successful verification.
    // A cursor key change does a full clear at the storeApiKey/deleteApiKey
    // call sites; droid auth is file-based, so it has no such call site.
    markCursorModelCachesStale();
    markDroidModelCachesStale();
    clearOpenCodeBinaryCache();
    clearOpenCodeInventoryCache({ modelsMayHaveChanged: options?.modelsMayHaveChanged !== false });
    replaceDynamicOpenCodeModelDescriptors([]);
    replaceDynamicPiModelDescriptors([]);
  };

  const executeReadOnlyOneShotTask = async (args: {
    feature: AiFeatureKey;
    taskType: AiTaskType;
    cwd: string;
    prompt: string;
    systemPrompt?: string;
    timeoutMs?: number;
    model?: string;
    jsonSchema?: unknown;
    reasoningEffort?: string | null;
    imagePaths?: string[];
    backgroundUtility?: boolean;
    providerAccount?: ProviderTaskAccount;
  }): Promise<ExecuteAiTaskResult> => {
    return await executeTask({
      feature: args.feature,
      taskType: args.taskType,
      prompt: args.prompt,
      systemPrompt: args.systemPrompt,
      cwd: args.cwd,
      timeoutMs: args.timeoutMs,
      model: args.model,
      ...(args.jsonSchema ? { jsonSchema: args.jsonSchema } : {}),
      ...(args.reasoningEffort ? { reasoningEffort: args.reasoningEffort } : {}),
      ...(args.imagePaths?.length ? { imagePaths: args.imagePaths } : {}),
      ...(args.backgroundUtility ? { backgroundUtility: true } : {}),
      ...(args.providerAccount ? { providerAccount: args.providerAccount } : {}),
      permissionMode: "read-only",
      oneShot: true
    });
  };

  const { verifyProviderSignIn } = createProviderSignInCheck({
    projectRoot,
    logger,
    detectAuth: () => detectAuth(),
    copilotAuthStatus: (auth, options) => getCopilotSdkAuthStatus(auth, options),
    lastCopilotProbeFailure: () => lastCopilotProbeFailure,
    refreshPiInventoryNow: (installation) => {
      // A person's press: past the failure backoff.
      piInventoryFailedAt = 0;
      return refreshPiInventory(installation);
    },
    readOpenCodeProviders: () => service.getStatus({ refreshOpenCodeInventory: true }),
    dropStatusCaches,
  });

  const service = {
    getMode,

    /**
     * The status every surface reads. It reads saved logins from disk and
     * never starts an agent, an SDK process or a login, forced or not.
     * `force` drops the caches and reads the disk again.
     * `refreshOpenCodeInventory` is one exception, for OpenCode's own
     * Refresh: it asks OpenCode's server for its provider list. The other is
     * Droid's encrypted login: `droid doctor` checks it once per saved login,
     * in the background (`droidSavedLoginVerdict`).
     */
    getStatus: async (options?: { force?: boolean; refreshOpenCodeInventory?: boolean }): Promise<AiIntegrationStatus> => {
      dropCachesAfterLoginChange();
      // A sign-in made outside DAEX since the last check is only seen on
      // disk: let its tool start downloading (throttled, after this read).
      requestAgentToolSignInFetch({ reason: "status-read" });
      const now = Date.now();
      const runtimeHealthVersion = getProviderRuntimeHealthVersion();
      if (
        !options?.force
        && options?.refreshOpenCodeInventory !== true
        && statusCache
        && statusCache.runtimeHealthVersion === runtimeHealthVersion
        && statusCache.toolInstallGeneration === pinnedToolInstallGeneration()
        && statusCache.loginGeneration === providerLoginGeneration()
        && now - statusCache.cachedAt < STATUS_CACHE_TTL_MS
      ) {
        return statusCache.result;
      }
      if (options?.force) dropStatusCaches();
      const requestGeneration = providerReadinessCacheGeneration;
      const requestKey = [
        options?.force === true ? "force" : "default",
        options?.refreshOpenCodeInventory === true ? "refresh-opencode" : "reuse-opencode",
        String(runtimeHealthVersion),
        String(requestGeneration),
      ].join(":");
      const existingRequest = statusRequestsInFlight.get(requestKey);
      if (existingRequest) {
        return existingRequest;
      }

      const request = (async (): Promise<AiIntegrationStatus> => {
        const requestId = randomUUID();
        const totalStartedAt = Date.now();
        // Read before any key read: an answer that arrives during this read
        // must not let the pre-answer key view become the cache.
        const secureStoragePendingAtStart = isSecureStorageCheckPending();
        const toolInstallGeneration = pinnedToolInstallGeneration();
        const loginGeneration = providerLoginGeneration();
        const phases: AiStatusPhaseTiming[] = [];
        const phaseContext = {
          requestId,
          force: options?.force === true,
          refreshOpenCodeInventory: options?.refreshOpenCodeInventory === true,
        };
        const recordPhase = (name: string, startedAt: number) => {
          const durationMs = Date.now() - startedAt;
          phases.push({ name, durationMs });
          if (durationMs >= AI_STATUS_SLOW_PHASE_MS) {
            logger.info("ai.status.phase", {
              ...phaseContext,
              phase: name,
              durationMs,
            });
          }
        };
        const timePhase = async <T>(name: string, fn: () => Promise<T>): Promise<T> => {
          const startedAt = Date.now();
          statusReadPhase = name;
          try {
            return await fn();
          } finally {
            recordPhase(name, startedAt);
          }
        };
        const timeSyncPhase = <T>(name: string, fn: () => T): T => {
          const startedAt = Date.now();
          statusReadPhase = name;
          try {
            return fn();
          } finally {
            recordPhase(name, startedAt);
          }
        };
        const phaseSummary = () => phases
          .filter((phase) => phase.durationMs >= 10)
          .map((phase) => ({ phase: phase.name, durationMs: phase.durationMs }));

        try {
          let auth = await timePhase("detect_auth", () => detectAuth({
            force: options?.force,
            shallowCliAuth: true,
          }));
          // A status read never downloads an agent: a signed-in provider whose
          // pinned tool is not here yet reads "downloads on first use" and
          // still lists its models (`detectAllAuth`), and its first turn
          // downloads it. Downloading here fetched every signed-in agent on a
          // computer whose sign-ins were all copied over (ADE Cloud).
          // No live sign-in check here: Copilot's comes from its own config
          // file, and the SDK's answer only from the one-provider check
          // (`verifyProviderSignIn`), through runtime health.
          const copilotProbe: CopilotSdkAuthProbe = { runtime: resolveCopilotSdkRuntime({ auth, env: process.env }), auth: null };
          const copilotLogins = await timePhase("read_copilot_logins", () => readCopilotRecordedLogins());
          // Signed in to Copilot itself again (here or in a terminal): no longer off.
          if (copilotLogins.length && isProviderOffHere("copilot")) setProviderOffHere("copilot", false);
          // The one Copilot uses is first.
          if (copilotLogins[0]) {
            const login = copilotLogins[0];
            auth = auth.map((entry) => entry.type === "cli-subscription" && entry.cli === "copilot" ? { ...entry, login } : entry);
          }
          // detectAuth -> detectAllAuth already called detectCliAuthStatuses() and
          // populated the cache, so this reads instantly from cache:
          const cliStatuses = timeSyncPhase("read_cli_auth_cache", () => getCachedCliAuthStatuses());
          // An ACP provider counts as proven only by a real session or a
          // sign-in check, which report through runtime health. The status
          // read itself never starts the agent.
          const runtimeReadyAcpProviders = new Set<(typeof ACP_PROVIDER_IDS)[number]>();
          for (const provider of ACP_PROVIDER_IDS) {
            if (getProviderRuntimeHealth(provider)?.state === "ready") runtimeReadyAcpProviders.add(provider);
          }
          const authForModels: DetectedAuth[] = [...auth];
          for (const provider of runtimeReadyAcpProviders) {
            if (authForModels.some((entry) => entry.type === "cli-subscription" && entry.cli === provider)) continue;
            const cli = cliStatuses.find((status) => status.cli === provider);
            authForModels.push({
              type: "cli-subscription",
              cli: provider,
              path: cli?.path ?? "",
              authenticated: true,
              verified: true,
            });
          }
          // Last-known model lists; a cold one refreshes in the background.
          const available = await timePhase("resolve_available_models", () =>
            getResolvedAvailableModels(authForModels)
          );
          const piInstallation = timeSyncPhase("resolve_pi_installation", () => resolvePiInstallation());
          const piProfileInventory = timeSyncPhase("pi_inventory", () => readPiInventoryForStatus(piInstallation));
          replaceDynamicPiModelDescriptors(piModelDescriptorsFromInventory(piProfileInventory));
          // Keep AI status refresh non-interactive. Starting a throwaway Claude
          // Agent SDK runtime here can trigger Claude's OAuth/API-key bootstrap
          // in the browser, even though the user only asked to refresh status.
          // Real Claude chat sessions report runtime health when they start.
          const { signedInAccountProviders, brokenDefaultProviders } = timeSyncPhase("read_signed_in_accounts", () => {
            try {
              const all = getMachineProviderInstanceStore().list();
              return {
                signedInAccountProviders: new Set(all.filter((entry) => entry.signedIn).map((entry) => entry.provider as string)),
                brokenDefaultProviders: new Set(all.filter((entry) => entry.id === entry.provider && entry.loginBroken === true).map((entry) => entry.provider as string)),
              };
            } catch {
              return { signedInAccountProviders: null, brokenDefaultProviders: null };
            }
          });
          const providerConnections = await timePhase("build_provider_connections", () => buildProviderConnections(cliStatuses, {
            signedInAccountProviders,
            brokenDefaultProviders,
            projectRoot,
            piInstallation,
            piInventory: piProfileInventory,
            copilot: copilotProbe,
          }));
          const configuredLocalProviders = timeSyncPhase(
            "read_local_provider_config",
            () => extractConfiguredLocalProviders(projectConfigService.get()),
          );
          const runtimeConnections = await timePhase("build_runtime_connections", () => buildRuntimeConnections({
            configuredLocalProviders,
            auth,
            providerConnections,
          }));
          // A provider the user switched off in Settings offers nothing
          // anywhere: no availability, no model rows, no ids in the merged
          // list. Its settings tile still renders (as "Disabled") from the
          // connection status, so the switch stays findable.
          const disabledProviders = disabledProviderSet(projectConfigService.get().effective.ai);
          const enabled = (provider: string): boolean => !disabledProviders.has(provider) && !isProviderOffHere(provider);
          // Signed in with ADE's copy still to download lists its models like
          // a ready one, so the first turn can start (and download it).
          const listable = (provider: string, connection: AiProviderConnectionStatus | null | undefined): boolean =>
            enabled(provider) && connectionListable(connection);
          const availability: AiIntegrationStatus["availableProviders"] = {
            claude: buildClaudeAvailabilityFromConnection(
              providerConnections.claude,
              { disabled: !enabled("claude") },
            ),
            codex: listable("codex", providerConnections.codex),
            cursor: listable("cursor", providerConnections.cursor),
            droid: listable("droid", providerConnections.droid),
            muse: listable("muse", providerConnections.muse),
            qwen: listable("qwen", providerConnections.qwen),
            kimi: listable("kimi", providerConnections.kimi),
            grok: listable("grok", providerConnections.grok),
            copilot: listable("copilot", providerConnections.copilot),
            devin: listable("devin", providerConnections.devin),
            antigravity: listable("antigravity", providerConnections.antigravity),
          };
          // A claude.ai account's skills download once per home; do it before
          // the first chat so every chat lists the same skills.
          if (availability.claude.auth.ready && availability.claude.auth.mode === "oauth") {
            ensureClaudeAccountSkillsSynced({ logger });
          }
          // A runtime failure (a timeout, a slow cold start) is not a
          // sign-out: an ACP provider's last own list stays listed (the
          // listing above kept it), while its availability says it is not
          // ready. A sign-in failure still removes it.
          const keepsLastAcpList = (provider: AcpModelProviderGroup): boolean => {
            const health = getProviderRuntimeHealth(provider);
            return enabled(provider)
              && health?.state === "runtime-failed"
              && !health.planRefused
              && hasLiveAcpModelCatalog(provider);
          };
          const runtimeFilteredAvailable = timeSyncPhase("filter_available_models", () => available.filter((descriptor) => {
            // API/local rows are not owned by any one provider tile (they reach
            // ADE through OpenCode, Pi, or a local runtime), so the tile toggle
            // does not speak for them. The catalog gate handles those groups.
            if (!descriptor.isCliWrapped) return true;
            if (descriptor.family === "anthropic") return availability.claude.auth.ready;
            if (descriptor.family === "openai") return availability.codex;
            if (descriptor.family === "cursor") return availability.cursor;
            if (descriptor.family === "factory") return availability.droid;
            if (descriptor.family === "muse") return availability.muse === true;
            if (descriptor.family === PROVIDER_STATUS_FAMILIES.qwen) return availability.qwen === true || keepsLastAcpList("qwen");
            if (descriptor.family === PROVIDER_STATUS_FAMILIES.kimi) return availability.kimi === true || keepsLastAcpList("kimi");
            if (descriptor.family === PROVIDER_STATUS_FAMILIES.grok) return availability.grok === true || keepsLastAcpList("grok");
            if (descriptor.family === PROVIDER_STATUS_FAMILIES.copilot) return availability.copilot === true;
            if (descriptor.family === PROVIDER_STATUS_FAMILIES.devin) return availability.devin === true || keepsLastAcpList("devin");
            if (descriptor.family === PROVIDER_STATUS_FAMILIES.antigravity) return availability.antigravity === true || keepsLastAcpList("antigravity");
            return true;
          }));

          const opencodeBinaryInfo = timeSyncPhase("resolve_opencode_binary", () => resolveOpenCodeBinary());
          const opencodeBinaryInstalled = Boolean(opencodeBinaryInfo.path);
          const opencodeBinarySource = opencodeBinaryInfo.source;
          const effectiveConfig = timeSyncPhase("read_effective_config", () => projectConfigService.get().effective);
          // Extract discovered local models from runtime connections so we can
          // inject them into the OpenCode provider config. This bridges ADE's
          // local model discovery with OpenCode's static provider model list.
          const discoveredLocalModels = timeSyncPhase("extract_local_models", () => extractDiscoveredLocalModels(runtimeConnections));
          const opencodeInventory = await timePhase("opencode_inventory", async () => {
            if (!opencodeBinaryInstalled) {
              clearOpenCodeInventoryCache();
              replaceDynamicOpenCodeModelDescriptors([]);
              return {
                error: null as string | null,
                modelIds: [] as string[],
                providers: [] as NonNullable<AiIntegrationStatus["opencodeProviders"]>,
                stale: false,
              };
            }
            if (options?.refreshOpenCodeInventory === true) {
              const probed = await probeOpenCodeProviderInventory({
                projectRoot,
                projectConfig: effectiveConfig,
                logger,
                force: true,
                discoveredLocalModels,
              });
              // A transient probe failure (e.g. server launch hiccup) must not
              // collapse the settings chips to empty when we have a persisted
              // list — serve it flagged stale, keeping the error visible.
              if (probed.error && !probed.providers.length) {
                const persisted = loadPersistedOpenCodeInventory(projectRoot);
                if (persisted.length) {
                  return { ...probed, providers: persisted, stale: true };
                }
              }
              return { ...probed, stale: false };
            }
            const peeked = peekOpenCodeInventoryCache({
              projectRoot,
              projectConfig: effectiveConfig,
            });
            if (peeked) return { ...peeked, stale: false };
            // Cold status reads stay cheap. Runtime catalog refreshes are owned
            // by agentChatService.getModelCatalog() and only run when a client
            // opens a dynamic runtime rail. Surface the last persisted provider
            // list (flagged stale) so chips render before the first warm probe.
            return {
              error: null as string | null,
              modelIds: [] as string[],
              providers: loadPersistedOpenCodeInventory(projectRoot),
              stale: true,
            };
          });

          // When OpenCode inventory has models for a local provider, remove the
          // duplicate ADE-discovered entries to avoid showing the same model twice.
          const mergedAvailableIds = timeSyncPhase("merge_available_model_ids", () => {
            const opencodeLocalModelIds = new Set<string>();
            for (const ocId of opencodeInventory.modelIds) {
              const decoded = decodeOpenCodeRegistryId(ocId);
              if (decoded && isLocalProviderFamily(decoded.openCodeProviderId)) {
                opencodeLocalModelIds.add(`${decoded.openCodeProviderId}/${decoded.openCodeModelId}`);
              }
            }
            const baseAvailableIds = runtimeFilteredAvailable
              .map((descriptor) => descriptor.id)
              .filter((id) => !opencodeLocalModelIds.has(id));
            return [...new Set([
              ...baseAvailableIds,
              ...opencodeInventory.modelIds,
              ...piProfileInventory.availableModelIds,
            ])];
          });
          const models = timeSyncPhase("build_model_lists", () => buildStatusModelLists(runtimeFilteredAvailable, availability, keepsLastAcpList));

          const result: AiIntegrationStatus = {
            mode: timeSyncPhase("derive_mode", () => deriveMode({ snapshot: projectConfigService.get(), auth, providerConnections })),
            availableProviders: availability,
            models,
            detectedAuth: timeSyncPhase("redact_auth", () => [
              ...redactDetectedAuth(auth, cliStatuses, runtimeReadyAcpProviders),
              ...redactPiDetectedAuth(piProfileInventory),
            ]),
            providerConnections,
            runtimeConnections,
            availableModelIds: mergedAvailableIds,
            opencodeBinaryInstalled,
            opencodeBinarySource,
            opencodeInventoryError: opencodeInventory.error,
            opencodeProviders: opencodeInventory.providers,
            opencodeProvidersStale: opencodeInventory.stale,
            modelsDevLastFetchedAt: getModelsDevLastFetchedAt(),
            customProviders: effectiveConfig?.ai?.customProviders,
            customModelSlugs: effectiveConfig?.ai?.customModelSlugs,
            piInstallation: piProfileInventory,
            apiKeyStore: timeSyncPhase("api_key_store_status", () => getApiKeyStoreStatus()),
            ...timeSyncPhase("harness_brains", () => readHarnessBrains()),
            freeModels: timeSyncPhase("free_models", () => buildFreeModelsStatus({
              claude: availability.claude,
              providerConnections,
              auth,
              piProviders: piProfileInventory.providers,
              opencodeProviders: opencodeInventory.providers,
              localModelCount: discoveredLocalModels.length,
              customProviderCount: effectiveConfig?.ai?.customProviders?.length ?? 0,
            })),
          };
          // An older read that a key or sign-in change outran must not become
          // the cache, nor the fallback a later slow read answers with. A read
          // made while the OS credential store has not answered is not cached:
          // the next read shows the keys once it answers.
          if (
            requestGeneration === providerReadinessCacheGeneration
            && loginGeneration === providerLoginGeneration()
            && !secureStoragePendingAtStart
            && !result.apiKeyStore?.secureStorageChecking
          ) {
            statusCache = {
              result,
              cachedAt: Date.now(),
              runtimeHealthVersion,
              toolInstallGeneration,
              loginGeneration,
            };
            lastGoodStatus = result;
          }
          logger.info("ai.status.summary", {
            ...phaseContext,
            durationMs: Date.now() - totalStartedAt,
            phaseCount: phases.length,
            phases: phaseSummary(),
            authCount: auth.length,
            availableModelCount: mergedAvailableIds.length,
            providerAvailability: availability,
            opencodeModelCount: opencodeInventory.modelIds.length,
          });
          return result;
        } catch (error) {
          logger.warn("ai.status.failed", {
            ...phaseContext,
            durationMs: Date.now() - totalStartedAt,
            phases: phaseSummary(),
            error: error instanceof Error ? error.message : String(error),
          });
          throw error;
        }
      })();

      statusRequestsInFlight.set(requestKey, request);
      try {
        return await request;
      } finally {
        if (statusRequestsInFlight.get(requestKey) === request) {
          statusRequestsInFlight.delete(requestKey);
        }
        if (statusRequestsInFlight.size === 0) statusReadPhase = null;
      }
    },

    /**
     * A plain status read with a time budget, so a window is not held until
     * its IPC timeout. Past the budget it answers with the last status a read
     * returned (or null) and the step still running; the read keeps going and
     * fills the cache for the next call. A failed read still throws.
     */
    getStatusWithinBudget: async (options: {
      budgetMs: number;
      refreshOpenCodeInventory?: boolean;
    }): Promise<
      | { status: AiIntegrationStatus; slow: null }
      | { status: AiIntegrationStatus | null; slow: { phase: string | null; elapsedMs: number } }
    > => {
      const startedAt = Date.now();
      const read = service.getStatus({ refreshOpenCodeInventory: options.refreshOpenCodeInventory === true });
      const overBudget = new Error("ai.getStatus read budget");
      const status = await withDeadline(read, options.budgetMs, () => overBudget).catch((error: unknown) => {
        if (error === overBudget) return null;
        throw error;
      });
      if (status) return { status, slow: null };
      return { status: lastGoodStatus, slow: { phase: statusReadPhase, elapsedMs: Date.now() - startedAt } };
    },

    executeTask,

    listModels,

    getFeatureFlag,

    getDailyUsage(feature: AiFeatureKey): number {
      return countDailyUsage(feature);
    },

    getDailyUsageBatch(features: AiFeatureKey[]): Map<AiFeatureKey, number> {
      return countDailyUsageBatch(features);
    },

    getDailyBudgetLimit,

    getAvailability: getAvailabilitySync,
    verifyApiKeyConnection,
    storeApiKey(provider: string, key: string): void {
      storeStoredApiKey(provider, key);
      if (provider.trim().toLowerCase() === "cursor") {
        clearCursorCliModelsCache();
      } else if (!requestSavedKeyAgentTool(provider) && !isProviderDisabled(projectConfigService.get().effective.ai, "opencode")) {
        // A key its provider's own agent reads (Muse, Devin, Antigravity)
        // starts that agent's download above. Any other saved key's models
        // run on OpenCode, and its model list needs OpenCode on this machine.
        // Saving one is the person setting that up, so this (not a status
        // read) is where OpenCode starts downloading.
        void retryPinnedToolDownload("opencode");
      }
      invalidateProviderReadinessCaches();
    },
    deleteApiKey(provider: string): void {
      deleteStoredApiKey(provider);
      if (provider.trim().toLowerCase() === "cursor") clearCursorCliModelsCache();
      invalidateProviderReadinessCaches();
    },
    listApiKeys(): string[] {
      return listStoredProviders();
    },
    listCursorCloudRepositories,
    listCursorCloudAgents,
    listCursorCloudRuns,
    createCursorCloudRun,
    getCursorCloudLaneSecretNames(laneId: string): string[] {
      try {
        return readCursorCloudLaneSecretNames(openCursorCloudCredentialStore(projectRoot), laneId);
      } catch {
        return [];
      }
    },
    archiveCursorCloudAgent,
    unarchiveCursorCloudAgent,
    deleteCursorCloudAgent,
    getCursorCloudAgent,
    getCursorAgentUsage,
    listCursorCloudArtifacts,
    downloadCursorCloudArtifact,


    getAvailabilityAsync,
    resolveModelForTask,
    getConfiguredFeatureModel,
    invalidateProviderReadinessCaches,
    verifyProviderSignIn,

    // Backward-compatible convenience methods used by migrated services.
    async generateNarrative(args: {
      laneId: string;
      cwd: string;
      prompt: string;
      timeoutMs?: number;
      model?: string;
    }): Promise<ExecuteAiTaskResult> {
      return await executeTask({
        feature: "narratives",
        taskType: "narrative",
        prompt: args.prompt,
        cwd: args.cwd,
        timeoutMs: args.timeoutMs,
        model: args.model,
        permissionMode: "read-only",
        oneShot: true
      });
    },

    async requestConflictProposal(args: {
      laneId: string;
      cwd: string;
      prompt: string;
      timeoutMs?: number;
      model?: string;
      jsonSchema?: unknown;
    }): Promise<ExecuteAiTaskResult> {
      return await executeReadOnlyOneShotTask({
        feature: "conflict_proposals",
        taskType: "conflict_resolution",
        cwd: args.cwd,
        prompt: args.prompt,
        timeoutMs: args.timeoutMs,
        model: args.model,
        jsonSchema: args.jsonSchema
      });
    },

    async summarizeTerminal(args: {
      cwd: string;
      prompt: string;
      timeoutMs?: number;
      model?: string;
      imagePaths?: string[];
      jsonSchema?: unknown;
      systemPrompt?: string;
      taskType?: Extract<AiTaskType, "terminal_summary" | "session_title" | "session_summary" | "handoff_summary" | "continuity_summary" | "context_compaction">;
      providerAccount?: ProviderTaskAccount;
    }): Promise<ExecuteAiTaskResult> {
      // Every caller hands over the text to read in the prompt, so these run
      // as background utility calls: no tools or plan-mode setup on Claude,
      // standard speed on Codex and Cursor (see `ProviderTaskRunnerArgs.backgroundUtility`),
      // and the model's lowest effort tier.
      return await executeReadOnlyOneShotTask({
        feature: "terminal_summaries",
        taskType: args.taskType ?? "terminal_summary",
        cwd: args.cwd,
        prompt: args.prompt,
        timeoutMs: args.timeoutMs,
        model: args.model,
        imagePaths: args.imagePaths,
        jsonSchema: args.jsonSchema,
        systemPrompt: args.systemPrompt,
        backgroundUtility: true,
        ...(args.providerAccount ? { providerAccount: args.providerAccount } : {}),
      });
    },

    async generateInitialContext(args: {
      cwd: string;
      prompt: string;
      timeoutMs?: number;
      model?: string;
      provider?: AgentProvider;
      reasoningEffort?: string | null;
      jsonSchema?: unknown;
    }): Promise<ExecuteAiTaskResult> {
      return await executeTask({
        feature: "initial_context",
        taskType: "initial_context",
        prompt: args.prompt,
        cwd: args.cwd,
        provider: args.provider,
        timeoutMs: args.timeoutMs,
        model: args.model,
        ...(args.reasoningEffort ? { reasoningEffort: args.reasoningEffort } : {}),
        jsonSchema: args.jsonSchema,
        permissionMode: "read-only",
        oneShot: true
      });
    }
  };
  return service;
}
