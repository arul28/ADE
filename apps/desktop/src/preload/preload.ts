import type { SlowLinkPreference } from "../shared/slowLinkMode";
import { supportsMacPasswordAutofill } from "../shared/macPasswordAutofill";
import type { ProviderMachineSettingsSnapshot, ProviderMachineSettingsUpdate, ProviderMachineSettingsUpdateResult } from "../shared/providerMachineSettings";
import type { ClientUpdateGateState } from "../shared/clientUpdateGate";
import type { CtoAccountCopyStatus, CtoAdoptAccountCopyArgs, CtoAdoptAccountCopyResult } from "../shared/ctoAccountCopy";
import type { CtoHomeMachineRecord } from "../shared/ctoHomeMachine";
import type {
  AgentChatFallbackChainView,
  AgentChatGetFallbackChainArgs,
  AgentChatSetFallbackChainArgs,
} from "../shared/chatFallbackChain";
import { contextBridge, ipcRenderer, webFrame, webUtils } from "electron";
import type { MessagesIntegrationSettings, MessagesIntegrationStatus } from "../shared/types/messagesIntegration";
import type { MacAppId, MacAppSettings, MacAppStatus } from "../shared/types/macAppsIntegration";
import type {
  ComposioApprovalDecision,
  ComposioApprovalStatus,
  ComposioProjectsScope,
  ComposioTierPolicy,
  ComposioWhereScope,
} from "../shared/composioConnections";
import type { BuiltInBrowserSaveLoginOffer } from "../shared/types/builtInBrowserLoginCapture";
import type { AccountProjectChangeResult, AccountProjectListResult } from "../shared/accountProject";
import type { SavedWindowRepositoryTabs } from "../shared/windowRepositoryTabs";
import type { ProjectDisplayNames, ProjectDisplayNameSetArgs, ProjectDisplayNameSetResult } from "../shared/types/projectDisplayName";
import type { RemoteWorkCopyListing } from "../shared/types/remoteWork";
import type { MachineAddress, MachineConnectOptions, MachineConnectResult } from "../shared/machineAddress";
import type { LaneComputer, LaneFollowResult, LaneMovedEvent } from "../shared/laneComputer";
import type { ChatDeviceSourcesResult, ChatSetDeviceSourceArgs } from "../shared/types/deviceSources";
import type {
  LaneShareAcceptResult,
  LaneShareConnectTicket,
  LaneShareOpenResult,
  LaneShareCreateArgs,
  LaneShareCreateResult,
  LaneShareEvent,
  LaneShareLeaveResult,
  LaneShareMoveAction,
  LaneShareListArgs,
  LaneShareListResult,
  LaneShareGivenEntry,
  LaneShareReceivedResult,
  LaneShareResendResult,
  LaneShareRevokeResult,
  LaneShareRevokeGivenResult,
  LaneShareUpdateRightsArgs,
  LaneShareUpdateRightsResult,
} from "../shared/types/laneShare";
import type { ProviderLoginProvider, ProviderLoginStatus as ProviderLoginSyncStatus } from "../shared/types/providerLogins";
import type { WhereScope } from "../shared/whereScope";
import type {
  PasswordImportResult,
  PasswordItemSummary,
  PasswordLoginAnswerWithSavedArgs,
  PasswordLoginSaveInput,
  PasswordSecretSaveInput,
  PasswordEnvFile,
  PasswordLaneEnvImportInput,
  PasswordLaneEnvPreview,
  PasswordSecretsExportResult,
  PasswordSecretsImportInput,
  PasswordSecretsImportResult,
  PasswordsProject,
  PasswordsStatus, PasswordUseRecord,
} from "../shared/types/passwords";
import type {
  MachineMemoryHogs,
  MachineMemoryPressure,
  MachineStats,
  StopProcessGroupArgs,
  StopProcessGroupResult,
} from "../shared/types/machineStats";
import type { RendererMemorySnapshot } from "../shared/types/rendererMemory";
import type { HostReachabilityReport } from "../shared/connectionDiagnosis";
import { resolveAppVersionFromArgv, resolveUpdateTrackFromArgv, type UpdateTrack } from "../shared/updateTrack";
import type {
  ProjectMoveAttention,
  ProjectMoveCleanupArgs,
  ProjectMoveOldCopyChanges,
  ProjectMovePreflight,
  ProjectMoveProgress,
  ProjectMoveRecord,
  ProjectMoveResult,
  ProjectMoveStartArgs,
  ProjectMoveVolume,
} from "../shared/types/projectMove";
import type { MuseBinaryStatus } from "../shared/museBinary";
import type { GetProviderContextInventoryArgs, ProviderContextInventory } from "../shared/types/providerContext";
import type { MuseSettingsRequest, MuseSettingsResult, MuseSettingsRunArgs } from "../shared/museSettings";
import { SENTRY_ENABLED_ARGV } from "../shared/sentry/config";
import { setBounded } from "../shared/boundedMap";
import { createKeyedPromiseCache } from "../shared/expiringPromiseCache";
import { createWindowBindingChanges } from "./windowBindingChanges";
import type { GitHubIssueTemplateSet } from "../shared/githubIssueTemplates";
import type { JevAnswers, JevDecideRequest, JevQuestions, JevStatus } from "../shared/types/jev";
import type {
  JiraComment,
  JiraConnectArgs,
  JiraConnectionStatus,
  JiraCreateIssueArgs,
  JiraCreateIssueResult,
  JiraCreateMeta,
  JiraIssueDetail,
  JiraIssuePage,
  JiraListIssuesArgs,
  JiraProject,
  JiraTransition,
  LaneJiraIssue,
  JiraUpdateIssueArgs,
  JiraUser,
} from "../shared/types/jira";
import type { McpRegistryServer } from "../shared/mcpRegistry";
import type { McpRegistryChatStatus } from "../shared/mcpServerRequest";
import type { GetPrChatWatchArgs, PrChatWatchSummary, SetPrChatWatchArgs } from "../shared/prWatch";
import type {
  TerminalListWatchesArgs,
  TerminalUnwatchArgs,
  TerminalUnwatchResult,
  TerminalWatchArgs,
  TerminalWatchResult,
  TerminalWatchSummary,
} from "../shared/terminalWatch";
import type { ResolvePrMediaArgs, ResolvePrMediaResult } from "../shared/githubMedia";
import {
  type AppOpenSystemSettingsPaneArgs,
  type AppOpenSystemSettingsPaneResult,
  type SystemSettingsPaneId,
} from "../shared/types/systemSettings";
import { createMacDesktopBridge } from "./macDesktopPreload";
import { createAndroidEmulatorBridge } from "./androidEmulatorPreload";
import type { AndroidEmulatorEvent } from "../shared/types/androidEmulator";
import { createRemoteTargetGate, type RemoteTargetGate } from "./remoteTargetGate";
import { adeCloudBinding, isAccountAnsweredPin, isAdeCloudBinding, isAdeCloudTargetId } from "../shared/adeCloud/binding";
import { ADE_CLOUD_NEEDS_LANE_SENTENCE, createAdeCloudAccountReader, type AdeCloudAccountReaderDeps } from "../shared/adeCloud/accountReader";
import type { AdeCloudBridge } from "../shared/adeCloud/chatQueue";
import type { AdeCloudAccountCallFn } from "../shared/adeCloud/accountCalls";
import { markExpected } from "../shared/expectedError";
import { savedChatsMachineKey } from "../shared/cloudSavedChats";
import type {
  CloudPhoneViewFrame,
  CloudPhoneViewPreloadApi,
  CloudPhoneViewStateEvent,
} from "../shared/types/cloudPhoneView";
import type { CloudPhoneProviderChoice, CloudPhoneProviderChoiceAnswer, CloudPhoneStatusView, CloudPhoneView } from "../shared/cloudPhone";
import type { CloudMacViewLink } from "../shared/adeCloud";
import { IPC } from "../shared/ipc";
import type {
  CloudKeptLaneRestoreArgs,
  CloudKeptLaneRestoreGetArgs,
  CloudKeptLaneRestorePreview,
  CloudKeptLaneRestorePreviewArgs,
  CloudKeptLaneRestoreRecord,
} from "../shared/cloudKeptLaneRestore";
import type { CloudLaneLaunchCallRequest, CloudLaneLaunchCallResult, CloudLaneLaunchMethod } from "../shared/cloudLaneLaunch";
import { normalizeGitRemoteIdentity } from "../shared/crossMachineHandoff";
import {
  APP_CONTROL_FRAME_ALL_LANES,
  remoteAppControlFrameHoldKey,
  type RemoteAppControlFrameHold,
} from "../shared/appControlFrameDemand";
import { isUnsupportedAdeActionError } from "../shared/codedError";
import { normalizeSyncStatusLaneIds, settleLaneSyncStatuses } from "../shared/gitSyncStatuses";
import { settlePrDetailBundle } from "../shared/prDetailBundle";
import type { SceneStillRecord } from "../shared/chatScene";
import type {
  McpAppCsp,
  McpAppGetArgs,
  McpAppGetResult,
  McpAppGrantsArgs,
  McpAppGrantsResult,
  McpAppRequestArgs,
  McpAppRequestResult,
  McpAppRevokeGrantArgs,
} from "../shared/mcpApp";
import { isRemoteEditorOpenRequest, type EditorTarget, type OpenPathInEditorRemote, type OpenPathTarget } from "../shared/editorTargets";
import type { InstalledBrowser } from "../shared/browserTargets";
import { projectBindingKey } from "../shared/projectIdentity";
import { machineNameForBinding } from "../shared/machineIdentity";
import { THIS_MACHINE_SCOPE_KEY } from "../shared/machineScope";
import type { DeeplinkOwnership } from "../shared/deeplinks";
import type {
  ProjectRemovalOutcome,
  ProjectRemovalReport,
  ProjectRemovalRequest,
  RemoteProjectRemovalInspection,
} from "../shared/projectRemoval";
import type { MachineInventoryDetail } from "../shared/types/machineInventory";
import type { MachineConnectionRoutes } from "../shared/types/account";
import type { CloudLaneJobSnapshot, CloudLaneLifeCallRequest, CloudLaneLifeMethod, CloudLaneLifeResults } from "../shared/cloudLaneLife";
import type { CloudTierRequestAnswerArgs } from "../shared/cloudTierRequest";
import type {
  CtoCloudHomeCallArgs,
  CtoCloudHomeCallResult,
  CtoCloudHomeEvent,
  CtoCloudHomeMethod,
} from "../shared/ctoCloudHome";
import type { CloudAccountState, CloudAgentLimits, CloudComputerStatus, CloudCreateProgress, CloudInviteRedeemOutcome, CloudMachineActionArgs, CloudMachineActionResult, CloudMachinesResult, CloudOpenCheckoutResult, CloudPaidPlanId, CloudPlanCleanupPick, CloudPlanId, CloudAdProofAnswer, CloudAdSentRequest, CloudAdStartedRequest, CloudSponsoredAdAnswer, CloudSponsoredAdRequest, CloudSponsoredChoice, CloudSponsoredConsent, CloudSponsoredHideRequest, CloudSponsoredSeenRequest, CloudSponsoredState, CloudSponsoredRefusal, CloudStatus, CloudFreeModelsSeenRequest, CloudFreeModelsState } from "../shared/adeCloud";
import type { CloudSavedChatDeleteArgs, CloudSavedChatList, CloudSavedChatPage, CloudSavedChatProofArgs, CloudSavedChatProofResult, CloudSavedChatReadArgs, CloudSavedChatsListArgs, CloudSavedChatsSettleArgs, CloudSavedChatsSettleResult, CloudSavedLaneDeleteArgs } from "../shared/cloudSavedChats";
import type { CloudSignInEnd, CloudSignInClaudeStartArgs, CloudSignInId, CloudSignInStatus } from "../shared/cloudSignIns";
import type { CloudAccessIpcAnswer, CloudChatSendAnswer, CloudChatSendRequest } from "../shared/adeCloudMachine";
import type { CloudCarriedSignIns, CloudPhoneState, CloudLaneBackup, CloudLaunchRecord as AccountCloudLaunchRecord, CloudModelCatalog } from "../../../account-directory/src/cloud/contract";
import type { CloudGitPreflight } from "../shared/cloudGitCredential";
import type { CloudLaunchFreeModelResult, CloudRemoteSignInStatus } from "../shared/accountCloudLaunches";
import {
  EPHEMERAL_LOOPBACK_PORT_MIN,
  loopbackOriginLabel,
  parseLoopbackUrl,
  rewriteUrlHostPort,
  type LocalizedRemoteUrl,
  type RemoteLoopbackTunnel,
} from "../shared/remoteLoopbackUrl";
import {
  BUILT_IN_BROWSER_REMOTE_CALL_EVENT,
  BUILT_IN_BROWSER_REMOTE_REQUEST_EVENT,
  type BuiltInBrowserRemoteCall,
  type BuiltInBrowserRemoteAgentCallOutcome,
  type BuiltInBrowserRemoteCallReply,
  type BuiltInBrowserRemoteRequest,
  type BuiltInBrowserRemoteRequestAck,
} from "../shared/types/builtInBrowserRemote";
import { isSyncServiceUnavailableError } from "../shared/runtimeErrors";
import { deleteLaneAndFollow } from "../shared/laneDeleteFollow";
import { resolvePackageChannelFromProcess } from "../shared/packageChannel";
import { EXTERNAL_FILES_WORKSPACE_ID_PREFIX } from "../shared/types/files";
import type {
  AgentChatCopyTempAttachmentArgs,
  ChatAttachmentStagingMode,
  ConvertImageToJpegResult,
  WorkBoardMoveTarget,
} from "../shared/types/chat";
import {
  LEGACY_MAX_CHAT_ATTACHMENT_BYTES,
  MAX_CHAT_ATTACHMENT_BYTES,
} from "../shared/chatAttachmentLimits";
import {
  type AttentionAccountDevice,
  type AttentionAcknowledgmentOutcome,
  type AttentionItem,
  type AttentionDesktopAlert,
  type AttentionScopePatch,
  type AttentionPreferences,
  type AttentionPresence,
  type AttentionPresenceReceipt,
  type AttentionSnapshot,
} from "../shared/types/attention";
import { deriveSmartLinkPreview, type SmartLinkPreview } from "../shared/smartLinks";
import { sessionLifecycleApplied } from "../shared/sessionLifecycleResult";
import {
  createRemoteRuntimeFanout,
  dispatchRemoteRuntimeFanouts,
  hasRemoteRuntimeFanoutSubscribers,
  type RemoteRuntimeFanout,
  type RemoteRuntimeFanoutEntry,
} from "./remoteRuntimeFanout";
import {
  createPinnedRuntimeEvents,
  isPinnedRuntimeEventStale,
  normalizePinnedRuntimeEventEpoch,
  rememberPinnedRuntimeEventId,
  REMOTE_RUNTIME_EVENT_ACTIVE_POLL_MS,
  REMOTE_RUNTIME_EVENT_CATCH_UP_POLL_MS,
  LOCAL_RUNTIME_EVENT_KEEPALIVE_POLL_MS,
  REMOTE_RUNTIME_EVENT_IDLE_POLL_MS,
} from "./pinnedRuntimeEvents";
import type {
  WorkToolId,
  WorkToolsGetLaneStateArgs,
  WorkToolsLaneState,
  WorkToolsObservationPreview,
  WorkToolsReadObservationPreviewArgs,
  WorkToolsSetActiveToolArgs,
} from "../shared/types/workTools";
import {
  WORK_TOOL_SHOW_REQUEST_EVENT,
  type WorkToolShowAck,
  type WorkToolShowRequest,
} from "../shared/types/workToolShow";
import {
  DEV_SERVER_EVENT,
  devServerKey,
  type DevServerEvent,
  type DevServerRecord,
} from "../shared/types/builtInBrowser";
import type { SessionInputOrigin } from "../shared/sessionInputOrigin";
import type { ProjectDataProblem, ProjectDataRestoreResult, ProjectDataStatus, ProjectRecoveryDiagnosis, ProjectRepairReport, RepairStepResult } from "../shared/types/recovery";
import type { MachineResetOptions, MachineResetPlan } from "../shared/types/machineReset";
import type {
  DiagnosticReportRequestPayload,
  DiagnosticsAutoSentPayload,
  DiagnosticsManualSendOptions,
  DiagnosticsManualSendResult,
  DiagnosticsPrepareResult,
  DiagnosticsSharingStatus,
} from "../shared/types/diagnostics";
import type {
  ProductAnalyticsCapture,
  ProductAnalyticsCaptureResult,
  ProductAnalyticsReplayConfig,
  ProductAnalyticsStatus,
} from "../shared/types/productAnalytics";
import type { DiskPressureSnapshot } from "../main/services/storage/diskPressure";
// Type-only, and the same precedent as `DiskPressureSnapshot` above: the
// recording record is unit 2C's shape and re-declaring it here is how the two
// drift.
import type { SimRecording } from "../main/services/ios/recording/simRecordingService";
import type { UserModelCatalog } from "../main/services/router/modelCatalog";
import type {
  ArchiveActionArgs,
  ArchiveActionResult,
  ArchiveListArgs,
  ArchiveListResult,
  ArchiveSummary,
  ArchiveSummaryArgs,
} from "../shared/types/archive";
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
  RemoteProjectCopySize,
  StorageSnapshot,
} from "../shared/types/storage";
import type {
  ProjectHealthFixArgs,
  ProjectHealthFixResult,
  ProjectHealthIgnoreArgs,
  ProjectHealthReport,
  ProjectHealthUnignoreArgs,
} from "../shared/types/projectHealth";
import type { SetDefaultTerminalShellArgs, TerminalShellSettings } from "../shared/types/terminalShells";
import type {
  AdeCleanupResult,
  AdeProjectEvent,
  AdeProjectSnapshot,
  ProjectBrowseInput,
  ProjectBrowseResult,
  ProjectDetail,
  ProjectPathInspection,
  ProjectIcon,
  ProjectSecretsListResult,
  ProjectSecretSetArgs,
  ProjectSecretAnswerWithSavedArgs,
  ProjectSecretSummary,
  ProviderInstance,
  ProviderInstanceCreateArgs,
  ProviderInstanceCreateResult,
  ProviderInstanceGetSettingsArgs,
  ProviderInstanceListArgs,
  ProviderInstanceLoginCommand,
  ProviderInstanceLoginCommandArgs,
  ProviderInstanceRefreshArgs,
  ProviderInstanceRemoveArgs,
  ProviderInstanceRemoveResult,
  ProviderInstanceSetAccentArgs,
  ProviderInstanceDismissReplacedArgs,
  ProviderLoginRefArgs,
  ProviderLoginStartArgs,
  ProviderLoginStatus,
  ProviderLoginSubmitCodeArgs,
  ProviderInstanceSetDefaultArgs,
  ProviderInstanceSetSettingsArgs,
  ProviderInstanceSettings,
  BuiltInBrowserRemoteInputEvent,
  BuiltInBrowserRemoteViewport,
  BuiltInBrowserRemoteTabFrame,
  FailedFrontSummary,
} from "../shared/types";
import { adeActionAccess, thisDesktopOnlyRefusal } from "../shared/adeActionAccess";
import type {
  ClaudePluginUiActArgs,
  ClaudePluginUiActResult,
  ClaudePluginUiGetArgs,
  ClaudePluginUiSnapshot,
} from "../shared/claudePluginUi";
import type {
  CopilotShellAuthAnswerArgs,
  CopilotShellAuthAnswerResult,
  CopilotShellAuthGetArgs,
  CopilotShellAuthPrompt,
} from "../shared/copilotShellAuth";
import type {
  ChatThreadComment,
  ChatThreadCommentCreateArgs,
  ChatThreadCommentDeleteArgs,
  ChatThreadCommentListArgs,
  ChatThreadCommentUpdateArgs,
} from "../shared/threadComments";
import type {
  HarnessRouteCatalog,
  HarnessRouteSource,
  HarnessRouteTestResult,
} from "../shared/harnessRoutes";
import { isRemoteRuntimeEventCategory } from "../shared/types/remoteRuntime";
import type {
  ApiCredentialGetArgs,
  ApiCredentialListArgs,
  ApiCredentialRemoveArgs,
  ApiCredentialStoreArgs,
  ApiCredentialSummary,
} from "../shared/types/apiCredentials";
import type {
  BatchAssessmentResult,
  ApplyConflictProposalArgs,
  AppInfo,
  LocalRuntimeStatus,
  BackgroundServiceSummary,
  QuitPromptAnswer,
  QuitPromptRepairResult,
  QuitPromptRequest,
  StopBackgroundServiceRequest,
  StopBackgroundServiceResult,
  AppWelcomeVideoState,
  OnboardingProjectCandidate,
  OnboardingProjectChat,
  OnboardingProjectDiscovery,
  AppResourceUsageSnapshot,
  LatestReleaseInfo,
  AppNavigationFailure,
  AppNavigationRequest,
  AppCommandPayload,
  AppMenuCommand,
  AppZoomCommand,
  AutoUpdatePreferences,
  KeepAwakeFixResult,
  KeepAwakeLevel,
  KeepAwakeSnapshot,
  RemoteMcpAction,
  AutoUpdateSnapshot,
  TrackSwitchCheckResult,
  UpdateTrackSwitchResult,
  UpdateImpact,
  UpdateInstallImpact,
  ClearLocalAdeDataArgs,
  ClearLocalAdeDataResult,
  ArchiveLaneArgs,
  AutomationDeleteRuleRequest,
  AutomationIngressEventRecord,
  AutomationCapabilities,
  AutomationIngressStatus,
  AutomationLinearIngressStatus,
  AutomationScheduledCleanup,
  AutomationWebhookTestRequest,
  AutomationWebhookListEntry,
  AutomationWebhookTriggerConfig,
  AutomationWebhookEndpoint,
  AutomationWebhookDeliverySummary,
  AutomationWebhookDelivery,
  AutomationWebhookTestResult,
  AutomationWebhookGatewayStatus,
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
  AdeActionRegistryEntry,
  AdeCliInstallResult,
  AdeCliStatus,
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
  OpenCodeOAuthStartResult,
  OpenCodeOAuthStatusEvent,
  OpenCodeProviderAuthMethods,
  OpenCodeAccountActionResult,
  OpenCodeAccountsResult,
  OpenCodeCloudConnectResult,
  PiAuthStatusEvent,
  PiLoginMethod,
  PiLoginProvider,
  CursorSdkAuthEvent,
  CursorSdkAuthStatus,
  CursorSdkLoginResult,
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
  CursorCloudFleetResult,
  CursorCloudFleetEvent,
  CursorCloudPullIntoLaneResult,
  CursorAgentUsage,
  CursorAgentUsageRequest,
  CursorCloudStreamRunRequest,
  CursorCloudStreamRunResult,
  CloudAgentArchiveArgs,
  CloudAgentLaunchArgs,
  CloudAgentList,
  CloudAgentListArgs,
  CloudAgentOpenResult,
  CloudAgentRef,
  OpenCodeRuntimeSnapshot,
  SyncDesktopConnectionDraft,
  SyncCloudRelayStatus,
  SyncDeviceRecord,
  SyncDeviceRuntimeState,
  SyncGetStatusArgs,
  SyncPeerDeviceType,
  SyncRoleSnapshot,
  SyncStatusEventPayload,
  SyncTransferReadiness,
  CtoGetStateArgs,
  CtoEnsureSessionArgs,
  CtoUpdateIdentityArgs,
  CtoSnapshot,
  CtoMemorySnapshot,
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
  CtoOnboardingState,
  CtoSystemPromptPreview,
  CtoLinearIssueComment,
  CtoLinearProject,
  CtoLinearQuickView,
  CtoGetLinearIssuePickerDataResult,
  CtoSearchLinearIssuesArgs,
  CtoSearchLinearIssuesResult,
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
  LinearAgentOverview,
  LinearInboxNotification,
  NormalizedLinearIssue as LinearAgentNormalizedIssue,
  CtoStartLinearOAuthResult as LinearAgentInstallStart,
  CtoGetLinearOAuthSessionResult as LinearAgentInstallSession,
  CtoUpdateLinearIssueArgs,
  NormalizedLinearIssue,
  CtoStartLinearOAuthResult,
  CtoGetLinearOAuthSessionArgs,
  CtoGetLinearOAuthSessionResult,
  CtoAttentionState,
  CtoNeedsSnapshot,
  CtoRunProjectScanResult,
  LinearConnectionStatus,
  CtoSetLinearOAuthClientArgs,
  CtoSetLinearTokenArgs,
  AutomationsEventPayload,
  ConflictProposal,
  ConflictProposalPreview,
  ConflictEventPayload,
  ConflictOverlap,
  ConflictStatus,
  CancelLaneGitWriteArgs,
  CancelLaneGitWriteResult,
  CreateLaneArgs,
  LaneBranchSwitchArgs,
  LaneBranchDrift,
  LaneBranchSwitchPreview,
  LaneBranchSwitchResult,
  ResolveLaneBranchDriftArgs,
  ResolveLaneBranchDriftResult,
  ArchiveAndReclaimLaneArgs,
  ArchiveAndReclaimLaneResult,
  DeleteLaneArgs,
  DeleteLaneResult,
  DevToolsCheckResult,
  DiffChanges,
  BranchDiffChanges,
  DockLayout,
  FileChangeEvent,
  FileContent,
  FileDiff,
  FilePatch,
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
  ExternalSessionImportArgs,
  ExternalSessionImportResult,
  ExternalSessionListArgs,
  ExternalSessionSummary,
  ExternalSessionDetail,
  ExternalSessionDetailArgs,
  ExternalSessionDetailUpdatedEvent,
  DeletedChatDetailArgs,
  DeletedChatListArgs,
  DeletedChatListResult,
  DeletedChatRemoveArgs,
  DeletedChatRemoveResult,
  DeletedChatReopenArgs,
  DeletedChatReopenResult,
  ExternalSessionDetailWatchArgs,
  GitActionResult,
  GitCherryPickArgs,
  GitCommitArgs,
  GitCommitSummary,
  GitCreateTagArgs,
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
  GitRevertArgs,
  GitStashPushArgs,
  GitStashRefArgs,
  GitStashSummary,
  GitSyncStatuses,
  GitSyncStatusesArgs,
  GitUpstreamSyncStatus,
  GitSyncArgs,
  GitMergeBaseInArgs,
  GitMergeBaseInResult,
  GitHubAppDeviceAuthPollResult,
  GitHubAppDeviceAuthStartResult,
  GitHubAppInstallationStatus,
  GitHubRepoIssueSummary,
  GitHubIssueWriteAccess,
  GitHubIssueCreateInput,
  GitHubIssueCreateResult,
  GitHubIssueTypeOption,
  GitHubAppUserAuthStatus,
  GitHubAccountAppAccountStatus,
  GitHubAccountAppSignInReadResult,
  GitHubAccountAppSignInStartResult,
  GitHubAccountAppSignOutResult,
  GithubDirectClientState,
  GithubDirectData,
  GithubDirectOp,
  GithubDirectRequest,
  GithubDirectRequestOptions,
  GithubDirectResult,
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
  AdeAccountMachinePairingRepairResult,
  AdeAccountSyncHostStartResult,
  AdeAccountSessionRepairResult,
  AccountSettingRow,
  AccountSettingsPullState,
  AccountSettingsResult,
  McpRegistryCheck,
  McpRegistryContext,
  McpRegistryImportResult,
  McpRegistryResult,
  McpRegistryScan,
  McpRegistrySecretRef,
  McpRegistrySignInResult,
  AccountSettingsWriteOptions,
  AdeAccountMachinesResult,
  AdeAccountMachinePairResult,
  AdeAccountPairMachineProgress,
  CreateLaneFromPrBranchArgs,
  CreateLaneFromPrBranchPreflightResult,
  CreateLaneFromPrBranchResult,
  CreatePrFromLaneArgs,
  DeletePrArgs,
  DeletePrResult,
  LinkPrToLaneArgs,
  PrEventPayload,
  PrCheck,
  PrComment,
  PrReview,
  PrReviewThread,
  PrReviewThreadComment,
  PrStatus,
  PrListConditionalReply,
  PrSummary,
  PrDetail,
  PrFile,
  PrCommit,
  PrActionRun,
  PrActivityEvent,
  PrWorkflowGraph,
  GetPrWorkflowGraphArgs,
  PrCheckLogExcerpt,
  GetPrCheckLogArgs,
  PrGithubCoords,
  CleanupPrBranchArgs,
  CleanupPrBranchResult,
  AddPrCommentArgs,
  UpdatePrCommentArgs,
  ReplyToPrReviewThreadArgs,
  ResolvePrReviewThreadArgs,
  PrDeployment,
  PostPrReviewCommentArgs,
  SetPrReviewThreadResolvedArgs,
  SetPrReviewThreadResolvedResult,
  ReactToPrCommentArgs,
  UpdatePrTitleArgs,
  UpdatePrBodyArgs,
  SetPrLabelsArgs,
  SetPrAssigneesArgs,
  SetPrAssigneesResult,
  ListGitHubPrFilterOptionsArgs,
  ListGitHubPrFilterOptionsResult,
  SearchGitHubPrsArgs,
  SearchGitHubPrsResult,
  RequestPrReviewersArgs,
  SubmitPrReviewArgs,
  SubmitPrReviewResult,
  ClosePrArgs,
  ReopenPrArgs,
  SetPrAutoMergeArgs,
  SetPrDraftArgs,
  RerunPrChecksArgs,
  UpdatePrDescriptionArgs,
  GetPrRepoReferencesArgs,
  PrRepoReference,
  SearchPrMentionablesArgs,
  SearchPrMentionablesResult,
  LandPrArgs,
  LandResult,
  UpdateBranchArgs,
  UpdateBranchResult,
  GetDiffChangesArgs,
  GetLaneConflictStatusArgs,
  GetFileDiffArgs,
  GetFilePatchArgs,
  GetTestLogTailArgs,
  ExportHistoryArgs,
  ExportHistoryResult,
  AgentTool,
  AgentToolsCacheSnapshot,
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
  AgentChatCreateArgs,
  AgentChatCreateAndSendArgs,
  AgentChatLaunchArgs,
  AgentChatLaunchCliArgs,
  AgentChatLaunchCliResult,
  AgentChatCodexSetGoalStatusArgs,
  AgentChatDeleteArgs,
  AgentChatDeleteResult,
  AgentChatSuggestLaneNameArgs,
  AutoLaneIdentitySuggestion,
  AgentChatEventEnvelope,
  AgentChatEventHistoryPage,
  AgentChatEventHistoryPageArgs,
  AgentChatEventHistorySnapshot,
  AgentChatGetSummaryArgs,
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
  AgentChatRetryCrossMachineHandoffArgs,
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
  AgentChatControlSubagentArgs,
  AgentChatControlSubagentResult,
  AgentChatRestartSessionArgs,
  AgentChatRestartSessionResult,
  AgentChatRestoreCancelledQueueArgs,
  AgentChatRestoreCancelledQueueResult,
  AgentChatRecoverTurnArgs,
  AgentChatRecoverTurnResult,
  AgentChatRecoverCodexTurnArgs,
  AgentChatRecoverCodexTurnResult,
  AgentChatResolveUnprocessedMessageArgs,
  AgentChatResolveUnprocessedMessageResult,
  AgentChatReactToMessageArgs,
  AgentChatReactToMessageResult,
  AgentChatRecoverContinuityArgs,
  AgentChatContinuityRecoveryResult,
  AgentChatListArgs,
  AgentChatModelCatalog,
  AgentChatModelCatalogArgs,
  AgentChatModelInfo,
  AgentChatModelsArgs,
  AgentChatParallelLaunchState,
  AgentChatParallelLaunchStateArgs,
  AgentChatDismissPendingInputArgs,
  AgentChatRespondToInputArgs,
  AgentChatRespondToInputResult,
  AgentChatSendArgs,
  AgentChatSetParallelLaunchStateArgs,
  AgentChatSlashCommand,
  AgentChatSlashCommandsArgs,
  AgentChatClaudeOutputStyle,
  AgentChatClaudeOutputStylesArgs,
  AgentChatSetClaudeOutputStyleArgs,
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
  AgentChatResumeUsageLimitNowArgs,
  AgentChatResumeUsageLimitNowResult,
  AgentChatContinueUsageLimitOnAlternateArgs,
  AgentChatContinueUsageLimitOnAlternateResult,
  AgentChatSwitchAccountArgs,
  AgentChatSwitchAccountResult,
  AgentChatCancelScheduledWorkResult,
  AgentChatClaudePlugin,
  AgentChatClaudePluginsArgs,
  AgentChatCodexHook,
  AgentChatCodexPlugin,
  AgentChatCodexPluginsArgs,
  AgentChatReloadClaudePluginsArgs,
  AgentChatReloadClaudePluginsResult,
  AgentChatClaudeSessionInfo,
  AgentChatClaudeSessionInfoArgs,
  AgentChatClaudeSessionListArgs,
  AgentChatClaudeSessionMessage,
  AgentChatClaudeSessionMessagesArgs,
  AgentChatMainTranscriptArgs,
  AgentChatSubagentTranscriptArgs,
  AgentChatSubagentTranscriptMessage,
  AgentChatContextUsage,
  AgentChatContextUsageArgs,
  AgentChatClaudeUsageArgs,
  ClaudeUsageReport,
  AgentChatRewindFilesArgs,
  AgentChatRewindFilesResult,
  AgentChatFileSearchArgs,
  AgentChatFileSearchResult,
  ChatMentionSuggestArgs,
  ChatMentionSuggestResult,
  DraftClaimArgs,
  DraftCreateArgs,
  DraftDeleteArgs,
  DraftEntry,
  DraftUpdateArgs,
  AgentChatGetTurnFileDiffArgs,
  AgentChatSession,
  AgentChatSessionCapabilities,
  AgentChatSessionCapabilitiesArgs,
  AgentChatSessionSummary,
  CodexThreadGoal,
  AgentChatSteerArgs,
  AgentChatSteerResult,
  AgentCliTypeArgs,
  AgentCliTypeResult,
  AgentChatCancelSteerArgs,
  AgentChatEditSteerArgs,
  AgentChatMoveSteerArgs,
  AgentChatLaunchDefaults,
  AgentChatDispatchSteerArgs,
  AgentChatDispatchSteerResult,
  AgentChatCancelDispatchedSteerArgs,
  AgentChatCancelDispatchedSteerResult,
  AgentChatTurnFileDiff,
  AgentChatSubagentSnapshot,
  AgentChatSubagentListArgs,
  AgentChatKillDroidWorkerArgs,
  AgentChatRegenerateSessionMetadataArgs,
  AgentChatRegenerateSessionMetadataResult,
  AgentChatUpdateSessionArgs,
  KeybindingOverride,
  KeybindingsSnapshot,
  OnboardingDetectionResult,
  OnboardingStatus,
  LaneGitHubIssue,
  LaneLinearIssue,
  LaneListSnapshot,
  LaneSummary,
  SessionGitHubIssueLink,
  SessionJiraIssueLink,
  SessionLinearIssueLink,
  ListOverlapsArgs,
  ListLanesArgs,
  ImportBranchLaneArgs,
  ListOperationsArgs,
  ListSessionsArgs,
  DeleteSessionArgs,
  ListTestRunsArgs,
  OperationRecord,
  ProjectConfigCandidate,
  ProjectConfigDiff,
  ProjectConfigSnapshot,
  ProjectConfigTrust,
  ProjectConfigValidationResult,
  ProjectInfo,
  OpenProjectBinding,
  CustomNotificationResult,
  ProjectTabAdoptRequest,
  CreateProjectInput,
  CreateProjectResult,
  CloneProjectInput,
  CloneProjectResult,
  ListMyGitHubReposInput,
  ListMyGitHubReposResult,
  PublishProjectInput,
  PublishProjectResult,
  ProjectFindForRepoResult,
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
  PtyDataEvent,
  PtyExitEvent,
  RiskMatrixEntry,
  RunConflictPredictionArgs,
  PrepareConflictProposalArgs,
  RequestConflictProposalArgs,
  UndoConflictProposalArgs,
  AddGitHubPrStackPullRequestsArgs,
  CreateGitHubPrStackArgs,
  ListGitHubPrStacksArgs,
  GitHubPrSnapshot,
  GitHubPrStack,
  UnstackGitHubPrStackArgs,
  LinkPrChatSessionArgs,
  LinkPrChatStackArgs,
  UnlinkPrChatSessionArgs,
  ListPrChatSessionsArgs,
  PrChatSessionLink,
  StackLinkOffer,
  PrConflictAnalysis,
  PrHealth,
  PrDetailBundle,
  PrSnapshotHydration,
  PrWithConflicts,
  RebaseNeed,
  RebaseEventPayload,
  RebaseStartArgs,
  RebaseStartResult,
  RebasePushArgs,
  RebaseRollbackArgs,
  RebaseAbortArgs,
  RebaseRun,
  RebaseRunEventPayload,
  ReadTranscriptTailArgs,
  RenameLaneArgs,
  RenameLaneBranchArgs,
  RenameLaneBranchResult,
  LaneBranchNameCheck,
  UpdateLaneAppearanceArgs,
  InitLaneEnvArgs,
  GetLaneEnvStatusArgs,
  GetLaneOverlayArgs,
  LaneDeleteEvent,
  LaneLifecycleEvent,
  LaneDeleteProgress,
  LaneDeleteRisk,
  CloudStartBranchArgs,
  CloudStartBranchCheck,
  DeletedLaneSnapshot,
  RestoreDeletedLaneArgs,
  RestoreDeletedLaneResult,
  LaneReclaimRisk,
  RestoreLaneResult,
  LaneEnvInitProgress,
  LaneEnvInitEvent,
  ChatLaunchArgs,
  ChatLaunchCompleteClientArgs,
  ChatLaunchEvent,
  ChatLaunchIdArgs,
  ChatLaunchCancelArgs,
  ChatLaunchQueueMessageArgs,
  ChatLaunchSnapshot,
  LaneOverlayOverrides,
  LaneTemplate,
  GetLaneTemplateArgs,
  SetDefaultLaneTemplateArgs,
  NewLaneDefaultsPatch,
  SetComputerBranchNamesArgs,
  NewLaneDefaultsSnapshot,
  ResolveLaneBranchVarsArgs,
  ResolveLaneBranchVarsResult,
  ApplyLaneTemplateArgs,
  SaveLaneTemplateArgs,
  GetLaneDependencyStatusArgs,
  AcknowledgeLaneDependencyStatusArgs,
  LaneDependencyStatus,
  DeleteLaneTemplateArgs,
  GetPortLeaseArgs,
  AcquirePortLeaseArgs,
  ReleasePortLeaseArgs,
  PortLease,
  PortConflict,
  PortAllocationEvent,
  ProxyStatus,
  SubscriptionProxyStatus,
  SubscriptionProxySignInArgs,
  SubscriptionProxySignInResult,
  SubscriptionProxySignOutArgs,
  SubscriptionProxySetDisabledArgs,
  SubscriptionProxyMutationResult,
  ProxyRoute,
  LanePreviewInfo,
  LaneProxyEvent,
  AddProxyRouteArgs,
  RemoveProxyRouteArgs,
  GetPreviewInfoArgs,
  OpenPreviewArgs,
  StartProxyArgs,
  OAuthRedirectStatus,
  OAuthRedirectEvent,
  OAuthSession,
  RedirectUriInfo,
  UpdateOAuthRedirectConfigArgs,
  GenerateRedirectUrisArgs,
  EncodeOAuthStateArgs,
  DecodeOAuthStateArgs,
  DecodeOAuthStateResult,
  RunTestSuiteArgs,
  SessionDeltaSummary,
  SessionLifecycleSettings,
  SessionBoardMoveResult,
  SessionBoardMoveUndoResult,
  SessionSettleOverride,
  SessionWakeReason,
  TerminalSessionChangedEvent,
  StopTestRunArgs,
  TerminalSessionDetail,
  TerminalSessionSummary,
  UpdateSessionMetaArgs,
  TestEvent,
  TestRunSummary,
  TestSuiteDefinition,
  WriteTextAtomicArgs,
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
  RuntimeDiagnosticsStatus,
  RuntimeDiagnosticsEvent,
  LaneHealthCheck,
  GetLaneHealthArgs,
  RunHealthCheckArgs,
  ActivateFallbackArgs,
  DeactivateFallbackArgs,
  ComputerUseArtifactListArgs,
  ComputerUseArtifactReviewArgs,
  ComputerUseArtifactBrokenRecord,
  ComputerUseArtifactDeleteArgs,
  ComputerUseArtifactDeleteResult,
  ComputerUseArtifactView,
  ComputerUseEventPayload,
  ComputerUseOwnerSnapshot,
  ComputerUseOwnerSnapshotArgs,
  IosSimulatorDevice,
  IosSimulatorDragArgs,
  IosSimulatorLongPressArgs,
  IosSimulatorEventPayload,
  IosSimulatorListPreviewsArgs,
  IosSimulatorEnsurePreviewWorkspaceArgs,
  IosSimulatorEnsurePreviewWorkspaceResult,
  IosSimulatorOpenPreviewWorkspaceArgs,
  IosSimulatorPreviewCapability,
  IosSimulatorPreviewMatch,
  IosSimulatorPreviewTarget,
  IosSimulatorRenderCurrentPreviewArgs,
  IosSimulatorRenderCurrentPreviewResult,
  IosSimulatorRenderPreviewArgs,
  IosSimulatorRenderPreviewResult,
  IosScreenSnapshot,
  IosScreenSnapshotArgs,
  IosInspectorSnapshot,
  IosSimulatorInspectPointArgs,
  IosSimulatorInspectResult,
  IosSimulatorLaunchArgs,
  IosSimulatorLaunchResult,
  IosSimulatorLaunchTarget,
  IosSimulatorListLaunchTargetsArgs,
  IosSimulatorScreenshot,
  IosSimulatorScreenshotArgs,
  IosSimulatorSelectResult,
  IosSimulatorSession,
  IosSimulatorShutdownArgs,
  IosSimulatorShutdownResult,
  AppleDeviceAttachArgs,
  AppleDeviceStartArgs,
  AppleDeviceStopArgs,
  AppleDeviceStopResult,
  AppleScrollArgs,
  AppleScrollResult,
  AppleDeviceCreateArgs,
  AppleDeviceDeleteArgs,
  AppleDeviceDeleteResult,
  AppleDeviceDetachArgs,
  AppleDeviceCleanupArgs,
  AppleDeviceCleanupResult,
  AppleDevicePosture,
  AppleDuoAppStoreScreenshotsResult,
  AppleRenderProofResult,
  AppleAddDuoSkillResult,
  AppleDuoModelResult,
  AppleSetPostureArgs,
  AppleSetPostureResult,
  AppleRuntimeDeleteArgs,
  AppleRuntimeDeleteResult,
  AppleRuntimeInstallArgs,
  AppleRuntimeScope,
  AppleRuntimeInstallState,
  AppleRuntimeInventory,
  AppleRuntimePruneArgs,
  XcodeDerivedDataArgs,
  XcodeDerivedDataDeleteArgs,
  XcodeDerivedDataDeleteResult,
  XcodeDerivedDataResult,
  AppleXcodeStatus,
  AppleDeviceDeleteInstalledArgs,
  AppleDeviceListArgs,
  AppleDeviceListResult,
  AppleFrameArgs,
  AppleFrameResult,
  ApplePressButtonArgs,
  ApplePressButtonResult,
  AppleRotateArgs,
  AppleRotateResult,
  AppleLaneDevice,
  AppleRecordDeleteArgs,
  AppleRecordListArgs,
  AppleRecordStartArgs,
  AppleRecordStopArgs,
  IosSimulatorStartStreamArgs,
  IosSimulatorStatus,
  MacDesktopActionResult,
  MacDesktopClaimArgs,
  MacDesktopClickArgs,
  MacDesktopDragArgs,
  MacDesktopEventPayload,
  MacDesktopGetStatusArgs,
  MacDesktopObservation,
  MacDesktopObserveArgs,
  MacDesktopOpenArgs,
  MacDesktopOpenResult,
  MacDesktopPressArgs,
  MacDesktopPresentArgs,
  MacDesktopRecordStartArgs,
  MacDesktopRecordingStatus,
  MacDesktopReleaseArgs,
  MacDesktopScreenshotArgs,
  MacDesktopScreenshotResult,
  MacDesktopScrollArgs,
  MacDesktopStartArgs,
  MacDesktopStartStreamArgs,
  MacDesktopLeaseState,
  MacDesktopStatus,
  MacDesktopStopArgs,
  MacDesktopStopResult,
  MacDesktopStreamStatus,
  MacDesktopTakeoverArgs,
  MacDesktopTypeArgs,
  MacDesktopWaitArgs,
  MacDesktopWaitResult,
  MacDesktopWindow,
  IosSimulatorStreamStatus,
  IosSimulatorAppLifecycleArgs,
  IosSimulatorRelaunchArgs,
  IosSimulatorAppState,
  IosSimulatorForegroundApp,
  IosSimulatorAssertVisibleArgs,
  IosSimulatorCloseDeviceArgs,
  IosSimulatorCloseDeviceResult,
  IosSimulatorDeviceArgs,
  IosSimulatorDeviceSession,
  IosSimulatorDeviceSettings,
  IosSimulatorElementActionResult,
  IosSimulatorEventLogArgs,
  IosSimulatorEventLogPage,
  IosSimulatorFillElementArgs,
  IosSimulatorFindElementArgs,
  IosSimulatorOpenDeviceArgs,
  IosSimulatorOpenUrlArgs,
  IosSimulatorProofBundle,
  IosSimulatorProofBundleArgs,
  IosSimulatorPushArgs,
  IosSimulatorSetAccessibilityArgs,
  IosSimulatorSetAppearanceArgs,
  IosSimulatorSetContentSizeArgs,
  IosSimulatorSetLocationArgs,
  IosSimulatorSetPermissionArgs,
  IosSimulatorStartEventLogArgs,
  IosSimulatorStopEventLogArgs,
  IosSimulatorStatusBarArgs,
  IosSimulatorTapElementArgs,
  IosSimulatorUninstallAppArgs,
  IosSimulatorWaitForElementArgs,
  AppControlAttachToTargetArgs,
  AppControlClickArgs,
  AppControlConnectArgs,
  AppControlDispatchKeyArgs,
  AppControlDriversResult,
  AppControlEventPayload,
  AppControlInspectPointArgs,
  AppControlInspectResult,
  AppControlLaneArgs,
  AppControlLaunchArgs,
  AppControlObservation,
  AppControlObservationArgs,
  AppControlCaptureProofArgs,
  AppControlCaptureProofResult,
  AppControlRecordStartArgs,
  AppControlRecordStopArgs,
  AppControlRecordingStatus,
  AppControlRecordingStatusArgs,
  AppControlScreencastFrame,
  AppControlScreenshot,
  AppControlScrollArgs,
  AppControlSelectResult,
  AppControlSession,
  AppControlSessionTargetArgs,
  AppControlSnapshot,
  AppControlSnapshotArgs,
  AppControlStatus,
  AppControlStopArgs,
  AppControlSwitchWindowArgs,
  AppControlTarget,
  AppControlTraceArgs,
  AppControlTraceResult,
  AppControlTypeTextArgs,
  AppControlWindowsResult,
  BrowserLoginImportArgs,
  BrowserLoginImportCapabilities,
  BrowserLoginImportListDomainsArgs,
  BrowserLoginImportListDomainsResult,
  BrowserLoginImportListSourcesResult,
  BrowserLoginImportResult,
  BuiltInBrowserBoundsArgs,
  BuiltInBrowserScreenshotResult,
  BuiltInBrowserClearPermissionsArgs,
  BuiltInBrowserClearPermissionsResult,
  BuiltInBrowserCreateTabArgs,
  BuiltInBrowserEventPayload,
  BuiltInBrowserNavigateArgs,
  BuiltInBrowserOpenPanelArgs,
  BuiltInBrowserOriginAccessResult,
  BuiltInBrowserPermissionsResult,
  BuiltInBrowserAgentAccessAnswer,
  BuiltInBrowserAgentAccessMode,
  BuiltInBrowserAgentAccessRevokeArgs,
  BuiltInBrowserAgentAccessSnapshot,
  BuiltInBrowserSettings,
  BuiltInBrowserSettingsPatch,
  BuiltInBrowserRevokeCertificatesArgs,
  BuiltInBrowserTrustCertificateArgs,
  BuiltInBrowserTrustedCertificatesResult,
  BuiltInBrowserProfileDiagnostics,
  BuiltInBrowserProjectScopeArgs,
  BuiltInBrowserRequestOriginAccessArgs,
  BuiltInBrowserScreenshot,
  BuiltInBrowserSelectPointArgs,
  BuiltInBrowserDevToolsResult,
  BuiltInBrowserEmulationResult,
  BuiltInBrowserEndHandoffArgs,
  BuiltInBrowserHandoffResult,
  BuiltInBrowserExportHarArgs,
  BuiltInBrowserExportHarResult,
  BuiltInBrowserFindInPageArgs,
  DevServersArgs,
  DevServersResult,
  DevServerStopArgs,
  DevServerStopResult,
  BuiltInBrowserFindInPageResult,
  BuiltInBrowserNetworkLogArgs,
  BuiltInBrowserNetworkLoggingResult,
  BuiltInBrowserNetworkLogResult,
  BuiltInBrowserSetDevToolsArgs,
  BuiltInBrowserSetEmulationArgs,
  BuiltInBrowserSetNetworkLoggingArgs,
  BuiltInBrowserSetZoomArgs,
  BuiltInBrowserStartRecordingArgs,
  BuiltInBrowserStartRecordingResult,
  BuiltInBrowserStopFindInPageArgs,
  BuiltInBrowserStopFindInPageResult,
  BuiltInBrowserStopRecordingArgs,
  BuiltInBrowserPreviewStreamResult,
  BuiltInBrowserStartPreviewStreamArgs,
  BuiltInBrowserStopPreviewStreamArgs,
  BuiltInBrowserStopRecordingResult,
  BuiltInBrowserZoomResult,
  BuiltInBrowserSelectResult,
  BuiltInBrowserAgentPresence,
  BuiltInBrowserStatus,
  BuiltInBrowserTabArgs,
  BuiltInBrowserTabTargetArgs,
  BotChatEventSubscribeResult,
  BotChatPushPayload,
  BotChatPushState,
  BotChatPushUnsupportedReason,
  BotEvent,
  BotId,
  BotLook,
  BotMachineTarget,
  BotRegistryParse,
  BotRegistryChange,
  BotsCallRequest,
  PersonalChatCallArgs,
  PersonalChatMachineTarget,
  PersonalChatCallResponse,
  PersonalChatStreamEventsArgs,
  PersonalChatStreamEventsResult,
  RemoteRuntimeActionRequest,
  RemoteRuntimeActionResult,
  RemoteRuntimeBufferedEvent,
  RemoteRuntimeConnectionSnapshot,
  RemoteRuntimeConnectResult,
  RemoteRuntimeDiscoveryResult,
  RemoteRuntimeDoctorResult,
  RemoteRuntimeEventCategory,
  RemoteRuntimeEventNotificationPayload,
  RemoteRuntimeLocalWorkCheckResult,
  RemoteRuntimeLocalPairingInfo,
  RemoteRuntimePairWithMachineArgs,
  RemoteRuntimePairWithMachineResult,
  RemoteRuntimeParsedPairingInput,
  RemoteRuntimePortForward,
  RemoteRuntimeProjectRecord,
  RemoteRuntimeHandoffStoragePreflightArgs,
  RemoteRuntimeHandoffStoragePreflightResult,
  RemoteRuntimeCloneProjectOptions,
  RemoteRuntimeSshHostKeyTrustStatus,
  RemoteRuntimeStreamEventsRequest,
  RemoteRuntimeStreamEventsResult,
  RemoteRuntimeTarget,
  RemoteRuntimeTargetInput,
  RemoteRuntimeTrustSshHostKeyResult,
  RemoteRuntimeUpdateAndRestartResult,
  ChatTerminalActiveForChatArgs,
  ChatTerminalListArgs,
  ChatTerminalPreviewArgs,
  ChatTerminalPreviewResult,
  ChatTerminalReadArgs,
  ChatTerminalReadResult,
  ChatTerminalReattachArgs,
  ChatTerminalReattachResult,
  ChatTerminalSession,
  ChatTerminalSignalArgs,
  ChatTerminalWriteArgs,
  SearchIndexStatus,
  SearchQueryArgs,
  SearchQueryResult,
  SearchRebuildResult,
} from "../shared/types";
import type { ChatGoal, ChatGoalOp } from "../shared/chatGoals";
import type { GitHubIssueCommentLike, GitHubIssueLike, GitHubIssuePatch } from "../shared/laneGitHubIssue";
import { MUSIC_IPC, type MusicBridge, type MusicState } from "../shared/types/music";
import { HARNESS_PRESETS_SETTING_KEY, normalizeHarnessPresetList } from "../shared/harnessPresets";
import { isRoutePresetId } from "../shared/harnessRoutes";
import type { AppBundleOwnershipBridge } from "../shared/types/appBundleOwnership";
import type { DatabaseCopiesBridge } from "../shared/types/startupRecovery";
import type { ProductSurveyBridge } from "../shared/types/productSurveys";
import { HOME_WIDGETS_IPC, type HomeClipboardState, type HomeNowPlayingCommand, type HomeNowPlayingState, type HomeWidgetsBridge } from "../shared/types/homeWidgets";
import { BRAND } from "../shared/brand";

// Renderer errors reach Sentry through main over this bridge, so the
// renderer's CSP never has to allow Sentry's host (see main/sentry/initMain.ts).
// Main passes the flag only when its own Sentry client is running; required
// here, not imported, so nothing loads it when Sentry is off (dev, tests).
if (process.argv.includes(SENTRY_ENABLED_ARGV)) {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  (require("@sentry/electron/preload-namespaced") as typeof import("@sentry/electron/preload-namespaced")).hookupIpc();
}

/**
 * `load` replaces the cache's own loader for this one fetch: a read through a
 * pin that names the window's bound copy shares the bound entry (one IPC for
 * both) but is sent by its pin (see `boundCopyCacheLoad`).
 */
type ShortIpcCacheGetOptions<T> = { force?: boolean; load?: () => Promise<T> };

type ShortIpcCache<T> = {
  clear: () => void;
  /** Drops one copy's entries (a cache that is not binding-scoped has only the "" scope). */
  clearScope: (scopeKey: string) => void;
  get: (opts?: ShortIpcCacheGetOptions<T>) => Promise<T>;
};

/**
 * Project-scoped read caches are kept per copy (`bindingScoped`): the copy's
 * binding key is part of every entry, so switching tabs moves to that copy's
 * entries instead of throwing every copy's away, and a switch back inside the
 * TTL repeats no read. An entry is only written while no binding change is on
 * its way (`stableReadCacheStamp`): during one, main's window may still be on
 * the copy before, so an answer could belong to either and is passed through
 * without being kept. An answer whose read began before a change and ended
 * after it is not kept either.
 */
type ShortIpcCacheOptions = {
  /** One entry per copy (the bound binding's key), with the store guard. */
  bindingScoped?: boolean;
  /** Keep an answer only if no binding change started or ran during its read. */
  storeOnlyWhenStable?: boolean;
};

/** Copies a scoped cache keeps entries for (the tabs a person flips between). */
const SCOPED_READ_CACHE_MAX_SCOPES = 8;

function readCacheScopeKey(): string {
  return currentProjectBinding ? projectBindingKey(currentProjectBinding) : "";
}

/**
 * Moves when the account signed in here changes (`app.dropAccountOwnedReads`):
 * the per-copy caches are keyed by copy, and another account that reaches the
 * same machine reaches the same copy key.
 */
let accountReadEpoch = 0;

/**
 * Null while a binding change is on its way; otherwise a stamp that changes
 * with every change and every account change, so a read can tell whether one
 * happened while it ran (its answer is then not kept).
 */
function stableReadCacheStamp(): string | null {
  if (projectRuntimeTransitionDepth > 0 || windowBindingChanges.changesInFlight() > 0) return null;
  return `${projectBindingGeneration}:${windowBindingChanges.requestSeq()}:${accountReadEpoch}`;
}

function createShortIpcCache<T>(
  loader: () => Promise<T>,
  ttlMs: number,
  options: ShortIpcCacheOptions = {},
): ShortIpcCache<T> {
  type Entry = { value: T | undefined; promise: Promise<T> | null; expiresAt: number };
  const guarded = options.bindingScoped === true || options.storeOnlyWhenStable === true;
  const entries = new Map<string, Entry>();
  // The copy read last is the newest: the oldest copy past the cap goes.
  const entryFor = (scopeKey: string): Entry => {
    const entry = entries.get(scopeKey) ?? { value: undefined, promise: null, expiresAt: 0 };
    setBounded(entries, scopeKey, entry, SCOPED_READ_CACHE_MAX_SCOPES);
    return entry;
  };

  return {
    clear: () => {
      entries.clear();
    },
    clearScope: (scopeKey: string) => {
      entries.delete(scopeKey);
    },
    get: async (opts?: ShortIpcCacheGetOptions<T>) => {
      const scopeKey = options.bindingScoped ? readCacheScopeKey() : "";
      const entry = entryFor(scopeKey);
      const now = Date.now();
      if (!opts?.force) {
        if (entry.value !== undefined && entry.expiresAt > now) return entry.value;
        if (entry.promise) return entry.promise;
      }
      const stamp = guarded ? stableReadCacheStamp() : "";
      const load = opts?.load ?? loader;
      if (stamp === null) {
        // A binding change is on its way: answer, keep nothing, share nothing.
        return load();
      }

      const req = load()
        .then((next) => {
          const stillStable = !guarded || stableReadCacheStamp() === stamp;
          if (entry.promise === req && entries.get(scopeKey) === entry && stillStable) {
            entry.value = next;
            entry.expiresAt = Date.now() + ttlMs;
          }
          return next;
        })
        .finally(() => {
          if (entry.promise === req) entry.promise = null;
        });
      entry.promise = req;
      return req;
    },
  };
}


// Soft cap to keep keyed caches from growing unboundedly across long desktop
// sessions when callers use high-cardinality keys (image paths, session ids,
// diff arg blobs, etc.). Map iteration order is insertion order, so deleting
// the first key approximates LRU when combined with the touch-on-access below.
const KEYED_IPC_CACHE_MAX_ENTRIES = 256;

function createKeyedShortIpcCache<T>(
  loader: (key: string) => Promise<T>,
  ttlMs: number,
  options: { maxEntries?: number; bindingScoped?: boolean } = {},
): {
  clear: (key?: string) => void;
  clearScope: (scopeKey: string) => void;
  get: (key: string, opts?: ShortIpcCacheGetOptions<T>) => Promise<T>;
} {
  const scoped = options.bindingScoped === true;
  // Scoped, the cap holds the entries of every copy kept, so one copy's
  // entries do not push out the others'.
  const maxEntries = (options.maxEntries ?? KEYED_IPC_CACHE_MAX_ENTRIES) * (scoped ? SCOPED_READ_CACHE_MAX_SCOPES : 1);
  const caches = new Map<string, ShortIpcCache<T>>();
  // Scoped: the copy's key leads every entry's key; the loader still gets the
  // caller's own key.
  const entryKey = (scopeKey: string, key: string): string => (
    scoped ? `${scopeKey}${BOUND_READ_CACHE_KEY_SEPARATOR}${key}` : key
  );
  const touch = (key: string, cache: ShortIpcCache<T>) => {
    // Move to most-recently-used position by re-inserting.
    caches.delete(key);
    caches.set(key, cache);
  };
  const evictIfNeeded = () => {
    while (caches.size > maxEntries) {
      const oldestKey = caches.keys().next().value;
      if (oldestKey === undefined) break;
      caches.delete(oldestKey);
    }
  };
  const getCache = (key: string): ShortIpcCache<T> => {
    const fullKey = entryKey(scoped ? readCacheScopeKey() : "", key);
    const existing = caches.get(fullKey);
    if (existing) {
      touch(fullKey, existing);
      return existing;
    }
    const cache = createShortIpcCache(() => loader(key), ttlMs, { storeOnlyWhenStable: scoped });
    caches.set(fullKey, cache);
    evictIfNeeded();
    return cache;
  };

  return {
    clear: (key?: string) => {
      if (key == null) {
        caches.clear();
        return;
      }
      if (!scoped) {
        caches.delete(key);
        return;
      }
      // A key cleared by its caller is cleared on every copy: the write that
      // asked for it may have changed what any of them shows.
      const suffix = `${BOUND_READ_CACHE_KEY_SEPARATOR}${key}`;
      for (const fullKey of [...caches.keys()]) {
        if (fullKey.endsWith(suffix)) caches.delete(fullKey);
      }
    },
    clearScope: (scopeKey: string) => {
      if (!scoped) {
        caches.clear();
        return;
      }
      const prefix = `${scopeKey}${BOUND_READ_CACHE_KEY_SEPARATOR}`;
      for (const fullKey of [...caches.keys()]) {
        if (fullKey.startsWith(prefix)) caches.delete(fullKey);
      }
    },
    get: (key: string, opts?: ShortIpcCacheGetOptions<T>) => getCache(key).get(opts),
  };
}

function serializeIpcCacheArgs(value: unknown): string {
  return JSON.stringify(value ?? {}) ?? "{}";
}

function parseIpcCacheArgs<T>(key: string, fallback: T): T {
  try {
    return JSON.parse(key) as T;
  } catch {
    return fallback;
  }
}

// The preload process is shared by every machine a window talks to, so a read
// cache keyed by arguments alone is machine-blind: once an action can carry a
// pin, one machine's rows could be served to — or overwritten by — another's.
// Every cached read is namespaced by the binding it was resolved against.
const BOUND_READ_CACHE_KEY_SEPARATOR = "\u0000";

/**
 * The cache key of a read on one copy: the pin's copy, else the bound one. A pin
 * that names the bound copy gets the bound key, so both share one entry.
 */
function boundReadCacheKey(args?: unknown, pin?: OpenProjectBinding | null): string {
  const binding = pin ?? currentProjectBinding;
  const bindingKey = binding ? projectBindingKey(binding) : "";
  return `${bindingKey}${BOUND_READ_CACHE_KEY_SEPARATOR}${serializeIpcCacheArgs(args)}`;
}

function parseBoundReadCacheArgs<T>(key: string, fallback: T): T {
  const separator = key.indexOf(BOUND_READ_CACHE_KEY_SEPARATOR);
  return parseIpcCacheArgs<T>(
    separator < 0 ? key : key.slice(separator + 1),
    fallback,
  );
}

const projectConfigSnapshotCache = createShortIpcCache<ProjectConfigSnapshot>(
  () => ipcRenderer.invoke(IPC.projectConfigGet),
  1_000,
  { bindingScoped: true },
);

/**
 * `ai.getStatus`, one read per 10 s per slot: the bound copy (no pin, or a
 * pin that names it) and This computer's machine route, which Settings ›
 * Providers reads for This computer instead of the bound copy. Every clear
 * empties both: a write through either changes what both show.
 */
const aiStatusCache = (() => {
  type Slot = {
    value: AiSettingsStatus | undefined;
    promise: Promise<AiSettingsStatus> | null;
    expiresAt: number;
    includesOpenCodeInventory: boolean;
    promiseIncludesOpenCodeInventory: boolean;
  };
  const slots = new Map<string, Slot>();

  const clear = () => {
    slots.clear();
  };

  /** Drops one copy's bound slot (see `bindingScoped` on the short caches). */
  const clearScope = (scopeKey: string) => {
    slots.delete(`bound:${scopeKey}`);
  };

  /**
   * `pin`: set only for a pin that names the bound copy, which shares the
   * bound slot, or for This computer's machine pin, which has its own.
   * The bound slot is per copy: a switch back to a tab inside the 10 s reads
   * nothing again.
   */
  const get = async (key: string, pin?: OpenProjectBinding | null): Promise<AiSettingsStatus> => {
    const slotKey = pin?.key === THIS_MACHINE_SCOPE_KEY ? THIS_MACHINE_SCOPE_KEY : `bound:${readCacheScopeKey()}`;
    let slot = slots.get(slotKey);
    if (!slot) {
      slot = { value: undefined, promise: null, expiresAt: 0, includesOpenCodeInventory: false, promiseIncludesOpenCodeInventory: false };
      slots.set(slotKey, slot);
    }
    const current = slot;
    const args = parseIpcCacheArgs<{ refreshOpenCodeInventory?: boolean }>(
      key,
      {},
    );
    const wantsOpenCodeInventory = args.refreshOpenCodeInventory === true;
    const now = Date.now();
    if (
      current.value !== undefined &&
      current.expiresAt > now &&
      (!wantsOpenCodeInventory || current.includesOpenCodeInventory)
    ) {
      return current.value;
    }
    if (
      current.promise &&
      (!wantsOpenCodeInventory || current.promiseIncludesOpenCodeInventory)
    ) {
      return current.promise;
    }

    const statusArgs = { refreshOpenCodeInventory: wantsOpenCodeInventory };
    const readStatus = () => (pin
      ? callPinnedRuntimeAction<AiSettingsStatus>(pin, "ai", "getStatus", { args: statusArgs })
      : callProjectRuntimeActionOr<AiSettingsStatus>("ai", "getStatus", { args: statusArgs }, () =>
        ipcRenderer.invoke(IPC.aiGetStatus, statusArgs)));
    // A binding change on its way: the bound answer could be either copy's.
    const stamp = slotKey === THIS_MACHINE_SCOPE_KEY ? "" : stableReadCacheStamp();
    if (stamp === null) return readStatus();
    current.promiseIncludesOpenCodeInventory = wantsOpenCodeInventory;
    const request = readStatus()
      .then((status: AiSettingsStatus) => {
        // A clear since the read started dropped this slot: keep the answer out of the new one.
        const stillStable = slotKey === THIS_MACHINE_SCOPE_KEY || stableReadCacheStamp() === stamp;
        if (current.promise === request && slots.get(slotKey) === current && stillStable) {
          current.value = status;
          current.expiresAt = Date.now() + 10_000;
          current.includesOpenCodeInventory = wantsOpenCodeInventory;
        }
        return status;
      })
      .finally(() => {
        if (current.promise === request) {
          current.promise = null;
          current.promiseIncludesOpenCodeInventory = false;
        }
      });
    current.promise = request;
    return request;
  };

  return { clear, clearScope, get };
})();

const githubStatusCache = createShortIpcCache<GitHubStatus>(
  () => ipcRenderer.invoke(IPC.githubGetStatus, {}),
  30_000,
  { bindingScoped: true },
);
// Not keyed by project: only the unbound path reads it (a bound window asks
// its runtime), and every binding change and project event clears it
// (clearProjectScopedReadCaches). Each answer names its project, so a reader
// can still drop one that describes another project.
const githubRemoteStatusCache = createShortIpcCache<GitHubRemoteStatus>(
  () => ipcRenderer.invoke(IPC.githubGetRemoteStatus),
  30_000,
  { bindingScoped: true },
);
const githubAppInstallationStatusCache = createKeyedShortIpcCache<GitHubAppInstallationStatus>(
  (key) => ipcRenderer.invoke(
    IPC.githubGetAppInstallationStatus,
    parseIpcCacheArgs<{ owner?: string; name?: string }>(key, {}),
  ),
  30_000,
  { maxEntries: 32, bindingScoped: true },
);

const lanesListCache = createKeyedShortIpcCache<LaneSummary[]>(
  (key) =>
    ipcRenderer.invoke(
      IPC.lanesList,
      parseIpcCacheArgs<ListLanesArgs>(key, {}),
    ),
  2_000,
  { bindingScoped: true },
);

const lanesListSnapshotsCache = createKeyedShortIpcCache<LaneListSnapshot[]>(
  (key) =>
    ipcRenderer.invoke(
      IPC.lanesListSnapshots,
      parseIpcCacheArgs<ListLanesArgs>(key, {}),
    ),
  2_000,
  { bindingScoped: true },
);

const sessionDeltaCache = createKeyedShortIpcCache<SessionDeltaSummary | null>(
  (sessionId) =>
    callProjectRuntimeActionOr(
      "session",
      "getDelta",
      { args: { sessionId } },
      () => ipcRenderer.invoke(IPC.sessionsGetDelta, { sessionId }),
    ),
  1_000,
  { bindingScoped: true },
);

/**
 * The create args with this machine's copy of the preset they name.
 *
 * The chat may run on another machine (a pin, or a project tab bound to one),
 * whose synced copy of the account's preset list can be behind this one; the
 * snapshot lets it run the preset the user picked here. Best effort: an
 * unreadable list sends the args as they were.
 */
async function withPresetSnapshot<Args extends { presetId?: string; presetSnapshot?: AgentChatCreateArgs["presetSnapshot"] }>(
  args: Args,
): Promise<Args> {
  const presetId = args.presetId?.trim();
  if (!presetId || isRoutePresetId(presetId) || args.presetSnapshot) return args;
  try {
    const result = await ipcRenderer.invoke(IPC.accountSettingsGet, { scope: "all", key: HARNESS_PRESETS_SETTING_KEY }) as
      AccountSettingsResult<unknown> | null;
    if (!result || result.ok !== true) return args;
    const preset = normalizeHarnessPresetList(result.value).find((entry) => entry.id === presetId);
    return preset ? { ...args, presetSnapshot: preset } : args;
  } catch {
    return args;
  }
}

const agentChatSummaryCache =
  createKeyedShortIpcCache<AgentChatSessionSummary | null>(
    (sessionId) => ipcRenderer.invoke(IPC.agentChatGetSummary, { sessionId }),
    1_000,
    { bindingScoped: true },
  );

const iosSimulatorStatusCache = createKeyedShortIpcCache<IosSimulatorStatus>(
  () =>
    callProjectRuntimeActionOr("ios_simulator", "getStatus", {}, () =>
      iosSimulatorLocalFallback("getStatus", () => ipcRenderer.invoke(IPC.iosSimulatorGetStatus)),
    ),
  2_000,
);

const iosSimulatorDevicesCache = createKeyedShortIpcCache<IosSimulatorDevice[]>(
  () =>
    callProjectRuntimeActionOr("ios_simulator", "listDevices", {}, () =>
      iosSimulatorLocalFallback("listDevices", () => ipcRenderer.invoke(IPC.iosSimulatorListDevices)),
    ),
  2_000,
);

// Keyed by binding and lane: an unpinned status read resolves against
// whatever machine this window is bound to, so the previous machine's session
// must not answer for the new one inside the TTL, and App Control keeps one
// session per lane, so one lane's session must not answer for another's.
const appControlStatusCache = createKeyedShortIpcCache<AppControlStatus>(
  (key) => {
    const args = parseBoundReadCacheArgs<AppControlLaneArgs>(key, {});
    return callProjectRuntimeActionOr("app_control", "getStatus", { args }, () =>
      ipcRenderer.invoke(IPC.appControlGetStatus, args),
    );
  },
  1_000,
);

// Deliberately NOT binding-keyed: only the unpinned read is cached, and the
// unpinned read always lands on this window's own main process, which owns the
// browser view. A pinned read bypasses the cache entirely.
const builtInBrowserStatusCache = createKeyedShortIpcCache<BuiltInBrowserStatus>(
  (key) => {
    const args = parseIpcCacheArgs<BuiltInBrowserProjectScopeArgs>(key, {});
    return ipcRenderer.invoke(IPC.builtInBrowserGetStatus, args);
  },
  500,
);

const computerUseOwnerSnapshotCache =
  createKeyedShortIpcCache<ComputerUseOwnerSnapshot>((key) => {
    const args = parseIpcCacheArgs<ComputerUseOwnerSnapshotArgs>(
      key,
      {} as ComputerUseOwnerSnapshotArgs,
    );
    return callProjectRuntimeActionOr(
      "computer_use_artifacts",
      "getOwnerSnapshot",
      { args },
      () => ipcRenderer.invoke(IPC.computerUseGetOwnerSnapshot, args),
    );
  }, 2_000, { bindingScoped: true });

const imageDataUrlCache = createKeyedShortIpcCache<{ dataUrl: string }>(
  (path) => ipcRenderer.invoke(IPC.appGetImageDataUrl, { path }),
  30_000,
  { bindingScoped: true },
);

const projectIconCache = createKeyedShortIpcCache<ProjectIcon>(
  (rootPath) => ipcRenderer.invoke(IPC.projectResolveIcon, { rootPath }),
  30_000,
  { bindingScoped: true },
);

const diffChangesCache = createKeyedShortIpcCache<DiffChanges>(
  (key) =>
    ipcRenderer.invoke(
      IPC.diffGetChanges,
      parseBoundReadCacheArgs<GetDiffChangesArgs>(key, {} as GetDiffChangesArgs),
    ),
  2_000,
  { bindingScoped: true },
);

const gitBranchesCache = createKeyedShortIpcCache<GitBranchSummary[]>(
  (key) =>
    ipcRenderer.invoke(
      IPC.gitListBranches,
      parseBoundReadCacheArgs<GitListBranchesArgs>(key, {} as GitListBranchesArgs),
    ),
  2_000,
  { bindingScoped: true },
);

let currentProjectBinding: OpenProjectBinding | null = null;
let projectBindingGeneration = 0;
let projectBindingVersion = 0;

/**
 * The `project.listRecent` read in flight, shared by readers that start while
 * it runs (no reuse once it settles: `ttlMs` 0). Keyed by the binding
 * generation and the write serial, so a read is never shared across a binding
 * change or a change to the list made from this window.
 */
const recentProjectsReads = createKeyedPromiseCache<RecentProjectSummary[]>({ ttlMs: 0, maxEntries: 2 });
let recentProjectsWriteSerial = 0;

/** A change to the recent list: a read started before it, or while it runs, is not shared after it. */
async function writeRecentProjects<T>(write: () => Promise<T>): Promise<T> {
  recentProjectsWriteSerial += 1;
  try {
    return await write();
  } finally {
    recentProjectsWriteSerial += 1;
  }
}
let projectBindingRefreshPromise: Promise<OpenProjectBinding | null> | null = null;
let projectRuntimeTransitionDepth = 0;
/** Released when the outermost project transition ends. */
let projectRuntimeTransitionSettled: { promise: Promise<void>; release: () => void } | null = null;

/**
 * Which tab this window has in front: the queue of binding changes, the
 * superseded-push rules and the failed front (`windowBindingChanges.ts`).
 */
const windowBindingChanges = createWindowBindingChanges({
  invoke: (channel, payload) => (payload === undefined ? ipcRenderer.invoke(channel) : ipcRenderer.invoke(channel, payload)),
  currentBinding: () => currentProjectBinding,
  shownBinding: () => publishedProjectBinding,
  rememberBinding: (binding) => rememberProjectBinding(binding),
  localBindingForRoot: (rootPath) => localProjectBindingForRoot(rootPath),
});

/**
 * Opens a copy on another machine for this window.
 *
 * `frontOnFailure`: a warm tab shown at the press. It is the window's binding
 * from the press, so no call goes to the copy before it, and the open's own
 * answer confirms it without publishing anything new. If the open fails, that
 * tab stays the window's binding as the failed front (never main's copy from
 * before) and the renderer hears it (`onFailedFrontChanged`).
 *
 * A first open (no tab of it in front) can replace a tab on screen whose
 * binding main has not confirmed: a warm tab whose own open was still on its
 * way, or the failed front. If the first open fails, that tab is still the one
 * on screen, so it stays the window's binding: a warm tab opens again here, a
 * failed front stays failed. Otherwise a failure leaves exactly what main holds.
 *
 * Its transition ends with the open, or earlier when a folder press, a close or
 * the next remote press abandons it: writes and chat reads then stop waiting
 * for an open nobody wants (an open to a stalled machine can hang for 30 s).
 */
async function openRemoteProject(
  id: string,
  projectId: string,
  adeCloud?: OpenProjectBinding | null,
  options?: { frontOnFailure?: OpenProjectBinding | null },
): Promise<OpenProjectBinding> {
  const endTransition = beginProjectRuntimeTransition();
  try {
    const ownFront = options?.frontOnFailure ?? null;
    const replaced = ownFront ? null : windowBindingChanges.unconfirmedFront();
    const front = ownFront ?? replaced?.binding ?? null;
    // This press replaces every remote open still on its way, as a folder
    // press does: their transitions end now, and their late answers are not
    // this window's. After `unconfirmedFront`, which still names a warm tab
    // whose own open this abandons.
    windowBindingChanges.abandonPendingRemoteChanges();
    // A tab bound to ADE Cloud opens with no connection (`adeCloudReadIpc.ts`).
    const adeCloudOpen = isAdeCloudTargetId(id)
      ? adeCloudBinding({
          accountProjectId: projectId,
          displayName: (isAdeCloudBinding(adeCloud) ? adeCloud.displayName : null) ?? projectId,
          gitOriginUrl: isAdeCloudBinding(adeCloud) ? adeCloud.gitOriginUrl ?? null : null,
          iconDataUrl: isAdeCloudBinding(adeCloud) ? adeCloud.iconDataUrl ?? null : null,
        })
      : null;
    if (adeCloudOpen) rememberAdeCloudPin(adeCloudOpen);
    const openTargetId = adeCloudOpen?.kind === "remote" ? adeCloudOpen.targetId : id;
    const openProjectId = adeCloudOpen?.kind === "remote" ? adeCloudOpen.projectId : projectId;
    // The latest and active open from here, before the binding below is
    // published: anything that reads while it is announced waits for it.
    const record = windowBindingChanges.beginRemoteOpen(openTargetId, openProjectId, endTransition, ownFront);
    if (front) {
      rememberProjectBinding(front);
    } else {
      // In-flight, not settled — see `detachProjectBindingForTransition`.
      // The success and failure paths below both publish the settled answer.
      rememberProjectBinding(null, { publish: false });
    }
    // The same calls as before, in order behind a folder switch still on its
    // way. ADE Cloud's open is a read of the account and wakes nothing; a
    // remote open never wakes either.
    const openPromise = windowBindingChanges.queue(
      "remote",
      (binding) => binding.kind === "remote" && binding.targetId === openTargetId && binding.projectId === openProjectId,
      () => (adeCloudOpen
        ? ipcRenderer.invoke(IPC.adeCloudOpenProject, { binding: adeCloudOpen })
        : ipcRenderer.invoke(IPC.remoteRuntimeOpenProject, {
            id,
            projectId,
          })) as Promise<OpenProjectBinding>,
    );
    record.setPromise(openPromise);
    try {
      const binding = await openPromise;
      const latest = record.isLatestOpen();
      if (latest) {
        rememberProjectBinding(binding);
        record.endActive();
      }
      // A stale answer of an open the window abandoned, which main bound
      // anyway: the window is taken back from it (`windowBindingChanges`).
      record.settledWithBinding(latest);
      return binding;
    } catch (error) {
      if (record.isLatestOpen()) {
        record.endActive();
        if (ownFront) {
          rememberProjectBinding(ownFront);
          windowBindingChanges.setFailedFront({ binding: ownFront, message: error instanceof Error ? error.message : String(error) });
        } else if (replaced) {
          rememberProjectBinding(replaced.binding);
          if (replaced.failed) {
            windowBindingChanges.setFailedFront(replaced.failed);
          } else if (replaced.binding.kind === "remote") {
            const tab = replaced.binding;
            void openRemoteProject(tab.targetId, tab.projectId, tab, { frontOnFailure: tab }).catch(() => undefined);
          }
        } else {
          // Exactly what main holds, unless a newer switch owns the window by now.
          await windowBindingChanges.adoptMainBinding(record.isLatestOpen, null);
        }
      }
      throw error;
    } finally {
      record.settle();
    }
  } finally {
    endTransition();
  }
}



/**
 * Kind of the binding this window was attached to when the in-flight project
 * transition began. `currentProjectBinding` is deliberately nulled for the
 * duration of a transition, so during a switch it cannot answer "was I attached
 * to a remote runtime?". This value can — it is only ever consulted while a
 * transition is in flight (see `isRemoteProjectRuntimeContext`).
 *
 * It must be snapshotted at DETACH time (`detachProjectBindingForTransition`),
 * not merely left at the last non-null binding: a window that closed a remote
 * project and is now projectless would otherwise keep reporting "remote"
 * forever, and every later local transition (open repo, close) would answer
 * "runtime unreachable" for projectless chats the local service can legitimately
 * serve.
 */
let lastProjectRuntimeBindingKind: OpenProjectBinding["kind"] | null = null;

/**
 * A window opened for a link gets its navigation once its project is open,
 * which can be before the app has mounted and subscribed. Hold what arrives
 * before the first subscriber and hand it over then, so a link that opens a
 * new window still lands on its chat or lane.
 */
const MAX_EARLY_APP_NAVIGATIONS = 8;
const earlyAppNavigations: AppNavigationRequest[] = [];
const appNavigateCallbacks = new Set<(request: AppNavigationRequest) => void>();
ipcRenderer.on(IPC.appNavigate, (_event: Electron.IpcRendererEvent, payload: AppNavigationRequest) => {
  if (appNavigateCallbacks.size === 0) {
    earlyAppNavigations.push(payload);
    if (earlyAppNavigations.length > MAX_EARLY_APP_NAVIGATIONS) earlyAppNavigations.shift();
    return;
  }
  for (const callback of [...appNavigateCallbacks]) callback(payload);
});
/** A peek clicked with no window open: the open waits for the window it made. */
type QuickPromptOpen = import("../shared/quickPrompt").QuickPromptOpenInWindow;
let earlyQuickPromptOpen: QuickPromptOpen | null = null;
const quickPromptOpenCallbacks = new Set<(open: QuickPromptOpen) => void>();
ipcRenderer.on(IPC.quickPromptOpenInWindow, (_event: Electron.IpcRendererEvent, open: QuickPromptOpen) => {
  if (quickPromptOpenCallbacks.size === 0) earlyQuickPromptOpen = open;
  for (const callback of [...quickPromptOpenCallbacks]) callback(open);
});
/** A link's failure that arrives before the app subscribes (a window opened to say it) waits for it. */
const earlyNavigationFailures: AppNavigationFailure[] = [];
const navigationFailureCallbacks = new Set<(copy: AppNavigationFailure) => void>();
ipcRenderer.on(IPC.appNavigationFailed, (_event: Electron.IpcRendererEvent, payload: AppNavigationFailure) => {
  if (navigationFailureCallbacks.size === 0) {
    earlyNavigationFailures.push(payload);
    if (earlyNavigationFailures.length > 4) earlyNavigationFailures.shift();
    return;
  }
  for (const callback of [...navigationFailureCallbacks]) callback(payload);
});
const projectBindingChangedCallbacks = new Set<
  (binding: OpenProjectBinding | null) => void
>();

/**
 * How long a read that must reach its own machine waits out a project switch.
 * A switch that takes longer than this is stuck, and the read says so.
 */
const PROJECT_SWITCH_READ_WAIT_MS = 60_000;

/**
 * Resolve once no project transition is in flight; immediately when none is.
 * A second switch that starts as the first ends is waited out too, all within
 * one deadline.
 */
async function waitForProjectRuntimeTransitionToSettle(): Promise<void> {
  if (!projectRuntimeTransitionSettled) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(projectSwitchingError("reading project state"));
    }, PROJECT_SWITCH_READ_WAIT_MS);
  });
  try {
    while (projectRuntimeTransitionSettled) {
      await Promise.race([projectRuntimeTransitionSettled.promise, deadline]);
    }
  } finally {
    clearTimeout(timer);
  }
}

/**
 * The binding the renderer has been told about, as `kind:key`.
 *
 * `currentProjectBinding` moves for reasons the renderer must not see — it is
 * nulled for the duration of a project transition and restored when one fails —
 * so "what did we last publish" is tracked separately from "what is bound right
 * now". Publishing is edge-triggered off this value, which is also what
 * deduplicates a rebind we performed in here against main's own
 * `appProjectBindingChanged` push for the same rebind: whichever arrives first
 * publishes, the second is a no-op.
 */
let publishedProjectBindingKey: string | null = null;
/** The binding last published: the tab the renderer shows. */
let publishedProjectBinding: OpenProjectBinding | null = null;
let publishingProjectBindingChange = false;

function projectBindingPublishKey(binding: OpenProjectBinding | null): string | null {
  return binding ? `${binding.kind}:${binding.key}` : null;
}

/**
 * Tell the renderer the binding changed.
 *
 * Everything in here that rebinds — the lazy `refreshProjectBinding`, a project
 * switch, a remote open, a manual disconnect — used to mutate
 * `currentProjectBinding` silently. That binding decides which event feed is
 * accepted (see `subscribeUsageUpdateEvents`) and which runtime answers reads,
 * so a renderer that never heard about the change kept rendering the previous
 * runtime's answer until main happened to push one of its own. Only main's push
 * ever reached the renderer, and main does not push for the bindings we
 * establish in here.
 */
function publishProjectBindingChange(): void {
  const nextKey = projectBindingPublishKey(currentProjectBinding);
  if (nextKey === publishedProjectBindingKey) {
    // The same tab with fresher fields.
    if (nextKey !== null) publishedProjectBinding = currentProjectBinding;
    return;
  }
  publishedProjectBindingKey = nextKey;
  publishedProjectBinding = currentProjectBinding;
  // A listener that rebinds re-enters this; the loop below drains to the final
  // state rather than nesting fan-outs, so listeners see each binding once and
  // in order.
  if (publishingProjectBindingChange) return;
  publishingProjectBindingChange = true;
  try {
    let publishedKey: string | null | undefined;
    while (publishedKey !== publishedProjectBindingKey) {
      publishedKey = publishedProjectBindingKey;
      const binding = currentProjectBinding;
      // The read caches are per copy: the new binding reads its own entries.
      noteProjectBindingMoved();
      for (const callback of [...projectBindingChangedCallbacks]) {
        try {
          callback(binding);
        } catch (error) {
          console.warn(
            "[preload] project binding listener failed",
            error instanceof Error ? error.message : String(error),
          );
        }
      }
    }
  } finally {
    publishingProjectBindingChange = false;
  }
}

function rememberProjectBinding(
  binding: OpenProjectBinding | null,
  options: { publish?: boolean } = {},
): void {
  const previousKey = currentProjectBinding?.key ?? null;
  const nextKey = binding?.key ?? null;
  projectBindingVersion += 1;
  currentProjectBinding = binding;
  if (binding) lastProjectRuntimeBindingKind = binding.kind;
  if (previousKey !== nextKey) {
    projectBindingGeneration += 1;
    resetRemoteRuntimeEventDedup(nextKey);
    clearPendingRemoteRuntimeEventPoll();
  }
  if (binding) {
    ensureRemoteRuntimeEventPump();
  }
  if (options.publish !== false) publishProjectBindingChange();
}

/**
 * Detach the current binding at the start of a project transition.
 *
 * Records the kind we are LEAVING before nulling, so `isRemoteProjectRuntimeContext`
 * answers for this transition rather than for whatever project was bound last.
 * Detaching from nothing (a projectless/machine-tab window) clears the value:
 * there is no remote runtime to protect, so chat reads must fall through to the
 * local service.
 *
 * Deliberately unpublished: this null is an in-flight state, not a binding the
 * window settled on. Publishing it would drop the renderer to "no project" for
 * the length of every open/switch — and put it straight back when the open was
 * cancelled. The settled binding is published by whatever ends the transition
 * (main's push, or the restore below, which is a no-op when nothing changed).
 */
function detachProjectBindingForTransition(): void {
  lastProjectRuntimeBindingKind = currentProjectBinding?.kind ?? null;
  rememberProjectBinding(null, { publish: false });
}

function localProjectBindingForRoot(rootPath: string): OpenProjectBinding {
  const trimmed = rootPath.trim();
  if (!trimmed) {
    throw new Error("Project root path is required.");
  }
  const displayName = trimmed.split(/[\\/]/).filter(Boolean).pop() ?? trimmed;
  return {
    kind: "local",
    key: `local:${trimmed}`,
    rootPath: trimmed,
    displayName,
  };
}

async function refreshProjectBinding(): Promise<OpenProjectBinding | null> {
  if (projectBindingRefreshPromise) return projectBindingRefreshPromise;
  const refreshVersion = projectBindingVersion;
  projectBindingRefreshPromise = ipcRenderer
    .invoke(IPC.appGetWindowSession)
    .then((session: { binding?: OpenProjectBinding | null } | null) => {
      const binding = session?.binding ?? null;
      if (projectBindingVersion !== refreshVersion) return currentProjectBinding;
      // The front tab's open failed: main still names the copy before it,
      // which is not this window's (the failed front, `windowBindingChanges`),
      // nor is a copy main bound for an open the window abandoned.
      if (windowBindingChanges.failedFrontKey() != null || windowBindingChanges.isAbandonedBinding(binding)) return currentProjectBinding;
      // A switch to a folder on this computer names its target here before
      // main binds the window, and main's answer until then is the binding
      // from before the switch (none, at launch). Adopting it would publish
      // that old binding and take the window off the folder it is opening
      // (the launch's saved Work view went to Home). This read still goes to
      // the project main has open, when there is one; the switch publishes its
      // settled binding when it ends, on success and on failure.
      if (projectRuntimeTransitionDepth > 0 && currentProjectBinding?.kind === "local") {
        return binding ?? currentProjectBinding;
      }
      rememberProjectBinding(binding);
      return binding;
    })
    .finally(() => {
      projectBindingRefreshPromise = null;
    });
  return projectBindingRefreshPromise;
}

async function getRemoteProjectBinding(options?: { fresh?: boolean }): Promise<Extract<
  OpenProjectBinding,
  { kind: "remote" }
> | null> {
  const binding = await getProjectRuntimeBinding(options);
  return binding?.kind === "remote" ? binding : null;
}

async function getLocalProjectBinding(options?: { fresh?: boolean }): Promise<Extract<
  OpenProjectBinding,
  { kind: "local" }
> | null> {
  const binding = await getProjectRuntimeBinding(options);
  return binding?.kind === "local" ? binding : null;
}

async function getProjectRuntimeBinding(options?: { fresh?: boolean }): Promise<OpenProjectBinding | null> {
  if (!options?.fresh && currentProjectBinding) return currentProjectBinding;
  return refreshProjectBinding();
}

/**
 * Synchronous, transition-safe answer to "is the project runtime this window
 * talks to a REMOTE one?".
 *
 * Unlike `getRemoteProjectBinding()` this never refreshes and never awaits, so
 * it stays valid inside the window where a project switch has intentionally
 * nulled `currentProjectBinding`. Three signals, in precedence order:
 *  1. A live binding answers for itself.
 *  2. A remote `openProject` in flight means we are switching TO a remote
 *     runtime (that path nulls the binding for the whole open).
 *  3. Otherwise, only while a transition is in flight, fall back to the kind of
 *     the binding we were attached to when the switch began.
 */
function isRemoteProjectRuntimeContext(): boolean {
  if (currentProjectBinding) return currentProjectBinding.kind === "remote";
  if (windowBindingChanges.activeRemoteOpen() !== null) return true;
  return (
    projectRuntimeTransitionDepth > 0 &&
    lastProjectRuntimeBindingKind === "remote"
  );
}

function normalizePathForContainment(value: string): string {
  const trimmed = value.trim().replace(/\\/g, "/").replace(/\/+$/, "");
  return trimmed || "/";
}

function isAbsoluteOrHomePath(value: string): boolean {
  const trimmed = value.trim();
  return (
    trimmed.startsWith("/") ||
    trimmed.startsWith("~/") ||
    /^[A-Za-z]:[\\/]/.test(trimmed)
  );
}

async function assertNotRemoteProjectPathAction(
  action: string,
  paths: Array<string | null | undefined>,
  pin?: OpenProjectBinding | null,
): Promise<void> {
  // A pin says where the path is: this computer, or a machine that refuses.
  if (pin) return assertPinIsThisComputer(pin, action);
  noteDefaultMachineRoute("app", action, `app.path:${action}`);
  const binding = await getProjectRuntimeBinding();
  if (binding?.kind !== "remote") return;
  const remoteRoot = normalizePathForContainment(binding.rootPath);
  const hasRemotePath = paths.some((value) => {
    const pathValue = value?.trim();
    if (!pathValue) return false;
    if (!isAbsoluteOrHomePath(pathValue)) return true;
    const normalized = normalizePathForContainment(pathValue);
    return normalized === remoteRoot || normalized.startsWith(`${remoteRoot}/`);
  });
  if (!hasRemotePath) return;
  throw new Error(
    `${action} is only available for local desktop paths, not remote project paths.`,
  );
}

async function assertLocalProjectHostAction(action: string): Promise<void> {
  const binding = await getProjectRuntimeBinding();
  if (binding?.kind !== "remote") return;
  throw new Error(`${action} is only available on the local project host.`);
}

async function callRemoteProjectActionIfBound<T>(
  domain: string,
  action: string,
  request: Omit<RemoteRuntimeActionRequest, "domain" | "action"> = {},
  options?: { freshBinding?: boolean },
): Promise<{ handled: true; result: T } | { handled: false }> {
  noteDefaultMachineRoute(domain, action);
  assertWritesAllowedDuringProjectSwitch(domain, action);
  const guardBinding = guardsProjectBinding(domain, action);
  const checkBeforeBind = captureProjectBinding(guardBinding && Boolean(currentProjectBinding));
  const binding = await getRemoteProjectBinding(options?.freshBinding ? { fresh: true } : undefined);
  checkBeforeBind();
  if (!binding) return { handled: false };
  const checkAfterInvoke = captureProjectBinding(guardBinding);
  const response = await remoteTargetGate.invoke<RemoteRuntimeActionResult>(IPC.remoteRuntimeCallAction, binding.targetId, {
    id: binding.targetId,
    projectId: binding.projectId,
    request: { domain, action, ...request },
  });
  checkAfterInvoke();
  return { handled: true, result: response.result as T };
}

// --- ADE Cloud reads (impl-renderer-core) ---------------------------------
// A project tab bound to ADE Cloud, and a lane pin of a cloud computer that is
// asleep or deleted, read from the account and from GitHub
// (`shared/adeCloud/accountReader.ts`). Such a read never reaches main's
// machine connections, so it never dials or wakes a computer. Every other
// call for ADE Cloud as a machine is refused with a sentence; a lane's own
// pin still reaches the lane's computer.

const adeCloudAccountReader = createAdeCloudAccountReader({
  cloud: () => ({
    projectOverview: (origin: string) => ipcRenderer.invoke(IPC.adeCloudProjectOverview, { origin }),
    gitSummary: (machineKey: string, laneId: string) => ipcRenderer.invoke(IPC.adeCloudGitSummary, { machineKey, laneId }),
  }) as ReturnType<AdeCloudAccountReaderDeps["cloud"]>,
  github: () => ((request, options) => ipcRenderer.invoke(IPC.githubDirectRequest, request, options ?? {})) as ReturnType<AdeCloudAccountReaderDeps["github"]>,
  accountCall: () => ((call) => ipcRenderer.invoke(IPC.adeCloudAccountCall, call)) as AdeCloudAccountCallFn,
});

/**
 * The connections of resting ADE Cloud computers (the renderer's
 * `machineIsCloudResting`), by target id. Their lanes' file and Git reads go
 * to the account, so a read never dials or wakes the computer.
 */
const restingCloudTargets = new Map<string, { machineKey: string; origin: string | null }>();
const MAX_RESTING_CLOUD_TARGETS = 200;

/** The repository address of each account-answered pin a call named, by `targetId\0projectId`. */
const adeCloudPinOrigins = new Map<string, string | null>();

function rememberAdeCloudPin(pin: OpenProjectBinding | null | undefined): void {
  if (pin?.kind !== "remote" || (!isAccountAnsweredPin(pin) && !restingCloudTargets.has(pin.targetId))) return;
  adeCloudPinOrigins.set(`${pin.targetId}\0${pin.projectId}`, pin.gitOriginUrl ?? null);
  while (adeCloudPinOrigins.size > 200) adeCloudPinOrigins.delete(adeCloudPinOrigins.keys().next().value as string);
}

function adeCloudOriginFor(targetId: string, projectId: string): string | null {
  const known = adeCloudPinOrigins.get(`${targetId}\0${projectId}`);
  if (known) return known;
  const resting = restingCloudTargets.get(targetId)?.origin;
  if (resting) return resting;
  if (known !== undefined) return known;
  const bound = currentProjectBinding;
  return bound?.kind === "remote" && bound.targetId === targetId && bound.projectId === projectId ? bound.gitOriginUrl ?? null : null;
}

function adeCloudRefusal(): Error {
  return markExpected(new Error(ADE_CLOUD_NEEDS_LANE_SENTENCE), "user");
}

/** Listing reads a resting connection still asks its computer for: the account has no list of its own for them. */
const RESTING_CONNECTION_OWN_READS = new Set(["lane.list", "session.list", "chat.listSessions"]);

/**
 * The machine gate, with ADE Cloud reads answered here. For ADE Cloud as a
 * machine, every call is answered or refused here. For a resting cloud
 * computer's lane pin (`cloud-saved:`, or the connection of a computer that
 * rests now), only the reads the account answers stay here; the rest go to
 * main as before (a send there wakes the computer).
 */
function withAdeCloudAccountReads(gate: RemoteTargetGate): RemoteTargetGate {
  return {
    async invoke<T>(channel: string, targetId: string, payload: Record<string, unknown>): Promise<T> {
      const tabOnAdeCloud = isAdeCloudTargetId(targetId);
      const savedKey = tabOnAdeCloud ? null : savedChatsMachineKey(targetId);
      const restingConnection = tabOnAdeCloud || savedKey ? null : restingCloudTargets.get(targetId) ?? null;
      const restingPin = savedKey != null || restingConnection != null;
      if (!tabOnAdeCloud && !restingPin) return gate.invoke<T>(channel, targetId, payload);
      if (channel === IPC.remoteRuntimeCallAction) {
        const projectId = typeof payload.projectId === "string" ? payload.projectId : "";
        const request = (payload.request ?? {}) as { domain?: string; action?: string; args?: unknown; arg?: unknown };
        if (restingConnection && RESTING_CONNECTION_OWN_READS.has(`${String(request.domain ?? "")}.${String(request.action ?? "")}`)) {
          return gate.invoke<T>(channel, targetId, payload);
        }
        const answer = await adeCloudAccountReader.answer(
          { origin: adeCloudOriginFor(targetId, projectId), machineKey: savedKey ?? restingConnection?.machineKey ?? null },
          { domain: String(request.domain ?? ""), action: String(request.action ?? ""), args: request.args, arg: request.arg },
        );
        if (answer.handled) {
          return { domain: request.domain, action: request.action, result: answer.result, statusHints: {} } as T;
        }
      }
      if (restingPin) return gate.invoke<T>(channel, targetId, payload);
      throw adeCloudRefusal();
    },
    // ADE Cloud as a machine has no connection: its event pumps park.
    isDisconnected: (targetId) => (isAdeCloudTargetId(targetId) ? Promise.resolve(true) : gate.isDisconnected(targetId)),
    isOffline: (targetId) => (isAdeCloudTargetId(targetId) ? Promise.resolve(true) : gate.isOffline(targetId)),
  };
}

/** `window.ade.adeCloud`: the account calls of ADE with no computer (`adeCloudReadIpc.ts`). */
const adeCloudBridge: AdeCloudBridge = {
  chatMessages: (address) => ipcRenderer.invoke(IPC.adeCloudChatMessages, address),
  cancelChatMessage: (address) => ipcRenderer.invoke(IPC.adeCloudChatMessageCancel, address),
  projectOverview: (args) => ipcRenderer.invoke(IPC.adeCloudProjectOverview, args),
  savedSessions: (args) => ipcRenderer.invoke(IPC.adeCloudSavedSessions, args),
  accountCall: ((call) => ipcRenderer.invoke(IPC.adeCloudAccountCall, call)) as AdeCloudAccountCallFn,
  setRestingTargets: (targets) => {
    restingCloudTargets.clear();
    for (const target of Array.isArray(targets) ? targets : []) {
      if (restingCloudTargets.size >= MAX_RESTING_CLOUD_TARGETS) break;
      const targetId = typeof target?.targetId === "string" ? target.targetId.trim() : "";
      const machineKey = typeof target?.machineKey === "string" ? target.machineKey.trim() : "";
      // ADE Cloud as a machine and `cloud-saved:` slices already read from the account.
      if (!targetId || !machineKey || isAdeCloudTargetId(targetId) || savedChatsMachineKey(targetId) != null) continue;
      const origin = typeof target.origin === "string" && target.origin.trim() ? target.origin.trim().slice(0, 500) : null;
      restingCloudTargets.set(targetId, { machineKey: machineKey.slice(0, 200), origin });
    }
  },
};
// --- end ADE Cloud reads -------------------------------------------------

const remoteTargetGate = withAdeCloudAccountReads(createRemoteTargetGate({
  ipcRenderer,
  onReconnected: (targetId) => {
    // The event pump parked while the bound machine was disconnected picks up
    // where it stopped.
    const binding = currentProjectBinding;
    if (binding?.kind === "remote" && binding.targetId === targetId) {
      resumeRemoteRuntimeEventPollAfterReconnect();
    }
  },
  // The pinned pumps parked while the machine was offline poll again at once.
  onBackOnline: (targetId) => pinnedRuntimeEvents.resumePinnedRuntimeEventPumps(targetId),
}));

function isValidPreviewTargetPort(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= 65_535;
}

/**
 * De-dupe of concurrent loopback-forward requests per (machine, remote port).
 *
 * Only the IN-FLIGHT request is shared. The resolved forward used to be
 * memoized for the life of the window, and that cache had no invalidation: a
 * forward's local listener does not outlive its transport (the paired
 * `SyncPortForwardClient` disposes on close; SSH forwards are closed by the
 * pool), so after a disconnect the next navigation was handed a dead port and
 * the page failed with `ERR_CONNECTION_REFUSED`. Worse, the OS re-assigns those
 * ephemeral ports, so a cached entry could name a port some unrelated local
 * server had since taken — a local page rendered under a remote origin badge.
 *
 * Asking main every time is the validation: `RemoteConnectionPool
 * .ensurePortForward` answers from its own map in constant time and rebuilds a
 * listener that is no longer listening, so the answer is always live. What is
 * still worth keeping is the concurrency win the original cache also bought —
 * two navigations to the same port share one request instead of racing to
 * create two forwards.
 */
const remoteLoopbackForwards = new Map<string, Promise<RemoteRuntimePortForward>>();

/**
 * Main says this machine's forwards are gone (disconnect, or the transport
 * dropped). Any request still in flight was issued against the connection that
 * just died, so it must not be handed to a later caller.
 */
function forgetRemoteLoopbackForwards(targetId: string): void {
  const prefix = `${targetId}:`;
  for (const key of [...remoteLoopbackForwards.keys()]) {
    if (key.startsWith(prefix)) remoteLoopbackForwards.delete(key);
  }
}

ipcRenderer.on(IPC.remoteRuntimePortForwardsInvalidated, (_event, payload) => {
  const targetId = typeof (payload as { targetId?: unknown } | null)?.targetId === "string"
    ? (payload as { targetId: string }).targetId.trim()
    : "";
  if (targetId) forgetRemoteLoopbackForwards(targetId);
});

/**
 * Which remote port each local forward address this window was handed stands
 * for, keyed `${targetId}|${localHost}:${localPort}`: only that exact address
 * (the forward's own host and port) is ever read as the port behind it, never
 * another loopback spelling of the same port, which on the other machine is
 * its own server.
 *
 * A tab on a forward loads `http://127.0.0.1:<ephemeral>`. Whenever that raw
 * address reaches a person (the panel that knew the mapping remounted, or the
 * address was copied), pressing Enter on it asked the other machine for its
 * port `<ephemeral>`, where nothing listens ("Nothing is answering on
 * localhost:52517"). With this, an address on one of our own forwards is read
 * as the port behind it. It is never used to load anything: the forward is
 * asked for again, by remote port, every time (see `remoteLoopbackForwards`).
 * Kept after a forward is invalidated on purpose: "52517 was windows' 5173" is
 * still the right reading of an address that names it. Bounded, oldest first.
 */
const remoteLoopbackRemotePortByLocalPort = new Map<string, number>();
const REMOTE_LOOPBACK_REVERSE_LIMIT = 256;

function rememberRemoteLoopbackForward(targetId: string, forward: RemoteRuntimePortForward, remotePort: number): void {
  if (!Number.isInteger(forward.localPort) || forward.localPort <= 0) return;
  const key = remoteLoopbackForwardKey(targetId, forward.localHost, forward.localPort);
  remoteLoopbackRemotePortByLocalPort.delete(key);
  remoteLoopbackRemotePortByLocalPort.set(key, remotePort);
  if (remoteLoopbackRemotePortByLocalPort.size > REMOTE_LOOPBACK_REVERSE_LIMIT) {
    const oldest = remoteLoopbackRemotePortByLocalPort.keys().next().value;
    if (oldest !== undefined) remoteLoopbackRemotePortByLocalPort.delete(oldest);
  }
}

function remoteLoopbackForwardKey(targetId: string, localHost: string, localPort: number): string {
  return `${targetId}|${localHost.trim().toLowerCase()}:${localPort}`;
}

/** The remote port behind exactly one of this window's forward addresses, else null. */
function remotePortForLocalForward(targetId: string, localHost: string, localPort: number): number | null {
  // Forwards listen on OS-assigned ports, all in the ephemeral range; a port a
  // person picked (3000, 5173) is never read as one of ours.
  if (localPort < EPHEMERAL_LOOPBACK_PORT_MIN) return null;
  return remoteLoopbackRemotePortByLocalPort.get(remoteLoopbackForwardKey(targetId, localHost, localPort)) ?? null;
}

function ensureRemoteLoopbackForward(
  binding: Extract<OpenProjectBinding, { kind: "remote" }>,
  remotePort: number,
  label: string,
): Promise<RemoteRuntimePortForward> {
  const key = `${binding.targetId}:${remotePort}`;
  const existing = remoteLoopbackForwards.get(key);
  if (existing) return existing;
  const pending = (ipcRenderer.invoke(IPC.remoteRuntimeEnsurePortForward, {
    id: binding.targetId,
    request: { remoteHost: "127.0.0.1", remotePort, label },
  }) as Promise<RemoteRuntimePortForward>).then((forward) => {
    rememberRemoteLoopbackForward(binding.targetId, forward, remotePort);
    return forward;
  }).finally(() => {
    // Settled either way, the entry stops being a de-dupe target: a failure
    // must not be cached (the machine may have been mid-reconnect), and a
    // success must not be reused, because only main can say whether the
    // listener is still there.
    if (remoteLoopbackForwards.get(key) === pending) remoteLoopbackForwards.delete(key);
  });
  remoteLoopbackForwards.set(key, pending);
  return pending;
}

type RemoteBinding = Extract<OpenProjectBinding, { kind: "remote" }>;

/** The tunnel a forward stands for: the remote address asked for, and where it listens here. */
function remoteLoopbackTunnel(
  binding: RemoteBinding,
  remote: { url: URL; port: number },
  local: { host: string; port: number },
): RemoteLoopbackTunnel {
  return {
    machineKey: binding.targetId,
    machineLabel: machineNameForBinding(binding),
    remotePort: remote.port,
    remoteOrigin: loopbackOriginLabel(remote.url),
    localPort: local.port,
    localOrigin: `${remote.url.protocol}//${local.host}:${local.port}`,
  };
}

/**
 * A loopback URL, read as the remote address it names. An address on one of
 * this window's own forwards names the remote port behind it
 * (`remotePortForLocalForward`); any other loopback URL names itself.
 */
function remoteLoopbackTarget(
  binding: RemoteBinding,
  url: string,
): { text: string; parsed: { url: URL; port: number }; ownForward: { host: string; port: number } | null } | null {
  const parsed = parseLoopbackUrl(url);
  if (!parsed) return null;
  const behind = remotePortForLocalForward(binding.targetId, parsed.url.hostname, parsed.port);
  if (behind == null) return { text: url, parsed, ownForward: null };
  const text = rewriteUrlHostPort(url, "localhost", behind);
  const remote = parseLoopbackUrl(text);
  return remote ? { text, parsed: remote, ownForward: { host: parsed.url.hostname, port: parsed.port } } : null;
}

/**
 * Rewrite one loopback URL onto a forward to the pinned machine.
 *
 * Returns the URL to actually load plus the tunnel it went through, so the
 * caller can keep showing the remote origin the human asked for. A non-loopback
 * URL is reachable from either machine and comes back untouched with
 * `forward: null`.
 */
async function localizeRemoteLoopbackUrl(
  binding: RemoteBinding,
  url: string | null | undefined,
): Promise<LocalizedRemoteUrl> {
  const raw = (url ?? "").trim();
  const target = remoteLoopbackTarget(binding, raw);
  if (!target) return { url: raw, forward: null };
  const forward = await ensureRemoteLoopbackForward(
    binding,
    target.parsed.port,
    `${binding.displayName}:browser:${target.parsed.port}`,
  );
  return {
    url: rewriteUrlHostPort(target.text, forward.localHost, forward.localPort),
    forward: remoteLoopbackTunnel(binding, target.parsed, { host: forward.localHost, port: forward.localPort }),
  };
}

/**
 * The tunnel a tab already on one of this window's forwards is showing, or
 * null when the address is none of ours. Makes no forward and loads nothing.
 */
function describeOwnRemoteLoopbackForward(binding: RemoteBinding, url: string | null | undefined): RemoteLoopbackTunnel | null {
  const target = remoteLoopbackTarget(binding, (url ?? "").trim());
  if (!target?.ownForward) return null;
  return remoteLoopbackTunnel(binding, target.parsed, target.ownForward);
}

async function localizeRemoteLanePreviewInfo(
  binding: Extract<OpenProjectBinding, { kind: "remote" }>,
  info: LanePreviewInfo | null,
): Promise<LanePreviewInfo | null> {
  if (!info) return null;
  if (!isValidPreviewTargetPort(info.targetPort)) return info;
  const forward = await ensureRemoteLoopbackForward(
    binding,
    info.targetPort,
    `${binding.displayName}:${info.laneId}`,
  );
  return {
    ...info,
    hostname: forward.localHost,
    previewUrl: forward.localUrl,
    proxyPort: forward.localPort,
    active: true,
  };
}

async function callLocalProjectActionIfBound<T>(
  domain: string,
  action: string,
  request: Omit<RemoteRuntimeActionRequest, "domain" | "action"> = {},
  options?: { freshBinding?: boolean },
): Promise<{ handled: true; result: T } | { handled: false }> {
  noteDefaultMachineRoute(domain, action);
  assertWritesAllowedDuringProjectSwitch(domain, action);
  const guardBinding = guardsProjectBinding(domain, action);
  const checkBeforeBind = captureProjectBinding(guardBinding && Boolean(currentProjectBinding));
  const binding = await getLocalProjectBinding(options?.freshBinding ? { fresh: true } : undefined);
  checkBeforeBind();
  if (!binding) return { handled: false };
  const checkAfterInvoke = captureProjectBinding(guardBinding);
  const response = (await ipcRenderer.invoke(IPC.localRuntimeCallAction, {
    rootPath: binding.rootPath,
    request: { domain, action, ...request },
  })) as RemoteRuntimeActionResult;
  checkAfterInvoke();
  return { handled: true, result: response.result as T };
}

async function callLocalProjectActionStrictIfBound<T>(
  domain: string,
  action: string,
  request: Omit<RemoteRuntimeActionRequest, "domain" | "action"> = {},
): Promise<{ handled: true; result: T } | { handled: false }> {
  noteDefaultMachineRoute(domain, action);
  assertWritesAllowedDuringProjectSwitch(domain, action);
  const checkBeforeBind = captureProjectBinding(Boolean(currentProjectBinding));
  const binding = await getLocalProjectBinding();
  checkBeforeBind();
  if (!binding) return { handled: false };
  const checkAfterInvoke = captureProjectBinding();
  const response = (await ipcRenderer.invoke(IPC.localRuntimeCallAction, {
    rootPath: binding.rootPath,
    request: { domain, action, ...request },
  })) as RemoteRuntimeActionResult;
  checkAfterInvoke();
  return { handled: true, result: response.result as T };
}

// Chat reads that must answer from the chat's own machine. Falling through to
// this window's IPC during a project switch would read the process-global
// database (private drafts, thread comments, a realtime session) of whatever
// machine the window happens to be, so they wait for the switch instead.
const CHAT_HOST_READS = new Set<string>([
  "listDrafts",
  "getDraft",
  "listThreadComments",
  "getCodexRealtimeState",
  // Mod UI is live state of a Claude process on the chat's host; this window's
  // own process has none.
  "getClaudePluginUi",
  // So are a Copilot chat's open shell password prompts.
  "getCopilotShellAuthPrompts",
]);

// Live model inventories (OpenCode, ollama, LM Studio, cursor-agent) are facts
// about one machine. Falling through to Electron during a project-tab switch
// answers with the window process's registry, not that machine's OpenCode.
const MACHINE_INVENTORY_CHAT_ACTIONS = new Set<string>([
  "modelCatalog",
  "getAvailableModels",
  "getLaunchDefaults",
]);

/**
 * Whether a runtime action's result belongs to the project the window was
 * bound to when it started. Machine inventories (the model catalog) belong to
 * the machine, so a project switch does not make them stale.
 */
function guardsProjectBinding(domain: string, action: string): boolean {
  return !(domain === "chat" && MACHINE_INVENTORY_CHAT_ACTIONS.has(action));
}

const MUTATING_SYNC_METHODS = new Set([
  "sync.connectToBrain",
  "sync.disconnectFromBrain",
  "sync.forgetDevice",
  "sync.transferBrainToLocal",
  "sync.setPin",
  "sync.generatePin",
  "sync.clearPin",
  "sync.setRuntimeName",
  "sync.clearRuntimeName",
  "sync.updateLocalDevice",
  "sync.setActiveLanePresence",
  "modelPicker.setFavorites",
  "modelPicker.toggleFavorite",
  "modelPicker.pushRecent",
]);

/** "Project is switching", finished with what the caller was doing. */
function projectSwitchingError(doing: string): Error {
  return new Error(`Project is switching. Wait for the current project to finish loading before ${doing}.`);
}

/** Captures the binding generation now; the returned check throws if the window switched projects since. */
function captureProjectBinding(enabled = true): () => void {
  const captured = enabled ? projectBindingGeneration : null;
  return () => {
    if (captured != null && captured !== projectBindingGeneration) throw projectSwitchingError("using this result");
  };
}

const MAX_REMOTE_PROJECT_OPEN_REBIND_ATTEMPTS = 5;

/**
 * Whether a runtime action may change project state, from the table each action
 * declares itself in. An action the table does not know is treated as a write:
 * refusing a read during a switch is a visible error, while letting a write
 * through can land it on the wrong project.
 */
function isMutatingRuntimeAction(domain: string, action: string): boolean {
  return adeActionAccess(domain, action) !== "read";
}

/** Refuse a write to the active binding while a project switch is in flight. */
function assertWritesAllowedDuringProjectSwitch(domain: string, action: string): void {
  if (projectRuntimeTransitionDepth > 0 && isMutatingRuntimeAction(domain, action)) {
    throw projectSwitchingError(domain === "chat" ? "sending chat messages" : "changing project state");
  }
}

async function waitForRemoteProjectOpenIfActive(): Promise<boolean> {
  const active = windowBindingChanges.activeRemoteOpen();
  if (!active?.promise) return false;
  try {
    await active.promise;
  } catch {
    return false;
  }
  return !windowBindingChanges.isActiveRemoteOpen(active.generation);
}

async function callProjectRuntimeActionIfBound<T>(
  domain: string,
  action: string,
  request: Omit<RemoteRuntimeActionRequest, "domain" | "action"> = {},
): Promise<{ handled: true; result: T } | { handled: false }> {
  const checkBinding = captureProjectBinding(
    Boolean(currentProjectBinding) && guardsProjectBinding(domain, action),
  );
  const freshBinding = domain === "chat";
  assertWritesAllowedDuringProjectSwitch(domain, action);
  const mutating = isMutatingRuntimeAction(domain, action);
  if (freshBinding && CHAT_HOST_READS.has(action)) {
    await waitForProjectRuntimeTransitionToSettle();
  }
  // During a project transition, let read-only chat calls fall through to
  // their IPC fallback instead of binding to a possibly-stale runtime.
  // Model catalogs must not: Electron's in-process registry is not the
  // selected machine's OpenCode inventory.
  if (
    freshBinding
    && !mutating
    && projectRuntimeTransitionDepth > 0
    && !MACHINE_INVENTORY_CHAT_ACTIONS.has(action)
  ) {
    return { handled: false };
  }
  let rebindAttempts = 0;
  while (
    windowBindingChanges.activeRemoteOpen() !== null &&
    !mutating &&
    await waitForRemoteProjectOpenIfActive()
  ) {
    rebindAttempts += 1;
    if (rebindAttempts >= MAX_REMOTE_PROJECT_OPEN_REBIND_ATTEMPTS) {
      throw projectSwitchingError("reading project state");
    }
  }
  checkBinding();
  const remote = await callRemoteProjectActionIfBound<T>(
    domain,
    action,
    request,
    { freshBinding },
  );
  checkBinding();
  if (remote.handled) return remote;
  return callLocalProjectActionIfBound<T>(domain, action, request, { freshBinding });
}

function linearAgentUnavailable(): Promise<never> {
  return Promise.reject(new Error(`Open a project in ${BRAND.NAME} to use the Linear agent.`));
}

async function callProjectRuntimeActionOr<T>(
  domain: string,
  action: string,
  request: Omit<RemoteRuntimeActionRequest, "domain" | "action">,
  local: () => Promise<T>,
): Promise<T> {
  const runtime = await callProjectRuntimeActionIfBound<T>(
    domain,
    action,
    request,
  );
  return runtime.handled ? runtime.result : local();
}

async function callProjectRuntimeActionStrictOr<T>(
  domain: string,
  action: string,
  request: Omit<RemoteRuntimeActionRequest, "domain" | "action">,
  local: () => Promise<T>,
): Promise<T> {
  const remote = await callRemoteProjectActionIfBound<T>(domain, action, request);
  if (remote.handled) return remote.result;
  const localRuntime = await callLocalProjectActionStrictIfBound<T>(domain, action, request);
  return localRuntime.handled ? localRuntime.result : local();
}

declare const __ADE_RELEASE_BUILD__: boolean | undefined;

/** The tripwire below runs in development builds only (`tsup.config.ts`). */
const DEFAULT_MACHINE_ROUTE_TRIPWIRE = !(typeof __ADE_RELEASE_BUILD__ === "boolean" && __ADE_RELEASE_BUILD__);
const defaultMachineRoutesNoted = new Set<string>();

/**
 * Dev diagnostic while calls move to explicit machine addresses: a call that
 * named no machine, so it went to the copy this window is bound to. It logs
 * `renderer.default_machine_route` once per method per window to the main log.
 * It is not a test seam; no test reads it. It goes with the bound helpers.
 */
function noteDefaultMachineRoute(domain: string, action: string, method = `${domain}.${action}`): void {
  if (!DEFAULT_MACHINE_ROUTE_TRIPWIRE || defaultMachineRoutesNoted.has(method)) return;
  defaultMachineRoutesNoted.add(method);
  try {
    ipcRenderer.send(IPC.appLogDebugEvent, { event: "default_machine_route", payload: { method } });
  } catch {
    // A diagnostic never breaks the call it describes.
  }
}

/**
 * Whether `pin` names the copy this window is bound to. Such a pin must get
 * what no pin got (same result, same IPC count, same speed). The pinned call
 * reaches the same runtime through the same main handler, with no binding
 * refresh before a chat read and without the switch guard, which an explicit
 * pin does not need. Only the bound read caches and the active event stream
 * need this check, so a pinned read or listener shares them.
 */
function isBoundCopyPin(pin: OpenProjectBinding | null | undefined): pin is OpenProjectBinding {
  return Boolean(pin && currentProjectBinding && pin.key === currentProjectBinding.key);
}

/**
 * A lane call that main answers on this computer: a local pin adds its
 * project's root, so main looks the lane up in that project and not in the
 * window's. Main accepts only a project root it knows.
 */
function withLocalPinRoot<T extends object>(
  args: T,
  pin: OpenProjectBinding | null | undefined,
): T | (T & { rootPath: string }) {
  return pin?.kind === "local" && pin.rootPath ? { ...args, rootPath: pin.rootPath } : args;
}

/** Whether this Mac offers AutoFill → Passwords on a native menu (the cards' key button). */
// `getSystemVersion` is Electron's; a preload loaded by plain Node (tests) has none.
const supportsAppleAutofillMenu = typeof process.getSystemVersion === "function"
  && supportsMacPasswordAutofill(process.platform, process.getSystemVersion());

/**
 * The fetch of a cached read made through a pin that names the bound copy:
 * the read shares the bound cache entry, and the request goes by its pin.
 */
function boundCopyCacheLoad<T>(
  pin: OpenProjectBinding | null | undefined,
  domain: string,
  action: string,
  request: Omit<RemoteRuntimeActionRequest, "domain" | "action"> = {},
): ShortIpcCacheGetOptions<T> | undefined {
  return pin ? { load: () => callPinnedRuntimeAction<T>(pin, domain, action, request) } : undefined;
}

// Route a runtime action to an EXPLICIT project binding, bypassing the mutable
// module-level `currentProjectBinding` and the project-transition guard. The
// target runtime is addressed directly by id/projectId (remote) or rootPath
// (local), exactly as the bound helpers do — the only difference is the binding
// is supplied by the caller instead of resolved from global state. Used to pin
// in-flight work (e.g. draft-launch rollback) to the project that started it so
// a concurrent project switch cannot misroute the call to the now-active
// project. Callers only pass a pin for explicitly-targeted, intentional work,
// so the transition guard (which protects the ambiguous *active* binding) does
// not apply.
async function callPinnedRuntimeAction<T>(
  pin: OpenProjectBinding,
  domain: string,
  action: string,
  request: Omit<RemoteRuntimeActionRequest, "domain" | "action"> = {},
): Promise<T> {
  if (pin.kind === "remote") {
    rememberAdeCloudPin(pin);
    const response = await remoteTargetGate.invoke<RemoteRuntimeActionResult>(IPC.remoteRuntimeCallAction, pin.targetId, {
      id: pin.targetId,
      projectId: pin.projectId,
      // A pin from a saved chat can carry an id the machine doesn't list.
      projectRootPath: pin.rootPath || null,
      request: { domain, action, ...request },
    });
    return response.result as T;
  }
  const response = (await ipcRenderer.invoke(IPC.localRuntimeCallAction, {
    rootPath: pin.rootPath,
    request: { domain, action, ...request },
  })) as RemoteRuntimeActionResult;
  return response.result as T;
}

/**
 * A Linear credential write, then the connection status it produced, both on
 * one machine: the pinned one, else the tab's bound runtime. With no runtime,
 * the local IPC handler does both and returns the status itself.
 */
async function writeLinearCredentialThenStatus(
  pin: OpenProjectBinding | null | undefined,
  action: "setToken" | "clearToken",
  request: Omit<RemoteRuntimeActionRequest, "domain" | "action">,
  ipcFallback: () => Promise<LinearConnectionStatus>,
): Promise<LinearConnectionStatus> {
  if (pin) {
    await callPinnedRuntimeAction<void>(pin, "linear_credentials", action, request);
    return callPinnedRuntimeAction<LinearConnectionStatus>(pin, "linear_issue_tracker", "getConnectionStatus");
  }
  const runtime = await callProjectRuntimeActionIfBound<void>("linear_credentials", action, request);
  if (!runtime.handled) return ipcFallback();
  return callProjectRuntimeActionOr("linear_issue_tracker", "getConnectionStatus", {}, ipcFallback);
}

// Per-session runtime routing: a chat, CLI, or shell inherits its machine from
// its lane, so a session on another machine carries an explicit pin and must
// reach THAT runtime without rebinding this window's project tab. Without a pin
// the call uses the active bound runtime and the existing local IPC fallback.
/** The `chat` runtime action for each goal op. */
const GOAL_RUNTIME_ACTION = {
  set: "setGoal",
  edit: "editGoal",
  pause: "pauseGoal",
  resume: "resumeGoal",
  clear: "clearGoal",
} as const satisfies Record<ChatGoalOp, string>;

/** One goal action on the chat's machine: the pin's, else the tab's runtime, else local IPC. */
async function controlChatGoal(
  op: ChatGoalOp,
  args: AgentChatGoalArgs,
  pin: OpenProjectBinding | null | undefined,
): Promise<ChatGoal | null> {
  agentChatSummaryCache.clear();
  const goal = await callPinnedOrBoundRuntimeActionOr<ChatGoal | null>(pin, "chat", GOAL_RUNTIME_ACTION[op], { args }, () =>
    ipcRenderer.invoke(IPC.agentChatGoalControl, { op, args }),
  );
  agentChatSummaryCache.clear();
  return goal;
}

function callPinnedOrBoundRuntimeActionOr<T>(
  pin: OpenProjectBinding | null | undefined,
  domain: string,
  action: string,
  request: Omit<RemoteRuntimeActionRequest, "domain" | "action">,
  local: () => Promise<T>,
): Promise<T> {
  if (pin) return callPinnedRuntimeAction<T>(pin, domain, action, request);
  return callProjectRuntimeActionOr<T>(domain, action, request, local);
}

/**
 * `callProjectRuntimeActionIfBound` for a member that takes a pin. A pin is
 * always handled on its machine. With no pin, the call keeps the bound route
 * and its IPC fallback for the caller.
 */
async function callPinnedOrBoundRuntimeActionIfBound<T>(
  pin: OpenProjectBinding | null | undefined,
  domain: string,
  action: string,
  request: Omit<RemoteRuntimeActionRequest, "domain" | "action"> = {},
): Promise<{ handled: true; result: T } | { handled: false }> {
  if (pin) return { handled: true, result: await callPinnedRuntimeAction<T>(pin, domain, action, request) };
  return callProjectRuntimeActionIfBound<T>(domain, action, request);
}

/**
 * A sync method on an explicit machine. It addresses the runtime as the bound
 * sync helpers do, but by the pin, so a project switch cannot misroute it.
 */
async function callPinnedRuntimeSync<T>(
  pin: OpenProjectBinding,
  method: string,
  params: Record<string, unknown> = {},
): Promise<T> {
  if (pin.kind === "remote") {
    return remoteTargetGate.invoke<T>(IPC.remoteRuntimeCallSync, pin.targetId, {
      id: pin.targetId,
      projectId: pin.projectId,
      method,
      params,
    });
  }
  return (await ipcRenderer.invoke(IPC.localRuntimeCallSync, {
    rootPath: pin.rootPath,
    method,
    params,
  })) as T;
}

/**
 * `callProjectRuntimeSyncOr` for a member that takes a pin. A pin on this
 * computer keeps the unpinned call's repair fallback: an isolated brain with
 * no sync service sends the call to main, which reaches this computer's sync
 * service. A pin on another machine has no such fallback.
 */
async function callPinnedOrBoundRuntimeSyncOr<T>(
  pin: OpenProjectBinding | null | undefined,
  method: string,
  params: Record<string, unknown>,
  local: () => Promise<T>,
): Promise<T> {
  if (!pin) return callProjectRuntimeSyncOr<T>(method, params, local);
  try {
    return await callPinnedRuntimeSync<T>(pin, method, params);
  } catch (error) {
    if (pin.kind === "remote" || !isSyncServiceUnavailableError(error)) throw error;
    return await local();
  }
}

/**
 * A path or folder action that only this computer can do (open it in Finder,
 * read its bytes, start an editor). A pin on another machine is refused with
 * the machine's name. A pin on this computer skips the old check of the tab's
 * binding, because the pin already says where the path is.
 */
function assertPinIsThisComputer(pin: OpenProjectBinding, what: string): void {
  if (pin.kind !== "remote") return;
  throw new Error(`${what} is on ${machineNameForBinding(pin)}. Open it from ${BRAND.NAME} on that computer.`);
}

/**
 * A lane share action on the lane's own machine: the pin, else the tab's
 * bound runtime. The shares live in that machine's brain; this Electron
 * process holds none, so with no runtime the call fails with a reason.
 */
function callLaneShareAction<T>(
  action: string,
  args: Record<string, unknown>,
  pin: OpenProjectBinding | null | undefined,
): Promise<T> {
  return callPinnedOrBoundRuntimeActionOr<T>(pin, "lane_share", action, { args }, async () => {
    throw new Error(`lane_share_no_runtime: Lane sharing needs the project's ${BRAND.NAME} brain. Open the project and try again.`);
  });
}

/**
 * The ADE Cloud iPhone (`cloud_phone`) on the chat's machine: the pin, else
 * the tab's bound runtime. There is no fallback: the phone's token lives in a
 * brain.
 */
function callCloudPhone<T>(action: string, args: Record<string, unknown>, pin: OpenProjectBinding | null | undefined): Promise<T> {
  return callPinnedOrBoundRuntimeActionOr<T>(pin, "cloud_phone", action, { args: { ...args } }, async () => {
    throw new Error(`The ${BRAND.CLOUD_NAME} iPhone needs this project's ${BRAND.NAME} brain. Open the project and try again.`);
  });
}

/**
 * The account's provider sign-ins (P5): the pinned machine, else the tab's
 * bound runtime, else this computer's brain with no project
 * (`providerLogins.call`), so Settings works in a window with no project.
 * A tab bound to ADE Cloud has no computer of its own to ask, and ADE Cloud
 * as a machine refuses every call; the account's sign-ins read the same from
 * every computer, so an unpinned call there goes to this computer's brain.
 */
async function callProviderLogins<T>(action: string, args: Record<string, unknown>, pin: OpenProjectBinding | null | undefined): Promise<T> {
  const thisComputer = () => ipcRenderer.invoke(IPC.providerLoginsCall, { action, args: { ...args } }) as Promise<T>;
  if (unpinnedProviderLoginsGoHere(pin)) return await thisComputer();
  return await callPinnedOrBoundRuntimeActionOr<T>(pin, "provider_logins", action, { args: { ...args } }, thisComputer);
}

/** An unpinned `provider_logins` call on a tab bound to ADE Cloud: this computer answers it (`callProviderLogins`). */
function unpinnedProviderLoginsGoHere(pin: OpenProjectBinding | null | undefined): boolean {
  return !pin && isAdeCloudBinding(currentProjectBinding);
}

/**
 * Passwords & Secrets is the account's vault, read and written on this
 * computer's own brain through main (`passwords.call`), whatever project tab
 * the window is on: it syncs to every other computer from here, and a secret
 * kept on this computer only lives here. Only summaries and person-only
 * writes cross this boundary: no method here returns a saved value, and
 * `resolveForFill` is never wired (the browser fills pages in main).
 */
function callPasswords<T>(action: string, args: Record<string, unknown> = {}): Promise<T> {
  return ipcRenderer.invoke(IPC.passwordsCall, { action, args: { ...args } }) as Promise<T>;
}

/**
 * The lane machine's dev servers. The runtime's list is the source; this
 * Electron process's own registry is added only when the lane is on this
 * computer, because it describes this computer's terminals. A runtime too old
 * to answer leaves just the local list, which is what it showed before.
 */
async function listDevServersForPin(
  args: DevServersArgs,
  pin: OpenProjectBinding | null | undefined,
): Promise<DevServersResult> {
  const remote = await resolveRemoteBindingForPin(pin);
  const [runtimeServers, localServers] = await Promise.all([
    callPinnedOrBoundRuntimeActionOr<DevServersResult>(
      pin,
      "work_tools",
      "listDevServers",
      { args },
      async () => ({ servers: [] }),
    ).then((result) => result?.servers ?? []).catch(() => [] as DevServerRecord[]),
    remote
      ? Promise.resolve([] as DevServerRecord[])
      : (ipcRenderer.invoke(IPC.localhostGetDevServers, args) as Promise<DevServersResult>)
        .then((result) => result?.servers ?? [])
        .catch(() => [] as DevServerRecord[]),
  ]);
  const byKey = new Map<string, DevServerRecord>();
  for (const server of [...runtimeServers, ...localServers]) {
    const key = devServerKey(server.source.laneId, server.port);
    if (!byKey.has(key)) byKey.set(key, server);
  }
  return {
    servers: [...byKey.values()].sort((left, right) => right.detectedAt.localeCompare(left.detectedAt)),
  };
}

/**
 * This desktop's identity for "which screen is the user at". Stored in the
 * renderer origin's storage, so every window of this install shares it and it
 * survives restarts. See `shared/sessionInputOrigin.ts`.
 */
const DESKTOP_CLIENT_ID_STORAGE_KEY = "ade.desktopClientId";

function randomClientId(): string {
  const cryptoApi = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
  if (cryptoApi?.randomUUID) return cryptoApi.randomUUID();
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}

const desktopClientId: string = (() => {
  try {
    const existing = window.localStorage.getItem(DESKTOP_CLIENT_ID_STORAGE_KEY)?.trim();
    if (existing && existing.length <= 128) return existing;
    const created = randomClientId();
    window.localStorage.setItem(DESKTOP_CLIENT_ID_STORAGE_KEY, created);
    return created;
  } catch {
    // No storage: still one id for this window's life, which is enough to
    // route a request back to the screen that sent the message.
    return randomClientId();
  }
})();

/**
 * The stamp a message carries to the runtime it is sent to. `local` is whether
 * that runtime is on this computer, which only the routing here knows.
 */
async function sessionInputOriginFor(pin: OpenProjectBinding | null | undefined): Promise<SessionInputOrigin> {
  const remote = await resolveRemoteBindingForPin(pin);
  return { clientId: desktopClientId, local: !remote };
}

/** How a paired machine takes attachments; see `agentChat.getAttachmentStagingMode`. */
async function readRemoteAttachmentStagingMode(targetId: string): Promise<ChatAttachmentStagingMode> {
  const capability = (await ipcRenderer.invoke(
    IPC.remoteRuntimeAttachmentUploadCapability,
    { id: targetId },
  )) as ChatAttachmentStagingMode | null;
  if (capability?.mode === "upload" || capability?.mode === "base64") {
    return capability;
  }
  return { mode: "base64", maxBytes: LEGACY_MAX_CHAT_ATTACHMENT_BYTES };
}

/**
 * The paired machine a pinned call runs on (an attachment's owner, a browser
 * URL's `localhost`), or null when it is not a paired machine. No pin means the
 * machine this window is bound to.
 */
async function resolveRemoteBindingForPin(
  pin: OpenProjectBinding | null | undefined,
): Promise<Extract<OpenProjectBinding, { kind: "remote" }> | null> {
  if (pin) return pin.kind === "remote" ? pin : null;
  // During a project switch the command path decides, because it raises the
  // switching error.
  if (projectRuntimeTransitionDepth > 0) return null;
  return await getRemoteProjectBinding();
}

/**
 * Stage attachment bytes on a paired machine through the streamed upload
 * route, when that machine takes it.
 *
 * Without this, `saveTempAttachment` sends the whole image inside one runtime
 * command. That command is the one leg a remote paste takes and a local paste
 * does not. Picked files already stream (`stageFileAttachment`), so this puts
 * pasted bytes (a terminal's clipboard image, a composer screenshot) on the
 * same route.
 *
 * Returns null when the machine only takes the command. Upload failures and
 * bounded attachment recovery are owned by RemoteConnectionService, which can
 * send directly through the command without repeating the failed HTTP leg.
 */
async function uploadAttachmentBytesToRemote(
  pin: OpenProjectBinding | null | undefined,
  args: { data: string; filename: string },
): Promise<{ path: string } | null> {
  const binding = await resolveRemoteBindingForPin(pin);
  if (!binding) return null;
  let mode: ChatAttachmentStagingMode;
  try {
    mode = await readRemoteAttachmentStagingMode(binding.targetId);
  } catch {
    return null;
  }
  if (mode.mode !== "upload") return null;
  return (await ipcRenderer.invoke(IPC.remoteRuntimeUploadChatAttachment, {
    id: binding.targetId,
    projectId: binding.projectId,
    data: args.data,
    filename: args.filename,
    maxBytes: mode.maxBytes,
  })) as { path: string };
}

// Chat launches exist only on a runtime (local daemon or remote machine); an
// unbound window has no brain to own the launch, so it fails loudly.
function callChatLaunchAction<T>(
  pin: OpenProjectBinding | null | undefined,
  action: string,
  request: Omit<RemoteRuntimeActionRequest, "domain" | "action">,
): Promise<T> {
  return callPinnedOrBoundRuntimeActionOr<T>(pin, "chat", action, request, () =>
    Promise.reject(new Error(`New-lane launches need a connected ${BRAND.NAME} runtime. Reconnect the machine and try again.`)));
}

// ADE Cloud lane launches: this app's main process owns one until it hands
// the launch to the new computer's brain, and keeps serving it by id after
// (cloudLaneLaunchService.ts). An id-based call goes to main for a launch
// known as a cloud one, straight to the runtime for one main already said it
// doesn't own, and asks main first only for an id seen for the first time.
const cloudOwnedLaunchIds = new Set<string>();
/** Launch ids main answered it doesn't own: the runtime's, with no main round trip. Bounded. */
const runtimeOwnedLaunchIds = new Set<string>();
const RUNTIME_OWNED_LAUNCH_IDS_MAX = 500;
/** Each source binding's origin as main read it (it can read a local checkout's git config). */
const cloudSourceIdentities = new Map<string, string | null>();

function cloudSourceKey(pin: OpenProjectBinding | null | undefined): string {
  return (pin ?? currentProjectBinding)?.key ?? "";
}

function cloudSourceIdentity(binding: OpenProjectBinding | null | undefined): string | null {
  if (!binding) return null;
  return cloudSourceIdentities.has(binding.key)
    ? cloudSourceIdentities.get(binding.key) ?? null
    : normalizeGitRemoteIdentity(binding.gitOriginUrl ?? null);
}

/**
 * Which project's ADE Cloud launches a subscription or list for this pin
 * shows, or null for none. A pin to another binding of the tab's own project
 * shows none: the tab's own subscription already shows them, and one launch
 * must not land under two bindings.
 */
function cloudLaunchProjectFor(pin: OpenProjectBinding | null | undefined): string | null {
  const tab = cloudSourceIdentity(currentProjectBinding);
  if (!pin || pin.key === currentProjectBinding?.key) return tab;
  const pinned = cloudSourceIdentity(pin);
  return pinned && pinned !== tab ? pinned : null;
}

function cloudLaneLaunchSource(pin: OpenProjectBinding | null | undefined): CloudLaneLaunchCallRequest["source"] {
  const binding = pin ?? currentProjectBinding;
  if (!binding) return null;
  return {
    gitOriginUrl: binding.gitOriginUrl ?? null,
    ...(binding.kind === "local"
      ? { localRootPath: binding.rootPath }
      : { remote: { targetId: binding.targetId, projectId: binding.projectId, rootPath: binding.rootPath } }),
  };
}

async function callCloudLaneLaunch(
  method: CloudLaneLaunchMethod,
  args: unknown,
  source?: CloudLaneLaunchCallRequest["source"],
): Promise<CloudLaneLaunchCallResult> {
  const request: CloudLaneLaunchCallRequest = { method, args, ...(source !== undefined ? { source } : {}) };
  return (await ipcRenderer.invoke(IPC.cloudLaneLaunchCall, request)) as CloudLaneLaunchCallResult;
}

function noteCloudSourceIdentity(pin: OpenProjectBinding | null | undefined, answer: CloudLaneLaunchCallResult): void {
  const key = cloudSourceKey(pin);
  if (key && answer.projectIdentity !== undefined) cloudSourceIdentities.set(key, answer.projectIdentity ?? null);
}

function rememberCloudLaunch(snapshot: ChatLaunchSnapshot | null | undefined): void {
  if (snapshot?.cloud && snapshot.launchId) cloudOwnedLaunchIds.add(snapshot.launchId);
}

function rememberRuntimeLaunch(launchId: string): void {
  if (runtimeOwnedLaunchIds.size >= RUNTIME_OWNED_LAUNCH_IDS_MAX) runtimeOwnedLaunchIds.clear();
  runtimeOwnedLaunchIds.add(launchId);
}

/** An id-based launch call: main's answer when it owns the launch, else the runtime's. */
async function callChatLaunchById<T>(
  method: CloudLaneLaunchMethod,
  action: string,
  args: { launchId: string },
  pin: OpenProjectBinding | null | undefined,
): Promise<T> {
  const launchId = typeof args?.launchId === "string" ? args.launchId : "";
  if (!launchId || !runtimeOwnedLaunchIds.has(launchId) || cloudOwnedLaunchIds.has(launchId)) {
    // A queued message's files are saved on the pin's machine: main fetches the ones not on this computer.
    const owned = await callCloudLaneLaunch(method, args, method === "queueMessage" ? cloudLaneLaunchSource(pin) : undefined);
    if (owned.owned) {
      rememberCloudLaunch(owned.result as ChatLaunchSnapshot | null);
      return owned.result as T;
    }
    if (launchId) rememberRuntimeLaunch(launchId);
  }
  return await callChatLaunchAction<T>(pin, action, { args });
}

async function readLegacySyncStatuses(
  laneIds: string[],
  pin?: OpenProjectBinding | null,
): Promise<GitSyncStatuses> {
  return settleLaneSyncStatuses(laneIds, (laneId) =>
    callPinnedOrBoundRuntimeActionOr<GitUpstreamSyncStatus>(
      pin,
      "git",
      "getSyncStatus",
      { args: { laneId } },
      () => ipcRenderer.invoke(IPC.gitGetSyncStatus, { laneId }),
    ),
  );
}

function readLegacyPrDetailBundle(prId: string, pin?: OpenProjectBinding | null): Promise<PrDetailBundle> {
  return settlePrDetailBundle({
    status: () => callPrReadRuntimeActionOr<PrStatus | null>(pin, "getStatus", { arg: prId }, () =>
      ipcRenderer.invoke(IPC.prsGetStatus, { prId }),
    ),
    checks: () => callPrReadRuntimeActionOr<PrCheck[]>(pin, "getChecks", { arg: prId }, () =>
      ipcRenderer.invoke(IPC.prsGetChecks, { prId }),
    ),
    reviews: () => callPrReadRuntimeActionOr<PrReview[]>(pin, "getReviews", { arg: prId }, () =>
      ipcRenderer.invoke(IPC.prsGetReviews, { prId }),
    ),
    comments: () => callPrReadRuntimeActionOr<PrComment[]>(pin, "getComments", { arg: prId }, () =>
      ipcRenderer.invoke(IPC.prsGetComments, { prId }),
    ),
  });
}

// A lane's PR record lives in the `.ade` database of the machine that owns the
// lane, so a PR read is a per-lane fact exactly like a chat or a terminal — and
// takes a pin for the same reason. Without one, every PR read resolves against
// whichever machine the project tab happens to be bound to, so a session on
// another machine showed no PR badge on its card and no PR pill in its header
// until the tab was rebound to that machine.
//
// `pin: null` is not "no opinion" — it means "the machine the project tab is
// bound to", which is exactly right for the PRs tab, the global execution
// context. Every call site states which of the two it wants.
function callPrReadRuntimeActionOr<T>(
  pin: OpenProjectBinding | null | undefined,
  action: string,
  request: Omit<RemoteRuntimeActionRequest, "domain" | "action">,
  local: () => Promise<T>,
): Promise<T> {
  return callPinnedOrBoundRuntimeActionOr(pin, "pr", action, request, local);
}

// The simulator, the controlled app, and a run's captured artifacts all live on
// the machine that owns the lane, so every one of these calls is per-lane in
// exactly the way `callPrReadRuntimeActionOr` documents. Domain-bound wrappers
// keep the domain string from being retyped at ~50 call sites (where a typo is
// a silent "unknown action" at runtime) while leaving each method statically
// greppable by name.
async function callIosSimulatorActionOr<T>(
  pin: OpenProjectBinding | null | undefined,
  action: string,
  request: Omit<RemoteRuntimeActionRequest, "domain" | "action">,
  local: () => Promise<T>,
): Promise<T> {
  try {
    // A simulator request belongs to the project that started it. Once that
    // project is settled, a tab switch must not turn a completed shutdown or
    // recording stop into a rejection from the global binding-generation guard.
    // Calls begun during a transition still go through that guard.
    const requestPin = pin ?? (projectRuntimeTransitionDepth === 0 ? currentProjectBinding : null);
    return await callPinnedOrBoundRuntimeActionOr<T>(requestPin, "ios_simulator", action, request, () =>
      iosSimulatorLocalFallback(action, local),
    );
  } catch (error) {
    if (error instanceof Error && error.message.startsWith("Project is switching.")) {
      const label = ({
        shutdown: "end the simulator session",
        deviceStop: "power off the simulator",
        stopStream: "stop the simulator live view",
        closeDevice: "close the simulator",
        recordStop: "stop the simulator recording",
      } as Record<string, string>)[action] ?? action.replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase();
      throw new Error(
        `Project is switching. ${BRAND.NAME} could not confirm the request to ${label} because the active project changed or is still loading. Wait for loading to finish, then return to the simulator's project and try again. If this keeps happening, close and reopen that project tab.`,
        { cause: error },
      );
    }
    throw error;
  }
}

/**
 * Input that came from THIS window, which is a person looking at the screen.
 *
 * Agents never reach the simulator through the preload — they call
 * `ios_simulator.tap` on the runtime directly — so stamping the source here is
 * both sufficient and untamperable from the renderer's side. Without it the
 * service could not tell a human tapping the pane from an agent verifying its
 * work, and auto-record started an MP4 for every tap the user made (round 3,
 * A2).
 */
function asUserInput<T extends Record<string, unknown>>(args: T): T & { source: "user" } {
  return { ...args, source: "user" };
}

/**
 * Has the local IPC path already told us there is no simulator service here?
 *
 * The in-process simulator service exists only in a packaged runtime. In dev,
 * and in any build where the project runtime owns the devices, the IPC handler
 * answers "iOS Simulator service is not available." — which reached the log as
 * a raw `Error occurred in handler for 'ade.iosSimulator.getStatus'` on every
 * poll before a project finished binding (round 3, A6). One refusal is enough
 * to know: after it, the local arm answers in-process with a sentence that
 * says what to do instead of an IPC round trip that cannot succeed.
 */
let iosSimulatorLocalServiceMissing = false;

const IOS_SIMULATOR_NEEDS_RUNTIME_MESSAGE =
  `Apple device control needs an open project. Open a project so ${BRAND.NAME} can reach the Mac that owns its simulators.`;

async function iosSimulatorLocalFallback<T>(action: string, local: () => Promise<T>): Promise<T> {
  if (iosSimulatorLocalServiceMissing) {
    throw new Error(`${IOS_SIMULATOR_NEEDS_RUNTIME_MESSAGE} (${action})`);
  }
  try {
    return await local();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (message.includes("iOS Simulator service is not available")) {
      iosSimulatorLocalServiceMissing = true;
      throw new Error(`${IOS_SIMULATOR_NEEDS_RUNTIME_MESSAGE} (${action})`);
    }
    throw error;
  }
}

/**
 * Run one iOS simulator mutation and drop the cached status reads around it.
 *
 * The cache is cleared on both sides of the call for two different reasons.
 * Before, so a read racing the mutation cannot repopulate the cache from the
 * pre-mutation device and leave that stale value behind it. After, so the next
 * read sees what the mutation actually did.
 *
 * An action with no arguments passes `undefined`, which sends no `args` key and
 * calls the channel with no payload, exactly as its handlers expect.
 */
async function callIosSimulatorMutation<T>(
  pin: OpenProjectBinding | null | undefined,
  action: string,
  args: Record<string, unknown> | undefined,
  channel: string,
): Promise<T> {
  clearIosSimulatorStatusCaches();
  try {
    return await callIosSimulatorActionOr<T>(
      pin,
      action,
      args === undefined ? {} : { args },
      () => (args === undefined ? ipcRenderer.invoke(channel) : ipcRenderer.invoke(channel, args)) as Promise<T>,
    );
  } finally {
    clearIosSimulatorStatusCaches();
  }
}

/**
 * The lane's macOS display lives on the machine that owns the lane, so every
 * call is per-lane in exactly the way `callIosSimulatorActionOr` documents.
 * The local arm is the Electron channel, which only answers in a dev build
 * whose main process constructed the service; a runtime-backed build resolves
 * through the `mac_desktop` action domain and never touches it.
 */
function callMacDesktopActionOr<T>(
  pin: OpenProjectBinding | null | undefined,
  action: string,
  request: Omit<RemoteRuntimeActionRequest, "domain" | "action">,
  local: () => Promise<T>,
): Promise<T> {
  return callPinnedOrBoundRuntimeActionOr(pin, "mac_desktop", action, request, local);
}

function callAppControlActionOr<T>(
  pin: OpenProjectBinding | null | undefined,
  action: string,
  request: Omit<RemoteRuntimeActionRequest, "domain" | "action">,
  local: () => Promise<T>,
): Promise<T> {
  return callPinnedOrBoundRuntimeActionOr(pin, "app_control", action, request, local);
}

/**
 * The lane's Android emulator runs on the machine that owns the lane, so
 * every call is per-lane in exactly the way `callIosSimulatorActionOr`
 * documents. The local arm is the Electron channel.
 */
function callAndroidEmulatorActionOr<T>(
  pin: OpenProjectBinding | null | undefined,
  action: string,
  request: Omit<RemoteRuntimeActionRequest, "domain" | "action">,
  local: () => Promise<T>,
): Promise<T> {
  return callPinnedOrBoundRuntimeActionOr(pin, "android_emulator", action, request, local);
}

/**
 * The "local" arm for App Control actions that exist only on the runtime action
 * domain. Rejecting with the reason beats inventing an IPC channel with no
 * handler behind it, which would surface as an opaque
 * "No handler registered for …".
 */
function appControlNeedsProjectRuntime(action: string): Promise<never> {
  return Promise.reject(
    new Error(
      `App Control ${action} needs an open project. Open a project so ${BRAND.NAME} can reach its App Control service.`,
    ),
  );
}

/**
 * Rewrite a browser call's `url` onto a forward when the chat is pinned to
 * another machine. Non-loopback URLs, and every local pin, pass through
 * unchanged — this is the only place a remote pin changes a browser argument.
 *
 * No pin means the window's own machine, the same rule the other runtime calls
 * follow. On a window bound to another machine that is a remote pin too.
 * Without it, a chat link to `localhost:4180` loaded this computer's port 4180.
 */
async function withLocalizedBrowserUrl<T extends { url?: string | null }>(
  pin: OpenProjectBinding | null | undefined,
  args: T,
): Promise<T> {
  const url = typeof args.url === "string" ? args.url : null;
  if (!url || !parseLoopbackUrl(url)) return args;
  const binding = pin ? (pin.kind === "remote" ? pin : null) : await resolveRemoteBindingForPin(null);
  if (!binding) return args;
  const localized = await localizeRemoteLoopbackUrl(binding, url);
  return localized.forward ? { ...args, url: localized.url } : args;
}

function callComputerUseArtifactActionOr<T>(
  pin: OpenProjectBinding | null | undefined,
  action: string,
  request: Omit<RemoteRuntimeActionRequest, "domain" | "action">,
  local: () => Promise<T>,
): Promise<T> {
  return callPinnedOrBoundRuntimeActionOr(
    pin,
    "computer_use_artifacts",
    action,
    request,
    local,
  );
}

async function callProjectFileRuntimeActionOr<T>(
  action: string,
  request: Omit<RemoteRuntimeActionRequest, "domain" | "action">,
  local: () => Promise<T>,
): Promise<T> {
  assertWritesAllowedDuringProjectSwitch("file", action);
  const remote = await callRemoteProjectActionIfBound<T>(
    "file",
    action,
    request,
  );
  if (remote.handled) return remote.result;
  const localRuntime = await callLocalProjectActionStrictIfBound<T>(
    "file",
    action,
    request,
  );
  return localRuntime.handled ? localRuntime.result : local();
}

// A file lives on the disk of the machine that owns the lane, so a file read or
// write is a per-machine fact exactly like a chat, a terminal, or a PR record —
// and takes a pin for the same reason. Without one, every file call resolves
// against whichever machine the project tab happens to be bound to, so a file
// belonging to a session on another machine read the wrong machine's bytes (or
// failed outright) until the tab was rebound to that machine.
//
// `pin: null` is not "no opinion" — it means "the machine this project tab is
// bound to", which is exactly right for the Files tab, the window-scoped
// surface. Every call site states which of the two it wants.
//
// Writes are pinned for the same reason reads are: a file on another connected
// machine is fully editable, so writeText/createFile/rename/delete must land on
// the machine that owns the bytes, not on whatever machine the tab is showing.
// A pinned call is explicitly targeted work, so — exactly as
// `callPinnedRuntimeAction` documents — it bypasses the project-transition
// guard, which only protects the ambiguous *active* binding.
function callPinnedFileActionOr<T>(
  pin: OpenProjectBinding | null | undefined,
  action: string,
  request: Omit<RemoteRuntimeActionRequest, "domain" | "action">,
  local: () => Promise<T>,
): Promise<T> {
  if (pin) return callPinnedRuntimeAction<T>(pin, "file", action, request);
  return callProjectFileRuntimeActionOr<T>(action, request, local);
}

function isExternalFilesWorkspaceId(workspaceId: string | null | undefined): boolean {
  return typeof workspaceId === "string" && workspaceId.startsWith(EXTERNAL_FILES_WORKSPACE_ID_PREFIX);
}

function callFilesWorkspaceActionOr<T>(
  workspaceId: string,
  action: string,
  request: Omit<RemoteRuntimeActionRequest, "domain" | "action">,
  local: () => Promise<T>,
  pin?: OpenProjectBinding | null,
): Promise<T> {
  // An `external-local:*` workspace is a loose folder this desktop opened from
  // its own Finder/drag-drop. It is registered only in THIS process's file
  // service and its root path is meaningful only on this disk, so it is
  // local-only by construction: no runtime — bound or pinned — can resolve it.
  // The pin is therefore deliberately dropped here rather than merely never
  // being supplied, so a caller that pins every file call uniformly still gets
  // the correct local behaviour for these workspaces.
  if (isExternalFilesWorkspaceId(workspaceId)) {
    return local();
  }
  return callPinnedFileActionOr<T>(pin, action, request, local);
}

async function callRemoteProjectSyncIfBound<T>(
  method: string,
  params: Record<string, unknown> = {},
): Promise<{ handled: true; result: T } | { handled: false }> {
  noteDefaultMachineRoute("sync", method, method);
  const checkBeforeBind = captureProjectBinding(Boolean(currentProjectBinding));
  const binding = await getRemoteProjectBinding();
  checkBeforeBind();
  if (!binding) return { handled: false };
  const checkAfterInvoke = captureProjectBinding();
  const result = await remoteTargetGate.invoke<T>(IPC.remoteRuntimeCallSync, binding.targetId, {
    id: binding.targetId,
    projectId: binding.projectId,
    method,
    params,
  });
  checkAfterInvoke();
  return { handled: true, result };
}

async function callLocalProjectSyncIfBound<T>(
  method: string,
  params: Record<string, unknown> = {},
): Promise<{ handled: true; result: T } | { handled: false }> {
  noteDefaultMachineRoute("sync", method, method);
  const checkBeforeBind = captureProjectBinding(Boolean(currentProjectBinding));
  const binding = await getLocalProjectBinding();
  checkBeforeBind();
  if (!binding) return { handled: false };
  const checkAfterInvoke = captureProjectBinding();
  const result = (await ipcRenderer.invoke(IPC.localRuntimeCallSync, {
    rootPath: binding.rootPath,
    method,
    params,
  })) as T;
  checkAfterInvoke();
  return { handled: true, result };
}

async function callProjectRuntimeSyncOr<T>(
  method: string,
  params: Record<string, unknown>,
  local: () => Promise<T>,
): Promise<T> {
  if (MUTATING_SYNC_METHODS.has(method) && projectRuntimeTransitionDepth > 0) {
    throw projectSwitchingError("changing sync state");
  }
  const checkBinding = captureProjectBinding(Boolean(currentProjectBinding));
  const remote = await callRemoteProjectSyncIfBound<T>(method, params);
  checkBinding();
  if (remote.handled) return remote.result;
  let localRuntime: Awaited<ReturnType<typeof callLocalProjectSyncIfBound<T>>>;
  try {
    localRuntime = await callLocalProjectSyncIfBound<T>(method, params);
  } catch (error) {
    if (!isSyncServiceUnavailableError(error)) {
      throw error;
    }
    // A packaged desktop can temporarily use a project-capable isolated
    // no-sync brain while its channel-owned primary brain is being repaired.
    // Route machine/mobile sync through main IPC so it can resolve the
    // authoritative sync service instead of surfacing the isolated RPC error.
    return await local();
  }
  return localRuntime.handled ? localRuntime.result : local();
}

/**
 * Every remote runtime event domain, in one table.
 *
 * `lib/../preload/remoteRuntimeFanout` explains why: a domain used to be four
 * hand-copied edits in four places, two of which were independently maintained
 * lists of thirty-four entries. Adding a domain is now one entry here, and the
 * pump-liveness check and the dispatcher both read this array, so they cannot
 * disagree about what is wired.
 */
const remoteAgentChatEventFanout = createRemoteRuntimeFanout<AgentChatEventEnvelope>({
  eventType: "agent_chat_event",
  label: "agent chat",
  onSubscribe: () => ensureRemoteRuntimeEventPump(),
  extract: (payload) => toAgentChatEventEnvelope(payload),
  invalidate: () => agentChatSummaryCache.clear(),
});
const remoteAccountSettingsChangedFanout = createRemoteRuntimeFanout<Record<string, never>>({
  eventType: "account_settings_changed",
  label: "account settings",
  onSubscribe: () => ensureRemoteRuntimeEventPump(),
  extract: (payload) => payload.type === "account_settings_changed" ? {} : null,
});
const remoteAccountProjectsChangedFanout = createRemoteRuntimeFanout<Record<string, never>>({
  eventType: "account_projects_changed",
  label: "account projects",
  onSubscribe: () => ensureRemoteRuntimeEventPump(),
  extract: (payload) => payload.type === "account_projects_changed" ? {} : null,
});
const remoteProviderLoginsChangedFanout = createRemoteRuntimeFanout<Record<string, never>>({
  eventType: "provider_logins_changed",
  label: "provider sign-ins",
  onSubscribe: () => ensureRemoteRuntimeEventPump(),
  extract: (payload) => payload.type === "provider_logins_changed" ? {} : null,
});
const remoteSessionChangedFanout = createRemoteRuntimeFanout<TerminalSessionChangedEvent>({
  eventType: "terminal_session_changed",
  label: "session",
  onSubscribe: () => ensureRemoteRuntimeEventPump(),
  extract: (payload) => toTerminalSessionChangedEvent(payload),
  invalidate: () => sessionDeltaCache.clear(),
});
const remoteLaneDeleteEventFanout = createRemoteRuntimeFanout<LaneDeleteEvent>({
  eventType: "lane_delete_event",
  label: "lane delete",
  onSubscribe: () => ensureRemoteRuntimeEventPump(),
  invalidate: () => clearGitReadCaches(),
});
const remoteLaneLifecycleEventFanout = createRemoteRuntimeFanout<LaneLifecycleEvent>({
  eventType: "lane_lifecycle_event",
  label: "lane lifecycle",
  onSubscribe: () => ensureRemoteRuntimeEventPump(),
  invalidate: () => clearGitReadCaches(),
});
const remoteLaneRebaseEventFanout = createRemoteRuntimeFanout<RebaseRunEventPayload>({
  eventType: "lane_rebase_event",
  label: "lane rebase",
  onSubscribe: () => ensureRemoteRuntimeEventPump(),
  invalidate: () => clearGitReadCaches(),
});
const remoteLaneEnvEventFanout = createRemoteRuntimeFanout<LaneEnvInitEvent>({
  eventType: "lane_env_event",
  label: "lane env",
  onSubscribe: () => ensureRemoteRuntimeEventPump(),
});
const remoteChatLaunchEventFanout = createRemoteRuntimeFanout<ChatLaunchEvent>({
  eventType: "chat_launch_event",
  label: "chat launch",
  onSubscribe: () => ensureRemoteRuntimeEventPump(),
});
const remoteLanePortEventFanout = createRemoteRuntimeFanout<PortAllocationEvent>({
  eventType: "lane_port_event",
  label: "lane port",
  onSubscribe: () => ensureRemoteRuntimeEventPump(),
});
const remoteLaneProxyEventFanout = createRemoteRuntimeFanout<LaneProxyEvent>({
  eventType: "lane_proxy_event",
  label: "lane proxy",
  onSubscribe: () => ensureRemoteRuntimeEventPump(),
});
const remoteLaneOAuthEventFanout = createRemoteRuntimeFanout<OAuthRedirectEvent>({
  eventType: "lane_oauth_event",
  label: "lane OAuth",
  onSubscribe: () => ensureRemoteRuntimeEventPump(),
});
const remoteOpenCodeOAuthStatusFanout = createRemoteRuntimeFanout<OpenCodeOAuthStatusEvent>({
  eventType: "opencodeOAuthStatus",
  label: "OpenCode OAuth status",
  onSubscribe: () => ensureRemoteRuntimeEventPump(),
  extract: (payload) => toAuthStatusEvent<OpenCodeOAuthStatusEvent>(
    payload,
    "opencodeOAuthStatus",
    (event) => typeof event.providerId === "string",
  ),
});
const remotePiAuthStatusFanout = createRemoteRuntimeFanout<PiAuthStatusEvent>({
  eventType: "piAuthStatus",
  label: "Pi sign-in status",
  onSubscribe: () => ensureRemoteRuntimeEventPump(),
  extract: (payload) => toAuthStatusEvent<PiAuthStatusEvent>(
    payload,
    "piAuthStatus",
    (event) => typeof event.providerId === "string",
  ),
});
const remoteCursorAuthStatusFanout = createRemoteRuntimeFanout<CursorSdkAuthEvent>({
  eventType: "cursorAuthStatus",
  label: "Cursor sign-in status",
  onSubscribe: () => ensureRemoteRuntimeEventPump(),
  extract: (payload) => toAuthStatusEvent<CursorSdkAuthEvent>(
    payload,
    "cursorAuthStatus",
    (event) => event.providerId === "cursor",
  ),
});
const remoteLaneDiagnosticsEventFanout = createRemoteRuntimeFanout<RuntimeDiagnosticsEvent>({
  eventType: "lane_diagnostics_event",
  label: "lane diagnostics",
  onSubscribe: () => ensureRemoteRuntimeEventPump(),
});
const remotePtyDataEventFanout = createRemoteRuntimeFanout<PtyDataEvent>({
  eventType: "pty_data",
  label: "pty data",
  onSubscribe: () => ensureRemoteRuntimeEventPump(),
  shouldDeliver: (event) => shouldDispatchPtyDataEvent(event),
});
const remotePtyExitEventFanout = createRemoteRuntimeFanout<PtyExitEvent>({
  eventType: "pty_exit",
  label: "pty exit",
  onSubscribe: () => ensureRemoteRuntimeEventPump(),
});
let ptyDataSubscriptionsConfigured = false;
let subscribedPtyDataIds = new Set<string>();
/**
 * The PTY ids asked for through a pin that names the bound copy. They join the
 * active filter (the same stream no pin uses) for as long as that copy stays
 * bound, without replacing the ids the unpinned terminals asked for.
 */
let boundCopyPinPtyDataIds: { key: string; ids: Set<string> } | null = null;

function activeBoundCopyPinPtyDataIds(): ReadonlySet<string> | null {
  const entry = boundCopyPinPtyDataIds;
  return entry && entry.key === currentProjectBinding?.key ? entry.ids : null;
}
const remoteTestEventFanout = createRemoteRuntimeFanout<TestEvent>({
  eventType: "test_event",
  label: "test",
  onSubscribe: () => ensureRemoteRuntimeEventPump(),
  extract: (payload) => toTestEvent(payload),
});
const remoteFileChangeEventFanout = createRemoteRuntimeFanout<FileChangeEvent>({
  eventType: "file_change",
  label: "file change",
  onSubscribe: () => ensureRemoteRuntimeEventPump(),
  invalidate: () => clearGitReadCaches(),
});
const remotePrEventFanout = createRemoteRuntimeFanout<PrEventPayload>({
  eventType: "pr_event",
  label: "PR",
  onSubscribe: () => ensureRemoteRuntimeEventPump(),
});
const remoteProjectStateEventFanout = createRemoteRuntimeFanout<AdeProjectEvent>({
  eventType: "project_state_event",
  label: "project state",
  onSubscribe: () => ensureRemoteRuntimeEventPump(),
});
const remoteSyncStatusEventFanout = createRemoteRuntimeFanout<SyncStatusEventPayload>({
  eventType: "sync-status",
  label: "sync",
  onSubscribe: () => ensureRemoteRuntimeEventPump(),
  // A status event is the envelope itself, not a wrapped `event`.
  extract: (payload) => (
    payload.type === "sync-status" && isRecord(payload.snapshot)
      ? (payload as SyncStatusEventPayload)
      : null
  ),
});
const remoteUsageUpdateEventFanout = createRemoteRuntimeFanout<UsageSnapshot>({
  eventType: "usage",
  label: "usage",
  onSubscribe: () => ensureRemoteRuntimeEventPump(),
  extract: (payload) => (
    payload.type === "usage" && isRecord(payload.snapshot)
      ? (payload.snapshot as unknown as UsageSnapshot)
      : null
  ),
});
const remoteAutomationsEventFanout = createRemoteRuntimeFanout<AutomationsEventPayload>({
  eventType: "automations_event",
  label: "automation",
  onSubscribe: () => ensureRemoteRuntimeEventPump(),
  extract: (payload) => toAutomationsRuntimeEvent(payload),
});
const remoteConflictEventFanout = createRemoteRuntimeFanout<ConflictEventPayload>({
  eventType: "conflict_event",
  label: "conflict",
  onSubscribe: () => ensureRemoteRuntimeEventPump(),
});
const remoteGitHubStatusChangedFanout = createRemoteRuntimeFanout<GitHubStatus>({
  eventType: "github_status_changed",
  label: "GitHub status",
  onSubscribe: () => ensureRemoteRuntimeEventPump(),
  invalidate: () => {
    githubStatusCache.clear();
    githubRemoteStatusCache.clear();
    githubAppInstallationStatusCache.clear();
  },
});
const remoteComputerUseEventFanout = createRemoteRuntimeFanout<ComputerUseEventPayload>({
  eventType: "computer_use_event",
  label: "computer use",
  onSubscribe: () => ensureRemoteRuntimeEventPump(),
  invalidate: () => computerUseOwnerSnapshotCache.clear(),
});
const remoteIosSimulatorEventFanout = createRemoteRuntimeFanout<IosSimulatorEventPayload>({
  eventType: "ios_simulator_event",
  label: "iOS simulator",
  onSubscribe: () => ensureRemoteRuntimeEventPump(),
  invalidate: () => clearIosSimulatorStatusCaches(),
});
const remoteMacDesktopEventFanout = createRemoteRuntimeFanout<MacDesktopEventPayload>({
  eventType: "mac_desktop_event",
  label: "Mac Desktop",
  onSubscribe: () => ensureRemoteRuntimeEventPump(),
});
const remoteAndroidEmulatorEventFanout = createRemoteRuntimeFanout<AndroidEmulatorEvent>({
  eventType: "android_emulator_event",
  label: "Android emulator",
  onSubscribe: () => ensureRemoteRuntimeEventPump(),
});
const remoteAppControlEventFanout = createRemoteRuntimeFanout<AppControlEventPayload>({
  eventType: "app_control_event",
  label: "App Control",
  onSubscribe: () => ensureRemoteRuntimeEventPump(),
  invalidate: () => appControlStatusCache.clear(),
});
const remoteBuiltInBrowserRemoteRequestFanout =
  createRemoteRuntimeFanout<BuiltInBrowserRemoteRequest>({
    eventType: BUILT_IN_BROWSER_REMOTE_REQUEST_EVENT,
    label: "built-in browser request",
    onSubscribe: () => ensureRemoteRuntimeEventPump(),
  });
const remoteBuiltInBrowserRemoteCallFanout =
  createRemoteRuntimeFanout<BuiltInBrowserRemoteCall>({
    eventType: BUILT_IN_BROWSER_REMOTE_CALL_EVENT,
    label: "built-in browser command",
    onSubscribe: () => ensureRemoteRuntimeEventPump(),
  });
const remoteDevServerEventFanout = createRemoteRuntimeFanout<DevServerEvent>({
  eventType: DEV_SERVER_EVENT,
  label: "dev server",
  onSubscribe: () => ensureRemoteRuntimeEventPump(),
});
const remoteLaneShareEventFanout = createRemoteRuntimeFanout<LaneShareEvent>({
  eventType: "lane_share_event",
  label: "lane share",
  onSubscribe: () => ensureRemoteRuntimeEventPump(),
});
const remoteWorkToolShowRequestFanout = createRemoteRuntimeFanout<WorkToolShowRequest>({
  eventType: WORK_TOOL_SHOW_REQUEST_EVENT,
  label: "work tool show request",
  onSubscribe: () => ensureRemoteRuntimeEventPump(),
});

/**
 * The wiring itself. Exported so a test can assert every listed domain reaches
 * its subscriber — a domain that is not in here is not wired at all.
 */
export const REMOTE_RUNTIME_FANOUTS: readonly RemoteRuntimeFanoutEntry[] = [
  remoteAgentChatEventFanout,
  remoteAccountSettingsChangedFanout,
  remoteAccountProjectsChangedFanout,
  remoteProviderLoginsChangedFanout,
  remoteSessionChangedFanout,
  remoteLaneDeleteEventFanout,
  remoteLaneLifecycleEventFanout,
  remoteLaneRebaseEventFanout,
  remoteLaneEnvEventFanout,
  remoteChatLaunchEventFanout,
  remoteLanePortEventFanout,
  remoteLaneProxyEventFanout,
  remoteLaneOAuthEventFanout,
  remoteOpenCodeOAuthStatusFanout,
  remotePiAuthStatusFanout,
  remoteCursorAuthStatusFanout,
  remoteLaneDiagnosticsEventFanout,
  remotePtyDataEventFanout,
  remotePtyExitEventFanout,
  remoteTestEventFanout,
  remoteFileChangeEventFanout,
  remotePrEventFanout,
  remoteProjectStateEventFanout,
  remoteSyncStatusEventFanout,
  remoteUsageUpdateEventFanout,
  remoteAutomationsEventFanout,
  remoteConflictEventFanout,
  remoteGitHubStatusChangedFanout,
  remoteComputerUseEventFanout,
  remoteIosSimulatorEventFanout,
  remoteMacDesktopEventFanout,
  remoteAndroidEmulatorEventFanout,
  remoteAppControlEventFanout,
  remoteBuiltInBrowserRemoteRequestFanout,
  remoteBuiltInBrowserRemoteCallFanout,
  remoteWorkToolShowRequestFanout,
  remoteDevServerEventFanout,
  remoteLaneShareEventFanout,
];

function createLocalIpcEventSubscription<T>(
  channel: string,
  logLabel: string,
  beforeEmit?: () => void,
): (cb: (payload: T) => void) => () => void {
  const callbacks = new Set<(payload: T) => void>();
  let listener: ((_event: Electron.IpcRendererEvent, payload: T) => void) | null = null;

  return (cb: (payload: T) => void) => {
    callbacks.add(cb);
    if (!listener) {
      listener = (_event: Electron.IpcRendererEvent, payload: T) => {
        beforeEmit?.();
        for (const callback of [...callbacks]) {
          try {
            callback(payload);
          } catch (error) {
            console.error(`preload ${logLabel} listener failed`, error);
          }
        }
      };
      ipcRenderer.on(channel, listener);
    }
    return () => {
      callbacks.delete(cb);
      if (callbacks.size === 0 && listener) {
        ipcRenderer.removeListener(channel, listener);
        listener = null;
      }
    };
  };
}

/** The command each menu-command kind carries, keyed by kind. */
type AppCommandByKind = {
  [TKind in AppCommandPayload["kind"]]: Extract<
    AppCommandPayload,
    { kind: TKind }
  >["command"];
};

/**
 * Native-menu commands, one channel down.
 *
 * Main sends every menu command on `IPC.appCommand` as `{ kind, command }`.
 * There is no second channel to bridge: main and preload ship in the same
 * bundle, so the pre-unification channels could never have had a sender this
 * one does not.
 */
function subscribeAppCommand<TKind extends AppCommandPayload["kind"]>(
  kind: TKind,
  cb: (command: AppCommandByKind[TKind]) => void,
): () => void {
  type Command = AppCommandByKind[TKind];
  const onUnified = (
    _event: Electron.IpcRendererEvent,
    payload: AppCommandPayload,
  ) => {
    if (!payload || payload.kind !== kind) return;
    cb(payload.command as Command);
  };
  ipcRenderer.on(IPC.appCommand, onUnified);
  // Main holds ⌘W back — and closes the window itself — until it hears that a
  // subscriber exists, so announcing one is part of subscribing, not a
  // separate step a caller can forget.
  ipcRenderer.send(IPC.appCommandsReady);
  return () => {
    ipcRenderer.removeListener(IPC.appCommand, onUnified);
  };
}

const subscribeLocalSessionChangedEvents =
  createLocalIpcEventSubscription<TerminalSessionChangedEvent>(
    IPC.sessionsChanged,
    "session changed",
    () => sessionDeltaCache.clear(),
  );
const subscribeLocalPrEvents = createLocalIpcEventSubscription<PrEventPayload>(
  IPC.prsEvent,
  "PR event",
);
const subscribeLocalUsageUpdateEvents =
  createLocalIpcEventSubscription<UsageSnapshot>(
    IPC.usageEvent,
    "usage update",
  );
const subscribeLocalAutomationsEvents =
  createLocalIpcEventSubscription<AutomationsEventPayload>(
    IPC.automationsEvent,
    "automation event",
  );
const subscribeLocalConflictEvents =
  createLocalIpcEventSubscription<ConflictEventPayload>(
    IPC.conflictsEvent,
    "conflict event",
  );
const subscribeLocalOpenCodeOAuthStatusEvents =
  createLocalIpcEventSubscription<OpenCodeOAuthStatusEvent>(
    IPC.aiOpencodeOAuthStatus,
    "OpenCode OAuth status",
  );
const subscribeLocalPiAuthStatusEvents =
  createLocalIpcEventSubscription<PiAuthStatusEvent>(
    IPC.aiPiAuthStatus,
    "Pi sign-in status",
  );
const subscribeLocalCursorAuthStatusEvents =
  createLocalIpcEventSubscription<CursorSdkAuthEvent>(
    IPC.aiCursorAuthEvent,
    "Cursor sign-in status",
  );

let remoteRuntimeEventTimer: ReturnType<typeof setTimeout> | null = null;
let remoteRuntimeEventInFlight = false;
/** The pump stopped because the bound machine was disconnected by the person. */
let remoteRuntimeEventPollParked = false;
let remoteRuntimeEventCursor = 0;
let remoteRuntimeEventBindingKey: string | null = null;
// The binding the pump is currently subscribed to, kept alongside its key so a
// switch can tell main which subscription to drop.
let remoteRuntimeEventBinding: OpenProjectBinding | null = null;
let remoteRuntimeEventGeneration = -1;
let remoteRuntimeEventEpoch: string | null = null;
let remoteRuntimeEventStartedAtMs = 0;
let remoteRuntimeEventReplaySuppressed = false;
let remoteRuntimeEmptyPollCount = 0;
let remoteRuntimeSeenEventBindingKey: string | null = null;
const remoteRuntimeSeenEventIds = new Set<number>();
/** A stream-ended notice came while a poll was in flight: poll again when it is done. */
let remoteRuntimeEventRepollWhenDone = false;
const REMOTE_RUNTIME_EVENT_INITIAL_IDLE_POLL_MS = 2_500;

// Every pump that reads a binding the window is not bound to lives in this
// subsystem; the active-binding pump below stays here and shares its helpers.
const pinnedRuntimeEvents = createPinnedRuntimeEvents({
  ipcRenderer,
  toWrappedEvent,
  syncPtyDataSubscriptions: (settleBindingKey) => syncPtyDataSubscriptions(settleBindingKey),
  isPtyDataFilteringConfigured: () => ptyDataSubscriptionsConfigured,
  isRemoteTargetOffline: (targetId) => remoteTargetGate.isOffline(targetId),
  activePumpKeepsSubscription: (pin) => activeRuntimeEventPumpKeepsSubscription(pin),
});
const startPinnedRuntimeEventPump =
  pinnedRuntimeEvents.startPinnedRuntimeEventPump;

// Listeners told when the active binding's event stream may have dropped
// events: a buffer gap, an epoch change (runtime restart), or the first good
// poll after a failed one. State mirrors (new-lane launches) re-read their
// list then instead of waiting for the window to become visible again.
const activeRuntimeEventResyncListeners = new Set<() => void>();
let remoteRuntimeEventPollFailed = false;

function notifyActiveRuntimeEventResync(): void {
  for (const listener of [...activeRuntimeEventResyncListeners]) {
    try {
      listener();
    } catch (error) {
      console.error("preload runtime event resync listener failed", error);
    }
  }
}

function subscribeActiveRuntimeEventResync(listener: () => void): () => void {
  activeRuntimeEventResyncListeners.add(listener);
  return () => {
    activeRuntimeEventResyncListeners.delete(listener);
  };
}

function clearPendingRemoteRuntimeEventPoll(): void {
  if (!remoteRuntimeEventTimer) return;
  clearTimeout(remoteRuntimeEventTimer);
  remoteRuntimeEventTimer = null;
}

function resetRemoteRuntimeEventDedup(bindingKey: string | null): void {
  remoteRuntimeSeenEventBindingKey = bindingKey;
  remoteRuntimeSeenEventIds.clear();
}

function resetRemoteRuntimeEmptyPolls(): void {
  remoteRuntimeEmptyPollCount = 0;
}

function shouldDispatchRemoteRuntimeEvent(
  bindingKey: string,
  event: RemoteRuntimeBufferedEvent,
): boolean {
  if (remoteRuntimeSeenEventBindingKey !== bindingKey) {
    resetRemoteRuntimeEventDedup(bindingKey);
  }
  if (!rememberPinnedRuntimeEventId(remoteRuntimeSeenEventIds, event.id)) {
    return false;
  }
  remoteRuntimeEventCursor = Math.max(remoteRuntimeEventCursor, event.id);
  return true;
}

function hasRemoteRuntimeEventSubscribers(): boolean {
  return hasRemoteRuntimeFanoutSubscribers(REMOTE_RUNTIME_FANOUTS);
}

function normalizePtyDataSubscriptionIds(value: unknown): Set<string> {
  const ids = new Set<string>();
  if (!Array.isArray(value)) return ids;
  for (const item of value) {
    if (typeof item !== "string") continue;
    const id = item.trim();
    if (id) ids.add(id);
  }
  return ids;
}

function shouldDispatchPtyDataEvent(payload: PtyDataEvent): boolean {
  if (!ptyDataSubscriptionsConfigured) return true;
  return subscribedPtyDataIds.has(payload.ptyId) || (activeBoundCopyPinPtyDataIds()?.has(payload.ptyId) ?? false);
}

function collectPtyDataSubscriptionIds(): string[] {
  const ids = new Set(subscribedPtyDataIds);
  for (const ptyId of activeBoundCopyPinPtyDataIds() ?? []) ids.add(ptyId);
  for (const ptyId of pinnedRuntimeEvents.collectPinnedPtyDataSubscriptionIds()) {
    ids.add(ptyId);
  }
  return [...ids];
}

function syncPtyDataSubscriptions(settleBindingKey?: string | null): Promise<void> {
  // Until the active path opts into filtering, main-process delivery is
  // intentionally unrestricted. A pinned view must not narrow that legacy
  // stream merely by mounting; its own filter still applies in preload.
  if (!ptyDataSubscriptionsConfigured) return Promise.resolve();
  return ipcRenderer.invoke(IPC.ptyDataSubscriptions, {
    ptyIds: collectPtyDataSubscriptionIds(),
    ...(settleBindingKey ? { settleBindingKey } : {}),
  });
}

async function setPtyDataSubscriptions(
  args: { ptyIds?: string[] },
  pin?: OpenProjectBinding | null,
): Promise<void> {
  const ptyIds = normalizePtyDataSubscriptionIds(args?.ptyIds);
  if (pin && !isBoundCopyPin(pin)) {
    await pinnedRuntimeEvents.setPinnedPtyDataSubscriptions(pin, ptyIds);
    return;
  }
  ptyDataSubscriptionsConfigured = true;
  if (pin) {
    boundCopyPinPtyDataIds = { key: pin.key, ids: ptyIds };
    // A listener that started while this copy was another machine keeps its pump.
    pinnedRuntimeEvents.updateOpenPinnedPtyDataSubscriptions(pin, ptyIds);
  } else subscribedPtyDataIds = ptyIds;
  ensureRemoteRuntimeEventPump();
  await syncPtyDataSubscriptions(pin?.key ?? null);
}

function ensureRemoteRuntimeEventPump(): void {
  if (!hasRemoteRuntimeEventSubscribers()) return;
  if (remoteRuntimeEventTimer || remoteRuntimeEventInFlight) return;
  remoteRuntimeEventTimer = setTimeout(() => {
    remoteRuntimeEventTimer = null;
    void pollRemoteRuntimeEvents();
  }, 0);
}

// The active pump owns exactly one main-side subscription at a time. Without an
// explicit release, a binding the window switched away from keeps streaming
// dag_mutation/runtime events into a preload that discards them all,
// for up to the idle-expiry window, once per switch.
function releaseRuntimeEventSubscriptionForPreviousBinding(
  nextBinding: OpenProjectBinding | null,
): void {
  const previous = remoteRuntimeEventBinding;
  remoteRuntimeEventBinding = nextBinding;
  if (!previous || previous.key === nextBinding?.key) return;
  pinnedRuntimeEvents.releaseRuntimeEventSubscriptionIfUnpinned(previous);
}

/**
 * Asked when the last pinned pump on `pin` lets go of main's uncategorized
 * subscription, which the active pump shares when it reads the same binding.
 * True keeps it: the active pump still has listeners. With none, the release
 * goes ahead, and the pending keep-alive is dropped so the next listener
 * subscribes again at once (`ensureRemoteRuntimeEventPump` waits on a pending
 * timer, which on this computer is up to 45 s).
 */
function activeRuntimeEventPumpKeepsSubscription(pin: OpenProjectBinding): boolean {
  if (remoteRuntimeEventBindingKey !== pin.key) return false;
  if (hasRemoteRuntimeEventSubscribers()) return true;
  if (remoteRuntimeEventTimer) {
    clearTimeout(remoteRuntimeEventTimer);
    remoteRuntimeEventTimer = null;
  }
  return false;
}

function scheduleRemoteRuntimeEventPoll(delayMs: number): void {
  if (!hasRemoteRuntimeEventSubscribers()) return;
  if (remoteRuntimeEventTimer || remoteRuntimeEventInFlight) return;
  remoteRuntimeEventTimer = setTimeout(() => {
    remoteRuntimeEventTimer = null;
    void pollRemoteRuntimeEvents();
  }, delayMs);
}

function resumeRemoteRuntimeEventPollAfterReconnect(): void {
  if (!remoteRuntimeEventPollParked) return;
  remoteRuntimeEventPollParked = false;
  scheduleRemoteRuntimeEventPoll(0);
}

async function pollRemoteRuntimeEvents(): Promise<void> {
  if (remoteRuntimeEventInFlight || !hasRemoteRuntimeEventSubscribers()) return;
  remoteRuntimeEventInFlight = true;
  remoteRuntimeEventPollParked = false;
  let nextDelayMs: number | null = null;
  let pollingBindingKey: string | null = null;
  let pollingGeneration = projectBindingGeneration;
  try {
    const binding = await getProjectRuntimeBinding();
    if (!binding) {
      releaseRuntimeEventSubscriptionForPreviousBinding(null);
      remoteRuntimeEventCursor = 0;
      remoteRuntimeEventBindingKey = null;
      remoteRuntimeEventGeneration = projectBindingGeneration;
      remoteRuntimeEventEpoch = null;
      remoteRuntimeEventStartedAtMs = 0;
      remoteRuntimeEventReplaySuppressed = false;
      resetRemoteRuntimeEmptyPolls();
      resetRemoteRuntimeEventDedup(null);
      return;
    }

    if (
      remoteRuntimeEventBindingKey !== binding.key ||
      remoteRuntimeEventGeneration !== projectBindingGeneration
    ) {
      releaseRuntimeEventSubscriptionForPreviousBinding(binding);
      remoteRuntimeEventCursor = 0;
      remoteRuntimeEventBindingKey = binding.key;
      remoteRuntimeEventGeneration = projectBindingGeneration;
      remoteRuntimeEventEpoch = null;
      remoteRuntimeEventStartedAtMs =
        binding.kind === "local" ? Date.now() : 0;
      remoteRuntimeEventReplaySuppressed = binding.kind === "remote";
      resetRemoteRuntimeEmptyPolls();
      resetRemoteRuntimeEventDedup(binding.key);
    }

    pollingBindingKey = binding.key;
    pollingGeneration = projectBindingGeneration;
    if (binding.kind === "remote" && await remoteTargetGate.isDisconnected(binding.targetId)) {
      if (
        currentProjectBinding?.key !== pollingBindingKey ||
        projectBindingGeneration !== pollingGeneration
      ) {
        // The window switched projects during the read; poll the new one.
        nextDelayMs = 0;
        return;
      }
      // Parked, not failed: polling every 2s cannot reach a machine the person
      // disconnected. A snapshot that shows it connected again resumes it.
      remoteRuntimeEventPollParked = true;
      return;
    }
    const request = {
      cursor: remoteRuntimeEventCursor,
      limit: 100,
      ...(binding.kind === "remote" && remoteRuntimeEventReplaySuppressed && remoteRuntimeEventCursor === 0
        ? { replay: false }
        : {}),
    } satisfies RemoteRuntimeStreamEventsRequest;
    const suppressingInitialRemoteReplay =
      binding.kind === "remote" && request.replay === false;
    const batch =
      binding.kind === "remote"
        ? ((await ipcRenderer.invoke(IPC.remoteRuntimeStreamEvents, {
            id: binding.targetId,
            projectId: binding.projectId,
            request,
          })) as RemoteRuntimeStreamEventsResult)
        : ((await ipcRenderer.invoke(IPC.localRuntimeStreamEvents, {
            rootPath: binding.rootPath,
            request,
          })) as RemoteRuntimeStreamEventsResult);

    if (
      currentProjectBinding?.key !== pollingBindingKey ||
      projectBindingGeneration !== pollingGeneration
    ) {
      nextDelayMs = 0;
      return;
    }

    const batchEpoch = normalizePinnedRuntimeEventEpoch(batch.eventEpoch);
    if (batchEpoch) {
      const epochChanged = remoteRuntimeEventEpoch
        ? batchEpoch !== remoteRuntimeEventEpoch
        : remoteRuntimeEventCursor > 0;
      remoteRuntimeEventEpoch = batchEpoch;
      if (epochChanged) {
        remoteRuntimeEventCursor = 0;
        remoteRuntimeEventReplaySuppressed = binding.kind === "remote";
        resetRemoteRuntimeEmptyPolls();
        resetRemoteRuntimeEventDedup(binding.key);
        remoteRuntimeEventPollFailed = false;
        notifyActiveRuntimeEventResync();
        nextDelayMs = 0;
        return;
      }
    }
    const recoveredFromFailure = remoteRuntimeEventPollFailed;
    remoteRuntimeEventPollFailed = false;
    if (batch.gap === true) {
      resetRemoteRuntimeEventDedup(binding.key);
      resetRemoteRuntimeEmptyPolls();
    }
    if (batch.gap === true || recoveredFromFailure) notifyActiveRuntimeEventResync();

    remoteRuntimeEventCursor = Number.isFinite(batch.nextCursor)
      ? Math.max(0, Math.floor(batch.nextCursor))
      : remoteRuntimeEventCursor;
    if (suppressingInitialRemoteReplay) {
      remoteRuntimeEventReplaySuppressed = false;
    }

    for (const event of batch.events) {
      // The polled path reaches the renderer without passing through
      // `toRemoteRuntimeBufferedEvent`: the batch is cast, not normalized, so
      // the category guard is applied here too.
      if (!isRemoteRuntimeEventCategory(event.category)) continue;
      // `remoteRuntimeEventStartedAtMs` is 0 for remote bindings, so the shared
      // helper's zero guard already restricts this to local ones.
      if (isPinnedRuntimeEventStale(remoteRuntimeEventStartedAtMs, event.timestamp)) {
        continue;
      }
      if (!shouldDispatchRemoteRuntimeEvent(binding.key, event)) continue;
      dispatchRemoteRuntimeEventPayload(event.payload);
    }
    if (batch.hasMore) {
      resetRemoteRuntimeEmptyPolls();
      nextDelayMs = REMOTE_RUNTIME_EVENT_CATCH_UP_POLL_MS;
    } else if (batch.events.length > 0) {
      resetRemoteRuntimeEmptyPolls();
      nextDelayMs =
        binding.kind === "remote"
          ? REMOTE_RUNTIME_EVENT_ACTIVE_POLL_MS
          : LOCAL_RUNTIME_EVENT_KEEPALIVE_POLL_MS;
    } else if (binding.kind === "remote") {
      remoteRuntimeEmptyPollCount += 1;
      nextDelayMs =
        remoteRuntimeEmptyPollCount <= 1
          ? REMOTE_RUNTIME_EVENT_INITIAL_IDLE_POLL_MS
          : REMOTE_RUNTIME_EVENT_IDLE_POLL_MS;
    } else {
      // Local events come by push; this poll only keeps main's subscription.
      nextDelayMs = LOCAL_RUNTIME_EVENT_KEEPALIVE_POLL_MS;
    }
  } catch (error) {
    const stalePoll =
      pollingBindingKey != null &&
      (currentProjectBinding?.key !== pollingBindingKey ||
        projectBindingGeneration !== pollingGeneration);
    if (stalePoll) {
      nextDelayMs = 0;
    } else {
      console.warn("ADE runtime event polling failed", error);
      remoteRuntimeEventPollFailed = true;
      nextDelayMs = 2_000;
    }
  } finally {
    remoteRuntimeEventInFlight = false;
    if (remoteRuntimeEventRepollWhenDone) {
      remoteRuntimeEventRepollWhenDone = false;
      if (nextDelayMs != null) nextDelayMs = 0;
    }
    if (
      nextDelayMs != null &&
      hasRemoteRuntimeEventSubscribers() &&
      (currentProjectBinding?.kind === "remote" ||
        currentProjectBinding?.kind === "local") &&
      !remoteRuntimeEventTimer
    ) {
      scheduleRemoteRuntimeEventPoll(nextDelayMs);
    }
  }
}

function handleRemoteRuntimeEventNotification(value: unknown): void {
  const payload = toRemoteRuntimeEventNotificationPayload(value);
  if (!payload) return;
  pinnedRuntimeEvents.handlePinnedPtyRuntimeEventNotification(
    payload.bindingKey,
    payload.eventEpoch,
    payload.event,
  );
  pinnedRuntimeEvents.handlePinnedRuntimeEventNotification(
    payload.bindingKey,
    payload.eventEpoch,
    payload.event,
  );
  const binding = currentProjectBinding;
  if (!binding || payload.bindingKey !== binding.key) return;
  resetRemoteRuntimeEmptyPolls();
  const notificationEpoch = normalizePinnedRuntimeEventEpoch(payload.eventEpoch);
  if (notificationEpoch) {
    const epochChanged = remoteRuntimeEventEpoch
      ? notificationEpoch !== remoteRuntimeEventEpoch
      : remoteRuntimeEventCursor > 0 || remoteRuntimeSeenEventIds.size > 0;
    remoteRuntimeEventEpoch = notificationEpoch;
    if (epochChanged) {
      remoteRuntimeEventCursor = 0;
      remoteRuntimeEventReplaySuppressed = binding.kind === "remote";
      resetRemoteRuntimeEventDedup(binding.key);
      notifyActiveRuntimeEventResync();
    }
  }
  if (isPinnedRuntimeEventStale(remoteRuntimeEventStartedAtMs, payload.event.timestamp)) {
    return;
  }
  if (!shouldDispatchRemoteRuntimeEvent(payload.bindingKey, payload.event))
    return;
  dispatchRemoteRuntimeEventPayload(payload.event.payload);
}

function toRemoteRuntimeEventNotificationPayload(
  value: unknown,
): RemoteRuntimeEventNotificationPayload | null {
  if (!isRecord(value)) return null;
  const bindingKey =
    typeof value.bindingKey === "string" ? value.bindingKey : "";
  const event = toRemoteRuntimeBufferedEvent(value.event);
  const eventEpoch =
    typeof value.eventEpoch === "string" && value.eventEpoch.trim()
      ? value.eventEpoch.trim()
      : null;
  if (!bindingKey || !event) return null;
  return { bindingKey, event, ...(eventEpoch ? { eventEpoch } : {}) };
}

function toRemoteRuntimeBufferedEvent(
  value: unknown,
): RemoteRuntimeBufferedEvent | null {
  if (!isRecord(value)) return null;
  if (typeof value.id !== "number" || !Number.isFinite(value.id)) return null;
  if (typeof value.timestamp !== "string") return null;
  const category = value.category;
  if (!isRemoteRuntimeEventCategory(category)) {
    return null;
  }
  const payload = isRecord(value.payload) ? value.payload : {};
  return {
    id: Math.max(0, Math.floor(value.id)),
    timestamp: value.timestamp,
    category,
    payload,
  };
}

ipcRenderer.on(IPC.runtimeEvent, (_event, payload: unknown) => {
  handleRemoteRuntimeEventNotification(payload);
});

/**
 * Main says a runtime event stream of `bindingKey` ended by itself (its
 * runtime connection closed). The pumps on that copy poll now, which
 * subscribes again; a local pump would otherwise wait for its keep-alive.
 */
ipcRenderer.on(IPC.runtimeEventStreamEnded, (_event, payload: unknown) => {
  const bindingKey = isRecord(payload) && typeof payload.bindingKey === "string" ? payload.bindingKey : "";
  if (!bindingKey) return;
  pinnedRuntimeEvents.handlePinnedRuntimeStreamEnded(bindingKey);
  if (currentProjectBinding?.key !== bindingKey || remoteRuntimeEventPollParked) return;
  if (remoteRuntimeEventInFlight) {
    remoteRuntimeEventRepollWhenDone = true;
    return;
  }
  clearPendingRemoteRuntimeEventPoll();
  scheduleRemoteRuntimeEventPoll(0);
});

function dispatchRemoteRuntimeEventPayload(
  payload: Record<string, unknown>,
): void {
  // Not a domain: nothing subscribes to a head change, it only invalidates.
  if (payload.type === "lane_head_changed") clearGitReadCaches();
  dispatchRemoteRuntimeFanouts(REMOTE_RUNTIME_FANOUTS, payload);
}

function subscribeRemoteAgentChatEvents(
  cb: (payload: AgentChatEventEnvelope) => void,
): () => void {
  return remoteAgentChatEventFanout.subscribe(cb);
}

function subscribeRemoteSyncStatusEvents(
  cb: (payload: SyncStatusEventPayload) => void,
): () => void {
  return remoteSyncStatusEventFanout.subscribe(cb);
}

function subscribeRemoteSessionChangedEvents(
  cb: (payload: TerminalSessionChangedEvent) => void,
): () => void {
  return remoteSessionChangedFanout.subscribe(cb);
}

/**
 * The binding each lane delete this window started ran against, by lane id, so
 * its progress events carry their project after a tab switch
 * (`LaneDeleteEvent.origin`). Lane ids are unique, so a bounded map is enough.
 */
const laneDeleteOrigins = new Map<string, OpenProjectBinding | null>();
const MAX_LANE_DELETE_ORIGINS = 64;

function rememberLaneDeleteOrigin(laneId: string, binding: OpenProjectBinding | null): void {
  laneDeleteOrigins.delete(laneId);
  laneDeleteOrigins.set(laneId, binding);
  while (laneDeleteOrigins.size > MAX_LANE_DELETE_ORIGINS) {
    const oldest = laneDeleteOrigins.keys().next().value;
    if (oldest === undefined) break;
    laneDeleteOrigins.delete(oldest);
  }
}

function withLaneDeleteOrigin(event: LaneDeleteEvent): LaneDeleteEvent {
  const laneId = event?.progress?.laneId;
  if (!laneId || !laneDeleteOrigins.has(laneId)) {
    // Only an origin this preload recorded is trusted: a paired runtime that
    // sent its own could point Delete folder at a project on this machine.
    return event && typeof event === "object" && "origin" in event
      ? { ...event, origin: undefined }
      : event;
  }
  return { ...event, origin: laneDeleteOrigins.get(laneId) ?? null };
}

function subscribeRemoteLaneDeleteEvents(
  cb: (payload: LaneDeleteEvent) => void,
): () => void {
  return remoteLaneDeleteEventFanout.subscribe(cb);
}

function subscribeRemoteLaneLifecycleEvents(
  cb: (payload: LaneLifecycleEvent) => void,
): () => void {
  return remoteLaneLifecycleEventFanout.subscribe(cb);
}

function subscribeRemoteLaneRebaseEvents(
  cb: (payload: RebaseRunEventPayload) => void,
): () => void {
  return remoteLaneRebaseEventFanout.subscribe(cb);
}

function subscribeRemoteLaneEnvEvents(
  cb: (payload: LaneEnvInitEvent) => void,
): () => void {
  return remoteLaneEnvEventFanout.subscribe(cb);
}

function subscribeRemoteLanePortEvents(
  cb: (payload: PortAllocationEvent) => void,
): () => void {
  return remoteLanePortEventFanout.subscribe(cb);
}

function subscribeRemoteLaneProxyEvents(
  cb: (payload: LaneProxyEvent) => void,
): () => void {
  return remoteLaneProxyEventFanout.subscribe(cb);
}

function subscribeRemoteLaneOAuthEvents(
  cb: (payload: OAuthRedirectEvent) => void,
): () => void {
  return remoteLaneOAuthEventFanout.subscribe(cb);
}

function subscribeRemoteOpenCodeOAuthStatusEvents(
  cb: (payload: OpenCodeOAuthStatusEvent) => void,
): () => void {
  return remoteOpenCodeOAuthStatusFanout.subscribe(cb);
}

function subscribeRemotePiAuthStatusEvents(
  cb: (payload: PiAuthStatusEvent) => void,
): () => void {
  return remotePiAuthStatusFanout.subscribe(cb);
}

function subscribeRemoteCursorAuthStatusEvents(
  cb: (payload: CursorSdkAuthEvent) => void,
): () => void {
  return remoteCursorAuthStatusFanout.subscribe(cb);
}

function subscribeRemoteLaneDiagnosticsEvents(
  cb: (payload: RuntimeDiagnosticsEvent) => void,
): () => void {
  return remoteLaneDiagnosticsEventFanout.subscribe(cb);
}

function subscribeRemotePtyDataEvents(
  cb: (payload: PtyDataEvent) => void,
): () => void {
  return remotePtyDataEventFanout.subscribe(cb);
}

function subscribeRemotePtyExitEvents(
  cb: (payload: PtyExitEvent) => void,
): () => void {
  return remotePtyExitEventFanout.subscribe(cb);
}

function subscribeRemoteTestEvents(
  cb: (payload: TestEvent) => void,
): () => void {
  return remoteTestEventFanout.subscribe(cb);
}

function subscribeRemoteFileChangeEvents(
  cb: (payload: FileChangeEvent) => void,
): () => void {
  return remoteFileChangeEventFanout.subscribe(cb);
}

function subscribeRemotePrEvents(
  cb: (payload: PrEventPayload) => void,
): () => void {
  return remotePrEventFanout.subscribe(cb);
}

function subscribeRemoteProjectStateEvents(
  cb: (payload: AdeProjectEvent) => void,
): () => void {
  return remoteProjectStateEventFanout.subscribe(cb);
}

function subscribeRemoteUsageUpdateEvents(
  cb: (payload: UsageSnapshot) => void,
): () => void {
  return remoteUsageUpdateEventFanout.subscribe(cb);
}

function subscribeRemoteAutomationsEvents(
  cb: (payload: AutomationsEventPayload) => void,
): () => void {
  return remoteAutomationsEventFanout.subscribe(cb);
}

function subscribeRemoteConflictEvents(
  cb: (payload: ConflictEventPayload) => void,
): () => void {
  return remoteConflictEventFanout.subscribe(cb);
}

function subscribeRemoteGitHubStatusChangedEvents(
  cb: (payload: GitHubStatus) => void,
): () => void {
  return remoteGitHubStatusChangedFanout.subscribe(cb);
}

function subscribeRemoteComputerUseEvents(
  cb: (payload: ComputerUseEventPayload) => void,
): () => void {
  return remoteComputerUseEventFanout.subscribe(cb);
}

function subscribeRemoteIosSimulatorEvents(
  cb: (payload: IosSimulatorEventPayload) => void,
): () => void {
  return remoteIosSimulatorEventFanout.subscribe(cb);
}

function subscribeRemoteAppControlEvents(
  cb: (payload: AppControlEventPayload) => void,
): () => void {
  return remoteAppControlEventFanout.subscribe(cb);
}

/**
 * `ade ui show` requests. Without a pin: the runtime this window is bound to,
 * local or paired. With a pin: that session's machine, which is only a second
 * stream when it is not the window's own binding — the unpinned subscription
 * already hears that one, so a pin naming it adds nothing.
 */
function subscribeWorkToolShowRequests(
  cb: (payload: WorkToolShowRequest) => void,
  pin?: OpenProjectBinding | null,
): () => void {
  if (!pin) return remoteWorkToolShowRequestFanout.subscribe(cb);
  const removePinned = subscribePinnedProjectRuntimeEvents(
    pin,
    (payload) => toWrappedEvent<WorkToolShowRequest>(payload, WORK_TOOL_SHOW_REQUEST_EVENT),
    cb,
    "work tool show request",
  );
  return removePinned ?? (() => {});
}

/**
 * Dev servers starting and stopping on a lane's machine. Same routing as
 * {@link subscribeWorkToolShowRequests}: the bound runtime without a pin, the
 * session's machine with one.
 */
function subscribeDevServerEvents(
  cb: (payload: DevServerEvent) => void,
  pin?: OpenProjectBinding | null,
): () => void {
  if (!pin) return remoteDevServerEventFanout.subscribe(cb);
  const removePinned = subscribePinnedProjectRuntimeEvents(
    pin,
    (payload) => toWrappedEvent<DevServerEvent>(payload, DEV_SERVER_EVENT),
    cb,
    "dev server",
  );
  return removePinned ?? remoteDevServerEventFanout.subscribe(cb);
}

function subscribeAgentChatEvents(
  cb: (payload: AgentChatEventEnvelope) => void,
  pin?: OpenProjectBinding | null,
  options?: { forcePinned?: boolean },
): () => void {
  const forcePinned = Boolean(pin && options?.forcePinned === true);
  const removeLocal = forcePinned ? () => undefined : agentChatEventFanout(cb);
  if (pin && (forcePinned || pin.key !== currentProjectBinding?.key)) {
    const startedAtMs = pin.kind === "local" ? Date.now() : 0;
    // The pump takes both pushed and polled events and drops repeats itself.
    const stopPump = startPinnedRuntimeEventPump({
      pin,
      label: "chat",
      suppressReplay: pin.kind === "remote",
      dispatch: (event) => {
        if (isPinnedRuntimeEventStale(startedAtMs, event.timestamp)) return;
        const envelope = toAgentChatEventEnvelope(event.payload);
        if (!envelope) return;
        if (pin.kind === "local") agentChatSummaryCache.clear();
        cb(envelope);
      },
    });
    return () => {
      stopPump();
      removeLocal();
    };
  }
  const removeRemote = subscribeRemoteAgentChatEvents(cb);
  return () => {
    removeRemote();
    removeLocal();
  };
}

/**
 * A PTY listener through a pin that names the bound copy shares the active
 * stream. That stream follows the window, so when the window binds to another
 * copy the listener moves to its own copy's pump and takes its PTY ids along.
 * (A pinned listener whose copy becomes bound keeps its pump: it still hears
 * its copy.)
 */
function followBoundCopyPtyEvents(
  pin: OpenProjectBinding,
  subscribeActive: () => () => void,
  subscribePinned: () => () => void,
): () => void {
  let remove = subscribeActive();
  const pinKey = pin.key;
  const onBindingChanged = () => {
    if (currentProjectBinding?.key === pinKey) return;
    projectBindingChangedCallbacks.delete(onBindingChanged);
    remove();
    remove = subscribePinned();
    const entry = boundCopyPinPtyDataIds;
    if (!entry || entry.key !== pinKey) return;
    boundCopyPinPtyDataIds = null;
    void pinnedRuntimeEvents.setPinnedPtyDataSubscriptions(pin, entry.ids).catch((error: unknown) => {
      console.warn("[preload] could not move terminal output to its own machine", error);
    });
  };
  projectBindingChangedCallbacks.add(onBindingChanged);
  return () => {
    projectBindingChangedCallbacks.delete(onBindingChanged);
    remove();
  };
}

function subscribePtyDataEvents(
  cb: (payload: PtyDataEvent) => void,
  pin?: OpenProjectBinding | null,
): () => void {
  if (pin && !isBoundCopyPin(pin)) return pinnedRuntimeEvents.subscribePinnedPtyDataEvents(pin, cb);
  const subscribeActive = () => {
    const filteredCb = (payload: PtyDataEvent) => {
      if (shouldDispatchPtyDataEvent(payload)) cb(payload);
    };
    const removeLocal = ptyDataEventFanout(filteredCb);
    const removeRemote = subscribeRemotePtyDataEvents(filteredCb);
    return () => {
      removeRemote();
      removeLocal();
    };
  };
  // A pin that names the bound copy listens on the active stream, as no pin does.
  return pin
    ? followBoundCopyPtyEvents(pin, subscribeActive, () => pinnedRuntimeEvents.subscribePinnedPtyDataEvents(pin, cb))
    : subscribeActive();
}

function subscribePtyExitEvents(
  cb: (payload: PtyExitEvent) => void,
  pin?: OpenProjectBinding | null,
): () => void {
  if (pin && !isBoundCopyPin(pin)) return pinnedRuntimeEvents.subscribePinnedPtyExitEvents(pin, cb);
  const subscribeActive = () => {
    const removeLocal = ptyExitEventFanout(cb);
    const removeRemote = subscribeRemotePtyExitEvents(cb);
    return () => {
      removeRemote();
      removeLocal();
    };
  };
  return pin
    ? followBoundCopyPtyEvents(pin, subscribeActive, () => pinnedRuntimeEvents.subscribePinnedPtyExitEvents(pin, cb))
    : subscribeActive();
}

function subscribeUsageUpdateEvents(
  cb: (payload: UsageSnapshot) => void,
  pin?: OpenProjectBinding | null,
): () => void {
  const removePinned = subscribePinnedFanoutEvents(pin, remoteUsageUpdateEventFanout, cb, "usage.onUpdate");
  if (removePinned) return removePinned;
  const removeLocal = subscribeLocalUsageUpdateEvents((payload) => {
    if (!currentProjectBinding) cb(payload);
  });
  const removeRemote = subscribeRemoteUsageUpdateEvents((payload) => {
    if (currentProjectBinding) cb(payload);
  });
  return () => {
    removeRemote();
    removeLocal();
  };
}

function subscribeAutomationsEvents(
  cb: (payload: AutomationsEventPayload) => void,
  pin?: OpenProjectBinding | null,
): () => void {
  const removePinned = subscribePinnedFanoutEvents(pin, remoteAutomationsEventFanout, cb, "automations.onEvent");
  if (removePinned) return removePinned;
  const removeLocal = subscribeLocalAutomationsEvents(cb);
  const removeRemote = subscribeRemoteAutomationsEvents(cb);
  return () => {
    removeRemote();
    removeLocal();
  };
}

function subscribeConflictEvents(
  cb: (payload: ConflictEventPayload) => void,
  pin?: OpenProjectBinding | null,
): () => void {
  const removePinned = subscribePinnedFanoutEvents(pin, remoteConflictEventFanout, cb, "conflicts.onEvent");
  if (removePinned) return removePinned;
  const removeLocal = subscribeLocalConflictEvents(cb);
  const removeRemote = subscribeRemoteConflictEvents(cb);
  return () => {
    removeRemote();
    removeLocal();
  };
}

function isRebaseEventPayload(
  payload: ConflictEventPayload,
): payload is RebaseEventPayload {
  return (
    payload.type === "rebase-needs-updated" ||
    payload.type === "rebase-started" ||
    payload.type === "rebase-completed"
  );
}


function subscribePinnedProjectRuntimeEvents<T>(
  pin: OpenProjectBinding | null | undefined,
  decode: (payload: unknown) => T | null,
  cb: (payload: T) => void,
  label: string,
  onPayload?: () => void,
  onResync?: () => void,
  options?: { passiveKeepalive?: boolean },
): (() => void) | null {
  if (!pin || pin.key === currentProjectBinding?.key) return null;
  return startPinnedRuntimeEventPump({
    pin,
    label,
    suppressReplay: true,
    ...(onResync ? { onResync } : {}),
    ...(options?.passiveKeepalive ? { passiveKeepalive: true } : {}),
    dispatch: (event) => {
      const payload = decode(event.payload);
      if (!payload) return;
      onPayload?.();
      cb(payload);
    },
  });
}

/**
 * A domain that followed only the tab's machine, heard from `pin`'s machine:
 * the copy's shared pump when the pin names another copy. Returns null for no
 * pin or a pin that names the bound copy, and the caller keeps its unpinned
 * path (main's push plus the active pump). A call with no pin is noted once in
 * the dev tripwire as `sub:<member>`, like an unpinned call.
 */
function subscribePinnedFanoutEvents<T>(
  pin: OpenProjectBinding | null | undefined,
  fanout: RemoteRuntimeFanout<T>,
  cb: (payload: T) => void,
  member: string,
): (() => void) | null {
  if (!pin) noteDefaultMachineRoute("sub", member, `sub:${member}`);
  return subscribePinnedProjectRuntimeEvents(
    pin,
    (payload) => (isRecord(payload) ? fanout.decode(payload) : null),
    cb,
    member,
  );
}

function subscribeComputerUseEvents(
  cb: (payload: ComputerUseEventPayload) => void,
  pin?: OpenProjectBinding | null,
): () => void {
  const removePinned = subscribePinnedProjectRuntimeEvents(
    pin,
    (payload) => toWrappedEvent<ComputerUseEventPayload>(
      payload,
      "computer_use_event",
    ),
    cb,
    "computer use",
    () => computerUseOwnerSnapshotCache.clear(),
  );
  if (removePinned) return removePinned;
  const removeLocal = computerUseEventFanout(cb);
  const removeRemote = subscribeRemoteComputerUseEvents(cb);
  return () => {
    removeRemote();
    removeLocal();
  };
}

function subscribeIosSimulatorEvents(
  cb: (payload: IosSimulatorEventPayload) => void,
  pin?: OpenProjectBinding | null,
): () => void {
  // A pinned panel drives the simulator on the chat's machine, so it has to
  // hear that machine's session events. Without this it got status reads and
  // no live updates, and the bound machine's stream would describe a different
  // simulator entirely.
  const removePinned = subscribePinnedProjectRuntimeEvents(
    pin,
    (payload) => toWrappedEvent<IosSimulatorEventPayload>(
      payload,
      "ios_simulator_event",
    ),
    cb,
    "iOS simulator",
    clearIosSimulatorStatusCaches,
  );
  if (removePinned) return removePinned;
  const removeLocal = iosSimulatorEventFanout(cb);
  const removeRemote = subscribeRemoteIosSimulatorEvents(cb);
  return () => {
    removeRemote();
    removeLocal();
  };
}

/**
 * Events for a device that lives on the lane's machine: Mac Desktop's display
 * or the Android emulator.
 *
 * Same three arms as the simulator, and for the same reason: a panel pinned to
 * another machine has to hear THAT machine's device, and a project bound to a
 * remote runtime hears it over the runtime event pump. A Mac Desktop viewing
 * client on Windows or Linux only ever uses the last two — there is no local
 * service to fan out from — which is exactly what makes the tab work off macOS.
 * The fanouts are read on each subscribe, because they are made further down.
 */
function createDeviceEventSubscriber<T>(device: {
  /** The wrapped runtime event type (`mac_desktop_event`). */
  eventType: string;
  /** Names the device in the pinned subscription's log lines. */
  label: string;
  localFanout: () => (cb: (payload: T) => void) => () => void;
  remoteFanout: () => { subscribe: (cb: (payload: T) => void) => () => void };
}) {
  return (cb: (payload: T) => void, pin?: OpenProjectBinding | null): (() => void) => {
    const removePinned = subscribePinnedProjectRuntimeEvents(
      pin,
      (payload) => toWrappedEvent<T>(payload, device.eventType),
      cb,
      device.label,
    );
    if (removePinned) return removePinned;
    const removeLocal = device.localFanout()(cb);
    const removeRemote = device.remoteFanout().subscribe(cb);
    return () => {
      removeRemote();
      removeLocal();
    };
  };
}

const subscribeMacDesktopEvents = createDeviceEventSubscriber<MacDesktopEventPayload>({
  eventType: "mac_desktop_event",
  label: "Mac Desktop",
  localFanout: () => macDesktopEventFanout,
  remoteFanout: () => remoteMacDesktopEventFanout,
});

const subscribeAndroidEmulatorEvents = createDeviceEventSubscriber<AndroidEmulatorEvent>({
  eventType: "android_emulator_event",
  label: "Android emulator",
  localFanout: () => androidEmulatorEventFanout,
  remoteFanout: () => remoteAndroidEmulatorEventFanout,
});

/**
 * Turns a device's stream URL into one this desktop can open. The URL names
 * loopback on the machine that owns the device (the Mac with the display, the
 * machine running the emulator), which is not this machine whenever the lane
 * is remote; then a forward is opened, tagged with the device.
 */
function createLoopbackStreamUrlResolver(forwardTag: string) {
  return async (
    streamUrl: string | null,
    pin?: OpenProjectBinding | null,
  ): Promise<{ url: string | null; forwarded: boolean; error: string | null }> => {
    const text = (streamUrl ?? "").trim();
    if (!text) return { url: null, forwarded: false, error: null };
    try {
      const binding = pin ?? (await getProjectRuntimeBinding());
      if (binding?.kind !== "remote") {
        return { url: text, forwarded: false, error: null };
      }
      const parsed = parseLoopbackUrl(text);
      if (!parsed) return { url: text, forwarded: false, error: null };
      const forward = await ensureRemoteLoopbackForward(
        binding,
        parsed.port,
        `${binding.displayName}:${forwardTag}:${parsed.port}`,
      );
      return {
        url: rewriteUrlHostPort(text, forward.localHost, forward.localPort),
        forwarded: true,
        error: null,
      };
    } catch (error) {
      return {
        url: null,
        forwarded: false,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  };
}

const resolveAndroidEmulatorStreamUrl = createLoopbackStreamUrlResolver("android");
const resolveMacDesktopStreamUrl = createLoopbackStreamUrlResolver("mac-desktop");

/**
 * Lanes whose screencast frames a mounted viewer is painting, refcounted. Main
 * sends this window frames for these lanes only, so a lane an agent drives in
 * the background costs this renderer nothing. Main sends none until a viewer
 * holds a lane; the viewer reads its first picture with `getLatestFrame`.
 * A hold without a lane keys `*` and admits every lane's frames.
 */
const appControlFrameHoldCounts = new Map<string, number>();
/**
 * Held lanes on another machine, refcounted by `remoteAppControlFrameHoldKey`. Their frames
 * do not ride the runtime event stream: main reads them from that machine and
 * sends them on `IPC.appControlRemoteFrame` (`remoteAppControlFrames.ts`).
 */
const appControlRemoteFrameHolds = new Map<string, { hold: RemoteAppControlFrameHold; count: number }>();
let appControlFrameSyncQueued = false;

function syncAppControlFrameSubscriptions(): void {
  if (appControlFrameSyncQueued) return;
  appControlFrameSyncQueued = true;
  queueMicrotask(() => {
    appControlFrameSyncQueued = false;
    void ipcRenderer
      .invoke(IPC.appControlFrameSubscriptions, {
        laneIds: [...appControlFrameHoldCounts.keys()],
        remoteLanes: [...appControlRemoteFrameHolds.values()].map((entry) => entry.hold),
      })
      .catch(() => {});
  });
}

/**
 * `pin`: the machine the lane is on. Without one, the window's own binding:
 * a lane of a project on another machine is held there too.
 */
function holdAppControlFrames(laneId?: string | null, pin?: OpenProjectBinding | null): () => void {
  const lane = typeof laneId === "string" ? laneId.trim() : "";
  const key = lane || APP_CONTROL_FRAME_ALL_LANES;
  appControlFrameHoldCounts.set(key, (appControlFrameHoldCounts.get(key) ?? 0) + 1);
  const binding = pin ?? currentProjectBinding;
  const remoteHold: RemoteAppControlFrameHold | null = lane && binding?.kind === "remote"
    ? {
        bindingKey: binding.key,
        targetId: binding.targetId,
        projectId: binding.projectId,
        projectRootPath: binding.rootPath,
        laneId: lane,
      }
    : null;
  const remoteKey = remoteHold ? remoteAppControlFrameHoldKey(remoteHold) : null;
  if (remoteHold && remoteKey) {
    const held = appControlRemoteFrameHolds.get(remoteKey);
    if (held) held.count += 1;
    else appControlRemoteFrameHolds.set(remoteKey, { hold: remoteHold, count: 1 });
  }
  syncAppControlFrameSubscriptions();
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const remaining = (appControlFrameHoldCounts.get(key) ?? 1) - 1;
    if (remaining > 0) appControlFrameHoldCounts.set(key, remaining);
    else appControlFrameHoldCounts.delete(key);
    const held = remoteKey ? appControlRemoteFrameHolds.get(remoteKey) : undefined;
    if (remoteKey && held) {
      held.count -= 1;
      if (held.count <= 0) appControlRemoteFrameHolds.delete(remoteKey);
    }
    syncAppControlFrameSubscriptions();
  };
}

type PinnedAppControlFrameListener = {
  cb: (payload: AppControlEventPayload) => void;
  /** Subscribed while its pin was the window's own binding, so it hears that binding's fanout too. */
  hearsFanout: boolean;
};

/** Pinned App Control listeners by binding key, for the frames main reads from that machine. */
const pinnedAppControlFrameListeners = new Map<string, Set<PinnedAppControlFrameListener>>();

ipcRenderer.on(IPC.appControlRemoteFrame, (_event, payload: unknown) => {
  if (!isRecord(payload) || typeof payload.bindingKey !== "string" || !isRecord(payload.event)) return;
  const event = payload.event as AppControlEventPayload;
  if (event.type !== "frame" || !isRecord(event.frame)) return;
  // The window's own binding: its unpinned listeners hear the remote fanout.
  const isWindowBinding = currentProjectBinding?.key === payload.bindingKey;
  if (isWindowBinding) {
    remoteAppControlEventFanout.dispatch({ type: "app_control_event", event });
  }
  for (const listener of [...(pinnedAppControlFrameListeners.get(payload.bindingKey) ?? [])]) {
    // The fanout just gave it this frame.
    if (isWindowBinding && listener.hearsFanout) continue;
    try {
      listener.cb(event);
    } catch (error) {
      console.error("preload remote App Control frame listener failed", error);
    }
  }
});

function addPinnedAppControlFrameListener(
  bindingKey: string,
  listener: PinnedAppControlFrameListener,
): () => void {
  const listeners = pinnedAppControlFrameListeners.get(bindingKey) ?? new Set();
  listeners.add(listener);
  pinnedAppControlFrameListeners.set(bindingKey, listeners);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0 && pinnedAppControlFrameListeners.get(bindingKey) === listeners) {
      pinnedAppControlFrameListeners.delete(bindingKey);
    }
  };
}

function subscribeAppControlEvents(
  cb: (payload: AppControlEventPayload) => void,
  pin?: OpenProjectBinding | null,
): () => void {
  const removePinned = subscribePinnedProjectRuntimeEvents(
    pin,
    (payload) => toWrappedEvent<AppControlEventPayload>(
      payload,
      "app_control_event",
    ),
    cb,
    "App Control",
    () => appControlStatusCache.clear(),
  );
  // A pin on another machine: its frames come from main, not the event pump. Also
  // for a pin that is the window's binding now, so they go on after a tab switch.
  const removeFrames = pin?.kind === "remote"
    ? addPinnedAppControlFrameListener(pin.key, { cb, hearsFanout: !removePinned })
    : null;
  if (removePinned) {
    return () => {
      removeFrames?.();
      removePinned();
    };
  }
  const removeLocal = appControlEventFanout(cb);
  const removeRemote = subscribeRemoteAppControlEvents(cb);
  return () => {
    removeFrames?.();
    removeRemote();
    removeLocal();
  };
}

/**
 * Preview-stream subscriptions this renderer holds.
 *
 * The service refcounts them, so an unpaired start leaves a `capturePage()`
 * loop running for a card that no longer exists — which a renderer reload
 * (dev HMR, a crash-recover) would otherwise do every time, because React
 * cleanup never runs on an unload. `pagehide` is the one hook that does.
 */
const builtInBrowserPreviewSubscriptions = new Map<string, BuiltInBrowserProjectScopeArgs>();
let builtInBrowserPreviewUnloadHooked = false;

function trackBuiltInBrowserPreviewStream(
  tabId: string,
  args: BuiltInBrowserStartPreviewStreamArgs,
): void {
  if (!tabId) return;
  builtInBrowserPreviewSubscriptions.set(tabId, {
    ...(args.projectRoot == null ? {} : { projectRoot: args.projectRoot }),
    ...(args.tabCollection == null ? {} : { tabCollection: args.tabCollection }),
  });
  if (builtInBrowserPreviewUnloadHooked) return;
  builtInBrowserPreviewUnloadHooked = true;
  window.addEventListener("pagehide", () => {
    for (const [heldTabId, scope] of builtInBrowserPreviewSubscriptions) {
      // Best-effort and deliberately not awaited: the page is going away, and
      // the worst case is one loop that main tears down with the tab anyway.
      void ipcRenderer.invoke(IPC.builtInBrowserStopPreviewStream, { ...scope, tabId: heldTabId })
        .catch(() => {});
    }
    builtInBrowserPreviewSubscriptions.clear();
  });
}

function untrackBuiltInBrowserPreviewStream(tabId: string): void {
  builtInBrowserPreviewSubscriptions.delete(tabId);
}

function subscribeBuiltInBrowserEvents(
  cb: (payload: BuiltInBrowserEventPayload) => void,
  _pin?: OpenProjectBinding | null,
): () => void {
  // Unlike every sibling panel, the built-in browser is hosted by THIS desktop's
  // main process (it owns a WebContentsView); the runtime daemon only proxies
  // calls into it over the desktop bridge socket. There is no browser on the
  // pinned machine to describe — a remote pin drives THIS window's browser and
  // reaches the pinned machine's loopback ports through a port-forward — so
  // every pin, local or remote, reads the local IPC stream. What a remote pin
  // adds is `subscribeBuiltInBrowserRemoteRequests`: `ade browser open` run on
  // that machine has no browser of its own and hands the URL here instead.
  return builtInBrowserEventFanout(cb);
}

/**
 * A browser event of the machine a chat is pinned to: a forwarded open
 * (`built_in_browser_remote_request`) or an agent's command
 * (`built_in_browser_remote_call`). Only a remote pin can produce them: a local
 * runtime reaches the browser through the desktop bridge socket directly.
 */
function subscribePinnedBuiltInBrowserEvents<T>(
  eventType: string,
  fanout: { subscribe: (cb: (payload: T) => void) => () => void },
  label: string,
  cb: (payload: T) => void,
  pin?: OpenProjectBinding | null,
): () => void {
  if (pin?.kind !== "remote") return () => {};
  const removePinned = subscribePinnedProjectRuntimeEvents(
    pin,
    (payload) => toWrappedEvent<T>(payload, eventType),
    cb,
    label,
    undefined,
    undefined,
    { passiveKeepalive: true },
  );
  if (removePinned) return removePinned;
  /*
    The pin IS the window's active binding — a remote project tab reading its
    own runtime, which is the common case, not an edge one.

    `subscribePinnedProjectRuntimeEvents` returns null there rather than open a
    second stream against a runtime the shared pump already polls. The events
    then come from the window's remote fanout, which the pump feeds through
    `REMOTE_RUNTIME_FANOUTS`.
  */
  return fanout.subscribe(cb);
}

function subscribeBuiltInBrowserRemoteRequests(
  cb: (payload: BuiltInBrowserRemoteRequest) => void,
  pin?: OpenProjectBinding | null,
): () => void {
  return subscribePinnedBuiltInBrowserEvents(
    BUILT_IN_BROWSER_REMOTE_REQUEST_EVENT,
    remoteBuiltInBrowserRemoteRequestFanout,
    "built-in browser remote request",
    cb,
    pin,
  );
}

function subscribeBuiltInBrowserRemoteCalls(
  cb: (payload: BuiltInBrowserRemoteCall) => void,
  pin?: OpenProjectBinding | null,
): () => void {
  return subscribePinnedBuiltInBrowserEvents(
    BUILT_IN_BROWSER_REMOTE_CALL_EVENT,
    remoteBuiltInBrowserRemoteCallFanout,
    "built-in browser remote call",
    cb,
    pin,
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function toAgentChatEventEnvelope(
  payload: unknown,
): AgentChatEventEnvelope | null {
  if (!isRecord(payload)) return null;
  if (typeof payload.sessionId !== "string") return null;
  if (typeof payload.timestamp !== "string") return null;
  if (!isRecord(payload.event) || typeof payload.event.type !== "string")
    return null;
  return payload as unknown as AgentChatEventEnvelope;
}

function toTerminalSessionChangedEvent(
  payload: unknown,
): TerminalSessionChangedEvent | null {
  if (!isRecord(payload) || payload.type !== "terminal_session_changed")
    return null;
  const event = payload.event;
  if (!isRecord(event)) return null;
  if (typeof event.sessionId !== "string") return null;
  if (
    event.reason !== "meta-updated" &&
    event.reason !== "deleted" &&
    event.reason !== "created"
  )
    return null;
  return {
    sessionId: event.sessionId,
    reason: event.reason,
  };
}

/**
 * The `{ kind, event }` shape the auth-status domains use instead of the
 * ordinary `{ type, event }` wrapper. `guard` is the domain's own check on the
 * provider id; every one of them also requires a string `state`.
 */
function toAuthStatusEvent<T>(
  payload: Record<string, unknown>,
  kind: string,
  guard: (event: Record<string, unknown>) => boolean,
): T | null {
  if (payload.kind !== kind || !isRecord(payload.event)) return null;
  const event = payload.event;
  if (typeof event.state !== "string" || !guard(event)) return null;
  return event as unknown as T;
}

function toWrappedEvent<T>(payload: unknown, type: string): T | null {
  if (!isRecord(payload) || payload.type !== type || !isRecord(payload.event))
    return null;
  return payload.event as T;
}

function toAutomationsRuntimeEvent(
  payload: unknown,
): AutomationsEventPayload | null {
  if (!isRecord(payload)) return null;
  if (payload.source !== "automations") return null;
  if (
    payload.type !== "runs-updated" &&
    payload.type !== "webhook-status-updated" &&
    payload.type !== "ingress-updated" &&
    payload.type !== "webhook-deliveries-updated"
  ) {
    return null;
  }
  const event: Record<string, unknown> = { ...payload };
  delete event.source;
  return event as unknown as AutomationsEventPayload;
}

function toTestEvent(payload: unknown): TestEvent | null {
  if (!isRecord(payload) || typeof payload.type !== "string") return null;
  if (payload.type === "run") {
    const run = payload.run;
    if (!isRecord(run)) return null;
    if (typeof run.id !== "string" || typeof run.suiteId !== "string")
      return null;
    return payload as unknown as TestEvent;
  }
  if (payload.type === "log") {
    if (
      typeof payload.runId !== "string" ||
      typeof payload.suiteId !== "string"
    )
      return null;
    if (payload.stream !== "stdout" && payload.stream !== "stderr") return null;
    if (typeof payload.chunk !== "string" || typeof payload.ts !== "string")
      return null;
    return payload as unknown as TestEvent;
  }
  return null;
}

/** The reads a Git change (a commit, a branch move, a lane created) makes stale. */
const gitReadCaches: ReadonlyArray<{ clear: () => void; clearScope: (scopeKey: string) => void }> = [
  diffChangesCache,
  gitBranchesCache,
  lanesListCache,
  lanesListSnapshotsCache,
  sessionDeltaCache,
];

function clearGitReadCaches(): void {
  for (const cache of gitReadCaches) cache.clear();
}

function normalizeLaneIdArg(args: unknown): string {
  const raw = typeof args === "string"
    ? args
    : isRecord(args) && typeof args.laneId === "string"
      ? args.laneId
      : null;
  const laneId = raw?.trim();
  if (!laneId) throw new Error("laneId is required.");
  return laneId;
}

/** The project-scoped read caches; each keeps its entries per copy (`bindingScoped`). */
const projectScopedReadCaches: ReadonlyArray<{ clear: () => void; clearScope: (scopeKey: string) => void }> = [
  ...gitReadCaches,
  githubStatusCache,
  githubRemoteStatusCache,
  githubAppInstallationStatusCache,
  projectConfigSnapshotCache,
  aiStatusCache,
  agentChatSummaryCache,
  computerUseOwnerSnapshotCache,
  imageDataUrlCache,
  projectIconCache,
];

/**
 * Every copy's project-scoped reads: an open, a close, a disconnect or a
 * clear of the project's data, after which nothing kept may be served.
 */
function clearProjectScopedReadCaches(): void {
  for (const cache of projectScopedReadCaches) cache.clear();
  noteProjectBindingMoved();
}

/**
 * One copy's project-scoped reads: main reported a change to the project it
 * is bound to while keeping the same binding (a reopen, a rename). The other
 * copies' entries stay; their own changes reach them the same way.
 */
function clearProjectScopedReadCachesForScope(scopeKey: string): void {
  for (const cache of projectScopedReadCaches) cache.clearScope(scopeKey);
}

/**
 * A binding change keeps every copy's reads: the caches are keyed by copy, so
 * the window now reads the new copy's entries, and nothing read while the
 * change was on its way was kept. It is a fresh chance for the in-process
 * simulator service to exist (a project opened where before none was bound).
 * Without this the latch stayed true for the life of the preload and every
 * local Apple call kept reporting "needs an open project" even after one
 * opened.
 */
function noteProjectBindingMoved(): void {
  iosSimulatorLocalServiceMissing = false;
}

function clearIosSimulatorStatusCaches(): void {
  iosSimulatorStatusCache.clear();
  iosSimulatorDevicesCache.clear();
}

function getAiStatusCacheKey(args?: {
  refreshOpenCodeInventory?: boolean;
}): string {
  return serializeIpcCacheArgs({
    refreshOpenCodeInventory: args?.refreshOpenCodeInventory === true,
  });
}

async function clearAround<T>(
  clear: () => void,
  action: () => Promise<T>,
): Promise<T> {
  clear();
  try {
    return await action();
  } finally {
    clear();
  }
}

/**
 * The preload half of the "login changed" path. A sign-in that just
 * succeeded changes the saved logins, so the unpinned status cache drops and
 * the next read asks again; no caller has to pass `force` after a sign-in.
 */
async function clearAiStatusOnSignIn<T>(action: Promise<T>, succeeded: (result: T) => boolean): Promise<T> {
  const result = await action;
  if (succeeded(result)) aiStatusCache.clear();
  return result;
}

const loginSucceeded = (status: { state: string }): boolean => status.state === "succeeded";
const antigravitySignInSucceeded = (state: AntigravitySignInState): boolean => state.phase === "succeeded";

/** Starts a project transition; the answer ends it, once (a second call does nothing). */
function beginProjectRuntimeTransition(): () => void {
  if (projectRuntimeTransitionDepth === 0) {
    let release = () => {};
    const promise = new Promise<void>((resolve) => {
      release = resolve;
    });
    projectRuntimeTransitionSettled = { promise, release };
  }
  projectRuntimeTransitionDepth += 1;
  let ended = false;
  return () => {
    if (ended) return;
    ended = true;
    projectRuntimeTransitionDepth = Math.max(0, projectRuntimeTransitionDepth - 1);
    if (projectRuntimeTransitionDepth === 0 && projectRuntimeTransitionSettled) {
      const settled = projectRuntimeTransitionSettled;
      projectRuntimeTransitionSettled = null;
      settled.release();
    }
  };
}

async function runProjectRuntimeTransition<T>(
  action: () => Promise<T>,
): Promise<T> {
  const end = beginProjectRuntimeTransition();
  try {
    return await action();
  } finally {
    end();
  }
}

function createIpcEventFanout<T>(
  channel: string,
  beforeDispatch?: (payload: T) => void,
  /** False drops the payload before `beforeDispatch` and every subscriber. */
  accept?: (payload: T) => boolean,
): (cb: (payload: T) => void) => () => void {
  const callbacks = new Set<(payload: T) => void>();
  let subscribed = false;
  const listener = (_event: Electron.IpcRendererEvent, payload: T) => {
    if (accept && !accept(payload)) return;
    beforeDispatch?.(payload);
    for (const cb of [...callbacks]) {
      // Isolate subscribers: a single throwing listener must not abort
      // delivery to the rest of the fanout.
      try {
        cb(payload);
      } catch (error) {
        console.error(
          `preload IPC fanout listener failed for ${channel}`,
          error,
        );
      }
    }
  };

  return (cb: (payload: T) => void) => {
    callbacks.add(cb);
    if (!subscribed) {
      ipcRenderer.on(channel, listener);
      subscribed = true;
    }
    return () => {
      callbacks.delete(cb);
      if (callbacks.size === 0 && subscribed) {
        ipcRenderer.removeListener(channel, listener);
        subscribed = false;
      }
    };
  };
}

const agentChatEventFanout = createIpcEventFanout<AgentChatEventEnvelope>(
  IPC.agentChatEvent,
  // Streamed/background agent activity changes session state too — invalidate
  // the 1s summary cache before listeners can read a stale value.
  () => agentChatSummaryCache.clear(),
);
let computerUseMediaBaseUrl: Promise<string | null> | null = null;

const computerUseEventFanout = createIpcEventFanout<ComputerUseEventPayload>(
  IPC.computerUseEvent,
  () => computerUseOwnerSnapshotCache.clear(),
);
const iosSimulatorEventFanout = createIpcEventFanout<IosSimulatorEventPayload>(
  IPC.iosSimulatorEvent,
  () => clearIosSimulatorStatusCaches(),
);
const macDesktopEventFanout = createIpcEventFanout<MacDesktopEventPayload>(
  IPC.macDesktopEvent,
);
const androidEmulatorEventFanout = createIpcEventFanout<AndroidEmulatorEvent>(
  IPC.androidEmulatorEvent,
);
const cloudPhoneViewFrameFanout = createIpcEventFanout<CloudPhoneViewFrame>(
  IPC.cloudPhoneViewFrame,
);
const cloudPhoneViewStateFanout = createIpcEventFanout<CloudPhoneViewStateEvent>(
  IPC.cloudPhoneViewState,
);
const appControlEventFanout = createIpcEventFanout<AppControlEventPayload>(
  IPC.appControlEvent,
  () => appControlStatusCache.clear(),
);
const builtInBrowserEventFanout =
  createIpcEventFanout<BuiltInBrowserEventPayload>(
    IPC.builtInBrowserEvent,
    (event) => {
      // Preview frames stream at up to 12 FPS and carry no browser status
      // changes; clearing the status cache on every frame defeats caching.
      if (event?.type !== "preview-frame") builtInBrowserStatusCache.clear();
    },
  );
const builtInBrowserAgentAccessEventFanout =
  createIpcEventFanout<BuiltInBrowserAgentAccessSnapshot>(IPC.builtInBrowserAgentAccessEvent);
const projectStateEventFanout = createIpcEventFanout<AdeProjectEvent>(
  IPC.projectStateEvent,
);
const ptyDataEventFanout = createIpcEventFanout<PtyDataEvent>(IPC.ptyData);
// Many panes, chips and notices read these, and a second project surface (a
// tab moved to another computer's copy) mounts its own readers. One IPC
// listener per channel serves them all, so the count of readers never meets
// Node's listener limit.
const runtimeStatusFanout = createIpcEventFanout<LocalRuntimeStatus>(IPC.appRuntimeStatusChanged);
const remoteConnectionSnapshotFanout = createIpcEventFanout<RemoteRuntimeConnectionSnapshot>(
  IPC.remoteRuntimeConnectionSnapshotChanged,
);
// This computer's network came back or switched (Wi-Fi rejoined, a new
// network): main redials dropped machines at once instead of at their next
// backoff. Chromium tells each window; main merges the calls. No timer here.
if (typeof window !== "undefined") {
  const noteNetworkChanged = () => {
    void ipcRenderer.invoke(IPC.remoteRuntimeNetworkChanged).catch(() => {});
  };
  window.addEventListener("online", noteNetworkChanged);
  const connection = (navigator as Navigator & { connection?: EventTarget }).connection;
  connection?.addEventListener?.("change", noteNetworkChanged);
}
const ptyExitEventFanout = createIpcEventFanout<PtyExitEvent>(IPC.ptyExit);
// One IPC listener per window for each, however many tabs subscribe: every
// project tab adds a subscriber, and a listener per subscriber outgrows
// Electron's per-channel warning at the third tab. Each subscribe call passes
// its own callback, so two subscriptions of one function stay two.
const laneLifecycleEventFanout = createIpcEventFanout<LaneLifecycleEvent>(IPC.lanesLifecycleEvent);
const cloudStatusChangedFanout = createIpcEventFanout<unknown>(IPC.cloudStatusChanged);
// A sign-in or sign-out, another account, or a computer that rested and saved
// again: the ADE Cloud reads kept for this window are stale. The one fanout
// listener serves this and every `onChanged` subscriber.
cloudStatusChangedFanout(() => adeCloudAccountReader.clear());
const updateEventFanout = createIpcEventFanout<AutoUpdateSnapshot>(IPC.updateEvent);
const clientUpdateGateEventFanout = createIpcEventFanout<ClientUpdateGateState>(IPC.clientUpdateGateEvent);
const projectChangedFanout = createIpcEventFanout<ProjectInfo | null>(
  IPC.appProjectChanged,
  (project) => {
    // No project: nothing kept may be served.
    if (!project) {
      clearProjectScopedReadCaches();
      return;
    }
    // The project report of a switch this window asked for: the reads kept for
    // that copy are still that copy's (nothing was kept while it was on its
    // way). A report outside a switch is a change to the bound project itself
    // (a reopen, a move): drop its reads, keep the other copies'.
    if (windowBindingChanges.changesInFlight() > 0 || projectRuntimeTransitionDepth > 0) return;
    if (currentProjectBinding?.kind === "local" && currentProjectBinding.rootPath !== project.rootPath) {
      clearProjectScopedReadCaches();
      return;
    }
    clearProjectScopedReadCachesForScope(readCacheScopeKey());
  },
  // A report for a tab the user has left is not this window's project: the
  // renderer never hears it (`isSupersededProjectPush`).
  (project) => !windowBindingChanges.isSupersededProjectPush(project),
);
// Main's binding push. Subscribers hear it through `rememberProjectBinding`,
// which publishes to `projectBindingChangedCallbacks`; this fan-out only keeps
// one listener on the channel while anyone subscribes.
const projectBindingPushFanout = createIpcEventFanout<OpenProjectBinding | null>(
  IPC.appProjectBindingChanged,
  (payload) => {
    // A bind for a tab the user has already left (a remote open that a later
    // press replaced): main moves on to the newer request right after it.
    if (windowBindingChanges.isSupersededBindingPush(payload)) return;
    const previousScopeKey = readCacheScopeKey();
    rememberProjectBinding(payload);
    if (!payload) {
      clearProjectScopedReadCaches();
      return;
    }
    // A push that moves the window to another copy needs no clear: the read
    // caches are per copy. One that keeps the binding outside a switch this
    // window asked for is main re-sending it for a change to that project
    // (reopening the project it already had), which still invalidates that
    // copy's reads. Inside a switch it is the bind that was asked for.
    const keptBinding = previousScopeKey === readCacheScopeKey();
    if (keptBinding && windowBindingChanges.changesInFlight() === 0 && projectRuntimeTransitionDepth === 0) {
      clearProjectScopedReadCachesForScope(previousScopeKey);
    }
  },
);


function normalizeProviderInstanceListResult(
  result: ProviderInstance[] | { instances: ProviderInstance[] },
): ProviderInstance[] {
  return Array.isArray(result) ? result : result.instances;
}

function normalizeProviderInstanceResult(
  result: ProviderInstance | { instance: ProviderInstance },
): ProviderInstance {
  return isRecord(result) && "instance" in result
    ? result.instance as ProviderInstance
    : result as ProviderInstance;
}

function normalizeProviderLoginStatus(
  result: ProviderLoginStatus | { login: ProviderLoginStatus },
): ProviderLoginStatus {
  return isRecord(result) && "login" in result
    ? result.login as ProviderLoginStatus
    : result as ProviderLoginStatus;
}

function normalizeProviderInstanceSettingsResult(
  result: ProviderInstanceSettings | { settings: ProviderInstanceSettings },
): ProviderInstanceSettings {
  return isRecord(result) && "settings" in result
    ? result.settings as ProviderInstanceSettings
    : result as ProviderInstanceSettings;
}

function normalizeProviderInstanceLoginCommandResult(
  result: ProviderInstanceLoginCommand | { loginCommand: ProviderInstanceLoginCommand },
): ProviderInstanceLoginCommand {
  return isRecord(result) && "loginCommand" in result
    ? result.loginCommand as ProviderInstanceLoginCommand
    : result as ProviderInstanceLoginCommand;
}

// The quick prompt's key state. Main pushes it only while the quick prompt is
// on (when a page loads) or when it changes, so a window asks nothing for it
// at mount. The last push is kept for a listener that mounts after it.
let lastQuickPromptStatus: import("../shared/quickPrompt").QuickPromptStatus | null = null;
const quickPromptStatusListeners = new Set<(status: import("../shared/quickPrompt").QuickPromptStatus) => void>();
ipcRenderer.on(IPC.quickPromptStatusChanged, (_event, status: import("../shared/quickPrompt").QuickPromptStatus) => {
  lastQuickPromptStatus = status;
  for (const listener of quickPromptStatusListeners) listener(status);
});

// The notch's settings and whether it wants to hear about chats now. Pushed
// only when that changes, so a window asks nothing for it at mount.
let lastNotchStatus: import("../shared/notch").NotchStatus | null = null;
const notchStatusListeners = new Set<(status: import("../shared/notch").NotchStatus) => void>();
ipcRenderer.on(IPC.notchStatusChanged, (_event, status: import("../shared/notch").NotchStatus) => {
  lastNotchStatus = status;
  for (const listener of notchStatusListeners) listener(status);
});

// The bridge object is checked against the declared `Window["ade"]` contract so
// a preload signature that drifts from global.d.ts — a missing `pin` parameter,
// most of all — is a compile error instead of a renderer that silently talks to
// the wrong machine.
const adeBridge = {
  analytics: {
    capture: async (
      input: Omit<ProductAnalyticsCapture, "surface">,
    ): Promise<ProductAnalyticsCaptureResult> =>
      ipcRenderer.invoke(IPC.analyticsCapture, input),
    getStatus: async (): Promise<ProductAnalyticsStatus> =>
      ipcRenderer.invoke(IPC.analyticsGetStatus),
    setEnabled: async (enabled: boolean): Promise<ProductAnalyticsStatus> =>
      ipcRenderer.invoke(IPC.analyticsSetEnabled, enabled),
    // This desktop window's own replay settings; no pin (see registerSessionReplayIpc).
    getReplayConfig: async (): Promise<ProductAnalyticsReplayConfig | null> =>
      ipcRenderer.invoke(IPC.analyticsGetReplayConfig),
    // This desktop app's own in-app survey; no pin (see registerSurveyIpc).
    surveys: {
      getEligible: () => ipcRenderer.invoke(IPC.analyticsGetEligibleSurvey),
      record: (input) => ipcRenderer.invoke(IPC.analyticsSurveyEvent, input),
    } satisfies ProductSurveyBridge,
  },
  app: {
    // Synchronous so renderer platform gates (renderer/lib/platform.ts) can run
    // at module scope. navigator.platform cannot report the CPU architecture —
    // Chromium reports "Win32" on Windows on ARM too — and app.getInfo() only
    // answers after an IPC round trip.
    runtimeTarget: { platform: process.platform, arch: process.arch },
    // Which desktop this is, for requests addressed to the screen that sent
    // the chat's last message. Synchronous: event handlers compare against it.
    desktopClientId,
    // Also synchronous, and for the same reason: the shell header decides
    // whether to draw a channel badge (and whether to raise the early-build
    // notice) at first paint. Stable is the overwhelmingly common answer and
    // must not cost an IPC round trip to learn.
    packageChannel: resolvePackageChannelFromProcess({
      argv: process.argv,
      env: process.env,
    }),
    // The running build's update track, synchronous for the header label.
    updateTrack: resolveUpdateTrackFromArgv(process.argv),
    // The running build's version, synchronous for the boot splash's first paint.
    appVersion: resolveAppVersionFromArgv(process.argv),
    ping: async (): Promise<"pong"> => ipcRenderer.invoke(IPC.appPing),
    setDockBadgeCount: async (count: number): Promise<{ ok: true }> =>
      ipcRenderer.invoke(IPC.appSetDockBadgeCount, { count }),
    claimTurnChime: async (args: { key: string; onlyInBackground: boolean }): Promise<{ play: boolean }> =>
      ipcRenderer.invoke(IPC.appClaimTurnChime, args),
    setIgnoreMenuShortcuts: async (ignore: boolean): Promise<{ ok: true }> =>
      ipcRenderer.invoke(IPC.appSetIgnoreMenuShortcuts, { ignore }),
    getInfo: async (): Promise<AppInfo> => ipcRenderer.invoke(IPC.appGetInfo),
    refreshServiceHealth: async (): Promise<void> => ipcRenderer.invoke(IPC.appRefreshServiceHealth),
    getInstalledEditors: async (): Promise<EditorTarget[]> => ipcRenderer.invoke(IPC.appGetInstalledEditors),
    getInstalledBrowsers: async (): Promise<InstalledBrowser[]> =>
      ipcRenderer.invoke(IPC.appGetInstalledBrowsers),
    openInBrowser: async (args: { url: string; browserId: string }): Promise<void> =>
      ipcRenderer.invoke(IPC.appOpenInBrowser, args),
    getAppIcon: async (args: { name: string }): Promise<string | null> =>
      ipcRenderer.invoke(IPC.appGetAppIcon, args),
    // A closure per call: the fan-out keeps a Set, and one function passed
    // twice must still be two subscriptions.
    onRuntimeStatusChanged: (cb: (status: LocalRuntimeStatus) => void) =>
      runtimeStatusFanout((status) => cb(status)),
    getResourceUsage: async (args?: { fresh?: boolean }): Promise<AppResourceUsageSnapshot> =>
      ipcRenderer.invoke(IPC.appGetResourceUsage, args ?? null),
    getRuntimeHealth: async (): Promise<RuntimeHealthSnapshot> =>
      ipcRenderer.invoke(IPC.appGetRuntimeHealth),
    restartBackgroundService: async (): Promise<void> =>
      ipcRenderer.invoke(IPC.appRestartBackgroundService),
    onQuitPrompt: (cb: (request: QuitPromptRequest) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, payload: QuitPromptRequest) => cb(payload);
      ipcRenderer.on(IPC.appQuitPrompt, listener);
      return () => ipcRenderer.removeListener(IPC.appQuitPrompt, listener);
    },
    onQuitPromptDismiss: (cb: (requestId: string) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, requestId: string) => cb(requestId);
      ipcRenderer.on(IPC.appQuitPromptDismiss, listener);
      return () => ipcRenderer.removeListener(IPC.appQuitPromptDismiss, listener);
    },
    quitPromptShown: (requestId: string): void => ipcRenderer.send(IPC.appQuitPromptShown, requestId),
    answerQuitPrompt: async (answer: QuitPromptAnswer): Promise<QuitPromptRepairResult | null> =>
      ipcRenderer.invoke(IPC.appAnswerQuitPrompt, answer),
    getAskBeforeQuit: async (): Promise<boolean> => ipcRenderer.invoke(IPC.appGetAskBeforeQuit),
    setAskBeforeQuit: async (ask: boolean): Promise<boolean> => ipcRenderer.invoke(IPC.appSetAskBeforeQuit, ask),
    getBackgroundService: async (): Promise<BackgroundServiceSummary> =>
      ipcRenderer.invoke(IPC.appGetBackgroundService),
    stopBackgroundServiceAndQuit: async (request: StopBackgroundServiceRequest): Promise<StopBackgroundServiceResult> =>
      ipcRenderer.invoke(IPC.appStopBackgroundServiceAndQuit, request),
    getLatestRelease: async (): Promise<LatestReleaseInfo | null> =>
      ipcRenderer.invoke(IPC.appGetLatestRelease),
    getProject: async (): Promise<ProjectInfo | null> =>
      ipcRenderer.invoke(IPC.appGetProject),
    /**
     * A sign-out or another account: every per-copy read kept here goes, and a
     * read started before it does not refill a cache (`accountReadEpoch`).
     */
    dropAccountOwnedReads: (): void => {
      accountReadEpoch += 1;
      clearProjectScopedReadCaches();
    },
    getWindowSession: async (): Promise<{
      windowId: number | null;
      project: ProjectInfo | null;
      binding: OpenProjectBinding | null;
      openProjectTabs: ProjectInfo[];
      openProjectTabRoots?: string[];
      repositoryTabs?: SavedWindowRepositoryTabs | null;
    }> => {
      const session = (await ipcRenderer.invoke(IPC.appGetWindowSession)) as {
        windowId: number | null;
        project: ProjectInfo | null;
        binding: OpenProjectBinding | null;
        openProjectTabs?: ProjectInfo[];
        openProjectTabRoots?: string[];
        repositoryTabs?: SavedWindowRepositoryTabs | null;
      };
      rememberProjectBinding(session.binding);
      return { ...session, openProjectTabs: session.openProjectTabs ?? [] };
    },
    getWelcomeVideoState: async (): Promise<AppWelcomeVideoState> =>
      ipcRenderer.invoke(IPC.appGetWelcomeVideoState),
    markWelcomeVideoSeen: async (
      reason: "completed" | "dismissed",
    ): Promise<AppWelcomeVideoState> =>
      ipcRenderer.invoke(IPC.appMarkWelcomeVideoSeen, { reason }),
    discoverOnboardingProjects: async (): Promise<OnboardingProjectDiscovery> =>
      ipcRenderer.invoke(IPC.appDiscoverOnboardingProjects),
    addOnboardingProjects: async (rootPaths: string[]): Promise<RecentProjectSummary[]> =>
      ipcRenderer.invoke(IPC.appAddOnboardingProjects, { rootPaths }),
    listOnboardingProjectChats: async (rootPath: string): Promise<OnboardingProjectChat[]> =>
      ipcRenderer.invoke(IPC.appListOnboardingProjectChats, { rootPath }),
    resolveOnboardingFolder: async (folder: string): Promise<OnboardingProjectCandidate | null> =>
      ipcRenderer.invoke(IPC.appResolveOnboardingFolder, { folder }),
    getLaunchGateState: async (): Promise<{ resolved: boolean }> =>
      ipcRenderer.invoke(IPC.appGetLaunchGateState),
    resolveLaunchGate: async (): Promise<{ resolved: true }> =>
      ipcRenderer.invoke(IPC.appResolveLaunchGate),
    setWindowProjectTabs: async (
      rootPaths: string[],
    ): Promise<{ openProjectTabs: ProjectInfo[] }> =>
      ipcRenderer.invoke(IPC.appSetWindowProjectTabs, { rootPaths }),
    setWindowRepositoryTabs: async (tabs: SavedWindowRepositoryTabs): Promise<{ ok: true }> =>
      ipcRenderer.invoke(IPC.appSetWindowRepositoryTabs, { tabs }),
    newWindow: async (): Promise<{ windowId: number | null }> =>
      ipcRenderer.invoke(IPC.appNewWindow),
    openProjectInNewWindow: async (
      binding: OpenProjectBinding,
    ): Promise<{ windowId: number | null; project: ProjectInfo | null }> =>
      ipcRenderer.invoke(IPC.appOpenProjectInNewWindow, { binding }),
    /** Chrome-style project tab drag: start pulls the tab into its own window. */
    projectTabDragStart: async (args: {
      binding: OpenProjectBinding;
      grab: { x: number; y: number };
      moveSource: boolean;
      point: { x: number; y: number };
    }): Promise<{ windowId: number | null }> =>
      ipcRenderer.invoke(IPC.appProjectTabDragStart, args),
    projectTabDragMove: (point: { x: number; y: number }): void => {
      ipcRenderer.send(IPC.appProjectTabDragMove, point);
    },
    projectTabDragEnd: async (
      point: { x: number; y: number } | null,
    ): Promise<{ merged: boolean; intoSender: boolean }> =>
      ipcRenderer.invoke(IPC.appProjectTabDragEnd, { point }),
    onAdoptProjectTab: (cb: (request: ProjectTabAdoptRequest) => void) => {
      const listener = (
        _event: Electron.IpcRendererEvent,
        payload: ProjectTabAdoptRequest,
      ) => cb(payload);
      ipcRenderer.on(IPC.appAdoptProjectTab, listener);
      return () => ipcRenderer.removeListener(IPC.appAdoptProjectTab, listener);
    },
    closeWindow: async (
      windowId?: number | null,
    ): Promise<{ closed: boolean }> =>
      ipcRenderer.invoke(IPC.appCloseWindow, { windowId: windowId ?? null }),
    /**
     * The ordinary window close, prompt and all — what ⌘W does when no surface
     * in the renderer claimed the menu command for itself.
     */
    requestWindowClose: async (): Promise<{ requested: boolean }> =>
      ipcRenderer.invoke(IPC.appRequestWindowClose),
    /** Native-menu commands (⌘F, ⌘W) offered to the renderer first. */
    onMenuCommand: (cb: (command: AppMenuCommand) => void) =>
      subscribeAppCommand("menu", cb),
    onProjectChanged: (cb: (project: ProjectInfo | null) => void) =>
      projectChangedFanout(cb),
    onProjectBindingChanged: (
      cb: (binding: OpenProjectBinding | null) => void,
    ) => {
      projectBindingChangedCallbacks.add(cb);
      // A fresh callback per subscription: the fan-out counts subscribers by
      // callback, and a shared one would drop the listener at the first unsubscribe.
      const unsubscribe = projectBindingPushFanout(() => {});
      return () => {
        projectBindingChangedCallbacks.delete(cb);
        unsubscribe();
      };
    },
    openOwnedDeeplink: async (url: string): Promise<boolean> =>
      Boolean(await ipcRenderer.invoke(IPC.appOpenOwnedDeeplink, url)),
    onNavigate: (cb: (request: AppNavigationRequest) => void) => {
      appNavigateCallbacks.add(cb);
      for (const request of earlyAppNavigations.splice(0)) cb(request);
      return () => {
        appNavigateCallbacks.delete(cb);
      };
    },
    /** A link's open waits on the account: show "Opening…" while `pending`. */
    onNavigationPending: (cb: (event: { id: string; pending: boolean }) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, payload: { id: string; pending: boolean }) => cb(payload);
      ipcRenderer.on(IPC.appNavigationPending, listener);
      return () => {
        ipcRenderer.removeListener(IPC.appNavigationPending, listener);
      };
    },
    /** A link could not open: why, to show as a notice. */
    onNavigationFailed: (cb: (copy: AppNavigationFailure) => void) => {
      navigationFailureCallbacks.add(cb);
      for (const copy of earlyNavigationFailures.splice(0)) cb(copy);
      return () => {
        navigationFailureCallbacks.delete(cb);
      };
    },
    openExternal: async (url: string): Promise<void> =>
      ipcRenderer.invoke(IPC.appOpenExternal, { url }),
    /**
     * Open an OS settings pane by id. Deliberately not `openExternal(url)`:
     * `x-apple.systempreferences:` is outside the external-URL scheme
     * allowlist, so main resolves the id against a vetted table instead.
     */
    openSystemSettingsPane: async (
      paneId: SystemSettingsPaneId,
    ): Promise<AppOpenSystemSettingsPaneResult> =>
      ipcRenderer.invoke(IPC.appOpenSystemSettingsPane, { paneId } satisfies AppOpenSystemSettingsPaneArgs),
    /**
     * Open the Tailscale app on THIS computer (Settings > Account > Connections,
     * which shows this computer's own Tailscale). Machine-global: no pin.
     */
    openTailscale: async (): Promise<{ opened: boolean; message?: string }> =>
      ipcRenderer.invoke(IPC.appOpenTailscale),
    revealPath: async (path: string, pin?: OpenProjectBinding | null): Promise<void> => {
      await assertNotRemoteProjectPathAction("Reveal path", [path], pin);
      return ipcRenderer.invoke(IPC.appRevealPath, { path });
    },
    openPath: async (path: string, pin?: OpenProjectBinding | null): Promise<void> => {
      await assertNotRemoteProjectPathAction("Open path", [path], pin);
      return ipcRenderer.invoke(IPC.appOpenPath, { path });
    },
    writeClipboardText: async (text: string): Promise<void> =>
      ipcRenderer.invoke(IPC.appWriteClipboardText, { text }),
    readClipboardText: async (): Promise<string> =>
      ipcRenderer.invoke(IPC.appReadClipboardText),
    /** Windows: true when this desktop runs as administrator (see `ELEVATED_DESKTOP_MESSAGE`). */
    getElevatedDesktop: async (): Promise<boolean> =>
      ipcRenderer.invoke(IPC.appGetElevatedDesktop),
    onElevatedDesktopChanged: (cb: (elevated: boolean) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, elevated: boolean) => cb(elevated === true);
      ipcRenderer.on(IPC.appElevatedDesktopChanged, listener);
      return () => ipcRenderer.removeListener(IPC.appElevatedDesktopChanged, listener);
    },
    /**
     * The OS window's focus. Unlike `window` focus in the page, clicking into
     * a pane that is its own web view (the built-in browser) keeps it true.
     */
    onWindowFocusChanged: (cb: (focused: boolean) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, focused: boolean) => cb(focused === true);
      ipcRenderer.on(IPC.appWindowFocusChanged, listener);
      return () => ipcRenderer.removeListener(IPC.appWindowFocusChanged, listener);
    },
    hasClipboardImage: async (): Promise<boolean> =>
      ipcRenderer.invoke(IPC.appHasClipboardImage),
    readClipboardImage: async (): Promise<{
      data: string;
      filename: string;
      mimeType: string;
    } | null> => ipcRenderer.invoke(IPC.appReadClipboardImage),
    convertImageToJpeg: async (args: {
      data: string;
      filename: string;
      mimeType?: string | null;
    }): Promise<ConvertImageToJpegResult> =>
      ipcRenderer.invoke(IPC.appConvertImageToJpeg, args),
    saveClipboardImageAttachment: async (): Promise<{
      path: string;
      mimeType: string;
      previewDataUrl: string | null;
    } | null> => ipcRenderer.invoke(IPC.appSaveClipboardImageAttachment),
    getImageDataUrl: async (path: string, pin?: OpenProjectBinding | null): Promise<{ dataUrl: string }> => {
      await assertNotRemoteProjectPathAction("Read image file", [path], pin);
      return imageDataUrlCache.get(path);
    },
    writeClipboardImage: async (path: string, pin?: OpenProjectBinding | null): Promise<void> => {
      await assertNotRemoteProjectPathAction("Write clipboard image", [path], pin);
      return ipcRenderer.invoke(IPC.appWriteClipboardImage, { path });
    },
    openPathInEditor: async (args: {
      rootPath: string;
      relativePath?: string;
      target: OpenPathTarget;
      remote?: OpenPathInEditorRemote;
    }, pin?: OpenProjectBinding | null): Promise<void> => {
      const isRemoteSsh = isRemoteEditorOpenRequest(args.remote);
      if (!isRemoteSsh) {
        await assertNotRemoteProjectPathAction("Open path in editor", [
          args.rootPath,
        ], pin);
      }
      return ipcRenderer.invoke(IPC.appOpenPathInEditor, args);
    },
    logDebugEvent: (
      event: string,
      payload: Record<string, unknown> = {},
    ): void => ipcRenderer.send(IPC.appLogDebugEvent, { event, payload }),
    // This window's own memory, for a crash report; no pin (it is about this window).
    reportRendererMemory: (snapshot: RendererMemorySnapshot): void =>
      ipcRenderer.send(IPC.appReportRendererMemory, snapshot),
  },
  storage: {
    getPressure: async (): Promise<DiskPressureSnapshot> =>
      ipcRenderer.invoke(IPC.storageGetPressure),
    getSnapshot: async (
      args: { forceRefresh?: boolean; measureLanes?: boolean } = {},
      pin?: OpenProjectBinding | null,
    ): Promise<StorageSnapshot> =>
      callPinnedOrBoundRuntimeActionOr(pin, "storage", "getSnapshot", { args }, () =>
        ipcRenderer.invoke(IPC.storageGetSnapshot, args),
      ),
    compressNow: async (pin?: OpenProjectBinding | null): Promise<StorageCompressionResult> =>
      callPinnedOrBoundRuntimeActionOr(pin, "storage", "compressNow", { args: {} }, () =>
        ipcRenderer.invoke(IPC.storageCompressNow),
      ),
    runMaintenanceNow: async (pin?: OpenProjectBinding | null): Promise<MaintenanceRunReport> =>
      callPinnedOrBoundRuntimeActionOr(pin, "storage", "runMaintenanceNow", { args: {} }, () =>
        ipcRenderer.invoke(IPC.storageRunMaintenanceNow),
      ),
    deletedLaneChatsSummary: async (pin?: OpenProjectBinding | null): Promise<DeletedLaneChatsSummary> =>
      callPinnedOrBoundRuntimeActionOr(pin, "storage", "deletedLaneChatsSummary", { args: {} }, () =>
        ipcRenderer.invoke(IPC.storageDeletedLaneChatsSummary),
      ),
    laneBuildOutputRemoved: async (
      laneId: string,
      pin?: OpenProjectBinding | null,
    ): Promise<StorageItem["buildOutputRemoved"] | null> =>
      callPinnedOrBoundRuntimeActionOr(pin, "storage", "laneBuildOutputRemoved", { args: { laneId } }, () =>
        ipcRenderer.invoke(IPC.storageLaneBuildOutputRemoved, { laneId }),
      ),
    cleanupPreview: async (
      targets: StorageCleanupTarget[],
      pin?: OpenProjectBinding | null,
    ): Promise<StorageCleanupPreview> =>
      callPinnedOrBoundRuntimeActionOr(pin, "storage", "cleanupPreview", { args: { targets } }, () =>
        ipcRenderer.invoke(IPC.storageCleanupPreview, targets),
      ),
    cleanup: async (
      targets: StorageCleanupTarget[],
      opts: { preview: StorageCleanupPreview },
      pin?: OpenProjectBinding | null,
    ): Promise<StorageCleanupResult> =>
      callPinnedOrBoundRuntimeActionOr(pin, "storage", "cleanup", { args: { targets, preview: opts.preview } }, () =>
        ipcRenderer.invoke(IPC.storageCleanup, { targets, preview: opts.preview }),
      ),
  },
  projectHealth: {
    getReport: async (
      args: { forceRefresh?: boolean } = {},
      pin?: OpenProjectBinding | null,
    ): Promise<ProjectHealthReport> =>
      callPinnedOrBoundRuntimeActionOr(pin, "project_health", "getReport", { args }, () =>
        ipcRenderer.invoke(IPC.projectHealthGetReport, args),
      ),
    fix: async (args: ProjectHealthFixArgs, pin?: OpenProjectBinding | null): Promise<ProjectHealthFixResult> =>
      callPinnedOrBoundRuntimeActionOr(pin, "project_health", "fix", { args }, () =>
        ipcRenderer.invoke(IPC.projectHealthFix, args),
      ),
    ignore: async (args: ProjectHealthIgnoreArgs, pin?: OpenProjectBinding | null): Promise<ProjectHealthReport> =>
      callPinnedOrBoundRuntimeActionOr(pin, "project_health", "ignore", { args }, () =>
        ipcRenderer.invoke(IPC.projectHealthIgnore, args),
      ),
    unignore: async (args: ProjectHealthUnignoreArgs, pin?: OpenProjectBinding | null): Promise<ProjectHealthReport> =>
      callPinnedOrBoundRuntimeActionOr(pin, "project_health", "unignore", { args }, () =>
        ipcRenderer.invoke(IPC.projectHealthUnignore, args),
      ),
  },
  archive: {
    list: async (args: ArchiveListArgs = {}, pin?: OpenProjectBinding | null): Promise<ArchiveListResult> =>
      callPinnedOrBoundRuntimeActionOr(pin, "archive", "list", { args }, () =>
        ipcRenderer.invoke(IPC.archiveList, args),
      ),
    summary: async (args: ArchiveSummaryArgs = {}, pin?: OpenProjectBinding | null): Promise<ArchiveSummary> =>
      callPinnedOrBoundRuntimeActionOr(pin, "archive", "summary", { args }, () =>
        ipcRenderer.invoke(IPC.archiveSummary, args),
      ),
    restore: async (args: ArchiveActionArgs, pin?: OpenProjectBinding | null): Promise<ArchiveActionResult> =>
      callPinnedOrBoundRuntimeActionOr(pin, "archive", "restore", { args }, () =>
        ipcRenderer.invoke(IPC.archiveRestore, args),
      ),
    delete: async (args: ArchiveActionArgs, pin?: OpenProjectBinding | null): Promise<ArchiveActionResult> =>
      callPinnedOrBoundRuntimeActionOr(pin, "archive", "delete", { args }, () =>
        ipcRenderer.invoke(IPC.archiveDelete, args),
      ),
  },
  project: {
    openRepo: async (args?: { rootPath?: string; trustGitOwnership?: boolean }): Promise<ProjectInfo | null> => {
      // `clearAround` runs its cleanup callback both before AND after the
      // action. Nulling the binding inside that callback meant a successful
      // open clobbered the freshly-published binding (set by the
      // appProjectBindingChanged listener) and disabled runtime routing /
      // event pumping until another refresh restored it. Null once up front;
      // the listener handles the post-action update.
      const previousBinding = currentProjectBinding;
      detachProjectBindingForTransition();
      try {
        const project = await clearAround(
          () => {
            clearProjectScopedReadCaches();
          },
          () => runProjectRuntimeTransition(() =>
            ipcRenderer.invoke(IPC.projectOpenRepo, args ?? {}),
          ),
        );
        if (!project) {
          rememberProjectBinding(previousBinding);
        }
        return project;
      } catch (error) {
        rememberProjectBinding(previousBinding);
        throw error;
      }
    },
    chooseDirectory: async (
      args: { title?: string; defaultPath?: string } = {},
    ): Promise<string | null> =>
      ipcRenderer.invoke(IPC.projectChooseDirectory, args),
    browseDirectories: async (
      args: ProjectBrowseInput = {},
    ): Promise<ProjectBrowseResult> =>
      ipcRenderer.invoke(IPC.projectBrowseDirectories, args),
    getDetail: async (rootPath: string): Promise<ProjectDetail> =>
      ipcRenderer.invoke(IPC.projectGetDetail, { rootPath }),
    inspectPath: async (
      path: string,
      opts?: { fresh?: boolean },
    ): Promise<ProjectPathInspection> =>
      ipcRenderer.invoke(IPC.projectInspectPath, { path, fresh: opts?.fresh }),
    resolveIcon: async (rootPath: string): Promise<ProjectIcon> =>
      projectIconCache.get(rootPath),
    chooseIcon: async (rootPath: string): Promise<ProjectIcon | null> =>
      clearAround(
        () => {
          imageDataUrlCache.clear();
          projectIconCache.clear(rootPath);
        },
        () => ipcRenderer.invoke(IPC.projectChooseIcon, { rootPath }),
      ),
    removeIcon: async (rootPath: string): Promise<ProjectIcon> =>
      clearAround(
        () => {
          imageDataUrlCache.clear();
          projectIconCache.clear(rootPath);
        },
        () => ipcRenderer.invoke(IPC.projectRemoveIcon, { rootPath }),
      ),
    readDisplayNames: async (args: { scopes: string[]; roots: string[] }): Promise<ProjectDisplayNames> =>
      ipcRenderer.invoke(IPC.projectReadDisplayNames, args),
    setDisplayName: async (args: ProjectDisplayNameSetArgs): Promise<ProjectDisplayNameSetResult> =>
      ipcRenderer.invoke(IPC.projectSetDisplayName, args),
    getDroppedPath: (file: File): string => {
      try {
        return webUtils.getPathForFile(file);
      } catch {
        return "";
      }
    },
    openAdeFolder: async (): Promise<void> =>
      ipcRenderer.invoke(IPC.projectOpenAdeFolder),
    clearLocalData: async (
      args: ClearLocalAdeDataArgs = {},
      pin?: OpenProjectBinding | null,
    ): Promise<ClearLocalAdeDataResult> =>
      clearAround(
        () => clearProjectScopedReadCaches(),
        () =>
          callPinnedOrBoundRuntimeActionOr(pin,
            "ade_project",
            "clearLocalData",
            { args },
            () => ipcRenderer.invoke(IPC.projectClearLocalData, args),
          ),
      ),
    // A switch has several readers at once (tab strip, lanes, copies, the
    // draft's machines): they share one read (`recentProjectsReads`).
    listRecent: async (): Promise<RecentProjectSummary[]> =>
      recentProjectsReads.read(
        `${projectBindingGeneration}:${recentProjectsWriteSerial}`,
        () => ipcRenderer.invoke(IPC.projectListRecent) as Promise<RecentProjectSummary[]>,
      ),
    // This computer's folders as its brain registers them (Home's "Only on
    // this computer"). Machine-local: no pin.
    listThisComputer: async (): Promise<RecentProjectSummary[] | null> =>
      ipcRenderer.invoke(IPC.projectListThisComputer),
    // The account's project list as this computer's brain last read it, or
    // as a connected machine read it (a remote pin). A file read on that
    // machine: no server call.
    accountList: async (pin?: OpenProjectBinding | null): Promise<AccountProjectListResult> =>
      ipcRenderer.invoke(IPC.projectAccountList, pin?.kind === "remote" ? { targetId: pin.targetId } : {}),
    // The brain of the tab read a changed account project list. Machine-wide
    // news, so it follows the tab's runtime: no pin.
    onAccountListChanged: (cb: () => void): (() => void) =>
      remoteAccountProjectsChangedFanout.subscribe(() => cb()),
    accountAdd: async (origin: string): Promise<AccountProjectChangeResult> =>
      ipcRenderer.invoke(IPC.projectAccountAdd, { origin }),
    accountRemove: async (projectId: string): Promise<AccountProjectChangeResult> =>
      ipcRenderer.invoke(IPC.projectAccountRemove, { projectId }),
    findForRepo: async (args: {
      repoOwner: string;
      repoName: string;
    }): Promise<ProjectFindForRepoResult> =>
      ipcRenderer.invoke(IPC.projectFindForRepo, args),
    closeCurrent: async (): Promise<void> =>
      clearAround(
        () => {
          // A close ends a remote open still on its way and a failed open's front:
          // neither may bind the window after it.
          windowBindingChanges.supersedePendingRemoteOpen();
          windowBindingChanges.abandonPendingRemoteChanges();
          windowBindingChanges.clearFailedFront();
          detachProjectBindingForTransition();
          clearProjectScopedReadCaches();
        },
        () => runProjectRuntimeTransition(() =>
          ipcRenderer.invoke(IPC.projectCloseCurrent),
        ),
      ),
    switchToPath: async (rootPath: string): Promise<ProjectInfo> => {
      const normalizedRootPath = typeof rootPath === "string" ? rootPath.trim() : "";
      if (!normalizedRootPath) {
        throw new Error("Project root path is required.");
      }
      return runProjectRuntimeTransition(async () => {
        const previousBinding = currentProjectBinding;
        const nextBinding = localProjectBindingForRoot(normalizedRootPath);
        // This press replaces every remote open still on its way, and does
        // not wait for them (`abandonPendingRemoteChanges`).
        windowBindingChanges.supersedePendingRemoteOpen();
        windowBindingChanges.abandonPendingRemoteChanges();
        // Binding listeners run synchronously. Guard mutations before
        // publishing the optimistic target, through success or rollback.
        rememberProjectBinding(nextBinding);
        return windowBindingChanges.queue(
          "local",
          (binding) => binding.kind === "local" && binding.rootPath === normalizedRootPath,
          async (isLatest) => {
            try {
              // No clear around the switch: the read caches are per copy, and
              // none keeps an answer read while this change is on its way.
              const project = await ipcRenderer.invoke(IPC.projectSwitchToPath, { rootPath: normalizedRootPath }) as ProjectInfo;
              // A later press owns the binding now; this answer is only its project.
              if (isLatest()) {
                rememberProjectBinding(
                  project?.rootPath === nextBinding.rootPath
                    ? nextBinding
                    : localProjectBindingForRoot(project?.rootPath ?? normalizedRootPath),
                );
              }
              return project;
            } catch (error) {
              // Exactly what main holds, never this switch's optimistic binding
              // (or an earlier one's that nobody confirmed).
              if (isLatest()) await windowBindingChanges.adoptMainBinding(isLatest, previousBinding);
              throw error;
            }
          },
        );
      });
    },
    inspectRemoval: async (rootPath: string): Promise<ProjectRemovalReport> =>
      ipcRenderer.invoke(IPC.projectInspectRemoval, { rootPath }),
    // This computer's copy of a project, measured with no project open (Settings › Projects).
    getCopySize: async (rootPath: string): Promise<StorageCopySize> =>
      ipcRenderer.invoke(IPC.projectGetCopySize, { rootPath }),
    removeCopy: async (rootPath: string, request: ProjectRemovalRequest): Promise<ProjectRemovalOutcome> =>
      ipcRenderer.invoke(IPC.projectRemoveCopy, { rootPath, request }),
    retryOpen: async (rootPath: string): Promise<boolean> =>
      ipcRenderer.invoke(IPC.projectRetryOpen, { rootPath }),
    forgetRecent: async (keyOrRootPath: string): Promise<RecentProjectSummary[]> =>
      // For local recents the key equals the root path; for remote recents the
      // caller passes the remote key. Send both so the handler can match either.
      writeRecentProjects(() => ipcRenderer.invoke(IPC.projectForgetRecent, {
        key: keyOrRootPath,
        rootPath: keyOrRootPath,
      })),
    reorderRecent: async (
      orderedKeys: string[],
    ): Promise<RecentProjectSummary[]> =>
      writeRecentProjects(() => ipcRenderer.invoke(IPC.projectReorderRecent, { orderedPaths: orderedKeys })),
    setRecentPinned: async (
      key: string,
      pinned: boolean,
    ): Promise<RecentProjectSummary[]> =>
      writeRecentProjects(() => ipcRenderer.invoke(IPC.projectSetRecentPinned, { key, pinned })),
    createLocal: async (
      input: CreateProjectInput,
    ): Promise<CreateProjectResult> =>
      ipcRenderer.invoke(IPC.projectCreateLocal, input),
    clone: async (input: CloneProjectInput): Promise<CloneProjectResult> =>
      ipcRenderer.invoke(IPC.projectClone, input),
    getDefaultParentDir: async (): Promise<string> =>
      ipcRenderer.invoke(IPC.projectGetDefaultParentDir),
    getSnapshot: async (pin?: OpenProjectBinding | null): Promise<AdeProjectSnapshot> =>
      callPinnedOrBoundRuntimeActionOr(pin, "ade_project", "getSnapshot", {}, () =>
        ipcRenderer.invoke(IPC.projectStateGetSnapshot),
      ),
    initializeOrRepair: async (pin?: OpenProjectBinding | null): Promise<AdeCleanupResult> =>
      callPinnedOrBoundRuntimeActionOr(pin, "ade_project", "initializeOrRepair", {}, () =>
        ipcRenderer.invoke(IPC.projectStateInitializeOrRepair),
      ),
    runIntegrityCheck: async (pin?: OpenProjectBinding | null): Promise<AdeCleanupResult> =>
      callPinnedOrBoundRuntimeActionOr(pin, "ade_project", "runIntegrityCheck", {}, () =>
        ipcRenderer.invoke(IPC.projectStateRunIntegrityCheck),
      ),
    onMissing: (cb: (data: { rootPath: string; movedTo?: string }) => void) => {
      const listener = (
        _event: Electron.IpcRendererEvent,
        payload: { rootPath: string; movedTo?: string },
      ) => cb(payload);
      ipcRenderer.on(IPC.projectMissing, listener);
      return () => ipcRenderer.removeListener(IPC.projectMissing, listener);
    },
    onStateEvent: (cb: (event: AdeProjectEvent) => void, pin?: OpenProjectBinding | null) => {
      const removePinned = subscribePinnedFanoutEvents(pin, remoteProjectStateEventFanout, cb, "project.onStateEvent");
      if (removePinned) return removePinned;
      const removeLocal = projectStateEventFanout(cb);
      const removeRemote = subscribeRemoteProjectStateEvents(cb);
      return () => {
        removeRemote();
        removeLocal();
      };
    },
  },
  diagnostics: {
    autoReport: (context: DiagnosticReportRequestPayload): Promise<void> =>
      ipcRenderer.invoke(IPC.diagnosticsAutoReport, context),
    prepareReport: (context?: DiagnosticReportRequestPayload): Promise<DiagnosticsPrepareResult> =>
      ipcRenderer.invoke(IPC.diagnosticsPrepareReport, context),
    sendReport: (
      id: string,
      options?: DiagnosticsManualSendOptions,
    ): Promise<DiagnosticsManualSendResult> =>
      ipcRenderer.invoke(IPC.diagnosticsSendReport, id, options),
    discardReport: (id: string): Promise<void> =>
      ipcRenderer.invoke(IPC.diagnosticsDiscardReport, id),
    /** Whether a note sent with a report reaches anyone: main's Sentry client is running. */
    userFeedbackAvailable: process.argv.includes(SENTRY_ENABLED_ARGV),
    getSharing: (): Promise<DiagnosticsSharingStatus> =>
      ipcRenderer.invoke(IPC.diagnosticsGetSharing),
    setSharing: (enabled: boolean): Promise<DiagnosticsSharingStatus> =>
      ipcRenderer.invoke(IPC.diagnosticsSetSharing, { enabled }),
    revealReport: (reportPath: string): Promise<void> =>
      ipcRenderer.invoke(IPC.diagnosticsRevealReport, { reportPath }),
    /**
     * "I have shown these to the user." Main stops offering them; anything it
     * does not hear about is offered again next time a renderer subscribes.
     */
    ackAutoSent: (references: string[]): Promise<void> =>
      ipcRenderer.invoke(IPC.diagnosticsAckAutoSent, { references }),
    onAutoSent: (cb: (payload: DiagnosticsAutoSentPayload) => void) => {
      const listener = (
        _event: Electron.IpcRendererEvent,
        payload: DiagnosticsAutoSentPayload,
      ) => cb(payload);
      ipcRenderer.on(IPC.diagnosticsAutoSent, listener);
      // Subscribing is what asks for any send the brain made while no window
      // was listening, so a headless auto-send still gets its toast and nothing
      // has to poll for one. Registered before the call, so the reply cannot
      // arrive ahead of the listener.
      void ipcRenderer.invoke(IPC.diagnosticsFlushAutoSent).catch(() => undefined);
      return () => {
        ipcRenderer.removeListener(IPC.diagnosticsAutoSent, listener);
      };
    },
  },
  projectMove: {
    listVolumes: (): Promise<ProjectMoveVolume[]> => ipcRenderer.invoke(IPC.projectMoveListVolumes),
    preflight: (args: { projectRoot: string; destinationRoot: string }): Promise<ProjectMovePreflight> =>
      ipcRenderer.invoke(IPC.projectMovePreflight, args),
    start: (args: ProjectMoveStartArgs): Promise<ProjectMoveResult> => ipcRenderer.invoke(IPC.projectMoveStart, args),
    status: (projectRoot: string): Promise<ProjectMoveRecord | null> =>
      ipcRenderer.invoke(IPC.projectMoveStatus, { projectRoot }),
    attention: (): Promise<ProjectMoveAttention> => ipcRenderer.invoke(IPC.projectMoveAttention),
    cleanup: (args: ProjectMoveCleanupArgs): Promise<ProjectMoveRecord> => ipcRenderer.invoke(IPC.projectMoveCleanup, args),
    oldCopyChanges: (moveId: string): Promise<ProjectMoveOldCopyChanges> =>
      ipcRenderer.invoke(IPC.projectMoveOldCopyChanges, { moveId }),
    reveal: (args: { moveId: string; which: "original" | "moved" }): Promise<void> =>
      ipcRenderer.invoke(IPC.projectMoveReveal, args),
    chooseFolder: (defaultPath?: string): Promise<string | null> =>
      ipcRenderer.invoke(IPC.projectMoveChooseFolder, { defaultPath }),
    onProgress: (cb: (progress: ProjectMoveProgress) => void): (() => void) => {
      const listener = (_event: Electron.IpcRendererEvent, progress: ProjectMoveProgress) => cb(progress);
      ipcRenderer.on(IPC.projectMoveProgress, listener);
      return () => ipcRenderer.removeListener(IPC.projectMoveProgress, listener);
    },
  },
  recovery: {
    diagnose: (projectRoot: string): Promise<ProjectRecoveryDiagnosis> =>
      ipcRenderer.invoke(IPC.recoveryDiagnose, { projectRoot }),
    repair: (projectRoot: string): Promise<ProjectRepairReport> =>
      ipcRenderer.invoke(IPC.recoveryRepair, { projectRoot }),
    openBackgroundSettings: (): Promise<{ opened: boolean }> =>
      ipcRenderer.invoke(IPC.recoveryOpenBackgroundSettings),
    restoreProjectData: (projectRoot: string): Promise<ProjectDataRestoreResult> =>
      ipcRenderer.invoke(IPC.recoveryRestoreProjectData, { projectRoot }),
    startFresh: (projectRoot: string): Promise<void> =>
      ipcRenderer.invoke(IPC.recoveryStartFresh, { projectRoot }),
    projectDataStatus: (projectRoot?: string): Promise<ProjectDataStatus | null> =>
      ipcRenderer.invoke(IPC.recoveryProjectDataStatus, projectRoot ? { projectRoot } : {}),
    onProjectDataMissing: (cb: (payload: { projectRoot: string; status: ProjectDataProblem }) => void): (() => void) => {
      const listener = (_event: Electron.IpcRendererEvent, payload: { projectRoot: string; status: ProjectDataProblem }) => cb(payload);
      ipcRenderer.on(IPC.recoveryProjectDataMissing, listener);
      return () => ipcRenderer.removeListener(IPC.recoveryProjectDataMissing, listener);
    },
    onRepairStep: (
      cb: (payload: { projectRoot: string; step: RepairStepResult }) => void,
    ): (() => void) => {
      const listener = (
        _event: Electron.IpcRendererEvent,
        payload: { projectRoot: string; step: RepairStepResult },
      ) => cb(payload);
      ipcRenderer.on(IPC.recoveryRepairStep, listener);
      return () => ipcRenderer.removeListener(IPC.recoveryRepairStep, listener);
    },
  },
  machineReset: {
    plan: (): Promise<MachineResetPlan> => ipcRenderer.invoke(IPC.machineResetPlan),
    start: (options: MachineResetOptions): Promise<{ started: boolean; cancelled?: boolean; error?: string }> =>
      ipcRenderer.invoke(IPC.machineResetStart, options),
    chooseRescueDir: (): Promise<string | null> => ipcRenderer.invoke(IPC.machineResetChooseRescueDir),
  },
  remoteRuntime: {
    listTargets: async (): Promise<RemoteRuntimeTarget[]> =>
      ipcRenderer.invoke(IPC.remoteRuntimeListTargets),
    /** The account computer and project a link to something in `binding` names. */
    linkOwnership: async (binding: OpenProjectBinding | null): Promise<DeeplinkOwnership | null> =>
      ipcRenderer.invoke(IPC.remoteRuntimeLinkOwnership, { binding }),
    getConnectionSnapshot: async (): Promise<RemoteRuntimeConnectionSnapshot> =>
      ipcRenderer.invoke(IPC.remoteRuntimeGetConnectionSnapshot),
    onConnectionSnapshotChanged: (
      cb: (snapshot: RemoteRuntimeConnectionSnapshot) => void,
    ) => remoteConnectionSnapshotFanout((snapshot) => cb(snapshot)),
    listDiscoveredMachines: async (): Promise<
      RemoteRuntimeDiscoveryResult
    > => ipcRenderer.invoke(IPC.remoteRuntimeListDiscoveredMachines),
    parsePairingInput: async (
      text: string,
    ): Promise<RemoteRuntimeParsedPairingInput> =>
      ipcRenderer.invoke(IPC.remoteRuntimeParsePairingInput, { text }),
    pairWithMachine: async (
      args: RemoteRuntimePairWithMachineArgs,
    ): Promise<RemoteRuntimePairWithMachineResult> =>
      ipcRenderer.invoke(IPC.remoteRuntimePairWithMachine, args),
    getLocalPairingInfo: async (): Promise<RemoteRuntimeLocalPairingInfo> =>
      ipcRenderer.invoke(IPC.remoteRuntimeGetLocalPairingInfo),
    runDoctor: async (id: string): Promise<RemoteRuntimeDoctorResult> =>
      ipcRenderer.invoke(IPC.remoteRuntimeRunDoctor, { id }),
    checkReachability: async (id: string): Promise<HostReachabilityReport> =>
      ipcRenderer.invoke(IPC.remoteRuntimeCheckReachability, { id }),
    saveTarget: async (
      input: RemoteRuntimeTargetInput,
    ): Promise<RemoteRuntimeTarget> =>
      ipcRenderer.invoke(IPC.remoteRuntimeSaveTarget, input),
    setAutoConnect: async (
      id: string,
      enabled: boolean,
    ): Promise<RemoteRuntimeTarget> =>
      ipcRenderer.invoke(IPC.remoteRuntimeSetAutoConnect, { id, enabled }),
    setSlowLinkMode: async (
      id: string,
      mode: SlowLinkPreference,
    ): Promise<RemoteRuntimeTarget> =>
      ipcRenderer.invoke(IPC.remoteRuntimeSetSlowLinkMode, { id, mode }),
    removeTarget: async (id: string): Promise<{ removed: boolean }> =>
      ipcRenderer.invoke(IPC.remoteRuntimeRemoveTarget, { id }),
    getSshHostKeyTrust: async (
      id: string,
    ): Promise<RemoteRuntimeSshHostKeyTrustStatus> =>
      ipcRenderer.invoke(IPC.remoteRuntimeGetSshHostKeyTrust, { id }),
    trustSshHostKey: async (
      id: string,
      fingerprintSha256: string,
    ): Promise<RemoteRuntimeTrustSshHostKeyResult> =>
      ipcRenderer.invoke(IPC.remoteRuntimeTrustSshHostKey, {
        id,
        fingerprintSha256,
      }),
    connect: async (id: string): Promise<RemoteRuntimeConnectResult> =>
      ipcRenderer.invoke(IPC.remoteRuntimeConnect, { id }),
    updateAndRestart: async (
      id: string,
      targetVersion?: string | null,
    ): Promise<RemoteRuntimeUpdateAndRestartResult> =>
      ipcRenderer.invoke(IPC.remoteRuntimeUpdateAndRestart, {
        id,
        targetVersion: targetVersion ?? null,
      }),
    switchUpdateTrack: async (
      id: string,
      track: UpdateTrack,
    ): Promise<RemoteRuntimeUpdateAndRestartResult> =>
      ipcRenderer.invoke(IPC.remoteRuntimeSwitchUpdateTrack, { id, track }),
    getUpdateImpact: async (id: string): Promise<UpdateImpact> =>
      ipcRenderer.invoke(IPC.remoteRuntimeGetUpdateImpact, { id }),
    listProjects: async (id: string): Promise<RemoteRuntimeProjectRecord[]> =>
      ipcRenderer.invoke(IPC.remoteRuntimeListProjects, { id }),
    addProject: async (
      id: string,
      rootPath: string,
    ): Promise<RemoteRuntimeProjectRecord> =>
      ipcRenderer.invoke(IPC.remoteRuntimeAddProject, { id, rootPath }),
    browseDirectories: async (
      id: string,
      args: ProjectBrowseInput = {},
    ): Promise<ProjectBrowseResult> =>
      ipcRenderer.invoke(IPC.remoteRuntimeBrowseDirectories, { id, args }),
    getProjectDetail: async (
      id: string,
      rootPath: string,
    ): Promise<ProjectDetail> =>
      ipcRenderer.invoke(IPC.remoteRuntimeGetProjectDetail, { id, rootPath }),
    chooseProjectIcon: async (
      id: string,
      rootPath: string,
    ): Promise<ProjectIcon | null> =>
      ipcRenderer.invoke(IPC.remoteRuntimeChooseProjectIcon, { id, rootPath }),
    removeProjectIcon: async (
      id: string,
      rootPath: string,
    ): Promise<ProjectIcon | null> =>
      ipcRenderer.invoke(IPC.remoteRuntimeRemoveProjectIcon, { id, rootPath }),
    inspectProjectRemoval: async (
      id: string,
      projectId: string,
    ): Promise<RemoteProjectRemovalInspection> =>
      ipcRenderer.invoke(IPC.remoteRuntimeInspectProjectRemoval, { id, projectId }),
    getProjectCopySize: async (id: string, projectId: string): Promise<RemoteProjectCopySize> =>
      ipcRenderer.invoke(IPC.remoteRuntimeGetProjectCopySize, { id, projectId }),
    removeProjectCopy: async (
      id: string,
      projectId: string,
      request: ProjectRemovalRequest,
    ): Promise<ProjectRemovalOutcome> =>
      ipcRenderer.invoke(IPC.remoteRuntimeRemoveProjectCopy, { id, projectId, request }),
    getDefaultParentDir: async (id: string): Promise<string> =>
      ipcRenderer.invoke(IPC.remoteRuntimeGetDefaultParentDir, { id }),
    getHandoffStoragePreflight: async (
      id: string,
      input: RemoteRuntimeHandoffStoragePreflightArgs,
    ): Promise<RemoteRuntimeHandoffStoragePreflightResult> =>
      ipcRenderer.invoke(IPC.remoteRuntimeGetHandoffStoragePreflight, { id, input }),
    createProject: async (
      id: string,
      input: CreateProjectInput,
    ): Promise<RemoteRuntimeProjectRecord> =>
      ipcRenderer.invoke(IPC.remoteRuntimeCreateProject, { id, input }),
    cloneProject: async (
      id: string,
      input: CloneProjectInput,
      options?: RemoteRuntimeCloneProjectOptions,
    ): Promise<RemoteRuntimeProjectRecord> =>
      ipcRenderer.invoke(IPC.remoteRuntimeCloneProject, { id, input, options }),
    listMyGitHubRepos: async (
      id: string,
      input: ListMyGitHubReposInput = {},
    ): Promise<ListMyGitHubReposResult> =>
      ipcRenderer.invoke(IPC.remoteRuntimeListMyGitHubRepos, { id, input }),
    openProject: (
      id: string,
      projectId: string,
      adeCloud?: OpenProjectBinding | null,
      options?: { frontOnFailure?: OpenProjectBinding | null },
    ): Promise<OpenProjectBinding> => openRemoteProject(id, projectId, adeCloud, options),
    /**
     * Gives up the remote open still on its way (the cover's Cancel, Escape):
     * it is abandoned as a press abandons it, so its late answer binds
     * nothing, and the window's binding is the tab the renderer shows, which
     * main still holds.
     */
    cancelOpen: (): void => {
      if (!windowBindingChanges.activeRemoteOpen()) return;
      windowBindingChanges.supersedePendingRemoteOpen();
      windowBindingChanges.abandonPendingRemoteChanges();
      rememberProjectBinding(publishedProjectBinding);
    },
    /** The tab in front whose own open failed, for its "Can't reach" banner; null when none. */
    failedFront: () => windowBindingChanges.failedFrontSummary(),
    onFailedFrontChanged: (cb: (front: FailedFrontSummary | null) => void): (() => void) =>
      windowBindingChanges.onFailedFrontChanged(cb),
    callAction: async (
      id: string,
      projectId: string,
      request: RemoteRuntimeActionRequest,
    ): Promise<RemoteRuntimeActionResult> =>
      remoteTargetGate.invoke(IPC.remoteRuntimeCallAction, id, {
        id,
        projectId,
        request,
      }),
    streamEvents: async (
      id: string,
      projectId: string,
      request: RemoteRuntimeStreamEventsRequest = {},
    ): Promise<RemoteRuntimeStreamEventsResult> =>
      remoteTargetGate.invoke(IPC.remoteRuntimeStreamEvents, id, {
        id,
        projectId,
        request,
      }),
    disconnect: async (
      id: string,
      options: { manual?: boolean } = {},
    ): Promise<{ disconnected: boolean }> => {
      const trimmedId = typeof id === "string" ? id.trim() : "";
      const manual = options.manual !== false;
      const result = (await ipcRenderer.invoke(IPC.remoteRuntimeDisconnect, {
        id: trimmedId,
        manual,
      })) as { disconnected: boolean };
      if (
        manual &&
        result.disconnected &&
        currentProjectBinding?.kind === "remote" &&
        currentProjectBinding.targetId === trimmedId
      ) {
        rememberProjectBinding(null);
        clearProjectScopedReadCaches();
      }
      return result;
    },
  },
  /**
   * DAEX Scouts (`shared/types/bots.ts`). `list` and `registryWrite` are the
   * account's registry: no pin, nothing woken. `call` goes to the scout's home
   * and only there: `target` is required, and main refuses a call without one
   * rather than sending it to this window's machine.
   */
  bots: {
    list: async (): Promise<AccountSettingsResult<BotRegistryParse>> => ipcRenderer.invoke(IPC.botsList),
    registryWrite: async (write: BotRegistryChange): Promise<AccountSettingsResult<true>> =>
      ipcRenderer.invoke(IPC.botsRegistryWrite, write),
    call: async <T = unknown>(request: BotsCallRequest, target: BotMachineTarget): Promise<T> =>
      ipcRenderer.invoke(IPC.botsCall, request, target ?? null) as Promise<T>,
    // A plain chat made a scout on the chat's machine (`botCallRouter.adoptChat`).
    adoptChat: async (request: { target: BotMachineTarget; sessionId: string; name: string; look?: BotLook | null }): Promise<{ botId: BotId; sessionId: string }> =>
      ipcRenderer.invoke(IPC.botsAdoptChat, request) as Promise<{ botId: BotId; sessionId: string }>,
    // A scout's "needs you" or notice as this desktop's system notification (`botDesktopAlert`).
    alert: async (request: { botId: BotId; kind: "needs_you" | "message"; name: string; at: string; line?: string | null }): Promise<void> => {
      await ipcRenderer.invoke(IPC.botsAlert, request);
    },
    /**
     * Registry and status changes, from main: this computer's brain's scout
     * stream (any machine's registry change, this brain's scouts' status) and
     * this window's own writes. While that stream is down, or the brain is too
     * old for it, a registry change arrives as the account settings change
     * notice of the runtime this window streams from instead, so each change
     * comes once (no poll either way).
     */
    onEvent: (cb: (event: BotEvent) => void): (() => void) => {
      let live = false;
      let stateHeard = false;
      const listener = (_event: Electron.IpcRendererEvent, payload: BotEvent | null, state?: { live?: unknown }) => {
        if (state && typeof state.live === "boolean") {
          live = state.live;
          stateHeard = true;
        }
        if (payload) cb(payload);
      };
      ipcRenderer.on(IPC.botsEvent, listener);
      void (ipcRenderer.invoke(IPC.botsEventStreamLive) as Promise<unknown>).then((value) => {
        // A pushed state is newer than this answer.
        if (!stateHeard) live = value === true;
      }, () => {});
      const removeSettings = remoteAccountSettingsChangedFanout.subscribe(() => {
        if (!live) cb({ kind: "registry" });
      });
      return () => {
        ipcRenderer.removeListener(IPC.botsEvent, listener);
        removeSettings();
      };
    },
    /**
     * One scout's chat events, pushed from its home (`target`), as the
     * buffered payloads `chat.streamEvents` reads. `onState` says whether the
     * push is live; `unsupported` or `ended` means none comes (the home is not
     * connected, or older): keep reading the event buffer then.
     */
    onChatEvent: (
      botId: BotId,
      target: BotMachineTarget,
      cb: (payload: BotChatPushPayload) => void,
      onState?: (state: BotChatPushState, reason?: BotChatPushUnsupportedReason) => void,
    ): (() => void) => {
      let subscriptionId: string | null = null;
      let done = false;
      const held: Array<{ id: string; payload: BotChatPushPayload | null }> = [];
      // A null payload: the home's stream ended (its connection dropped).
      const take = (payload: BotChatPushPayload | null) => {
        if (payload) {
          cb(payload);
          return;
        }
        done = true;
        ipcRenderer.removeListener(IPC.botsChatEvent, listener);
        onState?.("ended");
      };
      const listener = (_event: Electron.IpcRendererEvent, id: unknown, payload: unknown) => {
        if (done || typeof id !== "string") return;
        const value = payload && typeof payload === "object" && !Array.isArray(payload) ? payload as BotChatPushPayload : null;
        if (subscriptionId == null) {
          held.push({ id, payload: value });
          return;
        }
        if (id === subscriptionId) take(value);
      };
      ipcRenderer.on(IPC.botsChatEvent, listener);
      void (ipcRenderer.invoke(IPC.botsChatSubscribe, botId, target ?? null) as Promise<BotChatEventSubscribeResult>).then((answer) => {
        if (answer?.state !== "live") {
          ipcRenderer.removeListener(IPC.botsChatEvent, listener);
          if (!done) onState?.("unsupported", answer?.reason ?? "failed");
          done = true;
          return;
        }
        if (done) {
          void ipcRenderer.invoke(IPC.botsChatUnsubscribe, answer.subscriptionId).catch(() => {});
          return;
        }
        subscriptionId = answer.subscriptionId;
        onState?.("live");
        for (const entry of held.splice(0)) {
          if (done) break;
          if (entry.id === subscriptionId) take(entry.payload);
        }
      }, () => {
        ipcRenderer.removeListener(IPC.botsChatEvent, listener);
        if (!done) onState?.("unsupported", "failed");
        done = true;
      });
      return () => {
        if (done) return;
        done = true;
        ipcRenderer.removeListener(IPC.botsChatEvent, listener);
        if (subscriptionId) void ipcRenderer.invoke(IPC.botsChatUnsubscribe, subscriptionId).catch(() => {});
      };
    },
  },
  personalChats: {
    call: async (
      request: PersonalChatCallArgs,
      target?: PersonalChatMachineTarget | null,
    ): Promise<PersonalChatCallResponse> =>
      ipcRenderer.invoke(IPC.personalChatsCall, request, target ?? null),
    streamEvents: async (
      request: PersonalChatStreamEventsArgs = {},
      target?: PersonalChatMachineTarget | null,
    ): Promise<PersonalChatStreamEventsResult> =>
      ipcRenderer.invoke(IPC.personalChatsStreamEvents, request, target ?? null),
  },
  keybindings: {
    get: async (pin?: OpenProjectBinding | null): Promise<KeybindingsSnapshot> =>
      callPinnedOrBoundRuntimeActionOr(pin, "keybindings", "get", {}, () =>
        ipcRenderer.invoke(IPC.keybindingsGet),
      ),
    set: async (
      overrides: KeybindingOverride[],
      pin?: OpenProjectBinding | null,
    ): Promise<KeybindingsSnapshot> =>
      callPinnedOrBoundRuntimeActionOr(pin,
        "keybindings",
        "set",
        { args: { overrides } },
        () => ipcRenderer.invoke(IPC.keybindingsSet, { overrides }),
      ),
  },
  // One project's secrets (Passwords & Secrets, seen from that project), on
  // the machine the pin names: a chat's secret card, a webhook's signing
  // secret, Cursor Cloud's env. Settings › Passwords & Secrets uses `passwords`.
  projectSecrets: {
    list: (pin: OpenProjectBinding): Promise<ProjectSecretsListResult> =>
      callPinnedRuntimeAction<ProjectSecretsListResult>(pin, "project_secret", "list", {}),
    set: (args: ProjectSecretSetArgs, pin: OpenProjectBinding): Promise<ProjectSecretSummary> =>
      callPinnedRuntimeAction<ProjectSecretSummary>(pin, "project_secret", "set", { args }),
    /**
     * Answer the chat's secret card with an item already in Passwords &
     * Secrets, on the chat's machine. No value crosses; a file delivery asks
     * for Touch ID / Windows Hello on this computer first.
     */
    answerWithSaved: (args: ProjectSecretAnswerWithSavedArgs, pin: OpenProjectBinding): Promise<{ name: string }> =>
      callPinnedRuntimeAction<{ name: string }>(pin, "project_secret", "answerWithSaved", { args }),
  },
  ai: {
    // The shared Jev helper on the machine `pin` names. `null` is the normal
    // "use your fallback" answer, so a lost connection or an older brain
    // without the action reads the same as a failed call and never throws.
    jevDecide: <Q extends JevQuestions>(
      request: JevDecideRequest<Q>,
      pin?: OpenProjectBinding | null,
    ): Promise<JevAnswers<Q> | null> =>
      callPinnedOrBoundRuntimeActionOr<JevAnswers<Q> | null>(pin, "ai", "jevDecide", { args: request }, async () => null)
        .then((answers) => answers ?? null)
        .catch(() => null),
    jevStatus: (pin?: OpenProjectBinding | null): Promise<JevStatus | null> =>
      callPinnedOrBoundRuntimeActionOr<JevStatus | null>(pin, "ai", "jevStatus", {}, async () => null)
        .then((status) => status ?? null)
        .catch(() => null),
    // One value per machine. Unpinned is This computer (plain IPC, the file in
    // this computer's ~/.ade); a pin reads and writes that machine's own brain.
    getContinueAfterRestart: (pin?: OpenProjectBinding | null): Promise<{ enabled: boolean }> =>
      pin
        ? callPinnedRuntimeAction<{ enabled: boolean }>(pin, "ai", "getContinueAfterRestart")
        : ipcRenderer.invoke(IPC.aiGetContinueAfterRestart),
    getMachineUpdateTrack: (pin?: OpenProjectBinding | null): Promise<{ track: "stable" | "beta" | null }> =>
      pin
        ? callPinnedRuntimeAction<{ track: "stable" | "beta" | null }>(pin, "ai", "getMachineUpdateTrack")
        : ipcRenderer.invoke(IPC.aiGetMachineUpdateTrack),
    setContinueAfterRestart: (enabled: boolean, pin?: OpenProjectBinding | null): Promise<{ enabled: boolean }> =>
      pin
        ? callPinnedRuntimeAction<{ enabled: boolean }>(pin, "ai", "setContinueAfterRestart", { args: { enabled } })
        : ipcRenderer.invoke(IPC.aiSetContinueAfterRestart, { enabled }),
    // Provider behavior per machine (Settings › Providers). Unpinned is This
    // computer (plain IPC, its ~/.ade file); a pin reads and writes that
    // machine's own file through its brain.
    getProviderMachineSettings: (pin?: OpenProjectBinding | null): Promise<ProviderMachineSettingsSnapshot> =>
      pin
        ? callPinnedRuntimeAction<ProviderMachineSettingsSnapshot>(pin, "ai", "getProviderMachineSettings")
        : ipcRenderer.invoke(IPC.aiGetProviderMachineSettings),
    setProviderMachineSettings: (update: ProviderMachineSettingsUpdate, pin?: OpenProjectBinding | null): Promise<ProviderMachineSettingsUpdateResult> =>
      pin
        ? callPinnedRuntimeAction<ProviderMachineSettingsUpdateResult>(pin, "ai", "setProviderMachineSettings", { args: update })
        : ipcRenderer.invoke(IPC.aiSetProviderMachineSettings, update),
    getStatus: async (args?: {
      force?: boolean;
      refreshOpenCodeInventory?: boolean;
    }, pin?: OpenProjectBinding | null): Promise<AiSettingsStatus> => {
      // A pin that names the bound copy shares the bound cache (one read per
      // 10 s); This computer's machine pin has a slot of its own.
      if (pin && pin.key !== THIS_MACHINE_SCOPE_KEY && !isBoundCopyPin(pin)) {
        return callPinnedRuntimeAction<AiSettingsStatus>(
          pin,
          "ai",
          "getStatus",
          { args },
        );
      }
      const cacheKey = getAiStatusCacheKey(args);
      if (args?.force === true) {
        aiStatusCache.clear();
        if (pin) return callPinnedRuntimeAction<AiSettingsStatus>(pin, "ai", "getStatus", { args });
        return callProjectRuntimeActionOr("ai", "getStatus", { args }, () =>
          ipcRenderer.invoke(IPC.aiGetStatus, args),
        );
      }
      return aiStatusCache.get(cacheKey, pin);
    },
    getOpenCodeRuntimeDiagnostics: async (pin?: OpenProjectBinding | null): Promise<OpenCodeRuntimeSnapshot> =>
      callPinnedOrBoundRuntimeActionOr(pin, "ai", "getOpenCodeRuntimeDiagnostics", {}, () =>
        ipcRenderer.invoke(IPC.aiGetOpenCodeRuntimeDiagnostics),
      ),
    isOpenCodeInstalled: async (
      pin?: OpenProjectBinding | null,
    ): Promise<{ installed: boolean; source: "user-installed" | "tools-cache" | "bundled" | "missing" }> =>
      callPinnedOrBoundRuntimeActionOr(pin, "ai", "isOpenCodeInstalled", {}, () =>
        ipcRenderer.invoke(IPC.aiIsOpenCodeInstalled),
      ),
    // Scoped to the machine that owns the chat/lane: Muse runs from that
    // machine's pinned binary, so its status and download go there.
    museBinaryStatus: async (pin?: OpenProjectBinding | null): Promise<MuseBinaryStatus> =>
      callPinnedOrBoundRuntimeActionOr(pin, "ai", "museBinaryStatus", {}, () =>
        ipcRenderer.invoke(IPC.aiMuseBinaryStatus),
      ),
    ensureMuseBinary: async (pin?: OpenProjectBinding | null): Promise<MuseBinaryStatus> =>
      callPinnedOrBoundRuntimeActionOr(pin, "ai", "ensureMuseBinary", {}, () =>
        ipcRenderer.invoke(IPC.aiEnsureMuseBinary),
      ),
    // ADE's pinned copy of a provider's tool lives in the tools cache of the
    // machine that runs the provider, so its status and Download/Retry go to
    // the machine that owns the chat, lane or Settings page.
    pinnedToolStatus: async (args: { provider: string; open?: boolean }, pin?: OpenProjectBinding | null): Promise<PinnedProviderToolStatus> =>
      callPinnedOrBoundRuntimeActionOr(pin, "ai", "pinnedToolStatus", { args }, () =>
        ipcRenderer.invoke(IPC.aiPinnedToolStatus, args),
      ),
    // What a provider's agent receives when a lane chat starts on the machine
    // `pin` names (a provider page's Initial context window). The service reads that
    // machine's files, so a pin always goes to its brain.
    getProviderContextInventory: async (
      args: GetProviderContextInventoryArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<ProviderContextInventory | null> =>
      callPinnedOrBoundRuntimeActionOr<ProviderContextInventory | null>(pin, "ai", "getProviderContextInventory", { args }, () =>
        ipcRenderer.invoke(IPC.aiGetProviderContextInventory, args),
      ),
    // Shows one of the card's files in Finder. Only on This computer: the
    // path names a file on the machine that built the list, so the renderer
    // offers the button only when the Settings page shows this computer.
    revealProviderContextPath: async (filePath: string): Promise<void> =>
      ipcRenderer.invoke(IPC.aiRevealProviderContextPath, { path: filePath }),
    pinnedToolDownload: async (args: { provider: string }, pin?: OpenProjectBinding | null): Promise<PinnedProviderToolStatus> =>
      callPinnedOrBoundRuntimeActionOr(pin, "ai", "pinnedToolDownload", { args }, () =>
        ipcRenderer.invoke(IPC.aiPinnedToolDownload, args),
      ),
    // Antigravity sign-in runs where the provider row's machine runs the
    // agent; start, its status reads, a pasted return URL and cancel all go
    // to that same machine.
    antigravitySignInStatus: async (pin?: OpenProjectBinding | null): Promise<AntigravitySignInState> =>
      clearAiStatusOnSignIn(
        callPinnedOrBoundRuntimeActionOr<AntigravitySignInState>(pin, "ai", "antigravitySignInStatus", {}, () =>
          ipcRenderer.invoke(IPC.aiAntigravitySignInStatus),
        ),
        antigravitySignInSucceeded,
      ),
    antigravitySignInStart: async (args: AntigravitySignInStartArgs, pin?: OpenProjectBinding | null): Promise<AntigravitySignInState> =>
      clearAiStatusOnSignIn(
        callPinnedOrBoundRuntimeActionOr<AntigravitySignInState>(pin, "ai", "antigravitySignInStart", { args }, () =>
          ipcRenderer.invoke(IPC.aiAntigravitySignInStart, args),
        ),
        antigravitySignInSucceeded,
      ),
    antigravitySignInComplete: async (args: AntigravitySignInCompleteArgs, pin?: OpenProjectBinding | null): Promise<AntigravitySignInState> =>
      clearAiStatusOnSignIn(
        callPinnedOrBoundRuntimeActionOr<AntigravitySignInState>(pin, "ai", "antigravitySignInComplete", { args }, () =>
          ipcRenderer.invoke(IPC.aiAntigravitySignInComplete, args),
        ),
        antigravitySignInSucceeded,
      ),
    antigravitySignInCancel: async (args: AntigravitySignInCancelArgs, pin?: OpenProjectBinding | null): Promise<AntigravitySignInState> =>
      callPinnedOrBoundRuntimeActionOr(pin, "ai", "antigravitySignInCancel", { args }, () =>
        ipcRenderer.invoke(IPC.aiAntigravitySignInCancel, args),
      ),
    // An agent CLI's sign-in (Grok, Devin, Muse, Copilot, Droid, Kimi) on the
    // machine that owns it: a pin goes there, else the tab's runtime, else this
    // computer. Keep one pin for a sign-in's start, polls, code and cancel.
    cliLoginStart: async (args: AgentCliLoginStartArgs, pin?: OpenProjectBinding | null): Promise<AgentCliLoginStatus> =>
      clearAiStatusOnSignIn(
        callPinnedOrBoundRuntimeActionOr<AgentCliLoginStatus>(pin, "ai", "cliLoginStart", { args }, () =>
          ipcRenderer.invoke(IPC.aiCliLoginStart, args),
        ),
        loginSucceeded,
      ),
    cliLoginStatus: async (args: AgentCliLoginRefArgs, pin?: OpenProjectBinding | null): Promise<AgentCliLoginStatus> =>
      clearAiStatusOnSignIn(
        callPinnedOrBoundRuntimeActionOr<AgentCliLoginStatus>(pin, "ai", "cliLoginStatus", { args }, () =>
          ipcRenderer.invoke(IPC.aiCliLoginStatus, args),
        ),
        loginSucceeded,
      ),
    cliLoginSubmitCode: async (args: AgentCliLoginSubmitCodeArgs, pin?: OpenProjectBinding | null): Promise<AgentCliLoginStatus> =>
      clearAiStatusOnSignIn(
        callPinnedOrBoundRuntimeActionOr<AgentCliLoginStatus>(pin, "ai", "cliLoginSubmitCode", { args }, () =>
          ipcRenderer.invoke(IPC.aiCliLoginSubmitCode, args),
        ),
        loginSucceeded,
      ),
    cliLoginCancel: async (args: AgentCliLoginRefArgs, pin?: OpenProjectBinding | null): Promise<AgentCliLoginStatus> =>
      callPinnedOrBoundRuntimeActionOr(pin, "ai", "cliLoginCancel", { args }, () =>
        ipcRenderer.invoke(IPC.aiCliLoginCancel, args),
      ),
    // Settings > Muse Code: one Settings-owned `muse serve` host per page visit
    // on the machine the page is showing (never a chat's host). The page
    // closes it with `museSettingsClose` when it leaves.
    museSettings: async <R extends MuseSettingsRequest>(
      args: MuseSettingsRunArgs<R>,
      pin?: OpenProjectBinding | null,
    ): Promise<MuseSettingsResult<R["kind"]>> =>
      callPinnedOrBoundRuntimeActionOr(pin, "ai", "museSettings", { args }, () =>
        ipcRenderer.invoke(IPC.aiMuseSettings, args),
      ),
    museSettingsClose: async (args: { handleId: string }, pin?: OpenProjectBinding | null): Promise<{ ok: true }> =>
      callPinnedOrBoundRuntimeActionOr(pin, "ai", "museSettingsClose", { args }, () =>
        ipcRenderer.invoke(IPC.aiMuseSettingsClose, args),
      ),
    // Machine-local, not project-scoped: the tools cache lives beside this
    // install, so these bypass the runtime-action routing above.
    getToolsCache: (): Promise<AgentToolsCacheSnapshot> =>
      ipcRenderer.invoke(IPC.aiGetToolsCache),
    ensureToolsCache: (): Promise<AgentToolsCacheSnapshot> =>
      ipcRenderer.invoke(IPC.aiEnsureToolsCache),
    onToolsCacheEvent: (cb: (snapshot: AgentToolsCacheSnapshot) => void) => {
      const listener = (
        _event: Electron.IpcRendererEvent,
        payload: AgentToolsCacheSnapshot,
      ) => cb(payload);
      ipcRenderer.on(IPC.aiToolsCacheEvent, listener);
      return () => ipcRenderer.removeListener(IPC.aiToolsCacheEvent, listener);
    },
    storeApiKey: async (provider: string, key: string, pin?: OpenProjectBinding | null): Promise<void> =>
      clearAround(
        () => aiStatusCache.clear(),
        () =>
          callPinnedOrBoundRuntimeActionOr(
            pin,
            "ai",
            "storeApiKey",
            { args: { provider, key } },
            () => ipcRenderer.invoke(IPC.aiStoreApiKey, { provider, key }),
          ),
      ),
    deleteApiKey: async (provider: string, pin?: OpenProjectBinding | null): Promise<void> =>
      clearAround(
        () => aiStatusCache.clear(),
        () =>
          callPinnedOrBoundRuntimeActionOr(
            pin,
            "ai",
            "deleteApiKey",
            { args: { provider } },
            () => ipcRenderer.invoke(IPC.aiDeleteApiKey, { provider }),
          ),
      ),
    listApiKeys: async (pin?: OpenProjectBinding | null): Promise<string[]> =>
      callPinnedOrBoundRuntimeActionOr(pin, "ai", "listApiKeys", {}, () =>
        ipcRenderer.invoke(IPC.aiListApiKeys),
      ),
    verifyApiKey: async (
      provider: string, pin?: OpenProjectBinding | null
    ): Promise<AiApiKeyVerificationResult> =>
      clearAround(
        () => aiStatusCache.clear(),
        () =>
          callPinnedOrBoundRuntimeActionOr(
            pin,
            "ai",
            "verifyApiKeyConnection",
            { args: { provider } },
            () => ipcRenderer.invoke(IPC.aiVerifyApiKey, { provider }),
          ),
      ),
    // Runs the provider's own sign-in check on the pinned machine (up to
    // 20 s), so the status cache is stale on both sides of it.
    verifyProviderSignIn: async (
      args: AiVerifyProviderSignInArgs, pin?: OpenProjectBinding | null
    ): Promise<AiProviderSignInCheck> =>
      clearAround(
        () => aiStatusCache.clear(),
        () =>
          callPinnedOrBoundRuntimeActionOr(
            pin,
            "ai",
            "verifyProviderSignIn",
            { args },
            () => ipcRenderer.invoke(IPC.aiVerifyProviderSignIn, args),
          ),
      ),
    updateConfig: async (config: Partial<AiConfig>, pin?: OpenProjectBinding | null): Promise<void> =>
      clearAround(
        () => aiStatusCache.clear(),
        () =>
          callPinnedOrBoundRuntimeActionOr(
            pin,
            "ai",
            "updateConfig",
            { args: config },
            () => ipcRenderer.invoke(IPC.aiUpdateConfig, config),
          ),
      ),
    acpProviderDiagnostics: async (args: {
      provider: "qwen" | "kimi" | "grok" | "copilot" | "devin" | "antigravity";
      runDoctor?: boolean;
    }, pin?: OpenProjectBinding | null): Promise<AcpProviderDiagnostics> =>
      // Unpinned stays on desktop IPC: it reports on the CLIs installed on the
      // machine the main process runs on, and the tab's (possibly remote)
      // runtime would describe the wrong computer. A pin names the machine
      // explicitly, so its own runtime answers about its own install.
      pin
        ? callPinnedRuntimeAction<AcpProviderDiagnostics>(pin, "ai", "acpProviderDiagnostics", { args })
        : ipcRenderer.invoke(IPC.aiAcpProviderDiagnostics, args),
    // The person's "Run doctor", routed like the read above.
    runAcpProviderDoctor: async (args: {
      provider: "qwen" | "kimi" | "grok" | "copilot" | "devin" | "antigravity";
    }, pin?: OpenProjectBinding | null): Promise<AcpProviderDiagnostics> =>
      pin
        ? callPinnedRuntimeAction<AcpProviderDiagnostics>(pin, "ai", "runAcpProviderDoctor", { args })
        : ipcRenderer.invoke(IPC.aiRunAcpProviderDoctor, args),
    opencodeAuthMethods: async (pin?: OpenProjectBinding | null): Promise<{ methods: OpenCodeProviderAuthMethods }> =>
      callPinnedOrBoundRuntimeActionOr(pin, "ai", "opencodeAuthMethods", {}, () =>
        ipcRenderer.invoke(IPC.aiOpencodeAuthMethods),
      ),
    opencodeOAuthStart: async (args: {
      providerId: string;
      methodIndex: number;
      inputs?: Record<string, string>;
    }, pin?: OpenProjectBinding | null): Promise<OpenCodeOAuthStartResult> =>
      callPinnedOrBoundRuntimeActionOr(pin, "ai", "opencodeOAuthStart", { args }, () =>
        ipcRenderer.invoke(IPC.aiOpencodeOAuthStart, args),
      ),
    opencodeOAuthCancel: async (args: { providerId: string }, pin?: OpenProjectBinding | null): Promise<void> =>
      callPinnedOrBoundRuntimeActionOr(pin, "ai", "opencodeOAuthCancel", { args }, () =>
        ipcRenderer.invoke(IPC.aiOpencodeOAuthCancel, args),
      ),
    setOpencodeProviderKey: async (args: {
      providerId: string;
      key: string;
    }, pin?: OpenProjectBinding | null): Promise<{ ok: boolean; error?: string }> =>
      clearAround(
        () => aiStatusCache.clear(),
        () =>
          callPinnedOrBoundRuntimeActionOr(pin, "ai", "setOpencodeProviderKey", { args }, () =>
            ipcRenderer.invoke(IPC.aiSetOpencodeProviderKey, args),
          ),
      ),
    clearOpencodeProviderKey: async (args: {
      providerId: string;
    }, pin?: OpenProjectBinding | null): Promise<{ ok: boolean; error?: string }> =>
      clearAround(
        () => aiStatusCache.clear(),
        () =>
          callPinnedOrBoundRuntimeActionOr(pin, "ai", "clearOpencodeProviderKey", { args }, () =>
            ipcRenderer.invoke(IPC.aiClearOpencodeProviderKey, args),
          ),
      ),
    opencodeAccounts: async (
      args: { providerId?: string | null },
      pin?: OpenProjectBinding | null,
    ): Promise<OpenCodeAccountsResult> =>
      callPinnedOrBoundRuntimeActionOr(pin, "ai", "opencodeAccounts", { args }, () =>
        ipcRenderer.invoke(IPC.aiOpencodeAccounts, args),
      ),
    // Every account change can change which provider reads as signed in, so
    // the cached AI status goes with it.
    opencodeAccountActivate: async (args: { id: string }, pin?: OpenProjectBinding | null): Promise<OpenCodeAccountActionResult> =>
      clearAround(
        () => aiStatusCache.clear(),
        () =>
          callPinnedOrBoundRuntimeActionOr(pin, "ai", "opencodeAccountActivate", { args }, () =>
            ipcRenderer.invoke(IPC.aiOpencodeAccountActivate, args),
          ),
      ),
    opencodeAccountRename: async (
      args: { id: string; label: string },
      pin?: OpenProjectBinding | null,
    ): Promise<OpenCodeAccountActionResult> =>
      callPinnedOrBoundRuntimeActionOr(pin, "ai", "opencodeAccountRename", { args }, () =>
        ipcRenderer.invoke(IPC.aiOpencodeAccountRename, args),
      ),
    opencodeAccountRemove: async (args: { id: string }, pin?: OpenProjectBinding | null): Promise<OpenCodeAccountActionResult> =>
      clearAround(
        () => aiStatusCache.clear(),
        () =>
          callPinnedOrBoundRuntimeActionOr(pin, "ai", "opencodeAccountRemove", { args }, () =>
            ipcRenderer.invoke(IPC.aiOpencodeAccountRemove, args),
          ),
      ),
    opencodeCloudConnect: async (
      args: { providerId: string; methodIndex: number; inputs?: Record<string, string>; label?: string },
      pin?: OpenProjectBinding | null,
    ): Promise<OpenCodeCloudConnectResult> =>
      clearAround(
        () => aiStatusCache.clear(),
        () =>
          callPinnedOrBoundRuntimeActionOr(pin, "ai", "opencodeCloudConnect", { args }, () =>
            ipcRenderer.invoke(IPC.aiOpencodeCloudConnect, args),
          ),
      ),
    listHarnessRoutes: (pin?: OpenProjectBinding | null): Promise<HarnessRouteCatalog> =>
      callPinnedOrBoundRuntimeActionOr(pin, "ai", "listHarnessRoutes", {}, () =>
        ipcRenderer.invoke(IPC.aiListHarnessRoutes),
      ),
    testHarnessRoute: (
      args: { harness: string; source: HarnessRouteSource["source"]; model: string },
      pin?: OpenProjectBinding | null,
    ): Promise<HarnessRouteTestResult> =>
      callPinnedOrBoundRuntimeActionOr(pin, "ai", "testHarnessRoute", { args }, () =>
        ipcRenderer.invoke(IPC.aiTestHarnessRoute, args),
      ),
    refreshModelsDev: async (pin?: OpenProjectBinding | null): Promise<{ lastFetchedAt: number | null }> =>
      clearAround(
        () => aiStatusCache.clear(),
        () =>
          callPinnedOrBoundRuntimeActionOr(pin, "ai", "refreshModelsDev", {}, () =>
            ipcRenderer.invoke(IPC.aiRefreshModelsDev),
          ),
      ),
    onOpencodeOAuthStatus: (
      cb: (event: OpenCodeOAuthStatusEvent) => void,
      pin?: OpenProjectBinding | null,
    ) => {
      const removePinned = subscribePinnedProjectRuntimeEvents(
        pin,
        (payload) => isRecord(payload) ? toAuthStatusEvent<OpenCodeOAuthStatusEvent>(
          payload,
          "opencodeOAuthStatus",
          (event) => typeof event.providerId === "string",
        ) : null,
        cb,
        "OpenCode OAuth status",
      );
      if (removePinned) return removePinned;
      const removeLocal = subscribeLocalOpenCodeOAuthStatusEvents(cb);
      const removeRemote = subscribeRemoteOpenCodeOAuthStatusEvents(cb);
      return () => {
        removeRemote();
        removeLocal();
      };
    },
    piLoginProviders: async (pin?: OpenProjectBinding | null): Promise<PiLoginProvider[]> =>
      callPinnedOrBoundRuntimeActionOr(pin, "ai", "piLoginProviders", {}, () =>
        ipcRenderer.invoke(IPC.aiPiLoginProviders),
      ),
    piLoginStart: async (args: {
      providerId: string;
      method?: PiLoginMethod;
    }, pin?: OpenProjectBinding | null): Promise<{ ok: boolean; error?: string }> =>
      clearAround(
        () => aiStatusCache.clear(),
        () =>
          callPinnedOrBoundRuntimeActionOr(pin, "ai", "piLoginStart", { args }, () =>
            ipcRenderer.invoke(IPC.aiPiLoginStart, args),
          ),
      ),
    piLoginSubmit: async (args: {
      providerId: string;
      requestId: string;
      value: string;
    }, pin?: OpenProjectBinding | null): Promise<{ ok: boolean; error?: string }> =>
      callPinnedOrBoundRuntimeActionOr(pin, "ai", "piLoginSubmit", { args }, () =>
        ipcRenderer.invoke(IPC.aiPiLoginSubmit, args),
      ),
    piLoginCancel: async (args: { providerId: string }, pin?: OpenProjectBinding | null): Promise<void> =>
      callPinnedOrBoundRuntimeActionOr(pin, "ai", "piLoginCancel", { args }, () =>
        ipcRenderer.invoke(IPC.aiPiLoginCancel, args),
      ),
    onPiAuthStatus: (
      cb: (event: PiAuthStatusEvent) => void,
      pin?: OpenProjectBinding | null,
    ) => {
      const removePinned = subscribePinnedProjectRuntimeEvents(
        pin,
        (payload) => isRecord(payload) ? toAuthStatusEvent<PiAuthStatusEvent>(
          payload,
          "piAuthStatus",
          (event) => typeof event.providerId === "string",
        ) : null,
        cb,
        "Pi sign-in status",
      );
      if (removePinned) return removePinned;
      const removeLocal = subscribeLocalPiAuthStatusEvents(cb);
      const removeRemote = subscribeRemotePiAuthStatusEvents(cb);
      return () => {
        removeRemote();
        removeLocal();
      };
    },
    cursorAuthStatus: async (pin?: OpenProjectBinding | null): Promise<CursorSdkAuthStatus> =>
      callPinnedOrBoundRuntimeActionOr(pin, "ai", "cursorAuthStatus", {}, () =>
        ipcRenderer.invoke(IPC.aiCursorAuthStatus),
      ),
    cursorAuthLogin: async (pin?: OpenProjectBinding | null): Promise<CursorSdkLoginResult> =>
      clearAround(
        () => aiStatusCache.clear(),
        () =>
          callPinnedOrBoundRuntimeActionOr(pin, "ai", "cursorAuthLogin", {}, () =>
            ipcRenderer.invoke(IPC.aiCursorAuthLogin),
          ),
      ),
    cursorAuthLogout: async (pin?: OpenProjectBinding | null): Promise<{ ok: boolean; error?: string }> =>
      clearAround(
        () => aiStatusCache.clear(),
        () =>
          callPinnedOrBoundRuntimeActionOr(pin, "ai", "cursorAuthLogout", {}, () =>
            ipcRenderer.invoke(IPC.aiCursorAuthLogout),
          ),
      ),
    cursorAuthCancel: async (pin?: OpenProjectBinding | null): Promise<void> =>
      callPinnedOrBoundRuntimeActionOr(pin, "ai", "cursorAuthCancel", {}, () =>
        ipcRenderer.invoke(IPC.aiCursorAuthCancel),
      ),
    onCursorAuthStatus: (
      cb: (event: CursorSdkAuthEvent) => void,
      pin?: OpenProjectBinding | null,
    ) => {
      const removePinned = subscribePinnedProjectRuntimeEvents(
        pin,
        (payload) => isRecord(payload) ? toAuthStatusEvent<CursorSdkAuthEvent>(
          payload,
          "cursorAuthStatus",
          (event) => event.providerId === "cursor",
        ) : null,
        cb,
        "Cursor sign-in status",
      );
      if (removePinned) return removePinned;
      const removeLocal = subscribeLocalCursorAuthStatusEvents(cb);
      const removeRemote = subscribeRemoteCursorAuthStatusEvents(cb);
      return () => {
        removeRemote();
        removeLocal();
      };
    },
    cursorCloudListRepositories: async (
      args?: { refresh?: boolean },
      pin?: OpenProjectBinding | null,
    ): Promise<CursorCloudRepository[]> =>
      callPinnedOrBoundRuntimeActionOr(pin, "ai", "listCursorCloudRepositories", { args: args ?? {} }, () =>
        ipcRenderer.invoke(IPC.aiCursorCloudListRepositories, args ?? {}),
      ),
    cursorCloudListAgents: async (args?: {
      includeArchived?: boolean;
      limit?: number;
      cursor?: string | null;
    }, pin?: OpenProjectBinding | null): Promise<CursorCloudListAgentsResult> =>
      callPinnedOrBoundRuntimeActionOr(pin,
        "ai",
        "listCursorCloudAgents",
        { args: args ?? {} },
        () => ipcRenderer.invoke(IPC.aiCursorCloudListAgents, args ?? {}),
      ),
    cursorCloudListRuns: async (args: {
      agentId: string;
      limit?: number;
      cursor?: string | null;
    }, pin?: OpenProjectBinding | null): Promise<CursorCloudListRunsResult> =>
      callPinnedOrBoundRuntimeActionOr(pin, "ai", "listCursorCloudRuns", { args }, () =>
        ipcRenderer.invoke(IPC.aiCursorCloudListRuns, args),
      ),
    cursorCloudCreateRun: async (
      args: CursorCloudCreateRunRequest,
      pin?: OpenProjectBinding | null,
    ): Promise<CursorCloudCreateRunResult> =>
      callPinnedOrBoundRuntimeActionOr(pin, "ai", "createCursorCloudRun", { args }, () =>
        ipcRenderer.invoke(IPC.aiCursorCloudCreateRun, args),
      ),
    cursorCloudGetLaneSecretNames: async (laneId: string, pin?: OpenProjectBinding | null): Promise<string[]> =>
      callPinnedOrBoundRuntimeActionOr(
        pin,
        "ai",
        "getCursorCloudLaneSecretNames",
        { args: { laneId } },
        () => ipcRenderer.invoke(IPC.aiCursorCloudGetLaneSecretNames, { laneId }),
      ),
    cursorCloudArchiveAgent: async (agentId: string, pin?: OpenProjectBinding | null): Promise<void> =>
      callPinnedOrBoundRuntimeActionOr(pin,
        "ai",
        "archiveCursorCloudAgent",
        { args: { agentId } },
        () => ipcRenderer.invoke(IPC.aiCursorCloudArchiveAgent, { agentId }),
      ),
    cursorCloudUnarchiveAgent: async (agentId: string, pin?: OpenProjectBinding | null): Promise<void> =>
      callPinnedOrBoundRuntimeActionOr(pin,
        "ai",
        "unarchiveCursorCloudAgent",
        { args: { agentId } },
        () => ipcRenderer.invoke(IPC.aiCursorCloudUnarchiveAgent, { agentId }),
      ),
    cursorCloudDeleteAgent: async (agentId: string, pin?: OpenProjectBinding | null): Promise<void> =>
      callPinnedOrBoundRuntimeActionOr(pin,
        "ai",
        "deleteCursorCloudAgent",
        { args: { agentId } },
        () => ipcRenderer.invoke(IPC.aiCursorCloudDeleteAgent, { agentId }),
      ),
    cursorCloudGetAgent: async (
      agentId: string,
      pin?: OpenProjectBinding | null,
    ): Promise<CursorCloudAgentSummary | null> =>
      callPinnedOrBoundRuntimeActionOr(pin,
        "ai",
        "getCursorCloudAgent",
        { args: { agentId } },
        () => ipcRenderer.invoke(IPC.aiCursorCloudGetAgent, { agentId }),
      ),
    cursorCloudGetUsage: async (
      args: CursorAgentUsageRequest,
      pin?: OpenProjectBinding | null,
    ): Promise<CursorAgentUsage> =>
      callPinnedOrBoundRuntimeActionOr(pin,
        "ai",
        "getCursorAgentUsage",
        { args },
        () => ipcRenderer.invoke(IPC.aiCursorCloudGetUsage, args),
      ),
    cursorCloudStreamRun: async (
      args: CursorCloudStreamRunRequest,
      pin?: OpenProjectBinding | null,
    ): Promise<CursorCloudStreamRunResult> =>
      callPinnedOrBoundRuntimeActionOr(pin, "ai", "cursorCloudStreamRun", { args }, () =>
        ipcRenderer.invoke(IPC.aiCursorCloudStreamRun, args),
      ),
    cursorCloudCancelRun: async (args: {
      agentId: string;
      runId: string;
    }, pin?: OpenProjectBinding | null): Promise<void> =>
      callPinnedOrBoundRuntimeActionOr(pin, "ai", "cancelCursorCloudRun", { args }, () =>
        ipcRenderer.invoke(IPC.aiCursorCloudCancelRun, args),
      ),
    cursorCloudFollowUp: async (
      args: CursorCloudFollowUpRequest,
      pin?: OpenProjectBinding | null,
    ): Promise<CursorCloudFollowUpResult> =>
      callPinnedOrBoundRuntimeActionOr(pin, "ai", "cursorCloudFollowUp", { args }, () =>
        ipcRenderer.invoke(IPC.aiCursorCloudFollowUp, args),
      ),
    cursorCloudListArtifacts: async (
      agentId: string,
      pin?: OpenProjectBinding | null,
    ): Promise<CursorCloudArtifactSummary[]> =>
      callPinnedOrBoundRuntimeActionOr(pin,
        "ai",
        "listCursorCloudArtifacts",
        { args: { agentId } },
        () => ipcRenderer.invoke(IPC.aiCursorCloudListArtifacts, { agentId }),
      ),
    cursorCloudDownloadArtifact: async (args: {
      agentId: string;
      path: string;
    }, pin?: OpenProjectBinding | null): Promise<CursorCloudArtifactDownload> =>
      callPinnedOrBoundRuntimeActionOr(pin,
        "ai",
        "downloadCursorCloudArtifact",
        { args },
        () => ipcRenderer.invoke(IPC.aiCursorCloudDownloadArtifact, args),
      ),
    cursorCloudOpenChat: async (
      args: CursorCloudOpenChatRequest,
      pin?: OpenProjectBinding | null,
    ): Promise<CursorCloudOpenChatResult> =>
      callPinnedOrBoundRuntimeActionOr(pin, "ai", "openCursorCloudChat", { args }, () =>
        ipcRenderer.invoke(IPC.aiCursorCloudOpenChat, args),
      ),
    cursorCloudWatchMirror: async (
      args: CursorCloudWatchMirrorRequest,
      pin?: OpenProjectBinding | null,
    ): Promise<void> =>
      callPinnedOrBoundRuntimeActionOr(pin, "ai", "watchCursorCloudMirror", { args }, () =>
        ipcRenderer.invoke(IPC.aiCursorCloudWatchMirror, args),
      ),
    cursorCloudFleet: async (
      args?: { includeArchived?: boolean; limit?: number },
      pin?: OpenProjectBinding | null,
    ): Promise<CursorCloudFleetResult> =>
      callPinnedOrBoundRuntimeActionOr(pin, "ai", "getCursorCloudFleet", { args: args ?? {} }, () =>
        ipcRenderer.invoke(IPC.aiCursorCloudFleet, args ?? {}),
      ),
    cursorCloudPullIntoLane: async (
      agentId: string,
      pin?: OpenProjectBinding | null,
    ): Promise<CursorCloudPullIntoLaneResult> => {
      const result = await callPinnedOrBoundRuntimeActionOr(pin,
        "ai",
        "pullCursorCloudAgentIntoLane",
        { args: { agentId } },
        () => ipcRenderer.invoke(IPC.aiCursorCloudPullIntoLane, { agentId }),
      );
      // Pull can create a lane (importBranch) and moves refs; lane caches must
      // not serve pre-pull answers.
      clearGitReadCaches();
      return result;
    },
    cursorCloudResolveLane: async (
      agentId: string,
      pin?: OpenProjectBinding | null,
    ): Promise<{ laneId: string; laneName: string; created: boolean }> => {
      const result = await callPinnedOrBoundRuntimeActionOr(pin,
        "ai",
        "resolveCursorCloudAgentLane",
        { args: { agentId } },
        () => ipcRenderer.invoke(IPC.aiCursorCloudResolveLane, { agentId }),
      );
      if (result.created) clearGitReadCaches();
      return result;
    },
    cursorCloudStopRun: async (
      agentId: string,
      pin?: OpenProjectBinding | null,
    ): Promise<{ stopped: boolean }> =>
      callPinnedOrBoundRuntimeActionOr(pin,
        "ai",
        "stopCursorCloudAgentRun",
        { args: { agentId } },
        () => ipcRenderer.invoke(IPC.aiCursorCloudStopRun, { agentId }),
      ),
    onCursorCloudFleetEvent: (cb: (event: CursorCloudFleetEvent) => void): (() => void) => {
      const listener = (
        _event: Electron.IpcRendererEvent,
        payload: CursorCloudFleetEvent,
      ) => cb(payload);
      ipcRenderer.on(IPC.aiCursorCloudFleetEvent, listener);
      return () => {
        ipcRenderer.removeListener(IPC.aiCursorCloudFleetEvent, listener);
      };
    },
  },
  transcription: {
    // Hand the captured 16 kHz mono PCM to the main process as a transferable
    // ArrayBuffer. Returns the raw + deterministically-cleaned transcript.
    transcribe: async (
      pcm: ArrayBuffer,
      options?: { sampleRate?: number; format?: "int16" | "float32" },
    ): Promise<{ raw: string; cleaned: string }> =>
      ipcRenderer.invoke(IPC.transcriptionTranscribe, {
        pcm,
        sampleRate: options?.sampleRate,
        format: options?.format ?? "int16",
      }),
    status: async (): Promise<{
      installed: boolean;
      binaryInstalled: boolean;
      modelInstalled: boolean;
      downloading: boolean;
      binaryPath: string | null;
      modelPath: string | null;
    }> => ipcRenderer.invoke(IPC.transcriptionStatus),
    // Download the ~141 MB speech model on demand (first dictation). Resolves
    // with the post-download status. Subscribe to progress via onModelDownloadProgress.
    downloadModel: async (): Promise<{
      installed: boolean;
      binaryInstalled: boolean;
      modelInstalled: boolean;
      downloading: boolean;
      binaryPath: string | null;
      modelPath: string | null;
    }> => ipcRenderer.invoke(IPC.transcriptionDownloadModel),
    onModelDownloadProgress: (
      handler: (progress: { receivedBytes: number; totalBytes: number | null; stage?: "warmup" }) => void,
    ): (() => void) => {
      const listener = (
        _event: unknown,
        progress: { receivedBytes: number; totalBytes: number | null; stage?: "warmup" },
      ) => handler(progress);
      ipcRenderer.on(IPC.transcriptionModelDownloadProgress, listener);
      return () => ipcRenderer.removeListener(IPC.transcriptionModelDownloadProgress, listener);
    },
    // Check/request macOS microphone permission before capturing. Electron
    // returns a silent track instead of throwing when access is missing, so the
    // renderer must gate getUserMedia on this.
    // `block` says WHICH no it got — a development build's refusal is not one
    // the user can grant in System Settings.
    requestMicAccess: async (): Promise<{
      status: "granted" | "denied" | "not-determined" | "restricted" | "unknown";
      block?: "os-denied" | "dev-build" | "no-device" | "in-use" | "unavailable" | null;
      deniedBlock?: "os-denied" | "dev-build" | "no-device" | "in-use" | "unavailable";
    }> => ipcRenderer.invoke(IPC.transcriptionRequestMicAccess),
  },
  modelPicker: {
    getFavorites: async (pin?: OpenProjectBinding | null): Promise<{ favorites: string[] }> =>
      callPinnedOrBoundRuntimeSyncOr(pin, "modelPicker.getFavorites", {}, async () => ({ favorites: [] })),
    setFavorites: async (favorites: string[], pin?: OpenProjectBinding | null): Promise<{ favorites: string[] }> =>
      callPinnedOrBoundRuntimeSyncOr(pin, "modelPicker.setFavorites", { favorites }, async () => ({
        favorites,
      })),
    toggleFavorite: async (
      modelId: string,
      pin?: OpenProjectBinding | null,
    ): Promise<{ favorites: string[]; isFavorite: boolean }> =>
      callPinnedOrBoundRuntimeSyncOr(pin, "modelPicker.toggleFavorite", { modelId }, async () => ({
        favorites: [],
        isFavorite: false,
      })),
    getRecents: async (pin?: OpenProjectBinding | null): Promise<{ recents: string[] }> =>
      callPinnedOrBoundRuntimeSyncOr(pin, "modelPicker.getRecents", {}, async () => ({ recents: [] })),
    pushRecent: async (modelId: string, pin?: OpenProjectBinding | null): Promise<{ recents: string[] }> =>
      callPinnedOrBoundRuntimeSyncOr(pin, "modelPicker.pushRecent", { modelId }, async () => ({
        recents: [],
      })),
  },
  sync: {
    getStatus: async (args?: SyncGetStatusArgs, pin?: OpenProjectBinding | null): Promise<SyncRoleSnapshot> =>
      callPinnedOrBoundRuntimeSyncOr(pin, "sync.getStatus", args ?? {}, () =>
        ipcRenderer.invoke(IPC.syncGetStatus, args),
      ),
    getLocalStatus: async (args?: SyncGetStatusArgs): Promise<SyncRoleSnapshot> =>
      ipcRenderer.invoke(IPC.syncGetLocalStatus, args),
    checkLocalReachability: async (): Promise<HostReachabilityReport> =>
      ipcRenderer.invoke(IPC.syncCheckLocalReachability),
    refreshDiscovery: async (pin?: OpenProjectBinding | null): Promise<SyncRoleSnapshot> =>
      callPinnedOrBoundRuntimeSyncOr(pin, "sync.refreshDiscovery", {}, () =>
        ipcRenderer.invoke(IPC.syncRefreshDiscovery),
      ),
    listDevices: async (pin?: OpenProjectBinding | null): Promise<SyncDeviceRuntimeState[]> =>
      callPinnedOrBoundRuntimeSyncOr(pin, "sync.listDevices", {}, () =>
        ipcRenderer.invoke(IPC.syncListDevices),
      ),
    updateLocalDevice: async (args: {
      name?: string;
      deviceType?: SyncPeerDeviceType;
    }, pin?: OpenProjectBinding | null): Promise<SyncDeviceRecord> =>
      callPinnedOrBoundRuntimeSyncOr(pin, "sync.updateLocalDevice", args, () =>
        ipcRenderer.invoke(IPC.syncUpdateLocalDevice, args),
      ),
    connectToBrain: async (
      draft: SyncDesktopConnectionDraft,
      pin?: OpenProjectBinding | null,
    ): Promise<SyncRoleSnapshot> =>
      callPinnedOrBoundRuntimeSyncOr(pin,
        "sync.connectToBrain",
        draft as unknown as Record<string, unknown>,
        () => ipcRenderer.invoke(IPC.syncConnectToBrain, draft),
      ),
    disconnectFromBrain: async (pin?: OpenProjectBinding | null): Promise<SyncRoleSnapshot> =>
      callPinnedOrBoundRuntimeSyncOr(pin, "sync.disconnectFromBrain", {}, () =>
        ipcRenderer.invoke(IPC.syncDisconnectFromBrain),
      ),
    forgetDevice: async (deviceId: string, pin?: OpenProjectBinding | null): Promise<SyncRoleSnapshot> =>
      callPinnedOrBoundRuntimeSyncOr(pin, "sync.forgetDevice", { deviceId }, () =>
        ipcRenderer.invoke(IPC.syncForgetDevice, { deviceId }),
      ),
    getTransferReadiness: async (pin?: OpenProjectBinding | null): Promise<SyncTransferReadiness> =>
      callPinnedOrBoundRuntimeSyncOr(pin, "sync.getTransferReadiness", {}, () =>
        ipcRenderer.invoke(IPC.syncGetTransferReadiness),
      ),
    transferBrainToLocal: async (pin?: OpenProjectBinding | null): Promise<SyncRoleSnapshot> =>
      callPinnedOrBoundRuntimeSyncOr(pin, "sync.transferBrainToLocal", {}, () =>
        ipcRenderer.invoke(IPC.syncTransferBrainToLocal),
      ),
    getPin: async (pin?: OpenProjectBinding | null): Promise<{ pin: string | null }> =>
      callPinnedOrBoundRuntimeSyncOr(pin, "sync.getPin", {}, () =>
        ipcRenderer.invoke(IPC.syncGetPin),
      ),
    setPin: async (code: string, pin?: OpenProjectBinding | null): Promise<SyncRoleSnapshot> =>
      callPinnedOrBoundRuntimeSyncOr(pin, "sync.setPin", { pin: code }, () =>
        ipcRenderer.invoke(IPC.syncSetPin, code),
      ),
    generatePin: async (pin?: OpenProjectBinding | null): Promise<SyncRoleSnapshot> =>
      callPinnedOrBoundRuntimeSyncOr(pin, "sync.generatePin", {}, () =>
        ipcRenderer.invoke(IPC.syncGeneratePin),
      ),
    clearPin: async (pin?: OpenProjectBinding | null): Promise<SyncRoleSnapshot> =>
      callPinnedOrBoundRuntimeSyncOr(pin, "sync.clearPin", {}, () =>
        ipcRenderer.invoke(IPC.syncClearPin),
      ),
    getRuntimeName: async (pin?: OpenProjectBinding | null): Promise<{ runtimeName: string | null }> =>
      callPinnedOrBoundRuntimeSyncOr(pin, "sync.getRuntimeName", {}, () =>
        ipcRenderer.invoke(IPC.syncGetRuntimeName),
      ),
    setRuntimeName: async (name: string, pin?: OpenProjectBinding | null): Promise<SyncRoleSnapshot> =>
      callPinnedOrBoundRuntimeSyncOr(pin, "sync.setRuntimeName", { name }, () =>
        ipcRenderer.invoke(IPC.syncSetRuntimeName, name),
      ),
    clearRuntimeName: async (pin?: OpenProjectBinding | null): Promise<SyncRoleSnapshot> =>
      callPinnedOrBoundRuntimeSyncOr(pin, "sync.clearRuntimeName", {}, () =>
        ipcRenderer.invoke(IPC.syncClearRuntimeName),
      ),
    setActiveLanePresence: async (args: { laneIds: string[] }, pin?: OpenProjectBinding | null): Promise<void> =>
      callPinnedOrBoundRuntimeSyncOr(pin, "sync.setActiveLanePresence", args, () =>
        ipcRenderer.invoke(IPC.syncSetActiveLanePresence, args),
      ),
    getCloudRelayStatus: async (pin?: OpenProjectBinding | null): Promise<SyncCloudRelayStatus> =>
      callPinnedOrBoundRuntimeSyncOr(pin, "sync.getCloudRelayStatus", {}, () =>
        ipcRenderer.invoke(IPC.syncGetCloudRelayStatus),
      ),
    onEvent: (cb: (event: SyncStatusEventPayload) => void, pin?: OpenProjectBinding | null) => {
      const removePinned = subscribePinnedFanoutEvents(pin, remoteSyncStatusEventFanout, cb, "sync.onEvent");
      if (removePinned) return removePinned;
      const listener = (
        _event: Electron.IpcRendererEvent,
        payload: SyncStatusEventPayload,
      ) => cb(payload);
      ipcRenderer.on(IPC.syncEvent, listener);
      const removeRemote = subscribeRemoteSyncStatusEvents(cb);
      return () => {
        removeRemote();
        ipcRenderer.removeListener(IPC.syncEvent, listener);
      };
    },
  },
  cloudAgents: {
    list: async (args: CloudAgentListArgs, pin?: OpenProjectBinding | null): Promise<CloudAgentList> =>
      callPinnedOrBoundRuntimeActionOr(pin, "ai", "listCloudAgents", { args }, () =>
        ipcRenderer.invoke(IPC.cloudAgentsList, args),
      ),
    open: async (args: CloudAgentRef, pin?: OpenProjectBinding | null): Promise<CloudAgentOpenResult> =>
      callPinnedOrBoundRuntimeActionOr(pin, "ai", "openCloudAgent", { args }, () =>
        ipcRenderer.invoke(IPC.cloudAgentsOpen, args),
      ),
    stop: async (args: CloudAgentRef, pin?: OpenProjectBinding | null): Promise<{ stopped: true }> =>
      callPinnedOrBoundRuntimeActionOr(pin, "ai", "stopCloudAgent", { args }, () =>
        ipcRenderer.invoke(IPC.cloudAgentsStop, args),
      ),
    /** `pin`: the machine the lane lives on (the chat's machine); its own sign-in launches. */
    launch: async (args: CloudAgentLaunchArgs, pin?: OpenProjectBinding | null): Promise<CloudAgentOpenResult> =>
      callPinnedOrBoundRuntimeActionOr(pin, "ai", "launchCloudAgent", { args }, () =>
        ipcRenderer.invoke(IPC.cloudAgentsLaunch, args),
      ),
    archive: async (args: CloudAgentArchiveArgs, pin?: OpenProjectBinding | null): Promise<{ archived: boolean }> =>
      callPinnedOrBoundRuntimeActionOr(pin, "ai", "archiveCloudAgent", { args }, () =>
        ipcRenderer.invoke(IPC.cloudAgentsArchive, args),
      ),
  },
  agentTools: {
    detect: async (): Promise<AgentTool[]> =>
      ipcRenderer.invoke(IPC.agentToolsDetect),
  },
  adeCli: {
    getStatus: async (): Promise<AdeCliStatus> =>
      ipcRenderer.invoke(IPC.adeCliGetStatus),
    installForUser: async (): Promise<AdeCliInstallResult> =>
      ipcRenderer.invoke(IPC.adeCliInstallForUser),
  },
  devTools: {
    detect: async (force?: boolean): Promise<DevToolsCheckResult> =>
      ipcRenderer.invoke(IPC.devToolsDetect, { force }),
  },
  onboarding: {
    getStatus: async (pin?: OpenProjectBinding | null): Promise<OnboardingStatus> =>
      callPinnedOrBoundRuntimeActionOr(pin, "onboarding", "getStatus", {}, () =>
        ipcRenderer.invoke(IPC.onboardingGetStatus),
      ),
    detectDefaults: async (pin?: OpenProjectBinding | null): Promise<OnboardingDetectionResult> =>
      callPinnedOrBoundRuntimeActionOr(pin, "onboarding", "detectDefaults", {}, () =>
        ipcRenderer.invoke(IPC.onboardingDetectDefaults),
      ),
    setDismissed: async (dismissed: boolean, pin?: OpenProjectBinding | null): Promise<OnboardingStatus> =>
      callPinnedOrBoundRuntimeActionOr(pin,
        "onboarding",
        "setDismissed",
        { arg: dismissed },
        () => ipcRenderer.invoke(IPC.onboardingSetDismissed, { dismissed }),
      ),
    complete: async (pin?: OpenProjectBinding | null): Promise<OnboardingStatus> =>
      callPinnedOrBoundRuntimeActionOr(pin, "onboarding", "complete", {}, () =>
        ipcRenderer.invoke(IPC.onboardingComplete),
      ),
  },
  automations: {
    list: async (pin?: OpenProjectBinding | null): Promise<AutomationRuleSummary[]> =>
      callPinnedOrBoundRuntimeActionOr(pin, "automations", "list", {}, () =>
        ipcRenderer.invoke(IPC.automationsList),
      ),
    toggle: async (
      args: {
        id: string;
        enabled: boolean;
      },
      pin?: OpenProjectBinding | null,
    ): Promise<AutomationRuleSummary[]> =>
      callPinnedOrBoundRuntimeActionOr(pin, "automations", "toggleRule", { args }, () =>
        ipcRenderer.invoke(IPC.automationsToggle, args),
      ),
    deleteRule: async (
      args: AutomationDeleteRuleRequest,
      pin?: OpenProjectBinding | null,
    ): Promise<AutomationRuleSummary[]> =>
      callPinnedOrBoundRuntimeActionOr(pin, "automations", "deleteRule", { args }, () =>
        ipcRenderer.invoke(IPC.automationsDeleteRule, args),
      ),
    triggerManually: async (
      args: AutomationManualTriggerRequest,
      pin?: OpenProjectBinding | null,
    ): Promise<AutomationRun> =>
      callPinnedOrBoundRuntimeActionOr(
        pin,
        "automations",
        "triggerManually",
        { args },
        () => ipcRenderer.invoke(IPC.automationsTriggerManually, args),
      ),
    planTest: async (
      args: AutomationTestRequest,
      pin?: OpenProjectBinding | null,
    ): Promise<AutomationTestPlan> =>
      callPinnedOrBoundRuntimeActionOr(pin, "automations", "planTest", { args }, () =>
        ipcRenderer.invoke(IPC.automationsPlanTest, args),
      ),
    runTest: async (
      args: AutomationTestRequest,
      pin?: OpenProjectBinding | null,
    ): Promise<AutomationRun> =>
      callPinnedOrBoundRuntimeActionOr(pin, "automations", "runTest", { args }, () =>
        ipcRenderer.invoke(IPC.automationsRunTest, args),
      ),
    cleanUpTestRun: async (
      args: { runId: string },
      pin?: OpenProjectBinding | null,
    ): Promise<AutomationTestCleanupResult> =>
      callPinnedOrBoundRuntimeActionOr(pin, "automations", "cleanUpTestRun", { args }, () =>
        ipcRenderer.invoke(IPC.automationsCleanUpTestRun, args),
      ),
    getHistory: async (
      args: {
        id: string;
        limit?: number;
      },
      pin?: OpenProjectBinding | null,
    ): Promise<AutomationRun[]> =>
      callPinnedOrBoundRuntimeActionOr(pin, "automations", "getHistory", { args }, () =>
        ipcRenderer.invoke(IPC.automationsGetHistory, args),
      ),
    listRuns: async (
      args?: AutomationRunListArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<AutomationRun[]> =>
      callPinnedOrBoundRuntimeActionOr(
        pin,
        "automations",
        "listRuns",
        { args: args ?? {} },
        () => ipcRenderer.invoke(IPC.automationsListRuns, args ?? {}),
      ),
    getRunDetail: async (
      runId: string,
      pin?: OpenProjectBinding | null,
    ): Promise<AutomationRunDetail | null> =>
      callPinnedOrBoundRuntimeActionOr(
        pin,
        "automations",
        "getRunDetail",
        { args: { runId } },
        () => ipcRenderer.invoke(IPC.automationsGetRunDetail, { runId }),
      ),
    getIngressStatus: async (pin?: OpenProjectBinding | null): Promise<AutomationIngressStatus> =>
      callPinnedOrBoundRuntimeActionOr(pin, "automations", "getIngressStatus", {}, () =>
        ipcRenderer.invoke(IPC.automationsGetIngressStatus),
      ),
    // An older brain has no such action and refuses it (`action_not_callable`);
    // the builder then falls back to the version table.
    getCapabilities: async (pin?: OpenProjectBinding | null): Promise<AutomationCapabilities> =>
      callPinnedOrBoundRuntimeActionOr(pin, "automations", "getCapabilities", {}, () =>
        ipcRenderer.invoke(IPC.automationsGetCapabilities),
      ),
    refreshWebhookGatewayStatus: async (pin?: OpenProjectBinding | null): Promise<AutomationWebhookGatewayStatus> =>
      callPinnedOrBoundRuntimeActionOr(pin, "automations", "refreshWebhookGatewayStatus", {}, () =>
        ipcRenderer.invoke(IPC.automationsRefreshWebhookGatewayStatus),
      ),
    setWebhookGatewayPublicUrl: async (args: {
      publicUrl?: string | null;
    }, pin?: OpenProjectBinding | null): Promise<AutomationWebhookGatewayStatus> =>
      callPinnedOrBoundRuntimeActionOr(pin,
        "automations",
        "setWebhookGatewayPublicUrl",
        { args },
        () => ipcRenderer.invoke(IPC.automationsSetWebhookGatewayPublicUrl, args),
      ),
    listIngressEvents: async (args?: {
      limit?: number;
    }, pin?: OpenProjectBinding | null): Promise<AutomationIngressEventRecord[]> =>
      callPinnedOrBoundRuntimeActionOr(pin,
        "automations",
        "listIngressEvents",
        { args: args ?? {} },
        () => ipcRenderer.invoke(IPC.automationsListIngressEvents, args ?? {}),
      ),
    parseNaturalLanguage: async (
      req: AutomationParseNaturalLanguageRequest,
      pin?: OpenProjectBinding | null,
    ): Promise<AutomationParseNaturalLanguageResult> =>
      callPinnedOrBoundRuntimeActionOr(pin,
        "automation_planner",
        "parseNaturalLanguage",
        { args: req },
        () => ipcRenderer.invoke(IPC.automationsParseNaturalLanguage, req),
      ),
    validateDraft: async (
      req: AutomationValidateDraftRequest,
      pin?: OpenProjectBinding | null,
    ): Promise<AutomationValidateDraftResult> =>
      callPinnedOrBoundRuntimeActionOr(
        pin,
        "automation_planner",
        "validateDraft",
        { args: req },
        () => ipcRenderer.invoke(IPC.automationsValidateDraft, req),
      ),
    saveDraft: async (
      req: AutomationSaveDraftRequest,
      pin?: OpenProjectBinding | null,
    ): Promise<AutomationSaveDraftResult> =>
      callPinnedOrBoundRuntimeActionOr(pin, "automation_planner", "saveDraft", { args: req }, () =>
        ipcRenderer.invoke(IPC.automationsSaveDraft, req),
      ),
    simulate: async (
      req: AutomationSimulateRequest,
      pin?: OpenProjectBinding | null,
    ): Promise<AutomationSimulateResult> =>
      callPinnedOrBoundRuntimeActionOr(
        pin,
        "automation_planner",
        "simulate",
        { args: req },
        () => ipcRenderer.invoke(IPC.automationsSimulate, req),
      ),
    listScheduledCleanups: async (pin?: OpenProjectBinding | null): Promise<AutomationScheduledCleanup[]> =>
      callPinnedOrBoundRuntimeActionOr(pin,
        "automations",
        "listScheduledCleanups",
        {},
        () => ipcRenderer.invoke(IPC.automationsListScheduledCleanups),
      ),
    cancelScheduledCleanup: async (id: string, pin?: OpenProjectBinding | null): Promise<boolean> =>
      callPinnedOrBoundRuntimeActionOr(pin,
        "automations",
        "cancelScheduledCleanup",
        { args: { id } },
        () => ipcRenderer.invoke(IPC.automationsCancelScheduledCleanup, { id }),
      ),
    linearIngress: {
      getStatus: async (pin?: OpenProjectBinding | null): Promise<AutomationLinearIngressStatus> =>
        callPinnedOrBoundRuntimeActionOr(
          pin,
          "automations",
          "linearIngressGetStatus",
          {},
          () => ipcRenderer.invoke(IPC.automationsLinearIngressGetStatus),
        ),
      setup: async (pin?: OpenProjectBinding | null): Promise<AutomationLinearIngressStatus> =>
        callPinnedOrBoundRuntimeActionOr(
          pin,
          "automations",
          "linearIngressSetup",
          {},
          () => ipcRenderer.invoke(IPC.automationsLinearIngressSetup),
        ),
      teardown: async (pin?: OpenProjectBinding | null): Promise<AutomationLinearIngressStatus> =>
        callPinnedOrBoundRuntimeActionOr(
          pin,
          "automations",
          "linearIngressTeardown",
          {},
          () => ipcRenderer.invoke(IPC.automationsLinearIngressTeardown),
        ),
      pollNow: async (pin?: OpenProjectBinding | null): Promise<AutomationLinearIngressStatus> =>
        callPinnedOrBoundRuntimeActionOr(
          pin,
          "automations",
          "linearIngressPollNow",
          {},
          () => ipcRenderer.invoke(IPC.automationsLinearIngressPollNow),
        ),
    },
    webhooks: {
      list: async (pin?: OpenProjectBinding | null): Promise<AutomationWebhookListEntry[]> =>
        callPinnedOrBoundRuntimeActionOr(pin, "automations", "webhookList", {}, () =>
          ipcRenderer.invoke(IPC.automationsWebhookList),
        ),
      createEndpoint: async (args?: { label?: string | null }, pin?: OpenProjectBinding | null): Promise<AutomationWebhookEndpoint> =>
        callPinnedOrBoundRuntimeActionOr(pin, "automations", "webhookCreateEndpoint", { args: args ?? {} }, () =>
          ipcRenderer.invoke(IPC.automationsWebhookCreateEndpoint, args ?? {}),
        ),
      getEndpoint: async (args: { hookId: string }, pin?: OpenProjectBinding | null): Promise<AutomationWebhookEndpoint> =>
        callPinnedOrBoundRuntimeActionOr(pin, "automations", "webhookGetEndpoint", { args: args }, () =>
          ipcRenderer.invoke(IPC.automationsWebhookGetEndpoint, args),
        ),
      rotateEndpoint: async (args: { hookId: string }, pin?: OpenProjectBinding | null): Promise<AutomationWebhookEndpoint> =>
        callPinnedOrBoundRuntimeActionOr(pin, "automations", "webhookRotateEndpoint", { args: args }, () =>
          ipcRenderer.invoke(IPC.automationsWebhookRotateEndpoint, args),
        ),
      listDeliveries: async (args: { hookId: string; limit?: number }, pin?: OpenProjectBinding | null): Promise<AutomationWebhookDeliverySummary[]> =>
        callPinnedOrBoundRuntimeActionOr(pin, "automations", "webhookListDeliveries", { args: args }, () =>
          ipcRenderer.invoke(IPC.automationsWebhookListDeliveries, args),
        ),
      getDelivery: async (args: { id: string }, pin?: OpenProjectBinding | null): Promise<AutomationWebhookDelivery | null> =>
        callPinnedOrBoundRuntimeActionOr(pin, "automations", "webhookGetDelivery", { args: args }, () =>
          ipcRenderer.invoke(IPC.automationsWebhookGetDelivery, args),
        ),
      replayDelivery: async (args: { id: string }, pin?: OpenProjectBinding | null): Promise<AutomationWebhookDeliverySummary | null> =>
        callPinnedOrBoundRuntimeActionOr(pin, "automations", "webhookReplayDelivery", { args: args }, () =>
          ipcRenderer.invoke(IPC.automationsWebhookReplayDelivery, args),
        ),
      sendTest: async (args: AutomationWebhookTestRequest & { config?: AutomationWebhookTriggerConfig | null }, pin?: OpenProjectBinding | null): Promise<AutomationWebhookTestResult> =>
        callPinnedOrBoundRuntimeActionOr(pin, "automations", "webhookSendTest", { args: args }, () =>
          ipcRenderer.invoke(IPC.automationsWebhookSendTest, args),
        ),
    },
    onEvent: subscribeAutomationsEvents,
  },
  actions: {
    listRegistry: async (pin?: OpenProjectBinding | null): Promise<AdeActionRegistryEntry[]> => {
      if (pin?.kind === "remote") {
        return remoteTargetGate.invoke(IPC.remoteRuntimeListActionRegistry, pin.targetId, {
          id: pin.targetId,
          projectId: pin.projectId,
        });
      }
      if (pin) {
        return ipcRenderer.invoke(IPC.localRuntimeListActionRegistry, { rootPath: pin.rootPath });
      }
      noteDefaultMachineRoute("actions", "listRegistry", "actions.listRegistry");
      const binding = await getRemoteProjectBinding({ fresh: true });
      if (binding) {
        return remoteTargetGate.invoke(IPC.remoteRuntimeListActionRegistry, binding.targetId, {
          id: binding.targetId,
          projectId: binding.projectId,
        });
      }
      const localBinding = await getLocalProjectBinding({ fresh: true });
      if (localBinding) {
        return ipcRenderer.invoke(IPC.localRuntimeListActionRegistry, {
          rootPath: localBinding.rootPath,
        });
      }
      return ipcRenderer.invoke(IPC.adeActionsListRegistry);
    },
  },
  attention: {
    sendNotification: async (
      args: { title: string; body?: string | null; open?: string | null },
      pin?: OpenProjectBinding | null,
    ): Promise<CustomNotificationResult> =>
      callPinnedOrBoundRuntimeActionOr(pin, "attention", "sendNotification", { args }, () =>
        Promise.reject(new Error(`Open a project in ${BRAND.NAME} to send a test notification.`))),
    getSnapshot: async (
      since = 0,
      streamId?: string | null,
    ): Promise<AttentionSnapshot> =>
      ipcRenderer.invoke(IPC.attentionGetSnapshot, {
        since,
        streamId: streamId?.trim() || null,
      }),
    acknowledge: async (args: {
      itemIds: string[];
      sourceRevisions?: Record<string, number>;
      /** Per-item alert identity as rendered — see `acknowledgeActivityItems`. */
      alertFingerprints?: Record<string, string>;
      expectedAccountOwnerId?: string | null;
      seenAt?: string;
      dismissedAt?: string | null;
    }): Promise<AttentionAcknowledgmentOutcome> =>
      ipcRenderer.invoke(IPC.attentionAcknowledge, args),
    reportPresence: async (presence: AttentionPresence): Promise<AttentionPresenceReceipt | void> =>
      ipcRenderer.invoke(IPC.attentionReportPresence, presence),
    getPreferences: async (accountOwnerId: string): Promise<AttentionPreferences | null> =>
      ipcRenderer.invoke(IPC.attentionGetPreferences, { accountOwnerId }),
    putPreferences: async (
      accountOwnerId: string,
      preferences: AttentionPreferences,
    ): Promise<void> =>
      ipcRenderer.invoke(IPC.attentionPutPreferences, {
        accountOwnerId,
        preferences,
      }),
    putMachinePreferences: async (
      accountOwnerId: string,
      machineKey: string,
      preferences: AttentionScopePatch,
    ): Promise<void> =>
      ipcRenderer.invoke(IPC.attentionPutMachinePreferences, {
        accountOwnerId,
        machineKey,
        preferences,
      }),
    listDevices: async (accountOwnerId: string): Promise<AttentionAccountDevice[]> =>
      ipcRenderer.invoke(IPC.attentionListDevices, { accountOwnerId }),
    putDevicePreferences: async (
      accountOwnerId: string,
      deviceId: string,
      preferences: AttentionScopePatch,
    ): Promise<void> =>
      ipcRenderer.invoke(IPC.attentionPutDevicePreferences, {
        accountOwnerId,
        deviceId,
        preferences,
      }),
    // Account data on the relay, so no pin: the name is the same from every machine.
    renameDevice: async (
      accountOwnerId: string,
      deviceId: string,
      customName: string | null,
    ): Promise<{ customName: string | null }> =>
      ipcRenderer.invoke(IPC.attentionRenameDevice, {
        accountOwnerId,
        deviceId,
        customName,
      }),
    putProjectPreferences: async (
      accountOwnerId: string,
      projectId: string,
      preferences: AttentionScopePatch,
    ): Promise<void> =>
      ipcRenderer.invoke(IPC.attentionPutProjectPreferences, {
        accountOwnerId,
        projectId,
        preferences,
      }),
    setSessionMuted: async (
      accountOwnerId: string,
      sessionId: string,
      muted: boolean,
    ): Promise<void> =>
      ipcRenderer.invoke(IPC.attentionSetSessionMuted, {
        accountOwnerId,
        sessionId,
        muted,
      }),
    openItem: async (item: AttentionItem): Promise<void> => {
      await ipcRenderer.invoke(IPC.attentionOpenItem, item);
    },
    onAlert: (cb: (alert: AttentionDesktopAlert) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, payload: AttentionDesktopAlert) => cb(payload);
      ipcRenderer.on(IPC.attentionAlert, listener);
      return () => ipcRenderer.removeListener(IPC.attentionAlert, listener);
    },
    openAlert: async (alert: AttentionDesktopAlert): Promise<void> => {
      await ipcRenderer.invoke(IPC.attentionOpenAlert, alert.itemId);
    },
  },
  captureGesture: {
    updateSettings: async (
      settings: import("../shared/types/captureGesture").CaptureGestureSettings,
    ): Promise<import("../shared/types/captureGesture").CaptureGestureHealth> =>
      ipcRenderer.invoke(IPC.captureGestureUpdateSettings, settings),
    getHealth: async (): Promise<import("../shared/types/captureGesture").CaptureGestureHealth> =>
      ipcRenderer.invoke(IPC.captureGestureGetHealth),
    retry: async (): Promise<import("../shared/types/captureGesture").CaptureGestureHealth> =>
      ipcRenderer.invoke(IPC.captureGestureRetry),
    captureNow: async (): Promise<{ started: boolean }> =>
      ipcRenderer.invoke(IPC.captureGestureCaptureNow),
    onShot: (
      cb: (shot: import("../shared/types/captureGesture").CaptureGestureShot) => void,
    ) => {
      const listener = (
        _event: Electron.IpcRendererEvent,
        shot: import("../shared/types/captureGesture").CaptureGestureShot,
      ) => cb(shot);
      ipcRenderer.on(IPC.captureGestureShot, listener);
      return () => ipcRenderer.removeListener(IPC.captureGestureShot, listener);
    },
    onFailure: (
      cb: (failure: import("../shared/types/captureGesture").CaptureGestureFailure) => void,
    ) => {
      const listener = (
        _event: Electron.IpcRendererEvent,
        failure: import("../shared/types/captureGesture").CaptureGestureFailure,
      ) => cb(failure);
      ipcRenderer.on(IPC.captureGestureFailed, listener);
      return () => ipcRenderer.removeListener(IPC.captureGestureFailed, listener);
    },
  },
  // The notch (`shared/notch.ts`): this Mac's own screen, so no pin. Each chat
  // in a report carries its own machine's pin, and a click keeps it.
  notch: {
    getStatus: async (): Promise<import("../shared/notch").NotchStatus> => ipcRenderer.invoke(IPC.notchGetStatus),
    setSettings: async (patch: import("../shared/notch").NotchSettingsPatch): Promise<import("../shared/notch").NotchStatus> =>
      ipcRenderer.invoke(IPC.notchSetSettings, patch),
    onStatus: (cb: (status: import("../shared/notch").NotchStatus) => void) => {
      notchStatusListeners.add(cb);
      if (lastNotchStatus) cb(lastNotchStatus);
      return () => {
        notchStatusListeners.delete(cb);
      };
    },
    report: (report: import("../shared/notch").NotchDeskReport): void => ipcRenderer.send(IPC.notchReport, report),
  },
  // The quick prompt (`shared/quickPrompt.ts`): this computer's key and its
  // pop-up window, so no pin. The pop-up's own machine calls are the Work
  // box's, with the pins they always take.
  quickPrompt: {
    getStatus: async (): Promise<import("../shared/quickPrompt").QuickPromptStatus> =>
      ipcRenderer.invoke(IPC.quickPromptGetStatus),
    setSettings: async (
      patch: import("../shared/quickPrompt").QuickPromptSettingsPatch,
    ): Promise<import("../shared/quickPrompt").QuickPromptStatus> =>
      ipcRenderer.invoke(IPC.quickPromptSetSettings, patch),
    onStatus: (cb: (status: import("../shared/quickPrompt").QuickPromptStatus) => void) => {
      quickPromptStatusListeners.add(cb);
      if (lastQuickPromptStatus) cb(lastQuickPromptStatus);
      return () => {
        quickPromptStatusListeners.delete(cb);
      };
    },
    setCheckMode: async (on: boolean): Promise<{ listening: boolean }> =>
      ipcRenderer.invoke(IPC.quickPromptSetCheckMode, { on }),
    onCheckPressed: (cb: () => void) => {
      const listener = () => cb();
      ipcRenderer.on(IPC.quickPromptCheckPressed, listener);
      return () => ipcRenderer.removeListener(IPC.quickPromptCheckPressed, listener);
    },
    // A project window: a chat or route the pop-up hands it. A chat carries
    // its own pin (`QuickPromptOpenInMain.pin`), and the open keeps it.
    onOpenInWindow: (cb: (open: QuickPromptOpen) => void) => {
      quickPromptOpenCallbacks.add(cb);
      const early = earlyQuickPromptOpen;
      earlyQuickPromptOpen = null;
      if (early) cb(early);
      return () => {
        quickPromptOpenCallbacks.delete(cb);
      };
    },
    // The pop-up window's own half. Main answers these only from the pop-up.
    popup: {
      onShow: (cb: (show: import("../shared/quickPrompt").QuickPromptShow) => void) => {
        const listener = (_event: Electron.IpcRendererEvent, show: import("../shared/quickPrompt").QuickPromptShow) => cb(show);
        ipcRenderer.on(IPC.quickPromptPopupShow, listener);
        // Main sends a show only to a page that listens: a dev page imports
        // its modules after its load event, so loading is not listening.
        ipcRenderer.send(IPC.quickPromptPopupListening);
        return () => ipcRenderer.removeListener(IPC.quickPromptPopupShow, listener);
      },
      onHidden: (cb: () => void) => {
        const listener = () => cb();
        ipcRenderer.on(IPC.quickPromptPopupHidden, listener);
        return () => ipcRenderer.removeListener(IPC.quickPromptPopupHidden, listener);
      },
      ready: (ready: import("../shared/quickPrompt").QuickPromptReady): void => ipcRenderer.send(IPC.quickPromptPopupReady, ready),
      hide: (reason: import("../shared/quickPrompt").QuickPromptPopupHideReason): void =>
        ipcRenderer.send(IPC.quickPromptPopupHide, reason),
      setBusy: (busy: boolean): void => ipcRenderer.send(IPC.quickPromptPopupBusy, busy),
      hold: (on: boolean): void => ipcRenderer.send(IPC.quickPromptPopupHold, on),
      setPointerThrough: (through: boolean): void => ipcRenderer.send(IPC.quickPromptPopupPointer, through),
      box: (box: import("../shared/quickPrompt").QuickPromptBox): void => ipcRenderer.send(IPC.quickPromptPopupBox, box),
      openInMain: async (target: import("../shared/quickPrompt").QuickPromptOpenInMain): Promise<{ ok: boolean }> =>
        ipcRenderer.invoke(IPC.quickPromptPopupOpenInMain, target),
      /**
       * Opens a project for the pop-up with main's own "open project" calls.
       * Straight to main, not through `project.switchToPath`: this page stays
       * on its project until main binds the new one and sends a show, so a
       * prompt sent meanwhile still goes to the project on screen.
       *
       * `picks` are the ways to open one project, best first. They are one pick:
       * told to main once, so a fallback that runs after a later press is dropped too.
       */
      pickProject: async (picks: readonly import("../shared/quickPrompt").QuickPromptProjectPick[]): Promise<void> => {
        ipcRenderer.send(IPC.quickPromptPopupPicking);
        let failure: unknown = null;
        for (const pick of picks) {
          try {
            if (pick.kind === "local") await ipcRenderer.invoke(IPC.projectSwitchToPath, { rootPath: pick.rootPath });
            else if (pick.kind === "remote") await ipcRenderer.invoke(IPC.remoteRuntimeOpenProject, { id: pick.targetId, projectId: pick.projectId });
            else await ipcRenderer.invoke(IPC.adeCloudOpenProject, { binding: pick.binding });
            return;
          } catch (error) {
            failure ??= error;
          }
        }
        throw failure;
      },
      screenshot: async (): Promise<import("../shared/quickPrompt").QuickPromptScreenshot> =>
        ipcRenderer.invoke(IPC.quickPromptPopupScreenshot),
    },
  },
  usage: {
    // `pin` reads that machine's usage (a Settings page for another machine);
    // without it, the tab's own binding answers.
    getAdeStats: async (args: GetAdeUsageStatsArgs = {}, pin?: OpenProjectBinding | null): Promise<AdeUsageStats | null> => {
      const normalizedArgs: GetAdeUsageStatsArgs = { ...args, scope: args.scope ?? "machine" };
      return callPinnedOrBoundRuntimeActionOr<AdeUsageStats | null>(pin, "usage", "getAdeUsageStats", { args: normalizedArgs }, () =>
        ipcRenderer.invoke(IPC.usageGetAdeStats, normalizedArgs),
      );
    },
    // `pin` reads one machine's snapshot (a Settings page for that machine);
    // without it, the tab's own binding answers.
    getSnapshot: async (pin?: OpenProjectBinding | null): Promise<UsageSnapshot | null> =>
      callPinnedOrBoundRuntimeActionOr(pin, "usage", "getUsageSnapshot", {}, () =>
        ipcRenderer.invoke(IPC.usageGetSnapshot),
      ),
    refresh: async (pin?: OpenProjectBinding | null): Promise<UsageSnapshot | null> =>
      callPinnedOrBoundRuntimeActionOr(pin, "usage", "forceRefresh", {}, () =>
        ipcRenderer.invoke(IPC.usageRefresh),
      ),
    refreshHistory: async (pin?: OpenProjectBinding | null): Promise<UsageSnapshot | null> =>
      callPinnedOrBoundRuntimeActionOr(pin, "usage", "refreshHistory", {}, () =>
        ipcRenderer.invoke(IPC.usageRefreshHistory),
      ),
    noteDemand: async (pin?: OpenProjectBinding | null): Promise<UsageSnapshot | null> =>
      callPinnedOrBoundRuntimeActionOr(pin, "usage", "noteQuotaDemand", {}, () =>
        ipcRenderer.invoke(IPC.usageNoteDemand),
      ),
    // `pin` spends on the machine whose snapshot showed the credit (a Settings
    // page or chat on another machine); without it, the tab's binding answers.
    consumeResetCredit: async (args: {
      accountId: string;
      /** The kind the person confirmed; the host spends nothing if its next differs. */
      kind?: UsageResetCreditKind;
    }, pin?: OpenProjectBinding | null): Promise<UsageResetCreditResult> =>
      callPinnedOrBoundRuntimeActionOr(pin, "usage", "consumeResetCredit", { args }, () =>
        ipcRenderer.invoke(IPC.usageConsumeResetCredit, args),
      ),
    getCostBreakdown: async (args: GetAdeUsageCostBreakdownArgs, pin?: OpenProjectBinding | null): Promise<AdeUsageCostBreakdown | null> =>
      callPinnedOrBoundRuntimeActionOr(pin, "usage", "getCostBreakdown", { args }, () =>
        ipcRenderer.invoke(IPC.usageGetCostBreakdown, args),
      ),
    getModelDetail: async (args: GetAdeUsageModelDetailArgs, pin?: OpenProjectBinding | null): Promise<AdeUsageModelDetail | null> =>
      callPinnedOrBoundRuntimeActionOr(pin, "usage", "getModelDetail", { args }, () =>
        ipcRenderer.invoke(IPC.usageGetModelDetail, args),
      ),
    // The models the machine `pin` names can run, with their registry
    // profiles. No local IPC: without a runtime there is no catalogue.
    getModelCatalog: async (
      args: { provider?: string } = {},
      pin?: OpenProjectBinding | null,
    ): Promise<{ catalog: UserModelCatalog } | null> =>
      callPinnedOrBoundRuntimeActionOr<{ catalog: UserModelCatalog } | null>(
        pin, "usage", "getModelCatalog", { args }, async () => null,
      ),
    // Machine-level (this computer's `gh` login), so main answers it directly.
    getGithubContributions: async (): Promise<GithubContributionCalendar | null> =>
      ipcRenderer.invoke(IPC.usageGetGithubContributions),
    getModelPriceOverrides: async (pin?: OpenProjectBinding | null): Promise<AdeUsagePriceOverrides | null> =>
      callPinnedOrBoundRuntimeActionOr(pin, "usage", "getModelPriceOverrides", {}, () =>
        ipcRenderer.invoke(IPC.usageGetModelPriceOverrides),
      ),
    setModelPriceOverride: async (args: SetAdeUsageModelPriceArgs, pin?: OpenProjectBinding | null): Promise<AdeUsagePriceOverrides> =>
      callPinnedOrBoundRuntimeActionOr(pin, "usage", "setModelPriceOverride", { args }, () =>
        ipcRenderer.invoke(IPC.usageSetModelPriceOverride, args),
      ),
    checkBudget: async (args: BudgetCheckArgs, pin?: OpenProjectBinding | null): Promise<BudgetCheckResult> =>
      callPinnedOrBoundRuntimeActionOr(pin, "budget", "checkBudget", { args }, () =>
        ipcRenderer.invoke(IPC.usageCheckBudget, args),
      ),
    getCumulativeUsage: async (args: {
      scope: BudgetCapScope;
      scopeId?: string;
      provider?: BudgetCapProvider;
    }, pin?: OpenProjectBinding | null): Promise<{
      totalTokens: number;
      totalCostUsd: number;
      weekKey: string;
    }> =>
      callPinnedOrBoundRuntimeActionOr(pin, "budget", "getCumulativeUsage", { args }, () =>
        ipcRenderer.invoke(IPC.usageGetCumulativeUsage, args),
      ),
    getBudgetConfig: async (pin?: OpenProjectBinding | null): Promise<BudgetCapConfig> =>
      callPinnedOrBoundRuntimeActionOr(pin, "budget", "getConfig", {}, () =>
        ipcRenderer.invoke(IPC.usageGetBudgetConfig),
      ),
    saveBudgetConfig: async (
      config: BudgetCapConfig,
      pin?: OpenProjectBinding | null,
    ): Promise<BudgetCapConfig> =>
      callPinnedOrBoundRuntimeActionOr(
        pin,
        "budget",
        "updateConfig",
        { args: config },
        () => ipcRenderer.invoke(IPC.usageSaveBudgetConfig, config),
      ),
    onUpdate: subscribeUsageUpdateEvents,
  },
  lanes: {
    list: async (
      args: ListLanesArgs = {},
      pin?: OpenProjectBinding | null,
    ): Promise<LaneSummary[]> => {
      if (pin) {
        return callPinnedRuntimeAction<LaneSummary[]>(pin, "lane", "list", { args });
      }
      const runtime = await callProjectRuntimeActionIfBound<LaneSummary[]>(
        "lane",
        "list",
        { args },
      );
      if (runtime.handled) return runtime.result;
      return lanesListCache.get(serializeIpcCacheArgs(args));
    },
    listSnapshots: async (
      args: ListLanesArgs = {},
      pin?: OpenProjectBinding | null,
    ): Promise<LaneListSnapshot[]> => {
      const runtime = await callPinnedOrBoundRuntimeActionIfBound<LaneListSnapshot[]>(pin,
        "lane",
        "listSnapshots",
        { args },
      );
      if (runtime.handled) return runtime.result;
      return lanesListSnapshotsCache.get(serializeIpcCacheArgs(args));
    },
    create: async (args: CreateLaneArgs, pin?: OpenProjectBinding | null): Promise<LaneSummary> => {
      clearGitReadCaches();
      const lane = pin
        ? await callPinnedRuntimeAction<LaneSummary>(pin, "lane", "create", { args })
        : await callProjectRuntimeActionOr<LaneSummary>(
            "lane",
            "create",
            { args },
            () => ipcRenderer.invoke(IPC.lanesCreate, args),
          );
      clearGitReadCaches();
      return lane as LaneSummary;
    },
    importBranch: async (
      args: ImportBranchLaneArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<LaneSummary> => {
      clearGitReadCaches();
      const lane = await callPinnedOrBoundRuntimeActionOr<LaneSummary>(
        pin,
        "lane",
        "importBranch",
        { args },
        () => ipcRenderer.invoke(IPC.lanesImportBranch, args),
      );
      clearGitReadCaches();
      return lane as LaneSummary;
    },
    previewBranchSwitch: async (
      args: LaneBranchSwitchArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<LaneBranchSwitchPreview> =>
      callPinnedOrBoundRuntimeActionOr(pin, "lane", "previewBranchSwitch", { args }, () =>
        ipcRenderer.invoke(IPC.lanesPreviewBranchSwitch, args),
      ),
    switchBranch: async (
      args: LaneBranchSwitchArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<LaneBranchSwitchResult> => {
      clearGitReadCaches();
      const result = await callPinnedOrBoundRuntimeActionOr<LaneBranchSwitchResult>(pin,
        "lane",
        "switchBranch",
        { args },
        () => ipcRenderer.invoke(IPC.lanesSwitchBranch, args),
      );
      clearGitReadCaches();
      return result as LaneBranchSwitchResult;
    },
    getBranchDrift: async (args: { laneId: string }, pin?: OpenProjectBinding | null): Promise<LaneBranchDrift | null> =>
      callPinnedOrBoundRuntimeActionOr(pin, "lane", "getBranchDrift", { args }, () =>
        ipcRenderer.invoke(IPC.lanesGetBranchDrift, args),
      ),
    resolveBranchDrift: async (
      args: ResolveLaneBranchDriftArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<ResolveLaneBranchDriftResult> => {
      clearGitReadCaches();
      const result = await callPinnedOrBoundRuntimeActionOr<ResolveLaneBranchDriftResult>(pin,
        "lane",
        "resolveBranchDrift",
        { args },
        () => ipcRenderer.invoke(IPC.lanesResolveBranchDrift, args),
      );
      clearGitReadCaches();
      return result as ResolveLaneBranchDriftResult;
    },
    rename: async (args: RenameLaneArgs, pin?: OpenProjectBinding | null): Promise<void> => {
      clearGitReadCaches();
      if (pin) {
        await callPinnedRuntimeAction<void>(pin, "lane", "rename", { args });
      } else {
        await callProjectRuntimeActionOr("lane", "rename", { args }, () =>
          ipcRenderer.invoke(IPC.lanesRename, args),
        );
      }
      clearGitReadCaches();
    },
    // The lane's own machine renames its branch: a pin goes to that machine.
    renameBranch: async (args: RenameLaneBranchArgs, pin?: OpenProjectBinding | null): Promise<RenameLaneBranchResult> => {
      const result = await callPinnedOrBoundRuntimeActionOr<RenameLaneBranchResult>(pin, "lane", "renameBranch", { args }, () =>
        ipcRenderer.invoke(IPC.lanesRenameBranch, args),
      );
      if (!args.dryRun) clearGitReadCaches();
      return result;
    },
    checkBranchName: async (args: { name: string }, pin?: OpenProjectBinding | null): Promise<LaneBranchNameCheck> =>
      callPinnedOrBoundRuntimeActionOr<LaneBranchNameCheck>(pin, "lane", "checkBranchName", { args }, () =>
        ipcRenderer.invoke(IPC.lanesCheckBranchName, args),
      ),
    updateAppearance: async (
      args: UpdateLaneAppearanceArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<void> => {
      clearGitReadCaches();
      await callPinnedOrBoundRuntimeActionOr(
        pin,
        "lane",
        "updateAppearance",
        { args },
        () => ipcRenderer.invoke(IPC.lanesUpdateAppearance, args),
      );
      clearGitReadCaches();
    },
    archive: async (
      args: ArchiveLaneArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<void> => {
      clearGitReadCaches();
      await callPinnedOrBoundRuntimeActionOr(pin, "lane", "archive", { args }, () =>
        ipcRenderer.invoke(IPC.lanesArchive, args),
      );
      clearGitReadCaches();
    },
    archiveAndReclaim: async (
      args: ArchiveAndReclaimLaneArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<ArchiveAndReclaimLaneResult> => {
      clearGitReadCaches();
      const result = await callPinnedOrBoundRuntimeActionOr<ArchiveAndReclaimLaneResult>(
        pin,
        "lane",
        "archiveAndReclaim",
        { args },
        () => ipcRenderer.invoke(IPC.lanesArchiveAndReclaim, args),
      );
      clearGitReadCaches();
      return result;
    },
    unarchive: async (
      args: ArchiveLaneArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<RestoreLaneResult> => {
      clearGitReadCaches();
      const result = await callPinnedOrBoundRuntimeActionOr<RestoreLaneResult>(
        pin,
        "lane",
        "unarchive",
        { args },
        () => ipcRenderer.invoke(IPC.lanesUnarchive, args),
      );
      clearGitReadCaches();
      return result;
    },
    delete: async (args: DeleteLaneArgs, pin?: OpenProjectBinding | null): Promise<void> => {
      clearGitReadCaches();
      rememberLaneDeleteOrigin(args.laneId, pin ?? currentProjectBinding);
      // A lane on another machine: the machine answers once the delete is
      // under way, and short progress reads say when it is done, so a slow or
      // dropped link cannot fail it (shared/laneDeleteFollow.ts). The machine
      // is fixed here, for the start and every read.
      const remotePin = pin ? (pin.kind === "remote" ? pin : null)
        : currentProjectBinding?.kind === "remote" ? currentProjectBinding : null;
      if (remotePin) {
        await deleteLaneAndFollow({
          laneId: args.laneId,
          start: () => callPinnedRuntimeAction<DeleteLaneResult>(remotePin, "lane", "delete", { args: { ...args, background: true } }),
          readProgress: () => callPinnedRuntimeAction<LaneDeleteProgress[]>(remotePin, "lane", "listDeleteProgress", {}),
          wait: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
        });
      } else if (pin) {
        await callPinnedRuntimeAction<void>(pin, "lane", "delete", { args });
      } else {
        await callProjectRuntimeActionOr("lane", "delete", { args }, () =>
          ipcRenderer.invoke(IPC.lanesDelete, args),
        );
      }
      clearGitReadCaches();
    },
    cancelDelete: async (
      args: { laneId: string },
      pin?: OpenProjectBinding | null,
    ): Promise<{ cancelled: boolean; reason?: string }> =>
      callPinnedOrBoundRuntimeActionOr(
        pin,
        "lane",
        "cancelDelete",
        { arg: args.laneId },
        () => ipcRenderer.invoke(IPC.lanesDeleteCancel, args),
      ),
    cancelGitWrite: async (
      args: CancelLaneGitWriteArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<CancelLaneGitWriteResult> =>
      callPinnedOrBoundRuntimeActionOr(
        pin,
        "lane",
        "cancelGitWrite",
        { args },
        () => ipcRenderer.invoke(IPC.lanesCancelGitWrite, args),
      ),
    listDeleteProgress: async (pin?: OpenProjectBinding | null): Promise<LaneDeleteProgress[]> =>
      callPinnedOrBoundRuntimeActionOr(pin, "lane", "listDeleteProgress", {}, () =>
        ipcRenderer.invoke(IPC.lanesListDeleteProgress),
      ),
    listDeleted: async (pin?: OpenProjectBinding | null): Promise<DeletedLaneSnapshot[]> =>
      callPinnedOrBoundRuntimeActionOr(pin, "lane", "listDeletedLanes", {}, () =>
        ipcRenderer.invoke(IPC.lanesListDeleted),
      ),
    restoreDeleted: async (args: RestoreDeletedLaneArgs, pin?: OpenProjectBinding | null): Promise<RestoreDeletedLaneResult> =>
      callPinnedOrBoundRuntimeActionOr(pin, "lane", "restoreDeletedLane", { args }, () =>
        ipcRenderer.invoke(IPC.lanesRestoreDeleted, args),
      ),
    removeDeleted: async (args: { id: string }, pin?: OpenProjectBinding | null): Promise<{ removed: boolean }> =>
      callPinnedOrBoundRuntimeActionOr(pin, "lane", "removeDeletedLane", { args }, () =>
        ipcRenderer.invoke(IPC.lanesRemoveDeleted, args),
      ),
    /**
     * "Push this branch?" before an ADE Cloud launch, on the machine that has
     * the project (the pin), and its push. The project's own runtime answers
     * both; there is no older local route for them.
     */
    cloudStartBranch: async (args: CloudStartBranchArgs, pin?: OpenProjectBinding | null): Promise<CloudStartBranchCheck> =>
      callPinnedOrBoundRuntimeActionOr(pin, "lane", "cloudStartBranch", { args }, () =>
        Promise.reject(new Error(`Open the project in ${BRAND.NAME} first.`))),
    pushCloudStartBranch: async (args: CloudStartBranchArgs, pin?: OpenProjectBinding | null): Promise<CloudStartBranchCheck> =>
      callPinnedOrBoundRuntimeActionOr(pin, "lane", "pushCloudStartBranch", { args }, () =>
        Promise.reject(new Error(`Open the project in ${BRAND.NAME} first.`))),
    getDeleteRisk: async (
      args: { laneId: string },
      pin?: OpenProjectBinding | null,
    ): Promise<LaneDeleteRisk> =>
      callPinnedOrBoundRuntimeActionOr(
        pin,
        "lane",
        "getDeleteRisk",
        { arg: args.laneId },
        () => ipcRenderer.invoke(IPC.lanesGetDeleteRisk, args),
      ),
    getReclaimRisk: async (
      args: { laneId: string },
      pin?: OpenProjectBinding | null,
    ): Promise<LaneReclaimRisk> =>
      callPinnedOrBoundRuntimeActionOr(
        pin,
        "lane",
        "getReclaimRisk",
        { args },
        () => ipcRenderer.invoke(IPC.lanesGetReclaimRisk, args),
      ),
    onDeleteEvent: (
      callback: (ev: LaneDeleteEvent) => void,
      pin?: OpenProjectBinding | null,
    ) => {
      const cb = (ev: LaneDeleteEvent) => callback(withLaneDeleteOrigin(ev));
      const removePinned = subscribePinnedProjectRuntimeEvents(
        pin,
        (payload) => toWrappedEvent<LaneDeleteEvent>(
          payload,
          "lane_delete_event",
        ),
        cb,
        "lane delete",
        clearGitReadCaches,
      );
      if (removePinned) return removePinned;
      const listener = (
        _event: Electron.IpcRendererEvent,
        payload: LaneDeleteEvent,
      ) => cb(payload);
      ipcRenderer.on(IPC.lanesDeleteEvent, listener);
      const removeRemote = subscribeRemoteLaneDeleteEvents(cb);
      return () => {
        removeRemote();
        ipcRenderer.removeListener(IPC.lanesDeleteEvent, listener);
      };
    },
    onLifecycleEvent: (cb: (ev: LaneLifecycleEvent) => void, pin?: OpenProjectBinding | null) => {
      const removePinned = subscribePinnedFanoutEvents(pin, remoteLaneLifecycleEventFanout, cb, "lanes.onLifecycleEvent");
      if (removePinned) return removePinned;
      // A fresh callback per subscription: the fan-out counts subscribers by callback.
      const removeLocal = laneLifecycleEventFanout((payload) => cb(payload));
      const removeRemote = subscribeRemoteLaneLifecycleEvents(cb);
      return () => {
        removeRemote();
        removeLocal();
      };
    },
    attachLinearIssueToSession: async (args: {
      chatSessionId: string;
      issues: LaneLinearIssue[];
      role?: string;
      source?: string;
      includeInPr?: boolean;
      closeOnMerge?: boolean;
    }, pin?: OpenProjectBinding | null): Promise<SessionLinearIssueLink[]> =>
      callPinnedOrBoundRuntimeActionOr(pin, "lane", "attachLinearIssueToSession", { args }, () =>
        ipcRenderer.invoke(IPC.lanesAttachLinearIssueToSession, args),
      ),
    // The link lives on the chat's machine, so a pinned chat names it.
    detachLinearIssueFromSession: async (
      args: { chatSessionId: string; issueId?: string },
      pin?: OpenProjectBinding | null,
    ): Promise<boolean> =>
      callPinnedOrBoundRuntimeActionOr(pin, "lane", "detachLinearIssueFromSession", { args }, () =>
        ipcRenderer.invoke(IPC.lanesDetachLinearIssueFromSession, args),
      ),
    listLinearIssuesForSession: async (args: { chatSessionId: string }, pin?: OpenProjectBinding | null): Promise<SessionLinearIssueLink[]> =>
      callPinnedOrBoundRuntimeActionOr(pin, "lane", "listLinearIssuesForSession", { args }, () =>
        ipcRenderer.invoke(IPC.lanesListLinearIssuesForSession, args),
      ),
    listLinearIssuesForLaneSessions: async (args: { laneId: string }, pin?: OpenProjectBinding | null): Promise<SessionLinearIssueLink[]> =>
      callPinnedOrBoundRuntimeActionOr(pin, "lane", "listLinearIssuesForLaneSessions", { args }, () =>
        ipcRenderer.invoke(IPC.lanesListLinearIssuesForLaneSessions, args),
      ),
    attachGitHubIssueToSession: async (args: {
      chatSessionId: string;
      issues: LaneGitHubIssue[];
      role?: string;
      source?: string;
      includeInPr?: boolean;
      closeOnMerge?: boolean;
    }, pin?: OpenProjectBinding | null): Promise<SessionGitHubIssueLink[]> =>
      callPinnedOrBoundRuntimeActionOr(pin, "lane", "attachGitHubIssueToSession", { args }, () =>
        ipcRenderer.invoke(IPC.lanesAttachGitHubIssueToSession, args),
      ),
    detachGitHubIssueFromSession: async (
      args: { chatSessionId: string; issueId?: string },
      pin?: OpenProjectBinding | null,
    ): Promise<boolean> =>
      callPinnedOrBoundRuntimeActionOr(pin, "lane", "detachGitHubIssueFromSession", { args }, () =>
        ipcRenderer.invoke(IPC.lanesDetachGitHubIssueFromSession, args),
      ),
    listGitHubIssuesForSession: async (args: { chatSessionId: string }, pin?: OpenProjectBinding | null): Promise<SessionGitHubIssueLink[]> =>
      callPinnedOrBoundRuntimeActionOr(pin, "lane", "listGitHubIssuesForSession", { args }, () =>
        ipcRenderer.invoke(IPC.lanesListGitHubIssuesForSession, args),
      ),
    listGitHubIssuesForLaneSessions: async (args: { laneId: string }, pin?: OpenProjectBinding | null): Promise<SessionGitHubIssueLink[]> =>
      callPinnedOrBoundRuntimeActionOr(pin, "lane", "listGitHubIssuesForLaneSessions", { args }, () =>
        ipcRenderer.invoke(IPC.lanesListGitHubIssuesForLaneSessions, args),
      ),
    attachJiraIssueToSession: async (
      args: {
        chatSessionId: string;
        issues: LaneJiraIssue[];
        role?: string;
        source?: string;
        includeInPr?: boolean;
        closeOnMerge?: boolean;
      },
      pin?: OpenProjectBinding | null,
    ): Promise<SessionJiraIssueLink[]> =>
      callPinnedOrBoundRuntimeActionOr(pin, "lane", "attachJiraIssueToSession", { args }, () =>
        ipcRenderer.invoke(IPC.lanesAttachJiraIssueToSession, args),
      ),
    detachJiraIssueFromSession: async (
      args: { chatSessionId: string; issueId?: string },
      pin?: OpenProjectBinding | null,
    ): Promise<boolean> =>
      callPinnedOrBoundRuntimeActionOr(pin, "lane", "detachJiraIssueFromSession", { args }, () =>
        ipcRenderer.invoke(IPC.lanesDetachJiraIssueFromSession, args),
      ),
    listJiraIssuesForSession: async (
      args: { chatSessionId: string },
      pin?: OpenProjectBinding | null,
    ): Promise<SessionJiraIssueLink[]> =>
      callPinnedOrBoundRuntimeActionOr(pin, "lane", "listJiraIssuesForSession", { args }, () =>
        ipcRenderer.invoke(IPC.lanesListJiraIssuesForSession, args),
      ),
    listJiraIssuesForLaneSessions: async (
      args: { laneId: string },
      pin?: OpenProjectBinding | null,
    ): Promise<SessionJiraIssueLink[]> =>
      callPinnedOrBoundRuntimeActionOr(pin, "lane", "listJiraIssuesForLaneSessions", { args }, () =>
        ipcRenderer.invoke(IPC.lanesListJiraIssuesForLaneSessions, args),
      ),
    unlinkLinearIssues: async (args: { laneId: string; issueId?: string }, pin?: OpenProjectBinding | null): Promise<boolean> =>
      callPinnedOrBoundRuntimeActionOr(pin, "lane", "unlinkLinearIssues", { args }, () =>
        ipcRenderer.invoke(IPC.lanesUnlinkLinearIssues, args),
      ),
    rebaseStart: async (args: RebaseStartArgs, pin?: OpenProjectBinding | null): Promise<RebaseStartResult> =>
      callPinnedOrBoundRuntimeActionOr(pin, "lane", "rebaseStart", { args }, () =>
        ipcRenderer.invoke(IPC.lanesRebaseStart, args),
      ),
    rebasePush: async (args: RebasePushArgs, pin?: OpenProjectBinding | null): Promise<RebaseRun> =>
      callPinnedOrBoundRuntimeActionOr(pin, "lane", "rebasePush", { args }, () =>
        ipcRenderer.invoke(IPC.lanesRebasePush, args),
      ),
    rebaseRollback: async (args: RebaseRollbackArgs, pin?: OpenProjectBinding | null): Promise<RebaseRun> =>
      callPinnedOrBoundRuntimeActionOr(pin, "lane", "rebaseRollback", { args }, () =>
        ipcRenderer.invoke(IPC.lanesRebaseRollback, args),
      ),
    rebaseAbort: async (args: RebaseAbortArgs, pin?: OpenProjectBinding | null): Promise<RebaseRun> =>
      callPinnedOrBoundRuntimeActionOr(pin, "lane", "rebaseAbort", { args }, () =>
        ipcRenderer.invoke(IPC.lanesRebaseAbort, args),
      ),
    rebaseSubscribe: (cb: (ev: RebaseRunEventPayload) => void, pin?: OpenProjectBinding | null) => {
      // A run on another machine streams from that machine's runtime.
      const removePinned = subscribePinnedProjectRuntimeEvents(
        pin,
        (payload) => toWrappedEvent<RebaseRunEventPayload>(payload, "lane_rebase_event"),
        cb,
        "lane rebase",
      );
      if (removePinned) return removePinned;
      const listener = (
        _event: Electron.IpcRendererEvent,
        payload: RebaseRunEventPayload,
      ) => cb(payload);
      ipcRenderer.on(IPC.lanesRebaseEvent, listener);
      const removeRemote = subscribeRemoteLaneRebaseEvents(cb);
      return () => {
        removeRemote();
        ipcRenderer.removeListener(IPC.lanesRebaseEvent, listener);
      };
    },
    openFolder: async (args: { laneId: string }, pin?: OpenProjectBinding | null): Promise<void> => {
      if (!pin) noteDefaultMachineRoute("lane", "openFolder", "lanes.openFolder");
      const binding = pin ? (pin.kind === "remote" ? pin : null) : await getRemoteProjectBinding();
      if (binding) {
        throw new Error(
          "Remote lane folders cannot be opened on this machine. Copy the remote path instead.",
        );
      }
      // A local pin names its project, which may not be the window's.
      await ipcRenderer.invoke(IPC.lanesOpenFolder, withLocalPinRoot(args, pin));
    },
    revealWorktree: async (args: { laneId: string }, pin?: OpenProjectBinding | null): Promise<void> => {
      if (!pin) noteDefaultMachineRoute("lane", "revealWorktree", "lanes.revealWorktree");
      const binding = pin ? (pin.kind === "remote" ? pin : null) : await getRemoteProjectBinding();
      if (binding) {
        throw new Error(
          "Remote lane folders cannot be revealed on this machine. Copy the remote path instead.",
        );
      }
      await ipcRenderer.invoke(IPC.lanesRevealWorktree, withLocalPinRoot(args, pin));
    },
    revealLeftoverWorktree: async (
      args: { laneId: string; rootPath?: string },
      pin?: OpenProjectBinding | null,
    ): Promise<void> => {
      // `rootPath` names the project on this machine whose delete left the
      // folder, which can be another tab than the one this window shows now.
      const remote = pin
        ? (pin.kind === "remote" ? pin : null)
        : (args.rootPath ? null : await getRemoteProjectBinding());
      if (remote) {
        throw new Error(
          "Remote lane folders cannot be revealed on this machine. Copy the remote path instead.",
        );
      }
      await ipcRenderer.invoke(IPC.lanesRevealLeftoverWorktree, args);
    },
    deleteLeftoverWorktree: async (
      args: { laneId: string; rootPath?: string },
      pin?: OpenProjectBinding | null,
    ): Promise<{ removed: boolean }> => {
      if (pin) {
        return callPinnedRuntimeAction<{ removed: boolean }>(pin, "lane", "deleteLeftoverWorktree", {
          args: { laneId: args.laneId },
        });
      }
      // A project on this machine: main asks that project's runtime, then its
      // in-process service, whichever tab the window shows now.
      if (args.rootPath) return ipcRenderer.invoke(IPC.lanesDeleteLeftoverWorktree, args);
      return callProjectRuntimeActionOr("lane", "deleteLeftoverWorktree", { args }, () =>
        ipcRenderer.invoke(IPC.lanesDeleteLeftoverWorktree, args),
      );
    },
    initEnv: async (
      args: InitLaneEnvArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<LaneEnvInitProgress> =>
      callPinnedOrBoundRuntimeActionOr(pin, "lane", "initEnv", { args }, () =>
        ipcRenderer.invoke(IPC.lanesInitEnv, args),
      ),
    getEnvStatus: async (
      args: GetLaneEnvStatusArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<LaneEnvInitProgress | null> =>
      callPinnedOrBoundRuntimeActionOr(pin, "lane", "getEnvStatus", { args }, () =>
        ipcRenderer.invoke(IPC.lanesGetEnvStatus, args),
      ),
    getOverlay: async (
      args: GetLaneOverlayArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<LaneOverlayOverrides> =>
      callPinnedOrBoundRuntimeActionOr(pin, "lane", "getOverlay", { args }, () =>
        ipcRenderer.invoke(IPC.lanesGetOverlay, args),
      ),
    onEnvEvent: (cb: (ev: LaneEnvInitEvent) => void, pin?: OpenProjectBinding | null) => {
      const removePinned = subscribePinnedFanoutEvents(pin, remoteLaneEnvEventFanout, cb, "lanes.onEnvEvent");
      if (removePinned) return removePinned;
      const listener = (
        _event: Electron.IpcRendererEvent,
        payload: LaneEnvInitEvent,
      ) => cb(payload);
      ipcRenderer.on(IPC.lanesEnvEvent, listener);
      const removeRemote = subscribeRemoteLaneEnvEvents(cb);
      return () => {
        removeRemote();
        ipcRenderer.removeListener(IPC.lanesEnvEvent, listener);
      };
    },
    listTemplates: async (pin?: OpenProjectBinding | null): Promise<LaneTemplate[]> =>
      callPinnedOrBoundRuntimeActionOr(pin, "lane", "listTemplates", {}, () =>
        ipcRenderer.invoke(IPC.lanesListTemplates),
      ),
    // Runtime-only: the brain reads the checkout of the machine that owns it.
    getDependencyStatus: (
      args: GetLaneDependencyStatusArgs = {},
      pin?: OpenProjectBinding | null,
    ): Promise<LaneDependencyStatus> =>
      callPinnedOrBoundRuntimeActionOr<LaneDependencyStatus>(pin, "lane", "getDependencyStatus", { args }, () =>
        Promise.reject(new Error(`Package status needs a connected ${BRAND.NAME} runtime.`))),
    acknowledgeDependencyStatus: (
      args: AcknowledgeLaneDependencyStatusArgs = {},
      pin?: OpenProjectBinding | null,
    ): Promise<LaneDependencyStatus> =>
      callPinnedOrBoundRuntimeActionOr<LaneDependencyStatus>(pin, "lane", "acknowledgeDependencyStatus", { args }, () =>
        Promise.reject(new Error(`Package status needs a connected ${BRAND.NAME} runtime.`))),
    getTemplate: async (
      args: GetLaneTemplateArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<LaneTemplate | null> =>
      callPinnedOrBoundRuntimeActionOr(pin, "lane", "getTemplate", { args }, () =>
        ipcRenderer.invoke(IPC.lanesGetTemplate, args),
      ),
    /** How new lanes start in this project, on the machine `pin` names. */
    getNewLaneDefaults: async (pin?: OpenProjectBinding | null): Promise<NewLaneDefaultsSnapshot> =>
      callPinnedOrBoundRuntimeActionOr<NewLaneDefaultsSnapshot>(pin, "lane", "getNewLaneDefaults", {}, () =>
        ipcRenderer.invoke(IPC.lanesGetNewLaneDefaults),
      ),
    setNewLaneDefaults: async (
      args: { defaults: NewLaneDefaultsPatch },
      pin?: OpenProjectBinding | null,
    ): Promise<NewLaneDefaultsSnapshot> =>
      callPinnedOrBoundRuntimeActionOr<NewLaneDefaultsSnapshot>(pin, "lane", "setNewLaneDefaults", { args }, () =>
        ipcRenderer.invoke(IPC.lanesSetNewLaneDefaults, args),
      ),
    /** One computer's own branch names for the project on the machine `pin` names. */
    setComputerBranchNames: async (
      args: SetComputerBranchNamesArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<NewLaneDefaultsSnapshot> =>
      callPinnedOrBoundRuntimeActionOr<NewLaneDefaultsSnapshot>(pin, "lane", "setComputerBranchNames", { args }, async () => {
        throw new Error("Branch names per computer need your account. Sign in, then try again.");
      }),
    getDefaultTemplate: async (pin?: OpenProjectBinding | null): Promise<string | null> =>
      callPinnedOrBoundRuntimeActionOr(pin, "lane", "getDefaultTemplate", {}, () =>
        ipcRenderer.invoke(IPC.lanesGetDefaultTemplate),
      ),
    setDefaultTemplate: async (
      args: SetDefaultLaneTemplateArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<void> => {
      await callPinnedOrBoundRuntimeActionOr(
        pin,
        "lane",
        "setDefaultTemplate",
        { args },
        () => ipcRenderer.invoke(IPC.lanesSetDefaultTemplate, args),
      );
    },
    applyTemplate: async (
      args: ApplyLaneTemplateArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<LaneEnvInitProgress> =>
      callPinnedOrBoundRuntimeActionOr<LaneEnvInitProgress>(
        pin,
        "lane",
        "applyTemplate",
        { args },
        () => ipcRenderer.invoke(IPC.lanesApplyTemplate, args),
      ),
    saveTemplate: async (args: SaveLaneTemplateArgs, pin?: OpenProjectBinding | null): Promise<void> => {
      await callPinnedOrBoundRuntimeActionOr(pin, "lane", "saveTemplate", { args }, () =>
        ipcRenderer.invoke(IPC.lanesSaveTemplate, args),
      );
    },
    deleteTemplate: async (args: DeleteLaneTemplateArgs, pin?: OpenProjectBinding | null): Promise<void> => {
      await callPinnedOrBoundRuntimeActionOr(pin, "lane", "deleteTemplate", { args }, () =>
        ipcRenderer.invoke(IPC.lanesDeleteTemplate, args),
      );
    },
    portGetLease: async (args: GetPortLeaseArgs, pin?: OpenProjectBinding | null): Promise<PortLease | null> =>
      callPinnedOrBoundRuntimeActionOr(pin, "lane", "portGetLease", { args }, () =>
        ipcRenderer.invoke(IPC.lanesPortGetLease, args),
      ),
    portListLeases: async (pin?: OpenProjectBinding | null): Promise<PortLease[]> =>
      callPinnedOrBoundRuntimeActionOr(pin, "lane", "portListLeases", {}, () =>
        ipcRenderer.invoke(IPC.lanesPortListLeases),
      ),
    portAcquire: async (args: AcquirePortLeaseArgs, pin?: OpenProjectBinding | null): Promise<PortLease> =>
      callPinnedOrBoundRuntimeActionOr(pin, "lane", "portAcquire", { args }, () =>
        ipcRenderer.invoke(IPC.lanesPortAcquire, args),
      ),
    portRelease: async (args: ReleasePortLeaseArgs, pin?: OpenProjectBinding | null): Promise<void> => {
      await callPinnedOrBoundRuntimeActionOr(pin, "lane", "portRelease", { args }, () =>
        ipcRenderer.invoke(IPC.lanesPortRelease, args),
      );
    },
    portListConflicts: async (pin?: OpenProjectBinding | null): Promise<PortConflict[]> =>
      callPinnedOrBoundRuntimeActionOr(pin, "lane", "portListConflicts", {}, () =>
        ipcRenderer.invoke(IPC.lanesPortListConflicts),
      ),
    portRecoverOrphans: async (pin?: OpenProjectBinding | null): Promise<PortLease[]> =>
      callPinnedOrBoundRuntimeActionOr(pin, "lane", "portRecoverOrphans", {}, () =>
        ipcRenderer.invoke(IPC.lanesPortRecoverOrphans),
      ),
    onPortEvent: (cb: (ev: PortAllocationEvent) => void, pin?: OpenProjectBinding | null) => {
      const removePinned = subscribePinnedFanoutEvents(pin, remoteLanePortEventFanout, cb, "lanes.onPortEvent");
      if (removePinned) return removePinned;
      const listener = (
        _event: Electron.IpcRendererEvent,
        payload: PortAllocationEvent,
      ) => cb(payload);
      ipcRenderer.on(IPC.lanesPortEvent, listener);
      const removeRemote = subscribeRemoteLanePortEvents(cb);
      return () => {
        removeRemote();
        ipcRenderer.removeListener(IPC.lanesPortEvent, listener);
      };
    },
    proxyGetStatus: async (pin?: OpenProjectBinding | null): Promise<ProxyStatus> =>
      callPinnedOrBoundRuntimeActionOr(pin, "lane", "proxyGetStatus", {}, () =>
        ipcRenderer.invoke(IPC.lanesProxyGetStatus),
      ),
    proxyStart: async (args?: StartProxyArgs, pin?: OpenProjectBinding | null): Promise<ProxyStatus> =>
      callPinnedOrBoundRuntimeActionOr(pin, "lane", "proxyStart", { args }, () =>
        ipcRenderer.invoke(IPC.lanesProxyStart, args),
      ),
    proxyStop: async (pin?: OpenProjectBinding | null): Promise<void> => {
      await callPinnedOrBoundRuntimeActionOr(pin, "lane", "proxyStop", {}, () =>
        ipcRenderer.invoke(IPC.lanesProxyStop),
      );
    },
    proxyAddRoute: async (args: AddProxyRouteArgs, pin?: OpenProjectBinding | null): Promise<ProxyRoute> =>
      callPinnedOrBoundRuntimeActionOr(pin, "lane", "proxyAddRoute", { args }, () =>
        ipcRenderer.invoke(IPC.lanesProxyAddRoute, args),
      ),
    proxyRemoveRoute: async (args: RemoveProxyRouteArgs, pin?: OpenProjectBinding | null): Promise<void> => {
      await callPinnedOrBoundRuntimeActionOr(pin,
        "lane",
        "proxyRemoveRoute",
        { args },
        () => ipcRenderer.invoke(IPC.lanesProxyRemoveRoute, args),
      );
    },
    proxyGetPreviewInfo: async (
      args: GetPreviewInfoArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<LanePreviewInfo | null> => {
      if (pin?.kind === "remote") {
        return localizeRemoteLanePreviewInfo(
          pin,
          await callPinnedRuntimeAction<LanePreviewInfo | null>(pin, "lane", "proxyGetPreviewInfo", { args }),
        );
      }
      if (pin) return ipcRenderer.invoke(IPC.lanesProxyGetPreviewInfo, withLocalPinRoot(args, pin));
      const binding = await getProjectRuntimeBinding();
      if (binding?.kind === "remote") {
        const runtime =
          await callProjectRuntimeActionIfBound<LanePreviewInfo | null>(
            "lane",
            "proxyGetPreviewInfo",
            { args },
          );
        if (runtime.handled) {
          const activeBinding = await getProjectRuntimeBinding();
          if (activeBinding?.kind !== "remote") {
            return ipcRenderer.invoke(IPC.lanesProxyGetPreviewInfo, args);
          }
          return localizeRemoteLanePreviewInfo(activeBinding, runtime.result);
        }
      }
      return ipcRenderer.invoke(IPC.lanesProxyGetPreviewInfo, args);
    },
    proxyOpenPreview: async (args: OpenPreviewArgs, pin?: OpenProjectBinding | null): Promise<void> => {
      if (pin?.kind === "remote") {
        const info = await localizeRemoteLanePreviewInfo(
          pin,
          await callPinnedRuntimeAction<LanePreviewInfo | null>(pin, "lane", "proxyGetPreviewInfo", { args }),
        );
        if (!info) throw new Error(`No preview route for lane: ${args.laneId}`);
        await ipcRenderer.invoke(IPC.appOpenExternal, { url: info.previewUrl });
        return;
      }
      if (pin) {
        await ipcRenderer.invoke(IPC.lanesProxyOpenPreview, withLocalPinRoot(args, pin));
        return;
      }
      const binding = await getProjectRuntimeBinding();
      if (binding?.kind === "remote") {
        const runtime =
          await callProjectRuntimeActionIfBound<LanePreviewInfo | null>(
            "lane",
            "proxyGetPreviewInfo",
            { args },
          );
        if (!runtime.handled) {
          await ipcRenderer.invoke(IPC.lanesProxyOpenPreview, args);
          return;
        }
        const activeBinding = await getProjectRuntimeBinding();
        if (activeBinding?.kind !== "remote") {
          await ipcRenderer.invoke(IPC.lanesProxyOpenPreview, args);
          return;
        }
        const info = await localizeRemoteLanePreviewInfo(activeBinding, runtime.result);
        if (!info) throw new Error(`No preview route for lane: ${args.laneId}`);
        await ipcRenderer.invoke(IPC.appOpenExternal, { url: info.previewUrl });
        return;
      }
      await ipcRenderer.invoke(IPC.lanesProxyOpenPreview, args);
    },
    onProxyEvent: (cb: (ev: LaneProxyEvent) => void, pin?: OpenProjectBinding | null) => {
      const removePinned = subscribePinnedFanoutEvents(pin, remoteLaneProxyEventFanout, cb, "lanes.onProxyEvent");
      if (removePinned) return removePinned;
      const listener = (
        _event: Electron.IpcRendererEvent,
        payload: LaneProxyEvent,
      ) => cb(payload);
      ipcRenderer.on(IPC.lanesProxyEvent, listener);
      const removeRemote = subscribeRemoteLaneProxyEvents(cb);
      return () => {
        removeRemote();
        ipcRenderer.removeListener(IPC.lanesProxyEvent, listener);
      };
    },
    oauthGetStatus: async (pin?: OpenProjectBinding | null): Promise<OAuthRedirectStatus> =>
      callPinnedOrBoundRuntimeActionOr(pin, "lane", "oauthGetStatus", {}, () =>
        ipcRenderer.invoke(IPC.lanesOAuthGetStatus),
      ),
    oauthUpdateConfig: async (
      args: UpdateOAuthRedirectConfigArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<void> => {
      await callPinnedOrBoundRuntimeActionOr(pin,
        "lane",
        "oauthUpdateConfig",
        { args },
        () => ipcRenderer.invoke(IPC.lanesOAuthUpdateConfig, args),
      );
    },
    oauthGenerateRedirectUris: async (
      args: GenerateRedirectUrisArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<RedirectUriInfo[]> =>
      callPinnedOrBoundRuntimeActionOr(pin,
        "lane",
        "oauthGenerateRedirectUris",
        { args },
        () => ipcRenderer.invoke(IPC.lanesOAuthGenerateRedirectUris, args),
      ),
    oauthEncodeState: async (args: EncodeOAuthStateArgs, pin?: OpenProjectBinding | null): Promise<string> =>
      callPinnedOrBoundRuntimeActionOr(pin, "lane", "oauthEncodeState", { args }, () =>
        ipcRenderer.invoke(IPC.lanesOAuthEncodeState, args),
      ),
    oauthDecodeState: async (
      args: DecodeOAuthStateArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<DecodeOAuthStateResult> =>
      callPinnedOrBoundRuntimeActionOr(pin, "lane", "oauthDecodeState", { args }, () =>
        ipcRenderer.invoke(IPC.lanesOAuthDecodeState, args),
      ),
    oauthListSessions: async (pin?: OpenProjectBinding | null): Promise<OAuthSession[]> =>
      callPinnedOrBoundRuntimeActionOr(pin, "lane", "oauthListSessions", {}, () =>
        ipcRenderer.invoke(IPC.lanesOAuthListSessions),
      ),
    onOAuthEvent: (cb: (ev: OAuthRedirectEvent) => void, pin?: OpenProjectBinding | null) => {
      const removePinned = subscribePinnedFanoutEvents(pin, remoteLaneOAuthEventFanout, cb, "lanes.onOAuthEvent");
      if (removePinned) return removePinned;
      const listener = (
        _event: Electron.IpcRendererEvent,
        payload: OAuthRedirectEvent,
      ) => cb(payload);
      ipcRenderer.on(IPC.lanesOAuthEvent, listener);
      const removeRemote = subscribeRemoteLaneOAuthEvents(cb);
      return () => {
        removeRemote();
        ipcRenderer.removeListener(IPC.lanesOAuthEvent, listener);
      };
    },
    diagnosticsGetStatus: async (pin?: OpenProjectBinding | null): Promise<RuntimeDiagnosticsStatus> =>
      callPinnedOrBoundRuntimeActionOr(pin, "lane", "diagnosticsGetStatus", {}, () =>
        ipcRenderer.invoke(IPC.lanesDiagnosticsGetStatus),
      ),
    diagnosticsGetLaneHealth: async (
      args: GetLaneHealthArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<LaneHealthCheck | null> =>
      callPinnedOrBoundRuntimeActionOr(pin,
        "lane",
        "diagnosticsGetLaneHealth",
        { args },
        () => ipcRenderer.invoke(IPC.lanesDiagnosticsGetLaneHealth, args),
      ),
    diagnosticsRunHealthCheck: async (
      args: RunHealthCheckArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<LaneHealthCheck> =>
      callPinnedOrBoundRuntimeActionOr(pin,
        "lane",
        "diagnosticsRunHealthCheck",
        { args },
        () => ipcRenderer.invoke(IPC.lanesDiagnosticsRunHealthCheck, args),
      ),
    diagnosticsRunFullCheck: async (pin?: OpenProjectBinding | null): Promise<LaneHealthCheck[]> =>
      callPinnedOrBoundRuntimeActionOr(pin, "lane", "diagnosticsRunFullCheck", {}, () =>
        ipcRenderer.invoke(IPC.lanesDiagnosticsRunFullCheck),
      ),
    diagnosticsActivateFallback: async (
      args: ActivateFallbackArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<void> => {
      await callPinnedOrBoundRuntimeActionOr(pin,
        "lane",
        "diagnosticsActivateFallback",
        { args },
        () => ipcRenderer.invoke(IPC.lanesDiagnosticsActivateFallback, args),
      );
    },
    diagnosticsDeactivateFallback: async (
      args: DeactivateFallbackArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<void> => {
      await callPinnedOrBoundRuntimeActionOr(pin,
        "lane",
        "diagnosticsDeactivateFallback",
        { args },
        () => ipcRenderer.invoke(IPC.lanesDiagnosticsDeactivateFallback, args),
      );
    },
    onDiagnosticsEvent: (cb: (ev: RuntimeDiagnosticsEvent) => void, pin?: OpenProjectBinding | null) => {
      const removePinned = subscribePinnedFanoutEvents(pin, remoteLaneDiagnosticsEventFanout, cb, "lanes.onDiagnosticsEvent");
      if (removePinned) return removePinned;
      const listener = (
        _event: Electron.IpcRendererEvent,
        payload: RuntimeDiagnosticsEvent,
      ) => cb(payload);
      ipcRenderer.on(IPC.lanesDiagnosticsEvent, listener);
      const removeRemote = subscribeRemoteLaneDiagnosticsEvents(cb);
      return () => {
        removeRemote();
        ipcRenderer.removeListener(IPC.lanesDiagnosticsEvent, listener);
      };
    },
  },
  sessions: {
    list: async (
      args: ListSessionsArgs = {},
      pin?: OpenProjectBinding | null,
    ): Promise<TerminalSessionSummary[]> => {
      if (pin) {
        return callPinnedRuntimeAction<TerminalSessionSummary[]>(pin, "session", "list", { args });
      }
      const runtime = await callProjectRuntimeActionIfBound<
        TerminalSessionSummary[]
      >("session", "list", { args });
      return runtime.handled
        ? runtime.result
        : ipcRenderer.invoke(IPC.sessionsList, args);
    },
    get: async (
      sessionId: string,
      pin?: OpenProjectBinding | null,
    ): Promise<TerminalSessionDetail | null> => {
      if (pin) {
        return callPinnedRuntimeAction<TerminalSessionDetail | null>(pin, "session", "get", {
          arg: sessionId,
        });
      }
      const runtime =
        await callProjectRuntimeActionIfBound<TerminalSessionDetail | null>(
          "session",
          "get",
          { arg: sessionId },
        );
      return runtime.handled
        ? runtime.result
        : ipcRenderer.invoke(IPC.sessionsGet, { sessionId });
    },
    delete: async (
      args: DeleteSessionArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<void> => {
      sessionDeltaCache.clear();
      await callPinnedOrBoundRuntimeActionOr<unknown>(
        pin,
        "session",
        "deleteSession",
        {
          arg: args.sessionId,
        },
        () => ipcRenderer.invoke(IPC.sessionsDelete, args),
      );
      sessionDeltaCache.clear();
    },
    updateMeta: async (
      args: UpdateSessionMetaArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<TerminalSessionSummary | null> => {
      sessionDeltaCache.clear();
      const updated = await callPinnedOrBoundRuntimeActionOr<TerminalSessionSummary | null>(
        pin,
        "session",
        "updateMeta",
        { args },
        () => ipcRenderer.invoke(IPC.sessionsUpdateMeta, args),
      );
      sessionDeltaCache.clear();
      return updated;
    },
    settle: async (
      sessionId: string,
      opts?: { outcome?: string; dismissPendingInput?: boolean },
      pin?: OpenProjectBinding | null,
    ): Promise<void> => {
      const args = {
        sessionId,
        ...(opts?.outcome ? { outcome: opts.outcome } : {}),
        ...(opts?.dismissPendingInput ? { dismissPendingInput: true } : {}),
      };
      await callPinnedOrBoundRuntimeActionOr<unknown>(
        pin,
        "session",
        "settleSession",
        { args },
        () => ipcRenderer.invoke(IPC.sessionsSettle, { sessionId, opts }),
      );
    },
    unsettle: async (
      sessionId: string,
      pin?: OpenProjectBinding | null,
    ): Promise<void> => {
      await callPinnedOrBoundRuntimeActionOr<unknown>(
        pin,
        "session",
        "unsettleSession",
        { args: { sessionId } },
        () => ipcRenderer.invoke(IPC.sessionsUnsettle, { sessionId }),
      );
    },
    // `pin` sends the batch to the machine its rows live on, like the
    // single-row `settle`; every id in one call must belong to that machine.
    settleMany: async (
      sessionIds: string[],
      pin?: OpenProjectBinding | null,
    ): Promise<string[]> => {
      const settled = await callPinnedOrBoundRuntimeActionOr<string[] | null | undefined>(
        pin,
        "session",
        "settleSessions",
        { args: { sessionIds } },
        () => ipcRenderer.invoke(IPC.sessionsSettleMany, { sessionIds }),
      );
      return settled ?? [];
    },
    unsettleMany: async (
      sessionIds: string[],
      pin?: OpenProjectBinding | null,
    ): Promise<void> => {
      await callPinnedOrBoundRuntimeActionOr<unknown>(
        pin,
        "session",
        "unsettleSessions",
        { args: { sessionIds } },
        () => ipcRenderer.invoke(IPC.sessionsUnsettleMany, { sessionIds }),
      );
    },
    snoozeSession: async (
      sessionId: string,
      untilIso: string,
      pin?: OpenProjectBinding | null,
    ): Promise<boolean> => {
      const result = await callPinnedOrBoundRuntimeActionOr<unknown>(
        pin,
        "session",
        "snoozeSession",
        { args: { sessionId, untilIso } },
        () => ipcRenderer.invoke(IPC.sessionsSnooze, { sessionId, untilIso }),
      );
      return sessionLifecycleApplied(result);
    },
    wakeSession: async (
      sessionId: string,
      reason?: SessionWakeReason,
      pin?: OpenProjectBinding | null,
    ): Promise<boolean> => {
      const args = { sessionId, ...(reason ? { reason } : {}) };
      const result = await callPinnedOrBoundRuntimeActionOr<unknown>(
        pin,
        "session",
        "wakeSession",
        { args },
        () => ipcRenderer.invoke(IPC.sessionsWake, args),
      );
      return sessionLifecycleApplied(result);
    },
    snoozeSessions: async (
      sessionIds: string[],
      untilIso: string,
      pin?: OpenProjectBinding | null,
    ): Promise<string[]> => {
      const runtime = await callPinnedOrBoundRuntimeActionIfBound<string[]>(pin,
        "session",
        "snoozeSessions",
        { args: { sessionIds, untilIso } },
      );
      return runtime.handled
        ? runtime.result ?? []
        : ipcRenderer.invoke(IPC.sessionsSnoozeMany, { sessionIds, untilIso });
    },
    wakeSessions: async (
      sessionIds: string[],
      reason?: SessionWakeReason,
      pin?: OpenProjectBinding | null,
    ): Promise<string[]> => {
      const runtime = await callPinnedOrBoundRuntimeActionIfBound<string[]>(pin,
        "session",
        "wakeSessions",
        { args: { sessionIds, ...(reason ? { reason } : {}) } },
      );
      return runtime.handled
        ? runtime.result ?? []
        : ipcRenderer.invoke(IPC.sessionsWakeMany, { sessionIds, ...(reason ? { reason } : {}) });
    },
    setSettleOverride: async (
      sessionId: string,
      override: SessionSettleOverride | null,
      pin?: OpenProjectBinding | null,
    ): Promise<boolean> => {
      const args = { sessionId, override };
      const result = await callPinnedOrBoundRuntimeActionOr<unknown>(
        pin,
        "session",
        "setSettleOverride",
        { args },
        () => ipcRenderer.invoke(IPC.sessionsSetSettleOverride, args),
      );
      return sessionLifecycleApplied(result);
    },
    /**
     * Move a chat between Work-board columns. Resolves with the move id and the
     * instant the undo window closes, or `changed: false` when the card was
     * already in that column.
     */
    moveOnBoard: async (
      sessionId: string,
      to: WorkBoardMoveTarget,
      pin?: OpenProjectBinding | null,
    ): Promise<SessionBoardMoveResult> => {
      const args = { sessionId, to };
      const result = await callPinnedOrBoundRuntimeActionOr<SessionBoardMoveResult>(
        pin,
        "session",
        "moveOnBoard",
        { args },
        () => ipcRenderer.invoke(IPC.sessionsMoveOnBoard, args),
      );
      return result;
    },
    undoBoardMove: async (
      sessionId: string,
      moveId: string,
      pin?: OpenProjectBinding | null,
    ): Promise<SessionBoardMoveUndoResult> => {
      const args = { sessionId, moveId };
      const result = await callPinnedOrBoundRuntimeActionOr<SessionBoardMoveUndoResult>(
        pin,
        "session",
        "undoBoardMove",
        { args },
        () => ipcRenderer.invoke(IPC.sessionsUndoBoardMove, args),
      );
      return result;
    },
    clearWokeMarker: async (
      sessionId: string,
      pin?: OpenProjectBinding | null,
    ): Promise<boolean> => {
      const args = { sessionId };
      const result = await callPinnedOrBoundRuntimeActionOr<unknown>(
        pin,
        "session",
        "clearWokeMarker",
        { args },
        () => ipcRenderer.invoke(IPC.sessionsClearWokeMarker, args),
      );
      return sessionLifecycleApplied(result);
    },
    getLifecycleSettings: async (pin?: OpenProjectBinding | null): Promise<SessionLifecycleSettings> => {
      if (pin) {
        return callPinnedRuntimeAction<SessionLifecycleSettings>(pin, "session", "getLifecycleSettings");
      }
      const runtime = await callProjectRuntimeActionIfBound<SessionLifecycleSettings>(
        "session",
        "getLifecycleSettings",
      );
      return runtime.handled
        ? runtime.result!
        : ipcRenderer.invoke(IPC.sessionsLifecycleSettingsGet);
    },
    updateLifecycleSettings: async (
      settings: SessionLifecycleSettings,
      pin?: OpenProjectBinding | null,
    ): Promise<SessionLifecycleSettings> => {
      if (pin) {
        return callPinnedRuntimeAction<SessionLifecycleSettings>(pin, "session", "updateLifecycleSettings", {
          args: settings,
        });
      }
      const runtime = await callProjectRuntimeActionIfBound<SessionLifecycleSettings>(
        "session",
        "updateLifecycleSettings",
        { args: settings },
      );
      return runtime.handled
        ? runtime.result!
        : ipcRenderer.invoke(IPC.sessionsLifecycleSettingsUpdate, settings);
    },
    readTranscriptTail: async (
      args: ReadTranscriptTailArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<string> => {
      if (pin) {
        return callPinnedRuntimeAction<string>(pin, "session", "readTranscriptTail", { args });
      }
      const runtime = await callProjectRuntimeActionIfBound<string>(
        "session",
        "readTranscriptTail",
        { args },
      );
      return runtime.handled
        ? runtime.result
        : ipcRenderer.invoke(IPC.sessionsReadTranscriptTail, args);
    },
    getDelta: async (
      sessionId: string,
      pin?: OpenProjectBinding | null,
    ): Promise<SessionDeltaSummary | null> =>
      pin && !isBoundCopyPin(pin)
        ? callPinnedRuntimeAction<SessionDeltaSummary | null>(
            pin,
            "session",
            "getDelta",
            { args: { sessionId } },
          )
        : sessionDeltaCache.get(sessionId, boundCopyCacheLoad(pin, "session", "getDelta", { args: { sessionId } })),
    onChanged: (cb: (ev: TerminalSessionChangedEvent) => void, pin?: OpenProjectBinding | null) => {
      // A pinned terminal drawer holds sessions on another machine; only that
      // machine's feed says when one of them is deleted.
      const removePinned = subscribePinnedProjectRuntimeEvents(
        pin,
        toTerminalSessionChangedEvent,
        cb,
        "session",
        () => sessionDeltaCache.clear(),
      );
      if (removePinned) return removePinned;
      const removeLocal = subscribeLocalSessionChangedEvents(cb);
      const removeRemote = subscribeRemoteSessionChangedEvents(cb);
      return () => {
        removeRemote();
        removeLocal();
      };
    },
  },
  /**
   * New-lane chat launches owned by the brain (see shared/types/chatLaunch.ts).
   * Always runtime-backed: there is no in-process Electron implementation.
   */
  chatLaunch: {
    /**
     * A start with `cloud` makes a new ADE Cloud computer for the lane: this
     * app owns it until the computer's brain takes over. The pin (or the tab's
     * project) only names the repository to clone there.
     */
    start: async (args: ChatLaunchArgs, pin?: OpenProjectBinding | null): Promise<ChatLaunchSnapshot> => {
      const withPreset = args.chat ? { ...args, chat: { ...args.chat, create: await withPresetSnapshot(args.chat.create) } } : args;
      if (args.cloud) {
        const started = await callCloudLaneLaunch("start", withPreset, cloudLaneLaunchSource(pin));
        noteCloudSourceIdentity(pin, started);
        const snapshot = started.result as ChatLaunchSnapshot;
        rememberCloudLaunch(snapshot);
        return snapshot;
      }
      const snapshot = await callChatLaunchAction<ChatLaunchSnapshot>(pin, "startLaunch", { args: withPreset });
      // Not a cloud start: later calls by its id go straight to the runtime.
      if (snapshot?.launchId && !snapshot.cloud) rememberRuntimeLaunch(snapshot.launchId);
      return snapshot;
    },
    get: (args: ChatLaunchIdArgs, pin?: OpenProjectBinding | null): Promise<ChatLaunchSnapshot | null> =>
      callChatLaunchById<ChatLaunchSnapshot | null>("get", "getLaunch", args, pin),
    /** The runtime's launches and this project's ADE Cloud launches, one row per launch id. */
    list: async (pin?: OpenProjectBinding | null): Promise<ChatLaunchSnapshot[]> => {
      const [runtime, cloud] = await Promise.all([
        callChatLaunchAction<ChatLaunchSnapshot[]>(pin, "listLaunches", { args: {} }),
        callCloudLaneLaunch("list", {}, cloudLaneLaunchSource(pin))
          .then((answer) => {
            noteCloudSourceIdentity(pin, answer);
            const project = cloudLaunchProjectFor(pin);
            const snapshots = Array.isArray(answer.result) ? answer.result as ChatLaunchSnapshot[] : [];
            return project ? snapshots.filter((snapshot) => snapshot.cloud?.projectOrigin === project) : [];
          })
          .catch((error: unknown) => {
            // The runtime's launches still show; this app's cloud ones come back with the next read.
            console.warn("ADE Cloud lane launches could not be read", error);
            return [] as ChatLaunchSnapshot[];
          }),
      ]);
      for (const snapshot of cloud) rememberCloudLaunch(snapshot);
      const cloudIds = new Set(cloud.map((snapshot) => snapshot.launchId));
      return [...runtime.filter((snapshot) => !cloudIds.has(snapshot.launchId)), ...cloud];
    },
    cancel: (args: ChatLaunchCancelArgs, pin?: OpenProjectBinding | null): Promise<ChatLaunchSnapshot | null> =>
      callChatLaunchById<ChatLaunchSnapshot | null>("cancel", "cancelLaunch", args, pin),
    retry: (args: ChatLaunchIdArgs, pin?: OpenProjectBinding | null): Promise<ChatLaunchSnapshot | null> =>
      callChatLaunchById<ChatLaunchSnapshot | null>("retry", "retryLaunch", args, pin),
    startNow: (args: ChatLaunchIdArgs, pin?: OpenProjectBinding | null): Promise<ChatLaunchSnapshot | null> =>
      callChatLaunchById<ChatLaunchSnapshot | null>("startNow", "startLaunchNow", args, pin),
    queueMessage: (args: ChatLaunchQueueMessageArgs, pin?: OpenProjectBinding | null): Promise<ChatLaunchSnapshot> =>
      callChatLaunchById<ChatLaunchSnapshot>("queueMessage", "queueLaunchMessage", args, pin),
    completeClient: (args: ChatLaunchCompleteClientArgs, pin?: OpenProjectBinding | null): Promise<ChatLaunchSnapshot | null> =>
      callChatLaunchById<ChatLaunchSnapshot | null>("completeClient", "completeLaunchClient", args, pin),
    /**
     * `onResync` fires when the event stream may have dropped launch events
     * (a buffer gap, a runtime restart, recovery after failed polls), so the
     * caller can re-read `list` instead of trusting a stale snapshot.
     */
    onEvent: (
      cb: (event: ChatLaunchEvent) => void,
      pin?: OpenProjectBinding | null,
      onResync?: () => void,
    ): (() => void) => {
      // ADE Cloud launches come from main, with their `cloud` block. The
      // computer's brain sends the same launch without it when the pin is that
      // computer, so its raw copy is dropped here.
      const cloudListener = (_event: Electron.IpcRendererEvent, launchEvent: ChatLaunchEvent) => {
        if (launchEvent.type === "launch-updated") {
          rememberCloudLaunch(launchEvent.launch);
          // Read per event: the tab's project can change under an unpinned subscription.
          const project = cloudLaunchProjectFor(pin);
          if (project && launchEvent.launch.cloud?.projectOrigin === project) cb(launchEvent);
          return;
        }
        // A removal names no project; one for a launch this view never held is ignored there.
        cb(launchEvent);
        cloudOwnedLaunchIds.delete(launchEvent.launchId);
      };
      ipcRenderer.on(IPC.cloudLaneLaunchEvent, cloudListener);
      const removeCloud = () => ipcRenderer.removeListener(IPC.cloudLaneLaunchEvent, cloudListener);
      const runtimeCb = (launchEvent: ChatLaunchEvent) => {
        const launchId = launchEvent.type === "launch-updated" ? launchEvent.launch.launchId : launchEvent.launchId;
        if (cloudOwnedLaunchIds.has(launchId)) return;
        cb(launchEvent);
      };
      const removePinned = subscribePinnedProjectRuntimeEvents(
        pin,
        (payload) => toWrappedEvent<ChatLaunchEvent>(payload, "chat_launch_event"),
        runtimeCb,
        "chat launch",
        undefined,
        onResync,
      );
      if (removePinned) {
        return () => {
          removeCloud();
          removePinned();
        };
      }
      const removeEvents = remoteChatLaunchEventFanout.subscribe(runtimeCb);
      const removeResync = onResync ? subscribeActiveRuntimeEventResync(onResync) : () => {};
      return () => {
        removeCloud();
        removeResync();
        removeEvents();
      };
    },
  },
  agentChat: {
    list: async (
      args: AgentChatListArgs = {},
      pin?: OpenProjectBinding | null,
    ): Promise<AgentChatSessionSummary[]> => {
      const listRequest = {
        argsList: [
          args.laneId,
          {
            includeAutomation: args.includeAutomation === true,
            includeIdentity: args.includeIdentity === true,
            ...(Array.isArray(args.sessionIds) ? { sessionIds: args.sessionIds } : {}),
          },
        ],
      };
      // A lane's chats live on the lane's machine; a pin reads them there.
      if (pin) {
        return callPinnedRuntimeAction<AgentChatSessionSummary[]>(pin, "chat", "listSessions", listRequest);
      }
      const runtime = await callProjectRuntimeActionIfBound<
        AgentChatSessionSummary[]
      >("chat", "listSessions", listRequest);
      return runtime.handled
        ? runtime.result
        : ipcRenderer.invoke(IPC.agentChatList, args);
    },
    getSummary: async (
      args: AgentChatGetSummaryArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<AgentChatSessionSummary | null> => {
      const sessionId =
        typeof args?.sessionId === "string" ? args.sessionId.trim() : "";
      if (!sessionId) return ipcRenderer.invoke(IPC.agentChatGetSummary, args);
      if (pin) {
        return callPinnedRuntimeAction<AgentChatSessionSummary | null>(
          pin,
          "chat",
          "getSessionSummary",
          { arg: sessionId },
        );
      }
      const runtime =
        await callProjectRuntimeActionIfBound<AgentChatSessionSummary | null>(
          "chat",
          "getSessionSummary",
          { arg: sessionId },
        );
      return runtime.handled
        ? runtime.result
        : agentChatSummaryCache.get(sessionId);
    },
    create: async (rawArgs: AgentChatCreateArgs, pin?: OpenProjectBinding | null): Promise<AgentChatSession> => {
      agentChatSummaryCache.clear();
      const args = await withPresetSnapshot(rawArgs);
      const session = pin
        ? await callPinnedRuntimeAction<AgentChatSession>(pin, "chat", "createSession", { args })
        : await (async () => {
            const runtime = await callProjectRuntimeActionIfBound<AgentChatSession>(
              "chat",
              "createSession",
              { args },
            );
            return runtime.handled
              ? runtime.result
              : await ipcRenderer.invoke(IPC.agentChatCreate, args);
          })();
      agentChatSummaryCache.clear();
      return session as AgentChatSession;
    },
    // The Work prompt box's new chat: the create and the first send in one
    // call to the chat's machine, with the same stamps as `create` and `send`.
    // Null, with nothing sent, when that brain predates the call.
    createAndSend: async (
      rawArgs: AgentChatCreateAndSendArgs,
      pin: OpenProjectBinding,
    ): Promise<AgentChatSession | null> => {
      const supported = (await ipcRenderer.invoke(IPC.agentChatCreateAndSendSupported, {
        targetId: pin.kind === "remote" ? pin.targetId : null,
      })) === true;
      if (!supported) return null;
      agentChatSummaryCache.clear();
      const [create, inputOrigin] = await Promise.all([
        withPresetSnapshot(rawArgs.create),
        sessionInputOriginFor(pin),
      ]);
      const message = { ...rawArgs.message, clientSendId: rawArgs.message.clientSendId ?? randomClientId() };
      const session = await callPinnedRuntimeAction<AgentChatSession>(pin, "chat", "createSessionAndSend", {
        args: { create, message, inputOrigin },
      });
      agentChatSummaryCache.clear();
      return session;
    },
    launch: async (
      rawArgs: AgentChatLaunchArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<AgentChatSession> => {
      agentChatSummaryCache.clear();
      const args = await withPresetSnapshot(rawArgs);
      // The lane's machine runs the launch; a pin addresses it directly.
      if (pin) {
        const pinned = await callPinnedRuntimeAction<AgentChatSession>(pin, "chat", "launchHeadless", { args });
        agentChatSummaryCache.clear();
        return pinned;
      }
      const runtime = await callProjectRuntimeActionIfBound<AgentChatSession>(
        "chat",
        "launchHeadless",
        { args },
      );
      const session = runtime.handled
        ? runtime.result
        : await ipcRenderer.invoke(IPC.agentChatLaunch, args);
      agentChatSummaryCache.clear();
      return session as AgentChatSession;
    },
    launchCli: async (
      args: AgentChatLaunchCliArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<AgentChatLaunchCliResult> => {
      agentChatSummaryCache.clear();
      if (pin) {
        const pinned = await callPinnedRuntimeAction<AgentChatLaunchCliResult>(pin, "chat", "launchCli", { args });
        agentChatSummaryCache.clear();
        return pinned;
      }
      const runtime =
        await callProjectRuntimeActionIfBound<AgentChatLaunchCliResult>(
          "chat",
          "launchCli",
          { args },
        );
      const result = runtime.handled
        ? runtime.result
        : await ipcRenderer.invoke(IPC.agentChatLaunchCli, args);
      agentChatSummaryCache.clear();
      return result as AgentChatLaunchCliResult;
    },
    suggestLaneName: async (
      args: AgentChatSuggestLaneNameArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<string> =>
      pin
        ? callPinnedRuntimeAction<string>(pin, "chat", "suggestLaneNameFromPrompt", { args })
        : callProjectRuntimeActionOr(
            "chat",
            "suggestLaneNameFromPrompt",
            { args },
            () => ipcRenderer.invoke(IPC.agentChatSuggestLaneName, args),
          ),
    generateAutoLaneIdentity: async (
      args: AgentChatSuggestLaneNameArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<AutoLaneIdentitySuggestion> =>
      pin
        ? callPinnedRuntimeAction<AutoLaneIdentitySuggestion>(pin, "chat", "generateAutoLaneIdentity", { args })
        : callProjectRuntimeActionOr(
            "chat",
            "generateAutoLaneIdentity",
            { args },
            () => ipcRenderer.invoke(IPC.agentChatGenerateAutoLaneIdentity, args),
          ),
    /**
     * Fill the branch pattern's custom variables (`{version}`) with AI on the
     * lane's machine: "Auto-fill" in the New lane dialog. Never throws for
     * a missing model; the result's `error` says so.
     */
    resolveBranchVars: async (
      args: ResolveLaneBranchVarsArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<ResolveLaneBranchVarsResult> =>
      callPinnedOrBoundRuntimeActionOr<ResolveLaneBranchVarsResult>(pin, "chat", "resolveBranchVars", { args }, () =>
        ipcRenderer.invoke(IPC.agentChatResolveBranchVars, args),
      ),
    parallelLaunchState: {
      get: async (
        args: AgentChatParallelLaunchStateArgs,
        pin?: OpenProjectBinding | null,
      ): Promise<AgentChatParallelLaunchState | null> =>
        callPinnedOrBoundRuntimeActionOr(
          pin,
          "chat",
          "getParallelLaunchState",
          { args },
          () => ipcRenderer.invoke(IPC.agentChatParallelLaunchStateGet, args),
        ),
      set: async (
        args: AgentChatSetParallelLaunchStateArgs,
        pin?: OpenProjectBinding | null,
      ): Promise<void> =>
        callPinnedOrBoundRuntimeActionOr(
          pin,
          "chat",
          "setParallelLaunchState",
          { args },
          () => ipcRenderer.invoke(IPC.agentChatParallelLaunchStateSet, args),
        ),
    },
    handoff: async (
      args: AgentChatHandoffArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<AgentChatHandoffResult> =>
      callPinnedOrBoundRuntimeActionOr(pin, "chat", "handoffSession", { args }, () =>
        ipcRenderer.invoke(IPC.agentChatHandoff, args),
      ),
    // Full access as root is the chat's machine's setting: both calls take its pin.
    getRootFullAccess: async (pin?: OpenProjectBinding | null): Promise<AgentChatRootFullAccessState> =>
      callPinnedOrBoundRuntimeActionOr(pin, "chat", "getRootFullAccess", {}, () =>
        ipcRenderer.invoke(IPC.agentChatGetRootFullAccess),
      ),
    setRootFullAccess: async (
      args: AgentChatSetRootFullAccessArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<AgentChatRootFullAccessState> =>
      callPinnedOrBoundRuntimeActionOr(pin, "chat", "setRootFullAccess", { args }, () =>
        ipcRenderer.invoke(IPC.agentChatSetRootFullAccess, args),
      ),
    // Side chats run on the main chat's machine: every call takes that chat's pin.
    startSideChat: async (
      args: AgentChatStartSideChatArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<AgentChatStartSideChatResult> =>
      callPinnedOrBoundRuntimeActionOr(pin, "chat", "startSideChat", { args }, () =>
        ipcRenderer.invoke(IPC.agentChatStartSideChat, args),
      ),
    endSideChat: async (
      args: AgentChatEndSideChatArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<AgentChatEndSideChatResult> =>
      callPinnedOrBoundRuntimeActionOr(pin, "chat", "endSideChat", { args }, () =>
        ipcRenderer.invoke(IPC.agentChatEndSideChat, args),
      ),
    // The chat's device choice per kind (`ade devices use`), kept by the
    // chat's own brain: every call takes that chat's pin. Runtime-only: a
    // window with no runtime has no chat that keeps one.
    getDeviceSources: async (
      args: { sessionId: string },
      pin?: OpenProjectBinding | null,
    ): Promise<ChatDeviceSourcesResult> => {
      const answer = await callPinnedOrBoundRuntimeActionIfBound<ChatDeviceSourcesResult>(pin, "chat", "getDeviceSources", { args });
      if (!answer.handled) throw new Error(`This window has no ${BRAND.NAME} brain that keeps this chat's device choice.`);
      return answer.result;
    },
    setDeviceSource: async (
      args: ChatSetDeviceSourceArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<ChatDeviceSourcesResult> => {
      const answer = await callPinnedOrBoundRuntimeActionIfBound<ChatDeviceSourcesResult>(pin, "chat", "setDeviceSource", { args });
      if (!answer.handled) throw new Error(`This window has no ${BRAND.NAME} brain that keeps this chat's device choice.`);
      return answer.result;
    },
    prepareCrossMachineHandoff: async (
      args: AgentChatPrepareCrossMachineHandoffArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<AgentChatPrepareCrossMachineHandoffResult> =>
      callPinnedOrBoundRuntimeActionOr(pin, "chat", "prepareCrossMachineHandoff", { args }, () =>
        ipcRenderer.invoke(IPC.agentChatPrepareCrossMachineHandoff, args),
      ),
    validateCrossMachineSource: async (
      args: AgentChatValidateCrossMachineSourceArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<void> =>
      callPinnedOrBoundRuntimeActionOr(pin, "chat", "validateCrossMachineSource", { args }, () =>
        ipcRenderer.invoke(IPC.agentChatValidateCrossMachineSource, args),
      ),
    markCrossMachineHandoff: async (
      args: AgentChatMarkCrossMachineHandoffArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<void> =>
      callPinnedOrBoundRuntimeActionOr(pin, "chat", "markCrossMachineHandoff", { args }, () =>
        ipcRenderer.invoke(IPC.agentChatMarkCrossMachineHandoff, args),
      ),
    // Brain-owned move: a chat pinned to another machine reaches that brain.
    getCrossMachineHandoffOptions: async (
      args: AgentChatCrossMachineHandoffSessionArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<AgentChatCrossMachineHandoffOptionsResult> =>
      callPinnedOrBoundRuntimeActionOr(pin, "chat", "getCrossMachineHandoffOptions", { args }, () =>
        ipcRenderer.invoke(IPC.agentChatGetCrossMachineHandoffOptions, args),
      ),
    // Brain-owned move: a chat pinned to another machine reaches that brain.
    previewCrossMachineHandoff: async (
      args: AgentChatPreviewCrossMachineHandoffArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<AgentChatPreviewCrossMachineHandoffResult> =>
      callPinnedOrBoundRuntimeActionOr(pin, "chat", "previewCrossMachineHandoff", { args }, () =>
        ipcRenderer.invoke(IPC.agentChatPreviewCrossMachineHandoff, args),
      ),
    // Brain-owned move: a chat pinned to another machine reaches that brain.
    startCrossMachineHandoff: async (
      args: AgentChatStartCrossMachineHandoffArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<AgentChatCrossMachineHandoffRecord> =>
      callPinnedOrBoundRuntimeActionOr(pin, "chat", "startCrossMachineHandoff", { args }, () =>
        ipcRenderer.invoke(IPC.agentChatStartCrossMachineHandoff, args),
      ),
    // Brain-owned move: a chat pinned to another machine reaches that brain.
    cancelCrossMachineHandoff: async (
      args: AgentChatCrossMachineHandoffSessionArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<AgentChatCrossMachineHandoffRecord | null> =>
      callPinnedOrBoundRuntimeActionOr(pin, "chat", "cancelCrossMachineHandoff", { args }, () =>
        ipcRenderer.invoke(IPC.agentChatCancelCrossMachineHandoff, args),
      ),
    // Brain-owned move: a chat pinned to another machine reaches that brain.
    retryCrossMachineHandoff: async (
      args: AgentChatRetryCrossMachineHandoffArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<AgentChatCrossMachineHandoffRecord> =>
      callPinnedOrBoundRuntimeActionOr(pin, "chat", "retryCrossMachineHandoff", { args }, () =>
        ipcRenderer.invoke(IPC.agentChatRetryCrossMachineHandoff, args),
      ),
    // A batch move is owned by the source brain, including when this window's
    // project tab is bound to a different machine.
    startCrossMachineBatchMove: async (
      args: AgentChatCrossMachineBatchMoveArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<AgentChatCrossMachineBatchMoveRecord> =>
      callPinnedOrBoundRuntimeActionOr(pin, "chat", "startCrossMachineBatchMove", { args }, () =>
        ipcRenderer.invoke(IPC.agentChatStartCrossMachineBatchMove, args),
      ),
    getCrossMachineBatchMove: async (
      args: AgentChatGetCrossMachineBatchMoveArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<AgentChatCrossMachineBatchMoveRecord | null> =>
      callPinnedOrBoundRuntimeActionOr(pin, "chat", "getCrossMachineBatchMove", { args }, () =>
        ipcRenderer.invoke(IPC.agentChatGetCrossMachineBatchMove, args),
      ),
    retryCrossMachineBatchMove: async (
      args: AgentChatRetryCrossMachineBatchMoveArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<AgentChatCrossMachineBatchMoveRecord> =>
      callPinnedOrBoundRuntimeActionOr(pin, "chat", "retryCrossMachineBatchMove", { args }, () =>
        ipcRenderer.invoke(IPC.agentChatRetryCrossMachineBatchMove, args),
      ),
    // Read-only, on the batch's source brain: did its lanes change after the move carried them.
    crossMachineBatchSourceChanged: async (
      args: AgentChatCrossMachineBatchSourceChangedArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<AgentChatCrossMachineBatchSourceChangedResult> =>
      callPinnedOrBoundRuntimeActionOr(pin, "chat", "crossMachineBatchSourceChanged", { args }, () =>
        ipcRenderer.invoke(IPC.agentChatCrossMachineBatchSourceChanged, args),
      ),
    resolveCrossMachineBatchMoveApproval: async (
      args: AgentChatResolveCrossMachineBatchMoveApprovalArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<AgentChatCrossMachineBatchMoveRecord> =>
      callPinnedOrBoundRuntimeActionOr(pin, "chat", "resolveCrossMachineBatchMoveApproval", { args }, () =>
        ipcRenderer.invoke(IPC.agentChatResolveCrossMachineBatchMoveApproval, args),
      ),
    // Brain-owned move: a chat pinned to another machine reaches that brain.
    resolveCrossMachineHandoffApproval: async (
      args: AgentChatResolveCrossMachineHandoffApprovalArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<AgentChatCrossMachineHandoffRecord | null> =>
      callPinnedOrBoundRuntimeActionOr(pin, "chat", "resolveCrossMachineHandoffApproval", { args }, () =>
        ipcRenderer.invoke(IPC.agentChatResolveCrossMachineHandoffApproval, args),
      ),
    // Brain-owned move: a chat pinned to another machine reaches that brain.
    acknowledgeCrossMachineHandoff: async (
      args: AgentChatAcknowledgeCrossMachineHandoffArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<AgentChatCrossMachineHandoffRecord | null> =>
      callPinnedOrBoundRuntimeActionOr(pin, "chat", "acknowledgeCrossMachineHandoff", { args }, () =>
        ipcRenderer.invoke(IPC.agentChatAcknowledgeCrossMachineHandoff, args),
      ),
    send: async (args: AgentChatSendArgs, pin?: OpenProjectBinding | null): Promise<void> => {
      agentChatSummaryCache.clear();
      // `clientSendId`: a send retried after the machine slept mid-call is recognized there, not run twice.
      const stamped = { ...args, inputOrigin: await sessionInputOriginFor(pin), clientSendId: args.clientSendId ?? randomClientId() };
      if (pin) {
        await callPinnedRuntimeAction<void>(pin, "chat", "sendMessage", { args: stamped });
      } else {
        const runtime = await callProjectRuntimeActionIfBound<void>(
          "chat",
          "sendMessage",
          { args: stamped },
        );
        if (!runtime.handled) await ipcRenderer.invoke(IPC.agentChatSend, args);
      }
      agentChatSummaryCache.clear();
    },
    // Text for a running agent CLI from the Work input box, on the CLI's own
    // machine: typed only at a free prompt; `deferred` means nothing was typed.
    typeIntoCli: async (
      args: AgentCliTypeArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<AgentCliTypeResult> => {
      const stamped = { ...args, inputOrigin: await sessionInputOriginFor(pin) };
      return callPinnedOrBoundRuntimeActionOr<AgentCliTypeResult>(pin, "chat", "typeIntoCli", { args: stamped }, () =>
        ipcRenderer.invoke(IPC.agentChatTypeIntoCli, args),
      );
    },
    steer: async (
      args: AgentChatSteerArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<AgentChatSteerResult> => {
      agentChatSummaryCache.clear();
      const stamped = { ...args, inputOrigin: await sessionInputOriginFor(pin) };
      const result = await callPinnedOrBoundRuntimeActionOr<AgentChatSteerResult>(pin, "chat", "steer", { args: stamped }, () =>
        ipcRenderer.invoke(IPC.agentChatSteer, args),
      );
      agentChatSummaryCache.clear();
      return result;
    },
    cancelSteer: async (
      args: AgentChatCancelSteerArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<void> => {
      agentChatSummaryCache.clear();
      await callPinnedOrBoundRuntimeActionOr(pin, "chat", "cancelSteer", { args }, () =>
        ipcRenderer.invoke(IPC.agentChatCancelSteer, args),
      );
      agentChatSummaryCache.clear();
    },
    editSteer: async (args: AgentChatEditSteerArgs, pin?: OpenProjectBinding | null): Promise<void> => {
      agentChatSummaryCache.clear();
      await callPinnedOrBoundRuntimeActionOr(pin, "chat", "editSteer", { args }, () =>
        ipcRenderer.invoke(IPC.agentChatEditSteer, args),
      );
      agentChatSummaryCache.clear();
    },
    moveSteer: async (
      args: AgentChatMoveSteerArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<void> => {
      await callPinnedOrBoundRuntimeActionOr(pin, "chat", "moveSteer", { args }, () =>
        ipcRenderer.invoke(IPC.agentChatMoveSteer, args),
      );
    },
    dispatchSteer: async (
      args: AgentChatDispatchSteerArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<AgentChatDispatchSteerResult> => {
      agentChatSummaryCache.clear();
      const result = await callPinnedOrBoundRuntimeActionOr<AgentChatDispatchSteerResult>(
        pin,
        "chat",
        "dispatchSteer",
        { args },
        () => ipcRenderer.invoke(IPC.agentChatDispatchSteer, args),
      );
      agentChatSummaryCache.clear();
      return result;
    },
    cancelDispatchedSteer: async (
      args: AgentChatCancelDispatchedSteerArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<AgentChatCancelDispatchedSteerResult> => {
      agentChatSummaryCache.clear();
      const result = await callPinnedOrBoundRuntimeActionOr(
        pin,
        "chat",
        "cancelDispatchedSteer",
        { args },
        () => ipcRenderer.invoke(IPC.agentChatCancelDispatchedSteer, args),
      );
      agentChatSummaryCache.clear();
      return result;
    },
    interrupt: async (
      args: AgentChatInterruptArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<AgentChatInterruptResult> => {
      agentChatSummaryCache.clear();
      const result = await callPinnedOrBoundRuntimeActionOr<AgentChatInterruptResult>(
        pin,
        "chat",
        "interrupt",
        { args },
        () => ipcRenderer.invoke(IPC.agentChatInterrupt, args),
      );
      agentChatSummaryCache.clear();
      return result;
    },
    restartSession: async (
      args: AgentChatRestartSessionArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<AgentChatRestartSessionResult> => {
      agentChatSummaryCache.clear();
      const result = await callPinnedOrBoundRuntimeActionOr<AgentChatRestartSessionResult>(
        pin,
        "chat",
        "restartSession",
        { args },
        () => ipcRenderer.invoke(IPC.agentChatRestartSession, args),
      );
      agentChatSummaryCache.clear();
      return result;
    },
    messageSubagent: async (
      args: AgentChatMessageSubagentArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<AgentChatMessageSubagentResult> =>
      callPinnedOrBoundRuntimeActionOr<AgentChatMessageSubagentResult>(
        pin,
        "chat",
        "messageSubagent",
        { args },
        () => ipcRenderer.invoke(IPC.agentChatMessageSubagent, args),
      ),
    controlSubagent: async (
      args: AgentChatControlSubagentArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<AgentChatControlSubagentResult> =>
      callPinnedOrBoundRuntimeActionOr<AgentChatControlSubagentResult>(
        pin,
        "chat",
        "controlSubagent",
        { args },
        () => ipcRenderer.invoke(IPC.agentChatControlSubagent, args),
      ),
    stopTask: async (
      args: AgentChatStopTaskArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<AgentChatStopTaskResult> => {
      agentChatSummaryCache.clear();
      const result = await callPinnedOrBoundRuntimeActionOr<AgentChatStopTaskResult>(
        pin,
        "chat",
        "stopTask",
        { args },
        () => ipcRenderer.invoke(IPC.agentChatStopTask, args),
      );
      agentChatSummaryCache.clear();
      return result;
    },
    restoreCancelledQueue: async (
      args: AgentChatRestoreCancelledQueueArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<AgentChatRestoreCancelledQueueResult> => {
      agentChatSummaryCache.clear();
      const result = await callPinnedOrBoundRuntimeActionOr<AgentChatRestoreCancelledQueueResult>(
        pin,
        "chat",
        "restoreCancelledQueue",
        { args },
        () => ipcRenderer.invoke(IPC.agentChatRestoreCancelledQueue, args),
      );
      agentChatSummaryCache.clear();
      return result;
    },
    recoverTurn: async (
      args: AgentChatRecoverTurnArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<AgentChatRecoverTurnResult> => {
      agentChatSummaryCache.clear();
      const result = await callPinnedOrBoundRuntimeActionOr<AgentChatRecoverTurnResult>(
        pin,
        "chat",
        "recoverTurn",
        { args },
        () => ipcRenderer.invoke(IPC.agentChatRecoverTurn, args),
      );
      agentChatSummaryCache.clear();
      return result;
    },
    recoverCodexTurn: async (
      args: AgentChatRecoverCodexTurnArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<AgentChatRecoverCodexTurnResult> => {
      agentChatSummaryCache.clear();
      const result = await callPinnedOrBoundRuntimeActionOr<AgentChatRecoverCodexTurnResult>(
        pin,
        "chat",
        "recoverCodexTurn",
        { args },
        () => ipcRenderer.invoke(IPC.agentChatRecoverCodexTurn, args),
      );
      agentChatSummaryCache.clear();
      return result;
    },
    resolveUnprocessedMessage: async (
      args: AgentChatResolveUnprocessedMessageArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<AgentChatResolveUnprocessedMessageResult> => {
      agentChatSummaryCache.clear();
      const result = await callPinnedOrBoundRuntimeActionOr<AgentChatResolveUnprocessedMessageResult>(
        pin,
        "chat",
        "resolveUnprocessedMessage",
        { args },
        () => ipcRenderer.invoke(IPC.agentChatResolveUnprocessedMessage, args),
      );
      agentChatSummaryCache.clear();
      return result;
    },
    reactToMessage: async (
      args: AgentChatReactToMessageArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<AgentChatReactToMessageResult> =>
      callPinnedOrBoundRuntimeActionOr<AgentChatReactToMessageResult>(
        pin,
        "chat",
        "reactToMessage",
        { args },
        () => ipcRenderer.invoke(IPC.agentChatReactToMessage, args),
      ),
    recoverContinuity: async (
      args: AgentChatRecoverContinuityArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<AgentChatContinuityRecoveryResult> => {
      agentChatSummaryCache.clear();
      const result = await callPinnedOrBoundRuntimeActionOr<AgentChatContinuityRecoveryResult>(
        pin,
        "chat",
        "recoverContinuity",
        { args },
        () => ipcRenderer.invoke(IPC.agentChatRecoverContinuity, args),
      );
      agentChatSummaryCache.clear();
      return result;
    },
    approve: async (
      args: AgentChatApproveArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<void> => {
      agentChatSummaryCache.clear();
      if (pin) {
        await callPinnedRuntimeAction<void>(pin, "chat", "approveToolUse", { args });
        agentChatSummaryCache.clear();
        return;
      }
      const runtime = await callProjectRuntimeActionIfBound<void>(
        "chat",
        "approveToolUse",
        { args },
      );
      if (!runtime.handled)
        await ipcRenderer.invoke(IPC.agentChatApprove, args);
      agentChatSummaryCache.clear();
    },
    respondToInput: async (
      args: AgentChatRespondToInputArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<AgentChatRespondToInputResult | void> => {
      agentChatSummaryCache.clear();
      const result = await callPinnedOrBoundRuntimeActionOr<AgentChatRespondToInputResult | void>(
        pin, "chat", "respondToInput", { args },
        () => ipcRenderer.invoke(IPC.agentChatRespondToInput, args),
      );
      agentChatSummaryCache.clear();
      return result;
    },
    dismissPendingInput: async (
      args: AgentChatDismissPendingInputArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<void> => {
      agentChatSummaryCache.clear();
      if (pin) {
        await callPinnedRuntimeAction<void>(pin, "chat", "dismissPendingInput", { args });
        agentChatSummaryCache.clear();
        return;
      }
      const runtime = await callProjectRuntimeActionIfBound<void>(
        "chat",
        "dismissPendingInput",
        { args },
      );
      if (!runtime.handled)
        await ipcRenderer.invoke(IPC.agentChatDismissPendingInput, args);
      agentChatSummaryCache.clear();
    },
    // The machine's last-used chat model and settings. Pinned like `models`:
    // it is a fact about the machine that will run the chat.
    launchDefaults: async (pin?: OpenProjectBinding | null): Promise<AgentChatLaunchDefaults | null> => {
      if (pin) {
        return callPinnedRuntimeAction<AgentChatLaunchDefaults | null>(pin, "chat", "getLaunchDefaults", {});
      }
      const runtime = await callProjectRuntimeActionIfBound<AgentChatLaunchDefaults | null>("chat", "getLaunchDefaults", {});
      return runtime.handled ? runtime.result : ipcRenderer.invoke(IPC.agentChatLaunchDefaults);
    },
    models: async (
      args: AgentChatModelsArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<AgentChatModelInfo[]> => {
      if (pin) {
        return callPinnedRuntimeAction<AgentChatModelInfo[]>(
          pin,
          "chat",
          "getAvailableModels",
          { args },
        );
      }
      const runtime = await callProjectRuntimeActionIfBound<
        AgentChatModelInfo[]
      >("chat", "getAvailableModels", { args });
      return runtime.handled
        ? runtime.result
        : ipcRenderer.invoke(IPC.agentChatModels, args);
    },
    // Pinned exactly like `models`: the catalog enumerates ollama/LM Studio
    // endpoints, the installed cursor-agent and the opencode inventory, all of
    // which are facts about the machine that serves the action. A composer
    // targeting another machine must read THAT machine's catalog rather than
    // the one this window's project tab happens to be bound to.
    modelCatalog: async (
      args?: AgentChatModelCatalogArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<AgentChatModelCatalog> => {
      if (pin) {
        return callPinnedRuntimeAction<AgentChatModelCatalog>(
          pin,
          "chat",
          "modelCatalog",
          { args: args ?? {} },
        );
      }
      const runtime = await callProjectRuntimeActionIfBound<
        AgentChatModelCatalog
      >("chat", "modelCatalog", { args: args ?? {} });
      return runtime.handled
        ? runtime.result
        : ipcRenderer.invoke(IPC.agentChatModelCatalog, args ?? {});
    },
    archive: async (
      args: AgentChatArchiveArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<void> => {
      agentChatSummaryCache.clear();
      if (pin) {
        await callPinnedRuntimeAction<void>(pin, "chat", "archiveSession", { args });
        agentChatSummaryCache.clear();
        return;
      }
      const runtime = await callProjectRuntimeActionIfBound<void>(
        "chat",
        "archiveSession",
        { args },
      );
      if (!runtime.handled)
        await ipcRenderer.invoke(IPC.agentChatArchive, args);
      agentChatSummaryCache.clear();
    },
    unarchive: async (
      args: AgentChatArchiveArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<void> => {
      agentChatSummaryCache.clear();
      if (pin) {
        await callPinnedRuntimeAction<void>(pin, "chat", "unarchiveSession", { args });
        agentChatSummaryCache.clear();
        return;
      }
      const runtime = await callProjectRuntimeActionIfBound<void>(
        "chat",
        "unarchiveSession",
        { args },
      );
      if (!runtime.handled)
        await ipcRenderer.invoke(IPC.agentChatUnarchive, args);
      agentChatSummaryCache.clear();
    },
    // An older machine answers nothing; the caller reads that as recoverable.
    delete: async (args: AgentChatDeleteArgs, pin?: OpenProjectBinding | null): Promise<AgentChatDeleteResult | null> => {
      agentChatSummaryCache.clear();
      const result = await callPinnedOrBoundRuntimeActionOr<AgentChatDeleteResult | null | undefined>(
        pin,
        "chat",
        "deleteSession",
        { args },
        () => ipcRenderer.invoke(IPC.agentChatDelete, args),
      );
      agentChatSummaryCache.clear();
      return result ?? null;
    },
    // Settings › Recently deleted. Every call goes to the machine that holds
    // the chat's conversation: the list, its preview, reopen and remove.
    listDeleted: async (args: DeletedChatListArgs = {}, pin?: OpenProjectBinding | null): Promise<DeletedChatListResult> =>
      callPinnedOrBoundRuntimeActionOr<DeletedChatListResult>(pin, "chat", "listDeletedChats", { args }, () =>
        ipcRenderer.invoke(IPC.agentChatListDeleted, args)),
    getDeletedDetail: async (args: DeletedChatDetailArgs, pin?: OpenProjectBinding | null): Promise<ExternalSessionDetail> =>
      callPinnedOrBoundRuntimeActionOr<ExternalSessionDetail>(pin, "chat", "getDeletedChatDetail", { args }, () =>
        ipcRenderer.invoke(IPC.agentChatGetDeletedDetail, args)),
    reopenDeleted: async (args: DeletedChatReopenArgs, pin?: OpenProjectBinding | null): Promise<DeletedChatReopenResult> => {
      const result = await callPinnedOrBoundRuntimeActionOr<DeletedChatReopenResult>(pin, "chat", "reopenDeletedChat", { args }, () =>
        ipcRenderer.invoke(IPC.agentChatReopenDeleted, args));
      agentChatSummaryCache.clear();
      return result;
    },
    removeDeleted: async (args: DeletedChatRemoveArgs, pin?: OpenProjectBinding | null): Promise<DeletedChatRemoveResult> =>
      callPinnedOrBoundRuntimeActionOr<DeletedChatRemoveResult>(pin, "chat", "removeDeletedChats", { args }, () =>
        ipcRenderer.invoke(IPC.agentChatRemoveDeleted, args)),
    updateSession: async (
      args: AgentChatUpdateSessionArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<AgentChatSession> => {
      agentChatSummaryCache.clear();
      const session = await callPinnedOrBoundRuntimeActionOr<AgentChatSession>(
        pin,
        "chat",
        "updateSession",
        { args },
        () => ipcRenderer.invoke(IPC.agentChatUpdateSession, args),
      );
      agentChatSummaryCache.clear();
      return session;
    },
    regenerateSessionMetadata: async (
      args: AgentChatRegenerateSessionMetadataArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<AgentChatRegenerateSessionMetadataResult> => {
      return clearAround(
        () => {
          clearGitReadCaches();
          agentChatSummaryCache.clear();
        },
        () =>
          callPinnedOrBoundRuntimeActionOr<AgentChatRegenerateSessionMetadataResult>(
            pin,
            "chat",
            "regenerateSessionMetadata",
            { args },
            () => ipcRenderer.invoke(IPC.agentChatRegenerateSessionMetadata, args),
          ),
      );
    },
    createScheduledWork: async (
      args: AgentChatCreateScheduledWorkArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<AgentChatCreateScheduledWorkResult> => {
      agentChatSummaryCache.clear();
      const result = await callPinnedOrBoundRuntimeActionOr(
        pin,
        "chat",
        "createScheduledWork",
        { args },
        () => ipcRenderer.invoke(IPC.agentChatCreateScheduledWork, args),
      );
      agentChatSummaryCache.clear();
      return result;
    },
    listScheduledWork: async (
      args: AgentChatListScheduledWorkArgs = {},
      pin?: OpenProjectBinding | null,
    ): Promise<AgentChatScheduledWorkItem[]> =>
      callPinnedOrBoundRuntimeActionOr(
        pin,
        "chat",
        "listScheduledWork",
        { args },
        () => ipcRenderer.invoke(IPC.agentChatListScheduledWork, args),
      ),
    cancelScheduledWork: async (
      args: AgentChatCancelScheduledWorkArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<AgentChatCancelScheduledWorkResult> => {
      agentChatSummaryCache.clear();
      const result = await callPinnedOrBoundRuntimeActionOr(
        pin,
        "chat",
        "cancelScheduledWork",
        { args },
        () => ipcRenderer.invoke(IPC.agentChatCancelScheduledWork, args),
      );
      agentChatSummaryCache.clear();
      return result;
    },
    resumeUsageLimitNow: async (
      args: AgentChatResumeUsageLimitNowArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<AgentChatResumeUsageLimitNowResult> => {
      agentChatSummaryCache.clear();
      const result = await callPinnedOrBoundRuntimeActionOr(
        pin,
        "chat",
        "resumeUsageLimitNow",
        { args },
        () => ipcRenderer.invoke(IPC.agentChatResumeUsageLimitNow, args),
      );
      agentChatSummaryCache.clear();
      return result;
    },
    continueUsageLimitOnAlternate: async (
      args: AgentChatContinueUsageLimitOnAlternateArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<AgentChatContinueUsageLimitOnAlternateResult> => {
      agentChatSummaryCache.clear();
      const result = await callPinnedOrBoundRuntimeActionOr(
        pin,
        "chat",
        "continueUsageLimitOnAlternate",
        { args },
        () => ipcRenderer.invoke(IPC.agentChatContinueUsageLimitOnAlternate, args),
      );
      agentChatSummaryCache.clear();
      return result;
    },
    switchAccount: async (
      args: AgentChatSwitchAccountArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<AgentChatSwitchAccountResult> => {
      agentChatSummaryCache.clear();
      const result = await callPinnedOrBoundRuntimeActionOr(
        pin,
        "chat",
        "switchAccount",
        { args },
        () => ipcRenderer.invoke(IPC.agentChatSwitchAccount, args),
      );
      agentChatSummaryCache.clear();
      return result;
    },
    getFallbackChain: async (
      args: AgentChatGetFallbackChainArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<AgentChatFallbackChainView> =>
      await callPinnedOrBoundRuntimeActionOr(
        pin,
        "chat",
        "getFallbackChain",
        { args },
        () => ipcRenderer.invoke(IPC.agentChatGetFallbackChain, args),
      ),
    setFallbackChain: async (
      args: AgentChatSetFallbackChainArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<AgentChatFallbackChainView> => {
      agentChatSummaryCache.clear();
      const result = await callPinnedOrBoundRuntimeActionOr(
        pin,
        "chat",
        "setFallbackChain",
        { args },
        () => ipcRenderer.invoke(IPC.agentChatSetFallbackChain, args),
      );
      agentChatSummaryCache.clear();
      return result;
    },
    setScheduledWorkPaused: async (
      args: AgentChatSetScheduledWorkPausedArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<AgentChatSetScheduledWorkPausedResult> => {
      agentChatSummaryCache.clear();
      const result = await callPinnedOrBoundRuntimeActionOr(
        pin,
        "chat",
        "setScheduledWorkPaused",
        { args },
        () => ipcRenderer.invoke(IPC.agentChatSetScheduledWorkPaused, args),
      );
      agentChatSummaryCache.clear();
      return result;
    },
    setScheduledWorkItemPaused: async (
      args: AgentChatSetScheduledWorkItemPausedArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<AgentChatSetScheduledWorkItemPausedResult> => {
      agentChatSummaryCache.clear();
      const result = await callPinnedOrBoundRuntimeActionOr(
        pin,
        "chat",
        "setScheduledWorkItemPaused",
        { args },
        () => ipcRenderer.invoke(IPC.agentChatSetScheduledWorkItemPaused, args),
      );
      agentChatSummaryCache.clear();
      return result;
    },
    runScheduledWorkNow: async (
      args: AgentChatRunScheduledWorkNowArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<AgentChatRunScheduledWorkNowResult> => {
      agentChatSummaryCache.clear();
      const result = await callPinnedOrBoundRuntimeActionOr(
        pin,
        "chat",
        "runScheduledWorkNow",
        { args },
        () => ipcRenderer.invoke(IPC.agentChatRunScheduledWorkNow, args),
      );
      agentChatSummaryCache.clear();
      return result;
    },
    warmupModel: async (
      args: {
        sessionId: string;
        modelId: string;
        /** Load the provider's SDK only; start no process (typing in an open chat). */
        sdkOnly?: boolean;
      },
      pin?: OpenProjectBinding | null,
    ): Promise<void> =>
      callPinnedOrBoundRuntimeActionOr(pin, "chat", "warmupModel", { args }, () =>
        ipcRenderer.invoke(IPC.agentChatWarmupModel, args),
      ),
    // A draft's first keystroke: warm its provider on the machine that owns
    // the draft's lane (the pin), so the first send finds it started.
    prewarmDraft: async (
      args: AgentChatPrewarmDraftArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<AgentChatPrewarmDraftResult> =>
      callPinnedOrBoundRuntimeActionOr(pin, "chat", "prewarmDraft", { args }, () =>
        ipcRenderer.invoke(IPC.agentChatPrewarmDraft, args),
      ),
    onEvent: subscribeAgentChatEvents,
    slashCommands: async (
      args: AgentChatSlashCommandsArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<AgentChatSlashCommand[]> => {
      if (pin) {
        const pinned = await callPinnedRuntimeAction<AgentChatSlashCommand[]>(
          pin,
          "chat",
          "getSlashCommands",
          { args },
        );
        return Array.isArray(pinned) ? pinned : [];
      }
      const runtime = await callProjectRuntimeActionIfBound<
        AgentChatSlashCommand[]
      >("chat", "getSlashCommands", { args });
      if (runtime.handled) {
        return Array.isArray(runtime.result) ? runtime.result : [];
      }
      return ipcRenderer.invoke(IPC.agentChatSlashCommands, args);
    },
    listClaudePlugins: async (
      args: AgentChatClaudePluginsArgs = {},
      pin?: OpenProjectBinding | null,
    ): Promise<AgentChatClaudePlugin[]> =>
      callPinnedOrBoundRuntimeActionOr(pin, "chat", "listClaudePlugins", { args }, () =>
        ipcRenderer.invoke(IPC.agentChatListClaudePlugins, args),
      ),
    listCodexPlugins: async (
      args: AgentChatCodexPluginsArgs = {},
      pin?: OpenProjectBinding | null,
    ): Promise<AgentChatCodexPlugin[]> =>
      callPinnedOrBoundRuntimeActionOr(pin, "chat", "listCodexPlugins", { args }, () =>
        ipcRenderer.invoke(IPC.agentChatListCodexPlugins, args),
      ),
    /** Codex's loaded hooks (`hooks/list`), read-only, from a live Codex chat on the pin's machine. */
    listCodexHooks: async (
      args: AgentChatCodexPluginsArgs = {},
      pin?: OpenProjectBinding | null,
    ): Promise<AgentChatCodexHook[]> =>
      callPinnedOrBoundRuntimeActionOr(pin, "chat", "listCodexHooks", { args }, () =>
        ipcRenderer.invoke(IPC.agentChatListCodexHooks, args),
      ),
    reloadClaudePlugins: async (
      args: AgentChatReloadClaudePluginsArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<AgentChatReloadClaudePluginsResult> =>
      callPinnedOrBoundRuntimeActionOr(pin, "chat", "reloadClaudePlugins", { args }, () =>
        ipcRenderer.invoke(IPC.agentChatReloadClaudePlugins, args),
      ),
    listClaudeOutputStyles: async (
      args: AgentChatClaudeOutputStylesArgs = {},
      pin?: OpenProjectBinding | null,
    ): Promise<AgentChatClaudeOutputStyle[]> =>
      callPinnedOrBoundRuntimeActionOr(pin, "chat", "listClaudeOutputStyles", { args }, () =>
        ipcRenderer.invoke(IPC.agentChatListClaudeOutputStyles, args),
      ),
    setClaudeOutputStyle: async (
      args: AgentChatSetClaudeOutputStyleArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<AgentChatSession> => {
      agentChatSummaryCache.clear();
      const session = await callPinnedOrBoundRuntimeActionOr(pin, "chat", "setClaudeOutputStyle", { args }, () =>
        ipcRenderer.invoke(IPC.agentChatSetClaudeOutputStyle, args),
      );
      agentChatSummaryCache.clear();
      return session as AgentChatSession;
    },
    listClaudeSessions: async (
      args: AgentChatClaudeSessionListArgs = {},
      pin?: OpenProjectBinding | null,
    ): Promise<AgentChatClaudeSessionInfo[]> =>
      callPinnedOrBoundRuntimeActionOr(pin, "chat", "listClaudeSessions", { args }, () =>
        ipcRenderer.invoke(IPC.agentChatListClaudeSessions, args),
      ),
    getClaudeSessionInfo: async (
      args: AgentChatClaudeSessionInfoArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<AgentChatClaudeSessionInfo | null> =>
      callPinnedOrBoundRuntimeActionOr(pin, "chat", "getClaudeSessionInfo", { args }, () =>
        ipcRenderer.invoke(IPC.agentChatGetClaudeSessionInfo, args),
      ),
    getClaudeSessionMessages: async (
      args: AgentChatClaudeSessionMessagesArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<AgentChatClaudeSessionMessage[]> =>
      callPinnedOrBoundRuntimeActionOr(pin, "chat", "getClaudeSessionMessages", { args }, () =>
        ipcRenderer.invoke(IPC.agentChatGetClaudeSessionMessages, args),
      ),
    getMainTranscript: async (
      args: AgentChatMainTranscriptArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<AgentChatSubagentTranscriptMessage[] | null> =>
      callPinnedOrBoundRuntimeActionOr(pin, "chat", "getMainTranscript", { args }, () =>
        ipcRenderer.invoke(IPC.agentChatGetMainTranscript, args),
      ),
    getSubagentTranscript: async (
      args: AgentChatSubagentTranscriptArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<AgentChatSubagentTranscriptMessage[] | null> =>
      callPinnedOrBoundRuntimeActionOr(pin, "chat", "getSubagentTranscript", { args }, () =>
        ipcRenderer.invoke(IPC.agentChatGetSubagentTranscript, args),
      ),
    getContextUsage: async (
      args: AgentChatContextUsageArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<AgentChatContextUsage | null> =>
      callPinnedOrBoundRuntimeActionOr(pin, "chat", "getContextUsage", { args }, () =>
        ipcRenderer.invoke(IPC.agentChatGetContextUsage, args),
      ),
    getClaudeUsage: async (
      args: AgentChatClaudeUsageArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<ClaudeUsageReport> =>
      callPinnedOrBoundRuntimeActionOr(pin, "chat", "getClaudeUsage", { args }, () =>
        ipcRenderer.invoke(IPC.agentChatGetClaudeUsage, args),
      ),
    rewindFiles: async (
      args: AgentChatRewindFilesArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<AgentChatRewindFilesResult> =>
      callPinnedOrBoundRuntimeActionOr(pin, "chat", "rewindFiles", { args }, () =>
        ipcRenderer.invoke(IPC.agentChatRewindFiles, args),
      ),
    fileSearch: async (
      args: AgentChatFileSearchArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<AgentChatFileSearchResult[]> =>
      callPinnedOrBoundRuntimeActionOr(pin, "chat", "fileSearch", { args }, () =>
        ipcRenderer.invoke(IPC.agentChatFileSearch, args),
      ),
    // Composer @-mention suggestions. Daemon-routed by design (same rule as
    // universal search): there is no in-process IPC fallback, so packaged and
    // remote-bound windows behave identically. An unbound runtime yields an
    // empty menu section rather than a hard error.
    listMentionSuggestions: async (
      args: ChatMentionSuggestArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<ChatMentionSuggestResult> =>
      callPinnedOrBoundRuntimeActionOr(
        pin,
        "chat",
        "listMentionSuggestions",
        { args },
        async () => ({ suggestions: [] }),
      ),
    drafts: {
      list: async (
        pin?: OpenProjectBinding | null,
      ): Promise<DraftEntry[]> =>
        callPinnedOrBoundRuntimeActionOr(
          pin,
          "chat",
          "listDrafts",
          {},
          () => ipcRenderer.invoke(IPC.agentChatDraftsList),
        ),
      create: async (
        args: DraftCreateArgs,
        pin?: OpenProjectBinding | null,
      ): Promise<DraftEntry> =>
        callPinnedOrBoundRuntimeActionOr(
          pin,
          "chat",
          "createDraft",
          { args },
          () => ipcRenderer.invoke(IPC.agentChatDraftsCreate, args),
        ),
      delete: async (
        args: DraftDeleteArgs,
        pin?: OpenProjectBinding | null,
      ): Promise<boolean> =>
        callPinnedOrBoundRuntimeActionOr(
          pin,
          "chat",
          "deleteDraft",
          { args },
          () => ipcRenderer.invoke(IPC.agentChatDraftsDelete, args),
        ),
      update: async (
        args: DraftUpdateArgs,
        pin?: OpenProjectBinding | null,
      ): Promise<DraftEntry | null> =>
        callPinnedOrBoundRuntimeActionOr(
          pin,
          "chat",
          "updateDraft",
          { args },
          () => ipcRenderer.invoke(IPC.agentChatDraftsUpdate, args),
        ),
      claim: async (
        args: DraftClaimArgs,
        pin?: OpenProjectBinding | null,
      ): Promise<DraftEntry | null> =>
        callPinnedOrBoundRuntimeActionOr(
          pin,
          "chat",
          "claimDraft",
          { args },
          () => ipcRenderer.invoke(IPC.agentChatDraftsClaim, args),
        ),
      sendNow: async (
        args: DraftDeleteArgs,
        pin?: OpenProjectBinding | null,
      ): Promise<{ ok: boolean; error?: string }> =>
        callPinnedOrBoundRuntimeActionOr(
          pin,
          "chat",
          "sendDraftNow",
          { args },
          () => ipcRenderer.invoke(IPC.agentChatDraftsSendNow, args),
        ),
    },
    claudePluginUi: {
      get: async (
        args: ClaudePluginUiGetArgs,
        pin?: OpenProjectBinding | null,
      ): Promise<ClaudePluginUiSnapshot> =>
        callPinnedOrBoundRuntimeActionOr(pin, "chat", "getClaudePluginUi", { args }, () =>
          ipcRenderer.invoke(IPC.agentChatClaudePluginUiGet, args),
        ),
      act: async (
        args: ClaudePluginUiActArgs,
        pin?: OpenProjectBinding | null,
      ): Promise<ClaudePluginUiActResult> =>
        callPinnedOrBoundRuntimeActionOr(pin, "chat", "actOnClaudePluginUi", { args }, () =>
          ipcRenderer.invoke(IPC.agentChatClaudePluginUiAct, args),
        ),
    },
    /** A Copilot chat's shell password prompts, read and answered on the chat's machine. */
    copilotShellAuth: {
      get: async (
        args: CopilotShellAuthGetArgs,
        pin?: OpenProjectBinding | null,
      ): Promise<CopilotShellAuthPrompt[]> =>
        callPinnedOrBoundRuntimeActionOr(pin, "chat", "getCopilotShellAuthPrompts", { args }, () =>
          ipcRenderer.invoke(IPC.agentChatCopilotShellAuthGet, args),
        ),
      answer: async (
        args: CopilotShellAuthAnswerArgs,
        pin?: OpenProjectBinding | null,
      ): Promise<CopilotShellAuthAnswerResult> =>
        callPinnedOrBoundRuntimeActionOr(pin, "chat", "answerCopilotShellAuthPrompt", { args }, () =>
          ipcRenderer.invoke(IPC.agentChatCopilotShellAuthAnswer, args),
        ),
    },
    threadComments: {
      list: async (
        args: ChatThreadCommentListArgs,
        pin?: OpenProjectBinding | null,
      ): Promise<ChatThreadComment[]> =>
        callPinnedOrBoundRuntimeActionOr(pin, "chat", "listThreadComments", { args }, () =>
          ipcRenderer.invoke(IPC.agentChatThreadCommentsList, args),
        ),
      create: async (
        args: ChatThreadCommentCreateArgs,
        pin?: OpenProjectBinding | null,
      ): Promise<ChatThreadComment> =>
        callPinnedOrBoundRuntimeActionOr(pin, "chat", "createThreadComment", { args }, () =>
          ipcRenderer.invoke(IPC.agentChatThreadCommentsCreate, args),
        ),
      update: async (
        args: ChatThreadCommentUpdateArgs,
        pin?: OpenProjectBinding | null,
      ): Promise<ChatThreadComment> =>
        callPinnedOrBoundRuntimeActionOr(pin, "chat", "updateThreadComment", { args }, () =>
          ipcRenderer.invoke(IPC.agentChatThreadCommentsUpdate, args),
        ),
      delete: async (
        args: ChatThreadCommentDeleteArgs,
        pin?: OpenProjectBinding | null,
      ): Promise<{ deleted: boolean }> =>
        callPinnedOrBoundRuntimeActionOr(pin, "chat", "deleteThreadComment", { args }, () =>
          ipcRenderer.invoke(IPC.agentChatThreadCommentsDelete, args),
        ),
    },
    getTurnFileDiff: async (
      args: AgentChatGetTurnFileDiffArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<AgentChatTurnFileDiff | null> =>
      callPinnedOrBoundRuntimeActionOr(pin, "chat", "getTurnFileDiff", { args }, () =>
        ipcRenderer.invoke(IPC.agentChatGetTurnFileDiff, args),
      ),
    listSubagents: async (
      args: AgentChatSubagentListArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<AgentChatSubagentSnapshot[]> =>
      callPinnedOrBoundRuntimeActionOr(pin, "chat", "listSubagents", { args }, () =>
        ipcRenderer.invoke(IPC.agentChatListSubagents, args),
      ),
    // The open cards of a chat or a tracked agent CLI (`cliCardInputs.ts`).
    listPendingInputs: async (
      args: { sessionId: string },
      pin?: OpenProjectBinding | null,
    ): Promise<{ requests: import("../shared/types").PendingInputRequest[] }> =>
      callPinnedOrBoundRuntimeActionOr(pin, "chat", "listPendingInputs", { args }, () =>
        ipcRenderer.invoke(IPC.agentChatListPendingInputs, args),
      ),
    killDroidWorker: async (
      args: AgentChatKillDroidWorkerArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<void> =>
      callPinnedOrBoundRuntimeActionOr(pin, "chat", "killDroidWorker", { args }, () =>
        ipcRenderer.invoke(IPC.agentChatKillDroidWorker, args),
      ),
    getSessionCapabilities: async (
      args: AgentChatSessionCapabilitiesArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<AgentChatSessionCapabilities> =>
      callPinnedOrBoundRuntimeActionOr(
        pin,
        "chat",
        "getSessionCapabilities",
        { args },
        () => ipcRenderer.invoke(IPC.agentChatGetSessionCapabilities, args),
      ),
    saveTempAttachment: async (
      args: {
        data: string;
        filename: string;
      },
      pin?: OpenProjectBinding | null,
    ): Promise<{ path: string }> => {
      const uploaded = await uploadAttachmentBytesToRemote(pin, args);
      if (uploaded) return uploaded;
      return await callPinnedOrBoundRuntimeActionOr(pin, "chat", "saveTempAttachment", { args }, () =>
        ipcRenderer.invoke(IPC.agentChatSaveTempAttachment, args),
      );
    },
    /**
     * How a staged attachment reaches the machine that owns this chat, and how
     * large it may be. The composer asks once per batch and routes on the
     * answer instead of hardcoding a cap, so the ceiling always matches the
     * path the bytes will actually take.
     */
    getAttachmentStagingMode: async (
      pin?: OpenProjectBinding | null,
    ): Promise<ChatAttachmentStagingMode> => {
      const binding = await resolveRemoteBindingForPin(pin);
      if (!binding) {
        // Same machine as the main process: the bytes never move, only the
        // path. `copy` is the one mode the main process cannot answer with,
        // because it is a property of the caller, not of the target — so it is
        // decided here and every other mode comes back ready to use.
        return { mode: "copy", maxBytes: MAX_CHAT_ATTACHMENT_BYTES };
      }
      return await readRemoteAttachmentStagingMode(binding.targetId);
    },
    /**
     * Stage a file that exists on this machine's disk without reading it into
     * the renderer. `copy` hands the path to the local brain, which copies it;
     * `upload` streams it to the paired host over HTTP. Callers reach this only
     * after `getAttachmentStagingMode` said so — `base64` has no path here and
     * keeps using `saveTempAttachment`.
     */
    stageFileAttachment: async (
      args: AgentChatCopyTempAttachmentArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<{ path: string }> => {
      const binding = await resolveRemoteBindingForPin(pin);
      if (binding) {
        return (await ipcRenderer.invoke(IPC.remoteRuntimeUploadChatAttachment, {
          id: binding.targetId,
          projectId: binding.projectId,
          sourcePath: args.sourcePath,
          filename: args.filename,
        })) as { path: string };
      }
      return await callPinnedOrBoundRuntimeActionOr(
        pin,
        "chat",
        "copyTempAttachment",
        { args },
        () => ipcRenderer.invoke(IPC.agentChatCopyTempAttachment, args),
      );
    },
    getImageDataUrl: async (
      path: string,
      pin?: OpenProjectBinding | null,
    ): Promise<{ dataUrl: string }> =>
      callPinnedOrBoundRuntimeActionOr(pin, "chat", "getImageDataUrl", { args: { path } }, () =>
        ipcRenderer.invoke(IPC.appGetImageDataUrl, { path }),
      ),
    resolveSmartLinkPreview: async (args: { url: string }, pin?: OpenProjectBinding | null): Promise<SmartLinkPreview | null> =>
      callPinnedOrBoundRuntimeActionOr(pin, "chat", "resolveSmartLinkPreview", { args }, async () =>
        deriveSmartLinkPreview(args.url),
      ),
    // No runtime bound: no image; the hover card shows the title alone.
    resolveSmartLinkImage: async (args: { url: string }, pin?: OpenProjectBinding | null): Promise<{ dataUrl: string | null }> =>
      callPinnedOrBoundRuntimeActionOr(pin, "chat", "resolveSmartLinkImage", { args }, async () => ({ dataUrl: null })),
    // MCP Apps. Both go to the machine that owns the chat: the page is filed
    // with the chat there, and a call can only reach the chat's live session.
    getMcpApp: async (
      args: McpAppGetArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<McpAppGetResult> =>
      callPinnedOrBoundRuntimeActionOr(pin, "chat", "getMcpApp", { args }, () =>
        ipcRenderer.invoke(IPC.agentChatGetMcpApp, args),
      ),
    mcpAppRequest: async (
      args: McpAppRequestArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<McpAppRequestResult> =>
      callPinnedOrBoundRuntimeActionOr(pin, "chat", "mcpAppRequest", { args }, () =>
        ipcRenderer.invoke(IPC.agentChatMcpAppRequest, args),
      ),
    listMcpAppGrants: async (
      args: McpAppGrantsArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<McpAppGrantsResult> =>
      callPinnedOrBoundRuntimeActionOr(pin, "chat", "listMcpAppGrants", { args }, () =>
        ipcRenderer.invoke(IPC.agentChatListMcpAppGrants, args),
      ),
    revokeMcpAppGrant: async (
      args: McpAppRevokeGrantArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<McpAppGrantsResult> =>
      callPinnedOrBoundRuntimeActionOr(pin, "chat", "revokeMcpAppGrant", { args }, () =>
        ipcRenderer.invoke(IPC.agentChatRevokeMcpAppGrant, args),
      ),
    // No runtime bound: no favicons, and every Sources row keeps its initial.
    resolveSourceFavicons: async (args: { domains: string[] }, pin?: OpenProjectBinding | null): Promise<{ icons: Record<string, string | null> }> =>
      callPinnedOrBoundRuntimeActionOr(pin, "chat", "resolveSourceFavicons", { args }, async () => ({ icons: {} })),
    getEventHistory: async (
      args: {
        sessionId: string;
        maxEvents?: number;
        maxBytes?: number;
        /** Resume from a held snapshot; see `AgentChatEventHistorySnapshot.tailEndOffset`. */
        afterOffset?: number;
        historyGeneration?: number;
      },
      pin?: OpenProjectBinding | null,
    ): Promise<AgentChatEventHistorySnapshot> => {
      const historyOptions = {
        ...(args.maxEvents != null ? { maxEvents: args.maxEvents } : {}),
        ...(args.maxBytes != null ? { maxBytes: args.maxBytes } : {}),
        ...(args.afterOffset != null && args.historyGeneration != null
          ? { afterOffset: args.afterOffset, historyGeneration: args.historyGeneration }
          : {}),
      };
      if (pin) {
        return callPinnedRuntimeAction<AgentChatEventHistorySnapshot>(pin, "chat", "getChatEventHistory", {
          args: { sessionId: args.sessionId, ...historyOptions },
        });
      }
      const runtime = await callProjectRuntimeActionIfBound<AgentChatEventHistorySnapshot>("chat", "getChatEventHistory", {
        args: { sessionId: args.sessionId, ...historyOptions },
      });
      if (runtime.handled) return runtime.result;
      // Read-only chat calls are intentionally left unhandled while a project
      // transition is in flight. For a REMOTE runtime we must not fall through
      // to the local main-process chat service: it has never heard of the
      // remote session id, so it answers `sessionFound: false` — a FALSE
      // "this session does not exist" that the renderer treats as
      // authoritative and uses to wipe the transcript and its cache. Report
      // "runtime temporarily unreachable" instead so the renderer keeps what
      // it has and re-queries once the switch settles. Local bindings keep the
      // IPC fallback below: there the local service IS the right answer.
      if (isRemoteProjectRuntimeContext()) {
        return {
          sessionId: args.sessionId,
          events: [],
          truncated: false,
          transcriptTruncated: false,
          windowTruncated: false,
          sessionFound: false,
          hasOlderHistory: false,
          unavailable: true,
        };
      }
      return ipcRenderer.invoke(IPC.agentChatGetEventHistory, args);
    },
    openBundle: async (
      args: import("../shared/types/chat").AgentChatOpenBundleArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<import("../shared/types/chat").AgentChatOpenBundleResult | null> =>
      callPinnedOrBoundRuntimeActionOr(pin, "chat", "openBundle", { args }, async () => null),
    getEventHistoryPage: async (
      args: AgentChatEventHistoryPageArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<AgentChatEventHistoryPage> => {
      const historyPageArgs = {
        sessionId: args.sessionId,
        beforeOffset: args.beforeOffset,
        ...(args.maxBytes != null ? { maxBytes: args.maxBytes } : {}),
        ...(args.aroundSequence != null ? { aroundSequence: args.aroundSequence } : {}),
        ...(args.afterOffset != null ? { afterOffset: args.afterOffset } : {}),
      };
      if (pin) {
        return callPinnedRuntimeAction<AgentChatEventHistoryPage>(pin, "chat", "getChatEventHistoryPage", {
          args: historyPageArgs,
        });
      }
      const runtime = await callProjectRuntimeActionIfBound<AgentChatEventHistoryPage>("chat", "getChatEventHistoryPage", {
        args: historyPageArgs,
      });
      if (runtime.handled) return runtime.result;
      // See getEventHistory: answering a REMOTE session from the local
      // main-process service yields a FALSE `sessionFound: false` that the
      // renderer acts on destructively. Return an unreachable-runtime page and
      // keep the caller's cursor (`startOffset: args.beforeOffset`) so we do
      // not also claim the head of the transcript was reached. Local bindings
      // still fall through to IPC.
      if (isRemoteProjectRuntimeContext()) {
        return {
          sessionId: args.sessionId,
          events: [],
          startOffset: args.beforeOffset,
          hasMore: false,
          sessionFound: false,
          unavailable: true,
        };
      }
      return ipcRenderer.invoke(IPC.agentChatGetEventHistoryPage, historyPageArgs);
    },
    /**
     * The chat's goal, every provider with goals: one runtime action per
     * concept (`chat.setGoal` ... `chat.clearGoal`), sent to the chat's machine.
     */
    goal: {
      set: (args: AgentChatGoalArgs, pin?: OpenProjectBinding | null) => controlChatGoal("set", args, pin),
      edit: (args: AgentChatGoalArgs, pin?: OpenProjectBinding | null) => controlChatGoal("edit", args, pin),
      pause: (args: AgentChatGoalArgs, pin?: OpenProjectBinding | null) => controlChatGoal("pause", args, pin),
      resume: (args: AgentChatGoalArgs, pin?: OpenProjectBinding | null) => controlChatGoal("resume", args, pin),
      clear: (args: AgentChatGoalArgs, pin?: OpenProjectBinding | null) => controlChatGoal("clear", args, pin),
    },
    codex: {
      getGoal: (
        args: AgentChatCodexGetGoalArgs,
        pin?: OpenProjectBinding | null,
      ): Promise<CodexThreadGoal | null> =>
        callPinnedOrBoundRuntimeActionOr(pin, "chat", "getCodexGoal", { args }, () =>
          ipcRenderer.invoke(IPC.agentChatCodexGetGoal, args),
        ),
      setGoalStatus: async (
        args: AgentChatCodexSetGoalStatusArgs,
        pin?: OpenProjectBinding | null,
      ): Promise<CodexThreadGoal | null> => {
        agentChatSummaryCache.clear();
        const goal = await callPinnedOrBoundRuntimeActionOr(pin, "chat", "setCodexGoalStatus", { args }, () =>
          ipcRenderer.invoke(IPC.agentChatCodexSetGoalStatus, args),
        );
        agentChatSummaryCache.clear();
        return goal as CodexThreadGoal | null;
      },
      realtimeStart: async (
        args: AgentChatCodexRealtimeStartArgs,
        pin?: OpenProjectBinding | null,
      ): Promise<AgentChatCodexRealtimeStartResult> =>
        callPinnedOrBoundRuntimeActionOr(pin, "chat", "startCodexRealtime", { args }, () =>
          ipcRenderer.invoke(IPC.agentChatCodexRealtimeStart, args),
        ) as Promise<AgentChatCodexRealtimeStartResult>,
      realtimeStop: async (
        args: AgentChatCodexRealtimeStopArgs,
        pin?: OpenProjectBinding | null,
      ): Promise<void> => {
        await callPinnedOrBoundRuntimeActionOr(pin, "chat", "stopCodexRealtime", { args }, () =>
          ipcRenderer.invoke(IPC.agentChatCodexRealtimeStop, args),
        );
      },
      realtimeState: async (
        args: AgentChatCodexRealtimeStateArgs,
        pin?: OpenProjectBinding | null,
      ): Promise<AgentChatCodexRealtimeState> =>
        callPinnedOrBoundRuntimeActionOr(pin, "chat", "getCodexRealtimeState", { args }, () =>
          ipcRenderer.invoke(IPC.agentChatCodexRealtimeState, args),
        ) as Promise<AgentChatCodexRealtimeState>,
      resetMemory: async (
        args: AgentChatCodexResetMemoryArgs,
        pin?: OpenProjectBinding | null,
      ): Promise<void> => {
        await callPinnedOrBoundRuntimeActionOr(pin, "chat", "resetCodexMemory", { args }, () =>
          ipcRenderer.invoke(IPC.agentChatCodexResetMemory, args),
        );
      },
      terminateBackgroundTerminal: async (
        args: AgentChatCodexTerminateBackgroundTerminalArgs,
        pin?: OpenProjectBinding | null,
      ): Promise<void> => {
        await callPinnedOrBoundRuntimeActionOr(pin, "chat", "terminateCodexBackgroundTerminal", { args }, () =>
          ipcRenderer.invoke(IPC.agentChatCodexTerminateBackgroundTerminal, args),
        );
      },
    },
    readTranscript: (args: {
      sessionId: string;
      limit?: number;
      since?: string;
    }) => ipcRenderer.invoke(IPC.agentChatReadTranscript, args),
  },
  /**
   * Scenes — agent-authored HTML rendered in a sandboxed frame.
   *
   * Strictly local: a scene is prepared, captured and filed on the machine that
   * is drawing it, so unlike the chat bridge there is no remote-runtime route
   * here. `SceneFrame` treats every method as optional and falls back on its
   * own (blob URL, no freeze, no proof button), so an older host simply loses
   * the polish rather than the scene.
   */
  scene: {
    prepare: (html: string): Promise<string> =>
      ipcRenderer.invoke(IPC.scenePrepare, { html }),
    snapshot: (
      rect: { x: number; y: number; width: number; height: number },
    ): Promise<string | null> => ipcRenderer.invoke(IPC.sceneSnapshot, rect),
    attachProof: (
      args: { dataUrl?: string | null; title: string; sessionId?: string | null },
    ): Promise<boolean> => ipcRenderer.invoke(IPC.sceneAttachProof, args),
    storeStill: (
      args: {
        dataUrl: string;
        title: string;
        sessionId?: string | null;
        scopeKey?: string | null;
      },
    ): Promise<SceneStillRecord | null> => ipcRenderer.invoke(IPC.sceneStoreStill, args),
    /**
     * An MCP App's page, as a URL its frame can load. The declared network
     * origins go along; the main process builds the policy from them.
     */
    prepareApp: (args: { html: string; csp: McpAppCsp }): Promise<string> =>
      ipcRenderer.invoke(IPC.mcpAppPrepare, args),
  },
  computerUse: {
    listArtifacts: async (
      args: ComputerUseArtifactListArgs = {},
      // Artifacts live on the machine that owns the chat, so a chat-scoped
      // listing takes a pin for the same reason `getOwnerSnapshot` does.
      // Omitted still means the project tab's bound machine, byte for byte
      // what every existing caller gets.
      pin?: OpenProjectBinding | null,
    ): Promise<ComputerUseArtifactView[]> =>
      pin
        ? callPinnedRuntimeAction<ComputerUseArtifactView[]>(
            pin,
            "computer_use_artifacts",
            "listArtifacts",
            { args },
          )
        : callProjectRuntimeActionOr(
            "computer_use_artifacts",
            "listArtifacts",
            { args },
            () => ipcRenderer.invoke(IPC.computerUseListArtifacts, args),
          ),
    getOwnerSnapshot: async (
      args: ComputerUseOwnerSnapshotArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<ComputerUseOwnerSnapshot> =>
      pin && !isBoundCopyPin(pin)
        ? callPinnedRuntimeAction<ComputerUseOwnerSnapshot>(
            pin,
            "computer_use_artifacts",
            "getOwnerSnapshot",
            { args },
          )
        : computerUseOwnerSnapshotCache.get(
            serializeIpcCacheArgs(args),
            boundCopyCacheLoad(pin, "computer_use_artifacts", "getOwnerSnapshot", { args }),
          ),
    deleteArtifacts: async (
      args: ComputerUseArtifactDeleteArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<ComputerUseArtifactDeleteResult> =>
      clearAround(
        () => computerUseOwnerSnapshotCache.clear(),
        () =>
          callComputerUseArtifactActionOr(
            pin,
            "deleteArtifacts",
            { args },
            () => ipcRenderer.invoke(IPC.computerUseDeleteArtifacts, args),
          ),
      ),
    listBrokenArtifacts: async (
      args: { limit?: number } = {},
      pin?: OpenProjectBinding | null,
    ): Promise<ComputerUseArtifactBrokenRecord[]> =>
      callPinnedOrBoundRuntimeActionOr(pin,
        "computer_use_artifacts",
        "listBrokenArtifacts",
        { args },
        () => ipcRenderer.invoke(IPC.computerUseListBrokenArtifacts, args),
      ),
    pruneBrokenArtifacts: async (pin?: OpenProjectBinding | null): Promise<ComputerUseArtifactDeleteResult> =>
      clearAround(
        () => computerUseOwnerSnapshotCache.clear(),
        () =>
          callPinnedOrBoundRuntimeActionOr(pin,
            "computer_use_artifacts",
            "pruneBrokenArtifacts",
            { args: {} },
            () => ipcRenderer.invoke(IPC.computerUsePruneBrokenArtifacts),
          ),
      ),
    recoverArtifact: async (
      args: { artifactId: string },
      pin?: OpenProjectBinding | null,
    ): Promise<ComputerUseArtifactView> =>
      clearAround(
        () => computerUseOwnerSnapshotCache.clear(),
        () =>
          callComputerUseArtifactActionOr(
            pin,
            "recoverArtifact",
            { args },
            () => ipcRenderer.invoke(IPC.computerUseRecoverArtifact, args),
          ),
      ),
    updateArtifactReview: async (
      args: ComputerUseArtifactReviewArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<ComputerUseArtifactView> =>
      clearAround(
        () => computerUseOwnerSnapshotCache.clear(),
        () =>
          callPinnedOrBoundRuntimeActionOr(pin,
            "computer_use_artifacts",
            "updateArtifactReview",
            { args },
            () => ipcRenderer.invoke(IPC.computerUseUpdateArtifactReview, args),
          ),
      ),
    readArtifactPreview: async (
      args: { uri: string },
      pin?: OpenProjectBinding | null,
    ): Promise<string | null> =>
      callComputerUseArtifactActionOr(
        pin,
        "readArtifactPreview",
        { args },
        () => ipcRenderer.invoke(IPC.computerUseReadArtifactPreview, args),
      ),
    // The loopback server proof videos play from. One per app launch, so the
    // first answer is kept; a failed ask is not, so the next one retries.
    mediaBaseUrl: (): Promise<string | null> => {
      computerUseMediaBaseUrl ??= (ipcRenderer.invoke(IPC.computerUseMediaBaseUrl) as Promise<string | null>)
        .then((base) => (typeof base === "string" && base ? base : null))
        .catch(() => null)
        .then((base) => {
          if (!base) computerUseMediaBaseUrl = null;
          return base;
        });
      return computerUseMediaBaseUrl;
    },
    /** Bytes a media server URL would send (one small read on a paired machine), or null. */
    mediaSize: (url: string): Promise<number | null> =>
      (ipcRenderer.invoke(IPC.computerUseMediaSize, { url }) as Promise<number | null>).catch(() => null),
    /** Saves a proof video from the media server; main shows the save dialog. */
    saveMediaAs: (args: { url: string; fileName?: string }): Promise<{ saved: boolean; path?: string }> =>
      ipcRenderer.invoke(IPC.computerUseSaveMediaAs, args),
    onEvent: subscribeComputerUseEvents,
  },
  iosSimulator: {
    getStatus: async (
      pin?: OpenProjectBinding | null,
    ): Promise<IosSimulatorStatus> =>
      pin && !isBoundCopyPin(pin)
        ? callPinnedRuntimeAction<IosSimulatorStatus>(
            pin,
            "ios_simulator",
            "getStatus",
            {},
          )
        : iosSimulatorStatusCache.get(boundReadCacheKey(undefined, pin), boundCopyCacheLoad(pin, "ios_simulator", "getStatus")),
    listDevices: async (
      pin?: OpenProjectBinding | null,
    ): Promise<IosSimulatorDevice[]> =>
      pin && !isBoundCopyPin(pin)
        ? callPinnedRuntimeAction<IosSimulatorDevice[]>(
            pin,
            "ios_simulator",
            "listDevices",
            {},
          )
        : iosSimulatorDevicesCache.get(boundReadCacheKey(undefined, pin), boundCopyCacheLoad(pin, "ios_simulator", "listDevices")),
    listLaunchTargets: async (
      args: IosSimulatorListLaunchTargetsArgs = {},
      pin?: OpenProjectBinding | null,
    ): Promise<IosSimulatorLaunchTarget[]> =>
      callIosSimulatorActionOr(
        pin,
        "listLaunchTargets",
        { args },
        () => ipcRenderer.invoke(IPC.iosSimulatorListLaunchTargets, args),
      ),
    launch: (
      args: IosSimulatorLaunchArgs = {},
      pin?: OpenProjectBinding | null,
    ): Promise<IosSimulatorLaunchResult> =>
      callIosSimulatorMutation(pin, "launch", args, IPC.iosSimulatorLaunch),
    // Keeps the cache clearing inline instead of using
    // `callIosSimulatorMutation`: the runtime action takes positional
    // arguments, not the single `args` object every other mutation sends.
    attachToChatSession: async (
      args: {
        chatSessionId: string | null;
        callerChatSessionId?: string | null;
        takeOver?: boolean;
      },
      pin?: OpenProjectBinding | null,
    ): Promise<IosSimulatorSession | null> => {
      clearIosSimulatorStatusCaches();
      try {
        return await callIosSimulatorActionOr(
          pin,
          "attachToChatSession",
          {
            argsList: [
              args.chatSessionId,
              args.callerChatSessionId,
              { takeOver: args.takeOver === true },
            ],
          },
          () => ipcRenderer.invoke(IPC.iosSimulatorAttachToChatSession, args),
        );
      } finally {
        clearIosSimulatorStatusCaches();
      }
    },
    shutdown: (
      args: IosSimulatorShutdownArgs = {},
      pin?: OpenProjectBinding | null,
    ): Promise<IosSimulatorShutdownResult> =>
      callIosSimulatorMutation(pin, "shutdown", args, IPC.iosSimulatorShutdown),
    screenshot: async (
      args: IosSimulatorScreenshotArgs = {},
      pin?: OpenProjectBinding | null,
    ): Promise<IosSimulatorScreenshot> =>
      callIosSimulatorActionOr(pin, "screenshot", { args }, () =>
        ipcRenderer.invoke(IPC.iosSimulatorScreenshot, args),
      ),
    getScreenSnapshot: async (
      args: IosScreenSnapshotArgs = {},
      pin?: OpenProjectBinding | null,
    ): Promise<IosScreenSnapshot> =>
      callIosSimulatorActionOr(
        pin,
        "getScreenSnapshot",
        { args },
        () => ipcRenderer.invoke(IPC.iosSimulatorGetScreenSnapshot, args),
      ),
    getInspectorSnapshot: async (
      args: { deviceUdid?: string | null } = {},
      pin?: OpenProjectBinding | null,
    ): Promise<IosInspectorSnapshot | null> =>
      callIosSimulatorActionOr(
        pin,
        "getInspectorSnapshot",
        { args },
        () => ipcRenderer.invoke(IPC.iosSimulatorGetInspectorSnapshot, args),
      ),
    inspectPoint: async (
      args: IosSimulatorInspectPointArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<IosSimulatorInspectResult> =>
      callIosSimulatorActionOr(
        pin,
        "inspectPoint",
        { args },
        () => ipcRenderer.invoke(IPC.iosSimulatorInspectPoint, args),
      ),
    getPreviewCapability: async (
      args: IosSimulatorListPreviewsArgs = {},
      pin?: OpenProjectBinding | null,
    ): Promise<IosSimulatorPreviewCapability> =>
      callIosSimulatorActionOr(
        pin,
        "getPreviewCapability",
        { args },
        () => ipcRenderer.invoke(IPC.iosSimulatorGetPreviewCapability, args),
      ),
    listPreviewTargets: async (
      args: IosSimulatorListPreviewsArgs = {},
      pin?: OpenProjectBinding | null,
    ): Promise<IosSimulatorPreviewTarget[]> =>
      callIosSimulatorActionOr(
        pin,
        "listPreviewTargets",
        { args },
        () => ipcRenderer.invoke(IPC.iosSimulatorListPreviewTargets, args),
      ),
    resolvePreviewMatch: async (
      args: IosSimulatorListPreviewsArgs = {},
      pin?: OpenProjectBinding | null,
    ): Promise<IosSimulatorPreviewMatch> =>
      callIosSimulatorActionOr(
        pin,
        "resolvePreviewMatch",
        { args },
        () => ipcRenderer.invoke(IPC.iosSimulatorResolvePreviewMatch, args),
      ),
    ensurePreviewWorkspace: async (
      args: IosSimulatorEnsurePreviewWorkspaceArgs = {},
      pin?: OpenProjectBinding | null,
    ): Promise<IosSimulatorEnsurePreviewWorkspaceResult> =>
      callIosSimulatorActionOr(
        pin,
        "ensurePreviewWorkspace",
        { args },
        () => ipcRenderer.invoke(IPC.iosSimulatorEnsurePreviewWorkspace, args),
      ),
    renderCurrentPreview: async (
      args: IosSimulatorRenderCurrentPreviewArgs = {},
      pin?: OpenProjectBinding | null,
    ): Promise<IosSimulatorRenderCurrentPreviewResult> =>
      callIosSimulatorActionOr(
        pin,
        "renderCurrentPreview",
        { args },
        () => ipcRenderer.invoke(IPC.iosSimulatorRenderCurrentPreview, args),
      ),
    renderPreview: async (
      args: IosSimulatorRenderPreviewArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<IosSimulatorRenderPreviewResult> =>
      callIosSimulatorActionOr(
        pin,
        "renderPreview",
        { args },
        () => ipcRenderer.invoke(IPC.iosSimulatorRenderPreview, args),
      ),
    openPreviewWorkspace: async (
      args: IosSimulatorOpenPreviewWorkspaceArgs = {},
      pin?: OpenProjectBinding | null,
    ): Promise<{ ok: true; path: string }> =>
      callIosSimulatorActionOr(
        pin,
        "openPreviewWorkspace",
        { args },
        () => ipcRenderer.invoke(IPC.iosSimulatorOpenPreviewWorkspace, args),
      ),
    startStream: (
      args: IosSimulatorStartStreamArgs = {},
      pin?: OpenProjectBinding | null,
    ): Promise<IosSimulatorStreamStatus> =>
      // `localViewer` marks a stream a renderer on this machine is watching, so
      // the relay does not stop it when the last remote viewer leaves.
      callIosSimulatorMutation(pin, "startStream", { ...args, localViewer: true }, IPC.iosSimulatorStartStream),
    // `pin` stays FIRST on these two. Every renderer call site passes only a
    // pin, and reordering to put the new lane scope first would have silently
    // turned a binding into a scope object at ~10 call sites this unit does not
    // own — a mistake TypeScript could not catch, because both are objects.
    stopStream: (
      pin?: OpenProjectBinding | null,
      args: { laneId?: string | null; chatSessionId?: string | null } = {},
    ): Promise<IosSimulatorStreamStatus> =>
      callIosSimulatorMutation(pin, "stopStream", { ...args, localViewer: true }, IPC.iosSimulatorStopStream),
    getStreamStatus: async (
      pin?: OpenProjectBinding | null,
      args: { laneId?: string | null; chatSessionId?: string | null } = {},
    ): Promise<IosSimulatorStreamStatus> =>
      callIosSimulatorActionOr(pin, "getStreamStatus", { args }, () =>
        ipcRenderer.invoke(IPC.iosSimulatorGetStreamStatus, args),
      ),

    /* Per-lane devices. One simulator per lane, created on first ask. */
    deviceCreate: (
      args: AppleDeviceCreateArgs = {},
      pin?: OpenProjectBinding | null,
    ): Promise<AppleLaneDevice> =>
      callIosSimulatorMutation(pin, "deviceCreate", args, IPC.iosSimulatorDeviceCreate),
    deviceAttach: (
      args: AppleDeviceAttachArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<AppleLaneDevice> =>
      callIosSimulatorMutation(pin, "deviceAttach", args, IPC.iosSimulatorDeviceAttach),
    /** Attach-or-create, boot, wait, stream — the picker's one click. */
    deviceStart: (
      args: AppleDeviceStartArgs = {},
      pin?: OpenProjectBinding | null,
    ): Promise<IosSimulatorStreamStatus> =>
      callIosSimulatorMutation(pin, "deviceStart", args, IPC.iosSimulatorDeviceStart),
    /**
     * Power the lane's simulator OFF, leaving it registered.
     *
     * `deviceStart`'s opposite, and NOT `shutdown` — that one ends this chat's
     * session and leaves the device booted, which is what "Close and shut down"
     * used to do (round 5 §S1).
     */
    deviceStop: (
      args: AppleDeviceStopArgs = {},
      pin?: OpenProjectBinding | null,
    ): Promise<AppleDeviceStopResult> =>
      callIosSimulatorMutation(pin, "deviceStop", args, IPC.iosSimulatorDeviceStop),
    /**
     * The picker's one read: installed devices, this lane's device, and which
     * lane owns each of the others (`owners`, with display names).
     *
     * `args.disk` adds the `du` measurement. It is a separate opt-in and the
     * renderer asks for it in a SECOND call, after the list has painted.
     */
    deviceList: async (
      args: AppleDeviceListArgs = {},
      pin?: OpenProjectBinding | null,
    ): Promise<AppleDeviceListResult> =>
      callIosSimulatorActionOr(pin, "deviceList", { args }, () =>
        ipcRenderer.invoke(IPC.iosSimulatorDeviceList, args),
      ),
    deviceDelete: (
      args: AppleDeviceDeleteArgs = {},
      pin?: OpenProjectBinding | null,
    ): Promise<AppleDeviceDeleteResult> =>
      callIosSimulatorMutation(pin, "deviceDelete", args, IPC.iosSimulatorDeviceDelete),

    /** The lane gives up its device; the simulator stays installed. */
    deviceDetach: (
      args: AppleDeviceDetachArgs = {},
      pin?: OpenProjectBinding | null,
    ): Promise<AppleLaneDevice | null> =>
      callIosSimulatorMutation(pin, "deviceDetach", args, IPC.iosSimulatorDeviceDetach),

    /** Remove one installed simulator by udid — the picker's per-device menu. */
    deviceDeleteInstalled: (
      args: AppleDeviceDeleteInstalledArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<void> =>
      callIosSimulatorMutation(pin, "deviceDeleteInstalled", args, IPC.iosSimulatorDeviceDeleteInstalled),

    /** The storage view's "Clean up": delete leftover ADE devices, release ended lanes. */
    deviceCleanup: (
      args: AppleDeviceCleanupArgs = {},
      pin?: OpenProjectBinding | null,
    ): Promise<AppleDeviceCleanupResult> =>
      callIosSimulatorMutation(pin, "deviceCleanup", args, IPC.iosSimulatorDeviceCleanup),

    /** Installed simulator runtimes, the one this Xcode expects, and any download in progress. */
    runtimeList: (pin?: OpenProjectBinding | null): Promise<AppleRuntimeInventory> =>
      callIosSimulatorActionOr<AppleRuntimeInventory>(pin, "runtimeList", {}, () => ipcRenderer.invoke(IPC.iosSimulatorRuntimeList)),
    /** Start downloading a runtime. Returns at once; progress arrives as `apple.runtime.install` events. */
    runtimeInstall: (
      args: AppleRuntimeInstallArgs = {},
      pin?: OpenProjectBinding | null,
    ): Promise<AppleRuntimeInstallState> =>
      callIosSimulatorMutation(pin, "runtimeInstall", args, IPC.iosSimulatorRuntimeInstall),
    runtimeInstallCancel: (
      args: AppleRuntimeScope = {},
      pin?: OpenProjectBinding | null,
    ): Promise<AppleRuntimeInstallState | null> =>
      callIosSimulatorMutation(pin, "runtimeInstallCancel", args, IPC.iosSimulatorRuntimeInstallCancel),
    /** Remove one runtime, moving or erasing the simulators on it. The person confirms first. */
    runtimeDelete: (
      args: AppleRuntimeDeleteArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<AppleRuntimeDeleteResult> =>
      callIosSimulatorMutation(pin, "runtimeDelete", args, IPC.iosSimulatorRuntimeDelete),
    /** Remove every runtime older than the newest of its platform. */
    runtimePrune: (
      args: AppleRuntimePruneArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<AppleRuntimeDeleteResult> =>
      callIosSimulatorMutation(pin, "runtimePrune", args, IPC.iosSimulatorRuntimePrune),
    xcodeRunFirstLaunch: (
      args: AppleRuntimeScope & { confirmedByUser?: boolean } = {},
      pin?: OpenProjectBinding | null,
    ): Promise<AppleXcodeStatus> =>
      callIosSimulatorMutation(pin, "xcodeRunFirstLaunch", args, IPC.iosSimulatorXcodeRunFirstLaunch),
    /** Xcode's DerivedData folders on the pinned machine; sizes only with `measure` (walks every file). */
    derivedDataList: (
      args: XcodeDerivedDataArgs = {},
      pin?: OpenProjectBinding | null,
    ): Promise<XcodeDerivedDataResult> =>
      callIosSimulatorActionOr<XcodeDerivedDataResult>(pin, "derivedDataList", { args }, () =>
        ipcRenderer.invoke(IPC.iosSimulatorDerivedDataList, args),
      ),
    /** Delete the DerivedData folders the person picked. Refused while Xcode or xcodebuild runs. */
    derivedDataDelete: (
      args: XcodeDerivedDataDeleteArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<XcodeDerivedDataDeleteResult> =>
      callIosSimulatorMutation(pin, "derivedDataDelete", args, IPC.iosSimulatorDerivedDataDelete),

    /**
     * One decoded frame from the running stream.
     *
     * A mutation rather than a read even though it only looks: it writes a PNG
     * into the build root, and the mutation path is the one that reaches the
     * host that owns the stream.
     */
    frame: (
      args: AppleFrameArgs = {},
      pin?: OpenProjectBinding | null,
    ): Promise<AppleFrameResult> =>
      callIosSimulatorMutation(pin, "frame", args, IPC.iosSimulatorFrame),

    /* Recording. */
    recordStart: (
      args: AppleRecordStartArgs = {},
      pin?: OpenProjectBinding | null,
    ): Promise<SimRecording> =>
      callIosSimulatorMutation(pin, "recordStart", args, IPC.iosSimulatorRecordStart),
    recordStop: (
      args: AppleRecordStopArgs = {},
      pin?: OpenProjectBinding | null,
    ): Promise<SimRecording | null> =>
      callIosSimulatorMutation(pin, "recordStop", args, IPC.iosSimulatorRecordStop),
    recordList: async (
      args: AppleRecordListArgs = {},
      pin?: OpenProjectBinding | null,
    ): Promise<SimRecording[]> =>
      callIosSimulatorActionOr(pin, "recordList", { args }, () =>
        ipcRenderer.invoke(IPC.iosSimulatorRecordList, args),
      ),
    recordDelete: (
      args: AppleRecordDeleteArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<void> =>
      callIosSimulatorMutation(pin, "recordDelete", args, IPC.iosSimulatorRecordDelete),
    recordingsTotalBytes: async (
      args: { laneId?: string | null } = {},
      pin?: OpenProjectBinding | null,
    ): Promise<number> =>
      callIosSimulatorActionOr(pin, "recordingsTotalBytes", { args }, () =>
        ipcRenderer.invoke(IPC.iosSimulatorRecordingsTotalBytes, args),
      ),
    tap: async (
      args: { deviceUdid?: string | null; x: number; y: number; laneId?: string | null; chatSessionId?: string | null },
      pin?: OpenProjectBinding | null,
    ): Promise<{ ok: true }> => {
      const stamped = asUserInput(args);
      return callIosSimulatorActionOr(pin, "tap", { args: stamped }, () =>
        ipcRenderer.invoke(IPC.iosSimulatorTap, stamped),
      );
    },
    /** A press held at one point (a context menu), sent once the pointer lifts. */
    longPress: async (
      args: IosSimulatorLongPressArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<{ ok: true; action: "long-press"; durationMs: number }> => {
      const stamped = asUserInput(args);
      return callIosSimulatorActionOr(pin, "longPress", { args: stamped }, () =>
        ipcRenderer.invoke(IPC.iosSimulatorLongPress, stamped),
      );
    },
    pressButton: (
      args: ApplePressButtonArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<ApplePressButtonResult> =>
      callIosSimulatorMutation(pin, "pressButton", args, IPC.iosSimulatorPressButton),
    rotate: (
      args: AppleRotateArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<AppleRotateResult> =>
      callIosSimulatorMutation(pin, "rotate", args, IPC.iosSimulatorRotate),
    /** Fold the lane's iPhone Duo to a preset or an angle; `supported: false` on any other device. */
    setPosture: (
      args: AppleSetPostureArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<AppleSetPostureResult> =>
      callIosSimulatorMutation(pin, "setPosture", args, IPC.iosSimulatorSetPosture),
    getPosture: (
      args: { laneId?: string | null; chatSessionId?: string | null; deviceUdid?: string | null } = {},
      pin?: OpenProjectBinding | null,
    ): Promise<AppleDevicePosture> =>
      callIosSimulatorActionOr<AppleDevicePosture>(pin, "getPosture", { args }, () => ipcRenderer.invoke(IPC.iosSimulatorGetPosture, args)),
    /** Apple's Duo model from the owning machine's Xcode (base64), for the 3D view. */
    /** Both Duo displays at App Store Connect's sizes, filed as proof. Folds the simulator. */
    duoAppStoreScreenshots: (
      args: { laneId?: string | null; chatSessionId?: string | null; deviceUdid?: string | null } = {},
      pin?: OpenProjectBinding | null,
    ): Promise<AppleDuoAppStoreScreenshotsResult> =>
      callIosSimulatorMutation(pin, "duoAppStoreScreenshots", args, IPC.iosSimulatorDuoAppStoreScreenshots),
    /** File a 3D render (PNG or WebM) to the proof drawer on the machine that owns the lane's device. */
    attachRenderProof: (
      args: { laneId?: string | null; chatSessionId?: string | null; dataUrl: string; title: string },
      pin?: OpenProjectBinding | null,
    ): Promise<AppleRenderProofResult> =>
      callIosSimulatorMutation(pin, "attachRenderProof", args, IPC.iosSimulatorAttachRenderProof),
    /** Apple's app-resizability agent skill from the owning machine's Xcode, into the lane's `.agents/skills`. */
    addDuoSkill: (
      args: { laneId?: string | null; chatSessionId?: string | null } = {},
      pin?: OpenProjectBinding | null,
    ): Promise<AppleAddDuoSkillResult> =>
      callIosSimulatorMutation(pin, "addDuoSkill", args, IPC.iosSimulatorAddDuoSkill),
    /** The Apple pane took an `ade apple render` request, or finished it. */
    renderAck: (args: { requestId: string }, pin?: OpenProjectBinding | null): Promise<{ ok: boolean }> =>
      callIosSimulatorActionOr<{ ok: boolean }>(pin, "renderAck", { args }, () => ipcRenderer.invoke(IPC.iosSimulatorRenderAck, args)),
    renderComplete: (
      args: { requestId: string; filed: number; error: string | null; proofArtifactIds?: string[] },
      pin?: OpenProjectBinding | null,
    ): Promise<{ ok: boolean }> =>
      callIosSimulatorActionOr<{ ok: boolean }>(pin, "renderComplete", { args }, () => ipcRenderer.invoke(IPC.iosSimulatorRenderComplete, args)),
    getDuoModel: (pin?: OpenProjectBinding | null): Promise<AppleDuoModelResult> =>
      callIosSimulatorActionOr<AppleDuoModelResult>(pin, "getDuoModel", {}, () => ipcRenderer.invoke(IPC.iosSimulatorGetDuoModel)),
    /**
     * The helper's own scroll gesture, by viewport direction.
     *
     * Not sugar over `drag`: the helper re-anchors the finger at the bezel, so
     * a scroll longer than the screen keeps going.
     */
    scroll: async (
      args: AppleScrollArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<AppleScrollResult> => {
      const stamped = asUserInput(args);
      return callIosSimulatorActionOr(pin, "scroll", { args: stamped }, () =>
        ipcRenderer.invoke(IPC.iosSimulatorScroll, stamped),
      );
    },
    typeText: async (
      args: { deviceUdid?: string | null; text: string; laneId?: string | null; chatSessionId?: string | null },
      pin?: OpenProjectBinding | null,
    ): Promise<{ ok: true }> => {
      const stamped = asUserInput(args);
      return callIosSimulatorActionOr(pin, "typeText", { args: stamped }, () =>
        ipcRenderer.invoke(IPC.iosSimulatorTypeText, stamped),
      );
    },
    drag: async (
      args: IosSimulatorDragArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<{ ok: true }> => {
      const stamped = asUserInput(args);
      return callIosSimulatorActionOr(pin, "drag", { args: stamped }, () =>
        ipcRenderer.invoke(IPC.iosSimulatorDrag, stamped),
      );
    },
    swipe: async (
      args: IosSimulatorDragArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<{ ok: true }> => {
      const stamped = asUserInput(args);
      return callIosSimulatorActionOr(pin, "swipe", { args: stamped }, () =>
        ipcRenderer.invoke(IPC.iosSimulatorSwipe, stamped),
      );
    },
    selectPoint: async (
      args: {
        deviceUdid?: string | null;
        projectRoot?: string | null;
        laneId?: string | null;
        x: number;
        y: number;
      },
      pin?: OpenProjectBinding | null,
    ): Promise<IosSimulatorSelectResult> =>
      callIosSimulatorActionOr(pin, "selectPoint", { args }, () =>
        ipcRenderer.invoke(IPC.iosSimulatorSelectPoint, args),
      ),
    /* ------------------------------------------------------------------- *
     * Device hub
     * ------------------------------------------------------------------- */
    openDevice: (
      args: IosSimulatorOpenDeviceArgs = {},
      pin?: OpenProjectBinding | null,
    ): Promise<IosSimulatorDeviceSession> =>
      callIosSimulatorMutation(pin, "openDevice", args, IPC.iosSimulatorOpenDevice),
    closeDevice: (
      args: IosSimulatorCloseDeviceArgs = {},
      pin?: OpenProjectBinding | null,
    ): Promise<IosSimulatorCloseDeviceResult> =>
      callIosSimulatorMutation(pin, "closeDevice", args, IPC.iosSimulatorCloseDevice),
    getDeviceSettings: async (
      args: IosSimulatorDeviceArgs = {},
      pin?: OpenProjectBinding | null,
    ): Promise<IosSimulatorDeviceSettings> =>
      callIosSimulatorActionOr(
        pin,
        "getDeviceSettings",
        { args },
        () => ipcRenderer.invoke(IPC.iosSimulatorGetDeviceSettings, args),
      ),
    setAppearance: (
      args: IosSimulatorSetAppearanceArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<IosSimulatorDeviceSettings> =>
      callIosSimulatorMutation(pin, "setAppearance", args, IPC.iosSimulatorSetAppearance),
    setContentSize: (
      args: IosSimulatorSetContentSizeArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<IosSimulatorDeviceSettings> =>
      callIosSimulatorMutation(pin, "setContentSize", args, IPC.iosSimulatorSetContentSize),
    setAccessibilityOption: (
      args: IosSimulatorSetAccessibilityArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<IosSimulatorDeviceSettings> =>
      callIosSimulatorMutation(pin, "setAccessibilityOption", args, IPC.iosSimulatorSetAccessibilityOption),
    setLocation: (
      args: IosSimulatorSetLocationArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<IosSimulatorDeviceSettings> =>
      callIosSimulatorMutation(pin, "setLocation", args, IPC.iosSimulatorSetLocation),
    clearLocation: (
      args: IosSimulatorDeviceArgs = {},
      pin?: OpenProjectBinding | null,
    ): Promise<IosSimulatorDeviceSettings> =>
      callIosSimulatorMutation(pin, "clearLocation", args, IPC.iosSimulatorClearLocation),
    setPermission: (
      args: IosSimulatorSetPermissionArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<{ ok: true }> =>
      callIosSimulatorMutation(pin, "setPermission", args, IPC.iosSimulatorSetPermission),
    sendPushNotification: (
      args: IosSimulatorPushArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<{ ok: true }> =>
      callIosSimulatorMutation(pin, "sendPushNotification", args, IPC.iosSimulatorSendPushNotification),
    openUrl: (
      args: IosSimulatorOpenUrlArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<{ ok: true }> =>
      callIosSimulatorMutation(pin, "openUrl", args, IPC.iosSimulatorOpenUrl),
    relaunchApp: (
      args: IosSimulatorRelaunchArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<IosSimulatorAppState> =>
      callIosSimulatorMutation(pin, "relaunchApp", args, IPC.iosSimulatorRelaunchApp),
    terminateApp: (
      args: IosSimulatorAppLifecycleArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<{ ok: true }> =>
      callIosSimulatorMutation(pin, "terminateApp", args, IPC.iosSimulatorTerminateApp),
    uninstallApp: (
      args: IosSimulatorUninstallAppArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<{ ok: true }> =>
      callIosSimulatorMutation(pin, "uninstallApp", args, IPC.iosSimulatorUninstallApp),
    setStatusBar: (
      args: IosSimulatorStatusBarArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<{ ok: true }> =>
      callIosSimulatorMutation(pin, "setStatusBar", args, IPC.iosSimulatorSetStatusBar),
    clearStatusBar: (
      args: IosSimulatorDeviceArgs = {},
      pin?: OpenProjectBinding | null,
    ): Promise<{ ok: true }> =>
      callIosSimulatorMutation(pin, "clearStatusBar", args, IPC.iosSimulatorClearStatusBar),
    getAppState: async (
      args: IosSimulatorAppLifecycleArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<IosSimulatorAppState> =>
      callIosSimulatorActionOr(
        pin,
        "getAppState",
        { args },
        () => ipcRenderer.invoke(IPC.iosSimulatorGetAppState, args),
      ),
    getForegroundApp: async (
      args: { deviceUdid?: string | null; laneId?: string | null; waitMs?: number | null } = {},
      pin?: OpenProjectBinding | null,
    ): Promise<IosSimulatorForegroundApp> =>
      callIosSimulatorActionOr(
        pin,
        "getForegroundApp",
        { args },
        () => ipcRenderer.invoke(IPC.iosSimulatorGetForegroundApp, args),
      ),
    startEventLog: (
      args: IosSimulatorStartEventLogArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<IosSimulatorEventLogPage> =>
      callIosSimulatorMutation(pin, "startEventLog", args, IPC.iosSimulatorStartEventLog),
    stopEventLog: (
      args: IosSimulatorStopEventLogArgs = {},
      pin?: OpenProjectBinding | null,
    ): Promise<IosSimulatorEventLogPage> =>
      callIosSimulatorMutation(pin, "stopEventLog", args, IPC.iosSimulatorStopEventLog),
    getEventLog: async (
      args: IosSimulatorEventLogArgs = {},
      pin?: OpenProjectBinding | null,
    ): Promise<IosSimulatorEventLogPage> =>
      callIosSimulatorActionOr(
        pin,
        "getEventLog",
        { args },
        () => ipcRenderer.invoke(IPC.iosSimulatorGetEventLog, args),
      ),
    findElement: async (
      args: IosSimulatorFindElementArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<IosSimulatorElementActionResult> =>
      callIosSimulatorActionOr(
        pin,
        "findElement",
        { args },
        () => ipcRenderer.invoke(IPC.iosSimulatorFindElement, args),
      ),
    tapElement: (
      args: IosSimulatorTapElementArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<IosSimulatorElementActionResult> =>
      callIosSimulatorMutation(pin, "tapElement", args, IPC.iosSimulatorTapElement),
    fillElement: (
      args: IosSimulatorFillElementArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<IosSimulatorElementActionResult> =>
      callIosSimulatorMutation(pin, "fillElement", args, IPC.iosSimulatorFillElement),
    waitForElement: (
      args: IosSimulatorWaitForElementArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<IosSimulatorElementActionResult> =>
      callIosSimulatorMutation(pin, "waitForElement", args, IPC.iosSimulatorWaitForElement),
    assertVisible: async (
      args: IosSimulatorAssertVisibleArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<IosSimulatorElementActionResult> =>
      callIosSimulatorActionOr(
        pin,
        "assertVisible",
        { args },
        () => ipcRenderer.invoke(IPC.iosSimulatorAssertVisible, args),
      ),
    captureProofBundle: (
      args: IosSimulatorProofBundleArgs = {},
      pin?: OpenProjectBinding | null,
    ): Promise<IosSimulatorProofBundle> =>
      callIosSimulatorMutation(pin, "captureProofBundle", args, IPC.iosSimulatorCaptureProofBundle),
    /**
     * Turn a host-encoded stream URL into one this desktop can actually open.
     *
     * The URL names loopback on the machine that runs the simulator, so a
     * project bound to a remote Mac hands this window an address that resolves
     * to the wrong box — or to nothing. A remote binding therefore gets a TCP
     * forward and a rewritten host and port, exactly as a lane preview server
     * does. `rewriteUrlHostPort` parses the URL and serializes it again, so the
     * stream token in the query survives; the stream refuses a request without
     * it.
     *
     * Failures come back as a message instead of a rejection because the caller
     * renders them in a blocker card.
     */
    resolveStreamUrl: async (
      streamUrl: string | null,
      pin?: OpenProjectBinding | null,
    ): Promise<{ url: string | null; forwarded: boolean; error: string | null }> => {
      const text = (streamUrl ?? "").trim();
      if (!text) return { url: null, forwarded: false, error: null };
      try {
        const binding = pin ?? (await getProjectRuntimeBinding());
        if (binding?.kind !== "remote") {
          return { url: text, forwarded: false, error: null };
        }
        // A non-loopback URL already names a host both machines can reach, so
        // forwarding it would point the player at the wrong server.
        const parsed = parseLoopbackUrl(text);
        if (!parsed) return { url: text, forwarded: false, error: null };
        const forward = await ensureRemoteLoopbackForward(
          binding,
          parsed.port,
          `${binding.displayName}:ios-simulator:${parsed.port}`,
        );
        return {
          url: rewriteUrlHostPort(text, forward.localHost, forward.localPort),
          forwarded: true,
          error: null,
        };
      } catch (error) {
        return {
          url: null,
          forwarded: false,
          error: error instanceof Error ? error.message : String(error),
        };
      }
    },
    onEvent: subscribeIosSimulatorEvents,
  },
  /**
   * The lane's private macOS screen.
   *
   * Every method takes an optional runtime pin, because the display is a
   * property of the lane's host and not of this window: a Windows desktop
   * viewing a Mac-hosted lane drives the whole surface through the pinned
   * runtime. Nothing here is gated on this machine's platform — `getStatus`
   * answers everywhere and reports `supported: false` when the HOST cannot
   * host a display.
   */
  macDesktop: createMacDesktopBridge({
    callAction: callMacDesktopActionOr,
    invoke: (channel, args) => ipcRenderer.invoke(channel, args),
    resolveStreamUrl: resolveMacDesktopStreamUrl,
    setEscapeHotkey: (args) =>
      ipcRenderer.invoke(IPC.macDesktopSetEscapeHotkey, args) as Promise<{ armed: boolean }>,
    onEscapeHotkey: (cb) => {
      const listener = () => cb();
      ipcRenderer.on(IPC.macDesktopEscapeHotkeyPressed, listener);
      return () => ipcRenderer.removeListener(IPC.macDesktopEscapeHotkeyPressed, listener);
    },
    onEvent: subscribeMacDesktopEvents,
  }),
  /**
   * The lane's Android emulator. Every method takes an optional pin, because
   * the emulator belongs to the lane's machine and not to this window.
   * Nothing here is gated on this desktop's platform.
   */
  androidEmulator: createAndroidEmulatorBridge({
    callAction: callAndroidEmulatorActionOr,
    invoke: (channel, args) => ipcRenderer.invoke(channel, args),
    resolveStreamUrl: resolveAndroidEmulatorStreamUrl,
    onEvent: subscribeAndroidEmulatorEvents,
  }),
  /**
   * The ADE Cloud iPhone, drawn by an offscreen page in this app's main
   * process. Desktop-only: a browser has no `cloudPhoneView`, and its callers
   * fall back to a flat iframe (`useCloudPhoneFrames`).
   */
  cloudPhoneView: {
    open: (args) => ipcRenderer.invoke(IPC.cloudPhoneViewOpen, args),
    close: (args) => ipcRenderer.invoke(IPC.cloudPhoneViewClose, args),
    input: (args) => ipcRenderer.invoke(IPC.cloudPhoneViewInput, args),
    scroll: (args) => ipcRenderer.invoke(IPC.cloudPhoneViewScroll, args),
    key: (args) => ipcRenderer.invoke(IPC.cloudPhoneViewKey, args),
    home: (args) => ipcRenderer.invoke(IPC.cloudPhoneViewHome, args),
    setHidden: (args) => ipcRenderer.invoke(IPC.cloudPhoneViewSetHidden, args),
    onFrame: cloudPhoneViewFrameFanout,
    onState: cloudPhoneViewStateFanout,
  } satisfies CloudPhoneViewPreloadApi,
  appControl: {
    // Every call names its lane: App Control keeps one session per lane, and
    // a call with no lane (and no chat or session id) is refused.
    getStatus: async (
      args: AppControlLaneArgs = {},
      pin?: OpenProjectBinding | null,
    ): Promise<AppControlStatus> =>
      pin && !isBoundCopyPin(pin)
        ? callPinnedRuntimeAction<AppControlStatus>(
            pin,
            "app_control",
            "getStatus",
            { args },
          )
        : appControlStatusCache.get(boundReadCacheKey(args, pin), boundCopyCacheLoad(pin, "app_control", "getStatus", { args })),
    launch: async (
      args: AppControlLaunchArgs = {},
      pin?: OpenProjectBinding | null,
    ): Promise<AppControlSession> =>
      clearAround(
        () => appControlStatusCache.clear(),
        () =>
          callAppControlActionOr(pin, "launch", { args }, () =>
            ipcRenderer.invoke(IPC.appControlLaunch, args),
          ),
      ),
    launchInTerminal: async (
      args: AppControlLaunchArgs = {},
      pin?: OpenProjectBinding | null,
    ): Promise<AppControlSession> =>
      clearAround(
        () => appControlStatusCache.clear(),
        () =>
          callAppControlActionOr(
            pin,
            "launchInTerminal",
            { args },
            () => ipcRenderer.invoke(IPC.appControlLaunchInTerminal, args),
          ),
      ),
    connect: async (
      args: AppControlConnectArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<AppControlSession> =>
      clearAround(
        () => appControlStatusCache.clear(),
        () =>
          callAppControlActionOr(pin, "connect", { args }, () =>
            ipcRenderer.invoke(IPC.appControlConnect, args),
          ),
      ),
    stop: async (
      args: AppControlStopArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<{ ok: true; previousSession: AppControlSession | null }> =>
      clearAround(
        () => appControlStatusCache.clear(),
        () =>
          callAppControlActionOr(pin, "stop", { args }, () =>
            ipcRenderer.invoke(IPC.appControlStop, args),
          ),
      ),
    focusWindow: async (
      args: AppControlLaneArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<{ ok: true }> =>
      callAppControlActionOr(pin, "focusWindow", { args }, () =>
        ipcRenderer.invoke(IPC.appControlFocusWindow, args),
      ),
    minimizeWindow: async (
      args: AppControlLaneArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<{ ok: true }> =>
      callAppControlActionOr(pin, "minimizeWindow", { args }, () =>
        ipcRenderer.invoke(IPC.appControlMinimizeWindow, args),
      ),
    screenshot: async (
      args: AppControlLaneArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<AppControlScreenshot> =>
      callAppControlActionOr(pin, "screenshot", { args }, () =>
        ipcRenderer.invoke(IPC.appControlScreenshot, args),
      ),
    getSnapshot: async (
      args: AppControlSnapshotArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<AppControlSnapshot> =>
      callAppControlActionOr(pin, "getSnapshot", { args }, () =>
        ipcRenderer.invoke(IPC.appControlGetSnapshot, args),
      ),
    inspectPoint: async (
      args: AppControlInspectPointArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<AppControlInspectResult> =>
      callAppControlActionOr(pin, "inspectPoint", { args }, () =>
        ipcRenderer.invoke(IPC.appControlInspectPoint, args),
      ),
    selectPoint: async (
      args: AppControlInspectPointArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<AppControlSelectResult> =>
      callAppControlActionOr(pin, "selectPoint", { args }, () =>
        ipcRenderer.invoke(IPC.appControlSelectPoint, args),
      ),
    click: async (
      args: AppControlClickArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<{ ok: true }> =>
      callAppControlActionOr(pin, "click", { args }, () =>
        ipcRenderer.invoke(IPC.appControlClick, args),
      ),
    typeText: async (
      args: AppControlTypeTextArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<{ ok: true }> =>
      callAppControlActionOr(pin, "typeText", { args }, () =>
        ipcRenderer.invoke(IPC.appControlTypeText, args),
      ),
    scroll: async (
      args: AppControlScrollArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<{ ok: true }> =>
      callAppControlActionOr(pin, "scroll", { args }, () =>
        ipcRenderer.invoke(IPC.appControlScroll, args),
      ),
    dispatchKey: async (
      args: AppControlDispatchKeyArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<{ ok: true }> =>
      callAppControlActionOr(pin, "dispatchKey", { args }, () =>
        ipcRenderer.invoke(IPC.appControlDispatchKey, args),
      ),
    listTargets: async (
      args: AppControlLaneArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<AppControlTarget[]> =>
      callAppControlActionOr(pin, "listTargets", { args }, () =>
        ipcRenderer.invoke(IPC.appControlListTargets, args),
      ),
    attachToTarget: async (
      args: AppControlAttachToTargetArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<AppControlSession> =>
      clearAround(
        () => appControlStatusCache.clear(),
        () =>
          callAppControlActionOr(
            pin,
            "attachToTarget",
            { args },
            () => ipcRenderer.invoke(IPC.appControlAttachToTarget, args),
          ),
      ),
    // Recording: the same contract as Mac Desktop's (cap, idle cut, caption
    // files it as proof). macOS records the app's window; Windows and Linux
    // encode the screencast in this desktop app.
    startRecording: async (
      args: AppControlRecordStartArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<AppControlRecordingStatus> =>
      callAppControlActionOr(pin, "startRecording", { args }, () =>
        ipcRenderer.invoke(IPC.appControlStartRecording, args),
      ),
    stopRecording: async (
      args: AppControlRecordStopArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<AppControlRecordingStatus> =>
      callAppControlActionOr(pin, "stopRecording", { args }, () =>
        ipcRenderer.invoke(IPC.appControlStopRecording, args),
      ),
    getRecordingStatus: async (
      args: AppControlRecordingStatusArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<AppControlRecordingStatus> =>
      callAppControlActionOr(pin, "getRecordingStatus", { args }, () =>
        ipcRenderer.invoke(IPC.appControlGetRecordingStatus, args),
      ),
    // The lane's current picture for a viewer that just mounted: the newest
    // frame, or one fresh capture when a still app has painted none.
    getLatestFrame: async (
      args: AppControlRecordingStatusArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<AppControlScreencastFrame | null> =>
      callAppControlActionOr(pin, "getLatestFrame", { args }, () =>
        ipcRenderer.invoke(IPC.appControlGetLatestFrame, args),
      ),
    // Frames reach this window only for lanes a showing viewer holds.
    holdFrames: (laneId?: string | null, pin?: OpenProjectBinding | null): (() => void) =>
      holdAppControlFrames(laneId, pin),
    // One still of the lane's app, filed as proof.
    captureProof: async (
      args: AppControlCaptureProofArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<AppControlCaptureProofResult> =>
      callAppControlActionOr(pin, "captureProof", { args }, () =>
        ipcRenderer.invoke(IPC.appControlCaptureProof, args),
      ),
    // Agent action model, read side only. The panel shows what an agent did —
    // it never drives `agentClick`/`agentFill`/… from here, so those stay off
    // `window.ade` and remain reachable only through the action registry.
    //
    // None of the five has an `IPC.appControl*` channel: they were added to the
    // App Control service for the runtime action domain, which is how the
    // desktop reaches App Control whenever a project is open. With no project
    // runtime bound there is nothing to fall back to, so say that plainly
    // instead of invoking a channel that does not exist.
    listDrivers: async (
      args: AppControlLaneArgs = {},
      pin?: OpenProjectBinding | null,
    ): Promise<AppControlDriversResult> =>
      callAppControlActionOr(pin, "listDrivers", { args }, () =>
        appControlNeedsProjectRuntime("listDrivers"),
      ),
    observe: async (
      args: AppControlObservationArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<AppControlObservation> =>
      // Not a read: `observe` writes an observation record under
      // `.ade/cache/app-control-observations/`, prunes older ones, and bumps
      // `session.lastObservationId`. Callers must drive it from an explicit
      // user action, never a timer.
      clearAround(
        () => appControlStatusCache.clear(),
        () =>
          callAppControlActionOr(pin, "observe", { args }, () =>
            appControlNeedsProjectRuntime("observe"),
          ),
      ),
    getTrace: async (
      args: AppControlTraceArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<AppControlTraceResult> =>
      callAppControlActionOr(pin, "getTrace", { args }, () =>
        appControlNeedsProjectRuntime("getTrace"),
      ),
    windows: async (
      args: AppControlSessionTargetArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<AppControlWindowsResult> =>
      callAppControlActionOr(pin, "windows", { args }, () =>
        appControlNeedsProjectRuntime("windows"),
      ),
    switchWindow: async (
      args: AppControlSwitchWindowArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<AppControlWindowsResult> =>
      // Re-attaches CDP, restarts the screencast and clears the action trace,
      // exactly like `attachToTarget` — so it invalidates the status cache too.
      clearAround(
        () => appControlStatusCache.clear(),
        () =>
          callAppControlActionOr(pin, "switchWindow", { args }, () =>
            appControlNeedsProjectRuntime("switchWindow"),
          ),
      ),
    onEvent: subscribeAppControlEvents,
  },
  /**
   * Browser actions are local IPC, scoped by the `projectRoot` in their args.
   *
   * The browser is a `WebContentsView` owned by THIS desktop's main process, so
   * unlike the simulator or App Control there is no browser on the pinned machine
   * to drive. The pin only localizes URLs: on a remote pin a loopback URL is
   * rewritten onto a port forward (`withLocalizedBrowserUrl`), and
   * `acknowledgeRemoteRequest` deliberately answers the pinned daemon. A local pin
   * must not go through that checkout's runtime: the runtime tags calls with the
   * caller's chat and lane, and this window — a person's client with no chat
   * identity — must act on the tab it shows, not on another binding's. Methods keep their `pin`
   * parameter so every call site stays uniform.
   */
  builtInBrowser: {
    getStatus: async (
      args: BuiltInBrowserProjectScopeArgs = {},
      _pin?: OpenProjectBinding | null,
    ): Promise<BuiltInBrowserStatus> =>
      builtInBrowserStatusCache.get(serializeIpcCacheArgs(args)),
    // Seed-only, and deliberately separate from `getStatus`: the badge is
    // mounted by every session card and the chat header, and `getStatus` is the
    // creating resolver that restores and re-loads every persisted tab. Not
    // cached — it is asked once per shared subscription, not per badge.
    getAgentPresence: async (): Promise<BuiltInBrowserAgentPresence[]> =>
      ipcRenderer.invoke(IPC.builtInBrowserGetAgentPresence),
    requestOriginAccess: async (
      args: BuiltInBrowserRequestOriginAccessArgs = {},
      _pin?: OpenProjectBinding | null,
    ): Promise<BuiltInBrowserOriginAccessResult> =>
      clearAround(
        () => builtInBrowserStatusCache.clear(),
        () => ipcRenderer.invoke(IPC.builtInBrowserRequestOriginAccess, args),
      ),
    getProfileDiagnostics: async (): Promise<BuiltInBrowserProfileDiagnostics> =>
      ipcRenderer.invoke(IPC.builtInBrowserGetProfileDiagnostics),
    listPermissions: async (): Promise<BuiltInBrowserPermissionsResult> =>
      ipcRenderer.invoke(IPC.builtInBrowserListPermissions),
    clearPermissions: async (
      args: BuiltInBrowserClearPermissionsArgs = {},
    ): Promise<BuiltInBrowserClearPermissionsResult> =>
      ipcRenderer.invoke(IPC.builtInBrowserClearPermissions, args),
    // Trusting a local HTTPS certificate is the person's answer: human-only,
    // no `pin` overload, and the browser it trusts is this desktop's.
    trustCertificate: async (args: BuiltInBrowserTrustCertificateArgs): Promise<BuiltInBrowserStatus> =>
      clearAround(
        () => builtInBrowserStatusCache.clear(),
        () => ipcRenderer.invoke(IPC.builtInBrowserTrustCertificate, args),
      ),
    listTrustedCertificates: async (): Promise<BuiltInBrowserTrustedCertificatesResult> =>
      ipcRenderer.invoke(IPC.builtInBrowserListTrustedCertificates),
    revokeTrustedCertificates: async (
      args: BuiltInBrowserRevokeCertificatesArgs = {},
    ): Promise<BuiltInBrowserTrustedCertificatesResult> =>
      ipcRenderer.invoke(IPC.builtInBrowserRevokeTrustedCertificates, args),
    // Machine-wide browser settings (tab limit, download folder, standing
    // permission grants). Human-only, like agentAccess: no `pin` overload.
    browserSettings: {
      get: async (): Promise<BuiltInBrowserSettings> =>
        ipcRenderer.invoke(IPC.builtInBrowserSettingsGet),
      set: async (patch: BuiltInBrowserSettingsPatch): Promise<BuiltInBrowserSettings> =>
        ipcRenderer.invoke(IPC.builtInBrowserSettingsSet, patch),
      onChange: (cb: (settings: BuiltInBrowserSettings) => void): (() => void) => {
        const listener = (_event: unknown, settings: BuiltInBrowserSettings) => cb(settings);
        ipcRenderer.on(IPC.builtInBrowserSettingsEvent, listener);
        return () => ipcRenderer.removeListener(IPC.builtInBrowserSettingsEvent, listener);
      },
    },
    // "Agents can use the ADE browser". Machine-local and human-only: no `pin`
    // overload, because the answer belongs to the person at this machine.
    agentAccess: {
      get: async (): Promise<BuiltInBrowserAgentAccessSnapshot> =>
        ipcRenderer.invoke(IPC.builtInBrowserAgentAccessGet),
      setEnabled: async (enabled: boolean): Promise<BuiltInBrowserAgentAccessSnapshot> =>
        ipcRenderer.invoke(IPC.builtInBrowserAgentAccessSetEnabled, { enabled }),
      setMode: async (mode: BuiltInBrowserAgentAccessMode): Promise<BuiltInBrowserAgentAccessSnapshot> =>
        ipcRenderer.invoke(IPC.builtInBrowserAgentAccessSetMode, { mode }),
      answer: async (
        promptId: string,
        answer: BuiltInBrowserAgentAccessAnswer,
      ): Promise<BuiltInBrowserAgentAccessSnapshot> =>
        ipcRenderer.invoke(IPC.builtInBrowserAgentAccessAnswer, { promptId, answer }),
      revoke: async (args: BuiltInBrowserAgentAccessRevokeArgs): Promise<BuiltInBrowserAgentAccessSnapshot> =>
        ipcRenderer.invoke(IPC.builtInBrowserAgentAccessRevoke, args),
      onChange: builtInBrowserAgentAccessEventFanout,
    },
    // Human-only, like `getProfileDiagnostics` / `listPermissions` above: no
    // `pin` overload, so there is no path from a pinned runtime action — and
    // therefore from an agent — into someone's cookie jar.
    loginImport: {
      capabilities: async (): Promise<BrowserLoginImportCapabilities> =>
        ipcRenderer.invoke(IPC.builtInBrowserLoginImportCapabilities),
      listSources: async (): Promise<BrowserLoginImportListSourcesResult> =>
        ipcRenderer.invoke(IPC.builtInBrowserLoginImportListSources),
      listDomains: async (
        args: BrowserLoginImportListDomainsArgs,
      ): Promise<BrowserLoginImportListDomainsResult> =>
        ipcRenderer.invoke(IPC.builtInBrowserLoginImportListDomains, args),
      import: async (args: BrowserLoginImportArgs): Promise<BrowserLoginImportResult> =>
        ipcRenderer.invoke(IPC.builtInBrowserLoginImportImport, args),
    },
    showPanel: async (
      args: BuiltInBrowserOpenPanelArgs = {},
      pin?: OpenProjectBinding | null,
    ): Promise<BuiltInBrowserStatus> =>
      clearAround(
        () => builtInBrowserStatusCache.clear(),
        async () => ipcRenderer.invoke(
          IPC.builtInBrowserShowPanel,
          await withLocalizedBrowserUrl(pin, args),
        ),
      ),
    setBounds: async (
      args: BuiltInBrowserBoundsArgs,
      _pin?: OpenProjectBinding | null,
    ): Promise<BuiltInBrowserStatus> =>
      clearAround(
        () => builtInBrowserStatusCache.clear(),
        () => ipcRenderer.invoke(IPC.builtInBrowserSetBounds, args),
      ),
    /**
     * Resolve what a loopback URL means for a chat pinned to another machine,
     * without navigating. The panel calls this so its URL bar can keep showing
     * the REMOTE origin the human asked for while the view loads the forward.
     */
    localizeRemoteUrl: async (
      args: { url: string },
      pin?: OpenProjectBinding | null,
    ): Promise<LocalizedRemoteUrl> =>
      pin?.kind === "remote"
        ? localizeRemoteLoopbackUrl(pin, args.url)
        : { url: (args.url ?? "").trim(), forward: null },
    /**
     * The tunnel a tab already on one of this window's forwards is showing,
     * so a panel that remounted can show the remote address again. Null for
     * any other address. Makes no forward and loads nothing.
     */
    describeOwnForward: async (
      args: { url: string },
      pin?: OpenProjectBinding | null,
    ): Promise<RemoteLoopbackTunnel | null> =>
      pin?.kind === "remote" ? describeOwnRemoteLoopbackForward(pin, args.url) : null,
    /**
     * Tell the machine that asked for a browser open that this desktop took it.
     * Deliberately routed to the PINNED runtime — the daemon waiting on the ack
     * is the one that emitted `built_in_browser_remote_request`.
     */
    acknowledgeRemoteRequest: async (
      args: BuiltInBrowserRemoteRequestAck,
      pin?: OpenProjectBinding | null,
    ): Promise<{ ok: boolean }> =>
      pin
        ? callPinnedRuntimeAction<{ ok: boolean }>(
            pin,
            "built_in_browser",
            "acknowledgeRemoteRequest",
            { args },
          )
        : { ok: false },
    navigate: async (
      args: BuiltInBrowserNavigateArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<BuiltInBrowserStatus> =>
      clearAround(
        () => builtInBrowserStatusCache.clear(),
        async () => ipcRenderer.invoke(
          IPC.builtInBrowserNavigate,
          await withLocalizedBrowserUrl(pin, args),
        ),
      ),
    createTab: async (
      args: BuiltInBrowserCreateTabArgs = {},
      pin?: OpenProjectBinding | null,
    ): Promise<BuiltInBrowserStatus> =>
      clearAround(
        () => builtInBrowserStatusCache.clear(),
        async () => ipcRenderer.invoke(
          IPC.builtInBrowserCreateTab,
          await withLocalizedBrowserUrl(pin, args),
        ),
      ),
    switchTab: async (
      args: BuiltInBrowserTabArgs,
      _pin?: OpenProjectBinding | null,
    ): Promise<BuiltInBrowserStatus> =>
      clearAround(
        () => builtInBrowserStatusCache.clear(),
        () => ipcRenderer.invoke(IPC.builtInBrowserSwitchTab, args),
      ),
    // Local IPC only: the tab is this desktop's own, and reassigning it is the
    // person's move, never the bridge's.
    // Local IPC only: keeping a tab is the person's word, never an agent's.
    keepTab: async (args: BuiltInBrowserTabArgs): Promise<BuiltInBrowserStatus> =>
      clearAround(
        () => builtInBrowserStatusCache.clear(),
        () => ipcRenderer.invoke(IPC.builtInBrowserKeepTab, args),
      ),
    handTabToChat: async (args: BuiltInBrowserTabArgs): Promise<BuiltInBrowserStatus> =>
      clearAround(
        () => builtInBrowserStatusCache.clear(),
        () => ipcRenderer.invoke(IPC.builtInBrowserHandTabToChat, args),
      ),
    closeTab: async (
      args: BuiltInBrowserTabArgs,
      _pin?: OpenProjectBinding | null,
    ): Promise<BuiltInBrowserStatus> =>
      clearAround(
        () => builtInBrowserStatusCache.clear(),
        () => ipcRenderer.invoke(IPC.builtInBrowserCloseTab, args),
      ),
    // The Messages integration on this Mac (never another machine's).
    messagesIntegrationStatus: (): Promise<MessagesIntegrationStatus> =>
      ipcRenderer.invoke(IPC.messagesIntegrationStatus, {}),
    messagesIntegrationSet: (next: Partial<MessagesIntegrationSettings>): Promise<MessagesIntegrationStatus> =>
      ipcRenderer.invoke(IPC.messagesIntegrationSet, next),
    // Passwords for the person: the tab is always on this computer.
    savedLoginsForTab: (args: { tabId: string }): Promise<Array<{ id: string; username: string | null; sites: string[] }>> =>
      ipcRenderer.invoke(IPC.builtInBrowserSavedLogins, args),
    fillSavedLogin: (args: { tabId: string; itemId: string }): Promise<{ filled: string[] }> =>
      ipcRenderer.invoke(IPC.builtInBrowserFillSavedLogin, args),
    loginOfferForTab: (args: { tabId: string }): Promise<BuiltInBrowserSaveLoginOffer | null> =>
      ipcRenderer.invoke(IPC.builtInBrowserLoginOffer, args),
    acceptLoginOffer: (args: { offerId: string }): Promise<{ saved: boolean }> =>
      ipcRenderer.invoke(IPC.builtInBrowserAcceptLoginOffer, args),
    dismissLoginOffer: (args: { offerId: string }): Promise<null> =>
      ipcRenderer.invoke(IPC.builtInBrowserDismissLoginOffer, args),
    reload: async (
      args: BuiltInBrowserTabTargetArgs = {},
      _pin?: OpenProjectBinding | null,
    ): Promise<BuiltInBrowserStatus> =>
      clearAround(
        () => builtInBrowserStatusCache.clear(),
        () => ipcRenderer.invoke(IPC.builtInBrowserReload, args),
      ),
    goBack: async (
      args: BuiltInBrowserTabTargetArgs = {},
      _pin?: OpenProjectBinding | null,
    ): Promise<BuiltInBrowserStatus> =>
      clearAround(
        () => builtInBrowserStatusCache.clear(),
        () => ipcRenderer.invoke(IPC.builtInBrowserGoBack, args),
      ),
    goForward: async (
      args: BuiltInBrowserTabTargetArgs = {},
      _pin?: OpenProjectBinding | null,
    ): Promise<BuiltInBrowserStatus> =>
      clearAround(
        () => builtInBrowserStatusCache.clear(),
        () => ipcRenderer.invoke(IPC.builtInBrowserGoForward, args),
      ),
    stop: async (
      args: BuiltInBrowserTabTargetArgs = {},
      _pin?: OpenProjectBinding | null,
    ): Promise<BuiltInBrowserStatus> =>
      clearAround(
        () => builtInBrowserStatusCache.clear(),
        () => ipcRenderer.invoke(IPC.builtInBrowserStop, args),
      ),
    startInspect: async (
      args: BuiltInBrowserProjectScopeArgs = {},
      _pin?: OpenProjectBinding | null,
    ): Promise<BuiltInBrowserStatus> =>
      clearAround(
        () => builtInBrowserStatusCache.clear(),
        () => ipcRenderer.invoke(IPC.builtInBrowserStartInspect, args),
      ),
    stopInspect: async (
      args: BuiltInBrowserProjectScopeArgs = {},
      _pin?: OpenProjectBinding | null,
    ): Promise<BuiltInBrowserStatus> =>
      clearAround(
        () => builtInBrowserStatusCache.clear(),
        () => ipcRenderer.invoke(IPC.builtInBrowserStopInspect, args),
      ),
    captureScreenshot: async (
      args: BuiltInBrowserTabTargetArgs = {},
      _pin?: OpenProjectBinding | null,
    ): Promise<BuiltInBrowserScreenshotResult> =>
      ipcRenderer.invoke(IPC.builtInBrowserCaptureScreenshot, args),
    selectPoint: async (
      args: BuiltInBrowserSelectPointArgs,
      _pin?: OpenProjectBinding | null,
    ): Promise<BuiltInBrowserSelectResult> =>
      ipcRenderer.invoke(IPC.builtInBrowserSelectPoint, args),
    selectCurrent: async (
      args: BuiltInBrowserProjectScopeArgs = {},
      _pin?: OpenProjectBinding | null,
    ): Promise<BuiltInBrowserSelectResult> =>
      ipcRenderer.invoke(IPC.builtInBrowserSelectCurrent, args),
    clearSelection: async (
      args: BuiltInBrowserProjectScopeArgs = {},
      _pin?: OpenProjectBinding | null,
    ): Promise<{ ok: true }> =>
      clearAround(
        () => builtInBrowserStatusCache.clear(),
        () => ipcRenderer.invoke(IPC.builtInBrowserClearSelection, args),
      ),
    /**
     * Human hand-back. Local IPC like every other browser call: the handed-off
     * tab is this Electron process's own `WebContentsView`, and the agent-facing
     * gate is unaffected because agents never reach this preload surface.
     */
    endHandoff: async (
      args: BuiltInBrowserEndHandoffArgs = {},
      _pin?: OpenProjectBinding | null,
    ): Promise<BuiltInBrowserHandoffResult> =>
      clearAround(
        () => builtInBrowserStatusCache.clear(),
        () => ipcRenderer.invoke(IPC.builtInBrowserEndHandoff, args),
      ),
    setEmulation: async (
      args: BuiltInBrowserSetEmulationArgs = {},
      _pin?: OpenProjectBinding | null,
    ): Promise<BuiltInBrowserEmulationResult> =>
      clearAround(
        () => builtInBrowserStatusCache.clear(),
        () => ipcRenderer.invoke(IPC.builtInBrowserSetEmulation, args),
      ),
    setZoom: async (
      args: BuiltInBrowserSetZoomArgs = {},
      _pin?: OpenProjectBinding | null,
    ): Promise<BuiltInBrowserZoomResult> =>
      clearAround(
        () => builtInBrowserStatusCache.clear(),
        () => ipcRenderer.invoke(IPC.builtInBrowserSetZoom, args),
      ),
    /**
     * Dev servers for the launchpad chips, from the machine that runs the lane.
     *
     * The runtime that hosts the lane's terminals and agents knows its servers;
     * this window's own registry only knows terminals this Electron process
     * runs. A lane on another machine reads only that machine's list. Its
     * `localhost` is not this computer's.
     */
    getDevServers: async (
      args: DevServersArgs = {},
      pin?: OpenProjectBinding | null,
    ): Promise<DevServersResult> => listDevServersForPin(args, pin),
    findInPage: async (
      args: BuiltInBrowserFindInPageArgs,
      _pin?: OpenProjectBinding | null,
    ): Promise<BuiltInBrowserFindInPageResult> =>
      ipcRenderer.invoke(IPC.builtInBrowserFindInPage, args),
    stopFindInPage: async (
      args: BuiltInBrowserStopFindInPageArgs = {},
      _pin?: OpenProjectBinding | null,
    ): Promise<BuiltInBrowserStopFindInPageResult> =>
      ipcRenderer.invoke(IPC.builtInBrowserStopFindInPage, args),
    /*
      Deliberately never pin-routed, both of these.

      `focusHost` moves the OS keyboard focus between two WebContents of THIS
      Electron process; a daemon round trip cannot reach either. `claimRemoteRequest`
      arbitrates between the windows of this desktop, so asking the remote runtime
      which of them wins would be asking the wrong computer.
    */
    focusHost: async (): Promise<{ focused: boolean }> =>
      ipcRenderer.invoke(IPC.builtInBrowserFocusHost),
    claimRemoteRequest: async (args: { requestId: string }): Promise<{ claimed: boolean }> =>
      ipcRenderer.invoke(IPC.builtInBrowserClaimRemoteRequest, args),
    /**
     * Run a browser command an agent on another machine sent to this desktop.
     * Never pin-routed: the browser it runs in is this desktop's own. The
     * answer goes back with `replyRemoteCall`, which IS pin-routed.
     */
    runRemoteAgentCall: async (
      args: { method: string; input: Record<string, unknown> },
    ): Promise<BuiltInBrowserRemoteAgentCallOutcome> =>
      clearAround(
        () => builtInBrowserStatusCache.clear(),
        () => ipcRenderer.invoke(IPC.builtInBrowserRunRemoteAgentCall, args),
      ),
    /**
     * Tell the machine whose agent sent a browser command that this desktop
     * took it, and later how it went. Routed to the PINNED runtime: the daemon
     * waiting on the reply is the one that emitted the command.
     */
    replyRemoteCall: async (
      args: BuiltInBrowserRemoteCallReply,
      pin?: OpenProjectBinding | null,
    ): Promise<{ ok: boolean }> =>
      pin
        ? callPinnedRuntimeAction<{ ok: boolean }>(
            pin,
            "built_in_browser",
            "replyRemoteCall",
            { args },
          )
        : { ok: false },
    setDevTools: async (
      args: BuiltInBrowserSetDevToolsArgs,
      _pin?: OpenProjectBinding | null,
    ): Promise<BuiltInBrowserDevToolsResult> =>
      clearAround(
        () => builtInBrowserStatusCache.clear(),
        () => ipcRenderer.invoke(IPC.builtInBrowserSetDevTools, args),
      ),
    setNetworkLogging: async (
      args: BuiltInBrowserSetNetworkLoggingArgs,
      _pin?: OpenProjectBinding | null,
    ): Promise<BuiltInBrowserNetworkLoggingResult> =>
      clearAround(
        () => builtInBrowserStatusCache.clear(),
        () => ipcRenderer.invoke(IPC.builtInBrowserSetNetworkLogging, args),
      ),
    getNetworkLog: async (
      args: BuiltInBrowserNetworkLogArgs = {},
      _pin?: OpenProjectBinding | null,
    ): Promise<BuiltInBrowserNetworkLogResult> =>
      ipcRenderer.invoke(IPC.builtInBrowserGetNetworkLog, args),
    exportHar: async (
      args: BuiltInBrowserExportHarArgs = {},
      _pin?: OpenProjectBinding | null,
    ): Promise<BuiltInBrowserExportHarResult> =>
      ipcRenderer.invoke(IPC.builtInBrowserExportHar, args),
    startRecording: async (
      args: BuiltInBrowserStartRecordingArgs = {},
      _pin?: OpenProjectBinding | null,
    ): Promise<BuiltInBrowserStartRecordingResult> =>
      clearAround(
        () => builtInBrowserStatusCache.clear(),
        () => ipcRenderer.invoke(IPC.builtInBrowserStartRecording, args),
      ),
    stopRecording: async (
      args: BuiltInBrowserStopRecordingArgs = {},
      _pin?: OpenProjectBinding | null,
    ): Promise<BuiltInBrowserStopRecordingResult> =>
      clearAround(
        () => builtInBrowserStatusCache.clear(),
        () => ipcRenderer.invoke(IPC.builtInBrowserStopRecording, args),
      ),
    /**
     * Live thumbnail frames for a tab, for surfaces that are not the browser
     * panel. Deliberately local-only — no `callPinnedRuntimeAction` branch:
     * the WebContentsView being previewed lives in THIS window's main process,
     * and there is no agent tool behind this, so a pinned machine has nothing
     * to answer with. Callers must pair start/stop; the service refcounts.
     */
    startPreviewStream: async (
      args: BuiltInBrowserStartPreviewStreamArgs = {},
    ): Promise<BuiltInBrowserPreviewStreamResult> => {
      // Narrow rather than cast: in runtime-backed mode a missing handler
      // resolves to something without `tabId`, and dereferencing it inside the
      // preload throws a TypeError the caller cannot see or handle.
      const raw: unknown = await ipcRenderer.invoke(IPC.builtInBrowserStartPreviewStream, args);
      if (!isRecord(raw) || typeof raw.tabId !== "string") {
        throw new Error("Built-in browser preview stream is unavailable in this window.");
      }
      const result = raw as unknown as BuiltInBrowserPreviewStreamResult;
      trackBuiltInBrowserPreviewStream(result.tabId, args);
      return result;
    },
    stopPreviewStream: async (
      args: BuiltInBrowserStopPreviewStreamArgs = {},
    ): Promise<BuiltInBrowserPreviewStreamResult> => {
      const raw: unknown = await ipcRenderer.invoke(IPC.builtInBrowserStopPreviewStream, args);
      if (!isRecord(raw) || typeof raw.tabId !== "string") {
        throw new Error("Built-in browser preview stream is unavailable in this window.");
      }
      const result = raw as unknown as BuiltInBrowserPreviewStreamResult;
      untrackBuiltInBrowserPreviewStream(result.tabId);
      return result;
    },
    onEvent: subscribeBuiltInBrowserEvents,
    onRemoteRequest: subscribeBuiltInBrowserRemoteRequests,
    onRemoteCall: subscribeBuiltInBrowserRemoteCalls,
  },
  // Work copies on a machine for chats on other machines (Settings › Machines).
  // Pinned to that machine's project; nothing runs without a runtime.
  remoteWork: {
    list: async (pin?: OpenProjectBinding | null): Promise<RemoteWorkCopyListing[]> =>
      callPinnedOrBoundRuntimeActionOr<RemoteWorkCopyListing[]>(pin, "remote_work", "list", {}, async () => []),
    delete: async (
      args: { owner: string; projectId?: string | null; keepUnsynced?: boolean },
      pin?: OpenProjectBinding | null,
    ): Promise<{ deleted: boolean; keptReason?: string }> =>
      callPinnedOrBoundRuntimeActionOr<{ deleted: boolean; keptReason?: string }>(pin, "remote_work", "delete", { args }, async () => {
        throw new Error("This window has no runtime to delete the work copy on.");
      }),
  },
  // A machine's load and capabilities (Settings › Machines, "Least loaded"),
  // read by that machine's brain through its pin. Null without a runtime.
  machineStats: {
    get: async (pin?: OpenProjectBinding | null): Promise<MachineStats | null> =>
      callPinnedOrBoundRuntimeActionOr<MachineStats | null>(pin, "machine_stats", "get", {}, async () => null),
    // The early memory-stress warning (chat headers, Service status). Null without a runtime.
    getMemoryPressure: async (pin?: OpenProjectBinding | null): Promise<MachineMemoryPressure | null> =>
      callPinnedOrBoundRuntimeActionOr<MachineMemoryPressure | null>(pin, "machine_stats", "getMemoryPressure", {}, async () => null),
    listMemoryHogs: async (args: { limit?: number } = {}, pin?: OpenProjectBinding | null): Promise<MachineMemoryHogs> =>
      callPinnedOrBoundRuntimeActionOr<MachineMemoryHogs>(pin, "machine_stats", "listMemoryHogs", { args }, async () => {
        throw new Error("This window has no runtime to read the machine's processes.");
      }),
    // Person-only on the brain; the renderer confirms first.
    stopProcessGroup: async (args: StopProcessGroupArgs, pin?: OpenProjectBinding | null): Promise<StopProcessGroupResult> =>
      callPinnedOrBoundRuntimeActionOr<StopProcessGroupResult>(pin, "machine_stats", "stopProcessGroup", { args }, async () => {
        throw new Error("This window has no runtime to close the app on.");
      }),
  },
  terminal: {
    list: async (
      args: ChatTerminalListArgs = {},
      pin?: OpenProjectBinding | null,
    ): Promise<ChatTerminalSession[]> =>
      callPinnedOrBoundRuntimeActionOr<ChatTerminalSession[]>(
        pin,
        "terminal",
        "list",
        { args },
        () => ipcRenderer.invoke(IPC.terminalList, args),
      ),
    read: async (
      args: ChatTerminalReadArgs = {},
      pin?: OpenProjectBinding | null,
    ): Promise<ChatTerminalReadResult> =>
      callPinnedOrBoundRuntimeActionOr<ChatTerminalReadResult>(
        pin,
        "terminal",
        "read",
        { args },
        () => ipcRenderer.invoke(IPC.terminalRead, args),
      ),
    preview: async (
      args: ChatTerminalPreviewArgs = {},
      pin?: OpenProjectBinding | null,
    ): Promise<ChatTerminalPreviewResult> =>
      callPinnedOrBoundRuntimeActionOr<ChatTerminalPreviewResult>(
        pin,
        "terminal",
        "preview",
        { args },
        () => ipcRenderer.invoke(IPC.terminalPreview, args),
      ),
    write: async (
      args: ChatTerminalWriteArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<{ ok: true }> =>
      callPinnedOrBoundRuntimeActionOr<{ ok: true }>(
        pin,
        "terminal",
        "write",
        { args },
        () => ipcRenderer.invoke(IPC.terminalWrite, args),
      ),
    signal: async (
      args: ChatTerminalSignalArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<{ ok: true }> =>
      callPinnedOrBoundRuntimeActionOr<{ ok: true }>(
        pin,
        "terminal",
        "signal",
        { args },
        () => ipcRenderer.invoke(IPC.terminalSignal, args),
      ),
    activeForChat: async (
      args: ChatTerminalActiveForChatArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<ChatTerminalSession | null> =>
      callPinnedOrBoundRuntimeActionOr<ChatTerminalSession | null>(
        pin,
        "terminal",
        "activeForChat",
        { args },
        () => ipcRenderer.invoke(IPC.terminalActiveForChat, args),
      ),
    reattachChatCli: async (
      args: ChatTerminalReattachArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<ChatTerminalReattachResult> =>
      callPinnedOrBoundRuntimeActionOr<ChatTerminalReattachResult>(
        pin,
        "terminal",
        "reattachChatCli",
        { args },
        () => ipcRenderer.invoke(IPC.terminalReattachChatCli, args),
      ),
    /**
     * A chat's terminal watches. The pin is the CHAT's machine: the watch runs
     * on the brain that runs the chat, and only sees terminals there.
     */
    watch: async (
      args: TerminalWatchArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<TerminalWatchResult> =>
      callPinnedOrBoundRuntimeActionOr<TerminalWatchResult>(
        pin,
        "terminal",
        "watch",
        { args },
        () => ipcRenderer.invoke(IPC.terminalWatch, args),
      ),
    unwatch: async (
      args: TerminalUnwatchArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<TerminalUnwatchResult> =>
      callPinnedOrBoundRuntimeActionOr<TerminalUnwatchResult>(
        pin,
        "terminal",
        "unwatch",
        { args },
        () => ipcRenderer.invoke(IPC.terminalUnwatch, args),
      ),
    listWatches: async (
      args: TerminalListWatchesArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<TerminalWatchSummary[]> =>
      callPinnedOrBoundRuntimeActionOr<TerminalWatchSummary[]>(
        pin,
        "terminal",
        "listWatches",
        { args },
        () => ipcRenderer.invoke(IPC.terminalListWatches, args),
      ),
  },
  localhost: {
    /**
     * Is a server up on `port`? With a pin (or a window bound to another
     * machine), the question is asked on that machine: a chat there that
     * printed `localhost:4180` means its own port 4180.
     */
    probePort: async (port: number, pin?: OpenProjectBinding | null): Promise<boolean> => {
      if (await resolveRemoteBindingForPin(pin)) {
        try {
          return Boolean(await callPinnedOrBoundRuntimeActionOr<boolean>(
            pin,
            "work_tools",
            "probePort",
            { args: { port } },
            async () => false,
          ));
        } catch {
          return false;
        }
      }
      return ipcRenderer.invoke(IPC.localhostProbePort, { port });
    },
  },
  // Universal search is daemon-only by design: it always routes through the
  // ADE runtime action bridge (never an in-process IPC fallback) so packaged
  // and remote-bound windows behave identically.
  search: {
    query: async (args: SearchQueryArgs, pin?: OpenProjectBinding | null): Promise<SearchQueryResult> => {
      const outcome = await callPinnedOrBoundRuntimeActionIfBound<SearchQueryResult>(pin, "search", "query", { args });
      if (outcome.handled && outcome.result) return outcome.result;
      return { results: [], totalByKind: {}, nextCursor: null };
    },
    indexStatus: async (pin?: OpenProjectBinding | null): Promise<SearchIndexStatus | null> => {
      const outcome = await callPinnedOrBoundRuntimeActionIfBound<SearchIndexStatus>(pin, "search", "indexStatus", {});
      return outcome.handled ? outcome.result ?? null : null;
    },
    rebuildIndex: async (pin?: OpenProjectBinding | null): Promise<SearchRebuildResult> => {
      const outcome = await callPinnedOrBoundRuntimeActionIfBound<SearchRebuildResult>(pin, "search", "rebuildIndex", {});
      if (outcome.handled && outcome.result) return outcome.result;
      return { started: false };
    },
  },
  externalSessions: {
    list: async (
      args: ExternalSessionListArgs = {},
      pin?: OpenProjectBinding | null,
    ): Promise<ExternalSessionSummary[]> => {
      if (pin) {
        return callPinnedRuntimeAction<ExternalSessionSummary[]>(pin, "external-sessions", "list", {
          args: { ...args },
        });
      }
      const runtime = await callProjectRuntimeActionIfBound<ExternalSessionSummary[]>(
        "external-sessions",
        "list",
        { args: { ...args } },
      );
      return runtime.handled
        ? runtime.result ?? []
        : ipcRenderer.invoke(IPC.externalSessionsList, args);
    },
    import: async (
      args: ExternalSessionImportArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<ExternalSessionImportResult> => {
      if (pin) {
        return callPinnedRuntimeAction<ExternalSessionImportResult>(pin, "external-sessions", "import", {
          args: { ...args },
        });
      }
      const runtime = await callProjectRuntimeActionIfBound<ExternalSessionImportResult>(
        "external-sessions",
        "import",
        { args: { ...args } },
      );
      return runtime.handled
        ? runtime.result
        : ipcRenderer.invoke(IPC.externalSessionsImport, args);
    },
    getDetail: async (
      args: ExternalSessionDetailArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<ExternalSessionDetail> => {
      if (pin) {
        return callPinnedRuntimeAction<ExternalSessionDetail>(pin, "external-sessions", "getDetail", {
          args: { ...args },
        });
      }
      const runtime = await callProjectRuntimeActionIfBound<ExternalSessionDetail>(
        "external-sessions",
        "getDetail",
        { args: { ...args } },
      );
      return runtime.handled
        ? runtime.result
        : ipcRenderer.invoke(IPC.externalSessionsGetDetail, args);
    },
    // Unlike `list`/`import`/`getDetail`, the watch pair never routes through the
    // `external-sessions` ADE action domain: updates arrive on a per-sender
    // Electron IPC channel with no remote-runtime equivalent, so live detail
    // watching is local-machine only even when a project runtime is bound.
    watchDetail: async (args: ExternalSessionDetailWatchArgs): Promise<ExternalSessionDetail> => {
      return ipcRenderer.invoke(IPC.externalSessionsWatchDetail, args);
    },
    unwatchDetail: async (args: { watchId: string }): Promise<{ ok: true }> => {
      return ipcRenderer.invoke(IPC.externalSessionsUnwatchDetail, args);
    },
    onDetailUpdated: createLocalIpcEventSubscription<ExternalSessionDetailUpdatedEvent>(
      IPC.externalSessionsDetailUpdated,
      "external session detail updated",
    ),
  },
  /*
   * Provider accounts, on the same three-way route every project-scoped surface
   * uses: a pinned machine first, then the project's own runtime, then local
   * IPC. The registry is machine-local — it names config directories on ONE
   * computer — so a window pinned to a remote machine has to ask that machine,
   * and answering from the local file would list accounts the remote host has
   * never heard of.
   */
  /*
   * Provider API keys, several per provider.
   *
   * Unpinned calls go to desktop IPC: this computer's store, Electron
   * `safeStorage` written by desktop main. A pin names another machine, and the
   * call goes to that machine's runtime, which holds the keys its harnesses
   * use. Nothing here reads a secret back: `get` answers with the same
   * non-secret summary `list` does, so a key travels one way only — in, on
   * `store`.
   */
  apiCredentials: {
    list: (
      args: ApiCredentialListArgs = {},
      pin?: OpenProjectBinding | null,
    ): Promise<ApiCredentialSummary[]> =>
      pin
        ? callPinnedRuntimeAction<ApiCredentialSummary[]>(pin, "ai", "listApiCredentials", { args })
        : ipcRenderer.invoke(IPC.apiCredentialsList, args),
    get: (
      args: ApiCredentialGetArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<ApiCredentialSummary | null> =>
      pin
        ? callPinnedRuntimeAction<ApiCredentialSummary | null>(pin, "ai", "getApiCredential", { args })
        : ipcRenderer.invoke(IPC.apiCredentialsGet, args),
    store: (
      args: ApiCredentialStoreArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<ApiCredentialSummary | null> =>
      pin
        ? callPinnedRuntimeAction<ApiCredentialSummary | null>(pin, "ai", "storeApiCredential", { args })
        : ipcRenderer.invoke(IPC.apiCredentialsStore, args),
    remove: (args: ApiCredentialRemoveArgs, pin?: OpenProjectBinding | null): Promise<void> =>
      pin
        ? callPinnedRuntimeAction<void>(pin, "ai", "removeApiCredential", { args })
        : ipcRenderer.invoke(IPC.apiCredentialsRemove, args),
  },
  proxy: {
    // Pin-aware like `ai.*`: Settings shows one machine at a time, and a proxy
    // call must reach the machine the page is showing, not the tab's binding.
    status: (pin?: OpenProjectBinding | null): Promise<SubscriptionProxyStatus> =>
      callPinnedOrBoundRuntimeActionOr(pin, "proxy", "status", {}, () =>
        ipcRenderer.invoke(IPC.proxyStatus),
      ),
    ensureRunning: (pin?: OpenProjectBinding | null): Promise<SubscriptionProxyStatus> =>
      callPinnedOrBoundRuntimeActionOr(pin, "proxy", "ensureRunning", {}, () =>
        ipcRenderer.invoke(IPC.proxyEnsureRunning),
      ),
    signIn: (args: SubscriptionProxySignInArgs, pin?: OpenProjectBinding | null): Promise<SubscriptionProxySignInResult> =>
      callPinnedOrBoundRuntimeActionOr(pin, "proxy", "signIn", { args }, () =>
        ipcRenderer.invoke(IPC.proxySignIn, args),
      ),
    signOut: (args: SubscriptionProxySignOutArgs, pin?: OpenProjectBinding | null): Promise<SubscriptionProxyMutationResult> =>
      callPinnedOrBoundRuntimeActionOr(pin, "proxy", "signOut", { args }, () =>
        ipcRenderer.invoke(IPC.proxySignOut, args),
      ),
    setDisabled: (args: SubscriptionProxySetDisabledArgs, pin?: OpenProjectBinding | null): Promise<SubscriptionProxyMutationResult> =>
      callPinnedOrBoundRuntimeActionOr(pin, "proxy", "setDisabled", { args }, () =>
        ipcRenderer.invoke(IPC.proxySetDisabled, args),
      ),
  },
  /**
   * The ADE Cloud iPhone (`cloud_phone` on the chat's brain): its status, and
   * the view link the tools pane shows. Always the chat's machine: pass its pin.
   */
  cloudPhone: {
    status: (pin?: OpenProjectBinding | null): Promise<CloudPhoneStatusView> =>
      callCloudPhone<CloudPhoneStatusView>("getStatus", {}, pin),
    view: (args: { control?: boolean } = {}, pin?: OpenProjectBinding | null): Promise<CloudPhoneView> =>
      callCloudPhone<CloudPhoneView>("view", args, pin),
    start: (args: { device?: string } = {}, pin?: OpenProjectBinding | null): Promise<unknown> =>
      callCloudPhone<unknown>("start", args, pin),
    stop: (pin?: OpenProjectBinding | null): Promise<{ stopped: boolean }> =>
      callCloudPhone<{ stopped: boolean }>("stop", {}, pin),
    /** One cheap call to the live phone so the idle stop waits; never starts one (`ok: false` with none live). */
    keepAlive: (pin?: OpenProjectBinding | null): Promise<{ ok: boolean }> =>
      callCloudPhone<{ ok: boolean }>("keepAlive", {}, pin),
    /** A screenshot filed to the proof drawer, owned by the chat and lane given. */
    screenshot: (args: { chatSessionId?: string | null; laneId?: string | null }, pin?: OpenProjectBinding | null): Promise<{ artifactId: string | null }> =>
      callCloudPhone<{ artifactId: string | null }>("screenshot", args, pin),
    /** Start, then stop: the stop files the MP4 to the proof drawer. */
    record: (args: { action: "start" | "stop"; chatSessionId?: string | null; laneId?: string | null }, pin?: OpenProjectBinding | null): Promise<{ failed: boolean; text: string; artifactId: string | null }> =>
      callCloudPhone<{ failed: boolean; text: string; artifactId: string | null }>("record", args, pin),
  },
  providerLogins: {
    status: (args: { provider?: ProviderLoginProvider | null } = {}, pin?: OpenProjectBinding | null): Promise<ProviderLoginSyncStatus> =>
      callProviderLogins<ProviderLoginSyncStatus>("status", args, pin),
    captureNow: (args: { provider?: ProviderLoginProvider | null } = {}, pin?: OpenProjectBinding | null): Promise<ProviderLoginSyncStatus> =>
      callProviderLogins<ProviderLoginSyncStatus>("captureNow", args, pin),
    /**
     * The one OS keyring read (the macOS Keychain, Windows Credential Manager
     * or a Linux keyring) for Antigravity's agy CLI sign-in, on the computer in
     * front of the person. Never the tab's bound machine: a call for another
     * computer (a remote pin or a remote binding) is refused here, since the
     * keyring and its prompt belong to that computer.
     */
    allowKeychain: async (args: { provider: "antigravity"; slot?: "personal" | "business" | null }, pin?: OpenProjectBinding | null): Promise<ProviderLoginSyncStatus> => {
      if (pin?.kind === "remote" || (!pin && !unpinnedProviderLoginsGoHere(pin) && await getRemoteProjectBinding())) {
        throw new Error(thisDesktopOnlyRefusal("provider_logins", "allowKeychain") ?? "Run this on that computer.");
      }
      return await ipcRenderer.invoke(IPC.providerLoginsCall, { action: "allowKeychain", args: { ...args } }) as ProviderLoginSyncStatus;
    },
    use: (args: { provider: ProviderLoginProvider; key: string | null; slot?: string | null }, pin?: OpenProjectBinding | null): Promise<ProviderLoginSyncStatus> =>
      callProviderLogins<ProviderLoginSyncStatus>("use", args, pin),
    setCloud: (args: { key: string; on: boolean }, pin?: OpenProjectBinding | null): Promise<ProviderLoginSyncStatus> =>
      callProviderLogins<ProviderLoginSyncStatus>("setCloud", args, pin),
    setCloudAll: (args: { on: boolean }, pin?: OpenProjectBinding | null): Promise<ProviderLoginSyncStatus> =>
      callProviderLogins<ProviderLoginSyncStatus>("setCloudAll", args, pin),
    setCloudBalance: (args: { provider: "claude"; on: boolean }, pin?: OpenProjectBinding | null): Promise<ProviderLoginSyncStatus> =>
      callProviderLogins<ProviderLoginSyncStatus>("setCloudBalance", args, pin),
    remove: (args: { key: string }, pin?: OpenProjectBinding | null): Promise<ProviderLoginSyncStatus> =>
      callProviderLogins<ProviderLoginSyncStatus>("remove", args, pin),
    // These three act on the pinned computer (its login files, its next sign-in).
    setOnComputer: (
      args: { provider: ProviderLoginProvider; key?: string | null; slot?: string | null; on: boolean; machineKey?: string | null; replace?: boolean; evenIfInUse?: boolean },
      pin?: OpenProjectBinding | null,
    ): Promise<ProviderLoginSyncStatus> => callProviderLogins<ProviderLoginSyncStatus>("setOnComputer", args, pin),
    chooseComputers: (args: { provider: ProviderLoginProvider; where: WhereScope | null }, pin?: OpenProjectBinding | null): Promise<ProviderLoginSyncStatus> =>
      callProviderLogins<ProviderLoginSyncStatus>("chooseComputers", args, pin),
    signOutEverywhere: (args: { provider: ProviderLoginProvider; key: string; evenIfInUse?: boolean }, pin?: OpenProjectBinding | null): Promise<ProviderLoginSyncStatus> =>
      callProviderLogins<ProviderLoginSyncStatus>("signOutEverywhere", args, pin),
    // A pin listens to that machine's sign-ins. With no pin, the listener
    // keeps the tab machine's fan-out, as before.
    onChanged: (cb: () => void, pin?: OpenProjectBinding | null): (() => void) =>
      subscribePinnedFanoutEvents(pin, remoteProviderLoginsChangedFanout, () => cb(), "providerLogins.onChanged")
        ?? remoteProviderLoginsChangedFanout.subscribe(() => cb()),
  },
  /**
   * Settings › Passwords & Secrets: the account's saved logins and secrets as
   * this computer holds them. No method takes a pin: the account's vault is
   * the same on every computer, so the page always asks the computer in front
   * of the person, whichever machine the tab is bound to. Nothing here returns a saved value:
   * `list` and `save*` answer with the same summaries agents may see, and the
   * value-reading `resolveForFill` is deliberately absent (only a browser
   * fill in main may read one).
   */
  passwords: {
    /**
     * This computer's Passwords, or with `pin` another computer's, read through
     * its machine route (Settings › Machines › that computer's "On this
     * computer"). Summaries only, never a value.
     */
    status: (args: Record<string, never> = {}, pin?: OpenProjectBinding | null): Promise<PasswordsStatus> =>
      pin ? callPinnedRuntimeAction<PasswordsStatus>(pin, "passwords", "status", { args: { ...args } }) : callPasswords<PasswordsStatus>("status", args),
    setEnabled: (args: { enabled: boolean }): Promise<PasswordsStatus> =>
      callPasswords<PasswordsStatus>("setEnabled", args),
    setCloudEnabled: (args: { enabled: boolean }): Promise<PasswordsStatus> =>
      callPasswords<PasswordsStatus>("setCloudEnabled", args),
    reset: (args: { confirm: "reset" }): Promise<PasswordsStatus> =>
      callPasswords<PasswordsStatus>("reset", args),
    list: (args: Record<string, never> = {}, pin?: OpenProjectBinding | null): Promise<PasswordItemSummary[]> =>
      pin ? callPinnedRuntimeAction<PasswordItemSummary[]>(pin, "passwords", "list", { args: { ...args } }) : callPasswords<PasswordItemSummary[]>("list", args),
    /** Answer the chat's sign-in card with a saved login, on the chat's machine: it gains the card's site. */
    answerLoginWithSaved: (args: PasswordLoginAnswerWithSavedArgs, pin: OpenProjectBinding): Promise<{ site: string; itemId: string }> =>
      callPinnedRuntimeAction<{ site: string; itemId: string }>(pin, "passwords", "answerLoginWithSaved", { args: { ...args } }),
    /**
     * Mac (Sonoma or later) only, else absent: open the native menu under a
     * focused password field, where macOS offers AutoFill → Passwords.
     */
    ...(supportsAppleAutofillMenu
      ? { appleAutofillMenu: (position: { x: number; y: number }): Promise<void> => ipcRenderer.invoke(IPC.passwordsAppleAutofillMenu, position) }
      : {}),
    /** The machine's recorded uses (site, who, chat, when), newest first. Never a value. */
    activity: (args: Record<string, never> = {}): Promise<PasswordUseRecord[]> =>
      callPasswords<PasswordUseRecord[]>("activity", args),
    /**
     * Show or copy one saved value, after Touch ID / Windows Hello on this
     * computer. A copy goes to the clipboard in main and returns no value.
     */
    reveal: (args: { itemId: string; field: "password" | "username" | "value" | "notes"; copy?: boolean; label?: string }): Promise<{ value?: string; copied?: true }> =>
      ipcRenderer.invoke(IPC.passwordsReveal, args),
    /** A login's current authenticator code (never its key), and its seconds left. */
    code: (args: { itemId: string }): Promise<{ code: string; secondsLeft: number } | null> =>
      callPasswords<{ code: string; secondsLeft: number } | null>("code", args),
    saveLogin: (args: PasswordLoginSaveInput): Promise<PasswordItemSummary> =>
      callPasswords<PasswordItemSummary>("saveLogin", args),
    saveSecret: (args: PasswordSecretSaveInput): Promise<PasswordItemSummary> =>
      callPasswords<PasswordItemSummary>("saveSecret", args),
    remove: (args: { id: string }): Promise<boolean> =>
      callPasswords<boolean>("remove", args),
    importCsv: (args: { text: string }): Promise<PasswordImportResult> =>
      callPasswords<PasswordImportResult>("importCsv", args),
    sync: (args: Record<string, never> = {}): Promise<void> =>
      callPasswords<void>("sync", args),
    importSecrets: (args: PasswordSecretsImportInput): Promise<PasswordSecretsImportResult> =>
      callPasswords<PasswordSecretsImportResult>("importSecrets", args),
    /** Writes to this computer's Downloads, after Touch ID / Windows Hello. */
    exportSecrets: (args: { projectScope: string | null }): Promise<PasswordSecretsExportResult> =>
      callPasswords<PasswordSecretsExportResult>("exportSecrets", args),
    chooseEnvFile: (): Promise<PasswordEnvFile | null> =>
      ipcRenderer.invoke(IPC.passwordsChooseEnvFile),
    /**
     * A `.env` file in the main checkout on the machine the pin names: names
     * and lengths only. The file is only there, so the call goes there.
     */
    previewLaneEnv: (args: { path: string }, pin: OpenProjectBinding): Promise<PasswordLaneEnvPreview> =>
      callPinnedRuntimeAction<PasswordLaneEnvPreview>(pin, "passwords", "previewLaneEnv", { args: { ...args } }),
    /** Saves the picked names of that file as secrets on that machine; no value comes back. */
    importLaneEnv: (args: PasswordLaneEnvImportInput, pin: OpenProjectBinding): Promise<PasswordSecretsImportResult> =>
      callPinnedRuntimeAction<PasswordSecretsImportResult>(pin, "passwords", "importLaneEnv", { args: { ...args } }),
    projects: (): Promise<PasswordsProject[]> =>
      ipcRenderer.invoke(IPC.passwordsProjects),
  },
  providerInstances: {
    list: async (
      args: ProviderInstanceListArgs = {},
      pin?: OpenProjectBinding | null,
    ): Promise<ProviderInstance[]> =>
      callPinnedOrBoundRuntimeActionOr<ProviderInstance[] | { instances: ProviderInstance[] }>(
        pin,
        "provider_instances",
        "list",
        { args: { ...args } },
        () => ipcRenderer.invoke(IPC.providerInstancesList, args),
      ).then(normalizeProviderInstanceListResult),
    create: async (
      args: ProviderInstanceCreateArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<ProviderInstanceCreateResult> =>
      callPinnedOrBoundRuntimeActionOr<ProviderInstanceCreateResult>(
        pin,
        "provider_instances",
        "create",
        { args: { ...args } },
        () => ipcRenderer.invoke(IPC.providerInstancesCreate, args),
      ),
    remove: async (
      args: ProviderInstanceRemoveArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<ProviderInstanceRemoveResult> =>
      callPinnedOrBoundRuntimeActionOr<ProviderInstanceRemoveResult>(
        pin,
        "provider_instances",
        "remove",
        { args: { ...args } },
        () => ipcRenderer.invoke(IPC.providerInstancesRemove, args),
      ),
    setDefault: async (
      args: ProviderInstanceSetDefaultArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<ProviderInstance> =>
      callPinnedOrBoundRuntimeActionOr<ProviderInstance | { instance: ProviderInstance }>(
        pin,
        "provider_instances",
        "setDefault",
        { args: { ...args } },
        () => ipcRenderer.invoke(IPC.providerInstancesSetDefault, args),
      ).then(normalizeProviderInstanceResult),
    setAccent: async (
      args: ProviderInstanceSetAccentArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<ProviderInstance> =>
      callPinnedOrBoundRuntimeActionOr<ProviderInstance | { instance: ProviderInstance }>(
        pin,
        "provider_instances",
        "setAccent",
        { args: { ...args } },
        () => ipcRenderer.invoke(IPC.providerInstancesSetAccent, args),
      ).then(normalizeProviderInstanceResult),
    loginStart: async (
      args: ProviderLoginStartArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<ProviderLoginStatus> =>
      callPinnedOrBoundRuntimeActionOr<ProviderLoginStatus | { login: ProviderLoginStatus }>(
        pin,
        "provider_instances",
        "loginStart",
        { args: { ...args } },
        () => ipcRenderer.invoke(IPC.providerInstancesLoginStart, args),
      ).then(normalizeProviderLoginStatus).then((status) => {
        if (loginSucceeded(status)) aiStatusCache.clear();
        return status;
      }),
    loginStatus: async (
      args: ProviderLoginRefArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<ProviderLoginStatus> =>
      callPinnedOrBoundRuntimeActionOr<ProviderLoginStatus | { login: ProviderLoginStatus }>(
        pin,
        "provider_instances",
        "loginStatus",
        { args: { ...args } },
        () => ipcRenderer.invoke(IPC.providerInstancesLoginStatus, args),
      ).then(normalizeProviderLoginStatus).then((status) => {
        if (loginSucceeded(status)) aiStatusCache.clear();
        return status;
      }),
    loginSubmitCode: async (
      args: ProviderLoginSubmitCodeArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<ProviderLoginStatus> =>
      callPinnedOrBoundRuntimeActionOr<ProviderLoginStatus | { login: ProviderLoginStatus }>(
        pin,
        "provider_instances",
        "loginSubmitCode",
        { args: { ...args } },
        () => ipcRenderer.invoke(IPC.providerInstancesLoginSubmitCode, args),
      ).then(normalizeProviderLoginStatus).then((status) => {
        if (loginSucceeded(status)) aiStatusCache.clear();
        return status;
      }),
    loginCancel: async (
      args: ProviderLoginRefArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<ProviderLoginStatus> =>
      callPinnedOrBoundRuntimeActionOr<ProviderLoginStatus | { login: ProviderLoginStatus }>(
        pin,
        "provider_instances",
        "loginCancel",
        { args: { ...args } },
        () => ipcRenderer.invoke(IPC.providerInstancesLoginCancel, args),
      ).then(normalizeProviderLoginStatus),
    signOut: async (
      args: ProviderInstanceDismissReplacedArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<ProviderInstance | null> =>
      callPinnedOrBoundRuntimeActionOr<ProviderInstance | null | { instance: ProviderInstance | null }>(
        pin,
        "provider_instances",
        "signOut",
        { args: { ...args } },
        () => ipcRenderer.invoke(IPC.providerInstancesSignOut, args),
      ).then((result) => (result && "instance" in result ? result.instance : result)),
    dismissReplaced: async (
      args: ProviderInstanceDismissReplacedArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<ProviderInstance> =>
      callPinnedOrBoundRuntimeActionOr<ProviderInstance | { instance: ProviderInstance }>(
        pin,
        "provider_instances",
        "dismissReplaced",
        { args: { ...args } },
        () => ipcRenderer.invoke(IPC.providerInstancesDismissReplaced, args),
      ).then(normalizeProviderInstanceResult),
    getSettings: async (
      args: ProviderInstanceGetSettingsArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<ProviderInstanceSettings> =>
      callPinnedOrBoundRuntimeActionOr<ProviderInstanceSettings | { settings: ProviderInstanceSettings }>(
        pin,
        "provider_instances",
        "getSettings",
        { args: { ...args } },
        () => ipcRenderer.invoke(IPC.providerInstancesGetSettings, args),
      ).then(normalizeProviderInstanceSettingsResult),
    setSettings: async (
      args: ProviderInstanceSetSettingsArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<ProviderInstanceSettings> =>
      callPinnedOrBoundRuntimeActionOr<ProviderInstanceSettings | { settings: ProviderInstanceSettings }>(
        pin,
        "provider_instances",
        "setSettings",
        { args: { ...args } },
        () => ipcRenderer.invoke(IPC.providerInstancesSetSettings, args),
      ).then(normalizeProviderInstanceSettingsResult),
    loginCommand: async (
      args: ProviderInstanceLoginCommandArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<ProviderInstanceLoginCommand> =>
      callPinnedOrBoundRuntimeActionOr<ProviderInstanceLoginCommand | { loginCommand: ProviderInstanceLoginCommand }>(
        pin,
        "provider_instances",
        "loginCommand",
        { args: { ...args } },
        () => ipcRenderer.invoke(IPC.providerInstancesLoginCommand, args),
      ).then(normalizeProviderInstanceLoginCommandResult),
    refresh: async (
      args: ProviderInstanceRefreshArgs = {},
      pin?: OpenProjectBinding | null,
    ): Promise<ProviderInstance[]> =>
      callPinnedOrBoundRuntimeActionOr<ProviderInstance[] | { instances: ProviderInstance[] }>(
        pin,
        "provider_instances",
        "refresh",
        { args: { ...args } },
        () => ipcRenderer.invoke(IPC.providerInstancesRefresh, args),
      ).then(normalizeProviderInstanceListResult),
  },
  pty: {
    create: async (args: PtyCreateArgs, pin?: OpenProjectBinding | null): Promise<PtyCreateResult> => {
      if (pin) {
        return callPinnedRuntimeAction<PtyCreateResult>(pin, "pty", "create", { args });
      }
      const runtime = await callProjectRuntimeActionIfBound<PtyCreateResult>(
        "pty",
        "create",
        { args },
      );
      return runtime.handled
        ? runtime.result
        : ipcRenderer.invoke(IPC.ptyCreate, args);
    },
    resumeSession: async (
      args: PtyResumeSessionArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<PtyResumeSessionResult> =>
      callPinnedOrBoundRuntimeActionOr<PtyResumeSessionResult>(
        pin,
        "pty",
        "resumeSession",
        { args },
        () => ipcRenderer.invoke(IPC.ptyResumeSession, args),
      ),
    sendToSession: async (
      args: PtySendToSessionArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<PtySendToSessionResult> => {
      if (pin) {
        return callPinnedRuntimeAction<PtySendToSessionResult>(pin, "pty", "sendToSession", { args });
      }
      const runtime =
        await callProjectRuntimeActionIfBound<PtySendToSessionResult>(
          "pty",
          "sendToSession",
          { args },
        );
      return runtime.handled
        ? runtime.result
        : ipcRenderer.invoke(IPC.ptySendToSession, args);
    },
    write: async (
      arg: { ptyId: string; data: string },
      pin?: OpenProjectBinding | null,
    ): Promise<void> => {
      // Only an Enter says who is talking to a CLI chat; keystrokes go unstamped.
      const runtimeArg = /[\r\n]/.test(arg.data)
        ? { ...arg, inputOrigin: await sessionInputOriginFor(pin) }
        : arg;
      if (pin) {
        await callPinnedRuntimeAction<void>(pin, "pty", "write", { args: runtimeArg });
        return;
      }
      const runtime = await callProjectRuntimeActionIfBound<void>(
        "pty",
        "write",
        { args: runtimeArg },
      );
      if (!runtime.handled) await ipcRenderer.invoke(IPC.ptyWrite, runtimeArg);
    },
    resize: async (
      arg: {
        ptyId: string;
        cols: number;
        rows: number;
      },
      pin?: OpenProjectBinding | null,
    ): Promise<void> => {
      if (pin) {
        await callPinnedRuntimeAction<void>(pin, "pty", "resize", { args: arg });
        return;
      }
      const runtime = await callProjectRuntimeActionIfBound<void>(
        "pty",
        "resize",
        { args: arg },
      );
      if (!runtime.handled) await ipcRenderer.invoke(IPC.ptyResize, arg);
    },
    dispose: async (arg: PtyDisposeArgs, pin?: OpenProjectBinding | null): Promise<PtyDisposeResult> => {
      if (pin) {
        return callPinnedRuntimeAction<PtyDisposeResult>(pin, "pty", "dispose", { args: arg });
      }
      const runtime = await callProjectRuntimeActionIfBound<PtyDisposeResult>(
        "pty",
        "dispose",
        { args: arg },
      );
      if (runtime.handled) return runtime.result;
      return await ipcRenderer.invoke(IPC.ptyDispose, arg);
    },
    // The terminal machine's shells and default shell. A pin reaches that
    // machine; without one the tab's own machine answers.
    getShellSettings: async (pin?: OpenProjectBinding | null): Promise<TerminalShellSettings> =>
      callPinnedOrBoundRuntimeActionOr<TerminalShellSettings>(
        pin,
        "pty",
        "getShellSettings",
        {},
        () => ipcRenderer.invoke(IPC.ptyShellSettingsGet),
      ),
    setDefaultShell: async (
      args: SetDefaultTerminalShellArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<TerminalShellSettings> =>
      callPinnedOrBoundRuntimeActionOr<TerminalShellSettings>(
        pin,
        "pty",
        "setDefaultShell",
        { args },
        () => ipcRenderer.invoke(IPC.ptySetDefaultShell, args),
      ),
    // A CLI waiting on its sign-in: always the CLI's own machine (its pin).
    releaseSignInHold: async (
      args: PtyReleaseSignInHoldArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<PtyReleaseSignInHoldResult> =>
      callPinnedOrBoundRuntimeActionOr<PtyReleaseSignInHoldResult>(
        pin,
        "pty",
        "releaseSignInHold",
        { args },
        () => ipcRenderer.invoke(IPC.ptyReleaseSignInHold, args),
      ),
    setDataSubscriptions: setPtyDataSubscriptions,
    onData: subscribePtyDataEvents,
    onExit: subscribePtyExitEvents,
  },
  diff: {
    getChanges: async (
      args: GetDiffChangesArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<DiffChanges> => {
      if (pin) {
        return callPinnedRuntimeAction<DiffChanges>(pin, "diff", "getChanges", {
          arg: args.laneId,
        });
      }
      const runtime = await callProjectRuntimeActionIfBound<DiffChanges>(
        "diff",
        "getChanges",
        { arg: args.laneId },
      );
      if (runtime.handled) return runtime.result;
      return diffChangesCache.get(boundReadCacheKey(args));
    },
    getBranchChanges: async (
      args: GetDiffChangesArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<BranchDiffChanges | null> => {
      if (pin) {
        return callPinnedRuntimeAction<BranchDiffChanges>(pin, "diff", "getBranchChanges", { arg: args.laneId });
      }
      const runtime = await callProjectRuntimeActionIfBound<BranchDiffChanges>("diff", "getBranchChanges", { arg: args.laneId });
      if (runtime.handled) return runtime.result;
      return await ipcRenderer.invoke(IPC.diffGetBranchChanges, args);
    },
    getFile: async (
      args: GetFileDiffArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<FileDiff> =>
      callPinnedOrBoundRuntimeActionOr<FileDiff>(
        pin,
        "diff",
        "getFileDiff",
        {
          args: {
            laneId: args.laneId,
            filePath: args.path,
            mode: args.mode,
            compareRef: args.compareRef,
            compareTo: args.compareTo,
          },
        },
        () => ipcRenderer.invoke(IPC.diffGetFile, args),
      ),
    getFilePatch: async (
      args: GetFilePatchArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<FilePatch> =>
      callPinnedOrBoundRuntimeActionOr<FilePatch>(
        pin,
        "diff",
        "getFilePatch",
        {
          args: {
            laneId: args.laneId,
            filePath: args.path,
            mode: args.mode,
            compareRef: args.compareRef,
            compareTo: args.compareTo,
          },
        },
        () => ipcRenderer.invoke(IPC.diffGetFilePatch, args),
      ),
  },
  files: {
    // Every method here takes an optional trailing `pin`. See
    // `callPinnedFileActionOr` for why files are a per-machine fact and what
    // `pin: null` means (the machine this project tab is bound to).
    writeTextAtomic: async (
      args: WriteTextAtomicArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<void> => {
      // Lane-scoped and repo-relative, so the args are already machine-portable:
      // the pin decides whose lane worktree the write lands in.
      await callPinnedFileActionOr<void>(
        pin,
        "writeTextAtomic",
        { args },
        () => ipcRenderer.invoke(IPC.filesWriteTextAtomic, args),
      );
    },
    listWorkspaces: async (
      args: FilesListWorkspacesArgs = {},
      pin?: OpenProjectBinding | null,
    ): Promise<FilesWorkspace[]> => {
      // No workspaceId to key off yet — this is the call that discovers them —
      // so the pin is the only way to ask another machine what it has.
      return callPinnedFileActionOr<FilesWorkspace[]>(
        pin,
        "listWorkspaces",
        { args },
        () => ipcRenderer.invoke(IPC.filesListWorkspaces, args),
      );
    },
    listTree: async (
      args: FilesListTreeArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<FileTreeNode[]> => {
      return callFilesWorkspaceActionOr<FileTreeNode[]>(
        args.workspaceId,
        "listTree",
        { args },
        () => ipcRenderer.invoke(IPC.filesListTree, args),
        pin,
      );
    },
    listTreeChildren: async (
      args: FilesListTreeChildrenArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<FilesListTreeChildrenResult> => {
      return callFilesWorkspaceActionOr<FilesListTreeChildrenResult>(
        args.workspaceId,
        "listTreeChildren",
        { args },
        () => ipcRenderer.invoke(IPC.filesListTreeChildren, args),
        pin,
      );
    },
    refreshGitDecorations: async (
      args: FilesRefreshGitDecorationsArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<FilesGitStatusEvent> => {
      return callFilesWorkspaceActionOr<FilesGitStatusEvent>(
        args.workspaceId,
        "refreshGitDecorations",
        { args },
        () => ipcRenderer.invoke(IPC.filesRefreshGitDecorations, args),
        pin,
      );
    },
    // Deliberately unpinned, and deliberately not routed to any runtime: the
    // path comes from THIS machine's Finder, Electron open-file dialog, or OS
    // drag/drop, so it only exists on this disk. There is no `file` action for
    // it on the runtime surface either — exposing a pin here would hand callers
    // a capability no runtime can serve.
    openExternalPath: async (args: FilesOpenExternalPathArgs): Promise<FilesOpenExternalPathResult> => {
      return ipcRenderer.invoke(IPC.filesOpenExternalPath, args);
    },
    readFile: async (
      args: FilesReadFileArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<FileContent> => {
      return callFilesWorkspaceActionOr<FileContent>(
        args.workspaceId,
        "readFile",
        { args },
        () => ipcRenderer.invoke(IPC.filesReadFile, args),
        pin,
      );
    },
    readFileRange: async (
      args: FilesReadFileRangeArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<FilesReadFileRangeResult> => {
      return callFilesWorkspaceActionOr<FilesReadFileRangeResult>(
        args.workspaceId,
        "readFileRange",
        { args },
        () => ipcRenderer.invoke(IPC.filesReadFileRange, args),
        pin,
      );
    },
    gitBlame: async (
      args: FilesGitBlameArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<FilesGitBlameResult> => {
      return callFilesWorkspaceActionOr<FilesGitBlameResult>(
        args.workspaceId,
        "blame",
        { args },
        () => ipcRenderer.invoke(IPC.filesGitBlame, args),
        pin,
      );
    },
    writeText: async (
      args: FilesWriteTextArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<void> => {
      await callFilesWorkspaceActionOr<void>(
        args.workspaceId,
        "writeWorkspaceText",
        { args },
        () => ipcRenderer.invoke(IPC.filesWriteText, args),
        pin,
      );
    },
    createFile: async (
      args: FilesCreateFileArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<void> => {
      await callFilesWorkspaceActionOr<void>(
        args.workspaceId,
        "createFile",
        { args },
        () => ipcRenderer.invoke(IPC.filesCreateFile, args),
        pin,
      );
    },
    createDirectory: async (
      args: FilesCreateDirectoryArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<void> => {
      await callFilesWorkspaceActionOr<void>(
        args.workspaceId,
        "createDirectory",
        { args },
        () => ipcRenderer.invoke(IPC.filesCreateDirectory, args),
        pin,
      );
    },
    rename: async (
      args: FilesRenameArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<void> => {
      await callFilesWorkspaceActionOr<void>(
        args.workspaceId,
        "rename",
        { args },
        () => ipcRenderer.invoke(IPC.filesRename, args),
        pin,
      );
    },
    delete: async (
      args: FilesDeleteArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<void> => {
      await callFilesWorkspaceActionOr<void>(
        args.workspaceId,
        "deletePath",
        { args },
        () => ipcRenderer.invoke(IPC.filesDelete, args),
        pin,
      );
    },
    watchChanges: async (
      args: FilesWatchArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<void> => {
      await callFilesWorkspaceActionOr<void>(
        args.workspaceId,
        "watchWorkspace",
        { args },
        () => ipcRenderer.invoke(IPC.filesWatchChanges, args),
        pin,
      );
    },
    stopWatching: async (
      args: FilesWatchArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<void> => {
      await callFilesWorkspaceActionOr<void>(
        args.workspaceId,
        "stopWatching",
        { args },
        () => ipcRenderer.invoke(IPC.filesStopWatching, args),
        pin,
      );
    },
    quickOpen: async (
      args: FilesQuickOpenArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<FilesQuickOpenItem[]> => {
      return callFilesWorkspaceActionOr<FilesQuickOpenItem[]>(
        args.workspaceId,
        "quickOpen",
        { args },
        () => ipcRenderer.invoke(IPC.filesQuickOpen, args),
        pin,
      );
    },
    searchText: async (
      args: FilesSearchTextArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<FilesSearchTextMatch[]> => {
      return callFilesWorkspaceActionOr<FilesSearchTextMatch[]>(
        args.workspaceId,
        "searchText",
        { args },
        () => ipcRenderer.invoke(IPC.filesSearchText, args),
        pin,
      );
    },
    onChange: (cb: (ev: FileChangeEvent) => void, pin?: OpenProjectBinding | null) => {
      // A pinned pane starts its watcher on the lane's machine
      // (`watchChanges(args, pin)`), so it has to hear that machine's
      // `file_change` feed too, or edits made there never reach the tree.
      const removePinned = subscribePinnedProjectRuntimeEvents(
        pin,
        (payload) => toWrappedEvent<FileChangeEvent>(payload, "file_change"),
        cb,
        "file change",
        clearGitReadCaches,
      );
      if (removePinned) {
        // Loose folders (`external-local:*`) are watched by this process
        // whatever the pin says (`callFilesWorkspaceActionOr`), so their
        // changes still arrive on local IPC.
        const looseFolderListener = (
          _event: Electron.IpcRendererEvent,
          payload: FileChangeEvent,
        ) => {
          if (isExternalFilesWorkspaceId(payload.workspaceId)) cb(payload);
        };
        ipcRenderer.on(IPC.filesChange, looseFolderListener);
        return () => {
          removePinned();
          ipcRenderer.removeListener(IPC.filesChange, looseFolderListener);
        };
      }
      const unsubscribeRuntime = subscribeRemoteFileChangeEvents(cb);
      const listener = (
        _event: Electron.IpcRendererEvent,
        payload: FileChangeEvent,
      ) => cb(payload);
      ipcRenderer.on(IPC.filesChange, listener);
      return () => {
        unsubscribeRuntime();
        ipcRenderer.removeListener(IPC.filesChange, listener);
      };
    },
  },
  git: {
    stageFile: async (
      args: GitFileActionArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<GitActionResult> => {
      clearGitReadCaches();
      const result = await callPinnedOrBoundRuntimeActionOr<GitActionResult>(
        pin,
        "git",
        "stageFile",
        { args },
        () => ipcRenderer.invoke(IPC.gitStageFile, args),
      );
      clearGitReadCaches();
      return result as GitActionResult;
    },
    stageAll: async (
      args: GitBatchFileActionArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<GitActionResult> => {
      clearGitReadCaches();
      const result = await callPinnedOrBoundRuntimeActionOr<GitActionResult>(
        pin,
        "git",
        "stageAll",
        { args },
        () => ipcRenderer.invoke(IPC.gitStageAll, args),
      );
      clearGitReadCaches();
      return result as GitActionResult;
    },
    unstageFile: async (
      args: GitFileActionArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<GitActionResult> => {
      clearGitReadCaches();
      const result = await callPinnedOrBoundRuntimeActionOr<GitActionResult>(
        pin,
        "git",
        "unstageFile",
        { args },
        () => ipcRenderer.invoke(IPC.gitUnstageFile, args),
      );
      clearGitReadCaches();
      return result as GitActionResult;
    },
    unstageAll: async (
      args: GitBatchFileActionArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<GitActionResult> => {
      clearGitReadCaches();
      const result = await callPinnedOrBoundRuntimeActionOr<GitActionResult>(
        pin,
        "git",
        "unstageAll",
        { args },
        () => ipcRenderer.invoke(IPC.gitUnstageAll, args),
      );
      clearGitReadCaches();
      return result as GitActionResult;
    },
    discardFile: async (
      args: GitFileActionArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<GitActionResult> => {
      clearGitReadCaches();
      const result = await callPinnedOrBoundRuntimeActionOr<GitActionResult>(
        pin,
        "git",
        "discardFile",
        { args },
        () => ipcRenderer.invoke(IPC.gitDiscardFile, args),
      );
      clearGitReadCaches();
      return result as GitActionResult;
    },
    restoreStagedFile: async (
      args: GitFileActionArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<GitActionResult> => {
      clearGitReadCaches();
      const result = await callPinnedOrBoundRuntimeActionOr<GitActionResult>(
        pin,
        "git",
        "restoreStagedFile",
        { args },
        () => ipcRenderer.invoke(IPC.gitRestoreStagedFile, args),
      );
      clearGitReadCaches();
      return result as GitActionResult;
    },
    commit: async (
      args: GitCommitArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<GitActionResult> => {
      clearGitReadCaches();
      const result = await callPinnedOrBoundRuntimeActionOr<GitActionResult>(
        pin,
        "git",
        "commit",
        { args },
        () => ipcRenderer.invoke(IPC.gitCommit, args),
      );
      clearGitReadCaches();
      return result as GitActionResult;
    },
    listRecentCommits: async (
      args: GitListRecentCommitsArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<GitCommitSummary[]> =>
      callPinnedOrBoundRuntimeActionOr<GitCommitSummary[]>(
        pin,
        "git",
        "listRecentCommits",
        { args },
        () => ipcRenderer.invoke(IPC.gitListRecentCommits, args),
      ),
    listCommitFiles: async (
      args: GitListCommitFilesArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<string[]> =>
      callPinnedOrBoundRuntimeActionOr<string[]>(
        pin,
        "git",
        "listCommitFiles",
        { args },
        () => ipcRenderer.invoke(IPC.gitListCommitFiles, args),
      ),
    getCommitMessage: async (
      args: GitGetCommitMessageArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<string> =>
      callPinnedOrBoundRuntimeActionOr<string>(
        pin,
        "git",
        "getCommitMessage",
        { args },
        () => ipcRenderer.invoke(IPC.gitGetCommitMessage, args),
      ),
    getCommit: async (
      args: { laneId: string; commitSha: string },
      pin?: OpenProjectBinding | null,
    ): Promise<GitCommitSummary | null> =>
      callPinnedOrBoundRuntimeActionOr<GitCommitSummary | null>(
        pin,
        "git",
        "getCommit",
        { args },
        () => ipcRenderer.invoke(IPC.gitGetCommit, args),
      ),
    isCommitInLaneHistory: async (
      args: { laneId: string; commitSha: string },
      pin?: OpenProjectBinding | null,
    ): Promise<boolean> =>
      callPinnedOrBoundRuntimeActionOr<boolean>(
        pin,
        "git",
        "isCommitInLaneHistory",
        { args },
        () => ipcRenderer.invoke(IPC.gitIsCommitInLaneHistory, args),
      ),
    revertCommit: async (
      args: GitRevertArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<GitActionResult> => {
      clearGitReadCaches();
      const result = await callPinnedOrBoundRuntimeActionOr<GitActionResult>(
        pin,
        "git",
        "revertCommit",
        { args },
        () => ipcRenderer.invoke(IPC.gitRevertCommit, args),
      );
      clearGitReadCaches();
      return result as GitActionResult;
    },
    cherryPickCommit: async (
      args: GitCherryPickArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<GitActionResult> => {
      clearGitReadCaches();
      const result = await callPinnedOrBoundRuntimeActionOr<GitActionResult>(
        pin,
        "git",
        "cherryPickCommit",
        { args },
        () => ipcRenderer.invoke(IPC.gitCherryPickCommit, args),
      );
      clearGitReadCaches();
      return result as GitActionResult;
    },
    createTag: async (
      args: GitCreateTagArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<GitActionResult> => {
      clearGitReadCaches();
      const result = await callPinnedOrBoundRuntimeActionOr<GitActionResult>(
        pin,
        "git",
        "createTag",
        { args },
        () => ipcRenderer.invoke(IPC.gitCreateTag, args),
      );
      clearGitReadCaches();
      return result as GitActionResult;
    },
    resetToCommit: async (
      args: GitResetCommitArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<GitActionResult> => {
      clearGitReadCaches();
      const result = await callPinnedOrBoundRuntimeActionOr<GitActionResult>(
        pin,
        "git",
        "resetToCommit",
        { args },
        () => ipcRenderer.invoke(IPC.gitResetToCommit, args),
      );
      clearGitReadCaches();
      return result as GitActionResult;
    },
    stashPush: async (
      args: GitStashPushArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<GitActionResult> => {
      clearGitReadCaches();
      const result = await callPinnedOrBoundRuntimeActionOr<GitActionResult>(
        pin,
        "git",
        "stashPush",
        { args },
        () => ipcRenderer.invoke(IPC.gitStashPush, args),
      );
      clearGitReadCaches();
      return result as GitActionResult;
    },
    stashList: async (
      args: { laneId: string },
      pin?: OpenProjectBinding | null,
    ): Promise<GitStashSummary[]> =>
      callPinnedOrBoundRuntimeActionOr<GitStashSummary[]>(
        pin,
        "git",
        "listStashes",
        { args },
        () => ipcRenderer.invoke(IPC.gitStashList, args),
      ),
    stashApply: async (
      args: GitStashRefArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<GitActionResult> => {
      clearGitReadCaches();
      const result = await callPinnedOrBoundRuntimeActionOr<GitActionResult>(
        pin,
        "git",
        "stashApply",
        { args },
        () => ipcRenderer.invoke(IPC.gitStashApply, args),
      );
      clearGitReadCaches();
      return result as GitActionResult;
    },
    stashPop: async (
      args: GitStashRefArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<GitActionResult> => {
      clearGitReadCaches();
      const result = await callPinnedOrBoundRuntimeActionOr<GitActionResult>(
        pin,
        "git",
        "stashPop",
        { args },
        () => ipcRenderer.invoke(IPC.gitStashPop, args),
      );
      clearGitReadCaches();
      return result as GitActionResult;
    },
    stashDrop: async (
      args: GitStashRefArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<GitActionResult> => {
      clearGitReadCaches();
      const result = await callPinnedOrBoundRuntimeActionOr<GitActionResult>(
        pin,
        "git",
        "stashDrop",
        { args },
        () => ipcRenderer.invoke(IPC.gitStashDrop, args),
      );
      clearGitReadCaches();
      return result as GitActionResult;
    },
    stashClear: async (
      args: { laneId: string },
      pin?: OpenProjectBinding | null,
    ): Promise<GitActionResult> => {
      clearGitReadCaches();
      const result = await callPinnedOrBoundRuntimeActionOr<GitActionResult>(
        pin,
        "git",
        "stashClear",
        { args },
        () => ipcRenderer.invoke(IPC.gitStashClear, args),
      );
      clearGitReadCaches();
      return result as GitActionResult;
    },
    fetch: async (args: { laneId: string }, pin?: OpenProjectBinding | null): Promise<GitActionResult> => {
      clearGitReadCaches();
      const result = pin
        ? await callPinnedRuntimeAction<GitActionResult>(pin, "git", "fetch", { args })
        : await (async () => {
            const runtime = await callProjectRuntimeActionIfBound<GitActionResult>(
              "git",
              "fetch",
              { args },
            );
            return runtime.handled
              ? runtime.result
              : await ipcRenderer.invoke(IPC.gitFetch, args);
          })();
      clearGitReadCaches();
      return result as GitActionResult;
    },
    pull: async (
      args: GitPullArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<GitActionResult> => {
      clearGitReadCaches();
      const result = await callPinnedOrBoundRuntimeActionOr<GitActionResult>(
        pin,
        "git",
        "pull",
        { args },
        () => ipcRenderer.invoke(IPC.gitPull, args),
      );
      clearGitReadCaches();
      return result as GitActionResult;
    },
    undoLastHeadChange: async (
      args: GitHeadChangeActionArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<GitActionResult> => {
      clearGitReadCaches();
      const result = await callPinnedOrBoundRuntimeActionOr<GitActionResult>(
        pin,
        "git",
        "undoLastHeadChange",
        { args },
        () => ipcRenderer.invoke(IPC.gitUndoLastHeadChange, args),
      );
      clearGitReadCaches();
      return result as GitActionResult;
    },
    redoLastHeadChange: async (
      args: GitHeadChangeActionArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<GitActionResult> => {
      clearGitReadCaches();
      const result = await callPinnedOrBoundRuntimeActionOr<GitActionResult>(
        pin,
        "git",
        "redoLastHeadChange",
        { args },
        () => ipcRenderer.invoke(IPC.gitRedoLastHeadChange, args),
      );
      clearGitReadCaches();
      return result as GitActionResult;
    },
    getSyncStatus: async (
      args: { laneId: string },
      pin?: OpenProjectBinding | null,
    ): Promise<GitUpstreamSyncStatus> =>
      callPinnedOrBoundRuntimeActionOr<GitUpstreamSyncStatus>(
        pin,
        "git",
        "getSyncStatus",
        { args },
        () => ipcRenderer.invoke(IPC.gitGetSyncStatus, args),
      ),
    getSyncStatuses: async (
      args: GitSyncStatusesArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<GitSyncStatuses> => {
      const laneIds = normalizeSyncStatusLaneIds(args);
      if (laneIds.length === 0) return {};
      const request = { laneIds, skipRecommendation: args.skipRecommendation === true };
      try {
        return await callPinnedOrBoundRuntimeActionOr<GitSyncStatuses>(
          pin,
          "git",
          "getSyncStatuses",
          { args: request },
          () => ipcRenderer.invoke(IPC.gitGetSyncStatuses, request),
        );
      } catch (error) {
        if (!isUnsupportedAdeActionError(error)) throw error;
        return await readLegacySyncStatuses(laneIds, pin);
      }
    },
    getOriginRemote: async (
      args: { laneId: string },
      pin?: OpenProjectBinding | null,
    ): Promise<{ remoteUrl: string | null; branch: string | null }> =>
      callPinnedOrBoundRuntimeActionOr<{
        remoteUrl: string | null;
        branch: string | null;
      }>(pin, "git", "getOriginRemote", { args }, () =>
        ipcRenderer.invoke(IPC.gitGetOriginRemote, args),
      ),
    getOpenPrForBranch: async (
      args: { laneId: string; branch?: string },
      pin?: OpenProjectBinding | null,
    ): Promise<{
      prUrl: string | null;
      prNumber: number | null;
      title: string | null;
      headRefName: string | null;
    }> =>
      callPinnedOrBoundRuntimeActionOr<{
        prUrl: string | null;
        prNumber: number | null;
        title: string | null;
        headRefName: string | null;
      }>(pin, "git", "getOpenPrForBranch", { args }, () =>
        ipcRenderer.invoke(IPC.gitGetOpenPrForBranch, args),
      ),
    sync: async (
      args: GitSyncArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<GitActionResult> => {
      clearGitReadCaches();
      const result = await callPinnedOrBoundRuntimeActionOr<GitActionResult>(
        pin,
        "git",
        "sync",
        { args },
        () => ipcRenderer.invoke(IPC.gitSync, args),
      );
      clearGitReadCaches();
      return result as GitActionResult;
    },
    push: async (
      args: GitPushArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<GitActionResult> => {
      clearGitReadCaches();
      const result = await callPinnedOrBoundRuntimeActionOr<GitActionResult>(
        pin,
        "git",
        "push",
        { args },
        () => ipcRenderer.invoke(IPC.gitPush, args),
      );
      clearGitReadCaches();
      return result as GitActionResult;
    },
    getConflictState: async (
      laneId: string,
      pin?: OpenProjectBinding | null,
    ): Promise<GitConflictState> =>
      callPinnedOrBoundRuntimeActionOr<GitConflictState>(
        pin,
        "git",
        "getConflictState",
        { args: { laneId } },
        () => ipcRenderer.invoke(IPC.gitGetConflictState, { laneId }),
      ),
    rebaseContinue: async (
      args: string | { laneId: string },
      pin?: OpenProjectBinding | null,
    ): Promise<GitActionResult> => {
      const laneId = normalizeLaneIdArg(args);
      return callPinnedOrBoundRuntimeActionOr<GitActionResult>(
        pin,
        "git",
        "rebaseContinue",
        { args: { laneId } },
        () => ipcRenderer.invoke(IPC.gitRebaseContinue, { laneId }),
      );
    },
    rebaseAbort: async (
      args: string | { laneId: string },
      pin?: OpenProjectBinding | null,
    ): Promise<GitActionResult> => {
      const laneId = normalizeLaneIdArg(args);
      return callPinnedOrBoundRuntimeActionOr<GitActionResult>(
        pin,
        "git",
        "rebaseAbort",
        { args: { laneId } },
        () => ipcRenderer.invoke(IPC.gitRebaseAbort, { laneId }),
      );
    },
    mergeContinue: async (
      args: string | { laneId: string },
      pin?: OpenProjectBinding | null,
    ): Promise<GitActionResult> => {
      const laneId = normalizeLaneIdArg(args);
      return callPinnedOrBoundRuntimeActionOr<GitActionResult>(
        pin,
        "git",
        "mergeContinue",
        { args: { laneId } },
        () => ipcRenderer.invoke(IPC.gitMergeContinue, { laneId }),
      );
    },
    mergeAbort: async (
      args: string | { laneId: string },
      pin?: OpenProjectBinding | null,
    ): Promise<GitActionResult> => {
      const laneId = normalizeLaneIdArg(args);
      return callPinnedOrBoundRuntimeActionOr<GitActionResult>(
        pin,
        "git",
        "mergeAbort",
        { args: { laneId } },
        () => ipcRenderer.invoke(IPC.gitMergeAbort, { laneId }),
      );
    },
    mergeBaseIn: async (
      args: GitMergeBaseInArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<GitMergeBaseInResult> => {
      clearGitReadCaches();
      try {
        return await callPinnedOrBoundRuntimeActionOr<GitMergeBaseInResult>(
          pin,
          "git",
          "mergeBaseIn",
          { args },
          () => ipcRenderer.invoke(IPC.gitMergeBaseIn, args),
        );
      } finally {
        clearGitReadCaches();
      }
    },
    listBranches: async (
      args: GitListBranchesArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<GitBranchSummary[]> => {
      if (pin) {
        return callPinnedRuntimeAction<GitBranchSummary[]>(pin, "git", "listBranches", { args });
      }
      const runtime = await callProjectRuntimeActionIfBound<GitBranchSummary[]>(
        "git",
        "listBranches",
        { args },
      );
      if (runtime.handled) return runtime.result;
      return gitBranchesCache.get(boundReadCacheKey(args));
    },
    getUserIdentity: async (
      args: GitGetUserIdentityArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<GitUserIdentity> =>
      callPinnedOrBoundRuntimeActionOr<GitUserIdentity>(
        pin,
        "git",
        "getUserIdentity",
        { args },
        () => ipcRenderer.invoke(IPC.gitGetUserIdentity, args),
      ),
    checkoutBranch: async (
      args: GitCheckoutBranchArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<GitActionResult> => {
      clearGitReadCaches();
      const result = await callPinnedOrBoundRuntimeActionOr<GitActionResult>(
        pin,
        "git",
        "checkoutBranch",
        { args },
        () => ipcRenderer.invoke(IPC.gitCheckoutBranch, args),
      );
      clearGitReadCaches();
      return result as GitActionResult;
    },
  },
  conflicts: {
    getLaneStatus: async (
      args: GetLaneConflictStatusArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<ConflictStatus> =>
      callPinnedOrBoundRuntimeActionOr(pin, "conflicts", "getLaneStatus", { args }, () =>
        ipcRenderer.invoke(IPC.conflictsGetLaneStatus, args),
      ),
    listOverlaps: async (args: ListOverlapsArgs, pin?: OpenProjectBinding | null): Promise<ConflictOverlap[]> =>
      callPinnedOrBoundRuntimeActionOr(pin, "conflicts", "listOverlaps", { args }, () =>
        ipcRenderer.invoke(IPC.conflictsListOverlaps, args),
      ),
    getRiskMatrix: async (pin?: OpenProjectBinding | null): Promise<RiskMatrixEntry[]> =>
      callPinnedOrBoundRuntimeActionOr(pin, "conflicts", "getRiskMatrix", {}, () =>
        ipcRenderer.invoke(IPC.conflictsGetRiskMatrix),
      ),
    runPrediction: async (
      args: RunConflictPredictionArgs = {},
      pin?: OpenProjectBinding | null,
    ): Promise<BatchAssessmentResult> =>
      callPinnedOrBoundRuntimeActionOr(pin, "conflicts", "runPrediction", { args }, () =>
        ipcRenderer.invoke(IPC.conflictsRunPrediction, args),
      ),
    listProposals: async (laneId: string, pin?: OpenProjectBinding | null): Promise<ConflictProposal[]> =>
      callPinnedOrBoundRuntimeActionOr(pin,
        "conflicts",
        "listProposals",
        { args: { laneId } },
        () => ipcRenderer.invoke(IPC.conflictsListProposals, { laneId }),
      ),
    prepareProposal: async (
      args: PrepareConflictProposalArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<ConflictProposalPreview> =>
      callPinnedOrBoundRuntimeActionOr(pin, "conflicts", "prepareProposal", { args }, () =>
        ipcRenderer.invoke(IPC.conflictsPrepareProposal, args),
      ),
    requestProposal: async (
      args: RequestConflictProposalArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<ConflictProposal> =>
      callPinnedOrBoundRuntimeActionOr(pin, "conflicts", "requestProposal", { args }, () =>
        ipcRenderer.invoke(IPC.conflictsRequestProposal, args),
      ),
    applyProposal: async (
      args: ApplyConflictProposalArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<ConflictProposal> =>
      callPinnedOrBoundRuntimeActionOr(pin, "conflicts", "applyProposal", { args }, () =>
        ipcRenderer.invoke(IPC.conflictsApplyProposal, args),
      ),
    undoProposal: async (
      args: UndoConflictProposalArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<ConflictProposal> =>
      callPinnedOrBoundRuntimeActionOr(pin, "conflicts", "undoProposal", { args }, () =>
        ipcRenderer.invoke(IPC.conflictsUndoProposal, args),
      ),
    onEvent: subscribeConflictEvents,
  },
  // Direct GitHub reads with the ADE account's GitHub App sign-in. Account-
  // scoped: no machine is involved, so no pin; this window's main process
  // reads api.github.com and keeps the token (githubDirectIpc.ts).
  adeCloud: adeCloudBridge,
  githubDirect: {
    request: async <O extends GithubDirectOp>(
      request: Extract<GithubDirectRequest, { op: O }>,
      options?: GithubDirectRequestOptions,
    ): Promise<GithubDirectResult<GithubDirectData[O]>> =>
      ipcRenderer.invoke(IPC.githubDirectRequest, request, options ?? {}),
    getState: async (): Promise<GithubDirectClientState> => ipcRenderer.invoke(IPC.githubDirectGetState),
  },
  github: {
    getStatus: async (opts?: {
      forceRefresh?: boolean;
    }, pin?: OpenProjectBinding | null): Promise<GitHubStatus> => {
      // A pinned read asks that machine's runtime directly. It never reads or
      // fills `githubStatusCache`, which holds the unpinned path's answer.
      if (pin) {
        return callPinnedRuntimeAction<GitHubStatus>(pin, "github", "getStatus", { args: opts ?? {} });
      }
      if (opts?.forceRefresh) githubStatusCache.clear();
      return callProjectRuntimeActionOr(
        "github",
        "getStatus",
        { args: opts ?? {} },
        () =>
          opts?.forceRefresh
            ? clearAround(
                () => githubStatusCache.clear(),
                () => ipcRenderer.invoke(IPC.githubGetStatus, opts ?? {}),
              )
            : githubStatusCache.get(),
      );
    },
    // Deliberately not cached: a stale "you may proceed" is the answer that
    // burned the quota. The read is free, so there is nothing to save.
    getRequestBudget: async (pin?: OpenProjectBinding | null): Promise<GitHubRequestBudget> =>
      callPinnedOrBoundRuntimeActionOr(pin, "github", "getRequestBudget", {}, () =>
        ipcRenderer.invoke(IPC.githubGetRequestBudget),
      ),
    isRepoStarred: async (pin?: OpenProjectBinding | null): Promise<GitHubRepoStarState> =>
      callPinnedOrBoundRuntimeActionOr(pin, "github", "isRepoStarred", {}, () =>
        ipcRenderer.invoke(IPC.githubIsRepoStarred),
      ),
    getRemoteStatus: async (opts?: {
      forceRefresh?: boolean;
    }, pin?: OpenProjectBinding | null): Promise<GitHubRemoteStatus> => {
      return callPinnedOrBoundRuntimeActionOr(pin,
        "github",
        "getRemoteStatus",
        { args: opts ?? {} },
        () =>
          opts?.forceRefresh
            ? clearAround(
                () => githubRemoteStatusCache.clear(),
                () => ipcRenderer.invoke(IPC.githubGetRemoteStatus, opts ?? {}),
              )
            : githubRemoteStatusCache.get(),
      );
    },
    // The credential writes below still drop the unpinned caches when pinned: a
    // pin can name This computer's own runtime, and a stale cached status
    // costs one extra read where a kept one would show a removed credential.
    setToken: async (token: string, pin?: OpenProjectBinding | null): Promise<GitHubSetTokenResult> =>
      clearAround(
        () => {
          githubStatusCache.clear();
          githubRemoteStatusCache.clear();
          githubAppInstallationStatusCache.clear();
        },
        () =>
          callPinnedOrBoundRuntimeActionOr(pin, "github", "setToken", { arg: token }, () =>
            ipcRenderer.invoke(IPC.githubSetToken, { token }),
          ),
      ),
    clearToken: async (pin?: OpenProjectBinding | null): Promise<GitHubStatus> =>
      clearAround(
        () => {
          githubStatusCache.clear();
          githubRemoteStatusCache.clear();
          githubAppInstallationStatusCache.clear();
        },
        () =>
          callPinnedOrBoundRuntimeActionOr(pin, "github", "clearToken", {}, () =>
            ipcRenderer.invoke(IPC.githubClearToken),
          ),
      ),
    // Shares this machine's gh login with the ADE account, or takes the gh
    // login off the account. Runs on the pinned machine: its gh login, its
    // credential store, its brain's account vault.
    setGhAccountSharing: async (
      args: { enabled: boolean },
      pin?: OpenProjectBinding | null,
    ): Promise<GitHubStatus> =>
      clearAround(
        () => {
          githubStatusCache.clear();
          githubRemoteStatusCache.clear();
        },
        () =>
          callPinnedOrBoundRuntimeActionOr(pin, "github", "setGhAccountSharing", { args }, () =>
            ipcRenderer.invoke(IPC.githubSetGhAccountSharing, args),
          ),
      ),
    // Opts this computer out of adopting the account's shared `gh` login or PAT,
    // or opts it back in. Runs on the pinned machine.
    setAccountCredentialOnComputer: async (
      args: { kind: "gh" | "pat"; enabled: boolean },
      pin?: OpenProjectBinding | null,
    ): Promise<GitHubStatus> =>
      clearAround(
        () => {
          githubStatusCache.clear();
          githubRemoteStatusCache.clear();
        },
        () =>
          callPinnedOrBoundRuntimeActionOr(pin, "github", "setAccountCredentialOnComputer", { args }, () =>
            ipcRenderer.invoke(IPC.githubSetAccountCredentialOnComputer, args),
          ),
      ),
    getAppUserAuthStatus: async (pin?: OpenProjectBinding | null): Promise<GitHubAppUserAuthStatus> =>
      callPinnedOrBoundRuntimeActionOr(pin, "github", "getAppUserAuthStatus", {}, () =>
        ipcRenderer.invoke(IPC.githubGetAppUserAuthStatus),
      ),
    startAppUserDeviceAuth: async (pin?: OpenProjectBinding | null): Promise<GitHubAppDeviceAuthStartResult> =>
      callPinnedOrBoundRuntimeActionOr(pin, "github", "startAppUserDeviceAuth", {}, () =>
        ipcRenderer.invoke(IPC.githubStartAppUserDeviceAuth),
      ),
    pollAppUserDeviceAuth: async (
      args: { sessionId: string },
      pin?: OpenProjectBinding | null,
    ): Promise<GitHubAppDeviceAuthPollResult> =>
      clearAround(
        () => {
          githubAppInstallationStatusCache.clear();
        },
        () =>
          callPinnedOrBoundRuntimeActionOr(pin, "github", "pollAppUserDeviceAuth", { args }, () =>
            ipcRenderer.invoke(IPC.githubPollAppUserDeviceAuth, args),
          ),
      ),
    clearAppUserAuth: async (pin?: OpenProjectBinding | null): Promise<GitHubAppUserAuthStatus> =>
      clearAround(
        () => {
          githubAppInstallationStatusCache.clear();
        },
        () =>
          callPinnedOrBoundRuntimeActionOr(pin, "github", "clearAppUserAuth", {}, () =>
            ipcRenderer.invoke(IPC.githubClearAppUserAuth),
          ),
      ),
    // The ADE account's GitHub App sign-in. Account-scoped: it lives in the
    // account directory, not on a machine, so these take no pin and always
    // go to this window's main process (registerGithubAccountAppIpc.ts).
    getAccountAppStatus: async (): Promise<GitHubAccountAppAccountStatus> =>
      ipcRenderer.invoke(IPC.githubGetAccountAppStatus),
    startAccountAppSignIn: async (): Promise<GitHubAccountAppSignInStartResult> =>
      ipcRenderer.invoke(IPC.githubStartAccountAppSignIn),
    readAccountAppSignIn: async (args: { signInId: string }): Promise<GitHubAccountAppSignInReadResult> => {
      const result = await ipcRenderer.invoke(IPC.githubReadAccountAppSignIn, args) as GitHubAccountAppSignInReadResult;
      if (result.ok && result.status === "done") {
        githubStatusCache.clear();
        githubAppInstallationStatusCache.clear();
      }
      return result;
    },
    signOutAccountApp: async (): Promise<GitHubAccountAppSignOutResult> =>
      clearAround(
        () => {
          githubStatusCache.clear();
          githubAppInstallationStatusCache.clear();
        },
        () => ipcRenderer.invoke(IPC.githubSignOutAccountApp),
      ),
    detectRepo: async (pin?: OpenProjectBinding | null): Promise<{ owner: string; name: string } | null> => {
      if (pin) {
        return callPinnedRuntimeAction<{ owner: string; name: string } | null>(pin, "github", "detectRepo");
      }
      const runtime = await callProjectRuntimeActionIfBound<{
        owner: string;
        name: string;
      } | null>("github", "detectRepo", {});
      if (runtime.handled) return runtime.result;
      const status = await githubStatusCache.get();
      return status.repo;
    },
    listRepoIssues: async (args: {
      owner?: string;
      name?: string;
      state?: "open" | "closed" | "all";
      since?: string;
    } = {}, pin?: OpenProjectBinding | null): Promise<GitHubIssueLike[]> =>
      callPinnedOrBoundRuntimeActionOr(pin, "github", "listRepoIssues", { args }, () =>
        ipcRenderer.invoke(IPC.githubListRepoIssues, args),
      ),
    getIssue: async (args: {
      owner?: string;
      name?: string;
      number: number;
    }, pin?: OpenProjectBinding | null): Promise<GitHubIssueLike | null> =>
      callPinnedOrBoundRuntimeActionOr(pin, "github", "getIssue", { args }, () =>
        ipcRenderer.invoke(IPC.githubGetIssue, args),
      ),
    getRepoIssueSummary: async (args: { owner: string; name: string }, pin?: OpenProjectBinding | null): Promise<GitHubRepoIssueSummary> =>
      callPinnedOrBoundRuntimeActionOr(pin, "github", "getRepoIssueSummary", { args }, () =>
        ipcRenderer.invoke(IPC.githubGetRepoIssueSummary, args),
      ),
    listRepoIssueList: async (args: { owner: string; name: string; state: "open" | "closed" | "all" }, pin?: OpenProjectBinding | null): Promise<GitHubIssueLike[]> =>
      callPinnedOrBoundRuntimeActionOr(pin, "github", "listRepoIssueList", { args }, () =>
        ipcRenderer.invoke(IPC.githubListRepoIssueList, args),
      ),
    createIssue: async (args: { owner: string; name: string; input: GitHubIssueCreateInput }, pin?: OpenProjectBinding | null): Promise<GitHubIssueCreateResult> =>
      callPinnedOrBoundRuntimeActionOr(pin, "github", "createIssue", { args }, () =>
        ipcRenderer.invoke(IPC.githubCreateIssue, args),
      ),
    listIssueTemplates: async (args: { owner: string; name: string }, pin?: OpenProjectBinding | null): Promise<GitHubIssueTemplateSet> =>
      callPinnedOrBoundRuntimeActionOr(pin, "github", "listIssueTemplates", { args }, () =>
        ipcRenderer.invoke(IPC.githubListIssueTemplates, args),
      ),
    listIssueTypes: async (args: { owner: string; name: string }, pin?: OpenProjectBinding | null): Promise<GitHubIssueTypeOption[]> =>
      callPinnedOrBoundRuntimeActionOr(pin, "github", "listIssueTypes", { args }, () =>
        ipcRenderer.invoke(IPC.githubListIssueTypes, args),
      ),
    getIssueWriteAccess: async (args: { owner: string; name: string; force?: boolean }, pin?: OpenProjectBinding | null): Promise<GitHubIssueWriteAccess> =>
      callPinnedOrBoundRuntimeActionOr(pin, "github", "getIssueWriteAccess", { args }, () =>
        ipcRenderer.invoke(IPC.githubGetIssueWriteAccess, args),
      ),
    updateIssue: async (args: { owner: string; name: string; number: number; patch: GitHubIssuePatch }, pin?: OpenProjectBinding | null): Promise<GitHubIssueLike | null> =>
      callPinnedOrBoundRuntimeActionOr(pin, "github", "updateIssue", { args }, () =>
        ipcRenderer.invoke(IPC.githubUpdateIssue, args),
      ),
    commentOnIssue: async (args: { owner: string; name: string; number: number; body: string }, pin?: OpenProjectBinding | null): Promise<GitHubIssueCommentLike | null> =>
      callPinnedOrBoundRuntimeActionOr(pin, "github", "commentOnIssue", { args }, () =>
        ipcRenderer.invoke(IPC.githubCommentOnIssue, args),
      ),
    listRepoMilestones: async (args: { owner: string; name: string }, pin?: OpenProjectBinding | null): Promise<Array<{ number: number; title: string }>> =>
      callPinnedOrBoundRuntimeActionOr(pin, "github", "listRepoMilestones", { args }, () =>
        ipcRenderer.invoke(IPC.githubListRepoMilestones, args),
      ),
    listIssueComments: async (args: { owner: string; name: string; number: number }, pin?: OpenProjectBinding | null): Promise<GitHubIssueCommentLike[]> =>
      callPinnedOrBoundRuntimeActionOr(pin, "github", "listIssueComments", { args }, () =>
        ipcRenderer.invoke(IPC.githubListIssueComments, args),
      ),
    listRepoAutolinks: async (args: {
      owner?: string;
      name?: string;
    } = {}, pin?: OpenProjectBinding | null): Promise<GitHubAutolink[]> =>
      callPinnedOrBoundRuntimeActionOr(pin, "github", "listRepoAutolinks", { args }, () =>
        ipcRenderer.invoke(IPC.githubListRepoAutolinks, args),
      ),
    getAppInstallationStatus: async (args: {
      owner?: string;
      name?: string;
      forceRefresh?: boolean;
      /** A person pressed Refresh: implies `forceRefresh`. */
      userRequested?: boolean;
    } = {}, pin?: OpenProjectBinding | null): Promise<GitHubAppInstallationStatus> => {
      const cacheArgs = { owner: args.owner, name: args.name };
      const forceRefresh = args.forceRefresh === true || args.userRequested === true;
      const requestArgs = {
        ...cacheArgs,
        ...(forceRefresh ? { forceRefresh: true } : {}),
        ...(args.userRequested ? { userRequested: true } : {}),
      };
      // Pinned reads skip the installation cache, which is keyed by repo only
      // and holds the unpinned path's answer.
      if (pin) {
        return callPinnedRuntimeAction<GitHubAppInstallationStatus>(
          pin,
          "github",
          "getAppInstallationStatus",
          { args: requestArgs },
        );
      }
      const cacheKey = serializeIpcCacheArgs(cacheArgs);
      if (forceRefresh) {
        githubAppInstallationStatusCache.clear(cacheKey);
        return callProjectRuntimeActionOr(
          "github",
          "getAppInstallationStatus",
          { args: requestArgs },
          () => ipcRenderer.invoke(IPC.githubGetAppInstallationStatus, requestArgs),
        );
      }
      return callProjectRuntimeActionOr(
        "github",
        "getAppInstallationStatus",
        { args: requestArgs },
        () => githubAppInstallationStatusCache.get(cacheKey),
      );
    },
    createRepoAutolink: async (args: {
      owner?: string;
      name?: string;
      keyPrefix: string;
      urlTemplate: string;
      isAlphanumeric?: boolean;
    }, pin?: OpenProjectBinding | null): Promise<GitHubAutolink> =>
      callPinnedOrBoundRuntimeActionOr(pin, "github", "createRepoAutolink", { args }, () =>
        ipcRenderer.invoke(IPC.githubCreateRepoAutolink, args),
      ),
    listRepoLabels: async (args: {
      owner: string;
      name: string;
    }, pin?: OpenProjectBinding | null): Promise<Array<{ name: string; color?: string }>> =>
      callPinnedOrBoundRuntimeActionOr(pin, "github", "listRepoLabels", { args }, () =>
        ipcRenderer.invoke(IPC.githubListRepoLabels, args),
      ),
    listRepoCollaborators: async (args: {
      owner: string;
      name: string;
    }, pin?: OpenProjectBinding | null): Promise<Array<{ login: string; avatarUrl?: string }>> =>
      callPinnedOrBoundRuntimeActionOr(pin,
        "github",
        "listRepoCollaborators",
        { args },
        () => ipcRenderer.invoke(IPC.githubListRepoCollaborators, args),
      ),
    listMyRepos: async (
      input: ListMyGitHubReposInput = {},
      pin?: OpenProjectBinding | null,
    ): Promise<ListMyGitHubReposResult> => {
      if (pin?.kind === "remote") {
        return ipcRenderer.invoke(IPC.remoteRuntimeListMyGitHubRepos, { id: pin.targetId, input });
      }
      if (pin) return ipcRenderer.invoke(IPC.githubListMyRepos, input);
      noteDefaultMachineRoute("github", "listMyRepos", "github.listMyRepos");
      const binding = await getRemoteProjectBinding({ fresh: true });
      if (binding) {
        return ipcRenderer.invoke(IPC.remoteRuntimeListMyGitHubRepos, {
          id: binding.targetId,
          input,
        });
      }
      return ipcRenderer.invoke(IPC.githubListMyRepos, input);
    },
    publishCurrentProject: async (
      input: PublishProjectInput,
      pin?: OpenProjectBinding | null,
    ): Promise<PublishProjectResult> =>
      clearAround(
        () => {
          githubStatusCache.clear();
          githubRemoteStatusCache.clear();
          githubAppInstallationStatusCache.clear();
        },
        () =>
          callPinnedOrBoundRuntimeActionOr(pin,
            "github",
            "publishCurrentProject",
            { args: input },
            () => ipcRenderer.invoke(IPC.githubPublishCurrentProject, input),
          ),
      ),
    onStatusChanged: (cb: (status: GitHubStatus) => void, pin?: OpenProjectBinding | null): (() => void) => {
      const removePinned = subscribePinnedFanoutEvents(pin, remoteGitHubStatusChangedFanout, cb, "github.onStatusChanged");
      if (removePinned) return removePinned;
      const listener = (
        _event: Electron.IpcRendererEvent,
        payload: GitHubStatus,
      ) => {
        githubStatusCache.clear();
        githubRemoteStatusCache.clear();
        githubAppInstallationStatusCache.clear();
        cb(payload);
      };
      ipcRenderer.on(IPC.githubStatusChanged, listener);
      const removeRemote = subscribeRemoteGitHubStatusChangedEvents(cb);
      return () => {
        removeRemote();
        ipcRenderer.removeListener(IPC.githubStatusChanged, listener);
      };
    },
  },
  jira: {
    getConnectionStatus: async (pin?: OpenProjectBinding | null): Promise<JiraConnectionStatus> =>
      callPinnedOrBoundRuntimeActionOr(pin, "jira", "getConnectionStatus", {}, async () => {
        throw new Error(`Jira needs a connected ${BRAND.NAME} runtime.`);
      }),
    connect: async (args: JiraConnectArgs, pin?: OpenProjectBinding | null): Promise<JiraConnectionStatus> =>
      callPinnedOrBoundRuntimeActionOr(pin, "jira", "connect", { args }, async () => {
        throw new Error(`Jira needs a connected ${BRAND.NAME} runtime.`);
      }),
    disconnect: async (pin?: OpenProjectBinding | null): Promise<JiraConnectionStatus> =>
      callPinnedOrBoundRuntimeActionOr(pin, "jira", "disconnect", {}, async () => {
        throw new Error(`Jira needs a connected ${BRAND.NAME} runtime.`);
      }),
    listProjects: async (args: { query?: string } = {}, pin?: OpenProjectBinding | null): Promise<JiraProject[]> =>
      callPinnedOrBoundRuntimeActionOr(pin, "jira", "listProjects", { args }, async () => {
        throw new Error(`Jira needs a connected ${BRAND.NAME} runtime.`);
      }),
    listIssues: async (args: JiraListIssuesArgs = {}, pin?: OpenProjectBinding | null): Promise<JiraIssuePage> =>
      callPinnedOrBoundRuntimeActionOr(pin, "jira", "listIssues", { args }, async () => {
        throw new Error(`Jira needs a connected ${BRAND.NAME} runtime.`);
      }),
    getIssue: async (args: { key: string }, pin?: OpenProjectBinding | null): Promise<JiraIssueDetail> =>
      callPinnedOrBoundRuntimeActionOr(pin, "jira", "getIssue", { args }, async () => {
        throw new Error(`Jira needs a connected ${BRAND.NAME} runtime.`);
      }),
    listComments: async (args: { key: string; cursor: string | null }, pin?: OpenProjectBinding | null): Promise<{ comments: JiraComment[]; nextCursor: string | null }> =>
      callPinnedOrBoundRuntimeActionOr(pin, "jira", "listComments", { args }, async () => {
        throw new Error(`Jira needs a connected ${BRAND.NAME} runtime.`);
      }),
    addComment: async (args: { key: string; body: string }, pin?: OpenProjectBinding | null): Promise<JiraComment> =>
      callPinnedOrBoundRuntimeActionOr(pin, "jira", "addComment", { args }, async () => {
        throw new Error(`Jira needs a connected ${BRAND.NAME} runtime.`);
      }),
    updateIssue: async (args: JiraUpdateIssueArgs, pin?: OpenProjectBinding | null): Promise<void> =>
      callPinnedOrBoundRuntimeActionOr(pin, "jira", "updateIssue", { args }, async () => {
        throw new Error(`Jira needs a connected ${BRAND.NAME} runtime.`);
      }),
    listTransitions: async (args: { key: string }, pin?: OpenProjectBinding | null): Promise<JiraTransition[]> =>
      callPinnedOrBoundRuntimeActionOr(pin, "jira", "listTransitions", { args }, async () => {
        throw new Error(`Jira needs a connected ${BRAND.NAME} runtime.`);
      }),
    transitionIssue: async (args: { key: string; transitionId: string }, pin?: OpenProjectBinding | null): Promise<void> =>
      callPinnedOrBoundRuntimeActionOr(pin, "jira", "transitionIssue", { args }, async () => {
        throw new Error(`Jira needs a connected ${BRAND.NAME} runtime.`);
      }),
    listAssignableUsers: async (args: { projectKey?: string; key?: string; query?: string } = {}, pin?: OpenProjectBinding | null): Promise<JiraUser[]> =>
      callPinnedOrBoundRuntimeActionOr(pin, "jira", "listAssignableUsers", { args }, async () => {
        throw new Error(`Jira needs a connected ${BRAND.NAME} runtime.`);
      }),
    listLabels: async (args: { query?: string } = {}, pin?: OpenProjectBinding | null): Promise<string[]> =>
      callPinnedOrBoundRuntimeActionOr(pin, "jira", "listLabels", { args }, async () => {
        throw new Error(`Jira needs a connected ${BRAND.NAME} runtime.`);
      }),
    getCreateMeta: async (args: { projectKey: string }, pin?: OpenProjectBinding | null): Promise<JiraCreateMeta> =>
      callPinnedOrBoundRuntimeActionOr(pin, "jira", "getCreateMeta", { args }, async () => {
        throw new Error(`Jira needs a connected ${BRAND.NAME} runtime.`);
      }),
    createIssue: async (args: JiraCreateIssueArgs, pin?: OpenProjectBinding | null): Promise<JiraCreateIssueResult> =>
      callPinnedOrBoundRuntimeActionOr(pin, "jira", "createIssue", { args }, async () => {
        throw new Error(`Jira needs a connected ${BRAND.NAME} runtime.`);
      }),
  },
  // Contract C2 (shared/machineAddress.ts): an address for one machine of the
  // account, by machine key. Never reads or changes the tab's machine.
  machines: {
    connect: (machineKey: string, options?: MachineConnectOptions): Promise<MachineConnectResult> =>
      ipcRenderer.invoke(IPC.machinesConnect, {
        machineKey,
        connect: options?.connect !== false,
        background: options?.background === true,
        ...(options?.forceWakeCheck === true ? { forceWakeCheck: true } : {}),
      }),
    addressFor: (machineKey: string): Promise<MachineAddress | null> =>
      ipcRenderer.invoke(IPC.machinesAddressFor, { machineKey }),
  },
  // Machine-owned ADE account (Clerk identity). Token-free surface only — the
  // raw bearer stays in the main process and is never exposed here.
  account: {
    status: (): Promise<AdeAccountStatus> =>
      ipcRenderer.invoke(IPC.accountStatus),
    startLogin: (): Promise<AdeAccountLoginStart> =>
      ipcRenderer.invoke(IPC.accountStartLogin),
    pollLogin: (args: { sessionId: string }): Promise<AdeAccountLoginPoll> =>
      ipcRenderer.invoke(IPC.accountPollLogin, args),
    cancelLogin: (args: { sessionId: string }): Promise<AdeAccountStatus> =>
      ipcRenderer.invoke(IPC.accountCancelLogin, args),
    startDeviceLogin: (): Promise<AdeAccountDeviceLoginStart> =>
      ipcRenderer.invoke(IPC.accountStartDeviceLogin),
    pollDeviceLogin: (args: { sessionId: string }): Promise<AdeAccountDeviceLoginPoll> =>
      ipcRenderer.invoke(IPC.accountPollDeviceLogin, args),
    cancelDeviceLogin: (args: { sessionId: string }): Promise<AdeAccountStatus> =>
      ipcRenderer.invoke(IPC.accountCancelDeviceLogin, args),
    signOut: (): Promise<AdeAccountStatus> =>
      ipcRenderer.invoke(IPC.accountSignOut),
    // Account level, no pin: main deletes the account with its own token.
    deleteAccount: (): Promise<AdeAccountStatus> =>
      ipcRenderer.invoke(IPC.accountDelete),
    listMachines: (): Promise<AdeAccountMachinesResult> =>
      ipcRenderer.invoke(IPC.accountListMachines),
    getMachineInventory: async (
      machineKey?: string,
      pin?: OpenProjectBinding | null,
    ): Promise<MachineInventoryDetail> => {
      const hasExplicitMachineKey = Boolean(machineKey?.trim());
      const normalizedMachineKey = hasExplicitMachineKey
        ? machineKey!.trim()
        : (await ipcRenderer.invoke(IPC.accountGetLocalMachineIdentity)).machineKey;
      // “This Mac” has no explicit machine key. Its inventory belongs to the
      // Electron host that rendered the account page, not to the selected
      // project's runtime, so keep this path on local main-process IPC.
      if (!hasExplicitMachineKey) {
        return ipcRenderer.invoke(IPC.accountGetMachineInventory, {
          machineKey: normalizedMachineKey,
        });
      }
      const request = { args: { machineKey: normalizedMachineKey } };
      if (pin) {
        return callPinnedRuntimeAction<MachineInventoryDetail>(
          pin,
          "account",
          "getMachineInventory",
          request,
        );
      }
      return ipcRenderer.invoke(IPC.accountGetMachineInventory, { machineKey: normalizedMachineKey });
    },
    /**
     * One computer's routes, read on that computer. `machineKey` omitted (or
     * this computer's key) asks the local brain; any other key goes over the
     * live paired connection to that computer, resolved in main.
     */
    getAvatarDataUrl: (): Promise<string | null> =>
      ipcRenderer.invoke(IPC.accountGetAvatarDataUrl),
    getConnectionRoutes: (args?: {
      machineKey?: string | null;
      refresh?: boolean;
    }): Promise<MachineConnectionRoutes> =>
      ipcRenderer.invoke(IPC.accountGetConnectionRoutes, args ?? {}),
    setRelayEnabled: (args: {
      machineKey?: string | null;
      enabled: boolean;
    }): Promise<MachineConnectionRoutes> =>
      ipcRenderer.invoke(IPC.accountSetRelayEnabled, args),
    renameMachine: (machineKey: string, customName: string | null): Promise<AdeAccountMachine> =>
      ipcRenderer.invoke(IPC.accountRenameMachine, { machineKey, customName }),
    getLocalMachineIdentity: (): Promise<AdeAccountLocalMachineIdentity> =>
      ipcRenderer.invoke(IPC.accountGetLocalMachineIdentity),
    pairMachine: (machineKey: string): Promise<AdeAccountMachinePairResult> =>
      ipcRenderer.invoke(IPC.accountPairMachine, { machineKey }),
    onPairMachineProgress: (
      cb: (progress: AdeAccountPairMachineProgress) => void,
    ): (() => void) => {
      const listener = (
        _event: Electron.IpcRendererEvent,
        progress: AdeAccountPairMachineProgress,
      ) => cb(progress);
      ipcRenderer.on(IPC.accountPairMachineProgress, listener);
      return () =>
        ipcRenderer.removeListener(IPC.accountPairMachineProgress, listener);
    },
    removeMachine: (machineKey: string): Promise<AdeAccountMachineRemovalResult> =>
      ipcRenderer.invoke(IPC.accountRemoveMachine, { machineKey }),
    wipeMachine: (machineKey: string): Promise<AdeAccountMachineRemovalResult> =>
      ipcRenderer.invoke(IPC.accountWipeMachine, { machineKey }),
    // Account calls: one account-wide answer, so no pin.
    forgetMachine: (machineKey: string): Promise<AdeAccountMachineForgetResult> =>
      ipcRenderer.invoke(IPC.accountForgetMachine, { machineKey }),
    unforgetMachine: (machineKey: string): Promise<AdeAccountMachineUnforgetResult> =>
      ipcRenderer.invoke(IPC.accountUnforgetMachine, { machineKey }),
    removeThisComputer: (): Promise<AdeAccountThisComputerRemovalResult> =>
      ipcRenderer.invoke(IPC.accountRemoveThisComputer),
    repairMachinePairing: (): Promise<AdeAccountMachinePairingRepairResult> =>
      ipcRenderer.invoke(IPC.accountRepairMachinePairing),
    startSyncHost: (): Promise<AdeAccountSyncHostStartResult> =>
      ipcRenderer.invoke(IPC.accountStartSyncHost),
    repairSession: (): Promise<AdeAccountSessionRepairResult> =>
      ipcRenderer.invoke(IPC.accountRepairSession),
  },
  // Account-wide: the key lives in the account vault and a new box joins the
  // account, so none of these take a pin.
  /** Whether ADE Cloud exists for this account (`renderer/state/cloudAccess.ts`). */
  cloudAccess: {
    read: (): Promise<CloudAccessIpcAnswer> => ipcRenderer.invoke(IPC.cloudGetAccess),
    onChanged: (cb: () => void): (() => void) => cloudStatusChangedFanout(() => cb()),
  },
  cloud: {
    getStatus: (): Promise<CloudStatus | null> => ipcRenderer.invoke(IPC.cloudGetStatus),
    onCreateProgress: (cb: (progress: CloudCreateProgress) => void): (() => void) => {
      const listener = (_event: Electron.IpcRendererEvent, progress: CloudCreateProgress) => cb(progress);
      ipcRenderer.on(IPC.cloudCreateProgress, listener);
      return () => ipcRenderer.removeListener(IPC.cloudCreateProgress, listener);
    },
    cancelCreate: (requestId: string): Promise<{ cancelled: boolean }> =>
      ipcRenderer.invoke(IPC.cloudCancelCreate, { requestId }),
    listMachines: (): Promise<CloudMachinesResult | null> => ipcRenderer.invoke(IPC.cloudListMachines),
    /** True while this window is in front and the person moved or typed in the last few minutes. */
    personIsHere: (): Promise<boolean> => ipcRenderer.invoke(IPC.cloudPersonIsHere),
    /** The person's "Push all work to GitHub" (Delete lane): wakes the computer (use, metered) and pushes its lanes' work. */
    pushAllWork: (instanceId: string): Promise<CloudMachineActionResult> =>
      ipcRenderer.invoke(IPC.cloudPushAllWork, { instanceId }),
    /** The account's lane backups (of one lane): read with no wake and no hours. */
    laneBackups: (laneId?: string | null): Promise<CloudLaneBackup[]> => ipcRenderer.invoke(IPC.cloudLaneBackups, { laneId: laneId ?? null }),
    /** Saves a lane backup's patch where the person picks; `savedTo` null when they cancel. */
    saveLaneBackupPatch: (machineKey: string, laneId: string): Promise<{ savedTo: string | null }> =>
      ipcRenderer.invoke(IPC.cloudLaneBackupSavePatch, { machineKey, laneId }),
    /** Puts a lane backup on a new branch of the clone at `projectRoot` on this computer; never pushes. */
    laneBackupToBranch: (machineKey: string, laneId: string, projectRoot: string): Promise<{ branch: string }> =>
      ipcRenderer.invoke(IPC.cloudLaneBackupToBranch, { machineKey, laneId, projectRoot }),
    /** Deletes a lane backup for good (only once no computer holds its machine key). */
    forgetLaneBackup: (machineKey: string, laneId: string): Promise<{ deleted: number }> =>
      ipcRenderer.invoke(IPC.cloudLaneBackupForget, { machineKey, laneId }),
    /** "Keep it" on an idle cleanup warning: restarts the computer's idle clock, no wake. Account level, by its ADE Cloud id. */
    keepIdleComputer: (instanceId: string): Promise<{ ok: boolean; message?: string }> =>
      ipcRenderer.invoke(IPC.cloudKeepIdleComputer, { instanceId }),
    /** A lane computer's live status for its status menu; never wakes it. Account level, by its ADE Cloud id. */
    computerStatus: (instanceId: string): Promise<CloudComputerStatus | null> =>
      ipcRenderer.invoke(IPC.cloudComputerStatus, { instanceId }),
    /** The life of a lane's computer (`CloudLaneLifeCallRequest`): account level, so no pin. */
    laneLife: <M extends CloudLaneLifeMethod>(request: CloudLaneLifeCallRequest<M>): Promise<CloudLaneLifeResults[M]> =>
      ipcRenderer.invoke(IPC.cloudLaneLifeCall, request),
    /** On the lane's own computer, through its pin: the brain there refuses a call meant for another one. */
    clearCaches: (pin: OpenProjectBinding, instanceId: string): Promise<{ freedGb: number }> =>
      callPinnedRuntimeAction<{ freedGb: number }>(pin, "cloud", "clear_caches", { args: { machine: instanceId } }),
    /** The person's answer to an agent's size request, on the chat's own machine (`pin`): the card is marked answered and the agent told. */
    answerTierRequest: (pin: OpenProjectBinding, args: CloudTierRequestAnswerArgs): Promise<{ answered: boolean; toldAgent: boolean }> =>
      callPinnedRuntimeAction<{ answered: boolean; toldAgent: boolean }>(pin, "cloud", "tier_request_answer", { args }),
    // A kept ADE Cloud lane moved to a machine: `pin` is the DESTINATION project's binding, and
    // the start, its progress reads and the preview all go to that one brain.
    previewKeptLaneRestore: (args: CloudKeptLaneRestorePreviewArgs, pin?: OpenProjectBinding | null): Promise<CloudKeptLaneRestorePreview> =>
      callPinnedOrBoundRuntimeActionOr(pin, "cloud", "kept_lane_move_preview", { args }, () =>
        ipcRenderer.invoke(IPC.cloudPreviewKeptLaneRestore, args)),
    restoreKeptLane: (args: CloudKeptLaneRestoreArgs, pin?: OpenProjectBinding | null): Promise<CloudKeptLaneRestoreRecord> =>
      callPinnedOrBoundRuntimeActionOr(pin, "cloud", "kept_lane_move", { args }, () =>
        ipcRenderer.invoke(IPC.cloudRestoreKeptLane, args)),
    getKeptLaneRestore: (args: CloudKeptLaneRestoreGetArgs, pin?: OpenProjectBinding | null): Promise<CloudKeptLaneRestoreRecord | null> =>
      callPinnedOrBoundRuntimeActionOr(pin, "cloud", "kept_lane_move_status", { args }, () =>
        ipcRenderer.invoke(IPC.cloudGetKeptLaneRestore, args)),
    onLaneJob: (cb: (job: CloudLaneJobSnapshot) => void): (() => void) => {
      const listener = (_event: Electron.IpcRendererEvent, job: CloudLaneJobSnapshot) => cb(job);
      ipcRenderer.on(IPC.cloudLaneJobEvent, listener);
      return () => ipcRenderer.removeListener(IPC.cloudLaneJobEvent, listener);
    },
    // The CTO's home on ADE Cloud. Account level and made by this app, like a
    // new computer; the computer it makes is then addressed by its own pin.
    ctoHome: <M extends CtoCloudHomeMethod>(request: { method: M; args: CtoCloudHomeCallArgs[M] }): Promise<CtoCloudHomeCallResult[M]> =>
      ipcRenderer.invoke(IPC.ctoCloudHomeCall, request),
    onCtoHomeEvent: (cb: (event: CtoCloudHomeEvent) => void): (() => void) => {
      const listener = (_event: Electron.IpcRendererEvent, event: CtoCloudHomeEvent) => cb(event);
      ipcRenderer.on(IPC.ctoCloudHomeEvent, listener);
      return () => ipcRenderer.removeListener(IPC.ctoCloudHomeEvent, listener);
    },
    // Contract C3 (shared/laneComputer.ts): a lane follows its computer. Account level, by lane id.
    laneComputer: (laneId: string): Promise<LaneComputer | null> => ipcRenderer.invoke(IPC.cloudLaneComputer, { laneId }),
    followLane: (laneId: string, options?: { connect?: boolean }): Promise<LaneFollowResult> =>
      ipcRenderer.invoke(IPC.cloudFollowLane, { laneId, connect: options?.connect !== false }),
    onLaneMoved: (cb: (move: LaneMovedEvent) => void): (() => void) => {
      const listener = (_event: Electron.IpcRendererEvent, move: LaneMovedEvent) => cb(move);
      ipcRenderer.on(IPC.cloudLaneMoved, listener);
      return () => ipcRenderer.removeListener(IPC.cloudLaneMoved, listener);
    },
    machineAction: (args: CloudMachineActionArgs): Promise<CloudMachineActionResult | null> =>
      ipcRenderer.invoke(IPC.cloudMachineAction, args),
    getAgentLimits: (): Promise<CloudAgentLimits | null> => ipcRenderer.invoke(IPC.cloudGetAgentLimits),
    setAgentLimits: (limits: Partial<CloudAgentLimits>): Promise<CloudAgentLimits | null> =>
      ipcRenderer.invoke(IPC.cloudSetAgentLimits, { limits }),
    setExtraHours: (enabled: boolean): Promise<CloudAccountState | null> => ipcRenderer.invoke(IPC.cloudSetExtraHours, { enabled }),
    setSponsoredConsent: (consent: CloudSponsoredChoice, confirmed?: boolean, noticeSeen?: boolean): Promise<CloudSponsoredState | CloudSponsoredRefusal | null> =>
      ipcRenderer.invoke(IPC.cloudSponsoredConsent, { consent, confirmed: confirmed === true, noticeSeen: noticeSeen === true }),
    // Pricing v3's message proof: account level, no pin (`instanceId` names the chat's own computer).
    sponsoredSent: (input: CloudAdSentRequest): Promise<CloudAdProofAnswer> => ipcRenderer.invoke(IPC.cloudSponsoredSent, input),
    // Pricing v3's proof of a person's Start, Wake or Try again press: account level, no pin.
    sponsoredStarted: (input: CloudAdStartedRequest): Promise<CloudAdProofAnswer> => ipcRenderer.invoke(IPC.cloudSponsoredStarted, input),
    sponsoredSeen: (input: CloudSponsoredSeenRequest): Promise<void> => ipcRenderer.invoke(IPC.cloudSponsoredSeen, input),
    // The account's cloud iPhone through the account server (no pin): a pane whose chat's computer can't answer.
    phoneAccountState: (): Promise<CloudPhoneState | null> => ipcRenderer.invoke(IPC.cloudPhoneAccountState),
    phoneAccountStop: (phoneId?: string): Promise<{ stopped: boolean }> => ipcRenderer.invoke(IPC.cloudPhoneAccountStop, { phoneId }),
    sponsoredHide: (input: CloudSponsoredHideRequest): Promise<void> => ipcRenderer.invoke(IPC.cloudSponsoredHide, input),
    sponsoredAd: (input: CloudSponsoredAdRequest): Promise<CloudSponsoredAdAnswer> => ipcRenderer.invoke(IPC.cloudSponsoredAd, input),
    sponsoredViewed: (impUrl: string): Promise<boolean> => ipcRenderer.invoke(IPC.cloudSponsoredViewed, { impUrl }),
    // ADE Free Models: account level, no pin (the chat may be on any machine).
    setFreeModelsConsent: (consent: CloudSponsoredConsent, termsVersion?: number): Promise<CloudFreeModelsState | null> =>
      ipcRenderer.invoke(IPC.cloudFreeModelsConsent, { consent, termsVersion }),
    freeModelsSeen: (input: CloudFreeModelsSeenRequest): Promise<boolean> => ipcRenderer.invoke(IPC.cloudFreeModelsSeen, input),
    openCheckout: (plan?: CloudPaidPlanId, cleanup?: CloudPlanCleanupPick): Promise<CloudOpenCheckoutResult> =>
      ipcRenderer.invoke(IPC.cloudOpenCheckout, plan ? { plan, ...(cleanup ? { cleanup } : {}) } : undefined),
    pickPlanCleanup: (input: { planId: CloudPlanId } & CloudPlanCleanupPick): Promise<CloudAccountState | null> =>
      ipcRenderer.invoke(IPC.cloudPickPlanCleanup, input),
    // Account-level: a tester's pick of who runs their phones, so no pin.
    setPhoneProvider: (provider: CloudPhoneProviderChoice): Promise<CloudPhoneProviderChoiceAnswer> => ipcRenderer.invoke(IPC.cloudSetPhoneProvider, { provider }),
    // Account-level, so no pin: a signed NoMac link to a running DAEX Cloud Mac's screen (watch only unless `control`). Null from an older server.
    macView: (instanceId: string, input?: { control?: boolean }): Promise<CloudMacViewLink | null> =>
      ipcRenderer.invoke(IPC.cloudMacView, { instanceId, control: input?.control === true }),
    // A page this window frames, so no pin.
    macViewPictureInPicture: (url: string, on: boolean): Promise<boolean> =>
      ipcRenderer.invoke(IPC.cloudMacViewPictureInPicture, { url, on }),
    redeemInvite: (code: string): Promise<CloudInviteRedeemOutcome> => ipcRenderer.invoke(IPC.cloudRedeemInvite, { code }),
    openBillingPortal: (): Promise<{ opened: boolean }> => ipcRenderer.invoke(IPC.cloudOpenBillingPortal),
    openFreeUnlock: (): Promise<{ opened: boolean; unlocked: boolean }> => ipcRenderer.invoke(IPC.cloudOpenFreeUnlock),
    copyMachine: (args: { requestId: string; instanceId: string; name?: string | null; shape?: string | null }): Promise<{ started: boolean }> =>
      ipcRenderer.invoke(IPC.cloudCopyMachine, args),
    moveMachine: (args: { requestId: string; instanceId: string; machineKey?: string | null; to: "box" | "vm"; shape?: string | null }): Promise<{ started: boolean }> =>
      ipcRenderer.invoke(IPC.cloudMoveMachine, args),
    reconnectMachine: (args: { requestId: string; instanceId: string }): Promise<{ started: boolean }> =>
      ipcRenderer.invoke(IPC.cloudReconnectMachine, args),
    /** ADE Cloud's status changed; read it again. */
    onStatusChanged: (cb: () => void): (() => void) => cloudStatusChangedFanout(() => cb()),
    /** Saved chats: account-level, so no pin. Reads a computer's copy while it can't answer. */
    savedChats: {
      list: (args: CloudSavedChatsListArgs): Promise<CloudSavedChatList | null> => ipcRenderer.invoke(IPC.cloudSavedChatsList, args),
      read: (args: CloudSavedChatReadArgs): Promise<CloudSavedChatPage | null> => ipcRenderer.invoke(IPC.cloudSavedChatsRead, args),
      delete: (args: CloudSavedChatDeleteArgs): Promise<void> => ipcRenderer.invoke(IPC.cloudSavedChatsDelete, args),
      deleteLane: (args: CloudSavedLaneDeleteArgs): Promise<void> => ipcRenderer.invoke(IPC.cloudSavedChatsDeleteLane, args),
      settle: (args: CloudSavedChatsSettleArgs): Promise<CloudSavedChatsSettleResult> => ipcRenderer.invoke(IPC.cloudSavedChatsSettle, args),
      /** One proof picture a saved chat cited: account-level, by the chat's own saved copy, so no pin. */
      readProof: (args: CloudSavedChatProofArgs): Promise<CloudSavedChatProofResult | null> => ipcRenderer.invoke(IPC.cloudSavedChatsReadProof, args),
    },
    /** C4: account-level (the account's GitHub sign-in), so no pin. */
    gitPreflight: (args: { originUrl: string }): Promise<CloudGitPreflight | null> => ipcRenderer.invoke(IPC.cloudGitPreflight, args),
    /** Through the account server, to that computer: no pin. */
    sendLaunchSignInCode: (args: { instanceId: string; jobId: string; code: string }): Promise<CloudRemoteSignInStatus> =>
      ipcRenderer.invoke(IPC.cloudLaunchSignInCode, args),
    /** A launch waiting in its sign-in step starts on DAEX Free Models instead: account-level, by its id, no pin. */
    launchFreeModel: (args: { launchId: string }): Promise<CloudLaunchFreeModelResult> => ipcRenderer.invoke(IPC.cloudLaunchFreeModel, args),
    /** The account's message queue for an existing ADE Cloud chat: account-level, by the chat's machine key, so no pin. */
    sendChatMessage: (args: CloudChatSendRequest): Promise<CloudChatSendAnswer> => ipcRenderer.invoke(IPC.cloudChatMessageSend, args),
    /** A launch the queue started, by its id: account-level, no pin. */
    serverLaunchStatus: (launchId: string): Promise<AccountCloudLaunchRecord | null> => ipcRenderer.invoke(IPC.cloudServerLaunchStatus, { launchId }),
    /** Provider sign-ins the account carries to ADE Cloud: account-level, no pin. */
    carriedSignIns: (): Promise<CloudCarriedSignIns | null> => ipcRenderer.invoke(IPC.cloudCarriedSignIns),
    /** The models a chat on ADE Cloud can run: account-level, no pin. */
    modelCatalog: (): Promise<CloudModelCatalog | null> => ipcRenderer.invoke(IPC.cloudModelCatalog),
    cloudSignInStatus: (): Promise<CloudSignInStatus | null> => ipcRenderer.invoke(IPC.cloudSignInStatus),
    cloudSignInClaudeStart: (args?: CloudSignInClaudeStartArgs): Promise<CloudSignInStatus | null> =>
      ipcRenderer.invoke(IPC.cloudSignInClaudeStart, {
        forEmail: args?.forEmail ?? null,
        renewKey: args?.renewKey ?? null,
        labelEmail: args?.labelEmail ?? null,
      }),
    cloudSignInClaudeKeep: (): Promise<CloudSignInStatus | null> => ipcRenderer.invoke(IPC.cloudSignInClaudeKeep),
    cloudSignInClaudeCode: (code: string): Promise<CloudSignInStatus | null> =>
      ipcRenderer.invoke(IPC.cloudSignInClaudeCode, { code }),
    cloudSignInClaudeCancel: (): Promise<CloudSignInStatus | null> => ipcRenderer.invoke(IPC.cloudSignInClaudeCancel),
    cloudSignInSaveKey: (id: CloudSignInId, key: string): Promise<CloudSignInStatus | null> =>
      ipcRenderer.invoke(IPC.cloudSignInSaveKey, { id, key }),
    cloudSignInRemove: (id: CloudSignInId): Promise<CloudSignInStatus | null> =>
      ipcRenderer.invoke(IPC.cloudSignInRemove, { id }),
    onCloudSignInChanged: (cb: () => void): (() => void) => {
      const listener = () => cb();
      ipcRenderer.on(IPC.cloudSignInChanged, listener);
      return () => ipcRenderer.removeListener(IPC.cloudSignInChanged, listener);
    },
  },
  /**
   * The account settings store. Every method resolves to an
   * `{ ok: false, unavailable: true }` result rather than rejecting when no
   * brain is reachable, so a renderer that is offline simply keeps its local
   * copy.
   */
  accountSettings: {
    list: (args?: { scope?: string | null }): Promise<AccountSettingsResult<AccountSettingRow[]>> =>
      ipcRenderer.invoke(IPC.accountSettingsList, args ?? {}),
    get: (args: { scope: string; key: string }): Promise<AccountSettingsResult<unknown>> =>
      ipcRenderer.invoke(IPC.accountSettingsGet, args),
    set: (
      args: { scope: string; key: string; value: unknown } & AccountSettingsWriteOptions,
    ): Promise<AccountSettingsResult<null>> =>
      ipcRenderer.invoke(IPC.accountSettingsSet, args),
    remove: (
      args: { scope: string; key: string } & AccountSettingsWriteOptions,
    ): Promise<AccountSettingsResult<null>> =>
      ipcRenderer.invoke(IPC.accountSettingsRemove, args),
    sync: (): Promise<AccountSettingsResult<AccountSettingsPullState>> =>
      ipcRenderer.invoke(IPC.accountSettingsSync),
    onChanged: (cb: () => void): (() => void) =>
      remoteAccountSettingsChangedFanout.subscribe(() => cb()),
  },
  /**
   * Settings > Integrations > MCP servers. Secret values go in; none come out. Each call
   * that reaches the vault resolves to an `ok: false` result rather than
   * rejecting when no brain is reachable.
   */
  mcpRegistry: {
    context: (args: { projectRoot: string | null }): Promise<McpRegistryContext> =>
      ipcRenderer.invoke(IPC.mcpRegistryContext, args),
    check: (args: { servers: McpRegistryServer[] }): Promise<McpRegistryResult<McpRegistryCheck>> =>
      ipcRenderer.invoke(IPC.mcpRegistryCheck, args),
    setSecret: (args: McpRegistrySecretRef & { value: string }): Promise<McpRegistryResult<null>> =>
      ipcRenderer.invoke(IPC.mcpRegistrySetSecret, args),
    removeSecret: (args: McpRegistrySecretRef): Promise<McpRegistryResult<null>> =>
      ipcRenderer.invoke(IPC.mcpRegistryRemoveSecret, args),
    pruneSecrets: (args: { server: string; keep: McpRegistryServer | null }): Promise<McpRegistryResult<null>> =>
      ipcRenderer.invoke(IPC.mcpRegistryPruneSecrets, args),
    scan: (args: { projectRoot: string | null }): Promise<McpRegistryScan> =>
      ipcRenderer.invoke(IPC.mcpRegistryScan, args),
    import: (args: { name: string; projectRoot: string | null }): Promise<McpRegistryImportResult> =>
      ipcRenderer.invoke(IPC.mcpRegistryImport, args),
    signIn: (args: { server: McpRegistryServer }): Promise<McpRegistrySignInResult> =>
      ipcRenderer.invoke(IPC.mcpRegistrySignIn, args),
    cancelSignIn: (args: { server: string }): Promise<boolean> =>
      ipcRenderer.invoke(IPC.mcpRegistryCancelSignIn, args),
    signOut: (args: { server: string }): Promise<McpRegistryResult<null>> =>
      ipcRenderer.invoke(IPC.mcpRegistrySignOut, args),
    /**
     * Registry servers a chat's running agent lacks or still has after a removal, read on the
     * chat's machine (`pin`, else the tab's runtime). Nothing without a runtime.
     */
    chatStatus: (args: { chatSessionId: string }, pin?: OpenProjectBinding | null): Promise<McpRegistryChatStatus> =>
      callPinnedOrBoundRuntimeActionOr<McpRegistryChatStatus>(
        pin,
        "mcp_registry",
        "chatStatus",
        { args },
        async () => ({ missing: [] }),
      ),
  },
  macApps: {
    listStatuses: (pin?: OpenProjectBinding | null): Promise<MacAppStatus[]> =>
      pin
        ? callPinnedRuntimeAction<MacAppStatus[]>(pin, "mac_apps", "listStatuses", {})
        : ipcRenderer.invoke(IPC.macAppsListStatuses, {}),
    getStatus: (id: MacAppId, pin?: OpenProjectBinding | null): Promise<MacAppStatus> =>
      pin
        ? callPinnedRuntimeAction<MacAppStatus>(pin, "mac_apps", "getStatus", { args: { id } })
        : ipcRenderer.invoke(IPC.macAppsGetStatus, { id }),
    setSettings: (
      id: MacAppId,
      patch: Partial<MacAppSettings>,
      pin?: OpenProjectBinding | null,
    ): Promise<MacAppStatus> =>
      pin
        ? callPinnedRuntimeAction<MacAppStatus>(pin, "mac_apps", "setSettings", { args: { id, patch } })
        : ipcRenderer.invoke(IPC.macAppsSetSettings, { id, patch }),
  },
  composioApps: {
    catalog: (query?: string) => ipcRenderer.invoke(IPC.composioAppsCatalog, { query }),
    list: (sync?: boolean) => ipcRenderer.invoke(IPC.composioAppsList, { sync }),
    connect: (args: {
      toolkitSlug: string;
      appName?: string;
      label?: string;
      where?: ComposioWhereScope;
      projects?: ComposioProjectsScope;
      permissions?: Partial<ComposioTierPolicy>;
      openBrowser?: boolean;
    }) => ipcRenderer.invoke(IPC.composioAppsConnect, args),
    update: (args: {
      connectionId: string;
      label?: string;
      where?: ComposioWhereScope;
      projects?: ComposioProjectsScope;
      permissions?: Partial<ComposioTierPolicy>;
      allowedActions?: string[];
    }) => ipcRenderer.invoke(IPC.composioAppsUpdate, args),
    disconnect: (connectionId: string) => ipcRenderer.invoke(IPC.composioAppsDisconnect, { connectionId }),
    getChatPolicy: (chatSessionId: string) => ipcRenderer.invoke(IPC.composioAppsGetChatPolicy, { chatSessionId }),
    setChatPolicy: (args: {
      chatSessionId: string;
      disabledConnections?: string[];
      disabledToolkits?: string[];
      tierOverrides?: Record<string, Partial<ComposioTierPolicy>>;
    }) => ipcRenderer.invoke(IPC.composioAppsSetChatPolicy, args),
    listApprovals: (args?: { chatSessionId?: string; subjectId?: string; status?: ComposioApprovalStatus }) =>
      ipcRenderer.invoke(IPC.composioAppsListApprovals, args ?? {}),
    resolveApproval: (requestId: string, decision: ComposioApprovalDecision) =>
      ipcRenderer.invoke(IPC.composioAppsResolveApproval, { requestId, decision }),
  },
  prs: {
    createFromLane: async (args: CreatePrFromLaneArgs, pin?: OpenProjectBinding | null): Promise<PrSummary> =>
      callPinnedOrBoundRuntimeActionOr(pin, "pr", "createFromLane", { args }, () =>
        ipcRenderer.invoke(IPC.prsCreateFromLane, args),
      ),
    linkToLane: async (args: LinkPrToLaneArgs, pin?: OpenProjectBinding | null): Promise<PrSummary> =>
      callPinnedOrBoundRuntimeActionOr(pin, "pr", "linkToLane", { args }, () =>
        ipcRenderer.invoke(IPC.prsLinkToLane, args),
      ),
    // A lane is created on the machine the user picked; the pin names it.
    preflightCreateLaneFromPrBranch: async (
      args: CreateLaneFromPrBranchArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<CreateLaneFromPrBranchPreflightResult> =>
      pin
        ? callPinnedRuntimeAction(pin, "pr", "preflightCreateLaneFromPrBranch", { args })
        : callProjectRuntimeActionStrictOr("pr", "preflightCreateLaneFromPrBranch", { args }, () =>
            ipcRenderer.invoke(IPC.prsPreflightCreateLaneFromPrBranch, args),
          ),
    createLaneFromPrBranch: async (
      args: CreateLaneFromPrBranchArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<CreateLaneFromPrBranchResult> =>
      pin
        ? callPinnedRuntimeAction(pin, "pr", "createLaneFromPrBranch", { args })
        : callProjectRuntimeActionStrictOr("pr", "createLaneFromPrBranch", { args }, () =>
            ipcRenderer.invoke(IPC.prsCreateLaneFromPrBranch, args),
          ),
    getForLane: async (
      laneId: string,
      pin?: OpenProjectBinding | null,
    ): Promise<PrSummary | null> =>
      callPrReadRuntimeActionOr(pin, "getForLane", { arg: laneId }, () =>
        ipcRenderer.invoke(IPC.prsGetForLane, { laneId }),
      ),
    syncLanePr: async (
      laneId: string,
      pin?: OpenProjectBinding | null,
    ): Promise<PrSummary | null> =>
      callPrReadRuntimeActionOr(pin, "syncLanePr", { arg: laneId }, () =>
        ipcRenderer.invoke(IPC.prsSyncLanePr, { laneId }),
      ),
    reconcileNow: async (pin?: OpenProjectBinding | null): Promise<void> =>
      callPrReadRuntimeActionOr(pin, "reconcileOnFocus", { args: { force: true } }, () =>
        ipcRenderer.invoke(IPC.prsReconcileNow),
      ),
    // Throttled focus catch-up on the lane's machine; see
    // `requestMachinePrReconcile`. Main already runs it for local projects.
    reconcileOnFocus: async (pin?: OpenProjectBinding | null): Promise<void> => {
      await callPrReadRuntimeActionOr(pin, "reconcileOnFocus", { args: {} }, async () => undefined);
    },
    listAll: async (pin?: OpenProjectBinding | null): Promise<PrSummary[]> =>
      callPrReadRuntimeActionOr(pin, "listAll", { args: {} }, () =>
        ipcRenderer.invoke(IPC.prsListAll),
      ),
    /**
     * `listAll` that can answer "unchanged": pass the signature of the list you
     * hold. Resolves to the bare array when the host predates this (or for the
     * local IPC fallback), so callers must accept both shapes.
     */
    listAllConditional: async (
      ifNoneMatch: string | null,
      pin?: OpenProjectBinding | null,
    ): Promise<PrSummary[] | PrListConditionalReply> =>
      callPrReadRuntimeActionOr(
        pin,
        "listAll",
        { args: { conditional: true, ...(ifNoneMatch ? { ifNoneMatch } : {}) } },
        () => ipcRenderer.invoke(IPC.prsListAll),
      ),
    listOpenForRepo: async (pin?: OpenProjectBinding | null): Promise<BranchPullRequest[]> =>
      callPrReadRuntimeActionOr(pin, "listOpenPullRequests", {}, () =>
        ipcRenderer.invoke(IPC.prsListOpenForRepo),
      ),
    refresh: async (
      args: { prId?: string; prIds?: string[] } = {},
      pin?: OpenProjectBinding | null,
    ): Promise<PrSummary[]> =>
      callPrReadRuntimeActionOr(pin, "refresh", { args }, () =>
        ipcRenderer.invoke(IPC.prsRefresh, args),
      ),
    getStatus: async (
      prId: string,
      pin?: OpenProjectBinding | null,
    ): Promise<PrStatus | null> =>
      callPrReadRuntimeActionOr(pin, "getStatus", { arg: prId }, () =>
        ipcRenderer.invoke(IPC.prsGetStatus, { prId }),
      ),
    getChecks: async (
      prId: string,
      pin?: OpenProjectBinding | null,
    ): Promise<PrCheck[]> =>
      callPrReadRuntimeActionOr(pin, "getChecks", { arg: prId }, () =>
        ipcRenderer.invoke(IPC.prsGetChecks, { prId }),
      ),
    getComments: async (
      prId: string,
      pin?: OpenProjectBinding | null,
    ): Promise<PrComment[]> =>
      callPrReadRuntimeActionOr(pin, "getComments", { arg: prId }, () =>
        ipcRenderer.invoke(IPC.prsGetComments, { prId }),
      ),
    getReviews: async (
      prId: string,
      pin?: OpenProjectBinding | null,
    ): Promise<PrReview[]> =>
      callPrReadRuntimeActionOr(pin, "getReviews", { arg: prId }, () =>
        ipcRenderer.invoke(IPC.prsGetReviews, { prId }),
      ),
    getReviewThreads: async (prId: string, pin?: OpenProjectBinding | null): Promise<PrReviewThread[]> =>
      callPrReadRuntimeActionOr(pin, "getReviewThreads", { arg: prId }, () =>
        ipcRenderer.invoke(IPC.prsGetReviewThreads, { prId }),
      ),
    updateDescription: async (args: UpdatePrDescriptionArgs, pin?: OpenProjectBinding | null): Promise<void> =>
      callPinnedOrBoundRuntimeActionOr(pin, "pr", "updateDescription", { args }, () =>
        ipcRenderer.invoke(IPC.prsUpdateDescription, args),
      ),
    searchMentionables: async (args: SearchPrMentionablesArgs, pin?: OpenProjectBinding | null): Promise<SearchPrMentionablesResult> =>
      callPinnedOrBoundRuntimeActionOr(pin, "pr", "searchMentionables", { args }, () =>
        ipcRenderer.invoke(IPC.prsSearchMentionables, args),
      ),
    getRepoReferences: async (args: GetPrRepoReferencesArgs, pin?: OpenProjectBinding | null): Promise<PrRepoReference[]> =>
      callPinnedOrBoundRuntimeActionOr(pin, "pr", "getRepoReferences", { args }, () =>
        ipcRenderer.invoke(IPC.prsGetRepoReferences, args),
      ),
    delete: async (args: DeletePrArgs, pin?: OpenProjectBinding | null): Promise<DeletePrResult> =>
      callPinnedOrBoundRuntimeActionOr(pin, "pr", "delete", { args }, () =>
        ipcRenderer.invoke(IPC.prsDelete, args),
      ),
    land: async (args: LandPrArgs, pin?: OpenProjectBinding | null): Promise<LandResult> =>
      callPinnedOrBoundRuntimeActionOr(pin, "pr", "land", { args }, () =>
        ipcRenderer.invoke(IPC.prsLand, args),
      ),
    updateBranch: async (args: UpdateBranchArgs, pin?: OpenProjectBinding | null): Promise<UpdateBranchResult> =>
      callPinnedOrBoundRuntimeActionOr(pin, "pr", "updateBranch", { args }, () =>
        ipcRenderer.invoke(IPC.prsUpdateBranch, args),
      ),
    retargetBase: async (args: {
      prId: string;
      baseBranch: string;
    }, pin?: OpenProjectBinding | null): Promise<void> =>
      callPinnedOrBoundRuntimeActionOr(pin,
        "pr",
        "retargetBase",
        { argsList: [args.prId, args.baseBranch] },
        () => ipcRenderer.invoke(IPC.prsRetargetBase, args),
      ),
    openInGitHub: async (prId: string, pin?: OpenProjectBinding | null): Promise<void> => {
      const runtime = await callPinnedOrBoundRuntimeActionIfBound<PrSummary[]>(pin,
        "pr",
        "listAll",
        { args: {} },
      );
      if (runtime.handled) {
        const pr = runtime.result.find((entry) => entry.id === prId);
        if (pr?.githubUrl) {
          await ipcRenderer.invoke(IPC.appOpenExternal, { url: pr.githubUrl });
          return;
        }
        throw new Error(`Remote PR ${prId} was not found or does not have a GitHub URL.`);
      }
      await ipcRenderer.invoke(IPC.prsOpenInGitHub, { prId });
    },
    getHealth: (prId: string, pin?: OpenProjectBinding | null): Promise<PrHealth> =>
      callPinnedOrBoundRuntimeActionOr(pin, "pr", "getPrHealth", { arg: prId }, () =>
        ipcRenderer.invoke(IPC.prsGetHealth, { prId }),
      ),
    getConflictAnalysis: (prId: string, pin?: OpenProjectBinding | null): Promise<PrConflictAnalysis | null> =>
      callPinnedOrBoundRuntimeActionOr(pin,
        "pr",
        "getConflictAnalysis",
        { arg: prId },
        () => ipcRenderer.invoke(IPC.prsGetConflictAnalysis, { prId }),
      ),
    listWithConflicts: (args: { includeConflictAnalysis?: boolean } = {}, pin?: OpenProjectBinding | null): Promise<PrWithConflicts[]> =>
      callPrReadRuntimeActionOr(pin, "listWithConflicts", { args }, () =>
        ipcRenderer.invoke(IPC.prsListWithConflicts, args),
      ),
    listSnapshots: (
      args: { prId?: string; prIds?: string[] } = {},
      pin?: OpenProjectBinding | null,
    ): Promise<PrSnapshotHydration[]> =>
      callPrReadRuntimeActionOr(
        pin,
        "listSnapshots",
        { args },
        () => ipcRenderer.invoke(IPC.prsListSnapshots, args),
      ),
    getGitHubSnapshot: (args?: {
      force?: boolean;
      includeExternalClosed?: boolean;
      historyPageLimit?: number;
      automaticRefresh?: boolean;
    }, pin?: OpenProjectBinding | null): Promise<GitHubPrSnapshot> =>
      callPrReadRuntimeActionOr(
        pin,
        "getGithubSnapshot",
        { args: args ?? {} },
        () => ipcRenderer.invoke(IPC.prsGetGitHubSnapshot, args ?? {}),
      ),
    listGitHubStacks: (
      args: ListGitHubPrStacksArgs = {},
      pin?: OpenProjectBinding | null,
    ): Promise<GitHubPrStack[]> =>
      callPinnedOrBoundRuntimeActionOr(pin,
        "pr",
        "listGithubStacks",
        { args },
        () => ipcRenderer.invoke(IPC.prsListGitHubStacks, args),
      ),
    syncGitHubStacks: (
      args: ListGitHubPrStacksArgs = {},
      pin?: OpenProjectBinding | null,
    ): Promise<GitHubPrStack[]> =>
      callPinnedOrBoundRuntimeActionOr(pin,
        "pr",
        "syncGithubStacks",
        { args },
        () => ipcRenderer.invoke(IPC.prsSyncGitHubStacks, args),
      ),
    createGitHubStack: (args: CreateGitHubPrStackArgs, pin?: OpenProjectBinding | null): Promise<GitHubPrStack> =>
      callPinnedOrBoundRuntimeActionOr(pin,
        "pr",
        "createGithubStack",
        { args },
        () => ipcRenderer.invoke(IPC.prsCreateGitHubStack, args),
      ),
    addGitHubStackPullRequests: (
      args: AddGitHubPrStackPullRequestsArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<GitHubPrStack> =>
      callPinnedOrBoundRuntimeActionOr(pin,
        "pr",
        "addGithubStackPullRequests",
        { args },
        () => ipcRenderer.invoke(IPC.prsAddGitHubStackPullRequests, args),
      ),
    unstackGitHubStack: (
      args: UnstackGitHubPrStackArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<GitHubPrStack | null> =>
      callPinnedOrBoundRuntimeActionOr(pin,
        "pr",
        "unstackGithubStack",
        { args },
        () => ipcRenderer.invoke(IPC.prsUnstackGitHubStack, args),
      ),
    linkChatSession: (args: LinkPrChatSessionArgs, pin?: OpenProjectBinding | null): Promise<{ ok: boolean }> =>
      callPinnedOrBoundRuntimeActionOr(
        pin,
        "pr",
        "linkChatSession",
        { args },
        () => ipcRenderer.invoke(IPC.prsLinkChatSession, args),
      ),
    unlinkChatSession: (args: UnlinkPrChatSessionArgs, pin?: OpenProjectBinding | null): Promise<{ ok: boolean }> =>
      callPinnedOrBoundRuntimeActionOr(
        pin,
        "pr",
        "unlinkChatSession",
        { args },
        () => ipcRenderer.invoke(IPC.prsUnlinkChatSession, args),
      ),
    linkChatStack: (args: LinkPrChatStackArgs, pin?: OpenProjectBinding | null): Promise<{ ok: boolean; linked: number }> =>
      callPinnedOrBoundRuntimeActionOr(
        pin,
        "pr",
        "linkChatStack",
        { args },
        () => ipcRenderer.invoke(IPC.prsLinkChatStack, args),
      ),
    listChatSessionsForPr: (
      args: ListPrChatSessionsArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<PrChatSessionLink[]> =>
      callPrReadRuntimeActionOr(
        pin,
        "listChatSessionsForPr",
        { args },
        () => ipcRenderer.invoke(IPC.prsListChatSessionsForPr, args),
      ),
    setChatWatch: (args: SetPrChatWatchArgs, pin?: OpenProjectBinding | null): Promise<PrChatWatchSummary | null> =>
      callPinnedOrBoundRuntimeActionOr(
        pin,
        "pr",
        "setChatWatch",
        { args },
        () => ipcRenderer.invoke(IPC.prsSetChatWatch, args),
      ),
    getChatWatches: (args: GetPrChatWatchArgs, pin?: OpenProjectBinding | null): Promise<PrChatWatchSummary[]> =>
      callPrReadRuntimeActionOr(
        pin,
        "getChatWatches",
        { args },
        () => ipcRenderer.invoke(IPC.prsGetChatWatches, args),
      ),
    // The GitHub credential lives on the machine that owns the project, so the
    // signed URL is asked for there; only the URL comes back.
    resolveMedia: (args: ResolvePrMediaArgs, pin?: OpenProjectBinding | null): Promise<ResolvePrMediaResult> =>
      callPrReadRuntimeActionOr(
        pin,
        "resolveMedia",
        { args },
        () => ipcRenderer.invoke(IPC.prsResolveMedia, args),
      ),
    getStackLinkOffer: (
      args: {
        sessionId: string;
        prId?: string | null;
      },
      pin?: OpenProjectBinding | null,
    ): Promise<StackLinkOffer | null> =>
      callPrReadRuntimeActionOr(
        pin,
        "getStackLinkOffer",
        { args },
        () => ipcRenderer.invoke(IPC.prsGetStackLinkOffer, args),
      ),
    onEvent: (cb: (ev: PrEventPayload) => void, pin?: OpenProjectBinding | null) => {
      // A pinned surface reads its PRs from the lane's machine, so it must hear
      // that machine's `prs-updated` too — the bound runtime's feed describes a
      // different database and would leave the pinned pill permanently stale.
      const removePinned = subscribePinnedProjectRuntimeEvents(
        pin,
        (payload) => toWrappedEvent<PrEventPayload>(payload, "pr_event"),
        cb,
        "PR event",
      );
      if (removePinned) return removePinned;
      const unsubscribeLocal = subscribeLocalPrEvents(cb);
      const unsubscribeRemote = subscribeRemotePrEvents(cb);
      return () => {
        unsubscribeRemote();
        unsubscribeLocal();
      };
    },
    getDetail: async (prId: string, pin?: OpenProjectBinding | null): Promise<PrDetail> =>
      callPrReadRuntimeActionOr(pin, "getDetail", { arg: prId }, () =>
        ipcRenderer.invoke(IPC.prsGetDetail, { prId }),
      ),
    getDetailBundle: async (prId: string, pin?: OpenProjectBinding | null): Promise<PrDetailBundle> => {
      try {
        return await callPrReadRuntimeActionOr(pin, "getDetailBundle", { arg: prId }, () =>
          ipcRenderer.invoke(IPC.prsGetDetailBundle, { prId }),
        );
      } catch (error) {
        if (!isUnsupportedAdeActionError(error)) throw error;
        return await readLegacyPrDetailBundle(prId, pin);
      }
    },
    getFiles: async (prId: string, pin?: OpenProjectBinding | null): Promise<PrFile[]> =>
      callPrReadRuntimeActionOr(pin, "getFiles", { arg: prId }, () =>
        ipcRenderer.invoke(IPC.prsGetFiles, { prId }),
      ),
    getCommits: async (prId: string, pin?: OpenProjectBinding | null): Promise<PrCommit[]> =>
      callPrReadRuntimeActionOr(pin, "getCommits", { arg: prId }, () =>
        ipcRenderer.invoke(IPC.prsGetCommits, { prId }),
      ),
    getActionRuns: async (prId: string, pin?: OpenProjectBinding | null): Promise<PrActionRun[]> =>
      callPrReadRuntimeActionOr(pin, "getActionRuns", { arg: prId }, () =>
        ipcRenderer.invoke(IPC.prsGetActionRuns, { prId }),
      ),
    getActivity: async (prId: string, pin?: OpenProjectBinding | null): Promise<PrActivityEvent[]> =>
      callPrReadRuntimeActionOr(pin, "getActivity", { arg: prId }, () =>
        ipcRenderer.invoke(IPC.prsGetActivity, { prId }),
      ),
    getWorkflowGraph: async (args: GetPrWorkflowGraphArgs, pin?: OpenProjectBinding | null): Promise<PrWorkflowGraph> =>
      callPrReadRuntimeActionOr(pin, "getWorkflowGraph", { args }, () =>
        ipcRenderer.invoke(IPC.prsGetWorkflowGraph, args),
      ),
    getCheckLog: async (args: GetPrCheckLogArgs, pin?: OpenProjectBinding | null): Promise<PrCheckLogExcerpt> =>
      callPrReadRuntimeActionOr(pin, "getCheckLog", { args }, () =>
        ipcRenderer.invoke(IPC.prsGetCheckLog, args),
      ),
    getDetailByGithub: async (coords: PrGithubCoords, pin?: OpenProjectBinding | null): Promise<PrDetail> =>
      callPrReadRuntimeActionOr(pin, "getDetailByGithub", { arg: coords }, () =>
        ipcRenderer.invoke(IPC.prsGetDetailByGithub, coords),
      ),
    getFilesByGithub: async (coords: PrGithubCoords, pin?: OpenProjectBinding | null): Promise<PrFile[]> =>
      callPrReadRuntimeActionOr(pin, "getFilesByGithub", { arg: coords }, () =>
        ipcRenderer.invoke(IPC.prsGetFilesByGithub, coords),
      ),
    getCommitsByGithub: async (coords: PrGithubCoords, pin?: OpenProjectBinding | null): Promise<PrCommit[]> =>
      callPrReadRuntimeActionOr(pin, "getCommitsByGithub", { arg: coords }, () =>
        ipcRenderer.invoke(IPC.prsGetCommitsByGithub, coords),
      ),
    getActionRunsByGithub: async (coords: PrGithubCoords, pin?: OpenProjectBinding | null): Promise<PrActionRun[]> =>
      callPrReadRuntimeActionOr(pin, "getActionRunsByGithub", { arg: coords }, () =>
        ipcRenderer.invoke(IPC.prsGetActionRunsByGithub, coords),
      ),
    getActivityByGithub: async (coords: PrGithubCoords, pin?: OpenProjectBinding | null): Promise<PrActivityEvent[]> =>
      callPrReadRuntimeActionOr(pin, "getActivityByGithub", { arg: coords }, () =>
        ipcRenderer.invoke(IPC.prsGetActivityByGithub, coords),
      ),
    getStatusByGithub: async (coords: PrGithubCoords, pin?: OpenProjectBinding | null): Promise<PrStatus | null> =>
      callPrReadRuntimeActionOr(pin, "getStatusByGithub", { arg: coords }, () =>
        ipcRenderer.invoke(IPC.prsGetStatusByGithub, coords),
      ),
    getChecksByGithub: async (coords: PrGithubCoords, pin?: OpenProjectBinding | null): Promise<PrCheck[]> =>
      callPrReadRuntimeActionOr(pin, "getChecksByGithub", { arg: coords }, () =>
        ipcRenderer.invoke(IPC.prsGetChecksByGithub, coords),
      ),
    getReviewsByGithub: async (coords: PrGithubCoords, pin?: OpenProjectBinding | null): Promise<PrReview[]> =>
      callPrReadRuntimeActionOr(pin, "getReviewsByGithub", { arg: coords }, () =>
        ipcRenderer.invoke(IPC.prsGetReviewsByGithub, coords),
      ),
    getCommentsByGithub: async (coords: PrGithubCoords, pin?: OpenProjectBinding | null): Promise<PrComment[]> =>
      callPrReadRuntimeActionOr(pin, "getCommentsByGithub", { arg: coords }, () =>
        ipcRenderer.invoke(IPC.prsGetCommentsByGithub, coords),
      ),
    getReviewThreadsByGithub: async (coords: PrGithubCoords, pin?: OpenProjectBinding | null): Promise<PrReviewThread[]> =>
      callPrReadRuntimeActionOr(pin, "getReviewThreadsByGithub", { arg: coords }, () =>
        ipcRenderer.invoke(IPC.prsGetReviewThreadsByGithub, coords),
      ),
    addComment: async (args: AddPrCommentArgs, pin?: OpenProjectBinding | null): Promise<PrComment> =>
      callPinnedOrBoundRuntimeActionOr(pin, "pr", "addComment", { args }, () =>
        ipcRenderer.invoke(IPC.prsAddComment, args),
      ),
    updateComment: async (args: UpdatePrCommentArgs, pin?: OpenProjectBinding | null): Promise<PrComment> =>
      callPinnedOrBoundRuntimeActionOr(pin, "pr", "updateComment", { args }, () =>
        ipcRenderer.invoke(IPC.prsUpdateComment, args),
      ),
    replyToReviewThread: async (
      args: ReplyToPrReviewThreadArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<PrReviewThreadComment> =>
      callPinnedOrBoundRuntimeActionOr(pin, "pr", "replyToReviewThread", { args }, () =>
        ipcRenderer.invoke(IPC.prsReplyToReviewThread, args),
      ),
    resolveReviewThread: async (
      args: ResolvePrReviewThreadArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<void> =>
      callPinnedOrBoundRuntimeActionOr(pin, "pr", "resolveReviewThread", { args }, () =>
        ipcRenderer.invoke(IPC.prsResolveReviewThread, args),
      ),
    updateTitle: async (args: UpdatePrTitleArgs, pin?: OpenProjectBinding | null): Promise<void> =>
      callPinnedOrBoundRuntimeActionOr(pin, "pr", "updateTitle", { args }, () =>
        ipcRenderer.invoke(IPC.prsUpdateTitle, args),
      ),
    updateBody: async (args: UpdatePrBodyArgs, pin?: OpenProjectBinding | null): Promise<void> =>
      callPinnedOrBoundRuntimeActionOr(pin, "pr", "updateBody", { args }, () =>
        ipcRenderer.invoke(IPC.prsUpdateBody, args),
      ),
    setLabels: async (args: SetPrLabelsArgs, pin?: OpenProjectBinding | null): Promise<void> =>
      callPinnedOrBoundRuntimeActionOr(pin, "pr", "setLabels", { args }, () =>
        ipcRenderer.invoke(IPC.prsSetLabels, args),
      ),
    setAssignees: (args: SetPrAssigneesArgs, pin?: OpenProjectBinding | null): Promise<SetPrAssigneesResult> =>
      callPinnedOrBoundRuntimeActionOr(pin, "pr", "setAssignees", { args }, () =>
        ipcRenderer.invoke(IPC.prsSetAssignees, args),
      ),
    listGitHubFilterOptions: (
      args: ListGitHubPrFilterOptionsArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<ListGitHubPrFilterOptionsResult> =>
      callPrReadRuntimeActionOr(pin, "listGithubFilterOptions", { args }, () =>
        ipcRenderer.invoke(IPC.prsListGitHubFilterOptions, args),
      ),
    searchGitHubPrs: (args: SearchGitHubPrsArgs, pin?: OpenProjectBinding | null): Promise<SearchGitHubPrsResult> =>
      callPrReadRuntimeActionOr(pin, "searchGithubPrs", { args }, () =>
        ipcRenderer.invoke(IPC.prsSearchGitHubPrs, args),
      ),
    requestReviewers: async (args: RequestPrReviewersArgs, pin?: OpenProjectBinding | null): Promise<void> =>
      callPinnedOrBoundRuntimeActionOr(pin, "pr", "requestReviewers", { args }, () =>
        ipcRenderer.invoke(IPC.prsRequestReviewers, args),
      ),
    submitReview: async (
      args: SubmitPrReviewArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<SubmitPrReviewResult> =>
      callPinnedOrBoundRuntimeActionOr(pin, "pr", "submitReview", { args }, () =>
        ipcRenderer.invoke(IPC.prsSubmitReview, args),
      ),
    close: async (args: ClosePrArgs, pin?: OpenProjectBinding | null): Promise<void> =>
      callPinnedOrBoundRuntimeActionOr(pin, "pr", "closePr", { args }, () =>
        ipcRenderer.invoke(IPC.prsClose, args),
      ),
    reopen: async (args: ReopenPrArgs, pin?: OpenProjectBinding | null): Promise<void> =>
      callPinnedOrBoundRuntimeActionOr(pin, "pr", "reopenPr", { args }, () =>
        ipcRenderer.invoke(IPC.prsReopen, args),
      ),
    setDraft: async (args: SetPrDraftArgs, pin?: OpenProjectBinding | null): Promise<void> =>
      callPinnedOrBoundRuntimeActionOr(pin, "pr", "setDraft", { args }, () =>
        ipcRenderer.invoke(IPC.prsSetDraft, args),
      ),
    setAutoMerge: async (args: SetPrAutoMergeArgs, pin?: OpenProjectBinding | null): Promise<void> =>
      callPinnedOrBoundRuntimeActionOr(pin, "pr", "setAutoMerge", { args }, () =>
        ipcRenderer.invoke(IPC.prsSetAutoMerge, args),
      ),
    rerunChecks: async (args: RerunPrChecksArgs, pin?: OpenProjectBinding | null): Promise<void> =>
      callPinnedOrBoundRuntimeActionOr(pin, "pr", "rerunChecks", { args }, () =>
        ipcRenderer.invoke(IPC.prsRerunChecks, args),
      ),
    getDeployments: async (prId: string, pin?: OpenProjectBinding | null): Promise<PrDeployment[]> =>
      callPrReadRuntimeActionOr(pin, "getDeployments", { arg: prId }, () =>
        ipcRenderer.invoke(IPC.prsGetDeployments, { prId }),
      ),
    postReviewComment: async (
      args: PostPrReviewCommentArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<PrReviewThreadComment> =>
      callPinnedOrBoundRuntimeActionOr(pin, "pr", "postReviewComment", { args }, () =>
        ipcRenderer.invoke(IPC.prsPostReviewComment, args),
      ),
    setReviewThreadResolved: async (
      args: SetPrReviewThreadResolvedArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<SetPrReviewThreadResolvedResult> =>
      callPinnedOrBoundRuntimeActionOr(pin,
        "pr",
        "setReviewThreadResolved",
        { args },
        () => ipcRenderer.invoke(IPC.prsSetReviewThreadResolved, args),
      ),
    reactToComment: async (args: ReactToPrCommentArgs, pin?: OpenProjectBinding | null): Promise<void> =>
      callPinnedOrBoundRuntimeActionOr(pin, "pr", "reactToComment", { args }, () =>
        ipcRenderer.invoke(IPC.prsReactToComment, args),
      ),
    cleanupBranch: async (
      args: CleanupPrBranchArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<CleanupPrBranchResult> =>
      callPinnedOrBoundRuntimeActionOr(pin, "pr", "cleanupBranch", { args }, () =>
        ipcRenderer.invoke(IPC.prsCleanupBranch, args),
      ),
  },
  rebase: {
    scanNeeds: async (pin?: OpenProjectBinding | null): Promise<RebaseNeed[]> =>
      callPinnedOrBoundRuntimeActionOr(pin, "conflicts", "scanRebaseNeeds", {}, () =>
        ipcRenderer.invoke(IPC.rebaseScanNeeds),
      ),
    getNeed: async (laneId: string, pin?: OpenProjectBinding | null): Promise<RebaseNeed | null> =>
      callPinnedOrBoundRuntimeActionOr(
        pin,
        "conflicts",
        "getRebaseNeed",
        { arg: laneId },
        () => ipcRenderer.invoke(IPC.rebaseGetNeed, { laneId }),
      ),
    onEvent: (cb: (ev: RebaseEventPayload) => void, pin?: OpenProjectBinding | null) => {
      const removePinned = subscribePinnedProjectRuntimeEvents(
        pin,
        (payload) => {
          const event = toWrappedEvent<ConflictEventPayload>(payload, "conflict_event");
          return event && isRebaseEventPayload(event) ? event : null;
        },
        cb,
        "rebase",
      );
      if (removePinned) return removePinned;
      const listener = (
        _event: Electron.IpcRendererEvent,
        payload: RebaseEventPayload,
      ) => cb(payload);
      ipcRenderer.on(IPC.rebaseEvent, listener);
      const removeRemote = subscribeRemoteConflictEvents((payload) => {
        if (isRebaseEventPayload(payload)) cb(payload);
      });
      return () => {
        removeRemote();
        ipcRenderer.removeListener(IPC.rebaseEvent, listener);
      };
    },
  },
  history: {
    listOperations: async (
      args: ListOperationsArgs = {},
      pin?: OpenProjectBinding | null,
    ): Promise<OperationRecord[]> =>
      callPinnedOrBoundRuntimeActionOr(pin, "operation", "list", { args }, () =>
        ipcRenderer.invoke(IPC.historyListOperations, args),
      ),
    exportOperations: async (
      args: ExportHistoryArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<ExportHistoryResult> => {
      const listArgs: ListOperationsArgs = {
        ...(typeof args?.laneId === "string" ? { laneId: args.laneId } : {}),
        ...(typeof args?.kind === "string" ? { kind: args.kind } : {}),
        ...(typeof args?.status === "string" && args.status !== "all" ? { status: args.status } : {}),
        limit: typeof args?.limit === "number" ? args.limit : 1000,
      };
      // A pinned export reads the rows from THAT machine and writes the file
      // here, exactly like the bound-remote path below.
      const runtime = pin
        ? {
            handled: true as const,
            result: await callPinnedRuntimeAction<OperationRecord[]>(
              pin,
              "operation",
              "list",
              { args: listArgs },
            ),
          }
        : await callProjectRuntimeActionIfBound<OperationRecord[]>(
            "operation",
            "list",
            { args: listArgs },
          );
      if (!runtime.handled) {
        return ipcRenderer.invoke(IPC.historyExportOperations, args);
      }
      const binding = pin ?? await getProjectRuntimeBinding();
      return ipcRenderer.invoke(IPC.historyExportOperations, {
        ...args,
        rows: runtime.result,
        project: binding
          ? {
              rootPath: binding.rootPath,
              displayName: binding.displayName,
            }
          : null,
      });
    },
  },
  layout: {
    get: async (layoutId: string, pin?: OpenProjectBinding | null): Promise<DockLayout | null> =>
      callPinnedOrBoundRuntimeActionOr(pin, "layout", "get", { args: { layoutId } }, () =>
        ipcRenderer.invoke(IPC.layoutGet, { layoutId }),
      ),
    set: async (layoutId: string, layout: DockLayout, pin?: OpenProjectBinding | null): Promise<void> =>
      callPinnedOrBoundRuntimeActionOr(pin,
        "layout",
        "set",
        { args: { layoutId, layout } },
        () => ipcRenderer.invoke(IPC.layoutSet, { layoutId, layout }),
      ).then(() => undefined),
  },
  tilingTree: {
    get: async (layoutId: string, pin?: OpenProjectBinding | null): Promise<unknown> =>
      callPinnedOrBoundRuntimeActionOr(pin,
        "tiling_tree",
        "get",
        { args: { layoutId } },
        () => ipcRenderer.invoke(IPC.tilingTreeGet, { layoutId }),
      ),
    set: async (layoutId: string, tree: unknown, pin?: OpenProjectBinding | null): Promise<void> =>
      callPinnedOrBoundRuntimeActionOr(pin,
        "tiling_tree",
        "set",
        { args: { layoutId, tree } },
        () => ipcRenderer.invoke(IPC.tilingTreeSet, { layoutId, tree }),
      ).then(() => undefined),
  },
  /**
   * Read-only Work tools-pane state, plus the one write the desktop owns.
   *
   * There is no local IPC fallback: the aggregator lives in the runtime daemon
   * (it reads the App Control service and the desktop browser bridge), so with
   * no runtime bound there is genuinely nothing to report and nowhere to
   * publish. Both calls degrade to "unknown" rather than throwing, because this
   * is a passive mirror — it must never break the pane it describes.
   */
  workTools: {
    getLaneState: async (
      laneId: string,
      pin?: OpenProjectBinding | null,
    ): Promise<WorkToolsLaneState | null> => {
      const runtime = await callPinnedOrBoundRuntimeActionIfBound<WorkToolsLaneState>(pin,
        "work_tools",
        "getLaneState",
        { args: { laneId } satisfies WorkToolsGetLaneStateArgs },
      );
      return runtime.handled ? runtime.result : null;
    },
    /** "Still watching" on a cloud computer, to the machine the tool is on. */
    // `tool`: which Work tool is open; a launch's sign-in wait counts only a screen or a preview as use.
    noteWatching: (pin?: OpenProjectBinding | null, tool?: string): Promise<void> =>
      callPinnedOrBoundRuntimeActionOr(pin, "work_tools", "noteWatching", tool ? { args: { tool } } : {}, async () => undefined),
    setActiveTool: async (
      laneId: string,
      tool: WorkToolId | null,
      openTools: WorkToolId[] = [],
      pin?: OpenProjectBinding | null,
    ): Promise<void> => {
      await callPinnedOrBoundRuntimeActionOr(
        pin,
        "work_tools",
        "setActiveTool",
        { args: { laneId, tool, openTools } satisfies WorkToolsSetActiveToolArgs },
        async () => undefined,
      );
    },
    readObservationPreview: async (
      observationPath: string,
      pin?: OpenProjectBinding | null,
    ): Promise<WorkToolsObservationPreview | null> => {
      const runtime = await callPinnedOrBoundRuntimeActionIfBound<WorkToolsObservationPreview | null>(pin,
        "work_tools",
        "readObservationPreview",
        { args: { path: observationPath } satisfies WorkToolsReadObservationPreviewArgs },
      );
      return runtime.handled ? runtime.result : null;
    },
    /**
     * A browser tab's newest frame on the machine the pin names, for a person
     * watching from here. Each call renews a short watch there; stop calling
     * and the frames stop. Null when that machine has no such tab.
     */
    readBrowserTabFrame: async (
      args: { tabId: string; maxWidth?: number | null; viewport?: BuiltInBrowserRemoteViewport | null },
      pin?: OpenProjectBinding | null,
    ): Promise<BuiltInBrowserRemoteTabFrame | null> => {
      const runtime = await callPinnedOrBoundRuntimeActionIfBound<BuiltInBrowserRemoteTabFrame | null>(pin,
        "work_tools",
        "readBrowserTabFrame",
        { args },
      );
      return runtime.handled ? runtime.result : null;
    },
    /** A person's click, scroll or typing into that tab (Take control), or the answer to its HTTP sign-in. */
    sendBrowserTabInput: async (
      args: { tabId: string; event: BuiltInBrowserRemoteInputEvent },
      pin?: OpenProjectBinding | null,
    ): Promise<{ ok: boolean }> => callPinnedOrBoundRuntimeActionOr<{ ok: boolean }>(
      pin,
      "work_tools",
      "sendBrowserTabInput",
      { args },
      async () => ({ ok: false }),
    ),
    /** Dev servers on the lane's machine; see `builtInBrowser.getDevServers`. */
    listDevServers: async (
      args: DevServersArgs = {},
      pin?: OpenProjectBinding | null,
    ): Promise<DevServersResult> => listDevServersForPin(args, pin),
    /** Stop a server a chat's agent started, on the chat's machine. Runtime-only. */
    stopDevServer: async (
      args: DevServerStopArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<DevServerStopResult> => callPinnedOrBoundRuntimeActionOr<DevServerStopResult>(
      pin,
      "work_tools",
      "stopDevServer",
      { args },
      async () => ({
        ok: false,
        port: args.port,
        reason: "failed",
        error: `Stopping a server needs the ${BRAND.NAME} runtime that runs this chat.`,
      }),
    ),
    /** A dev server started or stopped on the lane's machine. */
    onDevServer: (
      cb: (event: DevServerEvent) => void,
      pin?: OpenProjectBinding | null,
    ): (() => void) => subscribeDevServerEvents(cb, pin),
    /** An agent asking this desktop to show a surface of its chat. */
    onShowRequest: (
      cb: (request: WorkToolShowRequest) => void,
      pin?: OpenProjectBinding | null,
    ): (() => void) => subscribeWorkToolShowRequests(cb, pin),
    /**
     * Tell the brain that asked what this desktop did. Routed to the runtime
     * the request came from: the pin it was heard on, else the bound one.
     */
    acknowledgeShow: async (
      ack: WorkToolShowAck,
      pin?: OpenProjectBinding | null,
    ): Promise<{ ok: boolean }> => {
      try {
        return await callPinnedOrBoundRuntimeActionOr<{ ok: boolean }>(
          pin,
          "work_tools",
          "acknowledgeShow",
          { args: ack },
          async () => ({ ok: false }),
        );
      } catch {
        return { ok: false };
      }
    },
  },
  tests: {
    listSuites: async (pin?: OpenProjectBinding | null): Promise<TestSuiteDefinition[]> => {
      if (pin) return callPinnedRuntimeAction<TestSuiteDefinition[]>(pin, "tests", "listSuites");
      const runtime = await callProjectRuntimeActionIfBound<
        TestSuiteDefinition[]
      >("tests", "listSuites");
      return runtime.handled
        ? runtime.result
        : ipcRenderer.invoke(IPC.testsListSuites);
    },
    run: async (args: RunTestSuiteArgs, pin?: OpenProjectBinding | null): Promise<TestRunSummary> => {
      const runtime = await callPinnedOrBoundRuntimeActionIfBound<TestRunSummary>(pin,
        "tests",
        "run",
        { args },
      );
      return runtime.handled
        ? runtime.result
        : ipcRenderer.invoke(IPC.testsRun, args);
    },
    stop: async (args: StopTestRunArgs, pin?: OpenProjectBinding | null): Promise<void> => {
      const runtime = await callPinnedOrBoundRuntimeActionIfBound<void>(pin,
        "tests",
        "stop",
        { args },
      );
      return runtime.handled
        ? runtime.result
        : ipcRenderer.invoke(IPC.testsStop, args);
    },
    listRuns: async (
      args: ListTestRunsArgs = {},
      pin?: OpenProjectBinding | null,
    ): Promise<TestRunSummary[]> => {
      const runtime = await callPinnedOrBoundRuntimeActionIfBound<TestRunSummary[]>(pin,
        "tests",
        "listRuns",
        { args },
      );
      return runtime.handled
        ? runtime.result
        : ipcRenderer.invoke(IPC.testsListRuns, args);
    },
    getLogTail: async (args: GetTestLogTailArgs, pin?: OpenProjectBinding | null): Promise<string> => {
      const runtime = await callPinnedOrBoundRuntimeActionIfBound<string>(pin,
        "tests",
        "getLogTail",
        { args },
      );
      return runtime.handled
        ? runtime.result
        : ipcRenderer.invoke(IPC.testsGetLogTail, args);
    },
    onEvent: (cb: (ev: TestEvent) => void, pin?: OpenProjectBinding | null) => {
      const removePinned = subscribePinnedFanoutEvents(pin, remoteTestEventFanout, cb, "tests.onEvent");
      if (removePinned) return removePinned;
      const listener = (
        _event: Electron.IpcRendererEvent,
        payload: TestEvent,
      ) => cb(payload);
      ipcRenderer.on(IPC.testsEvent, listener);
      const unsubscribeRemote = subscribeRemoteTestEvents(cb);
      return () => {
        unsubscribeRemote();
        ipcRenderer.removeListener(IPC.testsEvent, listener);
      };
    },
  },
  projectConfig: {
    get: async (pin?: OpenProjectBinding | null): Promise<ProjectConfigSnapshot> => {
      if (pin) {
        return callPinnedRuntimeAction<ProjectConfigSnapshot>(pin, "project_config", "get");
      }
      const runtime =
        await callProjectRuntimeActionIfBound<ProjectConfigSnapshot>(
          "project_config",
          "get",
        );
      return runtime.handled
        ? runtime.result
        : projectConfigSnapshotCache.get();
    },
    validate: async (
      candidate: ProjectConfigCandidate,
      pin?: OpenProjectBinding | null,
    ): Promise<ProjectConfigValidationResult> => {
      const runtime =
        await callPinnedOrBoundRuntimeActionIfBound<ProjectConfigValidationResult>(pin,
          "project_config",
          "validate",
          { args: candidate },
        );
      return runtime.handled
        ? runtime.result
        : ipcRenderer.invoke(IPC.projectConfigValidate, { candidate });
    },
    save: async (
      candidate: ProjectConfigCandidate,
      pin?: OpenProjectBinding | null,
    ): Promise<ProjectConfigSnapshot> => {
      projectConfigSnapshotCache.clear();
      try {
        if (pin) {
          const pinned = await callPinnedRuntimeAction<ProjectConfigSnapshot>(
            pin,
            "project_config",
            "save",
            { args: candidate },
          );
          projectConfigSnapshotCache.clear();
          return pinned;
        }
        const runtime =
          await callProjectRuntimeActionIfBound<ProjectConfigSnapshot>(
            "project_config",
            "save",
            { args: candidate },
          );
        const snapshot = runtime.handled
          ? runtime.result
          : await ipcRenderer.invoke(IPC.projectConfigSave, { candidate });
        projectConfigSnapshotCache.clear();
        return snapshot;
      } catch (error) {
        projectConfigSnapshotCache.clear();
        throw error;
      }
    },
    diffAgainstDisk: async (pin?: OpenProjectBinding | null): Promise<ProjectConfigDiff> => {
      const runtime = await callPinnedOrBoundRuntimeActionIfBound<ProjectConfigDiff>(pin,
        "project_config",
        "diffAgainstDisk",
      );
      return runtime.handled
        ? runtime.result
        : ipcRenderer.invoke(IPC.projectConfigDiffAgainstDisk);
    },
    resolveAccountSettingNotice: async (
      args: { key: string; choice: "use_local" | "keep" },
      pin?: OpenProjectBinding | null,
    ): Promise<ProjectConfigSnapshot> => {
      projectConfigSnapshotCache.clear();
      try {
        // Only a brain keeps these notices; without one there is nothing to
        // answer, so the snapshot comes back as it is.
        return await callPinnedOrBoundRuntimeActionOr<ProjectConfigSnapshot>(
          pin,
          "project_config",
          "resolveAccountSettingNotice",
          { args },
          () => projectConfigSnapshotCache.get(),
        );
      } finally {
        projectConfigSnapshotCache.clear();
      }
    },
  },
  zoom: {
    getLevel: (): number => webFrame.getZoomLevel(),
    setLevel: (level: number): void => webFrame.setZoomLevel(level),
    getFactor: (): number => webFrame.getZoomFactor(),
    /**
     * Keep the native window controls in step with the renderer's own header:
     * on Windows, resize/recolour the caption strip; on macOS, re-centre the
     * traffic lights for the zoom factor (the OS owns their size and colour).
     */
    setTitleBarOverlay: async (arg: {
      theme?: "dark" | "light";
      zoomFactor?: number;
    }): Promise<{ applied: boolean }> =>
      ipcRenderer.invoke(IPC.appSetTitleBarOverlay, arg),
    onCommand: (cb: (command: AppZoomCommand) => void) =>
      subscribeAppCommand("zoom", cb),
  },
  cto: {
    getState: async (
      args: CtoGetStateArgs = {},
      pin?: OpenProjectBinding | null,
    ): Promise<CtoSnapshot> =>
      callPinnedOrBoundRuntimeActionOr(
        pin,
        "cto_state",
        "getSnapshot",
        {},
        () => ipcRenderer.invoke(IPC.ctoGetState, args),
      ),
    ensureSession: async (
      args: CtoEnsureSessionArgs = {},
      pin?: OpenProjectBinding | null,
    ): Promise<AgentChatSession> =>
      callPinnedOrBoundRuntimeActionOr(pin, "chat", "ensureCtoSession", { args }, () =>
        ipcRenderer.invoke(IPC.ctoEnsureSession, args),
      ),
    /**
     * Give the CTO a fresh provider thread on its home machine. CTO-only in
     * the action policy; the plain-IPC fallback is the desktop's own path when
     * no project runtime is bound.
     */
    refreshContext: async (pin?: OpenProjectBinding | null): Promise<CtoRefreshContextResult> =>
      callPinnedOrBoundRuntimeActionOr(pin, "cto_state", "refreshContext", {}, () =>
        ipcRenderer.invoke(IPC.ctoRefreshContext),
      ),
    /**
     * The CTO's new home takes it from the account copy. Sent to the new
     * home's own pin, never the tab's: that machine restores and writes it.
     * No plain-IPC fallback: only a brain holds the account vault.
     */
    adoptAccountCopy: async (args: CtoAdoptAccountCopyArgs, pin: OpenProjectBinding | null): Promise<CtoAdoptAccountCopyResult> =>
      callPinnedOrBoundRuntimeActionOr(
        pin,
        "cto_state",
        "adoptAccountCopy",
        { args: { home: args?.home ?? null, ...(args?.fromHome ? { fromHome: args.fromHome } : {}) } },
        async () => ({ restored: false, fromName: null, savedAt: null }),
      ),
    getAccountCopyStatus: async (pin: OpenProjectBinding | null): Promise<CtoAccountCopyStatus> =>
      callPinnedOrBoundRuntimeActionOr(pin, "cto_state", "getAccountCopyStatus", {}, async () => ({
        available: false,
        savedAt: null,
        ownerName: null,
        ownerIsThisMachine: false,
      })),
    /**
     * The CTO's home record, read by the machine that holds the checkout
     * (pass the checkout's pin): it proves the repository's addresses itself.
     */
    getHomeMachine: async (args: { syncFirst?: boolean }, pin: OpenProjectBinding | null): Promise<{ available: boolean; value: CtoHomeMachineRecord | null }> =>
      callPinnedOrBoundRuntimeActionOr(pin, "cto_state", "getHomeMachine", { args: { syncFirst: args?.syncFirst === true } }, async () => ({ available: false, value: null })),
    setHomeMachine: async (args: { record: CtoHomeMachineRecord }, pin: OpenProjectBinding | null): Promise<{ synced: boolean }> =>
      callPinnedOrBoundRuntimeActionOr(pin, "cto_state", "setHomeMachine", { args: { record: args.record } }, async () => ({ synced: false })),
    updateIdentity: async (
      args: CtoUpdateIdentityArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<CtoSnapshot> =>
      callPinnedOrBoundRuntimeActionOr(
        pin,
        "cto_state",
        "updateIdentity",
        { arg: args.patch ?? {} },
        () => ipcRenderer.invoke(IPC.ctoUpdateIdentity, args),
      ),
    getMemory: async (pin?: OpenProjectBinding | null): Promise<CtoMemorySnapshot> =>
      callPinnedOrBoundRuntimeActionOr(pin, "cto_memory", "getSnapshot", {}, () =>
        ipcRenderer.invoke(IPC.ctoGetMemory, {}),
      ),
    updateNotes: async (
      args: CtoUpdateNotesArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<CtoMemorySnapshot> =>
      callPinnedOrBoundRuntimeActionOr(pin, "cto_memory", "updateNotes", { args }, () =>
        ipcRenderer.invoke(IPC.ctoUpdateNotes, args),
      ),
    updateOpenWork: async (
      args: CtoUpdateOpenWorkArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<CtoMemorySnapshot> =>
      callPinnedOrBoundRuntimeActionOr(pin, "cto_memory", "updateOpenWork", { args }, () =>
        ipcRenderer.invoke(IPC.ctoUpdateOpenWork, args),
      ),
    getSkill: async (args: CtoGetSkillArgs, pin?: OpenProjectBinding | null): Promise<CtoSkillFile | null> =>
      callPinnedOrBoundRuntimeActionOr(pin, "cto_memory", "getSkill", { args }, () =>
        ipcRenderer.invoke(IPC.ctoGetSkill, args),
      ),
    writeSkill: async (args: CtoWriteSkillArgs, pin?: OpenProjectBinding | null): Promise<CtoWriteSkillResult> =>
      callPinnedOrBoundRuntimeActionOr(pin, "cto_memory", "writeSkill", { args }, () =>
        ipcRenderer.invoke(IPC.ctoWriteSkill, args),
      ),
    deleteSkill: async (args: CtoDeleteSkillArgs, pin?: OpenProjectBinding | null): Promise<CtoMemorySnapshot> =>
      callPinnedOrBoundRuntimeActionOr(pin, "cto_memory", "deleteSkill", { args }, () =>
        ipcRenderer.invoke(IPC.ctoDeleteSkill, args),
      ),
    undoLearned: async (args: CtoUndoLearnedArgs, pin?: OpenProjectBinding | null): Promise<CtoUndoLearnedResult> =>
      callPinnedOrBoundRuntimeActionOr(pin, "cto_memory", "undoLearned", { args }, () =>
        ipcRenderer.invoke(IPC.ctoUndoLearned, args),
      ),
    searchMemoryArchive: async (
      args: CtoArchiveQuery,
      pin?: OpenProjectBinding | null,
    ): Promise<CtoArchivePage> =>
      callPinnedOrBoundRuntimeActionOr(pin, "cto_memory", "searchArchive", { args }, () =>
        ipcRenderer.invoke(IPC.ctoSearchMemoryArchive, args),
      ),
    recallArchivedNote: async (
      args: CtoRecallArchivedArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<CtoMemorySnapshot> =>
      callPinnedOrBoundRuntimeActionOr(pin, "cto_memory", "recallArchived", { args }, () =>
        ipcRenderer.invoke(IPC.ctoRecallArchivedNote, args),
      ),
    getLinearConnectionStatus: async (pin?: OpenProjectBinding | null): Promise<LinearConnectionStatus> =>
      callPinnedOrBoundRuntimeActionOr(
        pin,
        "linear_issue_tracker",
        "getConnectionStatus",
        {},
        () => ipcRenderer.invoke(IPC.ctoGetLinearConnectionStatus),
      ),
    setLinearToken: async (
      args: CtoSetLinearTokenArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<LinearConnectionStatus> =>
      writeLinearCredentialThenStatus(pin, "setToken", { arg: args.token }, () =>
        ipcRenderer.invoke(IPC.ctoSetLinearToken, args),
      ),
    clearLinearToken: async (pin?: OpenProjectBinding | null): Promise<LinearConnectionStatus> =>
      writeLinearCredentialThenStatus(pin, "clearToken", {}, () =>
        ipcRenderer.invoke(IPC.ctoClearLinearToken),
      ),
    getOnboardingState: async (pin?: OpenProjectBinding | null): Promise<CtoOnboardingState> =>
      callPinnedOrBoundRuntimeActionOr(pin, "cto_state", "getOnboardingState", {}, () =>
        ipcRenderer.invoke(IPC.ctoGetOnboardingState),
      ),
    completeOnboardingStep: async (args: {
      stepId: string;
    }, pin?: OpenProjectBinding | null): Promise<CtoOnboardingState> =>
      callPinnedOrBoundRuntimeActionOr(
        pin,
        "cto_state",
        "completeOnboardingStep",
        { arg: args.stepId },
        () => ipcRenderer.invoke(IPC.ctoCompleteOnboardingStep, args),
      ),
    previewSystemPrompt: async (
      args: { identityOverride?: Record<string, unknown> } = {},
      pin?: OpenProjectBinding | null,
    ): Promise<CtoSystemPromptPreview> =>
      callPinnedOrBoundRuntimeActionOr(
        pin,
        "cto_state",
        "previewSystemPrompt",
        { arg: args.identityOverride },
        () => ipcRenderer.invoke(IPC.ctoPreviewSystemPrompt, args),
      ),
    getLinearProjects: async (pin?: OpenProjectBinding | null): Promise<CtoLinearProject[]> =>
      callPinnedOrBoundRuntimeActionOr(
        pin,
        "linear_issue_tracker",
        "listProjects",
        {},
        () => ipcRenderer.invoke(IPC.ctoGetLinearProjects),
      ),
    getLinearQuickView: async (pin?: OpenProjectBinding | null): Promise<CtoLinearQuickView> =>
      callPinnedOrBoundRuntimeActionOr(pin,
        "linear_issue_tracker",
        "getQuickView",
        {},
        () => ipcRenderer.invoke(IPC.ctoGetLinearQuickView),
      ),
    getLinearIssuePickerData:
      async (pin?: OpenProjectBinding | null): Promise<CtoGetLinearIssuePickerDataResult> =>
        callPinnedOrBoundRuntimeActionOr(pin,
          "linear_issue_tracker",
          "getIssuePickerData",
          {},
          () => ipcRenderer.invoke(IPC.ctoGetLinearIssuePickerData),
        ),
    searchLinearIssues: async (
      args: CtoSearchLinearIssuesArgs = {},
      pin?: OpenProjectBinding | null,
    ): Promise<CtoSearchLinearIssuesResult> =>
      callPinnedOrBoundRuntimeActionOr(pin,
        "linear_issue_tracker",
        "searchIssues",
        { args },
        () => ipcRenderer.invoke(IPC.ctoSearchLinearIssues, args),
      ),
    getLinearIssueComments: async (
      args: { issueId: string },
      pin?: OpenProjectBinding | null,
    ): Promise<CtoLinearIssueComment[]> =>
      callPinnedOrBoundRuntimeActionOr(pin,
        "linear_issue_tracker",
        "fetchIssueComments",
        // The tracker takes the id itself, like `fetchIssueById` below; passing
        // `{ args }` handed it the whole object and every runtime read failed.
        { arg: args.issueId },
        () => ipcRenderer.invoke(IPC.ctoGetLinearIssueComments, args),
      ),
    createLinearIssue: async (args: LinearIssueCreateInput, pin?: OpenProjectBinding | null): Promise<NormalizedLinearIssue> =>
      callPinnedOrBoundRuntimeActionOr(pin, "linear_issue_tracker", "createIssue", { arg: args }, () =>
        ipcRenderer.invoke(IPC.ctoCreateLinearIssue, args),
      ),
    getLinearIssueCreateOptions: async (args: { teamKey: string }, pin?: OpenProjectBinding | null): Promise<LinearIssueCreateOptions> =>
      callPinnedOrBoundRuntimeActionOr(pin, "linear_issue_tracker", "getIssueCreateOptions", { arg: args.teamKey }, () =>
        ipcRenderer.invoke(IPC.ctoGetLinearIssueCreateOptions, args),
      ),
    listLinearProjectMilestones: async (args: { projectId: string }, pin?: OpenProjectBinding | null): Promise<LinearProjectMilestone[]> =>
      callPinnedOrBoundRuntimeActionOr(pin, "linear_issue_tracker", "listProjectMilestones", { arg: args.projectId }, () =>
        ipcRenderer.invoke(IPC.ctoListLinearProjectMilestones, args),
      ),
    uploadLinearFile: async (args: { filename: string; contentType: string; dataBase64: string }, pin?: OpenProjectBinding | null): Promise<LinearUploadResult> =>
      callPinnedOrBoundRuntimeActionOr(pin, "linear_issue_tracker", "uploadFile", { arg: args }, () =>
        ipcRenderer.invoke(IPC.ctoUploadLinearFile, args),
      ),
    createLinearIssueComment: async (
      args: CtoCreateLinearIssueCommentArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<{ commentId: string }> =>
      callPinnedOrBoundRuntimeActionOr(pin,
        "linear_issue_tracker",
        "createComment",
        { argsList: [args.issueId, args.body] },
        () => ipcRenderer.invoke(IPC.ctoCreateLinearIssueComment, args),
      ),
    getLinearIssue: async (
      args: CtoGetLinearIssueArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<NormalizedLinearIssue | null> =>
      callPinnedOrBoundRuntimeActionOr(pin,
        "linear_issue_tracker",
        "fetchIssueById",
        { arg: args.issueId },
        () => ipcRenderer.invoke(IPC.ctoGetLinearIssue, args),
      ),
    cancelLinearIssue: async (issueId: string, pin?: OpenProjectBinding | null): Promise<{ canceled: boolean; issue: NormalizedLinearIssue | null }> =>
      callPinnedOrBoundRuntimeActionOr(pin, "linear_issue_tracker", "cancelIssue", { argsList: [issueId] }, linearAgentUnavailable),
    updateLinearIssue: async (
      args: CtoUpdateLinearIssueArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<NormalizedLinearIssue | null> => {
      const { issueId, ...patch } = args;
      return callPinnedOrBoundRuntimeActionOr(pin,
        "linear_issue_tracker",
        "updateIssue",
        { argsList: [issueId, patch] },
        () => ipcRenderer.invoke(IPC.ctoUpdateLinearIssue, args),
      );
    },
    countLinearIssues: async (
      args: CtoCountLinearIssuesArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<CtoCountLinearIssuesResult> =>
      callPinnedOrBoundRuntimeActionOr(pin,
        "linear_issue_tracker",
        "countIssues",
        { args },
        () => ipcRenderer.invoke(IPC.ctoCountLinearIssues, args),
      ),
    getLinearCustomViews: async (pin?: OpenProjectBinding | null): Promise<CtoLinearCustomView[]> =>
      callPinnedOrBoundRuntimeActionOr(pin,
        "linear_issue_tracker",
        "listCustomViews",
        {},
        () => ipcRenderer.invoke(IPC.ctoGetLinearCustomViews),
      ),
    // Display settings, rail lists, documents and the branch lookup go to the
    // Linear reader machine by its pin. A brain without these actions rejects
    // normally; the renderer then shows Linear's defaults / an empty rail.
    getLinearViewPreferences: async (
      args: CtoGetLinearViewPreferencesArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<LinearDisplayPreferences> =>
      callPinnedOrBoundRuntimeActionOr(pin,
        "linear_issue_tracker",
        "getViewPreferences",
        { args },
        () => ipcRenderer.invoke(IPC.ctoGetLinearViewPreferences, args),
      ),
    updateLinearViewPreferences: async (
      args: CtoUpdateLinearViewPreferencesArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<CtoUpdateLinearViewPreferencesResult> =>
      callPinnedOrBoundRuntimeActionOr(pin,
        "linear_issue_tracker",
        "updateViewPreferences",
        { args },
        () => ipcRenderer.invoke(IPC.ctoUpdateLinearViewPreferences, args),
      ),
    getLinearRailData: async (
      args: { teamKey?: string | null } | undefined,
      pin?: OpenProjectBinding | null,
    ): Promise<CtoLinearRailData> =>
      callPinnedOrBoundRuntimeActionOr(pin,
        "linear_issue_tracker",
        "getRailData",
        { args: args ?? {} },
        () => ipcRenderer.invoke(IPC.ctoGetLinearRailData, args ?? {}),
      ),
    getLinearDocument: async (
      args: { documentId: string },
      pin?: OpenProjectBinding | null,
    ): Promise<CtoLinearDocument | null> =>
      callPinnedOrBoundRuntimeActionOr(pin,
        "linear_issue_tracker",
        "getDocument",
        { args },
        () => ipcRenderer.invoke(IPC.ctoGetLinearDocument, args),
      ),
    // ---- The ADE Linear agent (runtime-only; no project, no agent) ----
    getLinearAgentOverview: async (pin?: OpenProjectBinding | null): Promise<LinearAgentOverview> =>
      callPinnedOrBoundRuntimeActionOr(pin, "linear_agent", "getOverview", {}, linearAgentUnavailable),
    startLinearAgentInstall: async (pin?: OpenProjectBinding | null): Promise<LinearAgentInstallStart> =>
      callPinnedOrBoundRuntimeActionOr(pin, "linear_agent", "startInstall", {}, linearAgentUnavailable),
    getLinearAgentInstallSession: async (
      sessionId: string,
      pin?: OpenProjectBinding | null,
    ): Promise<LinearAgentInstallSession> =>
      callPinnedOrBoundRuntimeActionOr(pin, "linear_agent", "getInstallSession", { args: { sessionId } }, linearAgentUnavailable),
    registerLinearAgentMember: async (
      args?: { replace?: boolean },
      pin?: OpenProjectBinding | null,
    ): Promise<LinearAgentOverview> =>
      callPinnedOrBoundRuntimeActionOr(pin, "linear_agent", "registerMember", { args: { replace: args?.replace === true } }, linearAgentUnavailable),
    unregisterLinearAgentMember: async (pin?: OpenProjectBinding | null): Promise<LinearAgentOverview> =>
      callPinnedOrBoundRuntimeActionOr(pin, "linear_agent", "unregisterMember", {}, linearAgentUnavailable),
    updateLinearAgentSettings: async (
      args: { fallbackMode: "reply" | "runner"; runner: "self" | null },
      pin?: OpenProjectBinding | null,
    ): Promise<LinearAgentOverview> =>
      callPinnedOrBoundRuntimeActionOr(pin, "linear_agent", "updateSettings", { args }, linearAgentUnavailable),
    uninstallLinearAgent: async (pin?: OpenProjectBinding | null): Promise<LinearAgentOverview> =>
      callPinnedOrBoundRuntimeActionOr(pin, "linear_agent", "uninstall", {}, linearAgentUnavailable),
    getLinearInbox: async (args?: { first?: number; includeRead?: boolean }, pin?: OpenProjectBinding | null): Promise<LinearInboxNotification[]> =>
      callPinnedOrBoundRuntimeActionOr(pin, "linear_issue_tracker", "listNotifications", { args: args ?? {} }, linearAgentUnavailable),
    markLinearNotification: async (args: { notificationId: string; action: "read" | "archive" }, pin?: OpenProjectBinding | null): Promise<void> =>
      callPinnedOrBoundRuntimeActionOr(pin, "linear_issue_tracker", "markNotification", { args }, linearAgentUnavailable),
    getLinearIssueRelationsIssue: async (issueId: string, pin?: OpenProjectBinding | null): Promise<LinearAgentNormalizedIssue | null> =>
      callPinnedOrBoundRuntimeActionOr(pin, "linear_issue_tracker", "fetchIssueById", { argsList: [issueId] }, linearAgentUnavailable),
    setLinearOAuthClient: async (
      args: CtoSetLinearOAuthClientArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<LinearConnectionStatus> => {
      const runtime = await callPinnedOrBoundRuntimeActionIfBound<void>(pin,
        "linear_credentials",
        "setOAuthClientCredentials",
        { args },
      );
      if (runtime.handled) {
        return callPinnedOrBoundRuntimeActionOr(pin,
          "linear_issue_tracker",
          "getConnectionStatus",
          {},
          () => ipcRenderer.invoke(IPC.ctoSetLinearOAuthClient, args),
        );
      }
      return ipcRenderer.invoke(IPC.ctoSetLinearOAuthClient, args);
    },
    clearLinearOAuthClient: async (pin?: OpenProjectBinding | null): Promise<LinearConnectionStatus> => {
      const runtime = await callPinnedOrBoundRuntimeActionIfBound<void>(pin,
        "linear_credentials",
        "clearOAuthClientCredentials",
        {},
      );
      if (runtime.handled) {
        return callPinnedOrBoundRuntimeActionOr(pin,
          "linear_issue_tracker",
          "getConnectionStatus",
          {},
          () => ipcRenderer.invoke(IPC.ctoClearLinearOAuthClient),
        );
      }
      return ipcRenderer.invoke(IPC.ctoClearLinearOAuthClient);
    },
    startLinearOAuth: async (pin?: OpenProjectBinding | null): Promise<CtoStartLinearOAuthResult> =>
      callPinnedOrBoundRuntimeActionOr(pin, "linear_oauth", "startSession", {}, () =>
        ipcRenderer.invoke(IPC.ctoStartLinearOAuth),
      ),
    getLinearOAuthSession: async (
      args: CtoGetLinearOAuthSessionArgs,
      pin?: OpenProjectBinding | null,
    ): Promise<CtoGetLinearOAuthSessionResult> =>
      callPinnedOrBoundRuntimeActionOr(
        pin,
        "linear_oauth",
        "getSession",
        { arg: args.sessionId },
        () => ipcRenderer.invoke(IPC.ctoGetLinearOAuthSession, args),
      ),
    runProjectScan: async (pin?: OpenProjectBinding | null): Promise<CtoRunProjectScanResult> =>
      callPinnedOrBoundRuntimeActionOr(pin, "cto_state", "runProjectScan", {}, () =>
        ipcRenderer.invoke(IPC.ctoRunProjectScan),
      ),
    getAttention: async (pin?: OpenProjectBinding | null): Promise<CtoAttentionState> =>
      callPinnedOrBoundRuntimeActionOr(pin, "cto_state", "getAttention", {}, () =>
        ipcRenderer.invoke(IPC.ctoGetAttention),
      ),
    getNeeds: async (pin?: OpenProjectBinding | null): Promise<CtoNeedsSnapshot> =>
      callPinnedOrBoundRuntimeActionOr(pin, "cto_state", "getNeeds", {}, () =>
        ipcRenderer.invoke(IPC.ctoGetNeeds),
      ),
  },
  // Keep-awake is a "This computer" section: with no pin it means this
  // computer, so it goes to local IPC (which asks this machine's own brain),
  // never to the project tab's bound runtime, which may be another machine.
  keepAwakeGet: async (pin?: OpenProjectBinding | null): Promise<KeepAwakeSnapshot> => {
    if (pin) return await callPinnedRuntimeAction<KeepAwakeSnapshot>(pin, "keep_awake", "getSnapshot", {});
    await ipcRenderer.invoke(IPC.keepAwakeMigrateLegacy).catch(() => false);
    return await ipcRenderer.invoke(IPC.keepAwakeGet);
  },
  keepAwakeSetLevel: async (level: KeepAwakeLevel, pin?: OpenProjectBinding | null): Promise<KeepAwakeSnapshot> => {
    if (pin) {
      return await callPinnedRuntimeAction<KeepAwakeSnapshot>(pin, "keep_awake", "setLevel", { args: { level } });
    }
    await ipcRenderer.invoke(IPC.keepAwakeMigrateLegacy).catch(() => false);
    return await ipcRenderer.invoke(IPC.keepAwakeSetLevel, level);
  },
  keepAwakeFixSystemSleep: async (pin?: OpenProjectBinding | null): Promise<KeepAwakeFixResult> => {
    if (pin) return await callPinnedRuntimeAction<KeepAwakeFixResult>(pin, "keep_awake", "fixSystemSleep", {});
    // macOS fixes run in this desktop process; elsewhere the brain owns the level first.
    if (process.platform !== "darwin") await ipcRenderer.invoke(IPC.keepAwakeMigrateLegacy).catch(() => false);
    return await ipcRenderer.invoke(IPC.keepAwakeFixSystemSleep);
  },
  keepAwakeApplyLidClosed: (disabled: boolean, pin?: OpenProjectBinding | null): Promise<{ ok: boolean; error: string | null }> =>
    pin
      ? Promise.resolve({ ok: false, error: "Open Settings on the selected Mac to change lid-closed mode." })
      : ipcRenderer.invoke(IPC.keepAwakeApplyLidClosed, disabled),
  laneShare: {
    list: (args?: LaneShareListArgs, pin?: OpenProjectBinding | null): Promise<LaneShareListResult> =>
      callLaneShareAction<LaneShareListResult>("list", { ...(args ?? {}) }, pin),
    create: (args: LaneShareCreateArgs, pin?: OpenProjectBinding | null): Promise<LaneShareCreateResult> =>
      callLaneShareAction<LaneShareCreateResult>("create", { ...args }, pin),
    updateRights: (args: LaneShareUpdateRightsArgs, pin?: OpenProjectBinding | null): Promise<LaneShareUpdateRightsResult> =>
      callLaneShareAction<LaneShareUpdateRightsResult>("updateRights", { ...args }, pin),
    revoke: (args: { grantId: string }, pin?: OpenProjectBinding | null): Promise<LaneShareRevokeResult> =>
      callLaneShareAction<LaneShareRevokeResult>("revoke", { grantId: args.grantId }, pin),
    resendInvite: (args: { grantId: string }, pin?: OpenProjectBinding | null): Promise<LaneShareResendResult> =>
      callLaneShareAction<LaneShareResendResult>("resendInvite", { grantId: args.grantId }, pin),
    listReceived: (pin?: OpenProjectBinding | null): Promise<LaneShareReceivedResult> =>
      callLaneShareAction<LaneShareReceivedResult>("listReceived", {}, pin),
    leave: (args: { grantId: string }, pin?: OpenProjectBinding | null): Promise<LaneShareLeaveResult> =>
      callLaneShareAction<LaneShareLeaveResult>("leave", { grantId: args.grantId }, pin),
    move: <T = unknown>(action: LaneShareMoveAction, args: Record<string, unknown>, pin?: OpenProjectBinding | null): Promise<T> =>
      callLaneShareAction<T>(action, { ...args }, pin),
    onEvent: (cb: (event: LaneShareEvent) => void, pin?: OpenProjectBinding | null): (() => void) => {
      const removePinned = subscribePinnedProjectRuntimeEvents(
        pin,
        (payload) => toWrappedEvent<LaneShareEvent>(payload, "lane_share_event"),
        cb,
        "lane share",
      );
      return removePinned ?? remoteLaneShareEventFanout.subscribe(cb);
    },
  },
  // Lane sharing, the guest's side: account calls of THIS computer's account
  // (main asks the directory with its own token). No pin: no machine is
  // asked; the shared lane's machine is reached only by the renderer's guest
  // connection with the one-use ticket `connect` answers.
  laneShareGuest: {
    listReceived: (): Promise<LaneShareReceivedResult> => ipcRenderer.invoke(IPC.laneShareGuestListReceived),
    listGiven: (): Promise<LaneShareGivenEntry[]> => ipcRenderer.invoke(IPC.laneShareGuestListGiven),
    revokeGiven: (args: { grantId: string }): Promise<LaneShareRevokeGivenResult> =>
      ipcRenderer.invoke(IPC.laneShareGuestRevokeGiven, { grantId: args.grantId }),
    open: (args: { grantId: string }): Promise<LaneShareOpenResult> =>
      ipcRenderer.invoke(IPC.laneShareGuestOpen, { grantId: args.grantId }),
    accept: (args: { grantId: string }): Promise<LaneShareAcceptResult> =>
      ipcRenderer.invoke(IPC.laneShareGuestAccept, { grantId: args.grantId }),
    leave: (args: { grantId: string }): Promise<LaneShareLeaveResult> =>
      ipcRenderer.invoke(IPC.laneShareGuestLeave, { grantId: args.grantId }),
    connect: (args: { grantId: string; dpopThumbprint: string }): Promise<LaneShareConnectTicket> =>
      ipcRenderer.invoke(IPC.laneShareGuestConnect, { grantId: args.grantId, dpopThumbprint: args.dpopThumbprint }),
  },
  // ADE MCP is a "This computer" section like keep-awake: no pin means
  // this machine's own brain (through main), a pin means that machine's brain.
  remoteMcpCall: async <T = unknown>(
    action: RemoteMcpAction,
    args?: Record<string, unknown>,
    pin?: OpenProjectBinding | null,
  ): Promise<T> => {
    if (pin) return await callPinnedRuntimeAction<T>(pin, "remote_mcp", action, { args: args ?? {} });
    return await ipcRenderer.invoke(IPC.remoteMcpCall, action, args ?? {}) as T;
  },
  updateCheckForUpdates: () => ipcRenderer.invoke(IPC.updateCheckForUpdates),
  updateCheckTrackSwitch: (target: UpdateTrack): Promise<TrackSwitchCheckResult> =>
    ipcRenderer.invoke(IPC.updateCheckTrackSwitch, target),
  updateSwitchTrack: (target: UpdateTrack): Promise<UpdateTrackSwitchResult> =>
    ipcRenderer.invoke(IPC.updateSwitchTrack, target),
  updateGetState: (): Promise<AutoUpdateSnapshot> =>
    ipcRenderer.invoke(IPC.updateGetState),
  updateGetPreferences: (): Promise<AutoUpdatePreferences> =>
    ipcRenderer.invoke(IPC.updateGetPreferences),
  updateSetPreferences: (preferences: AutoUpdatePreferences): Promise<AutoUpdatePreferences> =>
    ipcRenderer.invoke(IPC.updateSetPreferences, preferences),
  updateGetInstallImpact: (): Promise<UpdateInstallImpact> =>
    ipcRenderer.invoke(IPC.updateGetInstallImpact),
  updateQuitAndInstall: (options?: { resumeChats?: boolean }): Promise<boolean> =>
    ipcRenderer.invoke(IPC.updateQuitAndInstall, options),
  updateCancelAutoApply: (): Promise<boolean> =>
    ipcRenderer.invoke(IPC.updateCancelAutoApply),
  updateDismissInstalledNotice: () =>
    ipcRenderer.invoke(IPC.updateDismissInstalledNotice),
  updateRelaunchApp: (): Promise<boolean> =>
    ipcRenderer.invoke(IPC.updateRelaunchApp),
  onUpdateEvent: (cb: (snapshot: AutoUpdateSnapshot) => void) =>
    updateEventFanout((payload) => cb(payload)),
  // This computer's build against the owner's minimum. About this app only:
  // no pin (another machine is judged from its connection status).
  clientUpdateGate: {
    getState: (): Promise<ClientUpdateGateState> => ipcRenderer.invoke(IPC.clientUpdateGateGetState),
    refresh: (): Promise<ClientUpdateGateState> => ipcRenderer.invoke(IPC.clientUpdateGateRefresh),
    onChange: (cb: (state: ClientUpdateGateState) => void) => clientUpdateGateEventFanout((payload) => cb(payload)),
    quit: (): Promise<boolean> => ipcRenderer.invoke(IPC.clientUpdateGateQuit),
  },
  // This computer's ADE.app only; no pin (see registerAppBundleOwnershipIpc).
  appBundleOwnership: {
    getStatus: (args?: { refresh?: boolean }) => ipcRenderer.invoke(IPC.appBundleOwnershipGetStatus, args ?? {}),
    fix: () => ipcRenderer.invoke(IPC.appBundleOwnershipFix),
  } satisfies AppBundleOwnershipBridge,
  // The database copies on this computer only; no pin (see registerDatabaseCopiesIpc).
  databaseCopies: {
    list: () => ipcRenderer.invoke(IPC.databaseCopiesList),
    reveal: (path: string) => ipcRenderer.invoke(IPC.databaseCopiesReveal, { path }),
    delete: (path: string) => ipcRenderer.invoke(IPC.databaseCopiesDelete, { path }),
  } satisfies DatabaseCopiesBridge,
  home: {
    clipboard: {
      getState: () => ipcRenderer.invoke(HOME_WIDGETS_IPC.clipboardGetState),
      configure: (args: { enabled?: boolean; persist?: boolean }) => ipcRenderer.invoke(HOME_WIDGETS_IPC.clipboardConfigure, args),
      clear: () => ipcRenderer.invoke(HOME_WIDGETS_IPC.clipboardClear),
      remove: (id: string) => ipcRenderer.invoke(HOME_WIDGETS_IPC.clipboardRemove, id),
      copy: (id: string) => ipcRenderer.invoke(HOME_WIDGETS_IPC.clipboardCopy, id),
      setPresence: (view: "shown" | "hidden" | null) => ipcRenderer.invoke(HOME_WIDGETS_IPC.clipboardPresence, view),
      onChanged: (cb: (state: HomeClipboardState) => void) => {
        const listener = (_event: Electron.IpcRendererEvent, state: HomeClipboardState) => cb(state);
        ipcRenderer.on(HOME_WIDGETS_IPC.clipboardChanged, listener);
        return () => ipcRenderer.removeListener(HOME_WIDGETS_IPC.clipboardChanged, listener);
      },
    },
    machine: {
      health: (args?: { detail?: boolean }) => ipcRenderer.invoke(HOME_WIDGETS_IPC.machineHealth, args ?? {}),
      listeners: () => ipcRenderer.invoke(HOME_WIDGETS_IPC.machineListeners),
      kill: (pid: number) => ipcRenderer.invoke(HOME_WIDGETS_IPC.machineKill, pid),
    },
    weather: {
      search: (query: string) => ipcRenderer.invoke(HOME_WIDGETS_IPC.weatherSearch, query),
      get: (args: { latitude: number; longitude: number }) => ipcRenderer.invoke(HOME_WIDGETS_IPC.weatherGet, args),
      locate: () => ipcRenderer.invoke(HOME_WIDGETS_IPC.weatherLocate),
    },
    nowPlaying: {
      subscribe: () => ipcRenderer.invoke(HOME_WIDGETS_IPC.nowPlayingSubscribe),
      unsubscribe: () => ipcRenderer.invoke(HOME_WIDGETS_IPC.nowPlayingUnsubscribe),
      command: (command: HomeNowPlayingCommand, sessionId?: string) => ipcRenderer.invoke(HOME_WIDGETS_IPC.nowPlayingCommand, command, sessionId),
      select: (sessionId: string | null) => ipcRenderer.invoke(HOME_WIDGETS_IPC.nowPlayingSelect, sessionId),
      onChanged: (cb: (state: HomeNowPlayingState) => void) => {
        const listener = (_event: Electron.IpcRendererEvent, state: HomeNowPlayingState) => cb(state);
        ipcRenderer.on(HOME_WIDGETS_IPC.nowPlayingChanged, listener);
        return () => ipcRenderer.removeListener(HOME_WIDGETS_IPC.nowPlayingChanged, listener);
      },
    },
    focus: {
      claimCompletion: (endsAt: number) => ipcRenderer.invoke(HOME_WIDGETS_IPC.focusClaimCompletion, endsAt),
    },
    share: {
      copyImage: (pngDataUrl: string) => ipcRenderer.invoke(HOME_WIDGETS_IPC.shareCopyImage, pngDataUrl),
      saveImage: (args: { pngDataUrl: string; fileName: string }) => ipcRenderer.invoke(HOME_WIDGETS_IPC.shareSaveImage, args),
    },
  } satisfies HomeWidgetsBridge,
  music: {
    getState: () => ipcRenderer.invoke(MUSIC_IPC.getState),
    warm: () => ipcRenderer.invoke(MUSIC_IPC.warm),
    connect: () => ipcRenderer.invoke(MUSIC_IPC.connect),
    disconnect: () => ipcRenderer.invoke(MUSIC_IPC.disconnect),
    command: (command) => ipcRenderer.invoke(MUSIC_IPC.command, command),
    queue: () => ipcRenderer.invoke(MUSIC_IPC.queue),
    search: (args) => ipcRenderer.invoke(MUSIC_IPC.search, args),
    library: (args) => ipcRenderer.invoke(MUSIC_IPC.library, args),
    recent: () => ipcRenderer.invoke(MUSIC_IPC.recent),
    tracks: (args) => ipcRenderer.invoke(MUSIC_IPC.tracks, args),
    rating: (args) => ipcRenderer.invoke(MUSIC_IPC.rating, args),
    setRating: (args) => ipcRenderer.invoke(MUSIC_IPC.setRating, args),
    charts: () => ipcRenderer.invoke(MUSIC_IPC.charts),
    account: () => ipcRenderer.invoke(MUSIC_IPC.account),
    unload: () => ipcRenderer.invoke(MUSIC_IPC.unload),
    showSignIn: () => ipcRenderer.invoke(MUSIC_IPC.showSignIn),
    cancelSignIn: () => ipcRenderer.invoke(MUSIC_IPC.cancelSignIn),
    selectProvider: (provider) => ipcRenderer.invoke(MUSIC_IPC.selectProvider, provider),
    configureSpotify: (args) => ipcRenderer.invoke(MUSIC_IPC.configureSpotify, args),
    devices: () => ipcRenderer.invoke(MUSIC_IPC.devices),
    transfer: (args) => ipcRenderer.invoke(MUSIC_IPC.transfer, args),
    onState: (cb: (state: MusicState) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, state: MusicState) => cb(state);
      ipcRenderer.on(MUSIC_IPC.stateEvent, listener);
      return () => ipcRenderer.removeListener(MUSIC_IPC.stateEvent, listener);
    },
  } satisfies MusicBridge,
  perf: {
    getConfig: () => ipcRenderer.invoke(IPC.perfGetConfig),
    recordEvent: (event: { kind: string; ts?: number; [k: string]: unknown }) =>
      ipcRenderer.invoke(IPC.perfRecordEvent, event),
    scenarioComplete: (args: {
      scenario: string;
      ok: boolean;
      smokeFailures?: string[];
    }) => ipcRenderer.invoke(IPC.perfScenarioComplete, args),
    finalize: () => ipcRenderer.invoke(IPC.perfFinalize),
  },
} satisfies Window["ade"];

contextBridge.exposeInMainWorld("ade", adeBridge);
