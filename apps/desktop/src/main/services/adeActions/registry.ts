import { normalizeCompactionSettings } from "../../../shared/compactionSettings";
import { isProfileProvider } from "../../../shared/providerCapabilities";
import { ACCOUNT_SCOPE_ALL, splitAccountDeviceSettingKey } from "../../../shared/accountSettingsScope";
import {
  askBeforeSettingChange,
  createSettingValuesService,
  type SettingChangeApproval,
  type SettingValuesDeps,
} from "../settings/settingValuesService";
import { CLOUD_DEFAULT_TIER_SETTING_KEY } from "../../../shared/cloudTiers";
import { getProviderMachineSettingsSnapshot, updateProviderMachineSettings } from "../ai/providerMachineSettings";
import type { ProviderMachineSettingsUpdate } from "../../../shared/providerMachineSettings";
import { markFeatureFound } from "../onboarding/featureFound";
import {
  resolveContinueAfterRestart,
  writeSavedContinueAfterRestart,
} from "../../../../../ade-cli/src/services/runtime/continueAfterRestartStore";
import { readSavedUpdateTrack } from "../../../../../ade-cli/src/services/runtime/updateTrackStore";
import { codedError, encodeCodedErrorMessage, isErrnoLikeCode } from "../../../shared/codedError";
import { LaneShareError } from "../../../../../ade-cli/src/services/sync/laneShareError";
import type { LaneShareCaller } from "../../../shared/laneShareRights";
import { stampedAdeVersion } from "../../../../../ade-cli/src/services/remoteMcp/remoteMcpAccount";
import { AdeExpectedError, carryExpected } from "../../../shared/expectedError";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseGitHubIssueCreateInput, parseGitHubIssueUpdate } from "../../../shared/laneGitHubIssue";
import { parseGitHubIssueListState } from "../../../shared/githubIssueList";
import type { IntegrationConnectRequestResult } from "../../../shared/integrationConnect";
import type { AdeCardPayload } from "../../../shared/adeCard";
import type { AgentChatSetFallbackChainArgs } from "../../../shared/chatFallbackChain";
import { readImageFileAsDataUrl } from "../chat/imageAttachmentConverter";
import { createAttachmentPartStore, type AttachmentPartArgs, type AttachmentPartStore } from "../chat/chatAttachmentParts";
import { createHash } from "node:crypto";
import type { AdeRuntime } from "../../../../../ade-cli/src/bootstrap";
import { ingestSceneSnapshot } from "../scenes/sceneSnapshotIngest";
import {
  addOpenCodeOAuthStatusListener,
  cancelOAuth as cancelOpenCodeOAuth,
  clearProviderKey as clearOpenCodeProviderKey,
  listAuthMethods as listOpenCodeAuthMethods,
  setProviderKey as setOpenCodeProviderKey,
  startOAuth as startOpenCodeOAuth,
  type OpenCodeAuthDeps,
} from "../opencode/openCodeAuthService";
import {
  activateOpenCodeAccount,
  connectOpenCodeCloudLogin,
  listOpenCodeAccounts,
  removeOpenCodeAccount,
  renameOpenCodeAccount,
} from "../opencode/openCodeAccounts";
import {
  addPiAuthStatusListener,
  cancelPiLogin,
  listPiLoginProviders,
  startPiLogin,
  submitPiLoginPrompt,
} from "../ai/piAuthService";
import {
  addCursorSdkAuthStatusListener,
  cancelCursorSdkLogin,
  getCursorSdkAuthStatus,
  loginCursorSdk,
  logoutCursorSdk,
} from "../ai/cursorSdkAuth";
import {
  getApiCredentialSummary,
  listApiCredentials,
  removeApiCredential,
  storeApiCredential,
} from "../ai/apiKeyStore";
import type { ApiCredentialStoreArgs } from "../../../shared/types/apiCredentials";
import type { JevDecideRequest } from "../../../shared/types/jev";
import { readTerminalListWatchesArgs, readTerminalUnwatchArgs, readTerminalWatchArgs } from "../../../shared/terminalWatch";
import type {
  AntigravitySignInCancelArgs,
  AntigravitySignInCompleteArgs,
  AntigravitySignInStartArgs,
} from "../../../shared/types/config";
import type {
  AgentCliLoginRefArgs,
  AgentCliLoginStartArgs,
  AgentCliLoginSubmitCodeArgs,
} from "../../../shared/types/agentCliLogin";
import { getLastFetchedAt as getModelsDevLastFetchedAt, refreshNow as refreshModelsDevNow } from "../ai/modelsDevService";
import { noteProviderLoginChanged } from "../ai/providerLoginChanged";
import { requestAgentToolForCatalogRead, requestAgentToolForModels, requestSavedKeyAgentTool } from "../tools/agentToolSignInFetch";
import { buildHarnessLaunchEnv, listHarnessRouteCatalog, probeOpenCodeKeyModelsInBackground } from "../chat/harnessRouteCatalog";
import { testHarnessRoute } from "../chat/harnessRouteTest";
import { resolveHarnessPresetForLaunch } from "../chat/harnessPresetLaunch";
import { prepareHarnessLaunch } from "../chat/harnessLaunchPrepare";
import { isHarnessPresetBody } from "../../../shared/harnessPresets";
import {
  BUILT_IN_BROWSER_ACKNOWLEDGE_REMOTE_REQUEST_METHOD,
  BUILT_IN_BROWSER_DESKTOP_BRIDGE_METHODS,
} from "../../../../../ade-cli/src/services/builtInBrowser/desktopBridgeMethods";
import type { AutomationCapabilities } from "../../../shared/types/config";
import type {
  AutomationManualTriggerRequest,
  AutomationTestCleanupResult,
  AutomationTestPlan,
  AutomationTestRequest,
  AutomationIngressEventRecord,
  AutomationIngressStatus,
  AutomationRun,
  AutomationRunDetail,
  AutomationRunListArgs,
  AutomationRuleSummary,
  AutomationScheduledCleanup,
  AutomationWebhookTestRequest,
  AutomationWebhookEndpoint,
  AutomationWebhookDeliverySummary,
  AutomationWebhookDelivery,
  AutomationWebhookTestResult,
  AutomationSaveDraftRequest,
  AutomationSaveDraftResult,
} from "../../../shared/types/automations";
import {
  CUSTOM_NOTIFICATION_HOURLY_LIMIT,
  customNotificationProblem,
  type AttentionPreferenceScope,
  type AttentionPreferences,
  type AttentionPresence,
} from "../../../shared/types/attention";
import { normalizeCustomNotificationLink } from "../../../shared/customNotificationLink";
import { deriveProjectId } from "../../../../../ade-cli/src/services/projects/projectRegistry";
import { remoteMcpActionHandlers } from "../../../../../ade-cli/src/services/remoteMcp/remoteMcpService";
import { REMOTE_MCP_SETTINGS_PREFIX } from "../../../../../ade-cli/src/services/remoteMcp/remoteMcpAccount";
import { REMOTE_MCP_VAULT_KIND } from "../../../../../ade-cli/src/services/remoteMcp/remoteMcpStore";
import {
  PushRelayNotifyRateLimitedError,
  PushRelayRequestError,
} from "../../../../../ade-cli/src/services/push/pushRelayClient";
import type { ComputerUseOwnerSnapshotArgs } from "../../../shared/types/computerUseArtifacts";
import { buildMacDesktopDomainService } from "../macDesktop/macDesktopActionDomain";
import { buildAndroidDomainService } from "../android/androidActionDomain";
import { normalizeExternalSessionDetailArgs } from "../externalSessions/externalSessionDetail";
import type {
  ChatMentionSuggestArgs,
  ChatMentionSuggestResult,
} from "../../../shared/types/chatMentions";
import { isChatMentionId } from "../../../shared/chatMentions";
import type {
  AdeChatSessionSummaryActionResult,
  AgentChatFileSearchArgs,
  AgentChatFileSearchResult,
  AgentChatGetTurnFileDiffArgs,
  AgentChatLaunchCliArgs,
  AgentChatLaunchCliResult,
  AgentChatParallelLaunchState,
  AgentChatSetParallelLaunchStateArgs,
  AgentChatTurnFileDiff,
  DraftClaimArgs,
  DraftCreateArgs,
  DraftDeleteArgs,
  DraftGetArgs,
  DraftUpdateArgs,
} from "../../../shared/types/chat";
import type { AutomationRule } from "../../../shared/types/config";
import { collectAcpProviderDiagnostics, requireAcpProvider } from "../ai/acpProviderDiagnostics";
import { stripHostOnlyChatMetadata } from "../../../shared/chatAutoResume";
import { areAutomationsEnabledForPackagedState } from "../../../shared/automationAvailability";
import type { LinearIngressStatus } from "../automations/linearIngressService";
import type { AutomationWebhookTriggerConfig } from "../../../shared/types/config";
import {
  buildWebhookAutomationDraft,
  listWebhookAutomations,
  webhookSetupGuide,
  webhookTriggersOf,
  type WebhookAutomationCreateArgs,
  listProjectSecretNames,
  type WebhookSetupGuide,
} from "../automations/webhookAutomationFactory";
import { defaultAutomationChatModelId } from "../automations/automationService";
import type { AutomationWebhookListEntry, SessionAttentionSource } from "../../../shared/types";
import type { ProjectHealthIgnoreArgs, ProjectHealthUnignoreArgs } from "../../../shared/types/projectHealth";
import { isCtoNotesFile, isTrackedAgentCliToolType, normalizeCtoArchiveQuery, normalizeCtoRecallArgs } from "../../../shared/types";
import {
  claimDraft,
  createDraft,
  deleteDraft,
  draftArgsFromPerson,
  getDraft,
  listDrafts,
  updateDraft,
} from "../chat/draftService";
import type {
  AiConfig,
  AcknowledgeLaneDependencyStatusArgs,
  ApplyLaneTemplateArgs,
  GetLaneDependencyStatusArgs,
  LaneDependencyStatus,
  ArchiveAndReclaimLaneArgs,
  DeleteLaneArgs,
  DeleteLaneResult,
  FileChangeEvent,
  LaneEnvInitProgress,
  LaneListSnapshot,
  LanePreviewInfo,
  ListSessionsArgs,
  PtyDisposeArgs,
  ListLanesArgs,
  UpdateSessionMetaArgs,
  ReadTranscriptTailArgs,
  ProxyStatus,
  AiFeatureKey,
  AiSettingsStatus,
  CtoAttentionState,
  CtoNeedsSnapshot,
  CtoRunProjectScanResult,
  CursorCloudServiceTier,
  CtoRefreshContextResult,
  CtoUpdateNotesArgs,
  CtoGetSkillArgs,
  CtoWriteSkillArgs,
  CtoWriteSkillResult,
  CtoDeleteSkillArgs,
  CtoSkillFile,
  CtoMemorySnapshot,
  CtoUndoLearnedArgs,
  CtoUndoLearnedResult,
  CtoArchiveQuery,
  CtoRecallArchivedArgs,
  CtoLinearQuickView,
  LinearConnectionStatus,
} from "../../../shared/types";
import {
  LEGACY_MAX_CHAT_ATTACHMENT_BYTES,
  legacyAttachmentCapMessage,
  maxBase64EncodedLength,
} from "../../../shared/chatAttachmentLimits";
import {
  projectAttachmentsDir,
  stageAttachmentBytes,
  stageAttachmentCopy,
} from "../../../shared/chatAttachmentStagingFs";
import {
  buildLaneEnvTeardown,
  ensureActiveLanePortLease,
  releaseLaneRuntimeResources,
  restoreUnarchivedLaneRuntime,
} from "../lanes/laneRuntimeLifecycle";
import { createArchiveService } from "../archive/archiveService";
import { runLaneEnvironmentSetup, type LaneEnvironmentSetupDeps } from "../lanes/laneEnvironmentSetup";
import {
  acknowledgeLaneDependencyStatus,
  readLaneDependencyStatus,
  type LaneDependencyStatusDeps,
} from "../lanes/laneDependencyStatus";
import {
  parseChatLaunchArgs,
  parseChatLaunchCompleteClientArgs,
  parseChatLaunchIdArgs,
  parseChatLaunchQueueMessageArgs,
} from "../chat/chatLaunchArgs";
import { resolveLaneOverlayContext } from "../lanes/laneOverlayContext";
import { hideLaneTemplateSecrets } from "../lanes/laneTemplateSecrets";
import { appendDiffTruncationNotice, MAX_DIFF_SIDE_TEXT_BYTES } from "../diffs/diffService";
import { isPathInside } from "../shared/pathCompare";
import { getMachineProviderInstanceStore, resolveChatInstanceId } from "../../../../../ade-cli/src/services/providerInstances/providerInstanceStore";
import { isProviderInstanceProvider } from "../../../shared/types/providerInstances";
import { buildUsageLimitsReport } from "../../../shared/usageLimitsReport";
import { runGit } from "../git/git";
// The turn diff is shared with the local ipcMain handler; see chat/turnFileDiff.ts.
export { getTurnFileDiffFromGit } from "../chat/turnFileDiff";
import { getTurnFileDiffFromGit } from "../chat/turnFileDiff";
import { buildComputerUseOwnerSnapshot } from "../computerUse/controlPlane";
import { buildLaneListSnapshots } from "../lanes/laneListSnapshotService";
import { getErrorMessage, isRecord, nowIso, resolveWithinAllowedRoots } from "../shared/utils";
import { redactOutgoingChatText } from "../../utils/redaction";
import {
  createRemoteWorkCopyService,
  isRemoteWorkCopyInUse,
  listMachineRemoteWorkCopies,
  measureRemoteWorkCopy,
} from "../remoteWork/remoteWorkCopyService";
import type { RemoteWorkCopyListing } from "../../../shared/types/remoteWork";
import { machineStatsReader } from "../machineStats/machineStatsService";
import { memoryPressureReader } from "../machineStats/memoryPressure";
import { readMemoryHogs, stopProcessGroup } from "../machineStats/memoryHogs";
import { parseForeignCallerSessionId } from "../../../shared/runtimeClientNames";
import { parseLinearGraphQLInput } from "../cto/linearGraphQLInput";
import type { CtoMemoryTags } from "../cto/ctoMemoryService";
import type { CtoAccountCopyStatus, CtoAdoptAccountCopyArgs, CtoAdoptAccountCopyResult } from "../../../shared/ctoAccountCopy";
import { launchAgentChatCli } from "../chat/agentChatCliLaunch";
import { getSourceFaviconService, type ResolveSourceFaviconsArgs } from "../chat/sourceFaviconService";
import { resolveSmartLinkImage } from "../chat/smartLinkPreviewService";
import { assertCursorCloudRenameAllowed } from "../../../shared/cursorCloudNaming";
import { deleteSessionRowWithRuntimeCleanup } from "../sessions/deleteTerminalSession";
import { getMachineProviderLoginRunner } from "../providerAccounts/machineProviderLoginRunner";
import { refreshProviderAccounts } from "../providerAccounts/refreshProviderAccounts";
import { removeProviderAccount, signOutProviderAccount } from "../providerAccounts/signOutProviderAccount";
import { settleTerminalSession } from "../sessions/settleTerminalSession";
import {
  getSessionLifecycleSettings,
  setSessionLifecycleSettings,
} from "../sessions/sessionLifecycleSettings";
import {
  getSessionWithChatProjection,
  isChatToolType,
  listSessionsWithChatProjection,
} from "../sessions/chatSessionProjection";
import { createAccountActionDomainService } from "../../../../../ade-cli/src/services/account/accountAuthService";
import { createProxyActionDomainService } from "../../../../../ade-cli/src/services/proxy/proxyService";
import {
  captureSecretRequestedAnalytics,
  captureAgentCardAnalytics,
  captureNotificationSentAnalytics,
  captureWebhookUrlCreatedAnalytics,
  capturePasswordsAnalytics,
  captureGhAccountSharingAnalytics,
  captureAutomationTestAnalytics,
  captureProviderAccountSettingsChange,
  providerAccountAnalyticsCapture,
} from "../analytics/featureProductAnalytics";

// The names themselves live in `./domains`, which has no imports, so consumers
// that need only the vocabulary (the analytics policy) do not have to load this
// module's whole service graph to get it. Re-exported here because this is
// where every existing caller looks for them.
import type { AdeActionDomain } from "./domains";
import { ADE_ACTION_ALLOWLIST, isAutomationAllowedAdeAction } from "./actionPolicy";
import type { AutomationAdeActionRegistry } from "../automations/automationService";
import { accountRepoScopeKey } from "../../../shared/accountSettingsScope";
import { repositoryKeysOnThisComputer } from "../../../../../ade-cli/src/services/projects/accountProjectAliases";
import { createDesktopProjectNames, projectNamesOnThisComputer } from "../projects/desktopProjectNames";
import { readGitOriginUrl } from "../projects/recentProjectSummary";
import { BOT_SETTING_SCOPE, ctoBotIdFor, ctoBotScopeFor, parseBotRows } from "../../../shared/botRegistry";
import { isBotId, type BotRegistryChange, type BotRegistryParse } from "../../../shared/types/bots";
import {
  assertProjectCtoScout,
  botRegistryChangeNeedsRegistry,
  botRegistryRowsOf,
  isBotDeleteWrite,
  planBotRegistryChange,
  readBotRegistryChange,
  readBotRegistryWrite,
} from "../bots/botRegistryWrites";
import { ctoHomeKeys, readCtoHomeAcross, settleCtoHome } from "../cto/ctoHomeAcrossAddresses";
import { CTO_HOME_SETTING_KEY, isCtoHomeMachineRecord, type CtoHomeMachineRecord } from "../../../shared/ctoHomeMachine";
import {
  asActionRecord,
  optionalNonEmptyString,
  readBranchDriftResolution,
  readChatHistoryActionArgs,
  readCloudStartBranchArgs,
  readObjectActionArg,
  readOptionalIntegerActionField,
  readRuntimeFileWatchSenderId,
  readSessionIdList,
  readSettleOverride,
  readStringActionArg,
  readWakeReason,
  requireCloudAgentProvider,
  requireNonEmptyString,
  requireSnoozeDeadline,
  toRuntimeFileWatchArgs,
} from "./actionArgs";
import { createSessionBoardMoveActions } from "./sessionBoardMove";
import { noteSessionInputOrigin } from "../chat/sessionInputOrigins";
import { answerProjectSecretRequestWithSaved, requestProjectSecretFromUser } from "../secrets/projectSecretRequest";
import { runWithSecrets } from "../secrets/secretExec";
import { buildPasswordsDomainService } from "../passwords/passwordsDomain";
import { buildMessagesDomain, type MessagesBridge } from "../messagesIntegration/messagesDomain";
import { createComposioAccountClient } from "../../../shared/composioAccountClient";
import { buildComposioAppsDomain } from "../composio/composioAppsDomain";
import { readComposioActiveCache, writeComposioActiveCache } from "../composio/composioAppsCache";
import { createMacAppsService } from "../macApps/macAppsService";
import { buildMacAppsDomain } from "../macApps/macAppsDomain";
import { getOrCreateLocalAccountMachineIdentity } from "../account/localMachineIdentity";
import { buildIntegrationConnectAdapters } from "../integrations/integrationConnectAdapters";
import { buildProviderLoginsDomainService } from "../providerLogins/providerLoginActions";
import { noteCloudComputerMade, observeCloudComputerLists, observeCloudComputerMakes } from "../providerLogins/providerLoginCloudComputers";
import { ADE_CLOUD_HOME_UNAVAILABLE } from "../../../shared/automationCloud";
import { CloudPhoneError, createCloudPhoneService, type CloudPhoneService } from "../adeCloud/cloudPhoneService";
import { cloudPhoneCallerChat } from "../adeCloud/cloudPhoneRun";
import { captureError, markReportedToSentry } from "../../../shared/sentry/capture";
import { CLOUD_ACCESS_REFUSED } from "../adeCloud/cloudProvider";
import { CLOUD_MACHINE_KEY_METADATA } from "../../../shared/cloudMachineOfInstance";
import { cloudAccessDepsFor, cloudAccessEnabled, cloudNoProviderSentence, cloudServerFor, cloudVaultFromStore, getCloudProvider, requireCloudProvider, type CloudAccessDeps } from "../adeCloud/cloudAccess";
import type { CloudSavedChatList, CloudSavedChatPage } from "../../../shared/cloudSavedChats";
import type { CloudSignInVaults } from "../adeCloud/cloudSignInStore";
import { buildCloudSignInActions } from "../adeCloud/cloudSignInActions";
import { claudePassVaultFromStore } from "../adeCloud/claudePassStore";
import { MCP_SERVERS_SETTING_KEY } from "../../../shared/mcpRegistry";
import { desktopMachineVaultService } from "../adeCloud/cloudVaultItems";
import { buildCloudAgentActionsBundle, CloudDeclined, type CloudApproval } from "../adeCloud/cloudAgentActions";
import { isCloudPhoneDevice, type CloudPhoneDevice } from "../../../shared/cloudPhone";
import { createCloudLaneAccount } from "../adeCloud/cloudLaneAccount";
import { cloudDiskGrowHost } from "../adeCloud/cloudDiskGrowHost";
import type { KeptLaneRestoreProject } from "../../../../../ade-cli/src/services/cloudChats/keptLaneRestore";
import { pickKeptLaneRestoreArgs, type CloudKeptLaneRestorePreview, type CloudKeptLaneRestoreRecord } from "../../../shared/cloudKeptLaneRestore";
import { createCloudBrainMaker, type CloudBrainMaker, type CloudBrainMakerBase } from "../adeCloud/cloudBrainMaker";
import {
  cloudLaneLaunchRecordsDir,
  cloudLaneLaunchTransportSet,
  createCloudLaneLaunchBrainHost,
  hasCloudLaneLaunchRecords,
  type CloudLaneLaunchBrainHost,
} from "../adeCloud/cloudLaneLaunchBrainHost";
import { accountAppConnection, cloudGitPreflight } from "../adeCloud/cloudGitCredential";
import { approveSignInLink, findHeadlessChromium } from "../../../../../ade-cli/src/services/account/cloudHeadlessApproval";
import { createCloudMachines } from "../adeCloud/cloudMachines";
import { CLOUD_AGENT_LIMITS_VAULT_KEY, createCloudAgentLimitsStore } from "../adeCloud/cloudSleep";
import { createCloudApiClient } from "../../../shared/cloudApiClient";
import { AccountMachineDirectoryService } from "../../../../../ade-cli/src/services/account/accountMachineDirectoryService";
import { getSharedAccountAttestationConfig, getSharedAccountDirectoryBaseUrl } from "../../../../../ade-cli/src/services/account/sharedAccountAuthService";
import { EncryptedFileCredentialStore } from "../../../../../ade-cli/src/services/credentials/credentialStore";
import { listIntegrationConnections, requestIntegrationConnect } from "../integrations/integrationConnectRequest";
import { createMcpRegistryService } from "../mcp/mcpRegistryService";
import { scanProviderMcpConfigs } from "../mcp/mcpProviderConfigScan";
import { listMcpRegistry, mcpRegistryVaultFromStore, requestMcpServer, requestMcpServerRemoval, type McpServerRequestDeps } from "../mcp/mcpServerRequest";
import { resolveMachineAdeLayout } from "../../../../../ade-cli/src/services/projects/machineLayout";
import { readLocalDeviceId } from "../mcp/mcpRegistryCache";
import { machineSecretTempFiles } from "../secrets/secretTempFiles";
import { isClaudePromptCacheTtl } from "../../../shared/claudePromptCache";
import { BRAND } from "../../../shared/brand";
import { resolveAdeLayout } from "../../../shared/adeLayout";

export { ADE_ACTION_DOMAIN_NAMES } from "./domains";
export type { AdeActionDomain } from "./domains";

/* Policy (who may call what) and the documented input shapes both live in
   siblings now: they are pure data with no runtime dependency, and 1,200 lines
   of table in the middle of the registry buried the wiring it exists for.
   The gate's PREDICATES moved with the tables they read, for the same reason.
   Re-exported here so every existing call site keeps its import. */
export {
  ADE_ACTION_ALLOWLIST,
  ADE_ACTION_CTO_ONLY,
  callerHasRoleAtLeast,
  isAllowedAdeAction,
  isAutomationAllowedAdeAction,
  isCtoOnlyAdeAction,
  isSecretBearingAdeAction,
  isUserOnlyAdeAction,
  listAllowedAdeActionNames,
  scopeAccountStatusForRole,
  botsCallRefusal,
  BOTS_CALL_READ_METHODS,
  BOTS_CALL_PERSON_ONLY_METHODS,
} from "./actionPolicy";
export type { AdeActionRole, BotsCallCaller, CtoOnlyRule } from "./actionPolicy";
export {
  getAdeActionInputContract,
} from "./actionInputContracts";
export type { AdeActionInputContract } from "./actionInputContracts";

/* The `unknown -> typed` argument readers moved to `./actionArgs` with the two
   that were already there — one answer to "how does an action read its input",
   rather than a boundary drawn around whichever two a sibling happened to need.
   Not re-exported: nothing outside this file ever imported them (they were
   module-private here), and a pass-through would be a second import path for
   values that already have one. */

/* The Work-board drag lives in `./sessionBoardMove`: it owns module-level
   mutable state with live timers, which does not belong inside a registry of
   stateless domain services. Only the two names callers reach for through the
   registry are re-exported — the sync command table's builder and the quit
   drain `main.ts` runs. Everything else (the texts, the staging-map test seams,
   the move-target vocabulary) is imported from `./sessionBoardMove` or
   `shared/types/chat` directly, and a pass-through here would be a second
   import path for values that already have one. */
export { createSessionBoardMoveActions, flushStagedBoardMoves } from "./sessionBoardMove";

/**
 * Caller-supplied chat metadata, minus the keys only the host may set.
 *
 * `scheduledWake` and `usageLimitResume: "manual"` each exempt their message
 * from the auto-resume cancel sweep. That exemption is the host telling itself
 * "I already dealt with the row"; an action caller saying it is just a message
 * that leaves the chat's resume armed through real activity, to fire
 * unattended later. The host's own paths build their metadata internally and
 * never come through here.
 */
function withoutHostOnlyChatMetadata(
  record: Record<string, unknown>,
): Record<string, unknown> {
  const metadata = record.metadata;
  if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) return record;
  const { metadata: _hostOnlyStripped, ...rest } = record;
  const stripped = stripHostOnlyChatMetadata(metadata as Record<string, unknown>);
  return stripped ? { ...rest, metadata: stripped } : rest;
}

type AutomationsDomainService = {
  list(): AutomationRuleSummary[];
  get(args: { id: string }): AutomationRule | null;
  saveRule(args: AutomationSaveDraftRequest): Promise<AutomationSaveDraftResult>;
  deleteRule(args: { id: string }): AutomationRuleSummary[];
  toggleRule(args: { id: string; enabled: boolean }): AutomationRuleSummary[];
  setRunOn(args: { id: string; deviceId?: string | null; name?: string | null; cloud?: boolean }): Promise<AutomationRuleSummary[]>;
  triggerManually(args: AutomationManualTriggerRequest): Promise<AutomationRun>;
  planTest(args: AutomationTestRequest): Promise<AutomationTestPlan>;
  runTest(args: AutomationTestRequest): Promise<AutomationRun>;
  cleanUpTestRun(args: { runId: string }): Promise<AutomationTestCleanupResult>;
  getHistory(args: { id: string; limit?: number }): AutomationRun[];
  listRuns(args?: AutomationRunListArgs): AutomationRun[];
  getRunDetail(args: { runId: string }): Promise<AutomationRunDetail | null>;
  getIngressStatus(): AutomationIngressStatus;
  getCapabilities(): AutomationCapabilities;
  startIngress(): Promise<AutomationIngressStatus>;
  refreshWebhookGatewayStatus(): Promise<AutomationIngressStatus["webhookGateway"]>;
  setWebhookGatewayPublicUrl(args?: { publicUrl?: string | null }): Promise<AutomationIngressStatus["webhookGateway"]>;
  listIngressEvents(args?: { limit?: number }): AutomationIngressEventRecord[];
  listScheduledCleanups(): AutomationScheduledCleanup[];
  cancelScheduledCleanup(args: { id: string }): boolean;
  linearIngressGetStatus(): LinearIngressStatus;
  linearIngressSetup(): Promise<LinearIngressStatus>;
  linearIngressTeardown(): Promise<LinearIngressStatus>;
  linearIngressPollNow(): Promise<LinearIngressStatus>;
  webhookCreateEndpoint(args?: { label?: string | null }): Promise<AutomationWebhookEndpoint>;
  webhookGetEndpoint(args: { hookId: string }): Promise<AutomationWebhookEndpoint>;
  webhookRotateEndpoint(args: { hookId: string }): Promise<AutomationWebhookEndpoint>;
  webhookListDeliveries(args: { hookId: string; limit?: number }): AutomationWebhookDeliverySummary[];
  webhookGetDelivery(args: { id: string }): AutomationWebhookDelivery | null;
  webhookReplayDelivery(args: { id: string }): Promise<AutomationWebhookDeliverySummary | null>;
  webhookSendTest(args: AutomationWebhookTestRequest & { config?: AutomationWebhookTriggerConfig | null }): Promise<AutomationWebhookTestResult>;
  webhookCreateAutomation(args: WebhookAutomationCreateArgs & { callerChatSessionId?: string | null }): Promise<{
    rule: AutomationRuleSummary | null;
    hookId: string;
    setup: WebhookSetupGuide;
  }>;
  webhookList(): Promise<AutomationWebhookListEntry[]>;
  webhookRetire(args: { hookId: string }): Promise<{ hookId: string; retired: boolean; stillUsedBy: string[] }>;
};

function requireWebhooks(runtime: AdeRuntime) {
  if (!runtime.automationIngressService) throw new Error("Automation ingress service is not available.");
  return runtime.automationIngressService.webhooks;
}

/** ADE Cloud as a rule's home needs the account to have it: refused here, as the editor hides the choice. */
async function requireAdeCloudHome(runtime: AdeRuntime): Promise<void> {
  if (!(await cloudAccessEnabled(cloudAccessDeps(runtime)))) throw new Error(ADE_CLOUD_HOME_UNAVAILABLE);
}

function buildAutomationsDomainService(runtime: AdeRuntime): AutomationsDomainService | null {
  const automationService = runtime.automationService;
  const plannerService = runtime.automationPlannerService;
  const projectConfigService = runtime.projectConfigService;
  if (!automationService || !plannerService || !projectConfigService) return null;
  return {
    list: () => automationService.list(),
    get: ({ id }) => {
      const trimmed = id?.trim();
      if (!trimmed) return null;
      return projectConfigService.get().effective.automations.find((r) => r.id === trimmed) ?? null;
    },
    saveRule: async (args) => {
      if (args?.draft?.home === "ade-cloud") await requireAdeCloudHome(runtime);
      return plannerService.saveDraft(args);
    },
    deleteRule: ({ id }) => automationService.deleteRule({ id }),
    toggleRule: ({ id, enabled }) => automationService.toggle({ id, enabled }),
    setRunOn: async (args) => {
      if (args?.cloud) await requireAdeCloudHome(runtime);
      return automationService.setRunOn(args);
    },
    triggerManually: (args) => automationService.triggerManually(args),
    planTest: (args) => automationService.planTest(args),
    runTest: async (args) => {
      const mode = args?.mode === "live" ? "live" : "safe";
      try {
        const run = await automationService.runTest(args);
        captureAutomationTestAnalytics({ analytics: runtime.productAnalyticsService, surface: "api", mode, outcome: "completed" });
        return run;
      } catch (error) {
        captureAutomationTestAnalytics({ analytics: runtime.productAnalyticsService, surface: "api", mode, outcome: "failed" });
        throw error;
      }
    },
    cleanUpTestRun: (args) => automationService.cleanUpTestRun(args),
    getHistory: (args) => automationService.getHistory(args),
    listRuns: (args = {}) => automationService.listRuns(args),
    getRunDetail: ({ runId }) => automationService.getRunDetail({ runId }),
    getIngressStatus: () => automationService.getIngressStatus(),
    getCapabilities: () => automationService.getCapabilities(),
    startIngress: async () => {
      if (!runtime.automationIngressService) throw new Error("Automation ingress service is not available.");
      await runtime.automationIngressService.start();
      return automationService.getIngressStatus();
    },
    refreshWebhookGatewayStatus: () => automationService.refreshWebhookGatewayStatus(),
    setWebhookGatewayPublicUrl: (args = {}) => automationService.setWebhookGatewayPublicUrl(args),
    listIngressEvents: (args = {}) => automationService.listIngressEvents(args.limit),
    listScheduledCleanups: () => automationService.listScheduledCleanups(),
    cancelScheduledCleanup: ({ id }) => automationService.cancelScheduledCleanup(id),
    linearIngressGetStatus: () => requireLinearIngress(runtime).getStatus(),
    linearIngressSetup: () => requireLinearIngress(runtime).setup(),
    linearIngressTeardown: () => requireLinearIngress(runtime).teardown(),
    linearIngressPollNow: async () => {
      const service = requireLinearIngress(runtime);
      await service.pollNow();
      return service.getStatus();
    },
    webhookCreateEndpoint: async (args = {}) => {
      const endpoint = await requireWebhooks(runtime).createEndpoint(args);
      captureWebhookUrlCreatedAnalytics({ analytics: runtime.productAnalyticsService, surface: "api" });
      return endpoint;
    },
    webhookGetEndpoint: (args) => requireWebhooks(runtime).getEndpoint(args),
    webhookRotateEndpoint: (args) => requireWebhooks(runtime).rotateEndpoint(args),
    webhookListDeliveries: (args) => requireWebhooks(runtime).listDeliveries(args),
    webhookGetDelivery: (args) => requireWebhooks(runtime).getDelivery(args),
    webhookReplayDelivery: (args) => requireWebhooks(runtime).replayDelivery(args),
    webhookSendTest: (args) => requireWebhooks(runtime).sendTest(args),
    webhookCreateAutomation: async (args) => {
      const webhooks = requireWebhooks(runtime);
      const endpoint = await webhooks.createEndpoint({ label: args.name ?? null });
      captureWebhookUrlCreatedAnalytics({ analytics: runtime.productAnalyticsService, surface: "api" });
      const draft = buildWebhookAutomationDraft({
        ...args,
        // A chat creating the rule is its origin; "this chat" is the caller's own chat.
        originChatSessionId: args.originChatSessionId ?? args.callerChatSessionId ?? null,
        hookId: endpoint.hookId,
        // The same default a new automation gets in the builder.
        defaultModelId: defaultAutomationChatModelId(),
      });
      let saved: AutomationSaveDraftResult;
      try {
        saved = plannerService.saveDraft({ draft, confirmations: args.confirmations ?? [] });
      } catch (error) {
        // Nothing saved: the URL must not linger as an orphan.
        await webhooks.retireEndpoint(endpoint.hookId).catch(() => false);
        const message = error instanceof Error ? error.message : String(error);
        throw new Error(`The webhook automation was not saved: ${message}`);
      }
      // The rule and URL exist from here on, so describing them must not fail
      // the call: a retry would make a second of each. The URL read back falls
      // back to the one just made, and the trigger to the draft's.
      const trigger = webhookTriggersOf(saved.rule)[0] ?? webhookTriggersOf(draft)[0]!;
      const secretName = trigger.signature?.secretName ?? null;
      return {
        rule: automationService.list().find((rule) => rule.id === saved.rule!.id) ?? null,
        hookId: endpoint.hookId,
        setup: webhookSetupGuide({
          endpoint: await webhooks.getEndpoint({ hookId: endpoint.hookId }).catch(() => endpoint),
          trigger,
          secretSaved: Boolean(secretName && listProjectSecretNames(runtime.projectSecretService).has(secretName)),
        }),
      };
    },
    webhookList: async () => {
      const webhooks = requireWebhooks(runtime);
      return await listWebhookAutomations({
        rules: automationService.list(),
        webhooks,
        projectSecrets: runtime.projectSecretService,
      });
    },
    webhookRetire: async ({ hookId }) => {
      const id = hookId?.trim();
      if (!id) throw new Error("hookId is required (wh-…).");
      const stillUsedBy = automationService.list()
        .filter((rule) => webhookTriggersOf(rule).some((trigger) => trigger.hookId === id))
        .map((rule) => rule.name);
      if (stillUsedBy.length) {
        throw new Error(`Still used by ${stillUsedBy.join(", ")}. Delete or change that automation first; deleting it retires the URL.`);
      }
      return { hookId: id, retired: await requireWebhooks(runtime).retireEndpoint(id), stillUsedBy };
    },
  };
}

function requireLinearIngress(runtime: AdeRuntime): NonNullable<AdeRuntime["linearIngressService"]> {
  const service = runtime.linearIngressService;
  if (!service) throw new Error("Linear ingress is not available on this runtime.");
  return service;
}

type IssueDomainService = {
  addComment(args: { owner?: string; name?: string; number: number; body: string }): Promise<unknown>;
  setLabels(args: { owner?: string; name?: string; number: number; labels: string[] }): Promise<unknown>;
  close(args: { owner?: string; name?: string; number: number; reason?: "completed" | "not_planned" }): Promise<unknown>;
  reopen(args: { owner?: string; name?: string; number: number }): Promise<unknown>;
  assign(args: { owner?: string; name?: string; number: number; assignees: string[] }): Promise<unknown>;
  setTitle(args: { owner?: string; name?: string; number: number; title: string }): Promise<unknown>;
};

function buildIssueDomainService(runtime: AdeRuntime): IssueDomainService | null {
  const githubService = runtime.githubService;
  if (!githubService) return null;

  const resolveRepo = async (owner?: string, name?: string): Promise<{ owner: string; name: string }> => {
    if (owner && name) return { owner, name };
    const repo = await githubService.detectRepo();
    if (!repo) throw new Error("Unable to detect GitHub repo; pass owner/name explicitly.");
    return { owner: repo.owner, name: repo.name };
  };

  return {
    addComment: async ({ owner, name, number, body }) => {
      const repo = await resolveRepo(owner, name);
      return githubService.addIssueComment(repo.owner, repo.name, number, body);
    },
    setLabels: async ({ owner, name, number, labels }) => {
      const repo = await resolveRepo(owner, name);
      return githubService.setIssueLabels(repo.owner, repo.name, number, labels);
    },
    close: async ({ owner, name, number, reason }) => {
      const repo = await resolveRepo(owner, name);
      return githubService.closeIssue(repo.owner, repo.name, number, reason);
    },
    reopen: async ({ owner, name, number }) => {
      const repo = await resolveRepo(owner, name);
      return githubService.reopenIssue(repo.owner, repo.name, number);
    },
    assign: async ({ owner, name, number, assignees }) => {
      const repo = await resolveRepo(owner, name);
      return githubService.assignIssue(repo.owner, repo.name, number, assignees);
    },
    setTitle: async ({ owner, name, number, title }) => {
      const repo = await resolveRepo(owner, name);
      return githubService.setIssueTitle(repo.owner, repo.name, number, title);
    },
  };
}

type OpaqueService = Record<string, unknown>;

/**
 * What the account-level domains read from a runtime. A project runtime is
 * one; a brain with no project builds one over the machine's account stores
 * (buildMachineAccountDomainServices).
 */
export type AccountDomainRuntime = Pick<AdeRuntime, "logger">
  & Partial<Pick<AdeRuntime, "accountAuthService" | "accountVaultStore" | "accountSettingsStore" | "agentChatService" | "builtInBrowserService" | "getCloudDesktop" | "productAnalyticsService" | "passwordService" | "laneService" | "sessionService" | "projectScoutId" | "projectId">>
  & { projectRoot?: string | null };

function toService(value: unknown): OpaqueService | null {
  return (value ?? null) as OpaqueService | null;
}

const ADE_MCP_ACCOUNT_ROWS_REFUSED =
  `${BRAND.NAME} MCP's own account data (its connections, account secret and computers) is managed in Settings → ${BRAND.NAME} MCP, not through actions.`;

/**
 * The account vault without ADE MCP's rows. They hold the connections' token
 * hashes and the account secret: a caller that could write one could mint
 * itself a permanent token, and one that could read the secret could answer
 * for the account. Refused for every caller, Settings included; the remote
 * MCP service reads and writes them in-process (remoteMcpShared.ts), never
 * through this domain.
 */
function vaultWriteWireAnswer(answer: "queued" | "stale" | "refused"): boolean | "stale" {
  return answer === "stale" ? "stale" : answer === "queued";
}

function buildAccountVaultDomainService(runtime: AccountDomainRuntime): OpaqueService | null {
  const store = runtime.accountVaultStore;
  if (!store) return null;
  const guard = (kind: unknown): void => {
    if (kind === REMOTE_MCP_VAULT_KIND) throw new AdeExpectedError(ADE_MCP_ACCOUNT_ROWS_REFUSED, "user");
  };
  type Store = typeof store;
  return {
    list: (scope?: string) => store.list(scope).filter((row) => row.kind !== REMOTE_MCP_VAULT_KIND),
    get: (...args: Parameters<Store["get"]>) => {
      guard(args[1]);
      return store.get(...args);
    },
    // `true`, `false` (refused), or `"stale"` when the write named a revision
    // the item no longer has; the desktop bridge reads all three.
    set: (...args: Parameters<Store["trySet"]>) => {
      guard(args[1]);
      return vaultWriteWireAnswer(store.trySet(...args));
    },
    remove: (...args: Parameters<Store["tryRemove"]>) => {
      guard(args[1]);
      return vaultWriteWireAnswer(store.tryRemove(...args));
    },
    sync: (...args: Parameters<Store["sync"]>) => store.sync(...args),
    pendingKeys: (...args: Parameters<Store["pendingKeys"]>) => {
      guard(args[1]);
      return store.pendingKeys(...args);
    },
  };
}

/**
 * The account settings without writes to ADE MCP's keys (`ade_mcp.*`): its
 * on/off switch and each computer's entry, whose endpoint key says where the
 * account's calls go. Reads stay. The remote MCP service writes them
 * in-process, never through this domain.
 */
function buildAccountSettingsDomainService(runtime: Partial<Pick<AdeRuntime, "accountSettingsStore">>): OpaqueService | null {
  const store = runtime.accountSettingsStore;
  if (!store) return null;
  const guard = (key: unknown): void => {
    if (typeof key === "string" && (splitAccountDeviceSettingKey(key)?.key ?? key).startsWith(REMOTE_MCP_SETTINGS_PREFIX)) {
      throw new AdeExpectedError(ADE_MCP_ACCOUNT_ROWS_REFUSED, "user");
    }
  };
  type Store = typeof store;
  return {
    list: (...args: Parameters<Store["list"]>) => store.list(...args),
    deletedKeys: (...args: Parameters<Store["deletedKeys"]>) => store.deletedKeys(...args),
    get: (...args: Parameters<Store["get"]>) => store.get(...args),
    set: (...args: Parameters<Store["set"]>) => {
      const [scope, key] = args;
      guard(key);
      if (scope === "all" && key === MCP_SERVERS_SETTING_KEY && store.hasRelay()
        && store.get(scope, key) === undefined && !store.health().lastSyncedAt) {
        // The caller composed a replacement from an empty cache. If the first
        // pull finds anything, the caller must rebuild its edit from that list.
        return store.sync().then((result) => {
          if (result !== "ready" || store.get(scope, key) !== undefined) {
            throw new AdeExpectedError(`Check the MCP server list again before saving. ${BRAND.NAME} needs the latest list from your account.`, "user");
          }
          return store.set(...args);
        });
      }
      return store.set(...args);
    },
    remove: (...args: Parameters<Store["remove"]>) => {
      guard(args[1]);
      return store.remove(...args);
    },
    sync: () => store.sync(),
  };
}

function buildProxyDomainService(runtime: AdeRuntime): OpaqueService | null {
  const proxyService = runtime.getProxyService?.() ?? runtime.proxyService;
  return proxyService ? toService(createProxyActionDomainService(proxyService)) : null;
}

/**
 * ADE MCP for Settings. Every write is user-only (the desktop), so an
 * agent can neither read nor grant it; `ade mcp` reaches the same service
 * through the machine method `remoteMcp.call`.
 */
function buildRemoteMcpDomainService(runtime: AdeRuntime): OpaqueService | null {
  const service = runtime.remoteMcpService;
  if (!service) return null;
  const handlers = remoteMcpActionHandlers(service, "desktop");
  return Object.fromEntries(
    Object.entries(handlers).map(([action, handler]) => [action, (args?: Record<string, unknown>) => handler(args ?? {})]),
  );
}

/**
 * Lane sharing, the owner's side (lanes on THIS machine). A renderer call for
 * a lane on another machine passes that machine's pin, so it runs there.
 */
/**
 * The lane share services throw `LaneShareError` with a `code`. Error fields
 * do not cross IPC, so the code goes in the message (`code: sentence`), where
 * `parseCodedErrorMessage` reads it.
 */
async function withLaneShareErrorCode<T>(call: () => Promise<T>): Promise<T> {
  try {
    return await call();
  } catch (error) {
    if (error instanceof LaneShareError) {
      // Keeps the "expected" mark of an unreachable account directory.
      throw carryExpected(error, codedError(encodeCodedErrorMessage(error.wireCode, error.message), error.wireCode));
    }
    throw error;
  }
}

/**
 * Who calls a `lane_share` action. `callerClass` is set by the host's RPC
 * server from its own session (`run_ade_action` drops any value the caller
 * sent, and refuses positional arguments for this domain), so here it is
 * the host's word. Anything but exactly "person" is an agent: a route that
 * does not set it can never act as the person. Automations never reach this
 * domain (`isAutomationAllowedAdeAction`).
 */
export function laneShareCallerOf(args: Record<string, unknown> | undefined): LaneShareCaller {
  return args?.callerClass === "person" ? "person" : "agent";
}

function buildLaneShareDomainService(runtime: AdeRuntime): OpaqueService | null {
  const sync = runtime.syncService;
  const service = typeof sync?.getLaneShareService === "function" ? sync.getLaneShareService() : null;
  if (!service) return null;
  return {
    create: (args?: Record<string, unknown>) => withLaneShareErrorCode(() => service.create({
      laneId: args?.laneId,
      receiverEmail: args?.receiverEmail,
      rights: args?.rights,
      endsAt: args?.endsAt,
      confirmHighRisk: args?.confirmHighRisk,
    }, laneShareCallerOf(args))),
    list: (args?: Record<string, unknown>) => withLaneShareErrorCode(() => service.list({ scope: args?.scope })),
    updateRights: (args?: Record<string, unknown>) => withLaneShareErrorCode(() => service.updateRights({
      grantId: args?.grantId,
      rights: args?.rights,
      endsAt: args?.endsAt,
      confirmHighRisk: args?.confirmHighRisk,
    }, laneShareCallerOf(args))),
    revoke: (args?: Record<string, unknown>) => withLaneShareErrorCode(() => service.revoke({
      grantId: args?.grantId,
      laneId: args?.laneId,
      receiverEmail: args?.receiverEmail,
    }, laneShareCallerOf(args))),
    resendInvite: (args?: Record<string, unknown>) => withLaneShareErrorCode(() => service.resendInvite({ grantId: args?.grantId }, laneShareCallerOf(args))),
    listReceived: (args?: Record<string, unknown>) => withLaneShareErrorCode(() => service.listReceived(laneShareCallerOf(args))),
    leave: (args?: Record<string, unknown>) => withLaneShareErrorCode(() => service.leave({ grantId: args?.grantId }, laneShareCallerOf(args))),
    ...buildLaneShareMoveActions(sync),
  };
}

/**
 * Moving a chat to or from the other person of a share (`laneShareMoveService.ts`).
 * The host part (`moveStart`, `moveRespond`, `moveCancel`, `moveList`) runs on
 * the machine of the shared lane. The `moveReceive*` and `movePack*` parts run
 * on the guest's own machine, through its pin. All are user-only.
 */
function buildLaneShareMoveActions(sync: AdeRuntime["syncService"]): Record<string, (args?: Record<string, unknown>) => Promise<unknown>> {
  const moves = typeof sync?.getLaneShareMoveService === "function" ? sync.getLaneShareMoveService() : null;
  if (!moves) return {};
  const run = <T>(call: () => T | Promise<T>) => withLaneShareErrorCode(async () => await call());
  return {
    moveStart: (args) => run(() => moves.start({ grantId: args?.grantId, sessionId: args?.sessionId })),
    moveRespond: (args) => run(() => moves.respond({
      moveId: args?.moveId,
      accept: args?.accept,
      rights: args?.rights,
      endsAt: args?.endsAt,
      confirmHighRisk: args?.confirmHighRisk,
    })),
    moveCancel: (args) => run(() => moves.cancel({ moveId: args?.moveId })),
    moveList: () => run(() => moves.list()),
    moveReceivePrepare: (args) => run(() => moves.receivePrepare({
      moveId: args?.moveId,
      grantId: args?.grantId,
      repoKey: args?.repoKey,
      modelHint: args?.modelHint,
      expiresAt: args?.expiresAt,
    })),
    moveReceiveBegin: (args) => run(() => moves.receiveBegin({ moveId: args?.moveId, grantId: args?.grantId, payload: args?.payload })),
    moveReceiveChunk: (args) => run(() => moves.receiveChunk({
      moveId: args?.moveId,
      grantId: args?.grantId,
      index: args?.index,
      data: args?.data,
    })),
    moveReceiveLand: (args) => run(() => moves.receiveLand({
      moveId: args?.moveId,
      grantId: args?.grantId,
      fromName: args?.fromName,
      shareBack: args?.shareBack,
    })),
    moveReceiveStatus: (args) => run(() => moves.receiveStatus({ moveId: args?.moveId, grantId: args?.grantId })),
    moveReceiveCancel: (args) => run(() => moves.receiveCancel({ moveId: args?.moveId, grantId: args?.grantId })),
    movePackStart: (args) => run(() => moves.packStart({ moveId: args?.moveId, grantId: args?.grantId, sessionId: args?.sessionId })),
    movePackStatus: (args) => run(() => moves.packStatus({ moveId: args?.moveId })),
    movePackChunk: (args) => run(() => moves.packChunk({ moveId: args?.moveId, index: args?.index })),
    movePackRelease: (args) => run(() => moves.packRelease({ moveId: args?.moveId, landed: args?.landed, toName: args?.toName })),
  };
}

function buildKeepAwakeDomainService(runtime: AdeRuntime): OpaqueService | null {
  const service = runtime.keepAwakeService;
  if (!service) return null;
  return {
    getSnapshot: () => service.getSnapshot(),
    setLevel: (args: { level?: unknown }) => service.setLevel(args?.level),
    migrateLegacyPreference: (args: { level?: unknown }) =>
      service.migrateLegacyPreference(args?.level),
    fixSystemSleep: () => service.fixSystemSleep(),
  };
}

// The base64/in-memory ceiling, single-sourced so the constant and the
// rejection message can never drift apart.
const MAX_TEMP_ATTACHMENT_BYTES = LEGACY_MAX_CHAT_ATTACHMENT_BYTES;
const FILE_SEARCH_SESSION_LANE_CACHE_MAX = 200;
// Only non-identity sessions are cached: a regular chat session's lane binding
// is immutable (updateSession exposes no laneId; handoffs create new sessions),
// but resumeSession can migrate a primary-pinned identity (CTO/worker) session
// to the canonical primary lane, so those resolve fresh every call.
const fileSearchLaneIdBySessionId = new Map<string, string>();

function agentChatParallelLaunchStateKey(projectRoot: string, parentLaneId: string): string {
  return `agent-chat-parallel-launch:${projectRoot}:${parentLaneId}`;
}

function rememberFileSearchLaneId(sessionId: string, laneId: string): void {
  if (fileSearchLaneIdBySessionId.has(sessionId)) {
    fileSearchLaneIdBySessionId.delete(sessionId);
  }
  fileSearchLaneIdBySessionId.set(sessionId, laneId);
  while (fileSearchLaneIdBySessionId.size > FILE_SEARCH_SESSION_LANE_CACHE_MAX) {
    const oldest = fileSearchLaneIdBySessionId.keys().next().value;
    if (typeof oldest !== "string") break;
    fileSearchLaneIdBySessionId.delete(oldest);
  }
}

function readSessionLaneId(value: unknown): string | null {
  if (!isRecord(value)) return null;
  const laneId = value.laneId;
  return typeof laneId === "string" && laneId.trim() ? laneId.trim() : null;
}

function isLaneCacheableSession(value: unknown): boolean {
  return isRecord(value) && !value.identityKey;
}

async function resolveFileSearchLaneId(agentChatService: unknown, sessionId: string): Promise<string | null> {
  const cached = fileSearchLaneIdBySessionId.get(sessionId);
  if (cached) return cached;

  const service = agentChatService as {
    getSessionSummary?: (sessionId: string) => Promise<unknown> | unknown;
    listSessions?: () => Promise<unknown> | unknown;
  };

  if (typeof service.getSessionSummary === "function") {
    try {
      const summary = await service.getSessionSummary(sessionId);
      const laneId = readSessionLaneId(summary);
      if (laneId) {
        if (isLaneCacheableSession(summary)) rememberFileSearchLaneId(sessionId, laneId);
        return laneId;
      }
    } catch {
      // Fall back to listSessions below for older or partially available runtimes.
    }
  }

  if (typeof service.listSessions !== "function") return null;
  const sessions = await service.listSessions();
  if (!Array.isArray(sessions)) return null;
  const session = sessions.find((entry) => isRecord(entry) && entry.sessionId === sessionId);
  const laneId = readSessionLaneId(session);
  if (laneId) {
    if (isLaneCacheableSession(session)) rememberFileSearchLaneId(sessionId, laneId);
  }
  return laneId;
}

function normalizeStringList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((entry): entry is string => typeof entry === "string" && entry.trim().length > 0);
}

function normalizeAgentChatParallelLaunchState(
  raw: unknown,
  parentLaneId: string,
): AgentChatParallelLaunchState | null {
  if (!isRecord(raw)) return null;
  const status = typeof raw.status === "string" ? raw.status : "";
  if (!["creating_lanes", "sending", "completed", "cleanup_pending"].includes(status)) return null;
  return {
    parentLaneId,
    createdLaneIds: normalizeStringList(raw.createdLaneIds),
    sentLaneIds: normalizeStringList(raw.sentLaneIds),
    status: status as AgentChatParallelLaunchState["status"],
    updatedAt: typeof raw.updatedAt === "string" && raw.updatedAt.trim().length
      ? raw.updatedAt
      : new Date().toISOString(),
    lastError: typeof raw.lastError === "string" && raw.lastError.trim().length ? raw.lastError.trim() : null,
  };
}


async function saveAgentChatTempAttachment(projectRoot: string, arg: { data?: string; filename?: string }): Promise<{ path: string }> {
  const maxEncodedLength = maxBase64EncodedLength(MAX_TEMP_ATTACHMENT_BYTES);
  if (typeof arg.data !== "string") {
    throw new Error("Temporary attachment data is required.");
  }
  if (arg.data.length > maxEncodedLength) {
    throw new Error(legacyAttachmentCapMessage("Temporary attachments"));
  }
  const content = Buffer.from(arg.data, "base64");
  if (content.byteLength > MAX_TEMP_ATTACHMENT_BYTES) {
    throw new Error(legacyAttachmentCapMessage("Temporary attachments"));
  }
  return await stageAttachmentBytes({
    content,
    filename: typeof arg.filename === "string" ? arg.filename : null,
    attachmentsDir: projectAttachmentsDir(projectRoot),
  });
}

const attachmentPartStores = new Map<string, AttachmentPartStore>();

function attachmentPartStoreFor(projectRoot: string): AttachmentPartStore {
  let store = attachmentPartStores.get(projectRoot);
  if (!store) {
    store = createAttachmentPartStore({
      maxBytes: MAX_TEMP_ATTACHMENT_BYTES,
      stage: (content, filename) => stageAttachmentBytes({
        content,
        filename,
        attachmentsDir: projectAttachmentsDir(projectRoot),
      }),
    });
    attachmentPartStores.set(projectRoot, store);
  }
  return store;
}

/** The refusal for an image path outside every folder a chat image can live in. */
const AGENT_CHAT_IMAGE_PATH_REFUSAL = `Image path is outside the folders ${BRAND.NAME} shows chat images from.`;

/**
 * The folders a chat image on this machine can come from: the project, each
 * lane's worktree (a lane can live outside the project), the temp folders an
 * agent saves screenshots to, and the user folders a person drops pictures in.
 * The same set the desktop's own reader allows, plus lanes and the desktop, so
 * one read on the owning machine answers for every image a chat shows.
 */
function agentChatImageRoots(runtime: AdeRuntime): string[] {
  const home = os.homedir();
  const roots = [
    runtime.projectRoot,
    ...(runtime.fileService?.listWorkspaces().map((workspace) => workspace.rootPath) ?? []),
    os.tmpdir(),
    // On macOS the temp folder is under /var/folders, but agents save to /tmp.
    ...(process.platform === "darwin" ? ["/tmp"] : []),
    ...(home ? ["Downloads", "Documents", "Desktop"].map((name) => path.join(home, name)) : []),
  ];
  return [...new Set(roots.filter((root) => typeof root === "string" && root.trim().length > 0))];
}

function resolveAgentChatImagePath(runtime: AdeRuntime, rawPath: unknown): string {
  const value = typeof rawPath === "string" ? rawPath.trim() : "";
  if (!value) throw new Error("Image path is required.");
  // A relative path names a file in the project; normalize backslashes so
  // Windows-authored relative paths resolve on POSIX destinations too.
  const candidate = path.isAbsolute(value)
    ? value
    : path.resolve(runtime.projectRoot, value.replace(/\\/g, "/"));
  return resolveWithinAllowedRoots(agentChatImageRoots(runtime), candidate, AGENT_CHAT_IMAGE_PATH_REFUSAL);
}

async function getAgentChatImageDataUrl(
  runtime: AdeRuntime,
  arg: { path?: string },
): Promise<{ dataUrl: string }> {
  const imagePath = resolveAgentChatImagePath(runtime, arg.path);
  const { dataUrl } = await readImageFileAsDataUrl(imagePath, { logger: runtime.logger });
  return { dataUrl };
}

/**
 * A send's text. Required, except on a user send that carries the chat's
 * pending thread comments: those can go on their own, and the host builds the
 * message text from them.
 */
/**
 * The session an agent's or the CLI's status/attention call names. Those
 * callers can omit it (`ade chat note` run outside a chat), which is their
 * answer, not a fault.
 */
function requireCallerSessionId(value: unknown): string {
  const sessionId = optionalNonEmptyString(value);
  if (!sessionId) throw new AdeExpectedError("Expected 'sessionId' to be a non-empty string.", "user");
  return sessionId;
}

/**
 * A send or steer may carry attachments with no words (the composer allows it,
 * and the chat service routes it), so only a send with nothing at all needs
 * text.
 */
function readSendText(record: Record<string, unknown>): string {
  const hasAttachments = (Array.isArray(record.attachments) && record.attachments.length > 0)
    || (Array.isArray(record.contextAttachments) && record.contextAttachments.length > 0);
  if (record.includeThreadComments === true || hasAttachments) return typeof record.text === "string" ? record.text : "";
  return requireNonEmptyString(record.text, "text");
}

/**
 * Refuse a scheduled send aimed at a plain shell while the person is still
 * there to pick another target. Delivery refuses it too (`blocked`), but only
 * at fire time, when nobody is watching. Checked only when the row is known
 * here: a target on another machine is judged by that machine at delivery.
 */
function assertDraftTargetHasAnAgent(runtime: AdeRuntime, schedule: unknown): void {
  if (!schedule || typeof schedule !== "object") return;
  const { targetKind, targetSessionId } = schedule as { targetKind?: unknown; targetSessionId?: unknown };
  if (targetKind !== "existing" || typeof targetSessionId !== "string" || !targetSessionId.trim()) return;
  const row = runtime.sessionService?.get(targetSessionId.trim());
  if (!row || isChatToolType(row.toolType)) return;
  if (row.tracked && isTrackedAgentCliToolType(row.toolType)) return;
  throw new AdeExpectedError(
    "A scheduled send can go only to a chat or an agent CLI session; this one is a plain terminal.",
    "user",
  );
}

function buildChatDomainService(runtime: AdeRuntime): OpaqueService | null {
  const agentChatService = runtime.agentChatService;
  if (!agentChatService) return null;
  const base = agentChatService as unknown as OpaqueService;
  const launches = () => requireService(runtime.chatLaunchService, "Chat launch service not available.");
  const service: OpaqueService = {
    ...base,
    // Machine-level and stateless per chat: the Sources list asks for the
    // icons of domains it already shows. Same resolver as the sync command.
    resolveSourceFavicons: (args?: unknown) =>
      getSourceFaviconService().resolve(asActionRecord(args) as ResolveSourceFaviconsArgs),
    // Stateless and public-only, like favicons: a link hover card's og:image.
    resolveSmartLinkImage: (args?: unknown) => {
      const url = asActionRecord(args).url;
      return resolveSmartLinkImage({ url: typeof url === "string" ? url : "" });
    },
    ensureCtoSession: async (args?: { modelId?: string | null; reasoningEffort?: string | null; botId?: string | null }) => {
      // DAEX Scouts: only this project's own CTO scout lives here.
      assertProjectCtoScout(args?.botId, { origin: runtime.projectRoot ? readGitOriginUrl(runtime.projectRoot) : null });
      const laneId = await resolvePrimaryLaneId(runtime);
      return agentChatService.ensureIdentitySession({
        identityKey: "cto",
        laneId,
        modelId: args?.modelId ?? null,
        reasoningEffort: args?.reasoningEffort ?? null,
        permissionMode: "full-auto",
      });
    },
    // New-lane launches (shared/types/chatLaunch.ts). Brain-owned end to end;
    // payloads go through the same parser as the sync `chat.startLaunch` …
    // commands (chat/chatLaunchArgs.ts), and the service auto-picks an empty model.
    startLaunch: (args?: unknown) => launches().start(parseChatLaunchArgs(args)),
    getLaunch: (args?: unknown) =>
      runtime.chatLaunchService?.get(parseChatLaunchIdArgs(args, "chat.getLaunch")) ?? null,
    listLaunches: () => runtime.chatLaunchService?.list() ?? [],
    cancelLaunch: (args?: unknown) => launches().cancel(parseChatLaunchIdArgs(args, "chat.cancelLaunch")),
    retryLaunch: (args?: unknown) => launches().retry(parseChatLaunchIdArgs(args, "chat.retryLaunch")),
    startLaunchNow: (args?: unknown) => launches().startNow(parseChatLaunchIdArgs(args, "chat.startLaunchNow")),
    queueLaunchMessage: (args?: unknown) => launches().queueMessage(parseChatLaunchQueueMessageArgs(args)),
    completeLaunchClient: (args?: unknown) => launches().completeClient(parseChatLaunchCompleteClientArgs(args)),
    getParallelLaunchState: (args?: { parentLaneId?: string }) => {
      const parentLaneId = requireNonEmptyString(args?.parentLaneId, "parentLaneId");
      const key = agentChatParallelLaunchStateKey(runtime.projectRoot, parentLaneId);
      return normalizeAgentChatParallelLaunchState(
        runtime.db.getJson<AgentChatParallelLaunchState | null>(key),
        parentLaneId,
      );
    },
    launchCli: async (
      args: AgentChatLaunchCliArgs,
    ): Promise<AgentChatLaunchCliResult> =>
      launchAgentChatCli(args, {
        laneService: requireService(
          runtime.laneService,
          "Lane service not available.",
        ),
        ptyService: requireService(
          runtime.ptyService,
          "Terminal service not available.",
        ),
        pickAccount: (provider, modelId) => agentChatService.pickNewCliSessionAccount(provider, modelId),
      }),
    // Object form `{ laneId?, ...options }`, or the desktop's positional
    // `argsList [laneId?, options?]`.
    listSessions: (args?: unknown, positionalOptions?: unknown) => {
      const positional = typeof args === "string" || (args == null && positionalOptions != null);
      const record = positional ? asActionRecord(positionalOptions) : asActionRecord(args);
      const rawLaneId = positional ? args : record.laneId;
      const laneId = typeof rawLaneId === "string" && rawLaneId.trim()
        ? rawLaneId.trim()
        : undefined;
      const sessionIds = Array.isArray(record.sessionIds)
        ? record.sessionIds.filter((id): id is string => typeof id === "string")
        : null;
      const options = {
        ...(typeof record.includeArchived === "boolean" ? { includeArchived: record.includeArchived } : {}),
        ...(typeof record.includeAutomation === "boolean" ? { includeAutomation: record.includeAutomation } : {}),
        ...(typeof record.includeIdentity === "boolean" ? { includeIdentity: record.includeIdentity } : {}),
        ...(sessionIds ? { sessionIds } : {}),
      };
      return agentChatService.listSessions(
        laneId,
        Object.keys(options).length ? options : undefined,
      );
    },
    readTranscript: async (args?: unknown) => {
      const record = readObjectActionArg(args, "chat.readTranscript");
      const sessionId = requireNonEmptyString(record.sessionId, "sessionId");
      const limitValue = record.limit;
      const parsedLimit = typeof limitValue === "number"
        ? limitValue
        : typeof limitValue === "string" && limitValue.trim()
          ? Number.parseInt(limitValue, 10)
          : undefined;
      const limit = typeof parsedLimit === "number" && Number.isFinite(parsedLimit)
        ? Math.max(1, Math.min(100, Math.floor(parsedLimit)))
        : undefined;
      const maxCharsValue = record.maxChars;
      const parsedMaxChars = typeof maxCharsValue === "number"
        ? maxCharsValue
        : typeof maxCharsValue === "string" && maxCharsValue.trim()
          ? Number.parseInt(maxCharsValue, 10)
          : undefined;
      const maxChars = typeof parsedMaxChars === "number" && Number.isFinite(parsedMaxChars)
        ? Math.max(200, Math.min(120_000, Math.floor(parsedMaxChars)))
        : 8_000;
      const since = typeof record.since === "string" && record.since.trim()
        ? record.since.trim()
        : undefined;
      const chatService = agentChatService as {
        readTranscript?: (sessionId: string, limit?: number, since?: string) => Promise<unknown> | unknown;
        getChatTranscript?: (args: { sessionId: string; limit?: number; maxChars?: number }) => Promise<unknown> | unknown;
      };
      if (typeof chatService.getChatTranscript === "function") {
        const transcript = redactOutgoingChatText(await chatService.getChatTranscript({
          sessionId,
          ...(limit !== undefined ? { limit } : {}),
          maxChars,
        }));
        const entries = Array.isArray(transcript)
          ? transcript
          : isRecord(transcript) && Array.isArray(transcript.entries)
            ? transcript.entries
            : [];
        if (!since) return transcript;
        const sinceMs = Date.parse(since);
        if (!Number.isFinite(sinceMs)) return transcript;
        const atOrAfterSince = (entry: unknown): boolean => {
          if (!isRecord(entry) || typeof entry.timestamp !== "string") return true;
          const timestampMs = Date.parse(entry.timestamp);
          return !Number.isFinite(timestampMs) || timestampMs >= sinceMs;
        };
        const filteredEntries = entries.filter(atOrAfterSince);
        if (!isRecord(transcript)) return filteredEntries;
        const turnFailures = Array.isArray(transcript.turnFailures)
          ? transcript.turnFailures.filter(atOrAfterSince)
          : [];
        const { turnFailures: _allTurnFailures, ...rest } = transcript;
        return {
          ...rest,
          entries: filteredEntries,
          ...(turnFailures.length ? { turnFailures } : {}),
        };
      }
      if (typeof chatService.readTranscript === "function") {
        const entries = await chatService.readTranscript(sessionId, limit, since);
        if (!Array.isArray(entries)) return entries;
        let remaining = maxChars;
        const bounded: unknown[] = [];
        for (let index = entries.length - 1; index >= 0 && remaining > 0; index -= 1) {
          const entry = entries[index];
          if (!isRecord(entry) || typeof entry.text !== "string") {
            bounded.push(entry);
            continue;
          }
          const text = entry.text.length <= remaining
            ? entry.text
            : `${entry.text.slice(0, Math.max(0, remaining - 3)).trimEnd()}...`;
          bounded.push({ ...entry, text });
          remaining -= text.length;
        }
        return bounded.reverse();
      }
      throw new Error("Chat transcript reads are not available in this runtime.");
    },
    readTranscriptPage: async (args?: unknown) => {
      const record = readObjectActionArg(args, "chat.readTranscriptPage");
      const sessionId = requireNonEmptyString(record.sessionId, "sessionId");
      const readBoundedInteger = (
        value: unknown,
        fallback: number | undefined,
        min: number,
        max: number,
      ): number | undefined => {
        const parsed = typeof value === "number"
          ? value
          : typeof value === "string" && value.trim()
            ? Number.parseInt(value, 10)
            : fallback;
        return typeof parsed === "number" && Number.isFinite(parsed)
          ? Math.max(min, Math.min(max, Math.floor(parsed)))
          : undefined;
      };
      const beforeOffset = readBoundedInteger(record.beforeOffset, undefined, 0, Number.MAX_SAFE_INTEGER);
      const limit = readBoundedInteger(record.limit, 20, 1, 100);
      const maxChars = readBoundedInteger(record.maxChars, 8_000, 200, 120_000);
      const chatService = agentChatService as {
        getChatTranscriptPage?: (args: {
          sessionId: string;
          beforeOffset?: number;
          limit?: number;
          maxChars?: number;
        }) => Promise<unknown> | unknown;
      };
      if (typeof chatService.getChatTranscriptPage !== "function") {
        throw new Error("Paged chat transcript reads are not available in this runtime.");
      }
      return redactOutgoingChatText(await chatService.getChatTranscriptPage({
        sessionId,
        ...(beforeOffset !== undefined ? { beforeOffset } : {}),
        ...(limit !== undefined ? { limit } : {}),
        ...(maxChars !== undefined ? { maxChars } : {}),
      }));
    },
    readToolOutput: async (args?: unknown) => {
      const record = readObjectActionArg(args, "chat.readToolOutput");
      const sessionId = requireNonEmptyString(record.sessionId, "sessionId");
      const rawSequence = typeof record.sequence === "string" ? record.sequence.trim().replace(/^#/, "") : record.sequence;
      const sequence = typeof rawSequence === "number" ? rawSequence : typeof rawSequence === "string" ? Number(rawSequence) : NaN;
      if (!Number.isInteger(sequence) || sequence < 0) {
        throw new Error("chat.readToolOutput needs `sequence`: the number after # on a replayed tool line.");
      }
      const maxChars = typeof record.maxChars === "number" && Number.isFinite(record.maxChars)
        ? record.maxChars
        : typeof record.maxChars === "string" && record.maxChars.trim()
          ? Number.parseInt(record.maxChars, 10)
          : undefined;
      const chatService = agentChatService as {
        readToolOutput?: (args: { sessionId: string; sequence: number; maxChars?: number }) => Promise<unknown>;
      };
      if (typeof chatService.readToolOutput !== "function") {
        throw new Error("Tool output reads are not available in this runtime.");
      }
      return redactOutgoingChatText(await chatService.readToolOutput({
        sessionId,
        sequence,
        ...(maxChars !== undefined && Number.isFinite(maxChars) ? { maxChars } : {}),
      }));
    },
    sendMessage: async (args?: unknown) => {
      const { inputOrigin, ...record } = readObjectActionArg(args, "chat.sendMessage");
      const sessionId = requireNonEmptyString(record.sessionId, "sessionId");
      const text = readSendText(record);
      // Which desktop is talking to this chat: "show this" requests go there.
      noteSessionInputOrigin(sessionId, inputOrigin);
      await agentChatService.sendMessage({
        ...withoutHostOnlyChatMetadata(record),
        sessionId,
        text,
      } as never);
      return {
        ok: true,
        accepted: true,
        sessionId,
        note: `Message accepted by the ${BRAND.NAME} chat service; provider dispatch continues asynchronously.`,
      };
    },
    // The Work prompt box's new chat: `createSession`, then `sendMessage`, in
    // one call (`AgentChatCreateAndSendArgs`). The send's provider fields
    // follow the created chat, and a failed send deletes it, as the window's
    // own rollback after two calls does. Either error is thrown unchanged.
    createSessionAndSend: async (args?: unknown) => {
      const { create, message, inputOrigin } = readObjectActionArg(args, "chat.createSessionAndSend");
      if (!isRecord(create)) throw new Error("chat.createSessionAndSend requires a 'create' object.");
      if (!isRecord(message)) throw new Error("chat.createSessionAndSend requires a 'message' object.");
      const {
        sessionId: _assignedByCreate,
        interactionMode: requestedInteractionMode,
        runtime: _followsProvider,
        ...messageFields
      } = message;
      const session = await agentChatService.createSession(create as never);
      const sessionId = session.id;
      try {
        const record: Record<string, unknown> = {
          ...messageFields,
          interactionMode: session.provider === "claude"
            ? session.interactionMode ?? requestedInteractionMode ?? null
            : null,
          ...(session.provider === "cursor" ? { runtime: "local" } : {}),
        };
        noteSessionInputOrigin(sessionId, inputOrigin);
        await agentChatService.sendMessage({
          ...withoutHostOnlyChatMetadata(record),
          sessionId,
          text: readSendText(record),
        } as never);
      } catch (sendError) {
        await agentChatService.deleteSession({ sessionId }).catch((cleanupError: unknown) => {
          runtime.logger.warn("agent_chat.create_and_send_cleanup_failed", {
            sessionId,
            error: getErrorMessage(cleanupError),
          });
        });
        throw sendError;
      }
      return session;
    },
    messageSession: async (args?: unknown) => {
      const record = readObjectActionArg(args, "chat.messageSession");
      const sessionId = requireNonEmptyString(record.sessionId, "sessionId");
      const text = requireNonEmptyString(record.text, "text");
      if (typeof agentChatService.messageSession !== "function") {
        throw new Error("Chat messageSession is not available in this runtime.");
      }
      return agentChatService.messageSession({
        ...withoutHostOnlyChatMetadata(record),
        sessionId,
        text,
      } as never);
    },
    // A person's text for a running agent CLI. The Work input box's: typed at
    // its prompt only while the prompt is free; `deferred` means nothing was
    // typed and the box keeps it queued. `when: "now"` (older desktops'
    // terminal local line): typed at once, like the person's own keys.
    typeIntoCli: async (args?: unknown) => {
      const { inputOrigin, ...record } = readObjectActionArg(args, "chat.typeIntoCli");
      const sessionId = requireNonEmptyString(record.sessionId, "sessionId");
      // A `now` line is typed as written, spaces and all.
      const text = record.when === "now" && typeof record.text === "string" && record.text.trim()
        ? record.text
        : requireNonEmptyString(record.text, "text");
      if (typeof agentChatService.typeIntoAgentCliWhenFree !== "function") {
        throw new Error("Typing into a CLI session is not available in this runtime.");
      }
      noteSessionInputOrigin(sessionId, inputOrigin);
      return agentChatService.typeIntoAgentCliWhenFree({
        sessionId,
        text,
        holdUntilFree: record.holdUntilFree === true,
        // A `now` line: typed at once, with the sender's stamp on its Enter.
        ...(record.when === "now" ? { when: "now" as const, inputOrigin } : {}),
        ...(typeof record.clientMessageId === "string" && record.clientMessageId.trim()
          ? { clientMessageId: record.clientMessageId.trim().slice(0, 128) }
          : {}),
      });
    },
    steer: async (args?: unknown) => {
      const { inputOrigin, ...record } = readObjectActionArg(args, "chat.steer");
      const sessionId = requireNonEmptyString(record.sessionId, "sessionId");
      const text = readSendText(record);
      noteSessionInputOrigin(sessionId, inputOrigin);
      if (typeof agentChatService.steer !== "function") {
        throw new Error("Chat steer is not available in this runtime.");
      }
      // Steer reaches the same dispatch commit point a send does — the
      // accepted branch of the steer queue runs the auto-resume sweep — so the
      // host-only markers have to be stripped here for the same reason.
      return agentChatService.steer({
        ...withoutHostOnlyChatMetadata(record),
        sessionId,
        text,
      } as never);
    },
    setParallelLaunchState: (args?: AgentChatSetParallelLaunchStateArgs) => {
      const parentLaneId = requireNonEmptyString(args?.parentLaneId, "parentLaneId");
      const key = agentChatParallelLaunchStateKey(runtime.projectRoot, parentLaneId);
      runtime.db.setJson(key, normalizeAgentChatParallelLaunchState(args?.state ?? null, parentLaneId));
    },
    listDrafts: () => listDrafts(runtime.db),
    getDraft: (args?: DraftGetArgs) => {
      const record = readObjectActionArg(args, "chat.getDraft");
      return getDraft(runtime.db, requireNonEmptyString(record.id, "id"));
    },
    createDraft: (args?: DraftCreateArgs) => {
      const record = readObjectActionArg(args, "chat.createDraft");
      assertDraftTargetHasAnAgent(runtime, record.schedule);
      // The service owns validation for both text and attachment-only drafts.
      // Keeping the full object intact is essential on the daemon path: this is
      // the path every runtime-backed desktop uses.
      // Marked only by the RPC server, for the desktop (`markDraftArgsFromPerson`).
      const created = createDraft(runtime.db, record, { createdByPerson: draftArgsFromPerson(record) });
      // A newly armed send should not wait for the periodic sweep to be seen.
      // Optional on purpose: re-arming is an optimisation, and a service that
      // cannot do it still picks the row up on its next sweep.
      agentChatService.refreshDraftScheduler?.();
      return created;
    },
    deleteDraft: (args?: DraftDeleteArgs) => {
      const record = readObjectActionArg(args, "chat.deleteDraft");
      const deleted = deleteDraft(runtime.db, requireNonEmptyString(record.id, "id"));
      agentChatService.refreshDraftScheduler?.();
      return deleted;
    },
    updateDraft: (args?: DraftUpdateArgs) => {
      const record = readObjectActionArg(args, "chat.updateDraft");
      assertDraftTargetHasAnAgent(runtime, record.schedule);
      const updated = updateDraft(runtime.db, record, { byPerson: draftArgsFromPerson(record) });
      agentChatService.refreshDraftScheduler?.();
      return updated;
    },
    claimDraft: (args?: DraftClaimArgs) => {
      const record = readObjectActionArg(args, "chat.claimDraft");
      return claimDraft(runtime.db, requireNonEmptyString(record.id, "id"));
    },
    // Delivers the draft as a real user turn now, whatever its fire time. Owned
    // by the chat service rather than the draft store: sending is a chat
    // concern, and this is the same path the scheduler uses at a fire time.
    sendDraftNow: async (args?: { id?: string }) => {
      const record = readObjectActionArg(args, "chat.sendDraftNow");
      return await agentChatService.sendDraftNow(requireNonEmptyString(record.id, "id"));
    },
    fileSearch: async (args?: AgentChatFileSearchArgs): Promise<AgentChatFileSearchResult[]> => {
      const sessionId = requireNonEmptyString(args?.sessionId, "sessionId");
      const query = typeof args?.query === "string" ? args.query : "";
      const laneId = await resolveFileSearchLaneId(agentChatService, sessionId);
      if (!laneId || !runtime.fileService) return [];
      if (!query.trim()) {
        const warmQuickOpenIndex = (runtime.fileService as {
          warmQuickOpenIndex?: (args: { workspaceId: string; includeIgnored?: boolean }) => Promise<void>;
        }).warmQuickOpenIndex;
        if (typeof warmQuickOpenIndex === "function") {
          void warmQuickOpenIndex({ workspaceId: laneId }).catch(() => undefined);
        }
        return [];
      }
      const matches = await runtime.fileService.quickOpen({
        workspaceId: laneId,
        query,
        limit: 20,
      });
      return matches.map((match) => ({
        path: match.path,
        ...(typeof match.score === "number" ? { score: match.score } : {}),
      }));
    },
    // Composer @-mention suggestions (chats / lanes / terminals) for the
    // active project. Roster-only reads; no transcript or PTY work happens
    // here, so this is safe at keystroke rate.
    listMentionSuggestions: (args?: unknown): Promise<ChatMentionSuggestResult> => {
      // Action args cross a process boundary, so narrow rather than cast: only
      // the fields of the contract are forwarded, and `ids` only as a short
      // list of token-safe strings.
      const record = (args ?? {}) as Record<string, unknown>;
      const query = typeof record.query === "string" ? record.query : "";
      const excludeSessionId = typeof record.excludeSessionId === "string"
        ? record.excludeSessionId
        : undefined;
      const ids = Array.isArray(record.ids)
        ? record.ids.filter((id): id is string => typeof id === "string" && isChatMentionId(id)).slice(0, 64)
        : [];
      const suggestArgs: ChatMentionSuggestArgs = {
        query,
        ...(excludeSessionId ? { excludeSessionId } : {}),
        ...(ids.length ? { ids } : {}),
      };
      return agentChatService.listMentionSuggestions(suggestArgs);
    },
    getTurnFileDiff: (args?: AgentChatGetTurnFileDiffArgs) => {
      if (!args) throw new Error("Turn file diff args are required.");
      // The chat's own folder: a lane chat's files are in its worktree.
      const cwd = (typeof args.sessionId === "string" ? agentChatService.getSessionWorkingDirectory(args.sessionId) : null)
        ?? runtime.projectRoot;
      return getTurnFileDiffFromGit(cwd, args);
    },
    saveTempAttachment: (args?: { data?: string; filename?: string }) =>
      saveAgentChatTempAttachment(runtime.projectRoot, args ?? {}),
    // The same staging, sent in parts by a desktop on a slow link
    // (`chatAttachmentParts`). Each part is safe to send again.
    saveTempAttachmentPart: (args?: AttachmentPartArgs) =>
      attachmentPartStoreFor(runtime.projectRoot).savePart(args ?? {}),
    // The composer's same-machine attachment staging. The renderer only reaches
    // it after `getAttachmentStagingMode` answered `copy`, which it only does
    // when the chat's machine binding IS this machine — so in the product the
    // unconstrained source path is always one this user just dragged in.
    //
    // That is a statement about the UI, not a boundary, and there is no gate
    // here: this IS reachable over sync RPC from a paired peer. The handler
    // serving that channel is the same zero-argument factory the local unix
    // socket gets (`setSyncRuntimeRpcHandlerFactory` in cli.ts), and
    // `SessionState` carries no transport origin, so nothing downstream can
    // tell the two callers apart. A paired peer can therefore read any file on
    // this disk through here.
    //
    // Not an escalation, for two reasons. Opening that channel at all requires
    // a runtime-host pairing grant (syncPairedChannelService refuses `rpc_open`
    // without one), and a peer holding it already reaches `chat.launchCli` —
    // arbitrary processes on this machine — through the same door. Pairing,
    // not this allowlist, is where that trust is decided.
    copyTempAttachment: (args?: { sourcePath?: string; filename?: string }) =>
      stageAttachmentCopy({
        sourcePath: typeof args?.sourcePath === "string" ? args.sourcePath : "",
        filename: typeof args?.filename === "string" ? args.filename : null,
        attachmentsDir: projectAttachmentsDir(runtime.projectRoot),
      }),
    /**
     * Mint a ticket for the streamed HTTP upload route so a paired desktop can
     * stage a file it holds WITHOUT base64-inflating it through two heaps.
     *
     * This is the registry half of the same feature `chat.createAttachmentUpload`
     * serves on the sync command channel (mobile and other sync clients). Both
     * mint from the host's one `AttachmentUploadRegistry` instance — a ticket is
     * only redeemable by the request handler that shares that map, so a
     * second registry here would issue tickets no route recognises.
     */
    createAttachmentUpload: (args?: { filename?: string }) => {
      const syncHost = runtime.syncHostService;
      if (!syncHost) {
        throw new Error("This machine is not sharing this project, so it cannot accept attachment uploads.");
      }
      const filename = typeof args?.filename === "string" ? args.filename.trim() : "";
      return syncHost.issueAttachmentUploadTicket({
        projectRoot: runtime.projectRoot,
        filename: filename || "attachment",
      });
    },
    getImageDataUrl: (args?: { path?: string }) =>
      getAgentChatImageDataUrl(runtime, args ?? {}),
  };
  if (typeof base.createSession === "function") {
    service.createSession = (args?: unknown) =>
      agentChatService.createSession(readObjectActionArg(args, "chat.createSession") as never);
  }
  if (typeof base.getAvailableModels === "function") {
    service.getAvailableModels = (args?: unknown) =>
      agentChatService.getAvailableModels(readObjectActionArg(args, "chat.getAvailableModels") as never);
  }
  if (typeof base.getSessionSummary === "function") {
    service.getSessionSummary = async (
      args?: unknown,
    ): Promise<AdeChatSessionSummaryActionResult | null> => {
      const summary = await agentChatService.getSessionSummary(
        readStringActionArg(args, "sessionId"),
      );
      if (!summary) return null;
      const sessionActivity = runtime.sessionService?.getByChatSessionId?.(summary.sessionId);
      // The host zone is added here rather than on `AgentChatSessionSummary`
      // itself so the per-row list payload does not carry the same constant N
      // times; `chat.createScheduledWork` reports the same value the same way.
      // See `AdeChatSessionSummaryActionResult` for the full reasoning.
      return {
        ...summary,
        timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        ...(sessionActivity ? { activityStatus: sessionActivity.activityStatus ?? null } : {}),
      };
    };
  }
  // Every transcript read hands out what agents printed: secrets in it are
  // masked on the way out, as `readTranscript` does above.
  for (const action of ["getMainTranscript", "getSubagentTranscript"] as const) {
    const read = base[action];
    if (typeof read === "function") {
      service[action] = async (...args: unknown[]) => redactOutgoingChatText(await (read as (...input: unknown[]) => unknown)(...args));
    }
  }
  if (typeof base.getTurnStatus === "function") {
    service.getTurnStatus = (args?: unknown) =>
      agentChatService.getTurnStatus(readStringActionArg(args, "sessionId"));
  }
  // Actions arrive as one object (`ade chat ask --clear` sends `{ sessionId }`);
  // the service takes the id itself.
  if (typeof base.clearAsk === "function") {
    service.clearAsk = (args?: unknown) =>
      agentChatService.clearAsk(readStringActionArg(args, "sessionId"));
  }
  if (typeof base.listScheduledWork === "function") {
    service.listScheduledWork = (args?: unknown) => {
      const record = args === undefined
        ? {}
        : readObjectActionArg(args, "chat.listScheduledWork");
      const sessionId = typeof record.sessionId === "string" && record.sessionId.trim()
        ? record.sessionId.trim()
        : undefined;
      return agentChatService.listScheduledWork({
        ...(sessionId ? { sessionId } : {}),
        ...(record.includeTerminal === true ? { includeTerminal: true } : {}),
      });
    };
  }
  if (typeof base.getScheduledWorkState === "function") {
    service.getScheduledWorkState = (args?: unknown) => {
      const record = readObjectActionArg(args, "chat.getScheduledWorkState");
      return agentChatService.getScheduledWorkState({
        sessionId: requireNonEmptyString(record.sessionId, "sessionId"),
      });
    };
  }
  if (typeof base.cancelScheduledWork === "function") {
    service.cancelScheduledWork = (args?: unknown) => {
      const record = readObjectActionArg(args, "chat.cancelScheduledWork");
      return agentChatService.cancelScheduledWork({
        sessionId: requireNonEmptyString(record.sessionId, "sessionId"),
        scheduleId: requireNonEmptyString(record.scheduleId, "scheduleId"),
      });
    };
  }
  if (typeof base.setScheduledWorkItemPaused === "function") {
    service.setScheduledWorkItemPaused = (args?: unknown) => {
      const record = readObjectActionArg(args, "chat.setScheduledWorkItemPaused");
      if (typeof record.paused !== "boolean") throw new Error("paused must be a boolean.");
      return agentChatService.setScheduledWorkItemPaused({
        sessionId: requireNonEmptyString(record.sessionId, "sessionId"),
        scheduleId: requireNonEmptyString(record.scheduleId, "scheduleId"),
        paused: record.paused,
      });
    };
  }
  if (typeof base.runScheduledWorkNow === "function") {
    service.runScheduledWorkNow = (args?: unknown) => {
      const record = readObjectActionArg(args, "chat.runScheduledWorkNow");
      return agentChatService.runScheduledWorkNow({
        sessionId: requireNonEmptyString(record.sessionId, "sessionId"),
        scheduleId: requireNonEmptyString(record.scheduleId, "scheduleId"),
      });
    };
  }
  if (typeof base.resumeUsageLimitNow === "function") {
    service.resumeUsageLimitNow = (args?: unknown) => {
      const record = readObjectActionArg(args, "chat.resumeUsageLimitNow");
      return agentChatService.resumeUsageLimitNow({
        sessionId: requireNonEmptyString(record.sessionId, "sessionId"),
      });
    };
  }
  if (typeof base.continueUsageLimitOnAlternate === "function") {
    service.continueUsageLimitOnAlternate = (args?: unknown) => {
      const record = readObjectActionArg(args, "chat.continueUsageLimitOnAlternate");
      return agentChatService.continueUsageLimitOnAlternate({
        sessionId: requireNonEmptyString(record.sessionId, "sessionId"),
      });
    };
  }
  if (typeof base.updateSession === "function") {
    // A tracked agent CLI answers `ade chat update` too (title, pin, and a
    // relaunch for a new model, effort or permission mode); a chat goes on to
    // the chat service's own update.
    service.updateSession = async (args?: unknown) => {
      const record = readObjectActionArg(args, "chat.updateSession");
      const cli = await agentChatService.updateAgentCliSession?.(record as never);
      return cli ?? await agentChatService.updateSession(record as never);
    };
  }
  if (typeof base.switchAccount === "function") {
    service.switchAccount = (args?: unknown) => {
      const record = readObjectActionArg(args, "chat.switchAccount");
      return agentChatService.switchAccount({
        sessionId: requireNonEmptyString(record.sessionId, "sessionId"),
        instanceId: requireNonEmptyString(record.instanceId, "instanceId"),
      });
    };
  }
  if (typeof base.getFallbackChain === "function") {
    service.getFallbackChain = (args?: unknown) => {
      const record = readObjectActionArg(args, "chat.getFallbackChain");
      return agentChatService.getFallbackChain({
        sessionId: requireNonEmptyString(record.sessionId, "sessionId"),
      });
    };
  }
  if (typeof base.setFallbackChain === "function") {
    service.setFallbackChain = (args?: unknown) => {
      const record = readObjectActionArg(args, "chat.setFallbackChain");
      if (!("chain" in record)) {
        throw new Error("chat.setFallbackChain needs { sessionId, chain } (chain: null clears it).");
      }
      // The runtime stamps `runtimeActor` (an agent's chain is checked
      // against its permission ceiling); a caller-sent one never reaches here.
      return agentChatService.setFallbackChain({
        sessionId: requireNonEmptyString(record.sessionId, "sessionId"),
        chain: (record.chain ?? null) as AgentChatSetFallbackChainArgs["chain"],
        ...(record.runtimeActor ? { runtimeActor: record.runtimeActor as AgentChatSetFallbackChainArgs["runtimeActor"] } : {}),
      });
    };
  }
  if (typeof base.getChatEventHistory === "function") {
    service.getChatEventHistory = (args?: unknown, positionalOptions?: unknown) => {
      const actionArgs = positionalOptions === undefined ? args : [args, positionalOptions];
      const { sessionId, options } = readChatHistoryActionArgs(actionArgs, "chat.getChatEventHistory");
      const maxEvents = readOptionalIntegerActionField(options.maxEvents, "maxEvents");
      const maxBytes = readOptionalIntegerActionField(options.maxBytes, "maxBytes");
      const afterOffset = readOptionalIntegerActionField(options.afterOffset, "afterOffset");
      const historyGeneration = readOptionalIntegerActionField(options.historyGeneration, "historyGeneration");
      return agentChatService.getChatEventHistory(sessionId, {
        ...(maxEvents !== undefined ? { maxEvents } : {}),
        ...(maxBytes !== undefined ? { maxBytes } : {}),
        ...(afterOffset !== undefined ? { afterOffset } : {}),
        ...(historyGeneration !== undefined ? { historyGeneration } : {}),
      });
    };
  }
  if (typeof base.getChatEventHistoryPage === "function") {
    service.getChatEventHistoryPage = (args?: unknown, positionalOptions?: unknown) => {
      const actionArgs = positionalOptions === undefined ? args : [args, positionalOptions];
      const { sessionId, options } = readChatHistoryActionArgs(actionArgs, "chat.getChatEventHistoryPage");
      const beforeOffset = readOptionalIntegerActionField(options.beforeOffset, "beforeOffset");
      if (beforeOffset === undefined) {
        throw new Error("Expected 'beforeOffset' to be a finite number.");
      }
      const maxBytes = readOptionalIntegerActionField(options.maxBytes, "maxBytes");
      // A window around a sequence, or the newer page after an offset. A host
      // before these ignored them and answered the older page before
      // `beforeOffset`, which is why every client still sends it.
      const aroundSequence = readOptionalIntegerActionField(options.aroundSequence, "aroundSequence");
      const afterOffset = readOptionalIntegerActionField(options.afterOffset, "afterOffset");
      return agentChatService.getChatEventHistoryPage(sessionId, {
        beforeOffset,
        ...(maxBytes !== undefined ? { maxBytes } : {}),
        ...(aroundSequence !== undefined ? { aroundSequence } : {}),
        ...(afterOffset !== undefined ? { afterOffset } : {}),
      });
    };
  }
  if (typeof base.getChatEventHistory === "function") {
    service.openBundle = async (args?: unknown) => {
      const record = readObjectActionArg(args, "chat.openBundle");
      const sessionId = requireNonEmptyString(record.sessionId, "sessionId");
      const laneId = typeof record.laneId === "string" && record.laneId.trim() ? record.laneId.trim() : undefined;
      const maxEvents = readOptionalIntegerActionField(record.maxEvents, "maxEvents");
      const maxBytes = readOptionalIntegerActionField(record.maxBytes, "maxBytes");
      const afterOffset = readOptionalIntegerActionField(record.afterOffset, "afterOffset");
      const historyGeneration = readOptionalIntegerActionField(record.historyGeneration, "historyGeneration");
      const includeSummary = record.includeSummary === true;
      const includeSessions = record.includeSessions === true;
      const includeAiStatus = record.includeAiStatus === true;
      const includeProjectConfig = record.includeProjectConfig === true;
      const includeSlashCommands = record.includeSlashCommands === true;
      const rawProvider = typeof record.provider === "string" && record.provider.trim() ? record.provider.trim() : undefined;
      const provider = rawProvider && isProfileProvider(rawProvider) ? rawProvider : undefined;

      const historyPromise = Promise.resolve().then(() =>
        agentChatService.getChatEventHistory(sessionId, {
          ...(maxEvents !== undefined ? { maxEvents } : {}),
          ...(maxBytes !== undefined ? { maxBytes } : {}),
          ...(afterOffset !== undefined ? { afterOffset } : {}),
          ...(historyGeneration !== undefined ? { historyGeneration } : {}),
        }),
      );
      const summaryPromise = includeSummary && typeof agentChatService.getSessionSummary === "function"
        ? Promise.resolve().then(() => agentChatService.getSessionSummary(sessionId)).catch(() => null)
        : Promise.resolve(undefined);
      const sessionsPromise = includeSessions && typeof agentChatService.listSessions === "function"
        ? Promise.resolve().then(() => agentChatService.listSessions(laneId)).catch(() => undefined)
        : Promise.resolve(undefined);
      const aiStatusPromise = includeAiStatus && typeof runtime.aiIntegrationService?.getStatus === "function"
        ? Promise.resolve().then(() => runtime.aiIntegrationService!.getStatus({ force: false })).catch(() => undefined)
        : Promise.resolve(undefined);
      const projectConfigPromise = includeProjectConfig && typeof runtime.projectConfigService?.get === "function"
        ? Promise.resolve().then(() => runtime.projectConfigService!.get()).catch(() => undefined)
        : Promise.resolve(undefined);
      const slashCommandsPromise = includeSlashCommands && typeof agentChatService.getSlashCommands === "function"
        ? Promise.resolve().then(() =>
            agentChatService.getSlashCommands({
              sessionId,
              ...(laneId ? { laneId } : {}),
              ...(provider ? { provider } : {}),
            }),
          ).catch(() => undefined)
        : Promise.resolve(undefined);

      const [history, summary, sessions, aiStatus, projectConfig, slashCommands] = await Promise.all([
        historyPromise,
        summaryPromise,
        sessionsPromise,
        aiStatusPromise,
        projectConfigPromise,
        slashCommandsPromise,
      ]);
      return {
        history,
        ...(includeSummary ? { summary } : {}),
        ...(sessions !== undefined ? { sessions } : {}),
        ...(aiStatus !== undefined ? { aiStatus } : {}),
        ...(projectConfig !== undefined ? { projectConfig } : {}),
        ...(slashCommands !== undefined ? { slashCommands } : {}),
      };
    };
  }
  if (typeof agentChatService.getModelCatalog === "function") {
    service.modelCatalog = (args?: unknown) => {
      const catalogArgs = readObjectActionArg(args, "chat.modelCatalog");
      // One provider's models asked for: its missing agent starts downloading here.
      requestAgentToolForCatalogRead(catalogArgs);
      return agentChatService.getModelCatalog(catalogArgs as never);
    };
  }
  return service;
}

async function resolvePrimaryLaneId(runtime: AdeRuntime): Promise<string> {
  const laneService = requireService(runtime.laneService, "Lane service not available.");
  await laneService.ensurePrimaryLane();
  const lanes = await laneService.list();
  const primary = lanes.find((lane) => lane.laneType === "primary");
  if (!primary?.id) {
    throw new Error("No primary lane is available to host the identity chat session.");
  }
  return primary.id;
}

function buildCtoStateDomainService(runtime: AdeRuntime): OpaqueService | null {
  const ctoStateService = runtime.ctoStateService;
  if (!ctoStateService) return null;
  return {
    ...(ctoStateService as unknown as OpaqueService),
    runProjectScan: async (): Promise<CtoRunProjectScanResult> => {
      const detection = await runtime.onboardingService?.detectDefaults().catch(() => null) ?? null;
      return { detection };
    },
    /**
     * Read-only attention probe for the hidden CTO thread. Delegates to the
     * chat service so this transport cannot derive "needs you" differently from
     * the plain-IPC one.
     */
    getAttention: async (): Promise<CtoAttentionState> =>
      (await runtime.agentChatService?.getCtoAttention())
      ?? { status: "unknown", awaitingInput: false, since: null },
    /** The CTO's "Waiting on you" lines. Read-only, like `getAttention`. */
    getNeeds: async (): Promise<CtoNeedsSnapshot> =>
      (await runtime.agentChatService?.getCtoNeeds?.()) ?? { needs: [] },
    /**
     * Give the CTO a fresh provider thread; the ADE session and everything
     * the CTO remembers stay. CTO-only (see `ADE_ACTION_CTO_ONLY.cto_state`).
     */
    refreshContext: async (): Promise<CtoRefreshContextResult> => {
      const agentChatService = runtime.agentChatService;
      if (!agentChatService) throw new Error("The chat service is not available on this machine.");
      return agentChatService.refreshCtoContext();
    },
    /**
     * This machine is the CTO's home now: take the CTO from its account copy
     * when another machine wrote it last. Person-only (`ADE_ACTION_USER_ONLY`).
     */
    adoptAccountCopy: async (args?: CtoAdoptAccountCopyArgs): Promise<CtoAdoptAccountCopyResult> => {
      const copy = runtime.ctoAccountCopyService;
      if (!copy) return { restored: false, fromName: null, savedAt: null };
      return await copy.adopt({ home: args?.home, ...(args?.fromHome ? { fromHome: args.fromHome } : {}) });
    },
    getAccountCopyStatus: async (): Promise<CtoAccountCopyStatus> =>
      runtime.ctoAccountCopyService?.status()
      ?? { available: false, savedAt: null, ownerName: null, ownerIsThisMachine: false },
    /**
     * The CTO's home record for this project, read on the machine that holds
     * the checkout: across the addresses of its repository this machine
     * proved (`ctoHomeAcrossAddresses.ts`; a rename keeps the choice, an old
     * address another repository took never answers). `available: false`
     * when this machine can't ask the account.
     */
    getHomeMachine: async (args?: { syncFirst?: boolean }): Promise<{ available: boolean; value: CtoHomeMachineRecord | null }> => {
      const store = runtime.accountSettingsStore ?? null;
      const status = runtime.accountAuthService?.getStatus() ?? null;
      const keys = ctoHomeKeys(runtime.projectRoot ? readGitOriginUrl(runtime.projectRoot) : null, status?.signedIn ? status.userId ?? null : null);
      if (!store || !keys) return { available: false, value: null };
      if (args?.syncFirst) await store.sync().catch(() => null);
      return { available: true, value: readCtoHomeAcross((scope, key) => store.get(scope, key), keys) };
    },
    /** Where the CTO lives: written to this repository's current address, as this machine proved it. Person-only. */
    setHomeMachine: async (args?: { record?: unknown }): Promise<{ synced: boolean }> => {
      const record = args?.record;
      if (!isCtoHomeMachineRecord(record)) throw new AdeExpectedError("That isn't a computer the CTO can live on.", "user");
      const store = runtime.accountSettingsStore ?? null;
      const status = runtime.accountAuthService?.getStatus() ?? null;
      const keys = ctoHomeKeys(runtime.projectRoot ? readGitOriginUrl(runtime.projectRoot) : null, status?.signedIn ? status.userId ?? null : null);
      if (!store || !keys) return { synced: false };
      const synced = store.set(keys.write, CTO_HOME_SETTING_KEY, record) !== false;
      // Its scout's home, and the repository's other addresses, follow.
      if (synced) settleCtoHome(store, keys);
      return { synced };
    },
  };
}

/**
 * DAEX Scouts' registry on the action bus: the account settings rows (scope
 * `all`) in this brain's account settings cache, so it answers with no
 * computer awake and no pin (`daex scouts list` from any folder). What a
 * scout's home does (`bots.call`) is the brain's scouts host, not this.
 */
function buildBotsDomainService(runtime: Partial<Pick<AdeRuntime, "accountSettingsStore">>): OpaqueService | null {
  const store = runtime.accountSettingsStore;
  if (!store) return null;
  const read = (): BotRegistryParse => parseBotRows(botRegistryRowsOf(store.list(BOT_SETTING_SCOPE)));
  const write = (change: BotRegistryChange): { saved: true } => {
    const registry = botRegistryChangeNeedsRegistry(change) ? read() : null;
    // In order: a delete's tombstone lands before its record.
    for (const row of planBotRegistryChange(change, registry)) {
      if (store.set(row.scope, row.key, row.value) === false) {
        throw new AdeExpectedError("The account changed while saving, so nothing more was saved. Try again.", "user");
      }
    }
    return { saved: true };
  };
  return {
    /** The account's scouts. Never throws: an unreadable cache reads as none. */
    list: (): BotRegistryParse => {
      try {
        return read();
      } catch {
        return { bots: [], deleted: [], skipped: [] };
      }
    },
    /** One part of one scout (`{ part, botId, value }`), or the account's pins. Never a delete: that is `deleteBot`, the person's. */
    registryWrite: (args?: unknown) => {
      const raw = args && typeof args === "object" && "write" in args ? (args as { write: unknown }).write : args;
      const change = readBotRegistryChange(raw);
      if (change.part !== "pins" && isBotDeleteWrite(change)) {
        throw new AdeExpectedError(`Only the user deletes a ${BRAND.BOT_NOUN} (bots.deleteBot).`, "user");
      }
      return write(change);
    },
    /** Deletes a scout for good, on every client. Person-only (`ADE_ACTION_USER_ONLY.bots`). */
    deleteBot: (args?: { botId?: unknown }) =>
      write(readBotRegistryWrite({ part: "deleted", botId: args?.botId, value: { v: 1, deletedAt: new Date().toISOString() } })),
  };
}

function buildCtoMemoryDomainService(runtime: AdeRuntime): OpaqueService | null {
  const ctoMemoryService = runtime.ctoMemoryService;
  if (!ctoMemoryService) return null;
  return {
    getSnapshot: () => ctoMemoryService.getReconciledSnapshot(),
    updateNotes: (args?: Partial<CtoUpdateNotesArgs>) => {
      if (!args || !isCtoNotesFile(args.scope)) {
        throw new Error("updateNotes requires `scope`: \"project\", \"user\" or \"rules\".");
      }
      if (typeof args.text !== "string") throw new Error("updateNotes requires a string `text` field.");
      ctoMemoryService.writeNotes(args.scope, args.text, {
        baseHash: typeof args.baseHash === "string" ? args.baseHash : null,
      });
      return ctoMemoryService.getSnapshot();
    },
    updateOpenWork: (args?: Partial<{ op: string; text: string; id: string; owner: string }>) => {
      const op = args?.op;
      if (op === "add") {
        if (typeof args?.text !== "string" || !args.text.trim()) throw new Error("updateOpenWork add requires `text`.");
        const owner = args.owner === "user" || args.owner === "cto" ? args.owner : undefined;
        ctoMemoryService.updateOpenWork({ op, text: args.text, ...(owner ? { owner } : {}) });
      } else if (op === "complete" || op === "reopen" || op === "remove") {
        if (typeof args?.id !== "string" || !args.id.trim()) throw new Error(`updateOpenWork ${op} requires \`id\`.`);
        ctoMemoryService.updateOpenWork({ op, id: args.id });
      } else {
        throw new Error("updateOpenWork requires `op`: add, complete, reopen or remove.");
      }
      return ctoMemoryService.getSnapshot();
    },
    searchArchive: (args?: CtoArchiveQuery) => ctoMemoryService.searchArchive(normalizeCtoArchiveQuery(args)),
    /** Pins an archived entry as a note again; answers the new snapshot, like the other writes. */
    recallArchived: (args?: Partial<CtoRecallArchivedArgs>) => {
      ctoMemoryService.recallArchivedForUser(normalizeCtoRecallArgs(args));
      return ctoMemoryService.getSnapshot();
    },
    /**
     * One of the two non-CTO methods on this domain — see the `cto_memory`
     * rule in `actionPolicy.ts`, which is `allExcept` so everything else here
     * is CTO-only by omission. Append-only: it cannot read or change the
     * notes, so a worker handing up a finding gains no view of them.
     */
    getSkill: (args?: Partial<CtoGetSkillArgs>): CtoSkillFile | null => {
      if (typeof args?.name !== "string" || !args.name.trim()) throw new Error("getSkill requires `name`.");
      return ctoMemoryService.readSkill(args.name);
    },
    writeSkill: (args?: Partial<CtoWriteSkillArgs>): CtoWriteSkillResult => {
      if (typeof args?.name !== "string" || !args.name.trim()) throw new Error("writeSkill requires `name`.");
      if (typeof args.text !== "string") throw new Error("writeSkill requires a string `text` field.");
      const skill = ctoMemoryService.writeSkillText({
        name: args.name,
        text: args.text,
        baseHash: typeof args.baseHash === "string" ? args.baseHash : null,
      });
      return { ...ctoMemoryService.getSnapshot(), skill };
    },
    deleteSkill: (args?: Partial<CtoDeleteSkillArgs>): CtoMemorySnapshot => {
      if (typeof args?.name !== "string" || !args.name.trim()) throw new Error("deleteSkill requires `name`.");
      const result = ctoMemoryService.deleteSkillAsPerson(args.name);
      if (!result.ok) throw new Error(result.error);
      return ctoMemoryService.getSnapshot();
    },
    /** Person-only (`ADE_ACTION_USER_ONLY`): the CTO never undoes the person's way back. */
    undoLearned: async (args?: Partial<CtoUndoLearnedArgs>): Promise<CtoUndoLearnedResult> => {
      if (typeof args?.learnId !== "string" || typeof args.changeId !== "string") {
        throw new Error("undoLearned requires `learnId` and `changeId`.");
      }
      const chat = runtime.agentChatService;
      if (!chat) return { undone: false, note: "Chat is not available on this runtime." };
      return await chat.undoCtoLearned({ learnId: args.learnId, changeId: args.changeId });
    },
    recordDiscovery: (args?: { fact?: string; tags?: CtoMemoryTags }) => {
      if (typeof args?.fact !== "string" || !args.fact.trim().length) {
        throw new Error("recordDiscovery requires a non-empty string `fact` field.");
      }
      return ctoMemoryService.recordDiscovery(args.fact, args.tags ?? null);
    },
  };
}

/**
 * Deliberately NOT a spread of the broker.
 *
 * Spreading it published every broker method as an action, including `ingest` —
 * the one writer that creates proof-drawer records. `ade actions call
 * computer_use_artifacts.ingest` then reached the broker directly, skipping the
 * `ingest_computer_use_artifacts` RPC tool where `validateComputerUseOwnerClaims`
 * and the authorized caller-root check live. Proof entry stays on the validated
 * tool path; this domain exposes reads and record lifecycle only.
 */
function buildComputerUseArtifactsDomainService(runtime: AdeRuntime): OpaqueService | null {
  const broker = runtime.computerUseArtifactBrokerService;
  if (!broker) return null;
  return {
    listArtifacts: (args?: Parameters<typeof broker.listArtifacts>[0]) => broker.listArtifacts(args),
    deleteArtifacts: (args: Parameters<typeof broker.deleteArtifacts>[0]) => broker.deleteArtifacts(args),
    listBrokenArtifacts: (args?: Parameters<typeof broker.listBrokenArtifacts>[0]) =>
      broker.listBrokenArtifacts(args),
    pruneBrokenArtifacts: () => broker.pruneBrokenArtifacts(),
    recoverArtifact: (args: Parameters<typeof broker.recoverArtifact>[0]) => broker.recoverArtifact(args),
    updateArtifactReview: (args: Parameters<typeof broker.updateArtifactReview>[0]) =>
      broker.updateArtifactReview(args),
    readArtifactPreview: (args: Parameters<typeof broker.readArtifactPreview>[0]) =>
      broker.readArtifactPreview(args),
    readArtifactRange: (args: Parameters<typeof broker.readArtifactRange>[0]) =>
      broker.readArtifactRange(args),
    getBackendStatus: () => broker.getBackendStatus(),
    getOwnerSnapshot: (args?: ComputerUseOwnerSnapshotArgs) => {
      if (!args?.owner) throw new Error("owner is required.");
      return buildComputerUseOwnerSnapshot({
        broker,
        owner: args.owner,
        ...(args.limit !== undefined ? { limit: args.limit } : {}),
      });
    },
    /**
     * File a scene snapshot the desktop already wrote into the artifact store.
     *
     * The generic `ingest` stays absent for the reason above — agents create
     * proof only through the validated RPC tool. This is the narrow exception
     * and it is CTO-only. The path jail, the symlink resolution and the owner
     * check are the whole of it, so they live in `scenes/sceneSnapshotIngest`
     * rather than inline in a dispatch table where they read as boilerplate.
     */
    ingestSceneSnapshot: async (args?: {
      path?: unknown;
      title?: unknown;
      sessionId?: unknown;
      sceneScopeKey?: unknown;
    }): Promise<{ filed: boolean; ownerSessionId: string | null; artifactId: string | null }> =>
      ingestSceneSnapshot({
        projectRoot: runtime.projectRoot,
        broker,
        agentChatService: runtime.agentChatService ?? null,
        args,
      }),
  };
}

/**
 * `ade notify`: a push the caller wrote, to every phone on the account. Open to
 * agents and automation steps; the relay caps an account at
 * `CUSTOM_NOTIFICATION_HOURLY_LIMIT` an hour.
 */
/**
 * `attention.sendNotification`, and `notify.send` for `ade notify` (which runs
 * machine-wide, outside any project). `projectRoot` names the project a chat
 * or PR link belongs to; it defaults to the runtime's own, and null stamps no
 * project.
 */
export function buildSendNotificationAction(
  runtime: Pick<AdeRuntime, "accountAuthService" | "projectRoot" | "productAnalyticsService">,
  send: NonNullable<AdeRuntime["sendCustomNotification"]>,
  options: { projectRoot?: string | null } = {},
) {
  const projectRoot = options.projectRoot === undefined ? runtime.projectRoot : options.projectRoot;
  return async (args?: { title?: unknown; body?: unknown; open?: unknown }) => {
    // The link is checked apart from the text: an automation whose trigger
    // left a link value empty still sends its notification, opening ADE, and
    // says why the link was left off. `ade notify` refuses a bad link itself.
    const problem = customNotificationProblem({ title: args?.title, body: args?.body });
    if (problem) throw new Error(problem);
    if (args?.open != null && typeof args.open !== "string") {
      throw new Error("The open link must be text.");
    }
    // A process without the account service (desktop automations) learns the
    // sign-in state from the relay's 401 below instead.
    if (runtime.accountAuthService && !runtime.accountAuthService.getStatus().signedIn) {
      throw new Error(
        `Sign in to ${BRAND.NAME} first: run \`ade login\`. Notifications go to the phones on your ${BRAND.NAME} account.`,
      );
    }
    const body = typeof args?.body === "string" ? args.body.trim() : "";
    const rawOpen = typeof args?.open === "string" ? args.open.trim() : "";
    const link = rawOpen ? normalizeCustomNotificationLink(rawOpen) : null;
    try {
      const result = await send({
        title: String(args?.title).trim(),
        body: body || null,
        deepLink: link?.ok ? link.link : null,
        // The sender stamps its machine onto a chat or PR link; the project
        // is this one, by the id every machine derives the same way.
        projectId: projectRoot ? deriveProjectId(projectRoot) : null,
      });
      captureNotificationSentAnalytics({
        analytics: runtime.productAnalyticsService,
        surface: "api",
        outcome: result.devices > 0 && result.failed === 0 ? "completed" : "failed",
      });
      return {
        sent: result.delivered > 0,
        ...result,
        ...(link && !link.ok ? { linkSkipped: link.problem } : {}),
      };
    } catch (error) {
      captureNotificationSentAnalytics({
        analytics: runtime.productAnalyticsService,
        surface: "api",
        outcome: error instanceof PushRelayNotifyRateLimitedError ? "skipped_budget" : "failed",
      });
      if (error instanceof PushRelayNotifyRateLimitedError) {
        const minutes = error.retryAfterSeconds ? Math.max(1, Math.ceil(error.retryAfterSeconds / 60)) : null;
        throw new Error(
          `This account has sent ${CUSTOM_NOTIFICATION_HOURLY_LIMIT} notifications in the last hour.`
            + (minutes ? ` Try again in ${minutes} minute${minutes === 1 ? "" : "s"}.` : " Try again later."),
        );
      }
      if (error instanceof PushRelayRequestError && error.status === 401) {
        throw new Error(`Your ${BRAND.NAME} sign-in did not work. Run \`ade login\`, then try again.`);
      }
      throw error;
    }
  };
}

function buildAttentionDomainService(runtime: AdeRuntime): OpaqueService | null {
  const publisher = runtime.pushPublisherService;
  if (!publisher) {
    // Desktop automations run without a publisher; they can still notify.
    const send = runtime.sendCustomNotification;
    return send ? { sendNotification: buildSendNotificationAction(runtime, send) } : null;
  }
  const requireCurrentAccountOwner = (value: unknown): string => {
    const accountOwnerId = typeof value === "string" ? value.trim() : "";
    const status = runtime.accountAuthService?.getStatus();
    const currentOwnerId = status?.signedIn ? status.userId?.trim() || null : null;
    if (!accountOwnerId || currentOwnerId !== accountOwnerId) {
      throw new Error(`The ${BRAND.NAME} account changed before Activity preferences could be used.`);
    }
    return accountOwnerId;
  };
  return {
    getSnapshot: (args?: { since?: number; streamId?: string | null }) =>
      publisher.getAttentionSnapshot(
        Number.isFinite(Number(args?.since))
          ? Math.max(0, Math.trunc(Number(args?.since)))
          : 0,
        typeof args?.streamId === "string" && args.streamId.trim()
          ? args.streamId.trim()
          : null,
      ),
    acknowledge: (args?: {
      itemIds?: unknown;
      seenAt?: unknown;
      dismissedAt?: unknown;
    }) => {
      const itemIds = Array.isArray(args?.itemIds)
        ? args.itemIds
          .filter((value): value is string => typeof value === "string" && value.trim().length > 0)
          .map((value) => value.trim())
          .slice(0, 64)
        : [];
      if (itemIds.length === 0) throw new Error("itemIds must include at least one attention item.");
      return publisher.acknowledgeAttention({
        itemIds,
        ...(typeof args?.seenAt === "string" ? { seenAt: args.seenAt } : {}),
        ...(args?.dismissedAt === null || typeof args?.dismissedAt === "string"
          ? { dismissedAt: args.dismissedAt }
          : {}),
      });
    },
    reportPresence: (args?: AttentionPresence) => {
      if (!args || typeof args.deviceId !== "string") {
        throw new Error("A valid Activity presence payload is required.");
      }
      return publisher.reportAttentionPresence(args);
    },
    getPreferences: (args?: { accountOwnerId?: unknown }) =>
      publisher.getAttentionPreferences(
        requireCurrentAccountOwner(args?.accountOwnerId),
      ),
    putPreferences: (args?: {
      accountOwnerId?: unknown;
      preferences?: AttentionPreferences;
    }) => {
      if (!args?.preferences || typeof args.preferences !== "object") {
        throw new Error("A valid Activity preferences payload is required.");
      }
      return publisher.putAttentionPreferences(
        requireCurrentAccountOwner(args.accountOwnerId),
        args.preferences,
      );
    },
    sendNotification: buildSendNotificationAction(runtime, (notification) =>
      publisher.sendCustomNotification(notification)),
    putMachinePreferences: (args?: {
      accountOwnerId?: unknown;
      machineKey?: unknown;
      preferences?: unknown;
    }) => {
      if (typeof args?.machineKey !== "string" || args.machineKey.length === 0) {
        throw new Error("A machineKey is required.");
      }
      if (!args?.preferences || typeof args.preferences !== "object") {
        throw new Error("A valid Activity machine preferences payload is required.");
      }
      return publisher.putAttentionMachinePreferences(
        requireCurrentAccountOwner(args.accountOwnerId),
        args.machineKey,
        args.preferences as Partial<AttentionPreferenceScope>,
      );
    },
  };
}

/**
 * Raise a session's hand: the one path behind `ade chat ask`. Writes the
 * attention marker, flips a live terminal to waiting-input, and pushes the
 * question to paired phones. ADE's own turn-end question check
 * (`turn_end_question`) comes through here too, so its hand reads and
 * notifies exactly like one the agent raised. False when the session is gone.
 */
export function requestSessionAttentionForRuntime(
  runtime: AdeRuntime,
  args: {
    sessionId: string;
    message: string;
    source?: SessionAttentionSource;
    alertTitle?: string | null;
    alertBody?: string | null;
  },
): boolean {
  const sessionService = runtime.sessionService;
  if (!sessionService) return false;
  const { sessionId, message } = args;
  if (!sessionService.requestAttention(sessionId, message, args.source)) return false;
  const session = sessionService.get(sessionId);
  const isTrackedCli = isTrackedAgentCliToolType(session?.toolType);
  const hasLivePty = runtime.ptyService?.hasLivePty(sessionId) ?? false;
  if (hasLivePty) {
    runtime.ptyService.markSessionAttentionRequested(sessionId);
    runtime.ptyService.setSessionRuntimeState(sessionId, "waiting-input");
  }
  try {
    runtime.pushPublisherService?.handleSessionAttentionRequested(runtime.projectId, {
      sessionId,
      kind: isTrackedCli || hasLivePty ? "cli" : "chat",
      title: session?.title ?? `${BRAND.NAME} session`,
      message,
      laneId: session?.laneId ?? null,
      // Only asks whose headline is the ask itself set these — today that is
      // `ade browser handoff`, which pushes "Sign in for me" / the reason.
      alertTitle: args.alertTitle,
      alertBody: args.alertBody,
    });
  } catch (error) {
    runtime.logger.warn("session.attention_notification_failed", {
      sessionId,
      error: getErrorMessage(error),
    });
  }
  return true;
}

function buildSessionDomainService(runtime: AdeRuntime): OpaqueService | null {
  const sessionService = runtime.sessionService;
  if (!sessionService) return null;
  return {
    ...(sessionService as unknown as OpaqueService),
    async updateMeta(args?: unknown) {
      // Preload prefers this runtime action over IPC, so the IPC rename guard
      // never runs in a connected desktop. Override the spread `updateMeta`.
      const record = (args && typeof args === "object" && !Array.isArray(args)
        ? args
        : {}) as UpdateSessionMetaArgs;
      await assertCursorCloudRenameAllowed(
        runtime.agentChatService
          ? (sessionId) => runtime.agentChatService!.getSessionSummary(sessionId)
          : null,
        record,
      );
      return sessionService.updateMeta(record);
    },
    async list(args?: ListSessionsArgs | null) {
      return listSessionsWithChatProjection(runtime, args ?? {});
    },
    async get(arg?: unknown) {
      const sessionId = readStringActionArg(arg, "sessionId");
      return getSessionWithChatProjection(runtime, sessionId);
    },
    getLifecycleSettings: () => getSessionLifecycleSettings(runtime.db),
    updateLifecycleSettings: (args?: unknown) => {
      const record = readObjectActionArg(args, "session.updateLifecycleSettings");
      const { autoSettleLaneSessionsOnPrMerge, releaseLaneResourcesOnSettle } = record;
      if (autoSettleLaneSessionsOnPrMerge !== undefined && typeof autoSettleLaneSessionsOnPrMerge !== "boolean") {
        throw new Error("autoSettleLaneSessionsOnPrMerge must be a boolean.");
      }
      if (releaseLaneResourcesOnSettle !== undefined && typeof releaseLaneResourcesOnSettle !== "boolean") {
        throw new Error("releaseLaneResourcesOnSettle must be a boolean.");
      }
      if (autoSettleLaneSessionsOnPrMerge === undefined && releaseLaneResourcesOnSettle === undefined) {
        throw new Error("Name a lifecycle setting to change.");
      }
      // A caller that knows only one setting (a phone on an older build) must
      // not reset the other.
      const current = getSessionLifecycleSettings(runtime.db);
      return setSessionLifecycleSettings({
        db: runtime.db,
        settings: {
          autoSettleLaneSessionsOnPrMerge: autoSettleLaneSessionsOnPrMerge ?? current.autoSettleLaneSessionsOnPrMerge,
          releaseLaneResourcesOnSettle: releaseLaneResourcesOnSettle ?? current.releaseLaneResourcesOnSettle,
        },
        currentPrs: runtime.prService?.listAll() ?? [],
      });
    },
    requestSessionAttention: (args?: unknown) => {
      const record = readObjectActionArg(args, "session.requestSessionAttention");
      const sessionId = requireCallerSessionId(record.sessionId);
      const message = requireNonEmptyString(record.message, "message");
      const raised = requestSessionAttentionForRuntime(runtime, {
        sessionId,
        message,
        alertTitle: optionalNonEmptyString(record.alertTitle),
        alertBody: optionalNonEmptyString(record.alertBody),
      });
      if (!raised) {
        // This action and the two after it are only asked for by agents and
        // the CLI (`ade` status/attention), which can name a session that is
        // gone: their answer, not a fault. The settle/snooze actions below
        // also serve ADE's own Work UI on every machine, where "not found"
        // can be a misrouted call (the wrong machine), so they stay reported.
        throw new AdeExpectedError(`Session '${sessionId}' was not found.`, "user");
      }
      return { ok: true, sessionId };
    },
    setSessionStatusNote: (args?: unknown) => {
      const record = readObjectActionArg(args, "session.setSessionStatusNote");
      const sessionId = requireCallerSessionId(record.sessionId);
      if (typeof record.note !== "string") {
        throw new Error("setSessionStatusNote requires a string `note` field.");
      }
      if (!sessionService.setStatusNote(sessionId, record.note || null)) {
        throw new AdeExpectedError(`Session '${sessionId}' was not found.`, "user");
      }
      return { ok: true, sessionId };
    },
    setSessionActivity: (args?: unknown) => {
      const record = readObjectActionArg(args, "session.setSessionActivity");
      const sessionId = requireCallerSessionId(record.sessionId);
      const value = record.value;
      if (value !== null && typeof value !== "string") {
        throw new Error("setSessionActivity requires a supported string `value` or null.");
      }
      if (!sessionService.setSessionActivity(sessionId, value)) {
        throw new AdeExpectedError(`Session '${sessionId}' was not found.`, "user");
      }
      return { ok: true, sessionId, value };
    },
    /**
     * A tracked CLI's own turn signal (a Claude hook, run as
     * `ade __ade-cli-turn-hook`). It goes to the runtime that owns the
     * terminal, which reads it as working / done / needs you
     * (pty/cliTurnSignals.ts). Unknown sessions answer `ok: false` instead of
     * failing: the hook runs after the terminal may already be gone.
     */
    reportCliTurnSignal: (args?: unknown) => {
      const record = readObjectActionArg(args, "session.reportCliTurnSignal");
      const sessionId = requireCallerSessionId(record.sessionId);
      const provider = optionalNonEmptyString(record.provider) ?? "";
      const payload = record.payload && typeof record.payload === "object" && !Array.isArray(record.payload)
        ? record.payload as Record<string, unknown>
        : {};
      const token = optionalNonEmptyString(record.token) ?? null;
      const accepted = runtime.ptyService?.reportCliTurnHookEvent?.({ sessionId, provider, payload, token }) ?? false;
      return { ok: accepted, sessionId };
    },
    // -----------------------------------------------------------------------
    // There is deliberately NO `settleSelfSession` / `unsettleSelfSession`
    // pair here any more (removed 2026-07). An agent used to be able to file
    // its own Work row into the quiet tier via `ade chat settle` — but whether
    // work is genuinely finished is a subjective judgment, and agents are
    // unreliable at making it. A chat that settles itself vanishes from the
    // user's active list on the agent's say-so, which is exactly the wrong
    // default. Settlement now has only two writers:
    //   1. a human, through the desktop rows/bulk actions (which connect at cto
    //      role, hence the CTO-only gate above), and
    //   2. the deterministic PR-merge policy in
    //      services/prs/prMergeAutoSettlementService.ts, which calls
    //      sessionService directly and never touches this bridge.
    // If you are about to re-add a caller-scoped settle action, don't: the
    // product decision is that agents declare outcomes in prose, not by
    // mutating lifecycle columns.
    // -----------------------------------------------------------------------
    settleSession: async (args?: unknown) => {
      const record = readObjectActionArg(args, "session.settleSession");
      const sessionId = requireNonEmptyString(record.sessionId, "sessionId");
      const outcome = typeof record.outcome === "string" && record.outcome.trim()
        ? record.outcome
        : undefined;
      const dismissPendingInput = record.dismissPendingInput === true;
      if (!await settleTerminalSession({
        sessionId,
        opts: {
          ...(outcome ? { outcome } : {}),
          ...(dismissPendingInput ? { dismissPendingInput: true } : {}),
          source: "user",
        },
        sessionService,
        agentChatService: runtime.agentChatService,
        ptyService: runtime.ptyService,
      })) {
        throw new AdeExpectedError(`Session '${sessionId}' was not found.`, "user");
      }
      return { ok: true, sessionId };
    },
    // Single-row unsettle for the same user-driven surfaces as `settleSession`
    // (desktop row menu on a remote-bound project). It is the undo for a user's own settle, so it is
    // gated identically — an agent lifting a settle the user deliberately took
    // is the same category of problem as an agent taking one.
    unsettleSession: (args?: unknown) => {
      const record = readObjectActionArg(args, "session.unsettleSession");
      const sessionId = requireNonEmptyString(record.sessionId, "sessionId");
      if (!sessionService.unsettleSession(sessionId)) {
        throw new AdeExpectedError(`Session '${sessionId}' was not found.`, "user");
      }
      return { ok: true, sessionId };
    },
    // Bulk settle/unsettle for renderer surfaces on remote-bound projects
    // (mirrors deleteSession's generic trust posture).
    settleSessions: (args?: unknown) => {
      const record = readObjectActionArg(args, "session.settleSessions");
      const sessionIds = Array.isArray(record.sessionIds)
        ? record.sessionIds.filter((id): id is string => typeof id === "string")
        : [];
      // The sync remote-command path honours `dismissPendingInput` for a single
      // session. This bulk action does not, and used to drop the key silently —
      // so the same argument meant "dismiss the prompt" over sync and nothing at
      // all here. Fail loudly instead of settling while quietly ignoring half of
      // what was asked; `session.settleSession` is the path that dismisses.
      //
      // Why the flag lives on the PLURAL action over sync at all, since that
      // looks backwards from here: mobile cannot reach the singular one —
      // `session.settleSession` is absent from the mobile compatibility lists
      // in `shared/syncMobileCompatibility.ts`, so the phone only ever has
      // `settleSessions`. This registry has no such constraint, so it refuses
      // rather than duplicating the single-id special case.
      if (record.dismissPendingInput === true) {
        throw new Error(
          "session.settleSessions does not dismiss pending input; use session.settleSession for a single session.",
        );
      }
      return sessionService.settleSessions(sessionIds);
    },
    unsettleSessions: (args?: unknown) => {
      const record = readObjectActionArg(args, "session.unsettleSessions");
      const sessionIds = Array.isArray(record.sessionIds)
        ? record.sessionIds.filter((id): id is string => typeof id === "string")
        : [];
      sessionService.unsettleSessions(sessionIds);
      return { ok: true };
    },
    // -----------------------------------------------------------------------
    // Snooze / wake / settle-override. Snooze is a synced VISIBILITY overlay:
    // it hides a row until its deadline without touching lifecycle columns, so
    // an agent can quiet something it is waiting on and let a hand-raise
    // (needs-you, error, turn-complete) wake it early.
    // -----------------------------------------------------------------------
    snoozeSession: (args?: unknown) => {
      const record = readObjectActionArg(args, "session.snoozeSession");
      const sessionId = requireNonEmptyString(record.sessionId, "sessionId");
      const untilIso = requireSnoozeDeadline(record.untilIso);
      if (!sessionService.snoozeSession(sessionId, untilIso)) {
        throw new AdeExpectedError(`Session '${sessionId}' was not found.`, "user");
      }
      return { ok: true, sessionId, snoozedUntil: untilIso };
    },
    snoozeSessions: (args?: unknown) => {
      const record = readObjectActionArg(args, "session.snoozeSessions");
      const sessionIds = readSessionIdList(record.sessionIds, "session.snoozeSessions");
      const untilIso = requireSnoozeDeadline(record.untilIso);
      return sessionService.snoozeSessions(sessionIds, untilIso);
    },
    wakeSession: (args?: unknown) => {
      const record = readObjectActionArg(args, "session.wakeSession");
      const sessionId = requireNonEmptyString(record.sessionId, "sessionId");
      const reason = readWakeReason(record.reason, "session.wakeSession");
      return { ok: sessionService.wakeSession(sessionId, reason), sessionId, reason };
    },
    wakeSessions: (args?: unknown) => {
      const record = readObjectActionArg(args, "session.wakeSessions");
      const sessionIds = readSessionIdList(record.sessionIds, "session.wakeSessions");
      const reason = readWakeReason(record.reason, "session.wakeSessions");
      return sessionService.wakeSessions(sessionIds, reason);
    },
    setSettleOverride: (args?: unknown) => {
      const record = readObjectActionArg(args, "session.setSettleOverride");
      const sessionId = requireNonEmptyString(record.sessionId, "sessionId");
      const override = readSettleOverride(record.override, "session.setSettleOverride");
      if (!sessionService.setSettleOverride(sessionId, override)) {
        throw new AdeExpectedError(`Session '${sessionId}' was not found.`, "user");
      }
      return { ok: true, sessionId, settleOverride: override };
    },
    ...createSessionBoardMoveActions({
      sessionService,
      agentChatService: runtime.agentChatService,
      logger: runtime.logger,
    }),
    clearWokeMarker: (args?: unknown) => {
      const record = readObjectActionArg(args, "session.clearWokeMarker");
      const sessionId = requireNonEmptyString(record.sessionId, "sessionId");
      if (!sessionService.clearWokeMarker(sessionId)) {
        throw new AdeExpectedError(`Session '${sessionId}' was not found.`, "user");
      }
      return { ok: true, sessionId };
    },
    deleteSession: (arg?: { sessionId?: string } | string) => {
      const sessionId = typeof arg === "string"
        ? requireNonEmptyString(arg, "sessionId")
        : requireNonEmptyString(arg?.sessionId, "sessionId");
      return deleteSessionRowWithRuntimeCleanup({
        sessionId,
        sessionService,
        ptyService: requireService(runtime.ptyService, "Terminal service not available."),
        agentChatService: runtime.agentChatService ?? null,
      });
    },
    readTranscriptTail: (args?: ReadTranscriptTailArgs) => {
      const sessionId = requireNonEmptyString(args?.sessionId, "sessionId");
      const maxBytes = typeof args?.maxBytes === "number" && Number.isFinite(args.maxBytes)
        ? Math.max(1024, Math.min(2_000_000, Math.floor(args.maxBytes)))
        : 160_000;
      return runtime.ptyService?.readTranscriptTail({
        sessionId,
        maxBytes,
        raw: args?.raw === true,
        alignToLineBoundary: args?.raw === true,
      }) ?? "";
    },
    getDelta: (args?: { sessionId?: string } | string) => {
      const sessionId = typeof args === "string"
        ? requireNonEmptyString(args, "sessionId")
        : requireNonEmptyString(args?.sessionId, "sessionId");
      return runtime.sessionDeltaService?.getSessionDelta(sessionId) ?? null;
    },
    backfillDeltas: (args?: { limit?: number; since?: string | null }) => {
      const limit = typeof args?.limit === "number" && Number.isFinite(args.limit)
        ? Math.max(1, Math.min(1_000, Math.floor(args.limit)))
        : 500;
      const since = typeof args?.since === "string" && args.since.trim()
        ? args.since.trim()
        : null;
      return runtime.sessionDeltaService?.backfillMissingSessionDeltas({ limit, since }) ?? {
        scanned: 0,
        computed: 0,
        skipped: 0,
        failed: 0,
      };
    },
  };
}

function requireService<T>(service: T | null | undefined, message: string): T {
  if (!service) throw new Error(message);
  return service;
}

async function resolveLane(runtime: AdeRuntime, laneId: string) {
  const lanes = await runtime.laneService.list({ includeArchived: true, includeStatus: false });
  const lane = lanes.find((entry) => entry.id === laneId);
  if (!lane) throw new Error(`Lane not found: ${laneId}`);
  return lane;
}

async function resolveActiveLaneIds(runtime: AdeRuntime): Promise<string[]> {
  const lanes = await runtime.laneService.list({ includeArchived: false, includeStatus: false });
  return lanes.map((lane) => lane.id);
}

/**
 * Thin AdeRuntime adapter over the shared resolver in `lanes/laneOverlayContext`.
 * `includeArchived` matches `resolveLane` above: the action domain resolves
 * lanes that may already be archived.
 */
async function resolveLaneOverlayContextForRuntime(runtime: AdeRuntime, laneId: string) {
  return await resolveLaneOverlayContext(
    {
      laneService: runtime.laneService,
      projectConfigService: runtime.projectConfigService,
      portAllocationService: runtime.portAllocationService,
      laneEnvironmentService: runtime.laneEnvironmentService,
    },
    laneId,
    { includeArchived: true },
  );
}

/** Deps for `lane.getDependencyStatus` / `lane.acknowledgeDependencyStatus`: the main checkout of this runtime's project. */
function laneDependencyStatusDeps(runtime: AdeRuntime): LaneDependencyStatusDeps {
  return {
    projectRoot: runtime.projectRoot,
    cacheDir: runtime.paths.cacheDir,
    getDefaultTemplateId: () => runtime.laneTemplateService?.getDefaultTemplateId() ?? null,
    getTemplateCount: () => runtime.laneTemplateService?.listTemplates().length ?? 0,
    logger: runtime.logger,
  };
}

/** Deps for the shared `runLaneEnvironmentSetup` (lane.initEnv / lane.applyTemplate, and `create_lane`'s setup). */
export function laneEnvironmentSetupDeps(
  runtime: AdeRuntime,
  laneEnvironmentService: NonNullable<AdeRuntime["laneEnvironmentService"]>,
): LaneEnvironmentSetupDeps {
  return {
    laneService: runtime.laneService,
    projectConfigService: runtime.projectConfigService,
    portAllocationService: runtime.portAllocationService,
    laneEnvironmentService,
    laneTemplateService: runtime.laneTemplateService ?? null,
  };
}

async function ensureLanePreviewInfo(runtime: AdeRuntime, laneId: string): Promise<LanePreviewInfo | null> {
  const laneProxyService = runtime.laneProxyService;
  const portAllocationService = runtime.portAllocationService;
  if (!laneProxyService || !portAllocationService) return null;

  const lane = await resolveLane(runtime, laneId).catch(() => null);
  if (!lane || lane.archivedAt != null) {
    laneProxyService.removeRoute(laneId);
    return null;
  }

  const lease = portAllocationService.getLease(laneId) ?? portAllocationService.acquire(laneId);
  if (lease.status !== "active") {
    laneProxyService.removeRoute(laneId);
    return null;
  }

  if (!laneProxyService.getStatus().running) {
    await laneProxyService.start().catch((error: unknown) => {
      runtime.logger.warn("lane_proxy.preview_start_failed", {
        laneId,
        error: error instanceof Error ? error.message : String(error),
      });
    });
  }
  if (!laneProxyService.getStatus().running) return null;

  const expectedHostname = laneProxyService.generateHostname(laneId, lane.name);
  const health = runtime.runtimeDiagnosticsService
    ? await runtime.runtimeDiagnosticsService.checkLaneHealth(laneId).catch(() => null)
    : null;
  const respondingPort = Number.isInteger(health?.respondingPort)
    && (health?.respondingPort as number) >= lease.rangeStart
    && (health?.respondingPort as number) <= lease.rangeEnd
    ? (health?.respondingPort as number)
    : null;
  const targetPort = respondingPort ?? lease.rangeStart;
  const currentRoute = laneProxyService.getRoute(laneId);
  if (
    !currentRoute ||
    currentRoute.targetPort !== targetPort ||
    currentRoute.hostname !== expectedHostname ||
    currentRoute.status !== "active"
  ) {
    laneProxyService.addRoute(laneId, targetPort, lane.name);
  }
  return laneProxyService.getPreviewInfo(laneId);
}

/** Asks in the chat that asked, whichever project on this brain holds it. */
function settingCardChatInput(runtime: AdeRuntime): SettingValuesDeps["requestChatInput"] {
  const here = runtime.agentChatService;
  return here ? async (input) => (await chatHolding(input.chatSessionId, here)).requestChatInput(input) : null;
}

/** Settings by name (`shared/settingValues.ts`), through the services Settings uses. */
/** The open project's display name, through the same rules as the app's rename. */
function projectNameSetting(
  runtime: AdeRuntime,
  accountUserId: () => string | null,
  accountChanged: () => void,
): SettingValuesDeps["projectName"] {
  const root = runtime.projectRoot;
  const store = runtime.accountSettingsStore;
  if (!root || !store) return null;
  const written = (saved: boolean) => saved
    ? { ok: true as const, value: null }
    : { ok: false as const, unavailable: true as const, message: "Your account couldn't take the name." };
  const names = createDesktopProjectNames({
    accountSettings: {
      get: async (scope, key) => ({ ok: true, value: store.get(scope, key) }),
      set: async (scope, key, value) => written(store.set(scope, key, value)),
      remove: async (scope, key) => written(store.remove(scope, key)),
    },
    readOriginUrl: readGitOriginUrl,
    accountUserId,
    repositoryKeys: repositoryKeysOnThisComputer,
    localNames: projectNamesOnThisComputer(),
    logger: runtime.logger,
  });
  return {
    get: async () => {
      const scope = accountRepoScopeKey(readGitOriginUrl(root));
      const { byScope, byRoot, clearedScopes } = await names.read({ scopes: scope ? [scope] : [], roots: [root] });
      // Cleared on the account: a name kept on this computer doesn't come back.
      if (scope && clearedScopes?.includes(scope)) return null;
      return (scope ? byScope[scope] : null) ?? byRoot[root] ?? null;
    },
    set: async (name) => {
      const result = await names.set({ rootPath: root, name: name ?? "" });
      if (result.saved === "account") accountChanged();
      return result;
    },
  };
}

function buildSettingsDomainService(runtime: AdeRuntime) {
  const accountUserId = () => {
    const status = runtime.accountAuthService?.getStatus();
    return status?.signedIn ? status.userId?.trim() || null : null;
  };
  const accountChanged = () => {
    runtime.eventBuffer?.push({ timestamp: new Date().toISOString(), category: "runtime", payload: { type: "account_settings_changed" } });
  };
  return createSettingValuesService({
    account: runtime.accountSettingsStore ?? null,
    accountUserId,
    thisComputer: () => {
      try {
        return runtime.syncService?.getLocalDeviceId() ?? null;
      } catch {
        return null;
      }
    },
    listComputers: async () => {
      if (!runtime.accountAuthService || !accountUserId()) {
        throw new AdeExpectedError(`Sign in to ${BRAND.NAME} on this computer to change a setting for another one.`, "user");
      }
      const result = await new AccountMachineDirectoryService(runtime.accountAuthService, {
        appVersion: process.env.ADE_CLI_VERSION?.trim() || "0.0.0",
        directoryBaseUrl: () => getSharedAccountDirectoryBaseUrl({ projectRoots: () => (runtime.projectRoot ? [runtime.projectRoot] : []) }),
      }).listMachines();
      if (result.state !== "ok") throw new AdeExpectedError(result.message ?? "Your computers can't be listed right now. Try again soon.", "environment");
      return result.machines;
    },
    cloudMachineKeys: async () => {
      try {
        const instances = await (await getCloudProvider(cloudAccessDeps(runtime)))?.listInstances() ?? [];
        return instances.flatMap((instance) => instance.metadata[CLOUD_MACHINE_KEY_METADATA] ?? []);
      } catch {
        return [];
      }
    },
    projectConfig: runtime.projectConfigService ?? null,
    lanes: runtime.laneService && runtime.laneTemplateService
      ? {
          getNewLaneDefaults: () => runtime.laneService.getNewLaneDefaults(),
          setNewLaneDefaults: (patch) => runtime.laneService.setNewLaneDefaults({ defaults: patch }),
          setComputerBranchNames: (args) => runtime.laneService.setComputerBranchNames(args),
          listTemplates: () => runtime.laneTemplateService!.listTemplates(),
        }
      : null,
    // Without a publisher that service only sends; it has no preferences.
    notifications: runtime.pushPublisherService
      ? buildAttentionDomainService(runtime) as unknown as SettingValuesDeps["notifications"]
      : null,
    keepAwake: buildKeepAwakeDomainService(runtime) as unknown as SettingValuesDeps["keepAwake"],
    terminalShell: runtime.ptyService ?? null,
    android: buildAndroidDomainService(runtime) as unknown as SettingValuesDeps["android"],
    sessions: buildSessionDomainService(runtime) as unknown as SettingValuesDeps["sessions"],
    app: runtime.desktopAppSettings ?? null,
    projectName: projectNameSetting(runtime, accountUserId, accountChanged),
    repository: () => {
      const own = runtime.projectRoot ? accountRepoScopeKey(readGitOriginUrl(runtime.projectRoot)) : null;
      return own ? repositoryKeysOnThisComputer(own, accountUserId()) : null;
    },
    continueChats: { get: () => resolveContinueAfterRestart(), set: (enabled) => writeSavedContinueAfterRestart(enabled) },
    requestChatInput: settingCardChatInput(runtime),
    accountChanged,
  });
}

function buildLaneDomainService(runtime: AdeRuntime): OpaqueService {
  const laneService = runtime.laneService as unknown as OpaqueService;
  /**
   * The lane id a positional lane action runs against. Two callers hand it over
   * two ways: a CLI command sends it positionally (an `argsList` holding one
   * string), while an automation step — whose editor renders the schema's
   * `laneId` param — and `run_ade_action`'s `args` send the object `{ laneId }`.
   * `getDeleteRisk` and `cancelDelete` take a bare lane id and pass it straight
   * to a `select * from lanes` lookup, and `node:sqlite` refuses an object as a
   * bound parameter ("Unsupported database value at parameter 1: object"), so
   * reading both shapes here is what keeps the object out of the query.
   * `lane.getSummary` needs only the object shape; these two also have
   * positional callers.
   */
  const readLaneIdActionArg = (args: unknown, actionName: string): string =>
    typeof args === "string"
      ? requireNonEmptyString(args, "laneId")
      : requireNonEmptyString(readObjectActionArg(args, actionName).laneId, "laneId");
  return {
    ...laneService,
    getSummary: async (args?: unknown) => {
      const record = readObjectActionArg(args, "lane.getSummary");
      const laneId = requireNonEmptyString(record.laneId, "laneId");
      return runtime.laneService.getSummary(laneId, {
        includeStatus: record.includeStatus !== false,
      });
    },
    getDeleteRisk: async (args?: unknown) =>
      runtime.laneService.getDeleteRisk(readLaneIdActionArg(args, "lane.getDeleteRisk")),
    // "Push this branch?" before an ADE Cloud launch, on the machine that has the project.
    cloudStartBranch: async (args?: unknown) =>
      runtime.laneService.cloudStartBranch(readCloudStartBranchArgs(args, "lane.cloudStartBranch")),
    pushCloudStartBranch: async (args?: unknown) =>
      runtime.laneService.pushCloudStartBranch(readCloudStartBranchArgs(args, "lane.pushCloudStartBranch")),
    cancelDelete: async (args?: unknown) =>
      runtime.laneService.cancelDelete(readLaneIdActionArg(args, "lane.cancelDelete")),
    listSnapshots: async (args?: ListLanesArgs): Promise<LaneListSnapshot[]> => {
      const lanes = await runtime.laneService.list({
        includeArchived: Boolean(args?.includeArchived),
        includeStatus: args?.includeStatus !== false,
      });
      return buildLaneListSnapshots(
        {
          laneService: runtime.laneService,
          sessionService: runtime.sessionService,
          ptyService: runtime.ptyService,
          agentChatService: runtime.agentChatService ?? null,
          conflictService: runtime.conflictService ?? null,
          syncService: runtime.syncService ?? null,
          logger: runtime.logger,
        },
        lanes,
        {
          includeConflictStatus: args?.includeConflictStatus !== false,
        },
      );
    },
    /**
     * Branch-drift status read. Returns `null` when the worktree HEAD still
     * matches the lane's recorded branch — the common case — so agents can poll
     * it cheaply before a PR or checkout operation.
     */
    getBranchDrift: async (args?: unknown) => {
      const record = readObjectActionArg(args, "lane.getBranchDrift");
      const laneId = requireNonEmptyString(record.laneId, "laneId");
      return runtime.laneService.getBranchDrift({ laneId });
    },
    resolveBranchDrift: async (args?: unknown) => {
      const record = readObjectActionArg(args, "lane.resolveBranchDrift");
      const laneId = requireNonEmptyString(record.laneId, "laneId");
      const resolution = readBranchDriftResolution(record.resolution, "lane.resolveBranchDrift");
      const expectedHeadBranchRef = typeof record.expectedHeadBranchRef === "string"
        ? record.expectedHeadBranchRef.trim()
        : "";
      return runtime.laneService.resolveBranchDrift({
        laneId,
        resolution,
        ...(expectedHeadBranchRef ? { expectedHeadBranchRef } : {}),
        ...(record.acknowledgeActiveWork === true ? { acknowledgeActiveWork: true } : {}),
      });
    },
    archive: async (args?: { laneId?: string }): Promise<void> => {
      const laneId = requireNonEmptyString(args?.laneId, "laneId");
      // Docker teardown runs inside `laneService.archive` via the late-bound
      // env-teardown hook, so every archive path gets it, not just this one.
      // The lane.archived automation runs from the lane's lifecycle event.
      await runtime.laneService.archive({ laneId });
      releaseLaneRuntimeResources(runtime, laneId);
    },
    delete: async (args?: DeleteLaneArgs): Promise<DeleteLaneResult> => {
      const laneId = requireNonEmptyString(args?.laneId, "laneId");
      const teardownEnv = await buildLaneEnvTeardown(runtime, laneId, { includeArchived: true });
      const release = () => releaseLaneRuntimeResources(runtime, laneId);
      // A background delete answers before it is done: release when it is.
      if (args?.background === true) {
        return runtime.laneService.delete({ ...args, laneId }, { teardownEnv, onDeleted: release });
      }
      const result = await runtime.laneService.delete({ ...(args ?? {}), laneId }, { teardownEnv });
      release();
      return result;
    },
    getLeftoverWorktree: async (args?: { laneId?: string }) => {
      const laneId = requireNonEmptyString(args?.laneId, "laneId");
      return runtime.laneService.getLeftoverWorktree(laneId);
    },
    deleteLeftoverWorktree: async (args?: { laneId?: string }) => {
      const laneId = requireNonEmptyString(args?.laneId, "laneId");
      return runtime.laneService.deleteLeftoverWorktree(laneId);
    },
    archiveAndReclaim: async (args?: ArchiveAndReclaimLaneArgs) => {
      const laneId = requireNonEmptyString(args?.laneId, "laneId");
      if (args?.confirmation !== "RECLAIM") {
        throw new Error('archiveAndReclaim requires confirmation: "RECLAIM".');
      }
      const teardownEnv = await buildLaneEnvTeardown(runtime, laneId, { includeArchived: true });
      const result = await runtime.laneService.archiveAndReclaim(
        {
          laneId,
          confirmation: "RECLAIM",
          ...(args.forceDirty === true ? { forceDirty: true } : {}),
        },
        {
          onArchived: () => releaseLaneRuntimeResources(runtime, laneId),
          teardownEnv,
        },
      );
      return result;
    },
    unarchive: async (args?: { laneId?: string }) => {
      const laneId = requireNonEmptyString(args?.laneId, "laneId");
      const result = await runtime.laneService.unarchive({ laneId });
      try {
        await restoreUnarchivedLaneRuntime(runtime, laneId, {
          worktreeRecreated: result.worktreeRecreated === true,
          onDockerError: (error) => {
            runtime.logger.warn("lane_env_setup.post_unarchive_docker_failed", {
              laneId,
              error: getErrorMessage(error),
            });
          },
        });
        return result;
      } catch (error) {
        return { ...result, setupWarning: getErrorMessage(error) };
      }
    },
    initEnv: async (args?: { laneId?: string }): Promise<LaneEnvInitProgress> => {
      const laneEnvironmentService = requireService(runtime.laneEnvironmentService, "Lane environment service not available.");
      const laneId = requireNonEmptyString(args?.laneId, "laneId");
      return runLaneEnvironmentSetup(laneEnvironmentSetupDeps(runtime, laneEnvironmentService), { laneId });
    },
    getEnvStatus: (args?: { laneId?: string }) =>
      runtime.laneEnvironmentService?.getProgress(requireNonEmptyString(args?.laneId, "laneId")) ?? null,
    getOverlay: async (args?: { laneId?: string }) => {
      const context = await resolveLaneOverlayContextForRuntime(runtime, requireNonEmptyString(args?.laneId, "laneId"));
      return context.overrides;
    },
    // Keys and passwords stay hidden here; the RPC server gives the desktop the real ones.
    listTemplates: () => (runtime.laneTemplateService?.listTemplates() ?? []).map(hideLaneTemplateSecrets),
    getTemplate: (args?: { templateId?: string }) => {
      const template = runtime.laneTemplateService?.getTemplate(requireNonEmptyString(args?.templateId, "templateId"));
      return template ? hideLaneTemplateSecrets(template) : null;
    },
    getDefaultTemplate: () => runtime.laneTemplateService?.getDefaultTemplateId() ?? null,
    setDefaultTemplate: (args?: { templateId?: string | null }) => {
      requireService(runtime.laneTemplateService, "Lane template service not available.").setDefaultTemplateId(args?.templateId ?? null);
    },
    applyTemplate: async (args?: ApplyLaneTemplateArgs): Promise<LaneEnvInitProgress> => {
      // runLaneEnvironmentSetup throws "Lane template service not available." itself.
      const laneEnvironmentService = requireService(runtime.laneEnvironmentService, "Lane environment service not available.");
      const laneId = requireNonEmptyString(args?.laneId, "laneId");
      const templateId = requireNonEmptyString(args?.templateId, "templateId");
      return runLaneEnvironmentSetup(laneEnvironmentSetupDeps(runtime, laneEnvironmentService), { laneId, templateId });
    },
    saveTemplate: (args?: { template?: unknown }) => {
      const template = args?.template;
      if (!template || typeof template !== "object" || Array.isArray(template)) {
        throw new Error("Lane template payload is required.");
      }
      requireService(runtime.laneTemplateService, "Lane template service not available.").saveTemplate(template as Parameters<NonNullable<AdeRuntime["laneTemplateService"]>["saveTemplate"]>[0]);
    },
    // An agent in a chat asks the person first (`approval` is the RPC server's stamp).
    deleteTemplate: async (args?: { templateId?: string; approval?: SettingChangeApproval }) => {
      const templates = requireService(runtime.laneTemplateService, "Lane template service not available.");
      const templateId = requireNonEmptyString(args?.templateId, "templateId");
      const name = templates.getTemplate(templateId)?.name ?? templateId;
      const answer = await askBeforeSettingChange(settingCardChatInput(runtime), args?.approval ?? { by: "agent", chatSessionId: null }, {
        key: `delete-template\n${templateId}`,
        title: `Remove the lane template "${name}"?`,
        reason: "It goes away on every computer that has this project.",
        link: `${BRAND.LINK_SCHEME_FOR_NEW_LINKS}://settings/lanes-git.lane-templates`,
        yes: "Remove it",
      }, async () => templates.deleteTemplate(templateId));
      if (answer !== true) {
        throw new AdeExpectedError(answer === "timed_out" ? "Nobody answered, so the template was kept." : "The person kept the template.", "user");
      }
    },
    getDependencyStatus: (args?: GetLaneDependencyStatusArgs): Promise<LaneDependencyStatus> =>
      readLaneDependencyStatus(laneDependencyStatusDeps(runtime), { refresh: args?.refresh === true }),
    acknowledgeDependencyStatus: (args?: AcknowledgeLaneDependencyStatusArgs): Promise<LaneDependencyStatus> => {
      const lockfiles = Array.isArray(args?.lockfiles)
        ? args.lockfiles.filter((entry): entry is string => typeof entry === "string" && entry.trim().length > 0)
        : undefined;
      // Only an omitted list means "all"; an empty one changes nothing.
      if (lockfiles && lockfiles.length === 0) {
        return readLaneDependencyStatus(laneDependencyStatusDeps(runtime), { refresh: true });
      }
      return acknowledgeLaneDependencyStatus(laneDependencyStatusDeps(runtime), lockfiles ? { lockfiles } : {});
    },
    portGetLease: async (args?: { laneId?: string }) => {
      const laneId = requireNonEmptyString(args?.laneId, "laneId");
      await ensureActiveLanePortLease(runtime, laneId);
      return runtime.portAllocationService?.getLease(laneId) ?? null;
    },
    portListLeases: () => runtime.portAllocationService?.listLeases() ?? [],
    portAcquire: async (args?: { laneId?: string }) => {
      const lease = await ensureActiveLanePortLease(runtime, requireNonEmptyString(args?.laneId, "laneId"));
      if (!lease) throw new Error("Port allocation service not available.");
      return lease;
    },
    portRelease: async (args?: { laneId?: string }) => {
      const laneId = requireNonEmptyString(args?.laneId, "laneId");
      await resolveLane(runtime, laneId);
      releaseLaneRuntimeResources(runtime, laneId);
    },
    portListConflicts: () => runtime.portAllocationService?.listConflicts() ?? [],
    portRecoverOrphans: async () => {
      if (!runtime.portAllocationService) return [];
      const validIds = new Set(await resolveActiveLaneIds(runtime));
      return runtime.portAllocationService.recoverOrphans(validIds);
    },
    proxyGetStatus: (): ProxyStatus => runtime.laneProxyService?.getStatus() ?? { running: false, proxyPort: 8080, routes: [] },
    proxyStart: (args?: { port?: number }) => requireService(runtime.laneProxyService, "Proxy service not available.").start(args?.port),
    proxyStop: async () => {
      await runtime.laneProxyService?.stop();
    },
    proxyAddRoute: async (args?: { laneId?: string; targetPort?: number }) => {
      const laneId = requireNonEmptyString(args?.laneId, "laneId");
      const targetPort = args?.targetPort;
      if (!Number.isInteger(targetPort) || Number(targetPort) <= 0) {
        throw new Error("targetPort must be a positive integer.");
      }
      const lane = await resolveLane(runtime, laneId);
      return requireService(runtime.laneProxyService, "Proxy service not available.").addRoute(laneId, Number(targetPort), lane.name);
    },
    proxyRemoveRoute: (args?: { laneId?: string }) =>
      runtime.laneProxyService?.removeRoute(requireNonEmptyString(args?.laneId, "laneId")),
    proxyGetPreviewInfo: (args?: { laneId?: string }) =>
      ensureLanePreviewInfo(runtime, requireNonEmptyString(args?.laneId, "laneId")),
    oauthGetStatus: () => runtime.oauthRedirectService?.getStatus() ?? { enabled: false, routingMode: "state-parameter", activeSessions: [], callbackPaths: [] },
    oauthUpdateConfig: (args?: Record<string, unknown>) => {
      requireService(runtime.oauthRedirectService, "OAuth redirect service not available.").updateConfig(args ?? {});
    },
    oauthGenerateRedirectUris: (args?: { provider?: string }) =>
      runtime.oauthRedirectService?.generateRedirectUris(args?.provider) ?? [],
    oauthEncodeState: (args?: { laneId?: string; originalState?: string }) =>
      requireService(runtime.oauthRedirectService, "OAuth redirect service not available.").encodeState(
        requireNonEmptyString(args?.laneId, "laneId"),
        typeof args?.originalState === "string" ? args.originalState : "",
      ),
    oauthDecodeState: (args?: { encodedState?: string }) =>
      runtime.oauthRedirectService?.decodeState(requireNonEmptyString(args?.encodedState, "encodedState")) ?? null,
    oauthListSessions: () => runtime.oauthRedirectService?.listSessions() ?? [],
    diagnosticsGetStatus: async () => {
      const laneIds = await resolveActiveLaneIds(runtime);
      return runtime.runtimeDiagnosticsService?.getStatus(laneIds) ?? {
        lanes: [],
        proxyRunning: false,
        proxyPort: runtime.laneProxyService?.getStatus().proxyPort ?? 0,
        totalRoutes: 0,
        activeConflicts: 0,
        fallbackLanes: [],
      };
    },
    diagnosticsGetLaneHealth: (args?: { laneId?: string }) =>
      runtime.runtimeDiagnosticsService?.getLaneHealth(requireNonEmptyString(args?.laneId, "laneId")) ?? null,
    diagnosticsRunHealthCheck: async (args?: { laneId?: string }) => {
      const laneId = requireNonEmptyString(args?.laneId, "laneId");
      await resolveLane(runtime, laneId);
      return requireService(runtime.runtimeDiagnosticsService, "Runtime diagnostics service not available.").checkLaneHealth(laneId);
    },
    diagnosticsRunFullCheck: async () => {
      const laneIds = await resolveActiveLaneIds(runtime);
      return runtime.runtimeDiagnosticsService?.checkAllLanes(laneIds) ?? [];
    },
    diagnosticsActivateFallback: async (args?: { laneId?: string }) => {
      const laneId = requireNonEmptyString(args?.laneId, "laneId");
      await resolveLane(runtime, laneId);
      runtime.runtimeDiagnosticsService?.activateFallback(laneId);
    },
    diagnosticsDeactivateFallback: async (args?: { laneId?: string }) => {
      const laneId = requireNonEmptyString(args?.laneId, "laneId");
      await resolveLane(runtime, laneId);
      runtime.runtimeDiagnosticsService?.deactivateFallback(laneId);
    },
  };
}

// Bridge provider sign-in status transitions onto each runtime's event buffer
// so remote/web clients (which drain runtimeEvents over the sync/relay channel)
// mirror them, exactly like desktop windows do over IPC. Registered once per
// runtime; the listeners are detached when the runtime is disposed.
const authStatusBridgedRuntimes = new WeakSet<AdeRuntime>();
function ensureAuthStatusRelayBridges(runtime: AdeRuntime): void {
  if (!runtime.eventBuffer || authStatusBridgedRuntimes.has(runtime)) return;
  authStatusBridgedRuntimes.add(runtime);
  const push = (kind: string, event: unknown): void => {
    try {
      runtime.eventBuffer.push({
        timestamp: new Date().toISOString(),
        category: "runtime",
        payload: { kind, event },
      });
    } catch {
      // A full/broken buffer must not break the sign-in flow.
    }
  };
  const unsubscribeOpenCode = addOpenCodeOAuthStatusListener((event) => push("opencodeOAuthStatus", event));
  const unsubscribePi = addPiAuthStatusListener((event) => push("piAuthStatus", event));
  const unsubscribeCursor = addCursorSdkAuthStatusListener((event) => push("cursorAuthStatus", event));
  const dispose = runtime.dispose;
  // Pass the reason on and return the teardown, so a brain exit still waits
  // for it and a removed project's devices still stop.
  runtime.dispose = (reason) => {
    unsubscribeOpenCode();
    unsubscribePi();
    unsubscribeCursor();
    return dispose(reason);
  };
}

function buildAiDomainService(runtime: AdeRuntime): OpaqueService | null {
  const aiIntegrationService = runtime.aiIntegrationService;
  if (!aiIntegrationService) return null;
  ensureAuthStatusRelayBridges(runtime);
  /**
   * Drop the readiness caches after a key changed.
   *
   * Never throws: the store mutation has already succeeded by the time this
   * runs, so a missing cache must not turn a saved key into a failed call.
   */
  const invalidateReadiness = (provider: string): void => {
    try {
      aiIntegrationService.invalidateProviderReadinessCaches();
    } catch (error) {
      runtime.logger.warn("ai.machine_api_key_cache_invalidation_failed", {
        provider,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  };
  const accountSettingsStore = runtime.accountSettingsStore;
  // OpenCode account changes are provider-account decisions, recorded like
  // Claude and Codex accounts: the harness family only, never the upstream
  // provider, label or account.
  const captureOpenCodeAccount = providerAccountAnalyticsCapture(runtime.productAnalyticsService, "api");
  const captureOpenCodeAccountOutcome = <T extends { ok: boolean }>(
    action: "account_created" | "account_signed_out" | "default_selected",
    result: T,
  ): T => {
    if (result.ok) captureOpenCodeAccount(action, "completed", "opencode");
    return result;
  };
  const buildOpenCodeAuthDeps = (): OpenCodeAuthDeps => ({
    projectRoot: runtime.projectRoot,
    projectConfig: runtime.projectConfigService.getEffective(),
    logger: runtime.logger,
    // Cloud logins are saved to the ADE account through the brain's store.
    accountSettings: accountSettingsStore
      ? {
          isSignedIn: () => runtime.accountAuthService?.getStatus().signedIn === true,
          get: (scope, key) => accountSettingsStore.get(scope, key),
          set: (scope, key, value) => accountSettingsStore.set(scope, key, value),
        }
      : null,
  });
  return {
    getStatus: (args?: { force?: boolean; refreshOpenCodeInventory?: boolean }) =>
      buildAiSettingsStatus(aiIntegrationService, args),
    // Jev decisions for renderer features and `ade actions run`. A runtime
    // without the helper answers like a failed call: null, use the fallback.
    jevDecide: (args?: JevDecideRequest) =>
      runtime.jevService && args ? runtime.jevService.decide(args) : Promise.resolve(null),
    jevStatus: () => runtime.jevService?.status() ?? null,
    // "Continue chats after restarts" for the machine this runtime runs on,
    // one value per machine (Settings › Chat). The brain reads it when it
    // decides a resume, so the action answers for its own machine.
    getContinueAfterRestart: () => ({ enabled: resolveContinueAfterRestart() }),
    // The update track this machine follows (`~/.ade/update-track.json`), for
    // its page under Settings › Machines. Null: no choice saved, so it follows
    // the track of the build it runs. Read only: a switch is guarded and runs
    // on that machine.
    getMachineUpdateTrack: () => ({ track: readSavedUpdateTrack()?.track ?? null }),
    setContinueAfterRestart: (args?: { enabled?: boolean }) => {
      if (typeof args?.enabled !== "boolean") throw new Error("enabled must be true or false.");
      writeSavedContinueAfterRestart(args.enabled);
      return { enabled: args.enabled };
    },
    // This machine's provider behavior (Settings › Providers, scoped to the
    // machine the page shows). The brain reads the file at each launch.
    getProviderMachineSettings: () => getProviderMachineSettingsSnapshot(),
    setProviderMachineSettings: (args?: ProviderMachineSettingsUpdate) => updateProviderMachineSettings(args ?? { patch: {} }),
    opencodeAuthMethods: () => listOpenCodeAuthMethods(buildOpenCodeAuthDeps()),
    opencodeOAuthStart: (args?: { providerId?: string; methodIndex?: number; inputs?: Record<string, string> }) =>
      startOpenCodeOAuth(buildOpenCodeAuthDeps(), {
        providerId: requireNonEmptyString(args?.providerId, "providerId"),
        methodIndex: typeof args?.methodIndex === "number" ? args.methodIndex : 0,
        inputs: args?.inputs,
      }),
    opencodeOAuthCancel: (args?: { providerId?: string }) => {
      cancelOpenCodeOAuth({ providerId: requireNonEmptyString(args?.providerId, "providerId") });
    },
    setOpencodeProviderKey: (args?: { providerId?: string; key?: string }) =>
      setOpenCodeProviderKey(buildOpenCodeAuthDeps(), {
        providerId: requireNonEmptyString(args?.providerId, "providerId"),
        key: requireNonEmptyString(args?.key, "key"),
      }),
    clearOpencodeProviderKey: (args?: { providerId?: string }) =>
      clearOpenCodeProviderKey(buildOpenCodeAuthDeps(), {
        providerId: requireNonEmptyString(args?.providerId, "providerId"),
      }),
    opencodeAccounts: (args?: { providerId?: string | null }) =>
      listOpenCodeAccounts(buildOpenCodeAuthDeps(), { providerId: args?.providerId ?? null }),
    opencodeAccountActivate: async (args?: { id?: string }) =>
      captureOpenCodeAccountOutcome(
        "default_selected",
        await activateOpenCodeAccount(buildOpenCodeAuthDeps(), { id: requireNonEmptyString(args?.id, "id") }),
      ),
    opencodeAccountRename: (args?: { id?: string; label?: string }) =>
      renameOpenCodeAccount(buildOpenCodeAuthDeps(), {
        id: requireNonEmptyString(args?.id, "id"),
        label: requireNonEmptyString(args?.label, "label"),
      }),
    opencodeAccountRemove: async (args?: { id?: string }) =>
      captureOpenCodeAccountOutcome(
        "account_signed_out",
        await removeOpenCodeAccount(buildOpenCodeAuthDeps(), { id: requireNonEmptyString(args?.id, "id") }),
      ),
    opencodeCloudConnect: async (args?: {
      providerId?: string;
      methodIndex?: number;
      inputs?: Record<string, string>;
      label?: string;
    }) =>
      captureOpenCodeAccountOutcome(
        "account_created",
        await connectOpenCodeCloudLogin(buildOpenCodeAuthDeps(), {
          providerId: requireNonEmptyString(args?.providerId, "providerId"),
          methodIndex: typeof args?.methodIndex === "number" ? args.methodIndex : 0,
          inputs: args?.inputs,
          ...(typeof args?.label === "string" ? { label: args.label } : {}),
        }),
      ),
    // Diagnostics report on ADE's pinned CLI on the machine this runtime runs
    // on. Exposed as an action so Settings can show another machine's copy
    // through that machine's own runtime, rather than reading This
    // computer's answer and labelling it theirs.
    acpProviderDiagnostics: (args?: { provider?: string; runDoctor?: boolean }) => {
      return collectAcpProviderDiagnostics({
        provider: requireAcpProvider(args?.provider),
        cwd: runtime.projectRoot,
        ...(args?.runDoctor === true ? { runDoctor: true } : {}),
      });
    },
    // "Run doctor": the person asked, so unlike the page-open read above it
    // counts as use and wakes a sleeping cloud computer.
    runAcpProviderDoctor: (args?: { provider?: string }) => {
      return collectAcpProviderDiagnostics({ provider: requireAcpProvider(args?.provider), cwd: runtime.projectRoot, runDoctor: true });
    },
    piLoginProviders: () => listPiLoginProviders(),
    piLoginStart: async (args?: { providerId?: string; method?: "oauth" | "api_key" }) => {
      const providerId = requireNonEmptyString(args?.providerId, "providerId");
      const result = await startPiLogin({
        providerId,
        ...(args?.method ? { method: args.method } : {}),
      });
      // The one "login changed" path, here as on the IPC handler, so a
      // remote runtime or `ade actions run` sign-in reads fresh too.
      if (result.ok) noteProviderLoginChanged("pi");
      return result;
    },
    piLoginSubmit: (args?: { providerId?: string; requestId?: string; value?: string }) =>
      submitPiLoginPrompt({
        providerId: requireNonEmptyString(args?.providerId, "providerId"),
        requestId: requireNonEmptyString(args?.requestId, "requestId"),
        value: typeof args?.value === "string" ? args.value : "",
      }),
    piLoginCancel: (args?: { providerId?: string }) => {
      cancelPiLogin({ providerId: requireNonEmptyString(args?.providerId, "providerId") });
    },
    cursorAuthStatus: () => getCursorSdkAuthStatus(),
    cursorAuthLogin: async () => {
      const result = await loginCursorSdk();
      if (result.ok) {
        noteProviderLoginChanged("cursor");
        try {
          aiIntegrationService.invalidateProviderReadinessCaches();
        } catch (error) {
          runtime.logger.warn("ai.cursor_auth_cache_invalidation_failed", {
            error: error instanceof Error ? error.message : String(error),
          });
        }
      }
      return result;
    },
    cursorAuthLogout: async () => {
      const result = await logoutCursorSdk();
      if (result.ok) noteProviderLoginChanged("cursor");
      try {
        aiIntegrationService.invalidateProviderReadinessCaches();
      } catch (error) {
        runtime.logger.warn("ai.cursor_auth_cache_invalidation_failed", {
          error: error instanceof Error ? error.message : String(error),
        });
      }
      return result;
    },
    cursorAuthCancel: () => {
      cancelCursorSdkLogin();
    },
    // Custom providers: every model a harness can reach outside its own
    // sign-in, a one-token live check, and the terminal launcher's env.
    listHarnessRoutes: (args?: { harness?: unknown }) => {
      const catalog = listHarnessRouteCatalog();
      // A key for OpenCode Go or Zen that came through the account has no models here yet.
      probeOpenCodeKeyModelsInBackground({
        projectRoot: runtime.projectRoot,
        projectConfig: runtime.projectConfigService.get().effective,
        logger: runtime.logger,
      });
      // Echo a valid filter so a text formatter (`ade harness routes
      // --harness claude`) can show just that harness; the catalog itself is
      // harness-independent.
      return isHarnessPresetBody(args?.harness) ? { ...catalog, harness: args.harness } : catalog;
    },
    testHarnessRoute: (args?: { harness?: unknown; source?: unknown; model?: unknown }) =>
      testHarnessRoute({ harness: args?.harness, source: args?.source, model: args?.model }),
    harnessLaunchEnv: async (args?: { presetId?: string; shell?: string }) => {
      const presetId = requireNonEmptyString(args?.presetId, "presetId");
      // A translated route needs ADE's proxy running before it can resolve,
      // exactly as a chat or CLI launch does.
      await prepareHarnessLaunch({ provider: "", presetId });
      return buildHarnessLaunchEnv(
        {
          presetId,
          ...(args?.shell === "pwsh" || args?.shell === "bash" || args?.shell === "zsh" ? { shell: args.shell } : {}),
        },
        (id) => resolveHarnessPresetForLaunch(id),
      );
    },
    refreshModelsDev: async () => {
      try {
        await refreshModelsDevNow();
      } catch {
        // Surfaced via lastFetchedAt staleness; never throw from a refresh nudge.
      }
      return { lastFetchedAt: getModelsDevLastFetchedAt() };
    },
    getOpenCodeRuntimeDiagnostics: async () => {
      const { getOpenCodeRuntimeDiagnostics } = await import("../opencode/openCodeServer");
      const { servers } = getOpenCodeRuntimeDiagnostics();
      const sharedCount = servers.filter((server) => server.shared).length;
      return { sharedCount, dedicatedCount: servers.length - sharedCount, entries: servers };
    },
    isOpenCodeInstalled: async () => {
      const { resolveOpenCodeBinary } = await import("../opencode/openCodeBinaryManager");
      const info = resolveOpenCodeBinary();
      return { installed: Boolean(info.path), source: info.source };
    },
    // The pinned Muse binary on THIS machine. `ensureMuseBinary` starts a
    // background fetch and returns at once (330-470 MB must not hold a remote
    // action open); callers poll `museBinaryStatus` for progress.
    museBinaryStatus: async () => {
      const { getMuseBinaryStatus } = await import("../ai/museExecutable");
      return getMuseBinaryStatus();
    },
    ensureMuseBinary: async () => {
      const { startMuseBinaryFetch } = await import("../ai/museExecutable");
      return startMuseBinaryFetch();
    },
    // ADE's pinned copy of any provider's tool on THIS machine, for the
    // Settings rows and chat cards of a chat or lane that lives here.
    // `pinnedToolDownload` starts (or joins) the download and returns at
    // once; callers poll `pinnedToolStatus` for progress.
    // `open`: a model surface opened this provider's page (the picker, its
    // Settings page), so a missing agent the machine shows signs of using
    // starts downloading now and the read already reports it.
    pinnedToolStatus: async (args?: { provider?: string; open?: boolean }) => {
      const provider = requireNonEmptyString(args?.provider, "provider");
      if (args?.open === true) requestAgentToolForModels(provider, { kind: provider === "cursor" ? "cli" : "chat" });
      const { getPinnedProviderToolStatus } = await import("../ai/pinnedProviderTools");
      return getPinnedProviderToolStatus(provider);
    },
    // What a provider's agent receives when a lane chat starts on THIS
    // machine: ADE's own text, the user's and project's files, and the
    // measured first turn: a provider page's Initial context window.
    getProviderContextInventory: async (args?: unknown) => {
      const { getProviderContextInventory } = await import("../ai/providerContextInventory");
      return getProviderContextInventory(
        {
          projectRoot: runtime.projectRoot,
          agentChatService: runtime.agentChatService ?? null,
          logger: runtime.logger,
        },
        args,
      );
    },
    pinnedToolDownload: async (args?: { provider?: string }) => {
      const provider = requireNonEmptyString(args?.provider, "provider");
      const { startPinnedProviderToolDownload } = await import("../ai/pinnedProviderTools");
      return startPinnedProviderToolDownload(provider);
    },
    // Antigravity sign-in on THIS machine: the ACP `authenticate` request run
    // by ADE's pinned agent here. A browser elsewhere pastes the 127.0.0.1
    // address Google ended on (`antigravitySignInComplete`), which is forwarded
    // to the agent's listener on this machine only.
    antigravitySignInStatus: async () => {
      const { getAntigravitySignInState } = await import("../ai/antigravitySignIn");
      return getAntigravitySignInState();
    },
    antigravitySignInStart: async (args?: AntigravitySignInStartArgs) => {
      const { startAntigravitySignIn, setAntigravitySignInLogger } = await import("../ai/antigravitySignIn");
      setAntigravitySignInLogger(runtime.logger);
      return startAntigravitySignIn(args as AntigravitySignInStartArgs);
    },
    antigravitySignInComplete: async (args?: AntigravitySignInCompleteArgs) => {
      const { completeAntigravitySignIn } = await import("../ai/antigravitySignIn");
      return completeAntigravitySignIn({
        flowId: requireNonEmptyString(args?.flowId, "flowId"),
        callbackUrl: requireNonEmptyString(args?.callbackUrl, "callbackUrl"),
      });
    },
    antigravitySignInCancel: async (args?: AntigravitySignInCancelArgs) => {
      const { cancelAntigravitySignIn } = await import("../ai/antigravitySignIn");
      return cancelAntigravitySignIn({ flowId: requireNonEmptyString(args?.flowId, "flowId") });
    },
    // An agent CLI's own sign-in (Grok, Devin, Muse, Copilot, Droid, Kimi) on
    // THIS machine: ADE's pinned copy runs here in a private PTY, and the
    // result is the login it saved here. The person's to start (Settings).
    cliLoginStart: async (args?: AgentCliLoginStartArgs) => {
      const { getMachineAgentCliLoginRunner } = await import("../ai/machineAgentCliLoginRunner");
      return getMachineAgentCliLoginRunner().start(args as AgentCliLoginStartArgs);
    },
    cliLoginStatus: async (args?: AgentCliLoginRefArgs) => {
      const { getMachineAgentCliLoginRunner } = await import("../ai/machineAgentCliLoginRunner");
      // A sign-in that succeeded already dropped that provider's cached
      // answers (the runner's `onSignedIn`); other providers keep theirs.
      return getMachineAgentCliLoginRunner().status(requireNonEmptyString(args?.loginId, "loginId"));
    },
    cliLoginSubmitCode: async (args?: AgentCliLoginSubmitCodeArgs) => {
      const { getMachineAgentCliLoginRunner } = await import("../ai/machineAgentCliLoginRunner");
      return getMachineAgentCliLoginRunner().submitCode(
        requireNonEmptyString(args?.loginId, "loginId"),
        requireNonEmptyString(args?.code, "code"),
      );
    },
    cliLoginCancel: async (args?: AgentCliLoginRefArgs) => {
      const { getMachineAgentCliLoginRunner } = await import("../ai/machineAgentCliLoginRunner");
      return getMachineAgentCliLoginRunner().cancel(requireNonEmptyString(args?.loginId, "loginId"));
    },
    // Settings > Providers > Muse Code on THIS machine: plugins, marketplaces,
    // skills, hooks, computer use and feedback, through a short-lived
    // Settings-owned `muse serve` host per page visit (never a chat's host).
    museSettings: async (args?: { handleId?: string; request?: unknown }) => {
      const { runMuseSettingsFor, parseMuseSettingsRunArgs } = await import("../ai/museSettingsService");
      return runMuseSettingsFor(
        {
          projectRoot: runtime.projectRoot,
          logger: runtime.logger,
          clientVersion: process.env.ADE_CLI_VERSION?.trim() || undefined,
        },
        parseMuseSettingsRunArgs(args),
      );
    },
    museSettingsClose: async (args?: { handleId?: string }) => {
      const { closeMuseSettingsHost } = await import("../ai/museSettingsService");
      await closeMuseSettingsHost(requireNonEmptyString(args?.handleId, "handleId"));
      return { ok: true as const };
    },
    verifyApiKeyConnection: (args?: { provider?: string }) =>
      aiIntegrationService.verifyApiKeyConnection(requireNonEmptyString(args?.provider, "provider")),
    // The one-provider sign-in check: it runs that provider's own check (its
    // CLI, agent or SDK) on this machine, within 20 s.
    verifyProviderSignIn: (args?: { provider?: string }) =>
      aiIntegrationService.verifyProviderSignIn(requireNonEmptyString(args?.provider, "provider")),
    storeApiKey: (args?: { provider?: string; key?: string }) =>
      aiIntegrationService.storeApiKey(
        requireNonEmptyString(args?.provider, "provider"),
        requireNonEmptyString(args?.key, "key"),
      ),
    deleteApiKey: (args?: { provider?: string }) =>
      aiIntegrationService.deleteApiKey(requireNonEmptyString(args?.provider, "provider")),
    listApiKeys: () => aiIntegrationService.listApiKeys(),
    // The multi-key credential store, as the desktop's `apiCredentials` IPC
    // exposes it, so Settings can list and edit another machine's keys through
    // that machine's own runtime. Summaries only; a key value never comes back.
    listApiCredentials: (args?: { provider?: string }) =>
      listApiCredentials(typeof args?.provider === "string" && args.provider ? args.provider : undefined),
    getApiCredential: (args?: { provider?: string; credentialId?: string }) =>
      getApiCredentialSummary(
        requireNonEmptyString(args?.provider, "provider"),
        typeof args?.credentialId === "string" && args.credentialId ? args.credentialId : undefined,
      ),
    storeApiCredential: (args?: Partial<ApiCredentialStoreArgs>) => {
      const provider = requireNonEmptyString(args?.provider, "provider");
      const credentialId = storeApiCredential({
        ...(args as ApiCredentialStoreArgs),
        provider,
        label: typeof args?.label === "string" ? args.label : "",
        key: requireNonEmptyString(args?.key, "key"),
      });
      invalidateReadiness(provider);
      requestSavedKeyAgentTool(provider);
      return getApiCredentialSummary(provider, credentialId);
    },
    removeApiCredential: (args?: { provider?: string; credentialId?: string }) => {
      const provider = requireNonEmptyString(args?.provider, "provider");
      removeApiCredential(
        provider,
        typeof args?.credentialId === "string" && args.credentialId ? args.credentialId : undefined,
      );
      invalidateReadiness(provider);
    },
    updateConfig: (partial?: Partial<AiConfig>) => {
      const projectConfigService = requireService(runtime.projectConfigService, "Project config service not available.");
      projectConfigService.updateAiConfig(partial ?? {});
      void runtime.agentChatService?.refreshScheduledWork();
    },
    listCursorCloudRepositories: (args?: { refresh?: boolean }) =>
      aiIntegrationService.listCursorCloudRepositories({ refresh: args?.refresh === true }),
    listCursorCloudAgents: (args?: { includeArchived?: boolean; limit?: number; cursor?: string | null }) =>
      aiIntegrationService.listCursorCloudAgents(args ?? {}),
    listCursorCloudRuns: (args?: { agentId?: string; limit?: number; cursor?: string | null }) =>
      aiIntegrationService.listCursorCloudRuns({
        agentId: requireNonEmptyString(args?.agentId, "agentId"),
        ...(args?.limit !== undefined ? { limit: args.limit } : {}),
        ...(args?.cursor !== undefined ? { cursor: args.cursor } : {}),
      }),
    createCursorCloudRun: (args: Parameters<typeof aiIntegrationService.createCursorCloudRun>[0]) =>
      aiIntegrationService.createCursorCloudRun(args),
    getCursorCloudLaneSecretNames: (args?: { laneId?: string }) =>
      aiIntegrationService.getCursorCloudLaneSecretNames(requireNonEmptyString(args?.laneId, "laneId")),
    archiveCursorCloudAgent: (args?: { agentId?: string }) =>
      aiIntegrationService.archiveCursorCloudAgent(requireNonEmptyString(args?.agentId, "agentId")),
    unarchiveCursorCloudAgent: (args?: { agentId?: string }) =>
      aiIntegrationService.unarchiveCursorCloudAgent(requireNonEmptyString(args?.agentId, "agentId")),
    deleteCursorCloudAgent: (args?: { agentId?: string }) =>
      aiIntegrationService.deleteCursorCloudAgent(requireNonEmptyString(args?.agentId, "agentId")),
    getCursorCloudAgent: (args?: { agentId?: string }) =>
      aiIntegrationService.getCursorCloudAgent(requireNonEmptyString(args?.agentId, "agentId")),
    getCursorAgentUsage: (args?: { agentId?: string; runId?: string | null }) =>
      aiIntegrationService.getCursorAgentUsage({
        agentId: requireNonEmptyString(args?.agentId, "agentId"),
        ...(typeof args?.runId === "string" ? { runId: args.runId } : {}),
      }),
    listCursorCloudArtifacts: async (args?: { agentId?: string }) => {
      const items = await aiIntegrationService.listCursorCloudArtifacts(requireNonEmptyString(args?.agentId, "agentId"));
      return items.map((entry) => ({
        path: entry.path,
        ...(typeof entry.sizeBytes === "number" ? { sizeBytes: entry.sizeBytes } : {}),
        ...(entry.updatedAt !== undefined ? { updatedAt: entry.updatedAt } : {}),
        ...(entry.mimeType !== undefined ? { mimeType: entry.mimeType } : {}),
      }));
    },
    downloadCursorCloudArtifact: (args?: { agentId?: string; path?: string }) =>
      aiIntegrationService.downloadCursorCloudArtifact({
        agentId: requireNonEmptyString(args?.agentId, "agentId"),
        path: requireNonEmptyString(args?.path, "path"),
      }),
    cursorCloudStreamRun: (args?: { agentId?: string; runId?: string }) => {
      const agentId = requireNonEmptyString(args?.agentId, "agentId");
      const runId = requireNonEmptyString(args?.runId, "runId");
      return { subscriptionId: `cursor-cloud-stream-${agentId}-${runId}` };
    },
    cancelCursorCloudRun: (args?: { agentId?: string; runId?: string }) =>
      requireService(runtime.agentChatService, "Agent chat service not available.").cancelCursorCloudRun({
        agentId: requireNonEmptyString(args?.agentId, "agentId"),
        runId: requireNonEmptyString(args?.runId, "runId"),
      }),
    cursorCloudFollowUp: (args?: {
      agentId?: string;
      prompt?: string;
      idempotencyKey?: string | null;
      modelId?: string | null;
      serviceTier?: CursorCloudServiceTier | null;
    }) =>
      requireService(runtime.agentChatService, "Agent chat service not available.").cursorCloudFollowUp({
        agentId: requireNonEmptyString(args?.agentId, "agentId"),
        prompt: requireNonEmptyString(args?.prompt, "prompt"),
        ...(args?.idempotencyKey !== undefined ? { idempotencyKey: args.idempotencyKey } : {}),
        ...(args?.modelId !== undefined ? { modelId: args.modelId } : {}),
        ...(args?.serviceTier !== undefined ? { serviceTier: args.serviceTier } : {}),
      }),
    openCursorCloudChat: (args?: {
      cloudAgentId?: string;
      laneId?: string;
      sessionId?: string;
      modelId?: string;
      reasoningEffort?: string | null;
      fastMode?: boolean | null;
      serviceTier?: CursorCloudServiceTier | null;
    }) =>
      requireService(runtime.agentChatService, "Agent chat service not available.").openCursorCloudChat({
        cloudAgentId: requireNonEmptyString(args?.cloudAgentId, "cloudAgentId"),
        laneId: requireNonEmptyString(args?.laneId, "laneId"),
        ...(args?.sessionId ? { sessionId: args.sessionId } : {}),
        ...(args?.modelId ? { modelId: args.modelId } : {}),
        ...(args?.reasoningEffort !== undefined ? { reasoningEffort: args.reasoningEffort } : {}),
        ...(args?.fastMode !== undefined ? { fastMode: args.fastMode } : {}),
        ...(args?.serviceTier !== undefined ? { serviceTier: args.serviceTier } : {}),
      }),
    watchCursorCloudMirror: (args?: { sessionId?: string; watching?: boolean }) => {
      if (typeof args?.watching !== "boolean") {
        throw new Error("Expected 'watching' to be a boolean.");
      }
      requireService(runtime.agentChatService, "Agent chat service not available.").watchCursorCloudMirror({
        sessionId: requireNonEmptyString(args?.sessionId, "sessionId"),
        watching: args.watching,
      });
    },
    getCursorCloudFleet: (args?: { includeArchived?: boolean; limit?: number }) =>
      requireService(runtime.cursorCloudFleetService, "Cursor Cloud fleet not available.").getFleet({
        includeArchived: args?.includeArchived !== false,
        ...(args?.limit !== undefined ? { limit: args.limit } : {}),
      }),
    resolveCursorCloudAgentLane: (args?: { agentId?: string }) =>
      requireService(runtime.cursorCloudFleetService, "Cursor Cloud fleet not available.").resolveLaneForAgent(
        requireNonEmptyString(args?.agentId, "agentId"),
      ),
    pullCursorCloudAgentIntoLane: (args?: { agentId?: string }) =>
      requireService(runtime.cursorCloudFleetService, "Cursor Cloud fleet not available.").pullIntoLane(
        requireNonEmptyString(args?.agentId, "agentId"),
      ),
    stopCursorCloudAgentRun: (args?: { agentId?: string }) =>
      requireService(runtime.cursorCloudFleetService, "Cursor Cloud fleet not available.").stopAgentRun(
        requireNonEmptyString(args?.agentId, "agentId"),
      ),
    listCloudAgents: (args?: { provider?: string; force?: boolean }) =>
      requireService(runtime.cloudAgentsService, "Cloud agents are not available.").list({
        provider: requireCloudAgentProvider(args?.provider),
        ...(args?.force !== undefined ? { force: args.force === true } : {}),
      }),
    openCloudAgent: (args?: { provider?: string; id?: string }) =>
      requireService(runtime.cloudAgentsService, "Cloud agents are not available.").open({
        provider: requireCloudAgentProvider(args?.provider),
        id: requireNonEmptyString(args?.id, "id"),
      }),
    stopCloudAgent: (args?: { provider?: string; id?: string }) =>
      requireService(runtime.cloudAgentsService, "Cloud agents are not available.").stop({
        provider: requireCloudAgentProvider(args?.provider),
        id: requireNonEmptyString(args?.id, "id"),
      }),
    launchCloudAgent: (args?: { provider?: string; prompt?: string; model?: string | null; platform?: string | null; laneId?: string | null }) =>
      requireService(runtime.cloudAgentsService, "Cloud agents are not available.").launch({
        provider: requireCloudAgentProvider(args?.provider),
        prompt: requireNonEmptyString(args?.prompt, "prompt"),
        model: typeof args?.model === "string" ? args.model : null,
        platform: typeof args?.platform === "string" ? args.platform : null,
        laneId: typeof args?.laneId === "string" && args.laneId.trim() ? args.laneId.trim() : null,
      }),
    archiveCloudAgent: (args?: { provider?: string; id?: string; archived?: boolean }) =>
      requireService(runtime.cloudAgentsService, "Cloud agents are not available.").archive({
        provider: requireCloudAgentProvider(args?.provider),
        id: requireNonEmptyString(args?.id, "id"),
        archived: args?.archived !== false,
      }),
  };
}

const AI_SETTINGS_FEATURE_KEYS: AiFeatureKey[] = [
  "narratives",
  "conflict_proposals",
  "terminal_summaries",
  "initial_context",
];

async function buildAiSettingsStatus(
  aiIntegrationService: NonNullable<AdeRuntime["aiIntegrationService"]>,
  options?: { force?: boolean; refreshOpenCodeInventory?: boolean },
): Promise<AiSettingsStatus> {
  const status = await aiIntegrationService.getStatus({
    force: options?.force === true,
    refreshOpenCodeInventory: options?.refreshOpenCodeInventory === true,
  });
  const usageBatch = aiIntegrationService.getDailyUsageBatch(AI_SETTINGS_FEATURE_KEYS);
  return {
    mode: status.mode,
    availableProviders: status.availableProviders,
    models: status.models,
    detectedAuth: status.detectedAuth,
    providerConnections: status.providerConnections,
    runtimeConnections: status.runtimeConnections,
    availableModelIds: status.availableModelIds,
    opencodeBinaryInstalled: status.opencodeBinaryInstalled,
    opencodeBinarySource: status.opencodeBinarySource,
    opencodeInventoryError: status.opencodeInventoryError,
    opencodeProviders: status.opencodeProviders,
    // `ade providers status` tells a list never read from one that has no login.
    opencodeProvidersStale: status.opencodeProvidersStale,
    piInstallation: status.piInstallation,
    apiKeyStore: status.apiKeyStore,
    features: AI_SETTINGS_FEATURE_KEYS.map((feature) => ({
      feature,
      enabled: aiIntegrationService.getFeatureFlag(feature),
      dailyUsage: usageBatch.get(feature) ?? 0,
      dailyLimit: aiIntegrationService.getDailyBudgetLimit(feature),
    })),
    // The `ade-harnesses` skill tells agents to read these two from
    // `ade actions run ai getStatus`; this projection is that call's only
    // source, so dropping them left the documented contract unanswerable from
    // the CLI even though the renderer's IPC status carried them.
    ...(status.harnessPresets?.length ? { harnessPresets: status.harnessPresets } : {}),
    ...(status.providerAccounts?.length ? { providerAccounts: status.providerAccounts } : {}),
    // The phone and other computers read free models from this projection.
    ...(status.freeModels ? { freeModels: status.freeModels } : {}),
  };
}

function clampDockLayout(layout: Record<string, unknown>): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [key, value] of Object.entries(layout)) {
    if (typeof value !== "number" || !Number.isFinite(value)) continue;
    out[key] = Math.max(0, Math.min(100, value));
  }
  return out;
}

type LayoutService = {
  get(args: { layoutId?: unknown }): unknown;
  set(args: { layoutId?: unknown; layout?: unknown }): { layoutId: string; layout: Record<string, number> };
};

function buildLayoutDomainService(runtime: AdeRuntime): LayoutService | null {
  if (!runtime.db) return null;
  return {
    get(args) {
      const layoutId = requireNonEmptyString(args?.layoutId, "layoutId");
      return runtime.db.getJson(`dock_layout:${layoutId}`);
    },
    set(args) {
      const layoutId = requireNonEmptyString(args?.layoutId, "layoutId");
      if (!args || !Object.prototype.hasOwnProperty.call(args, "layout")) {
        throw new Error("Missing required 'layout' object. Pass an explicit null to clear.");
      }
      const rawLayout = args.layout;
      let layout: Record<string, number>;
      if (rawLayout === null) {
        layout = {};
      } else if (rawLayout && typeof rawLayout === "object" && !Array.isArray(rawLayout)) {
        layout = clampDockLayout(rawLayout as Record<string, unknown>);
      } else {
        throw new Error("Expected 'layout' to be a plain object or null.");
      }
      runtime.db.setJson(`dock_layout:${layoutId}`, layout);
      return { layoutId, layout };
    },
  };
}

type TilingTreeService = {
  get(args: { layoutId?: unknown }): unknown;
  set(args: { layoutId?: unknown; tree?: unknown }): { layoutId: string; tree: unknown };
};

function buildTilingTreeDomainService(runtime: AdeRuntime): TilingTreeService | null {
  if (!runtime.db) return null;
  return {
    get(args) {
      const layoutId = requireNonEmptyString(args?.layoutId, "layoutId");
      return runtime.db.getJson(`tiling_tree:${layoutId}`);
    },
    set(args) {
      const layoutId = requireNonEmptyString(args?.layoutId, "layoutId");
      if (!args || !Object.prototype.hasOwnProperty.call(args, "tree")) {
        throw new Error("Missing required 'tree'. Pass an explicit null to clear.");
      }
      const tree = args.tree;
      if (tree !== null && (typeof tree !== "object" || Array.isArray(tree))) {
        throw new Error("Expected 'tree' to be a plain object or null.");
      }
      runtime.db.setJson(`tiling_tree:${layoutId}`, tree);
      return { layoutId, tree };
    },
  };
}

type TerminalDomainService = {
  list(args?: unknown): unknown;
  read(args?: unknown): Promise<unknown>;
  preview(args?: unknown): Promise<unknown>;
  write(args?: unknown): Promise<unknown>;
  resize(args?: unknown): unknown;
  signal(args?: unknown): unknown;
  activeForChat(args?: unknown): unknown;
  reattachChatCli(args?: unknown): Promise<unknown>;
  watch(args?: unknown): Promise<unknown>;
  unwatch(args?: unknown): unknown;
  listWatches(args?: unknown): unknown;
};

function buildPrDomainService(runtime: AdeRuntime): OpaqueService | null {
  const prService = runtime.prService;
  if (!prService) return null;

  return {
    ...(prService as unknown as OpaqueService),
    // `conditional: true` (newer desktops): `{ prs, signature, notModified }`,
    // so a chat switch whose machine's PR list did not change downloads a
    // signature instead of every PR (half a megabyte on a busy project). Other
    // callers, and every client before this, get the bare array.
    listAll(args?: unknown) {
      const actionArgs = args && typeof args === "object" && !Array.isArray(args)
        ? args as Record<string, unknown>
        : {};
      const laneId = typeof actionArgs.laneId === "string" ? actionArgs.laneId : undefined;
      const prs = prService.listAll(laneId ? { laneId } : {});
      if (actionArgs.conditional !== true) return prs;
      const signature = createHash("sha256").update(JSON.stringify(prs)).digest("hex");
      const ifNoneMatch = typeof actionArgs.ifNoneMatch === "string" ? actionArgs.ifNoneMatch : null;
      return ifNoneMatch === signature
        ? { signature, notModified: true }
        : { prs, signature, notModified: false };
    },
  };
}

function buildGithubDomainService(runtime: AdeRuntime): OpaqueService | null {
  const githubService = runtime.githubService;
  if (!githubService) return null;
  return {
    ...(githubService as unknown as OpaqueService),
    async listRepoLabels(args?: unknown) {
      const actionArgs = asActionRecord(args);
      return githubService.listRepoLabels(
        requireNonEmptyString(actionArgs.owner, "owner"),
        requireNonEmptyString(actionArgs.name, "name"),
      );
    },
    async listRepoAutolinks(args?: unknown) {
      const actionArgs = asActionRecord(args);
      return githubService.listRepoAutolinks(
        requireNonEmptyString(actionArgs.owner, "owner"),
        requireNonEmptyString(actionArgs.name, "name"),
      );
    },
    async createRepoAutolink(args?: unknown) {
      const actionArgs = asActionRecord(args);
      return githubService.createRepoAutolink(
        requireNonEmptyString(actionArgs.owner, "owner"),
        requireNonEmptyString(actionArgs.name, "name"),
        {
          keyPrefix: requireNonEmptyString(actionArgs.keyPrefix, "keyPrefix"),
          urlTemplate: requireNonEmptyString(actionArgs.urlTemplate, "urlTemplate"),
          isAlphanumeric: actionArgs.isAlphanumeric === true,
        },
      );
    },
    async getAppInstallationStatus(args?: unknown) {
      const actionArgs = asActionRecord(args);
      return githubService.getAppInstallationStatus({
        owner: typeof actionArgs.owner === "string" ? actionArgs.owner : undefined,
        name: typeof actionArgs.name === "string" ? actionArgs.name : undefined,
        forceRefresh: actionArgs.forceRefresh === true,
        userRequested: actionArgs.userRequested === true,
      });
    },
    async listRepoCollaborators(args?: unknown) {
      const actionArgs = asActionRecord(args);
      return githubService.listRepoCollaborators(
        requireNonEmptyString(actionArgs.owner, "owner"),
        requireNonEmptyString(actionArgs.name, "name"),
      );
    },
    async listRepoIssues(args?: unknown) {
      const actionArgs = asActionRecord(args);
      const state = actionArgs.state;
      return githubService.listRepoIssues(
        requireNonEmptyString(actionArgs.owner, "owner"),
        requireNonEmptyString(actionArgs.name, "name"),
        {
          state: state === "open" || state === "closed" || state === "all" ? state : "open",
        },
      );
    },
    async getIssue(args?: unknown) {
      const actionArgs = asActionRecord(args);
      const number = typeof actionArgs.number === "number"
        ? actionArgs.number
        : Number(actionArgs.number);
      if (!Number.isInteger(number) || number <= 0) {
        throw new Error("Expected 'number' to be a positive integer.");
      }
      return githubService.getIssue(
        requireNonEmptyString(actionArgs.owner, "owner"),
        requireNonEmptyString(actionArgs.name, "name"),
        number,
      );
    },
    async getRepoIssueSummary(args?: unknown) {
      const actionArgs = asActionRecord(args);
      return githubService.getRepoIssueSummary(
        requireNonEmptyString(actionArgs.owner, "owner"),
        requireNonEmptyString(actionArgs.name, "name"),
      );
    },
    async createIssue(args?: unknown) {
      const actionArgs = asActionRecord(args);
      return githubService.createIssue(
        requireNonEmptyString(actionArgs.owner, "owner"),
        requireNonEmptyString(actionArgs.name, "name"),
        parseGitHubIssueCreateInput(actionArgs.input),
      );
    },
    async listIssueTemplates(args?: unknown) {
      const actionArgs = asActionRecord(args);
      return githubService.listIssueTemplates(
        requireNonEmptyString(actionArgs.owner, "owner"),
        requireNonEmptyString(actionArgs.name, "name"),
      );
    },
    async linkSubIssue(args?: unknown) {
      const actionArgs = asActionRecord(args);
      const parentNumber = Number(actionArgs.parentNumber);
      const childNumber = Number(actionArgs.childNumber);
      if (!Number.isInteger(parentNumber) || parentNumber <= 0 || !Number.isInteger(childNumber) || childNumber <= 0) {
        throw new Error("Expected positive integer 'parentNumber' and 'childNumber'.");
      }
      return githubService.linkSubIssue(
        requireNonEmptyString(actionArgs.owner, "owner"),
        requireNonEmptyString(actionArgs.name, "name"),
        parentNumber,
        childNumber,
      );
    },
    async listIssueTypes(args?: unknown) {
      const actionArgs = asActionRecord(args);
      return githubService.listIssueTypes(requireNonEmptyString(actionArgs.owner, "owner"));
    },
    async getIssueWriteAccess(args?: unknown) {
      const actionArgs = asActionRecord(args);
      return githubService.getIssueWriteAccess(
        requireNonEmptyString(actionArgs.owner, "owner"),
        requireNonEmptyString(actionArgs.name, "name"),
        { force: actionArgs.force === true },
      );
    },
    async updateIssue(args?: unknown) {
      const actionArgs = asActionRecord(args);
      const number = Number(actionArgs.number);
      if (!Number.isInteger(number) || number <= 0) {
        throw new Error("Expected 'number' to be a positive integer.");
      }
      return githubService.updateIssue(
        requireNonEmptyString(actionArgs.owner, "owner"),
        requireNonEmptyString(actionArgs.name, "name"),
        number,
        parseGitHubIssueUpdate(actionArgs.patch),
      );
    },
    async commentOnIssue(args?: unknown) {
      const actionArgs = asActionRecord(args);
      const number = Number(actionArgs.number);
      if (!Number.isInteger(number) || number <= 0) {
        throw new Error("Expected 'number' to be a positive integer.");
      }
      return githubService.commentOnIssue(
        requireNonEmptyString(actionArgs.owner, "owner"),
        requireNonEmptyString(actionArgs.name, "name"),
        number,
        requireNonEmptyString(actionArgs.body, "body"),
      );
    },
    async listRepoMilestones(args?: unknown) {
      const actionArgs = asActionRecord(args);
      return githubService.listRepoMilestones(
        requireNonEmptyString(actionArgs.owner, "owner"),
        requireNonEmptyString(actionArgs.name, "name"),
      );
    },
    async listRepoIssueList(args?: unknown) {
      const actionArgs = asActionRecord(args);
      return githubService.listRepoIssueList(
        requireNonEmptyString(actionArgs.owner, "owner"),
        requireNonEmptyString(actionArgs.name, "name"),
        parseGitHubIssueListState(actionArgs.state),
      );
    },
    async listIssueComments(args?: unknown) {
      const actionArgs = asActionRecord(args);
      const number = typeof actionArgs.number === "number"
        ? actionArgs.number
        : Number(actionArgs.number);
      if (!Number.isInteger(number) || number <= 0) {
        throw new Error("Expected 'number' to be a positive integer.");
      }
      return githubService.listIssueComments(
        requireNonEmptyString(actionArgs.owner, "owner"),
        requireNonEmptyString(actionArgs.name, "name"),
        number,
      );
    },
    async publishCurrentProject(args?: unknown) {
      const actionArgs = asActionRecord(args);
      const isPrivate = actionArgs.isPrivate;
      if (typeof isPrivate !== "boolean") {
        throw new Error("Expected 'isPrivate' to be a boolean.");
      }
      const description = typeof actionArgs.description === "string"
        ? actionArgs.description
        : undefined;
      const owner = typeof actionArgs.owner === "string"
        ? actionArgs.owner.trim()
        : undefined;
      try {
        return await githubService.publishCurrentProject({
          ...(owner ? { owner } : {}),
          name: requireNonEmptyString(actionArgs.name, "name"),
          description,
          isPrivate,
        });
      } catch (error) {
        // The publish dialog answers `github_not_connected`, `remote_already_exists`
        // and `repo_name_taken` with their own screens. A runtime action failure
        // reaches the renderer as its message alone, so the code rides in it,
        // in the `code: message` shape the direct IPC route already uses.
        const code = (error as { code?: unknown } | null)?.code;
        if (typeof code !== "string" || !code.trim() || isErrnoLikeCode(code)) throw error;
        const message = error instanceof Error ? error.message : String(error);
        if (message.startsWith(`${code}:`)) throw error;
        throw carryExpected(
          error,
          Object.assign(new Error(encodeCodedErrorMessage(code, message), { cause: error }), { code }),
        );
      }
    },
    async setToken(args?: unknown) {
      githubService.setToken(readStringActionArg(args, "token"));
      const status = await githubService.getStatus();
      const credentialVerification = await githubService.verifyStoredPat(status);
      return { ...status, credentialVerification };
    },
    async clearToken() {
      githubService.clearToken();
      return githubService.getStatus();
    },
    async setGhAccountSharing(args?: unknown) {
      const enabled = asActionRecord(args).enabled === true;
      await githubService.setGhAccountSharing({ enabled });
      // Reached only after the vault accepted the change; a refusal throws above.
      captureGhAccountSharingAnalytics({ analytics: runtime.productAnalyticsService, surface: "api", enabled });
      // Not an "issues" find: most people share their GitHub sign-in for pull requests, not issues.
      return githubService.getStatus();
    },
    async setAccountCredentialOnComputer(args?: unknown) {
      const record = asActionRecord(args);
      const kind = record.kind === "gh" || record.kind === "pat" ? record.kind : null;
      if (!kind) throw new Error("Expected 'kind' to be 'gh' or 'pat'.");
      const enabled = record.enabled === true;
      await githubService.setAccountCredentialOnComputer({ kind, enabled });
      return githubService.getStatus();
    },
  };
}

function buildLinearIssueTrackerDomainService(runtime: AdeRuntime): OpaqueService | null {
  const tracker = runtime.linearIssueTracker;
  if (!tracker) return null;
  const connectionPrecheckCache: LinearConnectionPrecheckCache = {
    checkedAt: 0,
    connection: null,
  };
  return {
    ...(tracker as unknown as OpaqueService),
    async graphql(args?: unknown) {
      await requireRuntimeLinearConnection(runtime, connectionPrecheckCache);
      return tracker.runGraphQL(parseLinearGraphQLInput(asActionRecord(args)));
    },
    async getStatus() {
      return buildRuntimeLinearConnectionStatus(runtime);
    },
    async getConnectionStatus() {
      return buildRuntimeLinearConnectionStatus(runtime);
    },
    async listIssues(args?: unknown) {
      const actionArgs = asActionRecord(args);
      const issues = await tracker.fetchCandidateIssues({
        projectSlugs: asStringArray(actionArgs.projectSlugs ?? actionArgs.projectSlug ?? actionArgs.projects ?? actionArgs.project),
        stateTypes: asStringArray(actionArgs.stateTypes ?? actionArgs.stateType ?? actionArgs.states ?? actionArgs.state),
      });
      const limit = typeof actionArgs.limit === "number" && Number.isFinite(actionArgs.limit)
        ? Math.max(1, Math.min(100, Math.floor(actionArgs.limit)))
        : 20;
      return issues.slice(0, limit);
    },
    async getQuickView(connection?: LinearConnectionStatus): Promise<CtoLinearQuickView> {
      const nextConnection = connection ?? await buildRuntimeLinearConnectionStatus(runtime);
      if (!nextConnection.connected) return createEmptyLinearQuickView(nextConnection);
      try {
        return await tracker.getQuickView(nextConnection);
      } catch (error) {
        return createEmptyLinearQuickView({
          ...nextConnection,
          connected: false,
          viewerId: null,
          viewerName: null,
          checkedAt: nowIso(),
          message: getErrorMessage(error) || "Linear tracker error",
        });
      }
    },
    async getWorkflowCatalog() {
      const [users, labels, states] = await Promise.all([
        tracker.listUsers(),
        tracker.listLabels(),
        tracker.listWorkflowStates(),
      ]);
      return { users, labels, states };
    },
    async getIssuePickerData() {
      return await tracker.getIssuePickerData();
    },
    // The pictures go into this project's cache on this machine, never a
    // folder the caller names.
    async fetchIssueImages(args?: unknown) {
      const actionArgs = asActionRecord(args);
      const issueId = typeof actionArgs.issueId === "string" ? actionArgs.issueId.trim() : "";
      if (!issueId) throw new Error("fetchIssueImages requires issueId.");
      const scope = actionArgs.scope === "issue" || actionArgs.scope === "comments" ? actionArgs.scope : "all";
      return await tracker.fetchIssueImages({ issueId, scope, cacheDir: resolveAdeLayout(runtime.projectRoot).cacheDir });
    },
    async markIssueDuplicate(args?: unknown) {
      const actionArgs = asActionRecord(args);
      const issueId = typeof actionArgs.issueId === "string" ? actionArgs.issueId.trim() : "";
      const duplicateOfId = typeof actionArgs.duplicateOfId === "string" ? actionArgs.duplicateOfId.trim() : "";
      if (!issueId || !duplicateOfId) throw new Error("markIssueDuplicate requires issueId and duplicateOfId.");
      return await tracker.markIssueDuplicate({ issueId, duplicateOfId });
    },
  };
}

function asStringArray(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value.filter((entry): entry is string => typeof entry === "string" && entry.trim().length > 0)
      .map((entry) => entry.trim());
  }
  if (typeof value === "string" && value.trim().length) {
    return value.split(",").map((entry) => entry.trim()).filter(Boolean);
  }
  return [];
}

async function buildRuntimeLinearConnectionStatus(runtime: AdeRuntime): Promise<LinearConnectionStatus> {
  const credentialStatus = runtime.linearCredentialService?.getStatus() ?? {
    tokenStored: false,
    authMode: null,
    oauthConfigured: false,
    tokenExpiresAt: null,
    credentialStorage: null,
  };
  const tokenStored = Boolean(credentialStatus.tokenStored);
  if (!runtime.linearIssueTracker || !tokenStored) {
    return {
      tokenStored,
      connected: false,
      viewerId: null,
      viewerName: null,
      checkedAt: nowIso(),
      authMode: credentialStatus.authMode,
      oauthAvailable: credentialStatus.oauthConfigured,
      tokenExpiresAt: credentialStatus.tokenExpiresAt,
      credentialStorage: credentialStatus.credentialStorage ?? null,
      message: tokenStored ? "Linear tracker service unavailable." : "Linear token not configured.",
    };
  }
  try {
    const status = await runtime.linearIssueTracker.getConnectionStatus();
    return {
      tokenStored,
      connected: status.connected,
      viewerId: status.viewerId,
      viewerName: status.viewerName,
      organizationId: status.organizationId ?? null,
      organizationName: status.organizationName ?? null,
      organizationUrlKey: status.organizationUrlKey ?? null,
      organizationLogoUrl: status.organizationLogoUrl ?? null,
      viewerIsAdmin: status.viewerIsAdmin,
      checkedAt: nowIso(),
      authMode: credentialStatus.authMode,
      oauthAvailable: credentialStatus.oauthConfigured,
      tokenExpiresAt: credentialStatus.tokenExpiresAt,
      credentialStorage: credentialStatus.credentialStorage ?? null,
      message: formatLinearConnectionMessage(status.message, credentialStatus.authMode),
    };
  } catch (error) {
    return {
      tokenStored,
      connected: false,
      viewerId: null,
      viewerName: null,
      checkedAt: nowIso(),
      authMode: credentialStatus.authMode,
      oauthAvailable: credentialStatus.oauthConfigured,
      tokenExpiresAt: credentialStatus.tokenExpiresAt,
      credentialStorage: credentialStatus.credentialStorage ?? null,
      message: formatLinearConnectionMessage(
        getErrorMessage(error) || "Linear connection check failed.",
        credentialStatus.authMode,
      ),
    };
  }
}

const LINEAR_CONNECTION_PRECHECK_TTL_MS = 30_000;

type LinearConnectionPrecheckCache = {
  checkedAt: number;
  connection: LinearConnectionStatus | null;
};

async function requireRuntimeLinearConnection(
  runtime: AdeRuntime,
  cache?: LinearConnectionPrecheckCache,
): Promise<LinearConnectionStatus> {
  const now = Date.now();
  if (
    cache?.connection?.connected
    && now - cache.checkedAt < LINEAR_CONNECTION_PRECHECK_TTL_MS
  ) {
    return cache.connection;
  }
  const connection = await buildRuntimeLinearConnectionStatus(runtime);
  if (connection.connected) {
    if (cache) {
      cache.connection = connection;
      cache.checkedAt = now;
    }
    return connection;
  }
  if (cache) {
    cache.connection = null;
    cache.checkedAt = 0;
  }
  const message = connection.message?.trim();
  const error = new Error(message ? `Linear is not connected: ${message}` : "Linear is not connected.");
  Object.assign(error, { code: "LINEAR_NOT_CONNECTED", connection });
  throw error;
}

function formatLinearConnectionMessage(
  message: string | null | undefined,
  authMode: "manual" | "oauth" | null | undefined,
): string | null {
  const trimmed = message?.trim();
  if (
    authMode === "manual"
    && trimmed
    && /authentication required|not authenticated/i.test(trimmed)
  ) {
    return "Linear rejected the API key. Paste a Linear personal API key from linear.app/settings/api; it should start with lin_api_.";
  }
  return trimmed || null;
}

function buildLinearOAuthDomainService(runtime: AdeRuntime): OpaqueService | null {
  const service = runtime.linearOAuthService;
  if (!service) return null;
  return {
    async startSession() {
      return service.startSession();
    },
    async getSession(args?: unknown) {
      const session = service.getSession(readStringActionArg(args, "sessionId"));
      if (session.status !== "completed") {
        return session;
      }
      return {
        ...session,
        connection: await buildRuntimeLinearConnectionStatus(runtime),
      };
    },
  };
}

function buildLinearAgentDomainService(runtime: AdeRuntime): OpaqueService | null {
  const agentRuntime = runtime.linearAgentRuntime;
  const oauth = runtime.linearOAuthService;
  if (!agentRuntime) return null;
  return {
    async getOverview() {
      return agentRuntime.getOverview();
    },
    /** Opens Linear's consent screen for an `actor=app` install; poll getInstallSession. */
    async startInstall() {
      if (!oauth) throw new Error("Linear sign-in is unavailable in this runtime.");
      return oauth.startSession({ purpose: "agent-install" });
    },
    async getInstallSession(args?: unknown) {
      if (!oauth) throw new Error("Linear sign-in is unavailable in this runtime.");
      return oauth.getSession(readStringActionArg(args, "sessionId"));
    },
    async registerMember(args?: unknown) {
      await agentRuntime.relay.registerMember({ replace: asActionRecord(args).replace === true });
      return agentRuntime.getOverview();
    },
    async unregisterMember() {
      await agentRuntime.relay.unregisterMember();
      return agentRuntime.getOverview();
    },
    async updateSettings(args?: unknown) {
      const record = asActionRecord(args);
      const fallbackMode = record.fallbackMode === "runner" ? "runner" : "reply";
      await agentRuntime.relay.updateSettings({ fallbackMode, runner: record.runner === "self" ? "self" : null });
      return agentRuntime.getOverview();
    },
    async uninstall() {
      await agentRuntime.relay.uninstall();
      return agentRuntime.getOverview();
    },
  };
}

function createEmptyLinearQuickView(connection: LinearConnectionStatus): CtoLinearQuickView {
  return {
    connection,
    organization: null,
    viewer: null,
    projects: [],
    teams: [],
    assignedIssues: [],
    recentIssues: [],
    fetchedAt: nowIso(),
    sdk: {
      packageName: "@linear/sdk",
      surfaces: [],
    },
  };
}

function buildFileDomainService(runtime: AdeRuntime): OpaqueService | null {
  const fileService = runtime.fileService;
  if (!fileService) return null;
  return {
    ...(fileService as unknown as OpaqueService),
    async watchWorkspace(args?: unknown): Promise<{ ok: true }> {
      const actionArgs = asActionRecord(args);
      const senderId = readRuntimeFileWatchSenderId(actionArgs);
      await fileService.watchWorkspace(
        toRuntimeFileWatchArgs(actionArgs),
        (event: FileChangeEvent) => {
          runtime.eventBuffer.push({
            timestamp: new Date().toISOString(),
            category: "runtime",
            payload: { type: "file_change", event },
          });
        },
        senderId,
      );
      return { ok: true };
    },
    stopWatching(args?: unknown): { ok: true } {
      const actionArgs = asActionRecord(args);
      const senderId = readRuntimeFileWatchSenderId(actionArgs);
      fileService.stopWatching(
        toRuntimeFileWatchArgs(actionArgs),
        senderId,
      );
      return { ok: true };
    },
  };
}

function buildTerminalDomainService(runtime: AdeRuntime): TerminalDomainService | null {
  if (!runtime.ptyService) return null;
  return {
    list(args) {
      return runtime.ptyService.listTerminals(args as Parameters<typeof runtime.ptyService.listTerminals>[0]);
    },
    read(args) {
      return runtime.ptyService.readTerminal(args as Parameters<typeof runtime.ptyService.readTerminal>[0]);
    },
    preview(args) {
      return runtime.ptyService.previewTerminal(args as Parameters<typeof runtime.ptyService.previewTerminal>[0]);
    },
    async write(args) {
      return await runtime.ptyService.writeTerminal(args as Parameters<typeof runtime.ptyService.writeTerminal>[0]);
    },
    resize(args) {
      return runtime.ptyService.resizeTerminal(args as Parameters<typeof runtime.ptyService.resizeTerminal>[0]);
    },
    signal(args) {
      return runtime.ptyService.signalTerminal(args as Parameters<typeof runtime.ptyService.signalTerminal>[0]);
    },
    activeForChat(args) {
      return runtime.ptyService.activeForChat(args as Parameters<typeof runtime.ptyService.activeForChat>[0]);
    },
    async reattachChatCli(args) {
      return await runtime.ptyService.reattachChatCli(args as Parameters<typeof runtime.ptyService.reattachChatCli>[0]);
    },
    // Terminal watches run where the chat runs. A runtime without one (no chat
    // service) answers plainly instead of advertising a watch nobody delivers.
    async watch(args) {
      return await requireTerminalWatchService(runtime).watch(readTerminalWatchArgs(args));
    },
    unwatch(args) {
      return requireTerminalWatchService(runtime).unwatch(readTerminalUnwatchArgs(args));
    },
    listWatches(args) {
      return runtime.terminalWatchService?.listWatches(readTerminalListWatchesArgs(args)) ?? [];
    },
  };
}

/**
 * Work copies on this machine for chats elsewhere (remoteWorkCopyService.ts):
 * what Settings › Machines lists, and the person's delete.
 */
function buildRemoteWorkDomainService(runtime: AdeRuntime) {
  const here = () => createRemoteWorkCopyService({ projectRoot: runtime.projectRoot, logger: runtime.logger });
  return {
    /** Every copy on this machine, across its projects; delete each through its own project. */
    async list(): Promise<RemoteWorkCopyListing[]> {
      return await Promise.all(listMachineRemoteWorkCopies(undefined, runtime.logger).map(async (copy) => ({
        owner: copy.owner,
        chatSessionId: parseForeignCallerSessionId(copy.owner)?.chatSessionId ?? null,
        // The machine registry's id, which a pin to that project carries.
        projectId: deriveProjectId(copy.projectRoot),
        projectRoot: copy.projectRoot,
        machineName: copy.machineName,
        branch: copy.branch,
        head: copy.head,
        path: copy.path,
        createdAt: copy.createdAt,
        lastUsedAt: copy.lastUsedAt,
        running: isRemoteWorkCopyInUse(copy.projectRoot, copy.owner),
        sizeBytes: await measureRemoteWorkCopy(copy.path),
        keepsUnsynced: true,
      })));
    },
    /**
     * `keepUnsynced` (the tools pane's Clean up): a copy holding work nobody
     * pushed stays, and `keptReason` says why. Settings › Machines deletes
     * without it, after its own confirm.
     */
    async delete(args: unknown): Promise<{ deleted: boolean; keptReason?: string }> {
      const owner = isRecord(args) && typeof args.owner === "string" ? args.owner.trim() : "";
      if (!owner) throw new Error("remote_work.delete requires owner.");
      const projectId = isRecord(args) && typeof args.projectId === "string" ? args.projectId.trim() : "";
      if (projectId && projectId !== deriveProjectId(runtime.projectRoot)) {
        throw new Error("That copy of a chat's code belongs to another project here; delete it through that project.");
      }
      const keepUnsynced = isRecord(args) && args.keepUnsynced === true;
      const kept: { reason?: string } = {};
      // Refused while a command runs in it (RemoteWorkError "copy_busy").
      const deleted = await here().release(owner, keepUnsynced
        ? { keepUnsynced: true, onKeptUnsynced: (reason) => { kept.reason = reason; } }
        : {});
      return kept.reason ? { deleted, keptReason: kept.reason } : { deleted };
    },
  };
}

/** This machine's load and capabilities (machineStatsService.ts), one cache per brain. */
function buildMachineStatsDomainService(runtime: AdeRuntime) {
  const reader = machineStatsReader({
    keepAwake: async () => (await runtime.keepAwakeService?.getSnapshot()) ?? null,
    logger: runtime.logger,
  });
  const pressure = memoryPressureReader();
  return {
    get: () => reader.get(),
    /** The early memory-stress warning (a chat header, Service status). One 15 s cache per brain. */
    getMemoryPressure: () => pressure.get(),
    /** The biggest memory users by app, read when a person opens the list. */
    listMemoryHogs: (args: unknown) => readMemoryHogs({
      limit: isRecord(args) && typeof args.limit === "number" ? args.limit : undefined,
    }),
    /** Person-only (`ADE_ACTION_USER_ONLY`); checks the group on this machine before any signal. */
    stopProcessGroup: (args: unknown) => stopProcessGroup(args, {
      readPressure: (options) => pressure.get(options),
      logger: runtime.logger,
    }),
  };
}

function requireTerminalWatchService(runtime: AdeRuntime): NonNullable<AdeRuntime["terminalWatchService"]> {
  if (!runtime.terminalWatchService) {
    throw new Error("Terminal watches are not available on this runtime: it does not run chats.");
  }
  return runtime.terminalWatchService;
}

function buildSearchDomainService(runtime: AdeRuntime): OpaqueService | null {
  const searchService = runtime.searchService;
  if (!searchService) return null;
  return {
    query(args: unknown) {
      return searchService.query((args ?? {}) as Parameters<typeof searchService.query>[0]);
    },
    indexStatus() {
      return searchService.indexStatus();
    },
    rebuildIndex() {
      return searchService.rebuildIndex();
    },
  } as OpaqueService;
}

function buildExternalSessionsDomainService(runtime: AdeRuntime): OpaqueService | null {
  const externalSessionsService = runtime.externalSessionsService;
  if (!externalSessionsService) return null;
  return {
    list(args: unknown) {
      return externalSessionsService.list((args ?? {}) as Parameters<typeof externalSessionsService.list>[0]);
    },
    import(args: unknown) {
      return externalSessionsService.importExternalSession(
        (args ?? {}) as Parameters<typeof externalSessionsService.importExternalSession>[0],
      );
    },
    getDetail(args: unknown) {
      return externalSessionsService.getDetail(normalizeExternalSessionDetailArgs(args ?? {}));
    },
    // `watchDetail`/`unwatchDetail` are deliberately absent: the watch pushes
    // updates on a per-sender Electron IPC channel this action domain cannot
    // reach, so the desktop bridge keeps them on local IPC. A no-op here would
    // have told a remote caller it was watching when nothing would ever arrive.
  } as OpaqueService;
}

export function buildProviderInstancesDomainService(
  runtime: Pick<AdeRuntime, "productAnalyticsService" | "usageTrackingService">
    & Partial<Pick<AdeRuntime, "aiIntegrationService" | "logger">>,
): OpaqueService {
  // Machine-local by nature: the registry names directories on THIS machine, so
  // the store is reached through its own ADE-home accessor rather than through
  // the runtime graph. The runtime is used only for the brain-owned analytics
  // sink; every machine still has at least its own default account.
  const store = getMachineProviderInstanceStore();
  const capture = providerAccountAnalyticsCapture(runtime.productAnalyticsService, "api");
  const withAccountUsage = (instances: ReturnType<typeof store.list>) => {
    const usage = runtime.usageTrackingService;
    if (!usage) return instances;

    const report = buildUsageLimitsReport(usage.getUsageSnapshot(), { nowMs: Date.now() });
    const byInstanceId = new Map<string, (typeof report.accounts)[number]>();
    for (const account of report.accounts) {
      if (account.instanceId) byInstanceId.set(account.instanceId, account);
    }

    return instances.map((instance) => {
      const account = byInstanceId.get(instance.id);
      if (!account) return instance;
      return {
        ...instance,
        usage: {
          state: account.state,
          readAt: account.readAt,
          note: account.note,
          windows: account.windows.map((window) => ({
            type: window.type,
            label: window.label,
            percentLeft: window.percentLeft,
            resetsAt: window.resetsAt,
            ...(window.unlimited === true ? { unlimited: true as const } : {}),
            ...(typeof window.countLeft === "number" ? { countLeft: window.countLeft } : {}),
            ...(typeof window.countTotal === "number" ? { countTotal: window.countTotal } : {}),
          })),
        },
      };
    });
  };
  // The registry file caches each account's email and plan from its last
  // refresh. A brain that has never refreshed would list every account as
  // "not signed in" until something else asked, which is what the Accounts
  // panel shows on first open. Refresh once per process on the first list;
  // later lists stay synchronous reads and explicit refreshes stay explicit.
  let accountsRefreshedOnce = false;
  return {
    async list(args: unknown) {
      const provider = isRecord(args) && isProviderInstanceProvider(args.provider) ? args.provider : undefined;
      if (!accountsRefreshedOnce) {
        accountsRefreshedOnce = true;
        await store.refreshAccounts().catch(() => {
          // A failed identity read must not hide the accounts themselves; the
          // list below still returns them, marked not signed in.
        });
      }
      return { instances: withAccountUsage(store.list(provider)) };
    },
    create(args: unknown) {
      const input = isRecord(args) ? args : {};
      const result = store.create({
        provider: input.provider,
        label: input.label,
        accentColor: input.accentColor,
      });
      capture("account_created", "completed", result.instance.provider);
      return result;
    },
    async remove(args: unknown) {
      const id = String((isRecord(args) ? args.id : "") ?? "");
      const provider = store.get(id)?.provider;
      const result = await removeProviderAccount(id);
      capture("account_removed", "completed", provider);
      return result;
    },
    async signOut(args: unknown) {
      const id = String((isRecord(args) ? args.id : "") ?? "");
      const instance = await signOutProviderAccount(id, runtime.usageTrackingService);
      capture("account_signed_out", "completed", instance?.provider);
      return { instance };
    },
    rename(args: unknown) {
      const input = isRecord(args) ? args : {};
      return { instance: store.rename(String(input.id ?? ""), input.label) };
    },
    setDefault(args: unknown) {
      const instance = store.setDefault(String((isRecord(args) ? args.id : "") ?? ""));
      capture("default_selected", "completed", instance.provider);
      return { instance };
    },
    loginStart(args: unknown) {
      return {
        login: getMachineProviderLoginRunner().start(String((isRecord(args) ? args.id : "") ?? ""), {
          deviceAuth: isRecord(args) && args.deviceAuth === true,
        }),
      };
    },
    loginStatus(args: unknown) {
      // A sign-in that succeeded already dropped that provider's cached
      // answers, the signed-out mark a failed turn left included (the
      // runner's `verify`), so the next send is not refused.
      const login = getMachineProviderLoginRunner().status(String((isRecord(args) ? args.loginId : "") ?? ""));
      return { login };
    },
    loginSubmitCode(args: unknown) {
      const input = isRecord(args) ? args : {};
      return { login: getMachineProviderLoginRunner().submitCode(String(input.loginId ?? ""), String(input.code ?? "")) };
    },
    loginCancel(args: unknown) {
      return { login: getMachineProviderLoginRunner().cancel(String((isRecord(args) ? args.loginId : "") ?? "")) };
    },
    dismissReplaced(args: unknown) {
      return { instance: store.dismissReplaced(String((isRecord(args) ? args.id : "") ?? "")) };
    },
    setAccent(args: unknown) {
      const input = isRecord(args) ? args : {};
      const accent = input.accentColor;
      return {
        instance: store.setAccent(
          String(input.id ?? ""),
          typeof accent === "string" ? accent : null,
        ),
      };
    },
    getSettings(args: unknown) {
      const provider = isRecord(args) ? args.provider : undefined;
      if (!isProviderInstanceProvider(provider)) {
        throw new Error('A provider is required: "claude" or "codex".');
      }
      return { settings: store.getProviderSettings(provider) };
    },
    setSettings(args: unknown) {
      const input = isRecord(args) ? args : {};
      if (!isProviderInstanceProvider(input.provider)) {
        throw new Error('A provider is required: "claude" or "codex".');
      }
      const requestedSettings = isRecord(input.settings) ? input.settings : {};
      const settings = store.setProviderSettings(input.provider, {
        ...(Object.hasOwn(requestedSettings, "compaction") ? { compaction: requestedSettings.compaction === null ? null : normalizeCompactionSettings(requestedSettings.compaction) } : {}),
        ...(Object.hasOwn(requestedSettings, "subagentPromptCacheTtl") ? { subagentPromptCacheTtl: requestedSettings.subagentPromptCacheTtl === "1h" ? "1h" as const : null } : {}),
        ...(Object.hasOwn(requestedSettings, "mainPromptCacheTtl") ? { mainPromptCacheTtl: isClaudePromptCacheTtl(requestedSettings.mainPromptCacheTtl) ? requestedSettings.mainPromptCacheTtl : null } : {}),
        ...(Object.hasOwn(requestedSettings, "onExtraUsage") ? { onExtraUsage: requestedSettings.onExtraUsage === "stop" ? "stop" as const : null } : {}),
        ...(typeof requestedSettings.smartBalance === "boolean" ? { smartBalance: requestedSettings.smartBalance } : {}),
        ...(typeof requestedSettings.autoStartWindows === "boolean"
          ? { autoStartWindows: requestedSettings.autoStartWindows }
          : {}),
      }, typeof input.instanceId === "string" ? input.instanceId : undefined);
      captureProviderAccountSettingsChange(capture, {
        settings: requestedSettings,
        provider: input.provider,
        instanceId: typeof input.instanceId === "string" ? input.instanceId : undefined,
      });
      return { settings };
    },
    loginCommand(args: unknown) {
      return { loginCommand: store.loginCommand(String((isRecord(args) ? args.id : "") ?? "")) };
    },
    async refresh(args: unknown) {
      const provider = isRecord(args) && isProviderInstanceProvider(args.provider) ? args.provider : undefined;
      const instanceId = isRecord(args) && typeof args.instanceId === "string" ? args.instanceId : undefined;
      return {
        instances: withAccountUsage(
          await refreshProviderAccounts({ provider, instanceId }, runtime.usageTrackingService),
        ),
      };
    },
  } as OpaqueService;
}

/**
 * The project secret service, plus `request`: ask the person in a chat for a
 * secret through the private secret card. `request` needs the chat service,
 * so it is absent on a runtime without one.
 */

function buildProjectSecretDomainService(runtime: AdeRuntime): OpaqueService | null {
  const projectSecretService = runtime.projectSecretService;
  if (!projectSecretService) return null;
  const agentChatService = runtime.agentChatService;
  return {
    ...(projectSecretService as unknown as OpaqueService),
    // Callers by name (agents, `ade secrets`) get the copy the account holds
    // now, not whatever the last heartbeat brought in.
    get: (args?: unknown) => projectSecretService.getFresh(args as Parameters<typeof projectSecretService.getFresh>[0]),
    list: () => projectSecretService.listFresh(),
    // `ade secrets copy --from <project>`: another project's own secrets in
    // one call, checked before the first write. Names only come back.
    copy: (args?: unknown) => projectSecretService.copyFrom(args as Parameters<typeof projectSecretService.copyFrom>[0]),
    // `ade secrets exec -- <command>`: this runtime runs the command with the
    // project's secrets in its environment, and returns its output masked.
    // No value is ever returned.
    exec: async (args?: unknown) => {
      const input = args && typeof args === "object" ? args as Record<string, unknown> : {};
      const command = Array.isArray(input.command) ? input.command.filter((part): part is string => typeof part === "string") : [];
      const cwd = typeof input.cwd === "string" && input.cwd ? input.cwd : runtime.projectRoot;
      const lanes = await runtime.laneService.list({ includeArchived: false, includeStatus: false }).catch((error: unknown) => {
        runtime.logger.warn("project_secret.exec_lanes_failed", { error: getErrorMessage(error) });
        return [];
      });
      const secrets = await projectSecretService.valuesForProcessFresh();
      const only = Array.isArray(input.names) ? input.names.filter((name): name is string => typeof name === "string") : null;
      const chosen = only?.length ? Object.fromEntries(Object.entries(secrets).filter(([name]) => only.includes(name))) : secrets;
      const missing = only?.filter((name) => !(name in secrets)) ?? [];
      // Names saved under an earlier address this computer can't confirm are said, never silently left out.
      // The same note whatever names were asked for: it never confirms one exists there.
      const note = projectSecretService.missingNote(secrets);
      if (missing.length) throw new AdeExpectedError(`No secret named ${missing.join(", ")} in this project.${note ? ` ${note}` : ""} \`ade secrets list\` shows the names.`, "user");
      const result = await runWithSecrets({
        command,
        cwd,
        allowedRoots: [runtime.projectRoot, ...lanes.map((lane) => lane.worktreePath).filter(Boolean)],
        secrets: chosen,
        timeoutMs: typeof input.timeoutMs === "number" ? input.timeoutMs : undefined,
      }).catch((error: unknown) => {
        capturePasswordsAnalytics({ analytics: runtime.productAnalyticsService, surface: "api", action: "secrets_exec", outcome: "failed" });
        throw error;
      });
      // The command ran: its own exit code is the caller's business, not a failure of exec.
      capturePasswordsAnalytics({ analytics: runtime.productAnalyticsService, surface: "api", action: "secrets_exec", outcome: result.timedOut ? "failed" : "completed" });
      const chatSessionId = typeof input.chatSessionId === "string" ? input.chatSessionId : null;
      // One Activity row per run: which names, and the command they went to.
      // Who ran it is stamped by the RPC server, never taken from the caller.
      if (result.injected.length) {
        void runtime.passwordService?.recordUse({
          itemId: result.injected.join(", "),
          kind: "secret",
          target: command.join(" ").slice(0, 200),
          by: input.calledBy === "person" ? "person" : "agent",
          chatSessionId,
        }).catch((error: unknown) => runtime.logger.warn("project_secret.exec_activity_failed", { error: getErrorMessage(error) }));
      }
      return note ? { ...result, note } : result;
    },
    ...(agentChatService
      ? {
          request: async (args?: unknown) => {
            const capture = (outcome: "completed" | "kept" | "cancelled" | "failed") =>
              captureSecretRequestedAnalytics({ analytics: runtime.productAnalyticsService, surface: "api", outcome });
            try {
              const result = await requestProjectSecretFromUser({
                requestChatInput: (input) => agentChatService.requestChatInput(input),
                projectSecrets: projectSecretService,
                // Written here, on the machine that runs the chat: the answer
                // reaches this runtime wherever the person answered from.
                secretFiles: machineSecretTempFiles(runtime.logger),
              }, args);
              capture(result.saved ? "completed" : "kept" in result && result.kept ? "kept" : "cancelled");
              return result;
            } catch (error) {
              capture("failed");
              throw error;
            }
          },
        }
      : {}),
    // The person picked a secret already in Passwords & Secrets on the
    // secret card: read and saved here, on the chat's machine. Person-only.
    ...(agentChatService && runtime.passwordService
      ? {
          answerWithSaved: async (args?: unknown) => {
            const capture = (outcome: "completed" | "cancelled" | "failed") =>
              capturePasswordsAnalytics({ analytics: runtime.productAnalyticsService, surface: "api", action: "card_filled_from_saved", outcome });
            try {
              const result = await answerProjectSecretRequestWithSaved({
                listPendingInputs: (input) => agentChatService.listPendingInputs(input),
                respondToDaexCard: (input) => agentChatService.respondToDaexCard(input),
                passwords: runtime.passwordService!,
                logger: runtime.logger,
              }, args);
              capture("completed");
              return result;
            } catch (error) {
              // A person's no or a card that already closed is not a failure.
              capture(error instanceof AdeExpectedError && error.adeExpected === "user" ? "cancelled" : "failed");
              throw error;
            }
          },
        }
      : {}),
  };
}

/** The machine's shared credential file, for a provider key saved while signed out. One per process. */
let cloudMachineCredentialStore: EncryptedFileCredentialStore | null = null;
function cloudMachineStore(): EncryptedFileCredentialStore {
  cloudMachineCredentialStore ??= new EncryptedFileCredentialStore({ secretsDir: resolveMachineAdeLayout().secretsDir });
  return cloudMachineCredentialStore;
}

/** The account vault's cloud sign-in items, or null when signed out of ADE (cloudSignInStore.ts). */
function cloudSignInVaults(runtime: AccountDomainRuntime): CloudSignInVaults | null {
  const store = runtime.accountVaultStore;
  if (!store || runtime.accountAuthService?.getStatus().signedIn !== true) return null;
  return (vaultKey, kind) => cloudVaultFromStore(store, vaultKey, kind);
}

function cloudAccessDeps(runtime: AccountDomainRuntime): CloudAccessDeps {
  return cloudAccessDepsFor({
    account: () => runtime.accountAuthService,
    directoryBaseUrl: () => getSharedAccountDirectoryBaseUrl({ projectRoots: () => (runtime.projectRoot ? [runtime.projectRoot] : []) }),
    deviceName: () => os.hostname(),
    logger: runtime.logger,
  });
}

/**
 * The connect card. `status` lists every integration this runtime knows and
 * whether it is connected, never a credential. `request` asks the person in a
 * chat to connect one, and saves what they give into the integration here, on
 * the machine that runs the chat.
 */
function integrationConnectAdapters(runtime: AdeRuntime) {
  return buildIntegrationConnectAdapters({
    githubService: runtime.githubService ?? null,
    linearCredentialService: runtime.linearCredentialService ?? null,
    linearStatus: runtime.linearCredentialService ? () => buildRuntimeLinearConnectionStatus(runtime) : null,
    jiraService: runtime.jiraService ?? null,
  });
}

/**
 * One maker per runtime: the domain services are rebuilt per call, and a
 * background make (the phone's) is read back by a later `make_status`.
 */
const cloudBrainMakers = new WeakMap<AccountDomainRuntime, CloudBrainMaker | null>();

function cloudBrainMakerFor(runtime: AccountDomainRuntime, machines: ReturnType<typeof createCloudMachines>): CloudBrainMaker | null {
  if (cloudBrainMakers.has(runtime)) return cloudBrainMakers.get(runtime) ?? null;
  const base = cloudBrainMakerBase(runtime, machines);
  const maker = base ? createCloudBrainMaker({ base, logger: runtime.logger }) : null;
  cloudBrainMakers.set(runtime, maker);
  return maker;
}

/**
 * The brain's ADE Cloud lane launches. One per process, not per runtime: the
 * records live in the machine's ADE folder, and two owners would resume each
 * launch twice. Built on first use, or at the brain's start when a quit left
 * launches to resume (`resumeCloudLaneLaunches`). Null in a process that can't
 * reach other machines (no transport), or with no account here.
 */
let cloudLaneLaunchHost: CloudLaneLaunchBrainHost | null = null;

function cloudLaneLaunchHostFor(runtime: AccountDomainRuntime, machines: ReturnType<typeof createCloudMachines>): CloudLaneLaunchBrainHost | null {
  if (cloudLaneLaunchHost) return cloudLaneLaunchHost;
  if (!cloudLaneLaunchTransportSet()) return null;
  const base = cloudBrainMakerBase(runtime, machines);
  if (!base) return null;
  cloudLaneLaunchHost = createCloudLaneLaunchBrainHost({
    base,
    recordsDir: cloudLaneLaunchRecordsDir(resolveMachineAdeLayout().adeDir),
    logger: runtime.logger,
    // A lane's computer is made here, not by the maker: the sign-in renewal learns of it the same way.
    onComputerCreated: noteCloudComputerMade,
    analytics: runtime.productAnalyticsService ?? null,
    // The launch's computer follows this machine's update track.
    updateChannel: () => cloudAccessDeps(runtime).updateChannel?.() ?? null,
    // C4: a private repository with no GitHub sign-in in the account is refused before a computer is made.
    gitPreflight: (originUrl) => cloudGitPreflight({
      vault: (key) => (runtime.accountVaultStore && runtime.accountAuthService?.getStatus().signedIn === true
        ? cloudVaultFromStore(runtime.accountVaultStore, key)
        : null),
      // The account's GitHub App sign-in also lets the new computer's git clone.
      accountApp: () => accountAppConnection({
        baseUrl: getSharedAccountDirectoryBaseUrl({ projectRoots: () => (runtime.projectRoot ? [runtime.projectRoot] : []) }) || null,
        accessToken: async (options) => (runtime.accountAuthService?.getStatus().signedIn === true
          ? await runtime.accountAuthService.getAccessToken(options).catch(() => null)
          : null),
        logger: runtime.logger,
      }),
    }, originUrl),
  });
  return cloudLaneLaunchHost;
}

/**
 * The ADE Cloud iPhone (`cloud_phone`): one per brain process, since every
 * runtime of a brain is the same account and NoMac keeps one phone per account.
 */
let cloudPhoneServiceSingleton: CloudPhoneService | null = null;
/**
 * The project runtime each recent phone-calling chat belongs to: the phone is
 * the brain's, but each project has its own chats, so its start and stop
 * notices go through the chat's own project.
 */
const cloudPhoneChatRuntimes = new Map<string, AccountDomainRuntime>();
const CLOUD_PHONE_CHAT_RUNTIMES_LIMIT = 20;
// Shared across every `run_ade_action` invocation on this brain so parallel
// Cloud iPhone calls from the same chat serialize through a single start card.
const cloudPhoneApprovalLocks = new Map<string, Promise<void>>();
function rememberCloudPhoneChat(args: unknown, runtime: AccountDomainRuntime): void {
  const id = cloudPhoneCallerChat(args);
  if (!id) return;
  cloudPhoneChatRuntimes.delete(id);
  cloudPhoneChatRuntimes.set(id, runtime);
  if (cloudPhoneChatRuntimes.size > CLOUD_PHONE_CHAT_RUNTIMES_LIMIT) cloudPhoneChatRuntimes.delete(cloudPhoneChatRuntimes.keys().next().value as string);
}
function cloudPhoneServiceFor(runtime: AccountDomainRuntime): CloudPhoneService {
  if (cloudPhoneServiceSingleton) return cloudPhoneServiceSingleton;
  const credentials = cloudAccessDeps(runtime);
  cloudPhoneServiceSingleton = createCloudPhoneService({
    provider: () => getCloudProvider(credentials),
    whyNoProvider: () => cloudNoProviderSentence(credentials),
    logger: runtime.logger,
    // Any provider's chat shows it; a terminal session (a CLI agent) is not a chat and is skipped.
    notifyChat: (chatSessionId, message) => {
      // The service catches and logs a failed notice.
      (cloudPhoneChatRuntimes.get(chatSessionId) ?? runtime).agentChatService?.recordSystemNotice({ sessionId: chatSessionId, message });
    },
  });
  return cloudPhoneServiceSingleton;
}

/**
 * The chat that holds this brain's live cloud iPhone, or null (no phone call
 * made the service yet, no live run, or no known chat). Read by every
 * project's tool-use record (`sessionToolUseRecord.ts`): the chat id names a
 * session of one of them.
 */
export function cloudPhoneHolder(): { chatSessionId: string; phoneId: string; since: string } | null {
  return cloudPhoneServiceSingleton?.holder() ?? null;
}

/**
 * The tool-use records of every open project, told when the cloud iPhone's
 * holder may have moved. The phone is the machine's, so a call from one
 * project's chat can take it from, or stop it under, another project's chat.
 */
const cloudPhoneHolderWatchers = new Set<() => void>();

/** Calls `onChange` each time the cloud iPhone's holder may have moved. Answers the unwatch. */
export function watchCloudPhoneHolder(onChange: () => void): () => void {
  cloudPhoneHolderWatchers.add(onChange);
  return () => cloudPhoneHolderWatchers.delete(onChange);
}

/** A cloud iPhone call ran: every open project checks which rows the holder moved off or onto. */
export function noteCloudPhoneHolderMayHaveMoved(): void {
  for (const onChange of cloudPhoneHolderWatchers) {
    try {
      onChange();
    } catch (error) {
      captureError(error, { level: "warning", tags: { area: "session_tool_use", step: "cloud_phone_holder_moved" }, fingerprint: ["session_tool_use", "cloud_phone_holder_moved"] });
    }
  }
}

/**
 * Whether this brain's live cloud iPhone keeps its cloud computer awake
 * (`CloudPhoneService.keepsComputerAwake`): the computer's keep-awake asks
 * once a minute. False with no read at all until a phone call made the service.
 */
export async function cloudPhoneKeepsComputerAwake(): Promise<boolean> {
  const service = cloudPhoneServiceSingleton;
  if (!service) return false;
  const holderBefore = service.holder()?.chatSessionId ?? null;
  try {
    return await service.keepsComputerAwake();
  } finally {
    // Its read can find the phone ended and drop the run: the holder's mark goes with it.
    if ((service.holder()?.chatSessionId ?? null) !== holderBefore) noteCloudPhoneHolderMayHaveMoved();
  }
}

/**
 * Refusals that are the account's or the caller's state, not a failure: out
 * of credits, not on the list, paused by the owner, signed out, an agent the
 * person's settings hold back, a bad argument. They reach the person as their
 * sentence and never Sentry.
 */
const CLOUD_PHONE_EXPECTED_CODES: ReadonlySet<string> = new Set([
  "phone_credits_out", "phone_not_on_account", "phone_paused",
  "phone_not_running", "phone_running", "no_account", "declined", "bad_request", "out_path_outside_root",
  "device_build", "build_not_found", CLOUD_ACCESS_REFUSED,
  // The phone can't do what was asked (`cloudPhoneLacks`), or this DAEX is too
  // old to drive it: an answer with its own sentence, not a defect.
  "phone_lacks", "phone_needs_update",
]);
/** Waiting on a provider (its phone limit, the account's one build at a time, a slow call): a warning, not an error. */
const CLOUD_PHONE_WARNING_CODES: ReadonlySet<string> = new Set([
  "phone_busy", "build_running", "phone_unavailable", "phone_queue_timeout", "fetch_timeout", "tool_timeout", "fetch_failed",
]);

/**
 * Every failed `cloud_phone` call, from any caller (the desktop pane, ADE Web,
 * the iOS sheet, an agent's `ade apple … --machine cloud`), reported once here,
 * where they all pass. Grouped by action and code, each at most once every
 * ten minutes per brain: the panes read the status every few seconds, and an
 * outage must not send one event per read.
 */
const CLOUD_PHONE_REPORT_INTERVAL_MS = 10 * 60_000;
const cloudPhoneLastReport = new Map<string, number>();
function reportCloudPhoneFailure(action: string, error: unknown): void {
  const raw = error && typeof error === "object" ? (error as { code?: unknown }).code : null;
  const code = typeof raw === "string" && raw ? raw : "none";
  // Handled here, whether reported, held back by the interval below, or an
  // expected refusal that is never reported: the RPC server's own report of
  // the same throw is skipped in every case.
  markReportedToSentry(error);
  if (CLOUD_PHONE_EXPECTED_CODES.has(code)) return;
  const key = `${action}:${code}`;
  const now = Date.now();
  if (now - (cloudPhoneLastReport.get(key) ?? 0) < CLOUD_PHONE_REPORT_INTERVAL_MS) return;
  cloudPhoneLastReport.set(key, now);
  captureError(error, {
    level: CLOUD_PHONE_WARNING_CODES.has(code) ? "warning" : "error",
    tags: { area: "cloud_phone", action, code },
    fingerprint: ["cloud_phone", action, code],
  });
}

/**
 * The `cloud_phone` domain for one project runtime: the brain's one phone,
 * with captures filed to THIS project's proof drawer. Every call's failure is
 * reported (`reportCloudPhoneFailure`) and then thrown on unchanged.
 */
type CloudPhoneStartApprover = (args: {
  approval: CloudApproval;
  device?: CloudPhoneDevice | null;
  projectOrigin?: string | null;
}) => Promise<{ counted: () => void; release: () => void }>;

function cloudPhoneDomainFor(runtime: AdeRuntime, approvePhoneStart: CloudPhoneStartApprover): CloudPhoneService {
  const domain = cloudPhoneCallsFor(runtime, approvePhoneStart);
  const reported = { ...domain } as Record<string, unknown>;
  for (const [action, value] of Object.entries(domain)) {
    if (typeof value !== "function" || action === "dispose") continue;
    const call = value as (...args: unknown[]) => unknown;
    reported[action] = async (...args: unknown[]) => {
      try {
        return await call(...args);
      } catch (error) {
        reportCloudPhoneFailure(action, error);
        throw error;
      }
    };
  }
  return reported as CloudPhoneService;
}

function cloudPhoneCallsFor(runtime: AdeRuntime, approvePhoneStart: CloudPhoneStartApprover): CloudPhoneService {
  const service = cloudPhoneServiceFor(runtime);
  const broker = runtime.computerUseArtifactBrokerService;
  const proof = broker ? { ingest: (request: Parameters<typeof broker.ingest>[0]) => broker.ingest(request), projectRoot: runtime.projectRoot ?? null } : null;
  const planGuard = cloudPhonePlanGuard(runtime);
  const guarded = <A, R>(run: (args: A) => Promise<R>) => async (args: A): Promise<R> => {
    planGuard(args);
    const gate = cloudPhoneStartGateFor(runtime, service, approvePhoneStart, args);
    rememberCloudPhoneChat(args, runtime);
    return gate
      ? await service.withStartApproval(gate, () => run(args))
      : await run(args);
  };
  return {
    ...service,
    start: guarded(service.start),
    look: guarded(service.look),
    act: guarded(service.act),
    launch: guarded(service.launch),
    installApp: guarded(service.installApp),
    control: guarded(service.control),
    logs: guarded(service.logs),
    runTests: guarded(service.runTests),
    perf: guarded(service.perf),
    screenshot: guarded((args) => service.screenshot(args, proof)),
    record: guarded((args) => service.record(args, proof)),
    // No credits (`CLOUD_PHONE_BUILD_ACTIONS`): a build with no phone, held back only in plan mode, and its log.
    build: async (args) => {
      planGuard(args);
      return await service.build(args);
    },
    buildLog: (args) => service.buildLog(args, proof),
  };
}

/** What a chat in plan mode is told when it asks the cloud iPhone to run or build anything. */
const planModeRefusal = (): CloudPhoneError => new CloudPhoneError(`This chat is in plan mode, so it doesn't use the ${BRAND.CLOUD_NAME} iPhone.`, "declined");

/**
 * A build with no phone (`build`) spends no credits, so it skips the
 * spending guard; a chat in plan mode still doesn't upload its project to
 * build. The chat is the one the RPC server stamped, never the caller's word.
 */
function cloudPhonePlanGuard(runtime: AccountDomainRuntime): (args: unknown) => void {
  const chats = runtime.agentChatService ?? null;
  return (args) => {
    const chatSessionId = cloudPhoneCallerChat(args);
    if (chatSessionId && chats?.getPermissionCeiling?.({ actor: { kind: "agent", chatSessionId } }) === "plan") throw planModeRefusal();
  };
}

/**
 * The DAEX Cloud iPhone uses the same approval rules as cloud computers:
 * - Plan mode is always refused, even if a phone is already running.
 * - A person (`approval.by === "person"`) goes ahead with no card.
 * - Once a matching phone session is running (`isSessionActive`), taps,
 *   screenshots and follow-up calls never ask again.
 * - Starting a new session asks once in a normal chat (with the same three
 *   always-allow choices saved under kind `"iphone"`, separate from Linux and
 *   Mac), and enforces `unattendedSpend`, `machinesPerDay` and credits for
 *   full-auto chats, automations and DAEX MCP apps.
 */
function cloudPhoneStartGateFor(
  runtime: AccountDomainRuntime,
  service: CloudPhoneService,
  approvePhoneStart: CloudPhoneStartApprover,
  args: unknown,
): (({ device }: { device?: CloudPhoneDevice | null }) => Promise<{ counted: () => void; release: () => void } | null>) | null {
  const chats = runtime.agentChatService ?? null;
  const obj = args && typeof args === "object" && !Array.isArray(args) ? (args as Record<string, unknown>) : null;
  const rawApproval = obj?.approval;
  const stamp = rawApproval && typeof rawApproval === "object"
    ? rawApproval as { by?: unknown; chatSessionId?: unknown; viaAdeMcp?: unknown; automation?: unknown }
    : null;
  if (!stamp || stamp.by === "person") return null;
  const chatSessionId = typeof stamp.chatSessionId === "string" && stamp.chatSessionId.trim() ? stamp.chatSessionId.trim() : null;
  const requestedDevice = isCloudPhoneDevice(obj?.device) ? obj.device : null;
  const approval: CloudApproval = {
    by: "agent",
    chatSessionId,
    ...(stamp.viaAdeMcp === true ? { viaAdeMcp: true } : {}),
    ...(stamp.automation === true ? { automation: true } : {}),
  };
  return async ({ device: startDevice }) => {
    const level = chatSessionId ? chats?.getPermissionCeiling?.({ actor: { kind: "agent", chatSessionId } }) ?? null : null;
    if (level === "plan") throw planModeRefusal();
    const device = startDevice ?? requestedDevice;
    // Already running: never ask on taps, screenshots, launches, or follow-up calls.
    if (await service.isSessionActive(device)) return null;
    const lockKey = `${chatSessionId ?? "unbound"}:${device ?? "any"}`;
    // Serialize concurrent calls across all RPC invocations on this brain from
    // check through approval AND phone start, with no `await` between exiting
    // the wait loop and claiming `cloudPhoneApprovalLocks`.
    while (cloudPhoneApprovalLocks.has(lockKey)) {
      await cloudPhoneApprovalLocks.get(lockKey)!.catch(() => undefined);
    }
    let releaseLock!: () => void;
    const lockPromise = new Promise<void>((resolve) => { releaseLock = resolve; });
    cloudPhoneApprovalLocks.set(lockKey, lockPromise);
    let unlocked = false;
    const unlock = () => {
      if (unlocked) return;
      unlocked = true;
      if (cloudPhoneApprovalLocks.get(lockKey) === lockPromise) cloudPhoneApprovalLocks.delete(lockKey);
      releaseLock();
    };
    try {
      if (await service.isSessionActive(device)) {
        unlock();
        return null;
      }
      const slot = await approvePhoneStart({ approval, device });
      // Keep the lock held while `ensure()` boots the phone so a queued
      // sibling sees `isSessionActive(device) === true` when released.
      return {
        counted: () => { slot?.counted(); },
        release: () => {
          try {
            slot?.release();
          } finally {
            unlock();
          }
        },
      };
    } catch (error) {
      unlock();
      if (error instanceof CloudDeclined) throw new CloudPhoneError(error.message, "declined");
      throw error;
    }
  };
}

/** At a brain's start: picks up the ADE Cloud lane launches a quit left, when there are any. */
export function resumeCloudLaneLaunches(runtime: AccountDomainRuntime): void {
  if (!hasCloudLaneLaunchRecords(cloudLaneLaunchRecordsDir(resolveMachineAdeLayout().adeDir), runtime.logger)) return;
  const credentials = cloudAccessDeps(runtime);
  cloudLaneLaunchHostFor(runtime, createCloudMachines({
    client: () => getCloudProvider(credentials),
    whyNoClient: () => cloudNoProviderSentence(credentials),
    removeAccountMachine: async () => undefined,
    logger: runtime.logger,
  }));
}

/** The creator's deps a brain fills in (no window), or null with no account here. */
function cloudBrainMakerBase(runtime: AccountDomainRuntime, machines: ReturnType<typeof createCloudMachines>): CloudBrainMakerBase | null {
  const account = runtime.accountAuthService ?? null;
  if (!account) return null;
  const credentials = cloudAccessDeps(runtime);
  const directoryBaseUrl = () => {
    try {
      return getSharedAccountDirectoryBaseUrl({ projectRoots: () => (runtime.projectRoot ? [runtime.projectRoot] : []) }) || null;
    } catch {
      return null;
    }
  };
  const directory = () => new AccountMachineDirectoryService(account, {
    appVersion: process.env.ADE_CLI_VERSION?.trim() || "0.0.0",
    directoryBaseUrl: () => directoryBaseUrl() ?? "",
  });
  // Only a brain on a cloud machine approves the machines it makes; anywhere
  // else a person has a browser, and the sign-in link goes to them.
  const onCloudMachine = Boolean(process.env.ADE_CLOUD_INSTANCE_ID?.trim());
  const chromium = onCloudMachine ? findHeadlessChromium() : null;
  return {
    client: () => requireCloudProvider(credentials),
    getAccountToken: async (options) => (account.getStatus().signedIn ? await account.getAccessToken(options).catch(() => null) : null),
    directoryBaseUrl,
    listAccountMachines: () => directory().listMachines(),
    renameMachine: (machineKey, name) => directory().renameMachine(machineKey, name),
    // This brain's release: a machine made from an older template installs it on boot.
    // Only a released build: a development build's version may not be published.
    minAdeVersion: () => stampedAdeVersion(),
    account: () => machines.account(),
    removeAccountMachine: (machineKey) => directory().deleteMachine(machineKey),
    // No window here: the sign-in of a machine this brain made with an
    // unattended yes is approved without a browser, a headless Chromium (the
    // template ships one) as the fallback.
    ...(onCloudMachine ? { approveHeadless: ({ url, signal }: { url: string; signal: AbortSignal }) =>
      approveSignInLink({
        url,
        signal,
        binary: chromium,
        // The link must be on this brain's own Clerk hosts and account directory.
        trust: () => ({
          clerkIssuer: getSharedAccountAttestationConfig({ projectRoots: () => (runtime.projectRoot ? [runtime.projectRoot] : []) }).issuer,
          directoryBaseUrl: directoryBaseUrl(),
        }),
        logger: runtime.logger,
      }) } : {}),
    logger: runtime.logger,
  };
}

/**
 * The `cloud` domain for the CLI and agents: the machine verbs, lane
 * launches and sign-ins. The key and the cap are the account's, so every
 * brain answers the same; making a machine goes to the desktop attached to
 * this brain.
 */
type CloudCardChatService = NonNullable<AdeRuntime["agentChatService"]>;

/**
 * The brain's way to find the project runtime that holds a chat
 * (`crossScopeChats.locateChat`), set once it runs; null in the desktop and
 * the CLI's in-process fallback, which hold one project. A cloud card an agent
 * asks with `--project-root` for another project runs in that project, whose
 * chat service does not hold the asking chat ("Chat session … was not found").
 */
let cloudCardChatLocator: ((chatSessionId: string) => Promise<CloudCardChatService | null>) | null = null;

export function setCloudCardChatLocator(locator: (chatSessionId: string) => Promise<CloudCardChatService | null>): () => void {
  cloudCardChatLocator = locator;
  return () => {
    if (cloudCardChatLocator === locator) cloudCardChatLocator = null;
  };
}

/** The chat service that holds `chatSessionId`: this project's when it knows the chat, else the project's that does. */
async function chatHolding(chatSessionId: string, here: CloudCardChatService): Promise<CloudCardChatService> {
  if (here.permissionLevelOf?.(chatSessionId) != null) return here;
  return (await cloudCardChatLocator?.(chatSessionId).catch(() => null)) ?? here;
}

function buildCloudDomainBundle(runtime: AccountDomainRuntime): { service: OpaqueService; approvePhoneStart: CloudPhoneStartApprover } {
  const signedIn = () => runtime.accountAuthService?.getStatus().signedIn === true;
  const credentials = cloudAccessDeps(runtime);
  // ADE's account server for this account, or null when signed out.
  const accountApi = () => {
    const baseUrl = signedIn() ? getSharedAccountDirectoryBaseUrl({ projectRoots: () => (runtime.projectRoot ? [runtime.projectRoot] : []) }) : null;
    return baseUrl
      ? createCloudApiClient({
          baseUrl,
          accessToken: async (options) => (signedIn() ? await runtime.accountAuthService!.getAccessToken(options).catch(() => null) : null),
        })
      : null;
  };
  const agentLimits = createCloudAgentLimitsStore({
    vault: () => (signedIn() && runtime.accountVaultStore ? cloudVaultFromStore(runtime.accountVaultStore, CLOUD_AGENT_LIMITS_VAULT_KEY) : null),
    machineStore: () => cloudMachineStore(),
    // `PUT /cloud/limits`: only the changed fields, with the revision they replace.
    accountApi,
    logger: runtime.logger,
  });
  // A good list or a finished make also tells the sign-in renewal that the
  // account has cloud computers, with no request of its own.
  const machines = observeCloudComputerLists(createCloudMachines({
    client: () => getCloudProvider(credentials),
    whyNoClient: () => cloudNoProviderSentence(credentials),
    // The account, so a list that leaves out a computer the last one listed keeps it until its own
    // read says it is gone: a window that reads the list through this brain (ADE Web) never sees a
    // kept empty answer delete a computer (`cloudMachines.ts` `held`).
    accountId: () => runtime.accountAuthService?.getStatus().userId ?? null,
    removeAccountMachine: async (machineKey) => {
      if (!runtime.accountAuthService) throw new Error(`This ${BRAND.NAME} isn't signed in to your account.`);
      return await new AccountMachineDirectoryService(runtime.accountAuthService, {
        appVersion: process.env.ADE_CLI_VERSION?.trim() || "0.0.0",
        directoryBaseUrl: () => getSharedAccountDirectoryBaseUrl({ projectRoots: () => (runtime.projectRoot ? [runtime.projectRoot] : []) }),
      }).deleteMachine(machineKey);
    },
    logger: runtime.logger,
  }));
  const agentChatService = runtime.agentChatService ?? null;
  const maker = observeCloudComputerMakes(cloudBrainMakerFor(runtime, machines));
  // The account side of a lane's life, shared with the desktop (`cloudLaneAccount.ts`).
  // A brain holds no connections to the computers, and the desktop reads the list again on its own.
  const laneAccount = createCloudLaneAccount({
    machines,
    client: () => requireCloudProvider(credentials),
    laneBackups: async (machineKey) => {
      const api = accountApi();
      if (!api) throw new Error(`This ${BRAND.NAME} isn't signed in to your ${BRAND.NAME} account.`);
      return await api.laneBackups(null, machineKey);
    },
    forgetMachineConnections: () => undefined,
    changed: () => undefined,
    logger: runtime.logger,
  });
  const { actions: verbs, approvePhoneStart } = buildCloudAgentActionsBundle({
    machines,
    limits: agentLimits,
    desktop: () => runtime.getCloudDesktop?.() ?? null,
    maker,
    laneLaunch: () => cloudLaneLaunchHostFor(runtime, machines),
    // The project's GitHub origin, for a lane launch that names none (the CTO, an automation).
    projectOriginUrl: () => (runtime.projectRoot ? readGitOriginUrl(runtime.projectRoot) : null),
    // The size the person picked for new lanes (Settings, the composer's size
    // button), synced through the account settings. No store: can't read it.
    savedDefaultTier: runtime.accountSettingsStore
      ? () => runtime.accountSettingsStore!.get(ACCOUNT_SCOPE_ALL, CLOUD_DEFAULT_TIER_SETTING_KEY)
      : null,
    // A runtime with no chat service of its own (the CLI's in-process
    // fallback) has no chat to ask in; costly actions are then refused.
    approvals: agentChatService && typeof agentChatService.requestChatInput === "function"
      ? {
          // The card, the chat's details and ADE's words go to the project
          // that holds the chat: one in another project on this brain (a
          // `--project-root` call) is not in this project's chat service.
          requestChatInput: async (input) => (await chatHolding(input.chatSessionId, agentChatService)).requestChatInput(input),
          permissionLevel: async (chatSessionId) => (await chatHolding(chatSessionId, agentChatService)).getPermissionCeiling?.({ actor: { kind: "agent", chatSessionId } }) ?? null,
          callerIdentity: async (chatSessionId) => {
            const holder = await chatHolding(chatSessionId, agentChatService);
            const summary = await holder.getSessionSummary(chatSessionId).catch((error: unknown) => {
              runtime.logger.warn("cloud.caller_identity_summary_failed", { error: getErrorMessage(error) });
              return null;
            });
            const explicitBotId = summary?.identityKey === "cto" && typeof summary.botId === "string"
              ? summary.botId.trim()
              : "";
            const resolvedBotId = summary?.identityKey === "cto"
              ? (
                  (explicitBotId && isBotId(explicitBotId) ? explicitBotId : null)
                  ?? holder.scoutIdOfThread?.(chatSessionId)
                  ?? (holder === agentChatService && runtime.projectScoutId && isBotId(runtime.projectScoutId)
                    ? runtime.projectScoutId
                    : null)
                  ?? (holder === agentChatService && runtime.projectRoot
                    ? (() => {
                        const origin = readGitOriginUrl(runtime.projectRoot);
                        const deviceId = origin ? null : readLocalDeviceId(resolveMachineAdeLayout().adeDir);
                        const scope = ctoBotScopeFor({ origin, deviceId, projectId: runtime.projectId ?? null });
                        return scope ? ctoBotIdFor(scope) : null;
                      })()
                    : null)
                )
              : null;
            if (resolvedBotId && isBotId(resolvedBotId)) {
              const store = runtime.accountSettingsStore;
              const parsed = store ? parseBotRows(botRegistryRowsOf(store.list(BOT_SETTING_SCOPE))) : null;
              const canonicalId = parsed?.merged?.[resolvedBotId] ?? resolvedBotId;
              const bot = parsed?.bots.find((entry) => entry.id === canonicalId) ?? null;
              const projectDirName = runtime.projectRoot ? path.basename(runtime.projectRoot).trim() : "";
              const fallbackName = !explicitBotId && holder === agentChatService && projectDirName
                ? `${projectDirName} CTO`
                : null;
              return { kind: "scout", id: canonicalId, label: bot?.name?.trim() || fallbackName };
            }
            return { kind: "chat", id: chatSessionId, label: summary?.title?.trim() || null };
          },
          isAutomationRun: async (chatSessionId) => Boolean((await (await chatHolding(chatSessionId, agentChatService)).getSessionSummary(chatSessionId).catch(() => null))?.automationRunId),
          isSubagentChat: async (chatSessionId) => Boolean((await (await chatHolding(chatSessionId, agentChatService)).getSessionSummary(chatSessionId))?.orchestrationParentSessionId),
          ...(typeof agentChatService.emitAdeCard === "function"
            ? { postCard: async (chatSessionId: string, card: AdeCardPayload) => (await chatHolding(chatSessionId, agentChatService)).emitAdeCard({ sessionId: chatSessionId, card }) }
            : {}),
          ...(typeof agentChatService.readAdeCard === "function"
            ? { readCard: async (chatSessionId: string, cardId: string) => (await chatHolding(chatSessionId, agentChatService)).readAdeCard({ sessionId: chatSessionId, cardId }) }
            : {}),
          // ADE's words to the agent (the answer to its size request): a wake
          // marked as ADE's own, which waits for a running turn to end.
          ...(typeof agentChatService.messageSession === "function"
            ? {
                tellAgent: async (chatSessionId: string, text: string) => {
                  await (await chatHolding(chatSessionId, agentChatService)).messageSession({
                    sessionId: chatSessionId,
                    kind: "wake",
                    text,
                    metadata: { hostContinuation: { reason: "card_answer" } },
                  });
                },
              }
            : {}),
          ...(typeof agentChatService.queueAgentNote === "function"
            ? {
                noteForNextTurn: (chatSessionId: string, note: string) => {
                  void chatHolding(chatSessionId, agentChatService)
                    .then((holder) => holder.queueAgentNote({ sessionId: chatSessionId, note }))
                    .catch((error: unknown) => runtime.logger.warn("cloud.approval_note_failed", { error: error instanceof Error ? error.message : String(error) }));
                },
              }
            : {}),
          notice: (chatSessionId, message) => {
            void chatHolding(chatSessionId, agentChatService)
              .then((holder) => holder.recordSystemNotice({ sessionId: chatSessionId, message }))
              .catch((error: unknown) => runtime.logger.warn("cloud.approval_notice_failed", { error: error instanceof Error ? error.message : String(error) }));
          },
        }
      : null,
    // On an ADE Cloud computer: its own disk grower, registered by the brain.
    diskGrow: cloudDiskGrowHost,
    projectRoot: runtime.projectRoot ?? null,
    analytics: runtime.productAnalyticsService ?? null,
    lanes: {
      account: () => laneAccount,
      client: () => requireCloudProvider(credentials),
      api: accountApi,
    },
    logger: runtime.logger,
  });
  const cloudSignIns = buildCloudSignInActions({
    vaults: () => cloudSignInVaults(runtime),
    passVault: () => (runtime.accountVaultStore && runtime.accountAuthService?.getStatus().signedIn === true ? claudePassVaultFromStore(runtime.accountVaultStore) : null),
    accountId: () => runtime.accountAuthService?.getStatus().userId ?? null,
    // Which providers people sign in for cloud machines. A six-hour dedupe per
    // provider: at most 36 accepted events a day.
    onSaved: (id) => runtime.productAnalyticsService?.capture({
      event: "ade_feature_used",
      surface: "api",
      properties: { feature: "connections", action: "cloud_sign_in", outcome: `signin_${id}` },
      projectId: null,
      dedupeKey: `cloud_sign_in:${id}`,
      minimumIntervalMs: 6 * 60 * 60 * 1_000,
    }),
    logger: runtime.logger,
  });
  return {
    service: {
      ...verbs,
      ...cloudSignIns,
      ...savedChatReads(credentials),
      ...keptLaneRestoreActions(runtime),
      /** Whether ADE Cloud exists for this account; the only `cloud` action served when it doesn't. */
      access: async () => ({ enabled: await cloudAccessEnabled(credentials) }),
    },
    approvePhoneStart,
  };
}

function buildCloudDomainService(runtime: AccountDomainRuntime): OpaqueService {
  return buildCloudDomainBundle(runtime).service;
}

/**
 * "Move it to my computer" for a kept ADE Cloud lane
 * (shared/cloudKeptLaneRestore.ts): this project's brain restores the lane
 * from the account's server copies. The job runs in the brain's one store
 * (`keptLaneRestores`, ade-cli keptLaneRestore.ts), installed only on a
 * machine that is not an ADE Cloud computer; this project gives it the lane
 * and chat services. `kept_lane_move` is the person's only
 * (`ADE_ACTION_USER_ONLY`).
 */
function keptLaneRestoreActions(runtime: AccountDomainRuntime): {
  kept_lane_move_preview: (args?: unknown) => Promise<CloudKeptLaneRestorePreview>;
  kept_lane_move: (args?: unknown) => Promise<CloudKeptLaneRestoreRecord>;
  kept_lane_move_status: (args?: unknown) => Promise<CloudKeptLaneRestoreRecord | null>;
} {
  const store = async () => {
    const { keptLaneRestores } = await import("../../../../../ade-cli/src/services/cloudChats/keptLaneRestore");
    const installed = keptLaneRestores();
    if (!installed) {
      throw new AdeExpectedError(`This computer can't take a kept ${BRAND.CLOUD_NAME} lane. Move it to one of your own computers with ${BRAND.NAME} open.`, "user");
    }
    return installed;
  };
  const project = async (): Promise<KeptLaneRestoreProject> => {
    const { projectRoot, laneService, sessionService, agentChatService } = runtime;
    if (!projectRoot || !laneService?.importBranch || !sessionService || !agentChatService) {
      throw new AdeExpectedError("Open the lane's project on this computer, then move the lane there.", "user");
    }
    const [{ restoreKeptLaneBranch }, uploader] = await Promise.all([
      import("../../../../../ade-cli/src/services/cloudChats/keptLaneRestore"),
      import("../../../../../ade-cli/src/services/cloudChats/cloudChatUploader"),
    ]);
    return {
      projectRoot,
      originUrl: readGitOriginUrl(projectRoot),
      restoreLane: (args) => restoreKeptLaneBranch({
        ...args,
        projectRoot,
        logger: runtime.logger,
        lanes: {
          list: async () => (await laneService.list({ includeArchived: true, includeStatus: false })).map((lane) => ({
            id: lane.id,
            branchRef: lane.branchRef,
            worktreePath: lane.worktreePath,
            archived: Boolean(lane.archivedAt),
            primary: lane.laneType === "primary",
          })),
          importBranch: (importArgs, options) => laneService.importBranch(importArgs, options),
        },
      }),
      hasSession: async (sessionId) => Boolean(sessionService.get(sessionId)),
      restore: (args) => agentChatService.restoreSavedCloudChat(args),
      restoreCli: (args) => agentChatService.restoreSavedCloudCli(args),
      adopt: uploader.adoptRestoredCloudChat,
      hold: uploader.holdRestoringCloudChat,
      release: uploader.releaseRestoringCloudChat,
    };
  };
  // `fromComputer`: the lane's asleep ADE Cloud computer, released first (the store checks the id).
  const restoreArgs = (args: unknown) => {
    const { laneId, fromComputer } = pickKeptLaneRestoreArgs(args);
    return { laneId: laneId ?? "", ...(fromComputer ? { fromComputer } : {}) };
  };
  return {
    kept_lane_move_preview: async (args) => await (await store()).preview(await project(), restoreArgs(args)),
    kept_lane_move: async (args) => await (await store()).start(await project(), restoreArgs(args)),
    // Null where no restore ran (or no store is installed): nothing to show.
    kept_lane_move_status: async (args) => {
      const { keptLaneRestores } = await import("../../../../../ade-cli/src/services/cloudChats/keptLaneRestore");
      return keptLaneRestores()?.get({ restoreId: pickKeptLaneRestoreArgs(args).restoreId ?? "" }) ?? null;
    },
  };
}

/**
 * The account's saved chats (what each ADE Cloud computer saved before it
 * slept), for a client that has no cloud credential of its own: ADE Web asks
 * a connected brain through `cloud.read`, the way the desktop asks its main
 * process (`registerCloudSavedChatsIpc.ts`). Reads only, and not in the
 * agents' action list. Null is "couldn't ask"; the caller keeps what it shows.
 */
function savedChatReads(credentials: CloudAccessDeps): {
  saved_chats_list: (args?: unknown) => Promise<CloudSavedChatList | null>;
  saved_chats_read: (args?: unknown) => Promise<CloudSavedChatPage | null>;
  saved_chat_machine: (args?: unknown) => Promise<{ machineKey: string; projectId: string | null; projectRoot: string | null } | null>;
} {
  const text = (value: unknown): string | null => (typeof value === "string" && value.trim() ? value.trim() : null);
  const count = (value: unknown): number | undefined => (typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.min(Math.floor(value), 500) : undefined);
  const input = (value: unknown): Record<string, unknown> => (value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {});
  return {
    saved_chats_list: async (args) => {
      const request = input(args);
      const server = cloudServerFor(credentials);
      if (!server) return null;
      return await server.listSavedChats({
        machineKey: text(request.machineKey),
        projectKey: text(request.projectKey),
        limit: count(request.limit),
        cursor: text(request.cursor),
      });
    },
    saved_chats_read: async (args) => {
      const request = input(args);
      const chatId = text(request.chatId);
      const server = cloudServerFor(credentials);
      if (!server || !chatId) return null;
      // No machine key (`ade cloud chats read <chat id>`): the account's list says which computer saved it.
      let machineKey = text(request.machineKey);
      let searched = true;
      for (let page = 0, cursor: string | null = null; !machineKey && page < 5; page += 1) {
        const listed: CloudSavedChatList = await server.listSavedChats({ limit: 200, cursor });
        machineKey = listed.chats.find((chat) => chat.chatId === chatId)?.machineKey ?? null;
        cursor = listed.nextCursor;
        if (!cursor) break;
        if (page === 4) searched = false;
      }
      // Past the newest 1,000 the chat may still exist: say so, never "no such chat".
      if (!machineKey && !searched) throw new Error(`${BRAND.CLOUD_NAME} has no saved chat ${chatId} among your newest 1,000. Pass --machine-key (ade cloud chats --machine-key <key>).`);
      if (!machineKey) return null;
      return await server.readSavedChat({
        machineKey,
        chatId,
        before: typeof request.before === "number" && Number.isFinite(request.before) ? request.before : null,
        limit: count(request.limit),
      });
    },
    /**
     * Which of `machineKeys` (asleep ADE Cloud computers) saved `chatId`, and
     * its project there, from the account's copy: it wakes nothing. The CLI
     * then sends a `--machine` call to that computer, which wakes it. Only
     * where the chat is, never its messages. Null: none of them saved it.
     */
    saved_chat_machine: async (args) => {
      const request = input(args);
      const chatId = text(request.chatId);
      const machineKeys = Array.isArray(request.machineKeys)
        ? request.machineKeys.map(text).filter((key): key is string => key !== null).slice(0, 20)
        : [];
      const server = cloudServerFor(credentials);
      if (!server || !chatId || !machineKeys.length) return null;
      for (const machineKey of machineKeys) {
        const page = await server.readSavedChat({ machineKey, chatId, limit: 1 }).catch(() => null);
        if (page) return { machineKey, projectId: page.chat.projectId ?? null, projectRoot: page.chat.projectRoot ?? null };
      }
      return null;
    },
  };
}

/**
 * The account-level domains a brain serves with no project open, over the
 * machine's account stores (`cloud.call`, `accountVault.call` and `accountSettings.call` in
 * multiProjectRpcServer). The same services a project runtime builds, so
 * every scope answers the same; which actions are served this way is
 * `ADE_ACTION_MACHINE_SCOPED`. The vault opens only ADE Cloud and MCP server items.
 */
const composioWarmSyncByHome = new Map<string, number>();
const COMPOSIO_WARM_SYNC_TTL_MS = 5 * 60_000;

function buildComposioAppsDomainService(runtime: AccountDomainRuntime): OpaqueService | null {
  const layout = resolveMachineAdeLayout();
  const signedIn = () => runtime.accountAuthService?.getStatus().signedIn === true;
  const client = createComposioAccountClient({
    getBaseUrl: () => getSharedAccountDirectoryBaseUrl({
      projectRoots: () => (runtime.projectRoot ? [runtime.projectRoot] : []),
    }),
    getAccessToken: async () => (signedIn() ? await runtime.accountAuthService!.getAccessToken().catch(() => null) : null),
    getMachineKey: () => {
      try {
        return getOrCreateLocalAccountMachineIdentity({ secretsDir: layout.secretsDir }).machineKey;
      } catch {
        return null;
      }
    },
  });
  const warmActiveCache = () => {
    if (!signedIn()) return;
    const now = Date.now();
    const lastWarm = composioWarmSyncByHome.get(layout.adeDir) ?? 0;
    const cached = readComposioActiveCache(layout.adeDir);
    if (now - lastWarm > COMPOSIO_WARM_SYNC_TTL_MS && now - cached.updatedAt > COMPOSIO_WARM_SYNC_TTL_MS) {
      composioWarmSyncByHome.set(layout.adeDir, now);
      void client.listConnections(false)
        .then((res) => writeComposioActiveCache(layout.adeDir, res.connections))
        .catch((error: unknown) => {
          runtime.logger?.warn?.("composio.warm_cache_failed", {
            error: error instanceof Error ? error.message : String(error),
          });
        });
    }
  };
  return toService(buildComposioAppsDomain({
    adeHome: layout.adeDir,
    client,
    warmActiveCache,
    requestChatInput: runtime.agentChatService ? (input) => runtime.agentChatService!.requestChatInput(input) : null,
    wakeChatOnApproval: runtime.agentChatService
      ? async (chatSessionId, prompt) => {
          await runtime.agentChatService!.sendMessage({ sessionId: chatSessionId, text: prompt });
        }
      : undefined,
  }));
}

let sharedMacAppsService: ReturnType<typeof createMacAppsService> | null = null;
function getSharedMacAppsService(runtime?: AccountDomainRuntime) {
  const browser = runtime?.builtInBrowserService;
  const messagesBridge = browser && "messagesSetSettings" in browser && typeof browser.messagesSetSettings === "function"
    ? {
        status: () => browser.messagesStatus(),
        setSettings: (patch: Parameters<typeof browser.messagesSetSettings>[0]) =>
          browser.messagesSetSettings(patch),
      }
    : null;
  if (messagesBridge) {
    return createMacAppsService({
      userDataDir: resolveMachineAdeLayout().adeDir,
      messagesBridge,
    });
  }
  if (!sharedMacAppsService) {
    sharedMacAppsService = createMacAppsService({
      userDataDir: resolveMachineAdeLayout().adeDir,
    });
  }
  return sharedMacAppsService;
}

function buildMacAppsDomainService(runtime: AccountDomainRuntime): OpaqueService | null {
  return toService(buildMacAppsDomain({
    service: getSharedMacAppsService(runtime),
    requestChatInput: runtime.agentChatService ? (input) => runtime.agentChatService!.requestChatInput(input) : null,
  }));
}

export function buildMachineAccountDomainServices(runtime: AccountDomainRuntime): {
  cloud: OpaqueService;
  account_vault: OpaqueService | null;
  account_settings: OpaqueService | null;
  provider_logins: OpaqueService | null;
  passwords: OpaqueService | null;
  composio_apps: OpaqueService | null;
  mac_apps: OpaqueService | null;
  bots: OpaqueService | null;
} {
  return {
    cloud: buildCloudDomainService(runtime),
    account_vault: desktopMachineVaultService(buildAccountVaultDomainService(runtime)),
    // Settings › MCP servers and every other account setting, in a window
    // with no project on this computer (a tab bound to another machine).
    account_settings: buildAccountSettingsDomainService(runtime),
    // The brain's one sign-in sync, the same service a project runtime serves.
    provider_logins: toService(buildProviderLoginsDomainService()),
    // Settings › Passwords & Secrets and the browser's fill with no project open.
    passwords: buildPasswordsDomainService(runtime),
    // Account-wide Composio app connections & 3-tier approval bridge.
    composio_apps: buildComposioAppsDomainService(runtime),
    // This Mac native apps (Messages, Contacts, Notes, Reminders, Calendar, Mail, Location).
    mac_apps: buildMacAppsDomainService(runtime),
    // DAEX Scouts' registry, the same service a project runtime serves.
    bots: buildBotsDomainService(runtime),
  };
}

/**
 * Raise the connect card in a chat and record how it ended, once, here at the
 * brain action: `integration_connect.request`, and the MCP server card when the
 * name is a built-in integration.
 */
async function requestIntegrationConnectWithAnalytics(
  runtime: AdeRuntime,
  agentChatService: NonNullable<AdeRuntime["agentChatService"]>,
  args: unknown,
): Promise<IntegrationConnectRequestResult> {
  const capture = (outcome: "completed" | "kept" | "cancelled" | "failed") =>
    captureAgentCardAnalytics({ analytics: runtime.productAnalyticsService, surface: "api", card: "connect", outcome });
  try {
    const result = await requestIntegrationConnect({
      requestChatInput: (input) => agentChatService.requestChatInput(input),
      adapters: integrationConnectAdapters(runtime),
    }, args);
    capture(!result.connected ? "cancelled" : result.method === "already" ? "kept" : "completed");
    if (result.connected && result.method !== "already") markFeatureFound("connect-cards");
    return result;
  } catch (error) {
    capture("failed");
    throw error;
  }
}

function buildIntegrationConnectDomainService(runtime: AdeRuntime): OpaqueService {
  const agentChatService = runtime.agentChatService;
  return {
    status: () => listIntegrationConnections({ adapters: integrationConnectAdapters(runtime) }),
    ...(agentChatService
      ? { request: (args?: unknown) => requestIntegrationConnectWithAnalytics(runtime, agentChatService, args) }
      : {}),
  };
}

/** One registry service per runtime, built on first use: the vault-writing half of Settings › Integrations › MCP servers. */
const mcpRegistryServices = new WeakMap<AdeRuntime, ReturnType<typeof createMcpRegistryService>>();

function mcpRegistryDeps(runtime: AdeRuntime): McpServerRequestDeps {
  let registry = mcpRegistryServices.get(runtime);
  if (!registry) {
    registry = createMcpRegistryService({
      vault: mcpRegistryVaultFromStore(() => runtime.accountVaultStore ?? null),
      adeHome: resolveMachineAdeLayout().adeDir,
      logger: { warn: (event, meta) => runtime.logger.warn(event, meta) },
    });
    mcpRegistryServices.set(runtime, registry);
  }
  return {
    settings: runtime.accountSettingsStore ?? null,
    vault: runtime.accountVaultStore ?? null,
    registry,
    scanConfigs: (projectRoot) => scanProviderMcpConfigs({ projectRoot }),
    projectRoot: runtime.projectRoot ?? null,
  };
}

/**
 * The MCP server registry, for agents. `list` reads the person's setup on
 * this machine (names and set/not-set only, never a value). `request` raises
 * the MCP server card in the caller's own chat and saves the server the way
 * Settings › Integrations › MCP servers does, on the machine that runs the chat.
 * `remove` asks the same way before it takes one out. `chatStatus` says which
 * servers a chat's running agent lacks or still has (the "Refresh chat" chip).
 */
function buildMcpRegistryDomainService(runtime: AdeRuntime): OpaqueService {
  const agentChatService = runtime.agentChatService;
  return {
    list: () => listMcpRegistry(mcpRegistryDeps(runtime)),
    ...(agentChatService
      ? {
          request: async (args?: unknown) => {
            // A built-in integration's name runs the connect card, which records itself.
            const capture = (outcome: "completed" | "kept" | "cancelled" | "failed") =>
              captureAgentCardAnalytics({ analytics: runtime.productAnalyticsService, surface: "api", card: "mcp_server", outcome });
            try {
              const result = await requestMcpServer({
                ...mcpRegistryDeps(runtime),
                requestChatInput: (input) => agentChatService.requestChatInput(input),
                connectIntegration: (connectArgs) => requestIntegrationConnectWithAnalytics(runtime, agentChatService, connectArgs),
              }, args);
              if (result.added) {
                capture("completed");
                markFeatureFound("connect-cards");
              } else if ("already" in result) capture("kept");
              else if ("declined" in result) capture("cancelled");
              return result;
            } catch (error) {
              capture("failed");
              throw error;
            }
          },
          remove: async (args?: unknown) => {
            const capture = (outcome: "completed" | "cancelled" | "failed") =>
              captureAgentCardAnalytics({ analytics: runtime.productAnalyticsService, surface: "api", card: "mcp_server_remove", outcome });
            try {
              const result = await requestMcpServerRemoval({
                ...mcpRegistryDeps(runtime),
                requestChatInput: (input) => agentChatService.requestChatInput(input),
              }, args);
              capture(result.removed ? "completed" : "cancelled");
              // An account-wide change on every machine: leave a trace of it.
              if (result.removed) runtime.logger.info("mcp_registry.server_removed", { server: result.name });
              return result;
            } catch (error) {
              capture("failed");
              throw error;
            }
          },
          chatStatus: (args?: { chatSessionId?: unknown; sessionId?: unknown }) => {
            const raw = args?.chatSessionId ?? args?.sessionId;
            const sessionId = typeof raw === "string" ? raw.trim() : "";
            return sessionId ? agentChatService.mcpRegistryChatStatus(sessionId) : { missing: [], changed: [], removed: [] };
          },
        }
      : {}),
  };
}

function buildStorageDomainService(runtime: AdeRuntime): OpaqueService | null {
  const storageInsightsService = runtime.storageInsightsService;
  if (!storageInsightsService) return null;
  return {
    getSnapshot: (args?: { forceRefresh?: boolean; measureLanes?: boolean }) => storageInsightsService.getSnapshot(args),
    compressNow: () => storageInsightsService.compressNow(),
    runMaintenanceNow: () => storageInsightsService.runMaintenanceNow(),
    deletedLaneChatsSummary: () => storageInsightsService.deletedLaneChatsSummary(),
    laneBuildOutputRemoved: (args?: { laneId?: string }) =>
      typeof args?.laneId === "string" && args.laneId.trim()
        ? storageInsightsService.laneBuildOutputRemoved(args.laneId.trim())
        : Promise.resolve(null),
    cleanupPreview: (args?: { targets?: Parameters<typeof storageInsightsService.cleanupPreview>[0] }) =>
      storageInsightsService.cleanupPreview(args?.targets ?? []),
    cleanup: (args?: {
      targets?: Parameters<typeof storageInsightsService.cleanup>[0];
      preview?: Parameters<typeof storageInsightsService.cleanup>[1]["preview"];
    }) => storageInsightsService.cleanup(args?.targets ?? [], {
      preview: args?.preview ?? { items: [], totalBytes: 0, blocked: [] },
    }),
  };
}


/**
 * The usage service's own methods, plus `getUsageLimits`: the quota snapshot
 * cut down to what an agent plans with (`ade usage limits`). It also names the
 * account the asking chat runs on, which the usage service cannot see.
 */
function buildUsageDomainService(runtime: AdeRuntime): OpaqueService | null {
  const usage = runtime.usageTrackingService;
  if (!usage) return null;
  // The account mark is extra: a chat or registry that cannot be read leaves it
  // off and says why in the log, and the limits still come back.
  const chatAccount = async (chatSessionId: string): Promise<{ provider: string; instanceId: string } | null> => {
    try {
      const summary = await runtime.agentChatService?.getSessionSummary(chatSessionId);
      const instanceId = summary ? resolveChatInstanceId(summary.provider, summary.instanceId) : null;
      return summary && instanceId ? { provider: summary.provider, instanceId } : null;
    } catch (error) {
      runtime.logger.warn("usage.limits_chat_account_unavailable", { chatSessionId, error: getErrorMessage(error) });
      return null;
    }
  };
  return {
    ...(usage as unknown as OpaqueService),
    getUsageLimits: async (args?: { provider?: unknown; chatSessionId?: unknown }) => {
      const chatSessionId = typeof args?.chatSessionId === "string" ? args.chatSessionId.trim() : "";
      return buildUsageLimitsReport(usage.getUsageSnapshot(), {
        nowMs: Date.now(),
        provider: typeof args?.provider === "string" ? args.provider : null,
        chat: chatSessionId ? await chatAccount(chatSessionId) : null,
      });
    },
  };
}

function buildProjectHealthDomainService(runtime: AdeRuntime): OpaqueService | null {
  const projectHealthService = runtime.projectHealthService;
  if (!projectHealthService) return null;
  return {
    getReport: (args?: { forceRefresh?: boolean }) => projectHealthService.getReport(args ?? {}),
    fix: (args: { fixId: string }) => projectHealthService.fix(args),
    ignore: (args: ProjectHealthIgnoreArgs) => projectHealthService.ignore(args),
    unignore: (args: ProjectHealthUnignoreArgs) => projectHealthService.unignore(args),
  };
}

export function getAdeActionDomainServices(
  runtime: AdeRuntime,
): Partial<Record<AdeActionDomain, OpaqueService | null | undefined>> {
  const automationsEnabled = areAutomationsEnabledForPackagedState(Boolean(runtime.isPackaged));
  return {
    account: runtime.accountAuthService
      ? toService(createAccountActionDomainService(
          runtime.accountAuthService,
          runtime.productAnalyticsService ?? undefined,
        ))
      : null,
    attention: toService(buildAttentionDomainService(runtime)),
    keep_awake: toService(buildKeepAwakeDomainService(runtime)),
    settings: toService(buildSettingsDomainService(runtime)),
    remote_mcp: toService(buildRemoteMcpDomainService(runtime)),
    lane_share: toService(buildLaneShareDomainService(runtime)),
    lane: toService(buildLaneDomainService(runtime)),
    proxy: toService(buildProxyDomainService(runtime)),
    git: toService(runtime.gitService),
    diff: toService(runtime.diffService),
    conflicts: toService(runtime.conflictService),
    pr: toService(buildPrDomainService(runtime)),
    tests: toService(runtime.testService),
    chat: toService(buildChatDomainService(runtime)),
    keybindings: toService(runtime.keybindingsService),
    ai: toService(buildAiDomainService(runtime)),
    onboarding: toService(runtime.onboardingService),
    automation_planner: automationsEnabled ? toService(runtime.automationPlannerService) : null,
    cto_state: toService(buildCtoStateDomainService(runtime)),
    cto_memory: toService(buildCtoMemoryDomainService(runtime)),
    bots: buildBotsDomainService(runtime),
    session: toService(buildSessionDomainService(runtime)),
    operation: toService(runtime.operationService),
    ade_project: toService(runtime.adeProjectService),
    project_config: toService(runtime.projectConfigService),
    project_secret: toService(buildProjectSecretDomainService(runtime)),
    passwords: toService(buildPasswordsDomainService(runtime)),
    messages: runtime.builtInBrowserService
      ? toService(buildMessagesDomain({
          bridge: runtime.builtInBrowserService,
          requestChatInput: runtime.agentChatService ? (input) => runtime.agentChatService!.requestChatInput(input) : null,
          authenticatorCode: runtime.passwordService
            ? async (site, username) => await runtime.passwordService!.currentCode({ site, username })
            : undefined,
          resolveContactHandles: (query) => getSharedMacAppsService().resolveContactHandlesIfConnected(query),
        }))
      : null,
    mac_apps: buildMacAppsDomainService(runtime),
    composio_apps: buildComposioAppsDomainService(runtime),
    integration_connect: buildIntegrationConnectDomainService(runtime),
    ...(() => {
      const cloudBundle = buildCloudDomainBundle(runtime);
      return {
        cloud: cloudBundle.service,
        cloud_phone: toService(cloudPhoneDomainFor(runtime, cloudBundle.approvePhoneStart)),
      };
    })(),
    mcp_registry: buildMcpRegistryDomainService(runtime),
    account_settings: buildAccountSettingsDomainService(runtime),
    account_vault: buildAccountVaultDomainService(runtime),
    linear_credentials: toService(runtime.linearCredentialService),
    linear_oauth: buildLinearOAuthDomainService(runtime),
    linear_agent: buildLinearAgentDomainService(runtime),
    linear_issue_tracker: toService(buildLinearIssueTrackerDomainService(runtime)),
    github: buildGithubDomainService(runtime),
    jira: toService(runtime.jiraService),
    issues: toService(runtime.issueTrackerService),
    usage: buildUsageDomainService(runtime),
    analytics: toService(runtime.productAnalyticsService),
    storage: toService(buildStorageDomainService(runtime)),
    project_health: toService(buildProjectHealthDomainService(runtime)),
    archive: toService(createArchiveService(runtime)),
    budget: toService(runtime.budgetCapService),
    update: toService(runtime.autoUpdateService),
    file: toService(buildFileDomainService(runtime)),
    pty: runtime.ptyService ? toService({
      ...runtime.ptyService,
      dispose(args: PtyDisposeArgs) {
        return args.confirmProcessExit === true
          ? runtime.ptyService.disposeWithExitReceipt(args)
          : runtime.ptyService.dispose(args);
      },
    }) : null,
    terminal: toService(buildTerminalDomainService(runtime)),
    layout: toService(buildLayoutDomainService(runtime)),
    tiling_tree: toService(buildTilingTreeDomainService(runtime)),
    remote_work: toService(buildRemoteWorkDomainService(runtime)),
    machine_stats: toService(buildMachineStatsDomainService(runtime)),
    work_tools: toService(runtime.workToolsStateService),
    computer_use_artifacts: toService(buildComputerUseArtifactsDomainService(runtime)),
    ios_simulator: toService(runtime.iosSimulatorService),
    // One private macOS screen per lane. The domain's own readers and its
    // platform gate live beside the service in `macDesktopActionDomain.ts`.
    mac_desktop: toService(buildMacDesktopDomainService(runtime)),
    // One Android emulator per lane. The argument readers live beside the
    // service in `androidActionDomain.ts`; null service = no domain.
    android_emulator: toService(buildAndroidDomainService(runtime)),
    app_control: toService(runtime.appControlService),
    built_in_browser: toService(runtime.builtInBrowserService),
    automations: automationsEnabled ? toService(buildAutomationsDomainService(runtime)) : null,
    issue: toService(buildIssueDomainService(runtime)),
    search: toService(buildSearchDomainService(runtime)),
    "external-sessions": toService(buildExternalSessionsDomainService(runtime)),
    provider_instances: toService(buildProviderInstancesDomainService(runtime)),
    // The sign-ins the account keeps for ADE Cloud; the brain's one service answers.
    provider_logins: toService(buildProviderLoginsDomainService()),
  };
}

/**
 * The action lookup `ade-action` automation steps run through. Same allowlist
 * and rule as `run_ade_action`; `getServices` is read on every call, so
 * late-bound services are seen.
 */
export function createAutomationAdeActionLookup(
  getServices: () => Partial<Record<AdeActionDomain, unknown>>,
): AutomationAdeActionRegistry {
  return {
    isAllowed(domain, action) {
      return isAutomationAllowedAdeAction(domain as AdeActionDomain, action);
    },
    getService(domain) {
      return (getServices()[domain as AdeActionDomain] ?? null) as Record<string, unknown> | null;
    },
    getServices,
    listDomains() {
      return Object.keys(ADE_ACTION_ALLOWLIST);
    },
    listActions(domain) {
      return [...(ADE_ACTION_ALLOWLIST[domain as AdeActionDomain] ?? [])]
        // Same rule as `isAllowed`, so nothing listed is refused when run.
        .filter((action) => isAutomationAllowedAdeAction(domain as AdeActionDomain, action));
    },
  };
}
