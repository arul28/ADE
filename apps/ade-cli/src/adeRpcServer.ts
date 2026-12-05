// First: folds DAEX_* env vars into the ADE_* names the code reads (shared/envAliases.ts).
import "../../desktop/src/shared/envAliasesInit";
import {
  clampCliNativePermissionModes,
  clampGenericPermissionMode,
  type PermissionLevel,
} from "../../desktop/src/shared/permissionLadder";
import { MUTATION_ADE_TOOLS, READ_ONLY_ADE_TOOLS } from "./adeToolAccess";
import { BUILT_IN_BROWSER_MESSAGES_METHODS } from "../../desktop/src/shared/types/builtInBrowserRemote";
import { CHAT_HAS_NO_PROOF_YET } from "../../desktop/src/shared/proofProvenance";
import { resolveCurrentCliEntry } from "./lib/cliDelegation";
import { DEMO_STEP_MAX_CHARS, RECORDING_MAX_MS, parseDemoStepFocus } from "../../desktop/src/shared/demoVideo/demoContract";
import { CLOUD_SELF_APPROVED_ACTIONS, cloudDomainEnabled } from "../../desktop/src/shared/adeCloud";
import { CLOUD_PHONE_SPEND_ACTIONS as CLOUD_PHONE_SPEND_ACTION_NAMES } from "../../desktop/src/shared/cloudPhone";
import { createDemoEngineSet } from "../../desktop/src/main/services/demoVideo/demoEngines";
import { localLinkOwnership } from "./services/projects/localLinkOwnership";
import { reviewProofFile, type ProofReviewWindow } from "../../desktop/src/main/services/demoVideo/proofReview";
import { SHEET_MAX_FRAMES } from "../../desktop/src/main/services/demoVideo/sheetFrames";
import { resolveStoredProofFile } from "../../desktop/src/main/services/prs/prBodyProofStaging";
import { QUESTION_DECLINED_MODEL_MESSAGE, answersForModel } from "../../desktop/src/shared/pendingInputAnswers";
import { THREAD_COMMENT_ACTION_NAMES } from "../../desktop/src/shared/threadComments";
import { personOnlyAccountSettingRefusal } from "../../desktop/src/main/services/adeActions/actionPolicy";
import { ownerOnlyProjectConfigChange } from "../../desktop/src/shared/settingsAgentAccess";
import { settingValueSpec } from "../../desktop/src/shared/settingValues";
import { CLAUDE_PLUGIN_UI_ACTION_NAMES } from "../../desktop/src/shared/claudePluginUi";
import { COPILOT_SHELL_AUTH_ACTION_NAMES } from "../../desktop/src/shared/copilotShellAuth";
import { COPILOT_AUTO_TIER_INPUT_VALUES } from "../../desktop/src/shared/copilotAutoTier";
import { demoTrackRegistry } from "../../desktop/src/main/services/demoVideo/demoTrackRegistry";
import { DIRTY_WORKTREE_PREFIX } from "../../desktop/src/main/services/prs/prService";
import { createHash, randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import {
  createRemoteCallerCaptures,
  type RemoteCallerCaptures,
} from "./services/proof/remoteCallerCaptures";
import {
  isRemoteWorkSyncMode,
  createRemoteWorkCopyService,
  findRemoteWorkCopyForLane,
  releaseChatRemoteWork,
  remoteWorkCopiesInRepo,
  remoteWorkLaneIdFor,
  RemoteWorkError,
  type RemoteWorkPrepareOptions,
  type RemoteWorkPrepareResult,
  type RemoteWorkPrepareWithinResult,
} from "../../desktop/src/main/services/remoteWork/remoteWorkCopyService";
import { createRemoteWorkScratchDir, forgetRemoteWorkScratchTerminal, noteRemoteWorkScratchTerminal, removeRemoteWorkScratchDir } from "../../desktop/src/main/services/remoteWork/remoteWorkScratch";
import { hostDesktopKind } from "../../desktop/src/main/services/sessions/sessionToolUseRecord";
import type { SessionToolUseTool } from "../../desktop/src/shared/sessionToolUse";
import {
  createRemoteWorkFiles,
  RemoteWorkFileError,
  type RemoteWorkFiles,
} from "../../desktop/src/main/services/remoteWork/remoteWorkFiles";
import { isRemoteWorkFileOp, type RemoteWorkFileOp } from "../../desktop/src/shared/types/remoteWork";
import { remoteRunOnceShellLaunch } from "../../desktop/src/main/services/pty/ptyService";
import { windowsCommandLineOverLimitMessage } from "../../desktop/src/main/services/shared/processExecution";
import { externalChatContext, externalChatLatestTurn } from "../../desktop/src/main/services/chat/externalChats";
import path from "node:path";
import { EXTERNAL_SESSION_PROVIDERS } from "../../desktop/src/shared/types/externalSessions";
import {
  desktopProductName,
  LINUX_DESKTOP_SETUP_USER_STEP,
  MAC_DESKTOP_LANE_FREE_ACTIONS,
  MAC_DESKTOP_USER_CLI_HOLDER_ID,
  USER_ONLY_CONSENT_CARD_REFUSAL,
  WINDOWS_DESKTOP_NEXT_STEP,
} from "../../desktop/src/shared/types/macDesktop";
import {
  createSessionHomeResolver,
  type SessionHomeLane,
} from "../../desktop/src/main/services/externalSessions/sessionHome";
import { REMOTE_RUNTIME_EVENT_CATEGORIES } from "../../desktop/src/shared/types/remoteRuntime";
import type { CtoScoutToolDeps } from "../../desktop/src/main/services/ai/tools/ctoOperatorTools";
import { createCtoExecutionLaneResolver } from "../../desktop/src/main/services/ai/tools/ctoExecutionLane";
import { resolveClaudeCodeExecutable } from "../../desktop/src/main/services/ai/claudeCodeExecutable";
import { resolveCodexExecutable } from "../../desktop/src/main/services/ai/codexExecutable";
import { requirePinnedProviderExecutable } from "../../desktop/src/main/services/ai/pinnedProviderTools";
import { CODEX_CLI_AUTO_REVIEW_ARGS } from "../../desktop/src/shared/codexApprovalPolicy";
import { CODEX_NO_UPDATE_CHECK_ARGS, codexLinuxShellArgs, codexSandboxCliArgs, providerSelfUpdateEnv } from "../../desktop/src/shared/pinnedToolSpawnEnv";
import {
  createComputerUseArtifactPath,
  createComputerUseScratchPath,
  getLocalComputerUseCapabilities,
  toProjectArtifactUri,
} from "../../desktop/src/main/services/computerUse/localComputerUse";
import {
  ADE_ACTION_ALLOWLIST,
  ADE_ACTION_DOMAIN_NAMES,
  type AdeActionDomain,
  callerHasRoleAtLeast,
  getAdeActionInputContract,
  getAdeActionDomainServices,
  isAllowedAdeAction,
  isCtoOnlyAdeAction,
  isSecretBearingAdeAction,
  isUserOnlyAdeAction,
  laneEnvironmentSetupDeps,
  listAllowedAdeActionNames,
  noteCloudPhoneHolderMayHaveMoved,
  scopeAccountStatusForRole,
} from "../../desktop/src/main/services/adeActions/registry";
import { adeActionCallerRefusal } from "../../desktop/src/main/services/adeActions/actionPolicy";
import { runLaneEnvironmentSetup } from "../../desktop/src/main/services/lanes/laneEnvironmentSetup";
import { readRuntimeFileWatchSenderId, toRuntimeFileWatchArgs } from "../../desktop/src/main/services/adeActions/actionArgs";
import { createFileWatchLedger } from "../../desktop/src/main/services/files/fileWatchLedger";
import { captureAppControlAnalytics } from "../../desktop/src/main/services/analytics/agentTurnProductAnalytics";
import { stripHostAuthoredMessageProvenance } from "../../desktop/src/main/services/chat/spawnMissionOwnership";
import { markDraftArgsFromPerson } from "../../desktop/src/main/services/chat/draftService";
import { isMovedAwayChatError } from "../../desktop/src/shared/crossMachineMoveLock";
import { crossMachineMoveRelation, withoutCrossMachineCallerFields } from "../../desktop/src/shared/crossMachineHandoff";
import { runGit } from "../../desktop/src/main/services/git/git";
import { parseDiffNameOnly, resolvePathWithinRoot } from "../../desktop/src/main/services/shared/utils";
import { buildAdeCliInlineGuidance } from "../../desktop/src/shared/adeCliGuidance";
import { cloudMacCliGuidance } from "../../desktop/src/main/services/adeCloud/cloudComputerRules";
import { thisDesktopOnlyRefusal } from "../../desktop/src/shared/adeActionAccess";
import { isSceneParseFailure, parseSceneFence } from "../../desktop/src/shared/chatScene";
import {
  SCENE_PREVIEW_MAX_SOURCE_BYTES,
  SCENE_PREVIEW_WIDTH,
  sceneSourceFromInput,
} from "../../desktop/src/shared/scenePreview";
import { SCENE_PREVIEW_NO_DESKTOP } from "./services/builtInBrowser/scenePreviewBridgeClient";
import {
  SCENE_DATA_MAX_SESSIONS,
  projectSceneLanes,
  projectScenePrs,
  projectSceneSessions,
  type SceneDataPayload,
} from "../../desktop/src/shared/sceneDataProjection";
import { buildDeeplink, isValidCommitSha, isValidRepoRelativePath } from "../../desktop/src/shared/deeplinks";
import {
  PROOF_LISTING_ARTIFACT_FILTER,
  type ComputerUseArtifactView,
  type ComputerUseProofProvenanceInput,
} from "../../desktop/src/shared/types/computerUseArtifacts";
import { normalizeLaneStart } from "../../desktop/src/shared/laneStart";
import { normalizeLaneBranchVarValues } from "../../desktop/src/shared/laneBranchName";
import { rollupPrChecks } from "../../desktop/src/shared/prChecksRollup";
import {
  ACTION_NOT_CALLABLE_CODE,
  ACTION_NOT_EXPOSED_CODE,
  encodeCodedErrorMessage,
  isErrnoLikeCode,
  parseCodedErrorMessage,
} from "../../desktop/src/shared/codedError";
import { isExpectedFailure, isExpectedOutcome, isOfflineFetchError, isProgrammingError } from "../../desktop/src/shared/sentry/expectedFailure";
import { describeFetchTransportFailure } from "../../desktop/src/shared/fetchTransportFailure";
import { forwardLogToSentry } from "../../desktop/src/shared/sentry/logBridge";
import { expectedErrorKind, markExpected } from "../../desktop/src/shared/expectedError";
import { BRAND } from "../../desktop/src/shared/brand";
import { brainStackFrames } from "../../desktop/src/shared/runtimeActionReplyError";
import {
  ADE_AGENT_SKILLS_DIRS_ENV,
  joinAdeAgentSkillRoots,
} from "../../desktop/src/shared/agentSkillRoots";
import { adePromptAgentSkillRoots } from "../../desktop/src/main/services/skills/agentSkillRuntimeService";
import { isActionablePrIssueComment } from "../../desktop/src/shared/prIssueResolution";
import {
  type ComputerUseBackendStyle,
  type ExternalSessionProvider,
  type ExternalSessionSummary,
  type ComputerUseArtifactOwner,
  type LaneCreator,
  type LaneLinearIssue,
  type LaneLinearIssueLink,
  type MergeMethod,
  type AppNavigationRequest,
  CTO_ARCHIVE_KINDS,
} from "../../desktop/src/shared/types";
import type { PrCheck, PrChecksStatus, PrComment, PrReviewThread } from "../../desktop/src/shared/types/prs";
import type { LaneEnvInitProgress } from "../../desktop/src/shared/types/config";
import type { CtoLinearQuickView } from "../../desktop/src/shared/types/cto";
import type { LinearConnectionStatus } from "../../desktop/src/shared/types/linearSync";
import { resolveAdeLayout } from "../../desktop/src/shared/adeLayout";
import { resolveProviderInstanceForLaunch } from "./services/providerInstances/providerInstanceStore";
import { resolveTrackedCliPreset } from "../../desktop/src/main/services/chat/harnessPresetLaunch";
import { prepareHarnessLaunch } from "../../desktop/src/main/services/chat/harnessLaunchPrepare";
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
  clampLaunchProfilePermissionMode,
  validateLaunchProfilePermissionMode,
  type CliProvider,
  type LaunchProfile,
  type TrackedCliLaunchCommand,
} from "../../desktop/src/shared/cliLaunch";
import type { AgentChatDevinPermissionMode, AgentChatDroidPermissionMode, AgentChatMusePermissionMode, AgentChatPermissionMode, AgentChatRuntimeActor, AgentChatSpawnKind, AgentSpawnLineage, TerminalResumeMetadata, TerminalSessionSummary } from "../../desktop/src/shared/types";
import type { AdeRuntime } from "./bootstrap";
import {
  recordUsageInteraction,
  usageActionFromRpcDomain,
  usageClientSurfaceFromRpcName,
} from "../../desktop/src/main/services/usage/usageStatsStore";
import { JsonRpcError, JsonRpcErrorCode, type JsonRpcHandler, type JsonRpcRequest } from "./jsonrpc";
import { readHarnessPresetsFromMachine } from "../../desktop/src/main/services/chat/harnessPresetSettings";
import { resolveMachineAdeDir } from "./services/projects/machineLayout";
import { assertActionModelNames, assertCliLaunchModelNamed, assertFullModelName, assertLaunchModels, automationDraftMissingModels, savedRuleModelNames } from "./modelNameGuard";
import { captureError, wasReportedToSentry } from "../../desktop/src/shared/sentry/capture";
import { callerIdentityIsAgent, normalizeAdeRuntimeRole, resolveSessionBoundRole } from "./runtimeRoles";
import { getSharedModelPickerStore } from "./services/modelPickerStore";
import {
  BUILT_IN_BROWSER_ACKNOWLEDGE_REMOTE_REQUEST_METHOD,
  BUILT_IN_BROWSER_REPLY_REMOTE_CALL_METHOD,
} from "./services/builtInBrowser/desktopBridgeMethods";
import { USER_BROWSER_ROUTE_PARAM, isUserBrowserRuntimeMethod } from "./services/builtInBrowser/userBrowserRouting";
import {
  ctoCallerInitializeParams,
  DESKTOP_CLIENT_NAMES,
  isCtoRemoteClientName,
  isRemoteBrainCallerClientName,
  parseForeignCallerSessionId,
  isDesktopClientName,
} from "../../desktop/src/shared/runtimeClientNames";
import { isSyntheticCallerId } from "../../desktop/src/shared/syntheticCallerId";
import { isRunningRemoteRun } from "./services/remoteMcp/remoteMcpRunner";
import { hasDrawerOwner } from "../../desktop/src/shared/proofProvenance";
import {
  ADE_CAPTURE_ACTIONS,
  createAdeCaptureRegistry,
  type AdeCaptureRegistry,
} from "./services/proof/adeCaptureRegistry";
import { resolveCodexComputerUseMcpConfig } from "../../desktop/src/main/utils/codexComputerUse";
import { resolveTrackedCliUserMcp } from "../../desktop/src/main/services/mcp/trackedCliUserMcp";
import { parseTrackedCliLaunchConfig, providerFromTool } from "../../desktop/src/main/utils/terminalSessionSignals";
import { RUNTIME_COMPAT_LEVEL } from "../../desktop/src/shared/adeRuntimeProtocol";
import {
  ANDROID_CODE_SYNC_ACTIONS,
  ANDROID_LANE_FREE_ACTIONS,
  ANDROID_SDK_PERSON_ONLY_ACTIONS,
} from "../../desktop/src/shared/types/androidEmulator";
import { APP_CONTROL_CODE_SYNC_ACTIONS, APP_CONTROL_LANE_FREE_ACTIONS } from "../../desktop/src/shared/types/appControl";
import { trackBrainLoopWatchdogCommand, brainPingReply } from "./services/runtime/brainLoopWatchdog";
import { passesPtyDataFilter, readPtyDataIds } from "./runtimeEventVolume";
import {
  AGENT_CHAT_DEVIN_CLI_PERMISSION_MODE_VALUES,
  AGENT_CHAT_DROID_PERMISSION_MODE_VALUES,
  AGENT_CHAT_MUSE_PERMISSION_MODE_VALUES,
  AGENT_CHAT_PERMISSION_MODE_VALUES,
  CTO_REACTION_EMOJIS,
  CTO_REACT_TOOL_DESCRIPTION,
  isAgentChatDevinPermissionMode,
  isAgentChatDroidPermissionMode,
} from "../../desktop/src/shared/types/chat";
import { resolveProjectAdeDir } from "../../desktop/src/shared/adeDirNames";
import {
  BOT_ANIMALS,
  BOT_ASK_MAX_TEXT_CHARS,
  BOT_SKIN_IDS,
  BOTS_MADE_BY_BOTS_PER_DAY,
  BOTS_MAX_PER_ACCOUNT,
  isBotId,
} from "../../desktop/src/shared/types/bots";
import { getMachineAccountStores } from "./services/account/machineAccountStores";
import { sameRepositoryOnThisComputer } from "./services/projects/accountProjectAliases";

// Cross-surface (desktop + iOS) model picker favorites & recents.
// Backed by the per-project cr-sqlite CRR DB (runtime.db) so the three surfaces
// converge for a given project via sync. The store is a per-db singleton (see
// services/modelPickerStore.ts) shared by the JSON-RPC server and the sync
// host. A one-time best-effort import of the legacy ~/.ade/modelPicker.json
// runs on first DB-backed init — see modelPickerStore.ts for schema + migration.

type ToolSpec = {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
};

type ExecutableTool = {
  description?: string;
  inputSchema?: unknown;
  parameters?: unknown;
  execute?: (args: Record<string, unknown>) => Promise<unknown>;
};

const LINEAR_ISSUE_TOOL_SCHEMA: Record<string, unknown> = {
  type: "object",
  required: [
    "id",
    "identifier",
    "title",
    "description",
    "url",
    "projectId",
    "projectSlug",
    "projectName",
    "teamId",
    "teamKey",
    "teamName",
    "stateId",
    "stateName",
    "stateType",
    "priority",
    "priorityLabel",
    "labels",
    "assigneeId",
    "assigneeName",
    "creatorId",
    "creatorName",
    "dueDate",
    "estimate",
    "branchName",
    "createdAt",
    "updatedAt",
  ],
  additionalProperties: false,
  properties: {
    id: { type: "string", minLength: 1 },
    identifier: { type: "string", minLength: 1 },
    title: { type: "string", minLength: 1 },
    description: { anyOf: [{ type: "string" }, { type: "null" }] },
    url: { anyOf: [{ type: "string" }, { type: "null" }] },
    projectId: { type: "string", minLength: 1 },
    projectSlug: { type: "string", minLength: 1 },
    projectName: { anyOf: [{ type: "string" }, { type: "null" }] },
    teamId: { type: "string", minLength: 1 },
    teamKey: { type: "string", minLength: 1 },
    teamName: { anyOf: [{ type: "string" }, { type: "null" }] },
    stateId: { type: "string", minLength: 1 },
    stateName: { type: "string", minLength: 1 },
    stateType: { type: "string", minLength: 1 },
    priority: { type: "number" },
    priorityLabel: { type: "string", enum: ["urgent", "high", "normal", "low", "none"] },
    labels: { type: "array", items: { type: "string" } },
    assigneeId: { anyOf: [{ type: "string" }, { type: "null" }] },
    assigneeName: { anyOf: [{ type: "string" }, { type: "null" }] },
    creatorId: { anyOf: [{ type: "string" }, { type: "null" }] },
    creatorName: { anyOf: [{ type: "string" }, { type: "null" }] },
    dueDate: { anyOf: [{ type: "string" }, { type: "null" }] },
    estimate: { anyOf: [{ type: "number" }, { type: "null" }] },
    branchName: { anyOf: [{ type: "string" }, { type: "null" }] },
    createdAt: { type: "string", minLength: 1 },
    updatedAt: { type: "string", minLength: 1 },
  },
};

type SessionIdentity = {
  callerId: string;
  role: "cto" | "agent" | "external" | "evaluator";
  chatSessionId: string | null;
  standaloneChatSession: boolean;
  runId: string | null;
  stepId: string | null;
  attemptId: string | null;
  ownerId: string | null;
  /** The caller's chat is a personal (project-less) chat — its `ADE_CHAT_SCOPE`. */
  personalChat: boolean;
  /**
   * Set when this connection was launched by ADE's remote MCP runner, which is
   * an outside AI app, not the person at a terminal. The browser gate treats it
   * as an agent even when it carries no chat or lane.
   */
  remoteMcpConnectionId: string | null;
};

type SessionState = {
  initialized: boolean;
  protocolVersion: string;
  clientName: string;
  identity: SessionIdentity;
  askUserEvents: number[];
  askUserRateLimit: {
    maxCalls: number;
    windowMs: number;
  };
  /**
   * Aborted when this connection closes. A call that waits on the caller (an
   * Apple device lease in line) leaves its line when the caller is gone.
   */
  connectionSignal?: AbortSignal;
};

/** Chat actions only a user client may call; an agent caller is refused. */
const USER_ONLY_CHAT_ACTIONS: ReadonlySet<string> = new Set([
  // Thread comments are the user's unsent review of an agent's reply. Only a
  // user client may read or change them, or send them (`includeThreadComments`);
  // an agent that could would be editing what the user is about to tell it.
  ...THREAD_COMMENT_ACTION_NAMES,
  // What a mod draws is for the person at the chat; a press runs plugin code on the host.
  ...CLAUDE_PLUGIN_UI_ACTION_NAMES,
  // A shell command's password prompt: only the person reads it or answers it.
  ...COPILOT_SHELL_AUTH_ACTION_NAMES,
]);
const THREAD_COMMENT_SEND_ACTIONS = new Set(["sendMessage", "steer", "messageSession"]);

/**
 * Whether two normalized origins are one repository by this machine's copy of
 * the signed-in account's project list (a rename), for a chat's work copies in
 * this machine's checkouts. Exact matching when signed out.
 */
function remoteWorkSameRepository(logger: Parameters<typeof getMachineAccountStores>[0]): (left: string, right: string) => boolean {
  return (left, right) => sameRepositoryOnThisComputer(left, right, getMachineAccountStores(logger).accountUserId());
}

function withoutIncludeThreadComments(args: Record<string, unknown>): Record<string, unknown> {
  if (!("includeThreadComments" in args)) return args;
  const { includeThreadComments: _notTheUser, ...rest } = args;
  return rest;
}

/** Actions whose caller's own chat is stamped into the arguments (never taken from them). */
const STAMP_OWN_CHAT_ACTIONS: ReadonlySet<string> = new Set(["project_secret.exec", "messages.send"]);

/**
 * Who a Passwords use or `secrets exec` is credited to in Activity. An outside
 * AI app on ADE MCP has no chat, but it is still an agent, never the person.
 */
function activityCaller(session: SessionState): "agent" | "person" {
  return isUserClientSession(session) && !session.identity.remoteMcpConnectionId ? "person" : "agent";
}

/**
 * The person's own secret and password actions that an app with full ADE MCP
 * access may also take for them: read a secret's value, copy another
 * project's secrets, read or save a saved login or secret. The person chose
 * full access in Settings → ADE MCP ("works like you"). A chat's own agent
 * still may not: it is not that app.
 */
const ADE_MCP_PERSON_SECRET_ACTIONS: ReadonlySet<string> = new Set([
  "project_secret.get",
  "project_secret.copy",
  "passwords.revealValue",
  "passwords.saveLogin",
  "passwords.saveSecret",
]);

/**
 * A command this brain's ADE MCP runner started for a full-access connection
 * and still runs, with no chat of its own: an outside app acting for the
 * person. The connection id is only an environment claim any shell can set,
 * so the caller's process must also be one the runner started for that
 * connection (`isRunningRemoteRun`).
 */
function isVerifiedAdeMcpWriteRun(session: SessionState, callerCtx: { chatSessionId?: string | null }): boolean {
  const stampedChatSessionId = stampedChatSessionIdOf(session, callerCtx);
  const callerPid = Number(/:(\d+)$/.exec(session.identity.callerId ?? "")?.[1] ?? Number.NaN);
  const claimedConnection = asOptionalTrimmedString(session.identity.remoteMcpConnectionId);
  return !stampedChatSessionId
    && Boolean(claimedConnection)
    && callerHasRoleAtLeast(session.identity.role, "cto")
    && isSyntheticCallerId(session.identity.callerId)
    && Number.isInteger(callerPid)
    && isRunningRemoteRun(callerPid, claimedConnection);
}

/** The chat a caller runs in, from its resolved context or its session stamp; null for none. */
function stampedChatSessionIdOf(session: SessionState, callerCtx: { chatSessionId?: string | null }): string | null {
  return asOptionalTrimmedString(callerCtx.chatSessionId) ?? asOptionalTrimmedString(session.identity.chatSessionId) ?? null;
}

/**
 * Whether the caller is a person's client rather than an agent.
 *
 * A CTO acting through its action caller (`CTO_REMOTE_CLIENT_NAME`, from
 * another machine or from this brain in process) is an agent here, whatever
 * its identity looks like: it carries no chat, run or step id, but a model is
 * driving it. So it cannot capture product analytics, answer a remote browser
 * request, or pass any other user-client gate.
 */
function isUserClientSession(session: SessionState): boolean {
  return !callerIdentityIsAgent(session.identity) && !isRemoteBrainCallerClientName(session.clientName);
}

/**
 * Whether a caller may use a user-only action (`isUserOnlyAdeAction`).
 *
 * Only the desktop, by the names it connects with. An agent's shell with no
 * chat identity (an OpenCode shell, say) runs `ade` as `ade-cli:<pid>` and
 * would otherwise pass as the user; so would a client that never names itself.
 * The web and phone clients reach these verbs through `apple.invoke` instead.
 */
function mayUseUserOnlyActions(session: SessionState): boolean {
  return isUserClientSession(session) && isDesktopClientName(session.clientName);
}

/**
 * Whether a caller may use a this-desktop-only action (`thisDesktopOnlyRefusal`):
 * only the desktop app of this computer, never a desktop that drives this
 * computer from another one (`ade-desktop-remote`).
 */
function mayUseThisDesktopOnlyActions(session: SessionState): boolean {
  return isUserClientSession(session) && session.clientName === DESKTOP_CLIENT_NAMES.local;
}

const DEFAULT_PROTOCOL_VERSION = "2025-06-18";
const DEFAULT_PTY_COLS = 120;
const DEFAULT_PTY_ROWS = 36;

const RESOURCE_MIME_JSON = "application/json";

/** `create_lane` / `import_lane` inputs that choose how the new lane is set up. */
const NEW_LANE_SETUP_TOOL_PROPERTIES = {
  templateId: { type: "string", minLength: 1, description: "Lane template to set the lane up with. Default: the project's default template on this machine." },
  skipSetup: { type: "boolean", description: "Leave the lane a plain git worktree: no template, no environment setup." },
} as const;

const TOOL_SPECS: ToolSpec[] = [
  {
    name: "spawn_agent",
    description: "Old: starts a Codex or Claude CLI session in a lane. start_cli_session starts any provider; use it instead.",
    inputSchema: {
      type: "object",
      required: ["laneId"],
      additionalProperties: false,
      properties: {
        laneId: { type: "string", minLength: 1 },
        provider: { type: "string", enum: ["codex", "claude"], default: "codex" },
        prompt: { type: "string" },
        model: { type: "string" },
        title: { type: "string" },
        runId: { type: "string" },
        stepId: { type: "string" },
        attemptId: { type: "string" },
        permissionMode: { type: "string", enum: [...AGENT_CHAT_PERMISSION_MODE_VALUES], default: "default" },
        toolWhitelist: { type: "array", items: { type: "string" }, maxItems: 24 },
        maxPromptChars: { type: "number", minimum: 256, maximum: 12000 },
        contextFilePath: { type: "string" },
        context: {
          type: "object",
          additionalProperties: false,
          properties: {
            profile: { type: "string" },
            docs: {
              type: "array",
              items: {
                type: "object",
                additionalProperties: false,
                properties: {
                  path: { type: "string" },
                  sha256: { type: "string" },
                  bytes: { type: "number" }
                }
              }
            },
            handoffDigest: {
              type: "object",
              additionalProperties: false,
              properties: {
                summarizedCount: { type: "number" },
                byType: { type: "object" },
                oldestCreatedAt: { type: "string" },
                newestCreatedAt: { type: "string" }
              }
            }
          }
        }
      }
    }
  },
  {
    name: "create_lane",
    description: "Create a new lane (a git worktree on a new branch), then set it up with the project's default lane template (or templateId; skipSetup leaves it a plain worktree). Waits for setup and returns its progress.",
    inputSchema: {
      type: "object",
      required: ["name"],
      additionalProperties: false,
      properties: {
        name: { type: "string", minLength: 1 },
        description: { type: "string" },
        start: { type: "object", required: ["from", "on"], additionalProperties: false, properties: { from: { type: "string", enum: ["default", "primary", "branch"] }, branch: { type: "string" }, on: { type: "string", enum: ["remote", "local", "uncommitted"] } } },
        branchName: { type: "string" },
        branchVars: {
          type: "object",
          description: "Values for the project's branch pattern variables, e.g. {\"version\":\"v1.6.0\"}. Ignored with branchName.",
          additionalProperties: { type: "string" },
        },
        linearIssue: LINEAR_ISSUE_TOOL_SCHEMA,
        ...NEW_LANE_SETUP_TOOL_PROPERTIES
      }
    }
  },
  {
    name: "list_ade_actions",
    description: "List callable DAEX service methods exposed to the CLI. Actions are returned as domain.action names with CLI usage hints.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        domain: {
          type: "string",
          enum: [...ADE_ACTION_DOMAIN_NAMES, "all"],
          default: "all",
        },
      }
    }
  },
  {
    name: "run_ade_action",
    description: "Invoke an exposed DAEX service method by domain and action. Use args for one object parameter, argsList for multiple positional parameters, or arg for one scalar parameter.",
    inputSchema: {
      type: "object",
      required: ["domain", "action"],
      additionalProperties: false,
      properties: {
        domain: {
          type: "string",
          enum: [...ADE_ACTION_DOMAIN_NAMES],
        },
        action: { type: "string", minLength: 1 },
        args: { type: "object" },
        argsList: { type: "array" },
        arg: {},
        callerRoot: { type: "string", description: "Absolute directory the calling daex process stands in. For a daex process with no chat identity, a mac_desktop call made from inside a lane worktree is bound to that lane." },
        callerRootSource: { type: "string", description: "Where callerRoot came from (e.g. \"cwd\" or \"env DAEX_WORKSPACE_ROOT\")." },
      }
    }
  },
  {
    name: "start_cli_session",
    description: "Start a tracked DAEX Work CLI session for a provider in a lane. Pass model (not for shell).",
    inputSchema: {
      type: "object",
      required: ["laneId", "provider"],
      additionalProperties: false,
      properties: {
        laneId: { type: "string", minLength: 1 },
        provider: { type: "string", enum: ["claude", "codex", "muse", "cursor", "droid", "opencode", "pi", "qwen", "kimi", "grok", "copilot", "devin", "antigravity", "shell"] },
        permissionMode: { type: "string", enum: [...AGENT_CHAT_PERMISSION_MODE_VALUES], default: "default" },
        droidPermissionMode: { type: "string", enum: [...AGENT_CHAT_DROID_PERMISSION_MODE_VALUES] },
        musePermissionMode: { type: "string", enum: [...AGENT_CHAT_MUSE_PERMISSION_MODE_VALUES] },
        devinPermissionMode: { type: "string", enum: [...AGENT_CHAT_DEVIN_CLI_PERMISSION_MODE_VALUES], description: "Devin's own terminal mode (Devin CLI sessions only); wins over permissionMode." },
        copilotPermissionMode: { type: "string", enum: ["plan", "ask", "assisted", "auto-edit", "full-auto"] },
        copilotContextTier: { type: "string", enum: ["default", "long_context"] },
        copilotAutoTier: { type: "string", enum: [...COPILOT_AUTO_TIER_INPUT_VALUES], description: "Copilot Auto profile: standard, high, max (Fusion; High and Max depend on the Copilot plan) or intelligence. balance is standard." },
        title: { type: "string" },
        initialInput: { type: "string" },
        cols: { type: "number", minimum: 20, maximum: 400, default: 120 },
        rows: { type: "number", minimum: 4, maximum: 200, default: 36 },
        model: { type: "string" },
        modelId: { type: "string" },
        reasoningEffort: { type: "string" },
        fastMode: { type: "boolean" },
        codexFastMode: { type: "boolean", deprecated: true },
        cwd: { type: "string" },
        chatSessionId: { type: "string" },
        orchestrationParentSessionId: { type: "string", minLength: 1 },
        spawnKind: { type: "string", enum: ["subagent", "peer"] },
        // `--no-parent`: record no launching chat for this CLI either.
        noParent: { type: "boolean" },
        // Which of this machine's provider accounts the session signs in as.
        // Claude and Codex only; omit it to use the provider's default account.
        instanceId: { type: "string", minLength: 1 },
        // The Custom provider (harness + where it runs + model) this CLI
        // launches under, by id (the CLI resolves `--custom-provider <name>`).
        // Ignored for grok/cursor/copilot/kimi, whose CLIs take no outside key
        // and therefore launch on their own sign-in.
        presetId: { type: "string", minLength: 1 },
        // A stored API key, for a model chosen from a provider key.
        credentialId: { type: "string", minLength: 1 },
        tracked: { type: "boolean", default: true }
      }
    }
  },
  {
    name: "send_to_session",
    description: "Send text to a DAEX Work CLI session. If the session is ended and resumable, DAEX starts the provider continuation internally and attaches it to the same durable session.",
    inputSchema: {
      type: "object",
      required: ["sessionId", "text"],
      additionalProperties: false,
      properties: {
        sessionId: { type: "string", minLength: 1 },
        text: { type: "string", minLength: 1 },
        cols: { type: "number", minimum: 20, maximum: 400, default: 120 },
        rows: { type: "number", minimum: 4, maximum: 200, default: 36 }
      }
    }
  },
  {
    name: "get_ade_action_status",
    description: "Check status/progress for long-running DAEX actions by operation, test, chat, or PR identifiers.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        operationId: { type: "string", minLength: 1 },
        testRunId: { type: "string", minLength: 1 },
        chatSessionId: { type: "string", minLength: 1 },
        prId: { type: "string", minLength: 1 },
        previousHash: { type: "string" },
        waitForMs: { type: "number", minimum: 0, maximum: 120000, default: 0 },
        pollIntervalMs: { type: "number", minimum: 100, maximum: 5000, default: 800 },
      }
    }
  },
  {
    name: "check_conflicts",
    description: "Run conflict prediction against one lane or a lane set.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        laneId: { type: "string" },
        laneIds: { type: "array", items: { type: "string" } },
        force: { type: "boolean", default: false }
      }
    }
  },
  {
    name: "merge_lane",
    description: "Merge a source lane into a target lane with conflict-aware status reporting.",
    inputSchema: {
      type: "object",
      required: ["laneId", "targetLaneId"],
      additionalProperties: false,
      properties: {
        laneId: { type: "string", minLength: 1 },
        targetLaneId: { type: "string", minLength: 1 },
        message: { type: "string" },
        deleteSourceLane: { type: "boolean", default: false }
      }
    }
  },
  {
    name: "ask_user",
    description: "Ask the user a question and wait for their answer from an active chat session. Returns explicit outcome fields (`outcome`, `resolved`, `answered`, `declined`, `cancelled`, `timedOut`, `awaitingUserResponse`) so declines/cancels/timeouts cannot be mistaken for a still-pending question.",
    inputSchema: {
      type: "object",
      required: ["title", "body"],
      additionalProperties: false,
      properties: {
        title: { type: "string", minLength: 1 },
        body: { type: "string", minLength: 1 },
        questions: {
          type: "array",
          minItems: 1,
          maxItems: 3,
          items: {
            type: "object",
            required: ["question"],
            additionalProperties: false,
            properties: {
              id: { type: "string", minLength: 1 },
              header: { type: "string", minLength: 1 },
              question: { type: "string", minLength: 1 },
              multiSelect: { type: "boolean" },
              allowsFreeform: { type: "boolean" },
              isSecret: { type: "boolean" },
              defaultAssumption: { type: "string" },
              impact: { type: "string" },
              options: {
                type: "array",
                items: {
                  type: "object",
                  required: ["label"],
                  additionalProperties: false,
                  properties: {
                    label: { type: "string", minLength: 1 },
                    value: { type: "string", minLength: 1 },
                    description: { type: "string" },
                    recommended: { type: "boolean" },
                    preview: { type: "string" },
                    previewFormat: { type: "string", enum: ["markdown", "html"] }
                  }
                }
              }
            }
          }
        },
        requestedAction: { type: "string" },
        laneId: { type: "string" },
        phase: { type: "string" },
        waitForResolutionMs: { type: "number", minimum: 0, maximum: 3600000 },
        pollIntervalMs: { type: "number", minimum: 100, maximum: 10000 }
      }
    }
  },
  {
    name: "get_environment_info",
    description: "Inspect DAEX local fallback computer-use capability state, frontmost app context, and DAEX artifact paths.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        includeDisplays: { type: "boolean", default: false }
      }
    }
  },
  {
    name: "launch_app",
    description: "Fallback-only: launch or focus a local desktop application for proof capture flows.",
    inputSchema: {
      type: "object",
      required: ["app"],
      additionalProperties: false,
      properties: {
        app: { type: "string", minLength: 1 },
        waitMs: { type: "number", minimum: 0, maximum: 30000, default: 500 },
        activate: { type: "boolean", default: true }
      }
    }
  },
  {
    name: "interact_gui",
    description: "Perform a local GUI interaction such as click, type, or keypress.",
    inputSchema: {
      type: "object",
      required: ["action"],
      additionalProperties: false,
      properties: {
        action: { type: "string", enum: ["click", "type", "keypress"] },
        target: { type: "string", enum: ["local"], default: "local" },
        app: { type: "string" },
        x: { type: "number" },
        y: { type: "number" },
        text: { type: "string" },
        key: { type: "string" }
      }
    }
  },
  {
    name: "screenshot_environment",
    description: "Capture a local screenshot and return its file path. Scratch by default: nothing appears in the reviewer-facing proof drawer unless `proof` is true, which is what `daex proof capture --caption \"…\"` sets. A proof call captures the caller's lane Mac Desktop display and is refused when the lane has none, unless `realScreen` is true.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        target: { type: "string", enum: ["local"], default: "local" },
        name: { type: "string" },
        displayId: { type: "number" },
        ownerKind: { type: "string" },
        ownerId: { type: "string" },
        proof: { type: "boolean", default: false, description: "File the capture as reviewer-visible DAEX proof. Set by `daex proof capture`; leave false for your own look at the screen." },
        realScreen: { type: "boolean", default: false, description: "With `proof`, capture the user's whole real screen instead of the lane's Mac Desktop display. Set by `daex proof capture --real-screen`." },
        format: { type: "string", enum: ["png", "jpg"], default: "png" }
      }
    }
  },
  {
    name: "record_environment",
    description: "Fallback-only: record a short local screen video and return its file path. Scratch by default: nothing appears in the reviewer-facing proof drawer unless `proof` is true, which is what `daex proof record` sets. A proof call records the caller's lane Mac Desktop display and is refused when the lane has none, unless `realScreen` is true.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        name: { type: "string" },
        displayId: { type: "number" },
        ownerKind: { type: "string" },
        ownerId: { type: "string" },
        proof: { type: "boolean", default: false, description: "File the recording as reviewer-visible DAEX proof. Set by `daex proof record`; leave false for your own look at the screen." },
        realScreen: { type: "boolean", default: false, description: "With `proof`, record the user's whole real screen instead of the lane's Mac Desktop display. Set by `daex proof record --real-screen`." },
        plain: { type: "boolean", default: false, description: "With `proof` on a lane display, keep real time: no still stretches cut, no pointer or captions. Set by `daex proof record --plain`. A real-screen recording is always real time." },
        durationSec: { type: "number", minimum: 1, maximum: 120, default: 10 }
      }
    }
  },
  {
    name: "ingest_computer_use_artifacts",
    description: "Register externally-produced visual proof artifacts into DAEX for ownership, closeout, and publishing. Console logs are supporting diagnostics and should not be the only proof unless explicitly requested.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["backendStyle", "backendName"],
      properties: {
        backendStyle: { type: "string", enum: ["external_cli", "manual", "local_fallback"] },
        backendName: { type: "string", minLength: 1 },
        toolName: { type: "string" },
        command: { type: "string" },
        callerRoot: { type: "string", description: "Absolute directory that relative input paths are resolved against. Defaults to the agent's workspace root." },
        callerRootSource: { type: "string", description: "Where callerRoot came from (e.g. \"cwd\" or \"env DAEX_WORKSPACE_ROOT\"). Reported back in the authorization error so a caller can see which path was used." },
        inputs: {
          type: "array",
          items: {
            type: "object",
            additionalProperties: false,
            properties: {
              kind: { type: "string" },
              title: { type: "string" },
              description: { type: "string" },
              path: { type: "string", description: "File to import, absolute or relative to callerRoot. Only these roots are importable: the project root, the lane worktree, .ade/artifacts, .ade/cache, .ade/tmp, the OS temp dir, /tmp (non-Windows), and ~/.agent-browser. .ade/secrets is denied, symlinks included; copy the file into an allowed root instead." },
              uri: { type: "string" },
              text: { type: "string" },
              json: {},
              mimeType: { type: "string" },
              rawType: { type: "string" },
              metadata: { type: "object" },
            }
          }
        },
        owners: {
          type: "array",
          items: {
            type: "object",
            additionalProperties: false,
            required: ["kind", "id"],
            properties: {
              kind: {
                type: "string",
                enum: [
                  "lane",
                  "chat_session",
                  "automation_run",
                  "github_pr",
                  "linear_issue",
                ],
              },
              id: { type: "string", minLength: 1 },
              relation: { type: "string", enum: ["attached_to", "produced_by", "published_to"] },
              metadata: { type: "object" },
            }
          }
        },
        laneId: { type: "string" },
        chatSessionId: { type: "string" },
        automationRunId: { type: "string" },
        prUrl: { type: "string" },
        linearIssueId: { type: "string" },
        ownerKind: { type: "string" },
        ownerId: { type: "string" },
      }
    }
  },
  {
    name: "list_computer_use_artifacts",
    description: "List DAEX-managed proof artifacts by owner or canonical type, including visual proof and supporting diagnostics.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        ownerKind: {
          type: "string",
          enum: [
            "lane",
            "chat_session",
            "automation_run",
            "github_pr",
            "linear_issue",
          ],
        },
        ownerId: { type: "string" },
        kind: { type: "string", enum: ["screenshot", "video_recording", "browser_trace", "browser_verification", "console_logs"] },
        limit: { type: "number", minimum: 1, maximum: 200, default: 50 },
        artifactIds: { type: "array", maxItems: 200, items: { type: "string", minLength: 1 } },
      }
    }
  },
  {
    name: "delete_computer_use_artifacts",
    description: "Delete stored proof artifacts: removes the database records and the stored file. Idempotent.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        artifactId: { type: "string", minLength: 1 },
        artifactIds: { type: "array", items: { type: "string", minLength: 1 } },
      }
    }
  },
  {
    name: "link_computer_use_artifacts_to_pr",
    description: "Record that proof artifacts were posted to a GitHub pull request. `daex proof publish` calls this after it posts them; the drawer then shows the PR on each item.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["artifactIds", "prUrl"],
      properties: {
        artifactIds: { type: "array", minItems: 1, items: { type: "string", minLength: 1 } },
        prUrl: { type: "string", minLength: 1 },
        commentUrl: { type: "string" },
      }
    }
  },
  {
    name: "review_computer_use_artifact",
    description: "Check a proof before a person sees it (`daex proof review`). For a video, writes a contact sheet of its key moments (the ends, each step's outcome, the biggest changes; a PNG under the project's .ade/cache/proof-review) to look at, with why each frame is there; from/to look closer at part of it. For a picture, returns its path. Both come with findings DAEX can tell from the file and its record (too short, no captions, a plain recording, a thin strip). With chatSessionId instead of artifactId, reviews that chat's newest video (else its newest proof).",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        artifactId: { type: "string", minLength: 1 },
        chatSessionId: { type: "string", minLength: 1 },
        from: { type: "number", minimum: 0 },
        to: { type: "number", minimum: 0 },
        frames: { type: "integer", minimum: 1, maximum: SHEET_MAX_FRAMES },
        page: { type: "integer", minimum: 1 },
        yFrom: { type: "integer", minimum: 0 },
        yTo: { type: "integer", minimum: 1 },
      }
    }
  },
  {
    name: "note_demo_step",
    description: "Add a step caption to the caller's running recordings (`daex proof step`). The demo shows it at the bottom of the video from this moment, and DAEX's player lists it as a chapter.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["text"],
      properties: {
        // Loose on purpose: the handler refuses a caption over DEMO_STEP_MAX_CHARS
        // with its length and the limit, which a schema error would not say.
        text: { type: "string", minLength: 1, maxLength: 2000 },
        focus: {
          description: "The region the camera holds on for this step: [x, y, width, height] as fractions of the recorded frame.",
          type: "array",
          items: { type: "number" },
        },
        callerRoot: { type: "string" },
        ownerKind: { type: "string" },
        ownerId: { type: "string" },
        laneId: { type: "string" },
        chatSessionId: { type: "string" },
      }
    }
  },
  {
    name: "preview_scene",
    description: "Render a ```scene the way a chat will (same document, SDK, policy and sandbox) in a hidden desktop window, before putting it in a reply. Returns the path of a PNG of the drawn scene (written on this runtime's machine, under the project's .ade/cache/scene-previews) and the problems found: script errors, blocked requests, scenes that never settle, and source mistakes the scene policy turns into blanks. Needs the DAEX desktop app on this machine.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["source"],
      properties: {
        source: { type: "string", minLength: 1, maxLength: SCENE_PREVIEW_MAX_SOURCE_BYTES, description: "The scene: a fence body or a whole ```scene fence." },
        width: { type: "number", minimum: SCENE_PREVIEW_WIDTH.min, maximum: SCENE_PREVIEW_WIDTH.max, description: "Frame width in CSS px. A chat's reply column is about 720." },
        theme: { type: "string", enum: ["dark", "light"] },
      }
    }
  },
  {
    name: "list_broken_computer_use_artifacts",
    description: "List proof records whose stored file is missing or was never imported, with the path each can be recovered from when one survives.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        limit: { type: "number", minimum: 1, maximum: 2000, default: 200 },
      }
    }
  },
  {
    name: "prune_broken_computer_use_artifacts",
    description: "Delete every proof record whose file is missing or was never imported.",
    inputSchema: { type: "object", additionalProperties: false, properties: {} }
  },
  {
    name: "recover_computer_use_artifact",
    description: "Re-import a broken proof record's original file when it still exists on disk.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["artifactId"],
      properties: { artifactId: { type: "string", minLength: 1 } }
    }
  },
  {
    name: "get_computer_use_backend_status",
    description: "Describe external-first computer-use backends available to DAEX and the local fallback status.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {}
    }
  },
  {
    name: "run_tests",
    description: "Run a configured test suite or ad-hoc command in a lane and return execution results.",
    inputSchema: {
      type: "object",
      required: ["laneId"],
      additionalProperties: false,
      properties: {
        laneId: { type: "string", minLength: 1 },
        suiteId: { type: "string" },
        command: { type: "string" },
        timeoutMs: { type: "number", minimum: 500, maximum: 1800000 },
        waitForCompletion: { type: "boolean", default: true },
        maxLogBytes: { type: "number", minimum: 1024, maximum: 2000000 }
      }
    }
  },
  {
    name: "get_lane_status",
    description: "Return lane status, diff stats, and conflict/rebase state.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        laneId: { type: "string", minLength: 1 }
      }
    }
  },
  {
    name: "list_lanes",
    description: "List active lanes with metadata and branch status. Every git worktree of the project is a lane, so this also picks up worktrees created outside DAEX and drops lanes whose worktree no longer exists.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        includeArchived: { type: "boolean", default: false }
      }
    }
  },
  {
    name: "get_link_ownership",
    description: "This computer's account machine key and this project's id, which DAEX links carry so they open on the right computer and project from anywhere. Pass what the link points at (a chat, a lane, a PR's owner/repo): both come back null unless this project holds it.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        sessionId: { type: "string" },
        laneId: { type: "string" },
        repo: { type: "string", description: "owner/name of a PR's repository" },
      },
    }
  },
  {
    name: "import_lane",
    description: "Create a lane for an existing git branch by checking it out in a new DAEX-managed worktree, then set it up like create_lane. Fails when the branch is already checked out in another worktree, because that worktree is already a lane.",
    inputSchema: {
      type: "object",
      required: ["branchRef"],
      additionalProperties: false,
      properties: {
        branchRef: { type: "string", minLength: 1 },
        name: { type: "string" },
        description: { type: "string" },
        baseBranch: { type: "string" },
        ...NEW_LANE_SETUP_TOOL_PROPERTIES
      }
    }
  },
  {
    name: "git_get_sync_status",
    description: "Read upstream sync status for a lane branch.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        laneId: { type: "string", minLength: 1 }
      }
    }
  },
  {
    name: "git_fetch",
    description: "Fetch remote refs for a lane.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        laneId: { type: "string", minLength: 1 }
      }
    }
  },
  {
    name: "git_pull",
    description: "Pull remote changes into a lane. Defaults to fast-forward only; pass mode rebase or merge for non-ff pull behavior.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        laneId: { type: "string", minLength: 1 },
        mode: { type: "string", enum: ["ff-only", "ff_only", "rebase", "merge"] }
      }
    }
  },
  {
    name: "git_push",
    description: "Push lane branch commits to remote.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        laneId: { type: "string", minLength: 1 },
        force: { type: "boolean", default: false },
        setUpstream: { type: "boolean", default: true }
      }
    }
  },
  {
    name: "git_undo_last_head_change",
    description: "Reset a lane to the pre-HEAD SHA from the latest successful head-changing git operation recorded by DAEX.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        laneId: { type: "string", minLength: 1 }
      }
    }
  },
  {
    name: "git_redo_last_head_change",
    description: "Restore the post-HEAD SHA from the latest successful DAEX git undo operation.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        laneId: { type: "string", minLength: 1 }
      }
    }
  },
  {
    name: "git_list_branches",
    description: "List branches visible from a lane checkout, including last commit sha/date/author/subject for each branch.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        laneId: { type: "string", minLength: 1 }
      }
    }
  },
  {
    name: "git_get_user_identity",
    description: "Read the lane checkout's git user.name and user.email config (the identity new commits would be authored under).",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        laneId: { type: "string", minLength: 1 }
      }
    }
  },
  {
    name: "git_checkout_branch",
    description: "Switch a lane checkout to an existing branch or create a new branch in that lane.",
    inputSchema: {
      type: "object",
      required: ["branchName"],
      additionalProperties: false,
      properties: {
        laneId: { type: "string", minLength: 1 },
        branchName: { type: "string", minLength: 1 },
        mode: { type: "string", enum: ["existing", "create"] },
        startPoint: { type: "string", minLength: 1 },
        baseRef: { type: "string", minLength: 1 },
        acknowledgeActiveWork: { type: "boolean" }
      }
    }
  },
  {
    name: "commit_changes",
    description: "Stage and commit lane changes with the given commit message.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["message"],
      properties: {
        laneId: { type: "string", minLength: 1 },
        message: { type: "string", minLength: 1 },
        amend: { type: "boolean", default: false },
        stageAll: { type: "boolean", default: true }
      }
    }
  },
  {
    name: "stash_push",
    description: "Stash lane changes so rebase or inspection can proceed cleanly. Defaults to the current chat lane when laneId is omitted.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        laneId: { type: "string", minLength: 1 },
        message: { type: "string", minLength: 1 },
        includeUntracked: { type: "boolean", default: true }
      }
    }
  },
  {
    name: "list_stashes",
    description: "List git stashes for a lane. Defaults to the current chat lane when laneId is omitted.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        laneId: { type: "string", minLength: 1 }
      }
    }
  },
  {
    name: "stash_apply",
    description: "Apply a stash to a lane without dropping it. Defaults to the current chat lane when laneId is omitted.",
    inputSchema: {
      type: "object",
      required: ["stashRef"],
      additionalProperties: false,
      properties: {
        laneId: { type: "string", minLength: 1 },
        stashRef: { type: "string", minLength: 1 },
        stashOid: { type: "string", minLength: 1 }
      }
    }
  },
  {
    name: "stash_pop",
    description: "Pop a stash onto a lane and remove it from the stash list. Defaults to the current chat lane when laneId is omitted.",
    inputSchema: {
      type: "object",
      required: ["stashRef", "stashOid"],
      additionalProperties: false,
      properties: {
        laneId: { type: "string", minLength: 1 },
        stashRef: { type: "string", minLength: 1 },
        stashOid: { type: "string", minLength: 1 }
      }
    }
  },
  {
    name: "stash_drop",
    description: "Drop a stash from a lane. Defaults to the current chat lane when laneId is omitted.",
    inputSchema: {
      type: "object",
      required: ["stashRef", "stashOid"],
      additionalProperties: false,
      properties: {
        laneId: { type: "string", minLength: 1 },
        stashRef: { type: "string", minLength: 1 },
        stashOid: { type: "string", minLength: 1 }
      }
    }
  },
  {
    name: "stash_clear",
    description: "Clear all stashes for a lane. Defaults to the current chat lane when laneId is omitted.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        laneId: { type: "string", minLength: 1 }
      }
    }
  },
  {
    name: "rebase_lane",
    description: "Rebase a lane onto its base branch",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        laneId: { type: "string", minLength: 1 }
      }
    }
  },
  {
    name: "get_lane_conflict_state",
    description: "Inspect the current merge or rebase conflict state for a lane. Defaults to the current chat lane when laneId is omitted.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        laneId: { type: "string", minLength: 1 }
      }
    }
  },
  {
    name: "rebase_continue",
    description: "Continue an in-progress rebase for a lane. Defaults to the current chat lane when laneId is omitted.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        laneId: { type: "string", minLength: 1 }
      }
    }
  },
  {
    name: "rebase_abort",
    description: "Abort an in-progress rebase for a lane. Defaults to the current chat lane when laneId is omitted.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        laneId: { type: "string", minLength: 1 }
      }
    }
  },
  {
    name: "create_pr_from_lane",
    description: "Create a PR from a lane branch. When omitted, the title defaults to \"source lane -> target lane\" and the body is empty. Returns GitHub and DAEX PR URLs when available.",
    inputSchema: {
      type: "object",
      required: ["laneId"],
      additionalProperties: false,
      properties: {
        laneId: { type: "string", minLength: 1 },
        baseBranch: { type: "string", minLength: 1 },
        title: { type: "string", minLength: 1 },
        body: { type: "string" },
        draft: { type: "boolean", default: false },
        closeLinearIssueOnMerge: { type: "boolean", default: true },
        sessionId: { type: "string", minLength: 1 },
        allowDirtyWorktree: {
          type: "boolean",
          default: false,
          description: "Create the PR even when the lane has uncommitted or untracked files. The PR is made from the lane's commits only.",
        },
      }
    }
  },
  {
    name: "pr_update_title",
    description: "Update a PR title.",
    inputSchema: {
      type: "object",
      required: ["prId", "title"],
      additionalProperties: false,
      properties: {
        prId: { type: "string", minLength: 1 },
        title: { type: "string", minLength: 1 },
      }
    }
  },
  {
    name: "pr_update_body",
    description: "Update PR body/description markdown.",
    inputSchema: {
      type: "object",
      required: ["prId", "body"],
      additionalProperties: false,
      properties: {
        prId: { type: "string", minLength: 1 },
        body: { type: "string" },
      }
    }
  },
  {
    name: "pr_add_comment",
    description: "Add a top-level comment to a PR.",
    inputSchema: {
      type: "object",
      required: ["prId", "body"],
      additionalProperties: false,
      properties: {
        prId: { type: "string", minLength: 1 },
        body: { type: "string", minLength: 1 },
      }
    }
  },
  {
    name: "get_pr_health",
    description: "Get combined health status for a PR including checks, reviews, conflicts, and rebase status",
    inputSchema: {
      type: "object",
      required: ["prId"],
      additionalProperties: false,
      properties: {
        prId: { type: "string", minLength: 1 }
      }
    }
  },
  {
    name: "prs_list_open",
    description: "List every open pull request in the project's GitHub repo as flat BranchPullRequest rows keyed by head branch. Independent of DAEX lane state, so it surfaces PRs whose head branch has no local lane.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {}
    }
  },
  {
    name: "pr_get_checks",
    description: "Get the current CI checks for a pull request.",
    inputSchema: {
      type: "object",
      required: ["prId"],
      additionalProperties: false,
      properties: {
        prId: { type: "string", minLength: 1 }
      }
    }
  },
  {
    name: "pr_get_review_comments",
    description: "Fetch actionable review comments, reviews, and current check status for a pull request.",
    inputSchema: {
      type: "object",
      required: ["prId"],
      additionalProperties: false,
      properties: {
        prId: { type: "string", minLength: 1 }
      }
    }
  },
  {
    name: "pr_rerun_failed_checks",
    description: "Rerun failed CI checks for a pull request.",
    inputSchema: {
      type: "object",
      required: ["prId"],
      additionalProperties: false,
      properties: {
        prId: { type: "string", minLength: 1 }
      }
    }
  },
  {
    name: "pr_reply_to_review_thread",
    description: "Reply to a GitHub pull request review thread.",
    inputSchema: {
      type: "object",
      required: ["prId", "threadId", "body"],
      additionalProperties: false,
      properties: {
        prId: { type: "string", minLength: 1 },
        threadId: { type: "string", minLength: 1 },
        body: { type: "string", minLength: 1 }
      }
    }
  },
  {
    name: "pr_resolve_review_thread",
    description: "Resolve a GitHub pull request review thread.",
    inputSchema: {
      type: "object",
      required: ["prId", "threadId"],
      additionalProperties: false,
      properties: {
        prId: { type: "string", minLength: 1 },
        threadId: { type: "string", minLength: 1 }
      }
    }
  },
  // ── Observation Tools ────────────────────────────────────────────
  {
    name: "stream_events",
    description: "Poll buffered orchestrator events using a cursor for incremental streaming.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        cursor: { type: "number", minimum: 0 },
        limit: { type: "number", minimum: 1, maximum: 1000 },
        category: { type: "string", enum: [...REMOTE_RUNTIME_EVENT_CATEGORIES] },
        // Only these terminals' `pty_data`; other events all come.
        ptyDataIds: { type: "array", items: { type: "string" } },
        // No events, only the buffer's end as `nextCursor`.
        fromLatest: { type: "boolean" }
      }
    }
  },
];

const STANDALONE_CHAT_HIDDEN_TOOL_NAMES = new Set([
  "spawn_agent",
]);

/** DAEX Scouts: the optional project a lane or chat tool works in (the scout's note when omitted). */
const CTO_PROJECT_ARG_SPEC = {
  type: "string",
  minLength: 1,
  maxLength: 300,
  description: "The project to work in: its repository (e.g. github.com/owner/repo) or its name. Omit for your own project.",
} as const;

const CTO_OPERATOR_TOOL_SPECS: ToolSpec[] = [
  {
    name: "get_cto_state",
    description: "Read the CTO identity DAEX maintains. Prefer this over shell-reading .ade/cto files from the workspace.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {}
    }
  },
  {
    name: "remember",
    description: "Write a note the CTO sees on every turn: a decision, a convention, a trap, how the person likes to work. One short line. Pass part of an existing line in `replaces` to rewrite it. Refused past the notes' size cap.",
    inputSchema: {
      type: "object",
      required: ["note"],
      additionalProperties: false,
      properties: {
        note: { type: "string", minLength: 1, maxLength: 400 },
        scope: { type: "string", enum: ["project", "user"] },
        replaces: { type: "string", minLength: 1 }
      }
    }
  },
  {
    name: "forget",
    description: "Remove the note whose line contains this exact text (it must match one note).",
    inputSchema: {
      type: "object",
      required: ["note"],
      additionalProperties: false,
      properties: {
        note: { type: "string", minLength: 1 },
        scope: { type: "string", enum: ["project", "user"] }
      }
    }
  },
  {
    name: "searchMemory",
    description: "Search the CTO's archive: notes that left the notes (moved out when full, replaced, forgotten), facts and decisions from past turns and tool results, worker discoveries and every story version. Keyword search, every word must match (the best matches only); without `query`, newest first, and pass `nextBefore` as `before` for older entries. Pass `id` to read one entry in full.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        query: { type: "string", minLength: 1, maxLength: 200 },
        kinds: { type: "array", items: { type: "string", enum: [...CTO_ARCHIVE_KINDS] } },
        id: { type: "integer", minimum: 1 },
        before: { type: "integer", minimum: 1 },
        limit: { type: "integer", minimum: 1, maximum: 50 }
      }
    }
  },
  {
    name: "recallNote",
    description: "Pin an archived note, fact or discovery back into the CTO's notes by its searchMemory id. When the notes are full, the least recently used notes move to the archive.",
    inputSchema: {
      type: "object",
      required: ["id"],
      additionalProperties: false,
      properties: {
        id: { type: "integer", minimum: 1 },
        scope: { type: "string", enum: ["project", "user"] }
      }
    }
  },
  {
    name: "readHistory",
    description: "Page or search the CTO's whole conversation, newest first. With `query`, messages containing all its words, each with its neighbours. Pass `nextBefore` as `before` for older pages.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        query: { type: "string", minLength: 1 },
        before: { type: "string", minLength: 1 },
        limit: { type: "number", minimum: 1, maximum: 50 }
      }
    }
  },
  {
    name: "replyNow",
    description: "Answer the person right away while you keep working: only when they wrote mid-task and asked something or changed the plan. One or two sentences, then continue. Automatically links to their mid-task message; pass replyTo to link a specific earlier message.",
    inputSchema: {
      type: "object",
      required: ["message"],
      additionalProperties: false,
      properties: {
        message: { type: "string", minLength: 1, maxLength: 600 },
        replyTo: { type: "string", minLength: 1, maxLength: 200 }
      }
    }
  },
  {
    name: "replyTo",
    description: "Mark which earlier person message your next reply directly answers, when another message landed in between. Pass the message key or a short phrase from their message; shows a faint ↩ preview above your reply. Never use replyTo for late notices, child reports, routine updates, or background completions.",
    inputSchema: {
      type: "object",
      required: ["target"],
      additionalProperties: false,
      properties: {
        target: { type: "string", minLength: 1, maxLength: 200 }
      }
    }
  },
  {
    name: "noReply",
    description: "End this turn with no written reply: only when a child chat, a schedule or DAEX woke you and the person needs nothing new, or after you already left 👀 or replied in words. Refused if the person wrote in this turn without a reply or reaction yet. Call it last; text after it is not shown.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {}
    }
  },
  {
    name: "react",
    description: CTO_REACT_TOOL_DESCRIPTION,
    inputSchema: {
      type: "object",
      required: ["emoji"],
      additionalProperties: false,
      properties: {
        emoji: { type: "string", enum: [...CTO_REACTION_EMOJIS] }
      }
    }
  },
  {
    name: "setNeed",
    description: "Put one line on the person's \"Waiting on you\" card for a chat you started that needs them (a merge to approve, a product call, a sign-in). It clears when that chat moves; line null clears it now.",
    inputSchema: {
      type: "object",
      required: ["sessionId", "line"],
      additionalProperties: false,
      properties: {
        sessionId: { type: "string", minLength: 1 },
        line: { anyOf: [{ type: "string", minLength: 1, maxLength: 400 }, { type: "null" }] },
        project: CTO_PROJECT_ARG_SPEC
      }
    }
  },
  {
    name: "getProjectStatus",
    description: "Read the project's status now, fresh: who waits on the person, machines, lanes, active chats, working chats on other machines, open PRs, scheduled work, automation runs. Call it before you state the status of a lane, chat, PR, machine or routine. Pass project to read another project (or when you have no project).",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        project: CTO_PROJECT_ARG_SPEC
      }
    }
  },
  {
    name: "listChats",
    description: "List DAEX Work chat sessions available to the CTO.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        laneId: { type: "string" },
        includeIdentity: { type: "boolean" },
        project: CTO_PROJECT_ARG_SPEC
      }
    }
  },
  {
    name: "spawnChat",
    description: "Create a Work chat session in DAEX on a lane and optionally seed it with an initial prompt. modelId is required: DAEX never picks a model (`daex chat models --text` lists the ids).",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["modelId"],
      properties: {
        laneId: { type: "string" },
        modelId: { type: "string", description: "The model the chat runs, e.g. anthropic/claude-opus-5-5." },
        reasoningEffort: { type: "string" },
        permissionMode: { type: "string", enum: [...AGENT_CHAT_PERMISSION_MODE_VALUES] },
        droidPermissionMode: { type: "string", enum: [...AGENT_CHAT_DROID_PERMISSION_MODE_VALUES] },
        title: { type: "string" },
        initialPrompt: { type: "string" },
        openInUi: { type: "boolean" },
        project: CTO_PROJECT_ARG_SPEC
      }
    }
  },
  {
    name: "getChatStatus",
    description: "Inspect the status of a DAEX Work chat session.",
    inputSchema: {
      type: "object",
      required: ["sessionId"],
      additionalProperties: false,
      properties: {
        sessionId: { type: "string", minLength: 1 },
        project: CTO_PROJECT_ARG_SPEC
      }
    }
  },
  {
    name: "readChatTranscript",
    description: "Read a bounded transcript slice from a DAEX Work chat session.",
    inputSchema: {
      type: "object",
      required: ["sessionId"],
      additionalProperties: false,
      properties: {
        sessionId: { type: "string", minLength: 1 },
        limit: { type: "number", minimum: 1, maximum: 200 },
        maxChars: { type: "number", minimum: 200, maximum: 120000 }
      }
    }
  },
  {
    name: "sendChatMessage",
    description: "Send a follow-up message to a DAEX Work chat session.",
    inputSchema: {
      type: "object",
      required: ["sessionId", "text"],
      additionalProperties: false,
      properties: {
        sessionId: { type: "string", minLength: 1 },
        text: { type: "string", minLength: 1 },
        project: CTO_PROJECT_ARG_SPEC
      }
    }
  },
  {
    name: "interruptChat",
    description: "Interrupt an active DAEX Work chat turn.",
    inputSchema: {
      type: "object",
      required: ["sessionId"],
      additionalProperties: false,
      properties: {
        sessionId: { type: "string", minLength: 1 },
        project: CTO_PROJECT_ARG_SPEC
      }
    }
  },
  {
    name: "listBots",
    description: "List the scouts on the person's account: id, name, project, where each lives, whether it is working or waits on the person, and which one is you.",
    inputSchema: { type: "object", additionalProperties: false, properties: {} }
  },
  {
    name: "askBot",
    description: "Ask another scout something. Its answer comes back into this chat when it has replied; do not wait or poll. You cannot ask yourself.",
    inputSchema: {
      type: "object",
      required: ["botId", "text"],
      additionalProperties: false,
      properties: {
        botId: { type: "string", minLength: 1 },
        text: { type: "string", minLength: 1, maxLength: BOT_ASK_MAX_TEXT_CHARS }
      }
    }
  },
  {
    name: "createBot",
    description: `Make a new scout, only when the person asked for one in this chat. At most ${BOTS_MAX_PER_ACCOUNT} scouts per account and ${BOTS_MADE_BY_BOTS_PER_DAY} made by scouts per day. Pass job for its first message.`,
    inputSchema: {
      type: "object",
      required: ["name"],
      additionalProperties: false,
      properties: {
        name: { type: "string", minLength: 1 },
        job: { type: "string", maxLength: BOT_ASK_MAX_TEXT_CHARS },
        project: { type: "string" },
        animal: { type: "string", enum: [...BOT_ANIMALS] },
        skin: { type: "string", enum: [...BOT_SKIN_IDS] }
      }
    }
  },
  {
    name: "updateBot",
    description: "Change scouts the person asked you to change, several in one call: rename, main model and effort, project (empty clears it), mute. Only when the person asked in this chat. Never deletes a scout. A model must be one the scout's home can run; a refusal lists them.",
    inputSchema: {
      type: "object",
      required: ["changes"],
      additionalProperties: false,
      properties: {
        changes: {
          type: "array",
          minItems: 1,
          maxItems: BOTS_MAX_PER_ACCOUNT,
          items: {
            type: "object",
            required: ["botId"],
            additionalProperties: false,
            properties: {
              botId: { type: "string", minLength: 1 },
              name: { type: "string", minLength: 1 },
              modelId: { type: "string", minLength: 1 },
              reasoningEffort: { type: "string", minLength: 1 },
              project: { type: "string" },
              muted: { type: "boolean" }
            }
          }
        }
      }
    }
  },
];

const CTO_LINEAR_SYNC_TOOL_SPECS: ToolSpec[] = [
  {
    name: "getLinearQuickView",
    description: "Read a compact Linear workspace, project, and issue quick view through the connected Linear SDK account.",
    inputSchema: { type: "object", additionalProperties: false, properties: {} }
  },
  {
    name: "getLinearIssuePickerData",
    description: "Read the projects, users, and workflow states needed to populate the Linear issue picker for lane creation.",
    inputSchema: { type: "object", additionalProperties: false, properties: {} }
  },
  {
    name: "searchLinearIssues",
    description: "Search Linear issues for the lane Linear-issue picker, filtered by project, team, state, assignee, priority, or text query.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        projectId: { anyOf: [{ type: "string" }, { type: "null" }] },
        projectSlug: { anyOf: [{ type: "string" }, { type: "null" }] },
        teamKey: { anyOf: [{ type: "string" }, { type: "null" }] },
        stateTypes: { type: "array", items: { type: "string" } },
        assigneeId: { anyOf: [{ type: "string" }, { type: "null" }] },
        priority: { anyOf: [{ type: "number" }, { type: "null" }] },
        query: { anyOf: [{ type: "string" }, { type: "null" }] },
        first: { type: "number", minimum: 1, maximum: 50 },
        after: { anyOf: [{ type: "string" }, { type: "null" }] },
        includeArchived: { type: "boolean" }
      }
    }
  },
  {
    name: "getLinearIssueComments",
    description: "Fetch comments on a Linear issue by its ID.",
    inputSchema: {
      type: "object",
      required: ["issueId"],
      additionalProperties: false,
      properties: {
        issueId: { type: "string", minLength: 1 }
      }
    }
  },
];


const CTO_OPERATOR_TOOL_NAMES = new Set(CTO_OPERATOR_TOOL_SPECS.map((tool) => tool.name));
const CTO_LINEAR_SYNC_TOOL_NAMES = new Set(CTO_LINEAR_SYNC_TOOL_SPECS.map((tool) => tool.name));
const DISABLED_ADE_ACTION_DOMAINS = new Set<AdeActionDomain>();

const LOCAL_COMPUTER_USE_TOOL_NAMES = new Set([
  "get_environment_info",
  "launch_app",
  "interact_gui",
  "screenshot_environment",
  "record_environment",
]);

/**
 * The live data a previewed scene asked for (`data=` on its marker line), built
 * from this brain's services with the same projection the chat uses, so a
 * data-driven scene previews with real content instead of its empty state.
 */
/**
 * Set up a lane an agent just created, the way the desktop's create dialog
 * does: the chosen template, else the project's default template, else the
 * project's lane environment config. New lanes get no packages from ADE any
 * other way, so skipping this left agent lanes unable to build or test.
 *
 * The lane already exists, so a failed setup is reported in the result, not
 * thrown: the caller still gets the lane and can retry the setup.
 */
/** Refuse an unknown `templateId` before a lane exists, so a typo never leaves a lane behind. */
function assertNewLaneTemplateExists(runtime: AdeRuntime, toolArgs: Record<string, unknown>): void {
  if (toolArgs.skipSetup === true) return;
  const templateId = asOptionalTrimmedString(toolArgs.templateId);
  if (!templateId) return;
  if (!runtime.laneTemplateService?.getTemplate(templateId)) {
    throw new JsonRpcError(
      JsonRpcErrorCode.invalidParams,
      `Lane template '${templateId}' was not found on this machine. Run "daex lanes templates list".`,
    );
  }
}

async function runNewLaneSetup(
  runtime: AdeRuntime,
  laneId: string,
  toolArgs: Record<string, unknown>,
): Promise<{ templateId: string | null; progress: LaneEnvInitProgress | null; error?: string } | null> {
  if (toolArgs.skipSetup === true) return null;
  // The default template only when it still exists, the same check chat launches use.
  const templateId = asOptionalTrimmedString(toolArgs.templateId) ?? runtime.laneTemplateService?.getDefaultTemplateId() ?? null;
  try {
    if (!runtime.laneEnvironmentService) throw new Error("Lane environment service not available.");
    const progress = await runLaneEnvironmentSetup(
      laneEnvironmentSetupDeps(runtime, runtime.laneEnvironmentService),
      { laneId, ...(templateId ? { templateId } : {}) },
    );
    return { templateId, progress };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    runtime.logger.warn("ade_rpc.new_lane_setup_failed", { laneId, templateId, error: message });
    return { templateId, progress: null, error: message };
  }
}

async function scenePreviewData(runtime: AdeRuntime, source: string): Promise<SceneDataPayload | null> {
  const parsed = parseSceneFence(sceneSourceFromInput(source));
  if (isSceneParseFailure(parsed) || !parsed.data.length) return null;
  const wanted = new Set(parsed.data);
  const payload: SceneDataPayload = { at: new Date().toISOString() };
  try {
    if (wanted.has("lanes")) payload.lanes = projectSceneLanes(await runtime.laneService.list({ includeStatus: true }));
    if (wanted.has("sessions")) payload.sessions = projectSceneSessions(await Promise.resolve(runtime.sessionService.list({ limit: SCENE_DATA_MAX_SESSIONS })));
    if (wanted.has("prs")) payload.prs = projectScenePrs(runtime.prService?.listAll() ?? []);
  } catch {
    // A preview without data still checks the layout; the empty state shows.
  }
  return payload;
}

/** Previews kept per project; older ones are removed as new ones are written. */
const SCENE_PREVIEW_KEEP = 20;

/** Write a preview PNG under `.ade/cache/scene-previews/` and prune the oldest. */
function writeScenePreviewImage(projectRoot: string, bytes: Buffer): string {
  const dir = path.join(resolveProjectAdeDir(projectRoot), "cache", "scene-previews");
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `scene-${new Date().toISOString().replace(/[:.]/g, "-")}-${randomUUID().slice(0, 8)}.png`);
  fs.writeFileSync(file, bytes);
  try {
    const previews = fs.readdirSync(dir)
      .filter((entry) => entry.startsWith("scene-") && entry.endsWith(".png"))
      .sort();
    for (const stale of previews.slice(0, Math.max(0, previews.length - SCENE_PREVIEW_KEEP))) {
      fs.rmSync(path.join(dir, stale), { force: true });
    }
  } catch {
    // Pruning is housekeeping; the preview itself is written.
  }
  return file;
}

const ALL_TOOL_SPECS: ToolSpec[] = [
  ...TOOL_SPECS,
  ...CTO_OPERATOR_TOOL_SPECS,
  ...CTO_LINEAR_SYNC_TOOL_SPECS,
];
const READ_ONLY_TOOLS = READ_ONLY_ADE_TOOLS;

const MUTATION_TOOLS = MUTATION_ADE_TOOLS;

function nowIso(): string {
  return new Date().toISOString();
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * What the rule an `automations.saveRule` edit replaces already holds: its
 * model names (an unchanged old shorthand passes) and the places it already
 * left without a model (an edit, such as a rename, may keep those; a model
 * removed now is refused).
 */
function savedRuleKeptBy(
  domain: string,
  action: string,
  input: unknown,
  service: Record<string, unknown>,
): { modelNames: Set<string>; missingModels: Set<string> } {
  const none = { modelNames: new Set<string>(), missingModels: new Set<string>() };
  if (domain !== "automations" || action !== "saveRule" || !isRecord(input) || !isRecord(input.draft)) return none;
  const id = typeof input.draft.id === "string" ? input.draft.id.trim() : "";
  if (!id || typeof service.get !== "function") return none;
  try {
    const saved = (service.get as (args: { id: string }) => unknown)({ id });
    if (!isRecord(saved)) return none;
    return {
      modelNames: savedRuleModelNames(saved),
      missingModels: new Set(automationDraftMissingModels(saved).map((place) => place.key)),
    };
  } catch (error) {
    // The save itself reports a missing or unreadable rule; without the saved
    // rule an unchanged old name or missing model is refused, which the
    // caller can correct.
    captureError(error, { tags: { area: "rpc.model_name_guard" }, fingerprint: ["rpc", "model_name_guard", "saved_rule_read"] });
    return none;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function safeObject(value: unknown): Record<string, unknown> {
  return isRecord(value) ? value : {};
}

/**
 * Recursively fix JSON Schema issues that strict providers (OpenAI) reject:
 * - arrays missing `items` → default to `items: {}`
 * - objects missing `properties` → default to `properties: {}`
 * - objects whose `required` doesn't include all property keys → patch it
 */
function sanitizeToolSchema(schema: unknown): unknown {
  if (!isRecord(schema)) return schema;
  const out = { ...schema };
  if (out.type === "array" && out.items == null) {
    out.items = {};
  }
  if (out.type === "object" && out.properties == null) {
    out.properties = {};
  }
  if (out.type === "object" && isRecord(out.properties)) {
    const propKeys = Object.keys(out.properties);
    if (propKeys.length && !Array.isArray(out.required)) {
      // Default to no required fields when none declared; preserve any
      // explicit `required` array exactly as written so optional properties
      // stay optional.
      out.required = [];
    }
    const sanitizedProps: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(out.properties)) {
      sanitizedProps[key] = sanitizeToolSchema(val);
    }
    out.properties = sanitizedProps;
  }
  if (out.items != null) {
    out.items = sanitizeToolSchema(out.items);
  }
  if (Array.isArray(out.anyOf)) {
    out.anyOf = out.anyOf.map(sanitizeToolSchema);
  }
  if (Array.isArray(out.oneOf)) {
    out.oneOf = out.oneOf.map(sanitizeToolSchema);
  }
  if (Array.isArray(out.allOf)) {
    out.allOf = out.allOf.map(sanitizeToolSchema);
  }
  return out;
}

function asTrimmedString(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function asOptionalTrimmedString(value: unknown): string | null {
  const text = asTrimmedString(value);
  return text.length ? text : null;
}

function asBoolean(value: unknown, fallback = false): boolean {
  return typeof value === "boolean" ? value : fallback;
}

function asOptionalBoolean(value: unknown): boolean | undefined {
  return typeof value === "boolean" ? value : undefined;
}

function asPositiveInteger(value: unknown): number | null {
  let parsed = NaN;
  if (typeof value === "number") parsed = value;
  else if (typeof value === "string") parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
}

function prLinkUrls(pr: unknown): { githubUrl?: string; adeUrl?: string } {
  if (!isRecord(pr)) return {};
  const githubUrl = asOptionalTrimmedString(pr.githubUrl);
  const repoOwner = asOptionalTrimmedString(pr.repoOwner);
  const repoName = asOptionalTrimmedString(pr.repoName);
  const prNumber = asPositiveInteger(
    pr.githubPrNumber ?? pr.prNumber ?? pr.number,
  );
  const derivedGithubUrl = repoOwner && repoName && prNumber
    ? `https://github.com/${repoOwner}/${repoName}/pull/${prNumber}`
    : null;
  const adeUrl = repoOwner && repoName && prNumber
    ? buildDeeplink({ kind: "pr", repoOwner, repoName, prNumber })
    : null;
  const resolvedGithubUrl = githubUrl ?? derivedGithubUrl;
  return {
    ...(resolvedGithubUrl ? { githubUrl: resolvedGithubUrl } : {}),
    ...(adeUrl ? { adeUrl } : {}),
  };
}

/** `from`/`to`/`frames` of a proof review, checked; an error names the bad one. */
function proofReviewWindow(toolArgs: Record<string, unknown>): ProofReviewWindow {
  const seconds = (key: "from" | "to"): number | null => {
    const value = toolArgs[key];
    if (value == null) return null;
    if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
      throw new JsonRpcError(JsonRpcErrorCode.invalidParams, `\`${key}\` is seconds into the video, 0 or more.`);
    }
    return value;
  };
  const from = seconds("from");
  const to = seconds("to");
  if (from != null && to != null && to <= from) {
    throw new JsonRpcError(JsonRpcErrorCode.invalidParams, "`to` must be after `from`.");
  }
  const frames = toolArgs.frames;
  if (frames != null && (typeof frames !== "number" || !Number.isInteger(frames) || frames < 1 || frames > SHEET_MAX_FRAMES)) {
    throw new JsonRpcError(JsonRpcErrorCode.invalidParams, `\`frames\` is a whole number from 1 to ${SHEET_MAX_FRAMES}.`);
  }
  const pixel = (key: "page" | "yFrom" | "yTo", minimum: number): number | null => {
    const value = toolArgs[key];
    if (value == null) return null;
    if (typeof value !== "number" || !Number.isInteger(value) || value < minimum) {
      throw new JsonRpcError(JsonRpcErrorCode.invalidParams, `\`${key}\` is a whole number, ${minimum} or more.`);
    }
    return value;
  };
  return {
    from,
    to,
    frames: typeof frames === "number" ? frames : null,
    page: pixel("page", 1),
    yFrom: pixel("yFrom", 0),
    yTo: pixel("yTo", 1),
  };
}

function asNumber(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function assertOptionalStringOrNull(value: unknown, field: string): string | null {
  if (value == null) return null;
  if (typeof value !== "string") {
    throw new JsonRpcError(JsonRpcErrorCode.invalidParams, `${field} must be a string or null`);
  }
  return value;
}

function assertStringArray(value: unknown, field: string): string[] {
  if (!Array.isArray(value) || value.some((entry) => typeof entry !== "string")) {
    throw new JsonRpcError(JsonRpcErrorCode.invalidParams, `${field} must be an array of strings`);
  }
  return [...value];
}

function assertOptionalNumberOrNull(value: unknown, field: string): number | null {
  if (value == null) return null;
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new JsonRpcError(JsonRpcErrorCode.invalidParams, `${field} must be a number or null`);
  }
  return value;
}

function assertNumber(value: unknown, field: string): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new JsonRpcError(JsonRpcErrorCode.invalidParams, `${field} must be a number`);
  }
  return value;
}

function assertLinearPriorityLabel(value: unknown, field: string): LaneLinearIssue["priorityLabel"] {
  if (value === "urgent" || value === "high" || value === "normal" || value === "low" || value === "none") {
    return value;
  }
  throw new JsonRpcError(JsonRpcErrorCode.invalidParams, `${field} must be one of: urgent, high, normal, low, none`);
}

function parseLaneLinearIssue(value: unknown, field = "linearIssue"): LaneLinearIssue {
  const issue = safeObject(value);
  if (Object.keys(issue).length === 0) {
    throw new JsonRpcError(JsonRpcErrorCode.invalidParams, `${field} must be an object`);
  }
  return {
    id: assertNonEmptyString(issue.id, `${field}.id`),
    identifier: assertNonEmptyString(issue.identifier, `${field}.identifier`),
    title: assertNonEmptyString(issue.title, `${field}.title`),
    description: assertOptionalStringOrNull(issue.description, `${field}.description`),
    url: assertOptionalStringOrNull(issue.url, `${field}.url`),
    projectId: asTrimmedString(issue.projectId),
    projectSlug: asTrimmedString(issue.projectSlug),
    projectName: assertOptionalStringOrNull(issue.projectName, `${field}.projectName`),
    teamId: assertNonEmptyString(issue.teamId, `${field}.teamId`),
    teamKey: assertNonEmptyString(issue.teamKey, `${field}.teamKey`),
    teamName: assertOptionalStringOrNull(issue.teamName, `${field}.teamName`),
    stateId: assertNonEmptyString(issue.stateId, `${field}.stateId`),
    stateName: assertNonEmptyString(issue.stateName, `${field}.stateName`),
    stateType: assertNonEmptyString(issue.stateType, `${field}.stateType`),
    priority: assertNumber(issue.priority, `${field}.priority`),
    priorityLabel: assertLinearPriorityLabel(issue.priorityLabel, `${field}.priorityLabel`),
    labels: assertStringArray(issue.labels, `${field}.labels`),
    assigneeId: assertOptionalStringOrNull(issue.assigneeId, `${field}.assigneeId`),
    assigneeName: assertOptionalStringOrNull(issue.assigneeName, `${field}.assigneeName`),
    creatorId: assertOptionalStringOrNull(issue.creatorId, `${field}.creatorId`),
    creatorName: assertOptionalStringOrNull(issue.creatorName, `${field}.creatorName`),
    dueDate: assertOptionalStringOrNull(issue.dueDate, `${field}.dueDate`),
    estimate: assertOptionalNumberOrNull(issue.estimate, `${field}.estimate`),
    branchName: assertOptionalStringOrNull(issue.branchName, `${field}.branchName`),
    createdAt: assertNonEmptyString(issue.createdAt, `${field}.createdAt`),
    updatedAt: assertNonEmptyString(issue.updatedAt, `${field}.updatedAt`),
  };
}

function projectLaneLinearIssue(value: unknown): LaneLinearIssue | null {
  if (!value) return null;
  try {
    return parseLaneLinearIssue(value);
  } catch {
    return null;
  }
}

function projectLaneLinearIssueLink(value: unknown): LaneLinearIssueLink | null {
  const link = safeObject(value);
  if (Object.keys(link).length === 0) return null;
  const issue = projectLaneLinearIssue(link.issue);
  if (!issue) return null;
  const role = asOptionalTrimmedString(link.role);
  const source = asOptionalTrimmedString(link.source);
  const laneId = asOptionalTrimmedString(link.laneId);
  const evidenceRecord = safeObject(link.evidence);
  const evidence = Object.keys(evidenceRecord).length
    ? {
        chatSessionId: asOptionalTrimmedString(evidenceRecord.chatSessionId),
        commitSha: asOptionalTrimmedString(evidenceRecord.commitSha),
        prId: asOptionalTrimmedString(evidenceRecord.prId),
      }
    : null;
  return {
    id: asOptionalTrimmedString(link.id) ?? "",
    laneId: laneId ?? "",
    issue,
    role: role === "primary" || role === "worked" || role === "referenced" || role === "inferred"
      ? role
      : "worked",
    source: source === "lane_create"
      || source === "lane_link"
      || source === "chat_attach"
      || source === "linear_open_issue"
      || source === "commit"
      || source === "pr_body"
      || source === "manual"
      ? source
      : "manual",
    includeInPr: link.includeInPr !== false,
    closeOnMerge: link.closeOnMerge === true,
    evidence,
    createdAt: asOptionalTrimmedString(link.createdAt) ?? "",
    updatedAt: asOptionalTrimmedString(link.updatedAt) ?? "",
  };
}

/** Caller mistakes, answered to the caller; not failures of the brain. */
const CALLER_ERROR_CODES = new Set<number>([
  JsonRpcErrorCode.invalidParams,
  JsonRpcErrorCode.methodNotFound,
  JsonRpcErrorCode.policyDenied,
]);

/**
 * Sentry for a failed `ade/actions/call`. The endpoint turns every failure
 * into an `ok: false` reply, which is right for the caller and left nothing
 * behind for anyone else. A defect becomes an issue grouped by its stack (the
 * action is the `runtime.action` tag); an answer the caller already got (an
 * expected outcome, an agent's mistake, a desktop call the desktop reports)
 * becomes a Sentry Log.
 */
function reportFailedAction(
  actionName: string,
  error: unknown,
  session: SessionState,
  callerReportsFailure: boolean,
): void {
  if (isMovedAwayChatError(error)) return;
  // The action reported it itself (the ADE Cloud iPhone's domain): one issue, not two.
  if (wasReportedToSentry(error)) return;
  if (error instanceof JsonRpcError && CALLER_ERROR_CODES.has(error.code)) return;
  if (isExpectedFailure(error)) return;
  const logOnly = (kind: string) => forwardLogToSentry("warn", `runtime_action.${kind}.${actionName}`, {
    message: error instanceof Error ? error.message : String(error),
  });
  if (isExpectedOutcome(error)) {
    logOnly("expected");
    return;
  }
  // A desktop window's call that the desktop reports itself, with its IPC
  // channel (`ipcCallScope.ts`): the brain's copy would be a second issue.
  // Calls the desktop's main process makes on its own carry no flag.
  if (callerReportsFailure && mayUseUserOnlyActions(session)) {
    logOnly("desktop");
    return;
  }
  // An agent driving `ade` is answered with the error and fixes its call: a
  // closed tab, a device another lane owns, a note too long. Only a defect
  // in ADE itself becomes an issue. A terminal on another machine
  // (`ade … --machine`) may be a person, whose CLI reports nothing.
  const foreignCaller = parseForeignCallerSessionId(session.identity.chatSessionId);
  const agentCaller = !isUserClientSession(session) && !(foreignCaller && foreignCaller.chatSessionId === null);
  // A missing runtime service answers with `internalError`: ADE's fault, not the caller's.
  const internalError = error instanceof JsonRpcError && error.code === JsonRpcErrorCode.internalError;
  if (agentCaller && !internalError && !isProgrammingError(error)) {
    logOnly("agent");
    return;
  }
  const code = parseCodedErrorMessage(error).code ?? null;
  // Sentry's default grouping: a brain error has a real stack, so one fault
  // reached through many actions is one issue. The action stays a tag.
  captureError(error, {
    tags: { "runtime.action": actionName, ...(code ? { "error.code": code } : {}) },
  });
}

function assertNonEmptyString(value: unknown, field: string): string {
  const text = asTrimmedString(value);
  if (!text.length) {
    throw new JsonRpcError(JsonRpcErrorCode.invalidParams, `${field} is required`);
  }
  return text;
}

function assertComputerUseBackendStyle(value: unknown, field: string): ComputerUseBackendStyle {
  const style = assertNonEmptyString(value, field);
  if (style === "external_cli" || style === "manual" || style === "local_fallback") {
    return style;
  }
  throw new JsonRpcError(JsonRpcErrorCode.invalidParams, `${field} must be one of: external_cli, manual, local_fallback`);
}

function parseCliSessionProvider(value: unknown): LaunchProfile {
  const provider = asTrimmedString(value).toLowerCase();
  if (!isLaunchProfile(provider)) {
    throw new JsonRpcError(
      JsonRpcErrorCode.invalidParams,
      "provider must be one of claude, codex, muse, cursor, droid, opencode, pi, qwen, kimi, grok, copilot, devin, antigravity, or shell",
    );
  }
  return provider;
}

function parseCliSessionPermissionMode(value: unknown): AgentChatPermissionMode {
  const mode = asTrimmedString(value).toLowerCase();
  if (!mode) return "default";
  if (isTrackedCliPermissionMode(mode)) return mode;
  throw new JsonRpcError(
    JsonRpcErrorCode.invalidParams,
    "permissionMode must be one of default, auto, plan, edit, full-auto, or config-toml",
  );
}

/**
 * The permission a tracked agent CLI starts with when its launch names none:
 * the same default a chat launched without controls gets
 * (`agentChatService.resolveChatConfig`). The project's per-provider setting
 * wins, then the shared CLI mode, and with nothing configured it is full
 * access, the mode the desktop composer starts on. Null for a plain shell, or
 * when the provider cannot take the resolved mode (the launch then keeps the
 * provider's own default). The agent ceiling is applied after this.
 */
function configuredCliLaunchPermissionMode(
  runtime: AdeRuntime,
  provider: string,
): AgentChatPermissionMode | null {
  if (provider === "shell" || !isLaunchProfile(provider)) return null;
  let permissions: { cli?: { mode?: string }; providers?: Record<string, unknown> } = {};
  try {
    permissions = (runtime.projectConfigService?.get()?.effective?.ai?.permissions ?? {}) as typeof permissions;
  } catch {
    permissions = {};
  }
  const configuredProvider = permissions.providers?.[provider];
  const cliMode = permissions.cli?.mode;
  const mode: AgentChatPermissionMode = typeof configuredProvider === "string" && isTrackedCliPermissionMode(configuredProvider)
    ? configuredProvider
    : cliMode === "read-only"
      ? "plan"
      : cliMode === "edit"
        ? "edit"
        : "full-auto";
  try {
    validateLaunchProfilePermissionMode(provider, mode);
    return mode;
  } catch {
    return null;
  }
}

function parseCliSessionDroidPermissionMode(value: unknown): AgentChatDroidPermissionMode | undefined {
  const mode = asTrimmedString(value).toLowerCase();
  if (!mode) return undefined;
  if (isAgentChatDroidPermissionMode(mode)) return mode;
  throw new JsonRpcError(
    JsonRpcErrorCode.invalidParams,
    "droidPermissionMode must be one of read-only, auto-low, auto-medium, auto-high, or agi",
  );
}

function parseCliSessionMusePermissionMode(value: unknown): AgentChatMusePermissionMode | undefined {
  const mode = asTrimmedString(value);
  if (!mode) return undefined;
  if ((AGENT_CHAT_MUSE_PERMISSION_MODE_VALUES as readonly string[]).includes(mode)) return mode as AgentChatMusePermissionMode;
  throw new JsonRpcError(
    JsonRpcErrorCode.invalidParams,
    `musePermissionMode must be one of ${AGENT_CHAT_MUSE_PERMISSION_MODE_VALUES.join(", ")}`,
  );
}

function parseCliSessionDevinPermissionMode(value: unknown): AgentChatDevinPermissionMode | undefined {
  const mode = asTrimmedString(value).toLowerCase();
  if (!mode) return undefined;
  if ((AGENT_CHAT_DEVIN_CLI_PERMISSION_MODE_VALUES as readonly string[]).includes(mode)) return mode as AgentChatDevinPermissionMode;
  throw new JsonRpcError(
    JsonRpcErrorCode.invalidParams,
    `devinPermissionMode must be one of ${AGENT_CHAT_DEVIN_CLI_PERMISSION_MODE_VALUES.join(", ")}`,
  );
}

function parseCliSessionSpawnKind(value: unknown): AgentChatSpawnKind | null {
  if (value == null) return null;
  const spawnKind = asTrimmedString(value).toLowerCase();
  if (spawnKind === "subagent" || spawnKind === "peer") {
    return spawnKind;
  }
  throw new JsonRpcError(
    JsonRpcErrorCode.invalidParams,
    "spawnKind must be subagent or peer; silent spawn kind 'none' is no longer supported",
  );
}

function clampInteger(value: unknown, fallback: number, min: number, max: number): number {
  const raw = typeof value === "number" && Number.isFinite(value) ? value : fallback;
  return Math.max(min, Math.min(max, Math.floor(raw)));
}

function isCliProvider(provider: LaunchProfile): provider is CliProvider {
  return provider !== "shell";
}

/**
 * The brain's environment identity, unless the caller is not one of this
 * brain's chats: a synthetic `<client>:<pid>` caller id (a process), or a
 * caller from another machine (`remote:<device>:<chat>`). A dev brain started
 * from an agent shell carries that shell's ADE_CHAT_SESSION_ID, and lending it
 * to such a caller filed its proof in the wrong chat, disabled its lane
 * inference, and would attribute another machine's calls to that agent.
 */
function inheritableEnvContext(envContext: CallerContext, callerId: string | null): CallerContext {
  return isSyntheticCallerId(callerId) || parseForeignCallerSessionId(callerId) !== null
    ? { ...envContext, chatSessionId: null, runId: null, stepId: null, attemptId: null, ownerId: null }
    : envContext;
}

export function resolveComputerUseOwners(session: SessionState, toolArgs: Record<string, unknown>): ComputerUseArtifactOwner[] {
  const owners: ComputerUseArtifactOwner[] = [];
  const add = (
    kind: ComputerUseArtifactOwner["kind"],
    id: string | null | undefined,
    relation: ComputerUseArtifactOwner["relation"] = "attached_to",
  ) => {
    if (!id || !id.trim().length) return;
    owners.push({ kind, id: id.trim(), relation });
  };
  const addExplicitOwner = () => {
    const rawKind = asOptionalTrimmedString(toolArgs.ownerKind);
    const ownerId = asOptionalTrimmedString(toolArgs.ownerId);
    if (Boolean(rawKind) !== Boolean(ownerId)) {
      throw new JsonRpcError(
        JsonRpcErrorCode.invalidParams,
        "ownerKind and ownerId must be provided together",
      );
    }
    if (!rawKind || !ownerId) return;
    let normalizedKind = rawKind;
    if (rawKind === "chat") normalizedKind = "chat_session";
    else if (rawKind === "pr") normalizedKind = "github_pr";
    switch (normalizedKind) {
      case "lane":
      case "chat_session":
      case "automation_run":
      case "github_pr":
      case "linear_issue":
        add(
          normalizedKind,
          ownerId,
          normalizedKind === "github_pr" || normalizedKind === "linear_issue"
            ? "published_to"
            : "attached_to",
        );
        break;
      default:
        throw new JsonRpcError(JsonRpcErrorCode.invalidParams, `Unsupported proof ownerKind: ${rawKind}`);
    }
  };

  addExplicitOwner();
  add("lane", asOptionalTrimmedString(toolArgs.laneId));
  const explicitChatSessionId = asOptionalTrimmedString(toolArgs.chatSessionId);
  if (explicitChatSessionId) {
    add("chat_session", explicitChatSessionId);
  } else if (session.identity.chatSessionId) {
    add("chat_session", session.identity.chatSessionId);
  } else {
    const looksLikeStandaloneChat =
      !session.identity.runId
      && !session.identity.stepId
      && session.identity.role !== "evaluator";
    if (looksLikeStandaloneChat) {
      const implicitChatSessionId =
        asOptionalTrimmedString(session.identity.callerId) ?? asOptionalTrimmedString(session.identity.attemptId);
      // A synthetic id is NOT a chat. `buildInitializeParams` mints
      // `<client>:<pid>` when the caller has no session in its environment, and
      // filing proof under it produced a record owned by a process id: no lane
      // resolved from it, no drawer could ever scope to it, and the artifact
      // belonged to nobody. That is how an agent's before/after screenshots
      // became unreachable while every command reported success. A caller with
      // no chat is served by the lane owner instead, which `laneId` carries.
      if (
        implicitChatSessionId
        && implicitChatSessionId !== "unknown"
        && !isSyntheticCallerId(implicitChatSessionId)
      ) {
        add("chat_session", implicitChatSessionId);
      }
    }
  }
  add("automation_run", asOptionalTrimmedString(toolArgs.automationRunId));
  add("github_pr", asOptionalTrimmedString(toolArgs.prUrl), "published_to");
  add("linear_issue", asOptionalTrimmedString(toolArgs.linearIssueId), "published_to");

  const rawOwners = Array.isArray(toolArgs.owners) ? toolArgs.owners : [];
  for (const entry of rawOwners) {
    const owner = safeObject(entry);
    const kind = asOptionalTrimmedString(owner.kind) as ComputerUseArtifactOwner["kind"] | null;
    const id = asOptionalTrimmedString(owner.id);
    const relation = asOptionalTrimmedString(owner.relation) as ComputerUseArtifactOwner["relation"] | null;
    if (!kind || !id) continue;
    owners.push({
      kind,
      id,
      ...(relation ? { relation } : {}),
      ...(isRecord(owner.metadata) ? { metadata: owner.metadata } : {}),
    });
  }

  return owners;
}

function jsonText(value: unknown): string {
  return JSON.stringify(value, null, 2);
}

function sanitizeForAudit(value: unknown, depth = 0): unknown {
  if (depth > 4) return "[depth-clipped]";
  if (value == null) return value;
  if (typeof value === "string") {
    return value.length > 500 ? `${value.slice(0, 500)}…` : value;
  }
  if (typeof value === "number" || typeof value === "boolean") return value;
  if (Array.isArray(value)) {
    return value.slice(0, 40).map((entry) => sanitizeForAudit(entry, depth + 1));
  }
  if (isRecord(value)) {
    const out: Record<string, unknown> = {};
    let count = 0;
    for (const [key, entry] of Object.entries(value)) {
      out[key] = sanitizeForAudit(entry, depth + 1);
      count += 1;
      if (count >= 40) {
        out.__truncated__ = true;
        break;
      }
    }
    return out;
  }
  return String(value);
}

function requirePrService(runtime: AdeRuntime): NonNullable<AdeRuntime["prService"]> {
  if (!runtime.prService) {
    throw new JsonRpcError(JsonRpcErrorCode.internalError, "prService is not available in this DAEX runtime configuration");
  }
  return runtime.prService;
}

function summarizePrChecks(checks: PrCheck[]): {
  overall: PrChecksStatus;
  counts: { passing: number; failing: number; pending: number; total: number };
} {
  // ADE-135: this used to carry its own pass/fail rule and got it wrong twice
  // over — it initialised `overall` to "passing", so zero checks read green,
  // and it was producer-blind, so a single rate-limited CodeRabbit `success`
  // also read green. That is the ticket's bug on the surface agents read.
  // The shared rollup is the only authority now.
  const { status, counts } = rollupPrChecks(checks);
  return {
    overall: status,
    counts: {
      passing: counts.passing,
      failing: counts.failing,
      pending: counts.pending,
      total: counts.total,
    },
  };
}

function mapCheckToSummary(check: PrCheck): {
  name: string;
  status: string;
  conclusion: string | null;
  url: string | null;
  appSlug: string | null;
} {
  // ADE-135: without the producer, an agent reading three rows of
  // `conclusion: "success"` has no way to know that not one of them is CI.
  return {
    name: check.name,
    status: check.status,
    conclusion: check.conclusion,
    url: check.detailsUrl,
    appSlug: check.appSlug ?? null,
  };
}

function summarizePrReviewComments(
  prId: string,
  comments: PrComment[],
  reviews: Array<{ reviewer: string; reviewerAvatarUrl: string | null; state: string; body: string | null; submittedAt: string | null }>,
  checks: PrCheck[],
  reviewThreads: PrReviewThread[],
) {
  const actionableIssueComments = comments.filter(isActionablePrIssueComment);
  const unresolvedThreads = reviewThreads.filter((thread) => !thread.isResolved && !thread.isOutdated);
  const actionableThreadCommentCount = unresolvedThreads.reduce((acc, thread) => acc + thread.comments.length, 0);
  const pendingReviews = reviews.filter((review) => review.state === "changes_requested" || review.state === "commented");
  const checkSummary = summarizePrChecks(checks);
  return {
    success: true,
    prId,
    summary: {
      totalComments: comments.length,
      actionableComments: actionableIssueComments.length + actionableThreadCommentCount,
      actionableReviewThreadCount: unresolvedThreads.length,
      reviewsRequiringChanges: pendingReviews.filter((review) => review.state === "changes_requested").length,
      checksStatus: checkSummary.overall,
    },
    reviewThreads: unresolvedThreads.map((thread) => ({
      id: thread.id,
      path: thread.path,
      line: thread.line,
      url: thread.url,
      isResolved: thread.isResolved,
      isOutdated: thread.isOutdated,
      comments: thread.comments.map((comment) => ({
        id: comment.id,
        author: comment.author,
        body: comment.body,
        url: comment.url,
      })),
    })),
    comments: actionableIssueComments.map((comment) => ({
      id: comment.id,
      author: comment.author,
      body: comment.body,
      source: comment.source,
      path: comment.path,
      line: comment.line,
      url: comment.url,
      createdAt: comment.createdAt,
    })),
    reviews: pendingReviews.map((review) => ({
      reviewer: review.reviewer,
      state: review.state,
      body: review.body,
      submittedAt: review.submittedAt,
    })),
    checks: checks.map(mapCheckToSummary),
  };
}

function requireAgentChatService(runtime: AdeRuntime): NonNullable<AdeRuntime["agentChatService"]> {
  if (!runtime.agentChatService) {
    throw new JsonRpcError(
      JsonRpcErrorCode.internalError,
      "agentChatService is not available in this DAEX runtime configuration",
    );
  }
  return runtime.agentChatService;
}

function requireLinearIssueTracker(runtime: AdeRuntime): NonNullable<AdeRuntime["linearIssueTracker"]> {
  if (!runtime.linearIssueTracker) {
    throw new JsonRpcError(JsonRpcErrorCode.internalError, "linearIssueTracker is not available in this DAEX runtime configuration");
  }
  return runtime.linearIssueTracker;
}

async function buildCliLinearConnectionStatus(runtime: AdeRuntime): Promise<LinearConnectionStatus> {
  const credentialStatus = runtime.linearCredentialService?.getStatus() ?? {
    tokenStored: false,
    authMode: null,
    tokenExpiresAt: null,
    oauthConfigured: false,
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
      message: status.message,
    };
  } catch (err) {
    return {
      tokenStored,
      connected: false,
      viewerId: null,
      viewerName: null,
      checkedAt: nowIso(),
      authMode: credentialStatus.authMode,
      oauthAvailable: credentialStatus.oauthConfigured,
      tokenExpiresAt: credentialStatus.tokenExpiresAt,
      message: err instanceof Error && err.message ? err.message : "Linear tracker error",
    };
  }
}

function emptyLinearQuickView(connection: LinearConnectionStatus): CtoLinearQuickView {
  return {
    connection,
    organization: null,
    viewer: null,
    projects: [],
    teams: [],
    assignedIssues: [],
    recentIssues: [],
    fetchedAt: nowIso(),
    sdk: { packageName: "@linear/sdk", surfaces: [] },
  };
}

async function resolveDefaultLaneId(runtime: AdeRuntime): Promise<string> {
  await runtime.laneService.ensurePrimaryLane().catch((err) => {
    console.warn(`[adeRpcServer] ensurePrimaryLane failed: ${err instanceof Error ? err.message : String(err)}`);
  });
  // Every CTO operator action (chat status, list, transcript, create, send)
  // asks this. The primary lane's row answers it; a lane list also runs git
  // and the worktree reconcile, about 80 ms per call on Windows, so it is
  // only the fallback for a project without an active primary.
  const primaryLaneId = runtime.laneService.getPrimaryLane()?.laneId?.trim();
  if (primaryLaneId) return primaryLaneId;
  const lanes = await runtime.laneService.list({ includeArchived: false, includeStatus: false });
  const laneId = (lanes.find((lane) => lane.laneType === "primary") ?? lanes[0])?.id?.trim?.() || "";
  if (!laneId) {
    throw new JsonRpcError(JsonRpcErrorCode.internalError, "No active lane is available for CTO operator actions.");
  }
  return laneId;
}

function resolveChatSessionLaneId(runtime: AdeRuntime, session: SessionState): string | null {
  const chatSessionId = asOptionalTrimmedString(session.identity.chatSessionId);
  if (!chatSessionId) return null;
  const chatSession = runtime.sessionService.get(chatSessionId);
  const laneId = typeof chatSession?.laneId === "string" ? chatSession.laneId.trim() : "";
  return laneId.length ? laneId : null;
}

/**
 * Whose screen a bound caller's chat acts on: its lane's on a project runtime;
 * in the bots scope its scout's (`seatOwnerOfChat`), never the one lane every
 * scout's chat shares there.
 */
function resolveChatSeatOwnerId(runtime: AdeRuntime, session: SessionState): string | null {
  if (!runtime.seatOwnerOfChat) return resolveChatSessionLaneId(runtime, session);
  const chatSessionId = asOptionalTrimmedString(session.identity.chatSessionId);
  return chatSessionId ? runtime.seatOwnerOfChat(chatSessionId) : null;
}

function resolveLaneWorktreePath(runtime: AdeRuntime, laneId: string | null | undefined): string | null {
  const normalizedLaneId = asOptionalTrimmedString(laneId);
  if (!normalizedLaneId) return null;
  try {
    if (typeof runtime.laneService.getLaneWorktreePath === "function") {
      const worktreePath = runtime.laneService.getLaneWorktreePath(normalizedLaneId);
      const trimmed = typeof worktreePath === "string" ? worktreePath.trim() : "";
      if (trimmed.length > 0) return trimmed;
    }
  } catch {
    // Fall through to other lane resolvers below.
  }
  try {
    if (typeof runtime.laneService.getLaneBaseAndBranch === "function") {
      const lane = runtime.laneService.getLaneBaseAndBranch(normalizedLaneId);
      const trimmed = typeof lane?.worktreePath === "string" ? lane.worktreePath.trim() : "";
      if (trimmed.length > 0) return trimmed;
    }
  } catch {
    // Ignore lane lookup failures and use the runtime fallback.
  }
  return null;
}

function canonicalAuthorizationPath(candidate: string): string {
  const resolved = path.resolve(candidate);
  try {
    return fs.realpathSync(resolved);
  } catch {
    return resolved;
  }
}

function isPathWithinAuthorizedRoot(root: string, candidate: string): boolean {
  try {
    resolvePathWithinRoot(root, candidate, { allowMissing: true });
    return true;
  } catch {
    return false;
  }
}

/**
 * Free-text label for where the caller says its `callerRoot` came from.
 *
 * Untrusted input that only ever lands in an error string, so it is bounded and
 * stripped of newlines rather than validated against an enum — a caller on an
 * older CLI sends nothing at all, and "cwd" is the historic behaviour.
 */
function describeCallerRootSource(raw: unknown): string {
  const value = asOptionalTrimmedString(raw);
  if (!value) return "cwd";
  return value.replace(/[\r\n]+/g, " ").slice(0, 80);
}

/**
 * The lane whose worktree CONTAINS the caller's root, for a caller that has no
 * chat session to be placed by.
 *
 * Shared by the two proof-filing doors — `ingest_computer_use_artifacts` and
 * the `screenshot_environment` / `record_environment` proof path — because
 * they were not sharing it, and the second one therefore filed every capture
 * from an unbound caller with no owner at all.
 */
async function inferUnboundCallerLaneId(
  runtime: AdeRuntime,
  session: SessionState,
  callerRoot: string | null,
  options: { logMiss?: boolean } = {},
): Promise<{ laneId: string; root: string; primary: boolean } | null> {
  if (!callerRoot || !isUnboundAdeCliCaller(session)) return null;
  const lanes = await runtime.laneService
    .list({ includeArchived: false, includeStatus: false })
    .catch((error: unknown) => {
      runtime.logger.warn("computer_use.ingest_lane_list_failed", {
        callerRoot,
        error: error instanceof Error ? error.message : String(error),
      });
      return [];
    });
  const match = lanes
    .flatMap((lane) => {
      const roots = [lane.worktreePath, lane.attachedRootPath]
        .map((root) => asOptionalTrimmedString(root))
        .filter((root): root is string => Boolean(root))
        .map((root) => canonicalAuthorizationPath(root));
      return roots
        .filter((root) => isPathWithinAuthorizedRoot(root, callerRoot))
        .map((root) => ({ laneId: lane.id, root, primary: lane.laneType === "primary" }));
    })
    .sort((left, right) => right.root.length - left.root.length)[0] ?? null;
  if (!match && options.logMiss !== false) {
    // The one line that was missing while an agent's proof went nowhere: the
    // ingest refused, nothing was logged, and the CLI reported a generic
    // "requires an authorized lane worktree".
    runtime.logger.warn("computer_use.ingest_lane_not_inferred", {
      callerRoot,
      lanesConsidered: lanes.length,
    });
  }
  return match;
}

async function resolveAuthorizedComputerUseIngestRoot(
  runtime: AdeRuntime,
  session: SessionState,
  toolArgs: Record<string, unknown>,
): Promise<{ laneId: string | null; root: string; callerRoot: string }> {
  const requestedLaneId = asOptionalTrimmedString(toolArgs.laneId);
  const sessionLaneId = resolveChatSessionLaneId(runtime, session);
  const projectWideAuthorized = session.identity.role === "cto" && isUserClientSession(session);
  const callerRoot = asOptionalTrimmedString(toolArgs.callerRoot);
  if (callerRoot && !path.isAbsolute(callerRoot)) {
    throw new JsonRpcError(JsonRpcErrorCode.invalidParams, "callerRoot must be an absolute path");
  }
  /*
   * Place the caller by the worktree it is standing in, BEFORE judging any lane
   * it named.
   *
   * This used to run only when no lane was requested, and the guard below
   * compared a requested lane against the caller's chat-session lane. An agent
   * whose shell carries no chat session — every OpenCode agent, because one
   * `opencode serve` is shared across chats and so cannot carry a per-chat
   * environment — therefore had two ways to fail and no way to succeed: name
   * its lane and be told the lane does not match a session it has not got, or
   * name nothing and depend entirely on this inference.
   *
   * Containment is the stronger check anyway. An environment variable is a
   * claim; standing inside the lane's worktree is a fact.
   */
  const inferredLane = sessionLaneId
    ? null
    : await inferUnboundCallerLaneId(runtime, session, callerRoot ?? null);
  if (
    !projectWideAuthorized
    && requestedLaneId
    && requestedLaneId !== sessionLaneId
    && requestedLaneId !== inferredLane?.laneId
  ) {
    throw new JsonRpcError(
      JsonRpcErrorCode.invalidParams,
      "laneId must be the caller's chat-session lane, or the lane whose worktree contains its callerRoot: "
      + `asked for ${requestedLaneId}, session lane is ${sessionLaneId ?? "none"}`
      + `, callerRoot resolves to ${inferredLane?.laneId ?? "no lane"}`,
    );
  }
  const authorizedLaneId = requestedLaneId ?? sessionLaneId ?? inferredLane?.laneId ?? null;
  const authorizedRoot = authorizedLaneId
    ? inferredLane?.root ?? resolveLaneWorktreePath(runtime, authorizedLaneId)
    : projectWideAuthorized
      ? runtime.projectRoot
      : null;
  if (!authorizedRoot) {
    throw new JsonRpcError(
      JsonRpcErrorCode.invalidParams,
      "Computer-use ingestion requires an authorized lane worktree.",
    );
  }
  if (
    callerRoot
    && !isPathWithinAuthorizedRoot(authorizedRoot, callerRoot)
  ) {
    // Name the path, where it came from, and the root it had to be inside.
    // The bare rule was unactionable: an agent whose shell had wandered out of
    // its worktree could not tell whether the CLI had sent its cwd or an
    // environment-provided root, so it retried the same failing command.
    const source = describeCallerRootSource(toolArgs.callerRootSource);
    // Report the canonical root: the check realpaths both sides, so the raw
    // lane path can differ from the one the caller has to be inside.
    const canonicalAuthorizedRoot = canonicalAuthorizationPath(authorizedRoot);
    throw new JsonRpcError(
      JsonRpcErrorCode.invalidParams,
      "callerRoot must be inside the server-authorized lane worktree: "
      + `used ${callerRoot} (from ${source}), authorized root is ${canonicalAuthorizedRoot}. `
      + `Run daex from inside that worktree, or set ADE_WORKSPACE_ROOT to it.`,
    );
  }
  const canonicalRoot = canonicalAuthorizationPath(authorizedRoot);
  return {
    laneId: authorizedLaneId,
    root: canonicalRoot,
    callerRoot: canonicalAuthorizationPath(callerRoot ?? canonicalRoot),
  };
}

function isProjectWideProofMaintenanceAuthorized(session: SessionState): boolean {
  return (session.identity.role === "cto" && isUserClientSession(session))
    || isUnboundAdeCliCaller(session);
}

function resolveAuthorizedProofOwners(
  runtime: AdeRuntime,
  session: SessionState,
): ComputerUseArtifactOwner[] {
  const owners: ComputerUseArtifactOwner[] = [];
  const add = (kind: ComputerUseArtifactOwner["kind"], id: string | null | undefined) => {
    const normalizedId = asOptionalTrimmedString(id);
    if (!normalizedId) return;
    if (owners.some((owner) => owner.kind === kind && owner.id === normalizedId)) return;
    owners.push({ kind, id: normalizedId, relation: "attached_to" });
  };
  add("chat_session", session.identity.chatSessionId);
  add("lane", resolveChatSessionLaneId(runtime, session));
  add("automation_run", session.identity.runId);
  return owners;
}

/**
 * Does this call intend to create a reviewer-facing proof-drawer entry?
 *
 * `screenshot_environment` and `record_environment` are two things at once: the
 * agent's own eyes on the screen, and the capture engine behind
 * `ade proof capture` / `ade proof record`. Only the second should file a
 * record, so the drawer stays a set a reviewer can skim rather than a dump of
 * every frame the agent looked at. The `ade proof` commands set `proof: true`;
 * a bare tool call (agent vision, an automation-run capture) does not.
 */
export function isExplicitProofCall(toolArgs: Record<string, unknown>): boolean {
  return toolArgs?.proof === true;
}

/**
 * Does this proof call ask for the user's whole real screen?
 *
 * A proof capture or recording goes to the caller's lane display by default.
 * The real screen shows whatever the user has open, so ADE captures it only
 * when the caller says so: `ade proof capture --real-screen` sends
 * `realScreen: true`.
 */
export function isRealScreenProofCall(toolArgs: Record<string, unknown>): boolean {
  return toolArgs?.realScreen === true;
}

/**
 * The one line a proof capture or recording prints when the caller's lane has
 * no Mac Desktop display and the caller did not ask for the real screen.
 *
 * The CLI prefixes it with `daex: proof capture failed — `, so a caller that
 * greps for "failed" still sees it. Off macOS, no lane can have a display and
 * `--real-screen` cannot help either, so the text names only the proof paths
 * that work there.
 */
export function describeLaneDisplayProofRefusal(
  kind: "screenshot" | "video_recording",
  platform: NodeJS.Platform = process.platform,
): string {
  const noun = kind === "screenshot" ? "capture" : "record";
  if (platform === "win32") {
    // A Windows lane has its own screen once it is started; the real screen
    // is never captured from Windows.
    return `refused: this lane has no Windows Desktop screen, and DAEX does not ${noun} your real screen. `
      + `Start the lane's screen with \`daex screen start\` and run this again, or use \`daex browser proof\`, \`daex app-control proof\` or \`daex proof attach <file>\`.`;
  }
  if (platform !== "darwin") {
    return `refused: DAEX does not ${noun} your real screen by default, and this runtime host cannot run a Mac Desktop display. `
      + "Use `daex browser proof`, `daex app-control proof` or `daex proof attach <file>`.";
  }
  const lanePaths = kind === "screenshot"
    ? "`daex screen proof`, `daex apple proof`, `daex app-control proof` or `daex browser proof`"
    : "`daex screen record`, `daex apple record-start` or `daex browser record`";
  return `refused: this lane has no Mac Desktop display, and DAEX does not ${noun} your real screen by default. `
    + `Use ${lanePaths}, or pass --real-screen to ${noun} the whole real screen.`;
}

/**
 * The lane and chat a proof capture belongs to, resolved the way the proof
 * owner is: the chat's lane, else the lane whose worktree contains the
 * caller's root. A lane the caller only NAMES counts for a CTO user client
 * alone — the same rule `scopeMacDesktopAdeActionArgs` applies, so this door
 * cannot reach a display the `mac_desktop` domain would refuse.
 */
async function resolveProofDisplayTarget(
  runtime: AdeRuntime,
  session: SessionState,
  toolArgs: Record<string, unknown>,
): Promise<{ laneId: string | null; chatSessionId: string | null }> {
  const ownerKind = asOptionalTrimmedString(toolArgs.ownerKind);
  const ownerId = asOptionalTrimmedString(toolArgs.ownerId);
  const sessionLaneId = resolveChatSeatOwnerId(runtime, session);
  const inferredLaneId = sessionLaneId || runtime.seatOwnerOfChat
    ? null
    : (await inferUnboundCallerLaneId(runtime, session, asOptionalTrimmedString(toolArgs.callerRoot)))?.laneId ?? null;
  const namedLaneId = session.identity.role === "cto" && isUserClientSession(session)
    ? asOptionalTrimmedString(toolArgs.laneId) ?? (ownerKind === "lane" ? ownerId : null)
    : null;
  const sessionChatId = asOptionalTrimmedString(session.identity.chatSessionId);
  const chatSessionId = asOptionalTrimmedString(toolArgs.chatSessionId)
    ?? ((ownerKind === "chat" || ownerKind === "chat_session") ? ownerId : null)
    ?? (sessionChatId && !isSyntheticCallerId(sessionChatId) ? sessionChatId : null);
  return {
    laneId: sessionLaneId ?? inferredLaneId ?? namedLaneId ?? null,
    chatSessionId,
  };
}

/**
 * Notes a browser recording's start or stop for the owning chat's status.
 * Keyed by chat, not tab: a start without `--tab` and a stop with one name
 * the same recording.
 */
function noteBrowserRecording(session: SessionState, running: boolean): void {
  const chatSessionId = asOptionalTrimmedString(session.identity.chatSessionId);
  if (!chatSessionId) return;
  demoTrackRegistry.noteExternalRecording(`browser:${chatSessionId}`, chatSessionId, running, RECORDING_MAX_MS + 60_000);
}

/**
 * `ade proof capture` / `ade proof record` on the caller's lane display.
 *
 * Files through the Mac Desktop service's own proof path — the one the pane's
 * Save screenshot and `mac-desktop record stop` use — so the provenance, the
 * lane and chat owners, and the lane's PR link match `ade mac-desktop proof`.
 * Refuses when the lane has no display: the real screen is the user's, and
 * the caller has to ask for it with `realScreen: true`.
 */
async function fileLaneDisplayProof(args: {
  runtime: AdeRuntime;
  session: SessionState;
  toolArgs: Record<string, unknown>;
  kind: "screenshot" | "video_recording";
  durationSec?: number;
}): Promise<Record<string, unknown>> {
  const { runtime, session, toolArgs, kind } = args;
  validateComputerUseOwnerClaims(runtime, session, toolArgs);
  const target = await resolveProofDisplayTarget(runtime, session, toolArgs);
  const service = runtime.macDesktopService ?? null;
  const laneId = target.laneId;
  if (!laneId || !service || !service.hasDisplaySync(laneId)) {
    runtime.logger.info("computer_use.proof_real_screen_refused", {
      kind,
      laneId,
      macDesktopService: Boolean(service),
    });
    throw new JsonRpcError(
      JsonRpcErrorCode.policyDenied,
      describeLaneDisplayProofRefusal(kind),
      { kind: "proof_real_screen_refused", laneId },
    );
  }
  const display = await service.getDisplay({ laneId }).catch(() => null);
  const productName = desktopProductName(process.platform);
  const title = asOptionalTrimmedString(toolArgs.name)
    ?? `${productName} ${kind === "screenshot" ? "screenshot" : "recording"}`;
  let filePath: string | null;
  let artifactId: string | null;
  let failure: string | null = null;
  let metadata: Record<string, unknown>;
  if (kind === "screenshot") {
    const shot = await service.screenshot({ laneId, caption: title, chatSessionId: target.chatSessionId });
    filePath = shot.filePath;
    artifactId = shot.proofArtifactId ?? null;
    metadata = { absolutePath: shot.filePath, width: shot.width, height: shot.height, format: "png" };
  } else {
    const durationSec = args.durationSec ?? 10;
    const status = await service.getStatus({ laneId });
    if (status.recording?.running) {
      throw new JsonRpcError(
        JsonRpcErrorCode.toolFailed,
        `a ${productName} recording is already running on lane ${laneId}. Stop it with \`daex screen record stop\` first.`,
      );
    }
    // The cap is a backstop: if this call dies mid-wait, the recorder still
    // stops and files itself instead of running for the default ten minutes.
    // `plain` keeps real time: without it the recorder cuts still stretches,
    // so a 36-second recording became "a 0:11 demo of 0:36".
    const plain = toolArgs.plain === true;
    await service.startRecording({
      laneId,
      caption: title,
      chatSessionId: target.chatSessionId,
      maxSeconds: durationSec + 30,
      ...(plain ? { plain: true } : {}),
    });
    await sleep(durationSec * 1000);
    const stopped = await service.stopRecording({ laneId, chatSessionId: target.chatSessionId });
    filePath = stopped.filePath ?? null;
    artifactId = stopped.proofArtifactId ?? null;
    failure = stopped.lastError ?? null;
    metadata = {
      absolutePath: filePath,
      durationSec,
      plain,
      durationMs: stopped.durationMs ?? null,
      wallDurationMs: stopped.wallDurationMs ?? null,
      idleCutMs: stopped.idleCutMs ?? null,
    };
  }
  if (!artifactId) {
    throw new JsonRpcError(
      JsonRpcErrorCode.toolFailed,
      `the ${productName} ${kind === "screenshot" ? "screenshot" : "recording"} of lane ${laneId} was not filed as proof`
        + (failure ? `: ${failure}` : filePath ? ` (file kept at ${filePath})` : ""),
    );
  }
  const [view] = runtime.computerUseArtifactBrokerService.listArtifacts({ artifactId });
  const capturedFrom = {
    kind: "mac_desktop",
    laneId,
    displayName: display?.name ?? null,
    displayId: display?.displayId ?? null,
    width: display?.width ?? null,
    height: display?.height ?? null,
  };
  return {
    proof: true,
    capturedFrom,
    artifact: {
      type: kind,
      title,
      uri: view?.uri ?? (filePath ? toProjectArtifactUri(runtime.projectRoot, filePath) : null),
      path: filePath,
      mimeType: kind === "screenshot" ? "image/png" : "video/mp4",
      metadata,
    },
    artifacts: view ? [view] : [{ id: artifactId, kind, title, laneId }],
    links: view?.links ?? [{ ownerKind: "lane", ownerId: laneId }],
  };
}

/** One capture registry per runtime, shared by every connection to it. */
const captureRegistries = new WeakMap<AdeRuntime, AdeCaptureRegistry>();

function captureRegistryFor(runtime: AdeRuntime): AdeCaptureRegistry {
  let registry = captureRegistries.get(runtime);
  if (!registry) {
    registry = createAdeCaptureRegistry();
    captureRegistries.set(runtime, registry);
  }
  return registry;
}

/**
 * Where the bytes of an `ingest_computer_use_artifacts` call came from.
 *
 * Every input must be a file an ADE capture action wrote through this server,
 * with its bytes unchanged, for the call to be filed as ADE's own capture.
 * Anything else is an attach: the broker refuses bytes already filed as proof
 * and flags a video older than the request. Backend and tool names in the
 * arguments are never trusted. A still is exempt from the duplicate check
 * because a real capture of an unchanged screen can repeat bytes, and
 * `ade apple proof` files the still twice (once from `screenshot`). A video is
 * never exempt. The age flag stays on for every call. A capture is filed as
 * ADE's once: the call claims it, and `release` hands it back when the ingest
 * fails. A call filed as an attach hands its claims back at once. The broker
 * re-checks each captured hash against the bytes it files.
 */
export async function resolveIngestProvenance(
  registry: AdeCaptureRegistry,
  inputs: Array<Record<string, unknown>>,
  callerRoot: string,
): Promise<{ provenance: ComputerUseProofProvenanceInput; release: () => void }> {
  const matches = await Promise.all(inputs.map((input) => {
    const inputPath = asOptionalTrimmedString(input.path);
    return inputPath ? registry.match(path.resolve(callerRoot, inputPath)) : Promise.resolve(null);
  }));
  const captured = matches.filter((entry) => entry !== null);
  const release = () => {
    for (const entry of captured) entry.release();
  };
  const source = captured[0]?.source;
  if (!source || captured.length !== matches.length || captured.some((entry) => entry.source !== source)) {
    release();
    return { provenance: { source: "attached" }, release: () => {} };
  }
  const allStills = inputs.every((input) => {
    const kind = asOptionalTrimmedString(input.kind);
    return kind === "screenshot" || kind === "browser_trace";
  });
  return {
    provenance: {
      source,
      refuseDuplicates: !allStills,
      flagOlderMedia: true,
      capturedSha256: captured.map((entry) => entry.sha256),
    },
    release,
  };
}

/** This project's work copies for chats on other machines (remoteWorkCopyService.ts). */
function workCopiesFor(runtime: AdeRuntime): ReturnType<typeof createRemoteWorkCopyService> {
  return createRemoteWorkCopyService({ projectRoot: runtime.projectRoot, logger: runtime.logger });
}

/** The calling chat's owner id for a work copy; only a chat on another machine has one. */
function workCopyOwner(session: SessionState): string {
  const owner = asOptionalTrimmedString(session.identity.chatSessionId);
  if (!owner || !parseForeignCallerSessionId(owner)) {
    throw new JsonRpcError(
      JsonRpcErrorCode.invalidParams,
      "A copy of a chat's code is kept here only for commands sent from another machine (`daex shell start --machine <name>`).",
    );
  }
  return owner;
}

function workCopyPreparingError(machineName: string | null): JsonRpcError {
  return new JsonRpcError(
    JsonRpcErrorCode.invalidRequest,
    `The copy of this chat's code on ${machineName?.trim() || "this machine"} is still being made (the first command `
    + "fetches the commit and checks it out, which can take a few minutes). It goes on there; run the command again in a minute.",
    { code: "work_copy_preparing", retryable: true },
  );
}

/**
 * Ready the calling chat's work copy here for one call (`ade shell start
 * --machine`, a lane-less `ade apple … --machine`). Only a chat on another
 * machine has one. The copy stays busy until `done` is called.
 *
 * A new copy that takes too long to make answers `work_copy_preparing`
 * (retryable) and is finished in the background (`prepareWithin`), so the
 * next call finds it.
 */
async function prepareCallerWorkCopy(
  runtime: AdeRuntime,
  session: SessionState,
  remoteWork: Record<string, unknown>,
  prepareOptions: RemoteWorkPrepareOptions = {},
): Promise<{ owner: string; laneId: string; prepared: RemoteWorkPrepareResult }> {
  const owner = workCopyOwner(session);
  const laneId = remoteWorkLaneIdFor(owner);
  const machineName = externalChatContext(owner)?.machineName ?? null;
  let answer: RemoteWorkPrepareWithinResult;
  try {
    answer = await workCopiesFor(runtime).prepareWithin(owner, {
      head: asOptionalTrimmedString(remoteWork.head) ?? "",
      fetchRef: asOptionalTrimmedString(remoteWork.fetchRef),
      patchBase64: typeof remoteWork.patchBase64 === "string" ? remoteWork.patchBase64 : null,
      branch: asOptionalTrimmedString(remoteWork.branch),
      machineName,
    }, isRemoteWorkSyncMode(remoteWork.sync) ? remoteWork.sync : "sync", prepareOptions);
  } catch (error) {
    if (error instanceof RemoteWorkError) throw new JsonRpcError(JsonRpcErrorCode.invalidParams, error.message, { code: error.code });
    throw error;
  }
  if ("preparing" in answer) throw workCopyPreparingError(machineName);
  return { owner, laneId, prepared: answer.prepared };
}

/** How many of the files a sync kept in place an answer names. */
const REMOTE_WORK_KEPT_FILES_SHOWN = 20;

/**
 * A device action (`ios_simulator`, `android_emulator`) from a chat on another
 * machine with no lane here: its work copy here stands in for the lane. Gives
 * the args without the caller's `remoteWork`, `laneId` and `projectRoot`, the
 * copy's lane id, a check for the copy, the step that readies it (resolving to
 * its `done`), and the answer with `workCopy.laneId` added. `sync` overrides
 * the caller's sync mode; `prepareOptions` go to the copy's prepare.
 */
function remoteWorkDeviceScope(
  runtime: AdeRuntime,
  session: SessionState,
  deviceArgs: Record<string, unknown>,
  sync?: "none",
  prepareOptions: RemoteWorkPrepareOptions = {},
) {
  const { remoteWork, laneId: _laneId, projectRoot: _projectRoot, ...rest } = deviceArgs;
  const laneId = remoteWorkLaneIdFor(workCopyOwner(session));
  const request = { ...(remoteWork as Record<string, unknown>), ...(sync ? { sync } : {}) };
  // Files made in the copy that its sync kept in place, for the answer.
  let keptFiles: string[] = [];
  return {
    rest,
    laneId,
    copyExists: (): boolean => findRemoteWorkCopyForLane(runtime.projectRoot, laneId) !== null,
    prepare: async (): Promise<() => void> => {
      const { prepared } = await prepareCallerWorkCopy(runtime, session, request, prepareOptions);
      keptFiles = prepared.keptFiles;
      return prepared.done;
    },
    withWorkCopy: (value: unknown): unknown => (isRecord(value)
      ? { ...value, workCopy: { laneId, ...(keptFiles.length ? { keptFiles: keptFiles.slice(0, REMOTE_WORK_KEPT_FILES_SHOWN) } : {}) } }
      : value),
  };
}

/** `mac_desktop` actions from another machine that make the chat's work copy here when it has none. */
const MAC_DESKTOP_WORK_COPY_MAKING_ACTIONS = new Set<string>(["start", "open"]);

/**
 * `mac_desktop` actions a chat on another machine is refused: each asks the
 * user with a card in the calling chat, and that chat is not on this machine.
 */
const MAC_DESKTOP_REMOTE_REFUSED_ACTIONS: Readonly<Record<string, string>> = {
  requestInputLease: "real input on this machine's screen is granted with a card in a chat on this machine, and this chat is on another one. "
    + "Use the default (accessibility) input, or ask the user to take control from the Desktop panel",
  requestSharedDesktop: "the main desktop is shared with a card in a chat on this machine, and this chat is on another one. "
    + "Use this chat's own screen there (daex screen start --machine <name>)",
};

/** `app_control` actions from another machine that make the chat's work copy here when it has none. */
const APP_CONTROL_WORK_COPY_MAKING_ACTIONS = new Set<string>(["launch", "launchInTerminal", "connect"]);

/** `app_control` actions from another machine that sync the work copy to the caller's code first (a launch builds and runs it). */
const APP_CONTROL_WORK_COPY_CODE_SYNC_ACTIONS = new Set<string>(APP_CONTROL_CODE_SYNC_ACTIONS);

/** No `mac_desktop` action needs the caller's code: the screen shows what runs here. */
const NO_CODE_SYNC_ACTIONS: ReadonlySet<string> = new Set<string>();

/**
 * A `mac_desktop`, `app_control` or `android_emulator` action from a chat on
 * another machine with no lane here (`ade screen … --machine`, `ade
 * app-control … --machine`, `ade android … --machine`): its work copy's lane
 * stands in for the lane, so the display, lease, windows, session or
 * emulator belong to that lane, and the chat stays their owner
 * (`chatSessionId` is still the caller's own, set by the scope function).
 *
 * - A lane-free read (status, window, driver and device lists) makes no copy:
 *   it names the copy's lane only when the copy is here already.
 * - A copy-making action (start, open, launch, connect, a device boot) makes
 *   the copy at the caller's commit when it is missing; one in `codeSync` also
 *   gets the caller's code.
 * - Anything else acts on the copy's lane; with no copy here the service says
 *   there is nothing on it, and no copy is made for that.
 * - Naming another lane is refused, as for a chat on this machine.
 *
 * `prepare` (null when no copy is used) readies the copy and resolves to its
 * `done`; `answer` adds `workCopy.laneId` (and `extraAnswer`) so the caller's
 * machine learns the lane. The caller puts `laneId`, when there is one, back
 * into `args`.
 */
function remoteWorkSurfaceScope(
  runtime: AdeRuntime,
  session: SessionState,
  domain: "mac_desktop" | "app_control" | "android_emulator",
  action: string,
  surfaceArgs: Record<string, unknown>,
  rules: {
    laneFree: ReadonlySet<string>;
    copyMaking: ReadonlySet<string>;
    codeSync: ReadonlySet<string>;
    /** Added to every answer that does not carry the key already. */
    extraAnswer?: Record<string, unknown>;
    /** A forced App Control relaunch: the copy's running app is stopped before the sync, not refused for. */
    replacingApp?: boolean;
  },
): {
  args: Record<string, unknown>;
  laneId: string | null;
  prepare: (() => Promise<() => void>) | null;
  answer: ((value: unknown) => unknown) | null;
} {
  const method = `run_ade_action:${domain}.${action}`;
  const remote = remoteWorkDeviceScope(
    runtime,
    session,
    surfaceArgs,
    rules.codeSync.has(action) ? undefined : "none",
    { replacingApp: rules.replacingApp === true },
  );
  const requestedLaneId = asOptionalTrimmedString(surfaceArgs.laneId);
  if (requestedLaneId && requestedLaneId !== remote.laneId) {
    throw new JsonRpcError(
      JsonRpcErrorCode.policyDenied,
      `A chat on another machine uses the copy of its code here (lane ${remote.laneId}) as its lane; --lane ${requestedLaneId} was refused. `
        + "Leave out --lane.",
      { kind: "lane_bound", method, callerLaneId: remote.laneId, requestedLaneId },
    );
  }
  const extra = rules.extraAnswer ?? {};
  // Input actions answer nothing; the caller's machine still learns the lane.
  const answer = (value: unknown): unknown => {
    if (value == null) return { workCopy: { laneId: remote.laneId }, ...extra };
    const withCopy = remote.withWorkCopy(value);
    if (!isRecord(withCopy)) return withCopy;
    const missing = Object.entries(extra).filter(([key]) => !(key in withCopy));
    return missing.length ? { ...withCopy, ...Object.fromEntries(missing) } : withCopy;
  };
  const copyExists = remote.copyExists();
  if (rules.laneFree.has(action)) {
    return { args: remote.rest, laneId: copyExists ? remote.laneId : null, prepare: null, answer: copyExists ? answer : null };
  }
  const usesCopy = rules.copyMaking.has(action) || copyExists;
  return { args: remote.rest, laneId: remote.laneId, prepare: usesCopy ? remote.prepare : null, answer: usesCopy ? answer : null };
}

/**
 * An App Control launch's `cwd` from another machine is relative to the
 * caller's checkout (`withRemoteAppControlArgs`); here it is the same folder
 * in the chat's work copy. An absolute path names the caller's machine and is
 * refused, as is a folder outside the copy.
 */
function remoteWorkLaunchCwd(runtime: AdeRuntime, laneId: string, cwd: unknown): string | null {
  const relative = asOptionalTrimmedString(cwd);
  if (!relative) return null;
  if (path.isAbsolute(relative) || /^[a-zA-Z]:/.test(relative)) {
    throw new JsonRpcError(JsonRpcErrorCode.invalidParams, "--cwd from another machine must be a folder inside the checkout, relative to its top.");
  }
  const copyPath = findRemoteWorkCopyForLane(runtime.projectRoot, laneId)?.path;
  if (!copyPath) return null;
  const resolved = path.resolve(copyPath, relative);
  if (!isPathWithinAuthorizedRoot(copyPath, resolved)) {
    throw new JsonRpcError(JsonRpcErrorCode.invalidParams, `--cwd ${relative} is outside your code there.`);
  }
  return resolved;
}

/**
 * A shell for a chat on another machine, in its work copy here, owned by the
 * caller's foreign session id so only that chat can read, write or stop it.
 * Only the fields a terminal needs are taken from the caller; ownership,
 * lineage and launch come from here. With `exitWhenDone` the command runs in
 * this machine's shell once and the shell ends with its exit code.
 */
async function prepareRemoteWorkShell(
  runtime: AdeRuntime,
  session: SessionState,
  ptyArgs: Record<string, unknown>,
): Promise<{
  args: Record<string, unknown>;
  workCopy: { path: string; created: boolean; synced: boolean; laneId: string; keptFiles?: string[]; scratch?: true };
  done: () => void;
  /** A `--scratch` run's temporary folder, removed when its shell ends. */
  scratchDir: string | null;
}> {
  const primary = runtime.laneService.getPrimaryLane();
  if (!primary) {
    throw new JsonRpcError(JsonRpcErrorCode.invalidRequest, "This project has no primary lane here to run the command in.");
  }
  const remoteWork = ptyArgs.remoteWork as Record<string, unknown>;
  const command = typeof ptyArgs.startupCommand === "string" ? ptyArgs.startupCommand.trim() : "";
  // The command's argv when the caller had one (`-- npm test`): rendered here,
  // for this machine's shell.
  const argv = Array.isArray(remoteWork.argv)
    && remoteWork.argv.length > 0
    && remoteWork.argv.length <= 1_000
    && remoteWork.argv.every((part) => typeof part === "string")
    ? remoteWork.argv as string[]
    : null;
  let launch: Record<string, unknown> = command ? { startupCommand: command } : {};
  if (remoteWork.exitWhenDone === true && command) {
    let preferredShellPath: string | null = null;
    try {
      const settings = await runtime.ptyService.getShellSettings();
      preferredShellPath = settings.shells.find((shell) => shell.id === settings.defaultShellId)?.path ?? null;
    } catch (error) {
      runtime.logger.warn("remote_work.shell_settings_unread", { error: error instanceof Error ? error.message : String(error) });
    }
    const runOnce = remoteRunOnceShellLaunch(argv ? { argv } : { line: command }, preferredShellPath);
    // Refused before the copy is synced: Windows cannot start a command line
    // this long, and the spawn never says so (it hung the brain).
    const tooLong = process.platform === "win32" ? windowsCommandLineOverLimitMessage(runOnce.command, runOnce.args) : null;
    if (tooLong) throw new JsonRpcError(JsonRpcErrorCode.invalidParams, tooLong, { code: "command_too_long" });
    launch = { command: runOnce.command, args: runOnce.args, env: runOnce.env };
  }
  const cols = typeof ptyArgs.cols === "number" ? ptyArgs.cols : 120;
  const rows = typeof ptyArgs.rows === "number" ? ptyArgs.rows : 36;
  if (remoteWork.scratch === true) {
    // `--scratch`: one command that needs no code, in an empty folder under
    // ADE's home, with no work copy and no git; the folder goes when it ends.
    if (remoteWork.exitWhenDone !== true || !command) {
      throw new JsonRpcError(JsonRpcErrorCode.invalidParams, "--no-code runs one command: daex shell start --machine <name> --no-code -- <command>.");
    }
    const owner = workCopyOwner(session);
    const scratchDir = createRemoteWorkScratchDir(owner);
    return {
      args: {
        ...launch,
        title: asOptionalTrimmedString(ptyArgs.title) ?? command.slice(0, 120),
        cols,
        rows,
        laneId: primary.laneId,
        cwd: scratchDir,
        allowExternalCwd: true,
        chatSessionId: owner,
        toolType: "shell",
        tracked: true,
      },
      workCopy: { path: scratchDir, created: true, synced: false, laneId: remoteWorkLaneIdFor(owner), scratch: true },
      done: () => {},
      scratchDir,
    };
  }
  const { owner, laneId, prepared } = await prepareCallerWorkCopy(runtime, session, remoteWork);
  return {
    args: {
      ...launch,
      // The command names the shell where the chat's views list it.
      title: asOptionalTrimmedString(ptyArgs.title) ?? (command ? command.slice(0, 120) : "Shell for a chat on another machine"),
      cols,
      rows,
      laneId: primary.laneId,
      cwd: prepared.path,
      allowExternalCwd: true,
      chatSessionId: owner,
      toolType: "shell",
      tracked: true,
    },
    workCopy: {
      path: prepared.path,
      created: prepared.created,
      synced: prepared.synced,
      laneId,
      ...(prepared.keptFiles.length ? { keptFiles: prepared.keptFiles.slice(0, REMOTE_WORK_KEPT_FILES_SHOWN) } : {}),
    },
    done: prepared.done,
    scratchDir: null,
  };
}

/**
 * Remove a `--scratch` run's folder once its shell has ended: now when it
 * already has (or never started), else on its exit. Until then its terminal
 * counts as a scratch one, which never holds the chat's work copy.
 */
function removeScratchDirWhenShellEnds(runtime: AdeRuntime, scratchDir: string, terminalId: string | null): void {
  const remove = () => {
    if (terminalId) forgetRemoteWorkScratchTerminal(terminalId);
    removeRemoteWorkScratchDir(scratchDir, undefined, runtime.logger);
  };
  if (!terminalId) {
    remove();
    return;
  }
  noteRemoteWorkScratchTerminal(terminalId);
  const stop = runtime.ptyService.onExit((event) => {
    if (event.sessionId !== terminalId) return;
    stop();
    remove();
  });
  // A command that ended before the listener was added.
  if (!runtime.ptyService.hasLivePty(terminalId)) {
    stop();
    remove();
  }
}

const remoteCallerCaptureRegistries = new WeakMap<AdeRuntime, RemoteCallerCaptures>();
const remoteWorkFileRegistries = new WeakMap<AdeRuntime, RemoteWorkFiles>();

/** Open pushes into work copies (`ade files push --machine`), one set per project runtime. */
function remoteWorkFilesFor(runtime: AdeRuntime): RemoteWorkFiles {
  let files = remoteWorkFileRegistries.get(runtime);
  if (!files) {
    files = createRemoteWorkFiles({ projectRoot: runtime.projectRoot });
    remoteWorkFileRegistries.set(runtime, files);
  }
  return files;
}

/** The calling chat's existing work copy here, for a read; a missing one is said, never made. */
function existingCallerWorkCopyPath(runtime: AdeRuntime, owner: string): string {
  const copy = workCopiesFor(runtime).get(owner);
  if (!copy || !fs.existsSync(copy.path)) {
    throw new JsonRpcError(
      JsonRpcErrorCode.invalidParams,
      "This chat has no copy of its code on this machine yet. `daex shell start --machine <this machine>` or `daex files push --machine <this machine>` makes it.",
      { code: "copy_missing" },
    );
  }
  return copy.path;
}

function remoteCallerCapturesFor(runtime: AdeRuntime): RemoteCallerCaptures {
  let registry = remoteCallerCaptureRegistries.get(runtime);
  if (!registry) {
    registry = createRemoteCallerCaptures();
    remoteCallerCaptureRegistries.set(runtime, registry);
  }
  return registry;
}

/** Remember the file a capture action just wrote. Never fails the action. */
async function rememberCaptureActionResult(
  runtime: AdeRuntime,
  domain: string,
  action: string,
  result: unknown,
  session?: SessionState,
): Promise<void> {
  const capture = ADE_CAPTURE_ACTIONS.get(`${domain}.${action}`);
  if (!capture || !isRecord(result)) return;
  const filePaths = capture.paths(result)
    .map((value) => asOptionalTrimmedString(value))
    .filter((value): value is string => value != null);
  // Only the caller the action ran for may read these back: its own session.
  const foreignOwner = asOptionalTrimmedString(session?.identity.chatSessionId);
  const remoteOwner = foreignOwner && parseForeignCallerSessionId(foreignOwner) ? foreignOwner : null;
  for (const filePath of filePaths) {
    if (remoteOwner) remoteCallerCapturesFor(runtime).remember(filePath, remoteOwner);
    try {
      await captureRegistryFor(runtime).remember(filePath, capture.source);
    } catch (error) {
      // A missed entry only means a later ingest files the bytes as an attach.
      runtime.logger.warn("computer_use.capture_not_remembered", {
        action: `${domain}.${action}`,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
}

function validateComputerUseOwnerClaims(
  runtime: AdeRuntime,
  session: SessionState,
  toolArgs: Record<string, unknown>,
): void {
  if (isProjectWideProofMaintenanceAuthorized(session)) return;
  const authorized = resolveAuthorizedProofOwners(runtime, session);
  const assertAuthorized = (kind: string | null, id: string | null) => {
    if (!kind || !id) return;
    const normalizedKind = kind === "chat" ? "chat_session" : kind === "pr" ? "github_pr" : kind;
    // Publishing proof to an explicitly named PR or Linear issue is a
    // legitimate cross-surface operation. Local ownership must still come
    // from the authenticated session context.
    if (normalizedKind === "github_pr" || normalizedKind === "linear_issue") return;
    if (!authorized.some((owner) => owner.kind === normalizedKind && owner.id === id)) {
      throw new JsonRpcError(
        JsonRpcErrorCode.methodNotFound,
        "Proof owner claims must match the caller's authenticated chat, lane, or automation run.",
      );
    }
  };
  assertAuthorized(asOptionalTrimmedString(toolArgs.ownerKind), asOptionalTrimmedString(toolArgs.ownerId));
  assertAuthorized("lane", asOptionalTrimmedString(toolArgs.laneId));
  assertAuthorized("chat_session", asOptionalTrimmedString(toolArgs.chatSessionId));
  assertAuthorized("automation_run", asOptionalTrimmedString(toolArgs.automationRunId));
  for (const entry of Array.isArray(toolArgs.owners) ? toolArgs.owners : []) {
    const owner = safeObject(entry);
    assertAuthorized(asOptionalTrimmedString(owner.kind), asOptionalTrimmedString(owner.id));
  }
}

function artifactMatchesAuthorizedOwners(
  artifact: {
    laneId?: string | null;
    links?: Array<{ ownerKind?: string; ownerId?: string }>;
  } | null | undefined,
  owners: ComputerUseArtifactOwner[],
): boolean {
  return Boolean(
    owners.some((owner) => owner.kind === "lane" && owner.id === artifact?.laneId)
    || artifact?.links?.some((link) =>
      owners.some((owner) => owner.kind === link.ownerKind && owner.id === link.ownerId)),
  );
}

function listAuthorizedProofArtifactIds(
  runtime: AdeRuntime,
  owners: ComputerUseArtifactOwner[],
): Set<string> {
  const artifactIds = new Set<string>();
  for (const owner of owners) {
    for (const artifact of runtime.computerUseArtifactBrokerService.listArtifacts({
      ownerKind: owner.kind,
      ownerId: owner.id,
      limit: 2000,
    })) {
      artifactIds.add(artifact.id);
    }
  }
  return artifactIds;
}

function branchNameForPrTitle(ref: string | null | undefined): string {
  let value = (ref ?? "").trim();
  value = value.replace(/^refs\/heads\//, "");
  value = value.replace(/^refs\/remotes\//, "");
  value = value.replace(/^origin\//, "");
  return value;
}

async function defaultPrTitleForLane(runtime: AdeRuntime, laneId: string, baseBranch?: string | null): Promise<string> {
  const lanes = await runtime.laneService.list({ includeArchived: false, includeStatus: false }).catch(() => []);
  const sourceLane = lanes.find((lane) => lane.id === laneId) ?? null;
  const sourceName = asOptionalTrimmedString(sourceLane?.name) || laneId;
  const targetBranch = branchNameForPrTitle(baseBranch || runtime.laneService.getCompareBase(laneId));
  const targetLane = targetBranch
    ? lanes.find((lane) => lane.id !== laneId && branchNameForPrTitle(lane.branchRef) === targetBranch)
    : null;
  const targetName = asOptionalTrimmedString(targetLane?.name) || targetBranch || "target";
  return `${sourceName} -> ${targetName}`;
}

function buildAdeInlineGuidanceForLane(laneWorktreePath: string | null | undefined): string {
  return buildAdeCliInlineGuidance(adePromptAgentSkillRoots({ cwd: laneWorktreePath ?? undefined }));
}

function resolveRunContextLaneId(_runtime: AdeRuntime, _callerCtx: CallerContext): string | null {
  return null;
}

function resolveRequestedOrSessionLaneId(
  runtime: AdeRuntime,
  session: SessionState,
  toolArgs: Record<string, unknown>,
): string | null {
  return extractLaneId(toolArgs) ?? resolveChatSessionLaneId(runtime, session);
}

function requireLaneIdForTool(
  runtime: AdeRuntime,
  session: SessionState,
  toolArgs: Record<string, unknown>,
  toolName: string,
): string {
  const laneId = resolveRequestedOrSessionLaneId(runtime, session, toolArgs)?.trim() ?? "";
  if (!laneId) {
    throw new JsonRpcError(
      JsonRpcErrorCode.invalidParams,
      `${toolName} requires laneId unless the caller is already bound to a chat session lane.`,
    );
  }
  return laneId;
}

function isTerminalSessionSummaryLike(value: unknown): value is TerminalSessionSummary {
  if (!isRecord(value)) return false;
  return Boolean(asOptionalTrimmedString(value.id) && asOptionalTrimmedString(value.laneId));
}

/**
 * A caller tried to reach past its own session's scope.
 *
 * These denials are NOT missing capabilities: the action exists and the host
 * implements it — the caller is simply session-bound and may only aim it at
 * itself. They used to be reported as `methodNotFound` / "Unsupported <x>
 * method", which is indistinguishable from an old host that lacks the method,
 * with two real consequences:
 *
 *  - Agents read it as "this runtime can't do that" and reported the capability
 *    as unavailable instead of correcting the target session.
 *  - Clients silently degraded: `adeApi` matches "Unsupported chat method: …"
 *    as a compatibility signal and falls back to a legacy path, so a permission
 *    error quietly took a code path meant for version skew.
 *
 * So scope denials use the policy-denied code, stable structured data, and a
 * message that names the boundary and the way through it. Genuine unsupported-
 * method errors keep the old wording, which is what the legacy-host fallbacks
 * match on — do not reuse it here.
 */
function scopeAccessDenied(
  scopeDescription: string,
  method: string,
  detail?: {
    callerChatSessionId?: string | null;
    requestedSessionId?: string | null;
    alternativeAction?: string | null;
    /** A sentence naming the way through, when the boundary alone does not. */
    nextStep?: string | null;
  },
): never {
  const caller = asOptionalTrimmedString(detail?.callerChatSessionId);
  const requested = asOptionalTrimmedString(detail?.requestedSessionId);
  const alternativeAction = asOptionalTrimmedString(detail?.alternativeAction);
  const nextStep = asOptionalTrimmedString(detail?.nextStep);
  const parts = [`${method} is not permitted for this caller: ${scopeDescription}.`];
  if (caller && requested) {
    parts.push(`Caller session is ${caller}; requested session was ${requested}.`);
  } else if (caller) {
    parts.push(`Caller session is ${caller}.`);
  } else if (requested) {
    parts.push(`Requested session was ${requested}.`);
  }
  if (alternativeAction) {
    parts.push(`To message another session, use ${alternativeAction}.`);
  }
  if (nextStep) parts.push(nextStep);
  throw new JsonRpcError(JsonRpcErrorCode.policyDenied, parts.join(" "), {
    kind: "session_scope_denied",
    method,
    callerSessionId: caller,
    requestedSessionId: requested,
    alternativeAction,
  });
}

function ptyAccessDenied(method: string, session?: SessionState): never {
  const callerChatSessionId = session?.identity.chatSessionId ?? null;
  // A chat on another machine has no lane here (lanes record no creator, so
  // one it made with `ade lanes create --machine` is not its own either). Its
  // terminals here run in its work copy, or belong to a chat started there.
  const foreignCaller = parseForeignCallerSessionId(callerChatSessionId);
  scopeAccessDenied("PTY access is limited to the caller's own terminal session and lane", method, {
    callerChatSessionId,
    nextStep: foreignCaller
      ? "A caller on another machine owns no lane here, including a lane it created. "
        + "Run `daex shell start --machine <this machine>` without --lane to use your code there, "
        + "or start a chat in that lane with `daex chat create --machine <this machine> --lane <lane> --provider <p> --model <id>` and open the terminal from it."
      : null,
  });
}

function chatAccessDenied(
  method: string,
  detail?: { callerChatSessionId?: string | null; requestedSessionId?: string | null },
): never {
  scopeAccessDenied("chat access is limited to the caller's own chat session", method, {
    ...detail,
    // The one chat action that is deliberately unscoped, so a denied caller has
    // a real next step rather than concluding cross-session work is impossible.
    alternativeAction: "chat.messageSession",
  });
}

function builtInBrowserAccessDenied(method: string): never {
  scopeAccessDenied("built-in browser access is limited to the caller's own session", method);
}

function externalSessionsAccessDenied(method: string): never {
  throw new JsonRpcError(JsonRpcErrorCode.methodNotFound, `Unsupported external sessions method: ${method}`);
}

function listPtySessionsForAuthorization(runtime: AdeRuntime): TerminalSessionSummary[] {
  try {
    const rows = runtime.ptyService.list({});
    return Array.isArray(rows) ? rows.filter(isTerminalSessionSummaryLike) : [];
  } catch {
    return [];
  }
}

function getPtySessionForAuthorization(runtime: AdeRuntime, sessionId: string | null): TerminalSessionSummary | null {
  if (!sessionId) return null;
  try {
    const session = runtime.sessionService.get(sessionId);
    return isTerminalSessionSummaryLike(session) ? session : null;
  } catch {
    return null;
  }
}

function findPtySessionByPtyId(runtime: AdeRuntime, ptyId: string | null): TerminalSessionSummary | null {
  if (!ptyId) return null;
  return listPtySessionsForAuthorization(runtime).find((session) => session.ptyId === ptyId) ?? null;
}

function authorizedPtyLaneIds(runtime: AdeRuntime, session: SessionState): Set<string> {
  const laneIds = new Set<string>();
  const chatLaneId = resolveChatSessionLaneId(runtime, session);
  if (chatLaneId) laneIds.add(chatLaneId);
  const runLaneId = resolveRunContextLaneId(runtime, resolveCallerContext(session));
  if (runLaneId) laneIds.add(runLaneId);
  return laneIds;
}

function isPtySessionAuthorized(runtime: AdeRuntime, session: SessionState, target: TerminalSessionSummary): boolean {
  if (callerHasRoleAtLeast(session.identity.role, "cto")) return true;
  const targetSessionId = asOptionalTrimmedString(target.id);
  const targetLaneId = asOptionalTrimmedString(target.laneId);
  const targetChatSessionId = asOptionalTrimmedString(target.chatSessionId);
  const callerChatSessionId = asOptionalTrimmedString(session.identity.chatSessionId);
  if (
    callerChatSessionId
    && (callerChatSessionId === targetSessionId || callerChatSessionId === targetChatSessionId)
  ) {
    return true;
  }
  // A CLI session the caller launched (it may run in another lane) is the
  // caller's to list, read and stop, like its own.
  if (
    callerChatSessionId
    && (
      asOptionalTrimmedString(target.orchestrationParentSessionId) === callerChatSessionId
      || asOptionalTrimmedString(target.launchedBySessionId) === callerChatSessionId
    )
  ) {
    return true;
  }
  // A shell a chat on another machine started in its work copy here runs in
  // the primary lane but belongs to that chat alone, not to the lane.
  if (parseForeignCallerSessionId(targetChatSessionId)) return false;
  return Boolean(targetLaneId && authorizedPtyLaneIds(runtime, session).has(targetLaneId));
}

function ensurePtyCreateAuthorized(
  runtime: AdeRuntime,
  session: SessionState,
  method: string,
  ptyArgs: Record<string, unknown>,
): void {
  if (callerHasRoleAtLeast(session.identity.role, "cto")) return;
  const laneId = asOptionalTrimmedString(ptyArgs.laneId);
  const requestedChatSessionId = asOptionalTrimmedString(ptyArgs.chatSessionId);
  const callerChatSessionId = asOptionalTrimmedString(session.identity.chatSessionId);
  if (requestedChatSessionId && requestedChatSessionId !== callerChatSessionId) {
    ptyAccessDenied(method, session);
  }
  if (!laneId || !authorizedPtyLaneIds(runtime, session).has(laneId)) {
    ptyAccessDenied(method, session);
  }
}

function ensurePtyTargetAuthorized(
  runtime: AdeRuntime,
  session: SessionState,
  method: string,
  ptyArgs: Record<string, unknown>,
): void {
  if (callerHasRoleAtLeast(session.identity.role, "cto")) return;
  const ptyId = asOptionalTrimmedString(ptyArgs.ptyId);
  const sessionId = asOptionalTrimmedString(ptyArgs.sessionId);
  // Every id the caller names must be one it may use: services resolve the
  // two in different orders, so authorizing only the first would let an
  // allowed pty id carry someone else's terminal id.
  const targets = [
    ...(ptyId ? [findPtySessionByPtyId(runtime, ptyId)] : []),
    ...(sessionId ? [getPtySessionForAuthorization(runtime, sessionId)] : []),
  ];
  if (targets.length === 0 || targets.some((target) => !target || !isPtySessionAuthorized(runtime, session, target))) {
    ptyAccessDenied(method, session);
  }
}

function listAuthorizedPtySessions(
  runtime: AdeRuntime,
  session: SessionState,
  method: string,
  ptyArgs: Record<string, unknown>,
): TerminalSessionSummary[] {
  if (callerHasRoleAtLeast(session.identity.role, "cto")) {
    return runtime.ptyService.list(ptyArgs as Parameters<typeof runtime.ptyService.list>[0]);
  }

  const callerChatSessionId = asOptionalTrimmedString(session.identity.chatSessionId);
  const laneIds = authorizedPtyLaneIds(runtime, session);
  const requestedLaneId = extractLaneId(ptyArgs);
  if (requestedLaneId && !laneIds.has(requestedLaneId)) {
    ptyAccessDenied(method, session);
  }
  if (!callerChatSessionId && !laneIds.size) {
    ptyAccessDenied(method, session);
  }

  const scopedArgs = { ...ptyArgs };
  if (!requestedLaneId && laneIds.size === 1) {
    scopedArgs.laneId = [...laneIds][0];
  }
  return runtime.ptyService
    .list(scopedArgs as Parameters<typeof runtime.ptyService.list>[0])
    .filter((target) => isPtySessionAuthorized(runtime, session, target));
}

function requireObjectArgsForScopedAdeAction(
  domain: string,
  action: string,
  argsList: unknown[] | null,
  hasScalarArg: boolean,
  rawObjectArgs: Record<string, unknown>,
): Record<string, unknown> {
  if (argsList || hasScalarArg) {
    ptyAccessDenied(`run_ade_action:${domain}.${action}`);
  }
  return rawObjectArgs;
}

function authorizePtyAdeActionInvocation(
  runtime: AdeRuntime,
  session: SessionState,
  action: string,
  ptyArgs: Record<string, unknown>,
): void {
  const method = `run_ade_action:pty.${action}`;
  switch (action) {
    case "create":
      ensurePtyCreateAuthorized(runtime, session, method, ptyArgs);
      return;
    case "sendToSession":
    case "resumeSession":
    case "write":
    case "resize":
    case "dispose":
      ensurePtyTargetAuthorized(runtime, session, method, ptyArgs);
      return;
    default:
      ptyAccessDenied(method, session);
  }
}

function scopeTerminalChatArgs(
  runtime: AdeRuntime,
  session: SessionState,
  method: string,
  terminalArgs: Record<string, unknown>,
): Record<string, unknown> {
  const scopedArgs = { ...terminalArgs };
  const callerChatSessionId = asOptionalTrimmedString(session.identity.chatSessionId);
  const requestedChatSessionId = asOptionalTrimmedString(scopedArgs.chatSessionId);
  const requestedLaneId = extractLaneId(scopedArgs);
  if (requestedChatSessionId && requestedChatSessionId !== callerChatSessionId) {
    ptyAccessDenied(method, session);
  }
  if (requestedLaneId && !authorizedPtyLaneIds(runtime, session).has(requestedLaneId)) {
    ptyAccessDenied(method, session);
  }
  if (!requestedChatSessionId && callerChatSessionId) {
    scopedArgs.chatSessionId = callerChatSessionId;
  } else if (!requestedChatSessionId) {
    ptyAccessDenied(method, session);
  }
  return scopedArgs;
}

function scopeTerminalListArgs(
  runtime: AdeRuntime,
  session: SessionState,
  method: string,
  terminalArgs: Record<string, unknown>,
): Record<string, unknown> {
  // Any caller may list any lane's or chat's terminals. With nothing asked
  // for, the list stays the caller's own (its chat, or its one lane).
  const scopedArgs = { ...terminalArgs };
  const callerChatSessionId = asOptionalTrimmedString(session.identity.chatSessionId);
  const requestedChatSessionId = asOptionalTrimmedString(scopedArgs.chatSessionId);
  const requestedLaneId = extractLaneId(scopedArgs);
  if (requestedChatSessionId || requestedLaneId) return scopedArgs;
  if (callerChatSessionId) {
    scopedArgs.chatSessionId = callerChatSessionId;
    return scopedArgs;
  }
  const laneIds = authorizedPtyLaneIds(runtime, session);
  if (laneIds.size === 1) {
    scopedArgs.laneId = [...laneIds][0];
    return scopedArgs;
  }
  ptyAccessDenied(method, session);
}

/**
 * `terminal.preview` as an agent gets it: the screen as text. The snapshot's
 * `visibleRows` is a styled cell per column (about 18 KB a row, over 1 MB for
 * a 228x58 screen), which only the desktop's tile painter reads; desktop,
 * phone and web clients call as the person and keep it.
 */
function agentTerminalPreview(value: unknown): unknown {
  if (!isRecord(value) || !isRecord(value.snapshot) || !Array.isArray(value.snapshot.visibleRows)) return value;
  const { visibleRows, screenSerialized: _screenSerialized, ...snapshot } = value.snapshot;
  const lines = visibleRows.map((row) => (isRecord(row) && typeof row.text === "string" ? row.text.replace(/\s+$/u, "") : ""));
  while (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
  return { ...value, snapshot: { ...snapshot, screenText: lines.join("\n") } };
}

/**
 * `terminal.read` / `terminal.preview`: any caller reads any terminal (by id,
 * pty or chat). With no target it reads the caller's own chat's terminal.
 */
function scopeTerminalReadArgs(
  session: SessionState,
  method: string,
  terminalArgs: Record<string, unknown>,
): Record<string, unknown> {
  const scopedArgs = { ...terminalArgs };
  if (
    asOptionalTrimmedString(scopedArgs.terminalId)
    || asOptionalTrimmedString(scopedArgs.ptyId)
    || asOptionalTrimmedString(scopedArgs.chatSessionId)
  ) return scopedArgs;
  const callerChatSessionId = asOptionalTrimmedString(session.identity.chatSessionId);
  if (!callerChatSessionId) ptyAccessDenied(method, session);
  return { ...scopedArgs, chatSessionId: callerChatSessionId };
}

function scopeTerminalTargetArgs(
  runtime: AdeRuntime,
  session: SessionState,
  method: string,
  terminalArgs: Record<string, unknown>,
): Record<string, unknown> {
  const scopedArgs = { ...terminalArgs };
  const callerChatSessionId = asOptionalTrimmedString(session.identity.chatSessionId);
  const requestedChatSessionId = asOptionalTrimmedString(scopedArgs.chatSessionId);
  const terminalId = asOptionalTrimmedString(scopedArgs.terminalId);
  const ptyId = asOptionalTrimmedString(scopedArgs.ptyId);

  if (requestedChatSessionId && requestedChatSessionId !== callerChatSessionId) {
    ptyAccessDenied(method, session);
  }
  if (!requestedChatSessionId && !terminalId && !ptyId && callerChatSessionId) {
    scopedArgs.chatSessionId = callerChatSessionId;
  }
  if (terminalId || ptyId) {
    ensurePtyTargetAuthorized(runtime, session, method, {
      ...(terminalId ? { sessionId: terminalId } : {}),
      ...(ptyId ? { ptyId } : {}),
    });
    return scopedArgs;
  }
  if (asOptionalTrimmedString(scopedArgs.chatSessionId) !== callerChatSessionId || !callerChatSessionId) {
    ptyAccessDenied(method, session);
  }
  return scopedArgs;
}

/**
 * A watch wakes the chat that armed it, so an agent arms one only for its own
 * chat, on a terminal it may already read, or (with `command`) in a lane it
 * may open terminals in.
 */
function scopeTerminalWatchArgs(
  runtime: AdeRuntime,
  session: SessionState,
  method: string,
  terminalArgs: Record<string, unknown>,
): Record<string, unknown> {
  // Watching is reading: any terminal may be the target. The watch itself
  // belongs to the caller's chat (scopeTerminalChatArgs pins that).
  const scopedArgs = scopeTerminalChatArgs(runtime, session, method, terminalArgs);
  // An agent's own watch is armed by the agent, whatever it claims.
  return { ...scopedArgs, armedBy: "agent" };
}

function scopeTerminalAdeActionArgs(
  runtime: AdeRuntime,
  session: SessionState,
  action: string,
  terminalArgs: Record<string, unknown>,
): Record<string, unknown> {
  const method = `run_ade_action:terminal.${action}`;
  switch (action) {
    case "list":
      return scopeTerminalListArgs(runtime, session, method, terminalArgs);
    case "activeForChat":
    case "reattachChatCli":
      return scopeTerminalChatArgs(runtime, session, method, terminalArgs);
    case "read":
    case "preview":
      return scopeTerminalReadArgs(session, method, terminalArgs);
    case "write":
    case "resize":
    case "signal":
      return scopeTerminalTargetArgs(runtime, session, method, terminalArgs);
    case "watch":
      return scopeTerminalWatchArgs(runtime, session, method, terminalArgs);
    case "unwatch":
    case "listWatches":
      // Only the caller's own chat's watches: a watch id or terminal narrows
      // within it, never past it.
      return scopeTerminalChatArgs(runtime, session, method, terminalArgs);
    default:
      ptyAccessDenied(method, session);
  }
}

/**
 * Who may run a move action on which chat, and what a move start carries.
 * A chat-bound agent may act on itself or a descendant it started. A single
 * move may request approval for another chat; a batch with any unrelated
 * chat waits for one approval on the requesting chat. Batch and approval
 * context, and who asked, are never taken from the caller's arguments: the
 * caller's identity decides them (see `CROSS_MACHINE_CALLER_FIELDS`).
 */
function scopeCrossMachineMoveArgs(
  runtime: AdeRuntime,
  session: SessionState,
  action: string,
  rawArgs: Record<string, unknown>,
  caller: { callerIsPerson: boolean; boundChatSessionId: string | null },
): Record<string, unknown> {
  const { callerIsPerson, boundChatSessionId } = caller;
  const requestedSourceSessionId = asOptionalTrimmedString(rawArgs.sourceSessionId);
  // The relation walk stops at 32 links and on any cycle.
  const parentSessionIdFor = (sessionId: string) => directParentSessionId(runtime, sessionId);
  const relationTo = (sessionId: string | null | undefined) =>
    crossMachineMoveRelation(boundChatSessionId, sessionId, parentSessionIdFor);

  if (action === "startCrossMachineBatchMove") {
    const startArgs = withoutCrossMachineCallerFields(rawArgs);
    if (callerIsPerson) return { ...startArgs, requestedBy: "user" };
    if (!boundChatSessionId) {
      throw new JsonRpcError(
        JsonRpcErrorCode.invalidParams,
        "chat.startCrossMachineBatchMove needs a chat-bound agent so the person can review the batch in its caller chat.",
      );
    }
    ensureCrossMachineMoveAskAllowed(boundChatSessionId);
    // A batch that reaches beyond the caller's own tree asks the person,
    // so it also spends the global ask budget every agent shares.
    const namedSessionIds = Array.isArray(startArgs.sessionIds)
      ? startArgs.sessionIds.filter((id): id is string => typeof id === "string")
      : [];
    if (startArgs.allWorkOnThisMachine === true || namedSessionIds.some((id) => relationTo(id.trim()) === "other")) {
      ensureAskUserAllowed(session);
    }
    return { ...startArgs, requestedBy: "agent", requestingSessionId: boundChatSessionId };
  }

  if (
    action === "getCrossMachineBatchMove"
    || action === "retryCrossMachineBatchMove"
    || action === "crossMachineBatchSourceChanged"
  ) {
    const batchId = asOptionalTrimmedString(rawArgs.batchId);
    if (!batchId) {
      throw new JsonRpcError(JsonRpcErrorCode.invalidParams, `chat.${action} requires batchId.`);
    }
    const batch = runtime.agentChatService?.getCrossMachineBatchMove({ batchId }) ?? null;
    if (!callerIsPerson && batch) {
      const chatItems = batch.items.filter((item) => item.kind === "chat");
      const requestedByCaller = batch.requestedBy === "agent"
        && Boolean(boundChatSessionId)
        && batch.requestingSessionId === boundChatSessionId;
      const allChatsInCallerTree = chatItems.length > 0
        && chatItems.every((item) => relationTo(item.sourceSessionId) !== "other");
      if (batch.requestedBy !== "agent" || (!requestedByCaller && !allChatsInCallerTree)) {
        chatAccessDenied(`run_ade_action:chat.${action}`, {
          callerChatSessionId: boundChatSessionId,
        });
      }
    }
    return { batchId };
  }

  const requestedFor = relationTo(requestedSourceSessionId);
  if (
    !callerIsPerson
    && boundChatSessionId
    && requestedFor === "other"
    && action !== "startCrossMachineHandoff"
  ) {
    chatAccessDenied(`run_ade_action:chat.${action}`, {
      callerChatSessionId: boundChatSessionId,
      requestedSessionId: requestedSourceSessionId,
    });
  }
  if (action !== "startCrossMachineHandoff") return rawArgs;
  // Who asked and which chat they asked to move are trusted host facts,
  // never caller-provided claims. The orchestrator applies the source
  // chat's permission level and sends unrelated-chat requests to approval.
  const startArgs = withoutCrossMachineCallerFields(rawArgs);
  if (callerIsPerson) return { ...startArgs, requestedBy: "user" };
  if (!requestedSourceSessionId) {
    throw new JsonRpcError(JsonRpcErrorCode.invalidParams, "chat.startCrossMachineHandoff requires sourceSessionId.");
  }
  // The request budget and deny cooldown are scoped to the chat being
  // moved, so one chat cannot spend another chat's approval budget.
  ensureCrossMachineMoveAskAllowed(requestedSourceSessionId);
  // A move of an unrelated chat puts an approval card in front of the
  // person, so it also spends the global ask budget. Its own chat or
  // a descendant asks nobody and needs only the per-chat limit.
  if (requestedFor === "other") ensureAskUserAllowed(session);
  return {
    ...startArgs,
    requestedBy: "agent",
    requestedFor,
    requestedBySessionId: boundChatSessionId,
    requestedByTitle: crossMachineRequesterTitle(runtime, session, boundChatSessionId),
  };
}

/** How an agent's move request names its requester on the person's approval card. */
function crossMachineRequesterTitle(
  runtime: AdeRuntime,
  session: SessionState,
  boundChatSessionId: string | null,
): string | null {
  if (boundChatSessionId) {
    return asOptionalTrimmedString(runtime.sessionService.get(boundChatSessionId)?.title)
      ?? `Agent chat ${boundChatSessionId}`;
  }
  if (session.identity.runId) return `Agent run ${session.identity.runId}`;
  const callerId = asOptionalTrimmedString(session.identity.callerId);
  return callerId ? `Agent process ${callerId}` : null;
}

/**
 * The actions that raise a card in a chat (the private secret card, the
 * connect card, the MCP server cards), each with the command that raises it,
 * for the "needs a chat" error.
 */
const REQUEST_CARD_COMMAND: Readonly<Record<string, string>> = {
  "project_secret.request": "daex secrets request",
  "integration_connect.request": "daex integrations connect",
  "mcp_registry.request": "daex mcp servers add",
  "mcp_registry.remove": "daex mcp servers remove",
  "passwords.requestLogin": "daex browser signin",
};

/** The ADE Cloud iPhone's actions that run (and so spend) its minutes: the phone checks who is asking (`cloudPhoneAgentGuard`). */
const CLOUD_PHONE_SPEND_ACTIONS: ReadonlySet<string> = new Set(CLOUD_PHONE_SPEND_ACTION_NAMES);

/**
 * Cloud iPhone actions that spend no credits but read the calling chat: what
 * its phones used (`getStatus`, `stop`), and plan mode's refusal of a build
 * (`build`). Stamped with the caller's chat, never taken from the arguments,
 * with no person-or-agent decision.
 */
const CLOUD_PHONE_CHAT_ACTIONS: ReadonlySet<string> = new Set(["getStatus", "stop", "build"]);

/**
 * Domains whose calls can take or let go of a tool a session holds (a device
 * lease, the screen's input lease): after each one this project's tool-use
 * record checks which rows' holds moved. The cloud iPhone is the machine's,
 * so its calls tell every open project (`noteCloudPhoneHolderMayHaveMoved`).
 */
const SESSION_TOOL_HOLD_DOMAINS: ReadonlySet<string> = new Set(["ios_simulator", "android_emulator", "mac_desktop"]);

/**
 * The `cloud` actions that spend money or delete something. The RPC server
 * stamps who is asking on them (see runTool), and each asks for approval
 * unless a person's own client is asking.
 */
const CLOUD_APPROVED_ACTIONS = new Set([
  ...CLOUD_SELF_APPROVED_ACTIONS,
  "lane_launch_cancel",
  // Grows this computer's disk, up to its size's maximum (Pricing v2: no plan disk).
  "grow_disk",
  // The card goes to the stamped chat, never one the caller names.
  "tier_request",
  // A Sponsored pick goes to the stamped chat too; an unwatched caller gets none.
  "recommend",
  // A launch's approval link and starting chat go only to who started it.
  "lane_launch_status",
]);

/**
 * In-process only: maps a `createCtoActionCaller` request object to the
 * calling scout/CTO chat session id so account-wide cloud approval gates can
 * match saved scout always-allow rules and post a single card in that chat.
 * Never reachable from JSON-RPC wire callers.
 */
const TRUSTED_CTO_CHAT_SESSION_BY_REQUEST = new WeakMap<JsonRpcRequest, string>();

/**
 * The move actions that name a source chat (`sourceSessionId`). A chat-bound
 * agent may aim them at its own chat or descendants; a start for another chat
 * is allowed through only as an approval request. See runTool. Approval is
 * user-only (ADE_ACTION_USER_ONLY), so it is not here.
 */
const CROSS_MACHINE_MOVE_ACTIONS = new Set([
  "startCrossMachineHandoff",
  "cancelCrossMachineHandoff",
  "retryCrossMachineHandoff",
  "acknowledgeCrossMachineHandoff",
  "previewCrossMachineHandoff",
  "getCrossMachineHandoffOptions",
  "startCrossMachineBatchMove",
  "getCrossMachineBatchMove",
  "crossMachineBatchSourceChanged",
  "retryCrossMachineBatchMove",
]);

/**
 * Chat actions that name a target chat, by who a session-bound agent may aim
 * them at. Both kinds refuse an unbound external caller (except `sendMessage`),
 * and an omitted target means the caller's own chat.
 *
 * - `mesh`: any chat. ADE is a mesh: any agent may read, stop, steer or
 *   restart any chat, whoever started it; lineage only decides who gets a
 *   chat's completion report, never who may act on it. Agents are told to act
 *   on another chat only when the user asks.
 * - `self`: the caller's own chat only. These report the caller's own state
 *   (note, ask, activity), spend money on a chat (usage-limit resume, account
 *   switch), queue or cancel prompts that arrive as if the user acted
 *   (`sendMessage`, scheduled work), or rewrite lineage.
 *
 * `settleSelfSession` / `unsettleSelfSession` used to be `self` here. Both were
 * removed in 2026-07: "is this work finished" is a judgment agents are
 * unreliable at, so the surviving settle writers are all CTO-only and refuse a
 * session-bound agent outright.
 */
const CHAT_ACTION_SCOPE = new Map<string, "mesh" | "self">([
  ["getChatEventHistory", "mesh"],
  ["getChatEventHistoryPage", "mesh"],
  ["listScheduledWork", "mesh"],
  ["getScheduledWorkState", "mesh"],

  ["interrupt", "mesh"],
  ["interruptWithQueueMode", "mesh"],
  ["stopTask", "mesh"],
  ["messageSubagent", "mesh"],
  ["controlSubagent", "mesh"],
  // Tears down the target's runtime after its turn (or at once with stopFirst).
  ["restartSession", "mesh"],
  ["holdBackgroundWork", "mesh"],
  ["restoreCancelledQueue", "mesh"],
  ["sendMessage", "self"],
  ["createScheduledWork", "self"],
  // Cancelling or pausing another chat's schedule could dismiss its
  // usage-limit auto-resume (parking it until a person acts), and the target's
  // transcript records the cancel as the user's.
  ["cancelScheduledWork", "self"],
  ["setScheduledWorkPaused", "self"],
  ["setScheduledWorkItemPaused", "self"],
  ["runScheduledWorkNow", "self"],
  // Spends a real turn on the target; a bound agent could otherwise force any
  // usage-limited chat on the machine to burn its retry.
  ["resumeUsageLimitNow", "self"],
  // Spends a turn on a different login.
  ["continueUsageLimitOnAlternate", "self"],
  // Changes which login pays for a chat's next turn.
  ["switchAccount", "self"],
  // A chat's fallback chain. An agent sets its own (the default target) or,
  // when the user asks, another chat's, as it may change any chat's model.
  ["getFallbackChain", "mesh"],
  ["setFallbackChain", "mesh"],
  ["requestSessionAttention", "self"],
  ["clearAsk", "self"],
  // `ade devices use|current`: a chat picks and reads its own device sources.
  ["getDeviceSources", "self"],
  ["setDeviceSource", "self"],
  ["setSessionActivity", "self"],
  // A CLI's hook reports its own turn; another session's would be a forged status.
  ["reportCliTurnSignal", "self"],
  ["setSessionStatusNote", "self"],
  ["setSpawnKind", "self"],
  ["dismissSubagentTakeoverPrompt", "self"],
]);

const SCOPED_CHAT_ACTIONS: ReadonlySet<string> = new Set(CHAT_ACTION_SCOPE.keys());

/**
 * Chat actions whose caller the runtime stamps as `runtimeActor`: everything
 * an agent can use to create a chat, change its permissions, or start a CLI
 * agent. `startLaunch` carries its create fields under `chat.create`.
 */
const RUNTIME_ACTOR_CHAT_ACTIONS = new Set([
  "respondToInput",
  "createSession",
  "updateSession",
  "handoffSession",
  "startSideChat",
  "launchHeadless",
  "startLaunch",
  // Carries its create fields under `create`.
  "createSessionAndSend",
  "launchCli",
  // The Codex goal RPCs record whether a person or the harness mutated the
  // goal, and `ade chat goal` reaches the same method the chat's goal controls
  // use. Without the actor an agent's call would be indistinguishable from the
  // user's and would claim their authorization.
  "setCodexGoal",
  "setCodexGoalStatus",
  "clearCodexGoal",
  "setGoal",
  "editGoal",
  "pauseGoal",
  "resumeGoal",
  "clearGoal",
  // A fallback step is a model switch the chain makes later on its own, so
  // an agent's chain is held to the ceiling its own model change would be.
  "setFallbackChain",
]);

/**
 * `args` with the runtime's `actor` in place of anything the caller sent:
 * top-level for most actions, under `chat.create` for `startLaunch`. A null
 * actor (one of the user's own clients) removes any caller-sent value.
 */
function stampChatRuntimeActor(
  action: string,
  args: Record<string, unknown>,
  actor: { kind: "cto" } | { kind: "agent"; chatSessionId: string | null } | null,
): Record<string, unknown> {
  const stamp = (target: Record<string, unknown>): Record<string, unknown> => {
    const { runtimeActor: _callerValue, ...rest } = target;
    return actor ? { ...rest, runtimeActor: actor } : rest;
  };
  if (action === "createSessionAndSend") {
    return isRecord(args.create) ? { ...args, create: stamp(args.create) } : args;
  }
  if (action !== "startLaunch") return stamp(args);
  const chat = isRecord(args.chat) ? args.chat : null;
  const create = chat && isRecord(chat.create) ? chat.create : null;
  return chat && create ? { ...args, chat: { ...chat, create: stamp(create) } } : args;
}

function chatUpdateSessionMutatesSpawnKind(chatArgs: Record<string, unknown>): boolean {
  return chatArgs.spawnKind === "subagent"
    || chatArgs.spawnKind === "peer"
    || chatArgs.subagentTakeoverPromptShown === true;
}

/**
 * `chat.armWait` arguments without the caller's own provenance. The `ade`
 * CLI with no chat binding (read only runs as an unbound agent, full access as
 * the chatless operator) keeps only the ADE MCP app label: it may already put
 * any metadata on a direct send, and the label is what makes a delayed send
 * from a connected app say which app sent it.
 */
function armWaitArgsWithoutCallerProvenance(
  session: SessionState,
  chatArgs: Record<string, unknown>,
): Record<string, unknown> {
  const { sendMetadata: callerMetadata, ...waitArgs } = chatArgs;
  if (!isUnboundAdeCliCaller(session) && !isTrustedChatlessAdeCliCaller(session)) return waitArgs;
  const remoteMcp = isRecord(callerMetadata) ? callerMetadata.remoteMcp : undefined;
  return isRecord(remoteMcp) ? { ...waitArgs, sendMetadata: { remoteMcp } } : waitArgs;
}

function scopeChatAdeActionArgs(
  runtime: AdeRuntime,
  session: SessionState,
  action: string,
  chatArgs: Record<string, unknown>,
  domain: "chat" | "session" = "chat",
): Record<string, unknown> {
  const method = `run_ade_action:${domain}.${action}`;
  if (action === "armWait") {
    // Provenance on the prompt a send wait delivers is the host's to derive,
    // never a caller's to assert.
    if (isUnboundAdeCliCaller(session)) return armWaitArgsWithoutCallerProvenance(session, chatArgs);
    const { sendMetadata: _callerProvenance, ...waitArgs } = chatArgs;
    const callerChatSessionId = asOptionalTrimmedString(session.identity.chatSessionId);
    const sendTo = asOptionalTrimmedString(waitArgs.sendToSessionId);
    if (sendTo) {
      // A send wait ("start B after A") wakes nobody; its prompt reaches B
      // marked as from this agent, exactly as a direct send would be.
      const derived = withTrustedAgentProvenance(runtime, session, { sessionId: sendTo }).metadata;
      return {
        ...waitArgs,
        callerSessionId: callerChatSessionId ?? null,
        ...(isRecord(derived) ? { sendMetadata: derived } : {}),
      };
    }
    // A wake wait wakes `callerSessionId` when it fires: a bound agent may only
    // ask to be woken itself.
    const requestedCaller = asOptionalTrimmedString(waitArgs.callerSessionId);
    if (!callerChatSessionId || (requestedCaller && requestedCaller !== callerChatSessionId)) {
      chatAccessDenied(method, { callerChatSessionId, requestedSessionId: requestedCaller });
    }
    return { ...waitArgs, callerSessionId: callerChatSessionId };
  }
  if (action === "setParent") {
    if (isUnboundAdeCliCaller(session)) return chatArgs;
    // A bound agent may move its own chat. On another chat it may only adopt
    // it or release it, and the service decides which chats qualify from the
    // actor stamped here.
    const callerChatSessionId = asOptionalTrimmedString(session.identity.chatSessionId);
    const requestedSessionId = asOptionalTrimmedString(chatArgs.sessionId) ?? callerChatSessionId;
    const requestedParentId = asOptionalTrimmedString(chatArgs.parentSessionId);
    const { actingAgentSessionId: _callerSent, ...parentArgs } = chatArgs;
    if (!callerChatSessionId || !requestedSessionId) chatAccessDenied(method, { callerChatSessionId, requestedSessionId });
    if (requestedSessionId === callerChatSessionId) return { ...parentArgs, sessionId: requestedSessionId };
    if (requestedParentId != null && requestedParentId !== callerChatSessionId) {
      chatAccessDenied(method, { callerChatSessionId, requestedSessionId });
    }
    return { ...parentArgs, sessionId: requestedSessionId, actingAgentSessionId: callerChatSessionId };
  }
  const spawnKindUpdate = action === "updateSession" && chatUpdateSessionMutatesSpawnKind(chatArgs);
  if (!SCOPED_CHAT_ACTIONS.has(action) && !spawnKindUpdate) return chatArgs;
  if (isUnboundAdeCliCaller(session)) {
    // A direct, unbound `ade` CLI keeps project-wide access for read actions,
    // but agent-reported activity is a write and must stay attached to the
    // caller's own chat or tracked terminal. The CTO/user path is unaffected.
    if (action === "setSessionActivity" || action === "reportCliTurnSignal") {
      chatAccessDenied(method, {
        callerChatSessionId: null,
        requestedSessionId: asOptionalTrimmedString(chatArgs.sessionId),
      });
    }
    return chatArgs;
  }

  const scopedArgs = { ...chatArgs };
  const callerChatSessionId = asOptionalTrimmedString(session.identity.chatSessionId);
  const requestedSessionId = asOptionalTrimmedString(scopedArgs.sessionId);
  if (session.identity.role === "external" && !callerChatSessionId) {
    if (action === "sendMessage") return scopedArgs;
    chatAccessDenied(method, { callerChatSessionId, requestedSessionId });
  }

  if (CHAT_ACTION_SCOPE.get(action) === "mesh") {
    if (!requestedSessionId) {
      if (!callerChatSessionId) chatAccessDenied(method, { callerChatSessionId, requestedSessionId });
      scopedArgs.sessionId = callerChatSessionId;
    }
    return scopedArgs;
  }

  const requestedOwnedTerminal = (action === "setSessionActivity" || action === "reportCliTurnSignal")
    && requestedSessionId != null
    && callerChatSessionId != null
    && runtime.sessionService.get(requestedSessionId)?.chatSessionId === callerChatSessionId;
  // A subagent's question is often answered by the agent that started it. That
  // agent may take the subagent's hand back down; otherwise it stays raised
  // (and holds the lane out of Focus) until the person opens the subagent.
  // The service only lowers a hand an agent raised, never a person's.
  const requestedDescendantAsk = action === "clearAsk"
    && requestedSessionId != null
    && crossMachineMoveRelation(callerChatSessionId, requestedSessionId, (sessionId) =>
      runtime.agentChatService?.getChatParentSessionId?.(sessionId)
        ?? runtime.sessionService.get(sessionId)?.orchestrationParentSessionId
        ?? null) === "descendant";
  if (
    !callerChatSessionId
    || (requestedSessionId && requestedSessionId !== callerChatSessionId && !requestedOwnedTerminal && !requestedDescendantAsk)
  ) {
    chatAccessDenied(method, { callerChatSessionId, requestedSessionId });
  }
  if (!requestedSessionId) scopedArgs.sessionId = callerChatSessionId;
  return scopedArgs;
}

/** Chat actions whose caller-supplied metadata is persisted on a `user_message`,
 * where this provenance decides whether a completion may wake another agent. */
const HOST_STAMPED_CHAT_ACTIONS = new Set(["messageSession", "sendMessage", "steer"]);
/** The same, for an action whose message rides under `message` (a new chat's first send). */
const HOST_STAMPED_OPENING_MESSAGE_CHAT_ACTIONS = new Set(["createSessionAndSend"]);

/** Does a `cto_state.updateIdentity` patch set the cross-machine switch? */
function ctoIdentityPatchTouchesCrossMachineAccess(patch: unknown): boolean {
  return isRecord(patch) && Object.prototype.hasOwnProperty.call(patch, "crossMachineEnabled");
}

/**
 * A session's direct parent. ADE chats keep it in their own lineage (the chat
 * service); session rows carry it only for tracked agent CLIs, so reading the
 * row alone misses every chat subagent.
 */
function directParentSessionId(runtime: AdeRuntime, sessionId: string): string | null {
  return asOptionalTrimmedString(
    runtime.agentChatService?.getChatParentSessionId?.(sessionId)
      ?? runtime.sessionService.get(sessionId)?.orchestrationParentSessionId,
  ) ?? null;
}

function withTrustedAgentProvenance(
  runtime: AdeRuntime,
  session: SessionState,
  rawChatArgs: Record<string, unknown>,
): Record<string, unknown> {
  // `sentByUser` says a person typed this. Claude reads a message without it
  // as not the person's words (auto mode, titles), so only the desktop, which
  // sends what its person typed, may say it. An agent, a CTO, another brain or
  // a plain `ade` shell (which may be an agent's) is not believed. The phone
  // and web client reach the chat over sync, which stamps it itself.
  const { sentByUser: callerSentByUser, ...chatArgs } = rawChatArgs;
  if (callerSentByUser === true && mayUseUserOnlyActions(session)) chatArgs.sentByUser = true;
  const callerSessionId = asOptionalTrimmedString(session.identity.chatSessionId);
  const targetSessionId = asOptionalTrimmedString(chatArgs.sessionId);
  const existingMetadata = isRecord(chatArgs.metadata) ? { ...chatArgs.metadata } : {};
  // This provenance controls whether a child completion may wake another agent,
  // and for how long. Never trust the caller's copy; derive it from the bound
  // session and the target's persisted direct-parent relationship.
  stripHostAuthoredMessageProvenance(existingMetadata);
  const targetParentSessionId = targetSessionId ? directParentSessionId(runtime, targetSessionId) : null;
  if (callerSessionId && targetParentSessionId === callerSessionId) {
    existingMetadata.spawnDispatch = {
      parentSessionId: callerSessionId,
      dispatchedAt: new Date().toISOString(),
    };
  } else if (callerSessionId) {
    // Some other bound agent — the target's own child reporting in, a sibling,
    // or the target itself. Coordination between agents does not reassign a
    // mission, so it must not take ownership away from the target's parent.
    const fromTitle = runtime.sessionService.get(callerSessionId)?.title?.trim();
    existingMetadata.agentRelay = {
      fromSessionId: callerSessionId,
      ...(fromTitle ? { fromTitle } : {}),
    };
  }
  if (!Object.keys(existingMetadata).length) {
    const { metadata: _metadata, ...withoutMetadata } = chatArgs;
    return withoutMetadata;
  }
  return { ...chatArgs, metadata: existingMetadata };
}

/** Draft actions whose row records whether the person wrote it (`withDraftPersonMark`). */
const PERSON_MARKED_DRAFT_ACTIONS = new Set(["createDraft", "updateDraft"]);

/**
 * A draft's "the person wrote this" mark, from the connection and never from
 * the caller: only the desktop, which saves what its person typed, gets it, as
 * for `sentByUser`. An agent, a CTO, another brain or a plain `ade` shell
 * (`daex drafts`, which may be an agent's) does not, and its edit of a
 * person's draft clears the mark (`updateDraft`). The phone and web client
 * write drafts over sync, which marks them itself. The mark is a symbol
 * (`markDraftArgsFromPerson`), so no JSON payload can carry it.
 */
function withDraftPersonMark(session: SessionState, args: Record<string, unknown>): Record<string, unknown> {
  return mayUseUserOnlyActions(session) ? markDraftArgsFromPerson({ ...args }) : args;
}

/** `withTrustedAgentProvenance` for the `message` of a new chat's first send. */
function withTrustedOpeningMessageProvenance(
  runtime: AdeRuntime,
  session: SessionState,
  args: Record<string, unknown>,
): Record<string, unknown> {
  if (!isRecord(args.message)) return args;
  return { ...args, message: withTrustedAgentProvenance(runtime, session, args.message) };
}

/** Search is a machine-readable discovery surface. Drop the old internal-only
 * callerScope field at the RPC edge so bound agents and unbound shells receive
 * the same project-wide results and cannot accidentally request silent scope
 * filtering. The multi-project router aggregates registered-project results. */
function scopeSearchAdeActionArgs(
  _session: SessionState,
  searchArgs: Record<string, unknown>,
): Record<string, unknown> {
  const { callerScope: _callerScope, ...unscopedArgs } = searchArgs;
  return unscopedArgs;
}

function scopeBuiltInBrowserAdeActionArgs(
  runtime: AdeRuntime,
  session: SessionState,
  action: string,
  browserArgs: Record<string, unknown>,
): Record<string, unknown> {
  const method = `run_ade_action:built_in_browser.${action}`;
  // Anything on this machine may drive the browser, exactly like Mac Desktop:
  // the brain's socket is owner-only, so a local caller is already the user.
  // Only a call arriving from another machine's brain is refused here.
  if (isRemoteBrainCallerClientName(session.clientName)) {
    builtInBrowserAccessDenied(method);
  }
  if (
    action === "getProfileDiagnostics"
    || action === "listPermissions"
    || action === "clearPermissions"
    // Messages is the `messages` domain: its send goes through the approval card.
    || (BUILT_IN_BROWSER_MESSAGES_METHODS as readonly string[]).includes(action)
  ) {
    builtInBrowserAccessDenied(method);
  }
  // A chat acts as itself and nobody else: its tabs, its lane, and — for a
  // personal chat — the personal collection. The chat id is a label for tab
  // ownership, not a lock. A chatless caller (the user's own terminal) owns no
  // tab and keeps the lane it asked for.
  const callerChatSessionId = asOptionalTrimmedString(session.identity.chatSessionId);
  const { chatSessionId: _callerSupplied, ...rest } = browserArgs;
  // Only the user-browser scoping below may route a call to the user's browser.
  const scoped = {
    ...rest,
    projectRoot: undefined,
    force: false,
    [USER_BROWSER_ROUTE_PARAM]: undefined,
    // An outside AI app has no chat or lane to carry, so the browser's
    // master switch would read it as the person. The stamp is what tells the
    // gate "this is still an agent" when agents are turned off.
    ...(session.identity.remoteMcpConnectionId ? { agentCaller: true } : {}),
  };
  if (!callerChatSessionId) {
    return { ...scoped, chatSessionId: undefined, laneId: asOptionalTrimmedString(rest.laneId) ?? undefined, tabCollection: undefined };
  }
  // A personal chat's call is routed to whatever runtime its scratch directory
  // resolves to, which does not know the chat; its own `ADE_CHAT_SCOPE` claim
  // is what says it is personal, trusted like its chat id.
  if (session.identity.personalChat) {
    return { ...scoped, chatSessionId: callerChatSessionId, laneId: undefined, tabCollection: "personal" };
  }
  return {
    ...scoped,
    chatSessionId: callerChatSessionId,
    laneId: resolveChatSessionLaneId(runtime, session) ?? undefined,
    tabCollection: undefined,
  };
}

/**
 * Session statuses of a chat that can still act; the rest mean it ended.
 * `completed` is a chat a clean stop found at rest: a send or a wake reopens
 * its row, exactly as `detached` does after a crash.
 */
const LIVE_CHAT_SESSION_STATUSES = new Set(["running", "detached", "completed"]);

/**
 * Authorize a call that acts in the user's own browser (`attach` / `detach`,
 * or a page command from a chat attached to it). It never reaches ADE's
 * browser or the desktop bridge, so it is checked here:
 *
 * - the chat must be one this project knows, and not ended;
 * - a caller may only name its own chat, and never `force`.
 *
 * The chat id is the one the caller reports, like every browser call: a
 * process running as the same OS user can already read that chat's
 * environment, so a token would add nothing it could not also read.
 */
function scopeUserBrowserAdeActionArgs(
  runtime: AdeRuntime,
  session: SessionState,
  action: string,
  browserArgs: Record<string, unknown>,
): Record<string, unknown> {
  const method = `run_ade_action:built_in_browser.${action}`;
  const callerChatSessionId = asOptionalTrimmedString(session.identity.chatSessionId);
  if (!callerChatSessionId) {
    scopeAccessDenied("the user's browser is reached only from a DAEX chat", method);
  }
  const requestedChatSessionId = asOptionalTrimmedString(browserArgs.chatSessionId);
  if (requestedChatSessionId && requestedChatSessionId !== callerChatSessionId) {
    scopeAccessDenied("a chat acts only in its own attachment to the user's browser", method, {
      callerChatSessionId,
      requestedSessionId: requestedChatSessionId,
    });
  }
  if (browserArgs.force === true) builtInBrowserAccessDenied(method);
  const chat = runtime.sessionService.get(callerChatSessionId);
  if (!chat) {
    scopeAccessDenied(`chat ${callerChatSessionId} is not a chat of this project`, method);
  }
  if (!LIVE_CHAT_SESSION_STATUSES.has(String(chat.status))) {
    scopeAccessDenied(`chat ${callerChatSessionId} has ended`, method);
  }
  return {
    ...browserArgs,
    chatSessionId: callerChatSessionId,
    laneId: undefined,
    projectRoot: undefined,
    tabCollection: undefined,
    force: false,
    [USER_BROWSER_ROUTE_PARAM]: true,
  };
}

/**
 * `work_tools` is the read-only mirror of the Work tools pane. The allowlist
 * comment always said "read-only for everyone except the desktop that owns the
 * pane", but nothing enforced it: `getLaneState` and `readObservationPreview`
 * took a caller-supplied `laneId`/`path`, and `setActiveTool` was writable by
 * anyone. So an agent in lane A could read lane B's latest observation path and
 * then its bytes, and could flip what every paired phone believed the human had
 * open. This is the enforcement the comment described.
 *
 * Two things this function does NOT decide:
 * - A CTO-role caller skips the READ scoping entirely (the dispatch guard is
 *   `domain === "work_tools" && (!callerIsCto || action === "setActiveTool")`).
 *   The CTO thread is a deliberate cross-lane role — same carve-out
 *   `external-sessions` takes — so it reads every lane's pane on purpose. The
 *   WRITE is routed here even for CTO. Note what that actually catches:
 *   `resolveSessionBoundRole` downgrades a `cto` role to `agent` whenever a
 *   `chatSessionId` is present, so a CTO *chat* never reaches the carve-out at
 *   all. What can be both elevated and agent-shaped is a run/step identity with
 *   no chat session, and that caller must not flip what every paired phone
 *   believes the human has open — the same gap the second bullet describes for
 *   reads. The human's own desktop is elevated too but carries no run/step/chat
 *   identity, so it stays a user client and keeps the write.
 * - "Not a user client" and "has a resolvable lane" are NOT complements.
 *   `isUserClientSession` is false as soon as any of
 *   `runId`/`stepId`/`attemptId`/`chatSessionId` is set, while
 *   `resolveChatSessionLaneId` needs a `chatSessionId` whose session record the
 *   daemon can still resolve. The gap between them — an orchestration step, an
 *   automation attempt, a chat whose session record is gone after a daemon
 *   restart — is agent-shaped with no lane, and it is DENIED rather than passed
 *   through unscoped. Passing it through is what let such a caller read any
 *   lane's tab list and any lane's observation bytes.
 */
function scopeWorkToolsAdeActionArgs(
  runtime: AdeRuntime,
  session: SessionState,
  action: string,
  isUserClient: boolean,
  workToolsArgs: Record<string, unknown>,
): Record<string, unknown> {
  const method = `run_ade_action:work_tools.${action}`;
  if (action === "acknowledgeShow") {
    // The desktop answering `show`. An agent must not be able to forge the
    // outcome its own CLI is about to print, same as `setActiveTool`.
    if (!isUserClient) {
      scopeAccessDenied("work_tools.acknowledgeShow is limited to user clients", method);
    }
    return workToolsArgs;
  }
  if (action === "show") {
    // An agent shows surfaces of its OWN chat. A human at a terminal is a user
    // client and names the chat with --session.
    if (isUserClient) return workToolsArgs;
    const ownChatSessionId = asOptionalTrimmedString(session.identity.chatSessionId);
    if (!ownChatSessionId) {
      scopeAccessDenied("work_tools.show needs the chat it runs in", method);
    }
    const askedFor = asOptionalTrimmedString(workToolsArgs.chatSessionId);
    if (askedFor && askedFor !== ownChatSessionId) {
      scopeAccessDenied("work_tools.show can only show this agent's own chat", method);
    }
    return {
      ...workToolsArgs,
      chatSessionId: ownChatSessionId,
      laneId: resolveChatSessionLaneId(runtime, session) ?? null,
    };
  }
  // The desktop's once-a-minute "still watching" for a cloud computer; carries no lane.
  if (action === "noteWatching") return workToolsArgs;
  if (action === "readBrowserTabFrame" || action === "sendBrowserTabInput") {
    // A person watching (or driving) a tab from another machine. An agent
    // reads pages with `ade browser observe` and acts with its own commands,
    // which keep ownership, presence and access checks; these keep none.
    if (!isUserClient) {
      scopeAccessDenied(`work_tools.${action} is limited to user clients`, method);
    }
    return workToolsArgs;
  }
  if (action === "setActiveTool") {
    // Writing the pane's active tool is the human's move on their own desktop.
    // Same gate shape as `built_in_browser.acknowledgeRemoteRequest`.
    if (!isUserClient) {
      scopeAccessDenied("work_tools.setActiveTool is limited to user clients", method);
    }
    return workToolsArgs;
  }
  if (action === "stopDevServer") {
    // An agent stops the servers of its OWN chat. A human (a desktop, a
    // terminal) names the chat; the runtime still checks the process on the
    // port belongs to it.
    if (isUserClient) return workToolsArgs;
    const ownChatSessionId = asOptionalTrimmedString(session.identity.chatSessionId);
    if (!ownChatSessionId) {
      scopeAccessDenied("work_tools.stopDevServer needs the chat it runs in", method);
    }
    const askedFor = asOptionalTrimmedString(workToolsArgs.chatSessionId);
    if (askedFor && askedFor !== ownChatSessionId) {
      scopeAccessDenied("work_tools.stopDevServer can only stop this agent's own chat's servers", method);
    }
    return { ...workToolsArgs, chatSessionId: ownChatSessionId };
  }
  if (action === "listDevServers") {
    // Same rule as getLaneState: an agent sees its own lane's servers, and an
    // agent with no resolvable lane sees none.
    if (isUserClient) return workToolsArgs;
    const sessionLaneId = resolveChatSessionLaneId(runtime, session);
    if (!sessionLaneId) scopeAccessDenied("work_tools reads need a resolvable lane for this caller", method);
    return { ...workToolsArgs, laneId: sessionLaneId };
  }
  if (action === "getLaneState" || action === "readObservationPreview") {
    const sessionLaneId = resolveChatSessionLaneId(runtime, session);
    if (!isUserClient && !sessionLaneId) {
      scopeAccessDenied(
        "work_tools reads need a resolvable lane for this caller",
        method,
      );
    }
    // `callerLaneId` is the aggregator's ownership check, so it is never the
    // caller's to supply — stripped unconditionally, including on the
    // user-client path where it would otherwise have survived by accident.
    const { callerLaneId: _callerSupplied, ...rest } = workToolsArgs;
    if (action === "getLaneState") {
      // A bound agent reads its OWN lane, whatever it asked for. A user client
      // has no lane to be forced to and keeps the argument it supplied.
      return sessionLaneId ? { ...rest, laneId: sessionLaneId } : rest;
    }
    // The path check itself lives in the aggregator (`resolvePathWithinRoot`
    // plus an extension allow-list). What it could not know is who is asking,
    // so the caller's lane travels with the request and the aggregator refuses
    // a sidecar owned by a different one.
    return sessionLaneId ? { ...rest, callerLaneId: sessionLaneId } : rest;
  }
  return workToolsArgs;
}

/**
 * The `mac_desktop` actions that only READ, and so answer without a lane.
 *
 * The one hand-written half of the derivation below, because "does this act on
 * the display" is a judgement no table records. `getStatus` is the domain's
 * capability probe and has to work on every host; `listWindows` and
 * `getStreamStatus` are redacted reads.
 */
const MAC_DESKTOP_READ_ONLY_ACTIONS = new Set<string>(MAC_DESKTOP_LANE_FREE_ACTIONS);

/**
 * Derived, not listed: every allowlisted `mac_desktop` action that is neither a
 * read nor CTO-only is lane-bound. A hand-typed list fails OPEN — a new acting
 * action added to the allowlist would be reachable by an unpinned caller until
 * someone remembered to copy its name here. The allowlist table is the full
 * policy surface (a runtime whose service omits a method rejects the call on
 * its own), so deriving from it can only ever over-cover.
 *
 * CTO-only actions (`startStream`, `takeControl`, ...) are excluded because
 * `scopeMacDesktopAdeActionArgs` refuses them outright for an agent-shaped
 * caller, whatever its role; a lane check on top would answer with the wrong
 * error.
 */
export const MAC_DESKTOP_LANE_BOUND_ACTIONS = new Set<string>(
  (ADE_ACTION_ALLOWLIST.mac_desktop ?? []).filter(
    (action) => !MAC_DESKTOP_READ_ONLY_ACTIONS.has(action) && !isCtoOnlyAdeAction("mac_desktop", action),
  ),
);

/**
 * `mac_desktop` carries a caller-asserted identity the same way `work_tools`
 * carried a caller-asserted lane.
 *
 * Every acting command on the domain takes an optional `chatSessionId`, and the
 * service treats it as WHO is holding the display's input lease: it is how a
 * turn's clips, the lease itself and the release-on-chat-end hook are attributed.
 * Nothing checked that the id belonged to the caller, so an agent in chat A
 * could pass chat B's id and act as B — taking the lease B was holding, or
 * having its own clicks charged to B's turn. An agent never has a reason to name
 * a chat other than its own, so the field is simply overwritten with the
 * caller's own session id (and dropped when the caller has none, e.g. a bare
 * run/step identity, so no foreign id survives).
 *
 * `controllerId` and `holderId` are stripped for the same reason, and they are
 * the sharper half of it. A human takeover holds the lease under a controller id
 * the viewing client minted, and `getStatus().lease.holderId` prints that id to
 * anyone who can read the lane's status — including an agent. `inputHolderId` in
 * the service prefers `controllerId` over the chat id, so an agent that echoed
 * back the holder id it just read would have posted real `CGEvent` input while
 * wearing the human's takeover. The id stays in the status payload because the
 * UI needs it to renew and return its own lease; stripping it on the way IN is
 * what makes reading it useless.
 *
 * `laneId` is pinned the same way `work_tools.getLaneState` pins it: a bound
 * agent's display is its own lane's display, whatever it asked for.
 *
 * An agent-shaped caller with NO resolvable lane — an orchestration step, an
 * automation attempt, a chat whose session record is gone after a daemon
 * restart — is DENIED every acting command rather than passed through unpinned.
 * The accessibility-mode commands are the reason: only `real` mode is behind the
 * lease in the service, so `click`/`type`/`press`/`scroll` in the default
 * accessibility mode check no lease and no lane ownership at all, and an
 * unpinned caller naming someone else's `laneId` would drive that lane's
 * display. The reads in `MAC_DESKTOP_READ_ONLY_ACTIONS` — `getStatus`,
 * `listWindows` and `getStreamStatus` — still answer: `getStatus` is the
 * domain's capability probe and has to work on every host, and the other two
 * observe without driving anything.
 *
 * User clients keep what they sent: the desktop renderer, the web client and a
 * paired phone each drive whichever lane's display their UI is showing, and the
 * human's takeover holds the lease under a `controllerId`, not a chat id. The
 * one "user client" that does not is an `ade` process with no chat identity;
 * `scopeUnboundMacDesktopAdeActionArgs` scopes that one.
 *
 * A bound caller that names a *different* lane is refused out loud. The pin is
 * deliberate — an agent may only drive its own lane's display — but silently
 * swapping the target meant `--lane <other>` produced an error that named the
 * socket's lane, which reads as a bug in the wrong place. Refusing names both
 * lanes and the reason. Nothing changes for a caller that names its own lane,
 * which is what an agent that passes `--lane` at all normally does.
 *
 * A chat on another machine has no lane here: its work copy's lane
 * (`workCopyLaneId`, from `remoteWorkSurfaceScope`) is its lane, under every
 * rule above.
 *
 * Exported for the scope tests: the refusal is a contract, not an implementation
 * detail, and the full RPC dispatch is the wrong size for proving one sentence.
 */
export function scopeMacDesktopAdeActionArgs(
  runtime: AdeRuntime,
  session: SessionState,
  isUserClient: boolean,
  action: string,
  macDesktopArgs: Record<string, unknown>,
  workCopyLaneId: string | null = null,
): Record<string, unknown> {
  if (isUserClient) return macDesktopArgs;
  // The role gate alone is not enough: a chat identity is clamped to `agent`,
  // but a run/step/attempt identity keeps a `cto` role, and it is still an
  // agent — the viewing actions are a person's. `startStream` hands back the
  // unredacted loopback token, and with it the agent could post real input
  // under the human's takeover controller id it read off `getStatus`. Refused
  // by caller shape, not role.
  if (isCtoOnlyAdeAction("mac_desktop", action)) {
    // The setup and password steps are the user's; say what the agent does instead.
    // `setupWindows` is the one setup verb on every seat, so on a Linux host the
    // refusal must describe the packages that verb installs, not the Windows
    // wizard and a password Linux does not have (and a pane named differently).
    const windowsUserStep: Record<string, string> = {
      setupWindows: process.platform === "linux"
        ? LINUX_DESKTOP_SETUP_USER_STEP
        : `Desktop setup and the saved password are the user's steps. ${WINDOWS_DESKTOP_NEXT_STEP.setup_required}`,
      takeoverWindows: `taking the private Windows screen from another lane is the user's choice. ${WINDOWS_DESKTOP_NEXT_STEP.held}`,
      useSharedDesktop: WINDOWS_DESKTOP_NEXT_STEP.consent,
    };
    scopeAccessDenied(
      windowsUserStep[action] ?? "mac_desktop viewing and permission actions belong to user clients",
      `run_ade_action:mac_desktop.${action}`,
    );
  }
  const {
    chatSessionId: _callerSupplied,
    controllerId: _callerController,
    holderId: _callerHolder,
    ...rest
  } = macDesktopArgs;
  const callerChatSessionId = asOptionalTrimmedString(session.identity.chatSessionId);
  // The bots scope: a scout's screen is the scout's, not the lane every
  // scout's chat shares there. The CLI names that shared lane by default
  // (`ADE_LANE_ID`), which means "my own screen".
  const scoutSeat = runtime.seatOwnerOfChat ? { chatLaneId: resolveChatSessionLaneId(runtime, session) } : null;
  const sessionLaneId = workCopyLaneId ?? resolveChatSeatOwnerId(runtime, session);
  if (scoutSeat && rest.laneId != null && asOptionalTrimmedString(rest.laneId) === scoutSeat.chatLaneId) {
    delete rest.laneId;
  }
  if (!sessionLaneId && MAC_DESKTOP_LANE_BOUND_ACTIONS.has(action)) {
    scopeAccessDenied(
      "mac_desktop actions need a resolvable lane for this caller",
      `run_ade_action:mac_desktop.${action}`,
    );
  }
  // Only `laneId` counts here.
  const requestedLaneId = asOptionalTrimmedString(rest.laneId);
  if (sessionLaneId && requestedLaneId && requestedLaneId !== sessionLaneId) {
    throw new JsonRpcError(
      JsonRpcErrorCode.policyDenied,
      scoutSeat
        ? `This chat acts on its own ${BRAND.BOT_NOUN}'s screen (${sessionLaneId}); --lane ${requestedLaneId} was refused. A ${BRAND.BOT_NOUN} uses only its own screen.`
        : `This chat is bound to lane ${sessionLaneId}; --lane ${requestedLaneId} was ignored.`,
      {
        kind: "lane_bound",
        method: `run_ade_action:mac_desktop.${action}`,
        callerLaneId: sessionLaneId,
        requestedLaneId,
      },
    );
  }
  return {
    ...rest,
    ...(callerChatSessionId ? { chatSessionId: callerChatSessionId } : {}),
    ...(sessionLaneId ? { laneId: sessionLaneId } : {}),
  };
}

/**
 * Places an `ade` process with no chat identity by the lane worktree it stands
 * in — the rule shared by `mac_desktop`, `app_control` and `ios_simulator`:
 *
 * - `callerRoot`, when given, must be absolute.
 * - A `callerRoot` inside a non-primary lane worktree binds the call to that
 *   lane; a different requested lane is refused, naming both lanes. The
 *   primary lane does not bind: its worktree is the project root, where a
 *   person runs `ade` to reach any lane.
 * - Otherwise the requested lane (if any) is used.
 * - With no lane and `missingLaneMessage` set, the call is refused with that
 *   domain's wording; `null` means the action works without a lane.
 */
async function resolveUnboundCallerLane(
  runtime: AdeRuntime,
  session: SessionState,
  options: {
    method: string;
    callerRoot: unknown;
    requestedLaneId: string | null | undefined;
    missingLaneMessage: string | null;
  },
): Promise<string | null> {
  const callerRoot = asOptionalTrimmedString(options.callerRoot);
  if (callerRoot && !path.isAbsolute(callerRoot)) {
    throw new JsonRpcError(JsonRpcErrorCode.invalidParams, "callerRoot must be an absolute path");
  }
  const standing = await inferUnboundCallerLaneId(runtime, session, callerRoot ?? null, { logMiss: false });
  const standingLaneId = standing && !standing.primary ? standing.laneId : null;
  const requestedLaneId = options.requestedLaneId ?? null;
  if (standingLaneId && requestedLaneId && requestedLaneId !== standingLaneId) {
    throw new JsonRpcError(
      JsonRpcErrorCode.policyDenied,
      `This shell is inside lane ${standingLaneId}'s worktree (${callerRoot}); --lane ${requestedLaneId} was refused. `
        + `Run daex from lane ${requestedLaneId}'s worktree or from the project root.`,
      {
        kind: "lane_bound",
        method: options.method,
        callerLaneId: standingLaneId,
        requestedLaneId,
      },
    );
  }
  const laneId = standingLaneId ?? requestedLaneId;
  if (!laneId && options.missingLaneMessage !== null) {
    throw new JsonRpcError(JsonRpcErrorCode.invalidParams, options.missingLaneMessage);
  }
  return laneId;
}

/**
 * `mac_desktop` for an `ade` process with no chat identity (`ade-cli:<pid>`).
 *
 * That caller is either a person in a terminal or an agent whose shell carries
 * no chat environment — every OpenCode agent, because one `opencode serve` is
 * shared across chats. It counts as a user client, so it skipped
 * `scopeMacDesktopAdeActionArgs` entirely and could name another chat's
 * `chatSessionId`, or the human's takeover `controllerId`, and act as that
 * holder of the input lease on any lane. The two cannot be told apart by env,
 * so both get the same rule:
 *
 * - It never speaks for someone else. `chatSessionId`, `controllerId` and
 *   `holderId` are stripped, so its input is held under no one's lease: the
 *   accessibility- and background-mode commands work (they check no lease),
 *   and `mode: "real"` is refused by the service because no lease is held by
 *   an anonymous caller.
 *   `requestInputLease` is refused outright rather than stripped: the lease is
 *   granted to the chat that asks, after a card in that chat, and this caller
 *   has no chat to ask in. A person who wants real input takes control from
 *   the Mac Desktop panel instead.
 * - It is placed by where it stands, not by what it claims. When its
 *   `callerRoot` sits inside a lane worktree (the same containment the proof
 *   path uses), the call is bound to that lane: `laneId` defaults to it, and a
 *   different `--lane` is refused naming both lanes. The primary lane does not
 *   bind, because its worktree is the project root, where a person runs `ade`
 *   to reach any lane.
 * - Outside every lane worktree it names the lane itself.
 *
 * `callerRoot` is a claim too — a process can run from any directory — so this
 * keeps honest callers on their own lane; the stripping is the hard boundary.
 */
export async function scopeUnboundMacDesktopAdeActionArgs(
  runtime: AdeRuntime,
  session: SessionState,
  action: string,
  macDesktopArgs: Record<string, unknown>,
  callerRootRaw: unknown,
): Promise<Record<string, unknown>> {
  const method = `run_ade_action:mac_desktop.${action}`;
  if (action === "requestInputLease") {
    scopeAccessDenied(
      "mac_desktop.requestInputLease needs the chat that asks, and this daex process has none. "
        + "Run it from a DAEX chat, or take control from the Mac Desktop panel",
      method,
    );
  }
  const {
    chatSessionId: _callerSupplied,
    controllerId: _callerController,
    holderId: _callerHolder,
    ...rest
  } = macDesktopArgs;
  const laneId = await resolveUnboundCallerLane(runtime, session, {
    method,
    callerRoot: callerRootRaw,
    requestedLaneId: asOptionalTrimmedString(rest.laneId),
    missingLaneMessage: MAC_DESKTOP_LANE_BOUND_ACTIONS.has(action)
      ? `mac_desktop.${action} needs a lane: pass --lane <lane-id>, or run daex from inside a lane worktree.`
      : null,
  });
  return { ...rest, ...(laneId ? { laneId } : {}) };
}

/**
 * `mac_desktop` for a trusted `ade` process with no chat: `ade --role cto …`
 * from the user's terminal, the same elevated role that makes the CTO-only
 * `useSharedDesktop` reachable.
 *
 * With no chat it would act as the anonymous holder, which the Windows shared
 * seat refuses (no consent covers an agent shell with no chat), so `screen start
 * --shared --consent` worked and every `open`/`click`/`type` after it did not.
 * It acts instead under one stable holder of its own,
 * `MAC_DESKTOP_USER_CLI_HOLDER_ID`: the per-host shared-seat lease still
 * serialises it against other lanes, and a person who took control in the pane
 * still wins. Whatever `holderId` it sent is replaced. An agent never gets
 * here: a bound agent goes through `scopeMacDesktopAdeActionArgs` and an
 * agent-role shell with no chat through `scopeUnboundMacDesktopAdeActionArgs`,
 * and both strip `holderId`.
 */
export function scopeTrustedChatlessMacDesktopAdeActionArgs(
  macDesktopArgs: Record<string, unknown>,
): Record<string, unknown> {
  const { holderId: _callerHolder, ...rest } = macDesktopArgs;
  return { ...rest, holderId: MAC_DESKTOP_USER_CLI_HOLDER_ID };
}

/** `ios_simulator` reads an agent may make without a lane: listings and status. */
const APPLE_LANE_FREE_ACTIONS = new Set<string>([
  "getStatus",
  "listDevices",
  "listLaunchTargets",
  "deviceList",
  "getStreamStatus",
  // Machine-wide: Xcode's DerivedData belongs to the Mac, not a lane.
  "derivedDataList",
]);

function appleMissingLaneMessage(action: string): string | null {
  return APPLE_LANE_FREE_ACTIONS.has(action)
    ? null
    : `ios_simulator.${action} needs a lane: run daex from a lane worktree, or pass --lane <lane-id>.`;
}

function withAppleAgentCaller(
  rest: Record<string, unknown>,
  laneId: string | null,
  callerChatSessionId: string | null,
): Record<string, unknown> {
  return {
    ...rest,
    ...(laneId ? { laneId } : {}),
    ...(callerChatSessionId ? { chatSessionId: callerChatSessionId } : {}),
    agentCaller: true,
  };
}

/**
 * The lane an agent's device action acts on (`ios_simulator`,
 * `android_emulator`): a bound agent acts on its own chat's lane, and naming
 * another lane is refused, naming both. With no lane at all it is refused
 * unless `missingLaneMessage` is null (a lane-free read).
 */
function pinAgentDeviceLane(
  runtime: AdeRuntime,
  session: SessionState,
  input: { method: string; requestedLaneId: string | null; device: string; missingLaneMessage: string | null },
): string | null {
  const { method, requestedLaneId } = input;
  const boundLaneId = resolveChatSessionLaneId(runtime, session);
  if (boundLaneId && requestedLaneId && requestedLaneId !== boundLaneId) {
    throw new JsonRpcError(
      JsonRpcErrorCode.policyDenied,
      `This chat is bound to lane ${boundLaneId}; --lane ${requestedLaneId} was refused. An agent uses only its own lane's ${input.device}.`,
      { kind: "lane_bound", method, callerLaneId: boundLaneId, requestedLaneId },
    );
  }
  const laneId = boundLaneId ?? requestedLaneId ?? null;
  if (!laneId && input.missingLaneMessage !== null) {
    throw new JsonRpcError(JsonRpcErrorCode.invalidParams, input.missingLaneMessage);
  }
  return laneId;
}

/**
 * `ios_simulator` for an agent caller: a bound agent (chat, run, step) or an
 * `ade` process with no chat identity, which may be an agent's shell.
 *
 * Two things, the same for every action on the domain:
 *
 * - `agentCaller` is set, never taken from the caller. The service reads it on
 *   `deviceAttach`, `deviceStart` and `deviceCleanup`: an agent may attach a
 *   simulator no lane holds but never another lane's, a lane with no device
 *   gets its own new one, and an agent's cleanup powers off only its lane's. The
 *   live failure this closes: an agent in a lane with no device read the
 *   booted simulators off `ade apple devices`, ran `ade apple start --udid`
 *   on one another session's `xcodebuild test` was using, and drove it.
 * - The lane is pinned the way `scopeMacDesktopAdeActionArgs` and
 *   `scopeUnboundMacDesktopAdeActionArgs` pin it. A bound agent acts on its
 *   chat's lane; an unbound caller standing in a lane worktree (`callerRoot`)
 *   acts on that lane. Naming another lane is refused, naming both lanes.
 *   A caller with no resolvable lane may only list and read status
 *   (`APPLE_LANE_FREE_ACTIONS`); everything else says it needs a lane.
 * - `chatSessionId` is the caller's own chat, or dropped when it has none: it
 *   names who holds the device's single-owner claim, so a caller-supplied one
 *   would let an agent act as another chat.
 *
 * This function is the bound-agent entry point;
 * `scopeUnboundAppleAdeActionArgs` is the one for an `ade` process with no
 * chat identity.
 *
 * User clients (desktop, and the web and phone clients through `apple.*`
 * sync commands) never reach this: the picker keeps attach and takeover.
 */
export function scopeAppleAdeActionArgs(
  runtime: AdeRuntime,
  session: SessionState,
  action: string,
  appleArgs: Record<string, unknown>,
): Record<string, unknown> {
  const method = `run_ade_action:ios_simulator.${action}`;
  // `source` is set by the brain, never by the caller: an agent that sent
  // `source: "user"` would skip auto-record and draw its input as the person's.
  const { agentCaller: _callerSupplied, chatSessionId: _callerChat, source: _callerSource, ...rest } = appleArgs;
  // An agent speaks only for its own chat: the chat id is who holds the
  // device's single-owner claim, so a foreign one would act as that chat.
  const callerChatSessionId = asOptionalTrimmedString(session.identity.chatSessionId);
  const laneId = pinAgentDeviceLane(runtime, session, {
    method,
    requestedLaneId: asOptionalTrimmedString(rest.laneId),
    device: "Apple device",
    missingLaneMessage: appleMissingLaneMessage(action),
  });
  return withAppleAgentCaller(rest, laneId, callerChatSessionId ?? null);
}

/**
 * `ios_simulator` for an `ade` process with no chat identity: it speaks for no
 * chat, and is placed by the lane worktree it stands in (`callerRoot`).
 */
export async function scopeUnboundAppleAdeActionArgs(
  runtime: AdeRuntime,
  session: SessionState,
  action: string,
  appleArgs: Record<string, unknown>,
  callerRootRaw: unknown,
): Promise<Record<string, unknown>> {
  const { agentCaller: _callerSupplied, chatSessionId: _callerChat, source: _callerSource, ...rest } = appleArgs;
  const laneId = await resolveUnboundCallerLane(runtime, session, {
    method: `run_ade_action:ios_simulator.${action}`,
    callerRoot: callerRootRaw,
    requestedLaneId: asOptionalTrimmedString(rest.laneId),
    missingLaneMessage: appleMissingLaneMessage(action),
  });
  return withAppleAgentCaller(rest, laneId, null);
}

/** `android_emulator` actions about the machine, not a lane: status, the AVD list and the SDK setup. */
const ANDROID_LANE_FREE = new Set<string>(ANDROID_LANE_FREE_ACTIONS);

/** The SDK setup verbs only a person may run: a licence is theirs to accept, the SDK folder theirs to pick. */
const ANDROID_SDK_PERSON_ONLY = new Set<string>(ANDROID_SDK_PERSON_ONLY_ACTIONS);

/**
 * The `android_emulator` actions that may need a chat's work copy before it
 * exists (for its first device, or for the code to build), so `--machine`
 * makes the copy for them. Every other action needs a device the copy
 * already has, so it never makes one.
 */
const ANDROID_COPY_MAKING_ACTIONS = new Set<string>([
  "createDevice", "attachDevice", "start", "installApp", "launchApp", "runInstrumentationTests",
  // P3: a Compose preview needs the code there, not a device.
  "listComposePreviews", "renderComposePreviews",
]);

/**
 * The `android_emulator` actions that build or install from the lane's
 * folder (an APK path, the Gradle wrapper): with `--machine` the work copy
 * there gets the caller's code first. Every other action uses the copy as it is.
 */
const ANDROID_CODE_SYNC = new Set<string>(ANDROID_CODE_SYNC_ACTIONS);

/** Why an `android_emulator` action is the user's own, after "is limited to user clients"; empty for any other. */
function androidUserOnlyReason(domain: string, action: string): string {
  if (domain !== "android_emulator") return "";
  if (action === "setMachinePreferences") {
    return ": only the user changes this machine's Android preferences, in the DAEX desktop app (Settings › Android devices)";
  }
  if (ANDROID_SDK_PERSON_ONLY.has(action)) {
    return ": only the user installs the Android SDK and accepts Google's licences, "
      + "in the DAEX desktop app (the setup card in the Android tool, or Settings › Android devices)";
  }
  return "";
}

function androidMissingLaneMessage(action: string): string | null {
  return ANDROID_LANE_FREE.has(action)
    ? null
    : `android_emulator.${action} needs a lane: run daex from a lane worktree, or pass --lane <lane-id>.`;
}

/**
 * `android_emulator` for an agent caller (a bound chat, run or step, or a
 * brain forwarding another machine's agent).
 *
 * - The person's own calls (`ANDROID_PERSON_ONLY_ACTIONS`: the SDK install
 *   and folder, deleting an AVD, filing a window's render) are refused
 *   before this, by the user-only gate, as Apple's are.
 * - The viewing calls (`ANDROID_USER_ONLY_ACTIONS`: `startStream`,
 *   `stopStream`, `sendTouch`) are refused by caller shape,
 *   not role, for the reason `scopeMacDesktopAdeActionArgs` gives: a run or
 *   step identity keeps `cto` role and is still an agent, and `startStream`
 *   hands back the loopback stream token.
 * - The lane is pinned as for `ios_simulator`: a bound agent acts on its own
 *   chat's lane, and naming another lane is refused, naming both lanes. With
 *   no lane it may only read status and the AVD list.
 *
 * - `chatSessionId` (P1: the proof drawer a screenshot, a recording or a
 *   bundle files into, and the chat whose end stops its recordings and
 *   leases) is the caller's own chat, or dropped when it has none.
 */
export function scopeAndroidAdeActionArgs(
  runtime: AdeRuntime,
  session: SessionState,
  action: string,
  androidArgs: Record<string, unknown>,
): Record<string, unknown> {
  const method = `run_ade_action:android_emulator.${action}`;
  if (isCtoOnlyAdeAction("android_emulator", action)) {
    scopeAccessDenied(
      "android_emulator viewing actions (the live stream, live touch, deleting an AVD) belong to user clients; "
        + "an agent uses tap, swipe, key and text, and releases its own lane's device",
      method,
    );
  }
  // `restartAdb` restarts the machine's one adb server, and every other device
  // and tool on it loses its connection: only the person decides that (the
  // pane's "Restart adb and start", or `ade android start --restart-adb` in a
  // terminal on that machine, an `ade` process with no chat or run). An
  // agent's ask is refused, never dropped in silence; ADE still restarts a
  // server that no other device uses.
  // Any value the Android domain could read as yes (`true`, `"true"`) is the ask.
  const restartAdbAsked = androidArgs.restartAdb != null && androidArgs.restartAdb !== false && androidArgs.restartAdb !== "false";
  if (restartAdbAsked && !isUnboundAdeCliCaller(session)) {
    scopeAccessDenied("only a person can restart adb", method, {
      nextStep: "Ask them to press Restart adb and start in the Android pane, or to run daex android start --restart-adb in a terminal on that machine.",
    });
  }
  const laneId = pinAgentDeviceLane(runtime, session, {
    method,
    requestedLaneId: asOptionalTrimmedString(androidArgs.laneId),
    device: "Android emulator",
    missingLaneMessage: androidMissingLaneMessage(action),
  });
  // `source` is set by the brain, never by the caller: an agent that sent
  // `source: "user"` would skip auto-record and draw its input as the person's.
  const { chatSessionId: _callerChat, agentCaller: _agentCaller, source: _callerSource, ...rest } = androidArgs;
  const callerChatSessionId = asOptionalTrimmedString(session.identity.chatSessionId);
  return {
    ...rest,
    ...(laneId ? { laneId } : {}),
    ...(callerChatSessionId ? { chatSessionId: callerChatSessionId } : {}),
    // Parity, as Apple's: an agent's `device-cleanup --power-off-idle` reaches its own lane only.
    ...(action === "deviceCleanup" ? { agentCaller: true } : {}),
  };
}

/**
 * `android_emulator` for an `ade` process with no chat identity: placed by the
 * lane worktree it stands in (`callerRoot`), as for `ios_simulator`. The
 * person's own calls are refused before this by the user-only gate (a
 * terminal is not the desktop app), as Apple's are; the viewing calls stay
 * behind the CTO role gate for it, as on `mac_desktop`.
 * It speaks for no chat, so a `chatSessionId` it names is dropped.
 */
export async function scopeUnboundAndroidAdeActionArgs(
  runtime: AdeRuntime,
  session: SessionState,
  action: string,
  androidArgs: Record<string, unknown>,
  callerRootRaw: unknown,
): Promise<Record<string, unknown>> {
  const laneId = await resolveUnboundCallerLane(runtime, session, {
    method: `run_ade_action:android_emulator.${action}`,
    callerRoot: callerRootRaw,
    requestedLaneId: asOptionalTrimmedString(androidArgs.laneId),
    missingLaneMessage: androidMissingLaneMessage(action),
  });
  const { chatSessionId: _callerChat, agentCaller: _agentCaller, source: _callerSource, ...rest } = androidArgs;
  return { ...rest, ...(laneId ? { laneId } : {}), ...(action === "deviceCleanup" ? { agentCaller: true } : {}) };
}

/**
 * `app_control` actions that answer without a lane: the capability probe and
 * the driver list. Everything else acts on, or reads, one lane's session, so a
 * caller with no lane is refused it.
 */
const APP_CONTROL_LANE_FREE = new Set<string>(APP_CONTROL_LANE_FREE_ACTIONS);

/**
 * Derived, not listed, for the reason `MAC_DESKTOP_LANE_BOUND_ACTIONS` is: a
 * new action added to the allowlist (recording, streaming) is lane-bound from
 * the moment it exists instead of reachable unpinned until someone copies its
 * name here.
 */
export const APP_CONTROL_LANE_BOUND_ACTIONS = new Set<string>(
  (ADE_ACTION_ALLOWLIST.app_control ?? []).filter(
    (action) => !APP_CONTROL_LANE_FREE.has(action) && !isCtoOnlyAdeAction("app_control", action),
  ),
);

function appControlLaneBoundError(
  method: string,
  callerLaneId: string,
  requestedLaneId: string,
  message: string,
): JsonRpcError {
  return new JsonRpcError(JsonRpcErrorCode.policyDenied, message, {
    kind: "lane_bound",
    method,
    callerLaneId,
    requestedLaneId,
  });
}

/**
 * `app_control` for a bound agent caller (a chat, run, step or attempt).
 *
 * App Control keeps one session per lane, and `chatSessionId` says which chat
 * owns it: the release-on-chat-end hook, the recording's chat and the proof
 * owners all key on it. So the rule is the one `scopeMacDesktopAdeActionArgs`
 * applies:
 *
 * - `chatSessionId` is the caller's own chat, or dropped when it has none. A
 *   caller-supplied one would let an agent act as, or hand its session to,
 *   another chat.
 * - `laneId` is the caller's chat lane. Naming another lane is refused, naming
 *   both lanes, rather than silently swapped.
 * - A caller with no resolvable lane may only probe (`getStatus`,
 *   `listDrivers`). Every other action is refused: with no lane there is no
 *   session it may own, and the service must never fall back to some lane.
 *
 * A chat on another machine has no lane here: its work copy's lane
 * (`workCopyLaneId`, from `remoteWorkSurfaceScope`) is its lane.
 *
 * User clients never reach this; `scopeUnboundAppControlAdeActionArgs` covers
 * an `ade` process with no chat identity.
 */
export function scopeAppControlAdeActionArgs(
  runtime: AdeRuntime,
  session: SessionState,
  action: string,
  appControlArgs: Record<string, unknown>,
  workCopyLaneId: string | null = null,
): Record<string, unknown> {
  const method = `run_ade_action:app_control.${action}`;
  if (isCtoOnlyAdeAction("app_control", action)) {
    scopeAccessDenied("app_control viewing actions belong to user clients", method);
  }
  // `sessionId` names a session and, through it, a lane: an agent names only
  // its own lane, so a foreign session id must not steer the lookup.
  const {
    chatSessionId: _callerSupplied,
    sessionId: _callerSession,
    agentCaller: _callerAgent,
    ...rest
  } = appControlArgs;
  const callerChatSessionId = asOptionalTrimmedString(session.identity.chatSessionId);
  const sessionLaneId = workCopyLaneId ?? resolveChatSessionLaneId(runtime, session);
  if (!sessionLaneId && APP_CONTROL_LANE_BOUND_ACTIONS.has(action)) {
    scopeAccessDenied("app_control actions need a resolvable lane for this caller", method);
  }
  const requestedLaneId = asOptionalTrimmedString(rest.laneId);
  if (sessionLaneId && requestedLaneId && requestedLaneId !== sessionLaneId) {
    throw appControlLaneBoundError(
      method,
      sessionLaneId,
      requestedLaneId,
      `This chat is bound to lane ${sessionLaneId}; --lane ${requestedLaneId} was refused. `
        + "An agent drives only its own lane's App Control session.",
    );
  }
  return {
    ...rest,
    ...(callerChatSessionId ? { chatSessionId: callerChatSessionId } : {}),
    ...(sessionLaneId ? { laneId: sessionLaneId } : {}),
    agentCaller: true,
  };
}

/**
 * `app_control` for an `ade` process with no chat identity (`ade-cli:<pid>`,
 * `ade-rpc-stdio-proxy:<pid>`): a person in a terminal, or an agent whose shell
 * carries no chat environment (OpenCode). The two cannot be told apart, so both
 * get the `scopeUnboundMacDesktopAdeActionArgs` rule:
 *
 * - It speaks for no chat: `chatSessionId` is stripped, so a session it starts
 *   is owned by the lane alone and no chat's end releases it.
 * - Standing in a lane worktree (`callerRoot`) binds it to that lane; naming a
 *   different lane is refused, naming both. The primary lane does not bind,
 *   because its worktree is the project root, where a person runs `ade` to
 *   reach any lane.
 * - Outside every lane worktree it names the lane itself. With no lane at all,
 *   everything but the probes says it needs a lane.
 */
export async function scopeUnboundAppControlAdeActionArgs(
  runtime: AdeRuntime,
  session: SessionState,
  action: string,
  appControlArgs: Record<string, unknown>,
  callerRootRaw: unknown,
): Promise<Record<string, unknown>> {
  const method = `run_ade_action:app_control.${action}`;
  const {
    chatSessionId: _callerSupplied,
    sessionId: _callerSession,
    agentCaller: _callerAgent,
    ...rest
  } = appControlArgs;
  const laneId = await resolveUnboundCallerLane(runtime, session, {
    method,
    callerRoot: callerRootRaw,
    requestedLaneId: asOptionalTrimmedString(rest.laneId),
    missingLaneMessage: APP_CONTROL_LANE_BOUND_ACTIONS.has(action)
      ? `app_control.${action} needs a lane: pass --lane <lane-id>, or run daex from inside a lane worktree.`
      : null,
  });
  return { ...rest, ...(laneId ? { laneId } : {}), agentCaller: true };
}

/**
 * `app_control` actions an agent can call that do NOT drive the lane's app:
 * probes and reads, observing and waiting, picking context, stopping what it
 * holds, and the recording's stop and status. The hand-written half of the
 * derivation below; anything else on the allowlist floats the card.
 */
const APP_CONTROL_NON_DRIVING_ACTIONS = new Set<string>([
  ...APP_CONTROL_LANE_FREE,
  "claim",
  "stop",
  "screenshot",
  "getSnapshot",
  "inspectPoint",
  "selectPoint",
  "listTargets",
  "readTerminal",
  "observe",
  "agentWait",
  "getTrace",
  "windows",
  "stopRecording",
  "getRecordingStatus",
  "captureProof",
  "getLatestFrame",
  "streamSubscribe",
  "streamUnsubscribe",
]);

/**
 * `app_control` actions that mean an agent is driving its lane's app, so the
 * desktop may float the App Control card over that agent's chat (see
 * `work_tools.noteAgentAppControlActivity`). Derived like
 * `MAC_DESKTOP_AGENT_DRIVING_ACTIONS`.
 */
export const APP_CONTROL_AGENT_DRIVING_ACTIONS = new Set<string>(
  (ADE_ACTION_ALLOWLIST.app_control ?? []).filter(
    (action) => !APP_CONTROL_NON_DRIVING_ACTIONS.has(action) && !isCtoOnlyAdeAction("app_control", action),
  ),
);

/** `work_tools` actions scoped for every role, the CTO's included. */
// The person-only actions are scoped for a CTO caller too: watching or
// driving a tab carries none of the ownership or access checks agent browser
// commands keep, so the CTO's cross-lane read carve-out must not reach them.
const WORK_TOOLS_ALWAYS_SCOPED_ACTIONS = new Set([
  "setActiveTool",
  "show",
  "acknowledgeShow",
  "stopDevServer",
  "readBrowserTabFrame",
  "sendBrowserTabInput",
]);

/**
 * `ios_simulator` actions that mean an agent is driving the device, so the
 * desktop may float the device over that agent's chat (see
 * `work_tools.noteAgentAppleActivity`). Reads are not driving.
 */
const APPLE_AGENT_DRIVING_ACTIONS = new Set([
  "deviceStart",
  "openDevice",
  "startStream",
  "launch",
  "relaunchApp",
  "openUrl",
  "tap",
  "longPress",
  "typeText",
  "drag",
  "swipe",
  "scroll",
  "pressButton",
  "rotate",
  "tapElement",
  "fillElement",
  "recordStart",
]);

/**
 * `android_emulator` actions that mean an agent is driving the lane's
 * emulator, so the desktop may float it over that agent's chat (see
 * `work_tools.noteAgentAndroidActivity`). Reads are not driving.
 */
const ANDROID_AGENT_DRIVING_ACTIONS = new Set([
  "start",
  "tap",
  "swipe",
  "longPress",
  "drag",
  "scroll",
  "sendKey",
  "sendText",
  // Parity: a key press, a relaunch and a pick drive the emulator too.
  "pressKey",
  "relaunchApp",
  "selectPoint",
  "rotate",
  "setPosture",
  // Parity: a window layout moves apps on the lane's screen.
  "windowLayout",
  "openUrl",
  "launchApp",
  "tapElement",
  "fillElement",
  "recordStart",
]);

/**
 * `mac_desktop` actions an agent can call that do NOT drive the lane's display:
 * the reads, stopping or releasing what it holds, observing and waiting, and
 * asking for the input lease (the real input that follows it is what counts).
 * The one hand-written half of the derivation below.
 */
const MAC_DESKTOP_NON_DRIVING_ACTIONS = new Set<string>([
  ...MAC_DESKTOP_READ_ONLY_ACTIONS,
  "stop",
  "releaseWindow",
  "quitApp",
  "observe",
  "wait",
  "screenshot",
  "stopRecording",
  "requestInputLease",
]);

/**
 * `mac_desktop` actions that mean an agent is driving the lane's display, so
 * the desktop may float the Mac Desktop card over that agent's chat (see
 * `work_tools.noteAgentMacDesktopActivity`).
 *
 * Derived the same way as `MAC_DESKTOP_LANE_BOUND_ACTIONS`: every allowlisted
 * action that is neither listed as non-driving nor CTO-only (which an agent
 * cannot reach). A new acting action added to the allowlist floats the card
 * without anyone remembering to copy its name here. `present` moves windows,
 * so it counts.
 */
export const MAC_DESKTOP_AGENT_DRIVING_ACTIONS = new Set<string>(
  (ADE_ACTION_ALLOWLIST.mac_desktop ?? []).filter(
    (action) => !MAC_DESKTOP_NON_DRIVING_ACTIONS.has(action) && !isCtoOnlyAdeAction("mac_desktop", action),
  ),
);

const EXTERNAL_SESSION_PROVIDER_NAMES = new Set<string>(EXTERNAL_SESSION_PROVIDERS);

function isExternalSessionProviderName(value: string | null): value is ExternalSessionProvider {
  return Boolean(value && EXTERNAL_SESSION_PROVIDER_NAMES.has(value));
}

/**
 * The first argument `run_ade_action` passes to the service method: the first
 * positional entry, else the scalar `arg`, else the object args. A guard that
 * reads a different shape than the dispatch passes can be stepped around.
 */
function firstDispatchedAdeActionArg(args: {
  argsList: unknown[] | null;
  hasScalarArg: boolean;
  scalarArg: unknown;
  objectArgs: Record<string, unknown>;
}): unknown {
  if (args.argsList) return args.argsList[0];
  if (args.hasScalarArg) return args.scalarArg;
  return args.objectArgs;
}

/**
 * The direct `ade` client at an elevated role with no chat, run, step or
 * attempt: the user's own terminal (`ade --role cto …`). See
 * `scopeTrustedChatlessMacDesktopAdeActionArgs`.
 */
function isTrustedChatlessAdeCliCaller(session: SessionState): boolean {
  const caller = resolveCallerContext(session);
  return caller.role !== "agent"
    && callerHasRoleAtLeast(caller.role, "cto")
    && /^(?:ade-cli|ade-rpc-stdio-proxy):\d+$/.test(caller.callerId ?? "")
    && !caller.chatSessionId
    && !caller.runId
    && !caller.stepId
    && !caller.attemptId
    && !caller.ownerId;
}

function isUnboundAdeCliCaller(session: SessionState): boolean {
  // `ade actions run` is a local user-facing escape hatch. Unlike an agent
  // launched inside Work, it has no chat/run lane binding, so applying the
  // bound-agent scope here would make the documented external-session actions
  // unreachable. The caller id is minted by cli.ts for the direct `ade` client:
  // `ade-cli:<pid>` in process, and `ade-rpc-stdio-proxy:<pid>` when the CLI
  // reaches a machine brain over its socket, which is how almost every real
  // `ade` command arrives.
  const caller = resolveCallerContext(session);
  return caller.role === "agent"
    && /^(?:ade-cli|ade-rpc-stdio-proxy):\d+$/.test(caller.callerId ?? "")
    && !caller.chatSessionId
    && !caller.runId
    && !caller.stepId
    && !caller.attemptId
    && !caller.ownerId;
}

function realishPath(filePath: string): string {
  try {
    return fs.realpathSync(filePath);
  } catch {
    return path.resolve(filePath);
  }
}

function authorizedExternalSessionsLaneId(
  runtime: AdeRuntime,
  session: SessionState,
  method: string,
  externalArgs: Record<string, unknown>,
): string {
  const laneIds = authorizedPtyLaneIds(runtime, session);
  const requestedLaneId = extractLaneId(externalArgs);
  if (requestedLaneId) {
    if (!laneIds.has(requestedLaneId)) externalSessionsAccessDenied(method);
    return requestedLaneId;
  }
  if (laneIds.size === 1) return [...laneIds][0]!;
  externalSessionsAccessDenied(method);
}

function resolveAuthorizedExternalSessionsLane(
  runtime: AdeRuntime,
  session: SessionState,
  method: string,
  externalArgs: Record<string, unknown>,
): { laneId: string; laneCwd: string } {
  const laneId = authorizedExternalSessionsLaneId(runtime, session, method, externalArgs);
  const laneCwd = resolveLaneWorktreePath(runtime, laneId);
  if (!laneCwd) externalSessionsAccessDenied(method);
  return { laneId, laneCwd: realishPath(laneCwd) };
}

function isExternalSessionSummaryLike(value: unknown): value is ExternalSessionSummary {
  if (!isRecord(value)) return false;
  const provider = asOptionalTrimmedString(value.provider);
  return Boolean(isExternalSessionProviderName(provider) && asOptionalTrimmedString(value.id));
}

/**
 * Whether a session folder belongs to `laneId` itself. The primary lane's
 * worktree is the project root and holds every other lane under
 * `.ade/worktrees/`, so "inside the lane folder" is not enough: the deepest
 * lane that contains the folder owns it, and a removed lane's folder belongs to
 * nobody. A lane list that fails to load refuses everything.
 */
async function externalSessionLaneOwnership(
  runtime: AdeRuntime,
  laneId: string,
): Promise<(cwd: unknown) => boolean> {
  const lanes = await runtime.laneService.list({ includeArchived: false, includeStatus: false }).catch(() => []);
  const resolveHome = createSessionHomeResolver(lanes as SessionHomeLane[]);
  return (cwd) => {
    const folder = asOptionalTrimmedString(cwd);
    if (!folder) return false;
    const home = resolveHome(folder);
    return home?.kind === "lane" && home.laneId === laneId;
  };
}

function filterExternalSessionSummariesForLane(result: unknown, ownedByLane: (cwd: unknown) => boolean): unknown {
  if (!Array.isArray(result)) return result;
  return result.filter((session) => isExternalSessionSummaryLike(session) && ownedByLane(session.cwd));
}

function scopeExternalSessionsListArgs(
  runtime: AdeRuntime,
  session: SessionState,
  listArgs: Record<string, unknown>,
): { scopedArgs: Record<string, unknown>; laneId: string } {
  const method = "run_ade_action:external-sessions.list";
  const { laneId, laneCwd } = resolveAuthorizedExternalSessionsLane(runtime, session, method, listArgs);
  return {
    scopedArgs: {
      ...listArgs,
      laneId,
      cwd: laneCwd,
      scope: "project",
    },
    laneId,
  };
}

async function findExternalSessionSummaryForAuthorization(
  runtime: AdeRuntime,
  method: string,
  provider: ExternalSessionProvider,
  sessionId: string,
  laneId: string,
  laneCwd: string,
): Promise<ExternalSessionSummary | null> {
  const externalSessionsService = runtime.externalSessionsService;
  if (!externalSessionsService) externalSessionsAccessDenied(method);
  // The exact-id lookup, not the browse list: browse hides sessions ADE is
  // tracking or that have no prompt, and stops at a page size.
  const sessions = await externalSessionsService.list({
    providers: [provider],
    laneId,
    cwd: laneCwd,
    scope: "project",
    sessionId,
  });
  return sessions.find((session) => session.id === sessionId) ?? null;
}

async function scopeExternalSessionsImportArgs(
  runtime: AdeRuntime,
  session: SessionState,
  importArgs: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const method = "run_ade_action:external-sessions.import";
  const { laneId, laneCwd } = resolveAuthorizedExternalSessionsLane(runtime, session, method, importArgs);
  const scopedArgs: Record<string, unknown> = { ...importArgs, laneId };
  delete scopedArgs.enforceLaneScopeCwd;
  const provider = asOptionalTrimmedString(scopedArgs.provider);
  const sessionId = asOptionalTrimmedString(scopedArgs.sessionId);
  scopedArgs.enforceLaneScopeCwd = laneCwd;
  // Every import, not only one that runs in the source folder: a copy or a
  // Codex continue moves the transcript into this lane, so the session must
  // belong to this lane first. The service's folder check alone admits child
  // lanes for an agent bound to the primary lane.
  if (!isExternalSessionProviderName(provider) || !sessionId) externalSessionsAccessDenied(method);
  const summary = await findExternalSessionSummaryForAuthorization(
    runtime,
    method,
    provider,
    sessionId,
    laneId,
    laneCwd,
  );
  const ownedByLane = await externalSessionLaneOwnership(runtime, laneId);
  if (!ownedByLane(summary?.cwd)) externalSessionsAccessDenied(method);
  return scopedArgs;
}

async function scopeExternalSessionsGetDetailArgs(
  runtime: AdeRuntime,
  session: SessionState,
  detailArgs: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const method = "run_ade_action:external-sessions.getDetail";
  const { laneId, laneCwd } = resolveAuthorizedExternalSessionsLane(runtime, session, method, detailArgs);
  const provider = asOptionalTrimmedString(detailArgs.provider);
  const sessionId = asOptionalTrimmedString(detailArgs.sessionId);
  if (!isExternalSessionProviderName(provider) || !sessionId) externalSessionsAccessDenied(method);
  const summary = await findExternalSessionSummaryForAuthorization(
    runtime,
    method,
    provider,
    sessionId,
    laneId,
    laneCwd,
  );
  // Project scope lists every lane's sessions; a bound agent may read only a
  // session its own lane owns, the same rule list and import apply.
  const ownedByLane = await externalSessionLaneOwnership(runtime, laneId);
  if (!ownedByLane(summary?.cwd)) externalSessionsAccessDenied(method);
  const before = asOptionalTrimmedString(detailArgs.before);
  return {
    provider,
    sessionId,
    ...(before ? { before } : {}),
  };
}

async function runCtoOperatorBridgeTool(
  runtime: AdeRuntime,
  session: SessionState,
  name: string,
  toolArgs: Record<string, unknown>,
): Promise<unknown> {
  const agentChatService = requireAgentChatService(runtime);
  const defaultLaneId = (resolveRequestedOrSessionLaneId(runtime, session, toolArgs) ?? await resolveDefaultLaneId(runtime)).trim();
  // The same caller stamp `run_ade_action` puts on chat creates and updates:
  // the real CTO is trusted, a CTO-role run or step agent is capped. Resolved
  // only when a create or update actually runs.
  const bridgeActor = async () => (await callerRuntimeActor(runtime, session, false)) ?? undefined;
  // The caller is the CTO chat itself; the service refuses any other session.
  const ctoChatSessionId = session.identity.chatSessionId?.trim() || session.identity.callerId;
  // DAEX Scouts: the scout tools and the project rules, from the chat service
  // that hosts this scout (absent until it offers them: the tools then say so).
  const scoutDeps = (agentChatService as {
    ctoScoutToolDeps?: (sessionId: string) => CtoScoutToolDeps | null;
  }).ctoScoutToolDeps?.(ctoChatSessionId) ?? null;
  const { createCtoOperatorTools } = await import("../../desktop/src/main/services/ai/tools/ctoOperatorTools");
  const tools = createCtoOperatorTools({
    ...(scoutDeps ?? {}),
    currentSessionId: session.identity.callerId || "ade-cli-cto",
    logger: runtime.logger,
    defaultLaneId,
    sessionService: runtime.sessionService,
    resolveExecutionLane: createCtoExecutionLaneResolver(runtime.laneService, runtime.logger),
    laneService: runtime.laneService,
    prService: runtime.prService ?? null,
    terminalWatchService: runtime.terminalWatchService ?? null,
    fileService: runtime.fileService ?? null,
    issueTracker: runtime.linearIssueTracker ?? null,
    ctoMemoryService: runtime.ctoMemoryService ?? null,
    readHistory: (historyArgs) => agentChatService.readCtoHistory(historyArgs),
    readProjectStatus: () => runtime.ctoStateService.readProjectStatus(),
    postInterimReply: ({ text, replyTo }) => agentChatService.postCtoInterimReply({ sessionId: ctoChatSessionId, text, ...(replyTo ? { replyTo } : {}) }),
    setReplyTarget: async ({ target }) => agentChatService.setCtoReplyTarget({ sessionId: ctoChatSessionId, target }),
    endTurnQuietly: async () => agentChatService.endCtoTurnQuietly({ sessionId: ctoChatSessionId }),
    reactToMessage: async ({ emoji }) => agentChatService.reactToCtoMessage({ sessionId: ctoChatSessionId, emoji }),
    // Same caller as `replyNow`: the service refuses a chat this CTO did not start.
    setNeed: ({ childSessionId, line }) => agentChatService.setCtoNeed({ ctoSessionId: ctoChatSessionId, childSessionId, line }),
    listChats: agentChatService.listSessions,
    getChatStatus: agentChatService.getSessionSummary,
    getChatTranscript: agentChatService.getChatTranscript,
    createChat: async (args) => agentChatService.createSession({ ...args, runtimeActor: await bridgeActor() }),
    updateChatSession: async (args) => agentChatService.updateSession({ ...args, runtimeActor: await bridgeActor() }),
    sendChatMessage: agentChatService.sendMessage,
    interruptChat: async (args) => {
      await agentChatService.interrupt(args);
    },
    steerChat: ({ sessionId, instruction, dispatchMode }) =>
      agentChatService.steer({ sessionId, text: instruction, dispatchMode }),
    cancelSteer: ({ sessionId, steerId }) => agentChatService.cancelSteer({ sessionId, steerId }),
    listSubagents: ({ sessionId }) => agentChatService.listSubagents({ sessionId }),
    approveToolUse: ({ sessionId, toolUseId, decision }) =>
      agentChatService.approveToolUseAsAgent({ sessionId, itemId: toolUseId, decision }),
    ensureCtoSession: async ({ laneId, modelId, reasoningEffort, reuseExisting }) =>
      agentChatService.ensureIdentitySession({
        identityKey: "cto",
        laneId,
        modelId,
        reasoningEffort,
        reuseExisting,
      }),
  });
  const toolEntry = (tools as Record<string, ExecutableTool>)[name];
  const executable = toolEntry as unknown as { execute?: (args: Record<string, unknown>) => Promise<unknown> };
  if (!toolEntry || typeof executable.execute !== "function") {
    throw new JsonRpcError(JsonRpcErrorCode.methodNotFound, `Unsupported CTO operator tool: ${name}`);
  }
  return await executable.execute(toolArgs);
}

function extractLaneId(args: Record<string, unknown>): string | null {
  const fromPrimary = asOptionalTrimmedString(args.laneId);
  if (fromPrimary) return fromPrimary;
  return null;
}

function stripInjectionChars(value: string): string {
  return value.replace(/[\n\r\0]/g, " ");
}

function shellEscapeArg(value: string): string {
  const sanitized = stripInjectionChars(value);
  if (!sanitized.length) return "''";
  if (/^[a-zA-Z0-9_./:-]+$/.test(sanitized)) return sanitized;
  return `'${sanitized.replace(/'/g, `'"'"'`)}'`;
}

function windowsShellEscapeArg(value: string): string {
  const sanitized = stripInjectionChars(value);
  if (!sanitized.length) return "\"\"";
  if (/^[a-zA-Z0-9_.:/\\-]+$/.test(sanitized)) return sanitized;
  let quoted = "\"";
  let backslashes = 0;
  for (const char of sanitized.replace(/%/g, "%%")) {
    if (char === "\\") {
      backslashes += 1;
      continue;
    }
    if (char === "\"") {
      quoted += "\\".repeat(backslashes * 2);
      quoted += "\"\"";
    } else {
      quoted += "\\".repeat(backslashes);
      quoted += char;
    }
    backslashes = 0;
  }
  quoted += "\\".repeat(backslashes * 2);
  quoted += "\"";
  return quoted;
}

function previewShellEscapeArg(value: string): string {
  return process.platform === "win32" ? windowsShellEscapeArg(value) : shellEscapeArg(value);
}

function clipText(value: string, maxChars: number): string {
  if (value.length <= maxChars) return value;
  return `${value.slice(0, Math.max(0, maxChars - 18))}\n...<truncated>`;
}

function sha256Text(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

type SpawnPermissionMode = "default" | "auto" | "plan" | "edit" | "full-auto" | "config-toml";

/**
 * True when the caller is the CTO for the permission ceiling: the CTO role,
 * and either no chat of its own or a chat that is the CTO thread. A run, step
 * or attempt agent that only inherited the CTO role from its environment is
 * an agent here.
 */
async function callerIsTrustedCto(runtime: AdeRuntime, session: SessionState): Promise<boolean> {
  if (!callerHasRoleAtLeast(session.identity.role, "cto")) return false;
  const chatSessionId = asOptionalTrimmedString(session.identity.chatSessionId);
  if (!chatSessionId) return !session.identity.runId && !session.identity.stepId && !session.identity.attemptId;
  try {
    const summary = await runtime.agentChatService?.getSessionSummary?.(chatSessionId);
    if (summary?.identityKey !== "cto") return false;
    // DAEX Scouts: a scout's chat is a CTO identity chat with its bot id; one
    // with a bot id that is not a scout id is no scout and gets no trust.
    const botId = typeof summary.botId === "string" ? summary.botId.trim() : "";
    return !botId || isBotId(botId);
  } catch {
    return false;
  }
}

/**
 * Who the runtime says is calling, the one definition every chat stamp and CLI
 * launch reads: null for one of the user's own clients (nothing is stamped),
 * the CTO for the trusted CTO thread, otherwise the calling agent with its
 * bound chat (null when unbound).
 */
async function callerRuntimeActor(
  runtime: AdeRuntime,
  session: SessionState,
  isUserClient: boolean,
): Promise<AgentChatRuntimeActor | null> {
  if (isUserClient) return null;
  if (await callerIsTrustedCto(runtime, session)) return { kind: "cto" };
  return { kind: "agent", chatSessionId: asOptionalTrimmedString(session.identity.chatSessionId) ?? null };
}

/**
 * Who makes a lane through this call (`LaneCreator`), told by the runtime
 * from the caller's identity, never taken from the caller's args: a caller
 * bound to a chat (an agent's `daex`, DAEX MCP, an agent tool) is that agent,
 * named by its chat's provider and title; the `daex` command with no chat
 * (`isUnboundAdeCliCaller`) is the CLI; one of the person's clients (the
 * desktop, also one driving this machine from another) is the person; a run
 * or another machine's brain with no chat named is an agent.
 */
async function callerLaneCreator(runtime: AdeRuntime, session: SessionState): Promise<LaneCreator> {
  const chatSessionId = asOptionalTrimmedString(session.identity.chatSessionId) ?? null;
  if (!chatSessionId) {
    if (isUnboundAdeCliCaller(session)) return { kind: "cli" };
    return isUserClientSession(session) ? { kind: "person" } : { kind: "agent" };
  }
  let provider: string | null = null;
  let label: string | null = null;
  try {
    const row = runtime.sessionService.get(chatSessionId);
    provider = providerFromTool(row?.toolType ?? null);
    label = row?.title?.trim() || null;
  } catch {
    // A chat on another machine has no row here.
  }
  if (!provider) {
    try {
      const summary = await runtime.agentChatService?.getSessionSummary?.(chatSessionId);
      provider = summary?.provider ?? null;
      label ??= summary?.title?.trim() || null;
    } catch {
      // Named by its id alone.
    }
  }
  return { kind: "agent", chatSessionId, provider, label };
}

/**
 * The permission ceiling for a CLI child an agent starts: the agent's own chat
 * level and, for a parented child, its parent's. Null for the user's clients
 * and the CTO, who may start a child at any level.
 */
async function agentCliPermissionCeiling(
  runtime: AdeRuntime,
  session: SessionState,
  parentSessionId: string | null,
): Promise<PermissionLevel | null> {
  if (isUserClientSession(session) || await callerIsTrustedCto(runtime, session)) return null;
  return runtime.agentChatService?.getPermissionCeiling?.({
    parentSessionId,
    actor: { kind: "agent", chatSessionId: asOptionalTrimmedString(session.identity.chatSessionId) ?? null },
  }) ?? null;
}

function parseSpawnPermissionMode(value: unknown): SpawnPermissionMode {
  const normalized = asTrimmedString(value).toLowerCase();
  if (normalized === "auto" || normalized === "plan" || normalized === "edit" || normalized === "full-auto" || normalized === "config-toml") return normalized;
  return "default";
}

function normalizeToolWhitelist(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.map((entry) => asTrimmedString(entry)).filter(Boolean))].slice(0, 24);
}

function resolveSpawnContextFile(args: {
  runtime: AdeRuntime;
  laneId: string;
  provider: "codex" | "claude";
  permissionMode: SpawnPermissionMode;
  runId: string | null;
  stepId: string | null;
  attemptId: string | null;
  userPrompt: string | null;
  context: Record<string, unknown>;
  contextFilePathRaw: string | null;
}): { contextFilePath: string | null; contextDigest: string | null; contextBytes: number | null; approxTokens: number } {
  const contextFilePathRaw = args.contextFilePathRaw?.trim() ?? "";
  const docsList = Array.isArray(args.context.docs) ? args.context.docs : [];
  const hasContextPayload = docsList.length > 0 || Object.keys(args.context).length > 0;
  const approxTokens = 0;

  if (!contextFilePathRaw && !hasContextPayload) {
    return { contextFilePath: null, contextDigest: null, contextBytes: null, approxTokens };
  }

  if (contextFilePathRaw.length) {
    if (path.isAbsolute(contextFilePathRaw)) {
      throw new JsonRpcError(JsonRpcErrorCode.invalidParams, "contextFilePath must be a relative path within the project directory");
    }
    let abs: string;
    try {
      abs = resolvePathWithinRoot(args.runtime.projectRoot, path.resolve(args.runtime.projectRoot, contextFilePathRaw));
    } catch {
      throw new JsonRpcError(JsonRpcErrorCode.invalidParams, "contextFilePath must be within the project directory");
    }
    if (!fs.existsSync(abs)) {
      throw new JsonRpcError(JsonRpcErrorCode.invalidParams, `contextFilePath does not exist: ${contextFilePathRaw}`);
    }
    const text = fs.readFileSync(abs, "utf8");
    return {
      contextFilePath: abs,
      contextDigest: sha256Text(text),
      contextBytes: Buffer.byteLength(text, "utf8"),
      approxTokens
    };
  }

  const baseDir = resolveAdeLayout(args.runtime.projectRoot).agentContextDir;
  const runSegment = args.runId ?? "standalone";
  const dir = path.join(baseDir, runSegment);
  fs.mkdirSync(dir, { recursive: true });

  const filename = `${Date.now()}-${randomUUID()}.json`;
  const contextFilePath = path.join(dir, filename);
  const payload = {
    schema: "ade.agent.spawnContext.v1",
    generatedAt: nowIso(),
    runContext: {
      runId: args.runId,
      stepId: args.stepId,
      attemptId: args.attemptId
    },
    worker: {
      laneId: args.laneId,
      provider: args.provider,
      permissionMode: args.permissionMode
    },
    promptPreview: args.userPrompt ? clipText(args.userPrompt, 2000) : null,
    context: {
      profile: asOptionalTrimmedString(args.context.profile),
      docs: docsList.slice(0, 40).map((item) => {
        const record = safeObject(item);
        return {
          path: asOptionalTrimmedString(record.path),
          sha256: asOptionalTrimmedString(record.sha256),
          bytes: Number.isFinite(Number(record.bytes)) ? Number(record.bytes) : null
        };
      }),
      handoffDigest: safeObject(args.context.handoffDigest)
    }
  };
  const serialized = `${JSON.stringify(payload, null, 2)}\n`;
  fs.writeFileSync(contextFilePath, serialized, "utf8");
  return {
    contextFilePath,
    contextDigest: sha256Text(serialized),
    contextBytes: Buffer.byteLength(serialized, "utf8"),
    approxTokens
  };
}

function mapLaneSummary(lane: Record<string, unknown>): Record<string, unknown> {
  const linearIssueLinks = Array.isArray(lane.linearIssueLinks)
    ? lane.linearIssueLinks
        .map(projectLaneLinearIssueLink)
        .filter((link): link is LaneLinearIssueLink => Boolean(link))
    : [];
  return {
    id: lane.id,
    name: lane.name,
    laneType: lane.laneType,
    baseRef: lane.baseRef,
    branchRef: lane.branchRef,
    worktreePath: lane.worktreePath,
    archivedAt: lane.archivedAt,
    linearIssue: projectLaneLinearIssue(lane.linearIssue),
    linearIssueLinks,
    status: lane.status,
    createdFrom: lane.createdFrom,
    // Who made the lane (`LaneCreator`), as the Lanes page shows it.
    createdBy: lane.createdBy
  };
}

/**
 * Caller context resolved from environment variables.
 * Worker-like callers can provide ADE_RUN_ID/ADE_STEP_ID/ADE_ATTEMPT_ID
 * set in their environment. These provide automatic identity and context defaults.
 */
type CallerContext = {
  callerId: string | null;
  role: SessionIdentity["role"] | null;
  chatSessionId: string | null;
  standaloneChatSession: boolean;
  runId: string | null;
  stepId: string | null;
  attemptId: string | null;
  ownerId: string | null;
};

function resolveEnvCallerContext(): CallerContext {
  const envRole = normalizeAdeRuntimeRole(process.env.ADE_DEFAULT_ROLE);
  const envChatSessionId = process.env.ADE_CHAT_SESSION_ID?.trim() || null;
  const envRunId = process.env.ADE_RUN_ID?.trim() || null;
  const envStepId = process.env.ADE_STEP_ID?.trim() || null;
  const envAttemptId = process.env.ADE_ATTEMPT_ID?.trim() || null;
  return {
    callerId: envChatSessionId ?? envAttemptId ?? null,
    role: envRole
      ? resolveSessionBoundRole({
          defaultRole: envRole,
          requestedRole: null,
          chatSessionId: envChatSessionId,
        })
      : null,
    chatSessionId: envChatSessionId,
    standaloneChatSession: Boolean(envChatSessionId) && !envRunId && !envStepId && !envAttemptId,
    runId: envRunId,
    stepId: envStepId,
    attemptId: envAttemptId,
    ownerId: process.env.ADE_OWNER_ID?.trim() || null,
  };
}

function resolveCallerContext(session?: SessionState): CallerContext {
  const envContext = resolveEnvCallerContext();
  if (!session) return envContext;
  const callerId = asOptionalTrimmedString(session.identity.callerId);
  const envIdentity = inheritableEnvContext(envContext, callerId);
  return {
    callerId,
    role: session.identity.role ?? envContext.role,
    chatSessionId: session.identity.chatSessionId ?? envIdentity.chatSessionId,
    standaloneChatSession: session.identity.standaloneChatSession,
    runId: session.identity.runId ?? envIdentity.runId,
    stepId: session.identity.stepId ?? envIdentity.stepId,
    attemptId: session.identity.attemptId ?? envIdentity.attemptId,
    ownerId: session.identity.ownerId ?? envIdentity.ownerId,
  };
}

function resolveWorkerAgentOwnerId(identityKey: unknown): string | null {
  const trimmed = typeof identityKey === "string" ? identityKey.trim() : "";
  if (!trimmed || trimmed === "cto") return null;
  const match = /^agent:(.+)$/.exec(trimmed);
  return match?.[1]?.trim() || null;
}

async function resolveEffectiveCallerContext(
  runtime: AdeRuntime,
  session?: SessionState,
): Promise<CallerContext> {
  const callerCtx = { ...resolveCallerContext(session) };

  if (!callerCtx.ownerId && callerCtx.chatSessionId && runtime.agentChatService?.getSessionSummary) {
    try {
      const summary = await runtime.agentChatService.getSessionSummary(callerCtx.chatSessionId);
      callerCtx.ownerId = resolveWorkerAgentOwnerId(summary?.identityKey);
    } catch {
      // Fall back to initialize/env identity when chat summaries are unavailable.
    }
  }

  return callerCtx;
}

function isToolHiddenForStandaloneChat(name: string, callerCtx: CallerContext): boolean {
  return callerCtx.standaloneChatSession && STANDALONE_CHAT_HIDDEN_TOOL_NAMES.has(name);
}

function isLocalComputerUseAllowed(callerCtx: CallerContext): boolean {
  return callerCtx.role === "cto" || callerCtx.role === "agent";
}

/** The account's ADE Cloud answer, or false when it can't be read. Cached for 10 minutes behind it. */
function cloudActionsEnabled(runtime: AdeRuntime, services: ReturnType<typeof getAdeActionDomainServices>): Promise<boolean> {
  return cloudDomainEnabled(services.cloud, (error) => {
    runtime.logger.warn("cloud.domain_access_read_failed", { error: error instanceof Error ? error.message : String(error) });
  });
}

async function listToolSpecsForSession(runtime: AdeRuntime, session: SessionState): Promise<ToolSpec[]> {
  const callerCtx = await resolveEffectiveCallerContext(runtime, session);
  const externalComputerUseAvailable = runtime.computerUseArtifactBrokerService
    ?.getBackendStatus()
    ?.backends.some((backend) => backend.available) ?? false;
  const localComputerUseAllowed = isLocalComputerUseAllowed(callerCtx);
  const shouldHideLocalComputerUse = !localComputerUseAllowed || externalComputerUseAvailable;
  const keepVisibleTool = (tool: ToolSpec): boolean => (
    (!shouldHideLocalComputerUse || !LOCAL_COMPUTER_USE_TOOL_NAMES.has(tool.name))
  );
  const visibleBaseTools = TOOL_SPECS.filter(keepVisibleTool);
  const allVisibleTools = callerCtx.role === "cto"
    ? [...visibleBaseTools, ...CTO_OPERATOR_TOOL_SPECS, ...CTO_LINEAR_SYNC_TOOL_SPECS]
    : visibleBaseTools;

  return allVisibleTools.filter((tool) => !isToolHiddenForStandaloneChat(tool.name, callerCtx));
}

function parseInitializeIdentity(_runtime: AdeRuntime, params: unknown): SessionIdentity {
  const data = safeObject(params);
  const identity = safeObject(data.identity);
  const envContext = resolveEnvCallerContext();
  const requestedRole = normalizeAdeRuntimeRole(identity.role);
  const requestedChatSessionId = asOptionalTrimmedString(identity.chatSessionId);
  const callerIdClaim = asOptionalTrimmedString(identity.callerId);
  const envIdentity = inheritableEnvContext(envContext, callerIdClaim);
  const resolvedChatSessionId = envIdentity.chatSessionId ?? requestedChatSessionId;
  const validRole = resolveSessionBoundRole({
    defaultRole: normalizeAdeRuntimeRole(process.env.ADE_DEFAULT_ROLE),
    requestedRole,
    chatSessionId: resolvedChatSessionId,
  });
  const resolvedRunId = envIdentity.runId ?? asOptionalTrimmedString(identity.runId);
  const resolvedStepId = envIdentity.stepId ?? asOptionalTrimmedString(identity.stepId);
  const resolvedAttemptId = envIdentity.attemptId ?? asOptionalTrimmedString(identity.attemptId);

  const standaloneChatSession = Boolean(resolvedChatSessionId)
    && !resolvedRunId
    && !resolvedStepId
    && !resolvedAttemptId;

  return {
    callerId: callerIdClaim ?? resolvedChatSessionId ?? envIdentity.attemptId ?? "unknown",
    role: validRole,
    chatSessionId: resolvedChatSessionId,
    standaloneChatSession,
    runId: resolvedRunId,
    stepId: resolvedStepId,
    attemptId: resolvedAttemptId,
    ownerId: asOptionalTrimmedString(identity.ownerId) ?? envIdentity.ownerId,
    personalChat: identity.chatScope === "personal",
    remoteMcpConnectionId: asOptionalTrimmedString(identity.remoteMcpConnectionId),
  };
}

function parseAdeResourceUri(uriRaw: string): { path: string[] } {
  const trimmed = uriRaw.trim();
  if (!trimmed.startsWith("ade://")) {
    throw new JsonRpcError(JsonRpcErrorCode.invalidParams, `Unsupported resource URI: ${uriRaw}`);
  }
  const body = trimmed.slice("ade://".length);
  const pathParts = body.split("/").map((part) => decodeURIComponent(part));
  return { path: pathParts.filter((part) => part.length > 0) };
}

function resourceListFromLanes(lanes: Array<Record<string, unknown>>): Array<Record<string, unknown>> {
  const resources: Array<Record<string, unknown>> = [];

  for (const lane of lanes) {
    const laneId = asTrimmedString(lane.id);
    const laneName = asTrimmedString(lane.name) || laneId;
    if (!laneId) continue;

    resources.push({
      uri: `ade://lane/${encodeURIComponent(laneId)}/status`,
      name: `${laneName} Status`,
      description: `Lane status snapshot for '${laneName}'`,
      mimeType: RESOURCE_MIME_JSON
    });

    resources.push({
      uri: `ade://lane/${encodeURIComponent(laneId)}/conflicts`,
      name: `${laneName} Conflict Summary`,
      description: `Conflict overlap summary for '${laneName}'`,
      mimeType: RESOURCE_MIME_JSON
    });
  }

  return resources;
}

function buildResourceList(args: {
  lanes: Array<Record<string, unknown>>;
}): Array<Record<string, unknown>> {
  return resourceListFromLanes(args.lanes);
}

async function waitForTestRunCompletion(args: {
  runtime: AdeRuntime;
  runId: string;
  laneId: string;
  timeoutMs: number;
}): Promise<Record<string, unknown>> {
  const { runtime, runId, laneId, timeoutMs } = args;
  const deadline = Date.now() + timeoutMs;

  while (Date.now() <= deadline) {
    const rows = runtime.testService.listRuns({ laneId, limit: 500 });
    const run = rows.find((entry) => entry.id === runId);
    if (run && run.status !== "running") {
      return {
        run,
        logTail: runtime.testService.getLogTail({ runId, maxBytes: 220_000 })
      };
    }
    await sleep(500);
  }

  runtime.testService.stop({ runId });
  const rows = runtime.testService.listRuns({ laneId, limit: 500 });
  const run = rows.find((entry) => entry.id === runId) ?? null;
  return {
    run,
    timedOut: true,
    logTail: runtime.testService.getLogTail({ runId, maxBytes: 220_000 })
  };
}

async function waitForSessionCompletion(args: {
  runtime: AdeRuntime;
  ptyId: string;
  sessionId: string;
  timeoutMs: number;
  maxLogBytes: number;
}): Promise<Record<string, unknown>> {
  const { runtime, ptyId, sessionId, timeoutMs, maxLogBytes } = args;
  const deadline = Date.now() + timeoutMs;

  while (Date.now() <= deadline) {
    const session = runtime.sessionService.get(sessionId);
    if (session && session.status !== "running") {
      const logTail = await runtime.ptyService.readTranscriptTail({
        sessionId,
        maxBytes: maxLogBytes,
        raw: true,
        alignToLineBoundary: true,
      });
      return {
        session,
        logTail
      };
    }
    await sleep(400);
  }

  runtime.ptyService.dispose({ ptyId, sessionId });
  const session = runtime.sessionService.get(sessionId);
  return {
    session,
    timedOut: true,
    logTail: session
      ? await runtime.ptyService.readTranscriptTail({
          sessionId,
          maxBytes: maxLogBytes,
          raw: true,
          alignToLineBoundary: true,
        })
      : ""
  };
}

async function buildLaneStatus(runtime: AdeRuntime, laneId: string): Promise<Record<string, unknown>> {
  const lanes = await runtime.laneService.list({ includeArchived: true });
  const lane = lanes.find((entry) => entry.id === laneId);
  if (!lane) {
    throw new JsonRpcError(JsonRpcErrorCode.invalidParams, `Lane not found: ${laneId}`);
  }

  const [changes, conflict, gitConflictState] = await Promise.all([
    runtime.diffService.getChanges(laneId, { includeNumstat: false }),
    runtime.conflictService.getLaneStatus({ laneId }),
    runtime.gitService.getConflictState({ laneId }),
  ]);

  return {
    lane: mapLaneSummary(lane as unknown as Record<string, unknown>),
    diff: {
      unstagedCount: changes.unstaged.length,
      stagedCount: changes.staged.length,
      hasChanges: changes.unstaged.length > 0 || changes.staged.length > 0
    },
    conflict,
    gitConflictState,
    rebaseStatus: gitConflictState.kind === "rebase" ? "in_progress" : "idle"
  };
}

// Global ask_user rate limit shared across all sessions to prevent
// bypass via session recycling. Limits to 20 calls per 60s globally.
const GLOBAL_ASK_USER_RATE_LIMIT = {
  maxCalls: 20,
  windowMs: 60_000,
  events: [] as number[]
};
const CROSS_MACHINE_MOVE_TARGET_RATE_LIMIT = { maxCalls: 6, windowMs: 60_000 };
const crossMachineMoveTargetEvents = new Map<string, number[]>();

/** @internal Exported for test cleanup only. */
export function _resetGlobalAskUserRateLimit(): void {
  GLOBAL_ASK_USER_RATE_LIMIT.events = [];
  crossMachineMoveTargetEvents.clear();
}

function ensureAskUserAllowed(session: SessionState): void {
  const now = Date.now();

  // Enforce global rate limit (shared across all sessions)
  const globalCutoff = now - GLOBAL_ASK_USER_RATE_LIMIT.windowMs;
  GLOBAL_ASK_USER_RATE_LIMIT.events = GLOBAL_ASK_USER_RATE_LIMIT.events.filter((ts) => ts >= globalCutoff);
  if (GLOBAL_ASK_USER_RATE_LIMIT.events.length >= GLOBAL_ASK_USER_RATE_LIMIT.maxCalls) {
    throw new JsonRpcError(JsonRpcErrorCode.policyDenied, "ask_user global rate limit exceeded.");
  }

  // Enforce per-session rate limit (stricter, per-caller)
  const sessionCutoff = now - session.askUserRateLimit.windowMs;
  session.askUserEvents = session.askUserEvents.filter((ts) => ts >= sessionCutoff);
  if (session.askUserEvents.length >= session.askUserRateLimit.maxCalls) {
    throw new JsonRpcError(JsonRpcErrorCode.policyDenied, "ask_user rate limit exceeded.");
  }

  session.askUserEvents.push(now);
  GLOBAL_ASK_USER_RATE_LIMIT.events.push(now);
}

function ensureCrossMachineMoveAskAllowed(targetSessionId: string): void {
  const now = Date.now();
  const cutoff = now - CROSS_MACHINE_MOVE_TARGET_RATE_LIMIT.windowMs;
  for (const [sessionId, events] of crossMachineMoveTargetEvents) {
    const recent = events.filter((ts) => ts >= cutoff);
    if (recent.length === 0) crossMachineMoveTargetEvents.delete(sessionId);
    else crossMachineMoveTargetEvents.set(sessionId, recent);
  }
  // Already swept above: only this window's events remain.
  const recentTargetEvents = crossMachineMoveTargetEvents.get(targetSessionId) ?? [];
  if (recentTargetEvents.length >= CROSS_MACHINE_MOVE_TARGET_RATE_LIMIT.maxCalls) {
    throw new JsonRpcError(JsonRpcErrorCode.policyDenied, "cross-machine move approval rate limit exceeded for this chat.");
  }
  recentTargetEvents.push(now);
  crossMachineMoveTargetEvents.set(targetSessionId, recentTargetEvents);
}

async function runTool(args: {
  runtime: AdeRuntime;
  session: SessionState;
  name: string;
  toolArgs: Record<string, unknown>;
  trustedChatSessionId?: string | null;
}): Promise<unknown> {
  const { runtime, session, name, toolArgs, trustedChatSessionId = null } = args;
  const callerCtx = await resolveEffectiveCallerContext(runtime, session);
  if (isToolHiddenForStandaloneChat(name, callerCtx)) {
    throw new JsonRpcError(JsonRpcErrorCode.methodNotFound, `Unsupported tool: ${name}`);
  }
  const runLocalCommand = (
    command: string,
    commandArgs: string[],
    options?: { env?: NodeJS.ProcessEnv }
  ): { stdout: string; stderr: string } => {
    const result = spawnSync(command, commandArgs, {
      cwd: runtime.projectRoot,
      encoding: "utf8",
      windowsHide: true,
      env: {
        ...process.env,
        ...(options?.env ?? {}),
      },
    });
    if (result.status !== 0) {
      throw new JsonRpcError(
        JsonRpcErrorCode.toolFailed,
        `${command} failed: ${(result.stderr || result.stdout || "unknown error").trim() || "unknown error"}`,
      );
    }
    return {
      stdout: typeof result.stdout === "string" ? result.stdout.trim() : "",
      stderr: typeof result.stderr === "string" ? result.stderr.trim() : "",
    };
  };
  const tryLocalCommand = (
    command: string,
    commandArgs: string[],
    options?: { env?: NodeJS.ProcessEnv }
  ): { stdout: string; stderr: string } | null => {
    try {
      return runLocalCommand(command, commandArgs, options);
    } catch {
      return null;
    }
  };
  const ensureLocalComputerUseRole = (toolName: string): void => {
    if (!isLocalComputerUseAllowed(callerCtx)) {
      throw new JsonRpcError(
        JsonRpcErrorCode.methodNotFound,
        `Unsupported tool: ${toolName}`,
      );
    }
  };
  const ensureLocalComputerUse = (
    toolName: string,
    capabilityKey: "screenshot" | "browser_verification" | "browser_trace" | "video_recording" | "console_logs" | "appLaunch" | "guiInteraction" | "environmentInfo",
  ) => {
    ensureLocalComputerUseRole(toolName);
    const capabilities = getLocalComputerUseCapabilities();
    const capability =
      capabilityKey === "appLaunch" || capabilityKey === "guiInteraction" || capabilityKey === "environmentInfo"
        ? capabilities[capabilityKey]
        : capabilities.proofRequirements[capabilityKey];
    if (!capability.available) {
      throw new JsonRpcError(JsonRpcErrorCode.toolFailed, `${toolName} is unavailable: ${capability.detail}`);
    }
    return capabilities;
  };
  const ingestLocalComputerUseArtifact = async (args: {
    sessionState: SessionState;
    toolName: string;
    title: string;
    kind: "screenshot" | "video_recording";
    artifactPath: string;
    mimeType: string;
    metadata: Record<string, unknown>;
    toolArgs: Record<string, unknown>;
    /** True only for an explicit proof call — see `isExplicitProofCall`. */
    proof: boolean;
    /** When `screencapture -v` ran, for a recording. */
    recordedFrom?: string;
    recordedTo?: string;
  }) => {
    if (!args.proof) {
      // Scratch capture: the caller gets the bytes, the proof drawer stays a
      // curated set. Nothing is lost — the file sits in the project's cache/tmp
      // root and `ade proof attach <path> --caption "…"` can still promote it.
      // Owner claims are deliberately not resolved here: nothing is filed, so
      // there is no ownership to authorize.
      return {
        proof: false,
        artifact: {
          type: args.kind,
          title: args.title,
          uri: toProjectArtifactUri(runtime.projectRoot, args.artifactPath),
          path: args.artifactPath,
          mimeType: args.mimeType,
          metadata: args.metadata,
        },
        artifacts: [],
        links: [],
        note: "Scratch capture — no proof-drawer record was created. Use `daex proof capture --caption \"…\"`, or `daex proof attach <path> --caption \"…\"` for this file, when a reviewer should see it.",
      };
    }
    validateComputerUseOwnerClaims(runtime, args.sessionState, args.toolArgs);
    /*
     * `ade proof capture` and `ade proof record` file through HERE, and this
     * door had no lane inference of its own — so a caller with no chat session
     * produced an artifact with an EMPTY owner list. Stored, listed by its own
     * unscoped author, reachable by no drawer.
     *
     * Same rule as the ingest door: the lane whose worktree contains the
     * caller's root. A lane the caller NAMES is not trusted here, because this
     * path has no `resolveAuthorizedComputerUseIngestRoot` to validate it
     * against — `validateComputerUseOwnerClaims` above is what governs a named
     * owner, and it already refuses one the session cannot claim.
     */
    const inferredLaneId = (await inferUnboundCallerLaneId(
      runtime,
      args.sessionState,
      asOptionalTrimmedString(args.toolArgs.callerRoot),
    ))?.laneId ?? null;
    const result = runtime.computerUseArtifactBrokerService.ingest({
      backend: {
        name: "screencapture",
        style: "local_fallback",
        toolName: args.toolName,
      },
      // ADE ran `screencapture` itself, into a new file.
      provenance: args.kind === "video_recording"
        ? { source: "ade-recorder", recordedFrom: args.recordedFrom ?? null, recordedTo: args.recordedTo ?? null }
        : { source: "ade-capture" },
      inputs: [
        {
          kind: args.kind,
          title: args.title,
          path: args.artifactPath,
          mimeType: args.mimeType,
          metadata: args.metadata,
        },
      ],
      owners: resolveComputerUseOwners(args.sessionState, {
        ...args.toolArgs,
        ...(inferredLaneId ? { laneId: inferredLaneId } : {}),
      }),
    });
    return {
      proof: true,
      artifact: {
        type: args.kind,
        title: args.title,
        uri: toProjectArtifactUri(runtime.projectRoot, args.artifactPath),
        path: args.artifactPath,
        mimeType: args.mimeType,
        metadata: args.metadata,
      },
      artifacts: result.artifacts,
      links: result.links,
    };
  };
  const activateApp = async (app: string): Promise<void> => {
    runLocalCommand("open", ["-a", app]);
    const capabilities = getLocalComputerUseCapabilities();
    if (capabilities.environmentInfo.available) {
      tryLocalCommand("osascript", ["-e", `tell application ${JSON.stringify(app)} to activate`]);
    }
    await sleep(250);
  };

  if (CTO_OPERATOR_TOOL_NAMES.has(name)) {
    if (callerCtx.role !== "cto") {
      throw new JsonRpcError(JsonRpcErrorCode.methodNotFound, `Unsupported tool: ${name}`);
    }
    if (name === "get_cto_state") {
      return runtime.ctoStateService.getSnapshot();
    }
    return await runCtoOperatorBridgeTool(runtime, session, name, toolArgs);
  }

  if (CTO_LINEAR_SYNC_TOOL_NAMES.has(name)) {
    if (callerCtx.role !== "cto") {
      throw new JsonRpcError(JsonRpcErrorCode.methodNotFound, `Unsupported tool: ${name}`);
    }

    if (name === "getLinearQuickView") {
      const connection = await buildCliLinearConnectionStatus(runtime);
      if (!connection.connected) return emptyLinearQuickView(connection);
      try {
        return await requireLinearIssueTracker(runtime).getQuickView(connection);
      } catch (err) {
        return emptyLinearQuickView({
          ...connection,
          connected: false,
          viewerId: null,
          viewerName: null,
          checkedAt: nowIso(),
          message: err instanceof Error && err.message ? err.message : "Linear tracker error",
        });
      }
    }

    if (name === "getLinearIssuePickerData") {
      const tracker = requireLinearIssueTracker(runtime);
      const [projects, users, states] = await Promise.all([
        tracker.listProjects().catch(() => []),
        tracker.listUsers().catch(() => []),
        tracker.listWorkflowStates().catch(() => []),
      ]);
      return { projects, users, states };
    }

    if (name === "searchLinearIssues") {
      const tracker = requireLinearIssueTracker(runtime);
      const stateTypes = Array.isArray(toolArgs.stateTypes)
        ? assertStringArray(toolArgs.stateTypes, "stateTypes")
        : [];
      let first = 50;
      if (toolArgs.first !== undefined && toolArgs.first !== null) {
        if (typeof toolArgs.first !== "number" || !Number.isFinite(toolArgs.first) || !Number.isInteger(toolArgs.first) || toolArgs.first <= 0) {
          throw new JsonRpcError(
            JsonRpcErrorCode.invalidParams,
            "first must be a positive integer (1-50)",
          );
        }
        first = Math.min(50, toolArgs.first);
      }
      return await tracker.searchIssues({
        projectId: assertOptionalStringOrNull(toolArgs.projectId ?? null, "projectId"),
        projectSlug: assertOptionalStringOrNull(toolArgs.projectSlug ?? null, "projectSlug"),
        teamKey: assertOptionalStringOrNull(toolArgs.teamKey ?? null, "teamKey"),
        stateTypes,
        assigneeId: assertOptionalStringOrNull(toolArgs.assigneeId ?? null, "assigneeId"),
        priority: assertOptionalNumberOrNull(toolArgs.priority ?? null, "priority"),
        query: assertOptionalStringOrNull(toolArgs.query ?? null, "query"),
        first,
        after: assertOptionalStringOrNull(toolArgs.after ?? null, "after"),
        includeArchived: asBoolean(toolArgs.includeArchived, false),
      });
    }

    if (name === "getLinearIssueComments") {
      const issueId = assertNonEmptyString(toolArgs.issueId, "issueId");
      const tracker = requireLinearIssueTracker(runtime);
      return await tracker.fetchIssueComments(issueId);
    }

    throw new JsonRpcError(JsonRpcErrorCode.methodNotFound, `Unsupported tool: ${name}`);
  }

  if (name === "list_ade_actions") {
    const domain = asOptionalTrimmedString(toolArgs.domain) ?? "all";
    const services = getAdeActionDomainServices(runtime);
    const domains = domain === "all"
      ? (Object.keys(services) as AdeActionDomain[])
      : [domain as AdeActionDomain];
    const cloudHidden = domains.includes("cloud") && !(await cloudActionsEnabled(runtime, services));
    const exposedDomains = domains.filter((entry) =>
      !DISABLED_ADE_ACTION_DOMAINS.has(entry) && !(cloudHidden && entry === "cloud"));
    const callerIsCto = callerHasRoleAtLeast(callerCtx.role, "cto");
    const isUserClient = isUserClientSession(session);
    const remoteBrainCaller = isRemoteBrainCallerClientName(session.clientName);
    const actions = exposedDomains.flatMap((entry) => {
      const service = services[entry];
      if (!service) return [];
      return listAllowedAdeActionNames(entry, service)
        .filter((action) => callerIsCto || !isCtoOnlyAdeAction(entry, action))
        .filter((action) => !isUserOnlyAdeAction(entry, action) || mayUseUserOnlyActions(session))
        .filter((action) => !thisDesktopOnlyRefusal(entry, action) || mayUseThisDesktopOnlyActions(session))
        .filter((action) => entry !== "analytics" || action !== "capture" || isUserClient)
        .filter((action) => !remoteBrainCaller || !isSecretBearingAdeAction(entry, action))
        .map((action) => {
          const contract = getAdeActionInputContract(entry, action);
          return {
            domain: entry,
            action,
            name: `${entry}.${action}`,
            ...(contract?.description ? { description: contract.description } : {}),
            ...(contract?.input ? { input: contract.input } : {}),
            ...(contract?.example ? { example: contract.example } : {}),
            usage: `daex actions run ${entry}.${action} --input-json '{"key":"value"}' (or --scalar value / --args-list-json '[...]' for scalar or positional service methods)`,
          };
        });
    });
    return {
      count: actions.length,
      actions,
    };
  }

  if (name === "run_ade_action") {
    const domain = assertNonEmptyString(toolArgs.domain, "domain") as AdeActionDomain;
    const action = assertNonEmptyString(toolArgs.action, "action");
    if (DISABLED_ADE_ACTION_DOMAINS.has(domain)) {
      throw new JsonRpcError(JsonRpcErrorCode.invalidParams, `Domain '${domain}' is unavailable in this runtime.`);
    }
    const services = getAdeActionDomainServices(runtime);
    const service = services[domain];
    // A brain with no sync service holds no lane shares: a coded answer the
    // Lanes screen reads (`laneShareModel.ts`), not an unavailable domain.
    if (!service && domain === "lane_share") {
      throw markExpected(new JsonRpcError(
        JsonRpcErrorCode.invalidParams,
        encodeCodedErrorMessage("lane_share_no_runtime", `Lane sharing needs the project's ${BRAND.NAME} brain with sync on. Open the project in ${BRAND.NAME} and try again.`),
      ), "environment");
    }
    // No ADE Cloud for this account: the domain answers as if it weren't here.
    if (!service || (domain === "cloud" && !(await cloudActionsEnabled(runtime, services)))) {
      throw new JsonRpcError(JsonRpcErrorCode.invalidParams, `Domain '${domain}' is unavailable in this runtime.`);
    }
    let callable = service[action];
    if (typeof callable !== "function") {
      throw new JsonRpcError(
        JsonRpcErrorCode.invalidParams,
        encodeCodedErrorMessage(ACTION_NOT_CALLABLE_CODE, `Action '${domain}.${action}' is not callable.`),
      );
    }
    if (!isAllowedAdeAction(domain, action)) {
      throw new JsonRpcError(
        JsonRpcErrorCode.invalidParams,
        encodeCodedErrorMessage(
          ACTION_NOT_EXPOSED_CODE,
          `Action '${domain}.${action}' is not exposed through DAEX actions.`,
        ),
      );
    }
    // The user's settings need the user: one of their clients or their own
    // terminal at the operator role. A role alone is not enough, because an
    // agent outside a chat (an orchestrator run, step or attempt) can keep the
    // operator role it asks for.
    const userAtControls = callerHasRoleAtLeast(callerCtx.role, "cto") && isUserClientSession(session);
    const refusal = adeActionCallerRefusal(domain, action, {
      role: callerCtx.role,
      userClient: isUserClientSession(session),
      remoteBrain: isRemoteBrainCallerClientName(session.clientName),
    });
    if (refusal) {
      throw new JsonRpcError(
        refusal.kind === "role" ? JsonRpcErrorCode.methodNotFound : JsonRpcErrorCode.policyDenied,
        refusal.message,
      );
    }
    const argsList = Array.isArray(toolArgs.argsList) ? toolArgs.argsList : null;
    const hasScalarArg = Object.prototype.hasOwnProperty.call(toolArgs, "arg");
    // A name typed now must be a full model name. The desktop app is left out:
    // it sends names from its own picker, or saved ones (a preset, a rule, a
    // last-used model) that may predate this rule and must keep working.
    if (!mayUseUserOnlyActions(session)) {
      // The input the action receives: the first positional argument, a scalar
      // `arg` (an object there reaches the action too), or `args`.
      const actionInput = argsList ? argsList[0] : hasScalarArg ? toolArgs.arg : toolArgs.args;
      const savedRule = savedRuleKeptBy(domain, action, actionInput, service);
      assertActionModelNames(domain, action, actionInput, savedRule.modelNames);
      assertLaunchModels(domain, action, actionInput, {
        readPresets: () => readHarnessPresetsFromMachine(resolveMachineAdeDir()),
        keptMissingModels: savedRule.missingModels,
      });
    }
    if (
      domain === "cto_state"
      && action === "updateIdentity"
      && !mayUseUserOnlyActions(session)
      && ctoIdentityPatchTouchesCrossMachineAccess(argsList?.[0] ?? (hasScalarArg ? toolArgs.arg : toolArgs.args))
    ) {
      // The switch that keeps the CTO off the user's other machines is the
      // user's alone: an agent, or the CTO itself, must not turn it back on.
      throw new JsonRpcError(
        JsonRpcErrorCode.policyDenied,
        "Only the user can change whether the CTO reaches other machines (Settings › CTO).",
      );
    }
    const settingRefusal = mayUseUserOnlyActions(session) ? null : personOnlyAccountSettingRefusal(domain, action, argsList);
    if (settingRefusal) {
      throw new JsonRpcError(
        settingRefusal.kind === "args" ? JsonRpcErrorCode.invalidParams : JsonRpcErrorCode.policyDenied,
        settingRefusal.message,
      );
    }
    if (domain === "project_config" && action === "save" && !userAtControls) {
      // An agent may change the setup of the work (tests, automations, lane
      // templates…) but not the person's settings that share the same file:
      // PR chat transcripts publish chats, and the rest are sign-ins, AI config
      // and cleanup rules (`shared/settingsAgentAccess.ts`). The whole save is
      // refused, so nothing is half written.
      // Save writes only `local` (the shared layer is ignored), and a missing
      // or malformed `local` becomes an empty config — which would clear every
      // owner-only key — so compare exactly what save would write.
      const candidate = argsList?.[0] ?? (hasScalarArg ? toolArgs.arg : toolArgs.args);
      const current = runtime.projectConfigService?.get();
      const candidateLocal = isRecord(candidate) && isRecord(candidate.local) ? candidate.local : {};
      const change = current
        ? ownerOnlyProjectConfigChange(current.local as Record<string, unknown>, candidateLocal)
        : null;
      if (change) {
        const link = change.entryId ? ` It is at daex://settings/${change.entryId}.` : "";
        throw new JsonRpcError(
          JsonRpcErrorCode.policyDenied,
          `Only the user can change '${change.key}' in the project config, so nothing was saved.${link} Tell the user where it is.`,
        );
      }
    }
    // Every chat action whose caller metadata lands in a persisted
    // `user_message` re-derives the spawn-dispatch stamp here, before any
    // role- or scope-specific branch. That stamp decides whether a child's
    // completion may wake another agent — and now decides it for the whole
    // mission, not one turn — so no caller, elevated or not, gets to supply it.
    const stampedChatAction = domain === "chat" && HOST_STAMPED_CHAT_ACTIONS.has(action);
    const stampedOpeningMessageAction = domain === "chat" && HOST_STAMPED_OPENING_MESSAGE_CHAT_ACTIONS.has(action);
    const personMarkedDraftAction = domain === "chat" && PERSON_MARKED_DRAFT_ACTIONS.has(action);
    if ((stampedChatAction || stampedOpeningMessageAction || personMarkedDraftAction) && (argsList || hasScalarArg)) {
      // Positional invocation would carry caller metadata straight past the
      // re-derivation below. These actions take object arguments anyway.
      throw new JsonRpcError(
        JsonRpcErrorCode.invalidParams,
        `Action 'chat.${action}' requires object arguments; pass them with --input-json.`,
      );
    }
    const agentCaller = !isUserClientSession(session);
    if (domain === "chat" && agentCaller && USER_ONLY_CHAT_ACTIONS.has(action)) {
      scopeAccessDenied(`chat.${action} is limited to user clients`, `run_ade_action:chat.${action}`);
    }
    // Stripped here, at the source, because the chat scoping below rebuilds
    // its arguments from these raw ones.
    const providedObjectArgs = stampedChatAction
      ? withTrustedAgentProvenance(runtime, session, safeObject(toolArgs.args))
      : stampedOpeningMessageAction
        ? withTrustedOpeningMessageProvenance(runtime, session, safeObject(toolArgs.args))
      : domain === "chat" && action === "armWait"
        // A send wait's provenance is derived by the host (bound agents, in
        // the chat scoping below), not accepted from the caller; only the ADE
        // MCP app label survives, and only from the `ade` CLI with no chat binding.
        ? armWaitArgsWithoutCallerProvenance(session, safeObject(toolArgs.args))
        : safeObject(toolArgs.args);
    // `inputOrigin` names the desktop a person is talking from, and show
    // requests follow it. Only a user client may say where that person is.
    const baseObjectArgs = agentCaller && "inputOrigin" in providedObjectArgs
      ? (({ inputOrigin: _notADesktop, ...agentArgs }) => agentArgs)(providedObjectArgs)
      : providedObjectArgs;
    const rawObjectArgs = domain === "chat" && agentCaller && THREAD_COMMENT_SEND_ACTIONS.has(action)
      ? withoutIncludeThreadComments(baseObjectArgs)
      : baseObjectArgs;
    const callerIsCto = callerHasRoleAtLeast(callerCtx.role, "cto");
    let scopedObjectArgs = rawObjectArgs;
    // `terminal.write { fromUser }` claims an agent's shell for the person (it is
    // then never auto-archived). Only a user client may say that.
    if (domain === "terminal" && action === "write" && "fromUser" in scopedObjectArgs && !isUserClientSession(session)) {
      const { fromUser: _notTheUser, ...agentWrite } = scopedObjectArgs;
      scopedObjectArgs = agentWrite;
    }
    let scopedResultHandled = false;
    let transformScopedResult: ((value: unknown) => unknown) | null = null;
    /** Runs once the action has returned or thrown (a work copy's busy mark). */
    let afterScopedCall: (() => void) | null = null;
    /** Runs right before the action, after every check (readies a work copy). */
    let prepareBeforeCall: (() => Promise<void>) | null = null;
    /** Set by the browser branch; fired again once the dispatch has returned. */
    let noteBrowserActivityOnSuccess: (() => void) | null = null;
    /** Set only when the pre-dispatch edge is what opened the presence window. */
    let undoBrowserActivityOnFailure: (() => void) | null = null;
    let result: unknown;
    const isUserClient = isUserClientSession(session);
    if (
      isUserOnlyAdeAction(domain, action)
      && !mayUseUserOnlyActions(session)
      && !(ADE_MCP_PERSON_SECRET_ACTIONS.has(`${domain}.${action}`) && isVerifiedAdeMcpWriteRun(session, callerCtx))
    ) {
      // Deleting a simulator is the user's call, made from the device picker.
      scopeAccessDenied(
        `${domain}.${action} is limited to user clients${androidUserOnlyReason(domain, action)}`,
        `run_ade_action:${domain}.${action}`,
      );
    }
    const thisDesktopOnly = thisDesktopOnlyRefusal(domain, action);
    if (thisDesktopOnly && !mayUseThisDesktopOnlyActions(session)) {
      // It acts on this computer's screen (a macOS prompt): never for a desktop on another computer.
      throw new JsonRpcError(JsonRpcErrorCode.policyDenied, thisDesktopOnly);
    }
    if (
      domain === "chat"
      && (action === "respondToInput" || action === "approveToolUse")
      && (!isUserClient || isUnboundAdeCliCaller(session) || isTrustedChatlessAdeCliCaller(session))
    ) {
      // The Mac input-lease and Windows shared-seat cards ARE the user's
      // permission. An agent answering one would be granting itself access, so
      // only a trusted user client (desktop, phone, web) may answer them. A
      // chatless `ade --role cto` is not one: an agent's shell can claim that
      // role, so it gets the same check as an agent. The
      // ids are read from the argument the dispatch below will actually pass;
      // ids that cannot be read are refused rather than let through.
      const first = firstDispatchedAdeActionArg({ argsList, hasScalarArg, scalarArg: toolArgs.arg, objectArgs: rawObjectArgs });
      const answerArgs = isRecord(first) ? first : {};
      const answerSessionId = asOptionalTrimmedString(answerArgs.sessionId);
      const answerItemId = asOptionalTrimmedString(answerArgs.itemId);
      if (
        !answerSessionId
        || !answerItemId
        || runtime.agentChatService?.isUserOnlyPendingInput({ sessionId: answerSessionId, itemId: answerItemId }) !== false
      ) {
        throw new JsonRpcError(
          JsonRpcErrorCode.policyDenied,
          answerSessionId && answerItemId
            ? USER_ONLY_CONSENT_CARD_REFUSAL
            : `chat.${action} needs object arguments with sessionId and itemId.`,
        );
      }
    }
    const cardCommand = REQUEST_CARD_COMMAND[`${domain}.${action}`];
    if (cardCommand) {
      // The private secret card, the connect card and the MCP server card are
      // raised in a chat, and a session-bound agent may raise one only in its
      // OWN chat — the person answering must be
      // looking at the agent that asked. User clients and the CTO may name a
      // chat explicitly. It shares ask_user's rate limit: both put a blocking
      // card in front of the person.
      if (argsList || hasScalarArg) {
        throw new JsonRpcError(JsonRpcErrorCode.invalidParams, `${domain}.${action} requires object arguments.`);
      }
      const boundChatSessionId = asOptionalTrimmedString(callerCtx.chatSessionId)
        ?? asOptionalTrimmedString(session.identity.chatSessionId);
      const { sessionId: requestedSessionAlias, chatSessionId: requestedChatSessionId, ...secretArgs } = rawObjectArgs;
      const requestedSessionId = asOptionalTrimmedString(requestedChatSessionId)
        ?? asOptionalTrimmedString(requestedSessionAlias);
      // A role a client states is not proof: only a user client or the CTO
      // thread itself may put a card in another chat.
      const mayNameChat = requestedSessionId != null
        && (isUserClient || (callerIsCto && await callerIsTrustedCto(runtime, session)));
      if (boundChatSessionId && requestedSessionId && requestedSessionId !== boundChatSessionId && !mayNameChat) {
        throw new JsonRpcError(
          JsonRpcErrorCode.policyDenied,
          `${domain}.${action} asks in your own chat only.`,
        );
      }
      const targetChatSessionId = requestedSessionId && mayNameChat
        ? requestedSessionId
        : boundChatSessionId;
      if (!targetChatSessionId) {
        throw new JsonRpcError(
          JsonRpcErrorCode.invalidParams,
          `${domain}.${action} needs a chat to ask in. Run \`${cardCommand}\` from inside a DAEX chat, or pass --session <chat id>.`,
        );
      }
      ensureAskUserAllowed(session);
      scopedObjectArgs = { ...secretArgs, chatSessionId: targetChatSessionId };
    }
    if (domain === "project_secret" && action === "exec" && isRemoteBrainCallerClientName(session.clientName)) {
      // Runs a command on THIS computer with its secrets: never for a call
      // relayed from another machine's brain, which could not otherwise run
      // commands here.
      throw new JsonRpcError(JsonRpcErrorCode.policyDenied, "`daex secrets exec` runs only on the computer that holds the secrets. Run it in a chat on that computer.");
    }
    if (STAMP_OWN_CHAT_ACTIONS.has(`${domain}.${action}`)) {
      // The caller's own chat (exec's Activity row, a text's approval card)
      // and who called are stamped here, never taken from the arguments.
      if (argsList || hasScalarArg) {
        throw new JsonRpcError(JsonRpcErrorCode.invalidParams, `${domain}.${action} requires object arguments.`);
      }
      const { chatSessionId: _ignoredChat, sessionId: _ignoredSession, calledBy: _ignoredCaller, ...ownArgs } = rawObjectArgs;
      const boundChat = asOptionalTrimmedString(callerCtx.chatSessionId) ?? asOptionalTrimmedString(session.identity.chatSessionId);
      scopedObjectArgs = {
        ...ownArgs,
        ...(boundChat ? { chatSessionId: boundChat } : {}),
        calledBy: activityCaller(session),
      };
    }
    if (domain === "passwords" && (action === "signin" || action === "signup")) {
      // `ade browser signin` may raise the secure sign-in card, and only in
      // the caller's own chat. Stamped here, never taken from the arguments,
      // and not rate-limited: most sign-ins fill a saved login and ask nobody
      // (the card itself joins one ask per chat and site).
      if (argsList || hasScalarArg) {
        throw new JsonRpcError(JsonRpcErrorCode.invalidParams, `passwords.${action} requires object arguments.`);
      }
      const { chatSessionId: _ignoredChat, sessionId: _ignoredSession, calledBy: _ignoredCaller, ...signinArgs } = rawObjectArgs;
      // The browser half acts as this caller, exactly like `ade browser fill`
      // (its own chat's tabs, its lane): the same scoping stamps it. Who
      // called is stamped for Activity.
      scopedObjectArgs = {
        ...scopeBuiltInBrowserAdeActionArgs(runtime, session, action, signinArgs),
        calledBy: activityCaller(session),
      };
    }
    if (domain === "automations" && action === "webhookSendTest" && !isUserClient && !callerIsCto) {
      // `config` is the builder's unsaved draft, and it names the secret the
      // test is signed with. An agent tests the rule as saved, so it cannot
      // pick a different project secret to sign with.
      if (argsList || hasScalarArg) {
        throw new JsonRpcError(JsonRpcErrorCode.invalidParams, "automations.webhookSendTest requires object arguments.");
      }
      const { config: _ignoredDraftConfig, ...testArgs } = rawObjectArgs;
      scopedObjectArgs = testArgs;
    }
    if ((domain === "cloud" && CLOUD_APPROVED_ACTIONS.has(action)) || (domain === "cloud_phone" && CLOUD_PHONE_SPEND_ACTIONS.has(action))) {
      if (argsList || hasScalarArg) {
        throw new JsonRpcError(JsonRpcErrorCode.invalidParams, `${domain}.${action} requires object arguments.`);
      }
      // Who may say yes to spending or deleting: only a person's own desktop
      // client counts as the person here (web and phone reach cloud.write over
      // sync as the person). A scout, CTO thread, agent, automation, or DAEX
      // MCP app goes through the cloud approval gate (saved always-allow rules,
      // limits, or a card in its chat). Exception: machine-local cloud actions
      // (`cloud.clear_caches`, and file-based `cloud_phone` `installApp`/
      // `launch`/`runTests`) must run on the selected computer, so a
      // cross-machine scout asks once via `confirmDestructive` on its home
      // brain before calling over `CTO_REMOTE_CLIENT_NAME` (with no in-process
      // `trustedChatSessionId`).
      const isRemoteApprovedLocalCloudAction =
        (domain === "cloud" && action === "clear_caches")
        || (domain === "cloud_phone" && (action === "installApp" || action === "launch" || action === "runTests"));
      const remoteApprovedByScout = isRemoteApprovedLocalCloudAction
        && !trustedChatSessionId
        && isCtoRemoteClientName(session.clientName)
        && callerIsCto
        && await callerIsTrustedCto(runtime, session);
      const callerIsPerson = mayUseUserOnlyActions(session) || remoteApprovedByScout;
      // An outside app on an ADE MCP connection with write access (the runner
      // gives it the operator role) has no chat: it is an unattended agent,
      // held to the agent limits. Read only runs as `agent` and stays a
      // chatless agent, which is refused. The connection id is only an
      // environment claim, so the caller's process must also be one the
      // runner started and still runs; otherwise it stays a chatless agent.
      // A caller with a chat is that chat's agent, asked in its chat: it never
      // takes the unattended ADE MCP path. The run, and the connection it was
      // started for, are this brain's own records.
      const stampedChatSessionId = stampedChatSessionIdOf(session, callerCtx)
        ?? asOptionalTrimmedString(trustedChatSessionId)
        ?? null;
      const viaAdeMcp = isVerifiedAdeMcpWriteRun(session, callerCtx);
      const { approval: _ignoredApproval, ...cloudArgs } = rawObjectArgs;
      scopedObjectArgs = {
        ...cloudArgs,
        approval: callerIsPerson
          ? { by: "person" }
          : {
              by: "agent",
              chatSessionId: stampedChatSessionId,
              ...(viaAdeMcp ? { viaAdeMcp: true } : {}),
            },
      };
    }
    if ((domain === "settings" && (action === "set" || action === "reset")) || (domain === "lane" && action === "deleteTemplate")) {
      // Who asks is stamped here, never taken from the arguments. Only the
      // desktop is the person; an agent's shell can look like a terminal.
      // Removing a template from a shell with no chat works as it always has,
      // but an outside app on DAEX MCP is an agent with nobody to ask.
      if (argsList || hasScalarArg) {
        throw new JsonRpcError(JsonRpcErrorCode.invalidParams, `${domain}.${action} requires object arguments.`);
      }
      const { approval: _ignoredApproval, ...settingArgs } = rawObjectArgs;
      const chatSessionId = stampedChatSessionIdOf(session, callerCtx);
      const callerIsPerson = mayUseUserOnlyActions(session)
        || (domain === "lane" && !chatSessionId && !isVerifiedAdeMcpWriteRun(session, callerCtx));
      if (!callerIsPerson && chatSessionId && (domain === "lane" || settingValueSpec(String(settingArgs.id ?? ""))?.ask)) {
        ensureAskUserAllowed(session);
      }
      scopedObjectArgs = { ...settingArgs, approval: callerIsPerson ? { by: "person" } : { by: "agent", chatSessionId } };
    }
    if (domain === "cloud_phone" && CLOUD_PHONE_CHAT_ACTIONS.has(action)) {
      // Object arguments only: a positional one would carry a stamp of the caller's own making past this.
      if (argsList || hasScalarArg) {
        throw new JsonRpcError(JsonRpcErrorCode.invalidParams, `cloud_phone.${action} requires object arguments.`);
      }
      const { approval: _ignoredApproval, ...phoneArgs } = rawObjectArgs;
      const chatSessionId = stampedChatSessionIdOf(session, callerCtx)
        ?? asOptionalTrimmedString(trustedChatSessionId)
        ?? null;
      scopedObjectArgs = { ...phoneArgs, ...(chatSessionId ? { approval: { chatSessionId } } : {}) };
    }
    if (domain === "chat" && CROSS_MACHINE_MOVE_ACTIONS.has(action)) {
      if (argsList || hasScalarArg) {
        throw new JsonRpcError(JsonRpcErrorCode.invalidParams, `chat.${action} requires object arguments.`);
      }
      // Same bar as user-only actions: an agent's shell with no chat identity
      // looks exactly like a person's terminal, so only the desktop (or the
      // CTO) counts as the person here. The phone reaches these through its
      // own remote commands, which are always the person.
      // A run/step agent that merely inherited the CTO role is an agent here:
      // only the CTO thread itself (callerIsTrustedCto) speaks for the person.
      const callerIsPerson = mayUseUserOnlyActions(session)
        || (callerIsCto && await callerIsTrustedCto(runtime, session));
      const boundChatSessionId = asOptionalTrimmedString(callerCtx.chatSessionId)
        ?? asOptionalTrimmedString(session.identity.chatSessionId);
      scopedObjectArgs = scopeCrossMachineMoveArgs(runtime, session, action, rawObjectArgs, {
        callerIsPerson,
        boundChatSessionId,
      });
    }
    if (domain === "automations" && action === "webhookCreateAutomation") {
      // The calling chat is derived from the caller's identity, never taken
      // from its arguments. `chatSessionId: "this"` binds the automation to
      // that chat; a session-bound agent may bind it to its own chat only, so
      // it cannot route webhook-started turns into someone else's chat.
      if (argsList || hasScalarArg) {
        throw new JsonRpcError(JsonRpcErrorCode.invalidParams, "automations.webhookCreateAutomation requires object arguments.");
      }
      const boundChatSessionId = asOptionalTrimmedString(callerCtx.chatSessionId)
        ?? asOptionalTrimmedString(session.identity.chatSessionId);
      const { callerChatSessionId: _ignoredCaller, chatSessionId: requestedChat, ...createArgs } = rawObjectArgs;
      let chatSessionId = asOptionalTrimmedString(requestedChat);
      if (chatSessionId === "this") {
        if (!boundChatSessionId) {
          throw new JsonRpcError(
            JsonRpcErrorCode.invalidParams,
            "--in-this-chat needs a chat: run it from inside a DAEX chat, or pass --chat <chat id>.",
          );
        }
        chatSessionId = boundChatSessionId;
      }
      // Only a user client or the CTO may name another chat; an agent binds its
      // own chat or none, bound to a chat or not.
      if (chatSessionId && chatSessionId !== boundChatSessionId && !callerIsCto && !isUserClient) {
        throw new JsonRpcError(JsonRpcErrorCode.policyDenied, "An agent can send webhook runs only to its own chat.");
      }
      scopedObjectArgs = {
        ...createArgs,
        ...(chatSessionId ? { chatSessionId } : {}),
        ...(boundChatSessionId ? { callerChatSessionId: boundChatSessionId } : {}),
      };
    }
    if (domain === "analytics" && action === "capture") {
      if (!isUserClient) {
        throw new JsonRpcError(
          JsonRpcErrorCode.invalidParams,
          "Product analytics capture is reserved for authenticated DAEX user clients.",
        );
      }
      if (argsList || hasScalarArg) {
        throw new JsonRpcError(JsonRpcErrorCode.invalidParams, "analytics.capture requires object arguments.");
      }
      const {
        projectId: _untrustedProjectId,
        dedupeKey,
        ...safeAnalyticsArgs
      } = rawObjectArgs;
      const surface = usageClientSurfaceFromRpcName(session.clientName);
      scopedObjectArgs = {
        ...safeAnalyticsArgs,
        surface,
        projectId: runtime.projectId,
        ...(safeAnalyticsArgs.event === "ade_project_opened"
          ? { dedupeKey: `${surface}_project_opened:${runtime.projectId}` }
          : { dedupeKey }),
      };
    }
    if (domain === "lane" && (action === "listTemplates" || action === "getTemplate") && mayUseUserOnlyActions(session)) {
      // The template editor shows and saves the keys and passwords everyone else reads as hidden.
      transformScopedResult = (value) => {
        const templates = runtime.laneTemplateService?.listTemplates() ?? [];
        if (Array.isArray(value)) return templates;
        return isRecord(value) ? templates.find((template) => template.id === value.id) ?? value : value;
      };
    }
    if (!callerIsCto && domain === "chat" && action === "listCliChildSessions") {
      const childArgs = requireObjectArgsForScopedAdeAction(domain, action, argsList, hasScalarArg, rawObjectArgs);
      const laneIds = authorizedPtyLaneIds(runtime, session);
      const requestedLaneId = extractLaneId(childArgs);
      const localCliUser = isUnboundAdeCliCaller(session);
      if (!localCliUser && (!laneIds.size || (requestedLaneId && !laneIds.has(requestedLaneId)))) {
        ptyAccessDenied(`run_ade_action:${domain}.${action}`, session);
      }
      scopedObjectArgs = {
        ...childArgs,
        ...(requestedLaneId ? { laneId: requestedLaneId } : !localCliUser && laneIds.size === 1 ? { laneId: [...laneIds][0] } : {}),
      };
      transformScopedResult = (value) => Array.isArray(value)
        ? localCliUser
          ? value
          : value.filter((entry) => isRecord(entry) && typeof entry.laneId === "string" && laneIds.has(entry.laneId))
        : [];
    }

    if (domain === "chat" && (action === "readTranscript" || action === "readTranscriptPage" || action === "readToolOutput")) {
      const chatArgs = requireObjectArgsForScopedAdeAction(
        domain,
        action,
        argsList,
        hasScalarArg,
        rawObjectArgs,
      );
      // Any caller may read any session's transcript and turn status, a CLI
      // agent's in another lane included: reading is how chats follow each
      // other's work. Writing to another session stays scoped.
      const callerSessionId = asOptionalTrimmedString(session.identity.chatSessionId);
      scopedObjectArgs = asOptionalTrimmedString(chatArgs.sessionId) || !callerSessionId
        ? chatArgs
        : { ...chatArgs, sessionId: callerSessionId };
    } else if (!callerIsCto && domain === "pty") {
      scopedObjectArgs = requireObjectArgsForScopedAdeAction(domain, action, argsList, hasScalarArg, rawObjectArgs);
      if (action === "list") {
        result = listAuthorizedPtySessions(runtime, session, `run_ade_action:pty.${action}`, scopedObjectArgs);
        scopedResultHandled = true;
      } else if (action === "create" && isRecord(scopedObjectArgs.remoteWork)) {
        const prepared = await prepareRemoteWorkShell(runtime, session, scopedObjectArgs);
        scopedObjectArgs = prepared.args;
        const scratchDir = prepared.scratchDir;
        afterScopedCall = scratchDir
          ? () => {
            // Runs whether or not the shell started; `result` is set only when it did.
            removeScratchDirWhenShellEnds(runtime, scratchDir, isRecord(result) ? asOptionalTrimmedString(result.sessionId) : null);
          }
          : prepared.done;
        transformScopedResult = (value) => {
          // Background work for a chat on another machine: archived from the
          // start, so no list on this machine shows it (one row per command
          // filled the Work tab). It still runs, and its owner still reads,
          // lists and closes it.
          const createdId = isRecord(value) ? asOptionalTrimmedString(value.sessionId) : null;
          if (createdId) {
            try {
              runtime.sessionService.archiveSession(createdId);
            } catch (error) {
              runtime.logger.warn("remote_work.shell_archive_failed", {
                sessionId: createdId,
                error: error instanceof Error ? error.message : String(error),
              });
            }
          }
          return isRecord(value) ? { ...value, workCopy: prepared.workCopy } : value;
        };
      } else {
        authorizePtyAdeActionInvocation(runtime, session, action, scopedObjectArgs);
      }
    } else if (!callerIsCto && domain === "terminal") {
      // Base the scope on `scopedObjectArgs`, not `rawObjectArgs`: the
      // `terminal.write` `fromUser` strip above already removed a claim a
      // non-user caller may not make, and re-reading the raw args would put it
      // back.
      const requestedTerminalArgs = requireObjectArgsForScopedAdeAction(domain, action, argsList, hasScalarArg, scopedObjectArgs);
      // A list that names a chat or lane is a read of exactly that, which any
      // caller may make; only the default list (the caller's own) is filtered below.
      const namedTerminalList = Boolean(
        asOptionalTrimmedString(requestedTerminalArgs.chatSessionId) || extractLaneId(requestedTerminalArgs),
      );
      scopedObjectArgs = scopeTerminalAdeActionArgs(
        runtime,
        session,
        action,
        requestedTerminalArgs,
      );
      if (action === "list" && !namedTerminalList) {
        // A lane-wide list leaves out shells a chat on another machine owns here.
        const caller = asOptionalTrimmedString(session.identity.chatSessionId);
        // A chat on another machine lists only its own shells here (the scope
        // above pins `chatSessionId`), and those are archived from the start
        // (see `pty.create` above), so it asks for archived rows too.
        if (caller && parseForeignCallerSessionId(caller)) {
          scopedObjectArgs = { ...scopedObjectArgs, includeArchived: true };
        }
        transformScopedResult = (value) => (Array.isArray(value)
          ? value.filter((row) => !isRecord(row)
            || typeof row.chatSessionId !== "string"
            || row.chatSessionId === caller
            || !parseForeignCallerSessionId(row.chatSessionId))
          : value);
      }
    } else if (
      !callerIsCto
      && domain === "chat"
      && (
        SCOPED_CHAT_ACTIONS.has(action)
        || action === "armWait"
        || action === "setParent"
        || (action === "updateSession" && chatUpdateSessionMutatesSpawnKind(rawObjectArgs))
      )
    ) {
      const chatArgs = requireObjectArgsForScopedAdeAction(
        domain,
        action,
        argsList,
        hasScalarArg,
        rawObjectArgs,
      );
      const callerSessionId = asOptionalTrimmedString(session.identity.chatSessionId);
      const requestedSessionId = asOptionalTrimmedString(chatArgs.sessionId);
      const legacyCrossSessionSend = action === "sendMessage"
        && callerSessionId != null
        && requestedSessionId != null
        && requestedSessionId !== callerSessionId;
      let legacyBlankChildKickoff = false;
      if (legacyCrossSessionSend) {
        const targetParentSessionId = directParentSessionId(runtime, requestedSessionId);
        const agentChatService = runtime.agentChatService;
        if (targetParentSessionId === callerSessionId && agentChatService) {
          try {
            const transcript = await agentChatService.getChatTranscript({
              sessionId: requestedSessionId,
              limit: 1,
              maxChars: 200,
            });
            legacyBlankChildKickoff = transcript.totalEntries === 0;
          } catch {
            // Compatibility routing is fail-closed. A target that cannot prove
            // it is the caller's still-blank child keeps the normal scope denial.
          }
        }
      }
      const legacyMessageSession = service.messageSession;
      if (
        legacyBlankChildKickoff
        && typeof legacyMessageSession === "function"
        && isAllowedAdeAction(domain, "messageSession")
      ) {
        // ADE <=1.2.41 created a fresh chat and then used `sendMessage` for its
        // kickoff. Newer scoped runtimes reserve that action for the caller's
        // own session, while `messageSession` is the deliberate peer-routing
        // contract. Preserve only the parent -> still-blank child kickoff; any
        // other cross-session use keeps the normal isolation denial.
        callable = legacyMessageSession;
        scopedObjectArgs = {
          ...chatArgs,
          kind: "auto",
        };
      } else {
        scopedObjectArgs = scopeChatAdeActionArgs(
          runtime,
          session,
          action,
          chatArgs,
        );
      }
    } else if (
      !callerIsCto
      && domain === "session"
      && SCOPED_CHAT_ACTIONS.has(action)
    ) {
      scopedObjectArgs = scopeChatAdeActionArgs(
        runtime,
        session,
        action,
        requireObjectArgsForScopedAdeAction(domain, action, argsList, hasScalarArg, rawObjectArgs),
        "session",
      );
    } else if (!callerIsCto && domain === "search" && action === "query") {
      scopedObjectArgs = scopeSearchAdeActionArgs(
        session,
        requireObjectArgsForScopedAdeAction(domain, action, argsList, hasScalarArg, rawObjectArgs),
      );
    } else if (
      domain === "built_in_browser"
      && (
        action === BUILT_IN_BROWSER_ACKNOWLEDGE_REMOTE_REQUEST_METHOD
        // The same gate for a desktop's answer to a browser command this
        // machine sent it: an agent must not be able to write the result its
        // own `ade browser` call is about to read.
        || action === BUILT_IN_BROWSER_REPLY_REMOTE_CALL_METHOD
      )
    ) {
      // Not a browser action. This machine has no desktop attached, so a
      // `browser open` here was published to whichever desktop holds a remote
      // pin on this lane; this is that desktop saying it took it. It reaches
      // nothing on this machine and grants nothing. User-clients-only: an agent
      // must not be able to forge the outcome its own CLI is about to print.
      if (!isUserClient) {
        builtInBrowserAccessDenied(`run_ade_action:${domain}.${action}`);
      }
      scopedObjectArgs = requireObjectArgsForScopedAdeAction(
        domain,
        action,
        argsList,
        hasScalarArg,
        rawObjectArgs,
      );
    } else if (domain === "mac_desktop" && !isUserClient) {
      // Every action on the domain, including `getStatus`: the status read is
      // what tells a caller whether the lease is free and who holds it, and it
      // takes the same `chatSessionId`. No CTO carve-out — an elevated run/step
      // identity has no chat of its own to act as, so it acts as nobody. User
      // clients are branched around entirely rather than returned early from the
      // scoping function, so this adds no object-args requirement to a surface
      // that was already free to call the domain however it liked.
      let macDesktopArgs = requireObjectArgsForScopedAdeAction(domain, action, argsList, hasScalarArg, rawObjectArgs);
      let workCopyLaneId: string | null = null;
      // A chat on another machine with no lane here: its work copy's lane is
      // its lane (`ade screen … --machine`).
      if (isRecord(macDesktopArgs.remoteWork)) {
        const remote = remoteWorkSurfaceScope(runtime, session, domain, action, macDesktopArgs, {
          laneFree: MAC_DESKTOP_READ_ONLY_ACTIONS,
          copyMaking: MAC_DESKTOP_WORK_COPY_MAKING_ACTIONS,
          codeSync: NO_CODE_SYNC_ACTIONS,
          // The screen (Mac, Windows or Linux Desktop) is named by this
          // machine's platform; the caller's machine runs another one.
          extraAnswer: { platform: process.platform },
        });
        const refusal = MAC_DESKTOP_REMOTE_REFUSED_ACTIONS[action];
        if (refusal) scopeAccessDenied(refusal, `run_ade_action:mac_desktop.${action}`);
        macDesktopArgs = remote.args;
        workCopyLaneId = remote.laneId;
        const prepare = remote.prepare;
        // Readied last, right before the call, so a refusal on the way leaves
        // nothing busy; busy until the call returns.
        if (prepare) {
          prepareBeforeCall = async () => {
            afterScopedCall = await prepare();
          };
        }
        transformScopedResult = remote.answer;
      }
      scopedObjectArgs = scopeMacDesktopAdeActionArgs(
        runtime,
        session,
        isUserClient,
        action,
        macDesktopArgs,
        workCopyLaneId,
      );
    } else if (domain === "mac_desktop" && isUnboundAdeCliCaller(session)) {
      // A user client by shape, but possibly an agent whose shell has no chat
      // identity (OpenCode). It may not act as any chat or controller, and it
      // is placed by the lane worktree it stands in; see the function.
      scopedObjectArgs = await scopeUnboundMacDesktopAdeActionArgs(
        runtime,
        session,
        action,
        requireObjectArgsForScopedAdeAction(domain, action, argsList, hasScalarArg, rawObjectArgs),
        toolArgs.callerRoot,
      );
    } else if (
      domain === "mac_desktop"
      && isUserClient
      && !argsList
      && !hasScalarArg
      && isTrustedChatlessAdeCliCaller(session)
    ) {
      // The user's own terminal with no chat: one stable holder of its own,
      // so the shared Windows seat it started is one it can drive.
      scopedObjectArgs = scopeTrustedChatlessMacDesktopAdeActionArgs(rawObjectArgs);
    } else if (domain === "app_control" && !isUserClient) {
      // A bound agent acts only on its chat's lane session, as its own chat.
      let appControlArgs = requireObjectArgsForScopedAdeAction(domain, action, argsList, hasScalarArg, rawObjectArgs);
      let workCopyLaneId: string | null = null;
      // A chat on another machine with no lane here: its work copy's lane is
      // its lane (`ade app-control … --machine`); a launch runs the caller's code.
      if (isRecord(appControlArgs.remoteWork)) {
        const remote = remoteWorkSurfaceScope(runtime, session, domain, action, appControlArgs, {
          laneFree: APP_CONTROL_LANE_FREE,
          copyMaking: APP_CONTROL_WORK_COPY_MAKING_ACTIONS,
          codeSync: APP_CONTROL_WORK_COPY_CODE_SYNC_ACTIONS,
          // `launch --force` replaces the running app, whose terminal would otherwise refuse the sync.
          replacingApp: APP_CONTROL_WORK_COPY_CODE_SYNC_ACTIONS.has(action) && appControlArgs.force === true,
        });
        const { cwd: callerCwd, ...withoutCwd } = remote.args;
        // The caller's `--cwd` is the same folder in the copy, which exists
        // only once it is readied; with no copy to find it in it is dropped.
        appControlArgs = withoutCwd;
        workCopyLaneId = remote.laneId;
        const prepare = remote.prepare;
        const laneId = remote.laneId;
        if (prepare && laneId) {
          prepareBeforeCall = async () => {
            const done = await prepare();
            // A refused `--cwd` must not leave the copy busy: the call's
            // `finally` that frees it is not reached from here.
            try {
              const cwd = remoteWorkLaunchCwd(runtime, laneId, callerCwd);
              if (cwd) scopedObjectArgs = { ...scopedObjectArgs, cwd };
            } catch (error) {
              done();
              throw error;
            }
            afterScopedCall = done;
          };
        }
        transformScopedResult = remote.answer;
      }
      scopedObjectArgs = scopeAppControlAdeActionArgs(
        runtime,
        session,
        action,
        appControlArgs,
        workCopyLaneId,
      );
    } else if (domain === "app_control" && isUnboundAdeCliCaller(session)) {
      // Placed by the lane worktree it stands in, and acting as no chat.
      scopedObjectArgs = await scopeUnboundAppControlAdeActionArgs(
        runtime,
        session,
        action,
        requireObjectArgsForScopedAdeAction(domain, action, argsList, hasScalarArg, rawObjectArgs),
        toolArgs.callerRoot,
      );
    } else if (domain === "ios_simulator" && (!isUserClient || isUnboundAdeCliCaller(session))) {
      // Agent callers use only their own lane's device; see the function.
      let appleArgs = requireObjectArgsForScopedAdeAction(domain, action, argsList, hasScalarArg, rawObjectArgs);
      // A chat on another machine with no lane here: its work copy stands in
      // for the lane (build root and device owner).
      if (isRecord(appleArgs.remoteWork)) {
        // Checked first, so a chat on this machine is told why, not refused a lane it never named.
        const remote = remoteWorkDeviceScope(runtime, session, appleArgs);
        appleArgs = { ...remote.rest, laneId: remote.laneId };
        // Readied last, right before the call, so a refusal on the way leaves
        // nothing busy; busy until the call returns (a build runs for its length).
        prepareBeforeCall = async () => {
          afterScopedCall = await remote.prepare();
        };
        // The caller's machine learns which lane here is its work copy, so its
        // views can show this simulator.
        transformScopedResult = remote.withWorkCopy;
      } else if ((action === "getStatus" || action === "deviceList") && !asOptionalTrimmedString(appleArgs.laneId)) {
        // A status read or a device list from a chat on another machine (it
        // sends no `remoteWork`: a read makes no copy) is about that chat's
        // lane here, its work copy's, when there is one: its own device, not
        // whichever simulator this Mac has booted, and `mine` on the device it
        // made. With no copy it stays the machine's.
        const owner = asOptionalTrimmedString(session.identity.chatSessionId);
        const copyLaneId = owner && parseForeignCallerSessionId(owner) ? remoteWorkLaneIdFor(owner) : null;
        if (copyLaneId && findRemoteWorkCopyForLane(runtime.projectRoot, copyLaneId)) {
          appleArgs = { ...appleArgs, laneId: copyLaneId };
        }
      }
      scopedObjectArgs = isUserClient
        ? await scopeUnboundAppleAdeActionArgs(runtime, session, action, appleArgs, toolArgs.callerRoot)
        : scopeAppleAdeActionArgs(runtime, session, action, appleArgs);
    } else if (domain === "android_emulator" && (!isUserClient || isUnboundAdeCliCaller(session))) {
      // Agent callers use only their own lane's emulator; see the function.
      let androidArgs = requireObjectArgsForScopedAdeAction(domain, action, argsList, hasScalarArg, rawObjectArgs);
      // A chat on another machine with no lane here: its work copy stands in
      // for the lane (the emulator's owner and the screenshot root).
      if (isRecord(androidArgs.remoteWork)) {
        // Used as it is, made at the caller's commit when missing; an install
        // or launch that builds or reads an APK gets the caller's code first.
        // Status and the AVD list make no copy; a stop, an input or a
        // screenshot with no copy here has no device to act on.
        const remote = remoteWorkSurfaceScope(runtime, session, domain, action, androidArgs, {
          laneFree: ANDROID_LANE_FREE,
          copyMaking: ANDROID_COPY_MAKING_ACTIONS,
          codeSync: ANDROID_CODE_SYNC,
        });
        androidArgs = remote.laneId ? { ...remote.args, laneId: remote.laneId } : remote.args;
        const prepare = remote.prepare;
        // Busy until the call returns (a boot runs for its length).
        if (prepare) {
          prepareBeforeCall = async () => {
            afterScopedCall = await prepare();
          };
        }
        // The caller's machine learns which lane here is its work copy, so
        // its views can show this emulator.
        transformScopedResult = remote.answer;
      }
      scopedObjectArgs = isUserClient
        ? await scopeUnboundAndroidAdeActionArgs(runtime, session, action, androidArgs, toolArgs.callerRoot)
        : scopeAndroidAdeActionArgs(runtime, session, action, androidArgs);
    } else if (
      domain === "work_tools"
      && (!callerIsCto || WORK_TOOLS_ALWAYS_SCOPED_ACTIONS.has(action))
    ) {
      // The CTO carve-out is a READ carve-out. `setActiveTool` is this domain's
      // one write, so it goes through the scoping function whatever the role and
      // is gated there on user clients — see that function's doc comment for
      // which elevated caller this actually catches. `show` and
      // `acknowledgeShow` are scoped for every role for the same reason.
      scopedObjectArgs = scopeWorkToolsAdeActionArgs(
        runtime,
        session,
        action,
        isUserClient,
        requireObjectArgsForScopedAdeAction(domain, action, argsList, hasScalarArg, rawObjectArgs),
      );
    } else if (domain === "built_in_browser" && action === "endHandoff") {
      // Tripwire, not a live path. Hand-back is the human's move, not the
      // agent's: `endHandoff` is NOT on the desktop-bridge allowlist, and
      // `ADE_ACTION_ALLOWLIST.built_in_browser` is spread straight from that
      // list, so `runTool` rejects the action before this branch can run. The
      // desktop renderer reaches hand-back through local IPC and ignores any
      // runtime pin. This stays so that if `endHandoff` is ever put back on the
      // bridge allowlist it lands user-clients-only rather than open — an agent
      // asking for it would be ending the sign-in it itself asked a person to
      // perform. `startHandoff` / `waitForHandoff` stay on the normal path.
      if (!isUserClient) {
        builtInBrowserAccessDenied(`run_ade_action:${domain}.${action}`);
      }
      scopedObjectArgs = requireObjectArgsForScopedAdeAction(
        domain,
        action,
        argsList,
        hasScalarArg,
        rawObjectArgs,
      );
    } else if (domain === "built_in_browser") {
      // Saved logins are filled only through `passwords.signin`, which records
      // the use in Activity and the chat; never as a bare browser action.
      if (action === "signin" || action === "signup") {
        throw new JsonRpcError(JsonRpcErrorCode.policyDenied, `Use \`daex browser ${action}\` (the \`passwords.${action}\` action).`);
      }
      // Decided once, here: the scoping authorizes the call for this
      // destination and stamps it, and the router obeys the stamp. Asking
      // again at dispatch would let an attachment that ended (or began) in
      // between send the call somewhere it was not authorized for.
      const callerChat = asOptionalTrimmedString(session.identity.chatSessionId);
      const userBrowserCall = isUserBrowserRuntimeMethod(action)
        || Boolean(runtime.userBrowserAttachService?.routes(callerChat, action));
      const browserArgs = requireObjectArgsForScopedAdeAction(domain, action, argsList, hasScalarArg, rawObjectArgs);
      scopedObjectArgs = userBrowserCall
        ? scopeUserBrowserAdeActionArgs(runtime, session, action, browserArgs)
        : scopeBuiltInBrowserAdeActionArgs(runtime, session, action, browserArgs);
      // The allowlist and the scoping above are both behind us, so reaching this
      // line means a real, exposed browser action is about to run. The desktop
      // records presence itself (it is the only side that sees tabs close and
      // recordings end); this tells the Work-tools mirror that every client's
      // copy just went stale, so a phone learns an agent picked up the browser
      // without waiting for its next poll.
      //
      // Fired on BOTH edges, matching the desktop bridge. A `wait`, a slow
      // navigate or a long `observe` is exactly the stretch a person is trying
      // to explain, and firing only after the dispatch left the phone saying
      // nobody was browsing for the whole of it. A call that throws did nothing
      // to any browser, so the failure path retracts — but only when this call
      // is what opened the window, so one failure inside a busy agent's stream
      // cannot retract presence the rest of that stream still justifies.
      //
      // Only for a chat: presence says which chat is browsing, and a chatless
      // caller (the user's own terminal) is not an agent. Acting in the user's
      // own browser is not ADE's browser in use either.
      const presenceChatSessionId = userBrowserCall ? null : asOptionalTrimmedString(scopedObjectArgs.chatSessionId);
      if (presenceChatSessionId) {
        const presenceArgs = {
          laneId: asOptionalTrimmedString(scopedObjectArgs.laneId),
          chatSessionId: presenceChatSessionId,
        };
        const opened = runtime.workToolsStateService?.noteAgentBrowserActivity(presenceArgs)
          ?? null;
        if (opened?.started) {
          // Guarded by the sequence that opening edge returned: a concurrent
          // command from the same chat that re-armed the window in between is a
          // live agent, and wiping it here would drop presence on the phone
          // while the desktop's own guarded tracker stayed lit.
          undoBrowserActivityOnFailure = () => {
            runtime.workToolsStateService?.clearAgentBrowserActivity({
              ...presenceArgs,
              sequence: opened.sequence,
            });
          };
        }
        noteBrowserActivityOnSuccess = () => {
          runtime.workToolsStateService?.noteAgentBrowserActivity(presenceArgs);
        };
      }
    } else if (!callerIsCto && domain === "external-sessions" && !isUnboundAdeCliCaller(session)) {
      const externalArgs = requireObjectArgsForScopedAdeAction(domain, action, argsList, hasScalarArg, rawObjectArgs);
      if (action === "list") {
        const scoped = scopeExternalSessionsListArgs(runtime, session, externalArgs);
        const rawResult = await (callable as (args?: Record<string, unknown>) => Promise<unknown>).call(
          service,
          scoped.scopedArgs,
        );
        result = filterExternalSessionSummariesForLane(
          rawResult,
          await externalSessionLaneOwnership(runtime, scoped.laneId),
        );
        scopedResultHandled = true;
      } else if (action === "import") {
        scopedObjectArgs = await scopeExternalSessionsImportArgs(runtime, session, externalArgs);
      } else if (action === "getDetail") {
        scopedObjectArgs = await scopeExternalSessionsGetDetailArgs(runtime, session, externalArgs);
      } else {
        externalSessionsAccessDenied(`run_ade_action:${domain}.${action}`);
      }
    }
    if (domain === "lane_share") {
      // Only the runtime says who calls (`laneShareCallerOf` in the action
      // registry): a person at the desktop, by the same test as user-only
      // actions, or an agent (the `ade` CLI, an agent's shell, ADE MCP,
      // another machine's brain). Any value the caller sent is dropped.
      // Positional arguments would skip the stamp, so the domain takes one
      // object argument from every caller.
      if (argsList || hasScalarArg) {
        throw new JsonRpcError(JsonRpcErrorCode.invalidParams, `lane_share.${action} takes one object argument.`);
      }
      // A read-only ADE MCP connection runs the CLI as role agent, full
      // access as cto (remoteMcpRunner). The command policy refuses its
      // writes first; this holds even if a flag gets past that parse.
      if (session.identity.remoteMcpConnectionId && session.identity.role !== "cto" && action !== "list") {
        throw new JsonRpcError(
          JsonRpcErrorCode.policyDenied,
          "This DAEX MCP connection is read-only, so it can list a lane's shares but not make or stop one. Ask the person for full access in DAEX Settings → DAEX MCP.",
        );
      }
      const { callerClass: _callerSent, ...shareArgs } = scopedObjectArgs;
      scopedObjectArgs = { ...shareArgs, callerClass: mayUseUserOnlyActions(session) ? "person" : "agent" };
    }
    if (domain === "chat" && RUNTIME_ACTOR_CHAT_ACTIONS.has(action)) {
      // Only the runtime says who is calling (`AgentChatRuntimeActor`): any
      // value the caller sent is dropped. An agent's create, update or fork is
      // capped at its own chat's permission level; the user's clients are not.
      // Positional args would skip the stamp, so a non-user caller must send
      // one object.
      // A card answer is the person's only from the desktop (the phone and web
      // reach it over sync, which never sets the flag below). A plain `ade`
      // shell may be an agent's, as for `sentByUser`: its answer is delivered
      // but not attributed to the person.
      const unattributedAnswer = action === "respondToInput" && !mayUseUserOnlyActions(session);
      if ((!isUserClient || unattributedAnswer) && (argsList || hasScalarArg)) {
        throw new JsonRpcError(
          JsonRpcErrorCode.invalidParams,
          `run_ade_action:chat.${action} takes one object argument.`,
        );
      }
      const actor = await callerRuntimeActor(runtime, session, isUserClient);
      scopedObjectArgs = stampChatRuntimeActor(action, scopedObjectArgs, actor);
      if (action === "respondToInput") {
        const { unattributed: _callerSent, ...answerArgs } = scopedObjectArgs;
        scopedObjectArgs = unattributedAnswer ? { ...answerArgs, unattributed: true } : answerArgs;
      }
      if (action === "launchCli" && actor?.kind === "agent") {
        // A terminal agent has no chat record to clamp later, so its
        // permission word (full-auto when omitted) is capped here, and so are
        // Droid's, Muse's and Devin's own modes, which win over the word when
        // the CLI starts. A value that is no mode is dropped, as
        // `launchAgentChatCli` would drop it.
        const ceiling = await agentCliPermissionCeiling(runtime, session, null);
        if (ceiling) {
          const {
            droidPermissionMode: droid,
            musePermissionMode: muse,
            devinPermissionMode: devin,
            ...launchArgs
          } = scopedObjectArgs;
          scopedObjectArgs = {
            ...launchArgs,
            permissionMode: clampGenericPermissionMode(
              asOptionalTrimmedString(scopedObjectArgs.permissionMode) ?? "full-auto",
              ceiling,
            ),
            ...clampCliNativePermissionModes({
              droidPermissionMode: isAgentChatDroidPermissionMode(droid) ? droid : null,
              musePermissionMode: isMusePermissionMode(muse) ? muse : null,
              devinPermissionMode: isAgentChatDevinPermissionMode(devin) ? devin : null,
            }, ceiling),
          };
        }
      }
    }
    if ((domain === "ios_simulator" || domain === "android_emulator") && action === "deviceLease" && !argsList && !hasScalarArg) {
      // Set here, never taken from the caller: a killed `ade apple lease
      // --wait` leaves the line instead of winning a turn nobody will use.
      const { connectionSignal: _callerSupplied, ...leaseArgs } = scopedObjectArgs;
      scopedObjectArgs = session.connectionSignal ? { ...leaseArgs, connectionSignal: session.connectionSignal } : leaseArgs;
    }
    // Who makes a lane is the runtime's to say (`callerLaneCreator`); a value
    // the caller sent is replaced, in the object args or in a positional
    // call's first argument when that is an object.
    let dispatchArgsList = argsList;
    if (
      ((domain === "lane" && (action === "create" || action === "importBranch")) || (domain === "chat" && action === "startLaunch"))
      && !hasScalarArg
    ) {
      if (!argsList) {
        scopedObjectArgs = { ...scopedObjectArgs, createdBy: await callerLaneCreator(runtime, session) };
      } else if (isRecord(argsList[0])) {
        dispatchArgsList = [{ ...argsList[0], createdBy: await callerLaneCreator(runtime, session) }, ...argsList.slice(1)];
      }
    }
    // Last, on the very object dispatched (positional args were refused above).
    if (personMarkedDraftAction) scopedObjectArgs = withDraftPersonMark(session, scopedObjectArgs);
    const drivenDevice = isUserClient
      ? null
      : domain === "ios_simulator" && APPLE_AGENT_DRIVING_ACTIONS.has(action)
        ? "apple"
        : domain === "mac_desktop" && MAC_DESKTOP_AGENT_DRIVING_ACTIONS.has(action)
          ? "mac-desktop"
          : domain === "app_control" && APP_CONTROL_AGENT_DRIVING_ACTIONS.has(action)
            ? "app-control"
            : domain === "android_emulator" && ANDROID_AGENT_DRIVING_ACTIONS.has(action)
              ? "android"
              : null;
    // The session's "tool in use" mark (`sessionToolUseRecord.ts`). A chat or
    // a tracked CLI session alike: both reach here with their own id.
    const toolUseSessionId = isUserClient ? null : asOptionalTrimmedString(session.identity.chatSessionId);
    const usedTool: SessionToolUseTool | null = !toolUseSessionId
      ? null
      : drivenDevice === "apple"
        ? "ios-simulator"
        : drivenDevice === "android"
          ? "android-emulator"
          : drivenDevice === "mac-desktop"
            ? "desktop"
            : drivenDevice === "app-control"
              ? "app-control"
              : domain === "built_in_browser" && noteBrowserActivityOnSuccess
                ? "browser"
                : domain === "cloud_phone" && CLOUD_PHONE_SPEND_ACTIONS.has(action)
                  ? "cloud-iphone"
                  : null;
    // Noted as the call starts, so a slow first call (a navigation, a wait)
    // shows its mark while it runs; a call that fails takes it back.
    const settleToolUse = toolUseSessionId && usedTool
      ? runtime.sessionToolUse?.startUse({
        sessionId: toolUseSessionId,
        tool: usedTool,
        ...(usedTool === "desktop" ? { desktopKind: hostDesktopKind() } : {}),
      })
      : undefined;
    try {
      if (prepareBeforeCall) await prepareBeforeCall();
    } catch (error) {
      settleToolUse?.(false);
      throw error;
    }
    try {
      if (!scopedResultHandled) {
        // Keep in step with `firstDispatchedAdeActionArg`, which guards read.
        if (dispatchArgsList) {
          result = await (callable as (...params: unknown[]) => Promise<unknown>).apply(service, dispatchArgsList);
        } else if (hasScalarArg) {
          result = await (callable as (arg: unknown) => Promise<unknown>).call(service, toolArgs.arg);
        } else {
          result = await (callable as (args?: Record<string, unknown>) => Promise<unknown>).call(
            service,
            Object.keys(scopedObjectArgs).length > 0 ? scopedObjectArgs : undefined,
          );
        }
      }
    } catch (error) {
      undoBrowserActivityOnFailure?.();
      settleToolUse?.(false);
      // A stop that failed still ended the recording in the desktop app.
      if (domain === "built_in_browser" && action === "stopRecording") noteBrowserRecording(session, false);
      throw error;
    } finally {
      afterScopedCall?.();
      // A lease taken or let go, or the cloud iPhone's holder moved: the rows
      // whose marks that changes are pushed (`sessionToolUseRecord.ts`).
      if (domain === "cloud_phone") noteCloudPhoneHolderMayHaveMoved();
      else if (SESSION_TOOL_HOLD_DOMAINS.has(domain)) runtime.sessionToolUse?.refreshHolds();
    }
    settleToolUse?.(true);
    noteBrowserActivityOnSuccess?.();
    // A browser recording runs in the desktop app. The chat's "Recording"
    // status lives here, so the start and the stop are noted as they pass.
    if (domain === "built_in_browser" && (action === "startRecording" || action === "stopRecording")) {
      noteBrowserRecording(session, action === "startRecording");
    }
    await rememberCaptureActionResult(runtime, domain, action, result, session);
    if (transformScopedResult) result = transformScopedResult(result);
    // Any model-driven caller, whatever its role (a CTO, a run, an outside AI
    // app on ADE MCP), reads the screen as text; a person's client keeps the grid.
    if (domain === "terminal" && action === "preview" && activityCaller(session) === "agent") result = agentTerminalPreview(result);
    if (domain === "pty" && (action === "resumeSession" || action === "sendToSession") && isRecord(result) && result.resumed === true) {
      const sessionId = typeof result.sessionId === "string"
        ? result.sessionId
        : typeof scopedObjectArgs.sessionId === "string"
          ? scopedObjectArgs.sessionId
          : null;
      if (sessionId) {
        try {
          runtime.agentChatService?.notifyParentOfCliChildSpawn?.(sessionId, { resumed: true });
        } catch (error) {
          runtime.logger?.warn?.("pty.resume_parent_notify_failed", {
            sessionId,
            error: error instanceof Error ? error.message : String(error),
          });
        }
      }
    }
    if (domain === "app_control") {
      // Coarse usage facts only: the outcome, never the lane, chat or app. A
      // recording counts once it was filed as proof.
      if (drivenDevice === "app-control") {
        captureAppControlAnalytics({ analytics: runtime.productAnalyticsService, outcome: "agent_drove" });
      } else if (action === "stopRecording" && isRecord(result) && typeof result.proofArtifactId === "string") {
        captureAppControlAnalytics({ analytics: runtime.productAnalyticsService, outcome: "recorded" });
      }
    }
    if (drivenDevice) {
      // An agent just drove its chat's device or lane display. The desktop
      // showing that chat may float it if the user has not turned that off.
      const chatSessionId = asOptionalTrimmedString(session.identity.chatSessionId);
      if (chatSessionId) {
        const activity = { chatSessionId, laneId: resolveChatSessionLaneId(runtime, session) ?? null };
        if (drivenDevice === "apple") runtime.workToolsStateService?.noteAgentAppleActivity?.(activity);
        else if (drivenDevice === "app-control") runtime.workToolsStateService?.noteAgentAppControlActivity?.(activity);
        else if (drivenDevice === "android") runtime.workToolsStateService?.noteAgentAndroidActivity?.(activity);
        else runtime.workToolsStateService?.noteAgentMacDesktopActivity?.(activity);
      }
    }
    if (domain === "account" && action === "status") {
      result = scopeAccountStatusForRole(result, callerCtx.role);
    }
    const record = isRecord(result) ? result : null;
    const statusHints = {
      operationId: typeof record?.operationId === "string" ? record.operationId : null,
      testRunId: typeof record?.id === "string" && domain === "tests" ? record.id : null,
      chatSessionId: typeof record?.sessionId === "string" ? record.sessionId : null,
      runId: typeof record?.runId === "string" ? record.runId : null,
    };
    // Analytics control-plane calls are plumbing, not user product activity.
    // Recording capture/flush/consent here would recursively manufacture
    // feature-usage rows (and signal-exit flushes could consume event quota).
    if (isUserClient && domain !== "analytics") {
      const requestedSessionId = typeof scopedObjectArgs.sessionId === "string"
        ? scopedObjectArgs.sessionId
        : null;
      recordUsageInteraction(runtime.db, {
        projectId: runtime.projectId,
        client: usageClientSurfaceFromRpcName(session.clientName),
        action: usageActionFromRpcDomain(domain, action),
        feature: domain,
        sessionId: statusHints.chatSessionId ?? requestedSessionId,
        analyticsEligible: runtime.productAnalyticsService?.getStatus().effective === true,
      });
    }
    return {
      domain,
      action,
      result,
      statusHints,
    };
  }

  if (name === "start_cli_session") {
    const laneId = assertNonEmptyString(toolArgs.laneId, "laneId");
    const requestedChatSessionId = asOptionalTrimmedString(toolArgs.chatSessionId);
    const provider = parseCliSessionProvider(toolArgs.provider);
    const requestedPermissionMode = parseCliSessionPermissionMode(toolArgs.permissionMode);
    const requestedDroidPermissionMode = parseCliSessionDroidPermissionMode(toolArgs.droidPermissionMode);
    if (requestedDroidPermissionMode && provider !== "droid") {
      throw new JsonRpcError(
        JsonRpcErrorCode.invalidParams,
        "droidPermissionMode is only supported for Droid CLI sessions.",
      );
    }
    const requestedMusePermissionMode = parseCliSessionMusePermissionMode(toolArgs.musePermissionMode);
    if (requestedMusePermissionMode && provider !== "muse") {
      throw new JsonRpcError(
        JsonRpcErrorCode.invalidParams,
        "musePermissionMode is only supported for Muse CLI sessions.",
      );
    }
    const requestedDevinPermissionMode = parseCliSessionDevinPermissionMode(toolArgs.devinPermissionMode);
    if (requestedDevinPermissionMode && provider !== "devin") {
      throw new JsonRpcError(
        JsonRpcErrorCode.invalidParams,
        "devinPermissionMode is only supported for Devin CLI sessions.",
      );
    }
    const orchestrationParentSessionId = toolArgs.orchestrationParentSessionId == null
      ? null
      : assertNonEmptyString(toolArgs.orchestrationParentSessionId, "orchestrationParentSessionId");
    if (!callerHasRoleAtLeast(session.identity.role, "cto") && !isUnboundAdeCliCaller(session)) {
      // Starting an agent CLI is agent work, not raw terminal access: like
      // `chat.launchCli` and `spawn_agent`, it may target any lane that exists,
      // and the permission cap below keeps the child at or under its caller.
      // What stays the caller's own is the chat it claims as owner and the
      // parent it reports to.
      const callerChatSessionId = asOptionalTrimmedString(session.identity.chatSessionId);
      if (requestedChatSessionId && requestedChatSessionId !== callerChatSessionId) {
        ptyAccessDenied("start_cli_session", session);
      }
      if (orchestrationParentSessionId && orchestrationParentSessionId !== callerChatSessionId) {
        ptyAccessDenied("start_cli_session", session);
      }
      // A plain shell is raw terminal access, which stays in the caller's
      // own lane; only an agent CLI (capped below) may go to another lane.
      // A caller with no chat of its own has no level for the cap to read,
      // so it stays in its lane too.
      if (provider === "shell" || !callerChatSessionId) {
        ensurePtyCreateAuthorized(runtime, session, "start_cli_session", {
          laneId,
          ...(requestedChatSessionId ? { chatSessionId: requestedChatSessionId } : {}),
        });
      }
      if (!resolveLaneWorktreePath(runtime, laneId)) {
        throw new JsonRpcError(
          JsonRpcErrorCode.invalidParams,
          `Requested lane '${laneId}' does not have an available worktree.`,
        );
      }
    }
    const callerActor = await callerRuntimeActor(runtime, session, isUserClientSession(session));
    // An agent's CLI child never runs above the agent, or above its parent.
    const cliCeiling = await agentCliPermissionCeiling(runtime, session, orchestrationParentSessionId);
    // A parented agent CLI with no kind is a subagent, as on every other launch
    // surface. A shell keeps no lineage; the shell check below refuses it.
    const spawnKind = parseCliSessionSpawnKind(toolArgs.spawnKind)
      ?? (orchestrationParentSessionId && isCliProvider(provider) ? "subagent" : null);
    const parentLevel = orchestrationParentSessionId
      ? runtime.agentChatService?.getPermissionCeiling?.({ parentSessionId: orchestrationParentSessionId })
      : null;
    const permissionNamed = Boolean(asOptionalTrimmedString(toolArgs.permissionMode))
      || Boolean(requestedDroidPermissionMode)
      || Boolean(requestedMusePermissionMode)
      || Boolean(requestedDevinPermissionMode);
    // Nothing named: the CLI starts where a chat launched the same way would
    // (an Auto or full-auto parent's subagent follows it; otherwise the project's
    // default, full access when unconfigured). The ceiling below still caps it.
    const defaultPermissionMode = permissionNamed
      ? requestedPermissionMode
      : spawnKind === "subagent" && (parentLevel === "full-auto" || parentLevel === "auto")
        ? parentLevel
        : configuredCliLaunchPermissionMode(runtime, provider) ?? requestedPermissionMode;
    // A mode the provider's CLI has no tier for (`auto` on Pi, Droid) runs as its nearest one.
    const permissionMode = clampLaunchProfilePermissionMode(provider, cliCeiling
      ? clampGenericPermissionMode(defaultPermissionMode, cliCeiling) as AgentChatPermissionMode
      : defaultPermissionMode);
    // Droid's, Muse's and Devin's own modes win over the word, so they are capped too.
    const requestedNativeModes = {
      droidPermissionMode: requestedDroidPermissionMode,
      musePermissionMode: requestedMusePermissionMode,
      devinPermissionMode: requestedDevinPermissionMode,
    };
    const {
      droidPermissionMode,
      musePermissionMode,
      devinPermissionMode,
    } = cliCeiling ? clampCliNativePermissionModes(requestedNativeModes, cliCeiling) : requestedNativeModes;
    // A parentless CLI launched by a bound agent records who launched it. This
    // is a passive fact: it does not nest the session or wake the launcher.
    // The CTO is not an agent launcher, so it records nothing here. Nor does
    // `--no-parent` (`noParent`), which asks for a CLI nothing links to the
    // agent's chat; it only removes the record, never adds one.
    const launchedBySessionId = !orchestrationParentSessionId
      && toolArgs.noParent !== true
      && isCliProvider(provider)
      && callerActor?.kind === "agent"
      ? callerActor.chatSessionId
      : null;
    const instanceId = toolArgs.instanceId == null
      ? null
      : assertNonEmptyString(toolArgs.instanceId, "instanceId");
    if (instanceId && provider !== "claude" && provider !== "codex") {
      throw new JsonRpcError(
        JsonRpcErrorCode.invalidParams,
        "instanceId names a Claude or Codex account on this machine; every other provider has a single identity per machine.",
      );
    }
    const presetId = toolArgs.presetId == null
      ? null
      : assertNonEmptyString(toolArgs.presetId, "presetId");
    const credentialId = toolArgs.credentialId == null
      ? null
      : assertNonEmptyString(toolArgs.credentialId, "credentialId");
    if (provider === "shell" && (orchestrationParentSessionId || spawnKind)) {
      throw new JsonRpcError(
        JsonRpcErrorCode.invalidParams,
        "Plain shell terminals do not record agent spawn lineage.",
      );
    }

    if (!orchestrationParentSessionId && spawnKind) {
      throw new JsonRpcError(
        JsonRpcErrorCode.invalidParams,
        "spawnKind requires orchestrationParentSessionId",
      );
    }
    try {
      validateLaunchProfilePermissionMode(provider, permissionMode);
    } catch (err) {
      throw new JsonRpcError(JsonRpcErrorCode.invalidParams, err instanceof Error ? err.message : String(err));
    }
    const cols = clampInteger(toolArgs.cols, DEFAULT_PTY_COLS, 20, 400);
    const rows = clampInteger(toolArgs.rows, DEFAULT_PTY_ROWS, 4, 200);
    const initialInput = asOptionalTrimmedString(toolArgs.initialInput)?.slice(0, 20_000) ?? null;
    const model = asOptionalTrimmedString(toolArgs.model) ?? asOptionalTrimmedString(toolArgs.modelId);
    if (!mayUseUserOnlyActions(session)) {
      assertCliLaunchModelNamed(model, provider);
      assertFullModelName(model, provider);
      // A Custom provider or route runs its own model; a different one named here
      // would be replaced silently, so it is refused as on `chat.launchCli`.
      assertLaunchModels("chat", "launchCli", { provider, model, presetId }, {
        readPresets: () => readHarnessPresetsFromMachine(resolveMachineAdeDir()),
      });
    }
    const reasoningEffort = asOptionalTrimmedString(toolArgs.reasoningEffort);
    const fastMode = asOptionalBoolean(toolArgs.fastMode) ?? asOptionalBoolean(toolArgs.codexFastMode);
    const initialInputMeta = deriveTrackedCliInitialInputSessionMeta({
      provider,
      title: asOptionalTrimmedString(toolArgs.title),
      initialInput,
    });
    const title = initialInputMeta.title || LAUNCH_PROFILE_TITLE[provider];
    const ptyService = runtime.ptyService;
    const preassignedSessionId = provider === "claude" ? randomUUID() : undefined;
    const laneWorktreePath = resolveLaneWorktreePath(runtime, laneId);
    const codexComputerUse = provider === "codex"
      ? await resolveCodexComputerUseMcpConfig()
      : null;

    // A named account wins; otherwise a new CLI session starts where a new
    // chat would. A preset or a stored key brings its own sign-in.
    const pickedInstanceId = !instanceId && !presetId && !credentialId && provider !== "shell"
      ? runtime.agentChatService?.pickNewCliSessionAccount(provider, model ?? null) ?? null
      : null;
    const launchInstance = resolveProviderInstanceForLaunch(provider, instanceId || pickedInstanceId);
    await prepareHarnessLaunch({ provider, presetId, credentialId });
    const trackedPreset = resolveTrackedCliPreset(provider, { presetId, credentialId });
    const userMcp = await resolveTrackedCliUserMcp({
      provider,
      cwd: laneWorktreePath,
      instance: launchInstance,
      presetEnv: trackedPreset?.preset?.env ?? null,
    });
    const launchPreset = trackedPreset?.preset;
    if (trackedPreset?.gateReason) {
      runtime.logger?.info?.("start_cli_session.preset_gated", {
        provider,
        reason: trackedPreset.gateReason,
      });
    }
    // Exported to the CLI process and named in its guidance, so it knows to
    // report back to the chat that started it.
    const spawnLineage: AgentSpawnLineage | null = isCliProvider(provider) && orchestrationParentSessionId
      ? { parentChatSessionId: orchestrationParentSessionId, spawnKind }
      : null;
    const launchFields: Partial<TrackedCliLaunchCommand> = (() => {
      if (provider === "shell") {
        return resolveCleanShellLaunchFields({
          platform: process.platform,
          shell: process.env.SHELL,
          comSpec: process.env.ComSpec,
        });
      }
      if (!isCliProvider(provider)) return {};
      return buildTrackedCliLaunchCommand({
        provider,
        permissionMode,
        sessionActivityReportingEnabled: runtime.sessionActivityReportingEnabled,
        ...(spawnLineage ? { spawnLineage } : {}),
        ...(droidPermissionMode ? { droidPermissionMode } : {}),
        ...(musePermissionMode ? { musePermissionMode } : {}),
        ...(devinPermissionMode ? { devinPermissionMode } : {}),
        sessionId: preassignedSessionId,
        model,
        reasoningEffort,
        fastMode,
        initialPrompt: initialInput,
        laneWorktreePath,
        ...(provider === "codex" ? { codexComputerUse } : {}),
        userMcp,
        // Resolved here rather than forwarded as an id: this process owns the
        // lane, so it is the one that can turn the id into a config home. The
        // shared resolver also owns the fallback — an id that no longer names
        // an account launches under the provider's default instead of failing.
        ...(launchInstance ? { instance: launchInstance } : {}),
        // Same rule for the preset: resolved in the process that owns the lane,
        // because only it can read this machine's key store. The CLI gate is
        // locked inside the resolver's caller — a gated harness gets no preset
        // and launches natively rather than half-configured.
        ...(launchPreset
          ? {
            preset: launchPreset,
            ...(trackedPreset?.model ? { model: trackedPreset.model } : {}),
          }
          : {}),
        machineGuidance: cloudMacCliGuidance(),
      });
    })();
    const toolType = LAUNCH_PROFILE_TOOL_TYPE[provider];
    const resumeMetadata: TerminalResumeMetadata | null = isCliProvider(provider)
      ? {
          provider,
          targetKind: provider === "codex" ? "thread" : "session",
          targetId: provider === "claude" ? preassignedSessionId ?? null : null,
          launch: {
            ...(parseTrackedCliLaunchConfig(launchFields.startupCommand ?? "", toolType) ?? {}),
            ...(launchInstance ? { instanceId: launchInstance.id } : {}),
            ...(presetId ? { presetId } : {}),
            ...(trackedPreset && !presetId && credentialId ? { credentialId } : {}),
          },
          ...(launchInstance ? { instanceId: launchInstance.id } : {}),
          ...(presetId ? { presetId } : {}),
          ...(trackedPreset && !presetId && credentialId ? { credentialId } : {}),
          ...(orchestrationParentSessionId ? { orchestrationParentSessionId } : {}),
          ...(launchedBySessionId ? { launchedBySessionId } : {}),
          ...(spawnKind ? { spawnKind } : {}),
        }
      : null;

    const created = await ptyService.create({
      ...(preassignedSessionId ? { sessionId: preassignedSessionId } : {}),
      ...(preassignedSessionId ? { allowNewSessionId: true } : {}),
      laneId,
      cols,
      rows,
      title,
      tracked: toolArgs.tracked !== false,
      toolType,
      ...(resumeMetadata ? { resumeMetadata } : {}),
      ...(spawnLineage ? { spawnLineage } : {}),
      ...(asOptionalTrimmedString(toolArgs.cwd) ? { cwd: asOptionalTrimmedString(toolArgs.cwd)! } : {}),
      ...(requestedChatSessionId ? { chatSessionId: requestedChatSessionId } : {}),
      ...launchFields,
      // Names the session from the person's prompt, wherever the launch put it.
      ...(isCliProvider(provider) && typeof initialInput === "string" && initialInput.trim() ? { firstPrompt: initialInput } : {}),
    });

    // True only when the prompt rode the launch's command line. A prompt the
    // terminal types once the CLI's prompt shows has not landed yet when this
    // returns, and may never (a dialog nobody answers): `initialInputPending`.
    const initialInputPending = Boolean(
      initialInput && isCliProvider(provider) && launchFields.initialInput !== undefined,
    );
    const initialInputWritten = Boolean(initialInput && isCliProvider(provider)) && !initialInputPending;

    const autoTitleApplied = Boolean(initialInputMeta.promptTitle) && title === initialInputMeta.promptTitle;
    // A title the caller named (`--title`) is the person's: no automatic
    // title (the CLI's own, an AI title) may replace it.
    const explicitTitleRequested = asOptionalTrimmedString(toolArgs.title);
    const explicitTitle = Boolean(explicitTitleRequested)
      && !isLaunchProfilePlaceholderTitle(explicitTitleRequested, provider)
      && title === explicitTitleRequested;
    if (initialInputMeta.goal || autoTitleApplied || explicitTitle) {
      const createdSession = runtime.sessionService.get(created.sessionId) as TerminalSessionSummary | null;
      const metaPatch: Parameters<typeof runtime.sessionService.updateMeta>[0] = {
        sessionId: created.sessionId,
        ...(initialInputMeta.goal && !createdSession?.goal?.trim().length ? { goal: initialInputMeta.goal } : {}),
        ...(autoTitleApplied ? { title: initialInputMeta.promptTitle!, manuallyNamed: false } : {}),
        ...(explicitTitle ? { manuallyNamed: true } : {}),
      };
      if (metaPatch.goal !== undefined || metaPatch.title !== undefined || metaPatch.manuallyNamed !== undefined) {
        runtime.sessionService.updateMeta(metaPatch);
      }
    }

    // A parented agent CLI is a PTY session, not a chat, so the chat create
    // path never tells the parent. Land the same spawn chip + subagent card a
    // chat child gets; the child's PTY exit closes that card later. After the
    // title/goal patch above, so the card is named like the sidebar row.
    if (isCliProvider(provider) && orchestrationParentSessionId) {
      try {
        runtime.agentChatService?.notifyParentOfCliChildSpawn?.(created.sessionId);
      } catch (error) {
        runtime.logger?.warn?.("start_cli_session.parent_notify_failed", {
          sessionId: created.sessionId,
          parentSessionId: orchestrationParentSessionId,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }

    const createdSession = runtime.sessionService.get(created.sessionId) as TerminalSessionSummary | null;
    const enrichedSession = createdSession ? ptyService.enrichSessions([createdSession])[0] ?? createdSession : createdSession;
    return {
      provider,
      laneId,
      title,
      permissionMode,
      droidPermissionMode: droidPermissionMode ?? null,
      musePermissionMode: musePermissionMode ?? null,
      ...(provider === "devin" ? { devinPermissionMode: devinPermissionMode ?? null } : {}),
      model: provider === "claude" ? model ?? null : null,
      ptyId: created.ptyId,
      sessionId: created.sessionId,
      startupCommand: launchFields.startupCommand ?? null,
      initialInputWritten,
      initialInputPending,
      session: enrichedSession ?? null,
    };
  }

  if (name === "send_to_session") {
    const sessionId = assertNonEmptyString(toolArgs.sessionId, "sessionId");
    const text = assertNonEmptyString(toolArgs.text, "text");
    const result = await runtime.ptyService.sendToSession({
      sessionId,
      text,
      cols: clampInteger(toolArgs.cols, DEFAULT_PTY_COLS, 20, 400),
      rows: clampInteger(toolArgs.rows, DEFAULT_PTY_ROWS, 4, 200),
    });
    if (result.resumed) {
      try {
        runtime.agentChatService?.notifyParentOfCliChildSpawn?.(result.sessionId, { resumed: true });
      } catch (error) {
        runtime.logger?.warn?.("pty.resume_parent_notify_failed", {
          sessionId: result.sessionId,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
    return result;
  }

  if (name === "get_ade_action_status") {
    const operationId = asOptionalTrimmedString(toolArgs.operationId);
    const testRunId = asOptionalTrimmedString(toolArgs.testRunId);
    const chatSessionId = asOptionalTrimmedString(toolArgs.chatSessionId);
    const prId = asOptionalTrimmedString(toolArgs.prId);
    const previousHash = asOptionalTrimmedString(toolArgs.previousHash);
    const waitForMs = Math.max(0, Math.min(120_000, Math.floor(asNumber(toolArgs.waitForMs, 0))));
    const pollIntervalMs = Math.max(100, Math.min(5_000, Math.floor(asNumber(toolArgs.pollIntervalMs, 800))));

    const collectStatusPayload = async (): Promise<Record<string, unknown>> => {
      const payload: Record<string, unknown> = {};
      if (operationId) {
        const operation = runtime.operationService.list({ limit: 500 }).find((entry) => entry.id === operationId) ?? null;
        payload.operation = operation;
      }
      if (testRunId) {
        const run = runtime.testService.listRuns({ limit: 200 }).find((entry) => entry.id === testRunId) ?? null;
        payload.testRun = run;
        if (run) payload.testRunLogTail = runtime.testService.getLogTail({ runId: testRunId, maxBytes: 16_000 });
      }
      if (chatSessionId && runtime.agentChatService) {
        payload.chatSession = await runtime.agentChatService.getSessionSummary(chatSessionId);
      }
      if (prId && runtime.prService) {
        payload.pr = {
          health: await runtime.prService.getPrHealth(prId),
          checks: await runtime.prService.getChecks(prId),
          reviews: await runtime.prService.getReviews(prId),
        };
      }
      return payload;
    };

    const hashPayload = (payload: Record<string, unknown>): string =>
      createHash("sha256").update(JSON.stringify(payload)).digest("hex");

    let payload = await collectStatusPayload();
    let hash = hashPayload(payload);
    if (previousHash && waitForMs > 0 && hash === previousHash) {
      const deadline = Date.now() + waitForMs;
      while (Date.now() < deadline && hash === previousHash) {
        await sleep(pollIntervalMs);
        payload = await collectStatusPayload();
        hash = hashPayload(payload);
      }
    }
    return {
      ...payload,
      hash,
      changed: previousHash ? hash !== previousHash : true,
    };
  }

  if (name === "get_link_ownership") {
    const none = { accountMachineKey: null, projectId: null };
    // A link names this project only for what is this project's, checked
    // here with the brain's own services: a chat it holds (on the lane the
    // link names), a lane it lists, a PR in its repository.
    const sessionId = asOptionalTrimmedString(toolArgs.sessionId);
    const laneId = asOptionalTrimmedString(toolArgs.laneId);
    const repo = asOptionalTrimmedString(toolArgs.repo)?.toLowerCase() ?? null;
    if (sessionId) {
      const chat = runtime.sessionService.get(sessionId);
      if (!chat) return none;
      if (laneId && chat.laneId && chat.laneId !== laneId) return none;
    } else if (laneId) {
      const lanes = await runtime.laneService.list({ includeArchived: true, includeStatus: false }).catch(() => []);
      if (!lanes.some((lane) => lane.id === laneId)) return none;
    }
    if (repo) {
      const own = await runtime.githubService?.getRepoOrThrow().catch(() => null);
      if (!own || `${own.owner}/${own.name}`.toLowerCase() !== repo) return none;
    }
    const ownership = localLinkOwnership(runtime.projectRoot, { logger: runtime.logger });
    return {
      accountMachineKey: ownership?.accountMachineKey ?? null,
      projectId: ownership?.projectId ?? null,
      // Additive: the account project of this folder, which links add (L33).
      ...(ownership?.accountProjectId ? { accountProjectId: ownership.accountProjectId } : {}),
    };
  }

  if (name === "list_lanes") {
    const includeArchived = asBoolean(toolArgs.includeArchived, false);
    const lanes = await runtime.laneService.list({ includeArchived });
    return {
      lanes: lanes.map((lane) => mapLaneSummary(lane as unknown as Record<string, unknown>))
    };
  }

  if (name === "get_lane_status") {
    const laneId = requireLaneIdForTool(runtime, session, toolArgs, "get_lane_status");
    return await buildLaneStatus(runtime, laneId);
  }

  if (name === "create_lane") {


    const nameArg = assertNonEmptyString(toolArgs.name, "name");
    assertNewLaneTemplateExists(runtime, toolArgs);
    const description = asOptionalTrimmedString(toolArgs.description);
    const branchName = asOptionalTrimmedString(toolArgs.branchName);
    const start = toolArgs.start == null ? null : normalizeLaneStart(toolArgs.start);
    if (toolArgs.start != null && !start) throw new JsonRpcError(JsonRpcErrorCode.invalidParams, "Invalid lane start.");
    let linearIssue: LaneLinearIssue | null = null;
    if (toolArgs.linearIssue !== undefined && toolArgs.linearIssue !== null) {
      if (typeof toolArgs.linearIssue !== "object" || Array.isArray(toolArgs.linearIssue)) {
        throw new JsonRpcError(
          JsonRpcErrorCode.invalidParams,
          "linearIssue must be a non-array object",
        );
      }
      linearIssue = parseLaneLinearIssue(toolArgs.linearIssue);
    }

    const branchVars = normalizeLaneBranchVarValues(toolArgs.branchVars);
    const lane = await runtime.laneService.create({
      name: nameArg,
      ...(description ? { description } : {}),
      ...(start ? { start } : {}),
      ...(branchName ? { branchName } : {}),
      ...(branchVars ? { branchVars } : {}),
      ...(linearIssue ? { linearIssue } : {}),
      createdBy: await callerLaneCreator(runtime, session),
    });

    const setup = await runNewLaneSetup(runtime, lane.id, toolArgs);
    return {
      lane: mapLaneSummary(lane as unknown as Record<string, unknown>),
      ...(setup ? { setup } : {}),
    };
  }

  if (name === "import_lane") {
    const branchRef = assertNonEmptyString(toolArgs.branchRef, "branchRef");
    assertNewLaneTemplateExists(runtime, toolArgs);
    const imported = await runtime.laneService.importBranch({
      branchRef,
      ...(asOptionalTrimmedString(toolArgs.name) ? { name: asOptionalTrimmedString(toolArgs.name)! } : {}),
      ...(asOptionalTrimmedString(toolArgs.description) ? { description: asOptionalTrimmedString(toolArgs.description)! } : {}),
      ...(asOptionalTrimmedString(toolArgs.baseBranch) ? { baseBranch: asOptionalTrimmedString(toolArgs.baseBranch)! } : {}),
      createdBy: await callerLaneCreator(runtime, session),
    });
    const setup = await runNewLaneSetup(runtime, imported.id, toolArgs);
    return {
      lane: mapLaneSummary(imported as unknown as Record<string, unknown>),
      ...(setup ? { setup } : {}),
    };
  }

  if (name === "check_conflicts") {
    const laneId = asOptionalTrimmedString(toolArgs.laneId);
    const laneIds = Array.isArray(toolArgs.laneIds)
      ? toolArgs.laneIds.map((entry) => asTrimmedString(entry)).filter(Boolean)
      : undefined;
    const assessment = await runtime.conflictService.runPrediction({
      ...(laneId ? { laneId } : {}),
      ...(laneIds && laneIds.length ? { laneIds } : {})
    });

    return {
      assessment
    };
  }

  if (name === "merge_lane") {
    const laneId = assertNonEmptyString(toolArgs.laneId, "laneId");
    const message = asOptionalTrimmedString(toolArgs.message);
    const deleteSourceLane = asBoolean(toolArgs.deleteSourceLane, false);

    const lanes = await runtime.laneService.list({ includeArchived: false });
    const source = lanes.find((entry) => entry.id === laneId);
    if (!source) {
      throw new JsonRpcError(JsonRpcErrorCode.invalidParams, `Lane not found: ${laneId}`);
    }
    const targetLaneId = assertNonEmptyString(toolArgs.targetLaneId, "targetLaneId");
    const target = runtime.laneService.getLaneBaseAndBranch(targetLaneId);
    const preHead = (await runGit(["rev-parse", "HEAD"], { cwd: target.worktreePath, timeoutMs: 8_000 })).stdout.trim() || null;

    const mergeArgs = ["merge", "--no-ff"];
    if (message) {
      mergeArgs.push("-m", message);
    }
    mergeArgs.push(source.branchRef);

    const mergeResult = await runGit(mergeArgs, {
      cwd: target.worktreePath,
      timeoutMs: 180_000
    });

    if (mergeResult.exitCode !== 0) {
      const unmerged = await runGit(["diff", "--name-only", "-z", "--diff-filter=U"], {
        cwd: target.worktreePath,
        timeoutMs: 12_000
      });
      const conflictedFiles = parseDiffNameOnly(unmerged.stdout);

      return {
        merged: false,
        status: "conflict",
        laneId,
        targetLaneId,
        conflictedFiles,
        error: mergeResult.stderr.trim() || mergeResult.stdout.trim() || "Merge failed"
      };
    }

    const postHead = (await runGit(["rev-parse", "HEAD"], { cwd: target.worktreePath, timeoutMs: 8_000 })).stdout.trim() || null;

    if (deleteSourceLane) {
      await runtime.laneService.delete({
        laneId,
        deleteBranch: false,
        force: false
      });
    }

    return {
      merged: true,
      status: "clean",
      laneId,
      targetLaneId,
      preHeadSha: preHead,
      postHeadSha: postHead,
      deleteSourceLane
    };
  }

  if (name === "ask_user") {
    ensureAskUserAllowed(session);

    const title = assertNonEmptyString(toolArgs.title, "title");
    const body = assertNonEmptyString(toolArgs.body, "body");
    const waitForResolutionMs = Math.max(0, Math.floor(asNumber(toolArgs.waitForResolutionMs, 0)));
    const structuredQuestions = Array.isArray(toolArgs.questions)
      ? toolArgs.questions.flatMap((rawQuestion, index) => {
          if (!rawQuestion || typeof rawQuestion !== "object") return [];
          const q = rawQuestion as Record<string, unknown>;
          const question = asOptionalTrimmedString(q.question);
          if (!question) return [];
          const options = Array.isArray(q.options)
            ? q.options.flatMap((rawOption) => {
                if (!rawOption || typeof rawOption !== "object") return [];
                const o = rawOption as Record<string, unknown>;
                const label = asOptionalTrimmedString(o.label);
                if (!label) return [];
                const value = asOptionalTrimmedString(o.value);
                const description = asOptionalTrimmedString(o.description);
                const preview = asOptionalTrimmedString(o.preview);
                const previewFormat = o.previewFormat === "markdown" || o.previewFormat === "html" ? o.previewFormat : undefined;
                return [{
                  label,
                  ...(value ? { value } : {}),
                  ...(description ? { description } : {}),
                  ...(o.recommended === true ? { recommended: true } : {}),
                  ...(preview ? { preview } : {}),
                  ...(previewFormat ? { previewFormat } : {}),
                }];
              })
            : undefined;
          const header = asOptionalTrimmedString(q.header);
          const defaultAssumption = asOptionalTrimmedString(q.defaultAssumption);
          const impact = asOptionalTrimmedString(q.impact);
          return [{
            id: asOptionalTrimmedString(q.id) ?? `question_${index + 1}`,
            ...(header ? { header } : {}),
            question,
            ...(options?.length ? { options } : {}),
            ...(q.multiSelect === true ? { multiSelect: true } : {}),
            ...(typeof q.allowsFreeform === "boolean" ? { allowsFreeform: q.allowsFreeform } : {}),
            ...(q.isSecret === true ? { isSecret: true } : {}),
            ...(defaultAssumption ? { defaultAssumption } : {}),
            ...(impact ? { impact } : {}),
          }];
        })
      : undefined;
    const summarizeAskUserDecision = (decision: string, responseText: string | null, answered: boolean): string | null => {
      const trimmed = typeof responseText === "string" ? responseText.trim() : "";
      if (trimmed.length) return trimmed;
      if (answered) return null;
      // Escape sends "cancel" and the card's decline button sends "decline";
      // both are the user saying no, so the model hears the same thing.
      if (decision === "cancel" || decision === "decline") return QUESTION_DECLINED_MODEL_MESSAGE;
      if (decision === "timeout") return "The question timed out before the user answered.";
      return "The user did not answer the question.";
    };
    const buildAskUserResult = (args: {
      awaitingUserResponse: boolean;
      blocking: boolean;
      outcome: "answered" | "declined" | "cancelled" | "timed_out";
      decision?: string;
      responseText?: string | null;
      answers?: Record<string, string[]>;
    }): Record<string, unknown> => ({
      decision: args.decision ?? (args.outcome === "answered" ? "accept" : args.outcome),
      outcome: args.outcome,
      resolved: !args.awaitingUserResponse,
      answered: args.outcome === "answered",
      declined: args.outcome === "declined",
      cancelled: args.outcome === "cancelled",
      timedOut: args.outcome === "timed_out",
      awaitingUserResponse: args.awaitingUserResponse,
      blocking: args.blocking,
      answers: args.answers ?? {},
      responseText: args.responseText ?? null,
    });

    const serverChatSessionId = callerCtx.chatSessionId;
    const clientChatSessionId = session.identity.chatSessionId;
    if (clientChatSessionId && serverChatSessionId && clientChatSessionId !== serverChatSessionId) {
      throw new JsonRpcError(
        JsonRpcErrorCode.invalidParams,
        "ask_user: client-supplied chatSessionId does not match server-authorized session.",
      );
    }
    const chatSessionId = serverChatSessionId ?? clientChatSessionId;
    if (!chatSessionId || !runtime.agentChatService) {
      throw new JsonRpcError(
        JsonRpcErrorCode.invalidParams,
        "ask_user requires an active chat session (chatSessionId).",
      );
    }

    const inputPromise = runtime.agentChatService.requestChatInput({
      chatSessionId,
      title,
      body,
      ...(structuredQuestions?.length ? { questions: structuredQuestions } : {}),
    });
    const result = waitForResolutionMs > 0
      ? await Promise.race([
          inputPromise,
          new Promise<null>((resolve) => setTimeout(() => resolve(null), waitForResolutionMs)),
        ])
      : await inputPromise;

    if (!result) {
      return buildAskUserResult({
        awaitingUserResponse: true,
        blocking: true,
        outcome: "timed_out",
        decision: "timeout",
        responseText: summarizeAskUserDecision("timeout", null, false),
      });
    }
    const answered = result.decision !== "decline" && result.decision !== "cancel";
    let outcome: "answered" | "declined" | "cancelled";
    if (result.decision === "decline") outcome = "declined";
    else if (result.decision === "cancel") outcome = "cancelled";
    else outcome = "answered";
    return buildAskUserResult({
      awaitingUserResponse: false,
      blocking: false,
      outcome,
      decision: result.decision,
      answers: answered && structuredQuestions?.length
        ? answersForModel({
            questions: structuredQuestions.map((question) => ({
              ...question,
              options: question.options?.map((option) => ({ label: option.label, value: option.value ?? option.label })),
            })),
          }, result.answers)
        : result.answers,
      responseText: summarizeAskUserDecision(result.decision, result.responseText, answered),
    });
  }

  if (name === "get_environment_info") {
    const includeDisplays = asBoolean(toolArgs.includeDisplays, false);
    if (!isLocalComputerUseAllowed(callerCtx)) {
      ensureLocalComputerUse(name, "environmentInfo");
    }
    const capabilities = getLocalComputerUseCapabilities();
    const frontmostApp = capabilities.environmentInfo.available
      ? tryLocalCommand("osascript", [
          "-e",
          "tell application \"System Events\" to get name of first application process whose frontmost is true",
        ])?.stdout || null
      : null;
    let displays: unknown = [];
    if (includeDisplays && capabilities.environmentInfo.available) {
      const displayResult = tryLocalCommand("system_profiler", ["SPDisplaysDataType", "-json"]);
      if (displayResult?.stdout) {
        try {
          displays = JSON.parse(displayResult.stdout);
        } catch {
          displays = [];
        }
      }
    }
    return {
      platform: process.platform,
      projectRoot: runtime.projectRoot,
      artifactsDir: path.join(resolveAdeLayout(runtime.projectRoot).artifactsDir, "computer-use"),
      frontmostApp,
      capabilities,
      displays,
    };
  }

  if (name === "launch_app") {
    ensureLocalComputerUse(name, "appLaunch");
    const app = assertNonEmptyString(toolArgs.app, "app");
    const waitMs = Math.max(0, Math.min(30_000, Math.floor(asNumber(toolArgs.waitMs, 500))));
    const activate = asBoolean(toolArgs.activate, true);
    if (activate) {
      await activateApp(app);
    } else {
      runLocalCommand("open", ["-a", app]);
    }
    if (waitMs > 0) {
      await sleep(waitMs);
    }
    return {
      launched: true,
      app,
      waitMs,
    };
  }

  if (name === "interact_gui") {
    const action = assertNonEmptyString(toolArgs.action, "action");
    const target = asOptionalTrimmedString(toolArgs.target) ?? "local";
    if (target !== "local") {
      throw new JsonRpcError(JsonRpcErrorCode.invalidParams, "target must be local.");
    }
    const app = asOptionalTrimmedString(toolArgs.app);
    if (app) {
      ensureLocalComputerUse(name, "appLaunch");
      await activateApp(app);
    }
    if (action === "click") {
      ensureLocalComputerUse(name, "guiInteraction");
      const x = Math.floor(asNumber(toolArgs.x, Number.NaN));
      const y = Math.floor(asNumber(toolArgs.y, Number.NaN));
      if (!Number.isFinite(x) || !Number.isFinite(y)) {
        throw new JsonRpcError(JsonRpcErrorCode.invalidParams, "click requires numeric x and y coordinates.");
      }
      runLocalCommand("swift", [
        "-e",
        [
          "import CoreGraphics",
          "let x = Double(CommandLine.arguments[1]) ?? 0",
          "let y = Double(CommandLine.arguments[2]) ?? 0",
          "let point = CGPoint(x: x, y: y)",
          "let move = CGEvent(mouseEventSource: nil, mouseType: .mouseMoved, mouseCursorPosition: point, mouseButton: .left)!",
          "move.post(tap: .cghidEventTap)",
          "let down = CGEvent(mouseEventSource: nil, mouseType: .leftMouseDown, mouseCursorPosition: point, mouseButton: .left)!",
          "down.post(tap: .cghidEventTap)",
          "let up = CGEvent(mouseEventSource: nil, mouseType: .leftMouseUp, mouseCursorPosition: point, mouseButton: .left)!",
          "up.post(tap: .cghidEventTap)",
        ].join("\n"),
        String(x),
        String(y),
      ]);
      return { action, x, y, app };
    }
    if (action === "type") {
      ensureLocalComputerUse(name, "guiInteraction");
      const text = assertNonEmptyString(toolArgs.text, "text");
      runLocalCommand("osascript", [
        "-e",
        `tell application "System Events" to keystroke ${JSON.stringify(text)}`,
      ]);
      return { action, textLength: text.length, app };
    }
    if (action === "keypress") {
      ensureLocalComputerUse(name, "guiInteraction");
      const key = assertNonEmptyString(toolArgs.key, "key").trim().toLowerCase();
      const keyCodeMap: Record<string, number> = { enter: 36, return: 36, tab: 48, escape: 53, esc: 53, space: 49 };
      if (keyCodeMap[key] != null) {
        runLocalCommand("osascript", [
          "-e",
          `tell application "System Events" to key code ${keyCodeMap[key]}`,
        ]);
      } else {
        runLocalCommand("osascript", [
          "-e",
          `tell application "System Events" to keystroke ${JSON.stringify(key)}`,
        ]);
      }
      return { action, key, app };
    }
    throw new JsonRpcError(JsonRpcErrorCode.invalidParams, `Unsupported GUI action: ${action}`);
  }

  if (name === "screenshot_environment") {
    const target = asOptionalTrimmedString(toolArgs.target) ?? "local";
    if (target !== "local") {
      throw new JsonRpcError(JsonRpcErrorCode.invalidParams, "target must be local.");
    }
    if (isExplicitProofCall(toolArgs) && !isRealScreenProofCall(toolArgs)) {
      // Proof goes to the lane's display, never the user's screen by default.
      // The display path needs no `screencapture`, so only the role gate runs.
      ensureLocalComputerUseRole(name);
      return await fileLaneDisplayProof({ runtime, session, toolArgs, kind: "screenshot" });
    }
    ensureLocalComputerUse(name, "screenshot");
    const displayId = Number.isFinite(Number(toolArgs.displayId)) ? String(Math.floor(Number(toolArgs.displayId))) : null;
    const format = asOptionalTrimmedString(toolArgs.format) === "jpg" ? "jpg" : "png";
    const title = asOptionalTrimmedString(toolArgs.name) ?? "Environment screenshot";
    const proof = isExplicitProofCall(toolArgs);
    const artifactPath = proof
      ? createComputerUseArtifactPath(runtime.projectRoot, title, format)
      : createComputerUseScratchPath(runtime.projectRoot, title, format);
    const commandArgs = ["-x"];
    if (displayId) commandArgs.push(`-D${displayId}`);
    commandArgs.push(artifactPath);
    runLocalCommand("screencapture", commandArgs);
    await captureRegistryFor(runtime).remember(artifactPath, "ade-capture");
    return await ingestLocalComputerUseArtifact({
      sessionState: session,
      toolName: name,
      title,
      kind: "screenshot",
      artifactPath,
      mimeType: format === "jpg" ? "image/jpeg" : "image/png",
      metadata: {
        absolutePath: artifactPath,
        displayId,
        format,
      },
      toolArgs,
      proof,
    });
  }

  if (name === "record_environment") {
    const durationSec = Math.max(1, Math.min(120, Math.floor(asNumber(toolArgs.durationSec, 10))));
    if (isExplicitProofCall(toolArgs) && !isRealScreenProofCall(toolArgs)) {
      ensureLocalComputerUseRole(name);
      return await fileLaneDisplayProof({ runtime, session, toolArgs, kind: "video_recording", durationSec });
    }
    ensureLocalComputerUse(name, "video_recording");
    const displayId = Number.isFinite(Number(toolArgs.displayId)) ? String(Math.floor(Number(toolArgs.displayId))) : null;
    const title = asOptionalTrimmedString(toolArgs.name) ?? "Environment recording";
    const proof = isExplicitProofCall(toolArgs);
    const artifactPath = proof
      ? createComputerUseArtifactPath(runtime.projectRoot, title, "mov")
      : createComputerUseScratchPath(runtime.projectRoot, title, "mov");
    const commandArgs = ["-v", `-V${durationSec}`, "-x"];
    if (displayId) commandArgs.push(`-D${displayId}`);
    commandArgs.push(artifactPath);
    const recordedFrom = new Date().toISOString();
    runLocalCommand("screencapture", commandArgs);
    const recordedTo = new Date().toISOString();
    await captureRegistryFor(runtime).remember(artifactPath, "ade-recorder");
    return await ingestLocalComputerUseArtifact({
      sessionState: session,
      toolName: name,
      title,
      kind: "video_recording",
      recordedFrom,
      recordedTo,
      artifactPath,
      mimeType: "video/quicktime",
      metadata: {
        absolutePath: artifactPath,
        displayId,
        durationSec,
        format: "mov",
      },
      toolArgs,
      proof,
    });
  }

  if (name === "release_remote_work_copy") {
    // A chat on another machine deleting its own work copy here
    // (`ade shell clean --machine <this machine>`).
    const owner = asOptionalTrimmedString(session.identity.chatSessionId);
    if (!owner || !parseForeignCallerSessionId(owner)) {
      throw new JsonRpcError(JsonRpcErrorCode.methodNotFound, `Unsupported tool: ${name}`);
    }
    // In every checkout of this repository here (`releaseChatRemoteWork`).
    // `ended`: the chat was archived or deleted on its own machine, which says
    // so at once (the hourly sweep is the fallback); its shells in each
    // copy's project stop first. `keepUnsynced`: a copy holding work nobody
    // pushed stays.
    const ended = toolArgs.ended === true;
    const keepUnsynced = toolArgs.keepUnsynced === true;
    try {
      const { removed, kept } = await releaseChatRemoteWork({
        projectRoot: runtime.projectRoot,
        owner,
        ended,
        keepUnsynced,
        logger: runtime.logger,
        sameRepository: remoteWorkSameRepository(runtime.logger),
      });
      return { released: removed.length > 0, removed, ...(kept.length ? { kept } : {}) };
    } catch (error) {
      if (error instanceof RemoteWorkError) throw new JsonRpcError(JsonRpcErrorCode.invalidRequest, error.message, { code: error.code });
      throw error;
    }
  }

  if (name === "find_remote_work_copy") {
    // A chat on another machine asking which checkouts of this repository
    // here hold its work copy, so its `--machine` calls keep landing in the
    // one that has it (`agentMachineBridge`). Its own copies only.
    const owner = asOptionalTrimmedString(session.identity.chatSessionId);
    if (!owner || !parseForeignCallerSessionId(owner)) {
      throw new JsonRpcError(JsonRpcErrorCode.methodNotFound, `Unsupported tool: ${name}`);
    }
    const copies = remoteWorkCopiesInRepo(runtime.projectRoot, owner, undefined, runtime.logger, remoteWorkSameRepository(runtime.logger));
    return { projectRoots: copies.map((copy) => copy.projectRoot) };
  }

  if (name === "release_remote_work_devices") {
    // A chat on another machine whose turn ended (its own brain sends this):
    // it lets go of what it holds here, as a chat here does when it ends,
    // but nothing is powered off or quit. Only its own claims: every release
    // below is keyed on the caller's own foreign id.
    const owner = asOptionalTrimmedString(session.identity.chatSessionId);
    if (!owner || !parseForeignCallerSessionId(owner)) {
      throw new JsonRpcError(JsonRpcErrorCode.methodNotFound, `Unsupported tool: ${name}`);
    }
    // Sent without waiting, so it can land after the chat's next turn
    // already called here: then it could free that turn's claim, and is
    // skipped. A turn id is when the turn started, so "newer" is an order;
    // the caller's next turn end releases here again, so nothing a skipped
    // release held stays held. A caller that names no turn (older ADE)
    // releases as before.
    const endedTurnId = asOptionalTrimmedString(toolArgs.turnId);
    const endedMs = endedTurnId ? Date.parse(endedTurnId) : Number.NaN;
    const newerTurnStarted = (): boolean => {
      const latestTurnId = externalChatLatestTurn(owner);
      const latestMs = latestTurnId ? Date.parse(latestTurnId) : Number.NaN;
      if (!(Number.isFinite(endedMs) && Number.isFinite(latestMs) && latestMs > endedMs)) return false;
      runtime.logger.info("remote_work.turn_release_stale", { endedTurnId, latestTurnId });
      return true;
    };
    if (newerTurnStarted()) return { released: [], skipped: "newer_turn" };
    const released: string[] = [];
    // Each release checks again first: a newer turn can start while an
    // earlier release is awaited. Each service ends the chat's leases in the
    // same synchronous step as that check, before its first await; claims
    // released after an await (the iOS hub) are released in the order that
    // keeps that window shortest.
    const release = async (device: string, run: () => Promise<boolean>): Promise<void> => {
      if (newerTurnStarted()) return;
      try {
        if (await run()) released.push(device);
      } catch (error) {
        runtime.logger.warn("remote_work.device_release_failed", { device, error: error instanceof Error ? error.message : String(error) });
      }
    };
    // Leases, the app session and the device session; the simulator stays on.
    await release("simulator", async () => {
      const ios = runtime.iosSimulatorService;
      return ios ? (await ios.releaseIfOwnedBy(owner, { keepRunning: true })).released : false;
    });
    // Its automatic recordings stop (filed as proof) and its leases pass on;
    // a recording it started itself and the emulator keep going.
    await release("android_emulator", async () => {
      if (!runtime.androidEmulatorService) return false;
      await runtime.androidEmulatorService.releaseIfOwnedBy(owner, { turnEnded: true });
      return true;
    });
    // The real-input lease on this machine's screen.
    await release("desktop", async () => (await runtime.macDesktopService?.releaseIfOwnedBy(owner))?.released === true);
    if (released.length) runtime.logger.info("remote_work.devices_released_after_turn", { released });
    return { released };
  }

  if (name === "work_copy_file") {
    // `ade files push|pull --machine <this machine>`: one file into or out of
    // the calling chat's own work copy here. The copy is the one its foreign
    // session id owns; the caller names only a path inside it.
    const owner = asOptionalTrimmedString(session.identity.chatSessionId);
    if (!owner || !parseForeignCallerSessionId(owner)) {
      throw new JsonRpcError(JsonRpcErrorCode.methodNotFound, `Unsupported tool: ${name}`);
    }
    const files = remoteWorkFilesFor(runtime);
    const op: RemoteWorkFileOp | null = isRemoteWorkFileOp(toolArgs.op) ? toolArgs.op : null;
    try {
      switch (op) {
        case "push_begin": {
          // Made at the caller's commit when missing, used as it is otherwise
          // (as a lane-less Android call does): a push never syncs the copy.
          const remoteWork = isRecord(toolArgs.remoteWork) ? toolArgs.remoteWork : {};
          const { owner: copyOwner, prepared } = await prepareCallerWorkCopy(runtime, session, { ...remoteWork, sync: "none" });
          try {
            return files.beginPush({ owner: copyOwner, copyRoot: prepared.path, path: toolArgs.path, size: toolArgs.size, sha256: toolArgs.sha256 });
          } finally {
            prepared.done();
          }
        }
        case "push_chunk":
          return files.writeChunk(owner, toolArgs.transferId, toolArgs.offset, toolArgs.dataBase64);
        case "push_commit":
          return files.commitPush(owner, toolArgs.transferId);
        case "push_abort":
          return files.abortPush(owner, toolArgs.transferId);
        case "pull_stat":
          return await files.statForPull(existingCallerWorkCopyPath(runtime, owner), toolArgs.path);
        case "pull_chunk":
          return files.readChunk(existingCallerWorkCopyPath(runtime, owner), toolArgs.path, toolArgs.offset);
        default:
          throw new JsonRpcError(JsonRpcErrorCode.invalidParams, `work_copy_file has no step '${asOptionalTrimmedString(toolArgs.op) ?? ""}'.`);
      }
    } catch (error) {
      if (error instanceof RemoteWorkFileError) {
        throw new JsonRpcError(JsonRpcErrorCode.invalidParams, error.message, { code: error.code });
      }
      if (error instanceof JsonRpcError) throw error;
      throw new JsonRpcError(JsonRpcErrorCode.invalidRequest, error instanceof Error ? error.message : String(error));
    }
  }

  if (name === "read_remote_caller_capture") {
    // A caller on another machine reading back a still or video one of ADE's
    // capture actions just wrote here for it, to file it in its own drawer.
    const owner = asOptionalTrimmedString(session.identity.chatSessionId);
    if (!owner || !parseForeignCallerSessionId(owner)) {
      throw new JsonRpcError(JsonRpcErrorCode.methodNotFound, `Unsupported tool: ${name}`);
    }
    const requested = asOptionalTrimmedString(toolArgs.path);
    const chunk = requested
      ? remoteCallerCapturesFor(runtime).readChunk(owner, requested, asNumber(toolArgs.offset, 0))
      : null;
    if (!chunk) {
      throw new JsonRpcError(
        JsonRpcErrorCode.invalidParams,
        "That file is not a capture this machine made for you in the last 15 minutes.",
      );
    }
    return chunk;
  }

  if (name === "ingest_computer_use_artifacts") {
    const backendStyle = assertComputerUseBackendStyle(toolArgs.backendStyle, "backendStyle");
    const backendName = assertNonEmptyString(toolArgs.backendName, "backendName");
    const inputs = Array.isArray(toolArgs.inputs) ? toolArgs.inputs.map((entry) => safeObject(entry)) : [];
    if (inputs.length === 0) {
      throw new JsonRpcError(JsonRpcErrorCode.invalidParams, "Provide inputs for computer-use ingestion.");
    }
    const authorized = await resolveAuthorizedComputerUseIngestRoot(runtime, session, toolArgs);
    validateComputerUseOwnerClaims(runtime, session, toolArgs);
    // Lanes outside `.ade/worktrees/` (a sibling `repo-worktrees/feature`
    // checkout) need the same boundary. Lanes whose folder holds the caller's
    // — its own, and the primary — are not "another lane". Loaded on first need.
    //
    // A lane nested INSIDE the caller's folder is another lane too when the
    // caller is bound to an ordinary lane. A project-wide caller and the
    // primary lane are both rooted at the project folder, which holds every
    // lane, so for them a nested lane is part of what they may file.
    let otherLaneRoots: Promise<string[]> | null = null;
    const loadOtherLaneRoots = () => {
      otherLaneRoots ??= runtime.laneService.list({ includeArchived: false, includeStatus: false })
        .then((lanes) => {
          const callerLane = authorized.laneId ? lanes.find((lane) => lane.id === authorized.laneId) : null;
          const callerHoldsLanes = !callerLane || callerLane.laneType === "primary";
          return lanes
            // An attached lane may be known only by its attached root.
            .flatMap((lane) => [lane.worktreePath, lane.attachedRootPath])
            .map((root) => root?.trim() ?? "")
            .filter((root) => root
              && !isPathWithinAuthorizedRoot(root, authorized.root)
              && !(callerHoldsLanes && isPathWithinAuthorizedRoot(authorized.root, root)));
        });
      // No `.catch`: a lane list that fails must refuse the ingest, not read as
      // "no other lanes" and let another lane's files through.
      return otherLaneRoots;
    };
    for (const input of inputs) {
      const rawPath = asOptionalTrimmedString(input.path)
        ?? (() => {
          const uri = asOptionalTrimmedString(input.uri);
          return uri && !/^https?:\/\//i.test(uri) ? uri : null;
        })();
      if (!rawPath) continue;
      // The broker resolves a relative path against the caller's root, so the
      // boundary is checked on that same resolved path.
      const localPath = path.isAbsolute(rawPath) ? rawPath : path.resolve(authorized.callerRoot, rawPath);
      // Checked before the own-root allowance: a lane nested inside an
      // ordinary lane's folder would otherwise pass as the caller's own file.
      if ((await loadOtherLaneRoots()).some((root) => isPathWithinAuthorizedRoot(root, localPath))) {
        throw new JsonRpcError(
          JsonRpcErrorCode.invalidParams,
          "Artifact paths from another lane worktree are not authorized for this caller",
        );
      }
      if (isPathWithinAuthorizedRoot(authorized.root, localPath)) continue;
      // Absolute proof paths may also come from broker-approved external
      // roots such as the OS temp directory or ~/.agent-browser. Preserve the
      // lane boundary here, then let the broker enforce its full jailed
      // allow-list and extension policy.
      if (isPathWithinAuthorizedRoot(runtime.paths.worktreesDir, localPath)) {
        throw new JsonRpcError(
          JsonRpcErrorCode.invalidParams,
          "Artifact paths from another lane worktree are not authorized for this caller",
        );
      }
    }
    const owners = resolveComputerUseOwners(session, {
      ...toolArgs,
      ...(authorized.laneId ? { laneId: authorized.laneId } : {}),
    });
    // App Control proof also belongs to the lane's pull request, as Mac
    // Desktop and App Control recordings do.
    if (
      backendName === "ade-app-control"
      && authorized.laneId
      && !owners.some((owner) => owner.kind === "github_pr")
    ) {
      const prUrl = runtime.prService?.getForLane(authorized.laneId)?.githubUrl?.trim();
      if (prUrl) owners.push({ kind: "github_pr", id: prUrl, relation: "published_to" });
    }
    // Refused before anything is stored: a row with no owner is shown by no
    // drawer, and it would make the retry with an owner a duplicate.
    if (!hasDrawerOwner(owners)) {
      throw new JsonRpcError(
        JsonRpcErrorCode.invalidParams,
        "This proof has no lane, chat session, automation run, PR or issue, so no proof drawer could show it. Nothing was filed."
          + " Run daex from inside the lane worktree, or pass --owner lane --owner-id <lane>.",
      );
    }
    const { provenance, release } = await resolveIngestProvenance(
      captureRegistryFor(runtime),
      inputs,
      authorized.callerRoot,
    );
    // Async: an attached file's hash is streamed off the event loop.
    try {
      return await runtime.computerUseArtifactBrokerService.ingestAsync({
        backend: {
          name: backendName,
          style: backendStyle,
          toolName: asOptionalTrimmedString(toolArgs.toolName),
          command: asOptionalTrimmedString(toolArgs.command),
        },
        // Decided here from the files, never read from the caller's arguments.
        provenance,
        callerRoot: authorized.callerRoot,
        inputs: inputs.map((entry) => ({
          kind: asOptionalTrimmedString(entry.kind),
          title: asOptionalTrimmedString(entry.title),
          description: asOptionalTrimmedString(entry.description),
          path: asOptionalTrimmedString(entry.path),
          uri: asOptionalTrimmedString(entry.uri),
          text: typeof entry.text === "string" ? entry.text : null,
          ...(entry.json !== undefined ? { json: entry.json } : {}),
          mimeType: asOptionalTrimmedString(entry.mimeType),
          rawType: asOptionalTrimmedString(entry.rawType),
          ...(isRecord(entry.metadata) ? { metadata: entry.metadata } : {}),
        })),
        owners,
      });
    } catch (error) {
      // The broker files a batch in one transaction, so nothing was filed and
      // a retry is still ADE's own capture.
      release();
      throw error;
    }
  }

  if (name === "list_computer_use_artifacts") {
    const projectWideAuthorized = isProjectWideProofMaintenanceAuthorized(session);
    const authorizedOwners = resolveAuthorizedProofOwners(runtime, session);
    const requestedOwnerKind = asOptionalTrimmedString(toolArgs.ownerKind) as ComputerUseArtifactOwner["kind"] | null;
    const requestedOwnerId = asOptionalTrimmedString(toolArgs.ownerId);
    if (!projectWideAuthorized && !authorizedOwners.length) {
      throw new JsonRpcError(JsonRpcErrorCode.methodNotFound, "Proof listing requires an authenticated owner scope.");
    }
    if (
      !projectWideAuthorized
      && (requestedOwnerKind || requestedOwnerId)
      && !authorizedOwners.some((owner) => owner.kind === requestedOwnerKind && owner.id === requestedOwnerId)
    ) {
      throw new JsonRpcError(JsonRpcErrorCode.methodNotFound, "The requested proof owner is not authorized for this caller.");
    }
    // Named ids are read one by one, so an old item is not lost behind the
    // newest `limit` (`ade proof publish` posts the items the agent names).
    const requestedIds = Array.isArray(toolArgs.artifactIds)
      ? [...new Set(toolArgs.artifactIds.map((entry) => asOptionalTrimmedString(entry)).filter((entry): entry is string => Boolean(entry)))]
      : [];
    if (!projectWideAuthorized) {
      const limit = Math.max(1, Math.min(200, Math.floor(asNumber(toolArgs.limit, 50))));
      const kind = asOptionalTrimmedString(toolArgs.kind) as any;
      const artifacts = new Map<string, any>();
      const owners = requestedOwnerKind && requestedOwnerId
        ? [{ kind: requestedOwnerKind, id: requestedOwnerId }]
        : authorizedOwners;
      for (const owner of owners) {
        for (const artifactId of requestedIds.length ? requestedIds : [null]) {
          for (const artifact of runtime.computerUseArtifactBrokerService.listArtifacts({
            ownerKind: owner.kind,
            ownerId: owner.id,
            kind,
            ...(artifactId ? { artifactId } : {}),
            // Proof only. A scene still is the picture a generated view left
            // behind and is already shown inline in the transcript that drew it;
            // an agent reading this list is asking what evidence exists.
            ...PROOF_LISTING_ARTIFACT_FILTER,
            limit,
          })) {
            artifacts.set(artifact.id, artifact);
          }
        }
      }
      return {
        // The scope is part of the answer: an agent that sees only rows cannot
        // tell whether it is looking at its own chat, its lane, or the project.
        scope: { projectWide: false, owners: owners.map((owner) => ({ kind: owner.kind, id: owner.id })) },
        artifacts: [...artifacts.values()]
          .sort((left, right) => right.createdAt.localeCompare(left.createdAt))
          .slice(0, limit),
      };
    }
    return {
      scope: {
        projectWide: !requestedOwnerKind && !requestedOwnerId,
        owners: requestedOwnerKind && requestedOwnerId
          ? [{ kind: requestedOwnerKind, id: requestedOwnerId }]
          : authorizedOwners.map((owner) => ({ kind: owner.kind, id: owner.id })),
      },
      artifacts: (requestedIds.length ? requestedIds : [null]).flatMap((artifactId) =>
        runtime.computerUseArtifactBrokerService.listArtifacts({
          ownerKind: requestedOwnerKind as any,
          ownerId: requestedOwnerId,
          kind: asOptionalTrimmedString(toolArgs.kind) as any,
          ...(artifactId ? { artifactId } : {}),
          // Same exclusion as the scoped branch above, for the same reason.
          ...PROOF_LISTING_ARTIFACT_FILTER,
          limit: asNumber(toolArgs.limit, 50),
        })),
    };
  }

  if (name === "preview_scene") {
    const source = typeof toolArgs.source === "string" ? toolArgs.source : "";
    if (!source.trim()) throw new JsonRpcError(JsonRpcErrorCode.invalidParams, "Provide the scene's source.");
    const previewer = runtime.getScenePreviewer?.() ?? null;
    if (!previewer) {
      throw new JsonRpcError(
        JsonRpcErrorCode.invalidParams,
        SCENE_PREVIEW_NO_DESKTOP,
      );
    }
    const theme = toolArgs.theme === "light" ? "light" : "dark";
    const width = typeof toolArgs.width === "number" && Number.isFinite(toolArgs.width) ? toolArgs.width : undefined;
    const data = await scenePreviewData(runtime, source);
    const result = await previewer.render({ source, theme, ...(width ? { width } : {}), ...(data ? { data } : {}) });
    let screenshotPath: string | null = null;
    if (result.screenshotBase64) {
      screenshotPath = writeScenePreviewImage(runtime.projectRoot, Buffer.from(result.screenshotBase64, "base64"));
    }
    const { screenshotBase64: _bytes, ...rest } = result;
    return { ...rest, screenshotPath, ok: result.problems.every((problem) => problem.kind === "lint") && Boolean(screenshotPath) };
  }

  if (name === "review_computer_use_artifact") {
    const artifactId = asOptionalTrimmedString(toolArgs.artifactId);
    const chatSessionId = asOptionalTrimmedString(toolArgs.chatSessionId);
    if (!artifactId && !chatSessionId) {
      throw new JsonRpcError(JsonRpcErrorCode.invalidParams, "Provide the proof's id, or the chat whose newest proof to review.");
    }
    const window = proofReviewWindow(toolArgs);
    // The same owner rule as listing: a caller reviews only proof it can see.
    const projectWide = isProjectWideProofMaintenanceAuthorized(session);
    const owners = resolveAuthorizedProofOwners(runtime, session);
    if (!projectWide && !owners.length) {
      throw new JsonRpcError(JsonRpcErrorCode.methodNotFound, "Proof review requires an authenticated owner scope.");
    }
    const broker = runtime.computerUseArtifactBrokerService;
    let artifact: ComputerUseArtifactView | undefined;
    let otherProof: Array<{ id: string; kind: string; title: string; createdAt: string }> | null = null;
    if (artifactId) {
      artifact = projectWide
        ? broker.listArtifacts({ artifactId, ...PROOF_LISTING_ARTIFACT_FILTER, limit: 1 })[0]
        : broker.findProofForOwners({ ids: [artifactId], owners })[0];
      if (!artifact) {
        throw new JsonRpcError(
          JsonRpcErrorCode.invalidParams,
          `No proof ${artifactId} in this chat's or lane's proof. Copy the id from a cite: line or the \`id\` field of \`daex proof list --json\`.`,
        );
      }
    } else if (chatSessionId) {
      if (!projectWide && !owners.some((owner) => owner.kind === "chat_session" && owner.id === chatSessionId)) {
        throw new JsonRpcError(JsonRpcErrorCode.methodNotFound, "The requested proof owner is not authorized for this caller.");
      }
      // Newest first. The video is what a person asked for, a picture only when
      // there is none. Each kind is looked up on its own, so newer proof of
      // another kind can't crowd it out, and only proof with a file on this
      // machine counts (a linked URL has nothing to review here).
      const listChatProof = (kind?: "video_recording" | "screenshot") => broker.listArtifacts({
        ownerKind: "chat_session",
        ownerId: chatSessionId,
        ...PROOF_LISTING_ARTIFACT_FILTER,
        ...(kind ? { kind } : {}),
        // Wide for one kind, so linked or missing files can't hide a local one.
        limit: kind ? 200 : 20,
      }).filter((entry) => (entry.availability ?? "available") === "available");
      const reviewable = (kind: "video_recording" | "screenshot") =>
        listChatProof(kind).find((entry) => resolveStoredProofFile(runtime.projectRoot, entry.uri) != null);
      const chatProof = listChatProof();
      artifact = reviewable("video_recording") ?? reviewable("screenshot");
      if (!artifact) {
        throw new JsonRpcError(JsonRpcErrorCode.invalidParams, `Chat ${chatSessionId} ${CHAT_HAS_NO_PROOF_YET}. Wait for it to finish (chat wait), or ask it to record one.`);
      }
      const shown = artifact.id;
      otherProof = chatProof
        .filter((entry) => entry.id !== shown)
        .slice(0, 10)
        .map((entry) => ({ id: entry.id, kind: entry.kind, title: entry.title, createdAt: entry.createdAt }));
    }
    if (!artifact) throw new JsonRpcError(JsonRpcErrorCode.invalidParams, "Provide the proof's id.");
    const filePath = resolveStoredProofFile(runtime.projectRoot, artifact.uri);
    if (!filePath) {
      throw new JsonRpcError(JsonRpcErrorCode.invalidParams, `Proof ${artifact.id} has no file on this machine to review (\`daex proof broken\` lists missing files).`);
    }
    const review = await reviewProofFile({
      artifact: { id: artifact.id, kind: artifact.kind, metadata: artifact.metadata ?? null },
      logger: runtime.logger,
      filePath,
      projectRoot: runtime.projectRoot,
      engines: createDemoEngineSet({ logger: runtime.logger }).engines(),
      window,
    });
    // Where a person watches it: the chat that filed it.
    const ownerChat = artifact.links?.find((link) => link.ownerKind === "chat_session")?.ownerId ?? chatSessionId ?? null;
    return {
      ...review,
      title: artifact.title,
      createdAt: artifact.createdAt,
      chatSessionId: ownerChat,
      laneId: artifact.laneId ?? null,
      ...(otherProof ? { otherProof } : {}),
    };
  }

  if (name === "note_demo_step") {
    const text = asOptionalTrimmedString(toolArgs.text);
    if (!text) throw new JsonRpcError(JsonRpcErrorCode.invalidParams, "Provide the step's text.");
    if (text.length > DEMO_STEP_MAX_CHARS) {
      throw new JsonRpcError(
        JsonRpcErrorCode.invalidParams,
        `The step caption is ${text.length} characters; keep it to ${DEMO_STEP_MAX_CHARS}: one short phrase about what happens next.`,
      );
    }
    const parsedFocus = toolArgs.focus == null ? null : parseDemoStepFocus(toolArgs.focus);
    if (parsedFocus && "error" in parsedFocus) throw new JsonRpcError(JsonRpcErrorCode.invalidParams, parsedFocus.error);
    const focus = parsedFocus?.rect ?? null;
    validateComputerUseOwnerClaims(runtime, session, toolArgs);
    const target = await resolveProofDisplayTarget(runtime, session, toolArgs);
    if (!target.laneId && !target.chatSessionId) {
      throw new JsonRpcError(
        JsonRpcErrorCode.invalidParams,
        "DAEX could not tell which lane or chat this step belongs to. Run it from the lane's worktree or from its chat.",
      );
    }
    let noted = demoTrackRegistry.noteStep({ laneId: target.laneId, chatSessionId: target.chatSessionId }, text, undefined, focus);
    // Browser recordings live in the desktop app's own registry. Best effort:
    // a machine with no desktop app attached has no browser recording to caption.
    const browser = getAdeActionDomainServices(runtime).built_in_browser as
      | { noteDemoStep?: (args: Record<string, unknown>) => unknown }
      | undefined;
    // Browser recordings belong to a chat; a caller without one (a plain
    // terminal) has no browser recording to caption.
    const callerChatSessionId = asOptionalTrimmedString(session.identity.chatSessionId);
    if (typeof browser?.noteDemoStep === "function" && callerChatSessionId) {
      try {
        const scoped = scopeBuiltInBrowserAdeActionArgs(runtime, session, "noteDemoStep", { text, ...(focus ? { focus } : {}) });
        const reply = await Promise.race([
          Promise.resolve(browser.noteDemoStep(scoped)),
          new Promise<null>((resolve) => setTimeout(() => resolve(null), 3_000).unref?.()),
        ]);
        const extra = reply && typeof reply === "object" ? (reply as { noted?: unknown }).noted : null;
        if (typeof extra === "number" && Number.isFinite(extra)) noted += extra;
      } catch (error) {
        runtime.logger.warn("demo_video.browser_step_failed", { error: error instanceof Error ? error.message : String(error) });
      }
    }
    return { noted, laneId: target.laneId, chatSessionId: target.chatSessionId, text, ...(focus ? { focus } : {}) };
  }

  if (name === "link_computer_use_artifacts_to_pr") {
    const ids = Array.isArray(toolArgs.artifactIds)
      ? toolArgs.artifactIds.map((entry) => asOptionalTrimmedString(entry)).filter((entry): entry is string => Boolean(entry))
      : [];
    const prUrl = asOptionalTrimmedString(toolArgs.prUrl);
    if (!ids.length || !prUrl) {
      throw new JsonRpcError(JsonRpcErrorCode.invalidParams, "Provide artifactIds and prUrl.");
    }
    // The same owner rule as deletion: a caller links only its own proof.
    if (!isProjectWideProofMaintenanceAuthorized(session)) {
      const authorizedOwners = resolveAuthorizedProofOwners(runtime, session);
      if (!authorizedOwners.length) {
        throw new JsonRpcError(JsonRpcErrorCode.methodNotFound, "Linking proof to a PR requires an authenticated owner scope.");
      }
      for (const artifactId of ids) {
        const artifact = runtime.computerUseArtifactBrokerService.listArtifacts({ artifactId })[0] ?? null;
        if (artifact && !artifactMatchesAuthorizedOwners(artifact, authorizedOwners)) {
          throw new JsonRpcError(JsonRpcErrorCode.methodNotFound, "Artifact is not owned by this caller.");
        }
      }
    }
    try {
      return {
        artifacts: runtime.computerUseArtifactBrokerService.linkArtifactsToPullRequest({
          artifactIds: ids,
          prUrl,
          commentUrl: asOptionalTrimmedString(toolArgs.commentUrl),
        }),
      };
    } catch (error) {
      throw new JsonRpcError(JsonRpcErrorCode.invalidParams, error instanceof Error ? error.message : String(error));
    }
  }

  if (name === "delete_computer_use_artifacts") {
    const ids = [
      ...(asOptionalTrimmedString(toolArgs.artifactId) ? [asOptionalTrimmedString(toolArgs.artifactId)!] : []),
      ...(Array.isArray(toolArgs.artifactIds)
        ? toolArgs.artifactIds.map((entry) => asOptionalTrimmedString(entry)).filter((entry): entry is string => Boolean(entry))
        : []),
    ];
    if (!ids.length) {
      throw new JsonRpcError(JsonRpcErrorCode.invalidParams, "Provide artifactId or artifactIds to delete.");
    }
    if (!isProjectWideProofMaintenanceAuthorized(session)) {
      const authorizedOwners = resolveAuthorizedProofOwners(runtime, session);
      if (!authorizedOwners.length) {
        throw new JsonRpcError(JsonRpcErrorCode.methodNotFound, "Proof deletion requires an authenticated owner scope.");
      }
      for (const artifactId of ids) {
        const artifact = runtime.computerUseArtifactBrokerService.listArtifacts({ artifactId })[0] ?? null;
        if (artifact && !artifactMatchesAuthorizedOwners(artifact, authorizedOwners)) {
          throw new JsonRpcError(JsonRpcErrorCode.methodNotFound, "Artifact is not owned by this caller.");
        }
      }
    }
    return runtime.computerUseArtifactBrokerService.deleteArtifacts({ artifactIds: ids });
  }

  if (name === "list_broken_computer_use_artifacts") {
    const requestedLimit = Math.max(1, Math.min(2000, Math.floor(asNumber(toolArgs.limit, 200))));
    const broken = runtime.computerUseArtifactBrokerService.listBrokenArtifacts({
      limit: isProjectWideProofMaintenanceAuthorized(session) ? requestedLimit : 2000,
    });
    if (!isProjectWideProofMaintenanceAuthorized(session)) {
      const authorizedOwners = resolveAuthorizedProofOwners(runtime, session);
      if (!authorizedOwners.length) {
        throw new JsonRpcError(JsonRpcErrorCode.methodNotFound, "Broken-proof listing requires an authenticated owner scope.");
      }
      const authorizedArtifactIds = listAuthorizedProofArtifactIds(runtime, authorizedOwners);
      return {
        broken: broken
          .filter((entry) => authorizedArtifactIds.has(entry.artifactId))
          .slice(0, requestedLimit),
      };
    }
    return {
      broken,
    };
  }

  if (name === "prune_broken_computer_use_artifacts") {
    if (isProjectWideProofMaintenanceAuthorized(session)) {
      return runtime.computerUseArtifactBrokerService.pruneBrokenArtifacts();
    }
    const authorizedOwners = resolveAuthorizedProofOwners(runtime, session);
    if (!authorizedOwners.length) {
      throw new JsonRpcError(JsonRpcErrorCode.methodNotFound, "Broken-proof pruning requires an authenticated owner scope.");
    }
    const authorizedArtifactIds = listAuthorizedProofArtifactIds(runtime, authorizedOwners);
    /*
     * Broken AND ownerless is garbage no scoped caller could otherwise reach.
     *
     * The filter below asks "is this artifact in one of MY owners' sets". An
     * artifact with no owner links is in nobody's set, so every scoped caller
     * skipped it and only a project-wide one could ever clean it up: records
     * whose files were deleted, invisible in every drawer, and immune to the
     * tool whose whole job is removing exactly that.
     *
     * Letting a scoped caller take them is safe because both halves must hold:
     * ownerless means it is in no lane's and no chat's drawer, and broken
     * means its file is already gone. Neither alone qualifies.
     */
    const artifactIds = runtime.computerUseArtifactBrokerService.listBrokenArtifacts({ limit: 2000 })
      .filter((entry) => authorizedArtifactIds.has(entry.artifactId) || entry.ownerCount === 0)
      .map((entry) => entry.artifactId);
    return artifactIds.length
      ? runtime.computerUseArtifactBrokerService.deleteArtifacts({ artifactIds })
      : { deleted: [], missing: [], failed: [], freedBytes: 0 };
  }

  if (name === "recover_computer_use_artifact") {
    const artifactId = assertNonEmptyString(toolArgs.artifactId, "artifactId");
    if (!isProjectWideProofMaintenanceAuthorized(session)) {
      const authorizedOwners = resolveAuthorizedProofOwners(runtime, session);
      const artifact = runtime.computerUseArtifactBrokerService.listArtifacts({ artifactId })[0] ?? null;
      if (!authorizedOwners.length || (artifact && !artifactMatchesAuthorizedOwners(artifact, authorizedOwners))) {
        throw new JsonRpcError(JsonRpcErrorCode.methodNotFound, "Artifact is not owned by this caller.");
      }
    }
    return runtime.computerUseArtifactBrokerService.recoverArtifact({
      artifactId,
    });
  }

  if (name === "get_computer_use_backend_status") {
    return runtime.computerUseArtifactBrokerService.getBackendStatus();
  }

  if (name === "run_tests") {
    const laneId = assertNonEmptyString(toolArgs.laneId, "laneId");

    const suiteId = asOptionalTrimmedString(toolArgs.suiteId);
    const command = asOptionalTrimmedString(toolArgs.command);
    const waitForCompletion = asBoolean(toolArgs.waitForCompletion, true);
    const timeoutMs = Math.max(500, Math.floor(asNumber(toolArgs.timeoutMs, 10 * 60_000)));
    const maxLogBytes = Math.max(1024, Math.floor(asNumber(toolArgs.maxLogBytes, 220_000)));

    if (!suiteId && !command) {
      throw new JsonRpcError(JsonRpcErrorCode.invalidParams, "run_tests requires either suiteId or command.");
    }

    if (suiteId) {
      const run = await runtime.testService.run({ laneId, suiteId });
      if (!waitForCompletion) {
        return { run };
      }
      const result = await waitForTestRunCompletion({ runtime, runId: run.id, laneId, timeoutMs });
      return {
        mode: "suite",
        suiteId,
        ...result
      };
    }

    const commandText = assertNonEmptyString(command, "command");

    const pty = await runtime.ptyService.create({
      laneId,
      cols: DEFAULT_PTY_COLS,
      rows: DEFAULT_PTY_ROWS,
      title: `DAEX Test: ${commandText}`,
      tracked: true,
      toolType: "shell",
      startupCommand: commandText
    });

    if (!waitForCompletion) {
      return {
        mode: "command",
        laneId,
        command: commandText,
        ptyId: pty.ptyId,
        sessionId: pty.sessionId
      };
    }

    const result = await waitForSessionCompletion({
      runtime,
      ptyId: pty.ptyId,
      sessionId: pty.sessionId,
      timeoutMs,
      maxLogBytes
    });

    return {
      mode: "command",
      laneId,
      command: commandText,
      ptyId: pty.ptyId,
      sessionId: pty.sessionId,
      ...result
    };
  }

  if (name === "git_get_sync_status") {
    const laneId = requireLaneIdForTool(runtime, session, toolArgs, "git_get_sync_status");
    const status = await runtime.gitService.getSyncStatus({ laneId });
    return { laneId, status };
  }

  if (name === "git_fetch") {
    const laneId = requireLaneIdForTool(runtime, session, toolArgs, "git_fetch");
    const action = await runtime.gitService.fetch({ laneId });
    return { laneId, action };
  }

  if (name === "git_pull") {
    const laneId = requireLaneIdForTool(runtime, session, toolArgs, "git_pull");
    const rawMode = asOptionalTrimmedString(toolArgs.mode);
    const mode = rawMode === "ff_only" ? "ff-only" : rawMode;
    if (mode && mode !== "ff-only" && mode !== "rebase" && mode !== "merge") {
      throw new JsonRpcError(JsonRpcErrorCode.invalidParams, "mode must be ff-only, rebase, or merge.");
    }
    const action = await runtime.gitService.pull({
      laneId,
      ...(mode ? { mode: mode as "ff-only" | "rebase" | "merge" } : {}),
    });
    return { laneId, action };
  }

  if (name === "git_push") {
    const laneId = requireLaneIdForTool(runtime, session, toolArgs, "git_push");
    const force = asBoolean(toolArgs.forceWithLease, asBoolean(toolArgs.force, false));
    const action = await runtime.gitService.push({ laneId, forceWithLease: force });
    return { laneId, action };
  }

  if (name === "git_undo_last_head_change") {
    const laneId = requireLaneIdForTool(runtime, session, toolArgs, "git_undo_last_head_change");
    const action = await runtime.gitService.undoLastHeadChange({ laneId });
    return { laneId, action };
  }

  if (name === "git_redo_last_head_change") {
    const laneId = requireLaneIdForTool(runtime, session, toolArgs, "git_redo_last_head_change");
    const action = await runtime.gitService.redoLastHeadChange({ laneId });
    return { laneId, action };
  }

  if (name === "git_list_branches") {
    const laneId = requireLaneIdForTool(runtime, session, toolArgs, "git_list_branches");
    const branches = await runtime.gitService.listBranches({ laneId });
    return { laneId, branches };
  }

  if (name === "git_get_user_identity") {
    const laneId = requireLaneIdForTool(runtime, session, toolArgs, "git_get_user_identity");
    const identity = await runtime.gitService.getUserIdentity({ laneId });
    return { laneId, identity };
  }

  if (name === "prs_list_open") {
    const prs = await requirePrService(runtime).listOpenPullRequests();
    return { prs };
  }

  if (name === "git_checkout_branch") {
    const laneId = requireLaneIdForTool(runtime, session, toolArgs, "git_checkout_branch");
    const branchName = assertNonEmptyString(toolArgs.branchName, "branchName");
    const rawMode = toolArgs.mode;
    let mode: "existing" | "create" | undefined;
    if (rawMode === undefined || rawMode === null) {
      mode = undefined;
    } else if (rawMode === "existing" || rawMode === "create") {
      mode = rawMode;
    } else {
      throw new JsonRpcError(
        JsonRpcErrorCode.invalidParams,
        `mode must be either "existing" or "create"`
      );
    }
    const startPoint = typeof toolArgs.startPoint === "string" ? toolArgs.startPoint : undefined;
    const baseRef = typeof toolArgs.baseRef === "string" ? toolArgs.baseRef : undefined;
    const acknowledgeActiveWork = typeof toolArgs.acknowledgeActiveWork === "boolean" ? toolArgs.acknowledgeActiveWork : undefined;
    const action = await runtime.gitService.checkoutBranch({
      laneId,
      branchName,
      mode: mode ?? "existing",
      startPoint,
      baseRef,
      acknowledgeActiveWork,
    });
    return { laneId, branchName, action };
  }

  if (name === "commit_changes") {
    const laneId = requireLaneIdForTool(runtime, session, toolArgs, "commit_changes");
    const amend = asBoolean(toolArgs.amend, false);
    const stageAll = asBoolean(toolArgs.stageAll, true);
    const message = asOptionalTrimmedString(toolArgs.message);
    if (!message) {
      throw new JsonRpcError(JsonRpcErrorCode.invalidParams, "commit_changes requires a commit message.");
    }

    if (stageAll) {
      await runtime.gitService.stageAll({ laneId, paths: [] });
    }

    const action = await runtime.gitService.commit({ laneId, message, amend });
    const latest = await runtime.gitService.listRecentCommits({ laneId, limit: 1 });

    return {
      action,
      commit: latest[0] ?? null,
      message,
    };
  }

  if (name === "stash_push") {
    const laneId = requireLaneIdForTool(runtime, session, toolArgs, "stash_push");
    const message = asOptionalTrimmedString(toolArgs.message);
    const includeUntracked = typeof toolArgs.includeUntracked === "boolean" ? toolArgs.includeUntracked : true;
    const action = await runtime.gitService.stashPush({
      laneId,
      includeUntracked,
      ...(message ? { message } : {})
    });
    const stashes = await runtime.gitService.listStashes({ laneId });
    return {
      action,
      latest: stashes[0] ?? null,
      count: stashes.length,
    };
  }

  if (name === "list_stashes") {
    const laneId = requireLaneIdForTool(runtime, session, toolArgs, "list_stashes");
    const stashes = await runtime.gitService.listStashes({ laneId });
    return {
      laneId,
      count: stashes.length,
      stashes,
    };
  }

  if (name === "stash_apply") {
    const laneId = requireLaneIdForTool(runtime, session, toolArgs, "stash_apply");
    const stashRef = assertNonEmptyString(toolArgs.stashRef, "stashRef");
    const stashOid = asOptionalTrimmedString(toolArgs.stashOid);
    const action = await runtime.gitService.stashApply({ laneId, stashRef, ...(stashOid ? { stashOid } : {}) });
    return { action };
  }

  if (name === "stash_pop") {
    const laneId = requireLaneIdForTool(runtime, session, toolArgs, "stash_pop");
    const stashRef = assertNonEmptyString(toolArgs.stashRef, "stashRef");
    const stashOid = assertNonEmptyString(toolArgs.stashOid, "stashOid");
    const action = await runtime.gitService.stashPop({ laneId, stashRef, stashOid });
    return { action };
  }

  if (name === "stash_drop") {
    const laneId = requireLaneIdForTool(runtime, session, toolArgs, "stash_drop");
    const stashRef = assertNonEmptyString(toolArgs.stashRef, "stashRef");
    const stashOid = assertNonEmptyString(toolArgs.stashOid, "stashOid");
    const action = await runtime.gitService.stashDrop({ laneId, stashRef, stashOid });
    return { action };
  }

  if (name === "stash_clear") {
    const laneId = requireLaneIdForTool(runtime, session, toolArgs, "stash_clear");
    const action = await runtime.gitService.stashClear({ laneId });
    return { action };
  }

  if (name === "rebase_lane") {
    const laneId = requireLaneIdForTool(runtime, session, toolArgs, "rebase_lane");
    const result = await runtime.conflictService.rebaseLane({ laneId });
    if (
      !result.success
      && typeof result.error === "string"
      && /commit or stash before rebasing/i.test(result.error)
    ) {
      return {
        ...result,
        suggestedNextAction: "stash_or_commit_dirty_worktree",
        suggestedTools: ["stash_push", "commit_changes"],
      };
    }
    return result;
  }

  if (name === "create_pr_from_lane") {
    const laneId = assertNonEmptyString(toolArgs.laneId, "laneId");
    const baseBranch = asOptionalTrimmedString(toolArgs.baseBranch);
    const prSvc = requirePrService(runtime);
    let title = asOptionalTrimmedString(toolArgs.title);
    let body = typeof toolArgs.body === "string" ? toolArgs.body : null;
    const closeLinearIssueOnMerge = asBoolean(toolArgs.closeLinearIssueOnMerge, true);
    if (!title) title = await defaultPrTitleForLane(runtime, laneId, baseBranch);
    if (body == null) body = "";
    const draft = asBoolean(toolArgs.draft, false);
    const allowDirtyWorktree = asBoolean(toolArgs.allowDirtyWorktree, false);
    const includeAdeLink = typeof toolArgs.includeAdeLink === "boolean" ? toolArgs.includeAdeLink : undefined;
    // The authenticated chat identity is authoritative: an agent must not be
    // able to forge `sessionId` and link this PR to an unrelated chat. Only
    // fall back to the tool argument when the caller has no chat identity.
    const sessionId = asOptionalTrimmedString(session.identity.chatSessionId)
      ?? asOptionalTrimmedString(toolArgs.sessionId);
    const pr = await prSvc.createFromLane({
      laneId,
      title,
      body,
      draft,
      source: "agent",
      ...(sessionId ? { sessionId } : {}),
      ...(baseBranch ? { baseBranch } : {}),
      ...(closeLinearIssueOnMerge ? { closeLinearIssueOnMerge } : {}),
      ...(allowDirtyWorktree ? { allowDirtyWorktree } : {}),
      ...(includeAdeLink !== undefined ? { includeAdeLink } : {}),
    }).catch((error: unknown) => {
      // The service's "explicitly continue anyway" is a button in the
      // desktop; an agent needs the flag that does it.
      if (error instanceof Error && error.message.includes(DIRTY_WORKTREE_PREFIX)) {
        error.message = `${error.message} To continue, pass allowDirtyWorktree: true (from the CLI, --allow-dirty); the PR is made from the lane's commits only.`;
      }
      throw error;
    });
    return { pr, ...prLinkUrls(pr) };
  }

  if (name === "pr_update_title") {
    const prId = assertNonEmptyString(toolArgs.prId, "prId");
    const title = assertNonEmptyString(toolArgs.title, "title");
    await requirePrService(runtime).updateTitle({ prId, title });
    return { success: true, prId, title };
  }

  if (name === "pr_update_body") {
    const prId = assertNonEmptyString(toolArgs.prId, "prId");
    const body = typeof toolArgs.body === "string" ? toolArgs.body : "";
    await requirePrService(runtime).updateBody({ prId, body });
    return { success: true, prId };
  }

  if (name === "pr_add_comment") {
    const prId = assertNonEmptyString(toolArgs.prId, "prId");
    const body = assertNonEmptyString(toolArgs.body, "body");
    const comment = await requirePrService(runtime).addComment({ prId, body });
    return { success: true, comment };
  }

  if (name === "get_pr_health") {
    const prId = assertNonEmptyString(toolArgs.prId, "prId");
    const prSvc = requirePrService(runtime);
    const result = await prSvc.getPrHealth(prId);
    return result;
  }

  if (name === "pr_get_checks") {
    const prId = assertNonEmptyString(toolArgs.prId, "prId");
    const prSvc = requirePrService(runtime);
    const checks = await prSvc.getChecks(prId);
    // The aggregate travels with the rows so an agent does not have to
    // re-derive "was this verified?" and get it wrong, which is the bug this
    // ticket exists to fix.
    //
    // The PERSISTED verdict wins when we have it. A row-level rollup only sees
    // the flattened checks: it cannot see required contexts that never
    // reported, the merge-state corroboration, or the grace window, all of
    // which live in `computeStatus`. Reporting the row tally here would let
    // this tool say "passing" while every human surface says "not run" — on
    // precisely the surface an autonomous agent reads before merging.
    const { overall, counts } = summarizePrChecks(checks);
    // Best-effort: `listAll` is a local DB read, but a degraded runtime may not
    // expose it. Falling back to the row tally is still better than throwing.
    let summary: { checksStatus?: string; checksReason?: string | null; checksMissingRequired?: string[] | null } | null = null;
    try {
      summary = prSvc.listAll?.().find((entry) => entry.id === prId) ?? null;
    } catch {
      summary = null;
    }
    return {
      success: true,
      prId,
      checksStatus: summary?.checksStatus ?? overall,
      checksReason: summary?.checksReason ?? null,
      checksMissingRequired: summary?.checksMissingRequired ?? [],
      checksCounts: counts,
      checks: checks.map(mapCheckToSummary),
    };
  }

  if (name === "pr_get_review_comments") {
    const prId = assertNonEmptyString(toolArgs.prId, "prId");
    const prSvc = requirePrService(runtime);
    // A failed thread read is reported, not flattened to `[]`. Swallowing it
    // let "GitHub refused" render as "No actionable PR comments." — the same
    // failure-reads-as-empty conflation this lane removed from `getChecks`, and
    // the one an agent reads right before deciding a PR is clean.
    let reviewThreadsUnavailable: string | null = null;
    const [comments, reviews, checks, reviewThreads] = await Promise.all([
      prSvc.getComments(prId),
      prSvc.getReviews(prId),
      prSvc.getChecks(prId),
      prSvc.getReviewThreads(prId).catch((error: unknown) => {
        reviewThreadsUnavailable = error instanceof Error ? error.message : String(error);
        return [];
      }),
    ]);
    return {
      ...summarizePrReviewComments(prId, comments, reviews, checks, reviewThreads),
      ...(reviewThreadsUnavailable ? { reviewThreadsUnavailable } : {}),
    };
  }

  if (name === "pr_rerun_failed_checks") {
    const prId = assertNonEmptyString(toolArgs.prId, "prId");
    await requirePrService(runtime).rerunChecks({ prId });
    return {
      success: true,
      prId,
    };
  }

  if (name === "pr_reply_to_review_thread") {
    const prId = assertNonEmptyString(toolArgs.prId, "prId");
    const threadId = assertNonEmptyString(toolArgs.threadId, "threadId");
    const body = assertNonEmptyString(toolArgs.body, "body");
    const comment = await requirePrService(runtime).replyToReviewThread({
      prId,
      threadId,
      body,
    });
    return {
      success: true,
      comment,
    };
  }

  if (name === "pr_resolve_review_thread") {
    const prId = assertNonEmptyString(toolArgs.prId, "prId");
    const threadId = assertNonEmptyString(toolArgs.threadId, "threadId");
    await requirePrService(runtime).resolveReviewThread({
      prId,
      threadId,
    });
    return {
      success: true,
      prId,
      threadId,
    };
  }

  if (name === "get_lane_conflict_state") {
    const laneId = requireLaneIdForTool(runtime, session, toolArgs, "get_lane_conflict_state");
    return await runtime.gitService.getConflictState({ laneId });
  }

  if (name === "rebase_continue") {
    const laneId = requireLaneIdForTool(runtime, session, toolArgs, "rebase_continue");
    const action = await runtime.gitService.rebaseContinue({ laneId });
    return { action };
  }

  if (name === "rebase_abort") {
    const laneId = requireLaneIdForTool(runtime, session, toolArgs, "rebase_abort");
    const action = await runtime.gitService.rebaseAbort({ laneId });
    return { action };
  }

  if (name === "spawn_agent") {


    const laneId = assertNonEmptyString(toolArgs.laneId, "laneId");
    const laneWorktreePath = resolveLaneWorktreePath(runtime, laneId);
    if (!laneWorktreePath) {
      throw new JsonRpcError(
        JsonRpcErrorCode.invalidParams,
        `Requested lane '${laneId}' does not have an available worktree.`,
      );
    }
    const provider = asTrimmedString(toolArgs.provider) === "claude" ? "claude" : "codex";
    const model = asOptionalTrimmedString(toolArgs.model);
    if (!mayUseUserOnlyActions(session)) {
      assertCliLaunchModelNamed(model, provider);
      assertFullModelName(model, provider);
    }
    const requestedSpawnPermissionMode = parseSpawnPermissionMode(toolArgs.permissionMode);
    const spawnCeiling = await agentCliPermissionCeiling(runtime, session, null);
    const permissionMode = spawnCeiling
      ? clampGenericPermissionMode(requestedSpawnPermissionMode, spawnCeiling) as SpawnPermissionMode
      : requestedSpawnPermissionMode;
    if (provider === "claude" && permissionMode === "config-toml") {
      throw new JsonRpcError(
        JsonRpcErrorCode.invalidParams,
        "permissionMode config-toml is only supported for Codex spawn_agent sessions.",
      );
    }
    const maxPromptChars = Math.max(256, Math.min(12000, Math.floor(asNumber(toolArgs.maxPromptChars, 2800))));
    const prompt = asOptionalTrimmedString(toolArgs.prompt);
    const runId = asOptionalTrimmedString(toolArgs.runId);
    const stepId = asOptionalTrimmedString(toolArgs.stepId);
    const attemptId = asOptionalTrimmedString(toolArgs.attemptId);
    const promptRunId = runId ? stripInjectionChars(runId) : null;
    const promptStepId = stepId ? stripInjectionChars(stepId) : null;
    const promptAttemptId = attemptId ? stripInjectionChars(attemptId) : null;
    const toolWhitelist = normalizeToolWhitelist(toolArgs.toolWhitelist);
    const title = stripInjectionChars(
      asOptionalTrimmedString(toolArgs.title) ?? `DAEX Agent (${provider}${permissionMode === "plan" ? " · plan" : ""})`
    );
    const context = safeObject(toolArgs.context);

    const contextRef = resolveSpawnContextFile({
      runtime,
      laneId,
      provider,
      permissionMode,
      runId,
      stepId,
      attemptId,
      userPrompt: prompt,
      context,
      contextFilePathRaw: asOptionalTrimmedString(toolArgs.contextFilePath)
    });

    const promptSegments: string[] = [];
    promptSegments.push(buildAdeInlineGuidanceForLane(laneWorktreePath));
    if (promptRunId || promptStepId || promptAttemptId) {
      promptSegments.push(
        `Run context: run=${promptRunId ?? "n/a"} step=${promptStepId ?? "n/a"} attempt=${promptAttemptId ?? "n/a"}.`
      );
    }
    if (contextRef.contextFilePath) {
      promptSegments.push(`Read worker context from: ${contextRef.contextFilePath}`);
    }
    if (toolWhitelist.length > 0) {
      promptSegments.push(`Allowed tools: ${toolWhitelist.join(", ")}`);
    }
    if (prompt) {
      promptSegments.push(clipText(prompt, maxPromptChars));
    }
    const finalPrompt = promptSegments.join("\n").trim();

    // ADE's pinned Codex never checks for its own update; the preview stays short.
    const commandArgs: string[] = provider === "codex" ? [...CODEX_NO_UPDATE_CHECK_ARGS, ...codexLinuxShellArgs(process.platform)] : [];
    const commandPreviewParts: string[] = [provider];
    if (model) {
      commandArgs.push("--model", model);
      commandPreviewParts.push("--model", previewShellEscapeArg(model));
    }
    if (provider === "codex") {
      if (permissionMode === "full-auto") {
        commandArgs.push("--dangerously-bypass-approvals-and-sandbox");
        commandPreviewParts.push("--dangerously-bypass-approvals-and-sandbox");
      } else if (permissionMode === "config-toml") {
        // No explicit Codex permission flags; let the host config.toml decide.
      } else if (permissionMode === "plan") {
        commandArgs.push(...codexSandboxCliArgs("read-only"), "--ask-for-approval", "on-request");
        commandPreviewParts.push(...codexSandboxCliArgs("read-only").map(previewShellEscapeArg), "--ask-for-approval", "on-request");
      } else {
        // `edit` too: the CLI flag refuses `untrusted` and exits (see `codexApprovalPolicy.ts`).
        const flags = [
          ...codexSandboxCliArgs("workspace-write"),
          "--ask-for-approval",
          "on-request",
          ...(permissionMode === "auto" ? CODEX_CLI_AUTO_REVIEW_ARGS : []),
        ];
        commandArgs.push(...flags);
        commandPreviewParts.push(...flags.map(previewShellEscapeArg));
      }
    } else {
      let claudePermission: string;
      switch (permissionMode) {
        case "plan":
          claudePermission = "plan";
          break;
        case "full-auto":
          claudePermission = "bypassPermissions";
          break;
        case "edit":
          claudePermission = "acceptEdits";
          break;
        case "auto":
          claudePermission = "auto";
          break;
        default:
          claudePermission = "default";
      }
      commandArgs.push("--permission-mode", claudePermission);
      commandPreviewParts.push("--permission-mode", previewShellEscapeArg(claudePermission));

      // ADE-owned actions are exposed through the `ade` CLI. Child agent
      // sessions receive identity env vars below instead of an attached server.
    }
    if (finalPrompt) {
      commandArgs.push(finalPrompt);
      commandPreviewParts.push(previewShellEscapeArg(finalPrompt));
    }

    // Attach worker identity through the process environment. The startup
    // command remains a display/resume preview only; the actual launch uses
    // command/args/env so it works on Windows without POSIX inline assignment.
    const workerEnv: Record<string, string> = {};
    const skillRootsEnv = joinAdeAgentSkillRoots(adePromptAgentSkillRoots({ cwd: laneWorktreePath }));
    if (skillRootsEnv) workerEnv[ADE_AGENT_SKILLS_DIRS_ENV] = skillRootsEnv;
    const envPrefixParts: string[] = [];
    const addWorkerEnv = (key: string, value: string | null | undefined) => {
      if (!value) return;
      workerEnv[key] = value;
      envPrefixParts.push(`${key}=${shellEscapeArg(value)}`);
    };
    addWorkerEnv("ADE_RUN_ID", runId);
    addWorkerEnv("ADE_STEP_ID", stepId);
    addWorkerEnv("ADE_ATTEMPT_ID", attemptId);
    addWorkerEnv("ADE_OWNER_ID", callerCtx.ownerId);
    workerEnv.ADE_DEFAULT_ROLE = "agent";
    envPrefixParts.push("ADE_DEFAULT_ROLE=agent");

    const startupEnvPrefixParts = process.platform === "win32" ? [] : envPrefixParts;
    const startupCommand = startupEnvPrefixParts.length > 0
      ? `${startupEnvPrefixParts.join(" ")} ${commandPreviewParts.join(" ")}`
      : commandPreviewParts.join(" ");
    // ADE's pinned copy (downloaded first if this machine never used it),
    // never a `claude`/`codex` from the PATH.
    const providerExecutable = (await requirePinnedProviderExecutable(provider, () =>
      provider === "claude" ? resolveClaudeCodeExecutable() : resolveCodexExecutable())).path;
    Object.assign(workerEnv, providerSelfUpdateEnv(provider));

    const created = await runtime.ptyService.create({
      laneId,
      cols: DEFAULT_PTY_COLS,
      rows: DEFAULT_PTY_ROWS,
      title,
      tracked: true,
      toolType: `${provider}-orchestrated`,
      command: providerExecutable,
      args: commandArgs,
      env: workerEnv,
      startupCommand
    });

    return {
      provider,
      laneId,
      title,
      permissionMode,
      startupCommand,
      ptyId: created.ptyId,
      sessionId: created.sessionId,
      contextRef: {
        path: contextRef.contextFilePath,
        digest: contextRef.contextDigest,
        bytes: contextRef.contextBytes,
        approxTokens: contextRef.approxTokens
      }
    };
  }

  if (name === "stream_events") {
    // The buffer's end, no events: a reader that only wants what comes next
    // (`daex lanes create`'s setup progress) starts there.
    if (toolArgs.fromLatest === true) {
      return {
        events: [],
        nextCursor: runtime.eventBuffer.latestCursor(),
        hasMore: false,
        eventEpoch: runtime.eventBuffer.epoch(),
        gap: false,
        oldestCursor: null
      };
    }
    const cursor = asNumber(toolArgs.cursor, 0);
    const limit = asNumber(toolArgs.limit, 100);
    const category = asOptionalTrimmedString(toolArgs.category);
    const ptyDataIds = readPtyDataIds(toolArgs.ptyDataIds);
    if (category || ptyDataIds) {
      // The drain looks at up to ten times `limit` events and returns only the
      // ones that pass. Its cursor moves past the events it skipped, so polling
      // cannot stall, and it stops at the last event it returned, so a match
      // past `limit` is not skipped.
      const result = runtime.eventBuffer.drain(cursor, limit, {
        filter: (e) => (!category || e.category === category) && passesPtyDataFilter(e, ptyDataIds),
        maxScan: limit * 10
      });
      return {
        events: result.events,
        nextCursor: result.nextCursor,
        hasMore: result.hasMore,
        eventEpoch: result.eventEpoch,
        gap: result.gap === true,
        oldestCursor: result.oldestCursor ?? null
      };
    }
    return runtime.eventBuffer.drain(cursor, limit);
  }

  throw new JsonRpcError(JsonRpcErrorCode.methodNotFound, `Unknown DAEX action: ${name}`);
}

async function readResource(runtime: AdeRuntime, uri: string): Promise<Record<string, unknown>> {
  const parsed = parseAdeResourceUri(uri);
  const [head, ...tail] = parsed.path;

  if (head === "lane") {
    const [laneId, scope] = tail;
    if (laneId && scope === "status") {
      const payload = await buildLaneStatus(runtime, laneId);
      return {
        contents: [
          {
            uri,
            mimeType: RESOURCE_MIME_JSON,
            text: jsonText(payload)
          }
        ]
      };
    }

    if (laneId && scope === "conflicts") {
      const status = await runtime.conflictService.getLaneStatus({ laneId });
      const overlaps = await runtime.conflictService.listOverlaps({ laneId });
      return {
        contents: [
          {
            uri,
            mimeType: RESOURCE_MIME_JSON,
            text: jsonText({ status, overlaps })
          }
        ]
      };
    }
  }

  throw new JsonRpcError(JsonRpcErrorCode.invalidParams, `Unsupported resource URI: ${uri}`);
}

const APP_NAVIGATE_SUPPORTED_KINDS = new Set([
  "work",
  "chat",
  "file",
  "commit",
  "artifact",
  "lane",
  "pr",
  "route",
  "branch",
  "linear-issue",
]);

export function createAdeRpcRequestHandler(args: {
  runtime: AdeRuntime;
  serverVersion: string;
}): JsonRpcHandler & { dispose: () => void } {
  const { runtime, serverVersion } = args;

  const session: SessionState = {
    initialized: false,
    protocolVersion: DEFAULT_PROTOCOL_VERSION,
    clientName: "unknown",
    identity: {
      callerId: "unknown",
      role: "external",
      chatSessionId: null,
      standaloneChatSession: false,
      runId: null,
      stepId: null,
      attemptId: null,
      ownerId: null,
      personalChat: false,
      remoteMcpConnectionId: null,
    },
    askUserEvents: [],
    askUserRateLimit: {
      maxCalls: 6,
      windowMs: 60_000
    },
  };

  const listActions = async (): Promise<Record<string, unknown>> => {
    const actionSpecs = await listToolSpecsForSession(runtime, session);
    return {
      actions: actionSpecs.map((tool) => ({
        name: tool.name,
        description: tool.description,
        inputSchema: sanitizeToolSchema(tool.inputSchema),
      })),
    };
  };

  const connectionAbort = new AbortController();
  session.connectionSignal = connectionAbort.signal;

  /** File watches opened over this connection and not yet stopped. */
  const fileWatches = createFileWatchLedger();
  const noteFileWatchAction = (actionName: string, actionArgs: Record<string, unknown>, result: unknown): void => {
    if (actionName !== "run_ade_action" || actionArgs.domain !== "file") return;
    if (actionArgs.action !== "watchWorkspace" && actionArgs.action !== "stopWatching") return;
    if (isRecord(result) && (result.ok === false || result.isError === true)) return;
    const watchArgs = safeObject(actionArgs.args);
    const clientId = readRuntimeFileWatchSenderId(watchArgs);
    if (actionArgs.action === "watchWorkspace") fileWatches.noteWatch(watchArgs, clientId);
    else fileWatches.noteStop(watchArgs, clientId);
  };

  const callAction = async (
    actionName: string,
    actionArgs: Record<string, unknown>,
    trustedChatSessionId: string | null = null,
  ): Promise<unknown> => {
    if (READ_ONLY_TOOLS.has(actionName)) {
      return await runTool({ runtime, session, name: actionName, toolArgs: actionArgs, trustedChatSessionId });
    }
    if (MUTATION_TOOLS.has(actionName) || actionName === "spawn_agent" || actionName === "ask_user") {
      return await runTool({ runtime, session, name: actionName, toolArgs: actionArgs, trustedChatSessionId });
    }

    throw new JsonRpcError(JsonRpcErrorCode.methodNotFound, `Unsupported DAEX action: ${actionName}`);
  };

  const handler = (async (request: JsonRpcRequest): Promise<unknown | null> => {
    const method = typeof request.method === "string" ? request.method : "";
    const params = safeObject(request.params);

    if (method === "ade/initialize") {
      session.initialized = true;
      session.protocolVersion = asOptionalTrimmedString(params.protocolVersion) ?? DEFAULT_PROTOCOL_VERSION;
      const clientInfo = safeObject(params.clientInfo);
      session.clientName = asOptionalTrimmedString(params.clientName)
        ?? asOptionalTrimmedString(clientInfo.name)
        ?? "unknown";
      session.identity = parseInitializeIdentity(runtime, params);
      if (session.clientName === DESKTOP_CLIENT_NAMES.local) runtime.noteDesktopAppConnected?.();
      return {
        protocolVersion: session.protocolVersion,
        runtimeInfo: {
          name: "ade-rpc",
          version: serverVersion,
          minCompatibleProtocol: RUNTIME_COMPAT_LEVEL,
          protocolVersion: RUNTIME_COMPAT_LEVEL,
          buildHash:
            typeof process.env.ADE_RUNTIME_BUILD_HASH === "string" &&
            process.env.ADE_RUNTIME_BUILD_HASH.trim()
              ? process.env.ADE_RUNTIME_BUILD_HASH.trim()
              : null,
          defaultRole:
            normalizeAdeRuntimeRole(process.env.ADE_DEFAULT_ROLE),
          projectRoot: runtime.projectRoot,
          workspaceRoot: runtime.workspaceRoot ?? null,
          pid: process.pid,
          // What this brain runs (a SEA `ade`, or the cli.cjs it was started
          // with), so an `ade` from another install can tell this brain is
          // not its own and leave it alone (lib/brainVersionSkew.ts).
          cliEntryPath: resolveCurrentCliEntry(),
        },
        capabilities: {
          actions: {
            listChanged: true
          },
          resources: {
            listChanged: false,
            subscribe: false
          }
        }
      };
    }

    if (method === "ade/initialized") {
      return null;
    }

    if (!session.initialized) {
      throw new JsonRpcError(JsonRpcErrorCode.invalidRequest, "Server must be initialized first.");
    }

    if (method === "ping") {
      // A freeze here is not the network: the reply says so (`hostFrozenMs`).
      return brainPingReply(nowIso());
    }

    if (method.startsWith("sync.")) {
      const syncService = runtime.syncService;
      if (!syncService) {
        throw new JsonRpcError(JsonRpcErrorCode.invalidRequest, "Sync service is not available.");
      }
      if (method === "sync.getStatus") {
        return await syncService.getStatus({
          includeTransferReadiness: params.includeTransferReadiness === true,
          forceTransferReadiness: params.forceTransferReadiness === true,
          awaitTransferReadiness: params.awaitTransferReadiness === true,
        });
      }
      if (method === "sync.runSelfProbe") {
        return await syncService.runSelfProbe();
      }
      if (method === "sync.refreshDiscovery") {
        return await syncService.refreshDiscovery();
      }
      if (method === "sync.listDevices") {
        return await syncService.listDevices();
      }
      if (method === "sync.updateLocalDevice") {
        const name = typeof params.name === "string" ? params.name : undefined;
        const deviceType = typeof params.deviceType === "string" ? params.deviceType : undefined;
        return await syncService.updateLocalDevice({
          ...(name !== undefined ? { name } : {}),
          ...(deviceType !== undefined ? { deviceType: deviceType as never } : {}),
        });
      }
      if (method === "sync.connectToBrain") {
        return await syncService.connectToBrain(params as Parameters<typeof syncService.connectToBrain>[0]);
      }
      if (method === "sync.disconnectFromBrain") {
        return await syncService.disconnectFromBrain();
      }
      if (method === "sync.forgetDevice") {
        const deviceId = typeof params.deviceId === "string" ? params.deviceId : "";
        return await syncService.forgetDevice(deviceId);
      }
      if (method === "sync.getTransferReadiness") {
        return await syncService.getTransferReadiness();
      }
      if (method === "sync.transferBrainToLocal") {
        return await syncService.transferBrainToLocal();
      }
      if (method === "sync.getPin") {
        return { pin: syncService.getPin() };
      }
      if (method === "sync.setPin") {
        const pin = typeof params.pin === "string" ? params.pin : "";
        return await syncService.setPin(pin);
      }
      if (method === "sync.generatePin") {
        return await syncService.generatePin();
      }
      if (method === "sync.clearPin") {
        return await syncService.clearPin();
      }
      if (method === "sync.getRuntimeName") {
        return { runtimeName: syncService.getRuntimeName() };
      }
      if (method === "sync.setRuntimeName") {
        if (typeof params.name !== "string") {
          throw new JsonRpcError(JsonRpcErrorCode.invalidParams, "name must be a string");
        }
        const name = params.name;
        return await syncService.setRuntimeName(name);
      }
      if (method === "sync.clearRuntimeName") {
        return await syncService.clearRuntimeName();
      }
      if (method === "sync.authorizeSshPairing") {
        return await syncService.authorizeSshPairing(params);
      }
      if (method === "sync.setActiveLanePresence") {
        const laneIds = Array.isArray(params.laneIds)
          ? params.laneIds.filter((laneId): laneId is string => typeof laneId === "string")
          : [];
        await syncService.setActiveLanePresence(laneIds);
        return null;
      }
    }

    if (method.startsWith("pty.")) {
      const ptyArgs = safeObject(params.args ?? params.arg ?? params);
      const ptyAction = method.slice("pty.".length);
      if (!isAllowedAdeAction("pty", ptyAction)) {
        throw new JsonRpcError(JsonRpcErrorCode.methodNotFound, `Unsupported PTY method: ${method}`);
      }
      if (!callerHasRoleAtLeast(session.identity.role, "agent")) {
        throw new JsonRpcError(JsonRpcErrorCode.methodNotFound, `Unsupported PTY method: ${method}`);
      }
      if (isCtoOnlyAdeAction("pty", ptyAction) && !callerHasRoleAtLeast(session.identity.role, "cto")) {
        throw new JsonRpcError(JsonRpcErrorCode.methodNotFound, `Unsupported PTY method: ${method}`);
      }
      if (method === "pty.create") {
        ensurePtyCreateAuthorized(runtime, session, method, ptyArgs);
        const result = await runtime.ptyService.create(ptyArgs as Parameters<typeof runtime.ptyService.create>[0]);
        return {
          ...result,
          session: runtime.sessionService.get(result.sessionId),
        };
      }
      if (method === "pty.sendToSession") {
        ensurePtyTargetAuthorized(runtime, session, method, ptyArgs);
        const result = await runtime.ptyService.sendToSession(ptyArgs as Parameters<typeof runtime.ptyService.sendToSession>[0]);
        if (result.resumed) {
          try {
            runtime.agentChatService?.notifyParentOfCliChildSpawn?.(result.sessionId, { resumed: true });
          } catch (error) {
            runtime.logger?.warn?.("pty.resume_parent_notify_failed", {
              sessionId: result.sessionId,
              error: error instanceof Error ? error.message : String(error),
            });
          }
        }
        return result;
      }
      if (method === "pty.resumeSession") {
        ensurePtyTargetAuthorized(runtime, session, method, ptyArgs);
        const result = await runtime.ptyService.resumeSession(ptyArgs as Parameters<typeof runtime.ptyService.resumeSession>[0]);
        if (result.resumed) {
          try {
            runtime.agentChatService?.notifyParentOfCliChildSpawn?.(result.sessionId, { resumed: true });
          } catch (error) {
            runtime.logger?.warn?.("pty.resume_parent_notify_failed", {
              sessionId: result.sessionId,
              error: error instanceof Error ? error.message : String(error),
            });
          }
        }
        return result;
      }
      if (method === "pty.write") {
        ensurePtyTargetAuthorized(runtime, session, method, ptyArgs);
        runtime.ptyService.write(ptyArgs as Parameters<typeof runtime.ptyService.write>[0]);
        return null;
      }
      if (method === "pty.resize") {
        ensurePtyTargetAuthorized(runtime, session, method, ptyArgs);
        runtime.ptyService.resize(ptyArgs as Parameters<typeof runtime.ptyService.resize>[0]);
        return null;
      }
      if (method === "pty.dispose") {
        ensurePtyTargetAuthorized(runtime, session, method, ptyArgs);
        const args = ptyArgs as import("../../desktop/src/shared/types").PtyDisposeArgs;
        return args.confirmProcessExit === true
          ? runtime.ptyService.disposeWithExitReceipt(args)
          : runtime.ptyService.dispose(args);
      }
      if (method === "pty.list") {
        return { sessions: listAuthorizedPtySessions(runtime, session, method, ptyArgs) };
      }
      throw new JsonRpcError(JsonRpcErrorCode.methodNotFound, `Unsupported PTY method: ${method}`);
    }

    if (method.startsWith("modelPicker.")) {
      // Backed by the per-project cr-sqlite DB (runtime.db) so favorites +
      // recents converge across desktop/iOS for a project via CRR sync.
      const store = getSharedModelPickerStore(runtime.db);
      if (method === "modelPicker.getFavorites") {
        return { favorites: store.getFavorites() };
      }
      if (method === "modelPicker.setFavorites") {
        const rawFavorites = (params as { favorites?: unknown }).favorites;
        const favoritesInput = Array.isArray(rawFavorites)
          ? rawFavorites.filter((entry): entry is string => typeof entry === "string")
          : [];
        return { favorites: store.setFavorites(favoritesInput) };
      }
      if (method === "modelPicker.toggleFavorite") {
        const modelId = typeof params.modelId === "string" ? params.modelId : "";
        return store.toggleFavorite(modelId);
      }
      if (method === "modelPicker.getRecents") {
        return { recents: store.getRecents() };
      }
      if (method === "modelPicker.pushRecent") {
        const modelId = typeof params.modelId === "string" ? params.modelId : "";
        return { recents: store.pushRecent(modelId) };
      }
      throw new JsonRpcError(JsonRpcErrorCode.methodNotFound, `Unknown modelPicker method: ${method}`);
    }

    if (method === "ade/actions/list") {
      return await listActions();
    }

    if (method === "ade/actions/call") {
      const actionName = assertNonEmptyString(params.name, "name");
      const actionArgs = safeObject(params.arguments);
      // Name the call for the loop watchdog, so a wedge a local `ade` command
      // causes is reported as that command instead of "idle". Only remote sync
      // commands were tracked before.
      const domain = asOptionalTrimmedString(actionArgs.domain);
      const domainAction = asOptionalTrimmedString(actionArgs.action);
      const stopTrackingCommand = trackBrainLoopWatchdogCommand(
        domain && domainAction ? `${domain}.${domainAction}` : actionName,
      );
      try {
        const trustedChatSessionId = TRUSTED_CTO_CHAT_SESSION_BY_REQUEST.get(request) ?? null;
        const result = await callAction(actionName, actionArgs, trustedChatSessionId);
        noteFileWatchAction(actionName, actionArgs, result);
        return result;
      } catch (error) {
        const rawMessage = error instanceof Error ? error.message : String(error);
        // undici's bare `fetch failed` keeps its reason only in the cause
        // chain, which does not cross the wire: name it in the text, so the
        // caller's report and message say which network failure it was.
        const transportReason = rawMessage === "fetch failed" ? describeFetchTransportFailure(error) : null;
        const message = transportReason ? `${rawMessage} (${transportReason})` : rawMessage;
        const movedAway = isMovedAwayChatError(error);
        // `run_ade_action` carries every domain action; name the real one, so
        // the `runtime.action` tag and the log line say what actually failed.
        const reportedAction = actionName === "run_ade_action" && domain && domainAction
          ? `${domain}.${domainAction}`
          : actionName;
        reportFailedAction(reportedAction, error, session, params.callerReportsFailure === true);
        // An ADE coded error (a definitive cross-machine return refusal, …)
        // keeps its code across the wire so the caller can tell it apart;
        // platform errno codes stay behind.
        const thrownCode = error instanceof Error && !(error instanceof JsonRpcError)
          ? (error as Error & { code?: unknown }).code
          : undefined;
        const adeCode = !movedAway && typeof thrownCode === "string" && thrownCode.trim() && !isErrnoLikeCode(thrownCode)
          ? thrownCode
          : null;
        // An expected failure says so on the wire, so the caller's own Sentry
        // gate can tell it from a defect; older callers ignore the field.
        // Sentry keeps no issue for it, so this line is its local record.
        const expected = expectedErrorKind(error) ?? (isOfflineFetchError(error) ? "network" : null);
        if (expected) {
          runtime.logger?.info?.("ade_rpc.action_expected_failure", {
            action: reportedAction,
            kind: expected,
            message,
          });
        }
        // A defect's top three frames of ADE's own code (`function:line`, no
        // paths), so the desktop's report of it says where the brain failed:
        // the error it rebuilds has no stack of the brain's. Additive; older
        // callers ignore it.
        const frames = !expected && !movedAway && !(error instanceof JsonRpcError) ? brainStackFrames(error) : [];
        return {
          ok: false,
          error: {
            code: movedAway
              ? error.code
              : adeCode ?? (error instanceof JsonRpcError ? error.code : JsonRpcErrorCode.toolFailed),
            message,
            ...(expected ? { expected } : {}),
            ...(frames.length ? { frames } : {}),
            ...(movedAway ? {
              sessionId: error.sessionId,
              destinationSessionId: error.targetSessionId,
              targetMachineName: error.targetMachineName,
            } : {}),
            ...(error instanceof JsonRpcError && error.data !== undefined
              ? { data: error.data }
              : {}),
          },
        };
      } finally {
        stopTrackingCommand();
      }
    }

    if (method === "ade/resources/list") {
      const lanes = await runtime.laneService.list({ includeArchived: false });
      const laneRecords = lanes as unknown as Array<Record<string, unknown>>;
      return {
        resources: buildResourceList({
          lanes: laneRecords
        })
      };
    }

    if (method === "ade/resources/read") {
      const uri = assertNonEmptyString(params.uri, "uri");
      return await readResource(runtime, uri);
    }

    if (method === "app/navigate") {
      const target = safeObject(params.target);
      const kind = asOptionalTrimmedString(target.kind);
      if (!kind) {
        throw new JsonRpcError(JsonRpcErrorCode.invalidParams, "app/navigate requires target.kind.");
      }
      if (!APP_NAVIGATE_SUPPORTED_KINDS.has(kind)) {
        throw new JsonRpcError(JsonRpcErrorCode.invalidParams, `Unsupported app navigation target kind: ${kind}.`);
      }
      if (kind === "lane" && !asOptionalTrimmedString(target.laneId)) {
        throw new JsonRpcError(JsonRpcErrorCode.invalidParams, "app/navigate target 'lane' requires laneId.");
      }
      if (kind === "file" && !asOptionalTrimmedString(target.path)) {
        throw new JsonRpcError(JsonRpcErrorCode.invalidParams, "app/navigate target 'file' requires path.");
      }
      if (kind === "commit" && !asOptionalTrimmedString(target.sha)) {
        throw new JsonRpcError(JsonRpcErrorCode.invalidParams, "app/navigate target 'commit' requires sha.");
      }
      if (kind === "artifact" && !asOptionalTrimmedString(target.artifactId)) {
        throw new JsonRpcError(JsonRpcErrorCode.invalidParams, "app/navigate target 'artifact' requires artifactId.");
      }
      if (kind === "route" && !asOptionalTrimmedString(target.route)) {
        throw new JsonRpcError(JsonRpcErrorCode.invalidParams, "app/navigate target 'route' requires route.");
      }
      if (
        kind === "branch"
        && (!asOptionalTrimmedString(target.repoOwner)
          || !asOptionalTrimmedString(target.repoName)
          || !asOptionalTrimmedString(target.branch))
      ) {
        throw new JsonRpcError(
          JsonRpcErrorCode.invalidParams,
          "app/navigate target 'branch' requires repoOwner, repoName, and branch.",
        );
      }
      if (kind === "linear-issue" && !asOptionalTrimmedString(target.issueIdentifier)) {
        throw new JsonRpcError(
          JsonRpcErrorCode.invalidParams,
          "app/navigate target 'linear-issue' requires issueIdentifier.",
        );
      }
      const normalizedTarget: Record<string, unknown> = { kind };
      const sessionId = asOptionalTrimmedString(target.sessionId);
      const laneId = asOptionalTrimmedString(target.laneId);
      if ((kind === "work" || kind === "chat" || kind === "lane") && sessionId) normalizedTarget.sessionId = sessionId;
      if ((kind === "work" || kind === "chat" || kind === "lane" || kind === "pr" || kind === "file" || kind === "commit") && laneId) normalizedTarget.laneId = laneId;
      if (kind === "work" || kind === "chat") {
        if (typeof target.event === "number" && Number.isSafeInteger(target.event) && target.event >= 0) normalizedTarget.event = target.event;
        if (typeof target.offset === "number" && Number.isSafeInteger(target.offset) && target.offset >= 0) normalizedTarget.offset = target.offset;
      }
      if (kind === "file") {
        // Same repo-relative rules as parseDeeplink: RPC callers must not be
        // able to smuggle traversal/absolute paths past the URL parser.
        const filePath = asOptionalTrimmedString(target.path) ?? "";
        if (!isValidRepoRelativePath(filePath)) {
          throw new JsonRpcError(JsonRpcErrorCode.invalidParams, "app/navigate target 'file' requires a repo-relative path.");
        }
        normalizedTarget.path = filePath;
        if (typeof target.line === "number" && Number.isSafeInteger(target.line) && target.line > 0) normalizedTarget.line = target.line;
      }
      if (kind === "commit") {
        const sha = asOptionalTrimmedString(target.sha) ?? "";
        if (!isValidCommitSha(sha)) {
          throw new JsonRpcError(JsonRpcErrorCode.invalidParams, "app/navigate target 'commit' requires a 7-40 hex sha.");
        }
        normalizedTarget.sha = sha.toLowerCase();
      }
      if (kind === "artifact") {
        normalizedTarget.artifactId = asOptionalTrimmedString(target.artifactId);
      }
      if (kind === "work" || kind === "chat" || kind === "lane" || kind === "commit" || kind === "artifact") {
        const envelope = safeObject(target.envelope);
        const repoOwner = asOptionalTrimmedString(envelope.repoOwner);
        const repoName = asOptionalTrimmedString(envelope.repoName);
        const branch = asOptionalTrimmedString(envelope.branch);
        const linearIssue = asOptionalTrimmedString(envelope.linearIssue);
        const normalizedEnvelope: Record<string, unknown> = {};
        if (repoOwner) normalizedEnvelope.repoOwner = repoOwner;
        if (repoName) normalizedEnvelope.repoName = repoName;
        if (branch) normalizedEnvelope.branch = branch;
        if (typeof envelope.prNumber === "number" && Number.isSafeInteger(envelope.prNumber) && envelope.prNumber > 0) {
          normalizedEnvelope.prNumber = envelope.prNumber;
        }
        if (linearIssue) normalizedEnvelope.linearIssue = linearIssue;
        if (Object.keys(normalizedEnvelope).length > 0) normalizedTarget.envelope = normalizedEnvelope;
      }
      if (kind === "pr") {
        const prId = asOptionalTrimmedString(target.prId);
        if (prId) normalizedTarget.prId = prId;
        if (typeof target.prNumber === "number") normalizedTarget.prNumber = target.prNumber;
        const repoOwner = asOptionalTrimmedString(target.repoOwner);
        const repoName = asOptionalTrimmedString(target.repoName);
        if (repoOwner) normalizedTarget.repoOwner = repoOwner;
        if (repoName) normalizedTarget.repoName = repoName;
      }
      if (kind === "branch") {
        normalizedTarget.repoOwner = asOptionalTrimmedString(target.repoOwner);
        normalizedTarget.repoName = asOptionalTrimmedString(target.repoName);
        normalizedTarget.branch = asOptionalTrimmedString(target.branch);
        if (typeof target.prNumber === "number") normalizedTarget.prNumber = target.prNumber;
      }
      if (kind === "linear-issue") {
        normalizedTarget.issueIdentifier = asOptionalTrimmedString(target.issueIdentifier);
        const branch = asOptionalTrimmedString(target.branch);
        if (branch) normalizedTarget.branch = branch;
      }
      if (kind === "route") {
        normalizedTarget.route = asOptionalTrimmedString(target.route);
      }
      const request = {
        target: normalizedTarget,
        source: asOptionalTrimmedString(params.source) ?? "ade-rpc",
      } as AppNavigationRequest;
      if (!runtime.appNavigationService) {
        return {
          ok: false,
          mode: "unavailable",
          message: "Desktop navigation is unavailable in this runtime.",
        };
      }
      return await runtime.appNavigationService.navigate(request);
    }

    if (method === "shutdown") {
      return {};
    }

    if (method === "exit") {
      process.nextTick(() => {
        try {
          handler.dispose();
        } catch {
          // Best-effort cleanup before exit.
        }
        process.exit(0);
      });
      return {};
    }

    throw new JsonRpcError(JsonRpcErrorCode.methodNotFound, `Method not found: ${method}`);
  }) as JsonRpcHandler & { dispose: () => void };

  // The connection is gone, and with it every client that could still send a
  // stop for the watches it opened here.
  handler.dispose = () => {
    connectionAbort.abort();
    for (const ref of fileWatches.drain()) {
      try {
        runtime.fileService?.stopWatching(toRuntimeFileWatchArgs(ref.args), ref.clientId);
      } catch {
        // The project may already be closing; its watchers go with it.
      }
    }
  };

  return handler;
}

export type CtoActionCaller = (
  name: "run_ade_action" | "list_ade_actions",
  actionArgs: Record<string, unknown>,
  options?: { chatSessionId?: string | null },
) => Promise<unknown>;

/**
 * The CTO's generic actions on its own machine, through this dispatcher.
 *
 * The same caller another machine's brain sees over the paired channel
 * (`ctoCallerInitializeParams`), so the home machine applies exactly the policy
 * a remote target does: the allowlist, CTO-only and user-only rules, host
 * provenance stamping, browser and work-tools scoping, the secret refusal, and
 * the `lane.create` base default. Answers what `ade/actions/call` answers,
 * including `{ ok: false, error }` for a refusal.
 */
export async function createCtoActionCaller(args: {
  runtime: AdeRuntime;
  serverVersion: string;
}): Promise<CtoActionCaller> {
  const handler = createAdeRpcRequestHandler(args);
  await handler({
    jsonrpc: "2.0",
    id: "cto-action-caller-initialize",
    method: "ade/initialize",
    params: ctoCallerInitializeParams(args.serverVersion),
  });
  let sequence = 0;
  return async (name, actionArgs, options) => {
    sequence += 1;
    const request: JsonRpcRequest = {
      jsonrpc: "2.0",
      id: `cto-action-caller-${sequence}`,
      method: "ade/actions/call",
      params: { name, arguments: actionArgs },
    };
    const trustedChat = asOptionalTrimmedString(options?.chatSessionId);
    if (trustedChat) TRUSTED_CTO_CHAT_SESSION_BY_REQUEST.set(request, trustedChat);
    return await handler(request);
  };
}
