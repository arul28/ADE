import { checkPerson } from "../passwords/personCheck";
import { showMacPasswordAutofillMenu } from "../passwords/macPasswordAutofill";
import { readSavedUpdateTrack } from "../../../../../ade-cli/src/services/runtime/updateTrackStore";
import {
  resolveContinueAfterRestart,
  writeSavedContinueAfterRestart,
} from "../../../../../ade-cli/src/services/runtime/continueAfterRestartStore";
import { app, BrowserWindow, clipboard, dialog, globalShortcut, ipcMain, nativeImage, powerMonitor, shell, systemPreferences, webContents } from "electron";
import { encodeClipboardImageWithinCap } from "../chat/clipboardImageEncoding";
import { parseGitHubIssueCreateInput, parseGitHubIssueUpdate } from "../../../shared/laneGitHubIssue";
import { parseGitHubIssueListState } from "../../../shared/githubIssueList";
import { buildHistoryExport } from "../../../shared/historyExport";
import { sameMachineKey } from "../../../shared/machineAddress";
import { execFile } from "node:child_process";
import type { MachineResetOptions, MachineResetPlan } from "../../../shared/types/machineReset";
import { planMachineResetFromDesktop, startMachineResetFromDesktop } from "../runtime/machineResetLauncher";
import type { IpcMainInvokeEvent } from "electron";
import { isUnsupportedAdeActionError, stripElectronErrorWrapper } from "../../../shared/codedError";
import { AdeExpectedError, carryExpected, expectedErrorKind, markExpected } from "../../../shared/expectedError";
import { isExpectedFailure, isExpectedOutcome } from "../../../shared/sentry/expectedFailure";
import { withoutCrossMachineCallerFields } from "../../../shared/crossMachineHandoff";
import {
  createEmptyAutoUpdateSnapshot,
  type createAutoUpdateService,
} from "../updates/autoUpdateService";
import { DEFAULT_AUTO_UPDATE_PREFERENCES, EMPTY_AGENT_TOOLS_CACHE_SNAPSHOT } from "../../../shared/types";
import type { TrackSwitchCheckResult, UpdateTrackSwitchResult } from "../../../shared/types";
import type { ChatGoal } from "../../../shared/chatGoals";
import { normalizeUpdateTrack, type UpdateTrack } from "../../../shared/updateTrack";
import { checkTrackSwitch } from "../updates/trackSwitchGuard";
import { UNKNOWN_UPDATE_IMPACT } from "../../../shared/updateImpact";
import type { BuiltInBrowserEventPayload } from "../../../shared/types";
import type { ProjectTabDragService } from "../projects/projectTabDragService";
import { PROJECT_ICON_DIALOG_EXTENSIONS } from "../../../shared/projectIcons";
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
  isSystemSettingsPaneId,
  SYSTEM_SETTINGS_PANE_URLS,
  type AppOpenSystemSettingsPaneResult,
} from "../../../shared/types/systemSettings";
import { createBuiltInBrowserIpcArgParsers } from "./builtInBrowserIpcArgs";
import type {
  KeepAwakeFixResult,
  KeepAwakeSnapshot,
} from "../../../shared/types/keepAwake";
import { isRemoteMcpAction } from "../../../shared/types/remoteMcp";
import type { KeepAwakeService } from "../power/keepAwakeService";
import type { AgentToolsCacheService } from "../tools/agentToolsCacheService";
import type { MuseBinaryStatus } from "../../../shared/museBinary";
import type { MuseSettingsResult } from "../../../shared/museSettings";
import {
  buildGithubReleaseUrl,
  compareUpdateVersions,
  DEFAULT_RELEASE_REPOSITORY,
} from "../updates/autoUpdateVersions";
import fs from "node:fs";
import type { Server as NetServer } from "node:net";
import { createDiskPressureMonitor, type DiskPressureMonitor, type DiskPressureSnapshot } from "../storage/diskPressure";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { stripHostOnlyChatMetadata } from "../../../shared/chatAutoResume";
import type {
  AgentChatFallbackChainView,
  AgentChatGetFallbackChainArgs,
  AgentChatSetFallbackChainArgs,
} from "../../../shared/chatFallbackChain";
import { IPC } from "../../../shared/ipc";
import {
  editorTargetDefinition,
  isRemoteEditorOpenRequest,
  type EditorTarget,
  type OpenPathInEditorRemote,
  type OpenPathTarget,
} from "../../../shared/editorTargets";
import { detectInstalledEditorTargets } from "../editors/editorDetection";
import { detectBrowsersCached } from "../browsers/browserDetection";
import { browserIconDataUrl } from "../browsers/browserIcons";
import { appIconDataUrlByName } from "../apps/appIcons";
import type { ProjectMoveController } from "../projects/projectMoveController";
import type { ProjectMoveCleanupArgs } from "../../../shared/types/projectMove";
import { openUrlInBrowser } from "../browsers/browserLauncher";
import type { InstalledBrowser } from "../../../shared/browserTargets";
import {
  openLocalWorkspaceInEditor,
  openRemoteWorkspaceInEditor,
} from "../editors/openPathInEditor";
import { resolveKnownProjectRoot } from "./knownProjectRoots";
import type { AttemptedProjectRoots } from "./knownProjectRoots";
import { pathOutsideAllowedDirsError, resolveWithinAllowedDirs } from "./allowedRendererPath";
import { resolveWithinAllowedProjectRoots } from "./allowedProjectRoot";
import { redactIpcArgsForChannel, shouldRedactIpcKey } from "./ipcChannelRedaction";
import type {
  AttentionItem,
  AttentionPreferences,
  AttentionSnapshot,
} from "../../../shared/types/attention";
import { isSyncServiceUnavailableError } from "../../../shared/runtimeErrors";
import { createSyncStatusReaders } from "../sync/syncStatusReaders";
import { encodeCodedErrorMessage, parseCodedErrorMessage } from "../../../shared/codedError";
import { areAutomationsEnabledForPackagedState } from "../../../shared/automationAvailability";
import { normalizeAppPackageChannel, resolveReleaseChannel } from "../../../shared/packageChannel";
import { reportsAsPackagedRelease } from "../../sentry/releaseBuild";
import {
  findProjectCopyOnMachineForRepo,
  findRecentProjectForRepo,
  type RepoProjectCopyOnMachine,
} from "../projects/repoProjectResolver";
import { isAgentChatTurnRecoveryAction, normalizeChatReactionEmoji, normalizeChatReactionPart } from "../../../shared/types/chat";
import { isAgentChatStopMode } from "../../../shared/chatStopModes";
import {
  convertImageBufferToJpeg,
  readImageFile,
  readImageFileAsDataUrl,
  ImageAttachmentConversionError,
} from "../chat/imageAttachmentConverter";
import type { AcpChatProvider, ConvertImageToJpegResult } from "../../../shared/types/chat";
import { appendEvent as perfAppend, isRunActive as isPerfRunActive } from "../perf/perfLog";
import { isAdeUsageRangePreset, isAdeUsageScope, isCtoNotesFile } from "../../../shared/types";
import { isProviderLoginAction, type ProviderLoginStatus as AccountSignInsStatus } from "../../../shared/types/providerLogins";
import type { MachineInventoryDetail } from "../../../shared/types/machineInventory";
import { isProviderInstanceProvider } from "../../../shared/types/providerInstances";
import { detectCliAuthStatuses } from "../ai/authDetector";
import { noteProviderLoginChanged } from "../ai/providerLoginChanged";
import { getProviderMachineSettingsSnapshot, updateProviderMachineSettings } from "../ai/providerMachineSettings";
import type { ProviderMachineSettingsSnapshot, ProviderMachineSettingsUpdate, ProviderMachineSettingsUpdateResult } from "../../../shared/providerMachineSettings";
import { requestAgentToolForCatalogRead, requestAgentToolForModels, requestSavedKeyAgentTool } from "../tools/agentToolSignInFetch";
import { buildClaudeAvailabilityFromConnection, connectionListable } from "../ai/claudeAvailability";
import { buildProviderConnections } from "../ai/providerConnectionStatus";
import { resolveCopilotSdkRuntime } from "../ai/acpExecutables";
import { collectAcpProviderDiagnostics } from "../ai/acpProviderDiagnostics";
import { resolvePiInstallation } from "../ai/piInstallation";
import { pathsEqual } from "../shared/pathCompare";
import type {
  ProjectRemovalOutcome,
  ProjectRemovalReport,
  ProjectRemovalRequest,
} from "../../../shared/projectRemoval";
import { createDesktopProjectRemoval } from "../projects/desktopProjectRemoval";
import { readClipboardImage, readClipboardItem, writeClipboardFlavors } from "../shared/electronClipboard";
import { showRememberedOpenDialog } from "../shared/rememberedOpenDialog";
import { browseProjectDirectories } from "../projects/projectBrowserService";
import { getProjectDetail } from "../projects/projectDetailService";
import { inspectProjectPathCached } from "../projects/projectPathInspector";
import { deleteSessionRowWithRuntimeCleanup } from "../sessions/deleteTerminalSession";
import {
  parseSettleOverrideArg,
  parseSnoozeDeadline,
  parseWakeReason,
} from "../sessions/sessionRequestValidation";
import { settleTerminalSession } from "../sessions/settleTerminalSession";
import {
  getSessionLifecycleSettings,
  setSessionLifecycleSettings,
} from "../sessions/sessionLifecycleSettings";
import {
  getSessionWithChatProjection,
  listSessionsWithChatProjection,
} from "../sessions/chatSessionProjection";
import {
  removeProjectIconOverride,
  resolveProjectIcon,
  resolveProjectIconPath,
  setProjectIconOverrideFromSelection,
} from "../projects/projectIconResolver";
import { assertCursorCloudRenameAllowed } from "../../../shared/cursorCloudNaming";
import { launchAgentChatCli } from "../chat/agentChatCliLaunch";
import { isAgentChatSubagentControlAction } from "../chat/museSessionSupport";
import { getTurnFileDiffFromGit } from "../chat/turnFileDiff";
import {
  claimDraft,
  createDraft,
  deleteDraft,
  listDrafts,
  updateDraft,
} from "../chat/draftService";
import type {
  ChatThreadComment,
  ChatThreadCommentCreateArgs,
  ChatThreadCommentDeleteArgs,
  ChatThreadCommentListArgs,
  ChatThreadCommentUpdateArgs,
} from "../../../shared/threadComments";
import type {
  ClaudePluginUiActArgs,
  ClaudePluginUiActResult,
  ClaudePluginUiGetArgs,
  ClaudePluginUiSnapshot,
} from "../../../shared/claudePluginUi";
import type {
  CopilotShellAuthAnswerArgs,
  CopilotShellAuthAnswerResult,
  CopilotShellAuthGetArgs,
  CopilotShellAuthPrompt,
} from "../../../shared/copilotShellAuth";
import { isMeaningfulUsageAction, recordUsageInteraction, usageActionFromIpcChannel } from "../usage/usageStatsStore";
import { createAccountRollupFetcher } from "../usage/accountUsageLiveRefresh";
import {
  createAccountMachineInventoryFetcher,
  readLocalMachineInventoryDetail,
} from "../account/accountMachineInventoryLiveRefresh";
import { createAccountConnectionRoutesBridge } from "../account/accountConnectionRoutes";
import { isUsageSnapshot, type AccountRollupFetcher } from "../usage/usageTrackingService";
import { getMachineProviderLoginRunner } from "../providerAccounts/machineProviderLoginRunner";
import { refreshProviderAccounts } from "../providerAccounts/refreshProviderAccounts";
import { removeProviderAccount, signOutProviderAccount } from "../providerAccounts/signOutProviderAccount";
import { installSharedSignOut } from "../providerLogins/providerLoginHooks";
import { bootedUsageScopeRoot } from "../usage/bootedUsageScope";
import { readGithubContributionCalendar } from "../usage/githubActivityStats";
import {
  parseProductAnalyticsCapture,
  type ProductAnalyticsStatus,
} from "../../../shared/types/productAnalytics";
import type { ProductAnalyticsService } from "../analytics/productAnalyticsService";
import { createAccountSignInAnalytics } from "../analytics/accountSignInAnalytics";
import { NO_NOTE_FEEDBACK_MESSAGE, sendSentryUserFeedback } from "../../sentry/userFeedback";
import { IpcHandlerTimeoutError } from "../../sentry/ipcHandlerTimeout";
import { armDeadline } from "../../../shared/deadlineTimer";
import { noteRendererMemory } from "../../rendererMemoryLedger";
import {
  brainActionErrorCode,
  brainActionFailureFrame,
  createMachineRegisterRefusalObserver,
} from "../analytics/reliabilityTelemetry";
import { projectSecretScopesForRoot, type createProjectSecretService } from "../secrets/projectSecretService";
import { purgeAccountApiKeys } from "../ai/apiKeyStore";
import { parseProjectSecretEnv, PROJECT_SECRET_ENV_MAX_BYTES } from "../secrets/projectSecretEnv";
import { PASSWORDS_PERSON_CHECK_DECLINED, type PasswordEnvFile, type PasswordsProject } from "../../../shared/types/passwords";
import { lookupOpenPrForBranch } from "../git/ghOpenPrLookup";
import { normalizeCtoArchiveQuery, normalizeCtoRecallArgs } from "../../../shared/types/cto";
import type {
  AdeCleanupResult,
  AdeProjectSnapshot,
} from "../../../shared/types";
import type { LaneJiraIssue } from "../../../shared/types/jira";
import {
  noteAppleLocalViewerStarted,
  noteAppleLocalViewerStopped,
} from "../ios/appleLocalViewers";
import {
  readGitOriginUrl,
  toShallowRecentProjectSummary,
} from "../projects/recentProjectSummary";
import { authorizeRecentProjectRuntimeRoot } from "../projects/recentProjectRuntimeAuthorization";
import { parseAttentionItem } from "../attention/attentionItemRouting";
import { computerGoneByOwnRead, readSavedChatAccount, type SavedChatAccountRead } from "../../../shared/savedChatRoute";
import { CLOUD_MACHINE_KEY_METADATA } from "../../../shared/cloudMachineOfInstance";
import { lookUpCloudInstance } from "../adeCloud/cloudPendingCreates";
import { createUserActivityProbe } from "../attention/userActivityProbe";
import { createTurnChimeArbiter, readTurnChimeClaim } from "../attention/turnChimeArbiter";
import type { HostReachabilityReport } from "../../../shared/connectionDiagnosis";
import { AttentionAccountCoordinator } from "../attention/attentionAccountCoordinator";
import { describeAttentionOpenFailure } from "../attention/attentionOpenErrors";
import { createTrustedIpcHandle, isTrustedAdeRendererSender } from "./trustedRendererSender";
import type {
  ApplyConflictProposalArgs,
  BatchAssessmentResult,
  AppInfo,
  AppWelcomeVideoState,
  OnboardingProjectCandidate,
  OnboardingProjectChat,
  OnboardingProjectDiscovery,
  AppResourceUsageSnapshot,
  LatestReleaseInfo,
  ClearLocalAdeDataArgs,
  ClearLocalAdeDataResult,
  ArchiveLaneArgs,
  ArchiveAndReclaimLaneArgs,
  ArchiveAndReclaimLaneResult,
  AutomationIngressEventRecord,
  AutomationCapabilities,
  AutomationIngressStatus,
  AutomationScheduledCleanup,
  AutomationWebhookTestRequest,
  AutomationWebhookTriggerConfig,
  AutomationManualTriggerRequest,
  AutomationTestCleanupResult,
  AutomationTestPlan,
  AutomationTestRequest,
  AutomationRuleSummary,
  AutomationRun,
  AutomationRunDetail,
  AutomationRunListArgs,
  AutomationParseNaturalLanguageRequest,
  AutomationParseNaturalLanguageResult,
  AutomationValidateDraftRequest,
  AutomationValidateDraftResult,
  AutomationSaveDraftRequest,
  AutomationSaveDraftResult,
  AutomationSimulateRequest,
  AutomationSimulateResult,
  BuiltInBrowserClaimArgs,
  AppControlClickArgs,
  AppControlConnectArgs,
  AppControlCoordinateSpace,
  AppControlInspectPointArgs,
  AppControlLaunchArgs,
  AppControlSnapshotArgs,
  AppControlCaptureProofArgs,
  AppControlRecordStartArgs,
  AppControlStopArgs,
  AppControlTypeTextArgs,
  BuiltInBrowserBoundsArgs,
  BuiltInBrowserScreenshotResult,
  BuiltInBrowserClearPermissionsArgs,
  BuiltInBrowserCreateTabArgs,
  BuiltInBrowserNavigateArgs,
  BuiltInBrowserOpenPanelArgs,
  BuiltInBrowserProjectScopeArgs,
  BuiltInBrowserSelectPointArgs,
  BuiltInBrowserExportHarArgs,
  BuiltInBrowserFindInPageArgs,
  DevServersArgs,
  DevServersResult,
  BuiltInBrowserNetworkLogArgs,
  BuiltInBrowserSetDevToolsArgs,
  BuiltInBrowserSetEmulationArgs,
  BuiltInBrowserSetNetworkLoggingArgs,
  BuiltInBrowserSetZoomArgs,
  BuiltInBrowserStartPreviewStreamArgs,
  BuiltInBrowserStartRecordingArgs,
  BuiltInBrowserStopPreviewStreamArgs,
  BuiltInBrowserStatus,
  BuiltInBrowserStopFindInPageArgs,
  BuiltInBrowserStopFindInPageResult,
  BuiltInBrowserTabArgs,
  BuiltInBrowserTabTargetArgs,
  AdeActionRegistryEntry,
  ConflictProposal,
  ConflictProposalPreview,
  ConflictOverlap,
  ConflictStatus,
  CancelLaneGitWriteArgs,
  CreateLaneArgs,
  LaneBranchDrift,
  LaneBranchSwitchArgs,
  LaneBranchSwitchPreview,
  LaneBranchSwitchResult,
  LaneReclaimRisk,
  RestoreLaneResult,
  ResolveLaneBranchDriftArgs,
  ResolveLaneBranchDriftResult,
  DeleteLaneArgs,
  RestoreDeletedLaneArgs,
  DockLayout,
  FileChangeEvent,
  FileContent,
  FileTreeNode,
  FilesCreateDirectoryArgs,
  FilesCreateFileArgs,
  FilesDeleteArgs,
  FilesGitBlameArgs,
  FilesGitBlameResult,
  FilesGitStatusEvent,
  FilesListTreeArgs,
  FilesListTreeChildrenArgs,
  FilesListTreeChildrenResult,
  FilesListWorkspacesArgs,
  FilesOpenExternalPathArgs,
  FilesOpenExternalPathResult,
  FilesQuickOpenArgs,
  FilesQuickOpenItem,
  FilesReadFileArgs,
  FilesReadFileRangeArgs,
  FilesReadFileRangeResult,
  FilesRefreshGitDecorationsArgs,
  FilesRenameArgs,
  FilesSearchTextArgs,
  FilesSearchTextMatch,
  FilesWatchArgs,
  FilesWorkspace,
  FilesWriteTextArgs,
  GitActionResult,
  GitCherryPickArgs,
  GitCommitArgs,
  GitCreateTagArgs,
  GitCommitSummary,
  GitConflictState,
  GitGetCommitMessageArgs,
  GitListCommitFilesArgs,
  GitListRecentCommitsArgs,
  GitFileActionArgs,
  GitBatchFileActionArgs,
  BranchPullRequest,
  GitBranchSummary,
  GitListBranchesArgs,
  GitGetUserIdentityArgs,
  GitUserIdentity,
  GitCheckoutBranchArgs,
  GitHeadChangeActionArgs,
  GitPullArgs,
  GitPushArgs,
  GitResetCommitArgs,
  GitSyncStatuses,
  GitSyncStatusesArgs,
  GitUpstreamSyncStatus,
  GitRevertArgs,
  GitStashPushArgs,
  GitStashRefArgs,
  GitStashSummary,
  GitSyncArgs,
  GitMergeBaseInArgs,
  GitMergeBaseInResult,
  GitHubAppDeviceAuthPollResult,
  GitHubAppDeviceAuthStartResult,
  GitHubAppUserAuthStatus,
  GitHubAutolink,
  GitHubRemoteStatus,
  GitHubRepoStarState,
  GitHubRequestBudget,
  GitHubSetTokenResult,
  GitHubStatus,
  AdeAccountStatus,
  AdeAccountLoginStart,
  AdeAccountLoginPoll,
  AdeAccountDeviceLoginStart,
  AdeAccountDeviceLoginPoll,
  AdeAccountLocalMachineIdentity,
  AdeAccountMachine,
  AdeAccountMachineRemovalResult,
  AdeAccountMachineForgetResult,
  AdeAccountMachineUnforgetResult,
  AdeAccountThisComputerRemovalResult,
  MachineConnectionRoutes,
  AdeAccountMachinesResult,
  AdeAccountMachinePairResult,
  AdeAccountMachinePairingRepairResult,
  AdeAccountSessionRepairResult,
  CreateLaneFromPrBranchArgs,
  CreateLaneFromPrBranchPreflightResult,
  CreateLaneFromPrBranchResult,
  CreatePrFromLaneArgs,
  CreateGitHubPrStackArgs,
  AddGitHubPrStackPullRequestsArgs,
  DeletePrArgs,
  DeletePrResult,
  GitHubPrSnapshot,
  GitHubPrStack,
  ListGitHubPrStacksArgs,
  LinkPrToLaneArgs,
  LandResult,
  CleanupPrBranchArgs,
  CleanupPrBranchResult,
  PrCheck,
  PrCommit,
  PrComment,
  PrGithubCoords,
  GetPrWorkflowGraphArgs,
  GetPrCheckLogArgs,
  PrReviewThread,
  PrHealth,
  PrDetailBundle,
  PrReview,
  PrStatus,
  PrSummary,
  ReplyToPrReviewThreadArgs,
  ResolvePrReviewThreadArgs,
  PostPrReviewCommentArgs,
  SetPrReviewThreadResolvedArgs,
  ReactToPrCommentArgs,
  UpdatePrDescriptionArgs,
  LandPrArgs,
  UpdateBranchArgs,
  UpdateBranchResult,
  UnstackGitHubPrStackArgs,
  LinkPrChatSessionArgs,
  LinkPrChatStackArgs,
  UnlinkPrChatSessionArgs,
  PrChatSessionLink,
  StackLinkOffer,
  GetLaneConflictStatusArgs,
  GetDiffChangesArgs,
  GetFileDiffArgs,
  GetFilePatchArgs,
  GetTestLogTailArgs,
  ExportHistoryArgs,
  ExportHistoryResult,
  AgentChatApproveArgs,
  AgentChatArchiveArgs,
  AgentChatGoalArgs,
  AgentChatCodexRealtimeStartArgs,
  AgentChatCodexRealtimeStartResult,
  AgentChatCodexRealtimeStopArgs,
  AgentChatCodexRealtimeState,
  AgentChatCodexRealtimeStateArgs,
  AgentChatCodexResetMemoryArgs,
  AgentChatCodexTerminateBackgroundTerminalArgs,
  AgentChatCodexGetGoalArgs,
  AgentChatCodexSetGoalStatusArgs,
  CodexThreadGoal,
  AgentChatClaudeSessionInfo,
  AgentChatClaudeSessionInfoArgs,
  AgentChatClaudeSessionListArgs,
  AgentChatClaudeSessionMessage,
  AgentChatClaudeSessionMessagesArgs,
  AgentChatMainTranscriptArgs,
  AgentChatSubagentTranscriptArgs,
  AgentChatSubagentTranscriptMessage,
  AgentChatClaudeOutputStyle,
  AgentChatClaudeOutputStylesArgs,
  AgentChatClaudePlugin,
  AgentChatClaudePluginsArgs,
  AgentChatCodexHook,
  AgentChatCodexPlugin,
  AgentChatCodexPluginsArgs,
  AgentChatReloadClaudePluginsArgs,
  AgentChatReloadClaudePluginsResult,
  AgentChatCreateArgs,
  AgentChatLaunchArgs,
  AgentChatLaunchCliArgs,
  AgentChatLaunchCliResult,
  AgentChatDeleteArgs,
  AgentChatDeleteResult,
  AgentChatGetSummaryArgs,
  AgentChatEventHistoryPage,
  AgentChatEventHistoryPageArgs,
  AgentChatEventHistorySnapshot,
  AgentChatHandoffArgs,
  AgentChatHandoffResult,
  AgentChatStartSideChatArgs,
  AgentChatStartSideChatResult,
  AgentChatEndSideChatArgs,
  AgentChatRootFullAccessState,
  AgentChatSetRootFullAccessArgs,
  AgentChatEndSideChatResult,
  AgentChatMarkCrossMachineHandoffArgs,
  AgentChatPrepareCrossMachineHandoffArgs,
  AgentChatPrepareCrossMachineHandoffResult,
  AgentChatValidateCrossMachineSourceArgs,
  AgentChatAcknowledgeCrossMachineHandoffArgs,
  AgentChatCrossMachineHandoffSessionArgs,
  AgentChatPreviewCrossMachineHandoffArgs,
  AgentChatPreviewCrossMachineHandoffResult,
  AgentChatCrossMachineHandoffOptionsResult,
  AgentChatCrossMachineHandoffRecord,
  AgentChatResolveCrossMachineHandoffApprovalArgs,
  AgentChatStartCrossMachineHandoffArgs,
  AgentChatCrossMachineBatchMoveArgs,
  AgentChatGetCrossMachineBatchMoveArgs,
  AgentChatRetryCrossMachineBatchMoveArgs,
  AgentChatCrossMachineBatchSourceChangedArgs,
  AgentChatCrossMachineBatchSourceChangedResult,
  AgentChatResolveCrossMachineBatchMoveApprovalArgs,
  AgentChatCrossMachineBatchMoveRecord,
  AgentChatInterruptArgs,
  AgentChatInterruptResult,
  AgentChatStopTaskArgs,
  AgentChatStopTaskResult,
  AgentChatMessageSubagentArgs,
  AgentChatMessageSubagentResult,
  AgentChatControlSubagentResult,
  AgentChatRestoreCancelledQueueArgs,
  AgentChatRestoreCancelledQueueResult,
  AgentChatRecoverTurnArgs,
  AgentChatRecoverTurnResult,
  AgentChatRecoverCodexTurnArgs,
  AgentChatRecoverCodexTurnResult,
  AgentChatResolveUnprocessedMessageArgs,
  AgentChatResolveUnprocessedMessageResult,
  AgentChatReactToMessageResult,
  AgentChatRecoverContinuityArgs,
  AgentChatContinuityRecoveryResult,
  AgentChatListArgs,
  AgentChatModelInfo,
  AgentChatModelsArgs,
  AgentChatParallelLaunchState,
  AgentChatParallelLaunchStateArgs,
  AgentChatDismissPendingInputArgs,
  AgentChatRespondToInputArgs,
  AgentChatRespondToInputResult,
  AgentChatSendArgs,
  AgentChatSetParallelLaunchStateArgs,
  AgentChatSuggestLaneNameArgs,
  AgentChatFileRef,
  AutoLaneIdentitySuggestion,
  DraftClaimArgs,
  DraftCreateArgs,
  DraftDeleteArgs,
  DraftEntry,
  DraftUpdateArgs,
  AgentCliTypeArgs,
  AgentCliTypeResult,
  AgentChatSession,
  AgentChatSessionSummary,
  AgentChatRegenerateSessionMetadataArgs,
  AgentChatRegenerateSessionMetadataResult,
  AgentChatSubagentSnapshot,
  AgentChatSubagentListArgs,
  AgentChatKillDroidWorkerArgs,
  AgentChatSessionCapabilities,
  AgentChatSessionCapabilitiesArgs,
  AgentChatSteerArgs,
  AgentChatSteerResult,
  AgentChatCancelSteerArgs,
  AgentChatEditSteerArgs,
  AgentChatMoveSteerArgs,
  AgentChatLaunchDefaults,
  AgentChatDispatchSteerArgs,
  AgentChatDispatchSteerResult,
  AgentChatCancelDispatchedSteerArgs,
  AgentChatCancelDispatchedSteerResult,
  AgentChatUpdateSessionArgs,
  AgentChatSetScheduledWorkPausedArgs,
  AgentChatPrewarmDraftArgs,
  AgentChatPrewarmDraftResult,
  AgentChatSetScheduledWorkItemPausedArgs,
  AgentChatSetScheduledWorkItemPausedResult,
  AgentChatRunScheduledWorkNowArgs,
  AgentChatRunScheduledWorkNowResult,
  AgentChatSetScheduledWorkPausedResult,
  AgentChatCreateScheduledWorkArgs,
  AgentChatCreateScheduledWorkResult,
  AgentChatListScheduledWorkArgs,
  AgentChatScheduledWorkItem,
  AgentChatCancelScheduledWorkArgs,
  AgentChatCancelScheduledWorkResult,
  AgentChatResumeUsageLimitNowArgs,
  AgentChatResumeUsageLimitNowResult,
  AgentChatContinueUsageLimitOnAlternateArgs,
  AgentChatContinueUsageLimitOnAlternateResult,
  AgentChatSwitchAccountArgs,
  AgentChatSwitchAccountResult,
  AgentChatSetClaudeOutputStyleArgs,
  AgentChatSlashCommand,
  AgentChatSlashCommandsArgs,
  AgentChatContextUsage,
  AgentChatContextUsageArgs,
  AgentChatClaudeUsageArgs,
  ClaudeUsageReport,
  AgentChatRewindFilesArgs,
  AgentChatRewindFilesResult,
  AgentChatCopyTempAttachmentArgs,
  AgentChatFileSearchArgs,
  AgentChatFileSearchResult,
  AgentChatGetTurnFileDiffArgs,
  AgentTool,
  KeybindingOverride,
  KeybindingsSnapshot,
  ImportBranchLaneArgs,
  OnboardingDetectionResult,
  OnboardingStatus,
  LaneGitHubIssue,
  LaneLinearIssue,
  LaneListSnapshot,
  LaneDeleteLeftoverWorktree,
  LaneSummary,
  ListOperationsArgs,
  ListOverlapsArgs,
  ListLanesArgs,
  ListSessionsArgs,
  DeleteSessionArgs,
  ListTestRunsArgs,
  OperationRecord,
  ProjectConfigCandidate,
  ProjectConfigDiff,
  ProjectConfigSnapshot,
  ProjectConfigTrust,
  ProjectConfigValidationResult,
  ProjectBrowseInput,
  ProjectBrowseResult,
  ProjectDetail,
  ProjectPathInspection,
  ProjectIcon,
  ProjectInfo,
  OpenProjectBinding,
  RemoteOpenProjectBinding,
  CreateProjectInput,
  CreateProjectResult,
  CloneProjectInput,
  CloneProjectResult,
  ListMyGitHubReposInput,
  ListMyGitHubReposResult,
  PublishProjectInput,
  PublishProjectResult,
  RecentProjectSummary,
  PtyCreateArgs,
  PtyCreateResult,
  PtyDisposeArgs,
  PtyReleaseSignInHoldArgs,
  PtyReleaseSignInHoldResult,
  PtyDisposeResult,
  PtyResumeSessionArgs,
  PtyResumeSessionResult,
  PtySendToSessionArgs,
  PtySendToSessionResult,
  ChatTerminalActiveForChatArgs,
  ChatTerminalListArgs,
  ChatTerminalPreviewArgs,
  ChatTerminalReadArgs,
  ChatTerminalReattachArgs,
  ChatTerminalSignalArgs,
  ChatTerminalWriteArgs,
  RenameLaneArgs,
  RenameLaneBranchArgs,
  RenameLaneBranchResult,
  NewLaneDefaultsPatch,
  ResolveLaneBranchVarsResult,
  LaneBranchNameCheck,
  RebaseAbortArgs,
  RebasePushArgs,
  RebaseRollbackArgs,
  RebaseRun,
  RebaseStartArgs,
  RebaseStartResult,
  RiskMatrixEntry,
  PrepareConflictProposalArgs,
  RequestConflictProposalArgs,
  RunConflictPredictionArgs,
  UndoConflictProposalArgs,
  RunTestSuiteArgs,
  SessionDeltaSummary,
  SessionLifecycleSettings,
  SessionGitHubIssueLink,
  SessionJiraIssueLink,
  SessionLinearIssueLink,
  StopTestRunArgs,
  TerminalSessionDetail,
  TerminalSessionSummary,
  UpdateSessionMetaArgs,
  TestRunSummary,
  TestSuiteDefinition,
  UpdateLaneAppearanceArgs,
  WriteTextAtomicArgs,
  AiClaudeAvailability,
  AiDetectedAuth,
  AiFeatureKey,
  AiProviderConnections,
  AcpProviderDiagnostics,
  PinnedProviderToolStatus,
  AntigravitySignInCancelArgs,
  AntigravitySignInCompleteArgs,
  AntigravitySignInStartArgs,
  AntigravitySignInState,
  AgentCliLoginRefArgs,
  AgentCliLoginStartArgs,
  AgentCliLoginStatus,
  AgentCliLoginSubmitCodeArgs,
  AiApiKeyVerificationResult,
  AiProviderSignInCheck,
  AiVerifyProviderSignInArgs,
  AiConfig,
  AiSettingsStatus,
  OpenCodeAccountActionResult,
  OpenCodeAccountsResult,
  OpenCodeCloudConnectResult,
  OpenCodeOAuthStartResult,
  OpenCodeOAuthStatusEvent,
  OpenCodeProviderAuthMethods,
  OpenCodeRuntimeSnapshot,
  PiAuthStatusEvent,
  PiLoginMethod,
  PiLoginProvider,
  CursorSdkAuthEvent,
  CursorSdkAuthStatus,
  CursorSdkLoginResult,
  SyncDesktopConnectionDraft,
  SyncCloudRelayStatus,
  SyncDeviceRecord,
  SyncDeviceRuntimeState,
  SyncGetStatusArgs,
  SyncPeerDeviceType,
  SyncRoleSnapshot,
  SyncTransferReadiness,
  CtoAttentionState,
  CtoNeedsSnapshot,
  CtoGetStateArgs,
  CtoEnsureSessionArgs,
  CtoUpdateIdentityArgs,
  CtoSnapshot,
  CtoGetMemoryArgs,
  CtoUpdateNotesArgs,
  CtoUpdateOpenWorkArgs,
  CtoGetSkillArgs,
  CtoWriteSkillArgs,
  CtoWriteSkillResult,
  CtoDeleteSkillArgs,
  CtoSkillFile,
  CtoUndoLearnedArgs,
  CtoUndoLearnedResult,
  CtoArchiveQuery,
  CtoArchivePage,
  CtoRecallArchivedArgs,
  CtoRefreshContextResult,
  CtoMemorySnapshot,
  CtoGetLinearOAuthSessionArgs,
  CtoGetLinearOAuthSessionResult,
  CtoGetLinearIssuePickerDataResult,
  CtoCountLinearIssuesArgs,
  CtoCountLinearIssuesResult,
  CtoGetLinearIssueArgs,
  CtoCreateLinearIssueCommentArgs,
  LinearIssueCreateInput,
  LinearIssueCreateOptions,
  LinearProjectMilestone,
  LinearUploadResult,
  CtoLinearCustomView,
  CtoGetLinearViewPreferencesArgs,
  CtoUpdateLinearViewPreferencesArgs,
  CtoUpdateLinearViewPreferencesResult,
  LinearDisplayPreferences,
  CtoLinearRailData,
  CtoLinearDocument,
  CtoUpdateLinearIssueArgs,
  NormalizedLinearIssue,
  CtoLinearIssueComment,
  CtoLinearQuickView,
  CtoSearchLinearIssuesArgs,
  CtoSearchLinearIssuesResult,
  CtoRunProjectScanResult,
  CtoStartLinearOAuthResult,
  LinearConnectionStatus,
  CtoSetLinearTokenArgs,
  CtoSetLinearOAuthClientArgs,
  AdeUsageStats,
  GithubContributionCalendar,
  GetAdeUsageStatsArgs,
  GetAdeUsageCostBreakdownArgs,
  GetAdeUsageModelDetailArgs,
  SetAdeUsageModelPriceArgs,
  AdeUsageCostBreakdown,
  AdeUsageModelDetail,
  AdeUsagePriceOverrides,
  UsageResetCreditKind,
  UsageResetCreditResult,
  UsageSnapshot,
  BudgetCheckResult,
  BudgetCheckArgs,
  BudgetCapScope,
  BudgetCapProvider,
  BudgetCapConfig,
  ComputerUseArtifactListArgs,
  ComputerUseArtifactReviewArgs,
  ComputerUseArtifactBrokenRecord,
  ComputerUseArtifactDeleteArgs,
  ComputerUseArtifactDeleteResult,
  ComputerUseArtifactView,
  ComputerUseOwnerSnapshot,
  ComputerUseOwnerSnapshotArgs,
  LaneTemplate,
  UpdateOAuthRedirectConfigArgs,
  GenerateRedirectUrisArgs,
  EncodeOAuthStateArgs,
  DecodeOAuthStateArgs,
  CursorCloudAgentSummary,
  CursorCloudArtifactDownload,
  CursorCloudArtifactSummary,
  CursorCloudCreateRunRequest,
  CursorCloudCreateRunResult,
  CursorCloudFollowUpRequest,
  CursorCloudFollowUpResult,
  CursorCloudListAgentsResult,
  CursorCloudListRunsResult,
  CursorCloudRepository,
  CursorCloudOpenChatRequest,
  CursorCloudOpenChatResult,
  CursorCloudWatchMirrorRequest,
  CursorCloudStreamRunResult,
  CursorCloudFleetResult,
  CursorCloudFleetEvent,
  CursorCloudPullIntoLaneResult,
  CloudAgentArchiveArgs,
  CloudAgentLaunchArgs,
  CloudAgentList,
  CloudAgentListArgs,
  CloudAgentOpenResult,
  CloudAgentRef,
  CursorAgentUsage,
  CursorAgentUsageRequest,
  AgentToolsCacheSnapshot,
  AutoUpdatePreferences,
  UpdateInstallImpact,
  ExternalSessionListArgs,
  ExternalSessionImportArgs,
  ExternalSessionImportResult,
  ExternalSessionSummary,
  ExternalSessionDetail,
  DeletedChatDetailArgs,
  DeletedChatListArgs,
  DeletedChatListResult,
  DeletedChatRemoveArgs,
  DeletedChatRemoveResult,
  DeletedChatReopenArgs,
  DeletedChatReopenResult,
  ExternalSessionDetailArgs,
  ExternalSessionDetailUpdatedEvent,
  ProviderInstance,
  ProviderInstanceCreateResult,
  ProviderInstanceLoginCommand,
  ProviderInstanceProvider,
  ProviderInstanceRemoveResult,
  ProviderInstanceSettings,
  ProviderInstanceSettingsPatch,
  ProviderLoginStatus,
} from "../../../shared/types";
import type {
  ApiCredentialGetArgs,
  ApiCredentialListArgs,
  ApiCredentialRemoveArgs,
  ApiCredentialStoreArgs,
  ApiCredentialSummary,
} from "../../../shared/types/apiCredentials";
import type { Logger } from "../logging/logger";
import type { AdeDb } from "../state/kvDb";
import type { createLaneService } from "../lanes/laneService";
import { parseResolveLaneBranchVarsArgs } from "../lanes/laneBranchVarResolver";
import { normalizeLaneBranchVarValues } from "../../../shared/laneBranchName";
import type { createLaneEnvironmentService } from "../lanes/laneEnvironmentService";
import type { createLaneTemplateService } from "../lanes/laneTemplateService";
import type { createPortAllocationService } from "../lanes/portAllocationService";
import type { createLaneProxyService } from "../lanes/laneProxyService";
import {
  buildLaneEnvTeardown,
  ensureActiveLanePortLease,
  releaseLaneRuntimeResources,
  restoreUnarchivedLaneRuntime,
} from "../lanes/laneRuntimeLifecycle";
import { createArchiveService } from "../archive/archiveService";
import type {
  ArchiveActionResult,
  ArchiveListResult,
  ArchiveSummary,
} from "../../../shared/types/archive";
import { runLaneEnvironmentSetup, type LaneEnvironmentSetupDeps } from "../lanes/laneEnvironmentSetup";
import { resolveLaneOverlayContext } from "../lanes/laneOverlayContext";
import type { createOAuthRedirectService } from "../lanes/oauthRedirectService";
import type { createRuntimeDiagnosticsService } from "../lanes/runtimeDiagnosticsService";
import type { LaneWorktreeLockService } from "../lanes/laneWorktreeLockService";
import type { createSessionService } from "../sessions/sessionService";
import type { SessionDeltaService } from "../sessions/sessionDeltaService";
import type { createPtyService } from "../pty/ptyService";
import {
  computeAppResourceUsageSnapshot,
  createProcessMetricRowsCollector,
  processSampleReuseMs,
} from "../pty/resourceUsageSampling";
import type {
  AppResourceUsageAttributionSources,
  ProcessMetricRowsCollector,
  ProcessMetricSample,
  ResourceAttributionRoot,
} from "../pty/resourceUsageSampling";
import {
  type createDiffService,
  MAX_DIFF_SIDE_TEXT_BYTES,
  appendDiffTruncationNotice,
} from "../diffs/diffService";
import type { createFileService } from "../files/fileService";
import type { createProjectConfigService } from "../config/projectConfigService";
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
  type PiLoginResult,
} from "../ai/piAuthService";
import {
  addCursorSdkAuthStatusListener,
  cancelCursorSdkLogin,
  getCursorSdkAuthStatus,
  loginCursorSdk,
  logoutCursorSdk,
} from "../ai/cursorSdkAuth";
import { getLastFetchedAt as getModelsDevLastFetchedAt, refreshNow as refreshModelsDevNow } from "../ai/modelsDevService";
import { listHarnessRouteCatalog, probeOpenCodeKeyModelsInBackground } from "../chat/harnessRouteCatalog";
import { testHarnessRoute } from "../chat/harnessRouteTest";
import type { HarnessRouteCatalog, HarnessRouteTestResult } from "../../../shared/harnessRoutes";
import type { createTestService } from "../tests/testService";
import type { createGitOperationsService } from "../git/gitOperationsService";
import type { createOperationService } from "../history/operationService";
import type { createConflictService } from "../conflicts/conflictService";
import type { createJobEngine } from "../jobs/jobEngine";
import {
  type createTranscriptionService,
  type TranscriptionResult,
  type TranscriptionStatus,
  TranscriptionError,
} from "../transcription/transcriptionService";
import {
  requestMicrophoneAccess,
  type MicrophoneAccessResult,
} from "../transcription/microphoneAccess";
import type { createAiIntegrationService } from "../ai/aiIntegrationService";
import { fetchAdeLatestRelease, type createGithubService } from "../github/githubService";
import {
  createAccountBridge,
  createBrainAccountActionCaller,
  createBrainRefreshBroker,
} from "../account/accountBridge";
import { createAccountVaultBridge } from "../account/accountVaultBridge";
import { cloudAccountChanged, registerCloudIpc } from "../adeCloud/registerCloudIpc";
import { cloudMachineAsleep } from "../adeCloud/cloudWakeHook";
import { registerAdeCloudReadIpc } from "../adeCloud/adeCloudReadIpc";
import { registerCloudLaneLifeIpc } from "../adeCloud/registerCloudLaneLifeIpc";
import { registerMachineConnectIpc } from "../machines/registerMachineConnectIpc";
import type { MachineWakeResult } from "../machines/machineConnector";
import { registerCloudLaneLaunchIpc } from "../adeCloud/registerCloudLaneLaunchIpc";
import { registerCloudPhoneViewIpc } from "../adeCloud/registerCloudPhoneViewIpc";
import { getMachineMainLogger } from "../logging/machineLogger";
import { startStartupLoopStallWatch, takeStartupLoopStalls } from "../logging/startupLoopStalls";
import { registerCloudSavedChatsIpc } from "../cloudChats/registerCloudSavedChatsIpc";
import { createMcpRegistryService } from "../mcp/mcpRegistryService";
import { createComposioAccountClient } from "../../../shared/composioAccountClient";
import { clearComposioActiveCache, writeComposioActiveCache } from "../composio/composioAppsCache";
import { createMacAppsService } from "../macApps/macAppsService";
import { getOrCreateLocalAccountMachineIdentity } from "../account/localMachineIdentity";
import type {
  ComposioApprovalDecision,
  ComposioApprovalStatus,
  ComposioProjectsScope,
  ComposioTierPolicy,
  ComposioWhereScope,
} from "../../../shared/composioConnections";
import type { MacAppId, MacAppSettings } from "../../../shared/types/macAppsIntegration";
import type { McpRegistryServer } from "../../../shared/mcpRegistry";
import type {
  McpRegistryCheck,
  McpRegistryContext,
  McpRegistryImportResult,
  McpRegistryResult,
  McpRegistryScan,
  McpRegistrySecretRef,
  McpRegistrySignInResult,
} from "../../../shared/types/mcpRegistry";
import {
  createAccountMigrationRunner,
  createAccountMigrationStartRetry,
  getOpenAccountContexts,
} from "../account/accountMigrationRunner";
import { ACCOUNT_SETTINGS_UNAVAILABLE_MESSAGE, createAccountSettingsSyncService } from "../account/accountSettingsSync";
import { BOT_SETTING_SCOPE, parseBotRows } from "../../../shared/botRegistry";
import type { BotEvent, BotRegistryParse } from "../../../shared/types/bots";
import {
  assertProjectCtoScout,
  botRegistryRowsOf,
  BOTS_LIMIT_SENTENCE,
  botRegistryChangeNeedsRegistry,
  planBotRegistryChange,
  readBotRegistryChange,
} from "../bots/botRegistryWrites";
import { startBotEventStream, type BotEventStream } from "../bots/botEventStream";
import { createDesktopProjectRecords } from "../projects/desktopProjectRecords";
import { createDesktopProjectNames, projectNamesOnThisComputer } from "../projects/desktopProjectNames";
import { repositoryKeysOnThisComputer, withMainFolders } from "../../../../../ade-cli/src/services/projects/accountProjectAliases";
import type { ProjectDisplayNames, ProjectDisplayNameSetArgs, ProjectDisplayNameSetResult } from "../../../shared/types/projectDisplayName";
import { pruneOrphanedPresetConfigHomesFromMachine } from "../chat/harnessPresetConfigHomes";
import { readHarnessPresetsFromMachine } from "../chat/harnessPresetSettings";
import { captureAutomationTestAnalytics, captureGhAccountSharingAnalytics, captureMcpServerSignInAnalytics, capturePresetAnalytics, captureProviderAccountSettingsChange, captureWebhookUrlCreatedAnalytics, providerAccountAnalyticsCapture } from "../analytics/featureProductAnalytics";
import type {
  AccountSettingRow,
  AccountSettingsPullState,
  AccountSettingsResult,
  AccountSettingsWriteOptions,
} from "../../../shared/types/accountSettings";
import {
  FAST_MODE_SETTING_KEY,
  FAST_MODE_SETTING_SCOPE,
} from "../../../shared/fastModePolicy";
import { ACCOUNT_SCOPE_ALL } from "../../../shared/accountSettingsScope";
import { coerceAccountProjectListResult, type AccountProjectChangeResult, type AccountProjectListResult } from "../../../shared/accountProject";
import { PROVIDER_LOGINS_CLOUD_SETTING } from "../../../shared/providerLoginsCloudSetting";
import type { createPrService } from "../prs/prService";
import type { createPrPollingService } from "../prs/prPollingService";
import type { PrWatchService } from "../prs/prWatchService";
import type { TerminalWatchService } from "../pty/terminalWatchService";
import { readTerminalListWatchesArgs, readTerminalUnwatchArgs, readTerminalWatchArgs } from "../../../shared/terminalWatch";
import type { PrShellLinkWatcher } from "../prs/prShellLinkWatcher";
import type { AgentChatRestartSessionResult } from "../../../shared/types/chat";
import { parsePrWatchMode, type GetPrChatWatchArgs, type PrChatWatchSummary, type SetPrChatWatchArgs } from "../../../shared/prWatch";
import type { ResolvePrMediaResult } from "../../../shared/githubMedia";
import type { createSearchService } from "../search/searchService";
import type { createExternalSessionsService } from "../externalSessions/externalSessionsService";
import { isExternalSessionProvider } from "../../../shared/types/externalSessions";
import {
  loadExternalSessionDetail,
  normalizeExternalSessionDetailArgs,
  startExternalSessionDetailWatch,
  stopExternalSessionDetailWatch,
  stopExternalSessionDetailWatchesForSender,
} from "../externalSessions/externalSessionDetail";
import type { createAgentChatService } from "../chat/agentChatService";
import type { createComputerUseArtifactBrokerService } from "../computerUse/computerUseArtifactBrokerService";
import { buildComputerUseOwnerSnapshot } from "../computerUse/controlPlane";
import type { createIosSimulatorService } from "../ios/iosSimulatorService";
import type { MacDesktopServiceApi } from "../../../shared/types/macDesktop";
import type { AndroidEmulatorServiceApi } from "../../../shared/types/androidEmulator";
import { createMacDesktopEscapeHotkey } from "../macDesktop/macDesktopEscapeHotkey";
import type { createAppControlService } from "../appControl/appControlService";
import type { createBuiltInBrowserService } from "../builtInBrowser/builtInBrowserService";
import {
  isBuiltInBrowserCaptureUnavailableError,
  isBuiltInBrowserNoTabError,
} from "../builtInBrowser/builtInBrowserService";
import { BUILT_IN_BROWSER_PARTITION } from "../builtInBrowser/builtInBrowserConstants";
import {
  BUILT_IN_BROWSER_TAB_LIMIT_DEFAULT,
  parseBuiltInBrowserSettingsPatch,
} from "../../../shared/types/builtInBrowser";
import { createRemoteRequestClaims } from "../builtInBrowser/remoteRequestClaims";
import { runRemoteAgentBrowserCall } from "../builtInBrowser/builtInBrowserRemoteCalls";
import {
  createBrowserLoginImportService,
  type BrowserLoginImportService,
} from "../builtInBrowser/loginImport";
import { ipcHandlerTimeoutMs, PROJECT_ACCOUNT_LIST_TIMEOUT_MS, readRuntimeActionRequest } from "./ipcTimeouts";
import { readGlobalState, readGlobalStateForUpdate, writeGlobalState, reorderRecentProjects, setRecentProjectPinned, recentProjectKey, addRecentProjectsWithoutEviction } from "../state/globalState";
import { discoverOnboardingProjects, listOnboardingProjectChats } from "../onboarding/onboardingDiscoveryClient";
import { resolveOnboardingFolder } from "../onboarding/onboardingProjectDiscovery";
import type { RecentProject } from "../state/globalState";
import type { createKeybindingsService } from "../keybindings/keybindingsService";
import type { createAgentToolsService } from "../agentTools/agentToolsService";
import type { createDevToolsService } from "../devTools/devToolsService";
import type { createOnboardingService } from "../onboarding/onboardingService";
import {
  getSharedAccountAuthService,
  setSharedAccountRefreshBroker,
} from "../../../../../ade-cli/src/services/account/sharedAccountAuthService";
import { readLocalAccountMachineKey } from "../../../../../ade-cli/src/services/account/accountMachineSignOut";
import { readMachinesForgottenAt, recordMachinesForgotten } from "../remoteRuntime/machinesForgottenMarker";
import { setCloudApiMachineIdentity } from "../../../shared/cloudApiClient";
import { resolveMachineAdeLayout } from "../../../../../ade-cli/src/services/projects/machineLayout";
import { getMachineProviderInstanceStore } from "../../../../../ade-cli/src/services/providerInstances/providerInstanceStore";
import type { PushRelayClient } from "../../../../../ade-cli/src/services/push/pushRelayClient";
import type { DevToolsCheckResult } from "../../../shared/types/devTools";
import type { createAutomationService } from "../automations/automationService";
import type { createAutomationPlannerService } from "../automations/automationPlannerService";
import type { createAutomationIngressService } from "../automations/automationIngressService";
import type { LinearIngressService, LinearIngressStatus } from "../automations/linearIngressService";
import type { CursorCloudIngressService } from "../automations/cursorCloudIngressService";
import type { CursorCloudFleetService } from "../chat/cursorCloudFleetService";
import type { CloudAgentsService } from "../chat/cloudAgentsService";
import type { createGithubPollingService } from "../automations/githubPollingService";
import { ADE_ACTION_ALLOWLIST, getAdeActionDomainServices, listAllowedAdeActionNames } from "../adeActions/registry";
import { createSessionBoardMoveActions } from "../adeActions/sessionBoardMove";
import type { AdeRuntime } from "../../../../../ade-cli/src/bootstrap";
import type { ProxyService } from "../../../../../ade-cli/src/services/proxy/proxyService";
import { ADE_WELCOME_VIDEO_ID, ADE_WELCOME_VIDEO_VERSION } from "../../../shared/welcomeVideo";
import type {
  SubscriptionProxySetDisabledArgs,
  SubscriptionProxySignInArgs,
  SubscriptionProxySignOutArgs,
} from "../../../shared/types/subscriptionProxy";

import type { createCtoStateService } from "../cto/ctoStateService";
import type { CtoMemoryService } from "../cto/ctoMemoryService";
import { UNAVAILABLE_CAPTURE_GESTURE_HEALTH } from "../capture/captureGestureState";
import type { createLinearCredentialService } from "../cto/linearCredentialService";
import { createLinearOAuthService, type LinearOAuthService } from "../cto/linearOAuthService";
import type { LocalRuntimeConnectionPool } from "../localRuntime/localRuntimeConnectionPool";
import {
  LOCAL_RUNTIME_SYNC_STATUS_READ_TIMEOUT_MS,
  LOCAL_RUNTIME_SYNC_TIMEOUT_MS,
  localRuntimeActionTimeoutMs,
} from "../localRuntime/localRuntimeTimeoutPolicy";
import { createProjectRecoveryService, ProjectRecoveryService, restartBrainForRepair } from "../runtime/projectRecoveryService";
import type { ProjectDataRestoreResult, ProjectDataStatus, ProjectRecoveryDiagnosis, ProjectRepairReport } from "../../../shared/types/recovery";
import { forgetLocalProjectDatabaseIdentity, ProjectRegistry } from "../../../../../ade-cli/src/services/projects/projectRegistry";
import { CloudComputerAsleepError, RemoteProjectNotFoundError, registerRuntimeBridge } from "./runtimeBridge";
import type { createLinearIssueTracker } from "../cto/linearIssueTracker";
import {
  defaultLinearDisplayPreferences,
  emptyLinearRailData,
  linearDisplayFallbackUpdate,
} from "../../../shared/linearDisplayPreferences";
import type { createUsageTrackingService } from "../usage/usageTrackingService";
import type { createStorageInsightsService } from "../storage/storageInsightsService";
import type { ProjectHealthService } from "../../../../../ade-cli/src/services/projects/projectHealth/projectHealthService";
import type { ProjectHealthFixArgs, ProjectHealthFixResult, ProjectHealthIgnoreArgs, ProjectHealthReport, ProjectHealthUnignoreArgs } from "../../../shared/types/projectHealth";
import type {
  MaintenanceRunReport,
  DeletedLaneChatsSummary,
  StorageItem,
  RuntimeHealthSnapshot,
  StorageCleanupPreview,
  StorageCleanupResult,
  StorageCleanupTarget,
  StorageCompressionResult,
  StorageCopySize,
  StorageSnapshot,
} from "../../../shared/types/storage";
import { measureProjectCopySize } from "../storage/projectCopySize";
import type { createBudgetCapService } from "../usage/budgetCapService";
import type { createSyncHostService } from "../sync/syncHostService";
import type { createSyncService } from "../sync/syncService";
import {
  buildLaneListSnapshots,
  buildLanePresenceByLaneId,
  decorateLaneSummariesWithPresence,
} from "../lanes/laneListSnapshotService";
import type { AdeProjectService } from "../projects/adeProjectService";
import type { ConfigReloadService } from "../projects/configReloadService";
import { projectCloneFailureKind, type createProjectScaffoldService, type ProjectCloneFailureKind } from "../projects/projectScaffoldService";
import type { createAdeCliService } from "../cli/adeCliService";
import { getErrorMessage, isPathEscapeError, isRecord, nowIso, resolvePathWithinRoot } from "../shared/utils";
import { withDeadline, withTimeout } from "../shared/withTimeout";
import { createComputerUseArtifactPath, toProjectArtifactUri } from "../computerUse/localComputerUse";
import { prepareMcpAppDocument, prepareSceneDocument } from "../scenes/sceneDocumentStore";
import {
  buildMcpAppContentSecurityPolicy,
  MCP_APP_LIMITS,
  type McpAppGetArgs,
  type McpAppGetResult,
  type McpAppGrantsArgs,
  type McpAppGrantsResult,
  type McpAppRequestArgs,
  type McpAppRequestResult,
  type McpAppRevokeGrantArgs,
} from "../../../shared/mcpApp";
import {
  resolveSceneCaptureRect,
  decodeScenePngDataUrl,
  type SceneCaptureRect,
} from "../scenes/sceneSnapshot";
import {
  fileSceneStill,
  requireSceneStillScopeKey,
  resolveSceneStillOwner,
  sceneStillFileLabel,
  SceneStillScopeKeyError,
} from "../scenes/sceneStills";
import { SCENE_LIMITS, type SceneStillRecord } from "../../../shared/chatScene";
import { probeLocalhostPort } from "../probeLocalhostPort";
import type { ProcessRegistryService } from "../runtime/processRegistryService";
import { openExternalUrl } from "../shared/externalLinks";
import {
  diagnosticReportRoots,
  resolveRevealableDiagnosticReport,
} from "../diagnostics/diagnosticReportService";
import type { AutoDiagnosticsService } from "../diagnostics/autoDiagnosticsService";
import {
  MAX_AUTO_DIAGNOSTICS_PER_WINDOW,
  MAX_MANUAL_DIAGNOSTICS_PER_WINDOW,
} from "../diagnostics/autoDiagnosticsStore";
import type {
  DiagnosticReportRequestPayload,
  DiagnosticsAutoSentPayload,
  DiagnosticsManualSendOptions,
  DiagnosticsManualSendResult,
  DiagnosticsPrepareResult,
  DiagnosticsSharingStatus,
} from "../../../shared/types/diagnostics";
import { buildPublicIssueUrl, osFamilyOf } from "../../../shared/publicIssueLink";
import { listWebhookAutomations } from "../automations/webhookAutomationFactory";
import { rendererCspHookCounts } from "../../rendererCsp";
import { BRAND } from "../../../shared/brand";
import { ADE_DIR_NAME_PATTERN, resolveDefaultAdeHome } from "../../../shared/adeDirNames";

const APP_RESOURCE_USAGE_CACHE_MS = 900;
type AppResourceUsageMode = "fresh" | "calm-ok";
const appResourceUsageCache = new Map<AppResourceUsageMode, {
  contexts: AppResourceUsageContext[];
  localRuntimeConnectionPool?: LocalRuntimeConnectionPool | null;
  sampledAtMs: number;
  snapshot: AppResourceUsageSnapshot;
}>();
const appResourceUsageInFlight = new Map<AppResourceUsageMode, {
  contexts: AppResourceUsageContext[];
  localRuntimeConnectionPool?: LocalRuntimeConnectionPool | null;
  promise: Promise<AppResourceUsageSnapshot>;
}>();
let appProcessMetricRowsCollector: ProcessMetricRowsCollector | null = null;

/**
 * The last machine-wide `ps`, and how long a calm-ok caller (the top bar's
 * pressure check) may reuse it: see `processSampleReuseMs`. null until the
 * snapshot that `ps` produced is judged.
 */
let lastProcessSample: { sample: ProcessMetricSample; atMs: number; reuseMs: number | null } | null = null;

function processRowsCollectorFor(mode: AppResourceUsageMode): ProcessMetricRowsCollector {
  const base = getAppProcessMetricRowsCollector();
  return {
    collect: async () => {
      const kept = lastProcessSample;
      if (mode === "calm-ok" && kept?.reuseMs && Date.now() - kept.atMs < kept.reuseMs) {
        return kept.sample;
      }
      const sample = await base.collect();
      lastProcessSample = { sample, atMs: Date.now(), reuseMs: null };
      return sample;
    },
    dispose: () => base.dispose(),
  };
}

/**
 * `runtimeActor` is stamped by the RPC server on an agent's or the CTO's call
 * and never by a renderer. A renderer's copy is dropped here, so a payload
 * cannot claim to be the CTO or name a launcher.
 */
function withoutRendererRuntimeActor<T extends { runtimeActor?: unknown }>(arg: T): T {
  if (!arg || typeof arg !== "object" || !("runtimeActor" in arg)) return arg;
  const { runtimeActor: _rendererValue, ...rest } = arg;
  return rest as T;
}

function getAppProcessMetricRowsCollector(): ProcessMetricRowsCollector {
  if (!appProcessMetricRowsCollector) {
    const collector = createProcessMetricRowsCollector();
    appProcessMetricRowsCollector = collector;
    app.once("will-quit", () => collector.dispose());
  }
  return appProcessMetricRowsCollector;
}

type AppResourceUsageContext = Pick<AppContext, "processRegistry" | "ptyService" | "sessionService">;

function collectRuntimeOwnedPtyRoots(
  sessionService?: ReturnType<typeof createSessionService> | null,
  processRegistry?: ProcessRegistryService | null,
): { activePtyCount: number; ownerPids: number[] } {
  const isLiveSessionOwner = (session: {
    ownerPid?: number | null;
    ownerProcessStartedAt?: string | null;
  }): boolean => {
    if (!processRegistry) return false;
    if (session.ownerPid == null || session.ownerPid === process.pid) return false;
    const startedAt = typeof session.ownerProcessStartedAt === "string"
      ? session.ownerProcessStartedAt.trim()
      : "";
    return startedAt
      ? processRegistry.isProcessIdentityLive(session.ownerPid, startedAt)
      : processRegistry.isPidLive(session.ownerPid);
  };
  const runningSessions = sessionService
    ? sessionService
      .list({ status: "running", limit: null })
      .filter(isLiveSessionOwner)
    : [];
  return {
    activePtyCount: runningSessions.length,
    ownerPids: runningSessions
      .map((session) => session.ownerPid)
      .filter((pid): pid is number => typeof pid === "number" && Number.isFinite(pid) && pid > 0 && pid !== process.pid),
  };
}

function getSystemMemoryMB(): { freeMemoryMB: number | null; totalMemoryMB: number | null } {
  const electronProcess = process as NodeJS.Process & {
    getSystemMemoryInfo?: () => { free?: number; total?: number };
  };
  const read = electronProcess.getSystemMemoryInfo;
  if (typeof read !== "function") {
    return { freeMemoryMB: null, totalMemoryMB: null };
  }
  try {
    const info = read();
    const round = (value: number): number | null => (
      Number.isFinite(value) ? Math.round(value) : null
    );
    return {
      freeMemoryMB: round((info.free ?? 0) / 1024),
      totalMemoryMB: round((info.total ?? 0) / 1024),
    };
  } catch {
    return { freeMemoryMB: null, totalMemoryMB: null };
  }
}

function collectAppResourceAttributionSources(
  contexts: AppResourceUsageContext[],
  localRuntimeConnectionPool?: LocalRuntimeConnectionPool | null,
): AppResourceUsageAttributionSources {
  let activePtyCount = 0;
  const desktopPtyRoots: ResourceAttributionRoot[] = [];
  const adePtyHostPids = new Set<number>();
  for (const ctx of contexts) {
    const attribution = ctx.ptyService?.getResourceAttribution?.();
    if (attribution) {
      activePtyCount += attribution.activePtyCount;
      desktopPtyRoots.push(...attribution.roots);
    }
    const runtimeOwned = collectRuntimeOwnedPtyRoots(ctx.sessionService, ctx.processRegistry);
    activePtyCount += runtimeOwned.activePtyCount;
    for (const pid of runtimeOwned.ownerPids) adePtyHostPids.add(pid);
  }
  const adeRuntimePids = new Set<number>();
  for (const pid of localRuntimeConnectionPool?.getRuntimeProcessIds?.() ?? []) {
    if (typeof pid === "number" && Number.isFinite(pid) && pid > 0 && pid !== process.pid) {
      adeRuntimePids.add(pid);
      adePtyHostPids.delete(pid);
    }
  }
  return {
    adeRuntimePids: Array.from(adeRuntimePids),
    adePtyHostPids: Array.from(adePtyHostPids),
    desktopPtyRoots,
    activePtyCount,
  };
}

function sameAppResourceUsageContexts(
  first: AppResourceUsageContext[],
  second: AppResourceUsageContext[],
): boolean {
  return first.length === second.length && first.every((ctx, index) => ctx === second[index]);
}

// One in-flight sample serves every caller (all windows/projects); the newest
// completed snapshot is cached and republished until it goes stale. A slow or
// failed `ps` never blocks Electron main — collection is fully asynchronous.
function getCachedAppResourceUsageSnapshot(
  contexts: AppResourceUsageContext[],
  localRuntimeConnectionPool?: LocalRuntimeConnectionPool | null,
  mode: AppResourceUsageMode = "calm-ok",
): Promise<AppResourceUsageSnapshot> {
  const now = Date.now();
  const cached = appResourceUsageCache.get(mode);
  if (
    cached
    && sameAppResourceUsageContexts(cached.contexts, contexts)
    && cached.localRuntimeConnectionPool === localRuntimeConnectionPool
    && now - cached.sampledAtMs < APP_RESOURCE_USAGE_CACHE_MS
  ) {
    return Promise.resolve(cached.snapshot);
  }
  const inFlight = appResourceUsageInFlight.get(mode);
  if (
    inFlight
    && sameAppResourceUsageContexts(inFlight.contexts, contexts)
    && inFlight.localRuntimeConnectionPool === localRuntimeConnectionPool
  ) {
    return inFlight.promise;
  }
  const promise = computeAppResourceUsageSnapshot(
    {
      getElectronMetrics: () => app.getAppMetrics(),
      getSystemMemoryMB,
      collector: processRowsCollectorFor(mode),
    },
    collectAppResourceAttributionSources(contexts, localRuntimeConnectionPool),
  ).then((snapshot) => {
    // The reuse window is judged on the snapshot the newest `ps` produced,
    // never on one that reused it, so a reuse window cannot extend itself.
    const kept = lastProcessSample;
    if (kept && kept.reuseMs === null && snapshot.processSample?.sampledAt === kept.sample.sampledAt) {
      kept.reuseMs = processSampleReuseMs(snapshot);
    }
    appResourceUsageCache.set(mode, {
      contexts: [...contexts],
      localRuntimeConnectionPool,
      sampledAtMs: Date.now(),
      snapshot,
    });
    return snapshot;
  }).finally(() => {
    if (appResourceUsageInFlight.get(mode)?.promise === promise) appResourceUsageInFlight.delete(mode);
  });
  appResourceUsageInFlight.set(mode, {
    contexts: [...contexts],
    localRuntimeConnectionPool,
    promise,
  });
  return promise;
}

export type AppContext = {
  db: AdeDb | null;
  logger: Logger;
  project: ProjectInfo;
  hasUserSelectedProject: boolean;
  projectId: string;
  adeDir: string;
  getActiveRpcConnectionCount?: (() => number) | null;
  disposeTimers?: Array<ReturnType<typeof setTimeout>>;
  disposeHeadWatcher: () => void;
  keybindingsService: ReturnType<typeof createKeybindingsService> | null;
  agentToolsService: ReturnType<typeof createAgentToolsService> | null;
  adeCliService: ReturnType<typeof createAdeCliService>;
  devToolsService: ReturnType<typeof createDevToolsService> | null;
  onboardingService: ReturnType<typeof createOnboardingService> | null;
  laneService: ReturnType<typeof createLaneService> | null;
  laneWorktreeLockService?: LaneWorktreeLockService | null;
  laneEnvironmentService: ReturnType<typeof createLaneEnvironmentService> | null;
  laneTemplateService: ReturnType<typeof createLaneTemplateService> | null;
  portAllocationService: ReturnType<typeof createPortAllocationService> | null;
  laneProxyService: ReturnType<typeof createLaneProxyService> | null;
  proxyService?: ProxyService | null;
  getProxyService?: () => ProxyService;
  oauthRedirectService: ReturnType<typeof createOAuthRedirectService> | null;
  runtimeDiagnosticsService: ReturnType<typeof createRuntimeDiagnosticsService> | null;
  sessionService: ReturnType<typeof createSessionService> | null;
  processRegistry?: ProcessRegistryService | null;
  ptyService: ReturnType<typeof createPtyService> | null;
  diskPressureMonitor?: DiskPressureMonitor | null;
  diffService: ReturnType<typeof createDiffService> | null;
  fileService: ReturnType<typeof createFileService> | null;
  operationService: ReturnType<typeof createOperationService> | null;
  gitService: ReturnType<typeof createGitOperationsService> | null;
  conflictService: ReturnType<typeof createConflictService> | null;
  aiIntegrationService: ReturnType<typeof createAiIntegrationService> | null;
  agentChatService: ReturnType<typeof createAgentChatService> | null;
  computerUseArtifactBrokerService: ReturnType<typeof createComputerUseArtifactBrokerService> | null;
  iosSimulatorService?: ReturnType<typeof createIosSimulatorService> | null;
  /**
   * The lane's private macOS screen.
   *
   * Optional and nullable for the same reason the simulator is: a non-macOS
   * host never constructs it, and the runtime-backed build resolves it through
   * the `mac_desktop` action domain rather than through this field. Every
   * handler below states the absence instead of dereferencing null.
   */
  macDesktopService?: MacDesktopServiceApi | null;
  /**
   * The lane's Android emulator. Built on every host OS by the embedded
   * desktop host; a runtime-backed build reaches it through the
   * `android_emulator` action domain instead, so it may be absent here.
   */
  androidEmulatorService?: AndroidEmulatorServiceApi | null;
  appControlService?: ReturnType<typeof createAppControlService> | null;
  builtInBrowserService?: ReturnType<typeof createBuiltInBrowserService> | null;
  githubService: ReturnType<typeof createGithubService>;
  projectScaffoldService: ReturnType<typeof createProjectScaffoldService>;
  prService: ReturnType<typeof createPrService> | null;
  prPollingService: ReturnType<typeof createPrPollingService> | null;
  prWatchService: PrWatchService | null;
  terminalWatchService?: TerminalWatchService | null;
  /** Links PRs a chat's `gh pr create` / `gh pr merge` made to that chat. */
  prShellLinkWatcher?: PrShellLinkWatcher | null;
  searchService?: ReturnType<typeof createSearchService> | null;
  externalSessionsService?: ReturnType<typeof createExternalSessionsService> | null;
  jobEngine: ReturnType<typeof createJobEngine> | null;
  automationService: ReturnType<typeof createAutomationService> | null;
  automationPlannerService: ReturnType<typeof createAutomationPlannerService> | null;
  automationIngressService?: ReturnType<typeof createAutomationIngressService> | null;
  linearIngressService?: LinearIngressService | null;
  cursorCloudIngressService?: CursorCloudIngressService | null;
  cursorCloudFleetService?: CursorCloudFleetService | null;
  cloudAgentsService?: CloudAgentsService | null;
  githubPollingService?: ReturnType<typeof createGithubPollingService> | null;
  projectConfigService: ReturnType<typeof createProjectConfigService> | null;
  projectSecretService?: ReturnType<typeof createProjectSecretService> | null;
  testService: ReturnType<typeof createTestService> | null;
  sessionDeltaService?: SessionDeltaService | null;
  ctoStateService?: ReturnType<typeof createCtoStateService> | null;
  ctoMemoryService?: CtoMemoryService | null;
  adeProjectService?: AdeProjectService | null;
  linearCredentialService?: ReturnType<typeof createLinearCredentialService> | null;
  linearIssueTracker?: ReturnType<typeof createLinearIssueTracker> | null;
  usageTrackingService?: ReturnType<typeof createUsageTrackingService> | null;
  storageInsightsService?: ReturnType<typeof createStorageInsightsService> | null;
  projectHealthService?: ProjectHealthService | null;
  budgetCapService?: ReturnType<typeof createBudgetCapService> | null;
  configReloadService?: ConfigReloadService | null;
  syncHostService?: ReturnType<typeof createSyncHostService> | null;
  syncService?: ReturnType<typeof createSyncService> | null;
  rpcSocketServer?: NetServer;
  rpcSocketPath?: string;
  autoUpdateService?: ReturnType<typeof createAutoUpdateService> | null;
  keepAwakeService?: KeepAwakeService | null;
  keepAwakeAction?: (action: string, args?: Record<string, unknown>) => Promise<unknown>;
  /** This machine's own brain's `remote_mcp` domain (Settings → ADE MCP). */
  remoteMcpAction?: (action: string, args?: Record<string, unknown>) => Promise<unknown>;
  keepAwakeMigrateLegacy?: () => Promise<boolean>;
  agentToolsCacheService?: AgentToolsCacheService | null;
  updateInstallImpactProvider?: (() => Promise<UpdateInstallImpact>) | null;
  transcriptionService?: ReturnType<typeof createTranscriptionService> | null;
};

type AppContextWith<K extends keyof AppContext> = AppContext & {
  [P in K]-?: NonNullable<AppContext[P]>;
};

function requireAppContextValue<K extends keyof AppContext>(
  ctx: AppContext,
  key: K,
): NonNullable<AppContext[K]> {
  const value = ctx[key];
  if (value == null) {
    throw new Error(
      `This project action is unavailable until ${BRAND.NAME} is connected to the project runtime. Reopen the project or wait for the runtime to connect.`,
    );
  }
  return value as NonNullable<AppContext[K]>;
}

function requireAppContextServices<K extends keyof AppContext>(
  ctx: AppContext,
  keys: readonly K[],
): asserts ctx is AppContextWith<K> {
  for (const key of keys) {
    requireAppContextValue(ctx, key);
  }
}

function clampLayout(layout: DockLayout): DockLayout {
  const out: DockLayout = {};
  for (const [k, v] of Object.entries(layout)) {
    if (!Number.isFinite(v)) continue;
    out[k] = Math.max(0, Math.min(100, v));
  }
  return out;
}

const AI_USAGE_FEATURE_KEYS: AiFeatureKey[] = [
  "narratives",
  "conflict_proposals",
  "terminal_summaries",
  "initial_context"
];

function isDatabaseClosedError(error: unknown): boolean {
  return error instanceof Error && /database closed/i.test(error.message);
}

function getUnavailableAiStatus(): AiSettingsStatus {
  return {
    mode: "guest",
    availableProviders: {
      claude: {
        binary: {
          present: false,
          source: "missing",
          path: null,
        },
        auth: {
          ready: false,
          mode: "none",
          detail: "AI integration service unavailable.",
        },
      },
      codex: false,
      cursor: false,
      droid: false,
    },
    models: {
      claude: [],
      codex: [],
      cursor: [],
      droid: [],
    },
    detectedAuth: [],
    providerConnections: {
      claude: {
        provider: "claude",
        authAvailable: false,
        runtimeDetected: false,
        runtimeAvailable: false,
        usageAvailable: false,
        path: null,
        blocker: "AI integration service unavailable.",
        lastCheckedAt: new Date(0).toISOString(),
        sources: [],
      },
      codex: {
        provider: "codex",
        authAvailable: false,
        runtimeDetected: false,
        runtimeAvailable: false,
        usageAvailable: false,
        path: null,
        blocker: "AI integration service unavailable.",
        lastCheckedAt: new Date(0).toISOString(),
        sources: [],
      },
      cursor: {
        provider: "cursor",
        authAvailable: false,
        runtimeDetected: false,
        runtimeAvailable: false,
        usageAvailable: false,
        path: null,
        blocker: "AI integration service unavailable.",
        lastCheckedAt: new Date(0).toISOString(),
        sources: [],
      },
      droid: {
        provider: "droid",
        authAvailable: false,
        runtimeDetected: false,
        runtimeAvailable: false,
        usageAvailable: false,
        path: null,
        blocker: "AI integration service unavailable.",
        lastCheckedAt: new Date(0).toISOString(),
        sources: [],
      },
    },
    features: AI_USAGE_FEATURE_KEYS.map((feature) => ({
      feature,
      enabled: false,
      dailyUsage: 0,
      dailyLimit: null,
    })),
    runtimeConnections: {},
    availableModelIds: [],
    opencodeBinaryInstalled: false,
    opencodeBinarySource: "missing" as const,
    opencodeInventoryError: null,
    opencodeProviders: [],
  };
}

function redactedCliAuthFromStatuses(
  cliStatuses: Awaited<ReturnType<typeof detectCliAuthStatuses>>,
): AiDetectedAuth[] {
  return cliStatuses
    .filter((status) => status.installed)
    .map((status) => ({
      type: "cli-subscription" as const,
      cli: status.cli,
      path: status.path ?? status.cli,
      authenticated: status.authenticated,
      verified: status.verified,
    }));
}

/**
 * How long a plain status read may take, with or without a project, before
 * the window gets a fallback status instead of an IPC timeout. A cold Windows
 * machine took all 30 s here; the read keeps going and fills the cache for the
 * next call.
 */
const GLOBAL_AI_STATUS_BUDGET_MS = 20_000;

async function buildGlobalAiStatus(args?: { force?: boolean; onPhase?: (phase: string) => void }): Promise<AiSettingsStatus> {
  args?.onPhase?.("cli_auth");
  // Saved logins only, forced or not: a status read starts no CLI.
  const cliStatuses = await detectCliAuthStatuses({
    force: args?.force === true,
    skipAuthProbe: true,
  });
  args?.onPhase?.("provider_connections");
  // No live sign-in probe here, but ADE's own Copilot runtime still counts as
  // installed; the disk check answers for the sign-in.
  const providerConnections = await buildProviderConnections(cliStatuses, {
    copilot: { runtime: resolveCopilotSdkRuntime({ env: process.env }), auth: null },
  });
  const hasConfirmedSubscriptionProvider =
    providerConnections.claude.authAvailable ||
    providerConnections.codex.authAvailable ||
    providerConnections.cursor.authAvailable ||
    providerConnections.droid.authAvailable ||
    cliStatuses.some((entry) => entry.installed && entry.authenticated);

  // This no-project fallback reports machine-level provider/auth signals only;
  // feature flags, usage counters, and model catalogs remain project-scoped.
  return {
    mode: hasConfirmedSubscriptionProvider ? "subscription" : "guest",
    availableProviders: {
      claude: buildClaudeAvailabilityFromConnection(providerConnections.claude),
      codex: connectionListable(providerConnections.codex),
      cursor: connectionListable(providerConnections.cursor),
      droid: connectionListable(providerConnections.droid),
    },
    models: {
      claude: [],
      codex: [],
      cursor: [],
      droid: [],
    },
    detectedAuth: redactedCliAuthFromStatuses(cliStatuses),
    providerConnections,
    features: AI_USAGE_FEATURE_KEYS.map((feature) => ({
      feature,
      enabled: false,
      dailyUsage: 0,
      dailyLimit: null,
    })),
    runtimeConnections: {},
    availableModelIds: [],
    opencodeBinaryInstalled: false,
    opencodeBinarySource: "missing",
    opencodeInventoryError: null,
    opencodeProviders: [],
  };
}

/**
 * Strict resolver for identity-pinned sessions (CTO + worker agents). Requires
 * an actual primary lane and never slips a foreign lane through via a
 * `lanes[0]` fallback — if there is no primary lane the caller must surface
 * the error rather than silently landing the identity on a non-primary lane.
 */
async function resolvePrimaryLaneIdOnly(ctx: AppContext): Promise<string> {
  requireAppContextServices(ctx, ["laneService"] as const);
  await ctx.laneService.ensurePrimaryLane().catch(() => {});
  const lanes = await ctx.laneService.list({ includeArchived: false, includeStatus: false });
  return lanes.find((lane) => lane.laneType === "primary")?.id ?? "";
}

/**
 * Thin AppContext adapter over the shared resolver in `lanes/laneOverlayContext`
 * — the merge/overlay logic lives there so the IPC host, the action registry
 * and the ade-cli sync host cannot drift apart.
 */
async function resolveLaneOverlayContextForCtx(ctx: AppContext, laneId: string) {
  requireAppContextServices(ctx, ["laneService", "projectConfigService"] as const);
  return await resolveLaneOverlayContext({
    laneService: ctx.laneService,
    projectConfigService: ctx.projectConfigService,
    portAllocationService: ctx.portAllocationService,
    laneEnvironmentService: ctx.laneEnvironmentService,
  }, laneId);
}

function laneEnvironmentSetupDepsForCtx(ctx: AppContext): LaneEnvironmentSetupDeps {
  requireAppContextServices(ctx, ["laneService", "projectConfigService"] as const);
  if (!ctx.laneEnvironmentService) throw new Error("Lane environment service not available");
  return {
    laneService: ctx.laneService,
    projectConfigService: ctx.projectConfigService,
    portAllocationService: ctx.portAllocationService,
    laneEnvironmentService: ctx.laneEnvironmentService,
    laneTemplateService: ctx.laneTemplateService,
  };
}

async function buildLinearConnectionStatus(
  ctx: AppContext,
  tokenStored: boolean,
  message?: string
): Promise<LinearConnectionStatus> {
  const credentialStatus = ctx.linearCredentialService?.getStatus() ?? {
    authMode: null,
    oauthConfigured: false,
    tokenExpiresAt: null,
    credentialStorage: null,
  };
  if (!ctx.linearIssueTracker || !tokenStored) {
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
      message: message ?? (tokenStored ? "Linear tracker service unavailable." : "Linear token not configured."),
    };
  }

  const status = await ctx.linearIssueTracker.getConnectionStatus();
  return {
    tokenStored,
    connected: status.connected,
    viewerId: status.viewerId,
    viewerName: status.viewerName,
    organizationId: status.organizationId,
    organizationName: status.organizationName,
    organizationUrlKey: status.organizationUrlKey,
    organizationLogoUrl: status.organizationLogoUrl,
    viewerIsAdmin: status.viewerIsAdmin,
    projectCount: undefined,
    projectPreview: undefined,
    checkedAt: nowIso(),
    authMode: credentialStatus.authMode,
    oauthAvailable: credentialStatus.oauthConfigured,
    tokenExpiresAt: credentialStatus.tokenExpiresAt,
    credentialStorage: credentialStatus.credentialStorage ?? null,
    message: formatLinearConnectionMessage(status.message, credentialStatus.authMode),
  };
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

function getAllowedDirs(getCtx: () => AppContext): string[] {
  // A window with no project open has a blank root. Leave it out: resolving ""
  // gives the process's working directory, which is "/" on a Mac opened from
  // Finder and would allow every path on the disk.
  const projectRoot = getCtx().project?.rootPath?.trim() ?? "";
  return [
    ...(projectRoot ? [projectRoot] : []),
    app.getPath("downloads"),
    app.getPath("documents"),
    app.getPath("temp"),
  ];
}

function prChatLinkRecord(raw: unknown): Record<string, unknown> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("PR chat-link payload must be an object.");
  }
  return raw as Record<string, unknown>;
}

function requirePrChatLinkString(raw: unknown, field: string): string {
  const value = prChatLinkRecord(raw)[field];
  const trimmed = typeof value === "string" ? value.trim() : "";
  if (!trimmed) throw new Error(`PR chat-link payload requires ${field}.`);
  return trimmed;
}

function prChatLinkOptionalString(raw: unknown, field: string): string | undefined {
  const value = prChatLinkRecord(raw)[field];
  if (value == null) return undefined;
  const trimmed = typeof value === "string" ? value.trim() : "";
  return trimmed || undefined;
}

function prChatLinkBoolean(raw: unknown, field: string): boolean | undefined {
  const value = prChatLinkRecord(raw)[field];
  return typeof value === "boolean" ? value : undefined;
}

/** How long an Activity open waits on one account read before it goes on without it. */
const ATTENTION_ACCOUNT_READ_MS = 6_000;
/** A live computer on a list read this recently wins over a missing saved-chat answer. */
const SAVED_CHAT_LIVE_LIST_MS = 5 * 60_000;

export function registerIpc({
  getCtx,
  getResourceUsageContexts,
  purgeClosedAccountCredentials,
  getSyncService,
  resolveSyncService,
  runWithIpcWindow,
  getWindowSession,
  waitForStartupProjectOpen,
  getProjectContext,
  setWindowProjectTabs,
  setWindowRepositoryTabs,
  bindRemoteProject,
  localRuntimeConnectionPool,
  projectRecoveryConnectionPool,
  injectedProjectRecoveryService,
  projectMoveController = null,
  createWindow,
  projectTabDrag,
  closeWindow,
  switchProjectFromDialog,
  closeCurrentProject,
  closeProjectByPath,
  globalStatePath,
  releaseRepository = DEFAULT_RELEASE_REPOSITORY,
  builtInBrowserService,
  productAnalyticsService,
  autoDiagnosticsService,
  updateCaptureGestureSettings,
  getCaptureGestureHealth,
  retryCaptureGesture,
  captureGestureNow,
  openAttentionItem,
  onAttentionAccountSnapshot,
  onAttentionPreferences,
  onAttentionSessionMuted,
  openDesktopAlert,
  presentBotAlert,
  getCurrentAccountOwnerId,
  accountAttentionClient,
  attemptedProjectRoots,
  onAccountRollupFetcherReady,
}: {
  getCtx: () => AppContext;
  getResourceUsageContexts?: () => AppContext[];
  purgeClosedAccountCredentials?: () => void;
  getSyncService?: () => ReturnType<typeof createSyncService> | null | undefined;
  resolveSyncService?: () => Promise<ReturnType<typeof createSyncService> | null | undefined>;
  runWithIpcWindow?: <T>(event: { sender: Electron.WebContents }, fn: () => T | Promise<T>) => T | Promise<T>;
  getWindowSession?: (windowId: number | null) => { windowId: number | null; project: ProjectInfo | null; binding: OpenProjectBinding | null; openProjectTabs?: ProjectInfo[]; pendingLocalProjectRoots?: string[]; knownLocalProjectRoots?: string[] };
  /** Settles when the launch has opened (or failed to open) its startup project. */
  waitForStartupProjectOpen?: () => Promise<void>;
  getProjectContext?: (projectRoot: string) => AppContext | null | undefined;
  setWindowProjectTabs?: (windowId: number | null, rootPaths: string[]) => ProjectInfo[];
  /** Keeps the window's repository tabs; main rebuilds the value field by field (S5). */
  setWindowRepositoryTabs?: (windowId: number | null, tabs: unknown) => void;
  bindRemoteProject?: (windowId: number | null, binding: OpenProjectBinding & { kind: "remote" }) => void;
  localRuntimeConnectionPool?: LocalRuntimeConnectionPool | null;
  projectRecoveryConnectionPool?: LocalRuntimeConnectionPool | null;
  /**
   * The machine's single recovery service, when the caller already owns one.
   * main.ts does, because the post-update transaction reuses its verified
   * restart; sharing the instance keeps its repair/restart mutual exclusion
   * real instead of splitting it across two objects.
   */
  injectedProjectRecoveryService?: ProjectRecoveryService | null;
  /** Moves a project to a new folder on this Mac (null where moving isn't offered). */
  projectMoveController?: ProjectMoveController | null;
  createWindow?: (args?: {
    projectRoot?: string | null;
    remoteBinding?: RemoteOpenProjectBinding;
  }) => Promise<{ windowId: number | null; project: ProjectInfo | null }>;
  closeWindow?: (windowId: number | null) => Promise<{ closed: boolean }>;
  /** Chrome-style project tab drag between windows. Absent in headless hosts. */
  projectTabDrag?: ProjectTabDragService | null;
  switchProjectFromDialog: (
    selectedPath: string,
    options?: { trustGitOwnership?: boolean; webContentsId?: number | null },
  ) => Promise<ProjectInfo>;
  /**
   * Roots main has tried to open. Read-only here: main.ts is the single
   * writer (it records a root only after resolving it to a real repository),
   * and this module only consults `.list()` when validating a
   * renderer-supplied root. See `knownProjectRoots.ts` for why a merely
   * *attempted* root has to count as known.
   */
  attemptedProjectRoots?: AttemptedProjectRoots;
  /**
   * Hands the account rollup fan-out to main once the account directory and the
   * remote connection pool exist.
   *
   * The peer transport lives here; the usage tracker that stores what it returns
   * lives in the brain. Main owns the one place that sees both, so it drives the
   * push (see `syncMachineUsageEventBridge`).
   */
  onAccountRollupFetcherReady?: (fetcher: AccountRollupFetcher) => void;
  closeCurrentProject: () => Promise<void>;
  closeProjectByPath: (projectRoot: string) => Promise<void>;
  globalStatePath: string;
  releaseRepository?: string;
  builtInBrowserService?: ReturnType<typeof createBuiltInBrowserService> | null;
  productAnalyticsService?: ProductAnalyticsService;
  /**
   * Owns the auto-send setting, the budget and the send itself. Absent only in
   * tests and in runtime modes that never built one; every call site guards.
   */
  autoDiagnosticsService?: AutoDiagnosticsService;
  /**
   * The global capture gesture supervisor, absent in runtime modes that never
   * built one (tests, the headless brain). Every handler below guards, and the
   * `unsupported` health it falls back to is the same sentence a Linux desktop
   * gets — "there is no helper here" is true in both cases.
   */
  updateCaptureGestureSettings?: (
    settings: import("../../../shared/types/captureGesture").CaptureGestureSettings,
  ) => import("../../../shared/types/captureGesture").CaptureGestureHealth;
  getCaptureGestureHealth?: () => import("../../../shared/types/captureGesture").CaptureGestureHealth;
  retryCaptureGesture?: () => import("../../../shared/types/captureGesture").CaptureGestureHealth;
  captureGestureNow?: () => boolean;
  openAttentionItem?: (item: AttentionItem) => Promise<void>;
  /** Account Activity snapshots and preferences, for desktop notifications. */
  onAttentionAccountSnapshot?: (snapshot: AttentionSnapshot) => void;
  onAttentionPreferences?: (accountOwnerId: string, preferences: AttentionPreferences) => void;
  onAttentionSessionMuted?: (accountOwnerId: string, sessionId: string, muted: boolean) => void;
  /** Open what a toasted desktop alert points at, by its item id. */
  openDesktopAlert?: (itemId: unknown) => void;
  /** A scout's "needs you" or notice, as this desktop's system notification (`useBotAttention`). */
  presentBotAlert?: (input: unknown) => void;
  getCurrentAccountOwnerId?: () => string | null;
  accountAttentionClient?: Pick<
    PushRelayClient,
    | "getAttentionSnapshot"
    | "acknowledgeAttention"
    | "reportAttentionPresence"
    | "getAttentionPreferences"
    | "putAttentionPreferences"
    | "putActivityMachinePreferences"
    | "setAttentionSessionMuted"
    | "listAttentionDevices"
    | "putAttentionDevicePreferences"
    | "renameAttentionDevice"
    | "putAttentionProjectPreferences"
  > | null;
}) {
  // Process-scoped by design: renderer reloads and additional windows in the
  // same app launch do not repeat the account choice, while a full ADE relaunch
  // creates a fresh IPC registration and shows it again when signed out.
  let launchGateResolved = false;
  const watcherCleanupBoundSenders = new Set<number>();
  let linearOAuthService: LinearOAuthService | null = null;
  let linearOAuthServiceAdeDir: string | null = null;
  let linearOAuthOperationTail: Promise<void> = Promise.resolve();
  let linearOAuthQueuedAdeDir: string | null = null;
  let linearOAuthQueueEpoch = 0;
  let linearOAuthStartInFlight: {
    adeDir: string;
    queueEpoch: number;
    promise: Promise<CtoStartLinearOAuthResult>;
  } | null = null;
  const appControlRateBuckets = new Map<string, { windowStartMs: number; count: number }>();
  const builtInBrowserRateBuckets = new Map<string, { windowStartMs: number; count: number }>();
  let fallbackAnalyticsEnabled = true;
  const fallbackAnalyticsStatus = (): ProductAnalyticsStatus => ({
    configured: false,
    enabled: fallbackAnalyticsEnabled,
    effective: false,
    host: "https://us.i.posthog.com",
    dailyBudget: 200,
    acceptedToday: 0,
    droppedToday: 0,
    day: new Date().toISOString().slice(0, 10),
  });
  const projectRecoveryService = injectedProjectRecoveryService
    ?? (projectRecoveryConnectionPool
    ? createProjectRecoveryService({
        adeHome: process.env.ADE_HOME?.trim() || resolveDefaultAdeHome(null, app.getPath("home")),
        logger: getCtx().logger,
        connectionPool: projectRecoveryConnectionPool,
      })
    : null);
  const resolveCurrentAttentionAccountOwnerId = (): string | null => {
    const ownerId = getCurrentAccountOwnerId
      ? getCurrentAccountOwnerId()
      : (() => {
          const status = getSharedAccountAuthService().getStatus();
          return status.signedIn ? status.userId : null;
        })();
    return ownerId?.trim() || null;
  };
  const attentionAccountCoordinator = new AttentionAccountCoordinator({
    getLogger: () => getCtx().logger,
    localRuntimeConnectionPool,
    accountAttentionClient,
    getCurrentAccountOwnerId: resolveCurrentAttentionAccountOwnerId,
    onAccountSnapshot: onAttentionAccountSnapshot,
    onPreferences: onAttentionPreferences,
    onSessionMuted: onAttentionSessionMuted,
    readUserActive: () => userActivityProbe.read(),
  });
  // Lock and sleep tell the phone at once; otherwise the last "in use" report
  // would keep it quiet until that report ages out.
  const userActivityProbe = createUserActivityProbe({
    powerMonitor,
    onAway: () => void attentionAccountCoordinator.reportUserAway(),
    onBack: () => void attentionAccountCoordinator.reportUserBack(),
    onError: (what, error) => getCtx().logger.warn("attention.user_activity_probe_failed", {
      what,
      error: error instanceof Error ? error.message : String(error),
    }),
  });

  const getOptionalSyncService = (): ReturnType<typeof createSyncService> | null => {
    if (getSyncService) return getSyncService() ?? null;
    return getCtx().syncService ?? null;
  };
  const resolveOptionalSyncService = async (): Promise<ReturnType<typeof createSyncService> | null> =>
    resolveSyncService
      ? (await resolveSyncService()) ?? null
      : getOptionalSyncService();

  const requireSyncService = async (): Promise<ReturnType<typeof createSyncService>> => {
    const service = await resolveOptionalSyncService();
    if (!service) {
      throw new Error("Sync service is not available.");
    }
    return service;
  };

  // A machine that has never opened a project still hosts phone sync: the brain
  // holds the machine-wide sync-host lease and its listener is bound. The
  // project-scoped sync service simply does not exist there, so `ade.sync.*`
  // used to die on "Sync service is not available." and the user could never
  // set a pairing code on a fresh install. Fall through to the machine brain,
  // which owns the machine-level pairing code and device stores.
  const callSyncOrBrain = async <T>(
    method: string,
    params: Record<string, unknown>,
    viaService: (service: ReturnType<typeof createSyncService>) => Promise<T> | T,
  ): Promise<T> => {
    const service = await resolveOptionalSyncService();
    if (service) return await viaService(service);
    const pool = localRuntimeConnectionPool ?? projectRecoveryConnectionPool;
    if (pool) {
      try {
        return await pool.callSync<T>(method, params);
      } catch (error) {
        // The brain has no sync service either. Keep the message the app has
        // always shown here so nothing downstream has to learn a new one.
        if (isSyncServiceUnavailableError(error)) {
          throw new Error("Sync service is not available.");
        }
        throw error;
      }
    }
    throw new Error("Sync service is not available.");
  };

  const normalizeWelcomeVideoTimestamp = (value: unknown): string | null => {
    if (typeof value !== "string") return null;
    const trimmed = value.trim();
    if (!trimmed || Number.isNaN(Date.parse(trimmed))) return null;
    return trimmed;
  };

  const normalizeWelcomeVideoState = (
    value: AppWelcomeVideoState | null | undefined,
  ): AppWelcomeVideoState => {
    if (
      value?.videoId === ADE_WELCOME_VIDEO_ID &&
      value.version === ADE_WELCOME_VIDEO_VERSION
    ) {
      return {
        videoId: ADE_WELCOME_VIDEO_ID,
        version: ADE_WELCOME_VIDEO_VERSION,
        completedAt: normalizeWelcomeVideoTimestamp(value.completedAt),
        dismissedAt: normalizeWelcomeVideoTimestamp(value.dismissedAt),
      };
    }
    return {
      videoId: ADE_WELCOME_VIDEO_ID,
      version: ADE_WELCOME_VIDEO_VERSION,
      completedAt: null,
      dismissedAt: null,
    };
  };

  const getLocalRuntimeRootForEvent = (event: { sender: Electron.WebContents }): string | null => {
    if (!getWindowSession) return null;
    const windowId = BrowserWindow.fromWebContents(event.sender)?.id ?? null;
    const session = getWindowSession(windowId);
    const binding = session?.binding;
    if (binding?.kind === "local") return binding.rootPath;
    return session?.project?.rootPath ?? null;
  };

  const tryLocalRuntimeSync = async <T>(
    event: { sender: Electron.WebContents },
    action: (pool: LocalRuntimeConnectionPool, rootPath: string) => Promise<T>,
  ): Promise<T | null> => {
    if (!localRuntimeConnectionPool) return null;
    const rootPath = getLocalRuntimeRootForEvent(event);
    if (!rootPath) return null;
    return await action(localRuntimeConnectionPool, rootPath);
  };

  const tryRuntimeSync = async <T>(
    event: { sender: Electron.WebContents },
    method: string,
    params: Record<string, unknown>,
    projectAction?: (pool: LocalRuntimeConnectionPool, rootPath: string) => Promise<T>,
  ): Promise<{ handled: true; result: T } | { handled: false }> => {
    if (!localRuntimeConnectionPool) return { handled: false };
    const rootPath = getLocalRuntimeRootForEvent(event);
    if (rootPath && projectAction) {
      try {
        return {
          handled: true,
          result: await projectAction(localRuntimeConnectionPool, rootPath),
        };
      } catch (error) {
        if (!isSyncServiceUnavailableError(error)) throw error;
      }
    }
    try {
      return {
        handled: true,
        result: await localRuntimeConnectionPool.callSync<T>(method, params),
      };
    } catch (error) {
      if (isSyncServiceUnavailableError(error)) return { handled: false };
      throw error;
    }
  };

  // Backend services use Error.code for known failures (e.g.
  // "github_not_connected", "remote_already_exists"). Electron IPC strips
  // custom properties from thrown errors, so we re-throw with the code
  // prepended to the message. Renderer matches on the prefix.
  const surfaceCodedError = (error: unknown, meta?: { rootPath?: string }): never => {
    // Deliberately does NOT record `meta.rootPath` into `attemptedProjectRoots`.
    // Every caller that supplies a root got there through
    // `switchProjectFromDialog`, which already recorded the resolved repo root
    // after validating it, so a write here would be dead — and it would make
    // the registry two-writer, with this one accepting a root that was never
    // proven to exist. Reads still go through `attemptedProjectRoots.list()`.
    if (error instanceof Error) {
      const code = (error as Error & { code?: unknown }).code;
      if (typeof code === "string" && code.length > 0) {
        const parsed = parseCodedErrorMessage(error);
        const rootPath = meta?.rootPath ?? parsed.rootPath;
        // Re-encode when the message isn't yet prefixed, OR when we have a
        // rootPath to attach that the message doesn't already carry — an
        // already-`${code}:`-prefixed rethrow must not drop meta.rootPath.
        const needsWrap = !error.message.startsWith(`${code}:`) || Boolean(rootPath && !parsed.rootPath);
        if (needsWrap) {
          // The throw site's expected mark goes with it: a re-encoded
          // `project_not_git_repository` became an issue (ADE-DESKTOP-DW).
          throw carryExpected(error, new Error(encodeCodedErrorMessage(code, parsed.message, rootPath ? { rootPath } : undefined)));
        }
      }
    }
    throw error;
  };

  const enterLinearOAuthQueueContext = (adeDir: string): number => {
    if (linearOAuthQueuedAdeDir !== adeDir) {
      linearOAuthQueuedAdeDir = adeDir;
      linearOAuthQueueEpoch += 1;
    }
    return linearOAuthQueueEpoch;
  };

  const withLinearOAuthBridge = <T>(
    ctx: AppContext,
    useService: (service: LinearOAuthService) => T | Promise<T>,
  ): Promise<T> => {
    enterLinearOAuthQueueContext(ctx.adeDir);
    const work = linearOAuthOperationTail.then(async () => {
      if (!ctx.linearCredentialService) {
        throw new Error("Linear credential service is not available.");
      }
      if (linearOAuthService && linearOAuthServiceAdeDir !== ctx.adeDir) {
        const previousService = linearOAuthService;
        linearOAuthService = null;
        linearOAuthServiceAdeDir = null;
        await previousService.dispose();
      }
      if (!linearOAuthService) {
        linearOAuthService = createLinearOAuthService({
          credentials: ctx.linearCredentialService,
          logger: ctx.logger,
        });
        linearOAuthServiceAdeDir = ctx.adeDir;
      }
      return useService(linearOAuthService);
    });
    linearOAuthOperationTail = work.then(() => undefined, () => undefined);
    return work;
  };

  const withIpcTiming = async <T>(
    ctx: AppContext,
    op: string,
    fn: () => Promise<T>,
    meta: Record<string, unknown> = {}
  ): Promise<T> => {
    const startedAt = Date.now();
    try {
      const result = await fn();
      const durationMs = Date.now() - startedAt;
      if (durationMs >= 120) {
        ctx.logger.debug("ipc.timing", { op, durationMs, ...meta });
      }
      return result;
    } catch (error) {
      const durationMs = Date.now() - startedAt;
      ctx.logger.warn("ipc.timing_failed", {
        op,
        durationMs,
        err: getErrorMessage(error),
        ...meta
      });
      throw error;
    }
  };

  const traceIpcInvokes = isPerfRunActive() || !app.isPackaged || process.env.ADE_TRACE_IPC === "1" || process.env.ADE_TRACE_IPC === "verbose";
  const traceEveryIpcInvoke = process.env.ADE_TRACE_IPC === "verbose";
  let ipcInvokeSeq = 0;

  const summarizeIpcValue = (value: unknown, depth = 0, key?: string): unknown => {
    if (shouldRedactIpcKey(key)) return "[redacted]";
    if (value == null) return value;
    if (typeof value === "string") {
      return value.length > 160 ? `${value.slice(0, 157)}...` : value;
    }
    if (typeof value === "number" || typeof value === "boolean") return value;
    if (typeof value === "bigint") return value.toString();
    if (value instanceof Date) return value.toISOString();
    if (Array.isArray(value)) {
      if (depth >= 1) return `[array:${value.length}]`;
      return {
        kind: "array",
        length: value.length,
        sample: value.slice(0, 3).map((item) => summarizeIpcValue(item, depth + 1)),
      };
    }
    if (typeof value === "object") {
      if (depth >= 1) return "[object]";
      const record = value as Record<string, unknown>;
      const entries = Object.entries(record).slice(0, 8);
      return Object.fromEntries(entries.map(([entryKey, entryValue]) => [entryKey, summarizeIpcValue(entryValue, depth + 1, entryKey)]));
    }
    return typeof value;
  };

  const summarizeIpcArg = (value: unknown): unknown => {
    if (!value || typeof value !== "object" || Array.isArray(value) || value instanceof Date) {
      return summarizeIpcValue(value);
    }
    const record = value as Record<string, unknown>;
    const entries = Object.entries(record).slice(0, 8);
    return Object.fromEntries(entries.map(([key, entryValue]) => [key, summarizeIpcValue(entryValue, 1, key)]));
  };

  const summarizeIpcArgs = (args: unknown[]): unknown => ({
    kind: "array",
    length: args.length,
    ...(args.length > 0 ? { arg0: summarizeIpcArg(args[0]) } : {}),
    ...(args.length > 1 ? { arg1: summarizeIpcArg(args[1]) } : {}),
    ...(args.length > 2 ? { arg2: summarizeIpcArg(args[2]) } : {}),
  });

  const WEBHOOK_URL_RESULT_CHANNELS: ReadonlySet<string> = new Set([
    IPC.automationsWebhookCreateEndpoint,
    IPC.automationsWebhookGetEndpoint,
    IPC.automationsWebhookRotateEndpoint,
    IPC.automationsWebhookList,
  ]);
  const redactIpcResultForChannel = (channel: string, result: unknown): unknown => {
    if (channel === IPC.transcriptionTranscribe) {
      if (!result || typeof result !== "object" || Array.isArray(result)) return "[redacted]";
      return {
        ...(result as Record<string, unknown>),
        raw: "[redacted]",
        cleaned: "[redacted]",
      };
    }
    // A lane share ticket opens one guest connection; it is never logged.
    if (channel === IPC.laneShareGuestConnect) {
      if (!result || typeof result !== "object" || Array.isArray(result)) return "[redacted]";
      return { ...(result as Record<string, unknown>), ticket: "[redacted]" };
    }
    // A webhook URL carries its secret token: whoever has it can ring it.
    if (WEBHOOK_URL_RESULT_CHANNELS.has(channel)) {
      const hideUrl = (entry: unknown) => entry && typeof entry === "object" && !Array.isArray(entry) && "url" in entry
        ? { ...(entry as Record<string, unknown>), url: "[redacted]" }
        : entry;
      return Array.isArray(result) ? result.map(hideUrl) : hideUrl(result);
    }
    // A signed media URL carries its own short-lived authorization: a trace
    // that keeps it hands a private attachment to anyone who reads the log.
    if (channel === IPC.prsResolveMedia) {
      if (!result || typeof result !== "object" || Array.isArray(result)) return result;
      const record = result as Record<string, unknown>;
      return "src" in record ? { ...record, src: "[redacted]" } : record;
    }
    if (!result || typeof result !== "object" || Array.isArray(result)) return result;
    const record = result as Record<string, unknown>;
    if (channel === IPC.accountStartLogin) {
      return {
        ...record,
        sessionId: "[redacted]",
        authorizeUrl: "[redacted]",
      };
    }
    if (
      channel === IPC.accountStatus
      || channel === IPC.accountCancelLogin
      || channel === IPC.accountSignOut
      || channel === IPC.accountDelete
    ) {
      return {
        ...record,
        userId: "[redacted]",
        email: "[redacted]",
        name: "[redacted]",
        imageUrl: "[redacted]",
      };
    }
    if (channel === IPC.accountPollLogin) {
      const authStatus = record.authStatus;
      return {
        ...record,
        authStatus: authStatus && typeof authStatus === "object" && !Array.isArray(authStatus)
          ? {
              ...(authStatus as Record<string, unknown>),
              userId: "[redacted]",
              email: "[redacted]",
              name: "[redacted]",
              imageUrl: "[redacted]",
            }
          : authStatus,
      };
    }
    if (channel === IPC.accountListMachines) {
      return {
        ...record,
        machines: Array.isArray(record.machines)
          ? record.machines.map((machine) => (
              machine && typeof machine === "object" && !Array.isArray(machine)
                ? {
                    ...(machine as Record<string, unknown>),
                    machineKey: "[redacted]",
                    deviceId: "[redacted]",
                    name: "[redacted]",
                    reachableEndpoints: "[redacted]",
                  }
                : machine
            ))
          : record.machines,
      };
    }
    if (channel === IPC.accountPairMachine || channel === IPC.accountRenameMachine) {
      return {
        ...record,
        targetId: "[redacted]",
        machineKey: "[redacted]",
        deviceId: "[redacted]",
        name: "[redacted]",
        customName: "[redacted]",
      };
    }
    if (channel === IPC.attentionRenameDevice) {
      return { ...record, customName: "[redacted]" };
    }
    if (channel === IPC.accountGetLocalMachineIdentity) {
      return {
        ...record,
        machineKey: "[redacted]",
        deviceId: "[redacted]",
      };
    }
    if (
      channel === IPC.accountRemoveMachine
      || channel === IPC.accountWipeMachine
      || channel === IPC.accountForgetMachine
      || channel === IPC.accountUnforgetMachine
      || channel === IPC.accountRemoveThisComputer
    ) {
      return {
        ...record,
        machineKey: "[redacted]",
      };
    }
    return result;
  };

  const getTraceLogger = (): Pick<Logger, "info" | "warn"> => {
    try {
      return getCtx().logger;
    } catch {
      return {
        info: (event: string, meta?: Record<string, unknown>) => console.log(`[info] ${event}`, meta ?? ""),
        warn: (event: string, meta?: Record<string, unknown>) => console.warn(`[warn] ${event}`, meta ?? ""),
      };
    }
  };

  type TracedIpcMain = typeof ipcMain & {
    __adeTraceWrapped?: boolean;
    __adeOriginalHandle?: typeof ipcMain.handle;
    __adeWindowScopeWrapped?: boolean;
    __adeWindowScopeOriginalHandle?: typeof ipcMain.handle;
  };

  const tracedIpcMain = ipcMain as TracedIpcMain;
  if (runWithIpcWindow && !tracedIpcMain.__adeWindowScopeWrapped) {
    const originalHandle = tracedIpcMain.handle.bind(ipcMain);
    tracedIpcMain.__adeWindowScopeOriginalHandle = originalHandle;
    tracedIpcMain.handle = ((channel, listener) =>
      originalHandle(channel, (event, ...args) =>
        runWithIpcWindow(event, () => listener(event, ...args))
      )) as typeof ipcMain.handle;
    tracedIpcMain.__adeWindowScopeWrapped = true;
  }

  type IpcInvokeAggregate = {
    channel: string;
    winId: number | null;
    count: number;
    failed: number;
    totalDurationMs: number;
    maxDurationMs: number;
    slowCount: number;
  };

  const IPC_SUMMARY_INTERVAL_MS = 10_000;
  const ipcInvokeAggregates = new Map<string, IpcInvokeAggregate>();
  let ipcInvokeSummaryTimer: NodeJS.Timeout | null = null;

  const flushIpcInvokeSummary = () => {
    ipcInvokeSummaryTimer = null;
    if (ipcInvokeAggregates.size === 0) return;
    const rows = [...ipcInvokeAggregates.values()];
    ipcInvokeAggregates.clear();
    const totalCalls = rows.reduce((sum, row) => sum + row.count, 0);
    const totalDurationMs = rows.reduce((sum, row) => sum + row.totalDurationMs, 0);
    const topByCount = [...rows]
      .sort((left, right) => right.count - left.count || right.totalDurationMs - left.totalDurationMs)
      .slice(0, 12)
      .map((row) => ({
        channel: row.channel,
        winId: row.winId,
        count: row.count,
        avgMs: Math.round(row.totalDurationMs / Math.max(1, row.count)),
        maxMs: row.maxDurationMs,
        slowCount: row.slowCount,
        failed: row.failed,
      }));
    const topByCost = [...rows]
      .sort((left, right) => right.totalDurationMs - left.totalDurationMs || right.count - left.count)
      .slice(0, 12)
      .map((row) => ({
        channel: row.channel,
        winId: row.winId,
        count: row.count,
        totalMs: row.totalDurationMs,
        avgMs: Math.round(row.totalDurationMs / Math.max(1, row.count)),
        maxMs: row.maxDurationMs,
        slowCount: row.slowCount,
        failed: row.failed,
      }));

    getTraceLogger().info("ipc.invoke.summary", {
      intervalMs: IPC_SUMMARY_INTERVAL_MS,
      totalCalls,
      totalDurationMs,
      topByCount,
      topByCost,
    });
  };

  /**
   * Runtime action calls all share one channel each (local and remote); name
   * the action they carry so IPC summaries and perf runs can tell `lanes.list`
   * from `chat.send`, on this machine or another.
   */
  const perfChannelLabel = (channel: string, args: unknown[]): string => {
    if (channel !== IPC.localRuntimeCallAction && channel !== IPC.remoteRuntimeCallAction) return channel;
    const request = (args[0] as { request?: { domain?: unknown; action?: unknown } } | undefined)?.request;
    return typeof request?.domain === "string" && typeof request.action === "string"
      ? `${channel}:${request.domain}.${request.action}`
      : channel;
  };

  const recordIpcInvokeAggregate = (input: {
    channel: string;
    winId: number | null;
    durationMs: number;
    failed: boolean;
  }) => {
    if (isPerfRunActive()) {
      try {
        perfAppend({
          ts: Date.now(),
          kind: "ipcInvoke",
          channel: input.channel,
          winId: input.winId,
          durationMs: input.durationMs,
          failed: input.failed,
        });
      } catch {
        // Perf telemetry is best-effort and must not change IPC behavior.
      }
    }
    if (!traceIpcInvokes) return;
    const key = `${input.winId ?? "none"}:${input.channel}`;
    const existing = ipcInvokeAggregates.get(key) ?? {
      channel: input.channel,
      winId: input.winId,
      count: 0,
      failed: 0,
      totalDurationMs: 0,
      maxDurationMs: 0,
      slowCount: 0,
    };
    existing.count += 1;
    existing.failed += input.failed ? 1 : 0;
    existing.totalDurationMs += input.durationMs;
    existing.maxDurationMs = Math.max(existing.maxDurationMs, input.durationMs);
    if (input.durationMs >= 120) existing.slowCount += 1;
    ipcInvokeAggregates.set(key, existing);

    if (!ipcInvokeSummaryTimer) {
      ipcInvokeSummaryTimer = setTimeout(flushIpcInvokeSummary, IPC_SUMMARY_INTERVAL_MS);
      ipcInvokeSummaryTimer.unref?.();
    }
  };

  if (!tracedIpcMain.__adeTraceWrapped) {
    const originalHandle = tracedIpcMain.handle.bind(ipcMain);
    tracedIpcMain.__adeOriginalHandle = originalHandle;
    tracedIpcMain.handle = ((channel, listener) =>
      originalHandle(channel, async (event, ...args) => {
        const callId = ++ipcInvokeSeq;
        const startedAt = Date.now();
        const winId = BrowserWindow.fromWebContents(event.sender)?.id ?? null;
        const traceLogger = traceIpcInvokes ? getTraceLogger() : null;
        if (traceEveryIpcInvoke) {
          traceLogger?.info("ipc.invoke.begin", {
            callId,
            channel,
            winId,
            projectRoot: (() => {
              try {
                return getCtx().project.rootPath;
              } catch {
                return null;
              }
            })(),
            args: summarizeIpcArgs(redactIpcArgsForChannel(channel, args)),
          });
        }
        const IPC_TIMEOUT_MS = ipcHandlerTimeoutMs(channel, args);
        let didTimeout = false;
        let rejectTimedOut: (error: Error) => void = () => {};
        const timedOut = new Promise<never>((_, reject) => {
          rejectTimedOut = reject;
        });
        // A timer that fires late (the Mac slept) gets one short grace, so a
        // reply already waiting on the brain's socket still lands.
        const deadline = armDeadline(IPC_TIMEOUT_MS, (expiry) => {
          didTimeout = true;
          rejectTimedOut(new IpcHandlerTimeoutError(channel, IPC_TIMEOUT_MS, callId, expiry));
        });
        try {
          const result = await Promise.race([listener(event, ...args), timedOut]);
          const durationMs = Date.now() - startedAt;
          recordIpcInvokeAggregate({ channel: perfChannelLabel(channel, args), winId, durationMs, failed: false });
          const usageAction = usageActionFromIpcChannel(channel);
          if (isMeaningfulUsageAction(usageAction)) {
            try {
              const ctx = getCtx();
              const payload = args.find((value) => value && typeof value === "object" && !Array.isArray(value)) as Record<string, unknown> | undefined;
              recordUsageInteraction(ctx.db, {
                projectId: ctx.projectId,
                client: "desktop",
                action: usageAction,
                sessionId: typeof payload?.sessionId === "string" ? payload.sessionId : null,
                analyticsEligible: productAnalyticsService?.getStatus().effective === true,
              });
            } catch {
              // Global/project-selection IPC can run without an active context.
            }
          }
          if (traceIpcInvokes && (traceEveryIpcInvoke || durationMs >= 120)) {
            traceLogger?.info("ipc.invoke.done", {
              callId,
              channel,
              winId,
              durationMs,
              result: summarizeIpcValue(redactIpcResultForChannel(channel, result)),
            });
          }
          return result;
        } catch (error) {
          const durationMs = Date.now() - startedAt;
          recordIpcInvokeAggregate({ channel: perfChannelLabel(channel, args), winId, durationMs, failed: true });
          const usageAction = usageActionFromIpcChannel(channel);
          if (isMeaningfulUsageAction(usageAction)) {
            const errorKind = error instanceof Error ? error.name : "unknown";
            try {
              productAnalyticsService?.capture({
                event: "ade_error",
                surface: "desktop",
                dedupeKey: `desktop-action-error:${usageAction}:${errorKind}`,
                minimumIntervalMs: 5 * 60_000,
                properties: {
                  action: usageAction,
                  feature: usageAction.split(".", 1)[0] ?? "other",
                  error_kind: errorKind,
                  outcome: didTimeout ? "timeout" : "failure",
                  recoverable: true,
                  source: "ipc",
                },
              });
            } catch {
              // Analytics capture must never mask the original IPC error.
            }
          }
          // Every brain action the app performs goes through this one channel,
          // and `usageActionFromIpcChannel` maps it to `localRuntime.callAction`
          // — not a meaningful usage action — so the branch above has never
          // fired for it. That is why an installation whose brain failed every
          // action produced no telemetry at all. It is deliberately NOT fixed by
          // adding the channel to MEANINGFUL_ACTIONS: that set is the durable
          // `usage_events` mutation ledger, and joining it would write a
          // mutation row per brain call and redefine what "interaction" counts.
          if (channel === IPC.localRuntimeCallAction) {
            try {
              // The analytics policy re-checks this against the closed domain
              // list, so an unrecognised domain is dropped rather than reported.
              const actionRequest = readRuntimeActionRequest(args);
              const actionDomain = actionRequest?.domain ?? null;
              const brainAction = actionRequest?.action ?? null;
              const errorCode = brainActionErrorCode(error, didTimeout);
              // The mark names the kind. An answer Sentry already keeps out of
              // issues by its text or code alone (no GitHub sign-in, a lane whose
              // folder is gone) carries no mark, and read as `unexpected` here:
              // 13 of 29 installs on 1.2.129 looked broken in three days. It is
              // `expected`, so `unexpected` means what Sentry would also report.
              const expectedKind = expectedErrorKind(error)
                ?? (isExpectedOutcome(error) || isExpectedFailure(error) ? "expected" : "unexpected");
              const brainFrame = brainActionFailureFrame(error);
              productAnalyticsService?.captureInternal({
                event: "ade_brain_action_failed",
                surface: "desktop",
                // Per domain+code per hour: a brain that rejects every call in
                // a retry loop costs one accepted event an hour, not one per
                // call, and the per-event daily cap bounds the rest. Kept at
                // domain+code (not +action) so a build that also reports
                // `brain_action` counts failures exactly as older builds do and
                // a beta-vs-stable comparison stays like for like.
                dedupeKey: `brain-action-failed:${actionDomain ?? "unknown"}:${errorCode}`,
                minimumIntervalMs: 60 * 60 * 1_000,
                properties: {
                  ...(actionDomain ? { action_domain: actionDomain } : {}),
                  ...(brainAction ? { brain_action: brainAction } : {}),
                  error_code: errorCode,
                  expected_kind: expectedKind,
                  ...(brainFrame ? { brain_frame: brainFrame } : {}),
                },
              });
            } catch {
              // Analytics capture must never mask the original IPC error.
            }
          }
          const kind = expectedErrorKind(error);
          if (traceIpcInvokes || didTimeout) {
            const logger = traceLogger ?? getTraceLogger();
            logger.warn("ipc.invoke.failed", {
              callId,
              channel,
              winId,
              durationMs,
              err: getErrorMessage(error),
            });
          } else if (kind) {
            // An answer Sentry no longer keeps as an issue (`shared/expectedError.ts`):
            // this line is its record on this machine.
            getTraceLogger().info("ipc.invoke.expected_failure", {
              callId,
              channel,
              durationMs,
              kind,
              err: getErrorMessage(error),
            });
          }
          throw error;
        } finally {
          deadline.cancel();
        }
      })) as typeof ipcMain.handle;
    tracedIpcMain.__adeTraceWrapped = true;
  }

  /**
   * Deny by default: every invoke channel registered through `handle` answers
   * only ADE's own renderer (the three `ipcMain.on` channels check inline).
   * The built-in browser, scene frames, preview windows and any
   * future webview never carry the ADE preload, so refusing them here is a
   * second door behind that topology, not a capability check. Declared after
   * the scope/trace wrappers so every registration gets them too.
   */
  const handle = createTrustedIpcHandle({
    // Resolve the active project logger at refusal time, not at registration:
    // the context swaps on every project open, and a captured logger writes
    // to the idle log.
    warn: (event, data) => getTraceLogger().warn(event, data),
  });

  const ensureComputerUseBroker = (): AppContextWith<"computerUseArtifactBrokerService"> => {
    const ctx = getCtx();
    requireAppContextServices(ctx, ["computerUseArtifactBrokerService"] as const);
    return ctx;
  };

  const ensureIosSimulator = (): NonNullable<AppContext["iosSimulatorService"]> => {
    const service = getCtx().iosSimulatorService;
    if (!service) {
      // Expected, not a wiring bug: the no-project window has no simulator
      // service, and a project's simulator runs in its ADE brain, so this
      // window builds none. The text is matched by EXPECTED_OUTCOME_PATTERNS.
      throw new AdeExpectedError("iOS Simulator service is not available.", "environment");
    }
    return service;
  };

  /**
   * The Mac Desktop service, or a stated absence.
   *
   * Never a null dereference: on a Windows or Linux desktop, and in any build
   * whose runtime is the daemon rather than this process, the field is null and
   * the renderer's call arrives here only as the *local fallback* arm of
   * `callMacDesktopActionOr`. Rejecting with a sentence is what lets the panel
   * render "no display on this machine" instead of an opaque IPC crash.
   */
  /**
   * Escape while a takeover holds this Mac. Built here rather than in the
   * service context because it is about this Electron app's keyboard, and a
   * runtime-backed build has no `macDesktopService` to hang it off.
   */
  const macDesktopEscapeHotkey = createMacDesktopEscapeHotkey({
    register: (accelerator, handler) => globalShortcut.register(accelerator, handler),
    unregister: (accelerator) => globalShortcut.unregister(accelerator),
    notify: (webContentsId) => {
      const contents = webContents.fromId(webContentsId);
      if (!contents || contents.isDestroyed()) return false;
      contents.send(IPC.macDesktopEscapeHotkeyPressed, {});
      return true;
    },
    log: (line) => getCtx().logger.warn(line),
  });
  // Never leave the machine's Escape key taken after ADE goes away.
  app.once("will-quit", () => macDesktopEscapeHotkey.dispose());

  const ensureMacDesktop = (): MacDesktopServiceApi => {
    const service = getCtx().macDesktopService;
    if (!service) {
      // Expected, not a wiring bug: off macOS there is no Mac Desktop, and a
      // project's runs in its ADE brain, so this window builds none. The text
      // is matched by EXPECTED_OUTCOME_PATTERNS.
      throw new AdeExpectedError("Mac Desktop is not available on this machine.", "environment");
    }
    return service;
  };

  const ensureAndroidEmulator = (): AndroidEmulatorServiceApi => {
    const service = getCtx().androidEmulatorService;
    if (!service) {
      // Expected, like Mac Desktop above: the emulator service lives in the
      // project's brain, and no project is open yet.
      throw new AdeExpectedError(`The Android emulator service is not available. Open a project so ${BRAND.NAME} can reach the machine that runs its emulators.`, "environment");
    }
    return service;
  };

  const ensureAppControl = (): NonNullable<AppContext["appControlService"]> => {
    const service = getCtx().appControlService;
    if (!service) {
      // Expected, not a wiring bug: a project's App Control runs in its ADE
      // brain, so this window builds none (only the in-process test runtime
      // does). A call lands here when the window is not bound to that brain
      // yet: before the project connects, or with no project open.
      throw new AdeExpectedError("App Control service is not available.", "environment");
    }
    return service;
  };

  const ensureBuiltInBrowser = (): ReturnType<typeof createBuiltInBrowserService> => {
    if (!builtInBrowserService) {
      throw new Error("Built-in browser service is not available.");
    }
    return builtInBrowserService;
  };

  /**
   * A status for an error path, which must not be able to fail itself.
   *
   * `getStatus` resolves a project collection and throws when no window on this
   * machine holds that project — a perfectly reasonable error for a read, and a
   * useless one for a handler whose whole job is to answer "there was nothing
   * to stop" without an exception.
   */
  const safeBuiltInBrowserStatus = (
    input: BuiltInBrowserTabTargetArgs,
    win: BrowserWindow | null,
  ): BuiltInBrowserStatus => {
    try {
      return ensureBuiltInBrowser().getStatus(input, win);
    } catch {
      return {
        attached: false,
        partition: BUILT_IN_BROWSER_PARTITION,
        storageProfileKey: "global",
        collectionKey: "",
        collectionProjectRoot: input.projectRoot ?? null,
        persistentProfile: true,
        visible: false,
        bounds: { x: 0, y: 0, width: 0, height: 0 },
        activeTabId: null,
        tabs: [],
        tabCount: 0,
        tabLimit: BUILT_IN_BROWSER_TAB_LIMIT_DEFAULT,
        url: null,
        title: null,
        isLoading: false,
        canGoBack: false,
        canGoForward: false,
        isInspecting: false,
        hasSelection: false,
        ownerLaneId: null,
        ownerChatSessionId: null,
        ownerClaimedAt: null,
        ownerLastActiveAt: null,
        ownerLeaseExpiresAt: null,
      };
    }
  };

  const guardAppControlIpc = (
    event: IpcMainInvokeEvent,
    channel: string,
    limit: { windowMs: number; max: number } = { windowMs: 10_000, max: 40 },
  ): void => {
    const now = Date.now();
    const key = `${event.sender.id}:${channel}`;
    // Cheap sweep: prune entries whose window has fully expired so the map
    // does not grow unboundedly across cycling sender/window IDs.
    for (const [k, v] of appControlRateBuckets) {
      if (now - v.windowStartMs > limit.windowMs) {
        appControlRateBuckets.delete(k);
      }
    }
    const bucket = appControlRateBuckets.get(key);
    if (!bucket || now - bucket.windowStartMs > limit.windowMs) {
      appControlRateBuckets.set(key, { windowStartMs: now, count: 1 });
      return;
    }
    if (bucket.count >= limit.max) {
      const win = BrowserWindow.fromWebContents(event.sender);
      getCtx().logger.warn("ipc.app_control.rate_limited", {
        channel,
        windowId: win?.id ?? null,
        count: bucket.count,
        windowMs: limit.windowMs,
      });
      throw new Error("Too many App Control requests. Try again shortly.");
    }
    bucket.count += 1;
  };

  const assertBuiltInBrowserRateLimit = (
    event: IpcMainInvokeEvent,
    channel: string,
    limit: { windowMs: number; max: number },
  ): void => {
    const now = Date.now();
    const key = `${event.sender.id}:${channel}`;
    for (const [k, v] of builtInBrowserRateBuckets) {
      if (now - v.windowStartMs > limit.windowMs) {
        builtInBrowserRateBuckets.delete(k);
      }
    }
    const bucket = builtInBrowserRateBuckets.get(key);
    if (!bucket || now - bucket.windowStartMs > limit.windowMs) {
      builtInBrowserRateBuckets.set(key, { windowStartMs: now, count: 1 });
      return;
    }
    if (bucket.count >= limit.max) {
      const win = BrowserWindow.fromWebContents(event.sender);
      getCtx().logger.warn("ipc.built_in_browser.rate_limited", {
        channel,
        windowId: win?.id ?? null,
        count: bucket.count,
        windowMs: limit.windowMs,
      });
      // Logged above, which keeps it searchable; the caller is told to wait.
      throw new AdeExpectedError("Too many browser requests. Try again shortly.", "user");
    }
    bucket.count += 1;
  };

  /**
   * Which window's panel gets a forwarded `ade browser open`. One registry per
   * main process, because the panels that would race for it are in different
   * renderers.
   */
  const builtInBrowserRemoteRequestClaims = createRemoteRequestClaims();

  const guardBuiltInBrowserIpc = (
    event: IpcMainInvokeEvent,
    channel: string,
    limit: { windowMs: number; max: number } = { windowMs: 10_000, max: 60 },
  ): BrowserWindow => {
    // The registration wrapper already proved the sender is live and trusted;
    // this guard only owns the rate limit and the panel's window.
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win) throw new AdeExpectedError(`Built-in browser is only available to the ${BRAND.NAME} renderer.`, "user");
    assertBuiltInBrowserRateLimit(event, channel, limit);
    return win;
  };

  // Payload validation lives in `builtInBrowserIpcArgs.ts` — pure functions of
  // `(value, channel)` that can be unit tested without an `ipcMain`. Only the
  // rejection log stays here, because only the registry has the context.
  const {
    invalidBuiltInBrowserArg,
    builtInBrowserRecord,
    builtInBrowserNumber,
    parseBuiltInBrowserBoundsArgs,
    parseBuiltInBrowserNavigateArgs,
    optionalBuiltInBrowserString,
    optionalBoolean,
    optionalBuiltInBrowserNumber,
    parseBuiltInBrowserProjectScopeArgs,
    parseBuiltInBrowserProjectScopeInput,
    parseBuiltInBrowserClearPermissionsArgs,
    parseBuiltInBrowserClaimArgs,
    parseBuiltInBrowserTabTargetRecord,
    parseBuiltInBrowserTabTargetArgs,
    parseBuiltInBrowserTabArgs,
    parseBuiltInBrowserCreateTabArgs,
    parseBuiltInBrowserOpenPanelArgs,
    parseBuiltInBrowserSelectPointArgs,
    parseBuiltInBrowserSetEmulationArgs,
    parseBuiltInBrowserSetZoomArgs,
    parseBuiltInBrowserFindInPageArgs,
    parseBuiltInBrowserStopFindInPageArgs,
    parseBuiltInBrowserSetDevToolsArgs,
    parseBuiltInBrowserSetNetworkLoggingArgs,
    parseBuiltInBrowserNetworkLogArgs,
    parseBuiltInBrowserExportHarArgs,
    parseBuiltInBrowserStartPreviewStreamArgs,
    parseBuiltInBrowserStopPreviewStreamArgs,
    parseBuiltInBrowserStartRecordingArgs,
    parseBuiltInBrowserStopRecordingArgs,
  } = createBuiltInBrowserIpcArgParsers({
    onInvalid: (channel, reason) =>
      getCtx().logger.warn("ipc.built_in_browser.invalid_args", { channel, reason }),
  });
  const invalidAppControlArg = (channel: string, reason: string): never => {
    getCtx().logger.warn("ipc.app_control.invalid_args", { channel, reason });
    throw new Error(`Invalid App Control payload: ${reason}`);
  };

  const appControlRecord = (value: unknown, channel: string, required = false): Record<string, unknown> => {
    if (value == null) {
      if (required) invalidAppControlArg(channel, "payload object is required");
      return {};
    }
    if (!isRecord(value)) invalidAppControlArg(channel, "payload must be an object");
    return value as Record<string, unknown>;
  };

  /**
   * The lane an App Control call acts on: the pane's own lane, or its chat's
   * lane. App Control keeps a session per lane and refuses a call that names
   * none. A session id is not accepted: it would name a lane through another
   * lane's session, and a pane only ever acts on its own lane.
   */
  const parseAppControlLaneRef = (
    record: Record<string, unknown>,
    channel: string,
  ): { laneId?: string | null; chatSessionId?: string | null } => {
    const ref: { laneId?: string | null; chatSessionId?: string | null } = {};
    const laneId = optionalAppControlString(record, "laneId", channel, 512);
    if (laneId !== undefined) ref.laneId = laneId;
    const chatSessionId = optionalAppControlString(record, "chatSessionId", channel, 128);
    if (chatSessionId !== undefined) ref.chatSessionId = chatSessionId;
    return ref;
  };

  const optionalAppControlString = (
    record: Record<string, unknown>,
    field: string,
    channel: string,
    maxLength: number,
    options: { trim?: boolean } = {},
  ): string | null | undefined => {
    const value = record[field];
    if (value === undefined) return undefined;
    if (value === null) return null;
    if (typeof value !== "string") invalidAppControlArg(channel, `${field} must be a string`);
    const stringValue = value as string;
    if (stringValue.includes("\0")) invalidAppControlArg(channel, `${field} cannot contain null bytes`);
    const normalized = options.trim === false ? stringValue : stringValue.trim();
    if (normalized.length > maxLength) invalidAppControlArg(channel, `${field} is too long`);
    return normalized;
  };

  const optionalAppControlBoolean = (
    record: Record<string, unknown>,
    field: string,
    channel: string,
  ): boolean | null | undefined => {
    const value = record[field];
    if (value === undefined) return undefined;
    if (value === null) return null;
    if (typeof value !== "boolean") invalidAppControlArg(channel, `${field} must be a boolean`);
    return value as boolean;
  };

  const optionalAppControlNumber = (
    record: Record<string, unknown>,
    field: string,
    channel: string,
    options: { integer?: boolean; min?: number; max?: number } = {},
  ): number | null | undefined => {
    const value = record[field];
    if (value === undefined) return undefined;
    if (value === null) return null;
    if (typeof value !== "number" || !Number.isFinite(value)) {
      invalidAppControlArg(channel, `${field} must be a finite number`);
    }
    const numberValue = value as number;
    if (options.integer && !Number.isInteger(numberValue)) invalidAppControlArg(channel, `${field} must be an integer`);
    if (options.min != null && numberValue < options.min) invalidAppControlArg(channel, `${field} is below the minimum`);
    if (options.max != null && numberValue > options.max) invalidAppControlArg(channel, `${field} is above the maximum`);
    return numberValue;
  };

  const optionalAppControlAppKind = (
    record: Record<string, unknown>,
    channel: string,
  ): AppControlLaunchArgs["appKind"] | undefined => {
    const value = record.appKind;
    if (value === undefined) return undefined;
    if (value === null) return null;
    if (value !== "electron") invalidAppControlArg(channel, "appKind must be electron");
    return value as "electron";
  };

  const optionalAppControlCoordinateSpace = (
    record: Record<string, unknown>,
    channel: string,
  ): AppControlCoordinateSpace | null | undefined => {
    const value = record.coordinateSpace;
    if (value === undefined) return undefined;
    if (value === null) return null;
    if (value !== "screenshot" && value !== "viewport") {
      invalidAppControlArg(channel, "coordinateSpace must be screenshot or viewport");
    }
    return value as AppControlCoordinateSpace;
  };

  const optionalAppControlEnv = (
    record: Record<string, unknown>,
    channel: string,
  ): AppControlLaunchArgs["env"] | undefined => {
    const value = record.env;
    if (value === undefined) return undefined;
    if (value === null) return null;
    if (!isRecord(value)) invalidAppControlArg(channel, "env must be an object");
    const entries = Object.entries(value as Record<string, unknown>);
    if (entries.length > 64) invalidAppControlArg(channel, "env has too many entries");
    const env: NonNullable<AppControlLaunchArgs["env"]> = {};
    for (const [key, envValue] of entries) {
      if (!key || key.length > 128 || key.includes("=") || key.includes("\0")) {
        invalidAppControlArg(channel, `env key ${JSON.stringify(key)} is invalid`);
      }
      if (envValue === undefined) continue;
      if (envValue === null) {
        env[key] = null;
        continue;
      }
      if (typeof envValue !== "string") invalidAppControlArg(channel, `env.${key} must be a string`);
      const stringEnvValue = envValue as string;
      if (stringEnvValue.includes("\0")) invalidAppControlArg(channel, `env.${key} cannot contain null bytes`);
      if (stringEnvValue.length > 8192) invalidAppControlArg(channel, `env.${key} is too long`);
      env[key] = stringEnvValue;
    }
    return env;
  };

  const parseAppControlLaunchArgs = (value: unknown, channel: string): AppControlLaunchArgs => {
    const record = appControlRecord(value, channel);
    const args: AppControlLaunchArgs = {};
    const appKind = optionalAppControlAppKind(record, channel);
    if (appKind !== undefined) args.appKind = appKind;
    const projectRoot = optionalAppControlString(record, "projectRoot", channel, 4096);
    if (projectRoot !== undefined) args.projectRoot = projectRoot;
    const laneId = optionalAppControlString(record, "laneId", channel, 512);
    if (laneId !== undefined) args.laneId = laneId;
    const command = optionalAppControlString(record, "command", channel, 8000);
    if (command !== undefined) args.command = command;
    const cwd = optionalAppControlString(record, "cwd", channel, 4096);
    if (cwd !== undefined) args.cwd = cwd;
    const cdpPort = optionalAppControlNumber(record, "cdpPort", channel, { integer: true, min: 1, max: 65535 });
    if (cdpPort !== undefined) args.cdpPort = cdpPort;
    const debugPort = optionalAppControlNumber(record, "debugPort", channel, { integer: true, min: 1, max: 65535 });
    if (debugPort !== undefined) args.debugPort = debugPort;
    const env = optionalAppControlEnv(record, channel);
    if (env !== undefined) args.env = env;
    const label = optionalAppControlString(record, "label", channel, 256);
    if (label !== undefined) args.label = label;
    const chatSessionId = optionalAppControlString(record, "chatSessionId", channel, 128);
    if (chatSessionId !== undefined) args.chatSessionId = chatSessionId;
    const force = optionalAppControlBoolean(record, "force", channel);
    if (force !== undefined) args.force = force;
    const newShell = optionalAppControlBoolean(record, "newShell", channel);
    if (newShell !== undefined) args.newShell = newShell;
    return args;
  };

  const parseAppControlConnectArgs = (value: unknown, channel: string): AppControlConnectArgs => {
    const record = appControlRecord(value, channel, true);
    const cdpPort = optionalAppControlNumber(record, "cdpPort", channel, { integer: true, min: 1, max: 65535 });
    if (cdpPort == null) invalidAppControlArg(channel, "cdpPort is required");
    const args: AppControlConnectArgs = { cdpPort: cdpPort as number };
    const appKind = optionalAppControlAppKind(record, channel);
    if (appKind !== undefined) args.appKind = appKind;
    const projectRoot = optionalAppControlString(record, "projectRoot", channel, 4096);
    if (projectRoot !== undefined) args.projectRoot = projectRoot;
    const laneId = optionalAppControlString(record, "laneId", channel, 512);
    if (laneId !== undefined) args.laneId = laneId;
    const label = optionalAppControlString(record, "label", channel, 256);
    if (label !== undefined) args.label = label;
    const chatSessionId = optionalAppControlString(record, "chatSessionId", channel, 128);
    if (chatSessionId !== undefined) args.chatSessionId = chatSessionId;
    const force = optionalAppControlBoolean(record, "force", channel);
    if (force !== undefined) args.force = force;
    return args;
  };

  const parseAppControlStopArgs = (value: unknown, channel: string): AppControlStopArgs => {
    const record = appControlRecord(value, channel);
    const args: AppControlStopArgs = { ...parseAppControlLaneRef(record, channel) };
    const force = optionalAppControlBoolean(record, "force", channel);
    if (force !== undefined) args.force = force;
    return args;
  };

  const parseAppControlSnapshotArgs = (value: unknown, channel: string): AppControlSnapshotArgs => {
    const record = appControlRecord(value, channel);
    const args: AppControlSnapshotArgs = { ...parseAppControlLaneRef(record, channel) };
    const projectRoot = optionalAppControlString(record, "projectRoot", channel, 4096);
    if (projectRoot !== undefined) args.projectRoot = projectRoot;
    const x = optionalAppControlNumber(record, "x", channel, { min: 0, max: 100_000 });
    if (x !== undefined) args.x = x;
    const y = optionalAppControlNumber(record, "y", channel, { min: 0, max: 100_000 });
    if (y !== undefined) args.y = y;
    const coordinateSpace = optionalAppControlCoordinateSpace(record, channel);
    if (coordinateSpace !== undefined) args.coordinateSpace = coordinateSpace;
    return args;
  };

  const parseAppControlPointArgs = (value: unknown, channel: string): AppControlInspectPointArgs => {
    const record = appControlRecord(value, channel, true);
    const x = optionalAppControlNumber(record, "x", channel, { min: 0, max: 100_000 });
    const y = optionalAppControlNumber(record, "y", channel, { min: 0, max: 100_000 });
    if (x == null || y == null) invalidAppControlArg(channel, "x and y are required");
    const args: AppControlInspectPointArgs = { ...parseAppControlLaneRef(record, channel), x: x as number, y: y as number };
    const scale = optionalAppControlNumber(record, "scale", channel, { min: 0.01, max: 100 });
    if (scale !== undefined) args.scale = scale;
    const coordinateSpace = optionalAppControlCoordinateSpace(record, channel);
    if (coordinateSpace !== undefined) args.coordinateSpace = coordinateSpace;
    const projectRoot = optionalAppControlString(record, "projectRoot", channel, 4096);
    if (projectRoot !== undefined) args.projectRoot = projectRoot;
    const includeScreenshot = optionalAppControlBoolean(record, "includeScreenshot", channel);
    if (includeScreenshot !== undefined) args.includeScreenshot = includeScreenshot;
    return args;
  };

  const parseAppControlClickArgs = (value: unknown, channel: string): AppControlClickArgs => {
    const record = appControlRecord(value, channel, true);
    const x = optionalAppControlNumber(record, "x", channel, { min: 0, max: 100_000 });
    const y = optionalAppControlNumber(record, "y", channel, { min: 0, max: 100_000 });
    if (x == null || y == null) invalidAppControlArg(channel, "x and y are required");
    const scale = optionalAppControlNumber(record, "scale", channel, { min: 0.01, max: 100 });
    const coordinateSpace = optionalAppControlCoordinateSpace(record, channel);
    return {
      ...parseAppControlLaneRef(record, channel),
      x: x as number,
      y: y as number,
      ...(scale !== undefined ? { scale } : {}),
      ...(coordinateSpace !== undefined ? { coordinateSpace } : {}),
    };
  };

  const parseAppControlTypeTextArgs = (value: unknown, channel: string): AppControlTypeTextArgs => {
    const record = appControlRecord(value, channel, true);
    const text = optionalAppControlString(record, "text", channel, 10_000, { trim: false });
    if (text == null) invalidAppControlArg(channel, "text is required");
    return { ...parseAppControlLaneRef(record, channel), text: text as string };
  };

  const parseAppControlLaneOnlyArgs = (value: unknown, channel: string) =>
    parseAppControlLaneRef(appControlRecord(value, channel), channel);

  const parseAppControlRecordStartArgs = (value: unknown, channel: string): AppControlRecordStartArgs => {
    const record = appControlRecord(value, channel);
    const args: AppControlRecordStartArgs = { ...parseAppControlLaneRef(record, channel) };
    const caption = optionalAppControlString(record, "caption", channel, 500);
    if (caption !== undefined) args.caption = caption;
    const keepIdle = optionalAppControlBoolean(record, "keepIdle", channel);
    if (keepIdle !== undefined) args.keepIdle = keepIdle;
    const maxSeconds = optionalAppControlNumber(record, "maxSeconds", channel, { min: 1, max: 4 * 60 * 60 });
    if (maxSeconds !== undefined) args.maxSeconds = maxSeconds;
    const fps = optionalAppControlNumber(record, "fps", channel, { integer: true, min: 1, max: 60 });
    if (fps !== undefined) args.fps = fps;
    return args;
  };

  const parseAppControlCaptureProofArgs = (value: unknown, channel: string): AppControlCaptureProofArgs => {
    const record = appControlRecord(value, channel);
    const args: AppControlCaptureProofArgs = { ...parseAppControlLaneRef(record, channel) };
    const caption = optionalAppControlString(record, "caption", channel, 500);
    if (caption !== undefined) args.caption = caption;
    return args;
  };

  const terminalRecord = (value: unknown): Record<string, unknown> => (isRecord(value) ? value as Record<string, unknown> : {});

  const optionalTerminalString = (
    record: Record<string, unknown>,
    field: string,
    maxLength = 4096,
    trim = true,
  ): string | null | undefined => {
    const value = record[field];
    if (value === undefined) return undefined;
    if (value === null) return null;
    if (typeof value !== "string") throw new Error(`Invalid terminal payload: ${field} must be a string`);
    const text = trim ? value.trim() : value;
    if (text.includes("\0")) throw new Error(`Invalid terminal payload: ${field} cannot contain null bytes`);
    if (text.length > maxLength) throw new Error(`Invalid terminal payload: ${field} is too long`);
    return text;
  };

  const optionalTerminalNumber = (
    record: Record<string, unknown>,
    field: string,
    min: number,
    max: number,
  ): number | null | undefined => {
    const value = record[field];
    if (value === undefined) return undefined;
    if (value === null) return null;
    if (typeof value !== "number" || !Number.isFinite(value)) {
      throw new Error(`Invalid terminal payload: ${field} must be a finite number`);
    }
    const next = Math.floor(value);
    if (next < min || next > max) throw new Error(`Invalid terminal payload: ${field} is out of range`);
    return next;
  };

  const parseTerminalListArgs = (value: unknown): ChatTerminalListArgs => {
    const record = terminalRecord(value);
    return {
      chatSessionId: optionalTerminalString(record, "chatSessionId", 128),
      laneId: optionalTerminalString(record, "laneId", 512),
      limit: optionalTerminalNumber(record, "limit", 1, 500),
    };
  };

  const parseTerminalReadArgs = (value: unknown): ChatTerminalReadArgs => {
    const record = terminalRecord(value);
    return {
      terminalId: optionalTerminalString(record, "terminalId", 128),
      ptyId: optionalTerminalString(record, "ptyId", 128),
      chatSessionId: optionalTerminalString(record, "chatSessionId", 128),
      maxBytes: optionalTerminalNumber(record, "maxBytes", 1, 8 * 1024 * 1024),
      since: optionalTerminalNumber(record, "since", 0, 8 * 1024 * 1024),
    };
  };

  const parseTerminalPreviewArgs = (value: unknown): ChatTerminalPreviewArgs => {
    const record = terminalRecord(value);
    return {
      terminalId: optionalTerminalString(record, "terminalId", 128),
      chatSessionId: optionalTerminalString(record, "chatSessionId", 128),
      maxBytes: optionalTerminalNumber(record, "maxBytes", 1, 8 * 1024 * 1024),
    };
  };

  const parseTerminalWriteArgs = (value: unknown): ChatTerminalWriteArgs => {
    const record = terminalRecord(value);
    const data = optionalTerminalString(record, "data", 100_000, false);
    if (data == null) throw new Error("Invalid terminal payload: data is required");
    return {
      terminalId: optionalTerminalString(record, "terminalId", 128),
      ptyId: optionalTerminalString(record, "ptyId", 128),
      chatSessionId: optionalTerminalString(record, "chatSessionId", 128),
      data,
    };
  };

  const parseTerminalSignalArgs = (value: unknown): ChatTerminalSignalArgs => {
    const record = terminalRecord(value);
    const signal = optionalTerminalString(record, "signal", 16);
    if (signal !== "SIGINT" && signal !== "SIGTERM" && signal !== "SIGKILL") {
      throw new Error("Invalid terminal payload: signal must be SIGINT, SIGTERM, or SIGKILL");
    }
    return {
      terminalId: optionalTerminalString(record, "terminalId", 128),
      ptyId: optionalTerminalString(record, "ptyId", 128),
      chatSessionId: optionalTerminalString(record, "chatSessionId", 128),
      signal,
    };
  };

  const parseTerminalActiveForChatArgs = (value: unknown): ChatTerminalActiveForChatArgs => {
    const record = terminalRecord(value);
    const chatSessionId = optionalTerminalString(record, "chatSessionId", 128);
    if (!chatSessionId) throw new Error("Invalid terminal payload: chatSessionId is required");
    return { chatSessionId };
  };

  const parseTerminalReattachArgs = (value: unknown): ChatTerminalReattachArgs => {
    const record = terminalRecord(value);
    const chatSessionId = optionalTerminalString(record, "chatSessionId", 128);
    if (!chatSessionId) throw new Error("Invalid terminal payload: chatSessionId is required");
    const rawCols = record["cols"];
    const rawRows = record["rows"];
    const cols = typeof rawCols === "number" && Number.isFinite(rawCols) ? rawCols : null;
    const rows = typeof rawRows === "number" && Number.isFinite(rawRows) ? rawRows : null;
    return { chatSessionId, cols, rows };
  };

  const resolveComputerUseOwnerSnapshotArgs = async (
    _ctx: AppContext,
    args: ComputerUseOwnerSnapshotArgs,
  ): Promise<ComputerUseOwnerSnapshotArgs> => args;

  handle(IPC.appPing, async () => "pong" as const);

  // Dock badge = the LOUD attention tier only (sessions deterministically
  // waiting on the user). The renderer's attention rollup pushes count
  // changes; badge clears when nothing needs the user.
  handle(IPC.appSetDockBadgeCount, async (_event, input: unknown) => {
    const count = typeof input === "object" && input !== null
      ? Number((input as { count?: unknown }).count)
      : Number(input);
    const normalized = Number.isFinite(count) ? Math.max(0, Math.floor(count)) : 0;
    app.setBadgeCount(normalized);
    return { ok: true } as const;
  });

  // One completion chime across every window (see turnChimeArbiter.ts).
  const turnChimeArbiter = createTurnChimeArbiter({
    isAppFocused: () => Boolean(BrowserWindow.getFocusedWindow()),
  });
  handle(IPC.appClaimTurnChime, async (_event, input: unknown) => {
    const claim = readTurnChimeClaim(input);
    return { play: claim ? turnChimeArbiter.claim(claim) : false };
  });

  /**
   * Swallow this window's menu accelerators while it drives a remote screen.
   *
   * A takeover forwards every keystroke to the lane's display, and the person
   * driving reasonably presses ⌘Q to quit an app over there, or ⌘W to close a
   * window. `preventDefault` in the renderer does not touch an Electron menu
   * accelerator — it fires first and independently — so ⌘Q on the remote
   * desktop quit ADE instead. That is what kept closing the dev window
   * mid-test, cleanly and with nothing in the log to explain it.
   *
   * Scoped to the calling window's own contents, and to the span of the
   * takeover: the renderer turns it off when the pointer lock ends, and the
   * menu works normally everywhere else.
   */
  handle(IPC.appSetIgnoreMenuShortcuts, async (event, input: unknown) => {
    const ignore = typeof input === "object" && input !== null
      ? (input as { ignore?: unknown }).ignore === true
      : input === true;
    event.sender.setIgnoreMenuShortcuts(ignore);
    return { ok: true } as const;
  });

  handle(IPC.captureGestureUpdateSettings, async (_event, input: unknown) => {
    const enabled = typeof input === "object" && input !== null
      && (input as { enabled?: unknown }).enabled === true;
    return updateCaptureGestureSettings?.({ enabled })
      ?? getCaptureGestureHealth?.()
      ?? UNAVAILABLE_CAPTURE_GESTURE_HEALTH;
  });

  handle(IPC.captureGestureGetHealth, async () =>
    getCaptureGestureHealth?.() ?? UNAVAILABLE_CAPTURE_GESTURE_HEALTH);

  handle(IPC.captureGestureRetry, async () =>
    retryCaptureGesture?.() ?? getCaptureGestureHealth?.() ?? UNAVAILABLE_CAPTURE_GESTURE_HEALTH);

  handle(IPC.captureGestureCaptureNow, async () => ({
    started: captureGestureNow?.() ?? false,
  }));

  handle(
    IPC.attentionGetSnapshot,
    async (_event, input: unknown) => attentionAccountCoordinator.getSnapshot(input),
  );

  handle(
    IPC.attentionAcknowledge,
    async (_event, input: unknown) => attentionAccountCoordinator.acknowledge(input),
  );

  handle(
    IPC.attentionReportPresence,
    async (_event, input: unknown) => attentionAccountCoordinator.reportPresence(input),
  );

  handle(
    IPC.attentionGetPreferences,
    async (_event, input: unknown) => attentionAccountCoordinator.getPreferences(input),
  );

  handle(
    IPC.attentionPutPreferences,
    async (_event, input: unknown) => attentionAccountCoordinator.putPreferences(input),
  );

  handle(
    IPC.attentionPutMachinePreferences,
    async (_event, input: unknown) => {
      const request = input && typeof input === "object" && !Array.isArray(input)
        ? input as {
            accountOwnerId?: unknown;
            machineKey?: unknown;
            preferences?: unknown;
          }
        : {};
      return attentionAccountCoordinator.putActivityMachinePreferences(
        request.machineKey,
        request.preferences,
        request.accountOwnerId,
      );
    },
  );

  handle(
    IPC.attentionListDevices,
    async (_event, input: unknown) => attentionAccountCoordinator.listDevices(input),
  );

  handle(
    IPC.attentionPutDevicePreferences,
    async (_event, input: unknown) => {
      const request = input && typeof input === "object" && !Array.isArray(input)
        ? input as { accountOwnerId?: unknown; deviceId?: unknown; preferences?: unknown }
        : {};
      return attentionAccountCoordinator.putDevicePreferences(
        request.deviceId,
        request.preferences,
        request.accountOwnerId,
      );
    },
  );

  handle(
    IPC.attentionRenameDevice,
    async (_event, input: unknown) => {
      const request = input && typeof input === "object" && !Array.isArray(input)
        ? input as { accountOwnerId?: unknown; deviceId?: unknown; customName?: unknown }
        : {};
      return attentionAccountCoordinator.renameDevice(
        request.deviceId,
        request.customName,
        request.accountOwnerId,
      );
    },
  );

  handle(
    IPC.attentionPutProjectPreferences,
    async (_event, input: unknown) => {
      const request = input && typeof input === "object" && !Array.isArray(input)
        ? input as { accountOwnerId?: unknown; projectId?: unknown; preferences?: unknown }
        : {};
      return attentionAccountCoordinator.putProjectPreferences(
        request.projectId,
        request.preferences,
        request.accountOwnerId,
      );
    },
  );

  handle(
    IPC.attentionSetSessionMuted,
    async (_event, input: unknown) => {
      const request = input && typeof input === "object" && !Array.isArray(input)
        ? input as { accountOwnerId?: unknown; sessionId?: unknown; muted?: unknown }
        : {};
      return attentionAccountCoordinator.setSessionMuted(
        request.sessionId,
        request.muted,
        request.accountOwnerId,
      );
    },
  );

  handle(IPC.attentionOpenAlert, async (_event, itemId: unknown) => {
    openDesktopAlert?.(itemId);
  });

  handle(IPC.botsAlert, async (_event, input: unknown) => {
    presentBotAlert?.(input);
  });

  handle(IPC.attentionOpenItem, async (_event, input: unknown) => {
    const item = parseAttentionItem(input);
    if (!item) throw new Error("Invalid Activity item.");
    await openAttentionItem?.(item);
  });

  handle(
    IPC.analyticsCapture,
    async (
      _event,
      input: unknown,
    ) => {
      if (!productAnalyticsService) return { accepted: false, reason: "not_configured" };
      const parsed = parseProductAnalyticsCapture(input, "desktop");
      if (!parsed.ok) return { accepted: false, reason: parsed.reason };
      const { projectId: _untrustedProjectId, dedupeKey, ...safeInput } = parsed.value;
      let projectId: string | null = null;
      try {
        projectId = getCtx().projectId;
      } catch {
        // Projectless desktop screens are still valid analytics events.
      }
      return productAnalyticsService.capture({
        ...safeInput,
        surface: "desktop",
        ...(projectId ? { projectId } : {}),
        ...(safeInput.event === "ade_project_opened" && projectId
          ? { dedupeKey: `desktop_project_opened:${projectId}` }
          : { dedupeKey }),
      });
    },
  );
  handle(
    IPC.analyticsGetStatus,
    async (): Promise<ProductAnalyticsStatus> => productAnalyticsService?.getStatus() ?? fallbackAnalyticsStatus(),
  );
  handle(
    IPC.analyticsSetEnabled,
    async (_event, enabled: boolean): Promise<ProductAnalyticsStatus> => {
      fallbackAnalyticsEnabled = enabled === true;
      return productAnalyticsService?.setEnabled(fallbackAnalyticsEnabled) ?? fallbackAnalyticsStatus();
    },
  );

  handle(
    IPC.localhostProbePort,
    async (_event, args: { port: number }): Promise<boolean> => {
      return probeLocalhostPort(args?.port);
    },
  );

  // Dev servers ADE noticed in terminal output. Read-only and in-memory: this
  // never probes a port, it reports what a command already printed.
  handle(
    IPC.localhostGetDevServers,
    async (_event, args: DevServersArgs = {}): Promise<DevServersResult> => {
      return ensureBuiltInBrowser().getDevServers(args ?? {});
    },
  );

  ipcMain.on(
    IPC.appLogDebugEvent,
    (event, arg: { event?: string; payload?: Record<string, unknown> | null }) => {
      if (!isTrustedAdeRendererSender(event)) return;
      const ctx = getCtx();
      const rawEvent = typeof arg?.event === "string" ? arg.event.trim() : "";
      if (!rawEvent) return;
      const eventName = rawEvent.startsWith("renderer.")
        ? rawEvent
        : `renderer.${rawEvent}`;
      const payload =
        arg?.payload && typeof arg.payload === "object" ? arg.payload : {};
      ctx.logger.info(eventName, {
        windowId: BrowserWindow.fromWebContents(event.sender)?.id ?? null,
        projectRoot: ctx.project.rootPath,
        ...payload,
      });
    },
  );

  ipcMain.on(IPC.appReportRendererMemory, (event, snapshot: unknown) => {
    if (!isTrustedAdeRendererSender(event)) return;
    noteRendererMemory(event.sender.id, snapshot);
  });

  handle(IPC.appGetProject, async () => {
    const ctx = getCtx();
    return ctx.hasUserSelectedProject ? ctx.project : null;
  });

  let windowSessionAnswered = false;
  let windowSessionReadsBeforeAnswer = 0;
  // Launch diagnostics for the first answer (see `startupLoopStalls.ts`).
  startStartupLoopStallWatch();
  handle(IPC.appGetWindowSession, async (event) => {
    const receivedMs = Math.round(process.uptime() * 1000);
    const receivedAtEpochMs = Date.now();
    if (!windowSessionAnswered) windowSessionReadsBeforeAnswer += 1;
    // The first window can load before the launch has opened its project.
    await waitForStartupProjectOpen?.();
    // The window can close while the launch is still opening its project.
    if (event.sender.isDestroyed()) return null;
    const windowId = BrowserWindow.fromWebContents(event.sender)?.id ?? null;
    if (!windowSessionAnswered) {
      // Launch report: when main got the first request and answered it
      // (process uptime, and wall clock to line up with the renderer's
      // `ade:boot:*` marks), how long it waited for the launch's project
      // open, and the times main's loop was blocked until then.
      windowSessionAnswered = true;
      const answeredMs = Math.round(process.uptime() * 1000);
      getCtx().logger.info("startup.window_session_first", {
        receivedAtEpochMs,
        receivedMs,
        startupOpenWaitMs: answeredMs - receivedMs,
        answeredMs,
        answeredAtEpochMs: Date.now(),
        readsBeforeAnswer: windowSessionReadsBeforeAnswer,
        mainLoopStalls: takeStartupLoopStalls(),
        cspHookCalls: rendererCspHookCounts.calls,
        cspHookApplied: rendererCspHookCounts.applied,
      });
    }
    if (getWindowSession) return getWindowSession(windowId);
    const ctx = getCtx();
    return {
      windowId,
      project: ctx.hasUserSelectedProject ? ctx.project : null,
      binding: ctx.hasUserSelectedProject
        ? {
          kind: "local",
          key: `local:${ctx.project.rootPath}`,
          rootPath: ctx.project.rootPath,
          displayName: ctx.project.displayName,
        }
        : null,
      openProjectTabs: ctx.hasUserSelectedProject ? [ctx.project] : [],
    };
  });

  handle(IPC.appGetWelcomeVideoState, async (): Promise<AppWelcomeVideoState> => {
    const state = readGlobalState(globalStatePath);
    return normalizeWelcomeVideoState(state.welcomeVideo);
  });

  handle(
    IPC.appMarkWelcomeVideoSeen,
    async (_event, arg: { reason?: "completed" | "dismissed" } = {}): Promise<AppWelcomeVideoState> => {
      const state = readGlobalState(globalStatePath);
      const current = normalizeWelcomeVideoState(state.welcomeVideo);
      const timestamp = new Date().toISOString();
      const next: AppWelcomeVideoState = {
        ...current,
        completedAt: arg.reason === "completed" ? timestamp : current.completedAt,
        dismissedAt: arg.reason === "completed" ? current.dismissedAt : timestamp,
      };
      writeGlobalState(globalStatePath, {
        ...state,
        welcomeVideo: next,
      });
      return next;
    },
  );

  handle(IPC.appGetLaunchGateState, async () => ({
    resolved: launchGateResolved,
  }));

  handle(IPC.appResolveLaunchGate, async () => {
    launchGateResolved = true;
    return { resolved: true as const };
  });

  handle(IPC.appSetWindowProjectTabs, async (event, arg: { rootPaths?: string[] } = {}) => {
    const windowId = BrowserWindow.fromWebContents(event.sender)?.id ?? null;
    const rootPaths = Array.isArray(arg?.rootPaths)
      ? arg.rootPaths.filter((rootPath): rootPath is string => typeof rootPath === "string")
      : [];
    const openProjectTabs = setWindowProjectTabs
      ? setWindowProjectTabs(windowId, rootPaths)
      : [];
    return { openProjectTabs };
  });

  handle(IPC.appSetWindowRepositoryTabs, async (event, arg: { tabs?: unknown } = {}) => {
    const windowId = BrowserWindow.fromWebContents(event.sender)?.id ?? null;
    setWindowRepositoryTabs?.(windowId, arg?.tabs);
    return { ok: true as const };
  });

  handle(IPC.appNewWindow, async () => {
    if (!createWindow) return { windowId: null };
    const result = await createWindow({ projectRoot: null });
    return { windowId: result.windowId };
  });

  handle(
    IPC.appOpenProjectInNewWindow,
    async (_event, arg: { binding?: OpenProjectBinding }) => {
      const binding = arg?.binding;
      const rootPath = typeof binding?.rootPath === "string" ? binding.rootPath.trim() : "";
      if (!rootPath) throw new Error("rootPath is required");
      if (!createWindow) return { windowId: null, project: null };
      if (binding?.kind === "remote") return createWindow({ remoteBinding: binding });
      return createWindow({ projectRoot: rootPath });
    },
  );

  const screenPointArg = (arg: { x?: number; y?: number } | null | undefined) => {
    const x = Number(arg?.x);
    const y = Number(arg?.y);
    return Number.isFinite(x) && Number.isFinite(y) ? { x: Math.round(x), y: Math.round(y) } : null;
  };

  handle(
    IPC.appProjectTabDragStart,
    async (
      event,
      arg: {
        binding?: OpenProjectBinding;
        grab?: { x?: number; y?: number };
        moveSource?: boolean;
        point?: { x?: number; y?: number } | null;
      } = {},
    ) => {
      const source = BrowserWindow.fromWebContents(event.sender);
      const binding = arg?.binding;
      const grabX = Number(arg?.grab?.x);
      const grabY = Number(arg?.grab?.y);
      if (
        !projectTabDrag
        || !source
        || !binding
        || (binding.kind !== "local" && binding.kind !== "remote")
        || !Number.isFinite(grabX)
        || !Number.isFinite(grabY)
      ) {
        return { windowId: null };
      }
      return projectTabDrag.start({
        source,
        binding,
        grab: { x: grabX, y: grabY },
        moveSource: arg?.moveSource === true,
        point: screenPointArg(arg?.point),
      });
    },
  );

  // Fire-and-forget: the source window reports the pointer on every move.
  ipcMain.on(IPC.appProjectTabDragMove, (event, arg: { x?: number; y?: number } | null) => {
    if (!isTrustedAdeRendererSender(event)) return;
    const point = screenPointArg(arg);
    if (point) projectTabDrag?.move(point);
  });

  // A null point means the renderer cancelled the drag: end it without a drop.
  handle(IPC.appProjectTabDragEnd, async (event, arg: { point?: { x?: number; y?: number } | null } = {}) => {
    if (!projectTabDrag) return { merged: false, intoSender: false };
    const point = screenPointArg(arg?.point);
    const result = projectTabDrag.end(point, { cancelled: point == null });
    const senderId = BrowserWindow.fromWebContents(event.sender)?.id ?? null;
    return {
      merged: result.merged,
      intoSender: result.merged && senderId != null && result.targetWindowId === senderId,
    };
  });

  handle(IPC.appCloseWindow, async (event, arg: { windowId?: number | null } = {}) => {
    const requestedWindowId = Number.isFinite(arg?.windowId)
      ? Number(arg.windowId)
      : BrowserWindow.fromWebContents(event.sender)?.id ?? null;
    if (!closeWindow) return { closed: false };
    return closeWindow(requestedWindowId);
  });

  /**
   * The ordinary window close, asked for by the renderer.
   *
   * `appCloseWindow` deliberately skips the "you have work running" prompt —
   * it is the programmatic close a project tab uses. ⌘W must NOT skip it, so
   * this one calls `win.close()` and lets `handleMainWindowCloseRequested` ask
   * the question exactly as the title-bar button and the old `role: "close"`
   * menu item did. It exists because ⌘W is now a menu *command* the renderer
   * may claim for the built-in browser's tab; when nothing claims it, the
   * renderer asks for this instead.
   */
  handle(IPC.appRequestWindowClose, async (event): Promise<{ requested: boolean }> => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win || win.isDestroyed()) return { requested: false };
    win.close();
    return { requested: true };
  });

  handle(IPC.appOpenExternal, async (_event, arg: { url: string }): Promise<void> => {
    await openExternalUrl(arg?.url);
  });

  /**
   * Deep-link into an OS settings pane by id. The renderer cannot do this
   * itself: `x-apple.systempreferences:` is not in the external-URL scheme
   * allowlist, and widening that allowlist to fix one button would let any
   * renderer-supplied string reach `shell.openExternal`. Resolving a small
   * enum to a vetted constant here keeps the allowlist closed.
   */
  // The Tailscale app on this computer, from a fixed list of install paths:
  // nothing the renderer sends reaches `shell.openPath`.
  handle(IPC.appOpenTailscale, async (): Promise<{ opened: boolean; message?: string }> => {
    const candidates = process.platform === "darwin"
      ? ["/Applications/Tailscale.app"]
      : process.platform === "win32"
        ? [...new Set([process.env.ProgramFiles, "C:\\Program Files"].filter((dir): dir is string => Boolean(dir?.trim())))]
          .map((dir) => path.win32.join(dir, "Tailscale", "tailscale-ipn.exe"))
        : [];
    const target = candidates.find((candidate) => fs.existsSync(candidate));
    if (!target) return { opened: false, message: `${BRAND.NAME} couldn't find the Tailscale app on this computer.` };
    const failure = await shell.openPath(target);
    if (failure) {
      getCtx().logger.warn("app.open_tailscale_failed", { reason: failure });
      return { opened: false, message: `Tailscale didn't open: ${failure}` };
    }
    return { opened: true };
  });

  handle(
    IPC.appOpenSystemSettingsPane,
    async (_event, arg: { paneId?: unknown }): Promise<AppOpenSystemSettingsPaneResult> => {
      const paneId = arg?.paneId;
      if (!isSystemSettingsPaneId(paneId)) {
        getCtx().logger.warn("app.open_system_settings_pane_unknown", {
          paneId: typeof paneId === "string" ? paneId : null,
        });
        return { opened: false };
      }
      try {
        await shell.openExternal(SYSTEM_SETTINGS_PANE_URLS[paneId]);
        return { opened: true };
      } catch (error) {
        getCtx().logger.warn("app.open_system_settings_pane_failed", {
          paneId,
          reason: error instanceof Error ? error.message : String(error),
        });
        return { opened: false };
      }
    },
  );

  const resolveRendererSuppliedPath = (rawPath: string, projectRoot: string): string => {
    let inputPath = rawPath;
    if (/^ade-artifact:\/\/project(?:\/|$)/i.test(inputPath)) {
      const parsed = new URL(inputPath);
      inputPath = decodeURIComponent(parsed.pathname.replace(/^\/+/, ""));
    }
    if (/^file:\/\//i.test(inputPath)) {
      try {
        inputPath = fileURLToPath(inputPath);
      } catch {
        inputPath = decodeURIComponent(inputPath.replace(/^file:\/\//i, ""));
      }
    }
    if (path.isAbsolute(inputPath)) return path.resolve(inputPath);
    // A relative path names a file in the project. With no project open there
    // is nothing to resolve it against (not the process's working directory).
    if (!projectRoot?.trim()) throw pathOutsideAllowedDirsError();
    return path.resolve(projectRoot, inputPath.replace(/\\/g, "/"));
  };

  const resolveAllowedRendererPath = (rawPath: string): string => {
    const raw = typeof rawPath === "string" ? rawPath.trim() : "";
    if (!raw) throw new Error("Missing path.");
    const ctx = getCtx();
    const normalized = resolveRendererSuppliedPath(raw, ctx.project.rootPath);
    // resolvePathWithinRoot follows symlinks via fs.realpath while validating
    // containment, so we both reject symlinks pointing outside the allowlist
    // *and* return the canonical real path for callers to read from. Returning
    // the lexical path would still be safe because the check resolved real
    // paths, but handing back the realpath avoids any TOCTOU-adjacent surprises
    // and keeps file I/O pinned to the validated target.
    // `resolveWithinAllowedDirs` owns the allowlist loop and, crucially, which
    // failure earns which message: only a containment failure is "outside
    // allowed directories"; a missing file keeps the resolver's own reason.
    return resolveWithinAllowedDirs(getAllowedDirs(getCtx), normalized);
  };

  // Both of these are the base64/in-memory ceiling, single-sourced from
  // `chatAttachmentLimits` so the constant and the message can never drift.
  const MAX_IMAGE_BYTES = LEGACY_MAX_CHAT_ATTACHMENT_BYTES;
  const MAX_TEMP_ATTACHMENT_BYTES = LEGACY_MAX_CHAT_ATTACHMENT_BYTES;


  /**
   * The directory a staged chat attachment lands in. Inside the project's
   * `.ade` so CLI subprocesses (and the Files viewer) can reach it; system temp
   * when no project is open.
   */
  const agentChatTempAttachmentDir = (): string => {
    const ctx = getCtx();
    return ctx.project?.rootPath
      ? projectAttachmentsDir(ctx.project.rootPath)
      : path.join(app.getPath("temp"), "ade-attachments");
  };

  const saveAgentChatTempAttachmentBuffer = async (
    content: Buffer,
    filename: string,
  ): Promise<{ path: string }> => {
    if (content.byteLength > MAX_TEMP_ATTACHMENT_BYTES) {
      throw new Error(legacyAttachmentCapMessage("Temporary attachments"));
    }
    return await stageAttachmentBytes({
      content,
      filename,
      attachmentsDir: agentChatTempAttachmentDir(),
    });
  };

  /**
   * Stage a file that already exists on this machine's disk by copying it,
   * never by round-tripping its bytes through base64 and IPC. Drag-drop and the
   * file picker both hand the renderer a real path via `webUtils`, so the only
   * thing that has to cross the boundary is the path itself — which is why this
   * path carries the 50 MB product cap while the base64 handler keeps 10 MB.
   *
   * The rule itself lives in `shared/chatAttachmentStagingFs` so this handler,
   * the ADE action registry's `chat.copyTempAttachment`, and the sync host's
   * upload route all name the destination the same way.
   */
  const copyAgentChatTempAttachmentFile = async (
    sourcePath: string,
    filename: string,
  ): Promise<{ path: string }> => await stageAttachmentCopy({
    sourcePath,
    filename,
    attachmentsDir: agentChatTempAttachmentDir(),
  });

  handle(IPC.appRevealPath, async (_event, arg: { path: string }): Promise<void> => {
    const raw = typeof arg?.path === "string" ? arg.path.trim() : "";
    if (!raw) return;
    const ctx = getCtx();
    const normalized = resolveRendererSuppliedPath(raw, ctx.project.rootPath);
    // Validate the path is within known safe directories only.
    // Reject requests to reveal arbitrary paths (e.g. ~/.ssh, /etc, /System).
    const allowedDirs = getAllowedDirs(getCtx);
    const allowed = allowedDirs.some((dir) => {
      try {
        resolvePathWithinRoot(dir, normalized);
        return true;
      } catch {
        return false;
      }
    });
    if (!allowed) {
      throw pathOutsideAllowedDirsError();
    }
    shell.showItemInFolder(normalized);
  });

  handle(IPC.appOpenPath, async (_event, arg: { path: string }): Promise<void> => {
    const raw = typeof arg?.path === "string" ? arg.path.trim() : "";
    if (!raw) return;
    const ctx = getCtx();
    const normalized = resolveRendererSuppliedPath(raw, ctx.project.rootPath);
    const allowedDirs = getAllowedDirs(getCtx);
    let allowed = allowedDirs.some((dir) => {
      try {
        resolvePathWithinRoot(dir, normalized);
        return true;
      } catch {
        return false;
      }
    });
    // Pi keeps its user-owned profile outside the project roots. Permit only
    // the three known JSON config files, never arbitrary files under ~/.pi.
    if (!allowed) {
      const pi = resolvePiInstallation();
      const piConfigPaths = [pi.settingsPath, pi.authPath, pi.modelsPath].map((value) => path.resolve(value));
      allowed = piConfigPaths.some((candidate) => pathsEqual(candidate, normalized));
    }
    if (!allowed) {
      throw pathOutsideAllowedDirsError();
    }
    const errorMessage = await shell.openPath(normalized);
    if (errorMessage) {
      throw new Error(`Failed to open path: ${errorMessage}`);
    }
  });

  handle(IPC.appWriteClipboardText, async (_event, arg: { text: string }): Promise<void> => {
    const text = typeof arg?.text === "string" ? arg.text : "";
    await clipboard.writeText(text);
  });

  handle(IPC.appReadClipboardText, async (): Promise<string> => {
    return (await clipboard.readText()) ?? "";
  });

  handle(IPC.appHasClipboardImage, async (): Promise<boolean> => {
    return !(await readClipboardImage(await readClipboardItem())).isEmpty();
  });

  handle(IPC.appReadClipboardImage, async (): Promise<{ data: string; filename: string; mimeType: string } | null> => {
    const image = await readClipboardImage(await readClipboardItem());
    if (image.isEmpty()) return null;
    const encoded = encodeClipboardImageWithinCap(image, MAX_TEMP_ATTACHMENT_BYTES);
    if (!encoded) throw new Error(legacyAttachmentCapMessage("Clipboard image"));
    return {
      data: encoded.data.toString("base64"),
      filename: encoded.filename,
      mimeType: encoded.mimeType,
    };
  });

  handle(
    IPC.appConvertImageToJpeg,
    async (
      _event,
      arg: { data?: string; filename?: string; mimeType?: string | null },
    ): Promise<ConvertImageToJpegResult> => {
      if (typeof arg?.data !== "string" || !arg.data.length) {
        throw new Error("Image data is required.");
      }
      const filename = typeof arg.filename === "string" && arg.filename.trim()
        ? arg.filename
        : "photo.heic";
      const maxEncodedLength = maxBase64EncodedLength(MAX_TEMP_ATTACHMENT_BYTES);
      if (arg.data.length > maxEncodedLength) {
        throw new Error(legacyAttachmentCapMessage("Temporary attachments"));
      }
      const content = Buffer.from(arg.data, "base64");
      if (content.byteLength > MAX_TEMP_ATTACHMENT_BYTES) {
        throw new Error(legacyAttachmentCapMessage("Temporary attachments"));
      }
      try {
        const converted = await convertImageBufferToJpeg(
          content,
          filename,
          arg.mimeType,
          { logger: getCtx().logger },
        );
        return {
          ok: true,
          data: converted.data.toString("base64"),
          filename: converted.filename,
          mimeType: converted.mimeType,
        };
      } catch (error) {
        if (error instanceof ImageAttachmentConversionError) {
          return { ok: false, errorCode: error.code };
        }
        throw error;
      }
    },
  );

  handle(IPC.appSaveClipboardImageAttachment, async (): Promise<{ path: string; mimeType: string; previewDataUrl: string | null } | null> => {
    const image = await readClipboardImage(await readClipboardItem());
    if (image.isEmpty()) return null;
    const encoded = encodeClipboardImageWithinCap(image, MAX_TEMP_ATTACHMENT_BYTES);
    if (!encoded) throw new Error(legacyAttachmentCapMessage("Clipboard image"));
    const saved = await saveAgentChatTempAttachmentBuffer(encoded.data, encoded.filename);
    const previewImage = image.resize({ width: 96, height: 96, quality: "best" });
    return {
      path: saved.path,
      mimeType: encoded.mimeType,
      previewDataUrl: previewImage.isEmpty() ? null : previewImage.toDataURL(),
    };
  });

  handle(IPC.appGetImageDataUrl, async (_event, arg: { path: string }): Promise<{ dataUrl: string }> => {
    const filePath = resolveAllowedRendererPath(arg?.path);
    // Use async fs APIs and a size pre-check so a 10 MB image read never
    // blocks the main process event loop (input dispatch, IPC, window
    // animations all share that loop). The MIME type is derived from the
    // file's *bytes*, not its extension, so a renderer can't smuggle
    // arbitrary text/binary back as a base64 `image/png` data URL.
    const { dataUrl } = await readImageFileAsDataUrl(filePath, { logger: getCtx().logger });
    return { dataUrl };
  });

  handle(IPC.appWriteClipboardImage, async (_event, arg: { path: string }): Promise<void> => {
    const filePath = resolveAllowedRendererPath(arg?.path);
    // Apply the same size + magic-byte preflight as `appGetImageDataUrl` so
    // we can't hand `nativeImage.createFromPath` a giant or non-image file
    // (which would otherwise silently produce an empty image, or worse,
    // attempt a sync read of a 100 MB binary on the main process). We then
    // hand the already-read buffer to `nativeImage.createFromBuffer` so the
    // file isn't read a second time off the main thread.
    const { data } = await readImageFile(filePath, MAX_IMAGE_BYTES);
    const image = nativeImage.createFromBuffer(data);
    if (image.isEmpty()) {
      throw new Error("Unable to read image.");
    }
    await writeClipboardFlavors({ image });
  });

  handle(
    IPC.appOpenPathInEditor,
    async (
      _event,
      arg: {
        rootPath: string;
        relativePath?: string;
        target: OpenPathTarget;
        remote?: OpenPathInEditorRemote;
      },
    ): Promise<void> => {
      const rootRaw = typeof arg?.rootPath === "string" ? arg.rootPath.trim() : "";
      const relRaw = typeof arg?.relativePath === "string" ? arg.relativePath.trim() : "";
      const target = arg?.target;
      if (!rootRaw) throw new Error("Missing root path.");
      const editor = typeof target === "string" && target !== "default" && target !== "finder"
        ? editorTargetDefinition(target)
        : null;
      if (target !== "default" && target !== "finder" && !editor) {
        throw new Error("Unsupported editor target.");
      }

      if (arg?.remote) {
        if (!isRemoteEditorOpenRequest(arg.remote)) {
          throw new Error("Remote editor opening is only supported over SSH.");
        }
        await openRemoteWorkspaceInEditor({
          target,
          hostname: arg.remote.hostname.trim(),
          rootPath: rootRaw,
        });
        return;
      }

      const rootPath = path.resolve(rootRaw);

      // Validate the renderer-supplied root is a known workspace root
      // (same pattern as appRevealPath).
      const allowedRoots = getAllowedDirs(getCtx);
      const rootAllowed = allowedRoots.some((dir) => {
        try {
          resolvePathWithinRoot(dir, rootPath);
          return true;
        } catch {
          return false;
        }
      }) || getCtx().fileService?.isExternalWorkspaceRoot(rootPath) === true;
      if (!rootAllowed) {
        // No path in the line: which case it was is enough. A root that does
        // not exist here is another machine's folder (a lane that lives on a
        // paired computer); one that matches an allowed root only when case
        // is ignored is a path-spelling mismatch (a Windows drive letter).
        const loweredRoot = rootPath.toLowerCase();
        getCtx().logger?.warn("editor.open_root_refused", {
          platform: process.platform,
          allowedRootCount: allowedRoots.length,
          windowHasProject: Boolean(getCtx().project?.rootPath?.trim()),
          rootExists: fs.existsSync(rootPath),
          caseOnlyMismatch: allowedRoots.some((dir) => {
            const allowed = path.resolve(dir).toLowerCase();
            return loweredRoot === allowed || loweredRoot.startsWith(`${allowed}${path.sep}`);
          }),
          laneWorktreeShape: new RegExp(String.raw`[\\/]${ADE_DIR_NAME_PATTERN}[\\/]worktrees[\\/]`).test(rootPath),
        });
        throw new Error("rootPath is outside allowed directories.");
      }

      let targetPath: string;
      try {
        const candidatePath = relRaw ? path.resolve(rootPath, relRaw) : rootPath;
        targetPath = resolvePathWithinRoot(rootPath, candidatePath, { allowMissing: true });
      } catch (resolveError: unknown) {
        // Only translate containment errors; rethrow unexpected failures.
        // The relative path is the renderer's (a file the person picked).
        if (isPathEscapeError(resolveError)) {
          throw markExpected(new Error("relativePath escapes rootPath."), "user");
        }
        throw resolveError;
      }

      await openLocalWorkspaceInEditor({
        target,
        targetPath,
        openDefault: async (openPath) => {
          const errorMessage = await shell.openPath(openPath);
          if (errorMessage) {
            throw new Error(`Failed to open path: ${errorMessage}`);
          }
        },
        revealInFolder: (openPath) => {
          shell.showItemInFolder(openPath);
        },
      });
    }
  );

  // Called as a surface that shows the background service opens. Status reads do
  // not probe it on their own while the brain is connected, so this asks for a
  // fresh answer for that surface. Recovery and reports ask through
  // `getStatusAfterServiceProbe`.
  handle(IPC.appRefreshServiceHealth, async (): Promise<void> => {
    await localRuntimeConnectionPool?.refreshServiceHealthForView();
  });

  handle(IPC.appGetInfo, async (): Promise<AppInfo> => {
    const localRuntimeStatus = localRuntimeConnectionPool
      ? await localRuntimeConnectionPool.getFreshStatus()
      : null;
    return {
      appVersion: app.getVersion(),
      // main.ts's applyPackagedChannelDefaults() has already normalized this
      // env var (and pointed ADE_HOME at ~/.ade-<channel>) before any window
      // exists, so reading it here is the same value the preload sees in argv.
      packageChannel: normalizeAppPackageChannel(process.env.ADE_PACKAGE_CHANNEL),
      isPackaged: app.isPackaged,
      automationsEnabled: areAutomationsEnabledForPackagedState(app.isPackaged),
      platform: process.platform,
      arch: process.arch,
      versions: {
        electron: process.versions.electron ?? "unknown",
        chrome: process.versions.chrome ?? "unknown",
        node: process.versions.node ?? "unknown",
        v8: process.versions.v8 ?? "unknown"
      },
      env: {
        nodeEnv: process.env.NODE_ENV,
        viteDevServerUrl: process.env.VITE_DEV_SERVER_URL
      },
      localRuntime: localRuntimeStatus
    };
  });

  handle(IPC.appGetInstalledEditors, async (): Promise<EditorTarget[]> => {
    return await detectInstalledEditorTargets();
  });

  /**
   * The browsers this machine can open a link in, each with its real app icon.
   *
   * A detection failure is not worth failing the menu over: the renderer still
   * offers ADE's own browser and the system default, so the answer degrades to
   * "no extra browsers" rather than to an error row.
   */
  handle(IPC.appGetInstalledBrowsers, async (): Promise<InstalledBrowser[]> => {
    try {
      const detected = await detectBrowsersCached();
      return await Promise.all(
        detected.map(async (browser) => ({
          id: browser.id,
          label: browser.label,
          iconDataUrl: await browserIconDataUrl(browser.appPath),
        })),
      );
    } catch (error) {
      getCtx().logger.warn("app.get_installed_browsers_failed", {
        reason: error instanceof Error ? error.message : String(error),
      });
      return [];
    }
  });

  /**
   * An installed app's icon by name, for transcript rows that name the app an
   * agent drove. Cached per name in the main process; a miss is null, never an
   * error, because the row simply draws its glyph.
   */
  handle(IPC.appGetAppIcon, async (_event, arg: { name?: unknown }): Promise<string | null> => {
    // Only ADE's own renderer may ask: the answer says whether an app bundle exists.
    try {
      return await appIconDataUrlByName(typeof arg?.name === "string" ? arg.name : "");
    } catch {
      return null;
    }
  });

  handle(
    IPC.appOpenInBrowser,
    async (_event, arg: { url?: string; browserId?: string }): Promise<void> => {
      await openUrlInBrowser(typeof arg?.url === "string" ? arg.url : "", arg?.browserId);
    },
  );

  handle(IPC.appGetResourceUsage, async (_event, arg?: { fresh?: boolean } | null): Promise<AppResourceUsageSnapshot> => {
    const ctx = getCtx();
    const contexts = getResourceUsageContexts?.() ?? [ctx];
    return getCachedAppResourceUsageSnapshot(
      contexts.length > 0 ? contexts : [ctx],
      localRuntimeConnectionPool,
      arg?.fresh === true ? "fresh" : "calm-ok",
    );
  });

  // Machine-level daemon health (slow-action window). Direct IPC like
  // getResourceUsage: the connection pool lives in Electron main, so there is no
  // action-domain routing and no runtime-backed null-service risk.
  handle(IPC.appGetRuntimeHealth, async (): Promise<RuntimeHealthSnapshot> => {
    return (
      localRuntimeConnectionPool?.getRuntimeHealth?.()
      ?? { slowActions24h: 0, slowActionP95Ms: null, sampledAt: new Date().toISOString() }
    );
  });

  // Restart this machine's ADE brain (the com.ade.runtime launch agent) through
  // the same `serve --install-service` boundary the launcher uses, which does a
  // verified unload → reap → load handover. Direct IPC on purpose: the pool
  // lives in Electron main and the daemon being restarted cannot route its own
  // restart, so there is no action-domain routing and no null-service risk.
  // Resolves only once the replacement brain answers a ping, and throws when it
  // does not — the renderer cannot observe brain readiness itself.
  handle(IPC.appRestartBackgroundService, async (): Promise<void> => {
    if (!projectRecoveryService) {
      throw new Error(`This window does not manage the ${BRAND.NAME} background service.`);
    }
    await restartBrainForRepair(projectRecoveryService, productAnalyticsService);
  });

  // With no project open (or one on another machine) there is no project
  // monitor, but this computer's disk can still fill up: read the disk ADE's
  // own folder lives on. It samples only when asked, so it costs nothing idle.
  let machineDiskPressureMonitor: DiskPressureMonitor | null = null;
  handle(IPC.storageGetPressure, async (): Promise<DiskPressureSnapshot> => {
    let projectMonitor: DiskPressureMonitor | null = null;
    try {
      const ctx = getCtx();
      // A project the brain refused as too slow to open is not `statfs`'d on
      // this thread: its drive may not answer. This computer's monitor answers.
      // The project open in this window may have been refused since it
      // opened, so ask (a live connection only, 1.5 s at most, no file reads).
      const refusalPool = localRuntimeConnectionPool ?? projectRecoveryConnectionPool;
      const root = ctx.project?.rootPath ?? "";
      if (root && refusalPool) await refusalPool.assertProjectOpenableIfConnected(root).catch(() => false);
      const refused = Boolean(root && refusalPool?.isKnownRefused(root));
      projectMonitor = refused ? null : ctx.diskPressureMonitor ?? null;
    } catch {
      // No project context yet: this computer's monitor below answers.
    }
    const monitor = projectMonitor
      ?? (machineDiskPressureMonitor ??= createDiskPressureMonitor({ roots: [resolveMachineAdeLayout().adeDir] }));
    return monitor.getSnapshot({ maxAgeMs: 1_000 });
  });

  handle(IPC.storageGetSnapshot, async (
    _event,
    args: { forceRefresh?: boolean; measureLanes?: boolean } | undefined,
  ): Promise<StorageSnapshot> => {
    const service = requireAppContextValue(getCtx(), "storageInsightsService");
    return service.getSnapshot(args ?? {});
  });

  handle(IPC.projectHealthGetReport, async (
    _event,
    args: { forceRefresh?: boolean } | undefined,
  ): Promise<ProjectHealthReport> => {
    const service = requireAppContextValue(getCtx(), "projectHealthService");
    return service.getReport(args ?? {});
  });

  handle(IPC.projectHealthIgnore, async (_event, args: ProjectHealthIgnoreArgs): Promise<ProjectHealthReport> => {
    const service = requireAppContextValue(getCtx(), "projectHealthService");
    return service.ignore(args);
  });

  handle(IPC.projectHealthUnignore, async (_event, args: ProjectHealthUnignoreArgs): Promise<ProjectHealthReport> => {
    const service = requireAppContextValue(getCtx(), "projectHealthService");
    return service.unignore(args);
  });

  handle(IPC.projectHealthFix, async (_event, args: ProjectHealthFixArgs): Promise<ProjectHealthFixResult> => {
    const service = requireAppContextValue(getCtx(), "projectHealthService");
    const result = await service.fix(args);
    captureProjectDataRecovery("project_health_fix", result.ok ? "completed" : "failed");
    return result;
  });

  handle(IPC.storageCompressNow, async (): Promise<StorageCompressionResult> => {
    const service = requireAppContextValue(getCtx(), "storageInsightsService");
    return service.compressNow();
  });

  handle(IPC.storageRunMaintenanceNow, async (): Promise<MaintenanceRunReport> => {
    const service = requireAppContextValue(getCtx(), "storageInsightsService");
    return service.runMaintenanceNow();
  });

  handle(IPC.storageDeletedLaneChatsSummary, async (): Promise<DeletedLaneChatsSummary> => {
    const service = requireAppContextValue(getCtx(), "storageInsightsService");
    return service.deletedLaneChatsSummary();
  });

  handle(IPC.storageLaneBuildOutputRemoved, async (
    _event,
    arg: { laneId?: string },
  ): Promise<StorageItem["buildOutputRemoved"] | null> => {
    const laneId = typeof arg?.laneId === "string" ? arg.laneId.trim() : "";
    if (!laneId) return null;
    const service = requireAppContextValue(getCtx(), "storageInsightsService");
    return await service.laneBuildOutputRemoved(laneId);
  });

  handle(IPC.storageCleanupPreview, async (
    _event,
    targets: StorageCleanupTarget[],
  ): Promise<StorageCleanupPreview> => {
    const service = requireAppContextValue(getCtx(), "storageInsightsService");
    return service.cleanupPreview(targets);
  });

  handle(IPC.storageCleanup, async (
    _event,
    args: { targets: StorageCleanupTarget[]; preview: StorageCleanupPreview },
  ): Promise<StorageCleanupResult> => {
    const service = requireAppContextValue(getCtx(), "storageInsightsService");
    return service.cleanup(args.targets, { preview: args.preview });
  });

  handle(IPC.appGetLatestRelease, async (): Promise<LatestReleaseInfo | null> => {
    if (app.isPackaged) {
      const snapshot = getCtx().autoUpdateService?.getSnapshot();
      const version = snapshot?.latestKnownVersion?.trim() ?? "";
      if (!version) return null;
      return {
        version,
        htmlUrl: buildGithubReleaseUrl(version, releaseRepository),
        publishedAt: null,
        updateAvailable: compareUpdateVersions(version, app.getVersion()) > 0,
      };
    }
    let token: string | null = null;
    try {
      // ADE's release repository is public. Use only an immediately available
      // token here so a slow/keyring-backed `gh auth token` lookup cannot hold
      // the update affordance behind unrelated GitHub authentication.
      token = getCtx().githubService.getTokenOrThrow();
    } catch {
      token = null;
    }
    const release = await fetchAdeLatestRelease({ token });
    if (!release) return null;
    const updateAvailable =
      app.isPackaged && compareUpdateVersions(release.version, app.getVersion()) > 0;
    return {
      version: release.version,
      htmlUrl: release.htmlUrl,
      publishedAt: release.publishedAt,
      updateAvailable,
    };
  });

  handle(IPC.projectOpenRepo, async (
    event,
    args: { rootPath?: string; trustGitOwnership?: boolean } = {},
  ): Promise<ProjectInfo | null> => {
    // The chosen root is only known in the main process (the OS dialog picks
    // it), so a coded open failure must carry it back to the renderer for the
    // recovery screen — otherwise a disk-full/db-repair failure from the Open
    // Repository flow falls back to the generic banner with no Repair action.
    let chosenRoot: string | undefined;
    try {
      const requestedRoot = args.rootPath?.trim();
      if (requestedRoot) {
        chosenRoot = requestedRoot;
        // `trustGitOwnership` is the user's "Trust" answer to the
        // git_untrusted_folder prompt for this same folder. Main honours it
        // only when it asked this renderer about this folder.
        return await switchProjectFromDialog(requestedRoot, {
          trustGitOwnership: args.trustGitOwnership === true,
          webContentsId: event.sender.id,
        });
      }
      const win = BrowserWindow.fromWebContents(event.sender) ?? undefined;
      const options: Electron.OpenDialogOptions = {
        title: "Open repository",
        properties: ["openDirectory"]
      };
      const result = await showRememberedOpenDialog(win, options);
      // The window can close while the dialog is up; its id is gone with it.
      if (result.canceled || result.filePaths.length === 0 || event.sender.isDestroyed()) {
        return null;
      }
      const selected = result.filePaths[0]!;
      chosenRoot = selected;
      return await switchProjectFromDialog(selected, { webContentsId: event.sender.id });
    } catch (error) {
      return surfaceCodedError(error, chosenRoot ? { rootPath: chosenRoot } : undefined);
    }
  });

  handle(
    IPC.projectChooseDirectory,
    async (event, args: { title?: string; defaultPath?: string } = {}): Promise<string | null> => {
      const win = BrowserWindow.fromWebContents(event.sender) ?? undefined;
      const options: Electron.OpenDialogOptions = {
        title: args.title?.trim() || "Choose directory",
        defaultPath: args.defaultPath?.trim() || undefined,
        properties: ["openDirectory"]
      };
      const result = await showRememberedOpenDialog(win, options);
      if (result.canceled || result.filePaths.length === 0) return null;
      return result.filePaths[0] ?? null;
    }
  );

  handle(
    IPC.projectBrowseDirectories,
    async (_event, args: ProjectBrowseInput = {}): Promise<ProjectBrowseResult> =>
      browseProjectDirectories(args)
  );

  const PROJECT_DETAIL_CACHE_TTL_MS = 10_000;
  const projectDetailCache = new Map<string, {
    expiresAtMs: number;
    promise: Promise<ProjectDetail>;
  }>();
  const getCachedProjectDetail = (rootPath: string): Promise<ProjectDetail> => {
    const now = Date.now();
    const cached = projectDetailCache.get(rootPath);
    // Cache hit when either the TTL is still valid (resolved entry) or the
    // entry is still in flight (sentinel = Infinity). Without the in-flight
    // arm, a slow `getProjectDetail` call can blow the start-time TTL while
    // still pending, causing duplicate concurrent fetches for the same root.
    if (cached && (cached.expiresAtMs > now || cached.expiresAtMs === Number.POSITIVE_INFINITY)) {
      return cached.promise;
    }
    const promise = getProjectDetail(rootPath, { globalStatePath });
    projectDetailCache.set(rootPath, {
      // Keep pending requests deduped; the TTL only starts once the promise
      // settles successfully.
      expiresAtMs: Number.POSITIVE_INFINITY,
      promise,
    });
    if (projectDetailCache.size > 64) {
      const oldestKey = projectDetailCache.keys().next().value;
      if (typeof oldestKey === "string") projectDetailCache.delete(oldestKey);
    }
    promise.then(() => {
      const current = projectDetailCache.get(rootPath);
      if (current?.promise === promise) {
        current.expiresAtMs = Date.now() + PROJECT_DETAIL_CACHE_TTL_MS;
      }
    });
    promise.catch(() => {
      if (projectDetailCache.get(rootPath)?.promise === promise) {
        projectDetailCache.delete(rootPath);
      }
    });
    return promise;
  };

  handle(
    IPC.projectGetDetail,
    async (_event, args: { rootPath: string }): Promise<ProjectDetail> => {
      const rootPath = typeof args?.rootPath === "string" ? args.rootPath.trim() : "";
      if (!rootPath) throw new Error("rootPath is required");
      return getCachedProjectDetail(rootPath);
    }
  );

  handle(
    IPC.projectInspectPath,
    async (_event, arg: { path?: unknown; fresh?: unknown } = {}): Promise<ProjectPathInspection> =>
      inspectProjectPathCached(String(arg?.path ?? ""), { fresh: arg?.fresh === true }),
  );

  // Project-root allowlist for icon resolution. Tab/catalog icons are
  // resolved for the *current* project root and any *recently opened*
  // project root — including ones that live outside Downloads/Documents/Temp
  // (the generic `getAllowedDirs` set). Using `resolveAllowedRendererPath`
  // here would silently strip icons for any project in `~/code/*` etc.
  const getAllowedProjectRoots = (): string[] => {
    const state = readGlobalState(globalStatePath);
    return Array.from(new Set([
      getCtx().project.rootPath,
      ...(state.recentProjects ?? [])
        .filter((entry) => !entry.remote)
        .map((entry) => entry.rootPath)
        .filter((root): root is string => typeof root === "string" && root.trim().length > 0),
    ]));
  };

  const resolveAllowedProjectRoot = (rawPath: string): string => {
    const raw = typeof rawPath === "string" ? rawPath.trim() : "";
    if (!raw) throw new Error("Missing root path.");
    const normalized = resolveRendererSuppliedPath(raw, getCtx().project.rootPath);
    // `resolveWithinAllowedProjectRoots` owns the allowlist loop and, crucially,
    // which failure earns which message: only a containment failure is "outside
    // known project roots"; a folder that is simply not there keeps the
    // resolver's own reason.
    return resolveWithinAllowedProjectRoots(getAllowedProjectRoots(), normalized);
  };

  // A repository's icon is shared by every machine of the account (the
  // project record); this machine's own files are the fallback.
  const desktopProjectRecords = createDesktopProjectRecords({
    accountSettings: {
      get: (scope, key) => accountSettingsSyncService.get(scope, key),
      set: (scope, key, value) => accountSettingsSyncService.set(scope, key, value),
    },
    readOriginUrl: readGitOriginUrl,
    isSignedIn: () => resolveCurrentAttentionAccountOwnerId() !== null,
    encoder: { nativeImage },
    logger: { warn: (event, data) => getCtx().logger.warn(event, data) },
  });
  // Display names: the account's for a repository (through the addresses this
  // computer proved), this computer's project list for a folder with none.
  const desktopProjectNames = createDesktopProjectNames({
    accountSettings: {
      get: (scope, key) => accountSettingsSyncService.get(scope, key),
      set: (scope, key, value) => accountSettingsSyncService.set(scope, key, value),
      remove: (scope, key) => accountSettingsSyncService.remove(scope, key),
    },
    readOriginUrl: readGitOriginUrl,
    accountUserId: resolveCurrentAttentionAccountOwnerId,
    repositoryKeys: repositoryKeysOnThisComputer,
    localNames: projectNamesOnThisComputer(),
    logger: { warn: (event, data) => getCtx().logger.warn(event, data) },
  });
  /** The icon from this machine's files, as the project tab shows it. */
  const resolveLocalProjectTabIcon = (root: string, options: { ignoreOverride: boolean }): ProjectIcon => {
    // `undefined` as the override skips this machine's own setting.
    const resolveOptions = options.ignoreOverride ? { iconPathOverride: undefined } : {};
    const sourcePath = resolveProjectIconPath(root, resolveOptions);
    if (!sourcePath) return { dataUrl: null, sourcePath: null, mimeType: null };
    const image = nativeImage.createFromPath(sourcePath);
    if (!image.isEmpty()) {
      return {
        dataUrl: image.resize({ width: 64, height: 64, quality: "best" }).toDataURL(),
        sourcePath,
        mimeType: "image/png",
      };
    }
    return resolveProjectIcon(root, resolveOptions);
  };

  handle(
    IPC.projectResolveIcon,
    async (_event, args: { rootPath: string }): Promise<ProjectIcon> => {
      const rootPath = typeof args?.rootPath === "string" ? args.rootPath.trim() : "";
      if (!rootPath) return { dataUrl: null, sourcePath: null, mimeType: null };
      // Validate the renderer-supplied root against the project-root
      // allowlist (current + recent projects) so a compromised renderer
      // can't probe arbitrary directories for icons, while still serving
      // icons for projects that live outside the generic file allowlist.
      let validatedRoot: string;
      try {
        validatedRoot = resolveAllowedProjectRoot(rootPath);
      } catch {
        return { dataUrl: null, sourcePath: null, mimeType: null };
      }
      return await desktopProjectRecords.resolveIcon(
        validatedRoot,
        (options) => resolveLocalProjectTabIcon(validatedRoot, options),
      );
    },
  );

  handle(
    IPC.projectChooseIcon,
    async (event, args: { rootPath: string }): Promise<ProjectIcon | null> => {
      const rootPath = typeof args?.rootPath === "string" ? args.rootPath.trim() : "";
      if (!rootPath) return null;
      let validatedRoot: string;
      try {
        validatedRoot = resolveAllowedProjectRoot(rootPath);
      } catch {
        return null;
      }

      const win = BrowserWindow.fromWebContents(event.sender) ?? undefined;
      const options: Electron.OpenDialogOptions = {
        title: "Choose project icon",
        defaultPath: validatedRoot,
        properties: ["openFile"],
        filters: [
          { name: "Images", extensions: [...PROJECT_ICON_DIALOG_EXTENSIONS] },
        ],
      };
      const result = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options);
      if (result.canceled || result.filePaths.length === 0) return null;

      const selectedPath = result.filePaths[0];
      if (!selectedPath) return null;
      let icon: ProjectIcon;
      try {
        icon = setProjectIconOverrideFromSelection(validatedRoot, selectedPath);
      } catch (error) {
        // Surface validation/import failures so the renderer can display a
        // meaningful error instead of a silently rejected promise.
        const message = error instanceof Error ? error.message : String(error);
        throw new Error(`Failed to set project icon: ${message}`);
      }
      // The icon is set here either way; the shared copy is best effort.
      await desktopProjectRecords.shareLocalIcon(validatedRoot);
      return icon;
    },
  );

  handle(
    IPC.projectRemoveIcon,
    async (_event, args: { rootPath: string }): Promise<ProjectIcon> => {
      const rootPath = typeof args?.rootPath === "string" ? args.rootPath.trim() : "";
      if (!rootPath) return { dataUrl: null, sourcePath: null, mimeType: null };
      let validatedRoot: string;
      try {
        validatedRoot = resolveAllowedProjectRoot(rootPath);
      } catch {
        return { dataUrl: null, sourcePath: null, mimeType: null };
      }
      return await desktopProjectRecords.removeIcon(
        validatedRoot,
        () => removeProjectIconOverride(validatedRoot),
        (options) => resolveLocalProjectTabIcon(validatedRoot, options),
      );
    },
  );

  /**
   * The folders a window may name, by the spelling it asked with: the
   * project-root allowlist (as for icons), and any folder in this computer's
   * project list, which Home lists beyond the recents the allowlist holds.
   */
  const resolveNamedProjectRoots = (roots: readonly string[]): Map<string, string> => {
    const resolved = new Map<string, string>();
    const unlisted: string[] = [];
    for (const root of roots) {
      try {
        resolved.set(root, resolveAllowedProjectRoot(root));
      } catch {
        if (path.isAbsolute(root)) unlisted.push(root);
      }
    }
    if (unlisted.length) {
      for (const [root, record] of new ProjectRegistry().findAtRootPaths(unlisted)) {
        if (record) resolved.set(root, record.rootPath);
      }
    }
    return resolved;
  };

  handle(
    IPC.projectReadDisplayNames,
    async (_event, args: { scopes?: unknown; roots?: unknown }): Promise<ProjectDisplayNames> => {
      const texts = (value: unknown, max: number): string[] =>
        (Array.isArray(value) ? value : []).filter((entry): entry is string => typeof entry === "string" && entry.length > 0).slice(0, max);
      const allowed = resolveNamedProjectRoots(texts(args?.roots, 200));
      const names = await desktopProjectNames.read({ scopes: texts(args?.scopes, 200), roots: [...allowed.values()] });
      // Answered under the spelling the window asked with.
      const byRoot: Record<string, string> = {};
      for (const [asked, resolved] of allowed) {
        const name = names.byRoot[resolved];
        if (name) byRoot[asked] = name;
      }
      return {
        byScope: names.byScope,
        byRoot,
        ...(names.unreadScopes ? { unreadScopes: names.unreadScopes } : {}),
        ...(names.clearedScopes ? { clearedScopes: names.clearedScopes } : {}),
      };
    },
  );

  handle(
    IPC.projectSetDisplayName,
    async (_event, args: ProjectDisplayNameSetArgs): Promise<ProjectDisplayNameSetResult> => {
      const name = typeof args?.name === "string" ? args.name : "";
      const given = typeof args?.rootPath === "string" ? args.rootPath.trim() : "";
      const rootPath = given ? resolveNamedProjectRoots([given]).get(given) ?? resolveAllowedProjectRoot(given) : null;
      const gitOriginUrl = typeof args?.gitOriginUrl === "string" ? args.gitOriginUrl : null;
      const scope = typeof args?.scope === "string" ? args.scope : null;
      const keepScopes = Array.isArray(args?.keepScopes)
        ? args.keepScopes.filter((entry): entry is string => typeof entry === "string" && entry.startsWith("repo:")).slice(0, 200)
        : [];
      return await desktopProjectNames.set({ name, rootPath, gitOriginUrl, scope, forget: args?.forget === true, keepScopes });
    },
  );

  handle(IPC.projectOpenAdeFolder, async (): Promise<void> => {
    const ctx = getCtx();
    await shell.openPath(ctx.adeDir);
  });

  handle(IPC.projectClearLocalData, async (_event, arg: ClearLocalAdeDataArgs = {}): Promise<ClearLocalAdeDataResult> => {
    const ctx = getCtx();
    if (ctx.adeProjectService) {
      return ctx.adeProjectService.clearLocalData(arg);
    }

    const clearedAt = nowIso();
    const deletedPaths: string[] = [];

    const rmrf = (absPath: string) => {
      const resolved = path.resolve(absPath);
      const allowedRoot = path.resolve(ctx.adeDir) + path.sep;
      if (!resolved.startsWith(allowedRoot)) {
        throw new Error("Refusing to delete outside the project's data folder");
      }
      if (!fs.existsSync(resolved)) return;
      fs.rmSync(resolved, { recursive: true, force: true });
      deletedPaths.push(resolved);
    };

    if (arg.packs) rmrf(path.join(ctx.adeDir, "artifacts"));
    if (arg.logs) rmrf(path.join(ctx.adeDir, "transcripts", "logs"));
    if (arg.transcripts) rmrf(path.join(ctx.adeDir, "transcripts"));

    return { deletedPaths, clearedAt };
  });

  const RECENT_PROJECT_SUMMARY_CACHE_TTL_MS = 5_000;
  let recentProjectSummaryCache: {
    signature: string;
    rows: RecentProjectSummary[];
    expiresAtMs: number;
  } | null = null;
  const recentProjectSignature = (
    entries: RecentProject[],
  ): string => JSON.stringify(entries.map((entry) => [
    entry.rootPath,
    entry.displayName,
    entry.lastOpenedAt,
    entry.remote ? recentProjectKey(entry) : null,
    entry.pinned ? 1 : 0,
  ]));
  /** Marks a repository's main folder and its CTO's folder, so a caller with two folders of one repository picks as the brain does. */
  const withFolderMarks = (rows: RecentProjectSummary[]): RecentProjectSummary[] => {
    const registry = new ProjectRegistry();
    const refusalPool = localRuntimeConnectionPool ?? projectRecoveryConnectionPool;
    // A refused project's folder is not read on this thread, as in the list below.
    registry.setFolderReadSkip((_projectId, rootPath) => refusalPool?.isKnownRefused(rootPath) === true);
    const records = registry.findAtRootPaths(rows.filter((row) => row.kind !== "remote").map((row) => row.rootPath));
    const marked = new Map(withMainFolders(
      [...records].flatMap(([rootPath, record]) => (record ? [{ rootPath, projectId: record.projectId, holdsCto: record.holdsCto }] : [])),
      resolveCurrentAttentionAccountOwnerId(),
    ).map((record) => [record.rootPath, record] as const));
    return rows.map((row) => {
      const marks = row.kind === "remote" ? undefined : marked.get(row.rootPath);
      if (!marks?.isMain && !marks?.holdsCto) return row;
      return { ...row, ...(marks.isMain ? { isMain: true } : {}), ...(marks.holdsCto ? { holdsCto: true } : {}) };
    });
  };
  const listRecentProjectSummaries = (options?: { force?: boolean }): RecentProjectSummary[] => {
    const state = readGlobalState(globalStatePath);
    const entries = state.recentProjects ?? [];
    const signature = recentProjectSignature(entries);
    const now = Date.now();
    if (
      !options?.force
      && recentProjectSummaryCache
      && recentProjectSummaryCache.signature === signature
      && recentProjectSummaryCache.expiresAtMs > now
    ) {
      return recentProjectSummaryCache.rows;
    }
    // A project the brain refused as too slow to open is listed without
    // reading its folder here, on this process's main thread: it is there (it
    // froze while opening), and its origin and worktree parent wait for it to open.
    const refusalPool = localRuntimeConnectionPool ?? projectRecoveryConnectionPool;
    const listed = entries.map((entry) => (!entry.remote && refusalPool?.isKnownRefused(entry.rootPath)
      ? {
        rootPath: entry.rootPath,
        displayName: entry.displayName,
        lastOpenedAt: entry.lastOpenedAt,
        exists: true,
        kind: "local" as const,
        ...(entry.pinned ? { pinned: true } : {}),
      }
      : toShallowRecentProjectSummary(entry)));
    const rows = withFolderMarks(listed);
    recentProjectSummaryCache = {
      signature,
      rows,
      expiresAtMs: now + RECENT_PROJECT_SUMMARY_CACHE_TTL_MS,
    };
    return rows;
  };
  const listLocalRecentProjectSummaries = (): RecentProjectSummary[] =>
    listRecentProjectSummaries().filter((entry) => entry.kind !== "remote");
  const clearRecentProjectSummaryCache = (): void => {
    recentProjectSummaryCache = null;
  };

  handle(IPC.projectListRecent, async (): Promise<RecentProjectSummary[]> =>
    listRecentProjectSummaries()
  );

  // This computer's folders as its brain registers them: the catalog other
  // machines read through `projects.list`. The desktop's own recents stop at
  // 24 (`RECENT_PROJECT_CAP`); Home lists every folder. Machine-local by
  // design (no pin): another computer's folders come from its connection's
  // catalog. Only while the brain is connected: Home never starts or repairs
  // it for this. `null` means the catalog could not be read (no brain, or the
  // read failed), never "no folders": Home keeps the catalog it last read.
  handle(IPC.projectListThisComputer, async (): Promise<RecentProjectSummary[] | null> => {
    const pool = localRuntimeConnectionPool;
    if (!pool || pool.getStatus().connectionState !== "connected") return null;
    // Bounded well under the 30 s IPC timer, so a busy brain answers `null`
    // (Home keeps its last catalog) instead of an IPC timeout.
    const records = await pool.projects({ timeoutMs: 10_000 }).catch((error: unknown) => {
      // Home keeps its last catalog; it reads again on its next open.
      getCtx().logger.warn("project.list_this_computer_failed", {
        error: error instanceof Error ? error.message : String(error),
      });
      return null;
    });
    if (!records) return null;
    return records
      .filter((record) => record.catalogVisibility !== "system" && record.exists !== false)
      .map((record): RecentProjectSummary => ({
        rootPath: record.rootPath,
        displayName: record.displayName,
        lastOpenedAt: record.lastOpenedAt > 0 ? new Date(record.lastOpenedAt).toISOString() : "",
        exists: true,
        kind: "local",
        gitOriginUrl: record.gitOriginUrl ?? null,
        ...(record.isMain ? { isMain: true } : {}),
        ...(record.holdsCto ? { holdsCto: true } : {}),
      }));
  });

  // The account's project list as a machine last read it: this computer's
  // brain, or a connected machine (`targetId`) for a client with no brain of
  // its own. A read of a JSON file on that machine; no server call.
  handle(IPC.projectAccountList, async (_event, arg?: { targetId?: unknown }): Promise<AccountProjectListResult> => {
    const targetId = typeof arg?.targetId === "string" ? arg.targetId.trim() : "";
    if (targetId) {
      return coerceAccountProjectListResult(
        await runtimeBridge.callMachineMethod<unknown>(targetId, "projects.accountList", {}, { timeoutMs: PROJECT_ACCOUNT_LIST_TIMEOUT_MS }),
      );
    }
    if (!localRuntimeConnectionPool) return { state: "not_loaded", projects: [] };
    return coerceAccountProjectListResult(
      await localRuntimeConnectionPool.callSync<unknown>("projects.accountList", {}, { timeoutMs: PROJECT_ACCOUNT_LIST_TIMEOUT_MS }),
    );
  });

  // First-run setup on this computer. All four run here and only here: setup
  // is the first open of ADE on a machine, and it reads that machine's own
  // coding-agent history. The web client and other machines never call them.
  const localRecentRoots = (): string[] => (readGlobalState(globalStatePath).recentProjects ?? [])
    .filter((entry) => !entry.remote)
    .map((entry) => entry.rootPath);
  handle(IPC.appDiscoverOnboardingProjects, async (): Promise<OnboardingProjectDiscovery> =>
    discoverOnboardingProjects({ knownRoots: localRecentRoots(), logger: getCtx().logger }));

  // A folder the user picked in setup, as the project it belongs to (a
  // subfolder resolves to its checkout, a lane or worktree to its project), or
  // null when it is not in a git checkout. Reads a few files; no git.
  handle(
    IPC.appResolveOnboardingFolder,
    async (_event, arg: { folder?: unknown } = {}): Promise<OnboardingProjectCandidate | null> => {
      const folder = typeof arg?.folder === "string" ? arg.folder.trim() : "";
      if (!folder) return null;
      return resolveOnboardingFolder({ folder, knownRoots: localRecentRoots() });
    },
  );

  // One project's importable chats on this computer, for setup's per-chat
  // picker. Read when the picker opens, before any project is open.
  handle(
    IPC.appListOnboardingProjectChats,
    async (_event, arg: { rootPath?: unknown } = {}): Promise<OnboardingProjectChat[]> => {
      const rootPath = typeof arg?.rootPath === "string" ? arg.rootPath.trim() : "";
      if (!rootPath) return [];
      return listOnboardingProjectChats({ rootPath, logger: getCtx().logger });
    },
  );

  handle(
    IPC.appAddOnboardingProjects,
    async (_event, arg: { rootPaths?: unknown } = {}): Promise<RecentProjectSummary[]> => {
      const roots = (Array.isArray(arg?.rootPaths) ? arg.rootPaths : [])
        .filter((value): value is string => typeof value === "string" && value.trim().length > 0)
        .map((value) => path.resolve(value.trim()))
        .slice(0, 40);
      const before = readGlobalState(globalStatePath);
      // In the order shown, never evicting a listed project: when the picks
      // fit within the recents cap they go ahead of the projects already
      // listed; when they would overflow it they go after them, so a later
      // open's trim drops the newest additions first and never the user's
      // earlier projects (local or remote). Only git checkouts: this adds
      // project tabs, never arbitrary folders. The reopen-on-launch project
      // stays as it was.
      const next = addRecentProjectsWithoutEviction(
        before,
        roots
          .filter((rootPath) => fs.existsSync(path.join(rootPath, ".git")))
          .map((rootPath) => ({ rootPath, displayName: path.basename(rootPath) })),
      );
      if (next !== before) {
        writeGlobalState(globalStatePath, next);
        clearRecentProjectSummaryCache();
      }
      return listRecentProjectSummaries({ force: true });
    },
  );

  handle(
    IPC.projectFindForRepo,
    async (_event, arg: { repoOwner?: string; repoName?: string } = {}): Promise<{ rootPath: string; displayName: string } | null> => {
      const repoOwner = typeof arg?.repoOwner === "string" ? arg.repoOwner.trim() : "";
      const repoName = typeof arg?.repoName === "string" ? arg.repoName.trim() : "";
      if (!repoOwner || !repoName) return null;
      // One tested implementation: parses each recent project's git origin
      // from .git/config (no git subprocess), cached by config mtime. An SSH
      // origin on a host that is not GitHub or a known forge runs `ssh -G`,
      // once for each host; the cache answers after that.
      const local = await findRecentProjectForRepo(listLocalRecentProjectSummaries(), { repoOwner, repoName });
      if (local) return local;
      // A project is the repository: with no copy here, a copy on another
      // machine of the account opens there. Connected machines' project lists
      // first (their brains read the origin), then the recents this app kept.
      const copies: RepoProjectCopyOnMachine[] = [];
      for (const connection of runtimeBridge.snapshot().connections) {
        if (connection.state !== "connected") continue;
        for (const project of connection.projects ?? []) {
          copies.push({
            targetId: connection.target.id,
            machineName: connection.target.name,
            projectId: project.projectId,
            rootPath: project.rootPath,
            displayName: project.displayName || path.basename(project.rootPath),
            gitOriginUrl: project.gitOriginUrl,
            ...(project.isMain ? { isMain: true } : {}),
          });
        }
      }
      for (const recent of listRecentProjectSummaries()) {
        if (recent.kind !== "remote" || !recent.remote) continue;
        copies.push({
          targetId: recent.remote.targetId,
          machineName: recent.remote.runtimeName,
          projectId: recent.remote.projectId,
          rootPath: recent.rootPath,
          displayName: recent.displayName,
          gitOriginUrl: recent.remote.gitOriginUrl ?? recent.gitOriginUrl,
        });
      }
      return await findProjectCopyOnMachineForRepo(copies, { repoOwner, repoName });
    },
  );

  /** This machine's project list (cached on the file's identity), read only to authorize a local runtime root. */
  let localProjectRegistryForAuthorization: ProjectRegistry | null = null;
  const runtimeBridge = registerRuntimeBridge({
    productAnalyticsService,
    appVersion: app.getVersion(),
    authorizeLocalRuntimeRoot: (session, requestedRootPath) => {
      const binding = session?.binding;
      // A tab bound to another machine may hold no origin (restored from older
      // saved state). That machine's project list, already in the connection
      // snapshot, still names it: no network call, so this stays synchronous.
      const peerProject = () => {
        if (binding?.kind !== "remote") return null;
        try {
          const connection = runtimeBridge.snapshot().connections.find((entry) => entry.target.id === binding.targetId);
          return connection?.projects?.find((project) => project.projectId === binding.projectId) ?? null;
        } catch {
          // The bridge is still being built (a check during its own setup): no snapshot yet.
          return null;
        }
      };
      const peerOrigin = (): string | null => {
        const origin = peerProject()?.gitOriginUrl;
        return typeof origin === "string" && origin.trim() ? origin.trim() : null;
      };
      const activeOrigin = binding?.gitOriginUrl
        ?? (binding?.kind === "local" ? readGitOriginUrl(binding.rootPath) : peerOrigin())
        ?? (session?.project?.rootPath
          ? readGitOriginUrl(session.project.rootPath)
          : null);
      // A renamed repository's two origins join through the registry's links
      // (GitHub repository id, account project): this tab's folder's own, or
      // the ones its machine reported for a tab on another machine.
      const peer = binding?.kind === "remote" ? peerProject() : null;
      return authorizeRecentProjectRuntimeRoot({
        requestedRootPath,
        activeGitOriginUrl: activeOrigin,
        activeOriginIsPeer: binding?.kind === "remote",
        activeRootPath: binding?.kind === "local" ? binding.rootPath : session?.project?.rootPath ?? null,
        activePeerLinks: peer ? { githubRepoId: peer.githubRepoId ?? null, accountProjectId: peer.accountProjectId ?? null } : null,
        localRecentProjects: listLocalRecentProjectSummaries(),
        // A chat on another machine keeps its work copy in this machine's
        // checkout of the repository, which this window may never have opened
        // (not a recent project). Still the same repository as the binding.
        findRegisteredProject: (rootPath) => {
          const record = (localProjectRegistryForAuthorization ??= new ProjectRegistry()).findAtRootPath(rootPath);
          return record
            ? {
              rootPath: record.rootPath,
              gitOriginUrl: record.gitOriginUrl,
              ...(record.githubRepoId ? { githubRepoId: record.githubRepoId } : {}),
              ...(record.accountProjectId ? { accountProjectId: record.accountProjectId } : {}),
              ...(record.accountProjectUserId ? { accountProjectUserId: record.accountProjectUserId } : {}),
            }
            : null;
        },
        logger: getCtx().logger,
      });
    },
    bindRemoteProject,
    getGitHubTokenForRemoteClone: async () => {
      try {
        return await getCtx().githubService.getGitTransportTokenOrThrowAsync();
      } catch {
        return null;
      }
    },
    getWindowSession,
    globalStatePath,
    localRuntimeConnectionPool,
  });

  handle(
    IPC.projectCreateLocal,
    async (_event, arg: CreateProjectInput): Promise<CreateProjectResult> => {
      const name = typeof arg?.name === "string" ? arg.name.trim() : "";
      const parentDir = typeof arg?.parentDir === "string" ? arg.parentDir.trim() : "";
      if (!name) throw new Error("Project name is required.");
      if (!parentDir) throw new Error("Parent directory is required.");
      const ctx = getCtx();
      try {
        return await ctx.projectScaffoldService.createLocalProject({ name, parentDir });
      } catch (error) {
        return surfaceCodedError(error);
      }
    },
  );

  // How often a clone (onboarding's first step for many people) works, and
  // why it fails, in a closed set. Nothing about the repository or the folder.
  // The 1 h dedupe bounds a retry loop to 24 events per key per day.
  const captureProjectClone = (outcome: "completed" | "failed", failureKind?: ProjectCloneFailureKind) => {
    try {
      productAnalyticsService?.capture({
        event: "ade_feature_used",
        surface: "desktop",
        properties: {
          feature: "projects",
          action: "project_clone",
          outcome,
          ...(failureKind ? { failure_kind: failureKind } : {}),
        },
        projectId: null,
        dedupeKey: `project_clone:${outcome}:${failureKind ?? ""}`,
        minimumIntervalMs: 60 * 60 * 1_000,
      });
    } catch {
      // Counting a clone must never change its result.
    }
  };

  handle(
    IPC.projectClone,
    async (_event, arg: CloneProjectInput): Promise<CloneProjectResult> => {
      const url = typeof arg?.url === "string" ? arg.url.trim() : "";
      const name = typeof arg?.name === "string" ? arg.name.trim() : undefined;
      if (!url) throw new Error("Repository URL is required.");
      const ctx = getCtx();
      // No folder: the default one, as a clone on another machine does.
      const parentDir = (typeof arg?.parentDir === "string" ? arg.parentDir.trim() : "")
        || ctx.projectScaffoldService.getDefaultParentDir(listLocalRecentProjectSummaries());
      let result: CloneProjectResult;
      try {
        // A folder that already holds a complete checkout of this repository is
        // the answer, as for a clone on another machine; any other folder there
        // is still refused.
        result = await ctx.projectScaffoldService.cloneRepository({
          url,
          parentDir,
          ...(name ? { name } : {}),
        }, { reuseExistingCheckout: true });
      } catch (error) {
        captureProjectClone("failed", projectCloneFailureKind(error));
        return surfaceCodedError(error);
      }
      captureProjectClone("completed");
      // A new copy is one of this computer's projects at once, as a clone on
      // another machine joins that machine's list: the tab bar and the Add
      // project form see it without a separate open. The reopen-on-launch
      // project stays as it was.
      try {
        const before = readGlobalState(globalStatePath);
        const next = addRecentProjectsWithoutEviction(before, [
          { rootPath: result.rootPath, displayName: path.basename(result.rootPath) },
        ]);
        if (next !== before) {
          writeGlobalState(globalStatePath, next);
          clearRecentProjectSummaryCache();
        }
      } catch {
        // The clone is done; a recents write that fails leaves it to the next open.
      }
      return result;
    },
  );

  handle(IPC.projectGetDefaultParentDir, async (): Promise<string> => {
    const ctx = getCtx();
    return ctx.projectScaffoldService.getDefaultParentDir(listLocalRecentProjectSummaries());
  });

  handle(IPC.projectCloseCurrent, async (): Promise<void> => {
    await closeCurrentProject();
  });

  /**
   * Drops the recents that point at projects on machines this computer just
   * forgot (a sign-out or a switch to another account): their machine is gone
   * from this computer, so the row would only show the old person's machine
   * and project names. Local recents are this computer's own and stay.
   * `"all"`: a real sign-out forgets every machine, whichever process emptied
   * the shared machine files first, so every remote recent goes.
   */
  const forgetRemoteRecentProjectsOn = (removedTargetIds: readonly string[] | "all"): void => {
    if (removedTargetIds !== "all" && removedTargetIds.length === 0) return;
    const removed = removedTargetIds === "all" ? null : new Set(removedTargetIds);
    const isRemoved = (targetId: string) => removed === null || removed.has(targetId);
    try {
      const state = readGlobalStateForUpdate(globalStatePath);
      const entries = state.recentProjects ?? [];
      const kept = entries.filter((entry) => !entry.remote || !isRemoved(entry.remote.targetId));
      const binding = state.lastRemoteProjectBinding;
      const dropBinding = Boolean(binding && isRemoved(binding.targetId));
      // The saved tab strip a launch restores names those machines too.
      const savedTabs = state.lastRepositoryTabs;
      const tabsKept = Array.isArray(savedTabs?.tabs)
        ? savedTabs.tabs.filter((tab) => tab?.copy?.kind !== "remote" || !isRemoved(tab.copy.binding?.targetId ?? ""))
        : null;
      const dropTabs = Boolean(savedTabs && tabsKept && tabsKept.length !== savedTabs.tabs.length);
      // "all" also notes the time, so the launch check below does not repeat it.
      const forgottenAt = removed === null
        ? Math.max(Date.now(), readMachinesForgottenAt() ?? 0)
        : null;
      if (kept.length === entries.length && !dropBinding && !dropTabs && forgottenAt === null) return;
      const next = { ...state, recentProjects: kept };
      if (dropTabs && savedTabs && tabsKept) {
        const activeKept = tabsKept.some((tab) => tab.id === savedTabs.activeId);
        next.lastRepositoryTabs = { ...savedTabs, tabs: tabsKept, activeId: activeKept ? savedTabs.activeId : null };
      }
      if (forgottenAt !== null) next.remoteRecentsForgottenAt = forgottenAt;
      if (dropBinding) delete next.lastRemoteProjectBinding;
      writeGlobalState(globalStatePath, next);
      clearRecentProjectSummaryCache();
    } catch (error) {
      getCtx().logger.warn("account.remote_recents_forget_failed", {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  };

  /**
   * Forgets a recent project: this computer's entry for it. A local project
   * also closes here and leaves the background service's list; its folder is
   * never touched.
   */
  const forgetRecentProject = async (targetKey: string): Promise<void> => {
    const state = readGlobalState(globalStatePath);
    const entries = state.recentProjects ?? [];
    const removed = entries.find((entry) => recentProjectKey(entry) === targetKey);
    const filtered = entries.filter((entry) => recentProjectKey(entry) !== targetKey);
    const next = { ...state, recentProjects: filtered };
    if (removed && !removed.remote && next.lastProjectRoot === removed.rootPath) {
      delete next.lastProjectRoot;
    }
    writeGlobalState(globalStatePath, next);
    clearRecentProjectSummaryCache();
    let catalogLeaveError: unknown = null;
    // A folder Home lists from this computer's catalog alone (no desktop
    // recent, see `projectListThisComputer`) leaves that catalog the same way.
    // That is the whole forget, so a failed call throws: Home says why the row
    // stays. With no background service there is no catalog row to leave.
    // The folder can still be open here (its recent fell off the 24-entry
    // list while it stayed open), so it closes as a recent one does.
    if (!removed && path.isAbsolute(targetKey)) {
      const catalogPool = localRuntimeConnectionPool ?? projectRecoveryConnectionPool;
      await catalogPool?.setProjectCatalogVisibility(targetKey, "system", "desktop");
      try {
        await closeProjectByPath(targetKey);
      } catch {
        // Best effort, as for a recent local project below.
      }
    }
    if (removed && !removed.remote) {
      // Removing a project is the person's way to start over with it: adding
      // it back no longer expects the old database. A project whose whole
      // .ade folder is gone still opens on the recovery screen, where Start
      // fresh is one click.
      try {
        forgetLocalProjectDatabaseIdentity(removed.rootPath);
      } catch {
        // Best effort; the recovery screen still offers Start fresh.
      }
      const catalogPool = localRuntimeConnectionPool ?? projectRecoveryConnectionPool;
      if (catalogPool) {
        try {
          await catalogPool.setProjectCatalogVisibility(
            removed.rootPath,
            "system",
            "desktop",
          );
        } catch (error) {
          // Home lists this catalog, so the folder would come back with no
          // word. The rest of the forget runs; then the error says why the
          // row stays, and a retry takes the catalog-only path above.
          catalogLeaveError = error;
        }
      }
    }
    // Only local projects have foreground services / open windows to tear down.
    if (removed && !removed.remote) {
      try {
        await closeProjectByPath(removed.rootPath);
      } catch {
        // Best effort; forgetting a project should still update recents even if teardown fails.
      }
    }
    if (catalogLeaveError) throw catalogLeaveError;
  };

  handle(IPC.projectForgetRecent, async (_event, arg: { rootPath?: string; key?: string }): Promise<RecentProjectSummary[]> => {
    // `key` is the stable recent identity (rootPath for local, remote:… for
    // remote). Older callers pass only `rootPath`; for local entries the key
    // and the rootPath are identical, so this stays backward compatible.
    const targetKey = (typeof arg?.key === "string" && arg.key.trim())
      || (typeof arg?.rootPath === "string" && arg.rootPath.trim())
      || "";
    if (!targetKey) {
      return listRecentProjectSummaries();
    }
    await forgetRecentProject(targetKey);
    return listRecentProjectSummaries({ force: true });
  });

  const projectRemoval = createDesktopProjectRemoval({
    pool: () => localRuntimeConnectionPool ?? projectRecoveryConnectionPool ?? null,
    recentLocalRoots: () => (readGlobalState(globalStatePath).recentProjects ?? [])
      .filter((entry) => !entry.remote)
      .map((entry) => entry.rootPath),
    forgetRecentProject,
    closeProjectByPath,
    trashItem: (folderPath) => shell.trashItem(folderPath),
    folderExists: (folderPath) => fs.existsSync(folderPath),
    protectedPaths: () => ({
      homeDir: app.getPath("home"),
      adeHome: process.env.ADE_HOME?.trim() || resolveDefaultAdeHome(null, app.getPath("home")),
      runtimePaths: [process.cwd(), process.execPath, app.getAppPath(), app.getPath("userData")],
    }),
    logger: { warn: (event, fields) => getCtx().logger.warn(event, fields) },
  });

  handle(IPC.projectInspectRemoval, async (_event, arg: { rootPath?: string }): Promise<ProjectRemovalReport> => {
    const rootPath = typeof arg?.rootPath === "string" ? arg.rootPath.trim() : "";
    if (!rootPath) throw new Error("Project path is required.");
    return await projectRemoval.inspect(rootPath);
  });

  // One copy's size on this computer (Settings › Projects), measured with the
  // project closed. Only a folder this computer knows as a project. The brain
  // measures a project it registered (`projects.copySize`), off this process;
  // a recent it does not list, or no brain, is measured here.
  handle(IPC.projectGetCopySize, async (_event, arg: { rootPath?: string }): Promise<StorageCopySize> => {
    const given = typeof arg?.rootPath === "string" && arg.rootPath.trim() ? path.resolve(arg.rootPath.trim()) : "";
    if (!given) throw new Error("Project path is required.");
    const registry = (localProjectRegistryForAuthorization ??= new ProjectRegistry());
    const registered = registry.findAtRootPath(given);
    const known = registered?.rootPath
      ?? listLocalRecentProjectSummaries().find((project) => pathsEqual(path.resolve(project.rootPath), given))?.rootPath
      ?? null;
    if (!known) {
      getCtx().logger.warn("project.copy_size_refused", { reason: "unknown_project" });
      throw new AdeExpectedError(`${BRAND.NAME} doesn't know that project on this computer.`, "user");
    }
    const pool = localRuntimeConnectionPool;
    if (pool && registered) {
      try {
        return await pool.callSync<StorageCopySize>("projects.copySize", { projectId: registered.projectId }, { timeoutMs: 30_000 });
      } catch (error) {
        getCtx().logger.warn("project.copy_size_brain_failed", { error: error instanceof Error ? error.message : String(error) });
      }
    }
    return await measureProjectCopySize(known);
  });

  handle(
    IPC.projectRemoveCopy,
    async (_event, arg: { rootPath?: string; request?: Partial<ProjectRemovalRequest> }): Promise<ProjectRemovalOutcome> => {
      const rootPath = typeof arg?.rootPath === "string" ? arg.rootPath.trim() : "";
      if (!rootPath) throw new Error("Project path is required.");
      return await projectRemoval.remove(rootPath, {
        deleteFolder: arg?.request?.deleteFolder === true,
        stateToken: typeof arg?.request?.stateToken === "string" ? arg.request.stateToken : null,
        acceptWork: arg?.request?.acceptWork === true,
      });
    },
  );

  handle(IPC.projectSetRecentPinned, async (_event, arg: { key?: string; pinned?: boolean }): Promise<RecentProjectSummary[]> => {
    const key = typeof arg?.key === "string" ? arg.key.trim() : "";
    if (!key) {
      return listRecentProjectSummaries();
    }
    const state = readGlobalState(globalStatePath);
    const next = setRecentProjectPinned(state, key, Boolean(arg?.pinned));
    writeGlobalState(globalStatePath, next);
    clearRecentProjectSummaryCache();
    return listRecentProjectSummaries({ force: true });
  });

  handle(IPC.projectReorderRecent, async (_event, arg: { orderedPaths: string[] }): Promise<RecentProjectSummary[]> => {
    const orderedPaths = Array.isArray(arg?.orderedPaths) ? arg.orderedPaths.filter((p): p is string => typeof p === "string" && p.length > 0) : [];
    if (orderedPaths.length === 0) {
      return listRecentProjectSummaries();
    }
    const state = readGlobalState(globalStatePath);
    const next = reorderRecentProjects(state, orderedPaths);
    writeGlobalState(globalStatePath, next);
    clearRecentProjectSummaryCache();
    return listRecentProjectSummaries({ force: true });
  });

  // Try again for a project this computer's brain refused as too slow to open
  // (`project_folder_too_slow`). Local projects only, by design: the refusal
  // lives in the brain the failed open went to, which for a project on this
  // computer is this computer's. A project on another machine has no Try
  // again here and is retried on that machine (`ade projects retry --machine`).
  handle(IPC.projectRetryOpen, async (_event, arg: { rootPath?: string }): Promise<boolean> => {
    const requested = typeof arg?.rootPath === "string" ? arg.rootPath.trim() : "";
    const pool = localRuntimeConnectionPool ?? projectRecoveryConnectionPool;
    // A root the brain just refused is known without reading anything; any
    // other must be a project main knows (`resolveRequestedProjectRoot`).
    const rootPath = !requested
      ? null
      : pool?.isKnownRefused(requested) ? path.resolve(requested) : resolveRequestedProjectRoot(requested);
    if (!rootPath || !pool) return false;
    try {
      await pool.retryProjectOpen(rootPath);
      return true;
    } catch (error) {
      // The banner stays up; the person can try again or wait out the refusal.
      try {
        getCtx().logger.warn("project.retry_open_failed", { code: parseCodedErrorMessage(error).code ?? null });
      } catch {
        // No project context to log through.
      }
      return false;
    }
  });

  handle(IPC.projectSwitchToPath, async (event, arg: { rootPath: string }): Promise<ProjectInfo> => {
    try {
      const rootPath = typeof arg?.rootPath === "string" ? arg.rootPath.trim() : "";
      if (!rootPath) return getCtx().project;
      const ctx = getCtx();
      if (ctx.hasUserSelectedProject && rootPath === ctx.project.rootPath) return ctx.project;
      return await switchProjectFromDialog(rootPath, { webContentsId: event.sender.id });
    } catch (error) {
      return surfaceCodedError(error);
    }
  });

  /**
   * The open project's root, or null when there is no project context at all.
   * The surfaces that most need to file an issue are projectless — a renderer
   * crash on startup, Connections on a fresh install — and `getCtx()` throws
   * there, which turned "report this" into no report at all.
   */
  const openProjectRootOrNull = (): string | null => {
    try {
      return getCtx().project.rootPath ?? null;
    } catch {
      return null;
    }
  };

  /**
   * The renderer names a project root; main decides whether that is a project
   * it knows. See `knownProjectRoots.ts` for why trimming is not enough, and
   * why a root that only ever FAILED to open still counts as known.
   */
  const resolveRequestedProjectRoot = (requested: string): string | null => {
    let recentProjectRoots: string[] = [];
    try {
      recentProjectRoots = (readGlobalState(globalStatePath).recentProjects ?? [])
        // Remote entries have no local root to diagnose or repair.
        .filter((entry) => !entry.remote)
        .map((entry) => entry.rootPath);
    } catch {
      // A missing or corrupt global state leaves only the open project, which
      // is the safe subset — never a reason to widen what is accepted.
    }
    return resolveKnownProjectRoot(requested, {
      openProjectRoot: openProjectRootOrNull(),
      recentProjectRoots,
      attemptedProjectRoots: attemptedProjectRoots?.list(),
    });
  };

  // Every recovery call names a project this window has open or ADE has opened
  // before, and needs the recovery service.
  const recoveryTarget = (arg: { projectRoot?: unknown } | undefined): { projectRoot: string; service: ProjectRecoveryService } => {
    const requested = typeof arg?.projectRoot === "string" ? arg.projectRoot.trim() : "";
    if (!requested) throw new Error("Project root path is required.");
    const projectRoot = resolveRequestedProjectRoot(requested);
    if (!projectRoot) throw new Error(`That folder is not a project ${BRAND.NAME} has open or has opened before.`);
    if (!projectRecoveryService) throw new Error("Project recovery is unavailable in this runtime mode.");
    return { projectRoot, service: projectRecoveryService };
  };

  handle(IPC.recoveryDiagnose, async (_event, arg: { projectRoot: string }): Promise<ProjectRecoveryDiagnosis> => {
    const { projectRoot, service } = recoveryTarget(arg);
    return await service.diagnose(projectRoot);
  });

  // The complete ordered step array comes back with the final report; each
  // step is ALSO pushed to the calling window as it finishes. A repair can
  // legitimately wait a minute or more for the background service to answer,
  // and a spinner with no steps for that long reads as a hang.
  handle(IPC.recoveryRepair, async (event, arg: { projectRoot: string }): Promise<ProjectRepairReport> => {
    const { projectRoot, service } = recoveryTarget(arg);
    return await service.repair(projectRoot, {
      onStep: (step) => {
        if (event.sender.isDestroyed()) return;
        event.sender.send(IPC.recoveryRepairStep, { projectRoot, step });
      },
    });
  });

  // One coarse fact per choice and outcome: how often project data goes
  // missing and which way people recover. Nothing about the project. The 1 h
  // dedupe bounds a retry loop to 24 events per key per day.
  const captureProjectDataRecovery = (
    action: "project_data_restore" | "project_data_start_fresh" | "project_move" | "project_health_fix",
    outcome: "completed" | "failed",
  ) => {
    try {
      productAnalyticsService?.capture({
        event: "ade_feature_used",
        surface: "desktop",
        properties: { feature: "storage_doctor", action, outcome },
        projectId: null,
        dedupeKey: `${action}:${outcome}`,
        minimumIntervalMs: 60 * 60 * 1_000,
      });
    } catch {
      // Counting a choice must never change its result.
    }
  };

  handle(IPC.recoveryRestoreProjectData, async (_event, arg: { projectRoot: string }): Promise<ProjectDataRestoreResult> => {
    const { projectRoot, service } = recoveryTarget(arg);
    let result: ProjectDataRestoreResult;
    try {
      result = await service.restoreProjectData(projectRoot);
    } catch (error) {
      captureProjectDataRecovery("project_data_restore", "failed");
      throw error;
    }
    captureProjectDataRecovery("project_data_restore", result.restored ? "completed" : "failed");
    return result;
  });

  handle(IPC.recoveryStartFresh, async (_event, arg: { projectRoot: string }): Promise<void> => {
    const { projectRoot, service } = recoveryTarget(arg);
    try {
      await service.startFresh(projectRoot);
    } catch (error) {
      captureProjectDataRecovery("project_data_start_fresh", "failed");
      throw error;
    }
    captureProjectDataRecovery("project_data_start_fresh", "completed");
  });

  // Moving a project. Every call names a project this machine has open or
  // recently opened; a renderer cannot point the move at an arbitrary folder.
  const projectMoveRoot = (requested: unknown): { root: string; controller: ProjectMoveController } => {
    const controller = projectMoveController;
    if (!controller) throw new Error("Moving projects isn't available here.");
    if (typeof requested !== "string" || !requested.trim()) throw new Error("A project is required.");
    const root = resolveRequestedProjectRoot(requested.trim());
    if (!root) throw new Error("That project isn't open on this computer.");
    return { root, controller };
  };
  const requireDestination = (value: unknown): string => {
    if (typeof value !== "string" || !path.isAbsolute(value.trim())) throw new Error("Pick a folder for the project.");
    return path.resolve(value.trim());
  };
  handle(IPC.projectMoveListVolumes, async () => projectMoveController?.listVolumes() ?? []);
  handle(IPC.projectMovePreflight, async (_event, arg: { projectRoot?: unknown; destinationRoot?: unknown }) => {
    const { root, controller } = projectMoveRoot(arg?.projectRoot);
    return controller.preflight({ projectRoot: root, destinationRoot: requireDestination(arg?.destinationRoot) });
  });
  handle(IPC.projectMoveStart, async (event, arg: { projectRoot?: unknown; destinationRoot?: unknown; moveAgentHistory?: unknown; copyDependencies?: unknown }) => {
    const { root, controller } = projectMoveRoot(arg?.projectRoot);
    const windowId = BrowserWindow.fromWebContents(event.sender)?.id ?? null;
    const result = await controller.start(
      {
        projectRoot: root,
        destinationRoot: requireDestination(arg?.destinationRoot),
        moveAgentHistory: arg?.moveAgentHistory === true,
        copyDependencies: arg?.copyDependencies === true,
      },
      windowId,
    );
    // A move refused before it began (another move running, a check that now
    // blocks) has no record and is not counted.
    if (result.record) captureProjectDataRecovery("project_move", result.ok ? "completed" : "failed");
    return result;
  });
  handle(IPC.projectMoveStatus, async (_event, arg: { projectRoot?: unknown }) => {
    if (!projectMoveController) return null;
    // A status read, not an action: a project this computer does not know
    // (a remote tab, a folder since removed) has no move to report.
    const requested = typeof arg?.projectRoot === "string" ? arg.projectRoot.trim() : "";
    const root = requested ? resolveRequestedProjectRoot(requested) : null;
    if (!root) return null;
    return projectMoveController.status(root);
  });
  handle(IPC.projectMoveAttention, async () => projectMoveController?.attention() ?? { records: [], nextReminderAt: null });
  handle(IPC.projectMoveCleanup, async (_event, arg: ProjectMoveCleanupArgs) => {
    if (!projectMoveController) throw new Error("Moving projects isn't available here.");
    if (!arg || typeof arg.moveId !== "string") throw new Error("A move is required.");
    if (arg.choice === "remind" && !(typeof arg.remindInMs === "number" && Number.isFinite(arg.remindInMs))) {
      throw new Error("Pick when to be reminded.");
    }
    if (arg.choice !== "delete" && arg.choice !== "remind" && arg.choice !== "keep") throw new Error("Unknown choice.");
    if (arg.choice === "delete") {
      // What the person saw of the old copy's changes; anything malformed counts as nothing seen.
      const seen: unknown = arg.confirmedChanges;
      const fields = seen && typeof seen === "object" ? seen as Record<string, unknown> : null;
      const count = fields?.count;
      const newestAt = fields?.newestAt;
      const confirmedChanges = fields && typeof count === "number" && Number.isSafeInteger(count) && count >= 0
        && (newestAt === null || (typeof newestAt === "number" && Number.isFinite(newestAt)))
        ? { count, newestAt: newestAt as number | null, incomplete: fields.incomplete === true }
        : undefined;
      return projectMoveController.cleanup({ moveId: arg.moveId, choice: "delete", ...(confirmedChanges ? { confirmedChanges } : {}) });
    }
    return projectMoveController.cleanup(arg);
  });
  handle(IPC.projectMoveOldCopyChanges, async (_event, arg: { moveId?: unknown }) => {
    if (!projectMoveController) throw new Error("Moving projects isn't available here.");
    if (typeof arg?.moveId !== "string") throw new Error("A move is required.");
    return projectMoveController.oldCopyChanges(arg.moveId);
  });
  handle(IPC.projectMoveReveal, async (_event, arg: { moveId?: unknown; which?: unknown }) => {
    if (!projectMoveController || typeof arg?.moveId !== "string") return;
    const target = projectMoveController.revealTarget(arg.moveId, arg.which === "original" ? "original" : "moved");
    if (target) shell.showItemInFolder(target);
  });
  handle(IPC.projectMoveChooseFolder, async (event, arg: { defaultPath?: unknown }) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    const options: Electron.OpenDialogOptions = {
      title: "Choose where to move the project",
      buttonLabel: "Choose",
      properties: ["openDirectory", "createDirectory"],
      ...(typeof arg?.defaultPath === "string" && path.isAbsolute(arg.defaultPath) ? { defaultPath: arg.defaultPath } : {}),
    };
    const result = await showRememberedOpenDialog(win, options);
    return result.canceled ? null : result.filePaths[0] ?? null;
  });

  // With no root: the project that failed to reopen at launch. A window asks
  // when it loads and whenever its project changes, so a reload or a second
  // window still shows the recovery screen.
  handle(IPC.recoveryProjectDataStatus, async (_event, arg?: { projectRoot?: string }): Promise<ProjectDataStatus | null> => {
    if (!projectRecoveryService) return null;
    if (typeof arg?.projectRoot !== "string" || !arg.projectRoot.trim()) {
      await waitForStartupProjectOpen?.();
      return projectRecoveryService.startupProjectDataStatus();
    }
    const projectRoot = resolveRequestedProjectRoot(arg.projectRoot.trim());
    return projectRoot ? projectRecoveryService.projectDataStatus(projectRoot) : null;
  });

  // The one place "Allow in the Background" can be switched back on. Apple's
  // own opener first (it lands on the right pane on every macOS that has
  // one); the settings URL is the fallback for a Mac where the bridge fails.
  handle(IPC.recoveryOpenBackgroundSettings, async (): Promise<{ opened: boolean }> => {
    if (process.platform !== "darwin") return { opened: false };
    const openedViaServiceManagement = await new Promise<boolean>((resolve) => {
      execFile(
        "/usr/bin/osascript",
        ["-l", "JavaScript", "-e", "ObjC.import('ServiceManagement'); $.SMAppService.openSystemSettingsLoginItems(); 'ok'"],
        { timeout: 5_000 },
        (error) => resolve(!error),
      );
    });
    if (openedViaServiceManagement) return { opened: true };
    try {
      await shell.openExternal("x-apple.systempreferences:com.apple.LoginItems-Settings.extension");
      return { opened: true };
    } catch {
      return { opened: false };
    }
  });

  // The hard reset. The plan and the work both run in the CLI engine; this
  // process only shows the plan, hands off, and gets out of the way.
  handle(IPC.machineResetPlan, async (): Promise<MachineResetPlan> => {
    return await planMachineResetFromDesktop(app.getVersion());
  });

  // One confirmation at a time: a second call while the dialog is up would
  // otherwise start a second detached reset once both are answered.
  let machineResetConfirmPending = false;
  handle(IPC.machineResetStart, async (event, arg: MachineResetOptions): Promise<{ started: boolean; cancelled?: boolean; error?: string }> => {
    const rescue = arg?.rescue === "move" || arg?.rescue === "none" ? arg.rescue : "commit";
    const rescueDir = typeof arg?.rescueDir === "string" && arg.rescueDir.trim() ? path.resolve(arg.rescueDir.trim()) : null;
    // The typed RESET lives in the renderer, which this process does not
    // trust with a wipe of the whole machine. The last word is a native
    // dialog only a person can answer.
    const owner = BrowserWindow.fromWebContents(event.sender);
    const confirmOptions: Electron.MessageBoxOptions = {
      type: "warning",
      buttons: ["Cancel", `Reset ${BRAND.NAME}`],
      defaultId: 0,
      cancelId: 0,
      message: `Reset ${BRAND.NAME} completely?`,
      detail: `${BRAND.NAME} quits, removes everything it put on this computer, and opens again as a new install. Your code and repositories stay.`,
    };
    if (machineResetConfirmPending) return { started: false, cancelled: true };
    machineResetConfirmPending = true;
    let confirmed: Electron.MessageBoxReturnValue;
    try {
      confirmed = owner
        ? await dialog.showMessageBox(owner, confirmOptions)
        : await dialog.showMessageBox(confirmOptions);
    } finally {
      machineResetConfirmPending = false;
    }
    if (confirmed.response !== 1) return { started: false, cancelled: true };
    const result = startMachineResetFromDesktop({ rescue, rescueDir }, app.getVersion());
    if (!result.started) return { started: false, error: result.error };
    // Long enough for this reply to reach the window. `exit`, not `quit`: a
    // quit can be held open by "chats are still running" prompts, and the
    // engine is waiting for this process to be gone.
    setTimeout(() => app.exit(0), 600);
    return { started: true };
  });

  handle(IPC.machineResetChooseRescueDir, async (event): Promise<string | null> => {
    const owner = BrowserWindow.fromWebContents(event.sender);
    const options: Electron.OpenDialogOptions = {
      title: `Where should ${BRAND.NAME} move the lane folders?`,
      buttonLabel: "Move lanes here",
      properties: ["openDirectory", "createDirectory"],
    };
    const picked = await showRememberedOpenDialog(owner, options);
    return picked.canceled ? null : (picked.filePaths[0] ?? null);
  });

  /**
   * The error screen's context, as main will use it. The payload crosses the
   * trust boundary, so every field is type-checked and length-capped, and the
   * project root is only ever one main itself recognises.
   */
  const readDiagnosticReportContext = (arg: DiagnosticReportRequestPayload | undefined) => {
    const surface = typeof arg?.surface === "string" && arg.surface.trim() ? arg.surface.trim() : "unknown";
    const requestedRoot = typeof arg?.projectRoot === "string" ? arg.projectRoot.trim() : "";
    const resolvedRoot = requestedRoot ? resolveRequestedProjectRoot(requestedRoot) : null;
    // A root the renderer named but main does not recognise is dropped rather
    // than quietly swapped for the currently open project: substituting one
    // would put another project's logs, volumes and recovery diagnosis under a
    // report about this failure. Reporting stays possible either way — the
    // report degrades to machine-level state and says so.
    const rootWasRejected = Boolean(requestedRoot) && !resolvedRoot;
    return {
      surface,
      headline: typeof arg?.headline === "string" ? arg.headline.slice(0, 300) : null,
      code: typeof arg?.code === "string" ? arg.code.slice(0, 120) : null,
      technicalDetail: typeof arg?.technicalDetail === "string" ? arg.technicalDetail.slice(0, 16_000) : null,
      projectRoot: rootWasRejected ? null : resolvedRoot ?? openProjectRootOrNull(),
      extraNotes: rootWasRejected
        ? ["requested project root was not recognised; machine-level state only"]
        : undefined,
    };
  };

  /**
   * The renderer's failure surfaces (the crash boundaries) asking for one
   * automatic send. Main decides: the setting, the budget and the send all live
   * there, so a renderer that fires this repeatedly changes nothing.
   *
   * `projectRoot` is deliberately NOT taken from the payload. It selects which
   * project's log directory gets read into the report, and a renderer is the
   * one participant here that must not choose that — the callers (the window
   * and page crash boundaries) never send one anyway. Main uses the project it
   * already has open, or none. The manual report path differs: there a person
   * is choosing to file about the screen they are looking at, and reads the
   * report before it goes.
   */
  handle(
    IPC.diagnosticsAutoReport,
    async (_event, arg: DiagnosticReportRequestPayload | undefined): Promise<void> => {
      const code = typeof arg?.code === "string" ? arg.code : "";
      if (!autoDiagnosticsService || !code.trim()) return;
      await autoDiagnosticsService.report({
        failureCode: code,
        surface: typeof arg?.surface === "string" && arg.surface.trim() ? arg.surface.trim() : "unknown",
        headline: typeof arg?.headline === "string" ? arg.headline.slice(0, 300) : null,
        technicalDetail: typeof arg?.technicalDetail === "string"
          ? arg.technicalDetail.slice(0, 16_000)
          : null,
        projectRoot: getCtx().project?.rootPath ?? null,
      });
    },
  );

  /**
   * Step one of "Send a report to ADE" (Settings) and of an error screen's
   * "Report this error to ADE…" dialog: build and redact the report for the
   * person to read. Nothing is sent and no budget is claimed.
   *
   * Settings passes no argument: that report is about nothing in particular,
   * so main names the surface itself (`settings_manual`). An error screen
   * passes its context, read by `readDiagnosticReportContext` — same caps, and
   * a project root only when main recognises it — so a renderer still cannot
   * choose an arbitrary folder's logs.
   *
   * Always this computer and this window, whichever machine the screen was
   * showing: the report describes the app the person is looking at, so it is
   * never routed through a pin.
   */
  handle(
    IPC.diagnosticsPrepareReport,
    async (_event, arg: DiagnosticReportRequestPayload | undefined): Promise<DiagnosticsPrepareResult> => {
      const context = arg && typeof arg === "object" ? readDiagnosticReportContext(arg) : undefined;
      return (await autoDiagnosticsService?.prepareManual(context)) ?? { ok: false, reason: "failed" };
    },
  );

  handle(IPC.diagnosticsDiscardReport, async (_event, id: unknown): Promise<void> => {
    if (typeof id === "string") autoDiagnosticsService?.discardPrepared(id);
  });

  /**
   * Step two: upload the prepared report the person read, by its id. An id
   * main no longer holds answers `expired` and sends nothing; the surface
   * prepares again and shows the new text.
   *
   * A `failed` answer rather than a throw when the service is absent (a
   * runtime mode without it): the caller renders a plain sentence instead of
   * an exception it would have to translate.
   */
  handle(
    IPC.diagnosticsSendReport,
    async (
      _event,
      id: unknown,
      options?: DiagnosticsManualSendOptions,
    ): Promise<DiagnosticsManualSendResult> => {
      if (!autoDiagnosticsService) return { ok: false, reason: "failed" };
      const sent = await autoDiagnosticsService.sendPrepared(typeof id === "string" ? id : "");
      let result = sent.result;
      const context = sent.context;
      // Nothing was attempted for an id main no longer holds: no note, no event.
      if (!result.ok && result.reason === "expired") return result;
      const surface = context?.surface ?? "settings_manual";
      const note = typeof options?.userMessage === "string" ? options.userMessage.trim() : "";
      // The team sees every report that arrived: one User Feedback entry per
      // successful send, with the person's words or a fixed line when they
      // wrote none. A failed upload with a note still sends the note, so a
      // report that arrives on "Try again" finds it. From this app's main
      // process only (`userFeedback.ts`).
      // No claim on the manual ledger means no upload was tried: the daily
      // limit, a ledger that could not be read or locked, or a busy wait that
      // ran out. Such a send files no note either, so the limit holds for
      // notes too.
      const tried = sent.claimed === true;
      const refusedHere = !result.ok && result.reason === "local_limit";
      // A second Send that joined a send already running gets its answer, but
      // the note and the count belong to the first call only.
      const firstCall = sent.joined !== true;
      if (firstCall && tried && (result.ok || note)) {
        sendSentryUserFeedback({
          onError: (error) => getCtx().logger.warn("diagnostics.user_feedback_failed", {
            errorKind: error instanceof Error ? error.name : "unknown",
          }),
          message: note || NO_NOTE_FEEDBACK_MESSAGE,
          tags: {
            "report.surface": surface,
            "report.code": context?.code ?? null,
            "report.reference": result.ok ? result.reference : null,
          },
        });
      }
      if (result.ok) {
        const publicIssueUrl = buildPublicIssueUrl({
          reference: result.reference,
          appVersion: app.getVersion(),
          channel: resolveReleaseChannel({
            env: process.env,
            packaged: reportsAsPackagedRelease(app.isPackaged),
            version: app.getVersion(),
          }),
          osFamily: osFamilyOf(process.platform),
        });
        if (publicIssueUrl) result = { ...result, publicIssueUrl };
      }
      // One coarse fact per send from an error screen: `success` is a report
      // ADE received. Settings' send (no screen) is not counted here.
      // A send that tried nothing for a reason other than the daily limit is
      // not counted: nothing was sent, and the person was not refused.
      if (firstCall && (tried || refusedHere) && surface !== "settings_manual") {
        const outcome = result.ok ? "success" : "failed";
        productAnalyticsService?.capture({
          event: "ade_feature_used",
          surface: "desktop",
          properties: { feature: "issue_report", action: "issue_report", outcome },
          projectId: null,
          dedupeKey: `issue_report:${outcome}`,
          minimumIntervalMs: 60 * 60 * 1_000,
        });
      }
      return result;
    },
  );

  const diagnosticsSharingStatus = (): DiagnosticsSharingStatus =>
    autoDiagnosticsService?.getStatus()
    ?? {
      enabled: true,
      sendsInWindow: 0,
      limit: MAX_AUTO_DIAGNOSTICS_PER_WINDOW,
      manualSendsInWindow: 0,
      manualLimit: MAX_MANUAL_DIAGNOSTICS_PER_WINDOW,
    };

  handle(IPC.diagnosticsGetSharing, async (): Promise<DiagnosticsSharingStatus> =>
    diagnosticsSharingStatus());

  handle(
    IPC.diagnosticsSetSharing,
    async (_event, arg: { enabled?: boolean } | undefined): Promise<DiagnosticsSharingStatus> => {
      autoDiagnosticsService?.setEnabled(arg?.enabled === true);
      return diagnosticsSharingStatus();
    },
  );

  /**
   * Hands over the notices nobody has been shown, and clears NOTHING.
   *
   * Clearing here would record "asked" as "displayed" — the same mistake the
   * fast path already cannot make — and this handler is the one place where the
   * difference is visible: the window can vanish between this loop and the
   * toast. The renderer acknowledges each reference once it has rendered it
   * (`diagnosticsAckAutoSent`), and that is the only thing that retires a
   * notice.
   */
  handle(IPC.diagnosticsFlushAutoSent, async (event): Promise<void> => {
    const pending = autoDiagnosticsService?.listPendingNotices() ?? [];
    for (const notice of pending) {
      try {
        event.sender.send(IPC.diagnosticsAutoSent, {
          failureCode: notice.failureCode,
          reportPath: notice.reportPath ?? "",
          reference: notice.reference ?? "",
        } satisfies DiagnosticsAutoSentPayload);
      } catch {
        // A window that went away simply does not get the toast; the report was
        // still sent, and it stays pending for the next window to show.
      }
    }
  });

  handle(
    IPC.diagnosticsAckAutoSent,
    async (_event, arg: { references?: unknown } | undefined): Promise<void> => {
      const references = Array.isArray(arg?.references)
        ? arg.references
            .filter((value): value is string => typeof value === "string")
            // A renderer only ever holds the handful it was just sent; the cap
            // is here so a malformed caller cannot hand this a huge array.
            .slice(0, 64)
        : [];
      autoDiagnosticsService?.ackNotices(references);
    },
  );

  /**
   * Reveals a saved auto-report, and nothing else.
   *
   * Deliberately NOT `appRevealPath`: that one validates against the project
   * root and the user's Downloads/Documents/temp, and diagnostic reports live
   * outside all of those. Widening that allowlist for every caller to serve one
   * toast button would be the wrong trade; this handler carries the two
   * directories it needs instead.
   *
   * BOTH senders write reports, to different places — the desktop under
   * `userData/diagnostic-reports`, the brain under
   * `<adeHome>/diagnostic-reports` — and the brain's are precisely the ones a
   * user is most likely to want, since a headless send is the one they were not
   * present for. Allowing only the desktop's root left "View" on every brain
   * toast throwing on click.
   */
  handle(
    IPC.diagnosticsRevealReport,
    async (_event, arg: { reportPath?: string } | undefined): Promise<void> => {
      const raw = typeof arg?.reportPath === "string" ? arg.reportPath.trim() : "";
      if (!raw) return;
      const resolved = resolveRevealableDiagnosticReport(
        diagnosticReportRoots({
          userDataDir: app.getPath("userData"),
          adeDir: resolveMachineAdeLayout().adeDir,
        }),
        raw,
      );
      if (!resolved) throw pathOutsideAllowedDirsError();
      shell.showItemInFolder(resolved);
    },
  );

  handle(IPC.projectStateGetSnapshot, async (): Promise<AdeProjectSnapshot> => {
    const ctx = getCtx();
    if (!ctx.adeProjectService) throw new Error("Project state service unavailable.");
    return ctx.adeProjectService.getSnapshot();
  });

  handle(IPC.projectStateInitializeOrRepair, async (): Promise<AdeCleanupResult> => {
    const ctx = getCtx();
    if (!ctx.adeProjectService) throw new Error("Project state service unavailable.");
    return ctx.adeProjectService.initializeOrRepair();
  });

  handle(IPC.projectStateRunIntegrityCheck, async (): Promise<AdeCleanupResult> => {
    const ctx = getCtx();
    if (!ctx.adeProjectService) throw new Error("Project state service unavailable.");
    return ctx.adeProjectService.runIntegrityCheck();
  });

  handle(IPC.keybindingsGet, async (): Promise<KeybindingsSnapshot> => {
    const ctx = getCtx();
    requireAppContextServices(ctx, ["keybindingsService"] as const);
    return ctx.keybindingsService.get();
  });

  handle(IPC.keybindingsSet, async (_event, arg: { overrides: KeybindingOverride[] }): Promise<KeybindingsSnapshot> => {
    const ctx = getCtx();
    requireAppContextServices(ctx, ["keybindingsService"] as const);
    return ctx.keybindingsService.set({ overrides: arg?.overrides ?? [] });
  });

  handle(IPC.aiGetStatus, async (_event, arg?: { force?: boolean; refreshOpenCodeInventory?: boolean }): Promise<AiSettingsStatus> => {
    const ctx = getCtx();
    const aiIntegrationService = ctx.aiIntegrationService;
    if (!aiIntegrationService) {
      const force = arg?.force === true;
      let phase = "start";
      const startedAt = Date.now();
      try {
        // Forced or not, the read starts no probe, so both keep the budget.
        const read = buildGlobalAiStatus({ force, onPhase: (next) => { phase = next; } });
        // A failed read is logged as a failure here; null below means only slow.
        const status = await withTimeout(read.catch((error: unknown) => {
          ctx.logger.warn("ai.get_status.global_fallback_failed", { error: getErrorMessage(error) });
          return getUnavailableAiStatus();
        }), GLOBAL_AI_STATUS_BUDGET_MS);
        if (status) return status;
        // Which step was still running, for the next report of a slow machine.
        ctx.logger.warn("ai.get_status.global_slow", { phase, budgetMs: GLOBAL_AI_STATUS_BUDGET_MS, elapsedMs: Date.now() - startedAt });
        return getUnavailableAiStatus();
      } catch (error) {
        ctx.logger.warn("ai.get_status.global_fallback_failed", {
          error: getErrorMessage(error),
        });
        return getUnavailableAiStatus();
      }
    }
    try {
      // A plain read gets the same budget as the no-project read: past it the
      // window gets this project's last good status (or "unavailable")
      // instead of the 30 s IPC timeout. A forced read is the user asking for
      // a fresh check and keeps its own longer IPC limit.
      let status: Awaited<ReturnType<typeof aiIntegrationService.getStatus>>;
      if (arg?.force === true) {
        status = await aiIntegrationService.getStatus({
          force: true,
          refreshOpenCodeInventory: arg?.refreshOpenCodeInventory === true,
        });
      } else {
        const answer = await aiIntegrationService.getStatusWithinBudget({
          budgetMs: GLOBAL_AI_STATUS_BUDGET_MS,
          refreshOpenCodeInventory: arg?.refreshOpenCodeInventory === true,
        });
        if (answer.slow) {
          // Which step was still running, for the next report of a slow machine.
          ctx.logger.warn("ai.get_status.open_project_slow", {
            phase: answer.slow.phase,
            budgetMs: GLOBAL_AI_STATUS_BUDGET_MS,
            elapsedMs: answer.slow.elapsedMs,
            servedLastGood: answer.status != null,
          });
        }
        if (!answer.status) return getUnavailableAiStatus();
        status = answer.status;
      }
      // Single query for all feature daily usage instead of N individual queries
      const usageBatch = aiIntegrationService.getDailyUsageBatch(AI_USAGE_FEATURE_KEYS);
      const result: AiSettingsStatus = {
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
        opencodeProvidersStale: status.opencodeProvidersStale,
        modelsDevLastFetchedAt: status.modelsDevLastFetchedAt,
        piInstallation: status.piInstallation,
        customProviders: status.customProviders,
        customModelSlugs: status.customModelSlugs,
        apiKeyStore: status.apiKeyStore,
        ...(status.freeModels ? { freeModels: status.freeModels } : {}),
        features: AI_USAGE_FEATURE_KEYS.map((feature) => ({
          feature,
          enabled: aiIntegrationService.getFeatureFlag(feature),
          dailyUsage: usageBatch.get(feature) ?? 0,
          dailyLimit: aiIntegrationService.getDailyBudgetLimit(feature)
        }))
      };
      return result;
    } catch (error) {
      if (isDatabaseClosedError(error)) {
        ctx.logger.info("ai.get_status.unavailable_during_shutdown", {
          projectRoot: ctx.project?.rootPath ?? null,
        });
        return getUnavailableAiStatus();
      }
      throw error;
    }
  });

  handle(IPC.aiGetOpenCodeRuntimeDiagnostics, async (): Promise<OpenCodeRuntimeSnapshot> => {
    const { getOpenCodeRuntimeDiagnostics } = await import("../opencode/openCodeServer");
    const { servers } = getOpenCodeRuntimeDiagnostics();
    const sharedCount = servers.filter((server) => server.shared).length;
    return { sharedCount, dedicatedCount: servers.length - sharedCount, entries: servers };
  });

  // Cheap binary-only check (no probe, no server boot). Used by the renderer
  // for instant first-paint of OpenCode-gated UI without waiting on the full
  // ~2s getStatus() roundtrip.
  handle(IPC.aiIsOpenCodeInstalled, async (): Promise<{ installed: boolean; source: "user-installed" | "tools-cache" | "bundled" | "missing" }> => {
    const { resolveOpenCodeBinary } = await import("../opencode/openCodeBinaryManager");
    const info = resolveOpenCodeBinary();
    return { installed: Boolean(info.path), source: info.source };
  });

  // The unpinned route: this machine's pinned Muse binary. A pinned call goes
  // to the owning machine's `ai.museBinaryStatus` / `ai.ensureMuseBinary`.
  handle(IPC.aiMuseBinaryStatus, async (): Promise<MuseBinaryStatus> => {
    const { getMuseBinaryStatus } = await import("../ai/museExecutable");
    return getMuseBinaryStatus();
  });

  handle(IPC.aiEnsureMuseBinary, async (): Promise<MuseBinaryStatus> => {
    const { startMuseBinaryFetch } = await import("../ai/museExecutable");
    return startMuseBinaryFetch();
  });

  // The unpinned route: ADE's pinned copy of a provider's tool on this
  // machine. A pinned call goes to the owning machine's `ai.pinnedToolStatus`
  // / `ai.pinnedToolDownload`.
  handle(IPC.aiPinnedToolStatus, async (_event, arg: { provider: string; open?: boolean }): Promise<PinnedProviderToolStatus> => {
    if (arg.open === true) requestAgentToolForModels(arg.provider, { kind: arg.provider === "cursor" ? "cli" : "chat" });
    const { getPinnedProviderToolStatus } = await import("../ai/pinnedProviderTools");
    return getPinnedProviderToolStatus(arg.provider);
  });

  // The unpinned route for a provider page's Initial context window when this window has
  // no runtime; a pinned call goes to the owning machine's
  // `ai.getProviderContextInventory`.
  handle(IPC.aiGetProviderContextInventory, async (_event, arg: unknown) => {
    const ctx = getCtx();
    const { getProviderContextInventory } = await import("../ai/providerContextInventory");
    return getProviderContextInventory(
      {
        projectRoot: ctx.project.rootPath,
        agentChatService: ctx.agentChatService ?? null,
        logger: ctx.logger,
      },
      arg,
    );
  });

  /**
   * "Show in Finder" for a row of a provider page's Initial context window.
   * Deliberately NOT `appRevealPath`: the card's files live in provider config
   * homes (`~/.claude`, `~/.codex`, …), which that handler's allowlist leaves
   * out on purpose. This one accepts only those homes, the project and ADE's
   * own folders (see providerContextReveal.ts).
   */
  handle(IPC.aiRevealProviderContextPath, async (_event, arg: { path?: string } | undefined): Promise<void> => {
    const raw = typeof arg?.path === "string" ? arg.path.trim() : "";
    if (!raw) return;
    const { providerContextRevealRoots, resolveProviderContextRevealTarget } = await import("../ai/providerContextReveal");
    const roots = providerContextRevealRoots({
      projectRoot: getCtx().project?.rootPath ?? null,
      adeDir: resolveMachineAdeLayout().adeDir,
      appDirs: [app.getAppPath(), process.resourcesPath].filter((dir): dir is string => typeof dir === "string" && dir.length > 0),
    });
    shell.showItemInFolder(resolveProviderContextRevealTarget(roots, raw));
  });

  handle(IPC.aiPinnedToolDownload, async (_event, arg: { provider: string }): Promise<PinnedProviderToolStatus> => {
    const { startPinnedProviderToolDownload } = await import("../ai/pinnedProviderTools");
    return startPinnedProviderToolDownload(arg.provider);
  });

  // The unpinned route for Antigravity sign-in on this machine; a pinned call
  // goes to the owning machine's `ai.antigravitySignIn*` actions.
  handle(IPC.aiAntigravitySignInStatus, async (): Promise<AntigravitySignInState> => {
    const { getAntigravitySignInState } = await import("../ai/antigravitySignIn");
    return getAntigravitySignInState();
  });
  handle(IPC.aiAntigravitySignInStart, async (_event, arg: AntigravitySignInStartArgs): Promise<AntigravitySignInState> => {
    const { startAntigravitySignIn, setAntigravitySignInLogger } = await import("../ai/antigravitySignIn");
    setAntigravitySignInLogger(getCtx().logger);
    return startAntigravitySignIn(arg);
  });
  handle(IPC.aiAntigravitySignInComplete, async (_event, arg: AntigravitySignInCompleteArgs): Promise<AntigravitySignInState> => {
    const { completeAntigravitySignIn } = await import("../ai/antigravitySignIn");
    return completeAntigravitySignIn(arg);
  });
  handle(IPC.aiAntigravitySignInCancel, async (_event, arg: AntigravitySignInCancelArgs): Promise<AntigravitySignInState> => {
    const { cancelAntigravitySignIn } = await import("../ai/antigravitySignIn");
    return cancelAntigravitySignIn(arg);
  });

  // The unpinned route for an agent CLI's sign-in (Grok, Devin, Muse,
  // Copilot, Droid, Kimi) on this machine; a pinned call goes to the owning
  // machine's `ai.cliLogin*` actions.
  handle(IPC.aiCliLoginStart, async (_event, arg: AgentCliLoginStartArgs): Promise<AgentCliLoginStatus> => {
    const { getMachineAgentCliLoginRunner } = await import("../ai/machineAgentCliLoginRunner");
    return getMachineAgentCliLoginRunner().start(arg);
  });
  handle(IPC.aiCliLoginStatus, async (_event, arg: AgentCliLoginRefArgs): Promise<AgentCliLoginStatus> => {
    const { getMachineAgentCliLoginRunner } = await import("../ai/machineAgentCliLoginRunner");
    // A sign-in that succeeded already dropped that provider's cached answers
    // (the runner's `onSignedIn`); other providers keep theirs.
    return getMachineAgentCliLoginRunner().status(arg?.loginId);
  });
  handle(IPC.aiCliLoginSubmitCode, async (_event, arg: AgentCliLoginSubmitCodeArgs): Promise<AgentCliLoginStatus> => {
    const { getMachineAgentCliLoginRunner } = await import("../ai/machineAgentCliLoginRunner");
    return getMachineAgentCliLoginRunner().submitCode(arg?.loginId, arg?.code);
  });
  handle(IPC.aiCliLoginCancel, async (_event, arg: AgentCliLoginRefArgs): Promise<AgentCliLoginStatus> => {
    const { getMachineAgentCliLoginRunner } = await import("../ai/machineAgentCliLoginRunner");
    return getMachineAgentCliLoginRunner().cancel(arg?.loginId);
  });

  // The unpinned route for Settings > Muse Code on this machine; a pinned call
  // goes to the owning machine's `ai.museSettings` / `ai.museSettingsClose`.
  handle(IPC.aiMuseSettings, async (_event, args: unknown): Promise<MuseSettingsResult> => {
    const { runMuseSettingsFor, parseMuseSettingsRunArgs } = await import("../ai/museSettingsService");
    const ctx = getCtx();
    return runMuseSettingsFor(
      {
        projectRoot: ctx.project.rootPath,
        logger: ctx.logger,
        clientVersion: process.env.ADE_CLI_VERSION?.trim() || app.getVersion(),
      },
      parseMuseSettingsRunArgs(args),
    );
  });

  handle(IPC.aiMuseSettingsClose, async (_event, args: { handleId?: string }): Promise<{ ok: true }> => {
    const { closeMuseSettingsHost } = await import("../ai/museSettingsService");
    const handleId = typeof args?.handleId === "string" ? args.handleId.trim() : "";
    if (handleId) await closeMuseSettingsHost(handleId);
    return { ok: true };
  });

  // The fetched agent-CLI cache belongs to THIS machine's install, not to the
  // bound project's runtime, so these are deliberately not routed through a
  // runtime action the way the project-scoped `ai` calls are.
  handle(IPC.aiGetToolsCache, (): AgentToolsCacheSnapshot => {
    return getCtx().agentToolsCacheService?.getSnapshot() ?? EMPTY_AGENT_TOOLS_CACHE_SNAPSHOT;
  });

  // Retry entry point for onboarding. `ensureMissing` coalesces, so a user
  // mashing Retry cannot start a second download of the same tarball.
  handle(IPC.aiEnsureToolsCache, async (): Promise<AgentToolsCacheSnapshot> => {
    const service = getCtx().agentToolsCacheService;
    if (!service) return EMPTY_AGENT_TOOLS_CACHE_SNAPSHOT;
    return service.ensureMissing();
  });

  handle(IPC.aiStoreApiKey, async (_event, arg: { provider: string; key: string }): Promise<void> => {
    const ctx = getCtx();
    const { storeApiKey } = await import("../ai/apiKeyStore");
    storeApiKey(arg.provider, arg.key);
    requestSavedKeyAgentTool(arg.provider);
    try {
      // The key store mutation already succeeded; invalidation is a freshness
      // step so settings save/delete should not fail if a runtime cache is gone.
      ctx.aiIntegrationService?.invalidateProviderReadinessCaches();
    } catch (error) {
      ctx.logger.warn("ai.api_key_cache_invalidation_failed", {
        provider: arg.provider,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  });

  handle(IPC.aiDeleteApiKey, async (_event, arg: { provider: string }): Promise<void> => {
    const ctx = getCtx();
    const { deleteApiKey } = await import("../ai/apiKeyStore");
    deleteApiKey(arg.provider);
    try {
      // The key store mutation already succeeded; invalidation is a freshness
      // step so settings save/delete should not fail if a runtime cache is gone.
      ctx.aiIntegrationService?.invalidateProviderReadinessCaches();
    } catch (error) {
      ctx.logger.warn("ai.api_key_cache_invalidation_failed", {
        provider: arg.provider,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  });

  handle(IPC.aiListApiKeys, async (): Promise<string[]> => {
    const { listStoredProviders } = await import("../ai/apiKeyStore");
    return listStoredProviders();
  });

  /*
   * Multi-credential provider keys.
   *
   * One provider can hold several keys — a direct vendor key plus a gateway
   * key with its own endpoint, say — so these are keyed by provider AND
   * credential id rather than by provider alone like the legacy pair above.
   * Nothing here returns a secret: `get` answers with the same non-secret
   * summary `list` does, so the renderer never has a way to read a key back.
   */
  handle(
    IPC.apiCredentialsList,
    async (_event, arg: ApiCredentialListArgs = {}): Promise<ApiCredentialSummary[]> => {
      const { listApiCredentials } = await import("../ai/apiKeyStore");
      return listApiCredentials(arg?.provider);
    },
  );

  handle(
    IPC.apiCredentialsGet,
    async (_event, arg: ApiCredentialGetArgs): Promise<ApiCredentialSummary | null> => {
      const { getApiCredentialSummary } = await import("../ai/apiKeyStore");
      return getApiCredentialSummary(arg.provider, arg.credentialId);
    },
  );

  handle(
    IPC.apiCredentialsStore,
    async (_event, arg: ApiCredentialStoreArgs): Promise<ApiCredentialSummary | null> => {
      const ctx = getCtx();
      const { getApiCredentialSummary, storeApiCredential } = await import("../ai/apiKeyStore");
      const credentialId = storeApiCredential(arg);
      requestSavedKeyAgentTool(arg.provider);
      try {
        // The write already succeeded; invalidation is a freshness step, so a
        // saved key must not fail because a runtime cache is gone.
        ctx.aiIntegrationService?.invalidateProviderReadinessCaches();
      } catch (error) {
        ctx.logger.warn("ai.api_key_cache_invalidation_failed", {
          provider: arg.provider,
          error: error instanceof Error ? error.message : String(error),
        });
      }
      return getApiCredentialSummary(arg.provider, credentialId);
    },
  );

  handle(
    IPC.apiCredentialsRemove,
    async (_event, arg: ApiCredentialRemoveArgs): Promise<void> => {
      const ctx = getCtx();
      const { removeApiCredential } = await import("../ai/apiKeyStore");
      removeApiCredential(arg.provider, arg.credentialId);
      try {
        ctx.aiIntegrationService?.invalidateProviderReadinessCaches();
      } catch (error) {
        ctx.logger.warn("ai.api_key_cache_invalidation_failed", {
          provider: arg.provider,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    },
  );

  handle(
    IPC.aiVerifyApiKey,
    async (_event, arg: { provider: string }): Promise<AiApiKeyVerificationResult> => {
      const ctx = getCtx();
      requireAppContextServices(ctx, ["aiIntegrationService"] as const);
      return await ctx.aiIntegrationService.verifyApiKeyConnection(arg.provider);
    },
  );

  handle(
    IPC.aiVerifyProviderSignIn,
    async (_event, arg: AiVerifyProviderSignInArgs): Promise<AiProviderSignInCheck> => {
      const ctx = getCtx();
      requireAppContextServices(ctx, ["aiIntegrationService"] as const);
      return await ctx.aiIntegrationService.verifyProviderSignIn(String(arg?.provider ?? ""));
    },
  );

  handle(
    IPC.aiAcpProviderDiagnostics,
    async (
      _event,
      arg: { provider: AcpChatProvider; runDoctor?: boolean },
    ): Promise<AcpProviderDiagnostics> => {
      const ctx = getCtx();
      return await collectAcpProviderDiagnostics({
        provider: arg.provider,
        // Diagnostics are about this machine's install, so the project root is
        // the right directory: probe verdicts are cached per `{provider, cwd}`
        // and a lane worktree would key a second, emptier cache entry.
        cwd: ctx.project.rootPath,
        ...(arg.runDoctor === true ? { runDoctor: true } : {}),
      });
    },
  );

  handle(
    IPC.aiRunAcpProviderDoctor,
    async (_event, arg: { provider: AcpChatProvider }): Promise<AcpProviderDiagnostics> => {
      const ctx = getCtx();
      // Same directory as the diagnostics read above, so both share its probe cache.
      return await collectAcpProviderDiagnostics({ provider: arg.provider, cwd: ctx.project.rootPath, runDoctor: true });
    },
  );

  // "Continue chats after restarts" for This computer: one value per machine,
  // in ~/.ade, which this computer's brain reads when it decides a resume.
  handle(IPC.aiGetContinueAfterRestart, async (): Promise<{ enabled: boolean }> => ({
    enabled: resolveContinueAfterRestart(),
  }));
  handle(IPC.aiGetMachineUpdateTrack, async (): Promise<{ track: "stable" | "beta" | null }> => ({
    track: readSavedUpdateTrack()?.track ?? null,
  }));
  handle(IPC.aiSetContinueAfterRestart, async (_event, args: { enabled?: unknown }): Promise<{ enabled: boolean }> => {
    if (typeof args?.enabled !== "boolean") throw new Error("enabled must be true or false.");
    writeSavedContinueAfterRestart(args.enabled);
    return { enabled: args.enabled };
  });

  // This computer's provider behavior (Settings › Providers, machine picked at
  // the top): a file in ~/.ade that this computer's brain reads at launch.
  handle(IPC.aiGetProviderMachineSettings, async (): Promise<ProviderMachineSettingsSnapshot> =>
    getProviderMachineSettingsSnapshot());
  handle(IPC.aiSetProviderMachineSettings, async (_event, args: ProviderMachineSettingsUpdate): Promise<ProviderMachineSettingsUpdateResult> =>
    updateProviderMachineSettings(args));

  handle(IPC.aiUpdateConfig, async (_event, partial: Partial<AiConfig>): Promise<void> => {
    const ctx = getCtx();
    requireAppContextServices(ctx, ["projectConfigService"] as const);
    ctx.projectConfigService.updateAiConfig(partial);
    void ctx.agentChatService?.refreshScheduledWork();
  });

  // Broadcast OpenCode OAuth status transitions to all renderer windows. The
  // relay/web fan-out is registered separately in the adeActions AI domain,
  // which has the runtime event buffer remote/web clients subscribe to.
  addOpenCodeOAuthStatusListener((event: OpenCodeOAuthStatusEvent) => {
    for (const win of BrowserWindow.getAllWindows()) {
      try {
        win.webContents.send(IPC.aiOpencodeOAuthStatus, event);
      } catch {
        // ignore broadcast failures
      }
    }
  });

  const buildOpenCodeAuthDeps = (): OpenCodeAuthDeps => {
    const ctx = getCtx();
    requireAppContextServices(ctx, ["projectConfigService"] as const);
    const projectRoot = ctx.project?.rootPath;
    if (!projectRoot) {
      throw new Error("No project is open.");
    }
    return {
      projectRoot,
      projectConfig: ctx.projectConfigService.getEffective(),
      logger: ctx.logger,
    };
  };

  handle(
    IPC.aiOpencodeAuthMethods,
    async (): Promise<{ methods: OpenCodeProviderAuthMethods }> => {
      return await listOpenCodeAuthMethods(buildOpenCodeAuthDeps());
    },
  );

  handle(
    IPC.aiOpencodeOAuthStart,
    async (
      _event,
      arg: { providerId: string; methodIndex: number; inputs?: Record<string, string> },
    ): Promise<OpenCodeOAuthStartResult> => {
      return await startOpenCodeOAuth(buildOpenCodeAuthDeps(), arg);
    },
  );

  handle(
    IPC.aiOpencodeOAuthCancel,
    async (_event, arg: { providerId: string }): Promise<void> => {
      cancelOpenCodeOAuth(arg);
    },
  );

  handle(
    IPC.aiSetOpencodeProviderKey,
    async (
      _event,
      arg: { providerId: string; key: string },
    ): Promise<{ ok: boolean; error?: string }> => {
      const ctx = getCtx();
      const result = await setOpenCodeProviderKey(buildOpenCodeAuthDeps(), arg);
      if (result.ok) {
        try {
          ctx.aiIntegrationService?.invalidateProviderReadinessCaches();
        } catch (error) {
          ctx.logger.warn("ai.api_key_cache_invalidation_failed", {
            provider: arg.providerId,
            error: getErrorMessage(error),
          });
        }
      }
      return result;
    },
  );

  handle(
    IPC.aiClearOpencodeProviderKey,
    async (
      _event,
      arg: { providerId: string },
    ): Promise<{ ok: boolean; error?: string }> => {
      const ctx = getCtx();
      const result = await clearOpenCodeProviderKey(buildOpenCodeAuthDeps(), arg);
      if (result.ok) {
        try {
          ctx.aiIntegrationService?.invalidateProviderReadinessCaches();
        } catch (error) {
          ctx.logger.warn("ai.api_key_cache_invalidation_failed", {
            provider: arg.providerId,
            error: getErrorMessage(error),
          });
        }
      }
      return result;
    },
  );

  // OpenCode accounts. This path runs only without a brain, so there is no
  // account store and cloud logins stay on this computer.
  const captureOpenCodeAccount = providerAccountAnalyticsCapture(productAnalyticsService, "desktop");
  const captureOpenCodeAccountOutcome = <T extends { ok: boolean }>(
    action: "account_created" | "account_signed_out" | "default_selected",
    result: T,
  ): T => {
    if (result.ok) captureOpenCodeAccount(action, "completed", "opencode");
    return result;
  };
  handle(
    IPC.aiOpencodeAccounts,
    async (_event, arg?: { providerId?: string | null }): Promise<OpenCodeAccountsResult> =>
      await listOpenCodeAccounts(buildOpenCodeAuthDeps(), { providerId: arg?.providerId ?? null }),
  );
  handle(
    IPC.aiOpencodeAccountActivate,
    async (_event, arg: { id: string }): Promise<OpenCodeAccountActionResult> =>
      captureOpenCodeAccountOutcome("default_selected", await activateOpenCodeAccount(buildOpenCodeAuthDeps(), arg)),
  );
  handle(
    IPC.aiOpencodeAccountRename,
    async (_event, arg: { id: string; label: string }): Promise<OpenCodeAccountActionResult> =>
      await renameOpenCodeAccount(buildOpenCodeAuthDeps(), arg),
  );
  handle(
    IPC.aiOpencodeAccountRemove,
    async (_event, arg: { id: string }): Promise<OpenCodeAccountActionResult> =>
      captureOpenCodeAccountOutcome("account_signed_out", await removeOpenCodeAccount(buildOpenCodeAuthDeps(), arg)),
  );
  handle(
    IPC.aiOpencodeCloudConnect,
    async (
      _event,
      arg: { providerId: string; methodIndex: number; inputs?: Record<string, string>; label?: string },
    ): Promise<OpenCodeCloudConnectResult> =>
      captureOpenCodeAccountOutcome("account_created", await connectOpenCodeCloudLogin(buildOpenCodeAuthDeps(), arg)),
  );

  // Broadcast Pi sign-in transitions to all renderer windows. The relay/web
  // fan-out is registered separately in the adeActions AI domain.
  addPiAuthStatusListener((event: PiAuthStatusEvent) => {
    for (const win of BrowserWindow.getAllWindows()) {
      try {
        win.webContents.send(IPC.aiPiAuthStatus, event);
      } catch {
        // ignore broadcast failures
      }
    }
  });

  handle(IPC.aiPiLoginProviders, async (): Promise<PiLoginProvider[]> => {
    return await listPiLoginProviders();
  });

  handle(
    IPC.aiPiLoginStart,
    async (_event, arg: { providerId: string; method?: PiLoginMethod }): Promise<PiLoginResult> => {
      const result = await startPiLogin(arg);
      // The one "login changed" path; the action-path twin does the same.
      if (result.ok) noteProviderLoginChanged("pi");
      return result;
    },
  );

  handle(
    IPC.aiPiLoginSubmit,
    async (
      _event,
      arg: { providerId: string; requestId: string; value: string },
    ): Promise<{ ok: boolean; error?: string }> => submitPiLoginPrompt(arg),
  );

  handle(IPC.aiPiLoginCancel, async (_event, arg: { providerId: string }): Promise<void> => {
    cancelPiLogin(arg);
  });

  addCursorSdkAuthStatusListener((event: CursorSdkAuthEvent) => {
    for (const win of BrowserWindow.getAllWindows()) {
      try {
        win.webContents.send(IPC.aiCursorAuthEvent, event);
      } catch {
        // ignore broadcast failures
      }
    }
  });

  handle(IPC.aiCursorAuthStatus, async (): Promise<CursorSdkAuthStatus> => {
    return await getCursorSdkAuthStatus();
  });

  handle(IPC.aiCursorAuthLogin, async (): Promise<CursorSdkLoginResult> => {
    const ctx = getCtx();
    const result = await loginCursorSdk();
    if (result.ok) {
      noteProviderLoginChanged("cursor");
      try {
        ctx.aiIntegrationService?.invalidateProviderReadinessCaches();
      } catch (error) {
        ctx.logger.warn("ai.cursor_auth_cache_invalidation_failed", {
          error: getErrorMessage(error),
        });
      }
    }
    return result;
  });

  handle(IPC.aiCursorAuthLogout, async (): Promise<{ ok: boolean; error?: string }> => {
    const ctx = getCtx();
    const result = await logoutCursorSdk();
    if (result.ok) noteProviderLoginChanged("cursor");
    try {
      ctx.aiIntegrationService?.invalidateProviderReadinessCaches();
    } catch (error) {
      ctx.logger.warn("ai.cursor_auth_cache_invalidation_failed", {
        error: getErrorMessage(error),
      });
    }
    return result;
  });

  handle(IPC.aiCursorAuthCancel, async (): Promise<void> => {
    cancelCursorSdkLogin();
  });

  handle(IPC.aiListHarnessRoutes, async (): Promise<HarnessRouteCatalog> => {
    const catalog = listHarnessRouteCatalog();
    // A key for OpenCode Go or Zen that came through the account has no models here yet.
    try {
      const deps = buildOpenCodeAuthDeps();
      probeOpenCodeKeyModelsInBackground({ projectRoot: deps.projectRoot, projectConfig: deps.projectConfig, logger: deps.logger });
    } catch {
      // No project open: the next read with one tries again.
    }
    return catalog;
  });

  handle(
    IPC.aiTestHarnessRoute,
    async (_event, args: { harness?: unknown; source?: unknown; model?: unknown } | undefined): Promise<HarnessRouteTestResult> =>
      testHarnessRoute({ harness: args?.harness, source: args?.source, model: args?.model }),
  );

  handle(IPC.aiRefreshModelsDev, async (): Promise<{ lastFetchedAt: number | null }> => {
    const ctx = getCtx();
    try {
      await refreshModelsDevNow();
    } catch (error) {
      ctx.logger.warn("ai.modelsdev.refresh_failed", { error: getErrorMessage(error) });
    }
    return { lastFetchedAt: getModelsDevLastFetchedAt() };
  });

  // Passwords & Secrets: the projects on this computer a secret can be for,
  // each by the key its secrets are saved under (its repository, so every
  // clone on every computer shares them), with the earlier addresses of that
  // repository its secrets are also read from.
  handle(IPC.passwordsProjects, async (): Promise<PasswordsProject[]> => {
    const out = new Map<string, PasswordsProject>();
    const refusalPool = localRuntimeConnectionPool ?? projectRecoveryConnectionPool;
    const status = getSharedAccountAuthService().getStatus();
    const accountUserId = status.signedIn ? status.userId?.trim() || null : null;
    for (const root of localRecentRoots()) {
      // A project the brain refused as too slow to open is left out: reading
      // its git config here could freeze this process's main thread.
      if (refusalPool?.isKnownRefused(root)) continue;
      const { write: scope, read } = projectSecretScopesForRoot(root, accountUserId);
      const aliases = read.filter((key) => key !== scope);
      if (!out.has(scope)) out.set(scope, { scope, name: path.basename(root), rootPath: root, ...(aliases.length ? { aliases } : {}) });
    }
    return [...out.values()];
  });

  // A card's key button on a Mac: the native menu where macOS offers AutoFill → Passwords.
  handle(IPC.passwordsAppleAutofillMenu, async (event, arg: unknown): Promise<void> => showMacPasswordAutofillMenu(event, arg));

  // Passwords & Secrets › Import .env: the person picks a file on this
  // computer; its entries come back to pick from, and are saved through
  // `passwords.importSecrets`.
  handle(IPC.passwordsChooseEnvFile, async (event): Promise<PasswordEnvFile | null> => {
    const win = BrowserWindow.fromWebContents(event.sender) ?? undefined;
    const options: Electron.OpenDialogOptions = {
      title: "Import secrets from a .env file",
      defaultPath: app.getPath("home"),
      properties: ["openFile", "showHiddenFiles"],
    };
    const result = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options);
    const selectedPath = result.canceled ? null : result.filePaths[0];
    if (!selectedPath) return null;
    const stat = await fs.promises.stat(selectedPath);
    if (!stat.isFile()) throw new AdeExpectedError("Pick a .env file to import.", "user");
    if (stat.size > PROJECT_SECRET_ENV_MAX_BYTES) throw new AdeExpectedError("That .env file is larger than 1 MB.", "user");
    return {
      fileName: path.basename(selectedPath),
      entries: parseProjectSecretEnv(await fs.promises.readFile(selectedPath, "utf8")),
    };
  });

  handle(
    IPC.aiCursorCloudListRepositories,
    async (_event, arg?: { refresh?: boolean }): Promise<CursorCloudRepository[]> => {
      const ctx = getCtx();
      requireAppContextServices(ctx, ["aiIntegrationService"] as const);
      return ctx.aiIntegrationService.listCursorCloudRepositories({ refresh: arg?.refresh === true });
    },
  );

  handle(
    IPC.aiCursorCloudListAgents,
    async (_event, arg: { includeArchived?: boolean; limit?: number; cursor?: string | null }): Promise<CursorCloudListAgentsResult> => {
      const ctx = getCtx();
      requireAppContextServices(ctx, ["aiIntegrationService"] as const);
      return ctx.aiIntegrationService.listCursorCloudAgents(arg);
    },
  );

  handle(
    IPC.aiCursorCloudListRuns,
    async (_event, arg: { agentId: string; limit?: number; cursor?: string | null }): Promise<CursorCloudListRunsResult> => {
      const ctx = getCtx();
      requireAppContextServices(ctx, ["aiIntegrationService"] as const);
      return ctx.aiIntegrationService.listCursorCloudRuns(arg);
    },
  );

  handle(
    IPC.aiCursorCloudCreateRun,
    async (_event, arg: CursorCloudCreateRunRequest): Promise<CursorCloudCreateRunResult> => {
      const ctx = getCtx();
      requireAppContextServices(ctx, ["aiIntegrationService"] as const);
      const result = await ctx.aiIntegrationService.createCursorCloudRun(arg);
      ctx.cursorCloudFleetService?.invalidateCache();
      return result;
    },
  );

  handle(
    IPC.aiCursorCloudGetLaneSecretNames,
    async (_event, arg: { laneId: string }): Promise<string[]> => {
      const ctx = getCtx();
      requireAppContextServices(ctx, ["aiIntegrationService"] as const);
      return ctx.aiIntegrationService.getCursorCloudLaneSecretNames(arg.laneId);
    },
  );

  handle(IPC.aiCursorCloudArchiveAgent, async (_event, arg: { agentId: string }): Promise<void> => {
    const ctx = getCtx();
    requireAppContextServices(ctx, ["aiIntegrationService"] as const);
    await ctx.aiIntegrationService.archiveCursorCloudAgent(arg.agentId);
    ctx.cursorCloudFleetService?.invalidateCache();
  });

  handle(IPC.aiCursorCloudUnarchiveAgent, async (_event, arg: { agentId: string }): Promise<void> => {
    const ctx = getCtx();
    requireAppContextServices(ctx, ["aiIntegrationService"] as const);
    await ctx.aiIntegrationService.unarchiveCursorCloudAgent(arg.agentId);
    ctx.cursorCloudFleetService?.invalidateCache();
  });

  handle(IPC.aiCursorCloudDeleteAgent, async (_event, arg: { agentId: string }): Promise<void> => {
    const ctx = getCtx();
    requireAppContextServices(ctx, ["aiIntegrationService"] as const);
    await ctx.aiIntegrationService.deleteCursorCloudAgent(arg.agentId);
    ctx.cursorCloudFleetService?.invalidateCache();
  });

  handle(
    IPC.aiCursorCloudGetAgent,
    async (_event, arg: { agentId: string }): Promise<CursorCloudAgentSummary | null> => {
      const ctx = getCtx();
      requireAppContextServices(ctx, ["aiIntegrationService"] as const);
      return await ctx.aiIntegrationService.getCursorCloudAgent(arg.agentId);
    },
  );

  handle(
    IPC.aiCursorCloudGetUsage,
    async (_event, arg: CursorAgentUsageRequest): Promise<CursorAgentUsage> => {
      const ctx = getCtx();
      requireAppContextServices(ctx, ["aiIntegrationService"] as const);
      return await ctx.aiIntegrationService.getCursorAgentUsage(arg);
    },
  );

  handle(
    IPC.aiCursorCloudListArtifacts,
    async (_event, arg: { agentId: string }): Promise<CursorCloudArtifactSummary[]> => {
      const ctx = getCtx();
      requireAppContextServices(ctx, ["aiIntegrationService"] as const);
      const items = await ctx.aiIntegrationService.listCursorCloudArtifacts(arg.agentId);
      return items.map((entry) => ({
        path: entry.path,
        ...(typeof entry.sizeBytes === "number" ? { sizeBytes: entry.sizeBytes } : {}),
        ...(entry.updatedAt !== undefined ? { updatedAt: entry.updatedAt } : {}),
        ...(entry.mimeType !== undefined ? { mimeType: entry.mimeType } : {}),
      }));
    },
  );

  handle(
    IPC.aiCursorCloudDownloadArtifact,
    async (_event, arg: { agentId: string; path: string }): Promise<CursorCloudArtifactDownload> => {
      const ctx = getCtx();
      requireAppContextServices(ctx, ["aiIntegrationService"] as const);
      return await ctx.aiIntegrationService.downloadCursorCloudArtifact(arg);
    },
  );

  handle(
    IPC.aiCursorCloudCancelRun,
    async (_event, arg: { agentId: string; runId: string }): Promise<void> => {
      const ctx = getCtx();
      requireAppContextServices(ctx, ["agentChatService"] as const);
      await ctx.agentChatService.cancelCursorCloudRun(arg);
      ctx.cursorCloudFleetService?.invalidateCache();
    },
  );

  handle(
    IPC.aiCursorCloudFollowUp,
    async (_event, arg: CursorCloudFollowUpRequest): Promise<CursorCloudFollowUpResult> => {
      const ctx = getCtx();
      requireAppContextServices(ctx, ["agentChatService"] as const);
      const result = await ctx.agentChatService.cursorCloudFollowUp(arg);
      ctx.cursorCloudFleetService?.invalidateCache();
      return result;
    },
  );

  handle(
    IPC.aiCursorCloudOpenChat,
    async (_event, arg: CursorCloudOpenChatRequest): Promise<CursorCloudOpenChatResult> => {
      const ctx = getCtx();
      requireAppContextServices(ctx, ["agentChatService"] as const);
      return await ctx.agentChatService.openCursorCloudChat({
        cloudAgentId: arg.cloudAgentId,
        laneId: arg.laneId,
        ...(arg.sessionId ? { sessionId: arg.sessionId } : {}),
        ...(arg.modelId ? { modelId: arg.modelId } : {}),
        ...(arg.reasoningEffort !== undefined ? { reasoningEffort: arg.reasoningEffort } : {}),
        ...(arg.fastMode !== undefined ? { fastMode: arg.fastMode } : {}),
        ...(arg.serviceTier !== undefined ? { serviceTier: arg.serviceTier } : {}),
      });
    },
  );

  handle(
    IPC.aiCursorCloudWatchMirror,
    async (_event, arg: CursorCloudWatchMirrorRequest): Promise<void> => {
      const ctx = getCtx();
      requireAppContextServices(ctx, ["agentChatService"] as const);
      ctx.agentChatService.watchCursorCloudMirror({
        sessionId: arg.sessionId,
        watching: arg.watching,
      });
    },
  );

  handle(
    IPC.aiCursorCloudFleet,
    async (_event, arg?: { includeArchived?: boolean; limit?: number }): Promise<CursorCloudFleetResult> => {
      const ctx = getCtx();
      requireAppContextServices(ctx, ["cursorCloudFleetService"] as const);
      return await ctx.cursorCloudFleetService.getFleet(arg);
    },
  );

  handle(
    IPC.aiCursorCloudPullIntoLane,
    async (_event, arg: { agentId: string }): Promise<CursorCloudPullIntoLaneResult> => {
      const ctx = getCtx();
      requireAppContextServices(ctx, ["cursorCloudFleetService"] as const);
      return await ctx.cursorCloudFleetService.pullIntoLane(arg.agentId);
    },
  );

  handle(
    IPC.aiCursorCloudResolveLane,
    async (_event, arg: { agentId: string }): Promise<{ laneId: string; laneName: string; created: boolean }> => {
      const ctx = getCtx();
      requireAppContextServices(ctx, ["cursorCloudFleetService"] as const);
      return await ctx.cursorCloudFleetService.resolveLaneForAgent(arg.agentId);
    },
  );

  handle(
    IPC.aiCursorCloudStopRun,
    async (_event, arg: { agentId: string }): Promise<{ stopped: boolean }> => {
      const ctx = getCtx();
      requireAppContextServices(ctx, ["cursorCloudFleetService"] as const);
      return await ctx.cursorCloudFleetService.stopAgentRun(arg.agentId);
    },
  );

  handle(
    IPC.aiCursorCloudStreamRun,
    async (_event, arg: unknown): Promise<CursorCloudStreamRunResult> => {
      // Subscription is opportunistic: events flow through the existing session
      // IPC channel as soon as the worker bridge is alive. The returned
      // subscriptionId is an opaque correlation token only — it carries no
      // routing semantics and the renderer cannot demultiplex concurrent runs
      // by it.
      const record = (arg ?? {}) as Record<string, unknown>;
      const agentId = typeof record.agentId === "string" ? record.agentId.trim() : "";
      const runId = typeof record.runId === "string" ? record.runId.trim() : "";
      if (!agentId || !runId) {
        throw new Error("Cursor Cloud stream request requires agentId and runId.");
      }
      return { subscriptionId: `cursor-cloud-stream-${agentId}-${runId}` };
    },
  );

  handle(IPC.cloudAgentsList, async (_event, arg: CloudAgentListArgs): Promise<CloudAgentList> => {
    const ctx = getCtx();
    requireAppContextServices(ctx, ["cloudAgentsService"] as const);
    return await ctx.cloudAgentsService.list(arg);
  });
  handle(IPC.cloudAgentsOpen, async (_event, arg: CloudAgentRef): Promise<CloudAgentOpenResult> => {
    const ctx = getCtx();
    requireAppContextServices(ctx, ["cloudAgentsService"] as const);
    return await ctx.cloudAgentsService.open(arg);
  });
  handle(IPC.cloudAgentsStop, async (_event, arg: CloudAgentRef): Promise<{ stopped: true }> => {
    const ctx = getCtx();
    requireAppContextServices(ctx, ["cloudAgentsService"] as const);
    return await ctx.cloudAgentsService.stop(arg);
  });
  handle(IPC.cloudAgentsLaunch, async (_event, arg: CloudAgentLaunchArgs): Promise<CloudAgentOpenResult> => {
    const ctx = getCtx();
    requireAppContextServices(ctx, ["cloudAgentsService"] as const);
    return await ctx.cloudAgentsService.launch(arg);
  });
  handle(IPC.cloudAgentsArchive, async (_event, arg: CloudAgentArchiveArgs): Promise<{ archived: boolean }> => {
    const ctx = getCtx();
    requireAppContextServices(ctx, ["cloudAgentsService"] as const);
    return await ctx.cloudAgentsService.archive(arg);
  });

  const syncStatusReaders = createSyncStatusReaders({
    getLogger: () => getCtx().logger,
    readMachineFromRuntime: localRuntimeConnectionPool
      // The transport budget starts once connect() has returned, so it bounds
      // only the read; the readers' overall cap covers the connect in front of
      // it. See LOCAL_RUNTIME_SYNC_STATUS_READ_TIMEOUT_MS.
      ? (params) => localRuntimeConnectionPool.callSync<SyncRoleSnapshot>(
          "sync.getStatus",
          params,
          { timeoutMs: LOCAL_RUNTIME_SYNC_STATUS_READ_TIMEOUT_MS },
        )
      : null,
    readMachineFromService: async (params) => await (await requireSyncService()).getStatus(params),
  });

  // The account directory refusing to register THIS computer is the state a
  // revoked machine sits in, and the local status read is where the desktop can
  // see it. The observer reports only the edge into a refusal, so a machine that
  // stays revoked for days costs one event and not one per poll tick; the
  // per-code hour below bounds the case the in-process latch cannot see, which
  // is an app or brain restarting inside the refusal.
  const observeMachineRegisterRefusal = createMachineRegisterRefusalObserver((code) => {
    productAnalyticsService?.capture({
      event: "ade_feature_used",
      surface: "desktop",
      properties: {
        feature: "connections",
        action: "machine_register_refused",
        outcome: "failed",
        refusal_code: code,
      },
      projectId: null,
      dedupeKey: `machine_register_refused:${code}`,
      minimumIntervalMs: 60 * 60 * 1_000,
    });
  });

  handle(IPC.syncGetLocalStatus, async (_event, arg?: SyncGetStatusArgs): Promise<SyncRoleSnapshot> => {
    const snapshot = await syncStatusReaders.readMachine(arg);
    observeMachineRegisterRefusal(snapshot);
    return snapshot;
  });

  // This computer only, like getLocalStatus: the check is "can other devices
  // reach the computer you are sitting at", answered by its own brain.
  handle(IPC.syncCheckLocalReachability, async (): Promise<HostReachabilityReport> => {
    if (!localRuntimeConnectionPool) {
      throw new Error(`${BRAND.NAME}'s background service isn't running on this computer. Restart ${BRAND.NAME}, then check again.`);
    }
    return await localRuntimeConnectionPool.callSync<HostReachabilityReport>(
      "sync.checkReachability",
      {},
      { timeoutMs: 30_000 },
    );
  });

  handle(IPC.syncGetStatus, async (event, arg?: SyncGetStatusArgs): Promise<SyncRoleSnapshot> => {
    const rootKey = localRuntimeConnectionPool ? getLocalRuntimeRootForEvent(event) : null;
    return await syncStatusReaders.readProject(rootKey, arg, async (params) => {
      const runtimeStatus = await tryRuntimeSync<SyncRoleSnapshot>(
        event,
        "sync.getStatus",
        params,
        // Same read budget as the machine read: the transport clock starts
        // after the project is registered and connected, so a cold start never
        // spends it, and it expires inside the readers' overall cap.
        (pool, rootPath) => pool.syncStatusForRoot(rootPath, params, {
          timeoutMs: LOCAL_RUNTIME_SYNC_STATUS_READ_TIMEOUT_MS,
        }),
      );
      if (runtimeStatus.handled) return runtimeStatus.result;
      // The in-process service reads an absent `includeTransferReadiness` as
      // "include it", unlike the runtime, so it gets the caller's own values.
      return await callSyncOrBrain<SyncRoleSnapshot>("sync.getStatus", params, (service) =>
        service.getStatus({
          includeTransferReadiness: arg?.includeTransferReadiness,
          forceTransferReadiness: arg?.forceTransferReadiness,
        }),
      );
    });
  });

  handle(IPC.syncRefreshDiscovery, async (event): Promise<SyncRoleSnapshot> => {
    const runtimeStatus = await tryRuntimeSync<SyncRoleSnapshot>(
      event,
      "sync.refreshDiscovery",
      {},
      (pool, rootPath) => pool.refreshSyncDiscoveryForRoot(rootPath),
    );
    if (runtimeStatus.handled) return runtimeStatus.result;
    return await callSyncOrBrain<SyncRoleSnapshot>("sync.refreshDiscovery", {}, (service) =>
      service.refreshDiscovery(),
    );
  });

  handle(IPC.syncListDevices, async (event): Promise<SyncDeviceRuntimeState[]> => {
    const runtimeDevices = await tryRuntimeSync<SyncDeviceRuntimeState[]>(
      event,
      "sync.listDevices",
      {},
      (pool, rootPath) => pool.syncDevicesForRoot(rootPath),
    );
    if (runtimeDevices.handled) return runtimeDevices.result;
    return await callSyncOrBrain<SyncDeviceRuntimeState[]>("sync.listDevices", {}, (service) =>
      service.listDevices(),
    );
  });

  handle(
    IPC.syncUpdateLocalDevice,
    async (
      event,
      arg: { name?: string; deviceType?: SyncPeerDeviceType },
    ): Promise<SyncDeviceRecord> => {
      const params = {
        name: typeof arg?.name === "string" ? arg.name : undefined,
        deviceType: arg?.deviceType,
      };
      const runtimeDevice = await tryRuntimeSync<SyncDeviceRecord>(
        event,
        "sync.updateLocalDevice",
        params,
        (pool, rootPath) => pool.updateSyncLocalDeviceForRoot(rootPath, params),
      );
      if (runtimeDevice.handled) return runtimeDevice.result;
      return await callSyncOrBrain<SyncDeviceRecord>("sync.updateLocalDevice", params, (service) =>
        service.updateLocalDevice(params),
      );
    },
  );

  handle(
    IPC.syncConnectToBrain,
    async (event, arg: SyncDesktopConnectionDraft): Promise<SyncRoleSnapshot> => {
      const params = (arg ?? {}) as unknown as Record<string, unknown>;
      const runtimeStatus = await tryRuntimeSync<SyncRoleSnapshot>(
        event,
        "sync.connectToBrain",
        params,
        (pool, rootPath) => pool.callSyncForRoot<SyncRoleSnapshot>(
          rootPath,
          "sync.connectToBrain",
          params,
        ),
      );
      if (runtimeStatus.handled) return runtimeStatus.result;
      return await (await requireSyncService()).connectToBrain(arg);
    },
  );

  handle(IPC.syncDisconnectFromBrain, async (event): Promise<SyncRoleSnapshot> => {
    // Disconnect acts on the project this window shows, and on no other, and it
    // never boots one. With no such project there is nothing to act on, so it
    // fails closed: no unscoped runtime call (the brain refuses those), and no
    // in-process sync service, since that can select and boot a project of its own.
    const rootPath = localRuntimeConnectionPool ? getLocalRuntimeRootForEvent(event) : null;
    if (!localRuntimeConnectionPool || !rootPath) {
      throw new Error("This project isn't loaded yet. Open it and try again.");
    }
    try {
      return await localRuntimeConnectionPool.callSyncForRoot<SyncRoleSnapshot>(
        rootPath,
        "sync.disconnectFromBrain",
      );
    } catch (error) {
      if (isSyncServiceUnavailableError(error)) {
        throw new Error("This project isn't loaded yet. Open it and try again.");
      }
      throw error;
    }
  });

  handle(IPC.syncForgetDevice, async (event, arg: { deviceId: string }): Promise<SyncRoleSnapshot> => {
    const deviceId = typeof arg?.deviceId === "string" ? arg.deviceId : "";
    const runtimeStatus = await tryRuntimeSync<SyncRoleSnapshot>(
      event,
      "sync.forgetDevice",
      { deviceId },
      (pool, rootPath) => pool.forgetSyncDeviceForRoot(rootPath, deviceId),
    );
    if (runtimeStatus.handled) return runtimeStatus.result;
    return await callSyncOrBrain<SyncRoleSnapshot>("sync.forgetDevice", { deviceId }, (service) =>
      service.forgetDevice(deviceId),
    );
  });

  handle(IPC.syncGetTransferReadiness, async (event): Promise<SyncTransferReadiness> => {
    const runtimeReadiness = await tryRuntimeSync<SyncTransferReadiness>(
      event,
      "sync.getTransferReadiness",
      {},
      (pool, rootPath) => pool.callSyncForRoot<SyncTransferReadiness>(rootPath, "sync.getTransferReadiness"),
    );
    if (runtimeReadiness.handled) return runtimeReadiness.result;
    return await callSyncOrBrain<SyncTransferReadiness>(
      "sync.getTransferReadiness",
      {},
      (service) => service.getTransferReadiness(),
    );
  });

  handle(IPC.syncTransferBrainToLocal, async (event): Promise<SyncRoleSnapshot> => {
    const runtimeStatus = await tryRuntimeSync<SyncRoleSnapshot>(
      event,
      "sync.transferBrainToLocal",
      {},
      (pool, rootPath) => pool.callSyncForRoot<SyncRoleSnapshot>(rootPath, "sync.transferBrainToLocal"),
    );
    if (runtimeStatus.handled) return runtimeStatus.result;
    return await (await requireSyncService()).transferBrainToLocal();
  });

  handle(IPC.syncGetPin, async (event): Promise<{ pin: string | null }> => {
    const runtimePin = await tryRuntimeSync<{ pin: string | null }>(
      event,
      "sync.getPin",
      {},
      (pool, rootPath) => pool.syncPinForRoot(rootPath),
    );
    if (runtimePin.handled) return runtimePin.result;
    return await callSyncOrBrain<{ pin: string | null }>("sync.getPin", {}, (service) => ({
      pin: service.getPin(),
    }));
  });

  handle(IPC.syncSetPin, async (event, pin: string): Promise<SyncRoleSnapshot> => {
    const normalizedPin = typeof pin === "string" ? pin : "";
    const runtimeStatus = await tryRuntimeSync<SyncRoleSnapshot>(
      event,
      "sync.setPin",
      { pin: normalizedPin },
      (pool, rootPath) => pool.setSyncPinForRoot(rootPath, normalizedPin),
    );
    if (runtimeStatus.handled) return runtimeStatus.result;
    return await callSyncOrBrain<SyncRoleSnapshot>("sync.setPin", { pin: normalizedPin }, (service) =>
      service.setPin(normalizedPin),
    );
  });

  handle(IPC.syncGeneratePin, async (event): Promise<SyncRoleSnapshot> => {
    const runtimeStatus = await tryRuntimeSync<SyncRoleSnapshot>(
      event,
      "sync.generatePin",
      {},
      (pool, rootPath) => pool.generateSyncPinForRoot(rootPath),
    );
    if (runtimeStatus.handled) return runtimeStatus.result;
    return await callSyncOrBrain<SyncRoleSnapshot>("sync.generatePin", {}, (service) =>
      service.generatePin(),
    );
  });

  handle(IPC.syncClearPin, async (event): Promise<SyncRoleSnapshot> => {
    const runtimeStatus = await tryRuntimeSync<SyncRoleSnapshot>(
      event,
      "sync.clearPin",
      {},
      (pool, rootPath) => pool.clearSyncPinForRoot(rootPath),
    );
    if (runtimeStatus.handled) return runtimeStatus.result;
    return await callSyncOrBrain<SyncRoleSnapshot>("sync.clearPin", {}, (service) =>
      service.clearPin(),
    );
  });

  handle(IPC.syncGetRuntimeName, async (event): Promise<{ runtimeName: string | null }> => {
    const runtimeName = await tryRuntimeSync<{ runtimeName: string | null }>(
      event,
      "sync.getRuntimeName",
      {},
      (pool, rootPath) => pool.syncRuntimeNameForRoot(rootPath),
    );
    if (runtimeName.handled) return runtimeName.result;
    return await callSyncOrBrain<{ runtimeName: string | null }>(
      "sync.getRuntimeName",
      {},
      (service) => ({ runtimeName: service.getRuntimeName() }),
    );
  });

  handle(IPC.syncSetRuntimeName, async (event, name: string): Promise<SyncRoleSnapshot> => {
    const normalizedName = typeof name === "string" ? name : "";
    const runtimeStatus = await tryRuntimeSync<SyncRoleSnapshot>(
      event,
      "sync.setRuntimeName",
      { name: normalizedName },
      (pool, rootPath) => pool.setSyncRuntimeNameForRoot(rootPath, normalizedName),
    );
    if (runtimeStatus.handled) return runtimeStatus.result;
    return await callSyncOrBrain<SyncRoleSnapshot>(
      "sync.setRuntimeName",
      { name: normalizedName },
      (service) => service.setRuntimeName(normalizedName),
    );
  });

  handle(IPC.syncClearRuntimeName, async (event): Promise<SyncRoleSnapshot> => {
    const runtimeStatus = await tryRuntimeSync<SyncRoleSnapshot>(
      event,
      "sync.clearRuntimeName",
      {},
      (pool, rootPath) => pool.clearSyncRuntimeNameForRoot(rootPath),
    );
    if (runtimeStatus.handled) return runtimeStatus.result;
    return await callSyncOrBrain<SyncRoleSnapshot>("sync.clearRuntimeName", {}, (service) =>
      service.clearRuntimeName(),
    );
  });

  handle(
    IPC.syncSetActiveLanePresence,
    async (event, arg: { laneIds?: string[] | null }): Promise<void> => {
      const laneIds = Array.isArray(arg?.laneIds) ? arg.laneIds : [];
      const runtimeResult = await tryRuntimeSync<{ ok: true }>(
        event,
        "sync.setActiveLanePresence",
        { laneIds },
        async (pool, rootPath) => {
          await pool.callSyncForRoot(rootPath, "sync.setActiveLanePresence", { laneIds });
          return { ok: true };
        },
      );
      if (runtimeResult.handled) {
        return;
      }
      await callSyncOrBrain<unknown>(
        "sync.setActiveLanePresence",
        { laneIds },
        async (service) => {
          await service.setActiveLanePresence(laneIds);
          return null;
        },
      );
    },
  );

  handle(IPC.syncGetCloudRelayStatus, async (event): Promise<SyncCloudRelayStatus> => {
    const runtimeResult = await tryRuntimeSync<SyncCloudRelayStatus>(
      event,
      "sync.getCloudRelayStatus",
      {},
      (pool, rootPath) => pool.syncCloudRelayStatusForRoot(rootPath),
    );
    if (runtimeResult.handled) return runtimeResult.result;
    return await callSyncOrBrain<SyncCloudRelayStatus>("sync.getCloudRelayStatus", {}, (service) =>
      service.getCloudRelayStatus(),
    );
  });

  handle(IPC.agentToolsDetect, async (): Promise<AgentTool[]> => {
    const ctx = getCtx();
    requireAppContextServices(ctx, ["agentToolsService"] as const);
    return ctx.agentToolsService.detect();
  });

  handle(IPC.adeCliGetStatus, async () => {
    const ctx = getCtx();
    return ctx.adeCliService.getStatus();
  });

  handle(IPC.adeCliInstallForUser, async () => {
    const ctx = getCtx();
    return ctx.adeCliService.installForUser();
  });

  handle(IPC.devToolsDetect, async (_event: unknown, arg?: { force?: boolean }) => {
    const ctx = getCtx();
    if (!ctx.devToolsService) {
      const result: DevToolsCheckResult = {
        platform: process.platform,
        tools: [
          {
            id: "git",
            label: "Git",
            command: "git",
            installed: false,
            detectedPath: null,
            detectedVersion: null,
            required: true,
          },
        ],
      };
      return result;
    }
    return ctx.devToolsService.detect(arg?.force);
  });

  handle(IPC.onboardingGetStatus, async (): Promise<OnboardingStatus> => {
    const ctx = getCtx();
    if (!ctx.onboardingService) {
      return { completedAt: null, dismissedAt: null };
    }
    return ctx.onboardingService.getStatus();
  });

  handle(IPC.onboardingDetectDefaults, async (): Promise<OnboardingDetectionResult> => {
    const ctx = getCtx();
    if (!ctx.onboardingService) {
      return {
        projectTypes: [],
        indicators: [],
        suggestedConfig: {
          version: 1,
          testSuites: [],
          laneOverlayPolicies: [],
          automations: []
        },
        suggestedWorkflows: []
      };
    }
    return await ctx.onboardingService.detectDefaults();
  });

  handle(IPC.onboardingSetDismissed, async (_event, arg: { dismissed: boolean }): Promise<OnboardingStatus> => {
    const ctx = getCtx();
    if (!ctx.onboardingService) {
      return { completedAt: null, dismissedAt: arg.dismissed ? new Date().toISOString() : null };
    }
    return ctx.onboardingService.setDismissed(arg.dismissed);
  });

  handle(IPC.onboardingComplete, async (): Promise<OnboardingStatus> => {
    const ctx = getCtx();
    if (!ctx.onboardingService) {
      return { completedAt: null, dismissedAt: null };
    }
    return ctx.onboardingService.complete();
  });

  const ensureAutomationContext = (): AppContextWith<"automationService"> => {
    const ctx = getCtx();
    requireAppContextServices(ctx, ["automationService"] as const);
    return ctx;
  };

  const ensureAutomationPlannerContext = (): AppContextWith<"automationPlannerService"> => {
    const ctx = getCtx();
    requireAppContextServices(ctx, ["automationPlannerService"] as const);
    return ctx;
  };

  handle(IPC.automationsList, async (): Promise<AutomationRuleSummary[]> => {
    const ctx = ensureAutomationContext();
    return ctx.automationService.list();
  });

  handle(IPC.automationsToggle, async (_event, arg: { id: string; enabled: boolean }): Promise<AutomationRuleSummary[]> => {
    const ctx = ensureAutomationContext();
    return ctx.automationService.toggle({ id: arg?.id ?? "", enabled: Boolean(arg?.enabled) });
  });

  handle(IPC.automationsDeleteRule, async (_event, arg: { id: string }): Promise<AutomationRuleSummary[]> => {
    const ctx = ensureAutomationContext();
    return ctx.automationService.deleteRule({ id: arg?.id ?? "" });
  });

  handle(IPC.automationsTriggerManually, async (_event, arg: AutomationManualTriggerRequest): Promise<AutomationRun> => {
    const ctx = ensureAutomationContext();
    return await ctx.automationService.triggerManually({
      id: arg?.id ?? "",
      laneId: arg?.laneId ?? null,
      reviewProfileOverride: arg?.reviewProfileOverride ?? null,
      verboseTrace: Boolean(arg?.verboseTrace),
      dryRun: Boolean(arg?.dryRun),
    });
  });

  handle(IPC.automationsPlanTest, async (_event, arg: AutomationTestRequest): Promise<AutomationTestPlan> => {
    const ctx = ensureAutomationContext();
    return await ctx.automationService.planTest(arg);
  });

  handle(IPC.automationsRunTest, async (_event, arg: AutomationTestRequest): Promise<AutomationRun> => {
    const ctx = ensureAutomationContext();
    const mode = arg?.mode === "live" ? "live" : "safe";
    try {
      const run = await ctx.automationService.runTest(arg);
      captureAutomationTestAnalytics({ analytics: productAnalyticsService, surface: "desktop", mode, outcome: "completed" });
      return run;
    } catch (error) {
      captureAutomationTestAnalytics({ analytics: productAnalyticsService, surface: "desktop", mode, outcome: "failed" });
      throw error;
    }
  });

  handle(IPC.automationsCleanUpTestRun, async (_event, arg: { runId: string }): Promise<AutomationTestCleanupResult> => {
    const ctx = ensureAutomationContext();
    return await ctx.automationService.cleanUpTestRun({ runId: arg?.runId ?? "" });
  });

  handle(IPC.automationsGetHistory, async (_event, arg: { id: string; limit?: number }): Promise<AutomationRun[]> => {
    const ctx = ensureAutomationContext();
    return ctx.automationService.getHistory({ id: arg?.id ?? "", limit: arg?.limit });
  });

  handle(IPC.automationsListRuns, async (_event, arg: AutomationRunListArgs = {}): Promise<AutomationRun[]> => {
    const ctx = ensureAutomationContext();
    return ctx.automationService.listRuns(arg);
  });

  handle(IPC.automationsGetRunDetail, async (_event, arg: { runId: string }): Promise<AutomationRunDetail | null> => {
    const ctx = ensureAutomationContext();
    return ctx.automationService.getRunDetail({ runId: arg?.runId ?? "" });
  });

  handle(IPC.automationsGetIngressStatus, async (): Promise<AutomationIngressStatus> => {
    const ctx = ensureAutomationContext();
    return ctx.automationService.getIngressStatus();
  });

  handle(IPC.automationsGetCapabilities, async (): Promise<AutomationCapabilities> => {
    const ctx = ensureAutomationContext();
    return ctx.automationService.getCapabilities();
  });

  handle(IPC.automationsRefreshWebhookGatewayStatus, async (): Promise<AutomationIngressStatus["webhookGateway"]> => {
    const ctx = ensureAutomationContext();
    return await ctx.automationService.refreshWebhookGatewayStatus();
  });

  handle(IPC.automationsSetWebhookGatewayPublicUrl, async (_event, arg: { publicUrl?: string | null } | undefined): Promise<AutomationIngressStatus["webhookGateway"]> => {
    const ctx = ensureAutomationContext();
    return await ctx.automationService.setWebhookGatewayPublicUrl(arg ?? {});
  });

  handle(IPC.automationsListIngressEvents, async (_event, arg: { limit?: number } | undefined): Promise<AutomationIngressEventRecord[]> => {
    const ctx = ensureAutomationContext();
    return ctx.automationService.listIngressEvents(arg?.limit);
  });

  handle(IPC.automationsParseNaturalLanguage, async (_event, arg: AutomationParseNaturalLanguageRequest): Promise<AutomationParseNaturalLanguageResult> => {
    const ctx = ensureAutomationPlannerContext();
    return await ctx.automationPlannerService.parseNaturalLanguage(arg);
  });

  handle(IPC.automationsValidateDraft, async (_event, arg: AutomationValidateDraftRequest): Promise<AutomationValidateDraftResult> => {
    const ctx = ensureAutomationPlannerContext();
    return ctx.automationPlannerService.validateDraft(arg);
  });

  handle(IPC.automationsSaveDraft, async (_event, arg: AutomationSaveDraftRequest): Promise<AutomationSaveDraftResult> => {
    const ctx = ensureAutomationPlannerContext();
    return ctx.automationPlannerService.saveDraft(arg);
  });

  handle(IPC.automationsSimulate, async (_event, arg: AutomationSimulateRequest): Promise<AutomationSimulateResult> => {
    const ctx = ensureAutomationPlannerContext();
    return ctx.automationPlannerService.simulate(arg);
  });

  handle(IPC.automationsListScheduledCleanups, async (): Promise<AutomationScheduledCleanup[]> => {
    const ctx = ensureAutomationContext();
    return ctx.automationService.listScheduledCleanups();
  });

  handle(IPC.automationsCancelScheduledCleanup, async (_event, arg: { id: string }): Promise<boolean> => {
    const ctx = ensureAutomationContext();
    return ctx.automationService.cancelScheduledCleanup(arg.id);
  });

  const ensureLinearIngressContext = (): AppContextWith<"linearIngressService"> => {
    const ctx = getCtx();
    requireAppContextServices(ctx, ["linearIngressService"] as const);
    return ctx;
  };

  handle(IPC.automationsLinearIngressGetStatus, async (): Promise<LinearIngressStatus> => {
    const ctx = ensureLinearIngressContext();
    return ctx.linearIngressService.getStatus();
  });

  handle(IPC.automationsLinearIngressSetup, async (): Promise<LinearIngressStatus> => {
    const ctx = ensureLinearIngressContext();
    return ctx.linearIngressService.setup();
  });

  handle(IPC.automationsLinearIngressTeardown, async (): Promise<LinearIngressStatus> => {
    const ctx = ensureLinearIngressContext();
    return ctx.linearIngressService.teardown();
  });

  handle(IPC.automationsLinearIngressPollNow, async (): Promise<LinearIngressStatus> => {
    const ctx = ensureLinearIngressContext();
    await ctx.linearIngressService.pollNow();
    return ctx.linearIngressService.getStatus();
  });

  const requireWebhookIngress = () => {
    const service = getCtx().automationIngressService;
    if (!service) throw new Error("Automation ingress service is not available.");
    return service.webhooks;
  };
  handle(IPC.automationsWebhookList, async () => {
    const ctx = getCtx();
    if (!ctx.automationService) return [];
    const webhooks = requireWebhookIngress();
    return await listWebhookAutomations({
      rules: ctx.automationService.list(),
      webhooks,
      projectSecrets: ctx.projectSecretService,
    });
  });
  handle(IPC.automationsWebhookCreateEndpoint, async (_event, arg?: { label?: string | null }) => {
    const endpoint = await requireWebhookIngress().createEndpoint(arg ?? {});
    captureWebhookUrlCreatedAnalytics({ analytics: productAnalyticsService, surface: "desktop" });
    return endpoint;
  });
  handle(IPC.automationsWebhookGetEndpoint, async (_event, arg: { hookId: string }) =>
    requireWebhookIngress().getEndpoint(arg));
  handle(IPC.automationsWebhookRotateEndpoint, async (_event, arg: { hookId: string }) =>
    requireWebhookIngress().rotateEndpoint(arg));
  handle(IPC.automationsWebhookListDeliveries, async (_event, arg: { hookId: string; limit?: number }) =>
    requireWebhookIngress().listDeliveries(arg));
  handle(IPC.automationsWebhookGetDelivery, async (_event, arg: { id: string }) =>
    requireWebhookIngress().getDelivery(arg));
  handle(IPC.automationsWebhookReplayDelivery, async (_event, arg: { id: string }) =>
    requireWebhookIngress().replayDelivery(arg));
  handle(IPC.automationsWebhookSendTest, async (_event, arg: AutomationWebhookTestRequest & { config?: AutomationWebhookTriggerConfig | null }) =>
    requireWebhookIngress().sendTest(arg));

  handle(IPC.adeActionsListRegistry, async (): Promise<AdeActionRegistryEntry[]> => {
    const ctx = getCtx();
    const services = getAdeActionDomainServices(ctx as unknown as AdeRuntime);
    const entries: AdeActionRegistryEntry[] = [];
    for (const domain of Object.keys(ADE_ACTION_ALLOWLIST) as Array<keyof typeof ADE_ACTION_ALLOWLIST>) {
      const service = services[domain];
      if (!service) continue;
      const actionNames = listAllowedAdeActionNames(domain, service as Record<string, unknown>);
      if (actionNames.length === 0) continue;
      entries.push({
        domain,
        actions: actionNames.map((name) => ({ name })),
      });
    }
    entries.sort((a, b) => a.domain.localeCompare(b.domain));
    return entries;
  });

  const normalizeExternalSessionListArgs = (arg: unknown): ExternalSessionListArgs => {
    const record = isRecord(arg) ? arg as Record<string, unknown> : {};
    return {
      ...(Array.isArray(record.providers) ? { providers: record.providers as ExternalSessionListArgs["providers"] } : {}),
      ...(typeof record.laneId === "string" || record.laneId === null ? { laneId: record.laneId } : {}),
      ...(typeof record.cwd === "string" || record.cwd === null ? { cwd: record.cwd } : {}),
      ...(record.scope === "all" || record.scope === "project" ? { scope: record.scope } : {}),
      ...(typeof record.limit === "number" ? { limit: record.limit } : {}),
      ...(typeof record.sessionId === "string" || record.sessionId === null ? { sessionId: record.sessionId } : {}),
    };
  };

  const normalizeExternalSessionImportArgs = (arg: unknown): ExternalSessionImportArgs => {
    if (!isRecord(arg)) throw new Error("external session import expects an object payload.");
    const record = arg as Record<string, unknown>;
    const { provider, target, mode } = record;
    if (!isExternalSessionProvider(provider)) {
      throw new Error("external session import provider is invalid.");
    }
    if (target !== "cli" && target !== "chat") throw new Error("external session import target must be cli or chat.");
    if (mode !== "resume" && mode !== "fork") throw new Error("external session import mode must be resume or fork.");
    if (typeof record.sessionId !== "string") throw new Error("external session import sessionId must be a string.");
    if (typeof record.laneId !== "string") throw new Error("external session import laneId must be a string.");
    return {
      provider,
      sessionId: record.sessionId,
      laneId: record.laneId,
      target,
      mode,
      ...(typeof record.model === "string" ? { model: record.model } : {}),
      ...(typeof record.reasoningEffort === "string" ? { reasoningEffort: record.reasoningEffort } : {}),
      ...(typeof record.fastMode === "boolean" ? { fastMode: record.fastMode } : {}),
      ...(typeof record.permissionMode === "string" ? { permissionMode: record.permissionMode } : {}),
      ...(typeof record.accountId === "string" ? { accountId: record.accountId } : {}),
    };
  };

  handle(IPC.externalSessionsList, async (_event, arg: unknown): Promise<ExternalSessionSummary[]> => {
    const ctx = getCtx();
    requireAppContextServices(ctx, ["externalSessionsService"]);
    return ctx.externalSessionsService.list(normalizeExternalSessionListArgs(arg));
  });

  handle(IPC.externalSessionsImport, async (_event, arg: unknown): Promise<ExternalSessionImportResult> => {
    const ctx = getCtx();
    requireAppContextServices(ctx, ["externalSessionsService"]);
    return ctx.externalSessionsService.importExternalSession(normalizeExternalSessionImportArgs(arg));
  });

  handle(IPC.externalSessionsGetDetail, async (_event, arg: unknown): Promise<ExternalSessionDetail> => {
    const ctx = getCtx();
    requireAppContextServices(ctx, ["externalSessionsService"]);
    return ctx.externalSessionsService.getDetail(normalizeExternalSessionDetailArgs(arg));
  });

  const detailWatchCleanupSenders = new Set<number>();

  handle(IPC.externalSessionsWatchDetail, async (event, arg: unknown): Promise<ExternalSessionDetail> => {
    const record = arg && typeof arg === "object" ? arg as Record<string, unknown> : {};
    const watchId = typeof record.watchId === "string" ? record.watchId.trim() : "";
    if (!watchId) throw new Error("external session detail watchId must be a string.");
    const args = normalizeExternalSessionDetailArgs(arg);
    // The watch reads this computer's provider stores, so it needs no project
    // runtime. A runtime-backed project has no local external sessions
    // service; read the same stores directly instead of refusing.
    const externalSessionsService = getCtx().externalSessionsService;
    const loadDetail = externalSessionsService
      ? (detailArgs: ExternalSessionDetailArgs) => externalSessionsService.getDetail(detailArgs)
      : (detailArgs: ExternalSessionDetailArgs) => loadExternalSessionDetail(detailArgs);
    const sender = event.sender;
    const senderId = sender.id;
    if (!detailWatchCleanupSenders.has(senderId)) {
      detailWatchCleanupSenders.add(senderId);
      sender.once("destroyed", () => {
        detailWatchCleanupSenders.delete(senderId);
        stopExternalSessionDetailWatchesForSender(senderId);
      });
    }
    return startExternalSessionDetailWatch({
      senderId,
      watchId,
      provider: args.provider,
      sessionId: args.sessionId,
      loadDetail,
      onUpdate: (detail) => {
        if (sender.isDestroyed()) return;
        const payload: ExternalSessionDetailUpdatedEvent = { watchId, detail };
        sender.send(IPC.externalSessionsDetailUpdated, payload);
      },
    });
  });

  handle(IPC.externalSessionsUnwatchDetail, async (event, arg: unknown): Promise<{ ok: true }> => {
    const record = arg && typeof arg === "object" ? arg as Record<string, unknown> : {};
    const watchId = typeof record.watchId === "string" ? record.watchId.trim() : "";
    if (!watchId) throw new Error("external session detail watchId must be a string.");
    stopExternalSessionDetailWatch(event.sender.id, watchId);
    return { ok: true };
  });


  // ── Provider accounts ("instances") IPC ──────────────────────
  /*
   * No `requireAppContextServices` and no runtime field: the registry is a JSON
   * file beside `projects.json` in this machine's ADE home, so the store is
   * resolved from the environment the same way in the desktop main process, the
   * daemon action domain and the CLI. Wiring it through the service graph would
   * only add a way for one surface to see a different file than another.
   */
  const providerInstanceArgs = (arg: unknown): Record<string, unknown> =>
    arg && typeof arg === "object" && !Array.isArray(arg) ? arg as Record<string, unknown> : {};

  const providerInstanceId = (arg: unknown): string => {
    const value = providerInstanceArgs(arg).id;
    const id = typeof value === "string" ? value.trim() : "";
    if (!id) throw new Error("A provider account id is required.");
    return id;
  };

  /** A sign-in field that must arrive as a string; a coerced value never reaches the PTY. */
  const providerLoginString = (value: unknown, label: string): string => {
    if (typeof value !== "string") throw new Error(`A provider sign-in ${label} is required.`);
    return value;
  };

  const providerInstanceProvider = (value: unknown): ProviderInstanceProvider => {
    if (!isProviderInstanceProvider(value)) {
      throw new Error("A provider account provider must be \"claude\" or \"codex\".");
    }
    return value;
  };

  handle(IPC.providerInstancesList, async (_event, arg: unknown): Promise<ProviderInstance[]> => {
    const provider = providerInstanceArgs(arg).provider;
    return getMachineProviderInstanceStore().list(
      provider == null ? undefined : providerInstanceProvider(provider),
    );
  });

  // The desktop UI's own entry point for provider-account analytics; see
  // `providerAccountAnalyticsCapture` for why the capture lives here.
  const captureProviderAccount = providerAccountAnalyticsCapture(productAnalyticsService, "desktop");

  handle(IPC.providerInstancesCreate, async (_event, arg: unknown): Promise<ProviderInstanceCreateResult> => {
    const record = providerInstanceArgs(arg);
    const result = getMachineProviderInstanceStore().create({
      provider: record.provider,
      label: record.label,
      accentColor: record.accentColor,
    });
    captureProviderAccount("account_created", "completed", result.instance.provider);
    return result;
  });

  handle(IPC.providerInstancesRemove, async (_event, arg: unknown): Promise<ProviderInstanceRemoveResult> => {
    const store = getMachineProviderInstanceStore();
    const id = providerInstanceId(arg);
    // Read the provider before the removal: afterwards the record is gone.
    const provider = store.get(id)?.provider;
    const result = await removeProviderAccount(id);
    captureProviderAccount("account_removed", "completed", provider);
    return result;
  });

  handle(IPC.providerInstancesSetDefault, async (_event, arg: unknown): Promise<ProviderInstance> => {
    const instance = getMachineProviderInstanceStore().setDefault(providerInstanceId(arg));
    captureProviderAccount("default_selected", "completed", instance.provider);
    return instance;
  });

  handle(IPC.providerInstancesSetAccent, async (_event, arg: unknown): Promise<ProviderInstance> => {
    const raw = providerInstanceArgs(arg).accentColor;
    // `undefined` and `null` both mean "clear it": a renderer that omits the
    // field is asking for the same thing as one that sends null, and the store
    // only accepts `string | null`.
    const accentColor = typeof raw === "string" ? raw : null;
    return getMachineProviderInstanceStore().setAccent(providerInstanceId(arg), accentColor);
  });

  handle(IPC.providerInstancesSignOut, async (_event, arg: unknown): Promise<ProviderInstance | null> => {
    const instance = await signOutProviderAccount(providerInstanceId(arg), getCtx().usageTrackingService);
    captureProviderAccount("account_signed_out", "completed", instance?.provider);
    return instance;
  });

  handle(IPC.providerInstancesDismissReplaced, async (_event, arg: unknown): Promise<ProviderInstance> => {
    return getMachineProviderInstanceStore().dismissReplaced(providerInstanceId(arg));
  });

  handle(IPC.providerInstancesLoginStart, async (_event, arg: unknown): Promise<ProviderLoginStatus> => {
    return getMachineProviderLoginRunner().start(providerInstanceId(arg), {
      deviceAuth: providerInstanceArgs(arg).deviceAuth === true,
    });
  });

  handle(IPC.providerInstancesLoginStatus, async (_event, arg: unknown): Promise<ProviderLoginStatus> => {
    // A sign-in that succeeded already dropped that provider's cached answers,
    // its signed-out mark included (the runner's `verify`).
    return getMachineProviderLoginRunner().status(providerLoginString(providerInstanceArgs(arg).loginId, "id"));
  });

  handle(IPC.providerInstancesLoginSubmitCode, async (_event, arg: unknown): Promise<ProviderLoginStatus> => {
    const args = providerInstanceArgs(arg);
    return getMachineProviderLoginRunner().submitCode(
      providerLoginString(args.loginId, "id"),
      providerLoginString(args.code, "code"),
    );
  });

  handle(IPC.providerInstancesLoginCancel, async (_event, arg: unknown): Promise<ProviderLoginStatus> => {
    return getMachineProviderLoginRunner().cancel(providerLoginString(providerInstanceArgs(arg).loginId, "id"));
  });

  handle(IPC.providerInstancesGetSettings, async (_event, arg: unknown): Promise<ProviderInstanceSettings> => {
    return getMachineProviderInstanceStore()
      .getProviderSettings(providerInstanceProvider(providerInstanceArgs(arg).provider));
  });

  handle(IPC.providerInstancesSetSettings, async (_event, arg: unknown): Promise<ProviderInstanceSettings> => {
    const record = providerInstanceArgs(arg);
    const settings = record.settings && typeof record.settings === "object" && !Array.isArray(record.settings)
      ? record.settings as ProviderInstanceSettingsPatch
      : {};
    const provider = providerInstanceProvider(record.provider);
    // An account card's compaction setting targets that account, as the runtime action does.
    const instanceId = typeof record.instanceId === "string" ? record.instanceId : undefined;
    const result = getMachineProviderInstanceStore().setProviderSettings(provider, settings, instanceId);
    captureProviderAccountSettingsChange(captureProviderAccount, { settings, provider, instanceId });
    return result;
  });

  handle(IPC.providerInstancesLoginCommand, async (_event, arg: unknown): Promise<ProviderInstanceLoginCommand> => {
    return getMachineProviderInstanceStore().loginCommand(providerInstanceId(arg));
  });

  handle(IPC.providerInstancesRefresh, async (_event, arg: unknown): Promise<ProviderInstance[]> => {
    const args = providerInstanceArgs(arg);
    const provider = args.provider == null ? undefined : providerInstanceProvider(args.provider);
    const instanceId = typeof args.instanceId === "string" ? args.instanceId : undefined;
    return refreshProviderAccounts({ provider, instanceId }, getCtx().usageTrackingService);
  });


  // ── Usage tracking + budget cap IPC ──────────────────────────
  /**
   * Opportunistic account-wide usage refresh over the already-paired transport.
   *
   * Declared here but assigned far below, where the account bridge it needs is
   * built. The handler reads it through a null check rather than relying on the
   * declaration order: everything in this function runs before any IPC call
   * arrives, but a fetcher that is merely "usually assigned by then" is not a
   * property worth depending on.
   */
  let accountRollupFetcher: AccountRollupFetcher | null = null;

  /**
   * A project scope the brain has already booted, for machine-level usage reads.
   *
   * The brain polls provider quota once per machine (see
   * `attachSharedUsageTrackingScope`) and exposes it through the per-project
   * `usage` action domain. A window with no local project binding — Welcome,
   * Hub/Account, a remote-machine tab — has no runtime route of its own, so it
   * borrows any booted scope for *machine* facts (quota, machine/account stats).
   *
   * Project-scoped stats are not a machine fact: borrowing would show another
   * window's repository as "This project". Those reads stay on the dormant
   * tracker, which has no project root and therefore an empty project slice.
   *
   * Null when no project is open. The in-process dormant tracker is the
   * fallback producer for exactly that case, which is also when it is running.
   */
  const callBootedUsageAction = async (
    action: "getAdeUsageStats" | "getUsageSnapshot" | "forceRefresh" | "refreshHistory" | "noteQuotaDemand",
    args: Record<string, unknown> = {},
  ): Promise<{ handled: true; result: unknown } | { handled: false }> => {
    if (!localRuntimeConnectionPool) return { handled: false };
    const rootPath = bootedUsageScopeRoot(getResourceUsageContexts?.() ?? []);
    if (!rootPath) return { handled: false };
    try {
      const response = await localRuntimeConnectionPool.callActionForRoot(rootPath, {
        domain: "usage",
        action,
        args,
      });
      return { handled: true, result: response.result };
    } catch (error) {
      // The brain is the source of truth while it is reachable; when it is not,
      // an unbound window falling back to its own cached tracker is strictly
      // better than an error toast on the Welcome screen.
      getCtx().logger.debug("usage.machine_action_failed", {
        action,
        error: getErrorMessage(error),
      });
      return { handled: false };
    }
  };

  const callMachineUsageSnapshot = async (
    action: "getUsageSnapshot" | "forceRefresh" | "refreshHistory" | "noteQuotaDemand",
  ): Promise<{ handled: true; result: UsageSnapshot } | { handled: false }> => {
    const machine = await callBootedUsageAction(action);
    if (!machine.handled || !isUsageSnapshot(machine.result)) return { handled: false };
    return { handled: true, result: machine.result };
  };

  const callMachineUsageStats = async (
    args: Record<string, unknown>,
  ): Promise<{ handled: true; result: AdeUsageStats } | { handled: false }> => {
    const machine = await callBootedUsageAction("getAdeUsageStats", args);
    if (!machine.handled || !isRecord(machine.result)) return { handled: false };
    return { handled: true, result: machine.result as AdeUsageStats };
  };

  handle(IPC.usageGetAdeStats, async (_event, arg: GetAdeUsageStatsArgs | undefined): Promise<AdeUsageStats | null> => {
    const ctx = getCtx();
    if (arg != null && !isRecord(arg)) throw new Error("usage stats expects an object payload.");
    if (arg?.preset != null && !isAdeUsageRangePreset(arg.preset)) {
      throw new Error("usage stats preset must be today, 7d, 30d, year, or all.");
    }
    if (arg?.scope != null && !isAdeUsageScope(arg.scope)) {
      throw new Error("usage stats scope must be machine or project.");
    }
    if (arg?.since != null && Number.isNaN(Date.parse(arg.since))) {
      throw new Error("usage stats since must be an ISO timestamp.");
    }
    if (arg?.until != null && Number.isNaN(Date.parse(arg.until))) {
      throw new Error("usage stats until must be an ISO timestamp.");
    }
    // Installed here rather than at construction because the account directory
    // and the remote connection pool are both built downstream of the usage
    // service, and because a project switch replaces that service — re-setting
    // on each read keeps the current instance wired without a lifecycle hook.
    // Idempotent, and the service renders from its durable rollups regardless,
    // so a fetcher that never gets installed costs freshness and nothing else.
    if (arg?.scope !== "project") {
      const machine = await callMachineUsageStats(arg ?? {});
      if (machine.handled) return machine.result;
    }
    if (accountRollupFetcher) ctx.usageTrackingService?.setAccountRollupFetcher(accountRollupFetcher);
    return ctx.usageTrackingService?.getAdeUsageStats(arg ?? {}) ?? null;
  });

  // The signed-in user's GitHub calendar, across every repository: a
  // machine-level read (this computer's `gh`), cached in the reader.
  handle(IPC.usageGetGithubContributions, async (): Promise<GithubContributionCalendar | null> =>
    readGithubContributionCalendar());

  handle(IPC.usageGetSnapshot, async (): Promise<UsageSnapshot | null> => {
    const machine = await callMachineUsageSnapshot("getUsageSnapshot");
    if (machine.handled) return machine.result;
    return getCtx().usageTrackingService?.getUsageSnapshot() ?? null;
  });

  handle(IPC.usageRefresh, async (): Promise<UsageSnapshot | null> => {
    const machine = await callMachineUsageSnapshot("forceRefresh");
    if (machine.handled) return machine.result;
    return (await getCtx().usageTrackingService?.forceRefresh()) ?? null;
  });

  handle(IPC.usageRefreshHistory, async (): Promise<UsageSnapshot | null> => {
    const machine = await callMachineUsageSnapshot("refreshHistory");
    if (machine.handled) return machine.result;
    return (await getCtx().usageTrackingService?.refreshHistory()) ?? null;
  });

  handle(IPC.usageNoteDemand, async (): Promise<UsageSnapshot | null> => {
    const machine = await callMachineUsageSnapshot("noteQuotaDemand");
    if (machine.handled) return machine.result;
    return getCtx().usageTrackingService?.noteQuotaDemand() ?? null;
  });

  handle(
    IPC.usageGetCostBreakdown,
    async (_event, arg: GetAdeUsageCostBreakdownArgs): Promise<AdeUsageCostBreakdown | null> => {
      if (!isRecord(arg)) throw new Error("usage cost breakdown expects an object payload.");
      return (await getCtx().usageTrackingService?.getCostBreakdown(arg)) ?? null;
    },
  );

  handle(
    IPC.usageGetModelDetail,
    async (_event, arg: GetAdeUsageModelDetailArgs): Promise<AdeUsageModelDetail | null> => {
      if (!isRecord(arg) || typeof arg.provider !== "string" || typeof arg.model !== "string") {
        throw new Error("usage model detail needs a provider and a model.");
      }
      return getCtx().usageTrackingService?.getModelDetail(arg) ?? null;
    },
  );

  handle(
    IPC.usageGetModelPriceOverrides,
    async (): Promise<AdeUsagePriceOverrides | null> => getCtx().usageTrackingService?.getModelPriceOverrides() ?? null,
  );

  handle(
    IPC.usageSetModelPriceOverride,
    async (_event, arg: SetAdeUsageModelPriceArgs): Promise<AdeUsagePriceOverrides> => {
      const service = getCtx().usageTrackingService;
      if (!service) throw new Error("Model prices are not available on this host.");
      if (!isRecord(arg)) throw new Error("usage set model price expects an object payload.");
      return service.setModelPriceOverride(arg);
    },
  );

  /**
   * Spend one banked reset credit.
   *
   * Usage tracking is optional on hosts that have not started that service, so
   * this forwards when it is present and otherwise says so. It never reports a
   * success it did not perform: a fake "reset applied" would tell the user
   * their windows cleared when they did not.
   */
  handle(
    IPC.usageConsumeResetCredit,
    async (_event, arg: { accountId: string; kind?: UsageResetCreditKind }): Promise<UsageResetCreditResult> => {
      const accountId = typeof arg?.accountId === "string" ? arg.accountId.trim() : "";
      if (!accountId) {
        return { ok: false, status: "failure", message: "Pick an account to reset." };
      }
      const service = getCtx().usageTrackingService;
      if (!service) {
        return {
          ok: false,
          message: "Reset credits are not available on this host yet.",
        };
      }
      // The service checks the kind; anything unknown or malformed is refused.
      return service.consumeResetCredit({
        accountId,
        ...(arg?.kind !== undefined && arg?.kind !== null ? { kind: arg.kind } : {}),
      });
    }
  );

  handle(
    IPC.usageCheckBudget,
    async (
      _event,
      arg: BudgetCheckArgs
    ): Promise<BudgetCheckResult> => {
      const ctx = getCtx();
      if (!ctx.budgetCapService) {
        return { allowed: true, warnings: [] };
      }
      return ctx.budgetCapService.checkBudget(arg.scope, arg.scopeId ?? "all", arg.provider, {
        runScopeId: arg.runScopeId,
      });
    }
  );

  handle(
    IPC.usageGetCumulativeUsage,
    async (
      _event,
      arg: { scope: BudgetCapScope; scopeId?: string; provider?: BudgetCapProvider }
    ): Promise<{ totalTokens: number; totalCostUsd: number; weekKey: string }> => {
      const ctx = getCtx();
      if (!ctx.budgetCapService) {
        return { totalTokens: 0, totalCostUsd: 0, weekKey: "" };
      }
      return ctx.budgetCapService.getCumulativeUsage(
        arg.scope,
        arg.scopeId ?? "all",
        arg.provider ?? "any"
      );
    }
  );

  handle(IPC.usageGetBudgetConfig, async (): Promise<BudgetCapConfig> => {
    const ctx = getCtx();
    return ctx.budgetCapService?.getConfig() ?? {};
  });

  handle(IPC.usageSaveBudgetConfig, async (_event, arg: BudgetCapConfig): Promise<BudgetCapConfig> => {
    const ctx = getCtx();
    return ctx.budgetCapService?.updateConfig(arg ?? {}) ?? {};
  });

  const ensureDbContext = (): AppContextWith<"db"> => {
    const ctx = getCtx();
    requireAppContextServices(ctx, ["db"] as const);
    return ctx;
  };

  handle(IPC.layoutGet, async (_event, arg: { layoutId: string }): Promise<DockLayout | null> => {
    const ctx = ensureDbContext();
    const key = `dock_layout:${arg.layoutId}`;
    const value = ctx.db.getJson<DockLayout>(key);
    return value;
  });

  handle(IPC.layoutSet, async (_event, arg: { layoutId: string; layout: DockLayout }): Promise<void> => {
    const ctx = ensureDbContext();
    const key = `dock_layout:${arg.layoutId}`;
    const safe = clampLayout(arg.layout);
    ctx.db.setJson(key, safe);
    ctx.logger.debug("layout.set", { key, panels: Object.keys(safe).length });
  });

  handle(IPC.tilingTreeGet, async (_event, arg: { layoutId: string }): Promise<unknown> => {
    const ctx = ensureDbContext();
    const key = `tiling_tree:${arg.layoutId}`;
    const value = ctx.db.getJson<unknown>(key);
    return value;
  });

  handle(IPC.tilingTreeSet, async (_event, arg: { layoutId: string; tree: unknown }): Promise<void> => {
    const ctx = ensureDbContext();
    const key = `tiling_tree:${arg.layoutId}`;
    ctx.db.setJson(key, arg.tree);
    ctx.logger.debug("tilingTree.set", { key });
  });

  const ensureLaneContext = (): AppContextWith<"laneService"> => {
    const ctx = getCtx();
    requireAppContextServices(ctx, ["laneService"] as const);
    return ctx;
  };

  handle(IPC.lanesList, async (_event, arg: ListLanesArgs): Promise<LaneSummary[]> => {
    const ctx = ensureLaneContext();
    const devicesOpenByLaneId = buildLanePresenceByLaneId(getOptionalSyncService());
    return await withIpcTiming(
      ctx,
      "lanes.list",
      async () => {
        const lanes = await ctx.laneService.list(arg);
        return decorateLaneSummariesWithPresence(lanes, devicesOpenByLaneId);
      },
      {
        includeArchived: Boolean(arg?.includeArchived),
        includeStatus: arg?.includeStatus !== false
      }
    );
  });

  handle(IPC.lanesListSnapshots, async (_event, arg: ListLanesArgs): Promise<LaneListSnapshot[]> => {
    const ctx = ensureLaneContext();
    requireAppContextServices(ctx, ["sessionService", "ptyService"] as const);
    return await withIpcTiming(
      ctx,
      "lanes.listSnapshots",
      async () => {
        const lanes = await ctx.laneService.list({
          includeArchived: Boolean(arg?.includeArchived),
          includeStatus: arg?.includeStatus !== false,
        });
        return await buildLaneListSnapshots(ctx, lanes, {
          includeConflictStatus: arg?.includeConflictStatus !== false,
        });
      },
      {
        includeArchived: Boolean(arg?.includeArchived),
        includeStatus: arg?.includeStatus !== false,
        includeConflictStatus: arg?.includeConflictStatus !== false,
      }
    );
  });

  handle(IPC.lanesCreate, async (_event, arg: CreateLaneArgs): Promise<LaneSummary> => {
    const ctx = ensureLaneContext();
    const lane = await ctx.laneService.create({
      name: arg.name,
      description: arg.description,
      start: arg.start ?? null,
      branchName: arg.branchName,
      ...(arg.autoNamedBranch === true ? { autoNamedBranch: true } : {}),
      ...(arg.startPoint ? { startPoint: arg.startPoint } : {}),
      linearIssue: arg.linearIssue ?? null,
      githubIssue: arg.githubIssue ?? null,
      jiraIssue: arg.jiraIssue ?? null,
      ...(arg.operationId ? { operationId: arg.operationId } : {}),
      // The app's own window: the person.
      createdBy: { kind: "person" },
    });
    await ensureActiveLanePortLease(ctx, lane.id);
    return lane;
  });

  handle(IPC.lanesImportBranch, async (_event, arg: ImportBranchLaneArgs): Promise<LaneSummary> => {
    const ctx = ensureLaneContext();
    const lane = await ctx.laneService.importBranch({ ...arg, createdBy: { kind: "person" } });
    await ensureActiveLanePortLease(ctx, lane.id);
    return lane;
  });

  handle(IPC.lanesPreviewBranchSwitch, async (_event, arg: LaneBranchSwitchArgs): Promise<LaneBranchSwitchPreview> => {
    const ctx = ensureLaneContext();
    return await ctx.laneService.previewBranchSwitch(arg);
  });

  handle(IPC.lanesSwitchBranch, async (_event, arg: LaneBranchSwitchArgs): Promise<LaneBranchSwitchResult> => {
    const ctx = ensureLaneContext();
    return await ctx.laneService.switchBranch(arg);
  });

  handle(IPC.lanesGetBranchDrift, async (_event, arg: { laneId: string }): Promise<LaneBranchDrift | null> => {
    const ctx = ensureLaneContext();
    return await ctx.laneService.getBranchDrift(arg);
  });

  handle(IPC.lanesResolveBranchDrift, async (_event, arg: ResolveLaneBranchDriftArgs): Promise<ResolveLaneBranchDriftResult> => {
    const ctx = ensureLaneContext();
    return await ctx.laneService.resolveBranchDrift(arg);
  });

  handle(IPC.lanesRename, async (_event, arg: RenameLaneArgs): Promise<void> => {
    const ctx = ensureLaneContext();
    ctx.laneService.rename(arg);
  });

  handle(IPC.lanesRenameBranch, async (_event, arg: RenameLaneBranchArgs): Promise<RenameLaneBranchResult> =>
    ensureLaneContext().laneService.renameBranch(arg));

  handle(IPC.lanesCheckBranchName, async (_event, arg: { name: string }): Promise<LaneBranchNameCheck> =>
    ensureLaneContext().laneService.checkBranchName(arg));

  handle(IPC.lanesUpdateAppearance, async (_event, arg: UpdateLaneAppearanceArgs): Promise<void> => {
    const ctx = ensureLaneContext();
    ctx.laneService.updateAppearance(arg);
  });

  handle(IPC.lanesArchive, async (_event, arg: ArchiveLaneArgs): Promise<void> => {
    const ctx = ensureLaneContext();
    // Docker teardown runs inside `laneService.archive` via the late-bound
    // env-teardown hook, so every archive path gets it, not just this one.
    await ctx.laneService.archive(arg);
    releaseLaneRuntimeResources(ctx, arg.laneId);
  });

  handle(
    IPC.lanesArchiveAndReclaim,
    async (_event, arg: ArchiveAndReclaimLaneArgs): Promise<ArchiveAndReclaimLaneResult> => {
      const ctx = ensureLaneContext();
      // `includeArchived`: teardown resolution must survive a status write
      // landing first, and an archived lane's compose stack still needs to come
      // down. Every teardown site on every host resolves this way.
      const teardownEnv = await buildLaneEnvTeardown(ctx, arg.laneId, { includeArchived: true });
      return await ctx.laneService.archiveAndReclaim(arg, {
        onArchived: () => releaseLaneRuntimeResources(ctx, arg.laneId),
        teardownEnv,
      });
    },
  );

  handle(IPC.lanesUnarchive, async (_event, arg: ArchiveLaneArgs): Promise<RestoreLaneResult> => {
    const ctx = ensureLaneContext();
    const result = await ctx.laneService.unarchive(arg);
    try {
      await restoreUnarchivedLaneRuntime(ctx, arg.laneId, {
        worktreeRecreated: result.worktreeRecreated === true,
        onDockerError: (error) => {
          ctx.logger.warn("lane_env_setup.post_unarchive_docker_failed", {
            laneId: arg.laneId,
            error: getErrorMessage(error),
          });
        },
      });
      return result;
    } catch (error) {
      return { ...result, setupWarning: getErrorMessage(error) };
    }
  });

  handle(IPC.lanesDelete, async (_event, arg: DeleteLaneArgs): Promise<void> => {
    const ctx = ensureLaneContext();
    const teardownEnv = await buildLaneEnvTeardown(ctx, arg.laneId, { includeArchived: true });
    await ctx.laneService.delete(arg, { teardownEnv });
    releaseLaneRuntimeResources(ctx, arg.laneId);
  });

  handle(IPC.lanesDeleteCancel, async (_event, arg: { laneId: string }) => {
    const ctx = ensureLaneContext();
    return ctx.laneService.cancelDelete(arg.laneId);
  });

  handle(IPC.lanesCancelGitWrite, async (_event, arg: CancelLaneGitWriteArgs) => {
    const ctx = ensureLaneContext();
    return ctx.laneService.cancelGitWrite(arg);
  });

  handle(IPC.lanesListDeleteProgress, async () => {
    const ctx = ensureLaneContext();
    return ctx.laneService.listDeleteProgress();
  });

  handle(IPC.lanesListDeleted, async () => ensureLaneContext().laneService.listDeletedLanes());

  handle(IPC.lanesRestoreDeleted, async (_event, arg: RestoreDeletedLaneArgs) =>
    ensureLaneContext().laneService.restoreDeletedLane(arg));

  handle(IPC.lanesRemoveDeleted, async (_event, arg: { id: string }) =>
    ensureLaneContext().laneService.removeDeletedLane(arg));

  handle(IPC.lanesGetDeleteRisk, async (_event, arg: { laneId: string }) => {
    const ctx = ensureLaneContext();
    return await ctx.laneService.getDeleteRisk(arg.laneId);
  });

  handle(IPC.lanesGetReclaimRisk, async (
    _event,
    arg: { laneId: string },
  ): Promise<LaneReclaimRisk> => {
    return ensureLaneContext().laneService.getReclaimRisk({ laneId: arg.laneId });
  });

  handle(IPC.lanesAttachLinearIssueToSession, async (
    _event,
    arg: { chatSessionId: string; issues: LaneLinearIssue[] },
  ): Promise<SessionLinearIssueLink[]> => {
    const ctx = ensureLaneContext();
    return ctx.laneService.attachLinearIssueToSession(arg);
  });

  handle(IPC.lanesDetachLinearIssueFromSession, async (
    _event,
    arg: { chatSessionId: string; issueId?: string },
  ): Promise<boolean> => {
    const ctx = ensureLaneContext();
    return ctx.laneService.detachLinearIssueFromSession(arg);
  });

  handle(IPC.lanesListLinearIssuesForSession, async (
    _event,
    arg: { chatSessionId: string },
  ): Promise<SessionLinearIssueLink[]> => {
    const ctx = ensureLaneContext();
    return ctx.laneService.listLinearIssuesForSession(arg);
  });

  handle(IPC.lanesListLinearIssuesForLaneSessions, async (
    _event,
    arg: { laneId: string },
  ): Promise<SessionLinearIssueLink[]> => {
    const ctx = ensureLaneContext();
    return ctx.laneService.listLinearIssuesForLaneSessions(arg);
  });

  handle(IPC.lanesAttachGitHubIssueToSession, async (
    _event,
    arg: { chatSessionId: string; issues: LaneGitHubIssue[] },
  ): Promise<SessionGitHubIssueLink[]> => {
    const ctx = ensureLaneContext();
    return ctx.laneService.attachGitHubIssueToSession(arg);
  });

  handle(IPC.lanesDetachGitHubIssueFromSession, async (
    _event,
    arg: { chatSessionId: string; issueId?: string },
  ): Promise<boolean> => {
    const ctx = ensureLaneContext();
    return ctx.laneService.detachGitHubIssueFromSession(arg);
  });

  handle(IPC.lanesListGitHubIssuesForSession, async (
    _event,
    arg: { chatSessionId: string },
  ): Promise<SessionGitHubIssueLink[]> => {
    const ctx = ensureLaneContext();
    return ctx.laneService.listGitHubIssuesForSession(arg);
  });

  handle(IPC.lanesListGitHubIssuesForLaneSessions, async (
    _event,
    arg: { laneId: string },
  ): Promise<SessionGitHubIssueLink[]> => {
    const ctx = ensureLaneContext();
    return ctx.laneService.listGitHubIssuesForLaneSessions(arg);
  });

  handle(IPC.lanesAttachJiraIssueToSession, async (
    _event,
    arg: { chatSessionId: string; issues: LaneJiraIssue[] },
  ): Promise<SessionJiraIssueLink[]> => {
    const ctx = ensureLaneContext();
    return ctx.laneService.attachJiraIssueToSession(arg);
  });

  handle(IPC.lanesDetachJiraIssueFromSession, async (
    _event,
    arg: { chatSessionId: string; issueId?: string },
  ): Promise<boolean> => {
    const ctx = ensureLaneContext();
    return ctx.laneService.detachJiraIssueFromSession(arg);
  });

  handle(IPC.lanesListJiraIssuesForSession, async (
    _event,
    arg: { chatSessionId: string },
  ): Promise<SessionJiraIssueLink[]> => {
    const ctx = ensureLaneContext();
    return ctx.laneService.listJiraIssuesForSession(arg);
  });

  handle(IPC.lanesListJiraIssuesForLaneSessions, async (
    _event,
    arg: { laneId: string },
  ): Promise<SessionJiraIssueLink[]> => {
    const ctx = ensureLaneContext();
    return ctx.laneService.listJiraIssuesForLaneSessions(arg);
  });

  handle(IPC.lanesUnlinkLinearIssues, async (
    _event,
    arg: { laneId: string; issueId?: string },
  ): Promise<boolean> => {
    const ctx = ensureLaneContext();
    return ctx.laneService.unlinkLinearIssues(arg);
  });

  handle(IPC.lanesRebaseStart, async (_event, arg: RebaseStartArgs): Promise<RebaseStartResult> => {
    const ctx = ensureLaneContext();
    return await ctx.laneService.rebaseStart(arg);
  });

  handle(IPC.lanesRebasePush, async (_event, arg: RebasePushArgs): Promise<RebaseRun> => {
    const ctx = ensureLaneContext();
    return await ctx.laneService.rebasePush(arg);
  });

  handle(IPC.lanesRebaseRollback, async (_event, arg: RebaseRollbackArgs): Promise<RebaseRun> => {
    const ctx = ensureLaneContext();
    return await ctx.laneService.rebaseRollback(arg);
  });

  handle(IPC.lanesRebaseAbort, async (_event, arg: RebaseAbortArgs): Promise<RebaseRun> => {
    const ctx = ensureLaneContext();
    return await ctx.laneService.rebaseAbort(arg);
  });

  // `projectRoot` names a project on this computer that a pin chose (checked
  // by `leftoverProjectRoot`); without one, the window's own project.
  const readLaneWorktreePath = async (
    event: { sender: Electron.WebContents },
    laneId: string,
    projectRoot: string | null = null,
  ): Promise<string | null> => {
    const ctx = projectRoot ? getProjectContext?.(projectRoot) ?? null : getCtx();
    if (ctx?.laneService) return ctx.laneService.getLaneWorktreePath(laneId);
    const call = (pool: LocalRuntimeConnectionPool, rootPath: string) =>
      pool.callActionForRoot(rootPath, {
        domain: "lane",
        action: "list",
        args: { includeArchived: true, includeStatus: false },
      });
    const response = projectRoot
      ? (localRuntimeConnectionPool ? await call(localRuntimeConnectionPool, projectRoot) : null)
      : await tryLocalRuntimeSync(event, call);
    const lanes = Array.isArray(response?.result) ? (response.result as LaneSummary[]) : [];
    return lanes.find((lane) => lane.id === laneId)?.worktreePath ?? null;
  };

  // A leftover folder belongs to the project whose delete left it, named by
  // `rootPath` (the window may show another tab by now). Only a project ADE
  // knows; never a path the renderer made up, nor a folder inside a project
  // (runtimes and project contexts are keyed by the root itself), so the
  // answer is the known root's own spelling. Without one, the active tab.
  const leftoverProjectRoot = (rootPath: unknown): string | null => {
    if (typeof rootPath !== "string" || !rootPath.trim()) return null;
    const resolved = resolveAllowedProjectRoot(rootPath);
    const knownRoot = getAllowedProjectRoots().find((root) => {
      try {
        return path.relative(fs.realpathSync.native(path.resolve(root)), resolved) === "";
      } catch {
        return false;
      }
    });
    if (!knownRoot) throw new Error("rootPath is not a known project root.");
    return knownRoot;
  };

  /** That project's runtime answer for a leftover-folder action, then its in-process lane service. */
  const leftoverLaneTarget = async (
    event: { sender: Electron.WebContents },
    projectRoot: string | null,
    action: "getLeftoverWorktree" | "deleteLeftoverWorktree",
    laneId: string,
  ) => {
    const call = (pool: LocalRuntimeConnectionPool, rootPath: string) =>
      pool.callActionForRoot(rootPath, { domain: "lane", action, args: { laneId } });
    const fromRuntime = projectRoot
      ? (localRuntimeConnectionPool ? await call(localRuntimeConnectionPool, projectRoot) : null)
      : await tryLocalRuntimeSync(event, call);
    const ctx = projectRoot ? getProjectContext?.(projectRoot) ?? null : getCtx();
    return { runtimeResult: fromRuntime?.result, laneService: ctx?.laneService ?? null };
  };

  const readLeftoverWorktree = async (
    event: { sender: Electron.WebContents },
    laneId: string,
    projectRoot: string | null,
  ): Promise<LaneDeleteLeftoverWorktree | null> => {
    const { runtimeResult, laneService } = await leftoverLaneTarget(event, projectRoot, "getLeftoverWorktree", laneId);
    if (runtimeResult && typeof runtimeResult === "object" && typeof (runtimeResult as LaneDeleteLeftoverWorktree).path === "string") {
      return runtimeResult as LaneDeleteLeftoverWorktree;
    }
    return laneService?.getLeftoverWorktree(laneId) ?? null;
  };

  handle(IPC.lanesRevealWorktree, async (event, arg: { laneId: string; rootPath?: string }): Promise<void> => {
    const worktreePath = await readLaneWorktreePath(event, arg.laneId, leftoverProjectRoot(arg?.rootPath));
    if (!worktreePath) throw new Error("Lane worktree path is not available.");
    if (!fs.existsSync(worktreePath)) throw new Error("Lane worktree is missing.");
    shell.showItemInFolder(worktreePath);
  });

  handle(IPC.lanesRevealLeftoverWorktree, async (event, arg: { laneId: string; rootPath?: string }): Promise<void> => {
    const leftover = await readLeftoverWorktree(event, arg.laneId, leftoverProjectRoot(arg?.rootPath));
    if (!leftover?.path) throw new Error("That folder is no longer available to reveal.");
    if (!fs.existsSync(leftover.path)) throw new Error("That folder is no longer on disk.");
    shell.showItemInFolder(leftover.path);
  });

  handle(IPC.lanesDeleteLeftoverWorktree, async (event, arg: { laneId: string; rootPath?: string }): Promise<{ removed: boolean }> => {
    const { runtimeResult, laneService } = await leftoverLaneTarget(
      event,
      leftoverProjectRoot(arg?.rootPath),
      "deleteLeftoverWorktree",
      arg.laneId,
    );
    if (runtimeResult && typeof runtimeResult === "object") return runtimeResult as { removed: boolean };
    if (!laneService) throw new Error("That folder is no longer waiting to be deleted.");
    return laneService.deleteLeftoverWorktree(arg.laneId);
  });

  handle(IPC.lanesOpenFolder, async (event, arg: { laneId: string; rootPath?: string }): Promise<void> => {
    const worktreePath = await readLaneWorktreePath(event, arg.laneId, leftoverProjectRoot(arg?.rootPath));
    if (!worktreePath) {
      throw new Error("Lane worktree path is not available.");
    }
    await shell.openPath(worktreePath);
  });

  handle(IPC.lanesInitEnv, async (_event, args: { laneId: string }) => {
    const ctx = getCtx();
    return await runLaneEnvironmentSetup(laneEnvironmentSetupDepsForCtx(ctx), { laneId: args.laneId, includeArchived: false });
  });

  handle(IPC.lanesGetEnvStatus, async (_event, args: { laneId: string }) => {
    const ctx = getCtx();
    return ctx.laneEnvironmentService?.getProgress(args.laneId) ?? null;
  });

  handle(IPC.lanesGetOverlay, async (_event, args: { laneId: string }) => {
    const ctx = getCtx();
    const { overrides } = await resolveLaneOverlayContextForCtx(ctx, args.laneId);
    return overrides;
  });

  handle(IPC.lanesListTemplates, async () => {
    const ctx = getCtx();
    return ctx.laneTemplateService?.listTemplates() ?? [];
  });

  handle(IPC.lanesGetTemplate, async (_event, args: { templateId: string }) => {
    const ctx = getCtx();
    return ctx.laneTemplateService?.getTemplate(args.templateId) ?? null;
  });

  handle(IPC.lanesGetDefaultTemplate, async () => {
    const ctx = getCtx();
    return ctx.laneTemplateService?.getDefaultTemplateId() ?? null;
  });

  handle(IPC.lanesGetNewLaneDefaults, async () => ensureLaneContext().laneService.getNewLaneDefaults());

  handle(IPC.lanesSetNewLaneDefaults, async (_event, args: { defaults: NewLaneDefaultsPatch }) =>
    ensureLaneContext().laneService.setNewLaneDefaults(args));

  handle(IPC.lanesSetDefaultTemplate, async (_event, args: { templateId: string | null }) => {
    const ctx = getCtx();
    ctx.laneTemplateService?.setDefaultTemplateId(args.templateId);
  });

  handle(IPC.lanesApplyTemplate, async (_event, args: { laneId: string; templateId: string }) => {
    const ctx = getCtx();
    return await runLaneEnvironmentSetup(laneEnvironmentSetupDepsForCtx(ctx), {
      laneId: args.laneId,
      templateId: args.templateId,
      includeArchived: false,
    });
  });

  handle(IPC.lanesSaveTemplate, async (_event, args: { template: LaneTemplate }) => {
    const ctx = getCtx();
    if (!ctx.laneTemplateService) throw new Error("Lane template service not available");
    ctx.laneTemplateService.saveTemplate(args.template);
  });

  handle(IPC.lanesDeleteTemplate, async (_event, args: { templateId: string }) => {
    const ctx = getCtx();
    if (!ctx.laneTemplateService) throw new Error("Lane template service not available");
    ctx.laneTemplateService.deleteTemplate(args.templateId);
  });

  // --- Port Allocation (Phase 5 W3) ---

  handle(IPC.lanesPortGetLease, async (_event, args: { laneId: string }) => {
    const ctx = ensureLaneContext();
    await ensureActiveLanePortLease(ctx, args.laneId);
    return ctx.portAllocationService?.getLease(args.laneId) ?? null;
  });

  handle(IPC.lanesPortListLeases, async () => {
    const ctx = getCtx();
    return ctx.portAllocationService?.listLeases() ?? [];
  });

  handle(IPC.lanesPortAcquire, async (_event, args: { laneId: string }) => {
    const ctx = ensureLaneContext();
    if (!ctx.portAllocationService) throw new Error("Port allocation service not available");
    return (await ensureActiveLanePortLease(ctx, args.laneId))!;
  });

  handle(IPC.lanesPortRelease, async (_event, args: { laneId: string }) => {
    const ctx = ensureLaneContext();
    await ctx.laneService.list({ includeArchived: true, includeStatus: false }).then((lanes) => {
      if (!lanes.some((lane) => lane.id === args.laneId)) {
        throw new Error(`Lane not found: ${args.laneId}`);
      }
    });
    releaseLaneRuntimeResources(ctx, args.laneId);
  });

  handle(IPC.lanesPortListConflicts, async () => {
    const ctx = getCtx();
    return ctx.portAllocationService?.listConflicts() ?? [];
  });

  handle(IPC.lanesPortRecoverOrphans, async () => {
    const ctx = ensureLaneContext();
    if (!ctx.portAllocationService) return [];
    const lanes = await ctx.laneService.list({ includeArchived: false, includeStatus: false });
    const validIds = new Set(lanes.map((l) => l.id));
    return ctx.portAllocationService.recoverOrphans(validIds);
  });

  // --- Per-Lane Hostname Isolation & Preview (Phase 5 W4) --------------------

  const ensureLanePreviewInfo = async (laneId: string, projectRoot: string | null = null) => {
    const ctx = projectRoot ? getProjectContext?.(projectRoot) ?? null : ensureLaneContext();
    if (!ctx?.laneService || !ctx.laneProxyService || !ctx.portAllocationService) return null;

    const lane = (await ctx.laneService.list({ includeArchived: false, includeStatus: false })).find(
      (item) => item.id === laneId
    );
    if (!lane) {
      ctx.laneProxyService.removeRoute(laneId);
      return null;
    }

    const lease = ctx.portAllocationService.getLease(laneId);
    if (!lease || lease.status !== "active") {
      ctx.laneProxyService.removeRoute(laneId);
      return null;
    }

    if (!ctx.laneProxyService.getStatus().running) {
      try {
        await ctx.laneProxyService.start();
      } catch (error) {
        ctx.logger.warn("lane_proxy.preview_start_failed", {
          laneId,
          error: error instanceof Error ? error.message : String(error),
        });
        return null;
      }
    }

    const expectedHostname = ctx.laneProxyService.generateHostname(laneId, lane.name);
    const health = ctx.runtimeDiagnosticsService
      ? await ctx.runtimeDiagnosticsService.checkLaneHealth(laneId).catch(() => null)
      : null;
    const validatedRespondingPort =
      Number.isInteger(health?.respondingPort) &&
      (health?.respondingPort as number) > 0 &&
      (health?.respondingPort as number) >= lease.rangeStart &&
      (health?.respondingPort as number) <= lease.rangeEnd
        ? (health?.respondingPort as number)
        : null;
    const targetPort = validatedRespondingPort ?? lease.rangeStart;
    const currentRoute = ctx.laneProxyService.getRoute(laneId);
    if (
      !currentRoute ||
      currentRoute.targetPort !== targetPort ||
      currentRoute.hostname !== expectedHostname ||
      currentRoute.status !== "active"
    ) {
      ctx.laneProxyService.addRoute(laneId, targetPort, lane.name);
    }

    return ctx.laneProxyService.getPreviewInfo(laneId);
  };

  handle(IPC.lanesProxyGetStatus, async () => {
    const ctx = getCtx();
    return ctx.laneProxyService?.getStatus() ?? { running: false, proxyPort: 8080, routes: [] };
  });

  handle(IPC.lanesProxyStart, async (_event, args?: { port?: number }) => {
    const ctx = getCtx();
    if (!ctx.laneProxyService) throw new Error("Proxy service not available");
    return ctx.laneProxyService.start(args?.port);
  });

  handle(IPC.lanesProxyStop, async () => {
    const ctx = getCtx();
    if (!ctx.laneProxyService) return;
    await ctx.laneProxyService.stop();
  });

  const getSubscriptionProxy = (): ProxyService => {
    const ctx = getCtx();
    const service = ctx.getProxyService?.() ?? ctx.proxyService;
    if (!service) throw new Error("Subscription proxy service not available");
    return service;
  };

  handle(IPC.proxyStatus, async () => getSubscriptionProxy().status());
  handle(IPC.proxyEnsureRunning, async () => getSubscriptionProxy().ensureRunning());
  handle(IPC.proxySignIn, async (_event, args: SubscriptionProxySignInArgs) =>
    getSubscriptionProxy().signIn(args));
  handle(IPC.proxySignOut, async (_event, args: SubscriptionProxySignOutArgs) =>
    getSubscriptionProxy().signOut(args));
  handle(IPC.proxySetDisabled, async (_event, args: SubscriptionProxySetDisabledArgs) =>
    getSubscriptionProxy().setDisabled(args));

  handle(IPC.lanesProxyAddRoute, async (_event, args: { laneId: string; targetPort: number }) => {
    const ctx = ensureLaneContext();
    if (!ctx.laneProxyService) throw new Error("Proxy service not available");
    const lane = (await ctx.laneService.list({ includeArchived: false, includeStatus: false })).find((l) => l.id === args.laneId);
    return ctx.laneProxyService.addRoute(args.laneId, args.targetPort, lane?.name);
  });

  handle(IPC.lanesProxyRemoveRoute, async (_event, args: { laneId: string }) => {
    const ctx = getCtx();
    ctx.laneProxyService?.removeRoute(args.laneId);
  });

  handle(IPC.lanesProxyGetPreviewInfo, async (_event, args: { laneId: string; rootPath?: string }) => {
    return ensureLanePreviewInfo(args.laneId, leftoverProjectRoot(args?.rootPath));
  });

  handle(IPC.lanesProxyOpenPreview, async (_event, args: { laneId: string; rootPath?: string }) => {
    const info = await ensureLanePreviewInfo(args.laneId, leftoverProjectRoot(args?.rootPath));
    if (!info) throw new Error(`No preview route for lane: ${args.laneId}`);
    const { shell } = await import("electron");
    await shell.openExternal(info.previewUrl);
  });

  // --- OAuth Redirect Handling (Phase 5 W5) ---

  const requireRecord = (value: unknown, name: string): Record<string, unknown> => {
    if (value && typeof value === "object" && !Array.isArray(value)) {
      return value as Record<string, unknown>;
    }
    throw new Error(`${name} must be an object`);
  };

  const parseOAuthUpdateConfigArgs = (
    value: unknown,
  ): UpdateOAuthRedirectConfigArgs => {
    const record = requireRecord(value, "OAuth config update");
    const updates: UpdateOAuthRedirectConfigArgs = {};

    if ("enabled" in record) {
      if (typeof record.enabled !== "boolean") {
        throw new Error("OAuth config enabled must be boolean");
      }
      updates.enabled = record.enabled;
    }

    if ("routingMode" in record) {
      if (
        record.routingMode !== "state-parameter" &&
        record.routingMode !== "hostname"
      ) {
        throw new Error("OAuth routing mode is invalid");
      }
      updates.routingMode = record.routingMode;
    }

    if ("callbackPaths" in record) {
      if (
        !Array.isArray(record.callbackPaths) ||
        record.callbackPaths.some((path) => typeof path !== "string")
      ) {
        throw new Error("OAuth callback paths must be an array of strings");
      }
      updates.callbackPaths = [...record.callbackPaths];
    }

    return updates;
  };

  const parseGenerateRedirectUrisArgs = (
    value: unknown,
  ): GenerateRedirectUrisArgs => {
    if (value === undefined) return {};
    const record = requireRecord(value, "OAuth redirect URI request");
    if (record.provider === undefined) return {};
    if (typeof record.provider !== "string") {
      throw new Error("OAuth provider must be a string");
    }
    return { provider: record.provider };
  };

  const parseEncodeOAuthStateArgs = (
    value: unknown,
  ): EncodeOAuthStateArgs => {
    const record = requireRecord(value, "OAuth state encode request");
    if (typeof record.laneId !== "string" || !record.laneId.trim()) {
      throw new Error("OAuth state encode laneId must be a non-empty string");
    }
    if (typeof record.originalState !== "string") {
      throw new Error("OAuth state encode originalState must be a string");
    }
    return { laneId: record.laneId, originalState: record.originalState };
  };

  const parseDecodeOAuthStateArgs = (
    value: unknown,
  ): DecodeOAuthStateArgs => {
    const record = requireRecord(value, "OAuth state decode request");
    if (typeof record.encodedState !== "string" || !record.encodedState) {
      throw new Error("OAuth state decode encodedState must be a non-empty string");
    }
    return { encodedState: record.encodedState };
  };

  const parseDiagnosticsLaneIdArgs = (
    value: unknown,
  ): { laneId: string } => {
    const record = requireRecord(value, "Runtime diagnostics request");
    if (typeof record.laneId !== "string" || !record.laneId.trim()) {
      throw new Error("Runtime diagnostics laneId must be a non-empty string");
    }
    return { laneId: record.laneId };
  };

  const parseAgentChatCancelSteerArgs = (
    value: unknown,
  ): AgentChatCancelSteerArgs => {
    const record = requireRecord(value, "Agent chat cancel steer request");
    if (typeof record.sessionId !== "string" || !record.sessionId.trim()) {
      throw new Error("Agent chat cancel steer sessionId must be a non-empty string");
    }
    if (typeof record.steerId !== "string" || !record.steerId.trim()) {
      throw new Error("Agent chat cancel steer steerId must be a non-empty string");
    }
    if (record.requireQueued !== undefined && typeof record.requireQueued !== "boolean") {
      throw new Error("Agent chat cancel steer requireQueued must be a boolean");
    }
    return {
      sessionId: record.sessionId.trim(),
      steerId: record.steerId.trim(),
      ...(record.requireQueued === true ? { requireQueued: true } : {}),
    };
  };

  const parseAgentChatEditSteerArgs = (
    value: unknown,
  ): AgentChatEditSteerArgs => {
    const record = requireRecord(value, "Agent chat edit steer request");
    if (typeof record.sessionId !== "string" || !record.sessionId.trim()) {
      throw new Error("Agent chat edit steer sessionId must be a non-empty string");
    }
    if (typeof record.steerId !== "string" || !record.steerId.trim()) {
      throw new Error("Agent chat edit steer steerId must be a non-empty string");
    }
    if (typeof record.text !== "string") {
      throw new Error("Agent chat edit steer text must be a string");
    }
    return { sessionId: record.sessionId.trim(), steerId: record.steerId.trim(), text: record.text };
  };

  const parseAgentChatMoveSteerArgs = (
    value: unknown,
  ): AgentChatMoveSteerArgs => {
    const record = requireRecord(value, "Agent chat move steer request");
    if (typeof record.sessionId !== "string" || !record.sessionId.trim()) {
      throw new Error("Agent chat move steer sessionId must be a non-empty string");
    }
    if (typeof record.steerId !== "string" || !record.steerId.trim()) {
      throw new Error("Agent chat move steer steerId must be a non-empty string");
    }
    if (typeof record.toIndex !== "number" || !Number.isInteger(record.toIndex) || record.toIndex < 0) {
      throw new Error("Agent chat move steer toIndex must be a non-negative integer");
    }
    return { sessionId: record.sessionId.trim(), steerId: record.steerId.trim(), toIndex: record.toIndex };
  };

  const parseAgentChatDispatchSteerArgs = (
    value: unknown,
  ): AgentChatDispatchSteerArgs => {
    const record = requireRecord(value, "Agent chat dispatch steer request");
    if (typeof record.sessionId !== "string" || !record.sessionId.trim()) {
      throw new Error("Agent chat dispatch steer sessionId must be a non-empty string");
    }
    if (typeof record.steerId !== "string" || !record.steerId.trim()) {
      throw new Error("Agent chat dispatch steer steerId must be a non-empty string");
    }
    if (record.mode !== "inline" && record.mode !== "interrupt") {
      throw new Error("Agent chat dispatch steer mode must be 'inline' or 'interrupt'");
    }
    return {
      sessionId: record.sessionId.trim(),
      steerId: record.steerId.trim(),
      mode: record.mode,
    };
  };

  const parseAgentChatCancelDispatchedSteerArgs = (
    value: unknown,
  ): AgentChatCancelDispatchedSteerArgs => {
    const record = requireRecord(value, "Agent chat cancel dispatched steer request");
    if (typeof record.sessionId !== "string" || !record.sessionId.trim()) {
      throw new Error("Agent chat cancel dispatched steer sessionId must be a non-empty string");
    }
    if (typeof record.steerId !== "string" || !record.steerId.trim()) {
      throw new Error("Agent chat cancel dispatched steer steerId must be a non-empty string");
    }
    return { sessionId: record.sessionId.trim(), steerId: record.steerId.trim() };
  };

  const parseAgentChatRecoveryIdentifier = (
    value: unknown,
    label: "sessionId" | "turnId" | "steerId",
  ): string => {
    const normalized = typeof value === "string" ? value.trim() : "";
    if (
      !normalized
      || normalized.length > 256
      || !/^[A-Za-z0-9][A-Za-z0-9._:-]*$/.test(normalized)
    ) {
      throw new Error(`Agent chat recovery ${label} is malformed`);
    }
    return normalized;
  };

  const parseAgentChatRecoverTurnArgs = (
    value: unknown,
  ): AgentChatRecoverTurnArgs => {
    const record = requireRecord(value, "Agent chat recovery request");
    if (!isAgentChatTurnRecoveryAction(record.action)) {
      throw new Error("Agent chat recovery action is unsupported");
    }
    return {
      sessionId: parseAgentChatRecoveryIdentifier(record.sessionId, "sessionId"),
      turnId: parseAgentChatRecoveryIdentifier(record.turnId, "turnId"),
      action: record.action,
    };
  };

  const parseAgentChatRecoverCodexTurnArgs = (
    value: unknown,
  ): AgentChatRecoverCodexTurnArgs => {
    const record = requireRecord(value, "Agent chat Codex recovery request");
    if (
      record.action !== "wait"
      && record.action !== "steer"
      && record.action !== "interrupt_retry_same_thread"
      && record.action !== "restart_resume_thread"
    ) {
      throw new Error("Agent chat Codex recovery action is unsupported");
    }
    return {
      sessionId: parseAgentChatRecoveryIdentifier(record.sessionId, "sessionId"),
      turnId: parseAgentChatRecoveryIdentifier(record.turnId, "turnId"),
      action: record.action,
    };
  };

  const parseAgentChatResolveUnprocessedMessageArgs = (
    value: unknown,
  ): AgentChatResolveUnprocessedMessageArgs => {
    const record = requireRecord(value, "Agent chat unprocessed message request");
    if (record.action !== "run_next" && record.action !== "dismiss") {
      throw new Error("Agent chat unprocessed message action is unsupported");
    }
    return {
      sessionId: parseAgentChatRecoveryIdentifier(record.sessionId, "sessionId"),
      steerId: parseAgentChatRecoveryIdentifier(record.steerId, "steerId"),
      action: record.action,
    };
  };

  const parseAgentChatSuggestLaneNameArgs = (value: unknown): AgentChatSuggestLaneNameArgs => {
    const record = requireRecord(value, "Agent chat suggest lane name request");
    if (typeof record.prompt !== "string" || !record.prompt.trim()) {
      throw new Error("Agent chat suggest lane name prompt must be a non-empty string");
    }
    if (typeof record.modelId !== "string" || !record.modelId.trim()) {
      throw new Error("Agent chat suggest lane name model ID must be a non-empty string");
    }
    if (typeof record.laneId !== "string" || !record.laneId.trim()) {
      throw new Error("Agent chat suggest lane name lane ID must be a non-empty string");
    }
    return {
      prompt: record.prompt.trim(),
      modelId: record.modelId.trim(),
      laneId: record.laneId.trim(),
      ...(typeof record.chatModelId === "string" && record.chatModelId.trim().length
        ? { chatModelId: record.chatModelId.trim() }
        : {}),
      ...(typeof record.provider === "string" && record.provider.trim().length
        ? { provider: record.provider.trim() }
        : {}),
      ...(typeof record.fallbackName === "string" && record.fallbackName.trim().length
        ? { fallbackName: record.fallbackName.trim() }
        : {}),
      ...(typeof record.temporaryBranch === "string" && record.temporaryBranch.trim().length
        ? { temporaryBranch: record.temporaryBranch.trim() }
        : {}),
      ...(Array.isArray(record.attachments)
        ? {
            attachments: record.attachments.slice(0, 8).flatMap<AgentChatFileRef>((entry) => {
              if (!entry || typeof entry !== "object" || Array.isArray(entry)) return [];
              const attachment = entry as Record<string, unknown>;
              const attachmentPath = typeof attachment.path === "string" ? attachment.path.trim() : "";
              if (!attachmentPath) return [];
              if (attachment.type === "image" || attachment.type === "file") {
                return [{ type: attachment.type, path: attachmentPath }];
              }
              if (attachment.type === "image-url" && typeof attachment.url === "string") {
                return [{ type: "image-url" as const, path: attachmentPath, url: attachment.url }];
              }
              return [];
            }),
          }
        : {}),
      ...(normalizeLaneBranchVarValues(record.branchVars) ? { branchVars: normalizeLaneBranchVarValues(record.branchVars) } : {}),
    };
  };

  const parseAgentChatParallelLaunchStateArgs = (value: unknown): AgentChatParallelLaunchStateArgs => {
    const record = requireRecord(value, "Agent chat parallel launch state request");
    if (typeof record.projectRoot !== "string" || !record.projectRoot.trim()) {
      throw new Error("Agent chat parallel launch state project root must be a non-empty string");
    }
    if (typeof record.parentLaneId !== "string" || !record.parentLaneId.trim()) {
      throw new Error("Agent chat parallel launch state parent lane ID must be a non-empty string");
    }
    return {
      projectRoot: record.projectRoot.trim(),
      parentLaneId: record.parentLaneId.trim(),
    };
  };

  const sanitizeParallelLaunchLaneIds = (value: unknown): string[] => {
    if (!Array.isArray(value)) return [];
    return Array.from(new Set(
      value
        .map((entry) => (typeof entry === "string" ? entry.trim() : ""))
        .filter(Boolean),
    ));
  };

  const normalizeAgentChatParallelLaunchState = (
    value: unknown,
    parentLaneIdFallback: string,
  ): AgentChatParallelLaunchState | null => {
    if (!value || typeof value !== "object") return null;
    const parsed = value as {
      parentLaneId?: unknown;
      createdLaneIds?: unknown;
      sentLaneIds?: unknown;
      status?: unknown;
      updatedAt?: unknown;
      lastError?: unknown;
    };
    const parentLaneId = typeof parsed.parentLaneId === "string" && parsed.parentLaneId.trim().length
      ? parsed.parentLaneId.trim()
      : parentLaneIdFallback;
    const createdLaneIds = sanitizeParallelLaunchLaneIds(parsed.createdLaneIds);
    if (createdLaneIds.length === 0) return null;
    const sentLaneIds = sanitizeParallelLaunchLaneIds(parsed.sentLaneIds)
      .filter((laneId) => createdLaneIds.includes(laneId));
    const status = parsed.status === "creating_lanes"
      || parsed.status === "sending"
      || parsed.status === "completed"
      || parsed.status === "cleanup_pending"
      ? parsed.status
      : sentLaneIds.length >= createdLaneIds.length
        ? "completed"
        : "creating_lanes";
    return {
      parentLaneId,
      createdLaneIds,
      sentLaneIds,
      status,
      updatedAt: typeof parsed.updatedAt === "string" && parsed.updatedAt.trim().length
        ? parsed.updatedAt.trim()
        : new Date(0).toISOString(),
      lastError: typeof parsed.lastError === "string" && parsed.lastError.trim().length
        ? parsed.lastError.trim()
        : null,
    };
  };

  const agentChatParallelLaunchStateKey = (projectRoot: string, parentLaneId: string): string =>
    `agent-chat-parallel-launch:${projectRoot}:${parentLaneId}`;

  handle(IPC.lanesOAuthGetStatus, async () => {
    const ctx = getCtx();
    return ctx.oauthRedirectService?.getStatus() ?? {
      enabled: false,
      routingMode: "state-parameter" as const,
      activeSessions: [],
      callbackPaths: [],
    };
  });

  handle(IPC.lanesOAuthUpdateConfig, async (_event, args: unknown) => {
    const ctx = getCtx();
    if (!ctx.oauthRedirectService) throw new Error("OAuth redirect service not available");
    ctx.oauthRedirectService.updateConfig(parseOAuthUpdateConfigArgs(args));
  });

  handle(IPC.lanesOAuthGenerateRedirectUris, async (_event, args: unknown) => {
    const ctx = getCtx();
    if (!ctx.oauthRedirectService) return [];
    const request = parseGenerateRedirectUrisArgs(args);
    return ctx.oauthRedirectService.generateRedirectUris(request.provider);
  });

  handle(IPC.lanesOAuthEncodeState, async (_event, args: unknown) => {
    const ctx = getCtx();
    if (!ctx.oauthRedirectService) throw new Error("OAuth redirect service not available");
    const request = parseEncodeOAuthStateArgs(args);
    return ctx.oauthRedirectService.encodeState(
      request.laneId,
      request.originalState,
    );
  });

  handle(IPC.lanesOAuthDecodeState, async (_event, args: unknown) => {
    const ctx = getCtx();
    if (!ctx.oauthRedirectService) return null;
    const request = parseDecodeOAuthStateArgs(args);
    return ctx.oauthRedirectService.decodeState(request.encodedState);
  });

  handle(IPC.lanesOAuthListSessions, async () => {
    const ctx = getCtx();
    return ctx.oauthRedirectService?.listSessions() ?? [];
  });

  // --- Runtime Diagnostics (Phase 5 W6) ---

  handle(IPC.lanesDiagnosticsGetStatus, async () => {
    const ctx = getCtx();
    if (!ctx.runtimeDiagnosticsService) {
      const proxyStatus = ctx.laneProxyService?.getStatus();
      return {
        lanes: [],
        proxyRunning: proxyStatus?.running ?? false,
        proxyPort: proxyStatus?.proxyPort ?? 0,
        totalRoutes: proxyStatus?.routes.length ?? 0,
        activeConflicts: 0,
        fallbackLanes: [],
      };
    }
    requireAppContextServices(ctx, ["laneService"] as const);
    const lanes = await ctx.laneService.list({ includeArchived: false, includeStatus: false });
    return ctx.runtimeDiagnosticsService.getStatus(lanes.map((l) => l.id));
  });

  handle(IPC.lanesDiagnosticsGetLaneHealth, async (_event, args: unknown) => {
    const ctx = getCtx();
    const request = parseDiagnosticsLaneIdArgs(args);
    return ctx.runtimeDiagnosticsService?.getLaneHealth(request.laneId) ?? null;
  });

  handle(IPC.lanesDiagnosticsRunHealthCheck, async (_event, args: unknown) => {
    const ctx = getCtx();
    if (!ctx.runtimeDiagnosticsService) throw new Error("Diagnostics service not available");
    const request = parseDiagnosticsLaneIdArgs(args);
    return ctx.runtimeDiagnosticsService.checkLaneHealth(request.laneId);
  });

  handle(IPC.lanesDiagnosticsRunFullCheck, async () => {
    const ctx = getCtx();
    if (!ctx.runtimeDiagnosticsService) return [];
    requireAppContextServices(ctx, ["laneService"] as const);
    const lanes = await ctx.laneService.list({ includeArchived: false, includeStatus: false });
    return ctx.runtimeDiagnosticsService.checkAllLanes(lanes.map((l) => l.id));
  });

  handle(IPC.lanesDiagnosticsActivateFallback, async (_event, args: unknown) => {
    const ctx = getCtx();
    if (!ctx.runtimeDiagnosticsService) throw new Error("Diagnostics service not available");
    const request = parseDiagnosticsLaneIdArgs(args);
    ctx.runtimeDiagnosticsService.activateFallback(request.laneId);
  });

  handle(IPC.lanesDiagnosticsDeactivateFallback, async (_event, args: unknown) => {
    const ctx = getCtx();
    if (!ctx.runtimeDiagnosticsService) throw new Error("Diagnostics service not available");
    const request = parseDiagnosticsLaneIdArgs(args);
    ctx.runtimeDiagnosticsService.deactivateFallback(request.laneId);
  });

  const ensureSessionContext = (): AppContextWith<"sessionService"> => {
    const ctx = getCtx();
    requireAppContextServices(ctx, ["sessionService"] as const);
    return ctx;
  };

  const ensureAgentChatContext = (): AppContextWith<"agentChatService"> => {
    const ctx = getCtx();
    requireAppContextServices(ctx, ["agentChatService"] as const);
    return ctx;
  };

  const ensureAgentChatFileContext = (): AppContextWith<"agentChatService" | "fileService"> => {
    const ctx = getCtx();
    requireAppContextServices(ctx, ["agentChatService", "fileService"] as const);
    return ctx;
  };

  handle(IPC.sessionsList, async (_event, arg: ListSessionsArgs): Promise<TerminalSessionSummary[]> => {
    const ctx = ensureSessionContext();
    const ptyService = requirePtyService();
    return await withIpcTiming(
      ctx,
      "sessions.list",
      () => listSessionsWithChatProjection(ctx, arg),
      {
        laneId: typeof arg?.laneId === "string" ? arg.laneId : null,
        limit: typeof arg?.limit === "number" ? arg.limit : null
      }
    );
  });

  handle(IPC.sessionsGet, async (_event, arg: { sessionId: string }): Promise<TerminalSessionDetail | null> => {
    const ctx = ensureSessionContext();
    const ptyService = requirePtyService();
    return getSessionWithChatProjection({ ...ctx, ptyService }, arg.sessionId);
  });

  handle(IPC.sessionsDelete, async (_event, arg: DeleteSessionArgs): Promise<void> => {
    const ctx = ensureSessionContext();
    const sessionId = typeof arg?.sessionId === "string" ? arg.sessionId.trim() : "";
    if (!sessionId) {
      throw new Error("Session id is required.");
    }
    await deleteSessionRowWithRuntimeCleanup({
      sessionId,
      sessionService: ctx.sessionService,
      ptyService: requirePtyService(),
      agentChatService: ctx.agentChatService ?? null,
    });
  });

  handle(IPC.sessionsUpdateMeta, async (_event, arg: UpdateSessionMetaArgs): Promise<TerminalSessionSummary | null> => {
    const ctx = ensureSessionContext();
    await assertCursorCloudRenameAllowed(
      ctx.agentChatService
        ? (sessionId) => ctx.agentChatService!.getSessionSummary(sessionId)
        : null,
      arg,
    );
    return ctx.sessionService.updateMeta(arg);
  });

  handle(
    IPC.sessionsSettle,
    async (
      _event,
      arg: {
        sessionId?: unknown;
        opts?: { outcome?: unknown; dismissPendingInput?: unknown };
      },
    ): Promise<void> => {
      const ctx = ensureSessionContext();
      const sessionId = typeof arg?.sessionId === "string" ? arg.sessionId.trim() : "";
      if (!sessionId) throw new Error("Session id is required.");
      const outcome = typeof arg?.opts?.outcome === "string" ? arg.opts.outcome : undefined;
      const settled = await settleTerminalSession({
        sessionId,
        opts: {
          ...(outcome ? { outcome } : {}),
          ...(arg?.opts?.dismissPendingInput === true ? { dismissPendingInput: true } : {}),
        },
        sessionService: ctx.sessionService,
        agentChatService: ctx.agentChatService,
        ptyService: ctx.ptyService,
      });
      if (!settled) throw new Error(`Session '${sessionId}' was not found.`);
    },
  );

  handle(
    IPC.sessionsUnsettle,
    async (_event, arg: { sessionId?: unknown }): Promise<void> => {
      const ctx = ensureSessionContext();
      const sessionId = typeof arg?.sessionId === "string" ? arg.sessionId.trim() : "";
      if (!sessionId) throw new Error("Session id is required.");
      ctx.sessionService.unsettleSession(sessionId);
    },
  );

  handle(
    IPC.sessionsSettleMany,
    async (_event, arg: { sessionIds?: unknown }): Promise<string[]> => {
      const ctx = ensureSessionContext();
      if (!Array.isArray(arg?.sessionIds)) throw new Error("Session ids are required.");
      return ctx.sessionService.settleSessions(
        arg.sessionIds.filter((sessionId): sessionId is string => typeof sessionId === "string"),
      );
    },
  );

  handle(
    IPC.sessionsUnsettleMany,
    async (_event, arg: { sessionIds?: unknown }): Promise<void> => {
      const ctx = ensureSessionContext();
      if (!Array.isArray(arg?.sessionIds)) throw new Error("Session ids are required.");
      const unsettleIds = arg.sessionIds.filter(
        (sessionId): sessionId is string => typeof sessionId === "string",
      );
      ctx.sessionService.unsettleSessions(unsettleIds);
    },
  );

  handle(
    IPC.sessionsSnooze,
    async (_event, arg: { sessionId?: unknown; untilIso?: unknown }): Promise<boolean> => {
      const ctx = ensureSessionContext();
      const sessionId = typeof arg?.sessionId === "string" ? arg.sessionId.trim() : "";
      if (!sessionId) throw new Error("Session id is required.");
      const untilIso = parseSnoozeDeadline(arg?.untilIso);
      return ctx.sessionService.snoozeSession(sessionId, untilIso);
    },
  );

  handle(
    IPC.sessionsLifecycleSettingsGet,
    (): SessionLifecycleSettings => {
      const ctx = getCtx();
      const db = requireAppContextValue(ctx, "db");
      return getSessionLifecycleSettings(db);
    },
  );

  handle(
    IPC.sessionsWake,
    async (_event, arg: { sessionId?: unknown; reason?: unknown }): Promise<boolean> => {
      const ctx = ensureSessionContext();
      const sessionId = typeof arg?.sessionId === "string" ? arg.sessionId.trim() : "";
      if (!sessionId) throw new Error("Session id is required.");
      const reason = parseWakeReason(arg?.reason, "sessions:wake");
      return ctx.sessionService.wakeSession(sessionId, reason);
    },
  );

  handle(
    IPC.sessionsSnoozeMany,
    async (_event, arg: { sessionIds?: unknown; untilIso?: unknown }): Promise<string[]> => {
      const ctx = ensureSessionContext();
      if (!Array.isArray(arg?.sessionIds)) throw new Error("Session ids are required.");
      const untilIso = parseSnoozeDeadline(arg?.untilIso);
      return ctx.sessionService.snoozeSessions(
        arg.sessionIds.filter((sessionId): sessionId is string => typeof sessionId === "string"),
        untilIso,
      );
    },
  );

  handle(
    IPC.sessionsWakeMany,
    async (_event, arg: { sessionIds?: unknown; reason?: unknown }): Promise<string[]> => {
      const ctx = ensureSessionContext();
      if (!Array.isArray(arg?.sessionIds)) throw new Error("Session ids are required.");
      const reason = parseWakeReason(arg?.reason, "sessions:wakeMany");
      return ctx.sessionService.wakeSessions(
        arg.sessionIds.filter((sessionId): sessionId is string => typeof sessionId === "string"),
        reason,
      );
    },
  );

  handle(
    IPC.sessionsSetSettleOverride,
    async (_event, arg: { sessionId?: unknown; override?: unknown }): Promise<boolean> => {
      const ctx = ensureSessionContext();
      const sessionId = typeof arg?.sessionId === "string" ? arg.sessionId.trim() : "";
      if (!sessionId) throw new Error("Session id is required.");
      const override = parseSettleOverrideArg(arg?.override, "sessions:setSettleOverride");
      return ctx.sessionService.setSettleOverride(sessionId, override);
    },
  );

  // Board moves are built from the shared factory rather than reimplemented
  // here: the staging map, the host-stamped provenance, and the reversal all
  // live behind it, and a second copy in IPC would be a second staging map — an
  // undo sent from this window would not find a move made over sync.
  //
  // Built per call rather than once at registration, because the session
  // service only exists once a project is open. Nothing is lost by it: the
  // staging map the factory drives is module-level, so every instance shares
  // the same pending moves.
  const boardMoveActions = (): ReturnType<typeof createSessionBoardMoveActions> => {
    const ctx = ensureSessionContext();
    return createSessionBoardMoveActions({
      sessionService: ctx.sessionService,
      agentChatService: ctx.agentChatService ?? null,
      logger: ctx.logger,
    });
  };

  handle(
    IPC.sessionsMoveOnBoard,
    async (_event, arg: { sessionId?: unknown; to?: unknown }): Promise<unknown> => {
      const sessionId = typeof arg?.sessionId === "string" ? arg.sessionId.trim() : "";
      if (!sessionId) throw new Error("Session id is required.");
      return boardMoveActions().moveOnBoard({ sessionId, to: arg?.to });
    },
  );

  handle(
    IPC.sessionsUndoBoardMove,
    async (_event, arg: { sessionId?: unknown; moveId?: unknown }): Promise<unknown> => {
      const sessionId = typeof arg?.sessionId === "string" ? arg.sessionId.trim() : "";
      const moveId = typeof arg?.moveId === "string" ? arg.moveId.trim() : "";
      if (!sessionId) throw new Error("Session id is required.");
      if (!moveId) throw new Error("Move id is required.");
      return boardMoveActions().undoBoardMove({ sessionId, moveId });
    },
  );

  handle(
    IPC.sessionsClearWokeMarker,
    async (_event, arg: { sessionId?: unknown }): Promise<boolean> => {
      const ctx = ensureSessionContext();
      const sessionId = typeof arg?.sessionId === "string" ? arg.sessionId.trim() : "";
      if (!sessionId) throw new Error("Session id is required.");
      return ctx.sessionService.clearWokeMarker(sessionId);
    },
  );

  handle(
    IPC.sessionsLifecycleSettingsUpdate,
    (_event, settings: unknown): SessionLifecycleSettings => {
      if (
        !settings
        || typeof settings !== "object"
        || Array.isArray(settings)
        || typeof (settings as Partial<SessionLifecycleSettings>).autoSettleLaneSessionsOnPrMerge !== "boolean"
      ) {
        throw new Error("A boolean autoSettleLaneSessionsOnPrMerge setting is required.");
      }
      const ctx = getCtx();
      const db = requireAppContextValue(ctx, "db");
      return setSessionLifecycleSettings({
        db,
        settings: settings as SessionLifecycleSettings,
        currentPrs: ctx.prService?.listAll() ?? [],
      });
    },
  );

  handle(IPC.sessionsReadTranscriptTail, async (_event, arg: { sessionId: string; maxBytes?: number; raw?: boolean }): Promise<string> => {
    const ctx = ensureSessionContext();
    const session = ctx.sessionService.get(arg.sessionId);
    if (!session) return "";
    const maxBytes = typeof arg.maxBytes === "number" ? Math.max(1024, Math.min(16_000_000, arg.maxBytes)) : 160_000;
    const raw = arg.raw === true;
    return requirePtyService().readTranscriptTail({
      sessionId: session.id,
      maxBytes,
      raw,
      alignToLineBoundary: raw,
    });
  });

  handle(IPC.sessionsGetDelta, async (_event, arg: { sessionId: string }): Promise<SessionDeltaSummary | null> => {
    const ctx = getCtx();
    return ctx.sessionDeltaService?.getSessionDelta(arg.sessionId) ?? null;
  });

  // ── Voice-to-text dictation ──────────────────────────────────────────────
  // The transcription service is project-independent (no DB / lane deps): it
  // only needs the bundled transcribe-cli binary + model + the shared glossary. It is
  // resolved from the active context, where it is threaded as a shared
  // singleton (see main.ts).
  type TranscriptionPcmFormat = "int16" | "float32";
  const DEFAULT_TRANSCRIPTION_SAMPLE_RATE = 16_000;
  const MIN_TRANSCRIPTION_SAMPLE_RATE = 8_000;
  const MAX_TRANSCRIPTION_SAMPLE_RATE = 48_000;
  const MAX_TRANSCRIPTION_SECONDS = 5 * 60;

  const normalizeTranscriptionFormat = (format: unknown): TranscriptionPcmFormat => {
    if (format == null) return "int16";
    if (format === "int16" || format === "float32") return format;
    throw new Error("transcribe_failed: Unsupported audio format.");
  };

  const normalizeTranscriptionSampleRate = (sampleRate: unknown): number => {
    if (sampleRate == null) return DEFAULT_TRANSCRIPTION_SAMPLE_RATE;
    if (
      typeof sampleRate !== "number"
      || !Number.isFinite(sampleRate)
      || sampleRate < MIN_TRANSCRIPTION_SAMPLE_RATE
      || sampleRate > MAX_TRANSCRIPTION_SAMPLE_RATE
    ) {
      throw new Error(
        `transcribe_failed: Invalid audio sample rate; expected ${MIN_TRANSCRIPTION_SAMPLE_RATE}-${MAX_TRANSCRIPTION_SAMPLE_RATE} Hz.`,
      );
    }
    return Math.round(sampleRate);
  };

  const normalizeTranscriptionBuffer = (
    pcmValue: unknown,
    format: TranscriptionPcmFormat,
    sampleRate: number,
  ): ArrayBuffer => {
    let buffer: ArrayBuffer | null = null;
    if (pcmValue instanceof ArrayBuffer) {
      buffer = pcmValue;
    } else if (pcmValue instanceof Int16Array && format === "int16") {
      buffer = new ArrayBuffer(pcmValue.byteLength);
      new Uint8Array(buffer).set(new Uint8Array(pcmValue.buffer, pcmValue.byteOffset, pcmValue.byteLength));
    }
    if (!buffer || buffer.byteLength === 0) {
      throw new Error("empty_audio: No audio was captured.");
    }

    const bytesPerSample = format === "float32" ? 4 : 2;
    if (buffer.byteLength % bytesPerSample !== 0) {
      throw new Error("transcribe_failed: Invalid audio buffer alignment.");
    }

    const sampleCount = buffer.byteLength / bytesPerSample;
    if (sampleCount / sampleRate > MAX_TRANSCRIPTION_SECONDS) {
      throw new Error(`transcribe_failed: Dictation is limited to ${Math.round(MAX_TRANSCRIPTION_SECONDS / 60)} minutes.`);
    }

    return buffer;
  };

  handle(
    IPC.transcriptionTranscribe,
    async (
      _event,
      arg: { pcm: ArrayBuffer | Int16Array; sampleRate?: number; format?: "int16" | "float32" },
    ): Promise<TranscriptionResult> => {
      const service = getCtx().transcriptionService;
      if (!service) {
        throw new Error("model_not_installed: Voice model not installed");
      }
      // PCM arrives as a transferable ArrayBuffer (or a typed array when called
      // in-process from tests). Validate before constructing a typed view so a
      // malformed renderer-controlled payload cannot reach WAV encoding.
      const format = normalizeTranscriptionFormat(arg?.format);
      const sampleRate = normalizeTranscriptionSampleRate(arg?.sampleRate);
      const buffer = normalizeTranscriptionBuffer(arg?.pcm, format, sampleRate);
      const pcm = format === "float32"
        ? new Float32Array(buffer)
        : new Int16Array(buffer);
      try {
        return await service.transcribe(pcm, { sampleRate });
      } catch (error) {
        if (error instanceof TranscriptionError) {
          // Surface the typed code via the message prefix the renderer matches on.
          throw new Error(`${error.code}: ${error.message}`);
        }
        throw error;
      }
    },
  );

  handle(IPC.transcriptionStatus, async (): Promise<TranscriptionStatus> => {
    const service = getCtx().transcriptionService;
    if (!service) {
      return {
        installed: false,
        binaryInstalled: false,
        modelInstalled: false,
        downloading: false,
        binaryPath: null,
        modelPath: null,
      };
    }
    return service.getStatus();
  });

  // Download the ~464 MB speech model on demand (first dictation). Streams to
  // disk in the main process; progress is pushed to the requesting renderer.
  handle(
    IPC.transcriptionDownloadModel,
    async (event): Promise<TranscriptionStatus> => {
      const service = getCtx().transcriptionService;
      if (!service) {
        throw new Error("model_not_installed: Voice model not installed");
      }
      let lastEmit = 0;
      await service.downloadModel((progress) => {
        // Throttle progress pushes to ~10/s so we don't flood IPC for a 141 MB file.
        const nowMs = Date.now();
        if (nowMs - lastEmit < 100 && progress.receivedBytes < (progress.totalBytes ?? Infinity)) {
          return;
        }
        lastEmit = nowMs;
        if (!event.sender.isDestroyed()) {
          event.sender.send(IPC.transcriptionModelDownloadProgress, progress);
        }
      });
      return service.getStatus();
    },
  );

  // Check OS-level microphone access before the renderer calls getUserMedia.
  // Electron on macOS returns a silent (all-zero) audio track instead of
  // throwing when the OS hasn't granted mic access, so we must check/request
  // the system-level permission explicitly (electron/electron#23792, #42714).
  // Windows exposes the global Win32 microphone privacy switch through
  // getMediaAccessStatus; Chromium owns any per-origin prompt.
  handle(
    IPC.transcriptionRequestMicAccess,
    async (): Promise<MicrophoneAccessResult> => {
      // `isPackaged` changes the ANSWER, not the wording: an unsigned build has
      // no TCC identity, so its refusal is not one the user can grant in
      // System Settings — the entry they see there belongs to the packaged app.
      return requestMicrophoneAccess(process.platform, systemPreferences, {
        isPackaged: app.isPackaged,
      });
    },
  );

  handle(IPC.agentChatList, async (_event, arg: AgentChatListArgs = {}): Promise<AgentChatSessionSummary[]> => {
    const ctx = getCtx();
    const service = ctx.agentChatService;
    if (!service || typeof (service as unknown as { listSessions?: unknown }).listSessions !== "function") {
      return [];
    }
    const laneId = typeof arg?.laneId === "string" ? arg.laneId.trim() : "";
    const sessionIds = Array.isArray(arg?.sessionIds)
      ? arg.sessionIds.filter((id): id is string => typeof id === "string")
      : null;
    const listOptions = {
      includeAutomation: Boolean(arg?.includeAutomation),
      ...(arg?.includeIdentity === true ? { includeIdentity: true } : {}),
      ...(sessionIds ? { sessionIds } : {}),
    };
    return await (service as unknown as {
      listSessions: (
        laneId?: string,
        options?: { includeAutomation?: boolean; includeIdentity?: boolean; sessionIds?: string[] },
      ) => Promise<AgentChatSessionSummary[]>;
    }).listSessions(laneId || undefined, listOptions);
  });

  handle(IPC.agentChatGetSummary, async (_event, arg: AgentChatGetSummaryArgs): Promise<AgentChatSessionSummary | null> => {
    const ctx = ensureAgentChatContext();
    return await ctx.agentChatService.getSessionSummary(arg?.sessionId ?? "");
  });

  handle(IPC.agentChatCreate, async (_event, arg: AgentChatCreateArgs): Promise<AgentChatSession> => {
    const ctx = ensureAgentChatContext();
    return await ctx.agentChatService.createSession(withoutRendererRuntimeActor(arg));
  });

  handle(IPC.agentChatLaunch, async (_event, arg: AgentChatLaunchArgs): Promise<AgentChatSession> => {
    const ctx = ensureAgentChatContext();
    return await ctx.agentChatService.launchHeadless(withoutRendererRuntimeActor(arg));
  });

  // Launch a tracked CLI/terminal agent with Linear issues attached *before* the
  // process spawns. The new terminal's own session id doubles as the Linear
  // link key, so `getSessionLinearEnv` injects ADE_LINEAR_ISSUE_IDS +
  // ADE_LINEAR_CONTEXT_FILE into the PTY env (the agent reads/updates its issue
  // via `ade linear`, no token needed). The kickoff prompt is built into the
  // provider's startup command / initialInput.
  handle(IPC.agentChatLaunchCli, async (_event, arg: AgentChatLaunchCliArgs): Promise<AgentChatLaunchCliResult> => {
    const ctx = getCtx();
    if (!ctx.laneService) {
      throw new Error("agentChat.launchCli requires an active project runtime lane service.");
    }
    if (!ctx.ptyService) {
      throw new Error("agentChat.launchCli requires an active terminal (pty) service.");
    }
    const agentChatService = ctx.agentChatService;
    return launchAgentChatCli(withoutRendererRuntimeActor(arg), {
      laneService: ctx.laneService,
      ptyService: ctx.ptyService,
      logger: ctx.logger,
      ...(agentChatService
        ? { pickAccount: (provider: string, modelId: string | null) => agentChatService.pickNewCliSessionAccount(provider, modelId) }
        : {}),
    });
  });

  handle(IPC.agentChatSuggestLaneName, async (_event, arg: unknown): Promise<string> => {
    const ctx = ensureAgentChatContext();
    return await ctx.agentChatService.suggestLaneNameFromPrompt(parseAgentChatSuggestLaneNameArgs(arg));
  });
  handle(IPC.agentChatGenerateAutoLaneIdentity, async (
    _event,
    arg: unknown,
  ): Promise<AutoLaneIdentitySuggestion> => {
    const ctx = ensureAgentChatContext();
    return await ctx.agentChatService.generateAutoLaneIdentity(parseAgentChatSuggestLaneNameArgs(arg));
  });
  handle(IPC.agentChatResolveBranchVars, async (_event, arg: unknown): Promise<ResolveLaneBranchVarsResult> => {
    const ctx = ensureAgentChatContext();
    return await ctx.agentChatService.resolveBranchVars(parseResolveLaneBranchVarsArgs(arg));
  });

  handle(IPC.agentChatParallelLaunchStateGet, async (_event, arg: unknown): Promise<AgentChatParallelLaunchState | null> => {
    const ctx = ensureDbContext();
    const { projectRoot, parentLaneId } = parseAgentChatParallelLaunchStateArgs(arg);
    const key = agentChatParallelLaunchStateKey(projectRoot, parentLaneId);
    return normalizeAgentChatParallelLaunchState(
      ctx.db.getJson<AgentChatParallelLaunchState | null>(key),
      parentLaneId,
    );
  });

  handle(IPC.agentChatParallelLaunchStateSet, async (_event, arg: AgentChatSetParallelLaunchStateArgs): Promise<void> => {
    const ctx = ensureDbContext();
    const { projectRoot, parentLaneId } = parseAgentChatParallelLaunchStateArgs(arg);
    const key = agentChatParallelLaunchStateKey(projectRoot, parentLaneId);
    const nextState = normalizeAgentChatParallelLaunchState(arg?.state ?? null, parentLaneId);
    ctx.db.setJson(key, nextState);
  });

  handle(IPC.agentChatDraftsList, async (): Promise<DraftEntry[]> => {
    return listDrafts(ensureDbContext().db);
  });

  handle(IPC.agentChatDraftsCreate, async (
    _event,
    arg: DraftCreateArgs,
  ): Promise<DraftEntry> => {
    // The renderer is the person's own composer.
    return createDraft(ensureDbContext().db, arg, { createdByPerson: true });
  });

  handle(IPC.agentChatDraftsDelete, async (
    _event,
    arg: DraftDeleteArgs,
  ): Promise<boolean> => {
    return deleteDraft(ensureDbContext().db, arg?.id ?? "");
  });

  handle(IPC.agentChatDraftsUpdate, async (
    _event,
    arg: DraftUpdateArgs,
  ): Promise<DraftEntry | null> => {
    return updateDraft(ensureDbContext().db, arg, { byPerson: true });
  });

  handle(IPC.agentChatDraftsClaim, async (
    _event,
    arg: DraftClaimArgs,
  ): Promise<DraftEntry | null> => {
    return claimDraft(ensureDbContext().db, arg?.id ?? "");
  });

  handle(IPC.agentChatDraftsSendNow, async (
    _event,
    arg: DraftDeleteArgs,
  ): Promise<{ ok: boolean; error?: string }> => {
    return await ensureAgentChatContext().agentChatService.sendDraftNow(arg?.id ?? "");
  });

  handle(IPC.agentChatTypeIntoCli, async (
    _event,
    arg: AgentCliTypeArgs,
  ): Promise<AgentCliTypeResult> => {
    return await ensureAgentChatContext().agentChatService.typeIntoAgentCliWhenFree({
      sessionId: arg?.sessionId ?? "",
      text: arg?.text ?? "",
      holdUntilFree: arg?.holdUntilFree === true,
      ...(typeof arg?.clientMessageId === "string" ? { clientMessageId: arg.clientMessageId } : {}),
    });
  });

  handle(IPC.agentChatHandoff, async (_event, arg: AgentChatHandoffArgs): Promise<AgentChatHandoffResult> => {
    const ctx = ensureAgentChatContext();
    return await ctx.agentChatService.handoffSession(withoutRendererRuntimeActor(arg));
  });

  handle(IPC.agentChatStartSideChat, async (_event, arg: AgentChatStartSideChatArgs): Promise<AgentChatStartSideChatResult> => {
    const ctx = ensureAgentChatContext();
    return await ctx.agentChatService.startSideChat(withoutRendererRuntimeActor(arg));
  });

  handle(IPC.agentChatEndSideChat, async (_event, arg: AgentChatEndSideChatArgs): Promise<AgentChatEndSideChatResult> => {
    const ctx = ensureAgentChatContext();
    return await ctx.agentChatService.endSideChat(arg);
  });

  handle(IPC.agentChatGetRootFullAccess, async (): Promise<AgentChatRootFullAccessState> => {
    const ctx = ensureAgentChatContext();
    return await ctx.agentChatService.getRootFullAccess();
  });

  handle(IPC.agentChatSetRootFullAccess, async (_event, arg: AgentChatSetRootFullAccessArgs): Promise<AgentChatRootFullAccessState> => {
    const ctx = ensureAgentChatContext();
    return await ctx.agentChatService.setRootFullAccess(arg);
  });

  handle(
    IPC.agentChatPrepareCrossMachineHandoff,
    async (_event, arg: AgentChatPrepareCrossMachineHandoffArgs): Promise<AgentChatPrepareCrossMachineHandoffResult> => {
      const ctx = ensureAgentChatContext();
      return await ctx.agentChatService.prepareCrossMachineHandoff(arg);
    },
  );

  handle(
    IPC.agentChatValidateCrossMachineSource,
    async (_event, arg: AgentChatValidateCrossMachineSourceArgs): Promise<void> => {
      const ctx = ensureAgentChatContext();
      await ctx.agentChatService.validateCrossMachineSource(arg);
    },
  );

  handle(
    IPC.agentChatMarkCrossMachineHandoff,
    async (_event, arg: AgentChatMarkCrossMachineHandoffArgs): Promise<void> => {
      const ctx = ensureAgentChatContext();
      await ctx.agentChatService.markCrossMachineHandoff(arg);
    },
  );

  // The brain-owned move. These handlers only answer when no runtime is bound
  // (the preload routes a bound or pinned chat to its brain first); the
  // desktop's in-process service has no transport, so `start` refuses there
  // with a plain message rather than pretending to move anything.
  handle(
    IPC.agentChatGetCrossMachineHandoffOptions,
    async (_event, arg: AgentChatCrossMachineHandoffSessionArgs): Promise<AgentChatCrossMachineHandoffOptionsResult> =>
      await ensureAgentChatContext().agentChatService.getCrossMachineHandoffOptions(arg),
  );
  handle(
    IPC.agentChatPreviewCrossMachineHandoff,
    async (_event, arg: AgentChatPreviewCrossMachineHandoffArgs): Promise<AgentChatPreviewCrossMachineHandoffResult> =>
      await ensureAgentChatContext().agentChatService.previewCrossMachineHandoff(arg),
  );
  handle(
    IPC.agentChatStartCrossMachineHandoff,
    async (_event, arg: AgentChatStartCrossMachineHandoffArgs): Promise<AgentChatCrossMachineHandoffRecord> => {
      // Who asked is never taken from the renderer: a window is the person.
      return await ensureAgentChatContext().agentChatService.startCrossMachineHandoff({
        ...withoutCrossMachineCallerFields(arg ?? ({} as AgentChatStartCrossMachineHandoffArgs)),
        requestedBy: "user",
      });
    },
  );
  handle(
    IPC.agentChatCancelCrossMachineHandoff,
    async (_event, arg: AgentChatCrossMachineHandoffSessionArgs): Promise<AgentChatCrossMachineHandoffRecord | null> =>
      await ensureAgentChatContext().agentChatService.cancelCrossMachineHandoff(arg),
  );
  handle(
    IPC.agentChatRetryCrossMachineHandoff,
    async (_event, arg: AgentChatCrossMachineHandoffSessionArgs): Promise<AgentChatCrossMachineHandoffRecord> =>
      await ensureAgentChatContext().agentChatService.retryCrossMachineHandoff(arg),
  );
  handle(
    IPC.agentChatResolveCrossMachineHandoffApproval,
    async (_event, arg: AgentChatResolveCrossMachineHandoffApprovalArgs): Promise<AgentChatCrossMachineHandoffRecord | null> =>
      await ensureAgentChatContext().agentChatService.resolveCrossMachineHandoffApproval(arg),
  );
  handle(
    IPC.agentChatAcknowledgeCrossMachineHandoff,
    async (_event, arg: AgentChatAcknowledgeCrossMachineHandoffArgs): Promise<AgentChatCrossMachineHandoffRecord | null> =>
      await ensureAgentChatContext().agentChatService.acknowledgeCrossMachineHandoff(arg),
  );
  handle(
    IPC.agentChatStartCrossMachineBatchMove,
    async (_event, arg: AgentChatCrossMachineBatchMoveArgs): Promise<AgentChatCrossMachineBatchMoveRecord> =>
      // A window is the person; who asked is never taken from the renderer.
      await ensureAgentChatContext().agentChatService.startCrossMachineBatchMove({
        ...withoutCrossMachineCallerFields(arg ?? ({} as AgentChatCrossMachineBatchMoveArgs)),
        requestedBy: "user",
      }),
  );
  handle(
    IPC.agentChatGetCrossMachineBatchMove,
    async (_event, arg: AgentChatGetCrossMachineBatchMoveArgs): Promise<AgentChatCrossMachineBatchMoveRecord | null> =>
      await ensureAgentChatContext().agentChatService.getCrossMachineBatchMove(arg),
  );
  handle(
    IPC.agentChatRetryCrossMachineBatchMove,
    async (_event, arg: AgentChatRetryCrossMachineBatchMoveArgs): Promise<AgentChatCrossMachineBatchMoveRecord> =>
      await ensureAgentChatContext().agentChatService.retryCrossMachineBatchMove(arg),
  );
  handle(
    IPC.agentChatCrossMachineBatchSourceChanged,
    async (_event, arg: AgentChatCrossMachineBatchSourceChangedArgs): Promise<AgentChatCrossMachineBatchSourceChangedResult> =>
      await ensureAgentChatContext().agentChatService.crossMachineBatchSourceChanged(arg),
  );
  handle(
    IPC.agentChatResolveCrossMachineBatchMoveApproval,
    async (_event, arg: AgentChatResolveCrossMachineBatchMoveApprovalArgs): Promise<AgentChatCrossMachineBatchMoveRecord> =>
      await ensureAgentChatContext().agentChatService.resolveCrossMachineBatchMoveApproval(arg),
  );

  handle(IPC.agentChatSend, async (_event, arg: AgentChatSendArgs): Promise<void> => {
    const ctx = ensureAgentChatContext();
    // Host-only metadata is stripped at the boundary. `scheduledWake` and
    // `usageLimitResume: "manual"` exempt a message from the auto-resume cancel
    // sweep, which is the host telling itself it already dealt with the durable
    // row. A renderer (or a replayed payload) claiming either one is just a
    // user message, and honouring it would leave the resume armed through real
    // activity to fire unattended later. The host's own resume-now path builds
    // its metadata inside the service and never crosses this boundary.
    const metadata = stripHostOnlyChatMetadata(
      arg?.metadata as Record<string, unknown> | null | undefined,
    );
    await ctx.agentChatService.sendMessage(
      { ...arg, ...(metadata ? { metadata } : { metadata: undefined }) } as AgentChatSendArgs,
      { awaitDispatch: true },
    );
  });

  handle(IPC.agentChatSteer, async (_event, arg: AgentChatSteerArgs): Promise<AgentChatSteerResult> => {
    const ctx = ensureAgentChatContext();
    // Same boundary strip as `agentChatSend`: the accepted branch of the steer
    // queue is a dispatch commit point too, so a caller-asserted host-only
    // marker would exempt this message from the auto-resume cancel sweep.
    const metadata = stripHostOnlyChatMetadata(
      arg?.metadata as Record<string, unknown> | null | undefined,
    );
    return await ctx.agentChatService.steerUserMessage(
      { ...arg, ...(metadata ? { metadata } : { metadata: undefined }) } as AgentChatSteerArgs,
    );
  });

  handle(IPC.agentChatCancelSteer, async (_event, arg: unknown): Promise<void> => {
    const ctx = ensureAgentChatContext();
    await ctx.agentChatService.cancelSteer(parseAgentChatCancelSteerArgs(arg));
  });

  handle(IPC.agentChatEditSteer, async (_event, arg: unknown): Promise<void> => {
    const ctx = ensureAgentChatContext();
    await ctx.agentChatService.editSteer(parseAgentChatEditSteerArgs(arg));
  });

  handle(IPC.agentChatMoveSteer, async (_event, arg: unknown): Promise<void> => {
    const ctx = ensureAgentChatContext();
    await ctx.agentChatService.moveSteer(parseAgentChatMoveSteerArgs(arg));
  });

  handle(IPC.agentChatDispatchSteer, async (_event, arg: unknown): Promise<AgentChatDispatchSteerResult> => {
    const ctx = ensureAgentChatContext();
    return await ctx.agentChatService.dispatchSteer(parseAgentChatDispatchSteerArgs(arg));
  });

  handle(IPC.agentChatCancelDispatchedSteer, async (_event, arg: unknown): Promise<AgentChatCancelDispatchedSteerResult> => {
    const ctx = ensureAgentChatContext();
    return await ctx.agentChatService.cancelDispatchedSteer(parseAgentChatCancelDispatchedSteerArgs(arg));
  });

  handle(IPC.agentChatInterrupt, async (_event, arg: unknown): Promise<AgentChatInterruptResult> => {
    const ctx = ensureAgentChatContext();
    if (!arg || typeof arg !== "object" || typeof (arg as { sessionId?: unknown }).sessionId !== "string") {
      throw new Error("A chat session id is required.");
    }
    const rawMode = (arg as { mode?: unknown }).mode;
    if (rawMode !== undefined && !isAgentChatStopMode(rawMode)) {
      throw new Error("Invalid chat stop mode.");
    }
    const request: AgentChatInterruptArgs = {
      sessionId: (arg as { sessionId: string }).sessionId,
      ...(rawMode ? { mode: rawMode } : {}),
    };
    return await ctx.agentChatService.interrupt(request);
  });

  handle(IPC.agentChatRestartSession, async (_event, arg: unknown): Promise<AgentChatRestartSessionResult> => {
    const ctx = ensureAgentChatContext();
    const record = arg && typeof arg === "object" ? arg as Record<string, unknown> : null;
    if (!record || typeof record.sessionId !== "string" || !record.sessionId.trim()) {
      throw new Error("A chat session id is required.");
    }
    return await ctx.agentChatService.restartSession({
      sessionId: record.sessionId,
      ...(record.stopFirst === true ? { stopFirst: true } : {}),
      ...(record.afterTurn === true ? { afterTurn: true } : {}),
    });
  });

  handle(IPC.agentChatStopTask, async (_event, arg: unknown): Promise<AgentChatStopTaskResult> => {
    const ctx = ensureAgentChatContext();
    if (
      !arg
      || typeof arg !== "object"
      || typeof (arg as { sessionId?: unknown }).sessionId !== "string"
      || typeof (arg as { taskId?: unknown }).taskId !== "string"
    ) {
      throw new Error("A chat session id and task id are required.");
    }
    return await ctx.agentChatService.stopTask({
      sessionId: (arg as { sessionId: string }).sessionId,
      taskId: (arg as { taskId: string }).taskId,
    });
  });

  handle(IPC.agentChatMessageSubagent, async (_event, arg: unknown): Promise<AgentChatMessageSubagentResult> => {
    const ctx = ensureAgentChatContext();
    const record = arg && typeof arg === "object" ? arg as Record<string, unknown> : null;
    if (!record || typeof record.sessionId !== "string" || typeof record.taskId !== "string" || typeof record.text !== "string") {
      throw new Error("A chat session id, subagent task id and message text are required.");
    }
    return await ctx.agentChatService.messageSubagent({
      sessionId: record.sessionId,
      taskId: record.taskId,
      text: record.text,
    });
  });

  handle(IPC.agentChatControlSubagent, async (_event, arg: unknown): Promise<AgentChatControlSubagentResult> => {
    const ctx = ensureAgentChatContext();
    const record = arg && typeof arg === "object" ? arg as Record<string, unknown> : null;
    if (!record || typeof record.sessionId !== "string" || typeof record.taskId !== "string" || typeof record.action !== "string") {
      throw new Error("A chat session id, subagent task id and action are required.");
    }
    // The allowlist lives with the Muse control mapping (`museSubagentControlRequest`),
    // so this early reject and the service's own refusal agree.
    if (!isAgentChatSubagentControlAction(record.action)) {
      throw new Error(`Unknown subagent control action: ${record.action}.`);
    }
    return await ctx.agentChatService.controlSubagent({
      sessionId: record.sessionId,
      taskId: record.taskId,
      action: record.action,
      ...(typeof record.childId === "string" ? { childId: record.childId } : {}),
      ...(typeof record.attempt === "number" ? { attempt: record.attempt } : {}),
      ...(typeof record.reason === "string" ? { reason: record.reason } : {}),
    });
  });

  handle(IPC.agentChatRestoreCancelledQueue, async (
    _event,
    arg: unknown,
  ): Promise<AgentChatRestoreCancelledQueueResult> => {
    const ctx = ensureAgentChatContext();
    if (
      !arg
      || typeof arg !== "object"
      || typeof (arg as { sessionId?: unknown }).sessionId !== "string"
      || typeof (arg as { recoveryId?: unknown }).recoveryId !== "string"
    ) {
      throw new Error("A chat session id and queue recovery id are required.");
    }
    return await ctx.agentChatService.restoreCancelledQueue({
      sessionId: (arg as { sessionId: string }).sessionId,
      recoveryId: (arg as { recoveryId: string }).recoveryId,
    });
  });

  handle(IPC.agentChatRecoverTurn, async (
    _event,
    arg: unknown,
  ): Promise<AgentChatRecoverTurnResult> => {
    const ctx = ensureAgentChatContext();
    const request = parseAgentChatRecoverTurnArgs(arg);
    await ctx.agentChatService.assertRecoveryTargetOwned({
      sessionId: request.sessionId,
      turnId: request.turnId,
    });
    return await ctx.agentChatService.recoverTurn(request);
  });

  handle(IPC.agentChatRecoverCodexTurn, async (
    _event,
    arg: unknown,
  ): Promise<AgentChatRecoverCodexTurnResult> => {
    const ctx = ensureAgentChatContext();
    const request = parseAgentChatRecoverCodexTurnArgs(arg);
    await ctx.agentChatService.assertRecoveryTargetOwned({
      sessionId: request.sessionId,
      turnId: request.turnId,
    });
    return await ctx.agentChatService.recoverCodexTurn(request);
  });

  handle(IPC.agentChatResolveUnprocessedMessage, async (
    _event,
    arg: unknown,
  ): Promise<AgentChatResolveUnprocessedMessageResult> => {
    const ctx = ensureAgentChatContext();
    const request = parseAgentChatResolveUnprocessedMessageArgs(arg);
    await ctx.agentChatService.assertRecoveryTargetOwned({
      sessionId: request.sessionId,
      steerId: request.steerId,
    });
    return await ctx.agentChatService.resolveUnprocessedMessage(request);
  });

  handle(IPC.agentChatReactToMessage, async (
    _event,
    arg: unknown,
  ): Promise<AgentChatReactToMessageResult> => {
    const ctx = ensureAgentChatContext();
    const record = requireRecord(arg, "Agent chat reaction request");
    const emoji = record.emoji === null || record.emoji === "" ? null : normalizeChatReactionEmoji(record.emoji);
    if (record.emoji !== null && record.emoji !== "" && !emoji) {
      throw new AdeExpectedError("Pick a reaction from the set.", "user");
    }
    const part = record.part == null ? undefined : normalizeChatReactionPart(record.part);
    if (record.part != null && !part) {
      throw new AdeExpectedError("The selected part of the message could not be read.", "user");
    }
    // The service checks the target's length and finds it in the transcript.
    return await ctx.agentChatService.reactToMessage({
      sessionId: parseAgentChatRecoveryIdentifier(record.sessionId, "sessionId"),
      targetKey: typeof record.targetKey === "string" ? record.targetKey : "",
      emoji,
      ...(part ? { part } : {}),
    });
  });

  handle(IPC.agentChatApprove, async (_event, arg: AgentChatApproveArgs): Promise<void> => {
    const ctx = ensureAgentChatContext();
    await ctx.agentChatService.approveToolUse(arg);
  });

  handle(IPC.agentChatRespondToInput, async (_event, arg: AgentChatRespondToInputArgs): Promise<AgentChatRespondToInputResult | void> => {
    const ctx = ensureAgentChatContext();
    return await ctx.agentChatService.respondToInput({ ...arg, runtimeActor: undefined });
  });

  handle(IPC.agentChatGetMcpApp, async (_event, arg: McpAppGetArgs): Promise<McpAppGetResult> => {
    const ctx = ensureAgentChatContext();
    return ctx.agentChatService.getMcpApp(arg);
  });

  handle(IPC.agentChatMcpAppRequest, async (_event, arg: McpAppRequestArgs): Promise<McpAppRequestResult> => {
    const ctx = ensureAgentChatContext();
    return ctx.agentChatService.mcpAppRequest(arg);
  });

  handle(IPC.agentChatListMcpAppGrants, async (_event, arg: McpAppGrantsArgs): Promise<McpAppGrantsResult> => {
    const ctx = ensureAgentChatContext();
    return ctx.agentChatService.listMcpAppGrants(arg);
  });

  handle(IPC.agentChatRevokeMcpAppGrant, async (_event, arg: McpAppRevokeGrantArgs): Promise<McpAppGrantsResult> => {
    const ctx = ensureAgentChatContext();
    return ctx.agentChatService.revokeMcpAppGrant(arg);
  });

  handle(
    IPC.agentChatDismissPendingInput,
    async (_event, arg: AgentChatDismissPendingInputArgs): Promise<void> => {
      const ctx = ensureAgentChatContext();
      await ctx.agentChatService.dismissPendingInput(arg);
    },
  );

  handle(IPC.agentChatLaunchDefaults, async (): Promise<AgentChatLaunchDefaults | null> => {
    const ctx = ensureAgentChatContext();
    return ctx.agentChatService.getLaunchDefaults();
  });

  handle(IPC.agentChatModels, async (_event, arg: AgentChatModelsArgs): Promise<AgentChatModelInfo[]> => {
    const ctx = ensureAgentChatContext();
    return await ctx.agentChatService.getAvailableModels(arg);
  });

  handle(IPC.agentChatModelCatalog, async (_event, arg: unknown) => {
    const ctx = ensureAgentChatContext();
    requestAgentToolForCatalogRead(arg);
    return await ctx.agentChatService.getModelCatalog(arg && typeof arg === "object" ? arg as never : undefined);
  });

  handle(IPC.agentChatArchive, async (_event, arg: AgentChatArchiveArgs): Promise<void> => {
    const ctx = ensureAgentChatContext();
    await ctx.agentChatService.archiveSession(arg);
  });

  handle(IPC.agentChatUnarchive, async (_event, arg: AgentChatArchiveArgs): Promise<void> => {
    const ctx = ensureAgentChatContext();
    await ctx.agentChatService.unarchiveSession(arg);
  });

  handle(IPC.agentChatDelete, async (_event, arg: AgentChatDeleteArgs): Promise<AgentChatDeleteResult> => {
    const ctx = ensureAgentChatContext();
    return await ctx.agentChatService.deleteSession(arg);
  });

  handle(IPC.agentChatListDeleted, async (_event, arg: DeletedChatListArgs): Promise<DeletedChatListResult> =>
    ensureAgentChatContext().agentChatService.listDeletedChats(arg ?? {}));

  handle(IPC.agentChatGetDeletedDetail, async (_event, arg: DeletedChatDetailArgs): Promise<ExternalSessionDetail> =>
    ensureAgentChatContext().agentChatService.getDeletedChatDetail(arg));

  handle(IPC.agentChatReopenDeleted, async (_event, arg: DeletedChatReopenArgs): Promise<DeletedChatReopenResult> =>
    ensureAgentChatContext().agentChatService.reopenDeletedChat(arg));

  handle(IPC.agentChatRemoveDeleted, async (_event, arg: DeletedChatRemoveArgs): Promise<DeletedChatRemoveResult> =>
    ensureAgentChatContext().agentChatService.removeDeletedChats(arg));

  // One archive across lanes, chats, and shells (Settings → Archive). Built
  // from the window's own services; a runtime-bound window never reaches these
  // handlers because the preload routes `archive.*` to the runtime action.
  const ensureArchiveService = () => {
    const ctx = getCtx();
    requireAppContextServices(ctx, ["db", "laneService", "sessionService", "ptyService"] as const);
    return createArchiveService(ctx);
  };

  handle(IPC.archiveList, async (_event, arg: unknown): Promise<ArchiveListResult> =>
    ensureArchiveService().list(arg));

  handle(IPC.archiveSummary, async (_event, arg: unknown): Promise<ArchiveSummary> =>
    ensureArchiveService().summary(arg));

  handle(IPC.archiveRestore, async (_event, arg: unknown): Promise<ArchiveActionResult> =>
    ensureArchiveService().restore(arg));

  handle(IPC.archiveDelete, async (_event, arg: unknown): Promise<ArchiveActionResult> =>
    ensureArchiveService().delete(arg));

  handle(IPC.agentChatClaudePluginUiGet, async (_event, arg: ClaudePluginUiGetArgs): Promise<ClaudePluginUiSnapshot> => {
    return ensureAgentChatContext().agentChatService.getClaudePluginUi(arg);
  });

  handle(IPC.agentChatClaudePluginUiAct, async (_event, arg: ClaudePluginUiActArgs): Promise<ClaudePluginUiActResult> => {
    return ensureAgentChatContext().agentChatService.actOnClaudePluginUi(arg);
  });

  handle(IPC.agentChatCopilotShellAuthGet, async (_event, arg: CopilotShellAuthGetArgs): Promise<CopilotShellAuthPrompt[]> => {
    return ensureAgentChatContext().agentChatService.getCopilotShellAuthPrompts(arg);
  });

  // The answer is a secret: it is redacted from IPC traces (ipcChannelRedaction.ts).
  handle(IPC.agentChatCopilotShellAuthAnswer, async (_event, arg: CopilotShellAuthAnswerArgs): Promise<CopilotShellAuthAnswerResult> => {
    return ensureAgentChatContext().agentChatService.answerCopilotShellAuthPrompt(arg);
  });

  handle(IPC.agentChatThreadCommentsList, async (_event, arg: ChatThreadCommentListArgs): Promise<ChatThreadComment[]> => {
    return ensureAgentChatContext().agentChatService.listThreadComments(arg);
  });

  handle(IPC.agentChatThreadCommentsCreate, async (_event, arg: ChatThreadCommentCreateArgs): Promise<ChatThreadComment> => {
    return ensureAgentChatContext().agentChatService.createThreadComment(arg);
  });

  handle(IPC.agentChatThreadCommentsUpdate, async (_event, arg: ChatThreadCommentUpdateArgs): Promise<ChatThreadComment> => {
    return ensureAgentChatContext().agentChatService.updateThreadComment(arg);
  });

  handle(IPC.agentChatThreadCommentsDelete, async (_event, arg: ChatThreadCommentDeleteArgs): Promise<{ deleted: boolean }> => {
    return ensureAgentChatContext().agentChatService.deleteThreadComment(arg);
  });

  handle(IPC.agentChatUpdateSession, async (_event, arg: AgentChatUpdateSessionArgs): Promise<AgentChatSession> => {
    const ctx = ensureAgentChatContext();
    return await ctx.agentChatService.updateSession(withoutRendererRuntimeActor(arg));
  });

  handle(
    IPC.agentChatRegenerateSessionMetadata,
    async (_event, arg: AgentChatRegenerateSessionMetadataArgs): Promise<AgentChatRegenerateSessionMetadataResult> => {
      const ctx = ensureAgentChatContext();
      return await ctx.agentChatService.regenerateSessionMetadata(arg);
    },
  );

  handle(
    IPC.agentChatRecoverContinuity,
    async (_event, arg: AgentChatRecoverContinuityArgs): Promise<AgentChatContinuityRecoveryResult> => {
      const ctx = ensureAgentChatContext();
      return ctx.agentChatService.recoverContinuity(arg);
    },
  );

  handle(
    IPC.agentChatCreateScheduledWork,
    async (_event, arg: AgentChatCreateScheduledWorkArgs): Promise<AgentChatCreateScheduledWorkResult> => {
      const ctx = ensureAgentChatContext();
      return ctx.agentChatService.createScheduledWork(arg);
    },
  );

  handle(
    IPC.agentChatListScheduledWork,
    async (_event, arg: AgentChatListScheduledWorkArgs): Promise<AgentChatScheduledWorkItem[]> => {
      const ctx = ensureAgentChatContext();
      return ctx.agentChatService.listScheduledWork(arg);
    },
  );

  handle(
    IPC.agentChatCancelScheduledWork,
    async (_event, arg: AgentChatCancelScheduledWorkArgs): Promise<AgentChatCancelScheduledWorkResult> => {
      const ctx = ensureAgentChatContext();
      return ctx.agentChatService.cancelScheduledWork(arg);
    },
  );

  handle(
    IPC.agentChatResumeUsageLimitNow,
    async (
      _event,
      arg: AgentChatResumeUsageLimitNowArgs,
    ): Promise<AgentChatResumeUsageLimitNowResult> => {
      const ctx = ensureAgentChatContext();
      return ctx.agentChatService.resumeUsageLimitNow(arg);
    },
  );

  handle(
    IPC.agentChatContinueUsageLimitOnAlternate,
    async (
      _event,
      arg: AgentChatContinueUsageLimitOnAlternateArgs,
    ): Promise<AgentChatContinueUsageLimitOnAlternateResult> => {
      const ctx = ensureAgentChatContext();
      return ctx.agentChatService.continueUsageLimitOnAlternate(arg);
    },
  );

  handle(
    IPC.agentChatSwitchAccount,
    async (_event, arg: AgentChatSwitchAccountArgs): Promise<AgentChatSwitchAccountResult> => {
      const ctx = ensureAgentChatContext();
      return ctx.agentChatService.switchAccount(arg);
    },
  );

  handle(
    IPC.agentChatGetFallbackChain,
    async (_event, arg: AgentChatGetFallbackChainArgs): Promise<AgentChatFallbackChainView> => {
      const ctx = ensureAgentChatContext();
      return ctx.agentChatService.getFallbackChain(arg);
    },
  );

  handle(
    IPC.agentChatSetFallbackChain,
    async (_event, arg: AgentChatSetFallbackChainArgs): Promise<AgentChatFallbackChainView> => {
      const ctx = ensureAgentChatContext();
      return ctx.agentChatService.setFallbackChain(withoutRendererRuntimeActor(arg));
    },
  );

  handle(
    IPC.agentChatSetScheduledWorkPaused,
    async (_event, arg: AgentChatSetScheduledWorkPausedArgs): Promise<AgentChatSetScheduledWorkPausedResult> => {
      const ctx = ensureAgentChatContext();
      return ctx.agentChatService.setScheduledWorkPaused(arg);
    },
  );

  handle(
    IPC.agentChatSetScheduledWorkItemPaused,
    async (
      _event,
      arg: AgentChatSetScheduledWorkItemPausedArgs,
    ): Promise<AgentChatSetScheduledWorkItemPausedResult> => {
      const ctx = ensureAgentChatContext();
      return ctx.agentChatService.setScheduledWorkItemPaused(arg);
    },
  );

  handle(
    IPC.agentChatRunScheduledWorkNow,
    async (_event, arg: AgentChatRunScheduledWorkNowArgs): Promise<AgentChatRunScheduledWorkNowResult> => {
      const ctx = ensureAgentChatContext();
      return ctx.agentChatService.runScheduledWorkNow(arg);
    },
  );

  handle(IPC.agentChatWarmupModel, async (_event, arg: { sessionId: string; modelId: string }): Promise<void> => {
    const ctx = ensureAgentChatContext();
    return ctx.agentChatService.warmupModel(arg);
  });

  handle(IPC.agentChatPrewarmDraft, async (_event, arg: AgentChatPrewarmDraftArgs): Promise<AgentChatPrewarmDraftResult> => {
    const ctx = ensureAgentChatContext();
    return ctx.agentChatService.prewarmDraft(withoutRendererRuntimeActor(arg));
  });

  handle(IPC.agentChatSlashCommands, async (_event, arg: AgentChatSlashCommandsArgs): Promise<AgentChatSlashCommand[]> => {
    const ctx = ensureAgentChatContext();
    return ctx.agentChatService.getSlashCommands(arg);
  });

  handle(IPC.agentChatCodexGetGoal, async (_event, arg: AgentChatCodexGetGoalArgs): Promise<CodexThreadGoal | null> => {
    const ctx = ensureAgentChatContext();
    return ctx.agentChatService.getCodexGoal(arg);
  });

  handle(IPC.agentChatCodexSetGoalStatus, async (_event, arg: AgentChatCodexSetGoalStatusArgs): Promise<CodexThreadGoal | null> => {
    const ctx = ensureAgentChatContext();
    return ctx.agentChatService.setCodexGoalStatus(withoutRendererRuntimeActor(arg));
  });

  handle(IPC.agentChatCodexRealtimeStart, async (_event, arg: AgentChatCodexRealtimeStartArgs): Promise<AgentChatCodexRealtimeStartResult> => {
    const ctx = ensureAgentChatContext();
    if (!arg || typeof arg.sessionId !== "string" || typeof arg.sdp !== "string") {
      throw new Error("A chat session id and a WebRTC offer are required.");
    }
    return ctx.agentChatService.startCodexRealtime({
      sessionId: arg.sessionId,
      sdp: arg.sdp,
      preferences: arg.preferences ?? null,
    });
  });

  handle(IPC.agentChatCodexRealtimeStop, async (_event, arg: AgentChatCodexRealtimeStopArgs): Promise<void> => {
    const ctx = ensureAgentChatContext();
    if (!arg || typeof arg.sessionId !== "string") throw new Error("A chat session id is required.");
    await ctx.agentChatService.stopCodexRealtime({
      sessionId: arg.sessionId,
      ...(typeof arg.token === "string" ? { token: arg.token } : {}),
    });
  });

  handle(IPC.agentChatCodexRealtimeState, async (_event, arg: AgentChatCodexRealtimeStateArgs): Promise<AgentChatCodexRealtimeState> => {
    const ctx = ensureAgentChatContext();
    if (!arg || typeof arg.sessionId !== "string" || typeof arg.token !== "string") {
      throw new Error("A chat session id and voice token are required.");
    }
    return ctx.agentChatService.getCodexRealtimeState({ sessionId: arg.sessionId, token: arg.token });
  });

  handle(IPC.agentChatGoalControl, async (_event, arg: { op?: unknown; args?: AgentChatGoalArgs }): Promise<ChatGoal | null> => {
    const ctx = ensureAgentChatContext();
    const args = withoutRendererRuntimeActor(arg?.args ?? ({} as AgentChatGoalArgs));
    switch (arg?.op) {
      case "set": return ctx.agentChatService.setGoal(args);
      case "edit": return ctx.agentChatService.editGoal(args);
      case "pause": return ctx.agentChatService.pauseGoal(args);
      case "resume": return ctx.agentChatService.resumeGoal(args);
      case "clear": return ctx.agentChatService.clearGoal(args);
      default: throw new Error("Unknown goal action.");
    }
  });

  handle(IPC.agentChatCodexResetMemory, async (_event, arg: AgentChatCodexResetMemoryArgs): Promise<void> => {
    const ctx = ensureAgentChatContext();
    return ctx.agentChatService.resetCodexMemory(arg);
  });

  handle(IPC.agentChatCodexTerminateBackgroundTerminal, async (_event, arg: AgentChatCodexTerminateBackgroundTerminalArgs): Promise<void> => {
    const ctx = ensureAgentChatContext();
    return ctx.agentChatService.terminateCodexBackgroundTerminal(arg);
  });

  handle(IPC.agentChatListClaudePlugins, async (_event, arg: AgentChatClaudePluginsArgs = {}): Promise<AgentChatClaudePlugin[]> => {
    const ctx = ensureAgentChatContext();
    return ctx.agentChatService.listClaudePlugins(arg);
  });

  handle(IPC.agentChatListCodexPlugins, async (_event, arg: AgentChatCodexPluginsArgs = {}): Promise<AgentChatCodexPlugin[]> => {
    const ctx = ensureAgentChatContext();
    return ctx.agentChatService.listCodexPlugins(arg);
  });

  handle(IPC.agentChatListCodexHooks, async (_event, arg: AgentChatCodexPluginsArgs = {}): Promise<AgentChatCodexHook[]> => {
    const ctx = ensureAgentChatContext();
    return ctx.agentChatService.listCodexHooks(arg);
  });

  handle(IPC.agentChatReloadClaudePlugins, async (_event, arg: AgentChatReloadClaudePluginsArgs): Promise<AgentChatReloadClaudePluginsResult> => {
    const ctx = ensureAgentChatContext();
    return ctx.agentChatService.reloadClaudePlugins(arg);
  });

  handle(IPC.agentChatListClaudeOutputStyles, async (_event, arg: AgentChatClaudeOutputStylesArgs = {}): Promise<AgentChatClaudeOutputStyle[]> => {
    const ctx = ensureAgentChatContext();
    return ctx.agentChatService.listClaudeOutputStyles(arg);
  });

  handle(IPC.agentChatSetClaudeOutputStyle, async (_event, arg: AgentChatSetClaudeOutputStyleArgs): Promise<AgentChatSession> => {
    const ctx = ensureAgentChatContext();
    return await ctx.agentChatService.setClaudeOutputStyle(arg);
  });

  handle(IPC.agentChatListClaudeSessions, async (_event, arg: AgentChatClaudeSessionListArgs = {}): Promise<AgentChatClaudeSessionInfo[]> => {
    const ctx = ensureAgentChatContext();
    return ctx.agentChatService.listClaudeSessions(arg);
  });

  handle(IPC.agentChatGetClaudeSessionInfo, async (_event, arg: AgentChatClaudeSessionInfoArgs): Promise<AgentChatClaudeSessionInfo | null> => {
    const ctx = ensureAgentChatContext();
    return ctx.agentChatService.getClaudeSessionInfo(arg);
  });

  handle(IPC.agentChatGetClaudeSessionMessages, async (_event, arg: AgentChatClaudeSessionMessagesArgs): Promise<AgentChatClaudeSessionMessage[]> => {
    const ctx = ensureAgentChatContext();
    return ctx.agentChatService.getClaudeSessionMessages(arg);
  });

  handle(IPC.agentChatGetMainTranscript, async (_event, arg: AgentChatMainTranscriptArgs): Promise<AgentChatSubagentTranscriptMessage[] | null> => {
    if (!arg || typeof arg.sessionId !== "string" || !arg.sessionId.trim().length) {
      // Only ADE's own window calls this, so a missing id is an ADE bug: worded
      // apart from the brain's "sessionId is required." answer, which the
      // expected-failure patterns drop.
      throw new Error("The main transcript read was sent without a sessionId.");
    }
    const ctx = ensureAgentChatContext();
    return ctx.agentChatService.getMainTranscript(arg);
  });

  handle(IPC.agentChatGetSubagentTranscript, async (_event, arg: AgentChatSubagentTranscriptArgs): Promise<AgentChatSubagentTranscriptMessage[] | null> => {
    const ctx = ensureAgentChatContext();
    return ctx.agentChatService.getSubagentTranscript(arg);
  });

  handle(IPC.agentChatGetContextUsage, async (_event, arg: AgentChatContextUsageArgs): Promise<AgentChatContextUsage | null> => {
    const ctx = ensureAgentChatContext();
    return ctx.agentChatService.getContextUsage(arg);
  });

  handle(IPC.agentChatGetClaudeUsage, async (_event, arg: AgentChatClaudeUsageArgs): Promise<ClaudeUsageReport> => {
    const ctx = ensureAgentChatContext();
    return ctx.agentChatService.getClaudeUsage(arg);
  });

  handle(IPC.agentChatRewindFiles, async (_event, arg: AgentChatRewindFilesArgs): Promise<AgentChatRewindFilesResult> => {
    const ctx = ensureAgentChatContext();
    return ctx.agentChatService.rewindFiles(arg);
  });

  handle(IPC.agentChatFileSearch, async (_event, arg: AgentChatFileSearchArgs): Promise<AgentChatFileSearchResult[]> => {
    const ctx = ensureAgentChatFileContext();
    const session = (await ctx.agentChatService.listSessions()).find((entry) => entry.sessionId === arg.sessionId);
    if (!session?.laneId) return [];
    const matches = await ctx.fileService.quickOpen({
      workspaceId: session.laneId,
      query: arg.query,
      limit: 20,
    });
    return matches.map((match) => ({
      path: match.path,
      score: match.score,
    }));
  });

  handle(IPC.agentChatListSubagents, async (_event, arg: AgentChatSubagentListArgs): Promise<AgentChatSubagentSnapshot[]> => {
    const ctx = ensureAgentChatContext();
    return ctx.agentChatService.listSubagents(arg);
  });

  handle(IPC.agentChatListPendingInputs, async (_event, arg: { sessionId: string }): Promise<{ requests: import("../../../shared/types").PendingInputRequest[] }> => {
    const ctx = ensureAgentChatContext();
    return ctx.agentChatService.listPendingInputs(arg);
  });

  handle(IPC.agentChatKillDroidWorker, async (_event, arg: AgentChatKillDroidWorkerArgs): Promise<void> => {
    const ctx = ensureAgentChatContext();
    return ctx.agentChatService.killDroidWorker(arg);
  });

  handle(IPC.agentChatGetSessionCapabilities, async (_event, arg: AgentChatSessionCapabilitiesArgs): Promise<AgentChatSessionCapabilities> => {
    const ctx = ensureAgentChatContext();
    return ctx.agentChatService.getSessionCapabilities(arg);
  });

  handle(IPC.agentChatSaveTempAttachment, async (_event, arg: { data: string; filename: string }): Promise<{ path: string }> => {
    const maxEncodedLength = maxBase64EncodedLength(MAX_TEMP_ATTACHMENT_BYTES);
    if (typeof arg.data === "string" && arg.data.length > maxEncodedLength) {
      throw new Error(legacyAttachmentCapMessage("Temporary attachments"));
    }
    const content = Buffer.from(arg.data, "base64");
    return saveAgentChatTempAttachmentBuffer(content, arg.filename);
  });

  handle(
    IPC.agentChatCopyTempAttachment,
    async (_event, arg: AgentChatCopyTempAttachmentArgs): Promise<{ path: string }> =>
      copyAgentChatTempAttachmentFile(arg?.sourcePath ?? "", arg?.filename ?? ""),
  );

  handle(IPC.agentChatGetTurnFileDiff, async (_event, arg: AgentChatGetTurnFileDiffArgs) => {
    const ctx = getCtx();
    // The chat's own folder: a lane chat's files are in its worktree, which
    // the main checkout does not have (a new file read there as no text).
    const cwd = (typeof arg?.sessionId === "string" ? ctx.agentChatService?.getSessionWorkingDirectory(arg.sessionId) : null)
      ?? ctx.project?.rootPath;
    if (!cwd) throw new Error("No project root");
    // Shared with the `chat.getTurnFileDiff` runtime action. Preload prefers
    // that action and falls back to this channel, so a second copy here meant
    // the fallback kept reading both sides from the same commit on an
    // uncommitted turn — every file the turn summary listed opened as
    // "no changes".
    return getTurnFileDiffFromGit(cwd, arg);
  });

  handle(IPC.agentChatGetEventHistory, async (
    _event,
    arg: { sessionId?: string; maxEvents?: number; maxBytes?: number; afterOffset?: number; historyGeneration?: number },
  ): Promise<AgentChatEventHistorySnapshot> => {
    const ctx = getCtx();
    const sessionId = typeof arg?.sessionId === "string" ? arg.sessionId.trim() : "";
    if (!sessionId) return { sessionId: "", events: [], truncated: false, sessionFound: false };
    const service = ctx.agentChatService;
    if (
      !service ||
      typeof (service as unknown as { getChatEventHistory?: unknown }).getChatEventHistory !== "function"
    ) {
      return { sessionId, events: [], truncated: false, sessionFound: false };
    }
    // Only forward maxEvents when it is a finite positive number; the service
    // layer applies its own clamp but guarding here avoids ambiguous NaN/0
    // inputs from untrusted renderer IPC.
    const rawMaxEvents = typeof arg?.maxEvents === "number" ? arg.maxEvents : undefined;
    const maxEvents =
      rawMaxEvents != null && Number.isFinite(rawMaxEvents) && rawMaxEvents > 0
        ? rawMaxEvents
        : undefined;
    const rawMaxBytes = typeof arg?.maxBytes === "number" ? arg.maxBytes : undefined;
    const maxBytes =
      rawMaxBytes != null && Number.isFinite(rawMaxBytes) && rawMaxBytes > 0
        ? rawMaxBytes
        : undefined;
    const afterOffset = Number.isSafeInteger(arg?.afterOffset) && (arg.afterOffset as number) > 0 ? arg.afterOffset : undefined;
    const historyGeneration = Number.isSafeInteger(arg?.historyGeneration) ? arg.historyGeneration : undefined;
    const options = maxEvents != null || maxBytes != null || afterOffset != null
      ? {
          ...(maxEvents != null ? { maxEvents } : {}),
          ...(maxBytes != null ? { maxBytes } : {}),
          ...(afterOffset != null && historyGeneration != null ? { afterOffset, historyGeneration } : {}),
        }
      : undefined;
    return await service.getChatEventHistory(sessionId, options);
  });

  handle(IPC.agentChatGetEventHistoryPage, async (
    _event,
    arg: Partial<AgentChatEventHistoryPageArgs>,
  ): Promise<AgentChatEventHistoryPage> => {
    const ctx = getCtx();
    const sessionId = typeof arg?.sessionId === "string" ? arg.sessionId.trim() : "";
    if (!sessionId) return { sessionId: "", events: [], startOffset: 0, hasMore: false, sessionFound: false };
    const service = ctx.agentChatService;
    if (
      !service ||
      typeof (service as unknown as { getChatEventHistoryPage?: unknown }).getChatEventHistoryPage !== "function"
    ) {
      return { sessionId, events: [], startOffset: 0, hasMore: false, sessionFound: false };
    }
    const beforeOffset = typeof arg?.beforeOffset === "number" && Number.isFinite(arg.beforeOffset)
      ? arg.beforeOffset
      : 0;
    const rawMaxBytes = typeof arg?.maxBytes === "number" ? arg.maxBytes : undefined;
    const maxBytes = rawMaxBytes != null && Number.isFinite(rawMaxBytes) && rawMaxBytes > 0
      ? rawMaxBytes
      : undefined;
    const finite = (value: unknown): number | undefined =>
      typeof value === "number" && Number.isFinite(value) ? value : undefined;
    const aroundSequence = finite(arg?.aroundSequence);
    const afterOffset = finite(arg?.afterOffset);
    return await service.getChatEventHistoryPage(sessionId, {
      beforeOffset,
      ...(maxBytes != null ? { maxBytes } : {}),
      ...(aroundSequence != null ? { aroundSequence } : {}),
      ...(afterOffset != null ? { afterOffset } : {}),
    });
  });

  handle(IPC.agentChatReadTranscript, async (
    _event,
    arg: { sessionId: string; limit?: number; since?: string },
  ) => {
    const ctx = getCtx();
    const service = ctx.agentChatService;
    if (!service || typeof (service as unknown as { readTranscript?: unknown }).readTranscript !== "function") {
      return [];
    }
    const sessionId = typeof arg?.sessionId === "string" ? arg.sessionId.trim() : "";
    if (!sessionId) return [];
    return await (service as unknown as {
      readTranscript: (
        sessionId: string,
        limit?: number,
        since?: string,
      ) => Promise<unknown>;
    }).readTranscript(sessionId, arg?.limit, arg?.since);
  });

  handle(IPC.computerUseListArtifacts, async (_event, arg: ComputerUseArtifactListArgs = {}): Promise<ComputerUseArtifactView[]> => {
    const ctx = ensureComputerUseBroker();
    return ctx.computerUseArtifactBrokerService.listArtifacts(arg);
  });

  handle(IPC.computerUseGetOwnerSnapshot, async (_event, arg: ComputerUseOwnerSnapshotArgs): Promise<ComputerUseOwnerSnapshot> => {
    const ctx = ensureComputerUseBroker();
    const resolved = await resolveComputerUseOwnerSnapshotArgs(ctx, arg);
    return buildComputerUseOwnerSnapshot({
      broker: ctx.computerUseArtifactBrokerService,
      owner: resolved.owner,
      limit: resolved.limit,
    });
  });

  handle(IPC.computerUseDeleteArtifacts, async (_event, arg: ComputerUseArtifactDeleteArgs): Promise<ComputerUseArtifactDeleteResult> => {
    const ctx = ensureComputerUseBroker();
    return ctx.computerUseArtifactBrokerService.deleteArtifacts(arg);
  });

  handle(IPC.computerUseListBrokenArtifacts, async (_event, arg: { limit?: number } = {}): Promise<ComputerUseArtifactBrokenRecord[]> => {
    const ctx = ensureComputerUseBroker();
    return ctx.computerUseArtifactBrokerService.listBrokenArtifacts(arg);
  });

  handle(IPC.computerUsePruneBrokenArtifacts, async (): Promise<ComputerUseArtifactDeleteResult> => {
    const ctx = ensureComputerUseBroker();
    return ctx.computerUseArtifactBrokerService.pruneBrokenArtifacts();
  });

  handle(IPC.computerUseRecoverArtifact, async (_event, arg: { artifactId: string }): Promise<ComputerUseArtifactView> => {
    const ctx = ensureComputerUseBroker();
    return ctx.computerUseArtifactBrokerService.recoverArtifact(arg);
  });

  handle(IPC.computerUseUpdateArtifactReview, async (_event, arg: ComputerUseArtifactReviewArgs): Promise<ComputerUseArtifactView> => {
    const ctx = ensureComputerUseBroker();
    return ctx.computerUseArtifactBrokerService.updateArtifactReview(arg);
  });

  handle(IPC.computerUseReadArtifactPreview, async (_event, arg: { uri: string }): Promise<string | null> => {
    const ctx = ensureComputerUseBroker();
    return ctx.computerUseArtifactBrokerService.readArtifactPreview(arg);
  });

  // ── Scenes ─────────────────────────────────────────────────────────────────
  // Agent-authored HTML, rendered in a sandboxed frame. See
  // `shared/chatScene.ts` for why a scene never runs in ADE's own renderer.

  // Scene work is best-effort by contract, so a failure is logged and swallowed
  // — and the logging itself must not be what throws: these channels can be
  // reached while the window has no project context to read a logger from.
  const logSceneFailure = (event: string, error: unknown): void => {
    try {
      getCtx().logger.warn(event, { err: getErrorMessage(error) });
    } catch {
      // No context, no log. The caller still gets its honest false/null.
    }
  };

  /** Same defensive shape, for a scene note that carries fields rather than an error. */
  const logSceneNote = (event: string, fields: Record<string, unknown>): void => {
    try {
      getCtx().logger.warn(event, fields);
    } catch {
      // No context, no log.
    }
  };

  /**
   * Store a scene document and hand back the URL the frame loads it from.
   *
   * Nothing is written to disk and nothing in the URL is a path — the id is a
   * key into an in-memory map that the `ade-scene:` handler reads.
   */
  handle(IPC.scenePrepare, async (_event, arg: { html?: unknown } | string): Promise<string> => {
    const html = typeof arg === "string" ? arg : typeof arg?.html === "string" ? arg.html : "";
    if (!html.length) throw new Error("A scene document is required.");
    // The renderer checks its own ceiling before it ever gets here; this is the
    // server-side one, and it lives with the rest of the scene limits rather
    // than as arithmetic at the IPC edge.
    if (Buffer.byteLength(html, "utf8") > SCENE_LIMITS.maxDocumentBytes) {
      throw new Error("This scene is too large to render.");
    }
    return prepareSceneDocument(html).url;
  });

  /**
   * Store an MCP App's page and hand back the URL its frame loads it from.
   *
   * The page is third-party HTML. Its policy is built HERE, in the main
   * process, from the origins the resource declared: the renderer passes the
   * declaration, never a policy string, and `buildMcpAppContentSecurityPolicy`
   * sanitizes it again. The page lives in its own store, under its own URL
   * host, so no scene URL can ever answer with it.
   */
  handle(IPC.mcpAppPrepare, async (_event, arg: { html?: unknown; csp?: unknown }): Promise<string> => {
    const html = typeof arg?.html === "string" ? arg.html : "";
    if (!html.length) throw new Error("An app document is required.");
    if (Buffer.byteLength(html, "utf8") > MCP_APP_LIMITS.maxDocumentBytes) {
      throw new Error("This app is too large to show.");
    }
    return prepareMcpAppDocument(html, buildMcpAppContentSecurityPolicy(arg?.csp)).url;
  });

  /**
   * Freeze a drawn scene to a PNG so scrollback shows a picture instead of a
   * frame that keeps executing.
   *
   * Captures the window that asked, not the focused one: by the time a long
   * transcript settles, focus may have moved on. A window that is hidden or
   * minimized captures empty (the known WebContentsView gotcha), so it answers
   * null rather than filing a blank image.
   */
  handle(
    IPC.sceneSnapshot,
    async (event, arg: SceneCaptureRect | null): Promise<string | null> => {
      try {
        const win = BrowserWindow.fromWebContents(event.sender);
        if (!win || win.isDestroyed() || !win.isVisible() || win.isMinimized()) return null;
        const [contentWidth, contentHeight] = win.getContentSize();
        // The renderer measured in CSS px; the crop is in DIP. See
        // `resolveSceneCaptureRect` for the zoom and the refused partial crop.
        const rect = resolveSceneCaptureRect(
          arg,
          { width: contentWidth, height: contentHeight },
          event.sender.getZoomFactor(),
        );
        if (!rect) return null;
        // Capture the webContents that measured the rect, not the window: the
        // renderer's `getBoundingClientRect()` is in its own client space.
        const image = await event.sender.capturePage(rect);
        if (image.isEmpty()) return null;
        return image.toDataURL();
      } catch (error) {
        logSceneFailure("scene.snapshot_failed", error);
        return null;
      }
    },
  );

  /**
   * File a scene snapshot into the proof drawer.
   *
   * Reuses the computer-use artifact path rather than writing a second artifact
   * store: the bytes land in `.ade/artifacts/computer-use/` via
   * `createComputerUseArtifactPath` and the drawer record comes from the same
   * broker `ingest` every other proof goes through. Answers false — never
   * throws — when there is no project, no broker, or no snapshot to file, so a
   * button press on a scene that was never captured is a no-op, not an error.
   */
  /**
   * The chat a scene snapshot may be filed against.
   *
   * The Proof button's half of `resolveSceneStillOwner`: no call, so no call to
   * resolve an owner from. `sessionService` is project-scoped, so an id naming
   * another project's chat simply misses.
   */
  const resolveSceneProofOwner = (
    ctx: AppContext,
    claimed: unknown,
  ): Promise<string | null> => resolveSceneStillOwner({
    agentChatService: ctx.agentChatService,
    claimedSessionId: claimed,
  });

  handle(
    IPC.sceneAttachProof,
    async (_event, arg: { dataUrl?: string | null; title?: string | null; sessionId?: string | null }): Promise<boolean> => {
      try {
        const ctx = getCtx();
        const broker = ctx.computerUseArtifactBrokerService;
        const projectRoot = ctx.project?.rootPath ?? null;
        if (!projectRoot) return false;
        const bytes = decodeScenePngDataUrl(arg?.dataUrl ?? null);
        if (!bytes) return false;
        const title = (typeof arg?.title === "string" ? arg.title.trim() : "") || "Generated view";
        const artifactPath = createComputerUseArtifactPath(projectRoot, title, "png");
        fs.writeFileSync(artifactPath, bytes);

        // The bytes have to be on disk before either route can be taken: the
        // in-process broker ingests a path, and the runtime action is handed a
        // path and nothing else. Everything from here therefore runs under a
        // `finally` — but the rule is NOT "delete unless filed". It is delete
        // only when we KNOW the record was never created.
        //
        // The two failures are not symmetric. An unreferenced file is invisible
        // and permanent (the store is pruned by drawer record, so nothing ever
        // collects it) but it is inert. A drawer record pointing at a file that
        // is gone is a BROKEN ARTIFACT the user sees and cannot open. So a lost
        // or failed RPC — where `ingestSceneSnapshot` may well have committed
        // the record before the answer went missing — keeps the file and logs
        // it, and `listBrokenArtifacts` / `pruneBrokenArtifacts` reconcile the
        // one case that is genuinely orphaned. Only an outcome we are certain
        // of deletes.
        let outcome: "filed" | "not-filed" | "unknown" = "not-filed";
        try {
          if (broker) {
            // Proof in ADE is chat-scoped. A snapshot filed with no owner cannot
            // be shown against the conversation that drew it, and lane-root
            // resolution is skipped entirely.
            //
            // The id comes from the renderer, so it is checked against this
            // project's own sessions rather than trusted: an id naming another
            // project's chat would file the artifact into that chat's drawer. A
            // miss drops the owner, never the artifact — an unattributed
            // snapshot is a smaller loss than a misattributed one.
            //
            // A throw out of the lookup is still "not-filed": nothing has been
            // ingested yet.
            const sessionId = await resolveSceneProofOwner(ctx, arg?.sessionId);
            // From this line on the record may exist, so a throw out of
            // `ingest` is an unknown outcome rather than a failure.
            outcome = "unknown";
            broker.ingest({
              backend: { name: "scene", style: "manual", toolName: "scene_snapshot" },
              // The desktop drew these pixels; ADE captured them.
              provenance: { source: "ade-capture" as const },
              ...(sessionId ? { owners: [{ kind: "chat_session" as const, id: sessionId }] } : {}),
              inputs: [{
                kind: "screenshot",
                title: title.slice(0, 200),
                path: artifactPath,
                mimeType: "image/png",
                description: "Snapshot of an agent-authored scene.",
              }],
            });
            outcome = "filed";
            return true;
          }

          // Runtime-backed build: `computerUseArtifactBrokerService` and
          // `agentChatService` are BOTH null in this process, so the branch
          // above could never run and the Proof button answered false every
          // time — with its ownership check never reached. The bytes are
          // already on disk in this project's artifact store (the runtime is
          // the same machine), so the daemon is handed the path and performs
          // the same ownership resolution against the chat service it owns.
          //
          // No pool: nobody was asked to file anything, so this outcome is certain.
          if (!localRuntimeConnectionPool) return false;
          let response;
          try {
            response = await localRuntimeConnectionPool.callActionForRoot(projectRoot, {
              domain: "computer_use_artifacts",
              action: "ingestSceneSnapshot",
              args: {
                path: artifactPath,
                title,
                sessionId: typeof arg?.sessionId === "string" ? arg.sessionId : null,
              },
            });
          } catch (error) {
            // A dropped socket after the daemon committed looks exactly like a
            // daemon that never ran the action. We cannot tell them apart from
            // here, so we keep the bytes.
            outcome = "unknown";
            throw error;
          }
          const wasFiled = (response.result as { filed?: unknown } | null)?.filed === true;
          // An explicit `filed: false` is an answer, not a silence.
          outcome = wasFiled ? "filed" : "not-filed";
          return wasFiled;
        } finally {
          if (outcome === "not-filed") {
            try {
              fs.rmSync(artifactPath, { force: true });
            } catch {
              // Best effort. A snapshot we could not file AND could not remove
              // is not worth failing the button over.
            }
          } else if (outcome === "unknown") {
            logSceneNote("scene.proof_outcome_unknown", { path: artifactPath });
          }
        }
      } catch (error) {
        logSceneFailure("scene.attach_proof_failed", error);
        return false;
      }
    },
  );

  /**
   * Keep a scene's settle-time still.
   *
   * The same bytes and the same jail as the Proof button — `attachProof` and
   * this one write through `createComputerUseArtifactPath` into
   * `.ade/artifacts/computer-use/` and file through the same broker or the same
   * CTO-only runtime action — and two deliberate differences.
   *
   * THE BYTES ARE NEVER DELETED ON A FAILED FILING. Proof is a drawer record,
   * so a record that could not be created makes the file pointless; a still is
   * the picture itself, and the renderer is about to show it back from this
   * path. A still that could not be filed is an unlisted image, which is
   * exactly what the caller asked for.
   *
   * AND THE RECORD IS NOT PROOF. A still is a picture the transcript shows
   * inline, so it is tagged `metadata.kind = "scene_still"` and excluded from
   * every proof surface; the broker holds it because the broker owns the bytes
   * and is the index the renderer looks the picture up in. `fileSceneStill`
   * owns that tag and the two disk bounds that go with it.
   *
   * The renderer never names a path. It hands over a PNG data URL and gets back
   * a project-relative uri, so `ade-artifact://project/` can resolve it without
   * this process ever trusting a path from the other side.
   */
  handle(
    IPC.sceneStoreStill,
    async (
      _event,
      arg: {
        dataUrl?: string | null;
        title?: string | null;
        sessionId?: string | null;
        /** Identity of the scene the picture is of: one still per key. */
        scopeKey?: string | null;
      },
    ): Promise<SceneStillRecord | null> => {
      try {
        const ctx = getCtx();
        const projectRoot = ctx.project?.rootPath ?? null;
        if (!projectRoot) return null;
        const bytes = decodeScenePngDataUrl(arg?.dataUrl ?? null);
        if (!bytes) return null;
        const title = (typeof arg?.title === "string" ? arg.title.trim() : "") || "Generated view";
        // No scope key is no identity, and the two sides disagreed about what
        // to do with one: in process it filed an index row nothing could ever
        // look up, and over the runtime action the missing key is exactly what
        // marks a call as the PROOF button — so the same still landed in the
        // drawer as evidence. One contract now, refused on both sides before
        // any bytes are written; here that refusal is a no-op answer rather
        // than a logged failure, because an unkeyed still was never a still.
        let scopeKey: string;
        try {
          scopeKey = requireSceneStillScopeKey(arg?.scopeKey);
        } catch (error) {
          if (error instanceof SceneStillScopeKeyError) return null;
          throw error;
        }
        // The title reaches the FILE NAME here, and a scene titles itself: see
        // `sceneStillFileLabel` for why that is clamped. The record keeps the
        // whole title; the name on disk is a label.
        const artifactPath = createComputerUseArtifactPath(
          projectRoot,
          sceneStillFileLabel(title),
          "png",
        );
        fs.writeFileSync(artifactPath, bytes);
        const record: SceneStillRecord = {
          uri: toProjectArtifactUri(projectRoot, artifactPath),
          artifactId: null,
          title: title.slice(0, 200),
        };

        // Filing is best effort and deliberately after the bytes are on disk:
        // the still is already usable, and an index row that could not be
        // written must not cost the user the picture.
        try {
          const broker = ctx.computerUseArtifactBrokerService;
          // The renderer's claim goes through the same ownership check every
          // other filing goes through.
          if (broker) {
            const sessionId = await resolveSceneStillOwner({
              agentChatService: ctx.agentChatService,
              claimedSessionId: arg?.sessionId,
            });
            record.artifactId = fileSceneStill({
              broker,
              path: artifactPath,
              title: record.title,
              ownerSessionId: sessionId,
              sceneScopeKey: scopeKey,
            }).artifactId;
          } else if (localRuntimeConnectionPool) {
            // Runtime-backed build: this process owns neither the broker nor
            // the chat service, so the daemon repeats the jail and the owner
            // resolution against the services it does own.
            const response = await localRuntimeConnectionPool.callActionForRoot(projectRoot, {
              domain: "computer_use_artifacts",
              action: "ingestSceneSnapshot",
              args: {
                path: artifactPath,
                title,
                sessionId: typeof arg?.sessionId === "string" ? arg.sessionId : null,
                // Present only here, never on the Proof button's call: it is
                // what tells the daemon this is a still and not proof.
                sceneScopeKey: scopeKey,
              },
            });
            const answered = (response.result as { artifactId?: unknown } | null)?.artifactId;
            record.artifactId = typeof answered === "string" ? answered : null;
          }
        } catch (error) {
          logSceneNote("scene.still_not_filed", { path: artifactPath, error: String(error) });
        }
        return record;
      } catch (error) {
        logSceneFailure("scene.store_still_failed", error);
        return null;
      }
    },
  );

  handle(IPC.iosSimulatorGetStatus, async () => ensureIosSimulator().getStatus());

  handle(IPC.iosSimulatorListDevices, async () => ensureIosSimulator().listDevices());

  handle(IPC.iosSimulatorListLaunchTargets, async (_event, arg = {}) =>
    ensureIosSimulator().listLaunchTargets(arg));

  handle(IPC.iosSimulatorLaunch, async (_event, arg = {}) => ensureIosSimulator().launch(arg));

  handle(IPC.iosSimulatorAttachToChatSession, async (_event, arg) => {
    // Tolerate null/undefined payloads (treated as detach) and reject malformed
    // shapes with a clear error rather than throwing on a property dereference.
    if (arg !== undefined && arg !== null && typeof arg !== "object") {
      throw new Error("iosSimulatorAttachToChatSession requires { chatSessionId } payload.");
    }
    const payload = (arg ?? {}) as {
      chatSessionId?: string | null;
      callerChatSessionId?: string | null;
      takeOver?: boolean;
    };
    const chatSessionId = payload.chatSessionId ?? null;
    const callerChatSessionId = payload.callerChatSessionId ?? chatSessionId;
    return ensureIosSimulator().attachToChatSession(chatSessionId, callerChatSessionId, {
      takeOver: payload.takeOver === true,
    });
  });

  handle(IPC.iosSimulatorShutdown, async (_event, arg = {}) => ensureIosSimulator().shutdown(arg));

  handle(IPC.iosSimulatorScreenshot, async (_event, arg = {}) => ensureIosSimulator().screenshot(arg));

  handle(IPC.iosSimulatorGetScreenSnapshot, async (_event, arg = {}) =>
    ensureIosSimulator().getScreenSnapshot(arg));

  handle(IPC.iosSimulatorGetInspectorSnapshot, async (_event, arg = {}) =>
    ensureIosSimulator().getInspectorSnapshot(arg));

  handle(IPC.iosSimulatorInspectPoint, async (_event, arg) => ensureIosSimulator().inspectPoint(arg));

  handle(IPC.iosSimulatorGetPreviewCapability, async (_event, arg = {}) =>
    ensureIosSimulator().getPreviewCapability(arg));

  handle(IPC.iosSimulatorListPreviewTargets, async (_event, arg = {}) =>
    ensureIosSimulator().listPreviewTargets(arg));

  handle(IPC.iosSimulatorResolvePreviewMatch, async (_event, arg = {}) =>
    ensureIosSimulator().resolvePreviewMatch(arg));

  handle(IPC.iosSimulatorEnsurePreviewWorkspace, async (_event, arg = {}) =>
    ensureIosSimulator().ensurePreviewWorkspace(arg));

  handle(IPC.iosSimulatorRenderCurrentPreview, async (_event, arg = {}) =>
    ensureIosSimulator().renderCurrentPreview(arg));

  handle(IPC.iosSimulatorRenderPreview, async (_event, arg) => ensureIosSimulator().renderPreview(arg));

  handle(IPC.iosSimulatorOpenPreviewWorkspace, async (_event, arg = {}) =>
    ensureIosSimulator().openPreviewWorkspace(arg));

  handle(IPC.iosSimulatorStartStream, async (_event, arg = {}) => {
    const status = await ensureIosSimulator().startStream(arg);
    // A renderer on this machine is watching this lane. The Apple stream relay
    // asks before it stops a capture for its last REMOTE viewer, and without
    // this it always heard "nobody is watching" — so a web tab that started a
    // capture the desktop column later joined took the column's frames with it
    // when it closed.
    noteAppleLocalViewerStarted((arg as { laneId?: string | null } | null)?.laneId ?? null);
    return status;
  });

  handle(IPC.iosSimulatorStopStream, async (_event, arg = {}) => {
    // A renderer viewer let go. Told to the local-viewer registry BEFORE the
    // stop, so the relay's `closeSource` can never see a lane as unwatched
    // while this call is still in flight.
    noteAppleLocalViewerStopped((arg as { laneId?: string | null } | null)?.laneId ?? null);
    return ensureIosSimulator().stopStream(arg);
  });

  handle(IPC.iosSimulatorGetStreamStatus, async (_event, arg = {}) => ensureIosSimulator().getStreamStatus(arg));

  /* Per-lane devices and recordings. */
  handle(IPC.iosSimulatorDeviceCreate, async (_event, arg = {}) => ensureIosSimulator().deviceCreate(arg));
  handle(IPC.iosSimulatorDeviceAttach, async (_event, arg) => ensureIosSimulator().deviceAttach(arg));
  handle(IPC.iosSimulatorDeviceStart, async (_event, arg = {}) => ensureIosSimulator().deviceStart(arg));
  handle(IPC.iosSimulatorDeviceStop, async (_event, arg = {}) => ensureIosSimulator().deviceStop(arg));
  handle(IPC.iosSimulatorDeviceList, async (_event, arg = {}) => ensureIosSimulator().deviceList(arg));
  handle(IPC.iosSimulatorDeviceDelete, async (_event, arg = {}) => ensureIosSimulator().deviceDelete(arg));
  handle(IPC.iosSimulatorDeviceDetach, async (_event, arg = {}) => ensureIosSimulator().deviceDetach(arg));
  handle(IPC.iosSimulatorDeviceDeleteInstalled, async (_event, arg) => ensureIosSimulator().deviceDeleteInstalled(arg));
  handle(IPC.iosSimulatorDeviceCleanup, async (_event, arg = {}) => ensureIosSimulator().deviceCleanup(arg));
  handle(IPC.iosSimulatorRuntimeList, async () => ensureIosSimulator().runtimeList());
  handle(IPC.iosSimulatorRuntimeInstall, async (_event, arg = {}) => ensureIosSimulator().runtimeInstall(arg));
  handle(IPC.iosSimulatorRuntimeInstallCancel, async () => ensureIosSimulator().runtimeInstallCancel());
  handle(IPC.iosSimulatorRuntimeDelete, async (_event, arg) => ensureIosSimulator().runtimeDelete(arg));
  handle(IPC.iosSimulatorRuntimePrune, async (_event, arg) => ensureIosSimulator().runtimePrune(arg));
  handle(IPC.iosSimulatorDerivedDataList, async (_event, arg = {}) => ensureIosSimulator().derivedDataList(arg));
  handle(IPC.iosSimulatorDerivedDataDelete, async (_event, arg) => ensureIosSimulator().derivedDataDelete(arg));
  handle(IPC.iosSimulatorXcodeRunFirstLaunch, async (_event, arg = {}) => ensureIosSimulator().xcodeRunFirstLaunch(arg));
  handle(IPC.iosSimulatorFrame, async (_event, arg = {}) => ensureIosSimulator().frame(arg));
  handle(IPC.iosSimulatorRecordStart, async (_event, arg = {}) => ensureIosSimulator().recordStart(arg));
  handle(IPC.iosSimulatorRecordStop, async (_event, arg = {}) => ensureIosSimulator().recordStop(arg));
  handle(IPC.iosSimulatorRecordList, async (_event, arg = {}) => ensureIosSimulator().recordList(arg));
  handle(IPC.iosSimulatorRecordDelete, async (_event, arg) => ensureIosSimulator().recordDelete(arg));
  // One number, read from the recorder's own sidecars. The Diagnostics row it
  // feeds used to get it by walking `.ade/artifacts/apple-recordings/` through
  // the files API — a recursive tree listing to add up sizes the recorder
  // already knows.
  handle(IPC.iosSimulatorRecordingsTotalBytes, async (_event, arg = {}) =>
    ensureIosSimulator().recordingsTotalBytes(arg));

  handle(IPC.iosSimulatorTap, async (_event, arg) => ensureIosSimulator().tap(arg));
  handle(IPC.iosSimulatorLongPress, async (_event, arg) => ensureIosSimulator().longPress(arg));

  handle(IPC.iosSimulatorPressButton, async (_event, arg) => ensureIosSimulator().pressButton(arg));

  handle(IPC.iosSimulatorRotate, async (_event, arg) => ensureIosSimulator().rotate(arg));
  handle(IPC.iosSimulatorSetPosture, async (_event, arg) => ensureIosSimulator().setPosture(arg));
  handle(IPC.iosSimulatorGetPosture, async (_event, arg = {}) => ensureIosSimulator().getPosture(arg));
  handle(IPC.iosSimulatorGetDuoModel, async () => ensureIosSimulator().getDuoModel());
  handle(IPC.iosSimulatorDuoAppStoreScreenshots, async (_event, arg = {}) => ensureIosSimulator().duoAppStoreScreenshots(arg));
  handle(IPC.iosSimulatorAddDuoSkill, async (_event, arg = {}) => ensureIosSimulator().addDuoSkill(arg));
  handle(IPC.iosSimulatorAttachRenderProof, async (_event, arg = {}) => ensureIosSimulator().attachRenderProof(arg));
  handle(IPC.iosSimulatorRenderAck, async (_event, arg = {}) => ensureIosSimulator().renderAck(arg));
  handle(IPC.iosSimulatorRenderComplete, async (_event, arg = {}) => ensureIosSimulator().renderComplete(arg));
  handle(IPC.iosSimulatorScroll, async (_event, arg) => ensureIosSimulator().scroll(arg));

  handle(IPC.iosSimulatorTypeText, async (_event, arg) => ensureIosSimulator().typeText(arg));

  handle(IPC.iosSimulatorDrag, async (_event, arg) => ensureIosSimulator().drag(arg));

  handle(IPC.iosSimulatorSwipe, async (_event, arg) => ensureIosSimulator().swipe(arg));

  handle(IPC.iosSimulatorSelectPoint, async (_event, arg) => ensureIosSimulator().selectPoint(arg));

  // Device hub channels. None of these touch the Simulator.app window, so none
  // of them arm or release the window-parking follow.
  handle(IPC.iosSimulatorOpenDevice, async (_event, arg = {}) => ensureIosSimulator().openDevice(arg));

  handle(IPC.iosSimulatorCloseDevice, async (_event, arg = {}) => ensureIosSimulator().closeDevice(arg));

  handle(IPC.iosSimulatorGetDeviceSettings, async (_event, arg = {}) =>
    ensureIosSimulator().getDeviceSettings(arg));

  handle(IPC.iosSimulatorSetAppearance, async (_event, arg) => ensureIosSimulator().setAppearance(arg));

  handle(IPC.iosSimulatorSetContentSize, async (_event, arg) => ensureIosSimulator().setContentSize(arg));

  handle(IPC.iosSimulatorSetAccessibilityOption, async (_event, arg) =>
    ensureIosSimulator().setAccessibilityOption(arg));

  handle(IPC.iosSimulatorSetLocation, async (_event, arg) => ensureIosSimulator().setLocation(arg));

  handle(IPC.iosSimulatorClearLocation, async (_event, arg = {}) =>
    ensureIosSimulator().clearLocation(arg));

  handle(IPC.iosSimulatorSetPermission, async (_event, arg) => ensureIosSimulator().setPermission(arg));

  handle(IPC.iosSimulatorSendPushNotification, async (_event, arg) =>
    ensureIosSimulator().sendPushNotification(arg));

  handle(IPC.iosSimulatorOpenUrl, async (_event, arg) => ensureIosSimulator().openUrl(arg));

  handle(IPC.iosSimulatorRelaunchApp, async (_event, arg) => ensureIosSimulator().relaunchApp(arg));

  handle(IPC.iosSimulatorTerminateApp, async (_event, arg) => ensureIosSimulator().terminateApp(arg));

  handle(IPC.iosSimulatorUninstallApp, async (_event, arg) => ensureIosSimulator().uninstallApp(arg));

  handle(IPC.iosSimulatorSetStatusBar, async (_event, arg) => ensureIosSimulator().setStatusBar(arg));

  handle(IPC.iosSimulatorClearStatusBar, async (_event, arg = {}) =>
    ensureIosSimulator().clearStatusBar(arg));

  handle(IPC.iosSimulatorGetAppState, async (_event, arg) => ensureIosSimulator().getAppState(arg));
  handle(IPC.iosSimulatorGetForegroundApp, async (_event, arg = {}) =>
    ensureIosSimulator().getForegroundApp(arg));

  handle(IPC.iosSimulatorStartEventLog, async (_event, arg = {}) =>
    ensureIosSimulator().startEventLog(arg));

  handle(IPC.iosSimulatorStopEventLog, async (_event, arg = {}) =>
    ensureIosSimulator().stopEventLog(arg));

  handle(IPC.iosSimulatorGetEventLog, async (_event, arg = {}) => ensureIosSimulator().getEventLog(arg));

  handle(IPC.iosSimulatorFindElement, async (_event, arg) => ensureIosSimulator().findElement(arg));

  handle(IPC.iosSimulatorTapElement, async (_event, arg) => ensureIosSimulator().tapElement(arg));

  handle(IPC.iosSimulatorFillElement, async (_event, arg) => ensureIosSimulator().fillElement(arg));

  handle(IPC.iosSimulatorWaitForElement, async (_event, arg) => ensureIosSimulator().waitForElement(arg));

  handle(IPC.iosSimulatorAssertVisible, async (_event, arg) => ensureIosSimulator().assertVisible(arg));

  handle(IPC.iosSimulatorCaptureProofBundle, async (_event, arg = {}) =>
    ensureIosSimulator().captureProofBundle(arg));

  // ── Mac Desktop ─────────────────────────────────────────────────────────
  //
  // One handler per `MacDesktopServiceApi` method the renderer drives. These
  // are the LOCAL arm only: the preload namespace routes every call through the
  // `mac_desktop` action domain first (pinned, then the bound project's
  // runtime) and falls back to these channels, exactly as `iosSimulator` does.
  // A runtime-backed build therefore never reaches `ensureMacDesktop` at all,
  // and a dev build that does gets a sentence rather than a null crash.
  handle(IPC.macDesktopGetStatus, async (_event, arg = {}) => ensureMacDesktop().getStatus(arg));
  handle(IPC.macDesktopRecheckPermissions, async (_event, arg = {}) =>
    ensureMacDesktop().recheckPermissions(arg));
  handle(IPC.macDesktopRequestPermission, async (_event, arg) =>
    ensureMacDesktop().requestPermission(arg));
  handle(IPC.macDesktopSetupWindows, async (_event, arg) =>
    ensureMacDesktop().setupWindowsDesktop(arg ?? { allowPrompt: false }));
  handle(IPC.macDesktopTakeoverWindows, async (_event, arg) =>
    ensureMacDesktop().takeoverWindowsDesktop(arg));
  handle(IPC.macDesktopUseSharedDesktop, async (_event, arg) =>
    ensureMacDesktop().start({ ...arg, seatMode: "shared", sharedDesktopConsent: true }));
  handle(IPC.macDesktopStart, async (_event, arg) => ensureMacDesktop().start(arg));
  handle(IPC.macDesktopStop, async (_event, arg) => ensureMacDesktop().stop(arg));
  handle(IPC.macDesktopListWindows, async (_event, arg = {}) => ensureMacDesktop().listWindows(arg));
  handle(IPC.macDesktopOpen, async (_event, arg) => ensureMacDesktop().open(arg));
  handle(IPC.macDesktopClaimWindow, async (_event, arg) => ensureMacDesktop().claimWindow(arg));
  handle(IPC.macDesktopReleaseWindow, async (_event, arg) => ensureMacDesktop().releaseWindow(arg));
  handle(IPC.macDesktopCloseWindow, async (_event, arg) => ensureMacDesktop().closeWindow(arg));
  handle(IPC.macDesktopObserve, async (_event, arg) => ensureMacDesktop().observe(arg));
  handle(IPC.macDesktopClick, async (_event, arg) => ensureMacDesktop().click(arg));
  handle(IPC.macDesktopType, async (_event, arg) => ensureMacDesktop().type(arg));
  handle(IPC.macDesktopPress, async (_event, arg) => ensureMacDesktop().press(arg));
  handle(IPC.macDesktopScroll, async (_event, arg) => ensureMacDesktop().scroll(arg));
  handle(IPC.macDesktopDrag, async (_event, arg) => ensureMacDesktop().drag(arg));
  handle(IPC.macDesktopMove, async (_event, arg) => ensureMacDesktop().move(arg));
  handle(IPC.macDesktopWait, async (_event, arg) => ensureMacDesktop().wait(arg));
  handle(IPC.macDesktopScreenshot, async (_event, arg) => ensureMacDesktop().screenshot(arg));
  handle(IPC.macDesktopStartRecording, async (_event, arg) => ensureMacDesktop().startRecording(arg));
  handle(IPC.macDesktopStopRecording, async (_event, arg) => ensureMacDesktop().stopRecording(arg));
  handle(IPC.macDesktopStartStream, async (_event, arg) => ensureMacDesktop().startStream(arg));
  handle(IPC.macDesktopStopStream, async (_event, arg) => ensureMacDesktop().stopStream(arg));
  handle(IPC.macDesktopGetStreamStatus, async (_event, arg) => ensureMacDesktop().getStreamStatus(arg));
  handle(IPC.macDesktopTakeControl, async (_event, arg) => ensureMacDesktop().takeControl(arg));
  handle(IPC.macDesktopReturnControl, async (_event, arg) => ensureMacDesktop().returnControl(arg));
  handle(IPC.macDesktopRenewLease, async (_event, arg) => ensureMacDesktop().renewLease(arg));
  handle(IPC.macDesktopPresent, async (_event, arg) => ensureMacDesktop().present(arg));

  /**
   * The machine-wide Escape behind a takeover on THIS Mac.
   *
   * Not routed through the action domain, and it never can be: the key belongs
   * to the Electron app the person is sitting at, not to the runtime that owns
   * the display. A remote lane leaves it disarmed on purpose — focus stays in
   * the ADE window there, so the pane's own listener already works.
   */
  handle(IPC.macDesktopSetEscapeHotkey, async (event, arg) => {
    const request = (arg ?? {}) as { laneId?: unknown; armed?: unknown };
    const laneId = typeof request.laneId === "string" ? request.laneId.trim() : "";
    if (request.armed === true && laneId) macDesktopEscapeHotkey.arm(event.sender.id, laneId);
    else macDesktopEscapeHotkey.disarm(event.sender.id);
    return { armed: macDesktopEscapeHotkey.isArmed() };
  });

  // ── Android emulator ────────────────────────────────────────────────────
  //
  // The LOCAL arm behind the `android_emulator` action domain, one handler per
  // `AndroidEmulatorPreloadApi` method that reaches the service. The preload
  // routes a pinned or remote-bound call through the action domain first.
  handle(IPC.androidEmulatorGetStatus, async (_event, arg = {}) => ensureAndroidEmulator().getStatus(arg ?? {}));
  handle(IPC.androidEmulatorListDevices, async (_event, arg = {}) => ensureAndroidEmulator().listDevices(arg ?? {}));
  handle(IPC.androidEmulatorCreateDevice, async (_event, arg) => ensureAndroidEmulator().createDevice(arg));
  handle(IPC.androidEmulatorAttachDevice, async (_event, arg) => ensureAndroidEmulator().attachDevice(arg));
  handle(IPC.androidEmulatorStart, async (_event, arg) => ensureAndroidEmulator().start(arg));
  handle(IPC.androidEmulatorStop, async (_event, arg) => ensureAndroidEmulator().stop(arg));
  handle(IPC.androidEmulatorReleaseDevice, async (_event, arg) => ensureAndroidEmulator().releaseDevice(arg));
  handle(IPC.androidEmulatorDeleteDevice, async (_event, arg) => ensureAndroidEmulator().deleteDevice(arg));
  handle(IPC.androidEmulatorStartStream, async (_event, arg) => ensureAndroidEmulator().startStream(arg));
  handle(IPC.androidEmulatorStopStream, async (_event, arg) => ensureAndroidEmulator().stopStream(arg));
  handle(IPC.androidEmulatorGetStreamStatus, async (_event, arg) => ensureAndroidEmulator().getStreamStatus(arg));
  handle(IPC.androidEmulatorSendTouch, async (_event, arg) => ensureAndroidEmulator().sendTouch(arg));
  handle(IPC.androidEmulatorSendKey, async (_event, arg) => ensureAndroidEmulator().sendKey(arg));
  handle(IPC.androidEmulatorSendText, async (_event, arg) => ensureAndroidEmulator().sendText(arg));
  handle(IPC.androidEmulatorRotate, async (_event, arg) => ensureAndroidEmulator().rotate(arg));
  handle(IPC.androidEmulatorScreenshot, async (_event, arg) => ensureAndroidEmulator().screenshot(arg));
  // P1 look.
  handle(IPC.androidEmulatorSetDeviceColor, async (_event, arg) => ensureAndroidEmulator().setDeviceColor(arg));
  handle(IPC.androidEmulatorRenderAck, async (_event, arg) => ensureAndroidEmulator().renderAck(arg));
  handle(IPC.androidEmulatorRenderComplete, async (_event, arg) => ensureAndroidEmulator().renderComplete(arg));
  handle(IPC.androidEmulatorAttachRenderProof, async (_event, arg) => ensureAndroidEmulator().attachRenderProof(arg));
  handle(IPC.androidEmulatorGetSdkSetupPlan, async (_event, arg = {}) => ensureAndroidEmulator().getSdkSetupPlan(arg ?? {}));
  handle(IPC.androidEmulatorInstallSdk, async (_event, arg) => ensureAndroidEmulator().installSdk(arg));
  handle(IPC.androidEmulatorCancelSdkInstall, async () => ensureAndroidEmulator().cancelSdkInstall());
  handle(IPC.androidEmulatorGetSdkInstallState, async () => ensureAndroidEmulator().getSdkInstallState());
  handle(IPC.androidEmulatorSetSdkPath, async (_event, arg) => ensureAndroidEmulator().setSdkPath(arg));
  handle(IPC.androidEmulatorGetMachinePreferences, async () => ensureAndroidEmulator().getMachinePreferences({}));
  handle(IPC.androidEmulatorSetMachinePreferences, async (_event, arg) => ensureAndroidEmulator().setMachinePreferences(arg ?? {}));

  handle(IPC.appControlGetStatus, async (event, arg) => {
    guardAppControlIpc(event, IPC.appControlGetStatus, { windowMs: 10_000, max: 80 });
    const status = await ensureAppControl().getStatus(parseAppControlLaneOnlyArgs(arg, IPC.appControlGetStatus));
    // A pane shows its own lane's session only; it never gets another lane's
    // session to fall back to.
    return { ...status, sessions: status.activeSession ? [status.activeSession] : [] };
  });

  handle(IPC.appControlLaunch, async (event, arg) => {
    guardAppControlIpc(event, IPC.appControlLaunch, { windowMs: 60_000, max: 10 });
    return ensureAppControl().launch(parseAppControlLaunchArgs(arg, IPC.appControlLaunch));
  });

  handle(IPC.appControlLaunchInTerminal, async (event, arg) => {
    guardAppControlIpc(event, IPC.appControlLaunchInTerminal, { windowMs: 60_000, max: 10 });
    return ensureAppControl().launchInTerminal(parseAppControlLaunchArgs(arg, IPC.appControlLaunchInTerminal));
  });

  handle(IPC.appControlConnect, async (event, arg) => {
    guardAppControlIpc(event, IPC.appControlConnect, { windowMs: 60_000, max: 20 });
    return ensureAppControl().connect(parseAppControlConnectArgs(arg, IPC.appControlConnect));
  });

  handle(IPC.appControlStop, async (event, arg) => {
    guardAppControlIpc(event, IPC.appControlStop, { windowMs: 10_000, max: 20 });
    return ensureAppControl().stop(parseAppControlStopArgs(arg, IPC.appControlStop));
  });

  handle(IPC.appControlFocusWindow, async (event, arg) => {
    guardAppControlIpc(event, IPC.appControlFocusWindow, { windowMs: 10_000, max: 20 });
    return ensureAppControl().focusWindow(parseAppControlLaneOnlyArgs(arg, IPC.appControlFocusWindow));
  });

  handle(IPC.appControlMinimizeWindow, async (event, arg) => {
    guardAppControlIpc(event, IPC.appControlMinimizeWindow, { windowMs: 10_000, max: 20 });
    return ensureAppControl().minimizeWindow(parseAppControlLaneOnlyArgs(arg, IPC.appControlMinimizeWindow));
  });

  handle(IPC.appControlScreenshot, async (event, arg) => {
    guardAppControlIpc(event, IPC.appControlScreenshot, { windowMs: 10_000, max: 30 });
    return ensureAppControl().screenshot(parseAppControlLaneOnlyArgs(arg, IPC.appControlScreenshot));
  });

  handle(IPC.appControlGetSnapshot, async (event, arg) => {
    guardAppControlIpc(event, IPC.appControlGetSnapshot, { windowMs: 10_000, max: 30 });
    return ensureAppControl().getSnapshot(parseAppControlSnapshotArgs(arg, IPC.appControlGetSnapshot));
  });

  handle(IPC.appControlInspectPoint, async (event, arg) => {
    guardAppControlIpc(event, IPC.appControlInspectPoint, { windowMs: 10_000, max: 60 });
    return ensureAppControl().inspectPoint(parseAppControlPointArgs(arg, IPC.appControlInspectPoint));
  });

  handle(IPC.appControlSelectPoint, async (event, arg) => {
    guardAppControlIpc(event, IPC.appControlSelectPoint, { windowMs: 10_000, max: 40 });
    return ensureAppControl().selectPoint(parseAppControlPointArgs(arg, IPC.appControlSelectPoint));
  });

  handle(IPC.appControlClick, async (event, arg) => {
    guardAppControlIpc(event, IPC.appControlClick, { windowMs: 10_000, max: 30 });
    return ensureAppControl().click(parseAppControlClickArgs(arg, IPC.appControlClick));
  });

  handle(IPC.appControlTypeText, async (event, arg) => {
    guardAppControlIpc(event, IPC.appControlTypeText, { windowMs: 10_000, max: 20 });
    return ensureAppControl().typeText(parseAppControlTypeTextArgs(arg, IPC.appControlTypeText));
  });

  handle(IPC.appControlScroll, async (event, arg) => {
    guardAppControlIpc(event, IPC.appControlScroll, { windowMs: 10_000, max: 600 });
    const record = isRecord(arg) ? arg : {};
    const finiteNumberOr = (key: string, fallback: number | null): number | null => {
      const raw = record[key];
      if (raw === undefined || raw === null) return fallback;
      if (typeof raw !== "number" || !Number.isFinite(raw)) {
        throw new Error(`appControlScroll: '${key}' must be a finite number`);
      }
      return raw;
    };
    return ensureAppControl().scroll({
      ...parseAppControlLaneRef(record, IPC.appControlScroll),
      x: finiteNumberOr("x", 0) as number,
      y: finiteNumberOr("y", 0) as number,
      deltaX: finiteNumberOr("deltaX", 0) as number,
      deltaY: finiteNumberOr("deltaY", 0) as number,
      scale: finiteNumberOr("scale", null),
      coordinateSpace: optionalAppControlCoordinateSpace(record, IPC.appControlScroll),
    });
  });

  handle(IPC.appControlListTargets, async (event, arg) => {
    guardAppControlIpc(event, IPC.appControlListTargets, { windowMs: 10_000, max: 60 });
    return ensureAppControl().listTargets(parseAppControlLaneOnlyArgs(arg, IPC.appControlListTargets));
  });

  handle(IPC.appControlAttachToTarget, async (event, arg) => {
    guardAppControlIpc(event, IPC.appControlAttachToTarget, { windowMs: 10_000, max: 30 });
    const rawTargetId = isRecord(arg) ? arg.targetId : null;
    if (typeof rawTargetId !== "string" || rawTargetId.length === 0) {
      throw new Error("appControlAttachToTarget: 'targetId' must be a non-empty string");
    }
    return ensureAppControl().attachToTarget({
      ...parseAppControlLaneRef(arg as Record<string, unknown>, IPC.appControlAttachToTarget),
      targetId: rawTargetId,
    });
  });

  handle(IPC.appControlDispatchKey, async (event, arg) => {
    guardAppControlIpc(event, IPC.appControlDispatchKey, { windowMs: 10_000, max: 600 });
    const record = isRecord(arg) ? arg : {};
    const stringField = (key: string): string | null => (typeof record[key] === "string" ? record[key] as string : null);
    const numberField = (key: string): number | null => (typeof record[key] === "number" ? record[key] as number : null);
    const boolField = (key: string): boolean | null => (typeof record[key] === "boolean" ? record[key] as boolean : null);
    const rawType = record.type;
    if (rawType !== "keyDown" && rawType !== "keyUp" && rawType !== "rawKeyDown" && rawType !== "char") {
      throw new Error(`appControlDispatchKey: 'type' must be one of keyDown|keyUp|rawKeyDown|char (got ${typeof rawType === "string" ? JSON.stringify(rawType) : typeof rawType})`);
    }
    const type = rawType;
    return ensureAppControl().dispatchKey({
      ...parseAppControlLaneRef(record, IPC.appControlDispatchKey),
      type,
      key: stringField("key"),
      code: stringField("code"),
      text: stringField("text"),
      unmodifiedText: stringField("unmodifiedText"),
      modifiers: numberField("modifiers"),
      autoRepeat: boolField("autoRepeat"),
      isKeypad: boolField("isKeypad"),
      location: numberField("location"),
      windowsVirtualKeyCode: numberField("windowsVirtualKeyCode"),
      nativeVirtualKeyCode: numberField("nativeVirtualKeyCode"),
    });
  });

  handle(IPC.appControlStartRecording, async (event, arg) => {
    guardAppControlIpc(event, IPC.appControlStartRecording, { windowMs: 60_000, max: 10 });
    return ensureAppControl().startRecording(parseAppControlRecordStartArgs(arg, IPC.appControlStartRecording));
  });

  handle(IPC.appControlStopRecording, async (event, arg) => {
    guardAppControlIpc(event, IPC.appControlStopRecording, { windowMs: 60_000, max: 10 });
    return ensureAppControl().stopRecording(parseAppControlLaneOnlyArgs(arg, IPC.appControlStopRecording));
  });

  handle(IPC.appControlCaptureProof, async (event, arg) => {
    guardAppControlIpc(event, IPC.appControlCaptureProof, { windowMs: 60_000, max: 30 });
    return ensureAppControl().captureProof(parseAppControlCaptureProofArgs(arg, IPC.appControlCaptureProof));
  });

  handle(IPC.appControlGetRecordingStatus, async (event, arg) => {
    guardAppControlIpc(event, IPC.appControlGetRecordingStatus, { windowMs: 10_000, max: 60 });
    return ensureAppControl().getRecordingStatus(parseAppControlLaneOnlyArgs(arg, IPC.appControlGetRecordingStatus));
  });

  // A new viewer's first picture: the newest frame, or one fresh capture.
  handle(IPC.appControlGetLatestFrame, async (event, arg) => {
    guardAppControlIpc(event, IPC.appControlGetLatestFrame, { windowMs: 10_000, max: 60 });
    return ensureAppControl().getLatestFrame(parseAppControlLaneOnlyArgs(arg, IPC.appControlGetLatestFrame));
  });

  handle(IPC.builtInBrowserGetStatus, async (event, arg) => {
    const win = guardBuiltInBrowserIpc(event, IPC.builtInBrowserGetStatus, { windowMs: 10_000, max: 120 });
    return ensureBuiltInBrowser().getStatus(parseBuiltInBrowserProjectScopeInput(arg, IPC.builtInBrowserGetStatus), win);
  });

  // Side-effect-free presence read. `getStatus` is a CREATING resolver — it
  // builds a window service, whose factory restores and `loadURL`s every
  // persisted tab — and the presence badge is mounted by every session card and
  // the chat header, so seeding the badge through it background-loaded the
  // browser for a user who never opened the pane. This reads the tracker and
  // subscribes the asking window to the pushed `agent-presence` event — one
  // `once("closed")` listener, no service constructed — so a window that only
  // ever seeds is not left holding that first seed forever.
  handle(IPC.builtInBrowserGetAgentPresence, async (event) => {
    const win = guardBuiltInBrowserIpc(event, IPC.builtInBrowserGetAgentPresence, { windowMs: 10_000, max: 120 });
    return ensureBuiltInBrowser().getAgentPresence(win);
  });

  handle(IPC.builtInBrowserRequestOriginAccess, async (event, arg) => {
    const win = guardBuiltInBrowserIpc(event, IPC.builtInBrowserRequestOriginAccess, { windowMs: 10_000, max: 10 });
    return ensureBuiltInBrowser().requestOriginAccess(
      parseBuiltInBrowserTabTargetArgs(arg, IPC.builtInBrowserRequestOriginAccess),
      win,
    );
  });

  handle(IPC.builtInBrowserGetProfileDiagnostics, async (event) => {
    guardBuiltInBrowserIpc(event, IPC.builtInBrowserGetProfileDiagnostics, { windowMs: 10_000, max: 20 });
    return ensureBuiltInBrowser().getProfileDiagnostics();
  });

  handle(IPC.builtInBrowserListPermissions, async (event) => {
    guardBuiltInBrowserIpc(event, IPC.builtInBrowserListPermissions, { windowMs: 10_000, max: 20 });
    return ensureBuiltInBrowser().listPermissions();
  });

  handle(IPC.builtInBrowserClearPermissions, async (event, arg) => {
    guardBuiltInBrowserIpc(event, IPC.builtInBrowserClearPermissions, { windowMs: 10_000, max: 10 });
    return ensureBuiltInBrowser().clearPermissions(
      parseBuiltInBrowserClearPermissionsArgs(arg, IPC.builtInBrowserClearPermissions),
    );
  });

  // Local HTTPS certificate trust. Trusted-renderer only, and never on the
  // desktop bridge: only the person at this desktop can approve a certificate.
  handle(IPC.builtInBrowserTrustCertificate, async (event, arg) => {
    const win = guardBuiltInBrowserIpc(event, IPC.builtInBrowserTrustCertificate, { windowMs: 10_000, max: 10 });
    const tabId = isRecord(arg) && typeof arg.tabId === "string" ? arg.tabId.trim() : "";
    const fingerprint = isRecord(arg) && typeof arg.fingerprint === "string" ? arg.fingerprint.trim() : "";
    if (!tabId || !fingerprint) {
      throw new Error(`${IPC.builtInBrowserTrustCertificate}: expected { tabId, fingerprint }.`);
    }
    // Keep the tab's scope (project or personal collection) like every other
    // tab action, so the tab is looked up in the browser that owns it.
    return ensureBuiltInBrowser().trustCertificate(
      { ...parseBuiltInBrowserTabTargetArgs(arg, IPC.builtInBrowserTrustCertificate), tabId, fingerprint },
      win,
    );
  });

  handle(IPC.builtInBrowserListTrustedCertificates, async (event) => {
    guardBuiltInBrowserIpc(event, IPC.builtInBrowserListTrustedCertificates, { windowMs: 10_000, max: 30 });
    return ensureBuiltInBrowser().listTrustedCertificates();
  });

  handle(IPC.builtInBrowserRevokeTrustedCertificates, async (event, arg) => {
    guardBuiltInBrowserIpc(event, IPC.builtInBrowserRevokeTrustedCertificates, { windowMs: 10_000, max: 20 });
    const id = isRecord(arg) && typeof arg.id === "string" && arg.id.trim() ? arg.id.trim() : null;
    return ensureBuiltInBrowser().revokeTrustedCertificates({ id });
  });

  // "Agents can use the ADE browser". Trusted-renderer only, and never on the
  // desktop bridge: an agent must not be able to answer its own prompt.
  handle(IPC.builtInBrowserAgentAccessGet, async (event) => {
    guardBuiltInBrowserIpc(event, IPC.builtInBrowserAgentAccessGet, { windowMs: 10_000, max: 60 });
    return ensureBuiltInBrowser().getAgentAccess();
  });

  handle(IPC.builtInBrowserAgentAccessSetEnabled, async (event, arg) => {
    guardBuiltInBrowserIpc(event, IPC.builtInBrowserAgentAccessSetEnabled, { windowMs: 10_000, max: 20 });
    const enabled = isRecord(arg) ? arg.enabled : arg;
    if (typeof enabled !== "boolean") {
      throw new Error(`${IPC.builtInBrowserAgentAccessSetEnabled}: enabled must be a boolean.`);
    }
    return ensureBuiltInBrowser().setAgentAccessEnabled(enabled);
  });

  handle(IPC.builtInBrowserSettingsGet, async (event) => {
    guardBuiltInBrowserIpc(event, IPC.builtInBrowserSettingsGet, { windowMs: 10_000, max: 60 });
    return ensureBuiltInBrowser().getBrowserSettings();
  });

  handle(IPC.builtInBrowserSettingsSet, async (event, arg) => {
    guardBuiltInBrowserIpc(event, IPC.builtInBrowserSettingsSet, { windowMs: 10_000, max: 20 });
    return ensureBuiltInBrowser().updateBrowserSettings(parseBuiltInBrowserSettingsPatch(arg));
  });

  handle(IPC.builtInBrowserAgentAccessSetMode, async (event, arg) => {
    guardBuiltInBrowserIpc(event, IPC.builtInBrowserAgentAccessSetMode, { windowMs: 10_000, max: 20 });
    const mode = isRecord(arg) ? arg.mode : arg;
    if (mode !== "all" && mode !== "lanes" && mode !== "chats") {
      throw new Error(`${IPC.builtInBrowserAgentAccessSetMode}: mode must be all, lanes or chats.`);
    }
    return ensureBuiltInBrowser().setAgentAccessMode(mode);
  });

  handle(IPC.builtInBrowserAgentAccessAnswer, async (event, arg) => {
    guardBuiltInBrowserIpc(event, IPC.builtInBrowserAgentAccessAnswer, { windowMs: 10_000, max: 30 });
    const promptId = isRecord(arg) && typeof arg.promptId === "string" ? arg.promptId.trim() : "";
    const answer = isRecord(arg) ? arg.answer : null;
    if (!promptId || (answer !== "all" && answer !== "lane" && answer !== "chat" && answer !== "block")) {
      throw new Error(`${IPC.builtInBrowserAgentAccessAnswer}: expected { promptId, answer: all | lane | chat | block }.`);
    }
    return ensureBuiltInBrowser().answerAgentAccessPrompt(promptId, answer);
  });

  handle(IPC.builtInBrowserAgentAccessRevoke, async (event, arg) => {
    guardBuiltInBrowserIpc(event, IPC.builtInBrowserAgentAccessRevoke, { windowMs: 10_000, max: 30 });
    const kind = isRecord(arg) ? arg.kind : null;
    const text = (value: unknown): string | null =>
      typeof value === "string" && value.trim() ? value.trim() : null;
    if (kind === "all") return ensureBuiltInBrowser().revokeAgentAccess({ kind: "all" });
    if (kind === "lane" && isRecord(arg) && text(arg.laneId)) {
      return ensureBuiltInBrowser().revokeAgentAccess({
        kind: "lane",
        laneId: text(arg.laneId)!,
        projectRoot: text(arg.projectRoot),
      });
    }
    if (kind === "chat" && isRecord(arg) && text(arg.chatSessionId)) {
      return ensureBuiltInBrowser().revokeAgentAccess({ kind: "chat", chatSessionId: text(arg.chatSessionId)! });
    }
    throw new Error(`${IPC.builtInBrowserAgentAccessRevoke}: expected { kind: all } or a lane or chat to remove.`);
  });

  // ── Login import (human-only) ──────────────────────────────────────────────
  // Deliberately not routed through `ensureBuiltInBrowser()`: nothing here is
  // reachable from the desktop bridge or a daemon action domain, and keeping it
  // on its own service makes that structural rather than a review promise.
  let browserLoginImportService: BrowserLoginImportService | null = null;
  const ensureBrowserLoginImport = (): BrowserLoginImportService => {
    if (!browserLoginImportService) {
      browserLoginImportService = createBrowserLoginImportService({
        getLogger: () => getCtx().logger,
      });
    }
    return browserLoginImportService;
  };

  const parseLoginImportSourceId = (arg: unknown, channel: string): string => {
    const record = builtInBrowserRecord(arg, channel, true);
    const sourceId = record.sourceId;
    if (typeof sourceId !== "string" || sourceId.trim().length === 0) {
      return invalidBuiltInBrowserArg(channel, "sourceId must be a non-empty string");
    }
    return sourceId.trim();
  };

  handle(IPC.builtInBrowserLoginImportCapabilities, async (event) => {
    guardBuiltInBrowserIpc(event, IPC.builtInBrowserLoginImportCapabilities, { windowMs: 10_000, max: 20 });
    return ensureBrowserLoginImport().capabilities();
  });

  handle(IPC.builtInBrowserLoginImportListSources, async (event) => {
    guardBuiltInBrowserIpc(event, IPC.builtInBrowserLoginImportListSources, { windowMs: 10_000, max: 20 });
    return ensureBrowserLoginImport().listSources();
  });

  handle(IPC.builtInBrowserLoginImportListDomains, async (event, arg) => {
    guardBuiltInBrowserIpc(event, IPC.builtInBrowserLoginImportListDomains, { windowMs: 60_000, max: 20 });
    return ensureBrowserLoginImport().listDomains({
      sourceId: parseLoginImportSourceId(arg, IPC.builtInBrowserLoginImportListDomains),
    });
  });

  handle(IPC.builtInBrowserLoginImportImport, async (event, arg) => {
    const win = guardBuiltInBrowserIpc(event, IPC.builtInBrowserLoginImportImport, { windowMs: 60_000, max: 10 });
    const channel = IPC.builtInBrowserLoginImportImport;
    const record = builtInBrowserRecord(arg, channel, true);
    const rawDomains = record.domains;
    if (!Array.isArray(rawDomains)) invalidBuiltInBrowserArg(channel, "domains must be an array");
    const domains = (rawDomains as unknown[])
      .filter((value): value is string => typeof value === "string")
      .map((value) => value.trim())
      .filter((value) => value.length > 0);
    if (domains.length === 0) invalidBuiltInBrowserArg(channel, "domains must contain at least one host");

    const result = await ensureBrowserLoginImport().import({
      sourceId: parseLoginImportSourceId(arg, channel),
      domains,
    });
    if (result.ok && !win.isDestroyed()) {
      // Same event stream the browser panel already listens on, so the toast
      // needs no second channel. Counts and hosts only — never a cookie.
      try {
        win.webContents.send(IPC.builtInBrowserEvent, {
          type: "login-import-completed",
          importedCount: result.importedCount,
          domains: result.domains.map((entry) => entry.domain),
          completedAt: new Date().toISOString(),
        } satisfies BuiltInBrowserEventPayload);
      } catch {
        // A stale window is not a reason to fail an import that succeeded.
      }
    }
    return result;
  });

  handle(IPC.builtInBrowserShowPanel, async (event, arg) => {
    const win = guardBuiltInBrowserIpc(event, IPC.builtInBrowserShowPanel, { windowMs: 10_000, max: 80 });
    return ensureBuiltInBrowser().showPanel(parseBuiltInBrowserOpenPanelArgs(arg, IPC.builtInBrowserShowPanel), win);
  });

  handle(IPC.builtInBrowserSetBounds, async (event, arg) => {
    const win = guardBuiltInBrowserIpc(event, IPC.builtInBrowserSetBounds, { windowMs: 10_000, max: 900 });
    return ensureBuiltInBrowser().setBounds(parseBuiltInBrowserBoundsArgs(arg, IPC.builtInBrowserSetBounds), win);
  });

  handle(IPC.builtInBrowserNavigate, async (event, arg) => {
    const win = guardBuiltInBrowserIpc(event, IPC.builtInBrowserNavigate, { windowMs: 60_000, max: 40 });
    return ensureBuiltInBrowser().navigate(parseBuiltInBrowserNavigateArgs(arg, IPC.builtInBrowserNavigate), win);
  });

  handle(IPC.builtInBrowserCreateTab, async (event, arg) => {
    const win = guardBuiltInBrowserIpc(event, IPC.builtInBrowserCreateTab, { windowMs: 60_000, max: 40 });
    return ensureBuiltInBrowser().createTab(parseBuiltInBrowserCreateTabArgs(arg, IPC.builtInBrowserCreateTab), win);
  });

  handle(IPC.builtInBrowserSwitchTab, async (event, arg) => {
    const win = guardBuiltInBrowserIpc(event, IPC.builtInBrowserSwitchTab, { windowMs: 10_000, max: 120 });
    return ensureBuiltInBrowser().switchTab(parseBuiltInBrowserTabArgs(arg, IPC.builtInBrowserSwitchTab), win);
  });

  handle(IPC.builtInBrowserKeepTab, async (event, arg) => {
    const win = guardBuiltInBrowserIpc(event, IPC.builtInBrowserKeepTab, { windowMs: 10_000, max: 60 });
    return ensureBuiltInBrowser().keepTab(parseBuiltInBrowserTabArgs(arg, IPC.builtInBrowserKeepTab), win);
  });

  handle(IPC.builtInBrowserHandTabToChat, async (event, arg) => {
    const win = guardBuiltInBrowserIpc(event, IPC.builtInBrowserHandTabToChat, { windowMs: 10_000, max: 60 });
    return ensureBuiltInBrowser().handTabToChat(parseBuiltInBrowserTabArgs(arg, IPC.builtInBrowserHandTabToChat), win);
  });

  handle(IPC.builtInBrowserCloseTab, async (event, arg) => {
    const win = guardBuiltInBrowserIpc(event, IPC.builtInBrowserCloseTab, { windowMs: 10_000, max: 80 });
    return ensureBuiltInBrowser().closeTab(parseBuiltInBrowserTabArgs(arg, IPC.builtInBrowserCloseTab), win);
  });

  // Passwords in the browser, for the person in front of this window. The tab
  // is on this computer; main reads its URL itself, and no value comes back.
  const readTabId = (arg: unknown, channel: string): string => {
    const tabId = arg && typeof arg === "object" ? (arg as { tabId?: unknown }).tabId : null;
    if (typeof tabId !== "string" || !tabId.trim()) throw new Error(`${channel} needs a tabId.`);
    return tabId.trim();
  };
  const readOfferId = (arg: unknown, channel: string): string => {
    const offerId = arg && typeof arg === "object" ? (arg as { offerId?: unknown }).offerId : null;
    if (typeof offerId !== "string" || !offerId.trim()) throw new Error(`${channel} needs an offerId.`);
    return offerId.trim();
  };
  // Messages is this Mac's (its database, its Messages app): no pin, no other machine.
  handle(IPC.messagesIntegrationStatus, async (event) => {
    guardBuiltInBrowserIpc(event, IPC.messagesIntegrationStatus, { windowMs: 10_000, max: 30 });
    return ensureBuiltInBrowser().messagesStatus();
  });
  handle(IPC.messagesIntegrationSet, async (event, arg) => {
    guardBuiltInBrowserIpc(event, IPC.messagesIntegrationSet, { windowMs: 10_000, max: 30 });
    // The service keeps only its four boolean switches.
    return ensureBuiltInBrowser().messagesSetSettings(arg && typeof arg === "object" ? arg as Record<string, unknown> : {});
  });
  handle(IPC.builtInBrowserSavedLogins, async (event, arg) => {
    const win = guardBuiltInBrowserIpc(event, IPC.builtInBrowserSavedLogins, { windowMs: 10_000, max: 60 });
    return ensureBuiltInBrowser().savedLoginsForTab({ tabId: readTabId(arg, IPC.builtInBrowserSavedLogins) }, win);
  });
  handle(IPC.builtInBrowserFillSavedLogin, async (event, arg) => {
    const win = guardBuiltInBrowserIpc(event, IPC.builtInBrowserFillSavedLogin, { windowMs: 10_000, max: 20 });
    const itemId = arg && typeof arg === "object" ? (arg as { itemId?: unknown }).itemId : null;
    if (typeof itemId !== "string" || !itemId) throw new Error("fillSavedLogin needs an itemId.");
    return ensureBuiltInBrowser().fillSavedLogin({ tabId: readTabId(arg, IPC.builtInBrowserFillSavedLogin), itemId }, win);
  });
  handle(IPC.builtInBrowserLoginOffer, async (event, arg) => {
    const win = guardBuiltInBrowserIpc(event, IPC.builtInBrowserLoginOffer, { windowMs: 10_000, max: 60 });
    return ensureBuiltInBrowser().loginOfferForTab({ tabId: readTabId(arg, IPC.builtInBrowserLoginOffer) }, win);
  });
  handle(IPC.builtInBrowserAcceptLoginOffer, async (event, arg) => {
    guardBuiltInBrowserIpc(event, IPC.builtInBrowserAcceptLoginOffer, { windowMs: 10_000, max: 20 });
    return ensureBuiltInBrowser().acceptLoginOffer({ offerId: readOfferId(arg, IPC.builtInBrowserAcceptLoginOffer) });
  });
  handle(IPC.builtInBrowserDismissLoginOffer, async (event, arg) => {
    guardBuiltInBrowserIpc(event, IPC.builtInBrowserDismissLoginOffer, { windowMs: 10_000, max: 20 });
    ensureBuiltInBrowser().dismissLoginOffer({ offerId: readOfferId(arg, IPC.builtInBrowserDismissLoginOffer) });
    return null;
  });

  handle(IPC.builtInBrowserReload, async (event, arg) => {
    const win = guardBuiltInBrowserIpc(event, IPC.builtInBrowserReload, { windowMs: 10_000, max: 60 });
    return ensureBuiltInBrowser().reload(parseBuiltInBrowserTabTargetArgs(arg, IPC.builtInBrowserReload), win);
  });

  handle(IPC.builtInBrowserGoBack, async (event, arg) => {
    const win = guardBuiltInBrowserIpc(event, IPC.builtInBrowserGoBack, { windowMs: 10_000, max: 80 });
    return ensureBuiltInBrowser().goBack(parseBuiltInBrowserTabTargetArgs(arg, IPC.builtInBrowserGoBack), win);
  });

  handle(IPC.builtInBrowserGoForward, async (event, arg) => {
    const win = guardBuiltInBrowserIpc(event, IPC.builtInBrowserGoForward, { windowMs: 10_000, max: 80 });
    return ensureBuiltInBrowser().goForward(parseBuiltInBrowserTabTargetArgs(arg, IPC.builtInBrowserGoForward), win);
  });

  handle(IPC.builtInBrowserStop, async (event, arg) => {
    const win = guardBuiltInBrowserIpc(event, IPC.builtInBrowserStop, { windowMs: 10_000, max: 80 });
    return ensureBuiltInBrowser().stop(parseBuiltInBrowserTabTargetArgs(arg, IPC.builtInBrowserStop), win);
  });

  handle(IPC.builtInBrowserStartInspect, async (event, arg) => {
    const win = guardBuiltInBrowserIpc(event, IPC.builtInBrowserStartInspect, { windowMs: 10_000, max: 40 });
    return ensureBuiltInBrowser().startInspect(parseBuiltInBrowserProjectScopeInput(arg, IPC.builtInBrowserStartInspect), win);
  });

  handle(IPC.builtInBrowserStopInspect, async (event, arg) => {
    const win = guardBuiltInBrowserIpc(event, IPC.builtInBrowserStopInspect, { windowMs: 10_000, max: 80 });
    return ensureBuiltInBrowser().stopInspect(parseBuiltInBrowserProjectScopeInput(arg, IPC.builtInBrowserStopInspect), win);
  });

  handle(IPC.builtInBrowserCaptureScreenshot, async (event, arg) => {
    const win = guardBuiltInBrowserIpc(event, IPC.builtInBrowserCaptureScreenshot, { windowMs: 10_000, max: 30 });
    // A renderer that polls the pane races tab closure by construction, so an
    // empty pane answers with a typed result rather than throwing an IPC error
    // on every tick. Every other failure still propagates.
    try {
      const screenshot = await ensureBuiltInBrowser().captureScreenshot(
        parseBuiltInBrowserTabTargetArgs(arg, IPC.builtInBrowserCaptureScreenshot),
        win,
      );
      return { ok: true, ...screenshot } satisfies BuiltInBrowserScreenshotResult;
    } catch (error) {
      if (isBuiltInBrowserNoTabError(error)) {
        // Softened to a typed result, so the tab that lost the race is the only
        // thing left worth recording.
        getCtx().logger.debug("built_in_browser.screenshot_no_tab", { tabId: error.tabId });
        return { ok: false, reason: "no_tab" } satisfies BuiltInBrowserScreenshotResult;
      }
      if (isBuiltInBrowserCaptureUnavailableError(error)) {
        // The panel's underlay capture racing its own hide. It happened three
        // times per Browser -> Terminal switch and each one printed
        // `Error occurred in handler ... Page.enable timed out after 3000ms`
        // into the log of a session where nothing was actually wrong.
        getCtx().logger.debug("built_in_browser.screenshot_unavailable", { err: error.message });
        return { ok: false, reason: "unavailable" } satisfies BuiltInBrowserScreenshotResult;
      }
      throw error;
    }
  });

  handle(IPC.builtInBrowserSelectPoint, async (event, arg) => {
    const win = guardBuiltInBrowserIpc(event, IPC.builtInBrowserSelectPoint, { windowMs: 10_000, max: 80 });
    return ensureBuiltInBrowser().selectPoint(parseBuiltInBrowserSelectPointArgs(arg, IPC.builtInBrowserSelectPoint), win);
  });

  handle(IPC.builtInBrowserSelectCurrent, async (event, arg) => {
    const win = guardBuiltInBrowserIpc(event, IPC.builtInBrowserSelectCurrent, { windowMs: 10_000, max: 80 });
    return ensureBuiltInBrowser().selectCurrent(parseBuiltInBrowserProjectScopeInput(arg, IPC.builtInBrowserSelectCurrent), win);
  });

  handle(IPC.builtInBrowserClearSelection, async (event, arg) => {
    const win = guardBuiltInBrowserIpc(event, IPC.builtInBrowserClearSelection, { windowMs: 10_000, max: 80 });
    return ensureBuiltInBrowser().clearSelection(parseBuiltInBrowserProjectScopeInput(arg, IPC.builtInBrowserClearSelection), win);
  });

  handle(IPC.builtInBrowserEndHandoff, async (event, arg) => {
    const win = guardBuiltInBrowserIpc(event, IPC.builtInBrowserEndHandoff, { windowMs: 10_000, max: 30 });
    const record = isRecord(arg) ? arg : {};
    return ensureBuiltInBrowser().endHandoff(
      {
        ...parseBuiltInBrowserTabTargetArgs(arg, IPC.builtInBrowserEndHandoff),
        // Only the two human-initiated endings are reachable from a renderer;
        // `tab-closed` and `timeout` are the service's own to record.
        endedBy: record.endedBy === "auto-offer" ? "auto-offer" : "human",
      },
      win,
    );
  });

  handle(IPC.builtInBrowserSetEmulation, async (event, arg) => {
    const win = guardBuiltInBrowserIpc(event, IPC.builtInBrowserSetEmulation, { windowMs: 10_000, max: 60 });
    return ensureBuiltInBrowser().setEmulation(
      parseBuiltInBrowserSetEmulationArgs(arg, IPC.builtInBrowserSetEmulation),
      win,
    );
  });

  handle(IPC.builtInBrowserSetZoom, async (event, arg) => {
    const win = guardBuiltInBrowserIpc(event, IPC.builtInBrowserSetZoom, { windowMs: 10_000, max: 200 });
    return ensureBuiltInBrowser().setZoom(parseBuiltInBrowserSetZoomArgs(arg, IPC.builtInBrowserSetZoom), win);
  });

  handle(IPC.builtInBrowserFocusHost, async (event) => {
    // Rate limit sized for the chord that drives it: a human pressing ⌘F, not
    // a loop. Nothing here reads the payload, so there is nothing to parse.
    const win = guardBuiltInBrowserIpc(event, IPC.builtInBrowserFocusHost, { windowMs: 10_000, max: 60 });
    return ensureBuiltInBrowser().focusHost(win);
  });

  handle(IPC.builtInBrowserClaimRemoteRequest, async (event, arg) => {
    guardBuiltInBrowserIpc(event, IPC.builtInBrowserClaimRemoteRequest, { windowMs: 10_000, max: 120 });
    const record = isRecord(arg) ? arg : {};
    const requestId = typeof record.requestId === "string" ? record.requestId : "";
    return { claimed: builtInBrowserRemoteRequestClaims.claim(requestId) };
  });

  // A browser command from an agent on another machine whose user sits at
  // this desktop. The renderer received it and set which project's tabs it
  // means; the browser itself is here.
  handle(IPC.builtInBrowserRunRemoteAgentCall, async (event, arg) => {
    guardBuiltInBrowserIpc(event, IPC.builtInBrowserRunRemoteAgentCall, { windowMs: 10_000, max: 400 });
    const record = isRecord(arg) ? arg : {};
    return runRemoteAgentBrowserCall({
      service: ensureBuiltInBrowser(),
      method: typeof record.method === "string" ? record.method : "",
      input: isRecord(record.input) ? record.input : {},
    });
  });

  handle(IPC.builtInBrowserFindInPage, async (event, arg) => {
    const win = guardBuiltInBrowserIpc(event, IPC.builtInBrowserFindInPage, { windowMs: 10_000, max: 200 });
    return ensureBuiltInBrowser().findInPage(parseBuiltInBrowserFindInPageArgs(arg, IPC.builtInBrowserFindInPage), win);
  });

  handle(IPC.builtInBrowserStopFindInPage, async (event, arg) => {
    const win = guardBuiltInBrowserIpc(event, IPC.builtInBrowserStopFindInPage, { windowMs: 10_000, max: 200 });
    const input = parseBuiltInBrowserStopFindInPageArgs(arg, IPC.builtInBrowserStopFindInPage);
    // Same shape as `captureScreenshot` above, for the same reason: the find
    // bar's own unmount is what ends a find, and unmounting because the last
    // tab closed must not surface as an IPC error nobody can act on.
    try {
      return await ensureBuiltInBrowser().stopFindInPage(input, win);
    } catch (error) {
      if (isBuiltInBrowserNoTabError(error)) {
        getCtx().logger.debug("built_in_browser.stop_find_no_tab", { tabId: error.tabId });
        return {
          tabId: "",
          stopped: false,
          // Deliberately guarded: `getStatus` routes through the project
          // collection and throws its own error when no window holds that
          // project — swapping a benign "there was no tab" for a different IPC
          // rejection is exactly what this catch exists to avoid.
          status: safeBuiltInBrowserStatus(input, win),
        } satisfies BuiltInBrowserStopFindInPageResult;
      }
      throw error;
    }
  });

  handle(IPC.builtInBrowserSetDevTools, async (event, arg) => {
    const win = guardBuiltInBrowserIpc(event, IPC.builtInBrowserSetDevTools, { windowMs: 10_000, max: 40 });
    return ensureBuiltInBrowser().setDevTools(parseBuiltInBrowserSetDevToolsArgs(arg, IPC.builtInBrowserSetDevTools), win);
  });

  handle(IPC.builtInBrowserSetNetworkLogging, async (event, arg) => {
    const win = guardBuiltInBrowserIpc(event, IPC.builtInBrowserSetNetworkLogging, { windowMs: 10_000, max: 40 });
    return ensureBuiltInBrowser().setNetworkLogging(
      parseBuiltInBrowserSetNetworkLoggingArgs(arg, IPC.builtInBrowserSetNetworkLogging),
      win,
    );
  });

  handle(IPC.builtInBrowserGetNetworkLog, async (event, arg) => {
    const win = guardBuiltInBrowserIpc(event, IPC.builtInBrowserGetNetworkLog, { windowMs: 10_000, max: 120 });
    return ensureBuiltInBrowser().getNetworkLog(
      parseBuiltInBrowserNetworkLogArgs(arg, IPC.builtInBrowserGetNetworkLog),
      win,
    );
  });

  handle(IPC.builtInBrowserExportHar, async (event, arg) => {
    const win = guardBuiltInBrowserIpc(event, IPC.builtInBrowserExportHar, { windowMs: 60_000, max: 20 });
    return ensureBuiltInBrowser().exportHar(parseBuiltInBrowserExportHarArgs(arg, IPC.builtInBrowserExportHar), win);
  });

  handle(IPC.builtInBrowserStartRecording, async (event, arg) => {
    const win = guardBuiltInBrowserIpc(event, IPC.builtInBrowserStartRecording, { windowMs: 60_000, max: 20 });
    return ensureBuiltInBrowser().startRecording(
      parseBuiltInBrowserStartRecordingArgs(arg, IPC.builtInBrowserStartRecording),
      win,
    );
  });

  handle(IPC.builtInBrowserStopRecording, async (event, arg) => {
    const win = guardBuiltInBrowserIpc(event, IPC.builtInBrowserStopRecording, { windowMs: 60_000, max: 20 });
    return ensureBuiltInBrowser().stopRecording(
      parseBuiltInBrowserStopRecordingArgs(arg, IPC.builtInBrowserStopRecording),
      win,
    );
  });

  // Preview streams are refcounted in the service, so the rate limit only has
  // to stop a wedged renderer from thrashing subscribe/unsubscribe — a card
  // subscribes once per mount, not per frame.
  handle(IPC.builtInBrowserStartPreviewStream, async (event, arg) => {
    const win = guardBuiltInBrowserIpc(event, IPC.builtInBrowserStartPreviewStream, { windowMs: 60_000, max: 120 });
    return ensureBuiltInBrowser().startPreviewStream(
      parseBuiltInBrowserStartPreviewStreamArgs(arg, IPC.builtInBrowserStartPreviewStream),
      win,
      // The subscription's owner, taken from the sender rather than the payload
      // so a renderer cannot release another renderer's cards by claiming its
      // id. A crash then drops exactly this renderer's streams.
      String(event.sender.id),
    );
  });

  handle(IPC.builtInBrowserStopPreviewStream, async (event, arg) => {
    const win = guardBuiltInBrowserIpc(event, IPC.builtInBrowserStopPreviewStream, { windowMs: 60_000, max: 120 });
    return ensureBuiltInBrowser().stopPreviewStream(
      parseBuiltInBrowserStopPreviewStreamArgs(arg, IPC.builtInBrowserStopPreviewStream),
      win,
      String(event.sender.id),
    );
  });

  const requirePtyService = (): ReturnType<typeof createPtyService> => {
    const ctx = getCtx();
    const service = ctx.ptyService;
    if (!service) {
      const message = `${BRAND.NAME} terminal service is not available for this project window. Reopen the project and try again.`;
      // Expected only in the no-project window, which has no terminals. A
      // project context without one is a wiring bug: report it.
      if (!ctx.projectId) throw new AdeExpectedError(message, "environment");
      throw new Error(message);
    }
    return service;
  };

  handle(IPC.ptyCreate, async (_event, arg: PtyCreateArgs): Promise<PtyCreateResult> => {
    return await requirePtyService().create(arg);
  });

  handle(IPC.ptyResumeSession, async (_event, arg: PtyResumeSessionArgs): Promise<PtyResumeSessionResult> => {
    const ctx = getCtx();
    const result = await requirePtyService().resumeSession(arg);
    if (result.resumed) {
      try {
        ctx.agentChatService?.notifyParentOfCliChildSpawn?.(result.sessionId, { resumed: true });
      } catch (error) {
        ctx.logger.warn("pty.resume_parent_notify_failed", {
          sessionId: result.sessionId,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
    return result;
  });

  handle(IPC.ptySendToSession, async (_event, arg: PtySendToSessionArgs): Promise<PtySendToSessionResult> => {
    const ctx = getCtx();
    const result = await requirePtyService().sendToSession(arg);
    if (result.resumed) {
      try {
        ctx.agentChatService?.notifyParentOfCliChildSpawn?.(result.sessionId, { resumed: true });
      } catch (error) {
        ctx.logger.warn("pty.resume_parent_notify_failed", {
          sessionId: result.sessionId,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
    return result;
  });

  handle(IPC.ptyWrite, async (_event, arg: { ptyId: string; data: string }): Promise<void> => {
    requirePtyService().write(arg);
  });

  handle(IPC.ptyResize, async (_event, arg: { ptyId: string; cols: number; rows: number }): Promise<void> => {
    requirePtyService().resize(arg);
  });

  handle(IPC.ptyDispose, async (_event, arg: PtyDisposeArgs): Promise<PtyDisposeResult> => {
    const pty = requirePtyService();
    return arg.confirmProcessExit === true ? pty.disposeWithExitReceipt(arg) : pty.dispose(arg);
  });

  handle(IPC.ptyShellSettingsGet, async () => requirePtyService().getShellSettings());

  handle(IPC.ptySetDefaultShell, async (_event, arg: { shellId?: unknown }) =>
    requirePtyService().setDefaultShell(arg ?? {}),
  );

  handle(IPC.ptyReleaseSignInHold, async (_event, arg: PtyReleaseSignInHoldArgs): Promise<PtyReleaseSignInHoldResult> =>
    requirePtyService().releaseSignInHold(arg),
  );

  handle(IPC.terminalList, async (_event, arg) =>
    requirePtyService().listTerminals(parseTerminalListArgs(arg)),
  );

  handle(IPC.terminalRead, async (_event, arg) =>
    requirePtyService().readTerminal(parseTerminalReadArgs(arg)),
  );

  handle(IPC.terminalPreview, async (_event, arg) =>
    requirePtyService().previewTerminal(parseTerminalPreviewArgs(arg)),
  );

  handle(IPC.terminalWrite, async (_event, arg) =>
    await requirePtyService().writeTerminal(parseTerminalWriteArgs(arg)),
  );

  handle(IPC.terminalSignal, async (_event, arg) =>
    requirePtyService().signalTerminal(parseTerminalSignalArgs(arg)),
  );

  handle(IPC.terminalActiveForChat, async (_event, arg) =>
    requirePtyService().activeForChat(parseTerminalActiveForChatArgs(arg)),
  );

  handle(IPC.terminalReattachChatCli, async (_event, arg) =>
    await requirePtyService().reattachChatCli(parseTerminalReattachArgs(arg)),
  );

  // Terminal watches (in-process desktop only; a runtime-bound window routes
  // these to its brain as `terminal.*` actions).
  const requireTerminalWatchService = (): TerminalWatchService => {
    const service = getCtx().terminalWatchService;
    if (!service) throw new Error("Terminal watches are not available in this window.");
    return service;
  };
  handle(IPC.terminalWatch, async (_event, arg) =>
    await requireTerminalWatchService().watch(readTerminalWatchArgs(arg)),
  );
  handle(IPC.terminalUnwatch, async (_event, arg) =>
    requireTerminalWatchService().unwatch(readTerminalUnwatchArgs(arg)),
  );
  handle(IPC.terminalListWatches, async (_event, arg) =>
    getCtx().terminalWatchService?.listWatches(readTerminalListWatchesArgs(arg)) ?? [],
  );

  const ensureDiffContext = (): AppContextWith<"diffService"> => {
    const ctx = getCtx();
    requireAppContextServices(ctx, ["diffService"] as const);
    return ctx;
  };

  const ensureFileContext = (): AppContextWith<"fileService"> => {
    const ctx = getCtx();
    requireAppContextServices(ctx, ["fileService"] as const);
    return ctx;
  };

  const ensureGitContext = (): AppContextWith<"gitService"> => {
    const ctx = getCtx();
    requireAppContextServices(ctx, ["gitService"] as const);
    return ctx;
  };

  const ensureGitLaneContext = (): AppContextWith<"gitService" | "laneService"> => {
    const ctx = getCtx();
    requireAppContextServices(ctx, ["gitService", "laneService"] as const);
    return ctx;
  };

  const ensureConflictContext = (): AppContextWith<"conflictService"> => {
    const ctx = getCtx();
    requireAppContextServices(ctx, ["conflictService"] as const);
    return ctx;
  };

  const ensureConflictJobContext = (): AppContextWith<"conflictService" | "jobEngine"> => {
    const ctx = getCtx();
    requireAppContextServices(ctx, ["conflictService", "jobEngine"] as const);
    return ctx;
  };

  handle(IPC.diffGetChanges, async (_event, arg: GetDiffChangesArgs) => {
    const ctx = ensureDiffContext();
    return await withIpcTiming(ctx, "diff.getChanges", async () => await ctx.diffService.getChanges(arg.laneId), {
      laneId: arg.laneId,
    });
  });

  handle(IPC.diffGetBranchChanges, async (_event, arg: GetDiffChangesArgs) => {
    const ctx = ensureDiffContext();
    return await withIpcTiming(ctx, "diff.getBranchChanges", async () => await ctx.diffService.getBranchChanges(arg.laneId), {
      laneId: arg.laneId,
    });
  });

  handle(IPC.diffGetFile, async (_event, arg: GetFileDiffArgs) => {
    const ctx = ensureDiffContext();
    return await withIpcTiming(
      ctx,
      "diff.getFile",
      async () => await ctx.diffService.getFileDiff({
        laneId: arg.laneId,
        filePath: arg.path,
        mode: arg.mode,
        compareRef: arg.compareRef,
        compareTo: arg.compareTo
      }),
      {
        laneId: arg.laneId,
        mode: arg.mode,
        pathLength: arg.path.length,
      }
    );
  });

  handle(IPC.diffGetFilePatch, async (_event, arg: GetFilePatchArgs) => {
    const ctx = ensureDiffContext();
    return await withIpcTiming(
      ctx,
      "diff.getFilePatch",
      async () => await ctx.diffService.getFilePatch({
        laneId: arg.laneId,
        filePath: arg.path,
        mode: arg.mode,
        compareRef: arg.compareRef,
        compareTo: arg.compareTo
      }),
      {
        laneId: arg.laneId,
        mode: arg.mode,
        pathLength: arg.path.length,
      }
    );
  });

  handle(IPC.filesWriteTextAtomic, async (_event, arg: WriteTextAtomicArgs): Promise<void> => {
    const ctx = ensureFileContext();
    ctx.fileService.writeTextAtomic({ laneId: arg.laneId, relPath: arg.path, text: arg.text });
  });

  handle(IPC.filesListWorkspaces, async (_event, arg: FilesListWorkspacesArgs = {}): Promise<FilesWorkspace[]> => {
    const ctx = ensureFileContext();
    return ctx.fileService.listWorkspaces(arg);
  });

  handle(IPC.filesListTree, async (_event, arg: FilesListTreeArgs): Promise<FileTreeNode[]> => {
    const ctx = ensureFileContext();
    return await withIpcTiming(
      ctx,
      "files.listTree",
      async () => await ctx.fileService.listTree(arg),
      {
        workspaceId: arg.workspaceId,
        hasParentPath: Boolean(arg.parentPath),
        depth: arg.depth
      }
    );
  });

  handle(IPC.filesListTreeChildren, async (_event, arg: FilesListTreeChildrenArgs): Promise<FilesListTreeChildrenResult> => {
    const ctx = ensureFileContext();
    return await withIpcTiming(
      ctx,
      "files.listTreeChildren",
      async () => await ctx.fileService.listTreeChildren(arg),
      {
        workspaceId: arg.workspaceId,
        offset: arg.offset,
        limit: arg.limit,
      }
    );
  });

  handle(IPC.filesRefreshGitDecorations, async (_event, arg: FilesRefreshGitDecorationsArgs): Promise<FilesGitStatusEvent> => {
    const ctx = ensureFileContext();
    return await withIpcTiming(
      ctx,
      "files.refreshGitDecorations",
      async () => await ctx.fileService.refreshGitDecorations(arg),
      {
        workspaceId: arg.workspaceId,
        forceFresh: Boolean(arg.forceFresh),
      }
    );
  });

  handle(IPC.filesOpenExternalPath, async (_event, arg: FilesOpenExternalPathArgs): Promise<FilesOpenExternalPathResult> => {
    const ctx = ensureFileContext();
    return await withIpcTiming(
      ctx,
      "files.openExternalPath",
      async () => await ctx.fileService.openExternalPath(arg),
      {
        pathLength: arg.path.length,
      }
    );
  });

  handle(IPC.filesReadFile, async (_event, arg: FilesReadFileArgs): Promise<FileContent> => {
    const ctx = ensureFileContext();
    return await withIpcTiming(
      ctx,
      "files.readFile",
      async () => await ctx.fileService.readFile(arg),
      {
        workspaceId: arg.workspaceId,
        pathLength: arg.path.length,
      }
    );
  });

  handle(IPC.filesReadFileRange, async (_event, arg: FilesReadFileRangeArgs): Promise<FilesReadFileRangeResult> => {
    const ctx = ensureFileContext();
    return await withIpcTiming(
      ctx,
      "files.readFileRange",
      async () => await ctx.fileService.readFileRange(arg),
      {
        workspaceId: arg.workspaceId,
        offset: arg.offset,
        length: arg.length,
      }
    );
  });

  handle(IPC.filesGitBlame, async (_event, arg: FilesGitBlameArgs): Promise<FilesGitBlameResult> => {
    const ctx = ensureFileContext();
    return await withIpcTiming(
      ctx,
      "files.gitBlame",
      async () => await ctx.fileService.blame(arg),
      {
        workspaceId: arg.workspaceId,
        hasRange: Boolean(arg.startLine && arg.endLine),
      }
    );
  });

  handle(IPC.filesWriteText, async (_event, arg: FilesWriteTextArgs): Promise<void> => {
    const ctx = ensureFileContext();
    ctx.fileService.writeWorkspaceText(arg);
  });

  handle(IPC.filesCreateFile, async (_event, arg: FilesCreateFileArgs): Promise<void> => {
    const ctx = ensureFileContext();
    ctx.fileService.createFile(arg);
  });

  handle(IPC.filesCreateDirectory, async (_event, arg: FilesCreateDirectoryArgs): Promise<void> => {
    const ctx = ensureFileContext();
    ctx.fileService.createDirectory(arg);
  });

  handle(IPC.filesRename, async (_event, arg: FilesRenameArgs): Promise<void> => {
    const ctx = ensureFileContext();
    ctx.fileService.rename(arg);
  });

  handle(IPC.filesDelete, async (_event, arg: FilesDeleteArgs): Promise<void> => {
    const ctx = ensureFileContext();
    await ctx.fileService.deletePath(arg);
  });

  handle(IPC.filesWatchChanges, async (event, arg: FilesWatchArgs): Promise<void> => {
    const ctx = ensureFileContext();
    const senderId = event.sender.id;
    if (!watcherCleanupBoundSenders.has(senderId)) {
      watcherCleanupBoundSenders.add(senderId);
      event.sender.once("destroyed", () => {
        watcherCleanupBoundSenders.delete(senderId);
        try {
          getCtx().fileService?.stopWatchingBySender(senderId);
        } catch {
          // context may already be disposed/switched
        }
      });
    }
    await ctx.fileService.watchWorkspace(arg, (payload: FileChangeEvent) => {
      try {
        event.sender.send(IPC.filesChange, payload);
      } catch {
        // ignore detached renderer
      }
    }, senderId);
  });

  handle(IPC.filesStopWatching, async (event, arg: FilesWatchArgs): Promise<void> => {
    const ctx = ensureFileContext();
    ctx.fileService.stopWatching(arg, event.sender.id);
  });

  handle(IPC.filesQuickOpen, async (_event, arg: FilesQuickOpenArgs): Promise<FilesQuickOpenItem[]> => {
    const ctx = ensureFileContext();
    return await ctx.fileService.quickOpen(arg);
  });

  handle(IPC.filesSearchText, async (_event, arg: FilesSearchTextArgs): Promise<FilesSearchTextMatch[]> => {
    const ctx = ensureFileContext();
    return await ctx.fileService.searchText(arg);
  });

  handle(IPC.gitStageFile, async (_event, arg: GitFileActionArgs): Promise<GitActionResult> => {
    const ctx = ensureGitContext();
    return ctx.gitService.stageFile(arg);
  });

  handle(IPC.gitStageAll, async (_event, arg: GitBatchFileActionArgs): Promise<GitActionResult> => {
    const ctx = ensureGitContext();
    return ctx.gitService.stageAll(arg);
  });

  handle(IPC.gitUnstageFile, async (_event, arg: GitFileActionArgs): Promise<GitActionResult> => {
    const ctx = ensureGitContext();
    return ctx.gitService.unstageFile(arg);
  });

  handle(IPC.gitUnstageAll, async (_event, arg: GitBatchFileActionArgs): Promise<GitActionResult> => {
    const ctx = ensureGitContext();
    return ctx.gitService.unstageAll(arg);
  });

  handle(IPC.gitDiscardFile, async (_event, arg: GitFileActionArgs): Promise<GitActionResult> => {
    const ctx = ensureGitContext();
    return ctx.gitService.discardFile(arg);
  });

  handle(IPC.gitRestoreStagedFile, async (_event, arg: GitFileActionArgs): Promise<GitActionResult> => {
    const ctx = ensureGitContext();
    return ctx.gitService.restoreStagedFile(arg);
  });

  handle(IPC.gitCommit, async (_event, arg: GitCommitArgs): Promise<GitActionResult> => {
    const ctx = ensureGitContext();
    return ctx.gitService.commit(arg);
  });

  handle(IPC.gitListRecentCommits, async (_event, arg: GitListRecentCommitsArgs): Promise<GitCommitSummary[]> => {
    const ctx = ensureGitContext();
    return ctx.gitService.listRecentCommits(arg);
  });

  handle(IPC.gitListCommitFiles, async (_event, arg: GitListCommitFilesArgs): Promise<string[]> => {
    const ctx = ensureGitContext();
    return await ctx.gitService.listCommitFiles(arg);
  });

  handle(IPC.gitGetCommitMessage, async (_event, arg: GitGetCommitMessageArgs): Promise<string> => {
    const ctx = ensureGitContext();
    return await ctx.gitService.getCommitMessage(arg);
  });

  handle(
    IPC.gitGetCommit,
    async (_event, arg: { laneId: string; commitSha: string }): Promise<GitCommitSummary | null> => {
      const ctx = getCtx();
      requireAppContextServices(ctx, ["gitService"] as const);
      return await ctx.gitService.getCommit(arg);
    },
  );

  handle(
    IPC.gitIsCommitInLaneHistory,
    async (_event, arg: { laneId: string; commitSha: string }): Promise<boolean> => {
      const ctx = getCtx();
      requireAppContextServices(ctx, ["gitService"] as const);
      return await ctx.gitService.isCommitInLaneHistory(arg);
    },
  );

  handle(IPC.gitRevertCommit, async (_event, arg: GitRevertArgs): Promise<GitActionResult> => {
    const ctx = ensureGitContext();
    return ctx.gitService.revertCommit(arg);
  });

  handle(IPC.gitCherryPickCommit, async (_event, arg: GitCherryPickArgs): Promise<GitActionResult> => {
    const ctx = ensureGitContext();
    return ctx.gitService.cherryPickCommit(arg);
  });

  handle(IPC.gitCreateTag, async (_event, arg: GitCreateTagArgs): Promise<GitActionResult> => {
    const ctx = ensureGitContext();
    return ctx.gitService.createTag(arg);
  });

  handle(IPC.gitResetToCommit, async (_event, arg: GitResetCommitArgs): Promise<GitActionResult> => {
    const ctx = ensureGitContext();
    return ctx.gitService.resetToCommit(arg);
  });

  handle(IPC.gitStashPush, async (_event, arg: GitStashPushArgs): Promise<GitActionResult> => {
    const ctx = ensureGitContext();
    return ctx.gitService.stashPush(arg);
  });

  handle(IPC.gitStashList, async (_event, arg: { laneId: string }): Promise<GitStashSummary[]> => {
    const ctx = ensureGitContext();
    return ctx.gitService.listStashes(arg);
  });

  handle(IPC.gitStashApply, async (_event, arg: GitStashRefArgs): Promise<GitActionResult> => {
    const ctx = ensureGitContext();
    return ctx.gitService.stashApply(arg);
  });

  handle(IPC.gitStashPop, async (_event, arg: GitStashRefArgs): Promise<GitActionResult> => {
    const ctx = ensureGitContext();
    return ctx.gitService.stashPop(arg);
  });

  handle(IPC.gitStashDrop, async (_event, arg: GitStashRefArgs): Promise<GitActionResult> => {
    const ctx = ensureGitContext();
    return ctx.gitService.stashDrop(arg);
  });

  handle(IPC.gitStashClear, async (_event, arg: { laneId: string }): Promise<GitActionResult> => {
    const ctx = ensureGitContext();
    return ctx.gitService.stashClear(arg);
  });

  handle(IPC.gitFetch, async (_event, arg: { laneId: string }): Promise<GitActionResult> => {
    const ctx = ensureGitContext();
    return ctx.gitService.fetch(arg);
  });

  handle(IPC.gitPull, async (_event, arg: GitPullArgs): Promise<GitActionResult> => {
    const ctx = ensureGitContext();
    return ctx.gitService.pull(arg);
  });

  handle(IPC.gitUndoLastHeadChange, async (_event, arg: GitHeadChangeActionArgs): Promise<GitActionResult> => {
    const ctx = ensureGitContext();
    return ctx.gitService.undoLastHeadChange(arg);
  });

  handle(IPC.gitRedoLastHeadChange, async (_event, arg: GitHeadChangeActionArgs): Promise<GitActionResult> => {
    const ctx = ensureGitContext();
    return ctx.gitService.redoLastHeadChange(arg);
  });

  handle(IPC.gitGetSyncStatus, async (_event, arg: { laneId: string }): Promise<GitUpstreamSyncStatus> => {
    const ctx = ensureGitContext();
    return await ctx.gitService.getSyncStatus(arg);
  });

  handle(IPC.gitGetSyncStatuses, async (_event, arg: GitSyncStatusesArgs): Promise<GitSyncStatuses> => {
    const ctx = ensureGitContext();
    return await ctx.gitService.getSyncStatuses(arg);
  });

  handle(IPC.gitGetOriginRemote, async (_event, arg: { laneId: string }): Promise<{ remoteUrl: string | null; branch: string | null }> => {
    const ctx = ensureGitLaneContext();
    const laneId = typeof arg?.laneId === "string" ? arg.laneId.trim() : "";
    const fallback = { remoteUrl: null, branch: null } as const;
    if (!laneId) return fallback;
    // One owner for the read, shared with the runtime action: it strips
    // credentials and names GitHub's host for an SSH alias of GitHub.
    try {
      return await ctx.gitService.getOriginRemote({ laneId });
    } catch {
      // An unknown lane, or one whose worktree is gone (an unmounted drive),
      // reads as no remote. The lane row still knows its branch.
      try {
        return { remoteUrl: null, branch: ctx.laneService.getLaneBaseAndBranch(laneId).branchRef?.trim() || null };
      } catch {
        return fallback;
      }
    }
  });

  handle(IPC.gitGetOpenPrForBranch, async (_event, arg: { laneId: string; branch?: string }): Promise<{ prUrl: string | null; prNumber: number | null; title: string | null; headRefName: string | null }> => {
    const ctx = ensureGitLaneContext();
    const fallback = { prUrl: null, prNumber: null, title: null, headRefName: null } as const;
    const laneId = typeof arg?.laneId === "string" ? arg.laneId.trim() : "";
    if (!laneId) return fallback;
    let worktreePath: string;
    let laneBranch: string | null = null;
    try {
      const info = ctx.laneService.getLaneBaseAndBranch(laneId);
      worktreePath = info.worktreePath;
      laneBranch = info.branchRef?.trim() || null;
    } catch {
      return fallback;
    }
    if (!worktreePath) return fallback;
    const requestedBranch = typeof arg?.branch === "string" ? arg.branch.trim() : "";
    const branch = requestedBranch || laneBranch;
    if (!branch) return fallback;

    return await lookupOpenPrForBranch({ worktreePath, branch });
  });

  handle(IPC.gitSync, async (_event, arg: GitSyncArgs): Promise<GitActionResult> => {
    const ctx = ensureGitContext();
    return ctx.gitService.sync(arg);
  });

  handle(IPC.gitPush, async (_event, arg: GitPushArgs): Promise<GitActionResult> => {
    const ctx = ensureGitLaneContext();
    const result = await ctx.gitService.push(arg);
    const lane = await ctx.laneService
      .list({ includeArchived: true, includeStatus: false })
      .then((lanes) => lanes.find((entry) => entry.id === arg.laneId) ?? null)
      .catch(() => null);
    ctx.automationService?.onGitPushed?.({
      laneId: arg.laneId,
      branchRef: lane?.branchRef ?? null,
      summary: lane ? `Pushed ${lane.branchRef}` : "Pushed branch",
    });
    return result;
  });

  handle(IPC.gitGetConflictState, async (_event, arg: { laneId: string }): Promise<GitConflictState> => {
    const ctx = ensureGitContext();
    return await ctx.gitService.getConflictState({ laneId: arg?.laneId ?? "" });
  });

  handle(IPC.gitRebaseContinue, async (_event, arg: { laneId: string }): Promise<GitActionResult> => {
    const ctx = ensureGitContext();
    return await ctx.gitService.rebaseContinue({ laneId: arg?.laneId ?? "" });
  });

  handle(IPC.gitRebaseAbort, async (_event, arg: { laneId: string }): Promise<GitActionResult> => {
    const ctx = ensureGitContext();
    return await ctx.gitService.rebaseAbort({ laneId: arg?.laneId ?? "" });
  });

  handle(IPC.gitMergeContinue, async (_event, arg: { laneId: string }): Promise<GitActionResult> => {
    const ctx = ensureGitContext();
    return await ctx.gitService.mergeContinue({ laneId: arg?.laneId ?? "" });
  });

  handle(IPC.gitMergeAbort, async (_event, arg: { laneId: string }): Promise<GitActionResult> => {
    const ctx = ensureGitContext();
    return await ctx.gitService.mergeAbort({ laneId: arg?.laneId ?? "" });
  });

  handle(IPC.gitMergeBaseIn, async (_event, arg: GitMergeBaseInArgs): Promise<GitMergeBaseInResult> => {
    const ctx = ensureGitContext();
    return await ctx.gitService.mergeBaseIn({ laneId: arg?.laneId ?? "" });
  });

  handle(IPC.gitListBranches, async (_event, arg: GitListBranchesArgs): Promise<GitBranchSummary[]> => {
    const ctx = ensureGitContext();
    return await ctx.gitService.listBranches(arg);
  });

  handle(IPC.gitGetUserIdentity, async (_event, arg: GitGetUserIdentityArgs): Promise<GitUserIdentity> => {
    const ctx = ensureGitContext();
    return await ctx.gitService.getUserIdentity(arg);
  });

  handle(IPC.gitCheckoutBranch, async (_event, arg: GitCheckoutBranchArgs): Promise<GitActionResult> => {
    const ctx = ensureGitContext();
    return await ctx.gitService.checkoutBranch(arg);
  });

  handle(IPC.conflictsGetLaneStatus, async (_event, arg: GetLaneConflictStatusArgs): Promise<ConflictStatus> => {
    const ctx = ensureConflictContext();
    return await ctx.conflictService.getLaneStatus(arg);
  });

  handle(IPC.conflictsListOverlaps, async (_event, arg: ListOverlapsArgs): Promise<ConflictOverlap[]> => {
    const ctx = ensureConflictContext();
    return await ctx.conflictService.listOverlaps(arg);
  });

  handle(IPC.conflictsGetRiskMatrix, async (): Promise<RiskMatrixEntry[]> => {
    const ctx = ensureConflictContext();
    return await ctx.conflictService.getRiskMatrix();
  });

  handle(IPC.conflictsRunPrediction, async (_event, arg: RunConflictPredictionArgs = {}): Promise<BatchAssessmentResult> => {
    const ctx = ensureConflictContext();
    return await ctx.conflictService.runPrediction(arg);
  });

  handle(IPC.conflictsListProposals, async (_event, arg: { laneId: string }): Promise<ConflictProposal[]> => {
    const ctx = ensureConflictContext();
    return await ctx.conflictService.listProposals(arg);
  });

  handle(IPC.conflictsPrepareProposal, async (_event, arg: PrepareConflictProposalArgs): Promise<ConflictProposalPreview> => {
    const ctx = ensureConflictContext();
    return await ctx.conflictService.prepareProposal(arg);
  });

  handle(IPC.conflictsRequestProposal, async (_event, arg: RequestConflictProposalArgs): Promise<ConflictProposal> => {
    const ctx = ensureConflictContext();
    return await ctx.conflictService.requestProposal(arg);
  });

  handle(IPC.conflictsApplyProposal, async (_event, arg: ApplyConflictProposalArgs): Promise<ConflictProposal> => {
    const ctx = ensureConflictJobContext();
    const updated = await ctx.conflictService.applyProposal(arg);
    ctx.jobEngine.runConflictPredictionNow({ laneId: arg.laneId });
    return updated;
  });

  handle(IPC.conflictsUndoProposal, async (_event, arg: UndoConflictProposalArgs): Promise<ConflictProposal> => {
    const ctx = ensureConflictJobContext();
    const updated = await ctx.conflictService.undoProposal(arg);
    ctx.jobEngine.runConflictPredictionNow({ laneId: arg.laneId });
    return updated;
  });

  const broadcastGithubStatus = (status: GitHubStatus): void => {
    for (const win of BrowserWindow.getAllWindows()) {
      if (win.isDestroyed()) continue;
      try {
        win.webContents.send(IPC.githubStatusChanged, status);
      } catch {
        // ignore broadcast failures
      }
    }
  };

  handle(IPC.githubGetStatus, async (_event, arg?: { forceRefresh?: boolean }): Promise<GitHubStatus> => {
    const ctx = getCtx();
    return await ctx.githubService.getStatus({ forceRefresh: Boolean(arg?.forceRefresh) });
  });

  // Answers for this window's project context, which can be another project
  // than the renderer's while the window switches. The answer names its
  // project (`projectRoot`) so the renderer can drop a mismatch.
  handle(IPC.githubGetRemoteStatus, async (): Promise<GitHubRemoteStatus> => {
    const ctx = getCtx();
    return await ctx.githubService.getRemoteStatus();
  });

  handle(IPC.githubSetToken, async (_event, arg: { token: string }): Promise<GitHubSetTokenResult> => {
    const ctx = getCtx();
    const { accountCopy } = ctx.githubService.setToken(arg.token);
    const status = await ctx.githubService.getStatus();
    const credentialVerification = await ctx.githubService.verifyStoredPat(status);
    const verifiedStatus = { ...status, credentialVerification };
    broadcastGithubStatus(verifiedStatus);
    // Told again once the account's copy is written: a reader of that copy
    // (the ADE Cloud git preflight) can race the first broadcast.
    void accountCopy
      .then(() => broadcastGithubStatus(verifiedStatus))
      .catch((error: unknown) => {
        ctx.logger.warn("github.status_rebroadcast_failed", { error: error instanceof Error ? error.message : String(error) });
      });
    return verifiedStatus;
  });

  handle(IPC.githubClearToken, async (): Promise<GitHubStatus> => {
    const ctx = getCtx();
    ctx.githubService.clearToken();
    const status = await ctx.githubService.getStatus();
    broadcastGithubStatus(status);
    return status;
  });

  handle(IPC.githubSetGhAccountSharing, async (_event, arg: { enabled?: boolean }): Promise<GitHubStatus> => {
    const ctx = getCtx();
    const enabled = arg?.enabled === true;
    await ctx.githubService.setGhAccountSharing({ enabled });
    // Reached only after the vault accepted the change; a refusal throws above.
    captureGhAccountSharingAnalytics({ analytics: productAnalyticsService, surface: "desktop", enabled });
    const status = await ctx.githubService.getStatus();
    broadcastGithubStatus(status);
    return status;
  });

  handle(IPC.githubSetAccountCredentialOnComputer, async (_event, arg: { kind?: unknown; enabled?: unknown }): Promise<GitHubStatus> => {
    const ctx = getCtx();
    const kind = arg?.kind === "gh" || arg?.kind === "pat" ? arg.kind : null;
    if (!kind) throw new Error("Expected 'kind' to be 'gh' or 'pat'.");
    const enabled = arg?.enabled === true;
    await ctx.githubService.setAccountCredentialOnComputer({ kind, enabled });
    const status = await ctx.githubService.getStatus();
    broadcastGithubStatus(status);
    return status;
  });

  handle(IPC.githubGetAppUserAuthStatus, async (): Promise<GitHubAppUserAuthStatus> => {
    const ctx = getCtx();
    return ctx.githubService.getAppUserAuthStatus();
  });

  handle(IPC.githubStartAppUserDeviceAuth, async (): Promise<GitHubAppDeviceAuthStartResult> => {
    const ctx = getCtx();
    return await ctx.githubService.startAppUserDeviceAuth();
  });

  handle(
    IPC.githubPollAppUserDeviceAuth,
    async (_event, arg: { sessionId?: string }): Promise<GitHubAppDeviceAuthPollResult> => {
      const ctx = getCtx();
      const sessionId = arg?.sessionId?.trim() ?? "";
      if (!sessionId) {
        return {
          status: "error",
          intervalSec: null,
          message: "GitHub device authorization session id is required.",
          authStatus: ctx.githubService.getAppUserAuthStatus(),
        };
      }
      return await ctx.githubService.pollAppUserDeviceAuth({ sessionId });
    },
  );

  handle(IPC.githubClearAppUserAuth, async (): Promise<GitHubAppUserAuthStatus> => {
    const ctx = getCtx();
    return ctx.githubService.clearAppUserAuth();
  });

  // Zero-network read, so pollers can consult the reserve on a timer.
  handle(IPC.githubGetRequestBudget, async (): Promise<GitHubRequestBudget> => {
    const ctx = getCtx();
    return await ctx.githubService.getRequestBudget();
  });

  // Feeds the "Star ADE on GitHub" pill; answers `unknown` rather than throwing.
  handle(IPC.githubIsRepoStarred, async (): Promise<GitHubRepoStarState> => {
    const ctx = getCtx();
    return await ctx.githubService.isRepoStarred();
  });

  const resolveGithubRepoRef = async (
    githubService: ReturnType<typeof createGithubService>,
    arg?: { owner?: string; name?: string } | null
  ): Promise<{ owner: string; name: string }> => {
    const owner = arg?.owner?.trim();
    const name = arg?.name?.trim();
    if (owner && name) return { owner, name };
    const detected = await githubService.detectRepo();
    if (!detected) {
      throw new Error("Unable to detect GitHub repo from git remote 'origin'. Provide owner/name explicitly.");
    }
    return detected;
  };

  handle(IPC.githubListRepoLabels, async (_event, arg: { owner?: string; name?: string }) => {
    const ctx = getCtx();
    const { owner, name } = await resolveGithubRepoRef(ctx.githubService, arg);
    return await ctx.githubService.listRepoLabels(owner, name);
  });

  handle(IPC.githubGetAppInstallationStatus, async (_event, arg: { owner?: string; name?: string; forceRefresh?: boolean; userRequested?: boolean } = {}) => {
    const ctx = getCtx();
    return await ctx.githubService.getAppInstallationStatus(arg);
  });

  handle(IPC.githubListRepoAutolinks, async (_event, arg: { owner?: string; name?: string }): Promise<GitHubAutolink[]> => {
    const ctx = getCtx();
    const { owner, name } = await resolveGithubRepoRef(ctx.githubService, arg);
    return await ctx.githubService.listRepoAutolinks(owner, name);
  });

  handle(
    IPC.githubCreateRepoAutolink,
    async (_event, arg: {
      owner?: string;
      name?: string;
      keyPrefix?: string;
      urlTemplate?: string;
      isAlphanumeric?: boolean;
    }): Promise<GitHubAutolink> => {
      const ctx = getCtx();
      const { owner, name } = await resolveGithubRepoRef(ctx.githubService, arg);
      const keyPrefix = arg?.keyPrefix?.trim() ?? "";
      const urlTemplate = arg?.urlTemplate?.trim() ?? "";
      if (!keyPrefix) throw new Error("Autolink key prefix is required.");
      if (!urlTemplate || !urlTemplate.includes("<num>")) {
        throw new Error("Autolink URL template must include <num>.");
      }
      return await ctx.githubService.createRepoAutolink(owner, name, {
        keyPrefix,
        urlTemplate,
        isAlphanumeric: arg?.isAlphanumeric === true,
      });
    },
  );

  handle(IPC.githubListRepoCollaborators, async (_event, arg: { owner?: string; name?: string }) => {
    const ctx = getCtx();
    const { owner, name } = await resolveGithubRepoRef(ctx.githubService, arg);
    return await ctx.githubService.listRepoCollaborators(owner, name);
  });

  handle(IPC.githubListRepoIssues, async (_event, arg: { owner?: string; name?: string; state?: "open" | "closed" | "all"; since?: string }) => {
    const ctx = getCtx();
    const { owner, name } = await resolveGithubRepoRef(ctx.githubService, arg);
    return await ctx.githubService.listRepoIssues(owner, name, {
      state: arg?.state ?? "all",
      since: arg?.since,
    });
  });

  handle(IPC.githubGetIssue, async (_event, arg: { owner?: string; name?: string; number: number }) => {
    const ctx = getCtx();
    const { owner, name } = await resolveGithubRepoRef(ctx.githubService, arg);
    return await ctx.githubService.getIssue(owner, name, arg.number);
  });

  handle(IPC.githubGetRepoIssueSummary, async (_event, arg: { owner?: string; name?: string }) => {
    const ctx = getCtx();
    const { owner, name } = await resolveGithubRepoRef(ctx.githubService, arg);
    return await ctx.githubService.getRepoIssueSummary(owner, name);
  });

  handle(IPC.githubListRepoIssueList, async (_event, arg: { owner?: string; name?: string; state?: "open" | "closed" | "all" }) => {
    const ctx = getCtx();
    const { owner, name } = await resolveGithubRepoRef(ctx.githubService, arg);
    return await ctx.githubService.listRepoIssueList(owner, name, parseGitHubIssueListState(arg?.state));
  });

  handle(IPC.githubCreateIssue, async (_event, arg: { owner?: string; name?: string; input: unknown }) => {
    const ctx = getCtx();
    const { owner, name } = await resolveGithubRepoRef(ctx.githubService, arg);
    return await ctx.githubService.createIssue(owner, name, parseGitHubIssueCreateInput(arg?.input));
  });

  handle(IPC.githubListIssueTemplates, async (_event, arg: { owner?: string; name?: string }) => {
    const ctx = getCtx();
    const { owner, name } = await resolveGithubRepoRef(ctx.githubService, arg);
    return await ctx.githubService.listIssueTemplates(owner, name);
  });

  handle(IPC.githubListIssueTypes, async (_event, arg: { owner?: string; name?: string }) => {
    const ctx = getCtx();
    const { owner } = await resolveGithubRepoRef(ctx.githubService, arg);
    return await ctx.githubService.listIssueTypes(owner);
  });

  handle(IPC.githubGetIssueWriteAccess, async (_event, arg: { owner?: string; name?: string; force?: boolean }) => {
    const ctx = getCtx();
    const { owner, name } = await resolveGithubRepoRef(ctx.githubService, arg);
    return await ctx.githubService.getIssueWriteAccess(owner, name, { force: arg?.force === true });
  });

  handle(IPC.githubUpdateIssue, async (_event, arg: { owner?: string; name?: string; number: number; patch: unknown }) => {
    const ctx = getCtx();
    const { owner, name } = await resolveGithubRepoRef(ctx.githubService, arg);
    return await ctx.githubService.updateIssue(owner, name, arg.number, parseGitHubIssueUpdate(arg?.patch));
  });

  handle(IPC.githubCommentOnIssue, async (_event, arg: { owner?: string; name?: string; number: number; body: string }) => {
    const ctx = getCtx();
    const { owner, name } = await resolveGithubRepoRef(ctx.githubService, arg);
    if (typeof arg?.body !== "string" || !arg.body.trim()) throw new Error("A comment needs some text.");
    return await ctx.githubService.commentOnIssue(owner, name, arg.number, arg.body);
  });

  handle(IPC.githubListRepoMilestones, async (_event, arg: { owner?: string; name?: string }) => {
    const ctx = getCtx();
    const { owner, name } = await resolveGithubRepoRef(ctx.githubService, arg);
    return await ctx.githubService.listRepoMilestones(owner, name);
  });

  handle(IPC.githubListIssueComments, async (_event, arg: { owner?: string; name?: string; number: number }) => {
    const ctx = getCtx();
    const { owner, name } = await resolveGithubRepoRef(ctx.githubService, arg);
    return await ctx.githubService.listIssueComments(owner, name, arg.number);
  });

  handle(
    IPC.githubListMyRepos,
    async (_event, arg: ListMyGitHubReposInput = {}): Promise<ListMyGitHubReposResult> => {
      const search = typeof arg?.search === "string" ? arg.search.trim() : undefined;
      const ctx = getCtx();
      try {
        return await ctx.projectScaffoldService.listMyGitHubRepos(
          search ? { search } : {},
        );
      } catch (error) {
        return surfaceCodedError(error);
      }
    },
  );

  handle(
	    IPC.githubPublishCurrentProject,
	    async (_event, arg: PublishProjectInput): Promise<PublishProjectResult> => {
	      const owner = typeof arg?.owner === "string" ? arg.owner.trim() : undefined;
	      const name = typeof arg?.name === "string" ? arg.name.trim() : "";
	      const description = typeof arg?.description === "string" ? arg.description.trim() : undefined;
	      const isPrivate = arg?.isPrivate !== false;
	      if (!name) throw new Error("Repository name is required.");
      const ctx = getCtx();
      const projectRoot = ctx.project?.rootPath ?? "";
      if (!projectRoot) {
        throw new Error("No active project to publish.");
      }
	      try {
	        return await ctx.githubService.publishCurrentProject({
	          ...(owner ? { owner } : {}),
	          name,
	          ...(description ? { description } : {}),
	          isPrivate,
	        });
      } catch (error) {
        return surfaceCodedError(error);
      }
    },
  );

  // Electron main stops exchanging the account refresh credential here, and
  // asks the brain for a token instead. Exactly one process per machine may
  // POST a single-use rotating credential; every `invalid_grant` sign-out in
  // the brain log is two processes that both thought they could. Installed
  // rather than passed to the service, because the shared service caches one
  // instance per secrets directory and can be built before this point.
  setSharedAccountRefreshBroker(
    createBrainRefreshBroker(localRuntimeConnectionPool, LOCAL_RUNTIME_SYNC_TIMEOUT_MS),
  );

  const openAccountContexts = (): AppContext[] => {
    return getOpenAccountContexts(getResourceUsageContexts?.() ?? [getCtx()]);
  };

  // Machine-owned ADE account (Clerk identity, #815). The bridge owns the auth
  // service in main and only ever exposes the token-free surface to the
  // renderer — getToken is deliberately never wired here.
  const accountBridge = createAccountBridge({
    getProjectRoot: () => getCtx().project.rootPath ?? null,
    reconcileAccountOwnership: (currentOwnerUserId, reconcileOptions) => {
      const signedOut = !currentOwnerUserId && reconcileOptions?.signedOut === true;
      try {
        const result = runtimeBridge.reconcileAccountOwnership(currentOwnerUserId, reconcileOptions);
        if (!signedOut) forgetRemoteRecentProjectsOn(result.removedTargetIds);
        return result;
      } finally {
        // Even when forgetting a machine failed: the sign-out still happened.
        if (signedOut) {
          recordMachinesForgotten();
          forgetRemoteRecentProjectsOn("all");
        }
      }
    },
    purgeMachineActivity: (machineKey) =>
      attentionAccountCoordinator.purgeMachineActivity(machineKey),
    onMachinesDropped: (machines) => {
      const removedTargetIds: string[] = [];
      for (const machine of machines) {
        removedTargetIds.push(
          ...runtimeBridge.removeTargetsForMachine({
            machineKey: machine.machineKey ?? null,
            deviceId: machine.deviceId ?? null,
            hostname: null,
            rememberGone: false,
          }),
        );
      }
      if (removedTargetIds.length > 0) forgetRemoteRecentProjectsOn(removedTargetIds);
    },
    purgeAccountCredentials: () => {
      try {
        purgeAccountApiKeys();
      } catch (error) {
        getCtx().logger.warn("account.local_api_keys_purge_failed", {
          error: error instanceof Error ? error.message : String(error ?? ""),
        });
      }
      for (const context of openAccountContexts()) {
        try {
          context.linearCredentialService?.purgeAccountCredentials();
        } catch (error) {
          getCtx().logger.warn("account.local_linear_credentials_purge_failed", {
            error: error instanceof Error ? error.message : String(error ?? ""),
          });
        }
        try {
          context.githubService?.purgeAccountPat?.();
        } catch (error) {
          getCtx().logger.warn("account.local_github_pat_purge_failed", {
            error: error instanceof Error ? error.message : String(error ?? ""),
          });
        }
      }
      try {
        purgeClosedAccountCredentials?.();
      } catch (error) {
        getCtx().logger.warn("account.closed_project_credentials_purge_failed", {
          error: error instanceof Error ? error.message : String(error ?? ""),
        });
      }
    },
    // Routed to the brain rather than performed here: the push revocation's
    // live gate is in that process, and this client initializes as `cto`
    // (RuntimeRpcClient.initialize), which is what `account.call` requires.
    callBrainAccountAction: createBrainAccountActionCaller(
      localRuntimeConnectionPool,
      LOCAL_RUNTIME_SYNC_TIMEOUT_MS,
    ),
    // Same shape and the same per-outcome hour as the two Connections controls
    // below, so removal joins that funnel rather than starting a parallel one.
    // The machine key, its display name and the account id all stay here.
    recordMachineRemoved: (outcome) => {
      productAnalyticsService?.capture({
        event: "ade_feature_used",
        surface: "desktop",
        properties: { feature: "connections", action: "machine_removed", outcome },
        projectId: null,
        dedupeKey: `machine_removed:${outcome}`,
        minimumIntervalMs: 60 * 60 * 1_000,
      });
    },
    // Forget, Show again and Sign out and remove: the same funnel and hour.
    recordMachineAccountAction: (action, outcome) => {
      productAnalyticsService?.capture({
        event: "ade_feature_used",
        surface: "desktop",
        properties: { feature: "connections", action, outcome },
        projectId: null,
        dedupeKey: `${action}:${outcome}`,
        minimumIntervalMs: 60 * 60 * 1_000,
      });
    },
    getLocalMachineKey: () => runtimeBridge.getLocalMachineIdentity().machineKey,
    logger: {
      info: (message, meta) => getCtx().logger.info(message, meta),
      warn: (message, meta) => getCtx().logger.warn(message, meta),
    },
  });
  // A sign-out the brain handled while this app was closed: the remote recents
  // belong to machines that are no longer saved. Only while still signed out;
  // a newer sign-in keeps the recents it made.
  try {
    const forgottenAt = readMachinesForgottenAt();
    if (
      forgottenAt !== null
      && forgottenAt > (readGlobalState(globalStatePath).remoteRecentsForgottenAt ?? 0)
      && accountBridge.status().sessionState === "signed_out"
    ) {
      forgetRemoteRecentProjectsOn("all");
    }
  } catch (error) {
    getCtx().logger.warn("account.remote_recents_launch_check_failed", {
      error: error instanceof Error ? error.message : String(error),
    });
  }
  // DAEX Cloud calls from this app name this computer (`X-ADE-Machine-Key`), so
  // a computer removed from the account is told so. The brain signs it out.
  setCloudApiMachineIdentity({ machineKey: () => readLocalAccountMachineKey() });
  accountRollupFetcher = createAccountRollupFetcher({
    listMachines: () => accountBridge.listMachines(),
    resolveTargetIdForMachineKey: runtimeBridge.resolveTargetIdForMachineKey,
    isTargetConnected: runtimeBridge.isTargetConnected,
    callMachineMethod: runtimeBridge.callMachineMethod,
    localMachineKey: () => runtimeBridge.getLocalMachineIdentity().machineKey,
    logger: {
      debug: (message, meta) => getCtx().logger.debug(message, meta),
      warn: (message, meta) => getCtx().logger.warn(message, meta),
    },
  });
  // Each computer's routes are read and changed on that computer: this one
  // through its own brain, any other over the live paired connection to it.
  const accountConnectionRoutes = createAccountConnectionRoutesBridge({
    callBrainAccountAction: createBrainAccountActionCaller(
      localRuntimeConnectionPool,
      LOCAL_RUNTIME_SYNC_TIMEOUT_MS,
    ),
    localMachineKey: () => runtimeBridge.getLocalMachineIdentity().machineKey,
    resolveTargetIdForMachineKey: runtimeBridge.resolveTargetIdForMachineKey,
    isTargetConnected: runtimeBridge.isTargetConnected,
    callMachineMethod: runtimeBridge.callMachineMethod,
  });
  const accountMachineInventoryFetcher = createAccountMachineInventoryFetcher({
    listMachines: () => accountBridge.listMachines(),
    resolveTargetIdForMachineKey: runtimeBridge.resolveTargetIdForMachineKey,
    isTargetConnected: runtimeBridge.isTargetConnected,
    callMachineMethod: runtimeBridge.callMachineMethod,
    callLocalMachineMethod: async (machineKey) => {
      // This computer's inventory is machine data; any booted project scope
      // can answer for it. A window with no project open (Settings › Account
      // on the welcome screen) may have none, and a desktop without a local
      // runtime has no brain to ask: the accounts come from the machine's own
      // store and the presets from its settings cache, and only the model
      // counts and CLI sign-ins, which need the brain, stay unknown.
      const pool = localRuntimeConnectionPool;
      const rootPath = pool
        ? getCtx().project?.rootPath?.trim() || bootedUsageScopeRoot(getResourceUsageContexts?.() ?? []) || null
        : null;
      return await readLocalMachineInventoryDetail({
        machineKey,
        providerInstanceStore: getMachineProviderInstanceStore(),
        readPresetValue: async () => {
          if (!pool || !rootPath) return readHarnessPresetsFromMachine(resolveMachineAdeLayout().adeDir) ?? undefined;
          const response = await pool.callActionForRoot(rootPath, {
            domain: "account_settings",
            action: "get",
            argsList: ["all", "harnessPresets"],
          });
          return response.result;
        },
        readAiStatus: async () => {
          if (!pool || !rootPath) return undefined;
          const response = await pool.callActionForRoot(rootPath, {
            domain: "ai",
            action: "getStatus",
            args: {},
          });
          return response.result;
        },
      });
    },
    localMachineKey: () => runtimeBridge.getLocalMachineIdentity().machineKey,
    logger: {
      debug: (message, meta) => getCtx().logger.debug(message, meta),
      warn: (message, meta) => getCtx().logger.warn(message, meta),
    },
  });
  onAccountRollupFetcherReady?.(accountRollupFetcher);

  accountBridge.onPairMachineProgress((progress) => {
    for (const win of BrowserWindow.getAllWindows()) {
      if (win.isDestroyed()) continue;
      try {
        win.webContents.send(IPC.accountPairMachineProgress, progress);
      } catch {
        // Ignore a window that closes while progress is being broadcast.
      }
    }
  });

  /**
   * The account settings store, borrowed from any booted project scope.
   *
   * The store is keyed by the machine's ADE directory, not by a repository, so
   * every booted scope answers with the same rows — the same reason machine
   * usage reads borrow a scope. With no pool or no booted scope the service
   * answers "unavailable" and the renderer keeps its local copy.
   */
  const harnessPresetsAdeDir = resolveMachineAdeLayout().adeDir;
  let knownHarnessPresets = readHarnessPresetsFromMachine(harnessPresetsAdeDir);
  const reportHarnessPresetChanges = (): void => {
    const next = readHarnessPresetsFromMachine(harnessPresetsAdeDir);
    if (knownHarnessPresets !== null && next !== null) {
      const before = new Map(knownHarnessPresets.map((preset) => [preset.id, preset]));
      const after = new Map(next.map((preset) => [preset.id, preset]));
      for (const preset of next) {
        if (!before.has(preset.id)) {
          capturePresetAnalytics({
            analytics: productAnalyticsService,
            surface: "desktop",
            action: "preset_created",
            provider: preset.harness,
          });
        }
      }
      for (const preset of knownHarnessPresets) {
        if (!after.has(preset.id)) {
          capturePresetAnalytics({
            analytics: productAnalyticsService,
            surface: "desktop",
            action: "preset_deleted",
            provider: preset.harness,
          });
        }
      }
    }
    if (next !== null) knownHarnessPresets = next;
  };
  const accountSettingsSyncService = createAccountSettingsSyncService({
    getPool: () => localRuntimeConnectionPool,
    getRootPath: () => bootedUsageScopeRoot(getResourceUsageContexts?.() ?? []),
    logger: { debug: (message, meta) => getCtx().logger.debug(message, meta) },
    onHarnessPresetsChanged: () => {
      reportHarnessPresetChanges();
      pruneOrphanedPresetConfigHomesFromMachine();
    },
  });

  handle(
    IPC.accountSettingsList,
    async (
      _event,
      args?: { scope?: string | null },
    ): Promise<AccountSettingsResult<AccountSettingRow[]>> =>
      await accountSettingsSyncService.list(args?.scope ?? null),
  );

  handle(
    IPC.accountSettingsGet,
    async (
      _event,
      args: { scope: string; key: string },
    ): Promise<AccountSettingsResult<unknown>> =>
      await accountSettingsSyncService.get(args.scope, args.key),
  );

  handle(
    IPC.accountSettingsSet,
    async (
      _event,
      args: { scope: string; key: string; value: unknown } & AccountSettingsWriteOptions,
    ): Promise<AccountSettingsResult<null>> => {
      const result = await accountSettingsSyncService.set(
        args.scope,
        args.key,
        args.value,
        { expectedAccountUserId: args.expectedAccountUserId },
      );
      // The chat service reads the same cache file on its next action; this is
      // the immediate pass so a live chat does not send one more Fast turn.
      if (result.ok && args.scope === FAST_MODE_SETTING_SCOPE && args.key === FAST_MODE_SETTING_KEY) {
        getCtx().agentChatService?.applyFastModePolicy();
      }
      return result;
    },
  );

  // Deletes a key on every machine of the account (a tombstone the store
  // keeps), so a reader sees it as never set.
  handle(
    IPC.accountSettingsRemove,
    async (
      _event,
      args: { scope: string; key: string } & AccountSettingsWriteOptions,
    ): Promise<AccountSettingsResult<null>> =>
      await accountSettingsSyncService.remove(args.scope, args.key, { expectedAccountUserId: args.expectedAccountUserId }),
  );

  handle(
    IPC.accountSettingsSync,
    // The value says whether the pull reached the account (`ready`); callers that only need "done" read `ok`.
    async (): Promise<AccountSettingsResult<AccountSettingsPullState>> => await accountSettingsSyncService.syncStatus(),
  );

  // DAEX Scouts' registry: account settings rows (scope `all`), read and
  // written through this computer's brain with no pin and no computer woken
  // (`shared/botRegistry.ts`). A list never throws: no brain is an ordinary
  // `unavailable` answer, like every account setting.
  const readBotRegistry = async (): Promise<AccountSettingsResult<BotRegistryParse>> => {
    try {
      const rows = await accountSettingsSyncService.list(BOT_SETTING_SCOPE);
      if (!rows.ok) return rows;
      return { ok: true, value: parseBotRows(botRegistryRowsOf(rows.value)) };
    } catch (error) {
      getCtx().logger.warn("bots.registry_read_failed", { error: getErrorMessage(error) });
      return { ok: false, unavailable: true, message: ACCOUNT_SETTINGS_UNAVAILABLE_MESSAGE };
    }
  };
  // This computer's brain's scout events (`botEventStream.ts`): one
  // machine-level subscription, set up again on each new brain connection.
  let botEventStream: BotEventStream | null = null;
  const sendBotEvent = (event: BotEvent | null, live: boolean): void => {
    for (const win of BrowserWindow.getAllWindows()) {
      try {
        if (!win.isDestroyed()) win.webContents.send(IPC.botsEvent, event, { live });
      } catch {
        // A window closing mid-send: it reads the registry again when it opens.
      }
    }
  };
  const broadcastBotEvent = (event: BotEvent): void => sendBotEvent(event, botEventStream?.isLive() === true);
  if (localRuntimeConnectionPool) {
    try {
      const stream = startBotEventStream(localRuntimeConnectionPool, {
        broadcast: sendBotEvent,
        logger: getMachineMainLogger(),
      });
      botEventStream = stream;
      app.once("will-quit", () => stream.dispose());
    } catch (error) {
      // Never let the stream stop the rest of IPC: windows keep the settings notice.
      getMachineMainLogger().warn("bots.events_stream_start_failed", { error: getErrorMessage(error) });
    }
  }
  handle(IPC.botsEventStreamLive, async (): Promise<boolean> => botEventStream?.isLive() === true);
  handle(IPC.botsList, async (): Promise<AccountSettingsResult<BotRegistryParse>> => await readBotRegistry());
  handle(
    IPC.botsRegistryWrite,
    async (_event, raw: unknown): Promise<AccountSettingsResult<true>> => {
      const write = readBotRegistryChange(raw);
      let registry: BotRegistryParse | null = null;
      if (botRegistryChangeNeedsRegistry(write)) {
        const current = await readBotRegistry();
        if (!current.ok) return current;
        registry = current.value;
      }
      // In order: a delete's tombstone lands before its record, so a failure
      // between the two still leaves the scout deleted.
      for (const row of planBotRegistryChange(write, registry)) {
        const result = await accountSettingsSyncService.set(row.scope, row.key, row.value);
        if (!result.ok) return result;
      }
      // A new scout: the account holds the cap in its own write (another
      // device may have made one meanwhile). Send it now; a refused one is
      // gone from this computer's registry after the sync, and says why.
      const isNewScout = write.part === "bot" && registry !== null
        && !registry.bots.some((bot) => bot.id === write.botId) && !write.value.deletedAt;
      if (isNewScout) {
        const synced = await accountSettingsSyncService.syncStatus().catch(() => null);
        if (synced?.ok && synced.value === "ready") {
          const after = await readBotRegistry();
          if (after.ok && !after.value.bots.some((bot) => bot.id === write.botId) && !after.value.deleted.some((entry) => entry.id === write.botId)) {
            broadcastBotEvent({ kind: "registry" });
            return { ok: false, rejected: true, message: BOTS_LIMIT_SENTENCE };
          }
        }
      }
      // This computer's windows hear it at once; other machines through
      // their own account settings change notice.
      broadcastBotEvent({ kind: "registry" });
      return { ok: true, value: true };
    },
  );

  const vaultBridgeOptions = {
    getPool: () => localRuntimeConnectionPool,
    getRootPath: () => bootedUsageScopeRoot(getResourceUsageContexts?.() ?? []) ?? getCtx().project?.rootPath ?? null,
    logger: { debug: (message: string, meta?: Record<string, unknown>) => getCtx().logger.debug(message, meta) },
  };
  const accountVaultBridge = createAccountVaultBridge(vaultBridgeOptions);

  const cloudSavedChats = registerCloudSavedChatsIpc({ logger: getCtx().logger });
  // ADE with no computer: a tab bound to ADE Cloud, its account reads, and the chat message queue.
  registerAdeCloudReadIpc({ logger: getCtx().logger, bindRemoteProject });

  /**
   * One account-wide action on this computer's own brain, through a machine
   * route (no project bound). The time limit is the action's in the table.
   */
  const callLocalMachineDomain = async (
    route: "providerLogins.call" | "passwords.call",
    domain: "provider_logins" | "passwords",
    action: string,
    args: unknown,
  ): Promise<unknown> => {
    const pool = localRuntimeConnectionPool;
    if (!pool) {
      throw new AdeExpectedError(`${BRAND.NAME}'s background service isn't running on this computer yet. Try again in a moment.`, "environment");
    }
    try {
      const response = await pool.callSync<{ result?: unknown }>(route, {
        action,
        ...(args && typeof args === "object" ? { args } : {}),
      }, {
        timeoutMs: localRuntimeActionTimeoutMs(domain, action),
      });
      return response?.result;
    } catch (error) {
      if (!(error instanceof Error)) throw error;
      throw carryExpected(error, new Error(stripElectronErrorWrapper(error.message)));
    }
  };
  // "Sign out" of a Codex account with no project open runs here: the brain knows
  // whether other computers have a copy, and removes only this computer's.
  installSharedSignOut(localRuntimeConnectionPool ? async (instanceId) => {
    const status = await callLocalMachineDomain("providerLogins.call", "provider_logins", "status", { provider: "codex" }) as AccountSignInsStatus;
    const key = instanceId === "codex"
      ? status.providers.find((row) => row.provider === "codex")?.local.key
      : status.codexAccounts?.find((account) => account.instanceId === instanceId)?.key;
    const { reason, message } = status.thisComputer;
    if (reason === "ade_cloud_unknown" || reason === "vault_unavailable") throw new AdeExpectedError(message ?? "Try again in a moment.", "environment");
    // With the copies off, the provider's own logout ends this login.
    if (reason || !key) return false;
    const { change } = await callLocalMachineDomain("providerLogins.call", "provider_logins", "setOnComputer", {
      provider: "codex", key, on: false, evenIfInUse: true,
    }) as AccountSignInsStatus;
    if (change?.result === "failed") throw new Error(change.message);
    return true;
  } : null);
  const readActionRequest = (arg: unknown): { action: string; args: unknown } => {
    const request = arg && typeof arg === "object" ? arg as { action?: unknown; args?: unknown } : {};
    return { action: typeof request.action === "string" ? request.action : "", args: request.args };
  };

  // The account's provider sign-ins with no project bound. The writes there
  // are refused to anything but this desktop (user-only). The OS keyring and
  // GitHub CLI reads have the long limit in the table: they wait for the person.
  handle(IPC.providerLoginsCall, async (_event, arg: unknown): Promise<unknown> => {
    const { action, args } = readActionRequest(arg);
    if (!isProviderLoginAction(action)) {
      throw new Error(`provider_logins has no ${action || "?"} action.`);
    }
    return await callLocalMachineDomain("providerLogins.call", "provider_logins", action, args);
  });

  // Settings › Passwords & Secrets: always this computer's brain, through its
  // machine route (`passwords.call`). Summaries and the person's own writes
  // only — the value reads (`resolveForFill`, `loginsForPage`) are refused
  // here, so a renderer can never ask for one.
  const PASSWORDS_CALL_ACTIONS: ReadonlySet<string> = new Set([
    "status",
    "setEnabled",
    "setCloudEnabled",
    "reset",
    "list",
    "saveLogin",
    "saveSecret",
    "remove",
    "importCsv",
    "importSecrets",
    "exportSecrets",
    "sync",
    "activity",
    "code",
  ]);
  handle(IPC.passwordsCall, async (_event, arg: unknown): Promise<unknown> => {
    const { action, args } = readActionRequest(arg);
    if (!PASSWORDS_CALL_ACTIONS.has(action)) {
      throw new Error(`passwords has no ${action || "?"} action.`);
    }
    // Starting over deletes every saved item on every computer: the person
    // proves it is them first (Touch ID / Windows Hello, else a confirm).
    if (action === "reset" && !(await checkPerson("reset Passwords & Secrets and delete every saved login and secret in your account", "Reset"))) {
      throw new AdeExpectedError(PASSWORDS_PERSON_CHECK_DECLINED, "user");
    }
    // An export writes every value unencrypted to Downloads: the person proves it is them.
    if (action === "exportSecrets" && !(await checkPerson("export secrets to a plain .env file", "Export"))) {
      throw new AdeExpectedError(PASSWORDS_PERSON_CHECK_DECLINED, "user");
    }
    return await callLocalMachineDomain("passwords.call", "passwords", action, args);
  });

  // Settings › Passwords & Secrets › Reveal / Copy. The person proves it is them first;
  // a copy goes to the clipboard here in main (the value never reaches the
  // renderer) and is cleared after 90 s if it is still there. This computer's
  // own brain answers: the page always shows this computer's vault.
  let clearCopiedTimer: ReturnType<typeof setTimeout> | null = null;
  handle(IPC.passwordsReveal, async (_event, arg: unknown): Promise<{ value?: string; copied?: true }> => {
    const request = arg && typeof arg === "object" ? arg as Record<string, unknown> : {};
    const itemId = typeof request.itemId === "string" ? request.itemId : "";
    const field = request.field === "username" || request.field === "value" || request.field === "notes" ? request.field : "password";
    const copy = request.copy === true;
    const label = typeof request.label === "string" ? request.label.slice(0, 80) : "this item";
    if (!itemId) throw new Error("passwords.reveal needs an itemId.");
    // A username is not a secret: no prompt for it.
    if (field !== "username" && !(await checkPerson(`${copy ? "copy" : "show"} the saved ${field === "value" ? "secret" : field} for ${label}`, copy ? "Copy" : "Show"))) {
      throw new AdeExpectedError(PASSWORDS_PERSON_CHECK_DECLINED, "user");
    }
    const revealed = await callLocalMachineDomain("passwords.call", "passwords", "revealValue", { itemId, field });
    const value = typeof revealed === "string" ? revealed : null;
    if (value === null) throw new AdeExpectedError("That saved item isn't available on this computer.", "user");
    if (!copy) return { value };
    clipboard.writeText(value);
    if (clearCopiedTimer) clearTimeout(clearCopiedTimer);
    clearCopiedTimer = setTimeout(() => {
      clearCopiedTimer = null;
      void Promise.resolve(clipboard.readText()).then((current) => {
        if (current === value) clipboard.writeText("");
      });
    }, 90_000);
    clearCopiedTimer.unref?.();
    return { copied: true };
  });

  // Contract C2: any machine of the account by its key (machineConnector.ts).
  // ADE Cloud's handlers (just below) supply the wake before a pairing.
  let cloudWakeForPair: ((machineKey: string) => Promise<MachineWakeResult>) | null = null;
  const machineConnector = registerMachineConnectIpc({
    localMachineKey: () => runtimeBridge.getLocalMachineIdentity()?.machineKey ?? null,
    signedIn: () => accountBridge.status().signedIn,
    savedTarget: (machineKey) => {
      const id = runtimeBridge.resolveTargetIdForMachineKey(machineKey);
      return id ? { id, name: runtimeBridge.resolveTargetNameForMachineKey(machineKey) ?? "" } : null;
    },
    isConnected: (targetId) => runtimeBridge.isTargetConnected(targetId),
    // The person's Disconnect, or "Reconnect automatically" off: a repository
    // tab opening does not connect that machine on its own. A target that never
    // connected still has the saved default (off); that is not the person's
    // choice, so its background connects keep trying.
    declined: (targetId) => {
      const connection = runtimeBridge.snapshot().connections.find((entry) => entry.target.id === targetId);
      if (connection?.reconnectBlocked === "disconnected") return true;
      return connection?.target.autoConnect === false && connection.target.lastConnectedAt != null;
    },
    listAccountMachines: () => accountBridge.listMachines(),
    pairMachine: (machineKey) => accountBridge.pairMachine(machineKey),
    connect: (targetId, options) => runtimeBridge.remoteForMain.connect(targetId, options),
    wake: (machineKey) => cloudWakeForPair?.(machineKey) ?? Promise.resolve({ state: "not_cloud" as const }),
    logger: getMachineMainLogger(),
  });

  // the provider: the account-wide key and new machines made on it (no pin; see the module).
  const { machineCreatorDeps: cloudMachineCreatorDeps, machines: cloudMachines, copyDeps: cloudCopyDeps, client: cloudClient, wakeForPair: cloudWakeForPairFn, gitPreflight: cloudGitPreflightFn, updateChannel: cloudUpdateChannel, laneBackups: cloudLaneBackups, queueChatMessage: cloudQueueChatMessage } = registerCloudIpc({
    machineConnector: () => machineConnector,
    // Its items in this computer's brain, also with no project here: then the
    // brain opens only those (`accountVault.call`).
    vaultBridge: createAccountVaultBridge({ ...vaultBridgeOptions, machineFallback: true }),
    // ADE Cloud's sign-in setting: the end warning names only keys that are on for ADE Cloud.
    readCloudSignInSetting: async () => {
      const result = await accountSettingsSyncService.get(ACCOUNT_SCOPE_ALL, PROVIDER_LOGINS_CLOUD_SETTING);
      // The warning logs an unreadable setting and counts it as on.
      if (!result.ok) throw new Error(result.message);
      return result.value;
    },
    // This computer's brain, with no project: the actions are the account's
    // (`cloud.call`, ADE_ACTION_MACHINE_SCOPED), so a window with no project
    // here, or only one on another machine, reaches them too.
    brainAction: async (action, actionArgs) => {
      const pool = localRuntimeConnectionPool;
      if (!pool) {
        throw new AdeExpectedError(`${BRAND.NAME}'s background service isn't running on this computer yet. Try again in a moment.`, "environment");
      }
      try {
        const response = await pool.callSync<{ result?: unknown }>("cloud.call", {
          action,
          ...(actionArgs ? { args: actionArgs } : {}),
        }, { timeoutMs: localRuntimeActionTimeoutMs("cloud", action) });
        return response?.result;
      } catch (error) {
        // The card shows the brain's own sentence ("Sign in to ADE on this
        // computer first…"), not the RPC client's "Remote ADE service method …
        // failed" around it, and an expected failure stays expected.
        if (!(error instanceof Error)) throw error;
        throw carryExpected(error, new Error(stripElectronErrorWrapper(error.message)));
      }
    },
    listAccountMachines: () => accountBridge.listMachines(),
    renameMachine: (machineKey, name) => accountBridge.renameMachine(machineKey, name),
    removeAccountMachine: (machineKey) => accountBridge.removeMachine(machineKey),
    forgetMachineConnections: (machine) => {
      runtimeBridge.removeTargetsForMachine({ machineKey: machine.machineKey, hostname: machine.instanceId });
    },
    noteMachineWakeRequested: (machineKey) => runtimeBridge.noteCloudWakeRequested(machineKey),
    // Where the create's outcome is known. Coarse outcome only; a six-hour
    // dedupe per outcome bounds it to 16 accepted events a day.
    recordMachineCreate: (outcome) => {
      productAnalyticsService?.capture({
        event: "ade_feature_used",
        surface: "desktop",
        properties: { feature: "connections", action: "cloud_machine_create", outcome },
        projectId: null,
        dedupeKey: `cloud_machine_create:${outcome}`,
        minimumIntervalMs: 6 * 60 * 60 * 1_000,
      });
    },
    // Which box actions people take from ADE. One prefixed outcome per action
    // and a six-hour dedupe each: at most 32 accepted events a day.
    recordMachineAction: (action) => {
      const outcome = `box_${action}`;
      productAnalyticsService?.capture({
        event: "ade_feature_used",
        surface: "desktop",
        properties: { feature: "connections", action: "cloud_machine_action", outcome },
        projectId: null,
        dedupeKey: `cloud_machine_action:${outcome}`,
        minimumIntervalMs: 6 * 60 * 60 * 1_000,
      });
    },
    // The plan and extra-hours switch: which of them people use. A six-hour
    // dedupe per outcome: at most 16 accepted events a day.
    recordPlan: (outcome) => {
      productAnalyticsService?.capture({
        event: "ade_feature_used",
        surface: "desktop",
        properties: { feature: "connections", action: "cloud_plan", outcome },
        projectId: null,
        dedupeKey: `cloud_plan:${outcome}`,
        minimumIntervalMs: 6 * 60 * 60 * 1_000,
      });
    },
    logger: { info: (event, meta) => getCtx().logger.info(event, meta), warn: (event, meta) => getCtx().logger.warn(event, meta) },
  });
  cloudWakeForPair = cloudWakeForPairFn;
  // DAEX Scouts: a send to a scout whose cloud computer rests goes to the
  // account's queue; a cloud home this computer never saved is paired (and
  // woken) by its account key. Both go to that machine only.
  runtimeBridge.setBotCallDeps({
    queueCloudSend: (send) => cloudQueueChatMessage(send),
    pairMachineKey: async (machineKey) => {
      const reached = await machineConnector.connect(machineKey);
      return reached.ok && reached.address.kind === "remote" ? reached.address.targetId : null;
    },
  });

  // "ADE Cloud" picked for a new lane: this app makes the computer, then
  // hands the launch to that computer's brain. Machine-wide, so its log is
  // the machine's own (desktop-main.jsonl), not a project's.
  // Delete lane, keep a lane on a fresh computer, and tier changes: account
  // level, in this process so a tier change goes on with the window closed.
  const cloudLaneLife = registerCloudLaneLifeIpc({
    machines: cloudMachines,
    copyDeps: cloudCopyDeps,
    client: cloudClient,
    forgetMachineConnections: (machine) => {
      runtimeBridge.removeTargetsForMachine({ machineKey: machine.machineKey, hostname: machine.instanceId });
    },
    machineConnector,
    remote: runtimeBridge.remoteForMain,
    laneBackups: cloudLaneBackups,
    // A chat on this computer asked for the size: its project's runtime is
    // told how the change ended. Only a project this computer knows.
    callLocalAction: async (rootPath, request) => {
      const pool = localRuntimeConnectionPool;
      if (!pool) throw new Error(`This ${BRAND.NAME} has no local runtime to tell the chat.`);
      const given = path.resolve(rootPath);
      // The root as this computer knows it, compared as the platform compares paths (Windows and macOS fold case).
      const known = listLocalRecentProjectSummaries().find((project) => pathsEqual(path.resolve(project.rootPath), given))?.rootPath
        ?? (localProjectRegistryForAuthorization ??= new ProjectRegistry()).findAtRootPath(given)?.rootPath
        ?? null;
      if (!known) throw new Error(`${BRAND.NAME} doesn't know that project on this computer.`);
      return (await pool.callActionForRoot(path.resolve(known), request)).result;
    },
    analytics: productAnalyticsService ?? null,
    logger: getMachineMainLogger(),
  });

  registerCloudLaneLaunchIpc({
    machineCreatorDeps: cloudMachineCreatorDeps,
    removeAccountMachine: (machineKey) => accountBridge.removeMachine(machineKey),
    forgetMachineConnections: (machine) => {
      runtimeBridge.removeTargetsForMachine({ machineKey: machine.machineKey, hostname: machine.instanceId });
    },
    pairMachine: (machineKey) => accountBridge.pairMachine(machineKey),
    remote: runtimeBridge.remoteForMain,
    analytics: productAnalyticsService ?? null,
    // C4: the account's GitHub sign-in, checked before a computer is made.
    gitPreflight: cloudGitPreflightFn,
    updateChannel: cloudUpdateChannel,
    logger: getMachineMainLogger(),
  });

  // The ADE Cloud iPhone's picture: an offscreen window in this process paints
  // NoMac's control page and streams the cropped canvas to the asking renderer.
  registerCloudPhoneViewIpc({ logger: getMachineMainLogger() });

  const mcpRegistryService = createMcpRegistryService({
    vault: createAccountVaultBridge({ ...vaultBridgeOptions, machineFallback: true }),
    adeHome: harnessPresetsAdeDir,
    openUrl: async (url) => await openExternalUrl(url),
    logger: { warn: (event, meta) => getCtx().logger.warn(event, meta) },
  });
  const stopMcpRenewal = mcpRegistryService.startRenewal();
  app.once("will-quit", () => {
    stopMcpRenewal();
    mcpRegistryService.dispose();
  });
  handle(
    IPC.mcpRegistryContext,
    (_event, args?: { projectRoot?: string | null }): McpRegistryContext =>
      mcpRegistryService.context(args?.projectRoot ?? null),
  );
  handle(
    IPC.mcpRegistryCheck,
    async (_event, args?: { servers?: unknown }): Promise<McpRegistryResult<McpRegistryCheck>> =>
      await mcpRegistryService.check(args?.servers),
  );
  handle(
    IPC.mcpRegistrySetSecret,
    async (_event, args: McpRegistrySecretRef & { value: string }): Promise<McpRegistryResult<null>> =>
      await mcpRegistryService.setSecret(args, args?.value),
  );
  handle(
    IPC.mcpRegistryRemoveSecret,
    async (_event, args: McpRegistrySecretRef): Promise<McpRegistryResult<null>> =>
      await mcpRegistryService.removeSecret(args),
  );
  handle(
    IPC.mcpRegistryPruneSecrets,
    async (_event, args: { server: string; keep?: McpRegistryServer | null }): Promise<McpRegistryResult<null>> =>
      await mcpRegistryService.pruneSecrets(String(args?.server ?? ""), args?.keep ?? null),
  );
  handle(
    IPC.mcpRegistryScan,
    (_event, args?: { projectRoot?: string | null }): McpRegistryScan =>
      mcpRegistryService.scan(args?.projectRoot ?? null),
  );
  handle(
    IPC.mcpRegistryImport,
    async (_event, args: { name: string; projectRoot?: string | null }): Promise<McpRegistryImportResult> =>
      await mcpRegistryService.importServer(String(args?.name ?? ""), args?.projectRoot ?? null),
  );
  // The sign-in opens a browser and listens for its redirect on this
  // computer, so it is never routed to a remote machine. The token lands in
  // the account vault, which every computer of the account reads.
  handle(
    IPC.mcpRegistrySignIn,
    async (_event, args: { server?: McpRegistryServer }): Promise<McpRegistrySignInResult> => {
      const result = await mcpRegistryService.signIn(args?.server);
      captureMcpServerSignInAnalytics({
        analytics: productAnalyticsService,
        surface: "desktop",
        outcome: result.ok ? "completed" : "cancelled" in result && result.cancelled ? "cancelled" : "failed",
      });
      return result;
    },
  );
  handle(
    IPC.mcpRegistryCancelSignIn,
    (_event, args: { server?: string }): boolean => mcpRegistryService.cancelSignIn(String(args?.server ?? "")),
  );
  handle(
    IPC.mcpRegistrySignOut,
    async (_event, args: { server?: string }): Promise<McpRegistryResult<null>> =>
      await mcpRegistryService.signOut(String(args?.server ?? "")),
  );

  // All 7 "This Mac" native apps (Messages delegated to MessagesIntegrationService + Contacts, Notes, Reminders, Calendar, Mail, Location).
  const macAppsService = createMacAppsService({
    userDataDir: harnessPresetsAdeDir,
    messagesBridge: {
      status: () => ensureBuiltInBrowser().messagesStatus(),
      setSettings: (patch) => ensureBuiltInBrowser().messagesSetSettings(patch),
    },
  });
  handle(IPC.macAppsListStatuses, async () => await macAppsService.listStatuses());
  handle(IPC.macAppsGetStatus, async (_event, args: { id?: MacAppId }) =>
    await macAppsService.getStatus(args?.id ?? "messages"),
  );
  handle(IPC.macAppsSetSettings, async (_event, args: { id?: MacAppId; patch?: Partial<MacAppSettings> }) =>
    await macAppsService.setSettings(args?.id ?? "messages", args?.patch ?? {}),
  );

  // Account-wide Composio Platform app connections (never holds COMPOSIO_API_KEY).
  const composioClient = createComposioAccountClient({
    getBaseUrl: () => accountBridge.directoryBaseUrl(),
    getAccessToken: async () => (accountBridge.status().signedIn ? await accountBridge.getAccessToken().catch(() => null) : null),
    getMachineKey: () => {
      try {
        return getOrCreateLocalAccountMachineIdentity().machineKey;
      } catch {
        return null;
      }
    },
  });
  handle(IPC.composioAppsCatalog, async (_event, args?: { query?: string }) =>
    await composioClient.listCatalog(args?.query),
  );
  handle(IPC.composioAppsList, async (_event, args?: { sync?: boolean }) => {
    const result = await composioClient.listConnections(args?.sync === true);
    writeComposioActiveCache(harnessPresetsAdeDir, result.connections);
    return result;
  });
  handle(IPC.composioAppsConnect, async (_event, args: {
    toolkitSlug: string;
    appName?: string;
    label?: string;
    where?: ComposioWhereScope;
    projects?: ComposioProjectsScope;
    permissions?: Partial<ComposioTierPolicy>;
    openBrowser?: boolean;
  }) => {
    const started = await composioClient.startConnect({
      toolkitSlug: args.toolkitSlug,
      appName: args.appName,
      label: args.label,
      ...(args.where ? { where: args.where } : {}),
      ...(args.projects ? { projects: args.projects } : {}),
      ...(args.permissions ? { permissions: args.permissions } : {}),
    });
    if (args.openBrowser !== false && started.redirectUrl) {
      await openExternalUrl(started.redirectUrl);
    }
    return started;
  });
  handle(IPC.composioAppsUpdate, async (_event, args: {
    connectionId: string;
    label?: string;
    where?: ComposioWhereScope;
    projects?: ComposioProjectsScope;
    permissions?: Partial<ComposioTierPolicy>;
    allowedActions?: string[];
  }) => {
    const connection = await composioClient.updateConnection(args.connectionId, {
      ...(args.label !== undefined ? { label: args.label } : {}),
      ...(args.where !== undefined ? { where: args.where } : {}),
      ...(args.projects !== undefined ? { projects: args.projects } : {}),
      ...(args.permissions !== undefined ? { permissions: args.permissions } : {}),
      ...(args.allowedActions !== undefined ? { allowedActions: args.allowedActions } : {}),
    });
    const refreshed = await composioClient.listConnections(false).catch((error: unknown) => {
      console.warn("[composio] post-update cache refresh failed:", error instanceof Error ? error.message : String(error));
      return null;
    });
    if (refreshed) writeComposioActiveCache(harnessPresetsAdeDir, refreshed.connections);
    return { connection };
  });
  handle(IPC.composioAppsDisconnect, async (_event, args: { connectionId: string }) => {
    await composioClient.disconnect(args.connectionId);
    const refreshed = await composioClient.listConnections(false).catch((error: unknown) => {
      console.warn("[composio] post-disconnect cache refresh failed:", error instanceof Error ? error.message : String(error));
      return null;
    });
    if (refreshed) writeComposioActiveCache(harnessPresetsAdeDir, refreshed.connections);
    return { ok: true, connectionId: args.connectionId };
  });
  handle(IPC.composioAppsGetChatPolicy, async (_event, args: { chatSessionId: string }) => ({
    policy: await composioClient.getChatPolicy(args.chatSessionId),
  }));
  handle(IPC.composioAppsSetChatPolicy, async (_event, args: {
    chatSessionId: string;
    disabledConnections?: string[];
    disabledToolkits?: string[];
    tierOverrides?: Record<string, Partial<ComposioTierPolicy>>;
  }) => ({
    policy: await composioClient.setChatPolicy(args.chatSessionId, args),
  }));
  handle(IPC.composioAppsListApprovals, async (_event, args?: { chatSessionId?: string; subjectId?: string; status?: ComposioApprovalStatus }) => ({
    approvals: await composioClient.listApprovals(args),
  }));
  handle(IPC.composioAppsResolveApproval, async (_event, args: { requestId: string; decision: ComposioApprovalDecision }) => ({
    approval: await composioClient.resolveApproval(args.requestId, args.decision),
  }));

  const accountMigrationRunner = createAccountMigrationRunner({
    accountBridge,
    getAccountMigrationGeneration: () => accountBridge.getMigrationGeneration(),
    accountVaultBridge,
    accountSettingsBridge: accountSettingsSyncService,
    getContexts: () => getResourceUsageContexts?.() ?? [getCtx()],
    getLogger: () => getCtx().logger,
  });
  const accountMigrationStartRetry = createAccountMigrationStartRetry({
    start: () => accountMigrationRunner.start(),
    isSignedIn: () => accountBridge.status().signedIn,
  });

  // A signed-in launch has no sign-in transition to trigger the work, so seed
  // the same best-effort path immediately after the account/settings services.
  accountMigrationStartRetry.tryStart();

  // The signed-in account's own profile picture as a data URL, so the Account
  // banner can read its colours: the image hosts don't send CORS headers.
  // Only that one URL, https only, an image, at most 2 MB.
  handle(IPC.accountGetAvatarDataUrl, async (): Promise<string | null> => {
    const imageUrl = accountBridge.status().imageUrl?.trim();
    if (!imageUrl || !/^https:\/\//i.test(imageUrl)) return null;
    try {
      const response = await fetch(imageUrl, { signal: AbortSignal.timeout(8_000), redirect: "follow" });
      const contentType = response.headers.get("content-type")?.split(";")[0]?.trim() ?? "";
      if (!response.ok || !/^image\/(png|jpe?g|webp|gif)$/i.test(contentType)) return null;
      // Read as a stream and stop at the limit, so an oversized response is
      // never buffered whole in the main process.
      const limit = 2 * 1024 * 1024;
      const reader = response.body?.getReader();
      if (!reader) return null;
      const chunks: Uint8Array[] = [];
      let total = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > limit) {
          await reader.cancel().catch(() => {});
          return null;
        }
        chunks.push(value);
      }
      return `data:${contentType};base64,${Buffer.concat(chunks).toString("base64")}`;
    } catch (error) {
      getCtx().logger.debug("account.avatar_fetch_failed", { error: getErrorMessage(error) });
      return null;
    }
  });

  handle(IPC.accountStatus, async (): Promise<AdeAccountStatus> => {
    const status = accountBridge.status();
    if (status.signedIn) productAnalyticsService?.identifyAccount(status.userId);
    accountMigrationStartRetry.tryStart(status.signedIn);
    return status;
  });

  handle(
    IPC.accountGetLocalMachineIdentity,
    async (): Promise<AdeAccountLocalMachineIdentity> => {
      return runtimeBridge.getLocalMachineIdentity();
    },
  );

  // The sign-in funnel (`ade_feature_used`, feature `account_sign_in`): one
  // `started` per attempt and one end, keyed by the login session id, so the
  // renderer's polls never count. Device sign-in runs in this machine's brain,
  // which leaves desktop callers to this one.
  const accountSignInAnalytics = createAccountSignInAnalytics({
    capture: (input) => productAnalyticsService?.capture(input),
    surface: "desktop",
    onCaptureError: (error) => getCtx().logger.warn("account.sign_in_analytics_failed", {
      errorKind: error instanceof Error ? error.name : "unknown",
    }),
    pending: {
      save: (source) => {
        const state = readGlobalStateForUpdate(globalStatePath);
        writeGlobalState(globalStatePath, {
          ...state,
          pendingAccountSignIn: { source, startedAt: new Date().toISOString() },
        });
      },
      clear: () => {
        const state = readGlobalStateForUpdate(globalStatePath);
        if (!state.pendingAccountSignIn) return;
        const { pendingAccountSignIn: _ended, ...rest } = state;
        writeGlobalState(globalStatePath, rest);
      },
    },
  });
  {
    // A sign-in the last launch left open: the app quit while it waited.
    const leftOpen = readGlobalState(globalStatePath).pendingAccountSignIn;
    if (leftOpen) {
      accountSignInAnalytics.abandonedLastLaunch(leftOpen.source === "device_code" ? "device_code" : "browser");
    }
  }

  handle(IPC.accountStartLogin, async (): Promise<AdeAccountLoginStart> => {
    try {
      const started = await accountBridge.startLogin();
      accountSignInAnalytics.started("browser", started.sessionId);
      return started;
    } catch (error) {
      accountSignInAnalytics.startFailed("browser", error);
      throw error;
    }
  });

  handle(
    IPC.accountPollLogin,
    async (_event, arg: { sessionId?: string }): Promise<AdeAccountLoginPoll> => {
      const result = await accountBridge.pollLogin(arg?.sessionId ?? "");
      accountSignInAnalytics.polled(arg?.sessionId, result.status, result.message);
      if (result.authStatus.signedIn) {
        productAnalyticsService?.identifyAccount(result.authStatus.userId);
        cloudAccountChanged();
      }
      accountMigrationStartRetry.tryStart(result.authStatus.signedIn);
      return result;
    },
  );

  handle(
    IPC.accountCancelLogin,
    async (_event, arg: { sessionId?: string }): Promise<AdeAccountStatus> => {
      accountBridge.cancelLogin(arg?.sessionId ?? "");
      accountSignInAnalytics.cancelled(arg?.sessionId);
      return accountBridge.status();
    },
  );

  // The device-authorization sign-in the account directory can observe. Kept
  // separate from the loopback flow above rather than replacing it: normal
  // sign-in has no directory-observability requirement and should not grow a
  // code-entry step to serve the removed-machine recovery path.
  handle(
    IPC.accountStartDeviceLogin,
    async (): Promise<AdeAccountDeviceLoginStart> => {
      try {
        const started = await accountBridge.startDeviceLogin();
        accountSignInAnalytics.started("device_code", started.sessionId);
        return started;
      } catch (error) {
        accountSignInAnalytics.startFailed("device_code", error);
        throw error;
      }
    },
  );

  handle(
    IPC.accountPollDeviceLogin,
    async (_event, arg: { sessionId?: string }): Promise<AdeAccountDeviceLoginPoll> => {
      const result = await accountBridge.pollDeviceLogin(arg?.sessionId ?? "");
      accountSignInAnalytics.polled(arg?.sessionId, result.status, result.message);
      if (result.authStatus.signedIn) {
        productAnalyticsService?.identifyAccount(result.authStatus.userId);
        cloudAccountChanged();
      }
      accountMigrationStartRetry.tryStart(result.authStatus.signedIn);
      return result;
    },
  );

  handle(
    IPC.accountCancelDeviceLogin,
    async (_event, arg: { sessionId?: string }): Promise<AdeAccountStatus> => {
      await accountBridge.cancelDeviceLogin(arg?.sessionId ?? "");
      accountSignInAnalytics.cancelled(arg?.sessionId);
      return accountBridge.status();
    },
  );

  handle(IPC.accountSignOut, async (): Promise<AdeAccountStatus> => {
    const status = accountBridge.signOut();
    clearComposioActiveCache(harnessPresetsAdeDir);
    productAnalyticsService?.resetAccountIdentity();
    cloudAccountChanged();
    return status;
  });

  // The person deletes their own account (Settings › Account). Account level:
  // no pin. The token stays in main; the account server removes the rest.
  handle(IPC.accountDelete, async (): Promise<AdeAccountStatus> => {
    const status = await accountBridge.deleteAccount();
    clearComposioActiveCache(harnessPresetsAdeDir);
    productAnalyticsService?.resetAccountIdentity();
    cloudAccountChanged();
    return status;
  });

  handle(IPC.accountListMachines, async (): Promise<AdeAccountMachinesResult> => {
    return accountBridge.listMachines();
  });

  // The account's project list (S13): account calls with this computer's own
  // token. No machine pin: the list belongs to the account, not to a machine.
  handle(IPC.projectAccountAdd, async (_event, arg: { origin?: unknown } = {}): Promise<AccountProjectChangeResult> =>
    accountBridge.addAccountProject(typeof arg?.origin === "string" ? arg.origin.trim().slice(0, 2048) : ""));
  handle(IPC.projectAccountRemove, async (_event, arg: { projectId?: unknown } = {}): Promise<AccountProjectChangeResult> =>
    accountBridge.removeAccountProject(typeof arg?.projectId === "string" ? arg.projectId.trim() : ""));

  // Lane sharing, the guest's side: account calls from this computer to the
  // account directory, with this computer's own token (it stays in main). No
  // machine pin: the shared lane's machine is reached only by the renderer's
  // guest connection, with the one-use ticket `connect` answers. The ticket
  // is returned to the renderer and never logged or stored.
  handle(IPC.laneShareGuestListReceived, async () => accountBridge.laneShareGuest().listReceived());
  handle(IPC.laneShareGuestListGiven, async () => accountBridge.laneShareGuest().listGiven());
  handle(IPC.laneShareGuestRevokeGiven, async (_event, arg: { grantId?: unknown } | undefined) =>
    accountBridge.laneShareGuest().revokeGiven({ grantId: String(arg?.grantId ?? "") }));
  handle(IPC.laneShareGuestOpen, async (_event, arg: { grantId?: unknown }) =>
    accountBridge.laneShareGuest().open({ grantId: String(arg?.grantId ?? "") }));
  handle(IPC.laneShareGuestAccept, async (_event, arg: { grantId?: unknown }) =>
    accountBridge.laneShareGuest().accept({ grantId: String(arg?.grantId ?? "") }));
  handle(IPC.laneShareGuestLeave, async (_event, arg: { grantId?: unknown }) =>
    accountBridge.laneShareGuest().leave({ grantId: String(arg?.grantId ?? "") }));
  handle(IPC.laneShareGuestConnect, async (_event, arg: { grantId?: unknown; dpopThumbprint?: unknown }) =>
    accountBridge.laneShareGuest().connect({
      grantId: String(arg?.grantId ?? ""),
      dpopThumbprint: String(arg?.dpopThumbprint ?? ""),
    }));

  handle(
    IPC.accountGetMachineInventory,
    async (_event, arg: { machineKey?: string }): Promise<MachineInventoryDetail> => {
      return await accountMachineInventoryFetcher(arg?.machineKey ?? "");
    },
  );

  handle(
    IPC.accountGetConnectionRoutes,
    async (_event, arg: { machineKey?: string | null; refresh?: boolean }): Promise<MachineConnectionRoutes> => {
      return await accountConnectionRoutes.getRoutes({
        machineKey: typeof arg?.machineKey === "string" ? arg.machineKey : null,
        refresh: arg?.refresh === true,
      });
    },
  );

  handle(
    IPC.accountSetRelayEnabled,
    async (_event, arg: { machineKey?: string | null; enabled?: unknown }): Promise<MachineConnectionRoutes> => {
      if (typeof arg?.enabled !== "boolean") throw new Error(`Choose on or off for ${BRAND.NAME} Relay.`);
      const routes = await accountConnectionRoutes.setRelayEnabled({
        machineKey: typeof arg?.machineKey === "string" ? arg.machineKey : null,
        enabled: arg.enabled,
      });
      productAnalyticsService?.capture({
        event: "ade_feature_used",
        surface: "desktop",
        properties: { feature: "connections", action: arg.enabled ? "relay_turned_on" : "relay_turned_off" },
      });
      return routes;
    },
  );

  handle(
    IPC.accountRenameMachine,
    async (
      _event,
      arg: { machineKey?: string; customName?: string | null },
    ): Promise<AdeAccountMachine> => {
      return await accountBridge.renameMachine(
        arg?.machineKey ?? "",
        arg?.customName ?? null,
      );
    },
  );

  handle(
    IPC.accountPairMachine,
    async (_event, arg: { machineKey?: string }): Promise<AdeAccountMachinePairResult> => {
      return await accountBridge.pairMachine(arg?.machineKey ?? "");
    },
  );

  handle(
    IPC.accountRemoveMachine,
    async (
      _event,
      arg: { machineKey?: string },
    ): Promise<AdeAccountMachineRemovalResult> => {
      return await accountBridge.removeMachine(arg?.machineKey ?? "");
    },
  );

  handle(
    IPC.accountWipeMachine,
    async (
      _event,
      arg: { machineKey?: string },
    ): Promise<AdeAccountMachineRemovalResult> => {
      return await accountBridge.wipeMachine(arg?.machineKey ?? "");
    },
  );

  // "Forget" and "Show again" are account-wide: one account call, no pin.
  handle(
    IPC.accountForgetMachine,
    async (_event, arg: { machineKey?: string }): Promise<AdeAccountMachineForgetResult> => {
      return await accountBridge.forgetMachine(arg?.machineKey ?? "");
    },
  );

  handle(
    IPC.accountUnforgetMachine,
    async (_event, arg: { machineKey?: string }): Promise<AdeAccountMachineUnforgetResult> => {
      return await accountBridge.unforgetMachine(arg?.machineKey ?? "");
    },
  );

  // "Sign out and remove" on THIS computer: its own account removal, then a
  // local sign-out. This computer only, by definition, so no pin.
  handle(
    IPC.accountRemoveThisComputer,
    async (): Promise<AdeAccountThisComputerRemovalResult> => {
      return await accountBridge.removeThisComputer();
    },
  );

  // What the "Can't read your sign-in" Repair control runs. Order matters: the
  // credential file is repaired FIRST, then the brain restarts, so the
  // replacement process reads an already-converged store. A restart alone —
  // which is all this surface used to do — could not fix any credential-store
  // condition, which is the only condition that surface appears for.
  handle(
    IPC.accountRepairSession,
    async (): Promise<AdeAccountSessionRepairResult> => {
      // Same product fact as the restart-only handler above, so it keeps the
      // existing `brain_repair` action and dedupe key rather than forking the
      // funnel — this control replaced that one, it did not join it. The
      // outcome is the only thing that got finer: whether the click recovered a
      // session or only confirmed one is unrecoverable is the question the old
      // completed/failed pair could not answer.
      const captureRepairOutcome = (outcome: "completed" | "sign_in_required" | "failed") => {
        productAnalyticsService?.capture({
          event: "ade_feature_used",
          surface: "desktop",
          properties: { feature: "connections", action: "brain_repair", outcome },
          projectId: null,
          dedupeKey: `brain_repair:${outcome}`,
          minimumIntervalMs: 60 * 60 * 1_000,
        });
      };
      let repair: Omit<AdeAccountSessionRepairResult, "brainRestarted">;
      try {
        repair = accountBridge.repairCredentialStore();
      } catch (error) {
        captureRepairOutcome("failed");
        throw error;
      }
      let brainRestarted: boolean | null = null;
      if (projectRecoveryService) {
        try {
          await projectRecoveryService.restartBrain();
          brainRestarted = true;
        } catch {
          // The store repair is the load-bearing half and it already happened.
          // Report the restart honestly instead of discarding the repair.
          brainRestarted = false;
        }
      }
      captureRepairOutcome(
        repair.outcome === "sign_in_required" ? "sign_in_required" : "completed",
      );
      return { ...repair, brainRestarted };
    },
  );

  // Takes no arguments on purpose: it always targets THIS machine, and a
  // machineKey parameter would invite a caller to "repair" a machine it does
  // not own — the brain could not honour that anyway.
  handle(IPC.accountStartSyncHost, async () => accountBridge.startSyncHost());

  handle(
    IPC.accountRepairMachinePairing,
    async (): Promise<AdeAccountMachinePairingRepairResult> => {
      // One coarse fact per "Reconnect this computer" click, captured here
      // because this is where the outcome is known -- the renderer only sees a
      // sentence, and the brain owns the two halves but not the user decision.
      // Nothing else travels: no machine key or name, no account id, no refusal
      // `reason`/`reasonCode`, no error text. Those stay in local logs and in
      // the banner copy. The per-outcome one-hour dedupe bounds a frustrated
      // click-loop to at most 24 accepted events per outcome per UTC day.
      const captureReconnectOutcome = (outcome: "completed" | "failed") => {
        productAnalyticsService?.capture({
          event: "ade_feature_used",
          surface: "desktop",
          properties: { feature: "connections", action: "machine_reconnect", outcome },
          projectId: null,
          dedupeKey: `machine_reconnect:${outcome}`,
          minimumIntervalMs: 60 * 60 * 1_000,
        });
      };
      let result: AdeAccountMachinePairingRepairResult;
      try {
        result = await accountBridge.repairMachinePairing();
      } catch (error) {
        captureReconnectOutcome("failed");
        throw error;
      }
      // `not_revoked` is the no-op success the UI also reports as success
      // ("already connected"): nothing was gated, so nothing failed.
      captureReconnectOutcome(
        result.repaired || result.state === "not_revoked" ? "completed" : "failed",
      );
      return result;
    },
  );

  const ensurePrMutationContext = (): AppContextWith<"prService" | "prPollingService"> => {
    const ctx = getCtx();
    requireAppContextServices(ctx, ["prService", "prPollingService"] as const);
    return ctx;
  };

  handle(IPC.prsCreateFromLane, async (_event, arg: CreatePrFromLaneArgs): Promise<PrSummary> => {
    const ctx = ensurePrMutationContext();
    const result = await ctx.prService.createFromLane(arg);
    ctx.prPollingService.poke();
    return result;
  });

  handle(IPC.prsLinkToLane, async (_event, arg: LinkPrToLaneArgs): Promise<PrSummary> => {
    const ctx = ensurePrMutationContext();
    const result = await ctx.prService.linkToLane(arg);
    ctx.prPollingService.poke();
    return result;
  });

  handle(IPC.prsPreflightCreateLaneFromPrBranch, async (_event, arg: CreateLaneFromPrBranchArgs): Promise<CreateLaneFromPrBranchPreflightResult> => {
    const ctx = ensurePrMutationContext();
    return await ctx.prService.preflightCreateLaneFromPrBranch(arg);
  });

  handle(IPC.prsCreateLaneFromPrBranch, async (_event, arg: CreateLaneFromPrBranchArgs): Promise<CreateLaneFromPrBranchResult> => {
    const ctx = ensurePrMutationContext();
    const result = await ctx.prService.createLaneFromPrBranch(arg);
    ctx.prPollingService.poke();
    return result;
  });

  const ensurePrPolling = (): AppContextWith<"prService" | "prPollingService"> | null => {
    const ctx = getCtx();
    if (!ctx.prPollingService || !ctx.prService) return null;
    requireAppContextServices(ctx, ["prService", "prPollingService"] as const);
    ctx.prPollingService.start();
    return ctx;
  };
  const ensurePrReadContext = (): AppContextWith<"prService" | "prPollingService"> => {
    const ctx = ensurePrPolling();
    if (!ctx) {
      // Expected, not a wiring bug: a project's PR service runs in its ADE
      // brain, so this window builds none (only the in-process test runtime
      // does). The preload falls back here only while the window is not bound
      // to that brain: before the project connects, or with no project open.
      throw new AdeExpectedError("PR service is not available for this project window.", "environment");
    }
    return ctx;
  };

  handle(IPC.prsGetForLane, async (_event, arg: { laneId: string }): Promise<PrSummary | null> => {
    const ctx = ensurePrPolling();
    if (!ctx) return null;
    return ctx.prService.getForLane(arg.laneId);
  });

  handle(IPC.prsSyncLanePr, async (_event, arg: { laneId: string }): Promise<PrSummary | null> => {
    const ctx = ensurePrPolling();
    if (!ctx) return null;
    return await ctx.prService.syncLanePr(arg.laneId);
  });

  handle(IPC.prsReconcileNow, async (): Promise<void> => {
    const ctx = ensurePrPolling();
    if (!ctx) return;
    await ctx.prService.reconcileOnFocus({ force: true });
  });

  handle(IPC.prsListAll, async (): Promise<PrSummary[]> => {
    const ctx = ensurePrReadContext();
    return ctx.prService.listAll();
  });

  handle(IPC.prsListOpenForRepo, async (): Promise<BranchPullRequest[]> => {
    const ctx = ensurePrReadContext();
    return await ctx.prService.listOpenPullRequests();
  });

  handle(IPC.prsRefresh, async (_event, arg: { prId?: string; prIds?: string[] } = {}): Promise<PrSummary[]> => {
    const ctx = ensurePrReadContext();
    return await ctx.prService.refresh(arg);
  });

  handle(IPC.prsGetStatus, async (_event, arg: { prId: string }): Promise<PrStatus | null> => {
    const ctx = ensurePrReadContext();
    try {
      return await ctx.prService.getStatus(arg.prId);
    } catch (err) {
      // Return null for stale/deleted PR IDs instead of crashing
      if (err instanceof Error && err.message.includes("PR not found")) return null;
      throw err;
    }
  });

  handle(IPC.prsGetChecks, async (_event, arg: { prId: string }): Promise<PrCheck[]> => {
    const ctx = ensurePrReadContext();
    try {
      return await ctx.prService.getChecks(arg.prId);
    } catch (err) {
      if (err instanceof Error && err.message.includes("PR not found")) return [];
      throw err;
    }
  });

  handle(IPC.prsGetComments, async (_event, arg: { prId: string }): Promise<PrComment[]> => {
    const ctx = ensurePrReadContext();
    try {
      return await ctx.prService.getComments(arg.prId);
    } catch (err) {
      if (err instanceof Error && err.message.includes("PR not found")) return [];
      throw err;
    }
  });

  handle(IPC.prsGetReviews, async (_event, arg: { prId: string }): Promise<PrReview[]> => {
    const ctx = ensurePrReadContext();
    try {
      return await ctx.prService.getReviews(arg.prId);
    } catch (err) {
      if (err instanceof Error && err.message.includes("PR not found")) return [];
      throw err;
    }
  });

  handle(IPC.prsGetReviewThreads, async (_event, arg: { prId: string }): Promise<PrReviewThread[]> => {
    const ctx = ensurePrReadContext();
    try {
      return await ctx.prService.getReviewThreads(arg.prId);
    } catch (err) {
      if (err instanceof Error && err.message.includes("PR not found")) return [];
      throw err;
    }
  });

  handle(IPC.prsUpdateDescription, async (_event, arg: UpdatePrDescriptionArgs): Promise<void> => {
    const ctx = ensurePrMutationContext();
    await ctx.prService.updateDescription(arg);
    ctx.prPollingService.poke();
  });

  handle(IPC.prsDelete, async (_event, arg: DeletePrArgs): Promise<DeletePrResult> => {
    const ctx = ensurePrMutationContext();
    const result = await ctx.prService.delete(arg);
    ctx.prPollingService.poke();
    return result;
  });

  handle(IPC.prsLand, async (_event, arg: LandPrArgs): Promise<LandResult> => {
    const ctx = ensurePrMutationContext();
    const result = await ctx.prService.land(arg);
    ctx.prPollingService.poke();
    return result;
  });

  handle(IPC.prsUpdateBranch, async (_event, arg: UpdateBranchArgs): Promise<UpdateBranchResult> => {
    const ctx = ensurePrMutationContext();
    const result = await ctx.prService.updateBranch(arg);
    ctx.prPollingService.poke();
    return result;
  });

  handle(IPC.prsRetargetBase, async (_event, arg: { prId: string; baseBranch: string }): Promise<void> => {
    const ctx = ensurePrMutationContext();
    await ctx.prService.retargetBase(arg.prId, arg.baseBranch);
    ctx.prPollingService.poke();
  });

  handle(IPC.prsOpenInGitHub, async (_event, arg: { prId: string }): Promise<void> => {
    const ctx = ensurePrReadContext();
    return await ctx.prService.openInGitHub(arg.prId);
  });

  handle(IPC.prsGetConflictAnalysis, async (_event, arg: { prId: string }) => {
    const ctx = ensurePrReadContext();
    return ctx.prService.getConflictAnalysis(arg.prId);
  });

  handle(IPC.prsListWithConflicts, async (_event, arg?: { includeConflictAnalysis?: boolean }) => {
    const ctx = ensurePrReadContext();
    return ctx.prService.listWithConflicts({
      includeConflictAnalysis: arg?.includeConflictAnalysis === true,
    });
  });

  handle(IPC.prsListSnapshots, async (_event, arg?: { prId?: string; prIds?: unknown }) => {
    const ctx = ensurePrReadContext();
    const prIds = Array.isArray(arg?.prIds)
      ? arg.prIds.filter((id): id is string => typeof id === "string" && id.trim().length > 0)
      : undefined;
    return ctx.prService.listSnapshots({
      prId: typeof arg?.prId === "string" ? arg.prId : undefined,
      ...(prIds ? { prIds } : {}),
    });
  });

  handle(IPC.prsGetGitHubSnapshot, async (_event, arg?: { force?: boolean; includeExternalClosed?: boolean; historyPageLimit?: number; automaticRefresh?: boolean }): Promise<GitHubPrSnapshot> => {
    const ctx = ensurePrReadContext();
    return await ctx.prService.getGithubSnapshot({
      force: arg?.force === true,
      automaticRefresh: arg?.automaticRefresh === true,
      includeExternalClosed: arg?.includeExternalClosed === true,
      historyPageLimit: typeof arg?.historyPageLimit === "number" ? arg.historyPageLimit : undefined,
    });
  });

  handle(IPC.prsListGitHubStacks, async (_event, arg: ListGitHubPrStacksArgs = {}): Promise<GitHubPrStack[]> =>
    await ensurePrReadContext().prService.listGithubStacks(arg));

  handle(IPC.prsSyncGitHubStacks, async (_event, arg: ListGitHubPrStacksArgs = {}): Promise<GitHubPrStack[]> => {
    const ctx = ensurePrMutationContext();
    const result = await ctx.prService.syncGithubStacks(arg);
    ctx.prPollingService.poke();
    return result;
  });

  handle(IPC.prsCreateGitHubStack, async (_event, arg: CreateGitHubPrStackArgs): Promise<GitHubPrStack> => {
    const ctx = ensurePrMutationContext();
    const result = await ctx.prService.createGithubStack(arg);
    ctx.prPollingService.poke();
    return result;
  });

  handle(
    IPC.prsAddGitHubStackPullRequests,
    async (_event, arg: AddGitHubPrStackPullRequestsArgs): Promise<GitHubPrStack> => {
      const ctx = ensurePrMutationContext();
      const result = await ctx.prService.addGithubStackPullRequests(arg);
      ctx.prPollingService.poke();
      return result;
    },
  );

  handle(
    IPC.prsUnstackGitHubStack,
    async (_event, arg: UnstackGitHubPrStackArgs): Promise<GitHubPrStack | null> => {
      const ctx = ensurePrMutationContext();
      const result = await ctx.prService.unstackGithubStack(arg);
      ctx.prPollingService.poke();
      return result;
    },
  );

  handle(
    IPC.prsLinkChatSession,
    async (_event, raw: unknown): Promise<{ ok: boolean }> => {
      const ctx = ensurePrMutationContext();
      const arg: LinkPrChatSessionArgs = {
        prId: requirePrChatLinkString(raw, "prId"),
        sessionId: requirePrChatLinkString(raw, "sessionId"),
        ...(prChatLinkBoolean(raw, "allowCrossLane") === true ? { allowCrossLane: true } : {}),
      };
      const result = ctx.prService.linkChatSession(arg);
      ctx.prPollingService.poke();
      return result;
    },
  );

  handle(
    IPC.prsUnlinkChatSession,
    async (_event, raw: unknown): Promise<{ ok: boolean }> => {
      const ctx = ensurePrMutationContext();
      const arg: UnlinkPrChatSessionArgs = {
        prId: requirePrChatLinkString(raw, "prId"),
        sessionId: requirePrChatLinkString(raw, "sessionId"),
        ...(prChatLinkBoolean(raw, "dismiss") === false ? { dismiss: false } : {}),
      };
      const result = ctx.prService.unlinkChatSession(arg);
      ctx.prPollingService.poke();
      return result;
    },
  );

  handle(
    IPC.prsLinkChatStack,
    async (_event, raw: unknown): Promise<{ ok: boolean; linked: number }> => {
      const ctx = ensurePrMutationContext();
      const stackNumber = prChatLinkRecord(raw).stackNumber;
      if (typeof stackNumber !== "number" || !Number.isInteger(stackNumber) || stackNumber <= 0) {
        throw new Error("prs.linkChatStack requires a positive integer stackNumber.");
      }
      const prId = prChatLinkOptionalString(raw, "prId");
      const arg: LinkPrChatStackArgs = {
        sessionId: requirePrChatLinkString(raw, "sessionId"),
        stackNumber,
        ...(prId ? { prId } : {}),
      };
      const result = ctx.prService.linkChatStack(arg);
      ctx.prPollingService.poke();
      return result;
    },
  );

  handle(
    IPC.prsListChatSessionsForPr,
    async (_event, raw: unknown): Promise<PrChatSessionLink[]> =>
      ensurePrReadContext().prService.listChatSessionsForPr({ prId: requirePrChatLinkString(raw, "prId") }),
  );

  handle(
    IPC.prsSetChatWatch,
    async (_event, raw: unknown): Promise<PrChatWatchSummary | null> => {
      return ensurePrMutationContext().prService.setChatWatch({
        prId: requirePrChatLinkString(raw, "prId"),
        sessionId: requirePrChatLinkString(raw, "sessionId"),
        mode: parsePrWatchMode(prChatLinkOptionalString(raw, "mode")),
      });
    },
  );

  handle(
    IPC.prsGetChatWatches,
    async (_event, raw: unknown): Promise<PrChatWatchSummary[]> =>
      ensurePrReadContext().prService.getChatWatches({
        sessionId: prChatLinkOptionalString(raw, "sessionId") ?? undefined,
        prId: prChatLinkOptionalString(raw, "prId") ?? undefined,
      }),
  );

  handle(
    IPC.prsResolveMedia,
    async (_event, raw: unknown): Promise<ResolvePrMediaResult> => {
      const record = raw && typeof raw === "object" ? raw as Record<string, unknown> : {};
      return await ensurePrReadContext().prService.resolveMedia({
        url: typeof record.url === "string" ? record.url : "",
        repoOwner: typeof record.repoOwner === "string" ? record.repoOwner : "",
        repoName: typeof record.repoName === "string" ? record.repoName : "",
      });
    },
  );

  handle(
    IPC.prsGetStackLinkOffer,
    async (_event, raw: unknown): Promise<StackLinkOffer | null> =>
      ensurePrReadContext().prService.getStackLinkOffer({
        sessionId: requirePrChatLinkString(raw, "sessionId"),
        prId: prChatLinkOptionalString(raw, "prId") ?? null,
      }),
  );

  handle(IPC.prsGetHealth, async (_event, arg: { prId: string }): Promise<PrHealth> => {
    const ctx = ensurePrReadContext();
    return ctx.prService.getPrHealth(arg.prId);
  });

  handle(IPC.prsGetDetail, (_e, args: { prId: string }) => {
    const ctx = ensurePrReadContext();
    return ctx.prService.getDetail(args.prId);
  });
  handle(IPC.prsGetDetailBundle, (_e, args: { prId: string }): Promise<PrDetailBundle> => {
    const ctx = ensurePrReadContext();
    return ctx.prService.getDetailBundle(args.prId);
  });
  handle(IPC.prsGetFiles, (_e, args: { prId: string }) => {
    const ctx = ensurePrReadContext();
    return ctx.prService.getFiles(args.prId);
  });
  handle(IPC.prsGetCommits, (_e, args: { prId: string }): Promise<PrCommit[]> | PrCommit[] => {
    const ctx = ensurePrReadContext();
    return ctx.prService.getCommits(args.prId);
  });
  handle(IPC.prsGetActionRuns, (_e, args: { prId: string }) => {
    const ctx = ensurePrReadContext();
    return ctx.prService.getActionRuns(args.prId);
  });
  handle(IPC.prsGetActivity, (_e, args: { prId: string }) => {
    const ctx = ensurePrReadContext();
    return ctx.prService.getActivity(args.prId);
  });
  handle(IPC.prsGetWorkflowGraph, (_e, args: GetPrWorkflowGraphArgs) => {
    const ctx = ensurePrReadContext();
    return ctx.prService.getWorkflowGraph(args);
  });
  handle(IPC.prsGetCheckLog, (_e, args: GetPrCheckLogArgs) => {
    const ctx = ensurePrReadContext();
    return ctx.prService.getCheckLog(args);
  });
  handle(IPC.prsGetDetailByGithub, (_e, coords: PrGithubCoords) => {
    return ensurePrReadContext().prService.getDetailByGithub(coords);
  });
  handle(IPC.prsGetFilesByGithub, (_e, coords: PrGithubCoords) => {
    return ensurePrReadContext().prService.getFilesByGithub(coords);
  });
  handle(IPC.prsGetCommitsByGithub, (_e, coords: PrGithubCoords): Promise<PrCommit[]> | PrCommit[] => {
    return ensurePrReadContext().prService.getCommitsByGithub(coords);
  });
  handle(IPC.prsGetActionRunsByGithub, (_e, coords: PrGithubCoords) => {
    return ensurePrReadContext().prService.getActionRunsByGithub(coords);
  });
  handle(IPC.prsGetActivityByGithub, (_e, coords: PrGithubCoords) => {
    return ensurePrReadContext().prService.getActivityByGithub(coords);
  });
  handle(IPC.prsGetStatusByGithub, async (_e, coords: PrGithubCoords): Promise<PrStatus | null> => {
    try {
      return await ensurePrReadContext().prService.getStatusByGithub(coords);
    } catch (err) {
      if (err instanceof Error && err.message.includes("PR not found")) return null;
      throw err;
    }
  });
  handle(IPC.prsGetChecksByGithub, async (_e, coords: PrGithubCoords): Promise<PrCheck[]> => {
    try {
      return await ensurePrReadContext().prService.getChecksByGithub(coords);
    } catch (err) {
      if (err instanceof Error && err.message.includes("PR not found")) return [];
      throw err;
    }
  });
  handle(IPC.prsGetReviewsByGithub, async (_e, coords: PrGithubCoords): Promise<PrReview[]> => {
    try {
      return await ensurePrReadContext().prService.getReviewsByGithub(coords);
    } catch (err) {
      if (err instanceof Error && err.message.includes("PR not found")) return [];
      throw err;
    }
  });
  handle(IPC.prsGetCommentsByGithub, async (_e, coords: PrGithubCoords): Promise<PrComment[]> => {
    try {
      return await ensurePrReadContext().prService.getCommentsByGithub(coords);
    } catch (err) {
      if (err instanceof Error && err.message.includes("PR not found")) return [];
      throw err;
    }
  });
  handle(IPC.prsGetReviewThreadsByGithub, async (_e, coords: PrGithubCoords): Promise<PrReviewThread[]> => {
    try {
      return await ensurePrReadContext().prService.getReviewThreadsByGithub(coords);
    } catch (err) {
      if (err instanceof Error && err.message.includes("PR not found")) return [];
      throw err;
    }
  });
  handle(IPC.prsAddComment, (_e, args) => ensurePrReadContext().prService.addComment(args));
  handle(IPC.prsUpdateComment, (_e, args) => ensurePrReadContext().prService.updateComment(args));
  handle(IPC.prsReplyToReviewThread, (_e, args: ReplyToPrReviewThreadArgs) => ensurePrReadContext().prService.replyToReviewThread(args));
  handle(IPC.prsResolveReviewThread, (_e, args: ResolvePrReviewThreadArgs) => ensurePrReadContext().prService.resolveReviewThread(args));
  handle(IPC.prsUpdateTitle, (_e, args) => ensurePrReadContext().prService.updateTitle(args));
  handle(IPC.prsSearchMentionables, (_e, args) => ensurePrReadContext().prService.searchMentionables(args));
  handle(IPC.prsGetRepoReferences, (_e, args) => ensurePrReadContext().prService.getRepoReferences(args));
  handle(IPC.prsUpdateBody, (_e, args) => ensurePrReadContext().prService.updateBody(args));
  handle(IPC.prsSetLabels, (_e, args) => ensurePrReadContext().prService.setLabels(args));
  handle(IPC.prsSetAssignees, (_e, args) => ensurePrReadContext().prService.setAssignees(args));
  handle(IPC.prsListGitHubFilterOptions, (_e, args) => ensurePrReadContext().prService.listGithubFilterOptions(args));
  handle(IPC.prsSearchGitHubPrs, (_e, args) => ensurePrReadContext().prService.searchGithubPrs(args));
  handle(IPC.prsRequestReviewers, (_e, args) => ensurePrReadContext().prService.requestReviewers(args));
  handle(IPC.prsSubmitReview, (_e, args) => ensurePrReadContext().prService.submitReview(args));
  handle(IPC.prsClose, (_e, args) => ensurePrReadContext().prService.closePr(args));
  handle(IPC.prsReopen, (_e, args) => ensurePrReadContext().prService.reopenPr(args));
  handle(IPC.prsSetDraft, (_e, args) => ensurePrReadContext().prService.setDraft(args));
  handle(IPC.prsSetAutoMerge, (_e, args) => ensurePrReadContext().prService.setAutoMerge(args));
  handle(IPC.prsRerunChecks, (_e, args) => ensurePrReadContext().prService.rerunChecks(args));

  // PRs Tab redesign (Timeline + Rails)
  handle(IPC.prsGetDeployments, (_e, args: { prId: string }) => {
    const ctx = ensurePrReadContext();
    return ctx.prService.getDeployments(args.prId);
  });
  handle(IPC.prsPostReviewComment, (_e, args: PostPrReviewCommentArgs) => ensurePrReadContext().prService.postReviewComment(args));
  handle(
    IPC.prsSetReviewThreadResolved,
    (_e, args: SetPrReviewThreadResolvedArgs) => ensurePrReadContext().prService.setReviewThreadResolved(args),
  );
  handle(IPC.prsReactToComment, (_e, args: ReactToPrCommentArgs) => ensurePrReadContext().prService.reactToComment(args));
  handle(IPC.prsCleanupBranch, (_e, args: CleanupPrBranchArgs): Promise<CleanupPrBranchResult> =>
    ensurePrReadContext().prService.cleanupBranch(args));

  handle(IPC.rebaseScanNeeds, async () => ensureConflictContext().conflictService.scanRebaseNeeds());

  handle(IPC.rebaseGetNeed, async (_event, arg) => ensureConflictContext().conflictService.getRebaseNeed(arg.laneId));

  const ensureOperationContext = (): AppContextWith<"operationService"> => {
    const ctx = getCtx();
    requireAppContextServices(ctx, ["operationService"] as const);
    return ctx;
  };

  handle(IPC.historyListOperations, async (_event, arg: ListOperationsArgs = {}): Promise<OperationRecord[]> => {
    const ctx = ensureOperationContext();
    return ctx.operationService.list(arg);
  });

  type HistoryExportIpcArgs = ExportHistoryArgs & {
    rows?: OperationRecord[];
    project?: {
      rootPath?: string | null;
      displayName?: string | null;
    } | null;
  };

  handle(IPC.historyExportOperations, async (event, arg: HistoryExportIpcArgs): Promise<ExportHistoryResult> => {
    const ctx = ensureOperationContext();
    const format: "csv" | "json" = arg?.format === "csv" ? "csv" : "json";
    const laneId = typeof arg?.laneId === "string" && arg.laneId.trim().length > 0 ? arg.laneId.trim() : undefined;
    const kind = typeof arg?.kind === "string" && arg.kind.trim().length > 0 ? arg.kind.trim() : undefined;
    const status = arg?.status;

    const rows = Array.isArray(arg?.rows)
      ? arg.rows
      : ctx.operationService.list({
          laneId,
          kind,
          ...(status && status !== "all" ? { status } : {}),
          limit: typeof arg?.limit === "number" ? arg.limit : 1000
        });
    const filteredRows =
      status && status !== "all"
        ? rows.filter((row) => row.status === status)
        : rows;

    const exportedAt = nowIso();
    const exportProject = arg?.project;
    const projectDisplayName =
      typeof exportProject?.displayName === "string" && exportProject.displayName.trim()
        ? exportProject.displayName.trim()
        : ctx.project.displayName;
    const projectRoot =
      typeof exportProject?.rootPath === "string" && exportProject.rootPath.trim()
        ? exportProject.rootPath.trim()
        : ctx.project.rootPath;
    const { content, fileName } = buildHistoryExport({
      format,
      rows: filteredRows,
      exportedAt,
      project: { rootPath: projectRoot, displayName: projectDisplayName },
      filters: { laneId, kind, status },
    });
    const defaultDir = fs.existsSync(projectRoot) ? projectRoot : app.getPath("documents");
    const defaultPath = path.join(defaultDir, fileName);

    const win = BrowserWindow.fromWebContents(event.sender) ?? undefined;
    const result = win
      ? await dialog.showSaveDialog(win, {
          title: "Export history",
          defaultPath,
          buttonLabel: "Export",
          filters:
            format === "csv"
              ? [{ name: "CSV", extensions: ["csv"] }]
              : [{ name: "JSON", extensions: ["json"] }]
        })
      : await dialog.showSaveDialog({
          title: "Export history",
          defaultPath,
          buttonLabel: "Export",
          filters:
            format === "csv"
              ? [{ name: "CSV", extensions: ["csv"] }]
              : [{ name: "JSON", extensions: ["json"] }]
        });

    if (result.canceled || !result.filePath) {
      return { cancelled: true };
    }

    fs.writeFileSync(result.filePath, content, "utf8");
    return {
      cancelled: false,
      savedPath: result.filePath,
      bytesWritten: Buffer.byteLength(content, "utf8"),
      exportedAt,
      rowCount: filteredRows.length,
      format
    };
  });

  handle(IPC.testsListSuites, async (): Promise<TestSuiteDefinition[]> => {
    const ctx = getCtx();
    requireAppContextServices(ctx, ["testService"] as const);
    return ctx.testService.listSuites();
  });

  handle(IPC.testsRun, async (_event, arg: RunTestSuiteArgs): Promise<TestRunSummary> => {
    const ctx = getCtx();
    requireAppContextServices(ctx, ["testService"] as const);
    return ctx.testService.run(arg);
  });

  handle(IPC.testsStop, async (_event, arg: StopTestRunArgs): Promise<void> => {
    const ctx = getCtx();
    requireAppContextServices(ctx, ["testService"] as const);
    ctx.testService.stop(arg);
  });

  handle(IPC.testsListRuns, async (_event, arg: ListTestRunsArgs = {}): Promise<TestRunSummary[]> => {
    const ctx = getCtx();
    requireAppContextServices(ctx, ["testService"] as const);
    return ctx.testService.listRuns(arg);
  });

  handle(IPC.testsGetLogTail, async (_event, arg: GetTestLogTailArgs): Promise<string> => {
    const ctx = getCtx();
    requireAppContextServices(ctx, ["testService"] as const);
    return ctx.testService.getLogTail(arg);
  });

  handle(IPC.projectConfigGet, async (): Promise<ProjectConfigSnapshot> => {
    const ctx = getCtx();
    requireAppContextServices(ctx, ["projectConfigService"] as const);
    return ctx.projectConfigService.get();
  });

  handle(IPC.projectConfigValidate, async (_event, arg: { candidate: ProjectConfigCandidate }): Promise<ProjectConfigValidationResult> => {
    const ctx = getCtx();
    requireAppContextServices(ctx, ["projectConfigService"] as const);
    return ctx.projectConfigService.validate(arg.candidate);
  });

  handle(IPC.projectConfigSave, async (_event, arg: { candidate: ProjectConfigCandidate }): Promise<ProjectConfigSnapshot> => {
    const ctx = getCtx();
    requireAppContextServices(ctx, ["projectConfigService"] as const);
    const next = ctx.projectConfigService.save(arg.candidate);
    try {
      ctx.automationService?.syncFromConfig();
    } catch {
      // ignore schedule refresh failures
    }
    return next;
  });

  handle(IPC.projectConfigDiffAgainstDisk, async (): Promise<ProjectConfigDiff> => {
    const ctx = getCtx();
    requireAppContextServices(ctx, ["projectConfigService"] as const);
    return ctx.projectConfigService.diffAgainstDisk();
  });

  // ── CTO state IPC ─────────────────────────────────────────────────

  handle(IPC.ctoGetState, async (_event, _arg: CtoGetStateArgs = {}): Promise<CtoSnapshot> => {
    const ctx = getCtx();
    if (!ctx.ctoStateService) {
      throw new Error("CTO state service is not available.");
    }
    return ctx.ctoStateService.getSnapshot();
  });

  /**
   * Read-only: is the CTO thread blocked on the user? The CTO chat is hidden
   * from every session roster, so it never reaches the Work attention dot or
   * the dock badge. This is a pure read — it must not call ensureIdentitySession,
   * which would materialize a primary lane and a chat session as a side effect
   * of rendering a badge.
   */
  handle(IPC.ctoGetAttention, async (): Promise<CtoAttentionState> => {
    const service = getCtx().agentChatService;
    return service
      ? await service.getCtoAttention()
      : { status: "unknown", awaitingInput: false, since: null };
  });

  /** Read-only: the CTO's "Waiting on you" lines for its chats that need the person. */
  handle(IPC.ctoGetNeeds, async (): Promise<CtoNeedsSnapshot> => {
    const service = getCtx().agentChatService;
    return service ? await service.getCtoNeeds() : { needs: [] };
  });

  handle(IPC.ctoEnsureSession, async (_event, arg: CtoEnsureSessionArgs = {}): Promise<AgentChatSession> => {
    const ctx = getCtx();
    requireAppContextServices(ctx, ["agentChatService"] as const);
    assertProjectCtoScout(arg.botId, { origin: ctx.project?.rootPath ? readGitOriginUrl(ctx.project.rootPath) : null });
    const laneId = await resolvePrimaryLaneIdOnly(ctx);
    if (!laneId) {
      throw new Error("No primary lane is available to host the CTO chat session.");
    }
    return ctx.agentChatService.ensureIdentitySession({
      identityKey: "cto",
      laneId,
      modelId: arg.modelId ?? null,
      reasoningEffort: arg.reasoningEffort ?? null,
      permissionMode: "full-auto",
    });
  });

  handle(IPC.ctoRefreshContext, async (): Promise<CtoRefreshContextResult> => {
    const ctx = getCtx();
    requireAppContextServices(ctx, ["agentChatService"] as const);
    return ctx.agentChatService.refreshCtoContext();
  });

  handle(IPC.ctoUpdateIdentity, async (_event, arg: CtoUpdateIdentityArgs): Promise<CtoSnapshot> => {
    const ctx = getCtx();
    if (!ctx.ctoStateService) throw new Error("CTO state service is not available.");
    return ctx.ctoStateService.updateIdentity(arg.patch ?? {});
  });

  // -- Smart memory --

  handle(IPC.ctoGetMemory, async (_event, _arg: CtoGetMemoryArgs = {}): Promise<CtoMemorySnapshot> => {
    const ctx = getCtx();
    if (!ctx.ctoMemoryService) throw new Error("CTO memory service is not available.");
    return ctx.ctoMemoryService.getReconciledSnapshot();
  });

  handle(IPC.ctoUpdateNotes, async (_event, arg: CtoUpdateNotesArgs): Promise<CtoMemorySnapshot> => {
    const ctx = getCtx();
    if (!ctx.ctoMemoryService) throw new Error("CTO memory service is not available.");
    if (!arg || !isCtoNotesFile(arg.scope)) throw new Error("updateNotes requires a scope.");
    if (typeof arg.text !== "string") throw new Error("updateNotes requires a string `text` field.");
    ctx.ctoMemoryService.writeNotes(arg.scope, arg.text, {
      baseHash: typeof arg.baseHash === "string" ? arg.baseHash : null,
    });
    return ctx.ctoMemoryService.getSnapshot();
  });

  handle(IPC.ctoUpdateOpenWork, async (_event, arg: CtoUpdateOpenWorkArgs): Promise<CtoMemorySnapshot> => {
    const ctx = getCtx();
    if (!ctx.ctoMemoryService) throw new Error("CTO memory service is not available.");
    ctx.ctoMemoryService.updateOpenWork(arg);
    return ctx.ctoMemoryService.getSnapshot();
  });

  handle(IPC.ctoGetSkill, async (_event, arg: CtoGetSkillArgs): Promise<CtoSkillFile | null> => {
    const ctx = getCtx();
    if (!ctx.ctoMemoryService) throw new Error("CTO memory service is not available.");
    if (typeof arg?.name !== "string" || !arg.name.trim()) throw new Error("getSkill requires a name.");
    return ctx.ctoMemoryService.readSkill(arg.name);
  });

  handle(IPC.ctoWriteSkill, async (_event, arg: CtoWriteSkillArgs): Promise<CtoWriteSkillResult> => {
    const ctx = getCtx();
    if (!ctx.ctoMemoryService) throw new Error("CTO memory service is not available.");
    if (typeof arg?.name !== "string" || typeof arg.text !== "string") throw new Error("writeSkill requires a name and text.");
    const skill = ctx.ctoMemoryService.writeSkillText({
      name: arg.name,
      text: arg.text,
      baseHash: typeof arg.baseHash === "string" ? arg.baseHash : null,
    });
    return { ...ctx.ctoMemoryService.getSnapshot(), skill };
  });

  handle(IPC.ctoDeleteSkill, async (_event, arg: CtoDeleteSkillArgs): Promise<CtoMemorySnapshot> => {
    const ctx = getCtx();
    if (!ctx.ctoMemoryService) throw new Error("CTO memory service is not available.");
    if (typeof arg?.name !== "string") throw new Error("deleteSkill requires a name.");
    const result = ctx.ctoMemoryService.deleteSkillAsPerson(arg.name);
    if (!result.ok) throw new Error(result.error);
    return ctx.ctoMemoryService.getSnapshot();
  });

  handle(IPC.ctoUndoLearned, async (_event, arg: CtoUndoLearnedArgs): Promise<CtoUndoLearnedResult> => {
    const ctx = getCtx();
    if (!ctx.agentChatService) throw new Error("Chat is not available.");
    return ctx.agentChatService.undoCtoLearned({ learnId: String(arg?.learnId ?? ""), changeId: String(arg?.changeId ?? "") });
  });

  handle(IPC.ctoSearchMemoryArchive, async (_event, arg: CtoArchiveQuery = {}): Promise<CtoArchivePage> => {
    const ctx = getCtx();
    if (!ctx.ctoMemoryService) throw new Error("CTO memory service is not available.");
    return ctx.ctoMemoryService.searchArchive(normalizeCtoArchiveQuery(arg));
  });

  handle(IPC.ctoRecallArchivedNote, async (_event, arg: CtoRecallArchivedArgs): Promise<CtoMemorySnapshot> => {
    const ctx = getCtx();
    if (!ctx.ctoMemoryService) throw new Error("CTO memory service is not available.");
    ctx.ctoMemoryService.recallArchivedForUser(normalizeCtoRecallArgs(arg));
    return ctx.ctoMemoryService.getSnapshot();
  });

  // -- Linear connection & credentials --

  handle(IPC.ctoGetLinearConnectionStatus, async (): Promise<LinearConnectionStatus> => {
    const ctx = getCtx();
    const tokenStored = Boolean(ctx.linearCredentialService?.getStatus().tokenStored);
    return buildLinearConnectionStatus(ctx, tokenStored);
  });

  handle(IPC.ctoSetLinearToken, async (_event, arg: CtoSetLinearTokenArgs): Promise<LinearConnectionStatus> => {
    const ctx = getCtx();
    if (!ctx.linearCredentialService) throw new Error("Linear credential service is not available.");
    ctx.linearCredentialService.setToken(arg.token);
    const tokenStored = Boolean(ctx.linearCredentialService.getStatus().tokenStored);
    return buildLinearConnectionStatus(ctx, tokenStored);
  });

  handle(IPC.ctoClearLinearToken, async (): Promise<LinearConnectionStatus> => {
    const ctx = getCtx();
    if (!ctx.linearCredentialService) throw new Error("Linear credential service is not available.");
    ctx.linearCredentialService.clearToken();
    return {
      tokenStored: false,
      connected: false,
      viewerId: null,
      viewerName: null,
      checkedAt: nowIso(),
      authMode: null,
      oauthAvailable: ctx.linearCredentialService.getStatus().oauthConfigured,
      tokenExpiresAt: null,
      message: "Linear token cleared.",
    };
  });

  handle(IPC.ctoSetLinearOAuthClient, async (_event, arg: CtoSetLinearOAuthClientArgs): Promise<LinearConnectionStatus> => {
    const ctx = getCtx();
    if (!ctx.linearCredentialService) throw new Error("Linear credential service is not available.");
    ctx.linearCredentialService.setOAuthClientCredentials({
      clientId: arg.clientId,
      clientSecret: arg.clientSecret ?? null,
    });
    const tokenStored = Boolean(ctx.linearCredentialService.getStatus().tokenStored);
    return buildLinearConnectionStatus(ctx, tokenStored);
  });

  handle(IPC.ctoClearLinearOAuthClient, async (): Promise<LinearConnectionStatus> => {
    const ctx = getCtx();
    if (!ctx.linearCredentialService) throw new Error("Linear credential service is not available.");
    ctx.linearCredentialService.clearOAuthClientCredentials();
    const tokenStored = Boolean(ctx.linearCredentialService.getStatus().tokenStored);
    return buildLinearConnectionStatus(ctx, tokenStored);
  });

  handle(IPC.ctoStartLinearOAuth, (): Promise<CtoStartLinearOAuthResult> => {
    const ctx = getCtx();
    const queueEpoch = enterLinearOAuthQueueContext(ctx.adeDir);
    if (
      linearOAuthStartInFlight?.adeDir === ctx.adeDir
      && linearOAuthStartInFlight.queueEpoch === queueEpoch
    ) {
      return linearOAuthStartInFlight.promise;
    }
    const start = withLinearOAuthBridge(ctx, (service) => service.startSession());
    const trackedStart = start.finally(() => {
      if (linearOAuthStartInFlight?.promise === trackedStart) {
        linearOAuthStartInFlight = null;
      }
    });
    linearOAuthStartInFlight = { adeDir: ctx.adeDir, queueEpoch, promise: trackedStart };
    return trackedStart;
  });

  handle(
    IPC.ctoGetLinearOAuthSession,
    async (_event, arg: CtoGetLinearOAuthSessionArgs): Promise<CtoGetLinearOAuthSessionResult> => {
      const ctx = getCtx();
      const session = await withLinearOAuthBridge(ctx, (service) => service.getSession(arg.sessionId));
      if (session.status !== "completed") {
        return session;
      }
      const tokenStored = Boolean(ctx.linearCredentialService?.getStatus().tokenStored);
      return {
        ...session,
        connection: await buildLinearConnectionStatus(ctx, tokenStored),
      };
    }
  );

  // -- W-UX: Onboarding & Identity --

  handle(IPC.ctoGetOnboardingState, async () => {
    const ctx = getCtx();
    if (!ctx.ctoStateService) throw new Error("CTO state service is not available.");
    return ctx.ctoStateService.getOnboardingState();
  });

  handle(IPC.ctoCompleteOnboardingStep, async (_event, arg: { stepId: string }) => {
    const ctx = getCtx();
    if (!ctx.ctoStateService) throw new Error("CTO state service is not available.");
    return ctx.ctoStateService.completeOnboardingStep(arg.stepId);
  });

  handle(IPC.ctoPreviewSystemPrompt, async (_event, arg: { identityOverride?: Record<string, unknown> } = {}) => {
    const ctx = getCtx();
    if (!ctx.ctoStateService) throw new Error("CTO state service is not available.");
    return ctx.ctoStateService.previewSystemPrompt(arg.identityOverride as never);
  });

  handle(IPC.ctoGetLinearProjects, async () => {
    const ctx = getCtx();
    if (!ctx.linearIssueTracker) throw new Error("Linear issue tracker is not available.");
    try {
      const projects = await ctx.linearIssueTracker.listProjects();
      return projects;
    } catch {
      return [];
    }
  });

  handle(IPC.ctoGetLinearQuickView, async (): Promise<CtoLinearQuickView> => {
    const ctx = getCtx();
    const tokenStored = Boolean(ctx.linearCredentialService?.getStatus().tokenStored);
    const connection = await buildLinearConnectionStatus(ctx, tokenStored);
    if (!connection.connected || !ctx.linearIssueTracker) {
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
    return ctx.linearIssueTracker.getQuickView(connection);
  });

  handle(IPC.ctoGetLinearIssuePickerData, async (): Promise<CtoGetLinearIssuePickerDataResult> => {
    const ctx = getCtx();
    // When Linear is not configured, return an empty payload so the renderer
    // can render a graceful empty state instead of having to handle a thrown
    // error — matches the behavior the picker expects when Linear is offline.
    if (!ctx.linearIssueTracker) {
      return { projects: [], users: [], states: [], labels: [] };
    }
    return await ctx.linearIssueTracker.getIssuePickerData();
  });

  handle(
    IPC.ctoSearchLinearIssues,
    async (_event, arg: CtoSearchLinearIssuesArgs = {}): Promise<CtoSearchLinearIssuesResult> => {
      const ctx = getCtx();
      if (!ctx.linearIssueTracker) {
        return { issues: [], pageInfo: { hasNextPage: false, endCursor: null } };
      }
      return ctx.linearIssueTracker.searchIssues(arg);
    }
  );

  handle(
    IPC.ctoGetLinearIssueComments,
    async (_event, arg: { issueId: string }): Promise<CtoLinearIssueComment[]> => {
      if (typeof arg?.issueId !== "string" || !arg.issueId.trim()) return [];
      const ctx = getCtx();
      if (!ctx.linearIssueTracker) return [];
      return ctx.linearIssueTracker.fetchIssueComments(arg.issueId);
    }
  );

  handle(
    IPC.ctoCreateLinearIssue,
    async (_event, arg: LinearIssueCreateInput): Promise<NormalizedLinearIssue> => {
      const ctx = getCtx();
      if (!ctx.linearIssueTracker) throw new Error("Linear issue tracker is not available.");
      return ctx.linearIssueTracker.createIssue(arg);
    }
  );

  handle(
    IPC.ctoGetLinearIssueCreateOptions,
    async (_event, arg: { teamKey: string }): Promise<LinearIssueCreateOptions> => {
      const ctx = getCtx();
      if (!ctx.linearIssueTracker) throw new Error("Linear issue tracker is not available.");
      return ctx.linearIssueTracker.getIssueCreateOptions(String(arg?.teamKey ?? ""));
    }
  );

  handle(
    IPC.ctoListLinearProjectMilestones,
    async (_event, arg: { projectId: string }): Promise<LinearProjectMilestone[]> => {
      const ctx = getCtx();
      if (!ctx.linearIssueTracker || typeof arg?.projectId !== "string") return [];
      return ctx.linearIssueTracker.listProjectMilestones(arg.projectId);
    }
  );

  handle(
    IPC.ctoUploadLinearFile,
    async (_event, arg: { filename: string; contentType: string; dataBase64: string }): Promise<LinearUploadResult> => {
      const ctx = getCtx();
      if (!ctx.linearIssueTracker) throw new Error("Linear issue tracker is not available.");
      if (typeof arg?.dataBase64 !== "string") throw new Error("Nothing to upload.");
      return ctx.linearIssueTracker.uploadFile({
        filename: String(arg.filename ?? "upload"),
        contentType: String(arg.contentType ?? "application/octet-stream"),
        dataBase64: arg.dataBase64,
      });
    }
  );

  handle(
    IPC.ctoCreateLinearIssueComment,
    async (_event, arg: CtoCreateLinearIssueCommentArgs): Promise<{ commentId: string }> => {
      if (typeof arg?.issueId !== "string" || !arg.issueId.trim()) throw new Error("A comment needs an issue.");
      if (typeof arg?.body !== "string" || !arg.body.trim()) throw new Error("A comment needs some text.");
      const ctx = getCtx();
      if (!ctx.linearIssueTracker) throw new Error("Linear issue tracker is not available.");
      return ctx.linearIssueTracker.createComment(arg.issueId.trim(), arg.body);
    }
  );

  handle(
    IPC.ctoGetLinearIssue,
    async (_event, arg: CtoGetLinearIssueArgs): Promise<NormalizedLinearIssue | null> => {
      if (typeof arg?.issueId !== "string" || !arg.issueId.trim()) return null;
      const ctx = getCtx();
      if (!ctx.linearIssueTracker) return null;
      return ctx.linearIssueTracker.fetchIssueById(arg.issueId.trim());
    }
  );

  handle(
    IPC.ctoUpdateLinearIssue,
    async (_event, arg: CtoUpdateLinearIssueArgs): Promise<NormalizedLinearIssue | null> => {
      if (typeof arg?.issueId !== "string" || !arg.issueId.trim()) {
        throw new Error("updateLinearIssue requires issueId.");
      }
      const ctx = getCtx();
      if (!ctx.linearIssueTracker) throw new Error("Linear issue tracker is not available.");
      const { issueId, ...patch } = arg;
      return ctx.linearIssueTracker.updateIssue(issueId.trim(), patch);
    }
  );

  handle(
    IPC.ctoCountLinearIssues,
    async (_event, arg: CtoCountLinearIssuesArgs): Promise<CtoCountLinearIssuesResult> => {
      const ctx = getCtx();
      if (!ctx.linearIssueTracker || !arg?.queries || typeof arg.queries !== "object") return { counts: {} };
      return ctx.linearIssueTracker.countIssues(arg);
    }
  );

  handle(IPC.ctoGetLinearCustomViews, async (): Promise<CtoLinearCustomView[]> => {
    const ctx = getCtx();
    if (!ctx.linearIssueTracker) return [];
    return ctx.linearIssueTracker.listCustomViews();
  });

  // Display settings, rail lists and documents. With no tracker, reads answer
  // Linear's defaults / empty and a change stays in ADE (same as sync and cloud).
  handle(
    IPC.ctoGetLinearViewPreferences,
    async (_event, arg: CtoGetLinearViewPreferencesArgs): Promise<LinearDisplayPreferences> => {
      const ctx = getCtx();
      if (!ctx.linearIssueTracker) return defaultLinearDisplayPreferences();
      return ctx.linearIssueTracker.getViewPreferences(arg ?? { viewType: "allIssues" });
    }
  );

  handle(
    IPC.ctoUpdateLinearViewPreferences,
    async (_event, arg: CtoUpdateLinearViewPreferencesArgs): Promise<CtoUpdateLinearViewPreferencesResult> => {
      const ctx = getCtx();
      if (!ctx.linearIssueTracker) return linearDisplayFallbackUpdate(arg?.patch);
      return ctx.linearIssueTracker.updateViewPreferences(arg);
    }
  );

  handle(
    IPC.ctoGetLinearRailData,
    async (_event, arg?: { teamKey?: string | null }): Promise<CtoLinearRailData> => {
      const ctx = getCtx();
      if (!ctx.linearIssueTracker) return emptyLinearRailData();
      return ctx.linearIssueTracker.getRailData(arg ?? null);
    }
  );

  handle(
    IPC.ctoGetLinearDocument,
    async (_event, arg: { documentId: string }): Promise<CtoLinearDocument | null> => {
      const ctx = getCtx();
      if (!ctx.linearIssueTracker || typeof arg?.documentId !== "string") return null;
      return ctx.linearIssueTracker.getDocument(arg);
    }
  );

  handle(IPC.ctoRunProjectScan, async (): Promise<CtoRunProjectScanResult> => {
    const ctx = getCtx();
    requireAppContextServices(ctx, ["onboardingService"] as const);
    const detection = await ctx.onboardingService.detectDefaults().catch(() => null);
    return { detection };
  });

  // ADE MCP on This computer: always this machine's own brain, never
  // the project tab's bound runtime (which may be another machine). A pinned
  // machine goes straight from the preload to its runtime action instead.
  handle(IPC.remoteMcpCall, async (_event, action: unknown, args: unknown): Promise<unknown> => {
    if (!isRemoteMcpAction(action)) throw new Error(`Unknown ${BRAND.NAME} MCP action.`);
    const call = getCtx().remoteMcpAction;
    if (!call) throw new Error(`${BRAND.NAME} MCP isn't available until this computer's ${BRAND.NAME} brain is running.`);
    const actionArgs = args && typeof args === "object" && !Array.isArray(args) ? args as Record<string, unknown> : {};
    return await call(action, actionArgs);
  });

  handle(IPC.keepAwakeGet, async (): Promise<KeepAwakeSnapshot> => {
    const ctx = getCtx();
    const action = ctx.keepAwakeAction;
    if (!action) throw new Error("Keep-awake settings aren't available until this machine's brain is running.");
    try {
      return await action("getSnapshot") as KeepAwakeSnapshot;
    } catch (error) {
      if (!isUnsupportedAdeActionError(error) || !ctx.keepAwakeService) throw error;
      ctx.keepAwakeService.start();
      return await ctx.keepAwakeService.getSnapshot();
    }
  });

  handle(
    IPC.keepAwakeSetLevel,
    async (_event, level: unknown): Promise<KeepAwakeSnapshot> => {
      const ctx = getCtx();
      const action = ctx.keepAwakeAction;
      if (!action) throw new Error("Keep-awake settings aren't available until this machine's brain is running.");
      try {
        return await action("setLevel", { level }) as KeepAwakeSnapshot;
      } catch (error) {
        if (!isUnsupportedAdeActionError(error) || !ctx.keepAwakeService) throw error;
        ctx.keepAwakeService.start();
        return await ctx.keepAwakeService.setLevel(level);
      }
    },
  );

  handle(IPC.keepAwakeFixSystemSleep, async (): Promise<KeepAwakeFixResult> => {
    const ctx = getCtx();
    const service = ctx.keepAwakeService;
    if (process.platform === "darwin" && service) return await service.fixSystemSleep();
    if (ctx.keepAwakeAction) {
      try {
        return await ctx.keepAwakeAction("fixSystemSleep") as KeepAwakeFixResult;
      } catch (error) {
        if (!isUnsupportedAdeActionError(error) || !service) throw error;
      }
    }
    if (service) return await service.fixSystemSleep();
    throw new Error(`${BRAND.NAME} can't change this right now.`);
  });

  handle(IPC.keepAwakeMigrateLegacy, async (): Promise<boolean> => {
    return await getCtx().keepAwakeMigrateLegacy?.() ?? false;
  });

  handle(IPC.keepAwakeApplyLidClosed, async (_event, disabled: unknown) => {
    if (typeof disabled !== "boolean") throw new Error("Choose whether lid-closed mode should be on or off.");
    const service = getCtx().keepAwakeService;
    if (!service) throw new Error("Lid-closed mode is only available on this Mac.");
    return await service.applyLidClosed(disabled);
  });

  handle(IPC.updateCheckForUpdates, async () => {
    // Settings and the update-error dialog's Check again. Settles once the
    // check (and any download it started) is over, so the caller can show the
    // outcome; it never rejects. `userInitiated` lets a check that hits a
    // wedged updater session try a fresh one again.
    await getCtx().autoUpdateService?.checkForUpdates({ userInitiated: true });
  });

  // Update tracks act on this computer's own app only: a track switch installs
  // a build, and T3's lesson is that a machine switches on itself. Settings for
  // another machine does not offer it.
  const requireUpdateTrack = (target: unknown): UpdateTrack => {
    const track = normalizeUpdateTrack(target);
    if (!track) throw new Error("Choose Stable or Beta.");
    return track;
  };

  handle(IPC.updateCheckTrackSwitch, async (_event, target: unknown): Promise<TrackSwitchCheckResult> => {
    const track = requireUpdateTrack(target);
    return await checkTrackSwitch({ target: track, runningVersion: app.getVersion(), logger: getCtx().logger });
  });

  handle(IPC.updateSwitchTrack, async (_event, target: unknown): Promise<UpdateTrackSwitchResult> => {
    const track = requireUpdateTrack(target);
    const service = getCtx().autoUpdateService;
    if (!service) return { ok: false, target: track, reason: `This build of ${BRAND.NAME} can't change its update track.` };
    // Checked again here, not trusted from the dialog: the databases may have
    // changed since the dialog opened.
    const check = await checkTrackSwitch({ target: track, runningVersion: app.getVersion(), logger: getCtx().logger });
    if (!check.allowed) return { ok: false, target: track, reason: check.reason };
    return service.startTrackSwitch(track);
  });

  handle(IPC.updateGetState, () => {
    return getCtx().autoUpdateService?.getSnapshot() ?? createEmptyAutoUpdateSnapshot();
  });

  handle(IPC.updateGetPreferences, (): AutoUpdatePreferences => {
    return getCtx().autoUpdateService?.getPreferences()
      ?? { ...DEFAULT_AUTO_UPDATE_PREFERENCES };
  });

  handle(
    IPC.updateSetPreferences,
    (_event, preferences: unknown): AutoUpdatePreferences => {
      return getCtx().autoUpdateService?.setPreferences(preferences)
        ?? { ...DEFAULT_AUTO_UPDATE_PREFERENCES };
    },
  );

  handle(IPC.updateGetInstallImpact, async (): Promise<UpdateInstallImpact> => {
    const provider = getCtx().updateInstallImpactProvider;
    if (!provider) return { ...UNKNOWN_UPDATE_IMPACT, connectedPhones: [] };
    try {
      return await provider();
    } catch {
      // Best-effort probe: a failed impact query must never block the update UI.
      return { ...UNKNOWN_UPDATE_IMPACT, connectedPhones: [] };
    }
  });

  handle(
    IPC.updateQuitAndInstall,
    (_event, args?: { resumeChats?: boolean }) => {
      return getCtx().autoUpdateService?.quitAndInstall(args?.resumeChats === true) ?? false;
    },
  );

  handle(IPC.updateCancelAutoApply, () => {
    return getCtx().autoUpdateService?.cancelAutoApply() ?? false;
  });

  handle(IPC.updateDismissInstalledNotice, () => {
    getCtx().autoUpdateService?.dismissInstalledNotice();
  });

  handle(IPC.updateRelaunchApp, async (): Promise<boolean> => {
    return (await getCtx().autoUpdateService?.requestRelaunch()) ?? false;
  });

  return {
    getLocalMachineIdentity: runtimeBridge.getLocalMachineIdentity,
    /**
     * The user opened this item from a desktop notification: mark it seen on
     * the account, so the phone (waiting out desktop-first) stays quiet.
     */
    async markAttentionItemSeen(itemId: string, alertFingerprint?: string | null): Promise<void> {
      await attentionAccountCoordinator.acknowledge({
        itemIds: [itemId],
        // Fenced to the alert the notification showed, so clicking an old one
        // cannot mark a newer question on the same chat as seen.
        ...(alertFingerprint ? { alertFingerprints: { [itemId]: alertFingerprint } } : {}),
        seenAt: new Date().toISOString(),
        expectedAccountOwnerId: resolveCurrentAttentionAccountOwnerId(),
      });
    },
    /** The account machine directory, for the in-process `@mac:` mention path. */
    listAccountMachines: () => accountBridge.listMachines(),
    /** This computer's account project list (with retired ids), for links that name an account project. */
    async readAccountProjectList(): Promise<AccountProjectListResult> {
      if (!localRuntimeConnectionPool) return { state: "not_loaded", projects: [] };
      return coerceAccountProjectListResult(
        await localRuntimeConnectionPool.callSync<unknown>("projects.accountList", {}, { timeoutMs: PROJECT_ACCOUNT_LIST_TIMEOUT_MS }),
      );
    },
    /**
     * Whether the account keeps this lane without a computer (an ADE Cloud
     * lane that was freed): a server read, no wake. False when it can't tell.
     */
    async cloudLaneKeptWithoutComputer(laneId: string): Promise<boolean> {
      const lanes = await cloudLaneLife.lanesWithoutComputer().catch(() => []);
      return lanes.some((lane) => lane.laneId === laneId);
    },
    /**
     * What a machine's saved chats say about a chat whose computer may be
     * gone (an account read, no wake): its saved copy and the server's own
     * answer about the computer (`readSavedChatAccount`). No machine list is
     * asked. No answer within the deadline is "can't say", never "gone".
     */
    async readSavedChatAccount(machineKey: string, chatId: string | null): Promise<SavedChatAccountRead> {
      const read = readSavedChatAccount(machineKey, chatId, {
        listSavedChats: (args) => cloudSavedChats.listSavedChats(args),
        readSavedChat: (key, id) => cloudSavedChats.readSavedChatRow(key, id),
      });
      return await withDeadline(read, ATTENTION_ACCOUNT_READ_MS).catch((error: unknown) => {
        getCtx().logger.warn("attention.account_read_failed", { read: "saved_chat", error: getErrorMessage(error) });
        return { copy: null, computerDeleted: null, instanceId: null };
      });
    },
    /**
     * After a failed pair: whether the computer's own read answers gone
     * (`computerGoneByOwnRead`), for the sentence only. A live computer on a
     * list read in the last 5 minutes answers "not gone".
     */
    async cloudComputerGone(machineKey: string, instanceId: string | null): Promise<boolean | null> {
      const read = computerGoneByOwnRead(machineKey, instanceId, {
        liveComputerListed: (key) => (cloudMachines.recentInstances(SAVED_CHAT_LIVE_LIST_MS) ?? []).some((instance) => (
          instance.status !== "deleted" && sameMachineKey(instance.metadata[CLOUD_MACHINE_KEY_METADATA] ?? "", key)
        )),
        savedSessionInstanceId: (key) => cloudSavedChats.savedSessionInstanceId(key),
        ownRead: async (id) => {
          const client = await cloudClient().catch(() => null);
          return client ? await lookUpCloudInstance(client, id, getCtx().logger) : undefined;
        },
      });
      return await withDeadline(read, ATTENTION_ACCOUNT_READ_MS).catch((error: unknown) => {
        getCtx().logger.warn("attention.account_read_failed", { read: "own_read", error: getErrorMessage(error) });
        return null;
      });
    },
    /** Account machine keys of the machines this desktop is connected to now. */
    connectedMachineKeys(): string[] {
      return runtimeBridge.snapshot().connections
        .filter((connection) => connection.state === "connected")
        .map((connection) => connection.target.pairedMachine?.machineKey?.trim() ?? "")
        .filter(Boolean);
    },
    resolveTargetIdForMachineKey: runtimeBridge.resolveTargetIdForMachineKey,
    resolveTargetNameForMachineKey: runtimeBridge.resolveTargetNameForMachineKey,
    readRemoteArtifactRange: runtimeBridge.readRemoteArtifactRange,
    remoteLinkRoundTripMs: runtimeBridge.remoteLinkRoundTripMs,
    async openAttentionProject(args: {
      machineKey: string;
      projectId: string;
      /** Owning-machine project root: the id space the runtime agrees on. */
      rootPath?: string | null;
      /** Display name for failure copy; the raw RPC string never reaches the UI. */
      machineName?: string | null;
      windowId: number | null;
    }) {
      const machineKey = args.machineKey.trim();
      if (!machineKey) throw new Error("Activity machine identity is required.");
      // Seeing the item already proves the machine is on this account, so an
      // unknown machine is paired rather than refused (contract C2; the open
      // below connects).
      const reached = await machineConnector.connect(machineKey, { connect: false });
      if (!reached.ok) {
        // An ADE Cloud computer this desktop never paired with cannot pair
        // while it sleeps. The account says whether that is why (a read, no
        // wake), so the caller opens the repository on ADE Cloud instead.
        if (await cloudMachineAsleep(machineKey) === true) throw new CloudComputerAsleepError();
        throw describeAttentionOpenFailure(new Error(reached.message), "pair", args.machineName);
      }
      if (reached.address.kind !== "remote") throw describeAttentionOpenFailure(new Error("That is this computer."), "pair", args.machineName);
      const targetId = reached.address.targetId;
      try {
        return await runtimeBridge.openRemoteProjectForWindow({
          targetId,
          projectId: args.projectId,
          rootPath: args.rootPath ?? null,
          windowId: args.windowId,
        });
      } catch (error) {
        // Typed, not text-matched: the stage decides whether the user is told
        // to open the project or to check that ADE is running on that machine,
        // and rewording either throw must not flip the instruction.
        // A sleeping cloud computer is not woken to open an item; the caller
        // opens the repository on ADE Cloud instead (`openAsleepCopyOnAdeCloud`).
        if (error instanceof CloudComputerAsleepError) throw error;
        const stage = error instanceof RemoteProjectNotFoundError ? "open" : "connect";
        throw describeAttentionOpenFailure(error, stage, args.machineName);
      }
    },
  };
}
