import type { ChatLaunchService } from "../../../../desktop/src/main/services/chat/chatLaunchService";
import { registerBotRemoteCommands, type BotsSyncHost } from "./botRemoteCommands";
import { isLaneShareGuestCommand } from "./laneShareGuestPolicy";
import { chatRowsHiddenAfterFailedRead, fallbackUnprojectedChatSession, listSessionsWithChatProjection } from "../../../../desktop/src/main/services/sessions/chatSessionProjection";
import { cloudMacCliGuidance } from "../../../../desktop/src/main/services/adeCloud/cloudComputerRules";
import { awaitCliProviderLogin } from "../../../../desktop/src/main/services/providerLogins/providerLoginHooks";
import { readGithubContributionCalendar } from "../../../../desktop/src/main/services/usage/githubActivityStats";
import {
  isMachineStatsRemoteCommandAction,
  machineStatsRemoteCommandDescriptors,
  runMachineStatsRemoteCommand,
} from "./machineStatsRemoteCommands";
import { buildProviderLoginsDomainService } from "../../../../desktop/src/main/services/providerLogins/providerLoginActions";
import { PROVIDER_LOGIN_ACCOUNT_WRITES } from "../../../../desktop/src/shared/types/providerLogins";
import { parseGitHubIssueCreateInput, parseGitHubIssueUpdate } from "../../../../desktop/src/shared/laneGitHubIssue";
import { parseLaneLinearIssueValue } from "../../../../desktop/src/shared/laneLinearIssue";
import { COPILOT_AUTO_TIER_INPUT_VALUES, normalizeCopilotAutoTier } from "../../../../desktop/src/shared/copilotAutoTier";
import { pickKeptLaneRestoreArgs } from "../../../../desktop/src/shared/cloudKeptLaneRestore";
import { cloudDomainEnabled } from "../../../../desktop/src/shared/adeCloud";
import type { AgentChatSetFallbackChainArgs } from "../../../../desktop/src/shared/chatFallbackChain";
import { isCtoNotesFile } from "../../../../desktop/src/shared/types/cto";
import { parseGitHubIssueListState } from "../../../../desktop/src/shared/githubIssueList";
import { normalizeGitHubPrListFilters } from "../../../../desktop/src/shared/githubPrSearch";
import type { JiraIssueListState, LaneJiraIssue } from "../../../../desktop/src/shared/types/jira";
import type { ChatSetDeviceSourceArgs } from "../../../../desktop/src/shared/types/deviceSources";
import type {
  LaneLinearIssue,
  LinearIssueCreateInput,
  SessionAttentionSource,
  TerminalRuntimeState,
  TerminalSessionStatus,
  TerminalSessionSummary,
} from "../../../../desktop/src/shared/types";
import type { SessionToolUseRecord } from "../../../../desktop/src/main/services/sessions/sessionToolUseRecord";
import { parsePrWatchMode, type GetPrChatWatchArgs, type SetPrChatWatchArgs } from "../../../../desktop/src/shared/prWatch";
import { normalizeThreadCommentAnchor } from "../../../../desktop/src/shared/threadComments";
import {
  buildMcpAppContentSecurityPolicy,
  MCP_APP_LIMITS,
  MCP_APP_TOO_LARGE_FOR_REMOTE,
  type McpAppRemoteDocument,
} from "../../../../desktop/src/shared/mcpApp";
import fs from "node:fs";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import {
  AGENT_CHAT_DROID_PERMISSION_MODE_VALUES,
  AGENT_CHAT_MUSE_PERMISSION_MODE_VALUES,
  droidPermissionModeFromLegacyPermissionMode,
  isAgentChatDevinPermissionMode,
  isAgentChatDroidPermissionMode,
  isAgentChatTurnRecoveryAction,
  normalizeAgentChatSessionMetadataFields,
  normalizeChatReactionEmoji,
  normalizeChatReactionPart,
  type AdeMessageAuthor,
} from "../../../../desktop/src/shared/types/chat";
import {
  legacyPermissionModeFromMusePermissionMode,
  musePermissionModeFromLegacyPermissionMode,
} from "../../../../desktop/src/shared/modelPermissions";
import { EXTERNAL_SESSION_PROVIDERS as EXTERNAL_SESSION_PROVIDER_LIST } from "../../../../desktop/src/shared/types/externalSessions";
import { isAgentChatStopMode } from "../../../../desktop/src/shared/chatStopModes";
import { ACCOUNT_SCOPE_ALL, accountRepoScopeKey } from "../../../../desktop/src/shared/accountSettingsScope";
import { ctoHomeKeys, readCtoHomeAcross, settleCtoHome } from "../../../../desktop/src/main/services/cto/ctoHomeAcrossAddresses";
import { resolveMachineAdeLayout } from "../projects/machineLayout";
import { getSharedAccountAuthService } from "../account/sharedAccountAuthService";
import {
  ANNOUNCEMENTS_SEEN_SETTING_KEY,
  mergeSeenAnnouncements,
  normalizeSeenAnnouncements,
  seenAnnouncementsCover,
} from "../../../../desktop/src/shared/announcementsSeen";
import {
  FAST_MODE_SETTING_KEY,
  FAST_MODE_SETTING_SCOPE,
  isFastModeEnabledSetting,
} from "../../../../desktop/src/shared/fastModePolicy";
import { sessionStatusBucket } from "../../../../desktop/src/shared/sessionCanonicalState";
import {
  CTO_HOME_SETTING_KEY,
  isCtoHomeMachineRecord,
  type CtoHomeMachineRecord,
} from "../../../../desktop/src/shared/ctoHomeMachine";
import { runWithAbortSignal } from "./abortSignal";
import {
  readMachineConnectionRoutes,
  readRelayEnabledArg,
  setMachineRelayEnabled,
} from "./machineConnectionRoutes";
import {
  buildSyncResultTooLargeError,
  SYNC_REMOTE_COMMAND_RESULT_MAX_BYTES,
  SYNC_RESULT_TOO_LARGE_ERROR_CODE,
  type SyncResultTooLargeError,
} from "./syncProtocol";
import { projectAttachmentsDir } from "../../../../desktop/src/shared/chatAttachmentStagingFs";
import { assertCursorCloudRenameAllowed } from "../../../../desktop/src/shared/cursorCloudNaming";
import type { AttachmentUploadRegistry, AttachmentUploadTicket } from "./attachmentUploadService";
import type { SyncPairingRecord } from "./syncPairingStore";
import { codedError, encodeCodedErrorMessage, parseCodedErrorMessage } from "../../../../desktop/src/shared/codedError";
import { carryExpected } from "../../../../desktop/src/shared/expectedError";
import { LaneShareError } from "./laneShareError";
import type { LaneShareHostService } from "./laneShareHostService";
import { cloudMoveSendRefusal, isSyncMachineWork, isSyncTurnStart } from "../power/cloudMoveMark";
import { cloudFreezeRefusalError } from "../power/cloudDeleteFreeze";
import { resolveMachineAdeDir } from "../projects/machineLayout";
import {
  decodeCrossMachineDestinationPreflightArgs,
} from "../../../../desktop/src/shared/crossMachineHandoff";
import type {
  PrSnapshotHydration,
  PrSummary,
  AgentChatCreateArgs,
  AgentChatCreateScheduledWorkArgs,
  AgentChatAcceptCrossMachineHandoffArgs,
  AgentChatCrossMachineBatchMoveArgs,
  AgentChatGetCrossMachineBatchMoveArgs,
  AgentChatRetryCrossMachineBatchMoveArgs,
  AgentChatArchiveArgs,
  AgentChatTranscriptEntry,
  AgentChatEventHistorySnapshot,
  AgentChatApproveArgs,
  AgentChatCodexApprovalPolicy,
  AgentChatCodexConfigSource,
  AgentChatCodexSandbox,
  AgentChatCodexClearGoalArgs,
  AgentChatGoalArgs,
  AgentChatCodexGetGoalArgs,
  AgentChatCodexSetGoalArgs,
  AgentChatCodexSetGoalStatusArgs,
  AgentChatContextUsageArgs,
  AgentChatClaudeUsageArgs,
  AgentChatDroidPermissionMode,
  AgentChatGetSummaryArgs,
  AgentChatGetTurnFileDiffArgs,
  AgentChatHandoffArgs,
  AgentChatStartSideChatArgs,
  AgentChatEndSideChatArgs,
  AgentChatLaunchArgs,
  AgentChatListArgs,
  AgentChatMainTranscriptArgs,
  AgentChatModelCatalogArgs,
  AgentChatSuggestLaneNameArgs,
  NewLaneDefaultsPatch,
  SetComputerBranchNamesArgs,
  AgentChatModelCatalogMode,
  AgentChatModelCatalogRefreshProvider,
  AgentChatParallelLaunchState,
  AgentChatParallelLaunchStateArgs,
  AgentChatPrepareCrossMachineHandoffArgs,
  AgentChatStartCrossMachineHandoffArgs,
  AgentChatPreviewCrossMachineHandoffArgs,
  AgentChatMarkCrossMachineHandoffArgs,
  AgentChatProvider,
  AgentChatRewindFilesArgs,
  AgentChatRespondToInputArgs,
  AgentChatSetParallelLaunchStateArgs,
  AgentChatValidateCrossMachineSourceArgs,
  AgentChatSession,
  AgentChatSessionSummary,
  AgentChatSlashCommandsArgs,
  AgentChatSteerArgs,
  AgentChatSubagentListArgs,
  AgentChatSubagentTranscriptArgs,
  AgentChatCancelSteerArgs,
  AgentChatEditSteerArgs,
  AgentChatMoveSteerArgs,
  AgentChatDispatchSteerArgs,
  AgentChatCancelDispatchedSteerArgs,
  AgentChatInterruptArgs,
  AgentChatStopTaskArgs,
  AgentChatRestoreCancelledQueueArgs,
  AgentChatRecoverCodexTurnArgs,
  AgentChatRecoverTurnArgs,
  AgentChatResolveUnprocessedMessageArgs,
  AgentChatUpdateSessionArgs,
  AgentChatRegenerateSessionMetadataArgs,
  AgentChatSetSpawnKindArgs,
  AgentChatDismissSubagentTakeoverPromptArgs,
  AddGitHubPrStackPullRequestsArgs,
  AddPrCommentArgs,
  ApplyLaneTemplateArgs,
  ArchiveLaneArgs,
  ChatTerminalActiveForChatArgs,
  ChatTerminalListArgs,
  ClosePrArgs,
  CleanupPrBranchArgs,
  CtoIdentity,
  CreateLaneArgs,
  CreateLaneFromPrBranchArgs,
  CreatePrFromLaneArgs,
  CreateGitHubPrStackArgs,
  DeleteLaneArgs,
  DeletedLaneSnapshot,
  DeletePrArgs,
  GetDiffChangesArgs,
  GetFileDiffArgs,
  GitBatchFileActionArgs,
  GitCherryPickArgs,
  GitCommitArgs,
  GitCreateTagArgs,
  GitFileActionArgs,
  GitGetCommitMessageArgs,
  GitGetFileHistoryArgs,
  GitCheckoutBranchArgs,
  GitListBranchesArgs,
  GitListCommitFilesArgs,
  GitListRecentCommitsArgs,
  GitPullArgs,
  GitPullMode,
  GitPushArgs,
  GitResetCommitArgs,
  GitRevertArgs,
  GitGetUserIdentityArgs,
  GitHubRemoteStatus,
  GitHubRepoRef,
  GitHubRequestBudget,
  GitHubStatus,
  GitStashPushArgs,
  GitStashRefArgs,
  GitSyncArgs,
  ImportBranchLaneArgs,
  LandPrArgs,
  LaneGitHubIssue,
  LinearConnectionStatus,
  PersonalChatScopeContract,
  PublishProjectInput,
  PublishProjectResult,
  ProjectConfigCandidate,
  ProjectConfigFile,
  ProjectConfigSnapshot,
  LaneEnvInitConfig,
  LaneEnvInitProgress,
  LaneDetailPayload,
  LaneListSnapshot,
  LaneStateSnapshotSummary,
  ListLanesArgs,
  ListGitHubPrStacksArgs,
  ListOperationsArgs,
  ListSessionsArgs,
  LinkPrToLaneArgs,
  PostPrReviewCommentArgs,
  RebasePushArgs,
  RebaseStartArgs,
  RenameLaneArgs,
  ReopenPrArgs,
  SetPrAutoMergeArgs,
  SetPrDraftArgs,
  ReactToPrCommentArgs,
  ReplyToPrReviewThreadArgs,
  RequestPrReviewersArgs,
  RerunPrChecksArgs,
  SetPrLabelsArgs,
  SetPrReviewThreadResolvedArgs,
  SubmitPrReviewArgs,
  UnstackGitHubPrStackArgs,
  LinkPrChatSessionArgs,
  LinkPrChatStackArgs,
  UnlinkPrChatSessionArgs,
  ListPrChatSessionsArgs,
  ExternalSessionDetail,
  ExternalSessionDetailArgs,
  ExternalSessionImportArgs,
  ExternalSessionImportResult,
  ExternalSessionListArgs,
  ExternalSessionProvider,
  ExternalSessionSummary,
  SyncGetExternalSessionDetailArgs,
  SyncGetExternalSessionDetailResult,
  SyncImportExternalSessionArgs,
  SyncImportExternalSessionResult,
  SyncListExternalSessionsArgs,
  SyncListExternalSessionsResult,
  SyncCommandPayload,
  SyncCommandResultPayload,
  SyncRemoteCommandAction,
  SyncRemoteCommandDescriptor,
  SyncRemoteCommandPolicy,
  SyncPairingConnectInfo,
  SyncSendToSessionArgs,
  SyncSendToSessionResult,
  SyncStartCliSessionArgs,
  SyncStartCliSessionResult,
  SyncWebPairingInfo,
  SyncRunQuickCommandArgs,
  SyncRunShellBlockArgs,
  SyncMacDesktopStatus,
  SyncMacDesktopRecordingState,
  MacDesktopClickArgs,
  MacDesktopRecordingStatus,
  MacDesktopDragArgs,
  MacDesktopReleaseInputArgs,
  MacDesktopMoveArgs,
  MacDesktopPressArgs,
  MacDesktopScrollArgs,
  MacDesktopTypeArgs,
  LaneBranchDriftResolution,
  SessionSettleOverride,
  SessionWakeReason,
  UpdateSessionMetaArgs,
  AgentChatLaunchCliArgs,
  AiConfig,
  TerminalToolType,
  UpdateBranchArgs,
  UpdateLaneAppearanceArgs,
  UpdatePrBodyArgs,
  UpdatePrCommentArgs,
  UpdatePrTitleArgs,
  WriteTextAtomicArgs,
} from "../../../../desktop/src/shared/types";
import { isAdeUsageCostBreakdownBy, isAdeUsageRangePreset, isAdeUsageScope, normalizeCtoArchiveQuery, normalizeCtoRecallArgs, type AdeUsageCostBreakdownBy } from "../../../../desktop/src/shared/types";
import type { UsageResetCreditKind } from "../../../../desktop/src/shared/types";
import { SHELL_BLOCK_RUN_ENV } from "../../../../desktop/src/shared/types/sync";
import { requirePrGithubCoords } from "../../../../desktop/src/shared/types/prs";
import { isLinearIssueOrdering, isLinearIssueViewType } from "../../../../desktop/src/shared/types";
import {
  defaultLinearDisplayPreferences,
  emptyLinearRailData,
  linearDisplayFallbackUpdate,
  parseLinearDisplayPatch,
} from "../../../../desktop/src/shared/linearDisplayPreferences";
import { normalizePriceOverride } from "../../../../desktop/src/main/services/usage/usagePriceOverrides";
import {
  parseSessionSettleOverride,
  SESSION_WAKE_REASONS,
} from "../../../../desktop/src/shared/types";
import {
  PERSONAL_CHAT_ACTIONS,
  isPersonalChatActionQueueable,
  isPersonalChatActionViewerAllowed,
} from "../../../../desktop/src/shared/types/personalChats";
import {
  buildTrackedCliLaunchCommand,
  deriveTrackedCliInitialInputSessionMeta,
  isLaunchProfile,
  isLaunchProfilePlaceholderTitle,
  isMusePermissionMode,
  isTrackedCliPermissionMode,
  LAUNCH_PROFILE_TITLE,
  LAUNCH_PROFILE_TOOL_TYPE,
  resolveCleanShellLaunchFields,
  trackedCliNativeModes,
  clampLaunchProfilePermissionMode,
  validateLaunchProfilePermissionMode,
  type TrackedCliLaunchCommand,
} from "../../../../desktop/src/shared/cliLaunch";
import { parseDeeplink, type ParseError } from "../../../../desktop/src/shared/deeplinks";
import { buildPairingQrPayload } from "../../../../desktop/src/shared/pairingQr";
import { buildWebClientPairUrl } from "../../../../desktop/src/shared/webClientUrl";
import {
  PUSH_GET_STATUS_ACTION,
  PUSH_REGISTER_DEVICE_ACTION,
  PUSH_REPORT_LIVE_ACTIVITY_TOKEN_ACTION,
  PUSH_SET_PREFS_ACTION,
  PUSH_UNREGISTER_DEVICE_ACTION,
  type PushDeliveryStatus,
  type PushDeviceRegistration,
  type PushLiveActivityTokenReport,
  type PushNotificationPrefs,
  type PushQuietHours,
} from "../../../../desktop/src/shared/types/push";
import type { PushPublisherService } from "../push/pushPublisherService";
import type { WorkToolsStateService } from "../workTools/workToolsStateService";
import { openLaneDevServerInBrowser, type WorkToolsBrowserTabOpener } from "./workToolsOpenBrowserTab";
import type { ComputerUseArtifactBrokerService } from "../../../../desktop/src/main/services/computerUse/computerUseArtifactBrokerService";
import type { ComputerUseArtifactListArgs } from "../../../../desktop/src/shared/types";
import type { createMacDesktopService } from "../../../../desktop/src/main/services/macDesktop/macDesktopService";
import type { MacDesktopSyncStream, MacDesktopSyncStreamSink } from "../../../../desktop/src/main/services/macDesktop/macDesktopSyncStream";
import type { AppControlSyncStream, AppControlSyncStreamSink } from "./appControlSyncStream";
import {
  createAppleRemoteCommandHandlers,
  type AppleDeviceRemoteService,
  type AppleStreamTicketIssuer,
} from "./appleRemoteCommands";
import { createAndroidRemoteCommandHandlers, type AndroidDeviceRemoteService } from "./androidRemoteCommands";
import { createProviderAccountRemoteCommandHandlers } from "./providerAccountRemoteCommands";
import { deriveDeterministicLaneNameFromPrompt } from "../../../../desktop/src/shared/laneNameFallback";
import type { LaneSummary } from "../../../../desktop/src/shared/types";
import { normalizeLaneStart } from "../../../../desktop/src/shared/laneStart";
import { normalizeLaneBranchVarValues } from "../../../../desktop/src/shared/laneBranchName";
import { parseResolveLaneBranchVarsArgs } from "../../../../desktop/src/main/services/lanes/laneBranchVarResolver";
import { normalizePrCreationStrategy } from "../../../../desktop/src/shared/prStrategy";
import { readImageFileAsDataUrl, saveImageTempAttachment } from "../imageAttachment";
import {
  createChunkedAttachmentStagingRegistry,
  readAttachmentChunk,
} from "../fileAttachment";
import { buildAiSettingsStatus, getUnavailableAiStatus, isDatabaseClosedError } from "../../../../desktop/src/main/services/ai/aiSettingsStatus";
import type { createAiIntegrationService } from "../../../../desktop/src/main/services/ai/aiIntegrationService";
import type { createAgentChatService } from "../../../../desktop/src/main/services/chat/agentChatService";
import type { createCursorCloudFleetService } from "../../../../desktop/src/main/services/chat/cursorCloudFleetService";
import type { CloudAgentsService } from "../../../../desktop/src/main/services/chat/cloudAgentsService";
import { resolveSmartLinkImage, resolveSmartLinkPreview } from "../../../../desktop/src/main/services/chat/smartLinkPreviewService";
import { getSourceFaviconService } from "../../../../desktop/src/main/services/chat/sourceFaviconService";
import {
  claimDraft,
  createDraft,
  deleteDraft,
  listDrafts,
  updateDraft,
} from "../../../../desktop/src/main/services/chat/draftService";
import { launchAgentChatCli } from "../../../../desktop/src/main/services/chat/agentChatCliLaunch";
import { deleteApiKey } from "../../../../desktop/src/main/services/ai/apiKeyStore";
import type { AgentCliLoginStartArgs } from "../../../../desktop/src/shared/types/agentCliLogin";
import type { AntigravitySignInStartArgs } from "../../../../desktop/src/shared/types/config";
import { resolveCodexComputerUseMcpConfig } from "../../../../desktop/src/main/utils/codexComputerUse";
import { resolveTrackedCliUserMcp } from "../../../../desktop/src/main/services/mcp/trackedCliUserMcp";
import type { createCtoStateService } from "../../../../desktop/src/main/services/cto/ctoStateService";
import type { CtoMemoryService } from "../../../../desktop/src/main/services/cto/ctoMemoryService";
import type { CtoAccountCopyService } from "../../../../desktop/src/main/services/cto/ctoAccountCopyService";
import type { createLinearCredentialService } from "../../../../desktop/src/main/services/cto/linearCredentialService";
import {
  LINEAR_MOBILE_OAUTH_REDIRECT_URI,
  type createLinearOAuthService,
} from "../../../../desktop/src/main/services/cto/linearOAuthService";
import type { createLinearIssueTracker } from "../../../../desktop/src/main/services/cto/linearIssueTracker";
import type { createProjectConfigService } from "../../../../desktop/src/main/services/config/projectConfigService";
import type { createConflictService } from "../../../../desktop/src/main/services/conflicts/conflictService";
import type { createDiffService } from "../../../../desktop/src/main/services/diffs/diffService";
import { getTurnFileDiffFromGit } from "../../../../desktop/src/main/services/chat/turnFileDiff";
import type { createFileService } from "../../../../desktop/src/main/services/files/fileService";
import type { createGitOperationsService } from "../../../../desktop/src/main/services/git/gitOperationsService";
import type { createGithubService } from "../../../../desktop/src/main/services/github/githubService";
import type { createJiraService } from "../../../../desktop/src/main/services/jira/jiraService";
import type { createOperationService } from "../../../../desktop/src/main/services/history/operationService";
import type { createLaneEnvironmentService } from "../../../../desktop/src/main/services/lanes/laneEnvironmentService";
import {
  buildLaneEnvTeardown,
  restoreUnarchivedLaneRuntime,
} from "../../../../desktop/src/main/services/lanes/laneRuntimeLifecycle";
import { createArchiveService } from "../../../../desktop/src/main/services/archive/archiveService";
import { resolveChatCreateModel } from "../../../../desktop/src/main/services/chat/chatCreateModelResolution";
import {
  parseAgentChatCreateFields,
  parseAgentChatFileRefs,
  parseAgentChatSendArgs,
  excludedThreadCommentsField,
  guestCommentsField,
  parseChatLaunchArgs,
  parseChatLaunchCompleteClientArgs,
  parseChatLaunchIdArgs,
  parseChatLaunchQueueMessageArgs,
  parseCursorConfigValues,
} from "../../../../desktop/src/main/services/chat/chatLaunchArgs";
import {
  runDefaultLaneEnvironmentSetup,
  runLaneEnvironmentSetup,
  type LaneEnvironmentSetupDeps,
} from "../../../../desktop/src/main/services/lanes/laneEnvironmentSetup";
import type { createLaneService } from "../../../../desktop/src/main/services/lanes/laneService";
import type { createLaneTemplateService } from "../../../../desktop/src/main/services/lanes/laneTemplateService";
import type { createPortAllocationService } from "../../../../desktop/src/main/services/lanes/portAllocationService";
import { buildProviderInstancesDomainService, createSessionBoardMoveActions } from "../../../../desktop/src/main/services/adeActions/registry";
import type { Logger } from "../../../../desktop/src/main/services/logging/logger";
import type { createPrService } from "../../../../desktop/src/main/services/prs/prService";
import type { createPtyService } from "../../../../desktop/src/main/services/pty/ptyService";
import { resolveProviderInstanceForLaunch } from "../providerInstances/providerInstanceStore";
import { resolveTrackedCliPreset } from "../../../../desktop/src/main/services/chat/harnessPresetLaunch";
import { prepareHarnessLaunch } from "../../../../desktop/src/main/services/chat/harnessLaunchPrepare";
import { buildCliIdentityResumeMetadata } from "../../../../desktop/src/shared/cliLaunch";
import type { UsageTrackingHost } from "../../../../desktop/src/main/services/usage/usageTrackingService";
import type { JevService } from "../../../../desktop/src/main/services/jev/jevService";
import type { ProductAnalyticsService } from "../../../../desktop/src/main/services/analytics/productAnalyticsService";
import { parseProductAnalyticsCapture } from "../../../../desktop/src/shared/types/productAnalytics";
import { CURSOR_CLOUD_ARTIFACT_MAX_BYTES } from "../../../../desktop/src/shared/cursorCloudArtifactLimits";
import { deleteSessionRowWithRuntimeCleanup } from "../../../../desktop/src/main/services/sessions/deleteTerminalSession";
import { dismissPendingInputBeforeSettle, settleTerminalSession } from "../../../../desktop/src/main/services/sessions/settleTerminalSession";
import type { createSessionDeltaService } from "../../../../desktop/src/main/services/sessions/sessionDeltaService";
import type { createSessionService } from "../../../../desktop/src/main/services/sessions/sessionService";
import { readMachineInventoryDetail } from "../account/accountMachinePublisherService";
import type { AccountSettingsStore } from "../account/accountSettingsStore";
import { getMachineProviderInstanceStore } from "../providerInstances/providerInstanceStore";
import { setAccountProjectMainCheckout } from "../projects/accountProjectMain";
import { getSharedModelPickerStore, type ModelPickerStore } from "../modelPickerStore";
import type { AdeDb } from "../../../../desktop/src/main/services/state/kvDb";
import { getErrorMessage, resolvePathWithinRoot } from "../../../../desktop/src/main/services/shared/utils";
import { sanitizeResumeTargetId } from "../../../../desktop/src/main/utils/terminalSessionSignals";
import type { SyncPinStore } from "./syncPinStore";
import { compactChatEventForMobileWire } from "../../../../desktop/src/shared/chatMobileSlim";
import type { ProxyService } from "../proxy/proxyService";
import type { SearchService } from "../../../../desktop/src/main/services/search/searchService";
import type { SearchQueryArgs } from "../../../../desktop/src/shared/types/search";
import { noteSessionInputOrigin } from "../../../../desktop/src/main/services/chat/sessionInputOrigins";
import { createWebhookRemoteCommandHandlers, type WebhookRemoteSource } from "./webhookRemoteCommands";
import { createAutomationRuleRemoteCommandHandlers, type AutomationRuleRemoteSource } from "./automationRuleRemoteCommands";
import { readAgentSkill } from "../skills/agentSkillCatalogService";
import {
  isMachineUpdateRemoteCommandAction,
  machineUpdateRemoteCommandDescriptors,
  runMachineUpdateRemoteCommand,
  type MachineUpdatePairing,
} from "./machineUpdateRemoteCommands";
import { BRAND } from "../../../../desktop/src/shared/brand";

/** Loaded on use: an ask for one provider's models starts its missing agent (`askForModels`). */
const agentToolSignInFetch = () => import("../../../../desktop/src/main/services/tools/agentToolSignInFetch");

export type ExternalSessionsRemoteService = {
  list(args?: ExternalSessionListArgs): Promise<ExternalSessionSummary[]>;
  importExternalSession(args: ExternalSessionImportArgs): Promise<ExternalSessionImportResult>;
  getDetail(args: ExternalSessionDetailArgs, options?: { maxEvents?: number }): Promise<ExternalSessionDetail>;
};


const EXTERNAL_SESSION_PROVIDERS = new Set<ExternalSessionProvider>(EXTERNAL_SESSION_PROVIDER_LIST);

/** Thrown when a command's serialized result is over the sync reply limit. */
export class SyncRemoteCommandResultTooLargeError extends Error {
  readonly code = SYNC_RESULT_TOO_LARGE_ERROR_CODE;
  readonly details: SyncResultTooLargeError;

  constructor(details: SyncResultTooLargeError) {
    super(details.message);
    this.name = "SyncRemoteCommandResultTooLargeError";
    this.details = details;
  }
}

// --- Shared `command` policy (every sync ingress) ----------------------------
//
// The project sync host and the brain's projectless ingress run the same gate,
// the same args identity and the same error mapping for a `command` envelope,
// so a phone sees one contract whichever of them answers.

/**
 * Cursor Cloud lifecycle writes are available to the interactive mobile/web
 * clients, but not to another desktop or VPS peer acting as a read-only
 * viewer. Bootstrap metadata is caller-controlled, so only the server-recorded
 * pairing identity can grant this authority.
 */
export function isInteractiveControllerPeer(
  peer: { pairingRecord: SyncPairingRecord | null },
): boolean {
  return peer.pairingRecord?.peerPlatform === "iOS"
    || peer.pairingRecord?.peerDeviceType === "phone"
    || peer.pairingRecord?.peerDeviceType === "browser";
}

function stableJsonValue(value: unknown): unknown {
  if (value == null) return value;
  if (Array.isArray(value)) return value.map(stableJsonValue);
  if (typeof value !== "object") return value;
  const input = value as Record<string, unknown>;
  const output: Record<string, unknown> = {};
  for (const key of Object.keys(input).sort()) {
    output[key] = stableJsonValue(input[key]);
  }
  return output;
}

/** Key-order-independent JSON of a command's args. */
export function stableJsonKey(value: unknown): string {
  return JSON.stringify(stableJsonValue(value)) ?? "null";
}

/**
 * The identity of a command's args in an idempotency ledger: a retried command
 * id with a different fingerprint is a different command, not a replay.
 */
export function remoteCommandArgsFingerprint(args: unknown): string {
  return createHash("sha256").update(stableJsonKey(args)).digest("hex");
}

/** Why the policy gate refused a command: the ack message and the result error. */
export type RemoteCommandRejection = { code: string; message: string };

/**
 * The policy gate a `command` passes before it runs. `hostProjectId` is the
 * project this ingress resolved the command to (null when it has none);
 * `requestedProjectId` is the project the command named by id.
 */
export function evaluateRemoteCommandPolicy(args: {
  action: string;
  descriptor: Pick<SyncRemoteCommandDescriptor, "scope" | "policy"> | null | undefined;
  /**
   * `laneShareGuest`: the host set it after a guest hello (lane sharing). A
   * guest may run only the commands in `LANE_SHARE_GUEST_COMMANDS`; every
   * other command is refused here whatever its descriptor says. The rights,
   * lane and session checks need the host database and run in the sync host.
   */
  peer: { pairingRecord: SyncPairingRecord | null; laneShareGuest?: object | null };
  requestedProjectId: string | null;
  hostProjectId: string | null;
}): RemoteCommandRejection | null {
  const { action, descriptor } = args;
  const policy = descriptor?.policy ?? null;
  if (args.peer.laneShareGuest && !isLaneShareGuestCommand(action)) {
    return { code: "forbidden_command", message: "This is not available on a shared lane." };
  }
  if (!policy) {
    return { code: "unsupported_command", message: `Unsupported remote command: ${action}.` };
  }
  if (descriptor?.scope === "project") {
    if (args.hostProjectId && !args.requestedProjectId) {
      return {
        code: "missing_project",
        message: `Remote command ${action} requires projectId. Select the project again and retry.`,
      };
    }
    if (args.requestedProjectId && !args.hostProjectId) {
      return {
        code: "project_not_open",
        message: `Remote command ${action} requires an open project on this ${BRAND.NAME} machine.`,
      };
    }
  }
  // A guest's listed command that a paired controller may run (starting a CLI
  // session) passes here: the host's rights gate for the guest decides it.
  const controllerOk = isInteractiveControllerPeer(args.peer) || Boolean(args.peer.laneShareGuest);
  if (!policy.viewerAllowed && !(policy.controllerAllowed && controllerOk)) {
    return {
      code: "forbidden_command",
      message: `Remote command ${action} is not available to paired controller devices.`,
    };
  }
  if (policy.runtimeHostOnly && args.peer.pairingRecord?.runtimeHostGranted !== true) {
    return {
      code: "forbidden_command",
      message: `Remote command ${action} needs a computer connected through your ${BRAND.NAME} account. Reconnect it from Your computers, then try again.`,
    };
  }
  if (policy.localOnly || policy.requiresApproval) {
    return { code: "approval_required", message: `Remote command ${action} requires approval on this machine.` };
  }
  return null;
}

/**
 * The `command_result` for a command that threw. Coded errors (e.g. laneService
 * attach's lane_already_linked) embed the code in the message so it survives
 * IPC transports; the command runs in-process here, so the gate is the Error's
 * real `code` property — parsing the message alone would also mangle legit
 * prefixes like git's "fatal:".
 */
export function commandErrorResult(commandId: string, error: unknown): SyncCommandResultPayload {
  if (error instanceof SyncRemoteCommandResultTooLargeError) {
    return { commandId, ok: false, error: error.details };
  }
  const rawCode = error instanceof Error ? (error as { code?: unknown }).code : null;
  const directCode = typeof rawCode === "string" && rawCode.length > 0 ? rawCode : null;
  return {
    commandId,
    ok: false,
    error: directCode
      ? { code: directCode, message: parseCodedErrorMessage(error).message }
      : { code: "command_failed", message: error instanceof Error ? error.message : String(error) },
  };
}

/** UTF-8 size of the JSON a result serializes to; 0 when it cannot be measured. */
export function measureSyncRemoteCommandResultBytes(result: unknown): number {
  if (result === undefined || result === null) return 0;
  if (typeof result !== "object" && typeof result !== "string") return 0;
  try {
    const json = JSON.stringify(result);
    return typeof json === "string" ? Buffer.byteLength(json, "utf8") : 0;
  } catch {
    // Unserializable results fail later in the envelope encoder with their own
    // error; the size guard is not the place to report them.
    return 0;
  }
}

/**
 * The two browser calls the sync surface makes, both as the person would: close
 * a tab, and open one of the lane's dev servers in a background tab.
 */
export type SyncBrowserTabControl = WorkToolsBrowserTabOpener & {
  closeTab(input: { tabId: string }): Promise<unknown>;
};

type SyncRemoteCommandServiceArgs = {
  /** Webhook automations for phones and the web client (read-only); late-bound, null when absent. */
  getWebhookAutomations?: () => WebhookRemoteSource | null;
  /** Auto-handoff rules for the phone's session menu; late-bound, null when automations are off. */
  getAutomationRules?: () => AutomationRuleRemoteSource | null;
  /** Overrides the result size limit. Tests only. */
  remoteCommandResultMaxBytes?: number;
  /**
   * Per-project cr-sqlite DB. Source of truth for the model-picker store
   * (favorites + recents) when no explicit `getModelPickerStore` accessor is
   * wired, so the sync host never falls back to an empty store in production.
   * Optional only so unit tests that never touch `modelPicker.*` can omit it;
   * production callers (bootstrap, syncHostService) always pass it.
   */
  db?: AdeDb;
  usageTrackingService?: UsageTrackingHost | null;
  getProxyService?: () => Pick<ProxyService, "status"> | null;
  /** This project's search index; null until bootstrap has built it. */
  getSearchService?: () => Pick<SearchService, "query" | "indexStatus"> | null;
  accountSettingsStore?: AccountSettingsStore | null;
  productAnalyticsService?: ProductAnalyticsService | null;
  projectRoot?: string;
  laneService: ReturnType<typeof createLaneService>;
  prService: ReturnType<typeof createPrService>;
  ptyService: ReturnType<typeof createPtyService>;
  /** False when this runtime has no RPC endpoint that accepts activity reports. */
  sessionActivityReportingEnabled?: boolean;
  sessionService: ReturnType<typeof createSessionService>;
  sessionDeltaService?: ReturnType<typeof createSessionDeltaService> | null;
  fileService: ReturnType<typeof createFileService>;
  gitService?: ReturnType<typeof createGitOperationsService>;
  githubService?: ReturnType<typeof createGithubService> | null;
  getJiraService?: () => ReturnType<typeof createJiraService> | null;
  diffService?: ReturnType<typeof createDiffService>;
  conflictService?: ReturnType<typeof createConflictService>;
  operationService?: ReturnType<typeof createOperationService> | null;
  aiIntegrationService?: ReturnType<typeof createAiIntegrationService> | null;
  /** Jev decisions for the hosted web client; absent answers null, the caller's fallback. */
  jevService?: Pick<JevService, "decide" | "status"> | null;
  agentChatService?: ReturnType<typeof createAgentChatService>;
  /** The tools each session uses now: the rows' `toolUse` marks. */
  sessionToolUse?: Pick<SessionToolUseRecord, "withToolUse"> | null;
  chatLaunchService?: ChatLaunchService | null;
  cursorCloudFleetService?: ReturnType<typeof createCursorCloudFleetService> | null;
  /** The `cloud` action domain (the phone's ADE Cloud page); null with no project runtime yet. */
  cloudActions?: () => Record<string, unknown> | null;
  /**
   * The `cloud_phone` action domain (the account's ADE Cloud iPhone), read
   * when the phone's own pane or ADE Web asks. Resolved lazily from the
   * runtime's action registry, since the runtime is built a little later.
   */
  cloudPhoneActions?: () => Record<string, unknown> | null;
  /**
   * The owner's lane sharing for this project's lanes on this machine (the
   * `lane_share` service the desktop reaches through its runtime pin), for
   * the phone's share sheet and Settings › Sharing. Null: no sync service.
   */
  laneShareService?: LaneShareHostService | null;
  cloudAgentsService?: CloudAgentsService | null;
  personalChatScope?: Pick<PersonalChatScopeContract, "call" | "streamEvents">;
  ctoStateService?: ReturnType<typeof createCtoStateService> | null;
  ctoMemoryService?: CtoMemoryService | null;
  /** The CTO's account copy, read when a phone asks (the brain builds it after this service). */
  ctoAccountCopyService?: () => CtoAccountCopyService | null;
  /** DAEX Scouts: the brain's scouts host and registry (`botRemoteCommands.ts`), read at each call. */
  bots?: (() => BotsSyncHost | null) | null;
  linearCredentialService?: ReturnType<typeof createLinearCredentialService> | null;
  linearOAuthService?: ReturnType<typeof createLinearOAuthService> | null;
  /**
   * Resolvers for services created after createSyncService in main.ts.
   * Router handlers read them lazily so init order is not load-bearing.
   */
  getLinearIssueTracker?: () => ReturnType<typeof createLinearIssueTracker> | null;
  projectConfigService?: ReturnType<typeof createProjectConfigService>;
  portAllocationService?: ReturnType<typeof createPortAllocationService> | null;
  laneEnvironmentService?: ReturnType<typeof createLaneEnvironmentService> | null;
  laneTemplateService?: ReturnType<typeof createLaneTemplateService> | null;
  externalSessionsService?: ExternalSessionsRemoteService | null;
  getExternalSessionsService?: () => ExternalSessionsRemoteService | null;
  /**
   * Read-only Work tools-pane state. Absent on a runtime that never built one
   * (chat-only), in which case `workTools.*` is simply not registered and
   * controllers feature-detect its absence rather than seeing it fail.
   */
  workToolsStateService?: WorkToolsStateService | null;
  /**
   * The desktop browser over its bridge, for the browser actions a phone may
   * take: closing a tab (`workTools.closeBrowserTab`) and opening a lane's dev
   * server (`workTools.openBrowserTab`). Null on a runtime with no browser surface.
   */
  builtInBrowserService?: SyncBrowserTabControl | null;
  /**
   * The proof store the hosted web client's citations read. Absent on a runtime
   * that never built one, in which case `computerUse.*` is not registered and the
   * web client reports a cited proof as unreadable rather than missing.
   */
  computerUseArtifactBrokerService?: Pick<ComputerUseArtifactBrokerService, "listArtifacts"> | null;
  /**
   * The runtime's Mac Desktop service. Present on a host that can hold a
   * display (and answers `supported: false` off macOS, which is how a Windows
   * or Linux runtime hides the tool). Absent on a chat-only runtime, in which
   * case `macDesktop.*` is simply not registered.
   */
  macDesktopService?: ReturnType<typeof createMacDesktopService> | null;
  /**
   * Subscription fan-out for the live view. Hosts that never built one — or
   * that built no Mac Desktop service — register no stream methods.
   */
  macDesktopSyncStream?: MacDesktopSyncStream | null;
  /**
   * App Control live frames for remote viewers. Absent on a runtime without an
   * App Control service (chat-only), in which case `appControl.*` is not
   * registered.
   */
  appControlSyncStream?: AppControlSyncStream | null;
  /**
   * The Apple device environment. Absent on Windows/Linux and on a chat-only
   * runtime, in which case `apple.*` is simply not registered and the phone /
   * web client feature-detect its absence instead of seeing every call fail.
   */
  appleDeviceService?: AppleDeviceRemoteService | null;
  /** Brain-side video forwarder; mints the per-viewer stream tickets. */
  appleStreamRelay?: AppleStreamTicketIssuer | null;
  /** `apple.remoteBitrateKbpsCap` from account settings. */
  getAppleRemoteBitrateKbpsCap?: () => number | null;
  /**
   * The lane's Android emulator. Absent on a chat-only runtime, in which case
   * `android.*` is not registered and a remote client hides the Android tool.
   */
  androidDeviceService?: AndroidDeviceRemoteService | null;
  /** The brain's stream relay for Android; absent, a remote viewer gets screenshots only. */
  androidStreamRelay?: AppleStreamTicketIssuer | null;
  /**
   * Deterministic stamp of the sync host's in-memory lane presence
   * (`devicesOpen`). The host decorates lane list/detail payloads with
   * presence AFTER this service builds them, so the conditional-response
   * signatures fold the stamp in — otherwise a presence-only change (another
   * device opening a lane) would keep matching `ifNoneMatch` and the client
   * would hold a stale presence indicator until an unrelated lane change.
   */
  getLanePresenceStamp?: () => string;
  /**
   * Lazy accessor for the model picker store (favorites + recents, backed by
   * the per-project cr-sqlite DB). iOS hits these via the `modelPicker.*` sync
   * commands so favorites/recents stay in sync with desktop. Optional —
   * when unset, handlers fall back to the per-db shared store built from
   * `args.db`, so the sync host always reads/writes the real DB rather than an
   * empty stub.
   */
  getModelPickerStore?: () => ModelPickerStore | null;
  /**
   * Optional handler for the `deeplinks.open` sync command. iOS uses this to
   * bounce a cross-machine `ade://...` or `https://ade-app.dev/open?...` URL
   * to the paired desktop ("Send to your Mac"). Desktop main.ts wires this up
   * to parseDeeplink +
   * appNavigationService; in the ade-cli/runtime context (no desktop windows
   * present) the handler is intentionally unset and the command returns a
   * clear "not available" error.
   */
  dispatchDeeplinkUrl?: (url: string) => Promise<{ ok: boolean; message?: string }>;
  /**
   * Brain→push-relay publisher. When present, the `push.*` runtime commands
   * hand device registrations / prefs / Live Activity tokens to it; when absent
   * (e.g. sync host with push publishing off) the commands no-op with a clear
   * error so the phone can surface "push publishing is not running".
   */
  pushPublisherService?: PushPublisherService | null;
  /**
   * Machine-level pairing PIN store. Required by `sync.getWebPairingInfo`,
   * which only runs after the paired command channel is authenticated.
   */
  syncPinStore?: SyncPinStore | null;
  /**
   * Builds the same connect info advertised by sync status / pairing QR,
   * including direct address candidates and the optional relay candidate.
   */
  getPairingConnectInfo?: () => SyncPairingConnectInfo | null;
  /** Issues a short-lived one-time grant for the desktop runtime channels. */
  issueRuntimeHostPairingGrant?: () => string;
  /** Whether the account-gated machine relay is currently available. */
  isCloudRelayEnabled?: () => boolean;
  /**
   * Ticket registry for the streamed HTTP attachment-upload route on this
   * host's sync listener. Absent when the host fronts no http server, in which
   * case `chat.createAttachmentUpload` fails with a clear message and the
   * client falls back to base64 `chat.saveTempAttachment`.
   */
  attachmentUploads?: AttachmentUploadRegistry | null;
  logger: Logger;
};

export type SyncRemoteCommandExecutionContext = {
  signal?: AbortSignal;
  /**
   * The invoking peer's transport. Only the `macDesktop.stream*` methods read
   * it: a subscription outlives the command that created it, so the handler
   * registers the peer's sink with the stream fan-out rather than returning
   * the stream over the command reply.
   */
  macDesktopStream?: MacDesktopSyncStreamSink;
  /**
   * The invoking peer's transport for `appControl.streamSubscribe`, for the
   * same reason as `macDesktopStream`.
   */
  appControlStream?: AppControlSyncStreamSink;
  /**
   * The invoking socket's stable id. Every `macDesktop.*` command receives it
   * (the host sets it for that action prefix alone), because the takeover
   * commands derive the lease's controller id from the connection plus the
   * caller's per-tab token and never from the wire.
   */
  connectionId?: string;
  /**
   * Set by the host for a lane-sharing guest. A read must not write on its
   * behalf: `work.getSession` skips its resume-target hydration.
   */
  readOnly?: boolean;
  /**
   * Set only by the host, for a lane-sharing guest: the author it verified
   * (user id from the account directory, name from the directory). `chat.send`,
   * `chat.steer`, `chat.createDraft` and `chat.createThreadComment` stamp it;
   * an author in the args is always removed. Absent: the host's own user.
   */
  author?: AdeMessageAuthor;
  /**
   * Set only by the host with `author`: text added to what the agent reads of
   * a guest's `chat.send` or `chat.steer` (the commit trailer instruction).
   * The chat shows the guest's own text.
   */
  agentNote?: string | null;
  /**
   * Set only by the host, for a lane-sharing guest: the turn the guest's
   * `chat.send`, `chat.steer` or `chat.interrupt` may act on (a turn id), or
   * null for "no turn may be running". The chat service checks it right
   * before it acts (`expectedTurnId`). Absent: no check.
   */
  expectedTurnId?: string | null;
  /**
   * Set only by the host, for `machine.*` commands: the invoking peer's
   * pairing record, so "who asked for this update" names the paired device
   * rather than what the client says it is. Null: not a paired peer.
   */
  requester?: MachineUpdatePairing | null;
  /**
   * Set only by the host: the invoking peer may run controller commands (the
   * owner's phone or web client, `isInteractiveControllerPeer`). A read that a
   * viewer may also make leaves out what would change the desktop for anyone
   * else (`workTools.readBrowserTabFrame`'s `viewport`). Absent: a viewer.
   */
  controller?: boolean;
};

/** The turn a host-set `expectedTurnId` names, added to a guest's args. */
function withExpectedTurn<T extends object>(turnArgs: T, context: SyncRemoteCommandExecutionContext): T {
  return context.expectedTurnId === undefined ? turnArgs : { ...turnArgs, expectedTurnId: context.expectedTurnId };
}

/** The text a guest's turn gives the agent, and the text the chat shows. */
function withGuestAgentNote<T extends { text: string; displayText?: string }>(
  turnArgs: T,
  context: SyncRemoteCommandExecutionContext,
): T {
  if (!context.author || !context.agentNote || !turnArgs.text) return turnArgs;
  return { ...turnArgs, text: `${turnArgs.text}${context.agentNote}`, displayText: turnArgs.displayText ?? turnArgs.text };
}

type RegisteredRemoteCommand = {
  descriptor: SyncRemoteCommandDescriptor;
  observesAbort: boolean;
  budgetMs: number | null;
  handler: (
    args: Record<string, unknown>,
    context: SyncRemoteCommandExecutionContext,
  ) => Promise<unknown>;
};

export const AI_STATUS_REMOTE_COMMAND_TIMEOUT_MS = 30_000;

/** A PR read that fans out to GitHub: under the phone's 120 s wait for it, above the host's 60 s default. */
const PR_GITHUB_READ_COMMAND_BUDGET_MS = 110_000;

async function runAiStatusWithTimeout<T>(
  run: () => Promise<T>,
  parentSignal?: AbortSignal,
): Promise<T> {
  const controller = new AbortController();
  const onParentAbort = (): void => controller.abort(parentSignal?.reason);
  if (parentSignal?.aborted) onParentAbort();
  else parentSignal?.addEventListener("abort", onParentAbort, { once: true });
  const timer = setTimeout(() => {
    const error = new Error(
      `ai.getStatus timed out after ${AI_STATUS_REMOTE_COMMAND_TIMEOUT_MS}ms.`,
    );
    error.name = "TimeoutError";
    controller.abort(error);
  }, AI_STATUS_REMOTE_COMMAND_TIMEOUT_MS);
  timer.unref?.();
  try {
    return await runWithAbortSignal(
      run,
      controller.signal,
      "Remote command aborted.",
    );
  } finally {
    clearTimeout(timer);
    parentSignal?.removeEventListener("abort", onParentAbort);
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function asTrimmedString(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

function formatDeeplinkParseError(error: ParseError): string {
  switch (error.kind) {
    case "malformed":
      return error.reason;
    case "unsupported_scheme":
      return `unsupported scheme '${error.scheme}'`;
    case "unsupported_host":
      return `unsupported host '${error.host}'`;
    case "unknown_type":
      return `unknown type '${error.type}'`;
    case "empty":
      return error.kind;
  }
}

function asOptionalBoolean(value: unknown): boolean | undefined {
  return typeof value === "boolean" ? value : undefined;
}

function asOptionalCursorCloudServiceTier(value: unknown): "fast" | "standard" | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (value === "fast" || value === "standard") return value;
  throw new Error("Cursor Cloud serviceTier must be 'fast', 'standard', null, or omitted.");
}

function asOptionalNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function payloadSignature(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

/**
 * Conditional-response envelope shared by the lane list/detail commands: when
 * the caller's ifNoneMatch equals the current payload signature, return the
 * lightweight notModified shell instead of the full payload. The full payload
 * is still computed (the signature comes from it), so this saves transport and
 * client decode/DB work, not host compute.
 */
function respondWithSignature<T extends object, E extends object>(
  response: T,
  ifNoneMatch: string | null | undefined,
  emptyResponse: E,
  signatureSalt = "",
): (T | E) & { signature: string; notModified: boolean } {
  // The salt folds host-decorated state (lane presence) into the signature so
  // a presence-only change invalidates the client's cached copy even though
  // the undecorated payload is byte-identical.
  const signature = payloadSignature(signatureSalt ? { response, signatureSalt } : response);
  if (ifNoneMatch && ifNoneMatch === signature) {
    return { ...emptyResponse, signature, notModified: true };
  }
  return { ...response, signature, notModified: false };
}

/**
 * Recent `work.listSessions` answers, as row digests by signature, so a client
 * holding one of them can be sent a delta. Process-wide and small: 32 lists of
 * at most a few hundred short digests.
 */
const LIST_DELTA_CACHE_MAX = 32;
/** Lists this short always go in full: a delta saves nothing worth its checks. */
const LIST_DELTA_MIN_ROWS = 8;
const workSessionListCache = new Map<string, { ids: string[]; digests: Map<string, string> }>();

function workSessionRowId(row: unknown): string | null {
  const id = (row as { id?: unknown } | null)?.id;
  return typeof id === "string" && id ? id : null;
}

function rememberWorkSessionList(signature: string, sessions: readonly unknown[]): void {
  if (workSessionListCache.has(signature)) {
    const entry = workSessionListCache.get(signature)!;
    workSessionListCache.delete(signature);
    workSessionListCache.set(signature, entry);
    return;
  }
  const ids: string[] = [];
  const digests = new Map<string, string>();
  for (const row of sessions) {
    const id = workSessionRowId(row);
    if (!id) return; // a row without an id cannot be diffed; keep full replies
    ids.push(id);
    digests.set(id, payloadSignature(row));
  }
  workSessionListCache.set(signature, { ids, digests });
  while (workSessionListCache.size > LIST_DELTA_CACHE_MAX) {
    const oldest = workSessionListCache.keys().next().value;
    if (oldest === undefined) break;
    workSessionListCache.delete(oldest);
  }
}

/** A row without its null fields (`work.listSessions` with `omitNullFields`). */
function withoutNullFields<T extends object>(row: T): T {
  return Object.fromEntries(Object.entries(row).filter(([, value]) => value !== null)) as T;
}

/**
 * The rows that turn the list named `baseSignature` into `sessions`: changed
 * or new rows in full, removed ids, and the full id order when it moved. The
 * client rebuilds the whole list from its copy. Null when the base is unknown
 * or the delta would not be smaller than the list.
 */
function workSessionListDelta(
  baseSignature: string,
  sessions: readonly unknown[],
): { baseSignature: string; upserted: unknown[]; removedIds: string[]; order?: string[] } | null {
  const base = workSessionListCache.get(baseSignature);
  if (!base) return null;
  const upserted: unknown[] = [];
  const ids: string[] = [];
  for (const row of sessions) {
    const id = workSessionRowId(row);
    if (!id) return null;
    ids.push(id);
    if (base.digests.get(id) !== payloadSignature(row)) upserted.push(row);
  }
  if (upserted.length * 2 > sessions.length && sessions.length > LIST_DELTA_MIN_ROWS) return null;
  const present = new Set(ids);
  const removedIds = base.ids.filter((id) => !present.has(id));
  const orderMoved = ids.length !== base.ids.length || ids.some((id, index) => base.ids[index] !== id);
  return { baseSignature, upserted, removedIds, ...(orderMoved ? { order: ids } : {}) };
}

/** How old a lane's last computed git status may be in a phone's first answer. */
const LANE_CACHED_STATUS_MAX_AGE_MS = 300_000;

/**
 * Recent `lanes.refreshSnapshots` answers as per-lane digests by signature, so
 * a phone holding one gets only the lanes and snapshots that changed.
 */
const laneSnapshotListCache = new Map<string, {
  laneIds: string[];
  laneDigests: Map<string, string>;
  snapshotDigests: Map<string, string>;
}>();

function laneSnapshotId(snapshot: unknown): string | null {
  const id = (snapshot as { lane?: { id?: unknown } } | null)?.lane?.id;
  return typeof id === "string" && id ? id : null;
}

function rememberLaneSnapshotList(signature: string, lanes: readonly unknown[], snapshots: readonly unknown[] | null | undefined): void {
  if (laneSnapshotListCache.has(signature)) return;
  const laneIds: string[] = [];
  const laneDigests = new Map<string, string>();
  for (const lane of lanes) {
    const id = workSessionRowId(lane);
    if (!id) return;
    laneIds.push(id);
    laneDigests.set(id, payloadSignature(lane));
  }
  const snapshotDigests = new Map<string, string>();
  for (const snapshot of snapshots ?? []) {
    const id = laneSnapshotId(snapshot);
    if (!id) return;
    snapshotDigests.set(id, payloadSignature(snapshot));
  }
  laneSnapshotListCache.set(signature, { laneIds, laneDigests, snapshotDigests });
  while (laneSnapshotListCache.size > LIST_DELTA_CACHE_MAX) {
    const oldest = laneSnapshotListCache.keys().next().value;
    if (oldest === undefined) break;
    laneSnapshotListCache.delete(oldest);
  }
}

function laneSnapshotListDelta(
  baseSignature: string,
  lanes: readonly unknown[],
  snapshots: readonly unknown[] | null | undefined,
): { baseSignature: string; lanes: unknown[]; snapshots: unknown[]; removedLaneIds: string[]; order?: string[] } | null {
  const base = laneSnapshotListCache.get(baseSignature);
  if (!base) return null;
  const changedLanes: unknown[] = [];
  const ids: string[] = [];
  for (const lane of lanes) {
    const id = workSessionRowId(lane);
    if (!id) return null;
    ids.push(id);
    if (base.laneDigests.get(id) !== payloadSignature(lane)) changedLanes.push(lane);
  }
  const changedSnapshots: unknown[] = [];
  for (const snapshot of snapshots ?? []) {
    const id = laneSnapshotId(snapshot);
    if (!id) return null;
    if (base.snapshotDigests.get(id) !== payloadSignature(snapshot)) changedSnapshots.push(snapshot);
  }
  if ((changedLanes.length + changedSnapshots.length) > ids.length && ids.length > LIST_DELTA_MIN_ROWS) return null;
  const present = new Set(ids);
  const removedLaneIds = base.laneIds.filter((id) => !present.has(id));
  const orderMoved = ids.length !== base.laneIds.length || ids.some((id, index) => base.laneIds[index] !== id);
  return { baseSignature, lanes: changedLanes, snapshots: changedSnapshots, removedLaneIds, ...(orderMoved ? { order: ids } : {}) };
}

function asConfidenceThreshold(value: unknown): number | undefined {
  const numeric = asOptionalNumber(value);
  if (numeric == null) return undefined;
  if (numeric < 0 || numeric > 1) return undefined;
  return numeric;
}

function asNullableTrimmedString(value: unknown): string | null | undefined {
  if (value === null) return null;
  if (value === undefined) return undefined;
  return asTrimmedString(value) ?? undefined;
}

function asStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.map((entry) => asTrimmedString(entry)).filter((entry): entry is string => Boolean(entry));
}

function emptyLinearQuickView(connection: Record<string, unknown>) {
  return {
    connection,
    organization: null,
    viewer: null,
    projects: [],
    teams: [],
    assignedIssues: [],
    recentIssues: [],
    fetchedAt: new Date().toISOString(),
    sdk: { packageName: "@linear/sdk", surfaces: [] },
  };
}

async function getConnectedLinearIssueTracker(
  args: SyncRemoteCommandServiceArgs,
): Promise<ReturnType<typeof createLinearIssueTracker> | null> {
  const credentialStatus = args.linearCredentialService?.getStatus() ?? {
    tokenStored: false,
  };
  if (!credentialStatus.tokenStored) return null;
  const linearIssueTracker = args.getLinearIssueTracker?.() ?? null;
  if (!linearIssueTracker) return null;
  const status = await linearIssueTracker.getConnectionStatus().catch(() => null);
  return status?.connected ? linearIssueTracker : null;
}

function buildDisconnectedLinearConnectionStatus(
  args: SyncRemoteCommandServiceArgs,
  message: string,
): LinearConnectionStatus {
  const credentialStatus = args.linearCredentialService?.getStatus() ?? {
    tokenStored: false,
    authMode: null,
    tokenExpiresAt: null,
    oauthConfigured: false,
  };
  return {
    tokenStored: Boolean(credentialStatus.tokenStored),
    connected: false,
    viewerId: null,
    viewerName: null,
    organizationId: null,
    organizationName: null,
    organizationUrlKey: null,
    organizationLogoUrl: null,
    checkedAt: new Date().toISOString(),
    authMode: credentialStatus.authMode,
    oauthAvailable: credentialStatus.oauthConfigured,
    tokenExpiresAt: credentialStatus.tokenExpiresAt,
    message,
  };
}

async function buildLinearConnectionStatus(
  args: SyncRemoteCommandServiceArgs,
  messageOverride?: string,
): Promise<LinearConnectionStatus> {
  const credentialStatus = args.linearCredentialService?.getStatus() ?? {
    tokenStored: false,
    authMode: null,
    tokenExpiresAt: null,
    oauthConfigured: false,
  };
  const tokenStored = Boolean(credentialStatus.tokenStored);
  const checkedAt = new Date().toISOString();
  const linearIssueTracker = args.getLinearIssueTracker?.() ?? null;
  if (!linearIssueTracker || !tokenStored) {
    return {
      tokenStored,
      connected: false,
      viewerId: null,
      viewerName: null,
      checkedAt,
      authMode: credentialStatus.authMode,
      oauthAvailable: credentialStatus.oauthConfigured,
      tokenExpiresAt: credentialStatus.tokenExpiresAt,
      message: messageOverride ?? (tokenStored ? "Linear tracker service unavailable." : "Linear token not configured."),
    };
  }
  const status = await linearIssueTracker.getConnectionStatus();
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
    checkedAt,
    authMode: credentialStatus.authMode,
    oauthAvailable: credentialStatus.oauthConfigured,
    tokenExpiresAt: credentialStatus.tokenExpiresAt,
    message: messageOverride ?? status.message,
  };
}

function asStringRecord(value: unknown): Record<string, string> | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const entries = Object.entries(value)
    .map(([key, entry]) => [key.trim(), typeof entry === "string" ? entry.trim() : ""] as const)
    .filter(([key, entry]) => key.length > 0 && entry.length > 0);
  return entries.length ? Object.fromEntries(entries) : undefined;
}

function requireString(value: unknown, message: string): string {
  const parsed = asTrimmedString(value);
  if (!parsed) throw new Error(message);
  return parsed;
}

function requireStringArray(value: unknown, message: string): string[] {
  const parsed = asStringArray(value);
  if (parsed.length === 0) throw new Error(message);
  return parsed;
}

function requireService<T>(value: T | null | undefined, message: string): T {
  if (value == null) throw new Error(message);
  return value;
}

function parseGetWebPairingInfoArgs(_value: Record<string, unknown>): Record<string, never> {
  return {};
}

function parsePublishCurrentProjectArgs(value: Record<string, unknown>): PublishProjectInput {
  const owner = asTrimmedString(value.owner);
  const description = asTrimmedString(value.description);
  return {
    ...(owner ? { owner } : {}),
    name: requireString(value.name, "github.publishCurrentProject requires name."),
    ...(description ? { description } : {}),
    isPrivate: asOptionalBoolean(value.isPrivate) ?? true,
  };
}

function parseGitHubRepoIssueListArgs(value: Record<string, unknown>): {
  owner: string;
  name: string;
  state: "open" | "closed" | "all";
} {
  const state = value.state;
  return {
    owner: requireString(value.owner, "github.listRepoIssues requires owner."),
    name: requireString(value.name, "github.listRepoIssues requires name."),
    state: state === "open" || state === "closed" || state === "all" ? state : "open",
  };
}

function parseGitHubGetIssueArgs(value: Record<string, unknown>): {
  owner: string;
  name: string;
  number: number;
} {
  const number = typeof value.number === "number" ? value.number : Number(value.number);
  if (!Number.isInteger(number) || number <= 0) {
    throw new Error("github.getIssue requires a positive integer number.");
  }
  return {
    owner: requireString(value.owner, "github.getIssue requires owner."),
    name: requireString(value.name, "github.getIssue requires name."),
    number,
  };
}

function parseGitHubRepoArgs(value: Record<string, unknown>, command: string): { owner: string; name: string } {
  return {
    owner: requireString(value.owner, `${command} requires owner.`),
    name: requireString(value.name, `${command} requires name.`),
  };
}

function parseAttachGitHubIssueToSessionArgs(value: Record<string, unknown>): {
  chatSessionId: string;
  issues: LaneGitHubIssue[];
} {
  if (!Array.isArray(value.issues)) {
    throw new Error("lanes.attachGitHubIssueToSession requires an issues array.");
  }
  return {
    chatSessionId: requireString(
      value.chatSessionId,
      "lanes.attachGitHubIssueToSession requires chatSessionId.",
    ),
    issues: value.issues as LaneGitHubIssue[],
  };
}

function parseAttachLinearIssueToSessionArgs(value: Record<string, unknown>): {
  chatSessionId: string;
  issues: LaneLinearIssue[];
} {
  if (!Array.isArray(value.issues)) {
    throw new Error("lanes.attachLinearIssueToSession requires an issues array.");
  }
  return {
    chatSessionId: requireString(
      value.chatSessionId,
      "lanes.attachLinearIssueToSession requires chatSessionId.",
    ),
    issues: parseCliLinearIssues(value.issues),
  };
}

function parseDetachGitHubIssueFromSessionArgs(value: Record<string, unknown>): {
  chatSessionId: string;
  issueId?: string;
} {
  const issueId = asTrimmedString(value.issueId);
  return {
    chatSessionId: requireString(
      value.chatSessionId,
      "lanes.detachGitHubIssueFromSession requires chatSessionId.",
    ),
    ...(issueId ? { issueId } : {}),
  };
}

function parseAttachJiraIssueToSessionArgs(value: Record<string, unknown>): {
  chatSessionId: string;
  issues: LaneJiraIssue[];
} {
  if (!Array.isArray(value.issues)) {
    throw new Error("lanes.attachJiraIssueToSession requires an issues array.");
  }
  return {
    chatSessionId: requireString(
      value.chatSessionId,
      "lanes.attachJiraIssueToSession requires chatSessionId.",
    ),
    issues: value.issues as LaneJiraIssue[],
  };
}

function parseDetachJiraIssueFromSessionArgs(value: Record<string, unknown>): {
  chatSessionId: string;
  issueId?: string;
} {
  const issueId = asTrimmedString(value.issueId);
  return {
    chatSessionId: requireString(
      value.chatSessionId,
      "lanes.detachJiraIssueFromSession requires chatSessionId.",
    ),
    ...(issueId ? { issueId } : {}),
  };
}

function requireProjectRoot(args: SyncRemoteCommandServiceArgs, action: string): string {
  return requireString(args.projectRoot, `${action} requires a project root.`);
}

function parseSessionIdArgs(value: Record<string, unknown>, action: string): { sessionId: string } {
  return {
    sessionId: requireString(value.sessionId, `${action} requires sessionId.`),
  };
}

const REMOTE_WAKE_REASONS: readonly SessionWakeReason[] = SESSION_WAKE_REASONS;

function parseRemoteSessionIds(value: Record<string, unknown>, action: string): string[] {
  if (!Array.isArray(value.sessionIds)) throw new Error(`${action} requires a sessionIds array.`);
  const ids = value.sessionIds.filter(
    (id): id is string => typeof id === "string" && id.trim().length > 0,
  );
  if (!ids.length) throw new Error(`${action} requires at least one session id.`);
  return ids;
}

/**
 * Snooze deadlines arrive from clients that have no local clock authority, so
 * they must be a parseable ISO timestamp; `sessionService` would otherwise
 * silently return false and the client would show a no-op.
 *
 * A deadline at or before now is rejected for the same reason: snoozed-ness is
 * DERIVED (`snoozedUntilMs > Date.now()`), so writing a past deadline "succeeds"
 * and leaves the row exactly as visible as it was — a silent no-op the caller
 * would report as done. The CLI's `--until` and the desktop CTO tool reject
 * past deadlines identically; the sync path is the third door onto the same
 * write and must not be the lenient one.
 */
function parseRemoteSnoozeDeadline(
  value: Record<string, unknown>,
  action: string,
  nowMs: number = Date.now(),
): string {
  const raw = asTrimmedString(value.untilIso) ?? asTrimmedString(value.snoozedUntil);
  if (!raw) throw new Error(`${action} requires an ISO-8601 untilIso.`);
  const parsed = new Date(raw);
  if (Number.isNaN(parsed.getTime())) {
    throw new Error(`${action} requires an ISO-8601 untilIso; received '${raw}'.`);
  }
  if (parsed.getTime() <= nowMs) {
    throw new Error(`${action} requires untilIso to be in the future; received '${raw}'.`);
  }
  return parsed.toISOString();
}

function parseRemoteWakeReason(value: unknown, action: string): SessionWakeReason {
  if (value == null || value === "") return "manual";
  if (typeof value === "string" && (REMOTE_WAKE_REASONS as readonly string[]).includes(value)) {
    return value as SessionWakeReason;
  }
  throw new Error(`${action} reason must be one of: ${REMOTE_WAKE_REASONS.join(", ")}.`);
}

function parseRemoteSettleOverride(value: unknown, action: string): SessionSettleOverride | null {
  const parsed = parseSessionSettleOverride(value);
  if (parsed === undefined) {
    throw new Error(`${action} override must be 'settled', 'active', or null.`);
  }
  return parsed;
}

function parseRemoteBranchDriftResolution(
  value: unknown,
  action: string,
): LaneBranchDriftResolution {
  if (value === "switch-back" || value === "keep-head") return value;
  throw new Error(`${action} resolution must be 'switch-back' or 'keep-head'.`);
}

function parseAgentChatContextUsageArgs(value: Record<string, unknown>): AgentChatContextUsageArgs {
  return parseSessionIdArgs(value, "chat.getContextUsage");
}

function parseAgentChatClaudeUsageArgs(value: Record<string, unknown>): AgentChatClaudeUsageArgs {
  return {
    ...parseSessionIdArgs(value, "chat.getClaudeUsage"),
    ...(value.skipBehaviors === true ? { skipBehaviors: true } : {}),
  };
}

function parseAgentChatRewindFilesArgs(value: Record<string, unknown>): AgentChatRewindFilesArgs {
  return {
    sessionId: requireString(value.sessionId, "chat.rewindFiles requires sessionId."),
    userMessageId: requireString(value.userMessageId, "chat.rewindFiles requires userMessageId."),
    dryRun: asOptionalBoolean(value.dryRun),
  };
}

function parseAgentChatTurnFileDiffArgs(value: Record<string, unknown>): AgentChatGetTurnFileDiffArgs {
  return {
    sessionId: requireString(value.sessionId, "chat.getTurnFileDiff requires sessionId."),
    beforeSha: requireString(value.beforeSha, "chat.getTurnFileDiff requires beforeSha."),
    afterSha: requireString(value.afterSha, "chat.getTurnFileDiff requires afterSha."),
    filePath: requireString(value.filePath, "chat.getTurnFileDiff requires filePath."),
  };
}

function parseAgentChatSlashCommandsArgs(value: Record<string, unknown>): AgentChatSlashCommandsArgs {
  return {
    ...(asTrimmedString(value.sessionId) ? { sessionId: asTrimmedString(value.sessionId)! } : {}),
    ...("laneId" in value ? { laneId: value.laneId == null ? null : asTrimmedString(value.laneId) ?? null } : {}),
    ...("provider" in value ? { provider: value.provider == null ? null : asTrimmedString(value.provider) as AgentChatProvider | null } : {}),
    ...("projectRoot" in value ? { projectRoot: value.projectRoot == null ? null : asTrimmedString(value.projectRoot) ?? null } : {}),
  };
}

function parseAgentChatParallelLaunchStateArgs(value: Record<string, unknown>): AgentChatParallelLaunchStateArgs {
  return {
    projectRoot: requireString(value.projectRoot, "chat.getParallelLaunchState requires projectRoot."),
    parentLaneId: requireString(value.parentLaneId, "chat.getParallelLaunchState requires parentLaneId."),
  };
}

function sanitizeParallelLaunchLaneIds(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return Array.from(new Set(
    value
      .map((entry) => (typeof entry === "string" ? entry.trim() : ""))
      .filter(Boolean),
  ));
}

function normalizeAgentChatParallelLaunchState(
  value: unknown,
  parentLaneIdFallback: string,
): AgentChatParallelLaunchState | null {
  if (!isRecord(value)) return null;
  const parentLaneId = asTrimmedString(value.parentLaneId) ?? parentLaneIdFallback;
  const createdLaneIds = sanitizeParallelLaunchLaneIds(value.createdLaneIds);
  if (createdLaneIds.length === 0) return null;
  const sentLaneIds = sanitizeParallelLaunchLaneIds(value.sentLaneIds)
    .filter((laneId) => createdLaneIds.includes(laneId));
  const status = value.status === "creating_lanes"
    || value.status === "sending"
    || value.status === "completed"
    || value.status === "cleanup_pending"
    ? value.status
    : sentLaneIds.length >= createdLaneIds.length
      ? "completed"
      : "creating_lanes";
  return {
    parentLaneId,
    createdLaneIds,
    sentLaneIds,
    status,
    updatedAt: asTrimmedString(value.updatedAt) ?? new Date(0).toISOString(),
    lastError: asTrimmedString(value.lastError),
  };
}

function parseAgentChatSetParallelLaunchStateArgs(value: Record<string, unknown>): AgentChatSetParallelLaunchStateArgs {
  const parsed = parseAgentChatParallelLaunchStateArgs(value);
  return {
    ...parsed,
    state: normalizeAgentChatParallelLaunchState(value.state, parsed.parentLaneId),
  };
}

function agentChatParallelLaunchStateKey(projectRoot: string, parentLaneId: string): string {
  return `agent-chat-parallel-launch:${projectRoot}:${parentLaneId}`;
}

function parseHandoffMode(value: unknown, action: string): "brief" | "fork" | undefined {
  if (value == null) return undefined;
  const parsed = asTrimmedString(value);
  if (parsed !== "brief" && parsed !== "fork") {
    throw new Error(`${action} mode must be brief or fork.`);
  }
  return parsed;
}

function parseAgentChatHandoffArgs(value: Record<string, unknown>): AgentChatHandoffArgs {
  const handoffNote = asTrimmedString(value.handoffNote);
  return {
    ...(withoutClientRuntimeActor(value) as AgentChatHandoffArgs),
    sourceSessionId: requireString(value.sourceSessionId, "chat.handoff requires sourceSessionId."),
    // Empty only means something for a CLI session, which continues on its own
    // model; a chat without one is refused by the chat service.
    targetModelId: (typeof value.targetModelId === "string" ? value.targetModelId.trim() : "") as AgentChatHandoffArgs["targetModelId"],
    ...(handoffNote ? { handoffNote } : {}),
  };
}

function parseStartSideChatArgs(value: Record<string, unknown>): AgentChatStartSideChatArgs {
  return {
    sessionId: requireString(value.sessionId, "chat.startSideChat requires sessionId."),
    text: typeof value.text === "string" ? value.text : "",
  };
}

function parseEndSideChatArgs(value: Record<string, unknown>): AgentChatEndSideChatArgs {
  const expected = typeof value.expectedSideSessionId === "string" ? value.expectedSideSessionId.trim() : "";
  return {
    sessionId: requireString(value.sessionId, "chat.endSideChat requires sessionId."),
    ...(expected ? { expectedSideSessionId: expected } : {}),
  };
}

function parseFastForwardCrossMachineHandoffLaneArgs(
  value: Record<string, unknown>,
): { laneId: string; expectedHead: string } {
  return {
    laneId: requireString(
      value.laneId,
      "chat.fastForwardCrossMachineHandoffLane requires laneId.",
    ),
    expectedHead: requireString(
      value.expectedHead,
      "chat.fastForwardCrossMachineHandoffLane requires expectedHead.",
    ),
  };
}

/**
 * The fields a move and its prepare step share: the source chat, the target
 * model and its settings, the mode and whether changes travel. `action`
 * names the command in error messages.
 */
/** Copilot's round-3 chat fields, as the contract spells them. */
const COPILOT_PERMISSION_MODE_VALUES = ["plan", "ask", "assisted", "auto-edit", "full-auto"] as const;
const COPILOT_CONTEXT_TIER_VALUES = ["default", "long_context"] as const;
const COPILOT_AUTO_TIER_VALUES = COPILOT_AUTO_TIER_INPUT_VALUES;

function parseCrossMachineTargetArgs(
  value: Record<string, unknown>,
  action: string,
): Omit<AgentChatPrepareCrossMachineHandoffArgs, "handoffId"> {
  const parseNullableString = (key: string): string | null | undefined => {
    if (!(key in value)) return undefined;
    if (value[key] == null) return null;
    if (typeof value[key] !== "string") {
      throw new Error(`${action} ${key} must be a string or null.`);
    }
    return value[key].trim();
  };
  const parseBoolean = (key: string): boolean | undefined => {
    if (!(key in value)) return undefined;
    if (typeof value[key] !== "boolean") {
      throw new Error(`${action} ${key} must be a boolean.`);
    }
    return value[key];
  };
  const parseEnum = <T extends string>(key: string, allowed: readonly T[]): T | undefined => {
    if (!(key in value)) return undefined;
    const parsed = asTrimmedString(value[key]);
    if (!parsed || !allowed.includes(parsed as T)) {
      throw new Error(`${action} ${key} is invalid.`);
    }
    return parsed as T;
  };
  const parseConfigValues = (): AgentChatPrepareCrossMachineHandoffArgs["cursorConfigValues"] | undefined => {
    if (!("cursorConfigValues" in value)) return undefined;
    if (value.cursorConfigValues == null) return null;
    if (!isRecord(value.cursorConfigValues)) {
      throw new Error(`${action} cursorConfigValues must be an object or null.`);
    }
    const entries = Object.entries(value.cursorConfigValues).map(([rawKey, entryValue]) => {
      const key = rawKey.trim();
      if (
        !key
        || !(
          typeof entryValue === "string"
          || typeof entryValue === "boolean"
          || (typeof entryValue === "number" && Number.isFinite(entryValue))
        )
      ) {
        throw new Error(`${action} cursorConfigValues contains an invalid entry.`);
      }
      return [key, entryValue] as const;
    });
    return Object.fromEntries(entries);
  };

  const continuationPrompt = parseNullableString("continuationPrompt");
  const reasoningEffort = parseNullableString("reasoningEffort");
  const fastMode = parseBoolean("fastMode");
  const fastTier = value.fastTier === "ultrafast" ? "ultrafast" as const : value.fastTier === null ? null : undefined;
  const claudePermissionMode = parseEnum("claudePermissionMode", ["default", "auto", "plan", "acceptEdits", "bypassPermissions"] as const);
  const codexApprovalPolicy = parseEnum("codexApprovalPolicy", ["untrusted", "on-request", "on-failure", "auto-review", "never"] as const);
  const codexSandbox = parseEnum("codexSandbox", ["read-only", "workspace-write", "danger-full-access"] as const);
  const codexConfigSource = parseEnum("codexConfigSource", ["flags", "config-toml"] as const);
  const opencodePermissionMode = parseEnum("opencodePermissionMode", ["plan", "edit", "auto", "full-auto", "config-toml"] as const);
  const droidPermissionMode = parseEnum("droidPermissionMode", AGENT_CHAT_DROID_PERMISSION_MODE_VALUES);
  const musePermissionMode = parseEnum("musePermissionMode", AGENT_CHAT_MUSE_PERMISSION_MODE_VALUES);
  const copilotPermissionMode = parseEnum("copilotPermissionMode", COPILOT_PERMISSION_MODE_VALUES);
  const copilotContextTier = parseEnum("copilotContextTier", COPILOT_CONTEXT_TIER_VALUES);
  const copilotAutoTierInput = parseEnum("copilotAutoTier", COPILOT_AUTO_TIER_VALUES);
  // `balance` from an older phone is Fusion Standard.
  const copilotAutoTier = copilotAutoTierInput === undefined ? undefined : normalizeCopilotAutoTier(copilotAutoTierInput) ?? undefined;
  const permissionMode = parseEnum("permissionMode", ["default", "auto", "plan", "edit", "full-auto", "config-toml"] as const);
  const cursorModeId = parseNullableString("cursorModeId");
  const cursorConfigValues = parseConfigValues();
  const mode = parseHandoffMode(value.mode, action);
  const includeChanges = parseBoolean("includeChanges");
  return {
    sourceSessionId: requireString(
      value.sourceSessionId,
      `${action} requires sourceSessionId.`,
    ),
    ...(mode !== undefined ? { mode } : {}),
    targetModelId: requireString(
      value.targetModelId,
      `${action} requires targetModelId.`,
    ) as AgentChatPrepareCrossMachineHandoffArgs["targetModelId"],
    ...(continuationPrompt !== undefined ? { continuationPrompt } : {}),
    ...(reasoningEffort !== undefined ? { reasoningEffort } : {}),
    ...(fastMode !== undefined ? { fastMode } : {}),
    ...(fastTier !== undefined ? { fastTier } : {}),
    ...(claudePermissionMode !== undefined ? { claudePermissionMode } : {}),
    ...(codexApprovalPolicy !== undefined ? { codexApprovalPolicy } : {}),
    ...(codexSandbox !== undefined ? { codexSandbox } : {}),
    ...(codexConfigSource !== undefined ? { codexConfigSource } : {}),
    ...(opencodePermissionMode !== undefined ? { opencodePermissionMode } : {}),
    ...(droidPermissionMode !== undefined ? { droidPermissionMode } : {}),
    ...(musePermissionMode !== undefined ? { musePermissionMode } : {}),
    ...(copilotPermissionMode !== undefined ? { copilotPermissionMode } : {}),
    ...(copilotContextTier !== undefined ? { copilotContextTier } : {}),
    ...(copilotAutoTier !== undefined ? { copilotAutoTier } : {}),
    ...(permissionMode !== undefined ? { permissionMode } : {}),
    ...(cursorModeId !== undefined ? { cursorModeId } : {}),
    ...(cursorConfigValues !== undefined ? { cursorConfigValues } : {}),
    ...(includeChanges !== undefined ? { includeChanges } : {}),
  };
}

function parsePrepareCrossMachineHandoffArgs(
  value: Record<string, unknown>,
): AgentChatPrepareCrossMachineHandoffArgs {
  return {
    ...parseCrossMachineTargetArgs(value, "chat.prepareCrossMachineHandoff"),
    handoffId: requireString(value.handoffId, "chat.prepareCrossMachineHandoff requires handoffId."),
  };
}

/** The brain-owned move: the shared target fields plus where and when. */
function parseStartCrossMachineHandoffArgs(
  value: Record<string, unknown>,
): AgentChatStartCrossMachineHandoffArgs {
  const flag = (key: string): boolean | undefined => {
    if (!(key in value)) return undefined;
    if (typeof value[key] !== "boolean") throw new Error(`chat.startCrossMachineHandoff ${key} must be a boolean.`);
    return value[key] as boolean;
  };
  const clone = flag("clone");
  const whenTurnEnds = flag("whenTurnEnds");
  return {
    ...parseCrossMachineTargetArgs(value, "chat.startCrossMachineHandoff"),
    machine: requireString(value.machine, "chat.startCrossMachineHandoff requires machine."),
    ...(clone !== undefined ? { clone } : {}),
    ...(whenTurnEnds !== undefined ? { whenTurnEnds } : {}),
  };
}

function parsePreviewCrossMachineHandoffArgs(
  value: Record<string, unknown>,
): AgentChatPreviewCrossMachineHandoffArgs {
  if ("includeChanges" in value && typeof value.includeChanges !== "boolean") {
    throw new Error("chat.previewCrossMachineHandoff includeChanges must be a boolean.");
  }
  const mode = parseHandoffMode(value.mode, "chat.previewCrossMachineHandoff");
  return {
    sourceSessionId: requireString(value.sourceSessionId, "chat.previewCrossMachineHandoff requires sourceSessionId."),
    machine: requireString(value.machine, "chat.previewCrossMachineHandoff requires machine."),
    targetModelId: requireString(
      value.targetModelId,
      "chat.previewCrossMachineHandoff requires targetModelId.",
    ) as AgentChatPreviewCrossMachineHandoffArgs["targetModelId"],
    ...(mode !== undefined ? { mode } : {}),
    ...(value.includeChanges === true ? { includeChanges: true } : {}),
  };
}

function parseMarkCrossMachineHandoffArgs(
  value: Record<string, unknown>,
): AgentChatMarkCrossMachineHandoffArgs {
  return {
    sourceSessionId: requireString(
      value.sourceSessionId,
      "chat.markCrossMachineHandoff requires sourceSessionId.",
    ),
    handoffId: requireString(value.handoffId, "chat.markCrossMachineHandoff requires handoffId."),
    targetMachineName: requireString(
      value.targetMachineName,
      "chat.markCrossMachineHandoff requires targetMachineName.",
    ),
    targetLaneId: requireString(
      value.targetLaneId,
      "chat.markCrossMachineHandoff requires targetLaneId.",
    ),
    targetSessionId: requireString(
      value.targetSessionId,
      "chat.markCrossMachineHandoff requires targetSessionId.",
    ),
  };
}

function parseValidateCrossMachineSourceArgs(
  value: Record<string, unknown>,
): AgentChatValidateCrossMachineSourceArgs {
  if (!isRecord(value.capsule)) {
    throw new Error("chat.validateCrossMachineSource requires a capsule.");
  }
  return {
    sourceSessionId: requireString(
      value.sourceSessionId,
      "chat.validateCrossMachineSource requires sourceSessionId.",
    ),
    capsule: value.capsule as AgentChatValidateCrossMachineSourceArgs["capsule"],
    capsuleFingerprint: requireString(
      value.capsuleFingerprint,
      "chat.validateCrossMachineSource requires capsuleFingerprint.",
    ),
    ...(typeof value.includeChanges === "boolean" ? { includeChanges: value.includeChanges } : {}),
  };
}

function parseAcceptCrossMachineHandoffArgs(
  value: Record<string, unknown>,
): AgentChatAcceptCrossMachineHandoffArgs {
  if (!isRecord(value.capsule)) {
    throw new Error("chat.acceptCrossMachineHandoff requires a capsule.");
  }
  return {
    capsule: value.capsule as AgentChatAcceptCrossMachineHandoffArgs["capsule"],
    capsuleFingerprint: requireString(
      value.capsuleFingerprint,
      "chat.acceptCrossMachineHandoff requires capsuleFingerprint.",
    ),
  };
}

function parseStartCrossMachineBatchMoveArgs(value: Record<string, unknown>): AgentChatCrossMachineBatchMoveArgs {
  const sessionIds = value.sessionIds;
  if (sessionIds !== undefined && (!Array.isArray(sessionIds) || sessionIds.some((id) => typeof id !== "string"))) {
    throw new Error("chat.startCrossMachineBatchMove requires string session ids.");
  }
  if (value.mode !== undefined && value.mode !== "fork" && value.mode !== "brief") {
    throw new Error("chat.startCrossMachineBatchMove mode must be fork or brief.");
  }
  if (value.whenBusy !== undefined && value.whenBusy !== "wait" && value.whenBusy !== "interrupt") {
    throw new Error("chat.startCrossMachineBatchMove whenBusy must be wait or interrupt.");
  }
  if (value.note !== undefined && (typeof value.note !== "string" || value.note.length > 4_000)) {
    throw new Error("chat.startCrossMachineBatchMove note must be at most 4,000 characters.");
  }
  return {
    machine: requireString(value.machine, "chat.startCrossMachineBatchMove requires machine."),
    ...(Array.isArray(sessionIds) ? { sessionIds: sessionIds as string[] } : {}),
    ...(typeof value.includeDescendants === "boolean" ? { includeDescendants: value.includeDescendants } : {}),
    ...(typeof value.allWorkOnThisMachine === "boolean" ? { allWorkOnThisMachine: value.allWorkOnThisMachine } : {}),
    ...(value.mode === "fork" || value.mode === "brief" ? { mode: value.mode } : {}),
    ...(typeof value.includeChanges === "boolean" ? { includeChanges: value.includeChanges } : {}),
    ...(value.whenBusy === "wait" || value.whenBusy === "interrupt" ? { whenBusy: value.whenBusy } : {}),
    ...(typeof value.note === "string" ? { note: value.note } : {}),
    ...(value.clone === true ? { clone: true } : {}),
  };
}

function parseAgentChatLaunchArgs(value: Record<string, unknown>): AgentChatLaunchArgs {
  return {
    ...parseAgentChatCreateArgs(value),
    kickoffText: requireString(value.kickoffText, "chat.launch requires kickoffText."),
    ...(asTrimmedString(value.kickoffDisplayText) ? { kickoffDisplayText: asTrimmedString(value.kickoffDisplayText)! } : {}),
    ...(Array.isArray(value.contextAttachments) ? { contextAttachments: value.contextAttachments as AgentChatLaunchArgs["contextAttachments"] } : {}),
  };
}

function parseWarmupModelArgs(value: Record<string, unknown>): { sessionId: string; modelId: string; sdkOnly?: true } {
  return {
    sessionId: requireString(value.sessionId, "chat.warmupModel requires sessionId."),
    modelId: requireString(value.modelId, "chat.warmupModel requires modelId."),
    ...(value.sdkOnly === true ? { sdkOnly: true as const } : {}),
  };
}

function parseTerminalRecord(value: Record<string, unknown>): Record<string, unknown> {
  return isRecord(value) ? value : {};
}

function optionalTerminalString(
  record: Record<string, unknown>,
  field: string,
  maxLength = 4096,
  trim = true,
): string | null | undefined {
  const value = record[field];
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (typeof value !== "string") throw new Error(`Invalid terminal payload: ${field} must be a string`);
  const text = trim ? value.trim() : value;
  if (text.includes("\0")) throw new Error(`Invalid terminal payload: ${field} cannot contain null bytes`);
  if (text.length > maxLength) throw new Error(`Invalid terminal payload: ${field} is too long`);
  return text;
}

function optionalTerminalNumber(
  record: Record<string, unknown>,
  field: string,
  min: number,
  max: number,
): number | null | undefined {
  const value = record[field];
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new Error(`Invalid terminal payload: ${field} must be a finite number`);
  }
  const next = Math.floor(value);
  if (next < min || next > max) throw new Error(`Invalid terminal payload: ${field} is out of range`);
  return next;
}

function parseTerminalListArgs(value: Record<string, unknown>): ChatTerminalListArgs {
  const record = parseTerminalRecord(value);
  return {
    chatSessionId: optionalTerminalString(record, "chatSessionId", 128),
    laneId: optionalTerminalString(record, "laneId", 512),
    limit: optionalTerminalNumber(record, "limit", 1, 500),
    ...(record.includeArchived === true ? { includeArchived: true } : {}),
  };
}

function parseTerminalActiveForChatArgs(value: Record<string, unknown>): ChatTerminalActiveForChatArgs {
  const record = parseTerminalRecord(value);
  const chatSessionId = optionalTerminalString(record, "chatSessionId", 128);
  if (!chatSessionId) throw new Error("Invalid terminal payload: chatSessionId is required");
  return { chatSessionId };
}

function parseGitUserIdentityArgs(value: Record<string, unknown>): GitGetUserIdentityArgs {
  return {
    laneId: requireString(value.laneId, "git.getUserIdentity requires laneId."),
  };
}

function parseListOperationsArgs(value: Record<string, unknown>): ListOperationsArgs {
  const status = asTrimmedString(value.status);
  return {
    ...(asTrimmedString(value.laneId) ? { laneId: asTrimmedString(value.laneId)! } : {}),
    ...(asTrimmedString(value.kind) ? { kind: asTrimmedString(value.kind)! } : {}),
    ...(status === "running" || status === "succeeded" || status === "failed" || status === "canceled" ? { status } : {}),
    ...(asOptionalNumber(value.limit) != null ? { limit: asOptionalNumber(value.limit)! } : {}),
  };
}

function parseDeletePrArgs(value: Record<string, unknown>): DeletePrArgs {
  return {
    prId: requirePrId(value, "prs.delete"),
    closeOnGitHub: asOptionalBoolean(value.closeOnGitHub),
    archiveLane: asOptionalBoolean(value.archiveLane),
  };
}

function parseCleanupPrBranchArgs(value: Record<string, unknown>): CleanupPrBranchArgs {
  return {
    prId: requirePrId(value, "prs.cleanupBranch"),
    deleteLocalBranch: asOptionalBoolean(value.deleteLocalBranch),
    deleteRemoteBranch: asOptionalBoolean(value.deleteRemoteBranch),
    ...(asTrimmedString(value.remoteName) ? { remoteName: asTrimmedString(value.remoteName)! } : {}),
  };
}

function parsePostPrReviewCommentArgs(value: Record<string, unknown>): PostPrReviewCommentArgs {
  return {
    prId: requirePrId(value, "prs.postReviewComment"),
    threadId: requireString(value.threadId, "prs.postReviewComment requires threadId."),
    body: requireString(value.body, "prs.postReviewComment requires body."),
  };
}

function parseProjectConfigSaveArgs(value: Record<string, unknown>): { candidate: ProjectConfigCandidate } {
  if (!isRecord(value.candidate)) throw new Error("projectConfig.save requires candidate.");
  return { candidate: value.candidate as ProjectConfigCandidate };
}

// `ai.apiKeys` holds live provider API keys (spent by aiIntegrationService and
// the OpenCode server config, `buildOpenCodeConfig`), and the top-level `providers` bag is an unvalidated
// passthrough that historically carried the same. Neither is reachable from a
// paired peer: reads drop them, and writes keep whatever is already on disk.
// The write side matters as much as the read side — every Settings section
// saves a get→edit→save round trip of the whole file, so a redacted read fed
// back verbatim would otherwise erase the host's keys.
function stripProjectConfigCredentials<T extends { ai?: unknown; providers?: unknown }>(file: T): T {
  const { providers: _providers, ...rest } = file;
  if (!isRecord(rest.ai) || !("apiKeys" in rest.ai)) return rest as T;
  const { apiKeys: _apiKeys, ...ai } = rest.ai;
  return { ...rest, ai } as T;
}

function redactProjectConfigSnapshotForRemote(snapshot: ProjectConfigSnapshot): ProjectConfigSnapshot {
  return {
    ...snapshot,
    shared: stripProjectConfigCredentials(snapshot.shared),
    local: stripProjectConfigCredentials(snapshot.local),
    effective: stripProjectConfigCredentials(snapshot.effective),
  };
}

function restoreProjectConfigCredentials(candidate: ProjectConfigFile, onDisk: ProjectConfigFile): ProjectConfigFile {
  const stripped = stripProjectConfigCredentials(candidate);
  const apiKeys = isRecord(onDisk.ai) && isRecord(onDisk.ai.apiKeys) ? onDisk.ai.apiKeys : null;
  return {
    ...stripped,
    ...(apiKeys ? { ai: { ...(stripped.ai ?? {}), apiKeys } } : {}),
    ...(onDisk.providers ? { providers: onDisk.providers } : {}),
  };
}

function mergeProjectConfigCandidateForRemote(
  candidate: ProjectConfigCandidate,
  onDisk: ProjectConfigSnapshot,
): ProjectConfigCandidate {
  return {
    shared: restoreProjectConfigCredentials(candidate.shared, onDisk.shared),
    local: restoreProjectConfigCredentials(candidate.local, onDisk.local),
    // The disk check runs against the real file, so it holds for a redacted read.
    ...(typeof candidate.baseLocalHash === "string" ? { baseLocalHash: candidate.baseLocalHash } : {}),
  };
}

async function summarizeChatSessionForRemote(
  agentChatService: ReturnType<typeof createAgentChatService>,
  session: AgentChatSession,
): Promise<AgentChatSessionSummary> {
  const summary = await agentChatService.getSessionSummary(session.id);
  if (summary) return summary;

  return {
    sessionId: session.id,
    laneId: session.laneId,
    provider: session.provider,
    model: session.model,
    ...(session.modelId ? { modelId: session.modelId } : {}),
    ...(session.sessionProfile ? { sessionProfile: session.sessionProfile } : {}),
    reasoningEffort: session.reasoningEffort ?? null,
    fastMode: session.fastMode === true,
    executionMode: session.executionMode ?? null,
	    ...(session.permissionMode ? { permissionMode: session.permissionMode } : {}),
	    ...(session.interactionMode !== undefined ? { interactionMode: session.interactionMode } : {}),
	    ...(session.claudePermissionMode ? { claudePermissionMode: session.claudePermissionMode } : {}),
	    ...(session.claudeOutputStyle ? { claudeOutputStyle: session.claudeOutputStyle } : {}),
	    ...(session.codexApprovalPolicy ? { codexApprovalPolicy: session.codexApprovalPolicy } : {}),
    ...(session.codexSandbox ? { codexSandbox: session.codexSandbox } : {}),
    ...(session.codexConfigSource ? { codexConfigSource: session.codexConfigSource } : {}),
    ...(session.opencodePermissionMode ? { opencodePermissionMode: session.opencodePermissionMode } : {}),
    ...(session.piProfileId ? { piProfileId: session.piProfileId } : {}),
    ...(session.piProviderId ? { piProviderId: session.piProviderId } : {}),
    ...(session.piModelId ? { piModelId: session.piModelId } : {}),
    ...(session.piSessionId ? { piSessionId: session.piSessionId } : {}),
    ...(session.piSessionFile ? { piSessionFile: session.piSessionFile } : {}),
    ...(session.droidPermissionMode ? { droidPermissionMode: session.droidPermissionMode } : {}),
    ...(session.musePermissionMode ? { musePermissionMode: session.musePermissionMode } : {}),
    ...(session.copilotPermissionMode ? { copilotPermissionMode: session.copilotPermissionMode } : {}),
    ...(session.copilotContextTier ? { copilotContextTier: session.copilotContextTier } : {}),
    ...(session.copilotAutoTier ? { copilotAutoTier: session.copilotAutoTier } : {}),
    ...(session.cursorModeSnapshot ? { cursorModeSnapshot: session.cursorModeSnapshot } : {}),
    ...(session.cursorModeId !== undefined ? { cursorModeId: session.cursorModeId } : {}),
    ...(session.cursorConfigValues ? { cursorConfigValues: session.cursorConfigValues } : {}),
    ...(session.identityKey ? { identityKey: session.identityKey } : {}),
    ...(session.surface ? { surface: session.surface } : {}),
    automationId: session.automationId ?? null,
    automationRunId: session.automationRunId ?? null,
    ...(session.capabilityMode ? { capabilityMode: session.capabilityMode } : {}),
    completion: session.completion ?? null,
    status: session.status,
    currentTurnStartedAt: session.currentTurnStartedAt ?? null,
    idleSinceAt: session.idleSinceAt ?? null,
    ...(session.promptCache ? { promptCache: session.promptCache } : {}),
    startedAt: session.createdAt,
    endedAt: null,
    lastActivityAt: session.lastActivityAt,
    lastOutputPreview: null,
    summary: null,
    nextWakeAt: null,
    ...(session.threadId ? { threadId: session.threadId } : {}),
    ...(session.requestedCwd !== undefined ? { requestedCwd: session.requestedCwd } : {}),
  };
}

function parsePushQuietHours(value: unknown): PushQuietHours | null {
  if (!isRecord(value)) return null;
  const start = asTrimmedString(value.start);
  const end = asTrimmedString(value.end);
  const timezone = asTrimmedString(value.timezone);
  if (!start || !end || !timezone) return null;
  return { start, end, timezone };
}

function parsePushPrefs(value: unknown): PushNotificationPrefs {
  if (!isRecord(value)) {
    return { enabled: true, liveActivitiesEnabled: true, mutedSessionIds: [], quietHours: null };
  }
  return {
    enabled: value.enabled !== false,
    liveActivitiesEnabled: value.liveActivitiesEnabled !== false,
    mutedSessionIds: asStringArray(value.mutedSessionIds),
    quietHours: parsePushQuietHours(value.quietHours),
  };
}

function parsePushRegisterDeviceArgs(value: Record<string, unknown>): PushDeviceRegistration {
  const apsEnvironmentRaw = asTrimmedString(value.apsEnvironment);
  if (apsEnvironmentRaw !== "sandbox" && apsEnvironmentRaw !== "production") {
    throw new Error("push.registerDevice requires apsEnvironment (sandbox|production).");
  }
  const pushToStartToken = asTrimmedString(value.pushToStartToken);
  const clearPushToStartToken = value.clearPushToStartToken === true;
  if (pushToStartToken && clearPushToStartToken) {
    throw new Error(
      "push.registerDevice cannot set and clear pushToStartToken together.",
    );
  }
  return {
    deviceId: requireString(value.deviceId, "push.registerDevice requires deviceId."),
    bundleId: requireString(value.bundleId, "push.registerDevice requires bundleId."),
    apsEnvironment: apsEnvironmentRaw,
    apnsToken: asTrimmedString(value.apnsToken),
    pushToStartToken,
    clearPushToStartToken,
    platform: asTrimmedString(value.platform),
    deviceName: asTrimmedString(value.deviceName),
    prefs: isRecord(value.prefs) ? parsePushPrefs(value.prefs) : null,
  };
}

function parsePushLiveActivityTokenArgs(value: Record<string, unknown>): PushLiveActivityTokenReport {
  return {
    deviceId: requireString(value.deviceId, "push.reportLiveActivityToken requires deviceId."),
    activityId: requireString(value.activityId, "push.reportLiveActivityToken requires activityId."),
    token: asTrimmedString(value.token),
  };
}

function parseListLanesArgs(value: Record<string, unknown>): ListLanesArgs {
  return {
    includeArchived: asOptionalBoolean(value.includeArchived),
    includeStatus: asOptionalBoolean(value.includeStatus),
    includeConflictStatus: asOptionalBoolean(value.includeConflictStatus),
  };
}

/** 10 MB of bytes as base64 (4 characters per 3 bytes). */
const LINEAR_REMOTE_UPLOAD_MAX_BASE64 = Math.ceil((10 * 1024 * 1024) / 3) * 4;

/** The string entries of a record (branch variable values); anything else is dropped. */
/** `start` omitted: the lane service applies the project's new-lane defaults. A malformed one is refused. */
function parseCreateLaneArgs(value: Record<string, unknown>): CreateLaneArgs {
  const start = value.start == null ? null : normalizeLaneStart(value.start);
  if (value.start != null && !start) throw new Error("Invalid lane start.");
  const branchVars = normalizeLaneBranchVarValues(value.branchVars);
  return {
    name: requireString(value.name, "lanes.create requires name."),
    ...(asTrimmedString(value.operationId) ? { operationId: asTrimmedString(value.operationId)! } : {}),
    ...(asTrimmedString(value.description) ? { description: asTrimmedString(value.description)! } : {}),
    ...(start ? { start } : {}),
    ...(asTrimmedString(value.branchName) ? { branchName: asTrimmedString(value.branchName)! } : {}),
    ...(value.autoNamedBranch === true ? { autoNamedBranch: true } : {}),
    ...(branchVars ? { branchVars } : {}),
    ...(asTrimmedString(value.startPoint) ? { startPoint: asTrimmedString(value.startPoint)! } : {}),
    ...(isRecord(value.linearIssue) ? { linearIssue: value.linearIssue as CreateLaneArgs["linearIssue"] } : {}),
    ...(isRecord(value.githubIssue) ? { githubIssue: value.githubIssue as CreateLaneArgs["githubIssue"] } : {}),
    ...(isRecord(value.jiraIssue) ? { jiraIssue: value.jiraIssue as CreateLaneArgs["jiraIssue"] } : {}),
    // A paired device's command (the phone, the web client) is the person's.
    createdBy: { kind: "person" },
  };
}

/** Older phone builds decode these as required. */
type PhoneLaneSummary = LaneSummary & { childCount: 0; stackDepth: 0 };

function phoneLaneSummary(lane: LaneSummary): PhoneLaneSummary {
  return { ...lane, childCount: 0, stackDepth: 0 };
}

/**
 * Parse at the boundary, like every other remote handler. `launchAgentChatCli`
 * validates laneId/provider/kickoffPrompt itself and rejects unknown providers,
 * but the optional fields reach a spawned CLI's flags, so they are typed here
 * rather than passed through as whatever the peer sent.
 */
function parseAgentChatLaunchCliArgs(value: Record<string, unknown>): AgentChatLaunchCliArgs {
  const model = asTrimmedString(value.model);
  const reasoningEffort = asTrimmedString(value.reasoningEffort);
  const permissionMode = asTrimmedString(value.permissionMode);
  const title = asTrimmedString(value.title);
  const disposition = value.disposition === "background" ? "background" : undefined;
  const fastMode = asOptionalBoolean(value.fastMode);
  const droidPermissionMode = asTrimmedString(value.droidPermissionMode);
  const musePermissionMode = asTrimmedString(value.musePermissionMode);
  const devinPermissionMode = asTrimmedString(value.devinPermissionMode);
  return {
    laneId: requireString(value.laneId, "chat.launchCli requires laneId."),
    provider: requireString(value.provider, "chat.launchCli requires provider.") as AgentChatLaunchCliArgs["provider"],
    kickoffPrompt: requireString(value.kickoffPrompt, "chat.launchCli requires kickoffPrompt."),
    ...(model ? { model } : {}),
    ...(reasoningEffort ? { reasoningEffort } : {}),
    ...(fastMode !== undefined ? { fastMode } : {}),
    ...(value.fastTier === "ultrafast" ? { fastTier: "ultrafast" as const } : {}),
    ...(permissionMode ? { permissionMode: permissionMode as AgentChatLaunchCliArgs["permissionMode"] } : {}),
    // A provider's own mode, only when it is one of that provider's modes.
    ...(isAgentChatDroidPermissionMode(droidPermissionMode) ? { droidPermissionMode } : {}),
    ...(isMusePermissionMode(musePermissionMode) ? { musePermissionMode } : {}),
    ...(isAgentChatDevinPermissionMode(devinPermissionMode) ? { devinPermissionMode } : {}),
    ...(asTrimmedString(value.instanceId) ? { instanceId: asTrimmedString(value.instanceId) } : {}),
    ...(asTrimmedString(value.presetId) ? { presetId: asTrimmedString(value.presetId) } : {}),
    ...(asTrimmedString(value.credentialId) ? { credentialId: asTrimmedString(value.credentialId) } : {}),
    ...(title ? { title } : {}),
    ...(disposition ? { disposition } : {}),
    ...(Array.isArray(value.linearIssues)
      ? { linearIssues: value.linearIssues as AgentChatLaunchCliArgs["linearIssues"] }
      : {}),
  };
}

function parseSuggestLaneNameArgs(value: Record<string, unknown>): AgentChatSuggestLaneNameArgs {
  return {
    prompt: requireString(value.prompt, "lanes.suggestName requires prompt."),
    modelId: requireString(value.modelId, "lanes.suggestName requires modelId."),
    laneId: requireString(value.laneId, "lanes.suggestName requires laneId."),
    // The model the chat itself was launched with. Distinct from `modelId` (the
    // configured naming model): dropping it here would strand the host-side
    // naming fallback chain on the naming provider even when that provider is
    // broken, which is the exact case the field exists to escape.
    ...(asTrimmedString(value.chatModelId) ? { chatModelId: asTrimmedString(value.chatModelId)! } : {}),
    ...(asTrimmedString(value.fallbackName) ? { fallbackName: asTrimmedString(value.fallbackName)! } : {}),
    ...(asTrimmedString(value.temporaryBranch) ? { temporaryBranch: asTrimmedString(value.temporaryBranch)! } : {}),
    ...(parseAgentChatFileRefs(value.attachments) ? { attachments: parseAgentChatFileRefs(value.attachments)! } : {}),
    ...(normalizeLaneBranchVarValues(value.branchVars) ? { branchVars: normalizeLaneBranchVarValues(value.branchVars) } : {}),
  };
}

function parseImportBranchArgs(value: Record<string, unknown>): ImportBranchLaneArgs {
  return {
    branchRef: requireString(value.branchRef, "lanes.importBranch requires branchRef."),
    ...(asTrimmedString(value.operationId) ? { operationId: asTrimmedString(value.operationId)! } : {}),
    ...(asTrimmedString(value.name) ? { name: asTrimmedString(value.name)! } : {}),
    ...(asTrimmedString(value.description) ? { description: asTrimmedString(value.description)! } : {}),
    ...(asTrimmedString(value.baseBranch) ? { baseBranch: asTrimmedString(value.baseBranch)! } : {}),
  };
}

function parseArchiveLaneArgs(value: Record<string, unknown>, action: string): ArchiveLaneArgs {
  return {
    laneId: requireString(value.laneId, `${action} requires laneId.`),
  };
}

function parseDeleteLaneArgs(value: Record<string, unknown>): DeleteLaneArgs {
  return {
    laneId: requireString(value.laneId, "lanes.delete requires laneId."),
    deleteBranch: asOptionalBoolean(value.deleteBranch),
    deleteRemoteBranch: asOptionalBoolean(value.deleteRemoteBranch),
    ...(asTrimmedString(value.remoteName) ? { remoteName: asTrimmedString(value.remoteName)! } : {}),
    force: asOptionalBoolean(value.force),
  };
}

function parseRenameLaneArgs(value: Record<string, unknown>): RenameLaneArgs {
  return {
    laneId: requireString(value.laneId, "lanes.rename requires laneId."),
    name: requireString(value.name, "lanes.rename requires name."),
  };
}

function parseUpdateLaneAppearanceArgs(value: Record<string, unknown>): UpdateLaneAppearanceArgs {
  const parsed: UpdateLaneAppearanceArgs = {
    laneId: requireString(value.laneId, "lanes.updateAppearance requires laneId."),
  };
  if ("color" in value) {
    parsed.color = value.color == null ? null : asTrimmedString(value.color) ?? null;
  }
  if ("emoji" in value) {
    parsed.emoji = value.emoji == null ? null : asTrimmedString(value.emoji) ?? null;
  }
  if ("icon" in value) {
    parsed.icon = value.icon == null ? null : (asTrimmedString(value.icon) as UpdateLaneAppearanceArgs["icon"]);
  }
  if ("tags" in value) {
    parsed.tags = value.tags == null ? null : asStringArray(value.tags);
  }
  return parsed;
}

function parseRebaseStartArgs(value: Record<string, unknown>): RebaseStartArgs {
  return {
    laneId: requireString(value.laneId, "lanes.rebaseStart requires laneId."),
    ...(asTrimmedString(value.pushMode) ? { pushMode: value.pushMode as RebaseStartArgs["pushMode"] } : {}),
    ...(asTrimmedString(value.actor) ? { actor: asTrimmedString(value.actor)! } : {}),
    ...(asTrimmedString(value.reason) ? { reason: asTrimmedString(value.reason)! } : {}),
    ...(asTrimmedString(value.baseBranchOverride) ? { baseBranchOverride: asTrimmedString(value.baseBranchOverride)! } : {}),
  };
}

function parseRebasePushArgs(value: Record<string, unknown>): RebasePushArgs {
  return {
    runId: requireString(value.runId, "lanes.rebasePush requires runId."),
    laneIds: requireStringArray(value.laneIds, "lanes.rebasePush requires laneIds."),
  };
}

function parseRunIdArgs(value: Record<string, unknown>, action: string): { runId: string } {
  return {
    runId: requireString(value.runId, `${action} requires runId.`),
  };
}

function parseListSessionsArgs(value: Record<string, unknown>): ListSessionsArgs {
  const laneId = asTrimmedString(value.laneId);
  const status = asTrimmedString(value.status) as ListSessionsArgs["status"];
  const limit = asOptionalNumber(value.limit);
  return {
    ...(laneId ? { laneId } : {}),
    ...(status ? { status } : {}),
    ...(value.limit === null ? { limit: null } : typeof limit === "number" ? { limit } : {}),
    ...(value.openOnly === true ? { openOnly: true } : {}),
    ...(value.includeArchived === false ? { includeArchived: false } : {}),
  };
}

function parseUpdateSessionMetaArgs(value: Record<string, unknown>): UpdateSessionMetaArgs {
  const parsed: UpdateSessionMetaArgs = {
    sessionId: requireString(value.sessionId, "work.updateSessionMeta requires sessionId."),
  };

  if ("pinned" in value) parsed.pinned = value.pinned === true;
  if ("manuallyNamed" in value) parsed.manuallyNamed = value.manuallyNamed === true;
  if ("title" in value) parsed.title = value.title == null ? undefined : requireString(value.title, "work.updateSessionMeta requires a non-empty title when title is provided.");
  if ("goal" in value) parsed.goal = value.goal == null ? null : asTrimmedString(value.goal) ?? null;
  if ("toolType" in value) {
    parsed.toolType = value.toolType == null
      ? null
      : asTrimmedString(value.toolType) as UpdateSessionMetaArgs["toolType"];
  }
  if ("resumeCommand" in value) {
    parsed.resumeCommand = value.resumeCommand == null ? null : asTrimmedString(value.resumeCommand) ?? null;
  }

  return parsed;
}

function parseQuickCommandArgs(value: Record<string, unknown>): SyncRunQuickCommandArgs {
  const laneId = requireString(value.laneId, "work.runQuickCommand requires laneId.");
  const title = requireString(value.title, "work.runQuickCommand requires title.");
  const toolType = asTrimmedString(value.toolType);
  const startupCommand = asTrimmedString(value.startupCommand);
  if (!startupCommand && toolType !== "shell") {
    throw new Error("work.runQuickCommand requires startupCommand unless toolType is shell.");
  }
  return {
    laneId,
    title,
    ...(startupCommand ? { startupCommand } : {}),
    cols: asOptionalNumber(value.cols),
    rows: asOptionalNumber(value.rows),
    toolType,
    tracked: asOptionalBoolean(value.tracked),
  };
}

/** The script travels as one argument, and Linux caps one argument at 128 KiB in bytes. */
const MAX_SHELL_BLOCK_ARGS_BYTES = 128_000;

function parseRunShellBlockArgs(value: Record<string, unknown>): SyncRunShellBlockArgs {
  const laneId = requireString(value.laneId, "work.runShellBlock requires laneId.");
  const chatSessionId = requireString(value.chatSessionId, "work.runShellBlock requires chatSessionId.");
  const title = requireString(value.title, "work.runShellBlock requires title.");
  const command = requireString(value.command, "work.runShellBlock requires command.");
  // Not `asStringArray`: arguments are passed through untrimmed, and an
  // empty one is still an argument.
  if (!Array.isArray(value.args) || !value.args.every((entry) => typeof entry === "string")) {
    throw new Error("work.runShellBlock requires args as an array of strings.");
  }
  const commandArgs = value.args as string[];
  if (commandArgs.reduce((total, entry) => total + Buffer.byteLength(entry, "utf8"), 0) > MAX_SHELL_BLOCK_ARGS_BYTES) {
    throw new Error("work.runShellBlock: the script is too long to run.");
  }
  return {
    laneId,
    chatSessionId,
    title,
    command,
    args: commandArgs,
    cols: asOptionalNumber(value.cols),
    rows: asOptionalNumber(value.rows),
  };
}

const DEFAULT_CLI_COLS = 120;
const DEFAULT_CLI_ROWS = 36;
const MAX_CLI_COLS = 400;
const MAX_CLI_ROWS = 200;
const MAX_CLI_LINEAR_ISSUES = 50;
// pty.create caps the startup delay at 1s and the initial-input delay at 10s.
const MAX_CLI_INITIAL_INPUT_DELAY_MS = 10_000;

function clampCliDimension(value: number | undefined, fallback: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, Math.floor(value ?? fallback)));
}

function parseCliProvider(value: unknown): SyncStartCliSessionArgs["provider"] {
  const provider = asTrimmedString(value)?.toLowerCase();
  if (!isLaunchProfile(provider)) throw new Error("work.startCliSession requires provider.");
  return provider;
}

function parseCliPermissionMode(value: unknown): SyncStartCliSessionArgs["permissionMode"] {
  const mode = asTrimmedString(value);
  return isTrackedCliPermissionMode(mode) ? mode : "default";
}

function parseCliDroidPermissionMode(value: unknown): SyncStartCliSessionArgs["droidPermissionMode"] {
  const mode = asTrimmedString(value)?.toLowerCase();
  if (!mode) return undefined;
  if (isAgentChatDroidPermissionMode(mode)) return mode;
  throw new Error("work.startCliSession requires a valid droidPermissionMode.");
}

function parseOptionalCliPermissionMode(value: unknown): SyncSendToSessionArgs["permissionMode"] {
  const mode = asTrimmedString(value);
  return isTrackedCliPermissionMode(mode) ? mode : undefined;
}

function parseOptionalCodexApprovalPolicy(value: unknown): SyncSendToSessionArgs["codexApprovalPolicy"] {
  const policy = asTrimmedString(value);
  return policy === "untrusted" || policy === "on-request" || policy === "on-failure" || policy === "auto-review" || policy === "never"
    ? policy
    : undefined;
}

function parseOptionalCodexSandbox(value: unknown): SyncSendToSessionArgs["codexSandbox"] {
  const sandbox = asTrimmedString(value);
  return sandbox === "read-only" || sandbox === "workspace-write" || sandbox === "danger-full-access"
    ? sandbox
    : undefined;
}

function parseOptionalCodexConfigSource(value: unknown): SyncSendToSessionArgs["codexConfigSource"] {
  const source = asTrimmedString(value);
  return source === "flags" || source === "config-toml" ? source : undefined;
}

function parseStartCliSessionArgs(value: Record<string, unknown>): SyncStartCliSessionArgs {
  const laneId = requireString(value.laneId, "work.startCliSession requires laneId.");
  const provider = parseCliProvider(value.provider);
  const droidPermissionMode = parseCliDroidPermissionMode(value.droidPermissionMode);
  if (droidPermissionMode && provider !== "droid") {
    throw new Error("work.startCliSession droidPermissionMode is only supported for Droid.");
  }
  // Muse's and Devin's own modes are kept only for that provider and only when
  // real. A mismatched or unknown one is left out, not refused: a newer phone
  // may know a mode this host does not, and the word it sends beside it is the
  // narrower fallback the CLI then starts from.
  const { musePermissionMode, devinPermissionMode } = trackedCliNativeModes(provider, {
    musePermissionMode: asTrimmedString(value.musePermissionMode),
    devinPermissionMode: asTrimmedString(value.devinPermissionMode),
  });
  const initialInput = typeof value.initialInput === "string" && value.initialInput.trim().length > 0
    ? value.initialInput.slice(0, 20_000)
    : null;
  const linearIssues = parseCliLinearIssues(value.linearIssues);
  const startupDelayMs = parseCliDelayMs(value.startupDelayMs);
  const initialInputDelayMs = parseCliDelayMs(value.initialInputDelayMs);
  return {
    laneId,
    provider,
    permissionMode: parseCliPermissionMode(value.permissionMode),
    ...(droidPermissionMode !== undefined ? { droidPermissionMode } : {}),
    ...(musePermissionMode ? { musePermissionMode } : {}),
    ...(devinPermissionMode ? { devinPermissionMode } : {}),
    title: asTrimmedString(value.title),
    initialInput,
    cols: asOptionalNumber(value.cols),
    rows: asOptionalNumber(value.rows),
    model: asTrimmedString(value.model),
    modelId: asTrimmedString(value.modelId),
    reasoningEffort: asTrimmedString(value.reasoningEffort),
    fastMode: asOptionalBoolean(value.fastMode) ?? asOptionalBoolean(value.codexFastMode),
    ...(value.fastTier === "ultrafast" ? { fastTier: "ultrafast" as const } : {}),
    instanceId: asTrimmedString(value.instanceId),
    presetId: asTrimmedString(value.presetId),
    credentialId: asTrimmedString(value.credentialId),
    ...(linearIssues.length ? { linearIssues } : {}),
    ...(startupDelayMs !== undefined ? { startupDelayMs } : {}),
    ...(initialInputDelayMs !== undefined ? { initialInputDelayMs } : {}),
  };
}

/**
 * The Linear issues a CLI start attaches. Each entry is parsed into a
 * `LaneLinearIssue` (the shape the desktop's `pty.create` attaches); entries
 * that are not one are dropped rather than written to the session.
 */
function parseCliLinearIssues(value: unknown): LaneLinearIssue[] {
  if (value == null) return [];
  if (!Array.isArray(value)) throw new Error("work.startCliSession linearIssues must be an array.");
  return value
    .slice(0, MAX_CLI_LINEAR_ISSUES)
    .map((entry) => parseLaneLinearIssueValue(entry))
    .filter((issue): issue is LaneLinearIssue => issue != null);
}

function parseCliDelayMs(value: unknown): number | undefined {
  const delay = asOptionalNumber(value);
  return delay === undefined ? undefined : Math.max(0, Math.min(MAX_CLI_INITIAL_INPUT_DELAY_MS, Math.floor(delay)));
}

function parseExternalSessionProvider(value: unknown, action: string): ExternalSessionProvider {
  const provider = asTrimmedString(value)?.toLowerCase();
  if (!provider || !EXTERNAL_SESSION_PROVIDERS.has(provider as ExternalSessionProvider)) {
    throw new Error(`${action} requires a valid provider.`);
  }
  return provider as ExternalSessionProvider;
}

function parseListExternalSessionsArgs(value: Record<string, unknown>): SyncListExternalSessionsArgs {
  const result: SyncListExternalSessionsArgs = {};
  if (value.providers != null) {
    if (!Array.isArray(value.providers)) throw new Error("work.listExternalSessions providers must be an array.");
    result.providers = value.providers.map((provider) =>
      parseExternalSessionProvider(provider, "work.listExternalSessions"));
  }
  if (value.laneId != null) {
    if (typeof value.laneId !== "string") throw new Error("work.listExternalSessions laneId must be a string.");
    result.laneId = value.laneId.trim();
  }
  if (value.cwd != null) {
    if (typeof value.cwd !== "string") throw new Error("work.listExternalSessions cwd must be a string.");
    result.cwd = value.cwd.trim();
  }
  if (value.scope != null) {
    if (value.scope !== "project" && value.scope !== "all") {
      throw new Error("work.listExternalSessions scope must be project or all.");
    }
    result.scope = value.scope;
  }
  if (value.limit != null) {
    if (typeof value.limit !== "number" || !Number.isFinite(value.limit)) {
      throw new Error("work.listExternalSessions limit must be a finite number.");
    }
    result.limit = Math.max(1, Math.min(100, Math.floor(value.limit)));
  }
  if (value.sessionId != null) {
    if (typeof value.sessionId !== "string") throw new Error("work.listExternalSessions sessionId must be a string.");
    result.sessionId = value.sessionId.trim();
  }
  return result;
}

function parseImportExternalSessionArgs(value: Record<string, unknown>): SyncImportExternalSessionArgs {
  const provider = parseExternalSessionProvider(value.provider, "work.importExternalSession");
  const sessionId = requireString(value.sessionId, "work.importExternalSession requires sessionId.");
  const laneId = requireString(value.laneId, "work.importExternalSession requires laneId.");
  const target = asTrimmedString(value.target);
  if (target !== "cli" && target !== "chat") {
    throw new Error("work.importExternalSession target must be cli or chat.");
  }
  const mode = asTrimmedString(value.mode);
  if (mode !== "resume" && mode !== "fork") {
    throw new Error("work.importExternalSession mode must be resume or fork.");
  }
  return {
    provider,
    sessionId,
    laneId,
    target,
    mode,
    ...(asTrimmedString(value.model) ? { model: asTrimmedString(value.model)! } : {}),
    ...(asTrimmedString(value.reasoningEffort) ? { reasoningEffort: asTrimmedString(value.reasoningEffort)! } : {}),
    ...(typeof value.fastMode === "boolean" ? { fastMode: value.fastMode } : {}),
    ...(asTrimmedString(value.permissionMode) ? { permissionMode: asTrimmedString(value.permissionMode)! } : {}),
  };
}

function parseGetExternalSessionDetailArgs(value: Record<string, unknown>): SyncGetExternalSessionDetailArgs {
  const provider = parseExternalSessionProvider(value.provider, "work.getExternalSessionDetail");
  const sessionId = requireString(value.sessionId, "work.getExternalSessionDetail requires sessionId.");
  if (value.before != null && typeof value.before !== "string") {
    throw new Error("work.getExternalSessionDetail before must be a string.");
  }
  const before = asTrimmedString(value.before);
  return { provider, sessionId, ...(before ? { before } : {}) };
}

/** Events per `work.getExternalSessionDetail` page; the desktop reads 200. */
export const SYNC_EXTERNAL_SESSION_DETAIL_MAX_EVENTS = 120;

/**
 * The detail as a phone receives it. Events get the mobile-wire compaction
 * (tool results cut to a head slice), minus `resultTruncatedForMobile`: that
 * flag offers "Show full result", which fetches from a stored chat transcript,
 * and a preview has none. `messages` (up to 80 x 4 KB of text) is dropped when
 * `events` already carries the conversation; a host that produced no events
 * keeps it as the phone's fallback.
 */
function compactExternalSessionDetailForMobile(
  detail: SyncGetExternalSessionDetailResult,
): SyncGetExternalSessionDetailResult {
  const events = Array.isArray(detail.events) ? detail.events : null;
  if (!events || events.length === 0) return detail;
  return {
    ...detail,
    messages: [],
    events: events.map((envelope) => {
      const compacted = compactChatEventForMobileWire(envelope.event);
      if (compacted === envelope.event) return envelope;
      if (compacted.type === "tool_result" && compacted.resultTruncatedForMobile) {
        const event = { ...compacted };
        delete event.resultTruncatedForMobile;
        return { ...envelope, event };
      }
      return { ...envelope, event: compacted };
    }),
  };
}

function resolveExternalSessionsService(args: SyncRemoteCommandServiceArgs): ExternalSessionsRemoteService {
  return requireService(
    args.getExternalSessionsService?.() ?? args.externalSessionsService,
    "External sessions service not available.",
  );
}

function isChatToolType(toolType: string | null | undefined): boolean {
  if (!toolType) return false;
  const t = toolType.trim().toLowerCase();
  return t === "cursor" || t.endsWith("-chat");
}

function sessionNeedsResumeTargetHydration(session: {
  tracked: boolean;
  status: string;
  toolType: string | null;
  resumeMetadata?: { targetId?: string | null } | null;
}): boolean {
  if (!session.tracked || session.status === "running") return false;
  if (sanitizeResumeTargetId(session.resumeMetadata?.targetId ?? null)) return false;
  return (
    session.toolType === "claude"
    || session.toolType === "codex"
    || session.toolType === "claude-orchestrated"
    || session.toolType === "codex-orchestrated"
  );
}

/**
 * Spawn lineage is a fact about the row, not its runtime state, so it applies
 * to every chat row. Mirrors `projectChatOntoSession` on desktop: an absent
 * field stays absent rather than becoming an explicit null.
 */
function projectChatLineage(
  session: ReturnType<SyncRemoteCommandServiceArgs["ptyService"]["enrichSessions"]>[number],
  chat: AgentChatSessionSummary,
) {
  return {
    ...session,
    ...(chat.orchestrationParentSessionId
      ? { orchestrationParentSessionId: chat.orchestrationParentSessionId }
      : {}),
    ...(chat.launchedBySessionId ? { launchedBySessionId: chat.launchedBySessionId } : {}),
    ...(chat.spawnKind ? { spawnKind: chat.spawnKind } : {}),
  };
}

function projectChatOntoSession(
  session: ReturnType<SyncRemoteCommandServiceArgs["ptyService"]["enrichSessions"]>[number],
  chat: AgentChatSessionSummary,
) {
  const base = {
    ...projectChatLineage(session, chat),
    currentTurnStartedAt: chat.currentTurnStartedAt ?? null,
    ...(chat.steeringInput ? { steeringInput: true } : {}),
    ...(chat.asyncQuestion ? { asyncQuestion: true } : {}),
    ...(chat.promptCache ? { chatPromptCache: chat.promptCache } : {}),
  };
  if (chat.awaitingInput) {
    return {
      ...base,
      runtimeState: "waiting-input" as const,
      chatIdleSinceAt: null,
      pendingInputItemId: chat.pendingInputItemId ?? session.pendingInputItemId ?? null,
      attentionSource: "provider_structured" as const,
    };
  }
  if (chat.status === "active") {
    return {
      ...base,
      runtimeState: "running" as const,
      chatIdleSinceAt: null,
      pendingInputItemId: null,
      attentionSource: session.attentionSource === "provider_structured" ? null : session.attentionSource,
    };
  }
  if (chat.status === "idle" || chat.status === "ended") {
    return {
      ...base,
      runtimeState: "idle" as const,
      chatIdleSinceAt: chat.idleSinceAt ?? null,
      pendingInputItemId: null,
      attentionSource: session.attentionSource === "provider_structured" ? null : session.attentionSource,
    };
  }
  return base;
}

async function getRemoteWorkSession(
  args: SyncRemoteCommandServiceArgs,
  sessionId: string,
  options: { hydrateResumeTargets: boolean } = { hydrateResumeTargets: true },
) {
  let session = args.sessionService.get(sessionId);
  if (!session) return null;
  // Hydration writes the resume targets to the session row: never for a read-only caller.
  if (options.hydrateResumeTargets && sessionNeedsResumeTargetHydration(session)) {
    try {
      await args.ptyService.ensureResumeTargets([session.id]);
      const hydrated = args.sessionService.get(sessionId);
      if (hydrated) session = hydrated;
    } catch (error) {
      args.logger.warn("sessions.resume_target_hydration_failed", {
        sessionIds: [session.id],
        err: String(error),
      });
    }
  }
  let enriched = args.ptyService.enrichSessions([session])[0] ?? {
    ...session,
    runtimeState: args.ptyService.getRuntimeState(session.id, session.status),
  };
  // Runtime fields are projected for running rows only; a closed row must not
  // borrow a live `runtimeState` (or a leftover pending input) from its summary.
  let projected = false;
  if (enriched.status === "running" && isChatToolType(enriched.toolType)) {
    try {
      const chat = await args.agentChatService?.getSessionSummary(enriched.id);
      if (chat) {
        enriched = projectChatOntoSession(enriched, chat);
        projected = true;
      }
    } catch {
      // Detail reads should still return the persisted session if chat state
      // hydration fails during runtime restart/recovery.
    }
  }
  // A chat row's stored `status: "running"` is not turn liveness. With no
  // summary to project, a row that carries a failure marker is read as resting
  // so the marker is not outranked by a runtime state nobody measured; a row
  // with no marker keeps the caller-supplied runtime state.
  if (!projected && isChatToolType(enriched.toolType) && enriched.lastTurnFailedAt) {
    enriched = fallbackUnprojectedChatSession(enriched);
  }
  return args.sessionToolUse?.withToolUse([enriched])[0] ?? enriched;
}

function resolveControllerSuppliedPath(rawPath: string, projectRoot: string): string {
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
  return path.resolve(path.isAbsolute(inputPath) ? inputPath : path.join(projectRoot, inputPath));
}

function resolveAllowedProjectPath(args: SyncRemoteCommandServiceArgs, rawPath: unknown, action: string): string {
  const raw = typeof rawPath === "string" ? rawPath.trim() : "";
  if (!raw) throw new Error("Missing path.");
  const projectRoot = requireProjectRoot(args, action);
  const normalized = resolveControllerSuppliedPath(raw, projectRoot);
  return resolvePathWithinRoot(projectRoot, normalized);
}

async function saveAgentChatTempAttachment(
  args: SyncRemoteCommandServiceArgs,
  payload: Record<string, unknown>,
): Promise<{ path: string; mimeType: string; previewDataUrl: string | null }> {
  const projectRoot = requireProjectRoot(args, "chat.saveTempAttachment");
  return await saveImageTempAttachment(projectAttachmentsDir(projectRoot), payload);
}

/**
 * Mint a single-use ticket for the streamed HTTP upload route. The WS session
 * this command arrives on is already authenticated, so the ticket is the only
 * authority the (unauthenticated) HTTP leg ever gets.
 *
 * This is how a mobile or browser sync client stages a file-shaped attachment;
 * a paired DESKTOP arrives instead through the runtime RPC channel, on the ADE
 * action registry's `chat.createAttachmentUpload`. Both mint from the host's
 * one `AttachmentUploadRegistry` — the registry half reaches it through
 * `syncHostService.issueAttachmentUploadTicket`, which is this same
 * `args.attachmentUploads` instance — because only the HTTP request handler
 * holding that map can redeem what it issues.
 *
 * There is deliberately no remote "copy this path" command on THIS channel:
 * `chat.copyTempAttachment` takes an unconstrained absolute source path, and
 * the mobile command allowlist is the one place ADE draws that line. The action
 * registry does not draw it (see the note on `copyTempAttachment` there), so
 * this exclusion narrows what a phone can do, not what a paired desktop can.
 */
function createAgentChatAttachmentUpload(
  args: SyncRemoteCommandServiceArgs,
  payload: Record<string, unknown>,
): AttachmentUploadTicket {
  const projectRoot = requireProjectRoot(args, "chat.createAttachmentUpload");
  const registry = args.attachmentUploads;
  if (!registry) throw new Error("Attachment upload is not available on this host.");
  const rawFilename = typeof payload.filename === "string" ? payload.filename.trim() : "";
  return registry.issue({
    projectRoot,
    filename: rawFilename || "attachment",
    deviceId: typeof payload.deviceId === "string" ? payload.deviceId : null,
  });
}

async function getRemoteTurnFileDiff(args: SyncRemoteCommandServiceArgs, payload: Record<string, unknown>) {
  const parsed = parseAgentChatTurnFileDiffArgs(payload);
  // A lane names the worktree to read in (a lane-sharing guest's read always
  // does, set by the host). Lanes share one object store, so the commits read
  // the same; a lane with no worktree here is refused, never the project root.
  const laneId = asTrimmedString(payload.laneId);
  const laneCwd = laneId ? resolveLaneWorktreePathForSync(args, laneId) : null;
  if (laneId && !laneCwd) throw new Error("chat.getTurnFileDiff: that lane has no worktree on this computer.");
  const cwd = laneCwd ?? requireProjectRoot(args, "chat.getTurnFileDiff");
  // The one implementation the runtime action uses: an uncommitted turn reads
  // the file on disk, with the commit side in the checkout's line endings.
  return getTurnFileDiffFromGit(cwd, parsed);
}

async function listRemoteWorkSessions(
  args: SyncRemoteCommandServiceArgs,
  filters: ListSessionsArgs,
) {
  const sessions = args.ptyService.enrichSessions(args.sessionService.list(filters));
  const laneId = typeof filters.laneId === "string" ? filters.laneId.trim() : "";
  let allChats: AgentChatSessionSummary[] = [];
  // The CTO thread has its own page and a side chat lives inside its main
  // chat, so neither is a Work row (the desktop list hides both the same way).
  const hiddenSessionIds = new Set<string>();
  if (args.agentChatService) {
    try {
      allChats = await args.agentChatService.listSessions(laneId || undefined, {
        includeIdentity: true,
        includeSideChats: true,
      });
    } catch (error) {
      args.logger.warn("sessions.chat_projection_failed", { laneId: laneId || null, error: getErrorMessage(error) });
      for (const id of await chatRowsHiddenAfterFailedRead(args.agentChatService, sessions, args.logger)) {
        hiddenSessionIds.add(id);
      }
    }
  }
  for (const chat of allChats) {
    if (chat.identityKey || chat.sideChatParentSessionId) hiddenSessionIds.add(chat.sessionId);
  }
  const visibleSessions = hiddenSessionIds.size > 0
    ? sessions.filter((session) => !hiddenSessionIds.has(session.id))
    : sessions;

  const chatSummaryBySessionId = new Map(
    allChats.filter((chat) => !hiddenSessionIds.has(chat.sessionId)).map((chat) => [chat.sessionId, chat] as const),
  );
  const withToolUse = (rows: TerminalSessionSummary[]) => args.sessionToolUse?.withToolUse(rows) ?? rows;
  if (chatSummaryBySessionId.size === 0) {
    return withToolUse(visibleSessions.map((session) =>
      isChatToolType(session.toolType) && session.lastTurnFailedAt
        ? fallbackUnprojectedChatSession(session)
        : session,
    ));
  }

  return withToolUse(visibleSessions.map((session) => {
    if (!isChatToolType(session.toolType)) return session;
    const chat = chatSummaryBySessionId.get(session.id);
    if (!chat) {
      return session.lastTurnFailedAt ? fallbackUnprojectedChatSession(session) : session;
    }
    // Runtime fields are projected for running rows only; lineage for all chat rows.
    if (session.status !== "running") return projectChatLineage(session, chat);
    return projectChatOntoSession(session, chat);
  }));
}

function parseSendToSessionArgs(value: Record<string, unknown>): SyncSendToSessionArgs {
  const text = requireString(value.text, "work.sendToSession requires text.");
  return {
    sessionId: requireString(value.sessionId, "work.sendToSession requires sessionId."),
    text,
    cols: asOptionalNumber(value.cols),
    rows: asOptionalNumber(value.rows),
    model: asTrimmedString(value.model),
    reasoningEffort: asTrimmedString(value.reasoningEffort),
    fastMode: asOptionalBoolean(value.fastMode),
    permissionMode: parseOptionalCliPermissionMode(value.permissionMode),
    codexApprovalPolicy: parseOptionalCodexApprovalPolicy(value.codexApprovalPolicy),
    codexSandbox: parseOptionalCodexSandbox(value.codexSandbox),
    codexConfigSource: parseOptionalCodexConfigSource(value.codexConfigSource),
  };
}

function parseStopRuntimeArgs(value: Record<string, unknown>): { sessionId: string } {
  return {
    sessionId: requireString(value.sessionId, "work.stopRuntime requires sessionId."),
  };
}

function parseAgentChatListArgs(value: Record<string, unknown>): AgentChatListArgs {
  return {
    ...(asTrimmedString(value.laneId) ? { laneId: asTrimmedString(value.laneId)! } : {}),
    includeAutomation: asOptionalBoolean(value.includeAutomation),
    includeArchived: asOptionalBoolean(value.includeArchived),
    includeIdentity: asOptionalBoolean(value.includeIdentity),
  };
}

function parseAgentChatGetSummaryArgs(value: Record<string, unknown>): AgentChatGetSummaryArgs {
  return {
    sessionId: requireString(value.sessionId, "chat.getSummary requires sessionId."),
  };
}

/**
 * A phone or web client is one of the user's own clients, and only the RPC
 * server stamps `runtimeActor`. Any copy the payload carries, at the top level
 * or under `chat.create` (a launch), is removed before the launch parsers see it.
 */
function withoutClientRuntimeActor(value: Record<string, unknown>): Record<string, unknown> {
  const { runtimeActor: _topLevel, ...rest } = value;
  const chat = isRecord(rest.chat) ? rest.chat : null;
  const create = chat && isRecord(chat.create) ? chat.create : null;
  if (!chat || !create) return rest;
  const { runtimeActor: _nested, ...createRest } = create;
  return { ...rest, chat: { ...chat, create: createRest } };
}

function parseAgentChatCreateArgs(value: Record<string, unknown>): AgentChatCreateArgs {
  const clientValue = withoutClientRuntimeActor(value);
  return {
    laneId: requireString(clientValue.laneId, "chat.create requires laneId."),
    ...parseAgentChatCreateFields(clientValue),
  };
}

function parseAgentChatSteerArgs(value: Record<string, unknown>): AgentChatSteerArgs {
  const attachments = parseAgentChatFileRefs(value.attachments);
  const dispatchMode = value.dispatchMode;
  if (dispatchMode !== undefined && dispatchMode !== "inline" && dispatchMode !== "interrupt") {
    throw new Error("chat.steer dispatchMode must be 'inline' or 'interrupt'.");
  }
  // A steer that carries the chat's pending thread comments may have no text
  // of its own: the host builds the message from the comments.
  const includeThreadComments = value.includeThreadComments === true;
  return {
    sessionId: requireString(value.sessionId, "chat.steer requires sessionId."),
    text: includeThreadComments
      ? asTrimmedString(value.text) ?? ""
      : requireString(value.text, "chat.steer requires text."),
    ...(attachments?.length ? { attachments } : {}),
    ...(dispatchMode ? { dispatchMode } : {}),
    // A paired controller (the phone, a remote desktop) sends what its user
    // typed in the composer.
    sentByUser: true,
    ...(includeThreadComments ? { includeThreadComments: true } : {}),
    ...guestCommentsField(includeThreadComments, value.includeGuestComments),
    ...excludedThreadCommentsField(includeThreadComments, value.excludeThreadCommentClientIds),
  };
}

function parseAgentChatCancelSteerArgs(value: Record<string, unknown>): AgentChatCancelSteerArgs {
  if (value.requireQueued !== undefined && typeof value.requireQueued !== "boolean") {
    throw new Error("chat.cancelSteer requireQueued must be a boolean.");
  }
  return {
    sessionId: requireString(value.sessionId, "chat.cancelSteer requires sessionId."),
    steerId: requireString(value.steerId, "chat.cancelSteer requires steerId."),
    ...(value.requireQueued === true ? { requireQueued: true } : {}),
  };
}

function parseAgentChatEditSteerArgs(value: Record<string, unknown>): AgentChatEditSteerArgs {
  return {
    sessionId: requireString(value.sessionId, "chat.editSteer requires sessionId."),
    steerId: requireString(value.steerId, "chat.editSteer requires steerId."),
    text: requireString(value.text, "chat.editSteer requires text."),
  };
}

function parseAgentChatMoveSteerArgs(value: Record<string, unknown>): AgentChatMoveSteerArgs {
  const toIndex = value.toIndex;
  if (typeof toIndex !== "number" || !Number.isInteger(toIndex) || toIndex < 0) {
    throw new Error("chat.moveSteer toIndex must be a non-negative integer.");
  }
  return {
    sessionId: requireString(value.sessionId, "chat.moveSteer requires sessionId."),
    steerId: requireString(value.steerId, "chat.moveSteer requires steerId."),
    toIndex,
  };
}

function parseAgentChatDispatchSteerArgs(value: Record<string, unknown>): AgentChatDispatchSteerArgs {
  const mode = value.mode;
  if (mode !== "inline" && mode !== "interrupt") {
    throw new Error("chat.dispatchSteer requires mode of 'inline' or 'interrupt'.");
  }
  return {
    sessionId: requireString(value.sessionId, "chat.dispatchSteer requires sessionId."),
    steerId: requireString(value.steerId, "chat.dispatchSteer requires steerId."),
    mode,
  };
}

function parseAgentChatCancelDispatchedSteerArgs(value: Record<string, unknown>): AgentChatCancelDispatchedSteerArgs {
  return {
    sessionId: requireString(value.sessionId, "chat.cancelDispatchedSteer requires sessionId."),
    steerId: requireString(value.steerId, "chat.cancelDispatchedSteer requires steerId."),
  };
}

function parseAgentChatInterruptArgs(value: Record<string, unknown>): AgentChatInterruptArgs {
  const mode = value.mode;
  if (mode !== undefined && !isAgentChatStopMode(mode)) {
    throw new Error("chat.interrupt mode must be a known stop mode.");
  }
  return {
    sessionId: requireString(value.sessionId, "chat.interrupt requires sessionId."),
    ...(mode ? { mode } : {}),
  };
}

function parseAgentChatStopTaskArgs(value: Record<string, unknown>): AgentChatStopTaskArgs {
  return {
    sessionId: requireString(value.sessionId, "chat.stopTask requires sessionId."),
    taskId: requireString(value.taskId, "chat.stopTask requires taskId."),
  };
}

function parseAgentChatRestoreCancelledQueueArgs(value: Record<string, unknown>): AgentChatRestoreCancelledQueueArgs {
  return {
    sessionId: requireString(value.sessionId, "chat.restoreCancelledQueue requires sessionId."),
    recoveryId: requireString(value.recoveryId, "chat.restoreCancelledQueue requires recoveryId."),
  };
}

function parseAgentChatRecoverCodexTurnArgs(value: Record<string, unknown>): AgentChatRecoverCodexTurnArgs {
  const action = requireString(value.action, "chat.recoverCodexTurn requires action.");
  if (
    action !== "wait"
    && action !== "steer"
    && action !== "interrupt_retry_same_thread"
    && action !== "restart_resume_thread"
  ) {
    throw new Error(`chat.recoverCodexTurn received unsupported action '${action}'.`);
  }
  return {
    sessionId: requireString(value.sessionId, "chat.recoverCodexTurn requires sessionId."),
    turnId: requireString(value.turnId, "chat.recoverCodexTurn requires turnId."),
    action,
  };
}

function parseAgentChatRecoverTurnArgs(value: Record<string, unknown>): AgentChatRecoverTurnArgs {
  const action = requireString(value.action, "chat.recoverTurn requires action.");
  if (!isAgentChatTurnRecoveryAction(action)) {
    throw new Error(`chat.recoverTurn received unsupported action '${action}'.`);
  }
  return {
    sessionId: requireString(value.sessionId, "chat.recoverTurn requires sessionId."),
    turnId: requireString(value.turnId, "chat.recoverTurn requires turnId."),
    action,
  };
}

function parseAgentChatResolveUnprocessedMessageArgs(
  value: Record<string, unknown>,
): AgentChatResolveUnprocessedMessageArgs {
  const action = requireString(
    value.action,
    "chat.resolveUnprocessedMessage requires action.",
  );
  if (action !== "run_next" && action !== "dismiss") {
    throw new Error(`chat.resolveUnprocessedMessage received unsupported action '${action}'.`);
  }
  return {
    sessionId: requireString(
      value.sessionId,
      "chat.resolveUnprocessedMessage requires sessionId.",
    ),
    steerId: requireString(
      value.steerId,
      "chat.resolveUnprocessedMessage requires steerId.",
    ),
    action,
  };
}

function parseAgentChatApproveArgs(value: Record<string, unknown>): AgentChatApproveArgs {
  return {
    sessionId: requireString(value.sessionId, "chat.approve requires sessionId."),
    itemId: requireString(value.itemId, "chat.approve requires itemId."),
    decision: requireString(value.decision, "chat.approve requires decision.") as AgentChatApproveArgs["decision"],
    ...(asTrimmedString(value.responseText) ? { responseText: asTrimmedString(value.responseText)! } : {}),
  };
}

function parseAgentChatRespondToInputArgs(value: Record<string, unknown>): AgentChatRespondToInputArgs {
  const parsed: AgentChatRespondToInputArgs = {
    sessionId: requireString(value.sessionId, "chat.respondToInput requires sessionId."),
    itemId: requireString(value.itemId, "chat.respondToInput requires itemId."),
  };

  if (typeof value.decision === "string" && value.decision.trim().length > 0) {
    parsed.decision = value.decision.trim() as AgentChatRespondToInputArgs["decision"];
  }
  if (isRecord(value.answers)) {
    parsed.answers = Object.fromEntries(
      Object.entries(value.answers).map(([key, entry]) => {
        if (Array.isArray(entry)) {
          return [key, entry.map((item) => String(item))];
        }
        return [key, String(entry)];
      }),
    );
  }
  if (typeof value.responseText === "string" && value.responseText.trim().length > 0) {
    parsed.responseText = value.responseText.trim();
  }
  // A plan handoff creates a brand-new chat, so it is spelled out rather than
  // inferred from a decision: an older host that ignores it still implements
  // the plan in the planning chat, which is the safe answer.
  if (value.planAction === "new_chat") parsed.planAction = "new_chat";
  return parsed;
}

function parseAgentChatUpdateSessionArgs(value: Record<string, unknown>): AgentChatUpdateSessionArgs {
  const parsed: AgentChatUpdateSessionArgs = {
    sessionId: requireString(value.sessionId, "chat.updateSession requires sessionId."),
  };

  if ("title" in value) parsed.title = value.title == null ? null : asTrimmedString(value.title) ?? null;
  if ("modelId" in value) parsed.modelId = value.modelId == null ? undefined : asTrimmedString(value.modelId) as AgentChatUpdateSessionArgs["modelId"];
  if ("presetId" in value) parsed.presetId = value.presetId == null ? null : asTrimmedString(value.presetId) ?? null;
  if ("reasoningEffort" in value) parsed.reasoningEffort = value.reasoningEffort == null ? null : asTrimmedString(value.reasoningEffort) ?? null;
  if ("permissionMode" in value) parsed.permissionMode = value.permissionMode == null ? undefined : asTrimmedString(value.permissionMode) as AgentChatUpdateSessionArgs["permissionMode"];
  if ("interactionMode" in value) parsed.interactionMode = value.interactionMode == null ? null : asTrimmedString(value.interactionMode) as AgentChatUpdateSessionArgs["interactionMode"];
  if ("claudePermissionMode" in value) parsed.claudePermissionMode = value.claudePermissionMode == null ? undefined : asTrimmedString(value.claudePermissionMode) as AgentChatUpdateSessionArgs["claudePermissionMode"];
  if ("codexApprovalPolicy" in value) parsed.codexApprovalPolicy = value.codexApprovalPolicy == null ? undefined : asTrimmedString(value.codexApprovalPolicy) as AgentChatUpdateSessionArgs["codexApprovalPolicy"];
  if ("codexSandbox" in value) parsed.codexSandbox = value.codexSandbox == null ? undefined : asTrimmedString(value.codexSandbox) as AgentChatUpdateSessionArgs["codexSandbox"];
  if ("codexConfigSource" in value) parsed.codexConfigSource = value.codexConfigSource == null ? undefined : asTrimmedString(value.codexConfigSource) as AgentChatUpdateSessionArgs["codexConfigSource"];
  if ("fastMode" in value || "codexFastMode" in value) {
    parsed.fastMode = asOptionalBoolean(value.fastMode) ?? asOptionalBoolean(value.codexFastMode);
  }
  // Fast's tier: "ultrafast", or null for plain Fast. A value this host does
  // not know (a newer client's tier) leaves the stored tier alone rather than
  // downgrading it, as the cross-machine target parser does.
  if (value.fastTier === "ultrafast") parsed.fastTier = "ultrafast";
  else if ("fastTier" in value && value.fastTier === null) parsed.fastTier = null;
  if ("opencodePermissionMode" in value) parsed.opencodePermissionMode = value.opencodePermissionMode == null ? undefined : asTrimmedString(value.opencodePermissionMode) as AgentChatUpdateSessionArgs["opencodePermissionMode"];
  if ("droidPermissionMode" in value) parsed.droidPermissionMode = value.droidPermissionMode == null ? undefined : asTrimmedString(value.droidPermissionMode) as AgentChatUpdateSessionArgs["droidPermissionMode"];
  if ("musePermissionMode" in value) parsed.musePermissionMode = value.musePermissionMode == null ? undefined : asTrimmedString(value.musePermissionMode) as AgentChatUpdateSessionArgs["musePermissionMode"];
  if ("copilotPermissionMode" in value) parsed.copilotPermissionMode = value.copilotPermissionMode == null ? undefined : asTrimmedString(value.copilotPermissionMode) as AgentChatUpdateSessionArgs["copilotPermissionMode"];
  if ("copilotContextTier" in value) parsed.copilotContextTier = value.copilotContextTier == null ? undefined : asTrimmedString(value.copilotContextTier) as AgentChatUpdateSessionArgs["copilotContextTier"];
  // A cleared Auto profile is an explicit null: it returns the chat to SDK routing.
  if ("copilotAutoTier" in value) parsed.copilotAutoTier = value.copilotAutoTier == null ? null : asTrimmedString(value.copilotAutoTier) as AgentChatUpdateSessionArgs["copilotAutoTier"];
  if ("cursorModeId" in value) parsed.cursorModeId = value.cursorModeId == null ? null : asTrimmedString(value.cursorModeId) ?? null;
  if ("cursorConfigValues" in value) {
    parsed.cursorConfigValues = parseCursorConfigValues(value.cursorConfigValues);
  }
  if ("manuallyNamed" in value) parsed.manuallyNamed = value.manuallyNamed === true;
  // Claude session tag (desktop's "Set tag…"). Empty or null clears it.
  if ("tag" in value) parsed.tag = value.tag == null ? null : asTrimmedString(value.tag) ?? null;
  if (value.spawnKind === "subagent" || value.spawnKind === "peer") {
    parsed.spawnKind = value.spawnKind;
  }
  if (value.subagentTakeoverPromptShown === true) {
    parsed.subagentTakeoverPromptShown = true;
  }
  return parsed;
}

function parseAgentChatRegenerateSessionMetadataArgs(
  value: Record<string, unknown>,
): AgentChatRegenerateSessionMetadataArgs {
  const sessionId = requireString(value.sessionId, "chat.regenerateSessionMetadata requires sessionId.");
  if (value.fields === undefined) return { sessionId };
  if (!Array.isArray(value.fields)) {
    throw new Error("chat.regenerateSessionMetadata fields must be an array.");
  }
  const fields = normalizeAgentChatSessionMetadataFields(value.fields);
  if (!fields.length) {
    throw new Error("chat.regenerateSessionMetadata fields must include title, laneName, or statusLine.");
  }
  return { sessionId, fields };
}

function parseAgentChatSetSpawnKindArgs(value: Record<string, unknown>): AgentChatSetSpawnKindArgs {
  const spawnKind = requireString(value.spawnKind, "chat.setSpawnKind requires spawnKind.");
  if (spawnKind !== "subagent" && spawnKind !== "peer") {
    throw new Error("chat.setSpawnKind requires spawnKind to be subagent or peer.");
  }
  return {
    sessionId: requireString(value.sessionId, "chat.setSpawnKind requires sessionId."),
    spawnKind,
  };
}

function parseAgentChatDismissSubagentTakeoverPromptArgs(
  value: Record<string, unknown>,
): AgentChatDismissSubagentTakeoverPromptArgs {
  return {
    sessionId: requireString(value.sessionId, "chat.dismissSubagentTakeoverPrompt requires sessionId."),
  };
}

function parseAgentChatCodexGetGoalArgs(value: Record<string, unknown>): AgentChatCodexGetGoalArgs {
  return {
    sessionId: requireString(value.sessionId, "chat.getCodexGoal requires sessionId."),
  };
}

function parseAgentChatCodexSetGoalArgs(value: Record<string, unknown>): AgentChatCodexSetGoalArgs {
  return {
    sessionId: requireString(value.sessionId, "chat.setCodexGoal requires sessionId."),
    objective: requireString(value.objective, "chat.setCodexGoal requires objective."),
  };
}

function parseAgentChatCodexSetGoalStatusArgs(value: Record<string, unknown>): AgentChatCodexSetGoalStatusArgs {
  const status = requireString(value.status, "chat.setCodexGoalStatus requires status.");
  if (status !== "active" && status !== "paused" && status !== "blocked" && status !== "complete") {
    throw new Error("chat.setCodexGoalStatus requires status to be active, paused, blocked, or complete.");
  }
  return {
    sessionId: requireString(value.sessionId, "chat.setCodexGoalStatus requires sessionId."),
    status,
  };
}

function parseAgentChatCodexClearGoalArgs(value: Record<string, unknown>): AgentChatCodexClearGoalArgs {
  return {
    sessionId: requireString(value.sessionId, "chat.clearCodexGoal requires sessionId."),
  };
}

/** `chat.setGoal` ... `chat.clearGoal`: set and edit carry the objective. */
function parseAgentChatGoalArgs(value: Record<string, unknown>, action: string, needsObjective: boolean): AgentChatGoalArgs {
  return {
    sessionId: requireString(value.sessionId, `${action} requires sessionId.`),
    ...(needsObjective ? { objective: requireString(value.objective, `${action} requires objective.`) } : {}),
  };
}

function parseAgentChatArchiveArgs(value: Record<string, unknown>, action: string): AgentChatArchiveArgs {
  return {
    sessionId: requireString(value.sessionId, `${action} requires sessionId.`),
  };
}

function parseGetTranscriptArgs(value: Record<string, unknown>): {
  sessionId: string;
  limit?: number;
  maxChars?: number;
  cursor?: number;
  cursorKind?: "byte";
} {
  return {
    sessionId: requireString(value.sessionId, "chat.getTranscript requires sessionId."),
    limit: asOptionalNumber(value.limit),
    maxChars: asOptionalNumber(value.maxChars),
    cursor: parseTranscriptCursor(value.cursor),
    ...(value.cursorKind === "byte" ? { cursorKind: "byte" as const } : {}),
  };
}

function parseAgentChatSubagentTranscriptArgs(value: Record<string, unknown>): AgentChatSubagentTranscriptArgs {
  const parsed: AgentChatSubagentTranscriptArgs = {
    sessionId: requireString(value.sessionId, "chat.getSubagentTranscript requires sessionId."),
    agentId: requireString(value.agentId, "chat.getSubagentTranscript requires agentId."),
  };
  const taskId = asTrimmedString(value.taskId);
  const laneId = asTrimmedString(value.laneId);
  const limit = asOptionalNumber(value.limit);
  const offset = asOptionalNumber(value.offset);
  if (taskId) parsed.taskId = taskId;
  if (laneId) parsed.laneId = laneId;
  if (limit !== undefined) parsed.limit = limit;
  if (offset !== undefined) parsed.offset = offset;
  return parsed;
}

function parseAgentChatMainTranscriptArgs(value: Record<string, unknown>): AgentChatMainTranscriptArgs {
  const parsed: AgentChatMainTranscriptArgs = {
    sessionId: requireString(value.sessionId, "chat.getMainTranscript requires sessionId."),
  };
  const limit = asOptionalNumber(value.limit);
  const offset = asOptionalNumber(value.offset);
  if (limit !== undefined) parsed.limit = limit;
  if (offset !== undefined) parsed.offset = offset;
  return parsed;
}

function parseAgentChatSubagentListArgs(value: Record<string, unknown>): AgentChatSubagentListArgs {
  return {
    sessionId: requireString(value.sessionId, "chat.listSubagents requires sessionId."),
  };
}

// Pagination cursor for chat.getTranscript. New hosts use the logical JSONL
// byte offset of the oldest entry returned. Offsets remain stable while the
// append-only transcript grows and avoid parsing the full transcript.
function parseTranscriptCursor(value: unknown): number | undefined {
  const parsed = typeof value === "string" && value.trim().length ? Number(value) : value;
  if (typeof parsed !== "number" || !Number.isFinite(parsed)) return undefined;
  const index = Math.floor(parsed);
  return index >= 0 ? index : undefined;
}

const TRANSCRIPT_PAGE_DEFAULT_LIMIT = 200;
const TRANSCRIPT_PAGE_MAX_LIMIT = 1_000;
const TRANSCRIPT_PAGE_DEFAULT_MAX_CHARS = 600_000;
const TRANSCRIPT_PAGE_MAX_CHARS = 2_000_000;

function boundTranscriptEntriesByChars(
  page: AgentChatTranscriptEntry[],
  maxChars: number,
): { entries: AgentChatTranscriptEntry[]; truncated: boolean } {
  let remainingChars = maxChars;
  let truncated = false;
  const bounded: AgentChatTranscriptEntry[] = [];
  for (let index = page.length - 1; index >= 0; index -= 1) {
    const entry = page[index]!;
    if (remainingChars <= 0) {
      truncated = true;
      break;
    }
    if (entry.text.length <= remainingChars) {
      bounded.push(entry);
      remainingChars -= entry.text.length;
      continue;
    }
    bounded.push({
      ...entry,
      text: remainingChars > 3
        ? `${entry.text.slice(0, remainingChars - 3).trimEnd()}...`
        : entry.text.slice(0, remainingChars),
    });
    truncated = true;
    break;
  }
  bounded.reverse();
  return { entries: bounded, truncated };
}

function parseGitFileActionArgs(value: Record<string, unknown>, action: string): GitFileActionArgs {
  return {
    laneId: requireString(value.laneId, `${action} requires laneId.`),
    path: requireString(value.path, `${action} requires path.`),
  };
}

function parseGitBatchFileActionArgs(value: Record<string, unknown>, action: string): GitBatchFileActionArgs {
  return {
    laneId: requireString(value.laneId, `${action} requires laneId.`),
    paths: requireStringArray(value.paths, `${action} requires paths.`),
  };
}

function parseWriteTextAtomicArgs(value: Record<string, unknown>): WriteTextAtomicArgs {
  if (typeof value.text !== "string") {
    throw new Error("files.writeTextAtomic requires text.");
  }
  return {
    laneId: requireString(value.laneId, "files.writeTextAtomic requires laneId."),
    path: requireString(value.path, "files.writeTextAtomic requires path."),
    text: value.text,
  };
}

function parseGitCommitArgs(value: Record<string, unknown>): GitCommitArgs {
  return {
    laneId: requireString(value.laneId, "git.commit requires laneId."),
    message: requireString(value.message, "git.commit requires message."),
    amend: asOptionalBoolean(value.amend),
  };
}

function parseGitListRecentCommitsArgs(value: Record<string, unknown>): GitListRecentCommitsArgs {
  const skip = asOptionalNumber(value.skip);
  const scope = value.scope === "lanes" || value.scope === "lane" ? value.scope : undefined;
  return {
    laneId: requireString(value.laneId, "git.listRecentCommits requires laneId."),
    limit: asOptionalNumber(value.limit),
    ...(skip != null ? { skip } : {}),
    ...(scope ? { scope } : {}),
    ...(value.includeCoAuthors === true ? { includeCoAuthors: true } : {}),
  };
}

function parseGitListCommitFilesArgs(value: Record<string, unknown>): GitListCommitFilesArgs {
  return {
    laneId: requireString(value.laneId, "git.listCommitFiles requires laneId."),
    commitSha: requireString(value.commitSha, "git.listCommitFiles requires commitSha."),
    ...(value.onlyLaneHistory === true ? { onlyLaneHistory: true } : {}),
  };
}

function parseGitGetCommitMessageArgs(value: Record<string, unknown>): GitGetCommitMessageArgs {
  return {
    laneId: requireString(value.laneId, "git.getCommitMessage requires laneId."),
    commitSha: requireString(value.commitSha, "git.getCommitMessage requires commitSha."),
    ...(value.onlyLaneHistory === true ? { onlyLaneHistory: true } : {}),
  };
}

function parseGitGetCommitArgs(value: Record<string, unknown>): { laneId: string; commitSha: string } {
  return {
    laneId: requireString(value.laneId, "git.getCommit requires laneId."),
    commitSha: requireString(value.commitSha, "git.getCommit requires commitSha."),
  };
}

function parseGitOpenPrForBranchArgs(value: Record<string, unknown>): { laneId: string; branch?: string } {
  const branch = asTrimmedString(value.branch);
  return {
    laneId: requireString(value.laneId, "git.getOpenPrForBranch requires laneId."),
    ...(branch ? { branch } : {}),
  };
}

function parseGitCommitReachabilityArgs(value: Record<string, unknown>): { laneId: string; commitSha: string } {
  return {
    laneId: requireString(value.laneId, "git.isCommitInLaneHistory requires laneId."),
    commitSha: requireString(value.commitSha, "git.isCommitInLaneHistory requires commitSha."),
  };
}

function parseGitGetFileHistoryArgs(value: Record<string, unknown>): GitGetFileHistoryArgs {
  return {
    laneId: requireString(value.laneId, "git.getFileHistory requires laneId."),
    path: requireString(value.path, "git.getFileHistory requires path."),
    limit: asOptionalNumber(value.limit),
  };
}

function parseGitRevertArgs(value: Record<string, unknown>): GitRevertArgs {
  return {
    laneId: requireString(value.laneId, "git.revertCommit requires laneId."),
    commitSha: requireString(value.commitSha, "git.revertCommit requires commitSha."),
  };
}

function parseGitCherryPickArgs(value: Record<string, unknown>): GitCherryPickArgs {
  return {
    laneId: requireString(value.laneId, "git.cherryPickCommit requires laneId."),
    commitSha: requireString(value.commitSha, "git.cherryPickCommit requires commitSha."),
  };
}

function parseGitCreateTagArgs(value: Record<string, unknown>): GitCreateTagArgs {
  return {
    laneId: requireString(value.laneId, "git.createTag requires laneId."),
    commitSha: requireString(value.commitSha, "git.createTag requires commitSha."),
    tagName: requireString(value.tagName, "git.createTag requires tagName."),
    ...(asTrimmedString(value.message) ? { message: asTrimmedString(value.message)! } : {}),
  };
}

function parseGitResetCommitArgs(value: Record<string, unknown>): GitResetCommitArgs {
  const mode = requireString(value.mode, "git.resetToCommit requires mode.");
  if (mode !== "soft" && mode !== "mixed" && mode !== "hard") {
    throw new Error("git.resetToCommit mode must be soft, mixed, or hard.");
  }
  return {
    laneId: requireString(value.laneId, "git.resetToCommit requires laneId."),
    commitSha: requireString(value.commitSha, "git.resetToCommit requires commitSha."),
    mode,
  };
}

function parseGitStashPushArgs(value: Record<string, unknown>): GitStashPushArgs {
  return {
    laneId: requireString(value.laneId, "git.stashPush requires laneId."),
    ...(asTrimmedString(value.message) ? { message: asTrimmedString(value.message)! } : {}),
    includeUntracked: asOptionalBoolean(value.includeUntracked),
  };
}

function parseGitStashRefArgs(value: Record<string, unknown>, action: string): GitStashRefArgs {
  const stashOid = asTrimmedString(value.stashOid);
  const destructive = action === "git.stashPop" || action === "git.stashDrop";
  if (destructive && !stashOid) {
    throw new Error(`${action} requires stashOid.`);
  }
  return {
    laneId: requireString(value.laneId, `${action} requires laneId.`),
    stashRef: requireString(value.stashRef, `${action} requires stashRef.`),
    ...(stashOid ? { stashOid } : {}),
  };
}

function parseGitSyncArgs(value: Record<string, unknown>): GitSyncArgs {
  return {
    laneId: requireString(value.laneId, "git.sync requires laneId."),
    ...(asTrimmedString(value.mode) ? { mode: value.mode as GitSyncArgs["mode"] } : {}),
    ...(asTrimmedString(value.baseRef) ? { baseRef: asTrimmedString(value.baseRef)! } : {}),
  };
}

function normalizeGitPullMode(value: unknown, action: string): GitPullMode | undefined {
  const raw = asTrimmedString(value);
  if (!raw) return undefined;
  const mode = raw === "ff_only" ? "ff-only" : raw;
  if (mode !== "ff-only" && mode !== "rebase" && mode !== "merge") {
    throw new Error(`${action} mode must be ff-only, rebase, or merge.`);
  }
  return mode;
}

function parseGitPullArgs(value: Record<string, unknown>): GitPullArgs {
  const mode = normalizeGitPullMode(value.mode, "git.pull");
  return {
    laneId: requireString(value.laneId, "git.pull requires laneId."),
    ...(mode ? { mode } : {}),
  };
}

function parseGitPushArgs(value: Record<string, unknown>): GitPushArgs {
  return {
    laneId: requireString(value.laneId, "git.push requires laneId."),
    forceWithLease: asOptionalBoolean(value.forceWithLease),
  };
}

function parseGetDiffChangesArgs(value: Record<string, unknown>): GetDiffChangesArgs {
  return {
    laneId: requireString(value.laneId, "git.getChanges requires laneId."),
  };
}

function parseGetFileDiffArgs(value: Record<string, unknown>): GetFileDiffArgs {
  return {
    laneId: requireString(value.laneId, "git.getFile requires laneId."),
    path: requireString(value.path, "git.getFile requires path."),
    mode: requireString(value.mode, "git.getFile requires mode.") as GetFileDiffArgs["mode"],
    ...(asTrimmedString(value.compareRef) ? { compareRef: asTrimmedString(value.compareRef)! } : {}),
    ...(asTrimmedString(value.compareTo) ? { compareTo: value.compareTo as GetFileDiffArgs["compareTo"] } : {}),
    // Only refuses more: a caller that sets it reads less.
    ...(value.refuseIgnored === true ? { refuseIgnored: true } : {}),
  };
}

function parseGetFilePatchArgs(value: Record<string, unknown>): GetFileDiffArgs {
  return {
    laneId: requireString(value.laneId, "git.getFilePatch requires laneId."),
    path: requireString(value.path, "git.getFilePatch requires path."),
    mode: requireString(value.mode, "git.getFilePatch requires mode.") as GetFileDiffArgs["mode"],
    ...(asTrimmedString(value.compareRef) ? { compareRef: asTrimmedString(value.compareRef)! } : {}),
    ...(asTrimmedString(value.compareTo) ? { compareTo: value.compareTo as GetFileDiffArgs["compareTo"] } : {}),
    // Only refuses more: a caller that sets it reads less.
    ...(value.refuseIgnored === true ? { refuseIgnored: true } : {}),
  };
}

function parseGitListBranchesArgs(value: Record<string, unknown>): GitListBranchesArgs {
  return {
    laneId: requireString(value.laneId, "git.listBranches requires laneId."),
  };
}

function parseGitCheckoutBranchArgs(value: Record<string, unknown>): GitCheckoutBranchArgs {
  return {
    laneId: requireString(value.laneId, "git.checkoutBranch requires laneId."),
    branchName: requireString(value.branchName, "git.checkoutBranch requires branchName."),
    ...(asTrimmedString(value.operationId) ? { operationId: asTrimmedString(value.operationId)! } : {}),
    ...(asTrimmedString(value.mode) ? { mode: value.mode as GitCheckoutBranchArgs["mode"] } : {}),
    ...(asTrimmedString(value.startPoint) ? { startPoint: asTrimmedString(value.startPoint)! } : {}),
    ...(asTrimmedString(value.baseRef) ? { baseRef: asTrimmedString(value.baseRef)! } : {}),
    ...(asOptionalBoolean(value.acknowledgeActiveWork) !== undefined
      ? { acknowledgeActiveWork: asOptionalBoolean(value.acknowledgeActiveWork) }
      : {}),
  };
}

function parseConflictLaneArgs(value: Record<string, unknown>, action: string): { laneId: string } {
  return {
    laneId: requireString(value.laneId, `${action} requires laneId.`),
  };
}

function parseLaneIdArgs(value: Record<string, unknown>, action: string): { laneId: string } {
  return parseConflictLaneArgs(value, action);
}

function parseCursorModelSource(value: unknown): "sdk" | "cli" | "all" | null {
  const source = asTrimmedString(value);
  return source === "sdk" || source === "cli" || source === "all" ? source : null;
}

function parseChatModelsArgs(value: Record<string, unknown>): {
  provider: AgentChatProvider;
  activateRuntime?: boolean;
  cursorSource?: "sdk" | "cli" | "all";
} {
  const cursorSource = parseCursorModelSource(value.cursorSource);
  return {
    provider: (asTrimmedString(value.provider) ?? "codex") as AgentChatProvider,
    ...(value.activateRuntime === true ? { activateRuntime: true } : {}),
    ...(cursorSource ? { cursorSource } : {}),
  };
}

/**
 * Providers a remote caller may ask the host to re-enumerate. Typed as the
 * shared union so a provider added there is accepted here too, instead of being
 * silently dropped from the request and leaving the phone's refresh a no-op.
 */
const MODEL_CATALOG_REFRESH_PROVIDERS = new Set<AgentChatModelCatalogRefreshProvider>([
  "opencode",
  "pi",
  "muse",
  "cursor",
  "droid",
  "lmstudio",
  "ollama",
  "qwen",
  "kimi",
  "grok",
  "copilot",
  "devin",
  "antigravity",
]);

function parseChatModelCatalogArgs(value: Record<string, unknown>): AgentChatModelCatalogArgs {
  const mode = asTrimmedString(value.mode) as AgentChatModelCatalogMode | null;
  const refreshProvider = asTrimmedString(value.refreshProvider) as AgentChatModelCatalogRefreshProvider | null;
  const cursorSource = parseCursorModelSource(value.cursorSource);
  return {
    ...(mode === "cached" || mode === "refresh-stale" || mode === "force" ? { mode } : {}),
    ...(refreshProvider && MODEL_CATALOG_REFRESH_PROVIDERS.has(refreshProvider) ? { refreshProvider } : {}),
    ...(cursorSource ? { cursorSource } : {}),
    ...(value.userRefresh === true ? { userRefresh: true } : {}),
  };
}

function requirePrId(value: Record<string, unknown>, action: string): string {
  return requireString(value.prId, `${action} requires prId.`);
}

function parseGithubStackRepo(
  value: Record<string, unknown>,
  action: string,
): GitHubRepoRef | undefined {
  const owner = asTrimmedString(value.repoOwner);
  const name = asTrimmedString(value.repoName);
  if (!owner && !name) return undefined;
  if (!owner || !name) throw new Error(`${action} requires both repoOwner and repoName.`);
  return { owner, name };
}

function requirePositiveIntegerArray(value: unknown, message: string): number[] {
  if (!Array.isArray(value)) throw new Error(message);
  const numbers = value.map((entry) => Number(entry));
  if (numbers.some((entry) => !Number.isInteger(entry) || entry <= 0)) {
    throw new Error(message);
  }
  return numbers;
}

function parseListGithubStacksArgs(
  value: Record<string, unknown>,
  action: string,
): ListGitHubPrStacksArgs {
  const repo = parseGithubStackRepo(value, action);
  return repo ? { repo } : {};
}

function parseCreateGithubStackArgs(value: Record<string, unknown>): CreateGitHubPrStackArgs {
  const repo = parseGithubStackRepo(value, "prs.createGithubStack");
  return {
    ...(repo ? { repo } : {}),
    pullRequests: requirePositiveIntegerArray(
      value.pullRequests,
      "prs.createGithubStack requires positive integer pullRequests.",
    ),
  };
}

function parseAddGithubStackPullRequestsArgs(
  value: Record<string, unknown>,
): AddGitHubPrStackPullRequestsArgs {
  const repo = parseGithubStackRepo(value, "prs.addGithubStackPullRequests");
  const stackNumber = asOptionalNumber(value.stackNumber);
  if (stackNumber == null || !Number.isInteger(stackNumber) || stackNumber <= 0) {
    throw new Error("prs.addGithubStackPullRequests requires a positive integer stackNumber.");
  }
  return {
    ...(repo ? { repo } : {}),
    stackNumber,
    pullRequests: requirePositiveIntegerArray(
      value.pullRequests,
      "prs.addGithubStackPullRequests requires positive integer pullRequests.",
    ),
  };
}

function parseUnstackGithubStackArgs(
  value: Record<string, unknown>,
): UnstackGitHubPrStackArgs {
  const repo = parseGithubStackRepo(value, "prs.unstackGithubStack");
  const stackNumber = asOptionalNumber(value.stackNumber);
  if (stackNumber == null || !Number.isInteger(stackNumber) || stackNumber <= 0) {
    throw new Error("prs.unstackGithubStack requires a positive integer stackNumber.");
  }
  return {
    ...(repo ? { repo } : {}),
    stackNumber,
  };
}

function parseLinkPrChatSessionArgs(value: Record<string, unknown>): LinkPrChatSessionArgs {
  return {
    prId: requireString(value.prId, "prs.linkChatSession requires prId."),
    sessionId: requireString(value.sessionId, "prs.linkChatSession requires sessionId."),
    ...(value.allowCrossLane === true ? { allowCrossLane: true } : {}),
  };
}

function parseLinkPrChatStackArgs(value: Record<string, unknown>): LinkPrChatStackArgs {
  const stackNumber = asOptionalNumber(value.stackNumber);
  if (stackNumber == null || !Number.isInteger(stackNumber) || stackNumber <= 0) {
    throw new Error("prs.linkChatStack requires a positive integer stackNumber.");
  }
  return {
    sessionId: requireString(value.sessionId, "prs.linkChatStack requires sessionId."),
    stackNumber,
    ...(asTrimmedString(value.prId) ? { prId: asTrimmedString(value.prId) } : {}),
  };
}

function parseUnlinkPrChatSessionArgs(value: Record<string, unknown>): UnlinkPrChatSessionArgs {
  return {
    prId: requireString(value.prId, "prs.unlinkChatSession requires prId."),
    sessionId: requireString(value.sessionId, "prs.unlinkChatSession requires sessionId."),
    ...(value.dismiss === false ? { dismiss: false } : {}),
  };
}

function parseSetPrChatWatchArgs(value: Record<string, unknown>): SetPrChatWatchArgs {
  return {
    prId: requireString(value.prId, "prs.setChatWatch requires prId."),
    sessionId: requireString(value.sessionId, "prs.setChatWatch requires sessionId."),
    mode: parsePrWatchMode(value.mode),
  };
}

function parseGetPrChatWatchArgs(value: Record<string, unknown>): GetPrChatWatchArgs {
  const sessionId = asTrimmedString(value.sessionId);
  const prId = asTrimmedString(value.prId);
  return {
    ...(sessionId ? { sessionId } : {}),
    ...(prId ? { prId } : {}),
  };
}

function parseListPrChatSessionsArgs(value: Record<string, unknown>): ListPrChatSessionsArgs {
  return {
    prId: requireString(value.prId, "prs.listChatSessionsForPr requires prId."),
  };
}

function parseCreatePrArgs(value: Record<string, unknown>): CreatePrFromLaneArgs {
  const laneId = asTrimmedString(value.laneId);
  const title = asTrimmedString(value.title);
  const body = typeof value.body === "string" ? value.body : "";
  if (!laneId || !title) throw new Error("prs.createFromLane requires laneId and title.");
  const strategy: CreatePrFromLaneArgs["strategy"] =
    normalizePrCreationStrategy(asTrimmedString(value.strategy)) ?? undefined;
  const sessionId = asTrimmedString(value.sessionId);
  return {
    laneId,
    ...(sessionId ? { sessionId } : {}),
    title,
    body,
    draft: value.draft === true,
    ...(asTrimmedString(value.baseBranch) ? { baseBranch: asTrimmedString(value.baseBranch)! } : {}),
    ...(asStringArray(value.labels).length ? { labels: asStringArray(value.labels) } : {}),
    ...(asStringArray(value.reviewers).length ? { reviewers: asStringArray(value.reviewers) } : {}),
    ...(typeof value.allowDirtyWorktree === "boolean" ? { allowDirtyWorktree: value.allowDirtyWorktree } : {}),
    ...(typeof value.closeLinearIssueOnMerge === "boolean" ? { closeLinearIssueOnMerge: value.closeLinearIssueOnMerge } : {}),
    ...(typeof value.includeAdeLink === "boolean" ? { includeAdeLink: value.includeAdeLink } : {}),
    ...(strategy ? { strategy } : {}),
    ...(value.source === "agent" || value.source === "human" ? { source: value.source } : {}),
  };
}

function parseLinkPrToLaneArgs(value: Record<string, unknown>): LinkPrToLaneArgs {
  const sessionId = asTrimmedString(value.sessionId);
  return {
    laneId: requireString(value.laneId, "prs.linkToLane requires laneId."),
    prUrlOrNumber: requireString(value.prUrlOrNumber, "prs.linkToLane requires prUrlOrNumber."),
    ...(sessionId ? { sessionId } : {}),
  };
}

function parseCreateLaneFromPrBranchArgs(value: Record<string, unknown>): CreateLaneFromPrBranchArgs {
  const repoOwner = requireString(value.repoOwner, "prs.createLaneFromPrBranch requires repoOwner.");
  const repoName = requireString(value.repoName, "prs.createLaneFromPrBranch requires repoName.");
  const githubPrNumber = asOptionalNumber(value.githubPrNumber);
  if (githubPrNumber == null || !Number.isInteger(githubPrNumber) || githubPrNumber <= 0) {
    throw new Error("prs.createLaneFromPrBranch requires a positive integer githubPrNumber.");
  }
  // Optional user-chosen lane name. The service falls back to the PR title when
  // it is absent, so forwarding it here is what keeps the hosted-web/mobile
  // surfaces from silently ignoring a rename typed in the desktop dialog.
  const laneName = asTrimmedString(value.laneName);
  return {
    repoOwner,
    repoName,
    githubPrNumber,
    ...(laneName ? { laneName } : {}),
  };
}

function parseLandPrArgs(value: Record<string, unknown>): LandPrArgs {
  const prId = requirePrId(value, "prs.land");
  const method = asTrimmedString(value.method) as LandPrArgs["method"];
  if (!method || !["merge", "squash", "rebase"].includes(method)) {
    throw new Error("prs.land requires method to be merge, squash, or rebase.");
  }
  const bypassRules = asOptionalBoolean(value.bypassRules);
  const archiveLane = asOptionalBoolean(value.archiveLane);
  // Opt-in and destructive: without this pass-through a remote caller asking to
  // delete the head branch would silently get a merge that keeps it.
  const deleteRemoteBranch = asOptionalBoolean(value.deleteRemoteBranch);
  // Optional pass-through so the mobile/remote merge surface can drive the same
  // bypass + editable commit-message flow as desktop (commit message ignored by
  // the `rebase` method downstream). Strings are trimmed; blanks are dropped.
  const commitTitle = asTrimmedString(value.commitTitle);
  const commitBody = asTrimmedString(value.commitBody);
  const expectedHeadSha = asTrimmedString(value.expectedHeadSha);
  return {
    prId,
    method,
    ...(bypassRules !== undefined ? { bypassRules } : {}),
    ...(archiveLane !== undefined ? { archiveLane } : {}),
    ...(deleteRemoteBranch !== undefined ? { deleteRemoteBranch } : {}),
    ...(commitTitle ? { commitTitle } : {}),
    ...(commitBody ? { commitBody } : {}),
    ...(expectedHeadSha ? { expectedHeadSha } : {}),
  };
}

function parseUpdateBranchArgs(value: Record<string, unknown>): UpdateBranchArgs {
  const prId = requirePrId(value, "prs.updateBranch");
  const strategy = asTrimmedString(value.strategy) as UpdateBranchArgs["strategy"];
  if (!strategy || !["merge", "rebase"].includes(strategy)) {
    throw new Error("prs.updateBranch requires strategy to be merge or rebase.");
  }
  const expectedHeadSha = asTrimmedString(value.expectedHeadSha);
  return {
    prId,
    strategy,
    ...(expectedHeadSha ? { expectedHeadSha } : {}),
  };
}

function parseClosePrArgs(value: Record<string, unknown>): ClosePrArgs {
  return {
    prId: requirePrId(value, "prs.close"),
    ...(typeof value.comment === "string" ? { comment: value.comment } : {}),
  };
}

function parseReopenPrArgs(value: Record<string, unknown>): ReopenPrArgs {
  return {
    prId: requirePrId(value, "prs.reopen"),
  };
}

function parseSetPrDraftArgs(value: Record<string, unknown>): SetPrDraftArgs {
  if (typeof value.draft !== "boolean") throw new Error("prs.setDraft requires draft: boolean.");
  return { prId: requirePrId(value, "prs.setDraft"), draft: value.draft };
}

function parseSetPrAutoMergeArgs(value: Record<string, unknown>): SetPrAutoMergeArgs {
  if (typeof value.enabled !== "boolean") throw new Error("prs.setAutoMerge requires enabled: boolean.");
  const method = value.method;
  if (method != null && method !== "merge" && method !== "squash" && method !== "rebase") {
    throw new Error("prs.setAutoMerge method must be merge, squash, or rebase.");
  }
  return {
    prId: requirePrId(value, "prs.setAutoMerge"),
    enabled: value.enabled,
    ...(method ? { method } : {}),
  };
}

/** The repo a PR writing helper names; neither means the project's own repo. */
function prRepoArgs(value: Record<string, unknown>): { repoOwner?: string; repoName?: string } {
  const repoOwner = asTrimmedString(value.repoOwner);
  const repoName = asTrimmedString(value.repoName);
  return repoOwner && repoName ? { repoOwner, repoName } : {};
}

function parseRequestReviewersArgs(value: Record<string, unknown>): RequestPrReviewersArgs {
  const prId = requirePrId(value, "prs.requestReviewers");
  const reviewers = asStringArray(value.reviewers);
  const teamReviewers = asStringArray(value.teamReviewers);
  if (reviewers.length === 0 && teamReviewers.length === 0) {
    throw new Error("prs.requestReviewers requires at least one reviewer or team reviewer.");
  }
  return {
    prId,
    ...(reviewers.length ? { reviewers } : {}),
    ...(teamReviewers.length ? { teamReviewers } : {}),
  };
}

function parseRerunPrChecksArgs(value: Record<string, unknown>): RerunPrChecksArgs {
  const parseIds = (key: "actionJobIds" | "checkRunIds"): number[] | undefined => {
    const candidate = value[key];
    if (candidate == null) return undefined;
    if (!Array.isArray(candidate)) {
      throw new Error(`prs.rerunChecks requires ${key} to be an array of numbers when provided.`);
    }
    return candidate.map((entry) => {
      if (typeof entry !== "number" || !Number.isSafeInteger(entry) || entry <= 0) {
        throw new Error(`prs.rerunChecks requires ${key} to be an array of numbers when provided.`);
      }
      return entry;
    });
  };
  const actionJobIds = parseIds("actionJobIds");
  const checkRunIds = parseIds("checkRunIds");
  return {
    prId: requirePrId(value, "prs.rerunChecks"),
    ...(actionJobIds?.length ? { actionJobIds } : {}),
    ...(checkRunIds?.length ? { checkRunIds } : {}),
  };
}

function parseAddPrCommentArgs(value: Record<string, unknown>): AddPrCommentArgs {
  return {
    prId: requirePrId(value, "prs.addComment"),
    body: requireString(value.body, "prs.addComment requires body."),
    ...(asTrimmedString(value.inReplyToCommentId) ? { inReplyToCommentId: asTrimmedString(value.inReplyToCommentId)! } : {}),
  };
}

function parseUpdatePrTitleArgs(value: Record<string, unknown>): UpdatePrTitleArgs {
  return {
    prId: requirePrId(value, "prs.updateTitle"),
    title: requireString(value.title, "prs.updateTitle requires title."),
  };
}

function parseUpdatePrBodyArgs(value: Record<string, unknown>): UpdatePrBodyArgs {
  return {
    prId: requirePrId(value, "prs.updateBody"),
    body: typeof value.body === "string" ? value.body : "",
  };
}

function parseUpdatePrCommentArgs(value: Record<string, unknown>): UpdatePrCommentArgs {
  const body = typeof value.body === "string" ? value.body.trim() : "";
  if (!body) throw new Error("prs.updateComment requires a non-empty body.");
  const source = value.source === "review" ? "review" : "issue";
  return {
    prId: requirePrId(value, "prs.updateComment"),
    commentId: requireString(value.commentId, "prs.updateComment requires commentId."),
    body,
    source,
  };
}

function parseSetPrLabelsArgs(value: Record<string, unknown>): SetPrLabelsArgs {
  return {
    prId: requirePrId(value, "prs.setLabels"),
    labels: asStringArray(value.labels),
  };
}

function parseSubmitPrReviewArgs(value: Record<string, unknown>): SubmitPrReviewArgs {
  const event = asTrimmedString(value.event);
  if (event !== "APPROVE" && event !== "REQUEST_CHANGES" && event !== "COMMENT") {
    throw new Error("prs.submitReview requires event to be APPROVE, REQUEST_CHANGES, or COMMENT.");
  }
  return {
    prId: requirePrId(value, "prs.submitReview"),
    event,
    ...(typeof value.body === "string" ? { body: value.body } : {}),
  };
}

function parseReplyToReviewThreadArgs(value: Record<string, unknown>): ReplyToPrReviewThreadArgs {
  return {
    prId: requirePrId(value, "prs.replyToReviewThread"),
    threadId: requireString(value.threadId, "prs.replyToReviewThread requires threadId."),
    body: requireString(value.body, "prs.replyToReviewThread requires body."),
  };
}

function parseSetReviewThreadResolvedArgs(value: Record<string, unknown>): SetPrReviewThreadResolvedArgs {
  return {
    prId: requirePrId(value, "prs.setReviewThreadResolved"),
    threadId: requireString(value.threadId, "prs.setReviewThreadResolved requires threadId."),
    resolved: value.resolved === true,
  };
}

function parseReactToCommentArgs(value: Record<string, unknown>): ReactToPrCommentArgs {
  const content = asTrimmedString(value.content);
  if (!content) throw new Error("prs.reactToComment requires content.");
  return {
    prId: requirePrId(value, "prs.reactToComment"),
    commentId: requireString(value.commentId, "prs.reactToComment requires commentId."),
    content: content as ReactToPrCommentArgs["content"],
  };
}

/**
 * Strict resolver for identity-pinned sessions (CTO + worker agents). Never
 * slips a foreign lane through via a `lanes[0]` fallback — if no primary lane
 * exists, the caller must error out rather than silently host the identity on
 * a non-primary lane.
 */
async function resolvePrimaryLaneIdOnlyForSync(args: SyncRemoteCommandServiceArgs): Promise<string> {
  await args.laneService.ensurePrimaryLane?.().catch(() => {});
  const lanes = await args.laneService.list({ includeArchived: false, includeStatus: false });
  return lanes.find((lane) => lane.laneType === "primary")?.id ?? "";
}

function resolveLaneWorktreePathForSync(args: SyncRemoteCommandServiceArgs, laneId: string): string | null {
  try {
    const lane = args.laneService.getLaneBaseAndBranch(laneId);
    const trimmed = typeof lane?.worktreePath === "string" ? lane.worktreePath.trim() : "";
    if (trimmed.length) return trimmed;
  } catch {
    // Ignore and let the caller fall back to process/app skill roots.
  }
  return null;
}

async function deleteLaneWithRuntimeCleanup(
  args: SyncRemoteCommandServiceArgs,
  payload: Record<string, unknown>,
): Promise<{ ok: true; savedWork: DeletedLaneSnapshot | null }> {
  const deleteArgs = parseDeleteLaneArgs(payload);
  const teardownEnv = await buildLaneEnvTeardown(
    {
      laneService: args.laneService,
      projectConfigService: args.projectConfigService,
      portAllocationService: args.portAllocationService,
      laneEnvironmentService: args.laneEnvironmentService,
      logger: args.logger,
    },
    deleteArgs.laneId,
    { includeArchived: true },
  );

  const result = await args.laneService.delete(deleteArgs, { teardownEnv });
  args.portAllocationService?.release(deleteArgs.laneId);
  // The phone offers to restore what the delete kept.
  return { ok: true, savedWork: result.savedWork ?? null };
}

/**
 * Deletes a lane only when no chat, CLI or shell ever ran in it (open,
 * ended or archived). A discarded phone start removes the lane it made with
 * this. The check and the delete run here together, so a session that
 * someone starts first keeps the lane.
 */
async function deleteLaneIfUnused(
  args: SyncRemoteCommandServiceArgs,
  payload: Record<string, unknown>,
): Promise<{ deleted: boolean }> {
  const laneId = requireString(payload.laneId, "lanes.deleteIfUnused requires laneId.");
  let laneType: string;
  try {
    laneType = args.laneService.getLaneBaseAndBranch(laneId).laneType;
  } catch {
    return { deleted: false }; // Already gone.
  }
  if (laneType === "primary") return { deleted: false };
  const teardownEnv = await buildLaneEnvTeardown(
    {
      laneService: args.laneService,
      projectConfigService: args.projectConfigService,
      portAllocationService: args.portAllocationService,
      laneEnvironmentService: args.laneEnvironmentService,
      logger: args.logger,
    },
    laneId,
    { includeArchived: true },
  );
  // Synchronous from this read to the delete call: nothing starts between.
  if (args.sessionService.list({ laneId, limit: 1 }).length > 0) return { deleted: false };
  await args.laneService.delete({ laneId }, { teardownEnv });
  args.portAllocationService?.release(laneId);
  return { deleted: true };
}

async function unarchiveLaneWithRuntimeSetup(
  args: SyncRemoteCommandServiceArgs,
  payload: Record<string, unknown>,
): Promise<{ ok: true }> {
  const archiveArgs = parseArchiveLaneArgs(payload, "lanes.unarchive");
  const result = await args.laneService.unarchive(archiveArgs);
  try {
    await restoreUnarchivedLaneRuntime(args, archiveArgs.laneId, {
      worktreeRecreated: result.worktreeRecreated === true,
      onDockerError: (error) => {
        args.logger.warn("sync_remote.lane_env_setup.post_unarchive_docker_failed", {
          laneId: archiveArgs.laneId,
          err: String(error),
        });
      },
    });
  } catch (error) {
    // Keep the established mobile command response stable. The worktree was
    // restored successfully; environment setup can be retried separately.
    args.logger.warn("sync_remote.lane_env_setup.post_unarchive_failed", {
      laneId: archiveArgs.laneId,
      err: String(error),
    });
  }
  return { ok: true };
}

async function resolveChatCreateArgs<T extends AgentChatCreateArgs>(
  service: ReturnType<typeof createAgentChatService>,
  payload: T,
): Promise<T> {
  if (payload.model.trim().length > 0) return payload;
  const available = await service.getAvailableModels({
    provider: payload.provider,
    // Qwen, Kimi and Grok are here for the same reason as OpenCode/Pi: their
    // model rows are gated on a CLI auth pass, and `activateRuntime` refreshes
    // that pass. It does not spawn an agent for them. Copilot reads its models
    // from the SDK, so `activateRuntime` refreshes that read.
    ...(
      payload.provider === "opencode"
      || payload.provider === "pi"
      || payload.provider === "muse"
      || payload.provider === "qwen"
      || payload.provider === "kimi"
      || payload.provider === "grok"
      || payload.provider === "copilot"
      || payload.provider === "devin"
      || payload.provider === "antigravity"
        ? { activateRuntime: true }
        : {}
    ),
  });
  const chosen = available[0];
  if (!chosen) {
    throw new Error(`No configured ${payload.provider} chat model is available on the host.`);
  }
  return {
    ...payload,
    model: chosen.id,
    ...(!payload.modelId && chosen.modelId ? { modelId: chosen.modelId } : {}),
  };
}

function summarizeLaneRuntime(
  laneId: string,
  // Declares every field sessionStatusBucket actually reads. These arrive on the
  // rows from sessionService.list() at runtime; leaving them off the type meant the
  // settled tier looked dead here even though it was being evaluated.
  sessions: Array<{
    laneId: string;
    status: TerminalSessionStatus;
    lastOutputPreview: string | null;
    runtimeState?: TerminalRuntimeState | null;
    settledAt?: string | null;
    settleOverride?: SessionSettleOverride | null;
    attentionRequestedAt?: string | null;
    pendingInputItemId?: string | null;
    attentionSource?: SessionAttentionSource | null;
    lastTurnFailedAt?: string | null;
  }>,
): LaneListSnapshot["runtime"] {
  let runningCount = 0;
  let awaitingInputCount = 0;
  let endedCount = 0;
  let sessionCount = 0;
  for (const session of sessions) {
    if (session.laneId !== laneId) continue;
    sessionCount += 1;
    const bucket = sessionStatusBucket(session);
    if (bucket === "running") runningCount += 1;
    else if (bucket === "awaiting-input") awaitingInputCount += 1;
    else endedCount += 1;
  }
  const bucket = awaitingInputCount > 0
    ? "awaiting-input"
    : runningCount > 0
      ? "running"
      : endedCount > 0
        ? "ended"
        : "none";
  return {
    bucket,
    runningCount,
    awaitingInputCount,
    endedCount,
    sessionCount,
  };
}

async function buildLaneListSnapshots(
  args: SyncRemoteCommandServiceArgs,
  lanes: Awaited<ReturnType<ReturnType<typeof createLaneService>["list"]>>,
  options: ListLanesArgs = {},
): Promise<LaneListSnapshot[]> {
  const [rawSessions, chatSessions, stateSnapshots, batchAssessment] = await Promise.all([
    Promise.resolve(args.sessionService.list({ limit: 500 })),
    args.agentChatService?.listSessions(undefined, { includeAutomation: true }).catch(() => [])
      ?? Promise.resolve([]),
    Promise.resolve(args.laneService.listStateSnapshots()),
    options.includeConflictStatus === false
      ? Promise.resolve(null)
      : args.conflictService?.getBatchAssessment({ lanes }).catch(() => null) ?? Promise.resolve(null),
  ]);
  const chatBySessionId = new Map(chatSessions.map((chat) => [chat.sessionId, chat] as const));
  const sessions = rawSessions.map((session) => {
    const chat = chatBySessionId.get(session.id);
    if (chat) return projectChatOntoSession(session, chat);
    // Only a failed row needs the resting projection: its stored `running`
    // status would otherwise outrank the marker nobody projected away.
    return session.lastTurnFailedAt ? fallbackUnprojectedChatSession(session) : session;
  });

  const stateByLaneId = new Map(stateSnapshots.map((entry) => [entry.laneId, entry] as const));
  const conflictByLaneId = new Map((batchAssessment?.lanes ?? []).map((entry) => [entry.laneId, entry] as const));

  return lanes.map((lane) => ({
    lane: phoneLaneSummary(lane),
    runtime: summarizeLaneRuntime(lane.id, sessions),
    conflictStatus: conflictByLaneId.get(lane.id) ?? null,
    stateSnapshot: stateByLaneId.get(lane.id) ?? null,
    // Deprecated, always false. Shipped iOS builds decode this as a
    // non-optional Bool; dropping the key blanks their lane list. See the
    // field's doc comment in shared/types/lanes.ts.
    adoptableAttached: false,
  }));
}

type LaneDetailRequestArgs = {
  laneId: string;
  ifNoneMatch?: string;
};

function parseLaneDetailRequestArgs(value: Record<string, unknown>): LaneDetailRequestArgs {
  return {
    laneId: requireString(value.laneId, "lanes.getDetail requires laneId."),
    ...(asTrimmedString(value.ifNoneMatch) ? { ifNoneMatch: asTrimmedString(value.ifNoneMatch)! } : {}),
  };
}

async function buildLaneDetailPayload(
  args: SyncRemoteCommandServiceArgs,
  laneId: string,
): Promise<LaneDetailPayload & { stackChain: []; children: [] }> {
  const lane = await args.laneService.getSummary(laneId, { includeStatus: true });
  if (!lane) throw new Error(`Lane not found: ${laneId}`);

  const [
    sessions,
    chatSessions,
    stateSnapshot,
    recentCommits,
    diffChanges,
    stashes,
    syncStatus,
    conflictState,
    conflictStatus,
    overlaps,
    envInitProgress,
  ] = await Promise.all([
    Promise.resolve(args.sessionService.list({ laneId, limit: 200 })),
    args.agentChatService?.listSessions(laneId, { includeAutomation: true }).catch(() => []) ?? Promise.resolve([]),
    Promise.resolve(args.laneService.getStateSnapshot(laneId)),
    args.gitService?.listRecentCommits({ laneId, limit: 20 }) ?? Promise.resolve([]),
    args.diffService?.getChanges(laneId).catch(() => null) ?? Promise.resolve(null),
    args.gitService?.listStashes({ laneId }) ?? Promise.resolve([]),
    args.gitService?.getSyncStatus({ laneId }).catch(() => null) ?? Promise.resolve(null),
    args.gitService?.getConflictState({ laneId }).catch(() => null) ?? Promise.resolve(null),
    args.conflictService?.getLaneStatus({ laneId }).catch(() => null) ?? Promise.resolve(null),
    args.conflictService?.listOverlaps({ laneId }).catch(() => []) ?? Promise.resolve([]),
    Promise.resolve(args.laneEnvironmentService?.getProgress(laneId) ?? null),
  ]);

  return {
    lane: phoneLaneSummary(lane),
    runtime: summarizeLaneRuntime(
      laneId,
      sessions.map((session) => {
        const chat = chatSessions.find((candidate) => candidate.sessionId === session.id);
        if (chat) return projectChatOntoSession(session, chat);
        return session.lastTurnFailedAt ? fallbackUnprojectedChatSession(session) : session;
      }),
    ),
    // Older phone builds decode these as required.
    stackChain: [],
    children: [],
    stateSnapshot: stateSnapshot as LaneStateSnapshotSummary | null,
    conflictStatus,
    overlaps,
    syncStatus,
    conflictState,
    recentCommits,
    diffChanges,
    stashes,
    envInitProgress,
    sessions,
    chatSessions,
  };
}

type RemoteCommandRegistrationPolicy = SyncRemoteCommandPolicy & {
  observesAbort?: boolean;
  /**
   * How long the sync host lets this command run before a read gets an error
   * reply (a write keeps running to its real outcome). Host-side only, never
   * on the wire. Unset: the host's message budget (60 s). Set it for a read
   * whose clients wait longer, at or above the read's own inner bound and
   * under every client's wait (`syncHostService.ts` `handleCommandEnvelope`).
   */
  budgetMs?: number;
};

type RemoteCommandRegistrar = (
  action: SyncRemoteCommandAction,
  policy: RemoteCommandRegistrationPolicy,
  handler: (
    payload: Record<string, unknown>,
    context: SyncRemoteCommandExecutionContext,
  ) => Promise<unknown>,
  scope?: SyncRemoteCommandDescriptor["scope"],
) => void;

type RemoteCommandRegistrationDeps = {
  args: SyncRemoteCommandServiceArgs;
  register: RemoteCommandRegistrar;
};

function registerProxyRemoteCommands({ args, register }: RemoteCommandRegistrationDeps): void {
  register("proxy.status", { viewerAllowed: true }, async () => {
    const proxyService = args.getProxyService?.();
    if (!proxyService) throw new Error("Subscription proxy is not available in this runtime.");
    return proxyService.status();
  }, "runtime");
}

/**
 * The project's search index, read only, for the web palette (the same calls
 * as the `search` action domain). A remote caller never sets `callerScope`,
 * as at the RPC edge. The query text is not logged: it can hold chat text.
 */
function registerSearchRemoteCommands({ args, register }: RemoteCommandRegistrationDeps): void {
  register("search.query", { viewerAllowed: true }, async (payload) => {
    const searchService = args.getSearchService?.();
    if (!searchService) throw new Error("Search is not available in this runtime.");
    const { callerScope: _callerScope, ...query } = (payload ?? {}) as SearchQueryArgs;
    if (typeof query.query !== "string") throw new Error("search.query requires query.");
    return searchService.query(query);
  });
  register("search.indexStatus", { viewerAllowed: true }, async () => args.getSearchService?.()?.indexStatus() ?? null);
}

function registerLaneRemoteCommands({ args, register }: RemoteCommandRegistrationDeps): void {
  /**
   * Run a new lane's setup without holding the reply: the default lane
   * template, else the project's lane environment config. Progress reaches
   * every client through the lane env events; a failure is logged, and the
   * lane stays (Settings or `lanes.applyTemplate` can run it again).
   */
  const startDefaultLaneSetup = (laneId: string): void => {
    if (!args.laneEnvironmentService || !args.projectConfigService) return;
    void runDefaultLaneEnvironmentSetup(
      {
        laneService: args.laneService,
        projectConfigService: args.projectConfigService,
        portAllocationService: args.portAllocationService,
        laneEnvironmentService: args.laneEnvironmentService,
        laneTemplateService: args.laneTemplateService ?? null,
      },
      laneId,
    ).catch((error: unknown) => {
      args.logger.warn("sync.lane_default_setup_failed", {
        laneId,
        templateId: args.laneTemplateService?.getDefaultTemplateId() ?? null,
        error: error instanceof Error ? error.message : String(error),
      });
    });
  };
  // The raw payload goes straight to the chat service, which decodes it,
  // imports the lane, and starts setup on a lane it created, so every
  // transport (this command, run_ade_action) gets the same import.
  register("chat.importCrossMachineHandoffLane", { viewerAllowed: true, queueable: false }, async (payload) =>
    requireService(args.agentChatService, "Agent chat service not available.").importCrossMachineHandoffLane(payload));
  register("lanes.list", { viewerAllowed: true }, async (payload) =>
    (await args.laneService.list(parseListLanesArgs(payload))).map(phoneLaneSummary));
  register("lanes.listDeleteProgress", { viewerAllowed: true }, async () => args.laneService.listDeleteProgress());
  register("lanes.getBranchDrift", { viewerAllowed: true }, async (payload) =>
    args.laneService.getBranchDrift({
      laneId: requireString(payload.laneId, "lanes.getBranchDrift requires laneId."),
    }));
  register("lanes.resolveBranchDrift", { viewerAllowed: true, queueable: true }, async (payload) => {
    const expectedHeadBranchRef = asTrimmedString(payload.expectedHeadBranchRef);
    return args.laneService.resolveBranchDrift({
      laneId: requireString(payload.laneId, "lanes.resolveBranchDrift requires laneId."),
      resolution: parseRemoteBranchDriftResolution(payload.resolution, "lanes.resolveBranchDrift"),
      ...(expectedHeadBranchRef ? { expectedHeadBranchRef } : {}),
      ...(payload.acknowledgeActiveWork === true ? { acknowledgeActiveWork: true } : {}),
    });
  });
  register("lanes.refreshSnapshots", { viewerAllowed: true }, async (payload) => {
    const listArgs = parseListLanesArgs(payload);
    // `allowCachedStatus` (newer phones): lane rows are read fresh, but each
    // lane's git status may be its last computed one (at most 5 min old); the
    // answer then says `revalidating`, and the phone asks again with
    // `awaitRevalidation` for the brain's exact re-check. Brains without the
    // options answer exactly, as before.
    const refreshArgs: ListLanesArgs & { statusMaxAgeMs?: number; awaitRevalidation?: boolean } = {
      ...listArgs,
      ...(payload.allowCachedStatus === true ? { statusMaxAgeMs: LANE_CACHED_STATUS_MAX_AGE_MS } : {}),
      ...(payload.awaitRevalidation === true ? { awaitRevalidation: true } : {}),
    };
    const refreshed = await args.laneService.refreshSnapshots(refreshArgs) as Awaited<ReturnType<typeof args.laneService.refreshSnapshots>> & {
      statusAsOf?: string;
      revalidating?: boolean;
    };
    const { statusAsOf, revalidating, ...exact } = refreshed;
    const response = {
      ...exact,
      lanes: refreshed.lanes.map(phoneLaneSummary),
      snapshots: await buildLaneListSnapshots(args, refreshed.lanes, listArgs),
    };
    const ifNoneMatch = asTrimmedString(payload.ifNoneMatch);
    const reply = respondWithSignature(response, ifNoneMatch, {
      refreshedCount: 0,
      lanes: [],
      snapshots: null,
    }, args.getLanePresenceStamp?.() ?? "");
    // Outside the signature: a cached answer and its exact twin hash the same
    // when nothing changed, and a "not modified" first answer still tells the
    // phone a re-check follows.
    const freshness = revalidating === true ? { revalidating: true as const, ...(statusAsOf ? { statusAsOf } : {}) } : {};
    if (reply.notModified) return { ...reply, ...freshness };
    rememberLaneSnapshotList(reply.signature, response.lanes, response.snapshots);
    // `acceptDelta` with ifNoneMatch naming a remembered answer: only the lanes
    // and snapshots whose fields changed, and the ids of the ones removed.
    const delta = payload.acceptDelta === true && ifNoneMatch
      ? laneSnapshotListDelta(ifNoneMatch, response.lanes, response.snapshots)
      : null;
    if (delta) {
      return { refreshedCount: response.refreshedCount, signature: reply.signature, notModified: false, delta, ...freshness };
    }
    return { ...reply, ...freshness };
  });
  register("lanes.getDetail", { viewerAllowed: true }, async (payload) => {
    const detailArgs = parseLaneDetailRequestArgs(payload);
    const response = await buildLaneDetailPayload(args, detailArgs.laneId);
    return respondWithSignature(response, detailArgs.ifNoneMatch, {}, args.getLanePresenceStamp?.() ?? "");
  });
  register("lanes.create", { viewerAllowed: true, queueable: true }, async (payload) => {
    // No `start`: the lane service uses the project's new-lane defaults, the
    // same ones the desktop dialog and `ade lanes create` start from.
    const lane = await args.laneService.create(parseCreateLaneArgs(payload));
    // `setup: "default"`: a phone path with no setup step of its own (a chat
    // in a new lane) asks the host to set the lane up the way the desktop's
    // Work tab does, in the background. New lanes get packages only this way.
    if (payload.setup === "default") startDefaultLaneSetup(lane.id);
    return phoneLaneSummary(lane);
  });
  // Background lane naming for mobile auto-create. Deliberately NOT queueable:
  // when the phone is offline we want the call to fail fast so the client uses
  // its deterministic fallback name, never a stale queued suggestion. The naming
  // job (suggestLaneNameFromPrompt) already honors the host `titleGenerationEnabled`
  // setting and clamps the name; any null service / error here falls back to the
  // same deterministic name the client would have used on its own.
  register("lanes.suggestName", { viewerAllowed: true }, async (payload) => {
    const parsed = parseSuggestLaneNameArgs(payload);
    // Last-resort fallback: prefer the client's own deterministic name (so the
    // mobile fallback matches exactly what it used before this feature), then
    // derive one from the prompt if the client supplied none.
    const fallback = () => {
      const provided = parsed.fallbackName?.trim();
      return provided && provided.length ? provided : deriveDeterministicLaneNameFromPrompt(parsed.prompt);
    };
    if (!args.agentChatService) {
      const name = fallback();
      args.logger.warn("sync.lanes_suggest_name_service_unavailable", {
        laneId: parsed.laneId,
        modelId: parsed.modelId,
        fallbackName: name,
      });
      return { name };
    }
    try {
      const generated = typeof args.agentChatService.generateAutoLaneIdentity === "function"
        ? await args.agentChatService.generateAutoLaneIdentity(parsed)
        : { laneTitle: await args.agentChatService.suggestLaneNameFromPrompt(parsed) };
      const hostApplied = "laneRenameOutcome" in generated;
      const trimmed = generated.laneTitle.trim();
      if (!trimmed.length) {
        const fallbackName = fallback();
        args.logger.warn("sync.lanes_suggest_name_empty_result", {
          laneId: parsed.laneId,
          modelId: parsed.modelId,
          fallbackName,
        });
        return { name: fallbackName, hostApplied };
      }
      if (trimmed === fallback()) {
        args.logger.info("sync.lanes_suggest_name_kept_fallback", {
          laneId: parsed.laneId,
          modelId: parsed.modelId,
          fallbackName: trimmed,
        });
        return { name: trimmed, hostApplied };
      }
      args.logger.info("sync.lanes_suggest_name_succeeded", {
        laneId: parsed.laneId,
        modelId: parsed.modelId,
        name: trimmed,
      });
      return { name: trimmed, hostApplied };
    } catch (error) {
      const fallbackName = fallback();
      args.logger.warn("sync.lanes_suggest_name_failed", {
        laneId: parsed.laneId,
        modelId: parsed.modelId,
        fallbackName,
        error: error instanceof Error ? error.message : String(error),
      });
      return { name: fallbackName };
    }
  });
  register("lanes.importBranch", { viewerAllowed: true, queueable: true }, async (payload) =>
    phoneLaneSummary(await args.laneService.importBranch({ ...parseImportBranchArgs(payload), createdBy: { kind: "person" } })));
  register("lanes.previewBranchSwitch", { viewerAllowed: true }, async (payload) =>
    args.laneService.previewBranchSwitch(parseGitCheckoutBranchArgs(payload)));
  // Every git worktree is now a lane the moment it exists, so there is nothing
  // left to select, attach, or adopt. These three stay REGISTERED (and so keep
  // appearing in hello_ok.features.commandRouting.actions) because they are in
  // MOBILE_SYNC_REQUIRED_REMOTE_COMMAND_ACTIONS: dropping them would flip an
  // otherwise healthy host into "limited" mode for every phone, new or old.
  // Instead the list returns empty — an older phone's attach sheet renders its
  // own "nothing to add" state — and the two mutations fail with a message the
  // phone surfaces verbatim.
  register("lanes.listUnregisteredWorktrees", { viewerAllowed: true }, async () => []);
  register("lanes.attach", { viewerAllowed: true, queueable: true }, async () => {
    throw new Error("Attaching worktrees is no longer supported — every git worktree in the project already appears as a lane.");
  });
  register("lanes.adoptAttached", { viewerAllowed: true, queueable: true }, async () => {
    throw new Error("Adopting attached lanes is no longer supported — every git worktree in the project is managed as a lane.");
  });
  register("lanes.rename", { viewerAllowed: true, queueable: true }, async (payload) => {
    args.laneService.rename(parseRenameLaneArgs(payload));
    return { ok: true };
  });
  register("lanes.renameBranch", { viewerAllowed: true }, async (payload) => {
    const branchName = asTrimmedString(payload.branchName);
    return args.laneService.renameBranch({
      laneId: requireString(payload.laneId, "lanes.renameBranch requires laneId."),
      ...(branchName ? { branchName } : {}),
      ...(payload.dryRun === true ? { dryRun: true } : {}),
    });
  });
  register("lanes.checkBranchName", { viewerAllowed: true }, async (payload) =>
    args.laneService.checkBranchName({
      name: requireString(payload.name, "lanes.checkBranchName requires name."),
    }));
  register("lanes.updateAppearance", { viewerAllowed: true, queueable: true }, async (payload) => {
    args.laneService.updateAppearance(parseUpdateLaneAppearanceArgs(payload));
    return { ok: true };
  });
  register("lanes.archive", { viewerAllowed: true, queueable: true }, async (payload) => {
    // Docker teardown runs inside `laneService.archive` via the late-bound
    // env-teardown hook, so every archive path gets it, not just this one.
    await args.laneService.archive(parseArchiveLaneArgs(payload, "lanes.archive"));
    return { ok: true };
  });
  register("lanes.unarchive", { viewerAllowed: true, queueable: true }, async (payload) =>
    unarchiveLaneWithRuntimeSetup(args, payload));
  register("lanes.delete", { viewerAllowed: true, queueable: true }, async (payload) =>
    deleteLaneWithRuntimeCleanup(args, payload));
  // Never queued: a delete sent later could find a session started meanwhile
  // gone. An older host refuses the unknown action and keeps the lane.
  register("lanes.deleteIfUnused", { viewerAllowed: true }, async (payload) =>
    deleteLaneIfUnused(args, payload));
  // Deleted lanes whose unsaved work a delete kept (Recently deleted).
  register("lanes.listDeleted", { viewerAllowed: true }, async () => args.laneService.listDeletedLanes());
  register("lanes.restoreDeleted", { viewerAllowed: true }, async (payload) =>
    args.laneService.restoreDeletedLane({ id: requireString(payload.id, "lanes.restoreDeleted requires id.") }));
  register("lanes.removeDeleted", { viewerAllowed: true }, async (payload) =>
    args.laneService.removeDeletedLane({ id: requireString(payload.id, "lanes.removeDeleted requires id.") }));
  // A stop is only worth anything now, so neither is queued.
  register("lanes.cancelDelete", { viewerAllowed: true }, async (payload) =>
    args.laneService.cancelDelete(requireString(payload.laneId, "lanes.cancelDelete requires laneId.")));
  register("lanes.cancelGitWrite", { viewerAllowed: true }, async (payload) =>
    args.laneService.cancelGitWrite({
      operationId: requireString(payload.operationId, "lanes.cancelGitWrite requires operationId."),
    }));
  register("lanes.deleteLeftoverWorktree", { viewerAllowed: true, queueable: true }, async (payload) =>
    args.laneService.deleteLeftoverWorktree(
      requireString(payload.laneId, "lanes.deleteLeftoverWorktree requires laneId."),
    ));
  register("lanes.attachGitHubIssueToSession", { viewerAllowed: true, queueable: true }, async (payload) =>
    args.laneService.attachGitHubIssueToSession(parseAttachGitHubIssueToSessionArgs(payload)));
  register("lanes.attachLinearIssueToSession", { viewerAllowed: true, queueable: true }, async (payload) =>
    args.laneService.attachLinearIssueToSession(parseAttachLinearIssueToSessionArgs(payload)));
  register("lanes.detachGitHubIssueFromSession", { viewerAllowed: true, queueable: true }, async (payload) =>
    args.laneService.detachGitHubIssueFromSession(parseDetachGitHubIssueFromSessionArgs(payload)));
  register("lanes.listGitHubIssuesForSession", { viewerAllowed: true }, async (payload) =>
    args.laneService.listGitHubIssuesForSession({
      chatSessionId: requireString(
        payload.chatSessionId,
        "lanes.listGitHubIssuesForSession requires chatSessionId.",
      ),
    }));
  register("lanes.listGitHubIssuesForLaneSessions", { viewerAllowed: true }, async (payload) =>
    args.laneService.listGitHubIssuesForLaneSessions({
      laneId: requireString(payload.laneId, "lanes.listGitHubIssuesForLaneSessions requires laneId."),
    }));
  register("lanes.attachJiraIssueToSession", { viewerAllowed: true, queueable: true }, async (payload) =>
    args.laneService.attachJiraIssueToSession(parseAttachJiraIssueToSessionArgs(payload)));
  register("lanes.detachJiraIssueFromSession", { viewerAllowed: true, queueable: true }, async (payload) =>
    args.laneService.detachJiraIssueFromSession(parseDetachJiraIssueFromSessionArgs(payload)));
  register("lanes.listJiraIssuesForSession", { viewerAllowed: true }, async (payload) =>
    args.laneService.listJiraIssuesForSession({
      chatSessionId: requireString(
        payload.chatSessionId,
        "lanes.listJiraIssuesForSession requires chatSessionId.",
      ),
    }));
  register("lanes.listJiraIssuesForLaneSessions", { viewerAllowed: true }, async (payload) =>
    args.laneService.listJiraIssuesForLaneSessions({
      laneId: requireString(payload.laneId, "lanes.listJiraIssuesForLaneSessions requires laneId."),
    }));
  register("lanes.rebaseStart", { viewerAllowed: true, queueable: true }, async (payload) => args.laneService.rebaseStart(parseRebaseStartArgs(payload)));
  register("lanes.rebasePush", { viewerAllowed: true, queueable: true }, async (payload) => args.laneService.rebasePush(parseRebasePushArgs(payload)));
  register("lanes.rebaseRollback", { viewerAllowed: true, queueable: true }, async (payload) => args.laneService.rebaseRollback(parseRunIdArgs(payload, "lanes.rebaseRollback")));
  register("lanes.rebaseAbort", { viewerAllowed: true, queueable: true }, async (payload) => args.laneService.rebaseAbort(parseRunIdArgs(payload, "lanes.rebaseAbort")));
  register("lanes.listTemplates", { viewerAllowed: true }, async () => args.laneTemplateService?.listTemplates() ?? []);
  register("lanes.getDefaultTemplate", { viewerAllowed: true }, async () => args.laneTemplateService?.getDefaultTemplateId() ?? null);
  // How new lanes start in this project (an account setting for the repo), so
  // the phone's New lane sheet opens on the same choice as the desktop dialog.
  register("lanes.getNewLaneDefaults", { viewerAllowed: true }, async () => args.laneService.getNewLaneDefaults());
  // A phone write like `cto.setHomeMachine`: paired devices may call it.
  // Only the fields sent change; the lane service merges and validates them.
  register("lanes.setNewLaneDefaults", { viewerAllowed: true }, async (payload) => {
    const raw = isRecord(payload.defaults) ? payload.defaults : null;
    if (!raw) throw new Error("lanes.setNewLaneDefaults requires defaults.");
    const defaults: NewLaneDefaultsPatch = {};
    if (raw.start !== undefined) {
      const start = normalizeLaneStart(raw.start);
      if (!start) throw new Error("Invalid lane start.");
      defaults.start = start;
    }
    if (raw.templateId !== undefined) {
      if (raw.templateId !== null && typeof raw.templateId !== "string") {
        throw new Error("lanes.setNewLaneDefaults templateId must be a string or null.");
      }
      defaults.templateId = raw.templateId;
    }
    if (raw.branchPattern !== undefined) {
      if (typeof raw.branchPattern !== "string") throw new Error("lanes.setNewLaneDefaults branchPattern must be a string.");
      defaults.branchPattern = raw.branchPattern;
    }
    // Validated by the lane service (`laneBranchVarsProblem`); null clears.
    if (raw.branchVars !== undefined) {
      if (raw.branchVars !== null && !isRecord(raw.branchVars)) throw new Error("lanes.setNewLaneDefaults branchVars must be an object or null.");
      defaults.branchVars = raw.branchVars as NewLaneDefaultsPatch["branchVars"];
    }
    if (raw.branchFallback !== undefined) {
      if (raw.branchFallback !== null && !isRecord(raw.branchFallback)) throw new Error("lanes.setNewLaneDefaults branchFallback must be an object or null.");
      defaults.branchFallback = raw.branchFallback as NewLaneDefaultsPatch["branchFallback"];
    }
    if (raw.startProjects !== undefined) {
      if (raw.startProjects !== "all" && raw.startProjects !== "this") throw new Error('lanes.setNewLaneDefaults startProjects must be "all" or "this".');
      defaults.startProjects = raw.startProjects;
    }
    return await args.laneService.setNewLaneDefaults({ defaults });
  });
  // Checked by the lane service, which also takes the older one-computer shape.
  register("lanes.setComputerBranchNames", { viewerAllowed: true }, async (payload) =>
    args.laneService.setComputerBranchNames(payload as SetComputerBranchNamesArgs));
  // The template reads above shipped without their writes, so a remote client
  // could list templates and "save" one into nothing.
  register("lanes.saveTemplate", { viewerAllowed: true, queueable: true }, async (payload) => {
    const laneTemplateService = requireService(args.laneTemplateService, "Lane template service not available.");
    if (!isRecord(payload.template)) throw new Error("lanes.saveTemplate requires a template object.");
    laneTemplateService.saveTemplate(payload.template as Parameters<typeof laneTemplateService.saveTemplate>[0]);
    return { ok: true };
  });
  register("lanes.deleteTemplate", { viewerAllowed: true, queueable: true }, async (payload) => {
    const laneTemplateService = requireService(args.laneTemplateService, "Lane template service not available.");
    laneTemplateService.deleteTemplate(requireString(payload.templateId, "lanes.deleteTemplate requires templateId."));
    return { ok: true };
  });
  register("lanes.setDefaultTemplate", { viewerAllowed: true, queueable: true }, async (payload) => {
    const laneTemplateService = requireService(args.laneTemplateService, "Lane template service not available.");
    // Clearing the default is `null`, which is meaningfully different from a
    // wrong type — accept null, reject anything that isn't a string.
    if (payload.templateId !== null && typeof payload.templateId !== "string") {
      throw new Error("lanes.setDefaultTemplate requires templateId as a string or null.");
    }
    laneTemplateService.setDefaultTemplateId(
      payload.templateId === null ? null : asTrimmedString(payload.templateId),
    );
    return { ok: true };
  });
  // Risk reads for the delete/reclaim confirmations. Without these the web
  // client fell back to an all-clear verdict (no dirty files, no unpushed
  // commits, no active chats) and the dialog under-reported what a delete
  // would destroy.
  register("lanes.getDeleteRisk", { viewerAllowed: true }, async (payload) =>
    args.laneService.getDeleteRisk(requireString(payload.laneId, "lanes.getDeleteRisk requires laneId.")));
  register("lanes.getReclaimRisk", { viewerAllowed: true }, async (payload) =>
    args.laneService.getReclaimRisk({ laneId: requireString(payload.laneId, "lanes.getReclaimRisk requires laneId.") }));
  register("lanes.getEnvStatus", { viewerAllowed: true }, async (payload) => args.laneEnvironmentService?.getProgress(requireString(payload.laneId, "lanes.getEnvStatus requires laneId.")) ?? null);
  // Both route through the one shared setup path (template merged over the
  // project config). Active lanes only, as the sync host always resolved them.
  const laneEnvironmentSetupDeps = (): LaneEnvironmentSetupDeps => ({
    laneService: args.laneService,
    projectConfigService: requireService(args.projectConfigService, "Project config service not available."),
    portAllocationService: args.portAllocationService,
    laneEnvironmentService: requireService(args.laneEnvironmentService, "Lane environment service not available."),
    laneTemplateService: args.laneTemplateService ?? null,
  });
  register("lanes.initEnv", { viewerAllowed: true, queueable: true }, async (payload) => {
    const laneId = requireString(payload.laneId, "lanes.initEnv requires laneId.");
    return await runLaneEnvironmentSetup(laneEnvironmentSetupDeps(), { laneId, includeArchived: false });
  });
  register("lanes.applyTemplate", { viewerAllowed: true, queueable: true }, async (payload) => {
    const parsed = {
      laneId: requireString(payload.laneId, "lanes.applyTemplate requires laneId."),
      templateId: requireString(payload.templateId, "lanes.applyTemplate requires templateId."),
    } satisfies ApplyLaneTemplateArgs;
    return await runLaneEnvironmentSetup(laneEnvironmentSetupDeps(), { ...parsed, includeArchived: false });
  });
}

function registerWorkRemoteCommands({ args, register }: RemoteCommandRegistrationDeps): void {
  const boardMoveActions = createSessionBoardMoveActions({
    sessionService: args.sessionService,
    agentChatService: args.agentChatService,
    logger: args.logger,
  });
  register("work.getSession", { viewerAllowed: true }, async (payload, context) =>
    getRemoteWorkSession(args, parseSessionIdArgs(payload, "work.getSession").sessionId, {
      hydrateResumeTargets: context.readOnly !== true,
    }));
  register("work.deleteSession", { viewerAllowed: true, queueable: true }, async (payload) => {
    const sessionId = requireString(payload.sessionId, "Session id is required.");
    await deleteSessionRowWithRuntimeCleanup({
      sessionId,
      sessionService: args.sessionService,
      ptyService: args.ptyService,
      agentChatService: args.agentChatService ?? null,
    });
  });
  register("work.getSessionDelta", { viewerAllowed: true }, async (payload) =>
    args.sessionDeltaService?.getSessionDelta(parseSessionIdArgs(payload, "work.getSessionDelta").sessionId) ?? null);
  register("work.listSessions", { viewerAllowed: true }, async (payload) => {
    const filters = parseListSessionsArgs(payload);
    const sessions = filters.openOnly
      ? await listSessionsWithChatProjection(args, filters)
      : await listRemoteWorkSessions(args, filters);
    // `conditional: true` (newer phones) asks for `{ sessions, signature,
    // notModified }`, so a reconnect whose list did not change downloads a
    // signature instead of up to 200 rows. Without it the reply stays the bare
    // array every older client decodes; an older host ignores the flag and
    // sends the array, which a newer client also accepts.
    if (payload.conditional !== true) return sessions;
    // `headRows: N` (a phone's first connect): every running, waiting or
    // pinned session plus the N most recent, marked `partial`. The phone keeps
    // the rows it already has and asks for the full list a few seconds later.
    const headRows = typeof payload.headRows === "number" && Number.isFinite(payload.headRows)
      ? Math.max(1, Math.floor(payload.headRows))
      : null;
    if (headRows != null && sessions.length > headRows) {
      const head = sessions.filter((session, index) =>
        index < headRows
        || session.status === "running"
        || Boolean(session.attentionRequestedAt)
        || session.pinned === true);
      return {
        sessions: payload.omitNullFields === true ? head.map(withoutNullFields) : head,
        partial: true,
        signature: null,
        notModified: false,
      };
    }
    const ifNoneMatch = asTrimmedString(payload.ifNoneMatch);
    const reply = respondWithSignature({ sessions }, ifNoneMatch, {});
    if (reply.notModified) return reply;
    rememberWorkSessionList(reply.signature, sessions);
    // `omitNullFields: true` (newer phones, which decode a missing key as
    // nil): rows leave out their null fields, about half of a row's bytes.
    // The signature still names the full rows.
    const slim = <T extends object>(rows: T[]): T[] =>
      payload.omitNullFields === true ? rows.map(withoutNullFields) : rows;
    // `acceptDelta: true`: a client that holds the list named by ifNoneMatch
    // gets only the rows that changed (`delta`) when that is smaller.
    const delta = payload.acceptDelta === true && ifNoneMatch
      ? workSessionListDelta(ifNoneMatch, sessions)
      : null;
    return delta
      ? { signature: reply.signature, notModified: false, delta: { ...delta, upserted: slim(delta.upserted as object[]) } }
      : { ...reply, sessions: slim(sessions) };
  });
  register("work.updateSessionMeta", { viewerAllowed: true, queueable: true }, async (payload) => {
    const parsed = parseUpdateSessionMetaArgs(payload);
    await assertCursorCloudRenameAllowed(
      args.agentChatService
        ? (sessionId) => args.agentChatService!.getSessionSummary(sessionId)
        : null,
      parsed,
    );
    args.sessionService.updateMeta(parsed);
    return { ok: true };
  });
  // ---------------------------------------------------------------------
  // Session lifecycle over sync. Mobile and the hosted web client have no
  // local DB, so settle/snooze/wake are only reachable through these.
  // ---------------------------------------------------------------------
  register("session.settleSession", { viewerAllowed: true, queueable: true }, async (payload) => {
    const sessionId = requireString(payload.sessionId, "session.settleSession requires sessionId.");
    const outcome = asTrimmedString(payload.outcome);
    const settled = await settleTerminalSession({
      sessionId,
      opts: {
        ...(outcome ? { outcome } : {}),
        ...(payload.dismissPendingInput === true ? { dismissPendingInput: true } : {}),
      },
      sessionService: args.sessionService,
      agentChatService: args.agentChatService ?? null,
      ptyService: args.ptyService,
    });
    if (!settled) throw new Error(`Session '${sessionId}' was not found.`);
    return { ok: true, sessionId };
  });
  register("session.unsettleSession", { viewerAllowed: true, queueable: true }, async (payload) => {
    const sessionId = requireString(payload.sessionId, "session.unsettleSession requires sessionId.");
    return { ok: args.sessionService.unsettleSession(sessionId), sessionId };
  });
  // Bulk settle. `dismissPendingInput` is OPTIONAL and additive: mobile sends
  // it for the "Dismiss & settle" row action (the same thing desktop passes to
  // `sessions.settle`), while older clients omit it and get the historical
  // settle-only behaviour. The settle write itself is unchanged so the reply
  // stays the changed-id list clients match on.
  register("session.settleSessions", { viewerAllowed: true, queueable: true }, async (payload) => {
    const sessionIds = parseRemoteSessionIds(payload, "session.settleSessions");
    if (payload.dismissPendingInput === true) {
      // Single-session only, ON PURPOSE. `dismissPendingInputBeforeSettle`
      // throws for a row with nothing pending, and it mutates (clears pending
      // input, forces the pty runtime idle) as it goes — so a mixed batch would
      // dismiss the first k-1 rows, throw on the k-th, and settle none of them.
      // Reject the combination before touching anything rather than leaving a
      // half-applied batch behind a plain error. Do not "generalize" this
      // without first making the dismiss loop atomic.
      if (sessionIds.length !== 1) {
        throw new Error(
          "session.settleSessions supports dismissPendingInput for a single session only; send one id per request.",
        );
      }
      // Single call, not a loop: the guard above proved there is exactly one id,
      // and a loop here would read as a batch the guard exists to forbid.
      await dismissPendingInputBeforeSettle({
        sessionId: sessionIds[0]!,
        sessionService: args.sessionService,
        agentChatService: args.agentChatService ?? null,
        ptyService: args.ptyService,
      });
    }
    return args.sessionService.settleSessions(sessionIds);
  });
  register("session.unsettleSessions", { viewerAllowed: true, queueable: true }, async (payload) => {
    args.sessionService.unsettleSessions(parseRemoteSessionIds(payload, "session.unsettleSessions"));
    return { ok: true };
  });
  register("session.snoozeSession", { viewerAllowed: true, queueable: true }, async (payload) => {
    const sessionId = requireString(payload.sessionId, "session.snoozeSession requires sessionId.");
    const untilIso = parseRemoteSnoozeDeadline(payload, "session.snoozeSession");
    const ok = args.sessionService.snoozeSession(sessionId, untilIso);
    if (!ok) throw new Error(`Session '${sessionId}' was not found.`);
    return { ok, sessionId, snoozedUntil: untilIso };
  });
  register("session.snoozeSessions", { viewerAllowed: true, queueable: true }, async (payload) =>
    args.sessionService.snoozeSessions(
      parseRemoteSessionIds(payload, "session.snoozeSessions"),
      parseRemoteSnoozeDeadline(payload, "session.snoozeSessions"),
    ));
  register("session.wakeSession", { viewerAllowed: true, queueable: true }, async (payload) => {
    const sessionId = requireString(payload.sessionId, "session.wakeSession requires sessionId.");
    const reason = parseRemoteWakeReason(payload.reason, "session.wakeSession");
    return { ok: args.sessionService.wakeSession(sessionId, reason), sessionId, reason };
  });
  register("session.wakeSessions", { viewerAllowed: true, queueable: true }, async (payload) =>
    args.sessionService.wakeSessions(
      parseRemoteSessionIds(payload, "session.wakeSessions"),
      parseRemoteWakeReason(payload.reason, "session.wakeSessions"),
    ));
  register("session.setSettleOverride", { viewerAllowed: true, queueable: true }, async (payload) => {
    const sessionId = requireString(payload.sessionId, "session.setSettleOverride requires sessionId.");
    const override = parseRemoteSettleOverride(payload.override, "session.setSettleOverride");
    const ok = args.sessionService.setSettleOverride(sessionId, override);
    if (!ok) throw new Error(`Session '${sessionId}' was not found.`);
    return { ok, sessionId, settleOverride: override };
  });
  register("session.clearWokeMarker", { viewerAllowed: true, queueable: true }, async (payload) => {
    const sessionId = requireString(payload.sessionId, "session.clearWokeMarker requires sessionId.");
    return { ok: args.sessionService.clearWokeMarker(sessionId), sessionId };
  });
  // The board-move pair shares ONE implementation with the desktop action
  // registry, and deliberately so: the staged move lives in a module-level map,
  // so an undo sent from the phone has to find the move the desktop made. Two
  // copies would be two maps.
  //
  // Not queueable. A move's whole contract is a 5-second reversible window; a
  // command replayed minutes later after a reconnect would move a card the user
  // has long since stopped looking at, and its undo toast is gone.
  register("session.moveOnBoard", { viewerAllowed: true, queueable: false }, async (payload) =>
    await boardMoveActions.moveOnBoard({
      sessionId: requireString(payload.sessionId, "session.moveOnBoard requires sessionId."),
      to: payload.to,
    }));
  register("session.undoBoardMove", { viewerAllowed: true, queueable: false }, async (payload) =>
    await boardMoveActions.undoBoardMove({
      sessionId: requireString(payload.sessionId, "session.undoBoardMove requires sessionId."),
      moveId: requireString(payload.moveId, "session.undoBoardMove requires moveId."),
    }));
  register("work.runQuickCommand", { viewerAllowed: true, queueable: true }, async (payload) => {
    const parsed = parseQuickCommandArgs(payload);
    return await args.ptyService.create({
      laneId: parsed.laneId,
      title: parsed.title,
      ...(parsed.startupCommand ? { startupCommand: parsed.startupCommand } : {}),
      tracked: parsed.tracked ?? true,
      cols: parsed.cols ?? 120,
      rows: parsed.rows ?? 36,
      toolType: (parsed.toolType ?? "shell") as TerminalToolType,
    });
  });
  // Not queueable: a code block runs when the person confirms it, never later
  // on a reconnect.
  register("work.runShellBlock", { viewerAllowed: false, controllerAllowed: true, queueable: false }, async (payload) => {
    const parsed = parseRunShellBlockArgs(payload);
    // The lane picks the folder and the chat owns the terminal: they must be
    // the same chat's, or a run lands in one lane under another chat.
    const chat = await requireService(args.agentChatService, "Agent chat service not available.")
      .getSessionSummary(parsed.chatSessionId);
    if (!chat || chat.laneId !== parsed.laneId) {
      throw new Error("work.runShellBlock: the chat is not in that lane.");
    }
    return await args.ptyService.create({
      laneId: parsed.laneId,
      chatSessionId: parsed.chatSessionId,
      title: parsed.title,
      command: parsed.command,
      args: parsed.args,
      env: { ...SHELL_BLOCK_RUN_ENV },
      tracked: true,
      cols: clampCliDimension(parsed.cols, 100, 20, MAX_CLI_COLS),
      rows: clampCliDimension(parsed.rows, 28, 4, MAX_CLI_ROWS),
      toolType: "shell",
    });
  });
  register("work.startCliSession", { viewerAllowed: false, controllerAllowed: true, queueable: true }, async (payload) => {
    const parsed = parseStartCliSessionArgs(payload);
    const cols = clampCliDimension(parsed.cols, DEFAULT_CLI_COLS, 20, MAX_CLI_COLS);
    const rows = clampCliDimension(parsed.rows, DEFAULT_CLI_ROWS, 4, MAX_CLI_ROWS);
    const { provider } = parsed;
    const permissionMode = clampLaunchProfilePermissionMode(provider, parsed.permissionMode ?? "default");
    validateLaunchProfilePermissionMode(provider, permissionMode);
    const toolType = LAUNCH_PROFILE_TOOL_TYPE[provider] as TerminalToolType;
    // On a cloud computer, the account's sign-in for this CLI is written before
    // it starts, as on the desktop path (P5 §4.4). Null everywhere else: no await.
    // At most 20 s, under the phone's 30 s budget (`awaitCliProviderLogin`).
    await awaitCliProviderLogin(provider, { event: "sync_remote.start_cli.provider_login", logger: args.logger });
    const initialInputMeta = deriveTrackedCliInitialInputSessionMeta({
      provider,
      title: parsed.title,
      initialInput: parsed.initialInput,
    });
    const title = initialInputMeta.title || LAUNCH_PROFILE_TITLE[provider];
    const preassignedSessionId = provider === "claude" ? randomUUID() : undefined;
    const codexComputerUse = provider === "codex"
      ? await resolveCodexComputerUseMcpConfig()
      : null;

    if (provider !== "shell") {
      await prepareHarnessLaunch({
        provider,
        presetId: parsed.presetId ?? null,
        credentialId: parsed.credentialId ?? null,
      });
    }
    const trackedPreset = resolveTrackedCliPreset(provider, {
      presetId: parsed.presetId,
      credentialId: parsed.credentialId,
    });
    const remotePreset = trackedPreset?.preset;
    // A named account wins; otherwise a new CLI session starts where a new
    // chat would. A preset or a stored key brings its own sign-in.
    const namedInstanceId = parsed.instanceId?.trim() || null;
    const pickedInstanceId = provider !== "shell" && !namedInstanceId && !parsed.presetId && !parsed.credentialId
      ? args.agentChatService?.pickNewCliSessionAccount(provider, trackedPreset?.model || parsed.modelId || parsed.model || null) ?? null
      : null;
    const resolvedInstance = provider === "shell"
      ? null
      : resolveProviderInstanceForLaunch(provider, namedInstanceId || pickedInstanceId);
    const userMcp = provider === "shell"
      ? null
      : await resolveTrackedCliUserMcp({
        provider,
        cwd: resolveLaneWorktreePathForSync(args, parsed.laneId),
        instance: resolvedInstance,
        presetEnv: remotePreset?.env ?? null,
      });
    const resolvedModel = trackedPreset?.model || parsed.modelId || parsed.model || null;
    // Droid's, Muse's or Devin's own mode, in the command and in the resume
    // metadata, so a resumed CLI keeps the mode it started with.
    const nativeModes = trackedCliNativeModes(provider, parsed);
    const resumeMetadata = provider === "shell"
      ? null
      : buildCliIdentityResumeMetadata({
          provider,
          targetId: provider === "claude" ? preassignedSessionId ?? null : null,
          permissionMode,
          ...nativeModes,
          model: resolvedModel,
          reasoningEffort: parsed.reasoningEffort ?? null,
          fastMode: parsed.fastMode ?? null,
          ...(provider === "codex" && parsed.fastTier === "ultrafast" ? { fastTier: "ultrafast" as const } : {}),
          ...(resolvedInstance ? { instanceId: resolvedInstance.id } : {}),
          ...(parsed.presetId ? { presetId: parsed.presetId } : {}),
          ...(parsed.credentialId ? { credentialId: parsed.credentialId } : {}),
        });

    function resolveLaunch(): Partial<TrackedCliLaunchCommand> {
      if (provider === "shell") {
        return resolveCleanShellLaunchFields({
          platform: process.platform,
          shell: process.env.SHELL,
          comSpec: process.env.ComSpec,
        });
      }
      return buildTrackedCliLaunchCommand({
        provider,
        permissionMode,
        sessionActivityReportingEnabled: args.sessionActivityReportingEnabled,
        ...nativeModes,
        sessionId: preassignedSessionId,
        model: parsed.modelId ?? parsed.model ?? undefined,
        reasoningEffort: parsed.reasoningEffort ?? undefined,
        fastMode: parsed.fastMode ?? undefined,
        ...(provider === "codex" && parsed.fastTier === "ultrafast" ? { fastTier: "ultrafast" as const } : {}),
        initialPrompt: parsed.initialInput,
        laneWorktreePath: resolveLaneWorktreePathForSync(args, parsed.laneId),
        ...(provider === "codex" ? { codexComputerUse } : {}),
        userMcp,
        // The phone can pick a provider account too; without this a
        // remote-started CLI silently ran as the machine's default while the
        // same launch from the desktop honoured the choice.
        instance: resolvedInstance,
        // The phone can pick a saved harness preset too. Resolved HERE, on the
        // machine that owns the lane: the id travels over sync, the key and the
        // config home never do.
        ...(remotePreset
          ? {
            preset: remotePreset,
            ...(trackedPreset?.model ? { model: trackedPreset.model } : {}),
          }
          : {}),
        machineGuidance: cloudMacCliGuidance(),
      });
    }

    const launch = resolveLaunch();
    const result = await args.ptyService.create({
      ...(preassignedSessionId ? { sessionId: preassignedSessionId } : {}),
      allowNewSessionId: Boolean(preassignedSessionId),
      laneId: parsed.laneId,
      title,
      tracked: true,
      toolType,
      cols,
      rows,
      ...(parsed.startupDelayMs !== undefined ? { startupDelayMs: parsed.startupDelayMs } : {}),
      // The caller's delay applies only when the provider launch sets none.
      ...(parsed.initialInputDelayMs !== undefined ? { initialInputDelayMs: parsed.initialInputDelayMs } : {}),
      ...launch,
      // Names the session from the person's prompt, wherever the launch put it.
      ...(typeof parsed.initialInput === "string" && parsed.initialInput.trim() ? { firstPrompt: parsed.initialInput } : {}),
      // Attached before the spawn, the same way a desktop CLI launch does it,
      // so the CLI inherits ADE_LINEAR_* on the machine that owns the lane.
      ...(parsed.linearIssues?.length ? { linearIssues: parsed.linearIssues } : {}),
      ...(resumeMetadata ? { resumeMetadata } : {}),
    });

    // A title the caller named is the person's: no automatic title replaces it.
    const explicitTitle = Boolean(parsed.title?.trim())
      && !isLaunchProfilePlaceholderTitle(parsed.title, provider)
      && title === parsed.title?.trim();
    if (initialInputMeta.goal || explicitTitle) {
      const session = args.sessionService.get(result.sessionId);
      args.sessionService.updateMeta({
        sessionId: result.sessionId,
        ...(session?.goal?.trim().length || !initialInputMeta.goal ? {} : { goal: initialInputMeta.goal }),
        ...(initialInputMeta.promptTitle && title === initialInputMeta.promptTitle
          ? { title: initialInputMeta.promptTitle, manuallyNamed: false }
          : {}),
        ...(explicitTitle ? { manuallyNamed: true } : {}),
      });
    }

    const session = args.sessionService.get(result.sessionId);
    const enriched = session ? args.ptyService.enrichSessions([session])[0] ?? session : null;
    return {
      sessionId: result.sessionId,
      ptyId: result.ptyId,
      session: enriched,
    } satisfies SyncStartCliSessionResult;
  });
  register("work.resumeCliSession", { viewerAllowed: true, queueable: true }, async (payload) => {
    // Mirror of the desktop resume affordance: relaunch an ended/orphaned
    // agent CLI session's runtime (same sessionId, provider resume metadata).
    const value = (payload ?? {}) as Record<string, unknown>;
    const sessionId = requireString(value.sessionId, "work.resumeCliSession requires sessionId.");
    const cols = typeof value.cols === "number" && Number.isFinite(value.cols)
      ? clampCliDimension(value.cols, DEFAULT_CLI_COLS, 20, MAX_CLI_COLS)
      : undefined;
    const rows = typeof value.rows === "number" && Number.isFinite(value.rows)
      ? clampCliDimension(value.rows, DEFAULT_CLI_ROWS, 4, MAX_CLI_ROWS)
      : undefined;
    const result = await args.ptyService.resumeSession({
      sessionId,
      ...(cols != null ? { cols } : {}),
      ...(rows != null ? { rows } : {}),
    });
    if (result.resumed) {
      try {
        args.agentChatService?.notifyParentOfCliChildSpawn?.(result.sessionId, { resumed: true });
      } catch (error) {
        args.logger.warn("sync_remote.cli_resume_parent_notify_failed", {
          sessionId: result.sessionId,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
    return {
      sessionId: result.sessionId,
      ptyId: result.ptyId,
      session: result.session,
    } satisfies SyncStartCliSessionResult;
  });
  register("work.listExternalSessions", { viewerAllowed: true }, async (payload) => {
    const parsed = parseListExternalSessionsArgs(payload);
    const result = await resolveExternalSessionsService(args).list(parsed);
    return result satisfies SyncListExternalSessionsResult;
  });
  register("work.getExternalSessionDetail", { viewerAllowed: true }, async (payload) => {
    const parsed = parseGetExternalSessionDetailArgs(payload);
    const detail = await resolveExternalSessionsService(args).getDetail(parsed, {
      maxEvents: SYNC_EXTERNAL_SESSION_DETAIL_MAX_EVENTS,
    });
    return compactExternalSessionDetailForMobile(detail) satisfies SyncGetExternalSessionDetailResult;
  });
  register("work.importExternalSession", { viewerAllowed: true, queueable: true }, async (payload) => {
    const parsed = parseImportExternalSessionArgs(payload);
    const result = await resolveExternalSessionsService(args).importExternalSession(parsed);
    return result satisfies SyncImportExternalSessionResult;
  });
  register("work.sendToSession", { viewerAllowed: true, queueable: true }, async (payload) => {
    const parsed = parseSendToSessionArgs(payload);
    const result = await args.ptyService.sendToSession({
      sessionId: parsed.sessionId,
      text: parsed.text,
      ...(parsed.cols != null ? { cols: parsed.cols } : {}),
      ...(parsed.rows != null ? { rows: parsed.rows } : {}),
      ...(parsed.model != null ? { model: parsed.model } : {}),
      ...(parsed.reasoningEffort != null ? { reasoningEffort: parsed.reasoningEffort } : {}),
      ...(parsed.fastMode != null ? { fastMode: parsed.fastMode } : {}),
      ...(parsed.permissionMode != null ? { permissionMode: parsed.permissionMode } : {}),
      ...(parsed.codexApprovalPolicy != null ? { codexApprovalPolicy: parsed.codexApprovalPolicy } : {}),
      ...(parsed.codexSandbox != null ? { codexSandbox: parsed.codexSandbox } : {}),
      ...(parsed.codexConfigSource != null ? { codexConfigSource: parsed.codexConfigSource } : {}),
    });
    if (result.resumed) {
      try {
        args.agentChatService?.notifyParentOfCliChildSpawn?.(result.sessionId, { resumed: true });
      } catch (error) {
        args.logger.warn("sync_remote.cli_resume_parent_notify_failed", {
          sessionId: result.sessionId,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
    return result satisfies SyncSendToSessionResult;
  });
  register("work.stopRuntime", { viewerAllowed: true, queueable: true }, async (payload) => {
    const { sessionId } = parseStopRuntimeArgs(payload);
    const session = args.sessionService.get(sessionId);
    if (payload.confirmProcessExit === true) {
      const ptyId = requireString(payload.ptyId, "A terminal is required to confirm its exit.");
      if (session?.ptyId !== ptyId) return { disposed: false, reason: "session-mismatch", processTreeExited: false };
      return args.ptyService.disposeWithExitReceipt({ ptyId, sessionId });
    }
    if (session?.ptyId) {
      await args.ptyService.dispose({ ptyId: session.ptyId, sessionId });
    }
    return { ok: true };
  });
}

/** Cap on a skill's instructions sent to a phone. Real skills are a few KB. */
const SKILL_INSTRUCTIONS_MAX_BYTES = 128 * 1024;

function truncateUtf8(value: string, maxBytes: number): string {
  const buffer = Buffer.from(value, "utf8");
  if (buffer.length <= maxBytes) return value;
  // Decoding a cut that lands inside a character yields U+FFFD; drop it.
  return buffer.subarray(0, maxBytes).toString("utf8").replace(/\uFFFD$/, "");
}

function registerChatRemoteCommands({ args, register }: RemoteCommandRegistrationDeps): void {
  /**
   * Chunked staging for file-shaped attachments (documents, videos). One
   * registry per host, so an upload's chunks all land in the same session map.
   * See `services/fileAttachment.ts` for why this exists alongside the base64
   * image route and the streamed HTTP route.
   */
  const chunkedAttachments = createChunkedAttachmentStagingRegistry();
  register("chat.resolveSmartLinkPreview", { viewerAllowed: true, observesAbort: true }, async (payload) => {
    const url = requireString(payload.url, "chat.resolveSmartLinkPreview requires url.");
    const linearIssueTracker = await getConnectedLinearIssueTracker(args);
    return resolveSmartLinkPreview({
      url,
      githubService: args.githubService,
      linearIssueTracker,
    });
  });
  // A link hover card's og:image. Machine-level and public-only (the resolver
  // pins DNS to public hosts on every hop), so no project is needed.
  register("chat.resolveSmartLinkImage", { viewerAllowed: true, observesAbort: true }, async (payload) =>
    resolveSmartLinkImage({ url: requireString(payload.url, "chat.resolveSmartLinkImage requires url.") }), "runtime");
  // Sources favicons (hosted web, iOS). Machine-level: no project needed, so a
  // personal chat's Sources list gets icons too. The resolver only ever talks
  // to public HTTPS hosts; see chat/sourceFaviconService.ts.
  register("chat.resolveSourceFavicons", { viewerAllowed: true }, async (payload) =>
    getSourceFaviconService().resolve(payload), "runtime");
  // MCP Apps (shared/mcpApp.ts). The page a phone gets is bounded, and it
  // comes with the policy the phone must serve it with: the brain builds that
  // string, from what the resource declared, and the phone builds none.
  register("chat.getMcpApp", { viewerAllowed: true }, async (payload) => {
    const result = await requireService(args.agentChatService, "Agent chat service not available.").getMcpApp({
      sessionId: requireString(payload.sessionId, "chat.getMcpApp requires sessionId."),
      itemId: requireString(payload.itemId, "chat.getMcpApp requires itemId."),
    });
    if (result.status !== "ready") return result;
    if (Buffer.byteLength(result.app.html, "utf8") > MCP_APP_LIMITS.maxRemoteDocumentBytes) {
      return { status: "unavailable" as const, reason: MCP_APP_TOO_LARGE_FOR_REMOTE };
    }
    const app: McpAppRemoteDocument = {
      ...result.app,
      contentSecurityPolicy: buildMcpAppContentSecurityPolicy(result.app.csp, { sandbox: true }),
    };
    return { status: "ready" as const, app };
  });
  // Not for a viewer: this is what runs a tool. `userActivated` is the
  // controller's own word that the user just tapped inside the app's frame.
  // `controllerAllowed` is what lets the owner's own phone through:
  // `viewerAllowed: false` alone refuses every paired device.
  register("chat.mcpAppRequest", { viewerAllowed: false, controllerAllowed: true, queueable: false }, async (payload) => {
    const method = payload.method === "tools/call" || payload.method === "resources/read" ? payload.method : null;
    if (!method) throw new Error("chat.mcpAppRequest requires method tools/call or resources/read.");
    return requireService(args.agentChatService, "Agent chat service not available.").mcpAppRequest({
      sessionId: requireString(payload.sessionId, "chat.mcpAppRequest requires sessionId."),
      itemId: requireString(payload.itemId, "chat.mcpAppRequest requires itemId."),
      method,
      params: payload.params,
      userActivated: payload.userActivated === true,
    });
  });
  // A skill chip's instructions: the SKILL.md this chat's lane would load,
  // found the way `ade skill show` finds it (the lane worktree's skill folders,
  // then the user's, then ADE's own). Read-only; the body is capped so a huge
  // file cannot balloon one reply.
  register("chat.getSkillInstructions", { viewerAllowed: true }, async (payload) => {
    const sessionId = requireString(payload.sessionId, "chat.getSkillInstructions requires sessionId.");
    const name = requireString(payload.name, "chat.getSkillInstructions requires name.").replace(/^[/$]+/, "");
    if (!name) throw new Error("chat.getSkillInstructions requires name.");
    const session = args.sessionService.get(sessionId);
    if (!session) throw new Error("This chat is not on this machine.");
    const cwd = resolveLaneWorktreePathForSync(args, session.laneId);
    if (!cwd) throw new Error("This chat's lane has no worktree on this machine.");
    const skill = readAgentSkill(name, { cwd, includeUser: true });
    if (!skill) return { status: "not_found" as const, name };
    const truncated = Buffer.byteLength(skill.body, "utf8") > SKILL_INSTRUCTIONS_MAX_BYTES;
    return {
      status: "ready" as const,
      name: skill.entry.name,
      description: skill.entry.description,
      source: skill.entry.source,
      path: skill.entry.path,
      body: truncated ? truncateUtf8(skill.body, SKILL_INSTRUCTIONS_MAX_BYTES) : skill.body,
      truncated,
    };
  });
  // Bound the registry sent to a phone: a project can discover hundreds of
  // skill/command files, and the composer only ever renders a prefix list.
  register("chat.getSlashCommands", { viewerAllowed: true }, async (payload) =>
    (await requireService(args.agentChatService, "Agent chat service not available.").getSlashCommands(
      parseAgentChatSlashCommandsArgs(payload),
    )).slice(0, 200));
  // Composer @-mention suggestions for iOS. Read-only and project-scoped, like
  // the slash-command list; machine rows are read inside the brain, so a
  // viewer never needs the CTO-only account actions.
  register("chat.listMentionSuggestions", { viewerAllowed: true }, async (payload) =>
    requireService(args.agentChatService, "Agent chat service not available.").listMentionSuggestions({
      query: typeof payload.query === "string" ? payload.query : "",
      ...(typeof payload.excludeSessionId === "string" && payload.excludeSessionId.trim()
        ? { excludeSessionId: payload.excludeSessionId.trim() }
        : {}),
    }));
  register("chat.getParallelLaunchState", { viewerAllowed: true }, async (payload) => {
    const db = requireService(args.db, "Database not available.");
    const parsed = parseAgentChatParallelLaunchStateArgs(payload);
    const key = agentChatParallelLaunchStateKey(parsed.projectRoot, parsed.parentLaneId);
    return normalizeAgentChatParallelLaunchState(db.getJson(key), parsed.parentLaneId);
  });
  register("chat.setParallelLaunchState", { viewerAllowed: true }, async (payload) => {
    const db = requireService(args.db, "Database not available.");
    const parsed = parseAgentChatSetParallelLaunchStateArgs(payload);
    const key = agentChatParallelLaunchStateKey(parsed.projectRoot, parsed.parentLaneId);
    db.setJson(key, parsed.state ?? null);
  });
  // The account's Fast permission, for clients with no account-settings bridge
  // (the hosted web client). The desktop and the phone read it from the launch
  // defaults; this pair is the narrow write path that keeps the row editable
  // from a browser too. The brain enforces the same row on every launch.
  register("chat.getFastModeEnabled", { viewerAllowed: true }, async () => ({
    enabled: args.accountSettingsStore
      ? isFastModeEnabledSetting(
          args.accountSettingsStore.get(FAST_MODE_SETTING_SCOPE, FAST_MODE_SETTING_KEY),
        )
      : false,
  }));
  register("chat.setFastModeEnabled", { viewerAllowed: true, queueable: false }, async (payload) => {
    const store = requireService(
      args.accountSettingsStore,
      "Account settings are not available on this machine.",
    );
    const enabled = (payload as { enabled?: unknown } | null)?.enabled === true;
    store.set(FAST_MODE_SETTING_SCOPE, FAST_MODE_SETTING_KEY, enabled);
    // Drop Fast from live chats now, not only at their next turn.
    if (!enabled) args.agentChatService?.applyFastModePolicy();
    return { ok: true, enabled };
  });
  // Claude's Full access where ADE runs as root (the brain's
  // `claudeRootFullAccess.ts`). The answer covers every chat on this machine,
  // so only the owner's own controller devices may set it, as with spending
  // a reset credit; a viewer only reads it.
  register("chat.getRootFullAccess", { viewerAllowed: true }, async () =>
    requireService(args.agentChatService, "Chats are not available on this machine.").getRootFullAccess(),
  );
  register("chat.setRootFullAccess", { viewerAllowed: false, controllerAllowed: true, queueable: false }, async (payload) =>
    requireService(args.agentChatService, "Chats are not available on this machine.").setRootFullAccess({
      allowed: (payload as { allowed?: unknown } | null)?.allowed,
    }),
  );
  // A chat's device choice per kind (`ade devices use`): the web client's tools pane reads it to show the
  // device the chat uses (the ADE Cloud iPhone, another machine's simulator) and sets it from the machine row.
  register("chat.getDeviceSources", { viewerAllowed: true }, async (payload) =>
    requireService(args.agentChatService, "Chats are not available on this machine.").getDeviceSources({
      sessionId: requireString((payload as { sessionId?: unknown } | null)?.sessionId, "chat.getDeviceSources requires sessionId."),
    }),
  );
  register("chat.setDeviceSource", { viewerAllowed: true, queueable: false }, async (payload) => {
    const value = (payload ?? {}) as Record<string, unknown>;
    return requireService(args.agentChatService, "Chats are not available on this machine.").setDeviceSource({
      ...(value as unknown as ChatSetDeviceSourceArgs),
      sessionId: requireString(value.sessionId, "chat.setDeviceSource requires sessionId."),
    });
  });
  register("chat.handoff", { viewerAllowed: true, queueable: true }, async (payload) =>
    requireService(args.agentChatService, "Agent chat service not available.").handoffSession(
      parseAgentChatHandoffArgs(payload),
    ));
  register("chat.startSideChat", { viewerAllowed: true, queueable: false }, async (payload) =>
    requireService(args.agentChatService, "Agent chat service not available.").startSideChat(
      parseStartSideChatArgs(payload),
    ));
  register("chat.endSideChat", { viewerAllowed: true, queueable: false }, async (payload) =>
    requireService(args.agentChatService, "Agent chat service not available.").endSideChat(
      parseEndSideChatArgs(payload),
    ));
  register("chat.prepareCrossMachineHandoff", { viewerAllowed: true, queueable: false }, async (payload) =>
    requireService(args.agentChatService, "Agent chat service not available.").prepareCrossMachineHandoff(
      parsePrepareCrossMachineHandoffArgs(payload),
    ));
  register("chat.validateCrossMachineSource", { viewerAllowed: true, queueable: false }, async (payload) =>
    requireService(args.agentChatService, "Agent chat service not available.").validateCrossMachineSource(
      parseValidateCrossMachineSourceArgs(payload),
    ));
  register("chat.preflightCrossMachineDestination", { viewerAllowed: true }, async (payload) =>
    requireService(args.agentChatService, "Agent chat service not available.").preflightCrossMachineDestination(
      decodeCrossMachineDestinationPreflightArgs(payload),
    ));
  register("chat.fastForwardCrossMachineHandoffLane", { viewerAllowed: true, queueable: false }, async (payload) =>
    requireService(args.agentChatService, "Agent chat service not available.").fastForwardCrossMachineHandoffLane(
      parseFastForwardCrossMachineHandoffLaneArgs(payload),
    ));
  register("chat.acceptCrossMachineHandoff", { viewerAllowed: true, queueable: false }, async (payload) =>
    requireService(args.agentChatService, "Agent chat service not available.").acceptCrossMachineHandoff(
      parseAcceptCrossMachineHandoffArgs(payload),
    ));
  register("chat.markCrossMachineHandoff", { viewerAllowed: true, queueable: false }, async (payload) =>
    requireService(args.agentChatService, "Agent chat service not available.").markCrossMachineHandoff(
      parseMarkCrossMachineHandoffArgs(payload),
    ));
  // The brain-owned move (crossMachineHandoffOrchestrator). A phone or paired
  // desktop is the person, so a start from here is never agent-requested.
  register("chat.getCrossMachineHandoffOptions", { viewerAllowed: true }, async (payload) =>
    requireService(args.agentChatService, "Agent chat service not available.").getCrossMachineHandoffOptions({
      sourceSessionId: requireString(payload.sourceSessionId, "chat.getCrossMachineHandoffOptions requires sourceSessionId."),
    }));
  // Read-only: asks the destination through this brain's own transport.
  register("chat.previewCrossMachineHandoff", { viewerAllowed: true, queueable: false }, async (payload) =>
    requireService(args.agentChatService, "Agent chat service not available.").previewCrossMachineHandoff(
      parsePreviewCrossMachineHandoffArgs(payload),
    ));
  register("chat.startCrossMachineHandoff", { viewerAllowed: true, queueable: false }, async (payload) =>
    requireService(args.agentChatService, "Agent chat service not available.").startCrossMachineHandoff({
      ...parseStartCrossMachineHandoffArgs(payload),
      requestedBy: "user",
    }));
  register("chat.startCrossMachineBatchMove", { viewerAllowed: true, queueable: false }, async (payload) =>
    requireService(args.agentChatService, "Agent chat service not available.").startCrossMachineBatchMove({
      ...parseStartCrossMachineBatchMoveArgs(payload),
      requestedBy: "user",
    }));
  register("chat.getCrossMachineBatchMove", { viewerAllowed: true }, async (payload) =>
    requireService(args.agentChatService, "Agent chat service not available.").getCrossMachineBatchMove({
      batchId: requireString(payload.batchId, "chat.getCrossMachineBatchMove requires batchId."),
    }));
  // Read-only: whether the batch's source lanes changed after the move carried them.
  register("chat.crossMachineBatchSourceChanged", { viewerAllowed: true }, async (payload) =>
    requireService(args.agentChatService, "Agent chat service not available.").crossMachineBatchSourceChanged({
      batchId: requireString(payload.batchId, "chat.crossMachineBatchSourceChanged requires batchId."),
    }));
  register("chat.retryCrossMachineBatchMove", { viewerAllowed: true, queueable: false }, async (payload) =>
    requireService(args.agentChatService, "Agent chat service not available.").retryCrossMachineBatchMove({
      batchId: requireString(payload.batchId, "chat.retryCrossMachineBatchMove requires batchId."),
    }));
  register("chat.resolveCrossMachineBatchMoveApproval", { viewerAllowed: true, queueable: false }, async (payload) => {
    if (typeof payload.approve !== "boolean") {
      throw new Error("chat.resolveCrossMachineBatchMoveApproval requires a boolean approve value.");
    }
    return requireService(args.agentChatService, "Agent chat service not available.").resolveCrossMachineBatchMoveApproval({
      batchId: requireString(payload.batchId, "chat.resolveCrossMachineBatchMoveApproval requires batchId."),
      approve: payload.approve,
    });
  });
  register("chat.cancelCrossMachineHandoff", { viewerAllowed: true, queueable: false }, async (payload) =>
    requireService(args.agentChatService, "Agent chat service not available.").cancelCrossMachineHandoff({
      sourceSessionId: requireString(payload.sourceSessionId, "chat.cancelCrossMachineHandoff requires sourceSessionId."),
    }));
  register("chat.retryCrossMachineHandoff", { viewerAllowed: true, queueable: false }, async (payload) =>
    requireService(args.agentChatService, "Agent chat service not available.").retryCrossMachineHandoff({
      sourceSessionId: requireString(payload.sourceSessionId, "chat.retryCrossMachineHandoff requires sourceSessionId."),
      ...(payload.asBrief === true ? { asBrief: true } : {}),
    }));
  register("chat.resolveCrossMachineHandoffApproval", { viewerAllowed: true, queueable: false }, async (payload) => {
    if (typeof payload.approve !== "boolean") {
      throw new Error("chat.resolveCrossMachineHandoffApproval requires a boolean approve value.");
    }
    return requireService(args.agentChatService, "Agent chat service not available.").resolveCrossMachineHandoffApproval({
      sourceSessionId: requireString(payload.sourceSessionId, "chat.resolveCrossMachineHandoffApproval requires sourceSessionId."),
      handoffId: requireString(payload.handoffId, "chat.resolveCrossMachineHandoffApproval requires handoffId."),
      approve: payload.approve,
    });
  });
  register("chat.acknowledgeCrossMachineHandoff", { viewerAllowed: true, queueable: false }, async (payload) =>
    requireService(args.agentChatService, "Agent chat service not available.").acknowledgeCrossMachineHandoff({
      sourceSessionId: requireString(payload.sourceSessionId, "chat.acknowledgeCrossMachineHandoff requires sourceSessionId."),
      handoffId: requireString(payload.handoffId, "chat.acknowledgeCrossMachineHandoff requires handoffId."),
    }));
  register("chat.getContextUsage", { viewerAllowed: true }, async (payload) =>
    requireService(args.agentChatService, "Agent chat service not available.").getContextUsage(
      parseAgentChatContextUsageArgs(payload),
    ));
  register("chat.getClaudeUsage", { viewerAllowed: true }, async (payload) =>
    requireService(args.agentChatService, "Agent chat service not available.").getClaudeUsage(
      parseAgentChatClaudeUsageArgs(payload),
    ));
  register("chat.rewindFiles", { viewerAllowed: true }, async (payload) =>
    requireService(args.agentChatService, "Agent chat service not available.").rewindFiles(
      parseAgentChatRewindFilesArgs(payload),
    ));
  register("chat.getTurnFileDiff", { viewerAllowed: true }, async (payload) => getRemoteTurnFileDiff(args, payload));
  register("chat.saveTempAttachment", { viewerAllowed: true }, async (payload) =>
    saveAgentChatTempAttachment(args, payload));
  register("chat.createAttachmentUpload", { viewerAllowed: true }, async (payload) =>
    createAgentChatAttachmentUpload(args, payload));
  register("chat.beginTempFileAttachment", { viewerAllowed: true }, async (payload) =>
    chunkedAttachments.begin({
      projectRoot: requireProjectRoot(args, "chat.beginTempFileAttachment"),
      filename: payload.filename,
      totalBytes: payload.totalBytes,
    }));
  register("chat.appendTempFileAttachmentChunk", { viewerAllowed: true }, async (payload) =>
    chunkedAttachments.append({ uploadId: payload.uploadId, base64: payload.base64 }));
  register("chat.finishTempFileAttachment", { viewerAllowed: true }, async (payload) =>
    chunkedAttachments.finish({ uploadId: payload.uploadId }));
  register("chat.abortTempFileAttachment", { viewerAllowed: true }, async (payload) =>
    chunkedAttachments.abort({ uploadId: payload.uploadId }));
  // Read side of the same contract: pulls any staged attachment back in bounded
  // slices so a client can preview a PDF or play a video it did not upload.
  // `chat.getImageDataUrl` cannot serve these — it sniffs for an image MIME and
  // rejects everything else.
  register("chat.getAttachmentChunk", { viewerAllowed: true }, async (payload) => {
    // Containment inside the PROJECT ROOT is not enough here. Unlike
    // `chat.getImageDataUrl`, this route returns raw bytes of anything it is
    // pointed at, so a project-root-relative `.env`, a credential file, or a
    // Git object would come back base64-encoded to any viewer-allowed client.
    // Every path this serves is a staged attachment, so the staging directory
    // is the real bound.
    const projectRoot = requireProjectRoot(args, "chat.getAttachmentChunk");
    const attachmentsDir = projectAttachmentsDir(projectRoot);
    const requested = resolveAllowedProjectPath(args, payload.path, "chat.getAttachmentChunk");
    let filePath: string;
    try {
      filePath = resolvePathWithinRoot(attachmentsDir, requested);
    } catch {
      throw new Error("Only staged chat attachments can be read.");
    }
    return readAttachmentChunk(filePath, payload.offset, payload.length);
  });
  register("chat.listDrafts", { viewerAllowed: true }, async () =>
    listDrafts(requireService(args.db, "Database not available.")));
  // The owner's paired phone, web client or desktop writes what its person
  // typed, as `chat.send` does: the draft's delivery counts as theirs. A
  // lane-share guest's (`context.author`) does not. Never read from `payload`.
  register("chat.createDraft", { viewerAllowed: true }, async (payload, context) =>
    createDraft(requireService(args.db, "Database not available."), payload, {
      author: context.author ?? null,
      createdByPerson: !context.author,
    }));
  register("chat.deleteDraft", { viewerAllowed: true }, async (payload) => {
    const id = typeof payload.id === "string" ? payload.id.trim() : "";
    if (!id) throw new Error("Missing draft id.");
    return deleteDraft(requireService(args.db, "Database not available."), id);
  });
  register("chat.updateDraft", { viewerAllowed: true }, async (payload, context) =>
    updateDraft(requireService(args.db, "Database not available."), payload, { byPerson: !context.author }));
  // Claim-first restore: the host deletes the row and hands back the text, and
  // a null result is the caller's signal that another machine got there first.
  register("chat.claimDraft", { viewerAllowed: true }, async (payload) => {
    const id = typeof payload.id === "string" ? payload.id.trim() : "";
    if (!id) throw new Error("Missing draft id.");
    return claimDraft(requireService(args.db, "Database not available."), id);
  });
  // Delivering takes the same exactly-once claim the scheduler does, so it
  // belongs to the chat service rather than the draft store.
  register("chat.sendDraftNow", { viewerAllowed: true }, async (payload) => {
    const id = typeof payload.id === "string" ? payload.id.trim() : "";
    if (!id) throw new Error("Missing draft id.");
    return await requireService(args.agentChatService, "Agent chat service not available.")
      .sendDraftNow(id);
  });
  // Thread comments: the user's pending notes on parts of an agent reply. The
  // host's chat service validates every field; these only route.
  register("chat.listThreadComments", { viewerAllowed: true }, async (payload) =>
    requireService(args.agentChatService, "Agent chat service not available.").listThreadComments({
      sessionId: requireString(payload.sessionId, "chat.listThreadComments requires sessionId."),
    }));
  register("chat.createThreadComment", { viewerAllowed: true }, async (payload, context) => {
    const anchor = normalizeThreadCommentAnchor(payload.anchor);
    if (!anchor) throw new Error("chat.createThreadComment requires the text or table row the comment is about.");
    return requireService(args.agentChatService, "Agent chat service not available.").createThreadComment({
      sessionId: requireString(payload.sessionId, "chat.createThreadComment requires sessionId."),
      messageKey: requireString(payload.messageKey, "chat.createThreadComment requires messageKey."),
      messageExcerpt: typeof payload.messageExcerpt === "string" ? payload.messageExcerpt : "",
      anchor,
      body: typeof payload.body === "string" ? payload.body : "",
      // The host cleans it (`normalizeThreadCommentClientId`); a lane-share guest's is dropped by its policy.
      ...(typeof payload.clientId === "string" ? { clientId: payload.clientId } : {}),
    }, { author: context.author ?? null });
  });
  register("chat.updateThreadComment", { viewerAllowed: true }, async (payload) =>
    requireService(args.agentChatService, "Agent chat service not available.").updateThreadComment({
      sessionId: requireString(payload.sessionId, "chat.updateThreadComment requires sessionId."),
      commentId: requireString(payload.commentId, "chat.updateThreadComment requires commentId."),
      ...(typeof payload.body === "string" ? { body: payload.body } : {}),
      ...(typeof payload.includeInNextSend === "boolean" ? { includeInNextSend: payload.includeInNextSend } : {}),
    }));
  register("chat.deleteThreadComment", { viewerAllowed: true }, async (payload) =>
    requireService(args.agentChatService, "Agent chat service not available.").deleteThreadComment({
      sessionId: requireString(payload.sessionId, "chat.deleteThreadComment requires sessionId."),
      commentId: requireString(payload.commentId, "chat.deleteThreadComment requires commentId."),
    }));
  register("chat.warmupModel", { viewerAllowed: true }, async (payload) =>
    requireService(args.agentChatService, "Agent chat service not available.").warmupModel(parseWarmupModelArgs(payload)));
  register("chat.launch", { viewerAllowed: true, queueable: true }, async (payload) => {
    const agentChatService = requireService(args.agentChatService, "Agent chat service not available.");
    const parsed = parseAgentChatLaunchArgs(payload);
    const session = await agentChatService.launchHeadless(await resolveChatCreateModel(agentChatService, parsed));
    return summarizeChatSessionForRemote(agentChatService, session);
  });
  // Tracked CLI launch (the Linear batch-launch path). Without it the web
  // client's launch resolved to `null` and reported a launch that never
  // spawned a pty.
  register("chat.launchCli", { viewerAllowed: true, queueable: true }, async (payload) => {
    const agentChatService = args.agentChatService;
    return launchAgentChatCli(parseAgentChatLaunchCliArgs(payload), {
      laneService: args.laneService,
      ptyService: args.ptyService,
      sessionActivityReportingEnabled: args.sessionActivityReportingEnabled,
      logger: args.logger,
      ...(agentChatService
        ? { pickAccount: (provider: string, modelId: string | null) => agentChatService.pickNewCliSessionAccount(provider, modelId) }
        : {}),
    });
  });
  // Auto-lane naming. It degrades to a deterministic name on the client, so an
  // unregistered action was survivable — but every web auto-created lane was
  // silently denied its AI-generated name.
  register("chat.generateAutoLaneIdentity", { viewerAllowed: true }, async (payload) =>
    requireService(args.agentChatService, "Agent chat service not available.")
      .generateAutoLaneIdentity(parseSuggestLaneNameArgs(payload)));
  // "Auto-fill" for a branch pattern's custom variables (web and phone).
  register("chat.resolveBranchVars", { viewerAllowed: true }, async (payload) =>
    requireService(args.agentChatService, "Agent chat service not available.")
      .resolveBranchVars(parseResolveLaneBranchVarsArgs(payload)));
  register("chat.getImageDataUrl", { viewerAllowed: true }, async (payload) => {
    const filePath = resolveAllowedProjectPath(args, payload.path, "chat.getImageDataUrl");
    const { dataUrl } = await readImageFileAsDataUrl(filePath, { logger: args.logger });
    return { dataUrl };
  });
  register("chat.listSessions", { viewerAllowed: true }, async (payload) => {
    const agentChatService = requireService(args.agentChatService, "Agent chat service not available.");
    const parsed = parseAgentChatListArgs(payload);
    return agentChatService.listSessions(parsed.laneId, {
      includeAutomation: parsed.includeAutomation,
      includeArchived: parsed.includeArchived,
      includeIdentity: parsed.includeIdentity,
    });
  });
  register("chat.getSummary", { viewerAllowed: true }, async (payload) =>
    requireService(args.agentChatService, "Agent chat service not available.").getSessionSummary(parseAgentChatGetSummaryArgs(payload).sessionId));
  register("chat.createScheduledWork", { viewerAllowed: false, queueable: false }, async (payload) => {
    const recurring = asOptionalBoolean(payload.recurring);
    const reason = asTrimmedString(payload.reason);
    if (payload.cron != null && (typeof payload.cron !== "string" || payload.cron.trim().length === 0)) {
      throw new Error("chat.createScheduledWork cron must be a non-empty string.");
    }
    if (payload.runAt != null && (typeof payload.runAt !== "string" || payload.runAt.trim().length === 0)) {
      throw new Error("chat.createScheduledWork runAt must be a non-empty string.");
    }
    const cron = asTrimmedString(payload.cron);
    const runAt = asTrimmedString(payload.runAt);
    if (payload.delaySeconds != null && typeof payload.delaySeconds !== "number") {
      throw new Error("chat.createScheduledWork delaySeconds must be a number.");
    }
    const base = {
      sessionId: requireString(payload.sessionId, "chat.createScheduledWork requires sessionId."),
      prompt: requireString(payload.prompt, "chat.createScheduledWork requires prompt."),
      ...(reason ? { reason } : {}),
    };
    const scheduleInputCount = Number(Boolean(cron))
      + Number(Boolean(runAt))
      + Number(typeof payload.delaySeconds === "number");
    if (scheduleInputCount !== 1) {
      throw new Error("chat.createScheduledWork requires exactly one of cron, runAt, or delaySeconds.");
    }
    let createArgs: AgentChatCreateScheduledWorkArgs;
    if (cron) {
      createArgs = {
        ...base,
        cron,
        ...(recurring !== undefined ? { recurring } : {}),
      };
    } else if (runAt) {
      if (recurring === true) {
        throw new Error("chat.createScheduledWork runAt schedules cannot recur.");
      }
      createArgs = { ...base, runAt, recurring: false };
    } else if (typeof payload.delaySeconds === "number") {
      if (recurring === true) {
        throw new Error("chat.createScheduledWork delaySeconds schedules cannot recur.");
      }
      createArgs = { ...base, delaySeconds: payload.delaySeconds, recurring: false };
    } else {
      throw new Error("chat.createScheduledWork requires delaySeconds.");
    }
    return requireService(args.agentChatService, "Agent chat service not available.").createScheduledWork(createArgs);
  });
  register("chat.listScheduledWork", { viewerAllowed: true, queueable: false }, async (payload) => {
    const sessionId = asTrimmedString(payload.sessionId);
    return requireService(args.agentChatService, "Agent chat service not available.").listScheduledWork({
      ...(sessionId ? { sessionId } : {}),
      ...(payload.includeTerminal === true ? { includeTerminal: true } : {}),
    });
  });
  register("chat.cancelScheduledWork", { viewerAllowed: true, queueable: false }, async (payload) =>
    requireService(args.agentChatService, "Agent chat service not available.").cancelScheduledWork({
      sessionId: requireString(payload.sessionId, "chat.cancelScheduledWork requires sessionId."),
      scheduleId: requireString(payload.scheduleId, "chat.cancelScheduledWork requires scheduleId."),
    }));
  // Owner-only: unlike cancelling a row, resuming now spends a provider turn.
  register("chat.resumeUsageLimitNow", { viewerAllowed: false, queueable: false }, async (payload) =>
    requireService(args.agentChatService, "Agent chat service not available.").resumeUsageLimitNow({
      sessionId: requireString(payload.sessionId, "chat.resumeUsageLimitNow requires sessionId."),
    }));
  // Owner-only for the same reason: it starts a turn on another account.
  register("chat.continueUsageLimitOnAlternate", { viewerAllowed: false, queueable: false }, async (payload) =>
    requireService(args.agentChatService, "Agent chat service not available.").continueUsageLimitOnAlternate({
      sessionId: requireString(payload.sessionId, "chat.continueUsageLimitOnAlternate requires sessionId."),
    }));
  // The owner's own controller devices only (the phone's Chat Info account
  // row): it changes which login pays for the chat's next turn, but spends
  // nothing itself.
  register("chat.switchAccount", { viewerAllowed: false, controllerAllowed: true, queueable: false }, async (payload) =>
    requireService(args.agentChatService, "Agent chat service not available.").switchAccount({
      sessionId: requireString(payload.sessionId, "chat.switchAccount requires sessionId."),
      instanceId: requireString(payload.instanceId, "chat.switchAccount requires instanceId."),
    }));
  // The chat's fallback chain (the web client's editor). Owner devices only,
  // like the account switch: it decides which model and login a limit moves to.
  register("chat.getFallbackChain", { viewerAllowed: false, controllerAllowed: true, queueable: false }, async (payload) =>
    requireService(args.agentChatService, "Agent chat service not available.").getFallbackChain({
      sessionId: requireString(payload.sessionId, "chat.getFallbackChain requires sessionId."),
    }));
  register("chat.setFallbackChain", { viewerAllowed: false, controllerAllowed: true, queueable: false }, async (payload) => {
    // `chain: null` clears it; a person's call, so no runtime actor.
    if (payload.chain !== null && !isRecord(payload.chain)) {
      throw new Error("chat.setFallbackChain requires chain (an object, or null to clear it).");
    }
    return requireService(args.agentChatService, "Agent chat service not available.").setFallbackChain({
      sessionId: requireString(payload.sessionId, "chat.setFallbackChain requires sessionId."),
      chain: payload.chain as AgentChatSetFallbackChainArgs["chain"],
    });
  });
  register("chat.setScheduledWorkPaused", { viewerAllowed: true, queueable: false }, async (payload) => {
    const paused = asOptionalBoolean(payload.paused);
    if (paused === undefined) throw new Error("chat.setScheduledWorkPaused requires paused.");
    return requireService(args.agentChatService, "Agent chat service not available.").setScheduledWorkPaused({
      sessionId: requireString(payload.sessionId, "chat.setScheduledWorkPaused requires sessionId."),
      paused,
    });
  });
  register("chat.setScheduledWorkItemPaused", { viewerAllowed: true, queueable: false }, async (payload) => {
    const paused = asOptionalBoolean(payload.paused);
    if (paused === undefined) throw new Error("chat.setScheduledWorkItemPaused requires paused.");
    return requireService(args.agentChatService, "Agent chat service not available.").setScheduledWorkItemPaused({
      sessionId: requireString(payload.sessionId, "chat.setScheduledWorkItemPaused requires sessionId."),
      scheduleId: requireString(payload.scheduleId, "chat.setScheduledWorkItemPaused requires scheduleId."),
      paused,
    });
  });
  register("chat.runScheduledWorkNow", { viewerAllowed: true, queueable: false }, async (payload) =>
    requireService(args.agentChatService, "Agent chat service not available.").runScheduledWorkNow({
      sessionId: requireString(payload.sessionId, "chat.runScheduledWorkNow requires sessionId."),
      scheduleId: requireString(payload.scheduleId, "chat.runScheduledWorkNow requires scheduleId."),
    }));
  register("chat.getChatEventHistory", { viewerAllowed: true, observesAbort: true }, async (payload, context): Promise<AgentChatEventHistorySnapshot> => {
    const agentChatService = requireService(args.agentChatService, "Agent chat service not available.");
    const sessionId = requireString(payload.sessionId, "chat.getChatEventHistory requires sessionId.");
    const maxEvents = asOptionalNumber(payload.maxEvents);
    const maxBytes = asOptionalNumber(payload.maxBytes);
    const afterOffset = asOptionalNumber(payload.afterOffset);
    const historyGeneration = asOptionalNumber(payload.historyGeneration);
    const options = {
      ...(maxEvents != null ? { maxEvents } : {}),
      ...(maxBytes != null ? { maxBytes } : {}),
      ...(afterOffset != null && historyGeneration != null ? { afterOffset, historyGeneration } : {}),
      ...(context.signal ? { signal: context.signal } : {}),
    };
    const historyOptions = Object.keys(options).length > 0 ? options : undefined;
    return await agentChatService.getChatEventHistory(sessionId, historyOptions);
  });
  register("chat.openBundle", { viewerAllowed: true, observesAbort: true }, async (payload, context) => {
    const agentChatService = requireService(args.agentChatService, "Agent chat service not available.");
    const sessionId = requireString(payload.sessionId, "chat.openBundle requires sessionId.");
    const laneId = asTrimmedString(payload.laneId) ?? undefined;
    const maxEvents = asOptionalNumber(payload.maxEvents);
    const maxBytes = asOptionalNumber(payload.maxBytes);
    const afterOffset = asOptionalNumber(payload.afterOffset);
    const historyGeneration = asOptionalNumber(payload.historyGeneration);
    const includeSummary = payload.includeSummary === true;
    const includeSessions = payload.includeSessions === true;
    const includeAiStatus = payload.includeAiStatus === true;
    const includeProjectConfig = payload.includeProjectConfig === true;
    const includeSlashCommands = payload.includeSlashCommands === true;
    const historyOptionsObj = {
      ...(maxEvents != null ? { maxEvents } : {}),
      ...(maxBytes != null ? { maxBytes } : {}),
      ...(afterOffset != null && historyGeneration != null ? { afterOffset, historyGeneration } : {}),
      ...(context.signal ? { signal: context.signal } : {}),
    };
    const historyOptions = Object.keys(historyOptionsObj).length > 0 ? historyOptionsObj : undefined;

    const historyPromise = agentChatService.getChatEventHistory(sessionId, historyOptions);
    const summaryPromise = includeSummary && typeof agentChatService.getSessionSummary === "function"
      ? Promise.resolve().then(() => agentChatService.getSessionSummary(sessionId)).catch(() => null)
      : Promise.resolve(undefined);
    const sessionsPromise = includeSessions && typeof agentChatService.listSessions === "function"
      ? Promise.resolve().then(() => agentChatService.listSessions(laneId)).catch(() => undefined)
      : Promise.resolve(undefined);
    const aiStatusPromise = includeAiStatus && args.aiIntegrationService
      ? runAiStatusWithTimeout(
        () => buildAiSettingsStatus(args.aiIntegrationService, { force: false }),
        context.signal,
      ).catch(() => undefined)
      : Promise.resolve(undefined);
    const projectConfigPromise = includeProjectConfig && args.projectConfigService
      ? Promise.resolve()
        .then(() => redactProjectConfigSnapshotForRemote(args.projectConfigService!.get()))
        .catch(() => undefined)
      : Promise.resolve(undefined);
    const slashCommandsPromise = includeSlashCommands && typeof agentChatService.getSlashCommands === "function"
      ? Promise.resolve()
        .then(async () => (await agentChatService.getSlashCommands(parseAgentChatSlashCommandsArgs({ ...payload, sessionId }))).slice(0, 200))
        .catch(() => undefined)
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
  });
  register("chat.getTranscript", { viewerAllowed: true, observesAbort: true }, async (payload, context) => {
    const agentChatService = requireService(args.agentChatService, "Agent chat service not available.");
    const parsed = parseGetTranscriptArgs(payload);
    const limit = Math.max(1, Math.min(TRANSCRIPT_PAGE_MAX_LIMIT, Math.floor(parsed.limit ?? TRANSCRIPT_PAGE_DEFAULT_LIMIT)));
    const maxChars = Math.max(200, Math.min(TRANSCRIPT_PAGE_MAX_CHARS, Math.floor(parsed.maxChars ?? TRANSCRIPT_PAGE_DEFAULT_MAX_CHARS)));
    if (parsed.cursorKind !== "byte") {
      if (parsed.cursor == null) {
        const result = await agentChatService.getChatTranscript({
          sessionId: parsed.sessionId,
          limit,
          maxChars,
          ...(context.signal ? { signal: context.signal } : {}),
        });
        const oldestReturnedIndex = result.totalEntries - result.entries.length;
        return {
          ...result,
          nextCursor: oldestReturnedIndex > 0 ? String(oldestReturnedIndex) : null,
        };
      }
      const allEntries = await agentChatService.readTranscript(
        parsed.sessionId,
        undefined,
        undefined,
        context.signal,
      );
      const end = Math.max(0, Math.min(parsed.cursor, allEntries.length));
      const start = Math.max(0, end - limit);
      const { entries, truncated } = boundTranscriptEntriesByChars(allEntries.slice(start, end), maxChars);
      const oldestReturnedIndex = end - entries.length;
      const hasMore = oldestReturnedIndex > 0 && entries.length > 0;
      return {
        sessionId: parsed.sessionId,
        entries,
        truncated: truncated || hasMore,
        totalEntries: allEntries.length,
        nextCursor: hasMore ? String(oldestReturnedIndex) : null,
      };
    }
    const page = await agentChatService.getChatTranscriptPage({
      sessionId: parsed.sessionId,
      ...(parsed.cursor != null ? { beforeOffset: parsed.cursor } : {}),
      limit,
      maxChars,
      ...(context.signal ? { signal: context.signal } : {}),
    });
    return {
      ...page,
      nextCursor: page.nextCursor == null ? null : String(page.nextCursor),
    };
  });
  register("chat.getSubagentTranscript", { viewerAllowed: true, queueable: false, observesAbort: true }, async (payload, context) => {
    const agentChatService = requireService(args.agentChatService, "Agent chat service not available.");
    const parsed = parseAgentChatSubagentTranscriptArgs(payload);
    return context.signal
      ? agentChatService.getSubagentTranscript(parsed, context.signal)
      : agentChatService.getSubagentTranscript(parsed);
  });
  register("chat.getMainTranscript", { viewerAllowed: true, queueable: false, observesAbort: true }, async (payload) =>
    requireService(args.agentChatService, "Agent chat service not available.").getMainTranscript(
      parseAgentChatMainTranscriptArgs(payload),
    ));
  // A chat's or a tracked agent CLI's open cards (`cliCardInputs.ts`): the web
  // client's CLI surface lists them to answer them.
  register("chat.listPendingInputs", { viewerAllowed: true, queueable: false }, async (payload) =>
    requireService(args.agentChatService, "Agent chat service not available.").listPendingInputs({
      sessionId: requireString(payload.sessionId, "chat.listPendingInputs requires sessionId."),
    }));
  // What the chat's runtime can show (subagents, review mode). The web
  // client's adapter already asks for it and fell back to "nothing" when no
  // host served it.
  register("chat.getSessionCapabilities", { viewerAllowed: true, queueable: false }, async (payload) =>
    requireService(args.agentChatService, "Agent chat service not available.").getSessionCapabilities({
      sessionId: requireString(payload.sessionId, "chat.getSessionCapabilities requires sessionId."),
    }));
  register("chat.listSubagents", { viewerAllowed: true, queueable: false, observesAbort: true }, async (payload, context) => {
    const agentChatService = requireService(args.agentChatService, "Agent chat service not available.");
    const parsed = parseAgentChatSubagentListArgs(payload);
    return context.signal
      ? agentChatService.listSubagents(parsed, context.signal)
      : agentChatService.listSubagents(parsed);
  });
  const getChatEventHistoryPage = async (
    payload: Record<string, unknown>,
    context: SyncRemoteCommandExecutionContext,
  ) => {
    const agentChatService = requireService(args.agentChatService, "Agent chat service not available.");
    const sessionId = requireString(payload.sessionId, "chat.getChatEventHistoryPage requires sessionId.");
    const beforeOffset = typeof payload.beforeOffset === "number" && Number.isFinite(payload.beforeOffset)
      ? payload.beforeOffset
      : 0;
    const maxBytes = typeof payload.maxBytes === "number" && Number.isFinite(payload.maxBytes) && payload.maxBytes > 0
      ? payload.maxBytes
      : undefined;
    // chatLogV2 durable cursor, same meaning as `chat_history.beforeSequence`:
    // rows with `sequence < beforeSequence`, taking precedence over the byte
    // cursor. Advertised as the `chatHistoryPageBySequence` hello feature.
    const beforeSequence = historyPageBeforeSequence(payload.beforeSequence);
    // A window around one event (a search hit), or the newer page from a byte
    // cursor. A host that predates them ignores both and answers the older page.
    const aroundSequence = historyPageBeforeSequence(payload.aroundSequence);
    const afterOffset = historyPageBeforeSequence(payload.afterOffset);
    return await agentChatService.getChatEventHistoryPage(sessionId, {
      beforeOffset,
      ...(beforeSequence != null ? { beforeSequence } : {}),
      ...(aroundSequence != null ? { aroundSequence } : {}),
      ...(afterOffset != null ? { afterOffset } : {}),
      ...(maxBytes != null ? { maxBytes } : {}),
      ...(context.signal ? { signal: context.signal } : {}),
    });
  };
  // Byte-offset transcript pagination for chat event envelopes (scroll-back
  // beyond the hydrated tail). The canonical action mirrors the desktop
  // ADE action surface; the legacy agentChat.* name remains for older mobile
  // clients that learned the first sync-only spelling.
  register("chat.getChatEventHistoryPage", { viewerAllowed: true, observesAbort: true }, getChatEventHistoryPage);
  register("agentChat.getEventHistoryPage", { viewerAllowed: true, observesAbort: true }, getChatEventHistoryPage);
  register("chat.create", { viewerAllowed: true, queueable: true }, async (payload) => {
    const agentChatService = requireService(args.agentChatService, "Agent chat service not available.");
    const parsed = parseAgentChatCreateArgs(payload);
    const session = await agentChatService.createSession(await resolveChatCreateModel(agentChatService, parsed));
    return summarizeChatSessionForRemote(agentChatService, session);
  });
  // New-lane launches (shared/types/chatLaunch.ts). Not queueable: the phone
  // shows the launch optimistically and offers Retry, and a lane appearing
  // minutes later from an offline outbox would surprise everyone.
  const requireChatLaunchService = () => requireService(args.chatLaunchService, "New-lane launches are not available on this host.");
  // The lane it makes is the person's, as for `lanes.create`.
  register("chat.startLaunch", { viewerAllowed: true }, async (payload) =>
    requireChatLaunchService().start(parseChatLaunchArgs({ ...withoutClientRuntimeActor(payload), createdBy: { kind: "person" } })));
  register("chat.getLaunch", { viewerAllowed: true }, async (payload) =>
    requireChatLaunchService().get(parseChatLaunchIdArgs(payload, "chat.getLaunch")));
  register("chat.listLaunches", { viewerAllowed: true }, async () => args.chatLaunchService?.list() ?? []);
  register("chat.cancelLaunch", { viewerAllowed: true }, async (payload) =>
    requireChatLaunchService().cancel(parseChatLaunchIdArgs(payload, "chat.cancelLaunch")));
  register("chat.retryLaunch", { viewerAllowed: true }, async (payload) =>
    requireChatLaunchService().retry(parseChatLaunchIdArgs(payload, "chat.retryLaunch")));
  register("chat.startLaunchNow", { viewerAllowed: true }, async (payload) =>
    requireChatLaunchService().startNow(parseChatLaunchIdArgs(payload, "chat.startLaunchNow")));
  register("chat.queueLaunchMessage", { viewerAllowed: true }, async (payload) =>
    requireChatLaunchService().queueMessage(parseChatLaunchQueueMessageArgs(payload)));
  register("chat.completeLaunchClient", { viewerAllowed: true }, async (payload) =>
    requireChatLaunchService().completeClient(parseChatLaunchCompleteClientArgs(payload)));
  register("chat.send", { viewerAllowed: true, queueable: true }, async (payload, context) => {
    // A paired controller sends what its user typed, like `chat.steer`.
    const sendArgs = withExpectedTurn(
      withGuestAgentNote({ ...parseAgentChatSendArgs(payload), sentByUser: true }, context),
      context,
    );
    // A phone or web message: no desktop is the one being talked from now.
    noteSessionInputOrigin(sendArgs.sessionId, null);
    const result = await requireService(args.agentChatService, "Agent chat service not available.").sendMessage(
      sendArgs,
      { awaitDispatch: false, routeActiveToSteer: true, ...(context.author ? { author: context.author } : {}) },
    );
    return isRecord(result) ? { ...result, ok: true } : { ok: true };
  });
  register("chat.interrupt", { viewerAllowed: true, queueable: false }, async (payload, context) => {
    const result = await requireService(args.agentChatService, "Agent chat service not available.")
      .interrupt(withExpectedTurn(parseAgentChatInterruptArgs(payload), context));
    return { ...result, ok: true };
  });
  register("chat.interruptWithQueueMode", { viewerAllowed: true, queueable: false }, async (payload) => {
    const result = await requireService(args.agentChatService, "Agent chat service not available.").interrupt(parseAgentChatInterruptArgs(payload));
    return { ...result, ok: true };
  });
  register("chat.restartSession", { viewerAllowed: true, queueable: false }, async (payload) => {
    const result = await requireService(args.agentChatService, "Agent chat service not available.")
      .restartSession({
        sessionId: requireString(payload.sessionId, "chat.restartSession requires sessionId."),
        ...(payload.stopFirst === true ? { stopFirst: true } : {}),
        ...(payload.afterTurn === true ? { afterTurn: true } : {}),
      });
    return { ...result, ok: true };
  });
  register("chat.stopTask", { viewerAllowed: true, queueable: false }, async (payload) => {
    const result = await requireService(args.agentChatService, "Agent chat service not available.")
      .stopTask(parseAgentChatStopTaskArgs(payload));
    return { ...result, ok: true };
  });
  register("chat.restoreCancelledQueue", { viewerAllowed: true, queueable: false }, async (payload) => {
    const result = await requireService(args.agentChatService, "Agent chat service not available.")
      .restoreCancelledQueue(parseAgentChatRestoreCancelledQueueArgs(payload));
    return { ...result, ok: true };
  });
  register("chat.recoverCodexTurn", { viewerAllowed: true, queueable: false }, async (payload) =>
    requireService(args.agentChatService, "Agent chat service not available.")
      .recoverCodexTurn(parseAgentChatRecoverCodexTurnArgs(payload)));
  register("chat.recoverTurn", { viewerAllowed: true, queueable: false }, async (payload) =>
    requireService(args.agentChatService, "Agent chat service not available.")
      .recoverTurn(parseAgentChatRecoverTurnArgs(payload)));
  register("chat.resolveUnprocessedMessage", { viewerAllowed: true, queueable: false }, async (payload) =>
    requireService(args.agentChatService, "Agent chat service not available.")
      .resolveUnprocessedMessage(parseAgentChatResolveUnprocessedMessageArgs(payload)));
  register("chat.reactToMessage", { viewerAllowed: true, queueable: false }, async (payload) => {
    const rawEmoji = payload.emoji;
    const emoji = rawEmoji === null || rawEmoji === "" ? null : normalizeChatReactionEmoji(rawEmoji);
    if (rawEmoji !== null && rawEmoji !== "" && !emoji) {
      throw new Error("chat.reactToMessage requires an emoji from the set or null to remove.");
    }
    const part = payload.part == null ? undefined : normalizeChatReactionPart(payload.part);
    if (payload.part != null && !part) {
      throw new Error("chat.reactToMessage received an invalid reaction part.");
    }
    // The service checks the target against the transcript.
    return await requireService(args.agentChatService, "Agent chat service not available.").reactToMessage({
      sessionId: requireString(payload.sessionId, "chat.reactToMessage requires sessionId."),
      targetKey: requireString(payload.targetKey, "chat.reactToMessage requires targetKey."),
      emoji,
      ...(part ? { part } : {}),
    });
  });
  register("chat.steer", { viewerAllowed: true, queueable: false }, async (payload, context) => {
    const agentChatService = requireService(args.agentChatService, "Agent chat service not available.");
    const steerArgs = withExpectedTurn(withGuestAgentNote(parseAgentChatSteerArgs(payload), context), context);
    const result = context.author
      ? await agentChatService.steerUserMessage(steerArgs, { author: context.author })
      : await agentChatService.steerUserMessage(steerArgs);
    return isRecord(result) ? { ...result, ok: true } : { ok: true };
  });
  // Text for a running agent CLI from a phone or the web: typed now when its
  // prompt is free, else held on this host and typed when it is (neither
  // client keeps a queue of its own). Queueable, so an offline phone's send
  // goes out on reconnect. Lane share guests are not offered it.
  register("chat.typeIntoCli", { viewerAllowed: true, queueable: true }, async (payload) => {
    const agentChatService = requireService(args.agentChatService, "Agent chat service not available.");
    const sessionId = requireString(payload.sessionId, "chat.typeIntoCli requires sessionId.");
    const text = requireString(payload.text, "chat.typeIntoCli requires text.");
    const result = await agentChatService.typeIntoAgentCliWhenFree({
      sessionId,
      text,
      holdUntilFree: payload.holdUntilFree !== false,
      ...(typeof payload.clientMessageId === "string" && payload.clientMessageId.trim()
        ? { clientMessageId: payload.clientMessageId.trim().slice(0, 128) }
        : {}),
    });
    return { ok: true, outcome: result.outcome, ...(result.typedAtOnce ? { typedAtOnce: true } : {}) };
  });
  register("chat.cancelSteer", { viewerAllowed: true, queueable: false }, async (payload) => {
    await requireService(args.agentChatService, "Agent chat service not available.").cancelSteer(parseAgentChatCancelSteerArgs(payload));
    return { ok: true };
  });
  register("chat.editSteer", { viewerAllowed: true, queueable: false }, async (payload) => {
    await requireService(args.agentChatService, "Agent chat service not available.").editSteer(parseAgentChatEditSteerArgs(payload));
    return { ok: true };
  });
  register("chat.moveSteer", { viewerAllowed: true, queueable: false }, async (payload) => {
    await requireService(args.agentChatService, "Agent chat service not available.").moveSteer(parseAgentChatMoveSteerArgs(payload));
    return { ok: true };
  });
  register("chat.dispatchSteer", { viewerAllowed: true, queueable: false }, async (payload) => {
    const result = await requireService(args.agentChatService, "Agent chat service not available.").dispatchSteer(parseAgentChatDispatchSteerArgs(payload));
    return { ok: true, dispatchedAt: result.dispatchedAt, ...(result.reason ? { reason: result.reason } : {}) };
  });
  register("chat.cancelDispatchedSteer", { viewerAllowed: true, queueable: false }, async (payload) => {
    const result = await requireService(args.agentChatService, "Agent chat service not available.").cancelDispatchedSteer(parseAgentChatCancelDispatchedSteerArgs(payload));
    return { ok: true, cancelled: result.cancelled };
  });
  register("chat.approve", { viewerAllowed: true, queueable: false }, async (payload) => {
    await requireService(args.agentChatService, "Agent chat service not available.").approveToolUse(parseAgentChatApproveArgs(payload));
    return { ok: true };
  });
  register("chat.respondToInput", { viewerAllowed: true, queueable: false }, async (payload) => {
    const result = await requireService(args.agentChatService, "Agent chat service not available.")
      .respondToInput(parseAgentChatRespondToInputArgs(payload));
    // The plan handoff answers with the chat it created so the phone and the web
    // client can open it; every other answer is a plain acknowledgement.
    return result?.implementationSessionId
      ? { ok: true, implementationSessionId: result.implementationSessionId }
      : { ok: true };
  });
  // Throwing a non-blocking question away. Viewer-allowed for the same reason
  // answering one is: it changes nothing on disk and nothing in the repo, and a
  // viewer looking at a card they cannot clear is the state this removes.
  register("chat.dismissPendingInput", { viewerAllowed: true, queueable: false }, async (payload) => {
    await requireService(args.agentChatService, "Agent chat service not available.").dismissPendingInput({
      sessionId: requireString(payload.sessionId, "chat.dismissPendingInput requires sessionId."),
      itemId: requireString(payload.itemId, "chat.dismissPendingInput requires itemId."),
    });
    return { ok: true };
  });
  // Restart: fired by iOS Live Activity + Attention Drawer "Restart" pill on
  // a failed agent. Keep this explicit failure-recovery action distinct from
  // ordinary continuation, which is handled by chat.send.
  register("chat.restart", { viewerAllowed: true, queueable: true }, async (payload) =>
    requireService(args.agentChatService, "Agent chat service not available.").resumeSession({
      sessionId: requireString(payload.sessionId, "chat.restart requires sessionId."),
    }));
  register("chat.updateSession", { viewerAllowed: true, queueable: true }, async (payload) =>
    requireService(args.agentChatService, "Agent chat service not available.").updateSession(parseAgentChatUpdateSessionArgs(payload)));
  register("chat.regenerateSessionMetadata", { viewerAllowed: true, queueable: false }, async (payload) =>
    requireService(args.agentChatService, "Agent chat service not available.").regenerateSessionMetadata(
      parseAgentChatRegenerateSessionMetadataArgs(payload),
    ));
  register("chat.setSpawnKind", { viewerAllowed: true, queueable: true }, async (payload) =>
    requireService(args.agentChatService, "Agent chat service not available.").setSpawnKind(parseAgentChatSetSpawnKindArgs(payload)));
  register("chat.dismissSubagentTakeoverPrompt", { viewerAllowed: true, queueable: true }, async (payload) =>
    requireService(args.agentChatService, "Agent chat service not available.").dismissSubagentTakeoverPrompt(
      parseAgentChatDismissSubagentTakeoverPromptArgs(payload),
    ));
  register("chat.getCodexGoal", { viewerAllowed: true, queueable: false }, async (payload) =>
    requireService(args.agentChatService, "Agent chat service not available.").getCodexGoal(parseAgentChatCodexGetGoalArgs(payload)));
  register("chat.setCodexGoal", { viewerAllowed: true, queueable: false }, async (payload) =>
    requireService(args.agentChatService, "Agent chat service not available.").setCodexGoal(parseAgentChatCodexSetGoalArgs(payload)));
  register("chat.setCodexGoalStatus", { viewerAllowed: true, queueable: false }, async (payload) =>
    requireService(args.agentChatService, "Agent chat service not available.").setCodexGoalStatus(parseAgentChatCodexSetGoalStatusArgs(payload)));
  register("chat.clearCodexGoal", { viewerAllowed: true, queueable: false }, async (payload) =>
    requireService(args.agentChatService, "Agent chat service not available.").clearCodexGoal(parseAgentChatCodexClearGoalArgs(payload)));
  // One goal action per concept, every provider with goals (the iPhone's goal card).
  register("chat.setGoal", { viewerAllowed: true, queueable: false }, async (payload) =>
    requireService(args.agentChatService, "Agent chat service not available.").setGoal(parseAgentChatGoalArgs(payload, "chat.setGoal", true)));
  register("chat.editGoal", { viewerAllowed: true, queueable: false }, async (payload) =>
    requireService(args.agentChatService, "Agent chat service not available.").editGoal(parseAgentChatGoalArgs(payload, "chat.editGoal", true)));
  register("chat.pauseGoal", { viewerAllowed: true, queueable: false }, async (payload) =>
    requireService(args.agentChatService, "Agent chat service not available.").pauseGoal(parseAgentChatGoalArgs(payload, "chat.pauseGoal", false)));
  register("chat.resumeGoal", { viewerAllowed: true, queueable: false }, async (payload) =>
    requireService(args.agentChatService, "Agent chat service not available.").resumeGoal(parseAgentChatGoalArgs(payload, "chat.resumeGoal", false)));
  register("chat.clearGoal", { viewerAllowed: true, queueable: false }, async (payload) =>
    requireService(args.agentChatService, "Agent chat service not available.").clearGoal(parseAgentChatGoalArgs(payload, "chat.clearGoal", false)));
  register("chat.archive", { viewerAllowed: true, queueable: true }, async (payload) => {
    await requireService(args.agentChatService, "Agent chat service not available.").archiveSession(parseAgentChatArchiveArgs(payload, "chat.archive"));
    return { ok: true };
  });
  register("chat.unarchive", { viewerAllowed: true, queueable: true }, async (payload) => {
    await requireService(args.agentChatService, "Agent chat service not available.").unarchiveSession(parseAgentChatArchiveArgs(payload, "chat.unarchive"));
    return { ok: true };
  });
  // Recently deleted chats (Settings). Not queued: each answer is shown at once.
  register("chat.listDeleted", { viewerAllowed: true }, async (payload) =>
    requireService(args.agentChatService, "Agent chat service not available.").listDeletedChats({
      ...(typeof payload.query === "string" ? { query: payload.query } : {}),
    }));
  register("chat.getDeletedDetail", { viewerAllowed: true }, async (payload) =>
    requireService(args.agentChatService, "Agent chat service not available.").getDeletedChatDetail({
      id: requireString(payload.id, "chat.getDeletedDetail requires id."),
      ...(typeof payload.before === "string" && payload.before ? { before: payload.before } : {}),
    }));
  register("chat.reopenDeleted", { viewerAllowed: true }, async (payload) => {
    const laneId = asTrimmedString(payload.laneId);
    return requireService(args.agentChatService, "Agent chat service not available.").reopenDeletedChat({
      id: requireString(payload.id, "chat.reopenDeleted requires id."),
      ...(laneId ? { laneId } : {}),
    });
  });
  register("chat.removeDeleted", { viewerAllowed: true }, async (payload) =>
    requireService(args.agentChatService, "Agent chat service not available.").removeDeletedChats({
      ids: asStringArray(payload.ids),
    }));
  register("chat.delete", { viewerAllowed: true, queueable: true }, async (payload) => {
    const result = await requireService(args.agentChatService, "Agent chat service not available.").deleteSession(parseAgentChatArchiveArgs(payload, "chat.delete"));
    // `recoverable`: whether Recently deleted holds it, so the client offers Undo.
    return { ok: true, recoverable: result?.recoverable !== false };
  });
  register("chat.getLaunchDefaults", { viewerAllowed: true }, async () =>
    requireService(args.agentChatService, "Agent chat service not available.").getLaunchDefaults());
  register("chat.models", { viewerAllowed: true }, async (payload) =>
    requireService(args.agentChatService, "Agent chat service not available.").getAvailableModels(parseChatModelsArgs(payload)));
  register("chat.modelCatalog", { viewerAllowed: true }, async (payload, context) => {
    const service = requireService(args.agentChatService, "Agent chat service not available.");
    const catalogArgs = parseChatModelCatalogArgs(payload);
    // One provider's models asked for: its missing agent starts downloading
    // here. A viewer reads the catalog but starts no download, as
    // `ai.pinnedToolDownload` is a controller's.
    if (context.controller === true) (await agentToolSignInFetch()).requestAgentToolForCatalogRead(catalogArgs);
    return service.getModelCatalog(catalogArgs);
  });

}

/**
 * A history page cursor (`beforeSequence`, `aroundSequence`, `afterOffset`):
 * a non-negative integer, else absent.
 */
export function historyPageBeforeSequence(value: unknown): number | null {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : null;
}

function registerPersonalChatRemoteCommands({ args, register }: RemoteCommandRegistrationDeps): void {
  const scope = args.personalChatScope;
  if (!scope) return;
  for (const action of PERSONAL_CHAT_ACTIONS) {
    const observesAbort = action === "read"
      || action === "getEventHistory"
      || action === "getEventHistoryPage";
    register(
      `personalChats.${action}`,
      {
        viewerAllowed: isPersonalChatActionViewerAllowed(action),
        queueable: isPersonalChatActionQueueable(action),
        ...(observesAbort ? { observesAbort: true } : {}),
      },
      async (payload, context) => (
        await (
          context.signal
            ? scope.call(action, payload, context.signal)
            : scope.call(action, payload)
        )
      ).result,
      "runtime",
    );
  }
  register(
    "personalChats.streamEvents",
    { viewerAllowed: true, queueable: false },
    async (payload) => await scope.streamEvents(payload),
    "runtime",
  );
}

/**
 * This machine's load and memory stress, for Settings › Machines and the
 * memory warning in DAEX Web and on the phone: the same readers, with the same
 * caches, the `machine_stats` action domain uses (`adeActions/registry.ts`).
 * Machine-level, so they answer the same from any project scope.
 */
function registerMachineStatsRemoteCommands({ args, register }: RemoteCommandRegistrationDeps): void {
  for (const { action, policy, scope } of machineStatsRemoteCommandDescriptors()) {
    if (!isMachineStatsRemoteCommandAction(action)) continue;
    register(
      action,
      policy,
      async (payload) => await runMachineStatsRemoteCommand(action, payload, args.logger),
      scope,
    );
  }
}

/**
 * "Update & restart" for this machine, from a phone or browser on the project
 * host's socket. Registered only on a brain that can update itself.
 */
function registerMachineUpdateRemoteCommands({ register }: RemoteCommandRegistrationDeps): void {
  // The descriptors the hello advertises; none when this brain cannot update itself.
  for (const { action, policy, scope } of machineUpdateRemoteCommandDescriptors()) {
    if (!isMachineUpdateRemoteCommandAction(action)) continue;
    register(
      action,
      policy,
      async (payload, context) => await runMachineUpdateRemoteCommand(action, payload, context.requester ?? null),
      scope,
    );
  }
}

function registerPushRemoteCommands({ args, register }: RemoteCommandRegistrationDeps): void {
  const publisher = args.pushPublisherService ?? null;
  const unavailable = (action: string) => async (): Promise<never> => {
    throw new Error(`${action} is unavailable: push publishing is not running on this ${BRAND.NAME} machine.`);
  };

  register(
    "attention.getMachineSnapshot",
    { viewerAllowed: true },
    publisher
      ? async () => publisher.getMachineAttentionSnapshot()
      : unavailable("attention.getMachineSnapshot"),
    "runtime",
  );

  register(
    "attention.acknowledgeMachine",
    { viewerAllowed: true, queueable: false },
    publisher
      ? async (payload) => {
        const itemIds = Array.isArray(payload.itemIds)
          ? payload.itemIds
            .filter((value): value is string =>
              typeof value === "string" && value.trim().length > 0)
            .map((value) => value.trim())
            .slice(0, 64)
          : [];
        if (itemIds.length === 0) {
          throw new Error("attention.acknowledgeMachine requires at least one item id.");
        }
        const sourceRevisions = isRecord(payload.sourceRevisions)
          ? Object.fromEntries(
              Object.entries(payload.sourceRevisions)
                .filter((entry): entry is [string, number] =>
                  Number.isFinite(entry[1])),
            )
          : {};
        if (itemIds.some((itemId) => !Number.isFinite(sourceRevisions[itemId]))) {
          throw new Error(
            "attention.acknowledgeMachine requires the source revision for every item.",
          );
        }
        if (
          payload.expectedAccountOwnerId !== null
          && typeof payload.expectedAccountOwnerId !== "string"
        ) {
          throw new Error(
            "attention.acknowledgeMachine requires the machine snapshot account owner.",
          );
        }
        await publisher.acknowledgeMachineAttention({
          itemIds,
          sourceRevisions,
          expectedAccountOwnerId: asTrimmedString(payload.expectedAccountOwnerId),
          ...(typeof payload.seenAt === "string" ? { seenAt: payload.seenAt } : {}),
          ...(payload.dismissedAt === null || typeof payload.dismissedAt === "string"
            ? { dismissedAt: payload.dismissedAt }
            : {}),
        });
        return { ok: true };
      }
      : unavailable("attention.acknowledgeMachine"),
    "runtime",
  );

  register(
    PUSH_REGISTER_DEVICE_ACTION as SyncRemoteCommandAction,
    { viewerAllowed: true },
    publisher
      ? async (payload) => publisher.handleDeviceRegistered(parsePushRegisterDeviceArgs(payload))
      : unavailable(PUSH_REGISTER_DEVICE_ACTION),
    "runtime",
  );

  register(
    PUSH_UNREGISTER_DEVICE_ACTION as SyncRemoteCommandAction,
    { viewerAllowed: true },
    publisher
      ? async (payload) => {
        await publisher.handleUnregister(requireString(payload.deviceId, "push.unregisterDevice requires deviceId."));
        return { ok: true };
      }
      : unavailable(PUSH_UNREGISTER_DEVICE_ACTION),
    "runtime",
  );

  register(
    PUSH_SET_PREFS_ACTION as SyncRemoteCommandAction,
    { viewerAllowed: true },
    publisher
      ? async (payload) => {
        const deviceId = requireString(payload.deviceId, "push.setPrefs requires deviceId.");
        const applied = publisher.setPrefs(deviceId, parsePushPrefs(payload.prefs));
        return { ok: applied };
      }
      : unavailable(PUSH_SET_PREFS_ACTION),
    "runtime",
  );

  register(
    PUSH_REPORT_LIVE_ACTIVITY_TOKEN_ACTION as SyncRemoteCommandAction,
    { viewerAllowed: true },
    publisher
      ? async (payload) => {
        await publisher.handleLiveActivityToken(parsePushLiveActivityTokenArgs(payload));
        return { ok: true };
      }
      : unavailable(PUSH_REPORT_LIVE_ACTIVITY_TOKEN_ACTION),
    "runtime",
  );

  register(
    PUSH_GET_STATUS_ACTION as SyncRemoteCommandAction,
    { viewerAllowed: true },
    publisher
      ? async (payload) => publisher.getDeliveryStatus(asTrimmedString(payload.deviceId))
      : async () => ({
        publisherEnabled: false,
        relayUrl: null,
        relayApnsConfigured: null,
        deviceRegistered: false,
        registeredDeviceCount: 0,
        lastPublishAt: null,
        lastPublishError: null,
        lastRelayContactAt: null,
      } satisfies PushDeliveryStatus),
    "runtime",
  );
}

function registerSyncRemoteCommands({ args, register }: RemoteCommandRegistrationDeps): void {
  register(
    "sync.getWebPairingInfo",
    // Returns the raw pairing PIN and a ready-to-use pairing URL, so a paired
    // viewer could onboard further devices without the owner. Host-local only,
    // same as `sync.getDesktopPairingInfo` below.
    { viewerAllowed: false },
    async (payload): Promise<SyncWebPairingInfo> => {
      parseGetWebPairingInfoArgs(payload);
      const syncPinStore = requireService(args.syncPinStore, "Sync PIN store is not available.");
      const getPairingConnectInfo = requireService(
        args.getPairingConnectInfo,
        "Sync pairing connect info is not available.",
      );
      const connectInfo = requireService(getPairingConnectInfo(), "Sync pairing connect info is not available.");
      const pinConfigured = syncPinStore.hasPin();
      const code = pinConfigured ? syncPinStore.getPin() : null;
      const hasRelayCandidate = connectInfo.addressCandidates.some((candidate) =>
        candidate.kind === "relay" && candidate.host.trim().length > 0);
      return {
        pairingUrl: buildWebClientPairUrl(buildPairingQrPayload({ connectInfo, pinConfigured })),
        code: code ?? null,
        pinConfigured,
        machineName: connectInfo.hostIdentity.name,
        relayEnabled: args.isCloudRelayEnabled?.() ?? hasRelayCandidate,
        hasRelayCandidate,
      };
    },
    "runtime",
  );
  register(
    "sync.getDesktopPairingInfo",
    // The desktop calls this through its local runtime connection. Paired
    // viewers must not mint grants for the privileged runtime channels.
    { viewerAllowed: false },
    async (payload): Promise<SyncWebPairingInfo> => {
      parseGetWebPairingInfoArgs(payload);
      const syncPinStore = requireService(args.syncPinStore, "Sync PIN store is not available.");
      const getPairingConnectInfo = requireService(
        args.getPairingConnectInfo,
        "Sync pairing connect info is not available.",
      );
      const issueGrant = requireService(
        args.issueRuntimeHostPairingGrant,
        "Desktop runtime pairing grants are not available.",
      );
      const connectInfo = requireService(getPairingConnectInfo(), "Sync pairing connect info is not available.");
      const pinConfigured = syncPinStore.hasPin();
      const code = pinConfigured ? syncPinStore.getPin() : null;
      const hasRelayCandidate = connectInfo.addressCandidates.some((candidate) =>
        candidate.kind === "relay" && candidate.host.trim().length > 0);
      return {
        pairingUrl: buildWebClientPairUrl(buildPairingQrPayload({
          connectInfo,
          runtimeHostGrant: issueGrant(),
          pinConfigured,
        })),
        code: code ?? null,
        pinConfigured,
        machineName: connectInfo.hostIdentity.name,
        relayEnabled: args.isCloudRelayEnabled?.() ?? hasRelayCandidate,
        hasRelayCandidate,
      };
    },
    "runtime",
  );
}

/**
 * Mirror of the desktop's Work tools pane for iOS and hosted web.
 *
 * Project-scoped, because a lane only exists inside a project. The reads are
 * viewer-allowed and strictly observational: no remote command changes the
 * active tool or drives a page. `setActiveTool` is a desktop-only publish and
 * lives on the `work_tools` ADE action domain instead, where only the local
 * runtime channel can reach it.
 *
 * The two writes are closing a tab, the way the person at the desktop would
 * with the tab's ×, and opening one of the lane's dev servers in a background
 * tab. Both are controller-only (the owner's own phone, not a read-only viewer)
 * and never queued: a close replayed later could hit a tab the user has since
 * gone back to, and an open replayed later would put a page up nobody asked for
 * any more. The tab to close must be one this lane's pane shows, so a phone
 * cannot close another lane's tab by guessing its id; the page to open must be
 * one of the lane's own dev servers on this machine's loopback.
 */
function registerWorkToolsRemoteCommands({ args, register }: RemoteCommandRegistrationDeps): void {
  const workToolsStateService = args.workToolsStateService;
  if (!workToolsStateService) return;
  register("workTools.getLaneState", { viewerAllowed: true }, async (payload) =>
    workToolsStateService.getLaneState({
      laneId: requireString(payload.laneId, "workTools.getLaneState requires laneId."),
    }));
  register("workTools.readObservationPreview", { viewerAllowed: true }, async (payload) =>
    workToolsStateService.readObservationPreview({
      path: requireString(payload.path, "workTools.readObservationPreview requires path."),
    }));
  // The lane's dev servers on this machine, for the phone's "Dev servers" list.
  // Read-only: the same list a desktop on another machine reads.
  register("workTools.listDevServers", { viewerAllowed: true }, async (payload) =>
    workToolsStateService.listDevServers({
      laneId: requireString(payload.laneId, "workTools.listDevServers requires laneId."),
    }));
  // "Still watching" from the phone or the web: the host counts it as use
  // (`cloudRemoteUseKind`). Owner only: a guest's open screen never spends credits.
  register(
    "workTools.noteWatching",
    { viewerAllowed: false, controllerAllowed: true, queueable: false },
    async () => workToolsStateService.noteWatching(),
  );
  // A browser tab's live picture on the phone: each read renews a short watch
  // on the desktop, so frames flow only while the sheet is open. `viewport`
  // (the phone's picture in points) asks the desktop to lay the page out at
  // phone width for as long as the watch lasts; older hosts ignore it.
  // A viewer still reads the frame, but only a controller may re-lay the tab out.
  register("workTools.readBrowserTabFrame", { viewerAllowed: true, queueable: false }, async (payload, context) =>
    workToolsStateService.readBrowserTabFrame({
      tabId: requireString(payload.tabId, "workTools.readBrowserTabFrame requires tabId."),
      maxWidth: payload.maxWidth,
      ...(context.controller === true ? { viewport: payload.viewport } : {}),
    }));
  // Take control of a browser tab from the phone: a tap, a scroll, typing.
  register(
    "workTools.sendBrowserTabInput",
    { viewerAllowed: false, controllerAllowed: true, queueable: false },
    async (payload) => workToolsStateService.sendBrowserTabInput({
      tabId: requireString(payload.tabId, "workTools.sendBrowserTabInput requires tabId."),
      event: payload.event,
    }),
  );
  register(
    "workTools.closeBrowserTab",
    { viewerAllowed: false, controllerAllowed: true, queueable: false },
    async (payload) => {
      const laneId = requireString(payload.laneId, "workTools.closeBrowserTab requires laneId.");
      const tabId = requireString(payload.tabId, "workTools.closeBrowserTab requires tabId.");
      const browser = args.builtInBrowserService;
      if (!browser) throw new Error("The browser isn't available on this machine.");
      const state = await workToolsStateService.getLaneState({ laneId });
      if (!state.browser) {
        throw new Error(`${BRAND.NAME} Desktop isn't showing this project's browser right now, so the tab can't be closed from here.`);
      }
      // Already gone (closed on the desktop, or a second tap): the phone wanted
      // it closed and it is, so this is not an error.
      if (!state.browser.tabs.some((tab) => tab.id === tabId)) return { ok: true, alreadyClosed: true };
      // No lane or chat on purpose: this is the person closing it, not an agent,
      // so the agent lease and consent gates do not apply.
      await browser.closeTab({ tabId });
      return { ok: true, alreadyClosed: false };
    },
  );
  register(
    "workTools.openBrowserTab",
    { viewerAllowed: false, controllerAllowed: true, queueable: false },
    async (payload) => openLaneDevServerInBrowser({
      laneId: requireString(payload.laneId, "workTools.openBrowserTab requires laneId."),
      rawUrl: requireString(payload.url, "workTools.openBrowserTab requires url."),
      workTools: workToolsStateService,
      browser: args.builtInBrowserService,
    }),
  );
}

/**
 * Proof records for the hosted web client's citations and scene stills. Read-only
 * and project-scoped, because proof lives on the machine that owns the lane or
 * chat. Only the filters the broker's own list takes are forwarded, each checked
 * for type, so the wire cannot ask for anything the broker does not already accept.
 */
function registerComputerUseRemoteCommands({ args, register }: RemoteCommandRegistrationDeps): void {
  const broker = args.computerUseArtifactBrokerService;
  if (!broker) return;
  register("computerUse.listArtifacts", { viewerAllowed: true }, async (payload) =>
    broker.listArtifacts(computerUseListArgs(payload)));
}

function computerUseListArgs(payload: Record<string, unknown>): ComputerUseArtifactListArgs {
  const text = (value: unknown): string | undefined =>
    typeof value === "string" && value.trim() ? value.trim() : undefined;
  const limit = typeof payload.limit === "number" && Number.isFinite(payload.limit) ? payload.limit : undefined;
  return {
    artifactId: text(payload.artifactId),
    ownerKind: text(payload.ownerKind) as ComputerUseArtifactListArgs["ownerKind"],
    ownerId: text(payload.ownerId),
    kind: text(payload.kind) as ComputerUseArtifactListArgs["kind"],
    metadataKind: text(payload.metadataKind) as ComputerUseArtifactListArgs["metadataKind"],
    excludeMetadataKind: text(payload.excludeMetadataKind) as ComputerUseArtifactListArgs["excludeMetadataKind"],
    ...(limit !== undefined ? { limit } : {}),
  };
}

/**
 * Every Mac Desktop lease a sync connection took, keyed by lane.
 *
 * The holder id itself is derived from the connection, so a closed socket's
 * lease could be found by prefix — but only if the service exposed its lease
 * registry, which it deliberately does not. Recording the exact derived ids
 * here lets the host return a closed connection's lease by the same
 * `returnControl` path a client uses, immediately rather than at the TTL.
 */
type MacDesktopConnectionLeases = Map<string, Map<string, string>>;

/** Text forwarded by one `macDesktop.input` call is capped at this. */
const MAC_DESKTOP_SYNC_TEXT_MAX_BYTES = 4 * 1024;

/** A per-tab token longer than this is not one ADE minted. */
const MAC_DESKTOP_SYNC_TOKEN_MAX_LENGTH = 128;

/**
 * `releaseInput` is here deliberately, and it is the only kind that is not an
 * event. It is the panic release behind Escape: it lifts a button a remote
 * controller pressed but never released, and puts the host's cursor back. A
 * controller whose network stalls mid-drag is the one caller that can leave a
 * Mac in another room with the mouse held down, so refusing this kind over the
 * wire would leave the remote path with no way out.
 */
const MAC_DESKTOP_SYNC_INPUT_KINDS = [
  "click", "move", "scroll", "type", "press", "drag", "releaseInput",
] as const;

type MacDesktopSyncInput = {
  kind: (typeof MAC_DESKTOP_SYNC_INPUT_KINDS)[number];
  args: Record<string, unknown>;
};

function requireMacDesktopConnectionId(
  context: SyncRemoteCommandExecutionContext,
  action: string,
): string {
  const connectionId = context.connectionId?.trim();
  if (!connectionId) throw new Error(`${action} requires a live sync connection.`);
  return connectionId;
}

/**
 * The lease's holder id, from the socket and the caller's token — never the
 * wire's own `controllerId`.
 *
 * `web:` names the family so a later surface can mint its own
 * prefix and no two families can collide. The token is the client's per-tab
 * value; the connection id is the host's, so a token stolen from one tab is
 * inert on another socket.
 */
function deriveMacDesktopHolderId(
  controllerToken: unknown,
  context: SyncRemoteCommandExecutionContext,
  action: string,
): string {
  const connectionId = requireMacDesktopConnectionId(context, action);
  const token = requireString(controllerToken, `${action} requires controllerId.`);
  if (token.length > MAC_DESKTOP_SYNC_TOKEN_MAX_LENGTH) {
    throw new Error(`${action} controllerId is not a token this host accepts.`);
  }
  return `web:${connectionId}:${token}`;
}

function rememberMacDesktopConnectionLease(
  leases: MacDesktopConnectionLeases,
  connectionId: string,
  laneId: string,
  holderId: string,
): void {
  const held = leases.get(connectionId);
  if (held) held.set(laneId, holderId);
  else leases.set(connectionId, new Map([[laneId, holderId]]));
}

function forgetMacDesktopConnectionLease(
  leases: MacDesktopConnectionLeases,
  connectionId: string,
  laneId: string,
): void {
  const held = leases.get(connectionId);
  if (!held) return;
  held.delete(laneId);
  if (held.size === 0) leases.delete(connectionId);
}

function parseMacDesktopSyncInputCall(value: unknown): MacDesktopSyncInput {
  if (!isRecord(value)) throw new Error("macDesktop.input requires a call object.");
  const kind = requireString(value.kind, "macDesktop.input requires call.kind.");
  if (!(MAC_DESKTOP_SYNC_INPUT_KINDS as readonly string[]).includes(kind)) {
    throw new Error(`macDesktop.input does not support '${kind}'.`);
  }
  return {
    kind: kind as MacDesktopSyncInput["kind"],
    args: isRecord(value.args) ? value.args : {},
  };
}

/**
 * Every point a call names must be on the lane's display.
 *
 * Real input is posted on the global plane, and the display has an origin:
 * a point off it would post a `CGEvent` at the user's own screen. Points are
 * only checked when present — a click resolved by handle or text names none —
 * and the display's edges are inclusive.
 */
function assertMacDesktopSyncPointsInDisplay(
  args: Record<string, unknown>,
  display: { origin: { x: number; y: number }; width: number; height: number },
): void {
  const check = (candidate: unknown): void => {
    if (!isRecord(candidate)) return;
    const x = asOptionalNumber(candidate.x);
    const y = asOptionalNumber(candidate.y);
    if (x === undefined || y === undefined) return;
    if (
      x < display.origin.x
      || y < display.origin.y
      || x > display.origin.x + display.width
      || y > display.origin.y + display.height
    ) {
      throw new Error("macDesktop.input point is outside the lane's display.");
    }
  };
  check(args);
  check(args.target);
  check(args.from);
  check(args.to);
}

/** A recording's status with its one host path removed, for a sync client. */
function redactMacDesktopRecording(
  recording: MacDesktopRecordingStatus | null | undefined,
): SyncMacDesktopRecordingState | null {
  return recording ? { ...recording, filePath: null } : null;
}

/** A window id off the wire: a finite integer, or the action's own refusal. */
function requireMacDesktopWindowId(value: unknown, action: string): number {
  const windowId = asOptionalNumber(value);
  if (windowId === undefined || !Number.isInteger(windowId)) {
    throw new Error(`${action} requires windowId.`);
  }
  return windowId;
}

/**
 * The full Work-tools pane's remaining controls, for the hosted web client.
 *
 * The desktop app reaches the same service methods through its pinned
 * `mac_desktop` runtime actions; these mirror those calls and their argument
 * checks (`macDesktopActionDomain.ts`). All of them act on the host's screen —
 * they open and close apps, move windows between the user's screen and the
 * lane's, and write capture files — so, like `start` / `stop` and the takeover
 * calls, they are controller-only: a watch-only viewer never reaches them.
 * `present` (bring the lane's windows to the user's own screen) is not here:
 * it means the screen the person is sitting at, which a browser tab is not.
 *
 * Identity never comes off the wire. A browser has no chat session or holder
 * id of its own, and both decide lease ownership on a shared Windows seat, so
 * the window calls drop every caller-asserted id. The captures keep the chat
 * id the pane names, because that is only where the proof is filed. Host file
 * paths are removed from every answer, the same rule `getStatus` follows.
 */
function registerMacDesktopPaneRemoteCommands(
  macDesktopService: NonNullable<SyncRemoteCommandServiceArgs["macDesktopService"]>,
  register: RemoteCommandRegistrar,
): void {
  const controllerOnly = { viewerAllowed: false, controllerAllowed: true, queueable: false } as const;
  const chatSessionId = (payload: Record<string, unknown>): { chatSessionId?: string } => {
    const value = asTrimmedString(payload.chatSessionId);
    return value ? { chatSessionId: value } : {};
  };

  // No lane lists every window on the host's screen, which is what the claim
  // picker shows. That is the user's whole desktop, so it is a controller's
  // read even though it changes nothing.
  register("macDesktop.listWindows", controllerOnly, async (payload) =>
    await macDesktopService.listWindows({ laneId: asTrimmedString(payload.laneId) }));

  register("macDesktop.open", controllerOnly, async (payload) => {
    const rawArgs = payload.args;
    return await macDesktopService.open({
      laneId: requireString(payload.laneId, "macDesktop.open requires laneId."),
      target: requireString(payload.target, "macDesktop.open requires target."),
      args: Array.isArray(rawArgs) ? rawArgs.map((entry) => String(entry)) : null,
      ...(asOptionalBoolean(payload.newInstance) ? { newInstance: true } : {}),
    });
  });

  register("macDesktop.claimWindow", controllerOnly, async (payload) =>
    await macDesktopService.claimWindow({
      laneId: requireString(payload.laneId, "macDesktop.claimWindow requires laneId."),
      windowId: requireMacDesktopWindowId(payload.windowId, "macDesktop.claimWindow"),
    }));

  // No window releases every window the lane borrowed, as on the desktop.
  register("macDesktop.releaseWindow", controllerOnly, async (payload) => {
    const windowId = asOptionalNumber(payload.windowId);
    if (windowId !== undefined && !Number.isInteger(windowId)) {
      throw new Error("macDesktop.releaseWindow windowId must be a window id.");
    }
    return await macDesktopService.releaseWindow({
      laneId: requireString(payload.laneId, "macDesktop.releaseWindow requires laneId."),
      windowId: windowId ?? null,
    });
  });

  register("macDesktop.closeWindow", controllerOnly, async (payload) =>
    await macDesktopService.closeWindow({
      laneId: requireString(payload.laneId, "macDesktop.closeWindow requires laneId."),
      windowId: requireMacDesktopWindowId(payload.windowId, "macDesktop.closeWindow"),
    }));

  // A captioned screenshot is filed as proof, like the desktop pane's. The
  // `out` path is not accepted: a browser has no say in where the host writes.
  register("macDesktop.screenshot", controllerOnly, async (payload) => {
    const shot = await macDesktopService.screenshot({
      laneId: requireString(payload.laneId, "macDesktop.screenshot requires laneId."),
      windowId: asOptionalNumber(payload.windowId) ?? null,
      caption: asTrimmedString(payload.caption),
      ...chatSessionId(payload),
    });
    return { ...shot, filePath: null };
  });

  register("macDesktop.startRecording", controllerOnly, async (payload) =>
    redactMacDesktopRecording(await macDesktopService.startRecording({
      laneId: requireString(payload.laneId, "macDesktop.startRecording requires laneId."),
      caption: asTrimmedString(payload.caption),
      fps: asOptionalNumber(payload.fps) ?? null,
      // `plain` is the current name, `keepIdle` the old one; both keep real time.
      plain: asOptionalBoolean(payload.plain) ?? null,
      keepIdle: asOptionalBoolean(payload.keepIdle) ?? null,
      maxSeconds: asOptionalNumber(payload.maxSeconds) ?? null,
      ...chatSessionId(payload),
    })));

  register("macDesktop.stopRecording", controllerOnly, async (payload) =>
    redactMacDesktopRecording(await macDesktopService.stopRecording({
      laneId: requireString(payload.laneId, "macDesktop.stopRecording requires laneId."),
      ...chatSessionId(payload),
    })));
}

/**
 * The lane's private macOS screen, over the sync socket.
 *
 * `getStatus` / `streamSubscribe` / `streamUnsubscribe` are how the phone and
 * the hosted web client watch a lane's display live, and all three are
 * viewer-allowed, exactly like the rest of the read-only Work-tools mirror.
 *
 * `start` / `stop` create and destroy a display on the host, and
 * `takeControl` / `returnControl` / `renewLease` / `input` post real
 * `CGEvent`s there, so those six are controller-only (`viewerAllowed: false`,
 * `controllerAllowed: true`): a read-only viewer device watches, a
 * paired/account browser controller drives. The phone is view-only by product
 * decision and never calls any of them. The controller identity never comes
 * off the wire: the brain derives it as `web:<connectionId>:<clientToken>`
 * from the socket it arrived on plus the caller's per-tab token, so a tab can
 * only return or renew the lease that socket took.
 *
 * The stream half is registered only when the host built both the Mac Desktop
 * service and its subscription fan-out, so `hello.features.commandRouting` is
 * the honest capability answer.
 */
function registerMacDesktopRemoteCommands({
  args,
  register,
  connectionLeases,
}: RemoteCommandRegistrationDeps & { connectionLeases: MacDesktopConnectionLeases }): void {
  const macDesktopService = args.macDesktopService;
  const macDesktopSyncStream = args.macDesktopSyncStream;
  if (macDesktopService) {
    // `MacDesktopStatus` is already token-free; only the recording's host file
    // path is outside what a read-only client may carry.
    //
    // `recording` stays null for the clients that already read it that way (the
    // phone's fixture pins it). `recordingState` is the same answer with its one
    // host path removed, so the web pane's Record button can say whether a
    // recording is running without seeing where the file goes.
    const redact = (status: Awaited<ReturnType<typeof macDesktopService.getStatus>>): SyncMacDesktopStatus => ({
      ...status,
      recording: null,
      recordingState: redactMacDesktopRecording(status.recording),
    });
    // The lane is optional: a viewer asks once with no lane to learn which
    // lane-screen tool this host has (its platform and support), before any
    // lane's pane is open. Requiring one left the web client unable to tell a
    // Linux or Windows host from a Mac.
    register("macDesktop.getStatus", { viewerAllowed: true }, async (payload) =>
      redact(await macDesktopService.getStatus({
        laneId: asTrimmedString(payload.laneId) || null,
      })));

    // Frozen inspect from a phone or the hosted web viewer: one accessibility
    // observation plus its screenshot, projected small. No image rides back —
    // the client reads the PNG through `workTools.readObservationPreview` with
    // the `screenshotPath` here, which is the same root the Work tools pane
    // already serves. Element frames are the driver's GLOBAL points, so the
    // lane display's origin is subtracted here: a viewer draws the frame over
    // its own copy of the picture, which starts at the display's corner.
    register("macDesktop.observe", { viewerAllowed: true }, async (payload) => {
      const laneId = requireString(payload.laneId, "macDesktop.observe requires laneId.");
      const requestedLimit = typeof payload.limit === "number" && Number.isFinite(payload.limit)
        ? Math.round(payload.limit)
        : null;
      const limit = Math.max(1, Math.min(200, requestedLimit ?? 200));
      const observation = await macDesktopService.observe({ laneId, limit, map: false });
      const status = await macDesktopService.getStatus({ laneId });
      const origin = status.display?.origin ?? { x: 0, y: 0 };
      return {
        observation: {
          id: observation.id,
          laneId: observation.laneId,
          capturedAt: observation.capturedAt,
          screenshotPath: observation.screenshotPath,
          display: {
            width: observation.display.width,
            height: observation.display.height,
            scale: observation.display.scale,
            originX: origin.x,
            originY: origin.y,
          },
          windows: observation.windows.map((window) => ({
            id: window.id,
            appName: window.appName,
            title: window.title,
          })),
          elements: observation.elements.map((element) => ({
            index: element.index,
            role: element.role,
            subrole: element.subrole,
            title: element.title,
            label: element.label,
            value: element.value,
            identifier: element.identifier,
            enabled: element.enabled,
            focused: element.focused,
            frame: {
              x: element.frame.x - origin.x,
              y: element.frame.y - origin.y,
              width: element.frame.width,
              height: element.frame.height,
            },
          })),
          elementCount: observation.elementCount,
          truncated: observation.truncated,
          truncatedReason: observation.truncatedReason ?? null,
          caption: observation.caption,
        },
      };
    });

    register("macDesktop.start", {
      viewerAllowed: false,
      controllerAllowed: true,
      queueable: false,
    }, async (payload) => {
      const laneName = asTrimmedString(payload.laneName);
      return redact(await macDesktopService.start({
        laneId: requireString(payload.laneId, "macDesktop.start requires laneId."),
        ...(laneName ? { laneName } : {}),
      }));
    });

    register("macDesktop.stop", {
      viewerAllowed: false,
      controllerAllowed: true,
      queueable: false,
    }, async (payload) =>
      await macDesktopService.stop({
        laneId: requireString(payload.laneId, "macDesktop.stop requires laneId."),
      }));

    // A phone or any watch-only viewer's Stop. Distinct from `macDesktop.stop`
    // on purpose: the general stop is a controller's, while signing the private
    // screen out is the one action the plan gives a view-only client. It stops
    // the lane's seat and nothing else.
    register("macDesktop.stopPrivate", {
      viewerAllowed: true,
      controllerAllowed: true,
      queueable: false,
    }, async (payload) => {
      const laneId = requireString(payload.laneId, "macDesktop.stopPrivate requires laneId.");
      const status = await macDesktopService.getStatus({ laneId });
      if (!status.windowsDesktop || (status.display && status.display.mode !== "virtual")) {
        throw new Error("Only a private Windows screen can be stopped by a watch-only viewer.");
      }
      return await macDesktopService.stop({ laneId });
    });

    // The phone's and the web viewer's Stop for the lane's Windows screen on
    // EITHER seat: the private screen, or the user's main desktop ("Using your
    // main Windows desktop"), so the user always has the way out from any
    // trusted device. `stopPrivate` above stays for phones that predate this.
    // A Linux lane's screen too. A Mac lane's display is still not a viewer's
    // to stop: that takes the controller-only `macDesktop.stop`.
    register("macDesktop.stopSeat", {
      viewerAllowed: true,
      controllerAllowed: true,
      queueable: false,
    }, async (payload) => {
      const laneId = requireString(payload.laneId, "macDesktop.stopSeat requires laneId.");
      const status = await macDesktopService.getStatus({ laneId });
      // A Linux lane screen is the lane's own X display on a remote machine,
      // like the private Windows screen: any trusted viewer may stop it.
      const linux = status.platform === "linux";
      if (!linux && (status.platform !== "win32" || !status.windowsDesktop)) {
        throw new Error("Only a Windows or Linux screen can be stopped by a watch-only viewer.");
      }
      if (!status.display) throw new Error(`This lane has no ${linux ? "Linux" : "Windows"} screen to stop.`);
      return await macDesktopService.stop({ laneId });
    });

    register("macDesktop.takeControl", {
      viewerAllowed: false,
      controllerAllowed: true,
      queueable: false,
    }, async (payload, context) => {
      const laneId = requireString(payload.laneId, "macDesktop.takeControl requires laneId.");
      const holderId = deriveMacDesktopHolderId(payload.controllerId, context, "macDesktop.takeControl");
      const controllerLabel = asTrimmedString(payload.controllerLabel) ?? "Web viewer";
      const lease = await macDesktopService.takeControl({
        laneId,
        controllerId: holderId,
        controllerLabel,
        ownPointer: payload.ownPointer === true,
      });
      rememberMacDesktopConnectionLease(connectionLeases, context.connectionId!, laneId, holderId);
      return lease;
    });

    register("macDesktop.returnControl", {
      viewerAllowed: false,
      controllerAllowed: true,
      queueable: false,
    }, async (payload, context) => {
      const laneId = requireString(payload.laneId, "macDesktop.returnControl requires laneId.");
      const holderId = deriveMacDesktopHolderId(payload.controllerId, context, "macDesktop.returnControl");
      const lease = await macDesktopService.returnControl({ laneId, controllerId: holderId });
      // The service answers null only when the lease was actually released;
      // a refusal comes back as the holder's lease.
      if (!lease) forgetMacDesktopConnectionLease(connectionLeases, context.connectionId!, laneId);
      return lease;
    });

    register("macDesktop.renewLease", {
      viewerAllowed: false,
      controllerAllowed: true,
      queueable: false,
    }, async (payload, context) => {
      const laneId = requireString(payload.laneId, "macDesktop.renewLease requires laneId.");
      const holderId = deriveMacDesktopHolderId(payload.controllerId, context, "macDesktop.renewLease");
      const lease = await macDesktopService.renewLease({ laneId, holderId });
      if (lease) rememberMacDesktopConnectionLease(connectionLeases, context.connectionId!, laneId, holderId);
      else forgetMacDesktopConnectionLease(connectionLeases, context.connectionId!, laneId);
      return lease;
    });

    register("macDesktop.input", {
      viewerAllowed: false,
      controllerAllowed: true,
      queueable: false,
    }, async (payload, context) => {
      const laneId = requireString(payload.laneId, "macDesktop.input requires laneId.");
      const call = parseMacDesktopSyncInputCall(payload.call);
      // The client's own token is read BEFORE the strip: it is what the
      // derived holder id is built from. Everything an agent could forge —
      // the service controller id, a holder id, a chat session — is dropped,
      // the same way the action bus scopes agent-shaped mac_desktop calls.
      const holderId = deriveMacDesktopHolderId(call.args.controllerId, context, "macDesktop.input");
      const {
        controllerId: _forgedController,
        holderId: _forgedHolder,
        chatSessionId: _forgedChat,
        laneId: _callerLane,
        ...rest
      } = call.args;
      // `laneId` is pinned to the payload's validated value, the same way the
      // action bus pins an agent's lane: the display a call names is the one
      // the caller asked for, and the coordinate check below ran against it.
      const inputArgs: Record<string, unknown> = {
        ...rest,
        laneId,
        silent: true,
        controllerId: holderId,
      };
      // `releaseInput` carries the VIEWER's own pointer so the host can put its
      // cursor back, and the desktop pane means the host's own screen by that.
      // A web controller means a screen in another building, so the number
      // would send the host's cursor to an arbitrary point — and it is the one
      // coordinate `assertMacDesktopSyncPointsInDisplay` cannot check, because
      // pointing off the lane's display is the whole purpose of it. It is
      // dropped here instead. The driver then falls back to the cursor hold it
      // recorded itself, which is the only reading the host can trust.
      delete inputArgs.homeX;
      delete inputArgs.homeY;
      if (call.kind === "type") {
        const text = inputArgs.text;
        if (typeof text !== "string" || !text.length) {
          throw new Error("macDesktop.input type requires text.");
        }
        if (Buffer.byteLength(text, "utf8") > MAC_DESKTOP_SYNC_TEXT_MAX_BYTES) {
          throw new Error("macDesktop.input text is limited to 4 KiB per call.");
        }
      }
      const display = await macDesktopService.getDisplay({ laneId });
      if (display) assertMacDesktopSyncPointsInDisplay(inputArgs, display);
      switch (call.kind) {
        case "click":
          return await macDesktopService.click(inputArgs as unknown as MacDesktopClickArgs);
        case "move":
          return await macDesktopService.move(inputArgs as unknown as MacDesktopMoveArgs);
        case "scroll":
          return await macDesktopService.scroll(inputArgs as unknown as MacDesktopScrollArgs);
        case "type":
          return await macDesktopService.type(inputArgs as unknown as MacDesktopTypeArgs);
        case "press":
          return await macDesktopService.press(inputArgs as unknown as MacDesktopPressArgs);
        case "drag":
          return await macDesktopService.drag(inputArgs as unknown as MacDesktopDragArgs);
        case "releaseInput":
          return await macDesktopService.releaseInput(inputArgs as unknown as MacDesktopReleaseInputArgs);
      }
    });
    registerMacDesktopPaneRemoteCommands(macDesktopService, register);
  }
  if (macDesktopService && macDesktopSyncStream) {
    register("macDesktop.streamSubscribe", { viewerAllowed: true }, async (payload, context) => {
      const sink = context.macDesktopStream;
      if (!sink) {
        throw new Error("macDesktop.streamSubscribe requires a live sync connection.");
      }
      const viewerLabel = asTrimmedString(payload.viewerLabel);
      return await macDesktopSyncStream.subscribe({
        laneId: requireString(payload.laneId, "macDesktop.streamSubscribe requires laneId."),
        subscriptionId: requireString(payload.subscriptionId, "macDesktop.streamSubscribe requires subscriptionId."),
        connectionId: sink.connectionId,
        ...(viewerLabel ? { viewerLabel } : {}),
        sink,
      });
    });
    // Only the connection that subscribed may end its stream.
    register("macDesktop.streamUnsubscribe", { viewerAllowed: true }, async (payload, context) =>
      macDesktopSyncStream.unsubscribe(
        requireString(payload.subscriptionId, "macDesktop.streamUnsubscribe requires subscriptionId."),
        context.macDesktopStream?.connectionId ?? null,
      ));
  }
}

/**
 * App Control live view over the sync socket.
 *
 * All three are read-only and viewer-allowed, like the rest of the Work tools
 * mirror: the phone and the web client watch the lane's app, they do not drive
 * it. `status` answers for one lane (or project-wide without a lane);
 * `streamSubscribe` forwards the lane's throttled JPEG frames as
 * `appControl.streamFrame` pushes until `streamUnsubscribe` or the socket
 * closes.
 */
function registerAppControlRemoteCommands({ args, register }: RemoteCommandRegistrationDeps): void {
  const stream = args.appControlSyncStream;
  if (!stream) return;
  register("appControl.status", { viewerAllowed: true }, async (payload) =>
    await stream.getStatus({
      laneId: asTrimmedString(payload.laneId) ?? null,
      chatSessionId: asTrimmedString(payload.chatSessionId) ?? null,
    }));
  // Frozen inspect from a phone or the hosted web viewer: one host-side
  // hit-test at a viewport point, answered with the element and the screen
  // geometry its frame is in. Read-only and small — the viewer already holds
  // the frame it tapped, so no screenshot rides back (`includeScreenshot` is
  // forced off in the stream). Coordinates are viewport CSS px, the same space
  // `appControl.click` takes; screenshot px would land low and right on a
  // downscaled screencast frame.
  register("appControl.inspectPoint", { viewerAllowed: true }, async (payload) => {
    const x = typeof payload.x === "number" && Number.isFinite(payload.x) ? payload.x : null;
    const y = typeof payload.y === "number" && Number.isFinite(payload.y) ? payload.y : null;
    if (x == null) throw new Error("appControl.inspectPoint requires a numeric x.");
    if (y == null) throw new Error("appControl.inspectPoint requires a numeric y.");
    const result = await stream.inspectPoint({
      laneId: requireString(payload.laneId, "appControl.inspectPoint requires laneId."),
      x,
      y,
      coordinateSpace: "viewport",
      includeScreenshot: false,
    });
    const item = result.item;
    const metadata = item?.metadata ?? {};
    return {
      source: result.source,
      item: item
        ? {
          id: item.id,
          provider: item.provider,
          componentId: item.componentId,
          sourceFile: item.sourceFile,
          sourceLine: item.sourceLine,
          // Screenshot pixels at the host's own capture size; the reply's
          // `screen.scaleX` and viewport size convert them to the frozen frame.
          frame: item.frame,
          selectedAt: item.selectedAt,
          label: asTrimmedString(metadata.label),
          value: asTrimmedString(metadata.value),
          role: asTrimmedString(metadata.role),
          tagName: asTrimmedString(metadata.tagName),
          selector: asTrimmedString(metadata.selector),
          testId: asTrimmedString(metadata.testId),
          sourceConfidence: asTrimmedString(metadata.sourceConfidence),
        }
        : null,
      snapshot: {
        screen: result.snapshot.screen,
        url: result.snapshot.url,
        title: result.snapshot.title,
      },
    };
  });
  register("appControl.streamSubscribe", { viewerAllowed: true }, async (payload, context) => {
    const sink = context.appControlStream;
    if (!sink) throw new Error("appControl.streamSubscribe requires a live sync connection.");
    const viewerLabel = asTrimmedString(payload.viewerLabel);
    const maxFps = typeof payload.maxFps === "number" && Number.isFinite(payload.maxFps) ? payload.maxFps : null;
    return await stream.subscribe({
      laneId: requireString(payload.laneId, "appControl.streamSubscribe requires laneId."),
      subscriptionId: requireString(payload.subscriptionId, "appControl.streamSubscribe requires subscriptionId."),
      connectionId: sink.connectionId,
      ...(viewerLabel ? { viewerLabel } : {}),
      ...(maxFps != null ? { maxFps } : {}),
      sink,
    });
  });
  // Only the connection that subscribed may end its stream.
  register("appControl.streamUnsubscribe", { viewerAllowed: true }, async (payload, context) =>
    stream.unsubscribe(
      requireString(payload.subscriptionId, "appControl.streamUnsubscribe requires subscriptionId."),
      context.appControlStream?.connectionId ?? null,
    ));
}

/**
 * What the phone's ADE Cloud page and ADE Web may run (`cloud.read` /
 * `cloud.write`). `saved_chats_*`: an asleep cloud computer's chats, for a
 * client with no cloud credential of its own (ADE Web's Work list and Lanes).
 */
const CLOUD_REMOTE_READS: ReadonlySet<string> = new Set([
  "access", "status", "list", "hours", "limits", "make_status", "cloud_sign_in_status", "referral",
  "saved_chats_list", "saved_chats_read",
]);
/**
 * `invite_redeem`: the person enters someone's invite from their own phone (a controlling device only).
 * `tier_request_answer`: the person's answer to an agent's size request card in a chat of this machine.
 */
const CLOUD_REMOTE_WRITES: ReadonlySet<string> = new Set([
  "create", "copy", "move", "sleep", "wake", "resize", "delete", "update", "set_limits", "invite_redeem",
  "tier_request_answer",
]);

/**
 * Provider accounts are machine-wide: they name config homes on the host, so
 * they run at runtime scope and never need a project open. The caller's client
 * (phone or browser) is not known at this layer, so analytics files them under
 * the generic `api` surface, like the CLI action they share.
 */
function registerProviderAccountRemoteCommands({ args, register }: RemoteCommandRegistrationDeps): void {
  const domain = buildProviderInstancesDomainService({
    productAnalyticsService: args.productAnalyticsService,
    usageTrackingService: args.usageTrackingService,
    aiIntegrationService: args.aiIntegrationService,
    logger: args.logger,
  });
  for (const entry of createProviderAccountRemoteCommandHandlers(domain)) {
    register(entry.action, entry.policy, entry.handler, "runtime");
  }
}

/**
 * Auto-handoff rules (`automations.list` / `saveDraft` / `deleteRule`). Not
 * advertised unless the runtime wires a source, so the phone hides
 * "Auto handoff…" on a host without automations.
 */
function registerAutomationRuleRemoteCommands({ args, register }: RemoteCommandRegistrationDeps): void {
  const getAutomationRules = args.getAutomationRules;
  if (!getAutomationRules) return;
  const resolve = (): AutomationRuleRemoteSource => {
    const source = getAutomationRules();
    if (!source) throw new Error("Automations are not available on this machine.");
    return source;
  };
  const entries = createAutomationRuleRemoteCommandHandlers({
    list: () => resolve().list(),
    saveDraft: (req) => resolve().saveDraft(req),
    deleteRule: (input) => resolve().deleteRule(input),
  });
  for (const entry of entries) {
    register(entry.action, entry.policy, async (payload) => entry.handler(payload));
  }
}

/**
 * Apple device environment for remote surfaces.
 *
 * Project-scoped like `workTools.*` — a lane only exists inside a project — and
 * registered only when this runtime actually built a simulator service, so a
 * Windows brain or a chat-only runtime advertises no `apple.*` action at all
 * rather than a namespace whose every call throws.
 */
function registerWebhookRemoteCommands({ args, register }: RemoteCommandRegistrationDeps): void {
  // Not advertised unless the runtime wires a source, so a client's
  // capability check hides the Webhooks pane on such a host.
  const getWebhookAutomations = args.getWebhookAutomations;
  if (!getWebhookAutomations) return;
  // Late-bound: the ingress service that owns webhook URLs can start after
  // this registry exists, and a runtime without automations has none.
  const resolve = (): WebhookRemoteSource => {
    const source = getWebhookAutomations();
    if (!source) throw new Error("Webhook automations are not available on this machine.");
    return source;
  };
  const entries = createWebhookRemoteCommandHandlers({
    // No automations here yet (or at all) reads as no webhooks.
    list: async () => (await getWebhookAutomations()?.list()) ?? [],
    listDeliveries: (input) => resolve().listDeliveries(input),
    getDelivery: (input) => resolve().getDelivery(input),
  });
  for (const entry of entries) {
    register(entry.action, entry.policy, async (payload) => entry.handler(payload));
  }
}

/**
 * The ADE Cloud iPhone (`cloud_phone` on the chat's brain), for the phone's
 * own pane and ADE Web: the same domain service the desktop reaches through
 * its runtime pin. `getStatus` is a read; a view link, start, stop and a
 * screenshot are the person's own, so only a controlling device may ask.
 */
function registerCloudPhoneRemoteCommands({ args, register }: RemoteCommandRegistrationDeps): void {
  const getDomain = args.cloudPhoneActions;
  if (!getDomain) return;
  // The action registry builds every domain on each call; the phone is one per
  // brain, so keep the first `cloud_phone` domain and reuse it.
  let resolved: Record<string, unknown> | null = null;
  const domain = (): Record<string, unknown> => {
    resolved ??= getDomain() ?? null;
    if (!resolved) throw new Error(`The ${BRAND.CLOUD_NAME} iPhone is not available in this runtime.`);
    return resolved;
  };
  const call = async (action: string, input: Record<string, unknown>): Promise<unknown> => {
    const service = domain();
    const handler = service[action];
    if (typeof handler !== "function") throw new Error(`The ${BRAND.CLOUD_NAME} iPhone has no "${action}" here.`);
    return await (handler as (values: unknown) => Promise<unknown>).call(service, input);
  };

  register("cloudPhone.status", { viewerAllowed: true }, async () => await call("getStatus", {}));
  register("cloudPhone.view", { viewerAllowed: false, controllerAllowed: true }, async (payload) =>
    await call("view", payload.control === undefined ? {} : { control: payload.control }));
  register("cloudPhone.start", { viewerAllowed: false, controllerAllowed: true, queueable: false }, async (payload) =>
    await call("start", payload.device === undefined ? {} : { device: payload.device }));
  register("cloudPhone.stop", { viewerAllowed: false, controllerAllowed: true, queueable: false }, async () =>
    await call("stop", {}));
  // The pane's "still here" for the idle stop; never starts a phone.
  register("cloudPhone.keepAlive", { viewerAllowed: false, controllerAllowed: true, queueable: false }, async () =>
    await call("keepAlive", {}));
  // The capture is filed to the calling project's proof drawer, owned by the
  // chat and lane named here; the answer is the drawer's id, if it has one.
  register("cloudPhone.screenshot", { viewerAllowed: false, controllerAllowed: true, queueable: false }, async (payload) => {
    const chatSessionId = asTrimmedString(payload.chatSessionId);
    const laneId = asTrimmedString(payload.laneId);
    const answer = await call("screenshot", {
      ...(chatSessionId ? { chatSessionId } : {}),
      ...(laneId ? { laneId } : {}),
    }) as { artifactId?: string | null };
    return { artifactId: answer.artifactId ?? null };
  });
}

function registerAppleRemoteCommands({ args, register }: RemoteCommandRegistrationDeps): void {
  const service = args.appleDeviceService;
  if (!service) return;
  const entries = createAppleRemoteCommandHandlers({
    service,
    streamRelay: args.appleStreamRelay ?? null,
    remoteBitrateKbpsCap: args.getAppleRemoteBitrateKbpsCap,
    resolveChatTitle: args.agentChatService
      ? async (chatSessionId) =>
        (await args.agentChatService?.getSessionSummary(chatSessionId))?.title ?? null
      : undefined,
  });
  for (const entry of entries) {
    register(entry.action, entry.policy, async (payload) => entry.handler(payload));
  }
}

/** The lane's Android emulator for remote surfaces (`androidRemoteCommands.ts`). Every host: the emulator runs on macOS, Windows and Linux. */
function registerAndroidRemoteCommands({ args, register }: RemoteCommandRegistrationDeps): void {
  const service = args.androidDeviceService;
  if (!service) return;
  const entries = createAndroidRemoteCommandHandlers({
    service,
    streamRelay: args.androidStreamRelay ?? null,
    resolveChatTitle: args.agentChatService
      ? async (chatSessionId) =>
        (await args.agentChatService?.getSessionSummary(chatSessionId))?.title ?? null
      : undefined,
  });
  for (const entry of entries) {
    register(entry.action, entry.policy, async (payload) => entry.handler(payload));
  }
}

function registerModelPickerRemoteCommands({ args, register }: RemoteCommandRegistrationDeps): void {
  // Cross-surface ModelPicker favorites + recents — see modelPickerStore.ts.
  // Mirrors the direct JSON-RPC `modelPicker.*` methods on adeRpcServer so iOS
  // (which routes through the WebSocket sync command envelope) shares the same
  // per-project cr-sqlite-backed store. Falls back to the per-db shared store
  // built from `args.db` when no explicit accessor is wired — so the sync host
  // always reads/writes the real DB rather than an empty stub.
  const requireModelPickerStore = (): ModelPickerStore => {
    const injected = args.getModelPickerStore?.();
    if (injected) return injected;
    if (!args.db) {
      throw new Error("Model picker store is not available: no DB wired for this runtime.");
    }
    return getSharedModelPickerStore(args.db);
  };

  register("modelPicker.getFavorites", { viewerAllowed: true }, async () => ({
    favorites: requireModelPickerStore().getFavorites(),
  }));
  register("modelPicker.setFavorites", { viewerAllowed: true }, async (payload) => {
    const rawFavorites = (payload as { favorites?: unknown }).favorites;
    const favoritesInput = Array.isArray(rawFavorites)
      ? rawFavorites.filter((entry): entry is string => typeof entry === "string")
      : [];
    return { favorites: requireModelPickerStore().setFavorites(favoritesInput) };
  });
  register("modelPicker.toggleFavorite", { viewerAllowed: true }, async (payload) => {
    const modelId = typeof (payload as { modelId?: unknown }).modelId === "string"
      ? ((payload as { modelId?: string }).modelId as string)
      : "";
    return requireModelPickerStore().toggleFavorite(modelId);
  });
  register("modelPicker.getRecents", { viewerAllowed: true }, async () => ({
    recents: requireModelPickerStore().getRecents(),
  }));
  register("modelPicker.pushRecent", { viewerAllowed: true }, async (payload) => {
    const modelId = typeof (payload as { modelId?: unknown }).modelId === "string"
      ? ((payload as { modelId?: string }).modelId as string)
      : "";
    return { recents: requireModelPickerStore().pushRecent(modelId) };
  });
}


function parseLinearIssueSearchPayload(payload: Record<string, unknown>) {
  const projectId = asNullableTrimmedString(payload.projectId);
  const projectSlug = asNullableTrimmedString(payload.projectSlug);
  const teamKey = asNullableTrimmedString(payload.teamKey);
  const stateTypes = asStringArray(payload.stateTypes);
  const stateIds = asStringArray(payload.stateIds);
  const assigneeId = asNullableTrimmedString(payload.assigneeId);
  const assignedToViewer = asOptionalBoolean(payload.assignedToViewer);
  const activeCycle = asOptionalBoolean(payload.activeCycle);
  const customViewId = asNullableTrimmedString(payload.customViewId);
  const priority = asOptionalNumber(payload.priority);
  const searchQuery = asNullableTrimmedString(payload.query);
  const first = asOptionalNumber(payload.first);
  const after = asNullableTrimmedString(payload.after);
  const includeArchived = asOptionalBoolean(payload.includeArchived);
  const cycleId = asNullableTrimmedString(payload.cycleId);
  const initiativeId = asNullableTrimmedString(payload.initiativeId);
  const labelId = asNullableTrimmedString(payload.labelId);
  const ordering = isLinearIssueOrdering(payload.ordering) ? payload.ordering : null;
  const orderingDirection: "asc" | "desc" | undefined = payload.orderingDirection === "asc" || payload.orderingDirection === "desc"
    ? payload.orderingDirection
    : undefined;
  return {
    ...(cycleId !== undefined ? { cycleId } : {}),
    ...(initiativeId !== undefined ? { initiativeId } : {}),
    ...(labelId !== undefined ? { labelId } : {}),
    ...(ordering ? { ordering } : {}),
    ...(orderingDirection ? { orderingDirection } : {}),
    ...(projectId !== undefined ? { projectId } : {}),
    ...(projectSlug !== undefined ? { projectSlug } : {}),
    ...(teamKey !== undefined ? { teamKey } : {}),
    ...(stateTypes.length ? { stateTypes } : {}),
    ...(stateIds.length ? { stateIds } : {}),
    ...(assigneeId !== undefined ? { assigneeId } : {}),
    ...(assignedToViewer !== undefined ? { assignedToViewer } : {}),
    ...(activeCycle !== undefined ? { activeCycle } : {}),
    ...(customViewId !== undefined ? { customViewId } : {}),
    ...(priority !== undefined ? { priority } : {}),
    ...(searchQuery !== undefined ? { query: searchQuery } : {}),
    ...(first !== undefined ? { first } : {}),
    ...(after !== undefined ? { after } : {}),
    ...(includeArchived !== undefined ? { includeArchived } : {}),
  };
}

function registerCtoRemoteCommands({ args, register }: RemoteCommandRegistrationDeps): void {
  // The person's own CTO memory edits (Settings, Undo): an interactive
  // controller (the phone, the browser) only, never a paired viewer. The CTO
  // writes through its own tools, which keep the Learned row and Undo.
  const ctoPersonWrite = { viewerAllowed: false, controllerAllowed: true, queueable: false } as const;
  register("cto.ensureSession", { viewerAllowed: true }, async (payload) => {
    const agentChatService = requireService(args.agentChatService, "Agent chat service not available.");
    const laneId = await resolvePrimaryLaneIdOnlyForSync(args);
    if (!laneId) throw new Error("No primary lane is available to host the CTO chat session.");
    const modelId = asTrimmedString(payload.modelId);
    const reasoningEffort = asTrimmedString(payload.reasoningEffort);
    const session = await agentChatService.ensureIdentitySession({
      identityKey: "cto",
      laneId,
      modelId: modelId ?? null,
      reasoningEffort: reasoningEffort ?? null,
      permissionMode: "full-auto",
    });
    return summarizeChatSessionForRemote(agentChatService, session);
  });

  register("cto.getState", { viewerAllowed: true }, async () =>
    requireService(args.ctoStateService, "CTO state service not available.").getSnapshot());
  // The project's CTO home machine, the same account setting the desktop reads
  // (`ctoHomeMachine.ts`): scope `repo:<origin>`, key `cto.homeMachine`.
  // A renamed repository (`repositoryKeys`): read from every address this
  // computer proved, the current address first; written to the current one.
  const ctoHomeKeysFor = (origin: string | null) => {
    const status = getSharedAccountAuthService({ secretsDir: resolveMachineAdeLayout().secretsDir }).getStatus();
    return ctoHomeKeys(origin, status.signedIn ? status.userId ?? null : null);
  };
  register("cto.getHomeMachine", { viewerAllowed: true }, async (payload) => {
    const keys = ctoHomeKeysFor(asTrimmedString(payload.gitOriginUrl));
    const store = args.accountSettingsStore;
    if (!keys || !store) return { available: false, value: null };
    return { available: true, value: readCtoHomeAcross((scope, key) => store.get(scope, key), keys) };
  });
  // A phone write like `cto.updateIdentity`: paired devices may call it.
  register("cto.setHomeMachine", { viewerAllowed: true }, async (payload) => {
    const keys = ctoHomeKeysFor(asTrimmedString(payload.gitOriginUrl));
    if (!keys) throw new Error("cto.setHomeMachine requires the repository's git origin.");
    const store = requireService(args.accountSettingsStore, "Account settings are not available on this machine.");
    const record = payload.record as Record<string, unknown> | null | undefined;
    const deviceId = asTrimmedString(record?.deviceId);
    const name = asTrimmedString(record?.name);
    if (!deviceId || !name) throw new Error("cto.setHomeMachine requires record.deviceId and record.name.");
    const value: CtoHomeMachineRecord = {
      version: 1,
      deviceId,
      name,
      hostname: asTrimmedString(record?.hostname) ?? null,
      chosenAt: new Date().toISOString(),
      ...(asTrimmedString(record?.cloudInstanceId) ? { cloudInstanceId: asTrimmedString(record?.cloudInstanceId) } : {}),
    };
    store.set(keys.write, CTO_HOME_SETTING_KEY, value);
    settleCtoHome(store, keys);
    return { ok: true, value };
  });
  register("cto.getAttention", { viewerAllowed: true }, async () => {
    const agentChatService = requireService(args.agentChatService, "Agent chat service not available.");
    // Strictly read-only: `getCtoAttention` never calls ensureIdentitySession,
    // so a phone drawing a badge cannot materialize a primary lane and a CTO
    // chat session as a side effect. Returns CtoAttentionState verbatim.
    return agentChatService.getCtoAttention();
  });
  register("cto.getNeeds", { viewerAllowed: true }, async () => {
    const agentChatService = requireService(args.agentChatService, "Agent chat service not available.");
    // Read-only, like `cto.getAttention`. Returns CtoNeedsSnapshot verbatim.
    return agentChatService.getCtoNeeds();
  });
  register("cto.getMemory", { viewerAllowed: true }, async () => {
    const ctoMemoryService = requireService(args.ctoMemoryService, "CTO memory service not available.");
    // Returns the CtoMemorySnapshot the iOS client decodes (every field
    // defaulted there); the v1-only fields are sent empty. Linked work that
    // finished closes first, as on the desktop.
    return ctoMemoryService.getReconciledSnapshot();
  });
  // Not queueable: a whole-file write replayed later would overwrite whatever
  // the CTO or another device saved in between. `baseHash` refuses that too.
  register("cto.updateNotes", ctoPersonWrite, async (payload) => {
    const ctoMemoryService = requireService(args.ctoMemoryService, "CTO memory service not available.");
    const scope = isCtoNotesFile(payload.scope) ? payload.scope : null;
    if (!scope) throw new Error("cto.updateNotes requires scope: project, user or rules.");
    if (typeof payload.text !== "string") throw new Error("cto.updateNotes requires text.");
    ctoMemoryService.writeNotes(scope, payload.text, {
      baseHash: typeof payload.baseHash === "string" ? payload.baseHash : null,
    });
    return ctoMemoryService.getSnapshot();
  });
  register("cto.updateOpenWork", { viewerAllowed: true, queueable: true }, async (payload) => {
    const ctoMemoryService = requireService(args.ctoMemoryService, "CTO memory service not available.");
    const op = payload.op;
    if (op === "add") {
      const owner = payload.owner === "user" || payload.owner === "cto" ? payload.owner : undefined;
      ctoMemoryService.updateOpenWork({
        op,
        text: requireString(payload.text, "cto.updateOpenWork add requires text."),
        ...(owner ? { owner } : {}),
      });
    } else if (op === "complete" || op === "reopen" || op === "remove") {
      ctoMemoryService.updateOpenWork({ op, id: requireString(payload.id, `cto.updateOpenWork ${op} requires id.`) });
    } else {
      throw new Error("cto.updateOpenWork requires op: add, complete, reopen or remove.");
    }
    // The phone replaces its list with this, so it is reconciled like a read.
    return ctoMemoryService.getReconciledSnapshot();
  });
  register("cto.getSkill", { viewerAllowed: true }, async (payload) => {
    const ctoMemoryService = requireService(args.ctoMemoryService, "CTO memory service not available.");
    return ctoMemoryService.readSkill(requireString(payload.name, "cto.getSkill requires name."));
  });
  // Not queueable, like cto.updateNotes: a whole-file write replayed later
  // would land over a newer skill. `baseHash` refuses that too.
  register("cto.writeSkill", ctoPersonWrite, async (payload) => {
    const ctoMemoryService = requireService(args.ctoMemoryService, "CTO memory service not available.");
    if (typeof payload.text !== "string") throw new Error("cto.writeSkill requires text.");
    const skill = ctoMemoryService.writeSkillText({
      name: requireString(payload.name, "cto.writeSkill requires name."),
      text: payload.text,
      baseHash: typeof payload.baseHash === "string" ? payload.baseHash : null,
    });
    return { ...ctoMemoryService.getSnapshot(), skill };
  });
  register("cto.deleteSkill", ctoPersonWrite, async (payload) => {
    const ctoMemoryService = requireService(args.ctoMemoryService, "CTO memory service not available.");
    const result = ctoMemoryService.deleteSkillAsPerson(requireString(payload.name, "cto.deleteSkill requires name."));
    if (!result.ok) throw new Error(result.error);
    return ctoMemoryService.getSnapshot();
  });
  // Undo on a CTO "Learned" row; the row redraws on every client from the
  // `cto_learned` event the host emits again. Returns CtoUndoLearnedResult.
  register("cto.undoLearned", ctoPersonWrite, async (payload) => {
    const agentChatService = requireService(args.agentChatService, "Agent chat service not available.");
    return agentChatService.undoCtoLearned({
      learnId: requireString(payload.learnId, "cto.undoLearned requires learnId."),
      changeId: requireString(payload.changeId, "cto.undoLearned requires changeId."),
    });
  });
  // The archive lives on the CTO's home machine; a phone or the web reads it here.
  register("cto.searchMemoryArchive", { viewerAllowed: true }, async (payload) => {
    const ctoMemoryService = requireService(args.ctoMemoryService, "CTO memory service not available.");
    return ctoMemoryService.searchArchive(normalizeCtoArchiveQuery(payload));
  });
  // Not queueable: replayed later, a recall could push out notes written since.
  register("cto.recallArchivedNote", ctoPersonWrite, async (payload) => {
    const ctoMemoryService = requireService(args.ctoMemoryService, "CTO memory service not available.");
    ctoMemoryService.recallArchivedForUser(normalizeCtoRecallArgs(payload));
    return ctoMemoryService.getSnapshot();
  });
  // The person moved the CTO here: take it from its account copy. The phone
  // that made the move asks the new home itself.
  register("cto.adoptAccountCopy", { viewerAllowed: true, queueable: false }, async (payload) => {
    const copy = args.ctoAccountCopyService?.() ?? null;
    if (!copy) return { restored: false, fromName: null, savedAt: null };
    const fromHome = payload.fromHome && typeof payload.fromHome === "object" && !Array.isArray(payload.fromHome)
      ? (payload.fromHome as import("../../../../desktop/src/shared/ctoAccountCopy").CtoAdoptFromHomeHint)
      : null;
    return await copy.adopt({ home: payload.home, ...(fromHome ? { fromHome } : {}) });
  });
  register("cto.getAccountCopyStatus", { viewerAllowed: true }, async () =>
    args.ctoAccountCopyService?.()?.status()
      ?? { available: false, savedAt: null, ownerName: null, ownerIsThisMachine: false });
  register("cto.refreshContext", { viewerAllowed: true, queueable: false }, async () =>
    requireService(args.agentChatService, "Agent chat service not available.").refreshCtoContext());
  register("cto.previewSystemPrompt", { viewerAllowed: true }, async (payload) => {
    const ctoStateService = requireService(args.ctoStateService, "CTO state service not available.");
    const override = isRecord(payload.identityOverride) ? (payload.identityOverride as Partial<CtoIdentity>) : undefined;
    return ctoStateService.previewSystemPrompt(override);
  });
  register("cto.getLinearConnectionStatus", { viewerAllowed: true }, async () =>
    buildLinearConnectionStatus(args));
  register("cto.startLinearMobileOAuth", { viewerAllowed: true }, async () => {
    const linearOAuthService = requireService(
      args.linearOAuthService,
      "Linear OAuth service not available.",
    );
    return linearOAuthService.startExternalSession({
      redirectUri: LINEAR_MOBILE_OAUTH_REDIRECT_URI,
    });
  });
  register("cto.completeLinearMobileOAuth", { viewerAllowed: true }, async (payload) => {
    const linearOAuthService = requireService(
      args.linearOAuthService,
      "Linear OAuth service not available.",
    );
    const result = await linearOAuthService.completeExternalSession({
      sessionId: requireString(
        payload.sessionId,
        "cto.completeLinearMobileOAuth requires sessionId.",
      ),
      code: requireString(payload.code, "cto.completeLinearMobileOAuth requires code."),
      state: requireString(payload.state, "cto.completeLinearMobileOAuth requires state."),
    });
    // On failure, report the ACTUAL current status (the prior token may still
    // be valid — e.g. a reconnect whose fresh exchange failed) with the failure
    // reason attached, instead of forcing an unconditional disconnected status.
    return result.ok
      ? buildLinearConnectionStatus(args)
      : buildLinearConnectionStatus(args, result.message);
  });
  // Direct credential-store writes. Paired viewers (phones, browsers) get the
  // interactive `*LinearMobileOAuth` pair instead: that token is minted by
  // Linear against a host-issued session, whereas these two accept an arbitrary
  // secret — or wipe the owner's — from whatever device is on the socket. The
  // registry is the gate here, not the absence of client wiring.
  register("cto.setLinearToken", { viewerAllowed: false }, async (payload) => {
    const linearCredentialService = requireService(
      args.linearCredentialService,
      "Linear credential service not available.",
    );
    linearCredentialService.setToken(
      requireString(payload.token, "cto.setLinearToken requires token."),
    );
    return buildLinearConnectionStatus(args);
  });
  register("cto.clearLinearToken", { viewerAllowed: false }, async () => {
    const linearCredentialService = requireService(
      args.linearCredentialService,
      "Linear credential service not available.",
    );
    linearCredentialService.clearToken();
    return buildDisconnectedLinearConnectionStatus(args, "Linear token not configured.");
  });
  register("cto.getLinearQuickView", { viewerAllowed: true }, async () => {
    const credentialStatus = args.linearCredentialService?.getStatus() ?? {
      tokenStored: false,
      authMode: null,
      tokenExpiresAt: null,
      oauthConfigured: false,
    };
    const tokenStored = Boolean(credentialStatus.tokenStored);
    const checkedAt = new Date().toISOString();
    const linearIssueTracker = args.getLinearIssueTracker?.() ?? null;
    const unavailableConnection = {
      tokenStored,
      connected: false,
      viewerId: null,
      viewerName: null,
      checkedAt,
      authMode: credentialStatus.authMode,
      oauthAvailable: credentialStatus.oauthConfigured,
      tokenExpiresAt: credentialStatus.tokenExpiresAt,
      message: tokenStored ? "Linear tracker service unavailable." : "Linear token not configured.",
    };
    if (!linearIssueTracker || !tokenStored) return emptyLinearQuickView(unavailableConnection);
    const status = await linearIssueTracker.getConnectionStatus();
    const connection = {
      tokenStored,
      connected: status.connected,
      viewerId: status.viewerId,
      viewerName: status.viewerName,
      organizationId: status.organizationId,
      organizationName: status.organizationName,
      organizationUrlKey: status.organizationUrlKey,
      organizationLogoUrl: status.organizationLogoUrl,
      viewerIsAdmin: status.viewerIsAdmin,
      checkedAt,
      authMode: credentialStatus.authMode,
      oauthAvailable: credentialStatus.oauthConfigured,
      tokenExpiresAt: credentialStatus.tokenExpiresAt,
      message: status.message,
    };
    if (!status.connected) return emptyLinearQuickView(connection);
    return linearIssueTracker.getQuickView(connection);
  });
  register("cto.getLinearIssuePickerData", { viewerAllowed: true }, async () => {
    const linearIssueTracker = await getConnectedLinearIssueTracker(args);
    if (!linearIssueTracker) {
      return { projects: [], users: [], states: [], labels: [] };
    }
    return await linearIssueTracker.getIssuePickerData();
  });
  register("cto.searchLinearIssues", { viewerAllowed: true }, async (payload) => {
    const linearIssueTracker = await getConnectedLinearIssueTracker(args);
    if (!linearIssueTracker) {
      return { issues: [], pageInfo: { hasNextPage: false, endCursor: null } };
    }
    return linearIssueTracker.searchIssues(parseLinearIssueSearchPayload(payload));
  });
  register("cto.countLinearIssues", { viewerAllowed: true }, async (payload) => {
    const linearIssueTracker = await getConnectedLinearIssueTracker(args);
    if (!linearIssueTracker || !isRecord(payload.queries)) return { counts: {} };
    const queries: Record<string, ReturnType<typeof parseLinearIssueSearchPayload>> = {};
    for (const [key, value] of Object.entries(payload.queries)) {
      if (isRecord(value)) queries[key] = parseLinearIssueSearchPayload(value);
    }
    const cap = asOptionalNumber(payload.cap);
    return linearIssueTracker.countIssues({ queries, ...(cap !== undefined ? { cap } : {}) });
  });
  register("cto.getLinearCustomViews", { viewerAllowed: true }, async () => {
    const linearIssueTracker = await getConnectedLinearIssueTracker(args);
    if (!linearIssueTracker) return [];
    return linearIssueTracker.listCustomViews();
  });
  // Linear's own display settings (read and written back), the rail's lists
  // and one document. The display calls go straight to the tracker: it
  // answers Linear's defaults when Linear isn't connected and keeps a change
  // in ADE, without a connection check per call.
  const linearDisplayView = (payload: Record<string, unknown>) => {
    const customViewId = asNullableTrimmedString(payload.customViewId);
    return {
      viewType: isLinearIssueViewType(payload.viewType) ? payload.viewType : "allIssues" as const,
      ...(customViewId ? { customViewId } : {}),
    };
  };
  register("cto.getLinearViewPreferences", { viewerAllowed: true }, async (payload) => {
    const linearIssueTracker = args.getLinearIssueTracker?.() ?? null;
    if (!linearIssueTracker) return defaultLinearDisplayPreferences();
    return linearIssueTracker.getViewPreferences(linearDisplayView(payload));
  });
  register("cto.updateLinearViewPreferences", { viewerAllowed: true }, async (payload) => {
    const linearIssueTracker = args.getLinearIssueTracker?.() ?? null;
    if (!linearIssueTracker) return linearDisplayFallbackUpdate(payload.patch);
    // Known keys and canonical values only (the tracker checks again).
    return linearIssueTracker.updateViewPreferences({ ...linearDisplayView(payload), patch: parseLinearDisplayPatch(payload.patch) });
  });
  register("cto.getLinearRailData", { viewerAllowed: true }, async (payload) => {
    const linearIssueTracker = await getConnectedLinearIssueTracker(args);
    if (!linearIssueTracker) return emptyLinearRailData();
    return linearIssueTracker.getRailData({ teamKey: asNullableTrimmedString(payload.teamKey) ?? null });
  });
  register("cto.getLinearDocument", { viewerAllowed: true }, async (payload) => {
    const documentId = asTrimmedString(payload.documentId);
    if (!documentId) return null;
    const linearIssueTracker = await getConnectedLinearIssueTracker(args);
    if (!linearIssueTracker) return null;
    return linearIssueTracker.getDocument({ documentId });
  });
  register("cto.getLinearIssue", { viewerAllowed: true }, async (payload) => {
    const issueId = asTrimmedString(payload.issueId);
    if (!issueId) return null;
    const linearIssueTracker = await getConnectedLinearIssueTracker(args);
    if (!linearIssueTracker) return null;
    return linearIssueTracker.fetchIssueById(issueId);
  });
  register("cto.updateLinearIssue", { viewerAllowed: true }, async (payload) => {
    const issueId = requireString(payload.issueId, "cto.updateLinearIssue requires issueId.");
    const linearIssueTracker = await getConnectedLinearIssueTracker(args);
    if (!linearIssueTracker) throw new Error("Linear is not connected on this machine.");
    const stateId = asTrimmedString(payload.stateId);
    const priority = asOptionalNumber(payload.priority);
    const addedLabelIds = asStringArray(payload.addedLabelIds);
    const removedLabelIds = asStringArray(payload.removedLabelIds);
    return linearIssueTracker.updateIssue(issueId, {
      ...(stateId ? { stateId } : {}),
      // A phone cannot send JSON null in its arg dict; "" (or null) unassigns.
      ...(Object.prototype.hasOwnProperty.call(payload, "assigneeId")
        ? { assigneeId: asTrimmedString(payload.assigneeId) || null }
        : {}),
      ...(priority !== undefined ? { priority } : {}),
      ...(addedLabelIds.length ? { addedLabelIds } : {}),
      ...(removedLabelIds.length ? { removedLabelIds } : {}),
      ...(typeof payload.title === "string" && payload.title.trim() ? { title: payload.title } : {}),
      ...(typeof payload.description === "string" ? { description: payload.description } : {}),
    });
  });
  register("cto.createLinearIssue", { viewerAllowed: true }, async (payload) => {
    const linearIssueTracker = await getConnectedLinearIssueTracker(args);
    if (!linearIssueTracker) throw new Error("Linear is not connected on this machine.");
    // The tracker reads the request (`parseLinearIssueCreateInput`).
    return linearIssueTracker.createIssue(payload as unknown as LinearIssueCreateInput);
  });
  register("cto.getLinearIssueCreateOptions", { viewerAllowed: true }, async (payload) => {
    const linearIssueTracker = await getConnectedLinearIssueTracker(args);
    if (!linearIssueTracker) throw new Error("Linear is not connected on this machine.");
    return linearIssueTracker.getIssueCreateOptions(requireString(payload.teamKey, "cto.getLinearIssueCreateOptions requires teamKey."));
  });
  register("cto.listLinearProjectMilestones", { viewerAllowed: true }, async (payload) => {
    const projectId = asTrimmedString(payload.projectId);
    const linearIssueTracker = projectId ? await getConnectedLinearIssueTracker(args) : null;
    return linearIssueTracker && projectId ? linearIssueTracker.listProjectMilestones(projectId) : [];
  });
  // A picture pasted into the create form on the web client or a phone. The
  // bytes cross the sync channel, so they are capped well below Linear's own
  // 50 MB limit.
  register("cto.uploadLinearFile", { viewerAllowed: true }, async (payload) => {
    const dataBase64 = requireString(payload.dataBase64, "cto.uploadLinearFile requires dataBase64.");
    if (dataBase64.length > LINEAR_REMOTE_UPLOAD_MAX_BASE64) {
      throw new Error("That file is over the 10 MB limit for uploads from another device.");
    }
    const linearIssueTracker = await getConnectedLinearIssueTracker(args);
    if (!linearIssueTracker) throw new Error("Linear is not connected on this machine.");
    return linearIssueTracker.uploadFile({
      filename: asTrimmedString(payload.filename) ?? "upload",
      contentType: asTrimmedString(payload.contentType) ?? "application/octet-stream",
      dataBase64,
    });
  });
  register("cto.createLinearIssueComment", { viewerAllowed: true }, async (payload) => {
    const issueId = requireString(payload.issueId, "cto.createLinearIssueComment requires issueId.");
    const body = requireString(payload.body, "cto.createLinearIssueComment requires body.");
    const linearIssueTracker = await getConnectedLinearIssueTracker(args);
    if (!linearIssueTracker) throw new Error("Linear is not connected on this machine.");
    return linearIssueTracker.createComment(issueId, body);
  });
  register("cto.getLinearIssueComments", { viewerAllowed: true }, async (payload) => {
    const issueId = asTrimmedString(payload.issueId);
    if (!issueId) return [];
    const linearIssueTracker = await getConnectedLinearIssueTracker(args);
    if (!linearIssueTracker) return [];
    return linearIssueTracker.fetchIssueComments(issueId);
  });
  register("cto.updateIdentity", { viewerAllowed: true, queueable: true }, async (payload) => {
    const ctoStateService = requireService(args.ctoStateService, "CTO state service not available.");
    const raw = isRecord(payload.patch) ? (payload.patch as Partial<CtoIdentity>) : {};
    // The cross-machine switch is the desktop's alone (see `CtoIdentity`).
    const { crossMachineEnabled: _enabled, ...patch } = raw;
    return ctoStateService.updateIdentity(patch);
  });
}

function registerGitAndFileRemoteCommands({ args, register }: RemoteCommandRegistrationDeps): void {
  register("git.getChanges", { viewerAllowed: true }, async (payload) =>
    requireService(args.diffService, "Diff service not available.").getChanges(parseGetDiffChangesArgs(payload).laneId));
  // Advertising this is how a client learns the host understands `mode:
  // "branch"`: an older host reads an unknown mode as "unstaged" without
  // complaint, so clients send it only after this command exists.
  register("git.getBranchChanges", { viewerAllowed: true }, async (payload) =>
    requireService(args.diffService, "Diff service not available.").getBranchChanges(parseGetDiffChangesArgs(payload).laneId));
  register("git.getFile", { viewerAllowed: true }, async (payload) => {
    const diffService = requireService(args.diffService, "Diff service not available.");
    const parsed = parseGetFileDiffArgs(payload);
    return await diffService.getFileDiff({
      laneId: parsed.laneId,
      filePath: parsed.path,
      mode: parsed.mode,
      compareRef: parsed.compareRef,
      compareTo: parsed.compareTo,
      ...(parsed.refuseIgnored ? { refuseIgnored: true } : {}),
    });
  });
  register("git.getFilePatch", { viewerAllowed: true }, async (payload) => {
    const diffService = requireService(args.diffService, "Diff service not available.");
    const parsed = parseGetFilePatchArgs(payload);
    return await diffService.getFilePatch({
      laneId: parsed.laneId,
      filePath: parsed.path,
      mode: parsed.mode,
      compareRef: parsed.compareRef,
      compareTo: parsed.compareTo,
      ...(parsed.refuseIgnored ? { refuseIgnored: true } : {}),
    });
  });
  register("git.getUserIdentity", { viewerAllowed: true }, async (payload) =>
    requireService(args.gitService, "Git service not available.").getUserIdentity(parseGitUserIdentityArgs(payload)));
  register("files.writeTextAtomic", { viewerAllowed: true, queueable: true }, async (payload) => {
    const parsed = parseWriteTextAtomicArgs(payload);
    args.fileService.writeTextAtomic({ laneId: parsed.laneId, relPath: parsed.path, text: parsed.text });
    return { ok: true };
  });
  register("git.stageFile", { viewerAllowed: true, queueable: true }, async (payload) =>
    requireService(args.gitService, "Git service not available.").stageFile(parseGitFileActionArgs(payload, "git.stageFile")));
  register("git.stageAll", { viewerAllowed: true, queueable: true }, async (payload) =>
    requireService(args.gitService, "Git service not available.").stageAll(parseGitBatchFileActionArgs(payload, "git.stageAll")));
  register("git.unstageFile", { viewerAllowed: true, queueable: true }, async (payload) =>
    requireService(args.gitService, "Git service not available.").unstageFile(parseGitFileActionArgs(payload, "git.unstageFile")));
  register("git.unstageAll", { viewerAllowed: true, queueable: true }, async (payload) =>
    requireService(args.gitService, "Git service not available.").unstageAll(parseGitBatchFileActionArgs(payload, "git.unstageAll")));
  register("git.discardFile", { viewerAllowed: true, queueable: true }, async (payload) =>
    requireService(args.gitService, "Git service not available.").discardFile(parseGitFileActionArgs(payload, "git.discardFile")));
  register("git.restoreStagedFile", { viewerAllowed: true, queueable: true }, async (payload) =>
    requireService(args.gitService, "Git service not available.").restoreStagedFile(parseGitFileActionArgs(payload, "git.restoreStagedFile")));
  register("git.commit", { viewerAllowed: true, queueable: true }, async (payload) =>
    requireService(args.gitService, "Git service not available.").commit(parseGitCommitArgs(payload)));
  register("git.listRecentCommits", { viewerAllowed: true }, async (payload) =>
    requireService(args.gitService, "Git service not available.").listRecentCommits(parseGitListRecentCommitsArgs(payload)));
  register("git.listCommitFiles", { viewerAllowed: true }, async (payload) =>
    requireService(args.gitService, "Git service not available.").listCommitFiles(parseGitListCommitFilesArgs(payload)));
  register("git.getFileHistory", { viewerAllowed: true }, async (payload) =>
    requireService(args.gitService, "Git service not available.").getFileHistory(parseGitGetFileHistoryArgs(payload)));
  register("git.getCommitMessage", { viewerAllowed: true }, async (payload) =>
    requireService(args.gitService, "Git service not available.").getCommitMessage(parseGitGetCommitMessageArgs(payload)));
  register("git.getCommit", { viewerAllowed: true }, async (payload) =>
    requireService(args.gitService, "Git service not available.").getCommit(parseGitGetCommitArgs(payload)));
  register("git.isCommitInLaneHistory", { viewerAllowed: true }, async (payload) =>
    requireService(args.gitService, "Git service not available.").isCommitInLaneHistory(parseGitCommitReachabilityArgs(payload)));
  register("git.revertCommit", { viewerAllowed: true, queueable: true }, async (payload) =>
    requireService(args.gitService, "Git service not available.").revertCommit(parseGitRevertArgs(payload)));
  register("git.cherryPickCommit", { viewerAllowed: true, queueable: true }, async (payload) =>
    requireService(args.gitService, "Git service not available.").cherryPickCommit(parseGitCherryPickArgs(payload)));
  register("git.createTag", { viewerAllowed: true, queueable: true }, async (payload) =>
    requireService(args.gitService, "Git service not available.").createTag(parseGitCreateTagArgs(payload)));
  register("git.resetToCommit", { viewerAllowed: true, queueable: true }, async (payload) =>
    requireService(args.gitService, "Git service not available.").resetToCommit(parseGitResetCommitArgs(payload)));
  register("git.stashPush", { viewerAllowed: true, queueable: true }, async (payload) =>
    requireService(args.gitService, "Git service not available.").stashPush(parseGitStashPushArgs(payload)));
  register("git.stashList", { viewerAllowed: true }, async (payload) =>
    requireService(args.gitService, "Git service not available.").listStashes(parseConflictLaneArgs(payload, "git.stashList")));
  register("git.stashApply", { viewerAllowed: true, queueable: true }, async (payload) =>
    requireService(args.gitService, "Git service not available.").stashApply(parseGitStashRefArgs(payload, "git.stashApply")));
  register("git.stashPop", { viewerAllowed: true, queueable: true }, async (payload) =>
    requireService(args.gitService, "Git service not available.").stashPop(parseGitStashRefArgs(payload, "git.stashPop")));
  register("git.stashDrop", { viewerAllowed: true, queueable: true }, async (payload) =>
    requireService(args.gitService, "Git service not available.").stashDrop(parseGitStashRefArgs(payload, "git.stashDrop")));
  register("git.stashClear", { viewerAllowed: true, queueable: true }, async (payload) =>
    requireService(args.gitService, "Git service not available.").stashClear(parseConflictLaneArgs(payload, "git.stashClear")));
  register("git.fetch", { viewerAllowed: true, queueable: true }, async (payload) =>
    requireService(args.gitService, "Git service not available.").fetch(parseConflictLaneArgs(payload, "git.fetch")));
  register("git.pull", { viewerAllowed: true, queueable: true }, async (payload) =>
    requireService(args.gitService, "Git service not available.").pull(parseGitPullArgs(payload)));
  register("git.undoLastHeadChange", { viewerAllowed: true, queueable: true }, async (payload) =>
    requireService(args.gitService, "Git service not available.").undoLastHeadChange(parseConflictLaneArgs(payload, "git.undoLastHeadChange")));
  register("git.redoLastHeadChange", { viewerAllowed: true, queueable: true }, async (payload) =>
    requireService(args.gitService, "Git service not available.").redoLastHeadChange(parseConflictLaneArgs(payload, "git.redoLastHeadChange")));
  register("git.getSyncStatus", { viewerAllowed: true }, async (payload) =>
    requireService(args.gitService, "Git service not available.").getSyncStatus(parseConflictLaneArgs(payload, "git.getSyncStatus")));
  register("git.getSyncStatuses", { viewerAllowed: true, observesAbort: true }, async (payload) =>
    requireService(args.gitService, "Git service not available.").getSyncStatuses({
      laneIds: asStringArray(payload.laneIds),
      ...(payload.skipRecommendation === true ? { skipRecommendation: true } : {}),
    }));
  register("git.getOriginRemote", { viewerAllowed: true }, async (payload) =>
    requireService(args.gitService, "Git service not available.").getOriginRemote(parseConflictLaneArgs(payload, "git.getOriginRemote")));
  register("git.getOpenPrForBranch", { viewerAllowed: true }, async (payload) =>
    requireService(args.gitService, "Git service not available.").getOpenPrForBranch(parseGitOpenPrForBranchArgs(payload)));
  register("git.sync", { viewerAllowed: true, queueable: true }, async (payload) =>
    requireService(args.gitService, "Git service not available.").sync(parseGitSyncArgs(payload)));
  register("git.push", { viewerAllowed: true, queueable: true }, async (payload) =>
    requireService(args.gitService, "Git service not available.").push(parseGitPushArgs(payload)));
  register("git.getConflictState", { viewerAllowed: true }, async (payload) =>
    requireService(args.gitService, "Git service not available.").getConflictState(parseConflictLaneArgs(payload, "git.getConflictState")));
  register("git.rebaseContinue", { viewerAllowed: true, queueable: true }, async (payload) =>
    requireService(args.gitService, "Git service not available.").rebaseContinue(parseConflictLaneArgs(payload, "git.rebaseContinue")));
  register("git.rebaseAbort", { viewerAllowed: true, queueable: true }, async (payload) =>
    requireService(args.gitService, "Git service not available.").rebaseAbort(parseConflictLaneArgs(payload, "git.rebaseAbort")));
  register("git.mergeContinue", { viewerAllowed: true, queueable: true }, async (payload) =>
    requireService(args.gitService, "Git service not available.").mergeContinue(parseConflictLaneArgs(payload, "git.mergeContinue")));
  register("git.mergeBaseIn", { viewerAllowed: true, queueable: true }, async (payload) =>
    requireService(args.gitService, "Git service not available.").mergeBaseIn({
      laneId: requireString(payload.laneId, "git.mergeBaseIn requires laneId."),
    }));
  register("git.mergeAbort", { viewerAllowed: true, queueable: true }, async (payload) =>
    requireService(args.gitService, "Git service not available.").mergeAbort(parseConflictLaneArgs(payload, "git.mergeAbort")));
  register("git.listBranches", { viewerAllowed: true }, async (payload) =>
    requireService(args.gitService, "Git service not available.").listBranches(parseGitListBranchesArgs(payload)));
  register("git.checkoutBranch", { viewerAllowed: true, queueable: true }, async (payload) =>
    requireService(args.gitService, "Git service not available.").checkoutBranch(parseGitCheckoutBranchArgs(payload)));
}

function registerTerminalRemoteCommands({ args, register }: RemoteCommandRegistrationDeps): void {
  register("terminal.list", { viewerAllowed: true }, async (payload) =>
    args.ptyService.listTerminals(parseTerminalListArgs(payload)));
  register("terminal.activeForChat", { viewerAllowed: true }, async (payload) =>
    args.ptyService.activeForChat(parseTerminalActiveForChatArgs(payload)));
}

/**
 * One archive across lanes, chats, and shells, for the web client and phone.
 * Same service the action registry and Electron IPC build; it needs the
 * project DB, so a host without one simply does not serve `archive.*`.
 */
function registerArchiveRemoteCommands({ args, register }: RemoteCommandRegistrationDeps): void {
  const db = args.db;
  if (!db) return;
  const archive = () => createArchiveService({
    db,
    laneService: args.laneService,
    sessionService: args.sessionService,
    ptyService: args.ptyService,
    agentChatService: args.agentChatService ?? null,
    projectConfigService: args.projectConfigService ?? null,
    laneEnvironmentService: args.laneEnvironmentService ?? null,
    portAllocationService: args.portAllocationService ?? null,
    logger: args.logger,
  });
  // The archive service parses its own input, the same for every transport.
  register("archive.list", { viewerAllowed: true }, async (payload) => archive().list(payload));
  register("archive.summary", { viewerAllowed: true }, async (payload) => archive().summary(payload));
  register("archive.restore", { viewerAllowed: true, queueable: true }, async (payload) => archive().restore(payload));
  register("archive.delete", { viewerAllowed: true, queueable: false }, async (payload) => archive().delete(payload));
}

function registerConflictRemoteCommands({ args, register }: RemoteCommandRegistrationDeps): void {
  register("conflicts.getLaneStatus", { viewerAllowed: true }, async (payload) =>
    requireService(args.conflictService, "Conflict service not available.").getLaneStatus(parseConflictLaneArgs(payload, "conflicts.getLaneStatus")));
  register("conflicts.listOverlaps", { viewerAllowed: true }, async (payload) =>
    requireService(args.conflictService, "Conflict service not available.").listOverlaps(parseConflictLaneArgs(payload, "conflicts.listOverlaps")));
  register("conflicts.getBatchAssessment", { viewerAllowed: true }, async () =>
    requireService(args.conflictService, "Conflict service not available.").getBatchAssessment());
}

function registerMiscRemoteCommands({ args, register }: RemoteCommandRegistrationDeps): void {
  register("rebase.scanNeeds", { viewerAllowed: true }, async () =>
    requireService(args.conflictService, "Conflict service not available.").scanRebaseNeeds());
  // One lane, computed fresh (with its conflict prediction): the Catch up menu.
  register("rebase.getNeed", { viewerAllowed: true }, async (payload) =>
    requireService(args.conflictService, "Conflict service not available.")
      .getRebaseNeed(parseConflictLaneArgs(payload, "rebase.getNeed").laneId));
  register("history.listOperations", { viewerAllowed: true }, async (payload) =>
    requireService(args.operationService, "Operation service not available.").list(parseListOperationsArgs(payload)));
  register("github.getStatus", { viewerAllowed: true, observesAbort: true }, async (payload): Promise<GitHubStatus> =>
    requireService(args.githubService, "GitHub service not available.").getStatus({
      forceRefresh: payload.forceRefresh === true,
    }));
  // Per-computer opt-out of account-shared GitHub credentials (`gh` / PAT):
  // owner-only write (same security boundary as `providerLogins.setOnComputer`).
  register("github.setAccountCredentialOnComputer", { viewerAllowed: false, controllerAllowed: true, queueable: false }, async (payload): Promise<GitHubStatus> => {
    const kind = payload.kind === "gh" || payload.kind === "pat" ? payload.kind : null;
    if (!kind) throw new Error("Expected 'kind' to be 'gh' or 'pat'.");
    const enabled = payload.enabled === true;
    const github = requireService(args.githubService, "GitHub service not available.");
    await github.setAccountCredentialOnComputer({ kind, enabled });
    return await github.getStatus();
  });
  register("github.getRemoteStatus", { viewerAllowed: true, observesAbort: true }, async (): Promise<GitHubRemoteStatus> =>
    requireService(args.githubService, "GitHub service not available.").getRemoteStatus());
  // The web client's PR timers run in the browser but spend THIS machine's
  // quota. Without this registration its adapter falls back to an all-null
  // budget and its 5-second checks loop never sees the reserve.
  register("github.getRequestBudget", { viewerAllowed: true, observesAbort: true }, async (): Promise<GitHubRequestBudget> =>
    requireService(args.githubService, "GitHub service not available.").getRequestBudget());
  register("github.detectRepo", { viewerAllowed: true, observesAbort: true }, async (): Promise<GitHubRepoRef | null> =>
    requireService(args.githubService, "GitHub service not available.").detectRepo());
  register("github.listRepoIssues", { viewerAllowed: true, observesAbort: true }, async (payload) => {
    const parsed = parseGitHubRepoIssueListArgs(payload);
    return requireService(args.githubService, "GitHub service not available.").listRepoIssues(
      parsed.owner,
      parsed.name,
      { state: parsed.state },
    );
  });
  register("github.getIssue", { viewerAllowed: true, observesAbort: true }, async (payload) => {
    const parsed = parseGitHubGetIssueArgs(payload);
    return requireService(args.githubService, "GitHub service not available.").getIssue(
      parsed.owner,
      parsed.name,
      parsed.number,
    );
  });
  // The issue viewer and the GitHub Issues pane (see docs/features/issues).
  register("github.getRepoIssueSummary", { viewerAllowed: true, observesAbort: true }, async (payload) => {
    const { owner, name } = parseGitHubRepoArgs(payload, "github.getRepoIssueSummary");
    return requireService(args.githubService, "GitHub service not available.").getRepoIssueSummary(owner, name);
  });
  register("github.listRepoIssueList", { viewerAllowed: true, observesAbort: true }, async (payload) => {
    const { owner, name } = parseGitHubRepoArgs(payload, "github.listRepoIssueList");
    return requireService(args.githubService, "GitHub service not available.").listRepoIssueList(owner, name, parseGitHubIssueListState(payload.state));
  });
  register("github.listIssueComments", { viewerAllowed: true, observesAbort: true }, async (payload) => {
    const parsed = parseGitHubGetIssueArgs(payload);
    return requireService(args.githubService, "GitHub service not available.").listIssueComments(
      parsed.owner,
      parsed.name,
      parsed.number,
    );
  });
  register("github.getIssueWriteAccess", { viewerAllowed: true, observesAbort: true }, async (payload) => {
    const { owner, name } = parseGitHubRepoArgs(payload, "github.getIssueWriteAccess");
    return requireService(args.githubService, "GitHub service not available.").getIssueWriteAccess(owner, name, {
      force: payload.force === true,
    });
  });
  register("github.listRepoMilestones", { viewerAllowed: true, observesAbort: true }, async (payload) => {
    const { owner, name } = parseGitHubRepoArgs(payload, "github.listRepoMilestones");
    return requireService(args.githubService, "GitHub service not available.").listRepoMilestones(owner, name);
  });
  register("github.listRepoLabels", { viewerAllowed: true, observesAbort: true }, async (payload) => {
    const { owner, name } = parseGitHubRepoArgs(payload, "github.listRepoLabels");
    return requireService(args.githubService, "GitHub service not available.").listRepoLabels(owner, name);
  });
  register("github.listRepoCollaborators", { viewerAllowed: true, observesAbort: true }, async (payload) => {
    const { owner, name } = parseGitHubRepoArgs(payload, "github.listRepoCollaborators");
    return requireService(args.githubService, "GitHub service not available.").listRepoCollaborators(owner, name);
  });
  register("github.createIssue", { viewerAllowed: true }, async (payload) => {
    const { owner, name } = parseGitHubRepoArgs(payload, "github.createIssue");
    return requireService(args.githubService, "GitHub service not available.").createIssue(
      owner,
      name,
      parseGitHubIssueCreateInput(payload.input),
    );
  });
  register("github.listIssueTemplates", { viewerAllowed: true, observesAbort: true }, async (payload) => {
    const { owner, name } = parseGitHubRepoArgs(payload, "github.listIssueTemplates");
    return requireService(args.githubService, "GitHub service not available.").listIssueTemplates(owner, name);
  });
  register("github.listIssueTypes", { viewerAllowed: true, observesAbort: true }, async (payload) => {
    const { owner } = parseGitHubRepoArgs(payload, "github.listIssueTypes");
    return requireService(args.githubService, "GitHub service not available.").listIssueTypes(owner);
  });
  register("github.updateIssue", { viewerAllowed: true }, async (payload) => {
    const parsed = parseGitHubGetIssueArgs(payload);
    return requireService(args.githubService, "GitHub service not available.").updateIssue(
      parsed.owner,
      parsed.name,
      parsed.number,
      parseGitHubIssueUpdate(payload.patch),
    );
  });
  register("github.commentOnIssue", { viewerAllowed: true }, async (payload) => {
    const parsed = parseGitHubGetIssueArgs(payload);
    const body = requireString(payload.body, "github.commentOnIssue requires body.");
    return requireService(args.githubService, "GitHub service not available.").commentOnIssue(
      parsed.owner,
      parsed.name,
      parsed.number,
      body,
    );
  });
  register("github.publishCurrentProject", { viewerAllowed: true }, async (payload): Promise<PublishProjectResult> => {
    const { owner, name, description, isPrivate } = parsePublishCurrentProjectArgs(payload);
    return await requireService(args.githubService, "GitHub service not available.").publishCurrentProject({
      ...(owner ? { owner } : {}),
      name,
      ...(description ? { description } : {}),
      isPrivate,
    });
  }, "project");
  const jira = () => requireService(args.getJiraService?.(), "Jira service not available on this machine.");
  register("jira.getConnectionStatus", { viewerAllowed: true, observesAbort: true }, async () => jira().getConnectionStatus());
  register("jira.connect", { viewerAllowed: false }, async (payload) => jira().connect({
    siteUrl: requireString(payload.siteUrl, "jira.connect requires siteUrl."),
    email: requireString(payload.email, "jira.connect requires email."),
    apiToken: requireString(payload.apiToken, "jira.connect requires apiToken."),
  }));
  register("jira.disconnect", { viewerAllowed: false }, async () => jira().disconnect());
  register("jira.listProjects", { viewerAllowed: true, observesAbort: true }, async (payload) =>
    jira().listProjects({ ...(typeof payload.query === "string" ? { query: payload.query } : {}) }));
  register("jira.listIssues", { viewerAllowed: true, observesAbort: true }, async (payload) => {
    const state: JiraIssueListState = payload.state === "done" || payload.state === "all" ? payload.state : "open";
    const projectKeys = Array.isArray(payload.projectKeys)
      ? payload.projectKeys.filter((value): value is string => typeof value === "string")
      : undefined;
    const limit = typeof payload.limit === "number" && Number.isFinite(payload.limit) ? payload.limit : undefined;
    const args = {
      ...(projectKeys ? { projectKeys } : {}),
      state,
      ...(payload.assignee === "me" ? { assignee: "me" as const } : {}),
      ...(typeof payload.query === "string" ? { query: payload.query } : {}),
      ...(typeof payload.jql === "string" ? { jql: payload.jql } : {}),
      ...(limit !== undefined ? { limit } : {}),
      ...(typeof payload.cursor === "string" ? { cursor: payload.cursor } : {}),
    };
    return jira().listIssues(args);
  });
  register("jira.getIssue", { viewerAllowed: true, observesAbort: true }, async (payload) =>
    jira().getIssue({ key: requireString(payload.key, "jira.getIssue requires key.") }));
  register("jira.listComments", { viewerAllowed: true, observesAbort: true }, async (payload) =>
    jira().listComments({
      key: requireString(payload.key, "jira.listComments requires key."),
      cursor: typeof payload.cursor === "string" ? payload.cursor : null,
    }));
  register("jira.listTransitions", { viewerAllowed: true, observesAbort: true }, async (payload) =>
    jira().listTransitions({ key: requireString(payload.key, "jira.listTransitions requires key.") }));
  register("jira.listAssignableUsers", { viewerAllowed: true, observesAbort: true }, async (payload) => jira().listAssignableUsers({
    ...(typeof payload.projectKey === "string" ? { projectKey: payload.projectKey } : {}),
    ...(typeof payload.key === "string" ? { key: payload.key } : {}),
    ...(typeof payload.query === "string" ? { query: payload.query } : {}),
  }));
  register("jira.listLabels", { viewerAllowed: true, observesAbort: true }, async (payload) =>
    jira().listLabels({ ...(typeof payload.query === "string" ? { query: payload.query } : {}) }));
  register("jira.getCreateMeta", { viewerAllowed: true, observesAbort: true }, async (payload) =>
    jira().getCreateMeta({ projectKey: requireString(payload.projectKey, "jira.getCreateMeta requires projectKey.") }));
  register("jira.addComment", { viewerAllowed: false }, async (payload) => jira().addComment({
    key: requireString(payload.key, "jira.addComment requires key."),
    body: requireString(payload.body, "jira.addComment requires body."),
  }));
  register("jira.updateIssue", { viewerAllowed: false }, async (payload) => jira().updateIssue({
    key: requireString(payload.key, "jira.updateIssue requires key."),
    ...(typeof payload.title === "string" ? { title: payload.title } : {}),
    ...(typeof payload.description === "string" ? { description: payload.description } : {}),
    ...(Array.isArray(payload.labels) ? { labels: payload.labels.filter((value): value is string => typeof value === "string") } : {}),
    ...(Object.prototype.hasOwnProperty.call(payload, "assigneeAccountId")
      ? { assigneeAccountId: typeof payload.assigneeAccountId === "string" ? payload.assigneeAccountId : null }
      : {}),
    ...(typeof payload.priorityId === "string" ? { priorityId: payload.priorityId } : {}),
    ...(Object.prototype.hasOwnProperty.call(payload, "dueDate")
      ? { dueDate: typeof payload.dueDate === "string" ? payload.dueDate : null }
      : {}),
  }));
  register("jira.transitionIssue", { viewerAllowed: false }, async (payload) => jira().transitionIssue({
    key: requireString(payload.key, "jira.transitionIssue requires key."),
    transitionId: requireString(payload.transitionId, "jira.transitionIssue requires transitionId."),
  }));
  register("jira.createIssue", { viewerAllowed: false }, async (payload) => jira().createIssue({
    projectKey: requireString(payload.projectKey, "jira.createIssue requires projectKey."),
    issueTypeId: requireString(payload.issueTypeId, "jira.createIssue requires issueTypeId."),
    title: requireString(payload.title, "jira.createIssue requires title."),
    ...(typeof payload.description === "string" ? { description: payload.description } : {}),
    ...(Array.isArray(payload.labels) ? { labels: payload.labels.filter((value): value is string => typeof value === "string") } : {}),
    ...(typeof payload.assigneeAccountId === "string" ? { assigneeAccountId: payload.assigneeAccountId } : {}),
    ...(typeof payload.priorityId === "string" ? { priorityId: payload.priorityId } : {}),
    ...(typeof payload.parentKey === "string" ? { parentKey: payload.parentKey } : {}),
    ...(typeof payload.dueDate === "string" ? { dueDate: payload.dueDate } : {}),
  }));
  register("projectConfig.get", { viewerAllowed: true }, async () =>
    redactProjectConfigSnapshotForRemote(
      requireService(args.projectConfigService, "Project config service not available.").get(),
    ));
  register("projectConfig.save", { viewerAllowed: true }, async (payload) => {
    const projectConfigService = requireService(args.projectConfigService, "Project config service not available.");
    const candidate = mergeProjectConfigCandidateForRemote(
      parseProjectConfigSaveArgs(payload).candidate,
      projectConfigService.get(),
    );
    return redactProjectConfigSnapshotForRemote(projectConfigService.save(candidate));
  });
  // The answer to a setting that moved to the account with a different value
  // on this computer (the hosted web client's Settings).
  register("projectConfig.resolveAccountSettingNotice", { viewerAllowed: true }, async (payload) => {
    const key = requireString(payload.key, "projectConfig.resolveAccountSettingNotice requires key.");
    const choice = payload.choice === "use_local" ? "use_local" : "keep";
    return redactProjectConfigSnapshotForRemote(
      requireService(args.projectConfigService, "Project config service not available.").resolveAccountSettingNotice({ key, choice }),
    );
  });
  register("ai.getStatus", { viewerAllowed: true, observesAbort: true }, async (payload, context) => {
    try {
      return await runAiStatusWithTimeout(
        () => buildAiSettingsStatus(args.aiIntegrationService, {
          force: payload.force === true,
          refreshOpenCodeInventory: payload.refreshOpenCodeInventory === true,
        }),
        context.signal,
      );
    } catch (error) {
      if (isDatabaseClosedError(error)) return getUnavailableAiStatus();
      throw error;
    }
  });
  // Settings writes. `ai.getStatus` shipped without them, so every AI settings
  // change made from the web client resolved to its fallback and persisted
  // nothing while the UI reported success.
  //
  // `ai.storeApiKey` is deliberately NOT registered: a secret never leaves
  // the browser, so the web adapter rejects the save itself
  // (`webclient/adapter/misc.ts`). Adding a key stays a desktop-only
  // operation, and the web control says so.
  // Jev answers like the desktop action: null is "use your own logic", never an error.
  register("ai.jevDecide", { viewerAllowed: true }, async (payload) =>
    args.jevService ? args.jevService.decide(payload as unknown as Parameters<JevService["decide"]>[0]) : null);
  register("ai.jevStatus", { viewerAllowed: true }, async () => args.jevService?.status() ?? null);
  register("ai.updateConfig", { viewerAllowed: true, queueable: true }, async (payload) => {
    const projectConfigService = requireService(args.projectConfigService, "Project config service not available.");
    projectConfigService.updateAiConfig(payload as Partial<AiConfig>);
    // Mirrors the desktop IPC handler: a changed AI config can retarget the
    // model scheduled work runs on.
    void args.agentChatService?.refreshScheduledWork();
    return { ok: true };
  });
  register("ai.deleteApiKey", { viewerAllowed: true, queueable: true }, async (payload) => {
    const provider = requireString(payload.provider, "ai.deleteApiKey requires provider.");
    deleteApiKey(provider);
    try {
      // The key store mutation already succeeded; cache invalidation is a
      // freshness step and must not fail the delete.
      args.aiIntegrationService?.invalidateProviderReadinessCaches();
    } catch {
      // ignore
    }
    return { ok: true };
  });
  // Sign-ins the phone and the hosted web client run on THIS machine: an agent
  // CLI's own login (Grok, Devin, Muse, Copilot, Droid, Kimi) and
  // Antigravity's. The same runners as the desktop's `ai.cliLogin*` and
  // `ai.antigravitySignIn*` actions. All are a controller's: a running
  // sign-in's status carries its link and device code, as an account sign-in's
  // does (`providerAccounts.loginStatus`).
  // Loaded at first use, as the desktop's actions load them.
  const cliLoginRunner = async () =>
    (await import("../../../../desktop/src/main/services/ai/machineAgentCliLoginRunner")).getMachineAgentCliLoginRunner();
  const antigravitySignIn = () => import("../../../../desktop/src/main/services/ai/antigravitySignIn");
  const invalidateReadinessAfterSignIn = () => {
    try {
      args.aiIntegrationService?.invalidateProviderReadinessCaches();
    } catch (error) {
      // A freshness step; the sign-in itself already landed.
      args.logger.warn("ai.cli_login_cache_invalidation_failed", {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  };
  register("ai.cliLoginStart", { viewerAllowed: false, controllerAllowed: true, queueable: false }, async (payload) =>
    (await cliLoginRunner()).start(payload as unknown as AgentCliLoginStartArgs), "runtime");
  register("ai.cliLoginStatus", { viewerAllowed: false, controllerAllowed: true }, async (payload) => {
    const status = (await cliLoginRunner()).status(requireString(payload.loginId, "ai.cliLoginStatus requires loginId."));
    if (status.state === "succeeded") invalidateReadinessAfterSignIn();
    return status;
  }, "runtime");
  register("ai.cliLoginSubmitCode", { viewerAllowed: false, controllerAllowed: true, queueable: false }, async (payload) =>
    (await cliLoginRunner()).submitCode(
      requireString(payload.loginId, "ai.cliLoginSubmitCode requires loginId."),
      requireString(payload.code, "ai.cliLoginSubmitCode requires code."),
    ), "runtime");
  register("ai.cliLoginCancel", { viewerAllowed: false, controllerAllowed: true, queueable: false }, async (payload) =>
    (await cliLoginRunner()).cancel(requireString(payload.loginId, "ai.cliLoginCancel requires loginId.")), "runtime");
  register("ai.antigravitySignInStatus", { viewerAllowed: false, controllerAllowed: true }, async () => {
    const state = await (await antigravitySignIn()).getAntigravitySignInState();
    if (state.phase === "succeeded") invalidateReadinessAfterSignIn();
    return state;
  }, "runtime");
  register("ai.antigravitySignInStart", { viewerAllowed: false, controllerAllowed: true, queueable: false }, async (payload) =>
    (await antigravitySignIn()).startAntigravitySignIn(payload as unknown as AntigravitySignInStartArgs), "runtime");
  register("ai.antigravitySignInComplete", { viewerAllowed: false, controllerAllowed: true, queueable: false }, async (payload) =>
    (await antigravitySignIn()).completeAntigravitySignIn({
      flowId: requireString(payload.flowId, "ai.antigravitySignInComplete requires flowId."),
      callbackUrl: requireString(payload.callbackUrl, "ai.antigravitySignInComplete requires callbackUrl."),
    }), "runtime");
  register("ai.antigravitySignInCancel", { viewerAllowed: false, controllerAllowed: true, queueable: false }, async (payload) =>
    (await antigravitySignIn()).cancelAntigravitySignIn({ flowId: requireString(payload.flowId, "ai.antigravitySignInCancel requires flowId.") }), "runtime");
  // ADE's pinned copy of a provider's tool on THIS machine, the same calls as
  // the desktop's `ai.pinnedToolStatus` / `ai.pinnedToolDownload` actions. The
  // phone's and the web client's Free page download OpenCode with them.
  // Reading is a viewer's; a download is a controller's.
  const pinnedProviderTools = () => import("../../../../desktop/src/main/services/ai/pinnedProviderTools");
  // `open`: a model surface opened this provider's page, so a missing agent
  // this machine shows signs of using starts downloading (`askForModels`).
  // A viewer may read the status, but only a controller's `open` downloads.
  register("ai.pinnedToolStatus", { viewerAllowed: true }, async (payload, context) => {
    const provider = requireString(payload.provider, "ai.pinnedToolStatus requires provider.");
    if (payload.open === true && context.controller === true) {
      (await agentToolSignInFetch()).requestAgentToolForModels(provider, { kind: provider === "cursor" ? "cli" : "chat" });
    }
    return (await pinnedProviderTools()).getPinnedProviderToolStatus(provider);
  }, "runtime");
  register("ai.pinnedToolDownload", { viewerAllowed: false, controllerAllowed: true, queueable: false }, async (payload) =>
    (await pinnedProviderTools()).startPinnedProviderToolDownload(
      requireString(payload.provider, "ai.pinnedToolDownload requires provider."),
    ), "runtime");
  register("ai.listCursorCloudRepositories", { viewerAllowed: true }, async (payload) =>
    requireService(args.aiIntegrationService, "AI integration service not available.").listCursorCloudRepositories({
      refresh: payload.refresh === true,
    }));
  register("ai.listCursorCloudAgents", { viewerAllowed: true }, async (payload) =>
    requireService(args.aiIntegrationService, "AI integration service not available.").listCursorCloudAgents({
      includeArchived: payload.includeArchived !== false,
      limit: typeof payload.limit === "number" ? payload.limit : undefined,
      cursor: typeof payload.cursor === "string" ? payload.cursor : undefined,
    }));
  register("ai.listCursorCloudRuns", { viewerAllowed: true }, async (payload) =>
    requireService(args.aiIntegrationService, "AI integration service not available.").listCursorCloudRuns({
      agentId: requireString(payload.agentId, "ai.listCursorCloudRuns requires agentId."),
      limit: typeof payload.limit === "number" ? payload.limit : undefined,
      cursor: typeof payload.cursor === "string" ? payload.cursor : undefined,
    }));
  register("ai.createCursorCloudRun", { viewerAllowed: false, controllerAllowed: true, queueable: false }, async (payload) => {
    const serviceTier = asOptionalCursorCloudServiceTier(payload.serviceTier);
    const result = await requireService(args.aiIntegrationService, "AI integration service not available.").createCursorCloudRun(
      {
        ...payload,
        ...(serviceTier !== undefined ? { serviceTier } : {}),
      } as Parameters<ReturnType<typeof createAiIntegrationService>["createCursorCloudRun"]>[0],
    );
    args.cursorCloudFleetService?.invalidateCache();
    return result;
  });
  register("ai.getCursorCloudLaneSecretNames", { viewerAllowed: true }, async (payload) =>
    requireService(args.aiIntegrationService, "AI integration service not available.").getCursorCloudLaneSecretNames(
      requireString(payload.laneId, "ai.getCursorCloudLaneSecretNames requires laneId."),
    ));
  register("ai.archiveCursorCloudAgent", { viewerAllowed: false, controllerAllowed: true, queueable: false }, async (payload) => {
    await requireService(args.aiIntegrationService, "AI integration service not available.").archiveCursorCloudAgent(
      requireString(payload.agentId, "ai.archiveCursorCloudAgent requires agentId."),
    );
    args.cursorCloudFleetService?.invalidateCache();
  });
  register("ai.unarchiveCursorCloudAgent", { viewerAllowed: false, controllerAllowed: true, queueable: false }, async (payload) => {
    await requireService(args.aiIntegrationService, "AI integration service not available.").unarchiveCursorCloudAgent(
      requireString(payload.agentId, "ai.unarchiveCursorCloudAgent requires agentId."),
    );
    args.cursorCloudFleetService?.invalidateCache();
  });
  register("ai.deleteCursorCloudAgent", { viewerAllowed: false, controllerAllowed: true, queueable: false }, async (payload) => {
    await requireService(args.aiIntegrationService, "AI integration service not available.").deleteCursorCloudAgent(
      requireString(payload.agentId, "ai.deleteCursorCloudAgent requires agentId."),
    );
    args.cursorCloudFleetService?.invalidateCache();
  });
  register("ai.getCursorCloudAgent", { viewerAllowed: true }, async (payload) =>
    requireService(args.aiIntegrationService, "AI integration service not available.").getCursorCloudAgent(
      requireString(payload.agentId, "ai.getCursorCloudAgent requires agentId."),
    ));
  register("ai.getCursorAgentUsage", { viewerAllowed: true }, async (payload) =>
    requireService(args.aiIntegrationService, "AI integration service not available.").getCursorAgentUsage({
      agentId: requireString(payload.agentId, "ai.getCursorAgentUsage requires agentId."),
      ...(typeof payload.runId === "string" ? { runId: payload.runId } : {}),
    }));
  register("ai.listCursorCloudArtifacts", { viewerAllowed: true }, async (payload) =>
    requireService(args.aiIntegrationService, "AI integration service not available.").listCursorCloudArtifacts(
      requireString(payload.agentId, "ai.listCursorCloudArtifacts requires agentId."),
    ));
  register("ai.downloadCursorCloudArtifact", { viewerAllowed: true }, async (payload) => {
    const artifact = await requireService(args.aiIntegrationService, "AI integration service not available.").downloadCursorCloudArtifact({
      agentId: requireString(payload.agentId, "ai.downloadCursorCloudArtifact requires agentId."),
      path: requireString(payload.path, "ai.downloadCursorCloudArtifact requires path."),
    });
    if (
      !Number.isSafeInteger(artifact.sizeBytes)
      || artifact.sizeBytes < 0
      || artifact.sizeBytes > CURSOR_CLOUD_ARTIFACT_MAX_BYTES
    ) {
      throw new Error(
        `Cursor Cloud artifact is too large to transfer (max ${CURSOR_CLOUD_ARTIFACT_MAX_BYTES} bytes).`,
      );
    }
    return artifact;
  });
  register("ai.cursorCloudStreamRun", { viewerAllowed: true, queueable: false }, async (payload) => {
    const agentId = requireString(payload.agentId, "ai.cursorCloudStreamRun requires agentId.");
    const runId = requireString(payload.runId, "ai.cursorCloudStreamRun requires runId.");
    return { subscriptionId: `cursor-cloud-stream-${agentId}-${runId}` };
  });
  register("ai.cancelCursorCloudRun", { viewerAllowed: false, controllerAllowed: true, queueable: false }, async (payload) => {
    await requireService(args.agentChatService, "Agent chat service not available.").cancelCursorCloudRun({
      agentId: requireString(payload.agentId, "ai.cancelCursorCloudRun requires agentId."),
      runId: requireString(payload.runId, "ai.cancelCursorCloudRun requires runId."),
    });
    args.cursorCloudFleetService?.invalidateCache();
  });
  register("ai.cursorCloudFollowUp", { viewerAllowed: false, controllerAllowed: true, queueable: false }, async (payload) => {
    const serviceTier = asOptionalCursorCloudServiceTier(payload.serviceTier);
    const result = await requireService(args.agentChatService, "Agent chat service not available.").cursorCloudFollowUp({
      agentId: requireString(payload.agentId, "ai.cursorCloudFollowUp requires agentId."),
      prompt: requireString(payload.prompt, "ai.cursorCloudFollowUp requires prompt."),
      ...(typeof payload.idempotencyKey === "string" ? { idempotencyKey: payload.idempotencyKey } : {}),
      ...(typeof payload.modelId === "string" || payload.modelId === null ? { modelId: payload.modelId as string | null } : {}),
      ...(serviceTier !== undefined ? { serviceTier } : {}),
    });
    args.cursorCloudFleetService?.invalidateCache();
    return result;
  });
  register("ai.openCursorCloudChat", { viewerAllowed: true, queueable: false }, async (payload) => {
    const sessionId = asTrimmedString(payload.sessionId);
    const modelId = asTrimmedString(payload.modelId);
    const reasoningEffort = asTrimmedString(payload.reasoningEffort);
    const fastMode = asOptionalBoolean(payload.fastMode);
    const serviceTier = asOptionalCursorCloudServiceTier(payload.serviceTier);
    return requireService(args.agentChatService, "Agent chat service not available.").openCursorCloudChat({
      cloudAgentId: requireString(payload.cloudAgentId, "ai.openCursorCloudChat requires cloudAgentId."),
      laneId: requireString(payload.laneId, "ai.openCursorCloudChat requires laneId."),
      ...(sessionId ? { sessionId } : {}),
      ...(modelId ? { modelId } : {}),
      // `asTrimmedString` returns null, never undefined, so this has to test
      // for null: forwarding it would clear the session's reasoning effort on
      // every mobile, web, and relay call that omits the field.
      ...(reasoningEffort !== null ? { reasoningEffort } : {}),
      ...(fastMode !== undefined ? { fastMode } : {}),
      ...(serviceTier !== undefined ? { serviceTier } : {}),
    });
  });
  register("ai.watchCursorCloudMirror", { viewerAllowed: true, queueable: false }, async (payload) => {
    if (typeof payload.watching !== "boolean") {
      throw new Error("ai.watchCursorCloudMirror requires watching to be a boolean.");
    }
    requireService(args.agentChatService, "Agent chat service not available.").watchCursorCloudMirror({
      sessionId: requireString(payload.sessionId, "ai.watchCursorCloudMirror requires sessionId."),
      watching: payload.watching,
    });
  });
  register("ai.cursorCloudFleet", { viewerAllowed: true }, async (payload) => {
    const fleetService = requireService(args.cursorCloudFleetService, "Cursor Cloud fleet not available.");
    return fleetService.getFleet({
      includeArchived: payload.includeArchived !== false,
      limit: typeof payload.limit === "number" ? payload.limit : undefined,
    });
  });
  // Keep the runtime-action spelling used by the desktop preload alongside
  // the historical fleet command used by iOS clients.
  register("ai.getCursorCloudFleet", { viewerAllowed: true }, async (payload) => {
    const fleetService = requireService(args.cursorCloudFleetService, "Cursor Cloud fleet not available.");
    return fleetService.getFleet({
      includeArchived: payload.includeArchived !== false,
      limit: typeof payload.limit === "number" ? payload.limit : undefined,
    });
  });
  // Lane resolution can import a new lane (host state mutation), so like
  // pull it is refused for read-only viewers.
  register("ai.cursorCloudResolveLane", { viewerAllowed: false, controllerAllowed: true }, async (payload) => {
    const fleetService = requireService(args.cursorCloudFleetService, "Cursor Cloud fleet not available.");
    return fleetService.resolveLaneForAgent(
      requireString(payload.agentId, "ai.cursorCloudResolveLane requires agentId."),
    );
  });
  // Pull mutates host lane worktrees (fetch + merge), so like chat.launchCli
  // it is refused for read-only viewers and never queued — it must run now,
  // against lane state as it exists at request time.
  register("ai.cursorCloudPullIntoLane", { viewerAllowed: false, controllerAllowed: true }, async (payload) => {
    const fleetService = requireService(args.cursorCloudFleetService, "Cursor Cloud fleet not available.");
    return fleetService.pullIntoLane(
      requireString(payload.agentId, "ai.cursorCloudPullIntoLane requires agentId."),
    );
  });
  register("ai.cursorCloudStopRun", { viewerAllowed: false, controllerAllowed: true, queueable: false }, async (payload) => {
    const fleetService = requireService(args.cursorCloudFleetService, "Cursor Cloud fleet not available.");
    return fleetService.stopAgentRun(
      requireString(payload.agentId, "ai.cursorCloudStopRun requires agentId."),
    );
  });

  // Cloud agents (Devin Cloud and Cursor Cloud): one contract for both
  // providers, the same one the desktop reaches over `ade.cloudAgents.*`. The
  // list is read-only; open can create a lane and a chat, and stop, archive
  // and launch act on the provider, so those are refused for viewers and run
  // now rather than queue.
  const cloudAgents = () => requireService(args.cloudAgentsService, "Cloud agents are not available.");
  register("ai.listCloudAgents", { viewerAllowed: true }, async (payload) =>
    cloudAgents().list({
      provider: requireCloudAgentProvider(payload.provider, "ai.listCloudAgents"),
      ...(payload.force === true ? { force: true } : {}),
    }));
  register("ai.openCloudAgent", { viewerAllowed: false, controllerAllowed: true, queueable: false }, async (payload) =>
    cloudAgents().open({
      provider: requireCloudAgentProvider(payload.provider, "ai.openCloudAgent"),
      id: requireCloudAgentId(payload.id, "ai.openCloudAgent"),
    }));
  register("ai.stopCloudAgent", { viewerAllowed: false, controllerAllowed: true, queueable: false }, async (payload) =>
    cloudAgents().stop({
      provider: requireCloudAgentProvider(payload.provider, "ai.stopCloudAgent"),
      id: requireCloudAgentId(payload.id, "ai.stopCloudAgent"),
    }));
  register("ai.archiveCloudAgent", { viewerAllowed: false, controllerAllowed: true, queueable: false }, async (payload) =>
    cloudAgents().archive({
      provider: requireCloudAgentProvider(payload.provider, "ai.archiveCloudAgent"),
      id: requireCloudAgentId(payload.id, "ai.archiveCloudAgent"),
      archived: payload.archived !== false,
    }));
  register("ai.launchCloudAgent", { viewerAllowed: false, controllerAllowed: true, queueable: false }, async (payload) => {
    const prompt = requireString(payload.prompt, "ai.launchCloudAgent requires prompt.");
    if (prompt.length > 100_000) throw new Error("ai.launchCloudAgent prompt is too long.");
    const shortOptional = (value: unknown, name: string): string | null => {
      if (typeof value !== "string" || !value.trim()) return null;
      if (value.length > 256) throw new Error(`ai.launchCloudAgent ${name} is too long.`);
      return value.trim();
    };
    return cloudAgents().launch({
      provider: requireCloudAgentProvider(payload.provider, "ai.launchCloudAgent"),
      prompt,
      model: shortOptional(payload.model, "model"),
      platform: shortOptional(payload.platform, "platform"),
      laneId: shortOptional(payload.laneId, "laneId"),
    });
  });
}

function requireCloudAgentProvider(value: unknown, action: string): "devin" | "cursor" {
  if (value === "devin" || value === "cursor") return value;
  throw new Error(`${action} requires provider 'devin' or 'cursor'.`);
}

function requireCloudAgentId(value: unknown, action: string): string {
  const id = requireString(value, `${action} requires id.`).trim();
  if (id.length > 256) throw new Error(`${action} id is too long.`);
  return id;
}

export type PrRefreshSnapshotScope = "all" | "active" | "none";

type PrRefreshSyncArgs = {
  prId: string | null;
  prIds: string[];
  includeSnapshots: PrRefreshSnapshotScope;
};

/**
 * Serialized snapshot bytes one `prs.refresh` reply may carry. Snapshots past
 * it are listed in `omittedSnapshotPrIds`; the client fetches those one PR at
 * a time (`prs.refresh { prId }`) when the PR is opened.
 */
export const PR_REFRESH_SNAPSHOT_BUDGET_BYTES = 6 * 1024 * 1024;

function parsePrRefreshSyncArgs(payload: Record<string, unknown>): PrRefreshSyncArgs {
  const raw = payload.includeSnapshots;
  // Old phones send no args; they get the bounded default.
  const includeSnapshots: PrRefreshSnapshotScope = raw === "all" || raw === "none" ? raw : "active";
  return {
    prId: asTrimmedString(payload.prId),
    prIds: asStringArray(payload.prIds),
    includeSnapshots,
  };
}

function isOpenPrState(state: string | null | undefined): boolean {
  return state === "open" || state === "draft";
}

async function listLiveLaneIdsForPrRefresh(args: SyncRemoteCommandServiceArgs): Promise<Set<string> | null> {
  try {
    const lanes = await args.laneService.list({ includeArchived: false, includeStatus: false });
    return new Set(lanes.map((lane) => lane.id));
  } catch (error) {
    args.logger.warn("sync.prs_refresh.live_lanes_failed", {
      error: error instanceof Error ? error.message : String(error),
    });
    return null;
  }
}

/**
 * `prs.refresh` for sync clients. Without `prId`/`prIds` it returns the whole
 * PR list (small) but only the snapshots that matter now: PRs that are open or
 * whose lane is still live. Snapshots for merged PRs on archived lanes load on
 * demand. Every reply is capped at `PR_REFRESH_SNAPSHOT_BUDGET_BYTES` of
 * snapshots, so the reply can never grow with the project's PR history.
 */
export async function refreshPullRequestsForSync(
  args: Pick<SyncRemoteCommandServiceArgs, "prService" | "laneService" | "logger">,
  input: PrRefreshSyncArgs,
  budgetBytes: number = PR_REFRESH_SNAPSHOT_BUDGET_BYTES,
): Promise<{
  refreshedCount: number;
  prs: PrSummary[];
  snapshots: PrSnapshotHydration[];
  snapshotScope: PrRefreshSnapshotScope | "requested";
  omittedSnapshotPrIds: string[];
}> {
  const { prId, prIds } = input;
  let refreshArgs: { prId?: string; prIds?: string[] } = {};
  if (prId) refreshArgs = { prId };
  else if (prIds.length > 0) refreshArgs = { prIds };
  await args.prService.refresh(refreshArgs);
  const allPrs = await args.prService.listAll();
  const requestedPrIds = new Set(prId ? [prId] : prIds);
  const isRequested = requestedPrIds.size > 0;
  const prs = isRequested ? allPrs.filter((pr) => requestedPrIds.has(pr.id)) : allPrs;
  let refreshedCount = prs.length;
  if (prId) refreshedCount = 1;
  else if (prIds.length > 0) refreshedCount = prIds.length;

  let snapshotScope: PrRefreshSnapshotScope | "requested" = isRequested ? "requested" : input.includeSnapshots;
  if (input.includeSnapshots === "none") snapshotScope = "none";
  let snapshotPrIds: string[] | null;
  if (snapshotScope === "none") {
    snapshotPrIds = [];
  } else if (snapshotScope === "requested") {
    snapshotPrIds = [...requestedPrIds];
  } else if (snapshotScope === "all") {
    snapshotPrIds = null;
  } else {
    const liveLaneIds = await listLiveLaneIdsForPrRefresh(args as SyncRemoteCommandServiceArgs);
    snapshotPrIds = allPrs
      .filter((pr) => isOpenPrState(pr.state) || (liveLaneIds?.has(pr.laneId) ?? false))
      .map((pr) => pr.id);
  }
  const wantedPrIds = snapshotPrIds === null ? null : new Set(snapshotPrIds);
  const readCandidates = () => (snapshotPrIds === null
    ? args.prService.listSnapshots()
    : snapshotPrIds.length === 0
      ? []
      : prId
        ? args.prService.listSnapshots({ prId })
        : args.prService.listSnapshots({ prIds: snapshotPrIds }))
    // The service narrows in SQL; this keeps the reply exact regardless.
    .filter((snapshot) => wantedPrIds === null || wantedPrIds.has(snapshot.prId));

  let candidates = readCandidates();
  // `prService.refresh({ prId })` updates only the summary row in `pull_requests`,
  // never `pull_request_snapshots`. When a client explicitly asks for a single
  // PR's snapshot (for example an older phone opening a PR whose detail was
  // never opened on desktop, or whose snapshot only holds polled checks),
  // hydrate the missing snapshot parts so it never receives a partial/empty row.
  if (
    prId
    && snapshotScope !== "none"
    && typeof args.prService.refreshSnapshots === "function"
  ) {
    const targetPr = prs.find((pr) => pr.id === prId);
    if (targetPr) {
      const existing = candidates.find((snapshot) => snapshot.prId === prId);
      const missingFiles = (targetPr.additions > 0 || targetPr.deletions > 0) && (!existing || existing.files.length === 0);
      if (!existing || existing.detail == null || existing.status == null || existing.commits == null || missingFiles) {
        try {
          await args.prService.refreshSnapshots({ prId });
          candidates = readCandidates();
        } catch (error) {
          args.logger.warn("sync.prs_refresh.snapshot_hydrate_failed", {
            prId,
            error: error instanceof Error ? error.message : String(error),
          });
        }
      }
    }
  }

  // Open PRs first, so a budget cut drops history rather than live work.
  const stateByPrId = new Map(allPrs.map((pr) => [pr.id, pr.state] as const));
  const ordered = [...candidates].sort((left, right) =>
    Number(isOpenPrState(stateByPrId.get(right.prId))) - Number(isOpenPrState(stateByPrId.get(left.prId))));
  const snapshots: PrSnapshotHydration[] = [];
  const omittedSnapshotPrIds: string[] = [];
  let usedBytes = 0;
  for (const snapshot of ordered) {
    const bytes = measureSyncRemoteCommandResultBytes(snapshot);
    // A single requested PR always goes out; the command-level guard still
    // refuses it if it alone is over the sync limit.
    if (usedBytes + bytes > budgetBytes && !(prId && snapshots.length === 0)) {
      omittedSnapshotPrIds.push(snapshot.prId);
      continue;
    }
    usedBytes += bytes;
    snapshots.push(snapshot);
  }
  if (omittedSnapshotPrIds.length > 0) {
    args.logger.info("sync.prs_refresh.snapshots_over_budget", {
      snapshotScope,
      includedCount: snapshots.length,
      omittedCount: omittedSnapshotPrIds.length,
      usedBytes,
      budgetBytes,
    });
  }
  return { refreshedCount, prs, snapshots, snapshotScope, omittedSnapshotPrIds };
}

function registerPrAndDeeplinkRemoteCommands({ args, register }: RemoteCommandRegistrationDeps): void {
  register("prs.list", { viewerAllowed: true, observesAbort: true }, async (payload) => {
    const allPrs = await args.prService.listAll();
    // `activeOnly: true`: only open and draft PRs, for a phone's first screen
    // (a busy project has hundreds of merged ones; their rows also reach the
    // phone's replica). Older hosts ignore it and send every PR.
    const prs = payload?.activeOnly === true
      ? allPrs.filter((pr) => pr.state === "open" || pr.state === "draft")
      : allPrs;
    // `conditional: true` (newer phones): `{ prs, signature, notModified }`, so
    // a connect whose PR list did not change downloads a signature instead of
    // every PR (over 100 KB on a busy project). `omitNullFields` leaves out
    // null fields. Older clients get the bare array.
    if (payload?.conditional !== true) return prs;
    const reply = respondWithSignature({ prs }, asTrimmedString(payload.ifNoneMatch), {});
    if (reply.notModified || payload.omitNullFields !== true) return reply;
    return { ...reply, prs: (prs as object[]).map(withoutNullFields) };
  });
  register("prs.listOpenForRepo", { viewerAllowed: true, observesAbort: true }, async () => args.prService.listOpenPullRequests());
  register("prs.getForLane", { viewerAllowed: true, observesAbort: true }, async (payload) =>
    args.prService.getForLane(parseLaneIdArgs(payload, "prs.getForLane").laneId));
  // Manual per-badge ⟳ sync + focus reconcile, so the web/mobile surfaces reach
  // the same heal path as desktop (both are already in ADE_ACTION_ALLOWLIST.pr).
  register("prs.syncLanePr", { viewerAllowed: true }, async (payload) =>
    args.prService.syncLanePr(parseLaneIdArgs(payload, "prs.syncLanePr").laneId));
  register("prs.reconcileOnFocus", { viewerAllowed: true }, async (payload) =>
    args.prService.reconcileOnFocus({ force: payload?.force === true }));
  // The phone waits 120 s for these two (SyncRequestTimeout.commandTimeoutNanoseconds): they fan out
  // to GitHub. The host answers inside that wait instead of at its 60 s default.
  register("prs.refresh", { viewerAllowed: true, observesAbort: true, budgetMs: PR_GITHUB_READ_COMMAND_BUDGET_MS }, async (payload) =>
    refreshPullRequestsForSync(args, parsePrRefreshSyncArgs(payload)));
  // iOS "Send to your Mac" deeplink bounce. Mobile cannot natively open a
  // lane / repo-branch / cross-repo PR deeplink, so it forwards the URL to
  // the paired desktop via this command. Desktop main.ts wires up
  // `dispatchDeeplinkUrl` to parse the URL and route through the renderer's
  // navigation service. In the ade-cli runtime (no desktop windows) the
  // handler returns a clear "not available" so the iOS caller can fall back.
  register("deeplinks.open", { viewerAllowed: true, queueable: false }, async (payload) => {
    const url = asTrimmedString(payload.url);
    if (!url) {
      throw new Error("deeplinks.open requires a url.");
    }
    const parsedDeeplink = parseDeeplink(url);
    if (!parsedDeeplink.ok) {
      throw new Error(`Invalid deeplink: ${formatDeeplinkParseError(parsedDeeplink.error)}`);
    }
    if (!args.dispatchDeeplinkUrl) {
      return {
        ok: false,
        message: "Desktop navigation is unavailable in this runtime.",
      };
    }
    return await args.dispatchDeeplinkUrl(url);
  });
  register("prs.getDetail", { viewerAllowed: true, observesAbort: true }, async (payload) => args.prService.getDetail(requirePrId(payload, "prs.getDetail")));
  register("prs.getDetailBundle", { viewerAllowed: true, observesAbort: true }, async (payload) =>
    args.prService.getDetailBundle(requirePrId(payload, "prs.getDetailBundle")));
  register("prs.postReviewComment", { viewerAllowed: true, queueable: true }, async (payload) =>
    args.prService.postReviewComment(parsePostPrReviewCommentArgs(payload)));
  register("prs.delete", { viewerAllowed: false, queueable: true }, async (payload) =>
    args.prService.delete(parseDeletePrArgs(payload)));
  register("prs.cleanupBranch", { viewerAllowed: false, queueable: true }, async (payload) =>
    args.prService.cleanupBranch(parseCleanupPrBranchArgs(payload)));
  register("prs.listWithConflicts", { viewerAllowed: true, observesAbort: true }, async (payload) =>
    args.prService.listWithConflicts({ includeConflictAnalysis: payload.includeConflictAnalysis === true }));
  register("prs.listSnapshots", { viewerAllowed: true, observesAbort: true }, async (payload) => {
    const prIds = asStringArray(payload.prIds);
    return args.prService.listSnapshots({
      ...(asTrimmedString(payload.prId) ? { prId: asTrimmedString(payload.prId)! } : {}),
      ...(Array.isArray(payload.prIds) ? { prIds } : {}),
    });
  });
  register("prs.getStatus", { viewerAllowed: true, observesAbort: true }, async (payload) => args.prService.getStatus(requirePrId(payload, "prs.getStatus")));
  register("prs.getChecks", { viewerAllowed: true, observesAbort: true }, async (payload) => args.prService.getChecks(requirePrId(payload, "prs.getChecks")));
  register("prs.getReviews", { viewerAllowed: true, observesAbort: true }, async (payload) => args.prService.getReviews(requirePrId(payload, "prs.getReviews")));
  register("prs.getComments", { viewerAllowed: true, observesAbort: true }, async (payload) => args.prService.getComments(requirePrId(payload, "prs.getComments")));
  register("prs.getFiles", { viewerAllowed: true, observesAbort: true }, async (payload) => args.prService.getFiles(requirePrId(payload, "prs.getFiles")));
  register("prs.getCommits", { viewerAllowed: true, observesAbort: true }, async (payload) => args.prService.getCommits(requirePrId(payload, "prs.getCommits")));
  register("prs.getGitHubSnapshot", { viewerAllowed: true, observesAbort: true, budgetMs: PR_GITHUB_READ_COMMAND_BUDGET_MS }, async (payload) =>
    args.prService.getGithubSnapshot({
      force: payload.force === true,
      automaticRefresh: payload.automaticRefresh === true,
      includeExternalClosed: payload.includeExternalClosed === true,
      revalidate: payload.revalidate !== false,
      includeStateCounts: payload.includeStateCounts === true,
      ...(typeof payload.historyPageLimit === "number" && Number.isFinite(payload.historyPageLimit)
        ? { historyPageLimit: Math.max(1, Math.floor(payload.historyPageLimit)) }
        : {}),
    }));
  register("prs.listGitHubFilterOptions", { viewerAllowed: true, observesAbort: true }, async (payload) =>
    args.prService.listGithubFilterOptions({
      kind: payload.kind === "author" || payload.kind === "assignee" ? payload.kind : "label",
      query: typeof payload.query === "string" ? payload.query : null,
      repoOwner: typeof payload.repoOwner === "string" ? payload.repoOwner : null,
      repoName: typeof payload.repoName === "string" ? payload.repoName : null,
    }));
  register("prs.searchGitHubPrs", { viewerAllowed: true, observesAbort: true }, async (payload) =>
    args.prService.searchGithubPrs({
      state: payload.state === "closed" || payload.state === "merged" || payload.state === "all" ? payload.state : "open",
      filters: normalizeGitHubPrListFilters(payload.filters),
      text: typeof payload.text === "string" ? payload.text : null,
      cursor: typeof payload.cursor === "string" ? payload.cursor : null,
      force: payload.force === true,
      repoOwner: typeof payload.repoOwner === "string" ? payload.repoOwner : null,
      repoName: typeof payload.repoName === "string" ? payload.repoName : null,
    }));
  register("prs.listGithubStacks", { viewerAllowed: true, observesAbort: true }, async (payload) =>
    args.prService.listGithubStacks(parseListGithubStacksArgs(payload, "prs.listGithubStacks")));
  register("prs.syncGithubStacks", { viewerAllowed: true, queueable: true }, async (payload) =>
    args.prService.syncGithubStacks(parseListGithubStacksArgs(payload, "prs.syncGithubStacks")));
  register("prs.getReviewThreads", { viewerAllowed: true, observesAbort: true }, async (payload) => args.prService.getReviewThreads(requirePrId(payload, "prs.getReviewThreads")));
  register("prs.getActionRuns", { viewerAllowed: true, observesAbort: true }, async (payload) => args.prService.getActionRuns(requirePrId(payload, "prs.getActionRuns")));
  register("prs.getActivity", { viewerAllowed: true, observesAbort: true }, async (payload) => args.prService.getActivity(requirePrId(payload, "prs.getActivity")));
  register("prs.getDeployments", { viewerAllowed: true, observesAbort: true }, async (payload) => args.prService.getDeployments(requirePrId(payload, "prs.getDeployments")));
  register("prs.getWorkflowGraph", { viewerAllowed: true, observesAbort: true }, async (payload) => args.prService.getWorkflowGraph({
    prId: requirePrId(payload, "prs.getWorkflowGraph"),
    force: payload.force === true,
  }));
  register("prs.getCheckLog", { viewerAllowed: true, observesAbort: true }, async (payload) => {
    const jobId = asOptionalNumber(payload.jobId);
    if (jobId == null || !Number.isInteger(jobId) || jobId <= 0) {
      throw new Error("prs.getCheckLog requires a positive integer jobId.");
    }
    const maxLines = asOptionalNumber(payload.maxLines);
    return args.prService.getCheckLog({
      prId: requirePrId(payload, "prs.getCheckLog"),
      jobId,
      ...(maxLines != null ? { maxLines } : {}),
      // A passed job no longer downloads its log automatically, so `includeLog`
      // is the only way a client asks for one anyway. Rebuilding this payload
      // field-by-field means a forgotten field is silently dropped, not a type
      // error: without this line a remote client's explicit "load the log"
      // would no-op with no diagnostic.
      ...(payload.includeLog === true ? { includeLog: true } : {}),
    });
  });
  // Coordinate-based PR reads for PRs that are not mapped to an ADE lane (no DB
  // row). The preload sends these `*ByGithub` runtime actions before falling
  // back to IPC, so the socket runtime must register them alongside the
  // row-based reads. Args are GitHub coordinates: { repoOwner, repoName, githubPrNumber }.
  register("prs.getDetailByGithub", { viewerAllowed: true, observesAbort: true }, async (payload) => args.prService.getDetailByGithub(requirePrGithubCoords(payload, "prs.getDetailByGithub")));
  register("prs.getFilesByGithub", { viewerAllowed: true, observesAbort: true }, async (payload) => args.prService.getFilesByGithub(requirePrGithubCoords(payload, "prs.getFilesByGithub")));
  register("prs.getCommitsByGithub", { viewerAllowed: true, observesAbort: true }, async (payload) => args.prService.getCommitsByGithub(requirePrGithubCoords(payload, "prs.getCommitsByGithub")));
  register("prs.getActionRunsByGithub", { viewerAllowed: true, observesAbort: true }, async (payload) => args.prService.getActionRunsByGithub(requirePrGithubCoords(payload, "prs.getActionRunsByGithub")));
  register("prs.getActivityByGithub", { viewerAllowed: true, observesAbort: true }, async (payload) => args.prService.getActivityByGithub(requirePrGithubCoords(payload, "prs.getActivityByGithub")));
  register("prs.getStatusByGithub", { viewerAllowed: true, observesAbort: true }, async (payload) => args.prService.getStatusByGithub(requirePrGithubCoords(payload, "prs.getStatusByGithub")));
  register("prs.getChecksByGithub", { viewerAllowed: true, observesAbort: true }, async (payload) => args.prService.getChecksByGithub(requirePrGithubCoords(payload, "prs.getChecksByGithub")));
  register("prs.getReviewsByGithub", { viewerAllowed: true, observesAbort: true }, async (payload) => args.prService.getReviewsByGithub(requirePrGithubCoords(payload, "prs.getReviewsByGithub")));
  register("prs.getCommentsByGithub", { viewerAllowed: true, observesAbort: true }, async (payload) => args.prService.getCommentsByGithub(requirePrGithubCoords(payload, "prs.getCommentsByGithub")));
  register("prs.getReviewThreadsByGithub", { viewerAllowed: true, observesAbort: true }, async (payload) => args.prService.getReviewThreadsByGithub(requirePrGithubCoords(payload, "prs.getReviewThreadsByGithub")));
  register("prs.getMobileGithubDetail", { viewerAllowed: true, observesAbort: true }, async (payload) =>
    args.prService.getMobileGithubDetail(requirePrGithubCoords(payload, "prs.getMobileGithubDetail")));
  register("prs.createFromLane", { viewerAllowed: true, queueable: true }, async (payload) => args.prService.createFromLane(parseCreatePrArgs(payload)));
  register("prs.createGithubStack", { viewerAllowed: true, queueable: true }, async (payload) =>
    args.prService.createGithubStack(parseCreateGithubStackArgs(payload)));
  register("prs.addGithubStackPullRequests", { viewerAllowed: true, queueable: true }, async (payload) =>
    args.prService.addGithubStackPullRequests(parseAddGithubStackPullRequestsArgs(payload)));
  register("prs.unstackGithubStack", { viewerAllowed: true, queueable: true }, async (payload) =>
    args.prService.unstackGithubStack(parseUnstackGithubStackArgs(payload)));
  register("prs.linkChatSession", { viewerAllowed: true, queueable: true }, async (payload) =>
    args.prService.linkChatSession(parseLinkPrChatSessionArgs(payload)));
  register("prs.unlinkChatSession", { viewerAllowed: true, queueable: true }, async (payload) =>
    args.prService.unlinkChatSession(parseUnlinkPrChatSessionArgs(payload)));
  register("prs.linkChatStack", { viewerAllowed: true, queueable: true }, async (payload) =>
    args.prService.linkChatStack(parseLinkPrChatStackArgs(payload)));
  // Same reach as `chat.send`: arming a watch is how a client asks the agent
  // to keep working on its PR.
  register("prs.setChatWatch", { viewerAllowed: true, queueable: true }, async (payload) =>
    args.prService.setChatWatch(parseSetPrChatWatchArgs(payload)));
  register("prs.getChatWatches", { viewerAllowed: true, observesAbort: true }, async (payload) =>
    args.prService.getChatWatches(parseGetPrChatWatchArgs(payload)));
  // A read: the signed URL of a private repo's PR picture or video. The token
  // stays on this machine; never queued, since a stale signed URL is useless.
  register("prs.resolveMedia", { viewerAllowed: true, observesAbort: true }, async (payload) =>
    args.prService.resolveMedia({
      url: requireString(payload.url, "prs.resolveMedia requires url."),
      repoOwner: requireString(payload.repoOwner, "prs.resolveMedia requires repoOwner."),
      repoName: requireString(payload.repoName, "prs.resolveMedia requires repoName."),
    }));
  register("prs.listChatSessionsForPr", { viewerAllowed: true, observesAbort: true }, async (payload) =>
    args.prService.listChatSessionsForPr(parseListPrChatSessionsArgs(payload)));
  register("prs.getStackLinkOffer", { viewerAllowed: true, observesAbort: true }, async (payload) =>
    args.prService.getStackLinkOffer({
      sessionId: requireString(payload.sessionId, "prs.getStackLinkOffer requires sessionId."),
      prId: asTrimmedString(payload.prId) || null,
    }));
  register("prs.linkToLane", { viewerAllowed: true, queueable: true }, async (payload) => args.prService.linkToLane(parseLinkPrToLaneArgs(payload)));
  register("prs.preflightCreateLaneFromPrBranch", { viewerAllowed: true, observesAbort: true }, async (payload) => args.prService.preflightCreateLaneFromPrBranch(parseCreateLaneFromPrBranchArgs(payload)));
  register("prs.createLaneFromPrBranch", { viewerAllowed: true, queueable: true }, async (payload) => args.prService.createLaneFromPrBranch(parseCreateLaneFromPrBranchArgs(payload)));
  register("prs.land", { viewerAllowed: true, queueable: true }, async (payload) => args.prService.land(parseLandPrArgs(payload)));
  register("prs.updateBranch", { viewerAllowed: true, queueable: true }, async (payload) => args.prService.updateBranch(parseUpdateBranchArgs(payload)));
  register("prs.close", { viewerAllowed: true, queueable: true }, async (payload) => {
    await args.prService.closePr(parseClosePrArgs(payload));
    return { ok: true };
  });
  register("prs.reopen", { viewerAllowed: true, queueable: true }, async (payload) => {
    await args.prService.reopenPr(parseReopenPrArgs(payload));
    return { ok: true };
  });
  register("prs.setDraft", { viewerAllowed: true, queueable: true }, async (payload) => {
    await args.prService.setDraft(parseSetPrDraftArgs(payload));
    return { ok: true };
  });
  register("prs.setAutoMerge", { viewerAllowed: true, queueable: true }, async (payload) => {
    await args.prService.setAutoMerge(parseSetPrAutoMergeArgs(payload));
    return { ok: true };
  });
  register("prs.requestReviewers", { viewerAllowed: true, queueable: true }, async (payload) => {
    await args.prService.requestReviewers(parseRequestReviewersArgs(payload));
    return { ok: true };
  });
  register("prs.rerunChecks", { viewerAllowed: true, queueable: true }, async (payload) => {
    await args.prService.rerunChecks(parseRerunPrChecksArgs(payload));
    return { ok: true };
  });
  register("prs.addComment", { viewerAllowed: true, queueable: true }, async (payload) =>
    args.prService.addComment(parseAddPrCommentArgs(payload)));
  register("prs.updateTitle", { viewerAllowed: true, queueable: true }, async (payload) => {
    await args.prService.updateTitle(parseUpdatePrTitleArgs(payload));
    return { ok: true };
  });
  // The host checks the comment belongs to this PR and was written by the
  // signed-in account before it PATCHes (`updateGithubCommentByCoords`).
  register("prs.updateComment", { viewerAllowed: true, queueable: true }, async (payload) =>
    args.prService.updateComment(parseUpdatePrCommentArgs(payload)));
  register("prs.updateBody", { viewerAllowed: true, queueable: true }, async (payload) => {
    await args.prService.updateBody(parseUpdatePrBodyArgs(payload));
    return { ok: true };
  });
  // The PR writing helpers the web client's PR pages use: the description
  // editor (a PR opened from the GitHub list may have no local row, which
  // `updateBody` needs), and the people, teams, issues and PRs behind the
  // reviewer picker and the @ / # menus. Reads are not queued: a late answer
  // to a search helps nobody.
  register("prs.updateDescription", { viewerAllowed: true, queueable: true }, async (payload) => {
    // A call without a body is a broken call, not a request to clear the
    // description. An empty string is that request.
    if (typeof payload.body !== "string") throw new Error("prs.updateDescription requires body.");
    await args.prService.updateDescription({
      prId: requirePrId(payload, "prs.updateDescription"),
      body: payload.body,
    });
    return { ok: true };
  });
  register("prs.searchMentionables", { viewerAllowed: true }, async (payload) =>
    args.prService.searchMentionables({
      ...prRepoArgs(payload),
      query: typeof payload.query === "string" ? payload.query : "",
      ...(payload.includeTeams === true ? { includeTeams: true } : {}),
    }));
  register("prs.getRepoReferences", { viewerAllowed: true }, async (payload) =>
    args.prService.getRepoReferences(prRepoArgs(payload)));
  register("prs.setLabels", { viewerAllowed: true, queueable: true }, async (payload) => {
    await args.prService.setLabels(parseSetPrLabelsArgs(payload));
    return { ok: true };
  });
  // Not queueable: the caller shows the assignees GitHub answered with and
  // rolls back its optimistic change on failure, so a late replay helps nobody.
  register("prs.setAssignees", { viewerAllowed: true }, async (payload) =>
    args.prService.setAssignees({
      prId: requirePrId(payload, "prs.setAssignees"),
      add: asStringArray(payload.add),
      remove: asStringArray(payload.remove),
    }));
  register("prs.submitReview", { viewerAllowed: true, queueable: true }, async (payload) => {
    await args.prService.submitReview(parseSubmitPrReviewArgs(payload));
    return { ok: true };
  });
  register("prs.replyToReviewThread", { viewerAllowed: true, queueable: true }, async (payload) =>
    args.prService.replyToReviewThread(parseReplyToReviewThreadArgs(payload)));
  register("prs.setReviewThreadResolved", { viewerAllowed: true, queueable: true }, async (payload) =>
    args.prService.setReviewThreadResolved(parseSetReviewThreadResolvedArgs(payload)));
  register("prs.reactToComment", { viewerAllowed: true, queueable: true }, async (payload) => {
    await args.prService.reactToComment(parseReactToCommentArgs(payload));
    return { ok: true };
  });
  register("prs.getMobileSnapshot", { viewerAllowed: true, observesAbort: true }, async () => args.prService.getMobileSnapshot());
}

let projectRemoteCommandDescriptors: SyncRemoteCommandDescriptor[] | null = null;

/**
 * The descriptors a full project runtime registers, without booting one.
 * Registration is pure — every handler reads its services when it runs — so a
 * registry built over absent services records exactly the action, scope and
 * policy table. The brain's projectless ingress advertises its routable
 * project commands from this. Families a runtime registers only when a
 * service exists follow it: `workTools.*` is in (every project runtime the
 * brain boots builds one); `macDesktop.*` and `personalChats.*` are out, and
 * neither is routable to a project anyway.
 */
export function listProjectRemoteCommandDescriptors(): SyncRemoteCommandDescriptor[] {
  projectRemoteCommandDescriptors ??= createSyncRemoteCommandService({
    workToolsStateService: {},
    computerUseArtifactBrokerService: {},
  } as unknown as SyncRemoteCommandServiceArgs).getDescriptors();
  return projectRemoteCommandDescriptors;
}

export function createSyncRemoteCommandService(args: SyncRemoteCommandServiceArgs) {
  const registry = new Map<SyncRemoteCommandAction, RegisteredRemoteCommand>();
  // Mac Desktop leases per sync connection. See `MacDesktopConnectionLeases`:
  // a socket close must return control immediately, and this is the only place
  // that knows which derived holder ids a given socket took.
  const macDesktopConnectionLeases: MacDesktopConnectionLeases = new Map();
  const remoteCommandResultMaxBytes = args.remoteCommandResultMaxBytes ?? SYNC_REMOTE_COMMAND_RESULT_MAX_BYTES;

  const register = (
    action: SyncRemoteCommandAction,
    policy: RemoteCommandRegistrationPolicy,
    handler: (
      payload: Record<string, unknown>,
      context: SyncRemoteCommandExecutionContext,
    ) => Promise<unknown>,
    scope: SyncRemoteCommandDescriptor["scope"] = "project",
  ) => {
    const { observesAbort = false, budgetMs, ...descriptorPolicy } = policy;
    registry.set(action, {
      descriptor: { action, scope, policy: descriptorPolicy },
      observesAbort,
      budgetMs: typeof budgetMs === "number" && Number.isFinite(budgetMs) && budgetMs > 0 ? budgetMs : null,
      handler,
    });
  };

  // ADE Web's "What's new" seen pages: one account setting, read and grown
  // through this brain because a browser has no account-settings store. Only
  // this key, and only by union, so a caller can add seen pages but never
  // remove one or touch any other setting. Not in the lane-share guest list:
  // a guest's pages would land on the host's account.
  register("announcements.getSeen", { viewerAllowed: true }, async () => {
    if (!args.accountSettingsStore) return { available: false, value: {} };
    return {
      available: true,
      value: normalizeSeenAnnouncements(args.accountSettingsStore.get(ACCOUNT_SCOPE_ALL, ANNOUNCEMENTS_SEEN_SETTING_KEY)),
    };
  }, "runtime");
  register("announcements.markSeen", { viewerAllowed: true }, async (payload) => {
    const store = requireService(args.accountSettingsStore, "Account settings are not available on this machine.");
    const current = normalizeSeenAnnouncements(store.get(ACCOUNT_SCOPE_ALL, ANNOUNCEMENTS_SEEN_SETTING_KEY));
    const merged = mergeSeenAnnouncements(current, normalizeSeenAnnouncements(payload.seen));
    if (seenAnnouncementsCover(current, merged)) return { ok: true, value: current };
    if (!store.set(ACCOUNT_SCOPE_ALL, ANNOUNCEMENTS_SEEN_SETTING_KEY, merged)) {
      return { ok: false, value: current };
    }
    return { ok: true, value: merged };
  }, "runtime");

  register("analytics.capture", { viewerAllowed: true }, async (payload) => {
    if (!args.productAnalyticsService) {
      return { accepted: false, reason: "not_configured" };
    }
    const parsed = parseProductAnalyticsCapture(payload);
    if (!parsed.ok) return { accepted: false, reason: parsed.reason };
    return args.productAnalyticsService.capture(parsed.value);
  }, "runtime");

  register("analytics.flush", { viewerAllowed: true }, async () =>
    args.productAnalyticsService ? await args.productAnalyticsService.flush() : false,
  "runtime");

  register("analytics.getStatus", { viewerAllowed: true }, async () =>
    args.productAnalyticsService?.getStatus() ?? {
      configured: false,
      enabled: true,
      effective: false,
      host: "not_configured",
      dailyBudget: 200,
      acceptedToday: 0,
      droppedToday: 0,
      day: new Date().toISOString().slice(0, 10),
    }, "runtime");

  // Consent for a paired browser/phone is peer-scoped by SyncHostService.
  // This handler intentionally never changes the machine-wide preference.
  register("analytics.setClientEnabled", { viewerAllowed: true }, async (payload) => {
    if (typeof payload.enabled !== "boolean") {
      throw new Error("analytics.setClientEnabled requires a boolean enabled value.");
    }
    return args.productAnalyticsService?.getStatus() ?? {
      configured: false,
      enabled: true,
      effective: false,
      host: "not_configured",
      dailyBudget: 200,
      acceptedToday: 0,
      droppedToday: 0,
      day: new Date().toISOString().slice(0, 10),
    };
  }, "runtime");

  register("usage.getAdeStats", { viewerAllowed: true }, async (payload) => {
    if (!args.usageTrackingService) throw new Error("Usage stats are not available in this runtime.");
    const preset = asTrimmedString(payload.preset);
    if (preset && !isAdeUsageRangePreset(preset)) {
      throw new Error("usage.getAdeStats preset must be today, 7d, 30d, year, or all.");
    }
    const scope = asTrimmedString(payload.scope);
    if (scope && !isAdeUsageScope(scope)) {
      throw new Error("usage.getAdeStats scope must be account, machine, or project.");
    }
    const since = asTrimmedString(payload.since);
    if (since && Number.isNaN(Date.parse(since))) {
      throw new Error("usage.getAdeStats since must be an ISO timestamp.");
    }
    const until = asTrimmedString(payload.until);
    if (until && Number.isNaN(Date.parse(until))) {
      throw new Error("usage.getAdeStats until must be an ISO timestamp.");
    }
    return await args.usageTrackingService.getAdeUsageStats({
      ...(isAdeUsageRangePreset(preset) ? { preset } : {}),
      ...(isAdeUsageScope(scope) ? { scope } : {}),
      ...(since ? { since } : {}),
      ...(until ? { until } : {}),
      // Only an explicit user Refresh sets this; it bypasses the account
      // fan-out's rate floor, so it is passed through strictly by identity
      // rather than by truthiness.
      ...(payload.force === true ? { force: true } : {}),
    });
  });

  // The brain's GitHub contribution calendar (its `gh` login), for the Home
  // Contributions widget on clients that have no `gh` of their own. Viewer
  // peers are the owner's own paired devices, and it is day counts only, the
  // same exposure as usage.getQuotaSnapshot and usage.getUsageRollup.
  register("usage.getGithubContributions", { viewerAllowed: true }, async () =>
    readGithubContributionCalendar(), "runtime");

  // Account-wide usage pulls this from every reachable machine and merges the
  // results. It returns day × provider × model aggregates only — no transcript
  // record, session id, or path leaves the machine that scanned it — which is
  // why it is a separate command rather than a scope on `usage.getAdeStats`:
  // that one returns a full page payload, most of which the merger discards.
  // `null` here is deliberate and means "not ready yet": this machine has not
  // finished its first ledger scan, so it has no authoritative history to
  // report. The caller records a retryable failure rather than storing an empty
  // rollup, which its reconcile pass would read as "this history was removed".
  register("usage.getUsageRollup", { viewerAllowed: true }, async () => {
    if (!args.usageTrackingService) throw new Error("Usage stats are not available in this runtime.");
    return args.usageTrackingService.getUsageRollup();
  }, "runtime");

  // The phone's ADE Cloud page: the same actions as `ade cloud`, run here.
  // The phone is the person's own client, so nothing it asks raises a card.
  // Reads are viewer-allowed; anything that spends, deletes or changes a
  // setting needs a controlling device. Account-wide, so any brain answers.
  const cloudCall = async (payload: Record<string, unknown>, allowed: ReadonlySet<string>) => {
    const action = asTrimmedString(payload.action) ?? "";
    if (!allowed.has(action)) throw new Error(`cloud has no "${action}" here.`);
    const domain = args.cloudActions?.() ?? null;
    const handler = domain?.[action];
    // No ADE Cloud for this account: everything but `access` answers as if the
    // command weren't here, so the phone hides the page instead of showing a card.
    if (action === "access") {
      if (typeof handler !== "function") return { enabled: false };
      return await (handler as () => Promise<unknown>).call(domain);
    }
    const accessOn = await cloudDomainEnabled(domain, (error) => {
      args.logger.warn("cloud.remote_access_read_failed", { error: error instanceof Error ? error.message : String(error) });
    });
    if (typeof handler !== "function" || !accessOn) throw new Error(`cloud has no "${action}" here.`);
    const input = payload.args && typeof payload.args === "object" && !Array.isArray(payload.args) ? payload.args as Record<string, unknown> : {};
    const { approval: _ignored, ...rest } = input;
    return await (handler as (input: unknown) => Promise<unknown>).call(domain, { ...rest, approval: { by: "person" } });
  };
  // A kept ADE Cloud lane moved to THIS machine, in this project (shared/cloudKeptLaneRestore.ts):
  // ADE Web and the phone pin the destination machine. The preview and the progress are reads;
  // the move needs a controlling device, and the person asking is the person.
  const keptLaneCall = async (action: "kept_lane_move_preview" | "kept_lane_move" | "kept_lane_move_status", payload: Record<string, unknown>) => {
    const domain = args.cloudActions?.() ?? null;
    const handler = domain?.[action];
    if (typeof handler !== "function") throw new Error(`cloud has no "${action}" here. Update ${BRAND.NAME} on this computer.`);
    // The same gate as every other ADE Cloud call: with ADE Cloud off here, the command isn't here.
    const accessOn = await cloudDomainEnabled(domain, (error) => {
      args.logger.warn("cloud.remote_access_read_failed", { error: error instanceof Error ? error.message : String(error) });
    });
    if (!accessOn) throw new Error(`cloud has no "${action}" here.`);
    // `fromComputer`: the lane's asleep ADE Cloud computer, released first (the store checks the id).
    return await (handler as (input: unknown) => Promise<unknown>).call(domain, pickKeptLaneRestoreArgs(payload));
  };
  register("cloud.previewKeptLaneRestore", { viewerAllowed: true }, async (payload) => await keptLaneCall("kept_lane_move_preview", payload));
  register("cloud.restoreKeptLane", { viewerAllowed: false, controllerAllowed: true, queueable: false }, async (payload) => await keptLaneCall("kept_lane_move", payload));
  register("cloud.getKeptLaneRestore", { viewerAllowed: true }, async (payload) => await keptLaneCall("kept_lane_move_status", payload));
  register("cloud.read", { viewerAllowed: true }, async (payload) =>
    await cloudCall(payload, CLOUD_REMOTE_READS), "runtime");
  register("cloud.write", { viewerAllowed: false, controllerAllowed: true }, async (payload) =>
    await cloudCall(payload, CLOUD_REMOTE_WRITES), "runtime");

  // The account's sign-ins (Cloud 4), for Settings › Providers and the ADE
  // Cloud page on the phone and in the web app: the same `provider_logins`
  // service the desktop reaches through its runtime pin. `status` is a read.
  // The rest are the person's own writes, so only a controlling device (the
  // person's phone or browser) may send them; agents and outside apps never
  // reach sync commands. The this-computer-only action (`allowKeychain`)
  // stays on the desktop in front of that computer.
  const providerLogins = buildProviderLoginsDomainService();
  register("providerLogins.status", { viewerAllowed: true }, async (payload) =>
    await providerLogins.status(payload), "runtime");
  for (const method of ["captureNow", ...PROVIDER_LOGIN_ACCOUNT_WRITES] as const) {
    register(`providerLogins.${method}`, { viewerAllowed: false, controllerAllowed: true, queueable: false }, async (payload) =>
      await providerLogins[method](payload), "runtime");
  }

  // The owner's lane sharing on the phone: the same `lane_share` service and
  // errors the desktop's runtime action gives, for this project's lanes on
  // this machine. A sync command comes from the person's own paired device
  // (an agent never reaches sync commands), so the caller is the person, as
  // the desktop app's own calls are. `list` is a read; a create, a change of
  // rights, a resend and a stop need a controlling device and are never
  // replayed from a queue. Never on a lane share guest's allow-list
  // (`isLaneShareGuestCommand`): a guest cannot share the owner's lane.
  const laneShareCall = async <T>(call: (service: LaneShareHostService) => Promise<T>): Promise<T> => {
    const service = args.laneShareService;
    if (!service) throw new Error("Lane sharing is not available on this computer. Turn on sync here.");
    try {
      return await call(service);
    } catch (error) {
      if (error instanceof LaneShareError) {
        // The code a client acts on (`wireCode`), as the runtime action sends it.
        throw carryExpected(error, codedError(encodeCodedErrorMessage(error.wireCode, error.message), error.wireCode));
      }
      throw error;
    }
  };
  register("laneShare.list", { viewerAllowed: true }, async (payload) =>
    await laneShareCall((service) => service.list({ scope: payload.scope })));
  register("laneShare.create", { viewerAllowed: false, controllerAllowed: true, queueable: false }, async (payload) =>
    await laneShareCall((service) => service.create({
      laneId: payload.laneId,
      receiverEmail: payload.receiverEmail,
      rights: payload.rights,
      endsAt: payload.endsAt,
      confirmHighRisk: payload.confirmHighRisk,
    }, "person")));
  register("laneShare.updateRights", { viewerAllowed: false, controllerAllowed: true, queueable: false }, async (payload) =>
    await laneShareCall((service) => service.updateRights({
      grantId: payload.grantId,
      rights: payload.rights,
      endsAt: payload.endsAt,
      confirmHighRisk: payload.confirmHighRisk,
    }, "person")));
  register("laneShare.revoke", { viewerAllowed: false, controllerAllowed: true, queueable: false }, async (payload) =>
    await laneShareCall((service) => service.revoke({
      grantId: payload.grantId,
      laneId: payload.laneId,
      receiverEmail: payload.receiverEmail,
    }, "person")));
  register("laneShare.resendInvite", { viewerAllowed: false, controllerAllowed: true, queueable: false }, async (payload) =>
    await laneShareCall((service) => service.resendInvite({ grantId: payload.grantId }, "person")));

  register("account.getMachineInventory", { viewerAllowed: true }, async (payload) => {
    const machineKey = asTrimmedString(payload.machineKey);
    if (!machineKey) throw new Error("account.getMachineInventory requires machineKey.");
    return await readMachineInventoryDetail({
      machineKey,
      providerInstanceStore: getMachineProviderInstanceStore(),
      accountSettingsStore: args.accountSettingsStore,
      aiIntegrationService: args.aiIntegrationService,
    });
  }, "runtime");

  // This computer's own routes and its ADE Relay switch, for the Account page
  // on another of the owner's computers. Machine-level, so they answer the
  // same from any project scope. Any paired device may read the routes; only
  // a paired ADE computer may flip the switch.
  register("account.getConnectionRoutes", { viewerAllowed: true }, async (payload) =>
    await readMachineConnectionRoutes({ refresh: payload.refresh === true }), "runtime");

  register("account.setRelayEnabled", { viewerAllowed: true, runtimeHostOnly: true }, async (payload) =>
    await setMachineRelayEnabled(readRelayEnabledArg(payload.enabled)), "runtime");

  // "Use for new lanes": which folder of a project new lanes on this computer
  // use. Machine-level (the account project state of the publishing brain),
  // so it answers the same from any project scope. A person's choice: the
  // account's own phone may make it, an agent's viewer may not.
  register("projects.setMainCheckout", { viewerAllowed: false, controllerAllowed: true, queueable: false }, async (payload) =>
    await setAccountProjectMainCheckout(payload.checkoutId), "runtime");

  register("usage.getQuotaSnapshot", { viewerAllowed: true }, async () => {
    if (!args.usageTrackingService) throw new Error("Usage quota is not available in this runtime.");
    return args.usageTrackingService.getUsageSnapshot();
  }, "runtime");

  register("usage.refreshQuota", { viewerAllowed: true }, async () => {
    if (!args.usageTrackingService) throw new Error("Usage quota is not available in this runtime.");
    return await args.usageTrackingService.forceRefresh({ allowInteractiveAuth: false });
  }, "runtime");

  // Spending a credit changes the ACCOUNT's limits, not just this machine's
  // view of them, so it is not viewer-allowed the way reading the meter is.
  register("usage.consumeResetCredit", { viewerAllowed: false, controllerAllowed: true }, async (payload) => {
    const service = args.usageTrackingService;
    if (!service) {
      throw new Error("Reset credits are not available in this runtime.");
    }
    return await service.consumeResetCredit({
      accountId: requireString(payload.accountId, "usage.consumeResetCredit requires accountId."),
      // The kind the person confirmed; the service checks it and refuses unknown values.
      ...(payload.kind !== undefined && payload.kind !== null ? { kind: payload.kind as UsageResetCreditKind } : {}),
    });
  }, "runtime");

  // A bound the caller sent and the host cannot read is an error, never a
  // quietly different period.
  const rejectInvalidUsageBounds = (action: string, since: string | null | undefined, until: string | null | undefined) => {
    if (since && Number.isNaN(Date.parse(since))) throw new Error(`${action} since must be an ISO timestamp.`);
    if (until && Number.isNaN(Date.parse(until))) throw new Error(`${action} until must be an ISO timestamp.`);
  };

  // Spend by chat / lane / account comes from this machine's per-turn ledger;
  // chat titles and lane names come from the project, so it is project-scoped
  // like `usage.getAdeStats`.
  register("usage.getCostBreakdown", { viewerAllowed: true }, async (payload) => {
    if (!args.usageTrackingService) throw new Error("Usage stats are not available in this runtime.");
    const by = asTrimmedString(payload.by);
    if (!isAdeUsageCostBreakdownBy(by)) {
      throw new Error("usage.getCostBreakdown by must be chat, lane, or account.");
    }
    const preset = asTrimmedString(payload.preset);
    if (preset && !isAdeUsageRangePreset(preset)) {
      throw new Error("usage.getCostBreakdown preset must be today, 7d, 30d, year, or all.");
    }
    const since = asTrimmedString(payload.since);
    const until = asTrimmedString(payload.until);
    rejectInvalidUsageBounds("usage.getCostBreakdown", since, until);
    const laneId = asTrimmedString(payload.laneId);
    const limit = typeof payload.limit === "number" && Number.isFinite(payload.limit) ? payload.limit : undefined;
    return await args.usageTrackingService.getCostBreakdown({
      by: by as AdeUsageCostBreakdownBy,
      ...(isAdeUsageRangePreset(preset) ? { preset } : {}),
      ...(since ? { since } : {}),
      ...(until ? { until } : {}),
      ...(laneId ? { laneId } : {}),
      ...(limit != null ? { limit } : {}),
      ...(payload.rankBy === "tokens" ? { rankBy: "tokens" as const } : {}),
    });
  });

  register("usage.getModelCatalog", { viewerAllowed: true }, async (payload) => {
    if (!args.usageTrackingService) throw new Error("Usage stats are not available in this runtime.");
    const provider = asTrimmedString(payload.provider);
    return args.usageTrackingService.getModelCatalog(provider ? { provider } : {});
  });
  register("usage.getModelDetail", { viewerAllowed: true }, async (payload) => {
    if (!args.usageTrackingService) throw new Error("Usage stats are not available in this runtime.");
    const preset = asTrimmedString(payload.preset);
    if (preset && !isAdeUsageRangePreset(preset)) {
      throw new Error("usage.getModelDetail preset must be today, 7d, 30d, year, or all.");
    }
    const scope = asTrimmedString(payload.scope);
    if (scope && !isAdeUsageScope(scope)) {
      throw new Error("usage.getModelDetail scope must be account, machine, or project.");
    }
    const since = asTrimmedString(payload.since);
    const until = asTrimmedString(payload.until);
    rejectInvalidUsageBounds("usage.getModelDetail", since, until);
    return args.usageTrackingService.getModelDetail({
      provider: requireString(payload.provider, "usage.getModelDetail requires provider."),
      model: requireString(payload.model, "usage.getModelDetail requires model."),
      ...(isAdeUsageRangePreset(preset) ? { preset } : {}),
      ...(isAdeUsageScope(scope) ? { scope } : {}),
      ...(since ? { since } : {}),
      ...(until ? { until } : {}),
    });
  });

  register("usage.getModelPriceOverrides", { viewerAllowed: true }, async () => {
    if (!args.usageTrackingService) throw new Error("Usage stats are not available in this runtime.");
    return args.usageTrackingService.getModelPriceOverrides();
  }, "runtime");

  // Writes this machine's price list, so it is a controller action like
  // spending a reset credit, never a viewer's.
  register("usage.setModelPriceOverride", { viewerAllowed: false, controllerAllowed: true }, async (payload) => {
    const service = args.usageTrackingService;
    if (!service) throw new Error("Model prices are not available in this runtime.");
    const price = payload.price == null ? payload.price as null | undefined : normalizePriceOverride(payload.price);
    if (payload.price != null && !price) throw new Error("usage.setModelPriceOverride price needs input and output rates.");
    const mapTo = payload.mapTo === null ? null : asTrimmedString(payload.mapTo);
    const models = Array.isArray(payload.models) ? payload.models.filter((model): model is string => typeof model === "string") : [];
    return service.setModelPriceOverride({
      model: requireString(payload.model, "usage.setModelPriceOverride requires model."),
      ...(models.length ? { models } : {}),
      ...(price !== undefined ? { price } : {}),
      ...(payload.mapTo !== undefined ? { mapTo: mapTo || null } : {}),
    });
  }, "runtime");

  registerProxyRemoteCommands({ args, register });
  registerSearchRemoteCommands({ args, register });
  registerLaneRemoteCommands({ args, register });
  registerWorkRemoteCommands({ args, register });
  registerChatRemoteCommands({ args, register });
  registerPersonalChatRemoteCommands({ args, register });
  registerMachineUpdateRemoteCommands({ args, register });
  registerMachineStatsRemoteCommands({ args, register });
  registerModelPickerRemoteCommands({ args, register });
  registerWorkToolsRemoteCommands({ args, register });
  registerComputerUseRemoteCommands({ args, register });
  registerMacDesktopRemoteCommands({ args, register, connectionLeases: macDesktopConnectionLeases });
  registerAppControlRemoteCommands({ args, register });
  registerAppleRemoteCommands({ args, register });
  registerCloudPhoneRemoteCommands({ args, register });
  registerAndroidRemoteCommands({ args, register });
  registerWebhookRemoteCommands({ args, register });
  registerAutomationRuleRemoteCommands({ args, register });
  registerProviderAccountRemoteCommands({ args, register });
  registerPushRemoteCommands({ args, register });
  registerSyncRemoteCommands({ args, register });
  registerCtoRemoteCommands({ args, register });
  registerBotRemoteCommands(args, register as Parameters<typeof registerBotRemoteCommands>[1]);
  registerGitAndFileRemoteCommands({ args, register });
  registerTerminalRemoteCommands({ args, register });
  registerArchiveRemoteCommands({ args, register });
  registerConflictRemoteCommands({ args, register });
  registerMiscRemoteCommands({ args, register });
  registerPrAndDeeplinkRemoteCommands({ args, register });
  return {
    getSupportedActions(): SyncRemoteCommandAction[] {
      return [...registry.keys()];
    },

    getDescriptors(): SyncRemoteCommandDescriptor[] {
      return [...registry.values()].map((entry) => entry.descriptor);
    },

    getPolicy(action: string): SyncRemoteCommandPolicy | null {
      return registry.get(action as SyncRemoteCommandAction)?.descriptor.policy ?? null;
    },

    getDescriptor(action: string): SyncRemoteCommandDescriptor | null {
      return registry.get(action as SyncRemoteCommandAction)?.descriptor ?? null;
    },

    /** The command's own budget on the sync host, or null for the host's default. Never sent to clients. */
    getBudgetMs(action: string): number | null {
      return registry.get(action as SyncRemoteCommandAction)?.budgetMs ?? null;
    },

    /**
     * Returns every Mac Desktop lease this sync connection took.
     *
     * The sync host calls this from its socket-close handler, so a closed tab
     * gives control back on the disconnect rather than a TTL later. Fire and
     * forget: the lease's deadline is still the guarantee, and a `returnControl`
     * that loses a race with a new controller simply does not match.
     */
    releaseMacDesktopConnection(connectionId: string): void {
      // The scouts' screens this socket watched end with it too.
      try {
        args.bots?.()?.releaseScreenConnection?.(connectionId);
      } catch (error) {
        args.logger.warn("sync.bot_screen_connection_release_failed", {
          error: error instanceof Error ? error.message : String(error),
        });
      }
      const held = macDesktopConnectionLeases.get(connectionId);
      if (!held) return;
      macDesktopConnectionLeases.delete(connectionId);
      const service = args.macDesktopService;
      if (!service) return;
      for (const [laneId, holderId] of held) {
        void service.returnControl({ laneId, controllerId: holderId }).catch((error: unknown) => {
          args.logger.warn("sync.mac_desktop_connection_release_failed", {
            laneId,
            error: error instanceof Error ? error.message : String(error),
          });
        });
      }
    },

    async execute(
      payload: SyncCommandPayload,
      context: SyncRemoteCommandExecutionContext = {},
    ): Promise<unknown> {
      const handler = registry.get(payload.action as SyncRemoteCommandAction);
      if (!handler) {
        throw new Error(`Unsupported remote command: ${payload.action}`);
      }
      // This DAEX Cloud computer goes to sleep or is deleted next
      // (`cloudDeleteFreeze.ts`): work would land after the save it rests
      // with. Refused before the handler; a sleep's refusal carries
      // `computer_sleeping`, so ADE Web queues a chat send on the account or
      // wakes the computer for a launch.
      if (isSyncMachineWork(payload.action, payload.args)) {
        const frozen = cloudFreezeRefusalError();
        if (frozen) throw frozen;
      }
      // A move of this ADE Cloud computer holds it (`cloudMoveMark.ts`): a
      // command that starts a turn (a send, a launch, text for a CLI) would
      // have it cut. `computer_moving` tells ADE Web to queue a message to a
      // chat it has on the account; a new chat has no queue, so its launch
      // fails with the sentence.
      if (isSyncTurnStart(payload.action, payload.args)) {
        const moving = cloudMoveSendRefusal(resolveMachineAdeDir());
        if (moving) throw moving;
      }
      const commandArgs = isRecord(payload.args) ? payload.args : {};
      args.logger.debug?.("sync.remote_command.execute", {
        action: payload.action,
        scope: handler.descriptor.scope,
        policy: handler.descriptor.policy,
      });
      const run = () => handler.handler(commandArgs, context);
      const result = handler.observesAbort
        ? await runWithAbortSignal(
            run,
            context.signal,
            "Remote command aborted.",
          )
        : await run();
      // Every command is bounded here, so no handler can build a reply that
      // the transport would refuse (which used to close the connection and
      // make the client reconnect into the same command forever).
      const bytes = measureSyncRemoteCommandResultBytes(result);
      const limitBytes = remoteCommandResultMaxBytes;
      if (bytes > limitBytes) {
        const details = buildSyncResultTooLargeError({ label: payload.action, bytes, limitBytes });
        args.logger.warn("sync.remote_command.result_too_large", {
          action: payload.action,
          bytes,
          limitBytes,
        });
        throw new SyncRemoteCommandResultTooLargeError(details);
      }
      return result;
    },
  };
}

export type SyncRemoteCommandService = ReturnType<typeof createSyncRemoteCommandService>;
