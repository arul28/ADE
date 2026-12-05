// First: folds DAEX_* env vars into the ADE_* names the code reads
// (shared/envAliases.ts). A no-op when cli.ts already did it.
import { isPathInside } from "../../desktop/src/main/services/shared/pathCompare";
import "../../desktop/src/shared/envAliasesInit";
import { describeDaexEnvAliasConflicts, takeDaexEnvAliasConflicts } from "../../desktop/src/shared/envAliases";
import "./lib/packagedRuntimeFlag";
import type { PasswordService } from "./services/passwords/passwordService";
import { resolveCloudUpdateTrack } from "./services/runtime/updateTrackStore";
import { registerProviderLoginRuntime } from "../../desktop/src/main/services/providerLogins/providerLoginHooks";
import { onAccountProjectListChanged } from "./services/projects/accountProjectListChanges";
import { assertLocalProjectDataAvailable, recordLocalProjectDatabaseIdentity } from "./services/projects/projectRegistry";
import { assertProjectRootReadable } from "./services/projects/projectRootAccess";
import {
  reportProjectRootNotAnswering,
  unwatchProjectRoot,
  watchProjectRoot,
} from "./services/projects/projectRootAccessMonitor";
import { setSentryEventMirror, setSentryUserResolver } from "../../desktop/src/shared/sentry/eventFilter";
import type { RemoteWorkChatEnded, RemoteWorkTurnRelease } from "../../desktop/src/shared/chatRemoteWork";
import { createExceptionAnalyticsMirror } from "../../desktop/src/main/services/analytics/exceptionProductAnalytics";
import { defaultCliShimsRoot } from "../../desktop/src/main/services/shared/cliShimsRoot";
import type { CrossMachineHandoffTransport } from "../../desktop/src/main/services/chat/crossMachineHandoffOrchestrator";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as nodePty from "node-pty";
import { isSourceCheckoutRuntimeModule } from "./runtimePackaging";
import { brainReportsAsRelease } from "./sentry/brainBuild";
import { machineTelemetryIdReader } from "../../desktop/src/main/services/analytics/machineTelemetryId";
import { resolveReleaseChannel } from "../../desktop/src/shared/packageChannel";
import { BRAND } from "../../desktop/src/shared/brand";
import { LAUNCH_PROFILE_TOOL_TYPE, type LaunchProfile } from "../../desktop/src/shared/cliLaunch";
import { createFileLogger, type Logger } from "../../desktop/src/main/services/logging/logger";
import { classifySqliteOpenError, openKvDb, type AdeDb } from "../../desktop/src/main/services/state/kvDb";
import { sqliteErrorClass } from "../../desktop/src/main/services/state/sqliteErrors";
import { createRegisteredSyncPeerGate } from "../../desktop/src/main/services/state/syncPeerCompactionGate";
import { stripHostRuntimeEnv } from "../../desktop/src/main/services/shared/hostRuntimeEnv";
import {
  clearLastFailure,
  recordLastFailure,
} from "../../desktop/src/main/services/runtime/lastFailureStore";
import { mapKvDbOpenErrorCode } from "../../desktop/src/shared/types/recovery";
import { codedError } from "../../desktop/src/shared/codedError";
import { markExpected } from "../../desktop/src/shared/expectedError";
import { shippedVersionOrNull } from "../../desktop/src/shared/updateTrack";
import { staleLaneDays } from "../../desktop/src/shared/laneCleanup";
import {
  detectCloudPlaceholderFile,
  detectCloudStorageProvider,
  storageUnreadableMessage,
} from "../../desktop/src/main/services/storage/cloudPlaceholder";
import { detectDefaultBaseRef, toProjectInfo, upsertProjectRow } from "../../desktop/src/main/services/projects/projectService";
import { cleanupLegacyAdeSkills } from "../../desktop/src/main/services/skills/legacySkillCleanupService";
import {
  createAdeProjectService,
  initializeOrRepairAdeProject,
} from "../../desktop/src/main/services/projects/adeProjectService";
import { createConfigReloadService } from "../../desktop/src/main/services/projects/configReloadService";
import { createOperationService } from "../../desktop/src/main/services/history/operationService";
import { createLaneService, type LaneDeleteTeardownDeps } from "../../desktop/src/main/services/lanes/laneService";
import { brainStartIsInRestartLoop } from "./sentry/brainRestartLoop";
import {
  createSessionService,
  STALE_RUNNING_SESSION_RESCAN_DELAY_MS,
} from "../../desktop/src/main/services/sessions/sessionService";
import { createLateBoundSettle, createSettleWiring } from "../../desktop/src/main/services/sessions/settleWiring";
import { createProjectConfigService } from "../../desktop/src/main/services/config/projectConfigService";
import { createConflictService } from "../../desktop/src/main/services/conflicts/conflictService";
import { createGitOperationsService } from "../../desktop/src/main/services/git/gitOperationsService";
import { createDiffService } from "../../desktop/src/main/services/diffs/diffService";
import { createPtyService } from "../../desktop/src/main/services/pty/ptyService";
import type { TrackedCliTurnEndedEvent } from "../../desktop/src/main/services/pty/cliTurnSignals";
import { terminalShellPreferenceStoreFor } from "../../desktop/src/main/services/pty/terminalShells";
import { createProjectSearchService } from "../../desktop/src/main/services/search/searchServiceWiring";
import type { SearchService } from "../../desktop/src/main/services/search/searchService";
import {
  createExternalSessionsService,
} from "../../desktop/src/main/services/externalSessions/externalSessionsService";
import { chatImportedRefsProvider } from "../../desktop/src/main/services/externalSessions/liveChatProviderRefs";
import { createSupervisedPtyLoader } from "../../desktop/src/main/services/pty/supervisedPtyHost";
import { createTestService } from "../../desktop/src/main/services/tests/testService";
import { createKeybindingsService } from "../../desktop/src/main/services/keybindings/keybindingsService";
import type { createAgentToolsService } from "../../desktop/src/main/services/agentTools/agentToolsService";
import type { createAdeCliService } from "../../desktop/src/main/services/cli/adeCliService";
import type { createDevToolsService } from "../../desktop/src/main/services/devTools/devToolsService";
import { createOnboardingService } from "../../desktop/src/main/services/onboarding/onboardingService";
import { createLaneEnvironmentService } from "../../desktop/src/main/services/lanes/laneEnvironmentService";
import {
  planNewLaneEnvironment,
  runDefaultLaneEnvironmentSetup,
  runLaneEnvironmentSetup,
} from "../../desktop/src/main/services/lanes/laneEnvironmentSetup";
import { createChatLaunchService, type ChatLaunchService, type ChatLaunchServiceDeps } from "../../desktop/src/main/services/chat/chatLaunchService";
import { resolveChatCreateModel } from "../../desktop/src/main/services/chat/chatCreateModelResolution";
import { fetchLaneStartBranch } from "../../desktop/src/main/services/chat/chatLaunchStartFetch";
import { resolveGitCommit, runGit } from "../../desktop/src/main/services/git/git";
import { createLaneTemplateService } from "../../desktop/src/main/services/lanes/laneTemplateService";
import { createCachedProjectOriginReader, createProjectNewLaneSettings } from "../../desktop/src/main/services/lanes/newLaneSettingsStore";
import { createAutomationRuleAccountStore } from "../../desktop/src/main/services/automations/automationRuleAccountStore";
import { createAutomationCloudRegistrar, type AutomationCloudRegistrar } from "../../desktop/src/main/services/automations/automationCloudRegistrar";
import { CLOUD_AGENT_LIMITS_VAULT_KEY } from "../../desktop/src/main/services/adeCloud/cloudSleep";
import { resolveWebhookRelayBaseUrl } from "../../desktop/src/main/services/automations/customWebhookService";
import { ACCOUNT_RELAY_TOKEN_HEADER } from "../../desktop/src/main/services/github/githubRelayConfig";
import { createCloudApiClient } from "../../desktop/src/shared/cloudApiClient";
import { createPortAllocationService } from "../../desktop/src/main/services/lanes/portAllocationService";
import { createLaneProxyService } from "../../desktop/src/main/services/lanes/laneProxyService";
import { createProxyService, type ProxyService } from "./services/proxy/proxyService";
import { registerHarnessProxyStarter } from "../../desktop/src/main/services/chat/harnessLaunchPrepare";
import {
  releaseLaneRuntimeResources,
  teardownArchivedLaneEnvironment,
} from "../../desktop/src/main/services/lanes/laneRuntimeLifecycle";
import { createOAuthRedirectService } from "../../desktop/src/main/services/lanes/oauthRedirectService";
import { createRuntimeDiagnosticsService } from "../../desktop/src/main/services/lanes/runtimeDiagnosticsService";
import { createDiskPressureMonitor } from "../../desktop/src/main/services/storage/diskPressure";
import { isAdeCloudComputer } from "../../desktop/src/main/services/adeCloud/cloudComputerRules";
import { DAEX_CLOUD_WHERE_KEY } from "../../desktop/src/shared/whereScope";
import { fallbackCommitIdentity } from "./services/github/cloudGitIdentity";
import { registerRemoteWorkShellCheck } from "../../desktop/src/main/services/remoteWork/remoteWorkCopyService";
import { isRemoteWorkScratchTerminal } from "../../desktop/src/main/services/remoteWork/remoteWorkScratch";
import { createStorageInsightsService } from "../../desktop/src/main/services/storage/storageInsightsService";
import {
  createProjectHealthService,
  createProjectHealthTurnStateReader,
} from "./services/projects/projectHealth/projectHealthService";
import {
  applyShellConfigEnv,
  augmentProcessPathWithShellAndKnownCliDirs,
  readCachedShellConfigEnv,
  setPathEnvValue,
} from "../../desktop/src/main/services/ai/cliExecutableResolver";
import { resolveAdeLayout } from "../../desktop/src/shared/adeLayout";
import { createAgentChatService, flushAllQueuedTranscriptWrites, listMachineProviderAccountChatLoad, writeSessionLinearIssueContextFile } from "../../desktop/src/main/services/chat/agentChatService";
import { waitForPiSdkCredentialWrites } from "../../desktop/src/main/services/chat/piSdkPool";
import { createLaneRuntimeEnvResolver, createSessionLinearEnvResolver } from "../../desktop/src/main/services/pty/terminalSessionEnv";
import { createChatRuntimeBudget } from "../../desktop/src/main/services/chat/chatRuntimeBudget";
import { freeModelsRelayDepsFor, processFreeModelsRelay } from "../../desktop/src/main/services/freeModels/freeModelsRelay";
import { trackedCliIdentity } from "../../desktop/src/main/services/chat/cliSessionLifecycle";
import { borrowSharedMachinePowerSource } from "./services/power/sharedMachinePowerMonitor";
import type { BrainKeepAwakeService } from "./services/power/brainKeepAwakeService";
import type { createPrService } from "../../desktop/src/main/services/prs/prService";
import {
  emitPrCardsForChange,
  type PrCardChange,
  type PrCardChatSink,
  type PrCardDataSource,
} from "../../desktop/src/main/services/prs/prChatCards";
import { createPrPollingService } from "../../desktop/src/main/services/prs/prPollingService";
import { createPrWatchService, type PrWatchService } from "../../desktop/src/main/services/prs/prWatchService";
import { createTerminalWatchService, type TerminalWatchService } from "../../desktop/src/main/services/pty/terminalWatchService";
import { createPrShellLinkWatcher, shellPrBodyRepairVia } from "../../desktop/src/main/services/prs/prShellLinkWatcher";
import { createSettledLaneReleaseActions, createSettledLaneReleaseService } from "../../desktop/src/main/services/sessions/settledLaneReleaseService";
import { chatLivenessReader, createPrMergeAutoSettlementService } from "../../desktop/src/main/services/prs/prMergeAutoSettlementService";
import { createCtoStateService } from "../../desktop/src/main/services/cto/ctoStateService";
import { createCtoMemoryService } from "../../desktop/src/main/services/cto/ctoMemoryService";
import { createCtoAccountCopyService, type CtoAccountCopyService } from "../../desktop/src/main/services/cto/ctoAccountCopyService";
import { reportCtoHomeMove, reportCtoMessageReaction, reportScoutAsk } from "../../desktop/src/main/services/analytics/ctoHomeProductAnalytics";
import { reportCtoWorkAutoClosed } from "../../desktop/src/main/services/analytics/ctoLearningProductAnalytics";
import { accountRepoScopeKey } from "../../desktop/src/shared/accountSettingsScope";
import type { RepositoryKeys } from "../../desktop/src/shared/repositoryAliases";
import { accountProjectsOnThisComputer, repositoryKeysOnThisComputer } from "./services/projects/accountProjectAliases";
import type { createLinearCredentialService } from "../../desktop/src/main/services/cto/linearCredentialService";
import { createLinearOAuthService } from "../../desktop/src/main/services/cto/linearOAuthService";
import type { createLinearIssueTracker } from "../../desktop/src/main/services/cto/linearIssueTracker";
import {
  createLinearChatLinkPublisher,
  publishLinearLaneCard,
} from "../../desktop/src/main/services/cto/linearLaneCardService";
import { createAiIntegrationService } from "../../desktop/src/main/services/ai/aiIntegrationService";
import { createJevService, type JevService } from "../../desktop/src/main/services/jev/jevService";
import { jevTallyFileStore } from "../../desktop/src/main/services/jev/jevTally";
import { jevEnabled } from "../../desktop/src/shared/jevSettings";
import { createSettleNudgeSweep } from "../../desktop/src/main/services/chat/settleNudgeSweep";
import {
  adoptPlaintextApiKey,
  initApiKeyStore,
  isKnownApiKeyProvider,
  saveOfferedApiKey,
} from "../../desktop/src/main/services/ai/apiKeyStore";
import {
  moveLocalYamlApiKeys,
  moveLocalYamlApiKeysForProject,
} from "../../desktop/src/main/services/config/localYamlApiKeys";
import type { createSyncService } from "./services/sync/syncService";
import type { SharedSyncListener } from "./services/sync/sharedSyncListener";
import { createSyncStatusEventPublisher } from "./services/sync/syncStatusEventPublisher";
import type { createSyncHostService, SyncRuntimeKind } from "./services/sync/syncHostService";
import { getSharedModelPickerStore } from "./services/modelPickerStore";
import { createAutomationIngressService, createKvIngressCursorStore } from "../../desktop/src/main/services/automations/automationIngressService";
import { createLinearAccessTokenGetter, createLinearIngressService } from "../../desktop/src/main/services/automations/linearIngressService";
import { createLinearAgentRuntime, type LinearAgentRuntime } from "../../desktop/src/main/services/cto/linearAgentRuntime";
import { localLinkOwnership } from "./services/projects/localLinkOwnership";
import { createLinearInboxAttentionService } from "../../desktop/src/main/services/cto/linearInboxAttentionService";
import { linearIssuePatchFromEvent } from "../../desktop/src/main/services/cto/linearLaneSync";
import { createLinearProofPoster } from "../../desktop/src/main/services/cto/linearProofPoster";
import { buildLinearAutomationDispatches } from "../../desktop/src/main/services/automations/linearAutomationDispatch";
import { createCursorCloudIngressService } from "../../desktop/src/main/services/automations/cursorCloudIngressService";
import { createCursorCloudFleetService } from "../../desktop/src/main/services/chat/cursorCloudFleetService";
import { createCloudAgentsServiceFromHost, type CloudAgentsService } from "../../desktop/src/main/services/chat/cloudAgentsService";
import { resolveDevinCloudBinary } from "../../desktop/src/main/services/chat/devinCloudBinary";
import { buildCursorCloudAutomationDispatches } from "../../desktop/src/main/services/automations/cursorCloudAutomationDispatch";
import { openCursorCloudCredentialStore } from "../../desktop/src/main/services/chat/cursorCloudCreateOptions";
import { createAutomationSecretService } from "../../desktop/src/main/services/automations/automationSecretService";
import { createProjectSecretService } from "../../desktop/src/main/services/secrets/projectSecretService";
import type { createGithubService } from "../../desktop/src/main/services/github/githubService";
import { createJiraCredentialService } from "../../desktop/src/main/services/jira/jiraCredentialService";
import { createJiraService } from "../../desktop/src/main/services/jira/jiraService";
import { createIssueTrackerService } from "../../desktop/src/main/services/issueTrackers/issueTrackerService";
import {
  ADE_AGENT_SKILLS_DIRS_ENV,
  ADE_BUNDLED_AGENT_SKILLS_DIR_ENV,
  joinAdeAgentSkillRoots,
  splitAdeAgentSkillRoots,
} from "../../desktop/src/shared/agentSkillRoots";
import { adePromptAgentSkillRoots, withoutWithheldAgentSkillsEnv } from "../../desktop/src/main/services/skills/agentSkillRuntimeService";
import {
  attachSharedUsageTrackingScope,
  createUsageTrackingService,
  type UsageTrackingHost,
} from "../../desktop/src/main/services/usage/usageTrackingService";
import { linkAccountPriceOverrides, syncAccountPriceOverrides } from "../../desktop/src/main/services/usage/usagePriceOverrides";
import { createBudgetCapService } from "../../desktop/src/main/services/usage/budgetCapService";
import { installedSpendCapAccount } from "../../desktop/src/main/services/usage/spendCapAccount";
import { getSharedTurnUsageLedger } from "../../desktop/src/main/services/usage/turnUsageLedger";
import {
  attachSharedUsageResearchUploader,
  createUsageResearchUploader,
} from "../../desktop/src/main/services/usage/usageResearchUploader";
import {
  createProductAnalyticsService,
  defaultProductAnalyticsStateFile,
  getSharedProductAnalyticsService,
  type ProductAnalyticsService,
} from "../../desktop/src/main/services/analytics/productAnalyticsService";
import {
  createUsageProductAnalyticsExporter,
  type UsageProductAnalyticsExporter,
} from "../../desktop/src/main/services/analytics/usageProductAnalyticsExporter";
import {
  captureDailyJevAnalytics,
  captureDailyUsageAnalytics,
  completedDailyUsageAnalyticsTarget,
} from "../../desktop/src/main/services/analytics/dailyUsageAnalytics";
import {
  captureAgentTurnSettledAnalytics,
  captureChatAutoResumeAnalytics,
  captureChatCompactionAnalytics,
  captureChatHandoffReplayAnalytics,
  captureChatSideChatAnalytics,
  captureAppControlAnalytics,
  captureMacDesktopAnalytics,
  captureAppleDeviceAnalytics,
  captureAndroidDeviceAnalytics,
  captureUserBrowserAnalytics,
  captureChatMentionsExpandedAnalytics,
  captureClaudeHooksIgnoredAnalytics,
  captureClaudePluginsIgnoredAnalytics,
  captureCrossMachineMoveAnalytics,
  captureRemoteWorkAnalytics,
  captureSessionMetadataRegeneratedAnalytics,
} from "../../desktop/src/main/services/analytics/agentTurnProductAnalytics";
import { addFeatureFoundSink, createFeatureFoundRecorder } from "../../desktop/src/main/services/onboarding/featureFound";
import {
  captureAutomationRunOnChangedAnalytics,
  captureChatAccountSwitchedAnalytics,
  captureFallbackChainAnalytics,
  captureNewLaneLaunchAnalytics,
  capturePendingInputDismissedAnalytics,
  captureSessionImportAnalytics,
  captureFeatureUsedAnalytics,
} from "../../desktop/src/main/services/analytics/featureProductAnalytics";
import { createSessionDeltaService } from "../../desktop/src/main/services/sessions/sessionDeltaService";
import { createProcessRegistryService } from "../../desktop/src/main/services/runtime/processRegistryService";
import type { createAutoUpdateService } from "../../desktop/src/main/services/updates/autoUpdateService";
import {
  createComputerUseArtifactBrokerService,
  type ComputerUseArtifactBrokerService,
} from "../../desktop/src/main/services/computerUse/computerUseArtifactBrokerService";
import {
  createIosSimulatorService,
  type IosSimulatorService,
} from "../../desktop/src/main/services/ios/iosSimulatorService";
import {
  createAppControlService,
  type AppControlService,
} from "../../desktop/src/main/services/appControl/appControlService";
import { resolveSessionLaneId } from "../../desktop/src/main/services/lanes/resolveSessionLaneId";
import {
  createMacDesktopService,
  type MacDesktopService,
} from "../../desktop/src/main/services/macDesktop/macDesktopService";
import { createMacDesktopLogger } from "../../desktop/src/main/services/macDesktop/macDesktopLogger";
import type { BotSeatOwners } from "./services/bots/botsScopeRouting";
import { createAndroidEmulatorService } from "../../desktop/src/main/services/android/androidEmulatorService";
import {
  AndroidEmulatorOwnersStore,
  machineAndroidEmulatorOwnersPath,
} from "../../desktop/src/main/services/android/androidEmulatorOwners";
import {
  createAndroidEmulatorLifecycle,
  type AndroidEmulatorLifecycle,
} from "../../desktop/src/main/services/android/androidEmulatorSweep";
import { readProcessStartTimeMs } from "../../desktop/src/main/services/processes/processStartTime";
import { createAndroidStreamHub } from "../../desktop/src/main/services/android/androidStream";
import { resolveScrcpyServerJarPath } from "../../desktop/src/main/services/android/scrcpyServer";
import { sqlAndroidLaneDeviceRepo } from "../../desktop/src/main/services/android/androidLaneRelease";
import { createWindowsDesktopSeatAdapter } from "../../desktop/src/main/services/windowsDesktop/windowsDesktopSeatProvider";
import { createLinuxDesktopSeatAdapter } from "../../desktop/src/main/services/linuxDesktop/linuxDesktopSeatProvider";
import { feedDemoTrackFromChatEvent } from "../../desktop/src/main/services/demoVideo/demoTrackRegistry";
import type { BuiltInBrowserService } from "../../desktop/src/main/services/builtInBrowser/builtInBrowserService";
import {
  createBuiltInBrowserDesktopBridgeClient,
  probeDesktopBridge,
  type DesktopBridgeProbe,
} from "./services/builtInBrowser/desktopBridgeClient";
import { createAppControlRecorderBridgeClient } from "./services/builtInBrowser/appControlRecorderBridgeClient";
import { createDemoEngineBridgeClient } from "./services/builtInBrowser/demoEngineBridgeClient";
import { createDesktopSettingsBridgeClient } from "./services/builtInBrowser/desktopSettingsBridgeClient";
import type { DesktopAppSettingsPort } from "../../desktop/src/shared/desktopAppSettings";
import { createScenePreviewBridgeClient, type ScenePreviewer } from "./services/builtInBrowser/scenePreviewBridgeClient";
import { createCloudDesktopBridgeClient } from "./services/builtInBrowser/cloudDesktopBridgeClient";
import type { CloudDesktopBridge } from "../../desktop/src/main/services/adeCloud/cloudAgentActions";
import { createDemoEngineSet } from "../../desktop/src/main/services/demoVideo/demoEngines";
import type { BuiltInBrowserDesktopBridgeClient } from "./services/builtInBrowser/desktopBridgeMethods";
import {
  createRemoteBrowserForwarder,
  withRemoteBrowserForwarding,
} from "./services/builtInBrowser/remoteBrowserForwarder";
import {
  withUserBrowserAttachment,
} from "./services/builtInBrowser/userBrowserRouting";
import {
  createUserBrowserAttachService,
  type UserBrowserAttachService,
} from "../../desktop/src/main/services/userBrowser/userBrowserAttachService";
import {
  createWorkToolsStateService,
  type WorkToolsStateService,
} from "./services/workTools/workToolsStateService";
import { createWorkToolShowRequests } from "./services/workTools/workToolShowRequests";
import { devServerRegistry } from "../../desktop/src/main/services/devServers/devServerRegistry";
import { createDevServerWatcher } from "../../desktop/src/main/services/devServers/devServerWatcher";
import { stopChatDevServer } from "../../desktop/src/main/services/devServers/devServerStop";
import { machineSecretTempFiles } from "../../desktop/src/main/services/secrets/secretTempFiles";
import {
  getSessionInputOrigin,
  RECENT_INPUT_ORIGIN_MS,
} from "../../desktop/src/main/services/chat/sessionInputOrigins";
import { probeLocalhostPort } from "../../desktop/src/main/services/probeLocalhostPort";
import {
  DEV_SERVER_EVENT,
  type DevServerEvent,
  type DevServerRecord,
} from "../../desktop/src/shared/types/builtInBrowser";
import { WORK_TOOLS_STATE_CHANGED_EVENT } from "../../desktop/src/shared/types/workTools";
import { isTerminalSessionDone, sessionRestedAt } from "../../desktop/src/shared/types/sessions";
import { getSessionWithChatProjection } from "../../desktop/src/main/services/sessions/chatSessionProjection";
import {
  brainLogPath,
  installedAdeHomes,
  isAdoptableAdeHome,
  resolveMachineAdeDir,
  resolveMachineAdeLayout,
  resolveMachineEndpointNames,
  resolveReachableMachineDesktopBridgeSocketPath,
} from "./services/projects/machineLayout";
import { migrateProjectAdeDirAtOpen } from "./services/projects/adeDirMigrationGuards";
import { repairRenamedProject } from "./services/projects/renamedFolder";
import { repointMovedDataFolders } from "./services/projects/dataFolderRepoint";
import { captureProblem } from "../../desktop/src/shared/sentry/capture";
import { resolveDefaultAdeHome, resolveProjectAdeDir } from "../../desktop/src/shared/adeDirNames";
import { redactSecrets, sha256Hex } from "../../desktop/src/main/services/shared/utils";
import { cloudChatStoppedForRest, createCloudChatUploader } from "./services/cloudChats/cloudChatUploader";
import { cloudDeleteFreezeRefusal } from "./services/power/cloudDeleteFreeze";
import { SAVED_CHAT_STOPPED_STATUS, SAVED_CHAT_WAITING_STATUS, cloudChatRowSettingsOf, cloudLaneColorOf } from "../../desktop/src/shared/cloudSavedChats";
import { noteAccountLanesChanged } from "./services/account/accountLaneIndexPublisher";
import { createCloudLaneNameSync, type CloudLaneNameSync } from "../../desktop/src/main/services/adeCloud/cloudLaneNameSync";
import { createCloudServerProvider } from "../../desktop/src/main/services/adeCloud/cloudServerProvider";
import { cloudAccessKey } from "../../desktop/src/main/services/adeCloud/cloudAccessMemory";
import { normalizeGitRemoteIdentity } from "../../desktop/src/shared/crossMachineHandoff";
import { readGitOriginUrl } from "../../desktop/src/main/services/projects/recentProjectSummary";
import { BRAIN_HEARTBEAT_STALE_MS, readBrainHeartbeat, servesMachineRuntimeEndpoint } from "./services/runtime/brainHeartbeat";
import { readExistingOsBoundKeyMaterialAsync } from "./services/credentials/osBoundKeyMaterial";
import { createBrainLogger } from "./services/runtime/brainLogger";
import { resolveContinueAfterRestart } from "./services/runtime/continueAfterRestartStore";
import { createPushRegistrationStore } from "./services/push/pushRegistrationStore";
import { createPushRelayClient } from "./services/push/pushRelayClient";
import { createAccountRuntimeLifecycle } from "./services/account/accountRuntimeLifecycle";
import type { AccountSettingsStore } from "./services/account/accountSettingsStore";
import { createAppleStreamRelayForService } from "../../desktop/src/main/services/ios/appleStreamRelayForService";
import { setActiveAppleStreamRouter } from "./services/sync/appleStreamListenerRoute";
import { ACCOUNT_SCOPE_ALL, accountDeviceSettingKey } from "../../desktop/src/shared/accountSettingsScope";
import {
  HARNESS_PRESETS_SETTING_KEY,
  HARNESS_PRESETS_SYNC_MAX_CHARS,
  mergeHarnessPresetSnapshot,
} from "../../desktop/src/shared/harnessPresets";
import {
  APPLE_DEVICE_SETTING_KEYS,
  DEFAULT_APPLE_REMOTE_BITRATE_KBPS,
  clampAppleRemoteBitrateKbps,
} from "../../desktop/src/shared/appleDeviceSettings";
import { ADE_ACCENT_COLOR } from "../../desktop/src/shared/themeTokens";
import type { AccountVaultStore } from "./services/account/accountVaultStore";
import { MCP_SECRET_VAULT_KIND } from "../../desktop/src/shared/mcpRegistry";
import { setTrackedCliRegistrySecretReader } from "../../desktop/src/main/services/mcp/trackedCliUserMcp";
import { createMcpRegistryAuthTokenResolver } from "../../desktop/src/main/services/mcp/mcpRegistryService";
import { getSharedPushPublisherService, resolvePushRelayStateFile, type PushPrNotification, type PushPublisherDeps, type PushPublisherService } from "./services/push/pushPublisherService";
import type { createFileService } from "../../desktop/src/main/services/files/fileService";
import type { AppNavigationRequest, AppNavigationResult, PortLease, SyncRoleSnapshot, PrSummary } from "../../desktop/src/shared/types";
import type { PrEventPayload } from "../../desktop/src/shared/types/prs";
import type { AndroidEmulatorServiceApi } from "../../desktop/src/shared/types/androidEmulator";
import { createAutomationService, dispatchLaneAutomation } from "../../desktop/src/main/services/automations/automationService";
import { createAutomationPlannerService } from "../../desktop/src/main/services/automations/automationPlannerService";
import {
  cloudPhoneHolder,
  watchCloudPhoneHolder,
  createAutomationAdeActionLookup,
  getAdeActionDomainServices,
  requestSessionAttentionForRuntime,
} from "../../desktop/src/main/services/adeActions/registry";
import { createSessionToolUseRecord, hostDesktopKind, type SessionToolUseRecord } from "../../desktop/src/main/services/sessions/sessionToolUseRecord";
import { withRestingCopySources } from "./services/bots/botRestingCopySources";
import { createLaneWorktreeLockService, LaneWorktreeLockedError, type LaneWorktreeLockService } from "../../desktop/src/main/services/lanes/laneWorktreeLockService";
import {
  createDefaultBranchAutoPullService,
  detectInProgressGitOperation,
  isDefaultBranchMerge,
} from "../../desktop/src/main/services/lanes/defaultBranchAutoPull";
import { parseWorktreeStatusPorcelainV2 } from "../../desktop/src/main/services/lanes/laneBranchDrift";
import { createHeadlessLinearServices } from "./headlessLinearServices";
import { EncryptedFileCredentialStore } from "./services/credentials/credentialStore";
import { watchCredentialsForRelayRepair } from "./services/credentials/credentialChangeRelayRepair";
import {
  getSignedInAccountAccessToken,
  type AccountAuthService,
} from "./services/account/accountAuthService";
import { AccountMachineDirectoryService } from "./services/account/accountMachineDirectoryService";
import {
  getSharedAccountAuthService,
  getSharedAccountDirectoryBaseUrl,
  registerAccountConfigProjectRoot,
} from "./services/account/sharedAccountAuthService";
import { attachSharedModelRouter, createModelRouterService } from "../../desktop/src/main/services/router/modelRouterService";
import { createModelRegistryStore, createWorkerRegistryFetcher } from "../../desktop/src/main/services/router/modelRegistryStore";
import { createTeardownStack, type RuntimeDisposeReason } from "./services/runtime/startupTeardown";
import {
  installAdeCliShim,
  packagedCliNodeModulePaths,
  resolveAdeCliShimBrain,
  type AdeCliShimBrain,
} from "./services/runtime/adeCliShim";
import { isEmbeddedAdeRuntime } from "../../desktop/src/main/services/shared/processExecution";
import { installedDesktopAppNativeDirs } from "../../desktop/src/main/services/native/nativeHelperPaths";
import { createEventBuffer, type BufferedEvent, type EventBuffer } from "./eventBuffer";
import { isHighVolumeRuntimeEvent } from "./runtimeEventVolume";
import { appControlEventsFromRuntimeBuffer } from "./services/sync/appControlSyncStream";
import { createPrEventFanout } from "./prEventFanout";
import { createCtoCrossMachineBridge } from "./services/account/ctoCrossMachineBridge";
import type { CtoActionCaller } from "./adeRpcServer";
import { readAutomationsEnvOverride } from "../../desktop/src/shared/automationAvailability";
import { shouldIsolateEmbeddedProviderLogins } from "../../desktop/src/shared/providerLoginIsolation";
import { createWebhookRemoteSource } from "../../desktop/src/main/services/automations/webhookAutomationFactory";
import { readMachineIdFile } from "./services/sync/machineIdFile";
import { cloudDiskGrowHost } from "../../desktop/src/main/services/adeCloud/cloudDiskGrowHost";
import { logSlowProjectOpen } from "./services/projects/projectFilesystemKind";
import { createPhaseClock, type PhaseClock } from "../../desktop/src/shared/phaseClock";
import type { ScoutsLink } from "./services/bots/botHostRouter";
import {
  createBotServiceRegistry,
  projectBotServiceSet,
  type BotServiceSet,
  type MutableBotServiceRegistry,
} from "../../desktop/src/main/services/cto/botServices";
import { skillShelfView } from "../../desktop/src/main/services/cto/skillShelf";
import type { BotHostPort } from "../../desktop/src/main/services/chat/botHostPort";
import type { BotId } from "../../desktop/src/shared/types/bots";
import { ctoBotScopeFor } from "../../desktop/src/shared/botRegistry";
import { projectCtoBotId, runProjectSkillMigration, writeProjectCtoRows } from "./services/bots/botMigration";
import { settleCtoHome } from "../../desktop/src/main/services/cto/ctoHomeAcrossAddresses";
import { githubRepoIdentityFromOrigin } from "../../desktop/src/shared/accountProject";
import { readOrCreateLocalDeviceId, thisMachineDisplayName } from "./services/sync/deviceRegistryService";
import {
  noteChatDeletedForMcp,
  noteChatEventForMcp,
  noteCliTurnEndedForMcp,
  notePrChangesForMcp,
  notePrEventForMcp,
  noteChatProofForMcp,
  registerMcpChatSource,
  findTurnFinalReply,
} from "./services/remoteMcp/remoteMcpEventHub";

/** One warm-runtime budget for every project scope this brain opens. */
const chatRuntimeBudget = createChatRuntimeBudget();

declare const __ADE_VERSION__: string | undefined;

const BUNDLED_ADE_VERSION = typeof __ADE_VERSION__ === "string" ? __ADE_VERSION__.trim() : "";

/** Bounds one sign-in pull before a scheduled turn; the turn goes on either way. */
const CLOUD_TURN_SIGN_IN_WAIT_MS = 30_000;

/**
 * `AgentChatServiceArgs.ensureTurnSignIn` on an ADE Cloud computer: when the
 * provider reads as signed out here, pull the account's vault and run one
 * sign-in pass (the Claude pass reconcile hears the pass), at most
 * `CLOUD_TURN_SIGN_IN_WAIT_MS`. Signed in, or a provider ADE can't tell,
 * costs one local check.
 */
function ensureCloudTurnSignIn(vault: AccountVaultStore | null): (provider: string, modelId?: string | null) => Promise<void> {
  let providerReady: import("./services/account/cloudLaunchSignInWait").ProviderReady | null = null;
  return async (provider, modelId) => {
    if (!providerReady) {
      const { createProviderReady } = await import("./services/account/cloudLaunchSignInWait");
      providerReady = createProviderReady(async (options) => (await import("../../desktop/src/main/services/ai/authDetector")).detectAllAuth(undefined, options));
    }
    if ((await providerReady(provider, { model: modelId ?? null })) !== "missing") return;
    const pull = (async () => {
      await vault?.sync();
      const { providerLoginSync } = await import("../../desktop/src/main/services/providerLogins/providerLoginSync");
      await providerLoginSync()?.pass(null);
    })();
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([pull, new Promise<void>((resolve) => { timer = setTimeout(resolve, CLOUD_TURN_SIGN_IN_WAIT_MS); })]);
    clearTimeout(timer);
  };
}

export { createEventBuffer, type BufferedEvent, type EventBuffer };

export async function emitRuntimePrCardsForChanges(args: {
  changes: PrCardChange[];
  dataSource: PrCardDataSource;
  chat: Partial<PrCardChatSink> | null;
  logger: Pick<Logger, "warn">;
  relatedPrs?: PrSummary[];
}): Promise<void> {
  const { chat } = args;
  if (
    !chat
    || typeof chat.listSessions !== "function"
    || typeof chat.emitAdeCard !== "function"
  ) {
    return;
  }
  await Promise.all(args.changes.map(async (change) => {
    try {
      await emitPrCardsForChange({
        change,
        dataSource: args.dataSource,
        chat: chat as PrCardChatSink,
        relatedPrs: args.relatedPrs,
      });
    } catch (error) {
      args.logger.warn("prs.chat_card_emit_failed", {
        prId: change.pr.id,
        laneId: change.pr.laneId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }));
}

export type AdeRuntimePaths = {
  adeDir: string;
  logsDir: string;
  testLogsDir: string;
  transcriptsDir: string;
  worktreesDir: string;
  packsDir: string;
  dbPath: string;
  socketPath: string;
  cacheDir: string;
  artifactsDir: string;
  chatSessionsDir: string;
  chatTranscriptsDir: string;
  orchestratorCacheDir: string;
};

/** How long a project's open waits to learn a repository's other addresses before it makes the project's CTO. */
const CTO_ADDRESS_WAIT_MS = 2 * 60_000;

export type AdeRuntimeSyncOptions = {
  enabled?: boolean;
  hostStartupEnabled?: boolean;
  mayClaimCluster?: boolean;
  hostDiscoveryEnabled?: boolean;
  initializeInBackground?: boolean;
  forceHostRole?: boolean;
  runtimeKind?: SyncRuntimeKind;
  appVersion?: string;
  registryProjectId?: string;
  localDeviceIdPath?: string;
  phonePairingStateDir?: string;
  projectCatalogProvider?: Parameters<typeof createSyncService>[0]["projectCatalogProvider"];
  onRemoteFileWrite?: Parameters<typeof createSyncService>[0]["onRemoteFileWrite"];
  onRemoteUse?: Parameters<typeof createSyncService>[0]["onRemoteUse"];
  rosterProvider?: Parameters<typeof createSyncService>[0]["rosterProvider"];
  activityRosterProvider?: PushPublisherDeps["activityRosterProvider"];
  foreignChatProvider?: Parameters<typeof createSyncService>[0]["foreignChatProvider"];
  personalChatScope?: Parameters<typeof createSyncService>[0]["personalChatScope"];
  remoteCommandExecutor?: Parameters<typeof createSyncService>[0]["remoteCommandExecutor"];
  projectScopes?: Parameters<typeof createSyncService>[0]["projectScopes"];
  getAccountDirectoryHealth?: Parameters<typeof createSyncService>[0]["getAccountDirectoryHealth"];
  requestAccountMachinePublish?: () => void | Promise<void>;
  /**
   * Brain-level websocket listener shared by every project scope's sync host
   * so connected phones survive hosted-project switches. Owned (created and
   * closed) by the brain process, threaded through unchanged.
   */
  sharedSyncListener?: SharedSyncListener | null;
};

export type AdeRuntime = {
  projectRoot: string;
  workspaceRoot: string;
  projectId: string;
  project: { rootPath: string; displayName: string; baseRef: string };
  paths: AdeRuntimePaths;
  /** Whether this runtime serves the RPC endpoint needed by activity reports. */
  sessionActivityReportingEnabled: boolean;
  logger: Logger;
  db: AdeDb;
  keybindingsService?: ReturnType<typeof createKeybindingsService> | null;
  agentToolsService?: ReturnType<typeof createAgentToolsService> | null;
  adeCliService?: ReturnType<typeof createAdeCliService> | null;
  devToolsService?: ReturnType<typeof createDevToolsService> | null;
  onboardingService?: ReturnType<typeof createOnboardingService> | null;
  adeProjectService?: ReturnType<typeof createAdeProjectService> | null;
  laneService: ReturnType<typeof createLaneService>;
  laneWorktreeLockService?: LaneWorktreeLockService | null;
  laneEnvironmentService?: ReturnType<typeof createLaneEnvironmentService> | null;
  laneTemplateService?: ReturnType<typeof createLaneTemplateService> | null;
  portAllocationService?: ReturnType<typeof createPortAllocationService> | null;
  laneProxyService?: ReturnType<typeof createLaneProxyService> | null;
  /** Machine-scoped subscription proxy; constructed only when a proxy action is used. */
  proxyService?: ProxyService | null;
  getProxyService?: () => ProxyService;
  oauthRedirectService?: ReturnType<typeof createOAuthRedirectService> | null;
  runtimeDiagnosticsService?: ReturnType<typeof createRuntimeDiagnosticsService> | null;
  sessionService: ReturnType<typeof createSessionService>;
  operationService: ReturnType<typeof createOperationService>;
  projectConfigService: ReturnType<typeof createProjectConfigService>;
  projectSecretService?: ReturnType<typeof createProjectSecretService> | null;
  /** Machine-scoped, so null on a `--no-sync` brain. */
  accountSettingsStore?: AccountSettingsStore | null;
  /** Machine-scoped, so null on a `--no-sync` brain. */
  accountVaultStore?: AccountVaultStore | null;
  /** Passwords: sealed logins and secrets for the signed-in account (null when signed out or sync is off). */
  passwordService?: PasswordService | null;
  /** Shared by every project scope in the brain; the desktop owns the GUI prompt. */
  keepAwakeService?: BrainKeepAwakeService | null;
  /** Machine-level ADE MCP (MCP over ADE Relay); shared by every scope. */
  remoteMcpService?: import("./services/remoteMcp/remoteMcpService").RemoteMcpService | null;
  conflictService: ReturnType<typeof createConflictService>;
  gitService: ReturnType<typeof createGitOperationsService>;
  diffService: ReturnType<typeof createDiffService>;
  ptyService: ReturnType<typeof createPtyService>;
  /** Wakes a chat on new terminal output. Null where no chat service runs. */
  terminalWatchService?: TerminalWatchService | null;
  /** Wakes a chat when its watched PR changes. Null where no chat service runs. */
  prWatchService?: PrWatchService | null;
  testService: ReturnType<typeof createTestService>;
  aiIntegrationService?: ReturnType<typeof createAiIntegrationService> | null;
  /** Jev decisions (`ai.jevDecide`); absent on runtimes that never ask. */
  jevService?: JevService | null;
  agentChatService?: ReturnType<typeof createAgentChatService> | null;
  chatLaunchService?: ChatLaunchService | null;
  cursorCloudFleetService?: ReturnType<typeof createCursorCloudFleetService> | null;
  cloudAgentsService?: CloudAgentsService | null;
  prService?: ReturnType<typeof createPrService>;
  fileService?: ReturnType<typeof createFileService> | null;
  ctoStateService: ReturnType<typeof createCtoStateService>;
  ctoMemoryService?: ReturnType<typeof createCtoMemoryService> | null;
  /** The CTO's account copy (ctoAccountCopyService.ts); null when this brain has no account vault. */
  ctoAccountCopyService?: CtoAccountCopyService | null;
  linearCredentialService?: ReturnType<typeof createLinearCredentialService> | null;
  linearOAuthService?: ReturnType<typeof createLinearOAuthService> | null;
  linearAgentRuntime?: LinearAgentRuntime | null;
  linearIssueTracker?: ReturnType<typeof createLinearIssueTracker> | null;
  githubService?: ReturnType<typeof createGithubService> | null;
  jiraService?: ReturnType<typeof createJiraService> | null;
  issueTrackerService?: ReturnType<typeof createIssueTrackerService> | null;
  accountAuthService?: AccountAuthService | null;
  automationService?: ReturnType<typeof createAutomationService> | null;
  automationPlannerService?: ReturnType<typeof createAutomationPlannerService> | null;
  computerUseArtifactBrokerService: ComputerUseArtifactBrokerService;
  iosSimulatorService?: IosSimulatorService | null;
  appControlService?: AppControlService | null;
  /**
   * `ade scene preview`: the attached desktop's scene renderer, over the
   * desktop bridge. Null while no desktop has attached to this brain.
   */
  getScenePreviewer?: () => ScenePreviewer | null;
  /** Settings only this computer's desktop app holds. A call with no app open says so. */
  desktopAppSettings?: DesktopAppSettingsPort | null;
  /** The attached desktop's cloud machine making (create, copy, move), or null with no desktop. */
  getCloudDesktop?: () => CloudDesktopBridge | null;
  macDesktopService?: MacDesktopService | null;
  /**
   * The bots scope only: whose screen a chat acts on. A scout's chat, its
   * child chats and their shells answer the scout's id; any other chat
   * answers null and acts on no screen. Absent on a project runtime, where a
   * chat's screen is its lane's.
   */
  seatOwnerOfChat?: ((chatSessionId: string) => string | null) | null;
  /**
   * One Android emulator per lane (`android_emulator` domain, `ade android`).
   * Null on a chat-only runtime and on a host that built no service.
   */
  androidEmulatorService?: AndroidEmulatorServiceApi | null;
  builtInBrowserService?: BuiltInBrowserService | BuiltInBrowserDesktopBridgeClient | null;
  /**
   * `ade browser attach`: chats driving a tab of the user's own browser on
   * this machine. Null on a chat-only runtime, which has no browser surface.
   */
  userBrowserAttachService?: UserBrowserAttachService | null;
  /** Read-only Work tools-pane state for iOS and the hosted web client. */
  workToolsStateService?: WorkToolsStateService | null;
  /** Which tools each session uses now (`sessionToolUseRecord.ts`): the rows' and headers' marks. */
  sessionToolUse?: SessionToolUseRecord | null;
  /**
   * DAEX Scouts hosted by this runtime's chat service: a project runtime's own
   * CTO (a registry of one), or the bots scope's scouts. Null with no scouts.
   */
  botServices?: MutableBotServiceRegistry | null;
  /** A project runtime's CTO as a scout (`ctoBotIdFor`); null elsewhere, or when no id can name it. */
  projectScoutId?: BotId | null;
  /**
   * The local desktop app said hello: re-check that its bridge answers, so
   * recording, demo videos and scene previews use it straight away.
   */
  noteDesktopAppConnected?: () => void;
  syncHostService?: ReturnType<typeof createSyncHostService> | null;
  syncService?: ReturnType<typeof createSyncService> | null;
  pushPublisherService?: PushPublisherService | null;
  /**
   * Sends an `ade notify` push where no push publisher runs in the process
   * (desktop automations). The brain sends through `pushPublisherService`.
   */
  sendCustomNotification?: PushPublisherService["sendCustomNotification"] | null;
  automationIngressService?: ReturnType<typeof createAutomationIngressService> | null;
  linearIngressService?: ReturnType<typeof createLinearIngressService> | null;
  cursorCloudIngressService?: ReturnType<typeof createCursorCloudIngressService> | null;
  usageTrackingService?: UsageTrackingHost | null;
  productAnalyticsService?: ProductAnalyticsService | null;
  usageProductAnalyticsExporter?: UsageProductAnalyticsExporter | null;
  storageInsightsService?: ReturnType<typeof createStorageInsightsService> | null;
  projectHealthService?: ReturnType<typeof createProjectHealthService> | null;
  budgetCapService?: ReturnType<typeof createBudgetCapService> | null;
  sessionDeltaService?: ReturnType<typeof createSessionDeltaService> | null;
  searchService?: SearchService | null;
  externalSessionsService?: ReturnType<typeof createExternalSessionsService> | null;
  autoUpdateService?: ReturnType<typeof createAutoUpdateService> | null;
  appNavigationService?: {
    navigate(args: AppNavigationRequest): Promise<AppNavigationResult>;
  } | null;
  eventBuffer: EventBuffer;
  isPackaged?: boolean;
  /**
   * Stop every service and close the database, in reverse construction order.
   * `reason` reaches the services whose teardown depends on it (a device
   * service hands its devices to the next brain on `"exit"` and stops them on
   * `"unregister"`); without one each keeps its configured default. Await it
   * before the process exits or the project database is opened again: the
   * database closes only after the async disposers settle (each capped).
   */
  dispose: (reason?: RuntimeDisposeReason) => Promise<void>;
};

export function ensureAdePaths(projectRoot: string): AdeRuntimePaths {
  const { paths } = initializeOrRepairAdeProject(projectRoot);
  return {
    adeDir: paths.adeDir,
    logsDir: paths.logsDir,
    testLogsDir: paths.testLogsDir,
    transcriptsDir: paths.transcriptsDir,
    worktreesDir: paths.worktreesDir,
    packsDir: paths.packsDir,
    dbPath: paths.dbPath,
    socketPath: paths.socketPath,
    cacheDir: paths.cacheDir,
    artifactsDir: paths.artifactsDir,
    chatSessionsDir: paths.chatSessionsDir,
    chatTranscriptsDir: paths.chatTranscriptsDir,
    orchestratorCacheDir: paths.orchestratorCacheDir,
  };
}

const currentModulePath =
  typeof __filename === "string" ? __filename : fileURLToPath(import.meta.url);

/** One Android stream hub (the emulators' live pictures) for every project this brain runs. */
const androidStreamHub = createAndroidStreamHub();

/**
 * One emulator lifecycle for every project this brain runs: the machine's
 * owner file (`~/.ade/android/emulator-owners.json`, shared by every brain on
 * the machine, whatever its ADE home), the idle and owner-gone sweep, the
 * pin. Built with the first project's Android service.
 */
let androidEmulatorLifecycle: AndroidEmulatorLifecycle | null = null;
function sharedAndroidEmulatorLifecycle(machineId: () => string | null, logger: Logger): AndroidEmulatorLifecycle {
  if (androidEmulatorLifecycle) return androidEmulatorLifecycle;
  const adeHome = resolveMachineAdeLayout().adeDir;
  const warned = new Set<string>();
  androidEmulatorLifecycle = createAndroidEmulatorLifecycle({
    store: new AndroidEmulatorOwnersStore(machineAndroidEmulatorOwnersPath(), (op, error) => {
      if (warned.has(op)) return;
      warned.add(op);
      logger.warn("android.emulator_owners_file_failed", { op, error: error instanceof Error ? error.message : String(error) });
    }),
    self: {
      brainPid: process.pid,
      brainStartedAtMs: readProcessStartTimeMs(process.pid),
      adeHome,
      adoptable: isAdoptableAdeHome(adeHome),
    },
    machineId,
  });
  return androidEmulatorLifecycle;
}

function automationsEnabledForHeadlessRuntime(): boolean {
  const override = readAutomationsEnvOverride(process.env);
  if (override !== null) return override;
  return true;
}

function resolveCurrentAdeCliEntry(): string | null {
  // A Node SEA (the standalone `ade`, `ade.exe`) has no script beside it: its
  // banner rewrites argv[1] to the bare word "cli.cjs". The executable itself
  // is the CLI, and every chat of a brain it serves needs it as ADE_CLI_PATH
  // for `ade` on PATH and the ADE skills.
  if (isEmbeddedAdeRuntime()) return process.execPath;
  const fromArgv = typeof process.argv[1] === "string" ? process.argv[1].trim() : "";
  const fromEnv = process.env.ADE_CLI_PATH?.trim();
  const fromEnvBin = process.env.ADE_CLI_BIN_DIR?.trim()
    ? path.join(process.env.ADE_CLI_BIN_DIR.trim(), process.platform === "win32" ? "ade.cmd" : "ade")
    : "";
  const candidates = [
    fromArgv ? path.resolve(fromArgv) : "",
    fromEnv ? path.resolve(fromEnv) : "",
    fromEnvBin ? path.resolve(fromEnvBin) : "",
  ];
  for (const candidate of candidates) {
    if (!candidate) continue;
    try {
      if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate;
    } catch {
      // Ignore stale or unreadable candidates.
    }
  }
  return null;
}

function ensureAdeCliShim(entryPath: string, brain: AdeCliShimBrain) {
  return installAdeCliShim({
    entryPath,
    execPath: process.execPath,
    brain,
    shimsRoot: defaultCliShimsRoot(),
    resourcesPath: (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath ?? null,
    nodeModulePaths: packagedCliNodeModulePaths(entryPath),
  });
}

function prependPathDir(env: NodeJS.ProcessEnv, dir: string): void {
  const currentPath = env.PATH ?? env.Path ?? "";
  const delimiter = process.platform === "win32" ? ";" : path.delimiter;
  setPathEnvValue(env, currentPath ? `${dir}${delimiter}${currentPath}` : dir);
}

function pathExistsDirectory(dir: string | null | undefined): boolean {
  if (!dir) return false;
  try {
    return fs.statSync(dir).isDirectory();
  } catch {
    return false;
  }
}

function prependAgentSkillsRoot(existing: string | undefined, root: string | null): string | undefined {
  if (!root || !pathExistsDirectory(root)) return existing;
  return joinAdeAgentSkillRoots([root, ...splitAdeAgentSkillRoots(existing)]);
}

function canonicalDirectoryWithin(root: string | null, boundary: string | null): string | null {
  if (!root || !boundary) return null;
  try {
    const canonicalRoot = fs.realpathSync(root);
    const canonicalBoundary = fs.realpathSync(boundary);
    if (!fs.statSync(canonicalRoot).isDirectory()) return null;
    const relative = path.relative(canonicalBoundary, canonicalRoot);
    if (!relative || relative.startsWith("..") || path.isAbsolute(relative)) return null;
    return canonicalRoot;
  } catch {
    return null;
  }
}

function trustedAgentSkillsRootForCliEntry(
  cliEntry: string | null,
  resourcesPath: string | null,
): string | null {
  const packagedRoot = canonicalDirectoryWithin(
    resourcesPath ? path.join(resourcesPath, "agent-skills") : null,
    resourcesPath,
  );
  if (packagedRoot) return packagedRoot;
  if (!cliEntry) return null;

  let canonicalCliEntry: string;
  try {
    canonicalCliEntry = fs.realpathSync(cliEntry);
    if (!fs.statSync(canonicalCliEntry).isFile()) return null;
  } catch {
    return null;
  }

  let current = path.dirname(canonicalCliEntry);
  for (let depth = 0; depth < 8; depth += 1) {
    if (path.basename(current) === "ade-cli") {
      const parent = path.dirname(current);
      if (path.basename(parent) === "apps") {
        const repoRoot = path.dirname(parent);
        return canonicalDirectoryWithin(
          path.join(repoRoot, "apps", "desktop", "resources", "agent-skills"),
          repoRoot,
        );
      }
      return canonicalDirectoryWithin(path.join(parent, "agent-skills"), parent);
    }
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return standaloneAgentSkillsRoot(canonicalCliEntry);
}

/**
 * The skills of a standalone `ade` (Node SEA), which has no `ade-cli` folder:
 * its runtime archive's copy first (`<ADE_RUNTIME_ROOT>/agent-skills`, the
 * brain's own version), then the copy SSH bootstrap uploads beside
 * `<home>/bin/ade` (`<home>/agent-skills`), then the installed ADE app's.
 * Each is accepted only inside its own folder, as the packaged root is.
 */
function standaloneAgentSkillsRoot(canonicalCliEntry: string): string | null {
  const runtimeRoots = [
    process.env.ADE_RESOLVED_RUNTIME_ROOT?.trim(),
    process.env.ADE_RUNTIME_ROOT?.trim(),
  ].filter((root): root is string => Boolean(root));
  for (const root of runtimeRoots) {
    const found = canonicalDirectoryWithin(path.join(root, "agent-skills"), root);
    if (found) return found;
  }
  const binDir = path.dirname(canonicalCliEntry);
  if (path.basename(binDir).toLowerCase() === "bin") {
    const home = path.dirname(binDir);
    const found = canonicalDirectoryWithin(path.join(home, "agent-skills"), home);
    if (found) return found;
  }
  for (const nativeDir of installedDesktopAppNativeDirs()) {
    const resources = path.dirname(nativeDir);
    const found = canonicalDirectoryWithin(path.join(resources, "agent-skills"), resources);
    if (found) return found;
  }
  return null;
}

export function inferAgentSkillsRootForCliEntry(
  cliEntry: string | null,
  options: { resourcesPath?: string | null; cwd?: string | null } = {},
): { catalogRoot: string | null; bundledRoot: string | null } {
  const resourcesPath = options.resourcesPath
    ?? (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath
    ?? null;
  const bundledRoot = trustedAgentSkillsRootForCliEntry(cliEntry, resourcesPath);
  if (bundledRoot) return { catalogRoot: bundledRoot, bundledRoot };

  const cwd = options.cwd ?? process.cwd();
  const cwdRoot = cwd
    ? path.resolve(cwd, "apps", "desktop", "resources", "agent-skills")
    : null;
  return {
    catalogRoot: pathExistsDirectory(cwdRoot) ? cwdRoot : null,
    bundledRoot: null,
  };
}

let legacyAdeSkillsCleanedForCli = false;

/**
 * `brain.jsonl`, for the Mac Desktop service. One per process: the driver, its
 * displays and its permission probes are machine facts, whichever project
 * runtime spawned the helper. Null when the machine layout cannot be resolved,
 * in which case the service still logs to its project log.
 */
let macDesktopMachineLogger: Logger | null | undefined;

function getMacDesktopMachineLogger(): Logger | null {
  if (macDesktopMachineLogger !== undefined) return macDesktopMachineLogger;
  try {
    macDesktopMachineLogger = createBrainLogger(brainLogPath());
  } catch {
    macDesktopMachineLogger = null;
  }
  return macDesktopMachineLogger;
}

/**
 * Remove legacy ADE-managed user-global copies when they are provably unchanged.
 * Session-scoped discovery now uses ADE_AGENT_SKILLS_DIRS instead.
 */
export function cleanupLegacyBundledAdeSkillsForCli(): void {
  if (legacyAdeSkillsCleanedForCli) return;
  if (process.env.ADE_DISABLE_SKILL_CLEANUP === "1" || process.env.VITEST) return;
  legacyAdeSkillsCleanedForCli = true;
  try {
    const { bundledRoot } = inferAgentSkillsRootForCliEntry(resolveCurrentAdeCliEntry());
    if (bundledRoot) cleanupLegacyAdeSkills({ bundledRoot });
  } catch {
    /* best-effort: legacy cleanup must never break agent launch */
  }
}

let adeCodeHomeLeftoversRemoved = false;

/**
 * Delete what the removed ADE Code terminal client left on disk: its state
 * file under `~/.ade` (once per process) and the per-project heartbeat and
 * clipboard caches. Nothing reads these any more. Fire-and-forget so it never
 * delays a runtime start.
 */
function removeAdeCodeLeftovers(projectRoot: string, logger: Logger): void {
  if (process.env.VITEST) return;
  const targets = [
    path.join(resolveProjectAdeDir(projectRoot), "cache", "ade-code"),
    path.join(resolveProjectAdeDir(projectRoot), "cache", "ade-code-clipboard"),
  ];
  if (!adeCodeHomeLeftoversRemoved) {
    adeCodeHomeLeftoversRemoved = true;
    const homeAde = resolveDefaultAdeHome(null);
    targets.push(path.join(homeAde, "ade-code-state.json"), path.join(homeAde, "ade-code-state.json.lock"));
  }
  for (const target of targets) {
    void fs.promises.rm(target, { recursive: true, force: true }).catch((error: unknown) => {
      logger.warn("runtime.ade_code_leftover_remove_failed", {
        target,
        error: error instanceof Error ? error.message : String(error),
      });
    });
  }
}

export function createHeadlessAdeCliAgentEnv(
  baseEnv: NodeJS.ProcessEnv = process.env,
  options: {
    cliEntry?: string | null;
    resourcesPath?: string | null;
    cwd?: string | null;
    /** The brain the shim defaults to. This process's own, unless a test says otherwise. */
    brain?: AdeCliShimBrain;
  } = {},
): NodeJS.ProcessEnv {
  cleanupLegacyBundledAdeSkillsForCli();
  const next: NodeJS.ProcessEnv = stripHostRuntimeEnv({ ...baseEnv });
  const nextPath = augmentProcessPathWithShellAndKnownCliDirs({
    env: next,
    includeInteractiveShell: true,
    timeoutMs: 1_000,
  });
  if (nextPath) setPathEnvValue(next, nextPath);
  applyShellConfigEnv({
    target: next,
    launchEnv: baseEnv,
    shellEnv: readCachedShellConfigEnv({ env: next }),
    applied: {},
  });
  const cliEntry = options.cliEntry === undefined ? resolveCurrentAdeCliEntry() : options.cliEntry;
  if (cliEntry) {
    const shim = ensureAdeCliShim(cliEntry, options.brain ?? resolveAdeCliShimBrain(process.env));
    if (shim) {
      next.ADE_CLI_PATH = shim.commandPath;
      next.ADE_CLI_BIN_DIR = shim.dir;
      next.ADE_CLI_ENTRY_PATH = cliEntry;
      for (const dir of [...shim.pathDirs].reverse()) prependPathDir(next, dir);
    } else {
      next.ADE_CLI_PATH = cliEntry;
      delete next.ADE_CLI_ENTRY_PATH;
    }
  }
  const inferredSkillRoots = inferAgentSkillsRootForCliEntry(cliEntry, options);
  next[ADE_AGENT_SKILLS_DIRS_ENV] = prependAgentSkillsRoot(
    next[ADE_AGENT_SKILLS_DIRS_ENV],
    inferredSkillRoots.catalogRoot,
  );
  next[ADE_AGENT_SKILLS_DIRS_ENV] = joinAdeAgentSkillRoots(adePromptAgentSkillRoots({
    env: next,
    cwd: options.cwd ?? process.cwd(),
    // Filtered per launch: this variable outlives any one access answer.
    includeWithheld: true,
  }));
  if (inferredSkillRoots.bundledRoot) {
    next[ADE_BUNDLED_AGENT_SKILLS_DIR_ENV] = inferredSkillRoots.bundledRoot;
  } else {
    delete next[ADE_BUNDLED_AGENT_SKILLS_DIR_ENV];
  }
  return next;
}

type ChatSessionEndedListenerHost = {
  registerChatSessionEndedListener?: (listener: (sessionId: string) => void) => void;
};

type ChatOwnedDevice = {
  releaseIfOwnedBy: (sessionId: string) => Promise<unknown>;
};

/**
 * Drops a chat's hold on a device when the chat ends.
 *
 * Headless chat (omitted / headless-stub runtime) has no session-end listener.
 * Calling the desktop method unguarded threw during brain startup and left CLI
 * tests hanging on a runtime that never came up.
 *
 * The `logEvent` parameter is not decoration: both the iOS simulator and the
 * Mac Desktop display bind through here, and a failure logged under the wrong
 * feature's event name is a failure nobody looking at that feature will find.
 */
export function bindDeviceReleaseOnChatEnd(args: {
  agentChatService: ChatSessionEndedListenerHost | null;
  device: ChatOwnedDevice | null;
  logEvent: string;
  logger: Pick<Logger, "debug">;
}): boolean {
  const registerChatSessionEndedListener = args.agentChatService?.registerChatSessionEndedListener;
  if (typeof registerChatSessionEndedListener !== "function" || !args.device) {
    return false;
  }
  const device = args.device;
  registerChatSessionEndedListener.call(args.agentChatService, (sessionId) => {
    void device.releaseIfOwnedBy(sessionId).catch((error) => {
      args.logger.debug(args.logEvent, {
        sessionId,
        error: error instanceof Error ? error.message : String(error),
      });
    });
  });
  return true;
}

/** The iOS simulator's binding. Kept named for the call sites and the test. */
export function bindIosSimulatorReleaseOnChatEnd(args: {
  agentChatService: ChatSessionEndedListenerHost | null;
  iosSimulatorService: ChatOwnedDevice | null;
  logger: Pick<Logger, "debug">;
}): boolean {
  return bindDeviceReleaseOnChatEnd({
    agentChatService: args.agentChatService,
    device: args.iosSimulatorService,
    logEvent: "ios_simulator.release_on_chat_end_failed",
    logger: args.logger,
  });
}

/** The sentence a failed project database open shows, by its recovery code. */
function projectDbOpenFailureMessage(
  code: ReturnType<typeof mapKvDbOpenErrorCode>,
  dbPath: string,
  sqliteClass: string | null = null,
): string {
  switch (code) {
    case "storage_read_failed":
      return storageUnreadableMessage(dbPath, detectCloudStorageProvider(dbPath));
    case "storage_io_failed":
      return `${BRAND.NAME} couldn't read or write this project's data at ${dbPath}: the drive isn't answering. Check that the drive is connected and has free space, then open the project again.`;
    case "db_busy":
      return `Another ${BRAND.NAME} process is still using this project's data. Wait a moment, then open the project again.`;
    default:
      return sqliteClass
        ? `${BRAND.NAME} could not open the project data store (${sqliteClass}).`
        : `${BRAND.NAME} could not open the project data store.`;
  }
}

/** The steps of opening a project's runtime, in order. */
type RuntimeOpenPhase = "root_check" | "base_ref" | "db_open" | "services";

export async function createAdeRuntime(args: {
  projectRoot: string;
  /** Control endpoint this runtime actually bound, for chat ownership stamps. */
  runtimeSocketPath?: string | null;
  workspaceRoot?: string;
  primaryWorktreePath?: string;
  chatRuntime?: "headless-stub" | "agent";
  /**
   * How much of the runtime to build.
   *
   * - "full": everything (the machine brain / project daemon).
   * - "chat": the personal-chat runtime. Drops iOS-sim, app-control, and
   *   the built-in browser bridge, all of which need a desktop host.
   * - "embedded": "chat" minus everything an external embedder must not get.
   *   Automations, their ingress rule dispatch, and auto-update are off, and
   *   sync is forced off no matter what the caller passed — an embedded runtime
   *   is a guest inside somebody else's process and must never take machine
   *   brain authority or restart the machine's ADE.
   *
   * Personal chats work identically under all three: nothing personal chats
   * needs is trimmed by any profile.
   */
  runtimeProfile?: "full" | "chat" | "embedded";
  /** Disable project-oriented push/deep-link events for machine-scoped runtimes. */
  publishPushEvents?: boolean;
  syncRuntime?: AdeRuntimeSyncOptions;
  /** The account settings of a runtime that does not sync (personal chats, scouts): it follows this computer's turned-off providers and the account-wide switches. */
  computerSettings?: () => AccountSettingsStore | null;
  /** The brain's way to another machine, for moving a chat there. */
  crossMachineHandoffTransport?: () => CrossMachineHandoffTransport | null;
  /** The brain's way to let go of what a chat holds on other machines when its turn ends. */
  releaseRemoteWorkDevices?: (event: RemoteWorkTurnRelease) => void;
  /** The brain's way to remove what an archived or deleted chat added on other machines. */
  releaseRemoteWorkOfEndedChat?: (event: RemoteWorkChatEnded) => void;
  /** Machine-scoped power service shared by every project runtime in a brain. */
  keepAwakeService?: BrainKeepAwakeService | null;
  /** An ADE Cloud computer's way to grow its disk when a lane launch's setup fills it (`cloudDiskGrow.ts`). */
  laneSetupDisk?: ChatLaunchServiceDeps["environmentDisk"];
  /**
   * The clock that times this open, when a caller times a larger open around
   * it (the brain's scope registry, which also tells the freeze guard each
   * step). Whoever owns the clock logs the slow open; without one the runtime
   * times and logs its own.
   */
  openClock?: PhaseClock<string>;
  /**
   * DAEX Scouts (`services/bots/`). `link` is the brain's registry, scouts host
   * and shared stores (late-bound; null until the brain built them). A
   * project runtime ("full") hosts its CTO as a scout; `botsScope` marks the
   * brain's bots scope, whose scouts' sets the scope adds and removes itself.
   */
  scouts?: {
    link: () => ScoutsLink | null;
    /**
     * The machine registry's id for this project (`project_…`): a project
     * with no origin names its CTO by `local:<device>:<this id>`, the id the
     * router, the phone and every other reader see (not the database row's).
     */
    registryProjectId?: string | null;
    botsScope?: {
      services: MutableBotServiceRegistry;
      /** A chat event in the bots scope (a scout's turn ended: its account copy saves). */
      noteChatEvent?: (sessionId: string, eventType: string) => void;
      /**
       * Each scout's own screen (`daex screen`). In the bots scope every
       * scout's chat sits on the scope's one lane, so the screen's owner is
       * the scout, never that lane: one display per scout.
       */
      seats?: BotSeatOwners | null;
    } | null;
  } | null;
} | string): Promise<AdeRuntime> {
  const resolvedArgs = typeof args === "string"
    ? { projectRoot: args, workspaceRoot: args }
    : args;
  const projectRoot = path.resolve(resolvedArgs.projectRoot);
  const workspaceRoot = path.resolve(resolvedArgs.workspaceRoot ?? resolvedArgs.projectRoot);
  const primaryWorktreePath = path.resolve(resolvedArgs.primaryWorktreePath ?? resolvedArgs.projectRoot);
  const embeddedRuntime = resolvedArgs.runtimeProfile === "embedded";
  // "embedded" is a strict subset of "chat", so every chat-profile trim applies
  // to it too rather than being re-listed at each site.
  const chatOnlyRuntime = resolvedArgs.runtimeProfile === "chat" || embeddedRuntime;
  const runtimeProfileLabel = embeddedRuntime ? "embedded" : chatOnlyRuntime ? "chat" : "full";
  const publishPushEvents = resolvedArgs.publishPushEvents !== false;
  // How long each step of opening the project took. Every action on a project
  // waits for this open, so a slow one (a folder on a network mount) shows up
  // as many calls timing out together; the log line below names the step.
  const callerClock = typeof args === "string" ? undefined : args.openClock;
  const bootClock: PhaseClock<string> = callerClock ?? createPhaseClock<string>("root_check");
  const enterBootPhase = (phase: RuntimeOpenPhase): void => bootClock.enter(phase);
  enterBootPhase("root_check");
  if (!fs.existsSync(projectRoot) || !fs.statSync(projectRoot).isDirectory()) {
    throw new Error(`Project root does not exist: ${projectRoot}`);
  }
  if (!fs.existsSync(workspaceRoot) || !fs.statSync(workspaceRoot).isDirectory()) {
    throw new Error(`Workspace root does not exist: ${workspaceRoot}`);
  }
  if (!fs.existsSync(primaryWorktreePath) || !fs.statSync(primaryWorktreePath).isDirectory()) {
    throw new Error(`Primary worktree path does not exist: ${primaryWorktreePath}`);
  }

  // Before the first read inside the folder: everything below reads it
  // synchronously, and one macOS holds behind a permission prompt must fail
  // here, off the event loop. Existence checks above only stat it.
  try {
    await assertProjectRootReadable(projectRoot);
  } catch (error) {
    // Devices are told why this project is missing, and the folder is watched
    // until it answers; the retry that opens it then finds it readable.
    if ((error as { timedOut?: unknown }).timedOut === true) {
      reportProjectRootNotAnswering(projectRoot, "project_open");
    }
    throw error;
  }
  enterBootPhase("base_ref");
  // DAEX-WINDOW: `.ade` becomes `.daex` here, before anything below opens a
  // file in it, unless a brain on another home has the project open. An
  // embedded runtime is a guest and never moves the host's folders.
  // The project's log file lives in the folder that may move, so lines are
  // kept until the logger below opens; problems go to an error report now.
  const migrationLines: Array<{ level: "info" | "warn" | "error"; event: string; data: Record<string, unknown> }> = [];
  const migrationLogger = {
    info: (event: string, data: Record<string, unknown>) => migrationLines.push({ level: "info", event, data }),
    warn: (event: string, data: Record<string, unknown>) => migrationLines.push({ level: "warn", event, data }),
    error: (event: string, data: Record<string, unknown>) => {
      migrationLines.push({ level: "error", event, data });
      captureProblem(event, { extra: { projectRoot, ...data }, tags: { component: "daex_dir_migration" } });
    },
  };
  let dataFolderMigration: Awaited<ReturnType<typeof migrateProjectAdeDirAtOpen>> = null;
  if (!embeddedRuntime) {
    try {
      dataFolderMigration = await migrateProjectAdeDirAtOpen({ projectRoot, ownHome: resolveMachineAdeDir(), logger: migrationLogger });
    } catch (error) {
      // A thrown error is a defect in the move itself, not a refused rename.
      migrationLogger.error("daex_dir.migration_threw", { error: error instanceof Error ? error.message : String(error) });
    }
  }
  assertLocalProjectDataAvailable(projectRoot);
  const projectAdeDir = resolveProjectAdeDir(projectRoot);
  const hadAdeDb = fs.existsSync(path.join(projectAdeDir, "ade.db"));
  // On Windows each project's credential store is sealed with its own DPAPI
  // key, decrypted in a PowerShell child on first read. Linear's status checks
  // below read it synchronously, blocking the brain's event loop 440-690 ms
  // for every project runtime it starts. Decrypt it off the loop here, beside
  // the base-ref lookup; the key is cached, so those reads find it ready. Only an
  // existing key is read (never created): a project without one is left as before.
  const [baseRef] = await Promise.all([
    detectDefaultBaseRef(projectRoot),
    process.platform === "win32"
      ? readExistingOsBoundKeyMaterialAsync(path.join(projectAdeDir, "secrets")).catch(() => null)
      : null,
  ]);
  enterBootPhase("db_open");
  const paths = ensureAdePaths(projectRoot);
  const runtimeSocketPath = typeof resolvedArgs.runtimeSocketPath === "string"
    ? resolvedArgs.runtimeSocketPath.trim() || paths.socketPath
    : paths.socketPath;
  const machineRuntimeLayout = resolveMachineAdeLayout();
  // On Windows a machine brain also answers on its endpoint's older pipe names.
  const machineRuntimeEndpointNames = resolveMachineEndpointNames().runtime;
  const servesMachineEndpoint = servesMachineRuntimeEndpoint(runtimeSocketPath, machineRuntimeEndpointNames);
  const sessionActivityReportingEnabled = !embeddedRuntime && Boolean(runtimeSocketPath);
  const logger = createFileLogger(path.join(paths.logsDir, "ade-cli.jsonl"));
  const envAliasConflicts = describeDaexEnvAliasConflicts(takeDaexEnvAliasConflicts());
  if (envAliasConflicts) logger.warn("env.daex_alias_conflict", { detail: envAliasConflicts });
  if (dataFolderMigration && dataFolderMigration.action !== "fresh" && dataFolderMigration.action !== "current") {
    logger.info("runtime.daex_dir_migration", { projectRoot, ...dataFolderMigration });
  }
  for (const entry of migrationLines) logger[entry.level](entry.event, { projectRoot, ...entry.data });
  if (!embeddedRuntime) removeAdeCodeLeftovers(projectRoot, logger);
  // On an ADE Cloud computer the guard follows the computer's own small,
  // growing disk and names it in its refusal (`cloudDiskGuard.ts`).
  const cloudDiskGuard = isAdeCloudComputer()
    ? (await import("./services/power/cloudDiskGuard")).cloudDiskGuardOptions(machineRuntimeLayout.adeDir)
    : null;
  const diskPressureMonitor = createDiskPressureMonitor({
    roots: [projectRoot, machineRuntimeLayout.adeDir],
    ...(cloudDiskGuard ?? {}),
  });
  // An embedded runtime is a guest inside an external process. It must never
  // take machine-brain authority, host a sync listener, or answer for the
  // machine's devices, so sync options are dropped here rather than at each of
  // the twenty read sites below — one place to check the invariant holds.
  const syncRuntimeOptions = embeddedRuntime ? undefined : resolvedArgs.syncRuntime;
  let syncService: ReturnType<typeof createSyncService> | null = null;
  const hasSyncPeers = createRegisteredSyncPeerGate({
    syncEnabled: syncRuntimeOptions?.enabled === true,
    getSyncService: () => syncService,
  });
  let db: AdeDb;
  try {
    // Preflight before the open, so a cloud-evicted database fails with the
    // sentence that names the fix instead of the platform's uninterpretable
    // errno ("Unknown system error -11, read" on macOS).
    const placeholder = detectCloudPlaceholderFile(paths.dbPath);
    if (placeholder) {
      throw codedError(
        storageUnreadableMessage(placeholder.path, placeholder.provider),
        "storage_read_failed",
      );
    }
    db = await openKvDb(paths.dbPath, logger, {
      hasSyncPeers,
      appVersion: shippedVersionOrNull(process.env.ADE_CLI_VERSION?.trim() || BUNDLED_ADE_VERSION),
    });
    // The app and the brain's project scope record it too, so a project used
    // only from the CLI is protected the same way as one opened in the app.
    recordLocalProjectDatabaseIdentity(projectRoot, logger);
    // DAEX-WINDOW: stored paths under a moved data folder (lane worktrees,
    // transcripts, a moved home's paths) now name `.daex`, and each agent's
    // per-folder history follows the lanes (`dataFolderRepoint.ts`). Before
    // any service reads a lane. A failure is logged and retried next open.
    if (!embeddedRuntime) {
      const openDb = db;
      try {
        repointMovedDataFolders({
          db: { all: (sql, params) => openDb.all(sql, params), run: (sql, params) => openDb.runChanged(sql, params) },
          projectRoot,
          logger,
        });
      } catch (error) {
        logger.warn("daex_dir.paths_repoint_failed", { projectRoot, error: error instanceof Error ? error.message : String(error) });
      }
      // The person renamed the project's folder by hand.
      await repairRenamedProject({
        db: { all: (sql, params) => openDb.all(sql, params), run: (sql, params) => openDb.runChanged(sql, params) },
        projectRoot,
        logger,
      }).catch((error: unknown) => {
        logger.warn("project.renamed_folder_repair_failed", { projectRoot, error: error instanceof Error ? error.message : String(error) });
      });
    }
    enterBootPhase("services");
  } catch (error) {
    // The path corroborates a bare errno: SQLite failures often carry no
    // `syscall`, and without a path the classifier refuses to call them
    // storage faults (a socket errno must not read as an unreadable file).
    const code = mapKvDbOpenErrorCode(classifySqliteOpenError(error, { path: paths.dbPath }));
    // A failure no bucket fits keeps its SQLite class (`sqlite_cantopen`,
    // `eacces`), so a report says more than "could not open".
    const sqliteClass = code === "db_open_failed" ? sqliteErrorClass(error) : null;
    const detail = error instanceof Error ? error.message : String(error);
    // A drive that stopped answering and a peer that kept the database locked
    // are this machine's state, not a defect: the person gets the fix, and
    // Sentry gets a Log instead of an issue.
    const environmentFailure = code === "storage_io_failed" || code === "db_busy";
    if (environmentFailure && error instanceof Error) markExpected(error, "environment");
    const failure = {
      code,
      message: projectDbOpenFailureMessage(code, paths.dbPath, sqliteClass),
      detail,
      projectRoot,
      component: "project_db_open" as const,
    };
    // Report the cause before the authored sentence replaces it. The layers
    // below keep raw platform text off the wire on purpose — the code travels
    // in the message's place — so an open failure the classifier has no bucket
    // for reached every surface as `unknown: ADE could not open the project
    // data store.`, with nothing anywhere saying why. `detail` is the
    // platform's own words and the raw error carries the stack: the log file
    // keeps both, `forwardLogToSentry` turns this line into an issue named by
    // the real error, and `ade report-issue` bundles them.
    logger.error("project.db_open_failed", {
      code,
      ...(sqliteClass ? { sqliteClass } : {}),
      detail,
      dbPath: paths.dbPath,
      projectRoot,
      error,
    });
    recordLastFailure({ kind: "project", projectRoot }, failure);
    recordLastFailure({ kind: "machine" }, failure);
    // Rethrowing the raw error discarded the classification computed one line
    // above and handed the renderer a bare libuv message. Carry the code, the
    // offending path and the raw errno instead — the code picks the recovery
    // copy, and `detail` stays for logs and `ade report-issue`.
    const coded = Object.assign(
      codedError(failure.message, code),
      { dbPath: paths.dbPath, projectRoot, detail, ...(sqliteClass ? { sqliteClass } : {}) },
    );
    throw environmentFailure ? markExpected(coded, "environment") : coded;
  }
  clearLastFailure({ kind: "project", projectRoot });

  let runtimeCreated = false;
  let staleSessionReconcileTimer: ReturnType<typeof setTimeout> | null = null;
  // Declared out here so the failure path below can release it: the watcher is
  // installed long before `runtime` exists, and only `runtime.dispose` stops it.
  let stopCredentialWatch: (() => void) | null = null;
  // Every resource acquired from here on registers its release here, at the
  // point of acquisition. A throw during construction drains the stack in the
  // `finally`; a successful boot hands the same stack to `runtime.dispose`.
  // Without this, a failed boot leaked the native database handle and every
  // started service, and the sync-host retry loop leaked one runtime per
  // attempt.
  const teardown = createTeardownStack((error) => {
    logger.warn("runtime.teardown_step_failed", {
      error: error instanceof Error ? error.message : String(error),
    });
  });
  // Pushed first so it pops last: writers must stop before the store closes.
  teardown.push(() => {
    try {
      db.flushNow();
    } catch {
      // Close the handle even when the final flush fails.
    }
    db.close();
  });
  // A running brain reads this folder synchronously from timers. Watching it
  // off the loop is what turns a permission prompt into a notice and a fast
  // failure instead of a frozen brain.
  watchProjectRoot(projectRoot);
  teardown.push(() => unwatchProjectRoot(projectRoot));
  // Reads the `let` at drain time, so it clears whatever timer the reconcile
  // scheduler last armed. Both shutdown paths drain this stack, so the timer
  // cannot be forgotten on one of them.
  teardown.push(() => {
    if (staleSessionReconcileTimer) clearTimeout(staleSessionReconcileTimer);
  });

  // The subscription proxy owns a downloaded binary and a machine-level
  // auth directory. Keep both out of boot and create them only when an
  // action, CLI command, or sync read actually asks for the proxy.
  let proxyService: ProxyService | null = null;
  let productAnalyticsForProxy: ProductAnalyticsService | null = null;
  const getProxyService = (): ProxyService => {
    if (!proxyService) {
      proxyService = createProxyService({
        adeHome: resolveMachineAdeLayout().adeDir,
        // `productAnalyticsForProxy` is assigned further below.
        getAnalytics: () => productAnalyticsForProxy,
      });
      teardown.push(() => proxyService?.dispose() ?? Promise.resolve());
    }
    return proxyService;
  };
  // Routed launches (a model translated through the proxy) start it on
  // demand; see `harnessLaunchPrepare.ts`.
  // Every project runtime points at the same machine-level proxy. Keep only
  // live runtimes registered so launches cannot recreate a disposed service.
  const releaseHarnessProxyStarter = registerHarnessProxyStarter(() => getProxyService().ensureRunning());
  teardown.push(() => releaseHarnessProxyStarter());

  // Guards every acquisition from the database open onward.
  try {
    const project = toProjectInfo(projectRoot, baseRef);
    const { projectId } = upsertProjectRow({
      db,
      repoRoot: projectRoot,
      displayName: project.displayName,
      baseRef
    });
    /** The id ADE MCP lists this project by (the registry's), so its events match a `project` filter and show its name. */
    const mcpProjectId = syncRuntimeOptions?.registryProjectId ?? projectId;

    // Product analytics is machine-scoped and lazy: constructing the service
    // performs no network work, and a missing build token makes it a no-op. The
    // shared instance enforces one bounded daily budget across every project
    // scope in this process.
    const productAnalyticsStateFile = defaultProductAnalyticsStateFile(resolveMachineAdeLayout().adeDir);
    const productAnalyticsService = getSharedProductAnalyticsService(productAnalyticsStateFile, () =>
      createProductAnalyticsService({
        stateFilePath: productAnalyticsStateFile,
        logger,
        appVersion: process.env.ADE_CLI_VERSION?.trim() || BUNDLED_ADE_VERSION || "0.0.0",
        runtimeMode: syncRuntimeOptions?.runtimeKind ?? (chatOnlyRuntime ? "chat_runtime" : "project_runtime"),
        // As `initBrainSentry` decides it (`sentry/brainBuild.ts`).
        releaseChannel: resolveReleaseChannel({
          env: process.env,
          packaged: brainReportsAsRelease(process.env, currentModulePath),
          version: process.env.ADE_CLI_VERSION?.trim() || BUNDLED_ADE_VERSION,
        }),
        machineId: machineTelemetryIdReader(resolveMachineAdeLayout().adeDir),
      }));
    setSentryUserResolver(() => productAnalyticsService.getDistinctId());
    setSentryEventMirror(createExceptionAnalyticsMirror({ analytics: productAnalyticsService, surface: "api" }));
    productAnalyticsForProxy = productAnalyticsService;
    const usageProductAnalyticsExporter = createUsageProductAnalyticsExporter({
      db,
      analytics: productAnalyticsService,
      logger,
    });
    teardown.push(() => usageProductAnalyticsExporter.stop());
    usageProductAnalyticsExporter.start();

    const operationService = createOperationService({ db, projectId });
    const keybindingsService = createKeybindingsService({ db });
    // Screencast frames reach live viewers but are never kept for replay.
    const eventBuffer = createEventBuffer(undefined, { isTransient: isHighVolumeRuntimeEvent });

    function pushEvent(category: BufferedEvent["category"], payload: Record<string, unknown>): void {
      eventBuffer.push({ timestamp: new Date().toISOString(), category, payload });
    }

    let conflictServiceRef: ReturnType<typeof createConflictService> | null = null;
    const searchServiceHolder: { current: SearchService | null } = { current: null };
    /** Frees a deleted or archived lane's browser tabs; set once the browser surface exists. */
    const releaseLaneBrowserTabsHolder: { current: ((laneId: string) => Promise<void>) | null } = { current: null };
    // A chat's turn starting, ending, or the chat ending reaches the browsers
    // that hold its agent tabs, so those tabs close on their own (15 minutes
    // after the chat goes idle, at once when it ends). Bound once the browser
    // surface exists, which is after the chat service.
    const chatBrowserLifecycleHolder: {
      current: ((chatSessionId: string, state: "running" | "idle" | "ended") => void) | null;
    } = { current: null };
    // Built after the chat service; a lane's delete reaches it through here.
    const cloudChatUploaderRef: { current: ReturnType<typeof createCloudChatUploader> | null } = { current: null };
    const ctoAccountCopyRef: { current: CtoAccountCopyService | null } = { current: null };
    const cloudLaneNameSyncRef: { current: CloudLaneNameSync | null } = { current: null };
    // The account lane index (accountLaneIndexPublisher.ts): set once the lane and PR services exist.
    const accountLanesRef: { note: (() => void) | null } = { note: null };
    // Lane automations (lane.created / lane.archived): set once the automation service exists.
    const laneAutomationsRef: { current: Pick<ReturnType<typeof createAutomationService>, "onLaneCreated" | "onLaneArchived"> | null } = { current: null };
    let linearIssueTrackerRef: ReturnType<typeof createLinearIssueTracker> | null = null;
    let githubServiceRef: ReturnType<typeof createGithubService> | null = null;
    let jiraServiceRef: ReturnType<typeof createJiraService> | null = null;
    let laneServiceRef: ReturnType<typeof createLaneService> | null = null;
    let prServiceRef: ReturnType<typeof createPrService> | null = null;
    const publishLinearChatLink = createLinearChatLinkPublisher({
      getIssueTracker: () => linearIssueTrackerRef,
      linkOwnership: () => localLinkOwnership(projectRoot, { logger }),
      resolveEnvelope: async ({ laneId }) => {
        const repo = await githubServiceRef?.getRepoOrThrow().catch(() => null);
        if (!repo) return null;
        const lanes = await laneServiceRef?.list({ includeArchived: false, includeStatus: false }).catch(() => []);
        const lane = lanes?.find((candidate) => candidate.id === laneId) ?? null;
        const branch = lane?.branchRef?.replace(/^refs\/heads\//, "") ?? null;
        const pr = prServiceRef?.getForLane(laneId) ?? null;
        return {
          repoOwner: repo.owner,
          repoName: repo.name,
          branch,
          prNumber: pr?.githubPrNumber ?? null,
        };
      },
      log: (event, fields) => logger.warn(event, fields),
    });
    const laneTeardownDeps: LaneDeleteTeardownDeps = {};

    const laneService = createLaneService({
      db,
      projectRoot,
      primaryWorktreePath,
      // The DAEX Scouts bots scope's root is a state folder, never a repository.
      ...(typeof args !== "string" && args.scouts?.botsScope ? { noRepository: true } : {}),
      projectId,
      defaultBaseRef: baseRef,
      worktreesDir: paths.worktreesDir,
      operationService,
      onHeadChanged: (event) => {
        pushEvent("runtime", { type: "lane_head_changed", ...event });
      },
      onRebaseEvent: (event) => {
        pushEvent("runtime", { type: "lane_rebase_event", event });
        if (event.type === "rebase-run-updated" && event.run.state !== "running") {
          void conflictServiceRef?.scanRebaseNeeds().catch(() => {});
        }
      },
      onDeleteEvent: (event) => pushEvent("runtime", { type: "lane_delete_event", event }),
      onLifecycleEvent: (event) => {
        pushEvent("runtime", { type: "lane_lifecycle_event", event });
        if (event.laneId) searchServiceHolder.current?.notifyLaneActivity(event.laneId);
        // Its chats are gone, so nothing would ever let go of its tabs: free
        // them in every browser, and close none.
        if (event.type === "lane-deleted" && event.laneId) cloudChatUploaderRef.current?.noteLaneDeleted(event.laneId);
        accountLanesRef.note?.();
        dispatchLaneAutomation(laneAutomationsRef.current, event);
        // Lane sharing: an archived lane pauses its shares (guests are closed
        // and refused until it is unarchived); a deleted lane ends them. Shares
        // key on the lane id, so a rename or a branch change only tells the
        // connected guests to read the lane's name again.
        if ((event.type === "lane-renamed" || event.type === "lane-branch-updated") && event.laneId) {
          syncService?.getLaneShareService().noteLaneChanged(event.laneId, true);
        }
        if ((event.type === "lane-archived" || event.type === "lane-reclaimed") && event.laneId) {
          syncService?.getLaneShareService().pauseLane(event.laneId);
        }
        if (event.type === "lane-deleted" && event.laneId) {
          void syncService?.getLaneShareService().endLane(event.laneId).catch((error: unknown) => {
            logger.warn("lane_share.end_lane_failed", {
              laneId: event.laneId,
              error: error instanceof Error ? error.message : String(error),
            });
          });
        }
        // A cloud computer's lane name lives in its metadata too (the dashboard reads it with no wake).
        if (event.type === "lane-renamed" && event.laneId && event.laneName) cloudLaneNameSyncRef.current?.noteRenamed(event.laneId, event.laneName);
        if ((event.type === "lane-archived" || event.type === "lane-deleted") && event.laneId) {
          void releaseLaneBrowserTabsHolder.current?.(event.laneId).catch((error: unknown) => {
            logger.warn("built_in_browser.release_lane_failed", {
              laneId: event.laneId,
              error: error instanceof Error ? error.message : String(error),
            });
          });
        }
      },
      onLinearIssueLinked: ({ lane, issue, linkedAt }) => {
        const tracker = linearIssueTrackerRef;
        if (!tracker) return;
        void githubServiceRef?.getRepoOrThrow()
          .catch(() => null)
          .then((repo) => publishLinearLaneCard({
            issueTracker: tracker,
            lane,
            issue,
            projectRoot,
            linkedAt,
            repoOwner: repo?.owner ?? null,
            repoName: repo?.name ?? null,
            prNumber: prServiceRef?.getForLane(lane.id)?.githubPrNumber ?? null,
            postInitialComment: true,
            log: (event, fields) => logger.warn(event, fields),
          }))
          .catch((error) => {
            logger.warn("linear.lane_card_publish_failed", {
              laneId: lane.id,
              issueId: issue.id,
              issueIdentifier: issue.identifier,
              error: error instanceof Error ? error.message : String(error),
            });
          });
      },
      onLinearIssueSessionLinked: publishLinearChatLink,
      teardownDeps: laneTeardownDeps,
      logger,
    });
    laneServiceRef = laneService;
    await laneService.ensurePrimaryLane();

    // Late-bound because the publisher is constructed after the session/PTY
    // services. Session changes still use it once publishing is attached.
    let pushPublisherForPtySignals: PushPublisherService | null = null;
    let ptyServiceForSessionChanges: ReturnType<typeof createPtyService> | null = null;
    // Late-bound: the chat service that knows which turns are running is
    // constructed further down. Without this the brain — which owns phone sync,
    // remote commands and the PR-merge poller in a normal install — would
    // settle chats mid-turn.
    const lateSettle = createLateBoundSettle();
    const sessionService = createSessionService({
      db,
      logger,
      checkSettle: lateSettle.checkSettle,
      onRemoteSettleWrite: lateSettle.onRemoteSettleWrite,
      listSubagentLinks: lateSettle.listSubagentLinks,
      // Read at call time: the automation service is built later.
      onChatSettled: (chat) => automationServiceRef?.onSessionSettled(chat),
    });
    // Inbound settle-tuple writes get this host's lifecycle revision, so an
    // in-flight settle can see a peer's decision and abandon rather than
    // overwrite it. Registered here because the DB layer must not know what a
    // settle means — and because the brain, not the desktop, is where changesets
    // are actually applied in a normal install.
    db.sync.setRemoteSettleTupleHandler((changes) => {
      sessionService.reconcileRemoteSettleTuple(changes);
    });
    sessionService.onChanged((event) => {
      pushEvent("runtime", { type: "terminal_session_changed", event });
      const session = sessionService.get(event.sessionId);
      // Lane sharing: guests of the lane see a new or removed session at once,
      // other updates at most every few seconds; nothing runs with no guest.
      syncService?.getLaneShareService().noteLaneChanged(session?.laneId ?? null, event.reason !== "meta-updated");
      const runtimeState = session
        ? ptyServiceForSessionChanges?.getRuntimeState(event.sessionId, session.status)
        ?? session.runtimeState
        : null;
      if (
        session
        && (session.status !== "running" || runtimeState === "idle")
        && (
          session.settleOverride === "settled"
          || (session.settleOverride !== "active" && Boolean(session.settledAt))
        )
      ) {
        pushPublisherForPtySignals?.handleSessionSettled(projectId, event.sessionId);
      }
    });
    // Which tools each session uses now (`sessionToolUseRecord.ts`): the marks
    // on its row (pushed as a session change) and on its chat header (pushed
    // as the chat's meta update, once the chat service exists).
    const notifyChatToolUse: { current: ((sessionId: string) => void) | null } = { current: null };
    const sessionToolUse = createSessionToolUseRecord({
      logger,
      onChanged: (sessionIds) => {
        for (const sessionId of sessionIds) {
          // A hold names a chat of any project on this brain (the cloud iPhone is the machine's).
          if (!sessionService.get(sessionId)) continue;
          sessionService.notifyChanged(sessionId);
          notifyChatToolUse.current?.(sessionId);
        }
      },
    });
    sessionToolUse.setHoldSource("cloud-iphone", () => {
      const holder = cloudPhoneHolder();
      return holder ? [{ sessionId: holder.chatSessionId, tool: "cloud-iphone" as const, since: holder.since }] : [];
    });
    // A phone call from any project's chat may move the holder off one of this project's rows.
    teardown.push(watchCloudPhoneHolder(() => sessionToolUse.refreshHolds()));
    const processRegistry = createProcessRegistryService({
      db,
      logger,
      role: chatOnlyRuntime ? "chat-runtime" : "ade-serve-daemon",
      projectRoot,
    });
    teardown.push(() => {
      // Popped after every service that drives a session. The chat service
      // already ended its chats at rest as `completed`; the rows this brain
      // still holds `running` (a turn in flight, a CLI, a shell) become
      // `detached` before it leaves the registry, so the next start resumes them.
      try {
        sessionService.endRunningSessionsOwnedBy([{ pid: processRegistry.pid, startedAt: processRegistry.startedAt }]);
      } catch (error) {
        logger.warn("sessions.detach_own_on_stop_failed", { error: error instanceof Error ? error.message : String(error) });
      }
      processRegistry.stop();
    });
    processRegistry.start();
    const reconcileStaleRunningSessions = (reason: "startup" | "fresh-activity-grace-expired") => {
      // Rows an earlier clean stop left `running` on this computer.
      const stranded = sessionService.closeStrandedLocalSessions(processRegistry);
      if (stranded.detached + stranded.completed > 0) {
        logger.warn("sessions.closed_stranded_running", { ...stranded, reason });
      }
      const reconciledSessions = sessionService.reconcileStaleRunningSessions({
        status: "detached",
        // A crashed brain's rows close now, not after the 2-minute grace, so
        // the restart sweep (3 s after start) continues its chats.
        ...processRegistry.staleSessionOwnerScope(),
      });
      if (reconciledSessions > 0) {
        logger.warn("sessions.reconciled_stale_running", {
          count: reconciledSessions,
          runtimeProfile: runtimeProfileLabel,
          reason,
        });
      }
    };
    reconcileStaleRunningSessions("startup");
    staleSessionReconcileTimer = setTimeout(
      () => {
        // The project's database can vanish while the brain runs (its .ade
        // folder deleted); a throw here would be an uncaught timer error.
        try {
          reconcileStaleRunningSessions("fresh-activity-grace-expired");
        } catch (error) {
          logger.warn("sessions.reconcile_stale_failed", { error: error instanceof Error ? error.message : String(error) });
        }
      },
      STALE_RUNNING_SESSION_RESCAN_DELAY_MS,
    );
    staleSessionReconcileTimer.unref?.();
    const sessionDeltaService = createSessionDeltaService({
      db,
      projectId,
      laneService,
      sessionService,
    });

    const projectConfigService = createProjectConfigService({
      projectRoot,
      adeDir: paths.adeDir,
      projectId,
      db,
      logger,
      // A key a config write offers goes to the key store, never the file.
      storeOfferedApiKey: saveOfferedApiKey,
    });
    registerAccountConfigProjectRoot(projectRoot);
    const accountAuthService = getSharedAccountAuthService({
      projectRoots: () => [projectRoot],
      logger,
    });
    const accountStoreAdeDir = resolveMachineAdeLayout().adeDir;
    // A sync pull can turn Fast off; the chat service is built later, so the
    // account callback reaches it through this ref instead of a TDZ-prone
    // forward reference.
    let applyFastModePolicyRef: (() => void) | null = null;
    /** Re-reads automation rules after another computer changed them; set once automations exist. */
    let onAccountAutomationRulesChangedRef: (() => void) | null = null;
    /** Account rows changed (another computer wrote): claim, confirm and re-read rules. */
    let onAccountAutomationRuleRowsChangedRef: (() => void) | null = null;
    /** Sends ADE Cloud the rules homed there (C9) after each sync; set once automations exist. */
    let cloudAutomationRegistrarRef: AutomationCloudRegistrar | null = null;
    const syncDeviceIdPath = path.join(
      syncRuntimeOptions?.phonePairingStateDir ?? resolveMachineAdeLayout().secretsDir,
      "sync-device-id",
    );
    // Read for every Attention build: served from memory, re-checked off
    // the event loop.
    const readSyncDeviceId = (): string | null => readMachineIdFile(syncDeviceIdPath);
    const pushRelayFilePath = resolvePushRelayStateFile(resolveMachineAdeLayout().secretsDir);
    let projectSecretServiceForAccount: ReturnType<typeof createProjectSecretService> | null = null;
    let linearCredentialServiceForAccount: ReturnType<typeof createLinearCredentialService> | null = null;
    let jiraCredentialServiceForAccount: ReturnType<typeof createJiraCredentialService> | null = null;
    let githubServiceForAccount: { hydratePatFromVault(): Promise<void>; purgeAccountPat(): void } | null = null;
    const getAccountAccessToken = (
      options?: Parameters<typeof getSignedInAccountAccessToken>[1],
    ) => getSignedInAccountAccessToken(accountAuthService, options);
    // A dev brain runs with sync off, so it has no account stores and cannot
    // test anything saved to the account (MCP servers, the vault).
    // ADE_DEV_ACCOUNT_STORES=1 opens the two stores alone, in a folder of
    // their own: they sync with the account through the relay but never write
    // the installed brain's files, and no migration or credential pull runs.
    const devAccountStoresDir = syncRuntimeOptions?.enabled !== true && process.env.ADE_DEV_ACCOUNT_STORES === "1"
      ? path.join(accountStoreAdeDir, "dev-account-stores", String(process.pid))
      : null;
    if (devAccountStoresDir) {
      logger.warn("account.dev_account_stores_open", { dir: devAccountStoresDir });
      // The folder holds a copy of the vault: it goes when the brain stops.
      teardown.push(() => fs.rmSync(devAccountStoresDir, { recursive: true, force: true }));
    }
    const accountRuntimeLifecycle = createAccountRuntimeLifecycle({
      enabled: syncRuntimeOptions?.enabled === true,
      storesOnly: devAccountStoresDir != null,
      accountStoreAdeDir: devAccountStoresDir ?? accountStoreAdeDir,
      pushRelayFilePath,
      syncDeviceIdPath,
      receiptDir: accountStoreAdeDir,
      logger,
      accountAuthService,
      getAccountAccessToken,
      onAccountSettingsChanged: () => {
        pushEvent("runtime", { type: "account_settings_changed" });
        applyFastModePolicyRef?.();
        onAccountAutomationRuleRowsChangedRef?.();
        // DAEX Scouts: the registry re-reads (it fires only when a `bots.*` row moved).
        try {
          if (typeof args !== "string") args.scouts?.link()?.registry.noteSettingsMayHaveChanged();
        } catch {
          // Never let a listener break the settings path.
        }
      },
      getContexts: () => [{
        project: { rootPath: projectRoot },
        linearCredentialService: linearCredentialServiceForAccount,
        jiraCredentialService: jiraCredentialServiceForAccount,
        githubService: githubServiceForAccount,
        projectSecretService: projectSecretServiceForAccount,
      }],
      teardown,
    });
    const {
      accountSettingsStore,
      accountVaultStore,
      passwordService,
    } = accountRuntimeLifecycle;
    const computerSettings = accountSettingsStore || embeddedRuntime ? null : resolvedArgs.computerSettings?.() ?? null;
    if (computerSettings) {
      projectConfigService.setAccountSettingsStore({
        backend: () => computerSettings,
        accountUserId: () => accountAuthService.getStatus().userId ?? null,
        readOriginUrl: () => null,
        computer: () => isAdeCloudComputer() ? DAEX_CLOUD_WHERE_KEY : readSyncDeviceId(),
        noProject: true,
        statePath: path.join(paths.adeDir, "account-settings-move.state.json"),
      });
    }
    if (accountSettingsStore) {
      // Features this machine's actions find go on the account under its own key.
      teardown.push(addFeatureFoundSink(createFeatureFoundRecorder({
        store: accountSettingsStore,
        getDeviceId: accountRuntimeLifecycle.getAccountDeviceId,
        getAccountUserId: accountRuntimeLifecycle.getAccountUserId,
        onFound: () => pushEvent("runtime", { type: "account_settings_changed" }),
        logger,
      })));
    }
    // The registry's secret values for the tracked agent CLIs this brain
    // starts (`trackedCliUserMcp.ts`): one account vault per brain process.
    if (accountVaultStore) {
      setTrackedCliRegistrySecretReader((vaultKey) => accountVaultStore.get("all", MCP_SECRET_VAULT_KIND, vaultKey) ?? null);
    }
    const keepAwakeService = resolvedArgs.keepAwakeService ?? null;
    initApiKeyStore(projectRoot, {
      credentialStore: new EncryptedFileCredentialStore(),
      getAccountVault: accountRuntimeLifecycle.getAccountVault,
      getAccountUserId: () => accountAuthService.getStatus().userId,
      logger,
      analytics: productAnalyticsService,
    });
    // Provider keys in plain text in `.ade/local.yaml` move to this store
    // (localYamlApiKeys.ts). Only the runtime does it: its store is the one
    // chats read and Settings writes, while the desktop's own store (Electron
    // safeStorage) is one this runtime cannot read. The project's file first,
    // now; then the copies in its lane worktrees, once the lane list is read.
    moveLocalYamlApiKeys({
      localPath: path.join(paths.adeDir, "local.yaml"),
      adopt: adoptPlaintextApiKey,
      isKnownProvider: isKnownApiKeyProvider,
      logger,
    });
    void laneService
      .list({ includeArchived: true, includeStatus: false })
      .then((lanes) => moveLocalYamlApiKeysForProject({
        projectRoot,
        worktreePaths: lanes.map((lane) => lane.worktreePath).filter((worktreePath) => worktreePath && worktreePath !== projectRoot),
        adopt: adoptPlaintextApiKey,
        isKnownProvider: isKnownApiKeyProvider,
        logger,
      }))
      .catch((error: unknown) => {
        logger.warn("projectConfig.api_keys_move_failed", {
          scope: "lane_worktrees",
          error: error instanceof Error ? error.name : "unknown",
        });
      });
    // The project's view of Passwords & Secrets. Secrets saved by the old
    // per-project store move in on their own (again on each account sync, a
    // no-op once nothing old is left).
    const projectSecretService = createProjectSecretService(projectRoot, {
      getPasswordService: () => passwordService ?? null,
      getAccountVault: accountRuntimeLifecycle.getAccountVault,
      logger,
    });
    projectSecretServiceForAccount = projectSecretService;
    void projectSecretService.migrateLegacy();
    const onboardingService = createOnboardingService({
      db,
      logger,
      projectRoot,
      projectId,
      freshProject: !hadAdeDb,
      projectConfigService,
    });

    const laneEnvironmentService = createLaneEnvironmentService({
      projectRoot,
      adeDir: paths.adeDir,
      logger,
      broadcastEvent: (event) => pushEvent("runtime", { type: "lane_env_event", event }),
    });

    // New-lane defaults and templates follow the account, per repository
    // (`repo:<origin>`). A brain without the account store keeps them in a
    // file in this project's `.ade` folder instead.
    const newLaneSettings = createProjectNewLaneSettings({
      projectRoot,
      adeDir: paths.adeDir,
      accountStore: accountSettingsStore,
      projectConfigService,
      logger,
      // Every DAEX Cloud lane has its own computer: together they are one.
      computer: () => isAdeCloudComputer() ? DAEX_CLOUD_WHERE_KEY : readSyncDeviceId(),
    });
    const laneTemplateService = createLaneTemplateService({
      projectConfigService,
      logger,
      newLaneSettings,
    });

    // The spend cap (budgetCapService.ts), made further down; the chat
    // service's send check and the account sync below reach it late-bound.
    let spendCapServiceRef: ReturnType<typeof createBudgetCapService> | null = null;

    // Automation rules follow the account too: rows per rule under the
    // repository, each run only by its home computer. Rules already in
    // `.ade/local.yaml` move once the store has synced (so another computer's
    // copy of the same rule is known) and again after a sign-in. After every
    // sync, rules re-homed here are claimed for this checkout and writes
    // another computer could have raced are confirmed.
    if (accountSettingsStore) {
      const accountStoreForRules = accountSettingsStore;
      let ruleSyncTimer: ReturnType<typeof setTimeout> | null = null;
      // A pending timer runs a real sync if any caller asked for one.
      let ruleSyncTimerWantsSync = false;
      let ruleSyncRunning = false;
      let ruleSyncAgain = false;
      // `sync: false` after the store's own sync applied remote rows: its
      // health already says whether everything went up, with no second request.
      const syncAutomationRules = async (options: { sync: boolean } = { sync: true }): Promise<void> => {
        if (ruleSyncRunning) {
          ruleSyncAgain = true;
          return;
        }
        ruleSyncRunning = true;
        let first = true;
        try {
          do {
            ruleSyncAgain = false;
            const confirmed = await ruleStore.syncedEverything({ sync: options.sync || !first });
            first = false;
            if (confirmed) {
              // The account answered, so another computer's rows are known:
              // move this project's settings that follow the account
              // (write-if-absent), and the old per-computer new-lane choices.
              projectConfigService.moveSettingsToAccount();
              newLaneSettings.adoptLegacySettings();
              // The old spend cap in `.ade/local.yaml` moves to the account once.
              spendCapServiceRef?.moveLocalCapToAccount();
            }
            const moved = projectConfigService.migrateAutomationRulesToAccount();
            const settled = projectConfigService.reconcileAutomationRules({ confirmed: confirmed && moved.moved === 0 });
            if (moved.moved > 0 || settled.claimed > 0 || settled.readded.length > 0) ruleSyncAgain = true;
            onAccountAutomationRulesChangedRef?.();
            // Off this loop: a slow directory never holds the rules' own sync.
            void cloudAutomationRegistrarRef?.reconcile();
          } while (ruleSyncAgain);
        } catch (error) {
          logger.warn("automations.account_rules_sync_failed", {
            error: error instanceof Error ? error.message : String(error),
          });
        } finally {
          ruleSyncRunning = false;
        }
      };
      const scheduleAutomationRuleSync = (delayMs = 1_500, options: { sync: boolean } = { sync: true }) => {
        ruleSyncTimerWantsSync ||= options.sync;
        if (ruleSyncTimer) return;
        ruleSyncTimer = setTimeout(() => {
          ruleSyncTimer = null;
          const sync = ruleSyncTimerWantsSync;
          ruleSyncTimerWantsSync = false;
          void syncAutomationRules({ sync });
        }, delayMs);
        ruleSyncTimer.unref?.();
      };
      teardown.push(() => {
        if (ruleSyncTimer) clearTimeout(ruleSyncTimer);
        ruleSyncTimer = null;
      });
      const readProjectOrigin = createCachedProjectOriginReader(projectRoot);
      // Small project settings follow the account under the repository
      // (`projectConfigAccountLayer.ts`); `.ade/local.yaml` keeps a mirror.
      projectConfigService.setAccountSettingsStore({
        backend: () => accountStoreForRules,
        accountUserId: () => accountAuthService.getStatus().userId ?? null,
        readOriginUrl: readProjectOrigin,
        computer: () => isAdeCloudComputer() ? DAEX_CLOUD_WHERE_KEY : readSyncDeviceId(),
        statePath: path.join(paths.adeDir, "account-settings-move.state.json"),
      });
      const ruleStore = createAutomationRuleAccountStore({
        backend: accountStoreForRules,
        readOriginUrl: readProjectOrigin,
        thisComputer: () => {
          let name: string | null = null;
          try {
            name = syncService?.getDeviceRegistryService().ensureLocalDevice().name ?? null;
          } catch {
            name = null;
          }
          return { deviceId: readSyncDeviceId(), name: name ?? os.hostname().replace(/\.local$/i, "") };
        },
        projectRoot,
        accountUserId: () => accountAuthService.getStatus().userId ?? null,
        statePath: path.join(paths.adeDir, "automation-rules.state.json"),
        // A write another computer may race is confirmed after the next sync.
        onWrite: () => scheduleAutomationRuleSync(),
        logger,
      });
      projectConfigService.setAutomationRuleStore(ruleStore);
      onAccountAutomationRuleRowsChangedRef = () => scheduleAutomationRuleSync(250, { sync: false });
      void syncAutomationRules();
      teardown.push(accountAuthService.onSignedIn(() => void syncAutomationRules()));
    }
    laneService.setNewLaneSettingsStore(newLaneSettings, {
      validateTemplateId: (templateId) => {
        if (!laneTemplateService.getTemplate(templateId)) throw new Error(`Unknown lane template: ${templateId}`);
      },
    });

    // Archiving a lane brings down the Docker services its env init started —
    // the same teardown delete and archive-and-reclaim run. Late-bound because
    // the lane service is constructed before the project config service.
    laneService.setOnLaneArchivedEnvTeardown((laneId) =>
      teardownArchivedLaneEnvironment(
        { laneService, projectConfigService, laneEnvironmentService, logger },
        laneId,
      ),
    );

    const portAllocationService = createPortAllocationService({
      logger,
      broadcastEvent: (event) => pushEvent("runtime", { type: "lane_port_event", event }),
      persistLeases: (leases) => db.setJson("port_leases", leases),
      loadLeases: () => db.getJson<PortLease[]>("port_leases") ?? [],
    });
    portAllocationService.restore();
    teardown.push(() => portAllocationService.dispose());

    const recoverPortAllocations = async () => {
      const lanes = await laneService.list({ includeArchived: false, includeStatus: false });
      const validIds = new Set(lanes.map((lane) => lane.id));
      portAllocationService.recoverOrphans(validIds);
      for (const lane of lanes) {
        const lease = portAllocationService.getLease(lane.id);
        if (lease?.status === "active") continue;
        try {
          portAllocationService.acquire(lane.id);
        } catch (error) {
          logger.warn("port_allocation.headless_startup_acquire_failed", {
            laneId: lane.id,
            error: error instanceof Error ? error.message : String(error),
          });
        }
      }
      portAllocationService.detectConflicts();
    };
    await recoverPortAllocations().catch((error) => {
      logger.warn("port_allocation.headless_startup_recovery_failed", {
        error: error instanceof Error ? error.message : String(error),
      });
    });

    const laneProxyService = createLaneProxyService({
      logger,
      broadcastEvent: (event) => pushEvent("runtime", { type: "lane_proxy_event", event }),
    });

    teardown.push(() => {
      void laneProxyService.dispose().catch(() => {});
    });
    const oauthRedirectService = createOAuthRedirectService({
      logger,
      broadcastEvent: (event) => pushEvent("runtime", { type: "lane_oauth_event", event }),
      getRoutes: () => laneProxyService.listRoutes(),
      getProxyPort: () => laneProxyService.getConfig().proxyPort,
      getHostnameSuffix: () => laneProxyService.getConfig().hostnameSuffix,
      forwardToPort: (req, res, port) => laneProxyService.forwardToPort(req, res, port),
    });
    laneProxyService.registerInterceptor((req, res) => oauthRedirectService.handleRequest(req, res));
    teardown.push(() => oauthRedirectService.dispose());

    const runtimeDiagnosticsService = createRuntimeDiagnosticsService({
      logger,
      broadcastEvent: (event) => pushEvent("runtime", { type: "lane_diagnostics_event", event }),
      getPortLease: (laneId) => portAllocationService.getLease(laneId),
      getPortConflicts: () => portAllocationService.listConflicts(),
      detectPortConflicts: () => portAllocationService.detectConflicts(),
      getProxyStatus: () => laneProxyService.getStatus(),
      getProxyRoute: (laneId) => laneProxyService.getRoute(laneId),
    });
    teardown.push(() => runtimeDiagnosticsService.dispose());

    const aiIntegrationService = createAiIntegrationService({
      db,
      logger,
      projectConfigService,
      projectRoot,
      enableDynamicModelMetadata: false,
      // A long-lived agent runtime (the machine brain) keeps the model
      // directory current; one-shot CLI commands and embedded guests stay
      // offline and use the bundled/disk copy.
      modelManifest: {
        adeVersion: process.env.ADE_CLI_VERSION?.trim() || BUNDLED_ADE_VERSION || null,
        fetchRemote: resolvedArgs.chatRuntime === "agent" && !embeddedRuntime,
      },
    });

    const jevService = createJevService({
      logger,
      isEnabled: (feature) => jevEnabled(projectConfigService.get().effective.ai?.chat, feature),
      // Spending the user's own Zen balance is theirs to switch on: read the
      // machine-local file only, never a repo's shared `.ade/ade.yaml`.
      useZenCredit: () => projectConfigService.get().local.ai?.chat?.jevZenCreditEnabled === true,
      bonus: {
        baseUrl: () => getSharedAccountDirectoryBaseUrl({ projectRoots: () => [projectRoot] }),
        accountToken: () => getAccountAccessToken(),
        signedIn: () => accountAuthService.getStatus().signedIn,
      },
      appVersion: process.env.ADE_CLI_VERSION?.trim() || BUNDLED_ADE_VERSION || null,
      tallyStore: jevTallyFileStore(
        path.join(resolveMachineAdeLayout().adeDir, "jev", `tallies-${sha256Hex(projectId).slice(0, 16)}.json`),
      ),
    });
    teardown.push(() => jevService.dispose());

    const conflictService = createConflictService({
      db,
      logger,
      projectId,
      projectRoot,
      laneService,
      projectConfigService,
      operationService,
      conflictPacksDir: path.join(paths.packsDir, "conflicts"),
      onEvent: (event) => pushEvent("runtime", { type: "conflict_event", event })
    });
    conflictServiceRef = conflictService;

    const gitService = createGitOperationsService({
      laneService,
      operationService,
      logger,
      // An ADE Cloud computer commits even when its global git identity could not be written.
      ...(isAdeCloudComputer() ? { commitIdentityFallback: () => fallbackCommitIdentity(machineRuntimeLayout.adeDir) } : {})
    });

    const diffService = createDiffService({ laneService });

    const ptyBackend = process.env.ADE_DISABLE_SUPERVISED_PTY_HOST === "1"
      ? null
      : createSupervisedPtyLoader({ logger });
    // The sync runtime is created after ptyService (it takes ptyService as a
    // dependency), so live PTY forwarding binds late through this ref — same
    // pattern as desktop main. Without this bridge, paired phones only ever
    // receive terminal snapshots, never live terminal_data push.
    let syncServiceForPtyEvents: ReturnType<typeof createSyncService> | null = null;
    const syncStatusEventPublisher = createSyncStatusEventPublisher<SyncRoleSnapshot>({
      emit: (snapshot) => pushEvent("runtime", { type: "sync-status", snapshot }),
    });
    teardown.push(() => syncStatusEventPublisher.dispose());
    // The late-bound push publisher feeds tracked CLI runtime states into the
    // phone's Live Activity.
    // A chat that ends or is deleted lets go of the user's browser (chats and
    // agent terminals alike); this also cancels an attach still waiting on the
    // browser's prompt, and detaching a chat that never attached is a no-op.
    // The attach service is built further down; hence the holder.
    let userBrowserAttachServiceForRelease: UserBrowserAttachService | null = null;
    const releaseChatBrowser = (chatSessionId: string): void => {
      chatBrowserLifecycleHolder.current?.(chatSessionId, "ended");
      const attachService = userBrowserAttachServiceForRelease;
      if (!attachService) return;
      void Promise.resolve()
        .then(() => attachService.detach({ chatSessionId }))
        .catch((error: unknown) => {
          logger.warn("user_browser.detach_on_chat_end_failed", {
            chatSessionId,
            error: error instanceof Error ? error.message : String(error),
          });
        });
    };

    const ptyService = createPtyService({
      projectRoot,
      getLaneRuntimeEnv: createLaneRuntimeEnvResolver({ laneService, portAllocationService, laneProxyService }),
      getSessionLinearEnv: createSessionLinearEnvResolver({
        laneService,
        contextDir: resolveAdeLayout(projectRoot).contextDir,
        writeContextFile: writeSessionLinearIssueContextFile,
        logger,
      }),
      runtimeSocketPath,
      sessionActivityReportingEnabled,
      transcriptsDir: paths.transcriptsDir,
      laneService,
      sessionService,
      processRegistry,
      aiIntegrationService,
      projectConfigService,
      jevService,
      logger,
      broadcastData: (event) => {
        pushEvent("pty", { type: "pty_data", event });
        searchServiceHolder.current?.notifyTerminalData(event.sessionId);
        const { projectRoot: _projectRoot, ...syncEvent } = event;
        syncServiceForPtyEvents?.handlePtyData(syncEvent);
      },
      broadcastExit: (event) => {
        pushEvent("pty", { type: "pty_exit", event });
        const { projectRoot: _projectRoot, ...syncEvent } = event;
        syncServiceForPtyEvents?.handlePtyExit(syncEvent);
      },
      onSessionRuntimeSignal: (signal) => {
        pushPublisherForPtySignals?.handleCliRuntimeSignal(projectId, {
          laneId: signal.laneId,
          sessionId: signal.sessionId,
          runtimeState: signal.runtimeState,
          ...(signal.exactTurnState ? { exactTurnState: true } : {}),
          ...(signal.backgroundAgentIds ? { backgroundAgentIds: signal.backgroundAgentIds } : {}),
        });
      },
      onSessionAttentionRequested: (request) => runtimeForCtoActions
        ? requestSessionAttentionForRuntime(runtimeForCtoActions, request)
        : sessionService.requestAttention(request.sessionId, request.message, request.source),
      onSessionAttentionResolved: ({ sessionId }) => {
        pushPublisherForPtySignals?.handleSessionAttentionResolved(projectId, sessionId);
      },
      diskPressureMonitor,
      // An ADE Cloud computer that the server deletes now opens no new terminal (`cloudDeleteFreeze.ts`).
      ...(isAdeCloudComputer() ? { launchRefusal: () => cloudDeleteFreezeRefusal() } : {}),
      // The spend cap warns a CLI (it can't be stopped mid-turn); late-bound, made below.
      launchSpendNotice: async ({ provider }) => {
        const decision = await spendCapServiceRef?.checkSpendCap({ surface: "cli", provider });
        return decision && decision.action !== "allow" && decision.message
          ? `${decision.message} CLI sessions are warned, not stopped.`
          : null;
      },
      onSessionEnded: (event) => {
        void sessionDeltaService.computeSessionDelta(event.sessionId).catch((error) => {
          logger.warn("runtime.session_delta_compute_failed", {
            laneId: event.laneId,
            sessionId: event.sessionId,
            error: error instanceof Error ? error.message : String(error),
          });
        });
      },
      getAdeCliAgentEnv: (baseEnv) => withoutWithheldAgentSkillsEnv(createHeadlessAdeCliAgentEnv(baseEnv)),
      // The GitHub service starts after this one; until then shells get no token.
      getSessionGithubEnv: async (env) => (await githubServiceRef?.sessionGithubEnv(env)) ?? null,
      releaseChatBrowser,
      appVersion: process.env.ADE_CLI_VERSION?.trim() || BUNDLED_ADE_VERSION || null,
      terminalShellPreferences: terminalShellPreferenceStoreFor(resolveMachineAdeLayout().adeDir, logger),
      loadPty: ptyBackend ?? (() => nodePty),
      disposePtyBackend: ptyBackend?.dispose
    });
    // A provider CLI's turn ends reach ADE MCP Events from its terminal, not from chat events.
    // One guessed from quiet output counts only once the CLI's input box is back, as for the chat
    // service. The PTY tells it once, so a box still coming back is checked again for a few
    // seconds; a new turn or the CLI's own report of the end stops the check.
    const cliEndChecks = new Map<string, ReturnType<typeof setTimeout>>();
    const stopCliEndCheck = (sessionId: string): void => {
      const timer = cliEndChecks.get(sessionId);
      if (timer) clearTimeout(timer);
      cliEndChecks.delete(sessionId);
    };
    const noteCliEndWhenReady = (event: TrackedCliTurnEndedEvent, checksLeft: number): void => {
      cliEndChecks.delete(event.sessionId);
      if (ptyService.canAcceptScheduledTurn(event.sessionId) === true) {
        noteCliTurnEndedForMcp(mcpProjectId, event);
        return;
      }
      if (checksLeft <= 0) return;
      const timer = setTimeout(() => noteCliEndWhenReady(event, checksLeft - 1), 500);
      timer.unref?.();
      cliEndChecks.set(event.sessionId, timer);
    };
    teardown.push(ptyService.onTrackedCliTurnEnded((event) => {
      stopCliEndCheck(event.sessionId);
      if (event.source === "heuristic") noteCliEndWhenReady(event, 10);
      else noteCliTurnEndedForMcp(mcpProjectId, event);
    }));
    teardown.push(ptyService.onTrackedCliTurnStarted((event) => stopCliEndCheck(event.sessionId)));
    teardown.push(() => {
      for (const timer of cliEndChecks.values()) clearTimeout(timer);
      cliEndChecks.clear();
    });
    // A chat on another machine runs commands in a work copy here; its shells
    // are this runtime's terminals (remoteWorkCopyService.ts).
    // A row still marked running after its PTY ended does not count: only a live PTY does.
    // Neither does a `--no-code` command: it runs in a scratch folder, never in the copy.
    teardown.push(registerRemoteWorkShellCheck(
      projectRoot,
      (owner, ignoring) =>
        ptyService.list({ chatSessionId: owner, status: "running", limit: null })
          .some((row) => !ignoring.has(row.id) && !isRemoteWorkScratchTerminal(row.id) && ptyService.hasLivePty(row.id)),
      // Its chat was archived or deleted on its own machine: every shell it runs here stops.
      (owner) => {
        for (const row of ptyService.list({ chatSessionId: owner, status: "running", limit: null })) {
          try {
            if (row.ptyId) ptyService.dispose({ ptyId: row.ptyId, sessionId: row.id });
          } catch (error) {
            logger.warn("remote_work.ended_shell_stop_failed", { error: error instanceof Error ? error.message : String(error) });
          }
        }
      },
    ));
    ptyServiceForSessionChanges = ptyService;
    // The runtime is stopping (an update, a reboot, the brain quitting): its
    // open agent CLIs reopen when the project's next runtime starts.
    teardown.push(() => ptyService.disposeAll({ reopenAfterRestart: true }));

    const testService = createTestService({
      db,
      projectId,
      testLogsDir: paths.testLogsDir,
      logger,
      laneService,
      projectConfigService,
      broadcastEvent: (event) => pushEvent("runtime", event as unknown as Record<string, unknown>)
    });
    teardown.push(() => testService.disposeAll());
    const laneWorktreeLockService = createLaneWorktreeLockService({ db, logger });

    // Keeps the primary checkout's default branch current: fast-forward only,
    // on startup and a background timer, and only when every safety gate in
    // `evaluateDefaultBranchAutoPull` passes. It lives in the brain because the
    // brain owns the project's checkout whether or not a desktop is attached.
    // The gate compares HEAD with the project's default branch (`baseRef`),
    // not the primary lane's `branch_ref` — that one follows whatever branch
    // the primary checkout has out, which would pull any branch.
    const defaultBranchAutoPullService = createDefaultBranchAutoPullService({
      logger,
      getPrimaryLane: () => {
        const primary = laneService.getPrimaryLane();
        return primary ? { ...primary, branchRef: baseRef } : null;
      },
      readWorktreeStatus: async (worktreePath) => {
        const res = await runGit(
          ["status", "--porcelain=v2", "--branch", "--untracked-files=normal", "-z"],
          { cwd: worktreePath, timeoutMs: 10_000 },
        );
        if (res.exitCode !== 0) return null;
        const parsed = parseWorktreeStatusPorcelainV2(res.stdout);
        return { staged: parsed.staged, unstaged: parsed.unstaged, headBranchRef: parsed.headBranchRef };
      },
      detectInProgressOperation: async (worktreePath) => {
        const res = await runGit(["rev-parse", "--absolute-git-dir"], { cwd: worktreePath, timeoutMs: 5_000 });
        if (res.exitCode !== 0) return null;
        const gitDir = res.stdout.trim();
        return gitDir ? detectInProgressGitOperation(gitDir) : null;
      },
      isWorktreeLocked: (laneId) => laneWorktreeLockService.getActiveForLane(laneId).length > 0,
      acquireWorktreeLock: (lane) => {
        try {
          const acquired = laneWorktreeLockService.acquire({
            laneId: lane.laneId,
            worktreePath: lane.worktreePath,
            ownerKind: "git_mutation",
            ownerLabel: "Auto-pull default branch",
          });
          return { release: () => laneWorktreeLockService.release({ token: acquired.token }) };
        } catch (error) {
          if (error instanceof LaneWorktreeLockedError) return null;
          throw error;
        }
      },
      readSyncStatus: async (laneId) => {
        const status = await gitService.getSyncStatus({ laneId });
        return { hasUpstream: status.hasUpstream, ahead: status.ahead, behind: status.behind };
      },
      fetch: async (laneId) => {
        await gitService.fetch({ laneId });
      },
      pullFastForward: async (laneId) => {
        await gitService.pull({ laneId, mode: "ff-only" });
      },
    });
    // Embedded runtimes are guests inside an external process and must not
    // take machine-brain authority over the project's checkout.
    if (!embeddedRuntime) defaultBranchAutoPullService.start();
    teardown.push(() => defaultBranchAutoPullService.stop());

    laneTeardownDeps.ptyService = {
      countActiveForLane: (laneId) => ptyService.countActiveForLane(laneId),
      disposeForLane: (laneId) => ptyService.disposeForLane(laneId),
      listAdditionalLiveSessionsForLane: ptyService.listAdditionalLiveSessionsForLane,
    };
    laneTeardownDeps.sessionService = sessionService;
    // Lanes archived before archive took their chats along keep those chats
    // visible under an "Archived lane" header; archive them once per project.
    try {
      const archivedSessionCount = sessionService.archiveSessionsOfArchivedLanes();
      if (archivedSessionCount > 0) {
        logger.info("lane.archive.sessions_backfilled", { archivedSessionCount });
      }
    } catch (error) {
      logger.warn("lane.archive.sessions_backfill_failed", {
        error: error instanceof Error ? error.message : String(error),
      });
    }

    // DAEX Scouts. A project runtime hosts its CTO as a scout (same files,
    // same identity row, same kv keys); the bots scope hosts the others, and
    // adds and removes their sets itself. Nothing here reads the account or
    // starts anything: the id is a hash of the origin (or device and project).
    const scoutsArgs = typeof args === "string" ? null : args.scouts ?? null;
    const botsScopeArgs = scoutsArgs?.botsScope ?? null;
    const readScoutsLink = (): ScoutsLink | null => {
      try {
        return scoutsArgs?.link() ?? null;
      } catch {
        return null;
      }
    };
    const scoutsLinkAtOpen = readScoutsLink();
    const hostsProjectScout = Boolean(scoutsArgs) && !botsScopeArgs && !chatOnlyRuntime;
    let scoutProjectOrigin: string | null = null;
    if (hostsProjectScout) {
      try {
        scoutProjectOrigin = readGitOriginUrl(projectRoot);
      } catch {
        scoutProjectOrigin = null;
      }
    }
    // A project with no origin names its CTO by this machine's id. A fresh
    // home may not have one yet at the first open: make it here the way the
    // device registry would (same file, same legacy project file), so the
    // first open's CTO is the same scout as every later one.
    const scoutDeviceId = !hostsProjectScout
      ? null
      : readSyncDeviceId() ?? (scoutProjectOrigin ? null : (() => {
          try {
            return readOrCreateLocalDeviceId(syncDeviceIdPath, path.join(resolveAdeLayout(projectRoot).secretsDir, "sync-device-id"));
          } catch {
            return null;
          }
        })());
    const scoutRegistryProjectId = scoutsArgs?.registryProjectId ?? syncRuntimeOptions?.registryProjectId ?? projectId;
    const ownScoutId: BotId | null = hostsProjectScout
      ? projectCtoBotId({ origin: scoutProjectOrigin, deviceId: scoutDeviceId, projectId: scoutRegistryProjectId })
      : null;
    // A renamed repository's CTO goes by one id at every address. Read live:
    // the account may name it only after this project opened.
    const scoutIdNow = (): BotId | null => (ownScoutId ? readScoutsLink()?.registry.canonicalId(ownScoutId) ?? ownScoutId : null);
    let projectScoutId: BotId | null = scoutIdNow();
    const scoutProjectScope = hostsProjectScout
      ? ctoBotScopeFor({ origin: scoutProjectOrigin, deviceId: scoutDeviceId, projectId: scoutRegistryProjectId })
      : null;
    // "About you" and the shared skill shelf, one of each per machine: the
    // project's CTO reads them as every other scout does.
    const projectScoutStores = hostsProjectScout && scoutsLinkAtOpen
      ? {
          aboutYou: scoutsLinkAtOpen.aboutYou,
          skillStore: skillShelfView({
            shelf: scoutsLinkAtOpen.skillShelf,
            filter: { projectOrigin: scoutProjectOrigin, projectScope: scoutProjectScope },
            projectCtoDir: path.join(paths.adeDir, "cto"),
          }),
        }
      : null;
    // Set once the runtime below is assembled; the CTO's home-machine actions read it.
    let runtimeForCtoActions: AdeRuntime | null = null;
    const ctoMemoryService = createCtoMemoryService({
      adeDir: paths.adeDir,
      logger,
      ...(projectScoutStores ?? {}),
      // Edits made while no turn runs (Settings, the side panel, another
      // device) reach the account copy too, not only at a turn's end.
      onChanged: () => ctoAccountCopyRef.current?.noteTurnEnded(),
      onLinkedWorkClosed: () => reportCtoWorkAutoClosed(productAnalyticsService),
    });
    // The CTO archive's SQLite handle; it opens on first use. `close` never throws.
    teardown.push(() => ctoMemoryService.close());
    const ctoAppVersion = process.env.ADE_CLI_VERSION?.trim() || BUNDLED_ADE_VERSION || "0.0.0";
    // The CTO's generic actions on this machine run through the same RPC
    // dispatcher, under the same CTO caller identity, as they would from
    // another machine. Built once, when the runtime exists and a tool needs it.
    let ctoLocalActionCaller: Promise<CtoActionCaller> | null = null;
    const getCtoLocalActionCaller = (): Promise<CtoActionCaller> | null => {
      const runtime = runtimeForCtoActions;
      if (!runtime) return null;
      ctoLocalActionCaller ??= import("./adeRpcServer")
        .then(({ createCtoActionCaller }) => createCtoActionCaller({ runtime, serverVersion: ctoAppVersion }))
        .catch((error) => {
          ctoLocalActionCaller = null;
          throw error;
        });
      return ctoLocalActionCaller;
    };
    // The CTO acting on the account's other machines, for this project's
    // repository there. Built when the CTO's tools are, and reads nothing from
    // the account until one of them reaches another machine.
    let ctoCrossMachine: ReturnType<typeof createCtoCrossMachineBridge> | null = null;
    const getCtoCrossMachine = () => {
      ctoCrossMachine ??= createCtoCrossMachineBridge({
        projectRoot,
        appVersion: ctoAppVersion,
        logger,
        getLocalActionCaller: getCtoLocalActionCaller,
        getAccess: () => ctoStateService.getCrossMachineAccess(),
        getLinkedRemoteChats: () => ctoMemoryService.listLinkedRemoteChats(),
        accountProjects: () => accountProjectsOnThisComputer(accountAuthService.getStatus().userId ?? null),
        // Another project open on this machine, reached through the brain.
        callInProject: scoutsArgs
          ? (project, call) => {
              const link = readScoutsLink();
              if (!link) throw new Error(`This computer can't reach its other projects right now.`);
              return link.callInProject(project, call);
            }
          : null,
      });
      return ctoCrossMachine;
    };
    // Its scout's model mirror (`attachBrain`), bound once the scouts host is reached below.
    const ctoBrainNoteRef: { current: (() => void) | null } = { current: null };
    const ctoStateService = createCtoStateService({
      db,
      onIdentityChanged: () => {
        ctoAccountCopyRef.current?.noteTurnEnded();
        ctoBrainNoteRef.current?.();
      },
      projectId,
      adeDir: paths.adeDir,
      ctoMemoryService,
      capabilities: { crossMachine: true },
      // Resolved on every refresh, not captured here: the chat and automation
      // services are constructed further down, so the live block must read
      // them through a thunk rather than pin whatever was null at this point.
      getLiveStateSources: () => {
        const chat = agentChatService;
        if (!chat) return null;
        return {
          laneService,
          prService: headlessLinearServices.prService,
          automationService: automationServiceRef,
          listChats: chat.listSessions,
          // Building the bridge reads nothing. The block's other-machine rows
          // read in the background at most once a minute, per CTO turn, and
          // nothing while the switch in Settings › CTO is off.
          crossMachine: getCtoCrossMachine(),
        };
      },
    });
    const adeProjectService = createAdeProjectService({
      projectRoot,
      db,
      projectId,
      logger,
      projectConfigService,
      ctoStateService,
    });
    const computerUseArtifactBrokerService = createComputerUseArtifactBrokerService({
      db,
      projectId,
      projectRoot,
      logger,
      onEvent: (event) => {
        pushEvent("runtime", { type: "computer_use_event", event });
        // DAEX MCP Events: a picture or video filed in a chat is `chat.proof` (the hub keeps only chat-owned proof).
        if (event.type !== "artifact-ingested") return;
        const [artifact] = computerUseArtifactBrokerService.listArtifacts({ artifactId: event.artifactId, limit: 1 });
        if (artifact) noteChatProofForMcp(mcpProjectId, artifact);
      },
    });
    /**
     * Apple device settings are per computer (Settings › This computer › Apple
     * devices): this device's own value first, then the account-wide value
     * older desktops wrote. Read lazily, so a value that syncs in later lands.
     */
    const readAppleDeviceSetting = (key: string): unknown => {
      let deviceKey: string | null = null;
      try {
        deviceKey = accountDeviceSettingKey(syncService?.getLocalDeviceId() ?? null, key);
      } catch {
        deviceKey = null;
      }
      const own = deviceKey ? accountSettingsStore?.get(ACCOUNT_SCOPE_ALL, deviceKey) : undefined;
      return own ?? accountSettingsStore?.get(ACCOUNT_SCOPE_ALL, key);
    };
    const iosSimulatorService = chatOnlyRuntime
      ? null
      : createIosSimulatorService({
        projectRoot,
        logger,
        captureAnalytics: (outcome) => captureAppleDeviceAnalytics({ analytics: productAnalyticsService, outcome }),
        // Agent launches arrive at the brain, so this is the instance that most
        // needs lane-correct build roots.
        resolveLaneWorktreePath: (laneId: string): string | null => {
          try {
            return laneService.getLaneWorktreePath(laneId);
          } catch {
            return null;
          }
        },
        /*
         * The reverse map, and it matters MORE here than in the desktop.
         *
         * Agent `ade apple` calls arrive at the brain, and an agent whose shell
         * carries no `ADE_LANE_ID` — every OpenCode agent, since one shared
         * `opencode serve` cannot hold a per-chat environment — names no lane.
         * Without this the service falls back to "whichever single lane is
         * running something", and one agent's screenshot was filed against an
         * unrelated lane. The desktop got this dep first and the brain did not,
         * which is exactly why the live check still failed after the fix.
         */
        resolveLaneIdForPath: (absolutePath: string): string | null => {
          try {
            return laneService.getLaneIdForPath(absolutePath);
          } catch {
            return null;
          }
        },
        // The lanes DB backs `lane_apple_devices`; without it a lane device is
        // remembered only for the life of the process.
        laneDeviceStore: db,
        // The recording halves that live outside the simulator service: the
        // proof-drawer broker that files a pinned recording, and the overlay
        // switches from account settings. Without these the constructed
        // recorder writes video nobody can find and draws overlays the user
        // switched off.
        recordingDeps: {
          artifactFiler: computerUseArtifactBrokerService,
          readOverlaySetting: (key) => {
            const value = readAppleDeviceSetting(key);
            return typeof value === "boolean" ? value : undefined;
          },
          // ADE's own accent, mirrored in `shared/themeTokens.ts` and guarded
          // by a test against `renderer/index.css`. The recorder ran on its
          // own hardcoded blue before this, so every tap ring in every proof
          // video was a colour that appears nowhere in the product.
          accentColor: () => ADE_ACCENT_COLOR,
        },
        onEvent: (event) => pushEvent("runtime", {
          type: "ios_simulator_event",
          // An agent revealing the device opens it where the user is talking from.
          event: event.type === "drawer-open-requested" && event.chatSessionId
            ? {
              ...event,
              targetClientId: getSessionInputOrigin(event.chatSessionId, { maxAgeMs: RECENT_INPUT_ORIGIN_MS })?.clientId ?? null,
            }
            : event,
        }),
        // Lane-device cleanup and idle power-off for this project.
        backgroundMaintenance: true,
      });
    teardown.push(() => iosSimulatorService?.dispose());
    if (iosSimulatorService) {
      // An archived or deleted lane lets go of its Apple device session here;
      // the device itself goes in `releaseLaneAppleDevice`.
      laneTeardownDeps.iosSimulatorService = {
        stopForLane: (laneId: string) => iosSimulatorService.stopForLane(laneId),
      };
    }
    /**
     * Brain-side video forwarder for remote viewers.
     *
     * Only the brain can read the helper's loopback body, so this is the one
     * hop between a phone / web tab / Windows desktop and the device screen.
     * It registers itself with the sync listener's socket router rather than
     * being threaded through the listener constructors: the listener is
     * machine-wide and outlives project switches, while this is per-project.
     */
    const appleRemoteBitrateKbpsCap = (): number | null => {
      try {
        const value = readAppleDeviceSetting(APPLE_DEVICE_SETTING_KEYS.remoteBitrateKbpsCap);
        return typeof value === "number" && Number.isFinite(value)
          ? clampAppleRemoteBitrateKbps(value)
          : DEFAULT_APPLE_REMOTE_BITRATE_KBPS;
      } catch {
        return DEFAULT_APPLE_REMOTE_BITRATE_KBPS;
      }
    };
    const appleStreamRelay = iosSimulatorService
      ? createAppleStreamRelayForService({
        service: iosSimulatorService,
        remoteBitrateKbpsCap: appleRemoteBitrateKbpsCap,
        logger,
      })
      : null;
    if (appleStreamRelay) {
      const detachAppleStreamRoute = setActiveAppleStreamRouter(appleStreamRelay);
      teardown.push(() => {
        detachAppleStreamRoute();
        appleStreamRelay.dispose();
      });
    }
    // Late-bound chat session lookup. agentChatService is created after
    // appControlService below, so we capture a holder that the resolveLaneId
    // closure reads at call time. The chat session store lives in agentChatService
    // (getSessionSummary), not in sessionService (which holds terminal sessions).
    const agentChatServiceHolder: { current: ReturnType<typeof createAgentChatService> | null } = { current: null };
    // `built_in_browser` is hosted by the desktop's Electron main process (the
    // browser pane owns a WebContentsView). The runtime daemon proxies calls
    // through `<adeHome>/sock/desktop-bridge.sock`; if no desktop is running,
    // individual calls fail clearly. Override the socket path with
    // `ADE_DESKTOP_BRIDGE_SOCKET_PATH` for dev launches that use a non-default
    // ADE home. On Windows an older desktop app listens on an older pipe name;
    // the one listening when this project opens is used (a current desktop
    // also answers on the older names, so it is reached either way).
    const builtInBrowserBridgeSocketPath =
      process.env.ADE_DESKTOP_BRIDGE_SOCKET_PATH?.trim()
      || resolveReachableMachineDesktopBridgeSocketPath();
    // Whether the desktop app answers on its bridge, as last probed. The brain
    // asks for itself rather than waiting to be told: it probes at start, when
    // a desktop connects, and in the background whenever the answer is older
    // than DESKTOP_BRIDGE_PROBE_STALE_MS and someone reads it. Browser calls do
    // not read it at all — each one just dials the socket.
    // `result` is null until the first probe answers.
    let desktopBridgeProbe: { result: DesktopBridgeProbe | null; at: number } = { result: null, at: 0 };
    let desktopBridgeProbeInFlight: Promise<void> | null = null;
    const DESKTOP_BRIDGE_PROBE_STALE_MS = 10_000;
    const refreshDesktopBridgeProbe = (): Promise<void> => {
      if (desktopBridgeProbeInFlight) return desktopBridgeProbeInFlight;
      desktopBridgeProbeInFlight = probeDesktopBridge({ socketPath: builtInBrowserBridgeSocketPath })
        .then((result) => {
          const changed = desktopBridgeProbe.result?.attached !== result.attached;
          desktopBridgeProbe = { result, at: Date.now() };
          if (changed) {
            logger[result.attached ? "info" : "warn"]("built_in_browser_bridge.desktop_probe", {
              socketPath: builtInBrowserBridgeSocketPath,
              projectRoot,
              attached: result.attached,
              ...(result.attached ? {} : { kind: result.kind, reason: result.reason }),
            });
          }
        })
        .finally(() => {
          desktopBridgeProbeInFlight = null;
        });
      return desktopBridgeProbeInFlight;
    };
    const readDesktopBridgeProbe = (): DesktopBridgeProbe | null => {
      if (Date.now() - desktopBridgeProbe.at > DESKTOP_BRIDGE_PROBE_STALE_MS) {
        void refreshDesktopBridgeProbe();
      }
      return desktopBridgeProbe.result;
    };
    const desktopBridgeAttached = (): boolean => {
      const probe = readDesktopBridgeProbe();
      if (probe?.attached === true) return true;
      // A stale negative result should not win a race with a desktop that has
      // just connected. The bridge clients are already live, so let the next
      // operation use them while the fresh probe settles; an actually absent
      // desktop will still return its normal bridge-unavailable error.
      return Boolean(probe && desktopBridgeProbeInFlight && desktopBridgeHolder.current);
    };
    /** Why the desktop app does not answer; null while it does or before the first probe. */
    const desktopBridgeUnattachedReason = (): string | null => {
      const probe = readDesktopBridgeProbe();
      if (desktopBridgeProbeInFlight) return null;
      return probe && !probe.attached ? probe.reason : null;
    };
    // Windows/Linux App Control recording runs in the desktop's encoder, over
    // the desktop bridge. Set once the bridge client exists (below); null
    // while no desktop has attached here, which refuses a screencast start.
    const desktopBridgeHolder: {
      current: ReturnType<typeof createAppControlRecorderBridgeClient> | null;
      /** The desktop's Chromium demo engine, over the same bridge. */
      demoEngine: ReturnType<typeof createDemoEngineBridgeClient> | null;
      /** The desktop's scene previewer, over the same bridge. */
      scenePreview: ScenePreviewer | null;
      /** The desktop's cloud machine making, over the same bridge. */
      cloud: (CloudDesktopBridge & { dispose(): void }) | null;
    } = { current: null, demoEngine: null, scenePreview: null, cloud: null };
    const appControlService = chatOnlyRuntime
      ? null
      : createAppControlService({
        projectRoot,
        logger,
        ptyService,
        onEvent: (event) => {
          if (event.type === "session-started") {
            captureAppControlAnalytics({ analytics: productAnalyticsService, outcome: "started" });
          }
          pushEvent("runtime", { type: "app_control_event", event });
        },
        resolveChatLaneId: async (chatId) => {
          if (!agentChatServiceHolder.current) return null;
          const chatSession = await agentChatServiceHolder.current.getSessionSummary(chatId).catch(() => null);
          return chatSession?.laneId ?? null;
        },
        getScreencastRecorder: () =>
          desktopBridgeAttached() ? desktopBridgeHolder.current : null,
        getChromiumDemoEngine: () =>
          desktopBridgeAttached() ? desktopBridgeHolder.demoEngine : null,
        // A lane may not attach to an app another lane's Mac Desktop holds.
        // Read at call time: the Mac Desktop service is built just below.
        macDesktopLaneForProcess: (pid: number): string | null => macDesktopService?.laneForProcess(pid) ?? null,
        // Linux: a launch with no display here runs on the lane's own screen.
        laneScreenLaunchEnv: async (request) => await macDesktopService?.laneScreenLaunchEnv(request) ?? null,
        noteLaneScreenUse: (laneId: string) => macDesktopService?.noteLaneScreenUse?.(laneId),
        ingestArtifacts: (request) => computerUseArtifactBrokerService.ingest(request),
        resolvePrimaryPrUrl: (laneId: string): string | null =>
          prServiceRef?.getForLane(laneId)?.githubUrl ?? null,
        resolveLaneName: async (laneId: string): Promise<string | null> => {
          const lane = await laneService.getSummary(laneId).catch(() => null);
          return lane?.name ?? null;
        },
        resolveLaneWorktreePath: async (laneId: string): Promise<string | null> => {
          const lane = await laneService.getSummary(laneId, { includeStatus: false }).catch(() => null);
          return lane?.worktreePath ?? null;
        },
        // A chat on another machine runs its app in this lane's terminal, in its work copy.
        resolvePrimaryLaneId: () => laneService.getPrimaryLane()?.laneId ?? null,
        archiveTerminal: (sessionId: string) => { sessionService.archiveSession(sessionId); },
        // No fallback lane: a session whose lane cannot be resolved is refused.
        resolveLaneId: ({ cwd, laneId, chatSessionId }) => resolveSessionLaneId({
          laneId,
          chatSessionId,
          cwd,
          getChatLaneId: async (chatId) => {
            if (!agentChatServiceHolder.current) return null;
            const chatSession = await agentChatServiceHolder.current.getSessionSummary(chatId).catch(() => null);
            return chatSession?.laneId ?? null;
          },
          isLiveLane: (id) => laneService.findLaneIdentity(id) !== null,
          laneIdForPath: (absolutePath) => laneService.getLaneIdForPath(absolutePath),
          isPrimaryLane: async (id) => (await laneService.getSummary(id, { includeStatus: false }))?.laneType === "primary",
        }),
      });
    // Teardown runs last-in first-out. The recorder bridge client is created
    // further down, but its release is registered here so it runs AFTER
    // appControlService.dispose: the service cancels its running recordings
    // through that client, and a client disposed first drops the cancels,
    // orphaning the desktop's encoder window for the lane.
    teardown.push(() => {
      const bridge = desktopBridgeHolder.current;
      desktopBridgeHolder.current = null;
      bridge?.dispose();
      const demoEngine = desktopBridgeHolder.demoEngine;
      desktopBridgeHolder.demoEngine = null;
      demoEngine?.dispose();
      const scenePreview = desktopBridgeHolder.scenePreview;
      desktopBridgeHolder.scenePreview = null;
      scenePreview?.dispose();
      const cloud = desktopBridgeHolder.cloud;
      desktopBridgeHolder.cloud = null;
      cloud?.dispose();
    });
    teardown.push(() => appControlService?.dispose());
    if (appControlService) {
      // An archived or deleted lane takes its App Control session with it.
      laneTeardownDeps.appControlService = {
        stopForLane: (laneId: string) => appControlService.stopForLane(laneId),
      };
    }
    /**
     * One private macOS screen per lane.
     *
     * Constructed next to the iOS simulator and App Control services, and for
     * the same reason: it owns a host capability a chat can claim, so it needs
     * the same chat-end release and the same lane teardown. It is created on
     * every platform — `getStatus` answers everywhere and says `supported:
     * false` off macOS, which is what lets a Windows desktop hide the tab by
     * reading rather than by catching a throw.
     */
    const macDesktopLogger = createMacDesktopLogger(logger, getMacDesktopMachineLogger());
    // The bots scope is a chat runtime, but each scout there owns a screen of
    // its own, keyed by its id (`BotSeatOwners`). Nothing starts until a
    // scout's chat asks: the helper is spawned on the first screen call.
    const scoutSeats = botsScopeArgs?.seats ?? null;
    const macDesktopService = chatOnlyRuntime && !scoutSeats
      ? null
      : createMacDesktopService({
        projectRoot,
        logger: macDesktopLogger,
        // Windows hosts reuse the whole seat service; only the helper, the
        // provider, and the permission story differ. `adeHome` is what the
        // helper's host mode takes as `--ade-home`.
        seat: process.platform === "win32"
          ? createWindowsDesktopSeatAdapter({
            logger: macDesktopLogger,
            adeHome: resolveMachineAdeLayout().adeDir,
          })
          : process.platform === "linux"
          ? createLinuxDesktopSeatAdapter({
            logger: macDesktopLogger,
            adeHome: resolveMachineAdeLayout().adeDir,
          })
          : null,
        adeHome: resolveMachineAdeLayout().adeDir,
        // `ade-media` on macOS; the attached desktop's Chromium engine (over
        // the desktop bridge) everywhere, which is what turns a Windows lane's
        // MP4 recording into its demo. Read per stop: a desktop may attach late.
        demoEngines: createDemoEngineSet({
          logger: macDesktopLogger,
          getChromiumDemoEngine: () =>
            desktopBridgeAttached() ? desktopBridgeHolder.demoEngine : null,
          getChromiumUnavailableReason: desktopBridgeUnattachedReason,
        }),
        onEvent: (event) => pushEvent("runtime", { type: "mac_desktop_event", event }),
        resolveLaneWorktreePath: (laneId: string): string | null => {
          if (scoutSeats) return scoutSeats.workspace(laneId);
          try {
            return laneService.getLaneWorktreePath(laneId);
          } catch {
            return null;
          }
        },
        resolveLaneName: async (laneId: string): Promise<string | null> => {
          if (scoutSeats) return scoutSeats.name(laneId);
          const lane = await laneService.getSummary(laneId).catch(() => null);
          return lane?.name ?? null;
        },
        // The lane's primary pull request becomes a `github_pr` proof owner
        // with the existing `published_to` relation, exactly as the browser and
        // simulator proof paths do. A scout has no pull request of its own.
        resolvePrimaryPrUrl: (laneId: string): string | null =>
          scoutSeats ? null : prServiceRef?.getForLane(laneId)?.githubUrl ?? null,
        ingestArtifacts: (request) => computerUseArtifactBrokerService.ingest(request),
        // A lane may not claim another lane's App Control app onto its screen.
        appControlLaneForProcess: (pid: number): Promise<string | null> | null =>
          appControlService?.laneForAppProcess(pid) ?? null,
        // The lease question rides the normal pending-input card.
        requestChatInput: async (input) => {
          const chat = agentChatServiceHolder.current;
          if (!chat?.requestChatInput) {
            throw new Error("This runtime cannot ask for input, so real desktop input cannot be granted.");
          }
          return await chat.requestChatInput(input);
        },
        readSetting: <T,>(key: string): T | null => db.getJson<T>(key),
        writeSetting: (key: string, value: unknown) => db.setJson(key, value),
        // This brain's exits are restarts (an update, a service restart): the
        // lanes' apps wait on the main screen and the next brain takes them
        // back, instead of quitting with their unsaved work. A scout's screen
        // always goes when the brain stops (nothing waits for it).
        handOffAppsOnExit: !scoutSeats,
        captureAnalytics: (properties) => captureMacDesktopAnalytics({
          analytics: productAnalyticsService,
          properties,
        }),
      });
    teardown.push(() => macDesktopService?.dispose());
    /**
     * The lane's Android emulator (`android_emulator` domain, `ade android`).
     * Built on every host OS: Android runs on macOS, Windows and Linux, and
     * `getStatus` is how a host without an SDK shows the setup card. The same
     * per-project data folder as the desktop's copy, so both read one
     * started-emulators file and one lane table.
     */
    const androidEmulatorService = chatOnlyRuntime
      ? null
      : createAndroidEmulatorService({
        laneDevices: sqlAndroidLaneDeviceRepo(db),
        dataDir: path.join(paths.adeDir, "android"),
        // A standalone brain's runtime archive first (`<runtime>/android`,
        // where install-runtime and `ade brain update` unpack it), then the
        // packaged app's `resources/android`, then a source checkout's. With
        // no jar anywhere, only `startStream` fails (`ANDROID_STREAM_FAILED`,
        // naming the path).
        serverJarPath: resolveScrcpyServerJarPath({
          runtimeRoots: [process.env.ADE_RESOLVED_RUNTIME_ROOT, process.env.ADE_RUNTIME_ROOT],
          resourcesPath: (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath ?? null,
          startDir: path.dirname(currentModulePath),
        }),
        streamHub: androidStreamHub,
        // A chat on another machine (`remote-work-…`) uses its work copy in
        // this project as its lane.
        projectRoot,
        // An ADE Cloud computer's grower: a first start the disk can't hold asks it for room.
        diskGrow: cloudDiskGrowHost,
        // Where a screenshot's `outPath` must stay; without it a named path
        // is refused.
        resolveLaneWorktreePath: (laneId: string): string | null => {
          try {
            return laneService.getLaneWorktreePath(laneId);
          } catch {
            return null;
          }
        },
        // On the installed app's ADE home this brain's exits are restarts (an
        // update, a service restart, a project repair): the lanes' emulators
        // keep running and the next brain re-adopts them, as Mac Desktop
        // hands its apps off. A dev or test brain on any other home has no
        // next brain, so it stops its emulators on the way out.
        handOffOnDispose: isAdoptableAdeHome(resolveMachineAdeLayout().adeDir),
        // Owner records, the idle stop, the pin and the cross-brain memory
        // ledger, shared by this brain's projects.
        emulatorLifecycle: sharedAndroidEmulatorLifecycle(readSyncDeviceId, logger),
        // The machine's SDK choice ("Use mine…", a chosen install folder), shared by every project.
        sdkSettingsFile: path.join(resolveMachineAdeLayout().adeDir, "android", "settings.json"),
        // P1: screenshots, recordings, proof bundles and renders file
        // themselves into the calling chat's proof drawer.
        // Rec: each lane's auto-record switch (`ade android auto-record`), in the project's KV.
        readSetting: <T,>(key: string): T | null => db.getJson<T>(key),
        writeSetting: (key: string, value: unknown) => db.setJson(key, value),
        artifactFiler: computerUseArtifactBrokerService,
        captureAnalytics: (outcome) => captureAndroidDeviceAnalytics({ analytics: productAnalyticsService, outcome }),
        logger,
        onEvent: (event) => pushEvent("runtime", { type: "android_emulator_event", event }),
      });
    teardown.push((reason) => androidEmulatorService?.dispose({ reason }));
    // The phone's and the web tab's live view of a lane's emulator: the same
    // relay as Apple's, over the Android service's lane streams. Each project's
    // relay registers with the listener's router, which sends a socket to the
    // relay that issued its ticket.
    const androidStreamRelay = androidEmulatorService
      ? createAppleStreamRelayForService({
        service: androidEmulatorService.streamRelaySource,
        // The machine's Android cap: the ceiling the relay's pacing lowers from
        // and climbs back to. Viewers on this machine never get it.
        remoteBitrateKbpsCap: () => androidEmulatorService.streamRemoteBitrateKbpsCap(),
        logger,
      })
      : null;
    if (androidStreamRelay) {
      const detachAndroidStreamRoute = setActiveAppleStreamRouter(androidStreamRelay);
      teardown.push(() => {
        detachAndroidStreamRoute();
        androidStreamRelay.dispose();
      });
    }
    // A chat-only runtime has no browser surface: no forwarder, no user-browser
    // attachments, no bridge. Everything else has all three. That includes the
    // machine's personal-chat runtime: nothing reaches its action registry
    // (only `personalChats.*` does), and a personal chat's `ade browser` runs
    // against the runtime its working directory resolves to (see
    // `scopeBuiltInBrowserAdeActionArgs` in adeRpcServer.ts), which has the bridge.
    //
    // With no desktop attached HERE, `browser open` is still satisfiable: a
    // desktop that holds a remote pin on this machine can open the URL in its
    // own browser and reach this machine's localhost through a port-forward.
    // The user's own browser is reached from THIS process (the chat's runtime
    // host), so attaching needs no desktop and works on a remote runtime.
    // This machine's name in browser messages ("ADE browser on Mac Studio …"),
    // the same display name `ade browser attach` prints. Looked up the first
    // time a message needs it, not at every brain start; until it is known
    // the host name stands in.
    const browserMachineName: { current: string | null; requested: boolean } = { current: null, requested: false };
    const resolveBrowserMachineName = (): string | null => {
      if (!browserMachineName.requested) {
        browserMachineName.requested = true;
        void import("./services/sync/deviceRegistryService")
          .then((module) => module.resolveDeviceDisplayNameSettled())
          .then((name) => {
            browserMachineName.current = name;
          })
          .catch((error: unknown) => {
            logger.debug("built_in_browser.machine_name_unavailable", {
              error: error instanceof Error ? error.message : String(error),
            });
          });
      }
      return browserMachineName.current;
    };
    // The bots scope gets the browser too: a scout on a computer with the
    // desktop app open browses in DAEX's browser as a project's CTO does, and
    // with none attached an open says to use the scout's own screen.
    const browserSurface = chatOnlyRuntime && !scoutSeats
      ? null
      : {
        remoteBrowserForwarder: createRemoteBrowserForwarder({
          emitEvent: (payload) => pushEvent("runtime", payload),
          logger,
          noDesktopNextStep: (url) => (macDesktopService?.supportsLaneDisplaySync()
            ? scoutSeats
              ? `No ${BRAND.NAME} Desktop is attached to this computer. Open the page on your own screen instead: daex screen start --text, then daex screen open ${url} --text (then daex screen observe --text).`
              : `Or open the page on this lane's own screen: daex screen open ${url} --text (then daex screen observe --text).`
            : null),
          machineName: resolveBrowserMachineName,
          describeOwners: async ({ chatSessionIds, laneIds }) => {
            const chats: Record<string, string> = {};
            const lanes: Record<string, string> = {};
            await Promise.all([
              ...chatSessionIds.slice(0, 50).map(async (id) => {
                const summary = await agentChatServiceHolder.current?.getSessionSummary(id).catch(() => null);
                const title = summary?.title?.trim();
                if (title) chats[id] = title;
              }),
              ...laneIds.slice(0, 50).map(async (id) => {
                const lane = await laneServiceRef?.getSummary(id, { includeStatus: false }).catch(() => null);
                const name = lane?.name?.trim();
                if (name) lanes[id] = name;
              }),
            ]);
            return { chats, lanes };
          },
          resolveOrigin: (chatSessionId) => getSessionInputOrigin(chatSessionId),
          receivedFilesDir: path.join(paths.cacheDir, "browser-observations", "remote"),
        }),
        userBrowserAttachService: createUserBrowserAttachService({
          projectRoot,
          logger,
          machineName: async () =>
            (await import("./services/sync/deviceRegistryService")).resolveDeviceDisplayNameSettled(),
          captureAttached: () => captureUserBrowserAnalytics({
            analytics: productAnalyticsService,
            properties: { action: "user_browser", outcome: "started" },
          }),
        }),
      };
    if (browserSurface) {
      releaseLaneBrowserTabsHolder.current = (laneId) => browserSurface.remoteBrowserForwarder.releaseLaneTabs(laneId);
      chatBrowserLifecycleHolder.current = (chatSessionId, state) =>
        browserSurface.remoteBrowserForwarder.chatBrowserLifecycle(chatSessionId, state);
      teardown.push(() => {
        releaseLaneBrowserTabsHolder.current = null;
        chatBrowserLifecycleHolder.current = null;
      });
      teardown.push(() => browserSurface.remoteBrowserForwarder.dispose());
      teardown.push(() => browserSurface.userBrowserAttachService.dispose());
    }
    const userBrowserAttachService = browserSurface?.userBrowserAttachService ?? null;
    userBrowserAttachServiceForRelease = userBrowserAttachService;
    const builtInBrowserBridge: BuiltInBrowserDesktopBridgeClient | null = browserSurface
      ? withUserBrowserAttachment(
        withRemoteBrowserForwarding(
          createBuiltInBrowserDesktopBridgeClient({
            socketPath: builtInBrowserBridgeSocketPath,
            projectRoot,
            logger,
          }),
          browserSurface.remoteBrowserForwarder,
        ),
        browserSurface.userBrowserAttachService,
      )
      : null;
    if (appControlService) {
      const appControlRecorderBridge = createAppControlRecorderBridgeClient({
        socketPath: builtInBrowserBridgeSocketPath,
        logger,
      });
      desktopBridgeHolder.current = appControlRecorderBridge;
      desktopBridgeHolder.demoEngine = createDemoEngineBridgeClient({
        socketPath: builtInBrowserBridgeSocketPath,
        logger,
      });
      desktopBridgeHolder.scenePreview = createScenePreviewBridgeClient({
        socketPath: builtInBrowserBridgeSocketPath,
      });
      desktopBridgeHolder.cloud = createCloudDesktopBridgeClient({
        socketPath: builtInBrowserBridgeSocketPath,
      });
      void refreshDesktopBridgeProbe();
      // Released by the teardown step registered before appControlService's.
    }
    const desktopAppSettings = createDesktopSettingsBridgeClient({ socketPath: builtInBrowserBridgeSocketPath });
    teardown.push(() => {
      builtInBrowserBridge?.dispose();
      desktopAppSettings.dispose();
    });

    // Dev servers this project's lanes run: what terminals and agent shells
    // printed, plus what the listener scan finds. Published on the runtime
    // stream so a desktop on another machine lights up its Browser the same
    // way one on this machine does.
    const devServerWatcher = chatOnlyRuntime
      ? null
      : createDevServerWatcher({
        registry: devServerRegistry,
        projectRoot,
        listLaneRoots: async () =>
          (await laneService.list({ includeArchived: false, includeStatus: false }))
            .map((lane) => ({ laneId: lane.id, root: lane.worktreePath })),
        logger,
      });
    if (devServerWatcher) {
      const publishDevServer = (kind: DevServerEvent["kind"]) => (record: DevServerRecord) => {
        if (!devServerWatcher.ownsRecord(record)) return;
        pushEvent("runtime", { type: DEV_SERVER_EVENT, event: { kind, server: record } satisfies DevServerEvent });
      };
      const stopDetected = devServerRegistry.onDetected(publishDevServer("detected"));
      const stopRemoved = devServerRegistry.onRemoved(publishDevServer("removed"));
      teardown.push(() => {
        stopDetected();
        stopRemoved();
        devServerWatcher.dispose();
      });
    }

    // Read-only view of the Work tools pane for iOS and the hosted web client.
    // Built here because it is the first point where BOTH of its sources exist:
    // the in-process App Control service and the desktop browser bridge.
    // The tools a session holds past its turn: a device lease, the screen's input lease.
    if (iosSimulatorService) {
      sessionToolUse.setHoldSource("ios-simulator", () =>
        iosSimulatorService.deviceLeaseHoldingChats().map(({ chat, acquiredAt, target }) => ({ sessionId: chat, tool: "ios-simulator" as const, since: acquiredAt, target })));
    }
    if (androidEmulatorService) {
      sessionToolUse.setHoldSource("android-emulator", () =>
        androidEmulatorService.deviceLeaseHoldingChats().map(({ chat, acquiredAt, target }) => ({ sessionId: chat, tool: "android-emulator" as const, since: acquiredAt, target })));
    }
    if (macDesktopService) {
      const desktopKind = hostDesktopKind();
      sessionToolUse.setHoldSource("desktop", () =>
        macDesktopService.agentLeaseHolders().map((sessionId) => ({ sessionId, tool: "desktop" as const, desktopKind })));
      // A lease the person took back, one that lapsed on a read, or a screen that went away.
      const unsubscribeToolHolds = macDesktopService.subscribe((event) => {
        if (event.type === "lease-changed" || event.type === "display-destroyed") sessionToolUse.refreshHolds();
      });
      teardown.push(() => unsubscribeToolHolds());
    }
    const workToolsStateService = createWorkToolsStateService({
      projectRoot,
      // Deliberately `getStatusForRuntime`, not `getStatus`: the aggregator
      // needs the project-scoped, read-only projection, not one chat's view.
      getBrowserStatus: builtInBrowserBridge
        ? () => builtInBrowserBridge.getStatusForRuntime()
        : null,
      captureBrowserTabFrame: builtInBrowserBridge
        ? (input) => builtInBrowserBridge.captureTabFrameForRuntime(input)
        : null,
      sendBrowserTabInput: builtInBrowserBridge
        ? (input) => builtInBrowserBridge.sendTabInputForRuntime(input)
        : null,
      getAppControlStatus: appControlService
        ? (laneId) => appControlService.getStatus({ laneId })
        : null,
      // The runtime's own Mac Desktop service, read-only: the mirror holds
      // `getStatus` + `subscribe` and nothing that can start a display or move
      // a pointer. Null only on a chat-only runtime, which builds no service.
      macDesktopService,
      onStateChanged: (laneId) =>
        pushEvent("runtime", { type: WORK_TOOLS_STATE_CHANGED_EVENT, laneId }),
      // `ade ui show`: the desktops on this project read the same runtime
      // stream, so the request reaches a paired desktop on another machine too.
      showRequests: createWorkToolShowRequests({
        emitEvent: (payload) => pushEvent("runtime", payload),
        logger,
        // Show it on the screen of whoever is talking to the chat.
        resolveTargetClientId: (chatSessionId, kind) => getSessionInputOrigin(
          chatSessionId,
          kind === "auto" ? { maxAgeMs: RECENT_INPUT_ORIGIN_MS } : {},
        )?.clientId ?? null,
      }),
      devServers: devServerWatcher
        ? {
          list: async (args) => {
            // Someone is looking at a Browser: make the answer current first.
            await devServerWatcher.refresh();
            return devServerRegistry.list(args).filter(devServerWatcher.ownsRecord);
          },
          // The lane state carries this on every poll, so it never scans.
          listKnown: (args) => devServerRegistry.list(args).filter(devServerWatcher.ownsRecord),
          probePort: (port) => probeLocalhostPort(port),
          stop: async (stopArgs) => {
            const record = devServerRegistry.list().find((entry) =>
              devServerWatcher.ownsRecord(entry)
              && entry.port === stopArgs.port
              && entry.source.sessionId === stopArgs.chatSessionId
              && (!stopArgs.laneId || entry.source.laneId === stopArgs.laneId)) ?? null;
            const result = await stopChatDevServer({ ...stopArgs, record, logger });
            // A stopped (or already gone) server leaves the list now, not on the next scan.
            if (result.ok) {
              for (const entry of devServerRegistry.list()) {
                if (devServerWatcher.ownsRecord(entry) && entry.port === stopArgs.port && entry.source.sessionId === stopArgs.chatSessionId) {
                  devServerRegistry.forget(entry.source.laneId, entry.port);
                }
              }
            }
            return result;
          },
        }
        : null,
      logger,
    });
    teardown.push(() => workToolsStateService.dispose());

    // Late-bound: the PR poller is built after the PR service it watches.
    let prPollingServiceForHotRefresh: { poke: () => void } | null = null;
    const headlessLinearServices = createHeadlessLinearServices({
      projectRoot,
      adeDir: paths.adeDir,
      paths,
      projectId,
      db,
      logger,
      projectConfigService,
      laneService,
      operationService,
      conflictService,
      openExternal: async () => {},
      onGitHubStatusChanged: (status) =>
        pushEvent("runtime", { type: "github_status_changed", event: status }),
      getAccountAccessToken,
      getAccountVault: accountRuntimeLifecycle.getAccountVault,
      getAccountUserId: () => accountAuthService.getStatus().userId,
      getAccountDirectoryBaseUrl: () => getSharedAccountDirectoryBaseUrl({ projectRoots: () => [projectRoot] }) || null,
      getAccountSetting: (scope, key) => accountSettingsStore?.get(scope, key),
      getDeviceId: readSyncDeviceId,
      onPrHotRefreshChanged: () => prPollingServiceForHotRefresh?.poke(),
      refreshDefaultBranchAfterMerge: embeddedRuntime
        ? undefined
        : async (baseBranch) => {
            // A merge into a stacked parent branch leaves the default branch alone.
            if (!isDefaultBranchMerge(baseBranch, baseRef)) return;
            await defaultBranchAutoPullService.runOnce();
          },
    });
    linearCredentialServiceForAccount = headlessLinearServices.linearCredentialService;
    teardown.push(() => headlessLinearServices.dispose());
    linearIssueTrackerRef = headlessLinearServices.linearIssueTracker;
    githubServiceRef = headlessLinearServices.githubService as ReturnType<typeof createGithubService>;
    githubServiceForAccount = headlessLinearServices.githubService;
    // Jira is per project and follows the project to the account's other
    // machines. A project with none of its own adopts the machine's old one.
    jiraCredentialServiceForAccount = createJiraCredentialService({
      credentialStore: new EncryptedFileCredentialStore({ secretsDir: path.join(paths.adeDir, "secrets"), projectRoot }),
      legacyCredentialStore: new EncryptedFileCredentialStore(),
      projectRoot,
      getAccountVault: accountRuntimeLifecycle.getAccountVault,
      getAccountUserId: () => accountAuthService.getStatus().userId,
      logger,
    });
    jiraServiceRef = createJiraService({
      credentials: jiraCredentialServiceForAccount,
    });
    const issueTrackerService = createIssueTrackerService({
      linearIssueTracker: headlessLinearServices.linearIssueTracker,
      githubService: headlessLinearServices.githubService,
      jiraService: jiraServiceRef,
      getProjectConfig: () => projectConfigService.getEffective(),
    });
    prServiceRef = headlessLinearServices.prService;
    // Follow-up PR branches an agent cuts inside its lane worktree: link their
    // PRs to the lane (and to the chats that were open when they were made).
    laneService.setOnBranchHistoryObserved((args) => {
      void prServiceRef?.autoLinkLaneBranchHistory(args);
    });
    if (macDesktopService) {
      // Runs on every platform: off macOS `destroyForLane` is a no-op, so the
      // teardown step never has to know what host it is on.
      laneTeardownDeps.macDesktopService = {
        destroyForLane: (laneId: string) => macDesktopService.destroyForLane(laneId),
      };
    }
    if (androidEmulatorService) {
      // Archive and delete stop the lane's stream and emulator; the AVD itself
      // goes in the lane service's Android release step, which needs no service.
      laneTeardownDeps.androidEmulatorService = {
        stopForLane: (laneId: string) => androidEmulatorService.stopForLane(laneId),
      };
    }
    laneTeardownDeps.fileWatcherService = {
      countActiveForWorkspace: (id) => headlessLinearServices.fileService.countActiveWatchersForWorkspace(id),
      stopAllForWorkspace: (id) => headlessLinearServices.fileService.stopAllWatchersForWorkspace(id),
    };
    const linearOAuthService = createLinearOAuthService({
      credentials: headlessLinearServices.linearCredentialService,
      logger,
    });
    teardown.push(() => {
      void linearOAuthService.dispose().catch(() => {});
    });

    let automationServiceRef: ReturnType<typeof createAutomationService> | null = null;
    // Built after the chat service; smart balance and the usage-limit account
    // switch read it through this late binding.
    let usageTrackingServiceRef: ReturnType<typeof attachSharedUsageTrackingScope> | null = null;
    // Machine-level, like the quota poller: every project scope in this brain
    // writes one ledger under `<adeHome>/usage/`.
    const turnUsageLedger = getSharedTurnUsageLedger(resolveMachineAdeLayout().adeDir, logger);
    // Machine-level as well: one daily usage research report per finished
    // local day, read from that ledger. It sends nothing while product
    // analytics is off, and `ADE_USAGE_RESEARCH=0` turns it off.
    const detachUsageResearch = attachSharedUsageResearchUploader(resolveMachineAdeLayout().adeDir, () =>
      createUsageResearchUploader({
        adeDir: resolveMachineAdeLayout().adeDir,
        store: turnUsageLedger.store,
        analytics: productAnalyticsService,
        appVersion: process.env.ADE_CLI_VERSION?.trim() || BUNDLED_ADE_VERSION || "0.0.0",
        logger,
      }));
    teardown.push(() => detachUsageResearch());

    // Machine-level as well: the model router in shadow mode. It reads the
    // daily model registry from the account directory (signed-in accounts
    // only), this brain's model catalog, and the ledger's quota windows, and
    // logs the route it would have picked for each subagent. It changes no
    // turn. `ADE_MODEL_ROUTER_SHADOW=0` turns the watching off.
    const sharedModelRouter = attachSharedModelRouter({
      adeDir: resolveMachineAdeLayout().adeDir,
      modelSource: async (provider) => (await agentChatService?.getAvailableModels({ provider })) ?? [],
      create: (getAvailableModels) => createModelRouterService({
        usageDir: turnUsageLedger.store.dir,
        registry: createModelRegistryStore({
          dir: path.join(resolveMachineAdeLayout().adeDir, "router"),
          overrideFile: process.env.ADE_MODEL_REGISTRY_FILE?.trim() || null,
          logger,
          fetchSnapshot: createWorkerRegistryFetcher({
            baseUrl: () => getSharedAccountDirectoryBaseUrl({ projectRoots: () => [projectRoot] }),
            getToken: async () => {
              const token = await getAccountAccessToken();
              if (!token) throw new Error("not signed in");
              return token;
            },
          }),
        }),
        getAvailableModels,
        readTurns: (sinceMs) => turnUsageLedger.store.readTurns({ sinceMs }),
        readQuotaSamples: (sinceMs) => turnUsageLedger.store.readQuotaSamples({ sinceMs }),
        logger,
      }),
    });
    teardown.push(() => sharedModelRouter.detach());
    const modelRouter = sharedModelRouter.service;

    let agentChatService = headlessLinearServices.agentChatService as unknown as ReturnType<typeof createAgentChatService> | null;
    // Saved chats: a cloud computer only. Fed by the chat service's events below.
    const cloudChatUploader = isAdeCloudComputer() && resolvedArgs.chatRuntime === "agent"
      ? createCloudChatUploader({
          adeDir: paths.adeDir,
          chatTranscriptsDir: paths.chatTranscriptsDir,
          directoryBaseUrl: () => getSharedAccountDirectoryBaseUrl({ projectRoots: () => [projectRoot] }) || null,
          getAccessToken: () => getAccountAccessToken(),
          getMachineKey: () => {
            try {
              return cloudRelayStore.getMachineIdentity().machineKey;
            } catch {
              return null;
            }
          },
          readChatRow: async (sessionId) => {
            const row = sessionService.get(sessionId);
            if (!row) return null;
            const summary = await agentChatService?.getSessionSummary(sessionId).catch((error: unknown) => {
              logger.warn("cloud.chat_row_summary_read_failed", { sessionId, error: error instanceof Error ? error.message : String(error) });
              return null;
            });
            const projectKey = normalizeGitRemoteIdentity(readGitOriginUrl(projectRoot));
            const liveStatus = summary?.status ?? row.status ?? null;
            // The lane's color, so a client shows this lane in it while the computer rests (the list is cached).
            // Undefined when the list can't be read: unknown, so the uploader keeps the color the copy has.
            const lanes = row.laneId ? await laneService.list({ includeArchived: false, includeStatus: false }).catch((error) => {
              logger.warn("cloud.chat_lane_color_read_failed", { sessionId, error: error instanceof Error ? error.message : String(error) });
              return null;
            }) : null;
            const laneColor = !row.laneId ? null : lanes ? cloudLaneColorOf(lanes.find((lane) => lane.id === row.laneId)?.color) : undefined;
            return {
              title: redactSecrets(row.title ?? row.goal ?? ""),
              laneId: row.laneId ?? null,
              laneName: redactSecrets(row.laneName ?? ""),
              // A last turn that ADE stopped for a sleep, a stop or a delete
              // (`prepare-stop`) reads "interrupted", and one that died on an
              // error reads "failed". So while the computer rests the saved
              // row says Stopped or Failed, not Done. One that waits on the
              // person says Needs you.
              status: liveStatus !== "active" && cloudChatStoppedForRest(sessionId)
                ? SAVED_CHAT_STOPPED_STATUS
                : summary?.awaitingInput
                  ? SAVED_CHAT_WAITING_STATUS
                  : liveStatus !== "active" && row.lastTurnFailedAt
                    ? "failed"
                    : liveStatus,
              toolType: row.toolType ?? null,
              provider: summary?.provider ?? null,
              model: summary?.model ?? null,
              projectKey,
              // The id a remote call names this project by (the brain's
              // registry), not the project database's own id: a send from
              // the saved copy is routed with it.
              projectId: syncRuntimeOptions?.registryProjectId ?? projectId,
              projectRoot,
              lastActivityAt: row.lastActivityAt ?? row.startedAt ?? null,
              // A chat another chat spawned (`ade chat spawn`, a CTO child):
              // the saved Work tree nests it under its parent.
              parentChatId: summary?.orchestrationParentSessionId ?? row.orchestrationParentSessionId ?? null,
              spawnKind: summary?.spawnKind ?? row.spawnKind ?? null,
              // The composer's settings (thinking level, Fast, access mode):
              // a client shows them while this computer rests.
              settings: cloudChatRowSettingsOf(summary),
              laneColor,
              settledAt: row.settledAt ?? null,
            };
          },
          // A settle a client made while this computer rested (ADE-325): the
          // account copy is the only record, so apply it before the next
          // upload could send this session's older state over it.
          applySavedSettle: async (sessionId, settledAt) => {
            const row = sessionService.get(sessionId);
            if (!row) return false;
            if (settledAt) {
              if (row.settledAt) return false;
              return await sessionService.settleSession(sessionId, { settledAt, source: "user" });
            }
            if (!row.settledAt && !row.settleOverride) return false;
            return sessionService.unsettleSession(sessionId);
          },
          flushTranscript: () => flushAllQueuedTranscriptWrites(),
          redactSecrets,
          logger,
        })
      : null;
    cloudChatUploaderRef.current = cloudChatUploader;
    teardown.push(() => cloudChatUploader?.dispose());
    // After a wake: settle or unsettle the chats a client changed on the account
    // while this computer rested, before its own rows could overwrite that.
    void cloudChatUploader?.applySavedSettles().then((applied) => {
      if (applied > 0) logger.info("cloud.chat_settles_applied", { applied });
    }).catch((error: unknown) => {
      logger.warn("cloud.chat_settles_apply_failed", { error: error instanceof Error ? error.name : "unknown" });
    });
    if (isAdeCloudComputer() && process.env.ADE_CLOUD_INSTANCE_ID?.trim()) {
      const laneNameBaseUrl = () => getSharedAccountDirectoryBaseUrl({ projectRoots: () => [projectRoot] }) || null;
      const laneNameClient = createCloudServerProvider({
        accessToken: async () => (await getAccountAccessToken().catch(() => null)) ?? null,
        baseUrl: laneNameBaseUrl,
        // An ADE Cloud computer serves the one account it was made for.
        account: cloudAccessKey(laneNameBaseUrl(), accountAuthService.getStatus().userId ?? null),
        logger,
      });
      cloudLaneNameSyncRef.current = createCloudLaneNameSync({
        instanceId: process.env.ADE_CLOUD_INSTANCE_ID.trim(),
        client: async () => laneNameClient,
        // This computer's own machine, as the signed-in account (the directory scopes it to the account).
        renameMachine: async (machineKey, name) => await new AccountMachineDirectoryService(accountAuthService, {
          directoryBaseUrl: () => getSharedAccountDirectoryBaseUrl({ projectRoots: () => [projectRoot] }) || null,
        }).renameMachine(machineKey, name),
        logger,
      });
    }
    // The scouts this chat service hosts: the bots scope's (its own registry),
    // or this project's CTO alone. Its account copy joins below, once built.
    let projectScoutSet: BotServiceSet | null = null;
    let botServices: MutableBotServiceRegistry | null = botsScopeArgs?.services ?? null;
    if (!botServices && projectScoutId) {
      projectScoutSet = projectBotServiceSet({
        botId: projectScoutId,
        projectId,
        origin: scoutProjectOrigin,
        state: ctoStateService,
        memory: ctoMemoryService,
        accountCopy: null,
      });
      botServices = createBotServiceRegistry({
        sets: [projectScoutSet],
        sessionBotId: () => null,
        isCtoSession: (sessionId) => agentChatServiceHolder.current?.sessionIdentityKeyNow(sessionId) === "cto",
      });
    }
    // The brain's scouts host, read at each call (built after this runtime may open).
    const scoutsUnavailable = `${BRAND.BOTS_NAME} aren't available on this computer right now.`;
    const botHost: BotHostPort | null = scoutsArgs
      ? {
          writeRegistry: async (writes) => {
            const link = readScoutsLink();
            if (!link) throw new Error(scoutsUnavailable);
            await link.botHost.writeRegistry(writes);
          },
          call: async (req) => {
            const link = readScoutsLink();
            if (!link) throw new Error(scoutsUnavailable);
            return await link.botHost.call(req);
          },
          ask: async (ask) => {
            const link = readScoutsLink();
            if (!link) return { accepted: false, code: "home_offline", message: scoutsUnavailable };
            return await link.botHost.ask(ask);
          },
          startScout: async (botId, firstMessage) => {
            const link = readScoutsLink();
            if (!link) throw new Error(scoutsUnavailable);
            await link.botHost.startScout(botId, firstMessage);
          },
        }
      : null;
    const readBotRegistry = scoutsArgs
      ? async () => {
          const link = readScoutsLink();
          return link?.registry.available() ? link.registry.read() : null;
        }
      : null;
    // Built after automations; chat events reach it through this late binding.
    let linearAgentRuntime: LinearAgentRuntime | null = null;
    if (resolvedArgs.chatRuntime === "agent") {
      agentChatService = createAgentChatService({
        mcpHubProjectId: mcpProjectId,
        sessionToolUse,
        listActivePrWatches: () => headlessLinearServices.prService.chatWatchStore.activeBySession(),
        machineAdeHome: resolveMachineAdeLayout().adeDir,
        // One value per machine: this brain decides its own resumes.
        readContinueAfterRestart: () => resolveContinueAfterRestart(),
        // A brain in a restart loop reopens no agent CLI by itself.
        isRuntimeInRestartLoop: brainStartIsInRestartLoop,
        embeddedProviderLoginsIsolated: shouldIsolateEmbeddedProviderLogins(runtimeProfileLabel, process.env),
        jevDecide: jevService.decide,
        // The MCP registry's secret values: the generic vault kind, account-wide.
        readAccountSecret: (vaultKey) => accountVaultStore?.get("all", MCP_SECRET_VAULT_KIND, vaultKey) ?? null,
        adoptHarnessPreset: (preset) => {
          if (!accountSettingsStore) return null;
          const next = mergeHarnessPresetSnapshot(
            accountSettingsStore.get(ACCOUNT_SCOPE_ALL, HARNESS_PRESETS_SETTING_KEY),
            preset,
          );
          if (!next) return null;
          const chars = JSON.stringify(next).length;
          if (chars > HARNESS_PRESETS_SYNC_MAX_CHARS) {
            logger.warn("harness_presets_adoption_too_large", { chars });
            return "This custom provider could not be copied here because your account's provider list is too large to sync. Remove a logo or provider in Settings, then try again.";
          }
          accountSettingsStore.set(ACCOUNT_SCOPE_ALL, HARNESS_PRESETS_SETTING_KEY, next);
          return null;
        },
        resolveMcpAuthToken: createMcpRegistryAuthTokenResolver({
          adeHome: resolveMachineAdeLayout().adeDir,
          readSecret: (key) => accountVaultStore?.get("all", MCP_SECRET_VAULT_KIND, key) ?? null,
          writeSecret: (key, value, refreshOwner) => accountVaultStore?.set(
            "all",
            MCP_SECRET_VAULT_KIND,
            key,
            value,
            refreshOwner ? { refreshOwner } : undefined,
          ) ?? false,
          getVault: () => accountRuntimeLifecycle.getAccountVault(),
          logger,
        }),
        runtimeBudget: chatRuntimeBudget,
        releaseChatBrowser,
        projectRoot,
        runtimeSocketPath,
        sessionActivityReportingEnabled,
        adeDir: paths.adeDir,
        transcriptsDir: paths.transcriptsDir,
        // Both are declared later in this scope — the launch service is built
        // *from* this service, and the machine identity comes from the sync
        // relay store. Reading them through closures keeps the cycle from
        // existing; before each is initialized the getter throws and the
        // caller treats the dependency as absent, which is exactly right.
        getChatLaunchService: () => chatLaunchService,
        getLocalMachineKey: () => {
          try {
            return cloudRelayStore.getMachineIdentity().machineKey;
          } catch {
            return null;
          }
        },
        fileService: headlessLinearServices.fileService,
        linearIssueTracker: headlessLinearServices.linearIssueTracker,
        githubService: headlessLinearServices.githubService,
        jiraService: jiraServiceRef,
        issueTrackerService,
        prService: headlessLinearServices.prService,
        diskPressureMonitor,
        // The spend cap, asked before a send starts a turn (budgetCapService.checkSpendCap).
        spendCapGate: async (gate) => spendCapServiceRef
          ? await spendCapServiceRef.checkSpendCap(gate)
          : { action: "allow", message: null, noticeKey: null, capSource: "none" },
        // The CTO's getBudgetStatus tool reads the same caps and spend.
        getBudgetService: () => spendCapServiceRef,
        // An ADE Cloud computer that the server deletes now takes no new turn (`cloudDeleteFreeze.ts`).
        ...(isAdeCloudComputer() ? { turnStartRefusal: () => cloudDeleteFreezeRefusal() } : {}),
        // A scheduled wake on an ADE Cloud computer that just started: when the chat's provider isn't
        // signed in here yet, pull the account's sign-ins and run one sign-in pass first, as a queued
        // message does (`cloudChatMessageQueue.ts`). A wake fired seconds after a start used to fail
        // with "couldn't sign in" while the Claude pass was still on its way.
        ...(isAdeCloudComputer() ? { ensureTurnSignIn: ensureCloudTurnSignIn(accountVaultStore ?? null) } : {}),
        // ADE Free Models: one relay for every project scope of this brain. On
        // an ADE Cloud computer the account is `ADE_ACCOUNT_TOKEN`, refreshed as
        // it nears expiry.
        freeModelsRelay: processFreeModelsRelay(() => freeModelsRelayDepsFor({
          account: () => accountAuthService,
          baseUrl: () => getSharedAccountDirectoryBaseUrl() || null,
          logger,
        })),
        // Sleep is a machine fact, so every chat in this brain reads the one
        // monitor. Borrowed: the chat service must not be able to dispose it out
        // from under the account publisher, or vice versa.
        hostPowerSource: borrowSharedMachinePowerSource(),
        getTestService: () => testService,
        // Built after this service (it wakes chats through it); until then, absent.
        getTerminalWatchService: () => {
          try {
            return terminalWatchService;
          } catch {
            return null;
          }
        },
        ptyService,
        getAutomationService: () => automationServiceRef,
        getGitService: () => gitService,
        getAccountUsage: () => usageTrackingServiceRef,
        getUsageService: () => usageTrackingServiceRef,
        conflictService,
        computerUseArtifactBrokerService,
        // One line of system prompt, behind a synchronous gate: the send path
        // must not await a service to decide to say nothing, so it reads the
        // in-memory display registry, and an idle lane pays nothing.
        macDesktopRuntime: macDesktopService
          ? {
            hasDisplaySync: (laneId) => macDesktopService.hasDisplaySync(laneId),
            supportsLaneDisplaySync: () => macDesktopService.supportsLaneDisplaySync(),
            // Without it the prompt names a macOS screen on a Linux or Windows brain.
            seatHostPlatform: () => macDesktopService.seatHostPlatform(),
          }
          : null,
        laneService,
        sessionService,
        processRegistry,
        // A non-machine socket yields chats it does not run to the installed
        // brain only while that brain is live on this project.
        ...(!servesMachineEndpoint ? {
          // A crashed machine brain stops beating; only a fresh beat counts,
          // so a reused pid cannot hold this brain's unattended work.
          machineBrainPid: () => {
            const beat = readBrainHeartbeat(machineRuntimeLayout.runtimeDir);
            return beat && Date.now() - beat.ts <= BRAIN_HEARTBEAT_STALE_MS ? beat.pid : null;
          },
          // The installed brains' sockets, this home's and every installed
          // home's: a lane brain on a scratch ADE_HOME that opened the same
          // project still leaves the installed brain's chats to it. Each
          // home's Windows pipe follows from the home, not from this
          // process's channel variables.
          isMachineBrainSocket: (() => {
            const names = new Set(machineRuntimeEndpointNames);
            const { ADE_PACKAGE_CHANNEL: _channel, ADE_RUNTIME_SERVICE_NAME: _service, ...baseEnv } = process.env;
            for (const home of installedAdeHomes()) {
              for (const name of resolveMachineEndpointNames({ ...baseEnv, ADE_HOME: home }).runtime) names.add(name);
            }
            const known = [...names];
            return (socketPath: string) => servesMachineRuntimeEndpoint(socketPath, known);
          })(),
        } : {
          // The machine brain takes its chats back from a lane's test brain
          // instead of refusing a person's send (see takeChatRuntimeOrRefuse).
          requestChatRuntimeRelease: async (request: { socketPath: string; sessionId: string }) => {
            const { requestChatRuntimeReleaseFromBrain } = await import("./services/chat/chatRuntimeReleaseClient");
            return await requestChatRuntimeReleaseFromBrain({
              ...request,
              projectRoot,
              version: process.env.ADE_CLI_VERSION?.trim() || BUNDLED_ADE_VERSION || "0.0.0",
            });
          },
        }),
        projectConfigService,
        db,
        aiIntegrationService,
        ctoStateService,
        ctoMemoryService,
        ...(botServices ? { botServices } : {}),
        ...(readBotRegistry ? { readBotRegistry } : {}),
        ...(botHost ? { botHost } : {}),
        // The CTO acting on the account's other machines, for this project's
        // repository there. Built on first use: most CTO turns never leave the
        // home machine, and a project with no CTO turns never pays for it.
        getCtoCrossMachine,
        ...(typeof args !== "string" && args.crossMachineHandoffTransport
          ? { crossMachineHandoffTransport: args.crossMachineHandoffTransport }
          : {}),
        // A lane a batch move imported here gets the same setup a new lane
        // does: the default lane template, else the project's lane env config.
        runCrossMachineLaneSetup: async (laneId) => {
          await runDefaultLaneEnvironmentSetup(
            {
              laneService,
              projectConfigService,
              portAllocationService,
              laneEnvironmentService,
              laneTemplateService,
            },
            laneId,
          );
        },
        // An agent asked to move a chat, or an agent-started or queued move
        // ended while the person may be away.
        notifyCrossMachineHandoff: ({ sessionId, record, title }) => {
          const subject = title?.trim() || "Your chat";
          const machine = record.targetMachineName;
          // Fixed copy only: a failure reason can carry paths, branch names
          // or remote output, and a push leaves the machine through Apple.
          const copy = record.state === "awaiting_approval"
            ? { title: `${subject}: the agent wants to continue on ${machine}`, body: "Approve or deny it in the chat." }
            : record.state === "continued"
              ? { title: `${subject} continues on ${machine}`, body: "Open it there to keep going." }
              : { title: `${subject} couldn't move to ${machine}`, body: "Open the chat for details." };
          pushPublisherForPtySignals?.handleSessionNotice({
            sessionId,
            dedupeKey: `cross-machine-move:${record.handoffId}:${record.state}`,
            ...copy,
          });
        },
        logger,
        appVersion: "ade-cli",
        getAdeCliAgentEnv: (baseEnv) => withoutWithheldAgentSkillsEnv(createHeadlessAdeCliAgentEnv(baseEnv)),
        getSessionGithubEnv: (env) => headlessLinearServices.githubService.peekSessionGithubEnv(env),
        getLocalGitHubToken: () => headlessLinearServices.githubService.getGitTransportTokenOrThrowAsync(),
        onLinearIssueChatLinked: publishLinearChatLink,
        onEvent: (event) => {
          feedDemoTrackFromChatEvent(event);
          noteChatEventForMcp(mcpProjectId, event);
          linearAgentRuntime?.onChatEvent(event);
          pushEvent("runtime", event as unknown as Record<string, unknown>);
          if (event.event.type === "done") cloudChatUploader?.noteTurnEnded(event.sessionId, event.event.status);
          else if (event.event.type === "status" && event.event.turnStatus === "started") cloudChatUploader?.noteTurnStarted(event.sessionId);
          else if (event.event.type === "session_meta_updated") cloudChatUploader?.noteRowChanged(event.sessionId);
          // A routine added, changed or removed between turns is part of the copy too.
          if (botsScopeArgs) {
            // Each scout's own copy (the scope knows which scout a chat is).
            if (event.event.type === "done" || event.event.type === "scheduled_work_update") {
              botsScopeArgs.noteChatEvent?.(event.sessionId, event.event.type);
            }
            // The scout's turn ended: its screen goes unless something is
            // still open on it, watched or recording (`releaseIfUnused`).
            const seatScout = event.event.type === "done" ? botsScopeArgs.seats?.scoutOfMainChat(event.sessionId) ?? null : null;
            if (seatScout && macDesktopService?.hasDisplaySync(seatScout)) {
              void macDesktopService.releaseIfUnused(seatScout).catch(() => undefined);
            }
          } else if ((event.event.type === "done" || event.event.type === "scheduled_work_update") && ctoAccountCopyRef.current && agentChatServiceHolder.current?.sessionIdentityKeyNow(event.sessionId) === "cto") {
            ctoAccountCopyRef.current.noteTurnEnded();
          }
          if (event.event.type === "done") chatBrowserLifecycleHolder.current?.(event.sessionId, "idle");
          else if (event.event.type === "status" && event.event.turnStatus === "started") {
            chatBrowserLifecycleHolder.current?.(event.sessionId, "running");
          }
        },
        onChatDeleted: (sessionId, chat, options) => {
          // A CLI's transcript is its terminal, never uploaded as a chat.
          if (options?.surface !== "cli") cloudChatUploader?.noteChatDeleted(sessionId);
          noteChatDeletedForMcp(mcpProjectId, sessionId, chat);
        },
        onTranscriptImported: (sessionId) => {
          // A scout moved onto DAEX Cloud imports its history before its first
          // turn here: upload it now so a rest before the next turn keeps it.
          cloudChatUploader?.noteTurnEnded(sessionId, "completed");
        },
        onTurnSettled: (event) => captureAgentTurnSettledAnalytics({
          analytics: productAnalyticsService,
          projectId,
          event,
        }),
        // The `ade chat ask` path, once the runtime exists; before that the
        // chat service writes the same marker without the phone push.
        requestSessionAttention: (request) => runtimeForCtoActions
          ? requestSessionAttentionForRuntime(runtimeForCtoActions, request)
          : sessionService.requestAttention(request.sessionId, request.message, request.source),
        turnUsageLedger,
        modelRouter,
        onClaudeHooksIgnored: (event) => captureClaudeHooksIgnoredAnalytics({
          analytics: productAnalyticsService,
          projectId,
          event,
        }),
        onClaudePluginsIgnored: (event) => captureClaudePluginsIgnoredAnalytics({
          analytics: productAnalyticsService,
          projectId,
          event,
        }),
        onChatMentionsExpanded: (event) => captureChatMentionsExpandedAnalytics({
          analytics: productAnalyticsService,
          projectId,
          sessionId: event.sessionId,
        }),
        // `@mac:` mentions read the account directory and Activity inside the
        // brain, so a chat-role caller never needs the CTO-only
        // `account.listMachines` / `attention.getSnapshot` actions. Both are
        // read lazily (the publisher and relay store are created below).
        accountMachineMentions: {
          listAccountMachines: () => new AccountMachineDirectoryService(accountAuthService, {
            appVersion: process.env.ADE_CLI_VERSION?.trim() || BUNDLED_ADE_VERSION || "0.0.0",
            directoryBaseUrl: () => getSharedAccountDirectoryBaseUrl({ projectRoots: () => [projectRoot] }),
          }).listMachines({ timeoutMs: 4_000 }),
          getAccountActivity: () => pushPublisherService.getAttentionSnapshot(0),
          getLocalMachineKey: () => cloudRelayStore.getMachineIdentity().machineKey,
        },
        onSessionMetadataRegenerated: (event) => captureSessionMetadataRegeneratedAnalytics({
          analytics: productAnalyticsService,
          projectId,
          event,
        }),
        // This brain runs the moves (it owns the transport), so it records
        // how each one ended.
        onCrossMachineMoveOutcome: ({ handoffId, outcome }) => captureCrossMachineMoveAnalytics({
          analytics: productAnalyticsService,
          projectId,
          event: { handoffId, outcome },
        }),
        // This brain forwards the chat's calls to the other machine, so it
        // records that the chat used one.
        ...(typeof args !== "string" && args.releaseRemoteWorkDevices
          ? { onRemoteWorkTurnSettled: args.releaseRemoteWorkDevices }
          : {}),
        ...(typeof args !== "string" && args.releaseRemoteWorkOfEndedChat
          ? { onRemoteWorkChatEnded: args.releaseRemoteWorkOfEndedChat }
          : {}),
        onRemoteWorkStarted: (event) => captureRemoteWorkAnalytics({
          analytics: productAnalyticsService,
          projectId,
          event,
        }),
        onCompactionOutcome: (event) => captureChatCompactionAnalytics({
          analytics: productAnalyticsService,
          projectId,
          event,
        }),
        onChatHandoffReplay: (event) => captureChatHandoffReplayAnalytics({
          analytics: productAnalyticsService,
          projectId,
          event,
        }),
        onSideChatOutcome: (event) => captureChatSideChatAnalytics({
          analytics: productAnalyticsService,
          projectId,
          event,
        }),
        onCtoMessageReaction: () => reportCtoMessageReaction(productAnalyticsService),
        onScoutAskAccepted: ({ from }) => reportScoutAsk(productAnalyticsService, from),
        onAutoResumeOutcome: (properties) => captureChatAutoResumeAnalytics({
          analytics: productAnalyticsService,
          properties,
        }),
        onPendingInputDismissed: ({ provider }) => capturePendingInputDismissedAnalytics({
          analytics: productAnalyticsService,
          surface: "api",
          provider,
        }),
        onAccountSwitched: ({ provider }) => captureChatAccountSwitchedAnalytics({
          analytics: productAnalyticsService,
          surface: "api",
          provider,
        }),
        onFallbackChainOutcome: ({ action, outcome, provider }) => captureFallbackChainAnalytics({
          analytics: productAnalyticsService,
          surface: "api",
          action: action === "set" ? "fallback_chain_set" : "fallback_chain_moved",
          outcome,
          provider,
        }),
        onSessionEnded: (event) => {
          pushEvent("runtime", { type: "agent_chat_session_ended", ...event });
        },
        getDirtyFileTextForPath: () => undefined,
      });
      if (typeof (headlessLinearServices.prService as { setAgentChatService?: (svc: unknown) => void }).setAgentChatService === "function") {
        (headlessLinearServices.prService as { setAgentChatService: (svc: unknown) => void }).setAgentChatService(agentChatService);
      }
    }
    agentChatServiceHolder.current = agentChatService;
    if (agentChatService) {
      // The headless chat service (no agent runtime) has neither: it runs no
      // chat, so nothing shares a process and no header waits on a push.
      const toolUseChats: Partial<Pick<typeof agentChatService, "publishToolUse" | "toolCallerIsAmbiguous">> = agentChatService;
      const publishToolUse = typeof toolUseChats.publishToolUse === "function" ? toolUseChats.publishToolUse : null;
      const toolCallerIsAmbiguous = typeof toolUseChats.toolCallerIsAmbiguous === "function" ? toolUseChats.toolCallerIsAmbiguous : null;
      notifyChatToolUse.current = publishToolUse;
      // Chats that share an agent process (Kimi, Grok, Devin, Antigravity on one lane) show no marks.
      sessionToolUse.setCallerGuard(toolCallerIsAmbiguous);
      // A restored deleted lane takes back the chats its delete kept.
      const restoreChats = agentChatService;
      laneService.setOnDeletedLaneRestored((args) => restoreChats.reopenDeletedChatsWithLane(args));
      // ADE MCP Events read a chat's name and final reply only when an app asks.
      const chats = agentChatService;
      teardown.push(registerMcpChatSource(mcpProjectId, {
        identity: async (sessionId) => {
          const summary = await chats.getSessionSummary(sessionId);
          if (summary) {
            return { title: summary.title ?? null, laneId: summary.laneId ?? null, parentSessionId: summary.orchestrationParentSessionId?.trim() || null };
          }
          // A tracked provider CLI has no chat summary; its row says which chat started it.
          return trackedCliIdentity(sessionService.get(sessionId));
        },
        finalReply: (sessionId, turnId, sinceMs, untilMs, beforeMs) => findTurnFinalReply(
          (limit, since) => chats.readTranscript(sessionId, limit, since),
          turnId,
          sinceMs,
          untilMs,
          beforeMs,
        ),
      }));
    }
    // The CTO's account copy: written here while this machine is the CTO's
    // home, and what a new home restores it from (ctoAccountCopyService.ts).
    // The repository's keys (`repositoryKeys`): written to its current
    // address, read from every address this computer proved, so a rename
    // keeps the CTO's home and copy.
    let ctoOriginCache: { at: number; keys: RepositoryKeys | null } | null = null;
    const ctoRepoKeys = (): RepositoryKeys | null => {
      if (!ctoOriginCache || Date.now() - ctoOriginCache.at > 60_000) {
        let origin: string | null = null;
        try {
          origin = readGitOriginUrl(projectRoot);
        } catch {
          origin = null;
        }
        const own = accountRepoScopeKey(origin);
        ctoOriginCache = { at: Date.now(), keys: own ? repositoryKeysOnThisComputer(own, accountAuthService.getStatus().userId ?? null) : null };
      }
      return ctoOriginCache.keys;
    };
    const ctoRepoScope = (): string | null => ctoRepoKeys()?.write ?? null;
    // This computer can hold two folders of one repository (renamed on GitHub
    // and cloned again). Its CTO lives in one of them; the other runs none and
    // saves nothing over it.
    const ctoInOtherFolder = (): string | null => {
      const folder = projectScoutId ? readScoutsLink()?.ctoInOtherFolder(projectScoutId, scoutRegistryProjectId) : null;
      return folder ? `This project's CTO lives in its other folder on this computer, ${folder.rootPath}. Open the project there to talk to it.` : null;
    };
    const chatServiceForCtoCopy = agentChatService;
    // The bots scope's scouts each have their own copy (`createBotServices`).
    const ctoAccountCopy: CtoAccountCopyService | null = chatServiceForCtoCopy && accountVaultStore && !botsScopeArgs
      ? createCtoAccountCopyService({
          adeDir: paths.adeDir,
          repoScope: ctoRepoScope,
          readScopes: () => ctoRepoKeys()?.read ?? [],
          vault: accountVaultStore,
          settings: accountSettingsStore
            ? {
                get: (scope, key) => accountSettingsStore.get(scope, key),
                set: (scope, key, value) => accountSettingsStore.set(scope, key, value),
                sync: () => accountSettingsStore.sync(),
              }
            : null,
          deviceId: () => (ctoInOtherFolder() ? null : readSyncDeviceId()),
          deviceName: () => {
            try {
              return syncService?.getDeviceRegistryService().ensureLocalDevice().name ?? null;
            } catch {
              return null;
            }
          },
          machineKey: () => {
            try {
              return cloudRelayStore.getMachineIdentity().machineKey;
            } catch {
              return null;
            }
          },
          cloudInstanceId: () => (isAdeCloudComputer() ? process.env.ADE_CLOUD_INSTANCE_ID?.trim() ?? null : null),
          ctoState: ctoStateService,
          ctoMemory: ctoMemoryService,
          // The project's CTO by its scout id (the same chat as no id).
          // On a DAEX Cloud home: also what screens show while it rests (tools, models).
          readSources: withRestingCopySources({
            readSources: () => chatServiceForCtoCopy.readCtoAccountCopySources(projectScoutId),
            chat: () => chatServiceForCtoCopy,
            toolUse: () => sessionToolUse,
            sessionId: async () => (await chatServiceForCtoCopy.listBotSessions(projectScoutId))[0]?.sessionId ?? null,
            logger,
          }),
          replaceRoutines: (routines) => chatServiceForCtoCopy.replaceCtoRoutines(routines, projectScoutId),
          importConversation: async ({ copy, fromHome }) => {
            const link = readScoutsLink();
            const botId = scoutIdNow();
            if (!link?.importConversation || !botId) {
              return { outcome: "none", imported: 0, totalEvents: 0 };
            }
            return await link.importConversation({
              botId,
              chatBotId: null,
              copy,
              fromHome,
              importIntoChat: (importArgs) => chatServiceForCtoCopy.importMovedBotTranscript(importArgs),
            });
          },
          startFreshThread: () => chatServiceForCtoCopy.startFreshCtoThread(projectScoutId),
          threadIsBusy: () => chatServiceForCtoCopy.isCtoThreadBusy(projectScoutId),
          onMoveLanded: (outcome) => reportCtoHomeMove(productAnalyticsService, outcome),
          logger,
        })
      : null;
    if (ctoAccountCopy && chatServiceForCtoCopy) {
      // Its chat and memory stay in the project's files, but a CTO the person deleted runs nothing.
      const ctoDeleted = (): string | null => (projectScoutId && readScoutsLink()?.registry.isDeleted(projectScoutId)
        ? `You deleted this project's CTO. Add a ${BRAND.BOT_NOUN} in ${BRAND.BOTS_TAB_LABEL} to have a new one.`
        : null);
      chatServiceForCtoCopy.setCtoAccountCopyHooks({
        homeGate: async (ctoName) => {
          const message = ctoDeleted() ?? ctoInOtherFolder();
          return message ? { ok: false, message } : await ctoAccountCopy.homeGate(ctoName);
        },
        routineHoldReason: () => ctoDeleted() ?? ctoInOtherFolder() ?? ctoAccountCopy.routineHoldReason(),
        noNewChatReason: ctoInOtherFolder,
        carriedTail: () => ctoAccountCopy.carriedTail(),
        dropCarriedTail: () => ctoAccountCopy.dropCarriedTail(),
        applyCarriedRoutines: () => ctoAccountCopy.applyCarriedRoutines(),
        save: (reason) => ctoAccountCopy.save(reason),
      });
      teardown.push(() => ctoAccountCopy.dispose());
    }
    ctoAccountCopyRef.current = ctoAccountCopy;
    if (projectScoutSet) projectScoutSet.accountCopy = ctoAccountCopy;
    // DAEX Scouts, for a project's CTO: its status rows and events go through
    // the brain, its registry rows are written once (missing rows only, never
    // over a tombstone), and its skills and "about you" lines move to the
    // shared shelf once. Deferred: the open never waits on any of it.
    if (projectScoutId && agentChatService) {
      const chatForScouts = agentChatService;
      const link = scoutsLinkAtOpen ?? readScoutsLink();
      // A folder that runs no CTO reports no status and no model for it.
      let ctoAttached = false;
      let ctoClosed = false;
      teardown.push(() => { ctoClosed = true; });
      const attachCto = (): void => {
        if (!link || ctoAttached || ctoClosed || !projectScoutId || ctoInOtherFolder()) return;
        ctoAttached = true;
        teardown.push(link.attachChatService(chatForScouts));
        const mirrorLook = () => { if (projectScoutId) link.mirrorLegacyAvatar(projectScoutId, ctoStateService); };
        // Its model: the account's brain row and the CTO's own pick, kept the same here.
        let brain = link.attachBrain(projectScoutId, ctoStateService);
        ctoBrainNoteRef.current = brain.noteIdentityChanged;
        teardown.push(() => {
          ctoBrainNoteRef.current = null;
          brain.stop();
        });
        // The account may learn only now that this repository was renamed, and
        // that another address's CTO is this one: the same chat goes by its id.
        const followScoutId = () => {
          // It can also learn that the CTO lives in this repository's other folder: this one then saves no model for it.
          if (ctoInOtherFolder()) {
            ctoBrainNoteRef.current = null;
            brain.stop();
            return;
          }
          const next = scoutIdNow();
          if (!next || next === projectScoutId || !projectScoutSet || !botServices) return;
          if (projectScoutId) botServices.remove(projectScoutId);
          projectScoutSet.botId = next;
          botServices.add(projectScoutSet);
          projectScoutId = next;
          brain.stop();
          brain = link.attachBrain(next, ctoStateService);
          ctoBrainNoteRef.current = brain.noteIdentityChanged;
        };
        let skillsMoved = false;
        const carryOver = async (waitForAddresses: boolean): Promise<void> => {
          // A DAEX Cloud computer's own folder is no project of the person's.
          if (!scoutProjectOrigin && isAdeCloudComputer()) return;
          // Nor is DAEX's own folder for chats with no project (`personal-chats`,
          // the "workspaces" system project): it never gets a CTO.
          const personalChatsDir = resolveMachineAdeLayout().personalChatsDir;
          if (personalChatsDir && isPathInside(projectRoot, personalChatsDir)) return;
          // Read now, not from the minute's cache: the list may have just arrived.
          const keys = scoutProjectScope?.startsWith("repo:") && accountAuthService.getStatus().userId
            ? repositoryKeysOnThisComputer(scoutProjectScope, accountAuthService.getStatus().userId ?? null)
            : null;
          const rows = await writeProjectCtoRows({
            keys,
            // Only GitHub addresses are ever looked up: another host has nothing to wait for.
            waitForAddresses: waitForAddresses && githubRepoIdentityFromOrigin(scoutProjectOrigin) !== null,
            registry: link.registry,
            project: { projectId: scoutRegistryProjectId, displayName: project.displayName, origin: scoutProjectOrigin, deviceId: scoutDeviceId },
            identity: () => {
              const identity = ctoStateService.getIdentity();
              return { name: identity.name, avatar: identity.avatar ?? null, personality: identity.personality ?? null };
            },
            // A CTO this open makes gets this computer as its home; a DAEX
            // Cloud computer exists for its one lane and claims none.
            thisMachine: isAdeCloudComputer() ? null : { deviceId: link.localDeviceId(), name: thisMachineDisplayName, hostname: os.hostname() },
            logger,
          });
          accountUnread = rows.outcome === "unavailable" && rows.reason === "account_unread";
          if (accountUnread || (rows.outcome === "unavailable" && rows.reason === "addresses_unknown")) return;
          if (rows.outcome === "deleted") return;
          if (keys?.aliasesKnown && keys.read.length > 1 && accountSettingsStore && rows.outcome !== "unavailable") {
            settleCtoHome(accountSettingsStore, keys);
          }
          followScoutId();
          if (rows.outcome === "unavailable" && rows.reason !== "refused") {
            logger.info("bots.migration_rows_skipped", { botId: rows.botId, reason: rows.reason });
          }
          mirrorLook();
          if (skillsMoved) return;
          skillsMoved = true;
          runProjectSkillMigration({
            projectCtoDir: path.join(paths.adeDir, "cto"),
            projectOrigin: scoutProjectOrigin,
            projectScope: scoutProjectScope,
            shelf: link.skillShelf,
            aboutYou: link.aboutYou,
            logger,
          });
        };
        // One run at a time: two would each make the CTO's missing rows.
        let accountUnread = false;
        let carrying: Promise<void> = Promise.resolve();
        const startCarryOver = (waitForAddresses: boolean): void => {
          carrying = carrying.then(() => carryOver(waitForAddresses)).catch((error: unknown) => {
            logger.warn("bots.project_migration_failed", { error: error instanceof Error ? error.message : String(error) });
          });
        };
        startCarryOver(true);
        teardown.push(link.registry.onChange(() => {
          followScoutId();
          mirrorLook();
          if (accountUnread) startCarryOver(true);
        }));
        // A new computer learns a repository's other addresses from its first
        // account project list; a repository GitHub won't answer for stops waiting.
        teardown.push(onAccountProjectListChanged(() => startCarryOver(true)));
        const stopWaiting = setTimeout(() => startCarryOver(false), CTO_ADDRESS_WAIT_MS);
        stopWaiting.unref?.();
        teardown.push(() => clearTimeout(stopWaiting));
      };
      attachCto();
      // The claim can bring the CTO here (its old folder was deleted): then it starts now.
      void link?.claimCtoFolder(projectScoutId, scoutRegistryProjectId).then(attachCto).catch((error: unknown) => {
        logger.warn("bots.cto_folder_claim_failed", { error: error instanceof Error ? error.message : String(error) });
      });
    }
    // A new CLI session that names no account starts where a new chat would.
    const chatServiceForCliAccounts = agentChatService;
    if (chatServiceForCliAccounts) {
      ptyService.setNewCliSessionAccountPicker((provider, modelId) =>
        chatServiceForCliAccounts.pickNewCliSessionAccount(provider, modelId));
      // A CLI that moved to another machine is not started here again.
      ptyService.setMovedAwayCliLock((sessionId) => chatServiceForCliAccounts.getCliMoveLock(sessionId));
    }
    applyFastModePolicyRef = () => agentChatService?.applyFastModePolicy();
    // "Pause all scheduled work" is one switch for the account: another
    // computer, or another project here, can turn it on or off.
    const pauseSettings = accountSettingsStore ?? computerSettings;
    if (pauseSettings) {
      let pausedSeen: boolean | null = null;
      const followScheduledWorkPause = (): void => {
        try {
          const paused = projectConfigService.get().effective.ai?.chat?.scheduledWorkPaused === true;
          if (paused === pausedSeen) return;
          pausedSeen = paused;
          void agentChatService?.refreshScheduledWork().catch(() => {});
        } catch (error) {
          logger.warn("agent_chat.scheduled_work_pause_read_failed", { error: error instanceof Error ? error.name : "unknown" });
        }
      };
      teardown.push(pauseSettings.startPeriodicSync(undefined, followScheduledWorkPause));
      teardown.push(pauseSettings.onLocalChange((_scope, key) => {
        // After the save that wrote it has finished.
        if (key === "ai.chat.scheduledWorkPaused") setImmediate(followScheduledWorkPause);
      }));
      // A switch made in this project's file while signed out was not seen here.
      teardown.push(accountAuthService.onSignedIn(() => {
        pausedSeen = null;
        followScheduledWorkPause();
      }));
    }
    teardown.push(() => {
      agentChatService?.forceDisposeAll?.();
      // The Pi workers just stopped may still be saving a refreshed sign-in,
      // and on Windows they die with this brain. Bounded (inside the step's
      // cap), and immediate when none is. The same goes for the last lines of
      // each chat, which the dispose above only started to save.
      return Promise.all([flushAllQueuedTranscriptWrites(), waitForPiSdkCredentialWrites()]).then(() => undefined);
    });
    // The brain's one sign-in sync (P5) reaches this runtime's chats and its
    // clients through these: idle processes end on a changed sign-in, and
    // Settings hears the change.
    const chatServiceForLogins = agentChatService;
    teardown.push(registerProviderLoginRuntime({
      restartProviderRuntimesWhenIdle: (provider, options) => {
        chatServiceForLogins?.restartProviderRuntimesWhenIdle(provider, options);
      },
      countInUse: (provider, instanceIds) => {
        const chats = chatServiceForLogins?.countTurnsOfProvider(provider, instanceIds) ?? 0;
        // A terminal names no account here, so it counts only for the provider's own login.
        const toolType = instanceIds ? null : LAUNCH_PROFILE_TOOL_TYPE[provider as LaunchProfile];
        const terminals = toolType ? sessionService.list({ limit: null, openOnly: true, toolTypes: [toolType] }).filter((row) => Boolean(row.ptyId)) : [];
        return chats + terminals.length;
      },
      notifyChanged: () => {
        pushEvent("runtime", { type: "provider_logins_changed" });
        // The phone hears it too: an open sign-ins card reads again at once.
        syncService?.notifyProviderLoginsChanged();
      },
    }));
    // The account's project list changed on this brain: the desktop and the
    // sync clients read it again (a new copy joins an open tab).
    teardown.push(onAccountProjectListChanged(() => {
      pushEvent("runtime", { type: "account_projects_changed" });
      syncService?.notifyAccountProjectsChanged();
    }));
    if (resolvedArgs.chatRuntime === "agent" && agentChatService) {
      const settleNudgeSweep = createSettleNudgeSweep({
        sessionService,
        agentChatService,
        jevService,
        isEnabled: () => jevEnabled(projectConfigService.get().effective.ai?.chat, "settle_nudge"),
        logger,
      });
      settleNudgeSweep.start();
      teardown.push(() => settleNudgeSweep.dispose());
    }
    // The broker judges an attached video against the chat's turn start.
    computerUseArtifactBrokerService.setChatTurnStartResolver(
      (sessionId) => agentChatService?.getTurnStartedAt?.(sessionId) ?? null,
    );
    computerUseArtifactBrokerService.setChatTurnIdResolver(
      (sessionId) => agentChatService?.getTurnId?.(sessionId) ?? null,
    );
    bindIosSimulatorReleaseOnChatEnd({
      agentChatService,
      iosSimulatorService,
      logger,
    });
    // A chat that ends must drop its Mac Desktop input lease; otherwise the
    // lane stays un-drivable until the lease TTL lapses.
    bindDeviceReleaseOnChatEnd({
      agentChatService,
      device: macDesktopService
        ? { releaseIfOwnedBy: (sessionId: string) => macDesktopService.releaseIfOwnedBy(sessionId) }
        : null,
      logEvent: "mac_desktop.release_on_chat_end_failed",
      logger,
    });
    // A chat that ends releases the App Control session it owns: ADE quits
    // the app it launched and detaches one it only attached to.
    bindDeviceReleaseOnChatEnd({
      agentChatService,
      device: appControlService
        ? { releaseIfOwnedBy: (sessionId: string) => appControlService.stopForChat(sessionId) }
        : null,
      logEvent: "app_control.release_on_chat_end_failed",
      logger,
    });
    // A chat that ends stops the Android recordings it started (filed as
    // proof) and passes its emulator leases to the next in line.
    bindDeviceReleaseOnChatEnd({
      agentChatService,
      device: androidEmulatorService,
      logEvent: "android_emulator.release_on_chat_end_failed",
      logger,
    });
    // An archived or deleted chat takes its temporary secret files with it.
    // Getting the store also sweeps files an earlier run left past their time.
    bindDeviceReleaseOnChatEnd({
      agentChatService,
      device: agentChatService
        ? { releaseIfOwnedBy: async (sessionId: string) => machineSecretTempFiles(logger).removeForChat(sessionId) }
        : null,
      logEvent: "project_secret.temp_files_chat_end_failed",
      logger,
    });
    // Startup sweep: one directory read; arms a timer only while a file exists.
    if (agentChatService) machineSecretTempFiles(logger);
    if (agentChatService) {
      laneTeardownDeps.agentChatService = {
        countActiveForLane: (laneId) => agentChatService.countActiveForLane(laneId),
        listArchivedWorkingChats: agentChatService.listArchivedWorkingChats,
        persistChatRecordsForLane: (laneId) => agentChatService.persistChatRecordsForLane(laneId),
        disposeForLane: (laneId, options) => agentChatService.disposeForLane(laneId, options),
        releaseDeletingChats: (laneId) => agentChatService.releaseDeletingChats(laneId),
        releaseRemoteWorkForLane: (laneId, ended) => agentChatService.releaseRemoteWorkForLane(laneId, ended),
      };
      lateSettle.bind(createSettleWiring({
        agentChatService,
        logger,
        analytics: productAnalyticsService ?? null,
        // The brain is the non-GUI runtime surface, matching its other analytics.
        surface: "api",
      }));
    }
    if (resolvedArgs.chatRuntime === "agent" && !agentChatService) {
      throw new Error("Agent chat runtime was requested but the agent chat service was not initialized.");
    }
    const chatLaunchService = agentChatService
      ? createChatLaunchService({
        launchesDir: path.join(paths.cacheDir, "chat-launches"),
        logger,
        laneService,
        projectRoot,
        agentChatService,
        // An ADE Cloud lane from a PR's branch is linked to the PR here, on its own computer.
        linkPullRequest: async ({ laneId, prUrlOrNumber }) => {
          if (!prServiceRef) throw new Error("this project has no GitHub connection here");
          return await prServiceRef.linkToLane({ laneId, prUrlOrNumber });
        },
        fetchStartBranch: (fetchArgs) => fetchLaneStartBranch({ ...fetchArgs, laneService, gitService }),
        resolveCommit: (ref) => resolveGitCommit(ref, projectRoot),
        resolveChatCreate: (create) => resolveChatCreateModel(agentChatService, create),
        planEnvironment: (requestedTemplateId) => {
          const effective = projectConfigService.getEffective();
          const requested = requestedTemplateId?.trim() || null;
          const templateId = requested || laneTemplateService.getDefaultTemplateId();
          const template = templateId ? laneTemplateService.getTemplate(templateId) : null;
          // An explicitly requested template that no longer resolves must fail
          // the launch, not silently run without it. A stale DEFAULT template
          // still degrades quietly as before.
          if (requested && !template) {
            throw new Error(`The selected lane template no longer exists: ${requested}`);
          }
          return planNewLaneEnvironment({
            laneEnvInit: effective.laneEnvInit ?? null,
            laneOverlayPolicies: effective.laneOverlayPolicies ?? null,
            defaultTemplate: template,
          });
        },
        runEnvironment: ({ laneId, templateId }) =>
          runLaneEnvironmentSetup(
            {
              laneService,
              projectConfigService,
              portAllocationService,
              laneEnvironmentService,
              laneTemplateService,
            },
            { laneId, templateId },
          ),
        onEnvironmentEvent: (listener) => laneEnvironmentService.onEvent(listener),
        abortEnvironment: ({ laneId, worktreePath }) => {
          laneEnvironmentService.abortLaneEnvironment(laneId, worktreePath);
        },
        ...(typeof args !== "string" && args.laneSetupDisk ? { environmentDisk: args.laneSetupDisk } : {}),
        emit: (event) => pushEvent("runtime", { type: "chat_launch_event", event }),
        onOutcome: ({ outcome, provider }) => captureNewLaneLaunchAnalytics({
          analytics: productAnalyticsService,
          surface: "api",
          outcome,
          provider,
        }),
      })
      : null;
    if (chatLaunchService) teardown.push(() => chatLaunchService.dispose());
    // Automations are unattended work the machine's own ADE schedules and owns.
    // An embedded runtime runs inside somebody else's process on somebody
    // else's lifecycle, so it must not start rules, fire ingress dispatches, or
    // compete with the real brain for them. The ingress service itself still
    // builds (it is the shared webhook plumbing and no-ops without rules).
    const automationFeatureEnabled = !embeddedRuntime && automationsEnabledForHeadlessRuntime();
    const automationService = automationFeatureEnabled
      ? createAutomationService({
        db,
        logger,
        projectId,
        projectRoot,
        laneService,
        projectConfigService,
        conflictService,
        testService,
        agentChatService: agentChatService ?? undefined,
        prService: headlessLinearServices.prService,
        onEvent: (event) => pushEvent("runtime", { ...event, source: "automations" }),
        onRunOnChanged: () => captureAutomationRunOnChangedAnalytics({ analytics: productAnalyticsService, surface: "api" }),
        // Read when a rule is listed, after both secret services exist.
        secretAvailable: (ref) => {
          try {
            if (ref.projectSecret) return Boolean(projectSecretService.get({ name: ref.projectSecret }).value);
            if (ref.secretRef) return Boolean(automationSecretService.getSecret(ref.secretRef));
          } catch {
            return false;
          }
          return true;
        },
      })
      : null;
    automationServiceRef = automationService;
    laneAutomationsRef.current = automationService;
    if (automationService) {
      // A rule edited, added, deleted or re-homed on another computer reaches
      // this one through the account store; reschedule and tell the editor.
      // The account's rows and `.ade/local.yaml` together: a move that only
      // drops a file copy changes which rules run here without touching the account.
      const automationRulesFingerprint = () =>
        `${projectConfigService.accountAutomationRulesFingerprint() ?? ""}|${projectConfigService.get().trust.localHash}`;
      let lastAccountRules = automationRulesFingerprint();
      onAccountAutomationRulesChangedRef = () => {
        const next = automationRulesFingerprint();
        if (next === lastAccountRules) return;
        lastAccountRules = next;
        try {
          automationService.syncFromConfig();
        } catch (error) {
          logger.warn("automations.account_rules_resync_failed", {
            error: error instanceof Error ? error.message : String(error),
          });
        }
        pushEvent("runtime", { type: "runs-updated", source: "automations" });
      };
    }
    if (automationService) {
      // ADE Cloud as a rule's home (C9): this brain sends the server the rules
      // homed there, after every account sync; never on a timer.
      const readOrigin = createCachedProjectOriginReader(projectRoot);
      const registrar = createAutomationCloudRegistrar({
        listCloudHomes: () => projectConfigService.cloudHomedAutomationRules(),
        compile: (ruleId) => {
          const origin = readOrigin();
          if (!origin) return { problem: "This project has no GitHub remote." };
          const compiled = automationService.cloudHomeSpec(ruleId, origin);
          if (!("spec" in compiled)) return compiled;
          // Runs are made on this ADE's update track (the machine's saved one, else this build's).
          const track = resolveCloudUpdateTrack(process.env.ADE_CLI_VERSION?.trim() || BUNDLED_ADE_VERSION || null);
          return { spec: { ...compiled.spec, channel: track } };
        },
        api: () => {
          const baseUrl = getSharedAccountDirectoryBaseUrl({ projectRoots: () => [projectRoot] });
          if (!baseUrl || !accountAuthService.getStatus().signedIn) return null;
          return createCloudApiClient({ baseUrl, accessToken: async (options) => (await getAccountAccessToken(options).catch(() => null)) ?? null });
        },
        setHookForward: async (hookId, forward) => {
          const token = await getAccountAccessToken().catch(() => null);
          if (!token) throw new Error(`Sign in to ${BRAND.NAME} to point this webhook at ${BRAND.CLOUD_NAME}.`);
          const response = await fetch(`${resolveWebhookRelayBaseUrl(db)}/hooks/forward`, {
            method: "POST",
            headers: { "content-type": "application/json", [ACCOUNT_RELAY_TOKEN_HEADER]: token },
            body: JSON.stringify({ hookId, forward }),
            signal: AbortSignal.timeout(15_000),
          });
          // A hook already gone (retired with its rule) forwards nowhere.
          if (!response.ok && !(response.status === 404 && forward === null)) {
            throw new Error(`${BRAND.NAME}'s webhook relay answered HTTP ${response.status}.`);
          }
        },
        origin: () => readOrigin(),
        onStateChanged: () => automationService.noteCloudHomeStateChanged(),
        logger,
      });
      cloudAutomationRegistrarRef = registrar;
      automationService.setCloudHome({ stateFor: (ruleId) => registrar.stateFor(ruleId), runNow: (rule) => registrar.runNow(rule) });
      teardown.push(automationService.onRuleDeleted((rule) => void registrar.forget(rule)));
      // The server reads the agent limits when a rule is registered: a change of
      // them (on any computer) sends the cloud rules again, so it takes effect.
      if (accountVaultStore) {
        const vault = accountVaultStore;
        let limitsSeen: string | null | undefined;
        teardown.push(vault.startPeriodicSync(undefined, (status) => {
          if (status !== "ready") return;
          const limits = vault.get(ACCOUNT_SCOPE_ALL, "integration", CLOUD_AGENT_LIMITS_VAULT_KEY);
          if (limitsSeen !== undefined && limits !== limitsSeen) {
            logger.info("automations.cloud_home_limits_changed", {});
            void registrar.resendAll();
          }
          limitsSeen = limits;
        }));
      }
      void registrar.reconcile();
      teardown.push(() => registrar.dispose());
    }
    teardown.push(() => automationService?.dispose());
    const automationSecretService = createAutomationSecretService({
      adeDir: paths.adeDir,
      logger,
    });
    // The ingress runs even when the automations feature is unavailable: its
    // GitHub relay poll feeds prService.ingestGithubWebhook, which is how
    // webhook-driven PR state updates reach installed (non-source) runtimes.
    // Automation rule dispatch stays gated on automationService being present.
    // The PR poller is constructed below; bind it before starting ingress so
    // webhook deliveries can schedule targeted PR reconciliation immediately.
    let prPollingServiceForIngress: { reconcilePrs: (prIds: string[], options?: { late: true }) => void } | null = null;
    const automationIngressService = createAutomationIngressService({
      logger,
      automationService,
      prService: headlessLinearServices.prService,
      onPrStateIngested: (prIds, options) => prPollingServiceForIngress?.reconcilePrs(prIds, options),
      // The brain runs no GitHub poller, so the relay is what starts `github.*` rules.
      relayDispatchesTypedGithubEvents: true,
      secretService: automationSecretService,
      githubService: headlessLinearServices.githubService,
      getAccountAccessToken,
      subscribeToSignIn: (listener) => accountAuthService.onSignedIn(listener),
      // Only the rules this computer runs; another computer polls for its own.
      listRules: () => (automationService ? (projectConfigService.get().effective.automations ?? []).filter((rule) => rule.runsHere !== false) : []),
      ingressCursorStore: createKvIngressCursorStore(db),
      webhooks: {
        db,
        projectId,
        readSecret: (name) => {
          try {
            return projectSecretService.get({ name }).value;
          } catch {
            return null;
          }
        },
      },
      // 30s halves worst-case webhook latency. Each poll is one request to our
      // own relay worker (no GitHub data cost); the service floors at 30s.
      pollIntervalMs: 30_000,
    });
    teardown.push(() => automationIngressService?.dispose());
    const headlessLinearAccessToken = createLinearAccessTokenGetter(headlessLinearServices.linearCredentialService);
    const agentChat = agentChatService;
    linearAgentRuntime = automationService && agentChat
      ? createLinearAgentRuntime({
        db,
        logger,
        automationService,
        getLinearAccessToken: headlessLinearAccessToken,
        getAccountAccessToken,
        getAccountId: () => accountAuthService.getStatus().userId ?? null,
        getMachineId: readSyncDeviceId,
        projectId,
        linkOwnership: () => localLinkOwnership(projectRoot, { logger }),
        chat: {
          sendMessage: (args) => agentChat.sendMessage(args, { routeActiveToSteer: true }),
          interrupt: (args) => agentChat.interrupt(args),
          // A headless embedder has no composer to hand a plan to a new chat
          // from, so the answer is only ever "implement here".
          respondToInput: async (args) => {
            await agentChat.respondToInput(args);
          },
          getAvailableModels: (args) => agentChat.getAvailableModels(args),
        },
        laneService,
        fetchIssue: (issueId) => headlessLinearServices.linearClient.fetchIssueById(issueId),
      })
      : null;
    teardown.push(() => linearAgentRuntime?.dispose());
    // Linear inbox items about a lane's issue raise "needs you" on that lane.
    // Skipped in an embedded runtime: the real brain owns attention.
    const linearInboxAttention = embeddedRuntime
      ? null
      : createLinearInboxAttentionService({
        logger,
        kv: db,
        isLinearConnected: () => headlessLinearServices.linearCredentialService.getStatus().tokenStored === true,
        listNotifications: () => headlessLinearServices.linearClient.listNotifications({ first: 50 }),
        listLanes: () => laneService.list({ includeArchived: false }),
        latestSessionInLane: (laneId) => sessionService.list({ laneId, limit: 1 })[0]?.id ?? null,
        requestAttention: (sessionId, message) => {
          sessionService.requestAttention(sessionId, message, "linear");
        },
      });
    linearInboxAttention?.start();
    // A PR for a Linear issue carries the lane's proof onto the issue.
    const postLinearProof = createLinearProofPoster({
      logger,
      kv: db,
      listLaneProof: (laneId) => computerUseArtifactBrokerService.listArtifacts({ owner: { kind: "lane", id: laneId } }),
      resolveFilePath: (artifact) => computerUseArtifactBrokerService.resolveArtifactFilePath(artifact),
      uploadAttachment: (args) => headlessLinearServices.linearClient.uploadAttachment(args),
      createComment: (issueId, body) => headlessLinearServices.linearClient.createComment(issueId, body),
    });
    headlessLinearServices.prService.setLinearPrPublishedHandler(async ({ lane, issueIds, prNumber, githubUrl }) => {
      await postLinearProof({ laneId: lane.id, laneName: lane.name, issueIds, prNumber, githubUrl });
    });
    teardown.push(() => linearInboxAttention?.stop());
    if (linearAgentRuntime) {
      const agentRelay = linearAgentRuntime.relay;
      linearOAuthService.setAgentTokenHandler(async (token) => {
        await agentRelay.install(token);
      });
      // Joining the member map is what routes a person's own delegations to
      // their own machines. Only a personal OAuth sign-in joins on its own (an
      // API key may be shared), and it never takes over a mapping that routes
      // to another ADE account; Settings asks before it does that.
      if (headlessLinearServices.linearCredentialService.getStatus().authMode === "oauth") {
        void agentRelay.registerMember().catch(() => {});
      }
    }
    const linearIngressService = automationService
      ? createLinearIngressService({
        db,
        projectId,
        credentialStore: new EncryptedFileCredentialStore({
          secretsDir: path.join(paths.adeDir, "secrets"),
          projectRoot,
        }),
        getLinearClient: () => headlessLinearServices.linearClient,
        getLinearAccessToken: headlessLinearAccessToken,
        getAccountAccessToken,
        cursorStore: createKvIngressCursorStore(db),
        hasEnabledLinearRules: () => automationService?.hasEnabledLinearRules() ?? false,
        getAgentSubscribeTarget: () => linearAgentRuntime?.relay.subscribeTarget() ?? Promise.resolve(null),
        // Linear-linked lanes stay in step with Linear even with no rules.
        wantsLinearEvents: () => {
          try {
            return laneService.hasLinearLinkedLanes();
          } catch {
            return false;
          }
        },
        isAdeAppConnection: () => {
          const credentials = headlessLinearServices.linearCredentialService;
          return credentials.getStatus().authMode === "oauth"
            && credentials.getOAuthClientSource() === "ade-app";
        },
        dispatch: async (record) => {
          const issuePatch = linearIssuePatchFromEvent(record);
          if (issuePatch) {
            try {
              laneService.refreshLinearIssueSnapshots(issuePatch);
            } catch (error) {
              logger.warn("linear.lane_snapshot_refresh_failed", { eventId: record.eventId, error: error instanceof Error ? error.message : String(error) });
            }
          }
          if (!automationService) return;
          linearAgentRuntime?.dispatch(record);
          // Rule dispatch is awaited so the relay cursor only advances once
          // every trigger for the delivery has been handed to the engine; a
          // failing rule logs and never wedges polling.
          await Promise.all(buildLinearAutomationDispatches(record).map((dispatch) =>
            automationService!.dispatchIngressTrigger(dispatch).catch((error) => {
              logger.warn("automations.linear_relay_dispatch_failed", {
                eventId: record.eventId,
                error: error instanceof Error ? error.message : String(error),
              });
            }),
          ));
        },
        logger,
      })
      : null;
    teardown.push(() => linearIngressService?.stop());
    if (linearIngressService) {
      // Availability keys off configuration, not the enabled-rule-dependent
      // status.state ("disabled" while no Linear rule is enabled would make
      // enabling the first Linear rule impossible).
      automationService?.setLinearIngressAvailable(() => {
        const status = linearIngressService.getStatus();
        // App-connected workspaces are available before first setup: events
        // already reach the relay, and enabling the first linear.* rule is
        // what triggers the self-configuring poll.
        return Boolean(status.appManaged || (status.webhookId && status.organizationId && !status.lastError));
      });
      linearIngressService.start();
    }
    const cursorCloudIngressService = createCursorCloudIngressService({
      db,
      projectId,
      credentialStore: openCursorCloudCredentialStore(projectRoot),
      // Only a project with an enabled cursor.* rule polls the relay.
      wantsEvents: () => automationService?.hasEnabledCursorCloudRules() ?? false,
      getAccountAccessToken,
      cursorStore: createKvIngressCursorStore(db),
      dispatch: async (record) => {
        await agentChatService?.handleCursorCloudStatusChange(record).catch((error: unknown) => {
          logger.warn("agent_chat.cursor_cloud_status_change_failed", {
            eventId: record.eventId,
            agentId: record.agentId,
            error: error instanceof Error ? error.message : String(error),
          });
        });
        if (!automationService) return;
        await Promise.all(buildCursorCloudAutomationDispatches(record).map((dispatch) =>
          automationService.dispatchIngressTrigger(dispatch).catch((error) => {
            logger.warn("automations.cursor_cloud_relay_dispatch_failed", {
              eventId: record.eventId,
              error: error instanceof Error ? error.message : String(error),
            });
          }),
        ));
      },
      logger,
    });
    automationService?.setCursorCloudIngressAvailable(() => {
      // Unconfigured counts as available: enabling the first cursor.* rule is
      // what starts the self-configuring poll, so gating on "ready" would make
      // that first rule impossible to enable.
      const status = cursorCloudIngressService.getStatus();
      return status.state !== "error" || Boolean(status.webhookId);
    });
    teardown.push(() => cursorCloudIngressService.stop());
    cursorCloudIngressService.start();
    const cursorCloudFleetService = createCursorCloudFleetService({
      projectRoot,
      logger,
      listCursorCloudAgents: (args) => aiIntegrationService.listCursorCloudAgents(args),
      listCursorCloudRuns: async (args) => {
        const result = await aiIntegrationService.listCursorCloudRuns(args);
        return { items: result.items as Array<Record<string, unknown>> };
      },
      laneService: {
        list: (args) => laneService.list(args),
        importBranch: (args) => laneService.importBranch(args),
      },
      listCursorCloudSessionLinks: async () => {
        if (!agentChatService) throw new Error("Agent chat service not available.");
        const sessions = await agentChatService.listSessions(undefined, { includeArchived: true });
        return sessions
          .filter((session) => Boolean(session.cursorCloudAgentId))
          .sort((a, b) => Date.parse(b.lastActivityAt) - Date.parse(a.lastActivityAt))
          .map((session) => ({
            sessionId: session.sessionId,
            agentId: session.cursorCloudAgentId ?? "",
            laneId: session.laneId,
            title: session.title ?? null,
          }))
          .filter((link) => link.agentId.length > 0);
      },
      openCursorCloudChat: (args) => {
        if (!agentChatService) throw new Error("Agent chat service not available.");
        return agentChatService.openCursorCloudChat(args);
      },
      cancelCursorCloudRun: (args) => {
        if (!agentChatService) throw new Error("Agent chat service not available.");
        return agentChatService.cancelCursorCloudRun(args);
      },
      getCursorCloudAgent: (agentId) => aiIntegrationService.getCursorCloudAgent(agentId),
      getIngressStatus: () => {
        const status = cursorCloudIngressService.getStatus();
        return { state: status.state, lastEventAt: status.lastEventAt };
      },
    });
    const cloudAgentsService = createCloudAgentsServiceFromHost({
      projectRoot,
      logger,
      laneService,
      getAgentChatService: () => agentChatService ?? null,
      cursorFleet: cursorCloudFleetService,
      archiveCursorAgent: (agentId) => aiIntegrationService.archiveCursorCloudAgent(agentId),
      unarchiveCursorAgent: (agentId) => aiIntegrationService.unarchiveCursorCloudAgent(agentId),
      cursorCreateRun: (args) => aiIntegrationService.createCursorCloudRun({ ...args, workOnCurrentBranch: true }),
      resolveDevinBinary: resolveDevinCloudBinary,
    });
    const configReloadService = createConfigReloadService({
      paths: {
        sharedPath: adeProjectService.paths.sharedConfigPath,
        localPath: adeProjectService.paths.localConfigPath,
        secretPath: adeProjectService.paths.secretConfigPath,
      },
      projectConfigService,
      adeProjectService,
      automationService,
      logger,
      onEvent: (event) => pushEvent("runtime", { type: "project_state_event", event }),
    });
    // Registered before the start: the start is detached, so a failure elsewhere
    // must still be able to stop a reload that is only now settling.
    teardown.push(() => {
      void configReloadService.dispose().catch(() => {});
    });
    void configReloadService.start().catch((error) => {
      logger.warn("project.config_reload_start_failed", {
        error: error instanceof Error ? error.message : String(error),
      });
    });
    const automationPlannerService = automationFeatureEnabled && automationService
      ? createAutomationPlannerService({
        logger,
        projectRoot,
        projectConfigService,
        laneService,
        automationService,
      })
      : null;

    // PR event fan-out.
    // Fan-out for the push publisher: PR lifecycle/status notifications are
    // bridged here so the publisher never has to poll GitHub itself. Populated
    // by pushPublisherService.start() (declared below), so it stays empty and inert
    // when push publishing is not running.
    const pushPrNotificationSubscribers = new Set<(notification: PushPrNotification) => void>();
    // `syncService` is the outer declaration next to `hasSyncPeers`: a second
    // `let` here once shadowed it, so the compaction gate's closure read a
    // variable nothing ever assigned and reported "peers exist" forever — CRR
    // history was never compacted, even with no paired device.
    const emitPrEvent = (event: PrEventPayload): void => {
      pushEvent("runtime", { type: "pr_event", event });
      notePrEventForMcp(mcpProjectId, event);
      if (event.type === "pr-chat-watch-changed") agentChatService?.notifyPrWatchChanged(event.sessionId);
      if (event.type === "prs-updated") {
        syncService?.notifyPrsUpdated();
        accountLanesRef.note?.();
        // Closes work linked to a PR that merged or closed. Never rejects.
        void ctoMemoryService.reconcileLinkedWork();
      }
      if (event.type === "pr-notification" && pushPrNotificationSubscribers.size > 0) {
        const notification: PushPrNotification = {
          kind: event.kind,
          prId: event.prId,
          prNumber: event.prNumber,
          prTitle: event.prTitle ?? null,
          laneId: event.laneId ?? null,
          repoOwner: event.repoOwner ?? null,
          repoName: event.repoName ?? null,
        };
        for (const subscriber of pushPrNotificationSubscribers) {
          try {
            subscriber(notification);
          } catch {
            // ignore subscriber failures
          }
        }
      }
    };
    const prMergeAutoSettlementService = createPrMergeAutoSettlementService({
      db,
      projectId,
      sessionService,
      emitEvent: emitPrEvent,
      logger,
      getChatLiveness: agentChatService ? chatLivenessReader(agentChatService) : undefined,
    });

    const chatForSettledRelease = agentChatService;
    const settledLaneRelease = createSettledLaneReleaseService({
      db,
      logger,
      listSessions: () => sessionService.list({ limit: 2000 }),
      listLaneSessions: (laneId) => sessionService.list({ laneId, limit: null, includeArchived: false }),
      notify: (notice) => chatForSettledRelease?.recordSystemNotice?.(notice),
      onReleased: () => captureFeatureUsedAnalytics({
        analytics: productAnalyticsService,
        surface: "api",
        feature: "work",
        action: "settled_lane_released",
        outcome: "completed",
        automatic: true,
      }),
      ...createSettledLaneReleaseActions({
        devServers: devServerRegistry,
        scanDevServers: () => devServerWatcher?.refresh() ?? Promise.resolve(),
        iosSimulatorService,
        androidEmulatorService,
        macDesktopService,
        logger,
      }),
    });
    teardown.push(() => settledLaneRelease.dispose());

    // PR Watch / Ship: wakes a chat on this brain when its watched PR changes.
    const chatForPrWatch = agentChatService;
    const prWatchService = chatForPrWatch
      ? createPrWatchService({
        logger,
        prService: headlessLinearServices.prService,
        sessionService,
        messageSession: (args) => chatForPrWatch.messageSession(args),
        getChatLiveness: chatLivenessReader(chatForPrWatch),
        emitPrEvent,
        getGithubBackgroundPauseUntilMs: () =>
          headlessLinearServices.githubService.getBackgroundRequestPauseUntilMs(),
      })
      : null;
    if (prWatchService) teardown.push(() => prWatchService.dispose());

    // Terminal watch: wakes a chat on this brain when one of its terminals prints.
    const chatForTerminalWatch = agentChatService;
    const terminalWatchService = chatForTerminalWatch
      ? createTerminalWatchService({
        logger,
        ptyService,
        sessionService,
        messageSession: (args) => chatForTerminalWatch.messageSession(args),
        getChatLiveness: chatLivenessReader(chatForTerminalWatch),
        // The headless chat stand-in (no agent chat runtime) has no move locks.
        isChatMovedAway: (sessionId) => Boolean(chatForTerminalWatch.getCrossMachineMoveLock?.(sessionId, "terminal_watch")),
      })
      : null;
    if (terminalWatchService) teardown.push(() => terminalWatchService.dispose());

    // A chat's own `gh pr create` / `gh pr merge` links that PR to the chat.
    // The lightweight no-agent chat stub exposes no event subscription; only
    // wire the watcher when the service really can deliver events.
    if (typeof agentChatService?.subscribeToEvents === "function") {
      const chatForShellLinks = agentChatService;
      const prShellLinkWatcher = createPrShellLinkWatcher({
        logger,
        subscribeToEvents: (callback) => chatForShellLinks.subscribeToEvents(callback),
        linkShellPrAction: (args) => headlessLinearServices.prService.linkShellPrAction(args),
        repairShellPrBody: shellPrBodyRepairVia({ prService: headlessLinearServices.prService, proof: computerUseArtifactBrokerService }),
      });
      // Registered before the start: a throw from start() still unsubscribes.
      teardown.push(() => prShellLinkWatcher.dispose());
      prShellLinkWatcher.start();
    }

    // GitHub polling fallback. Runtime-bound desktop windows route PR reads to
    // this daemon instead of the desktop main process, so the daemon must own
    // the background polling loop that emits `prs-updated` — otherwise PR state
    // only refreshes when a surface happens to issue a direct read.
    const prPollingService = createPrPollingService({
      logger,
      prService: headlessLinearServices.prService,
      projectConfigService,
      db,
      isGithubRelayHealthy: () => automationIngressService.isGithubRelayHealthy(),
      getGithubBackgroundPauseUntilMs: () =>
        headlessLinearServices.githubService.getBackgroundRequestPauseUntilMs(),
      onEvent: emitPrEvent,
      onPullRequestsSnapshot: (snapshot) =>
        prMergeAutoSettlementService.processSnapshot(snapshot),
      onPullRequestsChanged: async ({ prs, changedPrs, changes, polledAt }) => {
        // After this poll's notifications: ADE MCP Events tell the changes they left out.
        notePrChangesForMcp(mcpProjectId, polledAt, changes);
        if (changedPrs.length > 0) {
          // Poll results must not start another hot-refresh window; doing so
          // turns active CI into an unbounded high-frequency GitHub API loop.
          for (const pr of changedPrs) searchServiceHolder.current?.notifyPrChanged(pr.id);
        }
        for (const { pr, previousState, previousChecksStatus, previousReviewStatus, checksFailureAnnounced } of changes) {
          automationService?.onPullRequestChanged?.({
            pr,
            previousState,
            previousChecksStatus,
            previousReviewStatus,
            checksFailureAnnounced,
          });
        }
        prWatchService?.onPullRequestsChanged(changes.map((change) => change.pr.id));
        await emitRuntimePrCardsForChanges({
          changes,
          dataSource: headlessLinearServices.prService,
          chat: agentChatService,
          logger,
          relatedPrs: prs,
        });
      },
    });
    teardown.push(() => prPollingService.dispose());
    prPollingService.start();
    prWatchService?.start();
    prPollingServiceForIngress = prPollingService;
    prPollingServiceForHotRefresh = prPollingService;
    void automationIngressService.start().catch((error) => {
      logger.warn("automations.ingress_start_failed", {
        error: error instanceof Error ? error.message : String(error),
      });
    });
    // A repaired or removed GitHub App credential ends the relay's auth-pending
    // cooldown at once, the way the desktop app's `onAppUserAuthChanged` does.
    // The brain has no such callback — the credential is written by whichever
    // process ran the device flow — so it watches the shared machine file
    // instead. Best-effort: a store with no watcher leaves the behaviour as it
    // was, and the cooldown expires on its own after five minutes.
    //
    // Installed AFTER `start()`, which marks the service started synchronously: a
    // credential change during startup would otherwise poll the relay through a
    // service that has not started, and the poll `start()` runs supersedes it.
    stopCredentialWatch = watchCredentialsForRelayRepair({
      logger,
      pollNow: () => automationIngressService.pollNow(),
    });
    teardown.push(() => stopCredentialWatch?.());

    // Brain → Cloudflare push relay publisher. Owns push registration (from the
    // paired phone via `push.*` sync commands) and fans agent/PR state transitions
    // out as APNs alerts + the aggregate "agent-runs" Live Activity. Machine-level
    // identity lives next to the sync pairing secrets under ~/.ade/secrets.
    // One machine-level publisher shared by every project scope (keyed by the
    // push-identity file), so a run in one project doesn't clobber the phone's
    // single "agent-runs" Live Activity for another. Each scope wires its own
    // chat/pty/PR signals via attachSources; the aggregate merges runs across all.
    // This is also the canonical account-directory identity used to route an
    // Attention click back to this exact machine, even when another machine has
    // a project at the same path.
    const { createSyncCloudRelayStore } = await import("./services/sync/syncCloudRelayStore");
    const { resolveDeviceDisplayName } = await import("./services/sync/deviceRegistryService");
    const cloudRelayFilePath = path.join(
      syncRuntimeOptions?.phonePairingStateDir ?? resolveMachineAdeLayout().secretsDir,
      "sync-cloud-relay.json",
    );
    const cloudRelayStore = createSyncCloudRelayStore({ filePath: cloudRelayFilePath });
    const pushPublisherService = getSharedPushPublisherService(pushRelayFilePath, () => {
      const store = createPushRegistrationStore({ filePath: pushRelayFilePath, logger });
      return {
        logger,
        store,
        relayClient: createPushRelayClient({
          store,
          logger,
          getAccountAccessToken,
          getAccountUserId: () => {
            const status = accountAuthService.getStatus();
            return status.signedIn ? status.userId?.trim() || null : null;
          },
        }),
        // The name the user actually recognizes — the macOS ComputerName ("Arul's
        // Mac Studio"), same as the sync device registry publishes. `os.hostname()`
        // is the network hostname ("Mac.lan"), and Activity showing that made the
        // machine look like a different one from the one in the sync UI. Passed as
        // a getter, not a value: `resolveDeviceDisplayName` answers with the
        // hostname fallback synchronously and swaps in the ComputerName when its
        // async probe lands, so a value captured here would latch the fallback for
        // the life of the brain. Off darwin it resolves to `os.hostname()` anyway,
        // so Windows/Linux keep exactly the name they publish today.
        machineName: () => resolveDeviceDisplayName(),
        getAccountOwnerId: () => {
          const status = accountAuthService.getStatus();
          return status.signedIn ? status.userId?.trim() || null : null;
        },
        getAccountMachineIdentity: () => {
          const { machineKey } = cloudRelayStore.getMachineIdentity();
          return { machineKey, deviceId: readSyncDeviceId() };
        },
        activityRosterProvider: syncRuntimeOptions?.activityRosterProvider,
      };
    });
    pushPublisherService.setActivityRosterProvider(
      syncRuntimeOptions?.activityRosterProvider ?? null,
    );

    // The lifecycle performs the first vault pull before it allows the
    // receipt-backed migration to inspect local credentials.
    await accountRuntimeLifecycle.initialize();
    const detachPushSources = publishPushEvents
      ? pushPublisherService.attachSources(projectId, {
        // The lightweight no-agent headless chat stub intentionally exposes
        // only its request/response surface. Do not treat it as an event
        // source unless it implements the full subscription contract.
        agentChatService: typeof agentChatService?.subscribeToEvents === "function"
          ? agentChatService
          : null,
        ptyService,
        projectName: project.displayName,
        projectRoot,
        // The desktop app pops a notification from this; see desktopAlertPresenter.
        onDesktopAlert: (alert) => pushEvent("runtime", { type: "attention_alert", alert }),
        subscribePrNotifications: (cb) => {
          pushPrNotificationSubscribers.add(cb);
          return () => pushPrNotificationSubscribers.delete(cb);
        },
        // Deletion is the only path that removes a chat from the sidebar, so it
        // is also the moment Activity has to drop the row. Without this the
        // deleted chat lingers in the account feed until an unrelated flush.
        subscribeSessionRemovals: (cb) =>
          sessionService.onChanged((event) => {
            if (event.reason === "deleted") cb(event.sessionId);
          }),
        resolveLaneName: (laneId) => {
          try {
            const row = db.get<{ name: string }>(
              "select name from lanes where id = ? and project_id = ? limit 1",
              [laneId, projectId],
            );
            return row?.name ?? null;
          } catch {
            return null;
          }
        },
        resolveCliSession: (sessionId) => {
          try {
            const session = sessionService.get(sessionId);
            if (!session) return null;
            return {
              title: session.title ?? null,
              toolType: session.toolType ?? null,
              chatSessionId: session.chatSessionId ?? null,
              status: session.status,
              runtimeState: session.runtimeState ?? null,
              settledAt: session.settledAt ?? null,
              settleOverride: session.settleOverride ?? null,
            };
          } catch {
            return null;
          }
        },
      })
      : () => {};
    // Detach only this scope's signals; the shared publisher outlives the scope.
    teardown.push(() => detachPushSources());
    if (publishPushEvents) {
      pushPublisherForPtySignals = pushPublisherService;
      void pushPublisherService.start().catch((error) => {
        logger.warn("push.start_failed", { error: error instanceof Error ? error.message : String(error) });
      });
    }

    let lastDailyAnalyticsDay: string | null = null;
    let dailyAnalyticsInFlight: Promise<void> | null = null;
    let usageTrackingService: ReturnType<typeof attachSharedUsageTrackingScope>;
    // Provider quota belongs to the machine, so this daemon polls it once and
    // every project scope attaches to that one poller. Per-project inputs (the
    // database ADE's own stats and account rollups live in, the repository
    // GitHub activity is read from) ride on the scope, so project-scoped
    // answers stay per project while the quota meter cannot drift between
    // windows.
    usageTrackingService = attachSharedUsageTrackingScope(
      resolveMachineAdeLayout().adeDir,
      () => createUsageTrackingService({
        logger,
        pollIntervalMs: 120_000,
        dependencies: {
          captureInternalAnalytics: (input) => productAnalyticsService.captureInternal(input),
          turnUsageLedger,
          modelRouter,
          // Provider quota is machine-wide, so balance unions every live chat
          // service on this machine, not only this project's. A host with no
          // chat service (headless CLI) leaves the registry empty.
          listProviderAccountChatLoad: listMachineProviderAccountChatLoad,
        },
      }),
      {
        key: `${projectId}:${projectRoot}`,
        db,
        projectRoot,
        logger,
        onUpdate: (snapshot) => {
          pushEvent("runtime", { type: "usage", snapshot });
          // A chat waiting out a usage limit may resume early on this reading.
          agentChatService?.noteUsageSnapshot?.(snapshot);
          if (!productAnalyticsService.getStatus().effective || dailyAnalyticsInFlight) return;
          const target = completedDailyUsageAnalyticsTarget();
          if (!target || lastDailyAnalyticsDay === target.day) return;
          const current = Promise.resolve()
            .then(async () => {
              // Report the last completed local day. Capturing the in-progress
              // "today" bucket on the first poll systematically missed providers,
              // models, and actions used later in the day.
              const stats = await usageTrackingService.getAdeUsageStats({
                preset: "today",
                until: target.occurredAt,
                scope: "project",
              });
              captureDailyUsageAnalytics({
                analytics: productAnalyticsService,
                stats,
                projectId,
                reportDay: target.day,
                occurredAt: target.occurredAt,
              });
              captureDailyJevAnalytics({
                analytics: productAnalyticsService,
                tally: jevService.tallyForDay(target.day),
                projectId,
                reportDay: target.day,
                occurredAt: target.occurredAt,
              });
              lastDailyAnalyticsDay = target.day;
            })
            .catch((error) => {
              logger.debug("product_analytics.daily_summary_failed", {
                errorKind: error instanceof Error ? error.name : "unknown",
              });
            })
            .finally(() => {
              if (dailyAnalyticsInFlight === current) dailyAnalyticsInFlight = null;
            });
          dailyAnalyticsInFlight = current;
        },
      },
    );
    usageTrackingServiceRef = usageTrackingService;
    // Model prices a person typed follow the account.
    if (accountSettingsStore) {
      const store = accountSettingsStore;
      teardown.push(linkAccountPriceOverrides({
        userId: accountRuntimeLifecycle.getAccountUserId,
        ready: () => !store.hasRelay() || store.health().lastSyncedAt !== null,
        read: store.get,
        write: store.set,
        sync: store.sync,
      }));
      teardown.push(store.startPeriodicSync(undefined, () => syncAccountPriceOverrides()));
      teardown.push(accountAuthService.onSignedIn(() => syncAccountPriceOverrides()));
    }
    // Detaches this project. The shared poller keeps running for the scopes
    // that are still open and shuts down only with the last one.
    teardown.push(() => usageTrackingService.dispose());
    const storageInsightsService = createStorageInsightsService({
      projectRoot,
      adeHome: resolveMachineAdeLayout().adeDir,
      db,
      logger,
      diskPressure: diskPressureMonitor,
      isPathActive: (filePath) =>
        Boolean(agentChatService?.isTranscriptPathActive(filePath))
        || ptyService.isTranscriptPathActive(filePath)
        || Boolean(iosSimulatorService?.isBuildPathActive(filePath)),
      projectId,
      // The index file is held open by the search service; it compacts on request.
      compactSearchIndex: () =>
        searchServiceHolder.current?.compactIndex()
        ?? { itemsAffected: 0, bytesReclaimed: 0, skippedReason: "unsupported" },
      laneService,
      projectConfigService,
      releaseLaneRuntimeResources: (laneId) => {
        releaseLaneRuntimeResources({ portAllocationService, laneProxyService }, laneId);
      },
      // One bounded `ade_feature_used` per completed maintenance run at the daemon
      // boundary (deduped to 20 h by the service).
      captureAnalytics: (input) => {
        productAnalyticsService.capture(input);
      },
      // Removing proof files from Settings must drop their records too,
      // otherwise the drawer keeps listing items whose bytes are gone.
      purgeProofRecordsUnder: (removedPath) => {
        computerUseArtifactBrokerService.purgeArtifactRecordsUnder(removedPath);
      },
    });
    teardown.push(() => storageInsightsService.dispose());
    const projectHealthService = createProjectHealthService({
      projectRoot,
      db,
      logger,
      listLanes: () => laneService.list({ includeArchived: false }),
      readChatTurnStates: createProjectHealthTurnStateReader(agentChatService),
      // The "Archive idle lanes after" rule, when on, is where a lane turns stale.
      staleAfterDays: () => staleLaneDays(projectConfigService.get().effective.laneCleanup),
      openTerminal: async (request) => {
        await ptyService.create({
          laneId: request.laneId,
          cwd: request.cwd,
          cols: 120,
          rows: 32,
          title: request.title,
          tracked: true,
          startupCommand: request.command,
        });
      },
    });
    const budgetCapService = createBudgetCapService({
      db,
      logger,
      projectConfigService,
      usageTrackingService,
      projectRoot,
      // The account's cap (repository and all-projects rows) and its counted
      // dollars; signed out, or a folder with no GitHub origin, keeps this
      // computer's cap in `.ade/local.yaml`.
      account: accountSettingsStore
        ? {
            readSetting: (scope, key) => accountSettingsStore.get(scope, key),
            writeSetting: (scope, key, value) => accountSettingsStore.set(scope, key, value),
            signedIn: () => accountAuthService.getStatus().signedIn,
            accountUserId: () => accountAuthService.getStatus().userId ?? null,
            repositoryKeys: ctoRepoKeys,
            spend: installedSpendCapAccount,
            computerName: () => os.hostname().replace(/\.local$/i, ""),
            machineKey: () => {
              try {
                return cloudRelayStore.getMachineIdentity().machineKey;
              } catch (error) {
                logger.warn("budgetCap.machine_key_failed", { error: error instanceof Error ? error.message : String(error) });
                return null;
              }
            },
          }
        : null,
      ledger: getSharedTurnUsageLedger(resolveMachineAdeLayout().adeDir, logger).store,
    });
    spendCapServiceRef = budgetCapService;
    // The rules' sync above moves the old cap once the account answered; it
    // may have answered before this service existed, so ask once more here.
    if (accountSettingsStore) {
      void accountSettingsStore.sync()
        .then((status) => {
          if (status === "ready") budgetCapService.moveLocalCapToAccount();
        })
        .catch((error: unknown) => {
          logger.warn("budgetCap.account_sync_failed", { error: error instanceof Error ? error.message : String(error) });
        });
    }
    // Cloud tunnel relay (phone → Cloudflare DO → this brain). The store
    // instance is shared with the sync service so the relay candidate in
    // pairingConnectInfo and the tunnel client use one machine identity.
    const { createMachineRelayTunnel } = await import("./services/sync/machineRelayTunnel");
    const { tunnel: syncTunnelClientService, gate: relayTunnelGate } = await createMachineRelayTunnel({
      logger,
      configStore: cloudRelayStore,
      configPath: cloudRelayFilePath,
      accountAuthService,
      hostListener: syncRuntimeOptions?.sharedSyncListener ?? null,
      onPublicationStateChanged: () => {
        // Relay state changes are machine-level; without this nudge an idle
        // machine emits no sync-status snapshot and the desktop relay banner
        // never appears (or never clears).
        syncService?.notifyRouteStateChanged();
        syncRuntimeOptions?.requestAccountMachinePublish?.();
      },
      captureAnalytics: (input) => {
        productAnalyticsService.captureInternal(input);
      },
    });
    // The tunnel client is machine-level and shared across scopes — closing one
    // project must not sever the relay for the others. The daemon's shutdown path
    // (disposeServeResources) stops it. Drop only THIS scope's lease
    // subscription, or a disposed scope could later stop the shared tunnel on a
    // lease transition it no longer has any business observing.
    teardown.push(() => relayTunnelGate.dispose());
    const { getSharedRemoteMcpService } = await import("./services/remoteMcp/remoteMcpShared");
    const remoteMcpService = getSharedRemoteMcpService(logger);
    // Registered before the sync service exists: the closure reads the variable
    // at drain time, so a throw inside the initialization below still stops it.
    teardown.push(() => syncService?.dispose());

    let externalSessionsService: ReturnType<typeof createExternalSessionsService> | null = null;
    if (syncRuntimeOptions?.enabled && agentChatService) {
      const { createSyncService } = await import("./services/sync/syncService");
      syncService = createSyncService({
        db,
        sessionToolUse,
        usageTrackingService,
        jevService,
        getProxyService: () => getProxyService(),
        getSearchService: () => searchServiceHolder.current,
        accountSettingsStore,
        productAnalyticsService,
        logger,
        getAccountDirectoryHealth: syncRuntimeOptions.getAccountDirectoryHealth,
        requestAccountMachinePublish: syncRuntimeOptions.requestAccountMachinePublish,
        accountAuthService,
        projectId: syncRuntimeOptions.registryProjectId ?? projectId,
        runtimeProjectId: projectId,
        projectRoot,
        appVersion: syncRuntimeOptions.appVersion ?? "ade-cli",
        runtimeKind: syncRuntimeOptions.runtimeKind ?? "headless",
        sessionActivityReportingEnabled,
        localDeviceIdPath: syncRuntimeOptions.localDeviceIdPath,
        phonePairingStateDir: syncRuntimeOptions.phonePairingStateDir,
        fileService: headlessLinearServices.fileService,
        laneService,
        gitService,
        githubService: headlessLinearServices.githubService,
        diffService,
        conflictService,
        operationService,
        prService: headlessLinearServices.prService,
        sessionService,
        sessionDeltaService,
        ptyService,
        aiIntegrationService,
          projectConfigService,
        portAllocationService,
        laneEnvironmentService,
        laneTemplateService,
        computerUseArtifactBrokerService,
        agentChatService,
        chatLaunchService,
        cursorCloudFleetService,
        // Read when a phone asks: the runtime is built a little later.
        cloudActions: () => (runtimeForCtoActions ? (getAdeActionDomainServices(runtimeForCtoActions).cloud as Record<string, unknown> | null | undefined) ?? null : null),
        // The ADE Cloud iPhone's pane on the phone and in ADE Web: the same
        // `cloud_phone` domain the desktop reaches through its runtime pin.
        cloudPhoneActions: () => (runtimeForCtoActions ? (getAdeActionDomainServices(runtimeForCtoActions).cloud_phone as Record<string, unknown> | null | undefined) ?? null : null),
        cloudAgentsService,
        pushPublisherService,
        ctoStateService,
        ctoMemoryService,
        ctoAccountCopyService: () => ctoAccountCopyRef.current,
        // DAEX Scouts for the phone and the web client: the brain's host, read at each call.
        bots: scoutsArgs
          ? () => {
              const link = readScoutsLink();
              return link
                ? {
                    list: () => link.registry.read(),
                    available: () => link.registry.available(),
                    call: link.call,
                    writeRegistry: (writes) => link.registry.write(writes),
                    subscribe: link.subscribe,
                    chatTarget: link.chatTarget,
                  }
                : null;
            }
          : null,
        linearCredentialService: headlessLinearServices.linearCredentialService,
        linearOAuthService,
        getLinearIssueTracker: () => headlessLinearServices.linearIssueTracker,
        getJiraService: () => jiraServiceRef,
        getExternalSessionsService: () => externalSessionsService,
        workToolsStateService,
        builtInBrowserService: builtInBrowserBridge,
        macDesktopService,
        // App Control's `onEvent` feeds the runtime event buffer; the live
        // view for phones and the web client reads the same events there.
        appControl: appControlService
          ? {
              getStatus: appControlService.getStatus,
              subscribeEvents: appControlEventsFromRuntimeBuffer(eventBuffer),
              getLatestFrame: appControlService.getLatestFrame,
              setFrameDemand: appControlService.setFrameDemand,
            }
          : null,
        appleDeviceService: iosSimulatorService,
        androidDeviceService: androidEmulatorService,
        androidStreamRelay,
        getWebhookAutomations: () => createWebhookRemoteSource({
          automationService,
          webhooks: automationIngressService?.webhooks,
          projectSecrets: projectSecretService,
        }),
        // Same service methods the desktop menu's Auto handoff reaches through
        // the action bus; null (nothing advertised) when automations are off.
        getAutomationRules: () => (automationService && automationPlannerService
          ? {
              list: () => automationService.list(),
              saveDraft: (req) => automationPlannerService.saveDraft(req),
              deleteRule: (input) => automationService.deleteRule(input),
            }
          : null),
        appleStreamRelay,
        getAppleRemoteBitrateKbpsCap: appleRemoteBitrateKbpsCap,
        sharedSyncListener: syncRuntimeOptions.sharedSyncListener ?? null,
        hostStartupEnabled: syncRuntimeOptions.hostStartupEnabled ?? true,
        mayClaimCluster: syncRuntimeOptions.mayClaimCluster ?? false,
        hostDiscoveryEnabled: syncRuntimeOptions.hostDiscoveryEnabled ?? true,
        forceHostRole: syncRuntimeOptions.forceHostRole ?? false,
        projectCatalogProvider: syncRuntimeOptions.projectCatalogProvider,
        onRemoteFileWrite: syncRuntimeOptions.onRemoteFileWrite,
        onRemoteUse: syncRuntimeOptions.onRemoteUse,
        onLaneShareEvent: (event) => pushEvent("runtime", { type: "lane_share_event", event }),
        rosterProvider: syncRuntimeOptions.rosterProvider,
        foreignChatProvider: syncRuntimeOptions.foreignChatProvider,
        personalChatScope: syncRuntimeOptions.personalChatScope,
        remoteCommandExecutor: syncRuntimeOptions.remoteCommandExecutor,
        projectScopes: syncRuntimeOptions.projectScopes,
        getModelPickerStore: () => getSharedModelPickerStore(db),
        cloudRelayStore,
        syncTunnelClientService,
        // Coalesced, not queued. A reconnect storm reports hundreds of status
        // transitions a second and each one is a full snapshot; pushing them
        // straight onto the event buffer is what buffered `rpc_data` past the
        // host's required-send ceiling and closed the paired transport. See
        // `syncStatusEventPublisher`.
        onStatusChanged: (snapshot) => {
          syncStatusEventPublisher.publish(snapshot);
        },
      });
      syncServiceForPtyEvents = syncService;
    }

    if (syncService) {
      const currentSyncService = syncService;
      const initializeSyncService = async () => {
        try {
          await currentSyncService.initialize();
        } catch (error) {
          logger.warn("sync.runtime_initialize_failed", {
            error: error instanceof Error ? error.message : String(error),
          });
        }
      };
      if (syncRuntimeOptions?.initializeInBackground === true) {
        void initializeSyncService();
      } else {
        await initializeSyncService();
      }
    }

    const searchService = createProjectSearchService({
      cacheDir: paths.cacheDir,
      transcriptsDir: paths.transcriptsDir,
      chatTranscriptsDir: paths.chatTranscriptsDir,
      logger,
      sessionService,
      laneService,
      agentChatService,
      prService: headlessLinearServices.prService ?? null,
      gitService,
      repoSlug: async () => {
        const status = await headlessLinearServices.githubService.getRemoteStatus().catch(() => ({ repo: null }));
        return status.repo ?? null;
      },
      fileService: headlessLinearServices.fileService ?? null,
      artifactBroker: computerUseArtifactBrokerService,
      linearIssueTracker: headlessLinearServices.linearIssueTracker ?? null,
      backfillDelayMs: 5_000,
    });
    searchServiceHolder.current = searchService;
    teardown.push(() => searchService.dispose());
    // The account lane index: this project's lanes, with their branch and PR number.
    // The primary lane goes with its stored name and `isPrimary`; clients name it "Main checkout".
    accountLanesRef.note = () => noteAccountLanesChanged(syncRuntimeOptions?.registryProjectId ?? projectId, async () => {
      const lanes = await laneService.list({ includeArchived: false, includeStatus: false });
      const projectKey = normalizeGitRemoteIdentity(readGitOriginUrl(projectRoot)) || null;
      // One read of the PR list for every lane: this runs on each PR refresh.
      const prs = headlessLinearServices.prService?.getForLanes(lanes.map((lane) => lane.id));
      return lanes.map((lane) => ({
        laneId: lane.id,
        projectKey,
        name: lane.name.slice(0, 200),
        branch: lane.branchRef || null,
        prNumber: prs?.get(lane.id)?.githubPrNumber ?? null,
        isPrimary: lane.laneType === "primary",
      }));
    });
    accountLanesRef.note();
    // A work item linked to a PR or a chat closes itself when that PR merges
    // or closes or that chat settles as done. Checked on every read of the
    // list (each CTO turn, the side panel) and whenever PRs change.
    ctoMemoryService.setLinkedWorkResolver({
      prState: (prNumber) => headlessLinearServices.prService?.getRepoPullRequestState(prNumber) ?? null,
      chatState: async (link) => {
        if (link.machineId) return ctoCrossMachine?.peekRemoteChat?.(link.machineId, link.sessionId) ?? null;
        // The row with its chat's live state: a stored chat row reads "running"
        // between turns, so only the projection can say it came to rest.
        const row = await getSessionWithChatProjection({ sessionService, ptyService, agentChatService, sessionToolUse, logger }, link.sessionId);
        if (!row) return null;
        return { done: isTerminalSessionDone(row), restedAt: sessionRestedAt(row), statusLine: row.statusNote?.trim() || null };
      },
    });
    headlessLinearServices.prService?.setEventEmitter(createPrEventFanout(
      emitPrEvent,
      (event) => {
        if (event.type === "prs-updated") {
          for (const pr of event.prs) searchService.notifyPrChanged(pr.id);
        }
        prWatchService?.onPrEvent(event);
      },
    ));
    externalSessionsService = createExternalSessionsService({
      projectRoot,
      laneService,
      sessionService,
      ptyService,
      logger,
      chatImporter: agentChatService,
      ...(agentChatService ? { chatImportedRefsProvider: chatImportedRefsProvider(agentChatService) } : {}),
      chatSessionsDir: paths.chatSessionsDir,
      onImportOutcome: ({ provider, target, mode, outcome }) => captureSessionImportAnalytics({
        analytics: productAnalyticsService,
        surface: "api",
        target,
        mode,
        outcome,
        provider,
      }),
    });

    const runtime: AdeRuntime = {
      projectRoot,
      workspaceRoot,
      projectId,
      project,
      paths,
      sessionActivityReportingEnabled,
      logger,
      db,
      keybindingsService,
      laneService,
      laneEnvironmentService,
      laneTemplateService,
      portAllocationService,
      laneProxyService,
      get proxyService(): ProxyService | null {
        return proxyService;
      },
      getProxyService,
      oauthRedirectService,
      runtimeDiagnosticsService,
      sessionService,
      sessionDeltaService,
      onboardingService,
      operationService,
      projectConfigService,
      projectSecretService,
      accountSettingsStore,
      accountVaultStore,
      passwordService,
      keepAwakeService,
      remoteMcpService,
      conflictService,
      gitService,
      diffService,
      syncService,
      pushPublisherService,
      syncHostService: syncService?.getHostService() ?? null,
      laneWorktreeLockService,
      ptyService,
      terminalWatchService,
      prWatchService,
      testService,
      searchService,
      externalSessionsService,
      aiIntegrationService,
      jevService,
      agentChatService,
      chatLaunchService,
      cursorCloudFleetService,
      cloudAgentsService,
      ctoStateService,
      ctoMemoryService,
      ctoAccountCopyService: ctoAccountCopyRef.current,
      adeProjectService,
      githubService: headlessLinearServices.githubService,
      jiraService: jiraServiceRef,
      issueTrackerService,
      accountAuthService,
      linearCredentialService: headlessLinearServices.linearCredentialService,
      linearOAuthService,
      linearAgentRuntime,
      prService: headlessLinearServices.prService,
      fileService: headlessLinearServices.fileService,
      linearIssueTracker: headlessLinearServices.linearIssueTracker,
      usageTrackingService,
      productAnalyticsService,
      usageProductAnalyticsExporter,
      storageInsightsService,
      projectHealthService,
      budgetCapService,
      automationService,
      automationIngressService,
      linearIngressService,
      cursorCloudIngressService,
      automationPlannerService,
      computerUseArtifactBrokerService,
      iosSimulatorService,
      appControlService,
      desktopAppSettings,
      getScenePreviewer: () => (desktopBridgeAttached() ? desktopBridgeHolder.scenePreview : null),
      getCloudDesktop: () => (desktopBridgeAttached() ? desktopBridgeHolder.cloud : null),
      macDesktopService,
      seatOwnerOfChat: scoutSeats ? (chatSessionId: string) => scoutSeats.ownerOfChat(chatSessionId) : null,
      androidEmulatorService,
      builtInBrowserService: builtInBrowserBridge,
      userBrowserAttachService,
      workToolsStateService,
      sessionToolUse,
      botServices,
      projectScoutId,
      noteDesktopAppConnected: () => {
        // A probe already in flight may have started before this desktop was
        // listening, so ask again once it settles.
        void (desktopBridgeProbeInFlight ?? Promise.resolve()).then(() => refreshDesktopBridgeProbe());
      },
      eventBuffer,
      isPackaged: !isSourceCheckoutRuntimeModule(currentModulePath),
      // Shutdown drains the same stack the construction path filled, in reverse
      // acquisition order: a service is always stopped before the services it was
      // built from, and the database closes last. Keeping one list means the
      // failure path and the shutdown path cannot drift apart. Unlike the
      // failure path it waits for each async disposer (capped per step and in
      // total), so a device stop or a final write lands before the store closes.
      dispose: (reason?: RuntimeDisposeReason) => teardown.drainAsync(reason),
    };

    automationService?.bindAdeActionRegistry(
      createAutomationAdeActionLookup(() => getAdeActionDomainServices(runtime)),
    );
    runtimeForCtoActions = runtime;

    usageTrackingService.start();
    if (!callerClock) {
      logSlowProjectOpen({
        logger,
        clock: bootClock,
        projectRoot,
        fields: { runtimeProfile: runtimeProfileLabel, hadAdeDb },
      });
    }
    runtimeCreated = true;
    return runtime;
  } finally {
    if (!runtimeCreated) {
      // There is no runtime, so nothing else will ever call `dispose`. Release
      // every resource the failed construction acquired — the database handle
      // included. Each release runs in its own try/catch inside `drain`, so a
      // failing release neither stops the drain nor masks the startup failure.
      teardown.drain();
    }
  }
}

